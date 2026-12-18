export type InsuranceKind = 'pension-established' | 'pension-employee' | 'annuity' | 'medical' | 'unemployment' | 'major-medical'
export type InsuranceField = '养老保险缴费' | '职业年金缴费' | '医疗保险' | '失业保险'
export type AssessmentInput = {
  files: Array<{ path: string; kind?: InsuranceKind; medicalMode?: 'included' | 'excluded' | 'separate' }>
  mode?: 'auto' | 'manual'
  batchSelections?: Record<string, string>
  employment?: 'established' | 'employee' | 'temporary'
  batchCode: string
  excludedIds: string[]
  action: 'normal' | 'arrears' | 'both'
  currentYearHistory?: boolean
  historyMonths: string[]
  priorHandlingVerified: boolean
}
export type AssessmentRow = { idCard: string; name: string; month: string; field: InsuranceField; oldValue: number; newValue: number; difference: number; batchCode: string; historical: boolean; remaining: number }
export type InsuranceFinalResult = {
  key: string; unitKey: string; idCard: string; name: string; executionMonth: string
  details: Array<{ month: string; field: InsuranceField; amount: number; historyDeducted: number }>
  amount: number; status: 'scheduled' | 'executed' | 'cancelled'; createdAt: string
  evidence: string; executedAt?: string; cancelledAt?: string
}
export type AssessmentPreview = {
  writeRows?: import('./types').SocialBaseReviewRow[]
  previewId: string; version: number; unitName: string; executionMonth: string
  normalBlockers?: string[]; historyBlockers?: string[]; historyMonths?: string[]
  rows: AssessmentRow[]; blockers: string[]; warnings: string[]
  files?: AssessmentFileDiagnostic[]
  persons?: AssessmentPersonDiagnostic[]
  missingKinds?: InsuranceKind[]
  batchChoices?: Array<{ idCard: string; name: string; batches: string[] }>
  arrearsSummary?: AssessmentArrearsSummary[]
  reviewPath?: string; canApply: boolean; applied: boolean; message?: string
}
export type AssessmentToken = { previewId: string; version: number }
export type InsuranceResultAction = { key: string; action: 'execute' | 'cancel'; evidence: string }

export type AssessmentFileDiagnostic = { path: string; kinds: InsuranceKind[]; issues: string[] }
export type AssessmentPersonDiagnostic = { idCard: string; name: string; month: string; employment: 'established' | 'employee' | 'temporary' | 'unresolved'; missingKinds: InsuranceKind[]; issues: string[]; excluded: boolean }
export type AssessmentArrearsSummary = { idCard: string; name: string; net: number; arrears: number; refund: number }
