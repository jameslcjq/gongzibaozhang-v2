import { describe, expect, it } from 'vitest'
import { resolvePersonalTaxHousingFund } from '../../src/main/services/annualAdjustmentHousingFund'

describe('R-GZ-20261014-19 个税导出公积金取值', () => {
  it('字段存在时保留明确的零，不用公式金额替换', () => {
    expect(resolvePersonalTaxHousingFund(true, 0, 130)).toBe(0)
  })

  it('字段不存在时才使用公式估算值', () => {
    expect(resolvePersonalTaxHousingFund(false, 0, 130)).toBe(130)
    expect(resolvePersonalTaxHousingFund(true, 1, 130)).toBe(1)
  })
})
