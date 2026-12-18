import type { MonthlyPayrollPrintSettings, SalaryPrintPaper } from './types'
import { isPayrollSummarySheetName } from './reportSheetNames'

export const REPORT_PRINT_KINDS = [
  'automatic', 'insurance', 'summary', 'retired-housing', 'salary', 'survivor',
  'temporary-payroll'
] as const
const LEGACY_REPORT_PRINT_KINDS = new Set(['reimbursement-detail', 'reimbursement-import'])
export type ReportPrintKind = typeof REPORT_PRINT_KINDS[number]

/** scalePercent 就是最终比例；模板和打印驱动不得再追加一个隐藏比例。 */
export type ReportPrintProfile = {
  /** 缺省沿用旧版纵向；仅在用户选择后持久化，不重写旧配置。 */
  orientation?: 'portrait' | 'landscape'
  scalePercent: number
  fontFamily: string
  offsetXmm: number
  offsetYmm: number
  fontSizePt?: number
  rowHeightMm?: number
  marginTopMm?: number
  marginBottomMm?: number
  marginLeftMm?: number
  marginRightMm?: number
  widthMode?: 'manual' | 'fit'
  heightMode?: 'natural' | 'stretch'
  rowsPerPage?: number
  repeatHeader?: boolean
  footerPosition?: 'flow' | 'bottom'
  showPageNumbers?: boolean
}
export type VoucherPrintKind = 'salary'
const LEGACY_VOUCHER_PRINT_KINDS = new Set(['reimbursement'])
export type VoucherPrintProfile = {
  fontFamily: string
  fontScale: number
  offsetXmm: number
  offsetYmm: number
}

export const REPORT_PRINT_SCALE_MIN = 10
export const REPORT_PRINT_SCALE_MAX = 200
export const PRINT_FONT_SAMPLE = '工资发放汇总 123,456.78'

function finiteNumber(value: unknown, fallback: number, label: string): number {
  if (value === undefined || value === null) return fallback
  const result = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN
  if (!Number.isFinite(result)) throw new Error(`打印${label}必须为有效数字`)
  return result
}

function rounded(value: number): number { return Math.round(value * 10) / 10 }

export function normalizePrintFontFamily(value: unknown): string {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string' || value.length > 256 || /[\u0000-\u001f\u007f]/u.test(value)) {
    throw new Error('打印字体名称无效')
  }
  return value.trim()
}

