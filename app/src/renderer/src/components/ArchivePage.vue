<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { archivePreviewBytes, createArchivePreviewCache } from '../archivePreviewCache'
import { createArchiveJpegEncodingCache } from '../archiveJpegEncodingCache'
import { resolveArchiveImportBatchId } from '@shared/archiveBatchDate'
import type { PermissionId } from '@shared/permissions'
import type { ExcelImportLog } from '@shared/types'
import type {
  ArchiveAuditSummary,
  ArchiveBatchChangeType,
  ArchiveBatchImportResult,
  ArchiveBatchIssueItem,
  ArchiveBatchIssueKind,
  ArchiveBatchOcrResult,
  ArchiveBatchPublishState,
  ArchiveBatchSummary,
  ArchiveDropImportItem,
  ArchiveHubConnectionConfig,
  ArchiveImportWatcherStatus,
  ArchiveOcrEngineStatus,
  ArchiveOriginalPreview,
  ArchiveOverview,
  ArchivePageDetail,
  ArchivePageSummary,
  ArchivePageWhitelistMaskLayout,
  ArchivePersonHistoryMatchReport,
  ArchivePersonRecordItem,
  ArchiveRosterExportResult,
  ArchiveRosterRowItem,
  ArchiveRosterTableResult,
  ArchiveRowDetail,
  ArchiveRowMatchStatus,
  ArchiveTeacherCandidate
} from '@shared/archiveTypes'

const props = defineProps<{
  active: boolean
  permissions: PermissionId[]
  refreshKey?: number
}>()

const emit = defineEmits<{
  (e: 'disable-entry'): void
  (e: 'archive-notices', notices: ExcelImportLog[]): void
}>()

const hasPerm = (perm: PermissionId): boolean =>
  props.permissions.includes('system.admin') || props.permissions.includes(perm)

const canCollect = computed(() => hasPerm('archive.collect'))
const canViewOriginal = computed(() => hasPerm('archive.view_original'))
const canReview = computed(() => hasPerm('archive.review'))
const canExport = computed(() => hasPerm('archive.export'))

const activeTab = ref<'workspace' | 'person' | 'issues' | 'backup'>('workspace')
/** 工资档案主视图内子模式：默认连续明细（全校连续花名册），可一键切到逐页原图核对与发布。 */
const archiveViewMode = ref<'roster' | 'pages'>('roster')

// 工资档案连续明细（原电子花名册，不按每页 10 行分页）
const rosterYear = ref<'all' | number>('all')
const rosterChangeType = ref<'all' | ArchiveBatchChangeType>('all')
const rosterBatchId = ref('')
const rosterBatchFilterVisible = ref(false)
function toggleRosterBatchFilter(): void {
  rosterBatchFilterVisible.value = !rosterBatchFilterVisible.value
  if (!rosterBatchFilterVisible.value) {
    rosterBatchId.value = ''
    void loadRosterTable()
  }
}
const rosterKeyword = ref('')
const rosterLoading = ref(false)
const rosterExporting = ref(false)
const rosterTable = ref<ArchiveRosterTableResult | null>(null)
const rosterExportResult = ref<ArchiveRosterExportResult | null>(null)

// 点击人员行悬浮显示原图工资信息切片
type ArchiveUiIssue = Omit<ArchiveBatchIssueItem, "kind"> & { kind: ArchiveBatchIssueKind | "year_unconfirmed" | "sync_failed"; batchId?: string }
type SlicePreviewState = {
  issue?: ArchiveUiIssue
  visible: boolean
  loading: boolean
  showFullPage: boolean
  maskedUrl?: string
  showMask?: boolean
  error: string
  sliceUrl: string
  fullPageUrl: string
  batchId: string
  batchTitle: string
  pageId: string
  pageNo: number
  rowId: string
  name: string
  personCode: string
  effectiveYm: string
  monthlyDelta: number | null
}
const slicePreview = ref<SlicePreviewState>({
  visible: false,
  loading: false,
  showFullPage: false,
  error: '',
  sliceUrl: '',
  fullPageUrl: '',
  batchId: '',
  batchTitle: '',
  pageId: '',
  pageNo: 0,
  rowId: '',
  name: '',
  personCode: '',
  effectiveYm: '',
  monthlyDelta: null
})
const pageSliceCache = createArchivePreviewCache<
  string,
  { preview: ArchiveOriginalPreview; turn: number; angle: number; fullPageUrl: string }
>()
const archiveJpegCache = createArchiveJpegEncodingCache()
let archiveScope = 0
let previewCacheRevision = 0
let rosterRequest = 0
let batchRequest = 0
let pageRequest = 0
let personPreviewRequest = 0
let personSearchRequest = 0
let refreshRequest = 0
let hubRequest = 0
let hubProbe: Promise<void> | null = null
let polling = false

function inferClientBatchChangeType(
  changeType: ArchiveBatchChangeType | '' | undefined,
  title: string
): ArchiveBatchChangeType {
  if (changeType) return changeType
  if (/定级|见习|转正/.test(title)) return 'probation_regular'
  if (/每年一次晋级|晋级|晋薪/.test(title)) return 'grade_promotion'
  if (/调标|工资标准/.test(title)) return 'salary_standard'
  if (/职称|聘任|岗位|晋升/.test(title)) return 'post_appointment'
  return 'other'
}

// 按人查档（跨全年度/批次查看个人工资变动完整履历与原件切片）
const personSearchKeyword = ref('')
const personSearchLoading = ref(false)
const personRecords = ref<ArchivePersonRecordItem[]>([])
const personSearchExecuted = ref(false)
const activePersonRecord = ref<ArchivePersonRecordItem | null>(null)
const personPreviewUrl = ref('')
const personSliceUrl = ref('')
const personPreviewMode = ref<'slice' | 'full'>('slice')
const personPreviewDetail = ref<ArchivePageDetail | null>(null)
const personPreviewLoading = ref(false)
const selectedPersonGroupKey = ref('')
const personTimelineOrder = ref<'asc' | 'desc'>('asc')
const personExporting = ref(false)

type PersonRecordGroup = {
  key: string
  name: string
  personCode: string
  identityLast4: string
  records: ArchivePersonRecordItem[]
}

const personGroups = computed<PersonRecordGroup[]>(() => {
  const map = new Map<string, PersonRecordGroup>()
  for (const rec of personRecords.value) {
    const key =
      rec.personCode || rec.identityLast4
        ? `${rec.name}|${rec.personCode}|${rec.identityLast4}`
        : rec.name
    let g = map.get(key)
    if (!g) {
      g = {
        key,
        name: rec.name,
        personCode: rec.personCode,
        identityLast4: rec.identityLast4,
        records: []
      }
      map.set(key, g)
    }
    g.records.push(rec)
  }
  return Array.from(map.values())
})

const activePersonGroup = computed<PersonRecordGroup | null>(() => {
  const groups = personGroups.value
  if (!groups.length) return null
  return groups.find((g) => g.key === selectedPersonGroupKey.value) ?? groups[0]
})

function personRecordSortKey(rec: ArchivePersonRecordItem): string {
  const ym = rec.effectiveYm ? rec.effectiveYm.replace(/[^\d]/g, '').padEnd(6, '0').slice(0, 6) : ''
  const yr = rec.archiveYear > 0 ? String(rec.archiveYear) : '0000'
  return `${ym || `${yr}00`}|${String(rec.pageNo).padStart(4, '0')}|${String(rec.rowIndex).padStart(4, '0')}`
}

const activePersonTimelineRecords = computed<ArchivePersonRecordItem[]>(() => {
  const recs = activePersonGroup.value?.records ?? []
  const sorted = [...recs].sort((a, b) => personRecordSortKey(a).localeCompare(personRecordSortKey(b)))
  return personTimelineOrder.value === 'asc' ? sorted : sorted.reverse()
})

const activePersonStats = computed(() => {
  const asc = [...(activePersonGroup.value?.records ?? [])].sort((a, b) =>
    personRecordSortKey(a).localeCompare(personRecordSortKey(b))
  )
  if (!asc.length) return null
  const first = asc[0]
  const latest = asc[asc.length - 1]
  const totalDelta = asc.reduce((sum, r) => sum + (typeof r.monthlyDelta === 'number' && Number.isFinite(r.monthlyDelta) ? r.monthlyDelta : 0), 0)
  const firstPost = first.beforePostLevel || first.afterPostLevel || ''
  const latestPost = latest.afterPostLevel || latest.beforePostLevel || ''
  const firstGrade = first.beforeGradeLevel && first.beforeGradeLevel !== '--' ? first.beforeGradeLevel : first.afterGradeLevel || ''
  const latestGrade = latest.afterGradeLevel && latest.afterGradeLevel !== '--' ? latest.afterGradeLevel : latest.beforeGradeLevel || ''
  const latestYear = latest.effectiveYm || yearText(latest.archiveYear)
  const firstYear = first.effectiveYm || yearText(first.archiveYear)
  return {
    count: asc.length,
    totalDelta: Math.round(totalDelta * 100) / 100,
    firstPost,
    latestPost,
    firstGrade,
    latestGrade,
    spanText: firstYear === latestYear ? latestYear : `${firstYear} → ${latestYear}`,
    workingYears: latest.workingYears || '',
    education: latest.education || ''
  }
})

const activePersonHighlightBand = computed(() => {
  const rec = activePersonRecord.value
  const meta = personPreviewDetail.value?.layoutMeta
  if (!rec || !meta || !meta.bands.length) return null
  const band = meta.bands[rec.rowIndex]
  if (!band) return null
  const x0 = meta.xs[0] ?? 0
  const x1 = meta.xs[meta.xs.length - 1] ?? meta.width
  return {
    width: meta.width,
    height: meta.height,
    x: x0,
    y: band[0],
    w: Math.max(10, x1 - x0),
    h: Math.max(4, band[1] - band[0])
  }
})

const availableAllYears = computed<number[]>(() => {
  const set = new Set<number>()
  for (const b of batches.value) {
    if (b.recognizedPageCount > 0) batchYears(b).forEach(y => set.add(y))
  }
  return Array.from(set).sort((a, b) => b - a)
})

const rosterSelectableBatches = computed<ArchiveBatchSummary[]>(() =>
  batches.value.filter((b) => {
    if (b.recognizedPageCount <= 0 || b.publishStatus === 'recalled') return false
    if (rosterYear.value !== 'all' && !batchYears(b).includes(Number(rosterYear.value))) return false
    if (
      rosterChangeType.value !== 'all' &&
      !Object.values(b.pageTypes ?? {}).includes(rosterChangeType.value) &&
      inferClientBatchChangeType(b.changeType, b.title || b.batchId) !== rosterChangeType.value
    ) {
      return false
    }
    return true
  })
)

const changesOnly = ref(true)
const rosterPage = ref(1)
const rosterPageSize = 60
const paySides = [{key:'before',label:'变动前工资'},{key:'after',label:'变动后工资'}] as const
const payItems = [
  {label:'岗位',before:'beforePostLevel',after:'afterPostLevel'},
  {label:'岗位工资',before:'beforePostSalary',after:'afterPostSalary'},
  {label:'薪级',before:'beforeGradeLevel',after:'afterGradeLevel'},
  {label:'薪级工资',before:'beforeGradeSalary',after:'afterGradeSalary'},
  {label:'教护津贴',before:'beforeTeachingAllowance',after:'afterTeachingAllowance'},
  {label:'义教津贴',before:'beforePostAllowance',after:'afterPostAllowance'},
  {label:'义教补贴',before:'beforeLivingAllowance',after:'afterLivingAllowance'}
] as const
type PayItem = typeof payItems[number]
const missingPay = (value: unknown) => value == null || value === '' || value === '--'
const visiblePayItems = computed(() => payItems.filter(item => {
  const rows = rosterTable.value?.rows ?? []
  if (!changesOnly.value) return true
  if (rosterTable.value?.changedBeforeKeys) return rosterTable.value.changedBeforeKeys.includes(item.before)
  return rows.some(row => row[item.before] !== row[item.after] ||
    (missingPay(row[item.before]) && !['岗位','教护津贴'].includes(item.label)))
}))
function payDisplay(row: ArchiveRosterRowItem, item: PayItem, side: 'before'|'after') {
  const value = row[item[side]]
  if (missingPay(value)) return '待核'
  if (changesOnly.value && row[item.before] === row[item.after]) return '-'
  return typeof value === 'number' ? fmtRosterNum(value) : value
}
const yearText = (year: number) => year ? year + '年' : '年份待确认'
const batchYears = (b: ArchiveBatchSummary) => b.businessYears ?? [b.archiveYear]
const batchLabel = (b: ArchiveBatchSummary) => batchYears(b).map(yearText).join('、')
async function loadRosterTable(): Promise<void> {
  if (!hasPerm('archive.view')) return
  const scope = archiveScope
  const request = ++rosterRequest
  const input = {
    page: rosterPage.value,
    year: rosterYear.value === 'all' ? null : rosterYear.value,
    changeType: rosterChangeType.value,
    batchId: rosterBatchId.value || undefined,
    keyword: rosterKeyword.value.trim() || undefined
  }
  const current = () => request === rosterRequest && scope === archiveScope && hasPerm('archive.view') &&
    input.page === rosterPage.value && input.year === (rosterYear.value === 'all' ? null : rosterYear.value) &&
    input.changeType === rosterChangeType.value && input.batchId === (rosterBatchId.value || undefined) &&
    input.keyword === (rosterKeyword.value.trim() || undefined)
  rosterLoading.value = true
  try {
    const result = await window.salaryApi.payrollArchive.getRosterTable(input)
    if (current()) {
      rosterTable.value = result
      rosterPage.value = result?.page ?? Math.min(rosterPage.value, Math.max(1, Math.ceil((result?.rowCount ?? 0) / rosterPageSize)))
    }
  } catch (error) {
    if (current()) ElMessage.error(error instanceof Error ? error.message : String(error))
  } finally {
    if (request === rosterRequest) rosterLoading.value = false
  }
}

async function exportRosterExcelAction(): Promise<void> {
  rosterExporting.value = true
  try {
    const res = await window.salaryApi.payrollArchive.exportRosterExcel({
      year: rosterYear.value === 'all' ? null : rosterYear.value,
      changeType: rosterChangeType.value,
      batchId: rosterBatchId.value || undefined,
      keyword: rosterKeyword.value.trim() || undefined
    })
    rosterExportResult.value = res
    ElMessage.success(`已导出 ${res.fileName}（共 ${res.rowCount} 人，打印版 ${res.pageCount} 页 + 连续明细表）`)
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : String(error))
  } finally {
    rosterExporting.value = false
  }
}

async function openExportedFile(filePath: string): Promise<void> {
  if (!filePath) return
  try {
    await window.salaryApi.openLocalPath(filePath)
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : String(error))
  }
}

async function jumpToArchiveRow(batchId: string, pageId: string, rowId: string): Promise<void> {
  slicePreview.value.visible = false
  selectedYearFilter.value = 'all'
  activeTab.value = 'workspace'
  archiveViewMode.value = 'pages'
  activeRowId.value = rowId
  selectedPageId.value = pageId
  if (selectedBatchId.value !== batchId) {
    await loadBatch(batchId)
  } else {
    await loadPageDetail(pageId)
  }
  if (selectedBatchId.value !== batchId || selectedPageId.value !== pageId || !hasPerm('archive.view')) return
  activeRowId.value = rowId
  await nextTick()
  await renderWhitelistMaskCanvas()
}

function jumpToPersonHistory(name: string): void {
  slicePreview.value.visible = false
  activeTab.value = 'person'
  personSearchKeyword.value = name
  void searchPersonArchiveAction()
}

function closeSlicePreview(): void {
  slicePreview.value.visible = false
}

function buildPersonRowSliceDataUrl(
  img: HTMLImageElement,
  layout: ArchivePageWhitelistMaskLayout | null,
  rowId: string
): string {
  if (!layout) return ''
  const rowBox = layout.rowBoxes?.[rowId]
  const headerBox = layout.headerBox
  if (!rowBox || !headerBox) return ''
  const imgW = img.naturalWidth || layout.width
  const imgH = img.naturalHeight || layout.height
  if (imgW <= 0 || imgH <= 0 || layout.width <= 0 || layout.height <= 0) return ''

  const scaleX = imgW / layout.width
  const scaleY = imgH / layout.height
  const sx = Math.max(0, Math.round(Math.min(headerBox[0], rowBox[0]) * scaleX) - 6)
  const ex = Math.min(imgW, Math.round(Math.max(headerBox[2], rowBox[2]) * scaleX) + 6)
  const sliceW = ex - sx
  if (sliceW <= 20) return ''

  const hy0 = Math.max(0, Math.round(headerBox[1] * scaleY))
  const hy1 = Math.min(imgH, Math.round(headerBox[3] * scaleY))
  const headerH = Math.max(0, hy1 - hy0)

  const padY = Math.max(4, Math.round(imgH * 0.004))
  const ry0 = Math.max(0, Math.round(rowBox[1] * scaleY) - padY)
  const ry1 = Math.min(imgH, Math.round(rowBox[3] * scaleY) + padY)
  const rowH = Math.max(0, ry1 - ry0)
  if (rowH <= 8) return ''

  const gap = headerH > 0 ? 8 : 0
  const canvas = document.createElement('canvas')
  canvas.width = sliceW
  canvas.height = headerH + gap + rowH
  const ctx = canvas.getContext('2d')
  if (!ctx) return ''

  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, canvas.width, canvas.height)

  if (headerH > 0) {
    ctx.drawImage(img, sx, hy0, sliceW, headerH, 0, 0, sliceW, headerH)
    ctx.fillStyle = '#e2e8f0'
    ctx.fillRect(0, headerH, sliceW, gap)
  }

  const rowDestY = headerH + gap
  ctx.drawImage(img, sx, ry0, sliceW, rowH, 0, rowDestY, sliceW, rowH)

  ctx.strokeStyle = '#16a34a'
  ctx.lineWidth = Math.max(2, Math.round(sliceW / 500))
  ctx.strokeRect(1, rowDestY + 1, sliceW - 2, rowH - 2)

  return canvas.toDataURL('image/png')
}

type SliceSource = Pick<SlicePreviewState, 'batchId' | 'batchTitle' | 'pageId' | 'pageNo' | 'rowId' | 'name'> &
  Partial<Pick<SlicePreviewState, 'issue' | 'personCode' | 'effectiveYm' | 'monthlyDelta'>>

async function openRowSlicePreview(row: SliceSource): Promise<void> {
  if (!canViewOriginal.value) {
    ElMessage.warning('当前账号无查看原件权限')
    return
  }
  slicePreview.value = {
    issue: row.issue,
    visible: true,
    loading: true,
    showFullPage: false,
    error: '',
    sliceUrl: '',
    fullPageUrl: '',
    batchId: row.batchId,
    batchTitle: row.batchTitle,
    pageId: row.pageId,
    pageNo: row.pageNo,
    rowId: row.rowId,
    name: row.name,
    personCode: row.personCode ?? '',
    effectiveYm: row.effectiveYm ?? '',
    monthlyDelta: row.monthlyDelta ?? null
  }
  const previewState = slicePreview.value
  const scope = archiveScope
  const cacheRevision = previewCacheRevision
  const current = () => scope === archiveScope && slicePreview.value === previewState &&
    previewState.visible && canViewOriginal.value
  try {
    const { detail, layout } = await pageWithLayout(row.pageId)
    if (!current() || cacheRevision !== previewCacheRevision || detail.page.pageId !== row.pageId) return
    if (!detail.page.fileId) throw new Error('该页缺少原件图片文件')
    const turn = detail.layoutMeta?.turn ?? detail.orientationReview?.turn ?? 0
    const cached = await authorizedImage(row.pageId, detail.page.fileId, turn, layout, current, detail.layoutMeta?.angle ?? 0)
    if (!current() || !cached || cacheRevision !== previewCacheRevision) return
    const img = await loadImage(cached.fullPageUrl)
    if (!current() || cacheRevision !== previewCacheRevision) return
    let sliceUrl = ''
    if (row.rowId) {
      try {
        sliceUrl = buildPersonRowSliceDataUrl(img, layout, row.rowId)
      } catch {
        // 切片坐标或画布不可用时仍可核对整页。
      }
    }
    previewState.fullPageUrl = cached.fullPageUrl
    previewState.sliceUrl = sliceUrl || cached.fullPageUrl
    previewState.showFullPage = !sliceUrl
  } catch (error) {
    if (current()) previewState.error = error instanceof Error ? error.message : String(error)
  } finally {
    if (current()) previewState.loading = false
  }
}

async function searchPersonArchiveAction(): Promise<void> {
  const q = personSearchKeyword.value.trim()
  if (!q) {
    ElMessage.info('请输入姓名、人员编号或身份证后 4 位')
    return
  }
  const scope = archiveScope
  const request = ++personSearchRequest
  personPreviewRequest += 1
  personPreviewLoading.value = false
  personSearchLoading.value = true
  personSearchExecuted.value = true
  try {
    const res = await window.salaryApi.payrollArchive.searchPersonRecords(q)
    if (scope !== archiveScope || request !== personSearchRequest || !hasPerm('archive.view')) return
    personRecords.value = res.records
    const firstGroup = personGroups.value[0]
    selectedPersonGroupKey.value = firstGroup?.key ?? ''
    const initialList = activePersonTimelineRecords.value
    const initialRec =
      personTimelineOrder.value === 'asc'
        ? initialList[initialList.length - 1]
        : initialList[0]
    if (initialRec) {
      await selectPersonArchiveRecord(initialRec)
    } else {
      activePersonRecord.value = null
      personPreviewUrl.value = ''
      personSliceUrl.value = ''
      personPreviewDetail.value = null
    }
  } catch (error) {
    if (scope === archiveScope && request === personSearchRequest) ElMessage.error(error instanceof Error ? error.message : String(error))
  } finally {
    if (request === personSearchRequest) personSearchLoading.value = false
  }
}

function selectPersonGroup(groupKey: string): void {
  selectedPersonGroupKey.value = groupKey
  const list = activePersonTimelineRecords.value
  const target = personTimelineOrder.value === 'asc' ? list[list.length - 1] : list[0]
  if (target) {
    void selectPersonArchiveRecord(target)
  }
}

async function exportActivePersonExcel(): Promise<void> {
  const group = activePersonGroup.value
  if (!group || personExporting.value || !canExport.value) return
  personExporting.value = true
  try {
    const res = await window.salaryApi.payrollArchive.exportRosterExcel({
      year: null,
      changeType: 'all',
      keyword: group.personCode || group.name
    })
    rosterExportResult.value = res
    ElMessage.success(`已导出「${group.name}」历年工资变动表：${res.fileName}（共 ${res.rowCount} 条）`)
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : String(error))
  } finally {
    personExporting.value = false
  }
}

function formatBeforeAfterText(beforeVal: string | undefined, afterVal: string | undefined): string {
  const b = (beforeVal || '').trim()
  const a = (afterVal || '').trim()
  const clean = (s: string) => (!s || s === '--' ? '' : s)
  const cb = clean(b)
  const ca = clean(a)
  if (!cb && !ca) return '--'
  if (!cb) return ca
  if (!ca) return cb
  if (cb === ca) return ca
  return `${cb} → ${ca}`
}

function formatBeforeAfterAmount(beforeVal: number | null | undefined, afterVal: number | null | undefined): string {
  const hasB = typeof beforeVal === 'number' && Number.isFinite(beforeVal)
  const hasA = typeof afterVal === 'number' && Number.isFinite(afterVal)
  if (!hasB && !hasA) return '--'
  if (!hasB) return fmtRosterNum(afterVal)
  if (!hasA) return fmtRosterNum(beforeVal)
  if (beforeVal === afterVal) return fmtRosterNum(afterVal)
  return `${fmtRosterNum(beforeVal)} → ${fmtRosterNum(afterVal)}`
}

function personRecordRowClass({ row }: { row: ArchivePersonRecordItem }): string {
  return activePersonRecord.value?.rowId === row.rowId && activePersonRecord.value?.pageId === row.pageId
    ? 'is-selected-row'
    : ''
}

async function selectPersonArchiveRecord(rec: ArchivePersonRecordItem): Promise<void> {
  const scope = archiveScope
  const request = ++personPreviewRequest
  const cacheRevision = previewCacheRevision
  const current = () =>
    scope === archiveScope && request === personPreviewRequest && canViewOriginal.value
  activePersonRecord.value = rec
  personPreviewUrl.value = ''
  personSliceUrl.value = ''
  personPreviewDetail.value = null
  personPreviewLoading.value = false
  if (!canViewOriginal.value || !rec.fileId) return
  personPreviewLoading.value = true
  try {
    const { detail, layout } = await pageWithLayout(rec.pageId)
    if (!current() || cacheRevision !== previewCacheRevision) return
    const turn = (detail.layoutMeta?.turn ?? detail.orientationReview?.turn ?? 0) as 0 | 1 | 2 | 3
    const cached = await authorizedImage(
      rec.pageId,
      rec.fileId,
      turn,
      layout,
      current,
      detail.layoutMeta?.angle ?? 0
    )
    if (!current() || !cached || cacheRevision !== previewCacheRevision) return
    let sliceUrl = ''
    if (rec.rowId && layout) {
      try {
        const img = await loadImage(cached.fullPageUrl)
        if (!current() || cacheRevision !== previewCacheRevision) return
        sliceUrl = buildPersonRowSliceDataUrl(img, layout, rec.rowId)
      } catch {
        // 切片画布不可用时回退整页原图
      }
    }
    if (!current()) return
    personPreviewDetail.value = detail
    personPreviewUrl.value = cached.fullPageUrl
    personSliceUrl.value = sliceUrl
    personPreviewMode.value = sliceUrl ? 'slice' : 'full'
  } catch (error) {
    if (current()) ElMessage.warning(error instanceof Error ? error.message : String(error))
  } finally {
    if (request === personPreviewRequest) personPreviewLoading.value = false
  }
}

function openArchiveMainTab(): void {
  activeTab.value = 'workspace'
  if (archiveViewMode.value === 'roster') {
    if (!rosterTable.value && rosterYear.value === 'all' && availableAllYears.value.length > 0) {
      rosterYear.value = availableAllYears.value[0]
    }
    void loadRosterTable()
  } else if (selectedBatchId.value) {
    void loadBatch(selectedBatchId.value)
  }
}

function switchArchiveViewMode(mode: 'roster' | 'pages'): void {
  archiveViewMode.value = mode
  if (mode === 'roster') {
    if (!rosterTable.value && rosterYear.value === 'all' && availableAllYears.value.length > 0) {
      rosterYear.value = availableAllYears.value[0]
    }
    void loadRosterTable()
  } else if (batches.value.length > 0) {
    void loadLibraryPages()
    const first = currentBatchSummary.value ?? pendingBatches.value[0] ?? batches.value[0]
    if (first) void loadBatch(first.batchId)
  }
}

