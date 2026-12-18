import { assertDevelopmentExternalAction, isIsolatedDevelopment, assertNoPathAliases } from '../../config/developmentIsolation'
import { assertDevelopmentFilePath, developmentCheckedPath } from '../../config/developmentIsolation'
import { readExternalWorkbook } from '../readExternalWorkbook'
import { app } from 'electron'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, lstatSync, existsSync, mkdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, extname, join } from 'node:path'
import { tmpdir } from 'node:os'
import * as XLSX from 'xlsx'
import { all, getDatabase, refreshAllPersonnelStatuses, run, runWithLastId } from '../../db/connection'
import { getWorksheetLocalColumns, quoteIdentifier } from '../../db/schema'
import { readUnitSettings } from '../unitSettings'
import { getWorksheetByName, tableNameOf } from '../worksheetTable'
import { getDataPath, getUniqueDataOutputPath } from '../../config/paths'
import { readMonthlyPayrollSettings } from '../monthly-payroll/monthlyPayrollSettings'
import {
  applyIntegratedComputedFieldsForUpdate,
  applyIntegratedComputedFieldsToRows
} from '../monthly-payroll/integratedPayrollRules'
import { activeBackpayAdjustmentTotals } from '../monthly-payroll/salaryBackpayAdjustments'
import { resolveCurrentSalaryPeriod } from '../localSalaryCycle'
import { historyUnitKey } from '../historySalary'
import type { PayrollPerson, SalarySummary } from '../monthly-payroll/monthlyPayrollTypes'
import type { SalaryPeriod } from '../../../shared/salaryPeriod'
import { resolvePersonalTaxHousingFund } from '../annualAdjustmentHousingFund'
import { invalidateWorksheetPayrollRuns } from '../monthly-payroll/invalidateWorksheetPayrollRuns'
import type {
  AnnualAdjustmentPreviewInput,
  AnnualAdjustmentSourceRow,
  AnnualIntegratedChangePreview,
  SocialBaseBatchSelection,
  SocialBaseChangeRow,
  SocialBaseManualChange,
  SocialBasePreviewInput,
  UnitSettings,
  WorksheetRecordValue
} from '../../../shared/types'
import { readSocialBaseTargetSnapshot } from '../payrollWriteSnapshot'


// annualAdjustment 的内部助手/常量/类型集合（AST 安全抽出，同目录，导入路径不变）。


export type ReadSourcesResult = {
  unitName: string
  salaryRows: AnnualSalaryRow[]
  housingRows: AnnualHousingAccountRow[]
  insuranceFiles: AnnualInsuranceFile[]
  insuranceRows: AnnualInsuranceSourceRow[]
}



export type AnnualSalaryRow = {
  rowNumber: number
  idCard: string
  name: string
  housing: number
  socialBase: number
  pension: number
  annuity: number
  medical: number
  unemployment: number
}



export type AnnualHousingAccountRow = {
  idCard: string
  name: string
  account: string
  base: number
}



export type AnnualInsuranceSourceRow = {
  sourceFile: string
  sourceIndex: number
  sourceKind: AnnualInsuranceKind
  rowNumber: number
  idCard: string
  name: string
  rate: string
  amount: number
}



export type AnnualInsuranceFile = {
  sourceFile: string
  sourceIndex: number
}



export type AnnualInsuranceKind =
  | 'pension'
  | 'annuity'
  | 'unemployment'
  | 'medical-basic'
  | 'medical-large'
  | 'unknown'



export type AnnualSourcePerson = {
  idCard: string
  name: string
  values: Record<string, number>
}



export type AnnualNameIdCardMismatch = {
  sourceFile: string
  rowNumber: number
  name: string
  idCard: string
  targetIdCard: string
  fieldName: string
  amount: number
}



export type IntegratedUpdate = {
  rowId: number
  value: number
}



export type IntegratedChange = AnnualIntegratedChangePreview & {
  updates: IntegratedUpdate[]
}



export type IntegratedPlan = {
  changes: IntegratedChange[]
  manual: AnnualIntegratedChangePreview[]
  missing: AnnualIntegratedChangePreview[]
  existingRowCount: number
}



export type PersonalTaxRow = {
  idCard: string
  name: string
  income: number
  pension: number
  medical: number
  unemployment: number
  housing: number
  annuity: number
}



export type SocialInsuranceBaseRow = {
  idCard: string
  name: string
  base: number
}



export type ChangeDetailContext = {
  unitCode: string
  unitName: string
  salaryTypeCode: string
  salaryTypeName: string
  year: number
  month: number
  batchCode: string
  batchName: string
}