/** 只序列化一个字体族名；转义标签界符，不能借字体名结束 HTML 的 style 元素。 */
export function reportFontCss(fontFamily: string, fallback = ''): string {
  const family = normalizePrintFontFamily(fontFamily)
  if (!family) return fallback
  const escaped = family.replace(/["'\\<>]/g, (char) => `\\${char.codePointAt(0)!.toString(16)} `)
  return `"${escaped}"${fallback ? `, ${fallback}` : ''}`
}

export function getRecommendedReportPrintProfile(kind: ReportPrintKind, _paper: SalaryPrintPaper): ReportPrintProfile {
  const scalePercent = kind === 'automatic' ? 88.3 : kind === 'summary' || kind === 'retired-housing' ? 91 : 100
  const offsetXmm = ['automatic', 'insurance', 'summary', 'retired-housing'].includes(kind) ? 3 : 0
  return { scalePercent, fontFamily: '', offsetXmm, offsetYmm: 0 }
}

function plainRecord(value: unknown, label: string): Record<string, unknown> {
  if (value === undefined) return {}
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error(`打印${label}无效`)
  return value as Record<string, unknown>
}

export function normalizeReportPrintProfile(
  value: unknown,
  defaults: ReportPrintProfile = { scalePercent: 100, fontFamily: '', offsetXmm: 0, offsetYmm: 0 }
): ReportPrintProfile {
  const source = plainRecord(value, '排版设置')
  const orientation = source.orientation === undefined ? defaults.orientation : source.orientation
  if (orientation !== undefined && orientation !== 'portrait' && orientation !== 'landscape') {
    throw new Error('打印纸张方向无效')
  }
  const extra: Partial<ReportPrintProfile> = {}
  for (const [key, min, max] of [
    ['fontSizePt', 6, 24], ['rowHeightMm', 3, 30],
    ['marginTopMm', 0, 60], ['marginBottomMm', 0, 60],
    ['marginLeftMm', 0, 60], ['marginRightMm', 0, 60], ['rowsPerPage', 1, 200]
  ] as const) {
    const value = source[key] === undefined ? defaults[key] : source[key]
    if (value === undefined) continue
    const number = finiteNumber(value, NaN, key)
    if (!Number.isFinite(number) || number < min || number > max || (key === 'rowsPerPage' && !Number.isInteger(number))) throw new Error('打印排版参数超出范围：' + key)
    extra[key] = rounded(number)
  }
  for (const [key, values] of [['widthMode', ['manual', 'fit']], ['heightMode', ['natural', 'stretch']], ['footerPosition', ['flow', 'bottom']]] as const) {
    const value = source[key] === undefined ? defaults[key] : source[key]
    if (value === undefined) continue
    if (typeof value !== 'string' || !values.some(item => item === value)) throw new Error('打印排版选项无效：' + key)
    Object.assign(extra, { [key]: value })
  }
  for (const key of ['repeatHeader', 'showPageNumbers'] as const) {
    const value = source[key] === undefined ? defaults[key] : source[key]
    if (value === undefined) continue
    if (typeof value !== 'boolean') throw new Error('打印排版开关无效：' + key)
    extra[key] = value
  }
  return {
    ...extra,
    ...(orientation === undefined ? {} : { orientation }),
    scalePercent: rounded(Math.min(REPORT_PRINT_SCALE_MAX, Math.max(REPORT_PRINT_SCALE_MIN, finiteNumber(source.scalePercent, defaults.scalePercent, '缩放')))),
    fontFamily: source.fontFamily === undefined ? defaults.fontFamily : normalizePrintFontFamily(source.fontFamily),
    offsetXmm: rounded(Math.min(50, Math.max(-50, finiteNumber(source.offsetXmm, defaults.offsetXmm, '横向偏移')))),
    offsetYmm: rounded(Math.min(50, Math.max(-50, finiteNumber(source.offsetYmm, defaults.offsetYmm, '纵向偏移'))))
  }
}

export function reportPrintProfileKey(printerName: string, kind: ReportPrintKind, paper: SalaryPrintPaper): string {
  return JSON.stringify([printerName.trim(), kind, paper])
}

export function voucherPrintProfileKey(printerName: string, kind: VoucherPrintKind): string {
  return JSON.stringify([printerName.trim(), kind])
}

function assertProfileKey(key: string, voucher = false): 'active' | 'legacy' {
  let parts: unknown
  try { parts = JSON.parse(key) } catch { throw new Error('打印配置索引无效') }
  if (!Array.isArray(parts) || parts.length !== (voucher ? 2 : 3) || typeof parts[0] !== 'string') throw new Error('打印配置索引无效')
  if (voucher) {
    if (parts[1] === 'salary') return 'active'
    if (typeof parts[1] === 'string' && LEGACY_VOUCHER_PRINT_KINDS.has(parts[1])) return 'legacy'
    throw new Error('打印凭证类型无效')
  }
  if (parts[2] !== 'small' && parts[2] !== 'a4') throw new Error('打印报表类型或纸张无效')
  if (REPORT_PRINT_KINDS.some((kind) => parts[1] === kind)) return 'active'
  if (typeof parts[1] === 'string' && LEGACY_REPORT_PRINT_KINDS.has(parts[1])) return 'legacy'
  throw new Error('打印报表类型或纸张无效')
}

function legacyReportPrintProfile(settings: Partial<MonthlyPayrollPrintSettings>, kind: ReportPrintKind, paper: SalaryPrintPaper): ReportPrintProfile {
  const recommended = getRecommendedReportPrintProfile(kind, paper)
  if (!['automatic', 'insurance', 'summary', 'retired-housing'].includes(kind)) return recommended
  const oldScale = finiteNumber(settings.reportScale, 100, '缩放')
  return normalizeReportPrintProfile({
    ...recommended,
    scalePercent: recommended.scalePercent * Math.min(100, Math.max(80, oldScale)) / 100,
    offsetXmm: finiteNumber(settings.reportOffsetX, recommended.offsetXmm, '横向偏移')
  })
}

export function getReportPrintProfile(
  settings: Partial<MonthlyPayrollPrintSettings>, kind: ReportPrintKind, paper: SalaryPrintPaper,
  printerName = settings.reportPrinterName ?? ''
): ReportPrintProfile {
  const key = reportPrintProfileKey(printerName, kind, paper)
  const defaults = getRecommendedReportPrintProfile(kind, paper)
  const stored = settings.reportProfiles && Object.hasOwn(settings.reportProfiles, key) ? settings.reportProfiles[key] : undefined
  if (stored) return normalizeReportPrintProfile(stored, defaults)
  if (settings.printProfileVersion !== 1 && printerName.trim() === (settings.reportPrinterName ?? '').trim()) {
    return legacyReportPrintProfile(settings, kind, paper)
  }
  return defaults
}

export function getRecommendedVoucherPrintProfile(kind: VoucherPrintKind): VoucherPrintProfile {
  return { fontFamily: '', fontScale: kind === 'salary' ? 1.1 : 1, offsetXmm: kind === 'salary' ? 10 : 0, offsetYmm: kind === 'salary' ? 10 : 0 }
}

export function normalizeVoucherPrintProfile(value: unknown, defaults = getRecommendedVoucherPrintProfile('salary')): VoucherPrintProfile {
  const source = plainRecord(value, '凭证设置')
  return {
    fontFamily: source.fontFamily === undefined ? defaults.fontFamily : normalizePrintFontFamily(source.fontFamily),
    fontScale: Math.round(Math.min(1.5, Math.max(0.8, finiteNumber(source.fontScale, defaults.fontScale, '字号'))) * 100) / 100,
    offsetXmm: rounded(Math.min(50, Math.max(-50, finiteNumber(source.offsetXmm, defaults.offsetXmm, '横向偏移')))),
    offsetYmm: rounded(Math.min(50, Math.max(-50, finiteNumber(source.offsetYmm, defaults.offsetYmm, '纵向偏移'))))
  }
}

export function getVoucherPrintProfile(
  settings: Partial<MonthlyPayrollPrintSettings>, kind: VoucherPrintKind,
  printerName = settings.voucherPrinterName ?? ''
): VoucherPrintProfile {
  const key = voucherPrintProfileKey(printerName, kind)
  const defaults = getRecommendedVoucherPrintProfile(kind)
  const stored = settings.voucherProfiles && Object.hasOwn(settings.voucherProfiles, key) ? settings.voucherProfiles[key] : undefined
  if (stored) return normalizeVoucherPrintProfile(stored, defaults)
  if (settings.printProfileVersion !== 1 && kind === 'salary' && printerName.trim() === (settings.voucherPrinterName ?? '').trim()) {
    return normalizeVoucherPrintProfile({ ...defaults, offsetXmm: settings.voucherOffsetX, offsetYmm: settings.voucherOffsetY }, defaults)
  }
  return defaults
}

/** 首次读取在旧选定打印机上冻结迁移结果；换打印机之后用推荐值，不再重复乘旧比例。 */
export function migratePrintProfiles(settings: Partial<MonthlyPayrollPrintSettings>): Pick<MonthlyPayrollPrintSettings, 'printProfileVersion' | 'reportProfiles' | 'voucherProfiles'> {
  const reportProfiles: Record<string, ReportPrintProfile> = {}
  for (const [key, value] of Object.entries(plainRecord(settings.reportProfiles, '报表配置'))) {
    if (assertProfileKey(key) === 'legacy') continue
    reportProfiles[key] = normalizeReportPrintProfile(value)
  }
  const voucherProfiles: Record<string, VoucherPrintProfile> = {}
  for (const [key, value] of Object.entries(plainRecord(settings.voucherProfiles, '凭证配置'))) {
    if (assertProfileKey(key, true) === 'legacy') continue
    voucherProfiles[key] = normalizeVoucherPrintProfile(value)
  }
  if (settings.printProfileVersion !== 1) {
    for (const kind of REPORT_PRINT_KINDS) for (const paper of ['small', 'a4'] as const) {
      const key = reportPrintProfileKey(settings.reportPrinterName ?? '', kind, paper)
      reportProfiles[key] ??= getReportPrintProfile(settings, kind, paper)
    }
    const key = voucherPrintProfileKey(settings.voucherPrinterName ?? '', 'salary')
    voucherProfiles[key] ??= getVoucherPrintProfile(settings, 'salary')
  }
  return { printProfileVersion: 1, reportProfiles, voucherProfiles }
}

export function withReportPrintProfile(
  settings: MonthlyPayrollPrintSettings, kind: ReportPrintKind, paper: SalaryPrintPaper,
  profile: ReportPrintProfile, printerName = settings.reportPrinterName
): MonthlyPayrollPrintSettings {
  const migrated = migratePrintProfiles(settings)
  return { ...settings, ...migrated, reportProfiles: { ...migrated.reportProfiles, [reportPrintProfileKey(printerName, kind, paper)]: normalizeReportPrintProfile(profile, getRecommendedReportPrintProfile(kind, paper)) } }
}

export function withVoucherPrintProfile(
  settings: MonthlyPayrollPrintSettings, kind: VoucherPrintKind, profile: VoucherPrintProfile,
  printerName = settings.voucherPrinterName
): MonthlyPayrollPrintSettings {
  const migrated = migratePrintProfiles(settings)
  return { ...settings, ...migrated, voucherProfiles: { ...migrated.voucherProfiles, [voucherPrintProfileKey(printerName, kind)]: normalizeVoucherPrintProfile(profile, getRecommendedVoucherPrintProfile(kind)) } }
}

export function reportPrintKindForSheet(name: string): ReportPrintKind {
  if (name === '自动生成') return 'automatic'
  if (name === '五险一金') return 'insurance'
  if (isPayrollSummarySheetName(name)) return 'summary'
  if (name === '退休房补') return 'retired-housing'
  if (name === '遗属补助' || name === '遗补') return 'survivor'
  return 'salary'
}
