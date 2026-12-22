import { cleanupExpiredSyncPackages } from './syncPackageRetention'
import { assertDevelopmentExternalAction } from '../../config/developmentIsolation'
import { app, dialog } from 'electron'
import { withExclusiveBusinessOperation } from '../businessOperationGate'
import { assertInitialSyncComplete, hasIncompleteInitialSync } from './syncBusinessGuard'
import { seedHistoryMonths, prepareHistoryMonthChanges, receiveHistoryMonth, resolveHistoryMonth, refreshHistoryConflict,
  historyBaselineStates, adoptHistoryBaselineStates, historyConflictView, type HistoryMonthSnapshot } from './historyMonthSync'
import { randomBytes, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readdir, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
  all,
  get,
  run,
  runWithLastId,
  type DatabaseConnection
} from '../../db/connection'
import { quoteIdentifier } from '../../db/schema'
import { assertExternalFileForRead } from '../../security/externalFileGuard'
import { getBackupFolder } from '../backup'
import {
  clearSyncRebuildRequiredAfterRestore,
  isSyncRebuildRequiredAfterRestore
} from '../restoreMarker'
import {
  canonicalizeForHash,
  contiguousCursor,
  detectConflict,
  formatChangeId,
  type SyncChange,
  type SyncOperation
} from '../../../shared/sync/changeLog'
import {
  SYNC_PROTOCOL_VERSION,
  SYNC_SCHEMA_VERSION,
  type SyncManifest
} from '../../../shared/sync/protocol'
import {
  type SyncBaselineChunk,
  type SyncBaselineRow,
  type SyncInitialOffer,
  type SyncInitialActionResult,
  type SyncRowPayload,
  type UnifiedSyncConflict,
  type ConflictRead,
  type ConflictListItem,
  type UnifiedSyncPayload,
  type UnifiedSyncRunResult,
  type UnifiedSyncStatus
} from '../../../shared/sync/runtime'
import { isSyncableSettingKey } from '../../../shared/sync/appSettingsPolicy'
import { SyncSalaryPeriodCollector } from './syncSalaryInvalidation'
import {
  describeUniqueCollision,
  parseUniqueConstraintError
} from '../../../shared/sync/uniqueCollision'
import {
  isUnifiedSyncPackageFileName,
  ownIncrementalPackageLastSequence,
  syncPackageFileName
} from '../../../shared/sync/packageNaming'
import {
  assembleSyncPackage,
  MAX_SYNC_PACKAGE_BYTES
} from './syncPackageFile'
import { sha256Hex } from './syncPackageCrypto'
import { ensureSyncUidColumns } from './syncSchema'
import {
  activateUnifiedSyncCapture,
  ensureSyncCaptureTriggers,
  isSynchronizedBusinessColumn,
  listSyncForeignKeys,
  listSynchronizedBusinessColumns,
  listSyncTableColumns,
  setSyncCaptureSuppressed,
  syncTableDependencyOrder
} from './syncCapture'
import {
  ensureLocalSyncNode,
  getLocalSyncIdentity,
  getPeerSyncNode,
  getUnifiedSyncMediaFolder,
  getUnifiedSyncStatus,
  readPairingKey,
  storePairingKey,
  upsertPeerSyncNode,
  writeSyncLocalState
} from './syncIdentity'
import {
  listSyncableTableRegistrations,
  type SyncableTableRegistration
} from './syncRegistryStore'
import { assembleSyncInitialPackage } from './syncInitialPackage'
import { readBoundedSyncFile, readInitialPackageInWorker, readIncrementalPackageInWorker, readBaselinePackageInWorker } from './readSyncPackageInWorker'

type StoredChangeRow = {
  node_id: string
  sequence: number
  table_name: string
  sync_uid: string
  operation: SyncOperation
  base_revision: number
  new_revision: number
  changed_at: string
  voided: number
  payload_json?: string | null
}

type RevisionRow = {
  revision: number
}

type BaselineProgressRow = {
  baseline_id: string
  next_chunk: number
  chunk_count: number
  completed_at: string | null
}

type CollapsedChange = StoredChangeRow & {
  base_revision: number
}

const BASELINE_CHUNK_ROWS = 300
let activeRun: Promise<UnifiedSyncRunResult> | undefined

/**
 * 仅设置类表允许在“双机各自独立首次新建同业务键”时走自动合并/人工冲突而不回滚整包。
 * 资金、发票、报账批次、银行账号等业务唯一约束绝不加入此白名单，继续整包回滚防重复记账。
 */
const SETTING_UNIQUE_KEY_COLUMNS: ReadonlyMap<string, readonly string[]> = new Map([
  ['app_settings', ['key']],
  ['monthly_payroll_identity_aliases', ['worksheet_name', 'source_id_card', 'target_id_card']]
])

const PERSONNEL_STATUS_RELATED_TABLES = new Set([
  '在职工资',
  '退休工资',
  '其他工资'
])

async function refreshPersonnelStatusesAfterSync(
  database: DatabaseConnection,
  touchedTables?: ReadonlySet<string>
): Promise<void> {
  if (
    touchedTables &&
    !Array.from(touchedTables).some((tableName) => PERSONNEL_STATUS_RELATED_TABLES.has(tableName))
  ) {
    return
  }
  const connectionModule = await import('../../db/connection')
  if (!('refreshPersonnelStatusesWithoutSyncNoise' in connectionModule)) return
  const refreshFn = connectionModule.refreshPersonnelStatusesWithoutSyncNoise
  if (typeof refreshFn === 'function') {
    await refreshFn(database)
  }
}

function normalizeSettingValuesForCompare(values: Record<string, unknown>): Record<string, unknown> {
  const normalized: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(values)) {
    if (key === 'updated_at' || key === 'created_at') continue
    normalized[key] = value ?? null
  }
  return normalized
}

function stripConflictMetaPayload(rawJson: string | null | undefined): {
  payload: SyncRowPayload | null
  localSyncUid?: string
  explicitDeleted?: boolean
} {
  if (!rawJson) return { payload: null }
  try {
    const parsed = JSON.parse(rawJson) as Record<string, unknown> | null
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { payload: null }
    const localSyncUid = typeof parsed.localSyncUid === 'string' && parsed.localSyncUid ? parsed.localSyncUid : undefined
    const explicitDeleted = parsed.deleted === true
    if (!('values' in parsed) || !parsed.values || typeof parsed.values !== 'object') {
      return { payload: null, localSyncUid, explicitDeleted }
    }
    const payload: SyncRowPayload = {
      values: parsed.values as Record<string, unknown>,
      ...(parsed.references && typeof parsed.references === 'object'
        ? { references: parsed.references as SyncRowPayload['references'] }
        : {})
    }
    return { payload, localSyncUid }
  } catch {
    return { payload: null }
  }
}

function encodeConflictLocalPayload(
  payload: SyncRowPayload | undefined | null,
  localSyncUid?: string | null,
  conflictSyncUid?: string
): string {
  if (!payload) return JSON.stringify({ deleted: true })
  if (localSyncUid && conflictSyncUid && localSyncUid !== conflictSyncUid) {
    return JSON.stringify({ ...payload, localSyncUid })
  }
  return JSON.stringify(payload)
}

async function findSettingKeyCollisionRow(
  database: DatabaseConnection,
  tableName: string,
  values: Record<string, unknown>,
  incomingSyncUid: string
): Promise<{ rowid: number; localSyncUid: string | null } | null> {
  const keyColumns = SETTING_UNIQUE_KEY_COLUMNS.get(tableName)
  if (!keyColumns) return null
  const params: unknown[] = []
  for (const col of keyColumns) {
    const value = values[col]
    if (value === undefined || value === null) return null
    params.push(value)
  }
  const where = keyColumns.map((col) => `${quoteIdentifier(col)} = ?`).join(' AND ')
  const found = await get<{ rowid: number; sync_uid: string | null }>(
    database,
    `SELECT rowid, sync_uid FROM ${quoteIdentifier(tableName)} WHERE ${where} LIMIT 1`,
    params
  )
  if (!found || found.sync_uid === incomingSyncUid) return null
  return { rowid: Number(found.rowid), localSyncUid: found.sync_uid ?? null }
}

async function serializeSyncRowByRowid(
  database: DatabaseConnection,
  registration: SyncableTableRegistration,
  rowid: number,
  syncTables: ReadonlySet<string>
): Promise<SyncRowPayload | undefined> {
  const row = await get<Record<string, unknown>>(
    database,
    `SELECT * FROM ${quoteIdentifier(registration.tableName)} WHERE rowid = ? LIMIT 1`,
    [rowid]
  )
  if (!row) return undefined
  if (
    registration.keyWhitelistSplit &&
    !isSyncableSettingKey(String(row.key ?? ''))
  ) {
    return undefined
  }
  const columns = await listSynchronizedBusinessColumns(database, registration)
  const values: Record<string, unknown> = {}
  for (const column of columns) values[column.name] = row[column.name]
  const references = await resolveForeignReferences(
    database,
    registration.tableName,
    row,
    syncTables
  )
  for (const column of Object.keys(references)) delete values[column]
  return {
    values,
    ...(Object.keys(references).length ? { references } : {})
  }
}

async function findConflictLocalRow(
  database: DatabaseConnection,
  registration: SyncableTableRegistration,
  conflictSyncUid: string,
  storedLocalSyncUid: string | undefined,
  incomingValues: Record<string, unknown> | undefined,
  syncTables: ReadonlySet<string>
): Promise<{ localSyncUid: string | null; rowid: number | null; payload: SyncRowPayload | undefined; revision: number }> {
  const direct = await get<{ rowid: number }>(
    database,
    `SELECT rowid FROM ${quoteIdentifier(registration.tableName)} WHERE sync_uid = ? LIMIT 1`,
    [conflictSyncUid]
  )
  if (direct) {
    const payload = await serializeSyncRow(database, registration, conflictSyncUid, syncTables)
    const rev = await get<RevisionRow>(
      database,
      `SELECT revision FROM sync_record_revisions WHERE table_name = ? AND sync_uid = ?`,
      [registration.tableName, conflictSyncUid]
    )
    return { localSyncUid: conflictSyncUid, rowid: Number(direct.rowid), payload, revision: rev?.revision ?? 0 }
  }
  if (SETTING_UNIQUE_KEY_COLUMNS.has(registration.tableName)) {
    if (storedLocalSyncUid) {
      const byStored = await get<{ rowid: number }>(
        database,
        `SELECT rowid FROM ${quoteIdentifier(registration.tableName)} WHERE sync_uid = ? LIMIT 1`,
        [storedLocalSyncUid]
      )
      if (byStored) {
        const payload = await serializeSyncRow(database, registration, storedLocalSyncUid, syncTables)
        const rev = await get<RevisionRow>(
          database,
          `SELECT revision FROM sync_record_revisions WHERE table_name = ? AND sync_uid = ?`,
          [registration.tableName, storedLocalSyncUid]
        )
        return { localSyncUid: storedLocalSyncUid, rowid: Number(byStored.rowid), payload, revision: rev?.revision ?? 0 }
      }
    }
    if (incomingValues) {
      const byKey = await findSettingKeyCollisionRow(database, registration.tableName, incomingValues, conflictSyncUid)
      if (byKey) {
        const payload = byKey.localSyncUid
          ? await serializeSyncRow(database, registration, byKey.localSyncUid, syncTables)
          : await serializeSyncRowByRowid(database, registration, byKey.rowid, syncTables)
        const rev = byKey.localSyncUid
          ? await get<RevisionRow>(
              database,
              `SELECT revision FROM sync_record_revisions WHERE table_name = ? AND sync_uid = ?`,
              [registration.tableName, byKey.localSyncUid]
            )
          : undefined
        return { localSyncUid: byKey.localSyncUid, rowid: byKey.rowid, payload, revision: rev?.revision ?? 0 }
      }
    }
  }
  const rev = await get<RevisionRow>(
    database,
    `SELECT revision FROM sync_record_revisions WHERE table_name = ? AND sync_uid = ?`,
    [registration.tableName, conflictSyncUid]
  )
  return { localSyncUid: null, rowid: null, payload: undefined, revision: rev?.revision ?? 0 }
}

export interface UnifiedSyncRuntimeOverrides {
  mediaFolder?: string
  pairingKey?: Buffer
  createBaselineBackup?: (database: DatabaseConnection) => Promise<string>
}

export interface UnifiedSyncInitialRuntimeOverrides {
  saveFilePath?: string
  openFilePath?: string
  pairingKey?: Buffer
  syncPairId?: string
  receiverNodeId?: string
  storeKey?: (key: Buffer, existingKeyRef?: string) => Promise<string>
  createBaselineBackup?: (database: DatabaseConnection) => Promise<string>
}

