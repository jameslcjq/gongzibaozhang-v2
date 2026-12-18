import {
  computeTemporaryPayrollLedgerRowTotals,
  emptyTemporaryPayrollFunding,
  summarizeTemporaryPayrollLedger,
  type TemporaryPayrollFunding,
  type TemporaryPayrollFundingKind,
  type TemporaryPayrollLedger,
  type TemporaryPayrollLedgerRow,
  type TemporaryPayrollLedgerRowInput
} from '@shared/temporaryPayrollLedger'
import type { CoverageFlagKey, TemporaryPayrollImportPreview, TemporaryPayrollStatus } from '@shared/temporaryPayroll'

export type TemporaryPayrollAmountGroup =
  | 'earnings'
  | 'personalInsurance'
  | 'otherDeductions'
  | 'employerInsurance'

export interface TemporaryPayrollAmountColumn {
  group: TemporaryPayrollAmountGroup
  key: string
  label: string
}

export const temporaryEarningColumns: readonly TemporaryPayrollAmountColumn[] = [
  { group: 'earnings', key: 'basicSalary', label: '基本工资' },
  { group: 'earnings', key: 'allowance', label: '津贴补贴' },
  { group: 'earnings', key: 'performance', label: '绩效工资' },
  { group: 'earnings', key: 'overtime', label: '加班延时补助' },
  { group: 'earnings', key: 'otherSalary', label: '其他工资' },
  { group: 'earnings', key: 'backPay', label: '补发工资' }
]

export const temporaryPersonalColumns: readonly TemporaryPayrollAmountColumn[] = [
  { group: 'personalInsurance', key: 'pension-enterprise', label: '养老个人' },
  { group: 'personalInsurance', key: 'medical-basic', label: '基本医疗个人' },
  { group: 'personalInsurance', key: 'medical-large', label: '大额医疗个人' },
  { group: 'personalInsurance', key: 'unemployment', label: '失业个人' },
  { group: 'personalInsurance', key: 'housing', label: '公积金个人' },
  { group: 'otherDeductions', key: 'personalTax', label: '个税' },
  { group: 'otherDeductions', key: 'attendanceDeduction', label: '考勤扣款' },
  { group: 'otherDeductions', key: 'backDeduction', label: '补扣工资' },
  { group: 'otherDeductions', key: 'otherDeduction', label: '其他扣款' }
]

export const temporaryEmployerColumns: readonly TemporaryPayrollAmountColumn[] = [
  { group: 'employerInsurance', key: 'pension-enterprise', label: '养老单位' },
  { group: 'employerInsurance', key: 'medical-basic', label: '基本医疗单位' },
  { group: 'employerInsurance', key: 'medical-large', label: '大额医疗单位' },
  { group: 'employerInsurance', key: 'unemployment', label: '失业单位' },
  { group: 'employerInsurance', key: 'injury', label: '工伤单位' },
  { group: 'employerInsurance', key: 'maternity', label: '生育单位' },
  { group: 'employerInsurance', key: 'housing', label: '公积金单位' }
]

export const temporaryAmountColumns = [
  ...temporaryEarningColumns,
  ...temporaryPersonalColumns,
  ...temporaryEmployerColumns
] as const

export const temporaryProfileColumns = [
  { key: 'name', label: '姓名' },
  { key: 'idCard', label: '证件号码' },
  { key: 'department', label: '部门或年级' },
  { key: 'jobTitle', label: '工作岗位' },
  { key: 'businessType', label: '业务类型' },
  { key: 'bankName', label: '开户银行' },
  { key: 'bankAccount', label: '银行账号' },
  { key: 'taxIncomeCategory', label: '个税所得项目' }
] as const

export const temporaryCoverageColumns: readonly { key: CoverageFlagKey; label: string }[] = [
  { key: 'pension', label: '养老' },
  { key: 'medical', label: '医疗' },
  { key: 'unemployment', label: '失业' },
  { key: 'injury', label: '工伤' },
  { key: 'maternity', label: '生育' },
  { key: 'housing', label: '公积金' }
]

