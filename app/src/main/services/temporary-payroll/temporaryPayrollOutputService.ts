import { createHash, randomUUID } from 'node:crypto'
import { buildSchoolHireAccountingVoucher } from './temporaryPayrollAccounting'
import { composePayrollReportSheets, type SchoolHireReportBundle } from '../../../shared/payrollReportComposition'
import type { TemporaryPayrollOutputDeleteRequest, PayrollCombinedExportRequest } from '../../../shared/temporaryPayrollReport'
import { createOperationBatch, logRecordSnapshots } from '../operationLog'
import { readExternalWorkbook } from '../readExternalWorkbook'
import type { TemporaryPayrollAccountingResult, TemporaryPayrollVoucherPushAttempt, TemporaryPayrollVoucherPushInput, TemporaryPayrollVoucherPushResult, TemporaryPayrollVoucherPushStatus } from '../../../shared/temporaryPayrollReport'
import type { TemporaryPayrollOutputHistory } from '../../../shared/temporaryPayrollReport'
import { readTemporaryPayrollUnitContext } from './temporaryPayrollLedgerService'
import { ensureTemporaryPayrollSchema } from '../../db/temporaryPayrollSchema'
import { readUnitSettings } from '../unitSettings'
import { app, BrowserWindow } from 'electron'
import { existsSync, readFileSync, unlinkSync, closeSync, mkdtempSync, openSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import * as XLSX from 'xlsx'
import { all, get, getDatabase, run, runWithLastId, type DatabaseConnection } from '../../db/connection'
import { getUniqueDataOutputPath } from '../../config/paths'
import { withBusinessOperation, withExclusiveBusinessOperation } from '../businessOperationGate'
import { safeExcelSheetName } from '../excelIo'
import { getTemporaryPayrollLedger, resolveTemporaryPayrollLedgerPeriod } from './temporaryPayrollLedgerService'
import {
  schoolHireSalaryFigures,
  schoolHireReimbursementSheet,
  buildTemporaryPayrollReport,
  captureTemporaryPayrollReportSnapshot,
  parseTemporaryPayrollReportSnapshot,
  TEMPORARY_PAYROLL_PRINT_MARGIN_MM,
  type TemporaryPayrollRenderedReport
} from './temporaryPayrollReport'
import { normalizeReportPrintProfile } from '../../../shared/reportPrintSettings'
import { executeReportPrintPagination } from '../../../shared/reportPrintPagination'
import { assertSystemPrintFontAvailable } from '../systemPrintFonts'
import type {
  TemporaryPayrollFileResult,
  TemporaryPayrollHtmlResult,
  TemporaryPayrollPrintResult,
  TemporaryPayrollReportRequest,
  TemporaryPayrollReportResult,
  TemporaryPayrollReportSnapshot
} from '../../../shared/temporaryPayrollReport'

type Format = 'excel' | 'pdf' | 'print'
type Request = Required<Omit<TemporaryPayrollReportRequest, 'printerName' | 'layout' | 'reportPeriod'>> & Pick<TemporaryPayrollReportRequest, 'printerName' | 'layout' | 'reportPeriod'>
type Context = {
  request: Request
  periodId: number
  historical: boolean
  existingOutputId: number
  snapshot: TemporaryPayrollReportSnapshot
  report: TemporaryPayrollRenderedReport
}
const MAX_HTML_BYTES = 20 * 1024 * 1024
const RESTART_RECOVERY_ERROR = '上次推送未完成或程序重启，请先核对门户凭证列表'

type AccountingHashes = { voucherFileHash: string; salaryFileHash: string }

function sha256Buffer(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex')
}

function sha256File(filePath: string): string {
  return sha256Buffer(readFileSync(filePath))
}

function sanitizePushError(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed ? trimmed.slice(0, 500) : undefined
}

function normalizePushStatus(value: unknown): TemporaryPayrollVoucherPushStatus {
  if (value === 'queued' || value === 'success' || value === 'failed' || value === 'unknown') return value
  return 'pending'
}

function normalizePushAttempts(value: unknown): TemporaryPayrollVoucherPushAttempt[] {
  if (!Array.isArray(value)) return []
  const result: TemporaryPayrollVoucherPushAttempt[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object') continue
    const record = item as Record<string, unknown>
    const status = record.status
    if (status !== 'queued' && status !== 'success' && status !== 'failed' && status !== 'unknown') continue
    const attemptId = typeof record.attemptId === 'string' && record.attemptId.trim() ? record.attemptId.trim() : ''
    const startedAt = typeof record.startedAt === 'string' && record.startedAt.trim() ? record.startedAt.trim() : ''
    const outputId = Number(record.outputId)
    if (!attemptId || !startedAt || !Number.isSafeInteger(outputId) || outputId < 1) continue
    const normalized: TemporaryPayrollVoucherPushAttempt = { attemptId, outputId, status, startedAt }
    if (typeof record.finishedAt === 'string' && record.finishedAt.trim()) normalized.finishedAt = record.finishedAt.trim()
    const error = sanitizePushError(record.error)
    if (error) normalized.error = error
    if (record.confirmedManual === true) normalized.confirmedManual = true
    if (record.recoveredFromRestart === true) normalized.recoveredFromRestart = true
    result.push(normalized)
  }
  return result
}

function parseJsonObject(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {}
  } catch {
    return {}
  }
}

function expectedVoucherHash(meta: Record<string, unknown>): string {
  if (typeof meta.voucherFileHash === 'string' && meta.voucherFileHash.trim()) return meta.voucherFileHash.trim()
  if (typeof meta.fileHash === 'string' && meta.fileHash.trim()) return meta.fileHash.trim()
  return ''
}

function expectedSalaryHash(meta: Record<string, unknown>): string {
  if (typeof meta.salaryFileHash === 'string' && meta.salaryFileHash.trim()) return meta.salaryFileHash.trim()
  return ''
}

