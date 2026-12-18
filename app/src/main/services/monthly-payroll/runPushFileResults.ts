import { all, getDatabase, run } from '../../db/connection'
import type { MonthlyPayrollPushFileResult } from '../../../shared/types'
import { text } from './monthlyPayrollUtils'


export const PUSH_FILE_KINDS = new Set(['salary', 'retired-salary', 'backpay', 'retired-backpay'])

export const PUSH_FILE_OUTCOMES = new Set(['success', 'failed', 'unknown'])


export function parsePushFileResults(value: unknown): MonthlyPayrollPushFileResult[] {
  if (!value || typeof value !== 'string') return []
  try {
    const parsed = JSON.parse(value) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed.flatMap((item) => {
      if (!item || typeof item !== 'object') return []
      const source = item as Record<string, unknown>
      if (!PUSH_FILE_KINDS.has(String(source.kind)) || !PUSH_FILE_OUTCOMES.has(String(source.outcome))) return []
      return [
        {
          kind: source.kind as MonthlyPayrollPushFileResult['kind'],
          fileName: String(source.fileName ?? ''),
          salaryType: source.salaryType ? String(source.salaryType) : undefined,
          outcome: source.outcome as MonthlyPayrollPushFileResult['outcome'],
          message: source.message ? String(source.message) : undefined,
          rowKeys: Array.isArray(source.rowKeys) ? source.rowKeys.map(String) : undefined,
          at: String(source.at ?? '')
        }
      ]
    })
  } catch {
    return []
  }
}


/**
 * 追加一条逐文件推送结果。只追加不改写：同一个文件先 unknown 后人工处理，
 * 两条都留着，判断时以"本期有没有成功或不明的记录"为准。
 */
export async function recordMonthlyPayrollPushFileResult(
  runId: number,
  result: MonthlyPayrollPushFileResult
): Promise<void> {
  if (!PUSH_FILE_KINDS.has(result.kind) || !PUSH_FILE_OUTCOMES.has(result.outcome)) {
    throw new Error('推送结果格式不正确')
  }
  const database = await getDatabase()
  const rows = await all<{ year: number; month: number; push_file_results: string | null }>(
    database,
    'SELECT year, month, push_file_results FROM monthly_payroll_runs WHERE id = ? LIMIT 1',
    [runId]
  )
  if (!rows[0]) throw new Error('未找到工资报账记录，推送结果未保存')
  const next = [...parsePushFileResults(rows[0].push_file_results), { ...result, at: result.at || new Date().toISOString() }]
  await run(database, 'BEGIN IMMEDIATE')
  try {
    await run(database, 'UPDATE monthly_payroll_runs SET push_file_results = ? WHERE id = ?', [JSON.stringify(next), runId])
    if (
      (result.kind === 'backpay' || result.kind === 'retired-backpay') &&
      (result.outcome === 'success' || result.outcome === 'unknown')
    ) {
      for (const rowKey of new Set((result.rowKeys ?? []).map((value) => String(value).trim()).filter(Boolean))) {
        await run(
          database,
          `INSERT INTO monthly_payroll_backpay_push_ledger
             (year, month, kind, row_key, outcome, file_name, message, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [rows[0].year, rows[0].month, result.kind, rowKey, result.outcome, result.fileName, result.message ?? null, result.at || new Date().toISOString()]
        )
      }
    }
    await run(database, 'COMMIT')
  } catch (error) {
    await run(database, 'ROLLBACK')
    throw error
  }
}


/**
 * 同一业务月所有记录（含已过期、已月结、反月结后重新生成的）的逐文件推送结果。
 * 补发防重复要跨记录判断：重新生成报表会新增记录、换文件名，但一体化里已经累加过的补发还在。
 */
export async function listPeriodPushFileResults(
  year: number,
  month: number
): Promise<Array<MonthlyPayrollPushFileResult & { runId: number }>> {
  const database = await getDatabase()
  const rows = await all<{ id: number; push_file_results: string | null }>(
    database,
    'SELECT id, push_file_results FROM monthly_payroll_runs WHERE year = ? AND month = ? ORDER BY id',
    [year, month]
  )
  const runResults = rows.flatMap((row) => parsePushFileResults(row.push_file_results).map((item) => ({ ...item, runId: Number(row.id) })))
  const ledgerRows = await all<{
    kind: 'backpay' | 'retired-backpay'
    row_key: string
    outcome: 'success' | 'unknown'
    file_name: string | null
    message: string | null
    created_at: string
  }>(
    database,
    `SELECT kind, row_key, outcome, file_name, message, created_at
       FROM monthly_payroll_backpay_push_ledger
      WHERE year = ? AND month = ?`,
    [year, month]
  )
  const ledgerResults = ledgerRows.map((row) => ({
    kind: row.kind,
    fileName: row.file_name || '永久补发防重复账本',
    outcome: row.outcome,
    message: row.message || undefined,
    rowKeys: [row.row_key],
    at: row.created_at,
    runId: 0
  }))
  return [...runResults, ...ledgerResults]
}
