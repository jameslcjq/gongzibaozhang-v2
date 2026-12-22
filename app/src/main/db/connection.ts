import { validateDevelopmentDatabase, assertDevelopmentDatabaseFile } from '../config/developmentIsolation'
import { mkdir, stat } from 'node:fs/promises'
import { totalmem } from 'node:os'
import { selectSqliteCacheKiB } from './sqliteCachePolicy'
import { createRequire } from 'node:module'
import { dirname } from 'node:path'
import type { Database as BetterSqliteDatabase } from 'better-sqlite3'
import { getDataPath } from '../config/paths'
import { readWorksheetMetadata } from './metadata'
import {
  getSqlType,
  getWorksheetLocalColumns,
  quoteIdentifier,
  readRetainedSchemaSql
} from './schema'
import {
  activePersonnelStatus,
  getIdentityColumnName,
  getPersonnelStatusColumnName,
  isPersonnelStatusSourceWorksheet,
  isPersonnelStatusTargetWorksheet,
  normalizeIdentityValue,
  otherPersonnelStatus,
  retiredPersonnelStatus,
  resolvePersonnelStatus
} from '../services/personnelStatus'
import { ensurePackagedLookupSeeds } from '../services/lookupSeeds'
import { ensureArchiveSchema } from './archiveSchema'
import { ensureHistorySalarySchema } from './historySalarySchema'
import { ensurePayrollAnnualReportSchema } from './payrollAnnualReportSchema'
import { ensureTemporaryPayrollSchema } from './temporaryPayrollSchema'
import { clearStatementCache, prepareCached } from './statementCache'

const require = createRequire(import.meta.url)
const BetterSqlite = require('better-sqlite3') as new (path: string) => BetterSqliteDatabase

export type DatabaseConnection = BetterSqliteDatabase

let db: DatabaseConnection | undefined
let databasePath = ''

let dbInitPromise: Promise<DatabaseConnection> | undefined

export function getDatabase(): Promise<DatabaseConnection> {
  if (dbInitPromise) return dbInitPromise
  if (db) return Promise.resolve(db)
  // 在途初始化记忆化：并发调用共享同一次初始化，避免在 db 赋值前多次进入导致的重复初始化竞态
  // （以前靠"启动时先 await 一次"规避；改成后台初始化后这个保护是必需的）。
  dbInitPromise = initDatabase().then(
    (database) => {
      db = database
      dbInitPromise = undefined
      return database
    },
    (error) => {
      dbInitPromise = undefined
      throw error
    }
  )
  return dbInitPromise
}

export function readSqliteSettings(database: DatabaseConnection) {
  const names = ['journal_mode', 'synchronous', 'busy_timeout', 'cache_size', 'mmap_size', 'foreign_keys', 'temp_store']
  return Object.fromEntries(names.map(name => [name, database.pragma(name, { simple: true })]))
}

async function initDatabase(): Promise<DatabaseConnection> {
  databasePath = getDataPath('salary-system.sqlite')
  await mkdir(dirname(databasePath), { recursive: true })

  assertDevelopmentDatabaseFile(databasePath)
  const database = await openDatabase(databasePath)
  try {
    validateDevelopmentDatabase(database)
    const databaseBytes = await stat(databasePath).then(info => info.size, () => 0)
    const cacheKiB = selectSqliteCacheKiB(databaseBytes, totalmem())
    await exec(database, `
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA busy_timeout = 5000;
    PRAGMA cache_size = -${cacheKiB};
    PRAGMA mmap_size = 0;
    PRAGMA foreign_keys = ON;
    PRAGMA temp_store = MEMORY;
  `)
    const settings = readSqliteSettings(database)
    const expected = { journal_mode: 'wal', synchronous: 1, busy_timeout: 5000, cache_size: -cacheKiB,
      mmap_size: 0, foreign_keys: 1, temp_store: 2 }
    for (const [key, value] of Object.entries(expected)) {
      if (settings[key] !== value) console.warn('[db] SQLite 参数与预期不同', key, settings[key], value)
    }
    await exec(database, readRetainedSchemaSql())
    await ensureSystemTables(database)
    await ensureHistorySalarySchema(database)
    await ensurePayrollAnnualReportSchema(database)
    await ensureTemporaryPayrollSchema(database)
    ensureArchiveSchema(database)
    await syncWorksheetColumns(database)
    await ensurePackagedLookupSeeds(database)
    await refreshPersonnelStatusesWithoutSyncNoise(database)
    await ensurePerformanceIndexes(database)
    await ensureIdentityUniqueIndexes(database)

    // Initialization may have performed schema work via the raw connection.
    clearStatementCache(database)
    return database
  } catch (error) {
    try {
      clearStatementCache(database)
      database.close()
    } catch (closeError) {
      console.error('[db] 初始化失败后关闭连接失败', closeError)
    }
    throw error
  }
}

async function syncWorksheetColumns(database: DatabaseConnection): Promise<void> {
  const worksheets = readWorksheetMetadata()
  for (const worksheet of worksheets) {
    const tableName = quoteIdentifier(worksheet.name)
    const existingColumns = await all<{ name: string }>(
      database,
      `PRAGMA table_info(${tableName})`
    )
    const existingNames = new Set(existingColumns.map((column) => column.name))
    for (const column of getWorksheetLocalColumns(worksheet)) {
      if (!existingNames.has(column.columnName)) {
        await exec(
          database,
          `ALTER TABLE ${tableName} ADD COLUMN ${quoteIdentifier(column.columnName)} ${getSqlType(column.field)}`
        )
      }
    }
  }
}

export function getDatabasePath(): string {
  return databasePath || getDataPath('salary-system.sqlite')
}

