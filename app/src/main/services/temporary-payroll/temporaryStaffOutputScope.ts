import { classifyDeclarationRow, type DeclarationRow } from '../../../shared/insuranceDeclaration'
import { INSURANCE_ITEMS, type InsuranceItemDefinition } from '../../../shared/temporaryPayroll'
import { loadActiveSideTotals } from './activeSideTotals'
import { parseDeclarationWorkbook, type DeclarationParseRow } from './declarationWorkbook'
import { partitionPayrollTax } from './temporaryStaffBusinessPolicy'
import {
  readTemporaryPayrollUnitContext,
  readTemporaryPayrollStoredPeriod,
  readTemporaryPayrollLedgerRows
} from './temporaryPayrollLedgerService'
import { allocateCurrentInsurance, SocialActiveDiffPendingError } from '../monthly-payroll/monthlyPayrollInsuranceAllocation'
import {
  buildIdentityAliasIndex,
  readConfirmedIdentityAliasMap,
  resolveConfirmedAliasToTargetSet,
  type ConfirmedIdentityAliasMap
} from '../monthly-payroll/monthlyPayrollIdentityAliases'
import { formatMoney, roundMoney } from '../monthly-payroll/monthlyPayrollUtils'
import { createHash } from 'node:crypto'
import { hashPayrollSourceAsync, hashPayrollSourceSync } from '../monthly-payroll/payrollSourceHash'
import type {
  MonthlyPayrollArrearsAttributionReview,
  MonthlyPayrollArrearsAttributionRow,
  MonthlyPayrollArrearsAttributionSelection,
  MonthlyPayrollBlankTaxReview,
  MonthlyPayrollPersonalTaxReview,
  MonthlyPayrollSocialDiffReview
} from '../../../shared/types'
import type { TemporaryPayrollLedgerRow } from '../../../shared/temporaryPayrollLedger'
import type { SalarySummary, SocialSecuritySummary, TaxSummary } from '../monthly-payroll/monthlyPayrollTypes'

export type PersonallyPaidPayrollTax = MonthlyPayrollPersonalTaxReview & { sourceSha256: string; total: number }
export type ConfirmedBlankTaxZero = MonthlyPayrollBlankTaxReview & { sourceSha256: string }
export type ConfirmedSocialActiveDiff = MonthlyPayrollSocialDiffReview & { sourceSha256: string }

type PayrollTaxConfirmation = {
  sourceSha256: string
  token?: string
  blankTaxZeroToken?: string
  onBlankTaxConfirmed?: (confirmed: ConfirmedBlankTaxZero) => void
}

type PayrollSocialDiffConfirmation = {
  sourceSha256: string
  token?: string
  onConfirmed?: (confirmed: ConfirmedSocialActiveDiff) => void
}

type PayrollArrearsAttributionOptions = {
  requireReview?: boolean
  selection?: MonthlyPayrollArrearsAttributionSelection
}

export class PayrollPersonalTaxReviewRequired extends Error {
  constructor(readonly review: MonthlyPayrollPersonalTaxReview) {
    super('请核对未从工资代扣的个税是否由本人缴纳')
  }
}

export class PayrollBlankTaxReviewRequired extends Error {
  constructor(readonly review: MonthlyPayrollBlankTaxReview) {
    super('个税表存在人员税额空白记录，请人工核对确认按 0 元处理或返回修改原申报文件')
  }
}

export class PayrollArrearsAttributionReviewRequired extends Error {
  constructor(readonly review: MonthlyPayrollArrearsAttributionReview) {
    super('请确认无法自动区分的往期社保补缴归属（在职或校聘）')
  }
}

export class PayrollSocialDiffReviewRequired extends Error {
  constructor(readonly review: MonthlyPayrollSocialDiffReview) {
    super('请核对在职社保与工资表差异，确认后按实际申报入账')
  }
}

export function payrollTaxSourceFingerprint(path: string): string {
  return hashPayrollSourceSync(path)
}

