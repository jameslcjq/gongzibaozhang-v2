import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * 补发行的业务年度/月份取本次报账期间，不取电脑日期；退休补发按一体化退休 8 列模板、
 * 金额填在住房补贴列，工资类别认不出的不写。
 */
const columns: Record<string, string[]> = {
  在职工资: ['姓名', '证件号码', '工资批次编码', '补发工资', '当月个人所得税'],
  退休工资: ['姓名', '证件号码', '工资批次编码', '工资类别编码', '工资类别名称', '补发工资']
}

vi.mock('../../src/main/db/connection', () => ({
  getDatabase: async () => ({}),
  all: async () => [],
  get: async () => undefined,
  run: async () => undefined
}))
vi.mock('../../src/main/db/schema', () => ({
  quoteIdentifier: (name: string) => `"${name}"`,
  getWorksheetLocalColumns: (sheet: { name: string }) => (columns[sheet.name] ?? []).map((name) => ({ columnName: name, field: { name } }))
}))
vi.mock('../../src/main/services/worksheetTable', () => ({
  getWorksheetByName: (name: string) => ({ name }),
  tableNameOf: (sheet: { name: string }) => `"${sheet.name}"`,
  findColumnByName: (_sheet: unknown, name: string) => name,
  tryFindColumnByName: (sheet: { name: string }, name: string) => ((columns[sheet.name] ?? []).includes(name) ? name : undefined)
}))
vi.mock('../../src/main/services/monthly-payroll/monthlyPayrollRuns', () => ({
  resolvePayrollPeriod: () => ({ year: 2026, month: 10 })
}))
vi.mock('../../src/main/services/monthly-payroll/monthlyPayrollSettings', () => ({
  readMonthlyPayrollSettings: async () => ({ taxField: '当月个人所得税' }),
  normalizeMonthlyPayrollTaxField: (value: string) => value
}))

import {
  loadIntegratedActiveBackpayRows,
  loadIntegratedRetiredBackpayRows,
  RETIRED_BACKPAY_COLUMNS
} from '../../src/main/services/monthly-payroll/monthlyPayrollDataLoaders'

const period = { year: 2026, month: 10 }

beforeEach(() => {
  // 电脑日期停在 9 月，报账期间是 10 月
  vi.useFakeTimers()
  vi.setSystemTime(new Date(2026, 8, 25))
})
afterEach(() => vi.useRealTimers())

describe('补发行的期间', () => {
  it('在职补发取报账期间，不取电脑日期', async () => {
    const snapshot = new Map([['在职工资', [{ id: 1, 姓名: '甲', 证件号码: 'A1', 工资批次编码: '001', 补发工资: 100, 当月个人所得税: 0 }]]])
    const rows = await loadIntegratedActiveBackpayRows(period, snapshot)
    expect(rows).toHaveLength(1)
    expect([rows[0][1], rows[0][4]]).toEqual([10, 2026])
  })

  it('退休补发：8 列模板、期间取报账期间、金额填住房补贴列', async () => {
    const snapshot = new Map([[
      '退休工资',
      [
        { id: 1, 姓名: '乙', 证件号码: 'R1', 工资批次编码: '001', 工资类别编码: '006', 工资类别名称: '事业退休', 补发工资: 220 },
        { id: 2, 姓名: '丙', 证件号码: 'R2', 工资批次编码: '001', 工资类别编码: '006', 工资类别名称: '事业退休', 补发工资: 0 }
      ]
    ]])
    const result = await loadIntegratedRetiredBackpayRows(period, snapshot)
    expect(RETIRED_BACKPAY_COLUMNS).toHaveLength(8)
    expect(result.rows).toEqual([['R1', 10, '乙', '事业退休', 2026, 220, '', '']])
    expect(result.warnings).toEqual([])
  })

  it('工资类别认不出的不默认成事业退休，负数补发照写并提醒核实', async () => {
    const snapshot = new Map([[
      '退休工资',
      [
        { id: 1, 姓名: '丁', 证件号码: 'R3', 工资批次编码: '001', 工资类别编码: '', 工资类别名称: '遗属补助', 补发工资: 50 },
        { id: 2, 姓名: '戊', 证件号码: 'R4', 工资批次编码: '001', 工资类别编码: '004', 工资类别名称: '行政退休', 补发工资: -30 }
      ]
    ]])
    const result = await loadIntegratedRetiredBackpayRows(period, snapshot)
    expect(result.rows).toEqual([['R4', 10, '戊', '行政退休', 2026, -30, '', '']])
    expect(result.warnings.join('\n')).toContain('无法识别')
    expect(result.warnings.join('\n')).toContain('负数')
  })
})
