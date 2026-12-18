import { createHash, randomUUID } from 'node:crypto'
import { readFileSync, existsSync } from 'node:fs'
import { mergeTemporaryPayrollImportRows, summarizeTemporaryPayrollLedger, computeTemporaryPayrollLedgerRowTotals } from '../../../shared/temporaryPayrollLedger'
import { all, get, getDatabase, run } from '../../db/connection'
import { ensureTemporaryPayrollSchema } from '../../db/temporaryPayrollSchema'
import { historyUnitKey } from '../historySalary'
import { readUnitSettings } from '../unitSettings'
import { parseTemporaryPayrollWorkbook } from './temporaryPayrollWorkbook'
import { withBusinessOperation, withExclusiveBusinessOperation } from '../businessOperationGate'
import {
  assertTemporaryPayrollPeriodWritable,
  currentTemporaryPayrollPeriod,
  normalizeTemporaryPayrollLedgerRows,
  persistTemporaryPayrollLedgerVersion,
  readTemporaryPayrollActivePeople,
  readTemporaryPayrollLedgerRows,
  readTemporaryPayrollStoredPeriod,
  readTemporaryPayrollUnitContext,
  splitTemporaryPayrollPeriod,
  withTemporaryPayrollAmountSources
} from './temporaryPayrollLedgerService'
import type {
  TemporaryPayrollImportOptions,
  TemporaryPayrollImportPersonDifference,
  TemporaryPayrollLedgerRowInput
} from '../../../shared/temporaryPayrollLedger'
import {
  findDuplicatePeople,
  findOverlapWithActive,
  summarizeTemporaryPayroll,
  type InsuranceItemKey,
  type TemporaryPayrollImportPreview,
  type TemporaryPayrollImportResult,
  type TemporaryPayrollPeriodSummary,
  type TemporaryPayrollStatus
} from '../../../shared/temporaryPayroll'

export type {
  TemporaryPayrollImportPreview,
  TemporaryPayrollImportResult,
  TemporaryPayrollPeriodSummary,
  TemporaryPayrollStatus
}

type ImportDraft = { path: string; period: string; unitKey: string; contentHash: string; fileHash: string | null; targetHash: string; version: number; rows: TemporaryPayrollLedgerRowInput[] }
const fileHash = (path: string) => existsSync(path) ? createHash('sha256').update(readFileSync(path)).digest('hex') : null
const importDrafts = new Map<string, ImportDraft>()
const fingerprint = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')

/**
 * 临时人员月度工资表的落库。
 *
 * **增量更新，保留版本。** 同一个月再次导入时，新建一个 `import_version`，把旧版本的
 * `is_current` 清掉，旧明细原样留着。新版本按明确提供字段合并，空白和缺席人员保留。
 * 人工修改冲突必须展示旧新值，并绑定预览内容及版本确认。
 * 修改与导入都形成新版本，原记录及付款事实继续保留，不改变三张工资表的导入规则。
 */

function periodText(year: number, month: number): string {
  return `${year}-${String(month).padStart(2, '0')}`
}

function splitPeriod(period: string): { year: number; month: number } {
  return splitTemporaryPayrollPeriod(period)
}

async function currentUnitKey(): Promise<{ unitKey: string; unitCode: string; unitName: string }> {
  const unit = await readUnitSettings()
  return {
    unitKey: historyUnitKey(unit.unitImportCode, unit.unitFullName),
    unitCode: unit.unitImportCode,
    unitName: unit.unitFullName
  }
}

async function ensureSchema(): Promise<void> {
  await ensureTemporaryPayrollSchema(await getDatabase())
}

