<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { watchSyncDataRefresh } from '../syncDataRefresh'
import PageTipsButton from './PageTipsButton.vue'
import InsuranceAssessmentPanel from './InsuranceAssessmentPanel.vue'
import type {
  AnnualAdjustmentFilePick,
  ImportWatcherStatus,
  PersonalTaxImportGenerateResult,
  SocialBaseApplyResult,
  SocialBaseDataSourceMode,
  SocialBaseManualChange,
  SocialBasePreview
} from '@shared/types'

/**
 * 社保个税页。
 *
 * - 个税导入文件：选好计入本期收入的字段后生成（每次都要核对字段，所以直接摆在按钮下面）。
 * - 个税模板、参保模板页面上不再显示：用内置模板；导入目录里识别到模板时照旧优先用它。
 * - 社保、公积金：3 步向导——准备材料 → 预览确认 → 完成。
 *   数据源跟随「系统设置 → 工资设置」里的本单位模式，页面上不再单独选：
 *   以前页面自带单选、每次默认工资表，用本地数据的单位每次都得记得切换。
 */
const props = defineProps<{
  importWatcher?: ImportWatcherStatus | null
  loading?: boolean
}>()

defineEmits<{
  refresh: []
  openFolder: []
}>()

const detectedFiles = computed(() => props.importWatcher?.annualAdjustment)

// ---------------------------------------------------------------------------
// 个税导入文件
// ---------------------------------------------------------------------------
const taxResult = ref<PersonalTaxImportGenerateResult | null>(null)
const taxLoading = ref(false)

const incomeFieldOptions = [
  '岗位工资',
  '薪级工资',
  '岗位津贴',
  '生活补贴',
  '绩效工资',
  '工作性津贴',
  '教（工）龄补贴',
  '特岗性津补贴',
  '交通费',
  '公车补贴',
  '住房补贴',
  '基础绩效奖',
  '其他一',
  '其他二',
  '其他三'
]

const selectedIncomeFields = ref<string[]>(['岗位工资', '薪级工资', '岗位津贴', '生活补贴', '教（工）龄补贴'])

async function generateTaxImport(): Promise<void> {
  if (selectedIncomeFields.value.length === 0) {
    ElMessage.warning('请至少选一个计入本期收入的字段')
    return
  }
  taxLoading.value = true
  try {
    const next = await window.salaryApi.generatePersonalTaxImport({
      templateWorkbookPath: detectedFiles.value?.taxTemplateWorkbookPath,
      incomeFields: [...selectedIncomeFields.value]
    })
    taxResult.value = next
    ElMessage.success(`已生成个税导入文件：${next.rowCount} 人`)
    await openOutputFolder(next.filePath)
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '生成个税导入文件失败')
  } finally {
    taxLoading.value = false
  }
}

// ---------------------------------------------------------------------------
// 社保、公积金向导
// ---------------------------------------------------------------------------
const step = ref(0)
const dataSourceMode = ref<SocialBaseDataSourceMode>('salary-workbook')
const salaryWorkbookFile = ref<AnnualAdjustmentFilePick | null>(null)
const housingAccountFile = ref<AnnualAdjustmentFilePick | null>(null)
const skipHousing = ref(false)
const preview = ref<SocialBasePreview | null>(null)
const batchChoice = ref<Record<string, string>>({})
const reviewed = ref(false)
const applyResult = ref<SocialBaseApplyResult | null>(null)
const previewLoading = ref(false)
const applyLoading = ref(false)
let requestGeneration = 0

async function loadAnnualSettings(): Promise<void> {
  try {
    const settings = await window.salaryApi.getMonthlyPayrollSettings()
    dataSourceMode.value = settings.dataSourceMode
  } catch {
    // 读不到就维持默认口径（工资表）
  }
}

onMounted(loadAnnualSettings)

watchSyncDataRefresh(
  () => true,
  async () => {
    if (previewLoading.value || applyLoading.value || Boolean(preview.value)) {
      ElMessage.info('数据或设置已更新，完成或取消当前年度调整预览后可重新读取最新数据')
      return
    }
    await loadAnnualSettings()
  },
  () => undefined
)

