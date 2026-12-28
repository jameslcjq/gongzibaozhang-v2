import type { ReportPrintProfile } from './reportPrintSettings'
import type { SalaryPrintPaper, SalaryPrintExtraSheet } from './types'
import type {
  TemporaryPayrollFunding,
  TemporaryPayrollLedgerReconciliation,
  TemporaryPayrollLedgerRow,
  TemporaryPayrollLedgerTotals,
  TemporaryPayrollVersionSource
} from './temporaryPayrollLedger'

/** 所有输出均为指定版本的全月数据；金额、资金配置不由渲染进程提交。 */
export interface TemporaryPayrollReportRequest {
  period: string
  /** 报账月份与工资所属月份分别保存。 */
  reportPeriod?: string
  version: number
  /** 工资独立报账可分别打印工资表、报销凭证；省略时兼容原台账输出。 */
  document?: 'ledger' | 'salary-package' | 'salary-sheet' | 'salary-voucher'
  /** HTML、纸质、PDF 默认 false；Excel 默认 true，显式指定时各格式一致。 */
  includeEmployer?: boolean
  /** 默认 true。重出明确选中的历史版本时传 false。 */
  requireCurrent?: boolean
  /** 不指定时打开系统打印对话框；仅纸质打印使用。 */
  printerName?: string
  /** a4 保持原 A4 横向；small 为 A4 竖向顶部 210×130 毫米裁剪区。 */
  paper?: SalaryPrintPaper
  /** 仅呈现参数，不进入业务金额快照或资金核算。 */
  layout?: ReportPrintProfile
}

export interface TemporaryPayrollReportResult {
  period: string
  version: number
  includeEmployer: boolean
  outputId: number
  historical: boolean
  warnings: string[]
}

export interface TemporaryPayrollHtmlResult extends TemporaryPayrollReportResult {
  html: string
  /** 指定工资版本的完整打印网格，供公共工资预览/打印接口复用。 */
  printSheet?: SalaryPrintExtraSheet
}

export interface TemporaryPayrollFileResult extends TemporaryPayrollReportResult {
  filePath: string
}

export interface TemporaryPayrollPrintResult extends TemporaryPayrollReportResult {
  cancelled: boolean
}

/** 可同步的金额快照；不包含任何机器本地路径。 */
export interface TemporaryPayrollReportSnapshot {
  schemaVersion: 1
  period: string
  version: number
  capturedAt: string
  unitName: string
  versionSource: TemporaryPayrollVersionSource
  sourceFileName: string
  sourceContentHash: string
  remark: string
  rows: TemporaryPayrollLedgerRow[]
  totals: TemporaryPayrollLedgerTotals
  funding: TemporaryPayrollFunding
  reconciliation: TemporaryPayrollLedgerReconciliation | null
}

export interface TemporaryPayrollDeleteRequest {
  months: Array<{ period: string; expectedVersion: number; rowIndexes: number[] }>
}

export interface TemporaryPayrollOutputDeleteRequest { outputId: number }
export interface PayrollCombinedExportRequest {
  regularRunId?: number
  schoolHireOutputId?: number
  document: '报销凭证' | '凭证'
}

export type TemporaryPayrollVoucherPushStatus = 'pending' | 'queued' | 'success' | 'failed' | 'unknown'

export interface TemporaryPayrollVoucherPushAttempt {
  attemptId: string
  outputId: number
  status: 'queued' | 'success' | 'failed' | 'unknown'
  startedAt: string
  finishedAt?: string
  error?: string
  confirmedManual?: boolean
  recoveredFromRestart?: boolean
}

export interface TemporaryPayrollOutputHistory {
  monthClosed?: boolean
  id: number
  period: string
  reportPeriod: string
  version: number
  document: NonNullable<TemporaryPayrollReportRequest['document']>
  format: string
  generatedAt: string
  outdated: boolean
  fileName: string
  filePath: string
  salaryFilePath?: string
  hasAccountingVoucher?: boolean
  pushStatus?: TemporaryPayrollVoucherPushStatus
  pushError?: string
  pushAttempts?: TemporaryPayrollVoucherPushAttempt[]
  /** 同业务组（同工资月/版本/报账月）其他历史记账输出中存在的最高推送风险，用于界面展示与失败后明确确认重试。 */
  groupPushRiskStatus?: 'queued' | 'unknown' | 'success'
  groupPushRiskOutputId?: number
  peopleCount?: number
  grossPay?: number
  personalDeduction?: number
  netPay?: number
}

