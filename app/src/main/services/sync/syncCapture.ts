import { isIsolatedDevelopment } from '../../config/developmentIsolation'
import { createHash } from 'node:crypto'
import { all, exec, run, type DatabaseConnection } from '../../db/connection'
import { quoteIdentifier } from '../../db/schema'
import {
  SYNC_EXACT_KEYS,
  SYNC_PREFIXES
} from '../../../shared/sync/appSettingsPolicy'
import {
  listSyncableTableRegistrations,
  type SyncableTableRegistration
} from './syncRegistryStore'
import {
  isSynchronizedBusinessColumn,
  type SyncColumnDescriptor
} from '../../../shared/sync/columnPolicy'

export type SyncTableColumn = SyncColumnDescriptor
export { isSynchronizedBusinessColumn } from '../../../shared/sync/columnPolicy'

export type SyncForeignKey = {
  table: string
  from: string
  to: string
}

function sqlText(value: string): string {
  return `'${value.replace(/'/g, "''")}'`
}

function settingKeyPredicate(prefix: 'NEW' | 'OLD' | ''): string {
  const column = prefix ? `${prefix}.${quoteIdentifier('key')}` : quoteIdentifier('key')
  const exact = Array.from(SYNC_EXACT_KEYS).map(sqlText).join(', ')
  const clauses = [`${column} IN (${exact || "''"})`]
  for (const item of SYNC_PREFIXES) clauses.push(`${column} LIKE ${sqlText(`${item}%`)}`)
  return `(${clauses.join(' OR ')})`
}

function triggerName(table: string, operation: 'insert' | 'update' | 'delete'): string {
  const hash = createHash('sha1').update(table).digest('hex').slice(0, 12)
  return `sync_capture_${operation[0]}_${hash}`
}

export async function listSyncTableColumns(
  database: DatabaseConnection,
  table: string
): Promise<SyncTableColumn[]> {
  return all<SyncTableColumn>(
    database,
    `PRAGMA table_info(${quoteIdentifier(table)})`
  )
}

export async function listSyncForeignKeys(
  database: DatabaseConnection,
  table: string
): Promise<SyncForeignKey[]> {
  return all<SyncForeignKey>(
    database,
    `PRAGMA foreign_key_list(${quoteIdentifier(table)})`
  )
}

export async function listSynchronizedBusinessColumns(
  database: DatabaseConnection,
  registration: SyncableTableRegistration
): Promise<SyncTableColumn[]> {
  return (await listSyncTableColumns(database, registration.tableName))
    .filter((column) => isSynchronizedBusinessColumn(column, registration))
}

export async function setSyncCaptureSuppressed(
  database: DatabaseConnection,
  suppressed: boolean
): Promise<void> {
  if (suppressed || isIsolatedDevelopment()) {
    await run(
      database,
      `INSERT INTO sync_runtime_flags (key, value) VALUES ('suppress_capture', '1')
       ON CONFLICT(key) DO UPDATE SET value = '1'`
    )
  } else {
    await run(database, `DELETE FROM sync_runtime_flags WHERE key = 'suppress_capture'`)
  }
}

function captureEnabledPredicate(extra = ''): string {
  const enabled =
    `COALESCE((SELECT value FROM sync_runtime_flags WHERE key = 'suppress_capture'), '0') <> '1'`
  return extra ? `${enabled} AND ${extra}` : enabled
}

async function backfillTableSyncUids(
  database: DatabaseConnection,
  registration: SyncableTableRegistration
): Promise<void> {
  const table = quoteIdentifier(registration.tableName)
  const rowFilter = registration.keyWhitelistSplit ? ` AND ${settingKeyPredicate('')}` : ''
  await run(
    database,
    `UPDATE ${table}
     SET sync_uid = lower(hex(randomblob(16)))
     WHERE (sync_uid IS NULL OR trim(sync_uid) = '')${rowFilter}`
  )
  await run(
    database,
    `INSERT INTO sync_record_revisions
       (table_name, sync_uid, revision, content_hash, deleted, updated_at)
     SELECT ?, sync_uid, 1, '', 0, ?
     FROM ${table}
     WHERE sync_uid IS NOT NULL AND trim(sync_uid) <> ''${rowFilter}
     ON CONFLICT(table_name, sync_uid) DO NOTHING`,
    [registration.tableName, new Date().toISOString()]
  )
}

export async function backfillSyncUidsAndRevisions(
  database: DatabaseConnection
): Promise<void> {
  const tables = await listSyncableTableRegistrations(database)
  await run(database, 'BEGIN TRANSACTION')
  try {
    await setSyncCaptureSuppressed(database, true)
    for (const table of tables) await backfillTableSyncUids(database, table)
    await setSyncCaptureSuppressed(database, false)
    await run(database, 'COMMIT')
  } catch (error) {
    await run(database, 'ROLLBACK').catch(() => undefined)
    await setSyncCaptureSuppressed(database, false).catch(() => undefined)
    throw error
  }
}

