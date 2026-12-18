/**
 * 月度报表的表名。
 *
 * 表名同时是报表快照（monthly_payroll_runs.report_snapshot）里的标识，改名之后
 * 旧记录的快照里存的仍然是老名字。所以「写」用新名、「读」必须新旧都认，
 * 否则历史记录会读不出这张表——表格空白、页脚核对静默跳过、打印全部漏掉它。
 *
 * 主进程和渲染层都要按名字找这张表，各自散着写字面量迟早对不齐，统一放这里。
 */

export const PAYROLL_SUMMARY_SHEET_NAME = '工资汇总'

/** 2.5.18 起曾使用「工资发放汇总」。只用于识别旧快照，不再写入。 */
export const PREVIOUS_PAYROLL_SUMMARY_SHEET_NAME = '工资发放汇总'

/** 2.5.17 及以前叫「工退遗汇总」。只用于识别旧快照，不再写入。 */
export const LEGACY_PAYROLL_SUMMARY_SHEET_NAME = '工退遗汇总'

export function isPayrollSummarySheetName(name: string | undefined): boolean {
  return (
    name === PAYROLL_SUMMARY_SHEET_NAME ||
    name === PREVIOUS_PAYROLL_SUMMARY_SHEET_NAME ||
    name === LEGACY_PAYROLL_SUMMARY_SHEET_NAME
  )
}

export function payrollSummaryDisplayName(name: string): string {
  return isPayrollSummarySheetName(name) ? PAYROLL_SUMMARY_SHEET_NAME : name
}

export function payrollSummaryDisplayTitle(value: string | number): string | number {
  if (typeof value !== 'string') return value
  return value
    .replaceAll(PREVIOUS_PAYROLL_SUMMARY_SHEET_NAME, PAYROLL_SUMMARY_SHEET_NAME)
    .replaceAll(LEGACY_PAYROLL_SUMMARY_SHEET_NAME, PAYROLL_SUMMARY_SHEET_NAME)
}
