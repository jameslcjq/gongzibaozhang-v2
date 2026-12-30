import type { AssessmentInput, AssessmentToken, AssessmentPreview, InsuranceFinalResult, InsuranceResultAction } from '../shared/insuranceAssessment'
import { contextBridge, ipcRenderer } from 'electron'
import type { PortalFrameExecutionResult } from '../shared/portalAutomationInstall'
import type { PayrollInstanceSummary } from '../shared/payrollInstance'
import type { ReportPrintKind, ReportPrintProfile } from '../shared/reportPrintSettings'
import type { AutoVoucherGenerateRuleLibrary } from '../shared/autoVoucherGenerateRules'
import type {
  AppSummary,
  BackupSummary,
  AutomationCaptureResult,
  AutomationHelperStatus,
  ImportWatcherStatus,
  TownshipIdCardFillResult,
  LookupFailureEntry,
  PersonnelExpensePlanPrefillResult,
  SalaryQuotaMatchLocalSummary,
  WorkflowDefinition,
  MonthlyPayrollImportFileResult,
  MonthlyPayrollReportResult,
  MonthlyPayrollArchiveResult,
  WorkflowRunResult,
  WorkflowRunPayload,
  WorksheetMutationResult,
  WorksheetField,
  WorksheetRecordValue,
  WorksheetRecordsQuery,
  WorksheetRecordsResult,
  MonthlyPayrollRun,
  MonthlyPayrollPushGuardResult,
  MonthlyPayrollPushStatus,
  MonthlyPayrollPushTarget,
  MonthlyPayrollReviewStatus,
  MonthlyPayrollSourceVersion,
  MonthlyPayrollSourcePeriodInspection,
  MonthlyPayrollSalaryPrintPageSummary,
  MonthlyPayrollPrintSettings,
  SalaryPrintPaper,
  SalaryPrintExtraSheet,
  MonthlyPayrollSettings,
  RecycleBinBatch,
  RecycleBinRestoreResult,
  PrintRequest,
  PrinterSummary,
  SystemPrintFont,
  UnitSettings,
  UnitSettingsLockState,
  AnnualAdjustmentChooseFilesRequest,
  AnnualAdjustmentFilePick,
  PayrollAnnualReportBasePeriodOption,
  PayrollAnnualReportDetail,
  PayrollAnnualReportExportInput,
  PayrollAnnualReportExportResult,
  PayrollAnnualReportGenerateInput,
  PayrollAnnualReportGenerateResult,
  PayrollAnnualReportSaveRowsInput,
  PayrollAnnualReportYearSummary,
  PerformancePayrollGenerateResult,
  PerformancePayrollHistoryGenerateInput,
  PersonalTaxImportGenerateInput,
  PersonalTaxImportGenerateResult,
  SocialBasePreviewInput,
  SocialBasePreview,
  SocialBaseApplyInput,
  SocialBaseExportInput,
  SocialBaseApplyResult,
  FullBackupSummary,
  SalaryBriefApplyInput,
  SalaryBriefApplyResult,
  SalaryBriefBackpayApplyInput,
  SalaryBriefBackpayApplyResult,
  SalaryBriefBackpayPreview,
  SalaryBriefBackpayPreviewInput,
  SalaryBriefExportChangeDetailInput,
  SalaryBriefExportFiscalBackpayInput,
  SalaryBriefExportResult,
  SalaryBriefParseRostersInput,
  SalaryBriefParseRostersResult,
  SalaryBriefPreview,
  SalaryBriefPreviewInput,
  SalaryBriefRevertResult,
  SavedSalaryBriefSummary,
  TownshipCheckApplyResult,
  RetireeHousingApplyInput,
  RetireeHousingApplyResult,
  RetireeHousingPreview,
  RetireeHousingRevertResult,
  TownshipCheckPreview,
  TownshipCheckRevertResult,
  MonthlyPayrollPushFileResult,
  MonthlyPayrollSalaryPushPlan,
  ActiveRetirementRevertPreview,
  ActiveRetirementRevertResult,
  ActiveRetirementTransferPreview,
  ActiveRetirementTransferResult
} from '../shared/types'
import type {
  HistorySalaryClearResult,
  HistorySalaryPeriod,
  HistorySalaryPeriodSummary,
  HistorySalaryRecordPage,
  HistorySalaryRecordQuery,
  HistorySalarySyncResult
} from '../shared/historySalary'
import type {
  SyncInitialActionResult,
  UnifiedSyncConflict,
  UnifiedSyncRunResult,
  UnifiedSyncStatus
} from '../shared/sync/runtime'
import type { VoucherCheckRuleLibrary } from '../shared/voucherCheckRules'
import type {
  UnifiedRuleLibrary,
  UnifiedRuleLibraryFileResult
} from '../shared/ruleLibrary'
import type { AuthSession } from '../main/core/auth/authService'
import type {
  ExternalSiteCredentialInput,
  ExternalSiteCredentialMeta,
  ExternalSiteCredentialsMeta,
  ExternalSiteUrls
} from '../shared/externalSites'

// 沙箱 preload 不读取环境变量；实例信息由主进程明确传入。
const instanceArg = process.argv.find(value => value.startsWith('--payroll-instance-summary='))
if (!instanceArg) throw new Error('缺少安装实例信息')
const appInstance: PayrollInstanceSummary = JSON.parse(decodeURIComponent(instanceArg.slice('--payroll-instance-summary='.length)))

type LookupFailureQuery = {
  workflow?: string
  worksheet?: string
  search?: string
  limit?: number
  offset?: number
}

