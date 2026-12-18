import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * 退休房补调整（隔离 SQLite）：选人员明细导出 → 比对 → 勾选写入退休工资 → 可撤销。
 *
 * 钉住三条：基数取上年 12 月历史而不是当前住房补贴；写入、再比对、再写入多少遍结果都一样；
 * 缺基数、12 月为 0、多待遇行都跳过交人工。
 */

const state = vi.hoisted(() => ({
  db: undefined as DatabaseSync | undefined,
  root: '',
  period: { year: 2026, month: 3 },
  pensionRows: [] as Array<Record<string, unknown>>,
  failExport: false
}))

vi.mock('xlsx', async (importOriginal) => {
  const actual = await importOriginal<typeof import('xlsx')>()
  return {
    ...actual,
    writeFile: (...args: Parameters<typeof actual.writeFile>) => {
      if (state.failExport) throw new Error('模拟核算明细导出失败')
      return actual.writeFile(...args)
    }
  }
})

const RETIRED_COLUMNS = ['单位名称', '工资类别编码', '工资类别名称', '姓名', '证件号码', '工资批次编码', '业务年度', '月份', '住房补贴', '补发工资']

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
  getWorksheetLocalColumns: (sheet: { name: string }) =>
    (sheet.name === '退休工资' ? RETIRED_COLUMNS : []).map((name) => ({ columnName: name, field: { name } }))
}))
vi.mock('../../src/main/services/worksheetTable', () => ({
  getWorksheetByName: (name: string) => ({ name }),
  tableNameOf: (sheet: { name: string }) => `"${sheet.name}"`,
  findColumnByName: (_sheet: unknown, name: string) => name
}))
vi.mock('../../src/main/services/unitSettings', () => ({
  readUnitSettings: async () => ({ unitImportCode: 'u1', unitFullName: '测试学校' })
}))
vi.mock('../../src/main/config/paths', () => ({ getUniqueDataOutputPath: (fileName: string) => join(state.root, fileName) }))
// 人员明细导出不入库：直接读电子表格，这里替换掉读文件那一步。
vi.mock('../../src/main/services/excelWorkbookRows', () => ({ readWorkbookRows: async () => state.pensionRows }))
vi.mock('../../src/main/services/localSalaryCycle', () => ({ resolveCurrentSalaryPeriod: async () => state.period }))

import {
  applyRetireeHousing,
  previewRetireeHousing,
  revertLastRetireeHousing
} from '../../src/main/services/housing-subsidy/newHousingSubsidy'

const FILE = 'D:/下载/人员明细导出.xls'

function addRetired(idCard: string, housing: number | string | null): void {
  state.db!.prepare(
    `INSERT INTO "退休工资" ("单位名称","工资类别编码","工资类别名称","姓名","证件号码","工资批次编码","业务年度","月份","住房补贴") VALUES ('测试学校','006','事业退休',?,?,'001',2026,3,?)`
  ).run(`人员${idCard}`, idCard, housing)
}

function addPension(idCard: string, amount: number, period = '202603', category = '基本养老金'): void {
  state.pensionRows.push({ 姓名: `人员${idCard}`, 证件号码: idCard, 待遇类别: category, 待遇标准: amount, 费款所属期: period })
}

function addDecemberHistory(records: Array<{ idCard: string; housing: number | string }>, year = 2025): void {
  const periodId = Number(
    state.db!.prepare(`INSERT INTO history_salary_periods (unit_key, year, month) VALUES ('u1|测试学校', ?, 12)`).run(year).lastInsertRowid
  )
  for (const record of records) {
    state.db!.prepare(
      `INSERT INTO history_salary_records (period_id, salary_type_id, salary_category, batch_id, name, id_card, values_json) VALUES (?, 'local-retired', '006事业退休', '001', ?, ?, ?)`
    ).run(periodId, `人员${record.idCard}`, record.idCard, JSON.stringify({ 住房补贴: record.housing, 工资类别名称: '事业退休' }))
  }
}

function housingOf(idCard: string): number | null {
  return (state.db!.prepare(`SELECT "住房补贴" AS v FROM "退休工资" WHERE "证件号码" = ?`).get(idCard) as { v: number | null }).v
}

