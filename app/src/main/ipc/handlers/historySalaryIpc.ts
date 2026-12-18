import type { IpcMain } from 'electron'
import {
  clearAllHistorySalary,
  listHistorySalaryPeriods,
  queryHistorySalaryRecords,
  readHistorySalaryRawValues
} from '../../services/historySalary'
import { resyncHistorySalaryPeriod, syncMissingHistorySalary } from '../../integration/historySalaryPortal'
import { importHistorySalaryFiles } from '../../services/historySalaryFileImport'
import type { HistorySalaryPeriod, HistorySalaryRecordQuery } from '../../../shared/historySalary'

// 历史工资信息表（按月档案）的读写接口。
// 原名 historyBudgetCompareIpc：它当初是为「更新预算」的期间选择器建的，
// 预算模块 2026-09-19 删除后只剩历史工资这一摊，随之更名。
export function registerHistorySalaryIpc(ipcMain: Pick<IpcMain, 'handle'>): void {
  ipcMain.handle('history-salary:list-periods', () => listHistorySalaryPeriods())
  ipcMain.handle('history-salary:query-records', (_event, query: HistorySalaryRecordQuery) => queryHistorySalaryRecords(query))
  // 分页列表不带 raw_json，点开某条记录时再单独取它的「原始字段」。
  ipcMain.handle('history-salary:get-record-raw', (_event, recordId: number) => readHistorySalaryRawValues(recordId))
  ipcMain.handle('history-salary:sync-missing', () => syncMissingHistorySalary())
  ipcMain.handle('history-salary:import-files', async () => (await importHistorySalaryFiles()))
  ipcMain.handle('history-salary:resync-period', (_event, period: HistorySalaryPeriod) => resyncHistorySalaryPeriod(period))
  ipcMain.handle('history-salary:clear-all', () => clearAllHistorySalary())
}
