<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { Document, Download, FolderOpened, Refresh } from '@element-plus/icons-vue'
import {
  ANNUAL_REPORT_COLUMNS,
  ANNUAL_REPORT_EDITABLE_COLUMNS,
  ANNUAL_REPORT_NUMERIC_COLUMNS,
  ANNUAL_REPORT_REQUIRED_HR_COLUMNS,
  getAnnualReportRowMissingFields,
  type AnnualReportColumnName,
  type AnnualReportRow
} from '@shared/payrollAnnualReport'
import type {
  PayrollAnnualReportBasePeriodOption,
  PayrollAnnualReportDetail,
  PayrollAnnualReportExportResult,
  PayrollAnnualReportYearSummary
} from '@shared/types'

const loading = ref(false)
const generating = ref(false)
const saving = ref(false)
const exporting = ref(false)
const initializing = ref(true)
const writeBusy = computed(() => generating.value || saving.value || exporting.value)
const actionBusy = computed(() => initializing.value || loading.value || writeBusy.value)

const savedYears = ref<PayrollAnnualReportYearSummary[]>([])
const basePeriodOptions = ref<PayrollAnnualReportBasePeriodOption[]>([])

const currentYear = new Date().getFullYear()
const yearOptions = Array.from({ length: 10 }, (_, idx) => currentYear - 6 + idx)

const selectedYear = ref(currentYear - 1)
const selectedPeriodKey = ref('') // `${source}|${period}`
const totalPerformance = ref(0)
const totalHeadTeacher = ref(0)
const totalOvertime = ref(0)
const defaultCompulsoryEdu = ref<'是' | '否'>('是')
const defaultRaiseTen = ref<'是' | '否'>('否')
const defaultRuralAllowance = ref(0)

const previousReportPath = ref('')
const previousReportName = ref('')
const briefPath = ref('')
const briefName = ref('')

const reportDetail = ref<PayrollAnnualReportDetail | null>(null)
const editableRows = ref<AnnualReportRow[]>([])
const hasUnsavedChanges = ref(false)
const warnings = ref<string[]>([])
const lastGenerateStats = ref<{ inherited: number; unmatched: number } | null>(null)
const lastExportResult = ref<PayrollAnnualReportExportResult | null>(null)

const searchText = ref('')
const onlyMissing = ref(false)

const editableColumnSet = new Set<AnnualReportColumnName>(ANNUAL_REPORT_EDITABLE_COLUMNS)
const requiredHrSet = new Set<AnnualReportColumnName>(ANNUAL_REPORT_REQUIRED_HR_COLUMNS)

const EDUCATION_OPTIONS = ['', '博士研究生', '硕士研究生', '大学本科', '大学专科', '中专', '高中', '初中']
const YES_NO_COLUMNS = new Set<AnnualReportColumnName>([
  '是否从事基础研究',
  '12月份是否在岗',
  '是否军转干部',
  '是否属于义务教育教师',
  '是否属于护士或教师（基本工资提高10%）',
  '是否属于地质、测绘行业野外工作人员'
])

function makePeriodKey(option: PayrollAnnualReportBasePeriodOption): string {
  return `${option.source}|${option.period}`
}

function parsePeriodKey(key: string): { source: 'history' | 'active'; period: string } | null {
  const [source, period] = key.split('|')
  if ((source === 'history' || source === 'active') && period) {
    return { source, period }
  }
  return null
}

function cloneRows(rows: AnnualReportRow[]): AnnualReportRow[] {
  return rows.map((row) => ({ ...row }))
}

function isMissingCell(row: AnnualReportRow, col: AnnualReportColumnName): boolean {
  if (!requiredHrSet.has(col)) return false
  const val = row[col]
  return val === '' || val === null || val === undefined
}

const rowsWithMissingCount = computed(() =>
  editableRows.value.filter((row) => getAnnualReportRowMissingFields(row).length > 0).length
)

