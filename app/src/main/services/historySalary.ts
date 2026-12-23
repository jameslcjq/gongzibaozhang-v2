import { ensureHistorySalarySchema } from '../db/historySalarySchema'
import { all, getDatabase, run } from '../db/connection'
import { readUnitSettings } from './unitSettings'
import { withExclusiveBusinessOperation } from './businessOperationGate'
import type {
  HistorySalaryFieldColumn,
  HistorySalaryFieldConfig,
  HistorySalaryClearResult,
  HistorySalaryPeriod,
  HistorySalaryPeriodSummary,
  HistorySalaryRecord,
  HistorySalaryRecordPage,
  HistorySalaryRecordQuery,
  HistorySalarySnapshotSource
} from '../../shared/historySalary'
import {
  historyPeriodWriteRejection,
  historySalaryBatchFilterCandidates,
  normalizeHistorySalaryBatchCode,
  resolveHistorySalaryBatchCode,
  resolveHistorySalaryCategoryLabel,
  schoolHireCloseReceipts
} from '../../shared/historySalary'
import { isRetireeSalaryCategory } from '../../shared/retireeHousing'
import {
  enumerateMonthsInclusive,
  isValidYm,
  type HistoryPersonMonthRecord,
  type HistorySalaryRangeData
} from '../../shared/salaryAdjustmentBackpay'
import type { PayFieldKey } from '../../shared/salaryRosterParser'
import { createOperationBatch, logRowsBeforeDelete } from './operationLog'
import {
  mergeHistorySalaryFieldColumns,
  selectHistorySalaryFieldConfigs,
  type HistorySalarySnapshotRecord
} from './historySalarySnapshot'

type StoredPeriodRow = {
  field_configs_json: string
  id: number
  year: number
  month: number
  row_count: number
  valid_row_count: number
  raw_complete: number
  salary_categories: string
  synced_at: string
  snapshot_source: string
  sealed: number
}

type StoredRecordRow = {
  id: number
  year: number
  month: number
  salary_type_id: string
  salary_category: string
  batch_id: string
  batch_name: string
  unit_code: string
  unit_name: string
  name: string
  id_card: string
  values_json: string
  raw_json: string
  field_configs_json: string
  raw_complete: number
}

type StoredFieldConfigRow = {
  field_configs_json: string
}

export async function listHistorySalaryPeriods(): Promise<HistorySalaryPeriodSummary[]> {
  const unit = await readUnitSettings()
  const database = await getDatabase()
  await ensureHistorySalaryTables()
  const rows = await all<StoredPeriodRow>(
    database,
    `SELECT id, year, month, row_count, valid_row_count, raw_complete, salary_categories, synced_at,
            snapshot_source, sealed, field_configs_json
     FROM history_salary_periods
     WHERE unit_key = ?
     ORDER BY year DESC, month DESC`,
    [historyUnitKey(unit.unitImportCode, unit.unitFullName)]
  )
  return rows.map((row) => ({
    schoolHireClosed: schoolHireCloseReceipts(parseFieldConfigs(row.field_configs_json)).length > 0,
    year: row.year,
    month: row.month,
    rowCount: row.row_count,
    validRowCount: row.valid_row_count,
    rawComplete: row.raw_complete === 1,
    salaryCategories: parseStringArray(row.salary_categories),
    syncedAt: row.synced_at,
    snapshotSource: row.snapshot_source === 'local' ? 'local' : 'integrated',
    sealed: Number(row.sealed) === 1
  }))
}

export async function listHistorySalaryRecords(period: HistorySalaryPeriod): Promise<HistorySalaryRecord[]> {
  const unit = await readUnitSettings()
  const database = await getDatabase()
  await ensureHistorySalaryTables()
  return readPreparedHistoryPeriod(database, unit, period)
}

/** 供同一单位、同一连接上已准备完表结构的多期只读计算复用。 */
export async function readPreparedHistoryPeriod(
  database: Awaited<ReturnType<typeof getDatabase>>,
  unit: Awaited<ReturnType<typeof readUnitSettings>>,
  period: HistorySalaryPeriod
): Promise<HistorySalaryRecord[]> {
  const rows = await all<StoredRecordRow>(
    database,
    `SELECT r.id, p.year, p.month, r.salary_type_id, r.salary_category, r.batch_id, r.batch_name,
            r.unit_code, r.unit_name, r.name, r.id_card, r.values_json, r.raw_json,
            p.field_configs_json, p.raw_complete
     FROM history_salary_records r
     JOIN history_salary_periods p ON p.id = r.period_id
     WHERE p.unit_key = ? AND p.year = ? AND p.month = ?
       AND TRIM(r.name) <> '' AND (TRIM(r.id_card) <> '' OR r.salary_type_id = 'local-temporary')
     ORDER BY r.salary_category, r.name, r.id_card, r.id`,
    [historyUnitKey(unit.unitImportCode, unit.unitFullName), period.year, period.month]
  )
  return rows.map(toHistorySalaryRecord)
}

