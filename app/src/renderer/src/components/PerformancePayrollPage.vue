<script setup lang="ts">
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
  yearReadiness?: ArchivePayrollYearReadiness | null
}>()

const emit = defineEmits<{
  refreshSources: []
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
const preferArchivePriorDecBaseSalary = ref(false)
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
  return localReadiness.value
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

function syncAutoMountedArchiveBatches(readiness: ArchivePayrollYearReadiness | null): void {
  if (!readiness || readiness.year !== secondYear.value) return
  const map = new Map<string, ArchiveBatchPayrollSummary>(
    archiveBatches.value
      .filter((b) => b.archiveYear === secondYear.value || !dismissedBatchIds.value.has(b.batchId))
      .map((item) => [item.batchId, item])
  )
  for (const batch of readiness.batches) {
    if (dismissedBatchIds.value.has(batch.batchId)) continue
    map.set(batch.batchId, batch)
  }
  archiveBatches.value = Array.from(map.values())
}

async function fetchYearReadiness(targetYear = secondYear.value): Promise<void> {
  try {
    const res = await window.salaryApi.payrollArchive.getYearReadiness(targetYear)
    localReadiness.value = res
    syncAutoMountedArchiveBatches(res)
    ensureWatcherPollingState()
  } catch {
    // 无权限或未配置单位设置时静默忽略
  }
}

function ensureWatcherPollingState(): void {
  if (watcherBusyCount.value > 0) {
    if (!watcherPollTimer) {
      watcherPollTimer = window.setInterval(() => {
        void fetchYearReadiness(secondYear.value)
        emit('refreshSources')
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
  archiveBatches.value = []
  void fetchYearReadiness(nextYear)
})

onMounted(async () => {
  await loadSavedBriefs(true)
  syncDetectedBriefFromWatcher()
  void fetchYearReadiness(secondYear.value)
})

onBeforeUnmount(() => {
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
      ...(preferArchivePriorDecBaseSalary.value ? { preferArchivePriorDecBaseSalary: true } : {}),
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
        <h1>绩效工资</h1>
        <p class="performance-warning">
          只含工资类别为“事业”的 001 基本工资批次；基本工资取前月，岗位津贴与生活补贴取后月（或所选简表最新标准），全表采用原生 Excel 公式与合计行。
        </p>
      </div>
    </header>

    <!-- 调资档案 / 数据导入自动就绪提示条 -->
    <section
      class="source-status-banner"
      :class="
        watcherBusyCount > 0 || totalPendingIssues > 0
          ? 'is-orange'
          : hasMountedSources
            ? 'is-green'
            : 'is-empty'
      "
    >
      <div class="banner-main">
        <template v-if="watcherBusyCount > 0">
          <span class="status-dot is-orange" />
          <div class="banner-text">
            <strong>正在后台识别「数据导入」中的审批表照片（剩余 {{ watcherBusyCount }} 项）…</strong>
            <span>识别并对照官方工资标准表校准完成后，将自动挂入下方列表。</span>
          </div>
        </template>
        <template v-else-if="hasMountedSources && totalPendingIssues > 0">
          <span class="status-dot is-orange" />
          <div class="banner-text">
            <strong>已自动载入 {{ secondYear }} 年调资数据（{{ mountedSourceSummary }}），其中 {{ totalPendingIssues }} 条待校准</strong>
            <span>个别数字与官方标准表不一致，建议先点「立即校准」核对后再生成绩效工资。</span>
          </div>
        </template>
        <template v-else-if="hasMountedSources">
          <span class="status-dot is-green" />
          <div class="banner-text">
            <strong>已自动载入 {{ secondYear }} 年调资数据（{{ mountedSourceSummary }}）</strong>
            <span>若当年所有调资审批表均已扫描入库，无需再传 Excel，可直接点击下方「生成绩效工资」；如有漏扫可继续上传或放入「数据导入」文件夹。</span>
          </div>
        </template>
        <template v-else>
          <div class="banner-text">
            <strong>尚未检测到 {{ secondYear }} 年调资档案或简表 Excel</strong>
            <span>可直接在此上传 Excel（工资简表）或审批表照片，也可直接将文件放入「数据导入」文件夹自动识别（未传时年中晋级将留空月数供手填）。</span>
          </div>
        </template>
      </div>

      <div class="banner-actions">
        <el-button
          v-if="totalPendingIssues > 0 && firstIssueBatchId"
          size="small"
          type="warning"
          @click="calibrateArchiveBatch(firstIssueBatchId)"
        >
          立即校准 ({{ totalPendingIssues }})
        </el-button>
        <el-button
          size="small"
          type="primary"
          :plain="hasMountedSources"
          :icon="Upload"
          :loading="stagingBusy"
          @click="uploadToUnifiedImportFolder"
        >
          上传 Excel / 照片
        </el-button>
        <el-button size="small" :icon="FolderOpened" @click="emit('openImportFolder')">
          打开数据导入
        </el-button>
      </div>
    </section>

    <section class="performance-panel">
      <div class="period-grid">
        <label>
          <span>前月工资（基本工资基数）</span>
          <div class="month-selects">
            <el-select v-model="firstYear">
              <el-option v-for="year in yearOptions" :key="year" :label="`${year}年`" :value="year" />
            </el-select>
            <el-select v-model="firstMonth">
              <el-option v-for="month in monthOptions" :key="month" :label="`${month}月`" :value="month" />
            </el-select>
          </div>
        </label>
        <label>
          <span>后月工资（最新津贴与人员核对）</span>
          <div class="month-selects">
            <el-select v-model="secondYear">
              <el-option v-for="year in yearOptions" :key="year" :label="`${year}年`" :value="year" />
            </el-select>
            <el-select v-model="secondMonth">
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

      <div class="optional-files">
        <div class="optional-row">
          <div class="optional-info">
            <strong>工资相关数据简表（可选）</strong>
            <span class="optional-file-name">{{ briefName || '未选择（已归档到本地简表库后将自动载入）' }}</span>
          </div>
          <div class="optional-actions">
            <el-select
              v-if="savedBriefs.length"
              v-model="selectedSavedBriefId"
              size="small"
              placeholder="切换本机已存简表"
              style="width: 240px"
              @change="onSelectSavedBrief"
            >
              <el-option
                v-for="item in savedBriefs"
                :key="item.id"
                :label="formatSavedBriefLabel(item)"
                :value="item.id"
              />
            </el-select>
            <el-button size="small" @click="pickBriefFile">{{ briefPath ? '更换简表' : '单独选简表' }}</el-button>
            <el-button v-if="briefPath" size="small" link type="danger" @click="clearBriefFile">清除</el-button>
          </div>
        </div>

        <div class="optional-row">
          <div class="optional-info">
            <strong>已关联工资档案批次（可选）</strong>
            <span class="optional-file-name">
              {{ archiveBatches.length ? `已关联 ${archiveBatches.length} 个批次（共 ${totalArchiveEntries} 条）` : `暂无 ${secondYear} 年已识别档案批次` }}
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
              <span class="chip-meta">{{ batch.archiveYear }}年 · {{ batch.entryCount }} 条</span>
              <el-tag
                size="small"
                :type="batch.issueCount === 0 ? 'success' : 'warning'"
                effect="plain"
              >
                {{ batch.issueCount === 0 ? '标准表校验通过' : `待校准 ${batch.issueCount} 条` }}
              </el-tag>
            </div>
            <div class="chip-actions">
              <el-button
                size="small"
                link
                :type="batch.issueCount > 0 ? 'warning' : 'primary'"
                @click="calibrateArchiveBatch(batch.batchId)"
              >
                {{ batch.issueCount > 0 ? '立即校准' : '查看/校准' }}
              </el-button>
              <el-button size="small" link type="danger" @click="removeArchiveBatch(batch.batchId)">移除</el-button>
            </div>
          </div>
        </div>

        <div class="optional-row">
          <div class="optional-info">
            <strong>过渡表官方模板（.xlsx，可选）</strong>
            <span class="optional-file-name">{{ templateName || '未选择（默认输出 16 列过渡表 + 总量申报表 + 核对差异与提醒）' }}</span>
          </div>
          <div class="optional-actions">
            <el-button size="small" @click="pickTemplateFile">{{ templatePath ? '更换模板' : '选择模板' }}</el-button>
            <el-button v-if="templatePath" size="small" link type="danger" @click="clearTemplateFile">清除</el-button>
          </div>
        </div>

        <div class="optional-row">
          <el-checkbox v-model="preferArchivePriorDecBaseSalary">
            去年12月调资未及时兑资时，按工资档案应执行标准修正前月基本工资（默认仅提醒不覆盖）
          </el-checkbox>
        </div>
      </div>

      <p class="note">
        缺月份时先到历史工资信息表同步；调资档案或简表载入后自动按起薪年月拆分年中晋级分段月数并处理次年执行。
      </p>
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
      <div>
        <strong>
          已生成绩效工资表
          <el-tag v-if="result.usedTemplate" size="small" type="success" effect="plain" style="margin-left: 6px">已套用官方过渡表模板</el-tag>
          <el-tag v-if="result.usedBrief" size="small" type="primary" effect="plain" style="margin-left: 6px">已联动调资数据自动分段</el-tag>
        </strong>
        <p>
          输出 {{ result.rowCount }} 行（正常 {{ result.normalCount ?? (result.matchedCount - result.changedCount) }} 人，
          晋级分段 {{ result.changedCount }} 人，新进/调入 {{ result.firstMissingCount }} 人，
          退休/调出/缺失 {{ result.secondMissingCount }} 人），附「核对差异与提醒」{{ result.diffCount ?? 0 }} 条。
        </p>
        <p>
          前月符合条件 {{ result.firstEligibleCount }} 人、排除 {{ result.firstExcludedCount }} 人；
          后月符合条件 {{ result.secondEligibleCount }} 人、排除 {{ result.secondExcludedCount }} 人。
        </p>
        <p v-if="(result.priorDecMismatchCount ?? 0) > 0" class="prior-dec-warning">
          {{
            result.priorDecCorrected
              ? `已按档案应执行标准自动修正 ${result.priorDecMismatchCount} 人的前月基本工资（明细见「核对差异与提醒」页）。`
              : `提醒：检测到 ${result.priorDecMismatchCount} 人前月实发基本工资与档案应执行标准不一致（疑似去年12月未及时兑资）。明细见「核对差异与提醒」页，如需按档案标准修正可勾选上方选项后重新生成。`
          }}
        </p>
        <p class="path">{{ result.filePath }}</p>
      </div>
      <el-button :icon="FolderOpened" @click="openResult">打开结果</el-button>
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
  padding-bottom: 16px;
  border-bottom: 1px solid var(--border);
}

.performance-header h1 {
  margin: 0;
  color: var(--text);
  font-size: 20px;
  font-weight: 650;
}

.performance-header p {
  margin: 6px 0 0;
  color: var(--text-3);
  font-size: 13px;
}

.performance-warning {
  font-weight: 600;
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
