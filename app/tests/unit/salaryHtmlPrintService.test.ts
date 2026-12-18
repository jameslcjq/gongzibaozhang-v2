import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PDFDocument } from 'pdf-lib'
import * as XLSX from 'xlsx'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  root: '', fontChecks: [] as string[], fontFailure: '', renderFailure: '', sourceFailure: '',
  workbook: undefined as XLSX.WorkBook | undefined,
  windows: [] as Array<{ html: string; closed: boolean; printOptions?: Record<string, unknown>; measured: boolean; options: any }>
}))
vi.mock('../../src/main/config/paths', () => ({ getUniqueDataOutputPath: (name: string) => join(state.root, name) }))
vi.mock('../../src/main/services/systemPrintFonts', () => ({
  assertSystemPrintFontAvailable: async (font: string) => {
    state.fontChecks.push(font)
    if (state.fontFailure) throw new Error(state.fontFailure)
  }
}))
vi.mock('../../src/main/services/readExternalWorkbook', () => ({
  readExternalWorkbook: async () => {
    if (state.sourceFailure) throw new Error(state.sourceFailure)
    return state.workbook
  }
}))
vi.mock('../../src/main/services/monthly-payroll/integratedSalaryPrint', () => ({
  loadIntegratedSalaryPrintSheets: async () => { throw new Error('不应读取真实工资表') }
}))
vi.mock('../../src/main/services/monthly-payroll/monthlyPayrollParsers', () => ({
  parseSalaryWorkbook: async () => ({ activePeople: [] }), parseTaxWorkbook: async () => ({ rows: [] })
}))
vi.mock('electron', () => ({
  app: { getPath: () => state.root },
  BrowserWindow: class {
    entry: (typeof state.windows)[number]
    constructor(options: unknown) {
      this.entry = { html: '', closed: false, measured: false, options }
      state.windows.push(this.entry)
    }
    async loadFile(path: string) { this.entry.html = readFileSync(path, 'utf8') }
    webContents = {
      setWindowOpenHandler() {}, on() {},
      executeJavaScript: async (script: string) => {
        if (state.renderFailure) throw new Error(state.renderFailure)
        if (script.includes('document.fonts.ready')) this.entry.measured = true
        return { value: { html: this.entry.html, pageCount: 1 } }
      },
      print: (options: Record<string, unknown>, callback: (success: boolean) => void) => {
        expect(this.entry.measured).toBe(true)
        this.entry.printOptions = options
        callback(true)
      },
      printToPDF: async () => {
        expect(this.entry.measured).toBe(true)
        const pdf = await PDFDocument.create()
        pdf.addPage([595.28, 841.89])
        return Buffer.from(await pdf.save())
      }
    }
    showInactive() {}
    isDestroyed() { return this.entry.closed }
    close() { this.entry.closed = true }
  }
}))

import {
  exportSalaryWorkbookPdf, getSalaryHtmlPrintPageSummary, getSalaryWorkbookHtml, printSalaryWorkbookHtml
} from '../../src/main/services/monthly-payroll/salaryHtmlPrintService'
import { executeReportPrintPagination } from '../../src/shared/reportPrintPagination'

const profile = { scalePercent: 95.3, fontFamily: '虚构已安装字体', offsetXmm: 1.2, offsetYmm: -0.5 }
const extraSheet = { name: '退休房补', rows: [['虚构退休房补'], ['序号', '姓名', '金额'], [1, '虚构甲', 123.45]], columnWidths: [1, 2, 2] }
const request = () => ({
  salaryWorkbookPath: '', paper: 'small' as const, extraSheetsOnly: true, extraSheets: [extraSheet],
  printProfiles: { 'retired-housing': profile }
})

beforeEach(() => {
  state.root = mkdtempSync(join(tmpdir(), 'gzbz-salary-print-service-'))
  state.fontChecks = []
  state.windows = []
  state.fontFailure = state.renderFailure = state.sourceFailure = ''
  state.workbook = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(state.workbook, XLSX.utils.aoa_to_sheet([
    ['虚构工资表'], ['序号', '姓名', '金额'], [1, '虚构甲', 100]
  ]), '公办在职')
})
afterEach(() => rmSync(state.root, { recursive: true, force: true }))