const sumPerformance = computed(() =>
  Math.round(editableRows.value.reduce((acc, row) => acc + Number(row['奖励性绩效工资'] || 0), 0) * 100) / 100
)

const sumOvertime = computed(() =>
  Math.round(editableRows.value.reduce((acc, row) => acc + Number(row['教师课后延时补贴（元/年）'] || 0), 0) * 100) / 100
)

const displayedRows = computed(() => {
  const q = searchText.value.trim().toLowerCase()
  return editableRows.value
    .map((row, idx) => ({ row, originalIndex: idx }))
    .filter(({ row }) => {
      if (onlyMissing.value && getAnnualReportRowMissingFields(row).length === 0) return false
      if (!q) return true
      const name = String(row['姓名'] ?? '').toLowerCase()
      const idCard = String(row['身份证号'] ?? '').toLowerCase()
      return name.includes(q) || idCard.includes(q)
    })
})

function pickDefaultPeriodForYear(year: number): void {
  const options = basePeriodOptions.value
  if (!options.length) {
    selectedPeriodKey.value = ''
    return
  }
  const decMatch = options.find((opt) => opt.year === year && opt.month === 12)
  if (decMatch) {
    selectedPeriodKey.value = makePeriodKey(decMatch)
    return
  }
  const sameYear = options.find((opt) => opt.year === year)
  if (sameYear) {
    selectedPeriodKey.value = makePeriodKey(sameYear)
    return
  }
  selectedPeriodKey.value = makePeriodKey(options[0])
}

async function refreshMetadata(): Promise<void> {
  const [years, periods] = await Promise.all([
    window.salaryApi.listPayrollAnnualReportYears(),
    window.salaryApi.listPayrollAnnualReportBasePeriods()
  ])
  savedYears.value = years
  basePeriodOptions.value = periods
}

let reportRequestId = 0
let loadedYear: number | undefined
let currentYearLoad: { year: number; promise: Promise<void> } | undefined
let confirmingSwitch = false

async function loadYearReport(year: number, initial = false): Promise<void> {
  if ((!initial && initializing.value) || writeBusy.value || confirmingSwitch) return
  if (currentYearLoad?.year === year) return currentYearLoad.promise
  // The page owns its edited rows. Clicking the same loaded year is not a refresh,
  // and must not discard unsaved changes or issue another identical IPC.
  if (loadedYear === year) {
    ++reportRequestId
    currentYearLoad = undefined
    loading.value = false
    return
  }
  if (hasUnsavedChanges.value) {
    confirmingSwitch = true
    try {
      await ElMessageBox.confirm('当前年度有未保存的微调，切换年度将丢弃这些修改，是否继续？',
        '切换年度', { type: 'warning', confirmButtonText: '切换', cancelButtonText: '取消' })
    } catch {
      return
    } finally {
      confirmingSwitch = false
    }
    if (writeBusy.value) return
  }
  const requestId = ++reportRequestId
  loading.value = true
  const promise = (async () => {
    try {
      const detail = await window.salaryApi.getPayrollAnnualReport(year)
      if (requestId !== reportRequestId) return
      if (detail && detail.year !== year) throw new Error('工资年报年度与查询条件不一致')
      selectedYear.value = year
      reportDetail.value = detail
      if (detail) {
        editableRows.value = cloneRows(detail.rows)
        totalPerformance.value = detail.totalPerformance
        totalHeadTeacher.value = detail.totalHeadTeacher
        totalOvertime.value = detail.totalOvertime
        defaultCompulsoryEdu.value = detail.defaultCompulsoryEdu
        defaultRaiseTen.value = detail.defaultRaiseTen
        defaultRuralAllowance.value = detail.defaultRuralAllowance
        const matchedOpt = basePeriodOptions.value.find(
          (opt) => opt.period === detail.basePeriod && opt.source === detail.baseSource
        )
        if (matchedOpt) selectedPeriodKey.value = makePeriodKey(matchedOpt)
        else pickDefaultPeriodForYear(year)
      } else {
        editableRows.value = []
        pickDefaultPeriodForYear(year)
      }
      loadedYear = year
      hasUnsavedChanges.value = false
      lastGenerateStats.value = null
      lastExportResult.value = null
      warnings.value = []
    } catch (error) {
      if (requestId === reportRequestId) ElMessage.error(error instanceof Error ? error.message : '加载工资年报失败')
    } finally {
      if (requestId === reportRequestId) {
        currentYearLoad = undefined
        loading.value = false
      }
    }
  })()
  currentYearLoad = { year, promise }
  return promise
}

