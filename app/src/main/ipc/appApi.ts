import { app, shell, type IpcMain } from 'electron'
import { createSecureIpcMain } from './ipcSecurity'
import { redactText } from '../core/security/redaction'
import { getVisibleViews } from './worksheetViews'
import { registerSyncReportsIpc } from './handlers/syncReportsIpc'
import { registerWorksheetDataIpc } from './handlers/worksheetDataIpc'
import { registerSettingsRulesIpc } from './handlers/settingsRulesIpc'
import { registerAdjustmentIpc } from './handlers/adjustmentIpc'
import { registerPrintAndRunsIpc } from './handlers/printAndRunsIpc'
import { registerPushImportIpc } from './handlers/pushImportIpc'
import { registerIntegrationIpc } from './handlers/integrationIpc'
import { registerHistorySalaryIpc } from './handlers/historySalaryIpc'
import { registerTemporaryPayrollIpc } from './handlers/temporaryPayrollIpc'
import { registerUnifiedSyncIpc } from './handlers/unifiedSyncIpc'
import { registerArchiveIpc } from './handlers/archiveIpc'
import { registerPersonnelBudgetIpc } from './handlers/personnelBudgetIpc'
import { registerBudgetPersonnelIpc } from './handlers/budgetPersonnelIpc'

import { getDatabase, getDatabasePath, run } from '../db/connection'
import { readWorksheetMetadata } from '../db/metadata'


import {
  clearImportWatcherLogs,
  getImportWatcherStatus,
  openImportWatcherFolder
} from '../services/excelImportWatcher'

import { listWorkflows, runWorkflow } from '../services/workflowRegistry'
import { inspectMonthlyPayrollSourcePeriods } from '../services/monthly-payroll/monthlyPayroll'
import { withSyncBusy } from '../services/sync/syncBusy'
import {
  prepareMonthlyPayrollSalaryPush,
  recordSalaryPushFileResult
} from '../services/monthly-payroll/salaryPushPreparation'
import type { MonthlyPayrollPushFileResult, MonthlyPayrollSalaryPushPlan } from '../../shared/types'

import { computeSalaryQuotaMatchLocalSummary } from '../services/monthly-payroll/quotaMatchLocalSummary'
import { resolveSalaryPeriodOutputDirForRead } from '../config/paths'

import { readUnitSettings } from '../services/unitSettings'
import { appendPushLog, ensurePushLogDir } from '../services/pushLog'
import { appendMainLog } from '../services/mainLog'
import {
  getCurrentAuthSession,
  login,
  logout,
  type AuthLoginInput,
  type AuthSession
} from '../core/auth/authService'

import {
  collectIntegrationLoginKey,
  getAutomationHelperStatus,
  openAutomationDebugFolder
} from '../services/automation/automationHelper'


import { readPersonnelExpensePlanPrefill } from '../services/personnelExpensePlanPrefill'

import type {
  AppSummary,
  ImportWatcherStatus,
  WorkflowDefinition,
  WorkflowRunResult,
  WorkflowRunPayload,
  UnitSettings,
  AutomationCaptureResult,
  AutomationHelperStatus,
  PersonnelExpensePlanPrefillResult,
  SalaryQuotaMatchLocalSummary
} from '../../shared/types'

export function createLicensedIpcMain(): Pick<IpcMain, 'handle'> {
  return createSecureIpcMain()
}


