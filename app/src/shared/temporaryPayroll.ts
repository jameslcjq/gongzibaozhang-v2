/**
 * 临时人员工资社保：险种模型与月度工资表校验。
 *
 * 背景见 `docs/已实施-临时人员工资社保.md`。要点：
 *
 *   - 临时人员不进三张工资表、不进一体化工资人员库，但工资、社保、公积金都要出凭证；
 *   - 社保申报文件是两类人员混合的，必须靠临时侧的明细把在职侧拆出来；
 *   - **单位承担金额不能按比例反推**：工伤、生育没有个人侧（除以零），医疗因基本与
 *     大额比例不同（3.5 / 1）在合并口径下也推不准。而保险导入表要求单位部分分落
 *     五个部门经济科目，一个合计数填不进去。
 *
 * 本文件只放纯逻辑：险种定义、行校验、汇总、参保人数。数据库与解析在 main 侧。
 */

/** 险种口径。养老按参保体系拆开——这两套本来就走不同的单位编号和经济科目。 */
export type InsuranceItemKey =
  | 'pension-institution'
  | 'pension-enterprise'
  | 'annuity'
  | 'medical-basic'
  | 'medical-large'
  | 'unemployment'
  | 'injury'
  | 'maternity'
  | 'housing'

/** 缴费方。工伤、生育只有单位侧。 */
export type InsuranceSide = 'personal' | 'employer'

/**
 * 该险种覆盖哪类人员。
 *
 *   active-only     只可能出现在在职人员身上（机关事业养老、职业年金）
 *   temporary-only  只可能出现在临时人员身上（企业职工养老）
 *   shared          两类人员混在同一笔申报里，必须拆
 */
export type InsuranceScope = 'active-only' | 'temporary-only' | 'shared'

/** 当月参保开关。六个，与模板一致；基本医疗与大额医疗共用「医疗」一个开关。 */
export type CoverageFlagKey = 'pension' | 'medical' | 'unemployment' | 'injury' | 'maternity' | 'housing'

export interface InsuranceItemDefinition {
  key: InsuranceItemKey
  /** 界面与报表用名。 */
  label: string
  scope: InsuranceScope
  /** 该险种实际存在的缴费方。 */
  sides: readonly InsuranceSide[]
  /** 对应的参保开关；职业年金不开放给临时人员，故为 undefined。 */
  coverage?: CoverageFlagKey
  /** 是否出现在社保申报文件里。公积金走公积金汇缴，不在社保申报。 */
  inSocialDeclaration: boolean
}

export const INSURANCE_ITEMS: readonly InsuranceItemDefinition[] = [
  {
    key: 'pension-institution',
    label: '机关事业单位基本养老保险',
    scope: 'active-only',
    sides: ['personal', 'employer'],
    inSocialDeclaration: true
  },
  {
    key: 'pension-enterprise',
    label: '企业职工基本养老保险',
    scope: 'temporary-only',
    sides: ['personal', 'employer'],
    coverage: 'pension',
    inSocialDeclaration: true
  },
  {
    key: 'annuity',
    label: '机关事业单位职业年金',
    scope: 'active-only',
    sides: ['personal', 'employer'],
    inSocialDeclaration: true
  },
  {
    key: 'medical-basic',
    label: '职工基本医疗保险',
    scope: 'shared',
    sides: ['personal', 'employer'],
    coverage: 'medical',
    inSocialDeclaration: true
  },
  {
    key: 'medical-large',
    label: '职工大额医疗互助保险',
    scope: 'shared',
    sides: ['personal', 'employer'],
    coverage: 'medical',
    inSocialDeclaration: true
  },
  {
    key: 'unemployment',
    label: '失业保险',
    scope: 'shared',
    sides: ['personal', 'employer'],
    coverage: 'unemployment',
    inSocialDeclaration: true
  },
  {
    key: 'injury',
    label: '工伤保险',
    scope: 'shared',
    sides: ['employer'],
    coverage: 'injury',
    inSocialDeclaration: true
  },
  {
    key: 'maternity',
    label: '生育保险',
    scope: 'shared',
    sides: ['employer'],
    coverage: 'maternity',
    inSocialDeclaration: true
  },
  {
    key: 'housing',
    label: '住房公积金',
    scope: 'shared',
    sides: ['personal', 'employer'],
    coverage: 'housing',
    inSocialDeclaration: false
  }
]

