<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { Refresh, Search, View } from '@element-plus/icons-vue'
import { watchSyncDataRefresh } from '../syncDataRefresh'
import type {
  HistorySalaryFieldColumn,
  HistorySalaryPeriod,
  HistorySalaryPeriodSummary,
  HistorySalaryRecord
} from '@shared/historySalary'
import {
  historySalaryFieldDisplayValue,
  visibleHistorySalaryFieldColumns
} from '@shared/historySalary'
import type { ArchiveEventKind, ArchiveSalaryPersonLookupResult } from '@shared/archiveTypes'

const props = withDefaults(defineProps<{ canViewArchive?: boolean }>(), { canViewArchive: false })

const archiveDrawerVisible = ref(false)
const archiveLookupLoading = ref(false)
const archiveLookupTarget = ref<HistorySalaryRecord | null>(null)
const archiveLookupResult = ref<ArchiveSalaryPersonLookupResult | null>(null)
const archiveEventKindLabels: Record<ArchiveEventKind, string> = {
  qualification: '资格取得',
  appointment: '岗位聘任',
  salary_approval: '工资审批',
  adjustment: '调资补发',
  other: '其他依据'
}

async function openArchiveLookup(record: HistorySalaryRecord): Promise<void> {
  archiveLookupTarget.value = record
  archiveLookupResult.value = null
  archiveDrawerVisible.value = true
  archiveLookupLoading.value = true
  try {
    archiveLookupResult.value = await window.salaryApi.payrollArchive.lookupBySalaryPerson({
      idCard: record.idCard,
      name: record.name,
      period: record.year * 100 + record.month
    })
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : String(error))
  } finally {
    archiveLookupLoading.value = false
  }
}

const defaultVisibleFields = ['岗位工资', '薪级工资', '岗位津贴', '生活补贴', '绩效工资', '应发工资']

const recordsLoading = ref(false)
const periodsLoading = ref(false)
const loading = computed(() => recordsLoading.value || periodsLoading.value)
const syncing = ref(false)
const importingFiles = ref(false)
const resyncing = ref(false)
const clearing = ref(false)
const periods = ref<HistorySalaryPeriodSummary[]>([])
const selectedPeriodKey = ref(currentPeriodKey())
const selectedCategory = ref('')
const keyword = ref('')
const records = ref<HistorySalaryRecord[]>([])
const total = ref(0)
const page = ref(1)
const pageSize = ref(100)
const fieldColumns = ref<HistorySalaryFieldColumn[]>([])
const visibleFields = ref<string[]>([...defaultVisibleFields])
const selectedRecord = ref<HistorySalaryRecord | null>(null)
const rawLoading = ref(false)
const detailVisible = ref(false)

const selectedPeriod = computed<HistorySalaryPeriod | undefined>(() => parsePeriodKey(selectedPeriodKey.value))
const latestPeriod = computed(() => periods.value[0])
const selectedPeriodSummary = computed(() =>
  periods.value.find((item) => periodKey(item) === selectedPeriodKey.value)
)
const categoryOptions = computed(() =>
  Array.from(new Set(periods.value.flatMap((item) => item.salaryCategories))).filter(Boolean)
)
const fieldOptions = computed(() => {
  const names = new Set(defaultVisibleFields)
  for (const column of fieldColumns.value) if (column.name) names.add(column.name)
  for (const record of records.value) {
    for (const name of Object.keys(record.values)) if (name) names.add(name)
  }
  return Array.from(names)
})
const originalFieldColumns = computed(() =>
  selectedCategory.value
    ? visibleHistorySalaryFieldColumns(fieldColumns.value)
    : []
)
const usingOriginalCategoryLayout = computed(() =>
  Boolean(selectedCategory.value && originalFieldColumns.value.length)
)
const noCurrentPeriodData = computed(() =>
  Boolean(selectedPeriod.value && total.value === 0 && periods.value.length)
)
const rawDetails = computed(() => {
  const record = selectedRecord.value
  if (!record) return []
  const columnsByCode = new Map(record.fieldColumns.map((column) => [column.code, column]))
  return Object.entries(record.rawValues).map(([code, rawValue], sourceOrder) => {
    const column = columnsByCode.get(code)
    return {
      code,
      name: column?.name || code,
      order: column?.order ?? 100000 + sourceOrder,
      value: formatValue(rawValue)
    }
  }).sort((left, right) => left.order - right.order || left.name.localeCompare(right.name, 'zh-CN'))
})

