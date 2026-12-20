import {
  SALARY_BRIEF_FIELDS,
  matchSalaryBrief,
  type SalaryBriefLocalPerson,
  type SalaryBriefRecord
} from './salaryBrief'
import type { ParsedRosterEntry, ParsedRosterFile, PayFieldKey, RosterType } from './salaryRosterParser'

export type CalculationMode = 'history_exact' | 'mixed_fallback' | 'estimate_only'
export type EnginePreference = 'auto' | 'force_estimate'

export const CORE_PAY_FIELDS: readonly PayFieldKey[] = ['岗位工资', '薪级工资', '岗位津贴', '生活补贴'] as const
export const ALL_PAY_FIELDS: readonly PayFieldKey[] = ['岗位工资', '薪级工资', '岗位津贴', '生活补贴', '教护津贴'] as const

export interface BackpaySegment {
  segmentId: string
  field: PayFieldKey
  source: 'roster' | 'brief_inferred' | 'manual'
  rosterType?: RosterType
  sourceFileName?: string
  effectiveYm: string
  beforeAmount: number
  afterAmount: number
  monthlyDelta: number
  monthsCount: number
  backpayAmount: number
  isEstimated: boolean
  missingHistoryMonths: string[]
  linkedGroupId?: string
  overrideMonths?: number
  overrideAmount?: number
}

export interface MonthlyAuditCell {
  ym: string
  source: 'history' | 'estimated' | 'absent'
  actual: Partial<Record<PayFieldKey, number>>
  target: Partial<Record<PayFieldKey, number>>
  deltaByField: Partial<Record<PayFieldKey, number>>
  deltaTotal: number
}

export interface StandardFieldDiff {
  before: number
  after: number
  delta: number
}

export interface PersonAdjustmentPreview {
  personKey: string
  idCard: string
  personCode: string
  name: string
  rank: string
  salaryType: string
  deptOrder: number
  /** 《工资相关数据简表》行号（用于按简表顺序排列导出表格）。 */
  briefRowNumber?: number
  workStartYm: string
  appointmentYm: string
  remark: string
  status: 'active' | 'departed_or_inactive' | 'unmatched'
  calcMode: CalculationMode
  rosterVerified: boolean
  manualAdjusted: boolean
  isProbationConversion: boolean
  hasDualAllowanceWarning: boolean
  warnings: string[]
  missingHistoryMonths: string[]
  standardDiff: Partial<Record<PayFieldKey, StandardFieldDiff>>
  /** 变动前各项标准（保留未变动项原标准，用于 20 列变动明细表）。 */
  beforeAmounts?: Partial<Record<PayFieldKey, number>>
  /** 变动后各项标准（保留未变动项原标准，用于 20 列变动明细表）。 */
  afterAmounts?: Partial<Record<PayFieldKey, number>>
  currentBasicBackpay: number
  segments: BackpaySegment[]
  totalBackpay: number
  monthlyBreakdown: MonthlyAuditCell[]
  selectedForApply: boolean
  /** 仅在职人员有值，用于展示简表未匹配的候选。 */
  rowId?: number
}

export interface ManualOverrideSegmentPatch {
  segmentId?: string
  field: PayFieldKey
  effectiveYm: string
  beforeAmount?: number
  afterAmount?: number
  monthlyDelta: number
  overrideMonths?: number
  overrideAmount?: number
  linkedGroupId?: string
}

export interface ManualOverridePatch {
  personKey: string
  segments?: ManualOverrideSegmentPatch[]
  selectedForApply?: boolean
}

export interface BackpayActivePerson extends SalaryBriefLocalPerson {
  deptOrder: number
  salaryType: string
  basicBackpay: number
  rowId?: number
}

export interface HistoryPersonMonthRecord {
  ym: string
  idCard: string
  name: string
  amounts: Partial<Record<PayFieldKey, number>>
}

export interface HistorySalaryRangeData {
  startYm: string
  endYm: string
  availableMonths: string[]
  missingMonths: string[]
  recordsByMonth: Record<string, HistoryPersonMonthRecord[]>
}

export interface BackpayCalculationInput {
  adjustmentYear: number
  cashOutYm: string
  defaultPromotionEffectiveYm?: string
  enginePreference: EnginePreference
  briefRecords: SalaryBriefRecord[]
  briefHasTeachingAllowanceColumn?: boolean
  activePeople: BackpayActivePerson[]
  assignments?: Record<string, string>
  rosters?: ParsedRosterFile[]
  historyRange?: HistorySalaryRangeData
  overrides?: ManualOverridePatch[]
}

export interface BackpayWindowReadiness {
  startYm: string
  endYm: string
  months: Array<{
    ym: string
    available: boolean
  }>
  missingMonths: string[]
}

export interface BackpayCalculationSummary {
  activeChangedCount: number
  isolatedCount: number
  estimatedCount: number
  warningCount: number
  probationCount: number
  monthlyNetDeltaByField: Record<PayFieldKey, number>
  monthlyNetDeltaTotal: number
  positiveBackpayTotal: number
  negativeBackpayTotal: number
  netBackpayTotal: number
}

export interface BackpayCalculationOutput {
  adjustmentYear: number
  cashOutYm: string
  defaultPromotionEffectiveYm: string
  enginePreference: EnginePreference
  effectiveCalcMode: CalculationMode
  windowReadiness: BackpayWindowReadiness
  activeItems: PersonAdjustmentPreview[]
  isolatedItems: PersonAdjustmentPreview[]
  unmatchedBrief: Array<{
    personCode: string
    name: string
    rank: string
    reason: string
    candidates: Array<{ idCard: string; name: string }>
  }>
  localOnly: Array<{ idCard: string; name: string }>
  summary: BackpayCalculationSummary
  warnings: string[]
}

// ---------------------------------------------------------------------------
// 年月工具函数（纯函数）
// ---------------------------------------------------------------------------

export function isValidYm(ym: string): boolean {
  const match = /^(\d{4})-(\d{2})$/.exec(String(ym ?? '').trim())
  if (!match) return false
  const year = Number(match[1])
  const month = Number(match[2])
  return year >= 1900 && year <= 2199 && month >= 1 && month <= 12
}

export function compareYm(left: string, right: string): number {
  return left.localeCompare(right)
}

export function prevMonth(ym: string): string {
  if (!isValidYm(ym)) throw new Error(`无效年月格式：${ym}`)
  const [y, m] = ym.split('-').map(Number)
  if (m === 1) return `${y - 1}-12`
  return `${y}-${String(m - 1).padStart(2, '0')}`
}

export function nextMonth(ym: string): string {
  if (!isValidYm(ym)) throw new Error(`无效年月格式：${ym}`)
  const [y, m] = ym.split('-').map(Number)
  if (m === 12) return `${y + 1}-01`
  return `${y}-${String(m + 1).padStart(2, '0')}`
}

export function enumerateMonthsInclusive(startYm: string, endYm: string): string[] {
  if (!isValidYm(startYm) || !isValidYm(endYm)) return []
  if (compareYm(startYm, endYm) > 0) return []
  const months: string[] = []
  let current = startYm
  let guard = 0
  while (compareYm(current, endYm) <= 0 && guard < 240) {
    months.push(current)
    current = nextMonth(current)
    guard += 1
  }
  return months
}

