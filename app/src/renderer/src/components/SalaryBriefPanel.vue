<script setup lang="ts">
import PayrollSourceIndicator from './PayrollSourceIndicator.vue'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { FolderOpened, Upload } from '@element-plus/icons-vue'
import BackpayMonthlyDrawer from './BackpayMonthlyDrawer.vue'
import ArchivePayrollSourceDialog from './ArchivePayrollSourceDialog.vue'
import type {
  ArchiveBatchPayrollSummary,
  ArchivePayrollYearReadiness
} from '@shared/archiveTypes'
import {
  compareYm,
  enumerateMonthsInclusive,
  prevMonth,
  type EnginePreference,
  type ManualOverridePatch,
  type ManualOverrideSegmentPatch,
  type PersonAdjustmentPreview
} from '@shared/salaryAdjustmentBackpay'
import type { ParsedRosterFile } from '@shared/salaryRosterParser'
import type {
  ImportWatcherStatus,
  SalaryBriefBackpayApplyMode,
  SalaryBriefBackpayApplyResult,
  SalaryBriefBackpayPreview,
  SalaryBriefExportResult,
  SavedSalaryBriefSummary
} from '@shared/types'

/**
 * 年度调资补发测算与落账三步向导（在职工资页「调资」→ 选简表后在抽屉打开）。
 * 步骤 1：参数设置、历史库就绪度检查、简表与可选多花名册闭环校验；
 * 步骤 2：测算核对、告警筛选、行内微调与逐月实发对照抽屉；
 * 步骤 3：导出 20 列纯公式明细表 / 财政补发工资.xls 及 integrated 模式单事务落账与一键撤销。
 */
const props = withDefaults(
  defineProps<{
    active?: boolean
    filePath?: string
    importWatcher?: ImportWatcherStatus | null
    yearReadiness?: ArchivePayrollYearReadiness | null
  }>(),
  { filePath: '', active: true }
)
const emit = defineEmits<{
  changed: []
  refreshSources: [passive?: boolean]
  openImportFolder: []
}>()

const now = new Date()
const activeStep = ref<0 | 1>(0)
const showAdvancedConfig = ref(false)
const showLocalApplyPanel = ref(false)
const stagingBusy = ref(false)
const isDraggingFiles = ref(false)
let watcherPollTimer: number | null = null
let mountedSourcesRequest = 0
let previewRequest = 0
let briefListRequest = 0
let disposed = false

// 步骤 1 全局参数
const currentBriefPath = ref('')
const briefClearedManually = ref(false)
const savedBriefs = ref<SavedSalaryBriefSummary[]>([])
const selectedSavedBriefId = ref('')
const adjustmentYear = ref<number>(now.getFullYear())
const cashOutYm = ref<string>(`${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`)
const defaultPromotionEffectiveYm = ref<string>(`${now.getFullYear()}-01`)
const enginePreference = ref<EnginePreference>('auto')
const rosterPaths = ref<string[]>([])
const dismissedRosterPaths = ref<Set<string>>(new Set())
const rosterCards = ref<ParsedRosterFile[]>([])
const archiveSourceRef = ref<InstanceType<typeof ArchivePayrollSourceDialog> | null>(null)
const archiveBatchIds = ref<string[]>([])
const ignoreArchiveCalibrationIssues = ref(false)
const archiveBatchSummaries = ref<Record<string, ArchiveBatchPayrollSummary>>({})
const dismissedBatchIds = ref<Set<string>>(new Set())
const localReadiness = ref<ArchivePayrollYearReadiness | null>(null)
const rosterAnomalyAcknowledged = ref(false)
const assignments = ref<Record<string, string>>({})

// 测算结果与微调补丁
const preview = ref<SalaryBriefBackpayPreview | null>(null)
const overridesMap = ref<Record<string, ManualOverridePatch>>({})
const previewLoading = ref(false)
const rosterLoading = ref(false)

// 步骤 2 筛选与抽屉
type FilterTab = 'all' | 'warning' | 'estimated' | 'probation' | 'dual' | 'isolated'
const activeFilter = ref<FilterTab>('all')
const drawerVisible = ref(false)
const drawerPersonKey = ref<string>('')

// 步骤 2 写入本地系统（可选，默认均不勾选）
const applyStandards = ref(false)
const applyBasicBackpay = ref(false)
const basicBackpayMode = ref<SalaryBriefBackpayApplyMode>('overwrite')
const exportAllLoading = ref(false)
const applyLoading = ref(false)
const revertLoading = ref(false)
const latestDetailExport = ref<SalaryBriefExportResult | null>(null)
const latestFiscalExport = ref<SalaryBriefExportResult | null>(null)
const latestAnnualStatsExport = ref<SalaryBriefExportResult | null>(null)
const latestIntegratedSalaryExport = ref<SalaryBriefExportResult | null>(null)
const applyResult = ref<SalaryBriefBackpayApplyResult | null>(null)
const hasGeneratedExports = computed(() =>
  Boolean(
    latestDetailExport.value ||
      latestFiscalExport.value ||
      latestAnnualStatsExport.value ||
      latestIntegratedSalaryExport.value
  )
)
const stepDisplayActive = computed(() =>
  activeStep.value === 1 && !exportAllLoading.value && hasGeneratedExports.value ? 2 : activeStep.value
)
const latestOutputDir = computed(() => {
  const p =
    latestIntegratedSalaryExport.value?.filePath ||
    latestAnnualStatsExport.value?.filePath ||
    latestFiscalExport.value?.filePath ||
    latestDetailExport.value?.filePath ||
    ''
  return p ? p.replace(/[\\/][^\\/]+$/, '') : ''
})

watch(
  () => props.filePath,
  async (nextPath) => {
    currentBriefPath.value = nextPath
    briefClearedManually.value = false
    preview.value = null
    assignments.value = {}
    overridesMap.value = {}
    rosterPaths.value = []
    dismissedRosterPaths.value = new Set()
    rosterCards.value = []
    archiveBatchIds.value = []
    archiveBatchSummaries.value = {}
    dismissedBatchIds.value = new Set()
    rosterAnomalyAcknowledged.value = false
    latestDetailExport.value = null
    latestFiscalExport.value = null
    latestAnnualStatsExport.value = null
    latestIntegratedSalaryExport.value = null
    applyResult.value = null
    activeStep.value = 0
    if (nextPath) {
      await runPreview({ initializePeriod: true })
    }
  },
  { immediate: true }
)

const effectiveReadiness = computed<ArchivePayrollYearReadiness | null>(() => {
  if (localReadiness.value && localReadiness.value.year === adjustmentYear.value) {
    return localReadiness.value
  }
  if (props.yearReadiness && props.yearReadiness.year === adjustmentYear.value) {
    return props.yearReadiness
  }
  return localReadiness.value
})

const watcherBusyCount = computed(() => {
  const r = effectiveReadiness.value ?? props.yearReadiness
  if (!r) return 0
  return (r.watcherProcessingCount ?? 0) + (r.watcherQueueLength ?? 0)
})

const totalArchiveIssueCount = computed(() =>
  archiveBatchIds.value.reduce((acc, id) => acc + (archiveBatchSummaries.value[id]?.issueCount ?? 0), 0)
)
// 已有《工资相关数据简表》兜底时，年度调资页不再提示档案图片待校准（统一在「工资档案」页提醒）
const showArchiveIssueBanner = computed(() => !currentBriefPath.value && totalArchiveIssueCount.value > 0)

const firstIssueBatchId = computed(
  () => archiveBatchIds.value.find((id) => (archiveBatchSummaries.value[id]?.issueCount ?? 0) > 0) ?? ''
)

const indicatorBatches = computed(() => {
  const batches = effectiveReadiness.value?.batches ?? Object.values(archiveBatchSummaries.value)
  const mounted = new Set(archiveBatchIds.value)
  return batches.filter(batch => mounted.has(batch.batchId))
})
const indicatorRosters = computed(() =>
  rosterCards.value.filter(r => r.filePath && rosterPaths.value.includes(r.filePath))
)

const mountedSourceSummary = computed(() => {
  const parts: string[] = []
  if (currentBriefPath.value) {
    const name = preview.value?.fileName || currentBriefPath.value.split(/[\\/]/).pop() || '工资简表'
    parts.push(`简表《${name}》`)
  }
  if (rosterPaths.value.length > 0) {
    parts.push(`花名册 Excel ${rosterPaths.value.length} 份`)
  }
  if (archiveBatchIds.value.length > 0) {
    const totalEntries = archiveBatchIds.value.reduce(
      (acc, id) => acc + (archiveBatchSummaries.value[id]?.entryCount ?? 0),
      0
    )
    parts.push(`工资档案 ${archiveBatchIds.value.length} 批 / ${totalEntries} 条`)
  }
  return parts.join(' + ')
})