/** 该月当前生效的版本，没有则返回 undefined。 */
async function findCurrentPeriodRow(
  unitKey: string,
  period: string
): Promise<{ id: number; import_version: number; status: string; has_coverage_flags: number; has_manual_edits: number } | undefined> {
  const { year, month } = splitPeriod(period)
  const database = await getDatabase()
  return await get<{ id: number; import_version: number; status: string; has_coverage_flags: number; has_manual_edits: number }>(
    database,
    `SELECT id, import_version, status, has_coverage_flags, has_manual_edits FROM temporary_payroll_periods
     WHERE unit_key = ? AND year = ? AND month = ? AND is_current = 1`,
    [unitKey, year, month]
  )
}

async function readPeopleOfPeriod(periodId: number): Promise<string[]> {
  const database = await getDatabase()
  const rows = await all<{ id_card: string; name: string }>(
    database,
    'SELECT id_card, name FROM temporary_payroll_records WHERE period_id = ?',
    [periodId]
  )
  return rows.map((row) => `${row.name}|${row.id_card}`)
}

/**
 * 解析结果 + 目标月份。
 *
 * 精简后的模板没有「所属月份」格位，月份只出现在标题里、还不带年份。所以期间以
 * **界面当前选中的月份**为准（工资月结本来就只处理当月），表里若确实填了所属月份则
 * 以表为准；两者都有但对不上，说明交回的是别的月份的表，直接拦住。
 */
function resolveImportPeriod(
  parsed: { period: string; titleMonth: number },
  fallbackPeriod: string | undefined,
  blockers: string[]
): string {
  const period = parsed.period || fallbackPeriod || ''
  if (!period) {
    blockers.push('无法确定这份表是哪个月的：表里没有「所属月份」，也没有指定目标月份')
    return ''
  }
  if (parsed.period && fallbackPeriod && parsed.period !== fallbackPeriod) {
    blockers.push(`表里写的是 ${parsed.period}，当前处理的是 ${fallbackPeriod}，请确认交回的是不是本月的表`)
  }
  // 标题里的月份不作为期间来源，只做交叉校验——挡住「上个月的表又交回来」。
  const month = Number(period.slice(5, 7))
  if (parsed.titleMonth && month && parsed.titleMonth !== month) {
    blockers.push(`标题写的是 ${parsed.titleMonth} 月，当前处理的是 ${month} 月，请确认交回的是不是本月的表`)
  }
  return period
}

export async function previewTemporaryPayrollImport(
  filePath: string,
  fallbackPeriod?: string,
  parsedOverride?: Awaited<ReturnType<typeof parseTemporaryPayrollWorkbook>>
): Promise<TemporaryPayrollImportPreview> {
  return withBusinessOperation(() => previewTemporaryPayrollImportUnlocked(filePath, fallbackPeriod, parsedOverride))
}

