import { readFileSync } from 'node:fs'
import { parse } from '@vue/compiler-sfc'
import ts from 'typescript'
import { computed, ref } from 'vue'
import { describe, expect, it, vi } from 'vitest'
import { cloneSalaryPrintExtraSheet, normalizeSalaryPrintPaper } from '../../src/shared/salaryPrintPaper'
import { reportPrintKindForSheet } from '../../src/shared/reportPrintSettings'
import { isReportPrintSheet, salaryPrintPageNumbersToRanges, shouldApplySalaryPreviewResponse } from '../../src/renderer/src/components/monthlyPayrollPageHelpers'

const filename = new URL('../../src/renderer/src/components/MonthlyPayrollPage.vue', import.meta.url)
const parsed = parse(readFileSync(filename, 'utf8'))
const printSheet = { name: '校聘工资表', rows: [['虚构学校202609校聘工资表'], ['姓名', '应发', '个人代扣', '实发'], ['虚构甲', '1100.00', '100.00', '1000.00']], merges: ['A1:D1'] }
function screen() {
  const item = { id: 8, period: '2026-09', reportPeriod: '2026-10', version: 2 }
  const profile = { salary: { scalePercent: 92, fontFamily: 'SimSun', offsetXmm: 4, offsetYmm: 2 } }
  const schoolHirePrintSheet = ref<unknown>(null), activeReportSheet = ref(''), reportGroup = ref('regular')
  const selectedSchoolHireReport = ref<unknown>(null), salaryPreviewHtml = ref(''), period = ref('2026-10')
  const messages = { error: vi.fn(), warning: vi.fn(), success: vi.fn() }
  const api = {
    getTemporaryPayrollReportHtml: vi.fn(async (_request: unknown) => ({ html: '旧独立预览不使用', period: item.period, version: item.version, printSheet })),
    getSalaryWorkbookHtml: vi.fn(async (_request: unknown) => '<html>公共工资预览</html>'),
    printSalaryWorkbookHtml: vi.fn(async (_request: unknown) => {}), printTemporaryPayrollReport: vi.fn(),
    getSalaryWorkbookPrintPageSummary: vi.fn(async () => ({ totalPages: 2 })),
    exportSalaryWorkbookPdf: vi.fn(async () => ({ pdfPath: 'fictional.pdf' })),
    exportTemporaryPayrollReportExcel: vi.fn(async () => ({ filePath: 'fictional.xlsx' })), openLocalPath: vi.fn(async () => '')
  }
  const resolveSalaryPrintPaths = vi.fn(() => null)
  const bindings = {
    window: { salaryApi: api }, reportGroup, activeReportSheet, selectedSchoolHireReport, selectedPeriodText: period,
    schoolHireReportDocument: ref('salary-sheet'), schoolHireReportLoading: ref(false), schoolHireReportError: ref(''), schoolHireReportHtml: ref(''), schoolHirePrintSheet,
    schoolHirePreviewSequence: 0, loadSchoolHireBundle: vi.fn(async () => {}),
    salaryPreviewRequestId: 0, salaryPreviewHtml, salaryPreviewLoading: ref(false), salaryPreviewError: ref(''),
    resolveSalaryPrintPaths, isOrdinaryHtmlPreviewActive: { get value() { return isReportPrintSheet(activeReportSheet.value) } },
    normalizeSalaryPrintPaper, shouldApplySalaryPreviewResponse, printSettings: ref({ salaryPaper: 'small', reportPrinterName: '虚构报表打印机' }),
    allReportPrintProfiles: computed(() => profile), salaryPdfExporting: ref(false), printing: ref(false), salaryExcelExporting: ref(false),
    salaryCompanionSheets: () => schoolHirePrintSheet.value ? [cloneSalaryPrintExtraSheet(schoolHirePrintSheet.value as typeof printSheet)] : [],
    printPageRangeText: ref('1'), salaryPrintPageNumbersToRanges, ElMessage: messages,
    cleanRemoteErrorMessage: (error: Error) => error.message
  }
  const names = ['viewSchoolHireReport', 'loadSalaryWorkbookHtml', 'ordinaryReportRequest', 'sendOrdinaryReportToPrinter', 'parsePrintPageSelection', 'exportSalaryWorkbookPdf', 'exportSalaryExcel']
  const ast = ts.createSourceFile('page.ts', parsed.descriptor.scriptSetup!.content, ts.ScriptTarget.Latest, true)
  const functions = ast.statements.filter(node => ts.isFunctionDeclaration(node) && node.name && names.includes(node.name.text))
  expect(functions).toHaveLength(names.length)
  const code = ts.transpileModule(functions.map(node => node.getText(ast)).join('\n'), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
  const page = new Function(...Object.keys(bindings), `${code};return {${names.join(',')}};`)(...Object.values(bindings))
  return { page, item, api, profile, schoolHirePrintSheet, salaryPreviewHtml, reportGroup, activeReportSheet, period, resolveSalaryPrintPaths, messages }
}

describe('R-SCHOOLHIRE-COMMON-PRINT-20261020 校聘使用公共工资预览与打印', () => {
  it('指定所属月份版本，公共预览和打印发送同一工资profile/纸张/金额，支持页码', async () => {
    const view = screen()
    await view.page.viewSchoolHireReport(view.item, 'salary-sheet')
    expect(view.api.getTemporaryPayrollReportHtml).toHaveBeenCalledWith({ period: '2026-09', reportPeriod: '2026-10', version: 2, document: 'salary-sheet', requireCurrent: false, includeEmployer: false })
    expect(view.salaryPreviewHtml.value).toBe('<html>公共工资预览</html>')
    expect(view.activeReportSheet.value).toBe('校聘工资表')
    await view.page.sendOrdinaryReportToPrinter('校聘工资表')
    const preview = view.api.getSalaryWorkbookHtml.mock.calls[0][0] as any
    const printed = view.api.printSalaryWorkbookHtml.mock.calls[0][0] as any
    expect(preview).toMatchObject({ extraSheetsOnly: true, paper: 'small', printProfiles: view.profile, extraSheets: [printSheet] })
    expect(printed).toEqual({ ...preview, printerName: '虚构报表打印机', pageRanges: [{ from: 0, to: 0 }] })
    expect(() => structuredClone(printed)).not.toThrow()
    expect(view.api.printTemporaryPayrollReport).not.toHaveBeenCalled()
    expect(reportPrintKindForSheet('校聘工资表')).toBe(reportPrintKindForSheet('在职工资'))
    expect(view.messages.error).not.toHaveBeenCalled()
  })
  it('校聘PDF使用公共接口且不混入在职源，Excel仍绑定9月第2版', async () => {
    const view = screen()
    await view.page.viewSchoolHireReport(view.item, 'salary-sheet')
    view.resolveSalaryPrintPaths.mockClear()
    await view.page.exportSalaryWorkbookPdf(); await view.page.exportSalaryExcel()
    expect(view.api.exportSalaryWorkbookPdf).toHaveBeenCalledWith(expect.objectContaining({ extraSheetsOnly: true, salaryWorkbookPath: '', extraSheets: [printSheet], printProfiles: view.profile }))
    expect(view.api.exportTemporaryPayrollReportExcel).toHaveBeenCalledWith({ period: '2026-09', version: 2, reportPeriod: '2026-10', document: 'salary-sheet', requireCurrent: false, includeEmployer: false })
    expect(view.resolveSalaryPrintPaths).not.toHaveBeenCalled()
    expect(view.messages.error).not.toHaveBeenCalled()
  })
  it('迟到的旧月工资返回不显示、不用于打印', async () => {
    const view = screen()
    let release!: (result: any) => void
    view.api.getTemporaryPayrollReportHtml.mockReturnValueOnce(new Promise(resolve => { release = resolve }))
    const loading = view.page.viewSchoolHireReport(view.item, 'salary-sheet')
    await new Promise<void>(resolve => setImmediate(resolve))
    view.period.value = '2026-11'
    release({ period: '2026-09', version: 2, printSheet }); await loading
    expect(view.schoolHirePrintSheet.value).toBeNull()
    expect(view.api.getSalaryWorkbookHtml).not.toHaveBeenCalled()
  })
  it('保留校聘工资标签，去掉独立预览按钮及历史重复入口', () => {
    const template = parsed.descriptor.template!.content
    expect(template).toContain('label="校聘工资表"')
    expect(template).not.toContain('>记账凭证</el-button>')
    expect(template).not.toContain('openHistoricalReport')
    const schoolActions = template.slice(template.indexOf('<span class="history-action-label">校聘操作</span>'), template.indexOf('<el-table-column label="在职"'))
    expect(schoolActions).not.toContain('>报表文件<')
    expect(schoolActions).not.toContain('>查看报表<')
    expect(schoolActions).toContain('>打印与导出<')
    expect(schoolActions).toContain('推送凭证')
    expect(schoolActions).toContain('校聘月结')
    expect(template).not.toContain('@click="archiveHistoryRun(selectedHistoryRun)"')
    expect(template).toContain('@click="archiveHistoryRun(row)"')
    expect(template).toMatch(/<el-button\s+v-if="reportGroup === 'regular'"\s+type="primary"\s+:icon="Printer"[\s\S]*?@click="printAllReports"/)
  })
})
