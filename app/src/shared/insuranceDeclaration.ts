/**
 * 社保申报文件（社保费未申报汇总信息）的逐行口径，以及两类人员的拆分核对。
 *
 * 现有 `socialSecuritySummary.ts` 把整份文件压成「征收品目 → 金额」，人数、缴费类型、
 * 单位编号在解析时就丢掉了，逐行对应关系也不存在。凭证生成沿用那一套没问题，但
 * 人数关卡和跨期过滤做不了，所以这里另起一套更严的口径，**不改动原有归并规则**。
 *
 * 两个关键判断（见 `docs/已实施-临时人员工资社保.md`）：
 *
 *   1. 养老按参保体系拆开后，在职与临时各自独占一个险种（机关事业 / 企业职工），
 *      根本不需要相减——这两套走不同的单位编号、不同的部门经济科目。
 *   2. 真正要相减的只有医疗、大额、失业、工伤、生育五项。其中工伤、生育没有个人侧，
 *      所以在职单位部分只能是**分摊计算**，不得显示成核对通过。
 */

import {
  findInsuranceItem,
  hasInsuranceSide,
  INSURANCE_ITEMS,
  roundCent,
  type InsuranceItemKey,
  type InsuranceSide
} from './temporaryPayroll'

export interface DeclarationRow {
  rowIndex: number
  /** 单位编号：同一份文件里有人社局、医保局、机关事业养老处三个。 */
  unitCode: string
  /** 费款所属期起，YYYY-MM。 */
  periodStart: string
  /** 费款所属期止，YYYY-MM。 */
  periodEnd: string
  /** 缴费人数。 */
  headcount: number
  /** 缴费类型，例如「正常应缴」。 */
  chargeType: string
  /** 征收项目。 */
  projectName: string
  /** 征收品目。 */
  itemName: string
  /** 实际应缴纳费额。 */
  amount: number
}

export interface ClassifiedDeclarationRow extends DeclarationRow {
  item: InsuranceItemKey
  side: InsuranceSide
}

/** 全角括号、空白在不同经办机构的品目名里不一致，先归一化再匹配。 */
function normalizeItemText(value: string): string {
  return String(value ?? '')
    .replace(/\s+/g, '')
    .replace(/[（）]/g, (char) => (char === '（' ? '(' : ')'))
}

/**
 * 品目 → 险种。顺序敏感：
 *   - 职业年金要在养老之前（否则「机关事业单位职业年金」会被养老规则吃掉的风险）；
 *   - 机关事业养老要在通用养老之前；
 *   - 大额医疗互助要在基本医疗之前（品目名里同样含「医疗」）。
 */
const ITEM_RULES: ReadonlyArray<{ keywords: readonly string[]; item: InsuranceItemKey }> = [
  { keywords: ['职业年金'], item: 'annuity' },
  { keywords: ['机关事业', '养老'], item: 'pension-institution' },
  { keywords: ['大额'], item: 'medical-large' },
  { keywords: ['医疗'], item: 'medical-basic' },
  { keywords: ['医保'], item: 'medical-basic' },
  { keywords: ['失业'], item: 'unemployment' },
  { keywords: ['工伤'], item: 'injury' },
  { keywords: ['生育'], item: 'maternity' },
  { keywords: ['公积金'], item: 'housing' },
  // 未标注「机关事业」的养老一律按企业职工口径——这是临时人员那一套。
  { keywords: ['养老'], item: 'pension-enterprise' }
]

/**
 * 判断缴费方。
 *
 * **不能裸匹配「单位」两个字**：「机关事业**单位**职业年金（个人缴费）」「机关事业**单位**
 * 基本养老保险费（个人缴纳）」这两类品目名里，「单位」是险种名的一部分，不是缴费方标记。
 * 真正的标记是「个人缴纳 / 个人缴费 / 单位缴纳 / 单位缴费」这种复合写法，所以先按
 * 「个人缴 / 单位缴」匹配；没有这种写法时才退回到括号里的标注。
 */
function detectSide(text: string): InsuranceSide | 'ambiguous' | 'none' {
  const marksPersonal = /个人(缴|承担)/.test(text)
  const marksEmployer = /单位(缴|承担)/.test(text)
  if (marksPersonal && !marksEmployer) return 'personal'
  if (marksEmployer && !marksPersonal) return 'employer'
  if (marksPersonal && marksEmployer) return 'ambiguous'

  const parenthesized = text.match(/\(([^()]*)\)[^()]*$/)
  const scope = parenthesized?.[1] ?? ''
  const inParenPersonal = scope.includes('个人')
  const inParenEmployer = scope.includes('单位')
  if (inParenPersonal && !inParenEmployer) return 'personal'
  if (inParenEmployer && !inParenPersonal) return 'employer'
  if (inParenPersonal && inParenEmployer) return 'ambiguous'
  return 'none'
}

