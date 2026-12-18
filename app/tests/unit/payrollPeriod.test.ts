import { describe, expect, it } from 'vitest'
import {
  comparePayrollPeriod,
  decideMonthCloseWorksheetState,
  decideIntegratedAutoImport,
  nextPayrollPeriod,
  nextNaturalMonth,
  toPayrollPeriod,
  type PayrollPeriod
} from '../../src/main/services/monthly-payroll/payrollPeriod'

const p = (year: number, month: number): PayrollPeriod => ({ year, month })

describe('comparePayrollPeriod：按 (年,月) 元组比较，跨年正确', () => {
  it('同年比月', () => {
    expect(comparePayrollPeriod(p(2026, 7), p(2026, 6))).toBeGreaterThan(0)
    expect(comparePayrollPeriod(p(2026, 6), p(2026, 7))).toBeLessThan(0)
    expect(comparePayrollPeriod(p(2026, 6), p(2026, 6))).toBe(0)
  })
  it('跨年：2025年12月 < 2026年1月', () => {
    expect(comparePayrollPeriod(p(2025, 12), p(2026, 1))).toBeLessThan(0)
    expect(comparePayrollPeriod(p(2026, 1), p(2025, 12))).toBeGreaterThan(0)
  })
})

describe('nextNaturalMonth：账期前滚上界', () => {
  it('月中 → 下一个自然月', () => {
    expect(nextNaturalMonth(new Date(2026, 5, 15))).toEqual(p(2026, 7)) // 6月 → 7月
  })
  it('12月 → 次年1月', () => {
    expect(nextNaturalMonth(new Date(2026, 11, 20))).toEqual(p(2027, 1))
  })
})

describe('nextPayrollPeriod：月结按业务期间前滚', () => {
  it('不依赖当前日期，普通月份前滚', () => {
    expect(nextPayrollPeriod(p(2026, 7))).toEqual(p(2026, 8))
  })
  it('12月跨年到次年1月', () => {
    expect(nextPayrollPeriod(p(2026, 12))).toEqual(p(2027, 1))
  })
})

describe('toPayrollPeriod：容错解析业务年度/月份', () => {
  it('字符串数字可解析', () => {
    expect(toPayrollPeriod('2026', '6')).toEqual(p(2026, 6))
  })
  it('带非数字字符也能提取', () => {
    expect(toPayrollPeriod('2026年', '06月')).toEqual(p(2026, 6))
  })
  it('缺失或非法月份 → undefined', () => {
    expect(toPayrollPeriod('2026', '')).toBeUndefined()
    expect(toPayrollPeriod('2026', '13')).toBeUndefined()
    expect(toPayrollPeriod('', '6')).toBeUndefined()
  })
})

describe('本地主本月结：三张表期间必须整体一致', () => {
  const state = (worksheetName: string, totalRows: number, fromRows: number, toRows: number) => ({
    worksheetName,
    totalRows,
    fromRows,
    toRows
  })

  it('全部是月结月份时可执行封存和推进', () => {
    expect(
      decideMonthCloseWorksheetState([
        state('在职工资', 188, 188, 0),
        state('退休工资', 175, 175, 0),
        state('其他工资', 35, 35, 0)
      ])
    ).toBe('from')
  })

  it('已经全部推进到下月时允许重复归档，不会再推进一次', () => {
    expect(
      decideMonthCloseWorksheetState([
        state('在职工资', 188, 0, 188),
        state('退休工资', 175, 0, 175),
        state('其他工资', 35, 0, 35)
      ])
    ).toBe('to')
  })

  it('三张表还是上月、混月或完全为空时都不能冒充当前月', () => {
    expect(decideMonthCloseWorksheetState([state('在职工资', 188, 0, 0)])).toBe('mixed')
    expect(
      decideMonthCloseWorksheetState([
        state('在职工资', 188, 188, 0),
        state('退休工资', 175, 0, 175)
      ])
    ).toBe('mixed')
    expect(decideMonthCloseWorksheetState([])).toBe('empty')
  })
})

describe('decideIntegratedAutoImport：一体化自动入库期间护栏', () => {
  const upper = p(2026, 7) // 当前自然月假设为 6 月，上界为 7 月

  it('表为空 + 当月文件 → 放行', () => {
    const d = decideIntegratedAutoImport([p(2026, 6)], undefined, upper)
    expect(d).toEqual({ status: 'ok', period: p(2026, 6) })
  })

  it('月结前滚：文件为下月(7月)、仍在上界内 → 放行', () => {
    const d = decideIntegratedAutoImport([p(2026, 7)], p(2026, 6), upper)
    expect(d.status).toBe('ok')
  })

  it('旧文件回灌：文件早于表内最新 → stale 拒绝', () => {
    const d = decideIntegratedAutoImport([p(2026, 5)], p(2026, 6), upper)
    expect(d).toMatchObject({ status: 'stale', period: p(2026, 5), tableMax: p(2026, 6) })
  })

  it('异常未来数据：文件晚于上界 → future 拒绝', () => {
    const d = decideIntegratedAutoImport([p(2026, 9)], p(2026, 6), upper)
    expect(d).toMatchObject({ status: 'future', period: p(2026, 9) })
  })

  it('无可识别期间 → no-period 拒绝', () => {
    const d = decideIntegratedAutoImport([], p(2026, 6), upper)
    expect(d.status).toBe('no-period')
  })

  it('多个期间 → multi-period 拒绝', () => {
    const d = decideIntegratedAutoImport([p(2026, 6), p(2026, 5)], p(2026, 6), upper)
    expect(d.status).toBe('multi-period')
  })

  it('文件期间等于表内最新（同月重导）→ 放行', () => {
    const d = decideIntegratedAutoImport([p(2026, 6)], p(2026, 6), upper)
    expect(d.status).toBe('ok')
  })
})
