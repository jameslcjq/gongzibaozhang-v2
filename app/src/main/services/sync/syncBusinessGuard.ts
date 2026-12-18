import type { DatabaseConnection } from '../../db/connection'
import { ImportDeferredError } from '../importDeferred'

export const initialSyncRecoveryChannels = new Set([
  'auth:get-session', 'auth:login', 'auth:logout', 'app:get-version', 'app:list-workflows', 'app-log:append',
  'backup:create-full', 'backup:list-full', 'backup:restore-full',
  'sync:get-status', 'sync:get-auto-settings', 'sync:set-auto-settings', 'sync:choose-media',
  'sync:import-initial-package', 'sync:reset',
  'unit-settings:get', 'unit-settings:lock-state'
])

export function hasIncompleteInitialSync(database: DatabaseConnection): boolean {
  if (!database.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='sync_local_state'").get()) return false
  const values = database.prepare("SELECT key,value FROM sync_local_state WHERE key IN ('baseline_role','baseline_status')").all() as Array<{ key: string; value: string }>
  const state = new Map(values.map(row => [row.key, row.value]))
  return state.get('baseline_role') === 'receiver' && state.get('baseline_status') !== 'complete'
}

export function assertInitialSyncComplete(database: DatabaseConnection): void {
  if (hasIncompleteInitialSync(database)) throw new ImportDeferredError('首次同步尚未完成，业务数据不完整；请先继续导入完整同步包或恢复备份，暂不能查看、修改或生成业务数据')
}

export async function assertIpcInitialSyncReady(channel: string): Promise<void> {
  if (initialSyncRecoveryChannels.has(channel) || channel.startsWith('license:')) return
  const { getDatabase } = await import('../../db/connection')
  assertInitialSyncComplete(await getDatabase())
}
