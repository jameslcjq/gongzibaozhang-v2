<template>
  <section class="pb-page">
    <div class="pb-toolbar">
      <div class="pb-toolbar-left">
        <h2 class="pb-title">经费检测</h2>
        <el-select v-model="selectedYear" size="small" style="width: 96px" @change="loadYearData">
          <el-option v-for="y in yearOptions" :key="y" :label="`${y}年`" :value="y" />
        </el-select>
        <span class="pb-inline-label">申报月份</span>
        <el-select v-model="applyMonth" size="small" style="width: 82px">
          <el-option v-for="m in 12" :key="m" :label="`${m}月`" :value="m" />
        </el-select>
        <span class="pb-inline-label">剩余月数</span>
        <el-input-number v-model="remainingMonths" :min="0" :max="12" size="small" style="width: 92px" />
        <el-button size="small" :loading="loadingBaseline" @click="loadYearData">刷新本地数据</el-button>
      </div>

      <div class="pb-toolbar-right">
        <el-button
          size="small"
          :type="planIndicator ? 'success' : 'primary'"
          plain
          :loading="loadingIndicator"
          @click="importIndicator()"
        >
          {{ planIndicator ? '✓ 更新用款计划表' : '导入用款计划表' }}
        </el-button>
        <el-button
          size="small"
          :type="balanceIndicator ? 'success' : 'primary'"
          :plain="Boolean(balanceIndicator)"
          :loading="loadingIndicator"
          @click="importIndicator()"
        >
          {{ balanceIndicator ? '✓ 更新直接支付表' : '导入直接支付表' }}
        </el-button>
        <el-button size="small" type="warning" plain :loading="loadingAudit" @click="importAuditVouchers()">
          导入集中支付明细
        </el-button>
        <el-button
          size="small"
          type="primary"
          :disabled="!hasIndicatorData"
          :loading="exportingApplication"
          @click="handleExportApplication"
        >
          导出1行申报表
        </el-button>
        <el-button
          size="small"
          type="success"
          plain
          :disabled="!auditResult"
          :loading="exportingAudit"
          @click="handleExportAudit"
        >
          导出串科体检报告
        </el-button>
      </div>
    </div>

    <div
      v-if="detectedFiles && (detectedFiles.planEntryFilePath || detectedFiles.indicatorFilePath || detectedFiles.voucherFilePath)"
      class="pb-detect-bar"
    >
      <span class="pb-detect-label">数据导入目录已检测到：</span>
      <el-button
        v-if="detectedFiles.planEntryFilePath"
        size="small"
        link
        type="primary"
        @click="importIndicator(detectedFiles.planEntryFilePath)"
      >
        一键读取用款计划表（{{ detectedFiles.planEntryFileName }}）
      </el-button>
      <el-button
        v-if="detectedFiles.indicatorFilePath"
        size="small"
        link
        type="primary"
        @click="importIndicator(detectedFiles.indicatorFilePath)"
      >
        一键读取指标余额表（{{ detectedFiles.indicatorFileName }}）
      </el-button>
      <el-button
        v-if="detectedFiles.voucherFilePath"
        size="small"
        link
        type="warning"
        @click="importAuditVouchers(detectedFiles.voucherFilePath)"
      >
        一键体检支付明细（{{ detectedFiles.voucherFileName }}）
      </el-button>
    </div>

    <div v-if="allWarnings.length" class="pb-alerts">
      <el-alert
        v-for="(msg, idx) in allWarnings"
        :key="idx"
        :title="msg"
        type="warning"
        show-icon
        closable
      />
    </div>

    <el-tabs v-model="activeTab" class="pb-tabs">
      <el-tab-pane label="人员经费全年预测与追加" name="forecast">
        <div v-if="!hasIndicatorData" class="pb-empty-audit">
          <p class="pb-empty-title">请先导入 {{ selectedYear }} 年指标表，再查看经费余额与追加测算</p>
          <p class="pb-empty-desc">
            支持导入《一般用款计划录入》（年初导一次即按年度保存全年指标与未下计划余额）、《直接支付录入》（更新已下计划可支付余额）或《单位指标支出进度明细表》（单表一步到位）。
          </p>
          <div class="pb-empty-actions">
            <el-button type="primary" :loading="loadingIndicator" @click="importIndicator()">
              导入指标/计划表
            </el-button>
            <el-button
              v-if="detectedFiles?.planEntryFilePath"
              type="primary"
              plain
              :loading="loadingIndicator"
              @click="importIndicator(detectedFiles.planEntryFilePath)"
            >
              读取 {{ detectedFiles.planEntryFileName }}
            </el-button>
            <el-button
              v-if="detectedFiles?.indicatorFilePath"
              type="primary"
              plain
              :loading="loadingIndicator"
              @click="importIndicator(detectedFiles.indicatorFilePath)"
            >
              读取 {{ detectedFiles.indicatorFileName }}
            </el-button>
          </div>
          <p v-if="baseline" class="pb-empty-meta">
            本地已正式月结 {{ baseline.monthsCovered.length }} 个月（剩余 {{ remainingMonths }} 个月）
          </p>
        </div>

        <template v-else>
          <div class="pb-cards">
            <div class="pb-card">
              <div class="pb-card-label">累计已下达指标</div>
              <div class="pb-card-value">{{ formatMoney(totals.allocated) }}</div>
              <div class="pb-card-sub">
                年初 {{ formatMoney(totals.initialAllocated) }} · 追加 {{ formatMoney(totals.adjustmentAllocated) }}
              </div>
            </div>
            <div class="pb-card">
              <div class="pb-card-label">总剩余可用指标</div>
              <div class="pb-card-value">{{ formatMoney(totals.availableBalance) }}</div>
              <div class="pb-card-sub">
                未下计划 {{ formatMoney(totals.unplannedBalance) }} ·
                <span v-if="missingBalanceFile" class="pb-text-warn">计划可付 未导入（请导入直接支付表或集中支付明细）</span>
                <template v-else-if="usingDerivedBalanceFromAudit">
                  计划可付 {{ formatMoney(totals.planAvailableBalance) }}（由总指标−集中支付已付推算）
                </template>
                <template v-else>计划可付 {{ formatMoney(totals.planAvailableBalance) }}</template>
              </div>
            </div>
            <div class="pb-card">
              <div class="pb-card-label">全年预计总支出（参考）</div>
              <div class="pb-card-value">{{ formatMoney(totals.projectedAnnual) }}</div>
              <div class="pb-card-sub">
                已正式月结 {{ baseline?.monthsCovered.length ?? 0 }} 个月 · 剩余 {{ remainingMonths }} 个月
              </div>
            </div>
            <div class="pb-card" :class="{ 'pb-card-danger': totals.suggestedSupplement > 0 }">
              <div class="pb-card-label">建议申请追加合计</div>
              <div class="pb-card-value">{{ formatMoney(totals.suggestedSupplement) }}</div>
              <div class="pb-card-sub">
                人员经费 {{ formatMoney(totals.activeSupplement) }} · 退休提租 {{ formatMoney(totals.retiredSupplement) }}
              </div>
            </div>
          </div>

          <div class="pb-section-bar">
            <span class="pb-section-hint">
              公式：总剩余可用 = 未下计划余额 + 计划可支付余额；建议追加 = max(0, 剩余月预计 + 一次性项 + 手工调整 − 总剩余可用)
              <template v-if="loadedSourceSummary"> · 已载入：{{ loadedSourceSummary }}</template>
            </span>
            <el-button size="small" plain @click="indicatorDrawerVisible = true">
              调整指标归属（{{ indicatorRows.length }}条）
            </el-button>
          </div>

          <el-table :data="forecastRows" border size="small" class="pb-table" max-height="520">
            <el-table-column label="科目名称" min-width="136" fixed="left">
              <template #default="{ row }">
                <div class="pb-subject-cell">
                  <strong>{{ row.label }}</strong>
                  <span v-if="row.econCode" class="pb-econ-code">{{ row.econCode }}</span>
                </div>
              </template>
            </el-table-column>
            <el-table-column label="年初指标" align="right" width="112">
              <template #default="{ row }">{{ formatMoney(row.initialAllocated) }}</template>
            </el-table-column>
            <el-table-column label="年中追加" align="right" width="106">
              <template #default="{ row }">{{ formatMoney(row.adjustmentAllocated) }}</template>
            </el-table-column>
            <el-table-column label="未下计划余额" align="right" width="112">
              <template #default="{ row }">{{ formatMoney(row.unplannedBalance) }}</template>
            </el-table-column>
            <el-table-column label="计划可支付余额" align="right" width="124">
              <template #default="{ row }">
                <span v-if="missingBalanceFile" class="pb-text-warn">未导直接支付</span>
                <template v-else>{{ formatMoney(row.planAvailableBalance) }}</template>
              </template>
            </el-table-column>
            <el-table-column label="总剩余可用" align="right" width="132">
              <template #default="{ row }">
                <span :class="{ 'pb-text-warn': row.lowBalanceWarning || row.needPlanWarning }">
                  {{ formatMoney(row.availableBalance) }}
                </span>
                <el-tag v-if="row.lowBalanceWarning" size="small" type="danger" effect="plain" class="pb-mini-tag">
                  不足1月
                </el-tag>
                <el-tag v-else-if="row.needPlanWarning" size="small" type="warning" effect="plain" class="pb-mini-tag">
                  需下计划
                </el-tag>
              </template>
            </el-table-column>
            <el-table-column label="本地累计" align="right" width="114">
              <template #default="{ row }">{{ formatMoney(row.localYtd) }}</template>
            </el-table-column>
            <el-table-column v-if="auditResult" label="财政实付" align="right" width="114">
              <template #default="{ row }">{{ formatMoney(row.fiscalActualPaid) }}</template>
            </el-table-column>
            <el-table-column v-if="auditResult" label="账实差异" align="right" width="114">
              <template #default="{ row }">
                <span :class="Math.abs(row.fiscalDiff) >= 1 ? 'pb-text-warn' : 'pb-text-ok'">
                  {{ formatMoney(row.fiscalDiff) }}
                </span>
              </template>
            </el-table-column>
            <el-table-column label="月标准(可改)" align="right" width="130">
              <template #default="{ row }">
                <el-input-number
                  :model-value="monthlyStandardOverrides[row.key as PersonnelBudgetSubjectKey]"
                  :controls="false"
                  :precision="2"
                  size="small"
                  class="pb-num-input"
                  @update:model-value="(val: number | undefined) => updateMonthlyStandard(row.key as PersonnelBudgetSubjectKey, val ?? 0)"
                />
              </template>
            </el-table-column>
            <el-table-column label="剩余月预测" align="right" width="112">
              <template #default="{ row }">{{ formatMoney(row.remainingProjected) }}</template>
            </el-table-column>
            <el-table-column label="一次性项(可选)" align="right" width="130">
              <template #default="{ row }">
                <el-input-number
                  :model-value="oneOffItems[row.key as PersonnelBudgetSubjectKey]"
                  :controls="false"
                  :precision="2"
                  size="small"
                  class="pb-num-input"
                  @update:model-value="(val: number | undefined) => updateOneOffItem(row.key as PersonnelBudgetSubjectKey, val ?? 0)"
                />
              </template>
            </el-table-column>
            <el-table-column label="手工调整" align="right" width="122">
              <template #default="{ row }">
                <el-input-number
                  :model-value="manualAdjustments[row.key as PersonnelBudgetSubjectKey]"
                  :controls="false"
                  :precision="2"
                  size="small"
                  class="pb-num-input"
                  @update:model-value="(val: number | undefined) => updateManualAdjustment(row.key as PersonnelBudgetSubjectKey, val ?? 0)"
                />
              </template>
            </el-table-column>
            <el-table-column label="全年预计(参考)" align="right" width="122">
              <template #default="{ row }">{{ formatMoney(row.projectedAnnual) }}</template>
            </el-table-column>
            <el-table-column label="建议申请追加" align="right" width="124" fixed="right">
              <template #default="{ row }">
                <strong :class="row.suggestedSupplement > 0 ? 'pb-text-danger' : 'pb-text-ok'">
                  {{ formatMoney(row.suggestedSupplement) }}
                </strong>
              </template>
            </el-table-column>
          </el-table>
        </template>
      </el-tab-pane>

      <el-tab-pane :label="auditTabLabel" name="audit">
        <div v-if="!auditResult" class="pb-empty-audit">
          <p>请点击右上角「导入集中支付明细」上传一体化导出的《集中支付凭证明细查询表》进行全年串科体检。</p>
          <el-button type="warning" @click="importAuditVouchers()">选择集中支付凭证明细表</el-button>
        </div>

        <template v-else>
          <div class="pb-cards">
            <div class="pb-card">
              <div class="pb-card-label">人员经费凭证数</div>
              <div class="pb-card-value">{{ auditResult.personnelVoucherRows }}</div>
              <div class="pb-card-sub">总凭证 {{ auditResult.totalVoucherRows }} · 退库 {{ auditResult.refundRowCount }}</div>
            </div>
            <div class="pb-card" :class="{ 'pb-card-danger': auditResult.issueCount > 0 }">
              <div class="pb-card-label">检出异常笔数</div>
              <div class="pb-card-value">{{ auditResult.issueCount }}</div>
              <div class="pb-card-sub">显性/隐性串科、混付个人、零星直付</div>
            </div>
            <div class="pb-card" :class="{ 'pb-card-danger': auditResult.crossSubjectAmount > 0 }">
              <div class="pb-card-label">涉及串科总金额</div>
              <div class="pb-card-value">{{ formatMoney(auditResult.crossSubjectAmount) }}</div>
              <div class="pb-card-sub">已自动抵消退库冲销</div>
            </div>
            <div class="pb-card">
              <div class="pb-card-label">体检源文件</div>
              <div class="pb-card-value pb-card-file" :title="auditResult.fileName">{{ auditResult.fileName }}</div>
              <div class="pb-card-sub">可点击右上角导出完整体检报告</div>
            </div>
          </div>

          <div v-if="auditResult.recommendations.length" class="pb-rec-box">
            <div class="pb-rec-title">年度复盘与下年避坑建议</div>
            <ul class="pb-rec-list">
              <li v-for="(rec, idx) in auditResult.recommendations" :key="idx">{{ rec }}</li>
            </ul>
          </div>

          <div v-if="auditResult.transferEdges.length" class="pb-subblock">
            <div class="pb-subblock-title">谁借了谁的钱（跨科目借支汇总）</div>
            <el-table :data="auditResult.transferEdges" border size="small" style="max-width: 680px">
              <el-table-column label="被借用指标科目" width="180">
                <template #default="{ row }">{{ subjectLabel(row.fromSubjectKey) }}</template>
              </el-table-column>
              <el-table-column label="实际花去科目" width="180">
                <template #default="{ row }">{{ subjectLabel(row.toSubjectKey) }}</template>
              </el-table-column>
              <el-table-column prop="count" label="串科笔数" align="right" width="110" />
              <el-table-column label="涉及金额(元)" align="right">
                <template #default="{ row }">
                  <strong class="pb-text-danger">{{ formatMoney(row.amount) }}</strong>
                </template>
              </el-table-column>
            </el-table>
          </div>

          <div class="pb-subblock">
            <div class="pb-subblock-header">
              <span class="pb-subblock-title">异常明细（{{ filteredAuditIssues.length }} 笔）</span>
              <el-radio-group v-model="auditFilterKind" size="small">
                <el-radio-button value="all">全部</el-radio-button>
                <el-radio-button value="explicit-mismatch">显性串科</el-radio-button>
                <el-radio-button value="implicit-summary-mismatch">隐性串科</el-radio-button>
                <el-radio-button value="personal-in-unit-indicator">单位混付个人</el-radio-button>
                <el-radio-button value="non-central-direct-pay">零星直付</el-radio-button>
              </el-radio-group>
            </div>
            <el-table :data="filteredAuditIssues" border size="small" max-height="420">
              <el-table-column label="类型" width="124">
                <template #default="{ row }">
                  <el-tag
                    size="small"
                    :type="row.severity === 'high' ? 'danger' : row.severity === 'medium' ? 'warning' : 'info'"
                  >
                    {{ issueKindLabel(row.kind) }}
                  </el-tag>
                </template>
              </el-table-column>
              <el-table-column prop="payDate" label="支付日期" width="104" />
              <el-table-column label="金额" align="right" width="114">
                <template #default="{ row }">{{ formatMoney(row.amount) }}</template>
              </el-table-column>
              <el-table-column label="原指标科目" width="116">
                <template #default="{ row }">
                  {{ row.indicatorSubjectKey ? subjectLabel(row.indicatorSubjectKey) : '-' }}
                </template>
              </el-table-column>
              <el-table-column label="还原实际科目" width="116">
                <template #default="{ row }">
                  {{ row.actualSubjectKey ? subjectLabel(row.actualSubjectKey) : '-' }}
                </template>
              </el-table-column>
              <el-table-column prop="summary" label="支付摘要" min-width="200" show-overflow-tooltip />
              <el-table-column prop="reason" label="问题说明" min-width="260" show-overflow-tooltip />
            </el-table>
          </div>
        </template>
      </el-tab-pane>
    </el-tabs>

    <el-drawer v-model="indicatorDrawerVisible" title="指标明细归属与剔除调整" size="78%">
      <div v-if="hasIndicatorData" class="pb-drawer-body">
        <p class="pb-drawer-tip">
          已载入：{{ loadedSourceSummary || '当前年度指标' }}。可勾选剔除专款专用小指标，或对年中追加 30102 一键切换「津贴补贴 / 提租补贴」（修改自动按年度保存）。
        </p>
        <el-table :data="indicatorRows" border size="small" max-height="560">
          <el-table-column label="纳入测算" width="84" align="center">
            <template #default="{ row }">
              <el-checkbox
                :model-value="!row.excluded"
                @change="(val: boolean | string | number) => toggleIndicatorExcluded(row, !val)"
              />
            </template>
          </el-table-column>
          <el-table-column prop="docNo" label="指标文号" width="170" show-overflow-tooltip />
          <el-table-column prop="description" label="指标说明" min-width="200" show-overflow-tooltip />
          <el-table-column prop="projectName" label="预算项目" width="140" show-overflow-tooltip />
          <el-table-column label="经济科目" width="140" show-overflow-tooltip>
            <template #default="{ row }">{{ row.econCode }} {{ row.econName }}</template>
          </el-table-column>
          <el-table-column label="归属科目" width="160">
            <template #default="{ row }">
              <el-select
                v-model="row.subjectKey"
                size="small"
                style="width: 136px"
                @change="schedulePersistState"
              >
                <el-option
                  v-for="item in visibleSubjects"
                  :key="item.key"
                  :label="item.label"
                  :value="item.key"
                />
              </el-select>
            </template>
          </el-table-column>
          <el-table-column label="指标总金额" align="right" width="116">
            <template #default="{ row }">{{ formatMoney(row.allocatedAmount) }}</template>
          </el-table-column>
          <el-table-column label="未下计划余额" align="right" width="112">
            <template #default="{ row }">{{ formatMoney(row.unplannedBalance) }}</template>
          </el-table-column>
          <el-table-column label="计划可付余额" align="right" width="112">
            <template #default="{ row }">{{ formatMoney(row.planAvailableBalance) }}</template>
          </el-table-column>
        </el-table>
      </div>
    </el-drawer>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { mergeBudgetIndicatorData } from '@shared/personnelBudgetAnalysis'
