<script setup lang="ts">
import { computed, h, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { Delete, Edit, Plus, Printer, Search, Upload } from '@element-plus/icons-vue'
import type { ImportWatcherStatus, MonthlyPayrollPrintSettings, PrinterSummary, SalaryPrintPaper } from '@shared/types'
import WorksheetView from './WorksheetView.vue'
import type { WorksheetField, WorksheetRecord, WorksheetRecordsResult } from '@shared/types'
import SystemPrintFontSelect from './SystemPrintFontSelect.vue'
import { getRecommendedReportPrintProfile, getReportPrintProfile, normalizeReportPrintProfile, reportPrintProfileKey, type ReportPrintProfile } from '@shared/reportPrintSettings'
import { saveMonthlyPrintSettingsPatch } from '../printing/printSettings'
import type {
  TemporaryPayrollLedger,
  TemporaryPayrollLedgerRowInput
} from '@shared/temporaryPayrollLedger'
import type { TemporaryPayrollReportRequest, TemporaryPayrollTaxReview } from '@shared/temporaryPayrollReport'
import type { CoverageFlagKey, TemporaryPayrollImportPreview } from '@shared/temporaryPayroll'
import { watchSyncDataRefresh } from '../syncDataRefresh'
import {
  cloneTemporaryPayrollRow,
  computeTemporaryPayrollLedgerRowTotals,
  createTemporaryPayrollDraft,
  filterTemporaryPayrollRows,
  newTemporaryPayrollRow,
  setTemporaryPayrollAmount,
  summarizeTemporaryPayrollLedger,
  temporaryAmountColumns,
  temporaryCoverageColumns,
  temporaryEarningColumns,
  temporaryEmployerColumns,
  temporaryFundingColumns,
  temporaryFundingGroups,
  temporaryPayrollAmount,
  temporaryPayrollDraftSignature,
  temporaryPayrollFieldLabel,
  temporaryPayrollMoney,
  temporaryPayrollPersonChanges,
  temporaryPayrollRowSourceLabel,
  temporaryPayrollStatusLabel,
  temporaryPayrollTotalText,
  temporaryPayrollValueText,
  temporaryPersonalColumns,
  temporaryProfileColumns,
  type TemporaryPayrollAmountColumn
} from '../temporary-payroll/temporaryPayrollPresentation'

const props = withDefaults(defineProps<{
  importWatcher?: ImportWatcherStatus | null
  active?: boolean
  canEdit?: boolean
  canExport?: boolean
  refreshKey?: number
  reportOnly?: boolean
}>(), { importWatcher: null, active: true, canEdit: true, canExport: true, refreshKey: 0, reportOnly: false })
const emit = defineEmits<{ (event: 'changed'): void; (event: 'output-created'): void }>()
const reportingPeriod = ref<string>()
const taxReview = ref<TemporaryPayrollTaxReview | null>(null)
const taxReviewVisible = ref(false)
// R-SCHOOLHIRE-CLONE-20261020：保留可跨IPC克隆的请求快照，不能把嵌套排版对象转成Proxy。
const taxReviewRequest = shallowRef<TemporaryPayrollReportRequest | null>(null)
const selectedTaxRows = ref<number[]>([])
const confirmUnmatchedTax = ref(false)
const confirmBlankTaxAsZero = ref(false)

// 主界面按 v3 模板；其他历史字段只放入补充资料，保存时完整保留。
const schoolHireEarningColumns = temporaryEarningColumns.filter(column => ['basicSalary', 'otherSalary'].includes(column.key))
const schoolHirePersonalColumns = temporaryPersonalColumns.filter(column => column.key !== 'medical-large' &&
  (column.group === 'personalInsurance' || column.key === 'personalTax'))
const schoolHireEmployerColumns = temporaryEmployerColumns.filter(column => column.key !== 'medical-large')
const schoolHireProfileColumns = temporaryProfileColumns.filter(column => ['name', 'idCard', 'bankAccount', 'jobTitle'].includes(column.key))
const extraProfileColumns = temporaryProfileColumns.filter(column => !schoolHireProfileColumns.includes(column))
const visibleAmountColumns = [...schoolHireEarningColumns, ...schoolHirePersonalColumns, ...schoolHireEmployerColumns]
const extraAmountColumns = temporaryAmountColumns.filter(column => !visibleAmountColumns.includes(column))
function withholdingText(row: TemporaryPayrollLedgerRowInput): string {
  const values = schoolHirePersonalColumns.map(column => temporaryPayrollAmount(row, column))
  const total = temporaryPersonalColumns.reduce((sum, column) => sum + (temporaryPayrollAmount(row, column) ?? 0), 0)
  return temporaryPayrollTotalText(total, values.every(value => value !== null))
}

const selectedPeriod = ref('')
const periodLedgers = ref<TemporaryPayrollLedger[]>([])
const recordPage = ref(1)
const recordPageSize = ref(100)
const recordSort = ref<{ column: string; order: 'asc' | 'desc' } | null>(null)
const editorPeriod = ref('')
const outputDocument = ref<TemporaryPayrollReportRequest['document']>('salary-package')
const requestedPeriod = ref('')
const ledger = ref<TemporaryPayrollLedger | null>(null)
const draft = ref(createTemporaryPayrollDraft())
const savedSignature = ref(temporaryPayrollDraftSignature(draft.value))
const loading = ref(false)
const saving = ref(false)
const importing = ref(false)
const loadError = ref('')
const saveError = ref('')
const incomingChanges = ref(false)
const keyword = ref('')
const showEmployer = ref(true)
const fundingExpanded = ref<string[]>([])
let loadSequence = 0

const editorVisible = ref(false)
const editorRow = ref<TemporaryPayrollLedgerRowInput | null>(null)
const editorOriginalSignature = ref('')
const editingRowIndex = ref<number | null>(null)
const savePreviewVisible = ref(false)
const previewVisible = ref(false)
const previewHtml = ref('')
const previewWarnings = ref<string[]>([])
const previewLoading = ref(false)
const previewError = ref('')
const includeEmployerInOutput = ref(false)
const outputBusy = ref(false)
const printerName = ref('')
const printers = ref<PrinterSummary[]>([])
const outputPaper = ref<SalaryPrintPaper>('a4')
const printPreferences = ref<Partial<MonthlyPayrollPrintSettings>>({})
const printOptionsLoading = ref(false)
const outputPrintProfile = computed(() => getReportPrintProfile(
  printPreferences.value, 'temporary-payroll', outputPaper.value, printerName.value
))
let printPreferenceSaveId = 0
let printOptionsSequence = 0
const lastExportPath = ref('')
let previewSequence = 0

const dirty = computed(() => temporaryPayrollDraftSignature(draft.value) !== savedSignature.value)
const editorDirty = computed(() => editorVisible.value && editorRow.value !== null &&
  JSON.stringify(editorRow.value) !== editorOriginalSignature.value)
const hasUnsavedChanges = computed(() => dirty.value || editorDirty.value)
const mutating = computed(() => saving.value || importing.value || outputBusy.value)
const readOnlyReason = computed(() => {
  if (!props.canEdit) return '当前账号仅可查看校聘工资。'
  if (!ledger.value) return '请先读取月份。'
  return ledger.value.readOnlyReason || (!ledger.value.isCurrent ? '这是保留的旧版本，只能查看和输出。' : '')
})
const editable = computed(() => Boolean(ledger.value) && !readOnlyReason.value && !mutating.value && !loading.value)
const filteredRows = computed(() => filterTemporaryPayrollRows(draft.value.rows, keyword.value))
const allTotals = computed(() => summarizeTemporaryPayrollLedger(draft.value.rows))
const filteredTotals = computed(() => summarizeTemporaryPayrollLedger(filteredRows.value))
const originalTotals = computed(() => summarizeTemporaryPayrollLedger(ledger.value?.rows ?? []))
const visibleMissingAmountCount = computed(() => draft.value.rows.reduce((sum, row) => sum + visibleAmountColumns.filter(column => temporaryPayrollAmount(row, column) === null).length, 0))
const hasSupplementaryData = computed(() => draft.value.rows.some(row =>
  extraAmountColumns.some(column => (temporaryPayrollAmount(row, column) ?? 0) !== 0) || extraProfileColumns.some(column => row[column.key] !== '')
))
const personChanges = computed(() => temporaryPayrollPersonChanges(ledger.value?.rows ?? [], draft.value.rows))
const addedCount = computed(() => personChanges.value.filter((person) => person.kind === 'added').length)
const removedCount = computed(() => personChanges.value.filter((person) => person.kind === 'removed').length)
const changedCount = computed(() => personChanges.value.filter((person) => person.kind === 'changed').length)
const fundingChanges = computed(() => temporaryFundingGroups.flatMap((group) =>
  temporaryFundingColumns.flatMap((column) => {
    const before = ledger.value?.funding[group.key][column.key] ?? ''
    const after = draft.value.funding[group.key][column.key]
    return before === after ? [] : [{ label: group.label + ' · ' + column.label, before, after }]
  })
))
const importFileName = ref('')
const savedRowsByIndex = computed(() => new Map((ledger.value?.rows ?? []).map((row) => [row.rowIndex, row])))
const versionLabel = computed(() => ledger.value?.importVersion
  ? '第 ' + ledger.value.importVersion + ' 版' + (ledger.value.isCurrent ? ' · 当前版本' : ' · 历史版本')
  : '')
const outputEnabled = computed(() => Boolean(ledger.value?.importVersion) && !hasUnsavedChanges.value &&
  !loading.value && !saving.value && !importing.value && !outputBusy.value)
const editorTotals = computed(() => editorRow.value ? computeTemporaryPayrollLedgerRowTotals(editorRow.value) : null)

// 表格只投影显示字段；保存仍使用完整台账，保留旧字段、资金与版本。
function zeroAmounts(value: TemporaryPayrollLedgerRowInput): TemporaryPayrollLedgerRowInput {
  const row = cloneTemporaryPayrollRow(value)
  for (const column of temporaryAmountColumns) {
    if (temporaryPayrollAmount(row, column) === null) setTemporaryPayrollAmount(row, column, 0)
  }
  return row
}
const schoolHireFields: WorksheetField[] = ['姓名', '证件号码', '银行账号', '业务年度', '月份', '岗位',
  ...visibleAmountColumns.map(column => column.label), '代扣合计', '实发合计', '单位承担合计'].map((name, index) => ({
    fieldId: `school-hire-${index}`, name, type: index >= 6 ? 'number' : 'text', controlType: index >= 6 ? 6 : 2
  }))
const schoolHireWorksheet = { name: '校聘工资', worksheetId: 'school-hire-ledger', fieldCount: schoolHireFields.length, viewCount: 0, fields: schoolHireFields }
const recordIds = new Map<string, number>()
const lastRowIndexes = new Map<string, number>()
const recordEntries = computed(() => periodLedgers.value.filter(month => month.status !== 'archived').flatMap(month => month.rows.map(row => {
  const key = `${month.period}:${row.rowIndex}`
  if (!recordIds.has(key)) recordIds.set(key, recordIds.size + 1)
  const value = zeroAmounts(row)
  const totals = computeTemporaryPayrollLedgerRowTotals(value)
  const record: WorksheetRecord = { id: recordIds.get(key)!, md_updated_at: month.versions.find(version => version.importVersion === month.importVersion)?.updatedAt ?? '', 姓名: row.name, 证件号码: row.idCard, 银行账号: row.bankAccount,
    业务年度: Number(month.period.slice(0, 4)), 月份: month.period.replace('-', ''), 岗位: row.jobTitle,
    ...Object.fromEntries(visibleAmountColumns.map(column => [column.label, temporaryPayrollAmount(value, column) ?? 0])),
    代扣合计: Math.round(temporaryPersonalColumns.reduce((sum, column) => sum + (temporaryPayrollAmount(value, column) ?? 0), 0) * 100) / 100,
    实发合计: totals.netPay, 单位承担合计: totals.employerTotal }
  return { record, period: month.period, row }
})))
const schoolHireRecords = computed<WorksheetRecordsResult>(() => {
  const query = keyword.value.trim().toLowerCase()
  const rows = recordEntries.value.map(entry => entry.record).filter(record => !query || Object.values(record).some(value => String(value ?? '').toLowerCase().includes(query)))
  const sort = recordSort.value
  if (sort) rows.sort((a, b) => {
    const left = a[sort.column], right = b[sort.column]
    const result = typeof left === 'number' && typeof right === 'number' ? left - right : String(left ?? '').localeCompare(String(right ?? ''), 'zh-CN', { numeric: true })
    return sort.order === 'asc' ? result : -result
  })
  const offset = (recordPage.value - 1) * recordPageSize.value
  return { worksheetId: schoolHireWorksheet.worksheetId, worksheetName: '校聘工资', total: rows.length, limit: recordPageSize.value, offset, rows: rows.slice(offset, offset + recordPageSize.value) }
})
watch(keyword, () => { recordPage.value = 1 })
async function openRecord(record: WorksheetRecord, remove = false): Promise<void> {
  const entry = recordEntries.value.find(item => item.record.id === record.id)
  if (!entry || !await confirmLeave('打开记录')) return
  requestedPeriod.value = entry.period
  await loadMonth()
  if (loadError.value || selectedPeriod.value !== entry.period) return
  const row = draft.value.rows.find(item => item.rowIndex === entry.row.rowIndex)
  if (!row) { ElMessage.warning('记录已变化，请重新选择'); return }
  if (remove) await removeRow(row)
  else openEditor(row)
}
async function deleteRecords(ids?: number[]): Promise<void> {
  if (!props.canEdit || mutating.value || loading.value || !await confirmLeave('移除记录')) return
  const selected = ids ? recordEntries.value.filter(entry => ids.includes(Number(entry.record.id))) : recordEntries.value
  if (!selected.length) return
  const months = [...new Set(selected.map(entry => entry.period))].map(period => {
    const month = periodLedgers.value.find(item => item.period === period)!
    return { period, expectedVersion: month.importVersion, rowIndexes: selected.filter(entry => entry.period === period).map(entry => entry.row.rowIndex) }
  })
  if (months.some(item => periodLedgers.value.find(month => month.period === item.period)?.readOnlyReason)) {
    ElMessage.warning('所选记录包含已归档月份，不能移除。请只选择可编辑月份。'); return
  }
  try {
    await ElMessageBox.confirm(`${months.map(item => `${item.period.replace('-', '')}：${item.rowIndexes.length}行`).join('；')}。${ids ? '移除选中记录' : '清空校聘工资全表（包括搜索未显示的记录）'}，旧版本和已生成报表保留。`, ids ? '删除选中' : '清空本表', { type: 'warning', confirmButtonText: '确认移除', cancelButtonText: '取消' })
    saving.value = true
    await window.salaryApi.deleteTemporaryPayrollRecords({ months })
    emit('changed')
    await loadMonth()
    ElMessage.success('已移除，旧版本保留。')
  } catch (error) {
    if (!dialogCancelled(error)) ElMessage.error(errorMessage(error, '移除校聘工资失败'))
  } finally { saving.value = false }
}
async function openHistoricalReport(item: import('@shared/temporaryPayrollReport').TemporaryPayrollOutputHistory): Promise<void> {
  if (!await confirmLeave('查看历史报表')) return
  try {
    const historical = await window.salaryApi.getTemporaryPayrollLedger({ period: item.period, version: item.version })
    installLedger(historical)
    reportingPeriod.value = item.reportPeriod
    outputDocument.value = item.document
    await openPreview()
  } catch (error) { ElMessage.error(errorMessage(error, '读取历史报表失败')) }
}
async function openSalaryReport(period: string, reportPeriod?: string): Promise<void> {
  if (outputBusy.value || loading.value || taxReviewVisible.value) return
  if (!await confirmLeave('打开校聘工资报账')) return
  reportingPeriod.value = reportPeriod
  requestedPeriod.value = period
  await loadMonth()
  if (loadError.value) { ElMessage.error(loadError.value); return }
  outputDocument.value = 'salary-package'
  if (!ledger.value?.rows.length) { ElMessage.warning(`${period.replace('-', '')} 待导入或录入实际校聘工资；保险资料不能代替工资`); return }
  const request = outputRequest()
  if (!request || !props.canExport || outputBusy.value) return
  outputBusy.value = true
  try {
    taxReview.value = await window.salaryApi.previewTemporaryPayrollTax(request)
    taxReviewRequest.value = request
    selectedTaxRows.value = taxReview.value.differences.map(row => row.rowIndex)
    confirmUnmatchedTax.value = false
    confirmBlankTaxAsZero.value = false
    taxReviewVisible.value = true
  } catch (error) { ElMessage.error(errorMessage(error, '核对校聘个税失败')) }
  finally { outputBusy.value = false }
}
async function confirmTaxAndGenerate(): Promise<void> {
  if (!taxReview.value || !taxReviewRequest.value || outputBusy.value || taxReview.value.blockers.length) return
  if ((taxReview.value.blankTaxRows?.length ?? 0) > 0 && !confirmBlankTaxAsZero.value) return
  if ((taxReview.value.unmatched.length || taxReview.value.warnings.length) && !confirmUnmatchedTax.value) return
  outputBusy.value = true
  try {
    await window.salaryApi.generateTemporaryPayrollAccounting({ ...taxReviewRequest.value,
      taxReviewId: taxReview.value.reviewId, selectedTaxRowIndexes: [...selectedTaxRows.value], confirmUnmatched: confirmUnmatchedTax.value, confirmBlankTaxAsZero: confirmBlankTaxAsZero.value })
    taxReviewVisible.value = false
    await loadMonth()
    emit('changed')
    emit('output-created')
    ElMessage.success('已生成校聘工资表、报销凭证和记账凭证。')
  } catch (error) { ElMessage.error(errorMessage(error, '生成校聘工资报账失败')) }
  finally { outputBusy.value = false }
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback
}

function dialogCancelled(error: unknown): boolean {
  return error === 'cancel' || error === 'close'
}

function installLedger(value: TemporaryPayrollLedger): void {
  ledger.value = value
  lastRowIndexes.set(value.period, Math.max(lastRowIndexes.get(value.period) ?? 0, ...value.rows.map(row => row.rowIndex)))
  periodLedgers.value = [...periodLedgers.value.filter(month => month.period !== value.period), value].sort((a, b) => b.period.localeCompare(a.period))
  draft.value = createTemporaryPayrollDraft(value)
  savedSignature.value = temporaryPayrollDraftSignature(draft.value)
  saveError.value = ''
  loadError.value = ''
  incomingChanges.value = false
  lastExportPath.value = ''
}

async function loadMonth(): Promise<void> {
  const sequence = ++loadSequence
  loading.value = true
  loadError.value = ''
  try {
    let nextLedger = await window.salaryApi.getTemporaryPayrollLedger(requestedPeriod.value ? { period: requestedPeriod.value } : {})
    if (sequence !== loadSequence) return
    if (!props.reportOnly && requestedPeriod.value && (nextLedger.status === 'archived' || !nextLedger.isCurrent)) {
      const currentLedger = await window.salaryApi.getTemporaryPayrollLedger({})
      if (sequence !== loadSequence) return
      if (currentLedger.period !== nextLedger.period || currentLedger.isCurrent) {
        nextLedger = currentLedger
      }
    }
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(nextLedger.period)) throw new Error('读取的当前工资月份无效，请重新读取。')
    selectedPeriod.value = nextLedger.period
    requestedPeriod.value = nextLedger.period
    installLedger(nextLedger)
    if (!props.reportOnly) {
      const periods = await window.salaryApi.listTemporaryPayrollLedgerPeriods()
      if (sequence !== loadSequence) return
      // The worksheet includes every open month. Archived rows are only visible
      // through the version/report picker and must not be fetched at startup.
      const others: TemporaryPayrollLedger[] = []
      for (const item of periods) {
        if (item.status === 'archived' || item.period === nextLedger.period) continue
        if (sequence !== loadSequence) return
        others.push(await window.salaryApi.getTemporaryPayrollLedger({ period: item.period }))
      }
      if (sequence !== loadSequence) return
      periodLedgers.value = [nextLedger, ...others].sort((a, b) => b.period.localeCompare(a.period))
    }
  } catch (error) {
    if (sequence === loadSequence) {
      requestedPeriod.value = selectedPeriod.value
      loadError.value = errorMessage(error, '读取校聘工资失败')
    }
  } finally {
    if (sequence === loadSequence) loading.value = false
  }
}

