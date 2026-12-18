import { all, run, type DatabaseConnection } from '../../db/connection'
import { getWorksheetLocalColumns, quoteIdentifier } from '../../db/schema'
import { isIntegratedSalaryWorksheet } from '../../../shared/integratedSalaryImportMode'
import type { WorksheetMeta } from '../../../shared/types'
import { toPayrollPeriod, type PayrollPeriod } from './payrollPeriod'

/** 本地改工资时的失效原因。 */
const LOCAL_EDIT_REASON = '本地工资数据已修改，请重新生成报表'

/**
 * 把受影响期间的未归档报表标为过期，已推送成功的同时标成待重推。
 *
 * UPDATE 语句只有 `markRunsOutdated` 一份：本地改工资（按期间）、同步收到对方的工资
 * 变更（按指纹逐条判定后按 id）都走它。多写一份 SQL 就会多一条迟早忘记同步修改的分叉。
 *
 * `allPeriods` 是保守兜底：期间解析不出来时，没有证据说明哪些未归档报表仍然有效。
 */
export async function markPayrollRunsOutdatedForPeriods(
  database: DatabaseConnection,
  periods: readonly PayrollPeriod[],
  options: { reason: string; allPeriods?: boolean }
): Promise<void> {
  const allPeriods = options.allPeriods === true
  if (!allPeriods && !periods.length) return
  await markRunsOutdated(
    database,
    allPeriods ? '1 = 1' : periods.map(() => '(year = ? AND month = ?)').join(' OR '),
    allPeriods ? [] : periods.flatMap((period) => [period.year, period.month]),
    options.reason
  )
}

/** 按记录 id 标过期。同步接收时逐条判断过指纹，只标确实对不上的那几条。 */
export async function markPayrollRunsOutdatedByIds(
  database: DatabaseConnection,
  runIds: readonly number[],
  reason: string
): Promise<void> {
  if (!runIds.length) return
  await markRunsOutdated(database, `id IN (${runIds.map(() => '?').join(', ')})`, [...runIds], reason)
}

async function markRunsOutdated(
  database: DatabaseConnection,
  scopeSql: string,
  scopeParams: unknown[],
  reason: string
): Promise<void> {
  await run(
    database,
    `UPDATE monthly_payroll_runs SET
       is_outdated = 1, outdated_at = COALESCE(outdated_at, ?),
       outdated_reason = COALESCE(outdated_reason, ?),
       insurance_push_status = CASE WHEN insurance_push_status = 'success' THEN 'needs-repush' ELSE insurance_push_status END,
       voucher_push_status = CASE WHEN voucher_push_status = 'success' THEN 'needs-repush' ELSE voucher_push_status END,
       salary_push_status = CASE WHEN salary_push_status = 'success' THEN 'needs-repush' ELSE salary_push_status END
     WHERE archived_at IS NULL
       AND (
         COALESCE(is_outdated, 0) = 0
         OR insurance_push_status = 'success'
         OR voucher_push_status = 'success'
         OR salary_push_status = 'success'
       )
       AND (${scopeSql})`,
    [new Date().toISOString(), reason, ...scopeParams]
  )
}

/** 在工资写事务内调用；删除/改期间之前也要调用，保留原期间的失效范围。 */
export async function invalidateWorksheetPayrollRuns(
  database: DatabaseConnection,
  worksheet: WorksheetMeta,
  whereSql = '1 = 1',
  params: unknown[] = []
): Promise<void> {
  if (!isIntegratedSalaryWorksheet(worksheet.name)) return
  const columns = getWorksheetLocalColumns(worksheet)
  const year = columns.find(column => column.field.name === '业务年度')?.columnName
  const month = columns.find(column => column.field.name === '月份')?.columnName
  if (!year || !month) throw new Error(`${worksheet.name}缺少业务年度或月份，不能安全修改工资`)
  const rows = await all<{ year: unknown; month: unknown }>(database,
    `SELECT DISTINCT ${quoteIdentifier(year)} AS year, ${quoteIdentifier(month)} AS month
     FROM ${quoteIdentifier(worksheet.name)} WHERE ${whereSql}`, params)
  if (!rows.length) return
  const periods = rows.map(row => toPayrollPeriod(row.year, row.month))
  // 无效期间不能证明哪些未归档报表仍有效，保守要求重新生成。
  const valid = periods.filter((period): period is NonNullable<typeof period> => Boolean(period))
  await markPayrollRunsOutdatedForPeriods(database, valid, {
    reason: LOCAL_EDIT_REASON,
    allPeriods: valid.length !== periods.length
  })
}
