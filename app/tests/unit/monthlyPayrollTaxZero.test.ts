import * as XLSX from 'xlsx'
import { describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ workbook: undefined as XLSX.WorkBook | undefined }))
vi.mock('../../src/main/services/readExternalWorkbook', () => ({
  readExternalWorkbook: async () => state.workbook
}))
vi.mock('../../src/main/config/paths', () => ({
  getMonthlyPayrollTempPath: () => 'D:/temp'
}))

import { parseTaxWorkbook } from '../../src/main/services/monthly-payroll/monthlyPayrollParsers'
import { validateMonthlyPayrollSourcePeriods } from '../../src/main/services/monthly-payroll/monthlyPayrollPeriodChecks'
import {
  applyTaxToSalarySummary,
  buildTaxByIdCardFromSummary,
  taxRowsForActivePayroll
} from '../../src/main/services/monthly-payroll/monthlyPayrollTax'

describe('个税文件明确零税额', () => {
  it('保留零税额行，并清除工资摘要里的旧税额和恢复实发', async () => {
    const book = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([
      ['姓名', '证件号码', '应补（退）税额', '税款所属期起', '税款所属期止'],
      ['张三', '320101199001010011', 0, '2026-09-01', '2026-09-30']
    ]), 'Sheet1')
    state.workbook = book

    const tax = await parseTaxWorkbook('tax.xlsx')
    expect(tax.rows).toHaveLength(1)
    expect(tax.rows[0]).toMatchObject({ idCard: '320101199001010011', taxAmount: 0 })

    const salary = {
      active: { 个税: 100, 五险一金: 100, 实发工资合计: 900 },
      activePeople: [{
        idCard: '320101199001010011',
        values: { 当月个人所得税: 100, 代扣合计: 100, 实发合计: 900 }
      }]
    } as any
    const updated = applyTaxToSalarySummary(salary, buildTaxByIdCardFromSummary(tax))
    expect(updated.activePeople[0].values).toMatchObject({ 当月个人所得税: 0, 代扣合计: 0, 实发合计: 1000 })
    expect(updated.active).toMatchObject({ 个税: 0, 五险一金: 0, 实发工资合计: 1000 })
  })

  it('空白税额行仍不作为明确零处理', async () => {
    const book = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([
      ['姓名', '证件号码', '应补（退）税额'],
      ['张三', '320101199001010011', '']
    ]), 'Sheet1')
    state.workbook = book
    expect((await parseTaxWorkbook('tax.xlsx')).rows).toEqual([])
  })

  it('有税额的人员行缺少所属期时拒绝整份文件', async () => {
    const book = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([
      ['姓名', '证件号码', '应补（退）税额', '税款所属期起', '税款所属期止'],
      ['张三', 'A', 10, '2026-09-01', '2026-09-30'],
      ['李四', 'B', 70, '', '']
    ]), 'Sheet1')
    state.workbook = book
    const tax = await parseTaxWorkbook('tax.xlsx')

    expect(tax.totalTax).toBe(80)
    expect(tax.invalidPeriodRows).toEqual([expect.objectContaining({ name: '李四', rowNumber: 3 })])
    expect(() => validateMonthlyPayrollSourcePeriods({ year: 2026, month: 10 }, undefined, tax))
      .toThrow('第3行（李四）')
  })

  it('真实合并的所属期单元格可供合并区域内后续税额行使用', async () => {
    const book = XLSX.utils.book_new()
    const sheet = XLSX.utils.aoa_to_sheet([
      ['姓名', '证件号码', '应补（退）税额', '税款所属期起', '税款所属期止'],
      ['张三', 'A', 10, '2026-09-01', '2026-09-30'],
      ['李四', 'B', 70, '', '']
    ])
    sheet['!merges'] = [XLSX.utils.decode_range('D2:D3'), XLSX.utils.decode_range('E2:E3')]
    XLSX.utils.book_append_sheet(book, sheet, 'Sheet1')
    state.workbook = book
    const tax = await parseTaxWorkbook('tax.xlsx')

    expect(tax.invalidPeriodRows).toEqual([])
    expect(() => validateMonthlyPayrollSourcePeriods({ year: 2026, month: 10 }, undefined, tax)).not.toThrow()
  })

  it('补扣个税只保留本地在职人员，外部人员继续由复核提醒处理', () => {
    const salary = {
      activePeople: [{ idCard: 'A', name: '在职甲', values: {} }]
    } as any
    const tax = {
      rows: [
        { idCard: 'A', name: '在职甲', taxAmount: 20, rowNumber: 2 },
        { idCard: 'X', name: '外部乙', taxAmount: 30, rowNumber: 3 },
        { idCard: '', name: '无证件号', taxAmount: 10, rowNumber: 4 }
      ]
    } as any
    expect(taxRowsForActivePayroll(salary, tax)).toEqual([tax.rows[0]])
  })
})
