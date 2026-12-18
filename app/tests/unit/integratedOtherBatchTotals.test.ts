import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
const state = vi.hoisted(() => ({ db: null as any }))
vi.mock('../../src/main/db/connection', () => ({
  getDatabase: async () => state.db,
  all: async (_db: unknown, sql: string, params: any[] = []) => state.db.prepare(sql).all(...params),
  run: async (_db: unknown, sql: string, params: any[] = []) => state.db.prepare(sql).run(...params)
}))
vi.mock('../../src/main/services/worksheetTable', () => ({ getWorksheetByName: (name: string) => ({ name }), tableNameOf: (s: any) => `"${s.name}"` }))
vi.mock('../../src/main/db/schema', () => ({
  quoteIdentifier: (s: string) => `"${s}"`,
  getWorksheetLocalColumns: () => ['证件号码', '姓名', '工资批次编码', '住房补贴', '代扣工资', '应发工资小计', '实发合计']
    .map(name => ({ columnName: name, field: { name, controlType: ['住房补贴', '代扣工资', '应发工资小计', '实发合计'].includes(name) ? 6 : 2 } }))
}))
import { recomputeIntegratedOtherLikeWorksheet, loadIntegratedRows } from '../../src/main/services/monthly-payroll/integratedPayroll'
beforeEach(() => {
  state.db = new DatabaseSync(':memory:')
  for (const name of ['退休工资', '其他工资']) {
    state.db.exec(`CREATE TABLE "${name}" (id INTEGER PRIMARY KEY, 证件号码 TEXT, 姓名 TEXT, 工资批次编码 TEXT,
      住房补贴 REAL, 代扣工资 REAL, 应发工资小计 REAL, 实发合计 REAL, md_updated_at TEXT)`)
    const insert = state.db.prepare(`INSERT INTO "${name}" VALUES (?, 'TEST-A', '虚构人员', ?, ?, ?, 0, 0, NULL)`)
    insert.run(1, '001', 999, 0) // 同批旧行必须排除
    insert.run(2, '001', 100, 10)
    insert.run(3, '002', 200, 20)
  }
})
afterEach(() => state.db.close())
it.each(['退休工资', '其他工资'] as const)('R-GZ-20261014-07: %s counts one person and all current batches', async (name) => {
  expect(await recomputeIntegratedOtherLikeWorksheet(name)).toEqual({ rowCount: 1, actualPayTotal: 270 })
  const rows = state.db.prepare(`SELECT id, 实发合计 FROM "${name}" ORDER BY id`).all()
  expect(rows.map((r: any) => r.实发合计)).toEqual([0, 90, 180])
  const report = await loadIntegratedRows(name)
  expect(report).toHaveLength(1)
  expect(report[0].values['实发合计']).toBe(270)
})
