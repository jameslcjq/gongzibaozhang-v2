<script setup lang="ts">
import { computed, ref } from 'vue'
import { ElMessage } from 'element-plus'
import type {
  ArchiveBatchCalibrationRowIssue,
  ArchiveBatchPayrollSummary,
  ArchiveBatchSummary
} from '@shared/archiveTypes'

const props = withDefaults(
  defineProps<{
    sceneLabel?: string
    defaultYear?: number
  }>(),
  {
    sceneLabel: '业务计算',
    defaultYear: () => new Date().getFullYear()
  }
)

const emit = defineEmits<{
  confirmed: [summaries: ArchiveBatchPayrollSummary[], ignoreCalibrationIssues: boolean]
}>()

const visible = ref(false)
const mode = ref<'pick' | 'calibrate'>('pick')
const loading = ref(false)
const ocrBusyText = ref('')

// 档案批次选择状态
const allBatches = ref<ArchiveBatchSummary[]>([])
const yearFilter = ref<'all' | number>('all')
const checkedBatchIds = ref<string[]>([])

// 标准表校准介入状态
const activeSummaries = ref<ArchiveBatchPayrollSummary[]>([])
const selectedIssueKey = ref('')
const editCells = ref<string[]>([])
const savingFix = ref(false)
const previewDataUrl = ref('')
const previewLoading = ref(false)

const recognizedBatches = computed(() =>
  allBatches.value.filter((b) => b.recognizedPageCount > 0)
)

const availableYears = computed(() => {
  const set = new Set<number>()
  for (const b of recognizedBatches.value) {
    (b.payrollYears ?? b.businessYears ?? [b.archiveYear]).forEach(y=>set.add(y))
  }
  return Array.from(set).sort((a, b) => b - a)
})

const filteredBatches = computed(() => {
  if (yearFilter.value === 'all') return recognizedBatches.value
  return recognizedBatches.value.filter((b) => (b.payrollYears ?? b.businessYears ?? [b.archiveYear]).includes(Number(yearFilter.value)))
})

const allCalibrationIssues = computed<Array<ArchiveBatchCalibrationRowIssue & { key: string }>>(() => {
  const list: Array<ArchiveBatchCalibrationRowIssue & { key: string }> = []
  for (const sum of activeSummaries.value) {
    for (const item of sum.issues) {
      list.push({ ...item, key: `${item.batchId}:${item.pageId}:${item.rowId}` })
    }
  }
  return list
})

const currentIssue = computed(() => {
  if (!allCalibrationIssues.value.length) return null
  return (
    allCalibrationIssues.value.find((it) => it.key === selectedIssueKey.value) ??
    allCalibrationIssues.value[0]
  )
})

const totalEntries = computed(() =>
  activeSummaries.value.reduce((acc, s) => acc + s.entryCount, 0)
)

const totalAutoVerified = computed(() =>
  activeSummaries.value.reduce((acc, s) => acc + s.autoVerifiedCount, 0)
)

let previewRequest = 0
async function loadIssuePreview(issue: ArchiveBatchCalibrationRowIssue | null): Promise<void> {
  const request = ++previewRequest
  previewDataUrl.value = ''
  if (!issue) {
    editCells.value = []
    previewLoading.value = false
    return
  }
  editCells.value = [...issue.cells]
  previewLoading.value = true
  try {
    const [res, detail] = await Promise.all([
      window.salaryApi.payrollArchive.viewOriginal(issue.fileId),
      window.salaryApi.payrollArchive.getPageDetail(issue.pageId)
    ])
    if (request !== previewRequest) return
    const turn = detail.layoutMeta?.turn ?? 0
    if (!turn) {
      previewDataUrl.value = res.dataUrl
      return
    }
    const img = new Image()
    img.src = res.dataUrl
    await img.decode()
    if (request !== previewRequest) return
    const canvas = document.createElement('canvas')
    canvas.width = turn % 2 ? img.naturalHeight : img.naturalWidth
    canvas.height = turn % 2 ? img.naturalWidth : img.naturalHeight
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.translate(canvas.width / 2, canvas.height / 2)
    ctx.rotate(turn * Math.PI / 2)
    ctx.drawImage(img, -img.naturalWidth / 2, -img.naturalHeight / 2)
    previewDataUrl.value = canvas.toDataURL('image/jpeg', 0.92)
  } catch {
    if (request === previewRequest) previewDataUrl.value = ''
  } finally {
    if (request === previewRequest) previewLoading.value = false
  }
}