describe('R-PRINT-20261017-01 工资HTML输出入口一致性（隔离配置、工资库和打印设备）', () => {
  it('R-PRINT-20261021-01 打印设备收到当前报表实际方向，旧配置保持纵向', async () => {
    await printSalaryWorkbookHtml({ ...request(), printProfiles: { 'retired-housing': { ...profile, orientation: 'landscape' } } })
    expect(state.windows.at(-1)?.printOptions?.landscape).toBe(true)
    await printSalaryWorkbookHtml(request())
    expect(state.windows.at(-1)?.printOptions?.landscape).toBe(false)
  })
  it('只有显式extraSheetsOnly才能无工资源打印；预览、打印、PDF和计页使用同一排版', async () => {
    const input = request()
    const html = await getSalaryWorkbookHtml(input)
    expect(html).toContain('虚构甲')
    expect(html).toContain('--print-scale:0.953')
    await printSalaryWorkbookHtml({ ...input, printerName: '虚构打印机' })
    const pdf = await exportSalaryWorkbookPdf(input)
    expect(existsSync(pdf.pdfPath)).toBe(true)
    expect(await getSalaryHtmlPrintPageSummary(input)).toMatchObject({ totalPages: 1, items: [{ sheetName: '退休房补', pages: 1 }] })
    expect(state.windows).toHaveLength(4)
    expect(state.windows.every((win) => win.measured && win.closed && win.html.includes('--print-scale:0.953'))).toBe(true)
    expect(state.windows[1].printOptions?.scaleFactor).toBe(100)
    // 实际Electron探针确认 javascript:false 连主进程受控测量也会阻止；页面脚本由CSP禁止。
    expect(state.windows[1].options.webPreferences).toMatchObject({ sandbox: true, javascript: true, nodeIntegration: false, contextIsolation: true })
    expect(state.windows[1].html).toContain("script-src 'none'")
    expect(state.windows[1].html).not.toContain('<script>')
    await expect(getSalaryWorkbookHtml({ ...input, extraSheetsOnly: false })).rejects.toThrow('工资表文件不存在')
    await expect(getSalaryWorkbookHtml({ ...input, extraSheets: [] })).rejects.toThrow('没有可打印')
  })

  it('字体不可用时所有正式输出明确失败，不先建立打印窗口', async () => {
    state.fontFailure = '选定字体已卸载'
    await expect(getSalaryWorkbookHtml(request())).rejects.toThrow('选定字体已卸载')
    await expect(printSalaryWorkbookHtml(request())).rejects.toThrow('选定字体已卸载')
    await expect(exportSalaryWorkbookPdf(request())).rejects.toThrow('选定字体已卸载')
    await expect(getSalaryHtmlPrintPageSummary(request())).rejects.toThrow('选定字体已卸载')
    expect(state.windows).toHaveLength(0)
  })

  it('真正计页的排版溢出不能被当成缺工作表而跳过', async () => {
    const salaryWorkbookPath = join(state.root, '虚构.xlsx')
    writeFileSync(salaryWorkbookPath, 'parsed by isolated fictional workbook reader')
    state.renderFailure = '虚构合并区域超出纸面'
    await expect(getSalaryHtmlPrintPageSummary({ salaryWorkbookPath, paper: 'small', printProfiles: { salary: profile } }))
      .rejects.toThrow('虚构合并区域超出纸面')
    expect(state.windows.every((win) => win.closed)).toBe(true)
  })

  it('损坏工资源不能被计页catch当作缺工作表并返回零页', async () => {
    const salaryWorkbookPath = join(state.root, '虚构损坏.xlsx')
    writeFileSync(salaryWorkbookPath, 'fictional malformed source')
    state.sourceFailure = '虚构工作簿解析失败'
    await expect(getSalaryHtmlPrintPageSummary({ salaryWorkbookPath, paper: 'small', printProfiles: { salary: profile } }))
      .rejects.toThrow('虚构工作簿解析失败')
  })

  it('受控测量信封保留纸面失败原因，不把无效页数当作成功', async () => {
    await expect(executeReportPrintPagination(async () => ({ error: '报表「虚构」金额超出纸面' })))
      .rejects.toThrow('报表「虚构」金额超出纸面')
    for (const pageCount of [0, -1, 1.5, NaN, '2']) {
      await expect(executeReportPrintPagination(async () => ({ value: { html: '<html>虚构</html>', pageCount } })))
        .rejects.toThrow('打印分页结果无效')
    }
    const completed = { html: '<html><body data-print-pagination-complete="true">虚构</body></html>', pageCount: 2 }
    expect(await executeReportPrintPagination(async () => ({ value: completed }))).toEqual(completed)
  })
})