function currentPeriodKey(): string {
  const now = new Date()
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
}

function parsePeriodKey(key: string): HistorySalaryPeriod | undefined {
  const match = String(key || '').match(/^(\d{4})-(\d{2})$/)
  if (!match) return undefined
  const year = Number(match[1])
  const month = Number(match[2])
  return year && month >= 1 && month <= 12 ? { year, month } : undefined
}

function periodKey(period: HistorySalaryPeriod): string {
  return `${period.year}-${String(period.month).padStart(2, '0')}`
}

function periodLabel(period: HistorySalaryPeriod): string {
  return `${period.year}年${period.month}月`
}

function formatValue(value: unknown): string {
  if (value === undefined || value === null) return ''
  if (typeof value === 'object') {
    try {
      return JSON.stringify(value)
    } catch {
      return String(value)
    }
  }
  return String(value)
}

function value(record: HistorySalaryRecord, name: string): string {
  const aliases: Record<string, string[]> = {
    绩效工资: ['绩效工资', '基础绩效奖'],
    应发工资: ['应发工资', '应发工资小计', '实发工资合计', '实发合计']
  }
  for (const candidate of aliases[name] ?? [name]) {
    const current = record.values[candidate]
    if (current !== undefined && current !== null && String(current).trim() !== '') return formatValue(current)
  }
  return ''
}

function originalColumnWidth(column: HistorySalaryFieldColumn): number {
  const configured = Number(column.raw.column_width)
  if (Number.isFinite(configured) && configured > 0) return Math.max(100, configured)
  if (column.code === 'ic_id') return 180
  if (column.code === 'agency_id' || column.code === 'bdep_id') return 170
  if (String(column.raw.field_disptype || '') === '004') return 170
  return 120
}

let periodsRequestId = 0
async function loadPeriods(): Promise<void> {
  const requestId = ++periodsRequestId
  periodsLoading.value = true
  try {
    const result = await window.salaryApi.listHistorySalaryPeriods()
    if (requestId === periodsRequestId) periods.value = result
  } catch (error) {
    if (requestId === periodsRequestId) throw error
  } finally {
    if (requestId === periodsRequestId) periodsLoading.value = false
  }
}

let loadRecordsRequestId = 0
let activeRecordsLoad: { key: string; promise: Promise<void> } | undefined
// Key raw fields by the actual row object, not the database ID: after a page
// reload, an old in-flight response must never mark a new row as already loaded.
const loadedFullRawRecords = new WeakSet<HistorySalaryRecord>()
const rawRequests = new WeakMap<HistorySalaryRecord, Promise<HistorySalaryRecord['rawValues']>>()