async function selectIssue(item: ArchiveBatchCalibrationRowIssue & { key: string }): Promise<void> {
  selectedIssueKey.value = item.key
  await loadIssuePreview(item)
}

function applySuggestedValue(cellIndex: number | null, value: number): void {
  if (cellIndex === null || cellIndex < 0) return
  while (editCells.value.length <= cellIndex) editCells.value.push('')
  editCells.value[cellIndex] = String(value)
}

async function saveCurrentIssueFix(): Promise<void> {
  const target = currentIssue.value
  if (!target) return
  savingFix.value = true
  try {
    await window.salaryApi.payrollArchive.fixRowAndRematch({
      pageId: target.pageId,
      rowId: target.rowId,
      runId: target.runId,
      reviewedCells: editCells.value.map((c) => String(c ?? ''))
    })
    const refreshed = await window.salaryApi.payrollArchive.extractPayrollBatch(target.batchId)
    activeSummaries.value = activeSummaries.value.map((s) =>
      s.batchId === target.batchId ? refreshed : s
    )
    ElMessage.success(`已保存「${target.name}」修正并重新通过标准表校准`)
    const next = allCalibrationIssues.value[0] ?? null
    selectedIssueKey.value = next?.key ?? ''
    await loadIssuePreview(next)
    if (allCalibrationIssues.value.length === 0) {
      ElMessage.success('全部校准异常已清除，可直接确认参与计算')
    }
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : String(error))
  } finally {
    savingFix.value = false
  }
}

function finishCalibration(): void {
  const ignoreIssues = allCalibrationIssues.value.length > 0
  visible.value = false
  emit('confirmed', [...activeSummaries.value], ignoreIssues)
}

async function openArchivePicker(existingBatchIds: string[] = []): Promise<void> {
  mode.value = 'pick'
  visible.value = true
  loading.value = true
  ocrBusyText.value = ''
  try {
    allBatches.value = await window.salaryApi.payrollArchive.listBatches()
    checkedBatchIds.value = [...existingBatchIds]
    const targetYr = props.defaultYear
    yearFilter.value = availableYears.value.includes(targetYr) ? targetYr : 'all'
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : String(error))
  } finally {
    loading.value = false
  }
}

async function confirmPickedBatches(): Promise<void> {
  if (!checkedBatchIds.value.length) {
    ElMessage.warning('请至少勾选 1 个已识别的工资档案批次')
    return
  }
  loading.value = true
  try {
    const summaries: ArchiveBatchPayrollSummary[] = []
    for (const id of checkedBatchIds.value) {
      summaries.push(await window.salaryApi.payrollArchive.extractPayrollBatch(id))
    }
    activeSummaries.value = summaries
    const issues = allCalibrationIssues.value
    if (issues.length === 0) {
      visible.value = false
      const total = summaries.reduce((acc, s) => acc + s.entryCount, 0)
      ElMessage.success(`已引入 ${summaries.length} 个档案批次（${total} 条全部通过标准表自动校准）`)
      emit('confirmed', summaries, false)
    } else {
      mode.value = 'calibrate'
      selectedIssueKey.value = issues[0].key
      await loadIssuePreview(issues[0])
    }
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : String(error))
  } finally {
    loading.value = false
  }
}

