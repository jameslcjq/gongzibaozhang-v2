export type HistorySalaryPeriod = {
  year: number
  month: number
}

/** 该月档案的来源：一体化同步回补，或本地三张表月结快照。 */
export type HistorySalarySnapshotSource = 'integrated' | 'local'

/**
 * 历史工资档案写入门禁的判定（纯函数，便于覆盖）。
 *
 * - 已封存月份一律只读：更正走当月补发/补扣，不回头改历史；
 * - 本地快照月份不得被一体化同步覆盖：否则一次「重新同步该月」就会把本地主本冲掉。
 *   这是 raw_json 消费者盘点识别出的唯一真实陷阱。
 *
 * 返回拒绝原因；可写入时返回 undefined。
 */
export function historyPeriodWriteRejection(
  existing: { snapshotSource: HistorySalarySnapshotSource; sealed: boolean } | undefined,
  incomingSource: HistorySalarySnapshotSource
): 'sealed' | 'local-owned' | undefined {
  if (!existing) return undefined
  if (existing.sealed) return 'sealed'
  if (existing.snapshotSource === 'local' && incomingSource !== 'local') return 'local-owned'
  return undefined
}

/**
 * 历史工资行的「工资类别名称」。
 *
 * 一体化回补的行里，`salary_category` 可能只是类别代码（如 "5"），真正带
 * 「退休 / 离休 / 其他」语义的名称藏在原始行的 `saltype_name`（"事业退休"）或
 * `saltype_codename`（"006事业退休"）里；本地月结快照没有这些内部列，
 * `salary_category` 本身就是带语义的原值。所以优先取原始名称，取不到再回退。
 *
 * 工资条打印要按这个名称分类，回退链断一环就会整片归错类。
 * （工资年报原本也依赖它，该模块已于 2026-09-22 删除。）
 * （原名 `resolveHistoryBudgetCategoryLabel`，随预算模块删除后改到这里并更名。）
 */
export function resolveHistorySalaryCategoryLabel(
  salaryCategory: string,
  rawValues: Record<string, unknown> | undefined | null
): string {
  const raw = rawValues ?? {}
  const pick = (key: string): string => String(raw[key] ?? '').trim()
  return pick('saltype_name') || pick('saltype_codename') || String(salaryCategory ?? '').trim()
}

function extractBracketBatchCode(value: unknown): string {
  const match = String(value ?? '').trim().match(/^\[(\d{1,3})\]/)
  return match ? match[1].padStart(3, '0') : ''
}

/**
 * 规范化历史工资批次编码。
 *
 * 一体化历史同步接口固定按内部 salbatch_id（如 `'1'`，配名称 `'[001]工资'`）落库，
 * 而本地三张表月结快照写入的是 3 位批次编码（如 `'001'` / `'002'`）。
 * 为避免两类来源在按 `'001'` 基本工资批次筛选时失配，将 1~3 位数字编码及 `[001]工资`
 * 前缀统一归一化为 3 位数字字符串（`'1'` / `'01'` / `'001'` / `'[001]工资'` -> `'001'`）；
 * 校聘独立月结（`schoolhire-close:...`）等非数字批次原样保留。
 */
export function normalizeHistorySalaryBatchCode(value: unknown, batchName?: unknown): string {
  const raw = String(value ?? '').trim()
  if (raw) {
    const bracket = extractBracketBatchCode(raw)
    if (bracket) return bracket
    if (/^\d{1,3}$/.test(raw)) return raw.padStart(3, '0')
    if (!raw.startsWith(SCHOOL_HIRE_HISTORY_BATCH_PREFIX)) {
      const fromName = extractBracketBatchCode(batchName)
      if (fromName) return fromName
    }
    return raw
  }
  return extractBracketBatchCode(batchName)
}

/**
 * 解析历史工资记录的规范化批次编码。
 * 显式 `工资批次编码` 优先于 `salbatch_id` 与行级 `batchId`，确保多批次场景下非 001 批次不会被误判为 001。
 */
