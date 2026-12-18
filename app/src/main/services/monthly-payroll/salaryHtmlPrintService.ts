/**
 * 工资表 HTML 打印 / 导出 PDF / 页数统计 · 主进程服务。
 *
 * 在一个沙箱化、禁止页面脚本、隐藏的 BrowserWindow 里加载 salaryPrintHtml.ts
 * 生成的 HTML，再用 Chromium 打印或 `printToPDF`。纸张尺寸由 HTML 的 `@page`
 * 决定（`preferCSSPageSize`），**不依赖打印机驱动里预定义的自定义纸型**。
 *
 * 页数统计也走这里：报销凭证要写「附件几页」，必须跟实际打印的页数一致，
 * 所以统计与打印共用同一份 HTML 渲染——用 printToPDF 出一次再数页数，
 * 而不是另立一套估算规则。
 *
 * 个税只在渲染时按身份证号覆盖显示；回写工作簿仍由 monthlyPayrollTax.ts 负责。
 */

import { app, BrowserWindow } from 'electron'
import { existsSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { PDFDocument } from 'pdf-lib'
import {
  buildSalaryPrintHtml,
  SalaryPrintSheetNotFoundError,
  salaryPaperMicrons,
  SALARY_WORKBOOK_SHEET_CANDIDATES,
  type SalaryExtraSheet,
  type SalaryPrintPaper
} from './salaryPrintHtml'
import { parseSalaryWorkbook, parseTaxWorkbook } from './monthlyPayrollParsers'
import { buildWorkbookTaxByIdCardMap } from './monthlyPayrollTax'
import { getUniqueDataOutputPath } from '../../config/paths'
import type { MonthlyPayrollSalaryPrintPageSummary } from '../../../shared/types'
import { resolveExistingSalaryPrintSourcePath } from './salaryPrintSourcePaths'
import { loadIntegratedSalaryPrintSheets } from './integratedSalaryPrint'
import type { SalaryPeriod } from '../../../shared/salaryPeriod'
import type { ReportPrintKind, ReportPrintProfile } from '../../../shared/reportPrintSettings'
import { executeReportPrintPagination } from '../../../shared/reportPrintPagination'
import { assertSystemPrintFontAvailable } from '../systemPrintFonts'

export type SalaryHtmlRequest = {
  integratedPeriod?: SalaryPeriod
  salaryWorkbookPath: string
  salaryWorkbookFallbackPaths?: string[]
  taxWorkbookPath?: string
  taxWorkbookFallbackPaths?: string[]
  paper: SalaryPrintPaper
  printProfiles?: Partial<Record<ReportPrintKind, ReportPrintProfile>>
  /** 明确只输出附加报表；仅此模式允许没有工资源。 */
  extraSheetsOnly?: boolean
  /** 跟在工资表之后一并输出的报表页（退休房补）。 */
  extraSheets?: SalaryExtraSheet[]
  /** 网页页签只显示其中一张；按顺序选择第一张实际存在的工作表。 */
  onlySheetCandidates?: string[]
  /** 导出整套 PDF 时先放四张报表，再放两张工资工作表。 */
  extraSheetsBeforeWorkbook?: boolean
  /** 网页预览专用：按实际可打印高度拆成一张张屏幕页面。 */
  screenPagination?: boolean
  printerName?: string
  /** Electron 打印页码范围，0 起始、含首尾。 */
  pageRanges?: Array<{ from: number; to: number }>
}

export type SalaryPdfExportResult = { pdfPath: string }

const MAX_HTML_BYTES = 20 * 1024 * 1024

export async function printSalaryWorkbookHtml(request: SalaryHtmlRequest): Promise<void> {
  const html = await buildHtml(request)
  // 当前视图按首张实际报表方向初始化打印对话框；组合输出由命名 @page 保留各页方向。
  const firstLayout = html.match(/data-print-layout="([^"]+)"/)
  const layout = firstLayout ? JSON.parse(decodeURIComponent(firstLayout[1])) : undefined
  const deviceName = request.printerName?.trim()
  await withPrintWindow(html, 'salary-print', async (win) => {
    if (!deviceName) win.showInactive()
    await new Promise<void>((resolve, reject) => {
      win.webContents.print(
        {
          silent: Boolean(deviceName),
          deviceName,
          printBackground: true,
          scaleFactor: 100,
          margins: { marginType: 'none' },
          pageSize: salaryPaperMicrons(request.paper),
          landscape: layout ? layout.pageWidthMm > layout.pageHeightMm : false,
          pageRanges: request.pageRanges
        },
        (success, failureReason) => {
          if (success || failureReason === 'Print job canceled') resolve()
          else reject(new Error(failureReason || '打印失败'))
        }
      )
    })
  })
}

