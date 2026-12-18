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
import type { AnnualInsuranceSourceRow, AnnualSalaryRow, AnnualSourcePerson, IntegratedChange, IntegratedPlan, IntegratedUpdate } from './types'
import { ACTIVE_SEED_FIELD_SOURCES, INTEGRATED_FIELDS } from './types'
import { normalizeIdCard, num, roundMoney, text } from './utils'
import { inferInsuranceField } from './annualCalculations'



export async function buildAnnualIntegratedPlan(sourcePeople: AnnualSourcePerson[]): Promise<IntegratedPlan> {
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
    return { changes: [], manual: [], missing: [], existingRowCount: 0 }
  }

  const latestByIdBatch = new Map<string, Record<string, unknown>>()
  for (const row of rows) {
    const idCard = normalizeIdCard(row[idColumn])
    if (!idCard) continue
    const key = batchColumn ? `${idCard}\u0000${text(row[batchColumn])}` : idCard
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

  const changes: IntegratedChange[] = []
  const manual: AnnualIntegratedChangePreview[] = []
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
      const preview = {
        idCard: person.idCard,
        name: person.name || (nameColumn ? text(personRows[0]?.[nameColumn]) : ''),
        fieldName,
        sourceValue,
        targetValue,
        reason: decision.reason
      }
      if (decision.ok) changes.push({ ...preview, updates: decision.updates })
      else manual.push(preview)
    }
  }
  return { changes, manual, missing, existingRowCount: rows.length }
}




export function decideIntegratedUpdate(
  personRows: Record<string, unknown>[],
  fieldColumn: string,
  sourceValue: number,
  batchColumn: string | undefined
): { ok: true; reason: string; updates: IntegratedUpdate[] } | { ok: false; reason: string } {
  const nonZeroRows = personRows.filter((row) => num(row[fieldColumn]) !== 0)
  if (sourceValue === 0) {
    return {
      ok: true,
      reason: '来源为 0，清空该字段现有批次金额',
      updates: personRows.map((row) => ({ rowId: num(row.id), value: 0 }))
    }
  }
  if (nonZeroRows.length === 1) {
    return {
      ok: true,
      reason: `沿用该字段已有批次${batchColumn ? ` ${text(nonZeroRows[0][batchColumn])}` : ''}`,
      updates: [{ rowId: num(nonZeroRows[0].id), value: sourceValue }]
    }
  }
  if (nonZeroRows.length > 1) {
    return { ok: false, reason: '该字段在多个批次都有金额，无法自动判断拆分方式' }
  }
  const preferred = personRows.find((row) => !batchColumn || text(row[batchColumn]) === '001') ?? personRows[0]
  if (!preferred) return { ok: false, reason: '在职工资没有可写入行' }
  return {
    ok: true,
    reason: batchColumn ? `写入批次 ${text(preferred[batchColumn]) || '当前行'}` : '写入当前行',
    updates: [{ rowId: num(preferred.id), value: sourceValue }]
  }
}



