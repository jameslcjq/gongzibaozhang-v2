import type { SyncChange } from './changeLog'

export type SyncBaselineRole = 'authority' | 'receiver'
export type SyncBaselineStatus =
  | 'not-paired'
  | 'ready-to-export'
  | 'awaiting-baseline'
  | 'exported'
  | 'importing'
  | 'failed'
  | 'complete'

export interface SyncInitialOffer {
  format: 'laojiu.unified-sync.initial'
  version: 1
  appVersion: string
  protocolVersion: number
  schemaVersion: number
  syncPairId: string
  authorityNodeId: string
  authorityName: string
  receiverNodeId: string
  keyBase64: string
  createdAt: string
}

export interface SyncForeignReference {
  tableName: string
  syncUid: string
}

export interface SyncRowPayload {
  values: Record<string, unknown>
  references?: Record<string, SyncForeignReference>
}

export interface SyncBaselineRow {
  syncUid: string
  revision: number
  payload: SyncRowPayload
}

export interface SyncBaselineChunk {
  baselineId: string
  chunkIndex: number
  chunkCount: number
  tableName?: string
  rows: SyncBaselineRow[]
  resetTables?: string[]
}

export interface UnifiedSyncPayload {
  kind: 'baseline' | 'incremental'
  changes: SyncChange[]
  voidedSequences?: number[]
  baseline?: SyncBaselineChunk
  baselineChunks?: SyncBaselineChunk[]
  [extra: string]: unknown
}

export interface UnifiedSyncStatus {
  paired: boolean
  restoreRebuildRequired?: boolean
  selfNodeId: string
  peerNodeId?: string
  syncPairId?: string
  baselineRole?: SyncBaselineRole
  baselineStatus: SyncBaselineStatus
  baselineError?: string
  mediaPath?: string
  pendingChanges: number
  openConflicts: number
  lastSyncAt?: string
  lastSyncMessage?: string
  lastResetBackupPath?: string
}

export interface SyncInitialActionResult {
  ok: boolean
  canceled?: boolean
  message: string
  filePath?: string
  responsePath?: string
  status: UnifiedSyncStatus
}

export interface UnifiedSyncRunResult {
  receivedPackages: number
  receivedChanges: number
  skippedChanges: number
  sentPackages: number
  sentChanges: number
  conflicts: number
  failedPackages: number
  baselineChunksReceived: number
  baselineChunksSent: number
  deletedPackages: number
  warnings: string[]
  message: string
  status: UnifiedSyncStatus
}

export type ConflictCursor = { createdAt: string; id: number }
export type ConflictRead = { mode: 'summary'; before?: ConflictCursor } | { mode: 'detail'; id: number }
export type ConflictListItem = Pick<UnifiedSyncConflict, 'id' | 'tableName' | 'createdAt'> & { summaryOnly: true }

export interface UnifiedSyncConflict {
  summaryOnly?: false
  historyMonth?: { label: string; localCount: number; peerCount: number; localDeleted: boolean; peerDeleted: boolean; localActualPay: string | null; peerActualPay: string | null; differences: Array<{ person: string; field: string; local: string; peer: string }> }
  id: number
  tableName: string
  syncUid: string
  sourceNodeId: string
  sequence: number
  baseRevision: number
  localRevision: number
  status: string
  createdAt: string
  incomingOperation: 'insert' | 'update' | 'delete'
  localValues: Record<string, unknown>
  incomingValues: Record<string, unknown>
}
