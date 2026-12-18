import { describe, expect, it } from 'vitest'
import { formatSalaryPeriod, isSameSalaryPeriod, nextPeriod } from '../../src/shared/salaryPeriod'
/**
 * 工资期间元组。
 *
 * 这个文件曾经很厚，测的是两拨已经删掉的东西：
 *   - 「本地主本切换月」开关（2026-08-09 删）：它管的两件事都改成无条件了——
 *     覆盖保护改由「空表全量、非空只增不改」约束写入路径本身
 *     （见 integratedSalaryImportMode.test.ts），月结结转历史 + 推进下月成了固定动作；
 *   - 「月结验收比对」纯函数（2026-09-19 删）：普通月结不要求验收比对，
 *     那套算法从来没接到任何调用路径上。
 * 剩下的就是期间元组本身，月份滚动跨年是唯一值得钉住的点。
 */

describe('工资期间元组', () => {
  it('月份滚动跨年正确', () => {
    expect(nextPeriod({ year: 2026, month: 7 })).toEqual({ year: 2026, month: 8 })
    expect(nextPeriod({ year: 2026, month: 12 })).toEqual({ year: 2027, month: 1 })
  })

  it('同月判断与展示', () => {
    expect(isSameSalaryPeriod({ year: 2026, month: 8 }, { year: 2026, month: 8 })).toBe(true)
    expect(isSameSalaryPeriod({ year: 2026, month: 8 }, { year: 2026, month: 9 })).toBe(false)
    expect(formatSalaryPeriod({ year: 2026, month: 8 })).toBe('2026年8月')
  })
})
