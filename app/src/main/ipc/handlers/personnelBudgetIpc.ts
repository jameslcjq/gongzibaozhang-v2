import { dialog, type IpcMain } from 'electron'
import { importFolder } from '../../config/paths'
import {
  analyzeCentralizedPaymentVoucherFile,
  detectBudgetFilesInImportFolder,
  exportCrossSubjectAuditReport,
  exportPersonnelBudgetApplication,
  importBudgetIndicatorFile,
  loadLocalBudgetBaseline,
  loadSavedBudgetState,
  saveBudgetState
} from '../../services/personnelBudgetForecast'
import type {
  CrossSubjectAuditResult,
  PersonnelBudgetApplicationExportInput,
  PersonnelBudgetSavedState
} from '../../../shared/personnelBudgetTypes'

async function pickExcelFile(title: string): Promise<string | null> {
  const result = await dialog.showOpenDialog({
    title,
    defaultPath: importFolder,
    properties: ['openFile'],
    filters: [{ name: 'Excel 表格', extensions: ['xlsx', 'xls'] }]
  })
  if (result.canceled || !result.filePaths.length) return null
  return result.filePaths[0]
}

export function registerPersonnelBudgetIpc(ipcMain: Pick<IpcMain, 'handle'>): void {
  ipcMain.handle('personnel-budget:detect-files', () => detectBudgetFilesInImportFolder())

  ipcMain.handle('personnel-budget:load-baseline', (_event, year: number) =>
    loadLocalBudgetBaseline(Number(year) || new Date().getFullYear())
  )

  ipcMain.handle('personnel-budget:load-state', (_event, year: number) =>
    loadSavedBudgetState(Number(year) || new Date().getFullYear())
  )

  ipcMain.handle('personnel-budget:save-state', (_event, state: PersonnelBudgetSavedState) =>
    saveBudgetState(state)
  )

  ipcMain.handle('personnel-budget:import-indicator', async (_event, filePath?: string) => {
    const target =
      filePath?.trim() || (await pickExcelFile('选择《一般用款计划录入》《直接支付录入》或《单位指标支出进度明细表》'))
    if (!target) return null
    return importBudgetIndicatorFile(target)
  })

  ipcMain.handle('personnel-budget:audit-vouchers', async (_event, filePath?: string) => {
    const target = filePath?.trim() || (await pickExcelFile('选择集中支付凭证明细查询表'))
    if (!target) return null
    return analyzeCentralizedPaymentVoucherFile(target)
  })

  ipcMain.handle(
    'personnel-budget:export-application',
    (_event, input: PersonnelBudgetApplicationExportInput) => exportPersonnelBudgetApplication(input)
  )

  ipcMain.handle(
    'personnel-budget:export-audit',
    (_event, payload: { audit: CrossSubjectAuditResult; year: number; unitName: string }) =>
      exportCrossSubjectAuditReport(payload.audit, Number(payload.year) || new Date().getFullYear(), payload.unitName)
  )
}
