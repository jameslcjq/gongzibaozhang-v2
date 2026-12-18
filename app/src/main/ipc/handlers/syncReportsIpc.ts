import type {
  BackupSummary,
  FullBackupSummary,
  LookupFailureEntry,
  TownshipIdCardFillResult
} from '../../../shared/types'
import type { IpcMain } from 'electron'
import type { LookupFailureQuery } from '../../services/lookupFailureQueries'
import { fillTownshipIdCardsByHrName } from '../../services/townshipHrSync'
import { createFullBackup, listFullBackups, scheduleFullBackupRestore } from '../../services/backup'
import { listLookupFailures } from '../../services/lookupFailureQueries'

// 乡镇身份证补全/备份/存档查询（从 appApi.ts 抽出）
export function registerSyncReportsIpc(ipcMain: Pick<IpcMain, 'handle'>): void {
  ipcMain.handle(
    'township-sync:fill-id-cards',
    (): Promise<TownshipIdCardFillResult> => fillTownshipIdCardsByHrName()
  )

  ipcMain.handle('backup:list-full', (): BackupSummary[] => listFullBackups())
  ipcMain.handle('backup:create-full', (): Promise<FullBackupSummary | null> => createFullBackup())
  ipcMain.handle(
    'backup:restore-full',
    (_event, fileName?: string): Promise<FullBackupSummary | null> => scheduleFullBackupRestore(fileName)
  )

  ipcMain.handle(
    'archive:list-lookup-failures',
    (_event, query: LookupFailureQuery = {}): Promise<{
      total: number
      rows: LookupFailureEntry[]
    }> => listLookupFailures(query)
  )
}
