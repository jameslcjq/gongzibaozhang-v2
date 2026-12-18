import { DatabaseSync } from 'node:sqlite'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as XLSX from 'xlsx'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { checkTownshipAllowance } from '../../src/shared/townshipAllowanceCheck'

describe('乡镇补贴核对规则', () => {
  const table = [
    { idCard: 'A', name: '甲', newStandard: 980, status: '在职' },
    { idCard: 'B', name: '乙', newStandard: 920, status: '在职' },
    { idCard: 'R', name: '退休的人', newStandard: 900, status: '退休' },
    { idCard: 'L', name: '已调出未更新', newStandard: 800, status: '在职' }
  ]

  it('应发 = 新标准 + 边远补贴，与实际在发的其他一比；去年漏调的也能发现', () => {
    const result = checkTownshipAllowance({
      table,
      active: [
        { idCard: 'A', name: '甲', otherOne: 1100, remark1: '乡镇补贴' }, // 920 + 180，今年该 980 + 180
        { idCard: 'B', name: '乙', otherOne: 1100, remark1: '乡镇补贴' }, // 已是 920 + 180
        { idCard: 'N', name: '丙', otherOne: 0, remark1: '' } // 不在表里：只发边远补贴
      ],
      remoteStandard: 180
    })
    expect(result.changes.map((change) => [change.name, change.current, change.expected, change.flag, change.notInTable])).toEqual([
      ['甲', 1100, 1160, 'normal', false],
      ['丙', 0, 180, 'normal', true]
    ])
    expect(result.tableOnly).toEqual([{ idCard: 'L', name: '已调出未更新' }])
  })

  it('调低、清零单独标出；其他一被别的补贴占用的不碰', () => {
    const result = checkTownshipAllowance({
      table: [{ idCard: 'A', name: '甲', newStandard: 900, status: '' }],
      active: [
        { idCard: 'A', name: '甲', otherOne: 980, remark1: '乡镇补贴' },
        { idCard: 'Z', name: '丁', otherOne: 500, remark1: '' },
        { idCard: 'T', name: '戊', otherOne: 300, remark1: '特岗津贴' }
      ],
      remoteStandard: 0
    })
    expect(result.changes.map((change) => [change.name, change.flag])).toEqual([
      ['甲', 'decrease'],
      ['丁', 'zeroing']
    ])
    expect(result.warnings.join('')).toContain('戊（特岗津贴）')
  })

  it('表里没有身份证号的人提醒先补全', () => {
    const result = checkTownshipAllowance({ table: [{ idCard: '', name: '无证', newStandard: 900, status: '' }], active: [], remoteStandard: 0 })
    expect(result.warnings.join('')).toContain('补全身份证号')
  })
})

const state = vi.hoisted(() => ({ db: undefined as DatabaseSync | undefined, root: '', mode: 'integrated' as 'integrated' | 'salary-workbook' }))

vi.mock('../../src/main/db/connection', () => ({
  getDatabase: async () => state.db,
  all: async (_db: unknown, sql: string, params: any[] = []) => state.db!.prepare(sql).all(...params),
  get: async (_db: unknown, sql: string, params: any[] = []) => state.db!.prepare(sql).get(...params),
  run: async (_db: unknown, sql: string, params: any[] = []) => {
    if (/^\s*(BEGIN|COMMIT|ROLLBACK)/.test(sql)) return
    state.db!.prepare(sql).run(...params)
  },
  runWithLastId: async (_db: unknown, sql: string, params: any[] = []) => {
    const result = state.db!.prepare(sql).run(...params)
    return { lastId: Number(result.lastInsertRowid), changes: result.changes }
  }
}))
vi.mock('../../src/main/db/schema', () => ({
  quoteIdentifier: (name: string) => `"${name}"`,
  getWorksheetLocalColumns: () => ['业务年度', '月份'].map(name => ({ columnName: name, field: { name } }))
}))
vi.mock('../../src/main/services/worksheetTable', () => ({
  getWorksheetByName: (name: string) => ({ name }),
  tableNameOf: (sheet: { name: string }) => `"${sheet.name}"`,
  findColumnByName: (_sheet: unknown, name: string) => name
}))
vi.mock('../../src/main/config/paths', () => ({ getUniqueDataOutputPath: (fileName: string) => join(state.root, fileName) }))
vi.mock('../../src/main/services/monthly-payroll/monthlyPayrollSettings', () => ({
  readMonthlyPayrollSettings: async () => ({ dataSourceMode: state.mode, remoteTownshipAllowance: 180 })
}))
vi.mock('../../src/main/services/localSalaryCycle', () => ({ resolveCurrentSalaryPeriod: async () => ({ year: 2026, month: 10 }) }))

import { applyTownshipCheck, previewTownshipCheck, revertLastTownshipCheck } from '../../src/main/services/township-allowance/townshipAllowanceCheck'

const otherOne = (idCard: string) =>
  state.db!.prepare(`SELECT "其他一" AS v, "备注一" AS r FROM "在职工资" WHERE "证件号码" = ? AND "工资批次编码" = '001'`).get(idCard) as { v: number; r: string }