// 导入目录里识别到的文件作为默认值；用户手动选过的优先。
const salaryWorkbookPath = computed(() => salaryWorkbookFile.value?.filePath ?? detectedFiles.value?.salaryWorkbookPath)
const salaryWorkbookName = computed(() => salaryWorkbookFile.value?.fileName ?? detectedFiles.value?.salaryWorkbookName)
const housingAccountPath = computed(() =>
  skipHousing.value ? undefined : housingAccountFile.value?.filePath ?? detectedFiles.value?.housingAccountWorkbookPath
)
const housingAccountName = computed(() => housingAccountFile.value?.fileName ?? detectedFiles.value?.housingAccountWorkbookName)
const socialBaseTemplatePath = computed(() => detectedFiles.value?.socialBaseTemplateWorkbookPath)

const materialProblems = computed(() => {
  const problems: string[] = []
  if (dataSourceMode.value === 'salary-workbook' && !salaryWorkbookPath.value) {
    problems.push('工资表模式需要本月工资表：请选择工资表，或到「系统设置 → 工资设置」改用本地工资数据')
  }
  return problems
})

const pickTargets = {
  salary: { file: salaryWorkbookFile, title: '选择本月工资表' },
  housing: { file: housingAccountFile, title: '选择 grxxlist.xls 文件' }
} as const

async function pick(kind: keyof typeof pickTargets): Promise<void> {
  const target = pickTargets[kind]
  const picked = await window.salaryApi.chooseAnnualAdjustmentFiles({ title: target.title, multi: false })
  if (picked?.length) target.file.value = picked[0]
}

function buildSocialBaseInput() {
  return {
    dataSourceMode: dataSourceMode.value,
    includeHousing: !skipHousing.value,
    salaryWorkbookPath: dataSourceMode.value === 'salary-workbook' ? salaryWorkbookPath.value : undefined,
    housingAccountWorkbookPath: housingAccountPath.value,
    socialBaseTemplatePath: socialBaseTemplatePath.value
  }
}

function manualKey(item: { idCard: string; fieldName: string }): string {
  return `${item.idCard}::${item.fieldName}`
}

// 未匹配项按人去重（后端按字段返回，一人可能多条）
const missingPeople = computed(() => {
  const map = new Map<string, { name: string; idCard: string }>()
  for (const item of preview.value?.missing ?? []) {
    if (!map.has(item.idCard)) map.set(item.idCard, { name: item.name, idCard: item.idCard })
  }
  return [...map.values()]
})

// 材料一变，之前的预览就作废，回到第 1 步。
watch([salaryWorkbookPath, housingAccountPath, socialBaseTemplatePath, dataSourceMode, skipHousing], () => {
  requestGeneration += 1
  if (step.value !== 0) {
    preview.value = null
    applyResult.value = null
    reviewed.value = false
    step.value = 0
  }
})

async function goPreview(): Promise<void> {
  if (materialProblems.value.length) {
    ElMessage.warning(materialProblems.value[0])
    return
  }
  previewLoading.value = true
  const generation = requestGeneration
  try {
    const next = await window.salaryApi.previewSocialInsuranceBase(buildSocialBaseInput())
    if (generation !== requestGeneration) return
    preview.value = next
    const choice: Record<string, string> = {}
    for (const item of next.manualChanges) choice[manualKey(item)] = item.defaultBatchCode
    batchChoice.value = choice
    applyResult.value = null
    reviewed.value = false
    step.value = 1
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '预览社保基数失败')
  } finally {
    previewLoading.value = false
  }
}

async function generateReview(): Promise<void> {
  if (!preview.value) return
  applyLoading.value = true
  const generation = requestGeneration
  try {
    const batchSelections = preview.value.manualChanges.map((item) => ({
      idCard: item.idCard,
      fieldName: item.fieldName,
      batchCode: batchChoice.value[manualKey(item)] ?? item.defaultBatchCode
    }))
    const next = await window.salaryApi.exportSocialInsuranceBase({
      previewId: preview.value.previewId,
      version: preview.value.version,
      batchSelections
    })
    if (generation !== requestGeneration) return
    applyResult.value = next
    preview.value.version = applyResult.value.version
    reviewed.value = false
    step.value = 2
    ElMessage.success('核对文件已生成，尚未写入工资数据库')
  } catch (error) {
    restart()
    ElMessage.error(error instanceof Error ? error.message : '生成社保、公积金文件失败')
  } finally {
    applyLoading.value = false
  }
}

async function confirmApply(): Promise<void> {
  if (!applyResult.value?.canApply || !reviewed.value || applyLoading.value) return
  applyLoading.value = true
  try {
    applyResult.value = await window.salaryApi.applySocialInsuranceBase({
      previewId: applyResult.value.previewId,
      version: applyResult.value.version
    })
    ElMessage.success(applyResult.value.message)
  } catch (error) {
    reviewed.value = false
    ElMessage.error(error instanceof Error ? error.message : '写入失败，请重新核对')
  } finally {
    applyLoading.value = false
  }
}

