/**
 * 工资期间元组（年 + 月）。
 *
 * 前身是 `localMasterCutover.ts`：那里有个「本地主本切换月」开关，用来判断某个月份
 * 该不该让一体化导出覆盖本地三张表、以及月结要不要自动结转历史。开关已于 2026-08-09
 * 删除，两件事都改成无条件：
 *
 *   - 覆盖保护 → 「空表全量、非空只增不改」（`integratedSalaryImportMode.ts`），
 *     那是针对写入路径本身的约束，比按期间判断更直接；
 *   - 月结自动结转历史 + 推进下月 → 月结的固定动作，不再需要开关。
 *
 * 本文件只留期间元组和月份推进，不含任何模式判断。
 */

export type SalaryPeriod = { year: number; month: number }

/** 月份滚动：返回下一个自然月。 */
export function nextPeriod(period: SalaryPeriod): SalaryPeriod {
  return period.month >= 12
    ? { year: period.year + 1, month: 1 }
    : { year: period.year, month: period.month + 1 }
}

export function formatSalaryPeriod(period: SalaryPeriod): string {
  return `${period.year}年${period.month}月`
}

export function isSameSalaryPeriod(left: SalaryPeriod, right: SalaryPeriod): boolean {
  return left.year === right.year && left.month === right.month
}