beforeEach(() => {
  state.root = mkdtempSync(join(tmpdir(), 'gzbz-housing-'))
  state.db = new DatabaseSync(':memory:')
  state.period = { year: 2026, month: 3 }
  state.pensionRows = []
  state.failExport = false
  state.db.exec(`
    CREATE TABLE "退休工资" (id INTEGER PRIMARY KEY, ${RETIRED_COLUMNS.map((column) => `"${column}"`).join(', ')}, md_updated_at TEXT); ALTER TABLE "退休工资" ADD COLUMN sync_uid TEXT; CREATE TRIGGER "uid_退休工资" AFTER INSERT ON "退休工资" BEGIN UPDATE "退休工资" SET sync_uid='test-'||NEW.id WHERE id=NEW.id; END;
    CREATE TABLE history_salary_periods (id INTEGER PRIMARY KEY, unit_key TEXT, year INTEGER, month INTEGER);
    CREATE TABLE history_salary_records (id INTEGER PRIMARY KEY, period_id INTEGER, salary_type_id TEXT, salary_category TEXT, batch_id TEXT, name TEXT, id_card TEXT, values_json TEXT);
    CREATE TABLE operation_batches (id INTEGER PRIMARY KEY, sync_uid TEXT, kind TEXT, target_type TEXT, target_name TEXT, reason TEXT, meta_json TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE TRIGGER batch_uid AFTER INSERT ON operation_batches WHEN NEW.sync_uid IS NULL BEGIN UPDATE operation_batches SET sync_uid='test-batch-'||NEW.id WHERE id=NEW.id; END;
    CREATE TABLE record_change_logs (id INTEGER PRIMARY KEY, batch_id INTEGER, table_name TEXT, worksheet_name TEXT, record_id INTEGER, action TEXT, before_values TEXT, after_values TEXT);
    CREATE TABLE monthly_payroll_runs (id INTEGER PRIMARY KEY, year INTEGER, month INTEGER, archived_at TEXT, is_outdated INTEGER DEFAULT 0, outdated_at TEXT, outdated_reason TEXT, salary_push_status TEXT DEFAULT 'success', insurance_push_status TEXT DEFAULT 'success', voucher_push_status TEXT DEFAULT 'success');
    INSERT INTO monthly_payroll_runs(id,year,month) VALUES(1,2026,3);
  `)
})
afterEach(() => {
  state.db?.close()
  rmSync(state.root, { recursive: true, force: true })
})

describe('退休房补调整：比对', () => {
  it('3 月才调整，基数仍取上年 12 月历史，不读当前住房补贴', async () => {
    addDecemberHistory([{ idCard: 'A', housing: 1500 }])
    addRetired('A', 1520) // 年内另有变动，当前值不是基数
    addPension('A', 6548.7)
    const preview = await previewRetireeHousing({ filePath: FILE })
    expect(preview.basePeriod).toBe('2025-12')
    expect(preview.pensionPeriod).toBe('2026-03')
    expect(preview.changes).toMatchObject([{ idCard: 'A', previousDecember: 1500, pension: 6548.7, current: 1520, target: 1610, flag: 'normal' }])
  })

  it('缺上年 12 月记录、12 月为 0、缺养老金的人跳过并写明原因', async () => {
    addDecemberHistory([{ idCard: 'Z', housing: 0 }, { idCard: 'P', housing: 1400 }])
    addRetired('N', 1300)
    addRetired('Z', 0)
    addRetired('P', 1400)
    addPension('N', 6000)
    addPension('Z', 6000)
    const preview = await previewRetireeHousing({ filePath: FILE })
    expect(preview.changes).toEqual([])
    const reasons = preview.skipped.map((item) => item.reason).join('\n')
    expect(reasons).toContain('无上年12月退休记录')
    expect(reasons).toContain('基数无效')
    expect(reasons).toContain('没有该人员本期的基本养老金')
  })

  it('只取基本养老金、只取最新一期；同人多条跳过不求和', async () => {
    addDecemberHistory([{ idCard: 'A', housing: 1500 }, { idCard: 'B', housing: 1500 }, { idCard: 'C', housing: 1500 }])
    addRetired('A', 1500)
    addRetired('B', 1500)
    addRetired('C', 1500)
    addPension('A', 6000)
    addPension('A', 800, '202603', '职业年金')
    addPension('B', 6000)
    addPension('B', 6100)
    addPension('C', 5000, '202602') // C 最新一期没有：跳过，不用 2 月的数
    const preview = await previewRetireeHousing({ filePath: FILE })
    expect(preview.changes).toEqual([])
    expect(preview.unchanged).toBe(1) // A：(1500+6000)*0.2 = 1500，已是新标准
    expect(preview.skipped.map((item) => item.idCard).sort()).toEqual(['B', 'C'])
  })

  it('新房补低于当前的标出来', async () => {
    addDecemberHistory([{ idCard: 'A', housing: 1000 }])
    addRetired('A', 1600)
    addPension('A', 5000)
    const preview = await previewRetireeHousing({ filePath: FILE })
    expect(preview.changes[0]).toMatchObject({ target: 1200, flag: 'decrease' })
  })

  it('选的不是人员明细导出、缺上年 12 月整期历史：直接报错', async () => {
    state.pensionRows = [{ 姓名: '甲', 岗位工资: 100 }]
    await expect(previewRetireeHousing({ filePath: FILE })).rejects.toThrow('不像人员明细导出')
    state.pensionRows = []
    addRetired('A', 1500)
    addPension('A', 6000)
    await expect(previewRetireeHousing({ filePath: FILE })).rejects.toThrow('回补')
  })
})

