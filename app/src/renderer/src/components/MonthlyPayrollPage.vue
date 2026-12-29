<script setup lang="ts">
import TemporaryPayrollPage from './TemporaryPayrollPage.vue'
import { assertVoucherPrintBounds } from '../monthly-payroll/voucherPrintBounds'
import { composePayrollReportSheets, type SchoolHireReportBundle } from '@shared/payrollReportComposition'
import { computed, h, nextTick, onMounted, onUnmounted, reactive, ref, watch } from 'vue'
import { HIDDEN_TAB_SHEETS, INSURANCE_VOUCHER_ATTACHMENT_PAGES, PrintPageSelection, ProcessMode, VOUCHER_ATTACHMENT_PAGES_INDEX, cleanRemoteErrorMessage, clearLegacyDataSourceMode, dataSourceModeTagType, dataSourceModeText, escapeHtml, firstVisibleSheetName, formatMoney, hasSalaryPushFiles, historySocialTaxTotal, insertSalaryWebTabsBeforeRetiredHousing, installPrintPageSelectionStyle, installVoucherPrintPageStyle, isReportPrintSheet, isSalaryWebSheetName, isVoucherPrintSheet, parsePeriodKey, periodKey, pickLatestMonthRun, pushStatusTagType, pushStatusText, readLegacyDataSourceMode, reconciliationStatusText, reconciliationTagType, salaryPrintPageNumbersToRanges, salaryWorkbookSheetCandidates, shouldApplySalaryPreviewResponse, shouldApplyVoucherPageSummary, sourceKindText, splitAutomaticReportSheet } from './monthlyPayrollPageHelpers'
import { usePayrollPush } from '../integration/usePayrollPush'
import { usePayrollSourceVersions } from '../monthly-payroll/usePayrollSourceVersions'
import { ElMessage, ElMessageBox } from 'element-plus'
import { Clock, Document, DocumentChecked, Download, FolderOpened, Printer, Refresh, VideoPlay } from '@element-plus/icons-vue'
import { cloneSalaryPrintExtraSheet, SALARY_PRINT_PAPERS, SALARY_PRINT_PAPER_LABELS, normalizeSalaryPrintPaper } from '../../../shared/salaryPrintPaper'
import { PAYROLL_SUMMARY_SHEET_NAME, isPayrollSummarySheetName, payrollSummaryDisplayTitle } from '../../../shared/reportSheetNames'
import { pushInProgress, type PushStep } from '../integration/insurancePushQueue'
import type { TemporaryPayrollImportResult } from '../../../shared/temporaryPayroll'
import type { TemporaryPayrollReconcileReport } from '../../../shared/insuranceDeclaration'
import {
  pushSchoolHireVoucher,
  appendInsurancePushStep,
  appendSalaryPushSteps,
  appendVoucherPushStep,
  assemblePushSteps,
  canPushAll,
  confirmPushTargets,
  enqueueIntegratedPush,
  historyPushLabel,
  planPushAll,
  pushTargetText,
  warnSalaryStageOnlyIfNoInsurance
} from '../integration/integratedPushController'
import {
  archiveRunInteractive,
  canArchiveRun
} from '../integration/monthlyRunLifecycle'
import { buildMonthlyPayrollGuidance } from './monthlyPayrollGuidance'
import PageTipsButton from './PageTipsButton.vue'
import SystemPrintFontSelect from './SystemPrintFontSelect.vue'
import { getRecommendedReportPrintProfile, getReportPrintProfile, getVoucherPrintProfile, reportFontCss, reportPrintKindForSheet, withReportPrintProfile, withVoucherPrintProfile, type ReportPrintProfile, type VoucherPrintProfile } from '@shared/reportPrintSettings'
import { saveMonthlyPrintSettingsPatch, saveReportPrintProfile, saveVoucherPrintProfile } from '../printing/printSettings'
import { ensurePrintFontAvailable } from '../printing/systemPrintFonts'
import { monthlyReportPrintProfiles } from '../monthly-payroll/reportPrintRequests'
import {
  cachedMonthlyPayrollPrintersFallback,
  loadCachedMonthlyPayrollPrintOptions,
  updateCachedMonthlyPayrollPrintOptions
} from '../monthly-payroll/printOptionsCache'
import {
  buildMergeMap,
  colWidthPercents,
  isCustomStyledSheet,
  isRetiredHousingSheetName,
  isSalaryVoucher,
  mergeFor,
  reportSheetClass,
  rowHeightStyle,
  voucherAmount,
  voucherUpperAmount,
  voucherUsageLines,
  type MergeEntry
} from '../monthly-payroll/reportPresentation'
import type {
  ImportWatcherStatus,
  MonthlyPayrollArrearsAttributionCohort,
  MonthlyPayrollArrearsAttributionSelection,
  MonthlyPayrollDataSourceMode,
  MonthlyPayrollSettings,
  MonthlyPayrollReconciliationResult,
  MonthlyPayrollReportResult,
  MonthlyPayrollReportSheet,
  MonthlyPayrollPrintSettings,
  SalaryPrintExtraSheet,
  SalaryPrintPaper,
  MonthlyPayrollImportFileResult,
  MonthlyPayrollRun,
  MonthlyPayrollSalaryPrintPageSummary,
  MonthlyPayrollSourcePeriodInspection,
  MonthlyPayrollSourceKind,
  MonthlyPayrollSourceVersion,
  MonthlyPayrollWriteBackPreview,
  PrintRequest,
  PrinterSummary,
  WorkflowRunPayload,
  WorkflowRunResult
} from '@shared/types'
import { findMonthlyPayrollArchivedSourcePaths } from '@shared/monthlyPayrollArchiveNaming'
import { resolveMonthlyPayrollSourceVersion } from '../monthly-payroll/sourceVersionSelection'
import { canRequestImportFileRebuild, shouldEnsureImportFiles } from '../monthly-payroll/importFileAvailability'
import { watchSyncDataRefresh } from '../syncDataRefresh'

const props = defineProps<{
  importWatcher?: ImportWatcherStatus | null
  loading?: boolean
  refreshKey?: number
}>()

const emit = defineEmits<{
  refresh: []
  workflowNotice: [result: WorkflowRunResult]
}>()

const running = ref(false)
const generating = ref(false)
const result = ref<WorkflowRunResult | null>(null)
const generateResult = ref<WorkflowRunResult | null>(null)
const report = ref<MonthlyPayrollReportResult | null>(null)
const activeReportSheet = ref('')
const printPageRangeText = ref('')
watch(activeReportSheet, () => { printPageRangeText.value = '' })
const showA4DebugBorder = ref(false)
const history = ref<MonthlyPayrollRun[]>([])
const historyLoading = ref(false)
const sourceVersions = ref<MonthlyPayrollSourceVersion[]>([])
const switchingSourceVersionId = ref<number | null>(null)
const manuallySelectedSourceVersionIds = ref<Partial<Record<MonthlyPayrollSourceKind, number>>>({})
// 权威来源的编辑入口在 系统设置 → 工资设置。这里只是个只读镜像，
// 供生成报表时传给后端；值在 loadMonthlyPayrollSettings 里从设置回填。
const selectedDataSourceMode = ref<MonthlyPayrollDataSourceMode>('salary-workbook')
const selectedReportRunId = ref<number | null>(null)
const archivingId = ref<number | null>(null)
const cancelingMonthCloseId = ref<number | null>(null)
const printers = ref<PrinterSummary[]>([])
const printSettings = ref<MonthlyPayrollPrintSettings>({
  reportPrinterName: '',
  reportOffsetX: 3,
  reportScale: 100,
  voucherPrinterName: '',
  voucherOffsetX: 10,
  voucherOffsetY: 10,
  voucherOffsetPresetVersion: 1,
  salaryPaper: 'small'
})
const salaryPdfExporting = ref(false)
const salaryExcelExporting = ref(false)
const salaryPreviewHtml = ref('')
const salaryPreviewLoading = ref(false)
const salaryPreviewError = ref('')
let salaryPreviewRequestId = 0
let salaryPreviewTimer: ReturnType<typeof setTimeout> | undefined
let printSettingsSaveId = 0
const payrollSettings = reactive<MonthlyPayrollSettings>({
  taxField: '补扣工资',
  dataSourceMode: 'salary-workbook',
  remoteTownshipAllowance: 0
})
const printing = ref(false)
const voucherStack = ref<HTMLElement | null>(null)
const voucherPrintTotalPages = ref<number | null>(null)
const voucherPrintTotalPagesLoading = ref(false)
let voucherPageSummaryRequestId = 0
let historyReportRequestId = 0
let historyListRequestId = 0
let sourceVersionsRequestId = 0
const currentDate = ref(new Date())
let currentDateTimer: ReturnType<typeof setInterval> | null = null

const pushingInsuranceRunId = ref<number | null>(null)
const pushingVoucherRunId = ref<number | null>(null)
const pushingSalaryRunId = ref<number | null>(null)
const pushingAllRunId = ref<number | null>(null)
const rebuildingImportFilesRunId = ref<number | null>(null)

/**
 * 推送一体化前确保本机有导入文件。
 *
 * 统一同步只搬数据库：另一台机器拿到的月结记录带着完整报表快照，但四个路径列不同步、
 * 文件也不在同步包里，于是推送按钮会误判成"没有文件可推送"。这里在真正判空之前，
 * 先让主进程从快照把文件重出到本机 工资数据\<YYYY-MM>\，再把路径回填到当前行。
 * 本机自己生成的记录文件都在，主进程会直接复用，不会重复写盘。
 */
const {
  rebuildImportFiles,
  pushAllToIntegrated,
  pushInsuranceToIntegrated,
  pushVoucherToIntegrated,
  pushSalaryImportsToIntegrated,
  clearPushResetTimers
} = usePayrollPush({
  rebuildingImportFilesRunId,
  pushingAllRunId,
  pushingInsuranceRunId,
  pushingVoucherRunId,
  pushingSalaryRunId
})

onMounted(() => {
  currentDate.value = new Date()
  currentDateTimer = setInterval(() => { currentDate.value = new Date() }, 60_000)
  void refreshHistory({ autoOpenCurrentMonth: true })
  void loadPrintOptions()
  void loadMonthlyPayrollSettings()
  void loadTemporaryStaffOption()
})

onUnmounted(() => {
  historyListRequestId++
  historyReportRequestId++
  if (currentDateTimer) clearInterval(currentDateTimer)
  if (salaryPreviewTimer) clearTimeout(salaryPreviewTimer)
  clearPushResetTimers()
  salaryPreviewRequestId += 1
  voucherPageSummaryRequestId += 1
  sourceVersionsRequestId += 1
})

watch(
  () => props.refreshKey,
  () => {
    void refreshHistoryAndRelated()
    // 单位设置保存后会 bump refreshKey。开关必须跟着重读：这个页面是 v-show 切换的，
    // 切走再回来不会重新挂载，只在 onMounted 里读一次的话，开了不出现、关了不消失，
    // 得重启才生效。
    void loadTemporaryStaffOption()
    // 权威来源与个税规则现在也在系统设置里改，同样要跟着重读，否则改完口径这边还是旧值。
    void loadMonthlyPayrollSettings()
    if (isHtmlReportPreviewActive.value) {
      void loadSalaryWorkbookHtml()
    }
  }
)

watchSyncDataRefresh(
  () => true,
  async () => {
    if (running.value || generating.value) return
    await Promise.all([
      refreshHistoryAndRelated(),
      // The unit-setting refresh already reads the enabled staff ledger after applying its mode.
      loadTemporaryStaffOption(),
      loadMonthlyPayrollSettings()
    ])
  },
  (error) => {
    console.warn('同步后刷新工资报账页失败', error)
  }
)

// 推送在"一体化"页执行并把状态写入数据库；推送结束（pushInProgress 由真转假）后
// 自动刷新历史，确保报表里的"凭证/保险/工资 推送状态"及时反映出来。
watch(pushInProgress, (current, previous) => {
  if (previous && !current) void refreshHistoryAndRelated()
})

function applyPrintOptions(nextPrinters: PrinterSummary[], settings: MonthlyPayrollPrintSettings) {
  printers.value = nextPrinters
  printSettings.value = {
    ...settings,
    reportPrinterName: settings.reportPrinterName || nextPrinters.find((item: PrinterSummary) => item.isDefault)?.name || '',
    reportOffsetX: Number(settings.reportOffsetX ?? 3),
    reportScale: normalizeReportScale(settings.reportScale),
    voucherPrinterName: settings.voucherPrinterName || '',
    voucherOffsetX: Number(settings.voucherOffsetX ?? 0),
    voucherOffsetY: Number(settings.voucherOffsetY ?? 0),
    voucherOffsetPresetVersion: settings.voucherOffsetPresetVersion,
    salaryPaper: normalizeSalaryPrintPaper(settings.salaryPaper)
  }
}

function normalizeReportScale(value: unknown): number {
  const scale = Number(value ?? 100)
  if (!Number.isFinite(scale)) return 100
  return Math.min(100, Math.max(80, Math.round(scale)))
}

async function loadPrintOptions() {
  const saveIdAtStart = printSettingsSaveId
  try {
    const options = await loadCachedMonthlyPayrollPrintOptions(() =>
      Promise.all([
        window.salaryApi.listPrinters().catch(() => [] as PrinterSummary[]),
        window.salaryApi.getMonthlyPayrollPrintSettings()
      ]).then(([nextPrinters, settings]) => ({ printers: nextPrinters, settings }))
    )
    if (saveIdAtStart === printSettingsSaveId) applyPrintOptions(options.printers, options.settings)
  } catch (error) {
    if (saveIdAtStart === printSettingsSaveId) ElMessage.error(cleanRemoteErrorMessage(error, '读取本机打印设置失败，请重试'))
  }
}

async function savePrintSettings(): Promise<void> {
  const requestId = ++printSettingsSaveId
  try {
    const settings = await saveMonthlyPrintSettingsPatch({
      reportPrinterName: printSettings.value.reportPrinterName,
      voucherPrinterName: printSettings.value.voucherPrinterName,
      salaryPaper: normalizeSalaryPrintPaper(printSettings.value.salaryPaper)
    })
    if (requestId !== printSettingsSaveId) return
    acceptSavedPrintSettings(settings)
  } catch (error) {
    ElMessage.error(cleanRemoteErrorMessage(error, '打印设置未保存，请重试'))
  }
}

function acceptSavedPrintSettings(settings: MonthlyPayrollPrintSettings): void {
  const options = updateCachedMonthlyPayrollPrintOptions({
    printers: cachedMonthlyPayrollPrintersFallback(printers.value), settings
  })
  applyPrintOptions(options.printers, settings)
}

const reportPrintProfile = computed(() => getReportPrintProfile(
  printSettings.value, reportPrintKindForSheet(activeReportSheet.value),
  normalizeSalaryPrintPaper(printSettings.value.salaryPaper)
))
const allReportPrintProfiles = computed(() => monthlyReportPrintProfiles(
  printSettings.value, normalizeSalaryPrintPaper(printSettings.value.salaryPaper)
))
const voucherPrintProfile = computed(() => getVoucherPrintProfile(printSettings.value, 'salary'))

async function updateCurrentReportProfile(patch: Partial<ReportPrintProfile>): Promise<void> {
  if (Object.values(patch).some((value) => typeof value === 'number' && !Number.isFinite(value))) return
  const requestId = ++printSettingsSaveId
  const original = printSettings.value
  const kind = reportPrintKindForSheet(activeReportSheet.value)
  const paper = normalizeSalaryPrintPaper(original.salaryPaper)
  const profile = { ...getReportPrintProfile(original, kind, paper), ...patch }
  printSettings.value = withReportPrintProfile(original, kind, paper, profile)
  try {
    const saved = await saveReportPrintProfile(original, kind, paper, profile)
    if (requestId === printSettingsSaveId) acceptSavedPrintSettings(saved)
  } catch (error) {
    ElMessage.error(cleanRemoteErrorMessage(error, '本次排版已预览，但设置未保存，请重试'))
  }
}

async function restoreRecommendedReportProfile(): Promise<void> {
  await updateCurrentReportProfile({
    orientation: undefined, fontSizePt: undefined, rowHeightMm: undefined,
    marginTopMm: undefined, marginBottomMm: undefined, marginLeftMm: undefined, marginRightMm: undefined,
    widthMode: undefined, heightMode: undefined, rowsPerPage: undefined, repeatHeader: undefined,
    footerPosition: undefined, showPageNumbers: undefined,
    ...getRecommendedReportPrintProfile(reportPrintKindForSheet(activeReportSheet.value), normalizeSalaryPrintPaper(printSettings.value.salaryPaper))
  })
}

async function updateCurrentVoucherProfile(patch: Partial<VoucherPrintProfile>): Promise<void> {
  if (Object.values(patch).some((value) => typeof value === 'number' && !Number.isFinite(value))) return
  const requestId = ++printSettingsSaveId
  const original = printSettings.value
  const profile = { ...getVoucherPrintProfile(original, 'salary'), ...patch }
  printSettings.value = withVoucherPrintProfile(original, 'salary', profile)
  try {
    const saved = await saveVoucherPrintProfile(original, 'salary', profile)
    if (requestId === printSettingsSaveId) acceptSavedPrintSettings(saved)
  } catch (error) {
    ElMessage.error(cleanRemoteErrorMessage(error, '凭证设置未保存，请重试'))
  }
}

async function openWatchFolder(): Promise<void> {
  try {
    await window.salaryApi.openImportWatcherFolder()
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '打开监控文件夹失败')
  }
}

async function loadMonthlyPayrollSettings(): Promise<void> {
  try {
    const next = await window.salaryApi.getMonthlyPayrollSettings()
    Object.assign(payrollSettings, next)

    // 一次性迁移：老版本把权威来源存在本机 localStorage。设置里仍是默认口径、而本机留着
    // 一个不同的旧值时，以旧值为准写回——否则升级后用户的口径会被静默改回工资表模式，
    // 而 AGENTS.md 明令未经用户同意不得替换数据源模式。迁移后清掉旧键，此后一律以设置为准，
    // 不再让本机旧值覆盖对端同步过来的选择。
    const legacy = readLegacyDataSourceMode()
    if (legacy && legacy !== payrollSettings.dataSourceMode) {
      const migrated = await window.salaryApi.setMonthlyPayrollSettings({ dataSourceMode: legacy })
      Object.assign(payrollSettings, migrated)
    }
    if (legacy) clearLegacyDataSourceMode()

    selectedDataSourceMode.value = payrollSettings.dataSourceMode
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '读取月结业务配置失败')
  }
}

async function refreshHistory(options: { autoOpenCurrentMonth?: boolean; includeRelated?: boolean } = {}): Promise<MonthlyPayrollRun[]> {
  const request = ++historyListRequestId
  const month = selectedMonthLabel.value
  const current = () => request === historyListRequestId && month === selectedMonthLabel.value
  historyLoading.value = true
  try {
    const nextHistory = await window.salaryApi.listMonthlyPayrollRuns({ ...selectedPeriod.value })
    if (!current()) return []
    history.value = nextHistory
    if (options.includeRelated !== false) {
      await refreshSchoolHireHistory()
      if (!current()) return []
      await refreshSourceVersions()
    }
    if (!current()) return []
    if (options.autoOpenCurrentMonth) {
      await openLatestSelectedMonthReport(nextHistory)
    }
    return nextHistory
  } finally {
    if (request === historyListRequestId) historyLoading.value = false
  }
}

/** One event owns one read of each independent area; keep them independent when one IPC fails. */
async function refreshHistoryAndRelated(): Promise<void> {
  await Promise.all([
    refreshHistory({ includeRelated: false }),
    refreshSchoolHireHistory(),
    refreshSourceVersions()
  ])
}

async function refreshSourceVersions(): Promise<void> {
  const requestId = ++sourceVersionsRequestId
  try {
    const period = selectedPeriod.value
    const nextVersions = await window.salaryApi.listMonthlyPayrollSourceVersions(
      period.year,
      period.month
    )
    if (requestId !== sourceVersionsRequestId) return
    sourceVersions.value = nextVersions
  } catch (error) {
    console.warn('读取本月数据源版本失败', error)
  }
}

async function openHistoryFile(path: string | null) {
  if (!path) return
  const err = await window.salaryApi.openLocalPath(path)
  if (err) ElMessage.error(`无法打开：${err}`)
}

async function openCurrentMonthSalaryFolder(): Promise<void> {
  const period = selectedPeriod.value
  const err = await window.salaryApi.openSalaryPeriodFolder(period.year, period.month)
  if (err) ElMessage.error(`无法打开工资数据文件夹：${err}`)
}

/** 有快照但四个导入文件在本机一个都没有——同步过来的记录就长这样。 */
function canRebuildImportFiles(row: MonthlyPayrollRun): boolean {
  return canRequestImportFileRebuild(Boolean(row.hasReportSnapshot))
}

async function viewHistoryReport(row: MonthlyPayrollRun) {
  await loadHistoryReport(row, true)
}

async function loadHistoryReport(row: MonthlyPayrollRun, showMessage: boolean) {
  const requestId = ++historyReportRequestId
  const snapshot = await window.salaryApi.getMonthlyPayrollRunReport(row.id)
  if (requestId !== historyReportRequestId) return
  if (!snapshot) {
    if (showMessage) ElMessage.warning('这条历史记录没有可查看的报表快照，且导出文件不存在')
    return
  }
  showReportSnapshot(snapshot)
  selectedMonth.value = `${row.year}-${String(row.month).padStart(2, '0')}`
  selectedReportRunId.value = row.id
  if (showMessage) ElMessage.success('已打开历史报表视图')
}

function showReportSnapshot(snapshot: MonthlyPayrollReportResult): void {
  reportGroup.value = 'regular'
  report.value = snapshot
  activeReportSheet.value = firstVisibleSheetName(snapshot.sheets)
  if (selectedSchoolHireReport.value) void loadSchoolHireBundle(selectedSchoolHireReport.value)
}

async function openLatestSelectedMonthReport(rows: MonthlyPayrollRun[]) {
  if (report.value || running.value || generating.value) return
  const period = selectedPeriod.value
  const latest = pickLatestMonthRun(
    rows.filter((row) => row.year === period.year && row.month === period.month)
  )
  if (latest) {
    await loadHistoryReport(latest, false)
  }
}

function canDeleteHistoryRun(row: MonthlyPayrollRun): boolean {
  if (row.archivedAt || pushInProgress.value) return false
  const blockedPushStatuses = new Set(['queued', 'unknown', 'success', 'needs-repush'])
  if (
    blockedPushStatuses.has(row.insurancePushStatus) ||
    blockedPushStatuses.has(row.voucherPushStatus) ||
    blockedPushStatuses.has(row.salaryPushStatus)
  ) {
    return false
  }
  if ((row.pushFileResults ?? []).some((item) => item.outcome === 'success' || item.outcome === 'unknown')) {
    return false
  }
  if (row.salaryReviewStatus === 'success') return false
  return true
}

async function deleteHistoryRun(row: MonthlyPayrollRun) {
  if (!canDeleteHistoryRun(row)) return
  try {
    await ElMessageBox.confirm(
      '只删除这条历史记录，不会删除已导出的 Excel 文件。',
      '删除历史记录',
      { type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消' }
    )
  } catch {
    return
  }
  try {
    const removed = await window.salaryApi.deleteMonthlyPayrollRun(row.id)
    if (removed) {
      ElMessage.success('历史记录已删除')
      await refreshHistory()
    }
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '删除历史记录失败')
  }
}

const detected = computed(() => props.importWatcher?.monthlyPayroll)