function fmtRosterNum(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '--'
  return Number.isInteger(v) ? String(v) : v.toFixed(2)
}
const ARCHIVE_AUTO_UPLOAD_STORAGE_KEY = 'archive.autoUploadAfterOcr.v2'
const ARCHIVE_AUTO_UPLOAD_EVENT = 'archive-auto-upload-changed'
const autoUploadAfterOcr = ref(
  typeof window !== 'undefined' ? window.localStorage.getItem(ARCHIVE_AUTO_UPLOAD_STORAGE_KEY) === '1' : false
)
type IssueFilterKey = 'all' | 'page_error' | 'salary_check' | 'person_pending' | 'discarded' | 'duplicate_name' | 'suspected_void' | 'unmatched' | 'year_unconfirmed' | 'sync_failed' | 'arithmetic_mismatch' | 'standard_mismatch' | 'required_missing'
const issueFilter = ref<IssueFilterKey>('all')
const issueUserPickedFilter = ref(false)
const issueYear = ref<'all' | number>('all')
const issueChangeType = ref<'all' | ArchiveBatchChangeType>('all')
const issueKeyword = ref('')
const issueFocusedPageId = ref('')
const globalIssues = ref<ArchiveUiIssue[]>([])
const globalIssuesLoading = ref(false)
const globalIssuePages=ref<Record<string,ArchivePageSummary>>({})
const discardedSelected = ref<ArchivePageSummary[]>([])
const issueGroupMode=ref<"pages"|"issues">("pages")
const issueSelected = ref<ArchiveUiIssue[]>([])
const recomputeBusy = ref(false)
const syncFailures = ref<Record<string,{batchId:string; note:string; pageNo:number}>>({})
const autoBackupStatus = ref<'waiting'|'saved'|'failed'>('waiting')
const autoBackupError = ref('')
const autoSyncStatus = ref<'waiting'|'syncing'|'synced'|'failed'|'paused'>('paused')
let globalIssuesRequest = 0
function setIssueFilter(next: typeof issueFilter.value): void {
  issueUserPickedFilter.value = true
  issueFilter.value = next
}
function openIssuesTab(): void {
  activeTab.value = 'issues'
  if (!issueUserPickedFilter.value) {
    issueFilter.value = 'all'
  }
}
function focusIssuePage(pageId: string): void {
  issueFocusedPageId.value = pageId
  issueGroupMode.value = 'issues'
}
function clearFocusedIssuePage(): void {
  issueFocusedPageId.value = ''
  issueGroupMode.value = 'pages'
}
function readablePageTypeLabel(batchId: string | undefined, pageId: string): string {
  const b = batches.value.find((x) => x.batchId === batchId)
  const t = b?.pageTypes?.[pageId] || b?.changeType || ''
  const short = batchChangeTypeLabel(t, true)
  if (short) return short
  return b?.title ? b.title.slice(0, 12) : ''
}
function readablePageYearsLabel(batchId: string | undefined, pageId: string): string {
  const b = batches.value.find((x) => x.batchId === batchId)
  return (b?.pageYears?.[pageId] ?? [0]).map(yearText).join('、')
}
function isPersonPendingIssue(issue: Pick<ArchiveUiIssue, 'kind'>): boolean {
  return issue.kind === 'unmatched' || issue.kind === 'duplicate_name'
}
function isPageErrorIssue(issue: Pick<ArchiveUiIssue, 'kind'>): boolean {
  return issue.kind === 'unknown_layout' || issue.kind === 'unprocessed_page' || issue.kind === 'perspective_review_pending'
}
function isSalaryCheckIssue(issue: Pick<ArchiveUiIssue, 'kind'>): boolean {
  return ['arithmetic_mismatch', 'standard_mismatch', 'required_missing', 'suspected_void'].includes(issue.kind)
}
function isCoreIssue(issue: Pick<ArchiveUiIssue, 'kind'>): boolean {
  return !isPersonPendingIssue(issue)
}
const allIssueRows = computed<ArchiveUiIssue[]>(() => [
  ...globalIssues.value,
  ...(autoUploadAfterOcr.value
    ? Object.entries(syncFailures.value).map(([pageId,r])=>({
        ...r,pageId,kind:'sync_failed' as const,name:'自动同步',changeSummary:''
      }))
    : [])
])
const coreIssueCount = computed(() => allIssueRows.value.filter(isCoreIssue).length)
const discardedPages = computed<ArchivePageSummary[]>(() =>
  Object.values(globalIssuePages.value)
    .filter((p) => Boolean(p.discarded))
    .sort((a, b) => a.pageNo - b.pageNo)
)
const focusedIssuePageSummary = computed(() => {
  if (!issueFocusedPageId.value) return null
  const first = allIssueRows.value.find((i) => i.pageId === issueFocusedPageId.value)
  if (!first) return null
  return {
    pageId: first.pageId,
    pageNo: first.pageNo || globalIssuePages.value[first.pageId]?.pageNo || 0,
    batchId: first.batchId,
    count: visibleGlobalIssues.value.length
  }
})
const baseFilteredIssues = computed<ArchiveUiIssue[]>(() =>
  allIssueRows.value.filter((i) => {
    const batch = batches.value.find((b) => b.batchId === i.batchId)
    if (issueFocusedPageId.value && i.pageId !== issueFocusedPageId.value) return false
    if (issueYear.value !== 'all' && !(batch?.pageYears?.[i.pageId] ?? [batch?.archiveYear]).includes(issueYear.value)) return false
    if (issueChangeType.value !== 'all' && (batch?.pageTypes?.[i.pageId] || batch?.changeType) !== issueChangeType.value) return false
    const kw = issueKeyword.value.trim()
    if (kw && ![i.name, i.pageId, i.note, String(i.pageNo), readablePageTypeLabel(i.batchId, i.pageId)].some((v) => v.includes(kw))) {
      return false
    }
    return true
  })
)
const selectedIssuePages = computed(()=>Array.from(new Map(issueSelected.value.map(i=>[i.pageId,i])).values()))
const selectedActionableIssues = computed<ArchiveUiIssue[]>(() => {
  if (issueGroupMode.value === 'issues') return issueSelected.value
  const pageIds = new Set(selectedIssuePages.value.map(p => p.pageId))
  return visibleGlobalIssues.value.filter(i => pageIds.has(i.pageId))
})
const selectedUnmatchedIssues = computed(() => selectedActionableIssues.value.filter(i => i.kind === 'unmatched' && Boolean(i.rowId)))
const selectedSuspectedVoidIssues = computed(() => selectedActionableIssues.value.filter(i => i.kind === 'suspected_void' && Boolean(i.rowId)))
const suggestedNameFixIssues = computed(() => {
  const pool = selectedActionableIssues.value.length > 0 ? selectedActionableIssues.value : baseFilteredIssues.value
  return pool.filter(i => i.kind === 'unmatched' && Boolean(i.rowId) && Boolean(i.runId) && Boolean(i.suggestedNameCorrection))
})
const selectedIssueCount=computed(()=>selectedActionableIssues.value.length)
const visibleGlobalIssues = computed(()=>baseFilteredIssues.value.filter(i=>{
  if (issueFilter.value === 'all') return isCoreIssue(i)
  if (issueFilter.value === 'page_error') return isPageErrorIssue(i)
  if (issueFilter.value === 'salary_check') return isSalaryCheckIssue(i)
  if (issueFilter.value === 'person_pending') return isPersonPendingIssue(i)
  if (issueFilter.value === 'discarded') return false
  return i.kind === issueFilter.value
}))
const displayGlobalIssues=computed(()=>{
  if(issueGroupMode.value==='issues')return visibleGlobalIssues.value
  const groups=new Map<string,ArchiveUiIssue>()
  for(const item of visibleGlobalIssues.value)if(!groups.has(item.pageId) || item.kind==="year_unconfirmed")groups.set(item.pageId,item)
  return Array.from(groups.values())
})
function issueCountForPage(id:string){return visibleGlobalIssues.value.filter(i=>i.pageId===id).length}
watch([issueYear,issueChangeType,issueFilter,issueKeyword,issueGroupMode,issueFocusedPageId],()=>{issueSelected.value=[];discardedSelected.value=[]})
watch([issueYear,issueChangeType],()=>{ if (issueFocusedPageId.value) issueFocusedPageId.value = '' })
watch(
  () => [allIssueRows.value.length] as const,
  () => {
    if (issueFocusedPageId.value && !allIssueRows.value.some((i) => i.pageId === issueFocusedPageId.value)) {
      issueFocusedPageId.value = ''
      issueGroupMode.value = 'pages'
    }
  },
  { flush: 'sync' }
)
function issueTotal(kind:string) {
  return allIssueRows.value.filter(i=>{
    if (kind === 'all') return isCoreIssue(i)
    if (kind === 'page_error') return isPageErrorIssue(i)
    if (kind === 'salary_check') return isSalaryCheckIssue(i)
    if (kind === 'person_pending') return isPersonPendingIssue(i)
    return i.kind===kind
  }).length
}
async function recomputeArchiveRulesAction(pageIds?: string[]): Promise<void> {
  if (!canReview.value || recomputeBusy.value || issueActionBusy.value || ocrRunning.value || batchOcrRunning.value) return
  if (typeof window.salaryApi.payrollArchive.recomputeRules !== 'function') return
  const scope = archiveScope
  const targets = pageIds?.filter(Boolean)
  recomputeBusy.value = true
  issueActionBusy.value = true
  try {
    const res = await window.salaryApi.payrollArchive.recomputeRules(
      targets && targets.length > 0 ? { pageIds: targets } : undefined
    )
    if (scope !== archiveScope || !hasPerm('archive.view')) return
    previewCacheRevision += 1
    pageSliceCache.clear()
    closeSlicePreview()
    const parts = [
      `处理 ${res.recomputedPages} 页`,
      res.newlyVerifiedPages > 0 ? `新通过表头验证 ${res.newlyVerifiedPages} 页` : '',
      res.updatedRevisionRows > 0 ? `自动核验更新 ${res.updatedRevisionRows} 行` : '',
      res.restoredRevisionRows > 0 ? `恢复原值 ${res.restoredRevisionRows} 行` : '',
      `就绪 ${res.matchedReadyRows} 条`,
      res.skippedManualRows > 0 ? `保留人工修改 ${res.skippedManualRows} 条` : ''
    ].filter(Boolean)
    ElMessage[res.failedPages.length ? 'warning' : 'success'](
      `规则重算完成（未重跑 OCR）：${parts.join('，')}${res.failedPages.length ? `；失败 ${res.failedPages.length} 页` : ''}`
    )
    await refreshAll()
  } catch (error) {
    if (scope === archiveScope) ElMessage.error(error instanceof Error ? error.message : String(error))
  } finally {
    recomputeBusy.value = false
    issueActionBusy.value = false
    scheduleAutomaticArchiveCycle()
  }
}
function handleIssueRowCommand(row: ArchiveUiIssue, cmd: string): void {
  if (cmd === 'open-page') {
    void jumpToArchiveRow(row.batchId || selectedBatchId.value, row.pageId, row.rowId || '')
  } else if (cmd === 'year') {
    void editIssuePageYear(row)
  } else if (cmd === 'recompute') {
    void recomputeArchiveRulesAction([row.pageId])
  } else if (cmd === 'ocr') {
    void runOcrForIssuePage(row)
  } else if (cmd === 'rematch') {
    void rematchIssuePage(row)
  } else if (cmd === 'discard') {
    void discardArchivePagesAction([row.pageId])
  }
}

async function discardArchivePagesAction(pageIds: string[]): Promise<void> {
  const ids = [...new Set(pageIds.filter(Boolean))]
  if (!ids.length || issueActionBusy.value) return
  try {
    await ElMessageBox.confirm(
      `将选中的 ${ids.length} 张图片移入「弃用档案」？移入后不再计入待办，可在弃用档案中决定删除或恢复。`,
      '移入弃用档案',
      { type: 'warning', confirmButtonText: '移入弃用', cancelButtonText: '取消' }
    )
  } catch { return }
  issueActionBusy.value = true
  try {
    const res = await window.salaryApi.payrollArchive.setPagesDiscarded({ pageIds: ids, discarded: true, reason: '手动移入弃用档案' })
    ElMessage.success(`已将 ${res.updatedCount} 张图片移入弃用档案`)
    await refreshAll()
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : String(err))
  } finally {
    issueActionBusy.value = false
  }
}

async function restoreDiscardedPagesAction(targets: ArchivePageSummary[], runOcrAfter = false): Promise<void> {
  const ids = [...new Set(targets.map((p) => p.pageId).filter(Boolean))]
  if (!ids.length || issueActionBusy.value) return
  issueActionBusy.value = true
  try {
    await window.salaryApi.payrollArchive.setPagesDiscarded({ pageIds: ids, discarded: false })
    if (runOcrAfter && ocrStatus.value?.available) {
      let ok = 0
      let fail = 0
      let idx = 0
      const workers = Array.from({ length: Math.min(3, ids.length) }, async () => {
        for (;;) {
          const cur = idx++
          if (cur >= ids.length) return
          try {
            await window.salaryApi.payrollArchive.runPageOcr(ids[cur])
            ok += 1
          } catch {
            fail += 1
          }
        }
      })
      await Promise.all(workers)
      ElMessage[fail ? 'warning' : 'success'](`已移回并重新识别：${ok} 张成功${fail ? `，${fail} 张失败` : ''}`)
    } else {
      ElMessage.success(`已将 ${ids.length} 张图片移回待办`)
    }
    discardedSelected.value = []
    await refreshAll()
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : String(err))
  } finally {
    issueActionBusy.value = false
  }
}

// 方案 A（逻辑弃用与恢复）：保留数据库不可篡改保护，收起物理删除入口。
async function loadGlobalIssues(reuseSelected=false):Promise<void>{
  if(!hasPerm('archive.view')) return
  const req=++globalIssuesRequest, scope=archiveScope
  globalIssuesLoading.value=true
  const current=()=>req===globalIssuesRequest && scope===archiveScope && hasPerm('archive.view')
  try{
    const list=batches.value.slice()
    const result:ArchiveUiIssue[]=[]
    const index:Record<string,ArchivePageSummary>={}
    for(const b of list){
      const [state,batchPages]=reuseSelected && selectedBatchId.value===b.batchId && batchPublishState.value
        ? [batchPublishState.value,pages.value] : await Promise.all([
        window.salaryApi.payrollArchive.getBatchPublishState(b.batchId),window.salaryApi.payrollArchive.listPages(b.batchId)
      ])
      if(!current()) return
      for(const p of batchPages)index[p.pageId]=p
      result.push(...state.issues.map(i=>({...i,batchId:b.batchId})))
      for(const page of batchPages) {
        if(!page.discarded && page.runCount>0 && b.pageYears?.[page.pageId]?.includes(0)) result.push({
          batchId:b.batchId,pageId:page.pageId,pageNo:page.pageNo,kind:'year_unconfirmed',
          name:'整张图片',changeSummary:'',note:'归属年份待确认'
        })
      }
    }
    if(current()){globalIssues.value=result;globalIssuePages.value=index;issueSelected.value=[]}
  }catch(err){ if(current()) ElMessage.warning('待办刷新失败：'+(err instanceof Error?err.message:String(err))) }
  finally{if(req===globalIssuesRequest)globalIssuesLoading.value=false}
}
async function ensureIssueBatch(issue:ArchiveUiIssue):Promise<boolean>{
  if(!props.active || activeTab.value!=='issues' || !hasPerm('archive.view')) return false
  const scope=archiveScope,batch=issue.batchId || selectedBatchId.value
  if(batch && batch!==selectedBatchId.value) await loadBatch(batch)
  return scope===archiveScope && props.active && activeTab.value==='issues' && selectedBatchId.value===batch
}
async function bulkIssuePages(kind:'ocr'|'match'|'year'){
  const selected=selectedIssuePages.value.slice(),scope=archiveScope
  if(!selected.length || issueActionBusy.value || ocrRunning.value || batchOcrRunning.value) return
  const allowed=()=>props.active && activeTab.value==='issues' && archiveScope===scope &&
    (kind==='ocr'?canCollect.value:canReview.value)
  if(!allowed())return
  let year:number|undefined
  try{
    if(kind==='year'){
      const result=await ElMessageBox.prompt('将修改选中的 '+selected.length+' 张整页图片归属年份，不修改实际工资及起薪日期。','批量修改归属年份',{
        inputPattern:/^(19[9][0-9]|20[0-9]{2})$/,inputErrorMessage:'请输入 1990 至 2099 年份',inputValue:String(new Date().getFullYear())
      })
      year=Number(result.value)
    }else if(kind==='ocr'){
      await ElMessageBox.confirm('重新识别选中的 '+selected.length+' 张图片？旧识别及人工复核记录保留，新结果重新匹配。','批量重新识别',{type:'warning'})
    }
  }catch{return}
  if(!allowed())return
  issueActionBusy.value=true
  let completed=0,failed=0
  try {
    if (kind === 'ocr') {
      let cursor = 0
      const concurrency = Math.min(3, selected.length)
      await Promise.all(Array.from({ length: concurrency }, async () => {
        for (;;) {
          if (!allowed()) return
          const i = cursor++
          if (i >= selected.length) return
          const item = selected[i]
          batchMatchProgress.value = '正在处理 ' + (completed + failed + 1) + ' / ' + selected.length + ' 张'
          try {
            await window.salaryApi.payrollArchive.runPageOcr(item.pageId)
            invalidateRowPreview(item.pageId)
            completed++
          } catch {
            failed++
          }
        }
      }))
    } else {
      for(const item of selected){
        if(!allowed())break
        batchMatchProgress.value='正在处理 '+(completed+failed+1)+' / '+selected.length+' 张'
        try{
          if(kind==='match') await window.salaryApi.payrollArchive.autoMatchPage(item.pageId)
          else await window.salaryApi.payrollArchive.updatePageYear({pageId:item.pageId,archiveYear:year!})
          invalidateRowPreview(item.pageId);completed++
        }catch{failed++}
      }
    }
    if(allowed()){
      ElMessage[failed?'warning':'success']('处理完成：'+completed+' 张成功，'+failed+' 张失败')
      await refreshAll()
    }
  }finally{issueActionBusy.value=false;batchMatchProgress.value='';scheduleAutomaticArchiveCycle()}
}

async function bulkSkipSelected(kind: 'unmatched' | 'suspected_void'): Promise<void> {
  const suspected = kind === 'suspected_void'
  const targets = (suspected ? selectedSuspectedVoidIssues : selectedUnmatchedIssues).value.slice()
  const label = suspected ? '疑似划掉' : '未匹配'
  const scope = archiveScope
  if (!targets.length || issueActionBusy.value || !canReview.value) return
  const allowed = () => props.active && activeTab.value === 'issues' && archiveScope === scope && canReview.value
  const preview = targets.slice(0, 6).map(i => i.name || `第${(i.rowIndex ?? 0) + 1}行`).join('、')
  try {
    await ElMessageBox.confirm(
      `将选中的 ${targets.length} 条${label}记录（${preview}${targets.length > 6 ? ' 等' : ''}）标记为「仅本地留档」（发布时自动跳过，不公开给教师）？`,
      `批量跳过${label}记录`,
      { type: 'warning', confirmButtonText: '确认批量跳过', cancelButtonText: '取消' }
    )
  } catch { return }
  if (!allowed() || issueActionBusy.value) return
  issueActionBusy.value = true
  let completed = 0, failed = 0
  try {
    for (const item of targets) {
      if (!allowed() || !item.rowId) break
      batchMatchProgress.value = `正在跳过 ${completed + failed + 1} / ${targets.length} 条`
      try {
        await window.salaryApi.payrollArchive.setRowLocalOnly({ pageId: item.pageId, rowId: item.rowId, localOnly: true })
        invalidateRowPreview(item.pageId)
        completed++
      } catch {
        failed++
      }
    }
    if (allowed()) {
      ElMessage[failed ? 'warning' : 'success'](`批量跳过完成：${completed} 条成功${failed ? `，${failed} 条失败` : ''}`)
      await refreshAll()
    }
  } finally {
    issueActionBusy.value = false
    batchMatchProgress.value = ''
    scheduleAutomaticArchiveCycle()
  }
}

async function bulkDismissSelectedSuspectedVoid(): Promise<void> {
  const targets = selectedSuspectedVoidIssues.value.slice()
  const scope = archiveScope
  if (!targets.length || issueActionBusy.value || !canReview.value) return
  const allowed = () => props.active && activeTab.value === 'issues' && archiveScope === scope && canReview.value
  const preview = targets.slice(0, 6).map(i => i.name || `第${(i.rowIndex ?? 0) + 1}行`).join('、')
  try {
    await ElMessageBox.confirm(
      `将选中的 ${targets.length} 条疑似划掉记录（${preview}${targets.length > 6 ? ' 等' : ''}）批量确认「保留有效」并自动重新匹配？`,
      '批量保留疑似划掉',
      { type: 'warning', confirmButtonText: '确认保留有效', cancelButtonText: '取消' }
    )
  } catch { return }
  if (!allowed()) return
  issueActionBusy.value = true
  let completed = 0, failed = 0
  try {
    for (const item of targets) {
      if (!allowed() || !item.rowId) break
      batchMatchProgress.value = `正在保留 ${completed + failed + 1} / ${targets.length} 条`
      try {
        await window.salaryApi.payrollArchive.dismissSuspectedVoid({ pageId: item.pageId, rowId: item.rowId })
        invalidateRowPreview(item.pageId)
        completed++
      } catch {
        failed++
      }
    }
    if (allowed()) {
      ElMessage[failed ? 'warning' : 'success'](`批量保留完成：${completed} 条成功${failed ? `，${failed} 条失败` : ''}`)
      await refreshAll()
    }
  } finally {
    issueActionBusy.value = false
    batchMatchProgress.value = ''
    scheduleAutomaticArchiveCycle()
  }
}

async function applySingleSuggestedIssueCorrection(item: ArchiveUiIssue): Promise<boolean> {
  const corr = item.suggestedNameCorrection
  if (!corr || !item.rowId || !item.runId) return false
  const detail = await window.salaryApi.payrollArchive.getPageDetail(item.pageId)
  const row = detail.rows.find(r => r.rowId === item.rowId && r.runId === item.runId)
  if (!row) return false
  const norm = (s: string) => String(s ?? '').replace(/[\s\u3000·•.]/g, '').trim()
  const reviewedCells = [...(row.latestRevision?.reviewedCells ?? row.rawCells)]
  const headings = detail.layoutMeta?.headings ?? []
  const nameColIdx = headings.findIndex(h => /^姓名$/.test(String(h ?? '').replace(/\s+/g, '')))
  const idx = (nameColIdx >= 0 && nameColIdx < reviewedCells.length && norm(reviewedCells[nameColIdx]) === norm(corr.wrongName))
    ? nameColIdx
    : reviewedCells.findIndex(cell => norm(cell) === norm(corr.wrongName))
  if (idx >= 0) {
    reviewedCells[idx] = corr.targetName
    const updated = await window.salaryApi.payrollArchive.fixRowAndRematch({
      pageId: item.pageId, rowId: item.rowId, runId: item.runId, reviewedCells
    })
    const refreshed = updated.rows.find(r => r.rowId === item.rowId && r.runId === item.runId)
    if (!refreshed || !corr.teacherKey || refreshed.matchStatus === 'ready') return true
  }
  if (!corr.teacherKey) return false
  await window.salaryApi.payrollArchive.assignRowTeacher({
    pageId: item.pageId, rowId: item.rowId, runId: item.runId, teacherKey: corr.teacherKey
  })
  return true
}

async function acceptIssueSuggestedName(issue: ArchiveUiIssue): Promise<void> {
  if (!canReview.value || issueActionBusy.value || !issue.suggestedNameCorrection) return
  const scope = archiveScope
  const allowed = () => props.active && activeTab.value === 'issues' && archiveScope === scope && canReview.value
  issueActionBusy.value = true
  try {
    const ok = await applySingleSuggestedIssueCorrection(issue)
    invalidateRowPreview(issue.pageId)
    if (allowed()) {
      closeProcessedIssuePreview(issue.pageId)
      if (ok) ElMessage.success(`已采纳历史纠错「${issue.suggestedNameCorrection.targetName}」并重新匹配`)
      else ElMessage.warning('未能应用该错名建议，请打开明细核对')
      await refreshAll()
    }
  } catch (error) {
    if (allowed()) ElMessage.error(error instanceof Error ? error.message : String(error))
  } finally {
    issueActionBusy.value = false
    scheduleAutomaticArchiveCycle()
  }
}

async function bulkApplySuggestedNameIssues(): Promise<void> {
  const targets = suggestedNameFixIssues.value.slice()
  const scope = archiveScope
  if (!targets.length || issueActionBusy.value || !canReview.value) return
  const allowed = () => props.active && activeTab.value === 'issues' && archiveScope === scope && canReview.value
  const preview = targets.slice(0, 6).map(i => `${i.suggestedNameCorrection?.wrongName} → ${i.suggestedNameCorrection?.targetName}`).join('、')
  try {
    await ElMessageBox.confirm(
      `将一键采纳 ${targets.length} 条历史错名建议（${preview}${targets.length > 6 ? ' 等' : ''}）并自动重新匹配？`,
      '一键采纳历史错名建议',
      { type: 'warning', confirmButtonText: '确认采纳', cancelButtonText: '取消' }
    )
  } catch { return }
  if (!allowed()) return
  issueActionBusy.value = true
  let completed = 0, failed = 0
  try {
    for (const item of targets) {
      if (!allowed()) break
      batchMatchProgress.value = `正在采纳错名 ${completed + failed + 1} / ${targets.length} 条`
      try {
        const ok = await applySingleSuggestedIssueCorrection(item)
        invalidateRowPreview(item.pageId)
        if (ok) completed++
        else failed++
      } catch {
        failed++
      }
    }
    if (allowed()) {
      ElMessage[failed ? 'warning' : 'success'](`历史错名采纳完成：${completed} 条成功${failed ? `，${failed} 条待核对` : ''}`)
      await refreshAll()
    }
  } finally {
    issueActionBusy.value = false
    batchMatchProgress.value = ''
    scheduleAutomaticArchiveCycle()
  }
}

const batchDirtySincePublish = ref(false)
const issueActionBusy = ref(false)
const showNonMainRows = ref(false)
const previewMode = ref<'mask' | 'original'>('original')
const loading = ref(false)
const overview = ref<ArchiveOverview | null>(null)
const watcherStatus = ref<ArchiveImportWatcherStatus | null>(null)
const watcherBusy = ref(false)
const ocrStatus = ref<ArchiveOcrEngineStatus | null>(null)
const hubStatus = ref<ArchiveHubConnectionConfig | null>(null)

const batches = ref<ArchiveBatchSummary[]>([])
const selectedYearFilter = ref<'all' | number>('all')
const selectedBatchId = ref('')
const completedExpanded = ref(false)
const archiveRuntimeNotices = ref<ExcelImportLog[]>([])
const pageYearDialogVisible = ref(false)
const pageYearSaving = ref(false)
const pageYearForm = ref<{ pageId: string; batchId: string; year: number | undefined; scope: number }>(
  { pageId: '', batchId: '', year: undefined, scope: 0 }
)
const batchMetaDialogVisible = ref(false)
const batchMetaSaving = ref(false)
const batchMetaForm = ref<{
  batchId: string
  archiveYear: number
  changeType: ArchiveBatchChangeType | ''
  title: string
}>({
  batchId: '',
  archiveYear: new Date().getFullYear(),
  changeType: '',
  title: ''
})

const BATCH_CHANGE_TYPE_OPTIONS: Array<{ value: ArchiveBatchChangeType | ''; label: string; shortLabel: string }> = [
  { value: '', label: '未分类', shortLabel: '' },
  { value: 'salary_standard', label: '调整工资标准', shortLabel: '调标' },
  { value: 'grade_promotion', label: '正常晋升薪级', shortLabel: '晋薪' },
  { value: 'post_appointment', label: '岗位聘任变动', shortLabel: '聘任' },
  { value: 'probation_regular', label: '转正定级', shortLabel: '转正' },
  { value: 'other', label: '其他变动', shortLabel: '其他' }
]

function batchChangeTypeLabel(type?: ArchiveBatchChangeType | '', short = false): string {
  if (!type) return ''
  const item = BATCH_CHANGE_TYPE_OPTIONS.find((o) => o.value === type)
  if (!item) return ''
  return short ? item.shortLabel : item.label
}

function isBatchCompleted(batch: ArchiveBatchSummary): boolean {
  return batch.pageCount > 0 && batch.recognizedPageCount >= batch.pageCount
}

const pendingBatches = computed<ArchiveBatchSummary[]>(() =>
  batches.value.filter((b) => !isBatchCompleted(b))
)

const completedBatches = computed<ArchiveBatchSummary[]>(() =>
  batches.value.filter((b) => isBatchCompleted(b))
)

const availableCompletedYears = computed<number[]>(() => {
  const set = new Set<number>()
  for (const b of completedBatches.value) {
    batchYears(b).forEach(y => set.add(y))
  }
  return Array.from(set).sort((a, b) => b - a)
})

const filteredCompletedBatches = computed<ArchiveBatchSummary[]>(() => {
  if (selectedYearFilter.value === 'all') return completedBatches.value
  return completedBatches.value.filter((b) => batchYears(b).includes(Number(selectedYearFilter.value)))
})

const currentBatchSummary = computed<ArchiveBatchSummary | null>(
  () => batches.value.find((b) => b.batchId === selectedBatchId.value) ?? null
)

const currentBatchIsCompleted = computed<boolean>(() =>
  Boolean(currentBatchSummary.value && isBatchCompleted(currentBatchSummary.value))
)

function clearSelectedBatch(): void {
  batchRequest += 1
  pageRequest += 1
  selectedBatchId.value = ''
  batchPublishState.value = null
  batchDirtySincePublish.value = false
  pages.value = []
  selectedPageId.value = ''
  pageDetail.value = null
  maskLayout.value = null
  originalPreview.value = null
  orientedOriginalUrl.value = ''
  originalLoading.value = false
}

const archiveStatusNotices = computed<ExcelImportLog[]>(() => {
  const list: ExcelImportLog[] = []
  const now = new Date().toISOString()
  const hub = hubStatus.value
  if (autoUploadAfterOcr.value && autoSyncStatus.value === 'failed' && hub) {
    if (!hub.loggedIn) {
      list.push({
        fileName: '工资档案 · 服务中台',
        worksheetName: '工作流',
        ok: false,
        importedRows: 0,
        message: '服务中台未连接，请检查本机授权及单位设置中的 6 位财政编码',
        createdAt: now
      })
    } else if (!hub.platformEnabled || !hub.schoolEnabled) {
      list.push({
        fileName: '工资档案 · 服务中台',
        worksheetName: '工作流',
        ok: false,
        importedRows: 0,
        message: `服务中台档案查验开关未开启（${hub.schoolName || hub.financeCode}）`,
        createdAt: now
      })
    }
  }
  const watcher = watcherStatus.value
  if (watcher) {
    const failedWatchLog = watcher.recentLogs.find((l) => l.status === 'failed')
    if (failedWatchLog) {
      list.push({
        fileName: `工资档案 · ${failedWatchLog.fileName || '自动监听'}`,
        worksheetName: '工作流',
        ok: false,
        importedRows: 0,
        message: `自动监听识别失败：${failedWatchLog.message || '请查看失败目录'}`,
        createdAt: failedWatchLog.createdAt || now
      })
    }
    if (!watcher.running) {
      list.push({
        fileName: '工资档案 · 自动监听',
        worksheetName: '工作流',
        ok: false,
        importedRows: 0,
        message: watcher.enabled
          ? '工资档案自动监听服务未运行，请检查数据导入目录'
          : '工资档案自动监听已暂停（可在「工资档案 → 原件备份」重新开启）',
        createdAt: now
      })
    }
  }
  if (ocrStatus.value && !ocrStatus.value.available) {
    list.push({
      fileName: '工资档案 · 离线识别',
      worksheetName: '工作流',
      ok: false,
      importedRows: 0,
      message: ocrStatus.value.message || '离线 OCR 识别引擎未就绪，暂无法自动识别扫描件',
      createdAt: now
    })
  }
  return [...archiveRuntimeNotices.value, ...list]
})

function pushArchiveRuntimeWarning(fileName: string, message: string): void {
  const entry: ExcelImportLog = {
    fileName,
    worksheetName: '工作流',
    ok: false,
    importedRows: 0,
    message,
    createdAt: new Date().toISOString()
  }
  archiveRuntimeNotices.value = [
    entry,
    ...archiveRuntimeNotices.value.filter((item) => item.fileName !== fileName)
  ].slice(0, 6)
}

function clearArchiveRuntimeWarning(fileName: string): void {
  archiveRuntimeNotices.value = archiveRuntimeNotices.value.filter((item) => item.fileName !== fileName)
}

function openPageYearDialog(pageId: string, batchId: string): void {
  if (!canReview.value || !pageId || pageYearSaving.value) return
  const batch = batches.value.find(b => b.batchId === batchId)
  if (!batch) return
  const years = batch.pageYears?.[pageId] ?? []
  pageYearForm.value = { pageId, batchId, year: batch.pageYearOverrides?.[pageId] ??
    (years.length === 1 && years[0] ? years[0] : undefined), scope: archiveScope }
  pageYearDialogVisible.value = true
}

