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
import type { AnnualInsuranceKind, AnnualInsuranceSourceRow, AnnualSalaryRow, AnnualSourcePerson, PersonalTaxRow, SocialInsuranceBaseRow } from './types'
import { HOUSING_FUND_FORMULA_FIELDS, SOCIAL_BASE_FORMULA_FIELDS } from './types'
import { normalizeIdCard, num, roundMoney, roundUpWholeMoney, roundWholeMoney, text } from './utils'



export async function buildPersonalTaxRows(incomeFields: string[]): Promise<PersonalTaxRow[]> {
  const worksheet = getWorksheetByName('在职工资')
  const columns = getWorksheetLocalColumns(worksheet)
  const colByField = new Map(columns.map((column) => [column.field.name, column.columnName]))
  const idColumn = colByField.get('证件号码')
  const nameColumn = colByField.get('姓名')
  const batchColumn = colByField.get('工资批次编码')
  if (!idColumn || !nameColumn) throw new Error('在职工资缺少姓名或证件号码字段')

  const missingIncomeFields = incomeFields.filter((field) => !colByField.has(field))
  if (missingIncomeFields.length > 0) {
    throw new Error(`在职工资缺少字段：${missingIncomeFields.join('、')}`)
  }
  const canCalculateHousingFund = HOUSING_FUND_FORMULA_FIELDS.every((field) => colByField.has(field))

  const database = await getDatabase()
  const rawRows = await all<Record<string, unknown>>(
    database,
    `SELECT * FROM ${tableNameOf(worksheet)}`
  )

  const latestByIdBatch = new Map<string, Record<string, unknown>>()
  for (const row of rawRows) {
    const idCard = normalizeIdCard(row[idColumn])
    if (!idCard) continue
    const key = batchColumn ? `${idCard}\u0000${text(row[batchColumn])}` : idCard
    const previous = latestByIdBatch.get(key)
    if (!previous || num(row.id) > num(previous.id)) latestByIdBatch.set(key, row)
  }

  const byIdCard = new Map<string, Record<string, unknown>[]>()
  for (const row of latestByIdBatch.values()) {
    const idCard = normalizeIdCard(row[idColumn])
    const grouped = byIdCard.get(idCard) ?? []
    grouped.push(row)
    byIdCard.set(idCard, grouped)
  }

  const taxRows: PersonalTaxRow[] = []
  for (const [idCard, personRows] of byIdCard.entries()) {
    const representative = personRows.reduce((best, row) => (num(row.id) > num(best.id) ? row : best))
    const sumField = (fieldName: string): number => {
      const columnName = colByField.get(fieldName)
      if (!columnName) return 0
      return roundMoney(personRows.reduce((sum, row) => sum + num(row[columnName]), 0))
    }
    const income = roundMoney(incomeFields.reduce((sum, field) => sum + sumField(field), 0))
    const housing = resolvePersonalTaxHousingFund(
      colByField.has('公积金'),
      sumField('公积金'),
      canCalculateHousingFund ? calculateHousingFundAmount(sumField) : 0
    )
    taxRows.push({
      idCard,
      name: text(representative[nameColumn]),
      income,
      pension: sumField('养老保险缴费'),
      medical: sumField('医疗保险'),
      unemployment: sumField('失业保险'),
      housing,
      annuity: sumField('职业年金缴费')
    })
  }

  return taxRows
    .filter((row) => row.name && row.idCard)
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'))
}



