import { describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ activeIdCards: [] as string[], aliases: new Map<string, string>() }))
vi.mock('../../src/main/services/monthly-payroll/integratedPayroll', () => ({
  loadIntegratedRows: async () => state.activeIdCards.map((idCard) => ({ idCard, name: idCard, values: {} }))
}))
vi.mock('../../src/main/services/monthly-payroll/monthlyPayrollDataLoaders', () => ({
  loadIntegratedActiveAggregates: async () => ({}),
  loadIntegratedSimpleAggregates: async () => ({})
}))
vi.mock('../../src/main/services/monthly-payroll/monthlyPayrollIdentityAliases', () => ({
  readConfirmedIdentityAliasMap: async () => state.aliases
}))

import {
  buildMonthlyPayrollReconciliationSummary,
  isMonthlyPayrollReconciliationReusable,
  reconcileMonthlyPayrollReport
} from '../../src/main/services/monthly-payroll/monthlyPayrollReconciliation'

// 补发工资明细：第 10 列（下标 9）是个税扣款，负数。
const backpaySheet = (rows: Array<[string, number]>) => ({
  name: '补发工资',
  columns: [],
  rows: rows.map(([idCard, tax]) => [idCard, 9, idCard, '事业', 2026, '', '', '', '', -tax])
})
const tax = (rows: Array<[string, string, number]>) => ({
  totalTax: rows.reduce((sum, [, , amount]) => sum + amount, 0),
  rows: rows.map(([idCard, name, taxAmount], index) => ({ idCard, name, taxAmount, rowNumber: index + 2 })),
  missingIdCards: [],
  periods: []
})

async function taxIssues(input: { taxRows: Array<[string, string, number]>; backpay: Array<[string, number]>; active: string[] }) {
  state.activeIdCards = input.active
  const result = await reconcileMonthlyPayrollReport({
    dataSourceMode: 'integrated',
    tax: tax(input.taxRows) as any,
    sheets: [backpaySheet(input.backpay)] as any,
    integratedActiveAggregates: {} as any,
    integratedRetiredAggregates: {} as any,
    integratedOtherAggregates: {} as any
  })
  return result.issues.filter((issue) => issue.checkKey === 'backpay-tax-total')
}

// 回测 2026-09 发现：个税文件里有不在在职工资表的临时人员（杨振邦 61.10），
// 以前一律按错误处理，报表直接出不来。
describe('补发工资个税核对：不在在职工资表的人只提醒', () => {
  it('无错误的通过或提醒状态都可沿用相同报表，失败状态不可沿用', () => {
    expect(isMonthlyPayrollReconciliationReusable('passed')).toBe(true)
    expect(isMonthlyPayrollReconciliationReusable('warning')).toBe(true)
    expect(isMonthlyPayrollReconciliationReusable('failed')).toBe(false)
    expect(isMonthlyPayrollReconciliationReusable(undefined)).toBe(false)
  })

  it('临时人员的个税不算错误，单列提醒写明是谁、多少钱', async () => {
    const input = {
      taxRows: [['A', '单建昌', 58.54], ['B', '孙玉之', 55.99], ['X', '杨振邦', 61.1]],
      backpay: [['A', 58.54], ['B', 55.99]],
      active: ['A', 'B']
    }
    const issues = await taxIssues(input)
    expect(issues.filter((issue) => issue.severity === 'error')).toEqual([])
    expect(issues).toHaveLength(1)
    expect(issues[0].severity).toBe('warning')
    expect(issues[0].message).toContain('杨振邦 61.10')

    expect(buildMonthlyPayrollReconciliationSummary('warning', 5, 0, 1))
      .toBe('自动复核通过，有 1 项提醒')
  })

  it('在职工资表上的人个税对不上，仍是错误', async () => {
    const issues = await taxIssues({
      taxRows: [['A', '单建昌', 58.54], ['B', '孙玉之', 55.99]],
      backpay: [['A', 58.54]],
      active: ['A', 'B']
    })
    expect(issues.some((issue) => issue.severity === 'error')).toBe(true)
  })

  it('个税文件的证件号经确认别名换算后在表上，不当成外部人员', async () => {
    state.aliases = new Map([['A-OLD', 'A']])
    const issues = await taxIssues({
      taxRows: [['A-OLD', '单建昌', 58.54]],
      backpay: [['A', 58.54]],
      active: ['A']
    })
    state.aliases = new Map()
    expect(issues).toEqual([])
  })
})

it('R-GZ-20261020 已核对的校聘个税不再作为不在职提醒，真实未知人员仍提示', async () => {
  state.activeIdCards=['A']
  const source=tax([['A','在职甲',20],['S','校聘乙',61.1]]) as any
  source.personnelScope={period:'2026-09',regular:[source.rows[0]],school:[source.rows[1]],unmatched:[]}
  const input={dataSourceMode:'integrated' as const,tax:source,sheets:[backpaySheet([['A',20]])],integratedActiveAggregates:{} as any,integratedRetiredAggregates:{} as any,integratedOtherAggregates:{} as any}
  const report=await reconcileMonthlyPayrollReport(input)
  expect(report.issues.filter(issue=>issue.checkKey==='backpay-tax-total')).toEqual([])
  source.personnelScope.unmatched.push({idCard:'U',name:'未知丙',taxAmount:0,rowNumber:4})
  const mismatch=await reconcileMonthlyPayrollReport(input)
  expect(mismatch.issues.filter(issue=>issue.checkKey==='backpay-tax-total')).toEqual([expect.objectContaining({severity:'warning',message:expect.stringContaining('未知丙')})])
})
