import { describe, expect, it } from 'vitest'
import type { UnitSettings } from '../../src/shared/types'
import { resolveInsuranceImportPayee } from '../../src/main/services/monthly-payroll/insuranceImportPayee'

function unitSettings(overrides: Partial<UnitSettings> = {}): UnitSettings {
  return {
    unitFullName: '测试单位',
    unitImportCode: '001',
    schoolLevel: '小学教育',
    functionCode: '2050202',
    retiredFunctionCode: '2210202',
    retiredFunctionName: '退休提租补贴',
    budgetActiveCode: '',
    budgetRetiredCode: '',
    socialPayeeName: '五险账户',
    socialPayeeBank: '五险开户行',
    socialPayeeAccount: 'social-account',
    taxPayeeSameAsSocial: true,
    taxPayeeName: '',
    taxPayeeBank: '',
    taxPayeeAccount: '',
    housingPayeeName: '公积金账户',
    housingPayeeBank: '公积金开户行',
    housingPayeeAccount: 'housing-account',
    ...overrides
  }
}

describe('保险导入收款账户', () => {
  it('个税默认继承五险账户', () => {
    expect(resolveInsuranceImportPayee('个人所得税', unitSettings())).toEqual({
      name: '五险账户',
      bank: '五险开户行',
      account: 'social-account'
    })
  })

  it('个税可使用自定义账户，其他项目仍按原规则取值', () => {
    const unit = unitSettings({
      taxPayeeSameAsSocial: false,
      taxPayeeName: '个税账户',
      taxPayeeBank: '个税开户行',
      taxPayeeAccount: 'tax-account'
    })

    expect(resolveInsuranceImportPayee('个人所得税', unit)).toEqual({
      name: '个税账户',
      bank: '个税开户行',
      account: 'tax-account'
    })
    expect(resolveInsuranceImportPayee('住房公积金个人', unit).account).toBe('housing-account')
    expect(resolveInsuranceImportPayee('养老保险单位', unit).account).toBe('social-account')
  })
})
