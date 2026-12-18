import { resolveHistorySalaryBatchCode, type HistorySalaryRecord } from './historySalary'

type PerformanceSalaryRecord = Pick<
  HistorySalaryRecord,
  'salaryCategory' | 'batchId' | 'values' | 'rawValues'
> & {
  batchName?: string
}

export function isPublicInstitutionSalaryCategory(value: unknown): boolean {
  return /^(?:\d+)?事业$/.test(text(value).replace(/\s+/g, ''))
}

export function isEligiblePerformanceSalaryRecord(
  record: PerformanceSalaryRecord
): boolean {
  return (
    isPublicInstitutionSalaryCategory(historySalaryCategory(record)) &&
    resolveHistorySalaryBatchCode(record) === '001'
  )
}

function historySalaryCategory(record: PerformanceSalaryRecord): string {
  for (const values of [record.values, record.rawValues]) {
    for (const key of ['工资类别名称', '工资类别', 'saltype_name', 'saltype_codename']) {
      const value = text(values[key])
      if (value) return value
    }
  }
  return text(record.salaryCategory)
}

function text(value: unknown): string {
  return value === null || value === undefined ? '' : String(value).trim()
}
