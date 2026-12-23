<script setup lang="ts">
import PayrollSourceIndicator from './PayrollSourceIndicator.vue'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { Calendar, FolderOpened, Upload } from '@element-plus/icons-vue'
import ArchivePayrollSourceDialog from './ArchivePayrollSourceDialog.vue'
import type {
  ArchiveBatchPayrollSummary,
  ArchivePayrollYearReadiness
} from '@shared/archiveTypes'
import type {
  ImportWatcherStatus,
  IntegratedHistorySalaryPeriod,
  PerformancePayrollGenerateResult,
  SavedSalaryBriefSummary
} from '@shared/types'

const props = defineProps<{
  importWatcher?: ImportWatcherStatus | null
  active?: boolean
  yearReadiness?: ArchivePayrollYearReadiness | null
}>()

const emit = defineEmits<{
  refreshSources: [passive?: boolean]
  openImportFolder: []
}>()

const running = ref(false)
const stagingBusy = ref(false)
const isDraggingFiles = ref(false)
const now = new Date()
const firstYear = ref(now.getFullYear() - 1)
const firstMonth = ref(12)
const secondYear = ref(now.getFullYear())
const secondMonth = ref(now.getMonth() + 1)
const briefPath = ref('')
const briefName = ref('')
const briefClearedManually = ref(false)
const savedBriefs = ref<SavedSalaryBriefSummary[]>([])
const selectedSavedBriefId = ref('')
const archiveSourceRef = ref<InstanceType<typeof ArchivePayrollSourceDialog> | null>(null)
const archiveBatches = ref<ArchiveBatchPayrollSummary[]>([])
const ignoreArchiveCalibrationIssues = ref(false)
const dismissedBatchIds = ref<Set<string>>(new Set())
const localReadiness = ref<ArchivePayrollYearReadiness | null>(null)
const templatePath = ref('')
const templateName = ref('')
const preferArchivePriorDecBaseSalary = ref(true)
const showAdvancedSources = ref(false)
const result = ref<PerformancePayrollGenerateResult | null>(null)

let watcherPollTimer: number | null = null

const yearOptions = Array.from({ length: 8 }, (_, index) => new Date().getFullYear() - 5 + index)
const monthOptions = Array.from({ length: 12 }, (_, index) => index + 1)

const effectiveReadiness = computed<ArchivePayrollYearReadiness | null>(() => {
  if (localReadiness.value && localReadiness.value.year === secondYear.value) {
    return localReadiness.value
  }
  if (props.yearReadiness && props.yearReadiness.year === secondYear.value) {
    return props.yearReadiness
  }
  return null
})

const watcherBusyCount = computed(() => {
  const r = effectiveReadiness.value ?? props.yearReadiness
  if (!r) return 0
  return (r.watcherProcessingCount ?? 0) + (r.watcherQueueLength ?? 0)
})

const totalArchiveEntries = computed(() =>
  archiveBatches.value.reduce((acc, item) => acc + item.entryCount, 0)
)

const totalPendingIssues = computed(() =>
  archiveBatches.value.reduce((acc, item) => acc + item.issueCount, 0)
)

const hasMountedSources = computed(() => Boolean(briefPath.value || archiveBatches.value.length > 0))

const mountedSourceSummary = computed(() => {
  const parts: string[] = []
  if (briefName.value) parts.push(`简表《${briefName.value}》`)
  if (archiveBatches.value.length > 0) {
    parts.push(`工资档案 ${archiveBatches.value.length} 批 / ${totalArchiveEntries.value} 条`)
  }
  return parts.join(' + ')
})

const firstIssueBatchId = computed(
  () => archiveBatches.value.find((b) => b.issueCount > 0)?.batchId ?? ''
)

const dataSourceTier = computed<{
  level: 'preferred' | 'degraded' | 'basic'
  tagType: 'success' | 'warning' | 'info'
  label: string
  hint: string
}>(() => {
  const hasBrief = Boolean(briefPath.value)
  const hasArchive = archiveBatches.value.length > 0
  if (hasBrief && hasArchive) {
    return {
      level: 'preferred',
      tagType: 'success',
      label: '首选完整模式',
      hint: `${mountedSourceSummary.value}（档案定去年12月标准，简表+档案自动算分段）`
    }
  }
  if (hasBrief || hasArchive) {
    return {
      level: 'degraded',
      tagType: 'warning',
      label: '降级模式',
      hint: `${mountedSourceSummary.value}（已覆盖人员自动分段，未覆盖晋级行月数留空手填）`
    }
  }
  return {
    level: 'basic',
    tagType: 'info',
    label: '基础模式',
    hint: '仅用前后两月历史工资（年中晋级与缺月退休/调出月数留空手填，填后公式自动重算）'
  }
})

