import { dialog, type IpcMain } from 'electron'
import { importFolder } from '../../config/paths'
import {
  exportBudgetPersonnelReconcile,
  exportBudgetPersonnelRulesJson,
  getBudgetPersonnelRuleState,
  getBudgetSalarySourceSummary,
  importBudgetPersonnelRulesFromFile,
  previewBudgetPersonnelReconcile,
  resetBudgetPersonnelRules,
  saveBudgetPersonnelRules
} from '../../services/budgetPersonnelService'
import type { BudgetPersonnelRunInput } from '../../../shared/budgetPersonnelTypes'

async function pickFile(
  title: string,
  filters: Array<{ name: string; extensions: string[] }>
): Promise<string | null> {
  const result = await dialog.showOpenDialog({
    title,
    defaultPath: importFolder,
    properties: ['openFile'],
    filters
  })
  if (result.canceled || !result.filePaths.length) return null
  return result.filePaths[0]
}

export function registerBudgetPersonnelIpc(ipcMain: Pick<IpcMain, 'handle'>): void {
  ipcMain.handle('budget-v17:salary-sources', () => getBudgetSalarySourceSummary())

  ipcMain.handle('budget-v17:pick-excel', (_event, title?: string) =>
    pickFile(title?.trim() || '选择 Excel 文件', [{ name: 'Excel 表格', extensions: ['xlsx', 'xls'] }])
  )

  ipcMain.handle('budget-v17:preview', (_event, input: BudgetPersonnelRunInput) =>
    previewBudgetPersonnelReconcile(input)
  )

  ipcMain.handle('budget-v17:export', (_event, input: BudgetPersonnelRunInput) =>
    exportBudgetPersonnelReconcile(input)
  )

  ipcMain.handle('budget-v17:rules-get', () => getBudgetPersonnelRuleState())

  ipcMain.handle('budget-v17:rules-save', (_event, rawRules: unknown) =>
    saveBudgetPersonnelRules(rawRules)
  )

  ipcMain.handle('budget-v17:rules-reset', () => resetBudgetPersonnelRules())

  ipcMain.handle('budget-v17:rules-export', () => exportBudgetPersonnelRulesJson())

  ipcMain.handle('budget-v17:rules-import', async (_event, filePath?: string) => {
    const target =
      filePath?.trim() ||
      (await pickFile('选择预算更新规则 JSON 文件', [{ name: 'JSON 规则文件', extensions: ['json'] }]))
    if (!target) return null
    return importBudgetPersonnelRulesFromFile(target)
  })
}
