import { schoolHireCloseReceipts, type HistorySalaryFieldConfig } from '../../../shared/historySalary'
import type { TemporaryPayrollDeleteRequest } from '../../../shared/temporaryPayrollReport'
import { all, get, getDatabase, run, runWithLastId } from '../../db/connection'
import { ensureTemporaryPayrollSchema } from '../../db/temporaryPayrollSchema'
import { historyUnitKey } from '../historySalary'
import { readUnitSettings } from '../unitSettings'
import { withBusinessOperation, withExclusiveBusinessOperation } from '../businessOperationGate'
import { resolveCurrentSalaryPeriod } from '../localSalaryCycle'
import { loadIntegratedRows } from '../monthly-payroll/integratedPayroll'
import { normalizeIdCard } from '../monthly-payroll/monthlyPayrollUtils'
import type { TemporaryPayrollReconcileReport } from '../../../shared/insuranceDeclaration'
import {
  findDuplicatePeople,
  findOverlapWithActive,
  roundCent,
  validateTemporaryPayrollRow,
  type TemporaryPayrollStatus
} from '../../../shared/temporaryPayroll'
import {
  computeTemporaryPayrollLedgerRowTotals,
  emptyTemporaryPayrollFunding,
  summarizeTemporaryPayrollLedger,
  temporaryPayrollLedgerCalculationRow,
  TEMPORARY_PAYROLL_COVERAGE_FIELDS,
  type GetTemporaryPayrollLedgerInput,
  type SaveTemporaryPayrollLedgerInput,
  type TemporaryPayrollAmountSource,
  type TemporaryPayrollAmountSources,
  type TemporaryPayrollFunding,
  type TemporaryPayrollLedger,
  type TemporaryPayrollLedgerPeriod,
  type TemporaryPayrollLedgerRow,
  type TemporaryPayrollLedgerRowInput,
  type TemporaryPayrollVersionSource
} from '../../../shared/temporaryPayrollLedger'

type Stored = Record<string, unknown>
export type TemporaryPayrollUnitContext = {
  unitKey: string
  unitCode: string
  unitName: string
  enabled: boolean
  schoolHireSalaryPeriodMode: 'current-month' | 'previous-month'
}
export type TemporaryPayrollStoredPeriod = Stored & { id: number; import_version: number; status: TemporaryPayrollStatus }

const EARNING_COLUMNS = {
  basicSalary: 'basic_salary', allowance: 'allowance', performance: 'performance', overtime: 'overtime',
  otherSalary: 'other_salary', backPay: 'back_pay'
} as const
const PERSONAL_COLUMNS = {
  'pension-enterprise': 'pension_personal', 'medical-basic': 'medical_basic_personal',
  'medical-large': 'medical_large_personal', unemployment: 'unemployment_personal', housing: 'housing_personal'
} as const
const EMPLOYER_COLUMNS = {
  'pension-enterprise': 'pension_employer', 'medical-basic': 'medical_basic_employer',
  'medical-large': 'medical_large_employer', unemployment: 'unemployment_employer',
  injury: 'injury_employer', maternity: 'maternity_employer', housing: 'housing_employer'
} as const
const DEDUCTION_COLUMNS = {
  personalTax: 'personal_tax', attendanceDeduction: 'attendance_deduction',
  backDeduction: 'back_deduction', otherDeduction: 'other_deduction'
} as const
const PROFILE_COLUMNS = {
  department: 'department', jobTitle: 'job_title', businessType: 'business_type',
  bankName: 'bank_name', bankAccount: 'bank_account', taxIncomeCategory: 'tax_income_category'
} as const
const AMOUNT_GROUPS = {
  earnings: EARNING_COLUMNS, personalInsurance: PERSONAL_COLUMNS, employerInsurance: EMPLOYER_COLUMNS,
  otherDeductions: DEDUCTION_COLUMNS,
  bases: Object.fromEntries(TEMPORARY_PAYROLL_COVERAGE_FIELDS.map((key) => [key, `base_${key}`]))
} as const
const text = (value: unknown): string => String(value ?? '').trim()
const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
function json(value: unknown, label: string): Record<string, unknown> {
  if (value === undefined || value === null || value === '') return {}
  let parsed: unknown
  try { parsed = JSON.parse(String(value)) } catch { throw new Error(`${label}数据已损坏，无法读取；请核实数据后重试`) }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(`${label}数据格式无效，应为对象；请核实数据后重试`)
  return parsed as Record<string, unknown>
}

export function splitTemporaryPayrollPeriod(period: string): { year: number; month: number } {
  const match = /^(\d{4})-(\d{2})$/.exec(String(period ?? ''))
  if (!match || Number(match[1]) < 1 || Number(match[2]) < 1 || Number(match[2]) > 12) {
    throw new Error(`月份格式应为有效的 YYYY-MM：${period}`)
  }
  return { year: Number(match[1]), month: Number(match[2]) }
}