async function savePageYear(reset = false): Promise<void> {
  const target = { ...pageYearForm.value }
  if (!canReview.value || !target.pageId || target.scope !== archiveScope || pageYearSaving.value) return
  if (!reset && (!Number.isInteger(target.year) || target.year! < 1990 || target.year! > 2099)) {
    ElMessage.warning('请选择 1990 至 2099 之间的归属年份')
    return
  }
  pageYearSaving.value = true
  try {
    await window.salaryApi.payrollArchive.updatePageYear({ pageId: target.pageId, archiveYear: reset ? null : target.year! })
    if (target.scope !== archiveScope || !canReview.value) return
    if (target.batchId === selectedBatchId.value) markEditedIfPublished()
    pageYearDialogVisible.value = false
    // 旧年份筛选不再阻挡刚调整的页面；连续明细继续保持原查询，提示新归属。
    if (target.batchId === selectedBatchId.value) selectedYearFilter.value = 'all'
    ElMessage.success(reset ? '已恢复自动归属' : '整张图片及人员档案已归属 ' + target.year + ' 年')
    await refreshAll()
    if(activeTab.value==='person')await searchPersonArchiveAction()
    scheduleAutomaticArchiveCycle()
    if (target.batchId === selectedBatchId.value) markEditedIfPublished()
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : String(error))
  } finally {
    pageYearSaving.value = false
  }
}

function openBatchMetaDialog(): void {
  const cur = currentBatchSummary.value
  if (!cur) return
  batchMetaForm.value = {
    batchId: cur.batchId,
    archiveYear: cur.archiveYear,
    changeType: cur.changeType ?? '',
    title: cur.title || cur.batchId
  }
  batchMetaDialogVisible.value = true
}

async function saveBatchMetaDialog(): Promise<void> {
  if (!batchMetaForm.value.batchId) return
  const year = Number(batchMetaForm.value.archiveYear)
  if (!Number.isInteger(year) || year < 1990 || year > 2099) {
    ElMessage.warning('请输入 1990 至 2099 之间的有效年度')
    return
  }
  batchMetaSaving.value = true
  try {
    await window.salaryApi.payrollArchive.updateBatchMeta({
      batchId: String(batchMetaForm.value.batchId),
      archiveYear: year,
      changeType: (batchMetaForm.value.changeType || '') as ArchiveBatchChangeType | '',
      title: String(batchMetaForm.value.title ?? '').trim()
    })
    markEditedIfPublished()
    batchMetaDialogVisible.value = false
    if (selectedYearFilter.value !== 'all' && selectedYearFilter.value !== year) {
      selectedYearFilter.value = year
    }
    ElMessage.success('批次年度与标题已更新')
    await refreshAll()
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : String(error))
  } finally {
    batchMetaSaving.value = false
  }
}

watch(activeTab, tab => {
  if (tab === 'issues') void loadGlobalIssues()
})
watch([rosterYear,rosterChangeType,rosterBatchId,rosterKeyword],()=>{ rosterPage.value=1 }, { flush: 'sync' })
watch(selectedYearFilter, (year) => {
  if (year === 'all') return
  const list = filteredCompletedBatches.value
  if (selectedBatchId.value && currentBatchIsCompleted.value && list.length > 0 && !list.some((b) => b.batchId === selectedBatchId.value)) {
    void loadBatch(list[0].batchId)
  } else if (currentBatchIsCompleted.value && !visibleArchivePages.value.some(p=>p.pageId === selectedPageId.value)) {
    const page = visibleArchivePages.value[0]
    if (page) void loadPageDetail(page.pageId)
    else clearSelectedBatch()
  }
})
const batchPublishState = ref<ArchiveBatchPublishState | null>(null)
const pages = ref<ArchivePageSummary[]>([])
const libraryPages=ref<ArchivePageSummary[]>([])
const libraryYear=ref<'all'|number>('all')
const libraryType=ref<'all'|ArchiveBatchChangeType>('all')
const libraryPageLoading=ref(false)
let libraryRequest=0
const libraryFiltered=computed(()=>libraryPages.value.filter(p=>{
  if (p.discarded) return false
  const b=batches.value.find(i=>i.batchId===p.batchId)
  return (libraryYear.value==='all' || (b?.pageYears?.[p.pageId]??[b?.archiveYear]).includes(libraryYear.value)) &&
    (libraryType.value==='all' || (b?.pageTypes?.[p.pageId]||b?.changeType)===libraryType.value)
}))
async function loadLibraryPages(){
  const scope=archiveScope,req=++libraryRequest
  libraryPageLoading.value=true
  try{
    const result:ArchivePageSummary[]=[]
    for(const batch of batches.value){result.push(...(await window.salaryApi.payrollArchive.listPages(batch.batchId)).map(p=>({...p,batchId:batch.batchId})))
      if(scope!==archiveScope || req!==libraryRequest || !hasPerm('archive.view'))return}
    libraryPages.value=result
  }finally{if(req===libraryRequest)libraryPageLoading.value=false}
}
async function openLibraryPage(p:ArchivePageSummary){
  const scope=archiveScope
  if(!hasPerm('archive.view') || !props.active)return
  selectedYearFilter.value='all'
  if(selectedBatchId.value!==p.batchId){selectedPageId.value=p.pageId;await loadBatch(p.batchId)}
  else await loadPageDetail(p.pageId)
  if(scope!==archiveScope)return
}
const visibleArchivePages = computed(() => {
  const selected = selectedYearFilter.value
  const byPage = currentBatchSummary.value?.pageYears
  if (selected === 'all' || !byPage || !currentBatchIsCompleted.value) return pages.value
  return pages.value.filter(p => byPage[p.pageId]?.includes(selected))
})
const selectedPageId = ref('')
const pageDetail = ref<ArchivePageDetail | null>(null)
const maskLayout = ref<ArchivePageWhitelistMaskLayout | null>(null)
const teachers = ref<ArchiveTeacherCandidate[]>([])

const importBatchId = ref('')
const isDraggingFiles = ref(false)
const lastImportResult = ref<ArchiveBatchImportResult | null>(null)
const importProgressVisible=ref(false)
const batchOcrRunning = ref(false)
const lastBatchOcrResult = ref<ArchiveBatchOcrResult | null>(null)
const batchMatching = ref(false)
const batchMatchProgress = ref('')
const ocrRunning = ref(false)
const publishBusy = ref(false)
const hubSyncProgress = ref('')
const autoUploading = ref(false)
const hubDialogVisible = ref(false)
const hubConnecting = ref(false)
const hubFinanceCodeInput = ref('')

watch(autoUploadAfterOcr, (val) => {
  try {
    window.localStorage.setItem(ARCHIVE_AUTO_UPLOAD_STORAGE_KEY, val ? '1' : '0')
    window.dispatchEvent(new CustomEvent(ARCHIVE_AUTO_UPLOAD_EVENT, { detail: val }))
  } catch {
    // ignore storage errors
  }
  if (!val) {
    syncFailures.value = {}
    autoSyncStatus.value = 'paused'
    hubSyncProgress.value = ''
    clearArchiveRuntimeWarning('工资档案 · 自动同步')
    clearArchiveRuntimeWarning('工资档案 · 中台上传')
    if (issueFilter.value === 'sync_failed') issueFilter.value = 'all'
  } else {
    scheduleAutomaticArchiveCycle()
  }
})

function onExternalAutoUploadSettingChanged(event: Event): void {
  const custom = event as CustomEvent<boolean>
  if (typeof custom.detail === 'boolean' && autoUploadAfterOcr.value !== custom.detail) {
    autoUploadAfterOcr.value = custom.detail
    scheduleAutomaticArchiveCycle()
  }
}

const originalPreview = ref<ArchiveOriginalPreview | null>(null)
const orientedOriginalUrl = ref('')
const previewTurn = ref<0 | 1 | 2 | 3>(0)
const rotatingPreview = ref(false)
const originalLoading = ref(false)
const originalZoomOpen = ref(false)
const activeRowId = ref('')
const maskCanvasRef = ref<HTMLCanvasElement | null>(null)
const maskPreviewError = ref('')

const baseTurn = computed<0 | 1 | 2 | 3>(() => {
  const t = pageDetail.value?.layoutMeta?.turn
  return t === 1 || t === 2 || t === 3 ? t : 0
})
const hasPendingRotation = computed(() => Boolean(originalPreview.value) && previewTurn.value !== baseTurn.value)

// 改错字重配弹窗
const fixDialogVisible = ref(false)
const fixTargetRow = ref<ArchiveRowDetail | null>(null)
const fixPageId = ref('')
const fixBatchId = ref('')
const fixScope = ref(0)
const fixHeadings = ref<string[]>([])
const fixNameIndex = ref(-1)
const fixCells = ref<string[]>([])
const fixSaving = ref(false)

// 手工选人弹窗（查无此人 / 重名更换）
const assignDialogVisible = ref(false)
const assignTargetRow = ref<ArchiveRowDetail | null>(null)
const assignKeyword = ref('')
const assignSaving = ref(false)

// 只读历史工资极简联查弹窗
const historyDialogVisible = ref(false)
const historyMatchLoading = ref(false)
const historyMatchReport = ref<ArchivePersonHistoryMatchReport | null>(null)

// Tab 2: 原件与离线备份
const auditSummary = ref<ArchiveAuditSummary | null>(null)
const backupBusy = ref(false)
const advancedArchiveVisible=ref(false)

let pollTimer: number | null = null

const latestRunId = computed(() => {
  const runs = pageDetail.value?.runs ?? []
  return runs.length ? runs[runs.length - 1].runId : ''
})

const currentRunRows = computed<ArchiveRowDetail[]>(() => {
  const rows = pageDetail.value?.rows ?? []
  if (!latestRunId.value) return rows
  return rows.filter((r) => r.runId === latestRunId.value)
})

const visibleRunRows = computed<ArchiveRowDetail[]>(() => {
  if (showNonMainRows.value) return currentRunRows.value
  return currentRunRows.value.filter((r) => r.matchStatus !== 'non_main')
})

const hiddenNonMainCount = computed(() =>
  currentRunRows.value.filter((r) => r.matchStatus === 'non_main').length
)

const currentPageNo = computed(() => pages.value.find((p) => p.pageId === selectedPageId.value)?.pageNo ?? null)

function conciseRowNote(row: ArchiveRowDetail): string {
  const rawNote = String(row.matchNote ?? '')
  const inheritMatch = /^(姓名沿用[^·]+)/.exec(rawNote)
  const inheritPrefix = inheritMatch ? `${inheritMatch[1].trim()} · ` : ''
  switch (row.matchStatus) {
    case 'ready':
      return inheritMatch ? inheritMatch[1].trim() : ''
    case 'unmatched':
      if (row.suggestedNameCorrection) {
        return `${inheritPrefix}曾纠错「${row.suggestedNameCorrection.wrongName}」→「${row.suggestedNameCorrection.targetName}」，请确认自动更新`
      }
      return `${inheritPrefix}不在工资库（发布自动跳过）`
    case 'suspected_void':
      return `${inheritPrefix}疑似纸面划掉，请确认`
    case 'duplicate_name':
      return `${inheritPrefix}全校重名，请点选：`
    case 'local_only':
      return '已跳过（仅本地留档）'
    case 'voided':
      return row.voidReason || '已标作废'
    default:
      return rawNote
  }
}

function handleBatchCommand(command: string): void {
  if(command==='resume'){void confirmPublishBatch();return}
  if (command === 'batch-ocr') void runBatchOcr(true)
  else if (command === 'batch-match') void autoMatchEntireBatch()
  else if (command === 'export-pkg') void exportPublishPackage()
  else if (command === 'recall') void recallCurrentBatch()
}

const unmatchedRowsOnPage = computed(() =>
  currentRunRows.value.filter((r) => r.matchStatus === 'unmatched')
)

const suggestedNameFixRowsOnPage = computed(() =>
  currentRunRows.value.filter((r) => r.matchStatus === 'unmatched' && Boolean(r.suggestedNameCorrection))
)

const yearIssues = computed<ArchiveUiIssue[]>(() => {
  const summary = currentBatchSummary.value
  if (!summary || summary.batchId !== selectedBatchId.value) return []
  return pages.value.filter(page => page.runCount > 0 && summary.pageYears?.[page.pageId]?.includes(0))
    .map(page => ({ kind: 'year_unconfirmed', pageId: page.pageId, pageNo: page.pageNo,
      name: '整张图片', changeSummary: '', note: '本页存在未识别的归属年份，可直接确认整张图片的归属，不修改起薪年月。' }))
})
const batchIssues = computed<ArchiveUiIssue[]>(() => [...yearIssues.value, ...(batchPublishState.value?.issues ?? [])])
const batchOtherIssueCount = computed(
  () => (batchPublishState.value?.unknownLayoutRowCount ?? 0) + (batchPublishState.value?.unprocessedPageCount ?? 0)
)
const filteredBatchIssues = computed<ArchiveUiIssue[]>(() => {
  const list = batchIssues.value
  if (issueFilter.value === 'all') return list.filter(isCoreIssue)
  if (issueFilter.value === 'page_error') return list.filter(isPageErrorIssue)
  if (issueFilter.value === 'salary_check') return list.filter(isSalaryCheckIssue)
  if (issueFilter.value === 'person_pending') return list.filter(isPersonPendingIssue)
  if (issueFilter.value === 'discarded') return []
  return list.filter((item) => item.kind === issueFilter.value)
})

function issueKindBadge(kind: ArchiveUiIssue['kind']): { label: string; type: 'danger' | 'warning' | 'info' } {
  switch (kind) {
    case 'sync_failed': return { label: '同步失败', type: 'danger' }
    case 'year_unconfirmed':
      return { label: '年份待确认', type: 'warning' }
    case 'duplicate_name':
      return { label: '重名待选', type: 'danger' }
    case 'suspected_void':
      return { label: '疑似划掉', type: 'warning' }
    case 'unmatched':
      return { label: '查无此人(跳过)', type: 'info' }
    case 'standard_mismatch':return {label:'标准不符',type:'warning'}
    case 'required_missing':return {label:'必填或依据待核',type:'warning'}
    case 'arithmetic_mismatch':return {label:'金额校验',type:'warning'}
    case 'perspective_review_pending':
      return { label: '透视待复核', type: 'warning' }
    case 'unknown_layout':
      return { label: '未知版式', type: 'warning' }
    case 'unprocessed_page':
      return { label: '未识别页', type: 'warning' }
  }
}

function markEditedIfPublished(): void {
  scheduleAutomaticArchiveCycle()
  if (batchPublishState.value?.status === 'published') {
    batchDirtySincePublish.value = true
  }
}

const activeRow = computed<ArchiveRowDetail | null>(() => {
  if (!activeRowId.value) return currentRunRows.value.find((r) => r.matchStatus === 'ready') ?? currentRunRows.value[0] ?? null
  return currentRunRows.value.find((r) => r.rowId === activeRowId.value) ?? null
})

const filteredTeachersForAssign = computed(() => {
  const kw = assignKeyword.value.trim().toLowerCase()
  const list = teachers.value
  if (!kw) return list.slice(0, 60)
  return list
    .filter(
      (t) =>
        t.name.toLowerCase().includes(kw) ||
        t.personnelNo.toLowerCase().includes(kw) ||
        t.identityLast4.toLowerCase().includes(kw) ||
        t.department.toLowerCase().includes(kw)
    )
    .slice(0, 60)
})

const publishStatusMeta = computed(() => {
  const st = batchPublishState.value?.status ?? 'draft'
  if (st === 'published') return { label: '已确认发布', type: 'success' as const }
  if (st === 'recalled') return { label: '已撤回发布', type: 'warning' as const }
  return { label: '待确认（草稿）', type: 'info' as const }
})

function matchStatusBadge(status?: ArchiveRowMatchStatus): { label: string; type: 'success' | 'danger' | 'warning' | 'info' } {
  switch (status) {
    case 'ready':
      return { label: '就绪', type: 'success' }
    case 'duplicate_name':
      return { label: '重名', type: 'danger' }
    case 'suspected_void':
      return { label: '疑似划掉', type: 'warning' }
    case 'unmatched':
      return { label: '查无此人', type: 'info' }
    case 'voided':
      return { label: '已作废', type: 'info' }
    case 'local_only':
      return { label: '已跳过', type: 'info' }
    default:
      return { label: '表头/合计', type: 'info' }
  }
}

function rowBoxColor(row: ArchiveRowDetail): { fill: string; stroke: string } {
  if (row.rowId === activeRowId.value) {
    return { fill: 'rgba(37, 99, 235, 0.22)', stroke: '#2563eb' }
  }
  switch (row.matchStatus) {
    case 'ready':
      return { fill: 'rgba(22, 163, 74, 0.14)', stroke: '#16a34a' }
    case 'duplicate_name':
      return { fill: 'rgba(220, 38, 38, 0.22)', stroke: '#dc2626' }
    case 'suspected_void':
      return { fill: 'rgba(217, 119, 6, 0.20)', stroke: '#d97706' }
    case 'unmatched':
      return { fill: 'rgba(107, 114, 128, 0.16)', stroke: '#6b7280' }
    default:
      return { fill: 'rgba(107, 114, 128, 0.14)', stroke: '#6b7280' }
  }
}

const formatCents = (cents: number | null): string => (cents === null ? '-' : (cents / 100).toFixed(2))

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('原图解码失败'))
    img.src = src
  })
}

async function buildOrientedImageDataUrl(dataUrl: string, turn: 0 | 1 | 2 | 3, angle = 0): Promise<string> {
  if (!turn && !angle) return dataUrl
  const img = await loadImage(dataUrl)
  const canvas = document.createElement('canvas')
  const swap = turn === 1 || turn === 3
  canvas.width = swap ? img.naturalHeight : img.naturalWidth
  canvas.height = swap ? img.naturalWidth : img.naturalHeight
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error("无法旋正原图")
  ctx.fillStyle = "#ffffff"
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.translate(canvas.width / 2, canvas.height / 2)
  ctx.rotate((turn * Math.PI) / 2 - angle * Math.PI / 180)
  ctx.drawImage(img, -img.naturalWidth / 2, -img.naturalHeight / 2)
  return canvas.toDataURL('image/jpeg', 0.92)
}

/** 旋正并自适应压缩为 <= maxBytes（默认 500 KB）的 JPEG，返回真实压缩宽高用于精确换算中台遮罩坐标。 */
async function renderOrientedCompressedJpeg(
  dataUrl: string,
  turn: 0 | 1 | 2 | 3,
  maxBytes: number,
  angle = 0
): Promise<{ jpegBase64: string; width: number; height: number }> {
  const img = await loadImage(dataUrl)
  const swap = turn === 1 || turn === 3
  const baseW = swap ? img.naturalHeight : img.naturalWidth
  const baseH = swap ? img.naturalWidth : img.naturalHeight
  const targetMaxBytes = Math.max(64 * 1024, Math.min(maxBytes - 8192, 500 * 1024))
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('浏览器 Canvas 初始化失败')

  const drawAtScale = (scale: number): { width: number; height: number } => {
    const w = Math.max(400, Math.round(baseW * scale))
    const h = Math.max(400, Math.round(baseH * scale))
    canvas.width = w
    canvas.height = h
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, w, h)
    ctx.save()
    ctx.translate(w / 2, h / 2)
    ctx.rotate((turn * Math.PI) / 2 - angle * Math.PI / 180)
    const drawW = swap ? h : w
    const drawH = swap ? w : h
    ctx.drawImage(img, -drawW / 2, -drawH / 2, drawW, drawH)
    ctx.restore()
    return { width: w, height: h }
  }

  const estimateBytes = (b64: string): number => Math.floor((b64.length * 3) / 4)

  let lastResult = { jpegBase64: '', width: baseW, height: baseH }
  for (const scale of [1, 0.85, 0.72, 0.6, 0.48]) {
    const { width, height } = drawAtScale(scale)
    for (const quality of [0.84, 0.74, 0.64, 0.54, 0.44]) {
      const encoded = canvas.toDataURL('image/jpeg', quality)
      const b64 = encoded.replace(/^data:image\/jpeg;base64,/, '')
      lastResult = { jpegBase64: b64, width, height }
      if (estimateBytes(b64) <= targetMaxBytes) {
        return lastResult
      }
    }
  }
  return lastResult
}

/** 渲染「教师手机视角白名单遮罩图」：只放行公共标题/红章/表头、底部盖章与当前选中老师本人行，其余同事与合计行全实色盖死并叠淡水印。 */
async function renderWhitelistMaskCanvas(): Promise<void> {
  maskPreviewError.value = ''
  const canvas = maskCanvasRef.value
  const srcUrl = orientedOriginalUrl.value
  const layout = maskLayout.value
  const row = activeRow.value
  if (!canvas || !srcUrl || !layout || !canViewOriginal.value) return
  if (layout.maskBlockedReason) {
    maskPreviewError.value = layout.maskBlockedReason
    return
  }
  const scope = archiveScope
  const request = pageRequest

  try {
    const img = await loadImage(srcUrl)
    if (scope !== archiveScope || request !== pageRequest || !canViewOriginal.value ||
        maskCanvasRef.value !== canvas || orientedOriginalUrl.value !== srcUrl || maskLayout.value !== layout || activeRow.value !== row) return
    drawArchiveMask(canvas,img,layout,row, currentRunRows.value)
  } catch (error) {
    maskPreviewError.value = error instanceof Error ? error.message : String(error)
  }
}

function drawArchiveMask(canvas:HTMLCanvasElement,img:HTMLImageElement,layout:ArchivePageWhitelistMaskLayout,
  row:ArchiveRowDetail|null,rows:ArchiveRowDetail[]):void{
    const imgW = img.naturalWidth || layout.width
    const imgH = img.naturalHeight || layout.height
    if (imgW <= 0 || imgH <= 0) return

    const scaleX = imgW / layout.width
    const scaleY = imgH / layout.height
    canvas.width = imgW
    canvas.height = imgH
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    // 1. 全画布实色遮罩底色（默认全部遮死）
    ctx.fillStyle = '#e5e7eb'
    ctx.fillRect(0, 0, imgW, imgH)

    const revealRect = (rect: [number, number, number, number]) => {
      const [x0, y0, x1, y1] = rect
      const sx = Math.max(0, Math.round(x0 * scaleX))
      const sy = Math.max(0, Math.round(y0 * scaleY))
      const sw = Math.max(0, Math.min(imgW - sx, Math.round((x1 - x0) * scaleX)))
      const sh = Math.max(0, Math.min(imgH - sy, Math.round((y1 - y0) * scaleY)))
      if (sw <= 0 || sh <= 0) return
      ctx.drawImage(img, sx, sy, sw, sh, sx, sy, sw, sh)
    }

    // 2. 白名单放行：公共标题 + 审批意见 + 红章 + 表头
    revealRect(layout.headerBox)

    // 3. 白名单放行：表格底部单位盖章/签字日期
    for (const footerRect of layout.footerStampBoxes) {
      revealRect(footerRect)
    }

    // 4. 白名单放行：当前选中老师本人行（同页含续行时一并放行同一位老师的所有已就绪行，上下内缩 2px 防蹭邻行）
    const rowsToReveal: ArchiveRowDetail[] = []
    if (row && row.matchStatus !== 'voided' && row.matchStatus !== 'local_only') {
      const targetPersonId = row.activeBinding?.personId
      const targetTeacherKey = row.matchedTeacher?.key
      if (targetPersonId || targetTeacherKey) {
        for (const candidate of rows) {
          if (candidate.matchStatus === 'voided' || candidate.matchStatus === 'local_only') continue
          const samePerson =
            (targetPersonId && candidate.activeBinding?.personId === targetPersonId) ||
            (targetTeacherKey && candidate.matchedTeacher?.key === targetTeacherKey)
          if (samePerson) rowsToReveal.push(candidate)
        }
      }
      if (rowsToReveal.length === 0) rowsToReveal.push(row)
    }
    const revealedIds = new Set(rowsToReveal.map((r) => r.rowId))
    for (const revealRow of rowsToReveal) {
      const box = layout.rowBoxes[revealRow.rowId]
      if (!box) continue
      revealRect(box)
      const [x0, y0, x1, y1] = box
      ctx.strokeStyle = '#16a34a'
      ctx.lineWidth = Math.max(2, Math.round(imgW / 600))
      ctx.strokeRect(
        Math.round(x0 * scaleX),
        Math.round(y0 * scaleY),
        Math.round((x1 - x0) * scaleX),
        Math.round((y1 - y0) * scaleY)
      )
    }

    // 5. 透视矫正页二次严格遮盖：对所有非目标行（含合计行）按向外扩张的四边形外接框重新盖死，严防邻行漏出。
    if (layout.rowCoverBoxes) {
      ctx.fillStyle = '#e5e7eb'
      for (const [otherRowId, coverRect] of Object.entries(layout.rowCoverBoxes)) {
        if (revealedIds.has(otherRowId)) continue
        const [x0, y0, x1, y1] = coverRect
        const sx = Math.max(0, Math.round(x0 * scaleX))
        const sy = Math.max(0, Math.round(y0 * scaleY))
        const sw = Math.max(0, Math.min(imgW - sx, Math.round((x1 - x0) * scaleX)))
        const sh = Math.max(0, Math.min(imgH - sy, Math.round((y1 - y0) * scaleY)))
        if (sw > 0 && sh > 0) ctx.fillRect(sx, sy, sw, sh)
      }
    }

    // 5. 遮罩区域提示文字 + 斜向本人防泄密淡水印
    const teacherName = row?.matchedTeacher?.name || row?.structured?.name || '当前人员'
    const last4 = row?.matchedTeacher?.identityLast4 || '****'
    const watermarkText = `仅限本人核对 · ${teacherName}（${last4}）`

    ctx.save()
    ctx.fillStyle = 'rgba(30, 41, 59, 0.11)'
    const fontSize = Math.max(16, Math.round(imgW / 44))
    ctx.font = `600 ${fontSize}px "Microsoft YaHei", sans-serif`
    ctx.rotate(-Math.PI / 8)
    const stepX = Math.max(320, fontSize * 16)
    const stepY = Math.max(150, fontSize * 6)
    for (let y = -imgH; y < imgH * 2; y += stepY) {
      for (let x = -imgW; x < imgW * 2; x += stepX) {
        ctx.fillText(watermarkText, x, y)
      }
    }
    ctx.restore()
}
async function showSliceTeacherMask(){
  const preview=slicePreview.value,scope=archiveScope
  if(!canViewOriginal.value || !preview.visible || !preview.rowId || !preview.fullPageUrl)return
  try{
    const {detail,layout}=await pageWithLayout(preview.pageId)
    const row=detail.rows.find(r=>r.rowId===preview.rowId && r.runId===detail.runs.at(-1)?.runId)
    if(!row || !layout)return ElMessage.warning('本页尚无可用遮罩坐标')
    const image=await loadImage(preview.fullPageUrl)
    if(scope!==archiveScope || !canViewOriginal.value || slicePreview.value!==preview || !preview.visible)return
    const canvas=document.createElement('canvas')
    drawArchiveMask(canvas,image,layout,row,detail.rows.filter(r=>r.runId===row.runId))
    preview.maskedUrl=canvas.toDataURL('image/png');preview.showMask=true
  }catch(err){ElMessage.warning(err instanceof Error?err.message:String(err))}
}

function refreshHubStatusInBackground(): void {
  if (hubProbe || !hasPerm('archive.view')) return
  const scope = archiveScope
  const request = ++hubRequest
  const promise = Promise.resolve().then(() => window.salaryApi.payrollArchive.getHubStatus(true))
    .then(info => {
      if (info && scope === archiveScope && request === hubRequest && hasPerm('archive.view')) hubStatus.value = info
    })
    .catch(() => undefined)
  hubProbe = promise
  void promise.finally(() => { if (hubProbe === promise) hubProbe = null })
}

function clearArchiveSensitiveState(): void {
  archiveScope += 1
  rosterRequest += 1
  personPreviewRequest += 1
  personSearchRequest += 1
  hubRequest += 1
  hubProbe = null
  previewCacheRevision += 1
  pageSliceCache.clear()
  archiveJpegCache.clear()
  rosterLoading.value = false
  rosterTable.value = null
  rosterExportResult.value = null
  personSearchLoading.value = false
  personRecords.value = []
  activePersonRecord.value = null
  selectedPersonGroupKey.value = ''
  personPreviewUrl.value = ''
  personSliceUrl.value = ''
  personPreviewDetail.value = null
  personPreviewMode.value = 'slice'
  personPreviewLoading.value = false
  issueUserPickedFilter.value = false
  issueFocusedPageId.value = ''
  slicePreview.value = { visible: false, loading: false, showFullPage: false, error: '', sliceUrl: '', fullPageUrl: '',
    batchId: '', batchTitle: '', pageId: '', pageNo: 0, rowId: '', name: '', personCode: '', effectiveYm: '', monthlyDelta: null }
  fixDialogVisible.value = false
  pageYearDialogVisible.value = false
  pageYearForm.value = { pageId: "", batchId: "", year: undefined, scope: archiveScope }
  fixTargetRow.value = null
  fixPageId.value = ''
  fixCells.value = []
  fixHeadings.value = []
  assignDialogVisible.value = false
  assignTargetRow.value = null
  historyDialogVisible.value = false
  historyMatchReport.value = null
  activeRowId.value = ''
  maskPreviewError.value = ''
  originalZoomOpen.value = false
  hubStatus.value = null
  overview.value = null
  batches.value = []
  libraryPages.value=[];libraryRequest++
  globalIssues.value = []; globalIssuePages.value={}; issueSelected.value = []; syncFailures.value = {}; retryAfter.clear(); globalIssuesRequest++
  teachers.value = []
  clearSelectedBatch()
}

