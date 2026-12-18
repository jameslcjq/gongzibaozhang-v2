import { all, getDatabase, run } from '../db/connection'
import type { InsuranceFinalResult } from '../../shared/insuranceAssessment'
import type { MonthlyPayrollReportResult } from '../../shared/types'
import { createBackpayAdjustmentRow } from './monthly-payroll/backpayAdjustmentRows'
import { v7Money } from './insuranceAssessmentRules'

export type InsuranceSnapshot = MonthlyPayrollReportResult & {
  insuranceFinalResults?: InsuranceFinalResult[]
  insuranceOutputAmounts?: Record<string, number>
}
export function parseInsuranceSnapshot(value: unknown): InsuranceSnapshot | null {
  if (!value) return null
  const parsed = typeof value === 'string' ? JSON.parse(value) : value
  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.sheets)) throw new Error('最终报账快照无效，不能跳过补扣记录')
  if (parsed.insuranceFinalResults !== undefined && !Array.isArray(parsed.insuranceFinalResults)) throw new Error('最终补扣结果损坏')
  return parsed
}
export function preserveInsuranceResults(current: unknown, next: unknown): string | null {
  const previous = parseInsuranceSnapshot(current)
  if (!previous?.insuranceFinalResults?.length) return next ? (typeof next === 'string' ? next : JSON.stringify(next)) : null
  const target = parseInsuranceSnapshot(next)
  if (!target) throw new Error('包含最终补扣结果的快照不能清空')
  return JSON.stringify({ ...target, insuranceFinalResults: previous.insuranceFinalResults })
}
export function assertInsuranceResultDeletable(value: unknown): void {
  if (parseInsuranceSnapshot(value)?.insuranceFinalResults?.some(item => item.status !== 'cancelled')) throw new Error('该记录含已安排或已执行补扣，不能普通删除')
}
export async function readFinalInsuranceResults(unitName: string) {
  const database = await getDatabase()
  const rows = await all<{ id: number; year: number; month: number; archived_at: string | null; report_snapshot: string | null }>(database,
    'SELECT id, year, month, archived_at, report_snapshot FROM monthly_payroll_runs WHERE unit_full_name = ? ORDER BY id', [unitName])
  const seen = new Map<string, InsuranceFinalResult>()
  const items: Array<{ runId: number; archived: boolean; result: InsuranceFinalResult }> = []
  for (const row of rows) {
    const snapshot = parseInsuranceSnapshot(row.report_snapshot)
    for (const item of snapshot?.insuranceFinalResults ?? []) {
      if (!item.key || !item.unitKey || !item.idCard || !Array.isArray(item.details) || !item.details.length || !['scheduled','executed','cancelled'].includes(item.status) || !Number.isFinite(item.amount) || !(item.amount > 0) || item.details.some(detail => !Number.isFinite(detail.amount) || !Number.isFinite(detail.historyDeducted)) || v7Money(item.details.reduce((sum,detail) => sum+detail.amount,0)) !== item.amount) throw new Error('最终补扣结果不完整，停止自动安排')
      const prior = seen.get(item.key)
      if (prior) { if (JSON.stringify(prior) !== JSON.stringify(item)) throw new Error('最终补扣结果冲突，请核对同步/恢复结果'); continue }
      seen.set(item.key, item); items.push({ runId: row.id, archived: Boolean(row.archived_at), result: item })
    }
  }
  return { rows, items }
}
export function overlayInsuranceBackpay(snapshot: InsuranceSnapshot, results: InsuranceFinalResult[], period: string): InsuranceSnapshot {
  const next = structuredClone(snapshot)
  let sheet = next.sheets.find(item => item.name === '补发工资')
  const selected = results.filter(item => item.executionMonth === period && item.status === 'scheduled')
  if (!sheet && !selected.length) return next
  if (!sheet) {
    sheet = { name: '补发工资', columns: ['证件号码','月份','姓名','工资类别','业务年份','岗位工资','薪级工资','岗位津贴','生活补贴','绩效工资','教护龄津贴','特（稀）教龄补贴','艰苦边远津贴','交通费','乡镇补贴','住房补贴','保留绩效奖','补发工资','补扣工资','补发一','补发二','补发三','补发个人所得税','支出一'], rows: [] }
    next.sheets.push(sheet)
  }
  for (const [id, amount] of Object.entries(next.insuranceOutputAmounts ?? {})) {
    const row = sheet.rows.find(row => String(row[0]) === id)
    if (!row || Number(row[23]) !== amount) throw new Error('补发支出一已被修改，不能覆盖')
    row[23] = ''
  }
  const totals = new Map<string, { name: string; amount: number }>()
  for (const item of selected) {
    const prior = totals.get(item.idCard)
    totals.set(item.idCard, { name: item.name, amount: v7Money((prior?.amount ?? 0) + item.amount) })
  }
  next.insuranceOutputAmounts = {}
  const [year, month] = period.split('-').map(Number)
  for (const [id, item] of totals) {
    const matches = sheet.rows.filter(row => String(row[0]) === id)
    if (matches.length > 1) throw new Error('补发同人多行，需先核对批次')
    const row = matches[0] ?? createBackpayAdjustmentRow(id, item.name, year, month)
    if (Number(row[23] || 0) !== 0) throw new Error('已有补发支出一，禁止覆盖或自动叠加')
    row[23] = -item.amount
    if (!matches.length) sheet.rows.push(row)
    next.insuranceOutputAmounts[id] = -item.amount
  }
  sheet.rows = sheet.rows.filter(row => row.slice(5).some(value => Number(value || 0) !== 0))
  return next
}
export async function refreshInsuranceBackpaySnapshot(id: number, unitName: string, year: number, month: number, snapshot: InsuranceSnapshot): Promise<InsuranceSnapshot> {
  const { items } = await readFinalInsuranceResults(unitName)
  const next = overlayInsuranceBackpay(snapshot, items.map(item => item.result), `${year}-${String(month).padStart(2,'0')}`)
  if (JSON.stringify(next) !== JSON.stringify(snapshot)) {
    const database = await getDatabase()
    await run(database, 'UPDATE monthly_payroll_runs SET report_snapshot = ?, payroll_backpay_path = NULL WHERE id = ?', [JSON.stringify(next), id])
  }
  return next
}
