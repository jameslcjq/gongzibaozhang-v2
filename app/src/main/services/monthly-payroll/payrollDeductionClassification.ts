import { all, getDatabase } from '../../db/connection'
import { getWorksheetLocalColumns } from '../../db/schema'
import { readUnitSettings } from '../unitSettings'
import { getWorksheetByName, tableNameOf } from '../worksheetTable'
import { normalizeIdCard, num, roundMoney, text } from './monthlyPayrollUtils'

export const DEDUCTION_CLASSIFICATION_KIND = 'monthly-payroll.deduction-classification'
export type InsuranceArrears = { pension: number; annuity: number; medical: number; unemployment: number }
export type DeductionClassification = {
  idCard: string
  batchCode: string
  name: string
  amount: number
  insurance: InsuranceArrears
  sourceRow: number
}
export type DeductionEvidence = {
  version: 1
  unitName: string
  period: string
  sourceName: string
  sourceSha256: string
  entries: DeductionClassification[]
}
export const emptyInsuranceArrears = (): InsuranceArrears => ({ pension: 0, annuity: 0, medical: 0, unemployment: 0 })
export const insuranceArrearsTotal = (value: InsuranceArrears): number => roundMoney(value.pension + value.annuity + value.medical + value.unemployment)
export const deductionIdentity = (idCard: string, batchCode: string): string => `${normalizeIdCard(idCard)}\u0000${batchCode}`

/** 可同步的确认依据；不凭金额余数猜测保险，不依赖另一台机器的文件路径或行主键。 */
export function parseDeductionEvidence(json: string): DeductionEvidence {
  const value: DeductionEvidence = JSON.parse(json)
  if (value?.version !== 1 || !value.unitName || !/^\d{4}-(0[1-9]|1[0-2])$/.test(value.period) ||
      !value.sourceName || !/^[a-f\d]{64}$/i.test(value.sourceSha256) || !Array.isArray(value.entries) || !value.entries.length) {
    throw new Error('保险补缴分类依据不完整，请核对操作记录')
  }
  const seen = new Set<string>()
  for (const entry of value.entries) {
    const key = deductionIdentity(entry.idCard, entry.batchCode)
    if (!/^[\dX]{18}$/.test(normalizeIdCard(entry.idCard)) || typeof entry.batchCode !== 'string' ||
        !entry.name || !Number.isInteger(entry.sourceRow) || entry.sourceRow < 1 || seen.has(key) ||
        !Number.isFinite(entry.amount) || entry.amount <= 0 || !entry.insurance ||
        !['pension', 'annuity', 'medical', 'unemployment'].every(k => {
          const amount = entry.insurance[k as keyof InsuranceArrears]
          return Number.isFinite(amount) && amount >= 0 && roundMoney(amount) === amount
        }) || insuranceArrearsTotal(entry.insurance) !== entry.amount) {
      throw new Error(`保险补缴分类重复或金额不一致：${entry.name || '未知人员'}`)
    }
    seen.add(key)
  }
  return value
}

export function splitClassifiedDeduction(mixed: number, insurance: number): { tax: number; insurance: number } {
  if (!Number.isFinite(mixed) || !Number.isFinite(insurance) || insurance < 0 || (insurance > 0 && mixed < insurance)) {
    throw new Error('补扣工资不足以对应已确认保险补缴，已停止生成，请核对金额')
  }
  return { tax: roundMoney(mixed - insurance), insurance }
}

export function addInsuranceArrears(target: InsuranceArrears, source: InsuranceArrears): void {
  for (const key of ['pension', 'annuity', 'medical', 'unemployment'] as const) target[key] = roundMoney(target[key] + source[key])
}

export async function readPayrollDeductionClassifications(): Promise<DeductionClassification[]> {
  const database = await getDatabase()
  const batches = await all<{ meta_json: string }>(database,
    'SELECT meta_json FROM operation_batches WHERE kind = ? ORDER BY id', [DEDUCTION_CLASSIFICATION_KIND])
  if (!batches.length) return []
  const unit = await readUnitSettings()
  const worksheet = getWorksheetByName('在职工资')
  const columns = getWorksheetLocalColumns(worksheet)
  const column = (name: string): string => {
    const found = columns.find(c => c.field.name === name)
    if (!found) throw new Error(`保险补缴核对缺少工资字段：${name}`)
    return found.columnName
  }
  const idColumn = column('证件号码'), batchColumn = column('工资批次编码')
  const yearColumn = column('业务年度'), monthColumn = column('月份'), mixedColumn = column('补扣工资')
  const rows = await all<Record<string, unknown>>(database, `SELECT * FROM ${tableNameOf(worksheet)}`)
  const periods = new Set(rows.map(row => `${num(row[yearColumn])}-${String(num(row[monthColumn])).padStart(2, '0')}`))
  const current = new Map<string, Record<string, unknown>>()
  for (const row of rows) {
    const key = deductionIdentity(text(row[idColumn]), text(row[batchColumn]))
    if (!current.has(key) || num(row.id) > num(current.get(key)!.id)) current.set(key, row)
  }
  const entries = new Map<string, DeductionClassification>()
  for (const batch of batches) {
    const evidence = parseDeductionEvidence(batch.meta_json)
    if (evidence.unitName !== unit.unitFullName || !periods.has(evidence.period)) continue
    for (const entry of evidence.entries) {
      const key = deductionIdentity(entry.idCard, entry.batchCode)
      const row = current.get(key)
      if (!row) throw new Error(`保险补缴依据中的${entry.name}在本期工资中不存在，请核对人员和批次`)
      const previous = entries.get(key)
      if (previous && JSON.stringify(previous) !== JSON.stringify(entry)) throw new Error(`${entry.name}存在冲突的保险补缴分类，请核对操作记录`)
      splitClassifiedDeduction(num(row[mixedColumn]), entry.amount)
      entries.set(key, entry)
    }
  }
  return [...entries.values()]
}

export function classifiedInsuranceForPerson(entries: DeductionClassification[], idCard: string, batchCode?: string): InsuranceArrears {
  const result = emptyInsuranceArrears()
  for (const entry of entries) {
    if (normalizeIdCard(entry.idCard) === normalizeIdCard(idCard) && (batchCode === undefined || entry.batchCode === batchCode)) addInsuranceArrears(result, entry.insurance)
  }
  return result
}