async function changePayrollPeriod(value: string): Promise<void> {
  const previous = selectedPeriod.value
  if (!value || !/^\d{4}-(0[1-9]|1[0-2])$/.test(value) || !await confirmLeave('切换月份')) {
    requestedPeriod.value = previous
    return
  }
  requestedPeriod.value = value
  await loadMonth()
}

function closePreviews(): void {
  previewSequence += 1
  previewVisible.value = false
  previewLoading.value = false
  previewHtml.value = ''
  savePreviewVisible.value = false
}

async function confirmLeave(action = '离开'): Promise<boolean> {
  if (mutating.value) {
    ElMessage.warning('正在保存或输出，请完成后再切换。')
    return false
  }
  if (hasUnsavedChanges.value) {
    try {
      await ElMessageBox.confirm(
        '校聘工资还有未保存的修改。' + action + '会放弃这些修改，已保存的工资不受影响。',
        action + '前请确认',
        { type: 'warning', confirmButtonText: '放弃修改并' + action, cancelButtonText: '继续编辑', distinguishCancelAndClose: true }
      )
    } catch (error) {
      if (!dialogCancelled(error)) ElMessage.error(errorMessage(error, '无法确认离开'))
      return false
    }
    draft.value = createTemporaryPayrollDraft(ledger.value)
    savedSignature.value = temporaryPayrollDraftSignature(draft.value)
  }
  editorVisible.value = false
  editorRow.value = null
  closePreviews()
  return true
}