type StoredHistoryRangeRow = {
  year: number
  month: number
  salary_type_id: string
  salary_category: string
  batch_id: string
  batch_name: string
  name: string
  id_card: string
  values_json: string
}

/**
 * 按期间区间只读批量拉取历史在职工资记录（严格 SELECT，绝不写入历史表）。
 * 过滤掉退休、校聘（local-temporary）与其他工资（local-other），按指定 batchId（默认 '001'，兼容一体化 '1'）返回逐月实发五项。
 */
export async function queryHistorySalaryByPeriodRange(
  unitKey: string,
  startYm: string,
  endYm: string,
  batchId = '001'
): Promise<HistorySalaryRangeData> {
  const allWindowMonths =
    isValidYm(startYm) && isValidYm(endYm) ? enumerateMonthsInclusive(startYm, endYm) : []
  if (!allWindowMonths.length) {
    return { startYm, endYm, availableMonths: [], missingMonths: [], recordsByMonth: {} }
  }
  const database = await getDatabase()
  await ensureHistorySalaryTables()

  const startNum = ymToNumber(startYm)
  const endNum = ymToNumber(endYm)
  const normalizedBatch = normalizeHistorySalaryBatchCode(batchId)
  const batchCandidates = historySalaryBatchFilterCandidates(batchId)
  const batchCondition = batchCandidates.length
    ? `(TRIM(r.batch_id) IN (${batchCandidates.map(() => '?').join(', ')}) OR (TRIM(r.batch_id) = '' AND ? = '001'))`
    : `TRIM(r.batch_id) = ''`
  const batchParams = batchCandidates.length ? [...batchCandidates, normalizedBatch] : []
  const rows = await all<StoredHistoryRangeRow>(
    database,
    `SELECT p.year, p.month, r.salary_type_id, r.salary_category, r.batch_id, r.batch_name, r.name, r.id_card, r.values_json
     FROM history_salary_records r
     JOIN history_salary_periods p ON p.id = r.period_id
     WHERE p.unit_key = ?
       AND (p.year * 100 + p.month) BETWEEN ? AND ?
       AND ${batchCondition}
       AND r.salary_type_id NOT IN ('local-temporary', 'local-other')
       AND TRIM(r.name) <> ''
     ORDER BY p.year ASC, p.month ASC, r.id ASC`,
    [unitKey, startNum, endNum, ...batchParams]
  )

  const recordsByMonth: Record<string, HistoryPersonMonthRecord[]> = {}
  const availableSet = new Set<string>()

  for (const row of rows) {
    if (isRetireeSalaryCategory(row.salary_category)) continue
    const values = parseObject(row.values_json)
    const resolvedBatch = resolveHistorySalaryBatchCode({
      batchId: row.batch_id,
      batchName: row.batch_name,
      values
    })
    if (normalizedBatch && resolvedBatch && resolvedBatch !== normalizedBatch) continue
    const ym = `${row.year}-${String(row.month).padStart(2, '0')}`
    availableSet.add(ym)
    const amounts = extractHistoryPayAmounts(values)
    const list = recordsByMonth[ym] ?? []
    list.push({
      ym,
      idCard: text(row.id_card).replace(/[\s,]/g, '').toUpperCase(),
      name: normalize(row.name),
      amounts
    })
    recordsByMonth[ym] = list
  }

  const availableMonths = allWindowMonths.filter((ym) => availableSet.has(ym))
  const missingMonths = allWindowMonths.filter((ym) => !availableSet.has(ym))
  return {
    startYm,
    endYm,
    availableMonths,
    missingMonths,
    recordsByMonth
  }
}

export async function queryCurrentUnitHistorySalaryByPeriodRange(
  startYm: string,
  endYm: string,
  batchId = '001'
): Promise<HistorySalaryRangeData> {
  const unit = await readUnitSettings()
  return queryHistorySalaryByPeriodRange(
    historyUnitKey(unit.unitImportCode, unit.unitFullName),
    startYm,
    endYm,
    batchId
  )
}

function ymToNumber(ym: string): number {
  const [y, m] = ym.split('-').map(Number)
  return y * 100 + m
}