// 人员经费录入：只保留"单位设置"里配置的那个单位的核对表行（系统有多个单位时，避免录到别的单位）。
// 预算代码(=单位导入编码)优先匹配，其次按单位名称相互包含匹配；匹配不上时保持原样，避免误清空。
async function filterPersonnelExpensePrefillToUnit(
  prefill: PersonnelExpensePlanPrefillResult
): Promise<PersonnelExpensePlanPrefillResult> {
  if (!prefill.ok || prefill.rows.length <= 1) return prefill
  let unit: UnitSettings
  try {
    unit = await readUnitSettings()
  } catch {
    return prefill
  }
  const codeKey = (value: string): string => String(value || '').replace(/\s+/g, '').trim()
  const nameKey = (value: string): string =>
    String(value || '')
      .replace(/\s+/g, '')
      .replace(/^[0-9]{3,}/, '')
      .trim()
  const wantCode = codeKey(unit.unitImportCode)
  const wantName = nameKey(unit.unitFullName)
  if (!wantCode && !wantName) return prefill
  const matched = prefill.rows.filter((row) => {
    const rowCode = codeKey(row.budgetCode || '')
    const rowName = nameKey(row.unitName || '')
    if (wantCode && rowCode && rowCode === wantCode) return true
    if (wantName && rowName && (rowName.includes(wantName) || wantName.includes(rowName))) return true
    return false
  })
  if (matched.length === 0) return prefill
  return {
    ...prefill,
    rows: matched,
    message: (prefill.message ? prefill.message + '；' : '') + '已按单位设置过滤为 ' + matched.length + ' 个单位'
  }
}