async function recreateCaptureTriggersForTable(
  database: DatabaseConnection,
  registration: SyncableTableRegistration
): Promise<void> {
  const tableName = registration.tableName
  const table = quoteIdentifier(tableName)
  const columns = await listSynchronizedBusinessColumns(database, registration)
  const insertName = quoteIdentifier(triggerName(tableName, 'insert'))
  const updateName = quoteIdentifier(triggerName(tableName, 'update'))
  const deleteName = quoteIdentifier(triggerName(tableName, 'delete'))
  await exec(
    database,
    `DROP TRIGGER IF EXISTS ${insertName};
     DROP TRIGGER IF EXISTS ${updateName};
     DROP TRIGGER IF EXISTS ${deleteName};`
  )

  const insertFilter = registration.keyWhitelistSplit ? settingKeyPredicate('NEW') : '1 = 1'
  const updateFilter = registration.keyWhitelistSplit
    ? `(${settingKeyPredicate('NEW')} OR ${settingKeyPredicate('OLD')})`
    : '1 = 1'
  const deleteFilter = registration.keyWhitelistSplit ? settingKeyPredicate('OLD') : '1 = 1'
  const changed = columns.length
    ? `(${columns.map((column) =>
        `OLD.${quoteIdentifier(column.name)} IS NOT NEW.${quoteIdentifier(column.name)}`
      ).join(' OR ')})`
    : '0 = 1'
  const changedAt = `strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`

  const currentUid = `(SELECT sync_uid FROM ${table} WHERE rowid = NEW.rowid)`

  await exec(
    database,
    `CREATE TRIGGER ${insertName}
     AFTER INSERT ON ${table}
     WHEN ${captureEnabledPredicate(insertFilter)}
     BEGIN
       INSERT INTO sync_runtime_flags (key, value) VALUES ('suppress_capture', '1')
       ON CONFLICT(key) DO UPDATE SET value = '1';
       UPDATE ${table}
       SET sync_uid = COALESCE(NULLIF(NEW.sync_uid, ''), lower(hex(randomblob(16))))
       WHERE rowid = NEW.rowid;
       DELETE FROM sync_runtime_flags WHERE key = 'suppress_capture';
       UPDATE sync_nodes
       SET last_sequence = last_sequence + 1, updated_at = ${changedAt}
       WHERE role = 'self';
       INSERT INTO sync_change_log
         (node_id, sequence, table_name, sync_uid, operation, base_revision, new_revision,
          content_hash, changed_at, payload_json, voided)
       SELECT node_id, last_sequence, ${sqlText(tableName)}, ${currentUid}, 'insert',
              COALESCE((SELECT revision FROM sync_record_revisions WHERE table_name = ${sqlText(tableName)} AND sync_uid = ${currentUid}), 0),
              COALESCE((SELECT revision FROM sync_record_revisions WHERE table_name = ${sqlText(tableName)} AND sync_uid = ${currentUid}), 0) + 1,
              '', ${changedAt}, NULL, 0
       FROM sync_nodes WHERE role = 'self';
       INSERT INTO sync_record_revisions
         (table_name, sync_uid, revision, content_hash, deleted, updated_at)
       VALUES (${sqlText(tableName)}, ${currentUid},
         COALESCE((SELECT revision FROM sync_record_revisions WHERE table_name = ${sqlText(tableName)} AND sync_uid = ${currentUid}), 0) + 1,
         '', 0, ${changedAt})
       ON CONFLICT(table_name, sync_uid) DO UPDATE SET
         revision = excluded.revision, deleted = 0, updated_at = excluded.updated_at;
     END;

     CREATE TRIGGER ${updateName}
     AFTER UPDATE ON ${table}
     WHEN ${captureEnabledPredicate(`${updateFilter} AND NEW.sync_uid IS NOT NULL AND ${changed}`)}
     BEGIN
       UPDATE sync_nodes
       SET last_sequence = last_sequence + 1, updated_at = ${changedAt}
       WHERE role = 'self';
       INSERT INTO sync_change_log
         (node_id, sequence, table_name, sync_uid, operation, base_revision, new_revision,
          content_hash, changed_at, payload_json, voided)
       SELECT node_id, last_sequence, ${sqlText(tableName)}, NEW.sync_uid, 'update',
              COALESCE((SELECT revision FROM sync_record_revisions
                        WHERE table_name = ${sqlText(tableName)} AND sync_uid = NEW.sync_uid), 1),
              COALESCE((SELECT revision FROM sync_record_revisions
                        WHERE table_name = ${sqlText(tableName)} AND sync_uid = NEW.sync_uid), 1) + 1,
              '', ${changedAt}, NULL, 0
       FROM sync_nodes WHERE role = 'self';
       INSERT INTO sync_record_revisions
         (table_name, sync_uid, revision, content_hash, deleted, updated_at)
       VALUES (
         ${sqlText(tableName)},
         NEW.sync_uid,
         COALESCE((SELECT revision FROM sync_record_revisions
                   WHERE table_name = ${sqlText(tableName)} AND sync_uid = NEW.sync_uid), 1) + 1,
         '',
         0,
         ${changedAt}
       )
       ON CONFLICT(table_name, sync_uid) DO UPDATE SET
         revision = excluded.revision, deleted = 0, updated_at = excluded.updated_at;
     END;

     CREATE TRIGGER ${deleteName}
     AFTER DELETE ON ${table}
     WHEN ${captureEnabledPredicate(`${deleteFilter} AND OLD.sync_uid IS NOT NULL`)}
     BEGIN
       UPDATE sync_nodes
       SET last_sequence = last_sequence + 1, updated_at = ${changedAt}
       WHERE role = 'self';
       INSERT INTO sync_change_log
         (node_id, sequence, table_name, sync_uid, operation, base_revision, new_revision,
          content_hash, changed_at, payload_json, voided)
       SELECT node_id, last_sequence, ${sqlText(tableName)}, OLD.sync_uid, 'delete',
              COALESCE((SELECT revision FROM sync_record_revisions
                        WHERE table_name = ${sqlText(tableName)} AND sync_uid = OLD.sync_uid), 1),
              COALESCE((SELECT revision FROM sync_record_revisions
                        WHERE table_name = ${sqlText(tableName)} AND sync_uid = OLD.sync_uid), 1) + 1,
              '', ${changedAt}, NULL, 0
       FROM sync_nodes WHERE role = 'self';
       INSERT INTO sync_record_revisions
         (table_name, sync_uid, revision, content_hash, deleted, updated_at)
       VALUES (
         ${sqlText(tableName)},
         OLD.sync_uid,
         COALESCE((SELECT revision FROM sync_record_revisions
                   WHERE table_name = ${sqlText(tableName)} AND sync_uid = OLD.sync_uid), 1) + 1,
         '',
         1,
         ${changedAt}
       )
       ON CONFLICT(table_name, sync_uid) DO UPDATE SET
         revision = excluded.revision, deleted = 1, updated_at = excluded.updated_at;
     END;`
  )
}