async function refreshAll(): Promise<void> {
  if (!hasPerm('archive.view')) return
  const request = ++refreshRequest
  let scope = archiveScope
  const current = () => request === refreshRequest && scope === archiveScope && hasPerm('archive.view')
  loading.value = true
  // Network probe is status-only; publishing actions still perform their own fresh check.
  refreshHubStatusInBackground()
  try {
    const [ov, batchList] = await Promise.all([
      window.salaryApi.payrollArchive.getOverview(),
      window.salaryApi.payrollArchive.listBatches()
    ])
    if (!current()) return
    if (overview.value?.unit?.unitId && overview.value.unit.unitId !== ov.unit?.unitId) {
      clearArchiveSensitiveState()
      scope = archiveScope
      refreshHubStatusInBackground()
    }
    // A full refresh may follow imports or OCR changes; do not retain old layouts.
    previewCacheRevision += 1
    pageSliceCache.clear()
    overview.value = ov
    batches.value = batchList

    if (rosterYear.value === 'all' && availableAllYears.value.length > 0) {
      rosterYear.value = availableAllYears.value[0]
    }
    const roster = activeTab.value === 'workspace' && archiveViewMode.value === 'roster'
      ? loadRosterTable() : Promise.resolve()
    // Queue ancillary IPC after the local roster. Failure of status checks cannot hide the roster.
    const auxiliary = Promise.allSettled([
      window.salaryApi.payrollArchive.getWatcherStatus(),
      window.salaryApi.payrollArchive.getOcrStatus(),
      window.salaryApi.payrollArchive.listTeachers()
    ]).then(([watcher, engine, teacherList]) => {
      if (!current()) return
      if (watcher.status === 'fulfilled') watcherStatus.value = watcher.value
      if (engine.status === 'fulfilled') ocrStatus.value = engine.value
      if (teacherList.status === 'fulfilled') teachers.value = teacherList.value
    })
    // Keep selected batch page metadata and publish/issue counts for auto-upload and
    // the issue list. The expensive original image is only fetched in the page view.
    if (selectedBatchId.value && batchList.some((b) => b.batchId === selectedBatchId.value)) {
      await loadBatch(selectedBatchId.value)
    } else if (pendingBatches.value.length > 0) {
      await loadBatch(pendingBatches.value[0].batchId)
    } else {
      clearSelectedBatch()
    }
    await Promise.all([roster, auxiliary])
    if (activeTab.value === 'issues' && current()) await loadGlobalIssues(true)
    else if(props.active && current())void loadGlobalIssues(true)
    if(activeTab.value==='workspace' && archiveViewMode.value==='pages' && current())await loadLibraryPages()
  } catch (error) {
    if (current()) ElMessage.error(error instanceof Error ? error.message : String(error))
  } finally {
    if (request === refreshRequest) loading.value = false
  }
}

async function refreshWatcherOnly(): Promise<void> {
  if (polling || loading.value || !hasPerm('archive.view')) return
  polling = true
  const scope = archiveScope
  try {
    const prevCount = overview.value?.stats.pages ?? 0
    const prevRows = overview.value?.stats.rows ?? 0
    const wasProcessing = Boolean(watcherStatus.value?.processingCount || watcherStatus.value?.queueLength)
    const prevRecognizedIds = new Set(pages.value.filter((p) => p.runCount > 0).map((p) => p.pageId))
    const prevBatchRecMap = new Map(batches.value.map((b) => [b.batchId, b.recognizedPageCount]))
    const [wStatus, ov] = await Promise.all([
      window.salaryApi.payrollArchive.getWatcherStatus(),
      window.salaryApi.payrollArchive.getOverview()
    ])
    if (scope !== archiveScope || !hasPerm('archive.view')) return
    watcherStatus.value = wStatus
    if (ov.stats.pages !== prevCount || ov.stats.rows !== prevRows || (wasProcessing && !wStatus.processingCount && !wStatus.queueLength)) {
      if (archiveViewMode.value === 'roster' && activeTab.value === 'workspace' && (wStatus.processingCount || wStatus.queueLength)) {
        const list = await window.salaryApi.payrollArchive.listBatches()
        if (scope !== archiveScope || !hasPerm('archive.view')) return
        overview.value = ov
        batches.value = list
      } else {
        await refreshAll()
        if (scope !== archiveScope || !hasPerm('archive.view')) return
      }
      scheduleAutomaticArchiveCycle()
    }
  } catch {
    // 后台轮询静默忽略
  } finally { polling = false }
}

async function loadBatch(batchId: string): Promise<void> {
  if (!batchId || !hasPerm('archive.view')) return
  const scope = archiveScope
  const request = ++batchRequest
  if (selectedBatchId.value !== batchId) {
    batchDirtySincePublish.value = false
    pages.value = []
    batchPublishState.value = null
    pageRequest += 1
    pageDetail.value = null
    maskLayout.value = null
    originalPreview.value = null
    orientedOriginalUrl.value = ''
    originalLoading.value = false
  }
  selectedBatchId.value = batchId
  const [pageList, pubState] = await Promise.all([
    window.salaryApi.payrollArchive.listPages(batchId),
    window.salaryApi.payrollArchive.getBatchPublishState(batchId)
  ])
  if (scope !== archiveScope || request !== batchRequest || selectedBatchId.value !== batchId || !hasPerm('archive.view')) return
  pages.value = pageList
  const shown = visibleArchivePages.value
  batchPublishState.value = pubState
  if(activeTab.value==='issues'){
    for(const p of pageList)globalIssuePages.value[p.pageId]=p
    const years=batches.value.find(b=>b.batchId===batchId)?.pageYears
    globalIssues.value=[...globalIssues.value.filter(i=>i.batchId!==batchId),...pubState.issues.map(i=>({...i,batchId})),
      ...pageList.filter(p=>p.runCount>0 && years?.[p.pageId]?.includes(0)).map(p=>({
        batchId,pageId:p.pageId,pageNo:p.pageNo,kind:'year_unconfirmed' as const,name:'整张图片',changeSummary:'',note:'归属年份待确认'
      }))]
  }

  const pageId = shown.some(p => p.pageId === selectedPageId.value) ? selectedPageId.value : shown[0]?.pageId ?? ''
  selectedPageId.value = pageId
  if (pageId && activeTab.value === 'workspace' && archiveViewMode.value === 'pages') {
    await loadPageDetail(pageId)
  } else {
    pageRequest += 1
    pageDetail.value = null
    maskLayout.value = null
    originalPreview.value = null
    orientedOriginalUrl.value = ''
    originalLoading.value = false
  }
}

async function pageWithLayout(pageId: string) {
  const detail = await window.salaryApi.payrollArchive.getPageDetail(pageId)
  const layout = detail.maskLayout === undefined
    ? await window.salaryApi.payrollArchive.getMaskLayout(pageId)
    : detail.maskLayout
  return { detail, layout }
}

// Only immutable image bytes and their rotation can be reused. Row geometry and
// masks always come from the newly authorized detail, never from a previous run.
async function authorizedImage(pageId: string, fileId: string, turn: 0 | 1 | 2 | 3,
  layout: ArchivePageWhitelistMaskLayout | null, current: () => boolean, angle = 0) {
  const revision = previewCacheRevision
  const known = pageSliceCache.get(pageId)
  const old = known?.preview.fileId === fileId && known.preview.sha256 ? known : undefined
  const response = old
    ? await window.salaryApi.payrollArchive.viewOriginal(fileId, old.preview.sha256)
    : await window.salaryApi.payrollArchive.viewOriginal(fileId)
  if (!current() || !canViewOriginal.value || revision !== previewCacheRevision) return
  const same = old && response.fileId === fileId && response.sha256 === old.preview.sha256 &&
    response.byteLength === old.preview.byteLength && response.dataUrl === ''
  const preview = same ? old.preview : response
  if (!preview.dataUrl) throw new Error('原件已更新，请重新查看')
  const fullPageUrl = same && old.turn === turn && old.angle === angle ? old.fullPageUrl : await buildOrientedImageDataUrl(preview.dataUrl, turn, angle)
  if (!current() || !canViewOriginal.value || revision !== previewCacheRevision) return
  const entry = { preview, turn, angle, fullPageUrl }
  // OCR geometry can be missing or downscaled. Account for the actual decoded
  // bitmap even on a page with no OCR or mask.
  if (preview.sha256 && typeof Image !== 'undefined') {
    const image = await loadImage(fullPageUrl)
    if (!current() || !canViewOriginal.value || revision !== previewCacheRevision) return
    const bytes = archivePreviewBytes(fullPageUrl, image.naturalWidth, image.naturalHeight, layout)
    pageSliceCache.set(pageId, entry, bytes + preview.dataUrl.length * 2 + (preview.byteLength || 0))
  }
  return entry
}

async function loadPageDetail(pageId: string): Promise<void> {
  if (!pageId || !hasPerm('archive.view')) return
  const request = ++pageRequest
  const scope = archiveScope
  const batchId = selectedBatchId.value
  const current = () => request === pageRequest && scope === archiveScope && selectedPageId.value === pageId &&
    selectedBatchId.value === batchId && hasPerm('archive.view')
  if (selectedPageId.value !== pageId || pageDetail.value?.page.pageId !== pageId) {
    pageDetail.value = null
    maskLayout.value = null
    originalPreview.value = null
    orientedOriginalUrl.value = ''
    originalLoading.value = false
  }
  selectedPageId.value = pageId
  const { detail, layout } = await pageWithLayout(pageId)
  if (!current() || detail.page.pageId !== pageId) return
  pageDetail.value = detail
  maskLayout.value = layout

  const rows = currentRunRows.value
  if (!rows.some((r) => r.rowId === activeRowId.value)) {
    const preferred =
      rows.find((r) => r.matchStatus === 'duplicate_name') ??
      rows.find((r) => r.matchStatus === 'suspected_void') ??
      rows.find((r) => r.matchStatus === 'ready') ??
      rows[0]
    activeRowId.value = preferred?.rowId ?? ''
  }

  const initialTurn = (detail.orientationReview?.turn ?? detail.layoutMeta?.turn ?? 0) as 0 | 1 | 2 | 3
  if (detail.orientationReview && canViewOriginal.value) previewMode.value = 'original'
  previewTurn.value = initialTurn

  if (canViewOriginal.value && detail.page.fileId) {
    await loadOriginalImage(detail.page.fileId, initialTurn, request, current)
  } else {
    originalPreview.value = null
    orientedOriginalUrl.value = ''
    originalLoading.value = false
  }
  if (!current()) return
  await nextTick()
  if (current()) await renderWhitelistMaskCanvas()
}

async function loadOriginalImage(fileId: string, turn: 0 | 1 | 2 | 3, request: number, current: () => boolean): Promise<void> {
  originalLoading.value = true
  try {
    const entry = await authorizedImage(selectedPageId.value, fileId, turn, maskLayout.value, current, pageDetail.value?.layoutMeta?.angle ?? 0)
    if (!entry || !current() || !canViewOriginal.value) return
    originalPreview.value = entry.preview
    previewTurn.value = turn
    orientedOriginalUrl.value = entry.fullPageUrl
  } catch (error) {
    if (current() && canViewOriginal.value) {
      originalPreview.value = null
      orientedOriginalUrl.value = ''
      ElMessage.warning(error instanceof Error ? error.message : String(error))
    }
  } finally {
    if (request === pageRequest) originalLoading.value = false
  }
}

async function rotatePreview(delta: 1 | 3): Promise<void> {
  if (!originalPreview.value || rotatingPreview.value) return
  const scope = archiveScope
  const request = pageRequest
  const image = originalPreview.value
  const nextTurn = ((previewTurn.value + delta) % 4) as 0 | 1 | 2 | 3
  rotatingPreview.value = true
  try {
    previewTurn.value = nextTurn
    if (previewMode.value === 'mask') {
      previewMode.value = 'original'
    }
    const url = await buildOrientedImageDataUrl(image.dataUrl, nextTurn, pageDetail.value?.layoutMeta?.angle ?? 0)
    if (scope === archiveScope && request === pageRequest && canViewOriginal.value && originalPreview.value === image) orientedOriginalUrl.value = url
  } catch (error) {
    ElMessage.warning(error instanceof Error ? error.message : String(error))
  } finally {
    rotatingPreview.value = false
  }
}

async function toggleWatcher(enabled: boolean): Promise<void> {
  watcherBusy.value = true
  try {
    watcherStatus.value = await window.salaryApi.payrollArchive.setWatcherEnabled(enabled)
    ElMessage.success(enabled ? '已开启自动目录监听' : '已暂停自动目录监听')
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : String(error))
  } finally {
    watcherBusy.value = false
  }
}

async function scanWatchFolder(): Promise<void> {
  watcherBusy.value = true
  try {
    const res = await window.salaryApi.payrollArchive.scanWatchFolderNow()
    watcherStatus.value = res.status
    ElMessage.success(res.queuedCount > 0 ? `发现 ${res.queuedCount} 张原图，已进入自动识别匹配队列` : '数据导入目录暂无新图片')
    await refreshAll()
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : String(error))
  } finally {
    watcherBusy.value = false
  }
}

async function openWatchFolder(): Promise<void> {
  try {
    await window.salaryApi.payrollArchive.openWatchFolder()
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : String(error))
  }
}

async function pickAndImportFiles(): Promise<void> {
  const batch = resolveArchiveImportBatchId(importBatchId.value)
  try {
    const res = await window.salaryApi.payrollArchive.pickAndImport(batch)
    if ('cancelled' in res) return
    lastImportResult.value = res
    importProgressVisible.value=true
    selectedBatchId.value = res.batchId
    ElMessage.success(`已入库 ${res.importedCount} 页，自动去重 ${res.deduplicatedCount} 页`)
    await refreshAll()
    scheduleAutomaticArchiveCycle()
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : String(error))
  }
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result ?? ''))
    reader.onerror = () => reject(new Error(`读取文件失败：${file.name}`))
    reader.readAsDataURL(file)
  })
}

async function handleFileDrop(event: DragEvent): Promise<void> {
  isDraggingFiles.value = false
  if (!canCollect.value) return
  const fileList = Array.from(event.dataTransfer?.files ?? []).filter((f) =>
    /\.(jpe?g|png)$/i.test(f.name)
  )
  if (fileList.length === 0) {
    ElMessage.warning('请拖入 JPEG 或 PNG 扫描图片')
    return
  }
  const batch = resolveArchiveImportBatchId(importBatchId.value)
  loading.value = true
  try {
    const items: ArchiveDropImportItem[] = []
    for (const file of fileList) {
      items.push({ fileName: file.name, base64: await readFileAsBase64(file) })
    }
    const res = await window.salaryApi.payrollArchive.dropImportImages({ batchId: batch, items })
    lastImportResult.value = res
    importProgressVisible.value=true
    selectedBatchId.value = res.batchId
    ElMessage.success(
      `已入库 ${res.importedCount} 页（去重 ${res.deduplicatedCount} 页，失败 ${res.failedCount} 页），已自动排队识别与匹配`
    )
    await refreshAll()
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : String(error))
  } finally {
    loading.value = false
  }
}

async function confirmPageOcr(): Promise<void> {
  const pageId = selectedPageId.value
  const scope = archiveScope
  if (!pageId || ocrRunning.value || !canCollect.value) return
  if (currentRunRows.value.length) {
    try {
      await ElMessageBox.confirm('重新识别会生成新的识别版本，旧识别及复核记录保留，但新版人员匹配需重新核对；人工确认的归属年份不变。是否继续？', '重新识别本页', { type: 'warning' })
    } catch { return }
  }
  if (scope === archiveScope && pageId === selectedPageId.value && canCollect.value) await runPageOcrNow()
}

async function runPageOcrNow(explicitTurn?: 0 | 1 | 2 | 3): Promise<void> {
  if (!selectedPageId.value) return
  const targetPageId = selectedPageId.value
  const wasUnprocessed = (pages.value.find((p) => p.pageId === targetPageId)?.runCount ?? 0) === 0
  const forcedTurn = explicitTurn !== undefined ? explicitTurn : hasPendingRotation.value ? previewTurn.value : undefined
  ocrRunning.value = true
  try {
    const res = await window.salaryApi.payrollArchive.runPageOcr(
      targetPageId,
      forcedTurn !== undefined ? { forcedTurn } : undefined
    )
    previewCacheRevision += 1
    pageSliceCache.delete(targetPageId)
    markEditedIfPublished()
    ElMessage.success(
      `识别完成：${res.rowCount} 行（${res.template}），已自动完成本校人员匹配`
    )
    await loadBatch(selectedBatchId.value)
    // 首次识别完成后按开关决定是否自动上传中台；已识别页的手动旋转/重识修改则留待人工点「更新发布」手动上传
    if (wasUnprocessed && autoUploadAfterOcr.value && forcedTurn === undefined) {
      await autoUploadRecognizedPages([targetPageId])
    }
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : String(error))
    if (targetPageId === selectedPageId.value) await loadBatch(selectedBatchId.value)
  } finally {
    ocrRunning.value = false
  }
}

async function runBatchOcr(onlyUnprocessed = true): Promise<void> {
  if (!selectedBatchId.value) return
  batchOcrRunning.value = true
  try {
    const res = await window.salaryApi.payrollArchive.runBatchOcr({
      batchId: selectedBatchId.value,
      onlyUnprocessed
    })
    lastBatchOcrResult.value = res
    previewCacheRevision += 1
    for (const item of res.items) {
      if (item.status === 'succeeded') pageSliceCache.delete(item.pageId)
    }
    const summary = `批量识别完成：成功 ${res.succeededCount} 页，跳过 ${res.skippedCount} 页，失败 ${res.failedCount} 页`
    if (res.failedCount) ElMessage.warning(summary + '，请检查失败页')
    else ElMessage.success(summary)
    await loadBatch(selectedBatchId.value)
    if (autoUploadAfterOcr.value) {
      const succeededIds = res.items.filter((it) => it.status === 'succeeded').map((it) => it.pageId)
      if (succeededIds.length > 0) {
        await autoUploadRecognizedPages(succeededIds)
      }
    }
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : String(error))
  } finally {
    batchOcrRunning.value = false
  }
}

async function cancelBatchOcr(): Promise<void> {
  if (!selectedBatchId.value) return
  await window.salaryApi.payrollArchive.cancelBatchOcr(selectedBatchId.value)
  ElMessage.info('已发出中止批量识别请求')
}

async function autoMatchCurrentPage(): Promise<void> {
  if (!selectedPageId.value) return
  try {
    const sum = await window.salaryApi.payrollArchive.autoMatchPage(selectedPageId.value)
    ElMessage.success(
      `匹配完成：就绪 ${sum.readyCount} 行，重名待选 ${sum.duplicateCount} 行，疑似划掉 ${sum.suspectedVoidCount} 行，未匹配 ${sum.unmatchedCount} 行`
    )
    markEditedIfPublished()
    await loadBatch(selectedBatchId.value)
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : String(error))
  }
}

async function autoMatchEntireBatch(): Promise<void> {
  if (!selectedBatchId.value || batchMatching.value) return
  const targets = [...pages.value]
    .filter((p) => p.runCount > 0)
    .sort((a, b) => a.pageNo - b.pageNo)
  if (!targets.length) {
    ElMessage.warning('当前批次暂无已识别页面，请先执行批量识别')
    return
  }
  batchMatching.value = true
  batchMatchProgress.value = `0/${targets.length}`
  let totalReady = 0
  let totalDuplicate = 0
  let totalSuspected = 0
  let totalUnmatched = 0
  try {
    for (let i = 0; i < targets.length; i += 1) {
      batchMatchProgress.value = `${i + 1}/${targets.length}`
      const sum = await window.salaryApi.payrollArchive.autoMatchPage(targets[i].pageId)
      totalReady += sum.readyCount
      totalDuplicate += sum.duplicateCount
      totalSuspected += sum.suspectedVoidCount
      totalUnmatched += sum.unmatchedCount
    }
    markEditedIfPublished()
    ElMessage.success(
      `整批 ${targets.length} 页按页序重配完成：就绪 ${totalReady} 行，重名待选 ${totalDuplicate} 行，疑似划掉 ${totalSuspected} 行，查无此人(跳过) ${totalUnmatched} 行`
    )
    await loadBatch(selectedBatchId.value)
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : String(error))
  } finally {
    batchMatching.value = false
    batchMatchProgress.value = ''
  }
}

// A delayed acknowledgement may still describe a successful write on the old page.
// Do not use the new selection to finish that operation, even after A → B → A.
let reviewEpoch = 0
let activeReview: symbol | undefined
watch([() => props.active, selectedBatchId, selectedPageId, activeTab, archiveViewMode], () => {
  reviewEpoch++
  activeReview = undefined
  if (fixDialogVisible.value) fixDialogVisible.value = false
  if (assignDialogVisible.value) assignDialogVisible.value = false
}, { flush: 'sync' })

function captureReview() {
  const pageId = selectedPageId.value
  const batchId = selectedBatchId.value
  const epoch = reviewEpoch
  const scope = archiveScope
  const batch = batchRequest
  const request = pageRequest
  const current = () => props.active && canReview.value && hasPerm('archive.view') &&
    scope === archiveScope && epoch === reviewEpoch && batch === batchRequest &&
    request === pageRequest && selectedPageId.value === pageId && selectedBatchId.value === batchId
  return { pageId, batchId, current }
}

function invalidateRowPreview(pageId: string): void {
  previewCacheRevision++
  pageSliceCache.delete(pageId)
}

async function runPageReview(action: (target: ReturnType<typeof captureReview>) => Promise<void>) {
  const target = captureReview()
  if (!target.current() || !target.pageId || activeReview) return
  const token = Symbol()
  activeReview = token
  try {
    await action(target)
  } catch (error) {
    if (target.current()) ElMessage.error(error instanceof Error ? error.message : String(error))
  } finally {
    if (activeReview === token) activeReview = undefined
  }
}

type ReviewTarget = ReturnType<typeof captureReview>

async function acceptReviewedPage(target: ReviewTarget, result: Promise<ArchivePageDetail>) {
  const detail = await result
  invalidateRowPreview(target.pageId)
  if (!target.current() || detail.page.pageId !== target.pageId) return false
  pageDetail.value = detail
  markEditedIfPublished()
  return true
}

async function refreshReviewedBatch(target: ReviewTarget) {
  if (!target.current()) return false
  const state = await window.salaryApi.payrollArchive.getBatchPublishState(target.batchId)
  if (!target.current()) return false
  batchPublishState.value = state
  markEditedIfPublished()
  await nextTick()
  if (target.current()) await renderWhitelistMaskCanvas()
  return target.current()
}

async function correctSuggestedRow(target: ReviewTarget, row: ArchiveRowDetail): Promise<boolean> {
  const corr = row.suggestedNameCorrection
  if (!corr || !target.current()) return false
  const { pageId } = target
  const ref = { pageId, rowId: row.rowId, runId: row.runId }
  const norm = (s: string) => String(s ?? '').replace(/[\s\u3000·•.]/g, '').trim()
  const reviewedCells = [...(row.latestRevision?.reviewedCells ?? row.rawCells)]
  const index = reviewedCells.findIndex(cell => norm(cell) === norm(corr.wrongName))
  if (index >= 0) {
    reviewedCells[index] = corr.targetName
    const saved = await acceptReviewedPage(target, window.salaryApi.payrollArchive.fixRowAndRematch({
      ...ref, reviewedCells
    }))
    if (!saved) return false
    const refreshed = pageDetail.value?.rows.find(r => r.rowId === row.rowId && r.runId === row.runId)
    if (!refreshed || !corr.teacherKey || refreshed.matchStatus === 'ready') return true
  }
  if (!corr.teacherKey || !target.current()) return false
  return acceptReviewedPage(target, window.salaryApi.payrollArchive.assignRowTeacher({
    ...ref, teacherKey: corr.teacherKey
  }))
}

async function applySuggestedNameCorrection(row: ArchiveRowDetail): Promise<void> {
  await runPageReview(async target => {
    if (!await correctSuggestedRow(target, row) || !target.current()) return
    activeRowId.value = row.rowId
    if (await refreshReviewedBatch(target)) ElMessage.success('已更新姓名并重新匹配')
  })
}

async function applyAllSuggestedNameFixesOnPage(): Promise<void> {
  const rows = [...suggestedNameFixRowsOnPage.value]
  if (!rows.length) return
  await runPageReview(async target => {
    const preview = rows.slice(0, 6).map(r =>
      `${r.suggestedNameCorrection?.wrongName} → ${r.suggestedNameCorrection?.targetName}`).join('、')
    try {
      await ElMessageBox.confirm(
        `本页有 ${rows.length} 条历史错名建议（${preview}），确认修改并重新匹配？`,
        '确认应用历史 OCR 纠错', { type: 'warning', confirmButtonText: '确认自动更新', cancelButtonText: '取消' }
      )
    } catch { return }
    let applied = 0
    for (const row of rows) {
      if (!target.current()) return
      if (await correctSuggestedRow(target, row)) applied++
    }
    if (await refreshReviewedBatch(target)) {
      if (applied === rows.length) ElMessage.success(`已更新 ${applied} 条常见错名`)
      else ElMessage.warning(`已更新 ${applied} 条，另有 ${rows.length - applied} 条待核对`)
    }
  })
}

async function quickAssignTeacher(row: ArchiveRowDetail, teacherKey: string): Promise<void> {
  if (!teacherKey) return
  await runPageReview(async target => {
    if (!await acceptReviewedPage(target, window.salaryApi.payrollArchive.assignRowTeacher({
      pageId: target.pageId, rowId: row.rowId, runId: row.runId, teacherKey
    })) || !target.current()) return
    activeRowId.value = row.rowId
    if (await refreshReviewedBatch(target)) ElMessage.success('已确认对应教师，该行已就绪')
  })
}

function openAssignDialog(row: ArchiveRowDetail): void {
  assignTargetRow.value = row
  assignKeyword.value = row.structured?.name || ''
  assignDialogVisible.value = true
}

async function confirmAssignFromDialog(teacher: ArchiveTeacherCandidate): Promise<void> {
  if (!assignTargetRow.value) return
  assignSaving.value = true
  try {
    await quickAssignTeacher(assignTargetRow.value, teacher.key)
    assignDialogVisible.value = false
  } finally {
    assignSaving.value = false
  }
}

function openFixDialog(row: ArchiveRowDetail, detail = pageDetail.value, rename = false): void {
  if (!detail || !canReview.value) return
  fixPageId.value = detail.page.pageId
  fixBatchId.value=detail.page.batchId;fixScope.value=archiveScope
  fixHeadings.value = detail.layoutMeta?.headings ?? []
  fixTargetRow.value = row
  fixCells.value = [...(row.latestRevision?.reviewedCells ?? row.rawCells)]
  const name = row.structured?.name?.trim()
  const found = name ? fixCells.value.slice(0, 4).findIndex((v) => v.trim() === name) : -1
  const index = found >= 0 ? found : fixHeadings.value.findIndex((h) => h.replace(/\s/g, '').includes('姓名'))
  fixNameIndex.value = rename && index < fixCells.value.length ? index : -1
  fixDialogVisible.value = true
}

async function editArchiveRecord(source:{pageId:string;rowId:string}):Promise<void>{
  if(!canReview.value)return
  const scope=archiveScope,tab=activeTab.value
  try{
    const detail=await window.salaryApi.payrollArchive.getPageDetail(source.pageId)
    if(scope!==archiveScope || !props.active || activeTab.value!==tab || !canReview.value)return
    const row=detail.rows.find(r=>r.rowId===source.rowId && r.runId===detail.runs.at(-1)?.runId)
    if(!row){ElMessage.warning('识别结果已更新，请重新查询');return}
    closeSlicePreview();openFixDialog(row,detail)
  }catch(err){ElMessage.error(err instanceof Error?err.message:String(err))}
}
async function rematchArchiveRecord(source:{pageId:string;batchId:string}):Promise<void>{
  if(!canReview.value || issueActionBusy.value)return
  const scope=archiveScope,tab=activeTab.value
  issueActionBusy.value=true
  try{
    await window.salaryApi.payrollArchive.autoMatchPage(source.pageId)
    invalidateRowPreview(source.pageId)
    if(scope!==archiveScope || activeTab.value!==tab)return
    closeSlicePreview();markEditedIfPublished()
    if(tab==='person')await searchPersonArchiveAction();else await refreshAll()
    ElMessage.success('重新匹配完成')
  }catch(err){ElMessage.error(err instanceof Error?err.message:String(err))}
  finally{issueActionBusy.value=false}
}
async function reOcrArchiveRecord(source:{pageId:string;batchId:string}){
  if(!canCollect.value || !ocrStatus.value?.available || issueActionBusy.value)return
  const scope=archiveScope,tab=activeTab.value
  try{await ElMessageBox.confirm('重新识别整张图片会生成新版本，旧识别和人工复核记录仍保留。是否继续？','重新识别整页',{type:'warning'})}catch{return}
  if(scope!==archiveScope || !props.active || activeTab.value!==tab || !canCollect.value)return
  issueActionBusy.value=true
  try{
    await window.salaryApi.payrollArchive.runPageOcr(source.pageId)
    invalidateRowPreview(source.pageId)
    if(scope!==archiveScope || activeTab.value!==tab)return
    closeSlicePreview();scheduleAutomaticArchiveCycle()
    if(tab==='person')await searchPersonArchiveAction();else await refreshAll()
    ElMessage.success('识别完成，需要核对的异常会进入待办中心')
  }catch(err){ElMessage.error(err instanceof Error?err.message:String(err))}
  finally{issueActionBusy.value=false}
}

function fixIssueForCell(colIndex: number) {
  return fixTargetRow.value?.calibration?.issues.find((item) => item.cellIndex === colIndex) ?? null
}

function applyCalibrationSuggestion(colIndex: number, suggestedValue: number): void {
  fixCells.value[colIndex] = String(suggestedValue)
}

async function saveFixAndRematch(): Promise<void> {
  if (!fixTargetRow.value || !fixPageId.value || !canReview.value || fixSaving.value) return
  if (fixNameIndex.value >= 0) {
    const name = fixCells.value[fixNameIndex.value].trim()
    if (!name) {
      ElMessage.warning('请填写正确姓名')
      return
    }
    fixCells.value[fixNameIndex.value] = name
  }
  const targetPage = fixPageId.value
  const targetBatch = fixBatchId.value
  const scope = fixScope.value
  const tab = activeTab.value
  const target = {pageId:targetPage,batchId:targetBatch,current:()=>scope===archiveScope && props.active && canReview.value && activeTab.value===tab && fixPageId.value===targetPage}
  if (!target.current()) return
  fixSaving.value = true
  try {
    const updated = await window.salaryApi.payrollArchive.fixRowAndRematch({
      pageId: targetPage,
      rowId: fixTargetRow.value.rowId,
      runId: fixTargetRow.value.runId,
      reviewedCells: fixCells.value.map((cell) => String(cell ?? ''))
    })
    invalidateRowPreview(targetPage)
    if (!target.current() || updated.page.pageId !== targetPage || fixPageId.value !== targetPage) return
    if (selectedPageId.value === targetPage && selectedBatchId.value===targetBatch) pageDetail.value = updated
    fixDialogVisible.value = false
    markEditedIfPublished()
    if(tab==='person')await searchPersonArchiveAction()
    else await refreshAll()
    ElMessage.success('已保存修正内容并重新匹配')
  } catch (error) {
    if (target.current()) ElMessage.error(error instanceof Error ? error.message : String(error))
  } finally {
    fixSaving.value = false
  }
}

