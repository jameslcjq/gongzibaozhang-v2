import type { SalaryImportProgress } from '../../shared/types'
import { all, getDatabase } from '../db/connection'
import { quoteIdentifier } from '../db/schema'
import { normalizeBatchCode } from './monthly-payroll/batchTotals'
import { normalizeIdCard } from './monthly-payroll/monthlyPayrollUtils'
import { toPayrollPeriod } from './monthly-payroll/payrollPeriod'
import { findColumnByName, getWorksheetByName, tableNameOf } from './worksheetTable'

type Table = SalaryImportProgress['tables'][number]
type Row = { sheet: number; year: unknown; month: unknown; batch: unknown; identity: string | null }
type Counts = { people: Set<string>; rows: number; duplicates: number }
const names = ['在职工资', '退休工资', '其他工资'] as const

function summarize(name: Table['name'], rows: Row[]): Table {
  const identities = new Set<string>()
  const groups = new Map<string | null, Map<string, Counts>>()
  let missingIdentity = 0
  for (const row of rows) {
    const date = toPayrollPeriod(row.year, row.month)
    const period = date ? `${date.year}-${String(date.month).padStart(2, '0')}` : null
    const batches = groups.get(period) ?? new Map<string, Counts>()
    groups.set(period, batches)
    const raw = String(row.batch ?? '').trim()
    // 进度核对需保留缺批次提示，不能把空编码静默归入主批次。
    const code = raw ? normalizeBatchCode(/^\d{1,2}$/.test(raw) ? raw.padStart(3, '0') : raw) : ''
    const batch = batches.get(code) ?? { people: new Set<string>(), rows: 0, duplicates: 0 }
    batches.set(code, batch)
    batch.rows++
    const identity = normalizeIdCard(row.identity)
    if (!identity) {
      missingIdentity++
      continue
    }
    identities.add(identity)
    if (batch.people.has(identity)) batch.duplicates++
    batch.people.add(identity)
  }
  const periods = Array.from(groups, ([period, batches]) => ({
    period,
    batches: Array.from(batches, ([code, batch]) => ({
      code, rows: batch.rows, people: batch.people.size, duplicates: batch.duplicates
    })).sort((a, b) => a.code.localeCompare(b.code))
  })).sort((a, b) => (b.period ?? '').localeCompare(a.period ?? ''))
  return { name, people: identities.size, rows: rows.length, missingIdentity, periods }
}

export async function getSalaryImportProgress(): Promise<SalaryImportProgress> {
  // 单条查询读取三表同一快照。证件号仅用于进程内去重，不随 IPC 返回。
  const sql = names.map((name, index) => {
    const sheet = getWorksheetByName(name)
    const col = (field: string) => quoteIdentifier(findColumnByName(sheet, field))
    return `SELECT ${index} AS sheet, ${col('业务年度')} AS year, ${col('月份')} AS month,
      ${col('工资批次编码')} AS batch, ${col('证件号码')} AS identity FROM ${tableNameOf(sheet)}`
  }).join(' UNION ALL ')
  const rows = await all<Row>(await getDatabase(), sql)
  const tables = names.map((name, index) => summarize(name, rows.filter(row => row.sheet === index)))
  const periods = new Set(tables.flatMap(table => table.periods.map(item => item.period)).filter(Boolean))
  return { periodConflict: periods.size > 1, tables }
}
