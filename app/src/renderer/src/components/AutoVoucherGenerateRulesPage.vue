<template>
  <el-card shadow="never" class="auto-voucher-rules-card">
    <template #header>
      <div class="card-header">
        <span>自动生成凭证规则</span>
        <div class="rule-version-tags">
          <el-tag size="small" type="success">规则库 {{ autoVoucherRuleLibrary.libraryVersion }}</el-tag>
          <el-tag size="small" type="info">结构 v{{ autoVoucherRuleLibrary.schemaVersion }}</el-tag>
        </div>
      </div>
    </template>

    <div class="backup-desc auto-rule-toolbar">
      规则用于一体化系统“凭证生成”页：先筛选政府经济分类 50502，再按部门经济分类分组生成凭证。
      系统升级时，用户修改过的规则以用户版本为准。
    </div>

    <el-form label-width="110px" class="auto-rule-generation">
      <el-row :gutter="16">
        <el-col :span="8">
          <el-form-item label="分组方式">
            <el-select v-model="autoVoucherGeneration.groupBy" disabled>
              <el-option label="按部门经济分类" value="expenseEcoCode" />
            </el-select>
          </el-form-item>
        </el-col>
        <el-col :span="10">
          <el-form-item label="摘要模板">
            <el-input
              v-model="autoVoucherGeneration.summaryTemplate"
              placeholder="支付{{expenseEcoNameWithoutCode}}"
              @change="markAutoGenerationModified"
            />
          </el-form-item>
        </el-col>
        <el-col :span="6">
          <el-form-item label="附单据张数">
            <el-select v-model="autoVoucherGeneration.attachmentCount" disabled>
              <el-option label="选择条目数" value="selectedRowCount" />
            </el-select>
          </el-form-item>
        </el-col>
      </el-row>
    </el-form>

    <div v-loading="autoVoucherRulesLoading" class="auto-rule-list">
      <div class="auto-rule-list-head">
        <strong>规则列表</strong>
        <div class="backup-actions">
          <el-button size="small" @click="addAutoVoucherRule('include')">新增纳入规则</el-button>
          <el-button size="small" @click="addAutoVoucherRule('setExpenseEco')">新增改分类规则</el-button>
        </div>
      </div>

      <div v-if="!autoVoucherRules.length" class="auto-rule-empty">暂无规则</div>
      <div v-for="(rule, ruleIndex) in autoVoucherRules" :key="rule.id" class="auto-rule-item">
        <div class="auto-rule-head">
          <div class="auto-rule-title">
            <el-switch v-model="rule.enabled" @change="markAutoRuleModified(rule)" />
            <el-input v-model="rule.name" class="auto-rule-name" @change="markAutoRuleModified(rule)" />
            <el-tag size="small" :type="rule.origin === 'user' ? 'warning' : 'info'">
              {{ rule.origin === 'user' ? '用户规则' : '系统规则' }}
            </el-tag>
            <el-tag v-if="rule.userModified" size="small" type="success">用户已修改</el-tag>
          </div>
          <div class="auto-rule-row-actions">
            <el-input-number
              v-model="rule.priority"
              size="small"
              :min="1"
              :step="10"
              controls-position="right"
              @change="markAutoRuleModified(rule)"
            />
            <el-button size="small" @click="moveAutoVoucherRule(ruleIndex, -1)">上移</el-button>
            <el-button size="small" @click="moveAutoVoucherRule(ruleIndex, 1)">下移</el-button>
            <el-button size="small" @click="duplicateAutoVoucherRule(ruleIndex)">复制</el-button>
            <el-button size="small" type="danger" plain @click="removeAutoVoucherRule(ruleIndex)">删除</el-button>
          </div>
        </div>

        <div class="auto-rule-section">
          <div class="auto-rule-section-title">
            <span>匹配条件</span>
            <el-button size="small" text @click="addAutoVoucherCondition(rule)">添加条件</el-button>
          </div>
          <div v-for="(condition, conditionIndex) in rule.conditions" :key="conditionIndex" class="auto-rule-line">
            <el-select v-model="condition.field" size="small" @change="markAutoRuleModified(rule)">
              <el-option v-for="item in autoVoucherFieldOptions" :key="item.value" :label="item.label" :value="item.value" />
            </el-select>
            <el-select
              :model-value="condition.operator"
              size="small"
              @update:model-value="updateAutoVoucherConditionOperator(rule, condition, String($event))"
            >
              <el-option v-for="item in autoVoucherOperatorOptions" :key="item.value" :label="item.label" :value="item.value" />
            </el-select>
            <el-input
              :model-value="conditionValueText(condition)"
              size="small"
              placeholder="多个值用逗号或顿号分隔"
              @update:model-value="setAutoVoucherConditionValue(rule, condition, String($event))"
            />
            <el-button size="small" text type="danger" @click="removeAutoVoucherCondition(rule, conditionIndex)">删除</el-button>
          </div>
        </div>

        <div class="auto-rule-section">
          <div class="auto-rule-section-title">
            <span>执行动作</span>
            <el-button size="small" text @click="addAutoVoucherAction(rule)">添加动作</el-button>
          </div>
          <div v-for="(action, actionIndex) in rule.actions" :key="actionIndex" class="auto-rule-line">
            <el-select
              :model-value="action.type"
              size="small"
              @update:model-value="updateAutoVoucherActionType(rule, actionIndex, String($event))"
            >
              <el-option v-for="item in autoVoucherActionOptions" :key="item.value" :label="item.label" :value="item.value" />
            </el-select>
            <template v-if="action.type === 'setExpenseEco'">
              <el-input v-model="action.code" size="small" placeholder="经济分类编码" @change="markAutoRuleModified(rule)" />
              <el-input v-model="action.name" size="small" placeholder="经济分类名称" @change="markAutoRuleModified(rule)" />
              <el-input v-model="action.id" size="small" placeholder="一体化ID，可空" @change="markAutoRuleModified(rule)" />
            </template>
            <span v-else class="auto-rule-action-hint">{{ autoVoucherActionHint(action.type) }}</span>
            <el-button size="small" text type="danger" @click="removeAutoVoucherAction(rule, actionIndex)">删除</el-button>
          </div>
        </div>
      </div>
    </div>
  </el-card>