async function previewTemporaryPayrollImportUnlocked(
  filePath: string,
  fallbackPeriod?: string,
  parsedOverride?: Awaited<ReturnType<typeof parseTemporaryPayrollWorkbook>>
): Promise<TemporaryPayrollImportPreview> {
  if ((await readUnitSettings()).hasTemporaryStaff !== true) throw new Error('本单位未启用临时人员，不能预览或导入临时工资。')
  await ensureSchema()
  const sourceBytesHash = fileHash(filePath)
  const parsed = parsedOverride ?? await parseTemporaryPayrollWorkbook(filePath, { deferDeclaredTotals: true })
  if (fileHash(filePath) !== sourceBytesHash) throw new Error("来源文件读取期间变化，请重新预览")
  const blockers: string[] = []
  const targetPeriod = fallbackPeriod ?? (parsed.period || await currentTemporaryPayrollPeriod())
  const period = resolveImportPeriod(parsed, targetPeriod, blockers)
  if (period) {
    try { await assertTemporaryPayrollPeriodWritable(period) } catch (error) {
      if (!(error instanceof Error)) throw error
      blockers.push(error.message)
    }
  }

  const warnings: string[] = []

  const duplicates = findDuplicatePeople(parsed.rows)
  for (const item of duplicates) {
    // 按姓名判定的重复可能是两个同名的人，不能直接当错误拦死，但必须让人去确认。
    if (item.byName) blockers.push(`「${item.label}」重名且缺少证件号码，无法确定身份，请补齐后重新预览`)
    else blockers.push(`同月证件号码重复：${item.label}`)
  }

  // 与当月在职人员身份重叠：同一个人两边都算会让金额重复计入。
  let overlap: ReturnType<typeof findOverlapWithActive> = []
  if (period) {
    splitTemporaryPayrollPeriod(period)
    const active = await readTemporaryPayrollActivePeople(period)
    overlap = findOverlapWithActive(parsed.rows, active.idCards, active.names)
    for (const item of overlap) {
      if (item.byName) {
        warnings.push(`「${item.label}」与在职人员同名，且没有证件号码可区分，请确认是不是同一个人（同一个人两边都算会让社保金额重复计入）`)
      } else {
        blockers.push(`与当月在职人员身份重叠：${item.label}`)
      }
    }
  }

  if (parsed.issues.length) {
    blockers.push(`有 ${parsed.issues.length} 条数据不通过校验，需先在源表改正`)
  }
  if (!parsed.rows.length) {
    blockers.push('没有读到任何人员行；如果确实是空月，请不要导入空表')
  }

  const { unitKey } = await currentUnitKey()
  const existing = period ? await findCurrentPeriodRow(unitKey, period) : undefined
  const unit = await readTemporaryPayrollUnitContext()
  if (!unit.enabled) blockers.push('临时人员工资功能已停用，请先在单位设置中启用')
  if (existing?.status === 'archived') blockers.push(`${period} 已归档，不能再导入；请先撤销归档`)
  const existingPeople = existing ? await readPeopleOfPeriod(existing.id) : []
  const incomingRows = importedLedgerRows(parsed)
  const oldRows = existing ? await readTemporaryPayrollLedgerRows(existing.id) : []
  let mergedRows = incomingRows
  try {
    // 整月覆盖导入：以本次导入表的人员名单为准（未出现在新表的人员从本月移除，旧版本仍完整保留）；
    // 同时对新表中保留的人员沿用其未提供的补充字段与稳定行号。
    const incomingIds = new Set(incomingRows.map(row => row.idCard ? `id:${row.idCard}` : `name:${row.name}`))
    const mergedAll = mergeTemporaryPayrollImportRows(oldRows, incomingRows)
    const replaced = mergedAll.filter(row => incomingIds.has(row.idCard ? `id:${row.idCard}` : `name:${row.name}`))
    mergedRows = normalizeTemporaryPayrollLedgerRows(replaced)
  } catch (error) { blockers.push(error instanceof Error ? error.message : String(error)) }
  for (const source of parsed.rows) {
    const merged = mergedRows.find(row => source.idCard ? row.idCard === source.idCard : !row.idCard && row.name === source.name)
    if (!merged) continue
    const totals = computeTemporaryPayrollLedgerRowTotals(merged)
    for (const [declared, key, label] of [
      [source.declaredGrossPay, 'grossPay', '应发合计'],
      [source.declaredDeductionTotal, 'deductionTotal', '代扣合计'],
      [source.declaredNetPay, 'netPay', '实发工资']
    ] as const) {
      if (declared !== undefined && parsed.compactNetBasis && key === 'netPay' && merged.preTaxNetPay != null && !totals.complete.netPay) {
        warnings.push(source.name + '：表内实发暂不能完整核实，已保留空白金额为待核实；当前实发仅为已填数据小计，不能正式输出')
        continue
      }
      if (declared !== undefined && (!totals.complete[key] || Math.abs(declared - totals[key]) >= 0.005)) {
        blockers.push(source.name + '：' + label + '不通过校验，与增量合并后的金额不一致或仍有未核实项')
        parsed.issues.push({ rowIndex: source.rowIndex, code: key === 'netPay' ? 'net-pay-mismatch' : key === 'grossPay' ? 'gross-pay-mismatch' : 'deduction-total-mismatch', message: label + '与增量合并后的金额不一致或仍有未核实项' })
      }
    }
  }
  const sourceContentHash = createHash('sha256').update(JSON.stringify({
    period, unitName: parsed.unitName, preparedBy: parsed.preparedBy, reviewedBy: parsed.reviewedBy,
    rows: incomingRows, issues: parsed.issues, bytes: existsSync(filePath) ? createHash('sha256').update(readFileSync(filePath)).digest('hex') : null
  })).digest('hex')
  const hasManualEdits = Number(existing?.has_manual_edits) === 1
  if (hasManualEdits) warnings.push('本月含人工修改；以下列出全部旧值与新值，只有明确提供的不同值会更新，未提供字段保留。')

  const summary = summarizeTemporaryPayrollLedger(mergedRows)
  for (const row of mergedRows) {
    if (row.preTaxNetPay != null && !summarizeTemporaryPayrollLedger([row]).complete.netPay) warnings.push(row.name + '：到账待核查，请补齐个税/额外扣款及公积金扣除口径；不反推应发')
  }
  const previewId = randomUUID()
  importDrafts.set(previewId, {path:filePath,period,unitKey,contentHash:sourceContentHash,fileHash:sourceBytesHash,targetHash:fingerprint({period:await readTemporaryPayrollStoredPeriod(unitKey,period),rows:oldRows}),version:existing?.import_version ?? 0,rows:structuredClone(mergedRows)})
  if (summary.rowsWithoutIdCard > 0) {
    warnings.push(
      `有 ${summary.rowsWithoutIdCard} 人没有填证件号码，本月只能按姓名认人：` +
        '重名区分不了，与在职人员的身份重叠检测也随之降级'
    )
  }
  const personDifferences = temporaryPayrollPersonDifferences(oldRows, mergedRows)
  return {
    previewId,
    period,
    unitName: parsed.unitName,
    preparedBy: parsed.preparedBy,
    existingVersion: existing?.import_version ?? 0,
    hasManualEdits,
    sourceContentHash,
    personDifferences,
    existingPeopleCount: existingPeople.length,
    rowCount: summary.rowCount,
    peopleCount: summary.peopleCount,
    skippedBlankRows: parsed.skippedBlankRows,
    grossPay: summary.grossPay,
    deductionTotal: summary.deductionTotal,
    netPay: summary.netPay,
    employerTotal: summary.employerTotal,
    personalTax: summary.personalTax,
    addedPeople: personDifferences.filter(item => item.kind === 'added').map(item => `${item.name}|${item.idCard}`),
    removedPeople: personDifferences.filter(item => item.kind === 'removed').map(item => `${item.name}|${item.idCard}`),
    rowsWithoutIdCard: summary.rowsWithoutIdCard,
    warnings,
    blockers,
    issues: parsed.issues
  }
}

