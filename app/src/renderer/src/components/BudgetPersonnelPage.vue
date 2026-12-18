<template>
  <section class="bp-page">
    <header class="bp-toolbar">
      <div class="bp-toolbar-left">
        <h2 class="bp-title">预算管理</h2>
        <el-tag :type="ruleState?.isCustom ? 'warning' : 'success'" size="small" effect="plain">
          {{ ruleState?.isCustom ? '已启用自定义规则' : '内置 V17 规则' }}
        </el-tag>
        <span class="bp-subtitle">财政供养人员核对更新 · 动态识别多层表头 · 不改动本地库表结构</span>
      </div>
      <div class="bp-toolbar-right">
        <el-button size="small" :loading="loadingSources" @click="loadSalarySources">刷新工资来源</el-button>
        <el-button size="small" type="primary" plain @click="openRulesDrawer">规则配置（免发版）</el-button>
      </div>
    </header>

    <el-card shadow="never" class="bp-config-card">
      <div class="bp-form-grid">
        <div class="bp-field bp-field-wide">
          <label class="bp-label">1. 财政预算人员表（.xls / .xlsx，含在职/退休/其他至少一张）</label>
          <div class="bp-file-row">
            <el-input
              v-model="budgetFilePath"
              size="small"
              readonly
              placeholder="请选择财政系统下载的原始预算人员表工作簿"
            />
            <el-button size="small" type="primary" plain @click="pickBudgetFile">选择文件</el-button>
          </div>
        </div>

        <div class="bp-field bp-field-wide">
          <label class="bp-label">2. 人员明细导出（.xls / .xlsx，自动兼容新版与旧版表头）</label>
          <div class="bp-file-row">
            <el-input
              v-model="personnelFilePath"
              size="small"
              readonly
              placeholder="请选择外网下载的人员明细导出表（用于核算退休费与提租补贴）"
            />
            <el-button size="small" type="primary" plain @click="pickPersonnelFile">选择文件</el-button>
          </div>
        </div>

        <div class="bp-field bp-field-wide">
          <label class="bp-label">3. 工资数据来源</label>
          <div class="bp-salary-source-row">
            <el-radio-group v-model="salarySourceMode" size="small">
              <el-radio-button value="history">系统历史工资表</el-radio-button>
              <el-radio-button value="current">当前月工资三表</el-radio-button>
              <el-radio-button value="file">手工选工资条文件</el-radio-button>
            </el-radio-group>

            <template v-if="salarySourceMode === 'history'">
              <el-select
                v-model="selectedHistoryPeriod"
                size="small"
                placeholder="选择历史工资月份"
                style="width: 240px"
              >
                <el-option
                  v-for="item in salarySources?.historyPeriods ?? []"
                  :key="item.period"
                  :label="`${item.year}年${String(item.month).padStart(2, '0')}月（${item.rowCount}条${item.sealed ? '·已封存' : ''}）`"
                  :value="item.period"
                />
              </el-select>
            </template>

            <template v-else-if="salarySourceMode === 'current'">
              <span v-if="salarySources?.currentMaster.available" class="bp-source-badge">
                期间 {{ salarySources.currentMaster.period || '未识别' }}：在职
                {{ salarySources.currentMaster.activeCount }} / 退休
                {{ salarySources.currentMaster.retiredCount }} / 其他
                {{ salarySources.currentMaster.otherCount }}
              </span>
              <span v-else class="bp-source-warn">当前月三张工资表暂无数据</span>
            </template>

            <template v-else>
              <el-input
                v-model="fileSalaryPeriod"
                size="small"
                placeholder="工资月份如 202609"
                style="width: 140px"
              />
              <el-input
                v-model="salaryFilePath"
                size="small"
                readonly
                placeholder="请选择工资条 Excel 文件"
                style="flex: 1; min-width: 180px"
              />
              <el-button size="small" @click="pickSalaryFile">选择工资条</el-button>
            </template>
          </div>
        </div>

        <div class="bp-field">
          <label class="bp-label">4. 财政生效年月（6位）</label>
          <el-input
            v-model="fiscalEffectiveMonth"
            size="small"
            placeholder="例如 202701"
            maxlength="6"
            style="width: 160px"
          />
        </div>

        <div class="bp-field">
          <label class="bp-label">提租补贴取整</label>
          <el-checkbox v-model="roundRentSubsidyUpToYuan">见分进元（向上取整到元）</el-checkbox>
        </div>

        <div class="bp-actions">
          <el-button type="primary" :loading="previewing" @click="handlePreview">
            核对预览
          </el-button>
          <el-button type="success" :loading="exporting" @click="handleExport">
            生成核对后预算表与差异表
          </el-button>
        </div>
      </div>
    </el-card>

    <div v-if="exportResult" class="bp-export-banner">
      <div class="bp-export-info">
        <strong>导出完成：</strong>
        <span>预算表：{{ exportResult.budgetOutputPath }}</span>
        <span>差异表：{{ exportResult.differenceOutputPath }}</span>
      </div>
      <div class="bp-export-btns">
        <el-button size="small" type="primary" plain @click="openPath(exportResult.budgetOutputPath)">
          打开预算表
        </el-button>
        <el-button size="small" type="success" plain @click="openPath(exportResult.differenceOutputPath)">
          打开差异表
        </el-button>
      </div>
    </div>

    <div v-if="activeSummary?.warnings.length" class="bp-warnings">
      <el-alert
        v-for="(w, i) in activeSummary.warnings"
        :key="i"
        :title="w"
        type="warning"
        show-icon
        :closable="false"
      />
    </div>

    <template v-if="activeSummary">
      <div class="bp-stats-grid">
        <div class="bp-stat-card">
          <div class="bp-stat-label">在职更新</div>
          <div class="bp-stat-value">{{ activeSummary.activeUpdated }}</div>
        </div>
        <div class="bp-stat-card">
          <div class="bp-stat-label">退休完整计算</div>
          <div class="bp-stat-value">{{ activeSummary.retiredUpdated }}</div>
        </div>
        <div class="bp-stat-card">
          <div class="bp-stat-label">遗属/其他更新</div>
          <div class="bp-stat-value">{{ activeSummary.otherUpdated }}</div>
        </div>
        <div class="bp-stat-card bp-stat-accent">
          <div class="bp-stat-label">信息增加</div>
          <div class="bp-stat-value">{{ activeSummary.newAdded }}</div>
        </div>
        <div class="bp-stat-card">
          <div class="bp-stat-label">信息调整</div>
          <div class="bp-stat-value">{{ activeSummary.changeAdjusted }}</div>
        </div>
        <div class="bp-stat-card bp-stat-warn">
          <div class="bp-stat-label">信息删除</div>
          <div class="bp-stat-value">{{ activeSummary.changeDeleted }}</div>
        </div>
        <div class="bp-stat-card bp-stat-danger">
          <div class="bp-stat-label">证件冲突未处理</div>
          <div class="bp-stat-value">{{ activeSummary.changeManual }}</div>
        </div>
        <div class="bp-stat-card">
          <div class="bp-stat-label">核对差异条数</div>
          <div class="bp-stat-value">{{ activeSummary.diffCount }}</div>
        </div>
      </div>

      <div class="bp-meta-strip">
        <span>工资来源：{{ activeSummary.salarySourceLabel }}</span>
        <span>工资月份：{{ activeSummary.periodDigits }}</span>
        <span>财政生效年月：{{ activeSummary.fiscalEffectiveDigits }}</span>
        <span>
          人员明细口径：{{ activeSummary.personnelDetailMode === 'new' ? '新版' : '旧版' }}（所属期
          {{ activeSummary.personnelLatestPeriod }}）
        </span>
      </div>

      <el-tabs v-model="resultTab" class="bp-tabs">
        <el-tab-pane :label="`核对差异明细（${activeDifferences.length}）`" name="diffs">
          <div class="bp-filter-bar">
            <el-select
              v-model="diffTypeFilter"
              size="small"
              clearable
              placeholder="按差异类型筛选"
              style="width: 200px"
            >
              <el-option v-for="t in diffTypeOptions" :key="t" :label="t" :value="t" />
            </el-select>
            <el-input
              v-model="diffKeyword"
              size="small"
              clearable
              placeholder="搜索姓名 / 证件号码 / 说明"
              style="width: 260px"
            />
          </div>

          <el-table :data="filteredDifferences" border stripe size="small" max-height="420">
            <el-table-column prop="personType" label="人员类别" width="90" />
            <el-table-column prop="differenceType" label="差异类型" width="150">
              <template #default="{ row }">
                <el-tag :type="diffTagType(row.differenceType)" size="small" effect="plain">
                  {{ row.differenceType }}
                </el-tag>
              </template>
            </el-table-column>
            <el-table-column prop="name" label="姓名" width="96" />
            <el-table-column prop="budgetId" label="预算证件号码" width="175" />
            <el-table-column prop="sourceId" label="来源证件号码" width="175" />
            <el-table-column prop="source" label="来源" width="160" />
            <el-table-column prop="note" label="说明" min-width="260" show-overflow-tooltip />
          </el-table>
        </el-tab-pane>

        <el-tab-pane label="三张预算表分表统计" name="sheets">
          <el-table :data="activeSummary.sheets" border stripe size="small">
            <el-table-column prop="category" label="类别" width="80" />
            <el-table-column prop="sheetName" label="工作表名" min-width="220" />
            <el-table-column label="是否存在" width="90">
              <template #default="{ row }">
                <el-tag :type="row.present ? 'success' : 'info'" size="small">
                  {{ row.present ? '已识别' : '缺失' }}
                </el-tag>
              </template>
            </el-table-column>
            <el-table-column prop="existingRows" label="原有人员" width="90" />
            <el-table-column prop="removedTotalRows" label="删除合计行" width="100" />
            <el-table-column prop="updatedCount" label="金额更新" width="90" />
            <el-table-column prop="addedCount" label="信息增加" width="90" />
            <el-table-column prop="adjustedCount" label="信息调整" width="90" />
            <el-table-column prop="deletedCount" label="信息删除" width="90" />
            <el-table-column prop="manualCount" label="冲突未处理" width="100" />
          </el-table>
        </el-tab-pane>
      </el-tabs>
    </template>

    <el-empty
      v-else
      description="选择财政预算人员表、人员明细导出与工资来源后，点击「核对预览」查看变更与差异"
      :image-size="72"
    />

    <el-drawer v-model="rulesDrawerOpen" title="预算更新规则配置（免发版生效）" size="580px">
      <div class="bp-rules-drawer">
        <el-alert
          type="info"
          show-icon
          :closable="false"
          title="修改列名映射、交通费标准、提租补贴比例或人员属性后点击保存即可生效，无需重新发布软件。"
        />

        <div class="bp-rules-meta">
          <span>状态：{{ ruleState?.isCustom ? '自定义规则（已覆盖默认）' : '内置 V17 默认规则' }}</span>
          <span v-if="ruleState?.updatedAt">上次更新：{{ ruleState.updatedAt.slice(0, 19).replace('T', ' ') }}</span>
        </div>

        <div class="bp-rules-actions">
          <el-button size="small" @click="handleImportRules">导入规则 JSON</el-button>
          <el-button size="small" @click="handleExportRules">导出当前规则 JSON</el-button>
          <el-button size="small" type="warning" plain @click="handleResetRules">恢复默认 V17</el-button>
        </div>

        <el-input
          v-model="rulesJsonDraft"
          type="textarea"
          :rows="22"
          spellcheck="false"
          class="bp-rules-editor"
        />

        <div class="bp-rules-footer">
          <el-button @click="rulesDrawerOpen = false">取消</el-button>
          <el-button type="primary" :loading="savingRules" @click="handleSaveRules">
            校验并保存生效
          </el-button>
        </div>
      </div>
    </el-drawer>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import type {
  BudgetPersonnelDifferenceItem,
  BudgetPersonnelExportResult,
  BudgetPersonnelPreviewResult,
  BudgetPersonnelRuleState,
  BudgetPersonnelRunInput,
  BudgetPersonnelRunSummary,
  BudgetPersonnelSalarySourceSummary,
  BudgetSalarySourceMode
} from '@shared/budgetPersonnelTypes'