async function markVoided(row: ArchiveRowDetail): Promise<void> {
  await runPageReview(async target => {
    await window.salaryApi.payrollArchive.markRowVoided({
      pageId: target.pageId, rowId: row.rowId, runId: row.runId, reason: '纸面划掉/作废'
    })
    invalidateRowPreview(target.pageId)
    if (!target.current()) return
    ElMessage.success('已标记作废，不会向教师公开')
    markEditedIfPublished()
    await loadBatch(target.batchId)
  })
}

async function dismissSuspectedVoid(row: ArchiveRowDetail): Promise<void> {
  await runPageReview(async target => {
    if (!await acceptReviewedPage(target, window.salaryApi.payrollArchive.dismissSuspectedVoid({
      pageId: target.pageId, rowId: row.rowId
    }))) return
    if (await refreshReviewedBatch(target)) ElMessage.success('已确认保留有效并重新匹配')
  })
}

function quadToSvgPoints(quad: [[number, number], [number, number], [number, number], [number, number]]): string {
  return quad.map(([x, y]) => `${x},${y}`).join(' ')
}

async function confirmPerspectiveReviewAction(): Promise<void> {
  await runPageReview(async target => {
    if (!await acceptReviewedPage(target, window.salaryApi.payrollArchive.confirmPerspectiveReview(target.pageId))) return
    if (await refreshReviewedBatch(target)) ElMessage.success('已确认透视矫正复核结果')
  })
}

async function toggleLocalOnly(row: ArchiveRowDetail, localOnly: boolean): Promise<void> {
  await runPageReview(async target => {
    if (!await acceptReviewedPage(target, window.salaryApi.payrollArchive.setRowLocalOnly({
      pageId: target.pageId, rowId: row.rowId, localOnly
    }))) return
    if (await refreshReviewedBatch(target)) ElMessage.success(localOnly ? '已标记为仅本地留档' : '已恢复自动匹配')
  })
}

async function skipAllUnmatchedOnPage(): Promise<void> {
  const rows = [...unmatchedRowsOnPage.value]
  if (!rows.length) return
  await runPageReview(async target => {
    let completed = 0
    for (const row of rows) {
      if (!target.current()) return
      try {
        if (!await acceptReviewedPage(target, window.salaryApi.payrollArchive.setRowLocalOnly({
          pageId: target.pageId, rowId: row.rowId, localOnly: true
        }))) return
        completed++
      } catch (error) {
        if (target.current()) ElMessage.warning(`已跳过 ${completed} 条，当前行待核对，未执行 ${rows.length - completed - 1} 条。 ${error instanceof Error ? error.message : String(error)}`)
        await refreshReviewedBatch(target)
        return
      }
    }
    if (await refreshReviewedBatch(target)) ElMessage.success(`已跳过本页 ${completed} 条查无此人记录（仅本地留档）`)
  })
}

async function openHistoryLookup(row: ArchiveRowDetail): Promise<void> {
  if (!row.activeBinding?.personId) return
  historyDialogVisible.value = true
  historyMatchLoading.value = true
  historyMatchReport.value = null
  try {
    historyMatchReport.value = await window.salaryApi.payrollArchive.getPersonHistoryMatch(
      row.activeBinding.personId
    )
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : String(error))
  } finally {
    historyMatchLoading.value = false
  }
}

async function openHubDialog(): Promise<void> {
  hubDialogVisible.value = true
  hubRequest += 1
  try {
    const st = await window.salaryApi.payrollArchive.getHubStatus(true)
    hubStatus.value = st
    hubFinanceCodeInput.value = st.financeCode || ''
  } catch (error) {
    ElMessage.warning(error instanceof Error ? error.message : String(error))
  }
}

async function connectHubByLicenseAction(): Promise<void> {
  hubConnecting.value = true
  hubRequest += 1
  try {
    const st = await window.salaryApi.payrollArchive.connectHubByLicense(
      String(hubFinanceCodeInput.value ?? '').trim() || undefined
    )
    hubStatus.value = st
    hubFinanceCodeInput.value = st.financeCode || hubFinanceCodeInput.value
    ElMessage.success(
      st.schoolEnabled
        ? `已通过本机授权自动连接：${st.schoolName}（${st.financeCode}）`
        : `已连接 ${st.schoolName}，但本校尚未在服务中台开启「档案查验图」开关`
    )
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : String(error))
  } finally {
    hubConnecting.value = false
  }
}

async function syncCurrentBatchToHub(
  onlyPageIds?: string[],
  silentIfUnavailable = false,
  explicitBatchId?: string
): Promise<{
  synced: boolean
  created: number
  updated: number
  skipped: number
  failed: number
  unmappedNames: string[]
  errors: string[]
}> {
  const batchId = explicitBatchId || selectedBatchId.value
  if (!batchId) {
    return { synced: false, created: 0, updated: 0, skipped: 0, failed: 0, unmappedNames: [], errors: [] }
  }
  const scope = archiveScope
  const unitId = overview.value?.unit?.unitId ?? ''
  const current = () => scope === archiveScope && canViewOriginal.value && canReview.value
  hubRequest += 1
  const st = await window.salaryApi.payrollArchive.getHubStatus(true).catch(() => hubStatus.value)
  if (!current()) {
    return { synced: false, created: 0, updated: 0, skipped: 0, failed: 0, unmappedNames: [], errors: ['档案单位或权限已变化，请重新打开批次后发布'] }
  }
  if (st) hubStatus.value = st
  if (!st || !st.loggedIn) {
    return { synced: false, created: 0, updated: 0, skipped: 0, failed: 0, unmappedNames: [], errors: [] }
  }
  if (!st.platformEnabled || !st.schoolEnabled) {
    if (!silentIfUnavailable) {
      ElMessage.warning('已完成本地发布；服务中台尚未开启本校「档案查验图」开关，未推送至云端')
    }
    return { synced: false, created: 0, updated: 0, skipped: 0, failed: 0, unmappedNames: [], errors: [] }
  }

  const batchPages =
    batchId === selectedBatchId.value
      ? pages.value
      : await window.salaryApi.payrollArchive.listPages(batchId)
  const filterSet = onlyPageIds && onlyPageIds.length > 0 ? new Set(onlyPageIds) : null
  const targetPages = [...batchPages]
    .filter((p) => p.runCount > 0 && (!filterSet || filterSet.has(p.pageId)))
    .sort((a, b) => a.pageNo - b.pageNo)
  let created = 0
  let updated = 0
  let skipped = 0
  let failed = 0
  const unmappedSet = new Set<string>()
  const errors: string[] = []

  try {
    for (let i = 0; i < targetPages.length; i += 1) {
      if (!current()) {
        failed += targetPages.length - i
        errors.push('档案单位或权限已变化，未继续上传剩余页')
        break
      }
      const p = targetPages[i]
      hubSyncProgress.value = `${i + 1}/${targetPages.length}`
      try {
        const detail = await window.salaryApi.payrollArchive.getPageDetail(p.pageId)
        if (detail.orientationReview || !detail.layoutMeta || detail.layoutMeta.bands.length === 0) {
          skipped += 1
          continue
        }
        const compressed = await archiveJpegCache.encode(
          {
            scope: `${scope}:${unitId}`, schoolUid: st.schoolUid,
            fileId: p.fileId, sha256: p.sha256,
            turn: detail.layoutMeta.turn, angle: detail.layoutMeta.angle, maxBytes: st.maxBytes || 1_048_576
          },
          known => window.salaryApi.payrollArchive.viewOriginal(p.fileId, known),
          renderOrientedCompressedJpeg,
          current
        )
        if (!current()) throw new Error('档案单位或权限已变化，停止上传')
        const res = await window.salaryApi.payrollArchive.publishPageToHub({
          batchId,
          pageId: p.pageId,
          jpegBase64: compressed.jpegBase64,
          width: compressed.width,
          height: compressed.height
        })
        if (res.action === 'created') created += 1
        else if (res.action === 'updated') updated += 1
        else skipped += 1
        for (const nm of res.unmappedNames) unmappedSet.add(nm)
      } catch (err) {
        failed += 1
        errors.push(`第${p.pageNo}页：${err instanceof Error ? err.message : String(err)}`)
      }
    }
  } finally {
    hubSyncProgress.value = ''
  }

  return {
    synced: true,
    created,
    updated,
    skipped,
    failed,
    unmappedNames: Array.from(unmappedSet),
    errors
  }
}

/** 首次入库与人工修改统一持久化版本检查；即使不在档案页也会继续重试。 */
let automaticTimer:number|undefined
let automaticDelay:number|undefined
let automaticRunning=false
let lastBackupAttempt=0
const retryAfter=new Map<string,number>()
function scheduleAutomaticArchiveCycle(){
  if(typeof window.setTimeout!=='function' || automaticDelay!==undefined) return
  automaticDelay=window.setTimeout(()=>{automaticDelay=undefined;void runAutomaticArchiveCycle()},1200)
}
async function runAutomaticArchiveCycle():Promise<void>{
  if(automaticRunning || !hasPerm('archive.view') || issueActionBusy.value || ocrRunning.value ||
     batchOcrRunning.value || publishBusy.value || fixSaving.value || pageYearSaving.value) return
  const api=window.salaryApi.payrollArchive
  const scope=archiveScope, current=()=>scope===archiveScope && hasPerm('archive.view') && canReview.value &&
    canViewOriginal.value && autoUploadAfterOcr.value
  automaticRunning=true
  try{
    // 先独立保存本地完整档案。中台断网或长时间重试不阻塞本机备份。
    if(scope===archiveScope && canExport.value && typeof api.runAutomaticBackup==='function' &&
       Date.now()-lastBackupAttempt>=60000 && !issueActionBusy.value && !batchOcrRunning.value){
      lastBackupAttempt=Date.now()
      try{
        const result=await api.runAutomaticBackup()
        if(scope===archiveScope){autoBackupStatus.value=result.status==='empty'?'waiting':'saved';autoBackupError.value=''}
      }catch(err){
        if(scope===archiveScope){autoBackupStatus.value='failed';autoBackupError.value=err instanceof Error?err.message:String(err)}
      }
    }
    if(current() && typeof api.getAutomaticSyncTargets==='function'){
      const targets=await api.getAutomaticSyncTargets()
      if(!current())return
      const ids=new Set(targets.map(t=>t.pageId))
      for(const id of Object.keys(syncFailures.value)) if(!ids.has(id)) delete syncFailures.value[id]
      if(targets.length){
        const status=await api.getHubStatus(true).catch(()=>null)
        if(!current())return
        if(status)hubStatus.value=status
        if(!status?.loggedIn || !status.platformEnabled || !status.schoolEnabled){
          autoSyncStatus.value='failed'
          for(const target of targets)syncFailures.value[target.pageId]={batchId:target.batchId,pageNo:0,note:'服务中台暂未连接或未开启档案查验，稍后自动重试'}
        }else{
          autoSyncStatus.value='syncing';autoUploading.value=true
          try{
            const batchesSynced=new Set<string>()
            const todo=targets.filter(t=>(retryAfter.get(t.pageId)??0)<=Date.now()).slice(0,20)
            for(const [index,target] of todo.entries()){
              if(!current())break
              hubSyncProgress.value=(index+1)+'/'+todo.length
              let pageNo=0
              try{
                const detail=await api.getPageDetail(target.pageId);pageNo=detail.page.pageNo
                if(!current() || detail.page.batchId!==target.batchId || !detail.layoutMeta || detail.orientationReview)continue
                const p=detail.page
                const compressed=await archiveJpegCache.encode({
                  scope:scope+':'+(overview.value?.unit?.unitId??''),schoolUid:status.schoolUid,fileId:p.fileId,
                  sha256:p.sha256,turn:detail.layoutMeta.turn,angle:detail.layoutMeta.angle,maxBytes:status.maxBytes||1048576
                },known=>api.viewOriginal(p.fileId,known),renderOrientedCompressedJpeg,current)
                if(!current())break
                const result=await api.publishPageToHub({batchId:target.batchId,pageId:p.pageId,
                  jpegBase64:compressed.jpegBase64,width:compressed.width,height:compressed.height,expectedRevision:target.revision})
                if(!current())break
                if(result.action==='skipped' || result.unmappedNames.length) throw new Error(result.message)
                delete syncFailures.value[target.pageId];retryAfter.delete(target.pageId)
                batchesSynced.add(target.batchId)
              }catch(err){
                if(!current())break
                syncFailures.value[target.pageId]={batchId:target.batchId,pageNo,note:err instanceof Error?err.message:String(err)}
                retryAfter.set(target.pageId,Date.now()+60000)
              }
            }
            for(const batchId of batchesSynced){
              if(!current())break
              const state=await api.getBatchPublishState(batchId)
              if(state.status==='draft') await api.publishBatch(batchId)
            }
          }finally{hubSyncProgress.value='';autoUploading.value=false}
          autoSyncStatus.value=Object.keys(syncFailures.value).length?'failed':'synced'
        }
      }else autoSyncStatus.value='synced'
    }else if(!autoUploadAfterOcr.value)autoSyncStatus.value='paused'
  }catch(err){if(current()){autoSyncStatus.value='failed';pushArchiveRuntimeWarning('工资档案 · 自动同步',err instanceof Error?err.message:String(err))}}
  finally{automaticRunning=false}
}
async function autoUploadRecognizedPages(_pageIds:string[], _explicitBatchId?:string):Promise<void>{
  scheduleAutomaticArchiveCycle()
}

async function confirmPublishBatch(): Promise<void> {
  if (!selectedBatchId.value || !batchPublishState.value) return
  const st = batchPublishState.value
  const isUpdate = st.status === 'published'
  const skippedNotes: string[] = []
  if (st.duplicateRowCount > 0) skippedNotes.push(`重名待选 ${st.duplicateRowCount} 条`)
  if (st.suspectedVoidCount > 0) skippedNotes.push(`疑似划掉 ${st.suspectedVoidCount} 条`)
  if (st.unmatchedRowCount > 0) skippedNotes.push(`查无此人 ${st.unmatchedRowCount} 条`)
  if (st.unknownLayoutRowCount > 0) skippedNotes.push(`未知版式 ${st.unknownLayoutRowCount} 条`)
  if (st.unprocessedPageCount > 0) skippedNotes.push(`未识别页 ${st.unprocessedPageCount} 页`)
  if (st.voidedRowCount > 0) skippedNotes.push(`已作废 ${st.voidedRowCount} 条`)
  if (st.localOnlyRowCount > 0) skippedNotes.push(`仅留档 ${st.localOnlyRowCount} 条`)

  const hubReady = Boolean(hubStatus.value?.loggedIn && hubStatus.value?.schoolEnabled)
  const targetDesc = hubReady
    ? `并同步推送至服务中台（${hubStatus.value?.schoolName || '本校'}）与 R2`
    : '（若本机已激活软件授权并配好财政编码，将自动连接服务中台同步推送）'
  const summaryMsg = isUpdate
    ? `确认更新发布批次「${st.title || selectedBatchId.value}」？本次将按最新核对结果更新 ${st.readyRowCount} 条就绪教师记录${targetDesc}。`
    : `确认发布批次「${st.title || selectedBatchId.value}」？本次将发布 ${st.readyRowCount} 条已匹配就绪的教师记录${targetDesc}。`
  const detailMsg = skippedNotes.length
    ? `\n\n以下未确认/跳过项将暂不公开（严防错发，可随时在「问题汇总」修正后点「更新发布」）：${skippedNotes.join('、')}。`
    : '\n\n当前批次无未处理异常。'

  try {
    await ElMessageBox.confirm(summaryMsg + detailMsg, isUpdate ? '更新发布批次' : '确认发布批次', {
      type: skippedNotes.length ? 'warning' : 'info',
      confirmButtonText: isUpdate ? '更新发布' : '确认发布',
      cancelButtonText: '取消'
    })
  } catch {
    return
  }
  publishBusy.value = true
  try {
    batchPublishState.value = await window.salaryApi.payrollArchive.publishBatch(selectedBatchId.value)
    const hubRes = await syncCurrentBatchToHub()
    if (!hubRes.synced) {
      batchDirtySincePublish.value = false
      ElMessage.success(
        isUpdate
          ? `本地批次已更新发布（就绪 ${batchPublishState.value.readyRowCount} 条）`
          : `本地批次已确认发布（就绪 ${batchPublishState.value.readyRowCount} 条；确认已激活授权并配置 6 位财政编码后点「更新发布」即可同步云端）`
      )
    } else if (hubRes.failed > 0) {
      pushArchiveRuntimeWarning(
        '工资档案 · 中台上传',
        `中台同步部分失败：失败 ${hubRes.failed} 页（${hubRes.errors[0] || ''}）`
      )
      ElMessage.warning(
        `中台同步部分失败：新增 ${hubRes.created} 页、更新 ${hubRes.updated} 页、失败 ${hubRes.failed} 页（${hubRes.errors[0] || ''}）`
      )
    } else {
      batchDirtySincePublish.value = false
      clearArchiveRuntimeWarning('工资档案 · 中台上传')
      const unmappedNote = hubRes.unmappedNames.length
        ? `；另有 ${hubRes.unmappedNames.length} 人未在中台花名册匹配到（如 ${hubRes.unmappedNames.slice(0, 3).join('、')}）`
        : ''
      ElMessage.success(
        `已发布并同步到服务中台：新增 ${hubRes.created} 页、更新 ${hubRes.updated} 页、跳过 ${hubRes.skipped} 页${unmappedNote}`
      )
    }
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : String(error))
  } finally {
    publishBusy.value = false
  }
}

async function previewIssue(issue: ArchiveUiIssue): Promise<void> {
  if(!await ensureIssueBatch(issue))return
  void openRowSlicePreview({
    issue, batchId: issue.batchId || selectedBatchId.value, batchTitle: batchPublishState.value?.title || selectedBatchId.value,
    pageId: issue.pageId, pageNo: issue.pageNo, rowId: issue.rowId ?? '', name: issue.name
  })
}

function canRenameIssue(issue: ArchiveUiIssue): boolean {
  return canReview.value && Boolean(issue.rowId && issue.runId) && issue.kind !== 'unknown_layout' && !['arithmetic_mismatch','standard_mismatch','required_missing'].includes(issue.kind)
}

function issuePageRecognized(issue: ArchiveUiIssue): boolean {
  return (globalIssuePages.value[issue.pageId]?.runCount ?? pages.value.find(p => p.pageId === issue.pageId)?.runCount ?? 0) > 0
}

function captureIssuePageAction(issue: ArchiveUiIssue, permission: PermissionId) {
  const scope = archiveScope
  const batchId = selectedBatchId.value
  const current = () => scope === archiveScope && props.active && activeTab.value === 'issues' &&
    hasPerm('archive.view') && hasPerm(permission) && selectedBatchId.value === batchId
  const valid = () => current() && pages.value.some(p => p.pageId === issue.pageId) &&
    batchIssues.value.some(i => i.pageId === issue.pageId && i.kind === issue.kind &&
      i.rowId === issue.rowId && i.runId === issue.runId)
  return { batchId, scope, current, valid }
}

function closeProcessedIssuePreview(pageId: string): void {
  if (slicePreview.value.visible && slicePreview.value.issue && slicePreview.value.pageId === pageId) closeSlicePreview()
}

async function editIssuePageYear(issue: ArchiveUiIssue): Promise<void> {
  if(!await ensureIssueBatch(issue))return
  const target = captureIssuePageAction(issue, 'archive.review')
  if (!target.valid() || issueActionBusy.value || pageYearSaving.value) return
  // 年份对话框自己持有明确的 pageId / batchId，不依赖工作台当前选页。
  closeProcessedIssuePreview(issue.pageId)
  openPageYearDialog(issue.pageId, target.batchId)
}

async function renameIssue(issue: ArchiveUiIssue): Promise<void> {
  if(!await ensureIssueBatch(issue)) return
  if (!canRenameIssue(issue) || issueActionBusy.value) return
  const batchId = selectedBatchId.value
  issueActionBusy.value = true
  try {
    const detail = await window.salaryApi.payrollArchive.getPageDetail(issue.pageId)
    if (activeTab.value !== 'issues' || selectedBatchId.value !== batchId) return
    const row = detail.rows.find((r) => r.rowId === issue.rowId && r.runId === issue.runId)
    if (!row || row.voided || detail.page.pageId !== issue.pageId || detail.runs.at(-1)?.runId !== issue.runId) {
      closeSlicePreview()
      await loadBatch(batchId)
      ElMessage.warning('识别结果已更新，请重新选择问题条目')
      return
    }
    closeSlicePreview()
    openFixDialog(row, detail, true)
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : String(error))
  } finally {
    issueActionBusy.value = false
  }
}

async function quickAssignIssueTeacher(issue: ArchiveUiIssue, teacherKey: string): Promise<void> {
  if(!await ensureIssueBatch(issue)) return
  if (!issue.rowId || !issue.runId || !teacherKey) return
  const target = captureReview()
  if (!target.current() || issueActionBusy.value) return
  issueActionBusy.value = true
  try {
    await window.salaryApi.payrollArchive.assignRowTeacher({
      pageId: issue.pageId,
      rowId: issue.rowId,
      runId: issue.runId,
      teacherKey
    })
    invalidateRowPreview(issue.pageId)
    if (!target.current()) return
    markEditedIfPublished()
    closeProcessedIssuePreview(issue.pageId)
    ElMessage.success('已确认对应教师')
    await loadBatch(target.batchId)
  } catch (error) {
    if (target.current()) ElMessage.error(error instanceof Error ? error.message : String(error))
  } finally {
    issueActionBusy.value = false
  }
}

async function markIssueVoided(issue: ArchiveUiIssue): Promise<void> {
  if(!await ensureIssueBatch(issue)) return
  if (!issue.rowId || !issue.runId) return
  const target = captureReview()
  if (!target.current() || issueActionBusy.value) return
  issueActionBusy.value = true
  try {
    await window.salaryApi.payrollArchive.markRowVoided({
      pageId: issue.pageId,
      rowId: issue.rowId,
      runId: issue.runId,
      reason: '纸面划掉/作废'
    })
    invalidateRowPreview(issue.pageId)
    if (!target.current()) return
    markEditedIfPublished()
    closeProcessedIssuePreview(issue.pageId)
    ElMessage.success('已标记作废')
    await loadBatch(target.batchId)
  } catch (error) {
    if (target.current()) ElMessage.error(error instanceof Error ? error.message : String(error))
  } finally {
    issueActionBusy.value = false
  }
}

async function dismissIssueSuspectedVoid(issue: ArchiveUiIssue): Promise<void> {
  if(!await ensureIssueBatch(issue)) return
  if (!issue.rowId) return
  const target = captureReview()
  if (!target.current() || issueActionBusy.value) return
  issueActionBusy.value = true
  try {
    await window.salaryApi.payrollArchive.dismissSuspectedVoid({
      pageId: issue.pageId,
      rowId: issue.rowId
    })
    invalidateRowPreview(issue.pageId)
    if (!target.current()) return
    closeProcessedIssuePreview(issue.pageId)
    markEditedIfPublished()
    ElMessage.success('已确认保留有效并自动重新匹配')
    await loadBatch(target.batchId)
  } catch (error) {
    if (target.current()) ElMessage.error(error instanceof Error ? error.message : String(error))
  } finally {
    issueActionBusy.value = false
  }
}

async function skipIssueUnmatched(issue: ArchiveUiIssue): Promise<void> {
  if(!await ensureIssueBatch(issue)) return
  if (!issue.rowId) return
  const target = captureReview()
  if (!target.current() || issueActionBusy.value) return
  issueActionBusy.value = true
  try {
    await window.salaryApi.payrollArchive.setRowLocalOnly({
      pageId: issue.pageId,
      rowId: issue.rowId,
      localOnly: true
    })
    invalidateRowPreview(issue.pageId)
    if (!target.current()) return
    closeProcessedIssuePreview(issue.pageId)
    markEditedIfPublished()
    ElMessage.success('已跳过该行（仅本地留档）')
    await loadBatch(target.batchId)
  } catch (error) {
    if (target.current()) ElMessage.error(error instanceof Error ? error.message : String(error))
  } finally {
    issueActionBusy.value = false
  }
}

async function skipAllUnmatchedInBatch(): Promise<void> {
  const targets = batchIssues.value.filter((item) => item.kind === 'unmatched' && item.rowId)
  if (!targets.length) return
  const target = captureReview()
  if (!target.current() || issueActionBusy.value) return
  issueActionBusy.value = true
  try {
    for (const item of targets) {
      if (!target.current()) return
      await window.salaryApi.payrollArchive.setRowLocalOnly({
        pageId: item.pageId,
        rowId: item.rowId!,
        localOnly: true
      })
      invalidateRowPreview(item.pageId)
      if (!target.current()) return
    }
    markEditedIfPublished()
    ElMessage.success(`已一键跳过本批次全部 ${targets.length} 条查无此人记录`)
    await loadBatch(target.batchId)
  } catch (error) {
    if (target.current()) ElMessage.error(error instanceof Error ? error.message : String(error))
  } finally {
    issueActionBusy.value = false
  }
}

async function runOcrForIssuePage(issue: ArchiveUiIssue): Promise<void> {
  if(!await ensureIssueBatch(issue)) return
  const target = captureIssuePageAction(issue, 'archive.collect')
  if (!target.valid() || issueActionBusy.value || batchOcrRunning.value || ocrRunning.value || !ocrStatus.value?.available) return
  if (issuePageRecognized(issue)) {
    try {
      await ElMessageBox.confirm('将重新识别第 ' + issue.pageNo + ' 页，旧识别与复核记录保留，新版人员匹配需要重新核对。人工归属年份不变。', '重新识别整页', { type: 'warning' })
    } catch { return }
  }
  if (!target.valid() || issueActionBusy.value) return
  issueActionBusy.value = true
  try {
    const res = await window.salaryApi.payrollArchive.runPageOcr(issue.pageId)
    invalidateRowPreview(issue.pageId)
    if (!target.current()) return
    closeProcessedIssuePreview(issue.pageId)
    markEditedIfPublished()
    ElMessage.success('第 ' + issue.pageNo + ' 页识别完成：' + res.rowCount + ' 行')
    // OCR may discover new years/categories: reload summaries as well as issue rows in place.
    await refreshAll()
    if (target.current()) markEditedIfPublished()
  } catch (error) {
    if (target.current()) ElMessage.error(error instanceof Error ? error.message : String(error))
  } finally {
    issueActionBusy.value = false
  }
}

async function rematchIssuePage(issue: ArchiveUiIssue): Promise<void> {
  if(!await ensureIssueBatch(issue)) return
  const target = captureIssuePageAction(issue, 'archive.review')
  if (!target.valid() || !issuePageRecognized(issue) || issueActionBusy.value || batchOcrRunning.value || ocrRunning.value) return
  issueActionBusy.value = true
  try {
    const res = await window.salaryApi.payrollArchive.autoMatchPage(issue.pageId)
    invalidateRowPreview(issue.pageId)
    if (!target.current()) return
    closeProcessedIssuePreview(issue.pageId)
    markEditedIfPublished()
    ElMessage.success('第 ' + issue.pageNo + ' 页重配完成：就绪 ' + res.readyCount + ' 人，未匹配 ' + res.unmatchedCount + ' 条')
    await loadBatch(target.batchId)
  } catch (error) {
    if (target.current()) ElMessage.error(error instanceof Error ? error.message : String(error))
  } finally {
    issueActionBusy.value = false
  }
}

async function recallCurrentBatch(): Promise<void> {
  const batchId = selectedBatchId.value
  if (!batchId || publishBusy.value || autoUploading.value) return
  const retry = batchPublishState.value?.status === 'recalled'
  try {
    await ElMessageBox.confirm(
      retry ? `确认重试撤回批次「${batchId}」的云端查验图？` : `确认撤回批次「${batchId}」的发布状态？`,
      '撤回发布',
      { type: 'warning', confirmButtonText: '确认撤回', cancelButtonText: '取消' }
    )
  } catch {
    return
  }
  if (selectedBatchId.value !== batchId || publishBusy.value || autoUploading.value) return
  publishBusy.value = true
  try {
    if (!retry) {
      const state = await window.salaryApi.payrollArchive.recallBatch(batchId)
      if (selectedBatchId.value === batchId) batchPublishState.value = state
    }
    if (hubStatus.value?.loggedIn) {
      const hubRecall = await window.salaryApi.payrollArchive.recallBatchFromHub(
        batchId,
        '经办人在桌面端撤回批次发布'
      )
      if (hubRecall.failedCount > 0) {
        ElMessage.warning(
          `本地已撤回；云端撤回 ${hubRecall.revokedCount} 页、失败 ${hubRecall.failedCount} 页，请重试云端撤回`
        )
      } else if (hubRecall.revokedCount > 0) {
        ElMessage.success(`已撤回本批次发布状态，并同步下架服务中台 ${hubRecall.revokedCount} 页`)
      } else {
        ElMessage.success('已撤回本批次发布状态')
      }
    } else {
      ElMessage.warning('仅本地已撤回，未核实云端状态。请登录中台后重试云端撤回')
    }
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : String(error))
  } finally {
    publishBusy.value = false
  }
}

async function exportPublishPackage(): Promise<void> {
  if (!selectedBatchId.value) return
  publishBusy.value = true
  try {
    const res = await window.salaryApi.payrollArchive.exportPublishPackage(selectedBatchId.value)
    ElMessage.success(
      `已导出核验包：${res.pageCount} 页 / ${res.itemCount} 条（单页最大 ${Math.round(res.maxImageBytes / 1024)} KB）→ ${res.filePath}`
    )
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : String(error))
  } finally {
    publishBusy.value = false
  }
}