/** 增量更新导入。已归档的月份不允许再导入。 */
export async function commitTemporaryPayrollImport(
  filePath: string,
  fallbackPeriod?: string,
  options?: TemporaryPayrollImportOptions
): Promise<TemporaryPayrollImportResult> {
  return withExclusiveBusinessOperation('导入临时工资台账', async () => {
    const draft = options?.previewId ? importDrafts.get(options.previewId) : undefined
    if (!draft || draft.path !== filePath) throw new Error('请先预览完整差异并确认；旧预览或无预览不可提交')
    const unit = await readTemporaryPayrollUnitContext()
    if (unit.unitKey !== draft.unitKey) throw new Error('单位已变化，请重新预览')
    if (fileHash(filePath) !== draft.fileHash) throw new Error("来源文件已变化，请重新预览")
    const parsed = await parseTemporaryPayrollWorkbook(filePath, { deferDeclaredTotals: true })
    if (fileHash(filePath) !== draft.fileHash) throw new Error("来源文件读取期间变化，请重新预览")
    const preview = await previewTemporaryPayrollImport(filePath, fallbackPeriod, parsed)
    if (preview.blockers.length) throw new Error(`临时人员工资表不能导入：${preview.blockers.join('；')}`)
    if (options && (!Number.isSafeInteger(options.expectedVersion) || options.expectedVersion < 0 || options.expectedVersion !== preview.existingVersion)) {
      throw new Error('临时工资版本已变化，请刷新并重新预览后导入')
    }
    if (options && options.sourceContentHash !== preview.sourceContentHash) throw new Error('临时工资导入内容已变化，请重新预览并确认')
    const confirmedManual = Boolean(options && options.confirmReplaceManualEdits === true)
    if (preview.hasManualEdits && !confirmedManual) throw new Error('本月含人工修改，请先预览差异并明确确认增量更新')
    const current = await findCurrentPeriodRow(unit.unitKey, preview.period)
    const oldRows = current ? await readTemporaryPayrollLedgerRows(current.id) : []
    if (draft.period !== preview.period || draft.version !== preview.existingVersion || draft.contentHash !== preview.sourceContentHash || draft.targetHash !== fingerprint({period:await readTemporaryPayrollStoredPeriod(unit.unitKey,preview.period),rows:oldRows})) throw new Error('预览来源或目标工资已变化，请重新预览')
    const rows = withTemporaryPayrollAmountSources(normalizeTemporaryPayrollLedgerRows(draft.rows), 'imported', oldRows)
    const saved = await persistTemporaryPayrollLedgerVersion({
      period: preview.period, expectedVersion: options?.expectedVersion ?? preview.existingVersion, unit,
      rows, versionSource: 'import', hasManualEdits: rows.some(row => Object.values(row.amountSources).includes('manual')), sourceFileName: basename(filePath),
      sourceContentHash: preview.sourceContentHash, sourceFilePath: filePath, confirmReplaceManualEdits: confirmedManual,
      validatePreview: async () => {
        const now = await findCurrentPeriodRow(unit.unitKey, preview.period)
        const targetRows = now ? await readTemporaryPayrollLedgerRows(now.id) : []
        if (fileHash(filePath) !== draft.fileHash) throw new Error("来源文件已变化，请重新预览")
        if (fingerprint({period:await readTemporaryPayrollStoredPeriod(unit.unitKey,preview.period),rows:targetRows}) !== draft.targetHash) throw new Error("工资原值已变化，请重新预览")
      },
      validateSourceBeforeCommit: () => { if (fileHash(filePath) !== draft.fileHash) throw new Error("来源文件已变化，请重新预览") }
    })
    importDrafts.delete(options!.previewId!)
    return {
      period: preview.period,
      importVersion: saved.importVersion,
      rowCount: preview.rowCount,
      peopleCount: preview.peopleCount,
      replacedVersion: saved.replacedVersion
    }
  })
}

