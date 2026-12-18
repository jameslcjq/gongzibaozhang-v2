export type PersonnelBudgetSubjectKey =
  | 'baseSalary'
  | 'allowance'
  | 'performance'
  | 'rentSubsidy'
  | 'pension'
  | 'medical'
  | 'otherInsurance'
  | 'annuity'
  | 'housingFund'
  | 'contractTeacher'
  | 'survivorSubsidy'
  | 'retiredRentSubsidy'

export type PersonnelBudgetSubjectMeta = {
  key: PersonnelBudgetSubjectKey
  label: string
  econCode: string
  econName: string
  group: 'active' | 'retired'
}

export const PERSONNEL_BUDGET_SUBJECTS: readonly PersonnelBudgetSubjectMeta[] = [
  { key: 'baseSalary', label: '基本工资', econCode: '30101', econName: '基本工资', group: 'active' },
  { key: 'allowance', label: '津贴补贴', econCode: '30102', econName: '津贴补贴', group: 'active' },
  { key: 'performance', label: '绩效工资', econCode: '30107', econName: '绩效工资', group: 'active' },
  { key: 'rentSubsidy', label: '提租补贴', econCode: '30102', econName: '津贴补贴（提租）', group: 'active' },
  { key: 'pension', label: '养老保险', econCode: '30108', econName: '机关事业单位基本养老保险缴费', group: 'active' },
  { key: 'medical', label: '医疗保险', econCode: '30110', econName: '职工基本医疗保险缴费', group: 'active' },
  { key: 'otherInsurance', label: '其他社会保险', econCode: '30112', econName: '其他社会保障缴费', group: 'active' },
  { key: 'annuity', label: '职业年金', econCode: '30109', econName: '职业年金缴费', group: 'active' },
  { key: 'housingFund', label: '住房公积金', econCode: '30113', econName: '住房公积金', group: 'active' },
  { key: 'contractTeacher', label: '合同教师', econCode: '', econName: '合同教师', group: 'active' },
  { key: 'survivorSubsidy', label: '遗属补助', econCode: '30305', econName: '生活补助', group: 'active' },
  { key: 'retiredRentSubsidy', label: '退休人员提租补贴', econCode: '30302', econName: '退休费', group: 'retired' }
] as const

export function createZeroSubjectMap(): Record<PersonnelBudgetSubjectKey, number> {
  return {
    baseSalary: 0,
    allowance: 0,
    performance: 0,
    rentSubsidy: 0,
    pension: 0,
    medical: 0,
    otherInsurance: 0,
    annuity: 0,
    housingFund: 0,
    contractTeacher: 0,
    survivorSubsidy: 0,
    retiredRentSubsidy: 0
  }
}

export type BudgetIndicatorFormatType = 'plan-entry' | 'balance' | 'progress'

export type ParsedBudgetIndicatorRow = {
  rowKey: string
  indicatorId: string
  docNo: string
  description: string
  projectName: string
  econCode: string
  econName: string
  fundNature: string
  sourceType: 'initial' | 'adjustment' | 'unknown'
  allocatedAmount: number
  paidAmount: number
  /** 未下计划余额（指标可用余额 / 指标余额） */
  unplannedBalance: number
  /** 已下计划未付余额（可支付余额 / 计划剩余金额） */
  planAvailableBalance: number
  /** 总剩余可用余额 = unplannedBalance + planAvailableBalance */
  availableBalance: number
  subjectKey: PersonnelBudgetSubjectKey | null
  isSpecialSubItem: boolean
  excluded: boolean
  excludeReason?: string
  ambiguous30102?: boolean
}

export type BudgetIndicatorImportResult = {
  filePath: string
  fileName: string
  unitCode: string
  unitName: string
  formatType: BudgetIndicatorFormatType
  hasInitialBudget: boolean
  filteredOutCount: number
  warnings: string[]
  rows: ParsedBudgetIndicatorRow[]
}

export type LocalSubjectMonthlyActual = {
  year: number
  month: number
  source: 'voucher-run' | 'history-salary'
  bySubject: Record<PersonnelBudgetSubjectKey, number>
}

export type LocalBudgetBaselineResult = {
  year: number
  unitCode: string
  unitName: string
  monthsCovered: number[]
  latestNormalMonth: number | null
  ytdBySubject: Record<PersonnelBudgetSubjectKey, number>
  monthlyStandardBySubject: Record<PersonnelBudgetSubjectKey, number>
  monthlyDetails: LocalSubjectMonthlyActual[]
  warnings: string[]
}

export type CrossSubjectAuditIssueKind =
  | 'explicit-mismatch'
  | 'implicit-summary-mismatch'
  | 'personal-in-unit-indicator'
  | 'non-central-direct-pay'

export type CrossSubjectAuditIssue = {
  id: string
  kind: CrossSubjectAuditIssueKind
  severity: 'high' | 'medium' | 'info'
  voucherNo: string
  payDate: string
  amount: number
  payee: string
  summary: string
  indicatorDocNo: string
  indicatorSummary: string
  indicatorSubjectKey: PersonnelBudgetSubjectKey | null
  voucherEconCode: string
  voucherEconName: string
  actualSubjectKey: PersonnelBudgetSubjectKey | null
  reason: string
}

export type CrossSubjectTransferEdge = {
  fromSubjectKey: PersonnelBudgetSubjectKey
  toSubjectKey: PersonnelBudgetSubjectKey
  amount: number
  count: number
}

export type CrossSubjectAuditResult = {
  filePath: string
  fileName: string
  totalVoucherRows: number
  personnelVoucherRows: number
  refundRowCount: number
  issueCount: number
  crossSubjectAmount: number
  byIndicatorSubject: Record<PersonnelBudgetSubjectKey, number>
  byIndicatorSpecialSubject?: Record<PersonnelBudgetSubjectKey, number>
  byActualSubject: Record<PersonnelBudgetSubjectKey, number>
  transferEdges: CrossSubjectTransferEdge[]
  issues: CrossSubjectAuditIssue[]
  recommendations: string[]
}

export type DetectedBudgetFilesResult = {
  folderPath: string
  planEntryFilePath?: string
  planEntryFileName?: string
  indicatorFilePath?: string
  indicatorFileName?: string
  voucherFilePath?: string
  voucherFileName?: string
}

export type PersonnelBudgetSavedState = {
  year: number
  updatedAt: string
  planIndicator: BudgetIndicatorImportResult | null
  balanceIndicator: BudgetIndicatorImportResult | null
  mergedRows: ParsedBudgetIndicatorRow[]
  auditResult: CrossSubjectAuditResult | null
  monthlyStandardOverrides: Partial<Record<PersonnelBudgetSubjectKey, number>>
  oneOffItems: Record<PersonnelBudgetSubjectKey, number>
  manualAdjustments: Record<PersonnelBudgetSubjectKey, number>
}

export type PersonnelBudgetApplicationExportInput = {
  year: number
  month: number
  unitCode: string
  unitName: string
  amounts: Record<PersonnelBudgetSubjectKey, number>
}

export type PersonnelBudgetExportResult = {
  filePath: string
  fileName: string
}
