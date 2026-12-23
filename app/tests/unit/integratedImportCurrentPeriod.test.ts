import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
const state = vi.hoisted(() => ({ db: undefined as DatabaseSync | undefined }))
const sheets = ['在职工资', '退休工资', '其他工资'].map(name => ({ name, fields: [] }))
vi.mock('../../src/main/db/connection', () => ({ getDatabase: async () => state.db,
  all: async (_db: unknown, sql: string) => state.db!.prepare(sql).all() }))
vi.mock('../../src/main/db/schema', () => ({ quoteIdentifier: (s: string) => `"${s}"`,
  getWorksheetLocalColumns: () => ['业务年度', '月份'].map(name => ({ columnName: name, field: { name } })) }))
vi.mock('../../src/main/services/worksheetTable', () => ({ getWorksheetByName: (name: string) => ({ name }), tableNameOf: (s: any) => `"${s.name}"` }))
import { assertIntegratedAutoImportPeriod } from '../../src/main/services/monthly-payroll/integratedAutoImportGuard'
beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(new Date(2026, 9, 16))
  state.db = new DatabaseSync(':memory:')
  for (const s of sheets) state.db.exec(`CREATE TABLE "${s.name}" (业务年度 TEXT, 月份 TEXT)`)
})
afterEach(() => { state.db?.close(); vi.useRealTimers() })
const check = (month: number) => assertIntegratedAutoImportPeriod(state.db as any, sheets[0] as any, sheets as any, [{ 业务年度: 2026, 月份: month }], undefined)
it('R-GZ-20261013-11: an empty target cannot import next month while another salary table is still current', async () => {
  state.db!.exec(`INSERT INTO "退休工资" VALUES ('2026','10')`)
  await expect(check(11)).rejects.toThrow('月结')
  await expect(check(10)).resolves.toEqual({ year: 2026, month: 10 })
  state.db!.exec(`UPDATE "退休工资" SET 月份='11'`)
  await expect(check(11)).resolves.toEqual({ year: 2026, month: 11 })
})
it('R-GZ-20261013-11: initial empty tables accept a valid period but still reject abnormal future files', async () => {
  await expect(check(11)).resolves.toEqual({ year: 2026, month: 11 })
  await expect(check(12)).rejects.toThrow('最新期间')
})
it('R-GZ-20261013-11: already mixed salary periods cannot silently accept more rows', async () => {
  state.db!.exec(`INSERT INTO "在职工资" VALUES ('2026','11'); INSERT INTO "退休工资" VALUES ('2026','10')`)
  await expect(check(11)).rejects.toThrow('多个月份')
})

it.each([
  { 业务年度: 2026, 月份: '' },
  { 业务年度: '', 月份: 10 },
  { 业务年度: 2026, 月份: 0 },
  { 业务年度: 2026, 月份: 13 },
  { 业务年度: 2026, 月份: '未知' },
  { 业务年度: 2026 }
])('R-GZ-20261017-06: one valid row must not hide an invalid business period: %j', async (invalid) => {
  const before = state.db!.prepare('SELECT * FROM "在职工资"').all()
  await expect(assertIntegratedAutoImportPeriod(
    state.db as any, sheets[0] as any, sheets as any,
    [{ 姓名: '有效测试人员', 业务年度: 2026, 月份: 10 }, { 姓名: '待核实测试人员', ...invalid }],
    undefined
  )).rejects.toThrow(/第\s*2\s*条.*业务年度.*月份/)
  expect(state.db!.prepare('SELECT * FROM "在职工资"').all()).toEqual(before)
})

it('R-GZ-20261017-06: header normalization and repeated valid periods remain supported', async () => {
  await expect(assertIntegratedAutoImportPeriod(
    state.db as any, sheets[0] as any, sheets as any,
    [{ ' 业务 年度 ': '2026年', ' 月 份 ': '10月' }, { 业务年度: 2026, 月份: 10 }], undefined
  )).resolves.toEqual({ year: 2026, month: 10 })
})

it('手动导出跨年工资后，自动入库逐行核对年月，包括预览后的行', async () => {
  vi.setSystemTime(new Date(2026, 11, 23))
  const rows = Array.from({ length: 60 }, () => ({ 业务年度: 2027, 月份: '01' }))
  const verify = () => assertIntegratedAutoImportPeriod(state.db as any, sheets[0] as any, sheets as any, rows, undefined)
  await expect(verify()).resolves.toEqual({ year: 2027, month: 1 })
  rows[59].业务年度 = 2026
  await expect(verify()).rejects.toThrow(/多个业务期间/)
  await expect(assertIntegratedAutoImportPeriod(
    state.db as any, sheets[0] as any, sheets as any, [{ 业务年度: 2027, 月份: 2 }], undefined
  )).rejects.toThrow(/晚于/)
})