function extractHistoryPayAmounts(values: Record<string, unknown>): Partial<Record<PayFieldKey, number>> {
  const readAlias = (keys: string[]): number | undefined => {
    for (const key of keys) {
      if (values[key] !== undefined && values[key] !== null && values[key] !== '') {
        const parsed = Number(String(values[key]).replace(/,/g, '').trim())
        if (Number.isFinite(parsed)) return Math.round(parsed * 100) / 100
      }
    }
    return undefined
  }
  const out: Partial<Record<PayFieldKey, number>> = {}
  const post = readAlias(['岗位工资', '职务工资'])
  const scale = readAlias(['薪级工资', '级别工资'])
  const allowance = readAlias(['岗位津贴', '义教津贴'])
  const subsidy = readAlias(['生活补贴', '义教补贴'])
  const teaching = readAlias(['教护津贴', '教护龄津贴', '教龄津贴', '护龄津贴'])
  if (post !== undefined) out['岗位工资'] = post
  if (scale !== undefined) out['薪级工资'] = scale
  if (allowance !== undefined) out['岗位津贴'] = allowance
  if (subsidy !== undefined) out['生活补贴'] = subsidy
  if (teaching !== undefined) out['教护津贴'] = teaching
  return out
}

export async function queryHistorySalaryRecords(
  query: HistorySalaryRecordQuery = {}
): Promise<HistorySalaryRecordPage> {
  const unit = await readUnitSettings()
  const database = await getDatabase()
  await ensureHistorySalaryTables()
  const page = Math.max(1, Math.floor(Number(query.page) || 1))
  const pageSize = Math.min(500, Math.max(20, Math.floor(Number(query.pageSize) || 100)))
  const where = ['p.unit_key = ?']
  const params: unknown[] = [historyUnitKey(unit.unitImportCode, unit.unitFullName)]
  if (Number.isInteger(query.year) && Number.isInteger(query.month)) {
    where.push('p.year = ? AND p.month = ?')
    params.push(query.year, query.month)
  }
  const salaryCategory = text(query.salaryCategory)
  if (salaryCategory) {
    where.push('r.salary_category = ?')
    params.push(salaryCategory)
  }
  const keyword = text(query.keyword)
  if (keyword) {
    where.push('(r.name LIKE ? OR r.id_card LIKE ?)')
    const search = `%${keyword}%`
    params.push(search, search)
  }
  const whereSql = where.join(' AND ')
  const countRows = await all<{ total: number }>(
    database,
    `SELECT COUNT(*) AS total
     FROM history_salary_records r
     JOIN history_salary_periods p ON p.id = r.period_id
     WHERE ${whereSql}`,
    params
  )
  // 这里不经 IPC 传输整份 raw_json（平均 6.9 KB/行，一页 100 行约 700 KB），但提取保留
  // 字典引用列展示所需的轻量 *_codename / *_name 键值，使「原页面布局」能直接显示中文名称；
  // 点开单条记录抽屉查看完整原始字段时，仍由 readHistorySalaryRawValues 按 id 单条读取。
  const rows = await all<StoredRecordRow>(
    database,
    `SELECT r.id, p.year, p.month, r.salary_type_id, r.salary_category, r.batch_id, r.batch_name,
            r.unit_code, r.unit_name, r.name, r.id_card, r.values_json, r.raw_json,
            p.field_configs_json, p.raw_complete
     FROM history_salary_records r
     JOIN history_salary_periods p ON p.id = r.period_id
     WHERE ${whereSql}
     ORDER BY p.year DESC, p.month DESC, r.salary_category, r.name, r.id_card, r.id
     LIMIT ? OFFSET ?`,
    [...params, pageSize, (page - 1) * pageSize]
  )
  const records = rows.map((row) =>
    toHistorySalaryRecord({
      ...row,
      raw_json: extractReferenceDisplayRawJson(row.raw_json)
    })
  )
  const fieldConfigWhere = ['p.unit_key = ?']
  const fieldConfigParams: unknown[] = [historyUnitKey(unit.unitImportCode, unit.unitFullName)]
  if (Number.isInteger(query.year) && Number.isInteger(query.month)) {
    fieldConfigWhere.push('p.year = ? AND p.month = ?')
    fieldConfigParams.push(query.year, query.month)
  }
  const fieldConfigRows = await all<StoredFieldConfigRow>(
    database,
    `SELECT p.field_configs_json
     FROM history_salary_periods p
     WHERE ${fieldConfigWhere.join(' AND ')}
     ORDER BY p.year DESC, p.month DESC`,
    fieldConfigParams
  )
  const fieldConfigs = selectHistorySalaryFieldConfigs(
    fieldConfigRows.flatMap((row) => parseFieldConfigs(row.field_configs_json)),
    salaryCategory,
    rows.map((row) => row.salary_type_id)
  )
  return {
    records,
    total: Number(countRows[0]?.total) || 0,
    page,
    pageSize,
    fieldColumns: mergeHistorySalaryFieldColumns(fieldConfigs)
  }
}