import {
  createZeroSubjectMap,
  PERSONNEL_BUDGET_SUBJECTS,
  type BudgetIndicatorImportResult,
  type CrossSubjectAuditIssueKind,
  type CrossSubjectAuditResult,
  type DetectedBudgetFilesResult,
  type LocalBudgetBaselineResult,
  type ParsedBudgetIndicatorRow,
  type PersonnelBudgetSavedState,
  type PersonnelBudgetSubjectKey
} from '@shared/personnelBudgetTypes'

const props = defineProps<{ active: boolean }>()

const subjects = PERSONNEL_BUDGET_SUBJECTS
const visibleSubjects = subjects.filter((s) => s.key !== 'contractTeacher')
const subjectLabelMap = Object.fromEntries(subjects.map((s) => [s.key, s.label])) as Record<
  PersonnelBudgetSubjectKey,
  string
>

const now = new Date()
const selectedYear = ref(now.getFullYear())
const applyMonth = ref(now.getMonth() + 1)
const remainingMonths = ref(Math.max(0, 12 - (now.getMonth() + 1)))
const yearOptions = computed(() => [selectedYear.value - 1, selectedYear.value, selectedYear.value + 1])

const activeTab = ref<'forecast' | 'audit'>('forecast')
const loadingBaseline = ref(false)
const loadingIndicator = ref(false)
const loadingAudit = ref(false)
const exportingApplication = ref(false)
const exportingAudit = ref(false)
const indicatorDrawerVisible = ref(false)
const auditFilterKind = ref<'all' | CrossSubjectAuditIssueKind>('all')