async function initialize(): Promise<void> {
  loading.value = true
  try {
    await refreshMetadata()
    if (savedYears.value.length > 0) {
      await loadYearReport(savedYears.value[0].year, true)
    } else {
      const preferredYear = basePeriodOptions.value[0]?.year ?? currentYear - 1
      await loadYearReport(preferredYear, true)
    }
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '初始化工资年报失败')
  } finally {
    initializing.value = false
    loading.value = false
  }
}

async function pickPreviousReportFile(): Promise<void> {
  const picked = await window.salaryApi.chooseAnnualAdjustmentFiles({
    title: '选择上一年工资年报（可选，支持 75 列官方事业单位表或 42 列简表）',
    multi: false
  })
  if (!picked?.length) return
  previousReportPath.value = picked[0].filePath
  previousReportName.value = picked[0].fileName
}

function clearPreviousReportFile(): void {
  previousReportPath.value = ''
  previousReportName.value = ''
}

async function pickBriefFile(): Promise<void> {
  const picked = await window.salaryApi.chooseAnnualAdjustmentFiles({
    title: '选择《工资相关数据简表》（可选，辅助补全学历、工龄与任职时间）',
    multi: false
  })
  if (!picked?.length) return
  briefPath.value = picked[0].filePath
  briefName.value = picked[0].fileName
}

function clearBriefFile(): void {
  briefPath.value = ''
  briefName.value = ''
}

async function handleGenerate(): Promise<void> {
  if (actionBusy.value || confirmingSwitch) return
  const year = selectedYear.value
  const parsedPeriod = parsePeriodKey(selectedPeriodKey.value)
  if (!parsedPeriod) {
    ElMessage.warning('请先选择基准月份（历史工资表或当前在职工资表）')
    return
  }
  generating.value = true
  warnings.value = []
  lastExportResult.value = null
  try {
    const res = await window.salaryApi.generatePayrollAnnualReport({
      year,
      basePeriod: parsedPeriod.period,
      baseSource: parsedPeriod.source,
      totalPerformance: Number(totalPerformance.value) || 0,
      totalHeadTeacher: Number(totalHeadTeacher.value) || 0,
      totalOvertime: Number(totalOvertime.value) || 0,
      defaultCompulsoryEdu: defaultCompulsoryEdu.value,
      defaultRaiseTen: defaultRaiseTen.value,
      defaultRuralAllowance: Number(defaultRuralAllowance.value) || 0,
      ...(previousReportPath.value ? { previousReportPath: previousReportPath.value } : {}),
      ...(briefPath.value ? { briefPath: briefPath.value } : {})
    })
    if (res.report.year !== year) throw new Error('生成的工资年报年度不一致')
    loadedYear = year
    reportDetail.value = res.report
    editableRows.value = cloneRows(res.report.rows)
    hasUnsavedChanges.value = false
    warnings.value = res.warnings
    lastGenerateStats.value = {
      inherited: res.inheritedCount,
      unmatched: res.newOrUnmatchedCount
    }
    await refreshMetadata()
    ElMessage.success(
      `${selectedYear.value} 年工资年报已生成（共 ${res.report.rows.length} 人${res.rowsWithMissingFields > 0 ? `，${res.rowsWithMissingFields} 人有待补项` : ''}）`
    )
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '生成工资年报失败')
  } finally {
    generating.value = false
  }
}