export type DeclarationClassifyFailure =
  | { reason: 'unknown-item'; text: string }
  | { reason: 'ambiguous-side'; item: InsuranceItemKey; text: string }
  | { reason: 'side-not-applicable'; item: InsuranceItemKey; side: InsuranceSide; text: string }

export type DeclarationClassifyResult =
  | { ok: true; item: InsuranceItemKey; side: InsuranceSide }
  | { ok: false; failure: DeclarationClassifyFailure }

export function classifyDeclarationRow(row: DeclarationRow): DeclarationClassifyResult {
  const text = normalizeItemText(`${row.projectName ?? ''}|${row.itemName ?? ''}`)
  const matched = ITEM_RULES.find((rule) => rule.keywords.every((keyword) => text.includes(keyword)))
  if (!matched) return { ok: false, failure: { reason: 'unknown-item', text } }

  const definition = findInsuranceItem(matched.item)
  const detected = detectSide(text)
  if (detected === 'ambiguous') {
    return { ok: false, failure: { reason: 'ambiguous-side', item: matched.item, text } }
  }

  let side: InsuranceSide
  if (detected !== 'none') side = detected
  else if (definition.sides.length === 1) side = definition.sides[0]
  else return { ok: false, failure: { reason: 'ambiguous-side', item: matched.item, text } }

  if (!hasInsuranceSide(matched.item, side)) {
    // 工伤、生育本来就没有个人侧。出现即为源表口径异常，按定稿要求提示而不是丢弃。
    return { ok: false, failure: { reason: 'side-not-applicable', item: matched.item, side, text } }
  }
  return { ok: true, item: matched.item, side }
}

export interface DeclarationPartition {
  /** 当期正常应缴：等式只在这个子集上成立。 */
  current: ClassifiedDeclarationRow[]
  /** 跨期、补缴、退费：单独作为调整项，不参与等式，但仍要出凭证。 */
  adjustments: ClassifiedDeclarationRow[]
  /** 认不出来的行：不得静默忽略。 */
  unclassified: Array<{ row: DeclarationRow; failure: DeclarationClassifyFailure }>
}

const NORMAL_CHARGE_TYPE = '正常应缴'

/**
 * 按「当期正常应缴」切分。
 *
 * 缴费类型不是正常应缴、或费款所属期不等于目标月份的行，一律进调整项。这两个判断都
 * 来自文件自带的列（缴费类型、费款所属期起/止），不是推测。
 */
export function partitionDeclarationRows(rows: readonly DeclarationRow[], period: string): DeclarationPartition {
  const partition: DeclarationPartition = { current: [], adjustments: [], unclassified: [] }
  for (const row of rows) {
    const result = classifyDeclarationRow(row)
    if (!result.ok) {
      partition.unclassified.push({ row, failure: result.failure })
      continue
    }
    const classified: ClassifiedDeclarationRow = { ...row, item: result.item, side: result.side }
    const inPeriod = row.periodStart === period && row.periodEnd === period
    const normal = String(row.chargeType ?? '').replace(/\s+/g, '') === NORMAL_CHARGE_TYPE
    if (inPeriod && normal) partition.current.push(classified)
    else partition.adjustments.push(classified)
  }
  return partition
}

export interface DeclarationItemSummary {
  item: InsuranceItemKey
  personal: number
  employer: number
  /** 该险种的缴费人数。同一险种各行人数应当一致。 */
  headcount: number
  /** 各行人数不一致时列出全部取值——不得相加。 */
  headcountConflict?: number[]
  /**
   * 当期正常应缴里实际出现过的缴费方。
   *
   * 金额一律零初始化后累加，所以「申报 0 元」与「文件里根本没有这一行」在金额上
   * 完全同形。单位侧在职金额是「申报 − 临时」分摊出来的，没有独立观测值，缺行时
   * 算术上永远自洽（0 − 0 = 0），只有这个集合能把两者区分开。
   */
  sidesPresent: InsuranceSide[]
  unitCodes: string[]
}

export type DeclarationSummary = Partial<Record<InsuranceItemKey, DeclarationItemSummary>>