const detectedFiles = ref<DetectedBudgetFilesResult | null>(null)
const baseline = ref<LocalBudgetBaselineResult | null>(null)
const planIndicator = ref<BudgetIndicatorImportResult | null>(null)
const balanceIndicator = ref<BudgetIndicatorImportResult | null>(null)
const indicatorRows = ref<ParsedBudgetIndicatorRow[]>([])
const auditResult = ref<CrossSubjectAuditResult | null>(null)

const monthlyStandardOverrides = reactive<Record<PersonnelBudgetSubjectKey, number>>(createZeroSubjectMap())
const userEditedMonthlyStandard = reactive<Partial<Record<PersonnelBudgetSubjectKey, boolean>>>({})
const oneOffItems = reactive<Record<PersonnelBudgetSubjectKey, number>>(createZeroSubjectMap())
const manualAdjustments = reactive<Record<PersonnelBudgetSubjectKey, number>>(createZeroSubjectMap())

const hasIndicatorData = computed(() => indicatorRows.value.length > 0)
const usingDerivedBalanceFromAudit = computed(() =>
  Boolean(planIndicator.value && planIndicator.value.formatType === 'plan-entry' && !balanceIndicator.value && auditResult.value)
)
const missingBalanceFile = computed(
  () => Boolean(planIndicator.value && planIndicator.value.formatType === 'plan-entry' && !balanceIndicator.value && !auditResult.value)
)