function onCellInput(originalIndex: number, col: AnnualReportColumnName, rawValue: string): void {
  if (actionBusy.value || confirmingSwitch || reportDetail.value?.year !== selectedYear.value) return
  const row = editableRows.value[originalIndex]
  if (!row) return
  if (ANNUAL_REPORT_NUMERIC_COLUMNS.has(col)) {
    const trimmed = rawValue.trim()
    if (trimmed === '') {
      row[col] = ''
    } else {
      const num = Number(trimmed)
      row[col] = Number.isFinite(num) ? num : trimmed
    }
  } else {
    row[col] = rawValue
  }
  hasUnsavedChanges.value = true
}

async function handleSaveRows(): Promise<void> {
  if (actionBusy.value || confirmingSwitch) return
  await saveRows()
}

async function saveRows(): Promise<void> {
  const year = selectedYear.value
  if (reportDetail.value?.year !== year || !editableRows.value.length || saving.value) return
  saving.value = true
  try {
    const plainRows = editableRows.value.map((row) => ({ ...row }))
    const saved = await window.salaryApi.savePayrollAnnualReportRows({
      year,
      rows: plainRows,
      expectedUpdatedAt: reportDetail.value?.updatedAt
    })
    if (saved.year !== year) throw new Error('保存的工资年报年度不一致')
    loadedYear = year
    reportDetail.value = saved
    editableRows.value = cloneRows(saved.rows)
    hasUnsavedChanges.value = false
    await refreshMetadata()
    ElMessage.success(`${selectedYear.value} 年工资年报微调已保存`)
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '保存工资年报失败')
  } finally {
    saving.value = false
  }
}

async function handleExport(format: 'standard42' | 'official75'): Promise<void> {
  if (actionBusy.value || confirmingSwitch) return
  const year = selectedYear.value
  if (reportDetail.value?.year !== year || !editableRows.value.length) {
    ElMessage.warning('请先生成当前年度的工资年报')
    return
  }
  // Lock the selected year before the optional save and file picker, not just
  // during the export IPC. The user must never export another year's records.
  exporting.value = true
  try {
    if (hasUnsavedChanges.value) {
      await saveRows()
      if (hasUnsavedChanges.value) return
    }
    let templatePath = ''
    if (format === 'official75') {
      if (previousReportPath.value && /\.xlsx$/i.test(previousReportPath.value)) {
        templatePath = previousReportPath.value
      } else {
        const picked = await window.salaryApi.chooseAnnualAdjustmentFiles({
          title: '选择官方 75 列 8-sheet 事业单位工资年报 .xlsx 模板（或上年官方表）',
          multi: false
        })
        if (!picked?.length) return
        if (!/\.xlsx$/i.test(picked[0].filePath)) {
          ElMessage.warning('官方 75 列模板需为 .xlsx 格式')
          return
        }
        templatePath = picked[0].filePath
      }
    }
    const res = await window.salaryApi.exportPayrollAnnualReport({
      year,
      format,
      ...(templatePath ? { templatePath } : {})
    })
    lastExportResult.value = res
    if (res.warnings.length) warnings.value = [...warnings.value, ...res.warnings]
    ElMessage.success(`导出成功：${res.fileName}`)
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '导出工资年报失败')
  } finally {
    exporting.value = false
  }
}

async function openExportedFile(): Promise<void> {
  if (!lastExportResult.value?.filePath) return
  const err = await window.salaryApi.openLocalPath(lastExportResult.value.filePath)
  if (err) ElMessage.error(`无法打开文件：${err}`)
}