/**
 * 清空全部历史工资档案。
 *
 * 这是**破坏性的独立动作**，和三张工资表的清空同一档次，所以必须同样带操作日志和
 * 回收站快照：`historyPeriodWriteRejection` 只管"写入"，管不住 DELETE；封存月份
 * 在这里是能被删掉的，而月结封存的本地快照删掉之后**没有任何地方能重新同步回来**
 * （三张表已经前滚到下月，源数据不在了）。
 *
 * 因此这里做两件事：
 *   1. 删除前把两张表整表快照进 record_change_logs，挂在一个 operation_batch 下；
 *   2. 数出其中有多少个「本地封存」月份并回给界面，让确认文案能说实话。
 */
export function clearAllHistorySalary(): Promise<HistorySalaryClearResult> {
  return withExclusiveBusinessOperation('清空历史工资信息', () => clearAllHistorySalaryUnlocked())
}

async function clearAllHistorySalaryUnlocked(): Promise<HistorySalaryClearResult> {
  const database = await getDatabase()
  await ensureHistorySalaryTables()
  const periodCount = await all<{ total: number }>(
    database,
    'SELECT COUNT(*) AS total FROM history_salary_periods'
  )
  const recordCount = await all<{ total: number }>(
    database,
    'SELECT COUNT(*) AS total FROM history_salary_records'
  )
  const sealedLocalCount = await all<{ total: number }>(
    database,
    `SELECT COUNT(*) AS total FROM history_salary_periods
      WHERE (snapshot_source = 'local' AND sealed = 1) OR field_configs_json LIKE '%"schoolHireCloses"%'`
  )
  const deletedPeriods = Number(periodCount[0]?.total ?? 0)
  const deletedRows = Number(recordCount[0]?.total ?? 0)
  const deletedSealedLocalPeriods = Number(sealedLocalCount[0]?.total ?? 0)

  await run(database, 'BEGIN TRANSACTION')
  try {
    const batchId = await createOperationBatch(database, {
      kind: 'history-salary.clear-all',
      targetType: 'history-salary',
      targetName: '全部月份',
      reason: '清空全部历史工资档案',
      meta: { deletedPeriods, deletedRows, deletedSealedLocalPeriods }
    })
    // 先留快照再删：封存的本地月结档案一旦删掉就没有第二个来源了。
    await logRowsBeforeDelete(database, {
      batchId,
      tableName: 'history_salary_records',
      action: 'clear'
    })
    await logRowsBeforeDelete(database, {
      batchId,
      tableName: 'history_salary_periods',
      action: 'clear'
    })
    await run(database, 'DELETE FROM history_salary_records')
    await run(database, 'DELETE FROM history_salary_periods')
    await run(database, 'COMMIT')
  } catch (error) {
    await run(database, 'ROLLBACK')
    throw error
  }
  return { deletedPeriods, deletedRows, deletedSealedLocalPeriods }
}

export async function ensureHistorySalaryTables(): Promise<void> {
  await ensureHistorySalarySchema(await getDatabase())
}

/**
 * 历史工资档案写入门禁（本地主本改造）：
 *
 * 1. 已封存(sealed)的月份一律只读 —— 更正走当月补发/补扣，不回头改历史；
 * 2. 本地快照来源(local)的月份不得被一体化同步覆盖 —— 否则会把本地主本冲掉。
 *    这是 raw_json 消费者盘点识别出的唯一真实陷阱，在线同步和文件导入都必须经过此门禁。
 */
export async function assertHistoryPeriodWritable(
  unitKey: string,
  period: HistorySalaryPeriod,
  snapshotSource: HistorySalarySnapshotSource
): Promise<void> {
  await ensureHistorySalaryTables()
  const database = await getDatabase()
  const rows = await all<{ snapshot_source: string; sealed: number }>(
    database,
    'SELECT snapshot_source, sealed FROM history_salary_periods WHERE unit_key = ? AND year = ? AND month = ?',
    [unitKey, period.year, period.month]
  )
  const existing = rows[0]
  const rejection = historyPeriodWriteRejection(
    existing
      ? {
          snapshotSource: existing.snapshot_source === 'local' ? 'local' : 'integrated',
          sealed: Number(existing.sealed) === 1
        }
      : undefined,
    snapshotSource
  )
  if (!rejection) return
  const label = `${period.year}年${period.month}月`
  if (rejection === 'sealed') {
    throw new Error(`${label} 历史工资已封存，不能再写入；如需更正请在当月做补发/补扣。`)
  }
  throw new Error(
    `${label} 历史工资来自本地三张表快照，不能用一体化同步覆盖。请保留该月本地快照；如确需更换来源，请先做全量备份并按专项数据修复处理。`
  )
}

export async function assertHistoryPeriodsWritable(
  unitKey: string,
  periods: HistorySalaryPeriod[],
  snapshotSource: HistorySalarySnapshotSource
): Promise<void> {
  for (const period of periods) {
    await assertHistoryPeriodWritable(unitKey, period, snapshotSource)
  }
}