describe('退休房补调整：写入', () => {
  it('R-GZ-20261014-15 工资期间变化必须重新确认', async () => {
    addDecemberHistory([{ idCard: 'A', housing: 1500 }]); addRetired('A', 1500); addPension('A', 6548.7)
    const preview = await previewRetireeHousing({ filePath: FILE })
    state.period = { ...state.period, month: state.period.month + 1 }
    const result = await applyRetireeHousing({ filePath: FILE, selectedKeys: preview.changes.map(c => c.key) })
    expect(result.updatedRows).toBe(0)
    expect(housingOf('A')).toBe(1500)
  })
  it('R-GZ-20261014-15 预览后房补现值变化不降低工资', async () => {
    addDecemberHistory([{ idCard: 'A', housing: 1500 }]); addRetired('A', 1500); addPension('A', 6548.7)
    const preview = await previewRetireeHousing({ filePath: FILE })
    state.db!.exec(`UPDATE "退休工资" SET "住房补贴"=2000 WHERE "证件号码"='A'`)
    const result = await applyRetireeHousing({ filePath: FILE, selectedKeys: preview.changes.map(c => c.key) })
    expect(result.updatedRows).toBe(0)
    expect(housingOf('A')).toBe(2000)
  })
  it('房补写入成功但核算明细导出失败时明确返回部分完成', async () => {
    addDecemberHistory([{ idCard: 'A', housing: 1500 }])
    addRetired('A', 1500)
    addPension('A', 6548.7)
    state.failExport = true

    const preview = await previewRetireeHousing({ filePath: FILE })
    const result = await applyRetireeHousing({ filePath: FILE, selectedKeys: preview.changes.map(c => c.key) })

    expect(housingOf('A')).toBe(1610)
    expect(result.updatedRows).toBe(1)
    expect(result.detailPath).toBe('')
    expect(result.messages.join('\n')).toContain('已经写入，请勿重复执行')
    expect(result.messages.join('\n')).toContain('模拟核算明细导出失败')
  })

  it('写入只改勾选的人；再比对时已是新标准；重复写入不出错；可撤销', async () => {
    addDecemberHistory([{ idCard: 'A', housing: 1500 }, { idCard: 'B', housing: 1500 }])
    addRetired('A', 1500)
    addRetired('B', null) // 住房补贴为空也能写
    addPension('A', 6548.7)
    addPension('B', 6548.7)

    const preview = await previewRetireeHousing({ filePath: FILE })
    const result = await applyRetireeHousing({ filePath: FILE, selectedKeys: preview.changes.map(c => c.key) })
    expect(result.updatedRows).toBe(2)
    expect(housingOf('A')).toBe(1610)
    expect(housingOf('B')).toBe(1610)
    expect(result.detailPath).toContain('退休房补核算_')
    expect(state.db!.prepare('SELECT is_outdated FROM monthly_payroll_runs WHERE id=1').get()!.is_outdated).toBe(1)

    const again = await previewRetireeHousing({ filePath: FILE })
    expect(again.changes).toEqual([])
    expect(again.unchanged).toBe(2)
    expect((await applyRetireeHousing({ filePath: FILE, selectedKeys: ['A'] })).updatedRows).toBe(0)

    state.db!.exec(`UPDATE "退休工资" SET "住房补贴" = 1700 WHERE "证件号码" = 'B'`)
    state.db!.exec(`UPDATE monthly_payroll_runs SET is_outdated=0,outdated_at=NULL,outdated_reason=NULL,salary_push_status='success',insurance_push_status='success',voucher_push_status='success'`)
    // 上面那次没有可写的人，不留批次；撤销的就是真正的那次写入
    const reverted = await revertLastRetireeHousing()
    expect(housingOf('A')).toBe(1500)
    expect(housingOf('B')).toBe(1700) // 写入后被改过：不覆盖
    expect(reverted.skippedRows).toBe(1)
    expect(state.db!.prepare('SELECT is_outdated FROM monthly_payroll_runs WHERE id=1').get()!.is_outdated).toBe(1)
    await expect(revertLastRetireeHousing()).rejects.toThrow('没有可撤销')
  })
})
