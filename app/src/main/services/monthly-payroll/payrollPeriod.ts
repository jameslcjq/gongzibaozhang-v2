// 工资业务期间（年 + 月）的纯函数工具与“一体化自动入库”期间护栏的决策逻辑。
// 抽成无副作用模块，便于单测钉住护栏行为（旧文件回灌拦截 / 月结前滚放行 / 跨年比较）。

export type PayrollPeriod = { year: number; month: number }

export type IntegratedTablePeriodState = {
  worksheetName: string
  totalRows: number
  invalidRows: number
  periods: Array<PayrollPeriod & { rowCount: number }>
}

export function comparePayrollPeriod(left: PayrollPeriod, right: PayrollPeriod): number {
  if (left.year !== right.year) return left.year - right.year
  return left.month - right.month
}

export function nextNaturalMonth(now: Date = new Date()): PayrollPeriod {
  return nextPayrollPeriod({ year: now.getFullYear(), month: now.getMonth() + 1 })
}

/** 由明确业务期间前滚一个自然月；不依赖电脑当前日期。 */
export function nextPayrollPeriod(period: PayrollPeriod): PayrollPeriod {
  return period.month >= 12
    ? { year: period.year + 1, month: 1 }
    : { year: period.year, month: period.month + 1 }
}

export function formatPayrollPeriod(period: PayrollPeriod): string {
  return `${period.year}年${period.month}月`
}

export function parsePeriodInt(value: unknown): number {
  if (value === null || value === undefined || value === '') return 0
  if (typeof value === 'number') {
    return Number.isInteger(value) && value > 0 ? value : 0
  }
  const matched = String(value).match(/^\s*(\d+)(?:\.0+)?\s*[年月]?\s*$/)
  if (!matched) return 0
  const parsed = Number(matched[1])
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : 0
}

export function toPayrollPeriod(yearValue: unknown, monthValue: unknown): PayrollPeriod | undefined {
  const year = parsePeriodInt(yearValue)
  const month = parsePeriodInt(monthValue)
  if (!year || !month || month < 1 || month > 12) return undefined
  return { year, month }
}

/**
 * 三张工资表是“当前月工作区”，生成报账时不能只看全局最大月份：只要其中一张表
 * 还停在旧月，或同一张表里混入其他月份，后续全表聚合就会把不同月份算在一起。
 */
export function assertIntegratedTablePeriodStates(
  states: IntegratedTablePeriodState[],
  targetDate: PayrollPeriod
): void {
  const invalid = states.filter((state) => state.invalidRows > 0)
  if (invalid.length > 0) {
    throw new Error(
      `三张工资表存在业务年度/月份为空或无效的数据，不能生成报账：${invalid
        .map((state) => `${state.worksheetName}${state.invalidRows}行`)
        .join('、')}。请先修正月份。`
    )
  }

  const mismatches = states
    .flatMap((state) => state.periods.map((period) => ({ ...period, worksheetName: state.worksheetName })))
    .filter((period) => comparePayrollPeriod(period, targetDate) !== 0)
  if (mismatches.length > 0) {
    const detail = mismatches
      .map((period) => `${period.worksheetName}${period.year}年${period.month}月${period.rowCount}行`)
      .join('、')
    throw new Error(
      `三张工资表必须全部为${targetDate.year}年${targetDate.month}月数据，当前还有：${detail}。` +
        '请先完成上月月结或修正表内业务月份后再生成。'
    )
  }
}

export type MonthCloseWorksheetPeriodState = {
  worksheetName: string
  totalRows: number
  fromRows: number
  toRows: number
}

/**
 * 判断月结时三张表整体处在哪个期间。
 * 本地主本只允许“全部仍在本月”或“已经全部推进到下月”，混月和空表都不能假装月结成功。
 */
export function decideMonthCloseWorksheetState(
  states: MonthCloseWorksheetPeriodState[]
): 'empty' | 'from' | 'to' | 'mixed' {
  const totalRows = states.reduce((sum, item) => sum + item.totalRows, 0)
  if (totalRows === 0) return 'empty'
  const fromRows = states.reduce((sum, item) => sum + item.fromRows, 0)
  if (fromRows === totalRows) return 'from'
  const toRows = states.reduce((sum, item) => sum + item.toRows, 0)
  if (toRows === totalRows) return 'to'
  return 'mixed'
}

export type IntegratedAutoImportDecision =
  | { status: 'ok'; period: PayrollPeriod }
  | { status: 'no-period' }
  | { status: 'multi-period'; periods: PayrollPeriod[] }
  | { status: 'future'; period: PayrollPeriod; upperBound: PayrollPeriod }
  | { status: 'stale'; period: PayrollPeriod; tableMax: PayrollPeriod }

// 一体化三张工资表自动入库的期间护栏（纯决策）：
// - 文件必须能识别出单一业务期间（no-period / multi-period 拒绝）；
// - 不得晚于允许的最新期间（future 拒绝，挡异常未来数据）；
// - 不得早于目标表已有的最新期间（stale 拒绝，挡旧文件回灌）。
// 上界通常传“下一个自然月”，为月结后中转数据前滚、再导入下月初始化文件留口子。
export function decideIntegratedAutoImport(
  filePeriods: PayrollPeriod[],
  tableMax: PayrollPeriod | undefined,
  upperBound: PayrollPeriod
): IntegratedAutoImportDecision {
  if (filePeriods.length === 0) return { status: 'no-period' }
  if (filePeriods.length > 1) return { status: 'multi-period', periods: filePeriods }
  const period = filePeriods[0]
  if (comparePayrollPeriod(period, upperBound) > 0) {
    return { status: 'future', period, upperBound }
  }
  if (tableMax && comparePayrollPeriod(period, tableMax) < 0) {
    return { status: 'stale', period, tableMax }
  }
  return { status: 'ok', period }
}