function now(): string {
  return new Date().toISOString()
}

async function createSyncBaselineBackup(database: DatabaseConnection): Promise<string> {
  const stamp = now().replace(/[-:T.Z]/g, '').slice(0, 14)
  const filePath = join(
    getBackupFolder(),
    `salary-system-before-unified-sync-${stamp}-${randomUUID().slice(0, 8)}.sqlite`
  )
  await database.backup(filePath)
  return filePath
}

function parseJsonObject(value: string | null | undefined): Record<string, unknown> {
  if (!value) return {}
  try {
    const parsed = JSON.parse(value)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : {}
  } catch {
    return {}
  }
}

function registrationMap(
  registrations: SyncableTableRegistration[]
): Map<string, SyncableTableRegistration> {
  return new Map(registrations.map((item) => [item.tableName, item]))
}

export function collapseOutgoingChangeRows(
  rows: StoredChangeRow[]
): { changes: CollapsedChange[]; voidedSequences: number[] } {
  const groups = new Map<string, StoredChangeRow[]>()
  for (const row of rows) {
    const key = `${row.table_name}\u0000${row.sync_uid}`
    const group = groups.get(key) ?? []
    group.push(row)
    groups.set(key, group)
  }
  const changes: CollapsedChange[] = []
  const voidedSequences: number[] = []
  for (const group of groups.values()) {
    group.sort((left, right) => left.sequence - right.sequence)
    const latest = group[group.length - 1]
    changes.push({ ...latest, base_revision: group[0].base_revision })
    for (const superseded of group.slice(0, -1)) voidedSequences.push(superseded.sequence)
  }
  changes.sort((left, right) => left.sequence - right.sequence)
  voidedSequences.sort((left, right) => left - right)
  return { changes, voidedSequences }
}

async function resolveForeignReferences(
  database: DatabaseConnection,
  tableName: string,
  row: Record<string, unknown>,
  syncTables: ReadonlySet<string>
): Promise<Record<string, { tableName: string; syncUid: string }>> {
  const references: Record<string, { tableName: string; syncUid: string }> = {}
  for (const foreignKey of await listSyncForeignKeys(database, tableName)) {
    if (!syncTables.has(foreignKey.table)) continue
    const localId = row[foreignKey.from]
    if (localId === undefined || localId === null || localId === '') continue
    const target = await get<{ sync_uid: string | null }>(
      database,
      `SELECT sync_uid FROM ${quoteIdentifier(foreignKey.table)}
       WHERE ${quoteIdentifier(foreignKey.to)} = ? LIMIT 1`,
      [localId]
    )
    if (!target?.sync_uid) {
      throw new Error(`同步表 ${tableName}.${foreignKey.from}=${String(localId)} 关联的 ${foreignKey.table} 缺少 sync_uid，已停止打包以防传递本机编号`)
    }
    references[foreignKey.from] = {
      tableName: foreignKey.table,
      syncUid: target.sync_uid
    }
  }
  return references
}

async function serializeSyncRow(
  database: DatabaseConnection,
  registration: SyncableTableRegistration,
  syncUid: string,
  syncTables: ReadonlySet<string>
): Promise<SyncRowPayload | undefined> {
  const row = await get<Record<string, unknown>>(
    database,
    `SELECT * FROM ${quoteIdentifier(registration.tableName)} WHERE sync_uid = ? LIMIT 1`,
    [syncUid]
  )
  if (!row) return undefined
  if (
    registration.keyWhitelistSplit &&
    !isSyncableSettingKey(String(row.key ?? ''))
  ) {
    return undefined
  }
  const columns = await listSynchronizedBusinessColumns(database, registration)
  const values: Record<string, unknown> = {}
  for (const column of columns) values[column.name] = row[column.name]
  const references = await resolveForeignReferences(
    database,
    registration.tableName,
    row,
    syncTables
  )
  for (const column of Object.keys(references)) delete values[column]
  return {
    values,
    ...(Object.keys(references).length ? { references } : {})
  }
}

async function resolveIncomingValues(
  database: DatabaseConnection,
  registration: SyncableTableRegistration,
  payload: SyncRowPayload
): Promise<Record<string, unknown>> {
  const columns = await listSyncTableColumns(database, registration.tableName)
  const existingColumns = new Set(columns.map((column) => column.name))
  // R-GZ-20261020-SYNC-SCHEMA：版本一致不代表本机自定义字段一致。
  // 缺列必须中止事务，不能丢掉字段后仍确认已接收；已存在的本机专属列仍按策略过滤。
  for (const column of [...Object.keys(payload.values ?? {}), ...Object.keys(payload.references ?? {})]) {
    if (!existingColumns.has(column)) {
      throw new Error(`同步数据表 ${registration.tableName} 缺少字段 ${column}；本次未写入，请核对两端字段结构并升级重启后重试`)
    }
  }
  const allowedColumns = new Set(
    columns.filter((column) => isSynchronizedBusinessColumn(column, registration)).map((column) => column.name)
  )
  const values: Record<string, unknown> = {}
  for (const [column, value] of Object.entries(payload.values ?? {})) {
    if (allowedColumns.has(column)) values[column] = value
  }
  const foreignKeys = await listSyncForeignKeys(database, registration.tableName)
  const foreignByColumn = new Map(foreignKeys.map((item) => [item.from, item]))
  for (const [column, reference] of Object.entries(payload.references ?? {})) {
    if (!allowedColumns.has(column)) continue
    const foreignKey = foreignByColumn.get(column)
    if (!foreignKey || foreignKey.table !== reference.tableName) {
      throw new Error(`${registration.tableName}.${column} 的同步关联定义不一致`)
    }
    const target = await get<Record<string, unknown>>(
      database,
      `SELECT ${quoteIdentifier(foreignKey.to)} AS local_id
       FROM ${quoteIdentifier(reference.tableName)}
       WHERE sync_uid = ? LIMIT 1`,
      [reference.syncUid]
    )
    if (!target) {
      throw new Error(
        `${registration.tableName}.${column} 找不到关联记录 ${reference.tableName}/${reference.syncUid}`
      )
    }
    values[column] = target.local_id
  }
  return values
}

async function upsertIncomingRow(
  database: DatabaseConnection,
  registration: SyncableTableRegistration,
  syncUid: string,
  payload: SyncRowPayload
): Promise<void> {
  const values = await resolveIncomingValues(database, registration, payload)
  const existing = await get<{ rowid: number }>(
    database,
    `SELECT rowid FROM ${quoteIdentifier(registration.tableName)}
     WHERE sync_uid = ? LIMIT 1`,
    [syncUid]
  )
  if (existing) {
    const entries = Object.entries(values)
    if (!entries.length) return
    await run(
      database,
      `UPDATE ${quoteIdentifier(registration.tableName)}
       SET ${entries.map(([column]) => `${quoteIdentifier(column)} = ?`).join(', ')}
       WHERE sync_uid = ?`,
      [...entries.map(([, value]) => value), syncUid]
    )
    return
  }
  const allColumns = await listSyncTableColumns(database, registration.tableName)
  for (const column of allColumns) {
    if (
      column.name === 'sync_uid' ||
      Object.prototype.hasOwnProperty.call(values, column.name) ||
      isSynchronizedBusinessColumn(column, registration) ||
      !column.notnull ||
      column.dflt_value !== null ||
      (column.pk > 0 && /INT/i.test(column.type))
    ) {
      continue
    }
    values[column.name] = /(?:INT|REAL|FLOA|DOUB|NUM|DEC)/i.test(column.type)
      ? 0
      : ''
  }
  const entries = Object.entries(values)
  const columns = [...entries.map(([column]) => column), 'sync_uid']
  try {
    await run(
      database,
      `INSERT INTO ${quoteIdentifier(registration.tableName)}
         (${columns.map(quoteIdentifier).join(', ')})
       VALUES (${columns.map(() => '?').join(', ')})`,
      [...entries.map(([, value]) => value), syncUid]
    )
  } catch (error) {
    // 业务唯一键撞车：两台机器各自记了同一件事。整包回滚是对的（两条都收下就是重复
    // 记账），但 SQLite 原话是 `UNIQUE constraint failed: index 'idx_xxx'`，操作员
    // 看不出撞的是哪条、也不知道该做什么，而这个包每次同步都会重试、每次同样失败。
    const explained = await explainUniqueCollision(database, registration.tableName, values, error)
    throw explained ?? error
  }
}

/** 拿到撞车的业务列和对方那一行的值，翻成一句能照着做的话；认不出来就返回 null 按原样抛。 */
async function explainUniqueCollision(
  database: DatabaseConnection,
  tableName: string,
  values: Record<string, unknown>,
  error: unknown
): Promise<Error | null> {
  const target = parseUniqueConstraintError(
    error instanceof Error ? error.message : String(error)
  )
  if (!target) return null
  let columns: string[] = []
  if (target.kind === 'columns') {
    columns = target.columns
  } else {
    const info = await all<{ name: string }>(
      database,
      `PRAGMA index_info(${quoteIdentifier(target.indexName)})`
    ).catch(() => [])
    columns = info.map((one) => one.name).filter(Boolean)
  }
  const key = columns.map((column) => ({ column, value: values[column] }))
  return new Error(describeUniqueCollision(tableName, key))
}

async function deleteIncomingRow(
  database: DatabaseConnection,
  tableName: string,
  syncUid: string
): Promise<void> {
  await run(
    database,
    `DELETE FROM ${quoteIdentifier(tableName)} WHERE sync_uid = ?`,
    [syncUid]
  )
}

async function writeIncomingRevision(
  database: DatabaseConnection,
  change: Pick<SyncChange, 'tableName' | 'syncUid' | 'newRevision' | 'contentHash'>,
  deleted: boolean
): Promise<void> {
  await run(
    database,
    `INSERT INTO sync_record_revisions
       (table_name, sync_uid, revision, content_hash, deleted, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(table_name, sync_uid) DO UPDATE SET
       revision = excluded.revision,
       content_hash = excluded.content_hash,
       deleted = excluded.deleted,
       updated_at = excluded.updated_at`,
    [
      change.tableName,
      change.syncUid,
      change.newRevision,
      change.contentHash,
      deleted ? 1 : 0,
      now()
    ]
  )
}

async function supersedeMatchingOpenConflicts(
  database: DatabaseConnection,
  tableName: string,
  syncUids: readonly (string | null | undefined)[],
  excludeConflictId?: number
): Promise<void> {
  const targets = new Set(syncUids.filter((u): u is string => typeof u === 'string' && u.length > 0))
  if (!targets.size) return
  const openRows = await all<{ id: number; sync_uid: string; local_payload_json: string | null }>(
    database,
    `SELECT id, sync_uid, local_payload_json FROM sync_conflicts WHERE status = 'open' AND table_name = ?`,
    [tableName]
  )
  const resolvedAt = now()
  for (const row of openRows) {
    if (excludeConflictId !== undefined && row.id === excludeConflictId) continue
    const meta = stripConflictMetaPayload(row.local_payload_json)
      if (targets.has(row.sync_uid) || (meta.localSyncUid && targets.has(meta.localSyncUid))) {
      await run(
        database,
        `UPDATE sync_conflicts SET status = 'superseded', resolved_at = ? WHERE id = ?`,
        [resolvedAt, row.id]
      )
    }
  }
}

async function recordReceivedChange(
  database: DatabaseConnection,
  nodeId: string,
  sequence: number,
  voided: boolean
): Promise<void> {
  await run(
    database,
    `INSERT OR IGNORE INTO sync_received_changes
       (change_id, source_node_id, sequence, voided, applied_at)
     VALUES (?, ?, ?, ?, ?)`,
    [formatChangeId(nodeId, sequence), nodeId, sequence, voided ? 1 : 0, now()]
  )
}

