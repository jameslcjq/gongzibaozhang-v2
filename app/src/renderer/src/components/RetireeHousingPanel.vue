<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import type { RetireeHousingApplyResult, RetireeHousingPreview } from '@shared/types'

/**
 * 退休房补调整（退休工资页「调整房补」→ 选人员明细导出后在抽屉里打开）。
 * 新房补 = ⌈（上年12月房补 + 基本养老金）× 0.2⌉；调低的默认不勾，逐条确认。
 */
const props = defineProps<{ filePath: string }>()
const emit = defineEmits<{ changed: [] }>()

const preview = ref<RetireeHousingPreview | null>(null)
const selectedKeys = ref<string[]>([])
const loading = ref(false)
const applying = ref(false)
const reverting = ref(false)
const result = ref<RetireeHousingApplyResult | null>(null)

watch(
  () => props.filePath,
  async () => {
    preview.value = null
    result.value = null
    if (props.filePath) await runPreview()
  },
  { immediate: true }
)

async function runPreview(): Promise<void> {
  loading.value = true
  try {
    const next = await window.salaryApi.previewRetireeHousing({ filePath: props.filePath })
    preview.value = next
    selectedKeys.value = next.changes.filter((change) => change.flag === 'normal').map((change) => change.key)
  } catch (error) {
    preview.value = null
    ElMessage.error(error instanceof Error ? error.message : String(error))
  } finally {
    loading.value = false
  }
}

async function apply(): Promise<void> {
  applying.value = true
  try {
    result.value = await window.salaryApi.applyRetireeHousing({ filePath: props.filePath, selectedKeys: [...selectedKeys.value] })
    ElMessage.success(result.value.messages[0] ?? '已完成')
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
    const reverted = await window.salaryApi.revertLastRetireeHousing()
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

const applyLabel = computed(() => `写入退休工资（${selectedKeys.value.length} 人）`)
</script>

<template>
  <section class="housing-panel">
    <div class="housing-row">
      <strong>人员明细导出</strong>
      <span class="housing-file">{{ preview?.fileName || filePath }}</span>
      <div class="housing-actions">
        <el-button size="small" :loading="loading" @click="runPreview">重新比对</el-button>
        <el-button size="small" :loading="reverting" @click="revertLast">撤销上次写入</el-button>
      </div>
    </div>
    <p class="housing-hint">
      新房补 = ⌈（上年12月房补 + 基本养老金）× 0.2⌉，见分进元。
    </p>

    <template v-if="preview">
      <div class="housing-row">
        <span>上年房补取 {{ preview.basePeriod }}，养老金取 {{ preview.pensionPeriod || '全表（文件没有所属期列）' }}；
          需调整 {{ preview.changes.length }} 人，已是新标准 {{ preview.unchanged }} 人，跳过 {{ preview.skipped.length }} 人</span>
        <el-button
          v-if="preview.changes.length"
          type="primary"
          size="small"
          :loading="applying"
          :disabled="!selectedKeys.length"
          @click="apply"
        >{{ applyLabel }}</el-button>
      </div>
      <el-checkbox-group v-if="preview.changes.length" v-model="selectedKeys">
        <el-table :data="preview.changes" size="small" border max-height="360">
          <el-table-column width="46" align="center">
            <template #default="{ row }">
              <el-checkbox :value="row.key" />
            </template>
          </el-table-column>
          <el-table-column prop="name" label="姓名" width="90" />
          <el-table-column prop="previousDecember" label="上年12月房补" width="110" align="right" />
          <el-table-column prop="pension" label="基本养老金" width="100" align="right" />
          <el-table-column prop="current" label="当前房补" width="90" align="right" />
          <el-table-column prop="target" label="新房补" width="90" align="right" />
          <el-table-column label="说明" min-width="100">
            <template #default="{ row }">
              <el-tag v-if="row.flag === 'decrease'" type="danger" size="small" effect="plain">低于当前，请确认</el-tag>
            </template>
          </el-table-column>
        </el-table>
      </el-checkbox-group>

      <div v-if="preview.skipped.length" class="housing-section">
        <strong class="housing-warning">跳过、需人工核定（{{ preview.skipped.length }}）</strong>
        <el-table :data="preview.skipped" size="small" border max-height="220">
          <el-table-column prop="name" label="姓名" width="90" />
          <el-table-column prop="reason" label="原因" min-width="240" show-overflow-tooltip />
        </el-table>
      </div>
      <div v-if="preview.pensionOnly.length" class="housing-note">
        人员明细导出里有、退休工资里没有（{{ preview.pensionOnly.length }}）：{{ preview.pensionOnly.map((item) => item.name).join('、') }}
      </div>
    </template>

    <div v-if="result" class="housing-output">
      <small v-for="message in result.messages" :key="message">{{ message }}</small>
      <button @click="openPath(result.detailPath)">打开核算明细</button>
    </div>
  </section>
</template>

<style scoped>
.housing-panel {
  display: grid;
  gap: 10px;
}

.housing-row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 12px;
  align-items: center;
}

.housing-file {
  color: #475569;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 360px;
}

.housing-actions {
  margin-left: auto;
  display: flex;
  gap: 8px;
}

.housing-hint {
  margin: 0;
  color: #64748b;
  font-size: 13px;
  line-height: 1.6;
}

.housing-section {
  display: grid;
  gap: 6px;
}

.housing-warning {
  color: #b45309;
}

.housing-note {
  color: #475569;
  font-size: 13px;
}

.housing-output {
  display: grid;
  gap: 4px;
}

.housing-output button {
  border: 0;
  background: transparent;
  color: #2563eb;
  text-align: left;
  cursor: pointer;
  padding: 0;
}
</style>
