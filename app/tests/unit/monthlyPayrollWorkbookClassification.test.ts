import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as XLSX from 'xlsx'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ shell: { openPath: async () => '' } }))
vi.mock('../../src/main/db/connection', () => ({
  all: async () => [],
  getDatabase: async () => ({}),
  run: async () => undefined
}))
vi.mock('../../src/main/services/excelImport', () => ({ commitExcelImport: async () => ({}) }))
vi.mock('../../src/main/services/personnelExpensePlanPrefill', () => ({
  isPersonnelExpensePlanWorkbook: () => false
}))
vi.mock('../../src/main/config/paths', () => ({
  importFolder: '',
  importSucceededFolder: '',
  importFailedFolder: ''
}))

import {
  classifyMonthlyPayrollFile,
  reservedWorkflowWorksheetName
} from '../../src/main/services/excelImportWatcher'

const RETIRED_SALARY_HEADERS = [
  '单位编码', '单位名称', '工资类别编码', '工资类别名称', '业务年度', '月份', '姓名', '证件号码',
  '工资批次编码', '工资批次名称', '内设部门编码', '内设部门名称', '住房补贴', '补发工资', '其他一',
  '应发工资小计', '代扣工资', '实发合计', '备注一', '备注'
]

describe('工资报账来源文件按真实工作簿内容分类', () => {
  let root = ''

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'monthly-payroll-classify-'))
  })

  afterAll(() => rmSync(root, { recursive: true, force: true }))

  function workbook(fileName: string, sheetName: string, rows: unknown[][]): string {
    const book = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), sheetName)
    const path = join(root, fileName)
    XLSX.writeFile(book, path)
    return path
  }

  it('工资源表、个税表、社保表分别进入正确流程', async () => {
    const salary = workbook('中性文件A.xlsx', '公办在职', [
      ['身份证号', '姓名', '岗位工资', '薪级工资', '实发工资合计'],
      ['320101199001010011', '张三', 1000, 500, 3000]
    ])
    const tax = workbook('中性文件B.xlsx', 'Sheet1', [
      ['姓名', '证件号码', '应补（退）税额', '税款所属期起'],
      ['张三', '320101199001010011', 30, '2025-12-01']
    ])
    const social = workbook('中性文件C.xlsx', 'Sheet1', [
      ['征收项目', '应缴费额(元)', '费款所属期起'],
      ['养老保险', 300, '2025-12-01']
    ])

    expect((await classifyMonthlyPayrollFile(salary))).toBe('salary')
    expect((await classifyMonthlyPayrollFile(tax))).toBe('tax')
    expect((await classifyMonthlyPayrollFile(social))).toBe('social')
  })

  it('只改文件名不会把普通表格误判成工资、个税或社保', async () => {
    const unrelated = workbook('工资个税社保.xlsx', 'Sheet1', [['姓名', '金额'], ['张三', 100]])
    expect((await classifyMonthlyPayrollFile(unrelated))).toBeUndefined()
  })

  // 临时人员工资表同样按内容识别。判据是「养老个人 + 养老单位」这种个人／单位成对的列，
  // 在职工资、社保申报、个税申报都没有这种成对写法。
  it('临时人员工资表按内容识别，文件名叫什么都行', async () => {
    const temporary = workbook('中性文件D.xlsx', 'Sheet1', [
      ['临时人员月度工资表 · 统一填报模板 v1.0'],
      ['单位名称*', '某学校', '所属月份*', '2026-09'],
      ['序号', '姓名', '证件号码', '基本工资', '应发合计', '养老个人', '失业个人', '实发工资', '养老单位', '工伤单位'],
      [1, '张三', '320101199001010011', 4000, 4000, 396.16, 24.29, 3579.55, 792.32, 19.43]
    ])
    expect((await classifyMonthlyPayrollFile(temporary))).toBe('temporary-payroll')
  })

  it('只有个人侧、没有单位侧的表不会被当成临时人员工资表', async () => {
    const onlyPersonal = workbook('中性文件E.xlsx', 'Sheet1', [
      ['姓名', '证件号码', '养老个人', '失业个人'],
      ['张三', '320101199001010011', 396.16, 24.29]
    ])
    expect((await classifyMonthlyPayrollFile(onlyPersonal))).not.toBe('temporary-payroll')
  })

  it('在职工资明细不会被误判成临时人员工资表', async () => {
    const active = workbook('中性文件F.xlsx', 'Sheet1', [
      ['单位编码', '姓名', '证件号码', '岗位工资', '养老保险缴费', '职业年金缴费', '医疗保险', '失业保险'],
      ['019124', '张三', '320101199001010011', 3210, 396.16, 198.08, 99.04, 24.29]
    ])
    expect((await classifyMonthlyPayrollFile(active))).not.toBe('temporary-payroll')
  })

  it.each([
    'grxxlist工资明细.xlsx',
    '正常工资薪金所得-工资明细.xlsx',
    '参保职工列表模板-工资明细.xlsx'
  ])('已按内容确认的工资明细不会被专项文件名截留：%s', async (fileName) => {
    const row = RETIRED_SALARY_HEADERS.map(() => '' as unknown)
    row[RETIRED_SALARY_HEADERS.indexOf('工资类别名称')] = '事业单位退休人员'
    row[RETIRED_SALARY_HEADERS.indexOf('姓名')] = '张三'
    row[RETIRED_SALARY_HEADERS.indexOf('证件号码')] = '320101199001010011'
    const detail = workbook(fileName, 'Sheet1', [RETIRED_SALARY_HEADERS, row])

    expect((await reservedWorkflowWorksheetName(detail))).toBeUndefined()
  })
})