export function shiftYearMonth(period: string, deltaMonths: number): string {
  const { year, month } = splitTemporaryPayrollPeriod(period)
  const total = year * 12 + (month - 1) + deltaMonths
  const nextYear = Math.floor(total / 12)
  const nextMonth = ((total % 12) + 12) % 12 + 1
  return `${nextYear}-${String(nextMonth).padStart(2, '0')}`
}

export function resolveSchoolHireSalaryPeriod(
  reportPeriod: string,
  mode: 'current-month' | 'previous-month'
): string {
  return mode === 'current-month' ? reportPeriod : shiftYearMonth(reportPeriod, -1)
}

/** 校聘月结留痕推进工作月份，不依赖复制下月台账；首次打开按正式工资当前期与发放模式推算，不取电脑月份。 */
export async function currentTemporaryPayrollPeriod(): Promise<string> {
  const unit = await readTemporaryPayrollUnitContext()
  const database = await getDatabase()
  const hasHistory = await get(database, "SELECT 1 FROM sqlite_master WHERE type='table' AND name='history_salary_periods'")
  if (hasHistory) {
    const histories = await all<{ field_configs_json: string }>(database,
      'SELECT field_configs_json FROM history_salary_periods WHERE unit_key=?', [unit.unitKey])
    const next = histories.flatMap(history => schoolHireCloseReceipts(JSON.parse(history.field_configs_json) as HistorySalaryFieldConfig[]))
      .map(receipt => receipt.nextPeriod).sort().at(-1)
    if (next) {
      const newerUnarchived = await get<{ year: number; month: number }>(
        database,
        "SELECT year,month FROM temporary_payroll_periods WHERE unit_key=? AND is_current=1 AND status != 'archived' ORDER BY year DESC,month DESC LIMIT 1",
        [unit.unitKey]
      )
      const latestPeriod = newerUnarchived ? `${newerUnarchived.year}-${String(newerUnarchived.month).padStart(2, '0')}` : undefined
      return latestPeriod && latestPeriod > next ? latestPeriod : next
    }
  }
  const latest = await get<{ year: number; month: number }>(await getDatabase(),
    "SELECT year,month FROM temporary_payroll_periods WHERE unit_key=? AND is_current=1 ORDER BY CASE WHEN status='archived' THEN 1 ELSE 0 END,year DESC,month DESC LIMIT 1", [unit.unitKey])
  if (latest) return `${latest.year}-${String(latest.month).padStart(2, '0')}`
  let basePeriod: string
  try {
    const formal = await resolveCurrentSalaryPeriod()
    basePeriod = `${formal.year}-${String(formal.month).padStart(2, '0')}`
  } catch (error) {
    // 首次空库（三张工资表尚未导入任何数据）允许按自然月推算建议月份；其他数据库错误照常抛出。
    if (error instanceof Error && /没有数据|无法判断当前月份|no such table/i.test(error.message)) {
      const now = new Date()
      basePeriod = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
    } else {
      throw error
    }
  }
  return resolveSchoolHireSalaryPeriod(basePeriod, unit.schoolHireSalaryPeriodMode)
}

/** 校聘月份独立；已有归档保留只读，正式工资封存不再限制校聘补录。 */
export async function assertTemporaryPayrollPeriodWritable(period: string): Promise<void> {
  splitTemporaryPayrollPeriod(period)
  const unit = await readTemporaryPayrollUnitContext()
  const record = await readTemporaryPayrollStoredPeriod(unit.unitKey, period)
  if (record?.status === 'archived') throw new Error('本月校聘工资已归档，不能修改')
}

export async function readTemporaryPayrollUnitContext(): Promise<TemporaryPayrollUnitContext> {
  const unit = await readUnitSettings()
  return {
    unitKey: historyUnitKey(unit.unitImportCode, unit.unitFullName),
    unitCode: unit.unitImportCode,
    unitName: unit.unitFullName,
    enabled: unit.hasTemporaryStaff === true,
    schoolHireSalaryPeriodMode: unit.schoolHireSalaryPeriodMode === 'current-month' ? 'current-month' : 'previous-month'
  }
}

export async function readTemporaryPayrollStoredPeriod(
  unitKey: string, period: string, version?: number
): Promise<TemporaryPayrollStoredPeriod | undefined> {
  const { year, month } = splitTemporaryPayrollPeriod(period)
  if (version !== undefined && (!Number.isInteger(version) || version < 1)) throw new Error('临时工资版本号无效')
  return get<TemporaryPayrollStoredPeriod>(await getDatabase(),
    `SELECT * FROM temporary_payroll_periods WHERE unit_key=? AND year=? AND month=? AND ${version === undefined ? 'is_current=1' : 'import_version=?'}`,
    version === undefined ? [unitKey, year, month] : [unitKey, year, month, version])
}