defineExpose({ confirmLeave, hasUnsavedChanges, openSalaryReport, openHistoricalReport })

async function refreshMonth(): Promise<void> {
  if (!(await confirmLeave('重新读取'))) return
  await loadMonth()
}

async function refreshAfterChange(): Promise<void> {
  if (hasUnsavedChanges.value || editorVisible.value || mutating.value || previewVisible.value) {
    incomingChanges.value = true
    return
  }
  if (!props.reportOnly) {
    requestedPeriod.value = ''
  }
  await loadMonth()
}

watchSyncDataRefresh(() => props.active, refreshAfterChange, (error) =>
  ElMessage.error(errorMessage(error, '刷新校聘工资失败'))
)
watch(() => props.refreshKey, () => {
  if (props.active) void refreshAfterChange()
})
onMounted(() => {
  if (props.active && !props.reportOnly) void loadMonth()
  window.addEventListener('beforeunload', preventUnsavedClose)
})
onBeforeUnmount(() => {
  loadSequence += 1
  previewSequence += 1
  window.removeEventListener('beforeunload', preventUnsavedClose)
})

function preventUnsavedClose(event: BeforeUnloadEvent): void {
  if (!hasUnsavedChanges.value && !mutating.value) return
  event.preventDefault()
  event.returnValue = ''
}

function openEditor(row?: TemporaryPayrollLedgerRowInput): void {
  if ((!row && !editable.value) || !ledger.value || mutating.value || loading.value) return
  editorPeriod.value = selectedPeriod.value
  editingRowIndex.value = row?.rowIndex ?? null
  editorRow.value = row
    ? zeroAmounts(row)
    : newTemporaryPayrollRow([...(ledger.value?.rows ?? []), ...draft.value.rows])
  if (!row) {
    editorRow.value.rowIndex = Math.max(editorRow.value.rowIndex, (lastRowIndexes.get(selectedPeriod.value) ?? 0) + 1)
    editorRow.value.netHousingIncluded = true
    editorRow.value.preTaxNetPay = 0
    editorRow.value = zeroAmounts(editorRow.value)
    for (const key of ['attendanceDeduction', 'backDeduction', 'otherDeduction'] as const) editorRow.value.otherDeductions[key] = 0
  }
  editorOriginalSignature.value = JSON.stringify(editorRow.value)
  editorVisible.value = true
}

async function closeEditor(done?: () => void): Promise<void> {
  if (editorDirty.value) {
    try {
      await ElMessageBox.confirm('此人的修改尚未加入本月工资，确定放弃吗？', '放弃人员修改', {
        confirmButtonText: '放弃修改', cancelButtonText: '继续编辑', type: 'warning', distinguishCancelAndClose: true
      })
    } catch (error) {
      if (!dialogCancelled(error)) ElMessage.error(errorMessage(error, '无法关闭编辑'))
      return
    }
  }
  editorVisible.value = false
  editorRow.value = null
  done?.()
}

