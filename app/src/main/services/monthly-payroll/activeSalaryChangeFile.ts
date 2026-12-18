import { all, getDatabase } from '../../db/connection'
import { getWorksheetLocalColumns } from '../../db/schema'
import { getWorksheetByName } from '../worksheetTable'
import { historyUnitKey } from '../historySalary'
import { readUnitSettings } from '../unitSettings'
import { isRetireeSalaryCategory, sameMoney } from '../../../shared/retireeHousing'
import type { SalaryPeriod } from '../../../shared/salaryPeriod'
import type { MonthlyPayrollReportSheet } from '../../../shared/types'
import { SALARY_IMPORT_FIELD_ORDER } from './integratedPayroll'
import {
  activeSalaryImportHeaders,
  buildIncludedColumnIndexes,
  buildLookupSheets,
  outputColumnIndexes,
  SALARY_IMPORT_FIELD_COLUMNS,
  type SalaryImportWorkbookSheet
} from './salaryImportWorkbook'
import { previousSalaryPeriod } from './retireeHousingChangeFile'

/**
 * 本地数据模式的在职工资变动回传。
 *
 * 工资表模式靠"工资表对比本地"找出变化；本地数据模式没有工资表，改用**上月封存**作基准：
 * 本月「在职工资」与上月月结封存的在职记录逐人、逐批次、逐字段比较，只出变了的人和变了的字段。
 * 字段表与工资表模式同一份（SALARY_IMPORT_FIELD_ORDER）：不含个税、补发、补扣、代扣、应发、实发，
 * 这些要么一体化自己算，要么走补发文件。
 *
 * 按「工资类别 × 工资批次」分工作表：一体化导入接口一次只对应一个批次（salbatch_id），
 * 001 工资与 002 数币（交通费）不能混在一张表里。001 批次的表名就是类别编码（如 002），
 * 其他批次命名为「类别编码-批次编码」（如 002-002），推送前按表拆开、改回类别编码再上传。
 */

export const ACTIVE_CHANGE_SHEET_NAME = '在职工资变动'

const FIXED_FIELDS = [
  '单位编码',
  '单位名称',
  '工资类别编码',
  '工资类别名称',
  '业务年度',
  '月份',
  '姓名',
  '证件号码',
  '工资批次编码',
  '工资批次名称',
  '内设部门编码',
  '内设部门名称',
  '部门内序号'
] as const

export type ActiveSalaryRow = {
  idCard: string
  batchCode: string
  fields: Record<string, unknown>
}

export type ActiveSalaryChange = {
  row: ActiveSalaryRow
  /** 变了的字段及前后值。新进人员 previous 为 null。 */
  changes: Array<{ field: string; previous: number | null; current: number }>
}

export type ActiveSalaryDiffResult = {
  changes: ActiveSalaryChange[]
  baselineMissing: boolean
  unresolved: ActiveSalaryRow[]
}

export function diffActiveSalary(input: {
  current: ActiveSalaryRow[]
  previous: ActiveSalaryRow[] | null
}): ActiveSalaryDiffResult {
  if (input.previous === null) return { changes: [], baselineMissing: true, unresolved: [] }
  const previousByKey = new Map<string, ActiveSalaryRow[]>()
  const previousByIdCard = new Map<string, ActiveSalaryRow[]>()
  for (const row of input.previous) {
    push(previousByKey, `${row.idCard}|${row.batchCode}`, row)
    push(previousByIdCard, row.idCard, row)
  }
  const currentCountByIdCard = new Map<string, number>()
  for (const row of input.current) currentCountByIdCard.set(row.idCard, (currentCountByIdCard.get(row.idCard) ?? 0) + 1)

  const result: ActiveSalaryDiffResult = { changes: [], baselineMissing: false, unresolved: [] }
  for (const row of input.current) {
    let matches = previousByKey.get(`${row.idCard}|${row.batchCode}`) ?? []
    // 一体化回补的历史里批次是一体化内部 id，对不上 001/002：两边都只有一行时按人对应。
    if (!matches.length) {
      const sameIdCard = previousByIdCard.get(row.idCard) ?? []
      if (sameIdCard.length === 1 && currentCountByIdCard.get(row.idCard) === 1 && !isThreeDigit(sameIdCard[0].batchCode)) {
        matches = sameIdCard
      }
    }
    if (matches.length > 1) {
      result.unresolved.push(row)
      continue
    }
    const previous = matches[0]
    const changes: ActiveSalaryChange['changes'] = []
    for (const field of SALARY_IMPORT_FIELD_ORDER) {
      const current = amount(row.fields[field])
      if (!previous) {
        if (current !== 0) changes.push({ field, previous: null, current })
        continue
      }
      const before = amount(previous.fields[field])
      if (!sameMoney(before, current)) changes.push({ field, previous: before, current })
    }
    if (changes.length) result.changes.push({ row, changes })
  }
  return result
}