function inheritAccountingPushState(
  existingRows: Array<{ id: number; report_json: string; voucher_json: string }>,
  reportPeriod: string
): {
  pushStatus: TemporaryPayrollVoucherPushStatus
  attemptId?: string
  updatedAt?: string
  lastError?: string
  pushAttempts: TemporaryPayrollVoucherPushAttempt[]
} {
  const matching = existingRows
    .map((row) => ({
      id: row.id,
      report: parseJsonObject(row.report_json),
      meta: parseJsonObject(row.voucher_json)
    }))
    .filter(({ report, meta }) => {
      if (meta.accounting !== true) return false
      const options = report.outputOptions && typeof report.outputOptions === 'object' ? report.outputOptions as Record<string, unknown> : {}
      return options.reportPeriod === reportPeriod
    })

  if (matching.some(({ meta }) => normalizePushStatus(meta.pushStatus) === 'queued')) {
    throw new Error('已有校聘凭证正在推送，请先核实结果')
  }

  const latest = matching[0]
  if (!latest) return { pushStatus: 'pending', pushAttempts: [] }

  const latestStatus = normalizePushStatus(latest.meta.pushStatus)
  if (latestStatus === 'success' && latest.meta.numberingVersion !== 2) {
    throw new Error('该版本旧校聘凭证已经推送，不能自动更换编号；请先核实外部凭证')
  }

  const attemptId = typeof latest.meta.attemptId === 'string' && latest.meta.attemptId.trim() ? latest.meta.attemptId.trim() : undefined
  const updatedAt = typeof latest.meta.updatedAt === 'string' && latest.meta.updatedAt.trim() ? latest.meta.updatedAt.trim() : undefined
  const lastError = sanitizePushError(latest.meta.lastError)
  let pushAttempts = normalizePushAttempts(latest.meta.pushAttempts)
  if (!pushAttempts.length && latestStatus !== 'pending') {
    const fallbackAt = updatedAt ?? new Date().toISOString()
    pushAttempts = [{
      attemptId: attemptId ?? `legacy-${latest.id}`,
      outputId: latest.id,
      status: latestStatus,
      startedAt: fallbackAt,
      finishedAt: fallbackAt,
      ...(lastError ? { error: lastError } : {})
    }]
  }

  return {
    pushStatus: latestStatus,
    attemptId,
    updatedAt,
    lastError: latestStatus === 'failed' || latestStatus === 'unknown' ? lastError : undefined,
    pushAttempts
  }
}

function normalizeRequest(input: TemporaryPayrollReportRequest, excel = false): Request {
  if (!input || typeof input !== 'object' || typeof input.period !== 'string' ||
    !/^\d{4}-(0[1-9]|1[0-2])$/.test(input.period) || Number(input.period.slice(0, 4)) < 1 ||
    !Number.isSafeInteger(input.version) || input.version < 1) throw new Error('请选择已保存的临时工资月份和版本')
  if ((input.includeEmployer !== undefined && typeof input.includeEmployer !== 'boolean') ||
    (input.requireCurrent !== undefined && typeof input.requireCurrent !== 'boolean') ||
    (input.printerName !== undefined && typeof input.printerName !== 'string')) throw new Error('临时工资输出选项无效')
  if (input.paper !== undefined && input.paper !== 'small' && input.paper !== 'a4') throw new Error('临时工资打印纸张无效')
  if (input.document !== undefined && !['ledger', 'salary-package', 'salary-sheet', 'salary-voucher'].includes(input.document)) throw new Error('校聘工资输出内容无效')
  if (input.reportPeriod !== undefined && (typeof input.reportPeriod !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(input.reportPeriod))) throw new Error('报账月份无效')
  return {
    reportPeriod: input.reportPeriod,
    document: input.document ?? 'ledger',
    period: input.period, version: input.version,
    includeEmployer: input.includeEmployer ?? excel,
    requireCurrent: input.requireCurrent ?? true,
    printerName: input.printerName?.trim() || undefined,
    paper: input.paper ?? 'a4',
    layout: input.layout === undefined && input.paper === undefined ? undefined : normalizeReportPrintProfile(input.layout)
  }
}

function assertCurrent(request: Request, isCurrent: boolean): void {
  if (request.requireCurrent && !isCurrent) throw new Error('临时工资已产生新版本，请刷新后再输出；重出历史请明确选择历史版本')
}

async function loadReport(request: Request): Promise<Context> {
  const unitSettings = await readUnitSettings()
  if (unitSettings.hasTemporaryStaff !== true) throw new Error('本单位未启用临时人员，不能生成、导出或打印临时工资。')
  if (!request.reportPeriod && request.document !== 'ledger') {
    request.reportPeriod = unitSettings.schoolHireSalaryPeriodMode === 'current-month'
      ? request.period
      : new Date(Date.UTC(Number(request.period.slice(0, 4)), Number(request.period.slice(5)), 1)).toISOString().slice(0, 7)
  }
  const ledger = await getTemporaryPayrollLedger({ period: request.period, version: request.version })
  if (ledger.period !== request.period || ledger.importVersion !== request.version) throw new Error('临时工资月份或版本发生变化，请刷新')
  assertCurrent(request, ledger.isCurrent)
  if (!ledger.rows.length) throw new Error('本版本没有临时人员明细，无法输出')
  const period = await resolveTemporaryPayrollLedgerPeriod(request.period, request.version)
  assertCurrent(request, period.isCurrent)
  const saved = await get<{ id: number; report_json: string; outdated: number }>(await getDatabase(),
    `SELECT id,report_json,outdated FROM temporary_payroll_outputs
     WHERE period_id=? AND kind IN ('ledger-excel','ledger-pdf','ledger-print') ORDER BY outdated ASC,generated_at DESC,id DESC LIMIT 1`, [period.id])
  if (request.requireCurrent && saved?.outdated) throw new Error('本版本的临时工资输出已过期，请刷新并核实当前版本')
  const snapshot = saved
    ? parseTemporaryPayrollReportSnapshot(saved.report_json, request.period, request.version)
    : parseTemporaryPayrollReportSnapshot(JSON.stringify(captureTemporaryPayrollReportSnapshot(ledger, new Date().toISOString())), request.period, request.version)
  const historical = !period.isCurrent || period.status === 'archived'
  const report = buildTemporaryPayrollReport(snapshot, { includeEmployer: request.includeEmployer, historical, paper: request.paper, layout: request.layout, document: request.document, reportPeriod: request.reportPeriod })
  if (Buffer.byteLength(report.html, 'utf8') > MAX_HTML_BYTES) throw new Error('临时工资打印内容超过 20MB，无法输出')
  return { request, periodId: period.id, historical, existingOutputId: saved?.id ?? 0, snapshot, report }
}

function resultOf(context: Context, outputId: number): TemporaryPayrollReportResult {
  return {
    period: context.request.period, version: context.request.version,
    includeEmployer: context.request.includeEmployer, outputId, historical: context.historical,
    warnings: [...context.report.warnings]
  }
}

/** 只读预览：不创建输出记录、不写本机文件表、不改变期间或付款状态。 */
export async function getTemporaryPayrollReportHtml(input: TemporaryPayrollReportRequest): Promise<TemporaryPayrollHtmlResult> {
  return withExclusiveBusinessOperation('预览临时工资', async () => {
    const context = await loadReport(normalizeRequest(input))
    if (context.request.layout) await assertSystemPrintFontAvailable(context.request.layout.fontFamily)
    const html = context.request.layout
      ? await withTemporaryPayrollPrintWindow(context.report.html, async (_win, rendered) => {
          if (!rendered) throw new Error('临时工资分页结果缺失')
          return rendered.html
        }, true)
      : context.report.html
    const salary = context.request.document === 'salary-sheet' ? context.report.sheets[0] : undefined
    const printSheet = salary ? {
      name: salary.name,
      rows: [...salary.rows.map(row => row.map((cell, column) => typeof cell === 'number' && salary.moneyColumns.includes(column) ? cell.toFixed(2) : cell)), ...salary.notes.map(note => [note])],
      merges: [0, ...salary.notes.map((_, index) => salary.rows.length + index)].map(row => XLSX.utils.encode_range({ s: { r: row, c: 0 }, e: { r: row, c: salary.rows[1].length - 1 } })),
      columnWidths: salary.rows[1].map((_, column) => column === 4 ? 142 : column === 1 ? 54 : column === 0 ? 32 : 60)
    } : undefined
    return { ...resultOf(context, context.existingOutputId), html, printSheet }
  })
}