async function loadRecords(force = false): Promise<void> {
  const period = selectedPeriod.value
  const filters = {
    year: period?.year,
    month: period?.month,
    salaryCategory: selectedCategory.value || undefined,
    keyword: keyword.value.trim() || undefined,
    page: page.value,
    pageSize: pageSize.value
  }
  const key = JSON.stringify(filters)
  if (!force && activeRecordsLoad?.key === key) return activeRecordsLoad.promise
  const requestId = ++loadRecordsRequestId
  recordsLoading.value = true
  const promise = (async () => {
    try {
      const result = await window.salaryApi.queryHistorySalaryRecords(filters)
      if (requestId !== loadRecordsRequestId) return
      records.value = result.records
      total.value = result.total
      page.value = result.page
      pageSize.value = result.pageSize
      fieldColumns.value = result.fieldColumns
      const previous = selectedRecord.value
      if (detailVisible.value && previous) {
        const current = records.value.find(record => record.id === previous.id &&
          record.year === previous.year && record.month === previous.month && record.idCard === previous.idCard)
        if (current) void showRecord(current)
        else {
          ++showRecordRequestId
          selectedRecord.value = null
          detailVisible.value = false
          rawLoading.value = false
        }
      }
    } catch (error) {
      // An old query should not report an error over a different selected month.
      if (requestId === loadRecordsRequestId) throw error
    } finally {
      if (requestId === loadRecordsRequestId) {
        recordsLoading.value = false
        activeRecordsLoad = undefined
      }
    }
  })()
  activeRecordsLoad = { key, promise }
  return promise
}

async function load(): Promise<void> {
  try {
    // Initial load and sync/clear operations must read fresh, even when a
    // pre-write request for the same filters is still running.
    await Promise.all([loadPeriods(), loadRecords(true)])
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '读取历史工资失败')
  }
}

async function queryFromFirstPage(): Promise<void> {
  page.value = 1
  await queryFromCurrentPage()
}

async function changePage(nextPage: number): Promise<void> {
  page.value = nextPage
  await queryFromCurrentPage()
}

async function changePageSize(nextPageSize: number): Promise<void> {
  pageSize.value = nextPageSize
  page.value = 1
  await queryFromCurrentPage()
}

async function queryFromCurrentPage(): Promise<void> {
  try {
    await loadRecords()
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '读取工资明细失败')
  }
}

async function resetFilters(): Promise<void> {
  selectedPeriodKey.value = currentPeriodKey()
  selectedCategory.value = ''
  keyword.value = ''
  await queryFromFirstPage()
}

async function showLatestPeriod(): Promise<void> {
  if (!latestPeriod.value) return
  selectedPeriodKey.value = periodKey(latestPeriod.value)
  await queryFromFirstPage()
}

async function syncMissing(): Promise<void> {
  syncing.value = true
  try {
    const result = await window.salaryApi.syncMissingHistorySalary()
    await load()
    const details = result.syncedPeriods.length
      ? `新增 ${result.syncedPeriods.map(periodLabel).join('、')}，完整保存 ${result.syncedRows} 条原始明细`
      : '所有可用月份已在本地，无需补同步'
    ElMessage.success(details)
    for (const warning of result.warnings) ElMessage.warning(warning)
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '同步历史工资失败')
  } finally {
    syncing.value = false
  }
}

async function importHistorySalaryFromFiles(): Promise<void> {
  importingFiles.value = true
  try {
    const result = await window.salaryApi.importHistorySalaryFiles()
    await loadPeriods()
    if (result.syncedPeriods[0]) {
      selectedPeriodKey.value = periodKey(result.syncedPeriods[0])
      page.value = 1
    }
    await loadRecords(true)
    ElMessage.success(`已从文件导入 ${result.syncedPeriods.length} 个月、${result.syncedRows} 条历史工资`)
    if (result.warnings.length) ElMessage.warning(result.warnings[0])
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '导入历史工资文件失败')
  } finally {
    importingFiles.value = false
  }
}

async function resyncCurrentPeriod(): Promise<void> {
  const period = selectedPeriod.value
  if (!period) {
    ElMessage.warning('请先选择需要重新同步的工资月份')
    return
  }
  try {
    await ElMessageBox.confirm(
      `将从一体化重新读取 ${periodLabel(period)} 的所有工资类别和全部原始字段；只有完整读取并成功入库后才会替换本地该月快照。`,
      '重新同步当前月份',
      { type: 'warning', confirmButtonText: '开始重新同步', cancelButtonText: '取消' }
    )
  } catch {
    return
  }
  resyncing.value = true
  try {
    const result = await window.salaryApi.resyncHistorySalaryPeriod(period)
    await load()
    if (result.syncedPeriods.length) {
      ElMessage.success(`${periodLabel(period)} 已重新同步，完整保存 ${result.syncedRows} 条原始明细`)
    } else {
      ElMessage.warning(`${periodLabel(period)} 未读取到可替换的工资明细，本地原数据未变`)
    }
    for (const warning of result.warnings) ElMessage.warning(warning)
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '重新同步历史工资失败')
  } finally {
    resyncing.value = false
  }
}

