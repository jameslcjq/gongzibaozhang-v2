<script setup lang="ts">
import { computed, defineAsyncComponent, onMounted, onUnmounted, ref, watch, nextTick } from 'vue'
import { ALL_PAGE_SIZE, noticeKindText, notificationStatusText } from './appShellHelpers'
import {
  getLicenseReasonText,
  getLicenseSourceText,
  useLicense,
  type LicenseDeviceInfo,
  type LicenseStatus
} from './composables/useLicense'
import {
  canOpenNotificationDetails,
  getImportLogKey,
  useImportNotifications
} from './composables/useImportNotifications'
import { useWorksheetRecords } from './composables/useWorksheetRecords'
import { ElMessage, ElMessageBox } from 'element-plus'
import { watchSyncDataRefresh } from './syncDataRefresh'
import { notifySyncDataChanged } from './syncDataRefresh'
import { createWorksheetReadGate, watchWorksheetQuery } from './worksheetQueryRefresh'
import zhCn from 'element-plus/es/locale/lang/zh-cn'
import {
  Bell,
  CircleCheck,
  CircleClose,
  Lock,
  Refresh,
  Setting,
  Tickets,
  Tools,
  User
} from '@element-plus/icons-vue'
import { setSwitchToIntegration } from './integration/insurancePushQueue'
import FieldStructureDialog from './components/FieldStructureDialog.vue'
import RecordFormDialog from './components/RecordFormDialog.vue'
import SettingsDialog from './components/SettingsDialog.vue'
import UnifiedSyncDialog from './components/UnifiedSyncDialog.vue'
import WorksheetView from './components/WorksheetView.vue'
// 重页面改为懒加载：各自只在所属模块/子页首次打开时再拉取自己的 chunk，
// 不再压进首屏主包。IntegratedPortalPage 还带着 ~520KB 的内联 pdf-lib，单独切出收益最大。
const IntegratedPortalPage = defineAsyncComponent(() => import('./components/IntegratedPortalPage.vue'))
const AnnualAdjustmentPage = defineAsyncComponent(() => import('./components/AnnualAdjustmentPage.vue'))
const TownshipAllowanceCheckPanel = defineAsyncComponent(() => import('./components/TownshipAllowanceCheckPanel.vue'))
const MonthlyPayrollPage = defineAsyncComponent(() => import('./components/MonthlyPayrollPage.vue'))
const TemporaryPayrollPage = defineAsyncComponent(() => import('./components/TemporaryPayrollPage.vue'))
const PerformancePayrollPage = defineAsyncComponent(() => import('./components/PerformancePayrollPage.vue'))
const PayrollAnnualReportPage = defineAsyncComponent(() => import('./components/PayrollAnnualReportPage.vue'))
const SalaryBriefPanel = defineAsyncComponent(() => import('./components/SalaryBriefPanel.vue'))
const HistorySalaryPage = defineAsyncComponent(() => import('./components/HistorySalaryPage.vue'))
const PersonnelBudgetCheckPage = defineAsyncComponent(() => import('./components/PersonnelBudgetCheckPage.vue'))
const BudgetPersonnelPage = defineAsyncComponent(() => import('./components/BudgetPersonnelPage.vue'))
const ArchivePage = defineAsyncComponent(() => import('./components/ArchivePage.vue'))
import { internalToolsEnabled } from './internalToolsMode'
import type {
  BudgetProjectCodeResult,
  BudgetProjectCodeTargetUnit
} from './integration/budgetProjectCodeScript'
import {
  displayWorksheetName,
  modules,
  visibleModules,
  nonWorksheetModuleKeys
} from './appModules'
import type { PermissionId } from '@shared/permissions'
import type {
  AppSummary,
  ExcelImportLog,
  ImportWatcherStatus,
  IntegratedSalaryInitializationResult,
  LookupFailureEntry,
  TownshipIdCardFillResult,
  WorkflowDefinition,
  WorkflowRunResult,
  WorkflowRunPayload,
  WorksheetField,
  WorksheetRecord,
  WorksheetRecordValue,
  WorksheetRecordsResult
} from '@shared/types'
import type { HistorySalaryPeriodSummary } from '@shared/historySalary'
import type { ArchivePayrollYearReadiness } from '@shared/archiveTypes'

const showInternalTools = internalToolsEnabled

type AuthSession = {
  authenticated: boolean
  username?: string
  displayName?: string
  roles: string[]
  permissions: PermissionId[]
}

const summary = ref<AppSummary | null>(null)
const error = ref('')
const loginUsernameStorageKey = 'salary-system:login-username'
const authSession = ref<AuthSession>({
  authenticated: false,
  roles: [],
  permissions: []
})
const authLoading = ref(false)
const isLoggedIn = computed(() => authSession.value.authenticated)
const loginForm = ref({
  username: localStorage.getItem(loginUsernameStorageKey) || 'admin',
  password: ''
})
const loginRemember = ref(true)
const licenseStatus = ref<LicenseStatus | null>(null)
const licenseDevice = ref<LicenseDeviceInfo | null>(null)
const licenseKey = ref('')
const licenseLoading = ref(false)
const appVersion = ref('dev')
const activeModuleKey = ref((visibleModules[0] ?? modules[0]).key)
const hasVisitedPayrollModule = ref(activeModuleKey.value === 'payroll')
const hasVisitedIntegrationModule = ref(activeModuleKey.value === 'integration')
const hasVisitedBudgetCheckModule = ref(activeModuleKey.value === 'budgetCheck')
const hasVisitedBudgetModule = ref(activeModuleKey.value === 'budget')
const hasVisitedArchiveModule = ref(activeModuleKey.value === 'archive')
const archiveEntryStorageKey = 'salary-system:archive-entry-enabled'
const archiveEntryEnabled = ref(localStorage.getItem(archiveEntryStorageKey) !== '0')
const archiveYearReadiness = ref<ArchivePayrollYearReadiness | null>(null)
// 工资表格大块（工资数据/乡镇/房补）共用一个 WorksheetView；
// 一体化、工资业务、工资档案这三个模块没有自己的工作表侧栏。
const showWorksheetGroup = computed(() => !nonWorksheetModuleKeys.has(activeModuleKey.value))
const hasVisitedWorksheetGroup = ref(showWorksheetGroup.value)
const selectedWorksheetId = ref('')
const salaryDataSelection = ref<'worksheet' | 'temporary'>('worksheet')
const hasTemporaryStaff = ref(false)
const hasVisitedTemporaryPayroll = ref(false)
const temporaryPayrollPageRef = ref<{
  confirmLeave: () => Promise<boolean>
  hasUnsavedChanges: boolean
} | null>(null)
let temporaryStaffLoadSequence = 0
const worksheetRecords = ref<WorksheetRecordsResult | null>(null)
const recordsLoading = ref(false)
const search = ref('')
const activeView = ref('')
const page = ref(1)
const pageSize = ref(100)

const workflows = ref<WorkflowDefinition[]>([])
const workflowRunningKey = ref('')
const importWatcher = ref<ImportWatcherStatus | null>(null)
const importWatcherLoading = ref(false)
const workflowNoticeLogs = ref<ExcelImportLog[]>([])
const archiveNoticeLogs = ref<ExcelImportLog[]>([])
const seenImportLogKeys = new Set<string>()
let importWatcherTimer: ReturnType<typeof setInterval> | undefined
let townshipSyncPrompting = false

const settingsDialogVisible = ref(false)
const unifiedSyncDialogVisible = ref(false)
const settingsInitialTab = ref('unit')
const fieldDialogVisible = ref(false)
const fieldSaving = ref(false)
const recordDialogVisible = ref(false)
const recordDialogMode = ref<'create' | 'edit'>('create')
const recordDialogInitial = ref<WorksheetRecord | undefined>(undefined)
const recordSaving = ref(false)
const editingRecordId = ref<number | null>(null)
const activeRetirementTransferRunning = ref(false)
const lookupFailureDialogVisible = ref(false)
const lookupFailureLoading = ref(false)
const lookupFailureTitle = ref('')
const lookupFailureRows = ref<LookupFailureEntry[]>([])
type PayrollSubTab =
  | 'monthly'
  | 'performance'
  | 'annualAdjustment'
  | 'township'
  | 'salaryBrief'
  | 'annualReport'
  | 'historySalary'
const payrollSubTab = ref<PayrollSubTab>('monthly')
const monthlyPayrollRefreshKey = ref(0)
const archiveScopeRefreshKey = ref(0)
let payrollUnitKey: string | undefined
const payrollUnitRevision = ref(0)
const integratedPortalPageRef = ref<{
  resolveBudgetProjectCodesFromPortal: (unit?: BudgetProjectCodeTargetUnit) => Promise<BudgetProjectCodeResult>
  initializeSalaryData: () => Promise<IntegratedSalaryInitializationResult | null>
} | null>(null)

