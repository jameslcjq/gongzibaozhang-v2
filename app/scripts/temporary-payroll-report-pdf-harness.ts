import { app, BrowserWindow } from 'electron'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { basename, dirname, extname, join } from 'node:path'
import { PDFDocument } from 'pdf-lib'
import type { TemporaryPayrollReportRequest } from '../src/shared/temporaryPayrollReport'
import type { SalaryPrintPaper } from '../src/shared/types'
import { temporaryPayrollOutputFixture } from '../tests/fixtures/temporaryPayrollLedgerOutput'
import {
  exportTemporaryPayrollReportPdf,
  getTemporaryPayrollReportHtml
} from '../src/main/services/temporary-payroll/temporaryPayrollOutputService'

const root = process.env.GZBZ_TEMPORARY_PAYROLL_PDF_CHECK_ROOT
assert(root, '请通过 run-temporary-payroll-report-pdf-test.mjs 运行隔离检查')
const outputRoot = join(root, '数据输出')
const tempRoot = join(root, 'temp')
for (const directory of [outputRoot, tempRoot, join(root, 'profile')]) mkdirSync(directory, { recursive: true })
app.setPath('userData', join(root, 'profile'))
app.setPath('temp', tempRoot)
app.disableHardwareAcceleration()
app.commandLine.appendSwitch('disable-background-networking')
app.on('window-all-closed', () => { /* 两次输出之间继续完成同一个隔离检查。 */ })

const ledger = temporaryPayrollOutputFixture()
ledger.importVersion = 1
ledger.rows[0].earnings.basicSalary = 1234567.89
ledger.rows[0].totals.grossPay = 1234777.89
ledger.rows[0].totals.netPay = 1234597.89
for (let index = 3; index <= 80; index += 1) {
  const row = structuredClone(ledger.rows[1])
  row.rowIndex = 100 + index
  row.name = `虚构人员${index}`
  row.idCard = `TEST-ID-${index}`
  row.bankAccount = `0000000000${String(index).padStart(6, '0')}`
  row.remark = index === 80 ? 'SALARY_LAST_ROW_80' : ''
  ledger.rows.push(row)
}
Object.assign(ledger.totals, { rowCount: 80, peopleCount: 80, grossPay: 1250577.89, netPay: 1250397.89 })

type StoredOutput = { id: number; report_json: string; outdated: number }
const storedOutputs: StoredOutput[] = []
const localPaths: string[] = []

// 构建脚本仅替换输出服务的三处边界；本文件不导入 DB 初始化或用户数据入口。
export async function pdfTestGetDatabase(): Promise<object> { return {} }
export async function pdfTestGet(_database: unknown, sql: string): Promise<StoredOutput | undefined> {
  assert.match(sql, /SELECT id,report_json,outdated FROM temporary_payroll_outputs/)
  return storedOutputs[0]
}
export async function pdfTestRun(_database: unknown, sql: string, parameters: unknown[] = []): Promise<void> {
  if (/^INSERT INTO temporary_payroll_local_files/.test(sql)) localPaths.push(String(parameters[2]))
  else assert.match(sql, /^(BEGIN IMMEDIATE|COMMIT|ROLLBACK)$/)
}
export async function pdfTestRunWithLastId(_database: unknown, sql: string, parameters: unknown[]): Promise<{ lastId: number }> {
  assert.match(sql, /^INSERT INTO temporary_payroll_outputs/)
  const id = storedOutputs.length + 1
  storedOutputs.push({ id, report_json: String(parameters[3]), outdated: Number(parameters[2]) })
  return { lastId: id }
}
export async function pdfTestGetLedger(request: { period: string; version: number }): Promise<typeof ledger> {
  assert.deepEqual(request, { period: '2026-10', version: 1 })
  return structuredClone(ledger)
}
export async function pdfTestResolvePeriod(period: string, version: number): Promise<object> {
  assert.equal(period, '2026-10')
  assert.equal(version, 1)
  return { id: 1, unitKey: 'fixture-only', importVersion: 1, isCurrent: true, status: 'draft' }
}
export function pdfTestUniqueOutputPath(fileName: string): string {
  const extension = extname(fileName)
  const stem = basename(fileName, extension)
  let filePath = join(outputRoot, fileName)
  for (let count = 1; existsSync(filePath); count += 1) filePath = join(outputRoot, `${stem}_${count}${extension}`)
  return filePath
}