const props = defineProps<{ active?: boolean }>()

const budgetFilePath = ref('')
const personnelFilePath = ref('')
const salarySourceMode = ref<BudgetSalarySourceMode>('history')
const selectedHistoryPeriod = ref('')
const fileSalaryPeriod = ref(defaultCurrentYm())
const salaryFilePath = ref('')
const fiscalEffectiveMonth = ref(`${new Date().getFullYear() + 1}01`)
const roundRentSubsidyUpToYuan = ref(true)

const loadingSources = ref(false)
const salarySources = ref<BudgetPersonnelSalarySourceSummary | null>(null)
const ruleState = ref<BudgetPersonnelRuleState | null>(null)

const previewing = ref(false)
const exporting = ref(false)
const previewResult = ref<BudgetPersonnelPreviewResult | null>(null)
const exportResult = ref<BudgetPersonnelExportResult | null>(null)

const resultTab = ref<'diffs' | 'sheets'>('diffs')
const diffTypeFilter = ref('')
const diffKeyword = ref('')

const rulesDrawerOpen = ref(false)
const rulesJsonDraft = ref('')
const savingRules = ref(false)

function defaultCurrentYm(): string {
  const now = new Date()
  return `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}`
}

const activeSummary = computed<BudgetPersonnelRunSummary | null>(
  () => exportResult.value?.summary ?? previewResult.value?.summary ?? null
)