export const temporaryFundingGroups: readonly { key: TemporaryPayrollFundingKind; label: string }[] = [
  { key: 'salary', label: '工资' },
  { key: 'insurance', label: '社保' },
  { key: 'housing', label: '公积金' }
]

export const temporaryFundingColumns = [
  { key: 'fundNature', label: '资金性质' },
  { key: 'budgetProject', label: '预算项目' },
  { key: 'paymentChannel', label: '付款渠道' }
] as const

export interface TemporaryPayrollDraft {
  rows: TemporaryPayrollLedgerRowInput[]
  funding: TemporaryPayrollFunding
  remark: string
}

export function cloneTemporaryPayrollRow(row: TemporaryPayrollLedgerRowInput): TemporaryPayrollLedgerRowInput {
  return {
    rowIndex: row.rowIndex,
    preTaxNetPay: row.preTaxNetPay ?? null,
    netHousingIncluded: row.netHousingIncluded ?? null,
    name: row.name,
    idCard: row.idCard,
    department: row.department,
    jobTitle: row.jobTitle,
    businessType: row.businessType,
    bankName: row.bankName,
    bankAccount: row.bankAccount,
    taxIncomeCategory: row.taxIncomeCategory,
    earnings: { ...row.earnings },
    personalInsurance: { ...row.personalInsurance },
    employerInsurance: { ...row.employerInsurance },
    otherDeductions: { ...row.otherDeductions },
    coverage: { ...row.coverage },
    bases: { ...row.bases },
    remark: row.remark
  }
}

export function createTemporaryPayrollDraft(ledger?: TemporaryPayrollLedger | null): TemporaryPayrollDraft {
  return {
    rows: (ledger?.rows ?? []).map(cloneTemporaryPayrollRow),
    funding: ledger
      ? {
          salary: { ...ledger.funding.salary },
          insurance: { ...ledger.funding.insurance },
          housing: { ...ledger.funding.housing }
        }
      : emptyTemporaryPayrollFunding(),
    remark: ledger?.remark ?? ''
  }
}

export function newTemporaryPayrollRow(rows: readonly TemporaryPayrollLedgerRowInput[]): TemporaryPayrollLedgerRowInput {
  const row: TemporaryPayrollLedgerRowInput = {
    rowIndex: rows.reduce((last, item) => Math.max(last, item.rowIndex), 0) + 1,
    name: '', idCard: '', department: '', jobTitle: '', businessType: '',
    bankName: '', bankAccount: '', taxIncomeCategory: '',
    earnings: {}, personalInsurance: {}, employerInsurance: {}, otherDeductions: {},
    coverage: {}, bases: {}, remark: ''
  }
  for (const column of temporaryAmountColumns) setTemporaryPayrollAmount(row, column, null)
  for (const column of temporaryCoverageColumns) {
    row.coverage[column.key] = null
    row.bases[column.key] = null
  }
  return row
}

export function temporaryPayrollAmount(
  row: TemporaryPayrollLedgerRowInput,
  column: TemporaryPayrollAmountColumn
): number | null {
  const values: Record<string, number | null | undefined> = row[column.group]
  return values[column.key] ?? null
}

export function setTemporaryPayrollAmount(
  row: TemporaryPayrollLedgerRowInput,
  column: TemporaryPayrollAmountColumn,
  value: number | null | undefined
): void {
  const values: Record<string, number | null | undefined> = row[column.group]
  values[column.key] = value ?? null
}

