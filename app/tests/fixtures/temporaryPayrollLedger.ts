import {
  computeTemporaryPayrollLedgerRowTotals,
  emptyTemporaryPayrollFunding,
  summarizeTemporaryPayrollLedger,
  type TemporaryPayrollLedger,
  type TemporaryPayrollLedgerRow,
  type TemporaryPayrollLedgerRowInput
} from '../../src/shared/temporaryPayrollLedger'

/** 虚构工资和身份，仅供独立页面及展示逻辑回归。 */
export function temporaryLedgerRow(
  overrides: Partial<TemporaryPayrollLedgerRowInput> = {}
): TemporaryPayrollLedgerRow {
  const row: TemporaryPayrollLedgerRowInput = {
    rowIndex: 1,
    name: '虚构人员甲',
    idCard: 'TEST-IDENTITY-001',
    department: '虚构部门甲',
    jobTitle: '服务岗位',
    businessType: '临时工资',
    bankName: '虚构测试银行',
    bankAccount: '0000123456',
    taxIncomeCategory: '工资薪金',
    earnings: { basicSalary: 1000, allowance: 0, performance: 0, overtime: 0, otherSalary: 0, backPay: 0 },
    personalInsurance: { 'pension-enterprise': 80, 'medical-basic': 10, 'medical-large': 0, unemployment: 0, housing: 0 },
    employerInsurance: { 'pension-enterprise': 160, 'medical-basic': 40, 'medical-large': 0, unemployment: 0, injury: 0, maternity: 0, housing: 0 },
    otherDeductions: { personalTax: 10, attendanceDeduction: 0, backDeduction: 0, otherDeduction: 0 },
    coverage: { pension: true, medical: true, unemployment: null, injury: false, maternity: null, housing: false },
    bases: { pension: 1000, medical: 1000, unemployment: null, injury: 0, maternity: null, housing: 0 },
    remark: '全部为虚构数据',
    ...overrides
  }
  return {
    ...row,
    amountSources: Object.fromEntries(
      (['earnings', 'personalInsurance', 'employerInsurance', 'otherDeductions'] as const)
        .flatMap((group) => Object.keys(row[group]).map((key) => [group + '.' + key, 'imported' as const]))
    ),
    totals: computeTemporaryPayrollLedgerRowTotals(row)
  }
}

export function temporaryLedger(
  period = '2026-10',
  rows: TemporaryPayrollLedgerRow[] = [temporaryLedgerRow()],
  overrides: Partial<TemporaryPayrollLedger> = {}
): TemporaryPayrollLedger {
  return {
    period, unitName: '虚构测试单位', importVersion: 2, isCurrent: true, readOnlyReason: '',
    hasManualEdits: true, versionSource: 'manual', status: 'draft',
    sourceFileName: '虚构临时工资.xlsx', sourceContentHash: 'synthetic-preview-hash',
    funding: emptyTemporaryPayrollFunding(),
    salaryPaymentStatus: 'unpaid', insurancePaymentStatus: 'unpaid', housingPaymentStatus: 'unpaid',
    remark: '', rows, totals: summarizeTemporaryPayrollLedger(rows),
    versions: [
      { importVersion: 2, isCurrent: true, versionSource: 'manual', hasManualEdits: true, status: 'draft', sourceFileName: '', createdAt: '2026-10-01', updatedAt: '2026-10-01' },
      { importVersion: 1, isCurrent: false, versionSource: 'import', hasManualEdits: false, status: 'draft', sourceFileName: '虚构临时工资.xlsx', createdAt: '2026-10-01', updatedAt: '2026-10-01' }
    ],
    lastReconciliation: null,
    ...overrides
  }
}
