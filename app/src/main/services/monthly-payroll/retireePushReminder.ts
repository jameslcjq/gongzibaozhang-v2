import { all, getDatabase } from '../../db/connection'
import type { SalaryPeriod } from '../../../shared/salaryPeriod'
import { listPeriodPushFileResults } from './monthlyPayrollRuns'
import { previousSalaryPeriod } from './retireeHousingChangeFile'

/**
 * 生成本月报表时，提醒上月的工资回传（在职工资导入、退休变动、退休补发）是否记录过推送成功。
 *
 * 只提醒，不自动跨月补推：月结代表本地认可无误，上月自动推送失败后用户可能已经
 * 在一体化里手工改好了，所以措辞只说"没有记录到成功"，不断言一体化没更新。
 * 判断按逐文件结果，不看"工资"整体状态——退休变动成功、补发失败时整体是失败。
 */
export async function previousRetireePushReminder(period: SalaryPeriod): Promise<string[]> {
  const previous = previousSalaryPeriod(period)
  const database = await getDatabase()
  // 只取判断要用的三个标志，不把整份报表快照（可达数 MB）读出来解析。
  const rows = await all<{
    salary_import_path: string | null
    salary_push_status: string | null
    retired_salary_import_path: string | null
    retired_backpay_path: string | null
    has_salary_sheets: number | null
    has_retired_sheets: number | null
    snapshot_retired_backpay: string | null
  }>(
    database,
    `SELECT salary_import_path, salary_push_status, retired_salary_import_path, retired_backpay_path,
            CASE WHEN json_valid(report_snapshot) THEN json_type(report_snapshot, '$.salaryImportSheets') IS NOT NULL END AS has_salary_sheets,
            CASE WHEN json_valid(report_snapshot) THEN json_type(report_snapshot, '$.retiredSalaryImportSheets') IS NOT NULL END AS has_retired_sheets,
            CASE WHEN json_valid(report_snapshot) THEN json_extract(report_snapshot, '$.retiredBackpayPath') END AS snapshot_retired_backpay
       FROM monthly_payroll_runs
      WHERE year = ? AND month = ? AND archived_at IS NOT NULL
      ORDER BY archived_at DESC LIMIT 1`,
    [previous.year, previous.month]
  ).catch(() => [])
  const finalRun = rows[0]
  if (!finalRun) return []
  const hadRetiredSalary = Boolean(finalRun.retired_salary_import_path || finalRun.has_retired_sheets)
  const hadRetiredBackpay = Boolean(finalRun.retired_backpay_path || finalRun.snapshot_retired_backpay)
  const hadSalaryImport = Boolean(finalRun.salary_import_path || finalRun.has_salary_sheets)
  if (!hadRetiredSalary && !hadRetiredBackpay && !hadSalaryImport) return []

  const results = await listPeriodPushFileResults(previous.year, previous.month)
  const label = `${previous.year}年${previous.month}月`
  const warnings: string[] = []
  if (hadSalaryImport && !results.some((item) => item.kind === 'salary' && item.outcome === 'success')) {
    // 升级前推送的记录没有逐文件结果，只有整体状态：整体已成功就不误报。
    const legacySucceeded = finalRun.salary_push_status === 'success' && !results.some((item) => item.kind === 'salary')
    if (!legacySucceeded) warnings.push(`${label}的在职工资导入文件未记录自动推送成功，若已在一体化人工完成请核实`)
  }
  if (hadRetiredSalary && !results.some((item) => item.kind === 'retired-salary' && item.outcome === 'success')) {
    warnings.push(`${label}的退休房补变动文件未记录自动推送成功，若已在一体化人工完成请核实`)
  }
  if (hadRetiredBackpay) {
    const unknown = results.filter((item) => item.kind === 'retired-backpay' && item.outcome === 'unknown')
    const succeeded = results.some((item) => item.kind === 'retired-backpay' && item.outcome === 'success')
    if (unknown.length) {
      warnings.push(`${label}的退休补发有 ${unknown.length} 次上传结果不明，请到一体化核实是否已补发，避免重复`)
    } else if (!succeeded) {
      warnings.push(`${label}的退休补发文件未记录自动推送成功，若已在一体化人工完成请核实`)
    }
  }
  return warnings
}