async function applyEditor(): Promise<void> {
  const row = editorRow.value
  if (!row || !editable.value) return
  if (!row.name.trim()) {
    ElMessage.warning('请填写姓名。')
    return
  }
  for (const column of temporaryAmountColumns) {
    const value = temporaryPayrollAmount(row, column)
    if (value !== null && (!Number.isFinite(value) || value < 0)) {
      ElMessage.warning(column.label + '请填写有效的非负金额，未核实的金额可以留空。')
      return
    }
  }
  if (row.preTaxNetPay != null && (!Number.isFinite(row.preTaxNetPay) || row.preTaxNetPay < 0 || row.preTaxNetPay > Number.MAX_SAFE_INTEGER / 100)) {
    ElMessage.warning('扣五险后个税前金额请填写有效的非负金额，未核实可以留空。')
    return
  }
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(editorPeriod.value)) { ElMessage.warning('请选择工资所属月份'); return }
  if (editingRowIndex.value === null && editorPeriod.value !== selectedPeriod.value) {
    loading.value = true
    try {
      const target = await window.salaryApi.getTemporaryPayrollLedger({ period: editorPeriod.value })
      if (target.period !== editorPeriod.value || target.readOnlyReason || !target.isCurrent) { ElMessage.warning('目标月份不可编辑'); return }
      installLedger(target)
      selectedPeriod.value = requestedPeriod.value = target.period
      row.rowIndex = Math.max(lastRowIndexes.get(target.period) ?? 0, ...target.rows.map(item => item.rowIndex)) + 1
    } catch (error) {
      saveError.value = '读取目标月份失败，编辑已保留。' + errorMessage(error, '请重试。')
      return
    } finally { loading.value = false }
  }
  const beforeRows = draft.value.rows.map(cloneTemporaryPayrollRow)
  const next = zeroAmounts(row)
  next.name = next.name.trim()
  if (editingRowIndex.value === null) draft.value.rows.push(next)
  else {
    const index = draft.value.rows.findIndex((item) => item.rowIndex === editingRowIndex.value)
    if (index < 0) {
      ElMessage.error('本月已没有这条记录，请重新读取后核对。')
      return
    }
    draft.value.rows[index] = next
  }
  saveError.value = ''
  if (await confirmSave()) {
    editorVisible.value = false
    editorRow.value = null
  } else {
    draft.value.rows = beforeRows
  }
}

async function removeRow(row: TemporaryPayrollLedgerRowInput): Promise<void> {
  if (!editable.value) return
  try {
    await ElMessageBox.confirm(
      '将从本月工资中移除“' + row.name + '”。确认后立即保存，已保存的旧版本会保留。',
      '移除人员',
      { type: 'warning', confirmButtonText: '移除', cancelButtonText: '取消', distinguishCancelAndClose: true }
    )
    const beforeRows = draft.value.rows
    draft.value.rows = draft.value.rows.filter((item) => item.rowIndex !== row.rowIndex)
    if (!await confirmSave()) draft.value.rows = beforeRows
  } catch (error) {
    if (!dialogCancelled(error)) ElMessage.error(errorMessage(error, '移除人员失败'))
  }
}

function setEditorAmount(column: TemporaryPayrollAmountColumn, value: number | null | undefined): void {
  if (!editorRow.value) return
  setTemporaryPayrollAmount(editorRow.value, column, value ?? 0)
  if (column.group === 'earnings' && ['basicSalary', 'otherSalary'].includes(column.key) && editorRow.value.netHousingIncluded === true &&
      !temporaryEarningColumns.filter(item => !schoolHireEarningColumns.includes(item)).some(item => (temporaryPayrollAmount(editorRow.value!, item) ?? 0) !== 0)) {
    const values = schoolHireEarningColumns.map(item => temporaryPayrollAmount(editorRow.value!, item)).filter((amount): amount is number => amount !== null)
    editorRow.value.preTaxNetPay = values.length ? Math.round(values.reduce((sum, amount) => sum + amount, 0) * 100) / 100 : 0
  }
}

function coverageValue(key: CoverageFlagKey): string {
  const value = editorRow.value?.coverage[key]
  return value === true ? 'yes' : value === false ? 'no' : 'unknown'
}

function setCoverage(key: CoverageFlagKey, value: string): void {
  if (editorRow.value) editorRow.value.coverage[key] = value === 'yes' ? true : value === 'no' ? false : null
}

function setBase(key: CoverageFlagKey, value: number | null | undefined): void {
  if (editorRow.value) editorRow.value.bases[key] = value ?? null
}

function beginSave(): void {
  if (!editable.value || editorVisible.value || (!dirty.value && ledger.value?.importVersion !== 0)) return
  saveError.value = ''
  savePreviewVisible.value = true
}

async function confirmSave(): Promise<boolean> {
  const current = ledger.value
  if (!current || !editable.value) return false
  saving.value = true
  saveError.value = ''
  try {
    const next = await window.salaryApi.saveTemporaryPayrollLedger({
      period: current.period,
      expectedVersion: current.importVersion,
      rows: draft.value.rows.map(cloneTemporaryPayrollRow),
      funding: {
        salary: { ...draft.value.funding.salary },
        insurance: { ...draft.value.funding.insurance },
        housing: { ...draft.value.funding.housing }
      },
      remark: draft.value.remark
    })
    installLedger(next)
    savePreviewVisible.value = false
    emit('changed')
    ElMessage.success('已保存 ' + next.period + ' 第 ' + next.importVersion + ' 版校聘工资，旧版本保留。')
    return true

  } catch (error) {
    saveError.value = '保存未完成，您的编辑已保留。' + errorMessage(error, '请核对后重试。')
    return false
  } finally {
    saving.value = false
  }
}

function buildSchoolHireImportConfirmation(preview: TemporaryPayrollImportPreview): string {
  const lines = [`${preview.period.replace('-', '')} 校聘工资：${preview.peopleCount} 人，${preview.rowCount} 行`,
    `工资金额 ${temporaryPayrollMoney(preview.grossPay)}；本次扣款 ${temporaryPayrollMoney(preview.deductionTotal)}；实发 ${temporaryPayrollMoney(preview.netPay)}`,
    `单位承担 ${temporaryPayrollMoney(preview.employerTotal)}；个税 ${temporaryPayrollMoney(preview.personalTax)}`,
    preview.hasManualEdits ? '本月已有人工修改，请核对全部旧值与新值。' : '',
    '本次按文件所属月份整月覆盖名单，空白金额按0；未出现人员将从本月移除，旧版本保留。',
    `新增人员：${preview.addedPeople.join('、') || '无'}`, `被移除人员：${preview.removedPeople.join('、') || '无'}`]
  for (const person of preview.personDifferences) {
    lines.push(`${{ added: '新增', changed: '修改', removed: '移除' }[person.kind]}：${person.name}`)
    for (const change of person.changes) {
      const isAmount = /^(earnings|personalInsurance|employerInsurance|otherDeductions|totals)\./.test(change.field)
      const show = (value: typeof change.before) => isAmount && value == null ? '0.00' : temporaryPayrollValueText(value)
      lines.push(`${temporaryPayrollFieldLabel(change.field)}：${show(change.before)} → ${show(change.after)}`)
    }
  }
  if (preview.warnings.length) lines.push('请核对：', ...preview.warnings)
  if (preview.blockers.length) lines.push('尚不能导入：', ...preview.blockers)
  return lines.filter(Boolean).join('\n')
}