export async function exportTemporaryPayrollReportExcel(input: TemporaryPayrollReportRequest): Promise<TemporaryPayrollFileResult> {
  return withExclusiveBusinessOperation('导出临时工资 Excel', async () => {
    const context = await loadReport(normalizeRequest(input, true))
    const workbook = XLSX.utils.book_new()
    for (const sheet of context.report.sheets) {
      const rows = sheet.rows.map((row) => [...row])
      rows[0][0] = `${rows[0][0]} · ${context.historical ? '历史版本' : '当前版本'} · 全月 ${context.snapshot.rows.length} 行`
      const noteStart = rows.length
      rows.push(...sheet.notes.map((note) => [note]))
      const worksheet = XLSX.utils.aoa_to_sheet(rows)
      for (const [address, cell] of Object.entries(worksheet)) {
        if (address.startsWith('!') || !cell || typeof cell !== 'object') continue
        const value = cell as XLSX.CellObject
        // XLSX 明确的文本类型不会把 =/+/-/@ 开头的姓名、备注或配置解释为公式。
        if (typeof value.v === 'string') { value.t = 's'; value.z = '@'; delete value.f }
        else if (typeof value.v === 'number' && sheet.moneyColumns.includes(XLSX.utils.decode_cell(address).c)) value.z = '0.00'
      }
      const lastColumn = sheet.rows[1].length - 1
      worksheet['!merges'] = [0, ...sheet.notes.map((_, index) => noteStart + index)].map((row) => ({
        s: { r: row, c: 0 }, e: { r: row, c: lastColumn }
      }))
      worksheet['!cols'] = sheet.rows[1].map((label) => ({ wch: Math.max(9, Math.min(22, String(label).length * 2 + 2)) }))
      XLSX.utils.book_append_sheet(workbook, worksheet, safeExcelSheetName(sheet.name))
    }
    const data = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }) as Buffer
    return saveFileOutput(context, 'excel', data, 'xlsx')
  })
}

export async function exportTemporaryPayrollReportPdf(input: TemporaryPayrollReportRequest): Promise<TemporaryPayrollFileResult> {
  return withExclusiveBusinessOperation('导出临时工资 PDF', async () => {
    const context = await loadReport(normalizeRequest(input))
    if (context.request.layout) await assertSystemPrintFontAvailable(context.request.layout.fontFamily)
    const data = await withTemporaryPayrollPrintWindow(context.report.html, (win) =>
      win.webContents.printToPDF({ printBackground: true, preferCSSPageSize: true }), Boolean(context.request.layout))
    return saveFileOutput(context, 'pdf', data, 'pdf')
  })
}

export async function printTemporaryPayrollReport(input: TemporaryPayrollReportRequest): Promise<TemporaryPayrollPrintResult> {
  return withExclusiveBusinessOperation('打印临时工资', async () => {
    const context = await loadReport(normalizeRequest(input))
    if (context.request.layout) await assertSystemPrintFontAvailable(context.request.layout.fontFamily)
    const cancelled = await withTemporaryPayrollPrintWindow(context.report.html, async (win) => {
      if (!context.request.printerName) win.showInactive()
      return new Promise<boolean>((resolve, reject) => {
        const margin = TEMPORARY_PAYROLL_PRINT_MARGIN_MM * 96 / 25.4
        win.webContents.print({
          silent: Boolean(context.request.printerName), deviceName: context.request.printerName,
          printBackground: true, landscape: context.request.paper !== 'small', pageSize: 'A4', scaleFactor: 100,
          margins: context.request.layout ? { marginType: 'none' } : { marginType: 'custom', top: margin, bottom: margin, left: margin, right: margin }
        }, (success, reason) => {
          if (success) resolve(false)
          else if (reason === 'Print job canceled') resolve(true)
          else reject(new Error(reason || '临时工资打印失败'))
        })
      })
    }, Boolean(context.request.layout))
    if (cancelled) return { ...resultOf(context, 0), cancelled: true }
    try {
      return { ...resultOf(context, await recordOutput(context, 'print')), cancelled: false }
    } catch (error) {
      throw new Error('打印任务已提交，但输出记录保存失败；请先核实打印结果，避免重复打印', { cause: error })
    }
  })
}

async function recordOutput(
  context: Context,
  format: Format,
  filePath?: string,
  salaryFilePath?: string,
  accountingHashes?: AccountingHashes
): Promise<number> {
  const database = await getDatabase()
  await run(database, 'BEGIN IMMEDIATE')
  try {
    const period = await resolveTemporaryPayrollLedgerPeriod(context.request.period, context.request.version)
    if (period.id !== context.periodId) throw new Error('临时工资所属版本发生变化，输出未保存')
    assertCurrent(context.request, period.isCurrent)
    let voucherJson = '{}'
    let supersededOutputIds: number[] = []
    if (salaryFilePath && filePath && accountingHashes) {
      const existingRows = await all<{ id: number; report_json: string; voucher_json: string }>(
        database,
        'SELECT id,report_json,voucher_json FROM temporary_payroll_outputs WHERE period_id=? ORDER BY generated_at DESC,id DESC',
        [period.id]
      )
      supersededOutputIds = existingRows
        .filter((row) => {
          const meta = parseJsonObject(row.voucher_json)
          if (meta.accounting !== true) return false
          const report = parseJsonObject(row.report_json)
          const options = report.outputOptions && typeof report.outputOptions === 'object'
            ? report.outputOptions as Record<string, unknown>
            : {}
          return options.reportPeriod === context.request.reportPeriod
        })
        .map((row) => row.id)
      const inherited = inheritAccountingPushState(existingRows, context.request.reportPeriod!)
      voucherJson = JSON.stringify({
        accounting: true,
        numberingVersion: 2,
        pushStatus: inherited.pushStatus,
        ...(inherited.attemptId ? { attemptId: inherited.attemptId } : {}),
        ...(inherited.updatedAt ? { updatedAt: inherited.updatedAt } : {}),
        ...(inherited.lastError ? { lastError: inherited.lastError } : {}),
        ...(inherited.pushAttempts.length ? { pushAttempts: inherited.pushAttempts } : {}),
        fileHash: accountingHashes.voucherFileHash,
        voucherFileHash: accountingHashes.voucherFileHash,
        salaryFileHash: accountingHashes.salaryFileHash
      })
    }
    const inserted = await runWithLastId(database,
      `INSERT INTO temporary_payroll_outputs (period_id,kind,outdated,report_json,voucher_json,output_file_name)
       VALUES (?,?,?,?,?,?)`,
      [period.id, `ledger-${format}`, period.isCurrent ? 0 : 1,
        JSON.stringify({ ...context.snapshot, outputOptions: { format, ...(context.request.reportPeriod ? { reportPeriod: context.request.reportPeriod } : {}), ...(context.request.document === 'ledger' ? {} : { document: context.request.document }), includeEmployer: context.request.includeEmployer } }),
        voucherJson, filePath ? basename(filePath) : ''])
    // 重建生成新输出后，同业务组旧输出保留记录、文件与尝试历史，但标记为已替代（outdated=1）以剥夺旧ID推送资格。
    if (supersededOutputIds.length > 0) {
      await run(
        database,
        `UPDATE temporary_payroll_outputs SET outdated=1 WHERE id IN (${supersededOutputIds.map(() => '?').join(',')})`,
        supersededOutputIds
      )
    }
    if (filePath) await run(database,
      'INSERT INTO temporary_payroll_local_files (period_id,role,absolute_path) VALUES (?,?,?)',
      [period.id, `output:${inserted.lastId}`, filePath])
    if (salaryFilePath) await run(database, 'INSERT INTO temporary_payroll_local_files (period_id,role,absolute_path) VALUES (?,?,?)', [period.id, `salary-output:${inserted.lastId}`, salaryFilePath])
    await run(database, 'COMMIT')
    return inserted.lastId
  } catch (error) {
    try { await run(database, 'ROLLBACK') } catch (rollbackError) {
      throw new AggregateError([error, rollbackError], '临时工资输出记录保存及回滚失败')
    }
    throw error
  }
}

