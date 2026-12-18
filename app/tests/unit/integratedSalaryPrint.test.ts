import { beforeEach, describe, expect, it, vi } from 'vitest'
const state = vi.hoisted(() => ({ tables: {} as Record<string, Record<string, unknown>[]>, periods: [] as any[], records: [] as any[], reads: [] as string[], fields: ['姓名', '岗位工资', '实发合计'] }))
vi.mock('../../src/main/db/connection', () => ({ getDatabase: async () => ({}), all: async (_db: unknown, sql: string) => {
  const name = sql.match(/FROM "([^"]+)"/)![1]; state.reads.push(name); return state.tables[name] ?? []
} }))
vi.mock('../../src/main/services/historySalary', () => ({ listHistorySalaryPeriods: async () => state.periods, listHistorySalaryRecords: async () => state.records }))
vi.mock('../../src/main/services/unitSettings', () => ({ readUnitSettings: async () => ({ unitFullName: '测试学校' }) }))
vi.mock('../../src/main/services/worksheetTable', () => ({ getWorksheetByName: (name: string) => ({ name }), tableNameOf: (w: any) => `"${w.name}"` }))
vi.mock('../../src/main/db/schema', () => ({ getWorksheetLocalColumns: () => state.fields.map((name) => ({ columnName: name, field: { name, type: name === '姓名' ? '文本框' : '数值', controlType: name === '姓名' ? 2 : 6 } })) }))
import { loadIntegratedSalaryPrintSheets, historyPrintRows } from '../../src/main/services/monthly-payroll/integratedSalaryPrint'
import { buildSalaryPrintHtml } from '../../src/main/services/monthly-payroll/salaryPrintHtml'
import { insertSalaryWebTabsBeforeRetiredHousing, salaryWorkbookSheetCandidates } from '../../src/renderer/src/components/monthlyPayrollPageHelpers'

beforeEach(() => { state.tables = {}; state.periods = []; state.records = []; state.reads = []; state.fields = ['姓名', '岗位工资', '实发合计'] })
const row = (month: number, amount: number) => ({ 业务年度: 2026, 月份: month, 姓名: '测试人员', 岗位工资: amount, 实发合计: amount })
const record = (salaryTypeId = 'local-active') => ({ salaryTypeId, salaryCategory: '事业', name: '历史人员', idCard: 'ID-1', values: { 岗位工资: 1234, 实发合计: 1234 }, rawValues: {}, fieldColumns: [] })