/** 导出仅为回归测试：验证工资变更落库时确实补做了本机报表失效（见 syncSalaryInvalidation.test.ts）。 */
export async function applyIncomingChanges(
  database: DatabaseConnection,
  payload: UnifiedSyncPayload,
  registrations: SyncableTableRegistration[],
  sourceNodeId: string
): Promise<{ applied: number; skipped: number; conflicts: number }> {
  assertDevelopmentExternalAction('统一同步')
  const byName = registrationMap(registrations)
  const syncTableNames = new Set(byName.keys())
  // 工资表落库不触发本地写路径上的失效钩子，期间与收到的报表在这里逐条收集，提交前统一判断一次。
  const salaryPeriods = new SyncSalaryPeriodCollector()
  const touchedTables = new Set<string>()
  let applied = 0
  let skipped = 0
  let conflicts = 0
  const maxConflictIdBefore = (await get<{ max_id: number }>(
    database,
    `SELECT COALESCE(MAX(id), 0) AS max_id FROM sync_conflicts`
  ))?.max_id ?? 0
  await run(database, 'BEGIN TRANSACTION')
  try {
    await setSyncCaptureSuppressed(database, true)
    await assertHistoryMonthsCanApply(database, payload.changes.filter(change => !change.payload?.historyMonth))
    for (const sequence of payload.voidedSequences ?? []) {
      if (Number.isInteger(sequence) && sequence > 0) {
        await recordReceivedChange(database, sourceNodeId, sequence, true)
      }
    }
    for (const change of await orderIncomingChanges(database, payload.changes)) {
      const changeId = formatChangeId(change.nodeId, change.sequence)
      const already = await get<{ change_id: string }>(
        database,
        `SELECT change_id FROM sync_received_changes WHERE change_id = ?`,
        [changeId]
      )
      if (already) {
        skipped++
        continue
      }
      if (change.payload?.historyMonth) {
        if (change.tableName !== 'history_salary_periods') throw new Error('整月历史载荷类型不一致')
        const result = await receiveHistoryMonth(database, change)
        if (result === 'conflict') conflicts++
        else if (result === 'applied') applied++
        else skipped++
        await recordReceivedChange(database, change.nodeId, change.sequence, false)
        continue
      }
      const registration = byName.get(change.tableName)
      if (!registration) throw new Error(`同步包包含未登记或不可同步的数据表：${change.tableName}`)
      if (change.payload) {
        const actualHash = sha256Hex(Buffer.from(canonicalizeForHash(change.payload), 'utf-8'))
        if (change.contentHash && actualHash !== change.contentHash) {
          throw new Error(`${change.tableName}/${change.syncUid} 的变更内容校验失败`)
        }
      }
      const localRevision = await get<RevisionRow>(
        database,
        `SELECT revision FROM sync_record_revisions
         WHERE table_name = ? AND sync_uid = ?`,
        [change.tableName, change.syncUid]
      )
      if (detectConflict(change, localRevision?.revision)) {
        const localPayload = await serializeSyncRow(
          database,
          registration,
          change.syncUid,
          syncTableNames
        )
        const sameOutcome =
          (change.operation === 'delete' && !localPayload) ||
          (change.operation !== 'delete' &&
            Boolean(localPayload) &&
            Boolean(change.payload) &&
            canonicalizeForHash(localPayload) === canonicalizeForHash(change.payload))
        if (sameOutcome) {
          const convergedRevision = Math.max(localRevision?.revision ?? 0, change.newRevision)
          await writeIncomingRevision(
            database,
            { ...change, newRevision: convergedRevision },
            change.operation === 'delete'
          )
          await supersedeMatchingOpenConflicts(database, change.tableName, [change.syncUid])
          await recordReceivedChange(database, change.nodeId, change.sequence, false)
          skipped++
          continue
        }
        await run(
          database,
          `INSERT INTO sync_conflicts
             (table_name, sync_uid, source_node_id, sequence, base_revision, local_revision,
              incoming_payload_json, local_payload_json, status, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)`,
          [
            change.tableName,
            change.syncUid,
            change.nodeId,
            change.sequence,
            change.baseRevision,
            localRevision?.revision ?? 0,
            JSON.stringify(change),
            encodeConflictLocalPayload(localPayload),
            now()
          ]
        )
        await recordReceivedChange(database, change.nodeId, change.sequence, false)
        conflicts++
        continue
      }
      // 设置类表在两端各自独立新建同业务键时：同内容按确定性 sync_uid 自动合并，不同内容转人工冲突，不阻断无关业务表。
      if (
        change.operation !== 'delete' &&
        SETTING_UNIQUE_KEY_COLUMNS.has(change.tableName) &&
        change.payload &&
        'values' in change.payload
      ) {
        const existingByUid = await get<{ rowid: number }>(
          database,
          `SELECT rowid FROM ${quoteIdentifier(change.tableName)} WHERE sync_uid = ? LIMIT 1`,
          [change.syncUid]
        )
        if (!existingByUid) {
          const incomingPayload = change.payload as unknown as SyncRowPayload
          const incomingResolved = await resolveIncomingValues(database, registration, incomingPayload)
          const collision = await findSettingKeyCollisionRow(
            database,
            change.tableName,
            incomingResolved,
            change.syncUid
          )
          if (collision) {
            const localPayload = collision.localSyncUid
              ? await serializeSyncRow(database, registration, collision.localSyncUid, syncTableNames)
              : await serializeSyncRowByRowid(database, registration, collision.rowid, syncTableNames)
            const localKeyRev = collision.localSyncUid
              ? await get<RevisionRow>(
                  database,
                  `SELECT revision FROM sync_record_revisions WHERE table_name = ? AND sync_uid = ?`,
                  [change.tableName, collision.localSyncUid]
                )
              : undefined
            const sameContent = Boolean(localPayload) &&
              canonicalizeForHash(normalizeSettingValuesForCompare(localPayload!.values)) ===
                canonicalizeForHash(normalizeSettingValuesForCompare(incomingResolved))
            if (sameContent) {
              const adoptIncomingUid = !collision.localSyncUid || change.syncUid < collision.localSyncUid
              if (adoptIncomingUid) {
                const selfNode = await ensureLocalSyncNode(database)
                await run(
                  database,
                  `UPDATE ${quoteIdentifier(change.tableName)} SET sync_uid = ? WHERE rowid = ?`,
                  [change.syncUid, collision.rowid]
                )
                if (collision.localSyncUid) {
                  await run(
                    database,
                    `UPDATE sync_change_log SET voided = 1
                     WHERE node_id = ? AND table_name = ? AND sync_uid = ? AND voided = 0`,
                    [selfNode.node_id, change.tableName, collision.localSyncUid]
                  )
                  await run(
                    database,
                    `DELETE FROM sync_record_revisions WHERE table_name = ? AND sync_uid = ?`,
                    [change.tableName, collision.localSyncUid]
                  )
                }
                // 双端收敛到胜出 sync_uid 所属端的修订号，避免两端修订号不一致导致下次单边修改误报冲突。
                await writeIncomingRevision(
                  database,
                  { ...change, newRevision: change.newRevision },
                  false
                )
                applied++
              } else {
                skipped++
              }
              await recordReceivedChange(database, change.nodeId, change.sequence, false)
              continue
            }
            await run(
              database,
              `INSERT INTO sync_conflicts
                 (table_name, sync_uid, source_node_id, sequence, base_revision, local_revision,
                  incoming_payload_json, local_payload_json, status, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)`,
              [
                change.tableName,
                change.syncUid,
                change.nodeId,
                change.sequence,
                change.baseRevision,
                localKeyRev?.revision ?? 0,
                JSON.stringify(change),
                encodeConflictLocalPayload(localPayload, collision.localSyncUid, change.syncUid),
                now()
              ]
            )
            await recordReceivedChange(database, change.nodeId, change.sequence, false)
            conflicts++
            continue
          }
        }
      }
      // 删除与改期间都会让原期间查不到，所以写之前先记一次原期间。
      await salaryPeriods.note(database, change.tableName, change.syncUid)
      if (change.operation === 'delete') {
        await deleteIncomingRow(database, change.tableName, change.syncUid)
      } else {
        if (!change.payload || !('values' in change.payload)) {
          throw new Error(`${change.tableName}/${change.syncUid} 缺少可应用的变更内容`)
        }
        await upsertIncomingRow(
          database,
          registration,
          change.syncUid,
          change.payload as unknown as SyncRowPayload
        )
        // 新增的期间、以及改期间之后的新期间，写完才查得到。
        await salaryPeriods.note(database, change.tableName, change.syncUid)
        salaryPeriods.noteRun(change.tableName, change.syncUid)
      }
      await writeIncomingRevision(database, change, change.operation === 'delete')
      await supersedeMatchingOpenConflicts(database, change.tableName, [change.syncUid])
      await recordReceivedChange(database, change.nodeId, change.sequence, false)
      touchedTables.add(change.tableName)
      applied++
    }
    // 以本包落库后仍处于 open 状态的实际新增冲突为准，不把同包内已被更高版本覆盖的临时冲突算作虚假冲突。
    conflicts = (await get<{ count: number }>(
      database,
      `SELECT COUNT(*) AS count FROM sync_conflicts WHERE id > ? AND status = 'open'`,
      [maxConflictIdBefore]
    ))?.count ?? 0
    // 与工资写入同一笔事务：要么都落，要么都不落，不会出现"行改了、报表没标过期"。
    // 放在全部变更落库之后：同包里的报表要拿最终数据去比指纹。
    await salaryPeriods.flush(database)
    await setSyncCaptureSuppressed(database, false)
    await run(database, 'COMMIT')
  } catch (error) {
    await run(database, 'ROLLBACK').catch(() => undefined)
    await setSyncCaptureSuppressed(database, false).catch(() => undefined)
    throw error
  }
  if (applied > 0) {
    await refreshPersonnelStatusesAfterSync(database, touchedTables)
  }
  return { applied, skipped, conflicts }
}

/** 历史父子记录是一份月档案；不能跳过冲突父行后继续插入另一套明细。 */
async function assertHistoryMonthsCanApply(database: DatabaseConnection, changes: SyncChange[]): Promise<void> {
  const history = changes.filter(change => ['history_salary_periods', 'history_salary_records'].includes(change.tableName))
  if (!history.length) return
  const reject = (label: string): never => {
    throw new Error(`${label}历史工资存在整月冲突，本包未写入，不能逐行拼接。请保留两端备份及失败包，核对整月以哪端为准；未核对前不要重试覆盖。确定完整基准后可在两端使用“重建首次同步”（会先完整备份）。`)
  }
  const open = await get(database, "SELECT id FROM sync_conflicts WHERE status='open' AND table_name IN ('history_salary_periods','history_salary_records') LIMIT 1")
  if (open) reject('尚未处理的')
  const revisions = new Map<string, number>()
  for (const change of history.sort((a, b) => a.sequence - b.sequence)) {
    if (await get(database, 'SELECT change_id FROM sync_received_changes WHERE change_id=?', [formatChangeId(change.nodeId, change.sequence)])) continue
    const key = `${change.tableName}/${change.syncUid}`
    const revision = revisions.get(key) ?? (await get<RevisionRow>(database, 'SELECT revision FROM sync_record_revisions WHERE table_name=? AND sync_uid=?', [change.tableName, change.syncUid]))?.revision
    const rowPayload = change.payload as unknown as SyncRowPayload | null
    const values = rowPayload?.values
    const label = values?.year && values?.month ? `${values.year}年${values.month}月` : ''
    if (detectConflict(change, revision)) reject(label)
    revisions.set(key, change.newRevision)
    if (change.tableName === 'history_salary_periods' && change.operation !== 'delete' && values) {
      const existing = await get<{ sync_uid: string; snapshot_source: string; sealed: number }>(database,
        'SELECT sync_uid,snapshot_source,sealed FROM history_salary_periods WHERE unit_key=? AND year=? AND month=?',
        [values.unit_key, values.year, values.month])
      if (existing && (existing.sync_uid !== change.syncUid ||
          (existing.snapshot_source === 'local' && Number(existing.sealed) === 1 && values.snapshot_source !== 'local'))) reject(label)
    }
  }
}

/** 合并后的父记录序号可能晚于子记录；仅把缺失的关联记录提前，保留同一行的版本顺序。 */
async function orderIncomingChanges(database: DatabaseConnection, changes: SyncChange[]): Promise<SyncChange[]> {
  const sorted = [...changes].sort((a, b) => a.sequence - b.sequence)
  const keyOf = (table: string, uid: string) => `${table}\u0000${uid}`
  const firstWrites = new Map<string, SyncChange>()
  const previous = new Map<SyncChange, SyncChange>()
  const latest = new Map<string, SyncChange>()
  for (const change of sorted) {
    const key = keyOf(change.tableName, change.syncUid)
    const prior = latest.get(key)
    if (prior) previous.set(change, prior)
    latest.set(key, change)
    if (change.operation !== 'delete' && !firstWrites.has(key)) firstWrites.set(key, change)
  }
  const result: SyncChange[] = []
  const visited = new Set<SyncChange>()
  const visiting = new Set<SyncChange>()
  const visit = async (change: SyncChange): Promise<void> => {
    if (visited.has(change)) return
    if (visiting.has(change)) throw new Error('同步变更存在循环关联，不能安全应用')
    visiting.add(change)
    const prior = previous.get(change)
    if (prior) await visit(prior)
    const payload = change.payload as unknown as SyncRowPayload | null
    for (const reference of Object.values(payload?.references ?? {})) {
      const dependency = firstWrites.get(keyOf(reference.tableName, reference.syncUid))
      if (!dependency || dependency === change) continue
      const exists = await get(database,
        `SELECT 1 FROM ${quoteIdentifier(reference.tableName)} WHERE sync_uid = ? LIMIT 1`, [reference.syncUid])
      if (!exists) await visit(dependency)
    }
    visiting.delete(change)
    visited.add(change)
    result.push(change)
  }
  for (const change of sorted) await visit(change)
  return result
}

