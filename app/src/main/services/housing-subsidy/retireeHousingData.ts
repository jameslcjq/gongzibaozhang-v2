import { all, getDatabase } from '../../db/connection'
import { getWorksheetLocalColumns } from '../../db/schema'
import { getWorksheetByName, tableNameOf } from '../worksheetTable'
import { historyUnitKey } from '../historySalary'
import { readUnitSettings } from '../unitSettings'
import {
  isRetireeSalaryCategory,
  parseHousingAmount,
  type RetireeHousingRow
} from '../../../shared/retireeHousing'
import type { SalaryPeriod } from '../../../shared/salaryPeriod'

/**
 * 退休房补的取数层：当月「退休工资」与历史工资信息表里的退休记录。
 *
 * 历史有两种来源，读法相同：
 *   - 本地月结快照：salary_type_id = 'local-retired'，values 以本地字段名为键；
 *   - 门户回补（一体化同步）：salary_type_id 是一体化的类别 id，values 以一体化列名为键，
 *     靠工资类别名称里的「退休 / 离休」认出退休人员。
 */

export type RetiredTableRow = {
  id: number
  /** 数据库原始行（列名为键），写入留痕用。 */
  raw: Record<string, unknown>
  /** 以字段名为键的整行，写回一体化文件时要用单位、部门等定位字段。 */
  fields: Record<string, unknown>
  housingRow: RetireeHousingRow
}

export const RETIRED_WORKSHEET = '退休工资'

export function toRetiredTableRows(rawRows: Record<string, unknown>[]): RetiredTableRow[] {
  const worksheet = getWorksheetByName(RETIRED_WORKSHEET)
  const columns = getWorksheetLocalColumns(worksheet)
  return rawRows.flatMap((raw) => {
    const fields: Record<string, unknown> = {}
    for (const column of columns) fields[column.field.name] = raw[column.columnName]
    const idCard = normalizeIdCard(fields['证件号码'])
    if (!idCard) return []
    return [
      {
        id: Number(raw.id),
        raw,
        fields,
        housingRow: {
          idCard,
          name: text(fields['姓名']),
          categoryCode: text(fields['工资类别编码']),
          categoryName: text(fields['工资类别名称']),
          batchCode: text(fields['工资批次编码']),
          housing: parseHousingAmount(fields['住房补贴'])
        }
      }
    ]
  })
}

export async function loadRetiredTableRows(): Promise<RetiredTableRow[]> {
  const database = await getDatabase()
  const worksheet = getWorksheetByName(RETIRED_WORKSHEET)
  const rows = await all<Record<string, unknown>>(database, `SELECT * FROM ${tableNameOf(worksheet)} ORDER BY id`)
  return toRetiredTableRows(rows)
}

type HistoryRow = {
  salary_type_id: string
  salary_category: string
  batch_id: string
  name: string
  id_card: string
  values_json: string
}

/**
 * 读某期历史里的退休人员。整期不存在返回 null（调用方必须把它当"无法判断"，
 * 不能当"无变化"或"没有人"）。
 */
export async function loadRetireeHistoryRows(period: SalaryPeriod): Promise<RetireeHousingRow[] | null> {
  const unit = await readUnitSettings()
  const database = await getDatabase()
  const unitKey = historyUnitKey(unit.unitImportCode, unit.unitFullName)
  const periodRows = await all<{ id: number; snapshot_source?: string; sealed?: number }>(
    database,
    'SELECT * FROM history_salary_periods WHERE unit_key = ? AND year = ? AND month = ? LIMIT 1',
    [unitKey, period.year, period.month]
  ).catch((error) => {
    if (error instanceof Error && /no such table/i.test(error.message)) {
      return [] as Array<{ id: number; snapshot_source?: string; sealed?: number }>
    }
    throw error
  })
  const periodRow = periodRows[0]
  if (!periodRow) return null
  const rows = await all<HistoryRow>(
    database,
    `SELECT salary_type_id, salary_category, batch_id, name, id_card, values_json
       FROM history_salary_records
      WHERE period_id = ?
      ORDER BY id`,
    [periodRow.id]
  )
  const hasNonTemporaryRecord = rows.some((row) => row.salary_type_id !== 'local-temporary')
  const isFormalSealed = periodRow.snapshot_source === 'local' && Number(periodRow.sealed) === 1
  if (!isFormalSealed && !hasNonTemporaryRecord) {
    return null
  }
  return rows.flatMap((row) => {
    const values = parseObject(row.values_json)
    const categoryName = text(values['工资类别名称']) || text(row.salary_category)
    const isLocalRetired = row.salary_type_id === 'local-retired'
    const isIntegratedRetiree = !row.salary_type_id.startsWith('local-') && isRetireeSalaryCategory(categoryName)
    if (!isLocalRetired && !isIntegratedRetiree) return []
    const idCard = normalizeIdCard(row.id_card || values['证件号码'])
    if (!idCard) return []
    return [
      {
        idCard,
        name: text(row.name) || text(values['姓名']),
        categoryCode: text(values['工资类别编码']),
        categoryName,
        batchCode: text(values['工资批次编码']) || text(row.batch_id),
        housing: parseHousingAmount(readHistoryValue(values, '住房补贴'))
      }
    ]
  })
}

/** 一体化回补的列名可能带空格或全半角差异，按规范化后的名字找。 */
function readHistoryValue(values: Record<string, unknown>, fieldName: string): unknown {
  if (fieldName in values) return values[fieldName]
  const wanted = normalizeLabel(fieldName)
  for (const [key, value] of Object.entries(values)) {
    if (normalizeLabel(key) === wanted) return value
  }
  return undefined
}

function normalizeLabel(value: string): string {
  return value.replace(/\s+/g, '').replace(/（/g, '(').replace(/）/g, ')')
}

function parseObject(value: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(value) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

export function normalizeIdCard(value: unknown): string {
  return text(value).replace(/[\s,]/g, '').toUpperCase()
}

function text(value: unknown): string {
  return value === null || value === undefined ? '' : String(value).trim()
}