export type ActiveSalaryChangeFileResult = {
  workbookSheets: SalaryImportWorkbookSheet[]
  reportSheet: MonthlyPayrollReportSheet | null
  warnings: string[]
}

export function assembleActiveSalaryChangeFile(input: {
  period: SalaryPeriod
  previousPeriod: SalaryPeriod
  diff: ActiveSalaryDiffResult
  headers: string[]
  unit: { unitImportCode: string; unitFullName: string }
}): ActiveSalaryChangeFileResult {
  const previousLabel = `${input.previousPeriod.year}年${input.previousPeriod.month}月`
  const warnings: string[] = []
  if (input.diff.baselineMissing) {
    warnings.push(
      `在职工资变动：历史工资中没有 ${previousLabel} 的封存，无法判断哪些人变了，本次未生成在职工资导入文件，回传尚未完成，请人工核实（不是"无变化"）`
    )
    return { workbookSheets: [], reportSheet: null, warnings }
  }
  if (input.diff.unresolved.length) {
    warnings.push(`在职工资变动：${names(input.diff.unresolved)} 在 ${previousLabel} 封存中同批次有多条记录，无法比较，请人工核实`)
  }

  const groups = new Map<string, { code: string; batch: string; changes: ActiveSalaryChange[] }>()
  const noCategory: ActiveSalaryRow[] = []
  for (const change of input.diff.changes) {
    const code = String(change.row.fields['工资类别编码'] ?? '').replace(/\D/g, '')
    if (!/^\d{3}$/.test(code)) {
      noCategory.push(change.row)
      continue
    }
    const batch = isThreeDigit(change.row.batchCode) ? change.row.batchCode : ''
    if (!batch) {
      noCategory.push(change.row)
      continue
    }
    const key = `${code}|${batch}`
    const group = groups.get(key) ?? { code, batch, changes: [] }
    group.changes.push(change)
    groups.set(key, group)
  }
  if (noCategory.length) {
    warnings.push(`在职工资变动：${names(noCategory)} 缺少工资类别编码或工资批次编码，未写入导入文件，请人工处理`)
  }

  const dataSheets: SalaryImportWorkbookSheet[] = []
  const reportRows: Array<Array<string | number>> = []
  const orderedGroups = [...groups.values()].sort((a, b) => `${a.code}${a.batch}`.localeCompare(`${b.code}${b.batch}`))
  for (const group of orderedGroups) {
    const fields = new Set(group.changes.flatMap((change) => change.changes.map((item) => item.field)))
    const includedFields = SALARY_IMPORT_FIELD_ORDER.filter((field) => fields.has(field))
    const includedColumns = buildIncludedColumnIndexes(includedFields)
    const columnIndexes = outputColumnIndexes(input.headers, includedColumns)
    const rows = group.changes.map((change, index) => {
      const row = new Array<string | number>(input.headers.length).fill('')
      FIXED_FIELDS.forEach((field, column) => {
        row[column] = cell(change.row.fields[field])
      })
      row[0] = row[0] || input.unit.unitImportCode
      row[1] = row[1] || input.unit.unitFullName
      row[4] = input.period.year
      row[5] = input.period.month
      row[7] = change.row.idCard
      row[12] = amount(change.row.fields['部门内序号']) || index + 1
      // 被纳入的字段按当前值整列写出（与工资表模式同口径）：没变的人写同样的值，一体化里等于没改。
      for (const field of includedFields) {
        const value = amount(change.row.fields[field])
        if (field === '其他一') {
          row[27] = value
          const remark = String(change.row.fields['备注一'] ?? '').trim()
          row[44] = remark || (value > 0 ? '乡镇补贴' : '')
          continue
        }
        // 列位置与工资表模式同一张表（SALARY_IMPORT_FIELD_COLUMNS），其他一在上面单独处理。
        const position = SALARY_IMPORT_FIELD_COLUMNS[field]?.[0]
        if (position !== undefined) row[position] = value
      }
      reportRows.push([
        reportRows.length + 1,
        String(change.row.fields['姓名'] ?? ''),
        change.row.idCard,
        group.batch,
        change.changes
          .map((item) => `${item.field} ${item.previous === null ? '新增' : item.previous}→${item.current}`)
          .join('；')
      ])
      return row
    })
    const aoa = [input.headers, ...rows].map((row) => columnIndexes.map((column) => row[column] ?? ''))
    dataSheets.push({ name: group.batch === '001' ? group.code : `${group.code}-${group.batch}`, aoa })
  }

  if (!dataSheets.length) return { workbookSheets: [], reportSheet: null, warnings }
  return {
    workbookSheets: [...dataSheets, ...buildLookupSheets(['', input.unit.unitFullName])],
    reportSheet: {
      name: ACTIVE_CHANGE_SHEET_NAME,
      columns: ['序号', '姓名', '证件号码', '工资批次', `变动（${previousLabel}→本月）`],
      rows: reportRows
    },
    warnings
  }
}