/** 返回与打印、PDF 完全同源的网页版工资表，供报表页签内嵌显示。 */
export async function getSalaryWorkbookHtml(request: SalaryHtmlRequest): Promise<string> {
  const html = await buildHtml({ ...request, screenPagination: true })
  if (!hasMeasuredLayout(html)) return html
  return withPrintWindow(html, 'salary-preview', async (_win, measured) => measured!.html)
}

export async function exportSalaryWorkbookPdf(request: SalaryHtmlRequest): Promise<SalaryPdfExportResult> {
  const html = await buildHtml(request)
  const pdfPath = getUniqueDataOutputPath(buildPdfFileName(request))
  await withPrintWindow(html, 'salary-pdf', async (win) => {
    writeFileSync(pdfPath, await renderPdf(win))
  })
  return { pdfPath }
}

/**
 * 逐表统计打印页数（工资表 / 遗补 / 退休房补），供报销凭证写「附件页数」。
 * 与打印同源：同一份 HTML、同一种纸张，出 PDF 后数页数。
 */
export async function getSalaryHtmlPrintPageSummary(
  request: SalaryHtmlRequest
): Promise<MonthlyPayrollSalaryPrintPageSummary> {
  const prepared: Array<{ label: string; sheetName: string; html: string }> = []
  const printProfiles = request.extraSheetsOnly ? request.printProfiles ?? {} : request.printProfiles
  if (request.extraSheetsOnly) {
    if (!request.extraSheets?.length) throw new Error('没有可打印的报表内容')
  } else if (request.integratedPeriod) {
    const sheets = await loadIntegratedSalaryPrintSheets(request.integratedPeriod)
    for (const sheet of sheets) {
      if (request.onlySheetCandidates && !request.onlySheetCandidates.includes(sheet.name)) continue
      const html = await buildSalaryPrintHtml('', { paper: request.paper, printProfiles, salarySheets: [sheet] })
      prepared.push({ label: sheet.name, sheetName: sheet.name, html })
    }
  } else {
    const workbookPath = resolveSalaryWorkbookPath(request)
    if (!workbookPath || !existsSync(workbookPath)) {
      // 旧业务读取历史附件数允许主文件缺失；正式排版请求必须明确报告缺源。
      if (printProfiles === undefined) return { items: [], totalPages: 0 }
      throw new Error(`工资表文件不存在，无法统计打印页数：${workbookPath || '未提供路径'}`)
    }
    const taxWorkbookPath = resolveTaxWorkbookPath(request)
    const taxByIdCard = taxWorkbookPath
      ? await buildTaxByIdCardMap(workbookPath, taxWorkbookPath)
      : undefined
    const workbookSheetCandidates = request.onlySheetCandidates
      ? [request.onlySheetCandidates]
      : SALARY_WORKBOOK_SHEET_CANDIDATES
    for (const sheetCandidates of workbookSheetCandidates) {
      const canonicalSheetName = sheetCandidates[0]
      let html: string
      try {
        html = await buildSalaryPrintHtml(workbookPath, {
          paper: request.paper, printProfiles, taxByIdCard, onlySheetCandidates: [...sheetCandidates]
        })
      } catch (error) {
        // 只有明确缺表才能跳过；解析、字体和排版错误不能伪装成零页。
        if (error instanceof SalaryPrintSheetNotFoundError) continue
        throw error
      }
      const label = canonicalSheetName === '公办在职' ? '工资表' : '遗补'
      prepared.push({ label, sheetName: canonicalSheetName, html })
    }
  }
  const extras: typeof prepared = []
  for (const extra of request.extraSheets ?? []) {
    const html = await buildSalaryPrintHtml('', { paper: request.paper, printProfiles, extraSheets: [extra] })
    extras.push({ label: extra.name, sheetName: extra.name, html })
  }
  const outputs = request.extraSheetsBeforeWorkbook ? [...extras, ...prepared] : [...prepared, ...extras]
  await assertHtmlFontsAvailable(outputs.map((output) => output.html))
  const items: MonthlyPayrollSalaryPrintPageSummary['items'] = []
  for (const { html, ...item } of outputs) items.push({ ...item, pages: await countPages(html, 'salary-pages', true) })
  return { items, totalPages: items.reduce((sum, item) => sum + item.pages, 0) }
}

