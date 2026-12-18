import { all, run, type DatabaseConnection } from './connection'

export async function ensureHistorySalarySchema(database: DatabaseConnection): Promise<void> {
  await run(
    database,
    `CREATE TABLE IF NOT EXISTS history_salary_periods (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      unit_key TEXT NOT NULL,
      unit_code TEXT NOT NULL DEFAULT '',
      unit_name TEXT NOT NULL DEFAULT '',
      year INTEGER NOT NULL,
      month INTEGER NOT NULL,
      row_count INTEGER NOT NULL,
      valid_row_count INTEGER NOT NULL DEFAULT 0,
      raw_complete INTEGER NOT NULL DEFAULT 0,
      salary_categories TEXT NOT NULL,
      field_configs_json TEXT NOT NULL DEFAULT '{}',
      synced_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(unit_key, year, month)
    )`
  )
  await run(
    database,
    `CREATE TABLE IF NOT EXISTS history_salary_records (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      period_id INTEGER NOT NULL REFERENCES history_salary_periods(id) ON DELETE CASCADE,
      salary_type_id TEXT NOT NULL,
      salary_category TEXT NOT NULL,
      batch_id TEXT NOT NULL,
      batch_name TEXT NOT NULL,
      unit_code TEXT NOT NULL DEFAULT '',
      unit_name TEXT NOT NULL DEFAULT '',
      name TEXT NOT NULL,
      id_card TEXT NOT NULL,
      row_index INTEGER NOT NULL,
      values_json TEXT NOT NULL,
      raw_json TEXT NOT NULL DEFAULT '{}'
    )`
  )
  await ensureHistorySalaryColumn(database, 'history_salary_periods', 'valid_row_count', 'INTEGER NOT NULL DEFAULT 0')
  await ensureHistorySalaryColumn(database, 'history_salary_periods', 'raw_complete', 'INTEGER NOT NULL DEFAULT 0')
  await ensureHistorySalaryColumn(database, 'history_salary_periods', 'field_configs_json', `TEXT NOT NULL DEFAULT '{}'`)
  // 本地主本改造：标记该月档案来自一体化同步还是本地三张表快照，以及是否已封存。
  // 存量月份默认 integrated / 未封存，行为与改造前一致。
  await ensureHistorySalaryColumn(
    database,
    'history_salary_periods',
    'snapshot_source',
    `TEXT NOT NULL DEFAULT 'integrated'`
  )
  await ensureHistorySalaryColumn(database, 'history_salary_periods', 'sealed', 'INTEGER NOT NULL DEFAULT 0')
  await ensureHistorySalaryColumn(database, 'history_salary_records', 'raw_json', `TEXT NOT NULL DEFAULT '{}'`)
  await run(
    database,
    `UPDATE history_salary_periods
     SET valid_row_count = (
       SELECT COUNT(*)
       FROM history_salary_records r
       WHERE r.period_id = history_salary_periods.id
         AND TRIM(r.name) <> '' AND TRIM(r.id_card) <> ''
     )
     WHERE raw_complete = 0`
  )
  await run(database, 'CREATE INDEX IF NOT EXISTS idx_history_salary_records_period ON history_salary_records(period_id)')
}

async function ensureHistorySalaryColumn(
  database: DatabaseConnection,
  table: string,
  column: string,
  definition: string
): Promise<void> {
  const columns = await all<{ name: string }>(database, `PRAGMA table_info("${table}")`)
  if (columns.some((item) => item.name === column)) return
  await run(database, `ALTER TABLE "${table}" ADD COLUMN "${column}" ${definition}`)
}