/**
 * 逐险种汇总。
 *
 * 人数**不能跨缴费方相加**（9 月医疗个人 246 人、单位 246 人，应取 246 而不是 492），
 * 但同一险种、同一缴费方在当期分多批申报（例如正常批 246 人 + 另批 18 人）时，
 * 各批人数应当按缴费方累加（个人 246+18=264，单位 246+18=264）；若个人总人数与
 * 单位总人数不一致，则记为冲突。
 */
export function summarizeDeclaration(rows: readonly ClassifiedDeclarationRow[]): DeclarationSummary {
  const summary: DeclarationSummary = {}
  const sideHeadcounts = new Map<InsuranceItemKey, Map<InsuranceSide, number>>()
  const unitCodes = new Map<InsuranceItemKey, Set<string>>()
  const sides = new Map<InsuranceItemKey, Set<InsuranceSide>>()

  for (const row of rows) {
    const entry = (summary[row.item] ??= {
      item: row.item,
      personal: 0,
      employer: 0,
      headcount: 0,
      sidesPresent: [],
      unitCodes: []
    })
    if (row.side === 'personal') entry.personal += row.amount
    else entry.employer += row.amount
    ;(sides.get(row.item) ?? sides.set(row.item, new Set()).get(row.item)!).add(row.side)
    if (Number.isFinite(row.headcount) && row.headcount > 0) {
      const bySide = sideHeadcounts.get(row.item) ?? sideHeadcounts.set(row.item, new Map()).get(row.item)!
      bySide.set(row.side, (bySide.get(row.side) ?? 0) + row.headcount)
    }
    if (String(row.unitCode ?? '').trim()) {
      ;(unitCodes.get(row.item) ?? unitCodes.set(row.item, new Set()).get(row.item)!).add(String(row.unitCode).trim())
    }
  }

  for (const entry of Object.values(summary)) {
    if (!entry) continue
    entry.personal = roundCent(entry.personal)
    entry.employer = roundCent(entry.employer)
    const bySide = sideHeadcounts.get(entry.item)
    const counts = bySide ? [...new Set(bySide.values())] : []
    entry.headcount = counts[0] ?? 0
    if (counts.length > 1) entry.headcountConflict = counts
    entry.sidesPresent = [...(sides.get(entry.item) ?? [])]
    entry.unitCodes = [...(unitCodes.get(entry.item) ?? [])].sort()
  }
  return summary
}

// ── 两类人员拆分核对 ────────────────────────────────────────────────────────

/** 在职侧金额的取得方式。分摊计算的结果不得显示成「核对通过」。 */
export type ActiveDerivation = 'observed' | 'allocated'

export interface InsuranceSideReconcile {
  side: InsuranceSide
  declared: number
  temporary: number
  /** 在职金额。observed 时来自在职工资表，allocated 时为「申报 − 临时」。 */
  active: number
  derivation: ActiveDerivation
  /** 仅 observed 时有意义：申报 −（在职 ＋ 临时）。 */
  difference?: number
  matched?: boolean
  /** 分摊结果为负数：说明临时侧金额大于申报，必须阻止生成。 */
  negative: boolean
  /**
   * 该缴费方这个月应当有人参保，但申报文件的当期正常应缴里没有对应的行。
   *
   * 不是「申报 0 元」——两者金额同形，靠 `sidesPresent` 判定。单位侧只能分摊，临时侧
   * 那一项也是 0 时「申报 − 临时」= 0 恒自洽，金额与人数两道关卡都不会响；工伤、生育
   * 只有单位侧，临时人员没参保的月份整组漏掉就是彻底静默，只有这个标记拦得住。
   */
  declaredMissing: boolean
}

export interface InsuranceItemReconcile {
  item: InsuranceItemKey
  label: string
  personal?: InsuranceSideReconcile
  employer?: InsuranceSideReconcile
  declaredHeadcount: number
  temporaryHeadcount: number
  activeHeadcount?: number
  headcountMatched?: boolean
  headcountConflict?: number[]
}

export interface ReconcileInput {
  declaration: DeclarationSummary
  /** 临时侧逐险种个人金额。 */
  temporaryPersonal: Partial<Record<InsuranceItemKey, number>>
  /** 临时侧逐险种单位金额。 */
  temporaryEmployer: Partial<Record<InsuranceItemKey, number>>
  /** 临时侧逐险种参保人数。 */
  temporaryHeadcount: Partial<Record<InsuranceItemKey, number>>
  /** 在职侧逐险种个人代扣（来自在职工资表，是独立观测值）。 */
  activePersonal: Partial<Record<InsuranceItemKey, number>>
  /** 在职侧逐险种参保人数。 */
  activeHeadcount?: Partial<Record<InsuranceItemKey, number>>
  /**
   * 在职工资表的「医疗保险」字段是**基本医疗与大额医疗合并的一个数**，拆不开。
   *
   * 给了这个值，医疗就按合并口径核对：基本与大额各自的个人侧退为分摊计算，
   * 另出一条「医疗合计（个人）」的真核对。**不要按人数 × 单价去拆**——大额的
   * 每人单价是该期该地的计费标准，不是常数，固化进代码等于给自己埋雷。
   */
  activeMedicalPersonalMerged?: number
}

