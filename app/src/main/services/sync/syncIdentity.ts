import { assertDevelopmentExternalAction } from '../../config/developmentIsolation'
import { app, dialog, safeStorage } from 'electron'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { basename, join, normalize } from 'node:path'
import { get, run, type DatabaseConnection } from '../../db/connection'
import { appDisplayName, getDataPath } from '../../config/paths'
import {
  SYNC_PROTOCOL_VERSION,
  SYNC_SCHEMA_VERSION,
  type LocalSyncIdentity
} from '../../../shared/sync/protocol'
import {
  type SyncBaselineRole,
  type SyncBaselineStatus,
  type UnifiedSyncStatus
} from '../../../shared/sync/runtime'
import { isSyncRebuildRequiredAfterRestore } from '../restoreMarker'

const KEY_DIR = getDataPath('sync', 'keys')
const MEDIA_SETTING_KEY = 'unified_sync_media_path'
const MEDIA_DIR_NAME = '老九数据同步'
const MEDIA_MARKER_NAME = 'laojiu-sync.json'

type SyncNodeRow = {
  node_id: string
  role: 'self' | 'peer'
  sync_pair_id: string | null
  display_name: string | null
  key_ref: string | null
}

export async function readSyncLocalState(
  database: DatabaseConnection,
  key: string
): Promise<string> {
  return (await get<{ value: string | null }>(
    database,
    `SELECT value FROM sync_local_state WHERE key = ?`,
    [key]
  ))?.value ?? ''
}