export async function buildAnnualSalaryRowsFromActiveWorksheet(): Promise<AnnualSalaryRow[]> {
  const worksheet = getWorksheetByName('在职工资')
  const columns = getWorksheetLocalColumns(worksheet)
  const colByField = new Map(columns.map((column) => [column.field.name, column.columnName]))
  const idColumn = colByField.get('证件号码')
  const nameColumn = colByField.get('姓名')
  const batchColumn = colByField.get('工资批次编码')
  if (!idColumn || !nameColumn) throw new Error('在职工资缺少姓名或证件号码字段')

  const missingBaseFields = SOCIAL_BASE_FORMULA_FIELDS.filter((field) => !colByField.has(field))
  if (missingBaseFields.length > 0) {
    throw new Error(`在职工资缺少五险基数字段：${missingBaseFields.join('、')}`)
  }
  const canCalculateHousingFund = HOUSING_FUND_FORMULA_FIELDS.every((field) => colByField.has(field))
  const housingColumn = colByField.get('公积金')

  const database = await getDatabase()
  const rawRows = await all<Record<string, unknown>>(
    database,
    `SELECT * FROM ${tableNameOf(worksheet)}`
  )

  const latestByIdBatch = new Map<string, Record<string, unknown>>()
  for (const row of rawRows) {
    const idCard = normalizeIdCard(row[idColumn])
    if (!idCard) continue
    const key = batchColumn ? `${idCard}\u0000${text(row[batchColumn])}` : idCard
    const previous = latestByIdBatch.get(key)
    if (!previous || num(row.id) > num(previous.id)) latestByIdBatch.set(key, row)
  }

  const byIdCard = new Map<string, Record<string, unknown>[]>()
  for (const row of latestByIdBatch.values()) {
    const idCard = normalizeIdCard(row[idColumn])
    const grouped = byIdCard.get(idCard) ?? []
    grouped.push(row)
    byIdCard.set(idCard, grouped)
  }

  const rows: AnnualSalaryRow[] = []
  for (const [idCard, personRows] of byIdCard.entries()) {
    const representative = personRows.reduce((best, row) => (num(row.id) > num(best.id) ? row : best))
    const sumField = (fieldName: string): number => {
      const columnName = colByField.get(fieldName)
      if (!columnName) return 0
      return roundMoney(personRows.reduce((sum, row) => sum + num(row[columnName]), 0))
    }
    rows.push({
      rowNumber: num(representative.id) || rows.length + 1,
      idCard,
      name: text(representative[nameColumn]),
      housing: canCalculateHousingFund
        ? calculateHousingFundAmount(sumField)
        : roundMoney(personRows.reduce((sum, row) => sum + num(housingColumn ? row[housingColumn] : 0), 0)),
      socialBase: calculateSocialInsuranceBase(sumField),
      ...calculatePersonalInsuranceAmounts(sumField)
    })
  }

  return rows
    .filter((row) => row.name && row.idCard)
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'))
}



export function socialBaseRowsFromSalaryRows(salaryRows: AnnualSalaryRow[]): SocialInsuranceBaseRow[] {
  return salaryRows
    .map((row) => ({
      idCard: row.idCard,
      name: row.name,
      base: row.socialBase
    }))
    .filter((row) => row.name && row.idCard && row.base > 0)
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'))
}



export function calculateSocialInsuranceBase(sumField: (fieldName: string) => number): number {
  return roundUpWholeMoney(calculateSocialInsuranceBaseRaw(sumField))
}



export function calculateSocialInsuranceBaseRaw(sumField: (fieldName: string) => number): number {
  const postAllowance = sumField('岗位津贴')
  const livingAllowance = sumField('生活补贴')
  return (
    sumField('岗位工资') +
    sumField('薪级工资') +
    sumField('教（工）龄补贴') +
    postAllowance +
    livingAllowance +
    ((postAllowance + livingAllowance) * 3) / 7
  )
}



export function calculateHousingFundAmount(sumField: (fieldName: string) => number): number {
  const basicSalary = sumField('岗位工资')
  const salaryGrade = sumField('薪级工资')
  const base =
    calculateSocialInsuranceBaseRaw(sumField) +
    sumField('住房补贴') +
    sumField('交通费') +
    (basicSalary + salaryGrade) / 12
  return roundWholeMoney(base * 0.12)
}



export function calculatePersonalInsuranceAmounts(
  sumField: (fieldName: string) => number
): Pick<AnnualSalaryRow, 'pension' | 'annuity' | 'medical' | 'unemployment'> {
  const rawBase = calculateSocialInsuranceBaseRaw(sumField)
  return {
    pension: roundMoney(rawBase * 0.08),
    annuity: roundMoney(rawBase * 0.04),
    medical: roundMoney(rawBase * 0.02 + 5),
    unemployment: roundMoney(rawBase * 0.005)
  }
}



export function inferInsuranceField(row: AnnualInsuranceSourceRow): string | undefined {
  switch (row.sourceKind) {
    case 'pension':
      return '养老保险缴费'
    case 'annuity':
      return '职业年金缴费'
    case 'unemployment':
      return '失业保险'
    case 'medical-basic':
    case 'medical-large':
      return '医疗保险'
    default:
      return undefined
  }
}



export function inferInsuranceKindFromRate(value: string): AnnualInsuranceKind {
  switch (normalizeInsuranceRate(value)) {
    case '8%':
      return 'pension'
    case '4%':
      return 'annuity'
    case '0.5%':
      return 'unemployment'
    case '2%':
      return 'medical-basic'
    case '100%':
      return 'medical-large'
    default:
      return 'unknown'
  }
}



export function normalizeInsuranceRate(value: string): string {
  const normalized = text(value).replace(/\s+/g, '')
  const match = normalized.match(/^(\d+(?:\.\d+)?)%$/)
  if (!match) return normalized
  const rate = Number(match[1])
  return Number.isFinite(rate) ? `${Number(rate.toFixed(4))}%` : normalized
}
