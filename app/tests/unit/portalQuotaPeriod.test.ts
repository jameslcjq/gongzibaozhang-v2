import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { computeSalaryQuotaMatchLocalSummary } from '../../src/main/services/monthly-payroll/quotaMatchLocalSummary'

const state = vi.hoisted(() => ({ db: undefined as DatabaseSync | undefined, period: vi.fn() }))
vi.mock('../../src/main/db/connection', () => ({
  getDatabase: async () => state.db,
  all: async (_db: unknown, sql: string, args: number[]) => state.db!.prepare(sql).all(...args)
}))
vi.mock('../../src/main/services/localSalaryCycle', () => ({ resolveCurrentSalaryPeriod: state.period }))
vi.mock('../../src/main/services/monthly-payroll/monthlyPayrollDataLoaders', () => ({
  loadIntegratedActiveAggregates: async () => ({}),
  loadIntegratedSimpleAggregates: async () => ({}),
  loadTraffic002Total: async () => 0,
  loadActiveActualPayTotalsByBatch: async () => ({})
}))
beforeEach(() => {
  state.period.mockResolvedValue({ year: 2027, month: 1 })
  state.db = new DatabaseSync(':memory:')
  state.db.exec(`CREATE TABLE monthly_payroll_runs (
    id INTEGER, year INTEGER, month INTEGER, active_actual_pay REAL, survivor_actual_pay REAL,
    retired_housing_actual_pay REAL, retired_housing REAL, actual_pay REAL,
    is_outdated INTEGER, archived_at TEXT, created_at TEXT);
    INSERT INTO monthly_payroll_runs VALUES
      (1,2026,1,101,0,0,0,101,0,NULL,'2026-01'),
      (2,2026,12,102,0,0,0,102,0,NULL,'2026-12'),
      (3,2027,1,207.13,0.21,0.33,0,207.67,0,NULL,'2027-01-01'),
      (4,2027,1,100,0,0,0,100,1,NULL,'2027-01-02'),
      (5,2027,1,100,0,0,0,100,0,'2027-01-03','2027-01-03');`)
})
afterEach(() => state.db?.close())

it('月结后额度匹配只取三表当前年月的有效报账，金额精确到分', async () => {
  expect(await computeSalaryQuotaMatchLocalSummary()).toMatchObject({
    ok: true, period: { year: 2027, month: 1 }, actualPayTotal: 207.67
  })
  expect(await computeSalaryQuotaMatchLocalSummary({ runId: 3 })).toMatchObject({ ok: true, actualPayTotal: 207.67 })
})

it('送审拒绝去年同月、上月、过期和已月结记录', async () => {
  for (const runId of [1, 2, 4, 5]) {
    expect(await computeSalaryQuotaMatchLocalSummary({ runId })).toMatchObject({ ok: false })
  }
  expect(await computeSalaryQuotaMatchLocalSummary({ year: 2026, month: 1 })).toMatchObject({ ok: false })
})

it('三表期间不明确时不取电脑日期', async () => {
  state.period.mockRejectedValueOnce(new Error('存在多个月份'))
  expect(await computeSalaryQuotaMatchLocalSummary()).toMatchObject({ ok: false, message: '存在多个月份' })
})