function formatSavedBriefLabel(item: SavedSalaryBriefSummary): string {
  const cutoffText = item.cutoff ? `截止 ${item.cutoff}` : '未标截止'
  return `${item.fileName}（${cutoffText} · ${item.recordCount}人）`
}

async function loadSavedBriefs(autoMount = false): Promise<boolean> {
  try {
    const request = ++briefListRequest
    const list = await window.salaryApi.listSavedSalaryBriefs()
    if (disposed || request !== briefListRequest) return false
    savedBriefs.value = list
    const matched = list.find((item) => item.storedPath === currentBriefPath.value)
    if (matched) {
      selectedSavedBriefId.value = matched.id
      return false
    }
    if (autoMount && !currentBriefPath.value && !briefClearedManually.value) {
      const current = list.find((item) => item.isCurrent) ?? list[0]
      if (current) {
        currentBriefPath.value = current.storedPath
        selectedSavedBriefId.value = current.id
        return true
      }
    }
    selectedSavedBriefId.value = ''
    return false
  } catch {
    return false
  }
}

async function archiveDetectedBriefInBackground(filePath: string): Promise<void> {
  if (!filePath) return
  try {
    const saved = await window.salaryApi.saveSalaryBriefToStore(filePath)
    const list = await window.salaryApi.listSavedSalaryBriefs()
    savedBriefs.value = list
    if (currentBriefPath.value === filePath) {
      currentBriefPath.value = saved.storedPath
      selectedSavedBriefId.value = saved.id
    }
  } catch {
    // 静默忽略后台归档异常，不影响当前测算
  }
}

async function onSelectSavedBrief(id: string): Promise<void> {
  if (!id) return
  try {
    const updated = await window.salaryApi.setCurrentSavedSalaryBrief(id)
    savedBriefs.value = updated
    const target = updated.find((item) => item.id === id)
    if (!target) return
    briefClearedManually.value = false
    currentBriefPath.value = target.storedPath
    selectedSavedBriefId.value = target.id
    overridesMap.value = {}
    assignments.value = {}
    await runPreview()
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : String(error))
  }
}

async function deleteCurrentSavedBrief(): Promise<void> {
  if (!selectedSavedBriefId.value) return
  const target = savedBriefs.value.find((item) => item.id === selectedSavedBriefId.value)
  try {
    const updated = await window.salaryApi.deleteSavedSalaryBrief(selectedSavedBriefId.value)
    savedBriefs.value = updated
    const nextCurrent = updated.find((item) => item.isCurrent) ?? updated[0] ?? null
    if (nextCurrent) {
      briefClearedManually.value = false
      currentBriefPath.value = nextCurrent.storedPath
      selectedSavedBriefId.value = nextCurrent.id
      overridesMap.value = {}
      assignments.value = {}
      await runPreview()
    } else {
      selectedSavedBriefId.value = ''
      await clearBriefFile()
    }
    if (target) ElMessage.success(`已从本地简表库移除：${target.fileName}`)
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : String(error))
  }
}

function applyAutoMountedSourcesFromEnv(readiness: ArchivePayrollYearReadiness | null): boolean {
  let changed = false
  const aa = props.importWatcher?.annualAdjustment

  if (aa?.salaryBriefWorkbookPath && !currentBriefPath.value && !briefClearedManually.value) {
    currentBriefPath.value = aa.salaryBriefWorkbookPath
    changed = true
    void archiveDetectedBriefInBackground(aa.salaryBriefWorkbookPath)
  }

  if (aa?.salaryRosterWorkbookPaths?.length) {
    const currentSet = new Set(rosterPaths.value)
    for (const p of aa.salaryRosterWorkbookPaths) {
      if (!dismissedRosterPaths.value.has(p) && !currentSet.has(p)) {
        currentSet.add(p)
        changed = true
      }
    }
    if (changed) {
      rosterPaths.value = Array.from(currentSet)
    }
  }

  if (readiness && readiness.year === adjustmentYear.value) {
    const nextIds = new Set(archiveBatchIds.value)
    const nextMap = { ...archiveBatchSummaries.value }
    for (const batch of readiness.batches) {
      const prev = nextMap[batch.batchId]
      nextMap[batch.batchId] = batch
      if (!dismissedBatchIds.value.has(batch.batchId) && !nextIds.has(batch.batchId)) {
        nextIds.add(batch.batchId)
        changed = true
      } else if (prev && (prev.entryCount !== batch.entryCount || prev.issueCount !== batch.issueCount)) {
        changed = true
      }
    }
    archiveBatchIds.value = Array.from(nextIds)
    archiveBatchSummaries.value = nextMap
  }

  return changed
}

function ensureWatcherPollingState(): void {
  if (props.active && watcherBusyCount.value > 0) {
    if (!watcherPollTimer) {
      watcherPollTimer = window.setInterval(() => {
        if (props.yearReadiness?.year !== adjustmentYear.value) void fetchYearReadinessAndAutoMount(adjustmentYear.value)
        emit('refreshSources', true)
      }, 2500)
    }
  } else if (watcherPollTimer) {
    window.clearInterval(watcherPollTimer)
    watcherPollTimer = null
  }
}

async function fetchYearReadinessAndAutoMount(targetYear = adjustmentYear.value): Promise<void> {
  const request = ++mountedSourcesRequest
  const current = () => !disposed && request === mountedSourcesRequest && targetYear === adjustmentYear.value
  const mountedFromStore = await loadSavedBriefs(true)
  if (!current()) return
  try {
    const res = props.yearReadiness?.year === targetYear
      ? props.yearReadiness : await window.salaryApi.payrollArchive.getYearReadiness(targetYear)
    if (!current() || res.year !== targetYear) return
    localReadiness.value = res
    const changed = applyAutoMountedSourcesFromEnv(res) || mountedFromStore
    ensureWatcherPollingState()
    if ((changed || !preview.value) && hasAnySource.value && !previewLoading.value) {
      await runPreview()
    }
  } catch {
    if (!current()) return
    const changed = applyAutoMountedSourcesFromEnv(null) || mountedFromStore
    if ((changed || !preview.value) && hasAnySource.value && !previewLoading.value) {
      await runPreview()
    }
  }
}

watch(
  () => [
    props.importWatcher?.annualAdjustment?.salaryBriefWorkbookPath,
    (props.importWatcher?.annualAdjustment?.salaryRosterWorkbookPaths ?? []).join('|')
  ],
  async () => {
    const changed = applyAutoMountedSourcesFromEnv(effectiveReadiness.value)
    if ((changed || !preview.value) && hasAnySource.value && !previewLoading.value) {
      await runPreview()
    }
  }
)

watch(
  () => props.yearReadiness,
  async (next) => {
    if (next && next.year === adjustmentYear.value) {
      ++mountedSourcesRequest
      localReadiness.value = next
      const changed = applyAutoMountedSourcesFromEnv(next)
      ensureWatcherPollingState()
      if ((changed || !preview.value) && hasAnySource.value && !previewLoading.value) {
        await runPreview()
      }
    }
  }
)

watch(adjustmentYear, (nextYear) => {
  if (Number.isInteger(nextYear) && nextYear >= 1900) {
    localReadiness.value = null
    defaultPromotionEffectiveYm.value = `${nextYear}-01`
    dismissedBatchIds.value = new Set()
    archiveBatchIds.value = []
    archiveBatchSummaries.value = {}
    void fetchYearReadinessAndAutoMount(nextYear)
  }
})

onMounted(() => {
  void fetchYearReadinessAndAutoMount(adjustmentYear.value)
})

watch(() => props.active, active => {
  ensureWatcherPollingState()
  if (active && props.yearReadiness?.year !== adjustmentYear.value) void fetchYearReadinessAndAutoMount()
})

onBeforeUnmount(() => {
  disposed = true
  ++previewRequest
  if (watcherPollTimer) {
    window.clearInterval(watcherPollTimer)
    watcherPollTimer = null
  }
})