const modulePermissionMap: Record<string, PermissionId[]> = {
  integration: ['portal.access'],
  integrated: ['payroll.view'],
  payroll: ['payroll.view'],
  budgetCheck: ['payroll.view'],
  archive: ['archive.view'],
  budget: ['payroll.view'],
  township: ['payroll.view'],
  housing: ['payroll.view'],
  lookups: ['core.read', 'payroll.view']
}

function canUsePermission(permission: PermissionId): boolean {
  const permissions = authSession.value.permissions
  return permissions.includes('system.admin') || permissions.includes(permission)
}

function canUseAnyPermission(permissions: PermissionId[]): boolean {
  return permissions.some((permission) => canUsePermission(permission))
}

function canUseModule(moduleKey: string): boolean {
  if (!isLoggedIn.value) return false
  return canUseAnyPermission(modulePermissionMap[moduleKey] ?? ['core.read'])
}

const authorizedModules = computed(() =>
  modules.filter(
    (module) =>
      !module.hidden &&
      (module.key !== 'archive' || archiveEntryEnabled.value) &&
      canUseModule(module.key)
  )
)

function setArchiveEntryEnabled(enabled: boolean): void {
  archiveEntryEnabled.value = enabled
  localStorage.setItem(archiveEntryStorageKey, enabled ? '1' : '0')
  if (!enabled && activeModuleKey.value === 'archive') {
    const fallback = authorizedModules.value[0]
    if (fallback) activeModuleKey.value = fallback.key
  }
}

const canViewSystemNotice = computed(() =>
  canUseAnyPermission(['audit.read', 'payroll.view'])
)

const activeModule = computed(
  () =>
    authorizedModules.value.find((item) => item.key === activeModuleKey.value) ??
    modules.find((item) => item.key === activeModuleKey.value && canUseModule(item.key)) ??
    authorizedModules.value[0] ??
    modules[0]
)

const isLicenseValid = computed(() => licenseStatus.value?.valid === true)
const temporaryPayrollActive = computed(() =>
  activeModuleKey.value === 'integrated' && salaryDataSelection.value === 'temporary' &&
  hasTemporaryStaff.value && isLoggedIn.value && isLicenseValid.value
)

async function confirmTemporaryPayrollLeave(): Promise<boolean> {
  if (!temporaryPayrollActive.value) return true
  return (await temporaryPayrollPageRef.value?.confirmLeave()) !== false
}

async function selectModule(moduleKey: string): Promise<boolean> {
  if (moduleKey === activeModuleKey.value) return true
  if (temporaryPayrollActive.value && !(await confirmTemporaryPayrollLeave())) return false
  salaryDataSelection.value = 'worksheet'
  activeModuleKey.value = moduleKey
  return true
}

async function selectWorksheet(worksheetId: string): Promise<void> {
  if (temporaryPayrollActive.value && !(await confirmTemporaryPayrollLeave())) return
  salaryDataSelection.value = 'worksheet'
  if (selectedWorksheetId.value === worksheetId) {
    await loadRecords()
  } else {
    selectedWorksheetId.value = worksheetId
  }
}

function selectTemporaryPayroll(): void {
  if (!hasTemporaryStaff.value || activeModuleKey.value !== 'integrated') return
  hasVisitedTemporaryPayroll.value = true
  salaryDataSelection.value = 'temporary'
}

async function loadTemporaryStaffOption(): Promise<void> {
  if (!canUsePermission('payroll.view')) return
  const sequence = ++temporaryStaffLoadSequence
  try {
    const settings = await window.salaryApi.getUnitSettings()
    if (sequence !== temporaryStaffLoadSequence || !isLoggedIn.value) return
    const unitKey = String(settings.unitImportCode || settings.unitFullName || '').trim()
    if (payrollUnitKey !== undefined && payrollUnitKey !== unitKey) payrollUnitRevision.value++
    payrollUnitKey = unitKey
    const enabled = Boolean(settings.hasTemporaryStaff)
    if (!enabled && temporaryPayrollActive.value && temporaryPayrollPageRef.value?.hasUnsavedChanges) {
      ElMessage.warning('校聘人员开关已关闭，未保存的编辑仍保留；重新开启后可以继续核对。')
    }
    hasTemporaryStaff.value = enabled
    if (!enabled) salaryDataSelection.value = 'worksheet'
  } catch (err) {
    if (sequence !== temporaryStaffLoadSequence) return
    ElMessage.error(err instanceof Error ? err.message : '读取校聘人员设置失败')
  }
}

function ensureActiveModuleAllowed() {
  const first = authorizedModules.value[0]
  if (!first) return
  if (!authorizedModules.value.some((module) => module.key === activeModuleKey.value)) {
    activeModuleKey.value = first.key
  }
}

watch(authorizedModules, ensureActiveModuleAllowed, { immediate: true })

const tablesInModule = computed(() => {
  const all = summary.value?.worksheets ?? []
  const inModule = activeModule.value.tables
  return inModule
    .map((name) => all.find((item) => item.name === name))
    .filter((item): item is NonNullable<typeof item> => Boolean(item))
})

const selectedWorksheet = computed(() =>
  summary.value?.worksheets.find((item) => item.worksheetId === selectedWorksheetId.value)
)

const payrollWorksheetNames: Partial<Record<PayrollSubTab, string>> = {
  township: '乡镇补贴'
}

const payrollWorksheetName = computed(() => payrollWorksheetNames[payrollSubTab.value])

const payrollWorksheet = computed(() =>
  summary.value?.worksheets.find((item) => item.name === payrollWorksheetName.value)
)

const importLogs = computed(() => [
  ...archiveNoticeLogs.value,
  ...workflowNoticeLogs.value,
  ...(importWatcher.value?.logs ?? [])
])

let archiveReadinessInFlight: { session: AuthSession; year: number; promise: Promise<void> } | undefined
let archiveReadinessRequestSeq = 0

function refreshArchiveYearReadiness(passive = false): Promise<void> {
  if (!isLoggedIn.value || !isLicenseValid.value || !canUsePermission('archive.view')) {
    archiveYearReadiness.value = null
    return Promise.resolve()
  }
  const session = authSession.value
  const year = new Date().getFullYear()
  if (passive && archiveReadinessInFlight?.session === session && archiveReadinessInFlight.year === year) {
    return archiveReadinessInFlight.promise
  }
  const requestSeq = ++archiveReadinessRequestSeq
  const promise = (async () => {
    try {
      const old = archiveYearReadiness.value
      const readiness = passive && old?.year === year && old.revision && !old.watcherProcessingCount && !old.watcherQueueLength
        ? await window.salaryApi.payrollArchive.checkYearReadiness(year, old.revision)
        : await window.salaryApi.payrollArchive.getYearReadiness(year)
      if (!readiness) return
      if (archiveReadinessRequestSeq === requestSeq && authSession.value === session &&
          isLoggedIn.value && isLicenseValid.value && canUsePermission('archive.view') && year === new Date().getFullYear()) {
        archiveYearReadiness.value = readiness
      }
    } catch {
      // 静默忽略，不影响主界面
    }
  })()
  const entry = { session, year, promise }
  archiveReadinessInFlight = entry
  const clear = () => { if (archiveReadinessInFlight === entry) archiveReadinessInFlight = undefined }
  void promise.then(clear, clear)
  return promise
}

async function refreshAllPayrollReadiness(passive = false): Promise<void> {
  await Promise.all([refreshImportWatcher(), refreshArchiveYearReadiness(passive)])
}

const archiveWatcherBusyCount = computed(() => {
  const r = archiveYearReadiness.value
  if (!r) return 0
  return (r.watcherProcessingCount ?? 0) + (r.watcherQueueLength ?? 0)
})

const performanceDotStatus = computed<'green' | 'orange' | 'none'>(() => {
  if (archiveWatcherBusyCount.value > 0) return 'orange'
  const r = archiveYearReadiness.value
  if (r && r.totalIssueCount > 0) return 'orange'
  const hasArchive = Boolean(r && r.batches.length > 0)
  const hasBrief = Boolean(importWatcher.value?.annualAdjustment?.salaryBriefWorkbookPath)
  return hasArchive || hasBrief ? 'green' : 'none'
})