export async function writeSyncLocalState(
  database: DatabaseConnection,
  key: string,
  value: string
): Promise<void> {
  await run(
    database,
    `INSERT INTO sync_local_state (key, value, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    [key, value, new Date().toISOString()]
  )
}

export async function ensureLocalSyncNode(database: DatabaseConnection): Promise<SyncNodeRow> {
  assertDevelopmentExternalAction('同步身份')
  const existing = await get<SyncNodeRow>(
    database,
    `SELECT node_id, role, sync_pair_id, display_name, key_ref
     FROM sync_nodes WHERE role = 'self' LIMIT 1`
  )
  if (existing) return existing
  const nodeId = randomUUID()
  await run(
    database,
    `INSERT INTO sync_nodes
       (node_id, role, display_name, last_sequence, created_at, updated_at)
     VALUES (?, 'self', ?, 0, ?, ?)`,
    [nodeId, appDisplayName, new Date().toISOString(), new Date().toISOString()]
  )
  return {
    node_id: nodeId,
    role: 'self',
    sync_pair_id: null,
    display_name: appDisplayName,
    key_ref: null
  }
}

export async function getPeerSyncNode(database: DatabaseConnection): Promise<SyncNodeRow | undefined> {
  return get<SyncNodeRow>(
    database,
    `SELECT node_id, role, sync_pair_id, display_name, key_ref
     FROM sync_nodes WHERE role = 'peer' LIMIT 1`
  )
}

export async function upsertPeerSyncNode(
  database: DatabaseConnection,
  peer: { nodeId: string; syncPairId: string; displayName: string }
): Promise<void> {
  const timestamp = new Date().toISOString()
  await run(
    database,
    `INSERT INTO sync_nodes
       (node_id, role, sync_pair_id, display_name, paired_at, created_at, updated_at)
     VALUES (?, 'peer', ?, ?, ?, ?, ?)
     ON CONFLICT(node_id) DO UPDATE SET
       sync_pair_id = excluded.sync_pair_id,
       display_name = excluded.display_name,
       paired_at = excluded.paired_at,
       updated_at = excluded.updated_at`,
    [peer.nodeId, peer.syncPairId, peer.displayName, timestamp, timestamp, timestamp]
  )
}

export async function storePairingKey(
  key: Buffer,
  keyRef: string = randomUUID()
): Promise<string> {
  assertDevelopmentExternalAction('统一同步')
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('当前系统保险柜不可用，无法安全保存同步配对密钥')
  }
  await mkdir(KEY_DIR, { recursive: true })
  const encrypted = safeStorage.encryptString(key.toString('base64'))
  await writeFile(join(KEY_DIR, `${keyRef}.key`), encrypted)
  return keyRef
}

export async function readPairingKey(database: DatabaseConnection): Promise<Buffer> {
  const self = await ensureLocalSyncNode(database)
  if (!self.key_ref) throw new Error('本机尚未保存同步配对密钥，请重新完成配对')
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('当前系统保险柜不可用，无法读取同步配对密钥')
  }
  const encrypted = await readFile(join(KEY_DIR, `${self.key_ref}.key`))
  const key = Buffer.from(safeStorage.decryptString(encrypted), 'base64')
  if (key.length !== 32) throw new Error('同步配对密钥损坏，请重新完成配对')
  return key
}

function normalizeMediaRoot(selectedPath: string): string {
  const normalized = normalize(selectedPath)
  return basename(normalized).toLowerCase() === MEDIA_DIR_NAME.toLowerCase()
    ? normalized
    : join(normalized, MEDIA_DIR_NAME)
}

export async function chooseUnifiedSyncMedia(
  database: DatabaseConnection
): Promise<UnifiedSyncStatus> {
  assertDevelopmentExternalAction('统一同步')
  const result = await dialog.showOpenDialog({
    title: '选择摆渡盘或摆渡目录',
    properties: ['openDirectory', 'createDirectory'],
    buttonLabel: '使用此目录'
  })
  if (result.canceled || !result.filePaths[0]) return getUnifiedSyncStatus(database)
  const root = normalizeMediaRoot(result.filePaths[0])
  await mkdir(root, { recursive: true })
  const self = await ensureLocalSyncNode(database)
  await writeFile(
    join(root, MEDIA_MARKER_NAME),
    JSON.stringify(
      {
        format: 'laojiu.unified-sync.media',
        version: 1,
        displayName: '老九工资报账统一同步',
        configuredByNodeId: self.node_id,
        updatedAt: new Date().toISOString()
      },
      null,
      2
    ),
    'utf-8'
  )
  await run(
    database,
    `INSERT INTO app_settings (key, value, updated_at)
     VALUES (?, ?, CURRENT_TIMESTAMP)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`,
    [MEDIA_SETTING_KEY, root]
  )
  return getUnifiedSyncStatus(database)
}

export async function getUnifiedSyncMediaFolder(
  database: DatabaseConnection,
  requireExisting = true
): Promise<string> {
  assertDevelopmentExternalAction('统一同步')
  const row = await get<{ value: string | null }>(
    database,
    `SELECT value FROM app_settings WHERE key = ?`,
    [MEDIA_SETTING_KEY]
  )
  const root = row?.value ? normalize(row.value) : ''
  if (!root || (requireExisting && !existsSync(root))) {
    throw new Error('尚未选择可用的摆渡盘目录，请先在同步窗口中选择')
  }
  const self = await ensureLocalSyncNode(database)
  if (!self.sync_pair_id) throw new Error('尚未完成同步配对')
  const folder = join(root, self.sync_pair_id)
  await mkdir(folder, { recursive: true })
  return folder
}

export async function getLocalSyncIdentity(
  database: DatabaseConnection
): Promise<LocalSyncIdentity> {
  assertDevelopmentExternalAction('统一同步')
  const self = await ensureLocalSyncNode(database)
  if (!self.sync_pair_id) throw new Error('尚未完成同步配对')
  return {
    protocolVersion: SYNC_PROTOCOL_VERSION,
    schemaVersion: SYNC_SCHEMA_VERSION,
    appVersion: app.getVersion(),
    syncPairId: self.sync_pair_id,
    nodeId: self.node_id
  }
}

export async function getUnifiedSyncStatus(
  database: DatabaseConnection
): Promise<UnifiedSyncStatus> {
  assertDevelopmentExternalAction('统一同步')
  const self = await ensureLocalSyncNode(database)
  const peer = await getPeerSyncNode(database)
  const pairingStatus = await readSyncLocalState(database, 'pairing_status')
  const baselineRoleText = await readSyncLocalState(database, 'baseline_role')
  const baselineStatusText = await readSyncLocalState(database, 'baseline_status')
  const media = await get<{ value: string | null }>(
    database,
    `SELECT value FROM app_settings WHERE key = ?`,
    [MEDIA_SETTING_KEY]
  )
  const ackCursor = peer
    ? (await get<{ cursor: number }>(
        database,
        `SELECT cursor FROM sync_peer_cursors
         WHERE peer_node_id = ? AND source_node_id = ?`,
        [peer.node_id, self.node_id]
      ))?.cursor ?? 0
    : 0
  const pending = await get<{ count: number }>(
    database,
    `SELECT COUNT(*) AS count FROM sync_change_log
     WHERE node_id = ? AND sequence > ? AND voided = 0`,
    [self.node_id, ackCursor]
  )
  const conflicts = await get<{ count: number }>(
    database,
    `SELECT COUNT(*) AS count FROM sync_conflicts WHERE status = 'open'`
  )
  const lastRun = await get<{ finished_at: string | null; message: string | null }>(
    database,
    `SELECT finished_at, message FROM sync_runs
     WHERE status <> 'running'
     ORDER BY id DESC LIMIT 1`
  )
  const paired = Boolean(
    peer &&
    self.sync_pair_id &&
    peer.sync_pair_id === self.sync_pair_id &&
    pairingStatus === 'paired'
  )
  const role = baselineRoleText === 'authority' || baselineRoleText === 'receiver'
    ? baselineRoleText as SyncBaselineRole
    : undefined
  const fallbackStatus: SyncBaselineStatus = paired
    ? role === 'receiver'
      ? 'awaiting-baseline'
      : 'ready-to-export'
    : 'not-paired'
  const allowedStatuses = new Set<SyncBaselineStatus>([
    'not-paired',
    'ready-to-export',
    'awaiting-baseline',
    'exported',
    'importing',
    'failed',
    'complete'
  ])
  return {
    paired,
    restoreRebuildRequired: isSyncRebuildRequiredAfterRestore(),
    selfNodeId: self.node_id,
    peerNodeId: peer?.node_id,
    syncPairId: self.sync_pair_id ?? undefined,
    baselineRole: role,
    baselineError: await readSyncLocalState(database, 'baseline_error') || undefined,
    lastResetBackupPath: await readSyncLocalState(database, 'last_reset_backup') || undefined,
    baselineStatus: allowedStatuses.has(baselineStatusText as SyncBaselineStatus)
      ? baselineStatusText as SyncBaselineStatus
      : fallbackStatus,
    mediaPath: media?.value || undefined,
    pendingChanges: Number(pending?.count) || 0,
    openConflicts: Number(conflicts?.count) || 0,
    lastSyncAt: lastRun?.finished_at || undefined,
    lastSyncMessage: lastRun?.message || undefined
  }
}