beforeEach(() => {
  state.root = mkdtempSync(join(tmpdir(), 'gzbz-township-'))
  state.mode = 'integrated'
  state.db = new DatabaseSync(':memory:')
  state.db.exec(`
    CREATE TABLE "在职工资" (id INTEGER PRIMARY KEY, "姓名" TEXT, "证件号码" TEXT, "工资批次编码" TEXT, "业务年度" TEXT DEFAULT '2026', "月份" TEXT DEFAULT '10', "其他一" REAL, "备注一" TEXT, md_updated_at TEXT); ALTER TABLE "在职工资" ADD COLUMN sync_uid TEXT; CREATE TRIGGER "uid_在职工资" AFTER INSERT ON "在职工资" BEGIN UPDATE "在职工资" SET sync_uid='test-'||NEW.id WHERE id=NEW.id; END;
    CREATE TABLE "乡镇补贴" (id INTEGER PRIMARY KEY, "姓名" TEXT, "身份证号" TEXT, "新标准" REAL, "人员状态" TEXT, md_updated_at TEXT);
    CREATE TABLE app_settings (key TEXT PRIMARY KEY, value TEXT, updated_at TEXT);
    CREATE TABLE operation_batches (id INTEGER PRIMARY KEY, sync_uid TEXT, kind TEXT, target_type TEXT, target_name TEXT, reason TEXT, meta_json TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE TRIGGER batch_uid AFTER INSERT ON operation_batches WHEN NEW.sync_uid IS NULL BEGIN UPDATE operation_batches SET sync_uid='test-batch-'||NEW.id WHERE id=NEW.id; END;
    CREATE TABLE record_change_logs (id INTEGER PRIMARY KEY, batch_id INTEGER, table_name TEXT, worksheet_name TEXT, record_id INTEGER, action TEXT, before_values TEXT, after_values TEXT);
    CREATE TABLE monthly_payroll_runs (id INTEGER PRIMARY KEY, year INTEGER, month INTEGER, archived_at TEXT, is_outdated INTEGER DEFAULT 0, outdated_at TEXT, outdated_reason TEXT, salary_push_status TEXT DEFAULT 'success', insurance_push_status TEXT DEFAULT 'success', voucher_push_status TEXT DEFAULT 'success');
    INSERT INTO monthly_payroll_runs(id,year,month) VALUES(1,2026,10);
  `)
  state.db.exec(`
    INSERT INTO "在职工资" ("姓名","证件号码","工资批次编码","其他一","备注一") VALUES ('甲','A','001',1100,'乡镇补贴'), ('甲','A','002',0,''), ('乙','B','001',0,'');
    INSERT INTO "乡镇补贴" ("姓名","身份证号","新标准","人员状态") VALUES ('甲','a',980,'在职');
    INSERT INTO app_settings (key, value) VALUES ('township_allowance_last_annual_increase_year', '2026');
  `)
})
afterEach(() => {
  state.db?.close()
  rmSync(state.root, { recursive: true, force: true })
})

describe('乡镇补贴核对写入', () => {
  it('R-GZ-20261014-15 预览后金额变化时旧勾选不写入', async () => {
    const preview = await previewTownshipCheck()
    state.db!.exec(`UPDATE "在职工资" SET "其他一"=2000 WHERE "证件号码"='A' AND "工资批次编码"='001'`)
    const result = await applyTownshipCheck({ selectedKeys: preview.changes.filter(c => c.idCard === 'A').map(c => c.key) })
    expect(result.updatedRows).toBe(0)
    expect(otherOne('A').v).toBe(2000)
  })
  it('本地数据模式：写其他一与备注一，只改 001 批次；可撤销', async () => {
    const preview = await previewTownshipCheck()
    expect(preview.lastIncreaseYear).toBe(2026)
    expect(preview.changes.map((change) => [change.idCard, change.expected])).toEqual([['A', 1160], ['B', 180]])
    const result = await applyTownshipCheck({ selectedKeys: preview.changes.map(c => c.key) })
    expect(result.updatedRows).toBe(2)
    expect(otherOne('A')).toEqual({ v: 1160, r: '乡镇补贴' })
    expect(otherOne('B')).toEqual({ v: 180, r: '乡镇补贴' })
    expect((await previewTownshipCheck()).changes).toEqual([])
    expect(state.db!.prepare('SELECT is_outdated FROM monthly_payroll_runs WHERE id=1').get()!.is_outdated).toBe(1)

    state.db!.exec(`UPDATE monthly_payroll_runs SET is_outdated=0,outdated_at=NULL,outdated_reason=NULL,salary_push_status='success',insurance_push_status='success',voucher_push_status='success'`)
    await revertLastTownshipCheck()
    expect(otherOne('A')).toEqual({ v: 1100, r: '乡镇补贴' })
    expect(otherOne('B')).toEqual({ v: 0, r: '' })
    expect(state.db!.prepare('SELECT is_outdated FROM monthly_payroll_runs WHERE id=1').get()!.is_outdated).toBe(1)
  })

  it('工资表模式：不改在职工资，导出两列分开的差异清单', async () => {
    state.mode = 'salary-workbook'
    const preview = await previewTownshipCheck()
    const result = await applyTownshipCheck({ selectedKeys: preview.changes.filter(c => c.idCard === 'A').map(c => c.key) })
    expect(otherOne('A').v).toBe(1100)
    expect(result.exportPath && existsSync(result.exportPath)).toBe(true)
    const rows = XLSX.utils.sheet_to_json<unknown[]>(XLSX.readFile(result.exportPath!).Sheets['乡镇补贴差异'], { header: 1 })
    expect(rows[0]).toContain('农村教师补贴（应发）')
    expect(rows[1].slice(0, 7)).toEqual(['A', '甲', 980, 180, 1100, 1160, 60])
  })
})