export function personallyPaidTaxMessage(confirmation: PersonallyPaidPayrollTax | undefined): string {
  if (!confirmation) return ''
  const details = confirmation.rows.map(row => `${row.name} ${formatMoney(row.amount)} 元`).join('、')
  return `个税本人已缴（${confirmation.period}所属期）：${details}`
}

const normalize = (id: string): string => id.replace(/[\s,]/g, '').toUpperCase()

function shiftYearMonth(period: string, deltaMonths: number): string {
  const [year, month] = period.split('-').map(Number)
  const total = year * 12 + (month - 1) + deltaMonths
  const nextYear = Math.floor(total / 12)
  const nextMonth = ((total % 12) + 12) % 12 + 1
  return `${nextYear}-${String(nextMonth).padStart(2, '0')}`
}

function resolveSchoolHireSalaryPeriod(
  reportPeriod: string,
  mode: 'current-month' | 'previous-month'
): string {
  return mode === 'current-month' ? reportPeriod : shiftYearMonth(reportPeriod, -1)
}

export function classifyPayrollTax(
  tax: TaxSummary,
  regularIds: string[],
  schoolRows: TemporaryPayrollLedgerRow[],
  period: string,
  confirmedAliases?: ConfirmedIdentityAliasMap
): NonNullable<TaxSummary['personnelScope']> {
  const regularIdSet = new Set(regularIds.map(normalize).filter(Boolean))
  const aliasIndex = buildIdentityAliasIndex(confirmedAliases)
  const resolvedRows = tax.rows.map(row => ({
    original: row,
    resolved: { ...row, idCard: resolveConfirmedAliasToTargetSet(row.idCard, regularIdSet, aliasIndex, '个税人员归属核对') }
  }))
  const originalByResolved = new Map(resolvedRows.map(item => [item.resolved, item.original]))
  const split = partitionPayrollTax(resolvedRows.map(item => item.resolved), regularIds, schoolRows.map(row => row.idCard))
  const declared = new Set(resolvedRows.map(item => normalize(item.resolved.idCard)).filter(Boolean))
  for (const row of schoolRows) {
    const deducted = row.otherDeductions.personalTax
    if (deducted != null && (!Number.isFinite(deducted) || (deducted !== 0 && !declared.has(normalize(row.idCard))))) {
      throw new Error(`校聘个税差异：${row.name}已扣税额无有效申报记录，请核对${period}校聘工资和个税文件。`)
    }
  }
  for (const person of split.school) {
    const row = schoolRows.find(row => normalize(row.idCard) === normalize(person.idCard))!
    const deducted = row.otherDeductions.personalTax
    // 已确认业务口径：空白金额按0；非零税额必须确实在校聘工资中扣过。
    if ((deducted == null && person.taxAmount !== 0) || (deducted != null && (!Number.isFinite(deducted) || roundMoney(deducted) !== roundMoney(person.taxAmount)))) {
      throw new Error(`校聘个税差异：${person.name}，申报${person.taxAmount.toFixed(2)}元，${period}校聘工资已扣${deducted == null ? '未填' : deducted.toFixed(2)}元；请先核对校聘工资，不重复扣入在职工资。`)
    }
  }
  const regularOriginals = split.regular.map(row => originalByResolved.get(row) ?? row)
  const schoolOriginals = split.school.map(row => originalByResolved.get(row) ?? row)
  const matched = new Set([...regularOriginals, ...schoolOriginals])
  return {
    period,
    regular: regularOriginals,
    school: schoolOriginals,
    unmatched: tax.rows.filter(row => !matched.has(row))
  }
}

export function payrollTaxWarnings(tax: TaxSummary | undefined, missingCount: number): string[] {
  if (tax?.personnelScope) {
    const rows = tax.personnelScope.unmatched.filter(row => roundMoney(row.taxAmount) !== 0)
    return rows.length ? [`个税表有 ${rows.length} 人未匹配在职或校聘工资：${rows.map(row => row.name).join('、')}；请核对人员归属。`] : []
  }
  return missingCount ? [`个税表有 ${missingCount} 人在在职工资中找不到对应记录，未回写`] : []
}