/** 跨险种的合并口径核对，用于源头字段本身就是合并的情形。 */
export interface InsuranceGroupReconcile {
  key: 'medical-personal'
  label: string
  items: InsuranceItemKey[]
  side: InsuranceSide
  declared: number
  temporary: number
  active: number
  difference: number
  matched: boolean
}

export interface ReconcileResult {
  items: InsuranceItemReconcile[]
  groups: InsuranceGroupReconcile[]
}

const CENT_TOLERANCE = 0.005

/** 在职工资表的「医疗保险」字段合并了这两项，核对时必须按合并口径比。 */
const MEDICAL_ITEMS: readonly InsuranceItemKey[] = ['medical-basic', 'medical-large']

function value(map: Partial<Record<InsuranceItemKey, number>>, key: InsuranceItemKey): number {
  const item = map[key]
  return Number.isFinite(item) ? roundCent(item as number) : 0
}

/**
 * 逐险种、逐缴费方拆分核对。
 *
 * 个人侧有在职工资表作独立观测值，可以真核对；单位侧在职没有任何字段，只能
 * 「申报 − 临时」分摊，所以 `derivation` 标成 allocated，界面据此不显示核对通过。
 */
export function reconcileInsurance(input: ReconcileInput): ReconcileResult {
  const mergedMedical = input.activeMedicalPersonalMerged !== undefined
  const results: InsuranceItemReconcile[] = []

  for (const definition of INSURANCE_ITEMS) {
    if (!definition.inSocialDeclaration) continue
    const declared = input.declaration[definition.key]
    const temporaryHeadcount = value(input.temporaryHeadcount, definition.key)
    const activeHeadcount = input.activeHeadcount ? value(input.activeHeadcount, definition.key) : undefined

    const entry: InsuranceItemReconcile = {
      item: definition.key,
      label: definition.label,
      declaredHeadcount: declared?.headcount ?? 0,
      temporaryHeadcount,
      activeHeadcount,
      headcountConflict: declared?.headcountConflict
    }

    // 该险种这个月应当覆盖多少人。缺行判定要用它：没人参保时文件里本来就不该有这一行
    //（临时人员一个都没有的月份，企业职工养老就是空的），硬拦会天天误报。
    const expectedPeople =
      definition.scope === 'temporary-only'
        ? temporaryHeadcount
        : definition.scope === 'active-only'
          ? (activeHeadcount ?? 0)
          : (activeHeadcount ?? 0) + temporaryHeadcount

    if (activeHeadcount !== undefined && declared) {
      entry.headcountMatched = expectedPeople === declared.headcount
    }

    for (const side of definition.sides) {
      const declaredAmount = side === 'personal' ? (declared?.personal ?? 0) : (declared?.employer ?? 0)
      const temporary =
        definition.scope === 'active-only'
          ? 0
          : value(side === 'personal' ? input.temporaryPersonal : input.temporaryEmployer, definition.key)

      let active: number
      let derivation: ActiveDerivation
      if (definition.scope === 'temporary-only') {
        // 企业职工养老是临时人员专属，在职侧恒为 0，无需相减。
        active = 0
        derivation = 'observed'
      } else if (side === 'personal' && mergedMedical && MEDICAL_ITEMS.includes(definition.key)) {
        // 在职侧医疗只有一个合并数，单项拆不出来，只能分摊；真核对放在合并组里。
        active = roundCent(declaredAmount - temporary)
        derivation = 'allocated'
      } else if (side === 'personal') {
        // 在职工资表有个人代扣明细，是独立观测值。
        active = value(input.activePersonal, definition.key)
        derivation = 'observed'
      } else {
        active = roundCent(declaredAmount - temporary)
        derivation = 'allocated'
      }

      const reconcile: InsuranceSideReconcile = {
        side,
        declared: roundCent(declaredAmount),
        temporary,
        active,
        derivation,
        negative: active < -CENT_TOLERANCE,
        declaredMissing: expectedPeople > 0 && !(declared?.sidesPresent ?? []).includes(side)
      }
      if (derivation === 'observed') {
        const difference = roundCent(declaredAmount - active - temporary)
        reconcile.difference = difference
        reconcile.matched = Math.abs(difference) < CENT_TOLERANCE
      }
      if (side === 'personal') entry.personal = reconcile
      else entry.employer = reconcile
    }

    results.push(entry)
  }

  const groups: InsuranceGroupReconcile[] = []
  if (mergedMedical) {
    const declared = roundCent(
      MEDICAL_ITEMS.reduce((total, key) => total + (input.declaration[key]?.personal ?? 0), 0)
    )
    const temporary = roundCent(
      MEDICAL_ITEMS.reduce((total, key) => total + value(input.temporaryPersonal, key), 0)
    )
    const active = roundCent(input.activeMedicalPersonalMerged ?? 0)
    const difference = roundCent(declared - active - temporary)
    groups.push({
      key: 'medical-personal',
      label: '医疗合计（个人，含大额医疗互助）',
      items: [...MEDICAL_ITEMS],
      side: 'personal',
      declared,
      temporary,
      active,
      difference,
      matched: Math.abs(difference) < CENT_TOLERANCE
    })
  }

  return { items: results, groups }
}

