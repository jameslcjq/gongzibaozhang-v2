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
import type { AnnualHousingAccountRow, AnnualSalaryRow, AnnualSourcePerson, IntegratedChange, IntegratedPlan, SocialBaseManualResolvable, SocialBasePlan, SocialBaseResolvedSource } from './types'
import { HOUSING_FUND_FORMULA_FIELDS, INTEGRATED_FIELDS, SOCIAL_BASE_FORMULA_FIELDS } from './types'
import { normalizeIdCard, num, roundMoney, text } from './utils'
import { buildAnnualSalaryRowsFromActiveWorksheet, calculateHousingFundAmount, calculatePersonalInsuranceAmounts, calculateSocialInsuranceBase, socialBaseRowsFromSalaryRows } from './annualCalculations'
import { prepareAnnualSources, readAnnualSalaryRowsFromWorkbook, readAnnualSources, readHousingAccountRowsFromWorkbook } from './annualSources'
import { decideIntegratedUpdate } from './integratedPlan'



export function peopleFromSalaryRows(salaryRows: AnnualSalaryRow[]): AnnualSourcePerson[] {
  return salaryRows
    .filter((row) => row.idCard && row.name)
    .map((row) => ({
      idCard: row.idCard,
      name: row.name,
      values: {
        公积金: roundMoney(row.housing),
        养老保险缴费: roundMoney(row.pension),
        职业年金缴费: roundMoney(row.annuity),
        医疗保险: roundMoney(row.medical),
        失业保险: roundMoney(row.unemployment)
      }
    }))
}



export async function resolveSocialBaseSource(input: SocialBasePreviewInput): Promise<SocialBaseResolvedSource> {
  const warnings: string[] = []
  if (input.dataSourceMode === 'salary-workbook') {
    if (!input.salaryWorkbookPath) throw new Error('数据源为工资表，但未检测到工资表文件，请确认导入文件夹后刷新重试')
    const sources = await readAnnualSources({
      salaryWorkbookPath: input.salaryWorkbookPath,
      housingAccountWorkbookPath: input.housingAccountWorkbookPath,
      insuranceDetailWorkbookPaths: []
    })
    const prepared = prepareAnnualSources(sources)
    warnings.push(...prepared.warnings)
    if (prepared.nameIdCardMismatches.length > 0) {
      warnings.push(`有 ${prepared.nameIdCardMismatches.length} 条五险明细同名但身份证不同，已跳过这些明细的工资表回写。`)
    }
    return {
      salaryRows: sources.salaryRows,
      people: prepared.people,
      housingByIdCard: prepared.housingByIdCard,
      unitName: sources.unitName,
      canWriteSalaryWorkbook: true,
      warnings
    }
  }

  const salaryRows = await buildAnnualSalaryRowsFromActiveWorksheet()
  const housingByIdCard = input.housingAccountWorkbookPath
    ? await readHousingAccountRowsFromWorkbook(input.housingAccountWorkbookPath)
    : new Map<string, AnnualHousingAccountRow>()
  const settings = await readUnitSettings()
  return {
    salaryRows,
    people: peopleFromSalaryRows(salaryRows),
    housingByIdCard,
    unitName: settings.unitFullName || '',
    canWriteSalaryWorkbook: false,
    warnings
  }
}



