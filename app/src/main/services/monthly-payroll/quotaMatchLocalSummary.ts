import type { SalaryQuotaMatchLocalSummary } from '../../../shared/types'
import { all, getDatabase } from '../../db/connection'
import { resolveCurrentSalaryPeriod } from '../localSalaryCycle'
import {
  loadActiveActualPayTotalsByBatch,
  loadIntegratedActiveAggregates,
  loadIntegratedSimpleAggregates,
  loadTraffic002Total
} from './monthlyPayrollDataLoaders'

const EMPTY_SUMMARY: SalaryQuotaMatchLocalSummary = {
  ok: false,
  activeOtherOneTotal: 0,
  activeBasicPerformanceTotal: 0,
  activeHousingTotal: 0,
  activeAllowanceTotal: 0,
  retiredHousingTotal: 0,
  retiredBackpayTotal: 0,
  retiredActualPayTotal: 0,
  otherActualPayTotal: 0,
  actualPayTotal: 0,
  traffic002Total: 0
}

export type QuotaMatchSummaryOptions = {
  year?: number
  month?: number
  runId?: number
}

async function resolveTargetSummaryPeriod(
  options?: QuotaMatchSummaryOptions
): Promise<{ year: number; month: number }> {
  if (
    options &&
    Number.isInteger(options.year) &&
    Number.isInteger(options.month) &&
    (options.month as number) >= 1 &&
    (options.month as number) <= 12
  ) {
    return { year: Number(options.year), month: Number(options.month) }
  }
  try {
    return await resolveCurrentSalaryPeriod()
  } catch {
    const now = new Date()
    return { year: now.getFullYear(), month: now.getMonth() + 1 }
  }
}

async function readLightweightRunPayTotal(
  options?: QuotaMatchSummaryOptions
): Promise<number> {
  const database = await getDatabase()
  let rows: Array<Record<string, unknown>>
  if (options?.runId && Number.isInteger(options.runId) && options.runId > 0) {
    rows = await all<Record<string, unknown>>(
      database,
      `SELECT active_actual_pay, survivor_actual_pay, retired_housing_actual_pay, retired_housing, actual_pay
         FROM monthly_payroll_runs
        WHERE id = ? AND COALESCE(is_outdated, 0) = 0
        LIMIT 1`,
      [options.runId]
    )
  } else {
    const period = await resolveTargetSummaryPeriod(options)
    rows = await all<Record<string, unknown>>(
      database,
      `SELECT active_actual_pay, survivor_actual_pay, retired_housing_actual_pay, retired_housing, actual_pay
         FROM monthly_payroll_runs
        WHERE year = ? AND month = ? AND COALESCE(is_outdated, 0) = 0
        ORDER BY created_at DESC, id DESC
        LIMIT 1`,
      [period.year, period.month]
    )
  }
  const row = rows[0]
  if (!row) return 0
  const survivor = Number(row.survivor_actual_pay ?? 0)
  const retired =
    row.retired_housing_actual_pay !== null && row.retired_housing_actual_pay !== undefined
      ? Number(row.retired_housing_actual_pay)
      : Number(row.retired_housing ?? 0)
  const active =
    row.active_actual_pay !== null && row.active_actual_pay !== undefined
      ? Number(row.active_actual_pay)
      : Math.max(0, Number(row.actual_pay ?? 0) - survivor - retired)
  return Math.round((active + survivor + retired) * 100) / 100
}

export async function computeSalaryQuotaMatchLocalSummary(
  options?: QuotaMatchSummaryOptions
): Promise<SalaryQuotaMatchLocalSummary> {
  try {
    const [active, retired, other, traffic002Total, actualPayTotal, activeBatchActualPayTotals] =
      await Promise.all([
        loadIntegratedActiveAggregates({ batchCode: '001' }),
        loadIntegratedSimpleAggregates('退休工资'),
        loadIntegratedSimpleAggregates('其他工资'),
        loadTraffic002Total(),
        readLightweightRunPayTotal(options),
        loadActiveActualPayTotalsByBatch()
      ])
    return {
      ok: true,
      activeOtherOneTotal: active.其他一,
      activeBasicPerformanceTotal: active.基础性绩效,
      activeHousingTotal: active.住房补贴,
      activeAllowanceTotal: active.教龄津贴,
      retiredHousingTotal: retired.住房补贴,
      retiredBackpayTotal: retired.补发工资,
      retiredActualPayTotal: retired.实发合计,
      otherActualPayTotal: other.实发合计,
      actualPayTotal,
      traffic002Total,
      activeBatchActualPayTotals,
      activeTraffic001Total: active.交通补贴
    }
  } catch (error) {
    return {
      ...EMPTY_SUMMARY,
      message: error instanceof Error ? error.message : String(error)
    }
  }
}
