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

const state = vi.hoisted(() => ({
  db: undefined as DatabaseSync | undefined,
  root: '',
  mode: 'integrated' as 'integrated' | 'salary-workbook',
  remoteStandard: 180,
  period: { year: 2026, month: 10 },
  unitImportCode: 'U001',
  unitFullName: '测试学校甲'
}))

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
  readMonthlyPayrollSettings: async () => ({ dataSourceMode: state.mode, remoteTownshipAllowance: state.remoteStandard })
}))
vi.mock('../../src/main/services/unitSettings', () => ({
  readUnitSettings: async () => ({ unitImportCode: state.unitImportCode, unitFullName: state.unitFullName })
}))
vi.mock('../../src/main/services/localSalaryCycle', () => ({ resolveCurrentSalaryPeriod: async () => state.period }))

import { applyTownshipCheck, previewTownshipCheck, revertLastTownshipCheck } from '../../src/main/services/township-allowance/townshipAllowanceCheck'

const otherOne = (idCard: string) =>
  state.db!.prepare(`SELECT "其他一" AS v, "备注一" AS r FROM "在职工资" WHERE "证件号码" = ? AND "工资批次编码" = '001'`).get(idCard) as { v: number; r: string }

beforeEach(() => {
  state.root = mkdtempSync(join(tmpdir(), 'gzbz-township-'))
  state.mode = 'integrated'
  state.remoteStandard = 180
  state.period = { year: 2026, month: 10 }
  state.unitImportCode = 'U001'
  state.unitFullName = '测试学校甲'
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

describe('第二批（01）：乡镇补贴双模式复核矩阵（附录 01 真实 preview -> apply）', () => {
  function seedAppendixScenario() {
    state.remoteStandard = 0
    state.db!.exec(`DELETE FROM "在职工资"; DELETE FROM "乡镇补贴";`)
    state.db!.exec(`
      INSERT INTO "在职工资" ("姓名","证件号码","工资批次编码","其他一","备注一") VALUES ('甲','ID-A','001',100,'乡镇补贴');
      INSERT INTO "乡镇补贴" ("姓名","身份证号","新标准","人员状态") VALUES ('甲','ID-A',200,'在职');
    `)
  }

  for (const mode of ['integrated', 'salary-workbook'] as const) {
    it(`[${mode}] 场景1-4：金额不变只处理甲；消失变0不写不导；仅剩乙不处理乙；新增未选乙只处理甲`, async () => {
      state.mode = mode

      // 场景1：甲金额不变 -> 只处理甲
      seedAppendixScenario()
      const p1 = await previewTownshipCheck()
      const aKey1 = p1.changes.filter((c) => c.idCard === 'ID-A').map((c) => c.key)
      expect(aKey1).toHaveLength(1)
      const r1 = await applyTownshipCheck({ selectedKeys: aKey1 })
      if (mode === 'integrated') {
        expect(r1.updatedRows).toBe(1)
        expect(otherOne('ID-A').v).toBe(200)
      } else {
        expect(r1.updatedRows).toBe(0)
        expect(r1.exportPath && existsSync(r1.exportPath)).toBe(true)
        const rows = XLSX.utils.sheet_to_json<unknown[]>(XLSX.readFile(r1.exportPath!).Sheets['乡镇补贴差异'], { header: 1 })
        expect(rows).toHaveLength(2)
        expect(rows[1][0]).toBe('ID-A')
      }

      // 场景2：甲从补贴表消失，应发变 0 -> 两种模式均提示失效，不写入、不导出
      seedAppendixScenario()
      const p2 = await previewTownshipCheck()
      const aKey2 = p2.changes.filter((c) => c.idCard === 'ID-A').map((c) => c.key)
      state.db!.exec(`DELETE FROM "乡镇补贴" WHERE "身份证号"='ID-A'`)
      const r2 = await applyTownshipCheck({ selectedKeys: aKey2 })
      expect(r2.updatedRows).toBe(0)
      expect(r2.exportPath).toBeUndefined()
      expect(r2.messages.join('')).toContain('重新预览')
      expect(otherOne('ID-A').v).toBe(100)

      // 场景3：当前差异仅剩乙 -> 两种模式均不得处理乙
      seedAppendixScenario()
      const p3 = await previewTownshipCheck()
      const aKey3 = p3.changes.filter((c) => c.idCard === 'ID-A').map((c) => c.key)
      state.db!.exec(`
        UPDATE "在职工资" SET "其他一"=200 WHERE "证件号码"='ID-A';
        INSERT INTO "在职工资" ("姓名","证件号码","工资批次编码","其他一","备注一") VALUES ('乙','ID-B','001',0,'');
        INSERT INTO "乡镇补贴" ("姓名","身份证号","新标准","人员状态") VALUES ('乙','ID-B',300,'在职');
      `)
      const r3 = await applyTownshipCheck({ selectedKeys: aKey3 })
      expect(r3.updatedRows).toBe(0)
      expect(r3.exportPath).toBeUndefined()
      expect(otherOne('ID-B').v).toBe(0)

      // 场景4：甲仍有效，新增未选乙 -> 只处理甲
      seedAppendixScenario()
      const p4 = await previewTownshipCheck()
      const aKey4 = p4.changes.filter((c) => c.idCard === 'ID-A').map((c) => c.key)
      state.db!.exec(`
        INSERT INTO "在职工资" ("姓名","证件号码","工资批次编码","其他一","备注一") VALUES ('乙','ID-B','001',0,'');
        INSERT INTO "乡镇补贴" ("姓名","身份证号","新标准","人员状态") VALUES ('乙','ID-B',300,'在职');
      `)
      const r4 = await applyTownshipCheck({ selectedKeys: aKey4 })
      if (mode === 'integrated') {
        expect(r4.updatedRows).toBe(1)
        expect(otherOne('ID-A').v).toBe(200)
        expect(otherOne('ID-B').v).toBe(0)
      } else {
        expect(r4.exportPath && existsSync(r4.exportPath)).toBe(true)
        const rows = XLSX.utils.sheet_to_json<unknown[]>(XLSX.readFile(r4.exportPath!).Sheets['乡镇补贴差异'], { header: 1 })
        expect(rows).toHaveLength(2)
        expect(rows[1][0]).toBe('ID-A')
      }
    })

    it(`[${mode}] 部分勾选失效、跨期、切换模式、跨单位保护`, async () => {
      state.mode = mode
      seedAppendixScenario()
      state.db!.exec(`
        INSERT INTO "在职工资" ("姓名","证件号码","工资批次编码","其他一","备注一") VALUES ('丙','ID-C','001',50,'乡镇补贴');
        INSERT INTO "乡镇补贴" ("姓名","身份证号","新标准","人员状态") VALUES ('丙','ID-C',150,'在职');
      `)
      const pPartial = await previewTownshipCheck()
      const allKeys = pPartial.changes.map((c) => c.key)
      expect(allKeys).toHaveLength(2)
      // 丙金额变化失效，甲仍有效 -> 只处理甲并提示另有 1 人失效
      state.db!.exec(`UPDATE "乡镇补贴" SET "新标准"=180 WHERE "身份证号"='ID-C'`)
      const rPartial = await applyTownshipCheck({ selectedKeys: allKeys })
      expect(rPartial.messages.join('')).toContain('1 人勾选的内容已变化')
      if (mode === 'integrated') {
        expect(rPartial.updatedRows).toBe(1)
        expect(otherOne('ID-A').v).toBe(200)
        expect(otherOne('ID-C').v).toBe(50)
      } else {
        expect(rPartial.exportPath && existsSync(rPartial.exportPath)).toBe(true)
        const rows = XLSX.utils.sheet_to_json<unknown[]>(XLSX.readFile(rPartial.exportPath!).Sheets['乡镇补贴差异'], { header: 1 })
        expect(rows).toHaveLength(2)
        expect(rows[1][0]).toBe('ID-A')
      }

      // 跨期失效
      seedAppendixScenario()
      const pPeriod = await previewTownshipCheck()
      const keysPeriod = pPeriod.changes.map((c) => c.key)
      state.period = { year: 2026, month: 11 }
      const rPeriod = await applyTownshipCheck({ selectedKeys: keysPeriod })
      expect(rPeriod.updatedRows).toBe(0)
      expect(rPeriod.exportPath).toBeUndefined()
      state.period = { year: 2026, month: 10 }

      // 切换模式失效
      seedAppendixScenario()
      const pSwitch = await previewTownshipCheck()
      const keysSwitch = pSwitch.changes.map((c) => c.key)
      state.mode = mode === 'integrated' ? 'salary-workbook' : 'integrated'
      const rSwitch = await applyTownshipCheck({ selectedKeys: keysSwitch })
      expect(rSwitch.updatedRows).toBe(0)
      expect(rSwitch.exportPath).toBeUndefined()
      state.mode = mode

      // 跨单位失效
      seedAppendixScenario()
      const pUnit = await previewTownshipCheck()
      const keysUnit = pUnit.changes.map((c) => c.key)
      state.unitImportCode = 'U002'
      state.unitFullName = '测试学校乙'
      const rUnit = await applyTownshipCheck({ selectedKeys: keysUnit })
      expect(rUnit.updatedRows).toBe(0)
      expect(rUnit.exportPath).toBeUndefined()
    })
  }
})
