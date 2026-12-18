import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as XLSX from 'xlsx'

vi.mock('electron', () => ({
  app: {
    getName: () => 'gongzi-reimbursement-electron',
    getPath: () => tmpdir(),
    isPackaged: false
  }
}))

import { parseSalaryWorkbook } from '../../src/main/services/monthly-payroll/monthlyPayrollParsers'
import { buildSalaryPrintHtml } from '../../src/main/services/monthly-payroll/salaryPrintHtml'
import {
  buildPrintSalaryScript,
  buildSalaryPageSummaryScript,
  buildWriteTaxScript
} from '../../src/main/services/monthly-payroll/salaryPrintScripts'
import { readAnnualSalaryRowsFromWorkbook } from '../../src/main/services/annualAdjustmentHelpers'

const tempDirs: string[] = []

function createSalaryWorkbookWithWhitespaceSheets(): string {
  const dir = mkdtempSync(join(tmpdir(), 'gzbz-sheet-ws-'))
  tempDirs.push(dir)
  const filePath = join(dir, 'sample-salary.xlsx')
  const wb = XLSX.utils.book_new()

  const activeHeader = [
    '序号', '部门', '身份证号', '人员编号', '姓名',
    '岗位工资', '薪级工资', '基本补发', '应发基础工资', '教龄津贴', '岗位津贴', '生活补贴', '绩效补发',
    '基础性绩效', '乡镇补贴', '边远乡镇补贴', '住房补贴', '交通补贴', '应发工资合计',
    '养老保险', '职业年金', '医保大病统筹', '失业保险', '住房公积金', '个税', '扣款补发', '补扣工资', '五险一金', '实发工资合计'
  ]
  const activePerson = [
    1, '小学部', '321322199001011234', 'P001', '张测试',
    3000, 1000, 0, 4000, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 4000,
    320, 160, 80, 20, 400, 0, 0, 0, 980, 3020
  ]
  const activeTotal = [
    1, '', '', '', '合计',
    3000, 1000, 0, 4000, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 4000,
    320, 160, 80, 20, 400, 0, 0, 0, 980, 3020
  ]
  const activeRows = [['测试学校 2026年10月工资表'], activeHeader, activePerson, activeTotal]
  const survivorRow = Array(29).fill('')
  survivorRow[0] = 1
  survivorRow[2] = '321322195001011234'
  survivorRow[4] = '李遗属'
  survivorRow[17] = 800
  survivorRow[28] = 800
  const survivorTotal = Array(29).fill('')
  survivorTotal[0] = 1
  survivorTotal[4] = '合计'
  survivorTotal[17] = 800
  survivorTotal[28] = 800
  const survivorRows = [
    ['测试学校遗属补助表'],
    ['序号', '部门', '身份证号', '人员编号', '姓名'],
    survivorRow,
    survivorTotal
  ]

  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['说明']]), '封面')
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(activeRows), '公办在职 ')
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(survivorRows), '遗补 ')
  XLSX.writeFile(wb, filePath)
  return filePath
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('salary workbook sheet name whitespace tolerance', () => {
  it('parses 公办在职 and 遗补 sheets when sheet names have trailing whitespace', async () => {
    const filePath = createSalaryWorkbookWithWhitespaceSheets()
    const summary = await parseSalaryWorkbook(filePath)
    expect(summary.activePeople).toHaveLength(1)
    expect(summary.activePeople[0].name).toBe('张测试')
    expect(summary.active['实发工资合计']).toBe(3020)
    expect(summary.survivorPeople).toHaveLength(1)
    expect(summary.survivorPeople[0].name).toBe('李遗属')
    expect(summary.survivor['合计']).toBe(800)
  })

  it('builds print HTML for 公办在职 and 遗补 sheets with trailing whitespace', async () => {
    const filePath = createSalaryWorkbookWithWhitespaceSheets()
    const html = await buildSalaryPrintHtml(filePath, { paper: 'a4' })
    expect(html).toContain('张测试')
    expect(html).toContain('李遗属')

    const activeOnlyHtml = await buildSalaryPrintHtml(filePath, {
      paper: 'a4',
      onlySheetCandidates: ['公办在职']
    })
    expect(activeOnlyHtml).toContain('张测试')
    expect(activeOnlyHtml).not.toContain('李遗属')
  })

  it('reads annual adjustment salary rows from 公办在职 with trailing whitespace even when not first sheet', async () => {
    const filePath = createSalaryWorkbookWithWhitespaceSheets()
    const result = await readAnnualSalaryRowsFromWorkbook(filePath)
    expect(result.salaryRows).toHaveLength(1)
    expect(result.salaryRows[0].name).toBe('张测试')
  })

  it('generates PowerShell print/tax scripts that match trimmed sheet names', () => {
    const printScript = buildPrintSalaryScript({
      salaryWorkbookPath: 'C:\\temp\\a.xlsx',
      printerName: '',
      paperName: 'A4',
      taxByIdCard: { '321322199001011234': 10 },
      salarySheetNames: ['公办在职', '遗补']
    })
    const summaryScript = buildSalaryPageSummaryScript({
      salaryWorkbookPath: 'C:\\temp\\a.xlsx',
      printerName: '',
      paperName: 'A4',
      taxByIdCard: {},
      salarySheetNames: ['公办在职', '遗补']
    })
    const writeTaxScript = buildWriteTaxScript({
      salaryWorkbookPath: 'C:\\temp\\a.xlsx',
      taxByIdCard: { '321322199001011234': 10 }
    })
    expect(printScript).toContain('Find-WorkbookSheet')
    expect(summaryScript).toContain('Find-WorkbookSheet')
    expect(writeTaxScript).toContain('Find-WorkbookSheet')
  })
})