async function saveFileOutput(context: Context, format: Format, data: Buffer, extension: string): Promise<TemporaryPayrollFileResult> {
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15)
  const periodLabel = context.request.reportPeriod ? `报账${context.request.reportPeriod.replace('-', '')}_工资${context.request.period.replace('-', '')}` : context.request.period.replace('-', '')
  const filePath = getUniqueDataOutputPath(`${context.request.document === 'ledger' ? '校聘工资台账' : context.request.document === 'salary-sheet' ? '校聘工资表' : context.request.document === 'salary-voucher' ? '校聘工资报销凭证' : '校聘工资报账'}_${periodLabel}_v${context.request.version}_${stamp}.${extension}`)
  let created = false
  try {
    // 独占创建防止命名后到写入前的文件竞争覆盖；失败仅清理由本次创建的文件。
    const fd = openSync(filePath, 'wx')
    created = true
    try { writeFileSync(fd, data) } finally { closeSync(fd) }
    const outputId = await recordOutput(context, format, filePath)
    return { ...resultOf(context, outputId), filePath }
  } catch (error) {
    if (created) {
      try { rmSync(filePath) } catch (cleanupError) {
        throw new AggregateError([error, cleanupError], `临时工资输出失败且文件清理失败，请核实：${filePath}`)
      }
    }
    throw error
  }
}

/** 本模块独立的静态 HTML 打印窗口，不改变正式三张工资表的排版与打印服务。 */
type PaginatedReport = { html: string; pageCount: number }
async function withTemporaryPayrollPrintWindow<T>(html: string, work: (win: BrowserWindow, rendered?: PaginatedReport) => Promise<T>, paginate = false): Promise<T> {
  const directory = mkdtempSync(join(app.getPath('temp'), 'gzbz-temporary-payroll-print-'))
  let win: BrowserWindow | undefined
  let value: T | undefined
  let failed = false
  let failure: unknown
  try {
    const htmlPath = join(directory, 'report.html')
    writeFileSync(htmlPath, html, { encoding: 'utf8', flag: 'wx' })
    win = new BrowserWindow({
      show: false, width: 1200, height: 800, backgroundColor: '#ffffff', paintWhenInitiallyHidden: true,
      webPreferences: {
        // 仅允许主进程执行受控分页；HTML 的 CSP script-src 'none' 禁止页面脚本。
        sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: paginate,
        partition: `temporary-payroll-print-${Date.now()}-${Math.random().toString(16).slice(2)}`
      }
    })
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    win.webContents.on('will-navigate', (event) => event.preventDefault())
    win.webContents.on('will-redirect', (event) => event.preventDefault())
    await win.loadFile(htmlPath)
    let rendered: PaginatedReport | undefined
    if (paginate) {
      rendered = await executeReportPrintPagination((script) => win!.webContents.executeJavaScript(script))
    }
    value = await work(win, rendered)
  } catch (error) { failed = true; failure = error }
  const cleanupErrors: unknown[] = []
  try { if (win && !win.isDestroyed()) win.destroy() } catch (error) { cleanupErrors.push(error) }
  try { rmSync(directory, { recursive: true, force: true }) } catch (error) { cleanupErrors.push(error) }
  if (cleanupErrors.length) throw new AggregateError(failed ? [failure, ...cleanupErrors] : cleanupErrors,
    `临时工资打印资源清理失败：${directory}`)
  if (failed) throw failure
  return value as T
}

