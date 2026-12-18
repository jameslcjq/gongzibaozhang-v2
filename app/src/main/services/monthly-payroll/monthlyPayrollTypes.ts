import type { InsuranceArrears, DeductionClassification } from './payrollDeductionClassification'
export type CellValue = string | number | boolean | Date | null | undefined

export type SalarySummary = {
  active: Record<string, number>
  survivor: Record<string, number>
  activePeople: PayrollPerson[]
  survivorPeople: PayrollPerson[]
}

export type PayrollPerson = {
  idCard: string
  name: string
  account: string
  rowNumber: number
  values: Record<string, number | string>
}

export type SocialSecuritySummary = {
  arrearsImportItems?: Array<[string, number]>
  arrearsWarnings?: string[]
  allocationWarnings?: string[]
  byItem: Record<string, number>
  rowCount: number
  periods: PayrollPeriodRange[]
  /** 本期已核验拆分；byItem仍为合并申报，校聘金额不得再套用在职科目。 */
  schoolHire?: { byItem: Record<string, number>; regularByItem: Record<string, number>; personal: number; employer: number; tax: number }
}

export type TaxSummary = {
  schoolHireTax?: number
  personnelScope?: { period: string; regular: TaxPerson[]; school: TaxPerson[]; unmatched: TaxPerson[] }
  totalTax: number
  rows: TaxPerson[]
  /** 表内存在人员但税额单元格为空白的行，需人工确认按 0 元处理或返回修正原文件。 */
  blankTaxRows?: TaxPerson[]
  missingIdCards: TaxPerson[]
  /** 有税额但所属期起止均无法解析的行。 */
  invalidPeriodRows?: TaxPerson[]
  periods: PayrollPeriodRange[]
}

export type PayrollPeriodRange = {
  startMonth: string
  endMonth: string
  rowCount: number
}

export type TaxPerson = {
  idCard: string
  name: string
  taxAmount: number
  rowNumber: number
}

export type PersonalInsuranceTotals = {
  pension: number
  annuity: number
  medical: number
  unemployment: number
  housing: number
  total: number
}

export type RetiredSummary = {
  count: number
  housing: number
  payable: number
  actualPay: number
}

export type RetiredHousingPerson = {
  name: string
  idCard: string
  unitName: string
  housing: number
  backpay: number
  payable: number
  actualPay: number
}

export type IntegratedActiveAggregates = {
  insuranceArrears?: InsuranceArrears
  deductionClassifications?: DeductionClassification[]
  count: number
  基本工资: number
  教龄津贴: number
  其他一: number
  住房补贴: number
  基础性绩效: number
  交通补贴: number
  绩效工资: number
  工作性津贴: number
  特岗性津补贴: number
  基础绩效奖?: number
  补发工资: number
  其他二: number
  其他三: number
  /** 暂未纳入工资凭证科目的扩展工资项目中存在非零金额的明细。 */
  unsupportedExtendedPayItems?: Array<{ fieldName: string; count: number; total: number }>
  应发工资: number
  个税: number
  实发合计: number
  养老保险: number
  职业年金: number
  医疗保险: number
  失业保险: number
  公积金: number
  五险一金合计: number
  /** 支出一/二/三 合计：已计入代扣工资（与一体化同口径），凭证尚无对应科目。 */
  支出合计: number
}

export type IntegratedSimpleAggregates = {
  count: number
  住房补贴: number
  补发工资: number
  应发工资小计: number
  实发合计: number
}
