<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { Connection, FolderOpened, Refresh } from '@element-plus/icons-vue'
import { notifySyncDataChanged } from '../syncDataRefresh'
import type {
  SyncInitialActionResult,
  UnifiedSyncConflict,
  UnifiedSyncRunResult,
  UnifiedSyncStatus
} from '@shared/sync/runtime'

const props = defineProps<{ modelValue: boolean }>()
const emit = defineEmits<{ (event: 'update:modelValue', value: boolean): void }>()

const loading = ref(false)
const actionLoading = ref('')
const status = ref<UnifiedSyncStatus | null>(null)
const result = ref<UnifiedSyncRunResult | null>(null)
type Cursor = import('@shared/sync/runtime').ConflictCursor
type ConflictRow = UnifiedSyncConflict | import('@shared/sync/runtime').ConflictListItem
const conflicts = ref<ConflictRow[]>([])
const cursors = ref<Array<Cursor | undefined>>([undefined])
const hasNext = ref(false)
const conflictDetailsVisible = ref(false)
const conflictDetailsLoading = ref(false)
const conflictDetailsError = ref('')
let conflictReadId = 0
let statusReadId = 0
const initialMessage = ref('')
const initialError = ref('')
const canResumeInitial = computed(() => status.value?.paired &&
  status.value.baselineRole === 'receiver' && status.value.baselineStatus !== 'complete')

const visible = computed({
  get: () => props.modelValue,
  set: (value: boolean) => emit('update:modelValue', value)
})

const baselineLabel = computed(() => {
  const labels: Record<string, string> = {
    'not-paired': '尚未初始化',
    'ready-to-export': '等待生成首次基线',
    'awaiting-baseline': '等待接收首次基线',
    exported: '首次同步包已生成',
    importing: '正在分块接收首次基线',
    failed: '首次同步未完成，可重新导入原包',
    complete: '首次基线已完成'
  }
  return labels[status.value?.baselineStatus || 'not-paired'] || '未知'
})

function clearConflictDetails(): void {
  ++conflictReadId
  conflicts.value = []
  conflictDetailsLoading.value = false
  conflictDetailsError.value = ''
}

async function refreshConflictDetails(reset = true): Promise<void> {
  if (reset) cursors.value = [undefined]
  hasNext.value = false
  clearConflictDetails()
  if (!props.modelValue || !conflictDetailsVisible.value || !status.value?.openConflicts) return
  const requestId = conflictReadId
  conflictDetailsLoading.value = true
  try {
    const items = await window.salaryApi.listUnifiedSyncConflicts({ mode: 'summary', before: cursors.value.at(-1) })
    if (requestId !== conflictReadId || !props.modelValue || !conflictDetailsVisible.value) return
    hasNext.value = items.length > 50
    conflicts.value = items.slice(0, 50)
  } catch (error) {
    if (requestId !== conflictReadId) return
    conflictDetailsError.value = error instanceof Error ? error.message : '读取冲突明细失败'
  } finally {
    if (requestId === conflictReadId) conflictDetailsLoading.value = false
  }
}

async function moveConflicts(next: boolean) {
  if (actionLoading.value || conflictDetailsLoading.value) return
  if (next) {
    const last = conflicts.value.at(-1)
    if (!last || !hasNext.value) return
    cursors.value.push({ id: last.id, createdAt: last.createdAt })
  } else if (cursors.value.length > 1) cursors.value.pop()
  await refreshConflictDetails(false)
}

async function expandConflict(row: ConflictRow, expanded: ConflictRow[]) {
  if (!row.summaryOnly || !expanded.includes(row) || !conflicts.value.includes(row)) return
  const request = conflictReadId
  try {
    const [detail] = await window.salaryApi.listUnifiedSyncConflicts({ mode: 'detail', id: row.id })
    if (request !== conflictReadId || !conflicts.value.includes(row) || !props.modelValue) return
    if (!detail || detail.summaryOnly || detail.id !== row.id || detail.createdAt !== row.createdAt ||
        detail.tableName !== row.tableName) return refreshConflictDetails()
    Object.assign(row, detail, { summaryOnly: false })
  } catch {
    if (request === conflictReadId) ElMessage.error('读取冲突详情失败，请收起后重试')
  }
}

async function toggleConflictDetails(): Promise<void> {
  conflictDetailsVisible.value = !conflictDetailsVisible.value
  await refreshConflictDetails()
}

