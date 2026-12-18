import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getName: () => '老九工资报账系统', setPath: () => {}, isPackaged: false },
  shell: { openPath: async () => '' }
}))

import {
  calculateHousingFundAmount,
  calculatePersonalInsuranceAmounts,
  calculateSocialInsuranceBase,
  calculateSocialInsuranceBaseRaw,
  decideIntegratedUpdate,
  inferInsuranceField,
  inferInsuranceKindFromRate,
  normalizeInsuranceRate
} from '../../src/main/services/annualAdjustmentHelpers'

describe('annualAdjustmentHelpers 纯函数特征测试', () => {
  it('社保基数、公积金与个人四险计算口径', () => {
    const fields: Record<string, number> = {
      岗位工资: 2100,
      薪级工资: 1200,
      '教（工）龄补贴': 200,
      岗位津贴: 700,
      生活补贴: 700,
      住房补贴: 500,
      交通费: 100
    }
    const sumField = (name: string) => fields[name] ?? 0
    // raw = 2100 + 1200 + 200 + 700 + 700 + (1400 * 3 / 7 = 600) = 5500
    expect(calculateSocialInsuranceBaseRaw(sumField)).toBe(5500)
    expect(calculateSocialInsuranceBase(sumField)).toBe(5500)
    // housing base = 5500 + 500 + 100 + (3300 / 12 = 275) = 6375; * 0.12 = 765
    expect(calculateHousingFundAmount(sumField)).toBe(765)
    expect(calculatePersonalInsuranceAmounts(sumField)).toEqual({
      pension: 440,
      annuity: 220,
      medical: 115,
      unemployment: 27.5
    })
  })

  it('社保基数见分进元取整', () => {
    const fields: Record<string, number> = { 岗位工资: 1000.01 }
    expect(calculateSocialInsuranceBase((k) => fields[k] ?? 0)).toBe(1001)
  })

  it('费率标准化与险种/字段推断', () => {
    expect(normalizeInsuranceRate(' 8.00% ')).toBe('8%')
    expect(normalizeInsuranceRate('0.50%')).toBe('0.5%')
    expect(inferInsuranceKindFromRate('8.0%')).toBe('pension')
    expect(inferInsuranceKindFromRate('4%')).toBe('annuity')
    expect(inferInsuranceKindFromRate('0.5%')).toBe('unemployment')
    expect(inferInsuranceKindFromRate('2%')).toBe('medical-basic')
    expect(inferInsuranceKindFromRate('100%')).toBe('medical-large')
    expect(inferInsuranceKindFromRate('3%')).toBe('unknown')

    expect(inferInsuranceField({ sourceKind: 'pension' } as never)).toBe('养老保险缴费')
    expect(inferInsuranceField({ sourceKind: 'annuity' } as never)).toBe('职业年金缴费')
    expect(inferInsuranceField({ sourceKind: 'unemployment' } as never)).toBe('失业保险')
    expect(inferInsuranceField({ sourceKind: 'medical-basic' } as never)).toBe('医疗保险')
    expect(inferInsuranceField({ sourceKind: 'medical-large' } as never)).toBe('医疗保险')
    expect(inferInsuranceField({ sourceKind: 'unknown' } as never)).toBeUndefined()
  })

  it('decideIntegratedUpdate 单批次沿用、多批次拦截、零值清空与 001 优先', () => {
    const rows = [
      { id: 1, batch: '001', 养老保险缴费: 0 },
      { id: 2, batch: '002', 养老保险缴费: 300 }
    ]
    const reuse = decideIntegratedUpdate(rows, '养老保险缴费', 450, 'batch')
    expect(reuse.ok).toBe(true)
    if (reuse.ok) expect(reuse.updates).toEqual([{ rowId: 2, value: 450 }])

    const zero = decideIntegratedUpdate(rows, '养老保险缴费', 0, 'batch')
    expect(zero.ok).toBe(true)
    if (zero.ok) {
      expect(zero.updates).toEqual([
        { rowId: 1, value: 0 },
        { rowId: 2, value: 0 }
      ])
    }

    const multi = decideIntegratedUpdate(
      [
        { id: 1, batch: '001', 养老保险缴费: 100 },
        { id: 2, batch: '002', 养老保险缴费: 200 }
      ],
      '养老保险缴费',
      450,
      'batch'
    )
    expect(multi.ok).toBe(false)

    const fallback001 = decideIntegratedUpdate(
      [
        { id: 10, batch: '002', 养老保险缴费: 0 },
        { id: 11, batch: '001', 养老保险缴费: 0 }
      ],
      '养老保险缴费',
      450,
      'batch'
    )
    expect(fallback001.ok).toBe(true)
    if (fallback001.ok) expect(fallback001.updates).toEqual([{ rowId: 11, value: 450 }])
  })
})