async function clearBaselineTables(
  database: DatabaseConnection,
  ordered: SyncableTableRegistration[]
): Promise<void> {
  for (const registration of [...ordered].reverse()) {
    if (registration.keyWhitelistSplit) {
      const rows = await all<{ key: string }>(
        database,
        `SELECT key FROM ${quoteIdentifier(registration.tableName)}`
      )
      for (const row of rows) {
        if (isSyncableSettingKey(row.key)) {
          await run(
            database,
            `DELETE FROM ${quoteIdentifier(registration.tableName)} WHERE key = ?`,
            [row.key]
          )
        }
      }
    } else {
      await run(database, `DELETE FROM ${quoteIdentifier(registration.tableName)}`)
    }
  }
  await run(database, `DELETE FROM sync_record_revisions`)
  await run(database, `DELETE FROM sync_change_log`)
  await run(database, `DELETE FROM sync_peer_cursors`)
  await run(database, `DELETE FROM sync_received_changes`)
  await run(database, `DELETE FROM sync_conflicts`)
  await run(database, `UPDATE sync_nodes SET last_sequence = 0 WHERE role = 'self'`)
  await run(database, "DELETE FROM sync_local_state WHERE key LIKE 'history-month.v1.%'")
}

async function applyBaselineChunk(
  database: DatabaseConnection,
  chunk: SyncBaselineChunk,
  registrations: SyncableTableRegistration[],
  createBaselineBackup: (database: DatabaseConnection) => Promise<string>,
  historyStates: HistoryMonthSnapshot[] = []
): Promise<'applied' | 'duplicate' | 'waiting'> {
  const identity = await getLocalSyncIdentity(database)
  const status = await getUnifiedSyncStatus(database)
  if (status.baselineRole !== 'receiver') {
    throw new Error('本机不是基线接收端，已拒绝导入基线包')
  }
  const progress = await get<BaselineProgressRow>(
    database,
    `SELECT baseline_id, next_chunk, chunk_count, completed_at
     FROM sync_baseline_progress WHERE sync_pair_id = ?`,
    [identity.syncPairId]
  )
  if (progress && progress.baseline_id !== chunk.baselineId && !progress.completed_at) {
    throw new Error('本机已有未完成的其他基线，请先完成或恢复该基线')
  }
  const expected = progress?.next_chunk ?? 0
  if (chunk.chunkIndex < expected) return 'duplicate'
  if (chunk.chunkIndex > expected) return 'waiting'
  let backupPath = ''
  if (chunk.chunkIndex === 0 && !progress) {
    backupPath = await createBaselineBackup(database)
  }
  const ordered = await syncTableDependencyOrder(database, registrations)
  const byName = registrationMap(registrations)
  await run(database, 'BEGIN TRANSACTION')
  try {
    await setSyncCaptureSuppressed(database, true)
    if (chunk.chunkIndex === 0) {
      await clearBaselineTables(database, ordered)
      await run(
        database,
        `INSERT INTO sync_baseline_progress
           (sync_pair_id, baseline_id, next_chunk, chunk_count, backup_path, started_at)
         VALUES (?, ?, 0, ?, ?, ?)
         ON CONFLICT(sync_pair_id) DO UPDATE SET
           baseline_id = excluded.baseline_id,
           next_chunk = 0,
           chunk_count = excluded.chunk_count,
           backup_path = excluded.backup_path,
           started_at = excluded.started_at,
           completed_at = NULL`,
        [identity.syncPairId, chunk.baselineId, chunk.chunkCount, backupPath, now()]
      )
      await writeSyncLocalState(database, 'baseline_status', 'importing')
    }
    if (chunk.tableName) {
      const registration = byName.get(chunk.tableName)
      if (!registration) throw new Error(`基线包含未登记的数据表：${chunk.tableName}`)
      for (const row of chunk.rows) {
        await upsertIncomingRow(database, registration, row.syncUid, row.payload)
        await run(
          database,
          `INSERT INTO sync_record_revisions
             (table_name, sync_uid, revision, content_hash, deleted, updated_at)
           VALUES (?, ?, ?, '', 0, ?)
           ON CONFLICT(table_name, sync_uid) DO UPDATE SET
             revision = excluded.revision, deleted = 0, updated_at = excluded.updated_at`,
          [chunk.tableName, row.syncUid, row.revision, now()]
        )
      }
    }
    const completed = chunk.chunkIndex + 1 >= chunk.chunkCount
    await run(
      database,
      `UPDATE sync_baseline_progress
       SET next_chunk = ?, completed_at = ?
       WHERE sync_pair_id = ?`,
      [chunk.chunkIndex + 1, completed ? now() : null, identity.syncPairId]
    )
    if (completed) {
      await adoptHistoryBaselineStates(database, historyStates)
      await writeSyncLocalState(database, 'baseline_status', 'complete')
    }
    await setSyncCaptureSuppressed(database, false)
    await run(database, 'COMMIT')
    if (completed) {
      await ensureSyncCaptureTriggers(database)
      await refreshPersonnelStatusesAfterSync(database)
    }
  } catch (error) {
    await run(database, 'ROLLBACK').catch(() => undefined)
    await setSyncCaptureSuppressed(database, false).catch(() => undefined)
    throw error
  }
  return 'applied'
}

async function buildAckCursors(database: DatabaseConnection): Promise<Record<string, number>> {
  const rows = await all<{ source_node_id: string; sequence: number; voided: number }>(
    database,
    `SELECT source_node_id, sequence, voided
     FROM sync_received_changes
     ORDER BY source_node_id, sequence`
  )
  const states = new Map<string, { applied: Set<number>; voided: Set<number> }>()
  for (const row of rows) {
    const state = states.get(row.source_node_id) ?? {
      applied: new Set<number>(),
      voided: new Set<number>()
    }
    ;(row.voided ? state.voided : state.applied).add(row.sequence)
    states.set(row.source_node_id, state)
  }
  return Object.fromEntries(
    Array.from(states.entries()).map(([nodeId, state]) => [nodeId, contiguousCursor(state)])
  )
}

async function updatePeerAcknowledgements(
  database: DatabaseConnection,
  peerNodeId: string,
  ackCursors: Record<string, number>
): Promise<void> {
  for (const [sourceNodeId, cursorValue] of Object.entries(ackCursors)) {
    const cursor = Math.max(0, Math.floor(Number(cursorValue) || 0))
    await run(
      database,
      `INSERT INTO sync_peer_cursors
         (peer_node_id, source_node_id, cursor, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(peer_node_id, source_node_id) DO UPDATE SET
         cursor = MAX(sync_peer_cursors.cursor, excluded.cursor),
         updated_at = excluded.updated_at`,
      [peerNodeId, sourceNodeId, cursor, now()]
    )
  }
}

async function writePackageAtomically(
  folder: string,
  bytes: Buffer
): Promise<string> {
  if (bytes.length > MAX_SYNC_PACKAGE_BYTES) {
    throw new Error(
      `待发送同步包超过 ${Math.floor(MAX_SYNC_PACKAGE_BYTES / 1024 / 1024)} MB，` +
      '已停止写入；请先处理积压变更或重建首次同步'
    )
  }
  const createdAt = new Date()
  let collisionIndex = 0
  let fileName = syncPackageFileName(createdAt, collisionIndex)
  while (existsSync(join(folder, fileName))) {
    collisionIndex++
    fileName = syncPackageFileName(createdAt, collisionIndex)
  }
  const finalPath = join(folder, fileName)
  const temporary = `${finalPath}.tmp`
  await writeFile(temporary, bytes)
  await rename(temporary, finalPath)
  return finalPath
}

async function cleanupSupersededOwnPackages(
  database: DatabaseConnection,
  folder: string,
  key: Buffer,
  keepPath: string
): Promise<number> {
  const identity = await getLocalSyncIdentity(database)
  const peer = await getPeerSyncNode(database)
  if (!peer) return 0
  const recipientIdentity = { ...identity, nodeId: peer.node_id }
  let deleted = 0
  for (const fileName of await readdir(folder)) {
    const filePath = join(folder, fileName)
    if (filePath === keepPath || !isUnifiedSyncPackageFileName(fileName)) continue
    try {
      assertExternalFileForRead(filePath, '同步数据包', { maxFileBytes: MAX_SYNC_PACKAGE_BYTES })
      const bytes = await readBoundedSyncFile(filePath, MAX_SYNC_PACKAGE_BYTES)
      const read = await readIncrementalPackageInWorker(bytes, key, recipientIdentity)
      if (!read) continue
      if (
        read.ok &&
        read.manifest.fromNodeId === identity.nodeId &&
        read.manifest.syncPairId === identity.syncPairId &&
        (read.payload as unknown as UnifiedSyncPayload).kind === 'incremental'
      ) {
        await unlink(filePath)
        deleted++
      }
    } catch {
      // 无法确认归属的文件原样保留，接收流程会单独报告或隔离。
    }
  }
  return deleted
}

async function manifestForPackage(
  database: DatabaseConnection,
  packageId: string
): Promise<Omit<SyncManifest, 'payloadSha256'>> {
  const identity = await getLocalSyncIdentity(database)
  const peer = await getPeerSyncNode(database)
  if (!peer) throw new Error('未找到已配对的对端节点')
  return {
    protocolVersion: SYNC_PROTOCOL_VERSION,
    schemaVersion: SYNC_SCHEMA_VERSION,
    appVersion: app.getVersion(),
    syncPairId: identity.syncPairId,
    packageId,
    fromNodeId: identity.nodeId,
    toNodeId: peer.node_id,
    ackCursors: await buildAckCursors(database),
    createdAt: now()
  }
}

async function collectBaselinePayload(
  database: DatabaseConnection
): Promise<{ baselineId: string; chunks: SyncBaselineChunk[]; payload: UnifiedSyncPayload }> {
  await activateUnifiedSyncCapture(database)
  const registrations = await syncTableDependencyOrder(database)
  const syncTables = new Set(registrations.map((item) => item.tableName))
  const descriptors: Array<{ tableName?: string; rows: SyncBaselineRow[] }> = []
  for (const registration of registrations) {
    const uidRows = await all<{ sync_uid: string }>(
      database,
      `SELECT sync_uid FROM ${quoteIdentifier(registration.tableName)}
       WHERE sync_uid IS NOT NULL AND trim(sync_uid) <> ''
       ORDER BY rowid`
    )
    for (let offset = 0; offset < uidRows.length; offset += BASELINE_CHUNK_ROWS) {
      const rows: SyncBaselineRow[] = []
      for (const item of uidRows.slice(offset, offset + BASELINE_CHUNK_ROWS)) {
        const payload = await serializeSyncRow(
          database,
          registration,
          item.sync_uid,
          syncTables
        )
        if (!payload) continue
        const revision = await get<RevisionRow>(
          database,
          `SELECT revision FROM sync_record_revisions
           WHERE table_name = ? AND sync_uid = ?`,
          [registration.tableName, item.sync_uid]
        )
        rows.push({
          syncUid: item.sync_uid,
          revision: revision?.revision ?? 1,
          payload
        })
      }
      if (rows.length) descriptors.push({ tableName: registration.tableName, rows })
    }
  }
  if (!descriptors.length) descriptors.push({ rows: [] })
  const baselineId = randomUUID()
  const chunks: SyncBaselineChunk[] = []
  for (let index = 0; index < descriptors.length; index++) {
    chunks.push({
      baselineId,
      chunkIndex: index,
      chunkCount: descriptors.length,
      tableName: descriptors[index].tableName,
      rows: descriptors[index].rows,
      ...(index === 0 ? { resetTables: registrations.map((item) => item.tableName) } : {})
    })
  }
  const payload: UnifiedSyncPayload = { kind: 'baseline', changes: [], baselineChunks: chunks, historyMonthStates: await historyBaselineStates(database) }
  return { baselineId, chunks, payload }
}