async function importWorkbook(): Promise<void> {
  if (!editable.value) return
  const period = selectedPeriod.value
  importing.value = true
  let selectedFile: { filePath: string; fileName: string } | undefined
  try {
    const files = await window.salaryApi.chooseAnnualAdjustmentFiles({ title: '选择校聘工资表', multi: false })
    selectedFile = files?.[0]
  } catch (error) {
    ElMessage.error(errorMessage(error, '选择校聘工资表失败'))
    return
  } finally {
    importing.value = false
  }
  if (!selectedFile || selectedPeriod.value !== period || !props.active || !editable.value || !(await confirmLeave('导入新工资表'))) return
  const fileName = selectedFile.filePath
  importFileName.value = selectedFile.fileName
  importing.value = true
  try {
    const inputSignature = temporaryPayrollDraftSignature(draft.value)
    const preview = await window.salaryApi.previewTemporaryPayrollImport(fileName)
    if (preview.blockers.length) {
      await ElMessageBox.alert(
        h('div', { style: { whiteSpace: 'pre-wrap', maxHeight: '55vh', overflow: 'auto' } }, buildSchoolHireImportConfirmation(preview)),
        '校聘工资尚不能导入', { type: 'error', confirmButtonText: '返回核对' }
      )
      return
    }
    await ElMessageBox.confirm(
      h('div', { style: { whiteSpace: 'pre-wrap', maxHeight: '55vh', overflow: 'auto' } }, buildSchoolHireImportConfirmation(preview)),
      preview.hasManualEdits ? '整月覆盖人工修改，请确认' : '确认校聘工资导入',
      {
        type: preview.hasManualEdits ? 'warning' : 'info',
        confirmButtonText: preview.existingVersion ? '整月覆盖，保留旧版' : '确认导入',
        cancelButtonText: '取消', distinguishCancelAndClose: true
      }
    )
    if (selectedPeriod.value !== period || temporaryPayrollDraftSignature(draft.value) !== inputSignature || editorDirty.value || incomingChanges.value) throw new Error('界面月份、来源或未保存内容已变化，请重新预览')
    const result = await window.salaryApi.commitTemporaryPayrollImport(fileName, preview.period, {
      previewId: preview.previewId,
      expectedVersion: preview.existingVersion,
      sourceContentHash: preview.sourceContentHash,
      confirmReplaceManualEdits: preview.hasManualEdits
    })
    emit('changed')
    ElMessage.success('已导入 ' + result.period + ' 第 ' + result.importVersion + ' 版校聘工资。')
    requestedPeriod.value = result.period
    await loadMonth()
  } catch (error) {
    if (!dialogCancelled(error)) ElMessage.error(errorMessage(error, '校聘工资导入失败'))
  } finally {
    importing.value = false
  }
}

function outputRequest(): TemporaryPayrollReportRequest | null {
  if (!ledger.value?.importVersion || hasUnsavedChanges.value) {
    ElMessage.warning('请先保存本月工资，再预览或输出。')
    return null
  }
  return {
    ...(props.reportOnly ? { document: outputDocument.value, reportPeriod: reportingPeriod.value } : {}),
    period: ledger.value.period,
    version: ledger.value.importVersion,
    includeEmployer: includeEmployerInOutput.value,
    requireCurrent: ledger.value.isCurrent,
    paper: outputPaper.value,
    layout: { ...outputPrintProfile.value },
    ...(printerName.value ? { printerName: printerName.value } : {})
  }
}

async function refreshPreview(): Promise<void> {
  const request = outputRequest()
  if (!request) return
  const sequence = ++previewSequence
  previewLoading.value = true
  previewError.value = ''
  previewHtml.value = ''
  try {
    const result = await window.salaryApi.getTemporaryPayrollReportHtml(request)
    if (sequence !== previewSequence || !previewVisible.value) return
    if (result.period !== request.period || result.version !== request.version ||
        result.includeEmployer !== request.includeEmployer) throw new Error('预览的月份或显示范围不一致，请重新预览。')
    previewHtml.value = result.html
    previewWarnings.value = result.warnings
  } catch (error) {
    if (sequence === previewSequence) previewError.value = errorMessage(error, '生成打印预览失败')
  } finally {
    if (sequence === previewSequence) previewLoading.value = false
  }
}

async function openPreview(): Promise<void> {
  if (!outputEnabled.value) return
  const sequence = ++printOptionsSequence
  previewVisible.value = true
  previewSequence += 1
  previewHtml.value = ''
  previewWarnings.value = []
  printOptionsLoading.value = true
  previewError.value = ''
  try {
    const [printerResult, settings] = await Promise.all([
      window.salaryApi.listPrinters().then((value) => ({ value }), () => ({ value: [] as PrinterSummary[] })),
      window.salaryApi.getMonthlyPayrollPrintSettings()
    ])
    if (sequence !== printOptionsSequence || !previewVisible.value) return
    printers.value = printerResult.value
    printPreferences.value = settings
    printerName.value = settings.temporaryPayrollPrinterName ?? ''
    outputPaper.value = settings.temporaryPayrollPaper === 'small' ? 'small' : 'a4'
    await nextTick()
    await refreshPreview()
  } catch (error) {
    if (sequence === printOptionsSequence) previewError.value = errorMessage(error, '读取本机打印设置失败，请关闭后重试')
  } finally {
    if (sequence === printOptionsSequence) printOptionsLoading.value = false
  }
}

async function saveTemporaryPrintSelection(): Promise<void> {
  const sequence = ++printPreferenceSaveId
  try {
    const saved = await saveMonthlyPrintSettingsPatch({
      temporaryPayrollPrinterName: printerName.value, temporaryPayrollPaper: outputPaper.value
    })
    if (sequence === printPreferenceSaveId) printPreferences.value = saved
  } catch (error) {
    ElMessage.error(errorMessage(error, '校聘工资打印设置未保存，请重试'))
  }
}

async function updateTemporaryPrintProfile(patch: Partial<ReportPrintProfile>): Promise<void> {
  if (Object.values(patch).some((value) => typeof value === 'number' && !Number.isFinite(value))) return
  const sequence = ++printPreferenceSaveId
  const profile = normalizeReportPrintProfile({ ...outputPrintProfile.value, ...patch })
  const key = reportPrintProfileKey(printerName.value, 'temporary-payroll', outputPaper.value)
  printPreferences.value = {
    ...printPreferences.value, reportProfiles: { ...printPreferences.value.reportProfiles, [key]: profile }
  }
  try {
    const saved = await saveMonthlyPrintSettingsPatch({
      temporaryPayrollPrinterName: printerName.value, temporaryPayrollPaper: outputPaper.value,
      reportProfiles: { [key]: profile }
    })
    if (sequence === printPreferenceSaveId) printPreferences.value = saved
  } catch (error) {
    ElMessage.error(errorMessage(error, '本次排版已预览，但设置未保存，请重试'))
  }
}

watch(() => [outputDocument.value, includeEmployerInOutput.value, outputPaper.value, printerName.value, JSON.stringify(outputPrintProfile.value)], () => {
  if (previewVisible.value && !printOptionsLoading.value) void refreshPreview()
})
watch(previewVisible, (visible) => {
  if (!visible) {
    previewSequence += 1
    printOptionsSequence += 1
    printOptionsLoading.value = false
    previewHtml.value = ''
    previewLoading.value = false
  }
})

async function exportReport(kind: 'excel' | 'pdf'): Promise<void> {
  if (!props.canExport || printOptionsLoading.value) return
  const request = outputRequest()
  if (!request || outputBusy.value || previewLoading.value) return
  outputBusy.value = true
  try {
    const result = kind === 'excel'
      ? await window.salaryApi.exportTemporaryPayrollReportExcel(request)
      : await window.salaryApi.exportTemporaryPayrollReportPdf(request)
    lastExportPath.value = result.filePath
    emit('output-created')
    ElMessage.success('已导出到数据输出文件夹。')
  } catch (error) {
    ElMessage.error(errorMessage(error, '导出校聘工资失败'))
  } finally {
    outputBusy.value = false
  }
}

async function printReport(): Promise<void> {
  if (!props.canExport || printOptionsLoading.value) return
  const request = outputRequest()
  if (!request || outputBusy.value || previewLoading.value) return
  outputBusy.value = true
  try {
    const result = await window.salaryApi.printTemporaryPayrollReport(request)
    if (!result.cancelled) { ElMessage.success('校聘工资已发送打印。'); emit('output-created') }
  } catch (error) {
    ElMessage.error(errorMessage(error, '打印校聘工资失败'))
  } finally {
    outputBusy.value = false
  }
}

async function openExport(): Promise<void> {
  if (!lastExportPath.value) return
  try {
    const result = await window.salaryApi.openLocalPath(lastExportPath.value)
    if (result) ElMessage.error(result)
  } catch (error) {
    ElMessage.error(errorMessage(error, '打开导出文件失败'))
  }
}
</script>