const ITEM_BY_KEY = new Map(INSURANCE_ITEMS.map((item) => [item.key, item]))

export function findInsuranceItem(key: InsuranceItemKey): InsuranceItemDefinition {
  const item = ITEM_BY_KEY.get(key)
  if (!item) throw new Error(`未知险种：${key}`)
  return item
}

/** 该险种在该缴费方是否存在。工伤、生育的个人侧恒不存在。 */
export function hasInsuranceSide(key: InsuranceItemKey, side: InsuranceSide): boolean {
  return findInsuranceItem(key).sides.includes(side)
}

/** 临时人员可能涉及的险种：排除机关事业专属的养老与职业年金。 */
export const TEMPORARY_INSURANCE_ITEMS: readonly InsuranceItemDefinition[] = INSURANCE_ITEMS.filter(
  (item) => item.scope !== 'active-only'
)

/** 在职人员可能涉及的险种：排除企业职工养老。 */
export const ACTIVE_INSURANCE_ITEMS: readonly InsuranceItemDefinition[] = INSURANCE_ITEMS.filter(
  (item) => item.scope !== 'temporary-only'
)

// ── 月度工资行 ──────────────────────────────────────────────────────────────

/** 工资收入项，六项相加得应发合计。 */
export const TEMPORARY_EARNING_FIELDS = [
  'basicSalary',
  'allowance',
  'performance',
  'overtime',
  'otherSalary',
  'backPay'
] as const
export type TemporaryEarningField = (typeof TEMPORARY_EARNING_FIELDS)[number]

/** 个人代扣中与保险无关的部分。 */
export const TEMPORARY_OTHER_DEDUCTION_FIELDS = [
  'personalTax',
  'attendanceDeduction',
  'backDeduction',
  'otherDeduction'
] as const
export type TemporaryOtherDeductionField = (typeof TEMPORARY_OTHER_DEDUCTION_FIELDS)[number]

export type InsuranceAmounts = Partial<Record<InsuranceItemKey, number>>

export interface TemporaryPayrollRow {
  /** 行号，只用于错误定位。 */
  rowIndex: number
  name: string
  idCard: string
  /** 工资收入六项。缺项按 0。 */
  earnings: Partial<Record<TemporaryEarningField, number>>
  /** 个人承担的保险与公积金。 */
  personalInsurance: InsuranceAmounts
  /** 单位承担的保险与公积金。 */
  employerInsurance: InsuranceAmounts
  /** 个税、考勤扣款、补扣工资、其他扣款。 */
  otherDeductions: Partial<Record<TemporaryOtherDeductionField, number>>
  /** 当月参保开关。未给出视为未参保。 */
  coverage: Partial<Record<CoverageFlagKey, boolean>>
  /** 表内自带的合计值；给出时与算出的值比对，不给出则按算出的值走。 */
  declaredGrossPay?: number
  declaredDeductionTotal?: number
  declaredNetPay?: number
  remark?: string
}

export interface TemporaryPayrollRowTotals {
  grossPay: number
  personalInsuranceTotal: number
  otherDeductionTotal: number
  deductionTotal: number
  netPay: number
  employerTotal: number
}

export type TemporaryPayrollIssueCode =
  | 'missing-identity'
  | 'gross-pay-mismatch'
  | 'deduction-total-mismatch'
  | 'net-pay-mismatch'
  | 'negative-amount'
  | 'invalid-amount'
  | 'side-not-applicable'
  | 'coverage-amount-conflict'
  | 'active-only-item'

export interface TemporaryPayrollIssue {
  rowIndex: number
  code: TemporaryPayrollIssueCode
  message: string
}

/** 金额按分比较：小于半分视为一致。 */
const CENT_TOLERANCE = 0.005

export function roundCent(value: number): number {
  return Math.round((Number.isFinite(value) ? value : 0) * 100) / 100
}

function num(value: number | undefined): number {
  return Number.isFinite(value) ? (value as number) : 0
}

function sumRecord(values: Partial<Record<string, number>>): number {
  return roundCent(Object.values(values).reduce<number>((total, item) => total + num(item), 0))
}