export async function ensureSyncCaptureTriggers(database: DatabaseConnection): Promise<void> {
  const registrations = await listSyncableTableRegistrations(database)
  const activeTables = new Set(registrations.map((item) => item.tableName))
  const existingTriggers = await all<{ name: string; tbl_name: string }>(
    database,
    `SELECT name, tbl_name FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'sync_capture_%'`
  )
  for (const trigger of existingTriggers) {
    if (!activeTables.has(trigger.tbl_name)) {
      await exec(database, `DROP TRIGGER IF EXISTS ${quoteIdentifier(trigger.name)};`)
    }
  }
  for (const registration of registrations) {
    await recreateCaptureTriggersForTable(database, registration)
  }
}

export async function activateUnifiedSyncCapture(database: DatabaseConnection): Promise<void> {
  await backfillSyncUidsAndRevisions(database)
  await ensureSyncCaptureTriggers(database)
}

export async function syncTableDependencyOrder(
  database: DatabaseConnection,
  registrations?: SyncableTableRegistration[]
): Promise<SyncableTableRegistration[]> {
  const effectiveRegistrations = registrations ?? (await listSyncableTableRegistrations(database))
  const byName = new Map(effectiveRegistrations.map((item) => [item.tableName, item]))
  const dependencies = new Map<string, Set<string>>()
  for (const registration of effectiveRegistrations) {
    const refs = await listSyncForeignKeys(database, registration.tableName)
    dependencies.set(
      registration.tableName,
      new Set(refs.map((ref) => ref.table).filter((table) => byName.has(table)))
    )
  }
  const output: SyncableTableRegistration[] = []
  const remaining = new Set(byName.keys())
  while (remaining.size) {
    const ready = Array.from(remaining)
      .filter((table) =>
        Array.from(dependencies.get(table) ?? []).every((dependency) => !remaining.has(dependency))
      )
      .sort((left, right) => left.localeCompare(right, 'zh-CN'))
    if (!ready.length) {
      for (const table of Array.from(remaining).sort((left, right) => left.localeCompare(right, 'zh-CN'))) {
        output.push(byName.get(table)!)
      }
      break
    }
    for (const table of ready) {
      output.push(byName.get(table)!)
      remaining.delete(table)
    }
  }
  return output
}