const resultOutputDir = computed(() => {
  const p = result.value?.filePath || ''
  return p ? p.replace(/[\\/][^\\/]+$/, '') : ''
})

function formatSavedBriefLabel(item: SavedSalaryBriefSummary): string {
  const cutoffText = item.cutoff ? `截止 ${item.cutoff}` : '未标截止'
  return `${item.fileName}（${cutoffText} · ${item.recordCount}人）`
}

async function loadSavedBriefs(autoMount = false): Promise<void> {
  try {
    const list = await window.salaryApi.listSavedSalaryBriefs()
    savedBriefs.value = list
    const matched = list.find((item) => item.storedPath === briefPath.value)
    if (matched) {
      selectedSavedBriefId.value = matched.id
      return
    }
    if (autoMount && !briefPath.value && !briefClearedManually.value) {
      const current = list.find((item) => item.isCurrent) ?? list[0]
      if (current) {
        briefPath.value = current.storedPath
        briefName.value = current.fileName
        selectedSavedBriefId.value = current.id
        return
      }
    }
    selectedSavedBriefId.value = ''
  } catch {
    // ignore
  }
}

async function archiveDetectedBriefInBackground(filePath: string): Promise<void> {
  if (!filePath) return
  try {
    const saved = await window.salaryApi.saveSalaryBriefToStore(filePath)
    const list = await window.salaryApi.listSavedSalaryBriefs()
    savedBriefs.value = list
    if (briefPath.value === filePath) {
      briefPath.value = saved.storedPath
      briefName.value = saved.fileName
      selectedSavedBriefId.value = saved.id
    }
  } catch {
    // ignore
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
    briefPath.value = target.storedPath
    briefName.value = target.fileName
    selectedSavedBriefId.value = target.id
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : String(error))
  }
}

function syncDetectedBriefFromWatcher(): void {
  const detectedPath = props.importWatcher?.annualAdjustment?.salaryBriefWorkbookPath
  const detectedName = props.importWatcher?.annualAdjustment?.salaryBriefWorkbookName
  if (detectedPath && !briefPath.value && !briefClearedManually.value) {
    briefPath.value = detectedPath
    briefName.value = detectedName || detectedPath.split(/[\\/]/).pop() || ''
    void archiveDetectedBriefInBackground(detectedPath)
  }
}

const manualBatchIds = new Set<string>()
function syncAutoMountedArchiveBatches(readiness: ArchivePayrollYearReadiness | null): void {
  if (!readiness || readiness.year !== secondYear.value) return
  const map = new Map<string, ArchiveBatchPayrollSummary>(
    archiveBatches.value
      .filter((b) => manualBatchIds.has(b.batchId) && !dismissedBatchIds.value.has(b.batchId))
      .map((item) => [item.batchId, item])
  )
  for (const batch of readiness.batches) {
    if (dismissedBatchIds.value.has(batch.batchId)) continue
    map.set(batch.batchId, batch)
  }
  archiveBatches.value = Array.from(map.values())
}

let readinessRequestSeq = 0
let readinessDisposed = false
let readinessInFlight: { year: number; promise: Promise<void> } | undefined

function fetchYearReadiness(targetYear = secondYear.value, passive = false): Promise<void> {
  if (readinessDisposed) return Promise.resolve()
  if (passive && props.yearReadiness?.year === targetYear) {
    localReadiness.value = props.yearReadiness
    syncAutoMountedArchiveBatches(props.yearReadiness)
    ensureWatcherPollingState()
    return Promise.resolve()
  }
  if (passive && readinessInFlight?.year === targetYear) return readinessInFlight.promise
  const sequence = ++readinessRequestSeq
  const promise = (async () => {
    try {
      const res = await window.salaryApi.payrollArchive.getYearReadiness(targetYear)
      if (readinessDisposed || sequence !== readinessRequestSeq || secondYear.value !== targetYear || res.year !== targetYear) return
      localReadiness.value = res
      syncAutoMountedArchiveBatches(res)
      ensureWatcherPollingState()
    } catch {
      // 无权限或未配置单位设置时静默忽略
    }
  })()
  const entry = { year: targetYear, promise }
  readinessInFlight = entry
  const clear = () => { if (readinessInFlight === entry) readinessInFlight = undefined }
  void promise.then(clear, clear)
  return promise
}