<template>
  <section class="temporary-payroll-page" :class="{ 'report-only': reportOnly }" data-testid="temporary-payroll-page">
    <template v-if="!reportOnly">
    <el-alert v-if="loadError" :title="loadError" type="error" :closable="false" show-icon />
    <el-alert v-if="saveError" :title="saveError" type="error" :closable="false" show-icon />
    <el-alert v-if="incomingChanges" title="收到数据更新，保存时会核对版本，请先完成当前编辑。" type="warning" :closable="false" />
    <WorksheetView :worksheet="schoolHireWorksheet" :records="schoolHireRecords" :records-loading="loading"
      :page="recordPage" :page-size="recordPageSize" :all-page-size="Math.max(100, recordEntries.length)"
      :search="keyword" active-view="" :workflows="[]" workflow-running-key="" simple-actions selection-actions :read-only="!canEdit || mutating || !!readOnlyReason"
      empty-hint="点击＋记录录入，或点击导入选择校聘工资表。" data-testid="schoolhire-records"
      @edit="openRecord($event)" @delete="openRecord($event, true)"
      @delete-many="deleteRecords($event)" @clear="deleteRecords()"
      @search-change="keyword = $event" @page-change="recordPage = $event"
      @page-size-change="recordPageSize = $event; recordPage = 1" @sort-change="recordSort = $event">
      <template #primary-actions>
        <el-button type="primary" :icon="Plus" :disabled="!editable" data-testid="ledger-add" @click="openEditor()">记录</el-button>
        <el-button :icon="Upload" :loading="importing" :disabled="!editable" data-testid="ledger-import" @click="importWorkbook">导入</el-button>
      </template>
    </WorksheetView>

    <el-collapse v-if="ledger?.lastReconciliation" v-model="fundingExpanded" class="ledger-extra">
      <el-collapse-item v-if="ledger?.lastReconciliation" title="本版本最近一次核对" name="reconciliation">
        <p>核对对应第 {{ ledger.lastReconciliation.importVersion }} 版 · {{ ledger.lastReconciliation.checkedAt }} · {{ ledger.lastReconciliation.report.passed ? '核对通过' : '待核对' }}</p>
        <p>{{ ledger.lastReconciliation.note }}</p>
        <p v-if="ledger.lastReconciliation.report.ledgerAmounts">{{ ledger.lastReconciliation.report.ledgerAmounts.note }}</p>
        <ul v-if="ledger.lastReconciliation.report.blockers.length"><li v-for="reason in ledger.lastReconciliation.report.blockers" :key="reason">{{ reason }}</li></ul>
        <p>校聘工资按独立所属月份保存；历史及旧版本保留。</p>
      </el-collapse-item>
    </el-collapse>

    <el-dialog :model-value="editorVisible && active" :title="!editable ? '本月人员详情' : editingRowIndex === null ? '新增本月人员' : '编辑本月人员'" width="min(1080px, 94vw)" :close-on-click-modal="false" :before-close="closeEditor" data-testid="ledger-editor" @update:model-value="editorVisible = $event">
      <template v-if="editorRow">
        <el-alert v-if="saveError" :title="saveError" type="error" :closable="false" show-icon style="margin-bottom: 12px" />
        <el-form label-position="top" class="editor-form" :disabled="!editable" data-testid="ledger-editor-form">
          <div class="editor-grid">
            <el-form-item label="业务年度"><el-input :model-value="editorPeriod.slice(0, 4)" disabled /></el-form-item>
            <el-form-item label="月份"><el-date-picker v-model="editorPeriod" type="month" format="YYYYMM" value-format="YYYY-MM" :clearable="false" :disabled="editingRowIndex !== null" data-testid="record-period" /></el-form-item>
          </div>
          <h3>人员与发放信息</h3>
          <div class="editor-grid">
            <el-form-item v-for="column in schoolHireProfileColumns" :key="column.key" :label="column.key === 'jobTitle' ? '岗位' : column.label" :required="column.key === 'name'">
              <el-input v-model="editorRow[column.key]" :data-testid="'person-' + column.key" :placeholder="column.key === 'idCard' ? '选填；未填时按姓名核对' : ''" />
            </el-form-item>
          </div>
          <p class="editor-note">空白金额按 0 保存、计算和打印。</p>
          <section v-for="group in [
            { key: 'earnings', title: '工资收入', columns: schoolHireEarningColumns },
            { key: 'personal', title: '个人代扣', columns: schoolHirePersonalColumns },
            { key: 'employer', title: '单位承担', columns: schoolHireEmployerColumns }
          ]" :key="group.key">
            <h3>{{ group.title }}</h3>
            <div class="editor-grid">
              <el-form-item v-for="column in group.columns" :key="column.group + column.key" :label="column.label">
                <el-input-number
                  :model-value="temporaryPayrollAmount(editorRow, column) ?? undefined" :min="0" :precision="2"
                  :controls="false" placeholder="0" :data-testid="'amount-' + column.group + '-' + column.key"
                  @update:model-value="(value: number | undefined) => setEditorAmount(column, value)"
                />
              </el-form-item>
            </div>
          </section>
          <el-collapse>
            <el-collapse-item title="补充资料与旧字段（原数据保留）" name="legacy">
              <div class="editor-grid">
                <el-form-item v-for="column in extraProfileColumns" :key="column.key" :label="column.label">
                  <el-input v-model="editorRow[column.key]" :data-testid="'person-' + column.key" />
                </el-form-item>
                <el-form-item v-for="column in extraAmountColumns" :key="column.group + column.key" :label="column.label">
                  <el-input-number :model-value="temporaryPayrollAmount(editorRow, column) ?? undefined" :min="0" :precision="2" :controls="false" placeholder="0"
                    :data-testid="'amount-' + column.group + '-' + column.key" @update:model-value="(value: number | undefined) => setEditorAmount(column, value)" />
                </el-form-item>
              </div>
          <el-form-item label="扣五险后个税前金额">
            <el-input-number :model-value="editorRow.preTaxNetPay ?? undefined" :min="0" :precision="2" :controls="false" @update:model-value="(value: number | undefined) => { if(editorRow) editorRow.preTaxNetPay = value ?? null }" />
          </el-form-item>
          <el-form-item v-if="editorRow.preTaxNetPay != null" label="该金额已扣公积金">
            <el-select :model-value="editorRow.netHousingIncluded == null ? 'unknown' : editorRow.netHousingIncluded ? 'yes' : 'no'" @update:model-value="(value: string) => { if(editorRow) editorRow.netHousingIncluded = value === 'unknown' ? null : value === 'yes' }">
              <el-option value="unknown" label="待核查"/><el-option value="yes" label="已扣，不再扣"/><el-option value="no" label="未扣，本次另扣"/>
            </el-select>
          </el-form-item>
          <p v-if="editorRow.preTaxNetPay != null" class="editor-note">到账按此金额减个税及下列明确额外扣款；不再扣个人五险，不反推应发。公积金及额外扣款未核实时，到账仍为待核查。</p>
          <h3>参保状态与基数</h3>
          <p class="editor-note">未注明、参保、未参保分别保留。基数只用于留存和差异诊断，不自动计算应缴金额。</p>
          <div class="coverage-grid">
            <div v-for="column in temporaryCoverageColumns" :key="column.key">
              <label>{{ column.label }}</label>
              <el-select :model-value="coverageValue(column.key)" :data-testid="'coverage-' + column.key" @change="(value: string) => setCoverage(column.key, value)">
                <el-option label="未注明" value="unknown" /><el-option label="参保" value="yes" /><el-option label="未参保" value="no" />
              </el-select>
              <el-input-number :model-value="editorRow.bases[column.key] ?? undefined" :min="0" :precision="2" :controls="false" placeholder="基数未填" :data-testid="'base-' + column.key" @update:model-value="(value: number | undefined) => setBase(column.key, value)" />
            </div>
          </div>
          <el-form-item label="备注"><el-input v-model="editorRow.remark" type="textarea" :rows="2" data-testid="person-remark" /></el-form-item>
            </el-collapse-item>
          </el-collapse>
        </el-form>
        <div v-if="editorTotals" class="editor-totals" data-testid="editor-totals">
          <span>应发 {{ temporaryPayrollTotalText(editorTotals.grossPay, editorTotals.complete.grossPay) }}</span>
          <span>本次扣款 {{ temporaryPayrollTotalText(editorTotals.deductionTotal, editorTotals.complete.deductionTotal) }}</span>
          <strong>实发 {{ temporaryPayrollTotalText(editorTotals.netPay, editorTotals.complete.netPay) }}</strong>
          <span>单位承担 {{ temporaryPayrollTotalText(editorTotals.employerTotal, editorTotals.complete.employerTotal) }}</span>
        </div>
      </template>
      <template #footer>
        <el-button @click="closeEditor()">取消</el-button>
        <el-button v-if="!readOnlyReason" type="primary" :disabled="!editable" data-testid="editor-apply" @click="applyEditor">保存</el-button>
      </template>
    </el-dialog>

    <el-dialog :model-value="savePreviewVisible && active" title="确认保存本月工资" width="min(960px, 94vw)" :close-on-click-modal="false" :close-on-press-escape="!saving" :show-close="!saving" data-testid="ledger-save-preview" @update:model-value="savePreviewVisible = $event">
      <p>{{ selectedPeriod }} · 新增 {{ addedCount }} 人，移除 {{ removedCount }} 人，修改 {{ changedCount }} 人。保存为新版本，旧版本保留。</p>
      <el-alert v-if="saveError" :title="saveError" type="error" :closable="false" show-icon />
      <table class="save-summary">
        <thead><tr><th>全月金额</th><th>保存前</th><th>本次保存</th></tr></thead>
        <tbody>
          <tr v-for="item in [
            { key: 'grossPay' as const, label: '应发' },
            { key: 'deductionTotal' as const, label: '个人代扣' },
            { key: 'netPay' as const, label: '实发' },
            { key: 'employerTotal' as const, label: '单位承担' }
          ]" :key="item.key">
            <th>{{ item.label }}</th><td>{{ temporaryPayrollTotalText(originalTotals[item.key], originalTotals.complete[item.key]) }}</td>
            <td>{{ temporaryPayrollTotalText(allTotals[item.key], allTotals.complete[item.key]) }}</td>
          </tr>
        </tbody>
      </table>
      <p v-if="allTotals.missingAmountCount" class="missing-amount-note">空白金额按 0 保存。</p>
      <div class="save-change-list">
        <section v-for="person in personChanges" :key="person.kind + person.rowIndex">
          <strong>{{ { added: '新增', removed: '移除', changed: '修改' }[person.kind] }}：{{ person.name }}<span v-if="person.idCard">（{{ person.idCard }}）</span></strong>
          <div v-for="change in person.changes" :key="change.field">
            {{ temporaryPayrollFieldLabel(change.field) }}：{{ temporaryPayrollValueText(change.before) }} → {{ temporaryPayrollValueText(change.after) }}
          </div>
        </section>
        <p v-for="change in fundingChanges" :key="change.label">{{ change.label }}：{{ change.before || '未填' }} → {{ change.after || '未填' }}</p>
        <p v-if="draft.remark !== ledger?.remark">本月备注：{{ ledger?.remark || '未填' }} → {{ draft.remark || '未填' }}</p>
        <p v-if="!personChanges.length && !fundingChanges.length && draft.remark === ledger?.remark">保存本月空草稿。</p>
      </div>
      <template #footer>
        <el-button :disabled="saving" @click="savePreviewVisible = false">继续编辑</el-button>
        <el-button type="primary" :loading="saving" data-testid="ledger-confirm-save" @click="confirmSave">确认保存</el-button>
      </template>
    </el-dialog>

    </template>
    <el-dialog :model-value="taxReviewVisible && active" title="校聘工资报账 · 个税核对" width="min(1000px, 94vw)" :close-on-click-modal="false" :close-on-press-escape="!outputBusy" :show-close="!outputBusy" data-testid="schoolhire-tax-review" @update:model-value="taxReviewVisible = $event">
      <template v-if="taxReview">
        <p>工资所属月份 {{ taxReview.period.replace('-', '') }} · 第{{ taxReview.version }}版；报账月份 {{ taxReview.reportPeriod.replace('-', '') }}</p>
        <p>个税来源：{{ taxReview.sourceFileName || '未检测到' }}；已匹配 {{ taxReview.matchedCount }} 人。</p>
        <el-alert v-for="text in taxReview.blockers" :key="text" :title="text" type="error" :closable="false" />
        <el-alert v-for="text in taxReview.warnings" :key="text" :title="text" type="warning" :closable="false" />
        <p>勾选本次确认调整的记录。仅修改个税，保存为新版本后生成；未勾选的保留原值。</p>
        <el-checkbox-group v-model="selectedTaxRows" :disabled="outputBusy">
          <div v-for="row in taxReview.differences" :key="row.rowIndex" style="padding:8px 0;border-bottom:1px solid #eee">
            <el-checkbox :value="row.rowIndex">第{{ row.rowIndex }}行 {{ row.name }}：个税 {{ temporaryPayrollMoney(row.oldTax) }} → {{ temporaryPayrollMoney(row.newTax) }}；实发 {{ temporaryPayrollMoney(row.oldNet) }} → {{ temporaryPayrollMoney(row.newNet) }}</el-checkbox>
          </div>
        </el-checkbox-group>
        <p v-if="!taxReview.differences.length && !taxReview.blockers.length">没有可调整的个税差异。</p>
        <div v-if="taxReview.blankTaxRows?.length" style="max-height:220px;overflow:auto;margin:12px 0;padding:8px 10px;border:1px solid #f0c78a;background:#fdf6ec">
          <strong>以下人员在个税表中税额为空白（不自动清零，也不沿用旧税额）：</strong>
          <div v-for="row in taxReview.blankTaxRows" :key="row.rowIndex">
            第{{ row.rowIndex }}行 {{ row.name }}（个税表第{{ row.sourceRowNumber }}行空白）：原个税 {{ temporaryPayrollMoney(row.oldTax) }} → 按 0.00 元处理；实发 {{ temporaryPayrollMoney(row.oldNet) }} → {{ temporaryPayrollMoney(row.newNet) }}
          </div>
          <el-checkbox v-model="confirmBlankTaxAsZero" :disabled="outputBusy" data-testid="schoolhire-tax-blank-ack" style="margin-top:6px">
            已人工核对以上空白税额记录，确认按 0 元处理（如需补填请点取消返回修改申报文件）
          </el-checkbox>
        </div>
        <div v-if="taxReview.unmatched.length" style="max-height:220px;overflow:auto;margin:12px 0">
          <strong>以下记录未匹配，保留原个税：</strong>
          <div v-for="row in taxReview.unmatched" :key="row.rowIndex">第{{ row.rowIndex }}行 {{ row.name }}：{{ row.reason }}</div>
        </div>
        <el-checkbox v-if="taxReview.unmatched.length || taxReview.warnings.length" v-model="confirmUnmatchedTax" :disabled="outputBusy" data-testid="schoolhire-tax-ack">已核对以上提示，未匹配记录保留原个税继续生成</el-checkbox>
      </template>
      <template #footer>
        <el-button :disabled="outputBusy" @click="taxReviewVisible = false">取消</el-button>
        <el-button type="primary" :loading="outputBusy" :disabled="!taxReview || !!taxReview.blockers.length || (!!taxReview.blankTaxRows?.length && !confirmBlankTaxAsZero) || (!!(taxReview.unmatched.length || taxReview.warnings.length) && !confirmUnmatchedTax)" data-testid="schoolhire-tax-confirm" @click="confirmTaxAndGenerate">{{ (selectedTaxRows.length || (taxReview?.blankTaxRows?.length && confirmBlankTaxAsZero)) ? '确认调整，保存新版本并生成' : '保留原值并生成' }}</el-button>
      </template>
    </el-dialog>
    <el-dialog :model-value="previewVisible && active" title="校聘工资预览与输出" width="min(1440px, 96vw)" :close-on-click-modal="false" :close-on-press-escape="!outputBusy" :show-close="!outputBusy" class="temporary-output-dialog" data-testid="ledger-output-dialog" @update:model-value="previewVisible = $event">
      <div class="output-toolbar">
        <el-select v-if="reportOnly" v-model="outputDocument" :disabled="outputBusy || printOptionsLoading" data-testid="schoolhire-document">
          <el-option label="工资表和报销凭证" value="salary-package" />
          <el-option label="只打印工资表" value="salary-sheet" />
          <el-option label="只打印报销凭证" value="salary-voucher" />
        </el-select>
        <strong>{{ selectedPeriod }} · {{ versionLabel }} · 全月工资</strong>
        <el-checkbox v-if="!reportOnly" v-model="includeEmployerInOutput" :disabled="outputBusy || printOptionsLoading" data-testid="output-include-employer">输出包含单位承担</el-checkbox>
        <el-select v-model="printerName" :disabled="outputBusy || printOptionsLoading" placeholder="系统打印对话框" @change="saveTemporaryPrintSelection">
          <el-option label="系统打印对话框" value="" />
          <el-option v-for="printer in printers" :key="printer.name" :label="printer.displayName || printer.name" :value="printer.name" />
        </el-select>
        <el-button :disabled="!canExport || outputBusy || printOptionsLoading || previewLoading || !previewHtml" data-testid="ledger-export-excel" @click="exportReport('excel')">导出 Excel</el-button>
        <el-button :disabled="!canExport || outputBusy || printOptionsLoading || previewLoading || !previewHtml" data-testid="ledger-export-pdf" @click="exportReport('pdf')">导出 PDF</el-button>
        <el-button type="primary" :icon="Printer" :loading="outputBusy" :disabled="!canExport || printOptionsLoading || previewLoading || !previewHtml" data-testid="ledger-print" @click="printReport">打印</el-button>
      </div>
      <div class="output-print-settings">
        <label><span>纸张规格</span><el-select v-model="outputPaper" size="small" :disabled="outputBusy || printOptionsLoading" data-testid="temporary-print-paper" @change="saveTemporaryPrintSelection">
          <el-option value="a4" label="A4 整页（横向）" /><el-option value="small" label="A4 裁剪版（210×130）" />
        </el-select></label>
        <label><span>最终缩放 %</span><el-input-number :model-value="outputPrintProfile.scalePercent" size="small" :min="10" :max="200" :step="0.1" :precision="1" :disabled="outputBusy || printOptionsLoading" data-testid="temporary-print-scale"
          @change="(value: number | undefined) => updateTemporaryPrintProfile({ scalePercent: Number(value) })" /></label>
        <label><span>横向偏移 mm</span><el-input-number :model-value="outputPrintProfile.offsetXmm" size="small" :min="-20" :max="20" :step="0.5" :precision="1" :disabled="outputBusy || printOptionsLoading"
          @change="(value: number | undefined) => updateTemporaryPrintProfile({ offsetXmm: Number(value) })" /></label>
        <label><span>纵向偏移 mm</span><el-input-number :model-value="outputPrintProfile.offsetYmm" size="small" :min="-20" :max="20" :step="0.5" :precision="1" :disabled="outputBusy || printOptionsLoading"
          @change="(value: number | undefined) => updateTemporaryPrintProfile({ offsetYmm: Number(value) })" /></label>
        <label class="output-font-select"><span>本机中文字体</span><SystemPrintFontSelect :model-value="outputPrintProfile.fontFamily" :disabled="outputBusy || printOptionsLoading" data-testid="temporary-print-font"
          @change="(fontFamily: string) => updateTemporaryPrintProfile({ fontFamily })" /></label>
        <el-button size="small" :disabled="outputBusy || printOptionsLoading" @click="updateTemporaryPrintProfile(getRecommendedReportPrintProfile('temporary-payroll', outputPaper))">恢复推荐值</el-button>
      </div>
      <p class="output-note">预览、打印和导出均使用已保存的这个版本及当前列选项。搜索不会缩减全月输出。</p>
      <p v-if="!canExport" class="output-note">当前账号可以查看预览；导出或打印需要工资导出权限。</p>
      <el-alert v-if="previewError" :title="previewError" type="error" :closable="false" show-icon />
      <ul v-if="previewWarnings.length" class="output-warnings"><li v-for="warning in previewWarnings" :key="warning">{{ warning }}</li></ul>
      <div v-loading="printOptionsLoading || previewLoading" class="output-preview">
        <iframe v-if="previewHtml" :srcdoc="previewHtml" sandbox="" title="校聘工资打印预览" data-testid="ledger-print-frame" />
        <el-empty v-else :description="printOptionsLoading || previewLoading ? '正在生成预览' : '暂无预览，可关闭后重试'" />
      </div>
      <template #footer><el-button v-if="lastExportPath" @click="openExport">打开刚导出的文件</el-button><el-button :disabled="outputBusy || printOptionsLoading" @click="previewVisible = false">关闭</el-button></template>
    </el-dialog>
  </section>
