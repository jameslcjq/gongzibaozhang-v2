<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import type { TownshipCheckApplyResult, TownshipCheckChangeView, TownshipCheckPreview } from '@shared/types'

/**
 * 乡镇补贴核对：新标准 + 边远补贴，对比在职工资里实际在发的「其他一」。
 * 打开乡镇补贴页就自动比一次，作为"哪些人该调"的提醒；什么时候写入由用户决定。
 * 调低、清零默认不勾选，逐条确认。
 */
const props = defineProps<{ refreshKey?: number }>()
const emit = defineEmits<{ changed: [] }>()

const preview = ref<TownshipCheckPreview | null>(null)
const selectedKeys = ref<string[]>([])
const loading = ref(false)
const applying = ref(false)
const reverting = ref(false)
const result = ref<TownshipCheckApplyResult | null>(null)
let previewSeq = 0

const flagText: Record<TownshipCheckChangeView['flag'], string> = {
  normal: '',
  decrease: '应发低于现发',
  zeroing: '应发为 0'
}

// 一致时不显示任何说明，只有不一致才提示人数。
const summary = computed(() =>
  preview.value?.changes.length ? `有 ${preview.value.changes.length} 人的乡镇补贴与应发标准不一致，需要核对` : ''
)

async function runPreview(): Promise<void> {
  const seq = ++previewSeq
  loading.value = true
  try {
    const next = await window.salaryApi.previewTownshipCheck()
    if (seq !== previewSeq) return
    preview.value = next
    selectedKeys.value = next.changes.filter((change) => change.flag === 'normal').map((change) => change.key)
  } catch (error) {
    if (seq !== previewSeq) return
    ElMessage.error(error instanceof Error ? error.message : String(error))
  } finally {
    if (seq === previewSeq) loading.value = false
  }
}

async function apply(): Promise<void> {
  applying.value = true
  try {
    result.value = await window.salaryApi.applyTownshipCheck({ selectedKeys: [...selectedKeys.value] })
    if (result.value.updatedRows === 0 && !result.value.exportPath) {
      ElMessage.warning(result.value.messages[0] ?? '勾选内容已失效，未处理')
    } else {
      ElMessage.success(result.value.messages[0] ?? '已完成')
    }
    emit('changed')
    await runPreview()
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : String(error))
  } finally {
    applying.value = false
  }
}

async function revertLast(): Promise<void> {
  reverting.value = true
  try {
    const reverted = await window.salaryApi.revertLastTownshipCheck()
    ElMessage.success(reverted.message)
    emit('changed')
    await runPreview()
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : String(error))
  } finally {
    reverting.value = false
  }
}

async function openPath(path?: string): Promise<void> {
  if (path) await window.salaryApi.openLocalPath(path)
}

function rowClass({ row }: { row: TownshipCheckChangeView }): string {
  return row.flag === 'normal' ? '' : 'township-flag-row'
}

const applyLabel = computed(() =>
  preview.value?.mode === 'integrated'
    ? `写入在职工资（${selectedKeys.value.length} 人）`
    : `导出差异清单（${selectedKeys.value.length} 人）`
)

watch(
  () => props.refreshKey,
  () => {
    if (!applying.value && !reverting.value) void runPreview()
  }
)

onMounted(runPreview)
</script>

<template>
  <section class="township-check">
    <div class="township-title-row">
      <strong>乡镇补贴核对</strong>
      <span class="township-summary">{{ summary }}</span>
      <div class="township-actions">
        <el-button size="small" :loading="loading" @click="runPreview">重新比对</el-button>
        <el-button size="small" :loading="reverting" @click="revertLast">撤销上次写入</el-button>
      </div>
    </div>

    <template v-if="preview && preview.changes.length">
      <div class="township-title-row">
        <span>已勾选 {{ selectedKeys.length }} 人（调低、清零默认不勾，请逐条确认）</span>
        <el-button type="primary" size="small" :loading="applying" :disabled="!selectedKeys.length" @click="apply">{{ applyLabel }}</el-button>
      </div>
      <el-checkbox-group v-model="selectedKeys">
        <el-table :data="preview.changes" size="small" border max-height="320" :row-class-name="rowClass">
          <el-table-column width="46" align="center">
            <template #default="{ row }">
              <el-checkbox :value="row.key" />
            </template>
          </el-table-column>
          <el-table-column prop="name" label="姓名" width="90" />
          <el-table-column prop="idCard" label="身份证号" width="180" />
          <el-table-column prop="current" label="现发其他一" width="100" align="right" />
          <el-table-column prop="township" label="乡镇补贴新标准" width="120" align="right" />
          <el-table-column prop="remote" label="边远补贴" width="90" align="right" />
          <el-table-column prop="expected" label="应发其他一" width="100" align="right" />
          <el-table-column label="说明" min-width="160">
            <template #default="{ row }">
              <el-tag v-if="row.flag !== 'normal'" type="danger" size="small" effect="plain">{{ flagText[row.flag as TownshipCheckChangeView['flag']] }}</el-tag>
              <span v-if="row.notInTable" class="township-note">乡镇补贴表里没有此人</span>
            </template>
          </el-table-column>
        </el-table>
      </el-checkbox-group>
    </template>

    <div v-if="preview?.tableOnly.length" class="township-note">
      乡镇补贴表里在职、在职工资里没有（{{ preview.tableOnly.length }}）：{{ preview.tableOnly.map((item) => item.name).join('、') }}
    </div>
    <small v-for="warning in preview?.warnings ?? []" :key="warning" class="township-warning">{{ warning }}</small>
    <div v-if="result" class="township-output">
      <small v-for="message in result.messages" :key="message">{{ message }}</small>
      <button v-if="result.exportPath" @click="openPath(result.exportPath)">差异清单：{{ result.exportPath }}</button>
    </div>
  </section>
</template>

<style scoped>
.township-check {
  display: grid;
  gap: 8px;
  margin: 12px 16px 0;
  padding: 12px 14px;
  border: 1px solid #e2e8f0;
  border-radius: 8px;
  background: #fff;
}

.township-title-row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 12px;
  align-items: center;
}

.township-summary {
  color: #b45309;
}

.township-actions {
  margin-left: auto;
  display: flex;
  gap: 8px;
}

.township-note {
  color: #475569;
  font-size: 13px;
  margin-left: 6px;
}

.township-warning {
  color: #b45309;
}

.township-output {
  display: grid;
  gap: 4px;
}

.township-output button {
  border: 0;
  background: transparent;
  color: #2563eb;
  text-align: left;
  cursor: pointer;
  padding: 0;
}

:deep(.township-flag-row) {
  background: #fff7ed;
}
</style>