function normalizeHistoryBusinessCategory(value: unknown): string {
  const category = text(value).replace(/\s+/g, '').replace(/^\[\d+\]/, '').replace(/^\d{3}(?=\D)/, '')
  if (!category || /^\d+$/.test(category)) return ''
  return ['在职工资', '退休工资', '其他工资', '临时工资'].includes(category) ? category.slice(0, -2) : category
}

function historyBusinessCategory(
  record: Pick<HistorySalarySnapshotRecord, 'salaryTypeId' | 'salaryCategory' | 'values' | 'rawValues'>,
  configs: HistorySalaryFieldConfig[]
): string {
  if (record.salaryTypeId === 'local-temporary') return '临时'
  return normalizeHistoryBusinessCategory(record.values['工资类别名称']) ||
    normalizeHistoryBusinessCategory(resolveHistorySalaryCategoryLabel(record.salaryCategory, record.rawValues)) ||
    normalizeHistoryBusinessCategory(configs.find(config => config.salaryTypeId === record.salaryTypeId)?.salaryCategory)
}

function historyCategoryGroup(category: string): string {
  if (/临时/.test(category)) return '临时'
  return /其他|遗属|遗补/.test(category) ? '其他' : isRetireeSalaryCategory(category) ? '退休' : '在职'
}

function isAmbiguousHistoryCategoryPair(left: string, right: string): boolean {
  if (!left || !right || left === right) return false
  const genericCategories = ['在职', '退休', '其他']
  return (genericCategories.includes(left) || genericCategories.includes(right)) &&
    historyCategoryGroup(left) === historyCategoryGroup(right)
}

function extractReferenceDisplayRawJson(rawJson: string): string {
  const parsed = parseObject(rawJson)
  const filtered: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(parsed)) {
    if (/_(codename|name)$/i.test(key) && value !== undefined && value !== null && text(value) !== '') {
      filtered[key] = value
    }
  }
  return Object.keys(filtered).length > 0 ? JSON.stringify(filtered) : '{}'
}

export async function findUnsealedHistoryRecordsForReplacement(
  unitKey: string,
  period: HistorySalaryPeriod,
  incomingRecords: Array<Pick<HistorySalarySnapshotRecord, 'salaryTypeId' | 'salaryCategory' | 'values' | 'rawValues'>>,
  incomingConfigs: HistorySalaryFieldConfig[],
  replaceSalaryTypeIds: string[]
): Promise<Array<{ values: Record<string, unknown> }>> {
  const database = await getDatabase()
  if (!database) return []
  const periods = await all<{ id: number; snapshot_source: string; sealed: number; field_configs_json: string }>(
    database,
    `SELECT id, snapshot_source, sealed, field_configs_json
       FROM history_salary_periods
      WHERE unit_key = ? AND year = ? AND month = ?
      LIMIT 1`,
    [unitKey, period.year, period.month]
  )
  const existingPeriod = periods[0]
  if (!existingPeriod || Number(existingPeriod.sealed) === 1 || existingPeriod.snapshot_source === 'local') {
    return []
  }
  const existingConfigs = parseFieldConfigs(existingPeriod.field_configs_json)
  const categories = new Set<string>()
  for (const typeId of replaceSalaryTypeIds) {
    const incoming = incomingRecords
      .filter((record) => record.salaryTypeId === typeId)
      .map((record) => historyBusinessCategory(record, incomingConfigs))
      .filter(Boolean)
    const fallback = normalizeHistoryBusinessCategory(
      incomingConfigs.find((config) => config.salaryTypeId === typeId)?.salaryCategory ??
        existingConfigs.find((config) => config.salaryTypeId === typeId)?.salaryCategory
    )
    const typeCategories = incoming.length ? incoming : fallback ? [fallback] : []
    for (const category of typeCategories) categories.add(category)
  }
  const existingRecords = await all<Pick<StoredRecordRow, 'salary_type_id' | 'salary_category' | 'values_json' | 'raw_json'>>(
    database,
    'SELECT salary_type_id, salary_category, values_json, raw_json FROM history_salary_records WHERE period_id = ?',
    [existingPeriod.id]
  )
  const matched: Array<{ values: Record<string, unknown> }> = []
  for (const row of existingRecords) {
    if (row.salary_type_id === 'local-temporary') continue
    const values = parseObject(row.values_json)
    const rawValues = parseObject(row.raw_json)
    const category = historyBusinessCategory(
      { salaryTypeId: row.salary_type_id, salaryCategory: row.salary_category, values, rawValues },
      existingConfigs
    )
    const isSameOrAmbiguous =
      !replaceSalaryTypeIds.length ||
      categories.has(category) ||
      [...categories].some((incoming) => isAmbiguousHistoryCategoryPair(category, incoming)) ||
      (!category && replaceSalaryTypeIds.includes(row.salary_type_id))
    if (isSameOrAmbiguous) {
      matched.push({ values })
    }
  }
  return matched
}

