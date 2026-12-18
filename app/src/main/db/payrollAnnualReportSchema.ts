import { all, run, type DatabaseConnection } from './connection'

export async function ensurePayrollAnnualReportSchema(database: DatabaseConnection): Promise<void> {
  await run(
    database,
    `CREATE TABLE IF NOT EXISTS payroll_annual_reports (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      year INTEGER NOT NULL UNIQUE,
      base_period TEXT NOT NULL,
      base_source TEXT NOT NULL DEFAULT 'history',
      total_performance REAL NOT NULL DEFAULT 0,
      total_head_teacher REAL NOT NULL DEFAULT 0,
      total_overtime REAL NOT NULL DEFAULT 0,
      default_compulsory_edu TEXT NOT NULL DEFAULT '是',
      default_raise_ten TEXT NOT NULL DEFAULT '否',
      default_rural_allowance REAL NOT NULL DEFAULT 0,
      reference_file_name TEXT NOT NULL DEFAULT '',
      rows_json TEXT NOT NULL,
      updated_by_name TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL
    )`
  )
  await ensureColumn(database, 'payroll_annual_reports', 'base_source', `TEXT NOT NULL DEFAULT 'history'`)
  await ensureColumn(database, 'payroll_annual_reports', 'default_compulsory_edu', `TEXT NOT NULL DEFAULT '是'`)
  await ensureColumn(database, 'payroll_annual_reports', 'default_raise_ten', `TEXT NOT NULL DEFAULT '否'`)
  await ensureColumn(database, 'payroll_annual_reports', 'default_rural_allowance', 'REAL NOT NULL DEFAULT 0')
  await ensureColumn(database, 'payroll_annual_reports', 'reference_file_name', `TEXT NOT NULL DEFAULT ''`)
  await ensureColumn(database, 'payroll_annual_reports', 'updated_by_name', `TEXT NOT NULL DEFAULT ''`)
}

async function ensureColumn(
  database: DatabaseConnection,
  table: string,
  column: string,
  definition: string
): Promise<void> {
  const columns = await all<{ name: string }>(database, `PRAGMA table_info("${table}")`)
  if (columns.some((item) => item.name === column)) return
  await run(database, `ALTER TABLE "${table}" ADD COLUMN "${column}" ${definition}`)
}