const salaryApi = {
  appInstance,
  getAppVersion: (): Promise<string> => ipcRenderer.invoke('app:get-version'),
  authGetSession: (): Promise<AuthSession> => ipcRenderer.invoke('auth:get-session'),
  authLogin: (username: string, password: string, remember = true): Promise<AuthSession> =>
    ipcRenderer.invoke('auth:login', { username, password, remember }),
  authLogout: (): Promise<AuthSession> => ipcRenderer.invoke('auth:logout'),
  licenseStatus: () => ipcRenderer.invoke('license:status'),
  licenseCheck: (licenseKey?: string) => ipcRenderer.invoke('license:check', licenseKey),
  licenseClaimTrial: (customerName: string, customerCode?: string) =>
    ipcRenderer.invoke('license:claimTrial', customerName, customerCode),
  licenseGetKey: () => ipcRenderer.invoke('license:getKey'),
  licenseSaveKey: (licenseKey: string) => ipcRenderer.invoke('license:saveKey', licenseKey),
  licenseDeviceInfo: (licenseKey?: string) => ipcRenderer.invoke('license:deviceInfo', licenseKey),
  licenseExportMachineRequest: (licenseKey?: string) =>
    ipcRenderer.invoke('license:exportMachineRequest', licenseKey),
  licenseImportOffline: () => ipcRenderer.invoke('license:importOffline'),
  getSummary: (): Promise<AppSummary> => ipcRenderer.invoke('app:get-summary'),
  getAutomationHelperStatus: (): Promise<AutomationHelperStatus> =>
    ipcRenderer.invoke('automation:helper-status'),
  collectIntegrationLoginKey: (): Promise<AutomationCaptureResult> =>
    ipcRenderer.invoke('automation:collect-login-key'),
  openAutomationDebugFolder: (): Promise<string> =>
    ipcRenderer.invoke('automation:open-debug-folder'),

  getImportWatcherStatus: (): Promise<ImportWatcherStatus> =>
    ipcRenderer.invoke('import-watcher:get-status'),
  openImportWatcherFolder: (): Promise<ImportWatcherStatus> =>
    ipcRenderer.invoke('import-watcher:open-folder'),
  clearImportWatcherLogs: (): Promise<ImportWatcherStatus> =>
    ipcRenderer.invoke('import-watcher:clear-logs'),
  listHistorySalaryPeriods: (): Promise<HistorySalaryPeriodSummary[]> =>
    ipcRenderer.invoke('history-salary:list-periods'),
  /** 单条记录的「原始字段」——分页列表不带它，点开详情时才取。 */
  getHistorySalaryRecordRaw: (recordId: number): Promise<Record<string, unknown>> =>
    ipcRenderer.invoke('history-salary:get-record-raw', recordId),
  queryHistorySalaryRecords: (query: HistorySalaryRecordQuery): Promise<HistorySalaryRecordPage> =>
    ipcRenderer.invoke('history-salary:query-records', query),
  syncMissingHistorySalary: (): Promise<HistorySalarySyncResult> =>
    ipcRenderer.invoke('history-salary:sync-missing'),
  importHistorySalaryFiles: (): Promise<HistorySalarySyncResult> =>
    ipcRenderer.invoke('history-salary:import-files'),
  resyncHistorySalaryPeriod: (period: HistorySalaryPeriod): Promise<HistorySalarySyncResult> =>
    ipcRenderer.invoke('history-salary:resync-period', period),
  clearAllHistorySalary: (): Promise<HistorySalaryClearResult> =>
    ipcRenderer.invoke('history-salary:clear-all'),
  getUnifiedSyncStatus: (): Promise<UnifiedSyncStatus> =>
    ipcRenderer.invoke('sync:get-status'),
  createUnifiedSyncInitialPackage: (): Promise<SyncInitialActionResult> =>
    ipcRenderer.invoke('sync:create-initial-package'),
  importUnifiedSyncInitialPackage: (): Promise<SyncInitialActionResult> =>
    ipcRenderer.invoke('sync:import-initial-package'),
  chooseUnifiedSyncMedia: (): Promise<UnifiedSyncStatus> =>
    ipcRenderer.invoke('sync:choose-media'),
  runUnifiedSync: (): Promise<UnifiedSyncRunResult> =>
    ipcRenderer.invoke('sync:run'),
  resetUnifiedSync: (): Promise<UnifiedSyncStatus> =>
    ipcRenderer.invoke('sync:reset'),
  listUnifiedSyncConflicts: (query?: import('@shared/sync/runtime').ConflictRead):
    Promise<Array<UnifiedSyncConflict | import('@shared/sync/runtime').ConflictListItem>> =>
    ipcRenderer.invoke('sync:list-conflicts', query),
  resolveUnifiedSyncConflict: (
    conflictId: number,
    decision: 'keep-local' | 'take-peer'
  ): Promise<UnifiedSyncStatus> =>
    ipcRenderer.invoke('sync:resolve-conflict', conflictId, decision),
  getPersonnelExpensePlanPrefill: (options?: { archive?: boolean }): Promise<PersonnelExpensePlanPrefillResult> =>
    ipcRenderer.invoke('personnel-expense-plan:prefill', options),
  getSalaryQuotaMatchLocalSummary: (
    options?: { year?: number; month?: number; runId?: number }
  ): Promise<SalaryQuotaMatchLocalSummary> =>
    ipcRenderer.invoke('salary-quota-match:local-summary', options),
  prepareMonthlyPayrollSalaryPush: (
    runId: number,
    options?: { confirmRetryUnknownBackpay?: boolean }
  ): Promise<MonthlyPayrollSalaryPushPlan> =>
    ipcRenderer.invoke('monthly-payroll:prepare-salary-push', runId, options),
  recordMonthlyPayrollPushFileResult: (runId: number, result: MonthlyPayrollPushFileResult): Promise<void> =>
    ipcRenderer.invoke('monthly-payroll:record-push-file-result', runId, result),

  listWorkflows: (): Promise<WorkflowDefinition[]> => ipcRenderer.invoke('app:list-workflows'),
  runWorkflow: (workflowKey: string, payload?: WorkflowRunPayload): Promise<WorkflowRunResult> =>
    ipcRenderer.invoke('app:run-workflow', workflowKey, payload),
  inspectMonthlyPayrollSourcePeriods: (
    payload?: WorkflowRunPayload
  ): Promise<MonthlyPayrollSourcePeriodInspection> =>
    ipcRenderer.invoke('monthly-payroll:inspect-source-periods', payload),
  openIntegrationExternal: (url: string): Promise<void> =>
    ipcRenderer.invoke('integration:open-external', url),
  execInAllPortalFrames: (
    webContentsId: number,
    code: string,
    install?: { version: string; index: number }
  ): Promise<PortalFrameExecutionResult> =>
    ipcRenderer.invoke('integration:exec-in-all-frames', { webContentsId, code, install }),
  drainAllPortalFrames: (
    webContentsId: number,
    code: string
  ): Promise<
    | { ok: true; results: Array<{ frameUrl: string; value: unknown }> }
    | { ok: false; reason: string }
  > => ipcRenderer.invoke('integration:drain-all-frames', { webContentsId, code }),
  savePortalRecording: (
    json: string,
    defaultFileName?: string
  ): Promise<{ ok: true; path: string } | { ok: false; reason: string; canceled?: boolean }> =>
    ipcRenderer.invoke('integration:save-recording', { json, defaultFileName }),
  capturePortalRecordingScreenshot: (
    webContentsId: number,
    options: { sessionId: string; sequence: number; kind?: string }
  ): Promise<{
    ok: true
    path: string
    fileName: string
    folder: string
  } | { ok: false; reason: string }> =>
    ipcRenderer.invoke('integration:capture-recording-screenshot', {
      webContentsId,
      ...options
    }),
  startPortalNativeRecording: (
    sessionId: string,
    webContentsIds: number[],
    installCode?: string
  ): Promise<{ ok: true; attached: number; tracked: number } | { ok: false; reason: string }> =>
    ipcRenderer.invoke('integration:native-recorder-start', { sessionId, webContentsIds, installCode }),
  drainPortalNativeRecording: (
    sessionId: string
  ): Promise<{ ok: true; events: Array<Record<string, unknown>> }> =>
    ipcRenderer.invoke('integration:native-recorder-drain', { sessionId }),
  stopPortalNativeRecording: (
    sessionId: string
  ): Promise<{ ok: true; events: Array<Record<string, unknown>> }> =>
    ipcRenderer.invoke('integration:native-recorder-stop', { sessionId }),
  onWebviewDownloadDone: (
    handler: (payload: {
      ok: boolean
      state: string
      originalName: string
      savedPath: string
      url: string
      kind?: string
      isBudget?: boolean
      reason?: string
      unitName?: string
    }) => void
  ): (() => void) => {
    const listener = (
      _event: unknown,
      payload: {
        ok: boolean
        state: string
        originalName: string
        savedPath: string
        url: string
        kind?: string
        isBudget?: boolean
        reason?: string
        unitName?: string
      }
    ): void => handler(payload)
    ipcRenderer.on('integration:webview-download-done', listener)
    return () => ipcRenderer.removeListener('integration:webview-download-done', listener)
  },
  onWebviewOpenTabRequest: (
    handler: (payload: { sourceWebContentsId: number; url: string; disposition?: string }) => void
  ): (() => void) => {
    const listener = (
      _event: unknown,
      payload: { sourceWebContentsId: number; url: string; disposition?: string }
    ): void => handler(payload)
    ipcRenderer.on('integration:webview-open-tab', listener)
    return () => ipcRenderer.removeListener('integration:webview-open-tab', listener)
  },
  parseInsuranceImportXlsx: (
    filePath: string
  ): Promise<
    | { ok: true; records: Array<Record<string, string>> }
    | { ok: false; reason: string }
  > => ipcRenderer.invoke('insurance-push:parse-xlsx', { filePath }),
  readVoucherXlsx: (
    filePath: string
  ): Promise<
    | { ok: true; base64: string; fileName: string; size: number }
    | { ok: false; reason: string }
  > => ipcRenderer.invoke('voucher-push:read-xlsx', { filePath }),
  /** 只读核对本地三张工资表，不触发门户导出或数据写入。 */
  getSalaryImportProgress: (): Promise<import('@shared/types').SalaryImportProgress> =>
    ipcRenderer.invoke('integrated-salary:progress'),
  // 临时人员工资社保。只在单位设置了「有临时人员」时才会被调用。
  previewTemporaryPayrollImport: (
    fileName: string,
    period?: string
  ): Promise<import('@shared/temporaryPayroll').TemporaryPayrollImportPreview> =>
    ipcRenderer.invoke('temporary-payroll:preview-import', fileName, period),
  commitTemporaryPayrollImport: (
    fileName: string,
    period?: string,
    options?: import('@shared/temporaryPayrollLedger').TemporaryPayrollImportOptions
  ): Promise<import('@shared/temporaryPayroll').TemporaryPayrollImportResult> =>
    ipcRenderer.invoke('temporary-payroll:commit-import', fileName, period, options),
  reconcileTemporaryPayroll: (
    period: string,
    declarationFileName: string
  ): Promise<import('@shared/insuranceDeclaration').TemporaryPayrollReconcileReport> =>
    ipcRenderer.invoke('temporary-payroll:reconcile', period, declarationFileName),
  deleteTemporaryPayrollRecords: (request: import('@shared/temporaryPayrollReport').TemporaryPayrollDeleteRequest): Promise<void> => ipcRenderer.invoke('temporary-payroll:delete-records', request),
  deleteTemporaryPayrollOutputs: (request: import('@shared/temporaryPayrollReport').TemporaryPayrollOutputDeleteRequest): Promise<{ deletedOutputIds: number[] }> => ipcRenderer.invoke('temporary-payroll:delete-outputs', request),
  getTemporaryPayrollOutputBundle: (outputId: number): Promise<import('@shared/payrollReportComposition').SchoolHireReportBundle> => ipcRenderer.invoke('temporary-payroll:output-bundle', outputId),
  exportCombinedPayrollReport: (request: import('@shared/temporaryPayrollReport').PayrollCombinedExportRequest): Promise<{ filePath: string }> => ipcRenderer.invoke('temporary-payroll:export-combined', request),
  previewTemporaryPayrollTax: (request: import('@shared/temporaryPayrollReport').TemporaryPayrollReportRequest): Promise<import('@shared/temporaryPayrollReport').TemporaryPayrollTaxReview> => ipcRenderer.invoke('temporary-payroll:preview-tax', request),
  closeTemporaryPayrollMonth: (request: { outputId: number }): Promise<import('@shared/temporaryPayrollReport').SchoolHireMonthCloseResult> => ipcRenderer.invoke('temporary-payroll:close-month', request),
  generateTemporaryPayrollAccounting: (request: import('@shared/temporaryPayrollReport').TemporaryPayrollAccountingRequest): Promise<import('@shared/temporaryPayrollReport').TemporaryPayrollAccountingResult> => ipcRenderer.invoke('temporary-payroll:generate-accounting', request),
  setTemporaryPayrollVoucherPush: (request: import('@shared/temporaryPayrollReport').TemporaryPayrollVoucherPushInput): Promise<import('@shared/temporaryPayrollReport').TemporaryPayrollVoucherPushResult> => ipcRenderer.invoke('temporary-payroll:set-voucher-push', request),
  listTemporaryPayrollOutputs: (): Promise<import('@shared/temporaryPayrollReport').TemporaryPayrollOutputHistory[]> => ipcRenderer.invoke('temporary-payroll:list-outputs'),
  listTemporaryPayrollLedgerPeriods: (): Promise<import('@shared/temporaryPayrollLedger').TemporaryPayrollLedgerPeriod[]> =>
    ipcRenderer.invoke('temporary-payroll:list-ledger-periods'),
  getTemporaryPayrollLedger: (
    input: import('@shared/temporaryPayrollLedger').GetTemporaryPayrollLedgerInput
  ): Promise<import('@shared/temporaryPayrollLedger').TemporaryPayrollLedger> =>
    ipcRenderer.invoke('temporary-payroll:get-ledger', input),
  saveTemporaryPayrollLedger: (
    input: import('@shared/temporaryPayrollLedger').SaveTemporaryPayrollLedgerInput
  ): Promise<import('@shared/temporaryPayrollLedger').TemporaryPayrollLedger> =>
    ipcRenderer.invoke('temporary-payroll:save-ledger', { salary: input }),
  getTemporaryPayrollReportHtml: (
    request: import('@shared/temporaryPayrollReport').TemporaryPayrollReportRequest
  ): Promise<import('@shared/temporaryPayrollReport').TemporaryPayrollHtmlResult> =>
    ipcRenderer.invoke('temporary-payroll:get-report-html', request),
  exportTemporaryPayrollReportExcel: (
    request: import('@shared/temporaryPayrollReport').TemporaryPayrollReportRequest
  ): Promise<import('@shared/temporaryPayrollReport').TemporaryPayrollFileResult> =>
    ipcRenderer.invoke('temporary-payroll:export-report-excel', request),
  exportTemporaryPayrollReportPdf: (
    request: import('@shared/temporaryPayrollReport').TemporaryPayrollReportRequest
  ): Promise<import('@shared/temporaryPayrollReport').TemporaryPayrollFileResult> =>
    ipcRenderer.invoke('temporary-payroll:export-report-pdf', request),
  printTemporaryPayrollReport: (
    request: import('@shared/temporaryPayrollReport').TemporaryPayrollReportRequest
  ): Promise<import('@shared/temporaryPayrollReport').TemporaryPayrollPrintResult> =>
    ipcRenderer.invoke('temporary-payroll:print-report', request),
  getUnitSettings: (): Promise<UnitSettings> => ipcRenderer.invoke('unit-settings:get'),
  getUnitSettingsLockState: (): Promise<UnitSettingsLockState> =>
    ipcRenderer.invoke('unit-settings:lock-state'),
  resolveSchoolUnitSettings: (budgetUnitCode: string): Promise<Partial<UnitSettings> | null> =>
    ipcRenderer.invoke('unit-settings:resolve-school', budgetUnitCode),
  setUnitSettings: (settings: UnitSettings): Promise<UnitSettings> =>
    ipcRenderer.invoke('unit-settings:set', settings),
  getExternalSiteUrls: (): Promise<ExternalSiteUrls> => ipcRenderer.invoke('external-sites:get'),
  setExternalSiteUrls: (urls: ExternalSiteUrls): Promise<ExternalSiteUrls> =>
    ipcRenderer.invoke('external-sites:set', urls),
  getExternalSiteCredentials: (): Promise<ExternalSiteCredentialsMeta> =>
    ipcRenderer.invoke('external-site-cred:get'),
  setExternalSiteCredential: (
    input: ExternalSiteCredentialInput
  ): Promise<ExternalSiteCredentialMeta> => ipcRenderer.invoke('external-site-cred:set', input),
  getVoucherCheckRuleLibrary: (): Promise<VoucherCheckRuleLibrary> =>
    ipcRenderer.invoke('voucher-check-rules:get'),
  getAutoVoucherGenerateRuleLibrary: (): Promise<AutoVoucherGenerateRuleLibrary> =>
    ipcRenderer.invoke('auto-voucher-generate-rules:get'),
  getRuleLibrary: (): Promise<UnifiedRuleLibrary> =>
    ipcRenderer.invoke('rule-library:get'),
  setRuleLibrary: (library: UnifiedRuleLibrary): Promise<UnifiedRuleLibrary> =>
    ipcRenderer.invoke('rule-library:set', library),
  resetRuleLibrary: (): Promise<UnifiedRuleLibrary> =>
    ipcRenderer.invoke('rule-library:reset'),
  exportRuleLibrary: (): Promise<UnifiedRuleLibraryFileResult> =>
    ipcRenderer.invoke('rule-library:export'),
  importRuleLibrary: (): Promise<UnifiedRuleLibraryFileResult> =>
    ipcRenderer.invoke('rule-library:import'),
  getMonthlyPayrollSettings: (): Promise<MonthlyPayrollSettings> =>
    ipcRenderer.invoke('monthly-payroll:settings:get'),
  // 合并式更新：只传要改的字段，未传的保持原值（见 monthlyPayrollSettings.ts）。
  setMonthlyPayrollSettings: (
    settings: Partial<MonthlyPayrollSettings>
  ): Promise<MonthlyPayrollSettings> =>
    ipcRenderer.invoke('monthly-payroll:settings:set', settings),
  listMonthlyPayrollRuns: (period?: { year: number; month: number }): Promise<MonthlyPayrollRun[]> =>
    ipcRenderer.invoke('monthly-payroll:list-runs', period),
  prewarmMonthlyPayrollPrintSummary: (payload: {
    salaryWorkbookPath?: string
    taxWorkbookPath?: string
  }): Promise<void> => ipcRenderer.invoke('monthly-payroll:prewarm-print-summary', payload),
  listMonthlyPayrollSourceVersions: (
    year: number,
    month: number
  ): Promise<MonthlyPayrollSourceVersion[]> =>
    ipcRenderer.invoke('monthly-payroll:list-source-versions', year, month),
  setMonthlyPayrollSourceVersionCurrent: (id: number): Promise<MonthlyPayrollSourceVersion> =>
    ipcRenderer.invoke('monthly-payroll:set-source-version-current', id),
  updateMonthlyPayrollPushStatus: (
    id: number,
    target: MonthlyPayrollPushTarget,
    status: MonthlyPayrollPushStatus
  ): Promise<MonthlyPayrollRun> =>
    ipcRenderer.invoke('monthly-payroll:update-push-status', id, target, status),
  updateMonthlyPayrollReviewStatus: (
    id: number,
    status: MonthlyPayrollReviewStatus
  ): Promise<MonthlyPayrollRun> =>
    ipcRenderer.invoke('monthly-payroll:update-review-status', id, status),
  assertMonthlyPayrollRunPushable: (id: number): Promise<MonthlyPayrollPushGuardResult> =>
    ipcRenderer.invoke('monthly-payroll:assert-pushable', id),
  deleteMonthlyPayrollRun: (id: number): Promise<boolean> =>
    ipcRenderer.invoke('monthly-payroll:delete-run', id),
  archiveMonthlyPayrollRun: (id: number): Promise<MonthlyPayrollArchiveResult> =>
    ipcRenderer.invoke('monthly-payroll:archive-run', id),
  cancelMonthlyPayrollMonthClose: (id: number): Promise<MonthlyPayrollRun> =>
    ipcRenderer.invoke('monthly-payroll:cancel-month-close', id),
  getMonthlyPayrollRunReport: (id: number): Promise<MonthlyPayrollReportResult | null> =>
    ipcRenderer.invoke('monthly-payroll:get-run-report', id),
  /** 从月结快照把四个一体化导入文件重出到本机（同步过来的记录没有文件，推送前先调它）。 */
  exportMonthlyPayrollImportFiles: (id: number): Promise<MonthlyPayrollImportFileResult> =>
    ipcRenderer.invoke('monthly-payroll:export-import-files', id),
  getSalaryWorkbookPrintPageSummary: (request: {
    integratedPeriod?: { year: number; month: number }
    salaryWorkbookPath: string
    salaryWorkbookFallbackPaths?: string[]
    taxWorkbookPath?: string
    taxWorkbookFallbackPaths?: string[]
    paper: SalaryPrintPaper
    extraSheets?: SalaryPrintExtraSheet[]
    extraSheetsOnly?: boolean
    printProfiles?: Partial<Record<ReportPrintKind, ReportPrintProfile>>
    onlySheetCandidates?: string[]
  }): Promise<MonthlyPayrollSalaryPrintPageSummary> =>
    ipcRenderer.invoke('monthly-payroll:salary-print-page-summary', request),
  // 工资表 HTML 打印（不依赖驱动自定义纸；paper: 'a4' | 'small'=210×130）。
  printSalaryWorkbookHtml: (request: {
    integratedPeriod?: { year: number; month: number }
    salaryWorkbookPath: string
    salaryWorkbookFallbackPaths?: string[]
    taxWorkbookPath?: string
    taxWorkbookFallbackPaths?: string[]
    paper: SalaryPrintPaper
    extraSheets?: SalaryPrintExtraSheet[]
    extraSheetsOnly?: boolean
    printProfiles?: Partial<Record<ReportPrintKind, ReportPrintProfile>>
    onlySheetCandidates?: string[]
    printerName?: string
    pageRanges?: Array<{ from: number; to: number }>
  }): Promise<void> => ipcRenderer.invoke('monthly-payroll:print-salary-html', request),
  // 获取与打印、PDF 同源的网页版工资表，供报表页签内嵌显示。
  getSalaryWorkbookHtml: (request: {
    integratedPeriod?: { year: number; month: number }
    salaryWorkbookPath: string
    salaryWorkbookFallbackPaths?: string[]
    taxWorkbookPath?: string
    taxWorkbookFallbackPaths?: string[]
    paper: SalaryPrintPaper
    extraSheets?: SalaryPrintExtraSheet[]
    extraSheetsOnly?: boolean
    printProfiles?: Partial<Record<ReportPrintKind, ReportPrintProfile>>
    onlySheetCandidates?: string[]
  }): Promise<string> => ipcRenderer.invoke('monthly-payroll:get-salary-html', request),
  // 工资表导出 PDF（落「数据输出」，返回文件路径）。
  exportSalaryWorkbookPdf: (request: {
    integratedPeriod?: { year: number; month: number }
    salaryWorkbookPath: string
    salaryWorkbookFallbackPaths?: string[]
    taxWorkbookPath?: string
    taxWorkbookFallbackPaths?: string[]
    paper: SalaryPrintPaper
    extraSheets?: SalaryPrintExtraSheet[]
    extraSheetsOnly?: boolean
    printProfiles?: Partial<Record<ReportPrintKind, ReportPrintProfile>>
    extraSheetsBeforeWorkbook?: boolean
  }): Promise<{ pdfPath: string }> =>
    ipcRenderer.invoke('monthly-payroll:export-salary-pdf', request),
  // 工资报账页「导出Excel」（本地数据模式，落「数据输出」，返回文件路径）。
  exportSalaryExcel: (period: { year: number; month: number }): Promise<{ filePath: string; sheetNames: string[] }> =>
    ipcRenderer.invoke('monthly-payroll:export-salary-excel', period),
  previewSalaryBrief: (input: SalaryBriefPreviewInput): Promise<SalaryBriefPreview> =>
    ipcRenderer.invoke('salary-brief:preview', input),
  applySalaryBrief: (input: SalaryBriefApplyInput): Promise<SalaryBriefApplyResult> =>
    ipcRenderer.invoke('salary-brief:apply', input),
  revertLastSalaryBrief: (): Promise<SalaryBriefRevertResult> => ipcRenderer.invoke('salary-brief:revert-last'),
  parseSalaryRosters: (input: SalaryBriefParseRostersInput): Promise<SalaryBriefParseRostersResult> =>
    ipcRenderer.invoke('salary-brief:parse-rosters', input),
  previewSalaryBriefWithBackpay: (input: SalaryBriefBackpayPreviewInput): Promise<SalaryBriefBackpayPreview> =>
    ipcRenderer.invoke('salary-brief:preview-with-backpay', input),
  recalcSalaryBriefWithOverrides: (input: SalaryBriefBackpayPreviewInput): Promise<SalaryBriefBackpayPreview> =>
    ipcRenderer.invoke('salary-brief:recalc-with-overrides', input),
  applySalaryBriefWithBackpay: (input: SalaryBriefBackpayApplyInput): Promise<SalaryBriefBackpayApplyResult> =>
    ipcRenderer.invoke('salary-brief:apply-with-backpay', input),
  exportSalaryAdjustmentChangeDetail: (input: SalaryBriefExportChangeDetailInput): Promise<SalaryBriefExportResult> =>
    ipcRenderer.invoke('salary-brief:export-change-detail', input),
  exportFiscalBackpayWorkbook: (input: SalaryBriefExportFiscalBackpayInput): Promise<SalaryBriefExportResult> =>
    ipcRenderer.invoke('salary-brief:export-fiscal-backpay', input),
  exportAnnualPromotionStatsWorkbook: (input: SalaryBriefExportFiscalBackpayInput): Promise<SalaryBriefExportResult> =>
    ipcRenderer.invoke('salary-brief:export-annual-stats', input),
  exportAdjustedIntegratedSalaryWorkbook: (input: SalaryBriefExportFiscalBackpayInput): Promise<SalaryBriefExportResult> =>
    ipcRenderer.invoke('salary-brief:export-integrated-salary', input),
  listSavedSalaryBriefs: (): Promise<SavedSalaryBriefSummary[]> =>
    ipcRenderer.invoke('salary-brief:store-list'),
  saveSalaryBriefToStore: (filePath: string): Promise<SavedSalaryBriefSummary> =>
    ipcRenderer.invoke('salary-brief:store-save', filePath),
  setCurrentSavedSalaryBrief: (id: string): Promise<SavedSalaryBriefSummary[]> =>
    ipcRenderer.invoke('salary-brief:store-set-current', id),
  deleteSavedSalaryBrief: (id: string): Promise<SavedSalaryBriefSummary[]> =>
    ipcRenderer.invoke('salary-brief:store-delete', id),
  previewTownshipCheck: (): Promise<TownshipCheckPreview> => ipcRenderer.invoke('township-check:preview'),
  applyTownshipCheck: (input: { selectedKeys: string[] }): Promise<TownshipCheckApplyResult> =>
    ipcRenderer.invoke('township-check:apply', input),
  revertLastTownshipCheck: (): Promise<TownshipCheckRevertResult> => ipcRenderer.invoke('township-check:revert-last'),
  previewRetireeHousing: (input: { filePath: string }): Promise<RetireeHousingPreview> =>
    ipcRenderer.invoke('retiree-housing:preview', input),
  applyRetireeHousing: (input: RetireeHousingApplyInput): Promise<RetireeHousingApplyResult> =>
    ipcRenderer.invoke('retiree-housing:apply', input),
  revertLastRetireeHousing: (): Promise<RetireeHousingRevertResult> => ipcRenderer.invoke('retiree-housing:revert-last'),
  chooseAnnualAdjustmentFiles: (
    request: AnnualAdjustmentChooseFilesRequest
  ): Promise<AnnualAdjustmentFilePick[] | null> =>
    ipcRenderer.invoke('annual-adjustment:choose-files', request),
  generatePersonalTaxImport: (
    input: PersonalTaxImportGenerateInput
  ): Promise<PersonalTaxImportGenerateResult> =>
    ipcRenderer.invoke('personal-tax:generate-import', input),
  previewInsuranceAssessment: (input: AssessmentInput): Promise<AssessmentPreview> => ipcRenderer.invoke('insurance-assessment:preview', input),
  exportInsuranceAssessment: (input: AssessmentToken): Promise<AssessmentPreview> => ipcRenderer.invoke('insurance-assessment:export', input),
  applyInsuranceAssessment: (input: AssessmentToken): Promise<AssessmentPreview> => ipcRenderer.invoke('insurance-assessment:apply', input),
  listInsuranceFinalResults: (): Promise<InsuranceFinalResult[]> => ipcRenderer.invoke('insurance-assessment:results'),
  changeInsuranceFinalResult: (input: InsuranceResultAction): Promise<InsuranceFinalResult> => ipcRenderer.invoke('insurance-assessment:result-action', input),
  previewSocialInsuranceBase: (input: SocialBasePreviewInput): Promise<SocialBasePreview> =>
    ipcRenderer.invoke('social-base:preview', input),
  applySocialInsuranceBase: (input: SocialBaseApplyInput): Promise<SocialBaseApplyResult> =>
    ipcRenderer.invoke('social-base:apply', input),
  exportSocialInsuranceBase: (input: SocialBaseExportInput): Promise<SocialBaseApplyResult> =>
    ipcRenderer.invoke('social-base:export', input),
  generatePerformancePayrollFromHistory: (
    input: PerformancePayrollHistoryGenerateInput
  ): Promise<PerformancePayrollGenerateResult> =>
    ipcRenderer.invoke('performance-payroll:generate-from-history', input),
  listPayrollAnnualReportYears: (): Promise<PayrollAnnualReportYearSummary[]> =>
    ipcRenderer.invoke('annual-report:list-years'),
  listPayrollAnnualReportBasePeriods: (): Promise<PayrollAnnualReportBasePeriodOption[]> =>
    ipcRenderer.invoke('annual-report:list-base-periods'),
  getPayrollAnnualReport: (year: number): Promise<PayrollAnnualReportDetail | null> =>
    ipcRenderer.invoke('annual-report:get', year),
  generatePayrollAnnualReport: (
    input: PayrollAnnualReportGenerateInput
  ): Promise<PayrollAnnualReportGenerateResult> =>
    ipcRenderer.invoke('annual-report:generate', input),
  savePayrollAnnualReportRows: (
    input: PayrollAnnualReportSaveRowsInput
  ): Promise<PayrollAnnualReportDetail> =>
    ipcRenderer.invoke('annual-report:save-rows', input),
  exportPayrollAnnualReport: (
    input: PayrollAnnualReportExportInput
  ): Promise<PayrollAnnualReportExportResult> =>
    ipcRenderer.invoke('annual-report:export', input),
  openLocalPath: (path: string): Promise<string> => ipcRenderer.invoke('app:open-path', path),
  openSalaryPeriodFolder: (year: number, month: number): Promise<string> =>
    ipcRenderer.invoke('salary-output:open-period-folder', year, month),
  appendPushLog: (line: string): Promise<void> => ipcRenderer.invoke('push-log:append', line),
  appendAppLog: (source: string, line: string): Promise<void> =>
    ipcRenderer.invoke('app-log:append', source, line),
  openPushLogFolder: (): Promise<string> => ipcRenderer.invoke('push-log:open-folder'),
  listPrinters: (): Promise<PrinterSummary[]> => ipcRenderer.invoke('print:list-printers'),
  listSystemPrintFonts: (forceRefresh = false): Promise<SystemPrintFont[]> => ipcRenderer.invoke('print:list-system-fonts', forceRefresh),
  printCurrentView: (request?: PrintRequest): Promise<void> =>
    ipcRenderer.invoke('print:current-view', request ?? {}),
  getMonthlyPayrollPrintSettings: (): Promise<MonthlyPayrollPrintSettings> =>
    ipcRenderer.invoke('monthly-payroll:print-settings:get'),
  setMonthlyPayrollPrintSettings: (
    settings: Partial<MonthlyPayrollPrintSettings>
  ): Promise<MonthlyPayrollPrintSettings> =>
    ipcRenderer.invoke('monthly-payroll:print-settings:set', settings),

  listWorksheetRecords: (
    worksheetId: string,
    query?: WorksheetRecordsQuery
  ): Promise<WorksheetRecordsResult> =>
    ipcRenderer.invoke('worksheet:list-records', worksheetId, query),
  createWorksheetRecord: (
    worksheetId: string,
    values: Record<string, WorksheetRecordValue>
  ): Promise<WorksheetMutationResult & { recordId: number }> =>
    ipcRenderer.invoke('worksheet:create-record', worksheetId, values),
  updateWorksheetRecord: (
    worksheetId: string,
    recordId: number,
    values: Record<string, WorksheetRecordValue>
  ): Promise<WorksheetMutationResult> =>
    ipcRenderer.invoke('worksheet:update-record', worksheetId, recordId, values),
  deleteWorksheetRecord: (
    worksheetId: string,
    recordId: number
  ): Promise<WorksheetMutationResult> =>
    ipcRenderer.invoke('worksheet:delete-record', worksheetId, recordId),
  deleteWorksheetRecords: (
    worksheetId: string,
    recordIds: number[]
  ): Promise<WorksheetMutationResult> =>
    ipcRenderer.invoke('worksheet:delete-records', worksheetId, recordIds),
  previewActiveRetirementTransfer: (
    recordId: number
  ): Promise<ActiveRetirementTransferPreview> =>
    ipcRenderer.invoke('worksheet:preview-active-retirement-transfer', recordId),
  retireActiveEmployee: (
    recordId: number
  ): Promise<ActiveRetirementTransferResult> =>
    ipcRenderer.invoke('worksheet:retire-active-employee', recordId),
  clearWorksheet: (worksheetId: string): Promise<WorksheetMutationResult> =>
    ipcRenderer.invoke('worksheet:clear', worksheetId),
  exportWorksheet: (
    worksheetId: string,
    view?: string
  ): Promise<{ filePath: string; rowCount: number } | null> =>
    ipcRenderer.invoke('worksheet:export', worksheetId, view),
  wipeAllData: (): Promise<{ tables: number; rows: number }> =>
    ipcRenderer.invoke('system:wipe-all'),
  listRecycleBinBatches: (limit?: number): Promise<RecycleBinBatch[]> =>
    ipcRenderer.invoke('recycle-bin:list-batches', limit),
  restoreRecycleBinBatch: (batchId: number): Promise<RecycleBinRestoreResult> =>
    ipcRenderer.invoke('recycle-bin:restore-batch', batchId),
  previewActiveRetirementRevert: (batchId: number): Promise<ActiveRetirementRevertPreview> =>
    ipcRenderer.invoke('recycle-bin:preview-retirement-revert', batchId),
  revertActiveRetirement: (batchId: number): Promise<ActiveRetirementRevertResult> =>
    ipcRenderer.invoke('recycle-bin:revert-retirement', batchId),
  saveWorksheetFields: (worksheetId: string, fields: WorksheetField[]): Promise<AppSummary> =>
    ipcRenderer.invoke('worksheet:save-fields', worksheetId, fields),

  fillTownshipIdCardsByHrName: (): Promise<TownshipIdCardFillResult> =>
    ipcRenderer.invoke('township-sync:fill-id-cards'),
  listFullBackups: (): Promise<BackupSummary[]> => ipcRenderer.invoke('backup:list-full'),
  createFullBackup: (): Promise<FullBackupSummary | null> =>
    ipcRenderer.invoke('backup:create-full'),
  restoreFullBackup: (fileName?: string): Promise<FullBackupSummary | null> =>
    ipcRenderer.invoke('backup:restore-full', fileName),

  listLookupFailures: (
    query?: LookupFailureQuery
  ): Promise<{ total: number; rows: LookupFailureEntry[] }> =>
    ipcRenderer.invoke('archive:list-lookup-failures', query ?? {}),

  payrollArchive: {
    getAutomaticSyncTargets: (): Promise<Array<{ pageId: string; batchId: string; revision: string }>> =>
      ipcRenderer.invoke('payroll-archive:auto-sync-targets'),
    runAutomaticBackup: (): Promise<{ status: 'empty' | 'unchanged' | 'saved'; savedAt?: string }> =>
      ipcRenderer.invoke('payroll-archive:auto-backup'),
    getOverview: (): Promise<import('@shared/archiveTypes').ArchiveOverview> =>
      ipcRenderer.invoke('payroll-archive:overview'),
    listBatches: (): Promise<import('@shared/archiveTypes').ArchiveBatchSummary[]> =>
      ipcRenderer.invoke('payroll-archive:list-batches'),
    extractPayrollBatch: (
      batchId: string
    ): Promise<import('@shared/archiveTypes').ArchiveBatchPayrollSummary> =>
      ipcRenderer.invoke('payroll-archive:extract-payroll-batch', batchId),
    checkYearReadiness: (year: number, revision: string): Promise<import('@shared/archiveTypes').ArchivePayrollYearReadiness | null> =>
      ipcRenderer.invoke('payroll-archive:year-readiness', year, revision),
    getYearReadiness: (
      year?: number
    ): Promise<import('@shared/archiveTypes').ArchivePayrollYearReadiness> =>
      ipcRenderer.invoke('payroll-archive:year-readiness', year),
    pickAndStageToImportFolder: (options?: {
      mode?: 'all' | 'image' | 'excel'
      title?: string
    }): Promise<import('@shared/archiveTypes').ArchiveStageImportFolderResult> =>
      ipcRenderer.invoke('payroll-archive:pick-stage-import-folder', options),
    dropStageToImportFolder: (
      items: Array<{ fileName: string; base64: string }>
    ): Promise<import('@shared/archiveTypes').ArchiveStageImportFolderResult> =>
      ipcRenderer.invoke('payroll-archive:drop-stage-import-folder', items),
    listPages: (batchId: string): Promise<import('@shared/archiveTypes').ArchivePageSummary[]> =>
      ipcRenderer.invoke('payroll-archive:list-pages', batchId),
    getPageDetail: (pageId: string): Promise<import('@shared/archiveTypes').ArchivePageDetail> =>
      ipcRenderer.invoke('payroll-archive:get-page-detail', pageId),
    listPeople: (keyword?: string): Promise<import('@shared/archiveTypes').ArchivePersonSummary[]> =>
      ipcRenderer.invoke('payroll-archive:list-people', keyword),
    getPersonTimeline: (personId: string): Promise<import('@shared/archiveTypes').ArchivePersonTimeline> =>
      ipcRenderer.invoke('payroll-archive:person-timeline', personId),
    viewOriginal: (fileId: string, knownSha256?: string): Promise<import('@shared/archiveTypes').ArchiveOriginalPreview> =>
      ipcRenderer.invoke('payroll-archive:view-original', fileId, knownSha256),
    pickAndImport: (
      batchId: string
    ): Promise<import('@shared/archiveTypes').ArchiveBatchImportResult | { cancelled: true }> =>
      ipcRenderer.invoke('payroll-archive:pick-and-import', batchId),
    recordManualRow: (input: {
      pageId: string
      kind: import('@shared/archiveTypes').ArchiveRowKind
      cells: string[]
      template?: string
    }): Promise<{ runId: string; rowIds: string[] }> =>
      ipcRenderer.invoke('payroll-archive:record-manual-row', input),
    saveRevision: (
      input: import('@shared/archiveTypes').ArchiveSaveRevisionInput
    ): Promise<import('@shared/archiveTypes').ArchiveRowRevisionItem> =>
      ipcRenderer.invoke('payroll-archive:save-revision', input),
    createPerson: (
      input: import('@shared/archiveTypes').ArchiveCreatePersonInput
    ): Promise<import('@shared/archiveTypes').ArchivePersonSummary> =>
      ipcRenderer.invoke('payroll-archive:create-person', input),
    confirmBinding: (
      input: import('@shared/archiveTypes').ArchiveConfirmBindingInput
    ): Promise<{ bindingId: string }> =>
      ipcRenderer.invoke('payroll-archive:confirm-binding', input),
    revokeBinding: (
      input: import('@shared/archiveTypes').ArchiveRevokeBindingInput
    ): Promise<{ ok: true }> =>
      ipcRenderer.invoke('payroll-archive:revoke-binding', input),
    recordEvent: (
      input: import('@shared/archiveTypes').ArchiveRecordEventInput
    ): Promise<{ eventId: string }> =>
      ipcRenderer.invoke('payroll-archive:record-event', input),
    auditOriginals: (): Promise<import('@shared/archiveTypes').ArchiveAuditSummary> =>
      ipcRenderer.invoke('payroll-archive:audit-originals'),
    exportOfflineBackup: (): Promise<import('@shared/archiveTypes').ArchiveOfflineExportResult> =>
      ipcRenderer.invoke('payroll-archive:export-offline-backup'),
    restoreOfflineBackup: (
      mode?: 'fresh-directory' | 'replace-archive-only'
    ): Promise<import('@shared/archiveTypes').ArchiveOfflineRestoreResult> =>
      ipcRenderer.invoke('payroll-archive:restore-offline-backup', mode),
    getOcrStatus: (): Promise<import('@shared/archiveTypes').ArchiveOcrEngineStatus> =>
      ipcRenderer.invoke('payroll-archive:ocr-status'),
    runPageOcr: (
      pageId: string,
      options?: { forcedTurn?: 0 | 1 | 2 | 3 }
    ): Promise<import('@shared/archiveTypes').ArchivePageOcrResult> =>
      ipcRenderer.invoke('payroll-archive:run-page-ocr', pageId, options?.forcedTurn),
    cancelOcr: (jobId: string): Promise<{ cancelled: boolean }> =>
      ipcRenderer.invoke('payroll-archive:cancel-ocr', jobId),
    getPersonHistoryMatch: (
      personId: string
    ): Promise<import('@shared/archiveTypes').ArchivePersonHistoryMatchReport> =>
      ipcRenderer.invoke('payroll-archive:person-history-match', personId),
    rebuildMatchIndex: (): Promise<import('@shared/archiveTypes').ArchiveRebuildMatchIndexResult> =>
      ipcRenderer.invoke('payroll-archive:rebuild-match-index'),
    lookupBySalaryPerson: (
      input: import('@shared/archiveTypes').ArchiveSalaryPersonLookupInput
    ): Promise<import('@shared/archiveTypes').ArchiveSalaryPersonLookupResult> =>
      ipcRenderer.invoke('payroll-archive:lookup-by-salary-person', input),
    listSalaryCandidates: (): Promise<import('@shared/archiveTypes').ArchiveSalaryCandidatePerson[]> =>
      ipcRenderer.invoke('payroll-archive:list-salary-candidates'),
    batchCreatePeople: (
      items: import('@shared/archiveTypes').ArchiveBatchCreatePersonItem[]
    ): Promise<import('@shared/archiveTypes').ArchiveBatchCreatePeopleResult> =>
      ipcRenderer.invoke('payroll-archive:batch-create-people', items),
    runBatchOcr: (input: {
      batchId: string
      onlyUnprocessed?: boolean
    }): Promise<import('@shared/archiveTypes').ArchiveBatchOcrResult> =>
      ipcRenderer.invoke('payroll-archive:run-batch-ocr', input),
    cancelBatchOcr: (batchId: string): Promise<{ cancelled: boolean }> =>
      ipcRenderer.invoke('payroll-archive:cancel-batch-ocr', batchId),
    markRowVoided: (input: {
      pageId: string
      rowId: string
      runId: string
      reason?: string
    }): Promise<import('@shared/archiveTypes').ArchiveRowRevisionItem> =>
      ipcRenderer.invoke('payroll-archive:mark-row-voided', input),
    getWatcherStatus: (): Promise<import('@shared/archiveTypes').ArchiveImportWatcherStatus> =>
      ipcRenderer.invoke('payroll-archive:watcher:status'),
    setWatcherEnabled: (
      enabled: boolean
    ): Promise<import('@shared/archiveTypes').ArchiveImportWatcherStatus> =>
      ipcRenderer.invoke('payroll-archive:watcher:set-enabled', enabled),
    scanWatchFolderNow: (): Promise<{
      queuedCount: number
      status: import('@shared/archiveTypes').ArchiveImportWatcherStatus
    }> => ipcRenderer.invoke('payroll-archive:watcher:scan-now'),
    openWatchFolder: (): Promise<{ ok: true; folderPath: string }> =>
      ipcRenderer.invoke('payroll-archive:watcher:open-folder'),
    dropImportImages: (input: {
      batchId: string
      items: import('@shared/archiveTypes').ArchiveDropImportItem[]
    }): Promise<import('@shared/archiveTypes').ArchiveBatchImportResult> =>
      ipcRenderer.invoke('payroll-archive:drop-import', input),
    listTeachers: (): Promise<import('@shared/archiveTypes').ArchiveTeacherCandidate[]> =>
      ipcRenderer.invoke('payroll-archive:list-teachers'),
    autoMatchPage: (pageId: string): Promise<import('@shared/archiveTypes').ArchiveAutoMatchSummary> =>
      ipcRenderer.invoke('payroll-archive:auto-match-page', pageId),
    assignRowTeacher: (input: {
      pageId: string
      rowId: string
      runId: string
      teacherKey: string
    }): Promise<import('@shared/archiveTypes').ArchivePageDetail> =>
      ipcRenderer.invoke('payroll-archive:assign-row-teacher', input),
    fixRowAndRematch: (input: {
      pageId: string
      rowId: string
      runId: string
      reviewedCells: string[]
    }): Promise<import('@shared/archiveTypes').ArchivePageDetail> =>
      ipcRenderer.invoke('payroll-archive:fix-row-and-rematch', input),
    setRowLocalOnly: (input: {
      pageId: string
      rowId: string
      localOnly: boolean
    }): Promise<import('@shared/archiveTypes').ArchivePageDetail> =>
      ipcRenderer.invoke('payroll-archive:set-row-local-only', input),
    dismissSuspectedVoid: (input: {
      pageId: string
      rowId: string
    }): Promise<import('@shared/archiveTypes').ArchivePageDetail> =>
      ipcRenderer.invoke('payroll-archive:dismiss-suspected-void', input),
    confirmPerspectiveReview: (
      pageId: string
    ): Promise<import('@shared/archiveTypes').ArchivePageDetail> =>
      ipcRenderer.invoke('payroll-archive:confirm-perspective-review', pageId),
    getMaskLayout: (
      pageId: string
    ): Promise<import('@shared/archiveTypes').ArchivePageWhitelistMaskLayout | null> =>
      ipcRenderer.invoke('payroll-archive:get-mask-layout', pageId),
    getBatchPublishState: (
      batchId: string
    ): Promise<import('@shared/archiveTypes').ArchiveBatchPublishState> =>
      ipcRenderer.invoke('payroll-archive:batch-publish-state', batchId),
    publishBatch: (
      batchId: string
    ): Promise<import('@shared/archiveTypes').ArchiveBatchPublishState> =>
      ipcRenderer.invoke('payroll-archive:publish-batch', batchId),
    recallBatch: (
      batchId: string
    ): Promise<import('@shared/archiveTypes').ArchiveBatchPublishState> =>
      ipcRenderer.invoke('payroll-archive:recall-batch', batchId),
    updatePageYear: (input: import("@shared/archiveTypes").ArchiveUpdatePageYearInput): Promise<void> =>
      ipcRenderer.invoke("payroll-archive:update-page-year", input),
    updateBatchMeta: (
      input: import('@shared/archiveTypes').ArchiveUpdateBatchMetaInput
    ): Promise<import('@shared/archiveTypes').ArchiveBatchMetadata> =>
      ipcRenderer.invoke('payroll-archive:update-batch-meta', input),
    getHubStatus: (
      probeRemote?: boolean
    ): Promise<import('@shared/archiveTypes').ArchiveHubConnectionConfig> =>
      ipcRenderer.invoke('payroll-archive:hub:status', probeRemote),
    connectHubByLicense: (
      financeCode?: string
    ): Promise<import('@shared/archiveTypes').ArchiveHubConnectionConfig> =>
      ipcRenderer.invoke('payroll-archive:hub:connect-license', financeCode),
    saveHubConfig: (
      input: import('@shared/archiveTypes').ArchiveHubSaveConfigInput
    ): Promise<import('@shared/archiveTypes').ArchiveHubConnectionConfig> =>
      ipcRenderer.invoke('payroll-archive:hub:save-config', input),
    loginHubUser: (
      input: import('@shared/archiveTypes').ArchiveHubLoginInput
    ): Promise<import('@shared/archiveTypes').ArchiveHubConnectionConfig> =>
      ipcRenderer.invoke('payroll-archive:hub:login', input),
    logoutHubUser: (): Promise<import('@shared/archiveTypes').ArchiveHubConnectionConfig> =>
      ipcRenderer.invoke('payroll-archive:hub:logout'),
    publishPageToHub: (
      input: import('@shared/archiveTypes').ArchiveHubPublishPageInput
    ): Promise<import('@shared/archiveTypes').ArchiveHubPublishPageResult> =>
      ipcRenderer.invoke('payroll-archive:hub:publish-page', input),
    recallBatchFromHub: (
      batchId: string,
      reason?: string
    ): Promise<import('@shared/archiveTypes').ArchiveHubRecallBatchResult> =>
      ipcRenderer.invoke('payroll-archive:hub:recall-batch', batchId, reason),
    exportPublishPackage: (
      batchId: string
    ): Promise<import('@shared/archiveTypes').ArchiveExportPublishPackageResult> =>
      ipcRenderer.invoke('payroll-archive:export-publish-package', batchId),
    getRosterTable: (
      query?: import('@shared/archiveTypes').ArchiveRosterTableQuery
    ): Promise<import('@shared/archiveTypes').ArchiveRosterTableResult> =>
      ipcRenderer.invoke('payroll-archive:roster-table', query),
    exportRosterExcel: (
      query?: import('@shared/archiveTypes').ArchiveRosterTableQuery
    ): Promise<import('@shared/archiveTypes').ArchiveRosterExportResult> =>
      ipcRenderer.invoke('payroll-archive:export-roster-excel', query),
    searchPersonRecords: (
      query: string
    ): Promise<import('@shared/archiveTypes').ArchivePersonRecordsResult> =>
      ipcRenderer.invoke('payroll-archive:person-records', query),
    recomputeRules: (
      input?: import('@shared/archiveTypes').ArchiveRecomputeRulesInput
    ): Promise<import('@shared/archiveTypes').ArchiveRecomputeRulesResult> =>
      ipcRenderer.invoke('payroll-archive:recompute-rules', input),
    setPagesDiscarded: (
      input: import('@shared/archiveTypes').ArchiveSetPagesDiscardedInput
    ): Promise<{ updatedCount: number }> =>
      ipcRenderer.invoke('payroll-archive:set-pages-discarded', input),
    deletePages: (pageIds: string[]): Promise<import('@shared/archiveTypes').ArchiveDeletePagesResult> =>
      ipcRenderer.invoke('payroll-archive:delete-pages', pageIds)
  },
  personnelBudget: {
    detectFiles: (): Promise<import('@shared/personnelBudgetTypes').DetectedBudgetFilesResult> =>
      ipcRenderer.invoke('personnel-budget:detect-files'),
    loadBaseline: (
      year: number
    ): Promise<import('@shared/personnelBudgetTypes').LocalBudgetBaselineResult> =>
      ipcRenderer.invoke('personnel-budget:load-baseline', year),
    loadState: (
      year: number
    ): Promise<import('@shared/personnelBudgetTypes').PersonnelBudgetSavedState | null> =>
      ipcRenderer.invoke('personnel-budget:load-state', year),
    saveState: (
      state: import('@shared/personnelBudgetTypes').PersonnelBudgetSavedState
    ): Promise<import('@shared/personnelBudgetTypes').PersonnelBudgetSavedState> =>
      ipcRenderer.invoke('personnel-budget:save-state', state),
    importIndicator: (
      filePath?: string
    ): Promise<import('@shared/personnelBudgetTypes').BudgetIndicatorImportResult | null> =>
      ipcRenderer.invoke('personnel-budget:import-indicator', filePath),
    auditVouchers: (
      filePath?: string
    ): Promise<import('@shared/personnelBudgetTypes').CrossSubjectAuditResult | null> =>
      ipcRenderer.invoke('personnel-budget:audit-vouchers', filePath),
    exportApplication: (
      input: import('@shared/personnelBudgetTypes').PersonnelBudgetApplicationExportInput
    ): Promise<import('@shared/personnelBudgetTypes').PersonnelBudgetExportResult> =>
      ipcRenderer.invoke('personnel-budget:export-application', input),
    exportAudit: (payload: {
      audit: import('@shared/personnelBudgetTypes').CrossSubjectAuditResult
      year: number
      unitName: string
    }): Promise<import('@shared/personnelBudgetTypes').PersonnelBudgetExportResult> =>
      ipcRenderer.invoke('personnel-budget:export-audit', payload)
  },
  budgetPersonnel: {
    getSalarySources: (): Promise<import('@shared/budgetPersonnelTypes').BudgetPersonnelSalarySourceSummary> =>
      ipcRenderer.invoke('budget-v17:salary-sources'),
    pickExcel: (title?: string): Promise<string | null> =>
      ipcRenderer.invoke('budget-v17:pick-excel', title),
    preview: (
      input: import('@shared/budgetPersonnelTypes').BudgetPersonnelRunInput
    ): Promise<import('@shared/budgetPersonnelTypes').BudgetPersonnelPreviewResult> =>
      ipcRenderer.invoke('budget-v17:preview', input),
    exportReconcile: (
      input: import('@shared/budgetPersonnelTypes').BudgetPersonnelRunInput
    ): Promise<import('@shared/budgetPersonnelTypes').BudgetPersonnelExportResult> =>
      ipcRenderer.invoke('budget-v17:export', input),
    getRules: (): Promise<import('@shared/budgetPersonnelTypes').BudgetPersonnelRuleState> =>
      ipcRenderer.invoke('budget-v17:rules-get'),
    saveRules: (
      rawRules: unknown
    ): Promise<import('@shared/budgetPersonnelTypes').BudgetPersonnelRuleState> =>
      ipcRenderer.invoke('budget-v17:rules-save', rawRules),
    resetRules: (): Promise<import('@shared/budgetPersonnelTypes').BudgetPersonnelRuleState> =>
      ipcRenderer.invoke('budget-v17:rules-reset'),
    exportRules: (): Promise<{ filePath: string }> =>
      ipcRenderer.invoke('budget-v17:rules-export'),
    importRules: (
      filePath?: string
    ): Promise<import('@shared/budgetPersonnelTypes').BudgetPersonnelRuleState | null> =>
      ipcRenderer.invoke('budget-v17:rules-import', filePath)
  }
}

contextBridge.exposeInMainWorld('salaryApi', salaryApi)

export type SalaryApi = typeof salaryApi