export function savePeriod(
  unitKey: string,
  period: HistorySalaryPeriod,
  records: HistorySalarySnapshotRecord[],
  fieldConfigs: HistorySalaryFieldConfig[],
  snapshotSource: HistorySalarySnapshotSource = 'integrated',
  sealed = false,
  options: { replaceSalaryTypeIds?: string[]; onSaved?: (periodId: number) => Promise<void> } = {}
): Promise<void> {
  return withExclusiveBusinessOperation('保存历史工资档案', () =>
    savePeriodUnlocked(unitKey, period, records, fieldConfigs, snapshotSource, sealed, options)
  )
}

async function savePeriodUnlocked(
  unitKey: string,
  period: HistorySalaryPeriod,
  records: HistorySalarySnapshotRecord[],
  fieldConfigs: HistorySalaryFieldConfig[],
  snapshotSource: HistorySalarySnapshotSource = 'integrated',
  sealed = false,
  options: { replaceSalaryTypeIds?: string[]; onSaved?: (periodId: number) => Promise<void> } = {}
): Promise<void> {
  const database = await getDatabase()
  await assertHistoryPeriodWritable(unitKey, period, snapshotSource)
  await run(database, 'BEGIN TRANSACTION')
  try {
    const first = records[0]
    const periodRow = await all<{ id: number; field_configs_json: string }>(
      database,
      'SELECT id, field_configs_json FROM history_salary_periods WHERE unit_key = ? AND year = ? AND month = ?',
      [unitKey, period.year, period.month]
    )
    let periodId = periodRow[0]?.id
    const replaceSalaryTypeIds = Array.from(new Set(options.replaceSalaryTypeIds?.filter(Boolean) ?? []))
    const partialReplace = Boolean(periodId && replaceSalaryTypeIds.length > 0)
    const existingConfigs = periodRow[0] ? parseFieldConfigs(periodRow[0].field_configs_json) : []
    const protectedSchoolHire = schoolHireCloseReceipts(existingConfigs).length > 0
    if (protectedSchoolHire && (records.some(record => record.salaryTypeId === 'local-temporary' || /校聘|临时/.test(historyBusinessCategory(record, fieldConfigs))) || fieldConfigs.some(config => config.salaryTypeId === 'local-temporary' || /校聘|临时/.test(config.salaryCategory)))) throw new Error('独立校聘月结档案不能由普通历史导入或正式月结覆盖')
    let mergedFieldConfigs = fieldConfigs
    const replacedRecordIds: number[] = []
    if (partialReplace || protectedSchoolHire) {
      // 门户用 saltype_id，文件用 file-工作表名；按真实工资类别替换，不能让两套技术 ID 并存。
      // 同一文件类型可能包含事业退休、行政退休等类别，未重导的类别及字段配置必须保留。
      const categories = new Set<string>()
      for (const typeId of replaceSalaryTypeIds) {
        const incoming = records.filter(record => record.salaryTypeId === typeId)
          .map(record => historyBusinessCategory(record, fieldConfigs)).filter(Boolean)
        const fallback = normalizeHistoryBusinessCategory(
          fieldConfigs.find(config => config.salaryTypeId === typeId)?.salaryCategory ??
          existingConfigs.find(config => config.salaryTypeId === typeId)?.salaryCategory
        )
        const typeCategories = incoming.length ? incoming : fallback ? [fallback] : []
        for (const category of typeCategories) categories.add(category)
      }
      const existingRecords = await all<Pick<StoredRecordRow, 'id' | 'salary_type_id' | 'salary_category' | 'values_json' | 'raw_json'>>(
        database,
        'SELECT id, salary_type_id, salary_category, values_json, raw_json FROM history_salary_records WHERE period_id = ?',
        [periodId]
      )
      const retainedTypeIds = new Set<string>()
      for (const record of existingRecords) {
        if (protectedSchoolHire && record.salary_type_id === 'local-temporary') { retainedTypeIds.add(record.salary_type_id); continue }
        const category = historyBusinessCategory({
          salaryTypeId: record.salary_type_id, salaryCategory: record.salary_category,
          values: parseObject(record.values_json), rawValues: parseObject(record.raw_json)
        }, existingConfigs)
        const ambiguousCategory = [...categories].find(incoming => isAmbiguousHistoryCategoryPair(category, incoming))
        if (ambiguousCategory) {
          // 文件缺类别时只知道所属工作表，不能把“退休”猜成“事业退休”，也不能整类删除。
          // 此时仍在删除、插入之前；失败由同一事务回滚，保留原档案。
          throw new Error(`${period.year}年${period.month}月历史工资类别“${category}”与本次“${ambiguousCategory}”无法确定替换范围，请补齐工资类别后重新导入。`)
        }
        // 旧档案可能只保存了技术编号；仅无法识别类别的旧行沿用显式按 type 替换的语义。
        // 已识别为其他业务类别的行，即使共用同一个 file-type，也不能连带删除。
        if (!replaceSalaryTypeIds.length || categories.has(category) || (!category && replaceSalaryTypeIds.includes(record.salary_type_id))) replacedRecordIds.push(record.id)
        else retainedTypeIds.add(record.salary_type_id)
      }
      const incomingTypeIds = new Set(fieldConfigs.map(config => config.salaryTypeId))
      mergedFieldConfigs = [
        ...existingConfigs.filter(config => retainedTypeIds.has(config.salaryTypeId) && !incomingTypeIds.has(config.salaryTypeId)),
        ...fieldConfigs.map(config => retainedTypeIds.has(config.salaryTypeId) ? {
          ...config,
          columns: mergeHistorySalaryFieldColumns([
            config,
            ...existingConfigs.filter(existing => existing.salaryTypeId === config.salaryTypeId)
          ])
        } : config)
      ]
    }
    const salaryCategories = Array.from(new Set(records.map((record) => record.salaryCategory).filter(Boolean)))
    const validRowCount = records.filter((record) => record.name && (record.idCard || record.salaryTypeId === 'local-temporary')).length
    if (periodId) {
      if (partialReplace || protectedSchoolHire) {
        const remove = database.prepare('DELETE FROM history_salary_records WHERE period_id = ? AND id = ?')
        for (const recordId of replacedRecordIds) remove.run(periodId, recordId)
      } else {
        await run(database, 'DELETE FROM history_salary_records WHERE period_id = ?', [periodId])
      }
    } else {
      await run(
        database,
        `INSERT INTO history_salary_periods
         (unit_key, unit_code, unit_name, year, month, row_count, valid_row_count, raw_complete,
          salary_categories, field_configs_json, snapshot_source, sealed)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`,
        [
          unitKey,
          first?.unitCode ?? '',
          first?.unitName ?? '',
          period.year,
          period.month,
          records.length,
          validRowCount,
          JSON.stringify(salaryCategories),
          JSON.stringify(mergedFieldConfigs),
          snapshotSource,
          sealed ? 1 : 0
        ]
      )
      const inserted = await all<{ id: number }>(
        database,
        'SELECT id FROM history_salary_periods WHERE unit_key = ? AND year = ? AND month = ?',
        [unitKey, period.year, period.month]
      )
      periodId = inserted[0]?.id
    }
    if (!periodId) throw new Error('历史工资期间入库失败')
    for (let index = 0; index < records.length; index += 1) {
      const record = records[index]
      await run(
        database,
        `INSERT INTO history_salary_records
         (period_id, salary_type_id, salary_category, batch_id, batch_name, unit_code, unit_name,
          name, id_card, row_index, values_json, raw_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          periodId,
          record.salaryTypeId,
          record.salaryCategory,
          record.batchId,
          record.batchName,
          record.unitCode,
          record.unitName,
          record.name,
          record.idCard,
          index + 1,
          JSON.stringify(record.values),
          JSON.stringify(record.rawValues)
        ]
      )
    }
    if (periodRow[0]) {
      const totals = await all<{
        row_count: number
        valid_row_count: number
      }>(
        database,
        `SELECT COUNT(*) AS row_count,
                SUM(CASE WHEN TRIM(name) <> '' AND (TRIM(id_card) <> '' OR salary_type_id = 'local-temporary') THEN 1 ELSE 0 END) AS valid_row_count
         FROM history_salary_records WHERE period_id = ?`,
        [periodId]
      )
      const categoryRows = await all<{ salary_category: string }>(
        database,
        `SELECT DISTINCT salary_category FROM history_salary_records
         WHERE period_id = ? AND TRIM(salary_category) <> '' ORDER BY salary_category`,
        [periodId]
      )
      await run(
        database,
        `UPDATE history_salary_periods
         SET unit_code = ?, unit_name = ?, row_count = ?, valid_row_count = ?, raw_complete = 1,
             salary_categories = ?, field_configs_json = ?, snapshot_source = ?, sealed = ?,
             synced_at = CURRENT_TIMESTAMP
         WHERE id = ?`,
        [
          first?.unitCode ?? '',
          first?.unitName ?? '',
          Number(totals[0]?.row_count ?? 0),
          Number(totals[0]?.valid_row_count ?? 0),
          JSON.stringify(categoryRows.map((row) => row.salary_category)),
          JSON.stringify(mergedFieldConfigs),
          snapshotSource,
          sealed ? 1 : 0,
          periodId
        ]
      )
    }
    await options.onSaved?.(periodId)
    await run(database, 'COMMIT')
  } catch (error) {
    await run(database, 'ROLLBACK')
    throw error
  }
}

/** 调用方持有事务；只更新展示汇总，不改变正式工资的来源或封存标记。 */
export async function refreshHistorySalaryPeriodSummary(periodId: number): Promise<void> {
  const db = await getDatabase()
  const stats = await all<{ row_count: number; valid_row_count: number }>(db,
    `SELECT COUNT(*) row_count,COALESCE(SUM(CASE WHEN TRIM(name)<>'' AND (TRIM(id_card)<>'' OR salary_type_id='local-temporary') THEN 1 ELSE 0 END),0) valid_row_count FROM history_salary_records WHERE period_id=?`, [periodId])
  const categories = await all<{ salary_category: string }>(db, "SELECT DISTINCT salary_category FROM history_salary_records WHERE period_id=? AND TRIM(salary_category)<>'' ORDER BY salary_category", [periodId])
  await run(db, 'UPDATE history_salary_periods SET row_count=?,valid_row_count=?,salary_categories=?,synced_at=CURRENT_TIMESTAMP WHERE id=?',
    [stats[0].row_count, stats[0].valid_row_count, JSON.stringify(categories.map(row => row.salary_category)), periodId])
}

function numberValue(value: unknown): number | undefined {
  const result = Number(String(value ?? '').trim())
  return Number.isInteger(result) ? result : undefined
}

export function historyUnitKey(unitCode: string, unitName: string): string {
  return `${String(unitCode || '').replace(/\s+/g, '')}|${normalize(unitName)}`
}

/**
 * 单条记录的「原始字段」。分页列表不再带 raw_json（一页 100 行约 700 KB，
 * 而界面只看点开的那一条），点开详情时按 id 单独取。
 */
export async function readHistorySalaryRawValues(
  recordId: number
): Promise<Record<string, unknown>> {
  if (!Number.isInteger(recordId) || recordId <= 0) return {}
  const database = await getDatabase()
  await ensureHistorySalaryTables()
  const rows = await all<{ raw_json: string }>(
    database,
    `SELECT raw_json FROM history_salary_records WHERE id = ? LIMIT 1`,
    [recordId]
  )
  return parseObject(rows[0]?.raw_json ?? '{}')
}

function toHistorySalaryRecord(row: StoredRecordRow): HistorySalaryRecord {
  const configs = parseFieldConfigs(row.field_configs_json)
  const config = configs.find((item) => item.salaryTypeId === row.salary_type_id)
  return {
    id: row.id,
    year: row.year,
    month: row.month,
    salaryTypeId: row.salary_type_id,
    salaryCategory: row.salary_category,
    batchId: row.batch_id,
    batchName: row.batch_name,
    unitCode: row.unit_code,
    unitName: row.unit_name,
    name: row.name,
    idCard: row.id_card,
    values: parseObject(row.values_json),
    rawValues: parseObject(row.raw_json),
    fieldColumns: config?.columns ?? [],
    rawComplete: row.raw_complete === 1
  }
}

function parseObject(value: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(value)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {}
  } catch {
    return {}
  }
}

function parseFieldConfigs(value: string): HistorySalaryFieldConfig[] {
  try {
    const parsed = JSON.parse(value)
    if (!Array.isArray(parsed)) return []
    return parsed.flatMap((item) => {
      if (!item || typeof item !== 'object') return []
      const source = item as Record<string, unknown>
      const salaryTypeId = text(source.salaryTypeId)
      const salaryCategory = text(source.salaryCategory)
      const rawColumns = Array.isArray(source.columns) ? source.columns : []
      const columns: HistorySalaryFieldColumn[] = rawColumns.flatMap((column, index) => {
        if (!column || typeof column !== 'object') return []
        const rawColumn = column as Record<string, unknown>
        const code = text(rawColumn.code)
        const name = text(rawColumn.name)
        if (!code || !name) return []
        const raw = rawColumn.raw && typeof rawColumn.raw === 'object' && !Array.isArray(rawColumn.raw)
          ? rawColumn.raw as Record<string, unknown>
          : {}
        return [{ code, name, order: numberValue(rawColumn.order) ?? index, raw }]
      })
      return salaryTypeId ? [{ salaryTypeId, salaryCategory, columns }] : []
    })
  } catch {
    return []
  }
}

function parseStringArray(value: string): string[] {
  try {
    const parsed = JSON.parse(value)
    return Array.isArray(parsed) ? parsed.map(text).filter(Boolean) : []
  } catch {
    return []
  }
}

function normalize(value: unknown): string {
  return text(value).replace(/\s+/g, '')
}

function text(value: unknown): string {
  return String(value ?? '').trim()
}