async function clearAllHistorySalary(): Promise<void> {
  const periodCount = periods.value.length
  const rowCount = periods.value.reduce((sum, period) => sum + period.rowCount, 0)
  // 「以后可重新从一体化同步」只对一体化回补的月份成立。月结封存的本地快照没有第二个
  // 来源：三张表早就前滚到下月了，删掉就是删掉。确认框必须把这个数单独点出来。
  const sealedLocalCount = periods.value.filter(
    (period) => (period.snapshotSource === 'local' && period.sealed) || period.schoolHireClosed
  ).length
  const sealedLocalHint = sealedLocalCount
    ? `其中 ${sealedLocalCount} 个月是本地月结封存的工资档案，删除后无法从一体化同步回来。`
    : '这些月份来自一体化回补，以后可重新同步。'
  try {
    await ElMessageBox.confirm(
      `将清空全部历史工资数据（${periodCount} 个月、${rowCount} 条明细）。${sealedLocalHint}清空结果会通过统一同步传到另一端。`,
      '清空历史工资',
      {
        type: 'warning',
        confirmButtonText: '确认全部清空',
        cancelButtonText: '取消',
        confirmButtonClass: 'el-button--danger'
      }
    )
  } catch {
    return
  }
  clearing.value = true
  try {
    const result = await window.salaryApi.clearAllHistorySalary()
    selectedPeriodKey.value = currentPeriodKey()
    selectedCategory.value = ''
    keyword.value = ''
    page.value = 1
    await load()
    ElMessage.success(
      `已清空 ${result.deletedPeriods} 个月、${result.deletedRows} 条历史工资明细` +
        (result.deletedSealedLocalPeriods
          ? `（含 ${result.deletedSealedLocalPeriods} 个本地月结封存月份，已留操作日志快照）`
          : '')
    )
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '清空历史工资失败')
  } finally {
    clearing.value = false
  }
}

// 「原始字段」按需取：分页列表不带 raw_json（平均 6.9 KB/行，一页 100 行约 700 KB，
// 而这里只看点开的这一条）。取回后写进该条记录，同一条再打开就不用重取。
let showRecordRequestId = 0
async function showRecord(record: HistorySalaryRecord): Promise<void> {
  const requestId = ++showRecordRequestId
  selectedRecord.value = record
  detailVisible.value = true
  if (loadedFullRawRecords.has(record)) {
    rawLoading.value = false
    return
  }
  rawLoading.value = true
  try {
    // 写回列表里的这条记录：selectedRecord 持的是同一个对象，ref 深层响应会带动详情刷新，
    // 同一条再打开也不必重取。
    let pending = rawRequests.get(record)
    if (!pending) {
      pending = window.salaryApi.getHistorySalaryRecordRaw(record.id)
      rawRequests.set(record, pending)
      // Clear the in-flight entry on both outcomes; a failed read can be retried.
      void pending.then(() => rawRequests.delete(record), () => rawRequests.delete(record))
    }
    record.rawValues = await pending
    loadedFullRawRecords.add(record)
  } catch (error) {
    if (requestId === showRecordRequestId) {
      ElMessage.error(error instanceof Error ? error.message : '读取原始字段失败')
    }
  } finally {
    if (requestId === showRecordRequestId) {
      rawLoading.value = false
    }
  }
}