function columnWidth(col: AnnualReportColumnName): number {
  if (col === '序号') return 56
  if (col === '姓名') return 84
  if (col === '身份证号') return 172
  if (col === '性别' || col === '民族' || col === '是否在编' || col === '人员类别') return 74
  if (col === '出生年月' || col === '参加工作时间' || col === '执行基本工资对应岗位聘用起始时间') return 104
  if (col === '学历' || col === '执行基本工资对应岗位') return 126
  if (col === '备注' || col === '说明') return 150
  if (col.length >= 12) return 138
  return 104
}

onMounted(() => {
  void initialize()
})
</script>

<template>
  <section class="annual-report-page" v-loading="loading">
    <header class="ar-header">
      <div>
        <h1>工资年报</h1>
        <p class="ar-subtitle">
          从基准月在职工资 + 2025/2026 岗位薪级反查表 + 本地乡镇补贴表生成 42 列标准年报；上一年年报与调资简表均为可选参考，无参考也可生成，缺项高亮后支持直接编辑保存并导出 42 列标准表或回填 75 列官方模板。
        </p>
      </div>
      <div class="ar-saved-years" v-if="savedYears.length">
        <span class="ar-saved-label">已存年度：</span>
        <button
          v-for="item in savedYears"
          :key="item.year"
          type="button"
          class="ar-year-chip"
          :class="{ active: item.year === selectedYear }"
          :disabled="initializing || writeBusy"
          @click="loadYearReport(item.year)"
        >
          {{ item.year }}年 ({{ item.rowCount }}人)
        </button>
      </div>
    </header>

    <section class="ar-panel">
      <div class="ar-param-grid">
        <label class="ar-field">
          <span>年报年度</span>
          <el-select :model-value="selectedYear" :disabled="initializing || writeBusy" @change="(val: number) => loadYearReport(val)">
            <el-option v-for="y in yearOptions" :key="y" :label="`${y}年`" :value="y" />
          </el-select>
        </label>

        <label class="ar-field ar-field-wide">
          <span>基准月份（读取该月在职人员及标准工资）</span>
          <el-select v-model="selectedPeriodKey" placeholder="请选择基准月份" filterable>
            <el-option
              v-for="opt in basePeriodOptions"
              :key="makePeriodKey(opt)"
              :label="opt.label"
              :value="makePeriodKey(opt)"
            />
          </el-select>
        </label>

        <label class="ar-field">
          <span>奖励性绩效总额（元）</span>
          <el-input-number v-model="totalPerformance" :min="0" :precision="2" :controls="false" />
        </label>

        <label class="ar-field">
          <span>班主任津贴总额（元）</span>
          <el-input-number v-model="totalHeadTeacher" :min="0" :precision="2" :controls="false" />
        </label>

        <label class="ar-field">
          <span>课后延时补贴总额（元/年）</span>
          <el-input-number v-model="totalOvertime" :min="0" :precision="2" :controls="false" />
        </label>

        <label class="ar-field">
          <span>默认义务教育教师</span>
          <el-select v-model="defaultCompulsoryEdu">
            <el-option label="是" value="是" />
            <el-option label="否" value="否" />
          </el-select>
        </label>

        <label class="ar-field">
          <span>默认基本工资提高10%</span>
          <el-select v-model="defaultRaiseTen">
            <el-option label="否" value="否" />
            <el-option label="是" value="是" />
          </el-select>
        </label>

        <label class="ar-field">
          <span>农村学校教师补贴（元/月）</span>
          <el-input-number v-model="defaultRuralAllowance" :min="0" :precision="2" :controls="false" />
        </label>
      </div>

      <div class="ar-optional-files">
        <div class="ar-file-row">
          <span class="ar-file-label">上一年工资年报（可选参考）：</span>
          <el-button size="small" @click="pickPreviousReportFile">
            <el-icon><Document /></el-icon>
            <span>{{ previousReportName ? '重新选择' : '选择上年年报（75列/42列）' }}</span>
          </el-button>
          <span v-if="previousReportName" class="ar-file-name" :title="previousReportPath">
            {{ previousReportName }}
          </span>
          <span v-else class="ar-file-hint">不选也可生成，缺项将在表中标黄供手动补充</span>
          <el-button v-if="previousReportName" link type="danger" size="small" @click="clearPreviousReportFile">
            清除
          </el-button>
        </div>

        <div class="ar-file-row">
          <span class="ar-file-label">工资相关数据简表（可选补全）：</span>
          <el-button size="small" @click="pickBriefFile">
            <el-icon><Document /></el-icon>
            <span>{{ briefName ? '重新选择' : '选择最新工资简表' }}</span>
          </el-button>
          <span v-if="briefName" class="ar-file-name" :title="briefPath">
            {{ briefName }}
          </span>
          <span v-else class="ar-file-hint">可选：用于辅助补全学历、工龄、任职时间与岗位级别</span>
          <el-button v-if="briefName" link type="danger" size="small" @click="clearBriefFile">
            清除
          </el-button>
        </div>
      </div>

      <div class="ar-actions">
        <el-button type="primary" :loading="generating" :disabled="actionBusy" @click="handleGenerate">
          <el-icon><Refresh /></el-icon>
          <span>{{ reportDetail ? '重新生成工资年报' : '生成工资年报' }}</span>
        </el-button>

        <el-button
          type="success"
          plain
          :loading="saving"
          :disabled="actionBusy || !editableRows.length || !hasUnsavedChanges"
          @click="handleSaveRows"
        >
          保存手动补充 / 微调{{ hasUnsavedChanges ? ' *' : '' }}
        </el-button>

        <el-button
          :loading="exporting"
          :disabled="actionBusy || !editableRows.length"
          @click="handleExport('standard42')"
        >
          <el-icon><Download /></el-icon>
          <span>导出 42 列标准表 (.xlsx)</span>
        </el-button>

        <el-button
          :loading="exporting"
          :disabled="actionBusy || !editableRows.length"
          @click="handleExport('official75')"
        >
          <el-icon><Download /></el-icon>
          <span>回填官方 75 列年报 (.xlsx)</span>
        </el-button>
      </div>
    </section>

    <section v-if="warnings.length || lastExportResult" class="ar-notices">
      <el-alert
        v-for="(msg, idx) in warnings"
        :key="idx"
        type="warning"
        :title="msg"
        show-icon
        :closable="false"
      />
      <div v-if="lastExportResult" class="ar-export-banner">
        <span>已导出（{{ lastExportResult.format === 'official75' ? '官方 75 列' : '42 列标准表' }}，{{ lastExportResult.rowCount }} 人）：{{ lastExportResult.filePath }}</span>
        <el-button size="small" type="primary" plain @click="openExportedFile">
          <el-icon><FolderOpened /></el-icon>
          <span>打开文件</span>
        </el-button>
      </div>
    </section>

    <section v-if="editableRows.length" class="ar-table-card">
      <div class="ar-table-toolbar">
        <div class="ar-stats">
          <span><strong>{{ editableRows.length }}</strong> 人</span>
          <span v-if="lastGenerateStats">沿用上年 <strong>{{ lastGenerateStats.inherited }}</strong> 人 / 新增或未匹配 <strong>{{ lastGenerateStats.unmatched }}</strong> 人</span>
          <span :class="{ 'ar-stat-warn': rowsWithMissingCount > 0 }">
            待补充项人员：<strong>{{ rowsWithMissingCount }}</strong> 人
          </span>
          <span>奖励性绩效合计：<strong>{{ sumPerformance.toLocaleString('zh-CN') }}</strong> 元</span>
          <span>课后延时合计：<strong>{{ sumOvertime.toLocaleString('zh-CN') }}</strong> 元</span>
          <span v-if="reportDetail?.referenceFileName" class="ar-muted">参考：{{ reportDetail.referenceFileName }}</span>
        </div>
        <div class="ar-filters">
          <el-checkbox v-model="onlyMissing">仅看有空缺项人员</el-checkbox>
          <el-input
            v-model="searchText"
            size="small"
            placeholder="搜索姓名或身份证号"
            clearable
            style="width: 200px"
          />
        </div>
      </div>

      <div class="ar-table-scroll">
        <table class="ar-table">
          <thead>
            <tr>
              <th
                v-for="(col, colIdx) in ANNUAL_REPORT_COLUMNS"
                :key="col"
                :style="{ minWidth: `${columnWidth(col)}px`, width: `${columnWidth(col)}px` }"
                :class="{
                  'sticky-col-1': colIdx === 0,
                  'sticky-col-2': colIdx === 1,
                  'th-editable': editableColumnSet.has(col)
                }"
              >
                {{ col }}
              </th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="entry in displayedRows" :key="`${entry.originalIndex}-${entry.row['身份证号']}`">
              <td
                v-for="(col, colIdx) in ANNUAL_REPORT_COLUMNS"
                :key="col"
                :class="{
                  'sticky-col-1': colIdx === 0,
                  'sticky-col-2': colIdx === 1,
                  'cell-missing': isMissingCell(entry.row, col),
                  'cell-num': ANNUAL_REPORT_NUMERIC_COLUMNS.has(col)
                }"
              >
                <template v-if="editableColumnSet.has(col)">
                  <select
                    v-if="col === '学历'"
                    class="ar-cell-input"
                    :disabled="actionBusy"
                    :value="String(entry.row[col] ?? '')"
                    @change="onCellInput(entry.originalIndex, col, ($event.target as HTMLSelectElement).value)"
                  >
                    <option v-for="opt in EDUCATION_OPTIONS" :key="opt" :value="opt">{{ opt || '（空）' }}</option>
                  </select>
                  <select
                    v-else-if="YES_NO_COLUMNS.has(col)"
                    class="ar-cell-input"
                    :disabled="actionBusy"
                    :value="String(entry.row[col] ?? '')"
                    @change="onCellInput(entry.originalIndex, col, ($event.target as HTMLSelectElement).value)"
                  >
                    <option value="">（空）</option>
                    <option value="是">是</option>
                    <option value="否">否</option>
                  </select>
                  <input
                    v-else
                    class="ar-cell-input"
                    :class="{ 'ar-cell-input-num': ANNUAL_REPORT_NUMERIC_COLUMNS.has(col) }"
                    :disabled="actionBusy"
                    :value="entry.row[col] ?? ''"
                    @input="onCellInput(entry.originalIndex, col, ($event.target as HTMLInputElement).value)"
                  />
                </template>
                <span v-else class="ar-cell-readonly">{{ entry.row[col] }}</span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <section v-else class="ar-empty-state">
      <strong>{{ selectedYear }} 年度尚未生成工资年报</strong>
      <p>请选择基准月份并填写当年绩效/班主任/延时补贴总额，点击「生成工资年报」即可；若没有上年年报也可直接生成并手动补充空缺字段。</p>
    </section>
  </section>