export function resolveHistorySalaryBatchCode(record: {
  batchId?: unknown
  batchName?: unknown
  values?: Record<string, unknown> | null
  rawValues?: Record<string, unknown> | null
}): string {
  const sources = [record.values ?? {}, record.rawValues ?? {}]
  let rawCode = ''
  for (const values of sources) {
    for (const key of ['工资批次编码', 'salbatch_code', 'salbatch_id', 'salbatchid']) {
      const value = String(values[key] ?? '').trim()
      if (value) {
        rawCode = value
        break
      }
    }
    if (rawCode) break
  }
  if (!rawCode) rawCode = String(record.batchId ?? '').trim()

  let rawName = ''
  for (const values of sources) {
    for (const key of ['工资批次名称', 'salbatch_name', 'salary_batch_name']) {
      const value = String(values[key] ?? '').trim()
      if (value) {
        rawName = value
        break
      }
    }
    if (rawName) break
  }
  if (!rawName) rawName = String(record.batchName ?? '').trim()

  return normalizeHistorySalaryBatchCode(rawCode, rawName)
}

/**
 * 为按批次编码查询 `history_salary_records.batch_id` 生成兼容候选值列表
 * （例如 `'001'` -> `['001', '01', '1']`，同时覆盖本地快照与一体化同步数据）。
 */
export function historySalaryBatchFilterCandidates(batchCode: string): string[] {
  const raw = String(batchCode ?? '').trim()
  if (!raw) return []
  const normalized = normalizeHistorySalaryBatchCode(raw)
  const candidates = new Set<string>([raw])
  if (/^\d{3}$/.test(normalized)) {
    const numeric = Number(normalized)
    candidates.add(normalized)
    if (numeric > 0) {
      candidates.add(String(numeric))
      if (numeric < 100) candidates.add(String(numeric).padStart(2, '0'))
    }
  }
  return Array.from(candidates)
}

export type HistorySalaryPeriodSummary = HistorySalaryPeriod & {
  /** 独立校聘月结可能归集在此报账月份，不能据此封存正式工资。 */
  schoolHireClosed?: boolean
  rowCount: number
  validRowCount: number
  rawComplete: boolean
  salaryCategories: string[]
  syncedAt: string
  /** 档案来源；存量月份为 integrated */
  snapshotSource: HistorySalarySnapshotSource
  /** 已封存的月份只读，不接受任何写入 */
  sealed: boolean
}

export interface SchoolHireCloseReceipt {
  version: 1
  period: string
  reportPeriod: string
  ledgerVersion: number
  sourceHash: string
  nextPeriod: string
  closedAt: string
}

export const SCHOOL_HIRE_HISTORY_BATCH_PREFIX = 'schoolhire-close:'
/** 单独月结的留痕与旧统一月结留痕分开，旧格式不得自动解封或改写。 */
export function schoolHireCloseReceipts(configs: HistorySalaryFieldConfig[]): SchoolHireCloseReceipt[] {
  const value = configs.find(config => config.salaryTypeId === 'local-temporary')?.columns[0]?.raw?.schoolHireCloses
  if (value === undefined) return []
  if (!Array.isArray(value) || value.some(item => !item || item.version !== 1 ||
    ![item.period, item.reportPeriod, item.nextPeriod].every(period => typeof period === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(period)) ||
    !Number.isSafeInteger(item.ledgerVersion) || item.ledgerVersion < 1 || typeof item.sourceHash !== 'string' || !/^[a-f0-9]{64}$/.test(item.sourceHash) || typeof item.closedAt !== 'string')) {
    throw new Error('校聘独立月结历史留痕损坏，不能自动处理')
  }
  return value
}

export type HistorySalaryFieldColumn = {
  code: string
  name: string
  order: number
  raw: Record<string, unknown>
}

export type HistorySalaryFieldConfig = {
  salaryTypeId: string
  salaryCategory: string
  columns: HistorySalaryFieldColumn[]
}

export type HistorySalaryRecord = HistorySalaryPeriod & {
  id: number
  salaryTypeId: string
  salaryCategory: string
  batchId: string
  batchName: string
  unitCode: string
  unitName: string
  name: string
  idCard: string
  values: Record<string, unknown>
  rawValues: Record<string, unknown>
  fieldColumns: HistorySalaryFieldColumn[]
  rawComplete: boolean
}