export async function seedIntegratedActiveFromSalarySummary(
  salary: SalarySummary,
  sourcePeople: AnnualSourcePerson[]
): Promise<number> {
  if (salary.activePeople.length === 0) return 0
  const worksheet = getWorksheetByName('在职工资')
  const columns = getWorksheetLocalColumns(worksheet)
  const table = tableNameOf(worksheet)
  const database = await getDatabase()
  const countRows = await all<{ total: number }>(database, `SELECT COUNT(*) AS total FROM ${table}`)
  if ((countRows[0]?.total ?? 0) > 0) return 0

  const fieldColumns = new Map(columns.map((column) => [column.field.name, column.columnName]))
  const idColumn = fieldColumns.get('证件号码')
  if (!idColumn) throw new Error('在职工资缺少证件号码字段')

  const unitSettings = await readUnitSettings()
  const salaryType = unitSettings.salaryExportSaltypes?.[0]
  const period = await resolveIntegratedActiveSeedPeriod()
  const sourceByIdCard = new Map(sourcePeople.map((person) => [person.idCard, person]))
  const rows = salary.activePeople
    .map((person, index) =>
      buildIntegratedActiveSeedRow(person, index, fieldColumns, {
        unitCode: unitSettings.unitImportCode,
        unitName: unitSettings.unitFullName,
        salaryTypeCode: salaryType?.saltype_id ?? '2',
        salaryTypeName: salaryType?.saltype_name ?? '002事业',
        period,
        source: sourceByIdCard.get(person.idCard)
      })
    )
    .filter((row) => text(row[idColumn]))
  if (rows.length === 0) return 0

  const settings = await readMonthlyPayrollSettings()
  applyIntegratedComputedFieldsToRows(worksheet, rows, settings.taxField)

  const { lastId: batchId } = await runWithLastId(
    database,
    `INSERT INTO import_batches (source_name, worksheet_id, worksheet_name, status) VALUES (?, ?, ?, 'pending')`,
    ['五险一金更新自动写入', worksheet.worksheetId, worksheet.name]
  )

  await run(database, 'BEGIN TRANSACTION')
  let insertedRows = 0
  try {
    const now = new Date().toISOString()
    const batchSize = 200
    for (let batchStart = 0; batchStart < rows.length; batchStart += batchSize) {
      const batch = rows.slice(batchStart, batchStart + batchSize)
      const allColumnNames = Array.from(new Set(batch.flatMap((row) => Object.keys(row))))
      const columnList = [...allColumnNames.map(quoteIdentifier), '"md_created_at"', '"md_updated_at"'].join(', ')
      const singleRowPlaceholders = `(${[...allColumnNames.map(() => '?'), '?', '?'].join(', ')})`
      const allPlaceholders = batch.map(() => singleRowPlaceholders).join(', ')
      const params: unknown[] = []
      for (const row of batch) {
        for (const columnName of allColumnNames) params.push(row[columnName] ?? null)
        params.push(now, now)
      }
      const { lastId } = await runWithLastId(
        database,
        `INSERT INTO ${table} (${columnList}) VALUES ${allPlaceholders}`,
        params
      )
      const firstId = lastId - batch.length + 1
      const rowPlaceholders = batch.map(() => '(?, ?, ?, ?, ?)').join(', ')
      const rowParams: unknown[] = []
      for (let index = 0; index < batch.length; index += 1) {
        rowParams.push(batchId, worksheet.name, firstId + index, 'insert', null)
      }
      await run(
        database,
        `INSERT INTO import_batch_rows (batch_id, worksheet_name, record_id, action, previous_values) VALUES ${rowPlaceholders}`,
        rowParams
      )
      insertedRows += batch.length
    }

    const message = `五险一金更新：在职工资为空，已按更新后的工资表新增 ${insertedRows} 人`
    await run(
      database,
      `UPDATE import_batches SET status = 'imported', row_count = ?, message = ? WHERE id = ?`,
      [insertedRows, message, batchId]
    )
    await run(
      database,
      `INSERT INTO import_logs (file_name, worksheet_name, ok, imported_rows, message, batch_id) VALUES (?, ?, 1, ?, ?, ?)`,
      ['五险一金更新自动写入', worksheet.name, insertedRows, message, batchId]
    )
    await invalidateWorksheetPayrollRuns(database, worksheet)
    await run(database, 'COMMIT')
  } catch (error) {
    await run(database, 'ROLLBACK')
    await run(
      database,
      `UPDATE import_batches SET status = 'failed', message = ? WHERE id = ?`,
      [error instanceof Error ? error.message : '五险一金写入在职工资失败', batchId]
    )
    throw error
  }

  await refreshAllPersonnelStatuses(database)
  return insertedRows
}


async function resolveIntegratedActiveSeedPeriod(): Promise<SalaryPeriod> {
  try {
    return await resolveCurrentSalaryPeriod()
  } catch (error) {
    if (!(error instanceof Error) || error.message !== '三张工资表里没有数据，无法判断当前月份。') throw error
    const now = new Date()
    return { year: now.getFullYear(), month: now.getMonth() + 1 }
  }
}



export function buildIntegratedActiveSeedRow(
  person: PayrollPerson,
  index: number,
  fieldColumns: Map<string, string>,
  defaults: {
    unitCode: string
    unitName: string
    salaryTypeCode: string
    salaryTypeName: string
    period: SalaryPeriod
    source?: AnnualSourcePerson
  }
): Record<string, WorksheetRecordValue> {
  const row: Record<string, WorksheetRecordValue> = {}
  const assign = (fieldName: string, value: WorksheetRecordValue | undefined): void => {
    const columnName = fieldColumns.get(fieldName)
    if (!columnName || value === undefined) return
    row[columnName] = value === '' ? null : value
  }
  const assignNumber = (fieldName: string, sourceNames: string[]): void => {
    assign(fieldName, salaryPersonNumber(person, sourceNames))
  }

  assign('单位编码', defaults.unitCode)
  assign('单位名称', defaults.unitName)
  assign('工资类别编码', defaults.salaryTypeCode)
  assign('工资类别名称', defaults.salaryTypeName)
  assign('业务年度', defaults.period.year)
  assign('月份', defaults.period.month)
  assign('姓名', person.name)
  assign('证件号码', person.idCard)
  assign('工资批次编码', '001')
  assign('工资批次名称', '工资')
  assign('部门内序号', num(person.values['序号']) || index + 1)
  for (const [fieldName, sourceNames] of ACTIVE_SEED_FIELD_SOURCES) assignNumber(fieldName, sourceNames)
  for (const fieldName of INTEGRATED_FIELDS) {
    if (defaults.source && Object.prototype.hasOwnProperty.call(defaults.source.values, fieldName)) {
      assign(fieldName, roundMoney(num(defaults.source.values[fieldName])))
    }
  }
  const backpay = activeBackpayAdjustmentTotals(person)
  assign('补发工资', backpay.increaseTotal)
  assign('补扣工资', backpay.deductionTotal)
  return row
}