const headerActionBusy = computed(() => clearing.value || resyncing.value || importingFiles.value || syncing.value)

onMounted(load)
watchSyncDataRefresh(
  () => true,
  async () => {
    if (headerActionBusy.value) return
    await load()
  },
  (error) => ElMessage.error(error instanceof Error ? error.message : '同步后刷新历史工资失败')
)
</script>

<template>
  <section class="history-salary-page">
    <header>
      <div>
        <h1>历史工资信息表</h1>
        <p>清空年月可看全部月份。</p>
      </div>
      <div class="header-actions">
        <el-button type="danger" plain :loading="clearing" :disabled="headerActionBusy && !clearing" @click="clearAllHistorySalary">
          清空历史工资
        </el-button>
        <el-button :icon="Refresh" :loading="resyncing" :disabled="!selectedPeriod || (headerActionBusy && !resyncing)" @click="resyncCurrentPeriod">
          重新同步当前月份
        </el-button>
        <el-button :loading="importingFiles" :disabled="headerActionBusy && !importingFiles" @click="importHistorySalaryFromFiles">
          从文件导入历史工资
        </el-button>
        <el-button type="primary" :icon="Refresh" :loading="syncing" :disabled="headerActionBusy && !syncing" @click="syncMissing">
          同步缺少月份
        </el-button>
      </div>
    </header>

    <div class="filters">
      <el-date-picker
        v-model="selectedPeriodKey"
        type="month"
        value-format="YYYY-MM"
        format="YYYY年MM月"
        clearable
        placeholder="全部月份"
        @change="queryFromFirstPage"
      />
      <el-select
        v-model="selectedCategory"
        clearable
        filterable
        placeholder="全部工资类别"
        class="category-filter"
        @change="queryFromFirstPage"
      >
        <el-option v-for="category in categoryOptions" :key="category" :label="category" :value="category" />
      </el-select>
      <el-input
        v-model="keyword"
        clearable
        placeholder="姓名或证件号码"
        class="keyword-filter"
        @keyup.enter="queryFromFirstPage"
        @clear="queryFromFirstPage"
      />
      <el-button type="primary" :icon="Search" @click="queryFromFirstPage">查询</el-button>
      <el-button @click="resetFilters">重置</el-button>
      <el-select
        v-if="!usingOriginalCategoryLayout"
        v-model="visibleFields"
        multiple
        collapse-tags
        collapse-tags-tooltip
        class="field-filter"
        placeholder="选择显示字段"
      >
        <el-option v-for="field in fieldOptions" :key="field" :label="field" :value="field" />
      </el-select>
      <span v-else class="original-layout-hint">
        按一体化原页面显示 {{ originalFieldColumns.length }} 个字段
      </span>
    </div>

    <el-alert
      v-if="selectedPeriodSummary && !selectedPeriodSummary.rawComplete"
      type="warning"
      :closable="false"
      show-icon
      title="该月份是旧版历史数据，尚未保存接口全部原始字段。请点击“重新同步当前月份”补齐。"
      class="page-alert"
    />
    <el-alert
      v-else-if="noCurrentPeriodData"
      type="info"
      :closable="false"
      show-icon
      class="page-alert"
    >
      <template #title>
        当前筛选月份尚无本地数据
        <el-button v-if="latestPeriod" link type="primary" @click="showLatestPeriod">
          查看最新月份（{{ periodLabel(latestPeriod) }}）
        </el-button>
      </template>
    </el-alert>

    <div class="result-summary">
      <strong>{{ selectedPeriod ? `${periodLabel(selectedPeriod)}工资记录` : '全部月份工资记录' }}</strong>
      <span>共 {{ total }} 条</span>
      <span v-if="selectedPeriodSummary">
        有效人员 {{ selectedPeriodSummary.validRowCount }} 条
        <template v-if="selectedPeriodSummary.rowCount > selectedPeriodSummary.validRowCount">
          ，信息不完整 {{ selectedPeriodSummary.rowCount - selectedPeriodSummary.validRowCount }} 条
        </template>
      </span>
    </div>

    <el-table v-loading="loading" :data="records" border max-height="600" row-key="id" empty-text="没有符合条件的历史工资记录">
      <el-table-column label="年月" width="100" fixed="left">
        <template #default="{ row }">{{ `${row.year}-${String(row.month).padStart(2, '0')}` }}</template>
      </el-table-column>
      <template v-if="usingOriginalCategoryLayout">
        <el-table-column
          v-for="column in originalFieldColumns"
          :key="column.code"
          :label="column.name"
          :min-width="originalColumnWidth(column)"
          align="center"
          show-overflow-tooltip
        >
          <template #default="{ row }">{{ historySalaryFieldDisplayValue(row, column) }}</template>
        </el-table-column>
      </template>
      <template v-else>
        <el-table-column prop="salaryCategory" label="工资类别" min-width="125" fixed="left" />
        <el-table-column label="姓名" width="110" fixed="left">
          <template #default="{ row }">{{ row.name || '—' }}</template>
        </el-table-column>
        <el-table-column label="证件号码" min-width="180">
          <template #default="{ row }">{{ row.idCard || '—' }}</template>
        </el-table-column>
        <el-table-column prop="unitName" label="单位" min-width="190" show-overflow-tooltip />
        <el-table-column v-for="field in visibleFields" :key="field" :label="field" min-width="115">
          <template #default="{ row }">{{ value(row, field) }}</template>
        </el-table-column>
      </template>
      <el-table-column label="操作" :width="props.canViewArchive ? 175 : 110" fixed="right">
        <template #default="{ row }">
          <el-button link type="primary" :icon="View" @click="showRecord(row)">全部字段</el-button>
          <el-button v-if="props.canViewArchive" link type="success" @click="openArchiveLookup(row)">关联档案</el-button>
        </template>
      </el-table-column>
    </el-table>

    <el-pagination
      v-if="total > 0"
      class="pagination"
      background
      layout="total, sizes, prev, pager, next, jumper"
      :total="total"
      :current-page="page"
      :page-size="pageSize"
      :page-sizes="[50, 100, 200, 500]"
      @current-change="changePage"
      @size-change="changePageSize"
    />

    <el-drawer v-model="detailVisible" title="历史工资全部原始字段" size="680px">
      <template v-if="selectedRecord">
        <el-descriptions :column="2" border class="record-summary">
          <el-descriptions-item label="工资月份">{{ periodLabel(selectedRecord) }}</el-descriptions-item>
          <el-descriptions-item label="工资类别">{{ selectedRecord.salaryCategory || '—' }}</el-descriptions-item>
          <el-descriptions-item label="姓名">{{ selectedRecord.name || '—' }}</el-descriptions-item>
          <el-descriptions-item label="证件号码">{{ selectedRecord.idCard || '—' }}</el-descriptions-item>
          <el-descriptions-item label="单位" :span="2">{{ selectedRecord.unitName || '—' }}</el-descriptions-item>
        </el-descriptions>
        <el-alert
          v-if="!selectedRecord.rawComplete"
          type="warning"
          :closable="false"
          show-icon
          title="该记录来自旧版同步，原始字段尚未完整保存，请重新同步该月份。"
          class="drawer-alert"
        />
        <el-empty
          v-if="!rawDetails.length && !rawLoading"
          description="没有已保存的原始字段"
        />
        <el-table
          v-else
          v-loading="rawLoading"
          :data="rawDetails"
          border
          max-height="calc(100vh - 230px)"
        >
          <el-table-column prop="name" label="字段名称" min-width="180" />
          <el-table-column prop="code" label="接口字段编码" min-width="180" />
          <el-table-column prop="value" label="原始值" min-width="220" show-overflow-tooltip />
        </el-table>
      </template>
    </el-drawer>

    <el-drawer v-model="archiveDrawerVisible" title="关联工资档案（只读）" size="720px">
      <template v-if="archiveLookupTarget">
        <el-descriptions :column="2" border class="record-summary">
          <el-descriptions-item label="查询月份">{{ periodLabel(archiveLookupTarget) }}</el-descriptions-item>
          <el-descriptions-item label="姓名">{{ archiveLookupTarget.name || '—' }}</el-descriptions-item>
        </el-descriptions>
        <div v-loading="archiveLookupLoading">
          <el-empty
            v-if="archiveLookupResult && !archiveLookupResult.matched"
            description="本机工资档案暂未找到该人员的已确认档案记录或任期候选"
          />
          <template v-else-if="archiveLookupResult">
            <div v-for="match in archiveLookupResult.matches" :key="match.timeline.person.personId" class="archive-match-block">
              <el-alert
                class="drawer-alert"
                :type="match.matchBasis === 'identity_hash' ? 'success' : 'warning'"
                :closable="false"
                :title="
                  match.matchBasis === 'identity_hash'
                    ? `已按确认身份哈希精确匹配：${match.timeline.person.latestName}（档案号 ${match.timeline.person.archiveNo}）`
                    : `按历史姓名与任期命中的候选：${match.timeline.person.latestName}（档案号 ${match.timeline.person.archiveNo}，尚未完成身份哈希确认，仅供对照）`
                "
              />
              <el-table :data="match.timeline.events" size="small" border style="margin-bottom: 12px">
                <el-table-column label="类型" width="90">
                  <template #default="{ row }">{{ archiveEventKindLabels[row.eventKind as ArchiveEventKind] }}</template>
                </el-table-column>
                <el-table-column prop="approvalDate" label="审批日" width="100" />
                <el-table-column prop="benefitMonth" label="待遇月" width="80" />
                <el-table-column prop="payMonth" label="发放月" width="80" />
                <el-table-column prop="rawAmountText" label="金额原文" width="90" />
                <el-table-column prop="basisRef" label="文件依据" min-width="140" />
              </el-table>
              <el-table :data="match.timeline.bindings" size="small" border>
                <el-table-column prop="batchId" label="原件批次" min-width="140" />
                <el-table-column prop="pageNo" label="页码" width="65" />
                <el-table-column prop="revision" label="复核版" width="75" />
                <el-table-column label="状态" width="90">
                  <template #default="{ row }">
                    <el-tag size="small" :type="row.revokedAt ? 'info' : 'success'">
                      {{ row.revokedAt ? '已撤销' : '有效' }}
                    </el-tag>
                  </template>
                </el-table-column>
              </el-table>
            </div>
          </template>
        </div>
      </template>
    </el-drawer>
  </section>
</template>

<style scoped>
.history-salary-page { flex: 1; min-width: 0; padding: 18px; overflow: auto; background: var(--surface); }
header { display: flex; justify-content: space-between; align-items: center; gap: 16px; padding-bottom: 16px; border-bottom: 1px solid var(--border); }
h1 { margin: 0; color: var(--text); font-size: 20px; font-weight: 650; }
p { margin: 6px 0 0; color: var(--text-3); font-size: 13px; }
.header-actions, .filters { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.filters { margin: 16px 0 12px; }
.category-filter { width: 190px; }
.keyword-filter { width: 220px; }
.field-filter { width: 300px; margin-left: auto; }
.original-layout-hint { margin-left: auto; color: var(--text-3); font-size: 13px; white-space: nowrap; }
.page-alert { margin-bottom: 12px; }
.result-summary { display: flex; align-items: baseline; gap: 12px; margin: 10px 0; color: var(--text); }
.result-summary span { color: var(--text-3); font-size: 13px; }
.pagination { justify-content: flex-end; margin-top: 14px; }
.record-summary { margin-bottom: 12px; }
.drawer-alert { margin-bottom: 12px; }
</style>