// 临时人员不是所有单位都有。开关在单位信息里，关闭时这条链路整个不出现。
const hasTemporaryStaff = ref(false)
const schoolHireSalaryPeriodMode = ref<'current-month' | 'previous-month'>('previous-month')
let temporaryOptionRequestId = 0
async function loadTemporaryStaffOption(): Promise<void> {
  const requestId = ++temporaryOptionRequestId
  ++temporaryStateRequestId
  ++temporaryReconcileRequestId
  temporaryReconciling.value = false
  try {
    const settings = await window.salaryApi.getUnitSettings()
    if (requestId !== temporaryOptionRequestId) return
    hasTemporaryStaff.value = Boolean(settings.hasTemporaryStaff)
    schoolHireSalaryPeriodMode.value = settings.schoolHireSalaryPeriodMode === 'current-month'
      ? 'current-month'
      : 'previous-month'
    await refreshTemporaryPayrollState()
  } catch (error) {
    if (requestId !== temporaryOptionRequestId) return
    hasTemporaryStaff.value = false
    temporaryImported.value = null
    temporarySalaryImported.value = null
    temporaryReconcile.value = null
    ElMessage.error(cleanRemoteErrorMessage(error, '校聘人员设置读取失败'))
  }
}
const temporaryReconciling = ref(false)
// temporaryImported 保持申报期台账含义，不能用上月工资替代当期保险数据。
const temporaryImported = ref<TemporaryPayrollImportResult | null>(null)
const temporarySalaryImported = ref<TemporaryPayrollImportResult | null>(null)
const schoolHireOutputs = ref<import('@shared/temporaryPayrollReport').TemporaryPayrollOutputHistory[]>([])
const schoolHireHistoryError = ref('')
const schoolHireEntryPeriod = computed(() => {
  const next = schoolHireOutputs.value.filter(item => item.monthClosed).map(item => {
    const [year, month] = item.reportPeriod.split('-').map(Number)
    return new Date(Date.UTC(year, month, 1)).toISOString().slice(0, 7)
  }).sort().at(-1)
  const reportPeriod = next && next > selectedPeriodText.value ? next : selectedPeriodText.value
  const [year, month] = reportPeriod.split('-').map(Number)
  const salaryPeriod = schoolHireSalaryPeriodMode.value === 'current-month'
    ? reportPeriod
    : new Date(Date.UTC(year, month - 2, 1)).toISOString().slice(0, 7)
  return { reportPeriod, salaryPeriod }
})
let schoolHireHistorySequence = 0
const schoolHireMonthOutputs = computed(() => schoolHireOutputs.value.filter(item => item.reportPeriod === selectedPeriodText.value))
async function syncSelectedMonthSchoolHireOutput(): Promise<void> {
  if (!hasTemporaryStaff.value) return
  const candidates = schoolHireOutputs.value.filter(item => item.reportPeriod === selectedPeriodText.value)
  const latest = candidates.find(item => !item.outdated && item.hasAccountingVoucher) ?? candidates.find(item => item.hasAccountingVoucher)
  if (latest && (!selectedSchoolHireReport.value || !candidates.some(item => item.id === selectedSchoolHireReport.value?.id))) {
    selectedSchoolHireReport.value = latest
    // viewSchoolHireReport already loads the checked bundle before displaying the sheet.
    if (!report.value) await viewSchoolHireReport(latest, 'salary-sheet')
    else await loadSchoolHireBundle(latest)
  } else if (selectedSchoolHireReport.value && candidates.length) {
    const selected = candidates.find(item => item.id === selectedSchoolHireReport.value?.id)!
    selectedSchoolHireReport.value = selected
    await loadSchoolHireBundle(selected)
  } else if (!candidates.length) {
    ++schoolHireBundleSequence; ++schoolHirePreviewSequence
    selectedSchoolHireReport.value = null; schoolHireBundle.value = null; schoolHirePrintSheet.value = null; schoolHireCompositionError.value = ''
    if (reportGroup.value === 'schoolhire') { reportGroup.value = 'regular'; activeReportSheet.value = firstVisibleSheetName(report.value?.sheets ?? []) }
  }
}

async function refreshSchoolHireHistory(): Promise<void> {
  const sequence = ++schoolHireHistorySequence
  if (!hasTemporaryStaff.value) { schoolHireOutputs.value = []; return }
  try {
    const outputs = await window.salaryApi.listTemporaryPayrollOutputs()
    if (sequence !== schoolHireHistorySequence || !hasTemporaryStaff.value) return
    schoolHireOutputs.value = outputs; schoolHireHistoryError.value = ''
    await syncSelectedMonthSchoolHireOutput()
  } catch (error) { if (sequence === schoolHireHistorySequence) schoolHireHistoryError.value = error instanceof Error ? error.message : '读取校聘历史报表失败' }
}
watch(hasTemporaryStaff, enabled => {
  if (!enabled) { ++schoolHirePreviewSequence; ++schoolHireBundleSequence; schoolHireBundle.value = null; schoolHireCompositionError.value = ''; selectedSchoolHireReport.value = null; schoolHireReportHtml.value = ''; schoolHirePrintSheet.value = null; reportGroup.value = 'regular' }
  void refreshSchoolHireHistory()
})
function schoolHireDocumentLabel(document: string): string {
  return ({ 'salary-package': '校聘工资表及报销凭证', 'salary-sheet': '校聘工资表', 'salary-voucher': '校聘工资报销凭证', ledger: '校聘工资台账' } as Record<string, string>)[document] ?? document
}
const reportGroup = ref<'regular' | 'schoolhire'>('regular')
const selectedSchoolHireReport = ref<import('@shared/temporaryPayrollReport').TemporaryPayrollOutputHistory | null>(null)
const schoolHireReportHtml = ref('')
const schoolHirePrintSheet = ref<SalaryPrintExtraSheet | null>(null)
watch(selectedSchoolHireReport, item => {
  if (!item && activeReportSheet.value === '校聘工资表') {
    schoolHirePrintSheet.value = null
    reportGroup.value = 'regular'
    activeReportSheet.value = firstVisibleSheetName(report.value?.sheets ?? [])
  }
})
const schoolHireReportLoading = ref(false)
const schoolHireReportError = ref('')
const schoolHireReportDocument = ref<'salary-sheet' | 'salary-voucher'>('salary-sheet')
const schoolHireBundle = ref<SchoolHireReportBundle | null>(null)
const schoolHireCompositionError = ref('')
let schoolHireBundleSequence = 0
async function loadSchoolHireBundle(item: import('@shared/temporaryPayrollReport').TemporaryPayrollOutputHistory): Promise<void> {
  const sequence = ++schoolHireBundleSequence
  const period = selectedPeriodText.value
  schoolHireBundle.value = null
  schoolHireCompositionError.value = ''
  if (!item.hasAccountingVoucher) return
  try {
    const bundle = await window.salaryApi.getTemporaryPayrollOutputBundle(item.id)
    if (sequence !== schoolHireBundleSequence || period !== selectedPeriodText.value || selectedSchoolHireReport.value?.id !== item.id) return
    if (bundle.reportPeriod !== period || bundle.period !== item.period || bundle.version !== item.version) throw new Error('校聘报表月份或版本不一致，请刷新')
    composePayrollReportSheets(report.value?.sheets ?? [], bundle)
    schoolHireBundle.value = bundle
  } catch (error) { if (sequence === schoolHireBundleSequence) schoolHireCompositionError.value = error instanceof Error ? error.message : '读取校聘凭证失败' }
}
const selectedReportTab = computed(() => reportGroup.value === 'schoolhire'
  ? schoolHireReportDocument.value === 'salary-sheet' ? '校聘工资表' : '校聘报销凭证'
  : activeReportSheet.value)
async function selectReportTab(name: string | number): Promise<void> {
  if (printing.value || salaryPdfExporting.value || name === selectedReportTab.value) return
  if (name === '校聘工资表') {
    if (selectedSchoolHireReport.value) await viewSchoolHireReport(selectedSchoolHireReport.value, 'salary-sheet')
    return
  }
  reportGroup.value = 'regular'
  activeReportSheet.value = String(name)
}
let schoolHirePreviewSequence = 0
const schoolHireHistoryRows = computed(() => {
  const rows = new Map<string, import('@shared/temporaryPayrollReport').TemporaryPayrollOutputHistory>()
  for (const item of schoolHireMonthOutputs.value) {
    const key = `${item.period}:${item.version}`
    if (!rows.has(key) || (item.hasAccountingVoucher && !rows.get(key)?.hasAccountingVoucher)) rows.set(key, item)
  }
  return [...rows.values()]
})
const historyEntries = computed(() => {
  const school = hasTemporaryStaff.value ? schoolHireHistoryRows.value.map(item => ({ id: `schoolhire:${item.id}`, schoolHire: item, regular: undefined })) : []
  const entries: Array<{ id: string; schoolHire?: import('@shared/temporaryPayrollReport').TemporaryPayrollOutputHistory; regular?: MonthlyPayrollRun }> = []
  selectedMonthRuns.value.forEach((row, index) => { entries.push({ id: `regular:${row.id}`, regular: row }); if (index === 0) entries.push(...school) })
  if (!selectedMonthRuns.value.length) entries.push(...school)
  return entries
})
const closingSchoolHireOutputId = ref<number | null>(null)
async function closeSchoolHireMonth(item: import('@shared/temporaryPayrollReport').TemporaryPayrollOutputHistory): Promise<void> {
  if (closingSchoolHireOutputId.value !== null || pushInProgress.value || item.outdated || !item.hasAccountingVoucher || item.monthClosed) return
  if (schoolHireReporter.value && !await schoolHireReporter.value.confirmLeave('校聘月结')) return
  closingSchoolHireOutputId.value = item.id
  try {
    const next = new Date(Date.UTC(Number(item.period.slice(0, 4)), Number(item.period.slice(5)), 1)).toISOString().slice(0, 7)
    await ElMessageBox.confirm(`工资所属月份${item.period.replace('-', '')}（第${item.version}版）保存到${item.reportPeriod.replace('-', '')}历史工资信息，下一工资所属月份推进至${next.replace('-', '')}，不复制人员或工资金额；已有下月工资和保险原样保留，保险单独核对。月结后本月只读，在职工资不受影响。`, '确认校聘月结', { type: 'warning', confirmButtonText: '确认月结', cancelButtonText: '取消' })
    const result = await window.salaryApi.closeTemporaryPayrollMonth({ outputId: item.id })
    await refreshSchoolHireHistory()
    await refreshTemporaryPayrollState()
    ElMessage.success(`${result.alreadyClosed ? '本月已月结' : '校聘月结完成'}：历史查询月份${result.reportPeriod.replace('-', '')}，下一报账月份${result.nextReportPeriod.replace('-', '')}，工资所属月份${result.nextPeriod.replace('-', '')}待按实际导入`)
  } catch (error) { if (error !== 'cancel' && error !== 'close') ElMessage.error(error instanceof Error ? error.message : String(error)) }
  finally { closingSchoolHireOutputId.value = null }
}
function historyRowSpan({ row, columnIndex }: { row: { schoolHire?: unknown }; columnIndex: number }): [number, number] {
  if (row.schoolHire && columnIndex >= 2 && columnIndex <= 10) return columnIndex === 2 ? [1, 9] : [0, 0]
  return [1, 1]
}
async function viewSchoolHireReport(item: import('@shared/temporaryPayrollReport').TemporaryPayrollOutputHistory, document: 'salary-sheet' | 'salary-voucher' = schoolHireReportDocument.value): Promise<void> {
  const sequence = ++schoolHirePreviewSequence
  const reportPeriod = selectedPeriodText.value
  selectedSchoolHireReport.value = item; schoolHireReportDocument.value = document
  reportGroup.value = 'schoolhire'; schoolHireReportLoading.value = true; schoolHireReportError.value = ''; schoolHireReportHtml.value = ''
  activeReportSheet.value = '校聘工资表'
  schoolHirePrintSheet.value = null
  ++salaryPreviewRequestId; salaryPreviewHtml.value = ''; salaryPreviewError.value = ''
  try {
    await loadSchoolHireBundle(item)
    if (sequence !== schoolHirePreviewSequence || reportPeriod !== selectedPeriodText.value || selectedSchoolHireReport.value?.id !== item.id) return
    const result = await window.salaryApi.getTemporaryPayrollReportHtml({ period: item.period, reportPeriod: item.reportPeriod, version: item.version, document, requireCurrent: false, includeEmployer: false })
    if (sequence !== schoolHirePreviewSequence || reportPeriod !== selectedPeriodText.value || selectedSchoolHireReport.value?.id !== item.id) return
    if (!result.printSheet || result.period !== item.period || result.version !== item.version) throw new Error('校聘工资表版本或打印数据不完整，请重新读取')
    schoolHirePrintSheet.value = result.printSheet
    await loadSalaryWorkbookHtml()
  } catch (error) { if (sequence === schoolHirePreviewSequence) schoolHireReportError.value = error instanceof Error ? error.message : '读取校聘报表失败' }
  finally { if (sequence === schoolHirePreviewSequence) schoolHireReportLoading.value = false }
}
async function deleteSchoolHireHistory(item: import('@shared/temporaryPayrollReport').TemporaryPayrollOutputHistory): Promise<void> {
  try {
    await ElMessageBox.confirm(`删除${item.reportPeriod.replace('-', '')}报账月、工资所属${item.period.replace('-', '')}第${item.version}版的生成记录？工资数据、旧版本和原文件保留。`, '删除校聘报账记录', { type: 'warning', confirmButtonText: '删除记录', cancelButtonText: '取消' })
    await window.salaryApi.deleteTemporaryPayrollOutputs({ outputId: item.id })
    if (selectedSchoolHireReport.value?.period === item.period && selectedSchoolHireReport.value.version === item.version) {
      ++schoolHirePreviewSequence; ++schoolHireBundleSequence; selectedSchoolHireReport.value = null; schoolHireBundle.value = null; schoolHireReportHtml.value = ''; schoolHirePrintSheet.value = null; schoolHireCompositionError.value = ''; reportGroup.value = 'regular'
    }
    await refreshSchoolHireHistory()
    ElMessage.success('校聘报账记录已删除，工资及原文件保留')
  } catch (error) { if (error !== 'cancel' && error !== 'close') ElMessage.error(error instanceof Error ? error.message : '删除校聘报账记录失败') }
}
async function onSchoolHireOutputCreated(): Promise<void> {
  await refreshSchoolHireHistory()
  const latest = schoolHireHistoryRows.value.find(item => item.hasAccountingVoucher)
  if (latest) await viewSchoolHireReport(latest)
}
async function pushSchoolHireHistory(item: import('@shared/temporaryPayrollReport').TemporaryPayrollOutputHistory): Promise<void> {
  try { await pushSchoolHireVoucher(item) }
  catch (error) { if (error !== 'cancel' && error !== 'close') ElMessage.error(error instanceof Error ? error.message : String(error)) }
  finally { await refreshSchoolHireHistory() }
}
const schoolHireReporter = ref<InstanceType<typeof TemporaryPayrollPage> | null>(null)
const temporaryStateError = ref('')
const temporarySalaryPeriod = computed(() => {
  if (schoolHireSalaryPeriodMode.value === 'current-month') return selectedPeriodText.value
  const [year, month] = selectedPeriodText.value.split('-').map(Number)
  return month === 1 ? `${year - 1}-12` : `${year}-${String(month - 1).padStart(2, '0')}`
})
const temporaryReconcile = ref<TemporaryPayrollReconcileReport | null>(null)
let temporaryStateRequestId = 0
let temporaryReconcileRequestId = 0

/** 已保存月份可直接核对，切页/重启后不再要求重导一份 Excel。 */
async function refreshTemporaryPayrollState(): Promise<void> {
  const requestId = ++temporaryStateRequestId
  ++temporaryReconcileRequestId
  temporaryReconciling.value = false
  const period = selectedPeriodText.value
  if (!hasTemporaryStaff.value) {
    temporaryImported.value = null
    temporarySalaryImported.value = null
    temporaryReconcile.value = null
    return
  }
  temporaryStateError.value = ''
  const salaryPeriod = temporarySalaryPeriod.value
  try {
    const ledgerRead = window.salaryApi.getTemporaryPayrollLedger({ period })
    const [ledger, salaryLedger] = await Promise.all([
      ledgerRead,
      salaryPeriod === period ? ledgerRead : window.salaryApi.getTemporaryPayrollLedger({ period: salaryPeriod })
    ])
    if (requestId !== temporaryStateRequestId || period !== selectedPeriodText.value || !hasTemporaryStaff.value) return
    if (ledger.period !== period || salaryLedger.period !== salaryPeriod) throw new Error('校聘本地台账返回的所属月份不一致，请刷新检测')
    temporarySalaryImported.value = salaryLedger.importVersion > 0 ? {
      period: salaryLedger.period, importVersion: salaryLedger.importVersion,
      rowCount: salaryLedger.totals.rowCount, peopleCount: salaryLedger.totals.peopleCount, replacedVersion: 0
    } : null
    temporaryImported.value = ledger.importVersion > 0 ? {
      period: ledger.period,
      importVersion: ledger.importVersion,
      rowCount: ledger.totals.rowCount,
      peopleCount: ledger.totals.peopleCount,
      replacedVersion: 0
    } : null
    const salaryReconcile = salaryLedger.lastReconciliation?.report
    const periodReconcile = ledger.lastReconciliation?.report
    temporaryReconcile.value = (salaryReconcile && salaryReconcile.period === period ? salaryReconcile : null)
      ?? (periodReconcile && periodReconcile.period === period ? periodReconcile : null)
  } catch (error) {
    if (requestId !== temporaryStateRequestId || period !== selectedPeriodText.value) return
    temporaryImported.value = null
    temporarySalaryImported.value = null
    temporaryReconcile.value = null
    temporaryStateError.value = cleanRemoteErrorMessage(error, '校聘本地台账读取失败')
    ElMessage.error(temporaryStateError.value)
  }
}

/** 两类人员的拆分核对。缺社保申报文件就没法比，直接不跑。 */
async function runTemporaryReconcile(): Promise<boolean> {
  const declarationName = detected.value?.socialSecurityWorkbookName
  // 不适用独立核对时仍由生成端检查所需依据，保持原有适用范围。
  if (!hasTemporaryStaff.value || !declarationName || !temporarySalaryImported.value || temporarySalaryImported.value.period !== temporarySalaryPeriod.value) return true
  const period = selectedPeriodText.value
  if (!period) return false
  const requestId = ++temporaryReconcileRequestId
  ++temporaryStateRequestId
  temporaryReconciling.value = true
  try {
    const result = await window.salaryApi.reconcileTemporaryPayroll(period, declarationName)
    if (requestId === temporaryReconcileRequestId && period === selectedPeriodText.value && hasTemporaryStaff.value) {
      temporaryReconcile.value = result
      return result.passed
    }
    return false
  } catch (error) {
    if (requestId === temporaryReconcileRequestId && period === selectedPeriodText.value) {
      temporaryReconcile.value = null
      ElMessage.error(error instanceof Error ? error.message : '校聘人员核对失败')
    }
    return false
  } finally {
    if (requestId === temporaryReconcileRequestId) temporaryReconciling.value = false
  }
}

/** 核对表的展开行：每个险种一行，个人与单位分列，分摊计算的单元格要标出来。 */
const temporaryReconcileRows = computed(() =>
  (temporaryReconcile.value?.insurance.items ?? [])
    .filter((entry) => entry.personal || entry.employer)
    .map((entry) => ({
      label: entry.label,
      headcount: `${entry.declaredHeadcount} / ${entry.activeHeadcount ?? 0} + ${entry.temporaryHeadcount}`,
      headcountMatched: entry.headcountMatched,
      personal: entry.personal,
      employer: entry.employer
    }))
)

watch(
  () => report.value,
  () => {
    const first = firstVisibleSheetName(visibleSheets.value)
    if (!first) return
    if (!visibleSheets.value.some((sheet) => sheet.name === activeReportSheet.value)) {
      activeReportSheet.value = first
    }
  }
)

const currentPeriodKey = computed(() => {
  const now = currentDate.value
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
})

const selectedMonth = ref<string>(currentPeriodKey.value)

const selectedPeriod = computed(() => parsePeriodKey(selectedMonth.value || currentPeriodKey.value))
const selectedMonthLabel = computed(() => periodKey(selectedPeriod.value.year, selectedPeriod.value.month))
const selectedMonthDisplay = computed(() => `${selectedPeriod.value.year}年${selectedPeriod.value.month}月`)
// 报账/保险工作期保持 YYYY-MM；校聘工资单独默认取上月。
const selectedPeriodText = computed(
  () => `${selectedPeriod.value.year}-${String(selectedPeriod.value.month).padStart(2, '0')}`
)
// The history panel groups every version of a month together with its
// school-hire outputs. One logical page is a complete month, never a row slice.
watch(selectedMonthLabel, () => {
  historyReportRequestId++
  history.value = []
  void refreshHistory({ includeRelated: false })
}, { flush: 'sync' })
watch(selectedMonth, () => {
  ++schoolHirePreviewSequence; ++schoolHireBundleSequence; schoolHireBundle.value = null; schoolHireCompositionError.value = ''; selectedSchoolHireReport.value = null; schoolHireReportHtml.value = ''; schoolHirePrintSheet.value = null; reportGroup.value = 'regular'
  manuallySelectedSourceVersionIds.value = {}
  void refreshSourceVersions()
  // 换月份后上个月的核对结论不能留在屏幕上，否则容易被当成本月的。
  temporaryReconcile.value = null
  temporaryImported.value = null
  temporarySalaryImported.value = null
  temporaryStateError.value = ''
  ++temporaryReconcileRequestId
  temporaryReconciling.value = false
  void refreshTemporaryPayrollState()
  void syncSelectedMonthSchoolHireOutput()
})
const isSelectedMonthCurrent = computed(() => selectedMonthLabel.value === currentPeriodKey.value)
const selectedMonthRuns = computed(() =>
  history.value.filter((row) => row.year === selectedPeriod.value.year && row.month === selectedPeriod.value.month)
)
const historyActionRowKeys = computed(() => selectedMonthRuns.value.map((row) => row.id))
const selectedReportRun = computed(() =>
  selectedReportRunId.value
    ? selectedMonthRuns.value.find((row) => row.id === selectedReportRunId.value) ?? null
    : null
)
const selectedHistoryRun = computed(() => selectedReportRun.value ?? pickLatestMonthRun(selectedMonthRuns.value))
const selectedMonthArchivedRun = computed(() => selectedMonthRuns.value.find((row) => row.archivedAt) ?? null)
const isSelectedMonthArchived = computed(() => Boolean(selectedMonthArchivedRun.value))
const selectedMonthStatus = computed(() => {
  if (selectedMonthArchivedRun.value) return '已月结'
  if (!isSelectedMonthCurrent.value) return '仅可查看'
  if (selectedHistoryRun.value) return '可处理'
  return '未生成'
})
const selectedMonthFileCount = computed(() => {
  const row = selectedHistoryRun.value
  if (!row) return 0
  return [
    row.salaryImportPath,
    row.payrollBackpayPath,
    row.insuranceImportPath,
    row.voucherImportPath,
    row.archiveDir
  ].filter(Boolean).length
})

function reconciliationOfRun(
  row: MonthlyPayrollRun
): MonthlyPayrollReconciliationResult | null {
  // 历史列表精简版直接带 reconciliation；完整快照场景仍从 reportSnapshot 取，兼容两种来源。
  return row.reconciliation ?? row.reportSnapshot?.reconciliation ?? null
}

const {
  sourceVersionPath,
  effectiveSourcePath,
  effectiveSourceName,
  sourceVersionHint,
  canSwitchSourceVersion,
  switchSourceVersion
} = usePayrollSourceVersions({
  sourceVersions,
  switchingSourceVersionId,
  manuallySelectedSourceVersionIds,
  isSelectedMonthCurrent,
  isSelectedMonthArchived,
  refreshHistory
})

const salarySourcePath = computed(() => effectiveSourcePath('salary', detected.value?.salaryWorkbookPath))
const socialSourcePath = computed(() => effectiveSourcePath('social', detected.value?.socialSecurityWorkbookPath))
const taxSourcePath = computed(() => effectiveSourcePath('tax', detected.value?.taxWorkbookPath))
// 当前监控目录和历史报账记录都能提供工资表；历史记录由主进程继续回退到月结归档文件。
const hasSalaryWorkbookSource = computed(() =>
  Boolean(salarySourcePath.value || selectedHistoryRun.value?.sourceSalaryPath)
)
const effectiveDataSourceMode = computed<MonthlyPayrollDataSourceMode>(() => selectedDataSourceMode.value)
const salaryPrintMode = computed<MonthlyPayrollDataSourceMode>(() =>
  report.value?.dataSourceMode ?? selectedHistoryRun.value?.dataSourceMode ?? effectiveDataSourceMode.value
)
const hasSalaryPrintSource = computed(() => salaryPrintMode.value === 'integrated' || hasSalaryWorkbookSource.value)

// 工资表源文件就绪即后台预热 HTML/PDF 打印页数统计，用户点“生成”时可直接命中缓存。
// fire-and-forget：失败静默；主进程单飞锁去重，不阻塞任何交互。一体化模式无源文件、不触发。
watch(
  [salarySourcePath, effectiveDataSourceMode],
  ([salaryPath, mode]) => {
    if (mode !== 'salary-workbook' || !salaryPath) return
    void window.salaryApi
      .prewarmMonthlyPayrollPrintSummary({
        salaryWorkbookPath: salaryPath,
        taxWorkbookPath: taxSourcePath.value || undefined
      })
      .catch(() => undefined)
  },
  { immediate: true }
)
const effectiveProcessScope = computed<ProcessMode>(() =>
  socialSourcePath.value ? 'salary-social' : 'salary'
)
const selectedDataSourceModeText = computed(() => dataSourceModeText(effectiveDataSourceMode.value))
const canRun = computed(() => !isSelectedMonthArchived.value && isSelectedMonthCurrent.value)

const modeText = computed(() => {
  const scope = ['工资', socialSourcePath.value ? '社保' : '', taxSourcePath.value ? '个税' : '']
    .filter(Boolean)
    .join('+')
  return `${effectiveDataSourceMode.value === 'salary-workbook' ? 'Excel' : '本地'}：${scope}`
})