const performanceDotTooltip = computed(() => {
  const yr = new Date().getFullYear()
  if (archiveWatcherBusyCount.value > 0) {
    return `正在后台识别「数据导入」中的照片（剩余 ${archiveWatcherBusyCount.value} 项）`
  }
  const r = archiveYearReadiness.value
  if (r && r.totalIssueCount > 0) {
    return `${yr}年已有已识别档案，其中 ${r.totalIssueCount} 条待校准`
  }
  const parts: string[] = []
  if (r && r.batches.length > 0) parts.push(`${r.batches.length} 批已识别档案（${r.totalEntryCount} 条）`)
  if (importWatcher.value?.annualAdjustment?.salaryBriefWorkbookName) {
    parts.push(`简表 ${importWatcher.value.annualAdjustment.salaryBriefWorkbookName}`)
  }
  return parts.length ? `已检测到${yr}年调资数据：${parts.join(' + ')}，若已扫齐可直接生成` : ''
})

const salaryBriefDotStatus = computed<'green' | 'orange' | 'none'>(() => {
  if (archiveWatcherBusyCount.value > 0) return 'orange'
  const r = archiveYearReadiness.value
  if (r && r.totalIssueCount > 0) return 'orange'
  const hasArchive = Boolean(r && r.batches.length > 0)
  const aa = importWatcher.value?.annualAdjustment
  const hasExcel = Boolean(aa?.salaryBriefWorkbookPath || (aa?.salaryRosterWorkbookPaths?.length ?? 0) > 0)
  return hasArchive || hasExcel ? 'green' : 'none'
})

const salaryBriefDotTooltip = computed(() => {
  const yr = new Date().getFullYear()
  if (archiveWatcherBusyCount.value > 0) {
    return `正在后台识别「数据导入」中的照片（剩余 ${archiveWatcherBusyCount.value} 项）`
  }
  const r = archiveYearReadiness.value
  if (r && r.totalIssueCount > 0) {
    return `${yr}年已有已识别档案，其中 ${r.totalIssueCount} 条待校准`
  }
  const parts: string[] = []
  if (r && r.batches.length > 0) parts.push(`${r.batches.length} 批已识别档案（${r.totalEntryCount} 条）`)
  const aa = importWatcher.value?.annualAdjustment
  if (aa?.salaryBriefWorkbookName) parts.push(`简表 ${aa.salaryBriefWorkbookName}`)
  if (aa?.salaryRosterWorkbookNames?.length) parts.push(`花名册 ${aa.salaryRosterWorkbookNames.length} 份`)
  return parts.length ? `已检测到${yr}年调资数据：${parts.join(' + ')}，若已扫齐可直接测算生成` : ''
})

function updateArchiveNotices(notices: ExcelImportLog[]): void {
  archiveNoticeLogs.value = notices
}

async function handleClearImportNotifications(): Promise<void> {
  archiveNoticeLogs.value = []
  await clearImportNotifications()
}

const importNotifications = computed(() => {
  const failed = importLogs.value.filter((log) => !log.ok)
  const succeeded = importLogs.value.filter((log) => log.ok)
  return [...failed, ...succeeded].slice(0, 12)
})

const latestImportLog = computed(() => importLogs.value[0])

const failedImportCount = computed(
  () => importLogs.value.filter((log) => !log.ok).length
)

function ensurePayrollSubTabSelection() {
  if (!payrollWorksheetName.value) return
  const worksheet = payrollWorksheet.value
  if (!worksheet) return
  if (selectedWorksheetId.value !== worksheet.worksheetId) {
    selectedWorksheetId.value = worksheet.worksheetId
    return
  }
  void loadRecords()
}

function selectPayrollSubTab(tab: PayrollSubTab) {
  const isSameTab = payrollSubTab.value === tab
  payrollSubTab.value = tab
  if (isSameTab && payrollWorksheetName.value) ensurePayrollSubTabSelection()
}

watch([payrollSubTab, () => payrollWorksheet.value?.worksheetId], () => {
  ensurePayrollSubTabSelection()
})

watch(activeModuleKey, () => {
  if (activeModuleKey.value === 'integrated' && isLoggedIn.value) {
    void loadTemporaryStaffOption()
  }
  if (activeModuleKey.value === 'payroll') {
    hasVisitedPayrollModule.value = true
    ensurePayrollSubTabSelection()
  }
  if (activeModuleKey.value === 'integration') {
    hasVisitedIntegrationModule.value = true
  }
  if (activeModuleKey.value === 'budgetCheck') {
    hasVisitedBudgetCheckModule.value = true
  }
  if (activeModuleKey.value === 'budget') {
    hasVisitedBudgetModule.value = true
  }
  if (activeModuleKey.value === 'archive') {
    hasVisitedArchiveModule.value = true
  }
  if (showWorksheetGroup.value) {
    hasVisitedWorksheetGroup.value = true
  }
  const tables = tablesInModule.value
  if (tables.length > 0 && !tables.some((item) => item.worksheetId === selectedWorksheetId.value)) {
    selectedWorksheetId.value = tables[0].worksheetId
  }
})

const defaultViewByWorksheet: Record<string, string> = {
  '在职工资': '全部'
}

// Query changes in the same Vue update must issue only one IPC read.
let recordsLoadingTimer: ReturnType<typeof setTimeout> | undefined
let recordsLoadSeq = 0
const recordsReadGate = createWorksheetReadGate()

function clearRecordsLoadingTimer() {
  if (!recordsLoadingTimer) return
  clearTimeout(recordsLoadingTimer)
  recordsLoadingTimer = undefined
}

function invalidateRecords(clear: boolean) {
  recordsLoadSeq += 1
  recordsReadGate.invalidate()
  clearRecordsLoadingTimer()
  recordsLoading.value = false
  if (clear) worksheetRecords.value = null
}

watch(selectedWorksheetId, () => {
  search.value = ''
  const name = selectedWorksheet.value?.name ?? ''
  activeView.value = selectedWorksheet.value?.views?.some((view) => view.name === '在职')
    ? '在职'
    : defaultViewByWorksheet[name] ?? ''
  page.value = 1
  sortState.value = null
})

watch([search, activeView], () => { page.value = 1 })
watch(isLicenseValid, (valid) => { if (!valid) invalidateRecords(true) })
watch(authSession, () => invalidateRecords(true))
watch([authSession, isLicenseValid], () => {
  archiveReadinessRequestSeq++
  archiveReadinessInFlight = undefined
  archiveYearReadiness.value = null
}, { flush: 'sync' })

let summaryRequest = 0
async function loadSummary() {
  const session = authSession.value
  const seq = ++summaryRequest
  const current = () => authSession.value === session && seq === summaryRequest && isLoggedIn.value && isLicenseValid.value
  try {
    const next = await window.salaryApi.getSummary()
    if (!current()) return
    summary.value = next

    if (!selectedWorksheetId.value) {
      const firstTable = tablesInModule.value[0]
      if (firstTable) selectedWorksheetId.value = firstTable.worksheetId
    }
  } catch (err) {
    if (current()) error.value = err instanceof Error ? err.message : '读取本地数据库失败'
  }
}

const sortState = ref<{ column: string; order: 'asc' | 'desc' } | null>(null)

function loadRecords(): Promise<void> {
  return requestWorksheetRecords(false)
}

function requestWorksheetRecords(passive: boolean): Promise<void> {
  if (!isLoggedIn.value || !isLicenseValid.value || !selectedWorksheetId.value || temporaryPayrollActive.value) {
    invalidateRecords(!isLoggedIn.value || !isLicenseValid.value)
    return Promise.resolve()
  }

  const session = authSession.value
  const worksheetId = selectedWorksheetId.value
  const options = {
    limit: pageSize.value,
    offset: (page.value - 1) * pageSize.value,
    search: search.value,
    view: activeView.value,
    sortColumn: sortState.value?.column,
    sortOrder: sortState.value?.order
  }
  const key = JSON.stringify([worksheetId, options])
  return recordsReadGate.start(session, key, async () => {
    // The gate starts in a microtask: authorization or selection may have changed.
    if (authSession.value !== session || !isLoggedIn.value || !isLicenseValid.value || temporaryPayrollActive.value) return
    const current = () => authSession.value === session && isLoggedIn.value && isLicenseValid.value &&
      !temporaryPayrollActive.value && selectedWorksheetId.value === worksheetId &&
      pageSize.value === options.limit && (page.value - 1) * pageSize.value === options.offset &&
      search.value === options.search && activeView.value === options.view &&
      sortState.value?.column === options.sortColumn && sortState.value?.order === options.sortOrder
    if (!current()) return
    const requestSeq = ++recordsLoadSeq
    clearRecordsLoadingTimer()
    recordsLoadingTimer = setTimeout(() => {
      if (recordsLoadSeq === requestSeq && current()) recordsLoading.value = true
    }, 150)

    try {
      const nextRecords = await window.salaryApi.listWorksheetRecords(worksheetId, options)
      if (recordsLoadSeq === requestSeq && current()) worksheetRecords.value = nextRecords
    } catch (err) {
      if (recordsLoadSeq === requestSeq && current()) {
        ElMessage.error(err instanceof Error ? err.message : '读取记录失败')
        worksheetRecords.value = null
      }
    } finally {
      if (recordsLoadSeq === requestSeq) {
        clearRecordsLoadingTimer()
        recordsLoading.value = false
      }
    }
  }, passive)
}