const traceWindowSummary = computed(() => {
  if (!/^\d{4}-\d{2}$/.test(cashOutYm.value) || !/^\d{4}-\d{2}$/.test(defaultPromotionEffectiveYm.value)) {
    return ''
  }
  if (compareYm(defaultPromotionEffectiveYm.value, cashOutYm.value) >= 0) {
    return '起薪月 ≥ 兑现月，默认追溯 0 个月（仅更新当期标准）'
  }
  const endYm = prevMonth(cashOutYm.value)
  const months = enumerateMonthsInclusive(defaultPromotionEffectiveYm.value, endYm)
  return `默认追溯 ${defaultPromotionEffectiveYm.value} ~ ${endYm}，共 ${months.length} 个月`
})

const hasAnySource = computed(
  () => Boolean(currentBriefPath.value || rosterPaths.value.length > 0 || archiveBatchIds.value.length > 0)
)

const hasRosterApprovalFailure = computed(() =>
  (preview.value?.rosters ?? rosterCards.value).some((r) => !r.approvalCheck.passed)
)

const canProceedApply = computed(() => !hasRosterApprovalFailure.value || rosterAnomalyAcknowledged.value)

const drawerPerson = computed<PersonAdjustmentPreview | null>(() => {
  if (!preview.value || !drawerPersonKey.value) return null
  return (
    preview.value.calculation.activeItems.find((i) => i.personKey === drawerPersonKey.value) ??
    preview.value.calculation.isolatedItems.find((i) => i.personKey === drawerPersonKey.value) ??
    null
  )
})

const filteredActiveItems = computed<PersonAdjustmentPreview[]>(() => {
  const items = preview.value?.calculation.activeItems ?? []
  switch (activeFilter.value) {
    case 'warning':
      return items.filter((i) => i.warnings.length > 0)
    case 'estimated':
      return items.filter((i) => i.calcMode !== 'history_exact' || i.missingHistoryMonths.length > 0)
    case 'probation':
      return items.filter((i) => i.isProbationConversion)
    case 'dual':
      return items.filter((i) => i.hasDualAllowanceWarning)
    case 'isolated':
      return []
    default:
      return items
  }
})

const selectedActiveItems = computed(() =>
  (preview.value?.calculation.activeItems ?? []).filter((i) => i.status === 'active' && i.selectedForApply)
)

const selectedBackpayNet = computed(() =>
  round2(selectedActiveItems.value.reduce((acc, item) => acc + item.totalBackpay, 0))
)

function buildPreviewPayload() {
  // 通过 JSON 往返彻底剥离 Vue 3 Reactive Proxy（尤其是 overridesMap 内的嵌套对象与 segments），
  // 防止 Electron IPC 结构化克隆抛出 "An object could not be cloned."。
  return JSON.parse(
    JSON.stringify({
      filePath: currentBriefPath.value,
      rosterPaths: [...rosterPaths.value],
      archiveBatchIds: [...archiveBatchIds.value],
      ...(ignoreArchiveCalibrationIssues.value ? { ignoreArchiveCalibrationIssues: true } : {}),
      adjustmentYear: adjustmentYear.value,
      cashOutYm: cashOutYm.value,
      defaultPromotionEffectiveYm: defaultPromotionEffectiveYm.value,
      enginePreference: enginePreference.value,
      assignments: { ...assignments.value },
      overrides: Object.values(overridesMap.value)
    })
  )
}

async function runPreview(options: { initializePeriod?: boolean; preserveResult?: boolean } = {}): Promise<void> {
  if (!hasAnySource.value) {
    ElMessage.warning('请先选择简表/花名册，或从工资档案引入 / 选照片自动识别')
    return
  }
  previewLoading.value = true
  const request = ++previewRequest
  let payload: ReturnType<typeof buildPreviewPayload>
  const current = () => !disposed && request === previewRequest &&
    JSON.stringify(payload) === JSON.stringify(buildPreviewPayload())
  try {
    payload = buildPreviewPayload()
    const res = await window.salaryApi.previewSalaryBriefWithBackpay(payload)
    if (!current()) return
    if (options.initializePeriod) {
      const periodYm = `${res.period.year}-${String(res.period.month).padStart(2, '0')}`
      if (periodYm !== cashOutYm.value) {
        cashOutYm.value = periodYm
        adjustmentYear.value = res.period.year
        defaultPromotionEffectiveYm.value = `${res.period.year}-01`
        payload = buildPreviewPayload()
        const refreshed = await window.salaryApi.previewSalaryBriefWithBackpay(payload)
        if (!current()) return
        preview.value = refreshed
        rosterCards.value = refreshed.rosters
        if (!options.preserveResult) applyResult.value = null
        return
      }
    }
    preview.value = res
    rosterCards.value = res.rosters
    if (!options.preserveResult) applyResult.value = null
  } catch (error) {
    if (!disposed && request === previewRequest) ElMessage.error(error instanceof Error ? error.message : String(error))
  } finally {
    if (request === previewRequest) previewLoading.value = false
  }
}

async function pickBriefFile(): Promise<void> {
  const picked = await window.salaryApi.chooseAnnualAdjustmentFiles({
    title: '选择最新《工资相关数据简表》（.xls / .xlsx，可选）',
    multi: false
  })
  if (!picked?.length) return
  briefClearedManually.value = false
  try {
    const saved = await window.salaryApi.saveSalaryBriefToStore(picked[0].filePath)
    currentBriefPath.value = saved.storedPath
    await loadSavedBriefs(false)
    selectedSavedBriefId.value = saved.id
    ElMessage.success(
      `已归档到本地简表库：${saved.fileName}${saved.cutoff ? `（截止 ${saved.cutoff} · ${saved.recordCount}人）` : `（${saved.recordCount}人）`}`
    )
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : String(error))
    return
  }
  overridesMap.value = {}
  assignments.value = {}
  await runPreview()
}

async function clearBriefFile(): Promise<void> {
  briefClearedManually.value = true
  currentBriefPath.value = ''
  selectedSavedBriefId.value = ''
  overridesMap.value = {}
  assignments.value = {}
  if (hasAnySource.value) {
    await runPreview()
  } else {
    preview.value = null
    applyResult.value = null
  }
}

async function uploadToUnifiedImportFolder(): Promise<void> {
  stagingBusy.value = true
  try {
    const res = await window.salaryApi.payrollArchive.pickAndStageToImportFolder({
      mode: 'all',
      title: '选择调资 Excel（简表/花名册）或审批表照片（统一放入「数据导入」目录自动识别）'
    })
    if (res.cancelled) return
    briefClearedManually.value = false
    dismissedBatchIds.value = new Set()
    dismissedRosterPaths.value = new Set()
    emit('refreshSources')
    await fetchYearReadinessAndAutoMount(adjustmentYear.value)
    if (res.stagedImagePaths.length > 0 && res.stagedExcelPaths.length > 0) {
      ElMessage.success(
        `已放入「数据导入」：${res.stagedExcelPaths.length} 份 Excel + ${res.stagedImagePaths.length} 张照片（后台正在自动识别）`
      )
    } else if (res.stagedImagePaths.length > 0) {
      ElMessage.success(
        `已将 ${res.stagedImagePaths.length} 张照片放入「数据导入」目录，后台识别完成后将自动载入测算`
      )
    } else if (res.stagedExcelPaths.length > 0) {
      ElMessage.success(`已将 ${res.stagedExcelPaths.length} 份 Excel 放入「数据导入」目录并自动检测载入`)
    }
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : String(error))
  } finally {
    stagingBusy.value = false
  }
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result ?? ''))
    reader.onerror = () => reject(new Error(`读取文件失败：${file.name}`))
    reader.readAsDataURL(file)
  })
}

async function handleFileDrop(event: DragEvent): Promise<void> {
  isDraggingFiles.value = false
  const files = Array.from(event.dataTransfer?.files ?? []).filter((f) =>
    /\.(xlsx?|jpe?g|png)$/i.test(f.name)
  )
  if (!files.length) {
    ElMessage.warning('请拖入 Excel（.xls / .xlsx）或审批表照片（.jpg / .png）')
    return
  }
  stagingBusy.value = true
  try {
    const items: Array<{ fileName: string; base64: string }> = []
    for (const f of files) {
      items.push({ fileName: f.name, base64: await readFileAsDataUrl(f) })
    }
    const res = await window.salaryApi.payrollArchive.dropStageToImportFolder(items)
    briefClearedManually.value = false
    dismissedBatchIds.value = new Set()
    dismissedRosterPaths.value = new Set()
    emit('refreshSources')
    await fetchYearReadinessAndAutoMount(adjustmentYear.value)
    ElMessage.success(
      `已放入「数据导入」：${res.stagedExcelPaths.length} 份 Excel、${res.stagedImagePaths.length} 张照片`
    )
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : String(error))
  } finally {
    stagingBusy.value = false
  }
}

