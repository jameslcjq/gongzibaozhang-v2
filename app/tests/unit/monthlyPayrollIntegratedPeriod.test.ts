import { describe, expect, it } from 'vitest'
import {
  assertIntegratedTablePeriodStates,
  type IntegratedTablePeriodState
} from '../../src/main/services/monthly-payroll/payrollPeriod'

const target = { year: 2026, month: 8 }

function state(
  worksheetName: string,
  periods: IntegratedTablePeriodState['periods'],
  invalidRows = 0
): IntegratedTablePeriodState {
  return {
    worksheetName,
    totalRows: periods.reduce((sum, period) => sum + period.rowCount, 0) + invalidRows,
    invalidRows,
    periods
  }
}

describe('一体化工资三张表期间校验', () => {
  it('三张表全部为目标月时允许生成', () => {
    expect(() =>
      assertIntegratedTablePeriodStates([
        state('在职工资', [{ ...target, rowCount: 100 }]),
        state('退休工资', [{ ...target, rowCount: 30 }]),
        state('其他工资', [])
      ], target)
    ).not.toThrow()
  })

  it('即使全局最大月份正确，也拒绝其中一张表停在旧月', () => {
    expect(() =>
      assertIntegratedTablePeriodStates([
        state('在职工资', [{ ...target, rowCount: 100 }]),
        state('退休工资', [{ year: 2026, month: 7, rowCount: 30 }]),
        state('其他工资', [])
      ], target)
    ).toThrow(/退休工资2026年7月30行/)
  })

  it('拒绝同一张表混有多个业务月份', () => {
    expect(() =>
      assertIntegratedTablePeriodStates([
        state('在职工资', [
          { ...target, rowCount: 99 },
          { year: 2026, month: 7, rowCount: 1 }
        ])
      ], target)
    ).toThrow(/在职工资2026年7月1行/)
  })

  it('拒绝业务年度或月份为空和无效的行', () => {
    expect(() =>
      assertIntegratedTablePeriodStates([state('其他工资', [], 2)], target)
    ).toThrow(/其他工资2行/)
  })
})
