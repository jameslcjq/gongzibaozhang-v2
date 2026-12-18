import { describe, expect, it, vi } from 'vitest'
import { partitionPayrollTax } from '../../src/main/services/temporary-payroll/temporaryStaffBusinessPolicy'
import { allocateCurrentInsurance, SocialActiveDiffPendingError } from '../../src/main/services/monthly-payroll/monthlyPayrollInsuranceAllocation'
import { INSURANCE_ITEMS } from '../../src/shared/temporaryPayroll'
import { computeTemporaryPayrollLedgerRowTotals, type TemporaryPayrollLedgerRowInput } from '../../src/shared/temporaryPayrollLedger'
import fixture from '../fixtures/payroll-scope-current.json'
import { buildVoucherSheet, departmentEconomicSubjectForSocialItem } from '../../src/main/services/monthly-payroll/voucherSheet'
import type { UnitSettings } from '../../src/shared/types'
import type { SocialSecuritySummary, TaxSummary } from '../../src/main/services/monthly-payroll/monthlyPayrollTypes'
const scopeState = vi.hoisted(() => ({
  missingInsurancePeriod: '' as string,
  periods: [] as string[],
  salaryPeriodMode: 'previous-month' as 'current-month' | 'previous-month',
  extraArrearsRows: [] as Array<Record<string, unknown>>
}))
vi.mock('../../src/main/services/temporary-payroll/activeSideTotals', () => ({ loadActiveSideTotals: async () => active }))
vi.mock('../../src/main/services/temporary-payroll/declarationWorkbook', () => ({
  parseDeclarationWorkbook: async () => ({
    rows: [
      ...declarations(),
      { ...declarations()[0], periodStart: '2026-09', periodEnd: '2026-09', amount: 7.25, contributionBase: 90450, serialNumber: 'SN-ACT' },
      ...scopeState.extraArrearsRows
    ]
  })
}))
vi.mock('../../src/main/services/temporary-payroll/temporaryPayrollLedgerService', () => ({
  readTemporaryPayrollUnitContext: async () => ({
    enabled: true,
    unitKey: 'fixture',
    unitName: '沭阳塘沟高级中学',
    schoolHireSalaryPeriodMode: scopeState.salaryPeriodMode
  }),
  readTemporaryPayrollStoredPeriod: async (_unit: string, period: string) => {
    const previousReads = scopeState.periods.filter(value => value === period).length
    scopeState.periods.push(period)
    return scopeState.missingInsurancePeriod === period && previousReads > 0 ? undefined : { id: 1 }
  },
  readTemporaryPayrollLedgerRows: async () => schoolRows()
}))
import { assertPayrollOutputPersonnelScope, PayrollArrearsAttributionReviewRequired } from '../../src/main/services/temporary-payroll/temporaryStaffOutputScope'

const active = { headcount: 2, idCards: ['A', 'B'], personal: { 'pension-institution': 20, annuity: 10, unemployment: 2 }, medicalPersonalMerged: 8 }
const school = (): TemporaryPayrollLedgerRowInput => ({ rowIndex: 1, idCard: 'C', name: '虚构丙', department: '', jobTitle: '', businessType: '', bankName: '', bankAccount: '', taxIncomeCategory: '', earnings: {}, personalInsurance: { ...fixture.schoolPersonal }, employerInsurance: { ...fixture.schoolEmployer }, otherDeductions: { personalTax: 3 }, coverage: { pension: true, medical: true, unemployment: true, injury: true, maternity: true }, bases: {}, remark: '' })
const schoolRows = () => { const row = school(); return [{ ...row, amountSources: {}, totals: computeTemporaryPayrollLedgerRowTotals(row) }] }
const declarations = () => fixture.items.flatMap(([key, count, personal, employer], index) => {
  const item = INSURANCE_ITEMS.find(def => def.key === key)!
  return item.sides.map(side => ({ rowIndex: index * 2 + (side === 'personal' ? 1 : 2), unitCode: 'TEST', periodStart: fixture.period, periodEnd: fixture.period, headcount: Number(count), chargeType: '正常应缴', projectName: '', itemName: `${item.label}（${side === 'personal' ? '个人缴纳' : '单位缴纳'}）`, amount: Number(side === 'personal' ? personal : employer) }))
})

