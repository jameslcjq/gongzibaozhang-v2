import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import type { MonthlyPayrollArchiveResult, MonthlyPayrollPrintSettings, MonthlyPayrollPushGuardResult, MonthlyPayrollPushStatus, MonthlyPayrollPushTarget, MonthlyPayrollReportResult, MonthlyPayrollReviewStatus, MonthlyPayrollRun, MonthlyPayrollSalaryPrintPageSummary, MonthlyPayrollSourceVersion, PrintRequest, PrinterSummary } from '../../../shared/types'
import { archiveMonthlyPayrollRun, assertMonthlyPayrollRunPushable, cancelMonthlyPayrollMonthClose, deleteMonthlyPayrollRun, getMonthlyPayrollRunReport, updateMonthlyPayrollPushStatus, updateMonthlyPayrollReviewStatus } from '../../services/monthly-payroll/monthlyPayroll'
import { ensureMonthlyPayrollImportFiles, listMonthlyPayrollRunListItems } from '../../services/monthly-payroll/monthlyPayrollRuns'
import type { MonthlyPayrollImportFileResult } from '../../services/monthly-payroll/importFileRebuild'
import { prewarmSalaryPrintSummary } from '../../services/monthly-payroll/salaryPrintPageCache'
import { exportIntegratedSalaryExcel } from '../../services/monthly-payroll/integratedSalaryExcelExport'
import { withSyncBusy } from '../../services/sync/syncBusy'
import { exportSalaryWorkbookPdf, getSalaryHtmlPrintPageSummary, getSalaryWorkbookHtml, printSalaryWorkbookHtml, type SalaryHtmlRequest } from '../../services/monthly-payroll/salaryHtmlPrintService'
import { listMonthlyPayrollSourceVersions, setMonthlyPayrollSourceVersionCurrent } from '../../services/monthly-payroll/monthlyPayrollSources'
import { readMonthlyPayrollPrintSettings, writeMonthlyPayrollPrintSettings } from '../../services/printSettings'
import { normalizeSalaryPrintPaper } from '../../../shared/salaryPrintPaper'
import { listSystemPrintFonts } from '../../services/systemPrintFonts'
import { getReportPrintProfile } from '../../../shared/reportPrintSettings'