async function buildBaselinePackage(
  database: DatabaseConnection,
  folder: string,
  key: Buffer
): Promise<{ packages: number; chunks: number }> {
  const baseline = await collectBaselinePayload(database)
  const packageId = randomUUID()
  const bytes = await assembleSyncPackage(
    { manifest: await manifestForPackage(database, packageId), payload: baseline.payload },
    key
  )
  await writePackageAtomically(folder, bytes)
  await writeSyncLocalState(database, 'baseline_id', baseline.baselineId)
  await writeSyncLocalState(database, 'baseline_status', 'exported')
  return { packages: 1, chunks: baseline.chunks.length }
}

async function buildIncrementalPackage(
  database: DatabaseConnection,
  folder: string,
  key: Buffer,
  forceAck: boolean
): Promise<{ packages: number; changes: number }> {
  const payload = await collectIncrementalPayload(database)
  if (!payload.changes.length && !payload.voidedSequences?.length && !forceAck) {
    return { packages: 0, changes: 0 }
  }
  const packageId = randomUUID()
  const bytes = await assembleSyncPackage(
    { manifest: await manifestForPackage(database, packageId), payload }, key)
  const filePath = await writePackageAtomically(folder, bytes)
  await cleanupSupersededOwnPackages(database, folder, key, filePath)
  return { packages: 1, changes: payload.changes.length }
}

/** 首次导出即冻结载荷和合并结果；重发不能再把同一 changeId 拼成另一组内容。 */
async function collectIncrementalPayload(database: DatabaseConnection): Promise<UnifiedSyncPayload> {
  await run(database, 'BEGIN TRANSACTION')
  try {
    await prepareHistoryMonthChanges(database)
    const self = await ensureLocalSyncNode(database)
    const peer = await getPeerSyncNode(database)
    if (!peer) throw new Error('尚未完成对端配对')
    const peerCursor = (await get<{ cursor: number }>(
      database,
      `SELECT cursor FROM sync_peer_cursors
       WHERE peer_node_id = ? AND source_node_id = ?`,
      [peer.node_id, self.node_id]
    ))?.cursor ?? 0
    const openConflictRows = await all<{ table_name: string; sync_uid: string; local_payload_json: string | null }>(
      database,
      `SELECT table_name, sync_uid, local_payload_json FROM sync_conflicts WHERE status = 'open'`
    )
    const heldConflictKeys = new Set<string>()
    for (const conflictRow of openConflictRows) {
      heldConflictKeys.add(`${conflictRow.table_name}\u0000${conflictRow.sync_uid}`)
      const localUid = stripConflictMetaPayload(conflictRow.local_payload_json).localSyncUid
      if (localUid) heldConflictKeys.add(`${conflictRow.table_name}\u0000${localUid}`)
    }
    const storedRows = await all<StoredChangeRow>(
      database,
      `SELECT node_id, sequence, table_name, sync_uid, operation,
              base_revision, new_revision, changed_at, voided, payload_json
       FROM sync_change_log AS change
       WHERE node_id = ? AND sequence > ?
       ORDER BY sequence`,
      [self.node_id, peerCursor]
    )
    const persistedVoids = storedRows
      .filter((row) => row.voided === 1)
      .map((row) => row.sequence)
    const activeRows = storedRows.filter(
      (row) => row.voided !== 1 && !heldConflictKeys.has(`${row.table_name}\u0000${row.sync_uid}`)
    )
    const collapsed = collapseOutgoingChangeRows(activeRows.filter(row => !row.payload_json))
    const registrations = await listSyncableTableRegistrations(database)
    const byName = registrationMap(registrations)
    const syncTables = new Set(byName.keys())
    const voidedSequences = [...persistedVoids, ...collapsed.voidedSequences]
    const changes: SyncChange[] = []
    for (const row of activeRows.filter(row => row.payload_json)) {
      const change = JSON.parse(row.payload_json!) as SyncChange
      if (change.nodeId !== row.node_id || change.sequence !== row.sequence ||
          change.tableName !== row.table_name || change.syncUid !== row.sync_uid) {
        throw new Error('已导出的同步快照损坏，不能重新组包')
      }
      if (!change.payload?.historyMonth && !byName.has(change.tableName)) {
        voidedSequences.push(row.sequence)
        continue
      }
      changes.push(change)
    }
    for (const row of collapsed.changes) {
      const registration = byName.get(row.table_name)
      if (!registration) {
        voidedSequences.push(row.sequence)
        continue
      }
      const payload = row.operation === 'delete'
        ? null
        : await serializeSyncRow(database, registration, row.sync_uid, syncTables)
      if (row.operation !== 'delete' && !payload) {
        voidedSequences.push(row.sequence)
        continue
      }
      const change: SyncChange = {
        nodeId: row.node_id,
        sequence: row.sequence,
        tableName: row.table_name,
        syncUid: row.sync_uid,
        operation: row.operation,
        baseRevision: row.base_revision,
        newRevision: row.new_revision,
        contentHash: payload
          ? sha256Hex(Buffer.from(canonicalizeForHash(payload), 'utf-8'))
          : '',
        changedAt: row.changed_at,
        payload: payload as unknown as Record<string, unknown> | null
      }
      changes.push(change)
      await run(database,
        'UPDATE sync_change_log SET payload_json = ? WHERE node_id = ? AND sequence = ?',
        [JSON.stringify(change), row.node_id, row.sequence])
    }
    for (const sequence of voidedSequences) {
      await run(database, 'UPDATE sync_change_log SET voided = 1 WHERE node_id = ? AND sequence = ?',
        [self.node_id, sequence])
    }
    changes.sort((a, b) => a.sequence - b.sequence)
    const payload: UnifiedSyncPayload = {
      kind: 'incremental',
      changes,
      ...(voidedSequences.length ? { voidedSequences } : {})
    }
    await run(database, 'COMMIT')
    return payload
  } catch (error) {
    await run(database, 'ROLLBACK').catch(() => undefined)
    throw error
  }
}

const REJECTED_PACKAGE_FOLDER = '已拒收'

/**
 * 把一个明确不可用的外来包挪进「已拒收」子目录。
 *
 * 不挪的话，同步扫的是整个摆渡目录，坏包每次都会被重新读到、重新报同一个错。
 * 2026-08 就踩过：两端都升到 2.5.13 之后，目录里三个升级前生成的 2.5.12 旧包
 * 每次同步都弹"应用版本不一致（对端 2.5.12）"——报的是包里写死的版本，
 * 跟两端当前装的版本无关，人会以为是没升级成功。
 *
 * 只挪走判定为坏的包；loopback / wrong-target 那种"不归我处理"的包由调用方提前跳过，
 * 对端还要读，绝不能动。挪不动（占用、只读盘）不算失败，照常返回提示。
 */
async function quarantineNote(folder: string, fileName: string): Promise<string> {
  const target = join(folder, REJECTED_PACKAGE_FOLDER)
  try {
    await mkdir(target, { recursive: true })
    await rename(join(folder, fileName), await availableQuarantinePath(target, fileName))
    return `，已移入「${REJECTED_PACKAGE_FOLDER}」`
  } catch {
    return ''
  }
}

async function availableQuarantinePath(target: string, fileName: string): Promise<string> {
  const first = join(target, fileName)
  if (!existsSync(first)) return first
  const dot = fileName.lastIndexOf('.')
  const stem = dot > 0 ? fileName.slice(0, dot) : fileName
  const extension = dot > 0 ? fileName.slice(dot) : ''
  for (let index = 1; index < 1000; index += 1) {
    const candidate = join(target, `${stem}(${index})${extension}`)
    if (!existsSync(candidate)) return candidate
  }
  return join(target, `${stem}(${Date.now()})${extension}`)
}

async function cleanupAcknowledgedOwnPackages(
  database: DatabaseConnection,
  folder: string
): Promise<number> {
  const self = await ensureLocalSyncNode(database)
  const peer = await getPeerSyncNode(database)
  if (!peer) return 0
  const cursor = (await get<{ cursor: number }>(
    database,
    `SELECT cursor FROM sync_peer_cursors
     WHERE peer_node_id = ? AND source_node_id = ?`,
    [peer.node_id, self.node_id]
  ))?.cursor ?? 0
  let deleted = 0
  for (const fileName of await readdir(folder)) {
    const last = ownIncrementalPackageLastSequence(fileName, self.node_id)
    if (last === undefined) continue
    if (last <= 0 || last > cursor) continue
    await unlink(join(folder, fileName)).catch(() => undefined)
    deleted++
  }
  return deleted
}

async function clearAcknowledgedChangePayloads(database: DatabaseConnection): Promise<void> {
  const self = await ensureLocalSyncNode(database)
  const peer = await getPeerSyncNode(database)
  if (!peer) return
  const cursor = (await get<{ cursor: number }>(
    database,
    `SELECT cursor FROM sync_peer_cursors
     WHERE peer_node_id = ? AND source_node_id = ?`,
    [peer.node_id, self.node_id]
  ))?.cursor ?? 0
  if (cursor <= 0) return
  await run(
    database,
    `UPDATE sync_change_log
     SET payload_json = NULL
     WHERE node_id = ? AND sequence <= ? AND payload_json IS NOT NULL`,
    [self.node_id, cursor]
  )
}

function assertInitialOffer(value: SyncInitialOffer): void {
  if (
    value?.format !== 'laojiu.unified-sync.initial' ||
    value.version !== 1 ||
    typeof value.appVersion !== 'string' ||
    !Number.isInteger(value.protocolVersion) ||
    !Number.isInteger(value.schemaVersion) ||
    typeof value.syncPairId !== 'string' ||
    typeof value.authorityNodeId !== 'string' ||
    typeof value.authorityName !== 'string' ||
    typeof value.receiverNodeId !== 'string' ||
    typeof value.keyBase64 !== 'string'
  ) {
    throw new Error('首次同步数据包的初始化信息无效')
  }
  if (
    value.appVersion !== app.getVersion() ||
    value.protocolVersion !== SYNC_PROTOCOL_VERSION ||
    value.schemaVersion !== SYNC_SCHEMA_VERSION
  ) {
    throw new Error(
      `两端版本不一致（数据包 ${value.appVersion}/协议${value.protocolVersion}/结构${value.schemaVersion}，` +
      `本机 ${app.getVersion()}/协议${SYNC_PROTOCOL_VERSION}/结构${SYNC_SCHEMA_VERSION}），请先升级到同一版本`
    )
  }
}

export async function createUnifiedSyncInitialPackage(
  database: DatabaseConnection,
  runtime: UnifiedSyncInitialRuntimeOverrides = {}
): Promise<SyncInitialActionResult> {
  assertDevelopmentExternalAction('统一同步')
  return withExclusiveBusinessOperation('创建首次同步', async () => {
    return createUnifiedSyncInitialPackageExclusive(database, runtime)
  })
}

async function createUnifiedSyncInitialPackageExclusive(
  database: DatabaseConnection,
  runtime: UnifiedSyncInitialRuntimeOverrides
): Promise<SyncInitialActionResult> {
  assertInitialSyncComplete(database)
  const existingPeer = await getPeerSyncNode(database)
  if (existingPeer) throw new Error('本实例已经完成首次同步，不能重复创建首次同步包')
  const picked = runtime.saveFilePath
    ? { canceled: false, filePath: runtime.saveFilePath }
    : await dialog.showSaveDialog({
      title: '选择首次同步数据包的保存位置',
      defaultPath: syncPackageFileName(new Date()),
      filters: [{ name: '同步数据包', extensions: ['zip'] }]
    })
  if (picked.canceled || !picked.filePath) {
    return {
      ok: false,
      canceled: true,
      message: '已取消创建首次同步包',
      status: await getUnifiedSyncStatus(database)
    }
  }

  const self = await ensureLocalSyncNode(database)
  const syncPairId = runtime.syncPairId ?? randomUUID()
  const receiverNodeId = runtime.receiverNodeId ?? randomUUID()
  const key = runtime.pairingKey ?? randomBytes(32)
  const baseline = await collectBaselinePayload(database)
  const offer: SyncInitialOffer = {
    format: 'laojiu.unified-sync.initial',
    version: 1,
    appVersion: app.getVersion(),
    protocolVersion: SYNC_PROTOCOL_VERSION,
    schemaVersion: SYNC_SCHEMA_VERSION,
    syncPairId,
    authorityNodeId: self.node_id,
    authorityName: self.display_name || app.getName(),
    receiverNodeId,
    keyBase64: key.toString('base64'),
    createdAt: now()
  }
  const baselinePackage = await assembleSyncPackage(
    {
      manifest: {
        protocolVersion: SYNC_PROTOCOL_VERSION,
        schemaVersion: SYNC_SCHEMA_VERSION,
        appVersion: app.getVersion(),
        syncPairId,
        packageId: randomUUID(),
        fromNodeId: self.node_id,
        toNodeId: receiverNodeId,
        ackCursors: {},
        createdAt: now()
      },
      payload: baseline.payload
    },
    key
  )
  const bytes = await assembleSyncInitialPackage(offer, baselinePackage)
  const filePath = await writePackageAtomically(dirname(picked.filePath), bytes)
  const keyRef = await (runtime.storeKey ?? storePairingKey)(key, self.key_ref || undefined)
  await run(database, 'BEGIN TRANSACTION')
  try {
    await run(
      database,
      `UPDATE sync_nodes
       SET sync_pair_id = ?, key_ref = ?, updated_at = ?
       WHERE node_id = ? AND role = 'self'`,
      [syncPairId, keyRef, now(), self.node_id]
    )
    await upsertPeerSyncNode(database, {
      nodeId: receiverNodeId,
      syncPairId,
      displayName: '首次同步接收端'
    })
    await writeSyncLocalState(database, 'pairing_status', 'paired')
    await writeSyncLocalState(database, 'baseline_role', 'authority')
    await writeSyncLocalState(database, 'baseline_id', baseline.baselineId)
    await writeSyncLocalState(database, 'baseline_status', 'exported')
    // 首次同步基线已完整覆盖当前库内全部记录，作废此前（如重试前）产生的本机待发日志，防止首次增量同步误报冲突。
    await run(
      database,
      `UPDATE sync_change_log SET voided = 1 WHERE node_id = ? AND voided = 0`,
      [self.node_id]
    )
    await run(database, 'COMMIT')
  } catch (error) {
    await run(database, 'ROLLBACK').catch(() => undefined)
    await unlink(filePath).catch(() => undefined)
    throw error
  }
  return {
    ok: true,
    message: '首次同步包已生成。请在另一端导入，导入完成后即可开始增量同步。',
    filePath,
    status: await getUnifiedSyncStatus(database)
  }
}