export async function buildActiveSalaryChangeFile(input: {
  period: SalaryPeriod
  activeRawRows: Record<string, unknown>[]
  unit: { unitImportCode: string; unitFullName: string }
}): Promise<ActiveSalaryChangeFileResult> {
  const current = toActiveRows(input.activeRawRows)
  if (!current.length) return { workbookSheets: [], reportSheet: null, warnings: [] }
  const previousPeriod = previousSalaryPeriod(input.period)
  const previous = await loadActiveHistoryRows(previousPeriod)
  const diff = diffActiveSalary({ current, previous })
  return assembleActiveSalaryChangeFile({
    period: input.period,
    previousPeriod,
    diff,
    headers: activeSalaryImportHeaders(),
    unit: input.unit
  })
}

function toActiveRows(rawRows: Record<string, unknown>[]): ActiveSalaryRow[] {
  const columns = getWorksheetLocalColumns(getWorksheetByName('在职工资'))
  // 同人同批次保留最后一条（与 loadIntegratedRows 同口径）。
  const byKey = new Map<string, ActiveSalaryRow & { id: number }>()
  for (const raw of rawRows) {
    const fields: Record<string, unknown> = {}
    for (const column of columns) fields[column.field.name] = raw[column.columnName]
    const idCard = normalizeIdCard(fields['证件号码'])
    if (!idCard) continue
    const batchCode = String(fields['工资批次编码'] ?? '').trim()
    const id = Number(raw.id) || 0
    const key = `${idCard}|${batchCode}`
    const existing = byKey.get(key)
    if (!existing || id > existing.id) byKey.set(key, { id, idCard, batchCode, fields })
  }
  return [...byKey.values()].map(({ idCard, batchCode, fields }) => ({ idCard, batchCode, fields }))
}

type HistoryRow = {
  salary_type_id: string
  salary_category: string
  batch_id: string
  id_card: string
  values_json: string
}