export function temporaryPayrollMoney(value: number | null | undefined): string {
  return value == null ? '未填' : value.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

export function temporaryPayrollTotalText(value: number, complete: boolean): string {
  return temporaryPayrollMoney(value) + (complete ? '' : '（已填小计）')
}

export function temporaryPayrollValueText(value: string | number | boolean | null | undefined): string {
  if (value == null || value === '') return '未填'
  if (typeof value === 'boolean') return value ? '参保' : '未参保'
  return typeof value === 'number' ? temporaryPayrollMoney(value) : value
}

export function temporaryPayrollStatusLabel(status: TemporaryPayrollStatus): string {
  return {
    draft: '待核对', reconciling: '核对中', passed: '核对通过',
    generated: '已生成', archived: '已归档'
  }[status]
}

export function filterTemporaryPayrollRows(
  rows: readonly TemporaryPayrollLedgerRowInput[],
  keyword: string
): TemporaryPayrollLedgerRowInput[] {
  const terms = keyword.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean)
  if (!terms.length) return [...rows]
  return rows.filter((row) => {
    const haystack = [...temporaryProfileColumns.map((column) => row[column.key]), row.remark]
      .join(' ').toLocaleLowerCase()
    return terms.every((term) => haystack.includes(term))
  })
}

const fieldLabels = new Map<string, string>([
  ...temporaryProfileColumns.map((column): [string, string] => [column.key, column.label]),
  ...temporaryAmountColumns.map((column): [string, string] => [column.group + '.' + column.key, column.label]),
  ...temporaryCoverageColumns.flatMap((column): [string, string][] => [
    ['coverage.' + column.key, column.label + '参保状态'],
    ['bases.' + column.key, column.label + '基数']
  ]),
  ['remark', '备注'],
  ['rowIndex', '行号']
])

export function temporaryPayrollFieldLabel(field: string): string {
  if (field === 'preTaxNetPay') return '扣五险后个税前金额'
  if (field === 'netHousingIncluded') return '本月金额已扣公积金'
  return fieldLabels.get(field) ?? field
}

type FieldValue = string | number | boolean | null

function comparableFields(row: TemporaryPayrollLedgerRowInput): Map<string, FieldValue> {
  return new Map<string, FieldValue>([
    ...temporaryProfileColumns.map((column): [string, FieldValue] => [column.key, row[column.key]]),
    ...temporaryAmountColumns.map((column): [string, FieldValue] => [
      column.group + '.' + column.key, temporaryPayrollAmount(row, column)
    ]),
    ...temporaryCoverageColumns.flatMap((column): [string, FieldValue][] => [
      ['coverage.' + column.key, row.coverage[column.key] ?? null],
      ['bases.' + column.key, row.bases[column.key] ?? null]
    ]),
    ['remark', row.remark]
  ])
}

export interface TemporaryPayrollPersonChange {
  rowIndex: number
  name: string
  idCard: string
  kind: 'added' | 'removed' | 'changed'
  changes: Array<{ field: string; before: FieldValue; after: FieldValue }>
}

export function temporaryPayrollPersonChanges(
  before: readonly TemporaryPayrollLedgerRowInput[],
  after: readonly TemporaryPayrollLedgerRowInput[]
): TemporaryPayrollPersonChange[] {
  const beforeByIndex = new Map(before.map((row) => [row.rowIndex, row]))
  const afterByIndex = new Map(after.map((row) => [row.rowIndex, row]))
  const changes: TemporaryPayrollPersonChange[] = []
  for (const row of before) {
    if (!afterByIndex.has(row.rowIndex)) {
      changes.push({
        rowIndex: row.rowIndex, name: row.name, idCard: row.idCard, kind: 'removed',
        changes: [...comparableFields(row)]
          .filter(([, value]) => value !== null && value !== '')
          .map(([field, value]) => ({ field, before: value, after: null }))
      })
    }
  }
  for (const row of after) {
    const original = beforeByIndex.get(row.rowIndex)
    if (!original) {
      changes.push({
        rowIndex: row.rowIndex, name: row.name, idCard: row.idCard, kind: 'added',
        changes: [...comparableFields(row)]
          .filter(([, value]) => value !== null && value !== '')
          .map(([field, value]) => ({ field, before: null, after: value }))
      })
      continue
    }
    const oldFields = comparableFields(original)
    const fields = [...comparableFields(row)].flatMap(([field, value]) => {
      const oldValue = oldFields.get(field) ?? null
      return Object.is(oldValue, value) ? [] : [{ field, before: oldValue, after: value }]
    })
    if (fields.length) {
      changes.push({ rowIndex: row.rowIndex, name: row.name, idCard: row.idCard, kind: 'changed', changes: fields })
    }
  }
  return changes
}