describe('本地权威工资打印', () => {
  it('R-PRINT-20261020-01 在职打印保留所有扣发及五险一金项目，空白按零显示', async () => {
    const deductions = ['补扣工资', '当月个人所得税', '公积金', '养老保险缴费', '职业年金缴费', '医疗保险', '失业保险', '支出一', '支出二', '支出三', '代扣工资']
    state.fields = ['姓名', '岗位工资', ...deductions, '代扣合计', '实发合计']
    state.tables = { 在职工资: [{ ...row(10, 6157.25), 补扣工资: 95.31, 公积金: 100 }] }
    const sheet = (await loadIntegratedSalaryPrintSheets({ year: 2026, month: 10 }))[0]
    for (const name of deductions) expect(sheet.rows[1]).toContain(name)
    expect(sheet.rows[2][sheet.rows[1].indexOf('公积金')]).toBe(100)
    expect(sheet.rows[2][sheet.rows[1].indexOf('医疗保险')]).toBe(0)
    expect(sheet.rows[2][sheet.rows[1].indexOf('补扣工资')]).toBe(95.31)
    expect(sheet.rows[2][sheet.rows[1].indexOf('实发合计')]).toBe(6157.25)
  })
  it('按所选月份读取三张表，空表跳过，金额与合计保持一致', async () => {
    state.tables = { 在职工资: [row(9, 5432)], 其他工资: [row(9, 1550)] }
    const sheets = await loadIntegratedSalaryPrintSheets({ year: 2026, month: 9 })
    expect(sheets.map((s) => s.name)).toEqual(['在职工资', '其他工资'])
    expect(sheets[0].rows[2]).toEqual([1, '测试人员', 5432, 5432])
    expect(sheets[0].rows[3]).toEqual(['合计', '', 5432, 5432])
    const html = (await buildSalaryPrintHtml('', { paper: 'small', salarySheets: sheets, onlySheetCandidates: ['其他工资'] }))
    expect(html).toContain('1550')
    expect(html).not.toContain('5432')
  })
  it('封存月份读历史，当前表即使仍留同月或已经推进也不参与打印', async () => {
    state.tables = { 在职工资: [row(10, 9999)] }
    state.periods = [{ year: 2026, month: 9, sealed: true, rowCount: 1 }]
    state.records = [record()]
    const sheets = await loadIntegratedSalaryPrintSheets({ year: 2026, month: 9 })
    expect(sheets[0].rows[2]).toEqual([1, '历史人员', 1234, 1234])
    expect(state.reads).toEqual([])
  })
  it('历史不存在时不回退到下月工资或工资文件', async () => {
    state.tables = { 在职工资: [row(10, 9999)] }
    await expect(loadIntegratedSalaryPrintSheets({ year: 2026, month: 9 })).rejects.toThrow('不会改用其他月份')
  })
  it('拒绝混月和不完整历史，不静默漏印', async () => {
    state.tables = { 在职工资: [row(9, 1)], 退休工资: [row(10, 2)] }
    await expect(loadIntegratedSalaryPrintSheets({ year: 2026, month: 9 })).rejects.toThrow('多个期间')
    state.periods = [{ year: 2026, month: 9, sealed: true, rowCount: 2 }]
    state.records = [record()]
    await expect(loadIntegratedSalaryPrintSheets({ year: 2026, month: 9 })).rejects.toThrow('完整的历史')
  })
  it('历史按本地来源分类，兼容一体化字段代码映射', () => {
    const source = { ...record('local-other'), fieldColumns: [{ code: 'money', name: '岗位工资', order: 1, raw: {} }], values: { money: 1550 } }
    expect(historyPrintRows([source] as any, '其他工资')[0]['岗位工资']).toBe(1550)
    expect(historyPrintRows([source] as any, '在职工资')).toEqual([])
    const retiredOther = { ...record('006'), salaryCategory: '事业退休', values: { 备注一: '遗属补助' } }
    expect(historyPrintRows([retiredOther] as any, '其他工资')).toHaveLength(1)
    expect(historyPrintRows([retiredOther] as any, '退休工资')).toEqual([])
  })
  it('本地模式显示三个页签，文件模式保持原有两个页签', () => {
    expect(insertSalaryWebTabsBeforeRetiredHousing(['退休房补'], true, 'integrated')).toEqual(['在职工资', '退休工资', '其他工资', '退休房补'])
    expect(insertSalaryWebTabsBeforeRetiredHousing(['退休房补'], true)).toEqual(['公办在职', '遗属补助', '退休房补'])
    expect(salaryWorkbookSheetCandidates('退休工资')).toEqual(['退休工资'])
  })
})

it('临时工资历史不会被未知类别回退混入正式三张工资打印', async () => {
  state.periods = [{ year: 2026, month: 9, sealed: true, rowCount: 2 }]
  state.records = [record(), { ...record('local-temporary'), name: '临时人员', salaryCategory: '临时工资' }]
  for (const name of ['在职工资', '退休工资', '其他工资'] as const) {
    expect(historyPrintRows([state.records[1]], name)).toEqual([])
  }
  const sheets = await loadIntegratedSalaryPrintSheets({ year: 2026, month: 9 })
  expect(sheets).toHaveLength(1)
  expect(sheets[0].rows[2]).toEqual([1, '历史人员', 1234, 1234])
  expect(sheets[0].rows[3]).toEqual(['合计', '', 1234, 1234])
})