</template>

<style scoped>
.annual-report-page {
  display: flex;
  flex-direction: column;
  gap: 12px;
  height: 100%;
  padding: 16px 20px;
  overflow: auto;
  background: var(--bg, #f5f7fa);
}

.ar-header {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.ar-header h1 {
  margin: 0 0 4px;
  font-size: 18px;
  font-weight: 600;
  color: #111827;
}

.ar-subtitle {
  margin: 0;
  font-size: 12.5px;
  color: #4b5563;
  line-height: 1.5;
}

.ar-saved-years {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.ar-saved-label {
  font-size: 12px;
  color: #6b7280;
}

.ar-year-chip {
  padding: 4px 10px;
  border: 1px solid #d1d5db;
  border-radius: 14px;
  background: #ffffff;
  color: #374151;
  font-size: 12px;
  cursor: pointer;
}

.ar-year-chip.active {
  border-color: #2563eb;
  background: #eff6ff;
  color: #1d4ed8;
  font-weight: 600;
}

.ar-panel {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 14px 16px;
  background: #ffffff;
  border: 1px solid #e5e7eb;
  border-radius: 8px;
}

.ar-param-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(175px, 1fr));
  gap: 10px 12px;
}

.ar-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12px;
  color: #374151;
}

.ar-field-wide {
  grid-column: span 2;
}

