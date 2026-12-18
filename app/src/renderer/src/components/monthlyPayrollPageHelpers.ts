import { isPayrollSummarySheetName } from '@shared/reportSheetNames'
import type { MonthlyPayrollDataSourceMode, MonthlyPayrollReconciliationResult, MonthlyPayrollReportSheet, MonthlyPayrollRun, MonthlyPayrollSourceKind, SalaryPrintPaper } from '@shared/types'
import { isRetiredHousingSheetName } from '../monthly-payroll/reportPresentation'

// monthlyPayrollPageHelpers：从组件抽出的纯工具/常量/类型（无响应式依赖）。

export const INSURANCE_VOUCHER_ATTACHMENT_PAGES = 7

export const VOUCHER_ATTACHMENT_PAGES_INDEX = 14

export const SALARY_WEB_SHEET_NAMES = ['公办在职', '遗属补助'] as const
export const INTEGRATED_SALARY_WEB_SHEET_NAMES = ['在职工资', '退休工资', '其他工资'] as const

export function insertSalaryWebTabsBeforeRetiredHousing(
  sheetNames: string[],
  enabled: boolean,
  mode: MonthlyPayrollDataSourceMode = 'salary-workbook'
): string[] {
  if (!enabled) return [...sheetNames]
  const selectedNames = mode === 'integrated' ? INTEGRATED_SALARY_WEB_SHEET_NAMES : SALARY_WEB_SHEET_NAMES
  const webNames = new Set<string>([...SALARY_WEB_SHEET_NAMES, ...INTEGRATED_SALARY_WEB_SHEET_NAMES])
  const names = sheetNames.filter((name) => !webNames.has(name))
  const retiredIndex = names.findIndex((name) => isRetiredHousingSheetName(name))
  names.splice(retiredIndex >= 0 ? retiredIndex : names.length, 0, ...selectedNames)
  return names
}

export function isSalaryWebSheetName(name: string | undefined): boolean {
  return Boolean(name && [...SALARY_WEB_SHEET_NAMES, ...INTEGRATED_SALARY_WEB_SHEET_NAMES].some((item) => item === name))
}

export function salaryWorkbookSheetCandidates(tabName: string | undefined): string[] | undefined {
  if (INTEGRATED_SALARY_WEB_SHEET_NAMES.some((name) => name === tabName)) return [tabName!]
  if (tabName === '公办在职') return ['公办在职']
  if (tabName === '遗属补助') return ['遗属补助', '遗补']
  return undefined
}

export function shouldApplyVoucherPageSummary(
  requestId: number,
  latestRequestId: number,
  requestedPaper: SalaryPrintPaper,
  currentPaper: SalaryPrintPaper
): boolean {
  return requestId === latestRequestId && requestedPaper === currentPaper
}

export function shouldApplySalaryPreviewResponse(
  requestId: number,
  latestRequestId: number
): boolean {
  return requestId === latestRequestId
}

/** 把界面上的 1 起始页码转换为 Electron 打印使用的 0 起始范围。 */
export function salaryPrintPageNumbersToRanges(
  pages: readonly number[] | undefined
): Array<{ from: number; to: number }> | undefined {
  if (!pages?.length) return undefined
  return pages.map((page) => ({ from: page - 1, to: page - 1 }))
}

export function splitAutomaticReportSheet(
  sheet: MonthlyPayrollReportSheet
): MonthlyPayrollReportSheet[] {
  const leftRowCount = 13
  const left: MonthlyPayrollReportSheet = {
    ...sheet,
    columns: sheet.columns.slice(0, 4),
    columnWidths: sheet.columnWidths?.slice(0, 4),
    rowHeights: sheet.rowHeights?.slice(0, leftRowCount),
    rows: sheet.rows.slice(0, leftRowCount).map((row) => row.slice(0, 4)),
    merges: ['A1:D1', 'C2:D2', 'A13:C13']
  }
  const right: MonthlyPayrollReportSheet = {
    ...sheet,
    columns: sheet.columns.slice(5, 12),
    columnWidths: sheet.columnWidths?.slice(5, 12),
    rowHeights: sheet.rowHeights,
    rows: sheet.rows.map((row) => row.slice(5, 12)),
    merges: ['A1:G1', 'A2:G2', 'A3:C3', 'E3:G3', 'D3:D19']
  }
  return [left, right]
}

