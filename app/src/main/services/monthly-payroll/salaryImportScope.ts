import { get, run, type DatabaseConnection } from '../../db/connection'
import type { SalaryPeriod } from '../../../shared/salaryPeriod'

export type SalaryImportScope = { fields: string[]; idCards: string[] }
const keyFor = (period: SalaryPeriod) => `monthly-payroll.salary-import-scope.${period.year}-${String(period.month).padStart(2, '0')}`

export function mergeSalaryImportScopes(...scopes: SalaryImportScope[]): SalaryImportScope {
  return {
    fields: [...new Set(scopes.flatMap(scope => scope.fields))],
    idCards: [...new Set(scopes.flatMap(scope => scope.idCards))]
  }
}

export async function readSalaryImportScope(database: DatabaseConnection, period: SalaryPeriod): Promise<SalaryImportScope> {
  const row = await get<{ value: string }>(database, 'SELECT value FROM app_settings WHERE key = ?', [keyFor(period)])
  if (!row) return { fields: [], idCards: [] }
  const scope = JSON.parse(row.value)
  if (!Array.isArray(scope.fields) || !Array.isArray(scope.idCards) ||
    ![...scope.fields, ...scope.idCards].every(value => typeof value === 'string' && value.trim())) {
    throw new Error('本月工资回传范围记录损坏，请恢复数据后重试')
  }
  return scope
}

/** 与工资回写共用事务。按期间保留回传范围，金额每次取当前工资表；重出文件不会丢失已识别的项目。 */
export async function rememberSalaryImportScope(database: DatabaseConnection, period: SalaryPeriod, scope: SalaryImportScope): Promise<void> {
  if (!scope.fields.length || !scope.idCards.length) return
  const merged = mergeSalaryImportScopes(await readSalaryImportScope(database, period), scope)
  await run(database, `INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`,
  [keyFor(period), JSON.stringify(merged)])
}