const loadedSourceSummary = computed(() => {
  const parts: string[] = []
  if (planIndicator.value) {
    const tag = planIndicator.value.formatType === 'progress' ? '指标进度表' : '用款计划表'
    parts.push(`${tag}（${planIndicator.value.fileName}）`)
  }
  if (balanceIndicator.value) {
    parts.push(`直接支付表（${balanceIndicator.value.fileName}）`)
  } else if (usingDerivedBalanceFromAudit.value && auditResult.value) {
    parts.push(`集中支付扣减（${auditResult.value.fileName}）`)
  }
  return parts.join(' + ')
})

function roundMoney(v: number): number {
  return Math.round((Number(v) || 0) * 100) / 100
}

function formatMoney(v: number): string {
  const num = roundMoney(v)
  return num.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

function subjectLabel(key: PersonnelBudgetSubjectKey): string {
  return subjectLabelMap[key] ?? key
}

function issueKindLabel(kind: CrossSubjectAuditIssueKind): string {
  switch (kind) {
    case 'explicit-mismatch':
      return '显性串科'
    case 'implicit-summary-mismatch':
      return '隐性串科'
    case 'personal-in-unit-indicator':
      return '单位混付个人'
    case 'non-central-direct-pay':
      return '零星直付'
  }
}

const allWarnings = computed(() => {
  const isSuppressedLegacyWarning = (w: string): boolean =>
    w.includes('请再导入《直接支付录入》') ||
    w.includes('专项小指标（如心理教师津贴）') ||
    w.includes('年中追加 30102 指标未写明')

  const list: string[] = []
  if (baseline.value?.warnings?.length) list.push(...baseline.value.warnings)
  if (planIndicator.value?.warnings?.length) {
    for (const w of planIndicator.value.warnings) {
      if (isSuppressedLegacyWarning(w)) continue
      list.push(w)
    }
  }
  if (balanceIndicator.value?.warnings?.length) {
    for (const w of balanceIndicator.value.warnings) {
      if (isSuppressedLegacyWarning(w)) continue
      if (planIndicator.value && w.includes('建议同时导入《一般用款计划录入》')) continue
      if (!list.includes(w)) list.push(w)
    }
  }
  return list
})

const forecastRows = computed(() => {
  const initialMap = createZeroSubjectMap()
  const adjMap = createZeroSubjectMap()
  const allocMap = createZeroSubjectMap()
  const paidMap = createZeroSubjectMap()
  const unplannedMap = createZeroSubjectMap()
  const planAvailMap = createZeroSubjectMap()
  const availMap = createZeroSubjectMap()
  const includeSpecialPaidMap: Partial<Record<PersonnelBudgetSubjectKey, boolean>> = {}

  for (const row of indicatorRows.value) {
    if (row.excluded || !row.subjectKey) continue
    const k = row.subjectKey
    if (row.isSpecialSubItem) includeSpecialPaidMap[k] = true
    allocMap[k] = roundMoney(allocMap[k] + row.allocatedAmount)
    paidMap[k] = roundMoney(paidMap[k] + row.paidAmount)
    unplannedMap[k] = roundMoney(unplannedMap[k] + (row.unplannedBalance ?? 0))
    planAvailMap[k] = roundMoney(planAvailMap[k] + (row.planAvailableBalance ?? 0))
    availMap[k] = roundMoney(availMap[k] + row.availableBalance)
    if (row.sourceType === 'initial') {
      initialMap[k] = roundMoney(initialMap[k] + row.allocatedAmount)
    } else {
      adjMap[k] = roundMoney(adjMap[k] + row.allocatedAmount)
    }
  }

  return visibleSubjects.map((meta) => {
    const k = meta.key
    const localYtd = roundMoney(baseline.value?.ytdBySubject[k] ?? 0)
    const fiscalActualPaid = roundMoney(auditResult.value?.byActualSubject[k] ?? 0)
    const fiscalDiff = roundMoney(fiscalActualPaid - localYtd)
    const monthlyStandard = roundMoney(monthlyStandardOverrides[k] ?? 0)
    const remainingProjected = roundMoney(monthlyStandard * remainingMonths.value)
    const oneOff = roundMoney(oneOffItems[k] ?? 0)
    const manual = roundMoney(manualAdjustments[k] ?? 0)
    const projectedAnnual = roundMoney(localYtd + remainingProjected + oneOff + manual)
    const allocated = allocMap[k]
    const unplannedBalance = unplannedMap[k]
    let planAvailableBalance = planAvailMap[k]
    let availableBalance = availMap[k]
    if (usingDerivedBalanceFromAudit.value && auditResult.value) {
      const regularPaid = auditResult.value.byIndicatorSubject[k] ?? 0
      const specialPaid = includeSpecialPaidMap[k] ? auditResult.value.byIndicatorSpecialSubject?.[k] ?? 0 : 0
      const totalIndicatorPaid = roundMoney(regularPaid + specialPaid)
      availableBalance = roundMoney(Math.max(0, allocated - totalIndicatorPaid))
      planAvailableBalance = roundMoney(Math.max(0, availableBalance - unplannedBalance))
    }
    const suggestedSupplement = hasIndicatorData.value
      ? roundMoney(Math.max(0, remainingProjected + oneOff + manual - availableBalance))
      : 0
    const lowBalanceWarning =
      hasIndicatorData.value && monthlyStandard > 0 && remainingMonths.value > 0 && availableBalance < monthlyStandard
    const needPlanWarning =
      hasIndicatorData.value &&
      !lowBalanceWarning &&
      suggestedSupplement === 0 &&
      monthlyStandard > 0 &&
      remainingMonths.value > 0 &&
      planAvailableBalance < monthlyStandard &&
      unplannedBalance > 0

    return {
      key: k,
      label: meta.label,
      econCode: meta.econCode,
      group: meta.group,
      initialAllocated: initialMap[k],
      adjustmentAllocated: adjMap[k],
      allocated,
      paid: paidMap[k],
      unplannedBalance,
      planAvailableBalance,
      availableBalance,
      localYtd,
      fiscalActualPaid,
      fiscalDiff,
      monthlyStandard,
      remainingProjected,
      oneOff,
      manual,
      projectedAnnual,
      suggestedSupplement,
      lowBalanceWarning,
      needPlanWarning
    }
  })
})

const totals = computed(() => {
  let initialAllocated = 0
  let adjustmentAllocated = 0
  let allocated = 0
  let paid = 0
  let unplannedBalance = 0
  let planAvailableBalance = 0
  let availableBalance = 0
  let projectedAnnual = 0
  let activeSupplement = 0
  let retiredSupplement = 0

  for (const row of forecastRows.value) {
    initialAllocated = roundMoney(initialAllocated + row.initialAllocated)
    adjustmentAllocated = roundMoney(adjustmentAllocated + row.adjustmentAllocated)
    allocated = roundMoney(allocated + row.allocated)
    paid = roundMoney(paid + row.paid)
    unplannedBalance = roundMoney(unplannedBalance + row.unplannedBalance)
    planAvailableBalance = roundMoney(planAvailableBalance + row.planAvailableBalance)
    availableBalance = roundMoney(availableBalance + row.availableBalance)
    projectedAnnual = roundMoney(projectedAnnual + row.projectedAnnual)
    if (row.group === 'retired') {
      retiredSupplement = roundMoney(retiredSupplement + row.suggestedSupplement)
    } else {
      activeSupplement = roundMoney(activeSupplement + row.suggestedSupplement)
    }
  }
  return {
    initialAllocated,
    adjustmentAllocated,
    allocated,
    paid,
    unplannedBalance,
    planAvailableBalance,
    availableBalance,
    projectedAnnual,
    activeSupplement,
    retiredSupplement,
    suggestedSupplement: roundMoney(activeSupplement + retiredSupplement)
  }
})

const auditTabLabel = computed(() =>
  auditResult.value ? `串科体检与年度复盘（${auditResult.value.issueCount}）` : '串科体检与年度复盘'
)

const filteredAuditIssues = computed(() => {
  if (!auditResult.value) return []
  if (auditFilterKind.value === 'all') return auditResult.value.issues
  return auditResult.value.issues.filter((item) => item.kind === auditFilterKind.value)
})

let persistTimer: ReturnType<typeof setTimeout> | null = null

function buildCurrentSavedState(): PersonnelBudgetSavedState {
  const editedStandards: Partial<Record<PersonnelBudgetSubjectKey, number>> = {}
  for (const meta of subjects) {
    if (userEditedMonthlyStandard[meta.key]) {
      editedStandards[meta.key] = roundMoney(monthlyStandardOverrides[meta.key])
    }
  }
  return {
    year: selectedYear.value,
    updatedAt: new Date().toISOString(),
    planIndicator: planIndicator.value ? JSON.parse(JSON.stringify(planIndicator.value)) : null,
    balanceIndicator: balanceIndicator.value ? JSON.parse(JSON.stringify(balanceIndicator.value)) : null,
    mergedRows: JSON.parse(JSON.stringify(indicatorRows.value)),
    auditResult: auditResult.value ? JSON.parse(JSON.stringify(auditResult.value)) : null,
    monthlyStandardOverrides: editedStandards,
    oneOffItems: { ...oneOffItems },
    manualAdjustments: { ...manualAdjustments }
  }
}

async function persistStateNow(): Promise<void> {
  if (persistTimer) {
    clearTimeout(persistTimer)
    persistTimer = null
  }
  try {
    await window.salaryApi.personnelBudget.saveState(buildCurrentSavedState())
  } catch {
    // 静默忽略保存失败，避免干扰前台输入
  }
}

function schedulePersistState(): void {
  if (persistTimer) clearTimeout(persistTimer)
  persistTimer = setTimeout(() => {
    void persistStateNow()
  }, 400)
}

function updateMonthlyStandard(key: PersonnelBudgetSubjectKey, value: number): void {
  monthlyStandardOverrides[key] = roundMoney(value)
  userEditedMonthlyStandard[key] = true
  schedulePersistState()
}

function updateOneOffItem(key: PersonnelBudgetSubjectKey, value: number): void {
  oneOffItems[key] = roundMoney(value)
  schedulePersistState()
}

function updateManualAdjustment(key: PersonnelBudgetSubjectKey, value: number): void {
  manualAdjustments[key] = roundMoney(value)
  schedulePersistState()
}

function toggleIndicatorExcluded(row: ParsedBudgetIndicatorRow, excluded: boolean): void {
  row.excluded = excluded
  schedulePersistState()
}

async function refreshDetectedFiles(): Promise<void> {
  try {
    detectedFiles.value = await window.salaryApi.personnelBudget.detectFiles()
  } catch {
    // 忽略扫描异常
  }
}

async function loadYearData(): Promise<void> {
  loadingBaseline.value = true
  try {
    const [baseRes, saved] = await Promise.all([
      window.salaryApi.personnelBudget.loadBaseline(selectedYear.value),
      window.salaryApi.personnelBudget.loadState(selectedYear.value)
    ])
    baseline.value = baseRes
    if (baseRes.monthsCovered.length > 0) {
      const maxMonth = Math.max(...baseRes.monthsCovered)
      remainingMonths.value = Math.max(0, 12 - maxMonth)
    } else {
      remainingMonths.value = Math.max(0, 12 - applyMonth.value)
    }

    planIndicator.value = saved?.planIndicator ?? null
    balanceIndicator.value = saved?.balanceIndicator ?? null
    indicatorRows.value = saved?.mergedRows?.length
      ? saved.mergedRows.map((r) => ({ ...r }))
      : mergeBudgetIndicatorData(planIndicator.value, balanceIndicator.value)
    auditResult.value = saved?.auditResult ?? null

    for (const meta of subjects) {
      const k = meta.key
      const savedStd = saved?.monthlyStandardOverrides?.[k]
      if (typeof savedStd === 'number' && Number.isFinite(savedStd)) {
        monthlyStandardOverrides[k] = roundMoney(savedStd)
        userEditedMonthlyStandard[k] = true
      } else {
        monthlyStandardOverrides[k] = roundMoney(baseRes.monthlyStandardBySubject[k] ?? 0)
        userEditedMonthlyStandard[k] = false
      }
      oneOffItems[k] = roundMoney(saved?.oneOffItems?.[k] ?? 0)
      manualAdjustments[k] = roundMoney(saved?.manualAdjustments?.[k] ?? 0)
    }
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '加载年度经费数据失败')
  } finally {
    loadingBaseline.value = false
  }
}

