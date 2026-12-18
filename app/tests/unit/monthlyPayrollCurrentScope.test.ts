import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as XLSX from 'xlsx'
import fixture from '../fixtures/payroll-scope-current.json'

const state = vi.hoisted(() => ({ missing: false, crossPeriod: false }))
vi.mock('../../src/main/services/readExternalWorkbook', () => ({ readExternalWorkbook: async () => {
  const headers = ['征收品目', '征收项目', '费款所属期起', '费款所属期止', '应补（退）费额(元)']
  const rows = [headers, ['历史未知项目', '', '2026-09', '2026-09', '历史错误金额'],
    ['机关事业单位基本养老保险（个人缴纳）', '', state.missing ? '' : state.crossPeriod ? '2026-09' : fixture.period, fixture.period, 20]]
  const book = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), '申报')
  return book
} }))
import { parseSocialSecurityWorkbook } from '../../src/main/services/monthly-payroll/monthlyPayrollParsers'

describe('R-GZ-20261019-SCOPE 本期社保源文件筛选', () => {
  beforeEach(() => { state.missing = false; state.crossPeriod = false })
  it('excludes historical rows before aggregation and source period inspection', async () => {
    const result = await parseSocialSecurityWorkbook('/fixture.xls', fixture.period)
    expect(Object.values(result.byItem)).toEqual([20])
    expect(result.rowCount).toBe(1)
    expect(result.periods).toEqual([{ startMonth: fixture.period, endMonth: fixture.period, rowCount: 1 }])
  })
  it('does not silently exclude unknown-period or partially overlapping amounts', async () => {
    state.missing = true
    await expect(parseSocialSecurityWorkbook('/fixture.xls', fixture.period)).rejects.toThrow('缺少有效所属期')
    state.missing = false; state.crossPeriod = true
    await expect(parseSocialSecurityWorkbook('/fixture.xls', fixture.period)).rejects.toThrow('跨期')
  })
})

