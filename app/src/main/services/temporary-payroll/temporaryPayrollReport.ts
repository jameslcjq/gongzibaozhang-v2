import { toChineseRmb } from '../monthly-payroll/voucherSheet'
import { roundCent, type InsuranceItemKey } from '../../../shared/temporaryPayroll'
import {
  TEMPORARY_PAYROLL_COVERAGE_FIELDS,
  computeTemporaryPayrollLedgerRowTotals,
  summarizeTemporaryPayrollLedger,
  type TemporaryPayrollAmountSource,
  type TemporaryPayrollLedger,
  type TemporaryPayrollLedgerRow
} from '../../../shared/temporaryPayrollLedger'
import type { TemporaryPayrollReportRequest, TemporaryPayrollReportSnapshot } from '../../../shared/temporaryPayrollReport'
import type { SalaryPrintPaper, MonthlyPayrollReportSheet } from '../../../shared/types'
import { normalizeReportPrintProfile, reportFontCss, type ReportPrintProfile } from '../../../shared/reportPrintSettings'
import { REPORT_PRINT_PAGINATION_CSS, reportPrintPaginationAttributes, reportPrintPaginationStyle, type ReportPrintPaginationLayout } from '../../../shared/reportPrintPagination'

export type TemporaryPayrollReportCell = string | number

export function schoolHireReimbursementSheet(snapshot: TemporaryPayrollReportSnapshot, reportPeriod: string, unitCode: string): MonthlyPayrollReportSheet {
  const figures = schoolHireSalaryFigures(snapshot)
  const [year, month] = reportPeriod.split('-').map(Number)
  return {
    name: '报销凭证',
    columns: ['项目', '报账单位', '报销金额', '未报销金额', '实际付款金额', '支付令', '同城转账', '支付方式', '用途', '大写金额', '年', '月', '日', '未报销大写', '附件页数'],
    rows: [[ '校聘工资', snapshot.unitName, figures.grossTotal, figures.personalDeductionTotal, figures.totals.netPay,
      unitCode, '', '转账支票', `发放${snapshot.period.replace('-', '')}校聘工资${snapshot.rows.length}人\n应发${figures.grossTotal.toFixed(2)}；个人代扣${figures.personalDeductionTotal.toFixed(2)}；实发${figures.totals.netPay.toFixed(2)}`,
      toChineseRmb(figures.grossTotal), year, month, new Date(year, month, 0).getDate(), toChineseRmb(figures.personalDeductionTotal), 2 ]]
  }
}
export interface TemporaryPayrollReportSheet {
  name: string
  /** 标题、表头、正文；Excel 与 HTML 共用同一个网格。 */
  rows: TemporaryPayrollReportCell[][]
  moneyColumns: number[]
  groups: string[]
  notes: string[]
  sources?: Record<string, TemporaryPayrollAmountSource>
}

export interface TemporaryPayrollRenderedReport {
  html: string
  sheets: TemporaryPayrollReportSheet[]
  warnings: string[]
}

export const TEMPORARY_PAYROLL_PRINT_MARGIN_MM = 10

type AmountGroup = 'earnings' | 'personalInsurance' | 'employerInsurance' | 'otherDeductions'
type AmountField = { group: AmountGroup; key: string; label: string }
const fields = (group: AmountGroup, entries: ReadonlyArray<readonly [string, string]>): AmountField[] =>
  entries.map(([key, label]) => ({ group, key, label }))
const EARNINGS = fields('earnings', [
  ['basicSalary', '基本工资'], ['allowance', '津贴补贴'], ['performance', '绩效工资'],
  ['overtime', '加班延时补助'], ['otherSalary', '其他工资'], ['backPay', '补发工资']
])
const PERSONAL = fields('personalInsurance', [
  ['pension-enterprise', '养老个人'], ['medical-basic', '基本医疗个人'], ['medical-large', '大额医疗个人'],
  ['unemployment', '失业个人'], ['housing', '公积金个人']
])
const OTHER = fields('otherDeductions', [
  ['personalTax', '个税'], ['attendanceDeduction', '考勤扣款'], ['backDeduction', '补扣工资'], ['otherDeduction', '其他扣款']
])
const EMPLOYER = fields('employerInsurance', [
  ['pension-enterprise', '养老单位'], ['medical-basic', '基本医疗单位'], ['medical-large', '大额医疗单位'],
  ['unemployment', '失业单位'], ['injury', '工伤单位'], ['maternity', '生育单位'], ['housing', '公积金单位']
])
const ALL_AMOUNTS = [...EARNINGS, ...PERSONAL, ...OTHER, ...EMPLOYER]
const COVERAGE_LABELS = ['养老', '医疗', '失业', '工伤', '生育', '公积金']
const SOURCE_LABELS: Record<TemporaryPayrollAmountSource, string> = {
  imported: '导入值', manual: '人工填写', missing: '待补', legacy: '旧数据未确认'
}
const GROUP_LABELS: Record<string, string> = {
  identity: '人员', earnings: '工资收入', personalInsurance: '个人保险代扣', otherDeductions: '其他个人代扣',
  employer: '单位承担', totals: '工资合计', remark: '说明'
}
const money = (value: number): string => value.toFixed(2)
const keyOf = (field: AmountField): string => `${field.group}.${field.key}`
const amountOf = (row: TemporaryPayrollLedgerRow, field: AmountField): number | null =>
  (row[field.group] as Partial<Record<string, number | null>>)[field.key] ?? null