export function getBackpayWindowMonths(effectiveYm: string, cashOutYm: string): string[] {
  if (!isValidYm(effectiveYm) || !isValidYm(cashOutYm)) return []
  if (compareYm(effectiveYm, cashOutYm) >= 0) return []
  return enumerateMonthsInclusive(effectiveYm, prevMonth(cashOutYm))
}

export function formatMissingMonthsRange(months: string[]): string {
  if (!months.length) return ''
  const sorted = [...new Set(months)].sort(compareYm)
  if (sorted.length <= 2) return sorted.join('、')
  const ranges: string[] = []
  let rangeStart = sorted[0]
  let rangeEnd = sorted[0]
  for (let i = 1; i < sorted.length; i += 1) {
    if (nextMonth(rangeEnd) === sorted[i]) {
      rangeEnd = sorted[i]
    } else {
      ranges.push(rangeStart === rangeEnd ? rangeStart : `${rangeStart}..${rangeEnd}`)
      rangeStart = sorted[i]
      rangeEnd = sorted[i]
    }
  }
  ranges.push(rangeStart === rangeEnd ? rangeStart : `${rangeStart}..${rangeEnd}`)
  return ranges.join('、')
}

// ---------------------------------------------------------------------------
// 核心测算引擎
// ---------------------------------------------------------------------------