const fileRows = computed(() => [
  // 本地数据模式根本不读工资表 Excel（currentPayload 只在工资表模式传路径），不显示这一项。
  ...(effectiveDataSourceMode.value === 'integrated' ? [] : [{
    label: '工资表 Excel',
    required: true,
    name: effectiveSourceName('salary', detected.value?.salaryWorkbookName, detected.value?.salaryWorkbookPath),
    path: salarySourcePath.value,
    hint: sourceVersionHint('salary',
      salarySourcePath.value
        ? '检测到工资表，本月按 Excel 兼容模式校准本地工资数据'
        : '当前为 Excel 工资表模式，请先放入本月工资表 Excel；若不再使用工资表 Excel，请到系统设置切换为本地数据模式',
      detected.value?.salaryWorkbookPath
    )
  }]),
  {
    label: '社保未申报汇总',
    required: true,
    name: effectiveSourceName('social', detected.value?.socialSecurityWorkbookName, detected.value?.socialSecurityWorkbookPath),
    path: socialSourcePath.value,
    hint: sourceVersionHint('social',
      socialSourcePath.value
        ? '社保每月必办，已纳入本次最终候选结果'
        : '社保每月必办；未补齐前只能生成阶段结果，不能月结',
      detected.value?.socialSecurityWorkbookPath
    )
  },
  {
    label: '个税计算表',
    required: false,
    name: effectiveSourceName('tax', detected.value?.taxWorkbookName, detected.value?.taxWorkbookPath),
    path: taxSourcePath.value,
    hint: sourceVersionHint('tax', '未检测到时跳过个税扣款和补发工资', detected.value?.taxWorkbookPath)
  },

])

async function confirmMonthlyPayrollPreprocess(): Promise<boolean> {
  // 预处理前把“本次按什么来源、处理哪些文件”说清楚，避免用户误把阶段结果当最终结果。
  const hasSalary = effectiveDataSourceMode.value === 'salary-workbook' && Boolean(salarySourcePath.value)
  if (effectiveDataSourceMode.value === 'salary-workbook' && !hasSalary) {
    ElMessage.warning('当前为 Excel 工资表模式，请先放入本月工资表 Excel；若不再使用工资表 Excel，请到「系统设置 → 工资设置」切换为「本地数据模式」。')
    return false
  }
  const hasSocial = Boolean(socialSourcePath.value)
  const hasTax = Boolean(taxSourcePath.value)
  const includesSalary = true
  const includesSocial = hasSocial
  const includesTax = hasTax
  let periodInspection: MonthlyPayrollSourcePeriodInspection | null = null
  if (hasSocial || hasTax) {
    const payload = currentPayload()
    if (!payload) return false
    try {
      periodInspection = await window.salaryApi.inspectMonthlyPayrollSourcePeriods(payload)
    } catch (error) {
      ElMessage.error(error instanceof Error ? error.message : '社保或个税所属期校验失败')
      return false
    }
  }
  const scope = [
    includesSalary ? '工资' : '',
    includesSocial ? '社保' : '',
    includesTax ? '个税' : ''
  ].filter(Boolean)
  const salarySource = effectiveDataSourceMode.value === 'integrated'
    ? '本地数据模式：使用本地在职工资/退休工资/其他工资'
    : hasSalary
      ? '已检测到工资表 Excel，作为本月权威来源'
      : '未检测到工资表 Excel，使用本地在职工资/退休工资/其他工资'
  const rows = [
    {
      item: '工资',
      detected: salarySource,
      action: hasSalary
        ? '先校准本地工资数据，再生成工资报账'
        : '按本地工资数据生成工资报账'
    },
    {
      item: '社保',
      detected: hasSocial
        ? periodInspection?.socialSecurity?.message ?? '已检测到社保未申报汇总'
        : '未检测到社保文件',
      action: includesSocial ? '生成社保报账' : '本次不报社保',
      danger: !includesSocial
    },
    {
      item: '个税',
      detected: hasTax ? periodInspection?.tax?.message ?? '已检测到个税文件' : '未检测到个税文件',
      action: includesTax ? '生成个税扣款' : '本次不报个税',
      danger: !includesTax
    }
  ]
  const tableRows = rows
    .map((row) => {
      const danger = 'danger' in row && row.danger
      const actionCell = danger
        ? `<span style="color:#dc2626;font-weight:600;">${escapeHtml(row.action)}</span>`
        : escapeHtml(row.action)
      return `<tr><td>${escapeHtml(row.item)}</td><td>${escapeHtml(row.detected)}</td><td>${actionCell}</td></tr>`
    })
    .join('')
  const message =
    `<div class="payroll-confirm-summary">权威来源：${escapeHtml(selectedDataSourceModeText.value)}；本次将处理：${escapeHtml(scope.join('、'))}</div>` +
    '<table class="payroll-confirm-table"><thead><tr><th>项目</th><th>检测结果</th><th>处理方式</th></tr></thead>' +
    `<tbody>${tableRows}</tbody></table>`

  try {
    await ElMessageBox.confirm(
      message,
      '确认工资报账范围',
      {
        type: 'info',
        confirmButtonText: '确认并开始',
        cancelButtonText: '返回检查',
        dangerouslyUseHTMLString: true,
        customClass: 'monthly-payroll-confirm-box'
      }
    )
    return true
  } catch {
    return false
  }
}

function currentPayload(
  options: {
    confirmWriteBack?: boolean
    confirmIdentityFallback?: boolean
    salaryImportFields?: string[]
    salaryImportIdCards?: string[]
  } = {}
): WorkflowRunPayload | null {
  const period = selectedPeriod.value
  const processScope = effectiveProcessScope.value
  return {
    monthlyPayroll: {
      salaryWorkbookPath: effectiveDataSourceMode.value === 'salary-workbook' ? salarySourcePath.value : undefined,
      socialSecurityWorkbookPath: socialSourcePath.value,
      taxWorkbookPath: taxSourcePath.value,
      year: period.year,
      month: period.month,
      confirmWriteBack: options.confirmWriteBack,
      confirmIdentityFallback: options.confirmIdentityFallback,
      salaryImportFields: options.salaryImportFields,
      salaryImportIdCards: options.salaryImportIdCards,
      processScope,
      dataSourceMode: effectiveDataSourceMode.value
    }
  }
}

function resultLineTooltipLines(
  run: WorkflowRunResult | null,
  text: string
): string[] {
  return run?.messageTooltips?.find((item) => item.message === text)?.lines ?? []
}

function resultLineHasTooltip(
  run: WorkflowRunResult | null,
  text: string
): boolean {
  return resultLineTooltipLines(run, text).length > 0
}

async function confirmMonthlyPayrollWriteBack(
  preview: MonthlyPayrollWriteBackPreview
): Promise<boolean> {
  // 工资表金额写回会改变本地工资数据，必须由用户确认后再复核生成。
  const examples = preview.examples.length
    ? `\n\n示例：\n${preview.examples.map((item) => `- ${item}`).join('\n')}`
    : ''
  const manual = preview.manualCount > 0
    ? `\n\n另有 ${preview.manualCount} 项差异需要人工判断，自动回写后系统会继续复核。`
    : ''
  try {
    await ElMessageBox.confirm(
      `发现 ${preview.syncableCount} 项工资表金额差异可回写到本地工资数据，涉及 ${preview.personCount} 人。确认后会按字段当前承载批次写回，并重新核对。${examples}${manual}`,
      '确认回写本地工资数据',
      {
        type: 'warning',
        confirmButtonText: '确认回写并复核',
        cancelButtonText: '暂不回写'
      }
    )
    return true
  } catch {
    return false
  }
}

async function confirmMonthlyPayrollIdentityFallback(
  preview: MonthlyPayrollWriteBackPreview
): Promise<boolean> {
  if (preview.identityBlockedCount > 0) return false
  const examples = preview.identityReviewExamples.length
    ? `\n\n示例：\n${preview.identityReviewExamples.map((item) => `- ${item}`).join('\n')}`
    : ''
  try {
    await ElMessageBox.confirm(
      `发现 ${preview.identityConfirmableCount} 条工资表与本地工资数据身份证不一致，但姓名唯一匹配。确认后系统会记住这些身份匹配关系，以后工资导入、补发工资和复核都会按同一人处理；不会自动修改原始身份证号。${examples}`,
      '确认身份匹配',
      {
        type: 'warning',
        confirmButtonText: '确认并继续',
        cancelButtonText: '先不继续'
      }
    )
    return true
  } catch {
    return false
  }
}

let personallyPaidTaxToken: string | undefined
let blankTaxZeroToken: string | undefined
let arrearsAttributionSelection: MonthlyPayrollArrearsAttributionSelection | undefined
let socialActiveDiffToken: string | undefined
watch(selectedPeriodText, () => {
  personallyPaidTaxToken = undefined
  blankTaxZeroToken = undefined
  arrearsAttributionSelection = undefined
  socialActiveDiffToken = undefined
})

async function runReviewedPayrollWorkflow(name: string, payload: WorkflowRunPayload): Promise<WorkflowRunResult> {
  const inputSignature = JSON.stringify(currentPayload())
  let reviewedPayload = {
    ...payload,
    monthlyPayroll: {
      ...payload.monthlyPayroll,
      personallyPaidTaxToken,
      blankTaxZeroToken,
      arrearsAttribution: arrearsAttributionSelection,
      socialActiveDiffToken
    }
  }
  let result = await window.salaryApi.runWorkflow(name, reviewedPayload)
  const blankTaxReview = result.monthlyPayrollBlankTaxReview
  if (blankTaxReview) {
    try {
      await ElMessageBox.confirm(h('div', {}, [
        h('p', { style: { marginBottom: '8px' } }, `${blankTaxReview.period} 所属期个税表中以下人员税额为空白（未填数字，不自动按 0 处理也不沿用旧税额）。请核对原申报文件：`),
        h('ul', { style: { maxHeight: '45vh', overflow: 'auto', paddingLeft: '18px' } }, blankTaxReview.rows.map(row =>
          h('li', { key: row.rowNumber }, `第 ${row.rowNumber} 行 · ${row.name}${row.idCard ? `（${row.idCard}）` : ''}：税额为空白`)
        ))
      ]), '核对空白个税记录', {
        confirmButtonText: '确认按 0 元处理并继续',
        cancelButtonText: '返回修改申报文件',
        customClass: 'payroll-full-diff-dialog',
        closeOnClickModal: false
      })
    } catch {
      blankTaxZeroToken = undefined
      return { ...result, warnings: ['个税表空白税额记录待人工核对'] }
    }
    if (JSON.stringify(currentPayload()) !== inputSignature) {
      personallyPaidTaxToken = undefined
      blankTaxZeroToken = undefined
      arrearsAttributionSelection = undefined
      socialActiveDiffToken = undefined
      throw new Error('界面工资期或来源选择已变化，请重新预览')
    }
    blankTaxZeroToken = blankTaxReview.token
    reviewedPayload = { ...reviewedPayload, monthlyPayroll: { ...reviewedPayload.monthlyPayroll, blankTaxZeroToken } }
    try {
      result = await window.salaryApi.runWorkflow(name, reviewedPayload)
    } catch (error) {
      blankTaxZeroToken = undefined
      throw error
    }
  }
  const taxReview = result.monthlyPayrollPersonalTaxReview
  if (taxReview) {
    try {
      await ElMessageBox.confirm(h('div', {}, [
        h('p', {}, `${taxReview.period} 所属期，以下人员本次工资未代扣个税。请确认名单和本人缴款情况。`),
        h('ul', { style: { maxHeight: '45vh', overflow: 'auto' } }, taxReview.rows.map(row =>
          h('li', { key: row.rowNumber }, `${row.name}　${formatMoney(row.amount)} 元　本人已缴`)
        ))
      ]), '核对未代扣个税', {
        confirmButtonText: '确认本人已缴并继续',
        cancelButtonText: '返回核对',
        closeOnClickModal: false
      })
    } catch {
      personallyPaidTaxToken = undefined
      return { ...result, warnings: ['这批未代扣个税仍待核对'] }
    }
    if (JSON.stringify(currentPayload()) !== inputSignature) {
      personallyPaidTaxToken = undefined
      arrearsAttributionSelection = undefined
      throw new Error('界面工资期或来源选择已变化，请重新预览')
    }
    personallyPaidTaxToken = taxReview.token
    reviewedPayload = { ...reviewedPayload, monthlyPayroll: { ...reviewedPayload.monthlyPayroll, personallyPaidTaxToken } }
    try {
      result = await window.salaryApi.runWorkflow(name, reviewedPayload)
    } catch (error) {
      personallyPaidTaxToken = undefined
      throw error
    }
  }
  const arrearsReview = result.monthlyPayrollArrearsAttributionReview
  if (arrearsReview) {
    const decisions = reactive<Record<string, MonthlyPayrollArrearsAttributionCohort>>(
      Object.fromEntries(arrearsReview.rows.map(row => [row.key, row.defaultCohort]))
    )
    const setAll = (cohort: MonthlyPayrollArrearsAttributionCohort) => {
      for (const row of arrearsReview.rows) decisions[row.key] = cohort
    }
    try {
      await ElMessageBox.confirm(
        () => h('div', {}, [
          h('p', { style: { marginBottom: '8px' } }, `以下 ${arrearsReview.rows.length} 笔往期社保补缴缺少同批养老/年金对照，无法自动区分在职与校聘。请逐笔选择归属（默认在职）：`),
          h('div', { style: { display: 'flex', gap: '8px', marginBottom: '8px' } }, [
            h('button', { type: 'button', style: { padding: '2px 10px', cursor: 'pointer' }, onClick: () => setAll('regular') }, '全部选在职'),
            h('button', { type: 'button', style: { padding: '2px 10px', cursor: 'pointer' }, onClick: () => setAll('school') }, '全部选校聘')
          ]),
          h('div', { style: { maxHeight: '50vh', overflow: 'auto' } }, [
            h('table', { style: { borderCollapse: 'collapse', width: '100%', fontSize: '13px' } }, [
              h('thead', {}, [
                h('tr', {}, ['所属期', '补缴项目', '人数', '金额（元）', '归属'].map(title =>
                  h('th', { style: { padding: '6px', border: '1px solid #ddd', background: '#f5f7fa', textAlign: 'left' } }, title)
                ))
              ]),
              h('tbody', {}, arrearsReview.rows.map(row =>
                h('tr', { key: row.key }, [
                  h('td', { style: { padding: '6px', border: '1px solid #ddd', whiteSpace: 'nowrap' } }, row.period),
                  h('td', { style: { padding: '6px', border: '1px solid #ddd' } }, row.itemName),
                  h('td', { style: { padding: '6px', border: '1px solid #ddd', textAlign: 'right' } }, String(row.headcount)),
                  h('td', { style: { padding: '6px', border: '1px solid #ddd', textAlign: 'right', whiteSpace: 'nowrap' } }, formatMoney(row.amount)),
                  h('td', { style: { padding: '6px', border: '1px solid #ddd', whiteSpace: 'nowrap' } }, [
                    h('label', { style: { marginRight: '10px', cursor: 'pointer' } }, [
                      h('input', {
                        type: 'radio',
                        name: `arrears_${row.key}`,
                        checked: decisions[row.key] === 'regular',
                        onChange: () => { decisions[row.key] = 'regular' }
                      }),
                      ' 在职'
                    ]),
                    h('label', { style: { cursor: 'pointer' } }, [
                      h('input', {
                        type: 'radio',
                        name: `arrears_${row.key}`,
                        checked: decisions[row.key] === 'school',
                        onChange: () => { decisions[row.key] = 'school' }
                      }),
                      ' 校聘'
                    ])
                  ])
                ])
              ))
            ])
          ])
        ]),
        '确认往期社保补缴归属',
        {
          confirmButtonText: '确认归属并继续',
          cancelButtonText: '取消',
          customClass: 'payroll-full-diff-dialog',
          closeOnClickModal: false
        }
      )
    } catch {
      arrearsAttributionSelection = undefined
      return { ...result, warnings: ['这批往期社保补缴归属仍待确认'] }
    }
    if (JSON.stringify(currentPayload()) !== inputSignature) {
      personallyPaidTaxToken = undefined
      arrearsAttributionSelection = undefined
      socialActiveDiffToken = undefined
      throw new Error('界面工资期或来源选择已变化，请重新预览')
    }
    arrearsAttributionSelection = { token: arrearsReview.token, decisions: { ...decisions } }
    reviewedPayload = { ...reviewedPayload, monthlyPayroll: { ...reviewedPayload.monthlyPayroll, arrearsAttribution: arrearsAttributionSelection } }
    try {
      result = await window.salaryApi.runWorkflow(name, reviewedPayload)
    } catch (error) {
      arrearsAttributionSelection = undefined
      throw error
    }
  }
  const socialDiffReview = result.monthlyPayrollSocialDiffReview
  if (socialDiffReview) {
    try {
      await ElMessageBox.confirm(h('div', {}, [
        h('p', { style: { marginBottom: '8px' } }, `${socialDiffReview.period} 本期在职社保申报与工资表存在以下差异（如调出/退休人员单独缴纳社保或减员时间差）。默认不允许直接生成；确认后将按实际社保申报金额入账并继续生成报表（不修改个人工资代扣）：`),
        h('ul', { style: { maxHeight: '45vh', overflow: 'auto', paddingLeft: '18px' } }, socialDiffReview.items.map((item, idx) =>
          h('li', { key: idx, style: { marginBottom: '4px' } }, item)
        ))
      ]), '核对在职社保差异', {
        confirmButtonText: '确认按实际申报入账并继续',
        cancelButtonText: '返回核对',
        customClass: 'payroll-full-diff-dialog',
        closeOnClickModal: false
      })
    } catch {
      socialActiveDiffToken = undefined
      return { ...result, warnings: ['本期在职社保差异仍待核对'] }
    }
    if (JSON.stringify(currentPayload()) !== inputSignature) {
      personallyPaidTaxToken = undefined
      arrearsAttributionSelection = undefined
      socialActiveDiffToken = undefined
      throw new Error('界面工资期或来源选择已变化，请重新预览')
    }
    socialActiveDiffToken = socialDiffReview.token
    reviewedPayload = { ...reviewedPayload, monthlyPayroll: { ...reviewedPayload.monthlyPayroll, socialActiveDiffToken } }
    try {
      result = await window.salaryApi.runWorkflow(name, reviewedPayload)
    } catch (error) {
      socialActiveDiffToken = undefined
      throw error
    }
  }
  const review = result.payrollWriteReview
  if (!review) return result
  const headings = ['姓名','证件号码','工资批次','字段','原值','新值','说明']
  const rows = review.rows.map(row => h('tr', {}, [row.name,row.idCard,row.batchCode,row.fieldName,row.oldValue,row.newValue,row.reason].map(value=>h('td',{style:{padding:'6px',border:'1px solid #ddd'}},String(value)))))
  try {
    await ElMessageBox.confirm(h('div',{},[
      h('p',{},review.period+'：全部 '+review.rows.length+' 项差异。取消不会写入；包含其他批次清零和重算合计。'),
      h('div',{style:{maxHeight:'60vh',overflow:'auto'}},[h('table',{style:{borderCollapse:'collapse',width:'100%'}},[h('thead',{},[h('tr',{},headings.map(value=>h('th',{},value)))]),h('tbody',{},rows)])])
    ]),'核对工资回写的完整差异',{confirmButtonText:'确认全部差异并写入',cancelButtonText:'取消',customClass:'payroll-full-diff-dialog',closeOnClickModal:false})
  } catch {
    personallyPaidTaxToken = undefined
    arrearsAttributionSelection = undefined
    socialActiveDiffToken = undefined
    return {...result,warnings:['已取消，未写入工资差异']}
  }
  if (JSON.stringify(currentPayload())!==inputSignature) {
    personallyPaidTaxToken = undefined
    arrearsAttributionSelection = undefined
    socialActiveDiffToken = undefined
    throw new Error('界面工资期或来源选择已变化，请重新预览')
  }
  return window.salaryApi.runWorkflow(name,{...reviewedPayload,monthlyPayroll:{...reviewedPayload.monthlyPayroll,payrollReviewToken:review.token}})
}

let preprocessConfirming = false

async function runPreprocess(): Promise<void> {
  if (running.value || generating.value || preprocessConfirming) return
  if (!isSelectedMonthCurrent.value) {
    ElMessage.warning('工资报账只能处理当月业务，请切回当前月份')
    return
  }
  if (isSelectedMonthArchived.value) {
    ElMessage.warning(`${selectedMonthDisplay.value}已月结，不能再次进行工资报账`)
    return
  }
  if (!canRun.value) {
    ElMessage.warning(isSelectedMonthArchived.value ? `${selectedMonthDisplay.value}已月结` : '当前月份暂不可处理')
    return
  }
  preprocessConfirming = true
  let confirmedMode: boolean
  try {
    confirmedMode = await confirmMonthlyPayrollPreprocess()
  } finally {
    preprocessConfirming = false
  }
  if (!confirmedMode) return

  running.value = true
  result.value = null
  generateResult.value = null
  report.value = null
  selectedReportRunId.value = null
  try {
    const payload = currentPayload()
    if (!payload) return
    const next = await runReviewedPayrollWorkflow('monthly-payroll.preprocess', payload)
    result.value = next
    emit('workflowNotice', next)
    await refreshSourceVersions()
    const writeBack = next.monthlyPayrollWriteBack
    if (writeBack?.requiresIdentityConfirmation && writeBack.identityConfirmableCount > 0) {
      const confirmedIdentity = await confirmMonthlyPayrollIdentityFallback(writeBack)
      if (!confirmedIdentity) {
        ElMessage.info('已暂不继续，可核对身份证后再次预处理')
        return
      }
      const identityPayload = currentPayload({ confirmIdentityFallback: true })
      if (!identityPayload) return
      const identityResult = await runReviewedPayrollWorkflow(
        'monthly-payroll.preprocess',
        identityPayload
      )
      result.value = identityResult
      emit('workflowNotice', identityResult)
      await refreshSourceVersions()
      const confirmedWriteBack = identityResult.monthlyPayrollWriteBack
      if (confirmedWriteBack?.requiresConfirmation && confirmedWriteBack.syncableCount > 0) {
        const confirmed = await confirmMonthlyPayrollWriteBack(confirmedWriteBack)
        if (!confirmed) {
          ElMessage.info('已暂不回写，可处理后再次预处理')
          return
        }
        const confirmedPayload = currentPayload({
          confirmIdentityFallback: true,
          confirmWriteBack: true
        })
        if (!confirmedPayload) return
        const confirmedResult = await runReviewedPayrollWorkflow(
          'monthly-payroll.preprocess',
          confirmedPayload
        )
        result.value = confirmedResult
        emit('workflowNotice', confirmedResult)
        await refreshSourceVersions()
        if (confirmedResult.ok && confirmedResult.warnings.length === 0) {
          ElMessage.success('身份与回写复核通过，开始生成报表')
          await runGenerate(confirmedResult.monthlyPayrollWriteBack)
        } else if (confirmedResult.ok) {
          ElMessage.warning('预处理存在提醒，已停止自动生成报表；请查看页面结果或系统通知')
        } else {
          ElMessage.error(confirmedResult.warnings[0] ?? '月度工资报账预处理失败')
        }
        return
      }
      if (identityResult.ok) {
        ElMessage.success('身份确认通过，月度工资报账预处理完成')
        if (identityResult.warnings.length === 0) {
          await runGenerate(identityResult.monthlyPayrollWriteBack)
        } else {
          ElMessage.warning('预处理存在提醒，已停止自动生成报表；请查看页面结果或系统通知')
        }
      } else {
        ElMessage.error(identityResult.warnings[0] ?? '月度工资报账预处理失败')
      }
      return
    }
    if (writeBack?.requiresConfirmation && writeBack.syncableCount > 0) {
      const confirmed = await confirmMonthlyPayrollWriteBack(writeBack)
      if (!confirmed) {
        ElMessage.info('已暂不回写，可处理后再次预处理')
        return
      }
      const confirmedPayload = currentPayload({ confirmWriteBack: true })
      if (!confirmedPayload) return
      const confirmedResult = await runReviewedPayrollWorkflow(
        'monthly-payroll.preprocess',
        confirmedPayload
      )
      result.value = confirmedResult
      emit('workflowNotice', confirmedResult)
      await refreshSourceVersions()
      if (confirmedResult.ok && confirmedResult.warnings.length === 0) {
        ElMessage.success('回写复核通过，开始生成报表')
        await runGenerate(confirmedResult.monthlyPayrollWriteBack)
      } else if (confirmedResult.ok) {
        ElMessage.warning('预处理存在提醒，已停止自动生成报表；请查看页面结果或系统通知')
      } else {
        ElMessage.error(confirmedResult.warnings[0] ?? '月度工资报账预处理失败')
      }
      return
    }
    if (next.ok) {
      ElMessage.success('月度工资报账预处理完成')
      if (next.warnings.length === 0) {
        await runGenerate(next.monthlyPayrollWriteBack)
      } else {
        ElMessage.warning('预处理存在提醒，已停止自动生成报表；请查看页面结果或系统通知')
      }
    } else {
      ElMessage.error(next.warnings[0] ?? '月度工资报账预处理失败')
    }
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '月度工资报账预处理失败')
  } finally {
    running.value = false
  }
}

