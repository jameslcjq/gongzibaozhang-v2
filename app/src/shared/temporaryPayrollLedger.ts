import type {
  CoverageFlagKey,
  InsuranceItemKey,
  TemporaryEarningField,
  TemporaryOtherDeductionField,
  TemporaryPayrollPeriodSummary,
  TemporaryPayrollRowTotals,
  TemporaryPayrollStatus,
  TemporaryPayrollSummary
} from './temporaryPayroll'
import { computeTemporaryPayrollRowTotals, summarizeTemporaryPayroll, roundCent } from './temporaryPayroll'
import type { TemporaryPayrollReconcileReport } from './insuranceDeclaration'

/** 金额来源由主进程生成；空白与明确填写的 0 分开保存。 */
export type TemporaryPayrollAmountSource = 'imported' | 'manual' | 'missing' | 'legacy'
export type TemporaryPayrollVersionSource = 'import' | 'manual'
export type TemporaryPayrollFundingKind = 'salary' | 'insurance' | 'housing'

export interface TemporaryPayrollFundingItem {
  fundNature: string
  budgetProject: string
  paymentChannel: string
}

export type TemporaryPayrollFunding = Record<TemporaryPayrollFundingKind, TemporaryPayrollFundingItem>
export type TemporaryPayrollAmountSources = Record<string, TemporaryPayrollAmountSource>
export type TemporaryPayrollNullableAmounts<K extends string> = Partial<Record<K, number | null>>

/** 全月提交；rowIndex 是本版本内稳定行标识，不能使用数据库自增 ID 跨机器识别。 */
export interface TemporaryPayrollLedgerRowInput {
  rowIndex: number
  /** 已扣个人五险、未扣个税；null保留旧算法。 */
  preTaxNetPay?: number | null
  netHousingIncluded?: boolean | null
  name: string
  idCard: string
  department: string
  jobTitle: string
  businessType: string
  bankName: string
  bankAccount: string
  taxIncomeCategory: string
  earnings: TemporaryPayrollNullableAmounts<TemporaryEarningField>
  personalInsurance: TemporaryPayrollNullableAmounts<InsuranceItemKey>
  employerInsurance: TemporaryPayrollNullableAmounts<InsuranceItemKey>
  otherDeductions: TemporaryPayrollNullableAmounts<TemporaryOtherDeductionField>
  /** null/缺键 = 未知；false = 明确未参保；true = 明确参保。 */
  coverage: Partial<Record<CoverageFlagKey, boolean | null>>
  bases: TemporaryPayrollNullableAmounts<CoverageFlagKey>
  remark: string
}

export interface TemporaryPayrollLedgerCompleteness {
  grossPay: boolean
  deductionTotal: boolean
  netPay: boolean
  employerTotal: boolean
  personalTax: boolean
}

export interface TemporaryPayrollLedgerRowTotals extends TemporaryPayrollRowTotals {
  personalTax: number
  /** 数值是已填金额的小计；false 时不得把小计当成完整核定额。 */
  complete: TemporaryPayrollLedgerCompleteness
}

export interface TemporaryPayrollLedgerRow extends TemporaryPayrollLedgerRowInput {
  /** 键为 earnings.basicSalary / employerInsurance.medical-large 等字段路径。 */
  amountSources: TemporaryPayrollAmountSources
  totals: TemporaryPayrollLedgerRowTotals
}

export interface TemporaryPayrollLedgerTotals extends TemporaryPayrollSummary {
  complete: TemporaryPayrollLedgerCompleteness
  missingAmountCount: number
  legacyAmountCount: number
}

export interface TemporaryPayrollLedgerVersion {
  importVersion: number
  isCurrent: boolean
  versionSource: TemporaryPayrollVersionSource
  hasManualEdits: boolean
  status: TemporaryPayrollStatus
  sourceFileName: string
  createdAt: string
  updatedAt: string
}

export interface TemporaryPayrollLedgerPeriod extends TemporaryPayrollPeriodSummary {
  hasManualEdits: boolean
  versionSource: TemporaryPayrollVersionSource
}

export interface TemporaryPayrollLedgerReconciliation {
  importVersion: number
  checkedAt: string
  report: TemporaryPayrollReconcileReport
  /** 大额医疗推算仅属于核对观察值，未写入工资或单位承担明细。 */
  note: string
}

export interface TemporaryPayrollLedger {
  period: string
  unitName: string
  /** 未保存的空月为 0，可用 expectedVersion: 0 首次保存。 */
  importVersion: number
  isCurrent: boolean
  readOnlyReason: string
  hasManualEdits: boolean
  versionSource: TemporaryPayrollVersionSource
  status: TemporaryPayrollStatus
  sourceFileName: string
  sourceContentHash: string
  funding: TemporaryPayrollFunding
  salaryPaymentStatus: string
  insurancePaymentStatus: string
  housingPaymentStatus: string
  remark: string
  rows: TemporaryPayrollLedgerRow[]
  totals: TemporaryPayrollLedgerTotals
  versions: TemporaryPayrollLedgerVersion[]
  lastReconciliation: TemporaryPayrollLedgerReconciliation | null
}

