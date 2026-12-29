import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { parse } from '@vue/compiler-sfc'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'
import { monthlyReportPrintProfiles } from '../../src/renderer/src/monthly-payroll/reportPrintRequests'
import { getReportPrintProfile, reportPrintKindForSheet, withReportPrintProfile } from '../../src/shared/reportPrintSettings'
import { normalizeSalaryPrintPaper } from '../../src/shared/salaryPrintPaper'
import { isPayrollSummarySheetName, PAYROLL_SUMMARY_SHEET_NAME, payrollSummaryDisplayTitle } from '../../src/shared/reportSheetNames'
import { isRetiredHousingSheetName } from '../../src/renderer/src/monthly-payroll/reportPresentation'
import type { MonthlyPayrollPrintSettings } from '../../src/shared/types'
import { isVoucherPrintSheet, shouldApplyVoucherPageSummary } from '../../src/renderer/src/components/monthlyPayrollPageHelpers'

/** 执行真实组件函数；只替换状态来源与 IPC，避免复制另一套打印请求构造逻辑。 */
function componentFunctions(names: string[], bindings: Record<string, unknown>, componentFile = 'MonthlyPayrollPage.vue') {
  const filename = resolve('src/renderer/src/components', componentFile)
  const { descriptor } = parse(readFileSync(filename, 'utf8'), { filename })
  const source = ts.createSourceFile(filename + '.ts', descriptor.scriptSetup!.content, ts.ScriptTarget.Latest, true)
  const functions = source.statements.filter((statement): statement is ts.FunctionDeclaration =>
    ts.isFunctionDeclaration(statement) && Boolean(statement.name && names.includes(statement.name.text)))
  if (functions.length !== names.length) throw new Error('打印组件测试没有找到全部真实函数')
  const code = ts.transpileModule(functions.map((statement) => statement.getText(source)).join('\n'), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
  return new Function(...Object.keys(bindings), `${code}; return { ${names.join(', ')} };`)(...Object.values(bindings))
}

const settings = (): MonthlyPayrollPrintSettings => ({
  reportPrinterName: '虚构报表打印机', reportScale: 100, reportOffsetX: 3,
  voucherPrinterName: '虚构针打', voucherOffsetX: 10, voucherOffsetY: 10, salaryPaper: 'small'
})

describe('R-PRINT-20261017-01 月度报表真实请求与历史来源', () => {
  it('R-SCHOOLHIRE-TABS-20261020 同行页签按选中校聘版本取数，切回正式报表不改月份和版本', async () => {
    const item = { id: 8, period: '2026-09', reportPeriod: '2026-10', version: 2 }
    const reportGroup = { value: 'regular' }
    const activeReportSheet = { value: '自动生成' }
    const schoolHireReportDocument = { value: 'salary-sheet' }
    const selectedSchoolHireReport = { value: item }
    const schoolHireReportHtml = { value: '' }
    const getHtml = vi.fn(async (request: { document: string }) => ({ html: request.document, period: item.period, version: item.version, printSheet: { name: '校聘工资表', rows: [['虚构校聘']] } }))
    const api = componentFunctions(['selectReportTab', 'viewSchoolHireReport'], {
      reportGroup, activeReportSheet, selectedSchoolHireReport, schoolHireReportDocument, schoolHireReportHtml,
      selectedReportTab: { get value() { return reportGroup.value === 'regular' ? activeReportSheet.value : schoolHireReportDocument.value === 'salary-sheet' ? '校聘工资表' : '校聘报销凭证' } },
      printing: { value: false }, salaryPdfExporting: { value: false },
      schoolHirePreviewSequence: 0, schoolHireReportLoading: { value: false }, schoolHireReportError: { value: '' },
      selectedPeriodText: { value: '2026-10' }, schoolHirePrintSheet: { value: null }, salaryPreviewRequestId: 0,
      salaryPreviewHtml: { value: '' }, salaryPreviewError: { value: '' }, loadSalaryWorkbookHtml: vi.fn(async () => {}),
      window: { salaryApi: { getTemporaryPayrollReportHtml: getHtml } }, loadSchoolHireBundle: vi.fn(async () => {})
    })
    await api.selectReportTab('报销凭证')
    expect(getHtml).not.toHaveBeenCalled()
    expect(reportGroup.value).toBe('regular')
    expect(activeReportSheet.value).toBe('报销凭证')
    await api.selectReportTab('五险一金')
    expect(reportGroup.value).toBe('regular')
    expect(activeReportSheet.value).toBe('五险一金')
    expect(selectedSchoolHireReport.value).toEqual(item)
    await api.selectReportTab('校聘工资表')
    expect(getHtml).toHaveBeenLastCalledWith(expect.objectContaining({ period: '2026-09', version: 2, document: 'salary-sheet' }))
    expect(reportGroup.value).toBe('schoolhire')
    expect(activeReportSheet.value).toBe('校聘工资表')
  })
  it('同一个map保留各报表/字体/纸张独立设置，原最终比例不叠乘', () => {
    const configured = withReportPrintProfile(withReportPrintProfile(settings(), 'summary', 'small', {
      scalePercent: 95.2, fontFamily: '虚构宋体', offsetXmm: 4, offsetYmm: 1
    }), 'salary', 'small', { scalePercent: 105.3, fontFamily: '虚构黑体', offsetXmm: 0, offsetYmm: 2 })
    const request = monthlyReportPrintProfiles(configured, 'small')
    expect(request.summary).toEqual({ scalePercent: 95.2, fontFamily: '虚构宋体', offsetXmm: 4, offsetYmm: 1 })
    expect(request.salary).toEqual({ scalePercent: 105.3, fontFamily: '虚构黑体', offsetXmm: 0, offsetYmm: 2 })
    expect(request.automatic?.scalePercent).toBe(88.3)
    expect(monthlyReportPrintProfiles(configured, 'a4').summary?.scalePercent).toBe(91)
  })

  it('历史快照的退休房补旧名不与动态退休工资明细页重名，也不丢失原金额', () => {
    const api = componentFunctions(['reportSheetForDisplay'], { isPayrollSummarySheetName, PAYROLL_SUMMARY_SHEET_NAME, payrollSummaryDisplayTitle, isRetiredHousingSheetName })
    const historical = { name: '退休工资', rows: [['退休教师房补'], ['虚构人员', 200.5]], columns: ['姓名', '金额'] }
    const normalized = api.reportSheetForDisplay(historical)
    expect(normalized.name).toBe('退休房补')
    expect(normalized.rows).toEqual(historical.rows)
    expect(historical.name).toBe('退休工资')
  })

  it('初次设置读取迟到时，不能覆盖其间已保存的新排版，也不能污染打印设置缓存', async () => {
    const cache = await import('../../src/renderer/src/monthly-payroll/printOptionsCache')
    const original = settings()
    const edited = withReportPrintProfile(original, 'summary', 'small', {
      scalePercent: 95.2, fontFamily: '虚构新中文字体', offsetXmm: 4, offsetYmm: 1
    })
    const printSettings = { value: original }
    let releaseInitial!: (value: MonthlyPayrollPrintSettings) => void
    const api = componentFunctions([
      'loadPrintOptions', 'applyPrintOptions', 'normalizeReportScale',
      'updateCurrentReportProfile', 'acceptSavedPrintSettings'
    ], {
      ...cache,
      printers: { value: [] }, printSettings, printSettingsSaveId: 0,
      activeReportSheet: { value: '工资发放汇总' },
      getReportPrintProfile, reportPrintKindForSheet, withReportPrintProfile, normalizeSalaryPrintPaper,
      saveReportPrintProfile: vi.fn(async () => edited),
      window: { salaryApi: {
        listPrinters: vi.fn(async () => []),
        getMonthlyPayrollPrintSettings: vi.fn(() => new Promise<MonthlyPayrollPrintSettings>((resolveValue) => {
          releaseInitial = resolveValue
        }))
      } },
      ElMessage: { error: vi.fn() }, cleanRemoteErrorMessage: (error: Error) => error.message
    })
    const loading = api.loadPrintOptions()
    try {
      await api.updateCurrentReportProfile({ scalePercent: 95.2, fontFamily: '虚构新中文字体', offsetXmm: 4, offsetYmm: 1 })
      expect(getReportPrintProfile(printSettings.value, 'summary', 'small').scalePercent).toBe(95.2)
    } finally {
      releaseInitial(original)
      await loading
    }
    expect(getReportPrintProfile(printSettings.value, 'summary', 'small').scalePercent).toBe(95.2)
    const cached = await cache.loadCachedMonthlyPayrollPrintOptions(async () => {
      throw new Error('已经加载的设置不应再次读取')
    })
    expect(getReportPrintProfile(cached.settings, 'summary', 'small').fontFamily).toBe('虚构新中文字体')
  })

  it('历史附件计页与实际打印使用同一归档工资和个税来源，不能用本月监控文件', async () => {
    const count = vi.fn().mockResolvedValue({ items: [], totalPages: 0 })
    const bindings = {
      salaryPrintMode: { value: 'salary-workbook' }, isSelectedMonthCurrent: { value: false },
      selectedHistoryRun: { value: { year: 2026, month: 9, sourceSalaryPath: 'history-2026-09.xlsx', sourceTaxPath: 'history-tax-2026-09.xlsx' } },
      salarySourcePath: { value: 'current-2026-10.xlsx' }, selectedPeriod: { value: { year: 2026, month: 9 } },
      detected: { value: { salaryWorkbookPath: 'current-2026-10.xlsx', taxWorkbookPath: 'current-tax-2026-10.xlsx' } },
      effectiveSourcePath: (kind: string) => kind === 'salary' ? 'current-2026-10.xlsx' : 'current-tax-2026-10.xlsx',
      getArchivedSalaryWorkbookPaths: () => ['archive-salary-2026-09.xlsx'],
      getArchivedTaxWorkbookPaths: () => ['archive-tax-2026-09.xlsx'],
      salaryCompanionSheets: () => [], printSettings: { value: settings() },
      monthlyReportPrintProfiles, normalizeSalaryPrintPaper,
      window: { salaryApi: { getSalaryWorkbookPrintPageSummary: count } }
    }
    const api = componentFunctions(['resolveSalaryPrintPaths', 'getSalaryPrintPageSummary'], bindings)
    const printed = api.resolveSalaryPrintPaths()
    await api.getSalaryPrintPageSummary('small')
    expect(count.mock.calls[0][0].salaryWorkbookPath).toBe(printed.salaryWorkbookPath)
    expect(count.mock.calls[0][0].taxWorkbookPath).toBe(printed.taxWorkbookPath)
    expect(count.mock.calls[0][0].salaryWorkbookFallbackPaths).toEqual(printed.salaryWorkbookFallbackPaths)
    expect(count.mock.calls[0][0].printProfiles).toEqual(monthlyReportPrintProfiles(settings(), 'small'))
  })

  it('全部打印切到凭证时即使触发另一轮后台计页，也不会用空值或快照旧页数发送针打', async () => {
    const activeReportSheet = { value: '工资汇总' }
    const voucherPrintTotalPages = { value: null as number | null }
    const sentPageCounts: Array<number | null> = []
    const messages = { warning: vi.fn(), error: vi.fn(), success: vi.fn() }
    let releaseBackground!: (value: { totalPages: number }) => void
    let activated = false
    let api: ReturnType<typeof componentFunctions>
    const calculate = vi.fn()
      .mockResolvedValueOnce({ totalPages: 24 })
      .mockImplementationOnce(() => new Promise((resolve) => { releaseBackground = resolve }))
      .mockResolvedValue({ totalPages: 24 })
    const bindings = {
      availablePrintAllSheets: { value: ['报销凭证'] }, resolveSalaryPrintPaths: () => null,
      printSettings: { value: settings() }, printing: { value: false }, activeReportSheet,
      activeSheet: { get value() { return { name: activeReportSheet.value } } },
      voucherStack: { value: {} }, printablePageCountForSheet: () => 1, assertVoucherPrintBounds: vi.fn(),
      salaryPdfExporting: { value: false }, report: { value: { period: '2026-10', sheets: [] } },
      printPageRangeText: { value: '' },
      voucherPrintProfile: { value: { fontFamily: '', fontScale: 1.1, offsetXmm: 10, offsetYmm: 10 } },
      allReportPrintProfiles: { value: monthlyReportPrintProfiles(settings(), 'small') },
      voucherPrintTotalPages, voucherPrintTotalPagesLoading: { value: false }, voucherPageSummaryRequestId: 0,
      normalizeSalaryPrintPaper, shouldApplyVoucherPageSummary, isVoucherPrintSheet,
      buildVoucherPrintPageSummary: calculate, ensurePrintFontAvailable: async () => {}, document: { fonts: { ready: Promise.resolve() } },
      nextTick: async () => {
        // Vue 切到凭证时的后台刷新，与用户打印请求并发；执行的计页函数仍是实际组件代码。
        if (activeReportSheet.value === '报销凭证' && !activated) {
          activated = true
          void api.refreshVoucherPrintTotalPages().catch((error: unknown) => messages.warning(error))
        }
      },
      printCurrentViewForSheet: async () => { sentPageCounts.push(voucherPrintTotalPages.value) },
      sendOrdinaryReportToPrinter: vi.fn(), window: { salaryApi: { printSalaryWorkbookHtml: vi.fn() } }, ElMessage: messages
    }
    api = componentFunctions(['printAllReports', 'prepareVoucherPrint', 'refreshVoucherPrintTotalPages', 'printContextKey', 'assertPrintContext'], bindings)
    const job = api.printAllReports()
    await new Promise<void>((resolve) => setImmediate(resolve))
    releaseBackground?.({ totalPages: 24 })
    await job
    expect(sentPageCounts).toEqual([24])
    expect(messages.error).not.toHaveBeenCalled()
  })

  it('凭证越界时单打和全部打印均不发任务，修正后按原顺序打印', async () => {
    const activeReportSheet = { value: '报销凭证' }
    const printing = { value: false }
    const printPageRangeText = { value: '2' }
    const sent: string[] = []
    const error = vi.fn()
    const message = '报销凭证第 2 页「附件张数」超出右边界，已停止打印'
    const check = vi.fn<() => void>().mockImplementation(() => { throw new Error(message) })
    const removeStyle = vi.fn()
    const bindings = {
      activeReportSheet, printing, printPageRangeText, isVoucherPrintSheet, normalizeSalaryPrintPaper,
      activeSheet: { get value() { return { name: activeReportSheet.value } } },
      printSettings: { value: settings() }, currentPrinterName: { value: '虚构针打' },
      availablePrintAllSheets: { value: ['五险一金', '报销凭证', '退休房补'] },
      isSalaryWebPreviewActive: { value: false }, isOrdinaryHtmlPreviewActive: { value: false },
      salaryPdfExporting: { value: false }, voucherPrintProfile: { value: { fontFamily: '' } },
      allReportPrintProfiles: { value: {} }, report: { value: {} }, resolveSalaryPrintPaths: () => ({ salaryWorkbookPath: '工资.xlsx' }),
      document: { fonts: { ready: Promise.resolve() } }, nextTick: async () => {},
      ensurePrintFontAvailable: async () => {}, refreshVoucherPrintTotalPages: async () => true,
      voucherStack: { value: {} }, printablePageCountForSheet: () => 2, assertVoucherPrintBounds: check,
      installPrintPageSelectionStyle: vi.fn(() => removeStyle), installVoucherPrintPageStyle: vi.fn(() => removeStyle),
      sendOrdinaryReportToPrinter: async (name: string) => sent.push(name),
      window: { salaryApi: {
        printCurrentView: vi.fn(async () => sent.push('报销凭证')),
        printSalaryWorkbookHtml: async () => sent.push('工资表')
      } },
      ElMessage: { error, success: vi.fn(), warning: vi.fn() }
    }
    const api = componentFunctions([
      'printCurrentReport', 'printAllReports', 'prepareVoucherPrint', 'printCurrentViewForSheet',
      'parsePrintPageSelection', 'currentPrintRequest', 'printContextKey', 'assertPrintContext'
    ], bindings)

    await api.printCurrentReport()
    expect(check).toHaveBeenCalledWith(bindings.voucherStack.value, 2, [2])
    expect(error).toHaveBeenCalledWith(message)
    expect(printing.value).toBe(false)
    activeReportSheet.value = '五险一金'
    await api.printAllReports()
    expect(check).toHaveBeenLastCalledWith(bindings.voucherStack.value, 2)
    expect(error).toHaveBeenCalledTimes(2)
    expect(sent).toEqual([])
    expect(bindings.installVoucherPrintPageStyle).not.toHaveBeenCalled()
    expect(printing.value).toBe(false)

    check.mockImplementation(() => {})
    await api.printAllReports()
    expect(error).toHaveBeenCalledTimes(2)
    expect(sent).toEqual(['工资表', '五险一金', '报销凭证', '退休房补'])
    expect(bindings.window.salaryApi.printCurrentView).toHaveBeenCalledWith({
      printerName: '虚构针打', scaleFactor: 100, pageSize: { width: 230000, height: 132000 }
    })
    expect(removeStyle).toHaveBeenCalledTimes(2)
  })

  it('临时工资重新打开预览时，设置读取期间清除旧样张并阻止发送打印或PDF', async () => {
    let releaseSettings!: (value: MonthlyPayrollPrintSettings) => void
    const apiCalls = {
      listPrinters: vi.fn(async () => []),
      getMonthlyPayrollPrintSettings: vi.fn(() => new Promise<MonthlyPayrollPrintSettings>((resolve) => { releaseSettings = resolve })),
      printTemporaryPayrollReport: vi.fn(async () => ({ cancelled: false })),
      exportTemporaryPayrollReportPdf: vi.fn(async () => ({ filePath: '/tmp/fictional.pdf' }))
    }
    const previewHtml = { value: '<html>上一次预览</html>' }
    const bindings = {
      outputEnabled: { value: true }, previewVisible: { value: false }, previewWarnings: { value: [] },
      printOptionsSequence: 0, previewSequence: 0,
      printOptionsLoading: { value: false }, previewError: { value: '' }, previewHtml, previewLoading: { value: false },
      printers: { value: [] }, printPreferences: { value: {} }, printerName: { value: '' }, outputPaper: { value: 'a4' },
      outputBusy: { value: false }, lastExportPath: { value: '' }, props: { canExport: true },
      outputRequest: () => ({ period: '2026-10', version: 2 }), refreshPreview: vi.fn(), nextTick: async () => {},
      window: { salaryApi: apiCalls }, ElMessage: { success: vi.fn(), error: vi.fn() },
      errorMessage: (error: unknown) => error instanceof Error ? error.message : String(error)
    }
    const api = componentFunctions(['openPreview', 'printReport', 'exportReport'], bindings, 'TemporaryPayrollPage.vue')
    const opening = api.openPreview()
    try {
      await api.printReport()
      await api.exportReport('pdf')
      expect(apiCalls.printTemporaryPayrollReport).not.toHaveBeenCalled()
      expect(apiCalls.exportTemporaryPayrollReportPdf).not.toHaveBeenCalled()
      expect(previewHtml.value).toBe('')
    } finally {
      releaseSettings(settings())
      await opening
    }
  })
})
