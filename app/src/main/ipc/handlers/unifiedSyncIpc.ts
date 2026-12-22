import type { IpcMain } from 'electron'
import { getDatabase } from '../../db/connection'
import {
  chooseUnifiedSyncMedia,
  getUnifiedSyncStatus
} from '../../services/sync/syncIdentity'
import {
  createUnifiedSyncInitialPackage,
  importUnifiedSyncInitialPackage,
  initializeUnifiedSyncRuntime,
  listUnifiedSyncConflicts,
  resetUnifiedSync,
  resolveUnifiedSyncConflict,
  runUnifiedSync
} from '../../services/sync/syncEngine'

export function registerUnifiedSyncIpc(ipcMain: Pick<IpcMain, 'handle'>): void {
  ipcMain.handle('sync:get-status', async () => {
    return getUnifiedSyncStatus(await getDatabase())
  })
  ipcMain.handle('sync:create-initial-package', async () => {
    const database = await getDatabase()
    const result = await createUnifiedSyncInitialPackage(database)
    await initializeUnifiedSyncRuntime(database)
    return result
  })
  ipcMain.handle('sync:import-initial-package', async () => {
    const database = await getDatabase()
    const result = await importUnifiedSyncInitialPackage(database)
    await initializeUnifiedSyncRuntime(database)
    return result
  })
  ipcMain.handle('sync:choose-media', async () => {
    return chooseUnifiedSyncMedia(await getDatabase())
  })
  ipcMain.handle('sync:run', async () => {
    return runUnifiedSync(await getDatabase())
  })
  ipcMain.handle('sync:reset', async () => {
    return resetUnifiedSync(await getDatabase())
  })
  ipcMain.handle('sync:list-conflicts', async (_event, query) => {
    const db = await getDatabase()
    return query === undefined ? listUnifiedSyncConflicts(db) : listUnifiedSyncConflicts(db, query)
  })
  ipcMain.handle(
    'sync:resolve-conflict',
    async (_event, conflictId: number, decision: 'keep-local' | 'take-peer') => {
      const database = await getDatabase()
      await resolveUnifiedSyncConflict(database, conflictId, decision)
      return getUnifiedSyncStatus(database)
    }
  )
}