const activeDifferences = computed<BudgetPersonnelDifferenceItem[]>(
  () => exportResult.value?.differences ?? previewResult.value?.differences ?? []
)

const diffTypeOptions = computed(() => {
  const set = new Set<string>()
  for (const item of activeDifferences.value) {
    if (item.differenceType) set.add(item.differenceType)
  }
  return Array.from(set)
})

const filteredDifferences = computed(() => {
  const kw = diffKeyword.value.trim().toLowerCase()
  return activeDifferences.value.filter((item) => {
    if (diffTypeFilter.value && item.differenceType !== diffTypeFilter.value) return false
    if (!kw) return true
    return (
      item.name.toLowerCase().includes(kw) ||
      item.budgetId.toLowerCase().includes(kw) ||
      item.sourceId.toLowerCase().includes(kw) ||
      item.note.toLowerCase().includes(kw) ||
      item.differenceType.toLowerCase().includes(kw)
    )
  })
})

function diffTagType(diffType: string): 'danger' | 'warning' | 'success' | 'info' {
  if (diffType.includes('冲突') || diffType.includes('多条') || diffType.includes('缺失')) return 'danger'
  if (diffType.includes('缺少') || diffType.includes('变化') || diffType.includes('无') || diffType.includes('为0')) {
    return 'warning'
  }
  if (diffType.includes('新增')) return 'success'
  return 'info'
}