export function calculateAnnualAdjustmentBackpay(input: BackpayCalculationInput): BackpayCalculationOutput {
  if (!isValidYm(input.cashOutYm)) {
    throw new Error(`无效的兑现月份：${input.cashOutYm}，请使用 YYYY-MM 格式`)
  }
  const adjustmentYear = Number.isInteger(input.adjustmentYear) ? input.adjustmentYear : Number(input.cashOutYm.slice(0, 4))
  const defaultPromotionEffectiveYm = isValidYm(input.defaultPromotionEffectiveYm ?? '')
    ? String(input.defaultPromotionEffectiveYm)
    : `${adjustmentYear}-01`
  const cashOutYm = input.cashOutYm
  const endWindowYm = prevMonth(cashOutYm)
  const enginePreference: EnginePreference = input.enginePreference ?? 'auto'
  const rosters = input.rosters ?? []
  const warnings: string[] = []

  for (const roster of rosters) {
    if (!roster.approvalCheck.passed) {
      warnings.push(`花名册「${roster.sourceFileName}」审批意见闭环核对异常：${roster.approvalCheck.warnings.join('；')}`)
    }
  }

  // 1. 简表与在职工资匹配
  const match = matchSalaryBrief({
    records: input.briefRecords,
    active: input.activePeople,
    assignments: input.assignments ?? {}
  })

  const activeByIdCard = new Map(input.activePeople.map((person) => [person.idCard, person]))
  const activeByName = new Map<string, BackpayActivePerson[]>()
  for (const person of input.activePeople) {
    const list = activeByName.get(person.name) ?? []
    list.push(person)
    activeByName.set(person.name, list)
  }

  const matchedByPersonCode = new Map<string, { record: SalaryBriefRecord; person: BackpayActivePerson }>()
  const matchedByIdCard = new Map<string, { record: SalaryBriefRecord; person: BackpayActivePerson }>()
  for (const m of match.matches) {
    const activePerson = activeByIdCard.get(m.person.idCard)
    if (!activePerson) continue
    matchedByPersonCode.set(m.record.personCode, { record: m.record, person: activePerson })
    matchedByIdCard.set(activePerson.idCard, { record: m.record, person: activePerson })
  }

  // 2. 历史库索引（支持按 idCard 和按 name 快速检索）
  const historyRange = input.historyRange
  const availableMonths = [...(historyRange?.availableMonths ?? [])].filter(isValidYm).sort(compareYm)
  const availableMonthSet = new Set(availableMonths)
  const historyByMonthAndId = new Map<string, Map<string, HistoryPersonMonthRecord>>()
  const historyByMonthAndName = new Map<string, Map<string, HistoryPersonMonthRecord[]>>()
  const historyNamesSet = new Set<string>()
  const historyIdCardsByName = new Map<string, Set<string>>()

  for (const [ym, rows] of Object.entries(historyRange?.recordsByMonth ?? {})) {
    const idMap = new Map<string, HistoryPersonMonthRecord>()
    const nameMap = new Map<string, HistoryPersonMonthRecord[]>()
    for (const row of rows) {
      const id = normalizeIdCard(row.idCard)
      const cleanName = normalizeName(row.name)
      if (id) idMap.set(id, row)
      if (cleanName) {
        historyNamesSet.add(cleanName)
        const list = nameMap.get(cleanName) ?? []
        list.push(row)
        nameMap.set(cleanName, list)
        if (id) {
          const ids = historyIdCardsByName.get(cleanName) ?? new Set<string>()
          ids.add(id)
          historyIdCardsByName.set(cleanName, ids)
        }
      }
    }
    historyByMonthAndId.set(ym, idMap)
    historyByMonthAndName.set(ym, nameMap)
  }

  // 3. 将花名册记录按优先级匹配到在职人员（人员编号 → 姓名+工作时间 → 唯一姓名），其余转入非在职/未匹配
  const rosterEntriesByIdCard = new Map<string, ParsedRosterEntry[]>()
  const isolatedRosterGroups = new Map<string, { name: string; personCode: string; workStartYm: string; entries: ParsedRosterEntry[] }>()

  for (const roster of rosters) {
    for (const entry of roster.entries) {
      let targetIdCard: string | null = null

      // 优先级 1：人员编号精确匹配简表
      if (entry.personCode && matchedByPersonCode.has(entry.personCode)) {
        targetIdCard = matchedByPersonCode.get(entry.personCode)!.person.idCard
      }

      // 优先级 2：姓名 + 工作时间匹配简表/在职
      if (!targetIdCard) {
        const sameNameActive = activeByName.get(entry.name) ?? []
        if (sameNameActive.length === 1) {
          targetIdCard = sameNameActive[0].idCard
        } else if (sameNameActive.length > 1 && entry.workStartYm) {
          const disambiguated = sameNameActive.filter((p) => {
            const brief = matchedByIdCard.get(p.idCard)?.record
            const ws = brief?.workStartYm || p.workStartYm || ''
            return ws === entry.workStartYm
          })
          if (disambiguated.length === 1) {
            targetIdCard = disambiguated[0].idCard
          }
        }
      }

      if (targetIdCard) {
        const list = rosterEntriesByIdCard.get(targetIdCard) ?? []
        list.push(entry)
        rosterEntriesByIdCard.set(targetIdCard, list)
      } else {
        const key = entry.personCode ? `roster:${entry.personCode}` : `roster-name:${entry.name}:${entry.workStartYm ?? ''}`
        const group = isolatedRosterGroups.get(key) ?? {
          name: entry.name,
          personCode: entry.personCode,
          workStartYm: entry.workStartYm ?? '',
          entries: []
        }
        group.entries.push(entry)
        isolatedRosterGroups.set(key, group)
      }
    }
  }

  const overrideByKey = new Map((input.overrides ?? []).map((patch) => [patch.personKey, patch]))

  // 判断本单位是否在当期在职表或历史工资库中实际发放「教护津贴」（如高中无此项，避免因花名册带 +7 误补）
  const unitHasTeachingAllowance =
    input.activePeople.some((p) => Math.abs(p.amounts['教护津贴'] ?? 0) > 0.005) ||
    Object.values(input.historyRange?.recordsByMonth ?? {}).some((records) =>
      records.some((r) => Math.abs(r.amounts['教护津贴'] ?? 0) > 0.005)
    )

  // 4. 逐个处理在职人员（来自简表匹配或花名册直接匹配到在职）
  const activeCandidateIds = new Set<string>([...matchedByIdCard.keys(), ...rosterEntriesByIdCard.keys()])
  const activeItems: PersonAdjustmentPreview[] = []
  const abnormalActiveIsolated: PersonAdjustmentPreview[] = []

  const lookupHistoryRecord = (ym: string, idCard: string, name: string): HistoryPersonMonthRecord | null => {
    const id = normalizeIdCard(idCard)
    if (id) {
      const hit = historyByMonthAndId.get(ym)?.get(id)
      if (hit) return hit
    }
    const cleanName = normalizeName(name)
    if (cleanName) {
      const list = historyByMonthAndName.get(ym)?.get(cleanName) ?? []
      if (list.length === 1) return list[0]
    }
    return null
  }

  const findEarliestHistoryAmounts = (idCard: string, name: string): Partial<Record<PayFieldKey, number>> => {
    for (const ym of availableMonths) {
      const rec = lookupHistoryRecord(ym, idCard, name)
      if (rec) return rec.amounts
    }
    return {}
  }

  const findEarliestHistoryMonthHigherThan = (
    idCard: string,
    name: string,
    field: PayFieldKey,
    targetValue: number,
    fallbackYm: string
  ): string => {
    for (const ym of availableMonths) {
      if (compareYm(ym, cashOutYm) >= 0) break
      const rec = lookupHistoryRecord(ym, idCard, name)
      if (!rec) continue
      const actual = round2(rec.amounts[field] ?? 0)
      if (actual > targetValue + 0.005) return ym
    }
    return fallbackYm
  }

  for (const idCard of activeCandidateIds) {
    const activePerson = activeByIdCard.get(idCard)
    if (!activePerson) continue
    const briefMatch = matchedByIdCard.get(idCard)
    const briefRecord = briefMatch?.record
    const personRosterEntries = (rosterEntriesByIdCard.get(idCard) ?? []).slice().sort((a, b) => compareYm(a.effectiveYm, b.effectiveYm))

    const personKey = idCard
    const itemWarnings: string[] = []
    if (briefRecord?.remark) {
      itemWarnings.push(`简表备注：${briefRecord.remark}`)
    }

    const activeLocalAmounts = extractPayAmounts(activePerson.amounts)
    const briefTargetAmounts = briefRecord
      ? extractBriefTargetAmounts(briefRecord, activeLocalAmounts, Boolean(input.briefHasTeachingAllowanceColumn))
      : computeTargetFromRosters(activeLocalAmounts, personRosterEntries)

    const standardDiff: Partial<Record<PayFieldKey, StandardFieldDiff>> = {}
    const fieldsToCheck: PayFieldKey[] =
      unitHasTeachingAllowance || Math.abs(activeLocalAmounts['教护津贴'] ?? 0) > 0.005
        ? [...ALL_PAY_FIELDS]
        : [...CORE_PAY_FIELDS]

    let hasAnyDiff = false
    for (const field of fieldsToCheck) {
      const before = round2(activeLocalAmounts[field] ?? 0)
      const after = round2(briefTargetAmounts[field] ?? before)
      const delta = round2(after - before)
      if (Math.abs(delta) > 0.005) {
        hasAnyDiff = true
        standardDiff[field] = { before, after, delta }
      }
    }

    const hasRosterEntries = personRosterEntries.length > 0
    if (!hasAnyDiff && !hasRosterEntries) continue

    let rosterVerified = false
    let isProbationConversion = false
    let hasDualAllowanceWarning = false
    let rawSegments: BackpaySegment[] = []
    const rosterBeforeByField: Partial<Record<PayFieldKey, number>> = {}
    const rosterAfterByField: Partial<Record<PayFieldKey, number>> = {}

    if (hasRosterEntries) {
      // 路径 A：已上传花名册（高精度自动拆段）
      let segIndex = 0
      const rosterDeltaByField: Partial<Record<PayFieldKey, number>> = {}
      for (const entry of personRosterEntries) {
        const effYm = isValidYm(entry.effectiveYm) ? entry.effectiveYm : defaultPromotionEffectiveYm
        for (const field of fieldsToCheck) {
          const bVal = round2(entry.before[field] ?? 0)
          const aVal = round2(entry.after[field] ?? 0)
          const delta = round2(aVal - bVal)
          if (Math.abs(delta) <= 0.005) continue
          if (rosterBeforeByField[field] === undefined) rosterBeforeByField[field] = bVal
          rosterAfterByField[field] = aVal
          segIndex += 1
          rosterDeltaByField[field] = round2((rosterDeltaByField[field] ?? 0) + delta)
          rawSegments.push({
            segmentId: `${personKey}:${field}:roster:${segIndex}`,
            field,
            source: 'roster',
            rosterType: entry.rosterType,
            sourceFileName: entry.sourceFileName,
            effectiveYm: effYm,
            beforeAmount: bVal,
            afterAmount: aVal,
            monthlyDelta: delta,
            monthsCount: 0,
            backpayAmount: 0,
            isEstimated: false,
            missingHistoryMonths: []
          })
        }
      }

      // 与简表目标值交叉核对：
      // 必须用「简表目标值」对比「花名册变动后最终值」，严禁拿「简表 - 当期在职」去减花名册，
      // 否则在职表已提前更新为新标准（如 12 月发完后复算/测试）时会生成反向负分段抵消花名册。
      let hasUnexplainedDiff = false
      if (briefRecord) {
        for (const field of fieldsToCheck) {
          const hasRosterField = rosterAfterByField[field] !== undefined
          const briefTarget = round2(
            briefTargetAmounts[field] ?? (hasRosterField ? rosterAfterByField[field]! : activeLocalAmounts[field] ?? 0)
          )
          const expectedAfter = hasRosterField
            ? round2(rosterAfterByField[field]!)
            : round2(activeLocalAmounts[field] ?? 0)
          const remainder = round2(briefTarget - expectedAfter)
          if (Math.abs(remainder) > 0.01) {
            hasUnexplainedDiff = true
            segIndex += 1
            rawSegments.push({
              segmentId: `${personKey}:${field}:remainder:${segIndex}`,
              field,
              source: 'brief_inferred',
              effectiveYm: defaultPromotionEffectiveYm,
              beforeAmount: expectedAfter,
              afterAmount: briefTarget,
              monthlyDelta: remainder,
              monthsCount: 0,
              backpayAmount: 0,
              isEstimated: false,
              missingHistoryMonths: []
            })
            itemWarnings.push(
              `${field} 简表目标值（${briefTarget.toFixed(2)}）与花名册变动后标准（${expectedAfter.toFixed(2)}）存在未解释差额 ${remainder > 0 ? '+' : ''}${remainder.toFixed(2)} 元，请核对是否漏传花名册`
            )
          }
        }
      }

      // 识别见习/试用期转正（即使有花名册也识别：岗位工资降、薪级工资升，或花名册类型为 new_hire_grade）
      const postDiffVal = round2((rosterAfterByField['岗位工资'] ?? 0) - (rosterBeforeByField['岗位工资'] ?? 0))
      const scaleDiffVal = round2((rosterAfterByField['薪级工资'] ?? 0) - (rosterBeforeByField['薪级工资'] ?? 0))
      if (
        personRosterEntries.some((e) => e.rosterType === 'new_hire_grade') ||
        (postDiffVal < -0.005 && scaleDiffVal > 0.005)
      ) {
        isProbationConversion = true
      }

      // 花名册场景下补全 standardDiff（以花名册变动前为 before、简表目标或花名册变动后为 after），
      // 保证在职表已更新后复算时，standardDiff 与 20 列变动明细表依然完整准确。
      for (const field of fieldsToCheck) {
        if (rosterBeforeByField[field] !== undefined) {
          const bVal = round2(rosterBeforeByField[field]!)
          const aVal = round2(briefRecord ? (briefTargetAmounts[field] ?? rosterAfterByField[field]!) : rosterAfterByField[field]!)
          const delta = round2(aVal - bVal)
          if (Math.abs(delta) > 0.005) {
            standardDiff[field] = { before: bVal, after: aVal, delta }
          }
        }
      }
      rosterVerified = !hasUnexplainedDiff
    } else {
      // 路径 B：未上传花名册（简表 + 历史 + 智能推定）
      const postDelta = round2(standardDiff['岗位工资']?.delta ?? 0)
      const scaleDelta = round2(standardDiff['薪级工资']?.delta ?? 0)
      const allowanceDelta = round2(standardDiff['岗位津贴']?.delta ?? 0)
      const appointmentYm = briefRecord?.appointmentYm ?? ''

      const titleEffectiveYm = isValidYm(appointmentYm) ? nextMonth(appointmentYm) : defaultPromotionEffectiveYm

      if (postDelta < -0.005 && scaleDelta > 0.005) {
        // 见习/试用期转正联动组
        isProbationConversion = true
        const probationYm = isValidYm(appointmentYm) ? appointmentYm : defaultPromotionEffectiveYm
        const linkedGroupId = `probation:${personKey}`
        itemWarnings.push(`见习转正联动：岗位工资降、薪级工资升，四项已联动起薪月 ${probationYm}，请核对是否改次月`)
        for (const field of fieldsToCheck) {
          const diff = standardDiff[field]
          if (!diff) continue
          rawSegments.push({
            segmentId: `${personKey}:${field}:brief:1`,
            field,
            source: 'brief_inferred',
            effectiveYm: probationYm,
            beforeAmount: diff.before,
            afterAmount: diff.after,
            monthlyDelta: diff.delta,
            monthsCount: 0,
            backpayAmount: 0,
            isEstimated: false,
            missingHistoryMonths: [],
            linkedGroupId
          })
        }
      } else {
        if (postDelta > 0.005 && scaleDelta > 0.005 && allowanceDelta > 0.005) {
          hasDualAllowanceWarning = true
          itemWarnings.push('双重津贴待确认：岗位工资与薪级工资同时上升且岗位津贴增加，建议使用「拆分为两段」拆开晋级段与职称段')
        }
        let hasNegativeWarning = false
        for (const field of fieldsToCheck) {
          const diff = standardDiff[field]
          if (!diff) continue
          let effYm = defaultPromotionEffectiveYm
          if (diff.delta < -0.005) {
            hasNegativeWarning = true
            effYm = findEarliestHistoryMonthHigherThan(idCard, activePerson.name, field, diff.after, defaultPromotionEffectiveYm)
          } else if (field === '岗位工资' && postDelta > 0.005) {
            effYm = titleEffectiveYm
          } else if (field === '岗位津贴' && postDelta > 0.005) {
            effYm = titleEffectiveYm
          }
          rawSegments.push({
            segmentId: `${personKey}:${field}:brief:1`,
            field,
            source: 'brief_inferred',
            effectiveYm: effYm,
            beforeAmount: diff.before,
            afterAmount: diff.after,
            monthlyDelta: diff.delta,
            monthsCount: 0,
            backpayAmount: 0,
            isEstimated: false,
            missingHistoryMonths: []
          })
        }
        if (hasNegativeWarning) {
          itemWarnings.push('存在负差额（多发/错档补扣），请确认是补扣多发还是简表尚未更新')
        }
      }
    }

    // 应用手动覆盖补丁
    const patch = overrideByKey.get(personKey)
    let manualAdjusted = false
    if (patch?.segments) {
      manualAdjusted = true
      rawSegments = patch.segments.map((seg, idx) => {
        const diff = standardDiff[seg.field]
        return {
          segmentId: seg.segmentId || `${personKey}:${seg.field}:manual:${idx + 1}`,
          field: seg.field,
          source: 'manual',
          effectiveYm: isValidYm(seg.effectiveYm) ? seg.effectiveYm : defaultPromotionEffectiveYm,
          beforeAmount: round2(seg.beforeAmount ?? diff?.before ?? 0),
          afterAmount: round2(seg.afterAmount ?? diff?.after ?? round2((diff?.before ?? 0) + seg.monthlyDelta)),
          monthlyDelta: round2(seg.monthlyDelta),
          monthsCount: 0,
          backpayAmount: 0,
          isEstimated: false,
          missingHistoryMonths: [],
          ...(seg.linkedGroupId ? { linkedGroupId: seg.linkedGroupId } : {}),
          ...(seg.overrideMonths !== undefined ? { overrideMonths: seg.overrideMonths } : {}),
          ...(seg.overrideAmount !== undefined ? { overrideAmount: round2(seg.overrideAmount) } : {})
        }
      })
    }

    // 双引擎逐月计算
    const computed = computeSegmentsWithDualEngine({
      idCard,
      name: activePerson.name,
      workStartYm: briefRecord?.workStartYm || activePerson.workStartYm || '',
      cashOutYm,
      enginePreference,
      availableMonthSet,
      localAmounts: activeLocalAmounts,
      targetAmounts: briefTargetAmounts,
      segments: rawSegments,
      lookupHistoryRecord,
      earliestHistoryAmounts: findEarliestHistoryAmounts(idCard, activePerson.name)
    })

    if (computed.missingHistoryMonths.length > 0) {
      itemWarnings.push(
        `[降级估算·缺${computed.missingHistoryMonths.length}个月]（缺失历史月份：${formatMissingMonthsRange(computed.missingHistoryMonths)}），请核对实发基数`
      )
    }

    // 若某字段的所有分段起薪月均晚于兑现月（如 2026.12 任职 → 2027-01 起薪，兑现月为 2026-12），
    // 则该字段在兑现月当月尚未生效：保持变动前原值，不计入当月月增减额与变动总额。
    const effectiveStandardDiff: Partial<Record<PayFieldKey, StandardFieldDiff>> = {}
    const beforeAmounts: Partial<Record<PayFieldKey, number>> = {}
    const afterAmounts: Partial<Record<PayFieldKey, number>> = {}
    for (const field of ALL_PAY_FIELDS) {
      const bVal = round2(
        standardDiff[field]?.before ?? rosterBeforeByField[field] ?? activeLocalAmounts[field] ?? 0
      )
      const fullAfter = round2(
        standardDiff[field]?.after ??
          (briefRecord ? briefTargetAmounts[field] : rosterAfterByField[field]) ??
          activeLocalAmounts[field] ??
          0
      )
      const fieldSegs = computed.segments.filter((s) => s.field === field)
      const activeSegsInCashOut = fieldSegs.filter(
        (s) => !isValidYm(s.effectiveYm) || compareYm(s.effectiveYm, cashOutYm) <= 0
      )
      const hasOnlyFutureSegs = fieldSegs.length > 0 && activeSegsInCashOut.length === 0
      let effAfter = fullAfter
      if (hasOnlyFutureSegs) {
        effAfter = bVal
      } else if (fieldSegs.length > activeSegsInCashOut.length && activeSegsInCashOut.length > 0) {
        effAfter = round2(bVal + activeSegsInCashOut.reduce((acc, s) => acc + s.monthlyDelta, 0))
      }
      beforeAmounts[field] = bVal
      afterAmounts[field] = effAfter
      const effDelta = round2(effAfter - bVal)
      if (Math.abs(effDelta) > 0.005) {
        effectiveStandardDiff[field] = { before: bVal, after: effAfter, delta: effDelta }
      }
    }

    const effectiveSegments = computed.segments.filter(
      (s) => !isValidYm(s.effectiveYm) || compareYm(s.effectiveYm, cashOutYm) <= 0
    )

    const hasAbnormalUnverifiedStructure =
      !rosterVerified &&
      effectiveSegments.some(
        (seg) =>
          seg.monthsCount < -0.01 ||
          seg.monthsCount > 24.01 ||
          Math.abs(seg.monthsCount - Math.round(seg.monthsCount)) > 0.01
      )

    const hasUnverifiedNegativeOrZeroing =
      !rosterVerified &&
      !isProbationConversion &&
      Object.values(effectiveStandardDiff).some((d) => d && (d.delta < -0.005 || (d.after === 0 && d.before !== 0)))

    const defaultSelected = !hasUnverifiedNegativeOrZeroing && !hasAbnormalUnverifiedStructure

    const personPreview: PersonAdjustmentPreview = {
      personKey,
      idCard,
      personCode: briefRecord?.personCode || personRosterEntries[0]?.personCode || '',
      name: activePerson.name,
      rank: briefRecord?.rank || '',
      salaryType: activePerson.salaryType || '事业',
      deptOrder: activePerson.deptOrder,
      ...(briefRecord?.rowNumber !== undefined ? { briefRowNumber: briefRecord.rowNumber } : {}),
      workStartYm: briefRecord?.workStartYm || activePerson.workStartYm || '',
      appointmentYm: briefRecord?.appointmentYm || '',
      remark: briefRecord?.remark || '',
      status: hasAbnormalUnverifiedStructure ? 'departed_or_inactive' : 'active',
      calcMode: computed.calcMode,
      rosterVerified,
      manualAdjusted,
      isProbationConversion,
      hasDualAllowanceWarning: hasDualAllowanceWarning && !manualAdjusted,
      warnings: hasAbnormalUnverifiedStructure
        ? [...itemWarnings, '工资结构异常（反算月数出现负数或非整数），已自动隔离至 Sheet 2 单独核定，不纳入统发表与补发工资']
        : itemWarnings,
      missingHistoryMonths: computed.missingHistoryMonths,
      standardDiff: effectiveStandardDiff,
      beforeAmounts,
      afterAmounts,
      currentBasicBackpay: round2(activePerson.basicBackpay),
      segments: effectiveSegments,
      totalBackpay: computed.totalBackpay,
      monthlyBreakdown: computed.monthlyBreakdown,
      selectedForApply: hasAbnormalUnverifiedStructure
        ? false
        : patch?.selectedForApply !== undefined
          ? patch.selectedForApply
          : defaultSelected,
      rowId: activePerson.rowId
    }

    if (hasAbnormalUnverifiedStructure) {
      abnormalActiveIsolated.push({
        ...personPreview,
        segments: [],
        totalBackpay: 0,
        remark: personPreview.remark
          ? `${personPreview.remark}；单走直接支付/单独核定（工资结构异常，不进统发表）`
          : '单走直接支付/单独核定（工资结构异常，不进统发表）'
      })
    } else {
      activeItems.push(personPreview)
    }
  }

  // 按《工资简表》行号优先，其次按在职工资序号/部门序排序（不再按姓名拼音排序）
  activeItems.sort(
    (a, b) =>
      (a.briefRowNumber ?? 999999) - (b.briefRowNumber ?? 999999) ||
      a.deptOrder - b.deptOrder ||
      a.name.localeCompare(b.name, 'zh-CN')
  )

  // 5. 构建非在职/离校/未匹配/工资结构异常隔离列表（严禁落账写入在职工资）
  const isolatedItems: PersonAdjustmentPreview[] = [...abnormalActiveIsolated]
  const handledIsolatedCodes = new Set<string>()
  const handledIsolatedItemByName = new Map<string, PersonAdjustmentPreview>()

  const normalizeShortCode = (code: string): string => {
    const cleaned = String(code ?? '').replace(/\s+/g, '')
    if (!cleaned) return ''
    const stripped = cleaned.replace(/^0+/, '')
    return stripped || cleaned
  }

  // 5a. 花名册中未匹配到在职的人员
  for (const [key, group] of isolatedRosterGroups) {
    if (group.personCode) {
      handledIsolatedCodes.add(group.personCode)
      handledIsolatedCodes.add(normalizeShortCode(group.personCode))
    }
    const inHistory = historyNamesSet.has(normalizeName(group.name))
    const historyIds = historyIdCardsByName.get(normalizeName(group.name))
    const inferredIdCard = historyIds && historyIds.size === 1 ? [...historyIds][0] : ''
    const status: PersonAdjustmentPreview['status'] = inHistory ? 'departed_or_inactive' : 'unmatched'

    const sortedEntries = group.entries.slice().sort((a, b) => compareYm(a.effectiveYm, b.effectiveYm))
    const baseBefore: Partial<Record<PayFieldKey, number>> = {}
    const finalAfter: Partial<Record<PayFieldKey, number>> = {}
    const standardDiff: Partial<Record<PayFieldKey, StandardFieldDiff>> = {}
    const rawSegments: BackpaySegment[] = []
    let segIdx = 0

    const isolatedFields: PayFieldKey[] = unitHasTeachingAllowance ? [...ALL_PAY_FIELDS] : [...CORE_PAY_FIELDS]
    for (const entry of sortedEntries) {
      const effYm = isValidYm(entry.effectiveYm) ? entry.effectiveYm : defaultPromotionEffectiveYm
      for (const field of isolatedFields) {
        const bVal = round2(entry.before[field] ?? 0)
        const aVal = round2(entry.after[field] ?? 0)
        const delta = round2(aVal - bVal)
        if (Math.abs(delta) <= 0.005) continue
        if (baseBefore[field] === undefined) baseBefore[field] = bVal
        finalAfter[field] = aVal
        segIdx += 1
        rawSegments.push({
          segmentId: `${key}:${field}:roster:${segIdx}`,
          field,
          source: 'roster',
          rosterType: entry.rosterType,
          sourceFileName: entry.sourceFileName,
          effectiveYm: effYm,
          beforeAmount: bVal,
          afterAmount: aVal,
          monthlyDelta: delta,
          monthsCount: 0,
          backpayAmount: 0,
          isEstimated: false,
          missingHistoryMonths: []
        })
      }
    }
    for (const field of isolatedFields) {
      if (baseBefore[field] !== undefined && finalAfter[field] !== undefined) {
        const delta = round2((finalAfter[field] ?? 0) - (baseBefore[field] ?? 0))
        if (Math.abs(delta) > 0.005) {
          standardDiff[field] = { before: baseBefore[field]!, after: finalAfter[field]!, delta }
        }
      }
    }

    const computed = computeSegmentsWithDualEngine({
      idCard: inferredIdCard,
      name: group.name,
      workStartYm: group.workStartYm,
      cashOutYm,
      enginePreference,
      availableMonthSet,
      localAmounts: baseBefore,
      targetAmounts: finalAfter,
      segments: rawSegments,
      lookupHistoryRecord,
      earliestHistoryAmounts: findEarliestHistoryAmounts(inferredIdCard, group.name)
    })

    const itemWarnings = [
      status === 'departed_or_inactive'
        ? '非在职隔离：历史工资有记录但当期在职台账无此人（可能调出/退休/停发），仅展示与导出 Sheet2，不写入在职工资'
        : '未匹配到当期在职工资，已隔离至非在职/未匹配分组，不写入在职工资'
    ]
    if (computed.missingHistoryMonths.length > 0) {
      itemWarnings.push(
        `[降级估算·缺${computed.missingHistoryMonths.length}个月]（缺失历史月份：${formatMissingMonthsRange(computed.missingHistoryMonths)}），请核对实发基数`
      )
    }

    const isolatedItem: PersonAdjustmentPreview = {
      personKey: key,
      idCard: inferredIdCard,
      personCode: group.personCode,
      name: group.name,
      rank: '',
      salaryType: '事业',
      deptOrder: 99999,
      workStartYm: group.workStartYm,
      appointmentYm: '',
      remark: '',
      status,
      calcMode: computed.calcMode,
      rosterVerified: true,
      manualAdjusted: false,
      isProbationConversion: false,
      hasDualAllowanceWarning: false,
      warnings: itemWarnings,
      missingHistoryMonths: computed.missingHistoryMonths,
      standardDiff,
      beforeAmounts: baseBefore,
      afterAmounts: finalAfter,
      currentBasicBackpay: 0,
      segments: computed.segments,
      totalBackpay: computed.totalBackpay,
      monthlyBreakdown: computed.monthlyBreakdown,
      selectedForApply: false
    }
    isolatedItems.push(isolatedItem)
    const normIsolatedName = normalizeName(group.name)
    if (normIsolatedName && !handledIsolatedItemByName.has(normIsolatedName)) {
      handledIsolatedItemByName.set(normIsolatedName, isolatedItem)
    }
  }

  // 5b. 简表中未匹配到在职且未被花名册隔离记录覆盖的人员（按姓名及去前缀编号统一去重）
  for (const unmatched of match.unmatched) {
    const recCode = unmatched.record.personCode
    const recShort = normalizeShortCode(recCode)
    const normName = normalizeName(unmatched.record.name)
    const existingByName = normName ? handledIsolatedItemByName.get(normName) : undefined
    const matchedCodeSuffix =
      handledIsolatedCodes.has(recCode) ||
      handledIsolatedCodes.has(recShort) ||
      [...handledIsolatedCodes].some((c) => c.length >= 3 && recCode.endsWith(c))
    if (existingByName || matchedCodeSuffix) {
      // 合并简表中的任职时间/备注/职级信息到已存在的花名册隔离项中，不重复新增行
      if (existingByName) {
        if (!existingByName.appointmentYm && unmatched.record.appointmentYm) {
          existingByName.appointmentYm = unmatched.record.appointmentYm
        }
        if (!existingByName.remark && unmatched.record.remark) {
          existingByName.remark = unmatched.record.remark
        }
        if (!existingByName.rank && unmatched.record.rank) {
          existingByName.rank = unmatched.record.rank
        }
        if (existingByName.briefRowNumber === undefined) {
          existingByName.briefRowNumber = unmatched.record.rowNumber
        }
      }
      continue
    }
    const inHistory = historyNamesSet.has(normName)
    const historyIds = historyIdCardsByName.get(normName)
    const inferredIdCard = historyIds && historyIds.size === 1 ? [...historyIds][0] : ''
    const status: PersonAdjustmentPreview['status'] = inHistory ? 'departed_or_inactive' : 'unmatched'
    const briefOnlyItem: PersonAdjustmentPreview = {
      personKey: `brief-unmatched:${unmatched.record.personCode}`,
      idCard: inferredIdCard,
      personCode: unmatched.record.personCode,
      name: unmatched.record.name,
      rank: unmatched.record.rank,
      salaryType: '事业',
      deptOrder: 99999,
      briefRowNumber: unmatched.record.rowNumber,
      workStartYm: unmatched.record.workStartYm,
      appointmentYm: unmatched.record.appointmentYm,
      remark: unmatched.record.remark,
      status,
      calcMode: 'estimate_only',
      rosterVerified: false,
      manualAdjusted: false,
      isProbationConversion: false,
      hasDualAllowanceWarning: false,
      warnings: [unmatched.reason],
      missingHistoryMonths: [],
      standardDiff: {},
      currentBasicBackpay: 0,
      segments: [],
      totalBackpay: 0,
      monthlyBreakdown: [],
      selectedForApply: false
    }
    isolatedItems.push(briefOnlyItem)
    if (normName && !handledIsolatedItemByName.has(normName)) {
      handledIsolatedItemByName.set(normName, briefOnlyItem)
    }
  }

  // 6. 计算全局追溯窗口历史就绪度与汇总 KPI
  let minStartYm = defaultPromotionEffectiveYm
  for (const item of [...activeItems, ...isolatedItems]) {
    for (const seg of item.segments) {
      if (isValidYm(seg.effectiveYm) && compareYm(seg.effectiveYm, cashOutYm) < 0 && compareYm(seg.effectiveYm, minStartYm) < 0) {
        minStartYm = seg.effectiveYm
      }
    }
  }
  const windowMonthList = compareYm(minStartYm, endWindowYm) <= 0 ? enumerateMonthsInclusive(minStartYm, endWindowYm) : []
  const readinessMonths = windowMonthList.map((ym) => ({
    ym,
    available: availableMonthSet.has(ym)
  }))
  const windowMissingMonths = readinessMonths.filter((m) => !m.available).map((m) => m.ym)

  const monthlyNetDeltaByField: Record<PayFieldKey, number> = {
    岗位工资: 0,
    薪级工资: 0,
    岗位津贴: 0,
    生活补贴: 0,
    教护津贴: 0
  }
  let positiveBackpayTotal = 0
  let negativeBackpayTotal = 0
  let estimatedCount = 0
  let warningCount = 0
  let probationCount = 0

  for (const item of activeItems) {
    for (const field of ALL_PAY_FIELDS) {
      monthlyNetDeltaByField[field] = round2(monthlyNetDeltaByField[field] + (item.standardDiff[field]?.delta ?? 0))
    }
    if (item.totalBackpay > 0) positiveBackpayTotal = round2(positiveBackpayTotal + item.totalBackpay)
    else if (item.totalBackpay < 0) negativeBackpayTotal = round2(negativeBackpayTotal + item.totalBackpay)
    if (item.calcMode !== 'history_exact' || item.missingHistoryMonths.length > 0) estimatedCount += 1
    if (item.warnings.length > 0) warningCount += 1
    if (item.isProbationConversion) probationCount += 1
  }

  const monthlyNetDeltaTotal = round2(
    Object.values(monthlyNetDeltaByField).reduce((acc, value) => acc + value, 0)
  )
  const netBackpayTotal = round2(positiveBackpayTotal + negativeBackpayTotal)

  const effectiveCalcMode: CalculationMode =
    enginePreference === 'force_estimate' || (windowMonthList.length > 0 && windowMissingMonths.length === windowMonthList.length)
      ? 'estimate_only'
      : windowMissingMonths.length > 0
        ? 'mixed_fallback'
        : 'history_exact'

  return {
    adjustmentYear,
    cashOutYm,
    defaultPromotionEffectiveYm,
    enginePreference,
    effectiveCalcMode,
    windowReadiness: {
      startYm: minStartYm,
      endYm: endWindowYm,
      months: readinessMonths,
      missingMonths: windowMissingMonths
    },
    activeItems,
    isolatedItems,
    unmatchedBrief: match.unmatched.map((item) => ({
      personCode: item.record.personCode,
      name: item.record.name,
      rank: item.record.rank,
      reason: item.reason,
      candidates: item.candidates
    })),
    localOnly: match.localOnly.map((person) => ({ idCard: person.idCard, name: person.name })),
    summary: {
      activeChangedCount: activeItems.length,
      isolatedCount: isolatedItems.length,
      estimatedCount,
      warningCount,
      probationCount,
      monthlyNetDeltaByField,
      monthlyNetDeltaTotal,
      positiveBackpayTotal,
      negativeBackpayTotal,
      netBackpayTotal
    },
    warnings
  }
}