</template>

<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue'
import { ElMessage } from 'element-plus'
import {
  createDefaultAutoVoucherGenerateRuleLibrary,
  normalizeAutoVoucherGenerateRuleLibrary,
  type AutoVoucherGenerateAction,
  type AutoVoucherGenerateAction as AutoVoucherAction,
  type AutoVoucherGenerateCondition,
  type AutoVoucherGenerateField,
  type AutoVoucherGenerateOperator,
  type AutoVoucherGenerateRule,
  type AutoVoucherGenerateRuleLibrary,
  type AutoVoucherGenerateSettings
} from '~/autoVoucherGenerateRules'

const props = withDefaults(defineProps<{
  autoLoad?: boolean
}>(), {
  autoLoad: true
})

const autoVoucherRulesLoading = ref(false)
const autoVoucherRuleLibrary = ref<AutoVoucherGenerateRuleLibrary>(createDefaultAutoVoucherGenerateRuleLibrary())
const autoVoucherRules = ref<AutoVoucherGenerateRule[]>(cloneRule(autoVoucherRuleLibrary.value.rules))
const autoVoucherGeneration = reactive<AutoVoucherGenerateSettings>({ ...autoVoucherRuleLibrary.value.generation })

const autoVoucherFieldOptions: Array<{ label: string; value: AutoVoucherGenerateField }> = [
  { label: '政府经济分类编码', value: 'gov_exp_eco_code' },
  { label: '政府经济分类名称', value: 'gov_exp_eco_name' },
  { label: '部门经济分类编码', value: 'expense_eco_code' },
  { label: '部门经济分类名称', value: 'expense_eco_name' },
  { label: '单据类型', value: 'bill_type' },
  { label: '收款人名称', value: 'payee_name' },
  { label: '摘要', value: 'summary' }
]
const autoVoucherOperatorOptions: Array<{ label: string; value: AutoVoucherGenerateOperator }> = [
  { label: '等于', value: 'equals' },
  { label: '包含', value: 'contains' },
  { label: '包含任一', value: 'containsAny' },
  { label: '不包含', value: 'notContains' }
]
const autoVoucherActionOptions: Array<{ label: string; value: AutoVoucherGenerateAction['type'] }> = [
  { label: '纳入自动生成', value: 'include' },
  { label: '排除', value: 'exclude' },
  { label: '修改部门经济分类', value: 'setExpenseEco' }
]