const worksheetQueryVisible = computed(() => showWorksheetGroup.value ||
  (activeModuleKey.value === 'payroll' && Boolean(payrollWorksheetName.value)))
watchWorksheetQuery(
  [selectedWorksheetId, search, activeView, page, pageSize, sortState, isLicenseValid, authSession, temporaryPayrollActive, worksheetQueryVisible],
  () => {
    if (worksheetQueryVisible.value) return requestWorksheetRecords(true)
    invalidateRecords(false)
  }
)
watchSyncDataRefresh(
  () => showWorksheetGroup.value && Boolean(selectedWorksheetId.value) && isLicenseValid.value,
  async () => {
    await loadSummary()
    await loadRecords()
  },
  (err) => ElMessage.error(err instanceof Error ? err.message : '同步后刷新工作表失败')
)

watchSyncDataRefresh(
  () => isLoggedIn.value && isLicenseValid.value,
  async () => {
    await Promise.all([loadTemporaryStaffOption(), refreshArchiveYearReadiness()])
  },
  (err) => ElMessage.error(err instanceof Error ? err.message : '同步后刷新校聘人员设置失败')
)

function onSortChange(value: { column: string; order: 'asc' | 'desc' } | null) {
  sortState.value = value
  page.value = 1
}

function onPageSizeChange(value: number) {
  pageSize.value = value
  page.value = 1
}

async function loadWorkflows() {
  const session = authSession.value
  const next = await window.salaryApi.listWorkflows()
  if (authSession.value === session && isLoggedIn.value && isLicenseValid.value) workflows.value = next
}

async function saveFields(fields: WorksheetField[]) {
  if (!selectedWorksheetId.value) return
  fieldSaving.value = true
  try {
    summary.value = await window.salaryApi.saveWorksheetFields(selectedWorksheetId.value, fields)
    ElMessage.success('字段结构已保存')
    fieldDialogVisible.value = false
    await loadRecords()
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '保存字段结构失败')
  } finally {
    fieldSaving.value = false
  }
}

const portalAutomationRefreshKey = ref(0)

const {
  refreshImportWatcher,
  openImportWatcherFolder,
  clearImportNotifications,
  pushWorkflowNotice,
  showLookupFailureDetails,
  showAllLookupFailures
} = useImportNotifications({
  canUsePermission,
  importWatcher,
  importWatcherLoading,
  workflowNoticeLogs,
  seenImportLogKeys,
  monthlyPayrollRefreshKey,
  portalAutomationRefreshKey,
  lookupFailureDialogVisible,
  lookupFailureLoading,
  lookupFailureTitle,
  lookupFailureRows,
  loadRecords,
  handleImportedWorksheetName
})

async function runWorkflow(workflowKey: string, payload?: WorkflowRunPayload) {
  const effectivePayload = payload

  workflowRunningKey.value = workflowKey
  try {
    const result = await window.salaryApi.runWorkflow(workflowKey, effectivePayload)
    pushWorkflowNotice(result)
    if (result.ok && result.warnings.length === 0) {
      ElMessage.success(`${result.workflowName}执行完成，影响 ${result.affectedRows} 行`)
    }
    monthlyPayrollRefreshKey.value += 1
    await loadRecords()
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '工作流执行失败')
  } finally {
    workflowRunningKey.value = ''
  }
}

const {
  openCreateDialog,
  changeView,
  openEditDialog,
  notifyLocalSalaryWorksheetChanged,
  onWorksheetRefresh,
  submitRecord,
  deleteRecord,
  deleteRecords,
  batchUpdateRecords,
  retireActiveEmployee,
  clearCurrentWorksheet,
  exportCurrentWorksheet
} = useWorksheetRecords({
  selectedWorksheet,
  selectedWorksheetId,
  activeView,
  recordDialogMode,
  recordDialogInitial,
  editingRecordId,
  recordDialogVisible,
  recordSaving,
  activeRetirementTransferRunning,
  monthlyPayrollRefreshKey,
  displayWorksheetName,
  loadRecords
})

async function handleImportedWorksheetName(worksheetName?: string) {
  if (worksheetName === '乡镇补贴') {
    await handleTownshipImported()
  }
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

async function handleTownshipImported() {
  if (townshipSyncPrompting) return
  townshipSyncPrompting = true
  try {
    const fillResult = await window.salaryApi.fillTownshipIdCardsByHrName()
    if (fillResult.updatedRows > 0) {
      ElMessage.success(`已根据在职/退休工资补全乡镇补贴身份证号：${fillResult.updatedRows} 条`)
      notifyLocalSalaryWorksheetChanged()
      await loadRecords()
    }
    if (fillResult.issues.length > 0) {
      await ElMessageBox.alert(buildTownshipNameIssueMessage(fillResult), '乡镇补贴身份证号提醒', {
        type: 'warning',
        confirmButtonText: '知道了',
        dangerouslyUseHTMLString: true
      })
    }
  } catch (error) {
    if (error === 'cancel' || error === 'close') return
    ElMessage.error(error instanceof Error ? error.message : '乡镇补贴身份证号补全失败')
  } finally {
    townshipSyncPrompting = false
  }
}

const {
  bootstrapLicense,
  claimTrialFromSavedUnitSettings,
  checkLicenseOnline,
  exportLicenseMachineRequest,
  importOfflineLicense
} = useLicense({
  isLoggedIn,
  licenseLoading,
  licenseKey,
  licenseStatus,
  licenseDevice,
  openSettings
})

function clearSignedOutState() {
  licenseStatus.value = null
  licenseDevice.value = null
  licenseKey.value = ''
  summary.value = null
  worksheetRecords.value = null
  workflows.value = []
  workflowNoticeLogs.value = []
  archiveNoticeLogs.value = []
  archiveYearReadiness.value = null
  importWatcher.value = null
  temporaryStaffLoadSequence += 1
  hasTemporaryStaff.value = false
  hasVisitedTemporaryPayroll.value = false
  salaryDataSelection.value = 'worksheet'
}

function startBackgroundTimers() {
  if (!importWatcherTimer) {
    importWatcherTimer = setInterval(() => {
      if (!isLoggedIn.value || document.visibilityState === 'hidden') return
      if (!importWatcherLoading.value) void refreshImportWatcher()
      void refreshArchiveYearReadiness(true)
    }, 5000)
  }
}

function stopBackgroundTimers() {
  if (importWatcherTimer) {
    clearInterval(importWatcherTimer)
    importWatcherTimer = undefined
  }
}

async function bootstrapSignedInApp() {
  if (!isLoggedIn.value) return
  ensureActiveModuleAllowed()
  await bootstrapLicense()
}

watch([isLoggedIn, isLicenseValid], ([loggedIn, valid]) => {
  if (!loggedIn || !valid) {
    stopBackgroundTimers()
    return
  }
  const session = authSession.value
  startBackgroundTimers()
  // License activation also triggers watchSyncDataRefresh for staff and archive status.
  void loadWorkflows().catch(() => {
    if (authSession.value === session) ElMessage.warning('工作流列表暂时不可用')
  })
  void refreshImportWatcher()
  void loadSummary()
})

async function bootstrapAuth() {
  try {
    authSession.value = await window.salaryApi.authGetSession()
    if (authSession.value.authenticated) {
      void bootstrapSignedInApp()
    }
  } catch {
    authSession.value = { authenticated: false, roles: [], permissions: [] }
  }
}

async function handleLogin() {
  const username = loginForm.value.username.trim()
  const password = loginForm.value.password
  if (!username || !password) {
    ElMessage.warning('请输入用户名和密码')
    return
  }
  authLoading.value = true
  try {
    authSession.value = await window.salaryApi.authLogin(username, password, loginRemember.value)
    loginForm.value.password = ''
    if (loginRemember.value) {
      localStorage.setItem(loginUsernameStorageKey, username)
    } else {
      localStorage.removeItem(loginUsernameStorageKey)
    }
    ElMessage.success('登录成功')
    await bootstrapSignedInApp()
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '登录失败')
  } finally {
    authLoading.value = false
  }
}

async function handleLogout() {
  if (!(await confirmTemporaryPayrollLeave())) return
  try {
    authSession.value = await window.salaryApi.authLogout()
  } catch {
    authSession.value = { authenticated: false, roles: [], permissions: [] }
  }
  stopBackgroundTimers()
  clearSignedOutState()
  ElMessage.success('已退出登录')
}

async function loadAppVersion() {
  try {
    appVersion.value = await window.salaryApi.getAppVersion()
  } catch {
    appVersion.value = 'dev'
  }
}