// 打印、打印设置与月度工资 runs 管理（从 appApi.ts 抽出）
export function registerPrintAndRunsIpc(ipcMain: Pick<IpcMain, 'handle'>): void {
  ipcMain.handle('print:list-system-fonts', (_event, forceRefresh?: boolean) => listSystemPrintFonts(forceRefresh === true))
  ipcMain.handle(
    'print:list-printers',
    async (event: IpcMainInvokeEvent): Promise<PrinterSummary[]> => {
      const printers = await event.sender.getPrintersAsync()
      return printers.map((printer) => ({
        name: printer.name,
        displayName: printer.displayName || printer.name,
        isDefault: (printer.options as unknown as Record<string, string>)['printer-is-default'] === 'true',
        status: (printer.options as unknown as Record<string, string>)['printer-state'] || undefined
      }))
    }
  )

  ipcMain.handle(
    'monthly-payroll:print-settings:get',
    (): Promise<MonthlyPayrollPrintSettings> => readMonthlyPayrollPrintSettings()
  )

  ipcMain.handle(
    'monthly-payroll:print-settings:set',
    (_event, settings: Partial<MonthlyPayrollPrintSettings>): Promise<MonthlyPayrollPrintSettings> =>
      writeMonthlyPayrollPrintSettings(settings)
  )

  ipcMain.handle(
    'print:current-view',
    async (event: IpcMainInvokeEvent, request: PrintRequest = {}): Promise<void> => {
      const deviceName = request.printerName?.trim()
      await new Promise<void>((resolve, reject) => {
        event.sender.print(
          {
            silent: Boolean(deviceName),
            deviceName,
            printBackground: true,
            margins: { marginType: 'none' },
            landscape: request.landscape,
            scaleFactor: request.scaleFactor,
            pageSize: request.pageSize
          },
          (success, failureReason) => {
            if (success) resolve()
            else reject(new Error(failureReason || '打印失败'))
          }
        )
      })
    }
  )

  ipcMain.handle('monthly-payroll:list-runs', (_event, period?: { year: number; month: number }): Promise<MonthlyPayrollRun[]> =>
    listMonthlyPayrollRunListItems(period)
  )

  // 后台预热工资表打印页数统计：源文件一被选中就先算好落库，用户点“生成”时缓存命中近零耗时。
  // fire-and-forget：不等预热完成即返回；缓存模块内单飞锁去重，失败静默降级为生成时现算。
  ipcMain.handle(
    'monthly-payroll:prewarm-print-summary',
    async (_event, payload: { salaryWorkbookPath?: string; taxWorkbookPath?: string }): Promise<void> => {
      if (!payload?.salaryWorkbookPath) return
      const printSettings = await readMonthlyPayrollPrintSettings()
      const paper = normalizeSalaryPrintPaper(printSettings.salaryPaper)
      void prewarmSalaryPrintSummary({
        salaryWorkbookPath: payload.salaryWorkbookPath,
        taxWorkbookPath: payload.taxWorkbookPath,
        paper,
        printProfiles: {
          salary: getReportPrintProfile(printSettings, 'salary', paper),
          survivor: getReportPrintProfile(printSettings, 'survivor', paper)
        }
      })
    }
  )

  ipcMain.handle(
    'monthly-payroll:list-source-versions',
    (_event, year: number, month: number): Promise<MonthlyPayrollSourceVersion[]> =>
      listMonthlyPayrollSourceVersions(year, month)
  )

  ipcMain.handle(
    'monthly-payroll:set-source-version-current',
    (_event, id: number): Promise<MonthlyPayrollSourceVersion> =>
      setMonthlyPayrollSourceVersionCurrent(id)
  )

  ipcMain.handle(
    'monthly-payroll:update-push-status',
    (
      _event,
      id: number,
      target: MonthlyPayrollPushTarget,
      status: MonthlyPayrollPushStatus
    ): Promise<MonthlyPayrollRun> => updateMonthlyPayrollPushStatus(id, target, status)
  )

  ipcMain.handle(
    'monthly-payroll:update-review-status',
    (
      _event,
      id: number,
      status: MonthlyPayrollReviewStatus
    ): Promise<MonthlyPayrollRun> => updateMonthlyPayrollReviewStatus(id, status)
  )

  ipcMain.handle(
    'monthly-payroll:assert-pushable',
    (_event, id: number): Promise<MonthlyPayrollPushGuardResult> =>
      assertMonthlyPayrollRunPushable(id)
  )

  ipcMain.handle('monthly-payroll:delete-run', (_event, id: number): Promise<boolean> =>
    deleteMonthlyPayrollRun(id)
  )

  ipcMain.handle(
    'monthly-payroll:archive-run',
    (_event, id: number): Promise<MonthlyPayrollArchiveResult> =>
      withSyncBusy('月结', () => archiveMonthlyPayrollRun(id))
  )

  ipcMain.handle(
    'monthly-payroll:cancel-month-close',
    (_event, id: number): Promise<MonthlyPayrollRun> =>
      withSyncBusy('反月结', () => cancelMonthlyPayrollMonthClose(id))
  )

  ipcMain.handle(
    'monthly-payroll:get-run-report',
    async (_event, id: number): Promise<MonthlyPayrollReportResult | null> =>
      (await getMonthlyPayrollRunReport(id))
  )

  // 通道名带 export：ipcSecurity 的 monthly-payroll 规则据此打开审计。
  ipcMain.handle(
    'monthly-payroll:export-import-files',
    (_event, id: number): Promise<MonthlyPayrollImportFileResult> =>
      ensureMonthlyPayrollImportFiles(id)
  )

  // 工资表打印：HTML 渲染 + Chromium 打印，纸张由 @page 决定，不依赖驱动自定义纸型。
  ipcMain.handle(
    'monthly-payroll:print-salary-html',
    async (_event, request: SalaryHtmlRequest): Promise<void> => {
      await printSalaryWorkbookHtml(request)
    }
  )

  ipcMain.handle(
    'monthly-payroll:get-salary-html',
    async (_event, request: SalaryHtmlRequest): Promise<string> => {
      return (await getSalaryWorkbookHtml(request))
    }
  )

  // 工资表导出 PDF（落「数据输出」，防撞命名）。通道名含 export，自动开审计。
  ipcMain.handle(
    'monthly-payroll:export-salary-pdf',
    async (_event, request: SalaryHtmlRequest): Promise<{ pdfPath: string }> => {
      return exportSalaryWorkbookPdf(request)
    }
  )

  // 工资报账页「导出Excel」（本地数据模式）：三张工资表按页面/打印同口径写成一个 Excel，落「数据输出」。
  ipcMain.handle(
    'monthly-payroll:export-salary-excel',
    async (_event, period: { year?: unknown; month?: unknown }): Promise<{ filePath: string; sheetNames: string[] }> => {
      return exportIntegratedSalaryExcel({ year: Number(period?.year), month: Number(period?.month) })
    }
  )

  ipcMain.handle(
    'monthly-payroll:salary-print-page-summary',
    async (_event, request: SalaryHtmlRequest): Promise<MonthlyPayrollSalaryPrintPageSummary> => {
      return (await getSalaryHtmlPrintPageSummary(request))
    }
  )
}