function ensureWatcherPollingState(): void {
  if (props.active !== false && watcherBusyCount.value > 0) {
    if (!watcherPollTimer) {
      watcherPollTimer = window.setInterval(() => {
        const year = secondYear.value
        // 父页面已读取当前年份时复用其推送；其他年份仍按实际目标年独立查询。
        if (props.yearReadiness?.year !== year) void fetchYearReadiness(year, true)
        emit('refreshSources', true)
      }, 2500)
    }
  } else if (watcherPollTimer) {
    window.clearInterval(watcherPollTimer)
    watcherPollTimer = null
  }
}

watch(
  () => props.importWatcher?.annualAdjustment?.salaryBriefWorkbookPath,
  () => {
    syncDetectedBriefFromWatcher()
  },
  { immediate: true }
)

watch(
  () => props.yearReadiness,
  (next) => {
    if (next && next.year === secondYear.value) {
      ++readinessRequestSeq
      localReadiness.value = next
      syncAutoMountedArchiveBatches(next)
      ensureWatcherPollingState()
    }
  },
  { immediate: true }
)

watch(secondYear, (nextYear) => {
  // 切换目标年份时，移除旧年份自动挂入的档案批次并自动加载新目标年份的档案批次
  dismissedBatchIds.value = new Set()
  manualBatchIds.clear()
  archiveBatches.value = []
  localReadiness.value = null
  void fetchYearReadiness(nextYear, true)
})

onMounted(async () => {
  await loadSavedBriefs(true)
  syncDetectedBriefFromWatcher()
  if (!readinessDisposed) void fetchYearReadiness(secondYear.value, true)
})

watch(() => props.active, active => {
  ensureWatcherPollingState()
  if (active && props.yearReadiness?.year !== secondYear.value) void fetchYearReadiness(secondYear.value, true)
})

onBeforeUnmount(() => {
  readinessDisposed = true
  ++readinessRequestSeq
  if (watcherPollTimer) {
    window.clearInterval(watcherPollTimer)
    watcherPollTimer = null
  }
})

function firstPeriod(): IntegratedHistorySalaryPeriod {
  return { year: firstYear.value, month: firstMonth.value }
}

function secondPeriod(): IntegratedHistorySalaryPeriod {
  return { year: secondYear.value, month: secondMonth.value }
}

function formatPeriod(period: IntegratedHistorySalaryPeriod): string {
  return `${period.year}年${period.month}月`
}

function validatePeriods(): { first: IntegratedHistorySalaryPeriod; second: IntegratedHistorySalaryPeriod } | null {
  const first = firstPeriod()
  const second = secondPeriod()
  if (first.year === second.year && first.month === second.month) {
    ElMessage.warning('请选择两个不同月份')
    return null
  }
  return { first, second }
}

async function uploadToUnifiedImportFolder(): Promise<void> {
  stagingBusy.value = true
  try {
    const res = await window.salaryApi.payrollArchive.pickAndStageToImportFolder({
      mode: 'all',
      title: '选择调资 Excel（工资简表）或审批表照片（将统一放入「数据导入」目录自动识别）'
    })
    if (res.cancelled) return
    briefClearedManually.value = false
    dismissedBatchIds.value = new Set()
    emit('refreshSources')
    await fetchYearReadiness(secondYear.value)
    if (res.stagedImagePaths.length > 0 && res.stagedExcelPaths.length > 0) {
      ElMessage.success(
        `已放入「数据导入」：${res.stagedExcelPaths.length} 份 Excel + ${res.stagedImagePaths.length} 张照片（后台正在自动识别）`
      )
    } else if (res.stagedImagePaths.length > 0) {
      ElMessage.success(
        `已将 ${res.stagedImagePaths.length} 张照片放入「数据导入」目录，后台自动识别完成后将自动载入`
      )
    } else if (res.stagedExcelPaths.length > 0) {
      ElMessage.success(`已将 ${res.stagedExcelPaths.length} 份 Excel 放入「数据导入」目录并自动检测`)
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
    emit('refreshSources')
    await fetchYearReadiness(secondYear.value)
    ElMessage.success(
      `已放入「数据导入」：${res.stagedExcelPaths.length} 份 Excel、${res.stagedImagePaths.length} 张照片`
    )
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : String(error))
  } finally {
    stagingBusy.value = false
  }
}