function cloneRule<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function applyAutoVoucherRuleLibrary(library: AutoVoucherGenerateRuleLibrary) {
  const normalized = normalizeAutoVoucherGenerateRuleLibrary(library)
  autoVoucherRuleLibrary.value = normalized
  autoVoucherRules.value = cloneRule(normalized.rules)
  Object.assign(autoVoucherGeneration, normalized.generation)
}

async function loadAutoVoucherRules() {
  autoVoucherRulesLoading.value = true
  try {
    const data = await window.salaryApi.getAutoVoucherGenerateRuleLibrary()
    applyAutoVoucherRuleLibrary(data)
  } catch (error: any) {
    ElMessage.error('加载自动生成凭证规则失败：' + (error?.message || error))
    applyAutoVoucherRuleLibrary(createDefaultAutoVoucherGenerateRuleLibrary())
  } finally {
    autoVoucherRulesLoading.value = false
  }
}

function buildAutoVoucherRuleLibrary(): AutoVoucherGenerateRuleLibrary {
  return normalizeAutoVoucherGenerateRuleLibrary({
    ...autoVoucherRuleLibrary.value,
    generation: cloneRule(autoVoucherGeneration),
    rules: cloneRule(autoVoucherRules.value),
    updatedAt: new Date().toISOString()
  })
}

function markAutoRuleModified(rule: AutoVoucherGenerateRule) {
  rule.userModified = true
  rule.updatedAt = new Date().toISOString()
  if (!rule.origin) rule.origin = 'user'
}

function markAutoGenerationModified() {
  autoVoucherRuleLibrary.value.updatedAt = new Date().toISOString()
}