/** 关卡是否放行：人数一致、可核对项无差额、合并口径无差额、分摊结果非负。 */
export function isReconcilePassed(result: ReconcileResult): boolean {
  if (result.groups.some((group) => !group.matched)) return false
  return result.items.every((entry) => {
    if (entry.headcountConflict?.length) return false
    if (entry.headcountMatched === false) return false
    for (const side of [entry.personal, entry.employer]) {
      if (!side) continue
      if (side.negative) return false
      if (side.matched === false) return false
    }
    return true
  })
}


// ── 月度核对报告（跨进程 DTO） ──────────────────────────────────────────────

export interface TemporaryPayrollReconcileReport {
  period: string
  /** 本次核对对应的校聘工资所属月份（与报账月份分开管理）。 */
  salaryPeriod?: string
  /** 本次核对所用临时工资版本；旧快照可能没有此字段。 */
  importVersion?: number
  /** 台账保存值与核对推算分开列出；推算不写回个人工资或单位承担明细。 */
  ledgerAmounts?: {
    largeMedicalPersonal: number
    largeMedicalEmployer: number
    largeMedicalPersonalComplete: boolean
    largeMedicalEmployerComplete: boolean
    note: string
  }
  passed: boolean
  /** 阻断原因，按发现顺序排列；空数组表示放行。 */
  blockers: string[]
  /** 在职侧取自三张表还是历史工资信息表，界面要如实标注。 */
  activeSource: 'current-tables' | 'history'
  /** 在职人数，已按证件号码去重（一人多批次只算一个人）。 */
  activeHeadcount: number
  temporaryPeopleCount: number
  insurance: ReconcileResult
  /** 本期外的调整项：跨期、补缴、退费，单独确认，不参与等式。 */
  adjustments: ClassifiedDeclarationRow[]
  unclassified: Array<{ rowIndex: number; itemName: string; reason: DeclarationClassifyFailure['reason'] }>
  declarationPeriods: string[]
  /** 公积金不在社保申报文件里，这里只把两边合计摆出来并说明缺什么依据。 */
  housing: { activePersonal: number; temporaryPersonal: number; temporaryEmployer: number; note: string }
  tax: {
    activePersonalTax: number | null
    temporaryPersonalTax: number
    /** false 时临时个税仅为已填小计；旧快照可能没有完整性记录。 */
    temporaryPersonalTaxComplete?: boolean
    note?: string
  }
  /** 大额医疗互助：临时侧金额是填的还是按标准推的，以及标准与申报是否对得上。 */
  largeMedical: LargeMedicalDerivation
}

export interface LargeMedicalDerivation {
  /** 单位设置里的每人每月标准。 */
  rate: number
  /** 临时侧金额的来源：填报值，还是按标准 × 人数推算。 */
  source: 'reported' | 'derived'
  /** 推算用的参保人数；source 为 reported 时无意义。 */
  headcount: number
  /** 推算出的单边金额（个人与单位各一份）。 */
  derivedAmount: number
  /** 从申报文件反算出的单价：申报大额金额 ÷ 缴费人数。 */
  declaredUnitPrice?: number
  /** 反算单价与配置标准是否一致。不一致说明标准变了，必须先改设置再核对。 */
  rateMatchesDeclaration?: boolean
}
