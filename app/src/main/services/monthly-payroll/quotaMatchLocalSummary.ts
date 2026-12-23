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

async function readLightweightRunPayTotal(
  period: { year: number; month: number },
  options?: QuotaMatchSummaryOptions
): Promise<number> {
  if ((options?.year != null && options.year !== period.year) ||
      (options?.month != null && options.month !== period.month)) {
    throw new Error('报账记录与本地工资期不一致，请重新核对工资年月。')
  }
  const database = await getDatabase()
  const rows = await all<Record<string, unknown>>(
    database,
    `SELECT active_actual_pay, survivor_actual_pay, retired_housing_actual_pay, retired_housing, actual_pay
       FROM monthly_payroll_runs
      WHERE year = ? AND month = ? AND COALESCE(is_outdated, 0) = 0 AND archived_at IS NULL
        ${options?.runId != null ? 'AND id = ?' : ''}
      ORDER BY created_at DESC, id DESC LIMIT 1`,
    options?.runId != null ? [period.year, period.month, options.runId] : [period.year, period.month]
  )
  const row = rows[0]
  if (!row) throw new Error(`未找到${period.year}年${period.month}月有效的未月结报账记录，请核对工资期和报账状态。`)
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
    const period = await resolveCurrentSalaryPeriod()
    const [active, retired, other, traffic002Total, actualPayTotal, activeBatchActualPayTotals] =
      await Promise.all([
        loadIntegratedActiveAggregates({ batchCode: '001' }),
        loadIntegratedSimpleAggregates('退休工资'),
        loadIntegratedSimpleAggregates('其他工资'),
        loadTraffic002Total(),
        readLightweightRunPayTotal(period, options),
        loadActiveActualPayTotalsByBatch()
      ])
    return {
      ok: true,
      period,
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
