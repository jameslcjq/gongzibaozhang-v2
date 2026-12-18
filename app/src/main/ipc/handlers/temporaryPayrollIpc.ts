import type { IpcMain } from 'electron'
import { isAbsolute, join } from 'node:path'
import { statSync } from 'node:fs'
import { assertDevelopmentFilePath } from '../../config/developmentIsolation'
import { assertExternalFileForRead } from '../../security/externalFileGuard'
import { getImportPath } from '../../config/paths'
import { commitTemporaryPayrollImport, previewTemporaryPayrollImport } from '../../services/temporary-payroll/temporaryPayrollStore'
import { runTemporaryPayrollReconcile } from '../../services/temporary-payroll/temporaryPayrollReconcileService'
import {
  deleteTemporaryPayrollRecords,
  getTemporaryPayrollLedger,
  listTemporaryPayrollLedgerPeriods,
  saveTemporaryPayrollLedger
} from '../../services/temporary-payroll/temporaryPayrollLedgerService'
import {
  setTemporaryPayrollVoucherPush,
  deleteTemporaryPayrollOutputs,
  getTemporaryPayrollOutputBundle,
  exportCombinedPayrollReport,
  listTemporaryPayrollOutputs,
  exportTemporaryPayrollReportExcel,
  exportTemporaryPayrollReportPdf,
  getTemporaryPayrollReportHtml,
  printTemporaryPayrollReport
} from '../../services/temporary-payroll/temporaryPayrollOutputService'
import { previewTemporaryPayrollTax, generateTemporaryPayrollAfterTaxReview } from '../../services/temporary-payroll/temporaryPayrollTaxReview'
import { closeTemporaryPayrollMonth } from '../../services/temporary-payroll/temporaryIndependentMonthCloseService'
import type {
  GetTemporaryPayrollLedgerInput,
  SaveTemporaryPayrollLedgerInput,
  TemporaryPayrollImportOptions
} from '../../../shared/temporaryPayrollLedger'
import type { PayrollCombinedExportRequest, TemporaryPayrollOutputDeleteRequest, TemporaryPayrollAccountingRequest, TemporaryPayrollVoucherPushInput, TemporaryPayrollDeleteRequest, TemporaryPayrollReportRequest } from '../../../shared/temporaryPayrollReport'

/**
 * 临时人员工资社保接口。
 *
 * 工资导入接受文件选择器返回的本机 Excel 完整路径；旧文件名仍从实例导入目录读取。
 * 社保核对保持原有实例导入目录规则。
 */
export function registerTemporaryPayrollIpc(ipcMain: Pick<IpcMain, 'handle'>): void {
  ipcMain.handle('temporary-payroll:delete-outputs', (_event, request: TemporaryPayrollOutputDeleteRequest) => deleteTemporaryPayrollOutputs(request))
  ipcMain.handle('temporary-payroll:output-bundle', (_event, outputId: number) => getTemporaryPayrollOutputBundle(outputId))
  ipcMain.handle('temporary-payroll:export-combined', (_event, request: PayrollCombinedExportRequest) => exportCombinedPayrollReport(request))
  ipcMain.handle('temporary-payroll:close-month', (_event, request: { outputId: number }) => closeTemporaryPayrollMonth(request))
  ipcMain.handle('temporary-payroll:preview-import', (_event, fileName: string, period?: string) =>
    previewTemporaryPayrollImport(resolvePayrollImportFile(fileName), period)
  )
  ipcMain.handle('temporary-payroll:commit-import', (_event, fileName: string, period?: string, options?: TemporaryPayrollImportOptions) =>
    commitTemporaryPayrollImport(resolvePayrollImportFile(fileName), period, options)
  )
  ipcMain.handle('temporary-payroll:reconcile', (_event, period: string, declarationFileName: string) =>
    runTemporaryPayrollReconcile(period, resolveImportFile(declarationFileName))
  )
  ipcMain.handle('temporary-payroll:delete-records', (_event, request: TemporaryPayrollDeleteRequest) => deleteTemporaryPayrollRecords(request))
  ipcMain.handle('temporary-payroll:preview-tax', (_event, request: TemporaryPayrollReportRequest) => previewTemporaryPayrollTax(request))
  ipcMain.handle('temporary-payroll:generate-accounting', (_event, request: TemporaryPayrollAccountingRequest) => generateTemporaryPayrollAfterTaxReview(request))
  ipcMain.handle('temporary-payroll:set-voucher-push', (_event, request: TemporaryPayrollVoucherPushInput) => setTemporaryPayrollVoucherPush(request))
  ipcMain.handle('temporary-payroll:list-outputs', () => listTemporaryPayrollOutputs())
  ipcMain.handle('temporary-payroll:list-ledger-periods', () => listTemporaryPayrollLedgerPeriods())
  ipcMain.handle('temporary-payroll:get-ledger', (_event, input: GetTemporaryPayrollLedgerInput) =>
    getTemporaryPayrollLedger(input)
  )
  ipcMain.handle('temporary-payroll:save-ledger', (_event, request: { salary: SaveTemporaryPayrollLedgerInput }) => {
    // salary 外层让现有审计脱敏规则整体遮蔽人员、收入和缴费明细。
    // 金额/身份/期间仍由台账服务逐项验证，不能相信渲染端合计。
    if (!request || typeof request !== 'object' || !request.salary) {
      throw new Error('缺少临时工资保存内容')
    }
    return saveTemporaryPayrollLedger(request.salary)
  })
  ipcMain.handle('temporary-payroll:get-report-html', (_event, request: TemporaryPayrollReportRequest) =>
    getTemporaryPayrollReportHtml(request)
  )
  ipcMain.handle('temporary-payroll:export-report-excel', (_event, request: TemporaryPayrollReportRequest) =>
    exportTemporaryPayrollReportExcel(request)
  )
  ipcMain.handle('temporary-payroll:export-report-pdf', (_event, request: TemporaryPayrollReportRequest) =>
    exportTemporaryPayrollReportPdf(request)
  )
  ipcMain.handle('temporary-payroll:print-report', (_event, request: TemporaryPayrollReportRequest) =>
    printTemporaryPayrollReport(request)
  )
}

/** 只允许「数据导入」根目录下的文件名，挡掉路径穿越。 */
function resolveImportFile(fileName: string): string {
  if (typeof fileName !== 'string') throw new Error('请选择有效的临时工资来源文件')
  const name = fileName.trim()
  if (!name || /[\\/\0]/.test(name) || name.includes('..')) {
    throw new Error('来源文件名不合法，请从数据导入目录重新选择')
  }
  return join(getImportPath(), name)
}


/** 工资文件支持本机选择；相对路径不得借机绕过实例目录。 */
function resolvePayrollImportFile(value: string): string {
  if (typeof value !== 'string' || !isAbsolute(value.trim())) return resolveImportFile(value)
  const filePath = value.trim()
  if (filePath.includes('\0') || filePath.split(/[\\/]/).includes('..') || !/\.xlsx?$/i.test(filePath)) {
    throw new Error('请选择有效的校聘工资 Excel 来源文件（.xls / .xlsx）')
  }
  assertDevelopmentFilePath(filePath)
  if (!statSync(filePath).isFile()) throw new Error('工资来源文件不是普通文件')
  assertExternalFileForRead(filePath, '校聘工资表')
  return filePath
}