/** 输出服务在持有业务锁的事务内调用；明确指定版本，不默默退回另一个月或最新版本。 */
export async function resolveTemporaryPayrollLedgerPeriod(period: string, version: number): Promise<{
  id: number; unitKey: string; importVersion: number; isCurrent: boolean; status: TemporaryPayrollStatus
}> {
  const unit = await readTemporaryPayrollUnitContext()
  const record = await readTemporaryPayrollStoredPeriod(unit.unitKey, period, version)
  if (!record) throw new Error(`${period} 的临时工资第 ${version} 版不存在`)
  return { id: record.id, unitKey: unit.unitKey, importVersion: record.import_version, isCurrent: Number(record.is_current) === 1, status: record.status }
}

export function normalizeTemporaryPayrollFunding(value: unknown): TemporaryPayrollFunding {
  const result = emptyTemporaryPayrollFunding()
  if (value != null && (typeof value !== 'object' || Array.isArray(value))) throw new Error('临时工资资金归属格式无效')
  const supplied = object(value)
  for (const kind of ['salary', 'insurance', 'housing'] as const) {
    if (supplied[kind] !== undefined && (!supplied[kind] || typeof supplied[kind] !== 'object' || Array.isArray(supplied[kind]))) {
      throw new Error(`临时工资 ${kind} 资金归属格式无效`)
    }
    const fields = object(supplied[kind])
    for (const key of ['fundNature', 'budgetProject', 'paymentChannel'] as const) {
      if (fields[key] !== undefined && typeof fields[key] !== 'string') throw new Error(`临时工资 ${kind}.${key} 资金字段格式无效`)
      result[kind][key] = text(fields[key])
    }
  }
  return result
}

/** 金额键与类型必须在后台验证；不接受客户端合计、来源标签或多余险种。 */
export function normalizeTemporaryPayrollLedgerRows(values: unknown): TemporaryPayrollLedgerRowInput[] {
  if (!Array.isArray(values)) throw new Error('临时工资明细格式无效')
  const indexes = new Set<number>()
  const rows = values.map((value, at) => {
    const raw = object(value)
    const rowIndex = Number(raw.rowIndex)
    if (!Number.isSafeInteger(rowIndex) || rowIndex < 1 || indexes.has(rowIndex)) throw new Error(`第 ${at + 1} 行的行标识无效或重复`)
    indexes.add(rowIndex)
    const row = {
      rowIndex, name: text(raw.name), idCard: normalizeIdCard(raw.idCard), remark: text(raw.remark),
      ...Object.fromEntries(Object.keys(PROFILE_COLUMNS).map((key) => [key, text(raw[key])])),
      earnings: {}, personalInsurance: {}, employerInsurance: {}, otherDeductions: {}, bases: {}, coverage: {}
    } as unknown as TemporaryPayrollLedgerRowInput
    for (const [group, columns] of Object.entries(AMOUNT_GROUPS)) {
      if (raw[group] != null && (typeof raw[group] !== 'object' || Array.isArray(raw[group]))) throw new Error(`第 ${rowIndex} 行 ${group} 金额分组格式无效`)
      const amounts = object(raw[group])
      for (const key of Object.keys(amounts)) {
        if (!Object.hasOwn(columns, key)) throw new Error(`第 ${rowIndex} 行包含不适用的金额字段：${group}.${key}`)
      }
      const target = row[group as keyof typeof AMOUNT_GROUPS] as Record<string, number | null>
      for (const key of Object.keys(columns)) {
        const value = amounts[key]
        if (value === null || value === undefined) { target[key] = group === 'bases' ? null : 0; continue }
        if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || Math.abs(value) > Number.MAX_SAFE_INTEGER / 100) {
          throw new Error(`第 ${rowIndex} 行 ${group}.${key} 金额必须是有限的非负数字，空白请留空`)
        }
        target[key] = roundCent(value)
      }
    }
    if (raw.preTaxNetPay != null && (typeof raw.preTaxNetPay !== 'number' || !Number.isFinite(raw.preTaxNetPay) || raw.preTaxNetPay < 0 || raw.preTaxNetPay > Number.MAX_SAFE_INTEGER / 100)) throw new Error('扣险后税前金额必须是非负数字')
    if (raw.netHousingIncluded != null && typeof raw.netHousingIncluded !== 'boolean') throw new Error('公积金扣除口径无效')
    row.preTaxNetPay = raw.preTaxNetPay == null ? null : roundCent(raw.preTaxNetPay as number)
    row.netHousingIncluded = raw.netHousingIncluded == null ? null : raw.netHousingIncluded as boolean
    const coverage = object(raw.coverage)
    for (const key of Object.keys(coverage)) {
      if (!TEMPORARY_PAYROLL_COVERAGE_FIELDS.includes(key as never)) throw new Error(`第 ${rowIndex} 行的参保项目无效：${key}`)
    }
    for (const key of TEMPORARY_PAYROLL_COVERAGE_FIELDS) {
      const value = coverage[key]
      if (value != null && typeof value !== 'boolean') throw new Error(`第 ${rowIndex} 行的参保状态无效：${key}`)
      row.coverage[key] = value == null ? null : value as boolean
    }
    const issues = validateTemporaryPayrollRow(temporaryPayrollLedgerCalculationRow(row))
    if (issues.length) throw new Error(`第 ${rowIndex} 行不能保存：${issues.map((issue) => issue.message).join('；')}`)
    return row
  })
  const duplicates = findDuplicatePeople(rows.map(temporaryPayrollLedgerCalculationRow))
  if (duplicates.some((item) => !item.byName)) throw new Error(`同月证件号码重复：${duplicates.filter((item) => !item.byName).map((item) => item.label).join('、')}`)
  return rows
}