export function temporaryPayrollDraftSignature(draft: TemporaryPayrollDraft): string {
  return JSON.stringify({
    rows: draft.rows.map((row) => [row.rowIndex, ...comparableFields(row)]),
    funding: temporaryFundingGroups.map((group) => temporaryFundingColumns.map((column) => draft.funding[group.key][column.key])),
    remark: draft.remark
  })
}

export function temporaryPayrollRowSourceLabel(
  row: TemporaryPayrollLedgerRowInput,
  column: TemporaryPayrollAmountColumn,
  saved?: TemporaryPayrollLedgerRow
): string {
  if (!saved || temporaryPayrollAmount(row, column) !== temporaryPayrollAmount(saved, column)) {
    return temporaryPayrollAmount(row, column) == null ? '尚未填写' : '本次填写'
  }
  const source = saved.amountSources[column.group + '.' + column.key]
  if (source === 'legacy') return '旧表留存，来源待确认'
  if (source === 'manual') return '人工填写'
  if (source === 'imported') return '工资表导入'
  return '尚未填写'
}

/** 两个导入入口共用完整的人与金额变化说明；不把预览指纹等内部字段呈现给经办人。 */
export function buildTemporaryPayrollImportConfirmation(preview: TemporaryPayrollImportPreview): string {
  const lines = [
    preview.period + ' 临时工资：' + preview.peopleCount + ' 人，' + preview.rowCount + ' 行',
    '应发 ' + temporaryPayrollMoney(preview.grossPay) +
      '；个人代扣 ' + temporaryPayrollMoney(preview.deductionTotal) +
      '；实发 ' + temporaryPayrollMoney(preview.netPay),
    '单位承担 ' + temporaryPayrollMoney(preview.employerTotal) +
      '；个税 ' + temporaryPayrollMoney(preview.personalTax),
    ''
  ]
  if (preview.hasManualEdits) {
    lines.push('本月已有人工修改。本次增量更新，旧版本保留。请核对以下全部旧值与新值；只更新明确提供的不同值，空白及未出现人员保留。')
  } else if (preview.existingVersion > 0) {
    lines.push('本次导入将增量更新当前第 ' + preview.existingVersion + ' 版，旧版本保留，不会累加工资；未提供字段和未出现人员保留。')
  } else {
    lines.push('确认后保存为本月第一版工资。')
  }
  lines.push(
    '新增人员：' + (preview.addedPeople.length ? preview.addedPeople.join('、') : '无'),
    '被移除人员：' + (preview.removedPeople.length ? preview.removedPeople.join('、') : '无')
  )
  if (preview.personDifferences.length) lines.push('', '逐人变化：')
  for (const person of preview.personDifferences) {
    const kind = { added: '新增', removed: '移除', changed: '修改' }[person.kind]
    lines.push(kind + '：' + person.name + (person.idCard ? '（' + person.idCard + '）' : '（未填证件号码）'))
    for (const change of person.changes) {
      lines.push('  ' + temporaryPayrollFieldLabel(change.field) + '：' +
        temporaryPayrollValueText(change.before) + ' → ' + temporaryPayrollValueText(change.after))
    }
  }
  if (preview.warnings.length) lines.push('', '请核对：', ...preview.warnings)
  if (preview.blockers.length) lines.push('', '尚不能导入：', ...preview.blockers)
  return lines.join('\n')
}

export { computeTemporaryPayrollLedgerRowTotals, summarizeTemporaryPayrollLedger }