export interface GetTemporaryPayrollLedgerInput {
  /** 省略时由后台解析当前正式工资期间；显式期间保留给历史查看与输出。 */
  period?: string
  /** 省略时读当前版本；明确指定旧版本时只读。 */
  version?: number
}

export interface SaveTemporaryPayrollLedgerInput {
  period: string
  expectedVersion: number
  rows: TemporaryPayrollLedgerRowInput[]
  funding: TemporaryPayrollFunding
  remark?: string
}

export interface TemporaryPayrollImportOptions {
  previewId?: string
  expectedVersion: number
  /** 解析内容的 SHA-256 指纹，不是原始文件字节的哈希。 */
  sourceContentHash: string
  /** 必须同时匹配版本及预览内容才允许替换人工修改。 */
  confirmReplaceManualEdits?: boolean
}

export interface TemporaryPayrollImportPersonDifference {
  name: string
  idCard: string
  kind: 'added' | 'removed' | 'changed'
  /** 逐字段变化；路径名与 amountSources 一致，亦可包含姓名/资料字段。 */
  changes: Array<{ field: string; before: string | number | boolean | null; after: string | number | boolean | null }>
}

export function emptyTemporaryPayrollFunding(): TemporaryPayrollFunding {
  return {
    salary: { fundNature: '', budgetProject: '', paymentChannel: '' },
    insurance: { fundNature: '', budgetProject: '', paymentChannel: '' },
    housing: { fundNature: '', budgetProject: '', paymentChannel: '' }
  }
}

export const TEMPORARY_PAYROLL_EARNING_FIELDS: readonly TemporaryEarningField[] = [
  'basicSalary', 'allowance', 'performance', 'overtime', 'otherSalary', 'backPay'
]
export const TEMPORARY_PAYROLL_PERSONAL_ITEMS: readonly InsuranceItemKey[] = [
  'pension-enterprise', 'medical-basic', 'medical-large', 'unemployment', 'housing'
]
export const TEMPORARY_PAYROLL_EMPLOYER_ITEMS: readonly InsuranceItemKey[] = [
  'pension-enterprise', 'medical-basic', 'medical-large', 'unemployment', 'injury', 'maternity', 'housing'
]
export const TEMPORARY_PAYROLL_OTHER_DEDUCTION_FIELDS: readonly TemporaryOtherDeductionField[] = [
  'personalTax', 'attendanceDeduction', 'backDeduction', 'otherDeduction'
]
export const TEMPORARY_PAYROLL_COVERAGE_FIELDS: readonly CoverageFlagKey[] = [
  'pension', 'medical', 'unemployment', 'injury', 'maternity', 'housing'
]

/** 未知金额不参与小计；是否完整另给出，不能把未知解释成核定的 0。 */
export function temporaryPayrollLedgerCalculationRow(row: TemporaryPayrollLedgerRowInput): import('./temporaryPayroll').TemporaryPayrollRow {
  const amounts = <K extends string>(values: TemporaryPayrollNullableAmounts<K>): Partial<Record<K, number>> =>
    Object.fromEntries(Object.entries(values).filter(([, value]) => typeof value === 'number' && Number.isFinite(value))) as Partial<Record<K, number>>
  return {
    rowIndex: row.rowIndex,
    name: row.name,
    idCard: row.idCard,
    earnings: amounts(row.earnings),
    personalInsurance: amounts(row.personalInsurance),
    employerInsurance: amounts(row.employerInsurance),
    otherDeductions: amounts(row.otherDeductions),
    coverage: Object.fromEntries(Object.entries(row.coverage).filter(([, value]) => typeof value === 'boolean')),
    remark: row.remark
  }
}

export function computeTemporaryPayrollLedgerRowTotals(row: TemporaryPayrollLedgerRowInput): TemporaryPayrollLedgerRowTotals {
  const complete = (keys: readonly string[], values: Record<string, number | null | undefined>): boolean =>
    keys.every((key) => typeof values[key] === 'number' && Number.isFinite(values[key]))
  const grossPay = complete(TEMPORARY_PAYROLL_EARNING_FIELDS, row.earnings)
  const deductionTotal = complete(TEMPORARY_PAYROLL_PERSONAL_ITEMS, row.personalInsurance) &&
    complete(TEMPORARY_PAYROLL_OTHER_DEDUCTION_FIELDS, row.otherDeductions)
  const totals = computeTemporaryPayrollRowTotals(temporaryPayrollLedgerCalculationRow(row))
  const netBasis = row.preTaxNetPay != null
  const housing = row.personalInsurance.housing
  const housingKnown = row.netHousingIncluded === true || housing === 0 || (typeof housing === 'number' && typeof row.netHousingIncluded === 'boolean') || (housing == null && row.coverage.housing === false)
  const extraHousing = housingKnown && row.netHousingIncluded === false ? housing ?? 0 : 0
  if (netBasis) {
    totals.deductionTotal = roundCent(totals.otherDeductionTotal + extraHousing)
    totals.netPay = roundCent(row.preTaxNetPay! - totals.deductionTotal)
  }
  return {
    ...totals,
    personalTax: typeof row.otherDeductions.personalTax === 'number' && Number.isFinite(row.otherDeductions.personalTax)
      ? row.otherDeductions.personalTax : 0,
    complete: {
      grossPay,
      deductionTotal: netBasis ? housingKnown && complete(TEMPORARY_PAYROLL_OTHER_DEDUCTION_FIELDS, row.otherDeductions) : deductionTotal,
      netPay: netBasis ? housingKnown && complete(TEMPORARY_PAYROLL_OTHER_DEDUCTION_FIELDS, row.otherDeductions) : grossPay && deductionTotal,
      employerTotal: complete(TEMPORARY_PAYROLL_EMPLOYER_ITEMS, row.employerInsurance),
      personalTax: complete(['personalTax'], row.otherDeductions)
    }
  }
}