/**
 * 单张报表页（退休房补）按当前纸张实际会打几页。
 * 报销凭证的「附件页数」要跟实际打印页数一致，纸张一换页数就变，不能再按固定行数估算。
 */
export async function countReportSheetPrintPages(
  sheet: SalaryExtraSheet,
  paper: SalaryPrintPaper,
  printProfiles?: SalaryHtmlRequest['printProfiles']
): Promise<number> {
  const html = await buildSalaryPrintHtml('', { paper, printProfiles, extraSheets: [sheet] })
  return countPages(html, 'salary-pages')
}

async function countPages(html: string, prefix: string, fontsValidated = false): Promise<number> {
  return withPrintWindow(html, prefix, async (win) => {
    const pdf = await renderPdf(win)
    const document = await PDFDocument.load(pdf)
    return document.getPageCount()
  }, fontsValidated)
}

async function renderPdf(win: BrowserWindow): Promise<Buffer> {
  return win.webContents.printToPDF({ printBackground: true, preferCSSPageSize: true })
}

async function buildHtml(request: SalaryHtmlRequest): Promise<string> {
  if (request.extraSheetsOnly) {
    if (!request.extraSheets?.length) throw new Error('没有可打印的报表内容')
    const html = await buildSalaryPrintHtml('', {
      paper: request.paper, printProfiles: request.printProfiles ?? {}, extraSheets: request.extraSheets
    })
    assertHtmlSize(html)
    return html
  }
  if (request.integratedPeriod) {
    const salarySheets = await loadIntegratedSalaryPrintSheets(request.integratedPeriod)
    if (request.onlySheetCandidates && !salarySheets.some((sheet) => request.onlySheetCandidates!.includes(sheet.name))) {
      throw new Error('所选月份的这张工资表为空，无需打印')
    }
    const html = (await buildSalaryPrintHtml('', { ...request, salarySheets,
      title: `${request.integratedPeriod.year}年${request.integratedPeriod.month}月工资表` }))
    assertHtmlSize(html)
    return html
  }
  const workbookPath = resolveSalaryWorkbookPath(request)
  if (!workbookPath || !existsSync(workbookPath)) {
    throw new Error(`工资表文件不存在，无法打印工资表：${workbookPath || '未提供路径'}`)
  }
  const taxWorkbookPath = resolveTaxWorkbookPath(request)
  const taxByIdCard = taxWorkbookPath
    ? await buildTaxByIdCardMap(workbookPath, taxWorkbookPath)
    : undefined
  const html = (await buildSalaryPrintHtml(workbookPath, {
    paper: request.paper,
    printProfiles: request.printProfiles,
    taxByIdCard,
    extraSheets: request.extraSheets,
    onlySheetCandidates: request.onlySheetCandidates,
    extraSheetsBeforeWorkbook: request.extraSheetsBeforeWorkbook,
    screenPagination: request.screenPagination,
    title: `工资表 ${basename(workbookPath)}`
  }))
  assertHtmlSize(html)
  return html
}

function resolveSalaryWorkbookPath(request: {
  salaryWorkbookPath: string
  salaryWorkbookFallbackPaths?: string[]
}): string {
  return resolveExistingSalaryPrintSourcePath(
    request.salaryWorkbookPath,
    request.salaryWorkbookFallbackPaths
  ) ?? request.salaryWorkbookPath
}