async function importIndicator(filePath?: string): Promise<void> {
  loadingIndicator.value = true
  try {
    const res = await window.salaryApi.personnelBudget.importIndicator(filePath)
    if (!res) return
    if (res.formatType === 'progress') {
      planIndicator.value = res
      balanceIndicator.value = null
    } else if (res.formatType === 'plan-entry') {
      planIndicator.value = res
    } else {
      balanceIndicator.value = res
    }
    indicatorRows.value = mergeBudgetIndicatorData(planIndicator.value, balanceIndicator.value, indicatorRows.value)
    await persistStateNow()
    const kindLabel =
      res.formatType === 'plan-entry'
        ? '一般用款计划录入'
        : res.formatType === 'progress'
          ? '单位指标支出进度明细表'
          : '直接支付录入'
    ElMessage.success(`已导入${kindLabel}（共识别 ${res.rows.length} 条人员经费指标）并自动保存到 ${selectedYear.value} 年`)
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '导入指标表失败')
  } finally {
    loadingIndicator.value = false
  }
}

async function importAuditVouchers(filePath?: string): Promise<void> {
  loadingAudit.value = true
  try {
    const res = await window.salaryApi.personnelBudget.auditVouchers(filePath)
    if (!res) return
    auditResult.value = res
    await persistStateNow()
    activeTab.value = 'audit'
    ElMessage.success(`串科体检完成：扫描 ${res.personnelVoucherRows} 笔人员经费凭证，检出 ${res.issueCount} 笔异常`)
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '导入集中支付凭证明细失败')
  } finally {
    loadingAudit.value = false
  }
}