async function runGenerate(writeBack?: MonthlyPayrollWriteBackPreview): Promise<void> {
  if (!isSelectedMonthCurrent.value) {
    ElMessage.warning('工资报账只能处理当月业务，请切回当前月份')
    return
  }
  if (isSelectedMonthArchived.value) {
    ElMessage.warning(`${selectedMonthDisplay.value}已月结，不能重新生成报表`)
    return
  }
  if (!canRun.value) {
    ElMessage.warning(isSelectedMonthArchived.value ? `${selectedMonthDisplay.value}已月结` : '当前月份暂不可处理')
    return
  }
  generating.value = true
  generateResult.value = null
  report.value = null
  selectedReportRunId.value = null
  try {
    // 各预处理确认分支共用此入口；核对返回后独占业务锁已释放，才提交生成。
    const generationPeriod = selectedPeriodText.value
    if (!await runTemporaryReconcile()) {
      ElMessage.warning('校聘保险核对未通过或核对期间数据已变化，已停止生成；请查看核对提示后重试')
      return
    }
    if (generationPeriod !== selectedPeriodText.value) throw new Error('报账月份已变化，请重新核对后生成')
    const payload = currentPayload({
      confirmIdentityFallback: Boolean(writeBack?.identityReviewCount && writeBack.identityBlockedCount === 0),
      salaryImportFields: writeBack?.salaryImportFields,
      salaryImportIdCards: writeBack?.salaryImportIdCards
    })
    if (!payload) return
    const next = await runReviewedPayrollWorkflow('monthly-payroll.generate', payload)
    generateResult.value = next
    emit('workflowNotice', next)
    if (next.ok) {
      selectedMonth.value = selectedMonthLabel.value
      if (next.monthlyPayrollReport) {
        showReportSnapshot(next.monthlyPayrollReport)
        selectedReportRunId.value = null
        const refreshed = refreshHistory()
        const request = historyListRequestId
        void refreshed.then((nextHistory) => {
          if (request !== historyListRequestId) return
          const latest = pickLatestMonthRun(
            nextHistory.filter((row) => row.year === selectedPeriod.value.year && row.month === selectedPeriod.value.month)
          )
          selectedReportRunId.value = latest?.id ?? null
        }).catch((error) => {
          console.warn('生成后刷新工资报账历史失败', error)
        })
      } else {
        const nextHistory = await refreshHistory()
        const latest = pickLatestMonthRun(
          nextHistory.filter((row) => row.year === selectedPeriod.value.year && row.month === selectedPeriod.value.month)
        )
        if (latest) {
          await loadHistoryReport(latest, false)
        }
      }
      ElMessage.success(next.messages[0] ?? '月度工资报账汇总生成完成')
    } else {
      ElMessage.error(next.warnings[0] ?? '月度工资报账汇总生成失败')
    }
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '月度工资报账汇总生成失败')
  } finally {
    generating.value = false
  }
}

// 全部打印沿用既有组合；导出 PDF 另加「自动生成」并按用户指定的六表顺序输出。
// 工资汇总查找时新旧三个名称都认，输出时统一改成当前名称。
const HTML_PRINT_COMPANION_SHEETS = ['退休房补', '五险一金', PAYROLL_SUMMARY_SHEET_NAME]
const PDF_EXPORT_REPORT_SHEETS = ['自动生成', '五险一金', PAYROLL_SUMMARY_SHEET_NAME, '退休房补']
const RETIRED_HOUSING_ROWS_PER_PAGE: Record<'small' | 'a4', number> = {
  small: 20,
  a4: 50
}
const PRINT_ALL_SHEETS = [
  '自动生成',
  '五险一金',
  PAYROLL_SUMMARY_SHEET_NAME,
  '报销凭证',
  '退休房补'
] as const

const currentPrinterName = computed(() =>
  isVoucherPrintSheet(activeSheet.value?.name)
    ? printSettings.value.voucherPrinterName
    : printSettings.value.reportPrinterName
)

function currentPrintRequest(printerName: string, sheetName = activeSheet.value?.name): PrintRequest {
  if (isVoucherPrintSheet(sheetName)) {
    return {
      printerName,
      scaleFactor: 100,
      pageSize: { width: 230000, height: 132000 }
    }
  }
  return {
    printerName,
    scaleFactor: 100,
    pageSize: { width: 210000, height: 297000 },
    landscape: reportPrintProfile.value.orientation === 'landscape'
  }
}

function parsePrintPageSelection(value: string, totalPages: number): PrintPageSelection {
  const trimmed = value.trim()
  if (!trimmed) return { ok: true }
  if (totalPages <= 0) return { ok: false, message: '当前视图没有可打印页面' }

  const pages = new Set<number>()
  let hasInvalidPart = false
  for (const part of trimmed.split(/[,，]/)) {
    const rangeText = part.trim()
    if (!rangeText) continue
    const [fromText, toText = fromText] = rangeText.split(/[-~～]/).map((item) => item.trim())
    const from = Number(fromText)
    const to = Number(toText)
    if (!Number.isInteger(from) || !Number.isInteger(to) || from <= 0 || to <= 0) {
      hasInvalidPart = true
      continue
    }
    const start = Math.min(from, to)
    const end = Math.max(from, to)
    if (end > totalPages) {
      return { ok: false, message: `当前视图共 ${totalPages} 页，不能打印第 ${end} 页` }
    }
    for (let page = start; page <= end; page += 1) {
      pages.add(page)
    }
  }

  if (hasInvalidPart || pages.size === 0) {
    return { ok: false, message: '打印页码格式不正确，请输入 1 或 1-2' }
  }

  return { ok: true, pages: Array.from(pages).sort((a, b) => a - b) }
}

async function prepareVoucherPrint(contextKey: string): Promise<void> {
  await ensurePrintFontAvailable(voucherPrintProfile.value.fontFamily)
  await document.fonts.ready
  if (!await refreshVoucherPrintTotalPages()) throw new Error('附件页数计算期间排版已变化，请重新打印')
  // 计页完成后才渲染附件张数，等待最终字体及排版再测量。
  await document.fonts.ready
  assertPrintContext(contextKey)
  if (!isVoucherPrintSheet(activeSheet.value?.name)) throw new Error('当前报表已切换，请重新打印')
}

async function printCurrentViewForSheet(printerName: string, sheetName = activeSheet.value?.name): Promise<void> {
  const pageSelection = parsePrintPageSelection(printPageRangeText.value, printablePageCountForSheet(sheetName))
  if (!pageSelection.ok) throw new Error(pageSelection.message)
  if (isVoucherPrintSheet(sheetName)) {
    assertVoucherPrintBounds(voucherStack.value, printablePageCountForSheet(sheetName), pageSelection.pages)
  }
  const removePageSelectionStyle = installPrintPageSelectionStyle(pageSelection.pages, sheetName)
  const removeVoucherPrintStyle = isVoucherPrintSheet(sheetName)
    ? installVoucherPrintPageStyle()
    : undefined
  try {
    await window.salaryApi.printCurrentView(currentPrintRequest(printerName, sheetName))
  } finally {
    removePageSelectionStyle?.()
    removeVoucherPrintStyle?.()
  }
}

async function printCurrentReport(): Promise<void> {
  if (printing.value || salaryPdfExporting.value) return
  if (isSalaryWebPreviewActive.value) {
    await printSalaryWorkbookHtml(salaryWorkbookSheetCandidates(activeReportSheet.value))
    return
  }
  if (isOrdinaryHtmlPreviewActive.value) {
    await printOrdinaryReport(activeReportSheet.value)
    return
  }
  if (!activeSheet.value) return
  const printerName = currentPrinterName.value
  if (!printerName) {
    ElMessage.warning(isVoucherPrintSheet(activeSheet.value.name) ? '请先选择报销凭证打印机' : '请先选择报表打印机')
    return
  }
  printing.value = true
  const sheetName = activeSheet.value.name
  const contextKey = printContextKey()
  try {
    if (isVoucherPrintSheet(sheetName)) await prepareVoucherPrint(contextKey)
    assertPrintContext(contextKey)
    if (activeSheet.value?.name !== sheetName) throw new Error('当前报表已切换，请重新打印')
    await printCurrentViewForSheet(printerName, sheetName)
    ElMessage.success('已发送到打印机')
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '打印失败')
  } finally {
    printing.value = false
  }
}

function reportSheetForDisplay(sheet: MonthlyPayrollReportSheet): MonthlyPayrollReportSheet {
  // 历史快照的这个旧名指退休房补；一体化的“退休工资”动态页不经过此函数。
  if (isRetiredHousingSheetName(sheet.name)) return { ...sheet, name: '退休房补' }
  if (!isPayrollSummarySheetName(sheet.name)) return sheet
  return {
    ...sheet,
    name: PAYROLL_SUMMARY_SHEET_NAME,
    rows: sheet.rows.map((row, rowIndex) =>
      rowIndex === 0
        ? row.map((cell, cellIndex) => cellIndex === 0 ? payrollSummaryDisplayTitle(cell) : cell)
        : row
    )
  }
}

const visibleSheets = computed(() =>
  composePayrollReportSheets(report.value?.sheets ?? [], schoolHireBundle.value)
    .filter((sheet) => !HIDDEN_TAB_SHEETS.has(sheet.name))
    .map(reportSheetForDisplay)
)

const visibleReportTabNames = computed(() => {
  return insertSalaryWebTabsBeforeRetiredHousing(
    visibleSheets.value.map((sheet) => sheet.name),
    hasSalaryPrintSource.value && Boolean(report.value),
    salaryPrintMode.value
  )
})

async function archiveHistoryRun(row: MonthlyPayrollRun | null): Promise<void> {
  if (!row) {
    ElMessage.warning('请先生成或选择一条历史报表')
    return
  }
  archivingId.value = row.id
  try {
    const archivedRun = await archiveRunInteractive(row)
    if (archivedRun) {
      await refreshHistory()
      await loadHistoryReport(archivedRun, false)
    }
  } finally {
    archivingId.value = null
  }
}

async function cancelHistoryMonthClose(row: MonthlyPayrollRun): Promise<void> {
  try {
    await ElMessageBox.confirm(
      row.canCancelIncompleteMonthClose
        ? `撤销 ${row.year}年${row.month}月 未完成的月结：保留当前工资数据，撤回这次产生的历史快照。之后请核对并重新生成报表。`
        : `反月结 ${row.year}年${row.month}月 后该月解锁，源文件放回监控文件夹，三张工资表恢复到该月。月结后改过数据的会被拒绝。`,
      '反月结',
      {
        type: 'warning',
        confirmButtonText: '确认反月结',
        cancelButtonText: '保留月结',
        confirmButtonClass: 'el-button--danger'
      }
    )
  } catch {
    return
  }

  cancelingMonthCloseId.value = row.id
  try {
    const updated = await window.salaryApi.cancelMonthlyPayrollMonthClose(row.id)
    ElMessage.success(row.canCancelIncompleteMonthClose ? '已撤销未完成月结，请核对并重新生成报表' : '已反月结')
    await refreshHistory()
    await loadHistoryReport(updated, false)
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '反月结失败')
  } finally {
    cancelingMonthCloseId.value = null
  }
}

function canArchiveHistoryRun(row: MonthlyPayrollRun | null): boolean {
  return Boolean(row && canArchiveRun(row))
}

// 状态提示条。只描述归属可确定的两个对象：选中的月份、选中的那条记录。
// 明确不描述：上次操作结果（切月不清空 result/generateResult）、当前材料是否齐全
// （refreshSourceVersions 失败保留旧列表且无防竞态）、报表加载进度。
// 详见 docs/已实施-操作指引.md §2。
const guidance = computed(() => {
  const row = selectedHistoryRun.value
  return buildMonthlyPayrollGuidance({
    run: row
      ? {
          id: row.id,
          createdAt: row.createdAt,
          archivedAt: row.archivedAt,
          isOutdated: row.isOutdated,
          outdatedReason: row.outdatedReason,
          // 资格判断复用现有入口条件，不在提示层重新实现。
          canArchive: canArchiveHistoryRun(row)
        }
      : null
  })
})

async function onMonthChange(): Promise<void> {
  if (!selectedMonth.value) {
    selectedMonth.value = currentPeriodKey.value
    report.value = null
    activeReportSheet.value = ''
    selectedReportRunId.value = null
    return
  }
  const row = selectedHistoryRun.value
  if (row) {
    await loadHistoryReport(row, false)
  } else {
    report.value = null
    activeReportSheet.value = ''
    selectedReportRunId.value = null
  }
}

const availablePrintAllSheets = computed(() =>
  PRINT_ALL_SHEETS.filter((name) => visibleSheets.value.some((sheet) => sheet.name === name))
)

const canPrintAll = computed(() => {
  const shouldPrintSalaryWorkbook = hasSalaryPrintSource.value
  if (availablePrintAllSheets.value.length === 0 && !shouldPrintSalaryWorkbook) return false
  const needsReport =
    shouldPrintSalaryWorkbook || availablePrintAllSheets.value.some((name) => !isVoucherPrintSheet(name))
  const needsVoucher = availablePrintAllSheets.value.some((name) => isVoucherPrintSheet(name))
  if (needsReport && !printSettings.value.reportPrinterName) return false
  if (needsVoucher && !printSettings.value.voucherPrinterName) return false
  return true
})

async function printAllReports(): Promise<void> {
  if (printing.value || salaryPdfExporting.value) return
  const targets = [...availablePrintAllSheets.value]
  const htmlPaths = resolveSalaryPrintPaths()
  if (targets.length === 0 && !htmlPaths) {
    ElMessage.warning('没有可打印的报表')
    return
  }
  const needsReport =
    Boolean(htmlPaths) || targets.some((name) => !isVoucherPrintSheet(name))
  const voucherSheet = targets.find(isVoucherPrintSheet)
  if (needsReport && !printSettings.value.reportPrinterName) {
    ElMessage.warning('请先选择报表打印机')
    return
  }
  if (voucherSheet && !printSettings.value.voucherPrinterName) {
    ElMessage.warning('请先选择报销凭证打印机')
    return
  }
  printing.value = true
  if (voucherSheet) {
    // 全部打印不沿用当前视图的页码。切页会重置页码，先同步再记录打印上下文。
    printPageRangeText.value = ''
    activeReportSheet.value = voucherSheet
  }
  const contextKey = printContextKey()
  const reportPrinterName = printSettings.value.reportPrinterName
  const voucherPrinterName = printSettings.value.voucherPrinterName
  const paper = normalizeSalaryPrintPaper(printSettings.value.salaryPaper)
  const printProfiles = allReportPrintProfiles.value
  try {
    // 首个任务发送前预检整批凭证，避免前面的工资表已出纸才发现越界。
    if (voucherSheet) {
      await nextTick()
      await prepareVoucherPrint(contextKey)
      assertVoucherPrintBounds(voucherStack.value, printablePageCountForSheet(voucherSheet))
    }
    let count = 0
    // 普通报表与工资表使用同一 HTML 排版服务；凭证按固定物理纸型套打。
    // 注意用 resolveSalaryPrintPaths（带归档回退），历史报表下 salarySourcePath 为空时也能取到工资表。
    if (htmlPaths) {
      await window.salaryApi.printSalaryWorkbookHtml({
        ...htmlPaths,
        extraSheets: [],
        paper, printProfiles, printerName: reportPrinterName
      })
      count += 1
    }
    for (const name of targets) {
      assertPrintContext(contextKey)
      if (isVoucherPrintSheet(name)) {
        if (activeReportSheet.value !== name) throw new Error('当前报表已切换，请重新打印')
        await printCurrentViewForSheet(voucherPrinterName, name)
      } else {
        await sendOrdinaryReportToPrinter(name)
      }
      count += 1
    }
    ElMessage.success(`已发送 ${count} 项到打印机`)
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '打印失败')
  } finally {
    printing.value = false
  }
}

// 工资表 HTML 打印 / 导出 PDF 的源文件解析（与 printAllReports 同口径）。
function resolveSalaryPrintPaths():
  | {
      salaryWorkbookPath: string
      integratedPeriod?: { year: number; month: number }
      salaryWorkbookFallbackPaths: string[]
      taxWorkbookPath?: string
      taxWorkbookFallbackPaths: string[]
      extraSheets: SalaryPrintExtraSheet[]
    }
  | null {
  if (salaryPrintMode.value === 'integrated') {
    return {
      salaryWorkbookPath: '', salaryWorkbookFallbackPaths: [], taxWorkbookFallbackPaths: [],
      integratedPeriod: selectedHistoryRun.value
        ? { year: selectedHistoryRun.value.year, month: selectedHistoryRun.value.month }
        : { ...selectedPeriod.value },
      extraSheets: salaryCompanionSheets()
    }
  }
  const viewingHistory = !isSelectedMonthCurrent.value && Boolean(selectedHistoryRun.value)
  const archivedSalaryPaths = getArchivedSalaryWorkbookPaths(selectedHistoryRun.value)
  const archivedTaxPaths = getArchivedTaxWorkbookPaths(selectedHistoryRun.value)
  const salaryWorkbookPath = viewingHistory
    ? selectedHistoryRun.value?.sourceSalaryPath || salarySourcePath.value || archivedSalaryPaths[0] || ''
    : selectedHistoryRun.value?.archivedAt
      ? archivedSalaryPaths[0] || selectedHistoryRun.value.sourceSalaryPath || ''
      : salarySourcePath.value || selectedHistoryRun.value?.sourceSalaryPath || ''
  if (!salaryWorkbookPath) return null
  return {
    salaryWorkbookPath,
    salaryWorkbookFallbackPaths: [
      ...archivedSalaryPaths,
      ...(selectedHistoryRun.value?.sourceSalaryPath ? [selectedHistoryRun.value.sourceSalaryPath] : [])
    ].filter((item) => item && item !== salaryWorkbookPath),
    taxWorkbookPath: viewingHistory
      ? selectedHistoryRun.value?.sourceTaxPath || effectiveSourcePath('tax', detected.value?.taxWorkbookPath) || archivedTaxPaths[0] || undefined
      : selectedHistoryRun.value?.archivedAt
        ? archivedTaxPaths[0] || selectedHistoryRun.value.sourceTaxPath || undefined
        : effectiveSourcePath('tax', detected.value?.taxWorkbookPath) || selectedHistoryRun.value?.sourceTaxPath || undefined,
    taxWorkbookFallbackPaths: [
      ...archivedTaxPaths,
      ...(selectedHistoryRun.value?.sourceTaxPath ? [selectedHistoryRun.value.sourceTaxPath] : [])
    ],
    // 业务顺序：公办在职 → 遗补 → 退休房补，三张表同一份输出、同一种纸张。
    extraSheets: salaryCompanionSheets()
  }
}

/**
 * 跟在工资表之后一并打印/导出的报表页，按业务顺序：
 * 公办在职 → 遗补（来自工资表工作簿）→ 退休房补 → 五险一金 → 工资发放汇总。
 * 全部按所选纸张排版。报销凭证是 230×132 套打、按预印表单绝对定位，不在此列。
 */
function salaryCompanionSheets(names: readonly string[] = HTML_PRINT_COMPANION_SHEETS): SalaryPrintExtraSheet[] {
  const sheets = report.value?.sheets ?? []
  const result: SalaryPrintExtraSheet[] = []
  for (const name of names) {
    if (name === '校聘工资表') {
      if (schoolHirePrintSheet.value) result.push(cloneSalaryPrintExtraSheet(schoolHirePrintSheet.value))
      continue
    }
    const rawSheet = name === PAYROLL_SUMMARY_SHEET_NAME
      ? sheets.find((item) => isPayrollSummarySheetName(item.name))
      : name === '退休房补'
        ? sheets.find((item) => isRetiredHousingSheetName(item.name))
        : sheets.find((item) => item.name === name)
    const sheet = rawSheet ? reportSheetForDisplay(rawSheet) : undefined
    if (!sheet || sheet.rows.length === 0) continue
    // 网页中的「自动生成」本来就是左右两页；导出 PDF 必须复用同一拆页结果，
    // 不能把 12 列原表压缩成一张紧凑表。
    const pages = name === '自动生成' ? splitAutomaticReportSheet(sheet) : [sheet]
    for (const page of pages) {
      result.push(cloneSalaryPrintExtraSheet({
        name: name === '退休房补' ? '退休房补' : page.name,
        rows: page.rows,
        merges: page.merges,
        columnWidths: page.columnWidths
      }))
    }
  }
  return result
}

const isSalaryWebPreviewActive = computed(() => isSalaryWebSheetName(activeReportSheet.value))
const isOrdinaryHtmlPreviewActive = computed(() => !isSalaryWebPreviewActive.value && isReportPrintSheet(activeReportSheet.value))
const isHtmlReportPreviewActive = computed(() => isSalaryWebPreviewActive.value || isOrdinaryHtmlPreviewActive.value)

function ordinaryReportRequest(sheetName: string) {
  const extraSheets = salaryCompanionSheets([sheetName])
  if (!extraSheets.length) throw new Error('当前报表没有可打印的内容')
  return {
    salaryWorkbookPath: '', extraSheetsOnly: true, extraSheets,
    paper: normalizeSalaryPrintPaper(printSettings.value.salaryPaper),
    printProfiles: allReportPrintProfiles.value
  }
}

async function sendOrdinaryReportToPrinter(sheetName: string): Promise<void> {
  const request = ordinaryReportRequest(sheetName)
  const printerName = printSettings.value.reportPrinterName
  const pageRangeText = printPageRangeText.value
  let pageRanges: Array<{ from: number; to: number }> | undefined
  if (pageRangeText.trim()) {
    const summary = await window.salaryApi.getSalaryWorkbookPrintPageSummary(request)
    const selection = parsePrintPageSelection(pageRangeText, summary.totalPages)
    if (!selection.ok) throw new Error(selection.message)
    pageRanges = salaryPrintPageNumbersToRanges(selection.pages)
  }
  await window.salaryApi.printSalaryWorkbookHtml({ ...request,
    printerName, pageRanges })
}

async function printOrdinaryReport(sheetName: string): Promise<void> {
  if (printing.value || salaryPdfExporting.value) return
  if (!printSettings.value.reportPrinterName) {
    ElMessage.warning('请先选择报表打印机')
    return
  }
  printing.value = true
  try {
    await sendOrdinaryReportToPrinter(sheetName)
    ElMessage.success('报表已发送到打印机')
  } catch (error) {
    ElMessage.error(cleanRemoteErrorMessage(error, '报表打印失败'))
  } finally {
    printing.value = false
  }
}

async function loadSalaryWorkbookHtml(): Promise<void> {
  const requestId = ++salaryPreviewRequestId
  const paths = resolveSalaryPrintPaths()
  if (!isOrdinaryHtmlPreviewActive.value && !paths) {
    salaryPreviewHtml.value = ''
    salaryPreviewError.value = '没有可预览的工资表源文件'
    return
  }
  salaryPreviewLoading.value = true
  salaryPreviewError.value = ''
  salaryPreviewHtml.value = ''
  try {
    if (!isOrdinaryHtmlPreviewActive.value && !paths) throw new Error('没有可预览的工资表源文件')
    const request = isOrdinaryHtmlPreviewActive.value
      ? ordinaryReportRequest(activeReportSheet.value)
      : {
          salaryWorkbookPath: paths?.salaryWorkbookPath ?? '', ...paths, extraSheets: [],
          paper: normalizeSalaryPrintPaper(printSettings.value.salaryPaper),
          printProfiles: allReportPrintProfiles.value,
          onlySheetCandidates: salaryWorkbookSheetCandidates(activeReportSheet.value)
        }
    const html = await window.salaryApi.getSalaryWorkbookHtml(request)
    if (!shouldApplySalaryPreviewResponse(requestId, salaryPreviewRequestId)) return
    salaryPreviewHtml.value = html
  } catch (error) {
    if (!shouldApplySalaryPreviewResponse(requestId, salaryPreviewRequestId)) return
    salaryPreviewHtml.value = ''
    salaryPreviewError.value = cleanRemoteErrorMessage(error, '打印预览加载失败')
  } finally {
    if (shouldApplySalaryPreviewResponse(requestId, salaryPreviewRequestId)) salaryPreviewLoading.value = false
  }
}

watch(
  () => [
    activeReportSheet.value, salarySourcePath.value,
    selectedHistoryRun.value?.sourceSalaryPath, selectedHistoryRun.value?.sourceTaxPath,
    selectedPeriod.value.year, selectedPeriod.value.month, salaryPrintMode.value,
    printSettings.value.salaryPaper, JSON.stringify(allReportPrintProfiles.value), report.value
  ] as const,
  () => {
    if (salaryPreviewTimer) clearTimeout(salaryPreviewTimer)
    salaryPreviewRequestId += 1
    if (isHtmlReportPreviewActive.value) {
      salaryPreviewLoading.value = true
      salaryPreviewTimer = setTimeout(() => { void loadSalaryWorkbookHtml() }, 120)
    } else {
      salaryPreviewLoading.value = false
    }
  }
)