async function runAuditOriginals(): Promise<void> {
  backupBusy.value = true
  try {
    auditSummary.value = await window.salaryApi.payrollArchive.auditOriginals()
    ElMessage.success(auditSummary.value.healthy ? '原件校验全部通过' : '发现原件缺失或损坏，请查看明细')
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : String(error))
  } finally {
    backupBusy.value = false
  }
}

async function exportOfflineBackup(): Promise<void> {
  backupBusy.value = true
  try {
    const res = await window.salaryApi.payrollArchive.exportOfflineBackup()
    if (res.cancelled) return
    ElMessage.success(`已导出离线备份包（${res.originalCount ?? 0} 份原件）：${res.outputFilePath}`)
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : String(error))
  } finally {
    backupBusy.value = false
  }
}

async function restoreOfflineBackup(mode: 'fresh-directory' | 'replace-archive-only'): Promise<void> {
  try {
    await ElMessageBox.confirm(
      mode === 'fresh-directory'
        ? '仅在目标目录为空时执行换机恢复，不覆盖现有工资表。是否继续？'
        : '将用离线包覆盖当前档案索引与原件（工资表保持不动），是否继续？',
      '恢复离线工资档案包',
      { type: 'warning' }
    )
  } catch {
    return
  }
  backupBusy.value = true
  try {
    const res = await window.salaryApi.payrollArchive.restoreOfflineBackup(mode)
    if (res.cancelled) return
    ElMessage.success(`已恢复 ${res.restoredOriginals ?? 0} 份原件（去重 ${res.deduplicatedOriginals ?? 0} 份）`)
    await refreshAll()
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : String(error))
  } finally {
    backupBusy.value = false
  }
}

function selectRow(row: ArchiveRowDetail): void {
  activeRowId.value = row.rowId
}

function rosterReviewRowClass(): string { return '' }
function rosterReviewCellClass(): string { return '' }
function tableRowClassName({ row }: { row: ArchiveRowDetail }): string {
  return [row.rowId === activeRowId.value ? 'is-selected-row' : '',row.calibration?.status==='mismatch'?'is-review-pending':''].join(' ')
}

function onWatcherSwitchChange(val: string | number | boolean): void {
  void toggleWatcher(Boolean(val))
}

watch([activeRowId, previewMode, orientedOriginalUrl, maskLayout], async () => {
  if (previewMode.value === 'mask') {
    await nextTick()
    await renderWhitelistMaskCanvas()
  }
})

watch(
  () => props.active,
  (isActive) => {
    if (isActive) {
      void refreshAll().then(()=>scheduleAutomaticArchiveCycle())
      if (!pollTimer) {
        pollTimer = window.setInterval(() => {
          if (props.active && (activeTab.value === 'workspace' || activeTab.value==='issues')) {
            void refreshWatcherOnly()
          }
        }, 4000)
      }
    } else if (pollTimer) {
      window.clearInterval(pollTimer)
      pollTimer = null
    }
  },
  { immediate: true }
)

watch(
  archiveStatusNotices,
  (notices) => {
    emit('archive-notices', notices)
  },
  { immediate: true, deep: true }
)

onMounted(() => {
  if(typeof window.setInterval==='function') { automaticTimer=window.setInterval(()=>void runAutomaticArchiveCycle(),30000) }
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener(ARCHIVE_AUTO_UPLOAD_EVENT, onExternalAutoUploadSettingChanged)
  }
})

watch([() => [...props.permissions].sort().join('|'), () => props.refreshKey], () => {
  clearArchiveSensitiveState()
  if (props.active && hasPerm('archive.view')) void refreshAll()
})

onBeforeUnmount(() => {
  if(automaticTimer!==undefined)window.clearInterval(automaticTimer)
  if(automaticDelay!==undefined)window.clearTimeout(automaticDelay)
  clearArchiveSensitiveState()
  if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
    window.removeEventListener(ARCHIVE_AUTO_UPLOAD_EVENT, onExternalAutoUploadSettingChanged)
  }
  if (pollTimer) {
    window.clearInterval(pollTimer)
    pollTimer = null
  }
})
</script>