async function handleExportApplication(): Promise<void> {
  if (!hasIndicatorData.value) return
  exportingApplication.value = true
  try {
    const amounts = createZeroSubjectMap()
    for (const row of forecastRows.value) {
      amounts[row.key] = row.suggestedSupplement
    }
    const unitCode =
      planIndicator.value?.unitCode || balanceIndicator.value?.unitCode || baseline.value?.unitCode || ''
    const unitName =
      planIndicator.value?.unitName || balanceIndicator.value?.unitName || baseline.value?.unitName || '本校'
    const res = await window.salaryApi.personnelBudget.exportApplication({
      year: selectedYear.value,
      month: applyMonth.value,
      unitCode,
      unitName,
      amounts
    })
    ElMessage.success(`已导出到数据输出目录：${res.fileName}`)
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '导出人员经费申请明细表失败')
  } finally {
    exportingApplication.value = false
  }
}

async function handleExportAudit(): Promise<void> {
  if (!auditResult.value) return
  exportingAudit.value = true
  try {
    const unitName =
      planIndicator.value?.unitName || balanceIndicator.value?.unitName || baseline.value?.unitName || '本校'
    const res = await window.salaryApi.personnelBudget.exportAudit({
      audit: auditResult.value,
      year: selectedYear.value,
      unitName
    })
    ElMessage.success(`已导出串科体检报告：${res.fileName}`)
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '导出串科体检报告失败')
  } finally {
    exportingAudit.value = false
  }
}