// ---------------------------------------------------------------------------
// 单人双引擎计算实现
// ---------------------------------------------------------------------------

function computeSegmentsWithDualEngine(params: {
  idCard: string
  name: string
  workStartYm: string
  cashOutYm: string
  enginePreference: EnginePreference
  availableMonthSet: Set<string>
  localAmounts: Partial<Record<PayFieldKey, number>>
  targetAmounts: Partial<Record<PayFieldKey, number>>
  segments: BackpaySegment[]
  lookupHistoryRecord: (ym: string, idCard: string, name: string) => HistoryPersonMonthRecord | null
  earliestHistoryAmounts: Partial<Record<PayFieldKey, number>>
}): {
  segments: BackpaySegment[]
  monthlyBreakdown: MonthlyAuditCell[]
  totalBackpay: number
  calcMode: CalculationMode
  missingHistoryMonths: string[]
} {
  const segments = params.segments.map((seg) => ({
    ...seg,
    monthsCount: 0,
    backpayAmount: 0,
    isEstimated: false,
    missingHistoryMonths: [] as string[]
  }))

  if (!segments.length) {
    return {
      segments,
      monthlyBreakdown: [],
      totalBackpay: 0,
      calcMode: params.enginePreference === 'force_estimate' ? 'estimate_only' : 'history_exact',
      missingHistoryMonths: []
    }
  }

  const endWindowYm = prevMonth(params.cashOutYm)

  // 将含显式 overrideMonths / overrideAmount 的分段与需要走双引擎逐月实算的分段分开处理
  const engineSegmentsByField = new Map<PayFieldKey, BackpaySegment[]>()
  for (const seg of segments) {
    if (seg.overrideAmount !== undefined) {
      seg.backpayAmount = round2(seg.overrideAmount)
      seg.monthsCount =
        seg.overrideMonths !== undefined
          ? seg.overrideMonths
          : Math.abs(seg.monthlyDelta) > 0.005
            ? round2(seg.backpayAmount / seg.monthlyDelta)
            : 0
      continue
    }
    if (seg.overrideMonths !== undefined) {
      seg.monthsCount = Math.max(0, seg.overrideMonths)
      seg.backpayAmount = round2(seg.monthlyDelta * seg.monthsCount)
      continue
    }
    const list = engineSegmentsByField.get(seg.field) ?? []
    list.push(seg)
    engineSegmentsByField.set(seg.field, list)
  }

  // 计算逐月引擎需要扫描的月份范围
  let minEngineYm: string | null = null
  for (const segs of engineSegmentsByField.values()) {
    segs.sort((a, b) => compareYm(a.effectiveYm, b.effectiveYm))
    for (const seg of segs) {
      if (isValidYm(seg.effectiveYm) && compareYm(seg.effectiveYm, params.cashOutYm) < 0) {
        if (!minEngineYm || compareYm(seg.effectiveYm, minEngineYm) < 0) {
          minEngineYm = seg.effectiveYm
        }
      }
    }
  }

  // 每个字段变动前基准值（用于在月度 m 构造阶梯目标标准 Target(m)）
  // 优先取花名册最早分段的 beforeAmount，避免当期在职表已更新后基准偏移。
  const baseStandardByField: Partial<Record<PayFieldKey, number>> = {}
  for (const [field, segs] of engineSegmentsByField) {
    const firstRosterSeg = segs.find((s) => s.source === 'roster')
    if (firstRosterSeg) {
      baseStandardByField[field] = firstRosterSeg.beforeAmount
    } else {
      const totalSegDelta = round2(segs.reduce((acc, s) => acc + s.monthlyDelta, 0))
      const finalTarget = params.targetAmounts[field] ?? round2((params.localAmounts[field] ?? 0) + totalSegDelta)
      baseStandardByField[field] = round2(finalTarget - totalSegDelta)
    }
  }

  const windowMonths = minEngineYm ? enumerateMonthsInclusive(minEngineYm, endWindowYm) : []
  const monthlyBreakdown: MonthlyAuditCell[] = []
  const personMissingSet = new Set<string>()
  let sawHistoryActiveMonth = false
  let sawEstimatedActiveMonth = false

  for (const ym of windowMonths) {
    const useHistory = params.enginePreference !== 'force_estimate' && params.availableMonthSet.has(ym)
    const actual: Partial<Record<PayFieldKey, number>> = {}
    const target: Partial<Record<PayFieldKey, number>> = {}
    const deltaByField: Partial<Record<PayFieldKey, number>> = {}
    let deltaTotal = 0

    if (useHistory) {
      const historyRec = params.lookupHistoryRecord(ym, params.idCard, params.name)
      if (!historyRec) {
        monthlyBreakdown.push({ ym, source: 'absent', actual: {}, target: {}, deltaByField: {}, deltaTotal: 0 })
        continue
      }
      let anyFieldActive = false
      for (const [field, segs] of engineSegmentsByField) {
        const activeSegs = segs.filter((seg) => isValidYm(seg.effectiveYm) && compareYm(seg.effectiveYm, ym) <= 0)
        const actualVal = round2(historyRec.amounts[field] ?? 0)
        actual[field] = actualVal
        if (!activeSegs.length) {
          target[field] = actualVal
          deltaByField[field] = 0
          continue
        }
        anyFieldActive = true
        const baseVal = baseStandardByField[field] ?? actualVal
        const steppedTarget = round2(baseVal + activeSegs.reduce((acc, s) => acc + s.monthlyDelta, 0))
        target[field] = steppedTarget
        const fieldDelta = round2(steppedTarget - actualVal)
        deltaByField[field] = fieldDelta
        deltaTotal = round2(deltaTotal + fieldDelta)
        allocateMonthlyDeltaToSegments(activeSegs, fieldDelta, false, ym)
      }
      if (anyFieldActive) sawHistoryActiveMonth = true
      monthlyBreakdown.push({ ym, source: 'history', actual, target, deltaByField, deltaTotal })
    } else {
      // 缺月或强制降级估算：若简表工作时间晚于当月则自动裁剪不补入职前月份
      if (isValidYm(params.workStartYm) && compareYm(ym, params.workStartYm) < 0) {
        monthlyBreakdown.push({ ym, source: 'absent', actual: {}, target: {}, deltaByField: {}, deltaTotal: 0 })
        continue
      }
      let anyFieldActive = false
      for (const [field, segs] of engineSegmentsByField) {
        const activeSegs = segs.filter((seg) => isValidYm(seg.effectiveYm) && compareYm(seg.effectiveYm, ym) <= 0)
        const baseVal = baseStandardByField[field] ?? round2(params.localAmounts[field] ?? 0)
        const estBase = round2(params.earliestHistoryAmounts[field] ?? baseVal)
        actual[field] = estBase
        if (!activeSegs.length) {
          target[field] = estBase
          deltaByField[field] = 0
          continue
        }
        anyFieldActive = true
        const steppedTarget = round2(baseVal + activeSegs.reduce((acc, s) => acc + s.monthlyDelta, 0))
        target[field] = steppedTarget
        const fieldDelta = round2(steppedTarget - estBase)
        deltaByField[field] = fieldDelta
        deltaTotal = round2(deltaTotal + fieldDelta)
        allocateMonthlyDeltaToSegments(activeSegs, fieldDelta, true, ym)
      }
      if (anyFieldActive) {
        sawEstimatedActiveMonth = true
        personMissingSet.add(ym)
      }
      monthlyBreakdown.push({ ym, source: 'estimated', actual, target, deltaByField, deltaTotal })
    }
  }

  // 规整每个分段的月数与金额精度
  for (const seg of segments) {
    seg.backpayAmount = round2(seg.backpayAmount)
    seg.monthsCount = round2(seg.monthsCount)
  }

  const totalBackpay = round2(segments.reduce((acc, seg) => acc + seg.backpayAmount, 0))
  const missingHistoryMonths = [...personMissingSet].sort(compareYm)
  const calcMode: CalculationMode =
    sawEstimatedActiveMonth && sawHistoryActiveMonth
      ? 'mixed_fallback'
      : sawEstimatedActiveMonth || (params.enginePreference === 'force_estimate' && segments.length > 0)
        ? 'estimate_only'
        : 'history_exact'

  return {
    segments,
    monthlyBreakdown,
    totalBackpay,
    calcMode,
    missingHistoryMonths
  }
}

