/**
 * 退休房补的纯规则：年度核算、执行判断、月度变动比较。
 *
 * 方案见 `docs/已实施-退休转换与一体化回传.md`。这里不碰数据库，
 * 所有取数都由调用方完成，便于单测把每条业务口径钉住。
 *
 * 三个时间口径不能混用：
 *   - 年度核算的「上年房补」取上年 12 月历史；
 *   - 月度变动文件拿本月退休工资与上月封存比较；
 *   - 追溯补发月份由用户核算，不在这里推导。
 */

export type HousingAmount =
  | { state: 'missing' }
  | { state: 'invalid'; raw: string }
  | { state: 'value'; value: number }

/**
 * 读一个金额，区分「没有值」「写了但读不懂」「明确的数」。
 * 空值绝不自动当成 0：缺失与明确记录的 0 在房补核算里含义不同。
 */
export function parseHousingAmount(value: unknown): HousingAmount {
  if (value === null || value === undefined) return { state: 'missing' }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? { state: 'value', value } : { state: 'invalid', raw: String(value) }
  }
  const raw = String(value).trim()
  if (!raw) return { state: 'missing' }
  const parsed = Number(raw.replace(/,/g, ''))
  return Number.isFinite(parsed) ? { state: 'value', value: parsed } : { state: 'invalid', raw }
}

export function formatHousingAmount(amount: HousingAmount): string {
  if (amount.state === 'missing') return '空'
  if (amount.state === 'invalid') return amount.raw
  return String(amount.value)
}

/**
 * 新退休房补 = ⌈(上年房补 + 基本养老金) × 0.2⌉，见分进元。
 *
 * 先把和折成整数分再算：浮点直接乘 0.2 会出现 1000.0000000000001，
 * 被向上取整成 1001——正好整元的结果凭空多出 1 元。
 */
export function calcAnnualHousingSubsidy(previousHousing: number, pension: number): number {
  const totalCents = Math.round((previousHousing + pension) * 100)
  // × 0.2 = × 2 / 10；再换成元：÷ 100。整数运算后只做一次除法。
  return Math.ceil((totalCents * 2) / 1000)
}

export type AnnualHousingSkipReason =
  | 'no-previous-record'
  | 'previous-conflict'
  | 'previous-invalid'
  | 'no-pension'
  | 'pension-conflict'
  | 'pension-invalid'
  | 'current-conflict'

export type AnnualHousingDecision =
  | {
      kind: 'calculate'
      previousHousing: number
      pension: number
      target: number
    }
  | {
      kind: 'skip'
      reason: AnnualHousingSkipReason
      message: string
    }

/**
 * 单人年度核算判断。自动核算的条件：上年 12 月退休记录唯一、房补大于 0，
 * 且本期基本养老金取数唯一有效。其余一律跳过交人工核实。
 *
 * 0 值跳过的理由是：0 不能充分证明已经核定过（12 月当月才转退休的人会被清零），
 * 不是断言 0 就等于没核定。
 */
export function decideAnnualHousing(input: {
  previousRecords: HousingAmount[]
  pensionRecords: HousingAmount[]
  currentRowCount: number
}): AnnualHousingDecision {
  if (input.currentRowCount > 1) {
    return { kind: 'skip', reason: 'current-conflict', message: '退休工资中该人员有多条记录，无法确定写入哪一条，请人工核实' }
  }
  if (input.previousRecords.length === 0) {
    return {
      kind: 'skip',
      reason: 'no-previous-record',
      message: '无上年12月退休记录（可能是新退休或历史缺失），请人工核实'
    }
  }
  if (input.previousRecords.length > 1) {
    return { kind: 'skip', reason: 'previous-conflict', message: '上年12月有多条退休记录，无法确定基数，请人工核实' }
  }
  const previous = input.previousRecords[0]
  if (previous.state !== 'value' || previous.value <= 0) {
    return {
      kind: 'skip',
      reason: 'previous-invalid',
      message: `上年12月房补为「${formatHousingAmount(previous)}」，基数无效，请人工核实`
    }
  }
  if (input.pensionRecords.length === 0) {
    return { kind: 'skip', reason: 'no-pension', message: '人员明细导出中没有该人员本期的基本养老金，保留当前金额' }
  }
  if (input.pensionRecords.length > 1) {
    return { kind: 'skip', reason: 'pension-conflict', message: '该人员本期基本养老金有多条记录，不取第一条也不求和，请人工核实' }
  }
  const pension = input.pensionRecords[0]
  if (pension.state !== 'value' || pension.value <= 0) {
    return {
      kind: 'skip',
      reason: 'pension-invalid',
      message: `基本养老金为「${formatHousingAmount(pension)}」，无法核算，请人工核实`
    }
  }
  return {
    kind: 'calculate',
    previousHousing: previous.value,
    pension: pension.value,
    target: calcAnnualHousingSubsidy(previous.value, pension.value)
  }
}