async function loadSalarySources() {
  loadingSources.value = true
  try {
    const res = await window.salaryApi.budgetPersonnel.getSalarySources()
    salarySources.value = res
    if (!selectedHistoryPeriod.value && res.historyPeriods.length > 0) {
      selectedHistoryPeriod.value = res.historyPeriods[0].period
    }
    if (res.historyPeriods.length === 0 && res.currentMaster.available && salarySourceMode.value === 'history') {
      salarySourceMode.value = 'current'
    }
  } catch (error) {
    ElMessage.error((error as Error).message || '读取工资来源失败')
  } finally {
    loadingSources.value = false
  }
}

async function loadRuleState() {
  try {
    const state = await window.salaryApi.budgetPersonnel.getRules()
    ruleState.value = state
    roundRentSubsidyUpToYuan.value = state.rules.options.roundRentSubsidyUpToYuan
  } catch (error) {
    ElMessage.error((error as Error).message || '读取预算规则失败')
  }
}

async function pickBudgetFile() {
  const picked = await window.salaryApi.budgetPersonnel.pickExcel('选择财政预算人员表工作簿')
  if (picked) {
    budgetFilePath.value = picked
    exportResult.value = null
  }
}

async function pickPersonnelFile() {
  const picked = await window.salaryApi.budgetPersonnel.pickExcel('选择人员明细导出（退休人员待遇明细）')
  if (picked) {
    personnelFilePath.value = picked
    exportResult.value = null
  }
}