function openArchivePicker(): void {
  archiveSourceRef.value?.openArchivePicker(archiveBatchIds.value)
}

function extractArchiveBatchId(filePath?: string): string {
  if (!filePath || !filePath.startsWith('archive-batch:')) return ''
  return filePath.slice('archive-batch:'.length)
}

function calibrateArchiveBatch(batchId: string): void {
  if (!batchId) return
  void archiveSourceRef.value?.openCalibrationForBatch(batchId)
}

async function onArchiveBatchesConfirmed(
  summaries: ArchiveBatchPayrollSummary[],
  ignoreCalibrationIssues = false
): Promise<void> {
  const nextIds = new Set(archiveBatchIds.value)
  const nextMap = { ...archiveBatchSummaries.value }
  for (const sum of summaries) {
    dismissedBatchIds.value.delete(sum.batchId)
    nextIds.add(sum.batchId)
    nextMap[sum.batchId] = sum
  }
  archiveBatchIds.value = Array.from(nextIds)
  archiveBatchSummaries.value = nextMap
  ignoreArchiveCalibrationIssues.value = ignoreCalibrationIssues
  rosterAnomalyAcknowledged.value = false
  emit('refreshSources')
  await runPreview()
}

async function pickRosterFiles(): Promise<void> {
  const picked = await window.salaryApi.chooseAnnualAdjustmentFiles({
    title: '选择人社审批《花名册》（支持一次多选职称/晋级/定级花名册）',
    multi: true
  })
  if (!picked?.length) return
  rosterLoading.value = true
  try {
    const merged = Array.from(new Set([...rosterPaths.value, ...picked.map((p) => p.filePath)]))
    const parsed = await window.salaryApi.parseSalaryRosters({ filePaths: merged })
    rosterPaths.value = merged
    rosterCards.value = [
      ...parsed.rosters,
      ...rosterCards.value.filter((r) => Boolean(extractArchiveBatchId(r.filePath)))
    ]
    rosterAnomalyAcknowledged.value = false
    if (parsed.rosters.some((r) => !r.approvalCheck.passed)) {
      ElMessage.warning('部分花名册审批意见闭环核对存在差异，请先核对红色告警卡片')
    } else {
      ElMessage.success(`已解析 ${parsed.rosters.length} 份人社花名册，审批意见闭环核对全部通过`)
    }
    if (hasAnySource.value) await runPreview()
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : String(error))
  } finally {
    rosterLoading.value = false
  }
}

async function removeRoster(filePath?: string): Promise<void> {
  if (!filePath) return
  const batchId = extractArchiveBatchId(filePath)
  if (batchId) {
    dismissedBatchIds.value.add(batchId)
    archiveBatchIds.value = archiveBatchIds.value.filter((id) => id !== batchId)
    const nextMap = { ...archiveBatchSummaries.value }
    delete nextMap[batchId]
    archiveBatchSummaries.value = nextMap
  } else {
    dismissedRosterPaths.value.add(filePath)
    rosterPaths.value = rosterPaths.value.filter((p) => p !== filePath)
  }
  rosterCards.value = rosterCards.value.filter((r) => r.filePath !== filePath)
  rosterAnomalyAcknowledged.value = false
  if (hasAnySource.value) {
    await runPreview()
  } else {
    preview.value = null
    applyResult.value = null
  }
}

async function assignUnmatched(personCode: string, idCard: string): Promise<void> {
  assignments.value = { ...assignments.value, [personCode]: idCard }
  await runPreview()
}

function toggleSelectPerson(person: PersonAdjustmentPreview, checked: boolean): void {
  if (person.status !== 'active') return
  person.selectedForApply = checked
  const existing = overridesMap.value[person.personKey]
  overridesMap.value = {
    ...overridesMap.value,
    [person.personKey]: {
      ...(existing ?? { personKey: person.personKey }),
      selectedForApply: checked
    }
  }
}

function toggleSelectAllFiltered(checked: boolean): void {
  const next = { ...overridesMap.value }
  for (const item of filteredActiveItems.value) {
    if (item.status !== 'active') continue
    item.selectedForApply = checked
    next[item.personKey] = {
      ...(next[item.personKey] ?? { personKey: item.personKey }),
      selectedForApply: checked
    }
  }
  overridesMap.value = next
}

async function onSaveDrawerSegments(payload: {
  personKey: string
  segments: ManualOverrideSegmentPatch[]
}): Promise<void> {
  const existing = overridesMap.value[payload.personKey]
  overridesMap.value = {
    ...overridesMap.value,
    [payload.personKey]: {
      ...(existing ?? { personKey: payload.personKey }),
      segments: payload.segments
    }
  }
  await recalcWithOverrides()
  ElMessage.success('已应用分段微调并重新核算')
}

async function recalcWithOverrides(): Promise<void> {
  if (!hasAnySource.value) return
  previewLoading.value = true
  try {
    preview.value = await window.salaryApi.recalcSalaryBriefWithOverrides(buildPreviewPayload())
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : String(error))
  } finally {
    previewLoading.value = false
  }
}

function openMonthlyDrawer(person: PersonAdjustmentPreview): void {
  drawerPersonKey.value = person.personKey
  drawerVisible.value = true
}

async function handleExportAll(): Promise<void> {
  if (!preview.value || exportAllLoading.value) return
  exportAllLoading.value = true
  try {
    const basePayload = buildPreviewPayload()
    const selectedPayload = {
      ...basePayload,
      selectedPersonKeys: selectedActiveItems.value.map((i) => i.personKey)
    }
    const detailRes = await window.salaryApi.exportSalaryAdjustmentChangeDetail(basePayload)
    const fiscalRes = await window.salaryApi.exportFiscalBackpayWorkbook(selectedPayload)
    const statsRes = await window.salaryApi.exportAnnualPromotionStatsWorkbook(selectedPayload)
    const integratedRes = await window.salaryApi.exportAdjustedIntegratedSalaryWorkbook(selectedPayload)
    latestDetailExport.value = detailRes
    latestFiscalExport.value = fiscalRes
    latestAnnualStatsExport.value = statsRes
    latestIntegratedSalaryExport.value = integratedRes
    ElMessage.success('已自动生成全部 4 份年度调资表格至当天日期文件夹')
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : String(error))
  } finally {
    exportAllLoading.value = false
  }
}

async function goToStep2AndGenerate(forceRegenerate = true): Promise<void> {
  activeStep.value = 1
  if (!preview.value) return
  if (forceRegenerate || !hasGeneratedExports.value) {
    await handleExportAll()
  }
}

async function handleApplyAtomic(): Promise<void> {
  if (!preview.value) return
  if (!canProceedApply.value) {
    ElMessage.warning('存在审批意见闭环异常的花名册，请先在步骤 1 确认核对后再落账')
    return
  }
  if (!selectedActiveItems.value.length) {
    ElMessage.warning('请至少勾选 1 名在职变动人员')
    return
  }
  if (!applyStandards.value && !applyBasicBackpay.value) {
    ElMessage.warning('请先勾选至少一项写入内容（四项标准或补发金额）')
    return
  }
  const writeItems: string[] = []
  if (applyStandards.value) writeItems.push('更新在职工资四项标准')
  if (applyBasicBackpay.value) {
    writeItems.push(
      `写入补发金额（${basicBackpayMode.value === 'overwrite' ? '覆盖' : '累加'}，净额 ${selectedBackpayNet.value >= 0 ? '+' : ''}${selectedBackpayNet.value.toFixed(2)} 元）`
    )
  }
  try {
    await ElMessageBox.confirm(
      `即将对 ${selectedActiveItems.value.length} 名在职人员执行：${writeItems.join('、')}。\n确认写入本地「在职工资」表吗？（写入后可随时一键撤销）`,
      '确认写入本地在职工资',
      {
        type: 'warning',
        confirmButtonText: '确认写入',
        cancelButtonText: '取消'
      }
    )
  } catch {
    return
  }
  applyLoading.value = true
  try {
    const res = await window.salaryApi.applySalaryBriefWithBackpay({
      ...buildPreviewPayload(),
      snapshotHash: preview.value.snapshotHash,
      applyStandards: applyStandards.value,
      applyBasicBackpay: applyBasicBackpay.value,
      basicBackpayMode: basicBackpayMode.value,
      selectedPersonKeys: selectedActiveItems.value.map((i) => i.personKey)
    })
    applyResult.value = res
    ElMessage.success(res.messages[0] ?? '落账完成')
    emit('changed')
    await runPreview({ preserveResult: true })
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : String(error))
  } finally {
    applyLoading.value = false
  }
}