export function computeTemporaryPayrollRowTotals(row: TemporaryPayrollRow): TemporaryPayrollRowTotals {
  const grossPay = sumRecord(row.earnings)
  const personalInsuranceTotal = sumRecord(row.personalInsurance)
  const otherDeductionTotal = sumRecord(row.otherDeductions)
  const deductionTotal = roundCent(personalInsuranceTotal + otherDeductionTotal)
  return {
    grossPay,
    personalInsuranceTotal,
    otherDeductionTotal,
    deductionTotal,
    netPay: roundCent(grossPay - deductionTotal),
    employerTotal: sumRecord(row.employerInsurance)
  }
}

/**
 * 单行校验。
 *
 * 除了三条恒等式，还挡住两类"看起来能填、业务上不成立"的数据：
 *
 *   - 工伤、生育填了个人金额 —— 这两项本来就没有个人侧，出现即为源表口径错误，
 *     按定稿要求提示异常而不是静默丢弃；
 *   - 机关事业养老、职业年金出现在临时人员表里 —— 那是编制内专属，
 *     说明人员归错了类，不能用临时表补在职的差额。
 */
export function validateTemporaryPayrollRow(row: TemporaryPayrollRow): TemporaryPayrollIssue[] {
  const issues: TemporaryPayrollIssue[] = []
  const at = (code: TemporaryPayrollIssueCode, message: string): void => {
    issues.push({ rowIndex: row.rowIndex, code, message })
  }

  // 姓名必填；**证件号码是选填的**。填了就按证件号码认人（严格），
  // 没填只能按姓名认——重名区分不了，降级由 `personIdentity` 标出来，界面如实提示。
  if (!String(row.name ?? '').trim()) {
    at('missing-identity', '姓名必填')
  }

  const totals = computeTemporaryPayrollRowTotals(row)

  for (const [key, value] of [
    ...Object.entries(row.earnings),
    ...Object.entries(row.personalInsurance),
    ...Object.entries(row.employerInsurance),
    ...Object.entries(row.otherDeductions)
  ]) {
    if (num(value) < 0) at('negative-amount', `「${key}」为负数 ${value}；扣款填正数`)
  }

  for (const [side, amounts] of [
    ['personal', row.personalInsurance],
    ['employer', row.employerInsurance]
  ] as const) {
    for (const [key, value] of Object.entries(amounts)) {
      const itemKey = key as InsuranceItemKey
      const item = ITEM_BY_KEY.get(itemKey)
      if (!item) continue
      if (num(value) === 0) continue
      if (!item.sides.includes(side)) {
        at('side-not-applicable', `「${item.label}」没有${side === 'personal' ? '个人' : '单位'}缴费侧，却填了 ${value}`)
      }
      if (item.scope === 'active-only') {
        at('active-only-item', `「${item.label}」是编制内专属险种，不应出现在临时人员表中`)
      }
      if (item.coverage && row.coverage[item.coverage] === false) {
        at('coverage-amount-conflict', `「${item.label}」标记为未参保，却填了金额 ${value}`)
      }
    }
  }

  if (row.declaredGrossPay !== undefined && Math.abs(row.declaredGrossPay - totals.grossPay) >= CENT_TOLERANCE) {
    at('gross-pay-mismatch', `应发合计 ${row.declaredGrossPay} 与六项工资之和 ${totals.grossPay} 不一致`)
  }
  if (
    row.declaredDeductionTotal !== undefined &&
    Math.abs(row.declaredDeductionTotal - totals.deductionTotal) >= CENT_TOLERANCE
  ) {
    at('deduction-total-mismatch', `代扣合计 ${row.declaredDeductionTotal} 与各项扣款之和 ${totals.deductionTotal} 不一致`)
  }
  if (row.declaredNetPay !== undefined && Math.abs(row.declaredNetPay - totals.netPay) >= CENT_TOLERANCE) {
    at('net-pay-mismatch', `实发工资 ${row.declaredNetPay} 与「应发 − 代扣」${totals.netPay} 不一致`)
  }

  return issues
}

// ── 月度汇总 ────────────────────────────────────────────────────────────────

