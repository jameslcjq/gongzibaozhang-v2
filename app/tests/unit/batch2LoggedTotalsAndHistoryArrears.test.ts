import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  db: undefined as DatabaseSync | undefined,
  invalidated: [] as Array<{ worksheet: string; params: unknown[] }>
}))

const activeFields = [
  '证件号码', '姓名', '工资批次编码', '业务年度', '月份',
  '岗位工资', '薪级工资', '岗位津贴', '生活补贴',
  '绩效工资', '工作性津贴', '教（工）龄补贴', '特岗性津补贴',
  '交通费', '公车补贴', '住房补贴', '基础绩效奖', '补发工资',
  '其他一', '其他二', '其他三',
  '公积金', '养老保险缴费', '职业年金缴费', '医疗保险', '失业保险',
  '支出一', '支出二', '支出三',
  '补扣工资', '当月个人所得税', '应发工资', '代扣工资', '代扣合计', '实发合计'
]
const retiredFields = [
  '证件号码', '姓名', '工资批次编码', '业务年度', '月份',
  '住房补贴', '补发工资', '其他一', '代扣工资', '应发工资小计', '实发合计'
]

vi.mock('../../src/main/config/paths', () => ({
  getTempPath: () => '/unused-batch2-logged',
  getSalaryPeriodOutputPath: () => '/unused-batch2-logged',
  getUniqueDataOutputPath: () => '/unused-batch2-logged'
}))
vi.mock('../../src/main/db/connection', () => ({
  getDatabase: async () => state.db,
  get: async (_db: unknown, sql: string, params: unknown[] = []) => state.db!.prepare(sql).get(...(params as [])),
  all: async (_db: unknown, sql: string, params: unknown[] = []) => state.db!.prepare(sql).all(...(params as [])),
  run: async (_db: unknown, sql: string, params: unknown[] = []) => { state.db!.prepare(sql).run(...(params as [])) },
  runWithLastId: async (_db: unknown, sql: string, params: unknown[] = []) => {
    const res = state.db!.prepare(sql).run(...(params as []))
    return { lastId: Number(res.lastInsertRowid), changes: res.changes }
  }
}))
vi.mock('../../src/main/db/schema', () => ({
  quoteIdentifier: (s: string) => `"${s}"`,
  getWorksheetLocalColumns: (ws: { name: string }) => {
    const list = ws.name === '退休工资' ? retiredFields : activeFields
    return list.map((name) => ({ columnName: name, field: { name, controlType: 6 } }))
  }
}))
vi.mock('../../src/main/services/worksheetTable', () => ({
  getWorksheetByName: (name: string) => {
    const list = name === '退休工资' ? retiredFields : activeFields
    return { name, worksheetId: name, fields: list.map((f) => ({ name: f, fieldId: f, type: 'number', controlType: 6 })) }
  },
  tableNameOf: (s: { name: string }) => `"${s.name}"`
}))
vi.mock('../../src/main/services/monthly-payroll/invalidateWorksheetPayrollRuns', () => ({
  invalidateWorksheetPayrollRuns: async (_db: unknown, ws: { name: string }, _where: string, params: unknown[]) => {
    state.invalidated.push({ worksheet: ws.name, params })
  }
}))
vi.mock('../../src/main/services/localSalaryCycle', () => ({
  resolveCurrentSalaryPeriod: async () => ({ year: 2026, month: 10 })
}))
vi.mock('../../src/main/services/unitSettings', () => ({
  readUnitSettings: async () => ({ unitImportCode: 'TEST', unitFullName: '虚构学校' })
}))

import { applyLoggedUpdates, revertLatestLoggedUpdates } from '../../src/main/services/loggedFieldUpdates'
import { loadActiveSideTotals } from '../../src/main/services/temporary-payroll/activeSideTotals'