async function refreshStatus(): Promise<void> {
  const requestId = ++statusReadId
  loading.value = true
  try {
    const nextStatus = await window.salaryApi.getUnifiedSyncStatus()
    if (requestId !== statusReadId || !props.modelValue) return
    status.value = nextStatus
    await refreshConflictDetails()
  } catch (error) {
    if (requestId === statusReadId && props.modelValue) ElMessage.error(error instanceof Error ? error.message : '读取同步状态失败')
  } finally {
    if (requestId === statusReadId) loading.value = false
  }
}

async function applyActionStatus(nextStatus: UnifiedSyncStatus): Promise<void> {
  // A mutation result is authoritative over status requests issued before it completed.
  ++statusReadId
  loading.value = false
  status.value = nextStatus
  await refreshConflictDetails()
}

async function runInitialAction(
  key: string,
  action: () => Promise<SyncInitialActionResult>
): Promise<void> {
  actionLoading.value = key
  initialMessage.value = ''
  initialError.value = ''
  try {
    const response = await action()
    await applyActionStatus(response.status)
    initialMessage.value = response.message
    if (!response.canceled) ElMessage.success(response.message)
  } catch (error) {
    initialError.value = error instanceof Error ? error.message : '首次同步操作失败'
    ElMessage.error(initialError.value)
    await refreshStatus()
  } finally {
    notifySyncDataChanged()
    actionLoading.value = ''
  }
}

async function chooseMedia(): Promise<void> {
  actionLoading.value = 'media'
  try {
    const nextStatus = await window.salaryApi.chooseUnifiedSyncMedia()
    await applyActionStatus(nextStatus)
    if (nextStatus.mediaPath) ElMessage.success(`摆渡目录：${nextStatus.mediaPath}`)
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '选择摆渡目录失败')
  } finally {
    actionLoading.value = ''
  }
}

async function resetSync(): Promise<void> {
  try {
    await ElMessageBox.confirm(
      '先自动保存本机完整备份，备份成功后再清除同步关系和同步记录，不删除业务数据。两端都要分别重建；旧同步包请另行保留，不再放回同步目录。核对双方资料后，选择数据完整的一端创建首次同步包。是否继续？',
      '重建首次同步',
      {
        type: 'warning',
        confirmButtonText: '确认重建',
        cancelButtonText: '取消'
      }
    )
  } catch {
    return
  }
  actionLoading.value = 'reset'
  try {
    const resetStatus = await window.salaryApi.resetUnifiedSync()
    conflictDetailsVisible.value = false
    await applyActionStatus(resetStatus)
    initialError.value = ''
    result.value = null
    initialMessage.value = `本机同步关系已重置，重建前完整备份：${resetStatus.lastResetBackupPath}。请在另一端也执行重建，旧同步包另行保留；核对资料后选择完整的一端创建首次同步包。`
    ElMessage.success('同步关系已重置，业务数据保持不变')
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '重建首次同步失败')
  } finally {
    actionLoading.value = ''
  }
}

async function runSync(): Promise<void> {
  if (!status.value?.paired) {
    ElMessage.warning('请先创建或导入首次同步包')
    return
  }
  if (!status.value.mediaPath) {
    ElMessage.warning('请先选择摆渡盘目录')
    return
  }
  actionLoading.value = 'sync'
  try {
    const nextResult = await window.salaryApi.runUnifiedSync()
    result.value = nextResult
    await applyActionStatus(nextResult.status)
    const messageType = nextResult.failedPackages || nextResult.conflicts ? 'warning' : 'success'
    ElMessage[messageType](nextResult.message)
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '同步数据失败')
    await refreshStatus()
  } finally {
    notifySyncDataChanged()
    actionLoading.value = ''
  }
}