async function handleRevertLast(): Promise<void> {
  revertLoading.value = true
  try {
    const reverted = await window.salaryApi.revertLastSalaryBrief()
    ElMessage.success(reverted.message)
    emit('changed')
    if (hasAnySource.value) await runPreview()
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : String(error))
  } finally {
    revertLoading.value = false
  }
}

async function openPath(filePath?: string): Promise<void> {
  if (filePath) await window.salaryApi.openLocalPath(filePath)
}

function formatDiffSummary(person: PersonAdjustmentPreview): string {
  const parts: string[] = []
  const fields: Array<keyof PersonAdjustmentPreview['standardDiff']> = [
    '岗位工资',
    '薪级工资',
    '岗位津贴',
    '生活补贴',
    '教护津贴'
  ]
  for (const field of fields) {
    const diff = person.standardDiff[field]
    if (!diff) continue
    const shortName = field.replace('工资', '').replace('补贴', '补').replace('津贴', '津')
    parts.push(`${shortName} ${diff.delta > 0 ? '+' : ''}${diff.delta.toFixed(0)}`)
  }
  return parts.join(' / ') || '无标准差额'
}

function formatSegmentSummary(person: PersonAdjustmentPreview): string {
  if (!person.segments.length) return '0 月'
  return person.segments
    .map((s) => `${s.field.slice(0, 2)}(${s.effectiveYm}, ${s.monthsCount}月)`)
    .join('；')
}

function rowClassName({ row }: { row: PersonAdjustmentPreview }): string {
  if (row.hasDualAllowanceWarning || row.isProbationConversion) return 'brief-flag-row'
  if (row.missingHistoryMonths.length > 0) return 'brief-est-row'
  return ''
}

function round2(value: number): number {
  return Math.round(value * 100) / 100
}
</script>