beforeEach(() => {
  state.invalidated = []
  state.db = new DatabaseSync(':memory:')
  const activeCols = activeFields.map((f) => `"${f}" ${['证件号码', '姓名', '工资批次编码'].includes(f) ? 'TEXT' : 'REAL DEFAULT 0'}`).join(', ')
  const retiredCols = retiredFields.map((f) => `"${f}" ${['证件号码', '姓名', '工资批次编码'].includes(f) ? 'TEXT' : 'REAL DEFAULT 0'}`).join(', ')
  state.db.exec(`
    CREATE TABLE app_settings (key TEXT PRIMARY KEY, value TEXT, updated_at TEXT);
    CREATE TABLE operation_batches (id INTEGER PRIMARY KEY AUTOINCREMENT, sync_uid TEXT, kind TEXT, target_type TEXT, target_name TEXT, reason TEXT, meta_json TEXT);
    CREATE TRIGGER batch_uid AFTER INSERT ON operation_batches WHEN NEW.sync_uid IS NULL BEGIN UPDATE operation_batches SET sync_uid='b-'||NEW.id WHERE id=NEW.id; END;
    CREATE TABLE record_change_logs (id INTEGER PRIMARY KEY AUTOINCREMENT, batch_id INTEGER, table_name TEXT, worksheet_name TEXT, record_id INTEGER, action TEXT, before_values TEXT, after_values TEXT);
    CREATE TABLE "在职工资" (id INTEGER PRIMARY KEY AUTOINCREMENT, sync_uid TEXT, ${activeCols}, md_updated_at TEXT);
    CREATE TABLE "退休工资" (id INTEGER PRIMARY KEY AUTOINCREMENT, sync_uid TEXT, ${retiredCols}, md_updated_at TEXT);
    CREATE TABLE history_salary_periods (id INTEGER PRIMARY KEY, unit_key TEXT, year INTEGER, month INTEGER);
    CREATE TABLE history_salary_records (id INTEGER PRIMARY KEY, period_id INTEGER, salary_type_id TEXT, id_card TEXT, name TEXT, batch_id TEXT, values_json TEXT);
    CREATE TABLE monthly_payroll_runs (id INTEGER PRIMARY KEY, year INTEGER, month INTEGER, unit_full_name TEXT, tax_field TEXT, data_source_mode TEXT, report_snapshot TEXT, is_outdated INTEGER DEFAULT 0, archived_at TEXT, created_at TEXT);
  `)
  state.db.prepare('INSERT INTO app_settings (key, value) VALUES (?, ?)').run(
    'monthly-payroll',
    JSON.stringify({ dataSourceMode: 'integrated', taxField: '补扣工资' })
  )
})

afterEach(() => {
  state.db?.close()
})