function importedLedgerRows(parsed: Awaited<ReturnType<typeof parseTemporaryPayrollWorkbook>>): TemporaryPayrollLedgerRowInput[] {
  return parsed.rows.map((row, index) => {
    const profile = parsed.profilesByRow[index] ?? { department: '', bankAccount: '' }
    const sources = parsed.amountSourcesByRow?.[index]
    const amounts = (group: string, value: Record<string, number | undefined>): Record<string, number | null> =>
      Object.fromEntries(Object.entries(value).map(([key, amount]) => [key, sources?.[`${group}.${key}`] === 'missing' ? 0 : amount ?? 0]))
    const personalInsurance = amounts('personalInsurance', row.personalInsurance)
    const employerInsurance = amounts('employerInsurance', row.employerInsurance)
    // v3 模板无独立「大额医疗」列（大额已合并在基本医疗列内）；整月导入时显式归零，
    // 防止旧版本残留的 5 元大额医疗被合并进来导致重复计算。
    if (sources?.['personalInsurance.medical-large'] === 'missing' && sources?.['personalInsurance.medical-basic'] === 'imported') {
      personalInsurance['medical-large'] = 0
    }
    if (sources?.['employerInsurance.medical-large'] === 'missing' && sources?.['employerInsurance.medical-basic'] === 'imported') {
      employerInsurance['medical-large'] = 0
    }
    return {
      preTaxNetPay: parsed.netAmountsByRow?.[index]?.preTaxNetPay ?? (parsed.compactNetBasis ? 0 : null),
      netHousingIncluded: parsed.netAmountsByRow?.[index]?.netHousingIncluded ?? null,
      rowIndex: row.rowIndex, name: row.name, idCard: row.idCard,
      department: profile.department, bankAccount: profile.bankAccount, jobTitle: profile.jobTitle ?? '',
      businessType: profile.businessType ?? '', bankName: profile.bankName ?? '', taxIncomeCategory: profile.taxIncomeCategory ?? '',
      earnings: amounts('earnings', row.earnings), personalInsurance,
      employerInsurance, otherDeductions: amounts('otherDeductions', row.otherDeductions),
      bases: amounts('bases', parsed.basesByRow[index] ?? {}), coverage: row.coverage, remark: row.remark ?? ''
    }
  })
}