onMounted(() => {
  void loadYearData()
  void refreshDetectedFiles()
})

watch(
  () => props.active,
  (isActive) => {
    if (isActive) {
      void refreshDetectedFiles()
    }
  }
)
</script>

<style scoped>
.pb-page {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 16px 20px;
  overflow: auto;
  background: var(--el-bg-color-page, #f5f7fa);
}

.pb-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 12px 16px;
  background: #fff;
  border-radius: 10px;
  border: 1px solid #e5e7eb;
}

.pb-toolbar-left,
.pb-toolbar-right {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.pb-title {
  margin: 0 8px 0 0;
  font-size: 16px;
  font-weight: 600;
  color: #1f2937;
}

.pb-inline-label {
  font-size: 12px;
  color: #6b7280;
}

.pb-detect-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
  padding: 8px 14px;
  background: #eff6ff;
  border: 1px solid #bfdbfe;
  border-radius: 8px;
  font-size: 12px;
}

.pb-detect-label {
  color: #1e40af;
  font-weight: 500;
}

.pb-alerts {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.pb-tabs {
  background: #fff;
  padding: 12px 16px 16px;
  border-radius: 10px;
  border: 1px solid #e5e7eb;
}

.pb-cards {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px;
  margin-bottom: 12px;
}

.pb-card {
  padding: 12px 14px;
  border-radius: 8px;
  border: 1px solid #e5e7eb;
  background: #f9fafb;
}

.pb-card-danger {
  border-color: #fecaca;
  background: #fef2f2;
}

.pb-card-label {
  font-size: 12px;
  color: #6b7280;
}

.pb-card-value {
  margin-top: 4px;
  font-size: 18px;
  font-weight: 700;
  color: #111827;
}

.pb-card-file {
  font-size: 14px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.pb-card-danger .pb-card-value {
  color: #dc2626;
}

.pb-card-sub {
  margin-top: 4px;
  font-size: 11px;
  color: #6b7280;
}

.pb-section-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 8px;
}

.pb-section-hint {
  font-size: 12px;
  color: #6b7280;
}

.pb-subject-cell {
  display: flex;
  align-items: center;
  gap: 6px;
}

.pb-econ-code {
  font-size: 11px;
  color: #6b7280;
}

.pb-num-input {
  width: 108px;
}

.pb-text-danger {
  color: #dc2626;
}

.pb-text-warn {
  color: #d97706;
  font-weight: 600;
}

.pb-text-ok {
  color: #059669;
}

.pb-mini-tag {
  margin-left: 4px;
}

.pb-empty-audit {
  padding: 40px 20px;
  text-align: center;
  color: #6b7280;
}

.pb-empty-title {
  margin: 0 0 8px;
  font-size: 15px;
  font-weight: 600;
  color: #1f2937;
}

.pb-empty-desc {
  max-width: 680px;
  margin: 0 auto 16px;
  font-size: 12px;
  line-height: 1.7;
  color: #6b7280;
}

.pb-empty-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 10px;
}

.pb-empty-meta {
  margin: 14px 0 0;
  font-size: 12px;
  color: #4b5563;
}

.pb-rec-box {
  padding: 12px 16px;
  margin-bottom: 14px;
  border-radius: 8px;
  background: #fffbeb;
  border: 1px solid #fde68a;
}

.pb-rec-title {
  font-size: 13px;
  font-weight: 600;
  color: #92400e;
  margin-bottom: 6px;
}

.pb-rec-list {
  margin: 0;
  padding-left: 18px;
  font-size: 12px;
  color: #78350f;
  line-height: 1.7;
}

.pb-subblock {
  margin-top: 14px;
}

.pb-subblock-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 8px;
}

.pb-subblock-title {
  font-size: 13px;
  font-weight: 600;
  color: #1f2937;
  margin-bottom: 8px;
}

.pb-drawer-tip {
  margin: 0 0 10px;
  font-size: 12px;
  color: #4b5563;
}
</style>