async function resolveConflict(
  conflict: UnifiedSyncConflict,
  decision: 'keep-local' | 'take-peer'
): Promise<void> {
  if (conflict.summaryOnly || actionLoading.value || conflictDetailsLoading.value || !conflictDetailsVisible.value || !conflicts.value.some(item => item === conflict)) return
  const action = decision === 'keep-local' ? '保留本机数据' : '采用对端数据'
  const deletesMonth = conflict.historyMonth && (decision === 'keep-local' ? conflict.historyMonth.localDeleted : conflict.historyMonth.peerDeleted)
  try {
    await ElMessageBox.confirm(
      conflict.historyMonth
        ? `确认${conflict.historyMonth.label}整月${action}？${deletesMonth ? '选定的一侧已删除本月，这会删除该月历史。' : '月份和全部人员明细一起采用。'}另一份保留记录，不影响其他月份或当前工资表。结果将在下次同步时发给对端。封存后的更正仍应在当前月处理。`
        : `确认对“${conflictTableLabel(conflict.tableName)}”中的冲突记录${action}？处理结果将在下次同步时发给对端。`,
      '处理同步冲突',
      { type: 'warning', confirmButtonText: action, cancelButtonText: '取消' }
    )
  } catch {
    return
  }
  if (!props.modelValue || actionLoading.value || conflictDetailsLoading.value ||
      !conflictDetailsVisible.value || !conflicts.value.some(item => item === conflict)) return
  actionLoading.value = `conflict-${conflict.id}`
  try {
    await applyActionStatus(await window.salaryApi.resolveUnifiedSyncConflict(conflict.id, decision))
    ElMessage.success(`已${action}`)
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '处理同步冲突失败')
    // Reload status and details instead of retaining stale actionable conflict rows.
    await refreshStatus()
  } finally {
    notifySyncDataChanged()
    actionLoading.value = ''
  }
}

async function createInitialPackage(): Promise<void> {
  try {
    await ElMessageBox.confirm(
      '将以本机现有完整业务数据创建首次同步包，另一端导入后会以本机数据为准。是否继续？',
      '本机作为基准端',
      {
        type: 'warning',
        confirmButtonText: '创建首次同步包',
        cancelButtonText: '取消'
      }
    )
  } catch {
    return
  }
  await runInitialAction('offer', () => window.salaryApi.createUnifiedSyncInitialPackage())
}

async function importInitialPackage(): Promise<void> {
  try {
    await ElMessageBox.confirm(
      canResumeInitial.value
        ? '请选择上次的原首次同步包。已完成的分块会跳过，继续导入剩余分块；不会重建同步关系。是否继续？'
        : '导入后将自动备份本机数据库，并以基准端数据替换本机同步范围内的业务数据。本机独有业务数据不会自动合并。是否继续？',
      '接收首次同步数据',
      {
        type: 'warning',
        confirmButtonText: '备份并导入',
        cancelButtonText: '取消'
      }
    )
  } catch {
    return
  }
  await runInitialAction('import', () => window.salaryApi.importUnifiedSyncInitialPackage())
}

// 冲突界面里的表名和记录摘要。
const conflictTableLabels: Record<string, string> = {
  app_settings: '系统设置',
  monthly_payroll_identity_aliases: '身份证核对对应关系'
}

function conflictTableLabel(tableName: string): string {
  return conflictTableLabels[tableName] || tableName
}

function summarizeConflictValues(_tableName: string, values: Record<string, unknown>, emptyText: string): string {
  if (!values || !Object.keys(values).length) return emptyText
  return summarizeValues(values, emptyText)
}

function summarizeValues(values: Record<string, unknown>, emptyText: string): string {
  const items = Object.entries(values)
    .filter(([, value]) => value !== null && value !== undefined && String(value).trim() !== '')
    .slice(0, 5)
    .map(([key, value]) => `${key}：${String(value)}`)
  return items.length ? items.join('；') : emptyText
}

watch(
  () => props.modelValue,
  (opened) => {
    ++statusReadId
    conflictDetailsVisible.value = false
    clearConflictDetails()
    loading.value = false
    if (!opened) return
    status.value = null
    void refreshStatus()
  },
  { immediate: true }
)
</script>