export function getDatabaseSync(): DatabaseConnection {
  if (!db) {
    throw new Error('统一数据库尚未初始化，请先调用 getDatabase()')
  }
  return db
}

export function closeDatabase(): Promise<void> {
  closeDatabaseSync()
  return Promise.resolve()
}

export function closeDatabaseSync(): void {
  // 初始化尚未完成时不能替换数据库文件，也不能把半成品连接交给调用方。
  if (dbInitPromise) throw new Error('数据库正在初始化，请稍后重试')
  const current = db
  if (!current) return
  clearStatementCache(current)
  current.close()
  db = undefined
  dbInitPromise = undefined
}

export function guardSyncTransactionOnConnection<T extends { transaction?: (...args: any[]) => any }>(database: T): T {
  if (typeof database.transaction !== 'function') return database
  const rawTransaction = database.transaction.bind(database)
  const wrapCallable = (wrappedFn: (...txArgs: unknown[]) => unknown) => {
    const guarded = (...txArgs: unknown[]) => {
      if (activeWriteTxFinish !== null && activeWriteDatabase === (database as unknown as DatabaseConnection)) {
        throw new Error('数据库当前存在未提交的异步写事务，请稍后重试')
      }
      return wrappedFn(...txArgs)
    }
    for (const mode of ['deferred', 'immediate', 'exclusive'] as const) {
      if (typeof (wrappedFn as any)[mode] === 'function') {
        ;(guarded as any)[mode] = (...txArgs: unknown[]) => {
          if (activeWriteTxFinish !== null && activeWriteDatabase === (database as unknown as DatabaseConnection)) {
            throw new Error('数据库当前存在未提交的异步写事务，请稍后重试')
          }
          return (wrappedFn as any)[mode](...txArgs)
        }
      }
    }
    return guarded
  }
  database.transaction = ((fn: (...args: unknown[]) => unknown) => wrapCallable(rawTransaction(fn))) as T['transaction']
  return database
}

export async function waitForIdleWriteTx(): Promise<void> {
  while (activeWriteTxFinish !== null) {
    await writeTxChain
  }
}

function openDatabase(path: string): Promise<DatabaseConnection> {
  return Promise.resolve(guardSyncTransactionOnConnection(new BetterSqlite(path)))
}

export function exec(database: DatabaseConnection, sql: string): Promise<void> {
  return Promise.resolve().then(() => {
    assertConnectionUsable(database)
    // exec can run multiple statements including DDL. Do not keep cached statements across it.
    clearStatementCache(database)
    database.exec(sql)
  })
}

export async function runAtomicSchemaUpgrade(
  database: DatabaseConnection,
  upgrade: () => Promise<void>
): Promise<void> {
  await exec(database, 'BEGIN TRANSACTION')
  try {
    await upgrade()
    await exec(database, 'COMMIT')
  } catch (error) {
    await exec(database, 'ROLLBACK').catch(() => undefined)
    throw error
  }
}

export function all<T>(
  database: DatabaseConnection,
  sql: string,
  params: unknown[] = []
): Promise<T[]> {
  assertConnectionUsable(database)
  return Promise.resolve(prepareCached(database, sql).all(params) as T[])
}

export function get<T>(
  database: DatabaseConnection,
  sql: string,
  params: unknown[] = []
): Promise<T | undefined> {
  assertConnectionUsable(database)
  return Promise.resolve(prepareCached(database, sql).get(params) as T | undefined)
}

// ── 写事务全局串行 ──────────────────────────────────────────────────────
// 所有写事务都经 run('BEGIN…') 进入、run('COMMIT'|'ROLLBACK'|'END') 离开。这里把它们
// 排队，从源头避免“手动操作（审计回写/调动）”与“watcher 自动导入”在同一 SQLite 连接上
// 交错开事务——以前靠 runBeginTransactionWithRetry 重试兜底，现在正常路径不再需要重试。
// 重试仍保留作最后防线；看门狗确保万一某事务忘了收尾也只退化成旧行为而非永久死锁。
const WRITE_TX_WATCHDOG_MS = 5 * 60_000
const expiredConnections = new WeakSet<DatabaseConnection>()
function assertConnectionUsable(database: DatabaseConnection): void {
  if (expiredConnections.has(database)) throw new Error('数据库事务已超时，请重试操作')
}
let activeWriteDatabase: DatabaseConnection | undefined
let writeTxChain: Promise<void> = Promise.resolve()
let activeWriteTxFinish: (() => void) | null = null

async function acquireWriteTx(database: DatabaseConnection): Promise<void> {
  let release!: () => void
  const next = new Promise<void>((resolve) => {
    release = resolve
  })
  const prior = writeTxChain
  writeTxChain = prior.then(() => next)
  await prior
  if (expiredConnections.has(database)) { release(); throw new Error('数据库事务已超时，请重试操作') }

  let settled = false
  let watchdog: ReturnType<typeof setTimeout>
  const finish = (): void => {
    if (settled) return
    settled = true
    clearTimeout(watchdog)
    if (activeWriteTxFinish === finish) activeWriteTxFinish = null
    release()
  }
  watchdog = setTimeout(() => {
    // 超时操作可能稍后继续执行：回滚并废弃连接，不能让旧操作写进新事务。
    expiredConnections.add(database)
    try { if (database.inTransaction) database.exec('ROLLBACK') }
    catch (error) { console.error('[db] 超时事务回滚失败', error) }
    finally {
      try { clearStatementCache(database); database.close() } catch (error) { console.error('[db] 超时连接关闭失败', error) }
      if (db === database) db = undefined
      finish()
    }
  }, WRITE_TX_WATCHDOG_MS)
  activeWriteDatabase = database
  activeWriteTxFinish = finish
}