export function salaryPersonNumber(person: PayrollPerson, sourceNames: string[]): number {
  for (const sourceName of sourceNames) {
    if (Object.prototype.hasOwnProperty.call(person.values, sourceName)) {
      return roundMoney(num(person.values[sourceName]))
    }
  }
  return 0
}



export async function applyIntegratedPlan(
  plan: IntegratedPlan,
  validate?: () => Promise<void>,
  validateFilesBeforeCommit?: () => void,
  persistFinalResults?: () => Promise<void>
): Promise<void> {
  if (plan.changes.length === 0 && !persistFinalResults) return
  if (!validate || !validateFilesBeforeCommit) throw new Error("工资回写必须绑定有效预览和来源校验")
  const worksheet = getWorksheetByName('在职工资')
  const columns = getWorksheetLocalColumns(worksheet)
  const fieldColumns = new Map(columns.map((column) => [column.field.name, column.columnName]))
  const table = tableNameOf(worksheet)
  const database = await getDatabase()
  const settings = await readMonthlyPayrollSettings()
  const now = new Date().toISOString()
  const updatesByRow = new Map<number, Record<string, WorksheetRecordValue>>()
  for (const change of plan.changes) {
    const columnName = fieldColumns.get(change.fieldName)
    if (!columnName) continue
    for (const update of change.updates) {
      const values = updatesByRow.get(update.rowId) ?? {}
      values[columnName] = update.value
      updatesByRow.set(update.rowId, values)
    }
  }

  await run(database, 'BEGIN TRANSACTION')
  try {
    await validate?.()
    for (const [rowId, values] of updatesByRow.entries()) {
      await applyIntegratedComputedFieldsForUpdate(database, worksheet, rowId, values, settings.taxField)
      const columnNames = Object.keys(values)
      if (columnNames.length === 0) continue
      const assignments = columnNames
        .map((columnName) => `${quoteIdentifier(columnName)} = ?`)
        .concat('"md_updated_at" = ?')
        .join(', ')
      await run(
        database,
        `UPDATE ${table} SET ${assignments} WHERE "id" = ?`,
        [...columnNames.map((columnName) => values[columnName]), now, rowId]
      )
    }
    if (updatesByRow.size) await invalidateWorksheetPayrollRuns(
      database,
      worksheet,
      `"id" IN (${[...updatesByRow.keys()].map(() => '?').join(', ')})`,
      [...updatesByRow.keys()]
    )
    await persistFinalResults?.()
    validateFilesBeforeCommit?.()
    await run(database, 'COMMIT')
  } catch (error) {
    await run(database, 'ROLLBACK')
    throw error
  }
}


/** 展示最终同一次事务的逐行字段差异，包括跨批次清零和全部重算合计。 */
export function buildFullActiveReviewRows(target: Awaited<ReturnType<typeof readSocialBaseTargetSnapshot>>, changes: IntegratedChange[]): import('../../../shared/types').SocialBaseReviewRow[] {
  const worksheet = getWorksheetByName('在职工资')
  const columns = getWorksheetLocalColumns(worksheet)
  const result: import('../../../shared/types').SocialBaseReviewRow[] = []
  for (const row of target.activeRows) {
    const affected = changes.filter(change => change.updates.some(update => update.rowId === row.id))
    if (!affected.length) continue
    const values = Object.fromEntries(columns.map(c => [c.columnName, row.values[c.field.name] as WorksheetRecordValue]))
    for (const change of affected) {
      const column = columns.find(c => c.field.name === change.fieldName)
      if (!column) throw new Error('目标字段不存在，请重新预览')
      values[column.columnName] = change.updates.find(update => update.rowId === row.id)!.value
    }
    applyIntegratedComputedFieldsToRows(worksheet, [values], '补扣工资')
    for (const column of columns) {
      const oldValue = num(row.values[column.field.name]), newValue = num(values[column.columnName])
      if (oldValue === newValue) continue
      result.push({name:String(row.values['姓名'] ?? affected[0].name),idCard:affected[0].idCard,batchCode:String(row.values['工资批次编码'] ?? ''),fieldName:column.field.name,oldValue,newValue,difference:roundMoney(newValue-oldValue),reason:newValue===0?'清零':'确认后写入（含重算合计）'})
    }
  }
  return result
}