const initialImports = new Set<DatabaseConnection>()

export async function importUnifiedSyncInitialPackage(
  database: DatabaseConnection,
  runtime: UnifiedSyncInitialRuntimeOverrides = {}
): Promise<SyncInitialActionResult> {
  assertDevelopmentExternalAction('统一同步')
  return withExclusiveBusinessOperation('导入首次同步', () => importUnifiedSyncInitialPackageExclusive(database, runtime))
}

async function importUnifiedSyncInitialPackageExclusive(
  database: DatabaseConnection,
  runtime: UnifiedSyncInitialRuntimeOverrides
): Promise<SyncInitialActionResult> {
  if (initialImports.has(database) || activeRun) throw new Error('当前正在同步，请等待完成后再导入')
  initialImports.add(database)
  try {
    return await importUnifiedSyncInitialPackageInternal(database, runtime)
  } catch (error) {
    const status = await getUnifiedSyncStatus(database)
    if (status.baselineRole === 'receiver' && status.baselineStatus !== 'complete') {
      await writeSyncLocalState(database, 'baseline_status', 'failed')
      await writeSyncLocalState(database, 'baseline_error', error instanceof Error ? error.message : String(error))
    }
    throw error
  } finally {
    initialImports.delete(database)
  }
}

async function importUnifiedSyncInitialPackageInternal(
  database: DatabaseConnection,
  runtime: UnifiedSyncInitialRuntimeOverrides = {}
): Promise<SyncInitialActionResult> {
  const picked = runtime.openFilePath
    ? { canceled: false, filePaths: [runtime.openFilePath] }
    : await dialog.showOpenDialog({
      title: '选择基准端生成的首次同步数据包',
      properties: ['openFile'],
      filters: [{ name: '同步数据包', extensions: ['zip'] }]
    })
  if (picked.canceled || !picked.filePaths[0]) {
    return {
      ok: false,
      canceled: true,
      message: '已取消导入首次同步包',
      status: await getUnifiedSyncStatus(database)
    }
  }
  const filePath = picked.filePaths[0]
  assertExternalFileForRead(filePath, '首次同步数据包', { maxFileBytes: 1024 * 1024 * 1024 })
  const initial = await readInitialPackageInWorker(await readBoundedSyncFile(filePath, 1024 * 1024 * 1024))
  assertInitialOffer(initial.offer)
  const key = Buffer.from(initial.offer.keyBase64, 'base64')
  if (key.length !== 32) throw new Error('首次同步数据包中的同步密钥无效')

  const self = await ensureLocalSyncNode(database)
  if (self.node_id === initial.offer.authorityNodeId) {
    throw new Error('不能在创建首次同步包的本机导入该数据包')
  }
  const existingPeer = await getPeerSyncNode(database)
  if (existingPeer && existingPeer.node_id !== initial.offer.authorityNodeId) {
    throw new Error('本实例已与其他客户端建立同步关系，不能导入该首次同步包')
  }
  if (existingPeer && self.sync_pair_id && self.sync_pair_id !== initial.offer.syncPairId) {
    throw new Error('同步关系与该首次同步包不一致，请选择上次的原首次同步包')
  }
  const keyRef = await (runtime.storeKey ?? storePairingKey)(key, self.key_ref || undefined)
  await run(database, 'BEGIN TRANSACTION')
  try {
    await run(
      database,
      `UPDATE sync_nodes
       SET node_id = ?, sync_pair_id = ?, key_ref = ?, updated_at = ?
       WHERE node_id = ? AND role = 'self'`,
      [
        initial.offer.receiverNodeId,
        initial.offer.syncPairId,
        keyRef,
        now(),
        self.node_id
      ]
    )
    await upsertPeerSyncNode(database, {
      nodeId: initial.offer.authorityNodeId,
      syncPairId: initial.offer.syncPairId,
      displayName: initial.offer.authorityName
    })
    await writeSyncLocalState(database, 'pairing_status', 'paired')
    await writeSyncLocalState(database, 'baseline_role', 'receiver')
    await writeSyncLocalState(database, 'baseline_status', 'awaiting-baseline')
    await run(database, 'COMMIT')
  } catch (error) {
    await run(database, 'ROLLBACK').catch(() => undefined)
    throw error
  }

  const identity = await getLocalSyncIdentity(database)
  const read = await readBaselinePackageInWorker(initial.baselinePackage, key, identity)
  if (!read.ok) {
    throw new Error(read.decision.message || '首次同步数据包校验失败')
  }
  const payload = read.payload as unknown as UnifiedSyncPayload
  const chunks = payload.baselineChunks ?? (payload.baseline ? [payload.baseline] : [])
  if (payload.kind !== 'baseline' || !chunks.length) {
    throw new Error('首次同步数据包缺少完整基线')
  }
  // 历史页面等入口可能在启动同步初始化之后补建业务表；导入前必须补齐内部列。
  await ensureSyncUidColumns(database)
  const registrations = await listSyncableTableRegistrations(database)
  // 完整检查后才允许清空业务表；不能等到后面的分块才发现缺表或缺列。
  const registered = registrationMap(registrations)
  const columnsByTable = new Map<string, Set<string>>()
  for (const [index, chunk] of chunks.entries()) {
    if (chunk.chunkIndex !== index || chunk.chunkCount !== chunks.length || chunk.baselineId !== chunks[0].baselineId) {
      throw new Error('首次同步包内的基线分块不完整或顺序异常')
    }
    for (const tableName of [...(chunk.resetTables ?? []), ...(chunk.tableName ? [chunk.tableName] : [])]) {
      if (!registered.has(tableName)) throw new Error(`基线包含未登记的数据表：${tableName}；请确认两端均已升级并重启`)
      if (!columnsByTable.has(tableName)) {
        columnsByTable.set(tableName, new Set((await listSyncTableColumns(database, tableName)).map(column => column.name)))
      }
    }
    if (chunk.tableName) {
      const columns = columnsByTable.get(chunk.tableName)!
      for (const row of chunk.rows) {
        for (const column of [...Object.keys(row.payload.values), ...Object.keys(row.payload.references ?? {})]) {
          if (!columns.has(column)) throw new Error(`基线数据表 ${chunk.tableName} 缺少字段 ${column}；请确认两端均已升级并重启`)
        }
      }
    }
  }
  await writeSyncLocalState(database, 'baseline_error', '')
  let appliedChunks = 0
  for (const chunk of chunks) {
    const applied = await applyBaselineChunk(
      database,
      chunk,
      registrations,
      runtime.createBaselineBackup ?? createSyncBaselineBackup,
      payload.historyMonthStates as HistoryMonthSnapshot[] | undefined
    )
    if (applied === 'waiting') throw new Error('首次同步包内的基线分块顺序异常')
    if (applied === 'applied') appliedChunks++
  }
  await ensureSyncCaptureTriggers(database)
  await writeSyncLocalState(database, 'baseline_status', 'complete')
  // 首次同步包永久保留，导入成功后也不删除。
  return {
    ok: true,
    message: `首次同步完成，已恢复 ${appliedChunks} 个数据分块；以后使用“同步数据”进行增量同步。`,
    filePath,
    status: await getUnifiedSyncStatus(database)
  }
}