function releaseWriteTx(database: DatabaseConnection): void {
  if (activeWriteDatabase === database) activeWriteTxFinish?.()
}

export async function run(
  database: DatabaseConnection,
  sql: string,
  params: unknown[] = []
): Promise<void> {
  if (/^\s*BEGIN\b/i.test(sql)) {
    await acquireWriteTx(database)
    try {
      await runBeginTransactionWithRetry(database, sql, params)
    } catch (error) {
      releaseWriteTx(database)
      throw error
    }
    return
  }
  const isTopLevelTxEnd =
    /^\s*(COMMIT|END)\b/i.test(sql) ||
    (/^\s*ROLLBACK\b/i.test(sql) && !/^\s*ROLLBACK\s+(?:TRANSACTION\s+)?TO\b/i.test(sql))
  if (isTopLevelTxEnd) {
    try {
      await runStatement(database, sql, params)
    } finally {
      releaseWriteTx(database)
    }
    return
  }
  return runStatement(database, sql, params)
}

function runStatement(
  database: DatabaseConnection,
  sql: string,
  params: unknown[] = []
): Promise<void> {
  return Promise.resolve().then(() => {
    assertConnectionUsable(database)
    prepareCached(database, sql).run(params)
  })
}

async function runBeginTransactionWithRetry(
  database: DatabaseConnection,
  sql: string,
  params: unknown[] = []
): Promise<void> {
  const deadline = Date.now() + 30_000
  let delayMs = 80
  for (;;) {
    try {
      await runStatement(database, sql, params)
      return
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (!/cannot start a transaction within a transaction/i.test(message) || Date.now() >= deadline) {
        throw error
      }
      await sleep(delayMs)
      delayMs = Math.min(delayMs * 2, 800)
    }
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}

export function runWithLastId(
  database: DatabaseConnection,
  sql: string,
  params: unknown[] = []
): Promise<{ lastId: number; changes: number }> {
  return Promise.resolve().then(() => {
    assertConnectionUsable(database)
    const result = prepareCached(database, sql).run(params)
    return {
      lastId: Number(result.lastInsertRowid ?? 0),
      changes: result.changes
    }
  })
}

async function ensureSystemTables(database: DatabaseConnection): Promise<void> {
  await exec(
    database,
    `
    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value TEXT,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS import_batches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      source_name TEXT,
      worksheet_id TEXT,
      worksheet_name TEXT,
      status TEXT NOT NULL DEFAULT 'pending',
      row_count INTEGER NOT NULL DEFAULT 0,
      message TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS import_batch_rows (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      batch_id INTEGER NOT NULL,
      worksheet_name TEXT NOT NULL,
      record_id INTEGER NOT NULL,
      FOREIGN KEY (batch_id) REFERENCES import_batches(id)
    );

    CREATE INDEX IF NOT EXISTS idx_import_batch_rows_batch ON import_batch_rows (batch_id);

    CREATE TABLE IF NOT EXISTS monthly_payroll_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      year INTEGER NOT NULL,
      month INTEGER NOT NULL,
      unit_full_name TEXT,
      active_count INTEGER NOT NULL DEFAULT 0,
      survivor_count INTEGER NOT NULL DEFAULT 0,
      retired_housing_count INTEGER NOT NULL DEFAULT 0,
      salary_total REAL NOT NULL DEFAULT 0,
      withholding_total REAL NOT NULL DEFAULT 0,
      tax_total REAL NOT NULL DEFAULT 0,
      actual_pay REAL NOT NULL DEFAULT 0,
      active_actual_pay REAL NOT NULL DEFAULT 0,
      survivor_actual_pay REAL NOT NULL DEFAULT 0,
      retired_housing_actual_pay REAL NOT NULL DEFAULT 0,
      retired_housing REAL NOT NULL DEFAULT 0,
      source_salary_path TEXT,
      source_social_path TEXT,
      source_tax_path TEXT,
      insurance_import_path TEXT,
      voucher_import_path TEXT,
      salary_import_path TEXT,
      payroll_backpay_path TEXT,
      report_fingerprint TEXT,
      salary_tables_fingerprint TEXT,
      tax_field TEXT,
      data_source_mode TEXT,
      archived_at TEXT,
      archive_dir TEXT,
      archive_manifest TEXT,
      report_snapshot TEXT,
      is_outdated INTEGER NOT NULL DEFAULT 0,
      outdated_at TEXT,
      outdated_reason TEXT,
      insurance_push_status TEXT NOT NULL DEFAULT 'not-pushed',
      voucher_push_status TEXT NOT NULL DEFAULT 'not-pushed',
      salary_push_status TEXT NOT NULL DEFAULT 'not-pushed',
      insurance_pushed_at TEXT,
      voucher_pushed_at TEXT,
      salary_pushed_at TEXT,
      exchange_package_id TEXT,
      exchange_package_status TEXT,
      exchange_receipt_id TEXT,
      exchange_receipt_at TEXT,
      exchange_receipt_path TEXT,
      quota_match_local_summary TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_monthly_payroll_runs_ym ON monthly_payroll_runs (year DESC, month DESC, created_at DESC);

    CREATE TABLE IF NOT EXISTS monthly_payroll_backpay_push_ledger (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      year INTEGER NOT NULL,
      month INTEGER NOT NULL,
      kind TEXT NOT NULL,
      row_key TEXT NOT NULL,
      outcome TEXT NOT NULL,
      file_name TEXT,
      message TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_monthly_payroll_backpay_push_ledger_period
      ON monthly_payroll_backpay_push_ledger (year, month, row_key);

    CREATE TABLE IF NOT EXISTS monthly_payroll_source_versions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      year INTEGER NOT NULL,
      month INTEGER NOT NULL,
      kind TEXT NOT NULL,
      file_path TEXT NOT NULL,
      archive_path TEXT,
      file_name TEXT NOT NULL,
      file_size INTEGER NOT NULL DEFAULT 0,
      sha256 TEXT NOT NULL,
      row_count INTEGER NOT NULL DEFAULT 0,
      total_amount REAL NOT NULL DEFAULT 0,
      summary_json TEXT,
      status TEXT NOT NULL DEFAULT 'current',
      replaced_at TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_monthly_payroll_source_versions_ym
      ON monthly_payroll_source_versions (year DESC, month DESC, kind, status, created_at DESC);

    CREATE TABLE IF NOT EXISTS monthly_payroll_identity_aliases (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      worksheet_name TEXT NOT NULL,
      source_name TEXT,
      source_id_card TEXT NOT NULL,
      target_name TEXT,
      target_id_card TEXT NOT NULL,
      confirmed_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (worksheet_name, source_id_card, target_id_card)
    );

    CREATE INDEX IF NOT EXISTS idx_monthly_payroll_identity_aliases_source
      ON monthly_payroll_identity_aliases (worksheet_name, source_id_card);

    CREATE INDEX IF NOT EXISTS idx_monthly_payroll_identity_aliases_target
      ON monthly_payroll_identity_aliases (worksheet_name, target_id_card);

    CREATE TABLE IF NOT EXISTS exchange_packages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      package_id TEXT NOT NULL UNIQUE,
      package_sha256 TEXT NOT NULL,
      unit_code TEXT,
      unit_name TEXT,
      year INTEGER,
      month INTEGER,
      business_type TEXT,
      status TEXT NOT NULL,
      source_path TEXT,
      local_path TEXT,
      manifest_json TEXT,
      imported_run_id INTEGER,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      error_message TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_exchange_packages_ym
      ON exchange_packages (year DESC, month DESC, status, created_at DESC);

    CREATE TABLE IF NOT EXISTS import_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      file_name TEXT NOT NULL,
      worksheet_name TEXT,
      ok INTEGER NOT NULL,
      imported_rows INTEGER NOT NULL DEFAULT 0,
      message TEXT,
      batch_id INTEGER,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS workflow_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      workflow_name TEXT NOT NULL,
      ok INTEGER NOT NULL,
      affected_rows INTEGER NOT NULL DEFAULT 0,
      messages TEXT,
      warnings TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS field_mappings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      worksheet_id TEXT NOT NULL,
      worksheet_name TEXT NOT NULL,
      field_id TEXT NOT NULL,
      field_name TEXT NOT NULL,
      local_column TEXT NOT NULL,
      UNIQUE (worksheet_id, field_id)
    );

    CREATE TABLE IF NOT EXISTS lookup_failures (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      workflow TEXT,
      worksheet TEXT,
      id_card TEXT,
      name TEXT,
      lookup_table TEXT,
      lookup_key TEXT,
      lookup_value TEXT,
      reason TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_lookup_failures_workflow ON lookup_failures (workflow);
    CREATE INDEX IF NOT EXISTS idx_lookup_failures_idcard ON lookup_failures (id_card);

    CREATE TABLE IF NOT EXISTS personnel_status_index (
      id_card TEXT PRIMARY KEY,
      name TEXT,
      status TEXT NOT NULL,
      source_tables TEXT NOT NULL,
      is_conflict INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_personnel_status_index_status ON personnel_status_index (status);
    CREATE INDEX IF NOT EXISTS idx_personnel_status_index_name ON personnel_status_index (name);

    CREATE TABLE IF NOT EXISTS pivot_configs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      primary_worksheet_id TEXT NOT NULL,
      config_json TEXT NOT NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS operation_batches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      kind TEXT NOT NULL,
      target_type TEXT,
      target_name TEXT,
      reason TEXT,
      meta_json TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS record_change_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      batch_id INTEGER NOT NULL,
      table_name TEXT NOT NULL,
      worksheet_name TEXT,
      record_id INTEGER,
      action TEXT NOT NULL,
      before_values TEXT,
      after_values TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (batch_id) REFERENCES operation_batches(id)
    );

    CREATE INDEX IF NOT EXISTS idx_record_change_logs_batch ON record_change_logs (batch_id);
    CREATE INDEX IF NOT EXISTS idx_record_change_logs_target ON record_change_logs (table_name, record_id);

    CREATE TABLE IF NOT EXISTS file_operation_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      batch_id INTEGER NOT NULL,
      action TEXT NOT NULL,
      file_path TEXT NOT NULL,
      target_path TEXT,
      file_label TEXT,
      existed INTEGER NOT NULL DEFAULT 0,
      file_size INTEGER,
      sha256 TEXT,
      error TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (batch_id) REFERENCES operation_batches(id)
    );

    CREATE INDEX IF NOT EXISTS idx_file_operation_logs_batch ON file_operation_logs (batch_id);
  `
  )

  await ensureColumns(database, 'import_batches', [
    { name: 'worksheet_id', definition: 'TEXT' },
    { name: 'worksheet_name', definition: 'TEXT' },
    { name: 'row_count', definition: 'INTEGER NOT NULL DEFAULT 0' },
    { name: 'message', definition: 'TEXT' }
  ])
  await ensureColumns(database, 'import_batch_rows', [
    { name: 'action', definition: 'TEXT NOT NULL DEFAULT \'insert\'' },
    { name: 'previous_values', definition: 'TEXT' }
  ])
  await ensureColumns(database, 'import_logs', [{ name: 'batch_id', definition: 'INTEGER' }])
  await ensureColumns(database, 'file_operation_logs', [
    { name: 'target_path', definition: 'TEXT' }
  ])
  await runAtomicSchemaUpgrade(database, async () => {
    const addedMonthlyPayrollColumns = await ensureColumns(database, 'monthly_payroll_runs', [
    { name: 'retired_housing_count', definition: 'INTEGER NOT NULL DEFAULT 0' },
    { name: 'active_actual_pay', definition: 'REAL NOT NULL DEFAULT 0' },
    { name: 'survivor_actual_pay', definition: 'REAL NOT NULL DEFAULT 0' },
    { name: 'retired_housing_actual_pay', definition: 'REAL NOT NULL DEFAULT 0' },
    { name: 'report_fingerprint', definition: 'TEXT' },
    { name: 'salary_import_path', definition: 'TEXT' },
    { name: 'tax_field', definition: 'TEXT' },
    { name: 'data_source_mode', definition: 'TEXT' },
    { name: 'archived_at', definition: 'TEXT' },
    { name: 'archive_dir', definition: 'TEXT' },
    { name: 'archive_manifest', definition: 'TEXT' },
    { name: 'report_snapshot', definition: 'TEXT' },
    { name: 'is_outdated', definition: 'INTEGER NOT NULL DEFAULT 0' },
    { name: 'outdated_at', definition: 'TEXT' },
    { name: 'outdated_reason', definition: 'TEXT' },
    { name: 'insurance_push_status', definition: 'TEXT NOT NULL DEFAULT \'not-pushed\'' },
    { name: 'voucher_push_status', definition: 'TEXT NOT NULL DEFAULT \'not-pushed\'' },
    { name: 'salary_push_status', definition: 'TEXT NOT NULL DEFAULT \'not-pushed\'' },
    { name: 'insurance_pushed_at', definition: 'TEXT' },
    { name: 'voucher_pushed_at', definition: 'TEXT' },
    { name: 'salary_pushed_at', definition: 'TEXT' },
    { name: 'salary_review_status', definition: 'TEXT NOT NULL DEFAULT \'not-reviewed\'' },
    { name: 'salary_reviewed_at', definition: 'TEXT' },
    { name: 'exchange_package_id', definition: 'TEXT' },
    { name: 'exchange_package_status', definition: 'TEXT' },
    { name: 'exchange_receipt_id', definition: 'TEXT' },
    { name: 'exchange_receipt_at', definition: 'TEXT' },
    { name: 'exchange_receipt_path', definition: 'TEXT' },
    { name: 'quota_match_local_summary', definition: 'TEXT' },
    // 生成报表时三张工资表的内容指纹。同步收到工资变更后，靠它区分「按新数据算的报表」
    // 与「旧数据算的报表」，而不是按月份一律判过期（见 salaryTablesFingerprint.ts）。
    { name: 'salary_tables_fingerprint', definition: 'TEXT' },
    // 退休房补变动 / 退休补发两个导入文件。*_path 列按同步列策略留在本机，另一台从快照重出。
    { name: 'retired_salary_import_path', definition: 'TEXT' },
    { name: 'retired_backpay_path', definition: 'TEXT' },
    // 逐文件推送结果（JSON 数组）。参与同步：补发是累加导入，两台都要看得到哪些已经上传过。
    { name: 'push_file_results', definition: 'TEXT' }
    ])
    if (addedMonthlyPayrollColumns.includes('voucher_push_status')) {
      await exec(
        database,
        `UPDATE monthly_payroll_runs
            SET voucher_push_status = insurance_push_status,
                voucher_pushed_at = insurance_pushed_at
          WHERE voucher_import_path IS NOT NULL
            AND voucher_push_status = 'not-pushed'
            AND insurance_push_status <> 'not-pushed'`
      )
    }
  })
  await ensureColumns(database, 'monthly_payroll_source_versions', [
    { name: 'archive_path', definition: 'TEXT' }
  ])
  await ensureColumns(database, 'personnel_status_index', [
    { name: 'name', definition: 'TEXT' },
    { name: 'status', definition: 'TEXT NOT NULL DEFAULT \'\'' },
    { name: 'source_tables', definition: 'TEXT NOT NULL DEFAULT \'\'' },
    { name: 'is_conflict', definition: 'INTEGER NOT NULL DEFAULT 0' },
    { name: 'updated_at', definition: 'TEXT' }
  ])
}

async function ensureColumns(
  database: DatabaseConnection,
  tableName: string,
  expected: Array<{ name: string; definition: string }>
): Promise<string[]> {
  const existing = await all<{ name: string }>(database, `PRAGMA table_info(${tableName})`)
  const existingNames = new Set(existing.map((column) => column.name))
  const added: string[] = []
  for (const column of expected) {
    if (!existingNames.has(column.name)) {
      await exec(database, `ALTER TABLE ${tableName} ADD COLUMN ${column.name} ${column.definition}`)
      added.push(column.name)
    }
  }
  return added
}

async function ensurePerformanceIndexes(database: DatabaseConnection): Promise<void> {
  // 给证件号码等 JOIN 关联列创建索引，显著提升透视查询和工作流的关联速度
  const idCardIndexes: Array<{ table: string; column: string }> = [
    { table: '在职工资', column: '证件号码' },
    { table: '退休工资', column: '证件号码' },
    { table: '其他工资', column: '证件号码' },
    { table: '绩效工资', column: '证件号码*' },
    { table: '乡镇补贴', column: '证件号码*' },
    { table: '新房补', column: '证件号码' }
  ]

  for (const { table, column } of idCardIndexes) {
    const existing = await all<{ name: string }>(
      database,
      `PRAGMA table_info(${quoteIdentifier(table)})`
    )
    const hasColumn = existing.some((col) => col.name === column)
    if (!hasColumn) continue

    const indexName = `idx_${table}_${column}`.replace(/[^a-zA-Z0-9\u4e00-\u9fff_]/g, '_')
    await exec(
      database,
      `CREATE INDEX IF NOT EXISTS ${quoteIdentifier(indexName)} ON ${quoteIdentifier(table)} (${quoteIdentifier(column)})`
    )
  }


  const worksheets = readWorksheetMetadata().filter(isPersonnelStatusTargetWorksheet)
  for (const worksheet of worksheets) {
    const statusColumn = getPersonnelStatusColumnName(worksheet)
    if (!statusColumn) continue
    const existing = await all<{ name: string }>(
      database,
      `PRAGMA table_info(${quoteIdentifier(worksheet.name)})`
    )
    if (!existing.some((col) => col.name === statusColumn)) continue

    const indexName = `idx_${worksheet.name}_${statusColumn}`.replace(/[^a-zA-Z0-9\u4e00-\u9fff_]/g, '_')
    await exec(
      database,
      `CREATE INDEX IF NOT EXISTS ${quoteIdentifier(indexName)} ON ${quoteIdentifier(worksheet.name)} (${quoteIdentifier(statusColumn)})`
    )
  }
}

const identityUniqueFieldNames = new Set(['\u8eab\u4efd\u8bc1\u53f7\u7801', '\u8eab\u4efd\u8bc1\u53f7', '\u8bc1\u4ef6\u53f7\u7801*', '\u8bc1\u4ef6\u53f7\u7801'])

const identityNonUniqueWorksheetIds = new Set<string>()

const identityCompositeFieldNames = new Map<string, string[]>([
  ['在职工资', ['\u5de5\u8d44\u6279\u6b21\u7f16\u7801']],
  ['退休工资', ['\u5de5\u8d44\u6279\u6b21\u7f16\u7801']],
  ['其他工资', ['\u5de5\u8d44\u6279\u6b21\u7f16\u7801']]
])

export type IdentityDuplicateIssue = {
  worksheetName: string
  identityFieldName: string
  idCard: string
  count: number
}

async function ensureIdentityUniqueIndexes(database: DatabaseConnection): Promise<void> {
  const worksheets = readWorksheetMetadata()
  for (const worksheet of worksheets) {
    if (identityNonUniqueWorksheetIds.has(worksheet.worksheetId)) continue
    const columns = getWorksheetLocalColumns(worksheet)
    const idColumn = columns.find((column) =>
      identityUniqueFieldNames.has(column.field.name)
    )
    if (!idColumn) continue

    const existingCols = await all<{ name: string }>(
      database,
      `PRAGMA table_info(${quoteIdentifier(worksheet.name)})`
    )
    if (!existingCols.some((col) => col.name === idColumn.columnName)) continue

    const extraFieldNames = identityCompositeFieldNames.get(worksheet.name) ?? []
    const extraColumns = extraFieldNames
      .map((fieldName) => columns.find((column) => column.field.name === fieldName))
      .filter((column): column is NonNullable<typeof column> => Boolean(column))
      .filter((column) => existingCols.some((col) => col.name === column.columnName))

    // \u590d\u5408\u552f\u4e00\u7d22\u5f15\u542f\u7528\u524d\uff0c\u5148\u5220\u9664\u53ef\u80fd\u5b58\u5728\u7684\u65e7\u5355\u5217\u552f\u4e00\u7d22\u5f15\u3002
    if (extraColumns.length > 0) {
      const previousSingleColumnIndexName = `uniq_${worksheet.name}_${idColumn.columnName}`.replace(
        /[^a-zA-Z0-9\u4e00-\u9fff_]/g,
        '_'
      )
      await exec(database, `DROP INDEX IF EXISTS ${quoteIdentifier(previousSingleColumnIndexName)}`)
    }

    const allColumns = [idColumn, ...extraColumns]
    const indexSuffix = allColumns.map((column) => column.columnName).join('_')
    const indexName = `uniq_${worksheet.name}_${indexSuffix}`.replace(
      /[^a-zA-Z0-9\u4e00-\u9fff_]/g,
      '_'
    )
    const quotedColumn = quoteIdentifier(idColumn.columnName)
    const indexColumnsClause = allColumns
      .map((column) => quoteIdentifier(column.columnName))
      .join(', ')
    try {
      await exec(
        database,
        `CREATE UNIQUE INDEX IF NOT EXISTS ${quoteIdentifier(indexName)}
         ON ${quoteIdentifier(worksheet.name)} (${indexColumnsClause})
         WHERE ${quotedColumn} IS NOT NULL AND ${quotedColumn} != ''`
      )
    } catch (error) {
      const duplicates = await all<{ id_card: string; cnt: number }>(
        database,
        `SELECT ${quotedColumn} AS id_card, COUNT(*) AS cnt
         FROM ${quoteIdentifier(worksheet.name)}
         WHERE ${quotedColumn} IS NOT NULL AND ${quotedColumn} != ''
         GROUP BY ${indexColumnsClause}
         HAVING cnt > 1
         LIMIT 3`
      )
      const sample = duplicates.map((row) => `${row.id_card}(${row.cnt})`).join('\u3001')
      console.warn(
        `\u65e0\u6cd5\u5728 ${worksheet.name}.${idColumn.columnName} \u521b\u5efa\u8eab\u4efd\u8bc1\u552f\u4e00\u7d22\u5f15\uff0c\u5b58\u5728\u91cd\u590d\u503c\uff08\u793a\u4f8b\uff1a${sample}\uff09\uff0c\u8bf7\u5148\u5728\u8868\u4e2d\u6e05\u7406\uff1a${error instanceof Error ? error.message : String(error)}`
      )
    }
  }
}

export async function listIdentityDuplicateIssues(): Promise<IdentityDuplicateIssue[]> {
  const database = await getDatabase()
  const issues: IdentityDuplicateIssue[] = []
  const worksheets = readWorksheetMetadata()
  for (const worksheet of worksheets) {
    if (identityNonUniqueWorksheetIds.has(worksheet.worksheetId)) continue
    const columns = getWorksheetLocalColumns(worksheet)
    const idColumn = columns.find((column) => identityUniqueFieldNames.has(column.field.name))
    if (!idColumn) continue

    const existingCols = await all<{ name: string }>(
      database,
      `PRAGMA table_info(${quoteIdentifier(worksheet.name)})`
    )
    if (!existingCols.some((col) => col.name === idColumn.columnName)) continue

    const extraFieldNames = identityCompositeFieldNames.get(worksheet.name) ?? []
    const extraColumns = extraFieldNames
      .map((fieldName) => columns.find((column) => column.field.name === fieldName))
      .filter((column): column is NonNullable<typeof column> => Boolean(column))
      .filter((column) => existingCols.some((col) => col.name === column.columnName))
    const allColumns = [idColumn, ...extraColumns]
    const groupColumns = allColumns.map((column) => quoteIdentifier(column.columnName)).join(', ')
    const rows = await all<{ id_card: string; cnt: number }>(
      database,
      `SELECT ${quoteIdentifier(idColumn.columnName)} AS id_card, COUNT(*) AS cnt
       FROM ${quoteIdentifier(worksheet.name)}
       WHERE ${quoteIdentifier(idColumn.columnName)} IS NOT NULL
         AND ${quoteIdentifier(idColumn.columnName)} != ''
       GROUP BY ${groupColumns}
       HAVING cnt > 1
       LIMIT 20`
    )
    for (const row of rows) {
      issues.push({
        worksheetName: worksheet.name,
        identityFieldName: idColumn.field.name,
        idCard: row.id_card,
        count: row.cnt
      })
    }
  }
  return issues
}

export async function loadPersonnelStatusIdentitySets(
  database: DatabaseConnection
): Promise<{ activeIds: Set<string>; retiredIds: Set<string>; otherIds: Set<string> }> {
  await refreshPersonnelStatusIndex(database)
  const rows = await all<{ id_card: string; status: string }>(
    database,
    `SELECT id_card, status FROM personnel_status_index`
  )

  return {
    activeIds: new Set(
      rows
        .filter((row) => row.status === activePersonnelStatus)
        .map((row) => normalizeIdentityValue(row.id_card))
        .filter(Boolean)
    ),
    retiredIds: new Set(
      rows
        .filter((row) => row.status === retiredPersonnelStatus)
        .map((row) => normalizeIdentityValue(row.id_card))
        .filter(Boolean)
    ),
    otherIds: new Set(
      rows
        .filter((row) => row.status === otherPersonnelStatus)
        .map((row) => normalizeIdentityValue(row.id_card))
        .filter(Boolean)
    )
  }
}

type PersonnelStatusSourceRow = {
  idCard: string
  name: string
}

async function refreshPersonnelStatusIndex(database: DatabaseConnection): Promise<void> {
  const worksheets = readWorksheetMetadata()
  const activeWorksheet = worksheets.find((item) => item.name === '在职工资')
  const retiredWorksheet = worksheets.find((item) => item.name === '退休工资')
  const otherWorksheet = worksheets.find((item) => item.name === '其他工资')
  const activeRows = activeWorksheet ? await loadIdentityRows(database, activeWorksheet) : []
  const retiredRows = retiredWorksheet ? await loadIdentityRows(database, retiredWorksheet) : []
  const otherRows = otherWorksheet ? await loadIdentityRows(database, otherWorksheet) : []
  const entries = new Map<
    string,
    { name: string; inActive: boolean; inRetired: boolean; inOther: boolean; sourceTables: Set<string> }
  >()

  const append = (
    row: PersonnelStatusSourceRow,
    sourceTable: string,
    flag: 'inActive' | 'inRetired' | 'inOther'
  ): void => {
    const idCard = normalizeIdentityValue(row.idCard)
    if (!idCard) return
    const current =
      entries.get(idCard) ?? {
        name: '',
        inActive: false,
        inRetired: false,
        inOther: false,
        sourceTables: new Set<string>()
      }
    if (!current.name && row.name) current.name = row.name
    current[flag] = true
    current.sourceTables.add(sourceTable)
    entries.set(idCard, current)
  }

  for (const row of activeRows) append(row, '在职工资', 'inActive')
  for (const row of retiredRows) append(row, '退休工资', 'inRetired')
  for (const row of otherRows) append(row, '其他工资', 'inOther')

  const now = new Date().toISOString()
  // 全删全插必须在一个事务里：①崩溃/断电不会留下空索引窗口；②逐行 INSERT 提速一个数量级。
  await run(database, 'BEGIN TRANSACTION')
  try {
    await run(database, `DELETE FROM personnel_status_index`)
    for (const [idCard, entry] of entries) {
      const status = entry.inActive
        ? activePersonnelStatus
        : entry.inRetired
          ? retiredPersonnelStatus
          : otherPersonnelStatus
      await run(
        database,
        `INSERT INTO personnel_status_index (id_card, name, status, source_tables, is_conflict, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [
          idCard,
          entry.name,
          status,
          Array.from(entry.sourceTables).join(','),
          entry.inActive && entry.inRetired ? 1 : 0,
          now
        ]
      )
    }
    await run(database, 'COMMIT')
  } catch (error) {
    await run(database, 'ROLLBACK').catch(() => undefined)
    throw error
  }
}

async function loadIdentityRows(
  database: DatabaseConnection,
  worksheet: ReturnType<typeof readWorksheetMetadata>[number]
): Promise<PersonnelStatusSourceRow[]> {
  const identityColumn = getIdentityColumnName(worksheet)
  if (!identityColumn) return []
  const nameColumn = getNameColumnName(worksheet)

  const existing = await all<{ name: string }>(
    database,
    `PRAGMA table_info(${quoteIdentifier(worksheet.name)})`
  )
  const existingNames = new Set(existing.map((column) => column.name))
  if (!existingNames.has(identityColumn)) return []

  const nameExpr = nameColumn && existingNames.has(nameColumn) ? quoteIdentifier(nameColumn) : `''`
  const rows = await all<{ id_value: unknown; name_value: unknown }>(
    database,
    `SELECT ${quoteIdentifier(identityColumn)} AS id_value, ${nameExpr} AS name_value FROM ${quoteIdentifier(worksheet.name)}`
  )
  return rows
    .map((row) => ({
      idCard: normalizeIdentityValue(row.id_value),
      name: String(row.name_value ?? '').trim()
    }))
    .filter((row) => Boolean(row.idCard))
}

function getNameColumnName(worksheet: ReturnType<typeof readWorksheetMetadata>[number]): string | undefined {
  const columns = getWorksheetLocalColumns(worksheet)
  return columns.find((column) => column.field.name === '姓名' || column.field.name.includes('姓名'))?.columnName
}

export async function refreshAllPersonnelStatuses(database: DatabaseConnection): Promise<void> {
  const worksheets = readWorksheetMetadata()
  const { activeIds, retiredIds, otherIds } = await loadPersonnelStatusIdentitySets(database)

  for (const worksheet of worksheets) {
    if (!isPersonnelStatusTargetWorksheet(worksheet)) continue
    await refreshWorksheetPersonnelStatus(database, worksheet, activeIds, retiredIds, otherIds)
  }
}

export async function refreshWorksheetPersonnelStatus(
  database: DatabaseConnection,
  worksheet: ReturnType<typeof readWorksheetMetadata>[number],
  activeIds: Set<string>,
  retiredIds: Set<string>,
  otherIds: Set<string>
): Promise<void> {
  if (isPersonnelStatusSourceWorksheet(worksheet.name)) return
  const identityColumn = getIdentityColumnName(worksheet)
  const statusColumn = getPersonnelStatusColumnName(worksheet)
  if (!identityColumn || !statusColumn) return

  const existing = await all<{ name: string }>(
    database,
    `PRAGMA table_info(${quoteIdentifier(worksheet.name)})`
  )
  const existingNames = new Set(existing.map((column) => column.name))
  if (!existingNames.has(identityColumn) || !existingNames.has(statusColumn)) return

  const rows = await all<{
    id: number
    id_value: unknown
    current_status: string | null
  }>(
    database,
    `SELECT "id",
            ${quoteIdentifier(identityColumn)} AS id_value,
            ${quoteIdentifier(statusColumn)} AS current_status
     FROM ${quoteIdentifier(worksheet.name)}`
  )
  // 整表刷新的逐行 UPDATE 放进一个事务：大表上从 N 次自动提交（N 次 fsync）降到 1 次，
  // 且崩溃/断电时不会留下半刷新的状态列。
  await run(database, 'BEGIN TRANSACTION')
  try {
    for (const row of rows) {
      const status = resolvePersonnelStatus(row.id_value, activeIds, retiredIds, otherIds)
      if ((row.current_status ?? '') === status) continue
      const assignments: string[] = [`${quoteIdentifier(statusColumn)} = ?`]
      const params: unknown[] = [status]
      params.push(new Date().toISOString(), row.id)
      await run(
        database,
        `UPDATE ${quoteIdentifier(worksheet.name)} SET ${assignments.join(', ')}, "md_updated_at" = ? WHERE "id" = ?`,
        params
      )
    }
    await run(database, 'COMMIT')
  } catch (error) {
    await run(database, 'ROLLBACK').catch(() => undefined)
    throw error
  }
}

export async function refreshPersonnelStatusesWithoutSyncNoise(database: DatabaseConnection): Promise<void> {
  const hasPersonnelIndex = await get<{ name: string }>(
    database,
    `SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'personnel_status_index'`
  )
  if (!hasPersonnelIndex) return
  const hasSyncFlags = await get<{ name: string }>(
    database,
    `SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'sync_runtime_flags'`
  )
  if (!hasSyncFlags) {
    await refreshAllPersonnelStatuses(database)
    return
  }
  const previous = await get<{ value: string }>(
    database,
    `SELECT value FROM sync_runtime_flags WHERE key = 'suppress_capture'`
  )
  await run(
    database,
    `INSERT INTO sync_runtime_flags (key, value) VALUES ('suppress_capture', '1')
     ON CONFLICT(key) DO UPDATE SET value = '1'`
  )
  try {
    await refreshAllPersonnelStatuses(database)
  } finally {
    if (previous?.value !== undefined) {
      await run(
        database,
        `INSERT INTO sync_runtime_flags (key, value) VALUES ('suppress_capture', ?)
         ON CONFLICT(key) DO UPDATE SET value = ?`,
        [previous.value, previous.value]
      ).catch(() => undefined)
    } else {
      await run(
        database,
        `DELETE FROM sync_runtime_flags WHERE key = 'suppress_capture'`
      ).catch(() => undefined)
    }
  }
}