async function runPhotoOcrImport(batchPrefix: string): Promise<void> {
  const now = new Date()
  const stamp = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
  const batchName = `${stamp} ${batchPrefix}`

  try {
    const imported = await window.salaryApi.payrollArchive.pickAndImport(batchName)
    if ('cancelled' in imported) return

    mode.value = 'calibrate'
    visible.value = true
    loading.value = true
    ocrBusyText.value = `正在离线识别 ${imported.importedCount || imported.items.length} 页扫描照片并对照官方标准表自动校准…`

    const ocrRes = await window.salaryApi.payrollArchive.runBatchOcr({
      batchId: imported.batchId,
      onlyUnprocessed: true
    })
    ocrBusyText.value = ''
    if (ocrRes.failedCount > 0 && ocrRes.succeededCount === 0) {
      ElMessage.warning(`照片识别失败 ${ocrRes.failedCount} 页，请检查图片清晰度或到「工资档案」旋转重识`)
    }

    const summary = await window.salaryApi.payrollArchive.extractPayrollBatch(imported.batchId)
    activeSummaries.value = [summary]
    const issues = allCalibrationIssues.value
    if (issues.length === 0) {
      visible.value = false
      ElMessage.success(
        `照片识别并自动校准完成：共提取 ${summary.entryCount} 条记录（标准表校验全部通过，已同步留档并加入${props.sceneLabel}）`
      )
      emit('confirmed', [summary], false)
    } else {
      selectedIssueKey.value = issues[0].key
      await loadIssuePreview(issues[0])
      ElMessage.warning(
        `识别完成：${summary.autoVerifiedCount} 条已自动校准通过，另有 ${issues.length} 条与官方标准表不一致，请核对修正`
      )
    }
  } catch (error) {
    visible.value = false
    ElMessage.error(error instanceof Error ? error.message : String(error))
  } finally {
    loading.value = false
    ocrBusyText.value = ''
  }
}

async function openCalibrationForBatch(batchId: string): Promise<void> {
  mode.value = 'calibrate'
  visible.value = true
  loading.value = true
  ocrBusyText.value = ''
  try {
    const summary = await window.salaryApi.payrollArchive.extractPayrollBatch(batchId)
    activeSummaries.value = [summary]
    const first = allCalibrationIssues.value[0] ?? null
    selectedIssueKey.value = first?.key ?? ''
    await loadIssuePreview(first)
  } catch (error) {
    visible.value = false
    ElMessage.error(error instanceof Error ? error.message : String(error))
  } finally {
    loading.value = false
  }
}

defineExpose({
  openArchivePicker,
  runPhotoOcrImport,
  openCalibrationForBatch
})
</script>