<template>
  <div
    class="archive-page"
    :class="{ 'is-dragging': isDraggingFiles }"
    @dragover.prevent="isDraggingFiles = true"
    @dragleave.prevent="isDraggingFiles = false"
    @drop.prevent="handleFileDrop"
  >
    <!-- 顶部单行导航与核心操作 -->
    <header class="archive-topbar">
      <div class="topbar-left">
        <h2 class="topbar-title">工资档案</h2>
        <div class="nav-pills">
          <button
            type="button"
            class="nav-pill"
            :class="{ active: activeTab === 'workspace' }"
            @click="openArchiveMainTab"
          >
            档案库
          </button>
          <button
            type="button"
            class="nav-pill"
            :class="{ active: activeTab === 'issues' }"
            @click="openIssuesTab"
          >
            待办中心
            <span v-if="coreIssueCount > 0" class="pill-count">{{ coreIssueCount }}</span>
          </button>
          <button
            type="button"
            class="nav-pill"
            :class="{ active: activeTab === 'person' }"
            @click="activeTab = 'person'"
          >
            按人查档
          </button>
        </div>
      </div>

      <div class="topbar-right">
        <span v-if="watcherStatus && watcherStatus.processingCount > 0" class="watcher-busy">
          正在识别 {{ watcherStatus.processingCount }} 项…
        </span>
        <span v-else-if="autoUploadAfterOcr && autoSyncStatus === 'failed'" class="watcher-busy" title="自动上传失败，稍后自动重试">
          上传失败 · 自动重试
        </span>
        <span v-else class="watcher-busy" :title="autoBackupError || '本地档案自动备份'">
          {{ autoBackupStatus === 'failed' ? '备份异常' : autoBackupStatus === 'saved' ? '已备份' : '自动备份' }}
        </span>
        <el-button v-if="canCollect" size="small" type="primary" @click="pickAndImportFiles">
          导入图片
        </el-button>
        <el-button v-if="autoUploadAfterOcr && autoSyncStatus==='failed' && canReview" size="small" text @click="openHubDialog">连接检查</el-button>
      </div>
    </header>

    <!-- 视图 1：工资档案 - 逐页原图核对与发布 -->
    <template v-if="activeTab === 'workspace' && archiveViewMode === 'pages'">
      <div class="roster-toolbar">
        <div class="roster-filters">
          <el-radio-group
            :model-value="archiveViewMode"
            size="small"
            @update:model-value="(val: string | number | boolean | undefined) => switchArchiveViewMode(val === 'pages' ? 'pages' : 'roster')"
          >
            <el-radio-button value="roster">电子花名册</el-radio-button>
            <el-radio-button value="pages">原件</el-radio-button>
          </el-radio-group>
          <el-select v-model="libraryYear" size="small" style="width:124px"><el-option label="全部年份" value="all"/><el-option v-for="yr in availableAllYears" :key="yr" :label="yearText(yr)" :value="yr"/></el-select>
          <el-select v-model="libraryType" size="small" style="width:142px"><el-option label="全部变动类型" value="all"/><el-option v-for="opt in BATCH_CHANGE_TYPE_OPTIONS.filter(o=>o.value)" :key="opt.value" :label="opt.label" :value="opt.value"/></el-select>
          <span class="toolbar-count">共 {{ libraryFiltered.length }} 张原件</span>
        </div>
        <div class="roster-actions" v-if="selectedBatchId && batchPublishState">
          <el-button v-if="batchOcrRunning" size="small" type="danger" @click="cancelBatchOcr">中止识别</el-button>
          <el-dropdown v-if="canReview || canExport" trigger="click" @command="handleBatchCommand">
            <el-button size="small" text>高级操作</el-button>
            <template #dropdown><el-dropdown-menu>
              <el-dropdown-item v-if="canExport" command="export-pkg">导出核验包</el-dropdown-item>
              <el-dropdown-item v-if="autoUploadAfterOcr && canReview" command="recall" :disabled="publishBusy || autoUploading">撤回本批次发布</el-dropdown-item>
              <el-dropdown-item v-if="autoUploadAfterOcr && canReview && batchPublishState.status==='recalled'" command="resume">恢复本批次同步</el-dropdown-item>
            </el-dropdown-menu></template>
          </el-dropdown>
        </div>
      </div>

      <!-- 主体三栏：占满剩余高度 -->
      <div class="workspace-grid" :class="{ 'is-empty-stage': !selectedBatchId }">
        <aside class="sidebar-pane">
          <div class="sidebar-main" v-loading="libraryPageLoading">
            <div class="pane-title">原件图片（{{ libraryFiltered.length }}）</div>
            <div class="page-list">
              <div v-for="p in libraryFiltered" :key="p.pageId" class="list-item page-item-card"
                :class="{active:p.pageId===selectedPageId}" @click="openLibraryPage(p)">
                <div class="page-item-top">
                  <span class="item-main">第 {{ p.pageNo }} 页 · {{ readablePageYearsLabel(p.batchId, p.pageId) }}</span>
                  <span class="page-item-status" :class="{ 'is-warn': p.needsOrientationReview, 'is-ok': !p.needsOrientationReview && p.runCount > 0 }">
                    {{ p.needsOrientationReview ? '待处理' : p.runCount ? '已识别' : '待识别' }}
                  </span>
                </div>
                <span class="item-sub">
                  {{ readablePageTypeLabel(p.batchId, p.pageId) || '未分类' }} · {{ p.rowCount ? `${p.rowCount}行` : p.pageId.slice(0, 6) }}
                </span>
              </div>
            </div>
          </div>
        </aside>

        <section v-if="!selectedBatchId" class="empty-stage-pane">
          <div class="empty-stage-card">
            <strong>拖入工资档案扫描件，或点击「导入图片」</strong>
            <p>也可将整批照片连同文件夹复制到「数据导入」，系统会自动查重、识别并按起薪年度整理。</p>
            <el-button v-if="canCollect" type="primary" @click="pickAndImportFiles">
              导入图片
            </el-button>
            <span>从左侧按年份及变动类型选择原件。</span>
          </div>
        </section>

        <template v-else>

        <!-- 中间精简人员表 -->
        <section class="rows-pane">
          <div class="pane-toolbar">
            <div class="pane-toolbar-left">
              <span>{{ currentPageNo ? `第 ${currentPageNo} 页` : '识别明细' }}（{{ visibleRunRows.length }} 条）</span>
              <el-checkbox v-if="hiddenNonMainCount > 0" v-model="showNonMainRows" size="small">
                显示表头/合计 ({{ hiddenNonMainCount }})
              </el-checkbox>
            </div>
            <div class="toolbar-btns">
              <el-button
                v-if="canReview && suggestedNameFixRowsOnPage.length > 0"
                size="small"
                type="warning"
                plain
                @click="applyAllSuggestedNameFixesOnPage"
              >
                确认历史纠错({{ suggestedNameFixRowsOnPage.length }})
              </el-button>
              <el-button
                v-if="canReview && unmatchedRowsOnPage.length > 0"
                size="small"
                text
                type="primary"
                @click="skipAllUnmatchedOnPage"
              >
                跳过查无此人({{ unmatchedRowsOnPage.length }})
              </el-button>
            </div>
          </div>

          <div class="table-fill">
            <el-table
              :data="visibleRunRows"
              size="small"
              height="100%"
              highlight-current-row
              :row-class-name="tableRowClassName"
              @row-click="selectRow"
            >
              <el-table-column label="#" width="38" align="center">
                <template #default="{ row }">{{ row.rowIndex + 1 }}</template>
              </el-table-column>
              <el-table-column label="姓名" width="94">
                <template #default="{ row }">
                  <div class="name-main">{{ row.matchedTeacher?.name || row.structured?.name || '-' }}</div>
                  <div v-if="row.matchedTeacher?.identityLast4" class="cell-sub">
                    尾号 {{ row.matchedTeacher.identityLast4 }}
                  </div>
                </template>
              </el-table-column>
              <el-table-column label="状态与说明" min-width="200">
                <template #default="{ row }">
                  <div class="status-line">
                    <el-tag :type="matchStatusBadge(row.matchStatus).type" size="small" effect="light">
                      {{ matchStatusBadge(row.matchStatus).label }}
                    </el-tag>
                    <span class="cell-summary">{{ row.structured?.changeSummary || '' }}</span>
                  </div>
                  <div
                    v-if="conciseRowNote(row)"
                    class="cell-note"
                    :class="{ 'is-danger': row.matchStatus === 'duplicate_name' }"
                  >
                    {{ conciseRowNote(row) }}
                  </div>
                  <div v-if="row.latestRevision && /^OCR(?:标准双向|双重算式)核验/.test(row.latestRevision.reviewer)" class="cell-note" style="color:#16794b">
                    已自动修正（保留原识别值）
                  </div>
                  <div
                    v-if="row.calibration?.status === 'mismatch' && row.calibration.issues.length > 0"
                    class="cell-note is-calibration-warn"
                  >
                    标准校验：{{ row.calibration.issues[0].message }}
                    <span v-if="row.calibration.issues.length > 1">（共 {{ row.calibration.issues.length }} 项）</span>
                  </div>
                  <div
                    v-if="canReview && row.matchStatus === 'unmatched' && row.suggestedNameCorrection"
                    class="dup-candidates"
                  >
                    <el-button
                      size="small"
                      type="warning"
                      plain
                      @click.stop="applySuggestedNameCorrection(row)"
                    >
                      确认改为「{{ row.suggestedNameCorrection.targetName }}」（曾纠错：{{ row.suggestedNameCorrection.wrongName }}）
                    </el-button>
                  </div>
                  <div
                    v-if="canReview && row.matchStatus === 'duplicate_name' && row.duplicateCandidates?.length"
                    class="dup-candidates"
                  >
                    <el-button
                      v-for="cand in row.duplicateCandidates"
                      :key="cand.key"
                      size="small"
                      type="danger"
                      plain
                      @click.stop="quickAssignTeacher(row, cand.key)"
                    >
                      {{ cand.name }}（{{ cand.workStartMonth || cand.category }}{{ cand.identityLast4 ? ' · ' + cand.identityLast4 : '' }}）
                    </el-button>
                  </div>
                </template>
              </el-table-column>
              <el-table-column label="操作" width="158" align="right" fixed="right">
                <template #default="{ row }">
                  <div class="row-actions" @click.stop>
                    <template v-if="row.matchStatus === 'suspected_void' && canReview">
                      <el-button size="small" type="danger" link @click="markVoided(row)">作废</el-button>
                      <el-button size="small" type="success" link @click="dismissSuspectedVoid(row)">保留</el-button>
                    </template>
                    <template v-else-if="row.matchStatus === 'unmatched' && canReview">
                      <el-button size="small" type="primary" link @click="openFixDialog(row, pageDetail, true)">改名</el-button>
                      <el-button size="small" link @click="openAssignDialog(row)">手选</el-button>
                      <el-button size="small" link @click="toggleLocalOnly(row, true)">跳过</el-button>
                    </template>
                    <template v-else-if="row.matchStatus === 'local_only' && canReview">
                      <el-button size="small" type="primary" link @click="toggleLocalOnly(row, false)">恢复</el-button>
                    </template>
                    <template v-else-if="row.matchStatus === 'ready'">
                      <el-button v-if="canReview && row.kind === 'main'" size="small" link @click="openFixDialog(row, pageDetail, true)">改名</el-button>
                      <el-button
                        v-if="canReview && row.calibration?.status === 'mismatch'"
                        size="small"
                        type="warning"
                        link
                        @click="openFixDialog(row)"
                      >
                        校准
                      </el-button>
                      <el-button size="small" link @click="openHistoryLookup(row)">历史</el-button>
                      <el-button v-if="canReview" size="small" type="danger" link @click="markVoided(row)">作废</el-button>
                    </template>
                    <template v-else-if="row.matchStatus === 'duplicate_name' && canReview">
                      <el-button size="small" link @click="openFixDialog(row, pageDetail, true)">改名</el-button>
                      <el-button size="small" type="danger" link @click="markVoided(row)">作废</el-button>
                    </template>
                  </div>
                </template>
              </el-table-column>
            </el-table>
          </div>
        </section>

        <!-- 右侧大画幅原图 / 遮罩预览 -->
        <section class="preview-pane">
          <div class="pane-toolbar preview-unified-toolbar">
            <div class="preview-toolbar-left">
              <el-radio-group v-model="previewMode" size="small">
                <el-radio-button value="original">原图对照</el-radio-button>
                <el-radio-button value="mask" :disabled="hasPendingRotation">教师遮罩</el-radio-button>
              </el-radio-group>
              <div class="preview-actions" v-if="orientedOriginalUrl">
                <el-button
                  size="small"
                  text
                  title="左旋 90°"
                  :disabled="rotatingPreview || ocrRunning"
                  @click="rotatePreview(3)"
                >
                  ↺ 左旋90°
                </el-button>
                <el-button
                  size="small"
                  text
                  title="右旋 90°"
                  :disabled="rotatingPreview || ocrRunning"
                  @click="rotatePreview(1)"
                >
                  ↻ 右旋90°
                </el-button>
                <el-button
                  v-if="canCollect && (hasPendingRotation || pageDetail?.orientationReview)"
                  size="small"
                  type="primary"
                  :loading="ocrRunning"
                  :disabled="!ocrStatus?.available"
                  @click="runPageOcrNow(previewTurn)"
                >
                  按当前方向重识
                </el-button>
                <el-button size="small" text @click="originalZoomOpen = true">放大</el-button>
              </div>
            </div>
            <div class="preview-actions" v-if="selectedPageId">
              <el-button v-if="canReview" size="small" type="primary" plain
                :loading="pageYearSaving" @click="openPageYearDialog(selectedPageId, selectedBatchId)">
                归属年份：{{ (currentBatchSummary?.pageYears?.[selectedPageId] ?? [0]).map(yearText).join('、') }}
                {{ currentBatchSummary?.pageYearOverrides?.[selectedPageId] ? '（人工）' : '' }}
              </el-button>
              <el-button v-if="canReview && currentRunRows.length" size="small" text
                title="按最新规则重算表头、标准核验与匹配，不重跑 OCR，不覆盖人工修改"
                :loading="recomputeBusy" :disabled="ocrRunning || issueActionBusy"
                @click="recomputeArchiveRulesAction([selectedPageId])">
                规则重算
              </el-button>
              <el-button v-if="canCollect" size="small" text :loading="ocrRunning"
                :disabled="!ocrStatus?.available" @click="confirmPageOcr">
                重新识别
              </el-button>
              <el-button v-if="canReview && currentRunRows.length" size="small" text
                :disabled="ocrRunning" @click="autoMatchCurrentPage">
                重新匹配人员
              </el-button>
            </div>
          </div>

          <div v-if="pageDetail?.orientationReview" class="rotate-pending-bar">
            <span>{{ pageDetail.orientationReview.message }}。请旋转至正向后点击「按当前方向重识」。</span>
            <details v-if="canViewOriginal && pageDetail.orientationReview.rows.length">
              <summary>候选文字（仅供核对）</summary>
              <div style="max-height: 120px; overflow: auto; overflow-wrap: anywhere">
                <div v-for="(cells, i) in pageDetail.orientationReview.rows" :key="i">{{ cells.join(' ') }}</div>
              </div>
            </details>
          </div>
          <div v-else-if="hasPendingRotation" class="rotate-pending-bar">
            <span>已手动调整画面方向（{{ previewTurn * 90 }}°），确认画面端正后请点击</span>
            <el-button
              v-if="canCollect"
              size="small"
              type="primary"
              link
              :loading="ocrRunning"
              :disabled="!ocrStatus?.available"
              @click="runPageOcrNow(previewTurn)"
            >
              按当前方向重新识别
            </el-button>
          </div>

          <div
            v-if="pageDetail?.layoutMeta?.perspectiveCorrected && pageDetail.layoutMeta.perspectiveReviewStatus !== 'confirmed'"
            class="rotate-pending-bar"
          >
            <span>本页经 OpenCV 透视矫正重识，当前禁止发布；请对照原图四边形定位核对姓名与金额后确认复核。</span>
            <el-button
              v-if="canReview"
              size="small"
              type="warning"
              :disabled="ocrRunning"
              @click="confirmPerspectiveReviewAction"
            >
              确认复核无误
            </el-button>
          </div>

          <div class="preview-body" v-loading="originalLoading || rotatingPreview">
            <template v-if="!canViewOriginal">
              <div class="empty-hint">当前账号无原件查看权限</div>
            </template>
            <template v-else-if="!orientedOriginalUrl">
              <div class="empty-hint">选择左侧页码查看扫描原件</div>
            </template>
            <template v-else-if="previewMode === 'mask'">
              <div v-if="!maskLayout" class="empty-hint">本页尚未识别</div>
              <div v-else-if="maskLayout.maskBlockedReason" class="empty-hint">
                {{ maskLayout.maskBlockedReason }}
              </div>
              <div v-else class="mask-preview-box">
                <div class="mask-caption">
                  <strong>{{ activeRow?.matchedTeacher?.name || activeRow?.structured?.name || '未选中行' }}</strong>
                  <span v-if="activeRow?.matchedTeacher?.identityLast4">（尾号 {{ activeRow.matchedTeacher.identityLast4 }}）</span>
                  · 仅放行表头、红章与本人行
                </div>
                <div v-if="maskPreviewError" class="empty-hint">{{ maskPreviewError }}</div>
                <canvas ref="maskCanvasRef" class="mask-canvas" />
              </div>
            </template>
            <template v-else>
              <div class="original-svg-wrap">
                <img :src="orientedOriginalUrl" class="original-img" alt="工资档案原件" />
                <svg
                  v-if="!hasPendingRotation && pageDetail?.layoutMeta && pageDetail.layoutMeta.bands.length"
                  class="original-overlay"
                  :viewBox="`0 0 ${pageDetail.layoutMeta.width} ${pageDetail.layoutMeta.height}`"
                  preserveAspectRatio="none"
                >
                  <g v-for="row in currentRunRows" :key="row.rowId">
                    <polygon
                      v-if="pageDetail.layoutMeta.rowQuads?.[row.rowIndex]"
                      :points="quadToSvgPoints(pageDetail.layoutMeta.rowQuads[row.rowIndex])"
                      :fill="rowBoxColor(row).fill"
                      :stroke="rowBoxColor(row).stroke"
                      stroke-width="2"
                      style="cursor: pointer"
                      @click="selectRow(row)"
                    />
                    <rect
                      v-else-if="pageDetail.layoutMeta.bands[row.rowIndex]"
                      :x="pageDetail.layoutMeta.xs[0] ?? 0"
                      :y="pageDetail.layoutMeta.bands[row.rowIndex][0]"
                      :width="(pageDetail.layoutMeta.xs[pageDetail.layoutMeta.xs.length - 1] ?? pageDetail.layoutMeta.width) - (pageDetail.layoutMeta.xs[0] ?? 0)"
                      :height="Math.max(4, pageDetail.layoutMeta.bands[row.rowIndex][1] - pageDetail.layoutMeta.bands[row.rowIndex][0])"
                      :fill="rowBoxColor(row).fill"
                      :stroke="rowBoxColor(row).stroke"
                      stroke-width="2"
                      style="cursor: pointer"
                      @click="selectRow(row)"
                    />
                  </g>
                </svg>
              </div>
            </template>
          </div>
        </section>
        </template>
      </div>
    </template>

    <!-- 视图 1（默认）：工资档案 - 连续明细（点击人员行悬浮显示原图切片 + 导出双 Sheet Excel） -->
    <div v-else-if="activeTab === 'workspace' && archiveViewMode === 'roster'" class="roster-panel" v-loading="rosterLoading">
      <div class="roster-toolbar">
        <div class="roster-filters">
          <el-radio-group
            :model-value="archiveViewMode"
            size="small"
            @update:model-value="(val: string | number | boolean | undefined) => switchArchiveViewMode(val === 'pages' ? 'pages' : 'roster')"
          >
            <el-radio-button value="roster">电子花名册</el-radio-button>
            <el-radio-button value="pages">原件</el-radio-button>
          </el-radio-group>
          <el-select
            v-model="rosterYear"
            size="small"
            style="width: 112px"
            @change="rosterBatchId = ''; loadRosterTable()"
          >
            <el-option label="全部年份" value="all" />
            <el-option v-for="yr in availableAllYears" :key="yr" :label="yearText(yr)" :value="yr" />
          </el-select>
          <el-select
            v-model="rosterChangeType"
            size="small"
            style="width: 136px"
            @change="rosterBatchId = ''; loadRosterTable()"
          >
            <el-option label="全部变动类型" value="all" />
            <el-option
              v-for="opt in BATCH_CHANGE_TYPE_OPTIONS.filter((o) => o.value)"
              :key="opt.value"
              :label="opt.label"
              :value="opt.value"
            />
          </el-select>
          <el-input
            v-model="rosterKeyword"
            size="small"
            clearable
            placeholder="搜姓名 / 编号 / 尾号"
            style="width: 168px"
            @keyup.enter="loadRosterTable"
            @clear="loadRosterTable"
          />
          <el-button size="small" type="primary" plain @click="loadRosterTable">查询</el-button>
          <span v-if="rosterKeyword.trim() && rosterYear !== 'all'" class="roster-year-hint">
            当前仅查 {{ yearText(Number(rosterYear)) }}
            <el-button size="small" type="primary" link @click="rosterYear = 'all'; rosterBatchId = ''; loadRosterTable()">
              改查全部年份
            </el-button>
          </span>
        </div>
        <div class="roster-actions">
          <el-switch v-model="changesOnly" active-text="仅显示变动项" inactive-text="全部项目" size="small" />
          <el-button
            v-if="canExport"
            size="small"
            type="success"
            :loading="rosterExporting"
            :disabled="!rosterTable || rosterTable.rowCount === 0"
            @click="exportRosterExcelAction"
          >
            导出花名册 Excel
          </el-button>
        </div>
      </div>

      <div v-if="rosterExportResult" class="roster-export-banner">
        <span>
          已导出：<strong>{{ rosterExportResult.fileName }}</strong>（打印版 {{ rosterExportResult.pageCount }} 页 + 连续明细表，共 {{ rosterExportResult.rowCount }} 人）
        </span>
        <el-button size="small" type="primary" link @click="openExportedFile(rosterExportResult.filePath)">
          打开 Excel
        </el-button>
      </div>

      <div v-if="rosterTable" class="roster-summary-strip">
        <strong>{{ rosterTable.rosterTitle }}</strong>
        <span>共 <b>{{ rosterTable.rowCount }}</b> 人（点击任意人员行可悬浮查看原件切片）</span>
        <span>月增资合计：<b>{{ fmtRosterNum(rosterTable.totalMonthlyDelta) }}</b> 元</span>
        <span v-if="rosterTable.totalBackpayAmount > 0">补发合计：<b>{{ fmtRosterNum(rosterTable.totalBackpayAmount) }}</b> 元</span>
      </div>

      <el-table
        v-if="rosterTable"
        :data="rosterTable.rows"
        border
        stripe
        size="small"
        :height="rosterTable.rowCount > rosterPageSize ? 'calc(100vh - 290px)' : 'calc(100vh - 255px)'"
        class="roster-table is-clickable-rows"
        :row-class-name="rosterReviewRowClass"
        :cell-class-name="rosterReviewCellClass"
        @row-click="(row: ArchiveRosterRowItem) => openRowSlicePreview(row)"
      >
        <el-table-column prop="seq" label="序号" width="54" align="center" fixed />
        <el-table-column prop="personCode" label="编号" width="68" align="center" fixed />
        <el-table-column prop="name" label="姓名" width="76" align="center" fixed />
        <el-table-column prop="gender" label="性别" width="48" align="center" />
        <el-table-column prop="workStartYm" label="工作时间" width="84" align="center" />
        <el-table-column v-if="rosterTable.rosterKind !== 'new_hire_grade'" prop="workingYears" label="工作年限" width="72" align="center" />
        <el-table-column prop="schoolingYears" label="应计学龄" width="72" align="center" />
        <el-table-column prop="education" label="最高学历" width="82" align="center" />

        <el-table-column v-for="side in (visiblePayItems.length ? paySides : [])" :key="side.key" :label="side.label" align="center">
          <el-table-column v-for="item in visiblePayItems" :key="item.before" :label="item.label" width="78" align="right">
            <template #default="{ row }">{{ payDisplay(row, item, side.key) }}</template>
          </el-table-column>
        </el-table-column>

        <el-table-column label="月增资额" width="74" align="right">
          <template #default="{ row }">
            <strong class="roster-delta">{{ fmtRosterNum(row.monthlyDelta) }}</strong>
          </template>
        </el-table-column>
        <el-table-column prop="effectiveYm" label="起薪年月" width="82" align="center" />
        <el-table-column label="补发月数" width="66" align="center">
          <template #default="{ row }">{{ row.backpayMonths ?? '--' }}</template>
        </el-table-column>
        <el-table-column label="补发金额" width="76" align="right">
          <template #default="{ row }">{{ fmtRosterNum(row.backpayAmount) }}</template>
        </el-table-column>
        <el-table-column label="操作" width="108" align="center" fixed="right">
          <template #default="{ row }">
            <el-button
              size="small"
              link
              type="primary"
              :disabled="!canReview"
              @click.stop="editArchiveRecord(row as ArchiveRosterRowItem)"
            >
              修正
            </el-button>
            <el-button
              size="small"
              link
              @click.stop="jumpToPersonHistory((row as ArchiveRosterRowItem).name)"
            >
              履历
            </el-button>
          </template>
        </el-table-column>
      </el-table>
      <el-pagination v-if="rosterTable && rosterTable.rowCount > rosterPageSize" v-model:current-page="rosterPage" @current-change="loadRosterTable"
        :total="rosterTable.rowCount" :page-size="rosterPageSize" layout="prev, pager, next, total" small />
    </div>

    <!-- 视图 1.6：按人查档（个人历年工资变动完整履历 + 原件切片对照） -->
    <div v-else-if="activeTab === 'person'" class="person-search-panel">
      <div class="person-search-bar">
        <el-input
          v-model="personSearchKeyword"
          size="small"
          clearable
          placeholder="输入教职工姓名、人员编号或身份证后 4 位，跨全年度查看完整工资变动履历"
          style="width: 360px"
          @keyup.enter="searchPersonArchiveAction"
        />
        <el-button size="small" type="primary" :loading="personSearchLoading" @click="searchPersonArchiveAction">
          查找全部档案
        </el-button>
        <span v-if="personSearchExecuted" class="person-search-count">
          共找到 <b>{{ personGroups.length }}</b> 人 / <b>{{ personRecords.length }}</b> 条历年变动记录
        </span>
      </div>

      <div v-if="personGroups.length > 1" class="person-group-bar">
        <span class="person-quick-label">切换教职工：</span>
        <button
          v-for="g in personGroups"
          :key="g.key"
          type="button"
          class="person-group-pill"
          :class="{ active: activePersonGroup?.key === g.key }"
          @click="selectPersonGroup(g.key)"
        >
          <strong>{{ g.name }}</strong>
          <span v-if="g.personCode">{{ g.personCode }}</span>
          <span v-else-if="g.identityLast4">尾号{{ g.identityLast4 }}</span>
          <span class="pill-mini">{{ g.records.length }}条</span>
        </button>
      </div>

      <div v-if="activePersonGroup && activePersonStats" class="person-summary-strip">
        <div class="person-summary-main">
          <strong>{{ activePersonGroup.name }}</strong>
          <span v-if="activePersonGroup.personCode">编号 {{ activePersonGroup.personCode }}</span>
          <span v-if="activePersonGroup.identityLast4">尾号 {{ activePersonGroup.identityLast4 }}</span>
          <span v-if="activePersonStats.workingYears">工龄 {{ activePersonStats.workingYears }}</span>
          <span v-if="activePersonStats.education">{{ activePersonStats.education }}</span>
          <span>变动 <b>{{ activePersonStats.count }}</b> 次（{{ activePersonStats.spanText }}）</span>
          <span v-if="activePersonStats.firstPost || activePersonStats.latestPost">
            岗位：<b>{{ formatBeforeAfterText(activePersonStats.firstPost, activePersonStats.latestPost) }}</b>
          </span>
          <span v-if="activePersonStats.firstGrade || activePersonStats.latestGrade">
            薪级：<b>{{ formatBeforeAfterText(activePersonStats.firstGrade, activePersonStats.latestGrade) }}</b>
          </span>
          <span class="roster-delta">累计月增资：<b>{{ fmtRosterNum(activePersonStats.totalDelta) }}</b> 元</span>
        </div>
        <div class="person-summary-actions">
          <el-button
            size="small"
            plain
            @click="personTimelineOrder = personTimelineOrder === 'asc' ? 'desc' : 'asc'"
          >
            {{ personTimelineOrder === 'asc' ? '时间：早→晚' : '时间：新→旧' }}
          </el-button>
          <el-button
            v-if="canExport"
            size="small"
            type="success"
            plain
            :loading="personExporting"
            @click="exportActivePersonExcel"
          >
            导出此人变动表
          </el-button>
        </div>
      </div>

      <div class="person-search-body">
        <div class="person-timeline-pane" v-loading="personSearchLoading">
          <el-empty
            v-if="!personSearchExecuted"
            description="输入教职工姓名、人员编号或身份证后 4 位查询历年工资变动完整履历"
            :image-size="64"
          />
          <el-empty
            v-else-if="activePersonTimelineRecords.length === 0"
            description="未找到匹配的已识别档案记录"
            :image-size="64"
          />
          <el-table
            v-else
            :data="activePersonTimelineRecords"
            size="small"
            border
            height="100%"
            highlight-current-row
            class="is-clickable-rows"
            :row-class-name="personRecordRowClass"
            @row-click="(row: ArchivePersonRecordItem) => selectPersonArchiveRecord(row)"
          >
            <el-table-column label="起薪 / 年份" width="92" align="center" fixed>
              <template #default="{ row }">
                <div class="person-ym-main">{{ row.effectiveYm || yearText(row.archiveYear) }}</div>
                <div class="cell-sub">{{ yearText(row.archiveYear) }}</div>
              </template>
            </el-table-column>
            <el-table-column label="变动类型 / 来源" min-width="116">
              <template #default="{ row }">
                <div class="person-type-line">
                  <el-tag size="small" effect="plain">{{ batchChangeTypeLabel(row.changeType, true) || '档案' }}</el-tag>
                  <span class="cell-sub">第{{ row.pageNo }}页</span>
                </div>
                <div class="cell-sub person-batch-ellipsis" :title="row.batchTitle">{{ row.batchTitle }}</div>
              </template>
            </el-table-column>
            <el-table-column label="岗位（前→后）" min-width="120" align="center">
              <template #default="{ row }">{{ formatBeforeAfterText(row.beforePostLevel, row.afterPostLevel) }}</template>
            </el-table-column>
            <el-table-column label="岗位工资" width="108" align="right">
              <template #default="{ row }">{{ formatBeforeAfterAmount(row.beforePostSalary, row.afterPostSalary) }}</template>
            </el-table-column>
            <el-table-column label="薪级（前→后）" width="102" align="center">
              <template #default="{ row }">{{ formatBeforeAfterText(row.beforeGradeLevel, row.afterGradeLevel) }}</template>
            </el-table-column>
            <el-table-column label="薪级工资" width="108" align="right">
              <template #default="{ row }">{{ formatBeforeAfterAmount(row.beforeGradeSalary, row.afterGradeSalary) }}</template>
            </el-table-column>
            <el-table-column label="小计（前→后）" width="118" align="right">
              <template #default="{ row }">{{ formatBeforeAfterAmount(row.beforeSubtotal, row.afterSubtotal) }}</template>
            </el-table-column>
            <el-table-column label="月增资" width="72" align="right">
              <template #default="{ row }">
                <strong class="roster-delta">{{ fmtRosterNum(row.monthlyDelta) }}</strong>
              </template>
            </el-table-column>
            <el-table-column label="补发" width="84" align="right">
              <template #default="{ row }">
                <span v-if="row.backpayAmount !== null && row.backpayAmount !== undefined">
                  {{ fmtRosterNum(row.backpayAmount) }}
                  <span v-if="row.backpayMonths" class="cell-sub">({{ row.backpayMonths }}月)</span>
                </span>
                <span v-else>--</span>
              </template>
            </el-table-column>
            <el-table-column label="状态" width="68" align="center">
              <template #default="{ row }">
                <el-tag v-if="row.autoCorrectedFields?.length" size="small" type="success" :title="row.autoCorrectedFields.join('、')">已核</el-tag>
                <span v-else class="cell-sub">正常</span>
              </template>
            </el-table-column>
          </el-table>
        </div>

        <div class="person-preview-pane" v-loading="personPreviewLoading">
          <div v-if="activePersonRecord" class="person-preview-header">
            <span class="person-preview-title">
              <strong>{{ activePersonRecord.name }}</strong> · {{ activePersonRecord.effectiveYm || yearText(activePersonRecord.archiveYear) }} ·
              第 {{ activePersonRecord.pageNo }} 页
            </span>
            <div class="person-preview-btns">
              <el-radio-group v-if="personSliceUrl" v-model="personPreviewMode" size="small">
                <el-radio-button value="slice">本人切片</el-radio-button>
                <el-radio-button value="full">整页原图</el-radio-button>
              </el-radio-group>
              <el-button
                v-if="canReview"
                size="small"
                plain
                @click="editArchiveRecord(activePersonRecord)"
              >
                修正本行
              </el-button>
              <el-button
                size="small"
                type="primary"
                plain
                @click="openRowSlicePreview(activePersonRecord)"
              >
                核对与修改
              </el-button>
            </div>
          </div>
          <div v-if="personPreviewUrl" class="person-preview-img-wrap">
            <img
              v-if="personPreviewMode === 'slice' && personSliceUrl"
              :src="personSliceUrl"
              class="person-preview-img"
              alt="本人档案切片"
            />
            <div v-else class="original-svg-wrap">
              <img :src="personPreviewUrl" class="person-preview-img" alt="档案原图" />
              <svg
                v-if="activePersonHighlightBand"
                class="original-overlay"
                :viewBox="`0 0 ${activePersonHighlightBand.width} ${activePersonHighlightBand.height}`"
                preserveAspectRatio="none"
              >
                <rect
                  :x="activePersonHighlightBand.x"
                  :y="activePersonHighlightBand.y"
                  :width="activePersonHighlightBand.w"
                  :height="activePersonHighlightBand.h"
                  fill="rgba(22, 163, 74, 0.18)"
                  stroke="#16a34a"
                  stroke-width="3"
                />
              </svg>
            </div>
          </div>
          <el-empty v-else description="点击左侧任意变动记录预览原件切片" :image-size="64" />
        </div>
      </div>
    </div>

    <!-- 视图 2：待办中心 -->
    <div v-else-if="activeTab === 'issues'" class="issues-panel" v-loading="issueActionBusy">
      <div class="issues-metrics">
        <button :class="{ active: issueFilter === 'all' }" @click="setIssueFilter('all')"><strong>{{ coreIssueCount }}</strong> 全部待核</button>
        <button :class="{ active: issueFilter === 'page_error' }" @click="setIssueFilter('page_error')"><strong>{{ issueTotal('page_error') }}</strong> 整页异常</button>
        <button :class="{ active: issueFilter === 'year_unconfirmed' }" @click="setIssueFilter('year_unconfirmed')"><strong>{{ issueTotal('year_unconfirmed') }}</strong> 年份待确认</button>
        <button :class="{ active: issueFilter === 'salary_check' }" @click="setIssueFilter('salary_check')"><strong>{{ issueTotal('salary_check') }}</strong> 工资核验</button>
        <button v-if="autoUploadAfterOcr && issueTotal('sync_failed') > 0" :class="{ active: issueFilter === 'sync_failed' }" @click="setIssueFilter('sync_failed')"><strong>{{ issueTotal('sync_failed') }}</strong> 上传失败</button>
        <span class="metrics-divider" />
        <button :class="{ active: issueFilter === 'person_pending' || issueFilter === 'unmatched' || issueFilter === 'duplicate_name' }" @click="setIssueFilter('person_pending')"><strong>{{ issueTotal('person_pending') }}</strong> 人员待核</button>
        <button :class="{ active: issueFilter === 'discarded' }" @click="setIssueFilter('discarded')"><strong>{{ discardedPages.length }}</strong> 弃用档案</button>
      </div>
      <div v-if="issueFilter !== 'discarded'" class="issues-filter-bar">
        <div class="issues-toolbar-left">
          <el-select v-model="issueYear" size="small" style="width:120px"><el-option label="全部年份" value="all"/><el-option v-for="yr in availableAllYears" :key="yr" :label="yearText(yr)" :value="yr"/></el-select>
          <el-select v-model="issueChangeType" size="small" style="width:140px"><el-option label="全部变动类型" value="all"/><el-option v-for="opt in BATCH_CHANGE_TYPE_OPTIONS.filter(o=>o.value)" :key="opt.value" :label="opt.label" :value="opt.value"/></el-select>
          <el-select :model-value="issueFilter" size="small" style="width:155px" @update:model-value="(v: IssueFilterKey) => setIssueFilter(v)">
            <el-option label="全部待核" value="all"/><el-option label="整页异常" value="page_error"/><el-option label="年份待确认" value="year_unconfirmed"/><el-option label="工资核验" value="salary_check"/><el-option label="金额校验" value="arithmetic_mismatch"/><el-option label="标准核验" value="standard_mismatch"/><el-option label="必填缺失" value="required_missing"/><el-option label="疑似划掉" value="suspected_void"/><el-option label="人员待核" value="person_pending"/><el-option label="重名待选" value="duplicate_name"/><el-option label="人员未匹配" value="unmatched"/><el-option label="弃用档案" value="discarded"/><el-option v-if="autoUploadAfterOcr && issueTotal('sync_failed') > 0" label="上传失败" value="sync_failed"/>
          </el-select>
          <el-input v-model="issueKeyword" clearable size="small" placeholder="搜索姓名 / 变动类型 / 页码" style="width:200px"/>
          <el-radio-group v-model="issueGroupMode" size="small"><el-radio-button value="pages">按图片</el-radio-button><el-radio-button value="issues">按问题</el-radio-button></el-radio-group>
        </div>
        <span v-if="focusedIssuePageSummary" class="focused-page-chip">
          当前仅看第 {{ focusedIssuePageSummary.pageNo }} 页全部问题（{{ focusedIssuePageSummary.count }} 项）
          <el-button size="small" type="primary" link @click="clearFocusedIssuePage">返回全部</el-button>
        </span>
      </div>
      <div v-if="issueFilter === 'discarded'" class="issues-toolbar simple-batch-toolbar">
        <span>已选 {{ discardedSelected.length }} 张弃用档案（共 {{ discardedPages.length }} 张，原件与审计记录永久留存）</span>
        <el-button v-if="canCollect" :disabled="!discardedSelected.length || !ocrStatus?.available" size="small" type="primary" @click="restoreDiscardedPagesAction(discardedSelected, true)">移回并重新识别</el-button>
        <el-button v-if="canReview" :disabled="!discardedSelected.length" size="small" @click="restoreDiscardedPagesAction(discardedSelected, false)">移回待办</el-button>
      </div>
      <div v-else class="issues-toolbar simple-batch-toolbar">
        <span>已选 {{ selectedIssuePages.length }} 张图片（{{ selectedIssueCount }} 项问题）</span>
        <el-button v-if="canReview" :disabled="!selectedIssuePages.length" size="small" type="primary" plain :loading="recomputeBusy" @click="recomputeArchiveRulesAction(selectedIssuePages.map(p=>p.pageId))">批量规则重算</el-button>
        <el-button v-if="canCollect" :disabled="!selectedIssuePages.length || !ocrStatus?.available" type="primary" size="small" @click="bulkIssuePages('ocr')">批量重新识别</el-button>
        <el-button v-if="canReview" :disabled="!selectedIssuePages.length" size="small" @click="bulkIssuePages('match')">批量重新匹配</el-button>
        <el-button v-if="canReview" :disabled="!selectedIssuePages.length" size="small" @click="bulkIssuePages('year')">批量改年份</el-button>
        <el-button v-if="canReview && (!selectedSuspectedVoidIssues.length || selectedUnmatchedIssues.length)" :disabled="issueActionBusy || !selectedUnmatchedIssues.length" size="small" @click="bulkSkipSelected('unmatched')">批量跳过（{{ selectedUnmatchedIssues.length }}）</el-button>
        <el-button v-if="canReview && selectedSuspectedVoidIssues.length" :disabled="issueActionBusy" size="small" type="warning" plain @click="bulkSkipSelected('suspected_void')">批量跳过划掉（{{ selectedSuspectedVoidIssues.length }}）</el-button>
        <el-button v-if="canReview" :disabled="issueActionBusy || !selectedSuspectedVoidIssues.length" size="small" type="success" plain @click="bulkDismissSelectedSuspectedVoid">批量保留划掉（{{ selectedSuspectedVoidIssues.length }}）</el-button>
        <el-button v-if="canReview && suggestedNameFixIssues.length > 0" size="small" type="warning" plain @click="bulkApplySuggestedNameIssues">一键采纳历史错名（{{ suggestedNameFixIssues.length }}）</el-button>
        <span v-if="batchMatchProgress">{{ batchMatchProgress }}</span>
        <div class="batch-toolbar-spacer" />
        <el-button
          v-if="canReview"
          size="small"
          plain
          title="按最新规则秒级重算全库已识别页（不重跑 OCR，不覆盖人工修改）"
          :loading="recomputeBusy"
          :disabled="ocrRunning || batchOcrRunning"
          @click="recomputeArchiveRulesAction()"
        >
          全库规则重算
        </el-button>
        <el-button size="small" text :loading="globalIssuesLoading" @click="loadGlobalIssues()">刷新待办</el-button>
      </div>

      <div class="table-fill">
        <el-table
          v-if="displayGlobalIssues.length > 0"
          :data="displayGlobalIssues"
          :key="String(issueYear)+issueChangeType+issueFilter+issueKeyword+issueGroupMode+issueFocusedPageId"
          @selection-change="(rows:ArchiveUiIssue[])=>issueSelected=rows"
          size="small"
          height="100%"
          class="is-clickable-rows"
          highlight-current-row
          @row-click="previewIssue"
        >
          <el-table-column type="selection" width="42" :selectable="(row:ArchiveUiIssue)=>row.kind!=='sync_failed'" />
          <el-table-column label="图片" width="146">
            <template #default="{ row }">
              <div class="issue-page-cell">
                <strong>{{ readablePageYearsLabel(row.batchId, row.pageId) }} · 第{{ row.pageNo || '?' }}页</strong>
                <span class="cell-sub">
                  {{ readablePageTypeLabel(row.batchId, row.pageId) || row.pageId.slice(0, 6) }}
                  {{ row.rowIndex !== undefined ? `· 第${row.rowIndex + 1}行` : '' }}
                </span>
              </div>
            </template>
          </el-table-column>
          <el-table-column label="类型" width="94" align="center">
            <template #default="{ row }">
              <el-tag :type="issueKindBadge(row.kind).type" size="small">{{ issueKindBadge(row.kind).label }}</el-tag>
            </template>
          </el-table-column>
          <el-table-column label="姓名" width="90">
            <template #default="{ row }"><strong>{{ row.name }}</strong></template>
          </el-table-column>
          <el-table-column label="说明" min-width="260">
            <template #default="{ row }">
              <div class="cell-note" :class="{ 'is-danger': row.kind === 'duplicate_name' }">
                {{ row.note }}
                <el-button
                  v-if="issueGroupMode==='pages' && issueCountForPage(row.pageId)>1"
                  link
                  type="primary"
                  @click.stop="focusIssuePage(row.pageId)"
                >
                  查看全部 {{ issueCountForPage(row.pageId) }} 项
                </el-button>
              </div>
              <div
                v-if="canReview && (row.kind === 'duplicate_name' || row.kind === 'unmatched') && row.duplicateCandidates?.length"
                class="dup-candidates"
              >
                <el-button
                  v-for="cand in row.duplicateCandidates"
                  :key="cand.key"
                  size="small"
                  :type="row.kind === 'duplicate_name' ? 'danger' : 'warning'"
                  plain
                  @click.stop="quickAssignIssueTeacher(row, cand.key)"
                >
                  {{ row.kind === 'unmatched' ? '确认匹配：' : '' }}{{ cand.name }}（{{ cand.workStartMonth || cand.category }}{{ cand.identityLast4 ? ' · ' + cand.identityLast4 : '' }}）
                </el-button>
              </div>
            </template>
          </el-table-column>
          <el-table-column label="操作" width="210" align="right" fixed="right">
            <template #default="{ row }">
              <div class="row-actions issue-row-actions" @click.stop>
                <el-button v-if="row.kind==='sync_failed'" size="small" type="primary" link @click="retryAfter.delete(row.pageId);scheduleAutomaticArchiveCycle()">重试连接</el-button>
                <el-button v-else-if="canReview && ['arithmetic_mismatch','standard_mismatch','required_missing'].includes(row.kind)" size="small" link type="primary" @click="editArchiveRecord(row)">修正明细</el-button>
                <el-button v-else-if="canReview && row.kind === 'year_unconfirmed'" size="small" type="primary" link :disabled="issueActionBusy || pageYearSaving" @click="editIssuePageYear(row)">改年份</el-button>
                <template v-else-if="row.kind === 'perspective_review_pending'">
                  <el-button size="small" type="warning" link @click="jumpToArchiveRow(row.batchId || selectedBatchId, row.pageId, row.rowId || '')">前往核对确认</el-button>
                </template>
                <template v-else-if="row.kind === 'unknown_layout' || row.kind === 'unprocessed_page'">
                  <el-button size="small" type="primary" link @click="jumpToArchiveRow(row.batchId || selectedBatchId, row.pageId, row.rowId || '')">前往原件页</el-button>
                  <el-button v-if="canCollect" size="small" link :disabled="!ocrStatus?.available || issueActionBusy || batchOcrRunning || ocrRunning" @click="runOcrForIssuePage(row)">{{ issuePageRecognized(row) ? '重识' : '识别' }}</el-button>
                  <el-button v-if="canReview" size="small" type="danger" link :disabled="issueActionBusy" @click="discardArchivePagesAction([row.pageId])">弃用</el-button>
                </template>
                <template v-else-if="canReview && row.kind === 'suspected_void'">
                  <el-button size="small" type="danger" link @click="markIssueVoided(row)">作废</el-button>
                  <el-button size="small" type="success" link @click="dismissIssueSuspectedVoid(row)">保留</el-button>
                </template>
                <template v-else-if="canReview && row.kind === 'unmatched'">
                  <el-button v-if="row.suggestedNameCorrection" size="small" type="warning" link @click="acceptIssueSuggestedName(row)">采纳「{{ row.suggestedNameCorrection.targetName }}」</el-button>
                  <el-button v-if="canRenameIssue(row)" size="small" type="primary" link @click="renameIssue(row)">改名</el-button>
                  <el-button size="small" link @click="skipIssueUnmatched(row)">跳过</el-button>
                </template>
                <el-button v-else-if="canRenameIssue(row)" size="small" type="primary" link @click="renameIssue(row)">改名</el-button>
                <el-dropdown
                  v-if="row.kind !== 'sync_failed' && (canReview || canCollect)"
                  trigger="click"
                  @command="(cmd: string) => handleIssueRowCommand(row, cmd)"
                >
                  <el-button size="small" link>更多 ▾</el-button>
                  <template #dropdown>
                    <el-dropdown-menu>
                      <el-dropdown-item command="open-page">前往原件页</el-dropdown-item>
                      <el-dropdown-item v-if="canReview" command="year" :disabled="issueActionBusy || pageYearSaving">改整页年份</el-dropdown-item>
                      <el-dropdown-item v-if="canReview && issuePageRecognized(row)" command="recompute" :disabled="recomputeBusy || ocrRunning">规则重算本页</el-dropdown-item>
                      <el-dropdown-item v-if="canCollect" command="ocr" :disabled="!ocrStatus?.available || issueActionBusy || batchOcrRunning || ocrRunning">{{ issuePageRecognized(row) ? '重新识别整页' : '识别整页' }}</el-dropdown-item>
                      <el-dropdown-item v-if="canReview && issuePageRecognized(row)" command="rematch" :disabled="issueActionBusy || batchOcrRunning || ocrRunning">重新匹配整页人员</el-dropdown-item>
                      <el-dropdown-item v-if="canReview" command="discard" divided :disabled="issueActionBusy">移入弃用档案</el-dropdown-item>
                    </el-dropdown-menu>
                  </template>
                </el-dropdown>
              </div>
            </template>
          </el-table-column>
        </el-table>

        <el-table
          v-else-if="issueFilter === 'discarded' && discardedPages.length > 0"
          :data="discardedPages"
          size="small"
          class="issues-table"
          row-key="pageId"
          @selection-change="(rows: ArchivePageSummary[]) => { discardedSelected = rows }"
        >
          <el-table-column type="selection" width="42" />
          <el-table-column label="页码" width="120">
            <template #default="{ row }">
              <strong>第 {{ row.pageNo }} 页</strong>
            </template>
          </el-table-column>
          <el-table-column label="弃用原因" min-width="260">
            <template #default="{ row }">
              <span>{{ row.discardReason || '非工资花名册或未识别' }}</span>
            </template>
          </el-table-column>
          <el-table-column label="操作" width="260" align="right">
            <template #default="{ row }">
              <div class="issue-actions">
                <el-button size="small" type="primary" link @click="jumpToArchiveRow(row.batchId, row.pageId, '')">查看原图</el-button>
                <el-button v-if="canCollect" size="small" link :disabled="!ocrStatus?.available || issueActionBusy" @click="restoreDiscardedPagesAction([row], true)">重识</el-button>
                <el-button v-if="canReview" size="small" link :disabled="issueActionBusy" @click="restoreDiscardedPagesAction([row], false)">移回待办</el-button>
              </div>
            </template>
          </el-table-column>
        </el-table>

        <div v-else class="issues-empty">
          <strong>{{ issueFilter === 'discarded' ? '暂无弃用档案' : coreIssueCount === 0 ? '暂无待核问题' : '该分类下暂无问题' }}</strong>
          <span>{{ issueFilter === 'discarded' ? '未识别为工资花名册或手动移入的图片会归集在此，原件、复核与审计记录永久留存，可随时移回待办或重新识别。' : '当前工资档案已核对完成。' }}</span>
        </div>
      </div>
    </div>

    <!-- 连续花名册和问题汇总共用原图预览 -->
    <div v-if="slicePreview.visible && canViewOriginal" class="slice-float-backdrop" @click.self="closeSlicePreview">
      <div class="slice-float-card">
        <div class="slice-float-header">
          <div class="slice-float-title">
            <strong>{{ slicePreview.name }}</strong>
            <span v-if="slicePreview.issue?.rowIndex !== undefined" class="slice-meta">第 {{ slicePreview.issue.rowIndex + 1 }} 行</span>
            <span v-if="slicePreview.personCode" class="slice-meta">编号 {{ slicePreview.personCode }}</span>
            <span class="slice-meta">{{ slicePreview.batchTitle }} · 第 {{ slicePreview.pageNo }} 页</span>
            <span v-if="slicePreview.effectiveYm" class="slice-meta">起薪 {{ slicePreview.effectiveYm }}</span>
            <span v-if="slicePreview.monthlyDelta !== null" class="slice-delta">
              月增资 {{ fmtRosterNum(slicePreview.monthlyDelta) }} 元
            </span>
          </div>
          <div class="slice-float-actions">
            <el-button
              v-if="slicePreview.sliceUrl && slicePreview.fullPageUrl && slicePreview.sliceUrl !== slicePreview.fullPageUrl"
              size="small"
              plain
              @click="slicePreview.showMask=false;slicePreview.showFullPage = !slicePreview.showFullPage"
            >
              {{ slicePreview.showFullPage ? '只看本人切片' : '查看整页原图' }}
            </el-button>
            <el-button v-if="slicePreview.rowId && canViewOriginal" size="small" @click="showSliceTeacherMask">教师遮罩</el-button>
            <el-button
              v-if="slicePreview.issue && canReview && slicePreview.rowId && ['arithmetic_mismatch','standard_mismatch','required_missing'].includes(slicePreview.issue.kind)"
              size="small"
              type="primary"
              @click="editArchiveRecord({ pageId: slicePreview.pageId, rowId: slicePreview.rowId })"
            >
              修正明细
            </el-button>
            <el-button
              v-if="slicePreview.issue && canRenameIssue(slicePreview.issue)"
              size="small"
              type="primary"
              :loading="issueActionBusy"
              @click="renameIssue(slicePreview.issue)"
            >改名</el-button>
            <el-button
              v-if="!slicePreview.issue"
              size="small"
              type="primary"
              plain
              @click="editArchiveRecord(slicePreview)"
            >
              修正本行
            </el-button>
            <el-button
              v-if="!slicePreview.issue"
              size="small"
              plain
              @click="jumpToPersonHistory(slicePreview.name)"
            >
              查历年档案
            </el-button>
            <span class="slice-divider" />
            <el-button
              size="small"
              plain
              @click="jumpToArchiveRow(slicePreview.batchId, slicePreview.pageId, slicePreview.rowId)"
            >
              前往原件页
            </el-button>
            <el-button v-if="!slicePreview.issue && canReview" size="small" @click="openPageYearDialog(slicePreview.pageId,slicePreview.batchId)">改整页年份</el-button>
            <el-button v-if="!slicePreview.issue && canReview" size="small" @click="rematchArchiveRecord(slicePreview)">重新匹配</el-button>
            <el-button v-if="!slicePreview.issue && canCollect" size="small" :disabled="!ocrStatus?.available" @click="reOcrArchiveRecord(slicePreview)">重新识别整页</el-button>
            <template v-if="slicePreview.issue">
              <el-button v-if="canReview && slicePreview.issue.kind === 'suspected_void'" size="small" type="danger" link
                @click="markIssueVoided(slicePreview.issue)">作废</el-button>
              <el-button v-if="canReview && slicePreview.issue.kind === 'suspected_void'" size="small" type="success" link
                @click="dismissIssueSuspectedVoid(slicePreview.issue)">保留</el-button>
              <el-button v-if="canReview && slicePreview.issue.kind === 'unmatched'" size="small" link
                @click="skipIssueUnmatched(slicePreview.issue)">跳过</el-button>
              <el-button v-for="cand in (canReview && slicePreview.issue.kind === 'duplicate_name' ? slicePreview.issue.duplicateCandidates ?? [] : [])"
                :key="cand.key" size="small" type="danger" plain @click="quickAssignIssueTeacher(slicePreview.issue, cand.key)">
                {{ cand.name }}（{{ cand.workStartMonth || cand.category }}{{ cand.identityLast4 ? ' · ' + cand.identityLast4 : '' }}）
              </el-button>
              <el-button v-if="canReview" size="small" type="primary" plain :disabled="issueActionBusy || pageYearSaving"
                @click="editIssuePageYear(slicePreview.issue)">改整页年份</el-button>
              <el-button v-if="canCollect" size="small" type="primary" plain :disabled="!ocrStatus?.available || issueActionBusy || batchOcrRunning || ocrRunning"
                @click="runOcrForIssuePage(slicePreview.issue)">{{ issuePageRecognized(slicePreview.issue) ? '重新识别整页' : '识别整页' }}</el-button>
              <el-button v-if="canReview && issuePageRecognized(slicePreview.issue)" size="small" type="primary" plain
                :disabled="issueActionBusy || batchOcrRunning || ocrRunning" @click="rematchIssuePage(slicePreview.issue)">重新匹配整页人员</el-button>
            </template>
            <el-button size="small" link @click="closeSlicePreview">关闭</el-button>
          </div>
        </div>
        <div class="slice-float-body" v-loading="slicePreview.loading">
          <el-alert v-if="slicePreview.error" type="warning" :closable="false" :title="slicePreview.error" />
          <img
            v-else-if="slicePreview.showMask ? slicePreview.maskedUrl : (slicePreview.showFullPage ? slicePreview.fullPageUrl : slicePreview.sliceUrl)"
            :src="slicePreview.showMask ? slicePreview.maskedUrl : (slicePreview.showFullPage ? slicePreview.fullPageUrl : slicePreview.sliceUrl)"
            class="slice-preview-img"
            alt="工资信息原件切片"
          />
        </div>
      </div>
    </div>

    <el-dialog v-model="importProgressVisible" title="导入图片 · 自动处理" width="570px">
      <p>关闭本窗口后仍会继续识别、匹配、同步和备份，无需手工上传。</p>
      <el-alert v-if="lastImportResult" :closable="false" type="info" :title="'已入库 '+lastImportResult.importedCount+' 张，去重 '+lastImportResult.deduplicatedCount+' 张，导入失败 '+lastImportResult.failedCount+' 张'"/>
      <p v-if="batchOcrRunning || watcherStatus?.processingCount">正在后台识别与匹配，请稍候…</p>
      <p v-else>已入库图片进入自动处理流程。需要人工确认的项目将显示在待办中心。</p>
      <p v-if="lastBatchOcrResult">本次识别成功 {{lastBatchOcrResult.succeededCount}} 页，失败 {{lastBatchOcrResult.failedCount}} 页</p>
      <template #footer><el-button @click="importProgressVisible=false">关闭，后台继续</el-button><el-button type="primary" @click="importProgressVisible=false;activeTab='issues'">前往待办中心</el-button></template>
    </el-dialog>

    <!-- 拖入图片全屏提示层 -->
    <div v-if="isDraggingFiles" class="drop-overlay">
      <span>松开鼠标即可导入 JPG / PNG 扫描件</span>
    </div>

    <!-- 服务中台状态（财政编码 + 本机软件授权自动直连，免令牌免登录） -->
    <el-dialog v-model="hubDialogVisible" title="服务中台连接状态（授权自动直连）" width="460px">
      <div class="hub-section">
        <el-form label-width="84px" size="small">
          <el-form-item label="服务中台">
            <span>https://jyj.yunbg.vip</span>
          </el-form-item>
          <el-form-item label="财政编码">
            <el-input
              v-model="hubFinanceCodeInput"
              maxlength="6"
              style="width: 160px"
              placeholder="默认读取单位设置"
            />
            <span class="meta-hint">自动校验本机软件授权</span>
          </el-form-item>
          <el-form-item label="绑定学校" v-if="hubStatus?.schoolName">
            <strong>{{ hubStatus.schoolName }}</strong>
            <span class="meta-hint">（{{ hubStatus.financeCode }}）</span>
          </el-form-item>
          <el-form-item label="查验图开关" v-if="hubStatus?.loggedIn">
            <div class="hub-cap-row" style="margin-bottom: 0">
              <el-tag size="small" :type="hubStatus.platformEnabled ? 'success' : 'info'">
                平台：{{ hubStatus.platformEnabled ? '开' : '关' }}
              </el-tag>
              <el-tag size="small" :type="hubStatus.schoolEnabled ? 'success' : 'warning'">
                本校：{{ hubStatus.schoolEnabled ? '开' : '关' }}
              </el-tag>
              <el-tag size="small" :type="hubStatus.teacherSelfViewEnabled ? 'success' : 'info'">
                教师看图：{{ hubStatus.teacherSelfViewEnabled ? '开' : '关' }}
              </el-tag>
            </div>
          </el-form-item>
          <el-form-item>
            <el-button type="primary" :loading="hubConnecting" @click="connectHubByLicenseAction">
              {{ hubStatus?.loggedIn ? '刷新连接状态' : '立即自动连接' }}
            </el-button>
          </el-form-item>
        </el-form>
      </div>
    </el-dialog>

    <!-- 单张原图的归属年度独立于起薪年月与采集批次。 -->
    <el-dialog v-model="pageYearDialogVisible" title="修改整张图片归属年份" width="440px" :close-on-click-modal="!pageYearSaving">
      <el-form label-width="90px" size="small">
        <el-form-item label="归属年份">
          <el-input-number v-model="pageYearForm.year" :min="1990" :max="2099" :step="1" controls-position="right" />
        </el-form-item>
        <p>只修改该图片及整页人员档案的归属年份，不修改起薪年月、工资数据、OCR 原值或人员绑定。</p>
      </el-form>
      <template #footer>
        <el-button :disabled="pageYearSaving" @click="pageYearDialogVisible = false">取消</el-button>
        <el-button :loading="pageYearSaving" @click="savePageYear(true)">恢复自动归属</el-button>
        <el-button type="primary" :loading="pageYearSaving" @click="savePageYear()">确认整页归属</el-button>
      </template>
    </el-dialog>

    <!-- 编辑批次年度与标题弹窗 -->
    <el-dialog v-model="batchMetaDialogVisible" title="导入批次信息（仅作兜底）" width="440px">
      <el-form label-width="84px" size="small">
        <el-form-item label="所属年度">
          <el-input-number
            v-model="batchMetaForm.archiveYear"
            :min="1990"
            :max="2099"
            :step="1"
            controls-position="right"
            style="width: 150px"
          />
          <span class="meta-hint">仅为未识别年度的旧批次提供兜底；单页归属优先</span>
        </el-form-item>
        <el-form-item label="兜底类别">
          <el-select v-model="batchMetaForm.changeType" style="width: 100%" placeholder="仅在该页无法识别类别时使用">
            <el-option
              v-for="opt in BATCH_CHANGE_TYPE_OPTIONS"
              :key="opt.value || 'none'"
              :label="opt.label"
              :value="opt.value"
            />
          </el-select>
        </el-form-item>
        <el-form-item label="批次名称">
          <el-input
            v-model="batchMetaForm.title"
            maxlength="80"
            placeholder="例如：2024年调整工资标准 / 2025年7月岗位聘任"
          />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="batchMetaDialogVisible = false">取消</el-button>
        <el-button type="primary" :loading="batchMetaSaving" @click="saveBatchMetaDialog">保存</el-button>
      </template>
    </el-dialog>

    <!-- 改 OCR 错字 / 标准表校准并自动重配弹窗 -->
    <el-dialog
      v-model="fixDialogVisible"
      :title="fixNameIndex >= 0 ? '更正识别姓名' : '修正识别错字 / 工资标准校准'"
      :width="fixNameIndex >= 0 ? '420px' : '680px'"
    >
      <div v-if="fixNameIndex >= 0" class="fix-field">
        <label>姓名</label>
        <el-input v-model="fixCells[fixNameIndex]" placeholder="请输入正确姓名" />
      </div>
      <div
        v-if="fixNameIndex < 0 && fixTargetRow?.calibration?.status === 'mismatch' && fixTargetRow.calibration.issues.length > 0"
        class="fix-cal-alert"
      >
        <div v-for="(issue, i) in fixTargetRow.calibration.issues" :key="i" class="fix-cal-line">
          <span>· {{ issue.message }}</span>
        </div>
      </div>
      <div v-if="fixNameIndex < 0" class="fix-grid">
        <div
          v-for="(val, idx) in fixCells"
          :key="idx"
          class="fix-field"
          :class="{ 'is-cal-error': Boolean(fixIssueForCell(idx)) }"
        >
          <label>{{ fixHeadings[idx] || `列 ${idx + 1}` }}</label>
          <el-input v-model="fixCells[idx]" size="small" />
          <div v-if="fixTargetRow?.latestRevision && /^OCR(?:标准双向|双重算式)核验/.test(fixTargetRow.latestRevision.reviewer) && fixTargetRow.rawCells[idx] !== fixTargetRow.latestRevision.reviewedCells[idx]" class="fix-cal-suggest" style="color:#16794b">
            自动修正：原值 {{ fixTargetRow.rawCells[idx] || '（空）' }}；{{ fixTargetRow.latestRevision.reviewer }}
          </div>
          <div
            v-if="fixIssueForCell(idx)?.suggestedValues?.length"
            class="fix-cal-suggest"
          >
            <el-button
              v-for="cand in fixIssueForCell(idx)!.suggestedValues"
              :key="cand"
              size="small"
              type="warning"
              plain
              @click="applyCalibrationSuggestion(idx, cand)"
            >
              改用标准值 {{ cand }}
            </el-button>
          </div>
        </div>
      </div>
      <template #footer>
        <el-button @click="fixDialogVisible = false">取消</el-button>
        <el-button type="primary" :loading="fixSaving" @click="saveFixAndRematch">保存并重新匹配</el-button>
      </template>
    </el-dialog>

    <!-- 手工选择本校老师弹窗 -->
    <el-dialog v-model="assignDialogVisible" title="从本校工资库选择对应教师" width="660px">
      <el-input
        v-model="assignKeyword"
        size="small"
        clearable
        placeholder="输入姓名 / 人员编号 / 身份证后4位 / 部门筛选"
        style="margin-bottom: 10px"
      />
      <el-table :data="filteredTeachersForAssign" size="small" border max-height="360">
        <el-table-column prop="name" label="姓名" width="90" />
        <el-table-column prop="category" label="类别" width="76" />
        <el-table-column prop="department" label="部门/工资类别" min-width="120" />
        <el-table-column prop="workStartMonth" label="参加工作" width="90" />
        <el-table-column prop="identityMask" label="身份证号(脱敏)" width="150" />
        <el-table-column label="操作" width="76" align="center">
          <template #default="{ row }">
            <el-button size="small" type="primary" link :loading="assignSaving" @click="confirmAssignFromDialog(row)">
              选择
            </el-button>
          </template>
        </el-table-column>
      </el-table>
    </el-dialog>

    <!-- 只读历史工资极简联查弹窗 -->
    <el-dialog v-model="historyDialogVisible" title="历史工资极简联查（只读）" width="760px">
      <div v-loading="historyMatchLoading">
        <template v-if="historyMatchReport">
          <div style="margin-bottom: 10px">
            <strong>{{ historyMatchReport.latestName }}</strong>
            <el-tag size="small" style="margin-left: 8px" :type="historyMatchReport.hasConfirmedIdentityHash ? 'success' : 'warning'">
              {{ historyMatchReport.hasConfirmedIdentityHash ? '已按身份证哈希精确关联' : '按姓名候选联查' }}
            </el-tag>
          </div>
          <el-table :data="historyMatchReport.items" size="small" border max-height="380">
            <el-table-column prop="period" label="年月" width="84" />
            <el-table-column prop="category" label="类别" width="80" />
            <el-table-column prop="batchName" label="批次" min-width="110" />
            <el-table-column v-if="historyMatchReport.amountsVisible" label="岗位工资" width="90" align="right">
              <template #default="{ row }">{{ formatCents(row.postSalaryCents) }}</template>
            </el-table-column>
            <el-table-column v-if="historyMatchReport.amountsVisible" label="薪级工资" width="90" align="right">
              <template #default="{ row }">{{ formatCents(row.gradeSalaryCents) }}</template>
            </el-table-column>
            <el-table-column v-if="historyMatchReport.amountsVisible" label="实发合计" width="96" align="right">
              <template #default="{ row }">{{ formatCents(row.netPayCents) }}</template>
            </el-table-column>
          </el-table>
        </template>
        <div v-else-if="!historyMatchLoading" class="empty-hint">暂无历史工资记录</div>
      </div>
    </el-dialog>

    <!-- 原图放大预览弹窗 -->
    <el-dialog v-model="originalZoomOpen" title="扫描原件高清预览" width="90%" top="3vh">
      <div class="zoom-toolbar" v-if="orientedOriginalUrl">
        <el-button size="small" :disabled="rotatingPreview || ocrRunning" @click="rotatePreview(3)">↺ 左旋90°</el-button>
        <el-button size="small" :disabled="rotatingPreview || ocrRunning" @click="rotatePreview(1)">↻ 右旋90°</el-button>
        <el-button
          v-if="canCollect && hasPendingRotation"
          size="small"
          type="primary"
          :loading="ocrRunning"
          :disabled="!ocrStatus?.available"
          @click="runPageOcrNow(previewTurn)"
        >
          按当前方向重新识别
        </el-button>
      </div>
      <div class="zoom-wrap">
        <img v-if="orientedOriginalUrl" :src="orientedOriginalUrl" class="zoom-img" alt="工资档案原件放大" />
      </div>
    </el-dialog>
  </div>