/** 上月在职封存；整期不存在返回 null（不能当"无变化"）。 */
async function loadActiveHistoryRows(period: SalaryPeriod): Promise<ActiveSalaryRow[] | null> {
  const unit = await readUnitSettings()
  const database = await getDatabase()
  const periodRows = await all<{ id: number; snapshot_source: string; sealed: number }>(
    database,
    'SELECT id, snapshot_source, sealed FROM history_salary_periods WHERE unit_key = ? AND year = ? AND month = ? LIMIT 1',
    [historyUnitKey(unit.unitImportCode, unit.unitFullName), period.year, period.month]
  ).catch((error) => {
    if (error instanceof Error && /no such table/i.test(error.message)) {
      return [] as Array<{ id: number; snapshot_source: string; sealed: number }>
    }
    throw error
  })
  const periodRow = periodRows[0]
  if (!periodRow) return null
  const rows = await all<HistoryRow>(
    database,
    `SELECT salary_type_id, salary_category, batch_id, id_card, values_json
       FROM history_salary_records WHERE period_id = ? ORDER BY id`,
    [periodRow.id]
  )
  const output: ActiveSalaryRow[] = []
  let hasNonTemporaryRecord = false
  for (const row of rows) {
    if (row.salary_type_id !== 'local-temporary') hasNonTemporaryRecord = true
    const values = parseObject(row.values_json)
    const category = String(values['工资类别名称'] ?? row.salary_category ?? '')
    const isLocalActive = row.salary_type_id === 'local-active'
    const isIntegratedActive =
      !row.salary_type_id.startsWith('local-') && !isRetireeSalaryCategory(category) && !/其他|遗属|遗补/.test(category)
    if (!isLocalActive && !isIntegratedActive) continue
    const idCard = normalizeIdCard(row.id_card || values['证件号码'])
    if (!idCard) continue
    const batchCode = String(values['工资批次编码'] ?? row.batch_id ?? '').trim()
    output.push({ idCard, batchCode, fields: normalizeKeys(values) })
  }
  // 仅做过独立校聘月结（sealed=0 且无正式工资记录）的报账月，不能当作“上月在职已封存且为0人”。
  const isFormalSealed = periodRow.snapshot_source === 'local' && Number(periodRow.sealed) === 1
  if (!output.length && !isFormalSealed && !hasNonTemporaryRecord) {
    return null
  }
  return output
}

function normalizeKeys(values: Record<string, unknown>): Record<string, unknown> {
  const output: Record<string, unknown> = { ...values }
  for (const [key, value] of Object.entries(values)) {
    const normalized = key.replace(/\s+/g, '').replace(/\(/g, '（').replace(/\)/g, '）')
    if (!(normalized in output)) output[normalized] = value
  }
  return output
}

function amount(value: unknown): number {
  if (value === null || value === undefined || value === '') return 0
  const parsed = Number(String(value).replace(/,/g, '').trim())
  return Number.isFinite(parsed) ? parsed : 0
}

function cell(value: unknown): string | number {
  if (value === null || value === undefined) return ''
  if (typeof value === 'number') return Number.isFinite(value) ? value : ''
  return String(value).trim()
}

function isThreeDigit(value: string): boolean {
  return /^\d{3}$/.test(value)
}

function push<T>(map: Map<string, T[]>, key: string, value: T): void {
  const list = map.get(key) ?? []
  list.push(value)
  map.set(key, list)
}

function names(rows: ActiveSalaryRow[]): string {
  const list = rows.map((row) => String(row.fields['姓名'] ?? '') || row.idCard)
  return list.length > 8 ? `${list.slice(0, 8).join('、')} 等 ${list.length} 人` : list.join('、')
}

function normalizeIdCard(value: unknown): string {
  return String(value ?? '').replace(/[\s,]/g, '').toUpperCase()
}

function parseObject(value: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(value) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}