function resolveTaxWorkbookPath(request: {
  taxWorkbookPath?: string
  taxWorkbookFallbackPaths?: string[]
}): string | undefined {
  return resolveExistingSalaryPrintSourcePath(
    request.taxWorkbookPath,
    request.taxWorkbookFallbackPaths
  )
}

async function buildTaxByIdCardMap(
  salaryWorkbookPath: string,
  taxWorkbookPath: string
): Promise<Record<string, number>> {
  const [salary, tax] = await Promise.all([
    parseSalaryWorkbook(salaryWorkbookPath),
    parseTaxWorkbook(taxWorkbookPath)
  ])
  return buildWorkbookTaxByIdCardMap(salary, tax)
}

function buildPdfFileName(request: SalaryHtmlRequest): string {
  const stem = request.integratedPeriod
    ? `本地一体化_${request.integratedPeriod.year}-${String(request.integratedPeriod.month).padStart(2, '0')}`
    : sanitizeFileName(basename(request.salaryWorkbookPath).replace(/\.[^.]+$/, ''))
  const paperLabel = request.paper === 'a4' ? 'A4' : '210x130'
  return `工资表_${stem}_${paperLabel}_${timestamp()}.pdf`
}

function sanitizeFileName(name: string): string {
  const safe = String(name || '').trim().replace(/[<>:"/\\|?* -]/g, '_')
  return safe || '工资表'
}

function timestamp(): string {
  const now = new Date()
  const pad = (value: number): string => String(value).padStart(2, '0')
  return (
    `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}` +
    `-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
  )
}

async function withPrintWindow<T>(
  html: string,
  prefix: string,
  work: (win: BrowserWindow, measured?: { html: string; pageCount: number }) => Promise<T>,
  fontsValidated = false
): Promise<T> {
  assertHtmlSize(html)
  const measuredLayout = hasMeasuredLayout(html)
  if (!fontsValidated) await assertHtmlFontsAvailable([html])
  const win = createSalaryWindow(measuredLayout)
  const tempFilePath = createTempHtmlPath(prefix)
  try {
    writeFileSync(tempFilePath, html, 'utf8')
    await win.loadFile(tempFilePath)
    if (measuredLayout) {
      const measured = await executeReportPrintPagination((script) => win.webContents.executeJavaScript(script))
      assertHtmlSize(measured.html)
      return await work(win, measured)
    }
    await new Promise((resolve) => setTimeout(resolve, 150))
    return await work(win)
  } finally {
    if (existsSync(tempFilePath)) rmSync(tempFilePath, { force: true })
    if (!win.isDestroyed()) win.close()
  }
}

function createSalaryWindow(measuredLayout: boolean): BrowserWindow {
  const win = new BrowserWindow({
    show: false,
    width: 1200,
    height: 800,
    backgroundColor: '#ffffff',
    paintWhenInitiallyHidden: true,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      // executeJavaScript 在 javascript:false 下也被 Chromium 禁止。
      // 新排版仅启用受控主进程测量；文档 CSP script-src 'none' 禁止所有页面脚本。
      javascript: measuredLayout
    }
  })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (event) => event.preventDefault())
  return win
}

function hasMeasuredLayout(html: string): boolean {
  return html.includes('data-print-layout="')
}

function assertHtmlSize(html: string): void {
  if (Buffer.byteLength(html, 'utf8') > MAX_HTML_BYTES) throw new Error('工资表打印内容过大')
}

async function assertHtmlFontsAvailable(htmls: string[]): Promise<void> {
  const fonts = new Set<string>()
  for (const html of htmls) for (const match of html.matchAll(/data-print-font="([^"]*)"/g)) {
    const font = decodeURIComponent(match[1]).trim()
    if (font) fonts.add(font)
  }
  await Promise.all([...fonts].map((font) => assertSystemPrintFontAvailable(font)))
}

function createTempHtmlPath(prefix: string): string {
  return join(
    app.getPath('temp'),
    `gzbz-${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}.html`
  )
}
