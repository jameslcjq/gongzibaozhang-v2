import { createHash } from 'node:crypto'
import type {
  MonthlyPayrollDataSourceMode,
  MonthlyPayrollReportSheet
} from '../../../shared/types'

// 纯逻辑模块（无 DB / 无 Electron 依赖）：报表指纹与“社保追加合并”判定，供单元测试直接引入。

// 打印类表内容随打印设置波动，不参与指纹。
const FINGERPRINT_SKIP_SHEETS = new Set(['退休工资', '退休房补'])

// 受社保影响的表：有社保时会新增（五险一金/凭证/保险导入）或多出五险一金行（报销凭证）。
// 判断“工资部分是否变化”时排除这些表，只比较纯工资口径的内容。
const SOCIAL_SCOPE_SHEETS = new Set(['五险一金', '凭证', '保险导入', '报销凭证'])

export function fingerprintReportSheets(sheets: MonthlyPayrollReportSheet[]): string {
  const stable = sheets
    .filter((sheet) => !FINGERPRINT_SKIP_SHEETS.has(sheet.name))
    .map((sheet) => ({
      name: sheet.name,
      columns: sheet.columns,
      rows: sheet.rows,
      showColumnHeader: sheet.showColumnHeader ?? true,
      merges: sheet.merges ?? [],
      columnWidths: sheet.columnWidths ?? [],
      rowHeights: sheet.rowHeights ?? []
    }))
  return createHash('sha256').update(JSON.stringify(stable)).digest('hex')
}

export function fingerprintSalaryScopeSheets(sheets: MonthlyPayrollReportSheet[]): string {
  return fingerprintReportSheets(sheets.filter((sheet) => !SOCIAL_SCOPE_SHEETS.has(sheet.name)))
}

export function normalizeMonthlyPayrollDataSourceMode(
  value: unknown
): MonthlyPayrollDataSourceMode {
  return value === 'integrated' ? 'integrated' : 'salary-workbook'
}

/** 追加判定只依赖这几个字段，历史记录和本次生成结果都满足该结构 */
export type SocialAppendCheckRun = {
  sourceSocialPath: string | null
  insuranceImportPath: string | null
  dataSourceMode: MonthlyPayrollDataSourceMode | null
  reportSnapshot?: { sheets: MonthlyPayrollReportSheet[] } | null
}

// “先报工资、再补社保”的追加判定：上一条必须还是工资阶段结果，本次必须带社保，
// 且工资口径（排除受社保影响的表）指纹一致——工资或个税有任何变化都回落到“标过期 + 新增”。
export function isSocialAppendToPreviousRun(
  previous: SocialAppendCheckRun,
  payload: SocialAppendCheckRun
): boolean {
  if (!payload.sourceSocialPath || !payload.insuranceImportPath) return false
  if (previous.sourceSocialPath || previous.insuranceImportPath) return false
  if (
    normalizeMonthlyPayrollDataSourceMode(previous.dataSourceMode) !==
    normalizeMonthlyPayrollDataSourceMode(payload.dataSourceMode)
  ) {
    return false
  }
  const previousSheets = previous.reportSnapshot?.sheets
  const nextSheets = payload.reportSnapshot?.sheets
  if (!previousSheets?.length || !nextSheets?.length) return false
  return fingerprintSalaryScopeSheets(previousSheets) === fingerprintSalaryScopeSheets(nextSheets)
}
