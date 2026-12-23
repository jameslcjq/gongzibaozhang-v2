<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue'
import { Close, Refresh } from '@element-plus/icons-vue'
import type { ExcelImportLog, ImportWatcherStatus, SalaryImportProgress } from '@shared/types'

const props = defineProps<{ watcher: ImportWatcherStatus | null; revision: number }>()
const emit = defineEmits<{ (event: 'close'): void }>()
const progress = ref<SalaryImportProgress>()
const loading = ref(false)
const failed = ref(false)
const logs = computed(() => (props.watcher?.logs ?? []).filter(log =>
  ['在职工资', '退休工资', '其他工资'].includes(log.worksheetName ?? '') ||
  (!log.ok && !log.worksheetName && log.fileName.startsWith('一体化_'))
).slice(0, 6))

function resultText(log: ExcelImportLog) {
  if (log.ok) return log.importedRows > 0 ? `导入 ${log.importedRows} 行` : '未新增'
  if (/月结|期间|业务年度|月份/.test(log.message)) return '年月异常，请核对工资期'
  if (/占用|锁定/.test(log.message)) return '文件被占用，请关闭 Excel'
  if (/授权/.test(log.message)) return '请检查授权'
  if (/退休.*在职|在职.*退休/.test(log.message)) return '请核对人员类别'
  return '导入异常，请查看通知'
}

function localTime(value: string) {
  // SQLite 的 CURRENT_TIMESTAMP 没有时区标识，内存记录则是 ISO UTC。
  const utc = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value) ? value.replace(' ', 'T') + 'Z' : value
  const date = new Date(utc)
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('zh-CN', { hour12: false })
}

let request = 0
async function refresh() {
  const current = ++request
  loading.value = true
  try {
    const result = await window.salaryApi.getSalaryImportProgress()
    if (current !== request) return
    progress.value = result
    failed.value = false
  } catch {
    if (current !== request) return
    progress.value = undefined
    failed.value = true
  } finally {
    if (current === request) loading.value = false
  }
}

watch([
  () => props.revision,
  () => logs.value[0]?.createdAt,
  () => logs.value[0]?.batchId
], refresh, { immediate: true })
onUnmounted(() => { request++ })
</script>

<template>
  <aside class="salary-progress" aria-label="工资初始化进度">
    <header>
      <strong>工资初始化进度</strong>
      <el-button text :icon="Refresh" :loading="loading" @click="refresh">刷新</el-button>
      <el-button text :icon="Close" aria-label="关闭进度面板" @click="emit('close')" />
    </header>
    <div class="body">
      <section class="guide">
        <strong :class="{ warning: !watcher?.running }">
          {{ !watcher ? '正在获取监控状态' : watcher.running ? '自动导入监控中' : '自动导入监控未启动' }}
        </strong>
        <p>请在一体化「工资信息维护」核对年月，按类别和批次手动导出 Excel。软件会自动识别并导入，已有记录保持不变。</p>
        <p v-if="watcher?.deferredPortalFiles" class="warning">一体化有 {{ watcher.deferredPortalFiles }} 个文件等待重试，请检查文件占用及授权。</p>
      </section>
      <p v-if="failed" class="warning" role="alert">读取工资表失败，请检查权限和连接后刷新。</p>
      <p v-else-if="!progress">正在读取本地工资表…</p>
      <template v-else>
        <p class="note">本地现有数据 · 各表按证件号跨批次去重计人，缺号记录只计行数。</p>
        <p v-if="progress.periodConflict" class="warning" role="alert">工资年月不一致，请核对三张表及导出月份。</p>
        <section v-for="table in progress.tables" :key="table.name" class="sheet">
          <div class="line">
            <strong>{{ table.name }}</strong>
            <span v-if="table.rows"><b>{{ table.people }} 人</b> / {{ table.rows }} 行</span>
            <span v-else class="note">暂无记录</span>
          </div>
          <div v-for="group in table.periods" :key="group.period ?? 'invalid'">
            <div class="period" :class="{ warning: !group.period }">{{ group.period ?? '工资年月缺失或无效' }}</div>
            <div v-for="batch in group.batches" :key="batch.code">
              <div class="line">
                <span :class="{ warning: !batch.code }">{{ batch.code ? '批次 ' + batch.code : '缺少批次编码' }}</span>
                <span>{{ batch.people }} 人 / {{ batch.rows }} 行</span>
              </div>
              <div v-if="batch.duplicates" class="warning">同批次有 {{ batch.duplicates }} 行证件号重复</div>
            </div>
          </div>
          <div v-if="table.missingIdentity" class="warning">{{ table.missingIdentity }} 行缺少证件号</div>
        </section>
      </template>
      <section class="history">
        <strong>最近导入记录</strong>
        <p v-if="!logs.length" class="note">暂无相关记录</p>
        <div v-for="(log, index) in logs" :key="index" class="entry">
          <div class="line note">
            <span>{{ localTime(log.createdAt) }}</span>
            <span v-if="log.batchId">导入 #{{ log.batchId }}</span>
          </div>
          <div class="line">
            <span>{{ log.worksheetName || '一体化文件' }}</span>
            <span :class="{ warning: !log.ok }">{{ resultText(log) }}</span>
          </div>
        </div>
      </section>
    </div>
  </aside>
</template>

<style scoped>
.salary-progress {
  display: flex;
  flex: 0 0 350px;
  flex-direction: column;
  min-height: 0;
  background: var(--surface);
  border-left: 1px solid var(--border);
  color: var(--text-2);
  font-size: 13px;
  line-height: 1.65;
  font-variant-numeric: tabular-nums;
}
header, .line { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
header { padding: 8px 12px 8px 16px; border-bottom: 1px solid var(--border); }
header strong { margin-right: auto; font-size: 15px; }
header .el-button { margin: 0; padding: 6px; }
.body { padding: 16px; overflow-y: auto; overflow-wrap: anywhere; }
.guide { background: var(--primary-soft); padding: 12px; border-radius: 8px; }
.guide p { margin: 4px 0 0; }
strong { font-size: 14px; color: var(--text); }
b, .guide strong { color: var(--primary); }
.sheet { margin: 10px 0; padding: 12px; border: 1px solid var(--border); border-radius: 8px; }
.period { margin: 6px 0 2px; padding-top: 6px; border-top: 1px solid var(--border); font-weight: 600; }
.note { font-size: 12px; color: var(--text-3); }
.warning, .guide strong.warning { color: #a0430a; }
.history { margin-top: 18px; }
.entry { padding: 8px 0; border-bottom: 1px solid var(--border); }
@media (max-width: 1350px) {
  .salary-progress { position: relative; margin-left: -350px; z-index: 10; box-shadow: -4px 0 16px #18233914; }
}
</style>
