<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import type {
  ManualOverrideSegmentPatch,
  PersonAdjustmentPreview
} from '@shared/salaryAdjustmentBackpay'
import type { PayFieldKey } from '@shared/salaryRosterParser'

const props = defineProps<{
  modelValue: boolean
  person: PersonAdjustmentPreview | null
  cashOutYm: string
  defaultPromotionEffectiveYm: string
}>()

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  'save-segments': [payload: { personKey: string; segments: ManualOverrideSegmentPatch[] }]
}>()

interface EditableSegment {
  segmentId: string
  field: PayFieldKey
  effectiveYm: string
  beforeAmount: number
  afterAmount: number
  monthlyDelta: number
  overrideMonths: number | undefined
  overrideAmount: number | undefined
  linkedGroupId?: string
}

const editableSegments = ref<EditableSegment[]>([])
const probationLinked = ref(true)

// 双重津贴拆段弹窗状态
const splitDialogVisible = ref(false)
const splitPromoYm = ref('')
const splitPromoDelta = ref(0)
const splitTitleYm = ref('')
const splitTitleDelta = ref(0)
const splitTotalDelta = ref(0)

watch(
  () => [props.modelValue, props.person] as const,
  ([visible, person]) => {
    if (!visible || !person) return
    probationLinked.value = person.isProbationConversion
    editableSegments.value = person.segments.map((seg) => ({
      segmentId: seg.segmentId,
      field: seg.field,
      effectiveYm: seg.effectiveYm,
      beforeAmount: seg.beforeAmount,
      afterAmount: seg.afterAmount,
      monthlyDelta: seg.monthlyDelta,
      overrideMonths: seg.overrideMonths,
      overrideAmount: seg.overrideAmount,
      linkedGroupId: seg.linkedGroupId
    }))
  },
  { immediate: true }
)

const drawerVisible = computed({
  get: () => props.modelValue,
  set: (value: boolean) => emit('update:modelValue', value)
})

const canSplitAllowance = computed(() => {
  if (!props.person) return false
  const allowanceDiff = props.person.standardDiff['岗位津贴']?.delta ?? 0
  return Math.abs(allowanceDiff) > 0.005
})

function onSegmentEffectiveYmChange(seg: EditableSegment, nextYm: string): void {
  seg.effectiveYm = nextYm
  if (probationLinked.value && seg.linkedGroupId) {
    for (const item of editableSegments.value) {
      if (item.linkedGroupId === seg.linkedGroupId) {
        item.effectiveYm = nextYm
      }
    }
  }
}

function onSegmentMonthsChange(seg: EditableSegment, val: number | null | undefined): void {
  const nextVal = val === null || val === undefined || Number.isNaN(Number(val)) ? undefined : Number(val)
  seg.overrideMonths = nextVal
  if (probationLinked.value && seg.linkedGroupId) {
    for (const item of editableSegments.value) {
      if (item.linkedGroupId === seg.linkedGroupId) {
        item.overrideMonths = nextVal
      }
    }
  }
}

function openDualAllowanceSplit(): void {
  if (!props.person) return
  const allowanceSegs = editableSegments.value.filter((s) => s.field === '岗位津贴')
  const totalDelta = round2(
    props.person.standardDiff['岗位津贴']?.delta ??
      allowanceSegs.reduce((acc, s) => acc + s.monthlyDelta, 0)
  )
  splitTotalDelta.value = totalDelta
  if (allowanceSegs.length >= 2) {
    splitPromoYm.value = allowanceSegs[0].effectiveYm
    splitPromoDelta.value = allowanceSegs[0].monthlyDelta
    splitTitleYm.value = allowanceSegs[1].effectiveYm
    splitTitleDelta.value = round2(totalDelta - allowanceSegs[0].monthlyDelta)
  } else {
    splitPromoYm.value = props.defaultPromotionEffectiveYm
    splitPromoDelta.value = round2(totalDelta / 2)
    splitTitleYm.value = allowanceSegs[0]?.effectiveYm || props.defaultPromotionEffectiveYm
    splitTitleDelta.value = round2(totalDelta - splitPromoDelta.value)
  }
  splitDialogVisible.value = true
}