export function resolveSchoolHirePushConfirmPlan(
  output: Pick<TemporaryPayrollOutputHistory, 'period' | 'version' | 'pushStatus' | 'pushError' | 'groupPushRiskStatus'>
): { confirmRepeat: boolean; title: string; message: string; confirmButtonText: string } {
  const failDetail = output.pushStatus === 'failed' && output.pushError ? `（上次失败：${output.pushError}）` : ''
  if (output.pushStatus === 'success') {
    return {
      confirmRepeat: true,
      title: '推送校聘凭证',
      message: '此校聘凭证已成功推送。确认仍要重复推送吗？',
      confirmButtonText: '确认重复推送'
    }
  }
  if (output.groupPushRiskStatus === 'unknown') {
    const prefix = output.pushStatus === 'failed' ? `上次校聘凭证推送失败${failDetail}，` : ''
    return {
      confirmRepeat: true,
      title: '确认重推（同组历史待核实）',
      message: `${prefix}同组历史输出曾出现推送结果不明（待人工核实）。请先登录一体化门户核实尚未生成重复凭证，确认继续重新推送吗？`,
      confirmButtonText: '已核实门户，确认重推'
    }
  }
  if (output.groupPushRiskStatus === 'success') {
    const prefix = output.pushStatus === 'failed' ? `上次校聘凭证推送失败${failDetail}，` : ''
    return {
      confirmRepeat: true,
      title: '确认重推（同组历史已推送）',
      message: `${prefix}同组历史输出已成功推送过。请先核对门户中是否已入账，避免重复生成，确认仍要重复推送吗？`,
      confirmButtonText: '已核实门户，确认重推'
    }
  }
  if (output.pushStatus === 'failed') {
    return {
      confirmRepeat: false,
      title: '推送校聘凭证',
      message: `上次校聘凭证推送失败${failDetail}，请先核对门户中是否已入账，避免重复。确认重新推送吗？`,
      confirmButtonText: '确认推送'
    }
  }
  return {
    confirmRepeat: false,
    title: '推送校聘凭证',
    message: `推送${output.period.replace('-', '')}校聘工资第${output.version}版记账凭证？`,
    confirmButtonText: '确认推送'
  }
}

export interface SchoolHireMonthCloseResult {
  period: string
  reportPeriod: string
  nextPeriod: string
  nextReportPeriod: string
  version: number
  alreadyClosed: boolean
}

export interface TemporaryPayrollAccountingResult {
  outputId: number
  salaryFilePath: string
  voucherFilePath: string
}

export interface TemporaryPayrollTaxReview {
  reviewId: string
  period: string
  reportPeriod: string
  version: number
  sourceFileName: string
  matchedCount: number
  differences: Array<{ rowIndex: number; name: string; oldTax: number; newTax: number; oldNet: number; newNet: number }>
  blankTaxRows?: Array<{ rowIndex: number; name: string; idCard: string; sourceRowNumber: number; oldTax: number; oldNet: number; newNet: number }>
  unmatched: Array<{ rowIndex: number; name: string; reason: string }>
  warnings: string[]
  blockers: string[]
}
export interface TemporaryPayrollAccountingRequest extends TemporaryPayrollReportRequest {
  taxReviewId: string
  selectedTaxRowIndexes: number[]
  confirmUnmatched: boolean
  confirmBlankTaxAsZero?: boolean
}
export interface TemporaryPayrollVoucherPushInput {
  outputId: number
  status: 'queued' | 'success' | 'failed' | 'unknown'
  attemptId?: string
  confirmRepeat?: boolean
  error?: string
}
export interface TemporaryPayrollVoucherPushResult {
  attemptId: string
  filePath: string
  unitName: string
  unitImportCode: string
  fileBase64?: string
  fileSize?: number
}