describe('R-GZ-20261019-SCOPE 本期人员分流', () => {
  it('separates school tax by normalized identity without changing input', () => {
    const rows = [{ idCard: ' A ', name: '虚构甲', taxAmount: 12, rowNumber: 2 }, { idCard: 'b', name: '虚构乙', taxAmount: 3, rowNumber: 3 }]
    const split = partitionPayrollTax(rows, ['A'], ['B'])
    expect(split.regular.map(row => row.taxAmount)).toEqual([12])
    expect(split.school.map(row => row.taxAmount)).toEqual([3])
    expect(rows).toHaveLength(2)
  })
  it('blocks unknown, duplicate and overlapping identities with a specific reason', () => {
    const row = { idCard: 'X', name: '虚构', taxAmount: 3, rowNumber: 8 }
    expect(() => partitionPayrollTax([row], ['A'], ['B'])).toThrow('第8行')
    expect(() => partitionPayrollTax([row, row], ['X'], [])).toThrow('重复')
    expect(() => partitionPayrollTax([row], ['X'], ['X'])).toThrow('同时')
    expect(() => partitionPayrollTax([{ ...row, taxAmount: -3 }], [], ['X'])).toThrow('校聘退税')
  })
  it('ignores old unknown items and splits only independently reconciled current amounts', () => {
    const rows = declarations()
    rows.push({ ...rows[0], periodStart: '2026-09', periodEnd: '2026-09', itemName: '历史未知项目', amount: 999 })
    const result = allocateCurrentInsurance(rows, fixture.period, active, schoolRows(), 3)
    expect(result.rowCount).toBe(declarations().length)
    expect(result.schoolHire).toMatchObject({ personal: 10, employer: 21, tax: 3 })
    expect(Object.values(result.byItem).reduce((a, b) => a + b, 0)).toBe(153)
    expect(Object.values(result.schoolHire!.regularByItem).reduce((a, b) => a + b, 0)).toBe(122)
  })
  it('reports current headcount and money differences by default, and only relaxes active-vs-declaration diff when allowActiveDiff is explicitly enabled', () => {
    // 默认严格硬阻断
    expect(() => allocateCurrentInsurance(declarations(), fixture.period, { ...active, headcount: 1 }, schoolRows(), 0)).toThrow('申报2人，在职1人')
    expect(() => allocateCurrentInsurance(declarations(), fixture.period, { ...active, medicalPersonalMerged: 7 }, schoolRows(), 0)).toThrow('差1元')
    expect(() => allocateCurrentInsurance(declarations(), fixture.period, active, [], 0)).toThrow('无法可靠')

    // 显式确认放行时：在职人数/金额双向差异降级为提醒并按实际申报扣减校聘入账，校聘专属不符或分摊为负仍硬阻断
    const headcountDiff = allocateCurrentInsurance(declarations(), fixture.period, { ...active, headcount: 1 }, schoolRows(), 0, { allowActiveDiff: true })
    expect(headcountDiff.allocationWarnings?.join('\n')).toContain('申报2人，在职1人')
    const moneyDiff = allocateCurrentInsurance(declarations(), fixture.period, { ...active, medicalPersonalMerged: 7, personal: { ...active.personal, unemployment: 3 } }, schoolRows(), 0, { allowActiveDiff: true })
    expect(moneyDiff.allocationWarnings?.join('\n')).toContain('差1元')
    expect(moneyDiff.allocationWarnings?.join('\n')).toContain('失业保险个人金额不符')
    expect(Object.values(moneyDiff.schoolHire!.regularByItem).reduce((a, b) => a + b, 0)).toBe(122)

    // 申报小于在职工资（负差额）同样可进入待确认并按实际申报入账
    expect(() => allocateCurrentInsurance(
      declarations(),
      fixture.period,
      { ...active, medicalPersonalMerged: 10, personal: { ...active.personal, unemployment: 5 } },
      schoolRows(),
      0,
      { collectActiveDiffs: true }
    )).toThrow(SocialActiveDiffPendingError)
    const negativeDiff = allocateCurrentInsurance(
      declarations(),
      fixture.period,
      { ...active, medicalPersonalMerged: 10, personal: { ...active.personal, unemployment: 5 } },
      schoolRows(),
      0,
      { allowActiveDiff: true }
    )
    expect(negativeDiff.allocationWarnings?.join('\n')).toContain('差-2元')
    expect(negativeDiff.allocationWarnings?.join('\n')).toContain('差-3.00元')
    expect(Object.values(negativeDiff.schoolHire!.regularByItem).reduce((a, b) => a + b, 0)).toBe(122)

    const badSchool = schoolRows()
    badSchool[0].personalInsurance['pension-enterprise'] = 999
    expect(() => allocateCurrentInsurance(declarations(), fixture.period, active, badSchool, 0, { allowActiveDiff: true })).toThrow('分摊为负')
    expect(() => allocateCurrentInsurance(declarations(), fixture.period, active, badSchool, 0, { collectActiveDiffs: true })).toThrow('分摊为负')
  })
  it('blocks missing sides, current adjustments, invalid periods and incomplete school evidence', () => {
    const rows = declarations()
    expect(() => allocateCurrentInsurance(rows.slice(1), fixture.period, active, schoolRows(), 0)).toThrow('缺少本期申报行')
    expect(() => allocateCurrentInsurance(rows.map((r, i) => i ? r : { ...r, chargeType: '补缴' }), fixture.period, active, schoolRows(), 0)).toThrow('补缴退费')
    expect(() => allocateCurrentInsurance(rows.map((r, i) => i ? r : { ...r, periodStart: '' }), fixture.period, active, schoolRows(), 0)).toThrow('缺少有效所属期')
    const missing = schoolRows(); missing[0].employerInsurance['medical-basic'] = null
    expect(() => allocateCurrentInsurance(rows, fixture.period, active, missing, 0)).toThrow('缺少有效金额')
  })
  it('keeps school funds and tax out of the formal accounting subjects, with balanced financial and budget entries', () => {
    const socialSecurity = allocateCurrentInsurance(declarations(), fixture.period, active, schoolRows(), 3)
    const unit = { unitFullName: '沭阳塘沟高级中学', budgetActiveCode: 'FORMAL', functionCode: '2050204', schoolLevel: '高中教育' } as UnitSettings
    const sheet = buildVoucherSheet({ unit, today: new Date(2026, 9, 1), active: {}, socialSecurity, activeTax: 12, insuranceTax: 15, actualPay: 0, basicActual: 0, teachingAge: 0, ruralTotal: 0, housing: 0, performance: 0, traffic: 0, survivorTotal: 0, retiredHousing: 0, salaryReimburseTotal: 0, insuranceVoucherTotal: 168, withholdingTotal: 0, salaryVoucherInsurance: 0 }, { includeSalaryVoucher: false, includeInsuranceVoucher: true })
    const get = (code: string) => sheet.rows.filter(r => r[3] === code)
    expect(get('400101')[0][6]).toBe(134)
    expect(get('410102')[0][6]).toBe(34)
    expect(get('210207')[0][5]).toBe(3)
    expect(get('2307').find(r => r[11] === '001031')?.[5]).toBe(10)
    expect(get('7201010103')[0]).toMatchObject({ 5: 34, 25: '2', 49: '30199' })
    for (const budget of [false, true]) {
      const rows = sheet.rows.filter(r => /^[67]/.test(String(r[3])) === budget)
      expect(rows.reduce((sum, r) => sum + Number(r[5]) - Number(r[6]), 0)).toBe(0)
    }
    expect(departmentEconomicSubjectForSocialItem('校聘企业职工养老保险个人').code).toBe('30199')
  })
  it('uses the configured school-hire salary month for both tax and insurance allocation', async () => {
    scopeState.missingInsurancePeriod = ''; scopeState.periods = []; scopeState.salaryPeriodMode = 'previous-month'
    const tax: TaxSummary = { rows: [{ idCard: 'A', name: '虚构甲', taxAmount: 12, rowNumber: 2 }, { idCard: 'C', name: '虚构丙', taxAmount: 3, rowNumber: 3 }], totalTax: 15, missingIdCards: [], periods: [] }
    const social: SocialSecuritySummary = { byItem: {}, rowCount: 0, periods: [] }
    await assertPayrollOutputPersonnelScope('2026-10', '/fixture.xls', tax, undefined, social)
    expect(scopeState.periods).toEqual(['2026-09', '2026-09'])
    expect(tax.totalTax).toBe(15)
    expect(tax.rows).toHaveLength(2)
    expect(tax.schoolHireTax).toBe(3)
    expect(social.arrearsImportItems).toEqual([[`补缴${INSURANCE_ITEMS.find(item => item.key === fixture.items[0][0])!.label}（个人）`, 7.25]])
    expect(social.schoolHire).toMatchObject({ personal: 10, employer: 21, tax: 3 })

    // 校验带补缴行的凭证 3 财务会计与预算会计双平衡，且在职补缴不误标校聘
    const unit = { unitFullName: '沭阳塘沟高级中学', budgetActiveCode: 'FORMAL', functionCode: '2050204', schoolLevel: '高中教育' } as UnitSettings
    const voucherWithArrears = buildVoucherSheet(
      {
        unit,
        today: new Date(2026, 9, 1),
        active: {},
        socialSecurity: social,
        activeTax: 12,
        insuranceTax: 15,
        actualPay: 0,
        basicActual: 0,
        teachingAge: 0,
        ruralTotal: 0,
        housing: 0,
        performance: 0,
        traffic: 0,
        survivorTotal: 0,
        retiredHousing: 0,
        salaryReimburseTotal: 0,
        insuranceVoucherTotal: 168 + 7.25,
        withholdingTotal: 0,
        salaryVoucherInsurance: 0
      },
      { includeSalaryVoucher: false, includeInsuranceVoucher: true }
    )
    expect(voucherWithArrears.rows.some(r => String(r[7]).includes('补缴机关事业单位基本养老保险（个人）'))).toBe(true)
    for (const budget of [false, true]) {
      const rows = voucherWithArrears.rows.filter(r => /^[67]/.test(String(r[3])) === budget)
      expect(rows.reduce((sum, r) => sum + Number(r[5]) - Number(r[6]), 0)).toBeCloseTo(0, 2)
    }

    // 凭证 1 借贷不平时必须报错拦截
    expect(() => buildVoucherSheet(
      {
        unit,
        today: new Date(2026, 9, 1),
        active: {},
        activeTax: 0,
        actualPay: 1800,
        basicActual: 0,
        teachingAge: 0,
        ruralTotal: 0,
        housing: 0,
        performance: 0,
        traffic: 0,
        survivorTotal: 0,
        retiredHousing: 2000,
        salaryReimburseTotal: 2000,
        insuranceVoucherTotal: 0,
        withholdingTotal: 0,
        salaryVoucherInsurance: 0
      },
      { includeSalaryVoucher: true, includeInsuranceVoucher: false }
    )).toThrow('借贷不平')
    scopeState.periods = []; scopeState.salaryPeriodMode = 'current-month'
    await assertPayrollOutputPersonnelScope('2026-10', '/fixture.xls', tax)
    expect(scopeState.periods).toEqual(['2026-09', '2026-10'])

    scopeState.missingInsurancePeriod = '2026-09'; scopeState.periods = []; scopeState.salaryPeriodMode = 'previous-month'
    await expect(assertPayrollOutputPersonnelScope('2026-10', '/fixture.xls', tax)).rejects.toThrow('2026-09校聘工资台账未保存')
    scopeState.missingInsurancePeriod = ''
  })

  it('attributes shared-scope arrears by same-period batch/serial and defaults unmatched shared arrears to regular with warning', async () => {
    scopeState.missingInsurancePeriod = ''
    scopeState.periods = []
    scopeState.salaryPeriodMode = 'previous-month'
    scopeState.extraArrearsRows = [
      // 同所属期 2026-09、同人数(2)+基数(90450) 对齐机关养老 → 自动归在职，无提醒
      {
        rowIndex: 91,
        unitCode: 'TEST',
        periodStart: '2026-09',
        periodEnd: '2026-09',
        headcount: 2,
        contributionBase: 90450,
        serialNumber: 'SN-UNEMP',
        chargeType: '正常应缴',
        projectName: '失业保险费',
        itemName: '失业保险(个人缴纳)',
        amount: 452.34
      },
      // 同所属期 2026-09、无养老对照的 1 人医保 → 默认归在职并输出提醒
      {
        rowIndex: 92,
        unitCode: 'TEST',
        periodStart: '2026-09',
        periodEnd: '2026-09',
        headcount: 1,
        contributionBase: 5025,
        serialNumber: 'SN-MED-ONLY',
        chargeType: '正常应缴',
        projectName: '基本医疗保险费',
        itemName: '职工基本医疗保险(个人缴纳)',
        amount: 100.5
      }
    ]
    try {
      const social: SocialSecuritySummary = { byItem: {}, rowCount: 0, periods: [] }
      await assertPayrollOutputPersonnelScope('2026-10', '/fixture.xls', undefined, undefined, social)
      expect(social.arrearsImportItems).toEqual([
        [`补缴${INSURANCE_ITEMS.find(item => item.key === fixture.items[0][0])!.label}（个人）`, 7.25],
        ['补缴失业保险（个人）', 452.34],
        ['补缴职工基本医疗保险（个人）', 100.5]
      ])
      expect(social.arrearsWarnings).toHaveLength(1)
      expect(social.arrearsWarnings![0]).toContain('100.50')
      expect(social.arrearsWarnings![0]).toContain('已默认按在职补缴处理')
      expect(social.arrearsWarnings![0]).not.toContain('452.34')

      // 开启交互确认模式时，仅对无法自动区分的 100.50 医保行要求人工选择，并支持选择归属「校聘」
      let reviewError: unknown
      try {
        await assertPayrollOutputPersonnelScope('2026-10', '/fixture.xls', undefined, undefined, { byItem: {}, rowCount: 0, periods: [] }, undefined, { requireReview: true })
      } catch (err) {
        reviewError = err
      }
      expect(reviewError).toBeInstanceOf(PayrollArrearsAttributionReviewRequired)
      const review = (reviewError as PayrollArrearsAttributionReviewRequired).review
      expect(review.rows).toHaveLength(1)
      expect(review.rows[0]).toMatchObject({ period: '2026-09', itemName: '职工基本医疗保险(个人缴纳)', headcount: 1, amount: 100.5, defaultCohort: 'regular' })

      const schoolSocial: SocialSecuritySummary = { byItem: {}, rowCount: 0, periods: [] }
      await assertPayrollOutputPersonnelScope(
        '2026-10',
        '/fixture.xls',
        undefined,
        undefined,
        schoolSocial,
        undefined,
        { requireReview: true, selection: { token: review.token, decisions: { [review.rows[0].key]: 'school' } } }
      )
      expect(schoolSocial.arrearsImportItems).toEqual([
        [`补缴${INSURANCE_ITEMS.find(item => item.key === fixture.items[0][0])!.label}（个人）`, 7.25],
        ['补缴失业保险（个人）', 452.34],
        ['校聘补缴职工基本医疗保险（个人）', 100.5]
      ])
      expect(schoolSocial.arrearsWarnings).toBeUndefined()

      // 校聘补缴进入凭证 3 时，财务会计与预算会计均保持借贷平衡
      const unit = { unitFullName: '沭阳塘沟高级中学', budgetActiveCode: 'FORMAL', functionCode: '2050204', schoolLevel: '高中教育' } as UnitSettings
      const voucher = buildVoucherSheet(
        {
          unit,
          today: new Date(2026, 9, 1),
          active: {},
          socialSecurity: schoolSocial,
          activeTax: 0,
          insuranceTax: 0,
          actualPay: 0,
          basicActual: 0,
          teachingAge: 0,
          ruralTotal: 0,
          housing: 0,
          performance: 0,
          traffic: 0,
          survivorTotal: 0,
          retiredHousing: 0,
          salaryReimburseTotal: 0,
          insuranceVoucherTotal: 153 + 7.25 + 452.34 + 100.5,
          withholdingTotal: 0,
          salaryVoucherInsurance: 0
        },
        { includeSalaryVoucher: false, includeInsuranceVoucher: true }
      )
      for (const budget of [false, true]) {
        const rows = voucher.rows.filter(r => /^[67]/.test(String(r[3])) === budget)
        expect(rows.reduce((sum, r) => sum + Number(r[5]) - Number(r[6]), 0)).toBeCloseTo(0, 2)
      }
    } finally {
      scopeState.extraArrearsRows = []
    }
  })

  it('allows uninsured school-hire rows without idCard while still requiring idCard for insured rows and inferring medical-large headcount from medical-basic', () => {
    const uninsuredInput: TemporaryPayrollLedgerRowInput = {
      rowIndex: 2,
      idCard: '',
      name: '虚构后勤未参保',
      department: '后勤',
      jobTitle: '',
      businessType: '',
      bankName: '',
      bankAccount: '',
      taxIncomeCategory: '',
      earnings: { basicSalary: 3000 },
      personalInsurance: {},
      employerInsurance: {},
      otherDeductions: {},
      coverage: {},
      bases: {},
      remark: ''
    }
    const uninsuredRow = { ...uninsuredInput, amountSources: {}, totals: computeTemporaryPayrollLedgerRowTotals(uninsuredInput) }
    const insuredNoCoverage = schoolRows()[0]
    insuredNoCoverage.coverage = {}
    insuredNoCoverage.personalInsurance['medical-basic'] = (insuredNoCoverage.personalInsurance['medical-basic'] ?? 0) + (insuredNoCoverage.personalInsurance['medical-large'] ?? 0)
    insuredNoCoverage.personalInsurance['medical-large'] = 0
    insuredNoCoverage.employerInsurance['medical-basic'] = (insuredNoCoverage.employerInsurance['medical-basic'] ?? 0) + (insuredNoCoverage.employerInsurance['medical-large'] ?? 0)
    insuredNoCoverage.employerInsurance['medical-large'] = 0

    const result = allocateCurrentInsurance(declarations(), fixture.period, active, [insuredNoCoverage, uninsuredRow], 3)
    expect(result.schoolHire).toMatchObject({ personal: 10, employer: 21, tax: 3 })

    // 参保人员缺证件号码仍必须拦截
    const insuredMissingId = { ...insuredNoCoverage, idCard: '' }
    expect(() => allocateCurrentInsurance(declarations(), fixture.period, active, [insuredMissingId], 3)).toThrow('证件号码缺失')
  })
})