<template>
  <section
    class="annual-wizard"
    :class="{ 'is-dragging': isDraggingFiles }"
    @dragover.prevent="isDraggingFiles = true"
    @dragleave.prevent="isDraggingFiles = false"
    @drop.prevent="handleFileDrop"
  >
    <!-- 顶栏标题与步骤条 -->
    <header class="wizard-header">
      <div class="wizard-title-group">
        <h2>
          年度调资补发<PayrollSourceIndicator
            :year="adjustmentYear"
            :busy="watcherBusyCount"
            :batches="indicatorBatches"
            :brief="savedBriefs.find(item => item.storedPath === currentBriefPath)"
            :rosters="indicatorRosters"
          />
        </h2>
        <small class="subtitle" v-if="preview">
          {{ preview.title || preview.fileName }} ·
          {{ preview.mode === 'integrated' ? '本地一体化模式' : '工资表模式' }}
        </small>
      </div>
      <div class="header-actions">
        <el-button
          size="small"
          type="primary"
          plain
          :icon="Upload"
          :loading="stagingBusy"
          @click="uploadToUnifiedImportFolder"
        >
          上传 Excel / 照片
        </el-button>
        <el-button size="small" :icon="FolderOpened" @click="emit('openImportFolder')">
          数据导入
        </el-button>
        <el-button size="small" :loading="previewLoading" @click="runPreview()">重新测算</el-button>
      </div>
    </header>

    <el-steps :active="stepDisplayActive" finish-status="success" simple class="wizard-steps">
      <el-step title="1. 测算核对与微调" @click="activeStep = 0" />
      <el-step title="2. 生成表格与可选落账" @click="goToStep2AndGenerate(false)" />
    </el-steps>

    <!-- ==================== 步骤 1：参数导入、测算核对与微调 ==================== -->
    <div v-show="activeStep === 0" class="step-body">
      <!-- 紧凑一行核心参数 + 数据源状态条 -->
      <div
        class="compact-toolbar"
        :class="
          watcherBusyCount > 0 || showArchiveIssueBanner
            ? 'is-warn'
            : hasAnySource
              ? 'is-ok'
              : 'is-empty'
        "
      >
        <div class="toolbar-params">
          <label class="inline-param">
            <span>年度</span>
            <el-input-number
              v-model="adjustmentYear"
              :min="2020"
              :max="2040"
              size="small"
              controls-position="right"
              style="width: 96px"
              @change="runPreview()"
            />
          </label>
          <label class="inline-param">
            <span>兑现月</span>
            <el-date-picker
              v-model="cashOutYm"
              type="month"
              value-format="YYYY-MM"
              size="small"
              style="width: 120px"
              @change="runPreview()"
            />
          </label>
          <span class="toolbar-divider" />
          <template v-if="watcherBusyCount > 0">
            <el-tag size="small" type="warning" effect="dark">识别中 ({{ watcherBusyCount }})</el-tag>
          </template>
          <template v-else-if="hasAnySource">
            <el-tag size="small" :type="showArchiveIssueBanner ? 'warning' : 'success'" effect="plain">
              {{ mountedSourceSummary }}
            </el-tag>
            <el-tag
              v-if="preview"
              size="small"
              :type="preview.calculation.windowReadiness.missingMonths.length === 0 ? 'success' : 'warning'"
              effect="plain"
            >
              {{
                preview.calculation.windowReadiness.missingMonths.length === 0
                  ? '历史库齐全'
                  : `历史缺 ${preview.calculation.windowReadiness.missingMonths.length} 月`
              }}
            </el-tag>
          </template>
          <template v-else>
            <el-tag size="small" type="info" effect="plain">未载入 {{ adjustmentYear }} 年调资数据（可拖拽上传）</el-tag>
          </template>
        </div>

        <div class="toolbar-actions">
          <el-button
            v-if="showArchiveIssueBanner && firstIssueBatchId"
            size="small"
            type="warning"
            @click="calibrateArchiveBatch(firstIssueBatchId)"
          >
            立即校准 ({{ totalArchiveIssueCount }})
          </el-button>
          <el-button size="small" link type="primary" @click="showAdvancedConfig = !showAdvancedConfig">
            {{ showAdvancedConfig || !hasAnySource ? '收起数据源与参数 ▴' : '数据源与高级参数 ▾' }}
          </el-button>
        </div>
      </div>

      <!-- 可折叠高级参数、历史就绪度与数据源管理区（未载入数据源时默认展开） -->
      <div v-if="showAdvancedConfig || !hasAnySource" class="advanced-config-box">
        <div class="param-grid">
          <label class="param-item">
            <span>默认晋级起薪月</span>
            <el-date-picker
              v-model="defaultPromotionEffectiveYm"
              type="month"
              value-format="YYYY-MM"
              size="small"
              style="width: 136px"
              @change="runPreview()"
            />
          </label>
          <label class="param-item">
            <span>核算引擎模式</span>
            <el-select v-model="enginePreference" size="small" style="width: 210px" @change="runPreview()">
              <el-option value="auto" label="自动优先历史逐月实算（缺月降级）" />
              <el-option value="force_estimate" label="强制降级估算（全部打标）" />
            </el-select>
          </label>
          <div class="window-hint" style="align-self: end">{{ traceWindowSummary }}</div>
        </div>

        <!-- 历史工资库 12 月就绪明细 -->
        <div v-if="preview && preview.calculation.windowReadiness.months.length" class="month-badges">
          <span
            v-for="item in preview.calculation.windowReadiness.months"
            :key="item.ym"
            class="month-pill"
            :class="item.available ? 'pill-ok' : 'pill-missing'"
          >
            {{ item.ym }} {{ item.available ? '✓' : '缺' }}
          </span>
        </div>

        <!-- 双上传区 -->
        <div class="upload-grid">
          <div class="upload-box">
            <div class="upload-head">
              <strong>工资简表（可选）</strong>
              <div class="upload-head-btns">
                <el-button size="small" :type="currentBriefPath ? 'default' : 'primary'" @click="pickBriefFile">
                  {{ currentBriefPath ? '更换' : '选择简表' }}
                </el-button>
                <el-button v-if="currentBriefPath" size="small" link type="danger" @click="clearBriefFile">
                  清除
                </el-button>
              </div>
            </div>
            <div v-if="savedBriefs.length" class="saved-brief-bar">
              <el-select
                v-model="selectedSavedBriefId"
                size="small"
                placeholder="从本机历史简表库切换"
                style="flex: 1"
                @change="onSelectSavedBrief"
              >
                <el-option
                  v-for="item in savedBriefs"
                  :key="item.id"
                  :label="formatSavedBriefLabel(item)"
                  :value="item.id"
                />
              </el-select>
              <el-button
                v-if="selectedSavedBriefId"
                size="small"
                link
                type="danger"
                @click="deleteCurrentSavedBrief"
              >
                移除
              </el-button>
            </div>
            <div class="file-name">
              {{
                currentBriefPath
                  ? preview?.fileName || currentBriefPath
                  : archiveBatchIds.length || rosterPaths.length
                    ? '未选简表（已按右侧花名册/档案测算）'
                    : '未选择'
              }}
            </div>
          </div>

          <div class="upload-box">
            <div class="upload-head">
              <strong>花名册 / 工资档案</strong>
              <div class="upload-head-btns">
                <el-button size="small" type="primary" plain :loading="rosterLoading" @click="pickRosterFiles">
                  选花名册
                </el-button>
                <el-button size="small" plain @click="openArchivePicker">
                  补选档案
                </el-button>
              </div>
            </div>
            <div v-if="!rosterCards.length" class="muted">
              放入「数据导入」或点右上角「上传 Excel / 照片」即可自动识别载入。
            </div>
            <div v-else class="roster-list">
              <div
                v-for="roster in rosterCards"
                :key="roster.filePath || roster.sourceFileName"
                class="roster-card"
                :class="roster.approvalCheck.passed ? 'roster-ok' : 'roster-err'"
              >
                <div class="roster-card-head">
                  <div>
                    <el-tag size="small" effect="plain">{{ roster.rosterTypeLabel }}</el-tag>
                    <strong class="roster-name">{{ roster.sourceFileName }}</strong>
                  </div>
                  <div class="roster-card-actions">
                    <span class="muted" style="font-size: 12px">{{ roster.approvalCheck.parsedCount }}人</span>
                    <el-button
                      v-if="extractArchiveBatchId(roster.filePath)"
                      size="small"
                      link
                      :type="roster.approvalCheck.passed ? 'primary' : 'warning'"
                      @click="calibrateArchiveBatch(extractArchiveBatchId(roster.filePath))"
                    >
                      {{ roster.approvalCheck.passed ? '校准' : '立即校准' }}
                    </el-button>
                    <el-button size="small" link type="danger" @click="removeRoster(roster.filePath)">移除</el-button>
                  </div>
                </div>
                <div v-for="w in roster.approvalCheck.warnings" :key="w" class="roster-warn">{{ w }}</div>
              </div>
            </div>
          </div>
        </div>
      </div>

      <ArchivePayrollSourceDialog
        ref="archiveSourceRef"
        scene-label="年度调资"
        :default-year="adjustmentYear"
        @confirmed="onArchiveBatchesConfirmed"
      />

      <el-alert
        v-if="hasRosterApprovalFailure"
        type="error"
        :closable="false"
        show-icon
        title="存在花名册审批意见闭环核对异常，请核查是否存在漏行或差额"
      >
        <el-checkbox v-model="rosterAnomalyAcknowledged">
          我已核对上述花名册告警差异，确认仍继续测算与落账
        </el-checkbox>
      </el-alert>

      <!-- 简表未匹配人工指定 -->
      <div v-if="preview?.calculation.unmatchedBrief.length" class="sub-card">
        <strong class="warn-title">
          简表对不上在职台账（{{ preview.calculation.unmatchedBrief.length }} 人）：如系错别字或重名请在此指定，否则将隔离至非在职组
        </strong>
        <el-table :data="preview.calculation.unmatchedBrief" size="small" border max-height="220">
          <el-table-column prop="personCode" label="人员编号" width="120" />
          <el-table-column prop="name" label="简表姓名" width="96" />
          <el-table-column prop="rank" label="职级" width="96" />
          <el-table-column prop="reason" label="原因" min-width="200" show-overflow-tooltip />
          <el-table-column label="指定为在职人员" width="210">
            <template #default="{ row }">
              <el-select
                size="small"
                filterable
                clearable
                placeholder="选择在职人员"
                :model-value="assignments[row.personCode]"
                @update:model-value="(val: string) => assignUnmatched(row.personCode, val)"
              >
                <el-option
                  v-for="cand in row.candidates"
                  :key="'c:' + cand.idCard"
                  :label="`${cand.name}（建议）`"
                  :value="cand.idCard"
                />
                <el-option
                  v-for="person in preview.calculation.localOnly"
                  :key="person.idCard"
                  :label="person.name"
                  :value="person.idCard"
                />
              </el-select>
            </template>
          </el-table-column>
        </el-table>
      </div>

      <template v-if="preview">
        <!-- 顶部汇总 KPI 卡 -->
        <div class="kpi-grid">
          <div class="kpi-card">
            <span class="kpi-label">变动在职 / 非在职隔离</span>
            <strong class="kpi-val">
              {{ preview.calculation.summary.activeChangedCount }} 人
              <small>/ 隔离 {{ preview.calculation.summary.isolatedCount }} 人</small>
            </strong>
          </div>
          <div class="kpi-card">
            <span class="kpi-label">月度标准净增额</span>
            <strong class="kpi-val">
              {{ preview.calculation.summary.monthlyNetDeltaTotal >= 0 ? '+' : '' }}{{ preview.calculation.summary.monthlyNetDeltaTotal.toFixed(2) }} 元
            </strong>
            <small class="kpi-sub">
              岗{{ preview.calculation.summary.monthlyNetDeltaByField['岗位工资'].toFixed(0) }} /
              薪{{ preview.calculation.summary.monthlyNetDeltaByField['薪级工资'].toFixed(0) }} /
              津{{ preview.calculation.summary.monthlyNetDeltaByField['岗位津贴'].toFixed(0) }} /
              补{{ preview.calculation.summary.monthlyNetDeltaByField['生活补贴'].toFixed(0) }}
            </small>
          </div>
          <div class="kpi-card">
            <span class="kpi-label">补发总额（正数补发 / 负数补扣）</span>
            <strong class="kpi-val" :class="preview.calculation.summary.netBackpayTotal >= 0 ? 'money-pos' : 'money-neg'">
              净额 {{ preview.calculation.summary.netBackpayTotal >= 0 ? '+' : '' }}{{ preview.calculation.summary.netBackpayTotal.toFixed(2) }} 元
            </strong>
            <small class="kpi-sub">
              补发 +{{ preview.calculation.summary.positiveBackpayTotal.toFixed(2) }} ｜ 补扣 {{ preview.calculation.summary.negativeBackpayTotal.toFixed(2) }}
            </small>
          </div>
        </div>

        <!-- 筛选胶囊与全选操作 -->
        <div class="filter-bar">
          <el-radio-group v-model="activeFilter" size="small">
            <el-radio-button value="all">全部在职 ({{ preview.calculation.activeItems.length }})</el-radio-button>
            <el-radio-button value="warning">需核对告警 ({{ preview.calculation.summary.warningCount }})</el-radio-button>
            <el-radio-button value="estimated">降级估算 ({{ preview.calculation.summary.estimatedCount }})</el-radio-button>
            <el-radio-button value="probation">见习转正 ({{ preview.calculation.summary.probationCount }})</el-radio-button>
            <el-radio-button value="dual">
              双重津贴 ({{ preview.calculation.activeItems.filter((i) => i.hasDualAllowanceWarning).length }})
            </el-radio-button>
            <el-radio-button value="isolated">
              非在职隔离 ({{ preview.calculation.isolatedItems.length }})
            </el-radio-button>
          </el-radio-group>

          <div v-if="activeFilter !== 'isolated'" class="select-actions">
            <el-button size="small" @click="toggleSelectAllFiltered(true)">全选当前页</el-button>
            <el-button size="small" @click="toggleSelectAllFiltered(false)">取消全选</el-button>
          </div>
        </div>

        <!-- 在职变动核对主表 -->
        <el-table
          v-if="activeFilter !== 'isolated'"
          :data="filteredActiveItems"
          row-key="personKey"
          size="small"
          border
          max-height="420"
          :row-class-name="rowClassName"
        >
          <el-table-column label="纳入" width="54" align="center">
            <template #default="{ row }">
              <el-checkbox
                :model-value="row.selectedForApply"
                @change="(val: unknown) => toggleSelectPerson(row, Boolean(val))"
              />
            </template>
          </el-table-column>
          <el-table-column type="index" label="序" width="46" align="center" />
          <el-table-column prop="name" label="姓名" width="84" />
          <el-table-column prop="idCard" label="身份证号" width="166" show-overflow-tooltip />
          <el-table-column label="来源与状态" min-width="150">
            <template #default="{ row }">
              <div class="tag-group">
                <el-tag v-if="row.rosterVerified" type="success" size="small" effect="plain">花名册已核</el-tag>
                <el-tag v-else size="small" effect="plain">简表推定</el-tag>
                <el-tag v-if="row.manualAdjusted" type="primary" size="small" effect="plain">人工微调</el-tag>
                <el-tag v-if="row.isProbationConversion" type="warning" size="small" effect="plain">见习转正</el-tag>
                <el-tag v-if="row.hasDualAllowanceWarning" type="danger" size="small" effect="plain">双重津贴待拆</el-tag>
                <el-tag v-if="row.missingHistoryMonths.length" type="warning" size="small">
                  降级估算·缺{{ row.missingHistoryMonths.length }}月
                </el-tag>
              </div>
            </template>
          </el-table-column>
          <el-table-column label="标准月增减" min-width="175" show-overflow-tooltip>
            <template #default="{ row }">{{ formatDiffSummary(row) }}</template>
          </el-table-column>
          <el-table-column label="起薪月 / 补发月数" min-width="180" show-overflow-tooltip>
            <template #default="{ row }">{{ formatSegmentSummary(row) }}</template>
          </el-table-column>
          <el-table-column label="补发合计" width="108" align="right">
            <template #default="{ row }">
              <strong :class="row.totalBackpay >= 0 ? 'money-pos' : 'money-neg'">
                {{ row.totalBackpay >= 0 ? '+' : '' }}{{ row.totalBackpay.toFixed(2) }}
              </strong>
            </template>
          </el-table-column>
          <el-table-column label="操作" width="120" fixed="right" align="center">
            <template #default="{ row }">
              <el-button size="small" type="primary" link @click="openMonthlyDrawer(row)">
                逐月对照 / 调段
              </el-button>
            </template>
          </el-table-column>
        </el-table>

        <!-- 非在职 / 离校 / 未匹配隔离表 -->
        <div v-else class="sub-card">
          <el-alert
            type="warning"
            :closable="false"
            show-icon
            title="以下人员不在当期在职工资台账中（如年内调出、退休、停发或未匹配），已严格隔离禁止写入在职工资，仅导出至明细表 Sheet2。"
          />
          <el-table :data="preview.calculation.isolatedItems" size="small" border max-height="380">
            <el-table-column prop="name" label="姓名" width="90" />
            <el-table-column prop="personCode" label="人员编号" width="115" />
            <el-table-column prop="idCard" label="历史身份证号" width="166" />
            <el-table-column label="隔离类型" width="120">
              <template #default="{ row }">
                <el-tag :type="row.status === 'departed_or_inactive' ? 'warning' : 'info'" size="small">
                  {{ row.status === 'departed_or_inactive' ? '非在职/已离校' : '未匹配在职' }}
                </el-tag>
              </template>
            </el-table-column>
            <el-table-column label="测算参考补发额" width="120" align="right">
              <template #default="{ row }">{{ row.totalBackpay.toFixed(2) }}</template>
            </el-table-column>
            <el-table-column label="说明" min-width="220" show-overflow-tooltip>
              <template #default="{ row }">{{ row.warnings.join('；') }}</template>
            </el-table-column>
            <el-table-column label="明细" width="90" align="center">
              <template #default="{ row }">
                <el-button size="small" link type="primary" @click="openMonthlyDrawer(row)">查看逐月</el-button>
              </template>
            </el-table-column>
          </el-table>
        </div>

        <div class="step-footer">
          <el-button type="primary" :loading="exportAllLoading" @click="goToStep2AndGenerate(true)">
            下一步：自动生成表格 →
          </el-button>
        </div>
      </template>
    </div>

    <!-- ==================== 步骤 2：生成表格与可选落账 ==================== -->
    <div v-show="activeStep === 1" class="step-body">
      <template v-if="preview">
        <div class="action-card">
          <h3>一、已生成的年度调资与补发 Excel 表格（不修改本地在职工资）</h3>
          <div v-if="exportAllLoading" class="muted">
            正在自动生成变动明细表、财政补发工资.xls、一年一档兑现补发统计表及一体化工资-事业表，请稍候…
          </div>
          <template v-else-if="hasGeneratedExports">
            <div class="export-buttons">
              <el-button
                v-if="latestDetailExport"
                type="primary"
                @click="openPath(latestDetailExport.filePath)"
              >
                打开变动明细表.xlsx
              </el-button>
              <el-button
                v-if="latestFiscalExport"
                type="success"
                @click="openPath(latestFiscalExport.filePath)"
              >
                打开财政补发工资.xls（{{ selectedActiveItems.length }} 人）
              </el-button>
              <el-button
                v-if="latestAnnualStatsExport"
                type="warning"
                @click="openPath(latestAnnualStatsExport.filePath)"
              >
                打开一年一档统计表.xlsx
              </el-button>
              <el-button
                v-if="latestIntegratedSalaryExport"
                type="primary"
                plain
                @click="openPath(latestIntegratedSalaryExport.filePath)"
              >
                打开一体化工资-事业表.xls
              </el-button>
              <el-button
                v-if="latestOutputDir"
                :icon="FolderOpened"
                @click="openPath(latestOutputDir)"
              >
                打开输出目录
              </el-button>
              <el-button plain :loading="exportAllLoading" @click="handleExportAll">
                重新生成
              </el-button>
            </div>
            <div class="output-list">
              <div v-if="latestDetailExport" class="output-item">
                <button @click="openPath(latestDetailExport.filePath)">{{ latestDetailExport.filePath }}</button>
                <small>{{ latestDetailExport.messages.join(' ｜ ') }}</small>
              </div>
              <div v-if="latestFiscalExport" class="output-item">
                <button @click="openPath(latestFiscalExport.filePath)">{{ latestFiscalExport.filePath }}</button>
                <small>{{ latestFiscalExport.messages.join(' ｜ ') }}</small>
              </div>
              <div v-if="latestAnnualStatsExport" class="output-item">
                <button @click="openPath(latestAnnualStatsExport.filePath)">{{ latestAnnualStatsExport.filePath }}</button>
                <small>{{ latestAnnualStatsExport.messages.join(' ｜ ') }}</small>
              </div>
              <div v-if="latestIntegratedSalaryExport" class="output-item">
                <button @click="openPath(latestIntegratedSalaryExport.filePath)">{{ latestIntegratedSalaryExport.filePath }}</button>
                <small>{{ latestIntegratedSalaryExport.messages.join(' ｜ ') }}</small>
              </div>
            </div>
          </template>
          <div v-else class="export-buttons">
            <el-button type="primary" :loading="exportAllLoading" @click="handleExportAll">
              立即生成变动明细表 + 财政补发工资
            </el-button>
          </div>
        </div>

        <div class="action-card">
          <div class="apply-header-row">
            <h3>二、写入本地在职工资（可选，默认不写入）</h3>
            <el-button size="small" link type="primary" @click="showLocalApplyPanel = !showLocalApplyPanel">
              {{ showLocalApplyPanel ? '收起 ▴' : '展开落账选项 ▾' }}
            </el-button>
          </div>
          <template v-if="showLocalApplyPanel">
            <p class="muted">
              如仅需导出 Excel 表格，无需执行本步骤；确需同步本地「在职工资」台账时勾选写入项并确认（支持一键撤销）。
            </p>
            <template v-if="preview.mode === 'integrated'">
              <div class="apply-options">
                <el-checkbox v-model="applyStandards">更新在职工资四项标准（岗位工资、薪级工资、岗位津贴、生活补贴）</el-checkbox>
                <el-checkbox v-model="applyBasicBackpay">写入补发金额至「基本补发 / 补发工资」列（不触碰补扣/个税/社保）</el-checkbox>
                <el-radio-group v-if="applyBasicBackpay" v-model="basicBackpayMode" size="small">
                  <el-radio value="overwrite">覆盖当前补发值</el-radio>
                  <el-radio value="accumulate">累加到当前补发值</el-radio>
                </el-radio-group>
              </div>
              <div class="apply-summary">
                <span>待落账在职人员：<strong>{{ selectedActiveItems.length }} 人</strong>（非在职 {{ preview.calculation.isolatedItems.length }} 人已隔离）</span>
                <span>本次补发净额：<strong>{{ selectedBackpayNet >= 0 ? '+' : '' }}{{ selectedBackpayNet.toFixed(2) }} 元</strong></span>
              </div>
              <div class="export-buttons">
                <el-button
                  type="primary"
                  :loading="applyLoading"
                  :disabled="!canProceedApply || !selectedActiveItems.length || (!applyStandards && !applyBasicBackpay)"
                  @click="handleApplyAtomic"
                >
                  确认单事务原子落账（{{ selectedActiveItems.length }} 人）
                </el-button>
                <el-button :loading="revertLoading" @click="handleRevertLast">一键撤销上次写入</el-button>
              </div>
              <div v-if="applyResult" class="apply-result-box">
                <div v-for="msg in applyResult.messages" :key="msg">{{ msg }}</div>
              </div>
            </template>
            <el-alert
              v-else
              type="info"
              :closable="false"
              show-icon
              title="当前为「工资表模式」：请直接导出上方 Excel 表格核验，无需写入本地台账。"
            />
          </template>
        </div>

        <div class="step-footer">
          <el-button @click="activeStep = 0">← 返回步骤 1 核对与导出</el-button>
        </div>
      </template>
      <div v-else class="action-card">
        <p class="muted">请先在步骤 1 载入《工资相关数据简表》或调资花名册/工资档案完成测算。</p>
        <div><el-button type="primary" @click="activeStep = 0">返回步骤 1</el-button></div>
      </div>
    </div>

    <div v-if="isDraggingFiles" class="drop-overlay">
      <span>松开鼠标即可放入「数据导入」文件夹并自动识别测算</span>
    </div>

    <!-- 逐月实发对照与拆段抽屉 -->
    <BackpayMonthlyDrawer
      v-model="drawerVisible"
      :person="drawerPerson"
      :cash-out-ym="cashOutYm"
      :default-promotion-effective-ym="defaultPromotionEffectiveYm"
      @save-segments="onSaveDrawerSegments"
    />
  </section>