function restart(): void {
  requestGeneration += 1
  step.value = 0
  preview.value = null
  applyResult.value = null
  reviewed.value = false
}

const outputFiles = computed(() => {
  const result = applyResult.value
  if (!result) return []
  return [
    { label: '年度调整核对表', path: result.reviewPath },
    { label: '社保基数', path: result.socialBasePath },
    { label: '公积金导入', path: result.housingDeclarationPath },
    { label: '五险一金变动明细', path: result.changeDetailPath },
    { label: '未查到公积金账号的人', path: result.housingMissingLogPath }
  ].filter((item): item is { label: string; path: string } => Boolean(item.path))
})

async function openPath(path?: string): Promise<void> {
  if (!path) return
  await window.salaryApi.openLocalPath(path)
}

function parentDir(path?: string): string | undefined {
  if (!path) return undefined
  const next = path.replace(/[\\/][^\\/]*$/, '')
  return next && next !== path ? next : undefined
}

async function openOutputFolder(path?: string): Promise<void> {
  const folder = parentDir(path)
  if (!folder) return
  const error = await window.salaryApi.openLocalPath(folder)
  if (error) ElMessage.warning(`输出文件夹打开失败：${error}`)
}
</script>

<template>
  <section class="annual-page">
    <section class="annual-panel">
      <div class="panel-title-row">
        <h2>个税导入文件</h2>
        <el-button type="primary" :loading="taxLoading" @click="generateTaxImport">生成个税</el-button>
      </div>
      <div class="income-fields">
        <strong>选择参与计算个税基数的工资项目，点击「生成个税」，自动生成个税导入表格（已选 {{ selectedIncomeFields.length }} 项）</strong>
        <el-checkbox-group v-model="selectedIncomeFields">
          <el-checkbox v-for="field in incomeFieldOptions" :key="field" :label="field" :value="field" />
        </el-checkbox-group>
      </div>
      <div v-if="taxResult" class="output-list">
        <button @click="openPath(taxResult.filePath)">个税导入：{{ taxResult.filePath }}</button>
        <small>
          {{ taxResult.rowCount }} 人，本期收入合计 {{ Number(taxResult.incomeTotal.toFixed(2)) }}，五险一金合计
          {{ Number((taxResult.pensionTotal + taxResult.medicalTotal + taxResult.unemploymentTotal + taxResult.housingTotal + taxResult.annuityTotal).toFixed(2)) }}
        </small>
      </div>
    </section>

    <section class="annual-panel annual-wide">
      <div class="panel-title-row">
        <h2>社保、公积金年度基数</h2>
      </div>
      <el-steps :active="step" finish-status="success" simple class="wizard-steps">
        <el-step title="准备材料" />
        <el-step title="预览确认" />
        <el-step title="核对文件与确认写入" />
      </el-steps>

      <!-- 第 1 步：准备材料 -->
      <div v-if="step === 0" class="wizard-body">
        <div v-if="dataSourceMode === 'salary-workbook'" class="file-row">
          <strong>本月工资表</strong>
          <span :class="{ 'missing-file': !salaryWorkbookName }">{{ salaryWorkbookName || '未找到，请选择' }}</span>
          <el-button size="small" @click="pick('salary')">选择</el-button>
        </div>
        <div class="file-row">
          <strong>公积金个人信息</strong>
          <div class="file-with-tip">
            <span v-if="skipHousing">本次不生成公积金导入表</span>
            <span v-else :class="{ 'missing-file': !housingAccountName }">
              {{ housingAccountName || '选择 grxxlist.xls 文件' }}
            </span>
            <PageTipsButton tip-key="annual.housing-download" label="下载方法" />
          </div>
          <div class="row-actions">
            <el-button size="small" :disabled="skipHousing" @click="pick('housing')">选择</el-button>
            <el-checkbox v-model="skipHousing" size="small">不做公积金</el-checkbox>
          </div>
        </div>
        <small v-for="problem in materialProblems" :key="problem" class="warning-line">{{ problem }}</small>

        <el-collapse class="annual-collapse">
          <el-collapse-item title="计算口径" name="formula">
            <div class="tax-map">
              <span>五险基数：</span>
              <span>岗位工资 + 薪级工资 + 教（工）龄补贴 + 岗位津贴 + 生活补贴 + (岗位津贴 + 生活补贴) × 3 / 7，进一取整</span>
            </div>
            <div class="tax-map">
              <span>公积金：</span>
              <span>(五险基数各项 + 住房补贴 + 交通费 + (岗位工资 + 薪级工资) / 12) × 12%，四舍五入取整</span>
            </div>
            <div class="tax-map">
              <span>导出固定列：</span>
              <span>120 机关事业单位养老保险</span>
              <span>180 职业年金</span>
              <span>210 失业保险</span>
              <span>310 职工基本医疗保险</span>
              <span>330 大额医疗费用补助</span>
              <span>410 工伤保险</span>
              <span>510 生育保险</span>
            </div>
          </el-collapse-item>
        </el-collapse>

        <div class="wizard-footer">
          <el-button type="primary" :loading="previewLoading" @click="goPreview">下一步：预览</el-button>
        </div>
      </div>

      <!-- 第 2 步：预览确认 -->
      <div v-else-if="step === 1 && preview" class="wizard-body preview-body">
        <div class="preview-summary">
          参保 {{ preview.personCount }} 人 ｜ 五险一金变动 {{ preview.changedPeopleCount }} 人 ｜ 基数合计 {{ preview.baseTotal }}
          ｜ 公积金合计 {{ preview.housingAmountTotal }}
        </div>
        <div v-if="!preview.housingAccountAvailable" class="preview-section">
          <strong class="warning-line">本次不生成公积金导入表。</strong>
        </div>
        <div class="preview-section">
          <strong>拟调整 {{ preview.autoChanges.length }} 项</strong>
          <small>生成核对表后逐项核对，再单独确认写入。此时尚未修改工资。</small>
        </div>
        <div v-if="preview.manualChanges.length" class="preview-section">
          <strong>有多个批次、要选写到哪个批次（{{ preview.manualChanges.length }} 项，默认 001）</strong>
          <el-table :data="preview.manualChanges" size="small" max-height="260">
            <el-table-column prop="name" label="姓名" width="90" />
            <el-table-column prop="fieldName" label="字段" width="120" />
            <el-table-column prop="sourceValue" label="新值" width="90" />
            <el-table-column label="目标批次">
              <template #default="{ row }">
                <el-select v-model="batchChoice[manualKey(row)]" :disabled="applyLoading" size="small" style="width: 100%">
                  <el-option
                    v-for="opt in (row as SocialBaseManualChange).batchOptions"
                    :key="opt.batchCode"
                    :label="`${opt.batchCode}（现 ${opt.currentValue}）`"
                    :value="opt.batchCode"
                  />
                </el-select>
              </template>
            </el-table-column>
          </el-table>
        </div>
        <div v-if="missingPeople.length" class="preview-section">
          <strong class="warning-line">在职工资里没有、不会写回的人（{{ missingPeople.length }}）</strong>
          <div class="missing-list">
            <span v-for="person in missingPeople" :key="person.idCard">{{ person.name }}（{{ person.idCard }}）</span>
          </div>
        </div>
        <div class="preview-section">
          <strong>生成核对表及申报文件不会修改工资数据或原工资 Excel。</strong>
          <small>本次{{ skipHousing ? '不包含' : '包含' }}公积金调整；工资表兼容模式仅生成新文件。</small>
        </div>
        <small v-for="warning in preview.warnings" :key="warning" class="warning-line">{{ warning }}</small>
        <div class="wizard-footer">
          <el-button :disabled="applyLoading" @click="restart">上一步</el-button>
          <el-button type="primary" :loading="applyLoading" @click="generateReview">生成核对表及申报文件</el-button>
        </div>
      </div>

      <!-- 第 3 步：完成 -->
      <div v-else-if="step === 2 && applyResult" class="wizard-body">
        <strong>{{ applyResult.message }}</strong>
        <div v-if="preview" class="preview-summary">
          单位：{{ preview.unitName }} ｜ 调整编号：{{ applyResult.previewId }} ｜ 版本：{{ applyResult.version }}
          ｜ 执行工资期：{{ preview.executionPeriod ? `${preview.executionPeriod.year}年${preview.executionPeriod.month}月` : '未确定' }}
          ｜ 公积金：{{ skipHousing ? '不包含' : '包含' }} ｜ 本次不安排历史补扣
        </div>
        <el-table :data="applyResult.reviewRows" size="small" max-height="320">
          <el-table-column prop="name" label="姓名" />
          <el-table-column prop="idCard" label="证件号码" />
          <el-table-column prop="fieldName" label="工资字段" />
          <el-table-column prop="batchCode" label="目标批次" />
          <el-table-column prop="oldValue" label="原值" />
          <el-table-column prop="newValue" label="新值" />
          <el-table-column prop="difference" label="差额" />
          <el-table-column prop="reason" label="原因（含其他批次清零）" min-width="200" />
        </el-table>
        <small v-for="blocker in applyResult.blockers" :key="blocker" class="warning-line">{{ blocker }}</small>
        <strong v-if="applyResult.status === 'no-changes'">无需写入</strong>
        <el-checkbox v-if="applyResult.canApply" v-model="reviewed" :disabled="applyLoading">
          我已核对生成文件及上列单位、工资期、批次和清零明细，确认写入当前工资数据库
        </el-checkbox>
        <div class="preview-summary">
          五险一金变动 {{ applyResult.changedPeopleCount }} 人，基数合计 {{ applyResult.baseTotal }}
          <template v-if="applyResult.housingAmountTotal">，公积金月缴存额合计 {{ applyResult.housingAmountTotal }}</template>
          <template v-if="applyResult.integratedApplied">；在职工资已回写 {{ applyResult.integratedApplied }} 项</template>
        </div>
        <div class="output-list">
          <button v-for="file in outputFiles" :key="file.path" @click="openPath(file.path)">{{ file.label }}：{{ file.path }}</button>
        </div>
        <small v-for="warning in applyResult.warnings" :key="warning" class="warning-line">{{ warning }}</small>
        <div class="wizard-footer">
          <el-button v-if="applyResult.canApply" type="primary" :disabled="!reviewed" :loading="applyLoading" @click="confirmApply">确认写入当前工资数据库</el-button>
          <el-button @click="openOutputFolder(outputFiles[0]?.path)">打开输出目录</el-button>
          <el-button :disabled="applyLoading" @click="restart">重新开始</el-button>
        </div>
      </div>
    </section>
    <InsuranceAssessmentPanel />
  </section>