function buildTownshipNameIssueMessage(result: TownshipIdCardFillResult): string {
  const rows = result.issues.slice(0, 30).map((issue) => {
    const reason =
      issue.reason === 'duplicate'
        ? `${displayWorksheetName('在职工资')}/${displayWorksheetName('退休工资')}中有 ${issue.matchedCount} 个同名不同证件号`
        : `${displayWorksheetName('在职工资')}/${displayWorksheetName('退休工资')}中未查到`
    return `<li>${escapeHtml(issue.name || `第 ${issue.rowId} 行`)}：${escapeHtml(reason)}</li>`
  })
  const more = result.issues.length > 30 ? `<p>仅显示前 30 条，另有 ${result.issues.length - 30} 条未展示。</p>` : ''
  return [
    `<p>身份证号已自动更新 ${result.updatedRows} 条；查不到 ${result.notFoundRows} 条，重名 ${result.duplicateRows} 条，已有不同身份证号 ${result.conflictRows} 条。</p>`,
    `<ul style="max-height: 280px; overflow: auto; padding-left: 18px; margin: 8px 0;">${rows.join('')}</ul>`,
    more
  ].join('')
}

async function onSettingsChanged() {
  archiveReadinessRequestSeq++
  archiveYearReadiness.value = null
  archiveScopeRefreshKey.value += 1
  await refreshImportWatcher()
  monthlyPayrollRefreshKey.value += 1
  await bootstrapLicense()
  if (licenseStatus.value?.valid) {
    await loadTemporaryStaffOption()
    await loadRecords()
  }
  notifySyncDataChanged()
}

async function openSettingsWorksheet(name: string) {
  const worksheet = summary.value?.worksheets.find((item) => item.name === name)
  if (!worksheet) {
    ElMessage.error(`未找到工作表：${name}`)
    return
  }
  if (!(await confirmTemporaryPayrollLeave())) return
  salaryDataSelection.value = 'worksheet'
  activeModuleKey.value = 'lookups'
  selectedWorksheetId.value = worksheet.worksheetId
  settingsDialogVisible.value = false
}

async function openSettings(initialTab = 'unit'): Promise<void> {
  if (!(await confirmTemporaryPayrollLeave())) return
  settingsInitialTab.value = initialTab === 'automation' && !showInternalTools.value ? 'unit' : initialTab
  settingsDialogVisible.value = true
}

async function openIntegrationModule(): Promise<boolean> {
  if (!(await selectModule('integration'))) return false
  hasVisitedIntegrationModule.value = true
  return true
}

async function resolveBudgetProjectCodesFromPortal(
  unit?: BudgetProjectCodeTargetUnit
): Promise<BudgetProjectCodeResult> {
  if (!(await openIntegrationModule())) return { ok: false, message: '已取消切换到一体化系统。' }
  await nextTick()
  const page = integratedPortalPageRef.value
  if (!page) {
    return { ok: false, message: '一体化系统页面尚未加载，请稍后再试' }
  }
  return page.resolveBudgetProjectCodesFromPortal(unit)
}

async function initializeIntegratedSalaryFromPortal(): Promise<void> {
  if (!(await openIntegrationModule())) return
  await nextTick()
  const page = integratedPortalPageRef.value
  if (!page) {
    ElMessage.warning('一体化系统页面尚未加载，请稍后再试')
    return
  }
  const result = await page.initializeSalaryData()
  if (!result) return

  activeModuleKey.value = 'integrated'
  hasVisitedWorksheetGroup.value = true
  await loadSummary()
  const activeSalary = summary.value?.worksheets.find((item) => item.name === '在职工资')
  if (activeSalary) selectedWorksheetId.value = activeSalary.worksheetId
  notifyLocalSalaryWorksheetChanged()
  await loadRecords()
}

const worksheetOptions = computed(() =>
  (summary.value?.worksheets ?? []).map((item) => ({
    worksheetId: item.worksheetId,
    name: displayWorksheetName(item.name)
  }))
)

onMounted(() => {
  void loadAppVersion()
  void bootstrapAuth()
  // 注册"切换到一体化系统"回调，供 MonthlyPayrollPage 推送队列跳转用
  setSwitchToIntegration(() => {
    openIntegrationModule()
  })
})

onUnmounted(() => {
  setSwitchToIntegration(null)
  if (importWatcherTimer) clearInterval(importWatcherTimer)
  invalidateRecords(true)
})

</script>