.ar-field :deep(.el-select),
.ar-field :deep(.el-input-number) {
  width: 100%;
}

.ar-optional-files {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-top: 8px;
  border-top: 1px dashed #e5e7eb;
}

.ar-file-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  font-size: 12.5px;
}

.ar-file-label {
  color: #374151;
  font-weight: 500;
}

.ar-file-name {
  max-width: 340px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: #1d4ed8;
  font-weight: 500;
}

.ar-file-hint {
  color: #6b7280;
  font-size: 12px;
}

.ar-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding-top: 6px;
}

.ar-notices {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.ar-export-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 8px 12px;
  border: 1px solid #bbf7d0;
  border-radius: 6px;
  background: #f0fdf4;
  color: #166534;
  font-size: 12.5px;
}

.ar-table-card {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 360px;
  background: #ffffff;
  border: 1px solid #e5e7eb;
  border-radius: 8px;
  overflow: hidden;
}

.ar-table-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 14px;
  border-bottom: 1px solid #e5e7eb;
  background: #f9fafb;
}

.ar-stats {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 14px;
  font-size: 12.5px;
  color: #374151;
}

.ar-stat-warn {
  color: #b45309;
}

.ar-muted {
  color: #6b7280;
}

.ar-filters {
  display: flex;
  align-items: center;
  gap: 12px;
}