export async function readTemporaryPayrollActivePeople(period: string): Promise<{ idCards: Set<string>; names: Set<string> }> {
  let current: Awaited<ReturnType<typeof resolveCurrentSalaryPeriod>> | undefined
  try {
    current = await resolveCurrentSalaryPeriod()
  } catch (error) {
    // 独立台账允许三张表尚无数据；只有这个明确情形才退到该期历史身份，其他错误照常阻断。
    if (!(error instanceof Error) || error.message !== '三张工资表里没有数据，无法判断当前月份。') throw error
  }
  if (current && `${current.year}-${String(current.month).padStart(2, '0')}` === period) {
    const people = await loadIntegratedRows('在职工资')
    return { idCards: new Set(people.map((row) => normalizeIdCard(row.idCard)).filter(Boolean)), names: new Set(people.map((row) => text(row.name)).filter(Boolean)) }
  }
  const { unitKey } = await readTemporaryPayrollUnitContext()
  const { year, month } = splitTemporaryPayrollPeriod(period)
  const people = await all<{ id_card: string; name: string }>(await getDatabase(),
    `SELECT r.id_card,r.name FROM history_salary_records r JOIN history_salary_periods p ON p.id=r.period_id
     WHERE p.unit_key=? AND p.year=? AND p.month=? AND r.salary_type_id='local-active'`, [unitKey, year, month])
  return { idCards: new Set(people.map((row) => normalizeIdCard(row.id_card)).filter(Boolean)), names: new Set(people.map((row) => text(row.name)).filter(Boolean)) }
}

export async function readTemporaryPayrollLedgerRows(periodId: number): Promise<TemporaryPayrollLedgerRow[]> {
  const records = await all<Stored>(await getDatabase(), 'SELECT * FROM temporary_payroll_records WHERE period_id=? ORDER BY row_index,id', [periodId])
  return records.map((record) => {
    const sources = json(record.amount_sources_json, '临时工资金额来源')
    if (Object.values(sources).some((source) => !['imported', 'manual', 'missing', 'legacy'].includes(String(source)))) {
      throw new Error('临时工资金额来源标记无效，请核实数据后重试')
    }
    const amountSources: TemporaryPayrollAmountSources = {}
    const row = {
      rowIndex: Number(record.row_index), name: text(record.name), idCard: text(record.id_card), remark: text(record.remark),
      ...Object.fromEntries(Object.entries(PROFILE_COLUMNS).map(([key, column]) => [key, text(record[column])])),
      earnings: {}, personalInsurance: {}, employerInsurance: {}, otherDeductions: {}, bases: {}, coverage: {}
    } as unknown as TemporaryPayrollLedgerRowInput
    for (const [group, columns] of Object.entries(AMOUNT_GROUPS)) {
      const target = row[group as keyof typeof AMOUNT_GROUPS] as Record<string, number | null>
      for (const [key, column] of Object.entries(columns)) {
        const path = `${group}.${key}`
        const source = sources[path]
        const validSource: TemporaryPayrollAmountSource = ['imported', 'manual', 'missing', 'legacy'].includes(String(source))
          ? source as TemporaryPayrollAmountSource : 'legacy'
        const value = Number(record[column])
        if (!Number.isFinite(value) || (validSource === 'missing' && value !== 0)) {
          throw new Error(`临时工资第 ${row.rowIndex} 行 ${path} 的金额或来源已损坏，请核实数据后重试`)
        }
        amountSources[path] = validSource
        target[key] = validSource === 'missing' || (validSource === 'legacy' && value === 0) ? null : roundCent(value)
      }
    }
    if (record.pre_tax_net_pay != null && (typeof record.pre_tax_net_pay !== 'number' || !Number.isFinite(record.pre_tax_net_pay) || record.pre_tax_net_pay < 0 || record.pre_tax_net_pay > Number.MAX_SAFE_INTEGER / 100)) throw new Error('已存扣险后税前金额无效，请核查原记录')
    if (record.net_housing_included != null && record.net_housing_included !== 0 && record.net_housing_included !== 1) throw new Error('已存公积金扣除口径无效，请核查原记录')
    row.preTaxNetPay = record.pre_tax_net_pay == null ? null : Number(record.pre_tax_net_pay)
    row.netHousingIncluded = record.net_housing_included == null ? null : Number(record.net_housing_included) === 1
    amountSources.preTaxNetPay = sources.preTaxNetPay as TemporaryPayrollAmountSource ?? (row.preTaxNetPay == null ? 'missing' : 'legacy')
    for (const [bit, key] of TEMPORARY_PAYROLL_COVERAGE_FIELDS.entries()) {
      row.coverage[key] = Number(record.coverage_known_mask) & (1 << bit) ? Number(record[`coverage_${key}`]) === 1 : null
    }
    return { ...row, amountSources, totals: computeTemporaryPayrollLedgerRowTotals(row) }
  })
}