<template>
  <el-config-provider :locale="zhCn">
  <section v-if="!isLoggedIn" class="login-container">
    <div class="login-card">
      <div class="login-header">
        <div class="login-mark">报</div>
        <h1>工资报账系统</h1>
        <p>工资业务、报账业务与一体化执行工作台</p>
      </div>

      <el-form :model="loginForm" label-position="top" autocomplete="on" @submit.prevent="handleLogin">
        <el-form-item label="用户名">
          <el-input
            v-model="loginForm.username"
            :prefix-icon="User"
            name="username"
            autocomplete="username"
            placeholder="请输入用户名"
          />
        </el-form-item>
        <el-form-item label="密码">
          <el-input
            v-model="loginForm.password"
            :prefix-icon="Lock"
            type="password"
            name="password"
            autocomplete="current-password"
            placeholder="请输入密码"
            show-password
            @keyup.enter="handleLogin"
          />
        </el-form-item>
        <el-checkbox v-model="loginRemember" class="login-remember">记住登录（下次免输入）</el-checkbox>
        <el-button type="primary" native-type="submit" class="login-button" :loading="authLoading">
          立即登录
        </el-button>
      </el-form>

      <div class="login-footer">
        <p>版本: v{{ appVersion }}</p>
        <p>© 2026 老九 版权所有</p>
        <p>授权单位内部使用</p>
      </div>
    </div>
  </section>

  <div v-else-if="isLicenseValid" class="md-shell">
    <header class="md-topbar">
      <div class="md-brand">
        <div class="md-brand-mark">报</div>
        <div class="md-brand-text">
          <strong>工资报账系统</strong>
          <small>统一桌面版</small>
        </div>
      </div>

      <nav class="md-modules">
        <button
          v-for="module in authorizedModules"
          :key="module.key"
          class="md-module-tab"
          :class="{ active: activeModuleKey === module.key }"
          @click="selectModule(module.key)"
        >
          {{ module.label }}
        </button>
      </nav>

      <div class="md-topbar-actions">
        <span class="md-current-user">{{ authSession.displayName || authSession.username }}</span>
        <span class="md-copyright">© 2026 老九 版权所有</span>
        <el-popover
          v-if="canViewSystemNotice"
          placement="bottom-end"
          width="420"
          trigger="click"
          popper-class="import-notice-popover"
        >
          <template #reference>
            <button class="md-import-notice" :class="{ failed: failedImportCount > 0 }">
              <el-badge :value="failedImportCount || ''" :hidden="failedImportCount === 0" type="danger">
                <el-icon><Bell /></el-icon>
              </el-badge>
              <span v-if="failedImportCount > 0" class="md-import-notice-text">
                {{ failedImportCount }} 个提醒
              </span>
              <span v-else-if="latestImportLog" class="md-import-notice-text">
                {{ noticeKindText(latestImportLog) }}
              </span>
              <span v-else class="md-import-notice-text">系统通知</span>
            </button>
          </template>

          <div class="md-import-popover">
            <div class="md-import-popover-title">
              <strong>系统通知</strong>
              <small v-if="failedImportCount > 0">提醒优先显示</small>
              <button
                class="md-import-clear"
                @click="showAllLookupFailures"
              >
                全部失败日志
              </button>
              <button
                class="md-import-clear"
                :disabled="importNotifications.length === 0"
                @click="handleClearImportNotifications"
              >
                清空
              </button>
            </div>
            <div v-if="importNotifications.length" class="md-import-popover-list">
              <div
                v-for="log in importNotifications"
                :key="getImportLogKey(log)"
                class="md-import-popover-item"
                :class="{ failed: !log.ok, clickable: canOpenNotificationDetails(log) }"
                @click="canOpenNotificationDetails(log) && showLookupFailureDetails(log)"
              >
                <el-icon>
                  <CircleCheck v-if="log.ok" />
                  <CircleClose v-else />
                </el-icon>
                <div>
                  <strong>
                    {{ notificationStatusText(log) }} · {{ log.fileName }}
                    <span v-if="canOpenNotificationDetails(log)" class="md-import-hint">点击查看详情</span>
                  </strong>
                  <span>{{ log.message || (log.ok ? `导入 ${log.importedRows} 行` : '导入失败') }}</span>
                </div>
              </div>
            </div>
            <div v-else class="md-import-popover-empty">暂无系统通知</div>
          </div>
        </el-popover>
        <el-tooltip
          v-if="canUseAnyPermission(['core.write', 'system.admin'])"
          content="两台客户端统一同步"
          placement="bottom"
        >
          <button class="md-tool-btn" @click="unifiedSyncDialogVisible = true">
            <el-icon><Refresh /></el-icon>
            <span>同步数据</span>
          </button>
        </el-tooltip>
        <el-tooltip v-if="showInternalTools && canUsePermission('automation.record')" content="一体化 Key 采集" placement="bottom">
          <button class="md-tool-btn" @click="openSettings('automation')">
            <el-icon><Tools /></el-icon>
            <span>采集助手</span>
          </button>
        </el-tooltip>
        <el-tooltip
          v-if="!archiveEntryEnabled && canUsePermission('archive.view')"
          content="重新启用工资档案入口"
          placement="bottom"
        >
          <button class="md-icon-btn" @click="setArchiveEntryEnabled(true)">
            <el-icon><Tickets /></el-icon>
          </button>
        </el-tooltip>
        <el-tooltip v-if="canUseAnyPermission(['core.write', 'core.backup'])" content="设置 / 备份" placement="bottom">
          <button class="md-icon-btn" @click="openSettings()">
            <el-icon><Setting /></el-icon>
          </button>
        </el-tooltip>
      </div>
    </header>

    <div class="md-main">
      <IntegratedPortalPage
        ref="integratedPortalPageRef"
        v-if="hasVisitedIntegrationModule"
        v-show="activeModuleKey === 'integration'"
        :active="activeModuleKey === 'integration'"
        :refresh-key="monthlyPayrollRefreshKey + portalAutomationRefreshKey"
      />

      <PersonnelBudgetCheckPage
        v-if="hasVisitedBudgetCheckModule"
        v-show="activeModuleKey === 'budgetCheck'"
        :active="activeModuleKey === 'budgetCheck'"
      />

      <BudgetPersonnelPage
        v-if="hasVisitedBudgetModule"
        v-show="activeModuleKey === 'budget'"
        :active="activeModuleKey === 'budget'"
      />

      <ArchivePage
        v-if="hasVisitedArchiveModule && archiveEntryEnabled"
        v-show="activeModuleKey === 'archive'"
        :active="activeModuleKey === 'archive'"
        :permissions="authSession.permissions"
        :refresh-key="archiveScopeRefreshKey"
        @disable-entry="setArchiveEntryEnabled(false)"
        @archive-notices="updateArchiveNotices"
      />

      <template v-if="hasVisitedPayrollModule">
        <aside v-show="activeModuleKey === 'payroll'" class="md-sidebar">
          <div class="md-sidebar-list">
            <div
              class="md-sidebar-item"
              :class="{ active: payrollSubTab === 'monthly' }"
              @click="selectPayrollSubTab('monthly')"
            >
              <el-icon><Tickets /></el-icon>
              <span>工资报账</span>
            </div>
            <div
              class="md-sidebar-item"
              :class="{ active: payrollSubTab === 'performance' }"
              :title="performanceDotTooltip || undefined"
              @click="selectPayrollSubTab('performance')"
            >
              <el-icon><Tickets /></el-icon>
              <span>绩效工资</span>
              <span
                v-if="performanceDotStatus !== 'none'"
                class="md-ready-dot"
                :class="`is-${performanceDotStatus}`"
              />
            </div>
            <div
              class="md-sidebar-item"
              :class="{ active: payrollSubTab === 'annualAdjustment' }"
              @click="selectPayrollSubTab('annualAdjustment')"
            >
              <el-icon><Tickets /></el-icon>
              <span>社保个税</span>
            </div>
            <div
              class="md-sidebar-item"
              :class="{ active: payrollSubTab === 'township' }"
              @click="selectPayrollSubTab('township')"
            >
              <el-icon><Tickets /></el-icon>
              <span>乡镇补贴</span>
            </div>
            <div
              class="md-sidebar-item"
              :class="{ active: payrollSubTab === 'salaryBrief' }"
              :title="salaryBriefDotTooltip || undefined"
              @click="selectPayrollSubTab('salaryBrief')"
            >
              <el-icon><Tickets /></el-icon>
              <span>年度调资</span>
              <span
                v-if="salaryBriefDotStatus !== 'none'"
                class="md-ready-dot"
                :class="`is-${salaryBriefDotStatus}`"
              />
            </div>
            <div
              class="md-sidebar-item"
              :class="{ active: payrollSubTab === 'annualReport' }"
              @click="selectPayrollSubTab('annualReport')"
            >
              <el-icon><Tickets /></el-icon>
              <span>工资年报</span>
            </div>
            <div class="md-sidebar-spacer" aria-hidden="true"></div>
            <div
              class="md-sidebar-item"
              :class="{ active: payrollSubTab === 'historySalary' }"
              @click="selectPayrollSubTab('historySalary')"
            >
              <el-icon><Tickets /></el-icon>
              <span>历史工资信息表</span>
            </div>
          </div>
        </aside>
        <main v-show="activeModuleKey === 'payroll'" class="md-content">
          <MonthlyPayrollPage
            v-show="payrollSubTab === 'monthly'"
            :import-watcher="importWatcher"
            :loading="importWatcherLoading"
            :refresh-key="monthlyPayrollRefreshKey"
            @refresh="refreshImportWatcher"
            @workflow-notice="pushWorkflowNotice"
          />
          <PerformancePayrollPage
            v-if="payrollSubTab === 'performance'"
            :active="activeModuleKey === 'payroll'"
            :key="payrollUnitRevision"
            :import-watcher="importWatcher"
            :year-readiness="archiveYearReadiness"
            @refresh-sources="refreshAllPayrollReadiness"
            @open-import-folder="openImportWatcherFolder"
          />
          <section v-if="payrollSubTab === 'salaryBrief'" class="md-salary-brief-page">
            <SalaryBriefPanel
              :active="activeModuleKey === 'payroll'"
              :key="payrollUnitRevision"
              :import-watcher="importWatcher"
              :year-readiness="archiveYearReadiness"
              @changed="onWorksheetRefresh"
              @refresh-sources="refreshAllPayrollReadiness"
              @open-import-folder="openImportWatcherFolder"
            />
          </section>
          <PayrollAnnualReportPage v-if="payrollSubTab === 'annualReport'" />
          <HistorySalaryPage
            v-if="payrollSubTab === 'historySalary'"
            :can-view-archive="archiveEntryEnabled && canUsePermission('archive.view')"
          />
          <AnnualAdjustmentPage
            v-if="payrollSubTab === 'annualAdjustment'"
            :import-watcher="importWatcher"
            :loading="importWatcherLoading"
            @refresh="refreshImportWatcher"
            @open-folder="openImportWatcherFolder"
          />
          <template v-if="payrollWorksheetName">
            <el-alert
              v-if="error"
              type="error"
              :title="error"
              show-icon
              :closable="false"
              style="margin: 12px 16px"
            />

            <TownshipAllowanceCheckPanel
              v-if="payrollSubTab === 'township'"
              :refresh-key="monthlyPayrollRefreshKey"
              @changed="onWorksheetRefresh"
            />

            <WorksheetView
              v-if="payrollWorksheet"
              :worksheet="payrollWorksheet"
              :display-name="displayWorksheetName(payrollWorksheet.name)"
              :records="worksheetRecords"
              :records-loading="recordsLoading"
              :empty-hint="payrollSubTab === 'township' ? '将所有人员的乡镇工作补贴审批表放入数据导入文件夹' : undefined"
              :page="page"
              :page-size="pageSize"
              :all-page-size="ALL_PAGE_SIZE"
              :search="search"
              :active-view="activeView"
              :workflows="workflows"
              :workflow-running-key="workflowRunningKey"
              @create="openCreateDialog"
              @edit="openEditDialog"
              @delete="deleteRecord"
              @delete-many="deleteRecords"
              @batch-update="batchUpdateRecords"
              @retire-active="retireActiveEmployee"
              @clear="clearCurrentWorksheet"
              @export="exportCurrentWorksheet"
              @refresh="onWorksheetRefresh"
              @page-change="(value) => (page = value)"
              @search-change="(value) => (search = value)"
              @view-change="changeView"
              @sort-change="onSortChange"
              @page-size-change="onPageSizeChange"
              @show-fields="fieldDialogVisible = true"
              @run-workflow="runWorkflow"
            />

            <div v-else class="md-empty-main">
              <strong>{{ payrollWorksheetName }}工作表未初始化</strong>
              <span>请先检查本地数据初始化状态。</span>
            </div>
          </template>
        </main>
      </template>

      <template v-if="hasVisitedWorksheetGroup">
        <aside v-show="showWorksheetGroup" class="md-sidebar">
          <div class="md-sidebar-list">
            <div
              v-for="table in tablesInModule"
              :key="table.worksheetId"
              class="md-sidebar-item"
              :class="{ active: !temporaryPayrollActive && selectedWorksheetId === table.worksheetId }"
              @click="selectWorksheet(table.worksheetId)"
            >
              <el-icon><Tickets /></el-icon>
              <span>{{ displayWorksheetName(table.name) }}</span>
            </div>
            <div v-if="activeModuleKey === 'integrated' && hasTemporaryStaff" class="md-sidebar-spacer md-temporary-spacer" aria-hidden="true"></div>
            <div
              v-if="activeModuleKey === 'integrated' && hasTemporaryStaff"
              class="md-sidebar-item" :class="{ active: temporaryPayrollActive }"
              data-testid="temporary-payroll-navigation" @click="selectTemporaryPayroll"
            >
              <el-icon><Tickets /></el-icon>
              <span>校聘工资</span>
            </div>
            <div v-if="tablesInModule.length === 0 && !(activeModuleKey === 'integrated' && hasTemporaryStaff)" class="md-sidebar-empty">本模块暂无工作表</div>
          </div>
        </aside>

        <main v-show="showWorksheetGroup" class="md-content">
          <el-alert
            v-if="error"
            type="error"
            :title="error"
            show-icon
            :closable="false"
            style="margin: 12px 16px"
          />

          <TemporaryPayrollPage
            v-if="hasVisitedTemporaryPayroll"
            v-show="temporaryPayrollActive"
            ref="temporaryPayrollPageRef"
            :active="temporaryPayrollActive"
            :can-edit="canUsePermission('payroll.edit')"
            :can-export="canUsePermission('payroll.export')"
            :import-watcher="importWatcher"
            :refresh-key="monthlyPayrollRefreshKey"
            @changed="monthlyPayrollRefreshKey += 1"
          />
          <WorksheetView
            v-if="selectedWorksheet && !temporaryPayrollActive"
            :worksheet="selectedWorksheet"
            :display-name="displayWorksheetName(selectedWorksheet.name)"
            :records="worksheetRecords"
            :records-loading="recordsLoading"
            :page="page"
            :page-size="pageSize"
            :all-page-size="ALL_PAGE_SIZE"
            :search="search"
            :active-view="activeView"
            :workflows="workflows"
            :workflow-running-key="workflowRunningKey"
            @create="openCreateDialog"
            @edit="openEditDialog"
            @delete="deleteRecord"
            @delete-many="deleteRecords"
            @batch-update="batchUpdateRecords"
            @retire-active="retireActiveEmployee"
            @clear="clearCurrentWorksheet"
            @export="exportCurrentWorksheet"
            @refresh="loadRecords"
            @page-change="(value) => (page = value)"
            @search-change="(value) => (search = value)"
            @view-change="changeView"
            @sort-change="onSortChange"
            @page-size-change="onPageSizeChange"
            @show-fields="fieldDialogVisible = true"
            @run-workflow="runWorkflow"
            @initialize-integrated-salary="initializeIntegratedSalaryFromPortal"
          />

          <div v-if="!selectedWorksheet && !temporaryPayrollActive" class="md-empty-main">
            <strong>选择左侧工作表</strong>
          </div>
        </main>
      </template>
    </div>

    <RecordFormDialog
      v-if="selectedWorksheet"
      v-model="recordDialogVisible"
      :worksheet-name="displayWorksheetName(selectedWorksheet.name)"
      :fields="selectedWorksheet.fields"
      :initial-values="recordDialogInitial"
      :mode="recordDialogMode"
      :saving="recordSaving"
      @submit="submitRecord"
    />

    <FieldStructureDialog
      v-if="selectedWorksheet"
      v-model="fieldDialogVisible"
      :worksheet-name="displayWorksheetName(selectedWorksheet.name)"
      :fields="selectedWorksheet.fields"
      :saving="fieldSaving"
      @save="saveFields"
    />

    <el-dialog v-model="lookupFailureDialogVisible" :title="lookupFailureTitle" width="980px">
      <el-table
        v-loading="lookupFailureLoading"
        :data="lookupFailureRows"
        border
        stripe
        height="420"
        size="small"
      >
        <el-table-column prop="createdAt" label="时间" width="170" />
        <el-table-column prop="worksheet" label="来源表" width="130" />
        <el-table-column prop="idCard" label="证件号码" width="190" />
        <el-table-column prop="name" label="姓名" width="110" />
        <el-table-column prop="lookupTable" label="查询表" width="130" />
        <el-table-column prop="lookupKey" label="查询键" width="110" />
        <el-table-column prop="reason" label="原因" min-width="260" show-overflow-tooltip />
      </el-table>
      <template #footer>
        <el-button type="primary" @click="lookupFailureDialogVisible = false">关闭</el-button>
      </template>
    </el-dialog>

  </div>

  <section v-else class="login-container license-gate">
    <div class="login-card license-card">
      <div class="login-header">
        <div class="login-mark">资</div>
        <h1>授权校验</h1>
        <p>当前电脑需要有效授权后才能进入业务模块</p>
      </div>

      <el-alert
        class="license-alert"
        :type="licenseStatus?.reason === 'network_error' ? 'warning' : 'error'"
        :title="getLicenseReasonText(licenseStatus)"
        show-icon
        :closable="false"
      />

      <el-form label-position="top" @submit.prevent="checkLicenseOnline">
        <el-form-item label="授权码">
          <el-input
            v-model="licenseKey"
            placeholder="请输入授权码"
            clearable
            @keyup.enter="checkLicenseOnline"
          />
        </el-form-item>

        <div class="license-actions">
          <el-button type="primary" :loading="licenseLoading" native-type="submit">
            在线校验
          </el-button>
          <el-button :loading="licenseLoading" @click="importOfflineLicense">
            导入离线授权
          </el-button>
          <el-button :loading="licenseLoading" @click="exportLicenseMachineRequest">
            导出机器码
          </el-button>
          <el-button :loading="licenseLoading" @click="claimTrialFromSavedUnitSettings(true)">
            自动开通试用
          </el-button>
          <el-button @click="openSettings()">
            单位设置
          </el-button>
          <el-button @click="handleLogout">
            退出登录
          </el-button>
        </div>
      </el-form>

      <div class="license-meta">
        <span>校验来源：{{ getLicenseSourceText(licenseStatus?.source) }}</span>
        <span v-if="licenseStatus?.customer_name">授权单位：{{ licenseStatus.customer_name }}</span>
        <span v-if="licenseStatus?.expires_at">到期日期：{{ licenseStatus.expires_at }}</span>
        <span v-if="licenseDevice?.device_id">机器码：{{ licenseDevice.device_id }}</span>
      </div>
    </div>
  </section>

  <SettingsDialog
    v-if="isLoggedIn"
    v-model="settingsDialogVisible"
    :database-path="summary?.databasePath ?? ''"
    :initial-tab="settingsInitialTab"
    :license-valid="Boolean(licenseStatus?.valid)"
    :resolve-budget-project-codes="resolveBudgetProjectCodesFromPortal"
    @changed="onSettingsChanged"
    @open-worksheet="openSettingsWorksheet"
  />
  <UnifiedSyncDialog
    v-if="isLoggedIn"
    v-model="unifiedSyncDialogVisible"
  />
  </el-config-provider>