export function payrollZeroUnmatchedTaxMessages(tax: TaxSummary | undefined): string[] {
  const rows = tax?.personnelScope?.unmatched.filter(row => roundMoney(row.taxAmount) === 0) ?? []
  return rows.length
    ? [`个税表有 ${rows.length} 人未匹配在职或校聘工资（本期应补税额为 0，不记账）：${rows.map(row => row.name).join('、')}`]
    : []
}

/** 核对页读取本期已登记且指纹一致的申报依据，不能把保险月的零税额当成工资扣税。 */
export async function readSavedPayrollTaxScope(period: string): Promise<TaxSummary | undefined> {
  const { listMonthlyPayrollSourceVersions } = await import('../monthly-payroll/monthlyPayrollSources')
  const [year, month] = period.split('-').map(Number)
  const versions = (await listMonthlyPayrollSourceVersions(year, month)).filter(row => row.kind === 'tax' && row.status === 'current')
  if (versions.length === 0) return undefined
  if (versions.length !== 1 || !versions[0].archivePath) throw new Error('本期个税依据不唯一，请重新预处理后核对')
  const [{ parseTaxWorkbook }, { validateMonthlyPayrollSourcePeriods }] = await Promise.all([import('../monthly-payroll/monthlyPayrollParsers'), import('../monthly-payroll/monthlyPayrollPeriodChecks')])
  const version = versions[0]
  const path = version.archivePath!
  const fingerprint = () => hashPayrollSourceAsync(path)
  if ((await fingerprint()) !== version.sha256) throw new Error('本期个税依据副本已变化，请重新预处理')
  const tax = await parseTaxWorkbook(path)
  validateMonthlyPayrollSourcePeriods({ year, month }, undefined, tax)
  if ((await fingerprint()) !== version.sha256) throw new Error('读取期间个税依据已变化，请重新核对')
  await assertPayrollOutputPersonnelScope(period, undefined, tax, undefined, undefined, { sourceSha256: version.sha256 })
  return tax
}

type ClassifiedArrearsRow = {
  row: DeclarationParseRow
  definition: InsuranceItemDefinition
  side: 'personal' | 'employer'
}

/**
 * 往期补缴归属（两层判定）：
 * 1) 专属险种（机关养老/职业年金→在职，企业养老→校聘），以及同所属期内与专属险种
 *    同流水号或同（人数+缴费基数）的共有险种，自动确定归属；
 * 2) 仍无法自动区分的共有险种（如仅补缴医保/生育且无养老行），默认归在职并生成醒目提醒。
 */