export function withTemporaryPayrollAmountSources(
  rows: TemporaryPayrollLedgerRowInput[], source: 'manual' | 'imported', previous: readonly TemporaryPayrollLedgerRow[] = []
): TemporaryPayrollLedgerRow[] {
  return rows.map((row) => {
    const old = previous.find((item) => item.rowIndex === row.rowIndex && item.idCard === row.idCard && (row.idCard || item.name === row.name))
    const amountSources: TemporaryPayrollAmountSources = {}
    for (const [group, columns] of Object.entries(AMOUNT_GROUPS)) {
      for (const key of Object.keys(columns)) {
        const path = `${group}.${key}`
        const value = (row[group as keyof typeof AMOUNT_GROUPS] as Record<string, number | null>)[key]
        const oldValue = old ? (old[group as keyof typeof AMOUNT_GROUPS] as Record<string, number | null>)[key] : undefined
        amountSources[path] = old && value === oldValue ? old.amountSources[path] : value == null ? 'missing' : source
      }
    }
    amountSources.preTaxNetPay = old && row.preTaxNetPay === old.preTaxNetPay ? old.amountSources.preTaxNetPay : row.preTaxNetPay == null ? 'missing' : source
    return { ...row, amountSources, totals: computeTemporaryPayrollLedgerRowTotals(row) }
  })
}

function assertWritable(unit: TemporaryPayrollUnitContext, current: TemporaryPayrollStoredPeriod | undefined, expectedVersion: number): void {
  if (!unit.enabled) throw new Error('临时人员工资功能已停用，请先在单位设置中启用')
  if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 0) throw new Error('临时工资 expectedVersion 无效，请刷新后重试')
  if ((current?.import_version ?? 0) !== expectedVersion) throw new Error('临时工资版本已变化，请刷新并重新核对后保存')
  if (current?.status === 'archived') throw new Error('该月临时工资已归档，不能修改；请先撤销归档')
}