export function summarizeTemporaryPayrollLedger(rows: readonly TemporaryPayrollLedgerRowInput[]): TemporaryPayrollLedgerTotals {
  const totals = rows.map(computeTemporaryPayrollLedgerRowTotals)
  const summary = summarizeTemporaryPayroll(rows.map(temporaryPayrollLedgerCalculationRow))
  const amountEntries = rows.flatMap((row) => [
    ...TEMPORARY_PAYROLL_EARNING_FIELDS.map((key) => row.earnings[key]),
    ...TEMPORARY_PAYROLL_PERSONAL_ITEMS.map((key) => row.personalInsurance[key]),
    ...TEMPORARY_PAYROLL_EMPLOYER_ITEMS.map((key) => row.employerInsurance[key]),
    ...TEMPORARY_PAYROLL_OTHER_DEDUCTION_FIELDS.map((key) => row.otherDeductions[key])
  ])
  return {
    ...summary,
    deductionTotal: roundCent(totals.reduce((sum,row)=>sum+row.deductionTotal,0)),
    netPay: roundCent(totals.reduce((sum, row) => sum + row.netPay, 0)),
    complete: {
      grossPay: totals.every((row) => row.complete.grossPay),
      deductionTotal: totals.every((row) => row.complete.deductionTotal),
      netPay: totals.every((row) => row.complete.netPay),
      employerTotal: totals.every((row) => row.complete.employerTotal),
      personalTax: totals.every((row) => row.complete.personalTax)
    },
    missingAmountCount: amountEntries.filter((value) => value == null).length,
    legacyAmountCount: rows.reduce((count, row) => count + Object.values((row as Partial<TemporaryPayrollLedgerRow>).amountSources ?? {}).filter((source) => source === 'legacy').length, 0)
  }
}

/** R-GZ-20261018-DIFF：只合并明确值；不删除缺席人员，不以表内行号改变身份。 */
export function mergeTemporaryPayrollImportRows(previous: readonly TemporaryPayrollLedgerRowInput[], incoming: readonly TemporaryPayrollLedgerRowInput[]): TemporaryPayrollLedgerRowInput[] {
  const result = structuredClone([...previous])
  const used = new Set<number>()
  const incomingIdentities = new Set<string>()
  let nextIndex = Math.max(0, ...previous.map(row => row.rowIndex)) + 1
  for (const row of incoming) {
    const identity = row.idCard ? 'id:' + row.idCard : 'name:' + row.name
    if (incomingIdentities.has(identity)) throw new Error('导入人员身份重复：' + row.name)
    incomingIdentities.add(identity)
    const matches = previous.filter(old => row.idCard ? old.idCard === row.idCard : !old.idCard && old.name === row.name)
    const ambiguousName = [...previous, ...incoming.filter(other => other !== row)].some(old => old.name === row.name && old.idCard !== row.idCard && (!old.idCard || !row.idCard))
    if (matches.length > 1 || ambiguousName) throw new Error('人员身份不明确：' + row.name + '，请补齐证件并核实重名后重新预览')
    const old = matches[0]
    if (old && used.has(old.rowIndex)) throw new Error('导入人员身份重复：' + row.name)
    if (old) used.add(old.rowIndex)
    const merged = structuredClone(old ?? row)
    merged.rowIndex = old?.rowIndex ?? nextIndex++
    for (const key of ['name','idCard','department','jobTitle','businessType','bankName','bankAccount','taxIncomeCategory','remark'] as const) {
      if (row[key]?.trim()) merged[key] = row[key]
    }
    for (const key of ['preTaxNetPay','netHousingIncluded'] as const) {
      if (row[key] != null) Object.assign(merged, {[key]: row[key]})
    }
    for (const group of ['earnings','personalInsurance','employerInsurance','otherDeductions','coverage','bases'] as const) {
      const supplied = Object.fromEntries(Object.entries(row[group]).filter(([,value]) => value != null))
      Object.assign(merged, {[group]: {...old?.[group], ...supplied}})
    }
    if (old) result[result.findIndex(item => item.rowIndex === old.rowIndex)] = merged
    else result.push(merged)
  }
  return result
}