</template>

<style scoped>
.annual-page {
  padding: 20px;
  color: #1f2937;
}

.annual-panel {
  border: 1px solid #e2e8f0;
  border-radius: 8px;
  background: #fff;
  padding: 16px;
}

.annual-panel h2 {
  margin: 0;
  font-size: 16px;
}

.panel-title-row {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  align-items: center;
  margin-bottom: 12px;
}

.annual-wide {
  margin-top: 16px;
}

.file-row {
  display: grid;
  grid-template-columns: 120px minmax(0, 1fr) auto;
  gap: 12px;
  align-items: center;
  padding: 10px 0;
  border-bottom: 1px solid #edf2f7;
}

.file-row span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: #475569;
}

.file-row .missing-file {
  color: #b45309;
}

.file-with-tip {
  display: flex;
  align-items: center;
  gap: 2em;
  min-width: 0;
}
.row-actions {
  display: flex;
  gap: 10px;
  align-items: center;
}

.annual-collapse {
  margin-top: 12px;
}

.income-fields {
  display: grid;
  gap: 10px;
  margin-top: 12px;
}

.income-fields :deep(.el-checkbox-group) {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(140px, 1fr));
  gap: 6px 12px;
}

.tax-map {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 14px;
  margin-top: 8px;
  color: #64748b;
  font-size: 13px;
}

.output-list {
  display: grid;
  gap: 8px;
  margin-top: 12px;
}

.output-list button {
  border: 0;
  background: transparent;
  color: #2563eb;
  text-align: left;
  cursor: pointer;
  padding: 0;
}

.warning-line {
  color: #b45309;
}

.wizard-steps {
  margin-bottom: 12px;
}

.wizard-body {
  display: grid;
  gap: 10px;
}

.wizard-footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 6px;
}

.preview-body {
  gap: 14px;
}

.preview-summary {
  background: #f1f5f9;
  border-radius: 6px;
  padding: 10px 12px;
  color: #334155;
  font-size: 13px;
  line-height: 1.6;
}

.preview-section {
  display: grid;
  gap: 6px;
}

.preview-section small {
  color: #64748b;
}

.missing-list {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 12px;
  max-height: 160px;
  overflow: auto;
  padding: 8px 10px;
  border: 1px solid #fde68a;
  border-radius: 6px;
  background: #fffbeb;
  font-size: 12px;
  color: #92400e;
}
</style>