</template>

<style scoped>
:deep(.is-review-pending td.el-table__cell){background:#fff3e3!important;} :deep(td.is-review-cell){box-shadow:inset 0 0 0 2px #e6a23c!important;} :deep(td.is-auto-corrected-cell){box-shadow:inset 0 0 0 2px #67c23a!important;} .person-review-pending{background:#fff3e3!important;}
.archive-page {
  position: relative;
  display: flex;
  flex-direction: column;
  flex: 1;
  width: 100%;
  min-width: 0;
  height: 100%;
  padding: 10px 14px;
  gap: 8px;
  overflow: hidden;
  box-sizing: border-box;
}
.issues-metrics{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:4px;align-items:stretch}
.issues-metrics .metrics-divider{width:1px;background:var(--border,#e5e7eb);margin:4px 2px;flex:0 0 1px}
.issues-metrics button{flex:1;min-width:112px;padding:8px 10px;border:1px solid var(--border);border-radius:7px;background:var(--surface,#fff);color:var(--text);cursor:pointer;text-align:left;transition:border-color 0.15s,background-color 0.15s,box-shadow 0.15s}
.issues-metrics button:hover{border-color:#93c5fd;background:#f8fafc}
.issues-metrics button.active{border-color:var(--primary,#2563eb);background:#eff6ff;box-shadow:0 0 0 1px rgba(37,99,235,0.2)}
.issues-metrics strong{font-size:19px;color:var(--primary);margin-right:6px}
.simple-batch-toolbar{display:flex;gap:8px;align-items:center;justify-content:flex-start;background:var(--gray-soft,#eff6ff);padding:8px;border-radius:6px;flex-wrap:wrap}
.batch-toolbar-spacer{flex:1}
.focused-page-chip{display:inline-flex;align-items:center;gap:6px;padding:2px 10px;border-radius:999px;background:#eff6ff;border:1px solid #bfdbfe;color:#1d4ed8;font-size:12px;font-weight:500}
.issue-page-cell{display:flex;flex-direction:column;gap:2px;line-height:1.25}
.issue-row-actions{display:flex;align-items:center;justify-content:flex-end;gap:4px;flex-wrap:nowrap}
.toolbar-count{font-size:12px;color:var(--text-2)}
.roster-year-hint{display:inline-flex;align-items:center;gap:4px;padding:1px 8px;border-radius:999px;background:#fef3c7;color:#92400e;font-size:12px}
.page-item-card{display:flex;flex-direction:column;gap:2px}
.page-item-top{display:flex;align-items:center;justify-content:space-between;gap:4px}
.page-item-status{font-size:10.5px;padding:0 5px;border-radius:999px;background:var(--gray-soft,#f1f5f9);color:var(--text-3);flex-shrink:0}
.page-item-status.is-ok{background:#dcfce7;color:#15803d}
.page-item-status.is-warn{background:#fef3c7;color:#b45309;font-weight:600}
.preview-unified-toolbar{flex-wrap:wrap;gap:6px}
.preview-toolbar-left{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.slice-divider{width:1px;height:16px;background:#cbd5e1;margin:0 2px}
.archive-topbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-shrink: 0;
}
.topbar-left,
.topbar-right {
  display: flex;
  align-items: center;
  gap: 10px;
}
.topbar-title {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
}
.nav-pills {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  background: var(--gray-soft, #f1f5f9);
  border-radius: 6px;
}
.nav-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 12px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--text-2);
  font-size: 12.5px;
  cursor: pointer;
}
.nav-pill.active {
  background: var(--surface, #fff);
  color: var(--primary);
  font-weight: 600;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.06);
}
.pill-count {
  padding: 0 5px;
  border-radius: 999px;
  background: #fee2e2;
  color: #dc2626;
  font-size: 11px;
  font-weight: 600;
  line-height: 16px;
}
.watch-trigger {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 26px;
  padding: 0 10px;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--surface);
  color: var(--text-2);
  font-size: 12px;
  cursor: pointer;
}
.watch-trigger:hover {
  border-color: var(--primary);
  color: var(--primary);
}
.watch-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #9ca3af;
}
.watch-trigger.running .watch-dot {
  background: #16a34a;
}
.watch-popover {
  display: flex;
  flex-direction: column;
  gap: 10px;
  font-size: 12.5px;
}
.watch-pop-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.watch-pop-path {
  font-family: var(--mono);
  font-size: 11.5px;
  color: var(--text-2);
  background: var(--gray-soft);
  padding: 5px 8px;
  border-radius: 4px;
  word-break: break-all;
}
.watch-pop-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  padding-top: 6px;
  border-top: 1px solid var(--border);
}
.watcher-busy,
.batch-progress {
  color: var(--primary);
  font-size: 12px;
  font-weight: 600;
}
.publish-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 6px 12px;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  flex-shrink: 0;
}
.publish-summary,
.publish-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.batch-title {
  font-size: 13px;
}
.stat-pill {
  font-size: 12px;
  padding: 1px 8px;
  border-radius: 999px;
}
.stat-pill.ok {
  background: var(--success-soft);
  color: var(--success);
}
.stat-pill.danger {
  background: var(--danger-soft);
  color: var(--danger);
  font-weight: 600;
}
.stat-pill.warn {
  background: var(--warn-soft);
  color: var(--warn);
}
.stat-pill.muted {
  background: var(--gray-soft);
  color: var(--text-3);
}
.stat-pill.clickable {
  cursor: pointer;
}
.stat-pill.clickable:hover {
  opacity: 0.82;
}
.workspace-grid {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: 168px minmax(380px, 1fr) minmax(420px, 1.25fr);
  gap: 10px;
}
.workspace-grid.is-empty-stage {
  grid-template-columns: 168px minmax(0, 1fr);
}
.sidebar-pane,
.rows-pane,
.preview-pane,
.empty-stage-pane {
  display: flex;
  flex-direction: column;
  min-height: 0;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  padding: 8px 10px;
}
.sidebar-main {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
.sidebar-empty-hint {
  color: var(--text-3);
  font-size: 12px;
  padding: 12px 4px;
}
.completed-drawer {
  margin-top: auto;
  padding-top: 8px;
  border-top: 1px solid var(--border);
  display: flex;
  flex-direction: column;
  gap: 6px;
  flex-shrink: 0;
}
.completed-toggle {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 5px;
  padding: 5px 6px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--text-2);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  text-align: left;
}
.completed-toggle:hover {
  background: var(--surface-2);
  color: var(--text-1);
}
.completed-arrow {
  font-size: 11px;
  width: 12px;
  text-align: center;
}
.completed-count {
  margin-left: auto;
  padding: 0 6px;
  border-radius: 999px;
  background: var(--gray-soft, #f1f5f9);
  color: var(--text-3);
  font-size: 11px;
  font-weight: 500;
}
.completed-body {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.completed-year-select {
  width: 100%;
}
.completed-list {
  max-height: 200px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.empty-stage-pane {
  align-items: center;
  justify-content: center;
}
.empty-stage-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  max-width: 440px;
  padding: 36px 28px;
  border: 1.5px dashed var(--border);
  border-radius: 10px;
  text-align: center;
}
.empty-stage-card strong {
  font-size: 15px;
  color: var(--text-1);
}
.empty-stage-card p {
  margin: 0;
  font-size: 12.5px;
  color: var(--text-2);
}
.empty-stage-foot {
  margin-top: 4px;
  font-size: 12px;
  color: var(--text-3);
}
.pane-title {
  font-weight: 600;
  font-size: 12px;
  color: var(--text-2);
  margin-bottom: 6px;
  flex-shrink: 0;
}
.batch-list {
  max-height: 120px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 3px;
  flex-shrink: 0;
}
.page-list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.list-item {
  padding: 5px 8px;
  border-radius: 4px;
  cursor: pointer;
  border: 1px solid transparent;
}
.page-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
}
.list-item:hover {
  background: var(--surface-2);
}
.list-item.active {
  background: var(--primary-soft);
  border-color: var(--primary);
}
.item-main {
  display: flex;
  align-items: center;
  min-width: 0;
  font-weight: 600;
  font-size: 12px;
}
.item-sub {
  font-size: 11px;
  color: var(--text-3);
}
.pane-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 6px;
  font-weight: 600;
  font-size: 12.5px;
  flex-shrink: 0;
}
.pane-toolbar-left,
.toolbar-btns {
  display: flex;
  align-items: center;
  gap: 6px;
}
.table-fill {
  flex: 1;
  min-height: 0;
}
.name-main {
  font-weight: 600;
  font-size: 13px;
  line-height: 1.3;
}
.cell-sub {
  font-size: 11px;
  color: var(--text-3);
}
.status-line {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.cell-summary {
  font-size: 12px;
  color: var(--text-2);
}
.cell-note {
  font-size: 11.5px;
  color: var(--text-3);
  margin-top: 2px;
}
.cell-note.is-danger {
  color: var(--danger);
  font-weight: 600;
}
.dup-candidates {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin-top: 4px;
}
.row-actions {
  display: flex;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: 2px;
}
.preview-body {
  flex: 1;
  min-height: 0;
  overflow: auto;
  background: var(--surface-2);
  border-radius: 4px;
  padding: 6px;
}
.mask-preview-box {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.mask-caption {
  font-size: 12px;
  color: var(--text-2);
  background: #fff;
  border: 1px solid var(--border);
  border-radius: 4px;
  padding: 5px 8px;
}
.mask-canvas,
.original-img {
  width: 100%;
  height: auto;
  display: block;
}
.original-svg-wrap {
  position: relative;
  width: 100%;
}
.original-overlay {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
}
.empty-hint {
  color: var(--text-3);
  text-align: center;
  padding: 28px 12px;
  font-size: 12px;
}
.issues-panel {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 10px;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  padding: 12px 14px;
}
.issues-toolbar,
.issues-filter-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-shrink: 0;
}
.issues-toolbar-left,
.issues-toolbar-right {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.issues-tip {
  font-size: 12px;
  color: var(--text-3);
}
.issues-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 56px 16px;
  border: 1px dashed var(--border);
  border-radius: var(--radius);
  color: var(--text-2);
}
.issues-empty strong {
  color: #15803d;
  font-size: 14px;
}
.backup-panel {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  padding: 16px;
  overflow-y: auto;
}
.backup-settings-box {
  margin-top: 18px;
  padding-top: 14px;
  border-top: 1px solid var(--border);
  max-width: 680px;
}
.backup-settings-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-1);
  margin-bottom: 10px;
}
.backup-settings-grid {
  display: flex;
  flex-direction: column;
  gap: 10px;
  font-size: 12.5px;
}
.backup-setting-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.backup-setting-ctrl {
  display: flex;
  align-items: center;
  gap: 8px;
}
.backup-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}
.drop-overlay {
  position: absolute;
  inset: 8px;
  z-index: 40;
  display: flex;
  align-items: center;
  justify-content: center;
  border: 2px dashed var(--primary);
  border-radius: 10px;
  background: rgba(239, 246, 255, 0.9);
  color: var(--primary);
  font-size: 16px;
  font-weight: 600;
  pointer-events: none;
}
.fix-grid {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 10px;
  max-height: 440px;
  overflow-y: auto;
}
.fix-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.fix-field label {
  font-size: 12px;
  color: var(--text-2);
}
.fix-field.is-cal-error {
  padding: 6px;
  border-radius: 6px;
  border: 1px solid #fdba74;
  background: #fff7ed;
}
.fix-cal-alert {
  margin-bottom: 10px;
  padding: 8px 10px;
  border-radius: 6px;
  border: 1px solid #fdba74;
  background: #fff7ed;
  color: #c2410c;
  font-size: 12px;
  display: grid;
  gap: 3px;
}
.fix-cal-suggest {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin-top: 2px;
}
.cell-note.is-calibration-warn {
  color: #c2410c;
  font-weight: 500;
}
.issue-page-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
  margin-top: 3px;
}
.issue-page-actions :deep(.el-button + .el-button) { margin-left: 0; }
.issue-page-scope { color: var(--text-muted, #64748b); font-size: 11px; }
.page-review-toolbar {
  margin-bottom: 6px;
  padding: 4px 0;
}
.preview-actions {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  flex-wrap: wrap;
}
.pane-title-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  margin-bottom: 4px;
}
.pane-title-row .pane-title {
  margin-bottom: 0;
}
.year-filter-select {
  width: 82px;
}
.batch-year-badge {
  display: inline-block;
  margin-right: 4px;
  padding: 0 4px;
  border-radius: 3px;
  background: #dbeafe;
  color: #1d4ed8;
  font-size: 11px;
  font-weight: 600;
}
.batch-name-ellipsis {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.meta-hint {
  margin-left: 8px;
  font-size: 11.5px;
  color: var(--text-3);
}
.hub-section-title {
  margin-bottom: 10px;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-1);
}
.hub-cap-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 10px;
}
.hub-logged-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 12px;
  border-radius: 6px;
  background: #f0fdf4;
  border: 1px solid #bbf7d0;
}
.rotate-pending-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 5px 10px;
  background: #eff6ff;
  border-bottom: 1px solid #bfdbfe;
  color: #1d4ed8;
  font-size: 12px;
  flex-shrink: 0;
}
.zoom-toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 10px;
}
.zoom-wrap {
  max-height: 82vh;
  overflow: auto;
  text-align: center;
}
.zoom-img {
  max-width: 100%;
  height: auto;
}
.roster-panel,
.person-search-panel {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px 14px;
  height: calc(100vh - 110px);
  overflow: hidden;
}
.roster-toolbar,
.person-search-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.person-search-bar {
  justify-content: flex-start;
}
.roster-filters {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.roster-export-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 6px 12px;
  border-radius: 6px;
  background: #f0fdf4;
  border: 1px solid #bbf7d0;
  color: #166534;
  font-size: 12px;
}
.roster-summary-strip {
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 6px 12px;
  border-radius: 6px;
  background: #f8fafc;
  border: 1px solid #e2e8f0;
  font-size: 12px;
  color: #334155;
}
.roster-delta {
  color: #047857;
}
.person-search-count {
  font-size: 12px;
  color: #475569;
}
.person-quick-bar,
.person-group-bar {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.person-quick-label {
  font-size: 12px;
  color: #64748b;
  flex-shrink: 0;
}
.person-quick-chip,
.person-group-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 10px;
  border: 1px solid #cbd5e1;
  border-radius: 999px;
  background: #ffffff;
  color: #334155;
  font-size: 12px;
  cursor: pointer;
  transition: border-color 0.15s, background-color 0.15s;
}
.person-quick-chip:hover,
.person-group-pill:hover {
  border-color: #60a5fa;
  background: #f0f9ff;
}
.person-group-pill.active {
  border-color: #2563eb;
  background: #eff6ff;
  color: #1d4ed8;
}
.person-quick-chip .chip-sub,
.person-group-pill .pill-mini {
  font-size: 11px;
  color: #64748b;
}
.person-summary-strip {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  padding: 8px 12px;
  border-radius: 8px;
  background: #f8fafc;
  border: 1px solid #e2e8f0;
  font-size: 12px;
  color: #334155;
}
.person-summary-main,
.person-summary-actions {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}
.person-summary-main strong {
  font-size: 14px;
  color: #0f172a;
}
.person-search-body {
  display: grid;
  grid-template-columns: minmax(520px, 1.45fr) minmax(340px, 1fr);
  gap: 12px;
  flex: 1;
  min-height: 0;
}
.person-timeline-pane {
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.person-ym-main {
  font-weight: 600;
  color: #0f172a;
  line-height: 1.25;
}
.person-type-line {
  display: flex;
  align-items: center;
  gap: 6px;
}
.person-batch-ellipsis {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 140px;
}
.person-preview-title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.person-preview-btns {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}
.person-record-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  overflow-y: auto;
  padding-right: 4px;
}
.person-record-card {
  padding: 10px 12px;
  border: 1px solid #e2e8f0;
  border-radius: 8px;
  background: #ffffff;
  cursor: pointer;
  transition: border-color 0.15s, background-color 0.15s;
}
.person-record-card:hover {
  border-color: #93c5fd;
  background: #f8fafc;
}
.person-record-card.active {
  border-color: #2563eb;
  background: #eff6ff;
}
.person-record-head {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  margin-bottom: 4px;
}
.person-record-year {
  padding: 1px 6px;
  border-radius: 4px;
  background: #dbeafe;
  color: #1d4ed8;
  font-weight: 600;
}
.person-record-title {
  flex: 1;
  color: #0f172a;
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.person-record-page {
  color: #64748b;
  flex-shrink: 0;
}
.person-record-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 12px;
  color: #475569;
}
.person-record-delta {
  color: #047857;
  font-weight: 600;
}
.person-record-summary {
  margin-top: 4px;
  font-size: 12px;
  color: #64748b;
}
.person-preview-pane {
  display: flex;
  flex-direction: column;
  border: 1px solid #e2e8f0;
  border-radius: 8px;
  background: #f8fafc;
  min-height: 0;
  overflow: hidden;
}
.person-preview-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 12px;
  border-bottom: 1px solid #e2e8f0;
  background: #ffffff;
  font-size: 13px;
}
.person-preview-img-wrap {
  flex: 1;
  overflow: auto;
  padding: 10px;
  text-align: center;
}
.person-preview-img {
  max-width: 100%;
  height: auto;
  border-radius: 4px;
  box-shadow: 0 2px 8px rgba(15, 23, 42, 0.12);
}
.is-clickable-rows :deep(.el-table__row) {
  cursor: pointer;
}
.slice-float-backdrop {
  position: fixed;
  inset: 0;
  z-index: 2100;
  background: rgba(15, 23, 42, 0.45);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
}
.slice-float-card {
  width: min(1120px, 94vw);
  max-height: 86vh;
  background: #ffffff;
  border-radius: 10px;
  box-shadow: 0 18px 48px rgba(15, 23, 42, 0.28);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.slice-float-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  padding: 10px 14px;
  border-bottom: 1px solid #e2e8f0;
  background: #f8fafc;
}
.slice-float-title {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 13px;
}
.slice-float-title strong {
  font-size: 15px;
  color: #0f172a;
}
.slice-meta {
  color: #64748b;
  font-size: 12px;
}
.slice-delta {
  color: #047857;
  font-weight: 600;
  font-size: 12.5px;
}
.slice-float-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.slice-float-body {
  padding: 14px;
  overflow: auto;
  text-align: center;
  background: #f1f5f9;
  min-height: 160px;
}
.slice-preview-img {
  max-width: 100%;
  height: auto;
  border-radius: 4px;
  background: #ffffff;
  box-shadow: 0 2px 10px rgba(15, 23, 42, 0.14);
}
</style>