function partitionDeclarationArrears(
  rows: readonly DeclarationParseRow[],
  period: string,
  schoolHireEnabled: boolean,
  arrearsOptions?: PayrollArrearsAttributionOptions
): {
  currentRows: DeclarationRow[]
  arrearsImportItems: Array<[string, number]>
  arrearsWarnings: string[]
} {
  const currentRows: DeclarationRow[] = []
  const arrearsRows: ClassifiedArrearsRow[] = []

  for (const row of rows) {
    const historical = Boolean(row.periodStart && row.periodEnd && row.periodEnd < period)
    const markedArrears = row.periodStart === period && row.periodEnd === period && row.chargeType.includes('补缴')
    if (!historical && !markedArrears) {
      currentRows.push(row)
      continue
    }
    if (row.amount === 0) continue
    const classified = classifyDeclarationRow(row)
    if (!classified.ok) throw new Error(`社保第${row.rowIndex}行补缴项目「${row.itemName}」无法确定险种或缴费方`)
    const definition = INSURANCE_ITEMS.find(item => item.key === classified.item)!
    arrearsRows.push({ row, definition, side: classified.side })
  }

  const periodKeyOf = (row: DeclarationParseRow) => `${row.periodStart || ''}~${row.periodEnd || ''}`
  const serialKeyOf = (row: DeclarationParseRow) => row.serialNumber ? `${periodKeyOf(row)}|serial:${row.serialNumber}` : ''
  const batchKeyOf = (row: DeclarationParseRow) =>
    row.headcount > 0 && (row.contributionBase ?? 0) > 0
      ? `${periodKeyOf(row)}|batch:${row.headcount}|${roundMoney(row.contributionBase)}`
      : ''

  const activeSerials = new Set<string>()
  const schoolSerials = new Set<string>()
  const activeBatches = new Set<string>()
  const schoolBatches = new Set<string>()

  if (schoolHireEnabled) {
    for (const entry of arrearsRows) {
      if (entry.definition.scope === 'active-only') {
        const s = serialKeyOf(entry.row)
        const b = batchKeyOf(entry.row)
        if (s) activeSerials.add(s)
        if (b) activeBatches.add(b)
      } else if (entry.definition.scope === 'temporary-only') {
        const s = serialKeyOf(entry.row)
        const b = batchKeyOf(entry.row)
        if (s) schoolSerials.add(s)
        if (b) schoolBatches.add(b)
      }
    }
  }

  const resolvedEntries: Array<{
    entry: ClassifiedArrearsRow
    cohort: '' | '校聘'
    ambiguousKey?: string
    periodLabel?: string
  }> = []
  const ambiguousRows: MonthlyPayrollArrearsAttributionRow[] = []

  for (const entry of arrearsRows) {
    const { row, definition } = entry
    let cohort: '' | '校聘' = ''
    let ambiguousKey: string | undefined
    let periodLabel: string | undefined
    if (schoolHireEnabled) {
      if (definition.scope === 'temporary-only') {
        cohort = '校聘'
      } else if (definition.scope === 'shared') {
        const s = serialKeyOf(row)
        const b = batchKeyOf(row)
        const bySerialActive = Boolean(s && activeSerials.has(s))
        const bySerialSchool = Boolean(s && schoolSerials.has(s))
        const byBatchActive = Boolean(b && activeBatches.has(b))
        const byBatchSchool = Boolean(b && schoolBatches.has(b))

        if (bySerialSchool && !bySerialActive) {
          cohort = '校聘'
        } else if (bySerialActive && !bySerialSchool) {
          cohort = ''
        } else if (byBatchSchool && !byBatchActive) {
          cohort = '校聘'
        } else if (byBatchActive && !byBatchSchool) {
          cohort = ''
        } else {
          periodLabel = row.periodStart === row.periodEnd ? row.periodStart : `${row.periodStart}~${row.periodEnd}`
          ambiguousKey = `row:${row.rowIndex}:${periodLabel}:${row.itemName}:${formatMoney(row.amount)}`
          ambiguousRows.push({
            key: ambiguousKey,
            rowIndex: row.rowIndex,
            period: periodLabel,
            itemName: row.itemName,
            headcount: row.headcount,
            amount: row.amount,
            defaultCohort: 'regular'
          })
        }
      }
    }
    resolvedEntries.push({ entry, cohort, ambiguousKey, periodLabel })
  }

  const selection = arrearsOptions?.selection
  let selectionApplied = false
  if (ambiguousRows.length) {
    const token = createHash('sha256').update(JSON.stringify([
      period,
      ambiguousRows.map(row => [row.key, row.headcount, row.amount])
    ])).digest('hex')
    const decisions = selection?.token === token ? selection.decisions : undefined
    const allDecided = Boolean(
      decisions &&
      ambiguousRows.every(row => decisions[row.key] === 'regular' || decisions[row.key] === 'school')
    )
    if (allDecided && decisions) {
      selectionApplied = true
      for (const item of resolvedEntries) {
        if (!item.ambiguousKey) continue
        item.cohort = decisions[item.ambiguousKey] === 'school' ? '校聘' : ''
      }
    } else if (arrearsOptions?.requireReview) {
      throw new PayrollArrearsAttributionReviewRequired({ token, period, rows: ambiguousRows })
    }
  }

  const arrearsImportItems: Array<[string, number]> = []
  const defaultedDetails: string[] = []
  let defaultedTotal = 0

  for (const { entry, cohort, ambiguousKey, periodLabel } of resolvedEntries) {
    const { row, definition, side } = entry
    if (ambiguousKey && !selectionApplied) {
      defaultedTotal = roundMoney(defaultedTotal + row.amount)
      defaultedDetails.push(`${periodLabel} ${row.itemName}（${row.headcount}人，${formatMoney(row.amount)}元）`)
    }
    const sideLabel = side === 'personal' ? '个人' : '单位'
    arrearsImportItems.push([`${cohort}补缴${definition.label}（${sideLabel}）`, row.amount])
  }

  const arrearsWarnings = defaultedDetails.length
    ? [`往期社保共有险种补缴共 ${defaultedDetails.length} 笔（合计 ${formatMoney(defaultedTotal)} 元）无同批养老/年金对照，已默认按在职补缴处理，如含校聘人员请人工核对：${defaultedDetails.join('；')}`]
    : []

  return { currentRows, arrearsImportItems, arrearsWarnings }
}