</template>

<style scoped>
.login-container {
  min-height: 100vh;
  display: grid;
  place-items: center;
  background:
    linear-gradient(180deg, rgba(47, 84, 235, 0.92) 0%, rgba(30, 58, 138, 0.96) 100%),
    var(--bg);
}

.login-card {
  width: 400px;
  padding: 34px 38px 30px;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 6px;
  box-shadow: 0 16px 38px rgba(15, 23, 42, 0.24);
}

.login-header {
  margin-bottom: 30px;
  text-align: center;
}

.login-mark {
  width: 54px;
  height: 54px;
  display: grid;
  place-items: center;
  margin: 0 auto 16px;
  color: #ffffff;
  font-size: 24px;
  font-weight: 800;
  background: #2f54eb;
  border-radius: 6px;
  box-shadow: 0 8px 20px rgba(47, 84, 235, 0.24);
}

.login-header h1 {
  margin: 0 0 8px;
  color: var(--text);
  font-size: 24px;
  font-weight: 700;
}

.login-header p {
  margin: 0;
  color: var(--text-3);
  font-size: 13px;
}

.login-remember {
  margin-top: 2px;
}

.login-button {
  width: 100%;
  height: 38px;
  margin-top: 16px;
}

.login-footer {
  margin-top: 30px;
  text-align: center;
  color: var(--text-muted);
  font-size: 12px;
}

.login-footer p {
  margin: 0;
}