async function pickSalaryFile() {
  const picked = await window.salaryApi.budgetPersonnel.pickExcel('选择工资条 Excel 文件')
  if (picked) {
    salaryFilePath.value = picked
    exportResult.value = null
  }
}

function buildRunInput(): BudgetPersonnelRunInput | null {
  if (!budgetFilePath.value.trim()) {
    ElMessage.warning('请先选择财政预算人员表')
    return null
  }
  if (!personnelFilePath.value.trim()) {
    ElMessage.warning('请先选择人员明细导出文件')
    return null
  }
  const fiscal = fiscalEffectiveMonth.value.replace(/\D/g, '')
  if (fiscal.length !== 6) {
    ElMessage.warning('请输入 6 位财政生效年月，例如 202701')
    return null
  }
  if (salarySourceMode.value === 'history' && !selectedHistoryPeriod.value) {
    ElMessage.warning('请选择历史工资月份')
    return null
  }
  if (salarySourceMode.value === 'file') {
    if (!salaryFilePath.value.trim()) {
      ElMessage.warning('请选择工资条 Excel 文件')
      return null
    }
    if (fileSalaryPeriod.value.replace(/\D/g, '').length !== 6) {
      ElMessage.warning('请输入 6 位工资月份，例如 202609')
      return null
    }
  }
  return {
    budgetFilePath: budgetFilePath.value.trim(),
    personnelFilePath: personnelFilePath.value.trim(),
    salarySourceMode: salarySourceMode.value,
    salaryPeriod:
      salarySourceMode.value === 'history'
        ? selectedHistoryPeriod.value
        : salarySourceMode.value === 'file'
          ? fileSalaryPeriod.value
          : salarySources.value?.currentMaster.period,
    salaryFilePath: salarySourceMode.value === 'file' ? salaryFilePath.value.trim() : undefined,
    fiscalEffectiveMonth: fiscal,
    roundRentSubsidyUpToYuan: roundRentSubsidyUpToYuan.value
  }
}

async function handlePreview() {
  const input = buildRunInput()
  if (!input) return
  previewing.value = true
  exportResult.value = null
  try {
    previewResult.value = await window.salaryApi.budgetPersonnel.preview(input)
    ElMessage.success(`核对预览完成，共 ${previewResult.value.summary.diffCount} 条差异`)
  } catch (error) {
    ElMessage.error((error as Error).message || '核对预览失败')
  } finally {
    previewing.value = false
  }
}

async function handleExport() {
  const input = buildRunInput()
  if (!input) return
  exporting.value = true
  try {
    exportResult.value = await window.salaryApi.budgetPersonnel.exportReconcile(input)
    previewResult.value = {
      summary: exportResult.value.summary,
      differences: exportResult.value.differences
    }
    ElMessage.success('已生成核对后预算人员表与核对差异表')
  } catch (error) {
    ElMessage.error((error as Error).message || '导出失败')
  } finally {
    exporting.value = false
  }
}

async function openPath(targetPath: string) {
  try {
    await window.salaryApi.openLocalPath(targetPath)
  } catch (error) {
    ElMessage.error((error as Error).message || '打开文件失败')
  }
}

function openRulesDrawer() {
  rulesJsonDraft.value = JSON.stringify(ruleState.value?.rules ?? {}, null, 2)
  rulesDrawerOpen.value = true
}

async function handleSaveRules() {
  let parsed: unknown
  try {
    parsed = JSON.parse(rulesJsonDraft.value)
  } catch (error) {
    ElMessage.error(`JSON 语法错误：${(error as Error).message}`)
    return
  }
  savingRules.value = true
  try {
    ruleState.value = await window.salaryApi.budgetPersonnel.saveRules(parsed)
    roundRentSubsidyUpToYuan.value = ruleState.value.rules.options.roundRentSubsidyUpToYuan
    rulesDrawerOpen.value = false
    ElMessage.success('规则已保存并立即生效')
  } catch (error) {
    ElMessage.error((error as Error).message || '保存规则失败')
  } finally {
    savingRules.value = false
  }
}