function onSplitPromoDeltaChange(val: number | undefined): void {
  const numeric = Number(val ?? 0)
  splitPromoDelta.value = round2(numeric)
  splitTitleDelta.value = round2(splitTotalDelta.value - splitPromoDelta.value)
}

function confirmDualAllowanceSplit(): void {
  if (!props.person) return
  if (!/^\d{4}-\d{2}$/.test(splitPromoYm.value) || !/^\d{4}-\d{2}$/.test(splitTitleYm.value)) {
    ElMessage.warning('请为两段岗位津贴选择有效的起薪月份（YYYY-MM）')
    return
  }
  const sum = round2(splitPromoDelta.value + splitTitleDelta.value)
  if (Math.abs(sum - splitTotalDelta.value) > 0.01) {
    ElMessage.warning(`两段之和(${sum.toFixed(2)})必须等于岗位津贴总月增减(${splitTotalDelta.value.toFixed(2)})`)
    return
  }

  const baseBefore = props.person.standardDiff['岗位津贴']?.before ?? 0
  const others = editableSegments.value.filter((s) => s.field !== '岗位津贴')
  const seg1: EditableSegment = {
    segmentId: `${props.person.personKey}:岗位津贴:split:1`,
    field: '岗位津贴',
    effectiveYm: splitPromoYm.value,
    beforeAmount: baseBefore,
    afterAmount: round2(baseBefore + splitPromoDelta.value),
    monthlyDelta: splitPromoDelta.value,
    overrideMonths: undefined,
    overrideAmount: undefined
  }
  const seg2: EditableSegment = {
    segmentId: `${props.person.personKey}:岗位津贴:split:2`,
    field: '岗位津贴',
    effectiveYm: splitTitleYm.value,
    beforeAmount: seg1.afterAmount,
    afterAmount: round2(seg1.afterAmount + splitTitleDelta.value),
    monthlyDelta: splitTitleDelta.value,
    overrideMonths: undefined,
    overrideAmount: undefined
  }

  editableSegments.value = [...others, seg1, seg2]
  splitDialogVisible.value = false
  saveSegments()
}

function saveSegments(): void {
  if (!props.person) return
  const payload: ManualOverrideSegmentPatch[] = editableSegments.value.map((seg) => ({
    segmentId: seg.segmentId,
    field: seg.field,
    effectiveYm: seg.effectiveYm,
    beforeAmount: seg.beforeAmount,
    afterAmount: seg.afterAmount,
    monthlyDelta: seg.monthlyDelta,
    ...(seg.overrideMonths !== undefined ? { overrideMonths: seg.overrideMonths } : {}),
    ...(seg.overrideAmount !== undefined ? { overrideAmount: seg.overrideAmount } : {}),
    ...(seg.linkedGroupId ? { linkedGroupId: seg.linkedGroupId } : {})
  }))
  emit('save-segments', { personKey: props.person.personKey, segments: payload })
}

function sourceTagType(source: 'history' | 'estimated' | 'absent'): 'success' | 'warning' | 'info' {
  if (source === 'history') return 'success'
  if (source === 'estimated') return 'warning'
  return 'info'
}

function sourceLabel(source: 'history' | 'estimated' | 'absent'): string {
  if (source === 'history') return '历史实算'
  if (source === 'estimated') return '降级估算'
  return '无记录(跳过)'
}

function formatPair(actual?: number, target?: number, delta?: number): string {
  if (actual === undefined && target === undefined) return '—'
  const a = (actual ?? 0).toFixed(0)
  const t = (target ?? 0).toFixed(0)
  const d = round2(delta ?? 0)
  if (Math.abs(d) <= 0.005) return `${a} → ${t}`
  return `${a} → ${t} (${d > 0 ? '+' : ''}${d.toFixed(2)})`
}

function round2(value: number): number {
  return Math.round(value * 100) / 100
}
</script>