/** 内部统一写入：调用方必须持有 exclusive；所有事实在同一事务中重新核对。 */
export async function persistTemporaryPayrollLedgerVersion(input: {
  period: string; expectedVersion: number; unit: TemporaryPayrollUnitContext;
  rows: TemporaryPayrollLedgerRow[]; versionSource: TemporaryPayrollVersionSource; hasManualEdits: boolean;
  funding?: TemporaryPayrollFunding; remark?: string; sourceFileName?: string; sourceContentHash?: string;
  transaction?: 'batch'; sourceFilePath?: string; confirmReplaceManualEdits?: boolean; validatePreview?: () => Promise<void>; validateSourceBeforeCommit?: () => void
}): Promise<{ periodId: number; importVersion: number; replacedVersion: number }> {
  const { year, month } = splitTemporaryPayrollPeriod(input.period)
  const database = await getDatabase()
  await run(database, input.transaction === 'batch' ? 'SAVEPOINT schoolhire_version' : 'BEGIN IMMEDIATE')
  try {
    const unit = await readTemporaryPayrollUnitContext()
    if (unit.unitKey !== input.unit.unitKey) throw new Error('当前单位已变化，请刷新临时工资台账后重试')
    await assertTemporaryPayrollPeriodWritable(input.period)
    const current = await readTemporaryPayrollStoredPeriod(unit.unitKey, input.period)
    assertWritable(unit, current, input.expectedVersion)
    await input.validatePreview?.()
    if (input.versionSource === 'import' && Number(current?.has_manual_edits) === 1 && !input.confirmReplaceManualEdits) {
      throw new Error('本月含人工修改，必须重新预览差异并明确确认整月替换')
    }
    const next = await get<{ next: number }>(database,
      'SELECT COALESCE(MAX(import_version),0)+1 AS next FROM temporary_payroll_periods WHERE unit_key=? AND year=? AND month=?', [unit.unitKey, year, month])
    const importVersion = next?.next ?? 1
    const totals = summarizeTemporaryPayrollLedger(input.rows)
    const previousFunding = normalizeTemporaryPayrollFunding(json(current?.funding_json, '临时工资资金归属'))
    const funding = input.funding ?? previousFunding
    await run(database, 'UPDATE temporary_payroll_periods SET is_current=0,updated_at=CURRENT_TIMESTAMP WHERE unit_key=? AND year=? AND month=? AND is_current=1', [unit.unitKey, year, month])
    await run(database, `UPDATE temporary_payroll_outputs SET outdated=1 WHERE period_id IN
      (SELECT id FROM temporary_payroll_periods WHERE unit_key=? AND year=? AND month=?)`, [unit.unitKey, year, month])
    const inserted = await runWithLastId(database,
      `INSERT INTO temporary_payroll_periods
       (unit_key,unit_code,unit_name,year,month,import_version,is_current,status,source_file_name,source_content_hash,
        version_source,has_manual_edits,funding_json,row_count,people_count,gross_pay,deduction_total,net_pay,employer_total,personal_tax,
        salary_payment_status,insurance_payment_status,housing_payment_status,remark,has_coverage_flags)
       VALUES (?,?,?,?,?,?,1,'draft',?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [unit.unitKey, unit.unitCode, unit.unitName, year, month, importVersion,
        input.sourceFileName ?? text(current?.source_file_name), input.sourceContentHash ?? text(current?.source_content_hash),
        input.versionSource, input.hasManualEdits ? 1 : 0, JSON.stringify(funding),
        totals.rowCount, totals.peopleCount, totals.grossPay, totals.deductionTotal, totals.netPay, totals.employerTotal, totals.personalTax,
        text(current?.salary_payment_status) || 'unpaid', text(current?.insurance_payment_status) || 'unpaid', text(current?.housing_payment_status) || 'unpaid',
        input.remark ?? text(current?.remark), input.rows.some((row) => Object.values(row.coverage).some((value) => typeof value === 'boolean')) ? 1 : 0])
    for (const row of input.rows) await insertTemporaryPayrollLedgerRow(inserted.lastId, row)
    if (input.sourceFilePath) await run(database,
      'INSERT INTO temporary_payroll_local_files (period_id,role,absolute_path) VALUES (?,?,?)', [inserted.lastId, 'source', input.sourceFilePath])
    input.validateSourceBeforeCommit?.()
    await run(database, input.transaction === 'batch' ? 'RELEASE schoolhire_version' : 'COMMIT')
    return { periodId: inserted.lastId, importVersion, replacedVersion: current?.import_version ?? 0 }
  } catch (error) {
    await run(database, input.transaction === 'batch' ? 'ROLLBACK TO schoolhire_version' : 'ROLLBACK')
    throw error
  }
}

export async function insertTemporaryPayrollLedgerRow(periodId: number, row: TemporaryPayrollLedgerRow): Promise<void> {
  const values: Array<[string, unknown]> = [
    ['pre_tax_net_pay', row.preTaxNetPay ?? null], ['net_housing_included', row.netHousingIncluded == null ? null : row.netHousingIncluded ? 1 : 0],
    ['period_id', periodId], ['row_index', row.rowIndex], ['name', row.name], ['id_card', row.idCard],
    ['remark', row.remark], ['amount_sources_json', JSON.stringify(row.amountSources)],
    ['gross_pay', row.totals.grossPay], ['deduction_total', row.totals.deductionTotal], ['net_pay', row.totals.netPay],
    ['employer_total', row.totals.employerTotal], ['insurance_only', row.totals.grossPay === 0 && row.totals.employerTotal > 0 ? 1 : 0],
    ['coverage_known_mask', TEMPORARY_PAYROLL_COVERAGE_FIELDS.reduce((mask, key, bit) => typeof row.coverage[key] === 'boolean' ? mask | (1 << bit) : mask, 0)],
    ...Object.entries(PROFILE_COLUMNS).map(([key, column]) => [column, row[key as keyof typeof PROFILE_COLUMNS]] as [string, unknown]),
    ...TEMPORARY_PAYROLL_COVERAGE_FIELDS.map((key) => [`coverage_${key}`, row.coverage[key] ? 1 : 0] as [string, unknown])
  ]
  for (const [group, columns] of Object.entries(AMOUNT_GROUPS)) {
    for (const [key, column] of Object.entries(columns)) values.push([column, (row[group as keyof typeof AMOUNT_GROUPS] as Record<string, number | null>)[key] ?? 0])
  }
  await run(await getDatabase(), `INSERT INTO temporary_payroll_records (${values.map(([column]) => column).join(',')}) VALUES (${values.map(() => '?').join(',')})`, values.map(([, value]) => value))
}

export async function saveTemporaryPayrollLedger(input: SaveTemporaryPayrollLedgerInput): Promise<TemporaryPayrollLedger> {
  return withExclusiveBusinessOperation('保存临时工资台账', async () => {
    await ensureTemporaryPayrollSchema(await getDatabase())
    splitTemporaryPayrollPeriod(input.period)
    await assertTemporaryPayrollPeriodWritable(input.period)
    const unit = await readTemporaryPayrollUnitContext()
    const current = await readTemporaryPayrollStoredPeriod(unit.unitKey, input.period)
    assertWritable(unit, current, input.expectedVersion)
    const rows = normalizeTemporaryPayrollLedgerRows(input.rows)
    if (rows.length) {
      const active = await readTemporaryPayrollActivePeople(input.period)
      const overlap = findOverlapWithActive(rows.map(temporaryPayrollLedgerCalculationRow), active.idCards, active.names).filter((item) => !item.byName)
      if (overlap.length) throw new Error(`与当月在职人员身份重叠：${overlap.map((item) => item.label).join('、')}`)
    }
    const previous = current ? await readTemporaryPayrollLedgerRows(current.id) : []
    await persistTemporaryPayrollLedgerVersion({
      period: input.period, expectedVersion: input.expectedVersion, unit,
      rows: withTemporaryPayrollAmountSources(rows, 'manual', previous),
      versionSource: 'manual', hasManualEdits: true,
      funding: input.funding === undefined ? undefined : normalizeTemporaryPayrollFunding(input.funding),
      remark: input.remark === undefined ? undefined : text(input.remark)
    })
    return getTemporaryPayrollLedger({ period: input.period })
  })
}

export async function listTemporaryPayrollLedgerPeriods(): Promise<TemporaryPayrollLedgerPeriod[]> {
  return withBusinessOperation(async () => {
    await ensureTemporaryPayrollSchema(await getDatabase())
    const { unitKey } = await readTemporaryPayrollUnitContext()
    const records = await all<Stored>(await getDatabase(),
      'SELECT * FROM temporary_payroll_periods WHERE unit_key=? AND is_current=1 ORDER BY year DESC,month DESC', [unitKey])
    return records.map((record) => ({
      period: `${record.year}-${String(record.month).padStart(2, '0')}`, year: Number(record.year), month: Number(record.month),
      importVersion: Number(record.import_version), status: record.status as TemporaryPayrollStatus,
      sourceFileName: text(record.source_file_name), rowCount: Number(record.row_count), peopleCount: Number(record.people_count),
      grossPay: Number(record.gross_pay), deductionTotal: Number(record.deduction_total), netPay: Number(record.net_pay),
      employerTotal: Number(record.employer_total), personalTax: Number(record.personal_tax),
      salaryPaymentStatus: text(record.salary_payment_status), insurancePaymentStatus: text(record.insurance_payment_status),
      housingPaymentStatus: text(record.housing_payment_status), updatedAt: text(record.updated_at),
      hasManualEdits: Number(record.has_manual_edits) === 1, versionSource: record.version_source === 'manual' ? 'manual' : 'import'
    }))
  })
}

export async function getTemporaryPayrollLedger(input: GetTemporaryPayrollLedgerInput): Promise<TemporaryPayrollLedger> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('临时工资读取参数无效')
  return withBusinessOperation(async () => {
    await ensureTemporaryPayrollSchema(await getDatabase())
    const period = input.period === undefined ? await currentTemporaryPayrollPeriod() : input.period
    const { year, month } = splitTemporaryPayrollPeriod(period)
    const unit = await readTemporaryPayrollUnitContext()
    const record = await readTemporaryPayrollStoredPeriod(unit.unitKey, period, input.version)
    if (!record && input.version !== undefined) throw new Error(`${period} 的临时工资第 ${input.version} 版不存在`)
    const rows = record ? await readTemporaryPayrollLedgerRows(record.id) : []
    const versions = await all<Stored>(await getDatabase(),
      'SELECT * FROM temporary_payroll_periods WHERE unit_key=? AND year=? AND month=? ORDER BY import_version DESC', [unit.unitKey, year, month])
    const reconciliation = record ? await get<Stored>(await getDatabase(),
      'SELECT checked_at,result_json FROM temporary_payroll_reconciliations WHERE period_id=? ORDER BY id DESC LIMIT 1', [record.id]) : undefined
    const report = reconciliation ? json(reconciliation.result_json, '临时工资核对快照') : {}
    const hasReport = Object.keys(report).length > 0
    if (hasReport && ((report.period !== period && report.salaryPeriod !== period) || typeof report.passed !== 'boolean' || !Array.isArray(report.blockers) ||
      (report.importVersion !== undefined && report.importVersion !== record?.import_version))) {
      throw new Error('临时工资核对快照格式或版本无效，请核实数据后重试')
    }
    const isCurrent = !record || Number(record.is_current) === 1
    const readOnlyReason = !isCurrent ? '历史版本只读，请选择当前版本编辑' : record?.status === 'archived'
      ? '本月已归档，不能编辑' : !unit.enabled ? '校聘人员工资功能已停用，历史仍可查看' : ''
    return {
      period, unitName: text(record?.unit_name) || unit.unitName, importVersion: record?.import_version ?? 0,
      isCurrent, readOnlyReason, hasManualEdits: Number(record?.has_manual_edits) === 1,
      versionSource: record?.version_source === 'manual' ? 'manual' : 'import', status: record?.status ?? 'draft',
      sourceFileName: text(record?.source_file_name), sourceContentHash: text(record?.source_content_hash),
      funding: normalizeTemporaryPayrollFunding(json(record?.funding_json, '临时工资资金归属')),
      salaryPaymentStatus: text(record?.salary_payment_status) || 'unpaid',
      insurancePaymentStatus: text(record?.insurance_payment_status) || 'unpaid',
      housingPaymentStatus: text(record?.housing_payment_status) || 'unpaid', remark: text(record?.remark),
      rows, totals: summarizeTemporaryPayrollLedger(rows),
      versions: versions.map((item) => ({ importVersion: Number(item.import_version), isCurrent: Number(item.is_current) === 1,
        versionSource: item.version_source === 'manual' ? 'manual' : 'import', hasManualEdits: Number(item.has_manual_edits) === 1,
        status: item.status as TemporaryPayrollStatus, sourceFileName: text(item.source_file_name), createdAt: text(item.created_at), updatedAt: text(item.updated_at) })),
      lastReconciliation: reconciliation && hasReport ? {
        importVersion: record!.import_version, checkedAt: text(reconciliation.checked_at),
        report: report as unknown as TemporaryPayrollReconcileReport,
        note: '核对中的大额医疗推算只作核对观察值，未写入本版工资或单位承担明细。'
      } : null
    }
  })
}

/** 批量移除只生成新版本；跨月份整体提交，旧版本和输出保留。 */
export async function deleteTemporaryPayrollRecords(input: TemporaryPayrollDeleteRequest): Promise<void> {
  if (!input || !Array.isArray(input.months) || !input.months.length || input.months.length > 1200) throw new Error('请选择需要移除的记录')
  const periods = new Set<string>()
  for (const item of input.months) {
    if (!item || typeof item.period !== 'string') throw new Error('校聘工资月份无效')
    splitTemporaryPayrollPeriod(item.period)
    if (periods.has(item.period) || !Array.isArray(item.rowIndexes) || !item.rowIndexes.length ||
      item.rowIndexes.some(index => !Number.isSafeInteger(index) || index < 1) || new Set(item.rowIndexes).size !== item.rowIndexes.length) throw new Error('校聘工资移除范围无效')
    periods.add(item.period)
  }
  await withExclusiveBusinessOperation('批量移除校聘工资', async () => {
    const database = await getDatabase()
    await ensureTemporaryPayrollSchema(database)
    await run(database, 'BEGIN IMMEDIATE')
    try {
      const unit = await readTemporaryPayrollUnitContext()
      for (const item of input.months) {
        await assertTemporaryPayrollPeriodWritable(item.period)
        const current = await readTemporaryPayrollStoredPeriod(unit.unitKey, item.period)
        assertWritable(unit, current, item.expectedVersion)
        if (!current) throw new Error('校聘工资记录已变化，请刷新')
        const rows = await readTemporaryPayrollLedgerRows(current.id)
        const indexes = new Set(item.rowIndexes)
        if (rows.filter(row => indexes.has(row.rowIndex)).length !== indexes.size) throw new Error('校聘工资记录已变化，请刷新')
        await persistTemporaryPayrollLedgerVersion({ period: item.period, expectedVersion: item.expectedVersion, unit,
          rows: rows.filter(row => !indexes.has(row.rowIndex)), versionSource: 'manual', hasManualEdits: true, transaction: 'batch' })
      }
      await run(database, 'COMMIT')
    } catch (error) {
      await run(database, 'ROLLBACK')
      throw error
    }
  })
}
