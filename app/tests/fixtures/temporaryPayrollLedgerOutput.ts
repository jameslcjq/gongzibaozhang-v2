import type { InsuranceItemKey } from '../../src/shared/temporaryPayroll'
import {
  emptyTemporaryPayrollFunding,
  type TemporaryPayrollLedger,
  type TemporaryPayrollLedgerRow
} from '../../src/shared/temporaryPayrollLedger'

/** 完全虚构的两人整月样本；合计手工核算，供输出、服务和 PDF 检查共同使用。 */
export function temporaryPayrollOutputFixture(): TemporaryPayrollLedger {
  const complete = { grossPay: true, deductionTotal: true, netPay: true, employerTotal: true, personalTax: true }
  const amounts = {
    earnings: { basicSalary: 1000, allowance: 100, performance: 50, overtime: 30, otherSalary: 20, backPay: 10 },
    personalInsurance: { 'pension-enterprise': 80, 'medical-basic': 20, 'medical-large': 5, unemployment: 3, housing: 50 },
    employerInsurance: { 'pension-enterprise': 160, 'medical-basic': 70, 'medical-large': 5, unemployment: 3, injury: 2, maternity: 4, housing: 75 },
    otherDeductions: { personalTax: 10, attendanceDeduction: 2, backDeduction: 4, otherDeduction: 6 }
  }
  const sources = Object.fromEntries(Object.entries(amounts).flatMap(([group, values]) =>
    Object.keys(values).map((field) => [`${group}.${field}`, 'manual' as const])))
  const first: TemporaryPayrollLedgerRow = {
    rowIndex: 7, name: '虚构甲', idCard: 'TEST-ID-A', department: '虚构部门', jobTitle: '虚构岗位',
    businessType: '校聘', bankName: '测试银行', bankAccount: '0012345678901234', taxIncomeCategory: '工资薪金',
    ...amounts, amountSources: sources,
    coverage: { pension: true, medical: true, unemployment: true, injury: true, maternity: true, housing: true },
    bases: { pension: 1000, medical: 1000, unemployment: 1000, injury: 1000, maternity: 1000, housing: 500 },
    remark: '虚构样本，不用于支付',
    totals: { grossPay: 1210, personalInsuranceTotal: 158, otherDeductionTotal: 22, deductionTotal: 180,
      netPay: 1030, employerTotal: 319, personalTax: 10, complete: { ...complete } }
  }
  const second = structuredClone(first)
  second.rowIndex = 12
  second.name = '虚构乙'
  second.idCard = 'TEST-ID-B'
  second.bankAccount = '0009876543210987'
  for (const values of [second.earnings, second.personalInsurance, second.employerInsurance, second.otherDeductions]) {
    for (const key of Object.keys(values)) (values as Record<string, number>)[key] = 0
  }
  second.earnings.basicSalary = 200
  second.coverage = { pension: false, medical: false, unemployment: false, injury: false, maternity: false, housing: false }
  second.bases = {}
  second.totals = { grossPay: 200, personalInsuranceTotal: 0, otherDeductionTotal: 0, deductionTotal: 0,
    netPay: 200, employerTotal: 0, personalTax: 0, complete: { ...complete } }
  const itemMap = (values: Partial<Record<InsuranceItemKey, number>>): Record<InsuranceItemKey, number> => ({
    'pension-institution': 0, 'pension-enterprise': 0, annuity: 0, 'medical-basic': 0, 'medical-large': 0,
    unemployment: 0, injury: 0, maternity: 0, housing: 0, ...values
  })
  const funding = emptyTemporaryPayrollFunding()
  funding.salary = { fundNature: '虚构工资资金', budgetProject: '虚构工资项目', paymentChannel: '虚构工资渠道' }
  funding.insurance = { fundNature: '虚构社保资金', budgetProject: '虚构社保项目', paymentChannel: '虚构社保渠道' }
  funding.housing = { fundNature: '虚构公积金资金', budgetProject: '虚构公积金项目', paymentChannel: '虚构公积金渠道' }
  return {
    period: '2026-10', unitName: '虚构学校', importVersion: 3, isCurrent: true, readOnlyReason: '',
    hasManualEdits: true, versionSource: 'manual', status: 'draft', sourceFileName: '虚构来源.xlsx',
    sourceContentHash: 'fictional-source', funding, salaryPaymentStatus: 'unpaid', insurancePaymentStatus: 'unpaid',
    housingPaymentStatus: 'unpaid', remark: '', rows: [first, second], versions: [], lastReconciliation: null,
    totals: {
      rowCount: 2, peopleCount: 2, grossPay: 1410, personalInsuranceTotal: 158, otherDeductionTotal: 22,
      deductionTotal: 180, netPay: 1230, employerTotal: 319, personalTax: 10, rowsWithoutIdCard: 0,
      personalByItem: itemMap({ ...amounts.personalInsurance }), employerByItem: itemMap({ ...amounts.employerInsurance }),
      insuredCountByItem: itemMap({ 'pension-enterprise': 1, 'medical-basic': 1, 'medical-large': 1,
        unemployment: 1, injury: 1, maternity: 1, housing: 1 }),
      complete, missingAmountCount: 0, legacyAmountCount: 0
    }
  }
}