export function registerAppIpc(): void {
  const ipcMain = createLicensedIpcMain()

  ipcMain.handle('app:get-version', (): string => app.getVersion())
  ipcMain.handle('auth:get-session', (): AuthSession => getCurrentAuthSession())
  ipcMain.handle('auth:login', (_event, input: AuthLoginInput): AuthSession => login(input ?? {}))
  ipcMain.handle('auth:logout', (): AuthSession => logout())

  ipcMain.handle('app:get-summary', async (): Promise<AppSummary> => {
    await getDatabase()
    const worksheets = readWorksheetMetadata()

    const visibleWorksheets = worksheets.map((item) => {
      const views = getVisibleViews(item)
      return {
        name: item.name,
        worksheetId: item.worksheetId,
        fieldCount: item.fields.length,
        viewCount: views.length,
        fields: item.fields,
        views
      }
    })

    return {
      tableCount: worksheets.length,
      fieldCount: worksheets.reduce((total, item) => total + item.fields.length, 0),
      databasePath: getDatabasePath(),
      worksheets: visibleWorksheets
    }
  })

  ipcMain.handle('app:list-workflows', (): WorkflowDefinition[] => listWorkflows())

  ipcMain.handle('automation:helper-status', (): AutomationHelperStatus => {
    return getAutomationHelperStatus()
  })

  ipcMain.handle('automation:collect-login-key', (): Promise<AutomationCaptureResult> => {
    return collectIntegrationLoginKey()
  })

  ipcMain.handle('automation:open-debug-folder', (): Promise<string> => {
    return openAutomationDebugFolder()
  })

  ipcMain.handle('import-watcher:get-status', (): Promise<ImportWatcherStatus> => {
    return getImportWatcherStatus()
  })

  ipcMain.handle('import-watcher:open-folder', (): Promise<ImportWatcherStatus> => {
    return openImportWatcherFolder()
  })

  ipcMain.handle('import-watcher:clear-logs', (): Promise<ImportWatcherStatus> => {
    return clearImportWatcherLogs()
  })

  registerUnifiedSyncIpc(ipcMain)

  ipcMain.handle(
    'personnel-expense-plan:prefill',
    async (
      _event,
      options?: { archive?: boolean }
    ): Promise<PersonnelExpensePlanPrefillResult> => {
      const status = await getImportWatcherStatus()
      const prefill = await readPersonnelExpensePlanPrefill(status.folderPath, options)
      return filterPersonnelExpensePrefillToUnit(prefill)
    }
  )

  ipcMain.handle(
    'salary-quota-match:local-summary',
    (_event, options?: { year?: number; month?: number; runId?: number }): Promise<SalaryQuotaMatchLocalSummary> =>
      computeSalaryQuotaMatchLocalSummary(options)
  )

  ipcMain.handle(
    'monthly-payroll:prepare-salary-push',
    async (
      _event,
      runId: number,
      options?: { confirmRetryUnknownBackpay?: boolean }
    ): Promise<MonthlyPayrollSalaryPushPlan> => {
      return prepareMonthlyPayrollSalaryPush(Number(runId), options)
    }
  )

  ipcMain.handle(
    'monthly-payroll:record-push-file-result',
    async (_event, runId: number, result: MonthlyPayrollPushFileResult): Promise<void> => {
      await recordSalaryPushFileResult(Number(runId), result)
    }
  )

  ipcMain.handle(
    'app:run-workflow',
    async (_event, workflowKey: string, payload?: WorkflowRunPayload): Promise<WorkflowRunResult> => {
      const database = await getDatabase()
      // 生成报表等工作流运行期间，自动同步跳过本轮，避免数据在中途被改。
      const result = await withSyncBusy('运行工作流', () => runWorkflow(workflowKey, payload))

      await run(
        database,
        `
          INSERT INTO workflow_runs (workflow_name, ok, affected_rows, messages, warnings)
          VALUES (?, ?, ?, ?, ?)
        `,
        [
          result.workflowName,
          result.ok ? 1 : 0,
          result.affectedRows,
          JSON.stringify(result.messages),
          JSON.stringify(result.warnings)
        ]
      )

      return result
    }
  )

  ipcMain.handle(
    'monthly-payroll:inspect-source-periods',
    (_event, payload?: WorkflowRunPayload) => {
      return inspectMonthlyPayrollSourcePeriods(payload?.monthlyPayroll)
    }
  )

  registerIntegrationIpc(ipcMain)

  registerPushImportIpc(ipcMain)
  registerHistorySalaryIpc(ipcMain)
  registerTemporaryPayrollIpc(ipcMain)

  ipcMain.handle('app:open-path', async (_event, targetPath: string): Promise<string> => {
    const { statSync } = await import('node:fs')
    const { extname } = await import('node:path')
    const { assertInsideBusinessRoots } = await import('../config/paths')
    assertInsideBusinessRoots(targetPath, '业务路径')
    const stats = statSync(targetPath)
    if (stats.isFile()) {
      const ext = extname(targetPath).toLowerCase()
      const allowedExts = new Set(['.xlsx', '.xls', '.csv', '.pdf', '.ofd', '.jpg', '.jpeg', '.png', '.webp', '.bmp', '.txt', '.log', '.json', '.doc', '.docx', '.zip', '.ljgzbackup'])
      if (ext && !allowedExts.has(ext)) {
        throw new Error(`出于安全限制，不允许直接打开「${ext}」类型文件`)
      }
    }
    return shell.openPath(targetPath)
  })

  // 打开当月「工资数据」文件夹：新根优先，回退旧位置；目录不存在则先建再打开。
  ipcMain.handle(
    'salary-output:open-period-folder',
    async (_event, year: number, month: number): Promise<string> => {
      const { existsSync, mkdirSync } = await import('node:fs')
      const dir = resolveSalaryPeriodOutputDirForRead(Number(year), Number(month))
      if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
      return shell.openPath(dir)
    }
  )

  // 渲染层/webview 自动化日志统一落盘到主进程日志文件（R-07/A3）
  ipcMain.handle('app-log:append', (_event, source: string, line: string): void => {
    appendMainLog('info', `renderer:${String(source || 'unknown').slice(0, 40)}`, String(line ?? '').slice(0, 2000))
  })

  // 一体化推送过程日志：渲染进程逐行写入，按天分文件，便于内网排查
  ipcMain.handle('push-log:append', async (_event, line: string): Promise<void> => {
    try {
      await appendPushLog(redactText(String(line ?? '')))
    } catch (error) {
      console.warn('写入推送日志失败', error)
    }
  })

  ipcMain.handle('push-log:open-folder', async (): Promise<string> => {
    const dir = await ensurePushLogDir()
    return shell.openPath(dir)
  })

  registerPrintAndRunsIpc(ipcMain)

  registerAdjustmentIpc(ipcMain)

  registerSettingsRulesIpc(ipcMain)

  registerWorksheetDataIpc(ipcMain)

  registerSyncReportsIpc(ipcMain)

  registerArchiveIpc(ipcMain)

  registerPersonnelBudgetIpc(ipcMain)

  registerBudgetPersonnelIpc(ipcMain)
}