const sourceOf = (row: TemporaryPayrollLedgerRow, field: AmountField): TemporaryPayrollAmountSource =>
  row.amountSources[keyOf(field)]

/** 捕获原始已存金额；大额医疗核对中的推算观察值不进入明细或实发公式。 */
export function captureTemporaryPayrollReportSnapshot(
  ledger: TemporaryPayrollLedger,
  capturedAt: string
): TemporaryPayrollReportSnapshot {
  return structuredClone({
    schemaVersion: 1,
    period: ledger.period,
    version: ledger.importVersion,
    capturedAt,
    unitName: ledger.unitName,
    versionSource: ledger.versionSource,
    sourceFileName: ledger.sourceFileName.split(/[\\/]/).pop() ?? '',
    sourceContentHash: ledger.sourceContentHash,
    remark: ledger.remark,
    rows: ledger.rows,
    totals: ledger.totals,
    funding: ledger.funding,
    reconciliation: ledger.lastReconciliation
  })
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 同步来的快照可能损坏或来自将来的格式，不能默默改读当前台账来冒充历史。 */
export function parseTemporaryPayrollReportSnapshot(
  json: string,
  period: string,
  version: number
): TemporaryPayrollReportSnapshot {
  const invalid = (): never => { throw new Error('临时工资输出快照无效或版本不匹配，无法重出') }
  let value: unknown
  try { value = JSON.parse(json) } catch { return invalid() }
  if (!object(value) || value.schemaVersion !== 1 || value.period !== period || value.version !== version ||
    typeof value.unitName !== 'string' || typeof value.capturedAt !== 'string' ||
    !['manual', 'import'].includes(String(value.versionSource)) ||
    !Array.isArray(value.rows) || value.rows.length === 0 || !object(value.funding) || !object(value.totals)) return invalid()
  for (const kind of ['salary', 'insurance', 'housing']) {
    const funding = value.funding[kind]
    if (!object(funding) || ['fundNature', 'budgetProject', 'paymentChannel'].some((field) => typeof funding[field] !== 'string')) return invalid()
  }
  const totalFields = ['grossPay', 'personalInsuranceTotal', 'otherDeductionTotal', 'deductionTotal', 'netPay', 'employerTotal', 'personalTax']
  const validTotals = (totals: unknown): boolean => object(totals) &&
    totalFields.every((field) => typeof totals[field] === 'number' && Number.isFinite(totals[field])) &&
    object(totals.complete) && ['grossPay', 'deductionTotal', 'netPay', 'employerTotal', 'personalTax']
      .every((field) => typeof (totals.complete as Record<string, unknown>)[field] === 'boolean')
  if (!validTotals(value.totals)) return invalid()
  for (const row of value.rows) {
    if (!object(row) || !Number.isInteger(row.rowIndex) || !object(row.amountSources) || !object(row.coverage) ||
      !object(row.bases) || !validTotals(row.totals) ||
      ['name', 'idCard', 'department', 'jobTitle', 'businessType', 'bankName', 'bankAccount', 'taxIncomeCategory', 'remark']
        .some((field) => typeof row[field] !== 'string')) return invalid()
    if (row.preTaxNetPay != null && (typeof row.preTaxNetPay !== 'number' || !Number.isFinite(row.preTaxNetPay) || row.preTaxNetPay < 0 || row.preTaxNetPay > Number.MAX_SAFE_INTEGER / 100)) return invalid()
    if (row.netHousingIncluded != null && typeof row.netHousingIncluded !== 'boolean') return invalid()
    for (const field of ALL_AMOUNTS) {
      const values = row[field.group]
      const source = row.amountSources[keyOf(field)]
      if (!object(values) || !Object.hasOwn(SOURCE_LABELS, String(source))) return invalid()
      const amount = values[field.key]
      if (amount == null) {
        if (source !== 'missing' && source !== 'legacy') return invalid()
      } else if (typeof amount !== 'number' || !Number.isFinite(amount)) return invalid()
    }
  }
  return value as unknown as TemporaryPayrollReportSnapshot
}

function amountCell(row: TemporaryPayrollLedgerRow, field: AmountField): TemporaryPayrollReportCell {
  const value = amountOf(row, field)
  return value === null ? SOURCE_LABELS[sourceOf(row, field)] : value
}

function totalCell(value: number, complete: boolean): TemporaryPayrollReportCell {
  return complete ? value : `已填小计 ${money(value)}`
}

function sumFields(snapshot: TemporaryPayrollReportSnapshot, selected: readonly AmountField[]): TemporaryPayrollReportCell {
  let value = 0
  let complete = true
  for (const row of snapshot.rows) for (const field of selected) {
    const amount = amountOf(row, field)
    if (amount === null) complete = false
    else value += amount
    if (sourceOf(row, field) === 'legacy') complete = false
  }
  return totalCell(roundCent(value), complete)
}

function payrollSheet(snapshot: TemporaryPayrollReportSnapshot, includeEmployer: boolean): TemporaryPayrollReportSheet {
  type Column = { label: string; group: string; netBasis?: boolean; field?: AmountField; total?: 'grossPay' | 'deductionTotal' | 'netPay' | 'employerTotal' }
  const hasNetBasis = snapshot.rows.some(row=>row.preTaxNetPay != null)
  const columns: Column[] = [
    ...(hasNetBasis ? [{label:'扣五险后个税前金额',group:'earnings',netBasis:true}] : []),
    ...EARNINGS.map((field) => ({ label: field.label, group: field.group, field })),
    { label: '应发合计', group: 'totals', total: 'grossPay' },
    ...[...PERSONAL, ...OTHER].map((field) => ({ label: field.label, group: field.group, field })),
    { label: '代扣合计', group: 'totals', total: 'deductionTotal' },
    { label: '实发工资', group: 'totals', total: 'netPay' },
    ...(includeEmployer ? [
      ...EMPLOYER.map((field) => ({ label: field.label, group: 'employer', field })),
      { label: '单位承担合计', group: 'employer', total: 'employerTotal' as const }
    ] : [])
  ]
  const sources: Record<string, TemporaryPayrollAmountSource> = {}
  const rows: TemporaryPayrollReportCell[][] = [
    [`${snapshot.unitName} ${snapshot.period} 临时人员工资明细（第 ${snapshot.version} 版）`],
    ['序号', '姓名', ...columns.map((column) => column.label), '备注'],
    ...snapshot.rows.map((row, index) => [index + 1, row.name, ...columns.map((column, columnIndex) => {
      if (column.netBasis) return row.preTaxNetPay ?? '按明细计算'
      if (column.field) {
        sources[`${index + 2}:${columnIndex + 2}`] = sourceOf(row, column.field)
        return amountCell(row, column.field)
      }
      return totalCell(row.totals[column.total!], row.totals.complete[column.total!])
    }), row.remark]),
    ['合计', '', ...columns.map((column) => column.netBasis ? '按人员口径' : column.field ? sumFields(snapshot, [column.field]) :
      totalCell(snapshot.totals[column.total!], snapshot.totals.complete[column.total!])), '']
  ]
  return {
    name: '临时人员工资明细', rows, moneyColumns: columns.map((_, index) => index + 2),
    groups: ['identity', 'identity', ...columns.map((column) => column.group), 'remark'], sources,
    notes: [hasNetBasis ? '填写扣五险后个税前金额的人员：实发＝该金额－个税－明确额外扣款（公积金按是否已扣处理）；个人五险仅列示，不再扣除。应发不由净额反推。未填该金额的人员沿用明细算法。' : '应发合计为工资收入之和；代扣合计为个人保险及其他个人代扣之和；实发工资＝应发合计－代扣合计。',
      ...(includeEmployer ? ['单位承担独立列示，不从个人实发中扣减。'] : [])]
  }
}

function insuranceSheet(snapshot: TemporaryPayrollReportSnapshot, includeEmployer: boolean): TemporaryPayrollReportSheet {
  const items: ReadonlyArray<readonly [InsuranceItemKey, string]> = [
    ['pension-enterprise', '企业职工养老'], ['medical-basic', '基本医疗'], ['medical-large', '大额医疗'],
    ['unemployment', '失业保险'], ...(includeEmployer ? [['injury', '工伤保险'], ['maternity', '生育保险']] as const : []),
    ['housing', '住房公积金']
  ]
  return {
    name: '五险一金汇总',
    rows: [
      [`${snapshot.period} 五险一金已存明细汇总`],
      ['险种', '个人金额', ...(includeEmployer ? ['单位金额'] : [])],
      ...items.map(([key, label]) => [label,
        PERSONAL.some((field) => field.key === key) ? sumFields(snapshot, PERSONAL.filter((field) => field.key === key)) : '不适用',
        ...(includeEmployer ? [sumFields(snapshot, EMPLOYER.filter((field) => field.key === key))] : [])])
    ], moneyColumns: includeEmployer ? [1, 2] : [1], groups: includeEmployer ? ['', '', 'employer'] : [],
    notes: ['金额取本版本逐人已存明细；大额医疗按标准推算的核对观察值未加入本表，也未增加工资代扣。',
      '参保状态与基数另见人员及参保资料；基数仅留存，不参与本表金额计算。']
  }
}

function fundingSheet(snapshot: TemporaryPayrollReportSnapshot, includeEmployer: boolean): TemporaryPayrollReportSheet {
  const configured = (value: string): string => value.trim() ? value : '待配置'
  const rows: TemporaryPayrollReportCell[][] = [
    [`${snapshot.period} 资金归属与金额构成`],
    ['业务', '金额口径', '本版本金额', '资金性质', '预算项目', '付款渠道'],
    ...([
      ['salary', '工资', '应发合计', totalCell(snapshot.totals.grossPay, snapshot.totals.complete.grossPay)],
      ['salary', '工资', '实发工资', totalCell(snapshot.totals.netPay, snapshot.totals.complete.netPay)],
      ['insurance', '社保', '个人社保代扣', sumFields(snapshot, PERSONAL.filter((field) => field.key !== 'housing'))],
      ...(includeEmployer ? [['insurance', '社保', '单位社保承担', sumFields(snapshot, EMPLOYER.filter((field) => field.key !== 'housing'))]] : []),
      ['housing', '公积金', '个人公积金', sumFields(snapshot, PERSONAL.filter((field) => field.key === 'housing'))],
      ...(includeEmployer ? [['housing', '公积金', '单位公积金', sumFields(snapshot, EMPLOYER.filter((field) => field.key === 'housing'))]] : [])
    ] as Array<['salary' | 'insurance' | 'housing', string, string, TemporaryPayrollReportCell]>).map(([kind, business, scope, amount]) => {
      const funding = snapshot.funding[kind]
      return [business, scope, amount, configured(funding.fundNature), configured(funding.budgetProject), configured(funding.paymentChannel)]
    })
  ]
  return {
    name: '资金归属', rows, moneyColumns: [2], groups: [],
    notes: ['个人代扣已包含在应发中，以上口径分别列示，不将这些行相加作为成本或付款总额。',
      '资金配置按本版本原文列示；经济科目及正式支付格式需另有依据，本报告不能作为财政支付导入文件。']
  }
}

function profileSheet(snapshot: TemporaryPayrollReportSnapshot): TemporaryPayrollReportSheet {
  const flag = (value: boolean | null | undefined): string => value === true ? '是' : value === false ? '否' : '未确认'
  return {
    name: '人员及参保资料',
    rows: [
      [`${snapshot.period} 人员及参保资料`],
      ['序号', '姓名', '证件号码', '部门或年级', '工作岗位', '业务类型', '开户银行', '银行账号', '个税所得项目',
        ...COVERAGE_LABELS.map((label) => `${label}参保`), ...COVERAGE_LABELS.map((label) => `${label}基数`)],
      ...snapshot.rows.map((row, index) => [index + 1, row.name, row.idCard, row.department, row.jobTitle, row.businessType,
        row.bankName, row.bankAccount, row.taxIncomeCategory, ...TEMPORARY_PAYROLL_COVERAGE_FIELDS.map((key) => flag(row.coverage[key])),
        ...TEMPORARY_PAYROLL_COVERAGE_FIELDS.map((key) => row.bases[key] ?? '未填')])
    ], moneyColumns: TEMPORARY_PAYROLL_COVERAGE_FIELDS.map((_, index) => index + 15), groups: [],
    notes: ['证件号码与银行账号按文本保留。未确认参保状态不等于未参保；未填基数不等于零。']
  }
}

function sourceSheet(snapshot: TemporaryPayrollReportSnapshot, includeEmployer: boolean): TemporaryPayrollReportSheet {
  const selected = [...EARNINGS, ...PERSONAL, ...OTHER, ...(includeEmployer ? EMPLOYER : [])]
  const issues = snapshot.rows.flatMap((row, index) => selected.flatMap((field) => {
    const source = sourceOf(row, field)
    return source === 'missing' || source === 'legacy'
      ? [[index + 1, row.name, field.label, amountCell(row, field), SOURCE_LABELS[source]]]
      : []
  }))
  return {
    name: '来源说明', rows: [
      [`${snapshot.period} 金额来源待确认项`], ['序号', '姓名', '项目', '已存值', '来源'],
      ...(issues.length ? issues : [['', '', '本次可见金额无待补或旧来源项目', '', '']])
    ], moneyColumns: [3], groups: [],
    notes: ['“待补”是缺失金额；“旧数据未确认”表示历史值缺少可恢复的来源信息；明确填写的零显示 0.00。',
      '“已填小计”只合计已有金额，不能视为完整核定额。† 表示该金额来自尚未确认的旧数据。']
  }
}

function escapeHtml(value: unknown): string {
  return String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;')
}

function renderSheet(sheet: TemporaryPayrollReportSheet, layout?: ReportPrintPaginationLayout, fontFamily = '', meta = ''): string {
  const headers = sheet.rows[1]
  const groups: Array<{ group: string; span: number }> = []
  for (const group of sheet.groups) {
    if (groups.at(-1)?.group === group) groups[groups.length - 1].span += 1
    else groups.push({ group, span: 1 })
  }
  const groupHead = groups.some(({ group }) => GROUP_LABELS[group])
    ? `<tr class="groups">${groups.map(({ group, span }) => `<th colspan="${span}" data-group="${escapeHtml(group)}">${escapeHtml(GROUP_LABELS[group] ?? '')}</th>`).join('')}</tr>` : ''
  // 根据整张表的最长正文估算纸面字号；金额不截断，长说明允许换行。
  const textUnits = (text: string): number => Array.from(text).reduce((sum, char) => sum + (/[^\x00-\xff]/.test(char) ? 1 : 0.58), 0)
  const widthUnits = headers.reduce<number>((sum, _, column) => sum + Math.max(3,
    ...sheet.rows.slice(2).map((row) => {
      const value = row[column]
      if (sheet.moneyColumns.includes(column) && typeof value === 'number') return textUnits(money(value)) + 1
      return Math.min(13, textUnits(String(value ?? '')))
    })), 0)
  const availableWidthPx = layout ? layout.designWidthMm * 96 / 25.4 : 1046
  const font = Math.min(10, Math.max(5, (availableWidthPx - headers.length * 4) / Math.max(1, widthUnits)))
  const body = sheet.rows.slice(2).map((row, index) => `<tr>${headers.map((_, column) => {
    const value = row[column] ?? ''
    const monetary = sheet.moneyColumns.includes(column) && typeof value === 'number'
    const source = sheet.sources?.[`${index + 2}:${column}`]
    const content = monetary ? money(value) : String(value)
    return `<td${monetary ? ' class="amount"' : ''}${source ? ` data-source="${source}" title="${SOURCE_LABELS[source]}"` : ''}${sheet.groups[column] === 'employer' ? ' data-group="employer"' : ''}>${escapeHtml(content)}${source === 'legacy' && monetary ? ' †' : ''}</td>`
  }).join('')}</tr>`).join('')
  const columnHead = `<tr>${headers.map((label, index) =>
    `<th${sheet.groups[index] === 'employer' ? ' data-group="employer"' : ''}>${escapeHtml(label)}</th>`).join('')}</tr>`
  if (layout) {
    const title = `<tr class="report-title"><th colspan="${headers.length}"><h2>${escapeHtml(sheet.rows[0][0])}</h2>${meta ? `<div class="report-meta">${meta}</div>` : ''}</th></tr>`
    const notes = `<tr class="report-notes"><td colspan="${headers.length}">${sheet.notes.map((note) => `<p class="note">${escapeHtml(note)}</p>`).join('')}</td></tr>`
    const style = reportPrintPaginationStyle(layout) + (fontFamily ? `;font-family:${reportFontCss(fontFamily)}` : '')
    return `<section class="report-sheet sheet" data-sheet-name="${escapeHtml(sheet.name)}" ${reportPrintPaginationAttributes(layout)} style="${escapeHtml(style)}"><div class="print-profile-content"><table class="grid" style="font-size:${font.toFixed(2)}px"><thead>${title}${groupHead}${columnHead}</thead><tbody>${body}${notes}</tbody></table></div></section>`
  }
  return `<section class="report-sheet"><h2>${escapeHtml(sheet.rows[0][0])}</h2><table style="font-size:${font.toFixed(2)}px"><thead>${groupHead}${columnHead}</thead><tbody>${body}</tbody></table>${sheet.notes.map((note) => `<p class="note">${escapeHtml(note)}</p>`).join('')}</section>`

}

/** 独立工资报账只列工资及个人代扣，不生成保险缴款或单位费用凭证。 */
export function schoolHireSalaryFigures(source: TemporaryPayrollReportSnapshot) {
  const rows = source.rows.map(original => {
    const row = structuredClone(original)
    for (const field of ALL_AMOUNTS) {
      const amounts = row[field.group] as Record<string, number | null>
      amounts[field.key] ??= 0
    }
    row.totals = computeTemporaryPayrollLedgerRowTotals(row)
    if (!row.totals.complete.netPay) throw new Error('校聘工资计算口径未明确，不能生成报销凭证')
    const personalDeduction = roundCent(row.totals.personalInsuranceTotal + row.totals.otherDeductionTotal)
    // 台账中的扣险后基数和本次扣款保持原样；仅报表还原完整应发与个人代扣。
    const grossPay = row.preTaxNetPay == null ? row.totals.grossPay : roundCent(row.totals.netPay + personalDeduction)
    if (!Number.isFinite(grossPay) || !Number.isFinite(personalDeduction) ||
      Math.abs(roundCent(grossPay - personalDeduction) - row.totals.netPay) >= 0.005) {
      throw new Error('校聘工资应发、个人代扣与实发不一致，不能生成报表')
    }
    return { ...row, reportGrossPay: grossPay, reportPersonalDeduction: personalDeduction }
  })
  const totals = summarizeTemporaryPayrollLedger(rows)
  const grossTotal = roundCent(rows.reduce((sum, row) => sum + row.reportGrossPay, 0))
  const personalDeductionTotal = roundCent(rows.reduce((sum, row) => sum + row.reportPersonalDeduction, 0))
  return { rows, totals, grossTotal, personalDeductionTotal }
}

function schoolHireSalarySheets(source: TemporaryPayrollReportSnapshot): TemporaryPayrollReportSheet[] {
  const { rows, totals, grossTotal, personalDeductionTotal } = schoolHireSalaryFigures(source)
  const hasAmount = (field: AmountField) => rows.some(row => (amountOf(row, field) ?? 0) !== 0)
  // 精简零值扩展字段，但保留旧记录实际发生的金额，确保明细可核对合计。
  const fields = [...EARNINGS.filter(field => ['basicSalary', 'otherSalary'].includes(field.key) || hasAmount(field)),
    ...PERSONAL.filter(field => field.key !== 'medical-large' || hasAmount(field)),
    ...OTHER.filter(field => field.key === 'personalTax' || hasAmount(field))]
  const headers = ['序号', '姓名', '业务年度', '月份', '银行账号', '岗位', ...fields.map(field => field.label), '应发工资', '个人代扣', '实发工资']
  const salary: TemporaryPayrollReportSheet = {
    name: '校聘工资表',
    rows: [[`${source.unitName} ${source.period.replace('-', '')} 校聘工资表`], headers,
      ...rows.map((row, index) => [index + 1, row.name, Number(source.period.slice(0, 4)), source.period.replace('-', ''), row.bankAccount, row.jobTitle,
        ...fields.map(field => amountOf(row, field) ?? 0), row.reportGrossPay, row.reportPersonalDeduction, row.totals.netPay]),
      ['合计', '', '', '', '', '', ...fields.map(field => roundCent(rows.reduce((sum, row) => sum + (amountOf(row, field) ?? 0), 0))), grossTotal, personalDeductionTotal, totals.netPay]],
    moneyColumns: headers.map((_, index) => index).filter(index => index >= 6), groups: [],
    notes: ['应发工资－个人代扣＝实发工资。已扣个人五险和公积金的工资先加回已扣金额还原应发，再统一列示个人代扣，不重复减少实发。']
  }
  const voucher: TemporaryPayrollReportSheet = {
    name: '校聘工资报销凭证',
    rows: [[`${source.unitName} 校聘工资报销凭证`], ['摘要', '人数', '金额（元）'],
      [`发放 ${source.period.replace('-', '')} 校聘工资`, rows.length, ''],
      ['应发工资合计', '', grossTotal],
      ['个人五险代扣', '', roundCent(totals.personalInsuranceTotal - (totals.personalByItem.housing ?? 0))],
      ['个人公积金代扣', '', totals.personalByItem.housing ?? 0],
      ['个人所得税代扣', '', totals.personalTax],
      ['其他个人扣款', '', roundCent(totals.otherDeductionTotal - totals.personalTax)],
      ['个人代扣合计', '', personalDeductionTotal],
      ['实发工资合计', '', totals.netPay],
      ['实际支付金额大写', '', toChineseRmb(totals.netPay)],
      ['经办人：', '审核人：', '审批人：']],
    moneyColumns: [2], groups: [],
    notes: ['应发工资－个人代扣＝实发工资；各项个人代扣为代扣合计的明细，不重复相加。',
      '个人五险、公积金加回应发后统一列示代扣，不重复减少实发。保险缴纳按实际缴款业务另行办理。']
  }
  return [salary, voucher]
}

export function buildTemporaryPayrollReport(
  snapshot: TemporaryPayrollReportSnapshot,
  options: { includeEmployer: boolean; historical: boolean; paper?: SalaryPrintPaper; layout?: ReportPrintProfile; document?: TemporaryPayrollReportRequest['document']; reportPeriod?: string }
): TemporaryPayrollRenderedReport {
  const salaryDocument = options.document !== undefined && options.document !== 'ledger'
  const blocked = snapshot.rows.filter(row => row.preTaxNetPay != null && !computeTemporaryPayrollLedgerRowTotals(row).complete.netPay)
  if (!salaryDocument && blocked.length) throw new Error('临时工资到账金额待核查，不能输出：' + blocked.map(row => row.name).join('、') + '；请补齐个税、额外扣款及公积金扣除口径')
  if (snapshot.rows.some(row => row.preTaxNetPay != null)) {
    const totalKeys = ['grossPay','personalInsuranceTotal','otherDeductionTotal','deductionTotal','netPay','employerTotal','personalTax'] as const
    const completeKeys = ['grossPay','deductionTotal','netPay','employerTotal','personalTax'] as const
    const agrees = (stored: TemporaryPayrollLedgerRow['totals'], actual: TemporaryPayrollLedgerRow['totals']) =>
      totalKeys.every(key => Number.isFinite(stored[key]) && Math.abs(stored[key] - actual[key]) < 0.005) &&
      completeKeys.every(key => stored.complete[key] === actual.complete[key])
    if (snapshot.rows.some(row => row.preTaxNetPay != null && !agrees(row.totals, computeTemporaryPayrollLedgerRowTotals(row)))) {
      throw new Error('临时工资输出快照合计与明细不一致，不能重出')
    }
    if (!agrees(snapshot.totals, summarizeTemporaryPayrollLedger(snapshot.rows))) {
      throw new Error('临时工资输出快照汇总与明细不一致，不能重出')
    }
  }
  const selected = [...EARNINGS, ...PERSONAL, ...OTHER, ...(options.includeEmployer ? EMPLOYER : [])]
  const warnings: string[] = []
  if (!salaryDocument && snapshot.rows.some((row) => selected.some((field) => sourceOf(row, field) === 'missing'))) {
    warnings.push('存在待补金额，相关合计仅为已填小计。')
  }
  if (snapshot.rows.some((row) => selected.some((field) => sourceOf(row, field) === 'legacy'))) {
    warnings.push('存在旧数据来源未确认的金额，请结合原始依据核实。')
  }
  if (!salaryDocument && Object.values(snapshot.funding).some((item) => !item.fundNature.trim() || !item.budgetProject.trim() || !item.paymentChannel.trim())) {
    warnings.push('部分资金性质、预算项目或付款渠道待配置。')
  }
  const sheets = salaryDocument
    ? schoolHireSalarySheets(snapshot).filter((_, index) => options.document === 'salary-package' || (options.document === 'salary-sheet' ? index === 0 : index === 1))
    : [payrollSheet(snapshot, options.includeEmployer), insuranceSheet(snapshot, options.includeEmployer),
      fundingSheet(snapshot, options.includeEmployer), profileSheet(snapshot), sourceSheet(snapshot, options.includeEmployer)]
  if (salaryDocument && options.reportPeriod) {
    for (const sheet of sheets) {
      sheet.rows[0][0] = String(sheet.rows[0][0]) + ' · 报账月份' + options.reportPeriod.replace('-', '')
      sheet.notes.push('工资所属月份' + snapshot.period.replace('-', '') + '；保险核对月份' + options.reportPeriod.replace('-', '') + '。本期保险单独核对，不补扣保险差额。')
    }
  }
  const paper = options.paper === 'small' ? 'small' : 'a4'
  const profile = options.layout ? normalizeReportPrintProfile(options.layout) : undefined
  const pagination: ReportPrintPaginationLayout | undefined = profile ? {
    pageWidthMm: paper === 'small' ? 210 : 297,
    pageHeightMm: paper === 'small' ? 297 : 210,
    contentHeightMm: paper === 'small' ? 130 : 210,
    designWidthMm: (paper === 'small' ? 210 : 297) - TEMPORARY_PAYROLL_PRINT_MARGIN_MM * 2,
    topMarginMm: TEMPORARY_PAYROLL_PRINT_MARGIN_MM,
    bottomMarginMm: TEMPORARY_PAYROLL_PRINT_MARGIN_MM,
    scalePercent: profile.scalePercent, offsetXmm: profile.offsetXmm, offsetYmm: profile.offsetYmm
  } : undefined
  const meta = `${escapeHtml(snapshot.unitName)} · ${escapeHtml(snapshot.period)} · 第 ${snapshot.version} 版 · ${options.historical ? '历史版本' : '当前版本'} · 全月 ${snapshot.rows.length} 行<br>${warnings.map(escapeHtml).join('；')}${snapshot.remark ? `<br>${escapeHtml(snapshot.remark)}` : ''}`
  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src 'none'; font-src 'none'; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'">
<title>${escapeHtml(snapshot.unitName)} ${escapeHtml(snapshot.period)} 临时人员工资明细</title><style>
@page { size: A4 ${paper === 'small' ? 'portrait' : 'landscape'}; margin: ${pagination ? '0' : `${TEMPORARY_PAYROLL_PRINT_MARGIN_MM}mm`}; }
* { box-sizing: border-box; }
body { margin: 0; color: #111; background: #fff; font-family: 'Noto Sans CJK SC','Microsoft YaHei','SimSun',sans-serif; }
.report-meta { font-size: 11px; line-height: 1.7; margin: 0 0 8px; }
.report-sheet { break-after: page; page-break-after: always; }
.report-sheet:last-child { break-after: auto; page-break-after: auto; }
h2 { font-size: 15px; text-align: center; margin: 8px 0; }
table { border-collapse: collapse; width: 100%; table-layout: auto; }
thead { display: table-header-group; }
tr { break-inside: avoid; page-break-inside: avoid; }
th,td { border: 1px solid #999; padding: 2px; text-align: center; overflow-wrap: anywhere; }
th { font-weight: 600; background: #f1f4f6; }
.groups th { background: #e6ebef; }
td.amount { text-align: right; white-space: nowrap; font-family: Arial,sans-serif; }
${options.includeEmployer ? '[data-group="employer"] { background: #f3f6f7; }' : ''}
.note { margin: 6px 0; font-size: 10px; line-height: 1.5; }
@media screen { body { min-width: 1120px; padding: 20px; } .report-sheet { margin: 16px auto 28px; max-width: 1320px; } }
@media print { .report-meta { font-size: 9px; } }
${pagination ? `${REPORT_PRINT_PAGINATION_CSS}
.report-title th, .report-notes td { border: none; background: #fff; }
.report-title h2 { font-size: 12pt; line-height: 1.3; margin: 0 0 6pt; }
.report-title .report-meta { font-size: 9pt; font-weight: 400; text-align: left; margin-bottom: 6pt; }
.report-notes td { text-align: left; }
.sheet[data-print-layout] { max-width: none; }
.sheet[data-print-layout] td.amount { font-family: inherit; font-variant-numeric: tabular-nums; }
@media screen { body { min-width: 0; } .report-sheet { margin: 0; } }
` : ''}
</style></head><body>${pagination ? '' : `<div class="report-meta">${meta}</div>`}${sheets.map((sheet, index) => renderSheet(sheet, pagination, profile?.fontFamily, index === 0 && pagination ? meta : '')).join('')}</body></html>`
  return { html, sheets, warnings }
}