function temporaryPayrollPersonDifferences(previous: TemporaryPayrollLedgerRowInput[], incoming: TemporaryPayrollLedgerRowInput[]): TemporaryPayrollImportPersonDifference[] {
  type Value = string | number | boolean | null
  const flatten = (row: TemporaryPayrollLedgerRowInput): Record<string, Value> => {
    const values: Record<string, Value> = {}
    for (const [key, value] of Object.entries(row)) {
      if (key === 'rowIndex' || key === 'amountSources' || key === 'totals') continue
      if (value && typeof value === 'object') for (const [field, amount] of Object.entries(value)) values[`${key}.${field}`] = amount as Value ?? null
      else values[key] = value as Value ?? null
    }
    const totals = computeTemporaryPayrollLedgerRowTotals(row)
    for (const key of ['grossPay','deductionTotal','netPay','employerTotal','personalTax'] as const) values['totals.'+key] = totals.complete[key] ? totals[key] : null
    return values
  }
  const identify = (row: TemporaryPayrollLedgerRowInput): string => row.idCard ? `id:${row.idCard}` : `name:${row.name}`
  const old = new Map(previous.map((row) => [identify(row), row]))
  const result: TemporaryPayrollImportPersonDifference[] = []
  for (const row of incoming) {
    const before = old.get(identify(row))
    const a = before ? flatten(before) : {}
    const b = flatten(row)
    const changes = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((key) => (a[key] ?? null) !== (b[key] ?? null))
      .map((field) => ({ field, before: a[field] ?? null, after: b[field] ?? null }))
    if (!before || changes.length) result.push({ name: row.name, idCard: row.idCard, kind: before ? 'changed' : 'added', changes })
    old.delete(identify(row))
  }
  for (const row of old.values()) result.push({ name: row.name, idCard: row.idCard, kind: 'removed', changes: Object.entries(flatten(row)).map(([field, before]) => ({ field, before, after: null })) })
  return result
}

const PERSONAL_COLUMN: ReadonlyArray<[string, InsuranceItemKey]> = [
  ['pension_personal', 'pension-enterprise'],
  ['medical_basic_personal', 'medical-basic'],
  ['medical_large_personal', 'medical-large'],
  ['unemployment_personal', 'unemployment'],
  ['housing_personal', 'housing']
]