<template>
  <el-dialog
    v-model="visible"
    :title="mode === 'pick' ? `从工资档案引入已识别批次（${sceneLabel}）` : `照片识别标准表交叉校准（${sceneLabel}）`"
    :width="mode === 'pick' ? '640px' : '980px'"
    top="5vh"
    :close-on-click-modal="false"
  >
    <div v-loading="loading" :element-loading-text="ocrBusyText || '加载中…'">
      <!-- 模式 1：挑选工资档案已识别批次 -->
      <template v-if="mode === 'pick'">
        <div class="picker-toolbar">
          <span class="picker-tip">
            勾选已在「工资档案」识别好的调资/职称变动/定级批次，系统自动按官方标准表校准后直接参与{{ sceneLabel }}。
          </span>
          <el-select v-if="availableYears.length > 1" v-model="yearFilter" size="small" style="width: 110px">
            <el-option label="全部年份" value="all" />
            <el-option v-for="y in availableYears" :key="y" :label="y ? y+'年' : '年份待确认'"  :value="y" />
          </el-select>
        </div>

        <div v-if="!filteredBatches.length" class="empty-box">
          暂无已识别的工资档案批次；您也可以直接点击外部「选照片自动识别」现场拍照识别。
        </div>

        <el-checkbox-group v-else v-model="checkedBatchIds" class="batch-check-list">
          <label
            v-for="b in filteredBatches"
            :key="b.batchId"
            class="batch-check-card"
            :class="{ checked: checkedBatchIds.includes(b.batchId) }"
          >
            <el-checkbox :value="b.batchId">
              <div class="batch-card-content">
                <div class="batch-card-top">
                  <el-tag size="small" effect="plain" type="primary">{{ (b.payrollYears ?? b.businessYears ?? [b.archiveYear]).map(y=>y ? y+'年' : '待确认').join('、') }}</el-tag>
                  <strong>{{ b.title || b.batchId }}</strong>
                  <el-tag size="small" :type="b.recognizedPageCount >= b.pageCount ? 'success' : 'warning'" effect="light">
                    已识别 {{ b.recognizedPageCount }}/{{ b.pageCount }} 页
                  </el-tag>
                </div>
                <div class="batch-card-sub">
                  已匹配 {{ b.boundRowCount }} 条 / 共 {{ b.rowCount }} 行
                </div>
              </div>
            </el-checkbox>
          </label>
        </el-checkbox-group>
      </template>

      <!-- 模式 2：官方标准表校准介入（仅异常项需要人工确认） -->
      <template v-else>
        <div class="cal-summary-bar">
          <div>
            共提取 <strong>{{ totalEntries }}</strong> 条记录，
            自动通过官方标准表校准 <strong class="ok-num">{{ totalAutoVerified }}</strong> 条，
            待人工核对 <strong :class="allCalibrationIssues.length ? 'err-num' : 'ok-num'">{{ allCalibrationIssues.length }}</strong> 条
          </div>
          <el-tag v-if="allCalibrationIssues.length === 0" type="success" size="small">全部通过校准 ✓</el-tag>
          <el-tag v-else type="warning" size="small">仅需修正下方标红差异项</el-tag>
        </div>

        <div v-if="allCalibrationIssues.length === 0" class="cal-all-ok">
          <strong>当前批次所有记录均已与官方岗位工资、薪级工资、津补贴标准表及算式核对一致。</strong>
          <span>点击右下角「确认参与计算」即可直接载入。</span>
        </div>

        <div v-else class="cal-grid">
          <div class="cal-left">
            <div class="cal-issue-list">
              <button
                v-for="item in allCalibrationIssues"
                :key="item.key"
                type="button"
                class="cal-issue-btn"
                :class="{ active: currentIssue?.key === item.key }"
                @click="selectIssue(item)"
              >
                <span class="cal-issue-name">第{{ item.pageNo }}页 · {{ item.name }}</span>
                <el-tag size="small" type="danger" effect="plain">{{ item.issues.length }} 项差异</el-tag>
              </button>
            </div>

            <div v-if="currentIssue" class="cal-editor">
              <div class="cal-alerts">
                <div v-for="(iss, idx) in currentIssue.issues" :key="idx" class="cal-alert-row">
                  <span class="cal-alert-text">{{ iss.message }}</span>
                  <div v-if="iss.cellIndex !== null && iss.suggestedValues.length" class="cal-sug-btns">
                    <el-button
                      v-for="sv in iss.suggestedValues"
                      :key="sv"
                      size="small"
                      type="primary"
                      plain
                      @click="applySuggestedValue(iss.cellIndex, sv)"
                    >
                      改用标准值 {{ sv }}
                    </el-button>
                  </div>
                </div>
              </div>

              <div class="cal-fields-grid">
                <div v-for="(val, idx) in editCells" :key="idx" class="cal-field">
                  <label :class="{ 'is-flagged': currentIssue.issues.some((i) => i.cellIndex === idx) }">
                    {{ currentIssue.headings[idx] || `列 ${idx + 1}` }}
                  </label>
                  <el-input v-model="editCells[idx]" size="small" />
                </div>
              </div>

              <div class="cal-editor-actions">
                <el-button type="primary" size="small" :loading="savingFix" @click="saveCurrentIssueFix">
                  保存修正并重新校准
                </el-button>
              </div>
            </div>
          </div>

          <div class="cal-right" v-loading="previewLoading">
            <img v-if="previewDataUrl" :src="previewDataUrl" class="cal-preview-img" alt="原图对照" />
            <div v-else class="empty-box">暂无原图预览</div>
          </div>
        </div>
      </template>
    </div>

    <template #footer>
      <template v-if="mode === 'pick'">
        <el-button @click="visible = false">取消</el-button>
        <el-button type="primary" :loading="loading" :disabled="!checkedBatchIds.length" @click="confirmPickedBatches">
          确认引入（{{ checkedBatchIds.length }}）
        </el-button>
      </template>
      <template v-else>
        <el-button @click="visible = false">取消</el-button>
        <el-button
          :type="allCalibrationIssues.length === 0 ? 'success' : 'warning'"
          :disabled="loading"
          @click="finishCalibration"
        >
          {{ allCalibrationIssues.length === 0 ? '确认参与计算' : '忽略剩余差异 · 直接参与计算' }}
        </el-button>
      </template>
    </template>
  </el-dialog>
