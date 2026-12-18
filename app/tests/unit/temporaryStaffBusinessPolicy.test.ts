import { describe, expect, it } from 'vitest'
import { assertRegularDeclarationScope, assertRegularTaxScope } from '../../src/main/services/temporary-payroll/temporaryStaffBusinessPolicy'

// R-GZ-20261018-TEMP: disabled units must never pay mixed or unidentified amounts.
describe('R-GZ-20261018-TEMP formal-only output scope', () => {
  const active = { headcount: 2, personal: { unemployment: 10 }, medicalPersonalMerged: 0 }
  it('accepts a declaration matching regular headcount and deductions', () => {
    expect(() => assertRegularDeclarationScope({ unemployment: { item: 'unemployment', headcount: 2, personal: 10, employer: 10, sidesPresent: ['personal', 'employer'], unitCodes: [] } }, active)).not.toThrow()
  })
  it('rejects mixed shared insurance even when total personal amount matches', () => {
    expect(() => assertRegularDeclarationScope({ unemployment: { item: 'unemployment', headcount: 3, personal: 10, employer: 10, sidesPresent: ['personal', 'employer'], unitCodes: [] } }, active)).toThrow('无法可靠')
  })
  it('rejects amounts that cannot be accounted for by regular deductions', () => {
    expect(() => assertRegularDeclarationScope({ unemployment: { item: 'unemployment', headcount: 2, personal: 11, employer: 10, sidesPresent: ['personal', 'employer'], unitCodes: [] } }, active)).toThrow('无法可靠')
  })
  it('rejects unclassified taxpayer instead of charging the whole unit', () => {
    expect(() => assertRegularTaxScope([{ idCard: 'OUTSIDE', name: '某人', taxAmount: 5 }], ['REGULAR'])).toThrow('无法可靠')
    expect(() => assertRegularTaxScope([{ idCard: 'REGULAR', name: '某人', taxAmount: 5 }], ['REGULAR'])).not.toThrow()
  })
})
