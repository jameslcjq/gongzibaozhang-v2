import { createHash } from 'node:crypto'
import { all, getDatabase } from '../db/connection'
import { getWorksheetLocalColumns } from '../db/schema'
import { readUnitSettings } from './unitSettings'
import { getWorksheetByName, tableNameOf } from './worksheetTable'
import { readMonthlyPayrollSettings } from './monthly-payroll/monthlyPayrollSettings'
import { resolveCurrentSalaryPeriod } from './localSalaryCycle'
import { historyUnitKey } from './historySalary'
import { num } from './monthly-payroll/monthlyPayrollUtils'

/** Read-only guard: include all current rows so edits to pay, identity or batches invalidate the preview. */
export async function readSocialBaseTargetSnapshot() {
  const database = await getDatabase()
  const unit = await readUnitSettings()
  const payrollSettings = await readMonthlyPayrollSettings()
  const tables = await Promise.all(['在职工资', '退休工资', '其他工资'].map(async name => {
    const worksheet = getWorksheetByName(name)
    const columns = getWorksheetLocalColumns(worksheet)
    const rows = await all<Record<string, unknown>>(database, `SELECT * FROM ${tableNameOf(worksheet)} ORDER BY id`)
    return { name, columns: columns.map(c => ({ name: c.field.name, column: c.columnName })), rows }
  }))
  const period = tables.some(table => table.rows.length > 0) ? await resolveCurrentSalaryPeriod() : undefined
  const hasHistory = await all(database, "SELECT name FROM sqlite_master WHERE type='table' AND name='history_salary_periods'")
  const history = period && hasHistory.length ? await all<{ sealed: number }>(database,
    'SELECT sealed FROM history_salary_periods WHERE unit_key = ? AND year = ? AND month = ?',
    [historyUnitKey(unit.unitImportCode, unit.unitFullName), period.year, period.month]) : []
  const active = tables[0]
  const hasOperations = await all(database, "SELECT name FROM sqlite_master WHERE type='table' AND name='operation_batches'")
  const formalRows = period && hasOperations.length ? await all<{meta_json: string | null}>(database,
    "SELECT meta_json FROM operation_batches WHERE kind='insurance-assessment.apply' AND target_name=?",
    [`${period.year}-${String(period.month).padStart(2,'0')}`]) : []
  const formalInsuranceIds: string[] = formalRows.flatMap(row => {
    if (!row.meta_json) return []
    const meta = JSON.parse(row.meta_json)
    return meta.unitKey === historyUnitKey(unit.unitImportCode,unit.unitFullName) && Array.isArray(meta.normalIds) ? meta.normalIds.map(String) : []
  })
  const activeRows = active.rows.map(row => ({
    id: num(row.id),
    values: Object.fromEntries(active.columns.map(c => [c.name, row[c.column]]))
  }))
  return {
    fingerprint: createHash('sha256').update(JSON.stringify({ unit, payrollSettings, tables, period, history, formalInsuranceIds })).digest('hex'),
    formalInsuranceIds,
    period,
    sealed: history.some(row => num(row.sealed) !== 0),
    activeRows,
    activeFields: active.columns.map(c => c.name)
  }
}

