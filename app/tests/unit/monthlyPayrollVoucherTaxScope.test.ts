import { describe, expect, it } from 'vitest'
import { buildVoucherSheet } from '../../src/main/services/monthly-payroll/voucherSheet'

describe('R-GZ-20261014-09 工资与保险凭证个税范围', () => {
  it('工资凭证只记在职代扣税，保险凭证仍记个税文件全额', () => {
    const sheet = buildVoucherSheet({
      unit: {
        unitFullName: '测试学校',
        budgetActiveCode: 'A',
        budgetRetiredCode: 'R',
        functionCode: 'F',
        schoolLevel: '学校',
        retiredFunctionCode: 'RF',
        retiredFunctionName: '退休'
      } as any,
      today: new Date(2026, 9, 15),
      active: {},
      socialSecurity: { byItem: {}, rowCount: 0 },
      activeTax: 20,
      insuranceTax: 50,
      actualPay: 980,
      basicActual: 980,
      teachingAge: 0,
      ruralTotal: 0,
      housing: 0,
      performance: 0,
      traffic: 0,
      survivorTotal: 0,
      retiredHousing: 0,
      salaryReimburseTotal: 1000,
      insuranceVoucherTotal: 50,
      withholdingTotal: 20,
      salaryVoucherInsurance: 20
    }, { includeSalaryVoucher: true, includeInsuranceVoucher: true })

    const taxRows = sheet.rows.filter((row) => row[7] === '代扣个人所得税' || row[7] === '个人所得税')
    expect(taxRows.find((row) => row[2] === '1')).toMatchObject({ 6: 20 })
    const insuranceTaxRows = taxRows.filter((row) => row[2] === '3')
    expect(insuranceTaxRows).toHaveLength(2)
    expect(insuranceTaxRows.every((row) => row[5] === 50)).toBe(true)

    const salaryRows = sheet.rows.filter((row) => row[2] === '1')
    const salaryDebit = salaryRows.reduce((sum, row) => sum + Number(row[5] || 0), 0)
    const salaryCredit = salaryRows.reduce((sum, row) => sum + Number(row[6] || 0), 0)
    expect(salaryDebit).toBe(salaryCredit)
  })
})