async function pickBriefFile(): Promise<void> {
  const picked = await window.salaryApi.chooseAnnualAdjustmentFiles({
    title: '选择《工资相关数据简表》（可选，用于自动计算晋级分段月数）',
    multi: false
  })
  if (!picked?.length) return
  briefClearedManually.value = false
  try {
    const saved = await window.salaryApi.saveSalaryBriefToStore(picked[0].filePath)
    briefPath.value = saved.storedPath
    briefName.value = saved.fileName
    await loadSavedBriefs(false)
    selectedSavedBriefId.value = saved.id
    ElMessage.success(
      `已归档到本地简表库：${saved.fileName}${saved.cutoff ? `（截止 ${saved.cutoff} · ${saved.recordCount}人）` : `（${saved.recordCount}人）`}`
    )
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : String(error))
  }
}

function clearBriefFile(): void {
  briefClearedManually.value = true
  briefPath.value = ''
  briefName.value = ''
  selectedSavedBriefId.value = ''
}

function openArchivePicker(): void {
  archiveSourceRef.value?.openArchivePicker(archiveBatches.value.map((b) => b.batchId))
}

function calibrateArchiveBatch(batchId: string): void {
  if (!batchId) return
  void archiveSourceRef.value?.openCalibrationForBatch(batchId)
}

function removeArchiveBatch(batchId: string): void {
  manualBatchIds.delete(batchId)
  dismissedBatchIds.value.add(batchId)
  archiveBatches.value = archiveBatches.value.filter((b) => b.batchId !== batchId)
}

function onArchiveBatchesConfirmed(
  summaries: ArchiveBatchPayrollSummary[],
  ignoreCalibrationIssues = false
): void {
  const map = new Map<string, ArchiveBatchPayrollSummary>(
    archiveBatches.value.map((item) => [item.batchId, item])
  )
  for (const sum of summaries) {
    manualBatchIds.add(sum.batchId)
    dismissedBatchIds.value.delete(sum.batchId)
    map.set(sum.batchId, sum)
  }
  archiveBatches.value = Array.from(map.values())
  ignoreArchiveCalibrationIssues.value = ignoreCalibrationIssues
  emit('refreshSources')
}

async function pickTemplateFile(): Promise<void> {
  const picked = await window.salaryApi.chooseAnnualAdjustmentFiles({
    title: '选择官方《奖励性绩效工资计算过渡表》.xlsx 模板（可选）',
    multi: false
  })
  if (!picked?.length) return
  if (!/\.xlsx$/i.test(picked[0].filePath)) {
    ElMessage.warning('过渡表模板请使用 .xlsx 格式（若是旧版 .xls 请先另存为 .xlsx）')
    return
  }
  templatePath.value = picked[0].filePath
  templateName.value = picked[0].fileName
}

function clearTemplateFile(): void {
  templatePath.value = ''
  templateName.value = ''
}

async function generateFromIntegrated(): Promise<void> {
  const periods = validatePeriods()
  if (!periods) return
  running.value = true
  result.value = null
  try {
    const next = await window.salaryApi.generatePerformancePayrollFromHistory({
      firstPeriod: periods.first,
      secondPeriod: periods.second,
      ...(briefPath.value ? { briefPath: briefPath.value } : {}),
      ...(archiveBatches.value.length
        ? {
            archiveBatchIds: archiveBatches.value.map((b) => b.batchId),
            ...(ignoreArchiveCalibrationIssues.value ? { ignoreArchiveCalibrationIssues: true } : {})
          }
        : {}),
      preferArchivePriorDecBaseSalary: preferArchivePriorDecBaseSalary.value,
      ...(templatePath.value ? { templatePath: templatePath.value } : {})
    })
    result.value = next
    ElMessage.success(`绩效工资已生成：${formatPeriod(periods.first)} → ${formatPeriod(periods.second)}`)
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '绩效工资生成失败')
  } finally {
    running.value = false
  }
}