function allocateMonthlyDeltaToSegments(
  activeSegs: BackpaySegment[],
  fieldDelta: number,
  isEstimated: boolean,
  ym: string
): void {
  if (isEstimated) {
    for (const seg of activeSegs) {
      seg.isEstimated = true
      if (!seg.missingHistoryMonths.includes(ym)) seg.missingHistoryMonths.push(ym)
    }
  }

  if (Math.abs(fieldDelta) <= 0.005) return

  if (activeSegs.length === 1) {
    const seg = activeSegs[0]
    seg.backpayAmount = round2(seg.backpayAmount + fieldDelta)
    if (Math.abs(seg.monthlyDelta) > 0.005) {
      seg.monthsCount = round2(seg.monthsCount + fieldDelta / seg.monthlyDelta)
    }
    return
  }

  const expectedTotal = round2(activeSegs.reduce((acc, seg) => acc + seg.monthlyDelta, 0))
  if (Math.abs(fieldDelta - expectedTotal) <= 0.01) {
    for (const seg of activeSegs) {
      seg.backpayAmount = round2(seg.backpayAmount + seg.monthlyDelta)
      seg.monthsCount = round2(seg.monthsCount + 1)
    }
    return
  }

  // 部分已发等非满额场景：按顺序优先冲抵，确保各段之和严格等于当月 fieldDelta。
  let remaining = fieldDelta
  for (let i = 0; i < activeSegs.length; i += 1) {
    const seg = activeSegs[i]
    const share =
      i === activeSegs.length - 1
        ? round2(remaining)
        : Math.abs(expectedTotal) > 0.005
          ? round2((fieldDelta * seg.monthlyDelta) / expectedTotal)
          : 0
    seg.backpayAmount = round2(seg.backpayAmount + share)
    if (Math.abs(seg.monthlyDelta) > 0.005) {
      seg.monthsCount = round2(seg.monthsCount + share / seg.monthlyDelta)
    }
    remaining = round2(remaining - share)
  }
}