/** 路径仅取本机文件登记；同步来的历史只展示快照，不能借用另一台机器的路径。 */
export async function listTemporaryPayrollOutputs(): Promise<TemporaryPayrollOutputHistory[]> {
  return withBusinessOperation(async () => {
  const database = await getDatabase()
  await ensureTemporaryPayrollSchema(database)
  const unit = await readTemporaryPayrollUnitContext()
  if (!unit.enabled) return []
  const records = await all<{ id: number; year: number; month: number; import_version: number; status: string; kind: string; generated_at: string; outdated: number; output_file_name: string; report_json: string; voucher_json: string; absolute_path: string | null; salary_path: string | null }>(database,
    `SELECT o.*, p.year,p.month,p.import_version,p.status,
      (SELECT f.absolute_path FROM temporary_payroll_local_files f WHERE f.period_id=p.id AND f.role='output:'||o.id ORDER BY f.id DESC LIMIT 1) AS absolute_path,
      (SELECT f.absolute_path FROM temporary_payroll_local_files f WHERE f.period_id=p.id AND f.role='salary-output:'||o.id ORDER BY f.id DESC LIMIT 1) AS salary_path
     FROM temporary_payroll_outputs o JOIN temporary_payroll_periods p ON p.id=o.period_id
     WHERE p.unit_key=? ORDER BY o.generated_at DESC,o.id DESC`, [unit.unitKey])
  const items: TemporaryPayrollOutputHistory[] = records.map(row => {
    const period = `${row.year}-${String(row.month).padStart(2, '0')}`
    const data = JSON.parse(row.report_json)
    const options = data.outputOptions ?? {}
    const accounting = parseJsonObject(row.voucher_json)
    const figures = accounting.accounting === true ? schoolHireSalaryFigures(parseTemporaryPayrollReportSnapshot(row.report_json, period, row.import_version)) : undefined
    const document = options.document ?? 'ledger'
    if (!['ledger', 'salary-package', 'salary-sheet', 'salary-voucher'].includes(document)) throw new Error('校聘历史报表类型无效')
    const next = new Date(Date.UTC(row.year, row.month, 1)).toISOString().slice(0, 7)
    const pushAttempts = accounting.accounting === true ? normalizePushAttempts(accounting.pushAttempts) : []
    const pushError = accounting.accounting === true ? sanitizePushError(accounting.lastError) : undefined
    return { id: row.id, monthClosed: row.status === 'archived', period, reportPeriod: options.reportPeriod ?? (document === 'ledger' ? period : next),
      version: row.import_version, document, format: row.kind.replace(/^ledger-/, ''), generatedAt: row.generated_at,
      outdated: Boolean(row.outdated), fileName: row.output_file_name, filePath: row.absolute_path && existsSync(row.absolute_path) ? row.absolute_path : '',
      salaryFilePath: row.salary_path && existsSync(row.salary_path) ? row.salary_path : '',
      hasAccountingVoucher: accounting.accounting === true,
      pushStatus: accounting.accounting === true ? normalizePushStatus(accounting.pushStatus) : undefined,
      ...(pushError ? { pushError } : {}),
      ...(pushAttempts.length ? { pushAttempts } : {}),
      peopleCount: figures?.rows.length, grossPay: figures?.grossTotal, personalDeduction: figures?.personalDeductionTotal, netPay: figures?.totals.netPay }
  })
  const riskPriority: Record<'queued' | 'unknown' | 'success', number> = { queued: 3, unknown: 2, success: 1 }
  const accountingGroups = new Map<string, TemporaryPayrollOutputHistory[]>()
  for (const item of items) {
    if (!item.hasAccountingVoucher) continue
    const key = `${item.period}|${item.version}|${item.reportPeriod}`
    const list = accountingGroups.get(key)
    if (list) list.push(item)
    else accountingGroups.set(key, [item])
  }
  for (const group of accountingGroups.values()) {
    if (group.length < 2) continue
    for (const item of group) {
      let highestRisk: 'queued' | 'unknown' | 'success' | undefined
      let highestRiskId: number | undefined
      for (const sibling of group) {
        if (sibling.id === item.id) continue
        if (sibling.pushStatus === 'queued' || sibling.pushStatus === 'unknown' || sibling.pushStatus === 'success') {
          if (!highestRisk || riskPriority[sibling.pushStatus] > riskPriority[highestRisk]) {
            highestRisk = sibling.pushStatus
            highestRiskId = sibling.id
          }
        }
      }
      if (highestRisk) {
        item.groupPushRiskStatus = highestRisk
        item.groupPushRiskOutputId = highestRiskId
      }
    }
  }
  return items
  })
}

/** 历史行按工资版本和报账月聚合；删除这一组输出，不删除工资版本或物理文件。 */
export async function deleteTemporaryPayrollOutputs(input: TemporaryPayrollOutputDeleteRequest): Promise<{ deletedOutputIds: number[] }> {
  if (!input || !Number.isSafeInteger(input.outputId) || input.outputId < 1) throw new Error('请选择有效的校聘报账记录')
  return withExclusiveBusinessOperation('删除校聘报账记录', async () => {
    const unit = await readTemporaryPayrollUnitContext()
    if (!unit.enabled) throw new Error('本单位未启用校聘工资')
    const outputs = await listTemporaryPayrollOutputs()
    const selected = outputs.find(row => row.id === input.outputId)
    if (!selected) throw new Error('校聘报账记录已变化，请刷新')
    const group = outputs.filter(row => row.period === selected.period && row.version === selected.version && row.reportPeriod === selected.reportPeriod)
    if (group.some(row => row.monthClosed || (row.pushStatus && row.pushStatus !== 'pending'))) throw new Error('已月结、已推送或推送结果待核实的校聘记录不能直接删除')
    const db = await getDatabase()
    await run(db, 'BEGIN IMMEDIATE')
    try {
      const ids = group.map(row => row.id)
      const records = await all<Record<string, unknown>>(db, `SELECT * FROM temporary_payroll_outputs WHERE id IN (${ids.map(() => '?').join(',')})`, ids)
      if (records.length !== ids.length) throw new Error('校聘报账记录已变化，请刷新')
      const batchId = await createOperationBatch(db, { kind: 'schoolhire.delete-outputs', targetType: 'schoolhire', targetName: selected.period, reason: '删除未月结未推送的校聘报账记录', meta: { unitKey: unit.unitKey, reportPeriod: selected.reportPeriod, version: selected.version } })
      await logRecordSnapshots(db, { batchId, tableName: 'temporary_payroll_outputs', action: 'delete', rows: records })
      await run(db, `DELETE FROM temporary_payroll_outputs WHERE id IN (${ids.map(() => '?').join(',')})`, ids)
      await run(db, 'COMMIT')
      return { deletedOutputIds: ids }
    } catch (error) { await run(db, 'ROLLBACK'); throw error }
  })
}

/** 组合报表只使用登记输出及其哈希校验过的标准凭证，不由页面提交金融分录。 */
export async function getTemporaryPayrollOutputBundle(outputId: number): Promise<SchoolHireReportBundle> {
  if (!Number.isSafeInteger(outputId) || outputId < 1) throw new Error('请选择有效的校聘报账记录')
  return withBusinessOperation(async () => {
    const item = (await listTemporaryPayrollOutputs()).find(row => row.id === outputId)
    if (!item?.hasAccountingVoucher) throw new Error('本校聘记录尚未生成完整记账凭证')
    const row = await get<{ report_json: string; voucher_json: string }>(await getDatabase(), 'SELECT report_json,voucher_json FROM temporary_payroll_outputs WHERE id=?', [outputId])
    if (!row) throw new Error('校聘记录已变化')
    const meta = parseJsonObject(row.voucher_json)
    const voucherHash = expectedVoucherHash(meta)
    if (meta.numberingVersion !== 2) throw new Error('校聘凭证仍为旧编号，请重新生成后合并；原文件保留')
    if (!item.filePath || !existsSync(item.filePath) || !voucherHash || sha256File(item.filePath) !== voucherHash) throw new Error('校聘记账凭证缺失或已变化，请核实后重新生成')
    const book = await readExternalWorkbook(item.filePath)
    if (!book.Sheets['凭证']) throw new Error('校聘记账凭证缺少标准工作表')
    const rows = XLSX.utils.sheet_to_json<Array<string | number>>(book.Sheets['凭证'], { header: 1, defval: '', raw: true })
    const columns = rows.shift()?.map(String)
    if (!columns || columns[2] !== '凭证号' || !rows.length || rows.some(entry => String(entry[2]) !== '2')) throw new Error('校聘凭证编号或结构不符，请重新生成')
    if (sha256File(item.filePath) !== voucherHash) throw new Error('读取时校聘凭证文件发生变化')
    const snapshot = parseTemporaryPayrollReportSnapshot(row.report_json, item.period, item.version)
    const unit = await readTemporaryPayrollUnitContext()
    return { outputId, period: item.period, reportPeriod: item.reportPeriod, version: item.version,
      reimbursement: schoolHireReimbursementSheet(snapshot, item.reportPeriod, unit.unitCode), accounting: { name: '凭证', columns, rows } }
  })
}