async function openResult(): Promise<void> {
  if (!result.value?.filePath) return
  const error = await window.salaryApi.openLocalPath(result.value.filePath)
  if (error) ElMessage.error(`无法打开：${error}`)
}

async function openResultDir(): Promise<void> {
  if (!resultOutputDir.value) return
  const error = await window.salaryApi.openLocalPath(resultOutputDir.value)
  if (error) ElMessage.error(`无法打开目录：${error}`)
}
</script>

<template>
  <section
    class="performance-page"
    :class="{ 'is-dragging': isDraggingFiles }"
    @dragover.prevent="isDraggingFiles = true"
    @dragleave.prevent="isDraggingFiles = false"
    @drop.prevent="handleFileDrop"
  >
    <header class="performance-header">
      <div>
        <h1>
          绩效工资<PayrollSourceIndicator
            :year="secondYear"
            :busy="watcherBusyCount"
            :batches="archiveBatches"
            :brief="savedBriefs.find(item => item.storedPath === briefPath)"
          />
        </h1>
        <p class="performance-subtitle">
          仅含事业 001 基本工资批次；自动生成 16 列过渡表 + 总量申报表 + 差异提醒（支持拖拽上传 Excel / 审批表照片）。
        </p>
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
          数据导入目录
        </el-button>
      </div>
    </header>

    <section class="performance-panel">
      <div class="period-grid">
        <label>
          <span>前月（基本工资基数）</span>
          <div class="month-selects">
            <el-select v-model="firstYear" size="default">
              <el-option v-for="year in yearOptions" :key="year" :label="`${year}年`" :value="year" />
            </el-select>
            <el-select v-model="firstMonth" size="default">
              <el-option v-for="month in monthOptions" :key="month" :label="`${month}月`" :value="month" />
            </el-select>
          </div>
        </label>
        <label>
          <span>后月（最新津贴与在职核对）</span>
          <div class="month-selects">
            <el-select v-model="secondYear" size="default">
              <el-option v-for="year in yearOptions" :key="year" :label="`${year}年`" :value="year" />
            </el-select>
            <el-select v-model="secondMonth" size="default">
              <el-option v-for="month in monthOptions" :key="month" :label="`${month}月`" :value="month" />
            </el-select>
          </div>
        </label>
        <el-button
          type="primary"
          :icon="Calendar"
          :loading="running"
          @click="generateFromIntegrated"
        >
          生成绩效工资
        </el-button>
      </div>

      <!-- 紧凑数据源模式状态条 -->
      <div
        class="compact-source-bar"
        :class="
          watcherBusyCount > 0 || totalPendingIssues > 0
            ? 'is-warn'
            : dataSourceTier.level === 'preferred'
              ? 'is-ok'
              : 'is-muted'
        "
      >
        <div class="source-bar-left">
          <template v-if="watcherBusyCount > 0">
            <el-tag size="small" type="warning" effect="dark">识别中 ({{ watcherBusyCount }})</el-tag>
            <span class="source-bar-text">后台正在识别「数据导入」中的审批表照片，完成后自动载入…</span>
          </template>
          <template v-else>
            <el-tag size="small" :type="dataSourceTier.tagType" effect="plain">{{ dataSourceTier.label }}</el-tag>
            <span class="source-bar-text">{{ dataSourceTier.hint }}</span>
          </template>
        </div>
        <div class="source-bar-right">
          <el-button
            v-if="totalPendingIssues > 0 && firstIssueBatchId"
            size="small"
            type="warning"
            @click="calibrateArchiveBatch(firstIssueBatchId)"
          >
            立即校准 ({{ totalPendingIssues }})
          </el-button>
          <el-button size="small" link type="primary" @click="showAdvancedSources = !showAdvancedSources">
            {{ showAdvancedSources ? '收起数据源设置 ▴' : '更换简表 / 档案 / 模板 ▾' }}
          </el-button>
        </div>
      </div>

      <div class="prior-dec-toggle">
        <el-checkbox v-model="preferArchivePriorDecBaseSalary">
          发现去年12月未及时兑资时，默认按工资档案应执行标准修正前月基本工资（差异页留痕）
        </el-checkbox>
      </div>

      <!-- 可折叠高级数据源配置 -->
      <div v-if="showAdvancedSources" class="optional-files">
        <div class="optional-row">
          <div class="optional-info">
            <strong>工资简表</strong>
            <span class="optional-file-name">{{ briefName || '未选择' }}</span>
          </div>
          <div class="optional-actions">
            <el-select
              v-if="savedBriefs.length"
              v-model="selectedSavedBriefId"
              size="small"
              placeholder="切换本机已存简表"
              style="width: 220px"
              @change="onSelectSavedBrief"
            >
              <el-option
                v-for="item in savedBriefs"
                :key="item.id"
                :label="formatSavedBriefLabel(item)"
                :value="item.id"
              />
            </el-select>
            <el-button size="small" @click="pickBriefFile">{{ briefPath ? '更换简表' : '选择简表' }}</el-button>
            <el-button v-if="briefPath" size="small" link type="danger" @click="clearBriefFile">清除</el-button>
          </div>
        </div>

        <div class="optional-row">
          <div class="optional-info">
            <strong>工资档案批次</strong>
            <span class="optional-file-name">
              {{ archiveBatches.length ? `已关联 ${archiveBatches.length} 批（${totalArchiveEntries} 条）` : `暂无 ${secondYear} 年已识别档案` }}
            </span>
          </div>
          <div class="optional-actions">
            <el-button size="small" plain @click="openArchivePicker">从历史档案补选</el-button>
          </div>
        </div>

        <div v-if="archiveBatches.length" class="archive-batch-chips">
          <div v-for="batch in archiveBatches" :key="batch.batchId" class="archive-batch-chip">
            <div class="chip-main">
              <strong>{{ batch.title }}</strong>
              <span class="chip-meta">{{ batch.archiveYear }}年 · {{ batch.entryCount }}条</span>
              <el-tag
                size="small"
                :type="batch.issueCount === 0 ? 'success' : 'warning'"
                effect="plain"
              >
                {{ batch.issueCount === 0 ? '校验通过' : `待校准 ${batch.issueCount}` }}
              </el-tag>
            </div>
            <div class="chip-actions">
              <el-button
                size="small"
                link
                :type="batch.issueCount > 0 ? 'warning' : 'primary'"
                @click="calibrateArchiveBatch(batch.batchId)"
              >
                {{ batch.issueCount > 0 ? '校准' : '查看' }}
              </el-button>
              <el-button size="small" link type="danger" @click="removeArchiveBatch(batch.batchId)">移除</el-button>
            </div>
          </div>
        </div>

        <div class="optional-row">
          <div class="optional-info">
            <strong>自定义过渡表模板（.xlsx）</strong>
            <span class="optional-file-name">{{ templateName || '默认内置官方格式（含总量表）' }}</span>
          </div>
          <div class="optional-actions">
            <el-button size="small" @click="pickTemplateFile">{{ templatePath ? '更换模板' : '选择模板' }}</el-button>
            <el-button v-if="templatePath" size="small" link type="danger" @click="clearTemplateFile">清除</el-button>
          </div>
        </div>
      </div>
    </section>

    <div v-if="isDraggingFiles" class="drop-overlay">
      <span>松开鼠标即可放入「数据导入」文件夹并自动识别</span>
    </div>

    <ArchivePayrollSourceDialog
      ref="archiveSourceRef"
      scene-label="绩效工资"
      :default-year="secondYear"
      @confirmed="onArchiveBatchesConfirmed"
    />

    <section v-if="result" class="result-panel">
      <div class="result-main">
        <strong>
          已生成绩效工资表
          <el-tag v-if="result.usedTemplate" size="small" type="success" effect="plain" style="margin-left: 6px">官方模板</el-tag>
          <el-tag v-if="result.usedBrief" size="small" type="primary" effect="plain" style="margin-left: 6px">已联动调资分段</el-tag>
        </strong>
        <p>
          共 {{ result.rowCount }} 行（正常 {{ result.normalCount ?? (result.matchedCount - result.changedCount) }} 人 ·
          晋级 {{ result.changedCount }} 人 · 新进/调入 {{ result.firstMissingCount }} 人 ·
          退休/调出 {{ result.secondMissingCount }} 人），附差异提醒 {{ result.diffCount ?? 0 }} 条。
        </p>
        <p v-if="(result.priorDecMismatchCount ?? 0) > 0" class="prior-dec-warning">
          {{
            result.priorDecCorrected
              ? `已按档案应执行标准自动修正 ${result.priorDecMismatchCount} 人的前月基本工资（明细见「核对差异与提醒」页）。`
              : `提醒：检测到 ${result.priorDecMismatchCount} 人前月实发基本工资与档案应执行标准不一致（疑似去年12月未及时兑资），明细见「核对差异与提醒」页。`
          }}
        </p>
        <p class="path">{{ result.filePath }}</p>
      </div>
      <div class="result-actions">
        <el-button type="primary" size="small" @click="openResult">打开结果</el-button>
        <el-button size="small" :icon="FolderOpened" @click="openResultDir">打开目录</el-button>
      </div>
    </section>
  </section>