function extractPayAmounts(amounts: Record<string, number>): Partial<Record<PayFieldKey, number>> {
  const out: Partial<Record<PayFieldKey, number>> = {}
  for (const field of ALL_PAY_FIELDS) {
    if (amounts[field] !== undefined) out[field] = round2(amounts[field])
  }
  return out
}

function extractBriefTargetAmounts(
  record: SalaryBriefRecord,
  localAmounts: Partial<Record<PayFieldKey, number>>,
  hasTeachingAllowanceColumn: boolean
): Partial<Record<PayFieldKey, number>> {
  const out: Partial<Record<PayFieldKey, number>> = {}
  for (const item of SALARY_BRIEF_FIELDS) {
    out[item.local] = round2(record.amounts[item.local] ?? 0)
  }
  if (hasTeachingAllowanceColumn) {
    out['教护津贴'] = round2(record.teachingAllowance ?? 0)
  } else if (localAmounts['教护津贴'] !== undefined) {
    out['教护津贴'] = round2(localAmounts['教护津贴'])
  }
  return out
}

function computeTargetFromRosters(
  localAmounts: Partial<Record<PayFieldKey, number>>,
  entries: ParsedRosterEntry[]
): Partial<Record<PayFieldKey, number>> {
  const out: Partial<Record<PayFieldKey, number>> = { ...localAmounts }
  for (const entry of entries) {
    for (const field of ALL_PAY_FIELDS) {
      if (entry.after[field] !== undefined) {
        out[field] = round2(entry.after[field]!)
      }
    }
  }
  return out
}

function normalizeIdCard(value: unknown): string {
  return String(value ?? '').replace(/[\s,]/g, '').toUpperCase()
}

function normalizeName(value: unknown): string {
  return String(value ?? '').replace(/\s+/g, '')
}

function round2(value: number): number {
  return Math.round(value * 100) / 100
}