/** Validate before any payroll recomputation or output, for both source modes. */
export async function assertPayrollOutputPersonnelScope(
  period: string,
  declarationPath: string | undefined,
  tax: TaxSummary | undefined,
  salary?: SalarySummary,
  socialSecurity?: SocialSecuritySummary,
  confirmation?: PayrollTaxConfirmation,
  arrearsOptions?: PayrollArrearsAttributionOptions,
  socialDiffConfirmation?: PayrollSocialDiffConfirmation
): Promise<PersonallyPaidPayrollTax | undefined> {
  if (!declarationPath && !tax) return
  const active = salary ? {
    headcount: new Set(salary.activePeople.map(person => person.idCard.replace(/[\s,]/g, '').toUpperCase()).filter(Boolean)).size,
    idCards: salary.activePeople.map(person => person.idCard),
    personal: { 'pension-institution': salary.active['养老保险'], annuity: salary.active['职业年金'], unemployment: salary.active['失业保险'] },
    medicalPersonalMerged: salary.active['医保大病统筹']
  } : await loadActiveSideTotals(period)
  const unit = await readTemporaryPayrollUnitContext()
  const [year, month] = period.split('-').map(Number)
  const taxPeriod = shiftYearMonth(period, -1)
  const schoolHireSalaryPeriod = resolveSchoolHireSalaryPeriod(period, unit.schoolHireSalaryPeriodMode)
  const taxLedger = unit.enabled && tax ? await readTemporaryPayrollStoredPeriod(unit.unitKey, taxPeriod) : undefined
  const taxPeople = taxLedger ? await readTemporaryPayrollLedgerRows(taxLedger.id) : []
  // 正式入口已按申报所属期验证为上月；再次核验，避免独立核对绕过期间约束。
  if (tax?.periods.length && tax.periods.some(range => range.startMonth !== taxPeriod || range.endMonth !== taxPeriod)) throw new Error(`个税所属期与${taxPeriod}校聘工资不一致`)

  // 人员存在但税额空白：必须人工核对确认按 0 元处理或返回修改原申报文件，绝不静默清零或沿用旧税。
  if (tax && tax.blankTaxRows && tax.blankTaxRows.length > 0) {
    const blankToken = createHash('sha256').update(JSON.stringify([
      taxPeriod,
      confirmation?.sourceSha256 ?? '',
      tax.blankTaxRows.map(row => [normalize(row.idCard), row.name, row.rowNumber])
    ])).digest('hex')
    const blankReview: MonthlyPayrollBlankTaxReview = {
      token: blankToken,
      period: taxPeriod,
      rows: tax.blankTaxRows.map(row => ({
        name: row.name || row.idCard || '未命名',
        idCard: row.idCard,
        rowNumber: row.rowNumber
      }))
    }
    let blankConfirmed = Boolean(confirmation && confirmation.blankTaxZeroToken === blankToken)
    if (!blankConfirmed && confirmation) {
      const { listMonthlyPayrollSourceVersions } = await import('../monthly-payroll/monthlyPayrollSources')
      const versions = await listMonthlyPayrollSourceVersions(year, month)
      const saved = versions.find(version => version.kind === 'tax' && version.status === 'current' && version.sha256 === confirmation.sourceSha256)
      blankConfirmed = saved?.summary.blankTaxZeroToken === blankToken
    }
    if (!blankConfirmed) throw new PayrollBlankTaxReviewRequired(blankReview)
    const confirmedBlankRows = tax.blankTaxRows.map(row => ({ ...row, taxAmount: 0 }))
    tax.rows = [...tax.rows, ...confirmedBlankRows]
    tax.blankTaxRows = []
    if (confirmation) {
      confirmation.onBlankTaxConfirmed?.({ ...blankReview, sourceSha256: confirmation.sourceSha256 })
    }
  }

  const confirmedActiveAliases = tax
    ? await readConfirmedIdentityAliasMap('在职工资').catch((error) => {
        if (error instanceof Error && /Cannot read properties of undefined|getName|no such table/i.test(error.message)) {
          return new Map<string, string>()
        }
        throw error
      })
    : new Map<string, string>()
  const activeAliasIndex = buildIdentityAliasIndex(confirmedActiveAliases)
  const regularIds = new Set(active.idCards.map(normalize).filter(Boolean))
  const schoolIds = new Set(taxPeople.map(row => normalize(row.idCard)).filter(Boolean))
  const candidates = confirmation ? (tax?.rows ?? []).filter(row => {
    const id = resolveConfirmedAliasToTargetSet(row.idCard, regularIds, activeAliasIndex, '个税人员归属核对')
    return id && !regularIds.has(id) && !schoolIds.has(id) && Number.isFinite(row.taxAmount) && row.taxAmount > 0
  }) : []
  const candidateSet = new Set(candidates)
  // 暂用零额核对完整名单，保留重复证件、校聘已扣金额等校验。
  const checkedTax = tax && candidates.length ? {
    ...tax,
    rows: tax.rows.map(row => candidateSet.has(row) ? { ...row, taxAmount: 0 } : row)
  } : tax
  const split = checkedTax ? classifyPayrollTax(checkedTax, active.idCards, taxPeople, taxPeriod, confirmedActiveAliases) : undefined
  let personallyPaid: PersonallyPaidPayrollTax | undefined
  if (confirmation && candidates.length) {
    const token = createHash('sha256').update(JSON.stringify([
      taxPeriod,
      confirmation.sourceSha256,
      candidates.map(row => [normalize(row.idCard), row.taxAmount, row.rowNumber])
    ])).digest('hex')
    const rows = candidates.map(row => ({ name: row.name, rowNumber: row.rowNumber, amount: row.taxAmount }))
    const review = { token, period: taxPeriod, rows }
    if (confirmation.token !== token) {
      const { listMonthlyPayrollSourceVersions } = await import('../monthly-payroll/monthlyPayrollSources')
      const versions = await listMonthlyPayrollSourceVersions(year, month)
      const saved = versions.find(version => version.kind === 'tax' && version.status === 'current' && version.sha256 === confirmation.sourceSha256)
      if (saved?.summary.personallyPaidTaxToken !== token) throw new PayrollPersonalTaxReviewRequired(review)
    }
    personallyPaid = {
      ...review,
      sourceSha256: confirmation.sourceSha256,
      total: roundMoney(candidates.reduce((sum, row) => sum + row.taxAmount, 0))
    }
    const candidateIds = new Set(candidates.map(row => normalize(row.idCard)))
    if (split) split.unmatched = split.unmatched.filter(row => !candidateIds.has(normalize(row.idCard)))
  }
  const schoolTax = roundMoney(split?.school.reduce((sum, row) => sum + row.taxAmount, 0) ?? 0)
  let scopedSocial: SocialSecuritySummary | undefined
  if (declarationPath) {
    const parsed = await parseDeclarationWorkbook(declarationPath)
    const { currentRows, arrearsImportItems, arrearsWarnings } = partitionDeclarationArrears(parsed.rows, period, unit.enabled, arrearsOptions)
    const insuranceLedger = unit.enabled ? await readTemporaryPayrollStoredPeriod(unit.unitKey, schoolHireSalaryPeriod) : undefined
    const insurancePeople = insuranceLedger ? await readTemporaryPayrollLedgerRows(insuranceLedger.id) : []
    if (unit.enabled && !insurancePeople.length) {
      // 先展示本期在职与申报的具体差异，不能拿上月工资替代本期保险。
      try { allocateCurrentInsurance(currentRows, period, active, [], schoolTax) }
      catch (error) {
        throw new Error(`${error instanceof Error ? error.message : String(error)}\n${schoolHireSalaryPeriod}校聘工资台账未保存，不能取得本期校聘保险金额。`)
      }
    }
    try {
      scopedSocial = allocateCurrentInsurance(currentRows, period, active, insurancePeople, schoolTax, {
        collectActiveDiffs: Boolean(socialDiffConfirmation)
      })
    } catch (error) {
      if (!(error instanceof SocialActiveDiffPendingError) || !socialDiffConfirmation) throw error
      const token = createHash('sha256').update(JSON.stringify([
        period,
        socialDiffConfirmation.sourceSha256,
        error.diffs
      ])).digest('hex')
      const review: MonthlyPayrollSocialDiffReview = { token, period, items: error.diffs }
      if (socialDiffConfirmation.token !== token) {
        const { listMonthlyPayrollSourceVersions } = await import('../monthly-payroll/monthlyPayrollSources')
        const versions = await listMonthlyPayrollSourceVersions(year, month)
        const saved = versions.find(version => version.kind === 'social' && version.status === 'current' && version.sha256 === socialDiffConfirmation.sourceSha256)
        if (saved?.summary.socialActiveDiffToken !== token) throw new PayrollSocialDiffReviewRequired(review)
      }
      scopedSocial = allocateCurrentInsurance(currentRows, period, active, insurancePeople, schoolTax, { allowActiveDiff: true })
      socialDiffConfirmation.onConfirmed?.({ ...review, sourceSha256: socialDiffConfirmation.sourceSha256 })
    }
    scopedSocial.arrearsImportItems = arrearsImportItems
    if (arrearsWarnings.length) scopedSocial.arrearsWarnings = arrearsWarnings
    const hasSchoolArrears = arrearsImportItems.some(([label, amount]) => label.startsWith('校聘') && amount !== 0)
    if ((schoolTax || hasSchoolArrears) && !scopedSocial.schoolHire) scopedSocial.schoolHire = { byItem: {}, regularByItem: { ...scopedSocial.byItem }, personal: 0, employer: 0, tax: schoolTax }
    const schoolArrearsTotal = roundMoney(arrearsImportItems.filter(([label]) => label.startsWith('校聘')).reduce((sum, [, amount]) => sum + amount, 0))
    if (scopedSocial.schoolHire && scopedSocial.schoolHire.personal + scopedSocial.schoolHire.employer + schoolTax + schoolArrearsTotal !== 0 && unit.unitName !== '沭阳塘沟高级中学') throw new Error('本单位缺少经确认的校聘保险/个税凭证编码，已停止生成')
  }
  // 全部验证通过才把内存输入换成核验结果，不写工资台账或覆盖原始文件。
  if (tax && split) {
    // 原文件留作申报依据，报账金额只包含学校应缴部分。
    if (personallyPaid) {
      tax.rows = tax.rows.filter(row => !candidateSet.has(row))
      tax.totalTax = roundMoney(tax.totalTax - personallyPaid.total)
    }
    tax.schoolHireTax = schoolTax
    tax.personnelScope = split
  }
  if (socialSecurity && scopedSocial) Object.assign(socialSecurity, scopedSocial)
  return personallyPaid
}