function newAutoVoucherRuleId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.floor(Math.random() * 1000)}`
}

function addAutoVoucherRule(kind: 'include' | 'setExpenseEco') {
  const now = new Date().toISOString()
  autoVoucherRules.value.push({
    id: newAutoVoucherRuleId(kind === 'include' ? 'R-INCLUDE' : 'R-ECO'),
    name: kind === 'include' ? '新的纳入规则' : '新的改分类规则',
    enabled: true,
    priority: (autoVoucherRules.value.length + 1) * 10,
    origin: 'user',
    userModified: true,
    updatedAt: now,
    conditions: [kind === 'include'
      ? { field: 'gov_exp_eco_code', operator: 'equals', value: '50502' }
      : { field: 'payee_name', operator: 'containsAny', value: [] }],
    actions: [kind === 'include'
      ? { type: 'include' }
      : { type: 'setExpenseEco', code: '', name: '', id: '' }]
  })
}

function duplicateAutoVoucherRule(index: number) {
  const source = autoVoucherRules.value[index]
  if (!source) return
  const copy = cloneRule(source)
  copy.id = newAutoVoucherRuleId('R-COPY')
  copy.name = `${copy.name} 副本`
  copy.origin = 'user'
  copy.userModified = true
  copy.updatedAt = new Date().toISOString()
  autoVoucherRules.value.splice(index + 1, 0, copy)
}

function removeAutoVoucherRule(index: number) {
  autoVoucherRules.value.splice(index, 1)
}

function moveAutoVoucherRule(index: number, offset: number) {
  const target = index + offset
  if (target < 0 || target >= autoVoucherRules.value.length) return
  const [item] = autoVoucherRules.value.splice(index, 1)
  autoVoucherRules.value.splice(target, 0, item)
  autoVoucherRules.value.forEach((rule, i) => {
    rule.priority = (i + 1) * 10
    markAutoRuleModified(rule)
  })
}

function addAutoVoucherCondition(rule: AutoVoucherGenerateRule) {
  rule.conditions.push({ field: 'summary', operator: 'contains', value: '' })
  markAutoRuleModified(rule)
}

function removeAutoVoucherCondition(rule: AutoVoucherGenerateRule, index: number) {
  rule.conditions.splice(index, 1)
  markAutoRuleModified(rule)
}

function conditionValueText(condition: AutoVoucherGenerateCondition) {
  return Array.isArray(condition.value) ? condition.value.join('，') : String(condition.value || '')
}

function splitRuleTokens(value: string): string[] {
  return Array.from(new Set(String(value || '').split(/[,\n，、;；]/).map((item) => item.trim()).filter(Boolean)))
}

function setAutoVoucherConditionValue(rule: AutoVoucherGenerateRule, condition: AutoVoucherGenerateCondition, value: string) {
  condition.value = condition.operator === 'containsAny' ? splitRuleTokens(value) : value
  markAutoRuleModified(rule)
}

function updateAutoVoucherConditionOperator(rule: AutoVoucherGenerateRule, condition: AutoVoucherGenerateCondition, value: string) {
  const operator = value as AutoVoucherGenerateOperator
  condition.operator = operator
  condition.value = operator === 'containsAny' ? splitRuleTokens(conditionValueText(condition)) : conditionValueText(condition)
  markAutoRuleModified(rule)
}

function addAutoVoucherAction(rule: AutoVoucherGenerateRule) {
  rule.actions.push({ type: 'include' })
  markAutoRuleModified(rule)
}

function removeAutoVoucherAction(rule: AutoVoucherGenerateRule, index: number) {
  rule.actions.splice(index, 1)
  markAutoRuleModified(rule)
}

function updateAutoVoucherActionType(rule: AutoVoucherGenerateRule, actionIndex: number, value: string) {
  const type = value as AutoVoucherAction['type']
  rule.actions[actionIndex] = type === 'setExpenseEco'
    ? { type, code: '', name: '', id: '' }
    : { type }
  markAutoRuleModified(rule)
}

function autoVoucherActionHint(type: AutoVoucherGenerateAction['type']) {
  if (type === 'include') return '符合条件的数据会进入自动生成范围'
  if (type === 'exclude') return '符合条件的数据会被排除'
  return ''
}

defineExpose({
  applyRuleLibrary: applyAutoVoucherRuleLibrary,
  getRuleLibrary: buildAutoVoucherRuleLibrary,
  loadRuleLibrary: loadAutoVoucherRules
})

onMounted(() => {
  if (props.autoLoad) {
    void loadAutoVoucherRules()
  }
})
</script>

<style scoped>
.auto-voucher-rules-card {
  border-color: var(--border);
  border-radius: var(--radius);
  box-shadow: none;
}

.auto-voucher-rules-card :deep(.el-card__header) {
  padding: 11px 14px;
  background: var(--surface-2);
  border-bottom-color: var(--border);
}

.auto-voucher-rules-card :deep(.el-card__body) {
  padding: 14px;
}

.card-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  color: var(--text);
  font-size: 14px;
  font-weight: 600;
}

.backup-desc,
.backup-meta {
  color: var(--text-3);
  font-size: 13px;
  line-height: 1.7;
}

.backup-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  justify-content: flex-end;
}

.backup-actions .el-button {
  margin-left: 0;
}

.rule-version-tags {
  display: flex;
  gap: 8px;
  align-items: center;
}

.auto-rule-list-head,
.auto-rule-head {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  align-items: flex-start;
}

.auto-rule-toolbar {
  margin-bottom: 4px;
}

.auto-rule-generation {
  margin-top: 14px;
}

.auto-rule-list {
  margin-top: 8px;
}

.auto-rule-list-head {
  align-items: center;
  margin-bottom: 10px;
}

.auto-rule-empty {
  color: var(--text-muted);
  padding: 14px 0;
}

.auto-rule-item {
  border: 1px solid var(--border);
  border-radius: var(--radius);
  padding: 12px;
  margin-top: 10px;
  background: var(--surface);
}

.auto-rule-title {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex: 1;
}

.auto-rule-name {
  max-width: 320px;
}

.auto-rule-row-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  justify-content: flex-end;
}

.auto-rule-section {
  margin-top: 12px;
  padding-top: 10px;
  border-top: 1px dashed var(--border);
}

.auto-rule-section-title {
  display: flex;
  justify-content: space-between;
  align-items: center;
  color: var(--text-3);
  font-size: 13px;
  margin-bottom: 8px;
}

.auto-rule-line {
  display: grid;
  grid-template-columns: minmax(140px, 1fr) minmax(110px, 0.8fr) minmax(180px, 1.4fr) auto;
  gap: 8px;
  align-items: center;
  margin-top: 8px;
}

.auto-rule-section .auto-rule-line:has(.auto-rule-action-hint) {
  grid-template-columns: minmax(140px, 1fr) minmax(240px, 2.2fr) auto;
}

.auto-rule-action-hint {
  color: var(--text-3);
  font-size: 13px;
}
</style>