</template>

<style scoped>
.performance-page {
  position: relative;
  flex: 1;
  min-width: 0;
  padding: 18px;
  background: var(--surface);
  overflow: auto;
}

.performance-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--border);
}

.performance-header h1 {
  margin: 0;
  color: var(--text);
  font-size: 19px;
  font-weight: 650;
}

.performance-subtitle {
  margin: 4px 0 0;
  color: var(--text-3);
  font-size: 12.5px;
}

.header-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.compact-source-bar {
  margin-top: 12px;
  padding: 8px 12px;
  border-radius: 6px;
  border: 1px solid var(--border);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  font-size: 12.5px;
}

.compact-source-bar.is-ok {
  background: #f0fdf4;
  border-color: #bbf7d0;
}

.compact-source-bar.is-warn {
  background: #fffbeb;
  border-color: #fde68a;
}

.compact-source-bar.is-muted {
  background: #f8fafc;
}

.source-bar-left,
.source-bar-right {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.source-bar-text {
  color: var(--text-2);
}

.prior-dec-toggle {
  margin-top: 10px;
}

.result-main {
  flex: 1;
  min-width: 0;
}

.result-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.source-status-banner {
  margin-top: 14px;
  padding: 12px 14px;
  border-radius: var(--radius);
  border: 1px solid var(--border);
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
  color: var(--text);
}

.banner-text span {
  font-size: 12.5px;
  color: var(--text-2);
}

.banner-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.drop-overlay {
  position: absolute;
  inset: 10px;
  z-index: 30;
  display: flex;
  align-items: center;
  justify-content: center;
  border: 2px dashed var(--primary);
  border-radius: 10px;
  background: rgba(239, 246, 255, 0.92);
  color: var(--primary);
  font-size: 15px;
  font-weight: 600;
  pointer-events: none;
}

.performance-panel,
.result-panel {
  margin-top: 14px;
  padding: 14px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--surface);
}

