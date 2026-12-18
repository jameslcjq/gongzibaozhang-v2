import { beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: {
    isPackaged: true,
    getName: () => '测试',
    getPath: () => '',
    setPath: () => undefined
  },
  shell: {}
}))

let validateUpdatedSalaryInsuranceTotals: typeof import('../../src/main/services/annualAdjustmentHelpers').validateUpdatedSalaryInsuranceTotals

beforeAll(async () => {
  ;({ validateUpdatedSalaryInsuranceTotals } = await import('../../src/main/services/annualAdjustmentHelpers'))
})

const person = (values: Record<string, unknown>) => ({ values }) as any

describe('R-GZ-20261014-22 五险一金回写合计校验', () => {
  it('公积金与计划金额一致时通过', () => {
    expect(() => validateUpdatedSalaryInsuranceTotals(
      [person({ 住房公积金: 100 }), person({ 住房公积金: 50 })],
      { active: { 公积金: 150 } } as any
    )).not.toThrow()
  })

  it('公积金相差一分钱时拦截', () => {
    expect(() => validateUpdatedSalaryInsuranceTotals(
      [person({ 住房公积金: 100 }), person({ 住房公积金: 50 })],
      { active: { 公积金: 149.99 } } as any
    )).toThrow('公积金 来源合计 150.00 / 工资表合计 149.99')
  })
})