export async function performUnifiedSync(
  database: DatabaseConnection,
  runtime: UnifiedSyncRuntimeOverrides = {}
): Promise<UnifiedSyncRunResult> {
  assertDevelopmentExternalAction('统一同步')
  const startedAt = now()
  const runRow = await runWithLastId(
    database,
    `INSERT INTO sync_runs (started_at, status, message) VALUES (?, 'running', '')`,
    [startedAt]
  )
  const result = {
    receivedPackages: 0,
    receivedChanges: 0,
    skippedChanges: 0,
    sentPackages: 0,
    sentChanges: 0,
    conflicts: 0,
    failedPackages: 0,
    baselineChunksReceived: 0,
    baselineChunksSent: 0,
    deletedPackages: 0,
    warnings: [] as string[]
  }
  try {
    const statusBefore = await getUnifiedSyncStatus(database)
    if (!statusBefore.paired) throw new Error('尚未完成两端配对，请先在同步窗口完成配对')
    const folder = runtime.mediaFolder ?? (await getUnifiedSyncMediaFolder(database))
    const expired = await cleanupExpiredSyncPackages(folder)
    result.deletedPackages += expired.deleted
    result.warnings.push(...expired.warnings)
    const key = runtime.pairingKey ?? (await readPairingKey(database))
    const identity = await getLocalSyncIdentity(database)
    const peer = await getPeerSyncNode(database)
    if (!peer) throw new Error('未找到已配对的对端节点')
    const registrations = await listSyncableTableRegistrations(database)
    const files = (await readdir(folder))
      .filter(isUnifiedSyncPackageFileName)
      .sort()
    let importedAnything = false
    for (const fileName of files) {
      const filePath = join(folder, fileName)
      if (!existsSync(filePath)) continue
      let fileBytes: Buffer
      try {
        assertExternalFileForRead(filePath, '同步数据包', { maxFileBytes: MAX_SYNC_PACKAGE_BYTES })
        fileBytes = await readBoundedSyncFile(filePath, MAX_SYNC_PACKAGE_BYTES)
      } catch (error) {
        result.failedPackages++
        result.warnings.push(
          `${fileName}：${error instanceof Error ? error.message : String(error)}` +
          `${await quarantineNote(folder, fileName)}`
        )
        continue
      }
      const read = await readIncrementalPackageInWorker(fileBytes, key, identity)
      if (!read) continue
      if (!read.ok) {
        // loopback / wrong-target 是"这个包不归我处理"，对端还要用，必须原样留着。
        if (read.decision.reason === 'loopback' || read.decision.reason === 'wrong-target') continue
        result.failedPackages++
        result.warnings.push(
          `${fileName}：${read.decision.message || '同步包校验失败'}${await quarantineNote(folder, fileName)}`
        )
        continue
      }
      if (read.manifest.fromNodeId !== peer.node_id) {
        result.failedPackages++
        result.warnings.push(
          `${fileName}：发送节点不是已配对的对端，已拒收${await quarantineNote(folder, fileName)}`
        )
        continue
      }
      const payload = read.payload as unknown as UnifiedSyncPayload
      try {
        if (payload.kind === 'baseline') {
          const chunks = payload.baselineChunks ??
            (payload.baseline ? [payload.baseline] : [])
          if (!chunks.length) throw new Error('基线包缺少分块信息')
          let waiting = false
          for (const chunk of chunks) {
            const applied = await applyBaselineChunk(
              database,
              chunk,
              registrations,
              runtime.createBaselineBackup ?? createSyncBaselineBackup,
              payload.historyMonthStates as HistoryMonthSnapshot[] | undefined
            )
            if (applied === 'waiting') {
              waiting = true
              break
            }
            if (applied === 'applied') result.baselineChunksReceived++
          }
          if (waiting) {
            result.warnings.push(`${fileName}：基线分块顺序异常，暂缓导入`)
            continue
          }
        } else if (payload.kind === 'incremental') {
          const applied = await applyIncomingChanges(
            database,
            payload,
            registrations,
            read.manifest.fromNodeId
          )
          result.receivedChanges += applied.applied
          result.skippedChanges += applied.skipped
          result.conflicts += applied.conflicts
        } else {
          throw new Error('同步包载荷类型无效')
        }
        await updatePeerAcknowledgements(database, peer.node_id, read.manifest.ackCursors)
        result.receivedPackages++
        importedAnything = true
        try {
          await unlink(filePath)
          result.deletedPackages++
        } catch (unlinkError) {
          result.warnings.push(
            `${fileName} 已导入但清理摆渡包失败：${unlinkError instanceof Error ? unlinkError.message : String(unlinkError)}`
          )
        }
      } catch (error) {
        result.failedPackages++
        result.warnings.push(
          `${fileName}：${error instanceof Error ? error.message : String(error)}`
        )
      }
    }

    await clearAcknowledgedChangePayloads(database)
    const statusAfterImport = await getUnifiedSyncStatus(database)
    if (
      statusAfterImport.baselineRole === 'authority' &&
      statusAfterImport.baselineStatus === 'ready-to-export'
    ) {
      const baseline = await buildBaselinePackage(database, folder, key)
      result.baselineChunksSent = baseline.chunks
      result.sentPackages += baseline.packages
    } else if (
      statusAfterImport.baselineStatus === 'complete' ||
      statusAfterImport.baselineStatus === 'exported'
    ) {
      await activateUnifiedSyncCapture(database)
      const sent = await buildIncrementalPackage(database, folder, key, importedAnything)
      result.sentPackages += sent.packages
      result.sentChanges += sent.changes
    }
    result.deletedPackages += await cleanupAcknowledgedOwnPackages(database, folder)
    const message = [
      `接收 ${result.receivedChanges} 条`,
      `发送 ${result.sentChanges} 条`,
      result.baselineChunksSent ? `生成基线 ${result.baselineChunksSent} 包` : '',
      result.baselineChunksReceived ? `接收基线 ${result.baselineChunksReceived} 包` : '',
      result.conflicts ? `冲突 ${result.conflicts} 条` : '',
      result.failedPackages ? `失败包 ${result.failedPackages} 个` : '',
      result.deletedPackages ? `清理 ${result.deletedPackages} 个包` : ''
    ].filter(Boolean).join('，') || '没有需要同步的新数据'
    await run(
      database,
      `UPDATE sync_runs SET
         finished_at = ?, status = ?, received_packages = ?, received_changes = ?,
         sent_packages = ?, sent_changes = ?, conflict_count = ?, failed_packages = ?, message = ?
       WHERE id = ?`,
      [
        now(),
        result.failedPackages ? 'warning' : 'success',
        result.receivedPackages,
        result.receivedChanges,
        result.sentPackages,
        result.sentChanges,
        result.conflicts,
        result.failedPackages,
        message,
        runRow.lastId
      ]
    )
    return {
      ...result,
      message,
      status: await getUnifiedSyncStatus(database)
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    await run(
      database,
      `UPDATE sync_runs SET finished_at = ?, status = 'failed', message = ? WHERE id = ?`,
      [now(), message, runRow.lastId]
    )
    throw error
  }
}

export function runUnifiedSync(database: DatabaseConnection): Promise<UnifiedSyncRunResult> {
  assertDevelopmentExternalAction('统一同步')
  if (isSyncRebuildRequiredAfterRestore()) {
    return Promise.reject(new Error('本机恢复过旧备份，必须先在两台电脑上重建首次同步，并人工选择数据完整的一端作为基准端'))
  }
  if (initialImports.has(database)) return Promise.reject(new Error('正在导入首次同步包，请等待完成'))
  if (!activeRun) {
    activeRun = withExclusiveBusinessOperation('同步数据', async () => {
      return performUnifiedSync(database)
    }).finally(() => {
      activeRun = undefined
    })
  }
  return activeRun
}

export async function resetUnifiedSync(
  database: DatabaseConnection,
  runtime: { createRecoveryBackup?: () => Promise<string> } = {}
): Promise<UnifiedSyncStatus> {
  assertDevelopmentExternalAction('统一同步')
  return withExclusiveBusinessOperation('备份并重建同步', async () => {
    const backupPath = runtime.createRecoveryBackup
      ? await runtime.createRecoveryBackup()
      : (await (await import('../backup')).createBackup()).filePath
    if (!backupPath) throw new Error('未取得重建前备份，已停止重建')
    return resetUnifiedSyncAfterBackup(database, backupPath)
  })
}

async function resetUnifiedSyncAfterBackup(
  database: DatabaseConnection,
  backupPath: string
): Promise<UnifiedSyncStatus> {
  if (activeRun || initialImports.has(database)) throw new Error('当前正在同步，请等待同步完成后再重建首次同步')
  const incomplete = hasIncompleteInitialSync(database)
  const self = await ensureLocalSyncNode(database)
  await run(database, 'BEGIN TRANSACTION')
  try {
    await run(
      database,
      `INSERT INTO sync_runtime_flags (key, value) VALUES ('suppress_capture', '1')
       ON CONFLICT(key) DO UPDATE SET value = '1'`
    )
    await run(database, 'DELETE FROM sync_change_log')
    await run(database, 'DELETE FROM sync_peer_cursors')
    await run(database, 'DELETE FROM sync_received_changes')
    await run(database, 'DELETE FROM sync_conflicts')
    await run(database, 'DELETE FROM sync_record_revisions')
    await run(database, 'DELETE FROM sync_baseline_progress')
    await run(database, 'DELETE FROM sync_runs')
    await run(database, `DELETE FROM sync_nodes WHERE role = 'peer'`)
    await run(
      database,
      `UPDATE sync_nodes
       SET sync_pair_id = NULL,
           key_ref = NULL,
           last_sequence = 0,
           paired_at = NULL,
           updated_at = ?
       WHERE node_id = ? AND role = 'self'`,
      [now(), self.node_id]
    )
    await run(database, 'DELETE FROM sync_local_state')
    await writeSyncLocalState(database, 'last_reset_backup', backupPath)
    if (incomplete) {
      await writeSyncLocalState(database, 'baseline_role', 'receiver')
      await writeSyncLocalState(database, 'baseline_status', 'failed')
      await writeSyncLocalState(database, 'baseline_error', '首次同步尚未完成，重建后仍须导入完整同步包或恢复备份')
    }
    await run(database, 'DELETE FROM sync_runtime_flags')
    await run(
      database,
      `INSERT INTO sync_runtime_flags (key, value) VALUES ('suppress_capture', '1')`
    )
    await run(database, 'COMMIT')
  } catch (error) {
    await run(database, 'ROLLBACK').catch(() => undefined)
    throw error
  }
  clearSyncRebuildRequiredAfterRestore()
  return getUnifiedSyncStatus(database)
}

export async function initializeUnifiedSyncRuntime(
  database: DatabaseConnection
): Promise<void> {
  assertDevelopmentExternalAction('统一同步')
  await ensureSyncUidColumns(database)
  await ensureLocalSyncNode(database)
  await seedHistoryMonths(database)
  const status = await getUnifiedSyncStatus(database)
  if (!initialImports.has(database) && !activeRun && status.baselineRole === 'receiver' && status.baselineStatus === 'importing') {
    await writeSyncLocalState(database, 'baseline_status', 'failed')
    await writeSyncLocalState(database, 'baseline_error', '上次首次同步中断，请重新选择原首次同步包继续导入')
  }
  if (
    status.paired &&
    (
      status.baselineRole === 'authority' ||
      status.baselineStatus === 'complete'
    )
  ) {
    await activateUnifiedSyncCapture(database)
  }
}

export async function listUnifiedSyncConflicts(database: DatabaseConnection): Promise<UnifiedSyncConflict[]>
export async function listUnifiedSyncConflicts(database: DatabaseConnection, query: ConflictRead): Promise<Array<ConflictListItem | UnifiedSyncConflict>>
export async function listUnifiedSyncConflicts(
  database: DatabaseConnection, query?: ConflictRead
): Promise<Array<ConflictListItem | UnifiedSyncConflict>> {
  assertDevelopmentExternalAction('统一同步')
  return withExclusiveBusinessOperation('核对同步冲突', async () => {
    if (query === undefined) return listUnifiedSyncConflictsExclusive(database)
    if (query?.mode === 'detail' && Number.isSafeInteger(query.id) && query.id > 0) {
      return listUnifiedSyncConflictsExclusive(database, query.id)
    }
    if (query?.mode !== 'summary') throw new Error('无效的冲突查询')
    const cursor = query.before
    if (cursor !== undefined && (!Number.isSafeInteger(cursor?.id) || cursor.id <= 0 ||
        typeof cursor.createdAt !== 'string' || cursor.createdAt.length > 100)) throw new Error('无效的冲突分页位置')
    const rows = await all<{ id: number; table_name: string; created_at: string }>(database,
      `SELECT id, table_name, created_at FROM sync_conflicts WHERE status = 'open'
       ${cursor ? 'AND (created_at, id) < (?, ?)' : ''}
       ORDER BY created_at DESC, id DESC LIMIT 51`, cursor ? [cursor.createdAt, cursor.id] : [])
    return rows.map(row => ({ summaryOnly: true as const, id: row.id, tableName: row.table_name, createdAt: row.created_at }))
  })
}

async function listUnifiedSyncConflictsExclusive(
  database: DatabaseConnection, id?: number
): Promise<UnifiedSyncConflict[]> {
  const rows = await all<{
    id: number
    table_name: string
    sync_uid: string
    source_node_id: string
    sequence: number
    base_revision: number | null
    local_revision: number | null
    incoming_payload_json: string | null
    local_payload_json: string | null
    status: string
    created_at: string
  }>(
    database,
    `SELECT id, table_name, sync_uid, source_node_id, sequence, base_revision,
            local_revision, incoming_payload_json, local_payload_json, status, created_at
     FROM sync_conflicts
     WHERE status = 'open' ${id === undefined ? '' : 'AND id = ?'}
     ORDER BY created_at DESC, id DESC`,
    id === undefined ? [] : [id]
  )
  const registrations = await listSyncableTableRegistrations(database).catch(() => [])
  const byName = registrationMap(registrations)
  const syncTableNames = new Set(byName.keys())
  return Promise.all(rows.map(async (row) => {
    const incoming = parseJsonObject(row.incoming_payload_json)
    const incomingPayload = incoming.payload && typeof incoming.payload === 'object'
      ? incoming.payload as Record<string, unknown>
      : {}
    const peerMonth = incomingPayload.historyMonth as HistoryMonthSnapshot | undefined
    const month = peerMonth ? historyConflictView(await refreshHistoryConflict(database, row.id, peerMonth), peerMonth) : undefined
    let localValues: Record<string, unknown> = {}
    let localRevision = row.local_revision ?? 0
    if (!peerMonth) {
      const storedMeta = stripConflictMetaPayload(row.local_payload_json)
      const registration = byName.get(row.table_name)
      if (registration) {
        const live = await findConflictLocalRow(
          database,
          registration,
          row.sync_uid,
          storedMeta.localSyncUid,
          incomingPayload.values && typeof incomingPayload.values === 'object'
            ? incomingPayload.values as Record<string, unknown>
            : undefined,
          syncTableNames
        )
        localValues = live.payload?.values ?? {}
        localRevision = live.revision
        const nextLocalJson = encodeConflictLocalPayload(live.payload, live.localSyncUid, row.sync_uid)
        await run(
          database,
          `UPDATE sync_conflicts SET local_payload_json = ?, local_revision = ? WHERE id = ? AND status = 'open'`,
          [nextLocalJson, localRevision, row.id]
        )
      } else {
        localValues = storedMeta.payload?.values ?? {}
      }
    }
    return {
      ...(month ? { historyMonth: month } : {}),
      id: row.id,
      tableName: row.table_name,
      syncUid: row.sync_uid,
      sourceNodeId: row.source_node_id,
      sequence: row.sequence,
      baseRevision: row.base_revision ?? 0,
      localRevision,
      status: row.status,
      createdAt: row.created_at,
      incomingOperation: incoming.operation === 'delete'
        ? 'delete' as const
        : incoming.operation === 'insert'
          ? 'insert' as const
          : 'update' as const,
      localValues,
      incomingValues: incomingPayload.values && typeof incomingPayload.values === 'object'
        ? incomingPayload.values as Record<string, unknown>
        : {}
    }
  }))
}

export async function resolveUnifiedSyncConflict(
  database: DatabaseConnection,
  conflictId: number,
  decision: 'keep-local' | 'take-peer'
): Promise<void> {
  assertDevelopmentExternalAction('统一同步')
  return withExclusiveBusinessOperation('处理同步冲突', async () => {
    const conflict = await get<{
      id: number
      table_name: string
      sync_uid: string
      incoming_payload_json: string | null
      local_payload_json: string | null
      local_revision: number | null
      status: string
    }>(
      database,
      `SELECT id, table_name, sync_uid, incoming_payload_json, local_payload_json, local_revision, status
       FROM sync_conflicts WHERE id = ?`,
      [conflictId]
    )
    if (!conflict || conflict.status !== 'open') throw new Error('同步冲突不存在或已经处理')
    const parsed = parseJsonObject(conflict.incoming_payload_json)
    if ((parsed.payload as Record<string, unknown> | undefined)?.historyMonth) {
      await run(database, 'BEGIN TRANSACTION')
      try {
        await setSyncCaptureSuppressed(database, true)
        await resolveHistoryMonth(database, conflictId, decision)
        await setSyncCaptureSuppressed(database, false)
        await run(database, 'COMMIT')
      } catch (error) {
        await run(database, 'ROLLBACK').catch(() => undefined)
        await setSyncCaptureSuppressed(database, false).catch(() => undefined)
        throw error
      }
      return
    }
    if (['history_salary_periods', 'history_salary_records'].includes(conflict.table_name)) {
      throw new Error('历史工资必须按整月核对，不能逐行选择。请保留两端备份，确定完整基准后重建首次同步。')
    }
    const change = parseJsonObject(conflict.incoming_payload_json) as unknown as SyncChange
    const storedMeta = stripConflictMetaPayload(conflict.local_payload_json)
    const registrations = await listSyncableTableRegistrations(database)
    const registration = registrationMap(registrations).get(conflict.table_name)
    if (!registration) {
      const deprecatedRow = await get<{ deprecated: number }>(
        database,
        `SELECT deprecated FROM sync_table_registry WHERE table_name = ? LIMIT 1`,
        [conflict.table_name]
      ).catch(() => undefined)
      if (!deprecatedRow || Number(deprecatedRow.deprecated) !== 1) {
        throw new Error(`冲突数据表不在同步范围：${conflict.table_name}`)
      }
      await run(database, 'BEGIN TRANSACTION')
      try {
        await setSyncCaptureSuppressed(database, true)
        const self = await ensureLocalSyncNode(database)
        await run(
          database,
          `UPDATE sync_change_log SET voided = 1
           WHERE node_id = ? AND table_name = ? AND sync_uid = ? AND voided = 0`,
          [self.node_id, conflict.table_name, conflict.sync_uid]
        )
        if (storedMeta.localSyncUid && storedMeta.localSyncUid !== conflict.sync_uid) {
          await run(
            database,
            `UPDATE sync_change_log SET voided = 1
             WHERE node_id = ? AND table_name = ? AND sync_uid = ? AND voided = 0`,
            [self.node_id, conflict.table_name, storedMeta.localSyncUid]
          )
        }
        await run(
          database,
          `UPDATE sync_conflicts SET status = ?, resolved_at = ? WHERE id = ? AND status = 'open'`,
          [decision === 'take-peer' ? 'took-peer' : 'kept-local', now(), conflictId]
        )
        await setSyncCaptureSuppressed(database, false)
        await run(database, 'COMMIT')
      } catch (error) {
        await run(database, 'ROLLBACK').catch(() => undefined)
        await setSyncCaptureSuppressed(database, false).catch(() => undefined)
        throw error
      }
      return
    }
    const syncTableNames = new Set(registrations.map((item) => item.tableName))
    const incomingValues = change.payload && typeof change.payload === 'object' && 'values' in change.payload
      ? (change.payload as unknown as SyncRowPayload).values
      : undefined
    let staleLocalSnapshot: { json: string; revision: number } | null = null

    await run(database, 'BEGIN TRANSACTION')
    try {
      await setSyncCaptureSuppressed(database, true)
      const currentConflict = await get<{ status: string }>(
        database,
        `SELECT status FROM sync_conflicts WHERE id = ?`,
        [conflictId]
      )
      if (!currentConflict || currentConflict.status !== 'open') {
        throw new Error('同步冲突不存在或已经处理')
      }
      const liveLocal = await findConflictLocalRow(
        database,
        registration,
        conflict.sync_uid,
        storedMeta.localSyncUid,
        incomingValues,
        syncTableNames
      )
      const liveHash = canonicalizeForHash(liveLocal.payload ?? null)
      const shownHash = canonicalizeForHash(storedMeta.payload ?? null)
      const hasShownSnapshot = storedMeta.payload !== null || Boolean(storedMeta.explicitDeleted)
      const localChanged = liveLocal.revision !== (conflict.local_revision ?? 0) ||
        (hasShownSnapshot && liveHash !== shownHash)
      if (localChanged) {
        staleLocalSnapshot = {
          json: encodeConflictLocalPayload(liveLocal.payload, liveLocal.localSyncUid, conflict.sync_uid),
          revision: liveLocal.revision
        }
        throw new Error('本机记录在核对期间已发生变化，请刷新冲突列表核对最新差异后再确认')
      }
      const self = await ensureLocalSyncNode(database)
      await run(
        database,
        `UPDATE sync_change_log
         SET voided = 1
         WHERE node_id = ? AND table_name = ? AND sync_uid = ? AND voided = 0`,
        [self.node_id, conflict.table_name, conflict.sync_uid]
      )
      if (liveLocal.localSyncUid && liveLocal.localSyncUid !== conflict.sync_uid) {
        await run(
          database,
          `UPDATE sync_change_log
           SET voided = 1
           WHERE node_id = ? AND table_name = ? AND sync_uid = ? AND voided = 0`,
          [self.node_id, conflict.table_name, liveLocal.localSyncUid]
        )
        await run(
          database,
          `DELETE FROM sync_record_revisions WHERE table_name = ? AND sync_uid = ?`,
          [conflict.table_name, liveLocal.localSyncUid]
        )
      }
      if (decision === 'take-peer') {
        // 「采用对方」是另一条写入路径，同样要补做本机报表失效，否则工资换成了对方的，
        // 按本机旧数据生成的报表还显示有效、还能推送。
        const salaryPeriods = new SyncSalaryPeriodCollector()
        await salaryPeriods.note(database, conflict.table_name, conflict.sync_uid)
        if (liveLocal.rowid !== null && liveLocal.localSyncUid !== conflict.sync_uid) {
          await run(
            database,
            `DELETE FROM ${quoteIdentifier(conflict.table_name)} WHERE rowid = ?`,
            [liveLocal.rowid]
          )
        }
        if (change.operation === 'delete') {
          await deleteIncomingRow(database, conflict.table_name, conflict.sync_uid)
        } else {
          await upsertIncomingRow(
            database,
            registration,
            conflict.sync_uid,
            change.payload as unknown as SyncRowPayload
          )
          await salaryPeriods.note(database, conflict.table_name, conflict.sync_uid)
          salaryPeriods.noteRun(conflict.table_name, conflict.sync_uid)
        }
        await salaryPeriods.flush(database)
        const adoptedPayload = change.operation === 'delete'
          ? undefined
          : await serializeSyncRow(database, registration, conflict.sync_uid, syncTableNames)
        const baseRevision = Math.max(1, Number(change.newRevision) || 1)
        const nextRevision = Math.max(1, liveLocal.revision, baseRevision) + 1
        await run(
          database,
          `UPDATE sync_nodes SET last_sequence = last_sequence + 1, updated_at = ?
           WHERE node_id = ? AND role = 'self'`,
          [now(), self.node_id]
        )
        const sequence = (await get<{ last_sequence: number }>(
          database,
          `SELECT last_sequence FROM sync_nodes WHERE node_id = ?`,
          [self.node_id]
        ))?.last_sequence
        if (!sequence) throw new Error('无法分配冲突处理变更序号')
        const operation: SyncOperation = adoptedPayload ? 'update' : 'delete'
        const contentHash = adoptedPayload
          ? sha256Hex(Buffer.from(canonicalizeForHash(adoptedPayload), 'utf-8'))
          : ''
        await run(
          database,
          `INSERT INTO sync_change_log
             (node_id, sequence, table_name, sync_uid, operation, base_revision,
              new_revision, content_hash, changed_at, payload_json, voided)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 0)`,
          [
            self.node_id,
            sequence,
            conflict.table_name,
            conflict.sync_uid,
            operation,
            baseRevision,
            nextRevision,
            contentHash,
            now()
          ]
        )
        await run(
          database,
          `INSERT INTO sync_record_revisions
             (table_name, sync_uid, revision, content_hash, deleted, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(table_name, sync_uid) DO UPDATE SET
             revision = excluded.revision,
             content_hash = excluded.content_hash,
             deleted = excluded.deleted,
             updated_at = excluded.updated_at`,
          [
            conflict.table_name,
            conflict.sync_uid,
            nextRevision,
            contentHash,
            adoptedPayload ? 0 : 1,
            now()
          ]
        )
        await supersedeMatchingOpenConflicts(
          database,
          conflict.table_name,
          [conflict.sync_uid, liveLocal.localSyncUid],
          conflictId
        )
        await run(
          database,
          `UPDATE sync_conflicts SET status = 'took-peer', resolved_at = ? WHERE id = ?`,
          [now(), conflictId]
        )
      } else {
        if (liveLocal.rowid !== null && liveLocal.localSyncUid !== conflict.sync_uid) {
          await run(
            database,
            `UPDATE ${quoteIdentifier(conflict.table_name)} SET sync_uid = ? WHERE rowid = ?`,
            [conflict.sync_uid, liveLocal.rowid]
          )
        }
        const currentPayload = await serializeSyncRow(
          database,
          registration,
          conflict.sync_uid,
          syncTableNames
        )
        const baseRevision = Math.max(1, Number(change.newRevision) || 1)
        const nextRevision = Math.max(1, liveLocal.revision, baseRevision) + 1
        await run(
          database,
          `UPDATE sync_nodes SET last_sequence = last_sequence + 1, updated_at = ?
           WHERE node_id = ? AND role = 'self'`,
          [now(), self.node_id]
        )
        const sequence = (await get<{ last_sequence: number }>(
          database,
          `SELECT last_sequence FROM sync_nodes WHERE node_id = ?`,
          [self.node_id]
        ))?.last_sequence
        if (!sequence) throw new Error('无法分配冲突处理变更序号')
        const operation: SyncOperation = currentPayload ? 'update' : 'delete'
        const contentHash = currentPayload
          ? sha256Hex(Buffer.from(canonicalizeForHash(currentPayload), 'utf-8'))
          : ''
        await run(
          database,
          `INSERT INTO sync_change_log
             (node_id, sequence, table_name, sync_uid, operation, base_revision,
              new_revision, content_hash, changed_at, payload_json, voided)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 0)`,
          [
            self.node_id,
            sequence,
            conflict.table_name,
            conflict.sync_uid,
            operation,
            baseRevision,
            nextRevision,
            contentHash,
            now()
          ]
        )
        await run(
          database,
          `INSERT INTO sync_record_revisions
             (table_name, sync_uid, revision, content_hash, deleted, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(table_name, sync_uid) DO UPDATE SET
             revision = excluded.revision,
             content_hash = excluded.content_hash,
             deleted = excluded.deleted,
             updated_at = excluded.updated_at`,
          [
            conflict.table_name,
            conflict.sync_uid,
            nextRevision,
            contentHash,
            currentPayload ? 0 : 1,
            now()
          ]
        )
        await supersedeMatchingOpenConflicts(
          database,
          conflict.table_name,
          [conflict.sync_uid, liveLocal.localSyncUid],
          conflictId
        )
        await run(
          database,
          `UPDATE sync_conflicts SET status = 'kept-local', resolved_at = ? WHERE id = ?`,
          [now(), conflictId]
        )
      }
      await setSyncCaptureSuppressed(database, false)
      await run(database, 'COMMIT')
    } catch (error) {
      await run(database, 'ROLLBACK').catch(() => undefined)
      await setSyncCaptureSuppressed(database, false).catch(() => undefined)
      if (staleLocalSnapshot) {
        await run(
          database,
          `UPDATE sync_conflicts SET local_payload_json = ?, local_revision = ? WHERE id = ? AND status = 'open'`,
          [staleLocalSnapshot.json, staleLocalSnapshot.revision, conflictId]
        ).catch(() => undefined)
      }
      throw error
    }
    if (decision === 'take-peer') {
      await refreshPersonnelStatusesAfterSync(database, new Set([conflict.table_name]))
    }
  })
}