</template>

<style scoped>
.annual-wizard {
  position: relative;
  display: grid;
  gap: 10px;
}

.wizard-title-group {
  display: flex;
  align-items: baseline;
  gap: 10px;
  flex-wrap: wrap;
}

.compact-toolbar {
  padding: 8px 12px;
  border-radius: 8px;
  border: 1px solid var(--el-border-color);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.compact-toolbar.is-ok {
  background: #f0fdf4;
  border-color: #bbf7d0;
}

.compact-toolbar.is-warn {
  background: #fffbeb;
  border-color: #fde68a;
}

.compact-toolbar.is-empty {
  background: #f8fafc;
  border-style: dashed;
}

.toolbar-params,
.toolbar-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.inline-param {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12.5px;
  color: var(--el-text-color-regular);
}

.toolbar-divider {
  width: 1px;
  height: 16px;
  background: var(--el-border-color);
  margin: 0 2px;
}

.advanced-config-box {
  padding: 10px 12px;
  border-radius: 8px;
  border: 1px solid var(--el-border-color-lighter);
  background: #fafafa;
  display: grid;
  gap: 10px;
}

.apply-header-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.source-status-banner {
  padding: 12px 14px;
  border-radius: 8px;
  border: 1px solid var(--el-border-color);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  flex-wrap: wrap;
}

.source-status-banner.is-green {
  background: #f0fdf4;
  border-color: #86efac;
}

.source-status-banner.is-orange {
  background: #fffbeb;
  border-color: #fcd34d;
}

.source-status-banner.is-empty {
  background: #f8fafc;
  border-style: dashed;
}

.banner-main {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  flex: 1;
  min-width: 240px;
}

.status-dot {
  margin-top: 5px;
  width: 9px;
  height: 9px;
  border-radius: 50%;
  flex-shrink: 0;
}

.status-dot.is-green {
  background: #16a34a;
  box-shadow: 0 0 0 3px rgba(22, 163, 74, 0.18);
}

.status-dot.is-orange {
  background: #f59e0b;
  box-shadow: 0 0 0 3px rgba(245, 158, 11, 0.2);
}

.banner-text {
  display: grid;
  gap: 3px;
}

.banner-text strong {
  font-size: 13.5px;
  color: var(--el-text-color-primary);
}

.banner-text span {
  font-size: 12.5px;
  color: var(--el-text-color-regular);
}

.banner-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.drop-overlay {
  position: absolute;
  inset: 6px;
  z-index: 30;
  display: flex;
  align-items: center;
  justify-content: center;
  border: 2px dashed var(--el-color-primary);
  border-radius: 10px;
  background: rgba(239, 246, 255, 0.92);
  color: var(--el-color-primary);
  font-size: 15px;
  font-weight: 600;
  pointer-events: none;
}

.wizard-header {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 12px;
}

.wizard-header h2 {
  margin: 0;
  font-size: 17px;
}

.subtitle {
  color: var(--el-text-color-secondary);
}

.header-actions {
  display: flex;
  gap: 8px;
}

.wizard-steps {
  cursor: pointer;
}

.step-body {
  display: grid;
  gap: 14px;
}

.param-card,
.readiness-card,
.upload-box,
.sub-card,
.action-card {
  border: 1px solid var(--el-border-color-light);
  border-radius: 8px;
  background: var(--el-bg-color);
  padding: 12px 14px;
  display: grid;
  gap: 10px;
}

.saved-brief-bar {
  display: flex;
  align-items: center;
  gap: 8px;
}

.local-write-collapse {
  border: 1px solid var(--el-border-color-light);
  border-radius: 8px;
  overflow: hidden;
  background: var(--el-bg-color);
  padding: 0 14px;
}

.local-write-inner {
  display: grid;
  gap: 10px;
  padding-top: 6px;
}

.param-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 12px 18px;
  align-items: center;
}

