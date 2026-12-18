import { all, getDatabase } from '../db/connection'
import { getWorksheetLocalColumns } from '../db/schema'
import { getWorksheetByName, tableNameOf } from './worksheetTable'
import type { SalaryPeriod } from '../../shared/salaryPeriod'

type Row = Record<string, unknown>
const salaryWorksheetNames = ['在职工资', '退休工资', '其他工资'] as const
const yearFieldNames = ['业务年度', '年度']
const monthFieldNames = ['月份']
const text = (value: unknown): string => String(value ?? '').trim()
const pickColumn = (columns: string[], candidates: string[]) => candidates.find(column => columns.includes(column))

/** 三张工资表必须处于同一有效月份。 */
export async function resolveCurrentSalaryPeriod(): Promise<SalaryPeriod> {
  const database = await getDatabase()
  const found = new Map<string, SalaryPeriod>()
  for (const worksheetName of salaryWorksheetNames) {
    let worksheet: ReturnType<typeof getWorksheetByName>
    try {
      worksheet = getWorksheetByName(worksheetName)
    } catch {
      continue
    }
    const columns = getWorksheetLocalColumns(worksheet).map((column) => column.columnName)
    const yearColumn = pickColumn(columns, yearFieldNames)
    const monthColumn = pickColumn(columns, monthFieldNames)
    if (!yearColumn || !monthColumn) continue
    for (const row of await all<Row>(database, `SELECT * FROM ${tableNameOf(worksheet)}`)) {
      const year = Number(text(row[yearColumn]))
      const month = Number(text(row[monthColumn]))
      if (!Number.isInteger(year) || year < 1 || !Number.isInteger(month) || month < 1 || month > 12) throw new Error('工资数据包含无效的业务年度或月份。')
      found.set(`${year}-${month}`, { year, month })
    }
  }
  const periods = Array.from(found.values())
  if (periods.length === 0) throw new Error('三张工资表里没有数据，无法判断当前月份。')
  if (periods.length > 1) {
    const list = periods.map((item) => `${item.year}年${item.month}月`).join('、')
    throw new Error(`三张工资表里同时存在多个月份（${list}），状态异常，请先统一工资数据期间。`)
  }
  return periods[0]
}
