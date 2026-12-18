import type {
  MonthlyPayrollReportSheet,
  MonthlyPayrollVoucherPageCounts
} from '../../../shared/types'
import { getReportPrintProfile } from '../../../shared/reportPrintSettings'
import { normalizeSalaryPrintPaper } from '../../../shared/salaryPrintPaper'
import { readMonthlyPayrollPrintSettings } from '../printSettings'
import { countReportSheetPrintPages } from './salaryHtmlPrintService'

export const VOUCHER_ATTACHMENT_PAGES_COLUMN = '附件页数'
export const RETIRED_HOUSING_REPORT_SHEET_NAME = '退休房补'
export const LEGACY_RETIRED_HOUSING_REPORT_SHEET_NAME = '退休工资'

const RETIRED_HOUSING_REPORT_SHEET_NAMES = new Set<string>([
  RETIRED_HOUSING_REPORT_SHEET_NAME,
  LEGACY_RETIRED_HOUSING_REPORT_SHEET_NAME
])

/**
 * 统计「退休房补」按当前工资表打印设置实际渲染出的页数。
 * 渲染不可用时退回「每页 20 行」估算，保证生成/查看不被挡住。
 */
export async function countRetiredHousingPrintPages(
  sheets: MonthlyPayrollReportSheet[],
  warnPrefix = '按实际渲染统计退休房补页数失败，退回行数估算：'
): Promise<number> {
  const sheet = sheets.find((item) => RETIRED_HOUSING_REPORT_SHEET_NAMES.has(item.name))
  if (!sheet) return 0
  if (sheet.rows.length === 0) return 0
  try {
    const printSettings = await readMonthlyPayrollPrintSettings()
    const paper = normalizeSalaryPrintPaper(printSettings.salaryPaper)
    return await countReportSheetPrintPages(
      {
        name: RETIRED_HOUSING_REPORT_SHEET_NAME,
        rows: sheet.rows,
        merges: sheet.merges,
        columnWidths: sheet.columnWidths
      },
      paper,
      { 'retired-housing': getReportPrintProfile(printSettings, 'retired-housing', paper) }
    )
  } catch (error) {
    console.warn(warnPrefix, error)
    if (sheet.rows.length <= 3) return 1
    const dataCount = Math.max(0, sheet.rows.length - 3)
    return Math.max(1, Math.ceil(dataCount / 20))
  }
}

export function isSalaryVoucherRow(row: Array<string | number>): boolean {
  return String(row[0] ?? '').includes('工资')
}

export function applyVoucherPageCounts(
  sheets: MonthlyPayrollReportSheet[],
  counts: MonthlyPayrollVoucherPageCounts
): void {
  const sheet = sheets.find((item) => item.name === '报销凭证')
  if (!sheet) return
  let pageColumnIndex = sheet.columns.indexOf(VOUCHER_ATTACHMENT_PAGES_COLUMN)
  if (pageColumnIndex < 0) {
    sheet.columns.push(VOUCHER_ATTACHMENT_PAGES_COLUMN)
    pageColumnIndex = sheet.columns.length - 1
  }
  for (const row of sheet.rows) {
    row[pageColumnIndex] = isSalaryVoucherRow(row)
      ? counts.salaryAttachmentPages
      : counts.insuranceAttachmentPages
  }
}