export interface TemporaryPayrollSummary {
  rowCount: number
  /** 按证件号码去重后的人数。 */
  peopleCount: number
  grossPay: number
  personalInsuranceTotal: number
  otherDeductionTotal: number
  deductionTotal: number
  netPay: number
  employerTotal: number
  personalByItem: Record<InsuranceItemKey, number>
  employerByItem: Record<InsuranceItemKey, number>
  /** 逐险种参保人数，按「证件号码」去重——这是人数关卡要比的口径。 */
  insuredCountByItem: Record<InsuranceItemKey, number>
  personalTax: number
  /** 没填证件号码、只能按姓名认人的行数。大于 0 时身份核对是降级的。 */
  rowsWithoutIdCard: number
}

function emptyItemMap(): Record<InsuranceItemKey, number> {
  return Object.fromEntries(INSURANCE_ITEMS.map((item) => [item.key, 0])) as Record<InsuranceItemKey, number>
}

/**
 * 参保人数按「月份＋证件号码＋险种」去重计数。
 *
 * 不能用"金额大于零"判断：零金额、调整抵扣等情况会误判，所以以参保开关为准；
 * 开关未给出时退回到"该险种任一侧有非零金额"。
 */
function isInsured(row: TemporaryPayrollRow, item: InsuranceItemDefinition): boolean {
  if (item.coverage) {
    const flag = row.coverage[item.coverage]
    if (flag !== undefined) return flag
  }
  return num(row.personalInsurance[item.key]) !== 0 || num(row.employerInsurance[item.key]) !== 0
}

export function summarizeTemporaryPayroll(rows: readonly TemporaryPayrollRow[]): TemporaryPayrollSummary {
  const personalByItem = emptyItemMap()
  const employerByItem = emptyItemMap()
  const insuredByItem = new Map<InsuranceItemKey, Set<string>>(
    INSURANCE_ITEMS.map((item) => [item.key, new Set<string>()])
  )
  const people = new Set<string>()
  let grossPay = 0
  let personalInsuranceTotal = 0
  let otherDeductionTotal = 0
  let employerTotal = 0
  let personalTax = 0
  let rowsWithoutIdCard = 0

  for (const row of rows) {
    const totals = computeTemporaryPayrollRowTotals(row)
    grossPay += totals.grossPay
    personalInsuranceTotal += totals.personalInsuranceTotal
    otherDeductionTotal += totals.otherDeductionTotal
    employerTotal += totals.employerTotal
    personalTax += num(row.otherDeductions.personalTax)
    const { key, byName } = personIdentity(row)
    if (key !== 'name:') people.add(key)
    if (byName) rowsWithoutIdCard += 1
    for (const item of INSURANCE_ITEMS) {
      personalByItem[item.key] += num(row.personalInsurance[item.key])
      employerByItem[item.key] += num(row.employerInsurance[item.key])
      if (key !== 'name:' && isInsured(row, item)) insuredByItem.get(item.key)?.add(key)
    }
  }

  for (const item of INSURANCE_ITEMS) {
    personalByItem[item.key] = roundCent(personalByItem[item.key])
    employerByItem[item.key] = roundCent(employerByItem[item.key])
  }

  const deductionTotal = roundCent(personalInsuranceTotal + otherDeductionTotal)
  return {
    rowCount: rows.length,
    peopleCount: people.size,
    grossPay: roundCent(grossPay),
    personalInsuranceTotal: roundCent(personalInsuranceTotal),
    otherDeductionTotal: roundCent(otherDeductionTotal),
    deductionTotal,
    netPay: roundCent(roundCent(grossPay) - deductionTotal),
    employerTotal: roundCent(employerTotal),
    personalByItem,
    employerByItem,
    insuredCountByItem: Object.fromEntries(
      INSURANCE_ITEMS.map((item) => [item.key, insuredByItem.get(item.key)?.size ?? 0])
    ) as Record<InsuranceItemKey, number>,
    personalTax: roundCent(personalTax),
    rowsWithoutIdCard
  }
}

/**
 * 一行代表谁。
 *
 * 证件号码是选填的：填了就用它，没填只能退到姓名。**退到姓名就区分不了重名**——
 * 两个同名的人会被当成一个，金额合并、人数少一个。所以凡是用到这个键的地方，
 * 都要把「本月有多少人没填证件号码」一并说清楚，不能让降级隐身。
 */
export function personIdentity(row: TemporaryPayrollRow): { key: string; byName: boolean } {
  const idCard = String(row.idCard ?? '').trim()
  if (idCard) return { key: `id:${idCard}`, byName: false }
  return { key: `name:${String(row.name ?? '').trim()}`, byName: true }
}