.ar-table-scroll {
  flex: 1;
  overflow: auto;
}

.ar-table {
  border-collapse: separate;
  border-spacing: 0;
  font-size: 12px;
  width: max-content;
}

.ar-table th {
  position: sticky;
  top: 0;
  z-index: 2;
  padding: 7px 6px;
  background: #eef2f7;
  color: #1f2937;
  font-weight: 600;
  text-align: center;
  border-right: 1px solid #d1d5db;
  border-bottom: 1px solid #9ca3af;
  white-space: nowrap;
}

.ar-table th.th-editable {
  background: #e8f1fd;
}

.ar-table td {
  padding: 2px 4px;
  border-right: 1px solid #e5e7eb;
  border-bottom: 1px solid #e5e7eb;
  background: #ffffff;
  white-space: nowrap;
}

.ar-table .sticky-col-1 {
  position: sticky;
  left: 0;
  z-index: 3;
}

.ar-table .sticky-col-2 {
  position: sticky;
  left: 56px;
  z-index: 3;
  box-shadow: 2px 0 4px rgba(0, 0, 0, 0.05);
}

.ar-table thead .sticky-col-1,
.ar-table thead .sticky-col-2 {
  z-index: 5;
}

.ar-table td.cell-missing {
  background: #fef9c3;
}

.ar-table td.cell-num {
  text-align: right;
}

.ar-cell-readonly {
  display: inline-block;
  padding: 3px 4px;
  color: #1f2937;
}

.ar-cell-input {
  width: 100%;
  box-sizing: border-box;
  padding: 3px 5px;
  border: 1px solid transparent;
  border-radius: 3px;
  background: transparent;
  font: inherit;
  color: #111827;
}

.ar-cell-input:focus {
  outline: none;
  border-color: #2563eb;
  background: #ffffff;
}

.ar-cell-input-num {
  text-align: right;
}

.ar-empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 48px 20px;
  background: #ffffff;
  border: 1px dashed #d1d5db;
  border-radius: 8px;
  color: #4b5563;
  text-align: center;
}

.ar-empty-state strong {
  font-size: 15px;
  color: #111827;
}

.ar-empty-state p {
  margin: 0;
  font-size: 12.5px;
  max-width: 560px;
}
</style>
