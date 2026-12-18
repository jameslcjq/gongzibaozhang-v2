import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import * as XLSX from 'xlsx'
import { reactive } from 'vue'
import { cloneSalaryPrintExtraSheet, SALARY_PRINT_PAPER_LABELS } from '../../src/shared/salaryPrintPaper'
import {
  insertSalaryWebTabsBeforeRetiredHousing,
  salaryPrintPageNumbersToRanges,
  salaryWorkbookSheetCandidates,
  shouldApplySalaryPreviewResponse,
  shouldApplyVoucherPageSummary,
  splitAutomaticReportSheet
} from '../../src/renderer/src/components/monthlyPayrollPageHelpers'
import {
  buildSalaryPrintHtml,
  salaryPaperMicrons
} from '../../src/main/services/monthly-payroll/salaryPrintHtml'
import { resolveExistingSalaryPrintSourcePath } from '../../src/main/services/monthly-payroll/salaryPrintSourcePaths'
import {
  LEGACY_PAYROLL_SUMMARY_SHEET_NAME,
  PAYROLL_SUMMARY_SHEET_NAME,
  payrollSummaryDisplayName
} from '../../src/shared/reportSheetNames'

const testDir = mkdtempSync(join(tmpdir(), 'salary-print-html-'))
afterAll(() => rmSync(testDir, { recursive: true, force: true }))

const extraSheet = {
  name: '退休房补',
  rows: [
    ['退休教师房补', '', ''],
    ['序号', '姓名', '金额'],
    [1, '张三', 100]
  ],
  merges: ['A1:C1'],
  columnWidths: [1, 2, 1]
}