describe('R-AUDIT-20261126-05 调资、乡镇补贴及退休房补调整/撤销当场重算合计', () => {
  it('在职工资写入调资/乡镇补贴后立即重算应发与实发，预处理后再撤销也准确算回原合计', async () => {
    state.db!.prepare(`
      INSERT INTO "在职工资" (id, sync_uid, "证件号码", "姓名", "工资批次编码", "业务年度", "月份", "岗位工资", "其他一", "养老保险缴费", "补扣工资", "应发工资", "代扣工资", "代扣合计", "实发合计")
      VALUES (1, 'uid-active-1', '320101199001010011', '虚构甲', '001', 2026, 10, 3000, 200, 300, 50, 3200, 350, 0, 2850)
    `).run()
    const before = state.db!.prepare('SELECT * FROM "在职工资" WHERE id = 1').get() as Record<string, unknown> & { id: number }

    // 模拟调资 + 乡镇补贴写入：岗位工资 3000 -> 3500，其他一 200 -> 400
    await applyLoggedUpdates({
      kind: 'salary-brief.apply',
      targetName: '在职工资',
      reason: '调资写入',
      updates: [{ worksheetName: '在职工资', row: before, after: { 岗位工资: 3500, 其他一: 400 } }]
    })

    const afterApply = state.db!.prepare('SELECT "岗位工资" AS post, "其他一" AS rural, "应发工资" AS payable, "代扣工资" AS ded, "实发合计" AS net FROM "在职工资" WHERE id = 1').get()
    expect(afterApply).toEqual({ post: 3500, rural: 400, payable: 3900, ded: 350, net: 3550 })
    expect(state.invalidated).toContainEqual({ worksheet: '在职工资', params: [1] })

    // 模拟期间发生预处理（例如个税变化到 70，导致代扣工资/实发合计发生变化）
    state.db!.prepare('UPDATE "在职工资" SET "补扣工资" = 70, "代扣工资" = 370, "实发合计" = 3530 WHERE id = 1').run()

    // 撤销调资写入：分项退回，且应发/实发重新按当前代扣重算（3200 - 370 = 2830），不滞留在 3530/3900
    const reverted = await revertLatestLoggedUpdates({
      applyKind: 'salary-brief.apply',
      revertKind: 'salary-brief.revert',
      reason: '撤销调资',
      emptyMessage: '无记录'
    })
    expect(reverted.restoredRows).toBe(1)
    const afterRevert = state.db!.prepare('SELECT "岗位工资" AS post, "其他一" AS rural, "应发工资" AS payable, "代扣工资" AS ded, "实发合计" AS net FROM "在职工资" WHERE id = 1').get()
    expect(afterRevert).toEqual({ post: 3000, rural: 200, payable: 3200, ded: 370, net: 2830 })
  })

  it('退休工资房补调整及撤销均当场重算应发工资小计与实发合计', async () => {
    state.db!.prepare(`
      INSERT INTO "退休工资" (id, sync_uid, "证件号码", "姓名", "工资批次编码", "业务年度", "月份", "住房补贴", "补发工资", "代扣工资", "应发工资小计", "实发合计")
      VALUES (1, 'uid-retired-1', '320101195501010011', '虚构退休甲', '001', 2026, 10, 1000, 100, 50, 1100, 1050)
    `).run()
    const before = state.db!.prepare('SELECT * FROM "退休工资" WHERE id = 1').get() as Record<string, unknown> & { id: number }

    await applyLoggedUpdates({
      kind: 'new-housing-subsidy.apply',
      targetName: '退休工资',
      reason: '退休房补写入',
      updates: [{ worksheetName: '退休工资', row: before, after: { 住房补贴: 1300 } }]
    })
    expect(state.db!.prepare('SELECT "住房补贴" AS h, "应发工资小计" AS p, "实发合计" AS n FROM "退休工资" WHERE id = 1').get())
      .toEqual({ h: 1300, p: 1400, n: 1350 })

    await revertLatestLoggedUpdates({
      applyKind: 'new-housing-subsidy.apply',
      revertKind: 'new-housing-subsidy.revert',
      reason: '撤销退休房补',
      emptyMessage: '无记录'
    })
    expect(state.db!.prepare('SELECT "住房补贴" AS h, "应发工资小计" AS p, "实发合计" AS n FROM "退休工资" WHERE id = 1').get())
      .toEqual({ h: 1000, p: 1100, n: 1050 })
  })
})

describe('R-AUDIT-20261126-07 历史月份保险补缴不被误计为个税', () => {
  it('读取历史月份已登记的 monthly-payroll.deduction-classification，剔除保险补缴后再核对个税', async () => {
    const fixture = (await import('../fixtures/payroll-deduction-classification.json')).default
    const entry = fixture.entries[0]

    state.db!.prepare('INSERT INTO history_salary_periods VALUES (1, ?, 2026, 9)').run('TEST|虚构学校')
    state.db!.prepare(`
      INSERT INTO history_salary_records VALUES (1, 1, 'local-active', ?, ?, ?, ?)
    `).run(entry.idCard, entry.name, entry.batchCode, JSON.stringify({ 补扣工资: 115.31, 当月个人所得税: 0 }))
    state.db!.prepare(`
      INSERT INTO monthly_payroll_runs (year, month, unit_full_name, tax_field, data_source_mode, is_outdated, archived_at, created_at)
      VALUES (2026, 9, '虚构学校', '补扣工资', 'integrated', 0, '2026-09-30', '2026-09-30')
    `).run()

    // 历史月份（2026-09）与当前月份（2026-10）各有一条分类记录，必须只使用 2026-09 的记录
    state.db!.prepare('INSERT INTO operation_batches (kind, meta_json) VALUES (?, ?)').run(
      'monthly-payroll.deduction-classification',
      JSON.stringify({ ...fixture, unitName: '虚构学校', period: '2026-09' })
    )
    state.db!.prepare('INSERT INTO operation_batches (kind, meta_json) VALUES (?, ?)').run(
      'monthly-payroll.deduction-classification',
      JSON.stringify({
        ...fixture,
        unitName: '虚构学校',
        period: '2026-10',
        entries: [{ ...entry, amount: 10, insurance: { pension: 10, annuity: 0, medical: 0, unemployment: 0 } }]
      })
    )

    const result = await loadActiveSideTotals('2026-09')
    // 115.31 - 95.31 = 20.00（不能因 kind 拼错而误算为 115.31，也不能混用 2026-10 的 10 元）
    expect(result.personalTax).toBe(20)
  })
})