async function main(): Promise<void> {
  let exitCode = 0
  try {
    await app.whenReady()
    const artifacts: Array<{ includeEmployer: boolean; htmlPath: string; pdfPath: string; pages: number; previewPdfPath?: string; paper?: SalaryPrintPaper; scalePercent?: number }> = []
    const profileCheck = process.env.GZBZ_REPORT_PDF_PROFILE_CHECK === '1'
    const cases: Array<{ includeEmployer: boolean; paper?: SalaryPrintPaper; scalePercent?: number }> = profileCheck
      ? [{ includeEmployer: false, paper: 'a4', scalePercent: 100 }, { includeEmployer: true, paper: 'a4', scalePercent: 92.5 },
          { includeEmployer: false, paper: 'small', scalePercent: 95.5 }, { includeEmployer: true, paper: 'small', scalePercent: 90.5 }]
      : [{ includeEmployer: false }, { includeEmployer: true }]
    for (const scenario of cases) {
      const { includeEmployer } = scenario
      const request: TemporaryPayrollReportRequest = { period: '2026-10', version: 1, includeEmployer,
        ...(profileCheck ? { paper: scenario.paper, layout: { scalePercent: scenario.scalePercent!,
          fontFamily: process.env.GZBZ_REPORT_PDF_FONT_FAMILY ?? '', offsetXmm: 0, offsetYmm: 0 } } : {}) }

      const preview = await getTemporaryPayrollReportHtml(request)
      assert.equal(storedOutputs.length, artifacts.length, '预览必须保持输出记录只读')
      assert.match(preview.html, /SALARY_LAST_ROW_80/)
      assert.match(preview.html, /1250397\.89/)
      assert.equal(preview.html.includes('单位承担合计'), includeEmployer)
      const label = `${includeEmployer ? 'full' : 'personal'}${scenario.paper ? `-${scenario.paper}` : ''}`
      const htmlPath = join(root!, `${label}.html`)
      writeFileSync(htmlPath, preview.html, { flag: 'wx' })
      const result = await exportTemporaryPayrollReportPdf(request)
      assert.equal(result.includeEmployer, includeEmployer)
      assert.equal(result.outputId, artifacts.length + 1)
      assert.equal(dirname(result.filePath), outputRoot)
      const document = await PDFDocument.load(readFileSync(result.filePath))
      assert(document.getPageCount() >= 5, '五份表和全月明细应完整生成')
      for (const page of document.getPages()) {
        const size = page.getSize()
        const expected = scenario.paper === 'small' ? { width: 595.28, height: 841.89 } : { width: 841.89, height: 595.28 }
        assert(Math.abs(size.width - expected.width) < 1.5 && Math.abs(size.height - expected.height) < 1.5, 'PDF 必须保留所选 A4 物理方向')
      }
      assert.equal(BrowserWindow.getAllWindows().length, 0, '输出结束必须销毁打印窗口')
      assert.deepEqual(readdirSync(tempRoot), [], '输出结束必须清理打印临时 HTML')
      let previewPdfPath: string | undefined
      if (profileCheck) {
        const count = Number(preview.html.match(/data-preview-pages="(\d+)"/)?.[1])
        assert.equal(count, document.getPageCount(), '实际分页预览与导出 PDF 页数必须相同')
        assert(preview.html.includes('print-profile-ready'), '预览须返回已分页的静态 HTML')
        assert(!preview.html.includes('<script'), '预览不需要启用脚本')
        const previewWindow = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false } })
        await previewWindow.loadFile(htmlPath)
        const previewPdf = await previewWindow.webContents.printToPDF({ printBackground: true, preferCSSPageSize: true })
        previewWindow.destroy()
        previewPdfPath = join(root!, `${label}-preview.pdf`)
        writeFileSync(previewPdfPath, previewPdf)
        const renderedPreview = await PDFDocument.load(previewPdf)
        assert.equal(renderedPreview.getPageCount(), document.getPageCount(), '已显示的预览再次输出必须保持页数')
      }
      artifacts.push({ includeEmployer, htmlPath, pdfPath: result.filePath, pages: document.getPageCount(), previewPdfPath,
        paper: scenario.paper, scalePercent: scenario.scalePercent })
    }
    assert.equal(localPaths.length, cases.length)
    for (const output of storedOutputs) {
      const snapshot = JSON.parse(output.report_json)
      assert.equal(snapshot.rows.length, 80)
      assert.equal(snapshot.totals.netPay, 1250397.89)
      assert.equal(snapshot.rows[0].employerInsurance.housing, 75)
      assert(!output.report_json.includes(root!), '可同步业务快照不能带本机路径')
    }
    const manifest = { fixtureOnly: true, period: '2026-10', version: 1, rowCount: 80,
      expectedGrossPay: 1250577.89, expectedNetPay: 1250397.89, expectedEmployerTotal: 319,
      salaryLastRowMarker: 'SALARY_LAST_ROW_80', artifacts }
    writeFileSync(join(root!, 'manifest.json'), JSON.stringify(manifest, null, 2), { flag: 'wx' })
    console.log(JSON.stringify(manifest, null, 2))
    console.log('真实 Electron PDF 检查通过：指定版本、全月 80 行、两种单位列选项、窗口与临时 HTML 清理；profile 模式还检查 A4/裁剪版和预览与输出页数一致。')
  } catch (error) {
    exitCode = 1
    console.error(error)
  } finally {
    for (const window of BrowserWindow.getAllWindows()) window.destroy()
    app.exit(exitCode)
  }
}

void main()