// 工资表 HTML 打印（不依赖驱动自定义纸；纸张 A4 / 210×130 见打印设置）。
async function printSalaryWorkbookHtml(onlySheetCandidates?: string[]): Promise<void> {
  if (printing.value || salaryPdfExporting.value) return
  const paths = resolveSalaryPrintPaths()
  if (!paths) {
    ElMessage.warning('没有可打印的工资表源文件')
    return
  }
  if (!printSettings.value.reportPrinterName) {
    ElMessage.warning('请先选择报表打印机')
    return
  }
  printing.value = true
  try {
    const paper = normalizeSalaryPrintPaper(printSettings.value.salaryPaper)
    const printProfiles = allReportPrintProfiles.value
    const printerName = printSettings.value.reportPrinterName
    const pageRangeText = printPageRangeText.value
    let pageRanges: Array<{ from: number; to: number }> | undefined
    if (onlySheetCandidates && pageRangeText.trim()) {
      const summary = await window.salaryApi.getSalaryWorkbookPrintPageSummary({
        integratedPeriod: paths.integratedPeriod,
        salaryWorkbookPath: paths.salaryWorkbookPath,
        salaryWorkbookFallbackPaths: paths.salaryWorkbookFallbackPaths,
        taxWorkbookPath: paths.taxWorkbookPath,
        taxWorkbookFallbackPaths: paths.taxWorkbookFallbackPaths,
        paper,
        printProfiles,
        extraSheets: [],
        onlySheetCandidates
      })
      const selection = parsePrintPageSelection(pageRangeText, summary.totalPages)
      if (!selection.ok) throw new Error(selection.message)
      pageRanges = salaryPrintPageNumbersToRanges(selection.pages)
    }
    await window.salaryApi.printSalaryWorkbookHtml({
      ...paths,
      paper,
      printProfiles,
      extraSheets: onlySheetCandidates ? [] : paths.extraSheets,
      onlySheetCandidates,
      printerName,
      pageRanges
    })
    ElMessage.success('工资表已发送到打印机')
  } catch (error) {
    ElMessage.error(cleanRemoteErrorMessage(error, '工资表打印失败'))
  } finally {
    printing.value = false
  }
}

// 本地数据模式：三张工资表按页面/打印同口径导出 Excel（落「数据输出」）。
async function exportSalaryExcel(): Promise<void> {
  if (salaryExcelExporting.value || printing.value || salaryPdfExporting.value) return
  if (activeReportSheet.value === '校聘工资表' && selectedSchoolHireReport.value) {
    salaryExcelExporting.value = true
    try {
      const item = selectedSchoolHireReport.value
      const result = await window.salaryApi.exportTemporaryPayrollReportExcel({ period: item.period, version: item.version, reportPeriod: item.reportPeriod, document: 'salary-sheet', requireCurrent: false, includeEmployer: false })
      ElMessage.success(`已导出：${result.filePath}`)
      await window.salaryApi.openLocalPath(result.filePath)
    } catch (error) { ElMessage.error(cleanRemoteErrorMessage(error, '校聘工资导出失败')) }
    finally { salaryExcelExporting.value = false }
    return
  }
  if (activeReportSheet.value === '报销凭证' || activeReportSheet.value === '凭证') {
    salaryExcelExporting.value = true
    try {
      if (report.value && selectedReportRunId.value === null) throw new Error('报账记录仍在读取，请刷新历史后再导出，避免遗漏在职凭证')
      const result = await window.salaryApi.exportCombinedPayrollReport({ regularRunId: selectedReportRunId.value ?? undefined, schoolHireOutputId: schoolHireBundle.value?.outputId, document: activeReportSheet.value })
      ElMessage.success(`已导出：${result.filePath}`)
      await window.salaryApi.openLocalPath(result.filePath)
    } catch (error) { ElMessage.error(cleanRemoteErrorMessage(error, '导出合并凭证失败')) }
    finally { salaryExcelExporting.value = false }
    return
  }
  const paths = resolveSalaryPrintPaths()
  const period = paths?.integratedPeriod
  if (!period) {
    ElMessage.warning('没有可导出的工资表')
    return
  }
  salaryExcelExporting.value = true
  try {
    const result = await window.salaryApi.exportSalaryExcel(period)
    ElMessage.success(`工资表 Excel 已导出（${result.sheetNames.join('、')}）：${result.filePath}`)
    await window.salaryApi.openLocalPath(result.filePath.replace(/[\\/][^\\/]*$/, ''))
  } catch (error) {
    ElMessage.error(cleanRemoteErrorMessage(error, '工资表导出 Excel 失败'))
  } finally {
    salaryExcelExporting.value = false
  }
}

// 工资表模式：页面上的工资表就来自这份 Excel，直接打开它。
async function openSourceSalaryWorkbook(): Promise<void> {
  const paths = resolveSalaryPrintPaths()
  const filePath = paths?.salaryWorkbookPath
  if (!filePath) {
    ElMessage.warning('没有找到本月的工资表源文件')
    return
  }
  const error = await window.salaryApi.openLocalPath(filePath)
  if (error) ElMessage.error(`打开工资表失败：${error}`)
}

// 工资表导出 PDF（落「数据输出」）。
async function exportSalaryWorkbookPdf(): Promise<void> {
  if (printing.value || salaryPdfExporting.value) return
  const schoolHire = activeReportSheet.value === '校聘工资表'
  const paths = schoolHire ? ordinaryReportRequest('校聘工资表') : resolveSalaryPrintPaths()
  if (!paths) {
    ElMessage.warning('没有可导出的工资表源文件')
    return
  }
  salaryPdfExporting.value = true
  try {
    const result = await window.salaryApi.exportSalaryWorkbookPdf({
      ...paths,
      paper: normalizeSalaryPrintPaper(printSettings.value.salaryPaper),
      printProfiles: allReportPrintProfiles.value,
      extraSheets: salaryCompanionSheets(schoolHire ? ['校聘工资表'] : PDF_EXPORT_REPORT_SHEETS),
      extraSheetsBeforeWorkbook: true
    })
    ElMessage.success(`工资表 PDF 已导出：${result.pdfPath}`)
  } catch (error) {
    ElMessage.error(cleanRemoteErrorMessage(error, '工资表导出 PDF 失败'))
  } finally {
    salaryPdfExporting.value = false
  }
}

type VoucherPrintPageSummaryItem = {
  label: string
  pages: number
  note?: string
}

function printContextKey(): string {
  return JSON.stringify({
    report: report.value, paths: resolveSalaryPrintPaths(),
    paper: printSettings.value.salaryPaper, profiles: allReportPrintProfiles.value,
    voucher: voucherPrintProfile.value,
    reportPrinter: printSettings.value.reportPrinterName,
    voucherPrinter: printSettings.value.voucherPrinterName,
    pageRange: printPageRangeText.value
  })
}

function assertPrintContext(expected: string): void {
  if (printContextKey() !== expected) throw new Error('打印期间月份、报表或排版已变化，请核对后重新打印')
}

async function refreshVoucherPrintTotalPages(): Promise<boolean> {
  const requestId = ++voucherPageSummaryRequestId
  const paper = normalizeSalaryPrintPaper(printSettings.value.salaryPaper)
  const profileKey = JSON.stringify(allReportPrintProfiles.value)
  const contextKey = printContextKey()
  voucherPrintTotalPages.value = null
  voucherPrintTotalPagesLoading.value = true
  try {
    const summary = await buildVoucherPrintPageSummary(paper)
    if (!shouldApplyVoucherPageSummary(
      requestId,
      voucherPageSummaryRequestId,
      paper,
      normalizeSalaryPrintPaper(printSettings.value.salaryPaper)
    ) || profileKey !== JSON.stringify(allReportPrintProfiles.value) || contextKey !== printContextKey()) return false
    voucherPrintTotalPages.value = summary.totalPages
    await nextTick()
    return requestId === voucherPageSummaryRequestId && contextKey === printContextKey() && voucherPrintTotalPages.value !== null
  } finally {
    if (requestId === voucherPageSummaryRequestId) {
      voucherPrintTotalPagesLoading.value = false
    }
  }
}

async function buildVoucherPrintPageSummary(paper: SalaryPrintPaper): Promise<{
  items: VoucherPrintPageSummaryItem[]
  totalPages: number
}> {
  const items: VoucherPrintPageSummaryItem[] = []
  const salarySummary = await getSalaryPrintPageSummary(paper)
  if (salaryPrintMode.value === 'integrated') {
    const localItems = (salarySummary?.items ?? []).map((item) => ({ label: item.label, pages: item.pages }))
    return { items: localItems, totalPages: localItems.reduce((sum, item) => sum + item.pages, 0) }
  }
  const salaryPages = salarySummary?.items.find((item) => item.label === '工资表')?.pages ?? 0
  const survivorPages = salarySummary?.items
    .filter((item) => item.label === '遗补')
    .reduce((sum, item) => sum + item.pages, 0) ?? 0
  const renderedRetiredHousingPages = salarySummary?.items
    .filter((item) => isRetiredHousingSheetName(item.label))
    .reduce((sum, item) => sum + item.pages, 0) ?? 0
  items.push({ label: '工资表', pages: salaryPages })
  items.push({ label: '遗补', pages: survivorPages })
  items.push({ label: '退休教师房补', pages: renderedRetiredHousingPages })
  return {
    items,
    totalPages: items.reduce((sum, item) => sum + item.pages, 0)
  }
}

async function getSalaryPrintPageSummary(paper: SalaryPrintPaper): Promise<MonthlyPayrollSalaryPrintPageSummary | null> {
  const paths = resolveSalaryPrintPaths()
  const snapshotCounts =
    (typeof report !== 'undefined' ? report.value?.voucherPageCounts : undefined) ??
    selectedHistoryRun.value?.reportSnapshot?.voucherPageCounts
  const snapshotFallback = snapshotCounts && snapshotCounts.salaryAttachmentPages > 0
    ? {
        items: [
          { label: '工资表', sheetName: '公办在职', pages: snapshotCounts.salaryWorkbookPages },
          { label: '遗补', sheetName: '遗补', pages: snapshotCounts.survivorWorkbookPages },
          { label: '退休教师房补', sheetName: '退休房补', pages: snapshotCounts.retiredHousingPages }
        ],
        totalPages: snapshotCounts.salaryAttachmentPages
      }
    : null
  if (!paths) {
    if (snapshotFallback) return snapshotFallback
    if (typeof report !== 'undefined' && !report.value && typeof schoolHireBundle !== 'undefined' && Boolean(schoolHireBundle.value)) {
      return { items: [], totalPages: 0 }
    }
    throw new Error('没有可统计附件页数的工资表源文件')
  }
  try {
    return await window.salaryApi.getSalaryWorkbookPrintPageSummary({
      ...paths,
      paper,
      printProfiles: monthlyReportPrintProfiles(printSettings.value, paper),
      extraSheets: salaryCompanionSheets(['退休房补'])
    })
  } catch (error) {
    if (snapshotFallback && error instanceof Error && /不存在|ENOENT|没有找到|源文件/.test(error.message)) {
      return snapshotFallback
    }
    throw error
  }
}

function getArchivedSalaryWorkbookPaths(run: MonthlyPayrollRun | null): string[] {
  return findMonthlyPayrollArchivedSourcePaths(
    run?.archiveManifest ?? [],
    run?.sourceSalaryPath,
    ['写入个税工资表', '工资表']
  )
}

function getArchivedTaxWorkbookPaths(run: MonthlyPayrollRun | null): string[] {
  return findMonthlyPayrollArchivedSourcePaths(
    run?.archiveManifest ?? [],
    run?.sourceTaxPath,
    ['个税']
  )
}

const printButtonText = computed(() =>
  activeSheet.value?.name === '报销凭证' ? '打印报销凭证' : '打印当前视图'
)

const currentPrinterLabel = computed(() =>
  isVoucherPrintSheet(activeSheet.value?.name) ? '票据打印机' : '报表打印机'
)

// 套打保留物理纸张与字段坐标；本机实际字体、字号和偏移来自所选打印机的配置。
const voucherPageStyle = computed(() => ({
  '--voucher-offset-x': `${voucherPrintProfile.value.offsetXmm}mm`,
  '--voucher-offset-y': `${voucherPrintProfile.value.offsetYmm}mm`,
  '--voucher-print-font': reportFontCss(voucherPrintProfile.value.fontFamily, "'DengXian', 'Microsoft YaHei', SimHei, sans-serif"),
  '--voucher-font-scale': String(voucherPrintProfile.value.fontScale)
}))

const reportPageStyle = computed(() => ({
  '--report-offset-x': `${reportPrintProfile.value.offsetXmm}mm`
}))

const activeSheet = computed<MonthlyPayrollReportSheet | undefined>(() =>
  activeReportSheet.value === '校聘工资表' && schoolHirePrintSheet.value
    ? { name: '校聘工资表', columns: [], rows: schoolHirePrintSheet.value.rows }
    : visibleSheets.value.find((sheet) => sheet.name === activeReportSheet.value)
)

watch(
  () => [
    activeSheet.value?.name,
    detected.value?.salaryWorkbookPath,
    selectedHistoryRun.value?.sourceSalaryPath,
    printSettings.value.reportPrinterName,
    printSettings.value.salaryPaper,
    JSON.stringify(allReportPrintProfiles.value)
  ] as const,
  () => {
    // 显式打印流程负责等待最新页数；切换凭证时不要再并行清空计数。
    if (printing.value) return
    if (activeSheet.value?.name === '凭证' || isVoucherPrintSheet(activeSheet.value?.name)) {
      voucherPrintTotalPages.value = null
      void refreshVoucherPrintTotalPages().catch((error) => {
        if (activeSheet.value?.name !== '凭证') {
          ElMessage.warning(cleanRemoteErrorMessage(error, '当前排版的附件页数计算失败，请调整后重试'))
        }
      })
    } else {
      voucherPageSummaryRequestId += 1
      voucherPrintTotalPagesLoading.value = false
      voucherPrintTotalPages.value = null
    }
  }
)

const activePages = computed<MonthlyPayrollReportSheet[]>(() => {
  const sheet = activeSheet.value
  if (!sheet) return []
  return reportPrintPagesForSheet(sheet)
})

function reportPrintPagesForSheet(sheet: MonthlyPayrollReportSheet): MonthlyPayrollReportSheet[] {
  if (sheet.name === '自动生成') return splitAutomaticReportSheet(sheet)
  if (isRetiredHousingSheetName(sheet.name)) return splitRetiredHousingSheet(sheet)
  return [sheet]
}

function printablePageCountForSheet(sheetName = activeSheet.value?.name): number {
  const sheet = visibleSheets.value.find((item) => item.name === sheetName)
  if (!sheet) return 0
  if (isVoucherPrintSheet(sheet.name)) return sheet.rows.length
  if (isReportPrintSheet(sheet.name)) return reportPrintPagesForSheet(sheet).length
  return 0
}

function splitRetiredHousingSheet(
  sheet: MonthlyPayrollReportSheet,
  paper = normalizeSalaryPrintPaper(printSettings.value.salaryPaper)
): MonthlyPayrollReportSheet[] {
  if (sheet.rows.length <= 3) return [sheet]
  const titleRow = sheet.rows[0]
  const headerRow = sheet.rows[1]
  const totalRow = sheet.rows[sheet.rows.length - 1]
  const dataRows = sheet.rows.slice(2, -1)
  const perPage = RETIRED_HOUSING_ROWS_PER_PAGE[paper]
  if (dataRows.length <= perPage) return [sheet]
  const pages: MonthlyPayrollReportSheet[] = []
  for (let start = 0; start < dataRows.length; start += perPage) {
    const chunk = dataRows.slice(start, start + perPage)
    const isLast = start + perPage >= dataRows.length
    pages.push({
      ...sheet,
      rows: [titleRow, headerRow, ...chunk, ...(isLast ? [totalRow] : [])],
      merges: sheet.merges
    })
  }
  return pages
}

const activePageMergeMaps = computed<Map<string, MergeEntry>[]>(() =>
  activePages.value.map((page) => buildMergeMap(page.merges))
)

function voucherPrintTotalPagesForRow(row: unknown[]): number | null {
  if (String(row[0]).includes('校聘')) return Number(row[VOUCHER_ATTACHMENT_PAGES_INDEX]) || 2
  const savedPages = Number(row[VOUCHER_ATTACHMENT_PAGES_INDEX] ?? 0)
  if (!isSalaryVoucher(row)) {
    return Number.isFinite(savedPages) && savedPages > 0
      ? savedPages
      : INSURANCE_VOUCHER_ATTACHMENT_PAGES
  }
  // 工资附件只显示当前排版的实际页数；未算完或失败时不显示历史快照旧值。
  return voucherPrintTotalPages.value
}

function voucherUsagePrintText(row: unknown[]): string {
  const lines = voucherUsageLines(row)
  if (!isSalaryVoucher(row)) return lines.join('\n')
  return lines
    .map((line) => line.replace(/(-?\d[\d,]*(?:\.\d+)?)$/, ' $1'))
    .join('\n')
}

function estimateVoucherUsageLineWidthEm(line: string): number {
  let em = 0
  for (const ch of line) {
    em += ch.charCodeAt(0) > 127 ? 1 : 0.56
  }
  return em
}

/**
 * 保持套打绝对定位不变，仅在用途明细行数较多（如 12 行工资 / 14 行保险 / 补缴加行 / 长金额）
 * 且叠加推荐偏移时，自适应收缩用途栏字号与行距，避免右下角金额或末两行越出 230×132mm 纸面被裁切。
 */
function computeVoucherUsageLayout(row: unknown[]): { fontSizePt: number; lineHeight: number; widthMm: number; overflow: boolean } {
  const text = voucherUsagePrintText(row)
  const lines = text ? text.split('\n') : []
  const offsetX = Math.max(0, Number(voucherPrintProfile.value.offsetXmm) || 0)
  const offsetY = Math.max(0, Number(voucherPrintProfile.value.offsetYmm) || 0)
  const fontScale = Number(voucherPrintProfile.value.fontScale) || 1
  const baseFontPt = 10.5 * fontScale
  const availWidthMm = Math.max(12, 229 - 180.34 - offsetX)
  const availHeightMm = Math.max(12, 130.5 - 70.35 - offsetY)
  if (!lines.length) {
    return { fontSizePt: baseFontPt, lineHeight: 1.08, widthMm: availWidthMm, overflow: false }
  }
  const ptToMm = 25.4 / 72
  const maxEm = Math.max(...lines.map(estimateVoucherUsageLineWidthEm), 1)
  const fitHeightPt = availHeightMm / (lines.length * 1.04 * ptToMm)
  const fitWidthPt = availWidthMm / (maxEm * ptToMm)
  const idealPt = Math.min(baseFontPt, fitHeightPt, fitWidthPt)
  const minReadablePt = 6.2
  const fontSizePt = Math.max(minReadablePt, Math.floor(idealPt * 10) / 10)
  const lineHeight = fontSizePt < baseFontPt ? 1.03 : 1.08
  const actualHeightMm = lines.length * fontSizePt * ptToMm * lineHeight
  const actualWidthMm = maxEm * fontSizePt * ptToMm
  const overflow = actualHeightMm > availHeightMm + 0.5 || actualWidthMm > availWidthMm + 0.5
  return { fontSizePt, lineHeight, widthMm: availWidthMm, overflow }
}

function voucherTotalPagesStyle(row: unknown[]): Record<string, string> {
  const totalPages = voucherPrintTotalPagesForRow(row)
  if (totalPages === null) return {}
  const digits = String(totalPages).length
  const offsetX = Math.max(0, Number(voucherPrintProfile.value.offsetXmm) || 0)
  const fontScale = Number(voucherPrintProfile.value.fontScale) || 1
  const baseFontPt = 10.5 * fontScale
  const availWidthMm = Math.max(4, 229.5 - 215.34 - offsetX)
  const ptToMm = 25.4 / 72
  const fitPt = availWidthMm / (Math.max(1, digits) * 0.56 * ptToMm)
  const fontSizePt = Math.max(6.5, Math.min(baseFontPt, Math.floor(fitPt * 10) / 10))
  return {
    fontSize: `${fontSizePt}pt`,
    width: 'auto'
  }
}

function voucherUsagePrintStyle(row: unknown[]): Record<string, string> {
  const layout = computeVoucherUsageLayout(row)
  return {
    fontSize: `${layout.fontSizePt}pt`,
    lineHeight: String(layout.lineHeight),
    width: `${layout.widthMm.toFixed(2)}mm`,
    height: 'auto'
  }
}

const voucherPrintOverflowWarning = computed(() => {
  if (activeSheet.value?.name !== '报销凭证') return ''
  const overflowed = activeSheet.value.rows.some((row) => computeVoucherUsageLayout(row).overflow)
  return overflowed
    ? '当前报销凭证偏移或字号过大，用途明细可能超出 230×132mm 纸面边缘，请适当减小 X/Y 偏移或字号后再打印'
    : ''
})

function formatVoucherCell(row: unknown[], value: unknown, colIndex: number): string {
  if (value === '' || value === null || value === undefined) return ''
  if (colIndex === 8 && voucherPrintTotalPages.value !== null) {
    const voucherNo = String(row[2] ?? '')
    if (voucherNo === '3') return String(INSURANCE_VOUCHER_ATTACHMENT_PAGES)
    if (voucherNo === '1') return String(voucherPrintTotalPages.value)
  }
  if (colIndex === 5 || colIndex === 6) {
    const n = Number(value)
    if (!Number.isFinite(n) || n === 0) return ''
    return n.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  }
  return String(value)
}

</script>