</template>

<style scoped>
.temporary-payroll-page.report-only { display: contents; }
.temporary-payroll-page :deep(.worksheet-view) { flex: 1; min-height: 0; }
.temporary-payroll-page { display: flex; flex-direction: column; gap: 10px; min-height: 0; height: 100%; padding: 18px 20px 10px; overflow: auto; box-sizing: border-box; color: var(--text); }
.ledger-header { display: flex; justify-content: space-between; align-items: center; gap: 16px; flex-wrap: wrap; }
.ledger-header h2 { margin: 0; font-size: 20px; }
.ledger-header p { margin: 6px 0 0; font-size: 13px; color: var(--text-3); }
.ledger-period-controls, .ledger-toolbar, .ledger-hint, .ledger-total-row, .output-toolbar { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
.output-print-settings { display: grid; grid-template-columns: repeat(4, minmax(130px, 1fr)); gap: 10px; margin-top: 12px; align-items: end; }
.output-print-settings label { display: grid; gap: 5px; font-size: 12px; }
.output-print-settings .el-input-number { width: 100%; }
.output-print-settings .output-font-select { grid-column: span 3; }
.ledger-period-controls { font-size: 13px; }
.ledger-period-controls .el-select { width: 200px; }
.ledger-period-controls .saved-period-select { width: 172px; }
.ledger-period-controls :deep(.el-date-editor) { width: 160px; }
.ledger-toolbar { gap: 8px; }
.ledger-toolbar > .el-input { width: 290px; margin-right: 4px; }
.ledger-toolbar :deep(.el-button + .el-button) { margin-left: 0; }
.ledger-toolbar .el-checkbox { margin-left: auto; margin-right: 0; }
.ledger-hint { color: var(--text-3); font-size: 12px; justify-content: space-between; }
.ledger-hint span { overflow-wrap: anywhere; }
.ledger-total-row { padding: 11px 14px; border: 1px solid var(--border); background: var(--surface-2); font-size: 13px; gap: 12px 24px; border-radius: 6px; }
.ledger-total-row strong { color: var(--primary-text); }
.ledger-total-row b { font-variant-numeric: tabular-nums; }
.ledger-total-row.filtered { background: var(--surface); border-style: dashed; }
.missing-amount-note, .amount-unknown { color: #9a6700; }
.missing-amount-note { margin: 0; font-size: 12px; }
.ledger-table-wrap { flex: 1; min-height: 300px; overflow: hidden; }
.ledger-table-wrap :deep(.el-table) { font-size: 12px; }
.ledger-table-wrap :deep(.el-table__header-wrapper th) { background: var(--surface-2); }
.ledger-table-wrap :deep(.el-button) { padding: 5px; margin: 0; font-size: 12px; }
.ledger-extra { flex: none; }
.ledger-extra p { margin: 8px 0 12px; font-size: 13px; color: var(--text-3); }
.editor-form h3 { font-size: 14px; margin: 10px 0; }
.editor-form { max-height: 60vh; overflow-y: auto; padding: 0 8px 6px 0; }
.editor-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 0 16px; }
.editor-grid .el-input-number { width: 100%; }
.editor-note, .output-note { color: var(--text-3); font-size: 12px; margin: 8px 0 12px; }
.coverage-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 14px; margin-bottom: 18px; }
.coverage-grid > div { display: grid; gap: 6px; }
.coverage-grid .el-input-number { width: 100%; }
.editor-totals { display: flex; justify-content: space-between; gap: 12px; padding-top: 14px; flex-wrap: wrap; font-size: 13px; }
.save-summary { width: 100%; border-collapse: collapse; margin: 16px 0; font-size: 13px; }
.save-summary th, .save-summary td { border: 1px solid var(--border); padding: 8px 12px; text-align: right; }
.save-summary th:first-child { text-align: left; }
.save-change-list { max-height: 38vh; overflow-y: auto; margin-top: 14px; }
.save-change-list section { padding: 10px 0; border-bottom: 1px solid var(--border); line-height: 1.8; font-size: 13px; }
.save-change-list section div { padding-left: 18px; overflow-wrap: anywhere; }
.output-toolbar .el-select { width: 200px; }
.output-warnings { max-height: 100px; overflow-y: auto; margin: 8px 0; color: #9a6700; font-size: 12px; }
.output-preview { height: 66vh; min-height: 300px; border: 1px solid var(--border); background: #e9edf2; }
.output-preview iframe { width: 100%; height: 100%; border: 0; background: white; }
@media (max-width: 1000px) {
  .editor-grid, .coverage-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .ledger-toolbar .el-checkbox { margin-left: 0; }
}
</style>