const EMPLOYER_COLUMN: ReadonlyArray<[string, InsuranceItemKey]> = [
  ['pension_employer', 'pension-enterprise'],
  ['medical_basic_employer', 'medical-basic'],
  ['medical_large_employer', 'medical-large'],
  ['unemployment_employer', 'unemployment'],
  ['injury_employer', 'injury'],
  ['maternity_employer', 'maternity'],
  ['housing_employer', 'housing']
]

export async function listTemporaryPayrollPeriods(): Promise<TemporaryPayrollPeriodSummary[]> {
  await ensureSchema()
  const { unitKey } = await currentUnitKey()
  const database = await getDatabase()
  const rows = await all<Record<string, never>>(
    database,
    `SELECT year, month, import_version, status, source_file_name, row_count, people_count,
            gross_pay, deduction_total, net_pay, employer_total, personal_tax,
            salary_payment_status, insurance_payment_status, housing_payment_status, updated_at
     FROM temporary_payroll_periods
     WHERE unit_key = ? AND is_current = 1
     ORDER BY year DESC, month DESC`,
    [unitKey]
  )
  return rows.map((row: Record<string, never>) => {
    const value = row as unknown as Record<string, string | number>
    return {
      period: periodText(Number(value.year), Number(value.month)),
      year: Number(value.year),
      month: Number(value.month),
      importVersion: Number(value.import_version),
      status: String(value.status) as TemporaryPayrollStatus,
      sourceFileName: String(value.source_file_name ?? ''),
      rowCount: Number(value.row_count),
      peopleCount: Number(value.people_count),
      grossPay: Number(value.gross_pay),
      deductionTotal: Number(value.deduction_total),
      netPay: Number(value.net_pay),
      employerTotal: Number(value.employer_total),
      personalTax: Number(value.personal_tax),
      salaryPaymentStatus: String(value.salary_payment_status ?? 'unpaid'),
      insurancePaymentStatus: String(value.insurance_payment_status ?? 'unpaid'),
      housingPaymentStatus: String(value.housing_payment_status ?? 'unpaid'),
      updatedAt: String(value.updated_at ?? '')
    }
  })
}