<template>
  <section class="monthly-page">
    <TemporaryPayrollPage v-if="hasTemporaryStaff" ref="schoolHireReporter" report-only :can-edit="false" @output-created="onSchoolHireOutputCreated" />
    <header class="monthly-header">
      <div>
        <h1>工资报账</h1>
        <p class="watch-folder-line">
          <span>{{ importWatcher?.folderPath || '监控文件夹未初始化' }}</span>
          <el-button
            v-if="importWatcher?.folderPath"
            size="small"
            text
            type="primary"
            :icon="FolderOpened"
            @click="openWatchFolder"
          >打开</el-button>
        </p>
      </div>
      <div class="page-tips-slot">
        <PageTipsButton :tip-key="effectiveDataSourceMode === 'integrated' ? 'payroll.monthly-local' : 'payroll.monthly'" />
        <PageTipsButton tip-key="payroll.retiree" label="退休处理" />
      </div>
      <div class="header-actions">
        <el-tag :type="canRun ? 'success' : 'warning'" effect="plain">{{ modeText }}</el-tag>
        <el-tag v-if="isSelectedMonthArchived" type="info" effect="plain">{{ selectedMonthDisplay }}已月结</el-tag>
        <el-button :icon="Refresh" :loading="loading" @click="emit('refresh')">刷新检测</el-button>
        <el-button
          type="primary"
          :icon="VideoPlay"
          :loading="running"
          :disabled="!canRun"
          @click="runPreprocess"
        >
          {{ isSelectedMonthArchived ? '已月结' : '工资报账' }}
        </el-button>
      </div>
    </header>

    <!-- 只保留随状态变化的两行；不变的操作流程说明已收进标题旁的「操作流程」按钮。 -->
    <section class="guidance-bar">
      <p class="guidance-line" :class="guidance.record.tone">{{ guidance.record.text }}</p>
    </section>

    <section class="month-overview">
      <div class="month-picker-block">
        <div class="month-picker-line">
          <strong>月份视图</strong>
          <el-date-picker
            v-model="selectedMonth"
            :disabled="printing || salaryPdfExporting"
            type="month"
            format="YYYY年MM月"
            value-format="YYYY-MM"
            size="small"
            :clearable="false"
            :editable="false"
            @change="onMonthChange"
          />
        </div>
        <div class="month-stats">
          <span>
            <small>历史记录</small>
            <b>{{ selectedMonthRuns.length }}</b>
          </span>
          <span>
            <small>状态</small>
            <b>{{ selectedMonthStatus }}</b>
          </span>
          <span>
            <small>导出文件</small>
            <b>{{ selectedMonthFileCount }}</b>
          </span>
        </div>
      </div>
      <!-- 权威来源与个税规则已移到 系统设置 → 工资设置：都是按单位设一次的口径。
           这里只保留只读说明；当前口径在页头的 modeText 标签上（Excel / 本地）。 -->
      <div class="primary-data-source">
        <div>
          <strong>权威来源</strong>
        </div>
        <div class="source-tags">
          <el-tag :type="effectiveDataSourceMode === 'salary-workbook' ? 'warning' : 'success'" effect="plain" size="small">
            {{ selectedDataSourceModeText }}
          </el-tag>
          <el-tag effect="plain" size="small">在职工资</el-tag>
          <el-tag effect="plain" size="small">退休工资</el-tag>
          <el-tag effect="plain" size="small">其他工资</el-tag>
        </div>
      </div>
    </section>

    <div class="monthly-grid">
      <div v-for="slot in fileRows" :key="slot.label" class="file-row" :class="{ missing: !slot.path }">
        <div class="file-icon">
          <el-icon><DocumentChecked /></el-icon>
        </div>
        <div class="file-main">
          <strong>
            {{ slot.label }}
            <span v-if="slot.required">必需</span>
            <span v-else>可选</span>
          </strong>
          <span>{{ slot.name || slot.hint }}</span>
        </div>
        <el-tag :type="slot.path ? 'success' : slot.required ? 'danger' : 'info'" effect="plain">
          {{ slot.path ? '已检测' : slot.required ? '缺少' : '未检测' }}
        </el-tag>
      </div>
    </div>

    <div v-if="hasTemporaryStaff" class="source-version-panel temporary-ledger-status" style="display:flex;align-items:center;gap:12px">
      <strong>校聘工资</strong>
      <el-button v-if="temporaryImported" size="small" text type="primary" :loading="temporaryReconciling" :disabled="!detected?.socialSecurityWorkbookName" @click="runTemporaryReconcile">核对申报期校聘保险</el-button>
      <el-button type="primary" plain style="margin-left:auto" :disabled="loading || running" data-testid="schoolhire-reimburse" @click="schoolHireReporter?.openSalaryReport(schoolHireEntryPeriod.salaryPeriod, schoolHireEntryPeriod.reportPeriod)">校聘工资报账 {{ schoolHireEntryPeriod.reportPeriod.replace('-', '') }}</el-button>
    </div>

    <div v-if="sourceVersions.length" class="source-version-panel">
      <strong>本月数据源版本</strong>
      <div class="source-version-list">
        <div
          v-for="version in sourceVersions"
          :key="version.id"
          class="source-version-item"
          :class="{ replaced: version.status === 'replaced' }"
        >
          <el-tag :type="version.status === 'current' ? 'success' : 'info'" effect="plain">
            {{ sourceKindText(version.kind) }} {{ version.status === 'current' ? '当前' : '已替换' }}
          </el-tag>
          <span class="version-name" :title="sourceVersionPath(version)">{{ version.fileName }}</span>
          <span>{{ version.rowCount }} 行</span>
          <span>{{ formatMoney(version.totalAmount) }}</span>
          <small>{{ version.createdAt }}</small>
          <el-button
            v-if="canSwitchSourceVersion(version)"
            size="small"
            text
            type="primary"
            :loading="switchingSourceVersionId === version.id"
            @click="switchSourceVersion(version)"
          >切回</el-button>
        </div>
      </div>
    </div>

    <div v-if="result && !generateResult" class="result-panel" :class="{ failed: !result.ok, blocked: result.ok && result.warnings.length > 0 }">
      <div class="result-title">
        <strong>{{ result.workflowName }}</strong>
        <el-tag
          :type="result.ok ? (result.warnings.length > 0 ? 'warning' : 'success') : 'danger'"
          effect="plain"
        >
          {{ result.ok ? (result.warnings.length > 0 ? '有提醒' : '完成') : '失败' }}
        </el-tag>
      </div>
      <div class="result-lines">
        <p v-if="result.ok && result.warnings.length > 0" class="warning">
          有提醒，未自动生成报表。
        </p>
        <p v-for="message in result.messages" :key="message">
          <el-tooltip
            v-if="resultLineHasTooltip(result, message)"
            placement="top-start"
            effect="light"
            :show-after="200"
            popper-class="payroll-diff-tooltip"
          >
            <template #content>
              <div class="payroll-diff-tooltip__content">
                <div v-for="line in resultLineTooltipLines(result, message)" :key="line">{{ line }}</div>
              </div>
            </template>
            <span class="result-line-tooltip-trigger">{{ message }}</span>
          </el-tooltip>
          <span v-else>{{ message }}</span>
        </p>
        <p v-for="warning in result.warnings" :key="warning" class="warning">
          <el-tooltip
            v-if="resultLineHasTooltip(result, warning)"
            placement="top-start"
            effect="light"
            :show-after="200"
            popper-class="payroll-diff-tooltip"
          >
            <template #content>
              <div class="payroll-diff-tooltip__content">
                <div v-for="line in resultLineTooltipLines(result, warning)" :key="line">{{ line }}</div>
              </div>
            </template>
            <span class="result-line-tooltip-trigger">{{ warning }}</span>
          </el-tooltip>
          <span v-else>{{ warning }}</span>
        </p>
      </div>
    </div>

    <div
      v-if="hasTemporaryStaff && temporaryReconcile && !temporaryReconcile.passed"
      class="result-panel temporary-reconcile"
      :class="{ blocked: !temporaryReconcile.passed }"
    >
      <div class="result-title">
        <strong>临时人员核对（{{ temporaryReconcile.period }}<template v-if="temporaryReconcile.importVersion"> · 第 {{ temporaryReconcile.importVersion }} 版</template>）</strong>
        <el-tag :type="temporaryReconcile.passed ? 'success' : 'warning'" effect="plain">
          {{ temporaryReconcile.passed ? '核对通过' : '待处理' }}
        </el-tag>
        <span class="temporary-scope">
          在职 {{ temporaryReconcile.activeHeadcount }} 人（{{
            temporaryReconcile.activeSource === 'history' ? '历史工资信息表' : '当月三张表'
          }}）＋ 临时 {{ temporaryReconcile.temporaryPeopleCount }} 人
        </span>
      </div>

      <div class="result-lines">
        <p v-for="blocker in temporaryReconcile.blockers" :key="blocker" class="warning">{{ blocker }}</p>
        <p v-if="temporaryReconcile.passed">两类人员逐险种合计与社保申报文件一致。</p>
      </div>

      <el-table :data="temporaryReconcileRows" size="small" class="temporary-table">
        <el-table-column prop="label" label="险种" min-width="180" />
        <el-table-column label="人数 申报/在职+临时" width="170">
          <template #default="{ row }">
            <span :class="{ 'cell-bad': row.headcountMatched === false }">{{ row.headcount }}</span>
          </template>
        </el-table-column>
        <el-table-column label="个人：申报 / 在职 / 临时 / 差额" min-width="260">
          <template #default="{ row }">
            <span v-if="!row.personal">—</span>
            <span
              v-else
              :class="{
                'cell-bad': row.personal.matched === false || row.personal.negative || row.personal.declaredMissing
              }"
            >
              <el-tag v-if="row.personal.declaredMissing" size="small" type="danger" effect="plain">缺行</el-tag>
              {{ formatMoney(row.personal.declared) }} /
              {{ formatMoney(row.personal.active) }}
              <el-tag v-if="row.personal.derivation === 'allocated'" size="small" effect="plain">分摊</el-tag>
              / {{ formatMoney(row.personal.temporary) }}
              / {{ row.personal.difference === undefined ? '—' : formatMoney(row.personal.difference) }}
            </span>
          </template>
        </el-table-column>
        <el-table-column label="单位：申报 / 在职 / 临时" min-width="230">
          <template #default="{ row }">
            <span v-if="!row.employer">—</span>
            <span :class="{ 'cell-bad': row.employer.negative || row.employer.declaredMissing }" v-else>
              <el-tag v-if="row.employer.declaredMissing" size="small" type="danger" effect="plain">缺行</el-tag>
              {{ formatMoney(row.employer.declared) }} /
              {{ formatMoney(row.employer.active) }}
              <el-tag size="small" effect="plain">分摊</el-tag>
              / {{ formatMoney(row.employer.temporary) }}
            </span>
          </template>
        </el-table-column>
      </el-table>

      <div class="result-lines">
        <p
          v-for="group in temporaryReconcile.insurance.groups"
          :key="group.key"
          :class="{ warning: !group.matched }"
        >
          {{ group.label }}：申报 {{ formatMoney(group.declared) }}，在职 {{ formatMoney(group.active) }}
          ＋ 临时 {{ formatMoney(group.temporary) }}，差额 {{ formatMoney(group.difference) }}
        </p>
        <p :class="{ warning: temporaryReconcile.largeMedical.rateMatchesDeclaration === false }">
          大额医疗互助：{{ temporaryReconcile.ledgerAmounts?.note || (
            temporaryReconcile.largeMedical.source === 'derived'
              ? `临时侧按每人每月 ${temporaryReconcile.largeMedical.rate} 元 × ${temporaryReconcile.largeMedical.headcount} 人推算，个人与单位各 ${formatMoney(temporaryReconcile.largeMedical.derivedAmount)}`
              : '临时侧取工资表填报值'
          ) }}<span v-if="temporaryReconcile.largeMedical.declaredUnitPrice !== undefined">
            ；申报文件反算单价 {{ temporaryReconcile.largeMedical.declaredUnitPrice }} 元<span
              v-if="temporaryReconcile.largeMedical.rateMatchesDeclaration === false"
            >，与设置不一致，请先核实标准</span>
          </span>
        </p>
        <p>
          <template v-if="temporaryReconcile.tax.activePersonalTax !== null">
            个税：在职 {{ formatMoney(temporaryReconcile.tax.activePersonalTax) }}
            ＋ 临时{{ temporaryReconcile.tax.temporaryPersonalTaxComplete === false ? '已填小计' : '' }} {{ formatMoney(temporaryReconcile.tax.temporaryPersonalTax) }}
            ＝ {{ formatMoney(temporaryReconcile.tax.activePersonalTax + temporaryReconcile.tax.temporaryPersonalTax) }}
            （与个税申报文件比对）
          </template>
          <template v-else>
            个税：在职金额待核实，临时{{ temporaryReconcile.tax.temporaryPersonalTaxComplete === false ? '已填小计' : '' }} {{ formatMoney(temporaryReconcile.tax.temporaryPersonalTax) }}。
          </template>
          <span v-if="temporaryReconcile.tax.note">{{ temporaryReconcile.tax.note }}</span>
        </p>
        <p>
          公积金：在职个人 {{ formatMoney(temporaryReconcile.housing.activePersonal) }}，
          临时个人 {{ formatMoney(temporaryReconcile.housing.temporaryPersonal) }}，
          临时单位 {{ formatMoney(temporaryReconcile.housing.temporaryEmployer) }}。
          {{ temporaryReconcile.housing.note }}
        </p>
        <p v-if="temporaryReconcile.adjustments.length" class="warning">
          申报文件另有 {{ temporaryReconcile.adjustments.length }} 行本期外调整项（跨期、补缴或退费），
          需单独确认归属后才能进凭证。
        </p>
        <p v-for="row in temporaryReconcile.unclassified" :key="row.rowIndex" class="warning">
          申报第 {{ row.rowIndex }} 行「{{ row.itemName }}」认不出险种或缴费方，必须先确认归属。
        </p>
      </div>
    </div>

    <div v-if="generateResult" class="result-panel generated" :class="{ failed: !generateResult.ok }">
      <div class="result-title">
        <strong>{{ generateResult.workflowName }}</strong>
        <el-tag :type="generateResult.ok ? 'success' : 'danger'" effect="plain">
          {{ generateResult.ok ? '完成' : '失败' }}
        </el-tag>
      </div>
      <div class="result-lines">
        <p v-for="message in generateResult.messages" :key="message">
          <el-tooltip
            v-if="resultLineHasTooltip(generateResult, message)"
            placement="top-start"
            effect="light"
            :show-after="200"
            popper-class="payroll-diff-tooltip"
          >
            <template #content>
              <div class="payroll-diff-tooltip__content">
                <div v-for="line in resultLineTooltipLines(generateResult, message)" :key="line">{{ line }}</div>
              </div>
            </template>
            <span class="result-line-tooltip-trigger">{{ message }}</span>
          </el-tooltip>
          <span v-else>{{ message }}</span>
        </p>
        <p v-for="warning in generateResult.warnings" :key="warning" class="warning">
          <el-tooltip
            v-if="resultLineHasTooltip(generateResult, warning)"
            placement="top-start"
            effect="light"
            :show-after="200"
            popper-class="payroll-diff-tooltip"
          >
            <template #content>
              <div class="payroll-diff-tooltip__content">
                <div v-for="line in resultLineTooltipLines(generateResult, warning)" :key="line">{{ line }}</div>
              </div>
            </template>
            <span class="result-line-tooltip-trigger">{{ warning }}</span>
          </el-tooltip>
          <span v-else>{{ warning }}</span>
        </p>
      </div>
    </div>

    <section class="history-panel">
      <div class="history-head">
        <strong><el-icon><Clock /></el-icon>历史报表：{{ selectedMonthDisplay }}</strong>
        <el-button text size="small" :icon="Refresh" @click="() => refreshHistory()">刷新</el-button>
      </div>
      <el-alert v-if="hasTemporaryStaff && schoolHireHistoryError" :title="schoolHireHistoryError" type="error" :closable="false" />

      <el-table
        :data="historyEntries"
        :span-method="historyRowSpan"
        v-loading="historyLoading"
        size="small"
        border
        stripe
        row-key="id"
        :expand-row-keys="historyEntries.map(item => item.id)"
        :max-height="320"
      >
        <el-table-column label="业务" width="155"><template #default="{ row: entry }"><span v-if="entry.regular">在职工资</span><span v-else-if="entry.schoolHire">校聘工资 · 第{{ entry.schoolHire.version }}版<br />{{ entry.schoolHire.period.replace('-', '') }}</span></template></el-table-column>
        <el-table-column type="expand" width="1">
          <template #default="{ row: entry }"><template v-if="entry.regular"><template v-for="row in [entry.regular]" :key="row.id">
            <div class="history-action-row">
              <span class="history-action-label">操作</span>
              <div class="history-actions">
                <el-button
                  v-if="canPushAll(row)"
                  size="small"
                  text
                  type="success"
                  :loading="pushingAllRunId === row.id"
                  @click="pushAllToIntegrated(row)"
                >全部推送</el-button>
                <el-button
                  v-if="row.voucherImportPath"
                  size="small"
                  text
                  type="primary"
                  @click="openHistoryFile(row.voucherImportPath)"
                >凭证</el-button>
                <el-button
                  v-if="row.voucherImportPath"
                  size="small"
                  text
                  type="success"
                  :loading="pushingVoucherRunId === row.id"
                  @click="pushVoucherToIntegrated(row)"
                >推送凭证</el-button>
                <el-button
                  v-if="row.insuranceImportPath"
                  size="small"
                  text
                  type="primary"
                  @click="openHistoryFile(row.insuranceImportPath)"
                >保险导入</el-button>
                <el-button
                  v-if="row.insuranceImportPath"
                  size="small"
                  text
                  type="success"
                  :loading="pushingInsuranceRunId === row.id"
                  @click="pushInsuranceToIntegrated(row)"
                >推送保险</el-button>
                <el-button
                  v-if="row.salaryImportPath"
                  size="small"
                  text
                  type="primary"
                  @click="openHistoryFile(row.salaryImportPath)"
                >工资导入</el-button>
                <el-button
                  v-if="row.payrollBackpayPath"
                  size="small"
                  text
                  type="primary"
                  @click="openHistoryFile(row.payrollBackpayPath)"
                >补发工资</el-button>
                <el-button
                  v-if="row.retiredSalaryImportPath"
                  size="small"
                  text
                  type="primary"
                  @click="openHistoryFile(row.retiredSalaryImportPath)"
                >退休房补变动</el-button>
                <el-button
                  v-if="row.retiredBackpayPath"
                  size="small"
                  text
                  type="primary"
                  @click="openHistoryFile(row.retiredBackpayPath)"
                >退休补发</el-button>
                <el-button
                  v-if="hasSalaryPushFiles(row)"
                  size="small"
                  text
                  type="success"
                  :loading="pushingSalaryRunId === row.id"
                  @click="pushSalaryImportsToIntegrated(row)"
                >推送工资</el-button>
                <el-button
                  v-if="canRebuildImportFiles(row)"
                  size="small"
                  text
                  type="warning"
                  :loading="rebuildingImportFilesRunId === row.id"
                  @click="rebuildImportFiles(row)"
                >重出导入文件</el-button>
                <el-button
                  v-if="row.archiveDir || row.canCancelIncompleteMonthClose"
                  size="small"
                  text
                  type="danger"
                  :loading="cancelingMonthCloseId === row.id"
                  @click="cancelHistoryMonthClose(row)"
                >{{ row.canCancelIncompleteMonthClose ? '撤销未完成月结' : '反月结' }}</el-button>
                <el-tooltip
                  v-else-if="row.archivedAt"
                  content="反月结只能在执行本次月结的电脑上操作"
                  placement="top"
                >
                  <el-tag size="small" type="info">请到月结电脑反月结</el-tag>
                </el-tooltip>
                <el-button
                  v-else
                  size="small"
                  text
                  type="warning"
                  :loading="archivingId === row.id"
                  :disabled="!canArchiveHistoryRun(row)"
                  @click="archiveHistoryRun(row)"
                >月结</el-button>
                <el-button
                  size="small"
                  text
                  type="primary"
                  @click="viewHistoryReport(row)"
                >查看</el-button>
                <el-button
                  v-if="!row.archivedAt"
                  size="small"
                  text
                  type="danger"
                  :disabled="!canDeleteHistoryRun(row)"
                  @click="deleteHistoryRun(row)"
                >删除</el-button>
              </div>
            </div>
          </template></template><template v-else-if="entry.schoolHire"><div class="history-action-row"><span class="history-action-label">校聘操作</span><div class="history-actions">
    <el-button v-if="entry.schoolHire.hasAccountingVoucher && entry.schoolHire.filePath" text type="primary" @click="openHistoryFile(entry.schoolHire.filePath)">凭证</el-button>
    <el-button v-if="entry.schoolHire.hasAccountingVoucher" text type="success" :disabled="entry.schoolHire.outdated || pushInProgress" @click="pushSchoolHireHistory(entry.schoolHire)">推送凭证</el-button>
    <el-button text type="primary" @click="viewSchoolHireReport(entry.schoolHire, 'salary-sheet')">打印与导出</el-button>
    <el-button text type="warning" :loading="closingSchoolHireOutputId === entry.schoolHire.id" :disabled="!entry.schoolHire.hasAccountingVoucher || entry.schoolHire.outdated || entry.schoolHire.monthClosed || closingSchoolHireOutputId !== null || pushInProgress" :title="!entry.schoolHire.hasAccountingVoucher ? '需先生成完整校聘报账及记账凭证' : entry.schoolHire.outdated ? '工资版本已变化，请重新报账生成后月结' : ''" data-testid="schoolhire-close-month" @click="closeSchoolHireMonth(entry.schoolHire)">{{ entry.schoolHire.monthClosed ? '已月结' : '校聘月结' }}</el-button>
    <el-button text type="danger" :disabled="entry.schoolHire.monthClosed || (!!entry.schoolHire.pushStatus && entry.schoolHire.pushStatus !== 'pending') || pushInProgress" @click="deleteSchoolHireHistory(entry.schoolHire)">删除记录</el-button>
    <el-button v-if="!entry.schoolHire.hasAccountingVoucher && entry.schoolHire.filePath" text type="primary" @click="openHistoryFile(entry.schoolHire.filePath)">打开文件</el-button>
    </div></div></template></template>
        </el-table-column>
        <el-table-column label="在职"  width="70" align="right" ><template #default="{ row: entry }"><span v-if="entry.regular">{{ entry.regular.activeCount }}</span><div v-else-if="entry.schoolHire" style="display:flex;justify-content:space-around;gap:20px;text-align:left;padding:10px" data-testid="schoolhire-history-totals"><span>校聘人数 <strong>{{ entry.schoolHire.peopleCount ?? '—' }}</strong></span><span>应发 <strong>{{ formatMoney(entry.schoolHire.grossPay) }}</strong></span><span>个人代扣 <strong>{{ formatMoney(entry.schoolHire.personalDeduction) }}</strong></span><span>实发 <strong>{{ formatMoney(entry.schoolHire.netPay) }}</strong></span></div></template></el-table-column>
        <el-table-column label="遗补"  width="70" align="right" ><template #default="{ row: entry }"><span v-if="entry.regular">{{ entry.regular.survivorCount }}</span><span v-else-if="entry.schoolHire">—</span></template></el-table-column>
        <el-table-column label="退休房补"  width="90" align="right" ><template #default="{ row: entry }"><span v-if="entry.regular">{{ entry.regular.retiredHousingCount }}</span><span v-else-if="entry.schoolHire">—</span></template></el-table-column>
        <el-table-column label="应发工资" width="120" align="right">
          <template #default="{ row: entry }"><template v-if="entry.regular"><template v-for="row in [entry.regular]" :key="row.id">{{ formatMoney(row.salaryTotal) }}</template></template><template v-else-if="entry.schoolHire">{{ entry.schoolHire.grossPay == null ? '—' : formatMoney(entry.schoolHire.grossPay) }}</template></template>
        </el-table-column>
        <el-table-column label="社保个税" width="120" align="right">
          <template #default="{ row: entry }"><template v-if="entry.regular"><template v-for="row in [entry.regular]" :key="row.id">{{ formatMoney(historySocialTaxTotal(row)) }}</template></template><template v-else-if="entry.schoolHire">{{ entry.schoolHire.personalDeduction == null ? '—' : formatMoney(entry.schoolHire.personalDeduction) }}</template></template>
        </el-table-column>
        <el-table-column label="实发合计" width="120" align="right">
          <!-- 实发合计 = 在职实发 + 遗补实发 + 退休房补实发；额度匹配前置总额校验基准（网页工资项总额 = 实发合计 - 002交通费） -->
          <template #default="{ row: entry }"><template v-if="entry.regular"><template v-for="row in [entry.regular]" :key="row.id">{{
            formatMoney(
              (Number(row.activeActualPay) || 0) +
                (Number(row.survivorActualPay) || 0) +
                (Number(row.retiredHousingActualPay) || 0)
            )
          }}</template></template><template v-else-if="entry.schoolHire">{{ entry.schoolHire.netPay == null ? '—' : formatMoney(entry.schoolHire.netPay) }}</template></template>
        </el-table-column>
        <el-table-column label="在职实发" width="120" align="right">
          <template #default="{ row: entry }"><template v-if="entry.regular"><template v-for="row in [entry.regular]" :key="row.id">{{ formatMoney(row.activeActualPay) }}</template></template><template v-else-if="entry.schoolHire">—</template></template>
        </el-table-column>
        <el-table-column label="遗补实发" width="120" align="right">
          <template #default="{ row: entry }"><template v-if="entry.regular"><template v-for="row in [entry.regular]" :key="row.id">{{ formatMoney(row.survivorActualPay) }}</template></template><template v-else-if="entry.schoolHire">—</template></template>
        </el-table-column>
        <el-table-column label="退休房补实发" width="140" align="right">
          <template #default="{ row: entry }"><template v-if="entry.regular"><template v-for="row in [entry.regular]" :key="row.id">{{ formatMoney(row.retiredHousingActualPay) }}</template></template><template v-else-if="entry.schoolHire">—</template></template>
        </el-table-column>
        <el-table-column label="状态" width="180">
          <template #default="{ row: entry }"><template v-if="entry.regular"><template v-for="row in [entry.regular]" :key="row.id">
            <div class="status-tags">
              <el-tag :type="row.archivedAt ? 'info' : row.isOutdated ? 'warning' : 'success'" effect="plain">
                {{ row.archivedAt ? '已月结' : row.isOutdated ? '已过期' : '可处理' }}
              </el-tag>
              <el-tag
                :type="reconciliationTagType(reconciliationOfRun(row)?.status)"
                effect="plain"
              >
                复核 {{ reconciliationStatusText(reconciliationOfRun(row)?.status) }}
              </el-tag>
            </div>
          </template></template><template v-else-if="entry.schoolHire">{{ entry.schoolHire.monthClosed ? '已月结' : entry.schoolHire.outdated ? '旧版本' : '已生成' }}</template></template>
        </el-table-column>
        <el-table-column label="推送" width="220">
          <template #default="{ row: entry }"><template v-if="entry.regular"><template v-for="row in [entry.regular]" :key="row.id">
            <div class="status-tags">
              <el-tag :type="pushStatusTagType(row.voucherPushStatus)" effect="plain">
                凭证 {{ pushStatusText(row.voucherPushStatus) }}
              </el-tag>
              <el-tag :type="pushStatusTagType(row.insurancePushStatus)" effect="plain">
                保险 {{ pushStatusText(row.insurancePushStatus) }}
              </el-tag>
              <el-tag :type="pushStatusTagType(row.salaryPushStatus)" effect="plain">
                工资 {{ pushStatusText(row.salaryPushStatus) }}
              </el-tag>
            </div>
          </template></template><template v-else-if="entry.schoolHire"><span>{{ entry.schoolHire.hasAccountingVoucher ? pushStatusText(entry.schoolHire.pushStatus ?? 'pending') : '未生成凭证' }}</span><el-tag v-if="entry.schoolHire.groupPushRiskStatus === 'unknown'" type="warning" size="small" effect="plain" style="margin-left: 6px">同组历史待核实</el-tag><el-tag v-else-if="entry.schoolHire.groupPushRiskStatus === 'success'" type="warning" size="small" effect="plain" style="margin-left: 6px">同组历史已推送</el-tag><el-tag v-else-if="entry.schoolHire.groupPushRiskStatus === 'queued'" type="danger" size="small" effect="plain" style="margin-left: 6px">同组推送中</el-tag></template></template>
        </el-table-column>
        <el-table-column label="数据来源" width="120">
          <template #default="{ row: entry }"><template v-if="entry.regular"><template v-for="row in [entry.regular]" :key="row.id">
            <el-tag :type="dataSourceModeTagType(row.dataSourceMode)" effect="plain">
              {{ dataSourceModeText(row.dataSourceMode) }}
            </el-tag>
          </template></template><template v-else-if="entry.schoolHire">本地校聘台账</template></template>
        </el-table-column>
        <el-table-column label="年月" width="110">
          <template #default="{ row: entry }"><template v-if="entry.regular"><template v-for="row in [entry.regular]" :key="row.id">{{ row.year }}-{{ String(row.month).padStart(2, '0') }}</template></template><template v-else-if="entry.schoolHire">{{ entry.schoolHire.reportPeriod.replace('-', '') }}</template></template>
        </el-table-column>
        <el-table-column label="生成时间"  min-width="160" ><template #default="{ row: entry }"><span v-if="entry.regular">{{ entry.regular.createdAt }}</span><span v-else-if="entry.schoolHire">{{ entry.schoolHire.generatedAt }}</span></template></el-table-column>
      </el-table>

    </section>

    <section v-if="report || selectedSchoolHireReport" class="report-view">
      <el-alert v-if="schoolHireCompositionError" :title="schoolHireCompositionError" type="warning" :closable="false" />
      <template v-if="report || schoolHireBundle || selectedSchoolHireReport">
      <div class="report-toolbar">
        <div v-if="reportGroup === 'regular'">
          <div class="report-title-row">
            <strong>报表视图</strong>
            <el-tag size="small" effect="plain">{{ selectedMonthDisplay }}</el-tag>
            <el-tag
              size="small"
              :type="dataSourceModeTagType(report?.dataSourceMode ?? selectedHistoryRun?.dataSourceMode)"
              effect="plain"
            >
              {{ dataSourceModeText(report?.dataSourceMode ?? selectedHistoryRun?.dataSourceMode) }}
            </el-tag>
            <el-tag
              v-if="report?.reconciliation"
              size="small"
              :type="reconciliationTagType(report.reconciliation.status)"
              effect="plain"
            >
              自动复核 {{ reconciliationStatusText(report.reconciliation.status) }}
            </el-tag>
            <el-button
              size="small"
              text
              type="primary"
              @click="openCurrentMonthSalaryFolder"
            >打开当月工资数据文件夹</el-button>
          </div>
          <p v-if="report">{{ report.message }}</p>
          <p
            v-if="report?.reconciliation"
            class="reconciliation-summary"
            :class="{ failed: report.reconciliation.status === 'failed' }"
          >
            {{ report.reconciliation.summary }}
          </p>
          <small
            v-for="issue in report?.reconciliation?.issues.slice(0, 4) ?? []"
            :key="`${issue.checkKey}-${issue.message}`"
            class="reconciliation-issue"
          >{{ issue.severity === 'warning' ? '复核提醒' : '复核差异' }}：{{ issue.message }}</small>
          <small v-if="report?.salaryImportPath">工资导入：{{ report.salaryImportPath }}</small>
          <small v-if="report?.payrollBackpayPath">补发工资：{{ report.payrollBackpayPath }}</small>
          <small v-if="report?.insuranceImportPath">保险导入：{{ report.insuranceImportPath }}</small>
          <small v-if="report?.voucherImportPath">凭证导入：{{ report.voucherImportPath }}</small>
          <small v-if="selectedHistoryRun?.archiveDir">月结目录：{{ selectedHistoryRun.archiveDir }}</small>
        </div>
        <div v-else><strong>校聘工资 {{ selectedSchoolHireReport?.period.replace('-', '') }} · 第{{ selectedSchoolHireReport?.version }}版</strong></div>
        <div class="print-controls">
          <details class="print-settings-panel">
            <summary class="print-settings-summary">
              <strong>打印设置</strong>
              <span v-if="activeSheet?.name === '报销凭证'">针式套打 · 230×132 毫米</span>
              <span v-else>{{ SALARY_PRINT_PAPER_LABELS[normalizeSalaryPrintPaper(printSettings.salaryPaper)] }} · {{ reportPrintProfile.orientation === 'landscape' ? '横向' : '纵向' }} · {{ reportPrintProfile.widthMode === 'fit' ? '适合宽度' : `缩放 ${reportPrintProfile.scalePercent}%` }}</span>
            </summary>
            <div class="print-settings-grid">
          <div class="printer-selects">
            <label>
              <span>报表打印机</span>
              <el-select
                v-model="printSettings.reportPrinterName"
                :disabled="printing || salaryPdfExporting"
                size="small"
                filterable
                placeholder="选择打印机"
                @change="savePrintSettings"
              >
                <el-option
                  v-for="printer in printers"
                  :key="printer.name"
                  :label="`${printer.displayName}${printer.isDefault ? '（默认）' : ''}`"
                  :value="printer.name"
                />
              </el-select>
            </label>
            <label>
              <span>票据打印机</span>
              <el-select
                v-model="printSettings.voucherPrinterName"
                :disabled="printing || salaryPdfExporting"
                size="small"
                filterable
                placeholder="选择打印机"
                @change="savePrintSettings"
              >
                <el-option
                  v-for="printer in printers"
                  :key="printer.name"
                  :label="`${printer.displayName}${printer.isDefault ? '（默认）' : ''}`"
                  :value="printer.name"
                />
              </el-select>
            </label>
          </div>
          <div v-if="activeSheet?.name === '报销凭证'" class="voucher-offset-controls">
            <label>
              <span>横向偏移 mm</span>
              <el-input-number :model-value="voucherPrintProfile.offsetXmm" :disabled="printing || salaryPdfExporting" size="small" :min="-30" :max="30" :step="0.5" :precision="1" controls-position="right"
                @change="(value: number | undefined) => updateCurrentVoucherProfile({ offsetXmm: Number(value) })" />
            </label>
            <label>
              <span>纵向偏移 mm</span>
              <el-input-number :model-value="voucherPrintProfile.offsetYmm" :disabled="printing || salaryPdfExporting" size="small" :min="-30" :max="30" :step="0.5" :precision="1" controls-position="right"
                @change="(value: number | undefined) => updateCurrentVoucherProfile({ offsetYmm: Number(value) })" />
            </label>
            <label class="print-font-control">
              <span>套打字体</span>
              <SystemPrintFontSelect :model-value="voucherPrintProfile.fontFamily" :disabled="printing"
                @change="(fontFamily: string) => updateCurrentVoucherProfile({ fontFamily })" />
            </label>
            <label>
              <span>字号倍率（纸张比例固定 100%）</span>
              <el-input-number :model-value="voucherPrintProfile.fontScale" :disabled="printing || salaryPdfExporting" size="small" :min="0.8" :max="1.5" :step="0.05" :precision="2" controls-position="right"
                @change="(value: number | undefined) => updateCurrentVoucherProfile({ fontScale: Number(value) })" />
            </label>
            <small class="print-setting-hint">针式套打：230×132 毫米。字体、字号和偏移按当前票据打印机保存。</small>
          </div>
          <div v-else-if="activeSheet || isSalaryWebPreviewActive" class="report-offset-controls">
            <label>
              <span>纸张规格</span>
              <el-select v-model="printSettings.salaryPaper" size="small" :disabled="printing || salaryPdfExporting" @change="savePrintSettings">
                <el-option v-for="paper in SALARY_PRINT_PAPERS" :key="paper" :label="SALARY_PRINT_PAPER_LABELS[paper]" :value="paper" />
              </el-select>
            </label>
            <label>
              <span>纸张方向</span>
              <el-radio-group :model-value="reportPrintProfile.orientation ?? 'portrait'" size="small" :disabled="printing || salaryPdfExporting"
                @change="(value: string | number | boolean | undefined) => updateCurrentReportProfile({ orientation: value === 'landscape' ? 'landscape' : 'portrait' })">
                <el-radio-button value="portrait">纵向</el-radio-button>
                <el-radio-button value="landscape">横向</el-radio-button>
              </el-radio-group>
            </label>
            <label>
              <span>最终缩放 %</span>
              <el-input-number :model-value="reportPrintProfile.scalePercent" size="small" :min="10" :max="200" :step="0.1" :precision="1" controls-position="right" :disabled="printing || salaryPdfExporting || reportPrintProfile.widthMode === 'fit'" data-testid="report-final-scale"
                @change="(value: number | undefined) => updateCurrentReportProfile({ scalePercent: Number(value) })" />
            </label>
            <label>
              <span>横向偏移 mm</span>
              <el-input-number :model-value="reportPrintProfile.offsetXmm" size="small" :min="-20" :max="20" :step="0.5" :precision="1" controls-position="right" :disabled="printing || salaryPdfExporting"
                @change="(value: number | undefined) => updateCurrentReportProfile({ offsetXmm: Number(value) })" />
            </label>
            <label>
              <span>纵向偏移 mm</span>
              <el-input-number :model-value="reportPrintProfile.offsetYmm" size="small" :min="-20" :max="20" :step="0.5" :precision="1" controls-position="right" :disabled="printing || salaryPdfExporting"
                @change="(value: number | undefined) => updateCurrentReportProfile({ offsetYmm: Number(value) })" />
            </label>
            <label class="print-font-control">
              <span>本机中文字体</span>
              <SystemPrintFontSelect :model-value="reportPrintProfile.fontFamily" :disabled="printing || salaryPdfExporting"
                @change="(fontFamily: string) => updateCurrentReportProfile({ fontFamily })" />
            </label>
            <label>
              <span>正文字号 pt</span>
              <el-input-number :model-value="reportPrintProfile.fontSizePt" :min="6" :max="24" :step="0.5" :precision="1" size="small" controls-position="right" :disabled="printing || salaryPdfExporting"
                @change="(value: number | undefined) => updateCurrentReportProfile({ fontSizePt: value })" />
            </label>
            <label>
              <span>最小行高 mm</span>
              <el-input-number :model-value="reportPrintProfile.rowHeightMm" :min="3" :max="30" :step="0.5" :precision="1" size="small" controls-position="right" :disabled="printing || salaryPdfExporting"
                @change="(value: number | undefined) => updateCurrentReportProfile({ rowHeightMm: value })" />
            </label>
            <label>
              <span>每页最多明细行</span>
              <el-input-number :model-value="reportPrintProfile.rowsPerPage" :min="1" :max="200" :precision="0" size="small" controls-position="right" :disabled="printing || salaryPdfExporting"
                @change="(value: number | undefined) => updateCurrentReportProfile({ rowsPerPage: value })" />
            </label>
            <label v-for="edge in (['Top', 'Bottom', 'Left', 'Right'] as const)" :key="edge">
              <span>{{ { Top: '上', Bottom: '下', Left: '左', Right: '右' }[edge] }}页边距 mm</span>
              <el-input-number :model-value="reportPrintProfile[`margin${edge}Mm`]" :min="0" :max="60" :step="1" :precision="1" size="small" controls-position="right" :disabled="printing || salaryPdfExporting"
                @change="(value: number | undefined) => updateCurrentReportProfile({ [`margin${edge}Mm`]: value })" />
            </label>
            <label>
              <span>宽度适配</span>
              <el-select :model-value="reportPrintProfile.widthMode ?? 'manual'" size="small" :disabled="printing || salaryPdfExporting" @change="(value: 'manual' | 'fit') => updateCurrentReportProfile({ widthMode: value })">
                <el-option label="手动缩放" value="manual" /><el-option label="适合可打印宽度" value="fit" />
              </el-select>
            </label>
            <label>
              <span>高度适配</span>
              <el-select :model-value="reportPrintProfile.heightMode ?? 'natural'" size="small" :disabled="printing || salaryPdfExporting" @change="(value: 'natural' | 'stretch') => updateCurrentReportProfile({ heightMode: value })">
                <el-option label="自然排版" value="natural" /><el-option label="单页舒展（行高最多30mm）" value="stretch" />
              </el-select>
            </label>
            <label>
              <span>合计与签字区位置</span>
              <el-select :model-value="reportPrintProfile.footerPosition ?? 'flow'" size="small" :disabled="printing || salaryPdfExporting" @change="(value: 'flow' | 'bottom') => updateCurrentReportProfile({ footerPosition: value })">
                <el-option label="紧随明细" value="flow" /><el-option label="末页底部" value="bottom" />
              </el-select>
            </label>
            <label><span>每页重复表头</span><el-switch :model-value="reportPrintProfile.repeatHeader ?? true" :disabled="printing || salaryPdfExporting" @change="(value: boolean) => updateCurrentReportProfile({ repeatHeader: value })" /></label>
            <label><span>显示页码</span><el-switch :model-value="reportPrintProfile.showPageNumbers ?? false" :disabled="printing || salaryPdfExporting" @change="(value: boolean) => updateCurrentReportProfile({ showPageNumbers: value })" /></label>
            <label><span>当前视图打印页码</span><el-input v-model="printPageRangeText" size="small" placeholder="全部，例如 1 或 1-3,5" :disabled="printing || salaryPdfExporting" /></label>
            <div class="print-profile-actions">
              <el-button size="small" :disabled="printing || salaryPdfExporting" @click="restoreRecommendedReportProfile">恢复推荐值</el-button>
              <label class="a4-debug-toggle"><span>纸张边框</span><el-switch v-model="showA4DebugBorder" size="small" /></label>
            </div>
            <small class="print-setting-hint">{{ printSettings.salaryPaper === 'a4' ? 'A4 整页排版' : '使用 A4 纸，每页保留顶部 130 毫米裁剪高度' }}。设置按本机打印机、当前报表和纸张分别保存，作用于预览、打印及PDF，Excel不变。数字留空沿用模板，每页行数留空自动。页码按报表分别计数，范围仅用于当前视图打印。末页底部仅移动已有合计及签字行。</small>
          </div>
            </div>
          </details>
          <div class="print-button-row">
            <el-button
              :icon="Printer"
              :loading="printing"
              :disabled="printing || salaryPdfExporting || (isHtmlReportPreviewActive && (salaryPreviewLoading || !salaryPreviewHtml || Boolean(salaryPreviewError))) || (!isSalaryWebPreviewActive && (!activeSheet || (!isReportPrintSheet(activeSheet.name) && !isVoucherPrintSheet(activeSheet.name))))"
              @click="printCurrentReport"
            >
              {{ printButtonText }}
            </el-button>
            <el-button
              v-if="reportGroup === 'regular'"
              type="primary"
              :icon="Printer"
              :loading="printing"
              :disabled="printing || salaryPdfExporting || !canPrintAll"
              @click="printAllReports"
            >
              全部打印
            </el-button>
            <el-button
              :icon="Download"
              :loading="salaryPdfExporting"
              :disabled="printing || (activeReportSheet === '校聘工资表' ? !schoolHirePrintSheet : !hasSalaryPrintSource)"
              @click="exportSalaryWorkbookPdf"
            >
              导出PDF
            </el-button>
            <el-button
              v-if="salaryPrintMode === 'integrated' || activeReportSheet === '校聘工资表' || activeReportSheet === '凭证' || activeReportSheet === '报销凭证'"
              :icon="Download"
              :loading="salaryExcelExporting"
              @click="exportSalaryExcel"
            >
              导出Excel
            </el-button>
            <el-button
              v-else
              :icon="Document"
              :disabled="!hasSalaryPrintSource"
              @click="openSourceSalaryWorkbook"
            >
              打开原工资表
            </el-button>
          </div>
          <small>{{ currentPrinterLabel }}：{{ currentPrinterName || '未选择' }}</small>
        </div>
      </div>

      </template>
      <el-tabs :model-value="selectedReportTab" class="report-tabs" @tab-change="selectReportTab">
        <el-tab-pane
          v-for="sheetName in visibleReportTabNames"
          :key="sheetName"
          :label="sheetName"
          :name="sheetName"
          :disabled="printing || salaryPdfExporting"
        />
        <el-tab-pane v-if="selectedSchoolHireReport" label="校聘工资表" name="校聘工资表" :disabled="printing || salaryPdfExporting" />
      </el-tabs>

      <template v-if="report || schoolHireBundle || selectedSchoolHireReport">
      <div v-if="isHtmlReportPreviewActive" class="salary-html-preview" :class="{ 'show-paper-border': showA4DebugBorder }">
        <div v-if="salaryPreviewLoading || (reportGroup === 'schoolhire' && schoolHireReportLoading)" class="salary-html-preview-state">正在按当前设置分页…</div>
        <el-alert
          v-else-if="salaryPreviewError || (reportGroup === 'schoolhire' && schoolHireReportError)"
          :title="reportGroup === 'schoolhire' && schoolHireReportError ? schoolHireReportError : salaryPreviewError"
          type="error"
          :closable="false"
          show-icon
        />
        <iframe
          v-else-if="salaryPreviewHtml"
          class="salary-html-preview-frame"
          title="报表打印预览"
          sandbox=""
          :srcdoc="salaryPreviewHtml"
        />
      </div>

      <div v-else-if="activeSheet?.name === '凭证'" class="voucher-table-wrap">
        <table class="voucher-table">
          <thead>
            <tr>
              <th v-for="(col, idx) in activeSheet.columns" :key="idx">{{ col }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(row, rIdx) in activeSheet.rows" :key="rIdx">
              <td v-for="(cell, cIdx) in row" :key="cIdx" :class="{ 'col-money': cIdx === 5 || cIdx === 6 }">
                {{ formatVoucherCell(row, cell, cIdx) }}
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <div v-else-if="activeSheet?.name === '报销凭证'" ref="voucherStack" class="voucher-stack">
        <el-alert
          v-if="voucherPrintOverflowWarning"
          :title="voucherPrintOverflowWarning"
          type="warning"
          show-icon
          :closable="false"
          class="voucher-overflow-alert"
        />
        <article
          v-for="(row, index) in activeSheet.rows"
          :key="index"
          class="voucher-page"
          :class="{ 'salary-voucher': isSalaryVoucher(row) }"
          :data-print-page-index="index + 1"
          :style="voucherPageStyle"
        >
          <span class="voucher-item unit-name" data-field="单位名称">{{ row[1] }}</span>
          <span class="voucher-item voucher-year" data-field="年">{{ row[10] }}</span>
          <span class="voucher-item voucher-month" data-field="月">{{ row[11] }}</span>
          <span class="voucher-item voucher-day" data-field="日">{{ row[12] }}</span>

          <span class="voucher-item amount-upper reimburse-upper" data-field="报销金额（大写）">{{ voucherUpperAmount(row, 2) }}</span>
          <span class="voucher-item amount-number reimburse-number" data-field="报销金额（小写）">{{ voucherAmount(row[2]) }}</span>
          <span class="voucher-item amount-upper unpaid-upper" data-field="未付金额（大写）">{{ voucherUpperAmount(row, 3) }}</span>
          <span class="voucher-item amount-number unpaid-number" data-field="未付金额（小写）">{{ voucherAmount(row[3]) }}</span>
          <span class="voucher-item amount-upper actual-upper" data-field="实付金额（大写）">{{ voucherUpperAmount(row, 4) }}</span>
          <span class="voucher-item amount-number actual-number" data-field="实付金额（小写）">{{ voucherAmount(row[4]) }}</span>
          <span class="voucher-item amount-upper order-upper" data-field="支票金额（大写）">{{ voucherUpperAmount(row, 4) }}</span>
          <span class="voucher-item amount-number order-number" data-field="支票金额（小写）">{{ voucherAmount(row[4]) }}</span>
          <span class="voucher-item amount-upper transfer-upper" data-field="转账金额（大写）">{{ Number(row[6] || 0) ? voucherUpperAmount(row, 6) : '' }}</span>
          <span class="voucher-item amount-number transfer-number" data-field="转账金额（小写）">{{ voucherAmount(row[6]) }}</span>

          <span
            v-if="voucherPrintTotalPagesForRow(row) !== null"
            class="voucher-item voucher-total-pages" data-field="附件张数"
            :style="voucherTotalPagesStyle(row)"
          >
            {{ voucherPrintTotalPagesForRow(row) }}
          </span>
          <span class="voucher-item voucher-usage-print" data-field="用途明细" :style="voucherUsagePrintStyle(row)">{{ voucherUsagePrintText(row) }}</span>
        </article>
      </div>

      <template v-else-if="activeSheet">
        <div
          v-for="(page, pageIdx) in activePages"
          :key="pageIdx"
          class="print-page"
          :class="[
            reportSheetClass(activeSheet.name),
            {
              'custom-styled': isCustomStyledSheet(activeSheet.name),
              'a4-debug': showA4DebugBorder,
              'salary-paper-a4': normalizeSalaryPrintPaper(printSettings.salaryPaper) === 'a4',
              'salary-paper-small': normalizeSalaryPrintPaper(printSettings.salaryPaper) === 'small'
            }
          ]"
          :data-print-page-index="pageIdx + 1"
          :style="reportPageStyle"
        >
          <div class="print-area">
            <table class="report-table">
              <colgroup>
                <col
                  v-for="(width, colIdx) in colWidthPercents(page.columnWidths, page.columns.length)"
                  :key="colIdx"
                  :style="`width:${width}`"
                />
              </colgroup>
              <thead v-if="page.showColumnHeader !== false">
                <tr>
                  <th v-for="(column, index) in page.columns" :key="`${column}-${index}`">
                    {{ column }}
                  </th>
                </tr>
              </thead>
              <tbody>
                <template v-for="(row, rowIndex) in page.rows" :key="rowIndex">
                  <tr :style="rowHeightStyle(page.rowHeights, rowIndex)">
                    <template v-for="(cell, cellIndex) in row" :key="cellIndex">
                      <td
                        v-if="!mergeFor(activePageMergeMaps[pageIdx], rowIndex + 1, cellIndex + 1)?.covered"
                        :colspan="mergeFor(activePageMergeMaps[pageIdx], rowIndex + 1, cellIndex + 1)?.master?.colspan"
                        :rowspan="mergeFor(activePageMergeMaps[pageIdx], rowIndex + 1, cellIndex + 1)?.master?.rowspan"
                      >{{ cell }}</td>
                    </template>
                  </tr>
                </template>
              </tbody>
            </table>
          </div>
        </div>
      </template>
      </template>
    </section>
  </section>