export type HousingDeclarationWriteResult = {
  workbookPath: string
  missingLogPath?: string
  rowCount: number
  amountTotal: number
}



export const INTEGRATED_FIELDS = ['公积金', '养老保险缴费', '职业年金缴费', '医疗保险', '失业保险']


export const CHANGE_DETAIL_SALARY_TYPES = ['行政', '事业', '行政离休', '行政退休', '事业离休', '事业退休', '司法']


export const CHANGE_DETAIL_SALARY_BATCHES = ['工资', '数币']


export const CHANGE_DETAIL_REMARK_OPTIONS = [
  '车补',
  '取暖补助',
  '出勤补助',
  '山区补助',
  '地区差别补助',
  '乡镇补贴',
  '特岗津贴',
  '独生子女费',
  '电话补助',
  '临时补助',
  '其他'
]



export const TAX_HEADERS = [
  '工号',
  '*姓名',
  '*证件类型',
  '*证件号码',
  '本期收入',
  '本期免税收入',
  '基本养老保险费',
  '基本医疗保险费',
  '失业保险费',
  '住房公积金',
  '累计子女教育',
  '累计继续教育',
  '累计住房贷款利息',
  '累计住房租金',
  '累计赡养老人',
  '累计3岁以下婴幼儿照护',
  '累计个人养老金',
  '企业(职业)年金',
  '商业健康保险',
  '税延养老保险',
  '公务交通费用',
  '通讯费用',
  '律师办案费用',
  '西藏附加减除费用',
  '其他',
  '准予扣除的捐赠额',
  '减免税额',
  '备注'
]



export const SOCIAL_BASE_INSURANCE_HEADERS = [
  '120|机关事业单位养老保险',
  '180|职业年金',
  '210|失业保险',
  '310|职工基本医疗保险',
  '330|大额医疗费用补助',
  '410|工伤保险',
  '510|生育保险'
]


export const SOCIAL_BASE_FORMULA_FIELDS = ['岗位工资', '薪级工资', '教（工）龄补贴', '岗位津贴', '生活补贴']


export const HOUSING_FUND_FORMULA_FIELDS = [...SOCIAL_BASE_FORMULA_FIELDS, '住房补贴', '交通费']



// ===================== 社保基数两阶段流程（数据源 + 预览确认 + 回写） =====================

export type SocialBaseManualResolvable = SocialBaseManualChange & {
  batchRows: Array<{ batchCode: string; rowId: number }>
}



export type SocialBasePlan = {
  autoChanges: IntegratedChange[]
  manual: SocialBaseManualResolvable[]
  missing: AnnualIntegratedChangePreview[]
  existingRowCount: number
}



export type SocialBaseResolvedSource = {
  salaryRows: AnnualSalaryRow[]
  people: AnnualSourcePerson[]
  housingByIdCard: Map<string, AnnualHousingAccountRow>
  unitName: string
  canWriteSalaryWorkbook: boolean
  warnings: string[]
}



export const SALARY_FIXED_COLUMNS = {
  gross: 18,
  pension: 19,
  annuity: 20,
  medical: 21,
  unemployment: 22,
  housing: 23,
  deductionTotal: 27,
  net: 28
}



export const ACTIVE_SEED_FIELD_SOURCES: Array<[string, string[]]> = [
  ['岗位工资', ['岗位工资']],
  ['薪级工资', ['薪级工资']],
  ['岗位津贴', ['岗位津贴']],
  ['生活补贴', ['生活补贴']],
  ['绩效工资', ['绩效工资']],
  ['工作性津贴', ['工作性津贴']],
  ['教（工）龄补贴', ['教（工）龄补贴']],
  ['特岗性津补贴', ['特岗性津补贴']],
  ['交通费', ['交通费']],
  ['公车补贴', ['公车补贴']],
  ['住房补贴', ['住房补贴']],
  ['基础绩效奖', ['基础绩效奖', '基础性绩效工资']],
  ['其他一', ['其他一']],
  ['其他二', ['其他二']],
  ['其他三', ['其他三']],
  ['当月个人所得税', ['当月个人所得税']],
  ['公积金', ['公积金']],
  ['养老保险缴费', ['养老保险缴费']],
  ['职业年金缴费', ['职业年金缴费']],
  ['医疗保险', ['医疗保险']],
  ['失业保险', ['失业保险']],
  ['支出一', ['支出一']],
  ['支出二', ['支出二']],
  ['支出三', ['支出三']]
]