export interface DuplicatePerson {
  /** 展示用：证件号码，或没有证件号码时的姓名。 */
  label: string
  /** 这条重复是按姓名判定的——可能是两个同名的人，也可能真的填了两遍。 */
  byName: boolean
}

/**
 * 同月身份重复：整月替换前必须先挡住，否则汇总会把同一个人算两遍。
 *
 * 有证件号码的按证件号码比；没有的按姓名比，此时重复也可能是**两个同名的人**，
 * 所以单独标出来，让人去确认而不是直接当错误。
 */
export function findDuplicatePeople(rows: readonly TemporaryPayrollRow[]): DuplicatePerson[] {
  const seen = new Set<string>()
  const duplicated = new Map<string, DuplicatePerson>()
  for (const row of rows) {
    const { key, byName } = personIdentity(row)
    if (key === 'name:') continue
    if (seen.has(key)) {
      duplicated.set(key, { label: byName ? String(row.name ?? '') : String(row.idCard ?? ''), byName })
    }
    seen.add(key)
  }
  return [...duplicated.values()]
}

/** 与当月在职人员身份重叠：同一个人不能两边都算，否则金额会重复计入。 */
export function findOverlapWithActive(
  rows: readonly TemporaryPayrollRow[],
  activeIdCards: Iterable<string>,
  activeNames: Iterable<string> = []
): DuplicatePerson[] {
  const ids = new Set([...activeIdCards].map((item) => String(item ?? '').trim()).filter(Boolean))
  const names = new Set([...activeNames].map((item) => String(item ?? '').trim()).filter(Boolean))
  const overlap = new Map<string, DuplicatePerson>()
  for (const row of rows) {
    const idCard = String(row.idCard ?? '').trim()
    const name = String(row.name ?? '').trim()
    if (idCard) {
      // 有证件号码就只按它比：姓名相同、证件号码不同的是两个人，不能算重叠。
      if (ids.has(idCard)) overlap.set(idCard, { label: idCard, byName: false })
      continue
    }
    if (name && names.has(name)) overlap.set(`name:${name}`, { label: name, byName: true })
  }
  return [...overlap.values()]
}

// ── 跨进程 DTO ──────────────────────────────────────────────────────────────
// 渲染层不能 import 主进程的 service，所以这些对外形状放在 shared 里。

export type TemporaryPayrollStatus = 'draft' | 'reconciling' | 'passed' | 'generated' | 'archived'

export interface TemporaryPayrollPeriodSummary {
  period: string
  year: number
  month: number
  importVersion: number
  status: TemporaryPayrollStatus
  sourceFileName: string
  rowCount: number
  peopleCount: number
  grossPay: number
  deductionTotal: number
  netPay: number
  employerTotal: number
  personalTax: number
  salaryPaymentStatus: string
  insurancePaymentStatus: string
  housingPaymentStatus: string
  updatedAt: string
}

export interface TemporaryPayrollImportPreview {
  previewId?: string
  period: string
  unitName: string
  preparedBy: string
  /** 该月库里已有的版本号；0 表示首次导入。 */
  existingVersion: number
  /** 当前月份含人工修改时，确认导入必须明确同意整月替换。 */
  hasManualEdits: boolean
  /** 解析内容指纹，绑定本次预览；不是原始文件字节的哈希。 */
  sourceContentHash: string
  personDifferences: import('./temporaryPayrollLedger').TemporaryPayrollImportPersonDifference[]
  existingPeopleCount: number
  rowCount: number
  peopleCount: number
  skippedBlankRows: number
  grossPay: number
  deductionTotal: number
  netPay: number
  employerTotal: number
  personalTax: number
  /** 与上一版本相比的人员增减，整月替换时必须列明，不能悄悄少人。 */
  addedPeople: string[]
  removedPeople: string[]
  /** 没填证件号码、只能按姓名认人的行数。 */
  rowsWithoutIdCard: number
  /** 不阻断、但必须让人看见的降级与风险提示。 */
  warnings: string[]
  /** 阻断性问题：有任意一条就不允许确认导入。 */
  blockers: string[]
  issues: TemporaryPayrollIssue[]
}

export interface TemporaryPayrollImportResult {
  period: string
  importVersion: number
  rowCount: number
  peopleCount: number
  replacedVersion: number
}