</template>

<style scoped>
.monthly-page {
  flex: 1;
  min-width: 0;
  padding: 18px;
  background: var(--surface);
  overflow: auto;
}

.monthly-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  padding-bottom: 16px;
  border-bottom: 1px solid var(--border);
}

.monthly-header h1 {
  margin: 0;
  color: var(--text);
  font-size: 20px;
  font-weight: 650;
}

.monthly-header p {
  margin: 6px 0 0;
  color: var(--text-3);
  font-size: 13px;
}

.watch-folder-line {
  display: flex;
  align-items: center;
  gap: 4px;
}

.header-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  justify-content: flex-end;
}

/* 状态提示条：只读，不影响任何操作。只放随状态变化的内容——
   不变的操作流程说明在标题旁的「操作流程」按钮里（pageTips.ts）。 */
.guidance-bar {
  display: flex;
  flex-direction: column;
  gap: 5px;
  margin-top: 16px;
  padding: 12px 14px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--surface-2);
}

.guidance-line {
  margin: 0;
  font-size: 13px;
  line-height: 1.6;
  color: var(--text-2);
  padding-left: 10px;
  border-left: 3px solid var(--border-strong);
}

.guidance-line.info {
  border-left-color: var(--primary);
}

.guidance-line.success {
  border-left-color: var(--success);
}

.guidance-line.warning {
  border-left-color: var(--warn);
  color: var(--text);
}


.month-overview {
  display: grid;
  grid-template-columns: minmax(300px, 0.8fr) minmax(360px, 1fr) minmax(360px, 1fr);
  gap: 12px;
  margin-top: 16px;
  padding: 14px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--surface);
}

.month-picker-block {
  display: grid;
  gap: 12px;
}

.month-picker-line {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}

.month-picker-line strong,
.primary-data-source strong,
.tax-rule-settings strong {
  color: var(--text);
  font-size: 14px;
}

.month-picker-line .el-date-editor {
  width: 168px;
}

.month-stats {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
}

.month-stats span {
  display: grid;
  gap: 4px;
  min-height: 42px;
  padding: 8px 10px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--surface-2);
}