describe('工资表 HTML 纸张模式', () => {
  // R-PRINT-20261017-01：工资、附加报表和预览共用用户明确选择的最终排版参数。
  it('将小数缩放、字体和毫米偏移应用到工资表自身，不丢失表体', async () => {
    const options = {
      paper: 'small' as const,
      printProfiles: { salary: { scalePercent: 90.5, fontFamily: '虚构中文字体', offsetXmm: 3.2, offsetYmm: 1.1 } },
      salarySheets: [{ ...extraSheet, name: '在职工资' }]
    }
    const html = await buildSalaryPrintHtml('', options)
    expect(html).toContain('data-sheet-name="在职工资"')
    expect(html).toContain('data-print-kind="salary"')
    expect(html).toContain('--print-scale:0.905')
    expect(html).toContain('--print-offset-x:3.2mm')
    expect(html).toContain('--print-offset-y:1.1mm')
    expect(html).toContain('data-print-font="' + encodeURIComponent('虚构中文字体') + '"')
    expect(html).toContain('张三</td>')
    expect(html).toContain('class="num">100</td>')
  })

  it('同一文档分别使用公办和遗属字体、比例，退休与其他本地工资仍属于salary', async () => {
    const options = {
      paper: 'a4' as const,
      printProfiles: {
        salary: { scalePercent: 101.2, fontFamily: '虚构甲字体', offsetXmm: 0, offsetYmm: 0 },
        survivor: { scalePercent: 88.7, fontFamily: '虚构乙字体', offsetXmm: 1, offsetYmm: -2 }
      },
      salarySheets: ['公办在职', '遗属补助', '退休工资', '其他工资'].map((name) => ({ ...extraSheet, name }))
    }
    const html = await buildSalaryPrintHtml('', options)
    expect(html.match(/data-print-kind="salary"/g)).toHaveLength(3)
    expect(html.match(/data-print-kind="survivor"/g)).toHaveLength(1)
    expect(html.match(/--print-scale:1\.012/g)).toHaveLength(3)
    expect(html.match(/--print-scale:0\.887/g)).toHaveLength(1)
  })

  it('附加报表使用各自设计宽度和最终比例，避免把88.3%再乘一遍', async () => {
    const options = {
      paper: 'small' as const,
      printProfiles: {},
      extraSheets: ['自动生成', '五险一金', '工资汇总', '退休房补'].map((name) => ({ ...extraSheet, name }))
    }
    const html = await buildSalaryPrintHtml('', options)
    expect(html).toContain('data-print-design-width-mm="206"')
    expect(html).toContain('data-print-design-width-mm="182"')
    expect(html.match(/data-print-design-width-mm="200"/g)).toHaveLength(2)
    expect(html.match(/--print-scale:0\.883/g)).toHaveLength(1)
    expect(html.match(/--print-scale:0\.91/g)).toHaveLength(2)
    expect(html).toContain('data-print-paper="small"')
  })

  it('字体名不能闭合style元素或插入HTML', async () => {
    const fontFamily = '虚构</style><img src=x onerror=alert(1)>字体'
    const options = {
      paper: 'a4' as const,
      printProfiles: { salary: { scalePercent: 100, fontFamily, offsetXmm: 0, offsetYmm: 0 } },
      salarySheets: [{ ...extraSheet, name: '在职工资' }]
    }
    const html = await buildSalaryPrintHtml('', options)
    expect(html).not.toContain('<img src=x')
    expect(html.match(/<\/style>/g)).toHaveLength(1)
    expect(html).toContain('data-print-font="' + encodeURIComponent(fontFamily) + '"')
  })

  it('尾部个税列在源表为空时仍保留打印覆盖值', async () => {
    const book = XLSX.utils.book_new()
    const sheet = XLSX.utils.aoa_to_sheet([['序号', '姓名', '身份证号'], [1, '测试', 'ID-1']])
    sheet['!ref'] = 'A1:AK2'
    XLSX.utils.book_append_sheet(book, sheet, '公办在职')
    const path = join(testDir, '空个税列.xlsx')
    XLSX.writeFile(book, path)
    const html = (await buildSalaryPrintHtml(path, { paper: 'small', taxByIdCard: { 'ID-1': 61.1 } }))
    expect(html.match(/<col style=/g)).toHaveLength(25)
    expect(html).toContain('61.10</td>')
  })

  it('裁掉格式残留尾列，保留空金额、备注和有内容合并栏，宽列不再压小字体', async () => {
    const workbook = XLSX.utils.book_new()
    const sheet = XLSX.utils.aoa_to_sheet([
      ['打印范围测试'], ['序号', '姓名', '金额', '备注'], [1, '张三', 0, ''],
      ['', '签字栏']
    ])
    sheet['!merges'] = [XLSX.utils.decode_range('A1:D1'), XLSX.utils.decode_range('B4:E4')]
    sheet['!ref'] = 'A1:M4'
    sheet['!cols'] = Array.from({ length: 13 }, () => ({ wpx: 300 }))
    XLSX.utils.book_append_sheet(workbook, sheet, '遗补')
    const path = join(testDir, '格式残留.xlsx')
    XLSX.writeFile(workbook, path)
    const html = (await buildSalaryPrintHtml(path, { paper: 'small' }))
    expect(html.match(/<col style=/g)).toHaveLength(5)
    expect(html).toContain('备注</td>')
    expect(html).toContain('class="num">0</td>')
    expect(html).toContain('colspan="4">签字栏</td>')
    expect(html).toContain('--salary-font:11.000px')
    expect(html).not.toContain('style="zoom:')
  })

  it('界面明确两种模式都使用A4供纸，裁剪版的内容高为130毫米', () => {
    expect(SALARY_PRINT_PAPER_LABELS).toEqual({ small: 'A4 裁剪版（210×130）', a4: 'A4 整页' })
  })

  it('原始个税文件已搬走时回退到月结归档副本，不存在则跳过', () => {
    const archivedTaxPath = join(testDir, '归档个税.xlsx')
    writeFileSync(archivedTaxPath, 'tax')
    expect(resolveExistingSalaryPrintSourcePath(
      join(testDir, '已搬走的个税.xlsx'),
      [archivedTaxPath]
    )).toBe(archivedTaxPath)
    expect(resolveExistingSalaryPrintSourcePath(
      join(testDir, '已搬走的个税.xlsx'),
      [join(testDir, '不存在的归档个税.xlsx')]
    )).toBeUndefined()
  })

  it('210*130 仍声明 A4 页面，但只开放顶部 130mm', async () => {
    const html = (await buildSalaryPrintHtml('', { paper: 'small', extraSheets: [extraSheet] }))
    expect(html).toContain('@page { size: A4 portrait; margin: 15mm 5mm 177mm 5mm; }')
    expect(salaryPaperMicrons('small')).toEqual({ width: 210000, height: 297000 })
  })

  it('A4 使用完整页面高度', async () => {
    const html = (await buildSalaryPrintHtml('', { paper: 'a4', extraSheets: [extraSheet] }))
    expect(html).toContain('@page { size: A4 portrait; margin: 15mm 5mm 10mm 5mm; }')
    expect(salaryPaperMicrons('a4')).toEqual({ width: 210000, height: 297000 })
  })

  it('210*130 的公办在职和遗补每页最多 25 条，A4 不强制此上限', async () => {
    const workbook = XLSX.utils.book_new()
    const rows = [
      ['测试工资表'],
      ['序号', '姓名'],
      ...Array.from({ length: 51 }, (_, index) => [index + 1, `人员${index + 1}`])
    ]
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(rows), '公办在职')
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(rows), '遗属补助')
    const workbookPath = join(testDir, '25行分页.xlsx')
    XLSX.writeFile(workbook, workbookPath)

    for (const candidates of [['公办在职'], ['遗属补助']] as const) {
      const smallHtml = (await buildSalaryPrintHtml(workbookPath, {
        paper: 'small',
        onlySheetCandidates: [...candidates]
      }))
      const a4Html = (await buildSalaryPrintHtml(workbookPath, {
        paper: 'a4',
        onlySheetCandidates: [...candidates]
      }))
      expect(smallHtml.match(/<section class="sheet salary-workbook-sheet">/g)).toHaveLength(3)
      expect(smallHtml.match(/<tbody>/g)).toHaveLength(3)
      expect(a4Html.match(/<section class="sheet salary-workbook-sheet">/g)).toHaveLength(1)
      expect(smallHtml).toContain('font-size: var(--salary-font)')
    }
  })

  it('把 Vue 响应式报表转换成 Electron IPC 可克隆的普通数据', () => {
    const reactiveSheet = reactive(extraSheet)
    const payload = cloneSalaryPrintExtraSheet(reactiveSheet)
    expect(() => structuredClone(payload)).not.toThrow()
    expect(payload).toEqual(extraSheet)
  })

  it('把两张工资表页签固定放在退休房补之前', () => {
    expect(insertSalaryWebTabsBeforeRetiredHousing(['自动生成', '退休房补', '报销凭证'], true)).toEqual([
      '自动生成',
      '公办在职',
      '遗属补助',
      '退休房补',
      '报销凭证'
    ])
    expect(salaryWorkbookSheetCandidates('公办在职')).toEqual(['公办在职'])
    expect(salaryWorkbookSheetCandidates('遗属补助')).toEqual(['遗属补助', '遗补'])
  })

  it('纸张切换后拒绝旧纸张晚返回的凭证附件页数', () => {
    expect(shouldApplyVoucherPageSummary(1, 2, 'small', 'a4')).toBe(false)
    expect(shouldApplyVoucherPageSummary(2, 2, 'a4', 'a4')).toBe(true)
    expect(shouldApplyVoucherPageSummary(2, 2, 'a4', 'small')).toBe(false)
  })

  it('工资表打印页码转换为 Electron 的零起始范围', () => {
    expect(salaryPrintPageNumbersToRanges(undefined)).toBeUndefined()
    expect(salaryPrintPageNumbersToRanges([1, 3])).toEqual([
      { from: 0, to: 0 },
      { from: 2, to: 2 }
    ])
  })

  it('网页版工资表只接受最后一次异步响应', () => {
    expect(shouldApplySalaryPreviewResponse(1, 2)).toBe(false)
    expect(shouldApplySalaryPreviewResponse(2, 2)).toBe(true)
  })

  it('自动生成沿用网页版左右拆成两页', () => {
    const rows = Array.from({ length: 19 }, (_, rowIndex) =>
      Array.from({ length: 12 }, (_, columnIndex) => `${rowIndex + 1}-${columnIndex + 1}`)
    )
    const pages = splitAutomaticReportSheet({
      name: '自动生成',
      columns: Array.from({ length: 12 }, (_, index) => `列${index + 1}`),
      rows,
      columnWidths: Array.from({ length: 12 }, () => 10)
    })
    expect(pages).toHaveLength(2)
    expect(pages[0].columns).toHaveLength(4)
    expect(pages[1].columns).toHaveLength(7)
    expect(pages[0].rows).toHaveLength(13)
    expect(pages[1].rows).toHaveLength(19)
  })

  it('五险一金和工资汇总标题行无边框，身份证号码统一按文本居中', async () => {
    const insuranceHtml = (await buildSalaryPrintHtml('', {
      paper: 'a4',
      extraSheets: [{
        name: '五险一金',
        rows: [
          ['五险一金明细', '', '', '', '', '', ''],
          ['单位：元', '', '', '', '', '', ''],
          ['财务会计', '', '', '', '预算会计', '', ''],
          ['项目', '借方金额', '贷方金额', '', '项目', '借方金额', '贷方金额'],
          ['养老保险', 100, '', '', '养老保险（个人）', 50, ''],
          ['职业年金', 100, '', '', '养老保险（单位）', 50, '']
        ],
        columnWidths: [20, 8, 8, 2, 20, 8, 8],
        merges: ['A1:G1', 'A2:G2', 'A3:C3', 'E3:G3', 'D3:D6']
      }]
    }))
    expect(insuranceHtml.match(/<tr class="r-title">/g)).toHaveLength(3)
    expect(insuranceHtml).toContain('<thead><tr class="r-title">')
    expect(insuranceHtml.match(/rowspan="2"/g)).toHaveLength(2)

    const summaryHtml = (await buildSalaryPrintHtml('', {
      paper: 'a4',
      extraSheets: [{
        name: '工资汇总',
        rows: [['工资汇总表'], ['单位：人、元'], ['财政补助支出'], ['在职人数']],
        columnWidths: [1]
      }]
    }))
    expect(summaryHtml.match(/<tr class="r-title">/g)).toHaveLength(2)

    const retiredHtml = (await buildSalaryPrintHtml('', {
      paper: 'a4',
      extraSheets: [{
        name: '退休房补',
        rows: [
          ['退休教师房补', '', ''],
          ['序号', '姓名', '证件号码'],
          [1, '张三', '320101196001010011'],
          [2, '李四', '32010119600101001X']
        ],
        columnWidths: [1, 2, 4]
      }]
    }))
    expect(retiredHtml).toContain('class="id-card">320101196001010011</td>')
    expect(retiredHtml).toContain('class="id-card">32010119600101001X</td>')
  })

  it('网页版工资表启用屏幕分页容器', async () => {
    const html = (await buildSalaryPrintHtml('', {
      paper: 'small',
      screenPagination: true,
      extraSheets: [extraSheet]
    }))
    expect(html).toContain("pagesRoot.className = 'preview-pages'")
    expect(html).toContain('height: 130mm')
    expect(html).toContain('document.body.dataset.previewPages')
  })

  it('整套 PDF 按四张报表加两张工资表输出，并统一工资汇总名称', async () => {
    const workbook = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([['公办在职'], ['序号'], [1]]), '公办在职')
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([['遗属补助'], ['序号'], [1]]), '遗属补助')
    const workbookPath = join(testDir, '工资表.xlsx')
    XLSX.writeFile(workbook, workbookPath)

    const reportNames = ['自动生成', '五险一金', PAYROLL_SUMMARY_SHEET_NAME, '退休房补']
    const html = (await buildSalaryPrintHtml(workbookPath, {
      paper: 'a4',
      extraSheetsBeforeWorkbook: true,
      extraSheets: reportNames.map((name) => ({
        name,
        rows: [[name], ['序号'], [1]],
        columnWidths: [1]
      }))
    }))

    expect(html.match(/<section class="sheet(?: salary-workbook-sheet)?">/g)).toHaveLength(6)
    const orderedLabels = [...reportNames, '公办在职', '遗属补助']
    for (let index = 1; index < orderedLabels.length; index += 1) {
      expect(html.indexOf(orderedLabels[index - 1])).toBeLessThan(html.indexOf(orderedLabels[index]))
    }
    expect(payrollSummaryDisplayName(LEGACY_PAYROLL_SUMMARY_SHEET_NAME)).toBe('工资汇总')
  })
})