export type RetireeHousingRow = {
  idCard: string
  name: string
  categoryCode: string
  categoryName: string
  batchCode: string
  housing: HousingAmount
}

export type RetireeHousingChange = {
  row: RetireeHousingRow
  previous: number
  current: number
}

export type RetireeHousingDiffResult = {
  /** 住房补贴与上月不同、要进变动文件的行（包括非零改为零）。 */
  changes: RetireeHousingChange[]
  /** 新退休当月（上月不在退休表）、本月为 0：按转退休流程处理，不生成清零行。 */
  newRetireeZero: RetireeHousingRow[]
  /** 本月住房补贴缺失或读不懂，不能判断。 */
  invalidCurrent: RetireeHousingRow[]
  /** 上月记录有多条或读不懂，无法比较。 */
  unresolvedPrevious: RetireeHousingRow[]
  /** 上月没有封存（整期缺失）——不能当成"无变化"。 */
  baselineMissing: boolean
}

/**
 * 月度变动比较：本月退休工资 vs 上月封存。
 *
 * 上月封存只证明本地认可过那个数，不证明一体化已经收到；
 * 所以这里只回答"本地相对上月变没变"，推没推成功由推送记录另行提醒。
 */
export function diffRetireeHousing(input: {
  current: RetireeHousingRow[]
  previous: RetireeHousingRow[] | null
}): RetireeHousingDiffResult {
  const result: RetireeHousingDiffResult = {
    changes: [],
    newRetireeZero: [],
    invalidCurrent: [],
    unresolvedPrevious: [],
    baselineMissing: input.previous === null
  }
  if (input.previous === null) return result

  const previousByIdCard = new Map<string, RetireeHousingRow[]>()
  for (const row of input.previous) {
    const list = previousByIdCard.get(row.idCard) ?? []
    list.push(row)
    previousByIdCard.set(row.idCard, list)
  }

  for (const row of input.current) {
    if (row.housing.state !== 'value') {
      result.invalidCurrent.push(row)
      continue
    }
    const previousRows = previousByIdCard.get(row.idCard) ?? []
    if (previousRows.length === 0) {
      if (row.housing.value === 0) {
        result.newRetireeZero.push(row)
      } else {
        // 上月不在退休表、本月已有金额（例如新退休后首次核定跨过了一个月）：属于变化。
        result.changes.push({ row, previous: 0, current: row.housing.value })
      }
      continue
    }
    const sameBatch = previousRows.filter((item) => item.batchCode === row.batchCode)
    const candidates = sameBatch.length ? sameBatch : previousRows
    if (candidates.length > 1) {
      result.unresolvedPrevious.push(row)
      continue
    }
    const previous = candidates[0].housing
    if (previous.state === 'invalid') {
      result.unresolvedPrevious.push(row)
      continue
    }
    const previousValue = previous.state === 'value' ? previous.value : 0
    if (!sameMoney(previousValue, row.housing.value)) {
      result.changes.push({ row, previous: previousValue, current: row.housing.value })
    }
  }
  return result
}

export function sameMoney(left: number, right: number): boolean {
  return Math.round(left * 100) === Math.round(right * 100)
}

/** 退休类工资类别：退休工资表里的行政退休、事业退休，以及离休。 */
export function isRetireeSalaryCategory(value: string): boolean {
  return /退休|离休/.test(value)
}

export const RETIREE_CATEGORY_CODES: Readonly<Record<string, string>> = {
  行政离休: '003',
  行政退休: '004',
  事业离休: '005',
  事业退休: '006'
}

/**
 * 从「006事业退休」「事业退休」「006」这类写法里解析出类别编码与名称。
 * 认不出的返回空编码，由调用方停止生成对应文件。
 */
export function resolveRetireeCategory(code: string, name: string): { code: string; name: string } {
  const cleanName = String(name ?? '').replace(/^\[?\d{3}\]?/, '').trim()
  const cleanCode = String(code ?? '').replace(/\D/g, '')
  const byName = Object.entries(RETIREE_CATEGORY_CODES).find(([label]) => cleanName.includes(label))
  if (byName) {
    if (cleanCode && cleanCode !== byName[1]) return { code: '', name: cleanName }
    return { code: byName[1], name: byName[0] }
  }
  const byCode = Object.entries(RETIREE_CATEGORY_CODES).find(([, value]) => value === cleanCode)
  if (byCode) return { code: byCode[1], name: byCode[0] }
  return { code: '', name: cleanName }
}