async function handleImportRules() {
  try {
    const updated = await window.salaryApi.budgetPersonnel.importRules()
    if (!updated) return
    ruleState.value = updated
    rulesJsonDraft.value = JSON.stringify(updated.rules, null, 2)
    roundRentSubsidyUpToYuan.value = updated.rules.options.roundRentSubsidyUpToYuan
    ElMessage.success('已导入规则 JSON 并生效')
  } catch (error) {
    ElMessage.error((error as Error).message || '导入规则失败')
  }
}

async function handleExportRules() {
  try {
    const res = await window.salaryApi.budgetPersonnel.exportRules()
    ElMessage.success(`规则已导出至：${res.filePath}`)
  } catch (error) {
    ElMessage.error((error as Error).message || '导出规则失败')
  }
}

async function handleResetRules() {
  try {
    const state = await window.salaryApi.budgetPersonnel.resetRules()
    ruleState.value = state
    rulesJsonDraft.value = JSON.stringify(state.rules, null, 2)
    roundRentSubsidyUpToYuan.value = state.rules.options.roundRentSubsidyUpToYuan
    ElMessage.success('已恢复内置 V17 默认规则')
  } catch (error) {
    ElMessage.error((error as Error).message || '恢复默认规则失败')
  }
}

onMounted(() => {
  void loadSalarySources()
  void loadRuleState()
})

watch(
  () => props.active,
  (isActive) => {
    if (isActive) {
      void loadSalarySources()
    }
  }
)
</script>

<style scoped>
.bp-page {
  flex: 1;
  min-width: 0;
  padding: 16px 20px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.bp-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.bp-toolbar-left {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.bp-title {
  margin: 0;
  font-size: 18px;
  font-weight: 600;
}

.bp-subtitle {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.bp-toolbar-right {
  display: flex;
  align-items: center;
  gap: 8px;
}

.bp-config-card :deep(.el-card__body) {
  padding: 14px 16px;
}

.bp-form-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(260px, 1fr));
  gap: 12px 16px;
  align-items: end;
}

.bp-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.bp-field-wide {
  grid-column: 1 / -1;
}

.bp-label {
  font-size: 12px;
  font-weight: 500;
  color: var(--el-text-color-regular);
}

.bp-file-row {
  display: flex;
  gap: 8px;
  align-items: center;
}

.bp-salary-source-row {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.bp-source-badge {
  font-size: 12px;
  color: var(--el-color-success-dark-2);
  background: var(--el-color-success-light-9);
  padding: 4px 10px;
  border-radius: 4px;
}

.bp-source-warn {
  font-size: 12px;
  color: var(--el-color-warning-dark-2);
}

.bp-actions {
  grid-column: 1 / -1;
  display: flex;
  gap: 10px;
  padding-top: 4px;
}

.bp-export-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  padding: 10px 14px;
  border-radius: 6px;
  background: var(--el-color-success-light-9);
  border: 1px solid var(--el-color-success-light-7);
}

.bp-export-info {
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-size: 12px;
}

.bp-export-btns {
  display: flex;
  gap: 8px;
}

.bp-warnings {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.bp-stats-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(125px, 1fr));
  gap: 10px;
}

.bp-stat-card {
  padding: 10px 12px;
  border-radius: 6px;
  border: 1px solid var(--el-border-color-lighter);
  background: var(--el-bg-color);
}

.bp-stat-label {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.bp-stat-value {
  margin-top: 4px;
  font-size: 20px;
  font-weight: 600;
}

.bp-stat-accent .bp-stat-value {
  color: var(--el-color-success);
}

.bp-stat-warn .bp-stat-value {
  color: var(--el-color-warning);
}

.bp-stat-danger .bp-stat-value {
  color: var(--el-color-danger);
}

.bp-meta-strip {
  display: flex;
  gap: 16px;
  flex-wrap: wrap;
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.bp-filter-bar {
  display: flex;
  gap: 10px;
  margin-bottom: 10px;
  flex-wrap: wrap;
}

.bp-rules-drawer {
  display: flex;
  flex-direction: column;
  gap: 12px;
  height: 100%;
}

.bp-rules-meta {
  display: flex;
  justify-content: space-between;
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.bp-rules-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}

.bp-rules-editor :deep(textarea) {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 12px;
}

.bp-rules-footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: auto;
}
</style>