.param-item {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
}

.window-hint {
  font-size: 12px;
  color: var(--el-color-primary);
}

.readiness-head,
.upload-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.month-badges {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.month-pill {
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 12px;
}

.pill-ok {
  background: #dcfce7;
  color: #166534;
}

.pill-missing {
  background: #fef3c7;
  color: #92400e;
}

.upload-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(280px, 1fr));
  gap: 12px;
}

.upload-head-btns,
.roster-card-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.file-name {
  font-weight: 600;
  word-break: break-all;
}

.roster-list {
  display: grid;
  gap: 8px;
}

.roster-card {
  padding: 8px 10px;
  border-radius: 6px;
  border: 1px solid var(--el-border-color-light);
  display: grid;
  gap: 4px;
}

.roster-ok {
  border-color: #86efac;
  background: #f0fdf4;
}

.roster-err {
  border-color: #fca5a5;
  background: #fef2f2;
}

.roster-card-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
}

.roster-name {
  margin-left: 6px;
  font-size: 13px;
}

.roster-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  align-items: center;
  font-size: 12px;
}

.roster-warn {
  font-size: 12px;
  color: #b91c1c;
}

.kpi-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: 10px;
}

.kpi-card {
  border: 1px solid var(--el-border-color-light);
  border-radius: 8px;
  padding: 10px 12px;
  display: grid;
  gap: 4px;
}

.kpi-label {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.kpi-val {
  font-size: 17px;
}

.kpi-sub {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.filter-bar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.select-actions {
  display: flex;
  gap: 6px;
}

.tag-group {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.money-pos {
  color: #15803d;
}

.money-neg {
  color: #b91c1c;
}

.warn-title {
  color: #b45309;
  font-size: 13px;
}

.muted {
  color: var(--el-text-color-secondary);
  font-size: 12px;
}

.action-card h3 {
  margin: 0;
  font-size: 15px;
}

.export-buttons {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}

.apply-options {
  display: grid;
  gap: 8px;
}

.apply-summary {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 18px;
  font-size: 13px;
  padding: 8px 10px;
  border-radius: 6px;
  background: var(--el-fill-color-light);
}

.apply-result-box {
  padding: 10px 12px;
  border-radius: 6px;
  background: #f0fdf4;
  border: 1px solid #86efac;
  color: #166534;
  font-size: 13px;
  display: grid;
  gap: 4px;
}

.output-list {
  display: grid;
  gap: 6px;
}

.output-item {
  display: grid;
  gap: 2px;
}

.output-item button {
  border: 0;
  background: transparent;
  color: #2563eb;
  text-align: left;
  cursor: pointer;
  padding: 0;
  font-size: 13px;
}

.step-footer {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
}

:deep(.brief-flag-row) {
  background: #fff7ed;
}

:deep(.brief-est-row) {
  background: #fefce8;
}
</style>