export function firstVisibleSheetName(sheets: MonthlyPayrollReportSheet[]): string {
  return sheets.find((sheet) => !HIDDEN_TAB_SHEETS.has(sheet.name))?.name ?? sheets[0]?.name ?? ''
}

export function formatMoney(value: number): string {
  return value.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

/**
 * 历史记录里的 withholdingTotal 在两种来源下口径不同：
 * 工资表模式已经把个税计入“五险一金”，本地工资数据模式则将个税单独保存。
 */
export function historySocialTaxTotal(
  row: Pick<MonthlyPayrollRun, 'dataSourceMode' | 'withholdingTotal' | 'taxTotal'>
): number {
  const withholding = Number(row.withholdingTotal) || 0
  const tax = Number(row.taxTotal) || 0
  const total = row.dataSourceMode === 'integrated' ? withholding + tax : withholding
  return Math.round((total + Number.EPSILON) * 100) / 100
}

export type ProcessMode = 'salary' | 'salary-social'

export function periodKey(year: number, month: number): string {
  return `${year}-${String(month).padStart(2, '0')}`
}

export function parsePeriodKey(key: string): { year: number; month: number } {
  const [yearText, monthText] = key.split('-')
  const year = Number(yearText)
  const month = Number(monthText)
  const now = new Date()
  return {
    year: Number.isInteger(year) && year > 1900 ? year : now.getFullYear(),
    month: Number.isInteger(month) && month >= 1 && month <= 12 ? month : now.getMonth() + 1
  }
}

export function pickLatestMonthRun(rows: MonthlyPayrollRun[]): MonthlyPayrollRun | null {
  return [...rows].sort((a, b) => {
    const archivedDelta = Number(Boolean(b.archivedAt)) - Number(Boolean(a.archivedAt))
    if (archivedDelta) return archivedDelta
    return b.id - a.id
  })[0] ?? null
}

export function dataSourceModeText(mode?: MonthlyPayrollDataSourceMode | null): string {
  return mode === 'integrated' ? '本地工资数据' : '工资表 Excel 兼容模式'
}

export function dataSourceModeTagType(mode?: MonthlyPayrollDataSourceMode | null): 'success' | 'warning' {
  return mode === 'integrated' ? 'success' : 'warning'
}

export function reconciliationStatusText(
  status?: MonthlyPayrollReconciliationResult['status'] | null
): string {
  if (status === 'passed') return '通过'
  if (status === 'failed') return '未通过'
  if (status === 'warning') return '有提醒'
  return '未复核'
}

export function reconciliationTagType(
  status?: MonthlyPayrollReconciliationResult['status'] | null
): 'success' | 'warning' | 'danger' | 'info' {
  if (status === 'passed') return 'success'
  if (status === 'failed') return 'danger'
  if (status === 'warning') return 'warning'
  return 'info'
}

export function pushStatusText(status: MonthlyPayrollRun['insurancePushStatus'] | 'pending'): string {
  if (status === 'queued') return '推送中'
  if (status === 'success') return '已推送'
  if (status === 'unknown') return '待人工核实'
  if (status === 'failed') return '推送失败'
  if (status === 'needs-repush') return '需重推'
  return '未推送'
}

export function pushStatusTagType(
  status: MonthlyPayrollRun['insurancePushStatus'] | 'pending'
): 'success' | 'warning' | 'danger' | 'info' {
  if (status === 'success') return 'success'
  if (status === 'queued' || status === 'needs-repush' || status === 'unknown') return 'warning'
  if (status === 'failed') return 'danger'
  return 'info'
}

export function sourceKindText(kind: MonthlyPayrollSourceKind): string {
  if (kind === 'social') return '社保'
  if (kind === 'tax') return '个税'
  return '工资表'
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

export function isVoucherPrintSheet(name: string | undefined): boolean {
  return name === '报销凭证'
}

export function isReportPrintSheet(name: string | undefined): boolean {
  return (
    name === '自动生成' ||
    name === '五险一金' ||
    name === '校聘工资表' ||
    isPayrollSummarySheetName(name) ||
    isRetiredHousingSheetName(name)
  )
}

export type PrintPageSelection =
  | { ok: true; pages?: number[] }
  | { ok: false; message: string }

export const HIDDEN_TAB_SHEETS = new Set<string>()

const LEGACY_DATA_SOURCE_MODE_STORAGE_KEY = 'gongzi.monthlyPayroll.dataSourceMode'

export function readLegacyDataSourceMode(): MonthlyPayrollDataSourceMode | null {
  try {
    const raw = localStorage.getItem(LEGACY_DATA_SOURCE_MODE_STORAGE_KEY)
    if (raw === 'integrated' || raw === 'salary-workbook') return raw
    return null
  } catch {
    return null
  }
}

export function clearLegacyDataSourceMode(): void {
  try {
    localStorage.removeItem(LEGACY_DATA_SOURCE_MODE_STORAGE_KEY)
  } catch {
    // 清不掉也无妨：迁移只在旧值与设置不一致时动手，重复读到同样的旧值不会改变结果。
  }
}

export function hasSalaryPushFiles(row: MonthlyPayrollRun): boolean {
  return Boolean(row.salaryImportPath || row.payrollBackpayPath || row.retiredSalaryImportPath || row.retiredBackpayPath)
}

export function cleanRemoteErrorMessage(error: unknown, fallback: string): string {
  if (!(error instanceof Error)) return fallback
  return error.message
    .replace(/^Error invoking remote method '[^']+':\s*/i, '')
    .replace(/^Error:\s*/i, '')
    .trim() || fallback
}

export function parsePrintPageSelection(value: string, totalPages: number): PrintPageSelection {
  const trimmed = value.trim()
  if (!trimmed) return { ok: true }
  if (totalPages <= 0) return { ok: false, message: '当前视图没有可打印页面' }

  const pages = new Set<number>()
  let hasInvalidPart = false
  for (const part of trimmed.split(/[,，]/)) {
    const rangeText = part.trim()
    if (!rangeText) continue
    const [fromText, toText = fromText] = rangeText.split(/[-~～]/).map((item) => item.trim())
    const from = Number(fromText)
    const to = Number(toText)
    if (!Number.isInteger(from) || !Number.isInteger(to) || from <= 0 || to <= 0) {
      hasInvalidPart = true
      continue
    }
    const start = Math.min(from, to)
    const end = Math.max(from, to)
    if (end > totalPages) {
      return { ok: false, message: `当前视图共 ${totalPages} 页，不能打印第 ${end} 页` }
    }
    for (let page = start; page <= end; page += 1) {
      pages.add(page)
    }
  }

  if (hasInvalidPart || pages.size === 0) {
    return { ok: false, message: '打印页码格式不正确，请输入 1 或 1-2' }
  }

  return { ok: true, pages: Array.from(pages).sort((a, b) => a - b) }
}

export function installPrintPageSelectionStyle(
  pageNumbers: number[] | undefined,
  sheetName: string | undefined
): (() => void) | undefined {
  if (!pageNumbers?.length) return undefined
  const pageSelector = isVoucherPrintSheet(sheetName) ? '.voucher-page' : '.print-page'
  const visibleSelectors = pageNumbers
    .map((page) => `${pageSelector}[data-print-page-index="${page}"]`)
    .join(',\n  ')
  const style = document.createElement('style')
  style.textContent = `
@media print {
  ${pageSelector} {
    display: none !important;
  }
  ${visibleSelectors} {
    display: block !important;
  }
}
`
  document.head.appendChild(style)
  return () => style.remove()
}

export function installVoucherPrintPageStyle(): () => void {
  const style = document.createElement('style')
  style.textContent = `
@media print {
  @page {
    size: 230mm 132mm;
    margin: 0;
  }
}
`
  document.head.appendChild(style)
  return () => style.remove()
}