export type HistorySalaryRecordQuery = {
  year?: number
  month?: number
  salaryCategory?: string
  keyword?: string
  page?: number
  pageSize?: number
}

export type HistorySalaryRecordPage = {
  records: HistorySalaryRecord[]
  total: number
  page: number
  pageSize: number
  fieldColumns: HistorySalaryFieldColumn[]
}

export type HistorySalarySyncResult = {
  availablePeriods: number
  existingPeriods: number
  syncedPeriods: HistorySalaryPeriod[]
  syncedRows: number
  invalidRows: number
  warnings: string[]
}

export type HistorySalaryClearResult = {
  deletedPeriods: number
  deletedRows: number
  /**
   * 其中有多少个月是「本地三张表月结封存」的快照。
   *
   * 这些月份**不能从一体化重新同步回来**——月结之后三张表已经前滚，源数据不在了。
   * 界面必须在清空前把这个数说清楚，不能只说"以后可重新从一体化同步"。
   */
  deletedSealedLocalPeriods: number
}

function text(value: unknown): string {
  return String(value ?? '').trim()
}

function configuredVisibility(column: HistorySalaryFieldColumn): boolean | undefined {
  const rawValue = column.raw.visible
  if (typeof rawValue === 'boolean') return rawValue
  if (rawValue !== undefined && rawValue !== null && text(rawValue) !== '') {
    const numeric = Number(rawValue)
    if (Number.isFinite(numeric)) return numeric !== 0
  }
  const label = text(column.raw.visible_name)
  if (label === '是') return true
  if (label === '否') return false
  return undefined
}

function displayOrder(column: HistorySalaryFieldColumn): number {
  const configured = Number(column.raw.disp_order)
  return Number.isFinite(configured) ? configured : column.order
}

export function visibleHistorySalaryFieldColumns(
  columns: HistorySalaryFieldColumn[]
): HistorySalaryFieldColumn[] {
  const hasVisibilityConfig = columns.some((column) => configuredVisibility(column) !== undefined)
  const unique = new Map<string, HistorySalaryFieldColumn>()
  for (const column of columns) {
    if (hasVisibilityConfig && configuredVisibility(column) !== true) continue
    if (!unique.has(column.code)) unique.set(column.code, column)
  }
  return Array.from(unique.values()).sort((left, right) =>
    displayOrder(left) - displayOrder(right) ||
    left.order - right.order ||
    left.name.localeCompare(right.name, 'zh-CN')
  )
}

function firstPresentValue(source: Record<string, unknown>, candidates: string[]): unknown {
  for (const candidate of candidates) {
    const value = source[candidate]
    if (value !== undefined && value !== null && text(value) !== '') return value
  }
  return undefined
}

function referenceValueCandidates(code: string): string[] {
  const base = code.replace(/_id$/i, '')
  return [
    `${code}_codename`,
    `${base}_codename`,
    `${code}_name`,
    `${base}_name`
  ]
}

export function historySalaryFieldDisplayValue(
  record: HistorySalaryRecord,
  column: HistorySalaryFieldColumn
): string {
  const displayType = text(column.raw.field_disptype)
  const isReference = displayType === '005' || /_id$/i.test(column.code)
  const rawValue = firstPresentValue(
    record.rawValues,
    isReference ? [...referenceValueCandidates(column.code), column.code] : [column.code]
  )
  let value = rawValue ?? record.values[column.name]
  if (value === undefined || value === null || text(value) === '') {
    if (column.code === 'agency_id') value = record.unitName
    else if (column.code === 'name') value = record.name
    else if (column.code === 'ic_id') value = record.idCard
    else if (column.code === 'saltype_id') value = record.salaryCategory
    else if (column.code === 'month') value = record.month
  }
  if (value === undefined || value === null) return ''
  if (displayType === '002') {
    const numeric = typeof value === 'number' ? value : Number(text(value).replace(/,/g, ''))
    if (Number.isFinite(numeric)) {
      return numeric.toLocaleString('zh-CN', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
      })
    }
  }
  if (typeof value === 'object') {
    try {
      return JSON.stringify(value)
    } catch {
      return String(value)
    }
  }
  return String(value)
}