<template>
  <el-dialog v-model="visible" title="同步数据" width="min(1080px, 94vw)" :close-on-click-modal="false">
    <div v-loading="loading" class="sync-dialog">
      <el-alert
        v-if="status?.restoreRebuildRequired"
        class="section-alert"
        type="error"
        :closable="false"
        show-icon
        title="恢复备份后必须重建首次同步"
        description="同步已停用，重建完成前请暂停办理业务。请先在两台电脑上分别点击“重建首次同步”，再由人工选择数据完整的一端创建首次同步包，另一端负责导入。"
      />

      <el-alert
        v-if="!status?.paired"
        type="info"
        :closable="false"
        show-icon
        title="首次使用只需传递一个完整数据包"
        description="数据完整的一端创建“数据包-日期时间.zip”；另一端导入后自动备份、恢复基准数据并建立同步关系，不需要返回确认包。"
      />

      <div class="status-grid">
        <div class="status-card">
          <span>同步关系</span>
          <strong>{{ status?.paired ? '已建立' : '未建立' }}</strong>
        </div>
        <div class="status-card">
          <span>首次基线</span>
          <strong>{{ baselineLabel }}</strong>
        </div>
        <div class="status-card">
          <span>待对端确认</span>
          <strong>{{ status?.pendingChanges ?? 0 }} 条</strong>
        </div>
        <div class="status-card" :class="{ warning: (status?.openConflicts ?? 0) > 0 }">
          <span>未处理冲突</span>
          <strong>{{ status?.openConflicts ?? 0 }} 条</strong>
        </div>
      </div>

      <div v-if="!status?.paired" class="initial-actions">
        <el-button
          type="primary"
          :icon="Connection"
          :loading="actionLoading === 'offer'"
          :disabled="Boolean(actionLoading)"
          @click="createInitialPackage"
        >
          本机作为基准端：创建首次同步包
        </el-button>
        <el-button
          :icon="FolderOpened"
          :loading="actionLoading === 'import'"
          :disabled="Boolean(actionLoading)"
          @click="importInitialPackage"
        >
          本机作为接收端：导入首次同步包
        </el-button>
      </div>

      <el-alert
        v-if="initialError || status?.baselineError"
        class="section-alert"
        type="error"
        :closable="false"
        :title="initialError || status?.baselineError"
      />
      <el-button
        v-if="canResumeInitial"
        :icon="FolderOpened"
        :loading="actionLoading === 'import'"
        :disabled="Boolean(actionLoading)"
        @click="importInitialPackage"
      >
        重新选择原首次同步包，继续导入
      </el-button>
      <el-alert
        v-if="initialMessage"
        class="section-alert"
        type="success"
        :closable="false"
        :title="initialMessage"
      />

      <template v-if="status?.paired">
        <section class="sync-section">
          <div>
            <strong>摆渡目录</strong>
            <p>{{ status.mediaPath || '尚未选择；两台电脑可使用不同盘符，但应指向同一个摆渡盘文件夹。' }}</p>
          </div>
          <div class="sync-section-actions">
            <el-button
              :icon="FolderOpened"
              :loading="actionLoading === 'media'"
              :disabled="Boolean(status?.restoreRebuildRequired) || Boolean(actionLoading)"
              @click="chooseMedia"
            >
              选择摆渡盘
            </el-button>
            <el-button
              type="danger"
              plain
              :loading="actionLoading === 'reset'"
              :disabled="Boolean(actionLoading)"
              @click="resetSync"
            >
              重建首次同步
            </el-button>
          </div>
        </section>

        <el-alert
          v-if="result"
          class="section-alert"
          :type="result.failedPackages || result.conflicts ? 'warning' : 'success'"
          :closable="false"
          :title="result.message"
        >
          <template #default>
            <div v-if="result.warnings.length">
              <div v-for="warning in result.warnings" :key="warning">{{ warning }}</div>
            </div>
          </template>
        </el-alert>

        <section v-if="status.openConflicts" class="conflict-section">
          <h3>同步冲突（{{ status.openConflicts }} 条）</h3>
          <el-button size="small" :disabled="Boolean(actionLoading)" @click="toggleConflictDetails">
            {{ conflictDetailsVisible ? '收起冲突明细' : '查看冲突明细' }}
          </el-button>
          <div v-if="conflictDetailsVisible" v-loading="conflictDetailsLoading">
            <el-alert v-if="conflictDetailsError" type="error" :closable="false" :title="conflictDetailsError" />
            <el-button v-if="conflictDetailsError" size="small" @click="refreshConflictDetails()">重新读取</el-button>
          <el-table v-else :data="conflicts" row-key="id" @expand-change="expandConflict" border size="small" max-height="300">
            <el-table-column type="expand">
              <template #default="{ row }">
                <div v-if="row.summaryOnly">正在读取明细…</div>
                <div v-else-if="row.historyMonth" class="travel-conflict-details">
                  <p>{{ row.historyMonth.label }}：本机 {{ row.historyMonth.localCount }} 行，对端 {{ row.historyMonth.peerCount }} 行。请展开核对全部差异，再选择采用哪一份整月档案；不会逐人混合。</p>
                  <p>实发合计：本机 {{ row.historyMonth.localActualPay ?? '字段不齐，请逐项核对' }}；对端 {{ row.historyMonth.peerActualPay ?? '字段不齐，请逐项核对' }}。</p>
                  <el-table :data="row.historyMonth.differences" border size="small" max-height="440">
                    <el-table-column prop="person" label="人员或月份" min-width="220" />
                    <el-table-column prop="field" label="不同项目" min-width="160" />
                    <el-table-column prop="local" label="本机内容" min-width="200" />
                    <el-table-column prop="peer" label="对端内容" min-width="200" />
                  </el-table>
                </div>
              </template>
            </el-table-column>
            <el-table-column label="数据表" width="130">
              <template #default="{ row }">{{ row.historyMonth ? row.historyMonth.label + '历史工资' : conflictTableLabel(row.tableName) }}</template>
            </el-table-column>
            <el-table-column prop="createdAt" label="发现时间" width="180" />
            <el-table-column label="本机记录" min-width="230" show-overflow-tooltip>
              <template #default="{ row }">
                {{ row.summaryOnly ? '展开核对' : row.historyMonth ? '整月 ' + row.historyMonth.localCount + ' 行（展开查看差异）' : summarizeConflictValues(row.tableName, row.localValues, '本机无此记录') }}
              </template>
            </el-table-column>
            <el-table-column label="对端记录" min-width="230" show-overflow-tooltip>
              <template #default="{ row }">
                {{ row.summaryOnly ? '展开核对' : row.historyMonth ? '整月 ' + row.historyMonth.peerCount + ' 行（展开查看差异）' : row.incomingOperation === 'delete'
                  ? '对端已删除此记录'
                  : summarizeConflictValues(row.tableName, row.incomingValues, '对端记录无可显示字段') }}
              </template>
            </el-table-column>
            <el-table-column label="处理" width="190" fixed="right">
              <template #default="{ row }">
                <el-button
                  link
                  type="primary"
                  :loading="actionLoading === `conflict-${row.id}`"
                  :disabled="row.summaryOnly || Boolean(actionLoading) || conflictDetailsLoading"
                  @click="resolveConflict(row, 'keep-local')"
                >
                  保留本机
                </el-button>
                <el-button
                  link
                  type="danger"
                  :loading="actionLoading === `conflict-${row.id}`"
                  :disabled="row.summaryOnly || Boolean(actionLoading) || conflictDetailsLoading"
                  @click="resolveConflict(row, 'take-peer')"
                >
                  采用对端
                </el-button>
              </template>
            </el-table-column>
          </el-table>
          <div v-if="cursors.length > 1 || hasNext">
            <el-button :disabled="cursors.length === 1 || conflictDetailsLoading" @click="moveConflicts(false)">上一页</el-button>
            第 {{ cursors.length }} 页
            <el-button :disabled="!hasNext || conflictDetailsLoading" @click="moveConflicts(true)">下一页</el-button>
          </div>
          </div>
        </section>

        <p v-if="status.lastSyncAt" class="last-sync">
          上次同步：{{ status.lastSyncAt }}　{{ status.lastSyncMessage }}
        </p>
      </template>
    </div>

    <template #footer>
      <el-button @click="visible = false">关闭</el-button>
      <el-button
        v-if="status?.paired"
        type="primary"
        :icon="Refresh"
        :disabled="!status.mediaPath || Boolean(status.restoreRebuildRequired) || Boolean(actionLoading)"
        :loading="actionLoading === 'sync'"
        @click="runSync"
      >
        同步数据
      </el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