export async function exportCombinedPayrollReport(input: PayrollCombinedExportRequest): Promise<{ filePath: string }> {
  if (!input || !['报销凭证', '凭证'].includes(input.document) || (!input.regularRunId && !input.schoolHireOutputId) ||
    [input.regularRunId, input.schoolHireOutputId].some(id => id !== undefined && (!Number.isSafeInteger(id) || id < 1))) throw new Error('组合报表参数无效')
  return withExclusiveBusinessOperation('导出组合报账凭证', async () => {
    const { getMonthlyPayrollRunReport, getMonthlyPayrollRunById } = await import('../monthly-payroll/monthlyPayrollRuns')
    const run = input.regularRunId ? await getMonthlyPayrollRunById(input.regularRunId) : null
    if (input.regularRunId && !run) throw new Error('在职报账记录不存在')
    const report = input.regularRunId ? await getMonthlyPayrollRunReport(input.regularRunId) : null
    if (report) {
      const unit = await readTemporaryPayrollUnitContext()
      const reimbursement = report.sheets.find(sheet => sheet.name === '报销凭证')
      if (!reimbursement?.rows.length || reimbursement.rows.some(row => String(row[1]).trim() !== unit.unitName.trim())) throw new Error('在职报表不属于当前单位，不能组合导出')
    }
    const school = input.schoolHireOutputId ? await getTemporaryPayrollOutputBundle(input.schoolHireOutputId) : null
    if (run && school && `${run.year}-${String(run.month).padStart(2, '0')}` !== school.reportPeriod) throw new Error('在职和校聘报账月份不一致，不能合并')
    const sheet = composePayrollReportSheets(report?.sheets ?? [], school).find(item => item.name === input.document)
    if (!sheet?.rows.length) throw new Error('没有可导出的报表')
    const workbook = XLSX.utils.book_new()
    const ws = XLSX.utils.aoa_to_sheet([sheet.columns, ...sheet.rows])
    for (const [address, cell] of Object.entries(ws)) if (!address.startsWith('!') && typeof cell.v === 'string') { cell.t = 's'; delete cell.f }
    XLSX.utils.book_append_sheet(workbook, ws, input.document)
    const period = school?.reportPeriod ?? `${run!.year}-${String(run!.month).padStart(2, '0')}`
    const path = getUniqueDataOutputPath(`${period.replace('-', '')}_${input.document}_合并_${Date.now()}.xlsx`)
    const fd = openSync(path, 'wx')
    try { try { writeFileSync(fd, XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' })) } finally { closeSync(fd) } }
    catch (error) { rmSync(path); throw error }
    return { filePath: path }
  })
}

/** 一次报账保存纸质报表与标准凭证；保存失败时撤销本次文件，旧输出不受影响。 */
export async function generateTemporaryPayrollAccounting(input: TemporaryPayrollReportRequest): Promise<TemporaryPayrollAccountingResult> {
  return withExclusiveBusinessOperation('生成校聘工资报账', async () => {
    const context = await loadReport(normalizeRequest({ ...input, document: 'salary-package', requireCurrent: true, includeEmployer: false }))
    const reportPeriod = context.request.reportPeriod!
    context.request.reportPeriod = reportPeriod
    const accounting = buildSchoolHireAccountingVoucher(context.snapshot, reportPeriod)
    const matchingOutputs = (await listTemporaryPayrollOutputs()).filter(
      row => row.period === input.period && row.version === input.version && row.reportPeriod === reportPeriod && !row.outdated && row.hasAccountingVoucher
    )
    if (matchingOutputs.some(row => row.pushStatus === 'queued')) {
      throw new Error('已有校聘凭证正在推送，请先核实结果')
    }
    const existing = matchingOutputs[0]
    if (existing) {
      const saved = await get<{ voucher_json: string }>(await getDatabase(), 'SELECT voucher_json FROM temporary_payroll_outputs WHERE id=?', [existing.id])
      const meta = saved ? parseJsonObject(saved.voucher_json) : {}
      const savedPushStatus = normalizePushStatus(meta.pushStatus)
      if (savedPushStatus === 'queued') throw new Error('已有校聘凭证正在推送，请先核实结果')
      if (savedPushStatus === 'success' && meta.numberingVersion !== 2) throw new Error('该版本旧校聘凭证已经推送，不能自动更换编号；请先核实外部凭证')
      const voucherHash = expectedVoucherHash(meta)
      const salaryHash = expectedSalaryHash(meta)
      if (
        meta.numberingVersion === 2 &&
        voucherHash &&
        salaryHash &&
        existing.filePath &&
        existing.salaryFilePath &&
        existsSync(existing.filePath) &&
        existsSync(existing.salaryFilePath) &&
        sha256File(existing.filePath) === voucherHash &&
        sha256File(existing.salaryFilePath) === salaryHash
      ) {
        return { outputId: existing.id, voucherFilePath: existing.filePath, salaryFilePath: existing.salaryFilePath }
      }
    }
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15)
    const stem = `报账${reportPeriod.replace('-', '')}_工资${input.period.replace('-', '')}_v${input.version}_${stamp}`
    const salaryFilePath = getUniqueDataOutputPath(`校聘工资报表_${stem}.xlsx`)
    const voucherFilePath = getUniqueDataOutputPath(`校聘工资记账凭证_${stem}.xlsx`)
    const created: string[] = []
    const save = (file: string, sheets: TemporaryPayrollRenderedReport['sheets'], standard = false) => {
      const book = XLSX.utils.book_new()
      for (const sheet of sheets) {
        const worksheet = XLSX.utils.aoa_to_sheet(standard ? sheet.rows : [...sheet.rows, ...sheet.notes.map(note => [note])])
        for (const [address, cell] of Object.entries(worksheet)) {
          if (address.startsWith('!') || !cell || typeof cell !== 'object') continue
          const value = cell as XLSX.CellObject
          if (typeof value.v === 'string') { value.t = 's'; delete value.f }
          if (typeof value.v === 'number' && sheet.moneyColumns.includes(XLSX.utils.decode_cell(address).c)) value.z = '0.00'
        }
        if (!standard) {
          worksheet['!merges'] = [0, ...sheet.notes.map((_, index) => sheet.rows.length + index)].map(row => ({ s: { r: row, c: 0 }, e: { r: row, c: sheet.rows[1].length - 1 } }))
          worksheet['!cols'] = sheet.rows[1].map(label => ({ wch: Math.max(10, Math.min(24, String(label).length * 2 + 2)) }))
        }
        XLSX.utils.book_append_sheet(book, worksheet, sheet.name)
      }
      const fd = openSync(file, 'wx'); created.push(file)
      try { writeFileSync(fd, XLSX.write(book, { type: 'buffer', bookType: 'xlsx' })) } finally { closeSync(fd) }
    }
    try {
      save(salaryFilePath, context.report.sheets)
      save(voucherFilePath, [accounting], true)
      // 在数据库写事务外分别计算报表与凭证 SHA-256，避免持有 SQLite 写锁期间执行磁盘读。
      const accountingHashes: AccountingHashes = {
        salaryFileHash: sha256File(salaryFilePath),
        voucherFileHash: sha256File(voucherFilePath)
      }
      const outputId = await recordOutput(context, 'excel', voucherFilePath, salaryFilePath, accountingHashes)
      return { outputId, salaryFilePath, voucherFilePath }
    } catch (error) {
      const cleanup: unknown[] = []
      for (const file of created) { try { unlinkSync(file) } catch (failure) { cleanup.push(failure) } }
      if (cleanup.length) throw new AggregateError([error, ...cleanup], '校聘报账失败，部分本次文件清理失败，请核实')
      throw error
    }
  })
}

/** 进程重启后，将遗留的推送中（queued）校聘凭证恢复为待核实（unknown），避免永久卡死且防止未经核实重推。 */
export async function recoverInterruptedTemporaryPayrollVoucherPushes(database?: DatabaseConnection): Promise<number> {
  const db = database ?? await getDatabase()
  const table = await get<{ name: string }>(
    db,
    "SELECT name FROM sqlite_master WHERE type='table' AND name='temporary_payroll_outputs'"
  )
  if (!table) return 0
  const candidates = await all<{ id: number; voucher_json: string }>(
    db,
    "SELECT id,voucher_json FROM temporary_payroll_outputs WHERE voucher_json LIKE '%queued%'"
  )
  const toRecover: Array<{ id: number; meta: Record<string, unknown> }> = []
  for (const row of candidates) {
    const meta = parseJsonObject(row.voucher_json)
    if (meta.accounting === true && normalizePushStatus(meta.pushStatus) === 'queued') {
      toRecover.push({ id: row.id, meta })
    }
  }
  if (!toRecover.length) return 0
  const now = new Date().toISOString()
  await run(db, 'BEGIN IMMEDIATE')
  try {
    let recovered = 0
    for (const item of toRecover) {
      const current = await get<{ voucher_json: string }>(db, 'SELECT voucher_json FROM temporary_payroll_outputs WHERE id=?', [item.id])
      if (!current) continue
      const meta = parseJsonObject(current.voucher_json)
      if (meta.accounting !== true || normalizePushStatus(meta.pushStatus) !== 'queued') continue
      const attempts = normalizePushAttempts(meta.pushAttempts)
      const activeAttemptId = typeof meta.attemptId === 'string' && meta.attemptId.trim() ? meta.attemptId.trim() : `restart-${item.id}`
      const matchingAttempt = attempts.find((entry) => entry.attemptId === activeAttemptId)
      if (matchingAttempt) {
        matchingAttempt.status = 'unknown'
        matchingAttempt.finishedAt = now
        matchingAttempt.error = RESTART_RECOVERY_ERROR
        matchingAttempt.recoveredFromRestart = true
      } else {
        attempts.push({
          attemptId: activeAttemptId,
          outputId: item.id,
          status: 'unknown',
          startedAt: typeof meta.updatedAt === 'string' && meta.updatedAt.trim() ? meta.updatedAt.trim() : now,
          finishedAt: now,
          error: RESTART_RECOVERY_ERROR,
          recoveredFromRestart: true
        })
      }
      meta.pushStatus = 'unknown'
      meta.updatedAt = now
      meta.lastError = RESTART_RECOVERY_ERROR
      meta.pushAttempts = attempts
      await run(db, 'UPDATE temporary_payroll_outputs SET voucher_json=? WHERE id=?', [JSON.stringify(meta), item.id])
      recovered += 1
    }
    await run(db, 'COMMIT')
    return recovered
  } catch (error) {
    try { await run(db, 'ROLLBACK') } catch (rollbackError) {
      throw new AggregateError([error, rollbackError], '恢复中断的校聘凭证推送状态及回滚失败')
    }
    throw error
  }
}

/** 使用独立输出ID和尝试ID回写，不借用正式工资runId；按业务身份（单位、工资期、版本、报账期）防跨输出重复入队。 */
export async function setTemporaryPayrollVoucherPush(input: TemporaryPayrollVoucherPushInput): Promise<TemporaryPayrollVoucherPushResult> {
  if (!input || !Number.isSafeInteger(input.outputId) || input.outputId < 1 || !['queued', 'success', 'failed', 'unknown'].includes(input.status)) throw new Error('校聘凭证状态参数无效')
  return withExclusiveBusinessOperation('登记校聘凭证推送', async () => {
    const db = await getDatabase()
    const unit = await readTemporaryPayrollUnitContext()
    if (!unit.enabled) throw new Error('本单位未启用校聘人员')
    const row = await get<{ period_id: number; year: number; month: number; import_version: number; is_current: number; outdated: number; voucher_json: string; report_json: string }>(db,
      'SELECT o.*,p.year,p.month,p.import_version,p.is_current FROM temporary_payroll_outputs o JOIN temporary_payroll_periods p ON p.id=o.period_id WHERE o.id=? AND p.unit_key=?', [input.outputId, unit.unitKey])
    if (!row) throw new Error('校聘凭证不存在或不属于当前单位')
    const initialMeta = parseJsonObject(row.voucher_json)
    if (initialMeta.accounting !== true) throw new Error('该输出不是可推送的记账凭证')
    const local = await get<{ absolute_path: string }>(db, 'SELECT absolute_path FROM temporary_payroll_local_files WHERE period_id=? AND role=? ORDER BY id DESC LIMIT 1', [row.period_id, `output:${input.outputId}`])

    // 入队所需的文件读取与 SHA-256 核验放在数据库写事务外执行。
    let fileBase64: string | undefined
    let fileSize: number | undefined
    if (input.status === 'queued') {
      if (!row.is_current || row.outdated) throw new Error('校聘凭证已过期，请重新生成')
      if (!local || !existsSync(local.absolute_path)) throw new Error('本机没有校聘凭证文件，请重新生成')
      const voucherHash = expectedVoucherHash(initialMeta)
      const contents = readFileSync(local.absolute_path)
      if (!voucherHash || sha256Buffer(contents) !== voucherHash) throw new Error('校聘凭证文件内容已变化，请重新生成')
      fileBase64 = contents.toString('base64')
      fileSize = contents.length
    }

    const now = new Date().toISOString()
    const errorMessage = sanitizePushError(input.error)
    let resultAttemptId = ''

    await run(db, 'BEGIN IMMEDIATE')
    try {
      const freshRow = await get<{ period_id: number; year: number; month: number; import_version: number; is_current: number; outdated: number; voucher_json: string; report_json: string }>(db,
        'SELECT o.*,p.year,p.month,p.import_version,p.is_current FROM temporary_payroll_outputs o JOIN temporary_payroll_periods p ON p.id=o.period_id WHERE o.id=? AND p.unit_key=?', [input.outputId, unit.unitKey])
      if (!freshRow) throw new Error('校聘凭证不存在或不属于当前单位')
      const meta = parseJsonObject(freshRow.voucher_json)
      if (meta.accounting !== true) throw new Error('该输出不是可推送的记账凭证')

      const nextMonthFallback = new Date(Date.UTC(freshRow.year, freshRow.month, 1)).toISOString().slice(0, 7)
      const resolveReportPeriod = (reportJson: string): string => {
        const parsed = parseJsonObject(reportJson)
        const opts = parsed.outputOptions && typeof parsed.outputOptions === 'object' ? parsed.outputOptions as Record<string, unknown> : {}
        return typeof opts.reportPeriod === 'string' && opts.reportPeriod ? opts.reportPeriod : nextMonthFallback
      }
      const targetReportPeriod = resolveReportPeriod(freshRow.report_json)

      const siblingRows = (await all<{ id: number; outdated: number; report_json: string; voucher_json: string }>(
        db,
        'SELECT id,outdated,report_json,voucher_json FROM temporary_payroll_outputs WHERE period_id=? ORDER BY generated_at DESC,id DESC',
        [freshRow.period_id]
      ))
        .map((item) => ({
          id: item.id,
          outdated: Boolean(item.outdated),
          reportPeriod: resolveReportPeriod(item.report_json),
          meta: parseJsonObject(item.voucher_json)
        }))
        .filter((item) => item.meta.accounting === true && item.reportPeriod === targetReportPeriod)

      const activeOutput = siblingRows.find((item) => !item.outdated) ?? siblingRows[0]
      const currentStatus = normalizePushStatus(meta.pushStatus)
      const attempts = normalizePushAttempts(meta.pushAttempts)

      if (input.status === 'queued') {
        if (!freshRow.is_current || freshRow.outdated) throw new Error('校聘凭证已过期，请重新生成')
        if (activeOutput && activeOutput.id !== input.outputId) {
          throw new Error('该校聘凭证已被新生成输出替代，请刷新后使用最新输出推送')
        }
        // 按业务身份核对同组所有记录，防止经由旧ID或历史记录绕过 queued / unknown / success 保护。
        for (const sibling of siblingRows) {
          const siblingStatus = normalizePushStatus(sibling.meta.pushStatus)
          if (siblingStatus === 'queued' && (sibling.id !== input.outputId || input.attemptId !== sibling.meta.attemptId)) {
            throw new Error('该校聘凭证正在推送，请先核实已有任务')
          }
          if (siblingStatus === 'success' && input.confirmRepeat !== true) {
            throw new Error('该校聘凭证已推送，须明确确认后才能重复推送')
          }
          if (siblingStatus === 'unknown' && input.confirmRepeat !== true) {
            throw new Error('该校聘凭证上次推送结果待人工核实，请先核对门户后再明确确认重推')
          }
        }
        if (currentStatus !== 'queued') {
          const nextAttemptId = randomUUID()
          meta.attemptId = nextAttemptId
          attempts.push({ attemptId: nextAttemptId, outputId: input.outputId, status: 'queued', startedAt: now })
          delete meta.lastError
        }
      } else if (currentStatus === 'unknown' && input.status === 'success' && input.confirmRepeat === true) {
        if (freshRow.outdated || (activeOutput && activeOutput.id !== input.outputId)) {
          throw new Error('该校聘凭证已被新生成输出替代，请在最新输出上核实并登记结果')
        }
        // 人工到门户核实已生成后直接确认成功，不再重推。
        const confirmAttemptId = typeof meta.attemptId === 'string' && meta.attemptId.trim() ? meta.attemptId.trim() : randomUUID()
        meta.attemptId = confirmAttemptId
        attempts.push({
          attemptId: confirmAttemptId,
          outputId: input.outputId,
          status: 'success',
          startedAt: now,
          finishedAt: now,
          confirmedManual: true
        })
        delete meta.lastError
      } else {
        if (freshRow.outdated || (activeOutput && activeOutput.id !== input.outputId)) {
          throw new Error('该校聘凭证已被新生成输出替代，不能回写过期输出状态')
        }
        if (!input.attemptId || input.attemptId !== meta.attemptId) throw new Error('校聘凭证推送尝试已变化，不能覆盖状态')
        if (currentStatus === 'success' && (input.status === 'failed' || input.status === 'unknown')) {
          resultAttemptId = String(meta.attemptId ?? '')
          await run(db, 'COMMIT')
          return { attemptId: resultAttemptId, filePath: local?.absolute_path ?? '', unitName: unit.unitName, unitImportCode: unit.unitCode }
        }
        if (currentStatus !== 'queued') throw new Error('该校聘凭证没有待回写推送')
        const resolvedError = input.status === 'failed'
          ? (errorMessage ?? '校聘凭证推送失败')
          : input.status === 'unknown'
            ? (errorMessage ?? '校聘凭证推送结果待人工核实')
            : undefined
        const activeAttempt = [...attempts].reverse().find((entry) => entry.attemptId === input.attemptId)
        if (activeAttempt) {
          activeAttempt.status = input.status
          activeAttempt.finishedAt = now
          if (resolvedError) activeAttempt.error = resolvedError
        } else {
          attempts.push({
            attemptId: input.attemptId,
            outputId: input.outputId,
            status: input.status,
            startedAt: typeof meta.updatedAt === 'string' && meta.updatedAt.trim() ? meta.updatedAt.trim() : now,
            finishedAt: now,
            ...(resolvedError ? { error: resolvedError } : {})
          })
        }
        if (resolvedError) meta.lastError = resolvedError
        else delete meta.lastError
      }

      meta.pushStatus = input.status
      meta.updatedAt = now
      if (attempts.length) meta.pushAttempts = attempts
      await run(db, 'UPDATE temporary_payroll_outputs SET voucher_json=? WHERE id=?', [JSON.stringify(meta), input.outputId])
      resultAttemptId = String(meta.attemptId ?? '')
      await run(db, 'COMMIT')
    } catch (error) {
      try { await run(db, 'ROLLBACK') } catch { /* ignore */ }
      throw error
    }
    return { attemptId: resultAttemptId, filePath: local?.absolute_path ?? '', unitName: unit.unitName, unitImportCode: unit.unitCode, fileBase64, fileSize }
  })
}
