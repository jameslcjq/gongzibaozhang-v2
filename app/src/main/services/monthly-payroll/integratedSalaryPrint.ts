import { all, getDatabase } from '../../db/connection'
import { getWorksheetLocalColumns } from '../../db/schema'
import { getWorksheetByName, tableNameOf } from '../worksheetTable'
import { listHistorySalaryPeriods, listHistorySalaryRecords } from '../historySalary'
import { readUnitSettings } from '../unitSettings'
import type { SalaryPeriod } from '../../../shared/salaryPeriod'
import type { HistorySalaryRecord } from '../../../shared/historySalary'
import type { SalaryExtraSheet } from './salaryPrintHtml'
import { resolveHistorySalaryCategoryLabel } from '../../../shared/historySalary'
import { toPayrollPeriod } from './payrollPeriod'

export const INTEGRATED_PRINT_SHEETS = ['在职工资', '退休工资', '其他工资'] as const
type SheetName = typeof INTEGRATED_PRINT_SHEETS[number]
type Row = Record<string, unknown>

export function historyPrintRows(records: HistorySalaryRecord[], name: SheetName): Row[] {
  return records.flatMap((record) => {
    if (record.salaryTypeId === 'local-temporary') return []
    const values: Row = { ...record.values }
    for (const column of record.fieldColumns) {
      const value = record.values[column.code] ?? record.rawValues[column.code] ?? record.values[column.name]
      if (value !== undefined) values[column.name] = value
    }
    const localType = { 'local-active': '在职工资', 'local-retired': '退休工资', 'local-other': '其他工资' }[record.salaryTypeId]
    const category = String(values['工资类别名称'] ?? resolveHistorySalaryCategoryLabel(record.salaryCategory, record.rawValues))
    const retired = /退休|离休/.test(category)
    // 一体化回补的退休明细仍沿用导入拆分规则：备注一非空归其他工资。
    const target = localType ?? (/其他|遗属|遗补/.test(category) || (retired && String(values['备注一'] ?? '').trim())
      ? '其他工资' : retired ? '退休工资' : '在职工资')
    if (target !== name) return []
    return [{ ...values, 姓名: record.name, 证件号码: record.idCard }]
  })
}

export async function loadIntegratedSalaryPrintSheets(period: SalaryPeriod): Promise<SalaryExtraSheet[]> {
  if (!period || !Number.isInteger(period.year) || period.year < 1 || !Number.isInteger(period.month) || period.month < 1 || period.month > 12) {
    throw new Error('请选择有效的工资打印月份')
  }
  const unit = await readUnitSettings()
  const history = (await listHistorySalaryPeriods()).find((p) => p.year === period.year && p.month === period.month)
  const database = await getDatabase()
  const local = new Map<SheetName, Row[]>()
  const localPeriods = new Set<string>()
  if (!history?.sealed) {
    for (const name of INTEGRATED_PRINT_SHEETS) {
      const worksheet = getWorksheetByName(name)
      const columns = getWorksheetLocalColumns(worksheet)
      const yearCol = columns.find((c) => c.field.name === '业务年度' || c.field.name === '年度')?.columnName ?? '业务年度'
      const monthCol = columns.find((c) => c.field.name === '月份')?.columnName ?? '月份'
      const rows = await all<Row>(database, `SELECT * FROM ${tableNameOf(worksheet)} ORDER BY id`)
      rows.forEach((row) => {
        const parsed = toPayrollPeriod(row[yearCol] ?? row['年度'], row[monthCol])
        localPeriods.add(parsed ? `${parsed.year}-${parsed.month}` : 'invalid')
      })
      local.set(name, rows.filter((row) => {
        const parsed = toPayrollPeriod(row[yearCol] ?? row['年度'], row[monthCol])
        return parsed?.year === period.year && parsed?.month === period.month
      }))
    }
  }
  // 一个期间只选一种来源。封存月份始终读历史；当前表已推进或清空后也从该月历史读取。
  const useHistory = Boolean(history?.sealed || ![...local.values()].some((rows) => rows.length))
  if (!useHistory && localPeriods.size > 1) throw new Error('三张工资表包含多个期间，请先统一工资月份后打印。')
  const records = useHistory && history ? await listHistorySalaryRecords(period) : []
  const expectedRowCount = history ? (history.validRowCount ?? history.rowCount) : 0
  if (useHistory && (!history || records.length === 0 || records.length !== expectedRowCount)) {
    throw new Error(`${period.year}年${period.month}月没有完整的历史工资数据，无法打印；不会改用其他月份工资。`)
  }
  const result: SalaryExtraSheet[] = []
  for (const name of INTEGRATED_PRINT_SHEETS) {
    const rows = useHistory ? historyPrintRows(records, name) : local.get(name) ?? []
    if (!rows.length) continue
    const columns = getWorksheetLocalColumns(getWorksheetByName(name))
    const excluded = new Set(['业务年度', '年度', '月份', '部门内序号'])
    const totals = new Set(['应发工资', '应发工资小计', '代扣合计', '实发合计'])
    // R-PRINT-20261020-01：扣发与五险一金即使当月为零也保留，便于逐人核对。
    const deductions = new Set(['补扣工资', '当月个人所得税', '公积金', '养老保险缴费', '职业年金缴费',
      '医疗保险', '失业保险', '支出一', '支出二', '支出三', '代扣工资'])
    const printable = columns.filter(({ field, columnName }) => field.name === '姓名' ||
      (!excluded.has(field.name) && (field.type === '数值' || [6, 31].includes(field.controlType)) &&
        (totals.has(field.name) || (name === '在职工资' && deductions.has(field.name)) || rows.some((row) => Number(row[columnName]) !== 0 && row[columnName] != null && row[columnName] !== ''))) ||
      (field.name.startsWith('备注') && rows.some((row) => String(row[columnName] ?? '').trim())))
    const labels = ['序号', ...printable.map(({ field }) => field.name)]
    const data: Array<Array<string | number>> = rows.map((row, index) => [index + 1, ...printable.map(({ field, columnName }) => {
      const value = row[columnName]
      if (name === '在职工资' && (field.type === '数值' || [6, 31].includes(field.controlType)) && (value == null || value === '')) return 0
      return typeof value === 'number' ? value : String(value ?? '')
    })])
    const total: Array<string | number> = ['合计', ...printable.map(({ field, columnName }) => {
      if (!(field.type === '数值' || [6, 31].includes(field.controlType))) return ''
      return Math.round(rows.reduce((sum, row) => sum + Number(row[columnName] || 0), 0) * 100) / 100
    })]
    result.push({ name, rows: [
      [`${unit.unitFullName} ${period.year}年${period.month}月${name}`], labels, ...data, total
    ], merges: [`A1:${columnAddress(labels.length - 1)}1`], columnWidths: labels.map(() => 70) })
  }
  if (!result.length) throw new Error(`${period.year}年${period.month}月没有可打印的工资数据`)
  return result
}

function columnAddress(index: number): string {
  let value = index + 1
  let label = ''
  while (value > 0) { value -= 1; label = String.fromCharCode(65 + value % 26) + label; value = Math.floor(value / 26) }
  return label
}