/** 读某月当前版本的逐险种汇总，核对那一层要用。 */
export async function readTemporaryPayrollTotals(period: string): Promise<{
  found: boolean
  periodId: number
  importVersion: number
  unitKey: string
  personal: Partial<Record<InsuranceItemKey, number>>
  employer: Partial<Record<InsuranceItemKey, number>>
  headcount: Partial<Record<InsuranceItemKey, number>>
  personalTax: number
  personalTaxComplete: boolean
  peopleCount: number
  largeMedicalPersonalComplete: boolean
  largeMedicalEmployerComplete: boolean
  largeMedicalPersonalHasValues: boolean
  largeMedicalEmployerHasValues: boolean
}> {
  await ensureSchema()
  const { unitKey } = await currentUnitKey()
  const existing = await findCurrentPeriodRow(unitKey, period)
  const empty = {
    found: false,
    periodId: 0,
    importVersion: 0,
    unitKey,
    personal: {},
    employer: {},
    headcount: {},
    personalTax: 0,
    personalTaxComplete: false,
    peopleCount: 0,
    largeMedicalPersonalComplete: false,
    largeMedicalEmployerComplete: false,
    largeMedicalPersonalHasValues: false,
    largeMedicalEmployerHasValues: false
  }
  if (!existing) return empty

  const database = await getDatabase()
  const rows = await all<Record<string, unknown>>(
    database,
    'SELECT * FROM temporary_payroll_records WHERE period_id = ?',
    [existing.id]
  )
  const sum = (column: string): number =>
    Math.round(rows.reduce((total, row) => total + Number(row[column] ?? 0), 0) * 100) / 100

  const personal: Partial<Record<InsuranceItemKey, number>> = {}
  for (const [column, key] of PERSONAL_COLUMN) personal[key] = sum(column)
  const employer: Partial<Record<InsuranceItemKey, number>> = {}
  for (const [column, key] of EMPLOYER_COLUMN) employer[key] = sum(column)

  /**
   * 一行代表谁。**证件号码是选填的**，没填就退到姓名——和解析层 `personIdentity`
   * 同一口径。之前这里只统计非空证件号码，结果是「导入成功 1 人、核对显示 0 人，
   * 金额却照样算进去」。
   */
  const identityOf = (row: Record<string, unknown>): string => {
    const idCard = String(row.id_card ?? '').trim()
    if (idCard) return `id:${idCard}`
    const name = String(row.name ?? '').trim()
    return name ? `name:${name}` : ''
  }

  /**
   * 参保人数。有参保开关就以开关为准；**这份表没有开关时退回「该险种金额非零」**——
   * 与解析层 `isInsured` 的回退一致。不回退的话，没有开关的模板入库后开关全是 0，
   * 参保人数会变成零，人数关卡误报、大额医疗按人数推算也会漏算。
   */
  const headcount: Partial<Record<InsuranceItemKey, number>> = {}
  const coverageOf: ReadonlyArray<[InsuranceItemKey, string, number, readonly string[]]> = [
    ['pension-enterprise', 'coverage_pension', 0, ['pension_personal', 'pension_employer']],
    ['medical-basic', 'coverage_medical', 1, ['medical_basic_personal', 'medical_basic_employer']],
    ['medical-large', 'coverage_medical', 1, ['medical_large_personal', 'medical_large_employer']],
    ['unemployment', 'coverage_unemployment', 2, ['unemployment_personal', 'unemployment_employer']],
    ['injury', 'coverage_injury', 3, ['injury_employer']],
    ['maternity', 'coverage_maternity', 4, ['maternity_employer']],
    ['housing', 'coverage_housing', 5, ['housing_personal', 'housing_employer']]
  ]
  for (const [key, column, bit, amountColumns] of coverageOf) {
    const insured = new Set(
      rows
        .filter((row) => {
          const isKnown = (Number(row.coverage_known_mask ?? 0) & (1 << bit)) !== 0
          return isKnown
            ? Number(row[column] ?? 0) === 1
            : amountColumns.some((amount) => Number(row[amount] ?? 0) !== 0)
        })
        .map(identityOf)
    )
    insured.delete('')
    headcount[key] = insured.size
  }

  const people = new Set(rows.map(identityOf))
  people.delete('')
  const ledgerRows = await readTemporaryPayrollLedgerRows(existing.id)
  return {
    found: true,
    periodId: existing.id,
    importVersion: existing.import_version,
    unitKey,
    personal,
    employer,
    headcount,
    personalTax: sum('personal_tax'),
    personalTaxComplete: ledgerRows.every((row) => row.otherDeductions.personalTax != null),
    peopleCount: people.size,
    largeMedicalPersonalComplete: ledgerRows.every((row) => row.personalInsurance['medical-large'] != null),
    largeMedicalEmployerComplete: ledgerRows.every((row) => row.employerInsurance['medical-large'] != null),
    largeMedicalPersonalHasValues: ledgerRows.some((row) => row.personalInsurance['medical-large'] != null),
    largeMedicalEmployerHasValues: ledgerRows.some((row) => row.employerInsurance['medical-large'] != null)
  }
}

export async function setTemporaryPayrollStatus(period: string, status: TemporaryPayrollStatus): Promise<void> {
  await ensureSchema()
  await assertTemporaryPayrollPeriodWritable(period)
  const { unitKey } = await currentUnitKey()
  const { year, month } = splitPeriod(period)
  const database = await getDatabase()
  await run(
    database,
    `UPDATE temporary_payroll_periods SET status = ?, updated_at = CURRENT_TIMESTAMP
     WHERE unit_key = ? AND year = ? AND month = ? AND is_current = 1`,
    [status, unitKey, year, month]
  )
}

function basename(filePath: string): string {
  return String(filePath).split(/[\\/]/).pop() ?? ''
}