.month-stats small {
  color: var(--text-3);
  font-size: 12px;
}

.month-stats b {
  color: var(--text);
  font-size: 18px;
  font-weight: 650;
  line-height: 1;
}

.primary-data-source {
  display: grid;
  align-content: center;
  gap: 10px;
  min-width: 0;
}

.source-tags {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.tax-rule-settings {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
  min-width: 0;
}

.tax-rule-settings p {
  margin: 6px 0 0;
  color: var(--text-3);
  font-size: 13px;
  line-height: 1.5;
}

.tax-rule-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  flex-wrap: wrap;
}

@media (max-width: 1360px) {
  .month-overview {
    grid-template-columns: 1fr;
  }

  .tax-rule-settings {
    align-items: flex-start;
  }

}

@media (max-width: 720px) {
  .month-stats {
    grid-template-columns: 1fr;
  }

  .tax-rule-settings,
  .tax-rule-actions {
    align-items: flex-start;
    justify-content: flex-start;
  }
}

.monthly-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
  max-width: none;
  margin-top: 16px;
}

@media (max-width: 960px) {
  .monthly-grid {
    grid-template-columns: 1fr;
  }
}

.file-row {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  min-height: 80px;
  padding: 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--surface);
}

.file-row .el-tag {
  align-self: flex-start;
  flex-shrink: 0;
}

.file-row.missing {
  background: var(--surface-2);
}

.file-icon {
  display: grid;
  place-items: center;
  width: 38px;
  height: 38px;
  border-radius: var(--radius);
  background: var(--primary-soft);
  color: var(--primary);
  font-size: 19px;
}

.file-main {
  display: grid;
  gap: 3px;
  min-width: 0;
  flex: 1;
}

.file-main strong {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--text);
  font-size: 14px;
}

.file-main strong span {
  color: var(--text-3);
  font-size: 12px;
  font-weight: 400;
}

.file-main > span,
.file-main small {
  overflow: hidden;
  color: var(--text-3);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.file-main > span {
  font-size: 13px;
}

.file-main small {
  font-size: 12px;
}

.process-mode-panel,
.result-panel {
  max-width: none;
  margin-top: 16px;
  padding: 14px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--surface);
}

.process-mode-panel {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 16px;
}

.process-mode-panel strong {
  color: var(--text);
  font-size: 14px;
}

:global(.monthly-payroll-confirm-box) {
  max-width: 620px;
}

:global(.payroll-confirm-summary) {
  margin-bottom: 12px;
  color: #1f2937;
  font-weight: 600;
}

:global(.payroll-confirm-table) {
  width: 100%;
  border-collapse: collapse;
  font-size: 13px;
}

:global(.payroll-confirm-table th),
:global(.payroll-confirm-table td) {
  padding: 8px 10px;
  border: 1px solid #d8dee8;
  text-align: left;
  vertical-align: top;
}

:global(.payroll-confirm-table th) {
  background: #f4f7fb;
  color: #374151;
  font-weight: 600;
}

:global(.payroll-confirm-table td) {
  color: #4b5563;
}

.result-panel {
  border-color: var(--success);
  background: var(--success-soft);
}

.result-panel.failed {
  border-color: var(--danger);
  background: var(--danger-soft);
}

.result-panel.blocked {
  border-color: #f59e0b;
  background: #fffbeb;
}

.result-panel.generated {
  background: var(--surface);
}

.result-panel.temporary-reconcile {
  background: var(--surface);
}

/* 标题行是 space-between：人员范围要跟在标题后面，不能被推到最右边和标签抢位置。 */
.result-panel.temporary-reconcile .result-title {
  justify-content: flex-start;
}

.temporary-scope {
  margin-left: auto;
  color: var(--text-2);
  font-size: 12px;
}

.temporary-table {
  margin-top: 10px;
}

/* 对不上的格子要一眼看出来，不能只靠读数字。 */
.temporary-table .cell-bad {
  color: var(--danger);
  font-weight: 600;
}

.result-title {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.result-lines {
  display: grid;
  gap: 4px;
  margin-top: 10px;
}

.result-lines p {
  margin: 0;
  color: var(--text-2);
  font-size: 13px;
}

.result-lines .warning {
  color: #b45309;
}

.result-line-tooltip-trigger {
  cursor: help;
  text-decoration: underline dotted currentColor;
  text-underline-offset: 3px;
}

:global(.payroll-diff-tooltip) {
  max-width: 560px;
}

:global(.payroll-diff-tooltip__content) {
  display: grid;
  gap: 4px;
  line-height: 1.6;
  white-space: normal;
}

.result-panel.failed .result-lines .warning {
  color: var(--danger);
}

.next-step {
  margin-top: 12px;
  padding-top: 12px;
  border-top: 1px solid var(--border);
}

.next-step strong {
  color: var(--text);
  font-size: 13px;
}

.next-step p {
  margin: 6px 0 0;
  color: var(--text-2);
  font-size: 13px;
  line-height: 1.6;
}

.next-step .el-button {
  margin-top: 10px;
}

.report-view {
  max-width: none;
  margin-top: 16px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--surface);
}

.history-panel {
  max-width: none;
  margin-top: 16px;
  padding: 14px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--surface);
}

.history-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 10px;
}

.history-head strong {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--text);
  font-size: 14px;
}

.history-panel :deep(.el-table__expand-column .cell) {
  display: none;
}

.history-panel :deep(.el-table__expanded-cell) {
  padding: 6px 10px 8px;
  background: #fbfcff;
}

.history-action-row {
  display: flex;
  align-items: center;
  gap: 12px;
  min-height: 32px;
}

.history-action-label {
  flex: 0 0 auto;
  color: var(--muted);
  font-size: 12px;
  font-weight: 600;
}

.history-actions {
  display: flex;
  align-items: center;
  flex: 1;
  flex-wrap: wrap;
  justify-content: flex-start;
  gap: 8px;
}

.history-actions .el-button {
  margin-left: 0;
}

.status-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.source-version-panel {
  margin-top: 12px;
  padding: 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: #f8fafc;
}

.source-version-panel > strong {
  display: block;
  margin-bottom: 8px;
  color: var(--text);
  font-size: 13px;
}

.source-version-list {
  display: grid;
  gap: 6px;
}

.source-version-item {
  display: grid;
  grid-template-columns: 92px minmax(160px, 1fr) 70px 110px 155px 56px;
  align-items: center;
  gap: 8px;
  min-height: 30px;
  color: var(--text-2);
  font-size: 12px;
}

.source-version-item.replaced {
  color: var(--text-3);
}

.version-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.report-toolbar {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(620px, 42%);
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  padding: 14px;
  border-bottom: 1px solid var(--border);
}

.report-toolbar > :first-child { min-width: 0; overflow-wrap: anywhere; }

.report-toolbar p,
.report-toolbar small {
  display: block;
  margin: 4px 0 0;
  color: var(--text-3);
  font-size: 12.5px;
}

.report-toolbar .reconciliation-summary {
  color: var(--success);
  font-weight: 600;
}

.report-toolbar .reconciliation-summary.failed,
.report-toolbar .reconciliation-issue {
  color: var(--danger);
}

.print-controls {
  display: grid;
  justify-items: end;
  gap: 8px;
  width: 100%;
  min-width: 0;
}

.printer-selects {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
  width: 100%;
}

.voucher-offset-controls {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
  width: 100%;
}

.report-offset-controls {
  display: grid;
  grid-template-columns: repeat(2, minmax(140px, 1fr));
  align-items: end;
  gap: 8px;
  width: 100%;
}

.print-font-control, .print-setting-hint { grid-column: 1 / -1; }
.print-setting-hint { line-height: 1.5; }
.print-profile-actions { display: flex; align-items: center; gap: 14px; grid-column: 1 / -1; }
.a4-debug-toggle { min-width: 88px; }
.salary-html-preview.show-paper-border .salary-html-preview-frame { border: 1px dashed #777; }

.a4-debug-toggle .el-switch {
  justify-self: start;
}

.print-page-range {
  display: grid;
  gap: 4px;
  width: 100%;
}

.printer-selects label,
.voucher-offset-controls label,
.report-offset-controls label,
.print-page-range {
  display: grid;
  gap: 4px;
}

.printer-selects span,
.voucher-offset-controls span,
.report-offset-controls span,
.print-page-range span {
  color: var(--text-3);
  font-size: 12px;
}

.printer-selects .el-select,
.voucher-offset-controls .el-input-number,
.report-offset-controls .el-input-number,
.report-offset-controls .el-select,
.print-page-range .el-input {
  width: 100%;
}

.print-settings-panel { width: 100%; }
.print-settings-summary { padding: 8px 0; cursor: pointer; color: var(--text-2); }
.print-settings-summary span { margin-left: 12px; font-size: 12px; color: var(--text-3); }
.print-settings-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 10px 16px; padding: 10px 0; align-items: start; }
.print-settings-grid .printer-selects,
.print-settings-grid .voucher-offset-controls,
.print-settings-grid .report-offset-controls { display: contents; }
.print-settings-grid .print-font-control { grid-column: 3; grid-row: 1; }
.print-settings-grid .print-profile-actions { grid-column: auto; flex-wrap: wrap; }
.print-settings-grid :deep(.system-print-font) { min-width: 0; width: 100%; max-width: 100%; }
.print-settings-grid :deep(.font-controls .el-select) { min-width: 0; width: auto; flex: 1; --el-component-size: 24px; }
@media (max-width: 960px) {
  .report-toolbar { grid-template-columns: 1fr; }
  .print-controls { justify-self: end; max-width: 760px; }
}
@media (max-width: 720px) {
  .print-settings-grid { grid-template-columns: 1fr; }
  .print-settings-grid .print-font-control { grid-column: auto; grid-row: auto; }
  .print-settings-summary span { display: block; margin-left: 16px; }
}

.report-tabs {
  padding: 0 14px;
}

.salary-html-preview {
  min-height: 620px;
  padding: 0 14px 18px;
}

.salary-html-preview-frame {
  display: block;
  width: 100%;
  min-height: 760px;
  border: 1px solid var(--border);
  background: #fff;
}

.salary-html-preview-state {
  display: grid;
  min-height: 320px;
  place-items: center;
  color: var(--text-3);
}

.print-page {
  width: 210mm;
  min-height: 297mm;
  margin: 0 auto 18px;
  padding-top: 18mm;
  background: #fff;
  box-sizing: border-box;
}

.print-page.a4-debug {
  outline: 1px dashed #8a8f98;
  outline-offset: -1px;
}

.print-area {
  overflow: visible;
  box-sizing: border-box;
}

.sheet-standard .print-area {
  width: 182mm;
  margin: 0 auto;
}

.sheet-wide {
  width: max-content;
  min-width: 210mm;
  min-height: auto;
  padding: 14mm 12mm;
}

.sheet-wide .print-area {
  width: max-content;
  margin: 0 auto;
}

.sheet-wide .report-table {
  width: auto;
  table-layout: auto;
  font-size: 10pt;
}

.sheet-wide .report-table th,
.sheet-wide .report-table td {
  padding: 4px 8px;
  white-space: nowrap;
  word-break: keep-all;
  overflow: visible;
}

.sheet-backpay .report-table {
  min-width: 430mm;
}

.sheet-insurance-import .report-table {
  min-width: 330mm;
}

.report-table {
  width: 100%;
  border-collapse: collapse;
  table-layout: fixed;
  font-size: 13px;
}

.report-table th,
.report-table td {
  padding: 4px 6px;
  border: 1px solid #000;
  color: #000;
  text-align: left;
  white-space: normal;
  word-break: keep-all;
  line-height: 1.18;
  overflow: hidden;
}

.report-table th {
  background: #fff;
  font-weight: 400;
  text-align: center;
}

/* Three custom-styled sheets (自动生成 / 五险一金 / 工退遗汇总):
   data area has black 1px borders; title/subtitle/unit rows stay borderless. */

/* 自动生成 — rows 1-3 (title, subtitle, 财务/预算 band) borderless;
   row 4+ (column headers + data) gets borders. */
.sheet-auto .report-table tr:nth-child(-n+3) td {
  border: 0;
}

/* 五险一金 — same pattern: rows 1-3 borderless, row 4+ borders. */
.sheet-insurance .report-table tr:nth-child(-n+3) td {
  border: 0;
}

/* 工退遗汇总 — title/unit/blank/footer borderless; sections are rendered as two stacked bands. */
.sheet-summary .report-table tr:nth-child(-n+2) td,
.sheet-summary .report-table tr:nth-child(6) td,
.sheet-summary .report-table tr:nth-child(10) td {
  border: 0;
}

/* 自动生成 — 12-column three-band layout (left summary, middle 财务会计, right 预算会计) */
.sheet-auto .print-area {
  width: 206mm;
  margin: 0 auto;
}

.sheet-auto .report-table {
  font-size: 10pt;
}

.sheet-auto .report-table td {
  padding: 1px 3px;
  vertical-align: middle;
}

.sheet-auto .report-table tr:nth-child(1) td {
  font-size: 16pt;
  font-weight: 700;
  text-align: center;
}

.sheet-auto .report-table tr:nth-child(2) td {
  font-size: 12pt;
  text-align: right;
}

.sheet-auto .report-table tr:nth-child(3) td {
  font-size: 12pt;
  text-align: center;
}

.sheet-auto .report-table tr:nth-child(4) td {
  font-size: 11pt;
  text-align: center;
}

.sheet-auto .report-table tr:nth-child(13) td:first-child {
  text-align: center;
}

.sheet-auto .report-table tr:nth-child(19) td {
  text-align: left;
}

/* 五险一金 — 7-column two-band layout */
.sheet-insurance .print-area {
  width: 182mm;
  margin: 0 auto;
}

.sheet-insurance .report-table {
  font-size: 9pt;
}

.sheet-insurance .report-table td {
  padding: 1px 4px;
  vertical-align: middle;
}

.sheet-insurance .report-table tr:nth-child(1) td {
  font-size: 16pt;
  font-weight: 700;
  text-align: center;
}

.sheet-insurance .report-table tr:nth-child(2) td {
  font-size: 12pt;
  text-align: right;
}

.sheet-insurance .report-table tr:nth-child(3) td,
.sheet-insurance .report-table tr:nth-child(4) td {
  font-size: 9pt;
  text-align: center;
}

/* 工退遗汇总 — portrait A4 summary table */
.sheet-summary {
  width: 210mm;
  min-height: 297mm;
  padding-top: 14mm;
}

.sheet-summary .print-area {
  width: 200mm;
  margin: 0 auto;
}

.sheet-summary .report-table {
  table-layout: fixed;
  font-size: 8pt;
}

.sheet-summary .report-table td {
  padding: 2px 2px;
  text-align: center;
  word-break: break-all;
  line-height: 1.12;
  vertical-align: middle;
  white-space: pre-line;
}

.sheet-summary .report-table tr:nth-child(1) td {
  font-size: 18pt;
  word-break: keep-all;
  white-space: nowrap;
}

.sheet-summary .report-table tr:nth-child(2) td {
  font-size: 9pt;
}

.sheet-summary .report-table tr:nth-child(3) td,
.sheet-summary .report-table tr:nth-child(7) td {
  font-size: 11pt;
  font-weight: 600;
  text-align: center;
  word-break: keep-all;
  white-space: nowrap;
}

.sheet-summary .report-table tr:nth-child(10) td {
  font-size: 9pt;
  word-break: keep-all;
  white-space: nowrap;
}

.sheet-summary .report-table tr:nth-child(4) td,
.sheet-summary .report-table tr:nth-child(8) td {
  font-size: 7.6pt;
  line-height: 1.08;
}

.sheet-summary .report-table tr:nth-child(5) td,
.sheet-summary .report-table tr:nth-child(9) td {
  padding: 2px 1px;
  font-size: 7.6pt;
  overflow: visible;
  white-space: nowrap;
  word-break: keep-all;
}

/* 退休房补 — 6-column simple list: title + header + data + total */
.sheet-retired-housing .print-area {
  width: 200mm;
  margin: 0 auto;
}

.sheet-retired-housing .report-table {
  font-size: 10pt;
}

.sheet-retired-housing .report-table td {
  padding: 1px 4px;
  vertical-align: middle;
  text-align: center;
}

.sheet-retired-housing .report-table tr:nth-child(1) td {
  font-size: 16pt;
  font-weight: 700;
  text-align: center;
  border: 0;
}

.sheet-retired-housing .report-table tr:nth-child(2) td {
  font-weight: 600;
  text-align: center;
}

.print-button-row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.report-title-row {
  display: flex;
  align-items: center;
  gap: 12px;
}

.voucher-table-wrap {
  width: 100%;
  max-height: 70vh;
  overflow: auto;
  padding: 12px 14px 18px;
  background: #fff;
}

.voucher-table {
  border-collapse: collapse;
  font-size: 12px;
  white-space: nowrap;
}

.voucher-table th,
.voucher-table td {
  padding: 4px 8px;
  border: 1px solid var(--border);
  color: #000;
}

.voucher-table th {
  position: sticky;
  top: 0;
  background: var(--surface-2, #f5f5f5);
  font-weight: 600;
  z-index: 1;
}

.voucher-table td.col-money {
  text-align: right;
  font-variant-numeric: tabular-nums;
}

.voucher-stack {
  display: grid;
  gap: 18px;
  background: #fff;
}

/* 套打默认字体仅作为模板回退；用户可在页面选择本机字体、字号和偏移。
   纸张尺寸与坐标保持固定，实体效果按所选针式打印机校准。 */
.voucher-stack,
.voucher-page {
  --voucher-print-font: 'DengXian', 'Microsoft YaHei', SimHei, sans-serif;
  --voucher-font-scale: 1.1;
}

.voucher-page {
  position: relative;
  width: 230mm;
  height: 132mm;
  margin: 0 auto;
  overflow: visible;
  background: #fff;
  color: #000;
  font-family: var(--voucher-print-font);
  font-size: calc(15pt * var(--voucher-font-scale, 1));
  page-break-after: always;
  --voucher-offset-x: 0mm;
  --voucher-offset-y: 0mm;
}

.voucher-item {
  position: absolute;
  display: block;
  color: #000;
  font-family: var(--voucher-print-font);
  font-size: calc(12pt * var(--voucher-font-scale, 1));
  line-height: 1.1;
  white-space: nowrap;
  overflow: visible;
  transform: translate(var(--voucher-offset-x), var(--voucher-offset-y));
}

.voucher-label {
  font-size: calc(12pt * var(--voucher-font-scale, 1));
}

.pay-method-label {
  left: 151.08mm;
  top: 3.44mm;
}

.pay-amount-label {
  left: 189.44mm;
  top: 3.18mm;
}

.pay-order-label {
  left: 151.08mm;
  top: 9.79mm;
}

.transfer-label {
  left: 151.08mm;
  top: 16.40mm;
}

.pay-order-top {
  left: 164.84mm;
  top: 10.32mm;
  width: 22.49mm;
  font-size: calc(12pt * var(--voucher-font-scale, 1));
}

.pay-amount-top {
  left: 189.44mm;
  top: 9.79mm;
  width: 22.49mm;
  font-size: calc(12pt * var(--voucher-font-scale, 1));
}

.transfer-top {
  left: 189.44mm;
  top: 16.67mm;
  width: 22.49mm;
  font-size: calc(12pt * var(--voucher-font-scale, 1));
}

.unit-name {
  left: 40.33mm;
  top: 35.22mm;
  width: 37.04mm;
}

.voucher-year {
  left: 122.80mm;
  top: 35.22mm;
  width: 9.26mm;
}

.voucher-month {
  left: 141.53mm;
  top: 35.22mm;
  width: 9.26mm;
}

.voucher-day {
  left: 155.23mm;
  top: 35.22mm;
  width: 9.26mm;
}

.amount-upper {
  left: 66.15mm;
  width: 60.85mm;
}

.amount-number {
  left: 144.65mm;
  width: 26.46mm;
}

.reimburse-upper,
.reimburse-number {
  top: 55.83mm;
}

.unpaid-upper,
.unpaid-number {
  top: 83.96mm;
}

.actual-upper,
.actual-number {
  top: 93.90mm;
}

.order-upper,
.order-number {
  top: 107.90mm;
}

.transfer-upper,
.transfer-number {
  top: 105.57mm;
}

.voucher-usage-print {
  left: 180.34mm;
  top: 70.35mm;
  width: 88mm;
  height: 59.53mm;
  font-family: var(--voucher-print-font);
  font-size: calc(10.5pt * var(--voucher-font-scale, 1));
  line-height: 1.08;
  white-space: pre-line;
  overflow: visible;
}

.voucher-total-pages {
  left: 215.34mm;
  top: 51.35mm;
  width: auto;
  font-size: calc(10.5pt * var(--voucher-font-scale, 1));
  font-family: var(--voucher-print-font);
  line-height: 1;
  z-index: 2;
}

.salary-voucher .amount-upper {
  width: 62mm;
  font-size: calc(12pt * var(--voucher-font-scale, 1));
  line-height: 1;
}

.salary-voucher .amount-number {
  font-size: calc(12pt * var(--voucher-font-scale, 1));
}

.salary-voucher .voucher-usage-print {
  font-size: 10.5pt;
  line-height: 1.18;
}

@media print {
  @page {
    size: A4 portrait;
    margin: 0;
  }

  @page voucher-slip {
    size: 230mm 132mm;
    margin: 0;
  }

  .voucher-table-wrap,
  .voucher-overflow-alert {
    display: none !important;
  }

  :global(.md-topbar),
  :global(.md-sidebar),
  .monthly-header,
  .guidance-bar,
  .month-overview,
  .monthly-grid,
  .source-version-panel,
  .process-mode-panel,
  .result-panel,
  .report-toolbar,
  .report-tabs,
  .history-panel {
    display: none !important;
  }

  .monthly-page,
  .report-view {
    padding: 0;
    border: 0;
    margin: 0;
    overflow: visible;
    background: #fff;
  }

  .report-view {
    max-width: none;
  }

  .print-page {
    width: 210mm;
    height: 297mm;
    min-height: 297mm;
    margin: 0 auto;
    display: flex;
    justify-content: center;
    align-items: flex-start;
    page-break-after: always;
  }

  /*
   * 最后一页不再强制分页，否则每次报表打印都会在末尾多吐一张全白的纸。
   * 报销凭证那条路一直有这条（.voucher-page:last-child），报表这条路漏了。
   */
  .print-page:last-child {
    page-break-after: auto;
  }

  .print-page.a4-debug {
    outline: 0 !important;
  }

  .print-page.sheet-auto,
  .print-page.sheet-insurance,
  .print-page.sheet-summary,
  .print-page.sheet-retired-housing,
  .print-page.sheet-standard {
    width: 210mm;
    height: 130mm;
    min-height: 130mm;
    max-height: 130mm;
    padding-top: 6mm;
    overflow: hidden;
  }

  /* 退休房补跟随工资表纸张：210*130 仍按 A4 送纸但只用顶部 130mm；A4 使用整页。 */
  .print-page.sheet-retired-housing.salary-paper-small {
    padding-top: 15mm;
  }

  .print-page.sheet-retired-housing.salary-paper-a4 {
    height: 297mm;
    min-height: 297mm;
    max-height: 297mm;
    padding-top: 15mm;
    padding-bottom: 10mm;
  }

  .voucher-stack {
    gap: 0;
  }

  .voucher-page {
    page: voucher-slip;
    width: 230mm;
    height: 131mm;
    overflow: hidden;
    margin: 0;
    break-inside: avoid;
    page-break-inside: avoid;
    page-break-after: always;
  }

  .voucher-page:last-child {
    page-break-after: auto;
  }

  /*
   * 打印内容宽度统一到 182mm。
   *
   * @page 的 margin 是 0，但打印机有物理不可打印区（激光机每边约 4~5mm）。
   * 原先自动生成 206mm、工退遗汇总/退休房补 200mm，居中后每边只剩 2~5mm，
   * 正好落进打不出来的边里，左右被裁；只有五险一金的 182mm（每边 14mm）能完整打出。
   *
   * 这里不改各表的设计宽度（改了会重新折行、版面全变），而是打印时等比缩放到
   * 182mm 的实际宽度：版面一模一样，只是整体小一号。
   * 缩放比 = 182 / 设计宽度，设计宽度变了这里要跟着改。
   * translateX 写在 scale 左边，位移量不被缩放，微调偏移仍是真实毫米。
   */
  .print-area {
    border: 0;
    overflow: visible;
    box-sizing: border-box;
    transform: translateX(var(--report-offset-x, 0mm)) scale(var(--report-print-scale, 1));
    transform-origin: top center;
  }

  .print-page.sheet-auto .print-area {
    --report-print-scale: 0.883; /* 182 / 206 */
  }

  .print-page.sheet-summary .print-area,
  .print-page.sheet-retired-housing .print-area {
    --report-print-scale: 0.91; /* 182 / 200 */
  }

  .report-table th,
  .report-table td {
    color: #000;
    border-color: #000;
  }
}
</style>

