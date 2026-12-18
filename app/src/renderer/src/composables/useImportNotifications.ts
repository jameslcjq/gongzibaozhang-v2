import type { Ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import type { PermissionId } from '@shared/permissions'
import type {
  ExcelImportLog,
  ImportWatcherStatus,
  LookupFailureEntry,
  WorkflowRunResult
} from '@shared/types'

export function getImportLogKey(log: ExcelImportLog): string {
  return `${log.createdAt}|${log.fileName}|${log.ok ? '1' : '0'}|${log.message}`
}

export function canOpenNotificationDetails(log: ExcelImportLog): boolean {
  return !log.ok
}

export function formatNotificationDetails(message: string): string {
  return message
    .split('；')
    .map((item) => item.trim())
    .filter(Boolean)
    .join('\n')
}

export function useImportNotifications(deps: {
  canUsePermission: (permission: PermissionId) => boolean
  importWatcher: Ref<ImportWatcherStatus | null>
  importWatcherLoading: Ref<boolean>
  workflowNoticeLogs: Ref<ExcelImportLog[]>
  seenImportLogKeys: Set<string>
  monthlyPayrollRefreshKey: Ref<number>
  portalAutomationRefreshKey: Ref<number>
  lookupFailureDialogVisible: Ref<boolean>
  lookupFailureLoading: Ref<boolean>
  lookupFailureTitle: Ref<string>
  lookupFailureRows: Ref<LookupFailureEntry[]>
  loadRecords: () => Promise<void>
  handleImportedWorksheetName: (worksheetName?: string) => Promise<void>
}) {
  let importWatcherInitialized = false

  async function handleImportWatcherNotifications(next: ImportWatcherStatus) {
    const logs = next.logs ?? []
    if (!importWatcherInitialized) {
      logs.forEach((log) => deps.seenImportLogKeys.add(getImportLogKey(log)))
      importWatcherInitialized = true
      return
    }

    const freshLogs = logs.filter((log) => !deps.seenImportLogKeys.has(getImportLogKey(log)))
    if (freshLogs.length === 0) return

    freshLogs
      .slice()
      .reverse()
      .forEach((log) => {
        deps.seenImportLogKeys.add(getImportLogKey(log))
        ElMessage({
          type: log.ok ? (log.importedRows > 0 ? 'success' : 'info') : 'error',
          message: log.ok
            ? log.importedRows > 0
              ? `导入成功：${log.fileName}，${log.importedRows} 行`
              : `${log.fileName}：${log.message || '已处理，但没有导入新的数据行'}`
            : `导入失败：${log.fileName}：${log.message}`,
          duration: log.ok ? 3500 : 7000,
          showClose: true
        })
      })

    if (freshLogs.some((log) => log.ok)) {
      deps.monthlyPayrollRefreshKey.value += 1
      await deps.loadRecords()
    }

    for (const log of freshLogs) {
      if (!log.ok) continue
      await deps.handleImportedWorksheetName(log.worksheetName)
    }
  }

  async function refreshImportWatcher() {
    if (!deps.canUsePermission('payroll.view')) return
    deps.importWatcherLoading.value = true
    try {
      const next = await window.salaryApi.getImportWatcherStatus()
      await handleImportWatcherNotifications(next)
      deps.importWatcher.value = next
    } catch {
      // 无工资查看权限或后台暂不可用时静默跳过，避免 5 秒定时器未捕获异常
    } finally {
      deps.importWatcherLoading.value = false
    }
  }

  async function openImportWatcherFolder() {
    try {
      const next = await window.salaryApi.openImportWatcherFolder()
      deps.importWatcher.value = next
    } catch (err) {
      ElMessage.error(err instanceof Error ? err.message : '打开监控文件夹失败')
    }
  }

  async function clearImportNotifications() {
    try {
      const next = await window.salaryApi.clearImportWatcherLogs()
      deps.workflowNoticeLogs.value = []
      deps.seenImportLogKeys.clear()
      next.logs.forEach((log: ExcelImportLog) => deps.seenImportLogKeys.add(getImportLogKey(log)))
      importWatcherInitialized = true
      deps.importWatcher.value = next
      ElMessage.success('导入通知已清空')
    } catch (err) {
      ElMessage.error(err instanceof Error ? err.message : '清空导入通知失败')
    }
  }

  function pushWorkflowNotice(result: WorkflowRunResult) {
    if (result.ok) {
      deps.portalAutomationRefreshKey.value += 1
    }
    if (result.ok && result.warnings.length === 0) return
    const writeBack = result.monthlyPayrollWriteBack
    if (writeBack && (writeBack.requiresConfirmation || writeBack.requiresIdentityConfirmation)) return
    const message = [...result.warnings, ...result.messages].filter(Boolean).join('；')
    const notice: ExcelImportLog = {
      fileName: result.workflowName,
      worksheetName: '工作流',
      ok: false,
      importedRows: result.affectedRows,
      message: message || '工作流执行完成，但存在需要处理的提示',
      createdAt: new Date().toISOString()
    }
    deps.workflowNoticeLogs.value = [notice, ...deps.workflowNoticeLogs.value].slice(0, 20)
    ElMessage({
      type: result.ok ? 'warning' : 'error',
      message: `${result.workflowName}：${notice.message}`,
      duration: 8000,
      showClose: true
    })
  }

  async function showLookupFailureDetails(log: ExcelImportLog) {
    if (!log.ok) {
      if (log.worksheetName === '工作流') {
        await ElMessageBox.alert(
          formatNotificationDetails(log.message || '无详细提醒内容'),
          `${log.fileName}详情`,
          { type: 'warning', confirmButtonText: '关闭', customClass: 'import-error-dialog' }
        )
      } else {
        await ElMessageBox.alert(
          log.message || '无详细错误信息',
          `导入失败：${log.fileName}`,
          { type: 'error', confirmButtonText: '关闭', customClass: 'import-error-dialog' }
        )
      }
    }
  }

  async function loadLookupFailureDetails(title: string, workflow?: string) {
    deps.lookupFailureDialogVisible.value = true
    deps.lookupFailureLoading.value = true
    deps.lookupFailureTitle.value = title
    try {
      const result = await window.salaryApi.listLookupFailures({
        workflow,
        limit: 500,
        offset: 0
      })
      deps.lookupFailureRows.value = result.rows
      if (result.rows.length === 0) {
        ElMessage.info('没有查到该工作流的失败明细')
      }
    } catch (err) {
      ElMessage.error(err instanceof Error ? err.message : '读取失败日志失败')
      deps.lookupFailureRows.value = []
    } finally {
      deps.lookupFailureLoading.value = false
    }
  }

  async function showAllLookupFailures() {
    await loadLookupFailureDetails('全部失败日志')
  }

  function resetImportWatcherInitialized() {
    importWatcherInitialized = false
  }

  return {
    refreshImportWatcher,
    openImportWatcherFolder,
    clearImportNotifications,
    handleImportWatcherNotifications,
    pushWorkflowNotice,
    showLookupFailureDetails,
    showAllLookupFailures,
    loadLookupFailureDetails,
    resetImportWatcherInitialized
  }
}