.login-footer p + p {
  margin-top: 6px;
}

.license-gate {
  padding: 24px;
}

.license-card {
  width: min(560px, calc(100vw - 48px));
}

.license-alert {
  margin-bottom: 18px;
}

.license-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  margin-top: 6px;
}

.license-actions .el-button {
  margin-left: 0;
}

.license-meta {
  display: grid;
  gap: 7px;
  margin-top: 18px;
  padding: 12px 14px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--surface-2);
  color: var(--text-3);
  font-size: 12.5px;
}

.md-shell {
  display: flex;
  flex-direction: column;
  height: 100vh;
  min-width: 1100px;
  background: var(--bg);
}

/* ===== 顶栏：蓝色主色调 ===== */
.md-topbar {
  display: flex;
  align-items: center;
  height: 52px;
  padding: 0 20px;
  background: #2f54eb;
  color: #ffffff;
  position: sticky;
  top: 0;
  z-index: 20;
  flex-shrink: 0;
}

.md-brand {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 180px;
}

.md-brand-mark {
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  border-radius: 5px;
  background: rgba(255, 255, 255, 0.22);
  color: #ffffff;
  font-weight: 700;
  font-size: 13px;
  flex-shrink: 0;
}

.md-brand-text {
  display: flex;
  flex-direction: column;
  line-height: 1.3;
}

.md-brand-text strong {
  font-size: 14px;
  font-weight: 600;
  color: #ffffff;
  letter-spacing: -0.01em;
}

.md-brand-text small {
  font-size: 11.5px;
  color: rgba(255, 255, 255, 0.65);
  font-family: var(--mono);
}

/* ===== 模块导航标签 ===== */
.md-modules {
  display: flex;
  flex: 1;
  gap: 0;
  align-items: stretch;
  padding: 0 16px;
  height: 100%;
}

.md-module-tab {
  display: inline-flex;
  align-items: center;
  padding: 0 16px;
  height: 100%;
  background: transparent;
  border: 0;
  border-bottom: 2px solid transparent;
  color: rgba(255, 255, 255, 0.72);
  font-size: 13px;
  font: inherit;
  cursor: pointer;
  position: relative;
  transition: color 0.12s;
  white-space: nowrap;
}

.md-module-tab:hover {
  color: #ffffff;
}

.md-module-tab.active {
  color: #ffffff;
  font-weight: 600;
  border-bottom-color: #ffffff;
}

/* ===== 顶栏右侧操作区 ===== */
.md-topbar-actions {
  display: flex;
  gap: 4px;
  align-items: center;
}

.md-current-user {
  max-width: 96px;
  margin-right: 6px;
  overflow: hidden;
  color: rgba(255, 255, 255, 0.86);
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.md-copyright {
  margin-right: 8px;
  color: rgba(255, 255, 255, 0.62);
  font-size: 11.5px;
  white-space: nowrap;
}

.md-import-notice {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 160px;
  height: 32px;
  padding: 0 10px;
  border: 1px solid rgba(255, 255, 255, 0.28);
  border-radius: var(--radius);
  background: rgba(255, 255, 255, 0.1);
  color: rgba(255, 255, 255, 0.85);
  cursor: pointer;
  font-size: 12.5px;
  font: inherit;
  transition: background 0.12s;
}

.md-import-notice:hover {
  background: rgba(255, 255, 255, 0.18);
}

.md-import-notice.failed {
  border-color: #fecdca;
  background: rgba(220, 38, 38, 0.4);
  color: #fecaca;
}

.md-import-notice-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.md-import-popover {
  display: grid;
  gap: 10px;
}

.md-import-popover-title {
  display: flex;
  align-items: center;
  gap: 10px;
}

.md-import-popover-title strong {
  font-size: 14px;
  flex: 1;
}

.md-import-popover-title small {
  color: var(--text-3);
  font-size: 11.5px;
}

.md-import-clear {
  display: inline-flex;
  align-items: center;
  height: 26px;
  padding: 0 9px;
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-sm);
  background: var(--surface);
  color: var(--gray-text);
  cursor: pointer;
  font-size: 11.5px;
  font: inherit;
  transition: background 0.12s;
}

.md-import-clear:hover:not(:disabled) {
  background: var(--gray-soft);
  border-color: var(--primary);
  color: var(--primary);
}

.md-import-clear:disabled {
  cursor: not-allowed;
  opacity: 0.45;
}

.md-import-popover-list {
  display: grid;
  gap: 0;
  max-height: 320px;
  overflow: auto;
}

.md-import-popover-item {
  display: flex;
  min-width: 0;
  align-items: flex-start;
  gap: 10px;
  padding: 8px 0;
  border-top: 1px solid var(--border);
  color: var(--success);
}

.md-import-popover-item.failed {
  color: var(--danger);
}

.md-import-popover-item.clickable {
  cursor: pointer;
}

.md-import-popover-item.clickable:hover {
  background: var(--danger-soft);
}

.md-import-popover-item.clickable:hover .md-import-hint {
  display: inline;
}

.md-import-hint {
  display: none;
  font-size: 11px;
  color: var(--danger);
  margin-left: 4px;
}

.md-import-popover-item div {
  min-width: 0;
}

.md-import-popover-item strong,
.md-import-popover-item span {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.md-import-popover-item strong {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text);
}

.md-import-popover-item span {
  margin-top: 2px;
  color: var(--text-3);
  font-size: 12px;
}

.md-import-popover-empty {
  padding: 20px 0;
  color: var(--text-muted);
  text-align: center;
  font-size: 12.5px;
}

:global(.import-error-dialog .el-message-box__message) {
  white-space: pre-line;
}

.md-icon-btn {
  display: grid;
  place-items: center;
  width: 32px;
  height: 32px;
  border: 1px solid rgba(255, 255, 255, 0.28);
  border-radius: var(--radius);
  background: rgba(255, 255, 255, 0.1);
  color: rgba(255, 255, 255, 0.85);
  cursor: pointer;
  font-size: 16px;
  transition: background 0.12s;
}

.md-icon-btn:hover {
  background: rgba(255, 255, 255, 0.18);
  color: #ffffff;
}

.md-tool-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  padding: 0 10px;
  border: 1px solid rgba(255, 255, 255, 0.28);
  border-radius: var(--radius);
  background: rgba(255, 255, 255, 0.1);
  color: rgba(255, 255, 255, 0.88);
  cursor: pointer;
  font: inherit;
  font-size: 12.5px;
  line-height: 1;
  transition: background 0.12s;
  white-space: nowrap;
}

.md-tool-btn .el-icon {
  font-size: 15px;
}

.md-tool-btn:hover {
  background: rgba(255, 255, 255, 0.18);
  color: #ffffff;
}

/* ===== 主体区域 ===== */
.md-main {
  display: flex;
  flex: 1;
  min-height: 0;
  background: var(--bg);
}

.md-sync-diff-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 10px;
  color: var(--text-2);
  font-size: 13px;
}

/* ===== 左侧工作表列表 ===== */
.md-sidebar {
  flex: 0 0 200px;
  border-right: 1px solid var(--border);
  background: var(--surface);
  overflow-y: auto;
  display: flex;
  flex-direction: column;
}

.md-sidebar-list {
  padding: 8px 0;
  flex: 1;
}

.md-sidebar-spacer {
  height: 12px;
}

.md-temporary-spacer {
  height: 38px;
}

.md-sidebar-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 9px 14px;
  color: var(--text-2);
  cursor: pointer;
  font-size: 13px;
  user-select: none;
  border-left: 3px solid transparent;
  transition: background 0.1s;
}

.md-sidebar-item:hover {
  background: var(--surface-2);
  color: var(--text);
}

.md-sidebar-item.active {
  background: var(--primary-soft);
  color: var(--primary-text);
  font-weight: 500;
  border-left-color: var(--primary);
}

.md-ready-dot {
  margin-left: auto;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  flex-shrink: 0;
}

.md-ready-dot.is-green {
  background: #16a34a;
  box-shadow: 0 0 0 3px rgba(22, 163, 74, 0.16);
}

.md-ready-dot.is-orange {
  background: #f59e0b;
  box-shadow: 0 0 0 3px rgba(245, 158, 11, 0.18);
}

.md-sidebar-empty {
  padding: 14px 14px;
  color: var(--text-muted);
  font-size: 12.5px;
}

/* ===== 内容区 ===== */
.md-content {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  background: var(--surface);
}

.md-salary-brief-page {
  flex: 1;
  min-width: 0;
  padding: 18px;
  background: var(--surface);
  overflow: auto;
}

.md-empty-main {
  display: grid;
  place-content: center;
  flex: 1;
  color: var(--text-muted);
  font-size: 13px;
}

.md-integration-wrapper {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  min-width: 0;
}
</style>