.travel-conflict-details { padding: 8px 16px 16px; }
.travel-conflict-details :deep(.cell) { white-space: pre-wrap; overflow-wrap: anywhere; }
.travel-conflict-details :deep(.travel-conflict-difference) { --el-table-tr-bg-color: var(--el-color-warning-light-9); }
.sync-dialog { min-height: 260px; }
.status-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; margin: 14px 0; }
.status-card { padding: 12px; border: 1px solid var(--el-border-color); border-radius: 8px; background: var(--el-fill-color-lighter); }
.status-card span { display: block; color: var(--el-text-color-secondary); font-size: 12px; }
.status-card strong { display: block; margin-top: 6px; color: var(--el-text-color-primary); font-size: 15px; }
.status-card.warning strong { color: var(--el-color-warning); }
.initial-actions { display: flex; gap: 10px; margin-top: 14px; }
.section-alert { margin-top: 14px; }
.sync-section { display: flex; align-items: center; justify-content: space-between; gap: 18px; padding: 14px; border: 1px solid var(--el-border-color); border-radius: 8px; }
.sync-section-actions { display: flex; align-items: center; gap: 8px; flex-shrink: 0; }
.sync-section p { margin: 5px 0 0; color: var(--el-text-color-secondary); font-size: 13px; word-break: break-all; }
.conflict-section { margin-top: 16px; }
.conflict-section h3 { margin: 0 0 8px; font-size: 15px; }
.last-sync { margin: 14px 0 0; color: var(--el-text-color-secondary); font-size: 12px; }
</style>
