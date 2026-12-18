import { describe, expect, it, vi } from 'vitest'
import fixture from '../fixtures/payroll-deduction-classification.json'
vi.mock('../../src/main/db/connection', () => ({ all: async () => [], getDatabase: async () => ({}) }))
vi.mock('../../src/main/services/unitSettings', () => ({ readUnitSettings: async () => ({ unitFullName: '测试学校' }) }))
import { parseDeductionEvidence, splitClassifiedDeduction } from '../../src/main/services/monthly-payroll/payrollDeductionClassification'
import { reconcileActiveBackpayPeople } from '../../src/main/services/monthly-payroll/monthlyPayrollReconciliationCore'
import { buildVoucherSheet, buildSalaryVoucherUsage } from '../../src/main/services/monthly-payroll/voucherSheet'

describe('R-GZ-20261020 保险补缴与个税分开，保留原扣款', () => {
  it('有明确依据才可分离，分类不平、重复、缺来源均拒绝', () => {
    expect(parseDeductionEvidence(JSON.stringify(fixture)).entries[0].amount).toBe(95.31)
    for (const invalid of [
      { ...fixture, sourceSha256: '' },
      { ...fixture, entries: [fixture.entries[0], fixture.entries[0]] },
      { ...fixture, entries: [{ ...fixture.entries[0], amount: 95 }] }
    ]) expect(() => parseDeductionEvidence(JSON.stringify(invalid))).toThrow()
  })
  it('保险保留，个税可明确为零；原扣款不足时拒绝', () => {
    expect(splitClassifiedDeduction(95.31, 95.31)).toEqual({ tax: 0, insurance: 95.31 })
    expect(splitClassifiedDeduction(105.31, 95.31)).toEqual({ tax: 10, insurance: 95.31 })
    expect(() => splitClassifiedDeduction(0, 95.31)).toThrow()
  })
  it('补发回传按两个通道复核，遗漏或混入个税均阻断', () => {
    const entry = fixture.entries[0]
    const row: Array<string | number> = Array(24).fill(0)
    row[0] = entry.idCard; row[2] = entry.name; row[23] = -95.31
    const check = (rows: Array<Array<string | number>>) => reconcileActiveBackpayPeople({
      dataSourceMode: 'integrated', activeRows: [{ idCard: entry.idCard, name: entry.name, values: { 补扣工资: 95.31 } }],
      classifications: [entry], sheets: [{ name: '补发工资', columns: [], rows }]
    })
    expect(check([row]).issues).toEqual([])
    expect(check([]).issues.some(i => i.severity === 'error')).toBe(true)
    const wrong = [...row]; wrong[9] = -95.31; wrong[23] = 0
    expect(check([wrong]).issues.some(i => i.fieldName === '保险补缴')).toBe(true)
    expect(check([row, row]).issues.some(i => i.severity === 'error')).toBe(true)
  })
  it('保险补缴只挂往来，工资借贷平衡，本期保险付款不增加', () => {
    const active = { 保险补缴: 95.31, 保险补缴养老: 52.56, 保险补缴年金: 26.28, 保险补缴医疗: 13.14, 保险补缴失业: 3.33 }
    const sheet = buildVoucherSheet({
      unit: { unitFullName: '测试学校' } as any, today: new Date(2026, 9, 20), active,
      socialSecurity: { byItem: {}, rowCount: 0 }, activeTax: 10, insuranceTax: 10,
      actualPay: 894.69, basicActual: 894.69, teachingAge: 0, ruralTotal: 0, housing: 0,
      performance: 0, traffic: 0, survivorTotal: 0, retiredHousing: 0,
      salaryReimburseTotal: 1000, insuranceVoucherTotal: 10, withholdingTotal: 105.31, salaryVoucherInsurance: 105.31
    }, { includeSalaryVoucher: true, includeInsuranceVoucher: true })
    for (const voucher of ['1', '3']) {
      const rows = sheet.rows.filter(row => row[2] === voucher)
      expect(Math.abs(Math.round(rows.reduce((sum, row) => sum + Number(row[5]) - Number(row[6]), 0) * 100))).toBe(0)
    }
    const arrears = sheet.rows.filter(row => String(row[7]).startsWith('代扣保险补缴'))
    expect(arrears).toHaveLength(4)
    expect(arrears.reduce((sum, row) => sum + Number(row[6]), 0)).toBeCloseTo(95.31)
    expect(sheet.rows.find(row => row[2] === '3' && row[3] === '400101')?.[6]).toBe(10)
    expect(buildSalaryVoucherUsage(active, 0, 0, 894.69, 105.31, 1000)).toContain('保险补缴95.31')
  })
})