</template>

<style scoped>
.picker-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 12px;
}
.picker-tip {
  font-size: 12.5px;
  color: var(--text-2);
}
.batch-check-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-height: 360px;
  overflow-y: auto;
}
.batch-check-card {
  display: block;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: 6px;
  cursor: pointer;
}
.batch-check-card.checked {
  border-color: var(--primary);
  background: var(--primary-soft, #eff6ff);
}
.batch-card-content {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.batch-card-top {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.batch-card-sub {
  font-size: 12px;
  color: var(--text-3);
}
.empty-box {
  text-align: center;
  color: var(--text-3);
  padding: 36px 16px;
  font-size: 13px;
}
.cal-summary-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 12px;
  border-radius: 6px;
  background: var(--surface-2, #f8fafc);
  border: 1px solid var(--border);
  margin-bottom: 10px;
  font-size: 13px;
}
.ok-num {
  color: #15803d;
}
.err-num {
  color: #dc2626;
}
.cal-all-ok {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  padding: 40px 16px;
  color: #15803d;
  border: 1px dashed #86efac;
  border-radius: 8px;
  background: #f0fdf4;
}
.cal-grid {
  display: grid;
  grid-template-columns: 1.05fr 1fr;
  gap: 12px;
  height: 520px;
}
.cal-left {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-height: 0;
}
.cal-issue-list {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  max-height: 92px;
  overflow-y: auto;
  padding: 6px;
  border: 1px solid var(--border);
  border-radius: 6px;
}
.cal-issue-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 8px;
  border: 1px solid var(--border);
  border-radius: 4px;
  background: var(--surface);
  cursor: pointer;
  font-size: 12px;
}
.cal-issue-btn.active {
  border-color: var(--primary);
  background: var(--primary-soft, #eff6ff);
}
.cal-editor {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
  border: 1px solid var(--border);
  border-radius: 6px;
  padding: 10px;
  overflow-y: auto;
}
.cal-alerts {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.cal-alert-row {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 6px 8px;
  border-radius: 4px;
  background: #fef2f2;
  border: 1px solid #fecaca;
}
.cal-alert-text {
  font-size: 12px;
  color: #b91c1c;
  font-weight: 500;
}
.cal-sug-btns {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.cal-fields-grid {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 8px;
}
.cal-field {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.cal-field label {
  font-size: 11.5px;
  color: var(--text-2);
}
.cal-field label.is-flagged {
  color: #dc2626;
  font-weight: 600;
}
.cal-editor-actions {
  display: flex;
  justify-content: flex-end;
  padding-top: 4px;
}
.cal-right {
  min-height: 0;
  overflow: auto;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--surface-2, #f8fafc);
  padding: 6px;
}
.cal-preview-img {
  width: 100%;
  height: auto;
  display: block;
}
</style>