.period-grid {
  display: flex;
  align-items: end;
  gap: 10px;
  flex-wrap: wrap;
}

.period-grid label {
  display: grid;
  gap: 4px;
}

.period-grid label span,
.note {
  color: var(--text-3);
  font-size: 12px;
}

.month-selects {
  display: flex;
  gap: 8px;
}

.month-selects .el-select:first-child {
  width: 116px;
}

.month-selects .el-select:last-child {
  width: 88px;
}

.optional-files {
  margin-top: 14px;
  padding-top: 12px;
  border-top: 1px dashed var(--border);
  display: grid;
  gap: 8px;
}

.optional-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.optional-info {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  font-size: 13px;
}

.optional-file-name {
  color: var(--text-3);
  font-size: 12px;
}

.optional-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}

.archive-batch-chips {
  display: grid;
  gap: 6px;
  padding: 6px 0 2px;
}

.archive-batch-chip {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 6px 10px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--bg-soft, #f8fafc);
  flex-wrap: wrap;
}

.chip-main {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 12px;
}

.chip-meta {
  color: var(--text-3);
}

.chip-actions {
  display: flex;
  align-items: center;
  gap: 4px;
}

.note {
  margin: 10px 0 0;
}

.result-panel {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 14px;
  border-color: var(--success);
  background: var(--success-soft);
}

.result-panel strong {
  color: var(--text);
  font-size: 14px;
}

.result-panel p {
  margin: 6px 0 0;
  color: var(--text-2);
  font-size: 13px;
}

.result-panel .path {
  color: var(--text-3);
  word-break: break-all;
}

.prior-dec-warning {
  margin-top: 8px !important;
  padding: 6px 10px;
  border-radius: 6px;
  background: #fffbeb;
  border: 1px solid #fcd34d;
  color: #92400e !important;
  font-size: 12.5px !important;
  font-weight: 500;
}
</style>
