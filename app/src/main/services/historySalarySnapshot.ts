import type {
  HistorySalaryFieldColumn,
  HistorySalaryFieldConfig,
  HistorySalaryPeriod,
  HistorySalaryRecord
} from '../../shared/historySalary'
import type { SalaryExportSaltype } from '../../shared/types'

export type HistorySalaryAgencySnapshot = {
  agencyCode: string
  agencyName: string
}

export type HistorySalarySnapshotRecord = Omit<
  HistorySalaryRecord,
  'id' | 'fieldColumns' | 'rawComplete'
>

function text(value: unknown): string {
  return String(value ?? '').trim()
}

function normalize(value: unknown): string {
  return text(value).replace(/\s+/g, '')
}

function normalizeIdCard(value: unknown): string {
  return normalize(value).toUpperCase()
}

function rawValue(row: Record<string, unknown>, candidates: string[]): unknown {
  for (const candidate of candidates) {
    if (row[candidate] !== undefined && row[candidate] !== null) return row[candidate]
  }
  const normalizedCandidates = new Set(candidates.map(normalize))
  for (const [key, value] of Object.entries(row)) {
    if (normalizedCandidates.has(normalize(key))) return value
  }
  return undefined
}

export function findHistorySalaryColumnCode(
  columns: HistorySalaryFieldColumn[],
  labels: string[]
): string {
  const normalized = labels.map(normalize)
  const exact = columns.find((column) => normalized.includes(normalize(column.name)))
  if (exact) return exact.code
  return columns.find((column) =>
    normalized.some((label) => normalize(column.name).includes(label) || label.includes(normalize(column.name)))
  )?.code ?? ''
}

export function buildHistorySalarySnapshotRecord(input: {
  period: HistorySalaryPeriod
  salaryType: SalaryExportSaltype
  agency: HistorySalaryAgencySnapshot
  columns: HistorySalaryFieldColumn[]
  row: Record<string, unknown>
}): HistorySalarySnapshotRecord {
  const { period, salaryType, agency, columns, row } = input
  const nameCode = findHistorySalaryColumnCode(columns, ['姓名', '人员姓名', '职工姓名', '名称'])
  const idCardCode = findHistorySalaryColumnCode(columns, ['身份证号', '身份证号码', '证件号码', '身份证件号码', '公民身份号码'])
  const categoryCode = findHistorySalaryColumnCode(columns, ['工资类别名称', '工资类别'])
  const values: Record<string, unknown> = {}
  for (const column of columns) values[column.name] = row[column.code] ?? ''

  return {
    year: period.year,
    month: period.month,
    salaryTypeId: salaryType.saltype_id,
    salaryCategory: text(
      (categoryCode ? row[categoryCode] : undefined) ??
      rawValue(row, ['工资类别名称', 'salary_category', 'saltype_name', 'SALTYPE_NAME'])
    ) || salaryType.saltype_name,
    batchId: text(rawValue(row, ['salbatch_id', 'salary_batch_id', '工资批次编码'])) || '1',
    batchName: text(rawValue(row, ['salbatch_name', 'salary_batch_name', '工资批次名称'])) || '[001]工资',
    unitCode: text(rawValue(row, ['agency_code', 'unit_code', '单位编码'])) || agency.agencyCode,
    unitName: text(rawValue(row, ['agency_name', 'unit_name', '单位名称'])) || agency.agencyName,
    name: text((nameCode ? row[nameCode] : undefined) ?? rawValue(row, ['name', 'NAME', '姓名', '人员姓名', '职工姓名'])),
    idCard: normalizeIdCard(
      (idCardCode ? row[idCardCode] : undefined) ??
      rawValue(row, ['ic_id', 'IC_ID', 'id_card', '证件号码', '身份证号', '身份证号码'])
    ),
    values,
    rawValues: { ...row }
  }
}

export function buildHistorySalaryFieldConfig(
  salaryType: SalaryExportSaltype,
  columns: HistorySalaryFieldColumn[]
): HistorySalaryFieldConfig {
  return {
    salaryTypeId: salaryType.saltype_id,
    salaryCategory: salaryType.saltype_name,
    columns
  }
}

export function mergeHistorySalaryFieldColumns(
  configs: HistorySalaryFieldConfig[]
): HistorySalaryFieldColumn[] {
  const output = new Map<string, HistorySalaryFieldColumn>()
  for (const config of configs) {
    for (const column of config.columns) {
      const key = `${column.code}\u0000${column.name}`
      if (!output.has(key)) output.set(key, column)
    }
  }
  return Array.from(output.values()).sort((left, right) => left.order - right.order || left.name.localeCompare(right.name, 'zh-CN'))
}

function normalizeSalaryCategory(value: unknown): string {
  return normalize(value)
    .replace(/^\[\d+\]/, '')
    .replace(/^\d{3}(?=\D)/, '')
}

export function selectHistorySalaryFieldConfigs(
  configs: HistorySalaryFieldConfig[],
  salaryCategory: string,
  salaryTypeIds: string[] = []
): HistorySalaryFieldConfig[] {
  const normalizedCategory = normalizeSalaryCategory(salaryCategory)
  if (!normalizedCategory) return configs
  const categoryMatches = configs.filter(
    (config) => normalizeSalaryCategory(config.salaryCategory) === normalizedCategory
  )
  if (categoryMatches.length) return categoryMatches
  const typeIds = new Set(salaryTypeIds.map(text).filter(Boolean))
  return configs.filter((config) => typeIds.has(config.salaryTypeId))
}

export function reportedHistorySalaryRowTotal(data: Record<string, unknown> | undefined): number | undefined {
  if (!data) return undefined
  for (const key of ['total', 'totalCount', 'total_count', 'records', 'recordCount', 'rowCount']) {
    const value = Number(data[key])
    if (Number.isInteger(value) && value >= 0) return value
  }
  return undefined
}