// 与 buildAnnualIntegratedPlan 同源分组，但对多批次歧义项额外暴露可选批次，供用户选目标批次（默认 001）。
export async function buildSocialBaseIntegratedPlan(sourcePeople: AnnualSourcePerson[]): Promise<SocialBasePlan> {
  const worksheet = getWorksheetByName('在职工资')
  const columns = getWorksheetLocalColumns(worksheet)
  const idColumn = columns.find((column) => column.field.name === '证件号码')?.columnName
  const nameColumn = columns.find((column) => column.field.name === '姓名')?.columnName
  const batchColumn = columns.find((column) => column.field.name === '工资批次编码')?.columnName
  if (!idColumn) throw new Error('在职工资缺少证件号码字段')
  const fieldColumns = new Map(columns.map((column) => [column.field.name, column.columnName]))
  const database = await getDatabase()
  const rows = await all<Record<string, unknown>>(database, `SELECT * FROM ${tableNameOf(worksheet)}`)
  if (rows.length === 0) {
    return { autoChanges: [], manual: [], missing: [], existingRowCount: 0 }
  }

  const latestByIdBatch = new Map<string, Record<string, unknown>>()
  for (const row of rows) {
    const idCard = normalizeIdCard(row[idColumn])
    if (!idCard) continue
    const key = batchColumn ? `${idCard}::${text(row[batchColumn])}` : idCard
    const previous = latestByIdBatch.get(key)
    if (!previous || num(row.id) > num(previous.id)) latestByIdBatch.set(key, row)
  }
  const rowsByIdCard = new Map<string, Record<string, unknown>[]>()
  for (const row of latestByIdBatch.values()) {
    const idCard = normalizeIdCard(row[idColumn])
    const grouped = rowsByIdCard.get(idCard) ?? []
    grouped.push(row)
    rowsByIdCard.set(idCard, grouped)
  }

  const autoChanges: IntegratedChange[] = []
  const manual: SocialBaseManualResolvable[] = []
  const missing: AnnualIntegratedChangePreview[] = []
  for (const person of sourcePeople) {
    const personRows = rowsByIdCard.get(person.idCard)
    if (!personRows) {
      for (const fieldName of INTEGRATED_FIELDS) {
        if (!(fieldName in person.values)) continue
        missing.push({
          idCard: person.idCard,
          name: person.name,
          fieldName,
          sourceValue: roundMoney(num(person.values[fieldName])),
          targetValue: 0,
          reason: '在职工资中未找到该身份证'
        })
      }
      continue
    }
    for (const fieldName of INTEGRATED_FIELDS) {
      if (!(fieldName in person.values)) continue
      const columnName = fieldColumns.get(fieldName)
      if (!columnName) continue
      const sourceValue = roundMoney(num(person.values[fieldName]))
      const targetValue = roundMoney(personRows.reduce((sum, row) => sum + num(row[columnName]), 0))
      if (roundMoney(sourceValue - targetValue) === 0) continue
      const decision = decideIntegratedUpdate(personRows, columnName, sourceValue, batchColumn)
      const base = {
        idCard: person.idCard,
        name: person.name || (nameColumn ? text(personRows[0]?.[nameColumn]) : ''),
        fieldName,
        sourceValue,
        targetValue
      }
      if (decision.ok) {
        autoChanges.push({ ...base, reason: decision.reason, updates: decision.updates })
      } else {
        const batchRows = personRows.map((row) => ({
          batchCode: (batchColumn ? text(row[batchColumn]) : '') || '(无批次)',
          rowId: num(row.id),
          currentValue: roundMoney(num(row[columnName]))
        }))
        const defaultBatchCode = batchRows.find((row) => row.batchCode === '001')?.batchCode ?? batchRows[0]?.batchCode ?? '001'
        manual.push({
          ...base,
          reason: decision.reason,
          batchOptions: batchRows.map((row) => ({ batchCode: row.batchCode, currentValue: row.currentValue })),
          defaultBatchCode,
          batchRows: batchRows.map((row) => ({ batchCode: row.batchCode, rowId: row.rowId }))
        })
      }
    }
  }
  return { autoChanges, manual, missing, existingRowCount: rows.length }
}



export function resolveSocialBaseManual(
  manual: SocialBaseManualResolvable[],
  batchSelections: SocialBaseBatchSelection[]
): IntegratedChange[] {
  const selectionByKey = new Map(
    batchSelections.map((selection) => [`${selection.idCard}::${selection.fieldName}`, selection.batchCode])
  )
  return manual.map((item) => {
    const chosen = selectionByKey.get(`${item.idCard}::${item.fieldName}`)
    if (!chosen) throw new Error(`${item.name}的${item.fieldName}尚未确认批次，请重新预览并选择批次`)
    // R-GZ-20261014-20：过时选择或同批次重复行不能变成清零/重复写入计划。
    if (item.batchRows.filter(row => row.batchCode === chosen).length !== 1) {
      throw new Error(`${item.name}的${item.fieldName}所选批次已变化或存在重复，请重新预览并选择批次`)
    }
    return {
      idCard: item.idCard,
      name: item.name,
      fieldName: item.fieldName,
      sourceValue: item.sourceValue,
      targetValue: item.targetValue,
      reason: `多批次已选批次 ${chosen}`,
      updates: item.batchRows.map((row) => ({
        rowId: row.rowId,
        value: row.batchCode === chosen ? item.sourceValue : 0
      }))
    }
  })
}



export function changedIdsFromPlan(plan: SocialBasePlan): { changed: Set<string>; manual: Set<string> } {
  const changed = new Set<string>()
  const manual = new Set<string>()
  for (const change of plan.autoChanges) changed.add(change.idCard)
  for (const item of plan.manual) {
    changed.add(item.idCard)
    manual.add(item.idCard)
  }
  return { changed, manual }
}



export function buildSocialBaseChangeRows(
  people: AnnualSourcePerson[],
  changedIds: Set<string>,
  manualIds: Set<string>
): SocialBaseChangeRow[] {
  return people
    .filter((person) => changedIds.has(person.idCard))
    .map((person) => {
      const housing = roundMoney(num(person.values['公积金']))
      const pension = roundMoney(num(person.values['养老保险缴费']))
      const annuity = roundMoney(num(person.values['职业年金缴费']))
      const medical = roundMoney(num(person.values['医疗保险']))
      const unemployment = roundMoney(num(person.values['失业保险']))
      return {
        idCard: person.idCard,
        name: person.name,
        pension,
        annuity,
        medical,
        unemployment,
        housing,
        deductionTotal: roundMoney(pension + annuity + medical + unemployment + housing),
        netPay: 0,
        batchNote: manualIds.has(person.idCard) ? '多批次已选批次' : ''
      }
    })
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'))
}
