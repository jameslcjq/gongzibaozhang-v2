import { describe, expect, it, vi } from 'vitest'

vi.mock('../../src/main/db/connection', () => ({ getDatabase: async () => ({}), all: async () => [], get: async () => undefined, run: async () => undefined }))
vi.mock('../../src/main/config/paths', () => ({}))
vi.mock('../../src/main/services/unitSettings', () => ({ readUnitSettings: async () => ({ unitImportCode: 'u', unitFullName: '测试学校' }) }))
vi.mock('../../src/main/services/monthly-payroll/monthlyPayrollRuns', () => ({ resolvePayrollPeriod: () => ({ year: 2026, month: 10 }) }))

import {
  assembleActiveSalaryChangeFile,
  diffActiveSalary,
  type ActiveSalaryRow
} from '../../src/main/services/monthly-payroll/activeSalaryChangeFile'

// 与本地「在职工资」字段顺序一致的 45 列表头（一体化工资导入版式）。
const HEADERS = [
  '单位编码', '单位名称', '工资类别编码', '工资类别名称', '业务年度', '月份', '姓名', '证件号码', '工资批次编码', '工资批次名称',
  '内设部门编码', '内设部门名称', '部门内序号', '岗位工资', '薪级工资', '岗位津贴', '生活补贴', '绩效工资', '工作性津贴', '教（工）龄补贴',
  '特岗性津补贴', '交通费', '公车补贴', '住房补贴', '基础绩效奖', '补发工资', '补扣工资', '其他一', '其他二', '其他三',
  '当月个人所得税', '公积金', '养老保险缴费', '职业年金缴费', '医疗保险', '失业保险', '支出一', '支出二', '支出三', '代扣工资',
  '代扣合计', '实发合计', '备注二', '备注三', '备注一'
]

function person(idCard: string, values: Record<string, unknown>, batchCode = '001'): ActiveSalaryRow {
  return {
    idCard,
    batchCode,
    fields: {
      单位编码: '019124', 单位名称: '测试学校', 工资类别编码: '002', 工资类别名称: '事业',
      姓名: `人员${idCard}`, 证件号码: idCard, 工资批次编码: batchCode, 工资批次名称: batchCode === '001' ? '工资' : '数币',
      内设部门编码: '001', 内设部门名称: '财务室', 部门内序号: 1,
      岗位工资: 2145, 薪级工资: 1106, 交通费: 0, 当月个人所得税: 0, 补发工资: 0,
      ...values
    }
  }
}

const period = { year: 2026, month: 10 }
const previousPeriod = { year: 2026, month: 9 }
const unit = { unitImportCode: '019124', unitFullName: '测试学校' }

function assemble(current: ActiveSalaryRow[], previous: ActiveSalaryRow[] | null) {
  return assembleActiveSalaryChangeFile({ period, previousPeriod, diff: diffActiveSalary({ current, previous }), headers: HEADERS, unit })
}

describe('在职工资变动（本地数据模式，对比上月封存）', () => {
  it('只出变了的人；只带变了的字段列；个税、补发变化不算', () => {
    const result = assemble(
      [person('A', { 岗位工资: 2200 }), person('B', { 当月个人所得税: 30, 补发工资: 100 })],
      [person('A', {}), person('B', {})]
    )
    const sheet = result.workbookSheets[0]
    expect(sheet.name).toBe('002')
    expect(sheet.aoa).toHaveLength(2)
    const header = sheet.aoa[0] as string[]
    expect(header).toContain('岗位工资')
    expect(header).not.toContain('薪级工资')
    expect(header).not.toContain('当月个人所得税')
    const row = sheet.aoa[1]
    expect(row[header.indexOf('证件号码')]).toBe('A')
    expect(row[header.indexOf('业务年度')]).toBe(2026)
    expect(row[header.indexOf('月份')]).toBe(10)
    expect(row[header.indexOf('工资批次编码')]).toBe('001')
    expect(row[header.indexOf('岗位工资')]).toBe(2200)
    expect(result.reportSheet?.rows[0][4]).toBe('岗位工资 2145→2200')
  })

  it('没有变化不生成文件', () => {
    const result = assemble([person('A', {})], [person('A', {})])
    expect(result.workbookSheets).toEqual([])
  })

  it('新进人员推送全部非零字段；改成 0 的明确写 0', () => {
    const result = assemble(
      [person('N', { 岗位工资: 2000, 薪级工资: 0 }), person('A', { 薪级工资: 0 })],
      [person('A', {})]
    )
    const header = result.workbookSheets[0].aoa[0] as string[]
    const rows = result.workbookSheets[0].aoa.slice(1)
    const newHire = rows.find((row) => row[header.indexOf('证件号码')] === 'N')!
    expect(newHire[header.indexOf('岗位工资')]).toBe(2000)
    const zeroed = rows.find((row) => row[header.indexOf('证件号码')] === 'A')!
    expect(zeroed[header.indexOf('薪级工资')]).toBe(0)
  })

  it('002 数币批次单独成表（表名 002-002），不与 001 工资混在一起', () => {
    const result = assemble(
      [person('A', { 岗位工资: 2200 }), person('A', { 交通费: 350 }, '002')],
      [person('A', {}), person('A', { 交通费: 300 }, '002')]
    )
    const names = result.workbookSheets.map((sheet) => sheet.name)
    expect(names.slice(0, 2)).toEqual(['002', '002-002'])
    const traffic = result.workbookSheets[1]
    const header = traffic.aoa[0] as string[]
    expect(traffic.aoa[1][header.indexOf('工资批次编码')]).toBe('002')
    expect(traffic.aoa[1][header.indexOf('交通费')]).toBe(350)
    expect(header).not.toContain('岗位工资')
  })

  it('其他一变化时一并写备注一（本行没有备注就按乡镇补贴）', () => {
    const result = assemble([person('A', { 其他一: 200 })], [person('A', { 其他一: 100 })])
    const header = result.workbookSheets[0].aoa[0] as string[]
    expect(result.workbookSheets[0].aoa[1][header.indexOf('其他一')]).toBe(200)
    expect(result.workbookSheets[0].aoa[1][header.indexOf('备注一')]).toBe('乡镇补贴')
  })

  it('上月没有封存：不生成，明确提示不是"无变化"', () => {
    const result = assemble([person('A', { 岗位工资: 2200 })], null)
    expect(result.workbookSheets).toEqual([])
    expect(result.warnings.join('')).toContain('不是"无变化"')
  })

  it('上月是一体化回补的历史（批次是内部 id）：同一人两边各一行时按人对上，不当成新人', () => {
    const current = [person('A', { 岗位工资: 2145 })]
    const previous = [{ ...person('A', {}), batchCode: 'f3a9-uuid' }]
    expect(assemble(current, previous).workbookSheets).toEqual([])
  })

  it('上月同批次多条记录：无法比较，提示人工核实', () => {
    const result = assemble([person('A', { 岗位工资: 2200 })], [person('A', {}), person('A', {})])
    expect(result.workbookSheets).toEqual([])
    expect(result.warnings.join('')).toContain('无法比较')
  })
})