<template>
  <el-drawer
    v-model="drawerVisible"
    :title="person ? `逐月实发对照与分段调整 — ${person.name}` : '逐月实发对照'"
    size="66%"
    append-to-body
    destroy-on-close
  >
    <div v-if="person" class="drawer-content">
      <div class="person-meta">
        <span><strong>身份证号：</strong>{{ person.idCard || '未匹配' }}</span>
        <span><strong>人员编号：</strong>{{ person.personCode || '—' }}</span>
        <span><strong>工作时间：</strong>{{ person.workStartYm || '—' }}</span>
        <span><strong>任职时间：</strong>{{ person.appointmentYm || '—' }}</span>
        <span><strong>兑现月份：</strong>{{ cashOutYm }}</span>
        <span>
          <strong>补发合计：</strong>
          <strong :class="person.totalBackpay >= 0 ? 'money-pos' : 'money-neg'">
            {{ person.totalBackpay >= 0 ? '+' : '' }}{{ person.totalBackpay.toFixed(2) }} 元
          </strong>
        </span>
      </div>

      <div v-if="person.warnings.length" class="warning-box">
        <div v-for="w in person.warnings" :key="w">{{ w }}</div>
      </div>

      <!-- 分段调整区（仅在职人员可微调） -->
      <section v-if="person.status === 'active'" class="section-block">
        <div class="section-head">
          <h4>变动分段调整（改起薪月或覆写月数后点击应用重算）</h4>
          <div class="section-tools">
            <el-switch
              v-if="person.isProbationConversion"
              v-model="probationLinked"
              active-text="见习转正联动锁定"
              inactive-text="独立编辑"
            />
            <el-button v-if="canSplitAllowance" size="small" type="warning" plain @click="openDualAllowanceSplit">
              岗位津贴拆分为两段
            </el-button>
            <el-button size="small" type="primary" @click="saveSegments">应用微调并重算</el-button>
          </div>
        </div>

        <el-table :data="editableSegments" size="small" border>
          <el-table-column prop="field" label="工资项" width="96" />
          <el-table-column label="月增减" width="96" align="right">
            <template #default="{ row }">
              <span :class="row.monthlyDelta >= 0 ? 'money-pos' : 'money-neg'">
                {{ row.monthlyDelta >= 0 ? '+' : '' }}{{ row.monthlyDelta.toFixed(2) }}
              </span>
            </template>
          </el-table-column>
          <el-table-column label="起薪月份" width="150">
            <template #default="{ row }">
              <el-date-picker
                :model-value="row.effectiveYm"
                type="month"
                value-format="YYYY-MM"
                size="small"
                style="width: 126px"
                @update:model-value="(v: string) => onSegmentEffectiveYmChange(row, v)"
              />
            </template>
          </el-table-column>
          <el-table-column label="人工覆写月数（留空自动算）" width="185">
            <template #default="{ row }">
              <el-input-number
                :model-value="row.overrideMonths"
                :min="0"
                :max="60"
                :step="1"
                size="small"
                controls-position="right"
                placeholder="自动"
                style="width: 120px"
                @update:model-value="(v: number | undefined) => onSegmentMonthsChange(row, v)"
              />
            </template>
          </el-table-column>
          <el-table-column label="当前计算月数 / 补发额" min-width="160">
            <template #default="{ row, $index }">
              <span v-if="person.segments[$index]">
                {{ person.segments[$index].monthsCount }} 月 /
                <strong>{{ person.segments[$index].backpayAmount.toFixed(2) }}</strong> 元
              </span>
            </template>
          </el-table-column>
        </el-table>
      </section>

      <!-- 逐月实发 vs 目标对照矩阵 -->
      <section class="section-block">
        <div class="section-head">
          <h4>逐月实发 vs 目标标准对照（共 {{ person.monthlyBreakdown.length }} 个追溯月）</h4>
        </div>
        <el-table :data="person.monthlyBreakdown" size="small" border max-height="420">
          <el-table-column prop="ym" label="月份" width="88" fixed />
          <el-table-column label="来源" width="106">
            <template #default="{ row }">
              <el-tag :type="sourceTagType(row.source)" size="small" effect="plain">
                {{ sourceLabel(row.source) }}
              </el-tag>
            </template>
          </el-table-column>
          <el-table-column label="岗位工资（实→目标）" min-width="155">
            <template #default="{ row }">
              {{ formatPair(row.actual['岗位工资'], row.target['岗位工资'], row.deltaByField['岗位工资']) }}
            </template>
          </el-table-column>
          <el-table-column label="薪级工资（实→目标）" min-width="155">
            <template #default="{ row }">
              {{ formatPair(row.actual['薪级工资'], row.target['薪级工资'], row.deltaByField['薪级工资']) }}
            </template>
          </el-table-column>
          <el-table-column label="岗位津贴（实→目标）" min-width="155">
            <template #default="{ row }">
              {{ formatPair(row.actual['岗位津贴'], row.target['岗位津贴'], row.deltaByField['岗位津贴']) }}
            </template>
          </el-table-column>
          <el-table-column label="生活补贴/教护差额" width="130" align="right">
            <template #default="{ row }">
              {{
                round2((row.deltaByField['生活补贴'] ?? 0) + (row.deltaByField['教护津贴'] ?? 0)).toFixed(2)
              }}
            </template>
          </el-table-column>
          <el-table-column label="当月实补" width="104" align="right" fixed="right">
            <template #default="{ row }">
              <strong :class="row.deltaTotal >= 0 ? 'money-pos' : 'money-neg'">
                {{ row.deltaTotal >= 0 ? '+' : '' }}{{ row.deltaTotal.toFixed(2) }}
              </strong>
            </template>
          </el-table-column>
        </el-table>
      </section>
    </div>

    <!-- 双重津贴拆段弹窗 -->
    <el-dialog v-model="splitDialogVisible" title="岗位津贴拆分为两段（晋级段 + 职称段）" width="460px" append-to-body>
      <div class="split-form">
        <p class="split-tip">
          岗位津贴总月增减：<strong>{{ splitTotalDelta.toFixed(2) }} 元</strong>（两段之和自动平衡）
        </p>
        <div class="split-row">
          <span>第 1 段（年度晋级）</span>
          <el-date-picker v-model="splitPromoYm" type="month" value-format="YYYY-MM" size="small" style="width: 130px" />
          <el-input-number
            :model-value="splitPromoDelta"
            :precision="2"
            :step="10"
            size="small"
            controls-position="right"
            style="width: 130px"
            @update:model-value="onSplitPromoDeltaChange"
          />
        </div>
        <div class="split-row">
          <span>第 2 段（职称变动）</span>
          <el-date-picker v-model="splitTitleYm" type="month" value-format="YYYY-MM" size="small" style="width: 130px" />
          <el-input-number
            v-model="splitTitleDelta"
            :precision="2"
            :step="10"
            size="small"
            controls-position="right"
            style="width: 130px"
          />
        </div>
      </div>
      <template #footer>
        <el-button @click="splitDialogVisible = false">取消</el-button>
        <el-button type="primary" @click="confirmDualAllowanceSplit">确认拆段并重算</el-button>
      </template>
    </el-dialog>
  </el-drawer>
</template>

<style scoped>
.drawer-content {
  display: grid;
  gap: 16px;
}

.person-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 18px;
  padding: 10px 12px;
  border-radius: 6px;
  background: var(--el-fill-color-light);
  font-size: 13px;
}

.warning-box {
  padding: 8px 12px;
  border-radius: 6px;
  background: #fffbeb;
  border: 1px solid #fcd34d;
  color: #92400e;
  font-size: 12px;
  display: grid;
  gap: 4px;
}

.section-block {
  display: grid;
  gap: 8px;
}

.section-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.section-head h4 {
  margin: 0;
  font-size: 14px;
}

.section-tools {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.money-pos {
  color: #15803d;
}

.money-neg {
  color: #b91c1c;
}

.split-form {
  display: grid;
  gap: 12px;
}

.split-tip {
  margin: 0;
  color: var(--el-text-color-regular);
  font-size: 13px;
}

.split-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
</style>
