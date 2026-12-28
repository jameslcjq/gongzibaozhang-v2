import { DatabaseSync } from 'node:sqlite'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import * as XLSX from 'xlsx'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { temporaryPayrollOutputFixture } from '../fixtures/temporaryPayrollLedgerOutput'
import { buildSalaryPrintHtml } from '../../src/main/services/monthly-payroll/salaryPrintHtml'

const state = vi.hoisted(() => ({
  db: undefined as DatabaseSync | undefined, root: '', enabled: true, unitName: '虚构学校',
  windows: [] as Array<{ html: string; path: string; options: any; destroyed: boolean; printOptions?: any;
    events: Map<string, (event: { preventDefault(): void }) => void>; open?: () => { action: string } }>,
  cancelPrint: false, failPrint: false, failLoad: false, failCommit: false, failFileWrite: false, failFileCleanup: false,
  inWriteTransaction: false, readFileSyncInsideTx: 0, onBeginImmediate: undefined as (() => void) | undefined,
  pdfWait: undefined as Promise<void> | undefined, pdfStarted: undefined as (() => void) | undefined
}))
vi.mock('../../src/main/db/connection', () => ({
  getDatabase: async () => state.db,
  all: async (_db: unknown, sql: string, params: unknown[] = []) => state.db!.prepare(sql).all(...params as []),
  get: async (_db: unknown, sql: string, params: unknown[] = []) => state.db!.prepare(sql).get(...params as []),
  run: async (_db: unknown, sql: string, params: unknown[] = []) => {
    if (/^BEGIN\s+IMMEDIATE/i.test(sql)) {
      state.onBeginImmediate?.()
      state.inWriteTransaction = true
    }
    if (state.failCommit && /^COMMIT/.test(sql)) {
      state.inWriteTransaction = false
      throw new Error('虚构提交失败')
    }
    state.db!.prepare(sql).run(...params as [])
    if (/^(COMMIT|ROLLBACK)/i.test(sql)) state.inWriteTransaction = false
  },
  runWithLastId: async (_db: unknown, sql: string, params: unknown[] = []) => {
    const result = state.db!.prepare(sql).run(...params as [])
    return { lastId: Number(result.lastInsertRowid), changes: result.changes }
  }
}))
vi.mock('../../src/main/config/paths', () => ({
  getUniqueDataOutputPath: (fileName: string) => {
    let filePath = join(state.root, fileName)
    for (let number = 2; existsSync(filePath); number += 1) filePath = join(state.root, fileName.replace(/(\.[^.]+)$/, `(${number})$1`))
    return filePath
  }
}))
vi.mock('../../src/main/services/historySalary', () => ({ historyUnitKey: (code: string, name: string) => `${code}|${name}` }))
vi.mock('../../src/main/services/unitSettings', () => ({
  readUnitSettings: async () => ({ unitImportCode: 'FICTIONAL', unitFullName: state.unitName, hasTemporaryStaff: state.enabled })
}))
vi.mock('../../src/main/services/temporary-payroll/activeSideTotals', () => ({
  loadActiveSideTotals: async () => ({ idCards: new Set<string>(), names: new Set<string>() })
}))
vi.mock('node:fs', async (importActual) => {
  const original = await importActual<typeof import('node:fs')>()
  return { ...original,
    readFileSync: (...args: Parameters<typeof original.readFileSync>) => {
      if (state.inWriteTransaction) state.readFileSyncInsideTx += 1
      return original.readFileSync(...args)
    },
    writeFileSync: (...args: Parameters<typeof original.writeFileSync>) => {
      if (state.failFileWrite && typeof args[0] === 'number') throw new Error('虚构写文件失败')
      return original.writeFileSync(...args)
    },
    rmSync: (...args: Parameters<typeof original.rmSync>) => {
      if (state.failFileCleanup && String(args[0]).endsWith('.xlsx')) throw new Error('虚构清理失败')
      return original.rmSync(...args)
    }
  }
})
vi.mock('electron', () => ({
  app: { getPath: () => state.root },
  BrowserWindow: class {
    stored: (typeof state.windows)[number]
    constructor(options: unknown) {
      this.stored = { html: '', path: '', options, destroyed: false, events: new Map() }
      state.windows.push(this.stored)
    }
    async loadFile(path: string) {
      this.stored.path = path
      this.stored.html = readFileSync(path, 'utf8')
      if (state.failLoad) throw new Error('虚构加载失败')
    }
    webContents = {
      setWindowOpenHandler: (handler: () => { action: string }) => { this.stored.open = handler },
      on: (event: string, handler: (event: { preventDefault(): void }) => void) => { this.stored.events.set(event, handler) },
      printToPDF: async () => { state.pdfStarted?.(); await state.pdfWait; return Buffer.from('%PDF-虚构窗口替身') },
      print: (options: unknown, callback: (success: boolean, reason: string) => void) => {
        this.stored.printOptions = options
        callback(!state.cancelPrint && !state.failPrint, state.cancelPrint ? 'Print job canceled' : state.failPrint ? '虚构打印失败' : '')
      }
    }
    showInactive() {}
    isDestroyed() { return this.stored.destroyed }
    destroy() { this.stored.destroyed = true }
  }
}))

import { saveTemporaryPayrollLedger } from '../../src/main/services/temporary-payroll/temporaryPayrollLedgerService'
import { ensureHistorySalarySchema } from '../../src/main/db/historySalarySchema'
import {
  generateTemporaryPayrollAccounting,
  recoverInterruptedTemporaryPayrollVoucherPushes,
  deleteTemporaryPayrollOutputs,
  getTemporaryPayrollOutputBundle,
  exportCombinedPayrollReport,
  setTemporaryPayrollVoucherPush,
  listTemporaryPayrollOutputs,
  exportTemporaryPayrollReportExcel,
  exportTemporaryPayrollReportPdf,
  getTemporaryPayrollReportHtml,
  printTemporaryPayrollReport
} from '../../src/main/services/temporary-payroll/temporaryPayrollOutputService'

const request = { period: '2026-10', version: 1 }
const count = (table: string): number => Number((state.db!.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as { count: number }).count)
const seed = async () => {
  state.db!.exec('CREATE TABLE app_settings(key TEXT PRIMARY KEY,value TEXT,updated_at TEXT)')
  state.db!.exec(`CREATE TABLE operation_batches(id INTEGER PRIMARY KEY,kind TEXT,target_type TEXT,target_name TEXT,reason TEXT,meta_json TEXT,created_at TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE record_change_logs(id INTEGER PRIMARY KEY,batch_id INTEGER REFERENCES operation_batches(id),table_name TEXT,worksheet_name TEXT,record_id INTEGER,action TEXT,before_values TEXT,after_values TEXT,created_at TEXT DEFAULT CURRENT_TIMESTAMP);`)
  // 虚构三张表与历史库；退休表的一行确定当前工资期间，不引入在职身份。
  for (const name of ['在职工资', '退休工资', '其他工资']) state.db!.exec(`CREATE TABLE "${name}" ("业务年度" INTEGER,"月份" INTEGER)`)
  state.db!.exec('INSERT INTO "退休工资" ("业务年度","月份") VALUES (2026,10)')
  await ensureHistorySalarySchema(state.db as never)
  const fixture = temporaryPayrollOutputFixture()
  return saveTemporaryPayrollLedger({ period: fixture.period, expectedVersion: 0, rows: fixture.rows, funding: fixture.funding })
}

beforeEach(async () => {
  state.enabled = true
  state.unitName = '虚构学校'
  state.root = mkdtempSync(join(tmpdir(), 'gzbz-temporary-output-'))
  state.db = new DatabaseSync(':memory:')
  state.db.exec('PRAGMA foreign_keys=ON')
  state.windows = []
  state.cancelPrint = state.failPrint = state.failLoad = state.failCommit = state.failFileWrite = state.failFileCleanup = false
  state.inWriteTransaction = false
  state.readFileSyncInsideTx = 0
  state.onBeginImmediate = undefined
  state.pdfWait = state.pdfStarted = undefined
  await seed()
})
afterEach(() => {
  state.failFileCleanup = false
  state.db?.close()
  state.db = undefined
  rmSync(state.root, { recursive: true, force: true })
})

describe('临时工资输出服务：实际台账服务、SQLite 与 XLSX，隔离打印设备', () => {
  it('R-SCHOOLHIRE-COMMON-PRINT-20261020 版本工资表提供公共打印网格，使用工资profile且不含单位承担', async () => {
    const preview = await getTemporaryPayrollReportHtml({ ...request, document: 'salary-sheet', requireCurrent: false, includeEmployer: false })
    expect(preview.printSheet).toBeDefined()
    const sheet = preview.printSheet!
    expect(sheet.name).toBe('校聘工资表')
    expect(sheet.rows[0][0]).toContain('202610')
    expect(sheet.rows[1]).toContain('应发工资')
    expect(sheet.rows[1]).not.toContain('单位承担')
    expect(sheet.rows[2][4]).toBe('0012345678901234')
    expect(sheet.rows[2].slice(-3)).toEqual(['1210.00', '180.00', '1030.00'])
    for (const paper of ['a4', 'small'] as const) {
      const html = await buildSalaryPrintHtml('', { paper, extraSheets: [sheet], printProfiles: { salary: { scalePercent: 92, fontFamily: 'SimSun', offsetXmm: 4, offsetYmm: 2 } } })
      expect(html).toContain('salary-workbook-sheet')
      expect(html).toContain('data-report-kind="salary"')
      expect(html).toContain(`data-print-paper="${paper}"`)
      expect(html).toContain('1210.00')
      expect(html).toContain('0012345678901234')
    }
  })
  it('R-SCHOOLHIRE-REPORT-20261019: 独立Excel只生成工资表和报销凭证，记录绑定输出内容', async () => {
    const result = await exportTemporaryPayrollReportExcel({ ...request, document: 'salary-package' })
    const workbook = XLSX.readFile(result.filePath)
    expect(workbook.SheetNames).toEqual(['校聘工资表', '校聘工资报销凭证'])
    const stored = state.db!.prepare('SELECT report_json FROM temporary_payroll_outputs WHERE id=?').get(result.outputId)!
    expect(JSON.parse(String(stored.report_json)).outputOptions.document).toBe('salary-package')
    const voucher = await exportTemporaryPayrollReportExcel({ ...request, document: 'salary-voucher' })
    expect(XLSX.readFile(voucher.filePath).SheetNames).toEqual(['校聘工资报销凭证'])
    expect(voucher.filePath).not.toBe(result.filePath)
  })

  it('R-GZ-20261018-TEMP：停用时拒绝全部输出且保留已保存数据', async () => {
    const before = state.db!.prepare('SELECT * FROM temporary_payroll_periods').all()
    state.enabled = false
    for (const output of [getTemporaryPayrollReportHtml, exportTemporaryPayrollReportExcel, exportTemporaryPayrollReportPdf, printTemporaryPayrollReport]) {
      await expect(output(request)).rejects.toThrow('未启用临时人员')
    }
    expect(state.db!.prepare('SELECT * FROM temporary_payroll_periods').all()).toEqual(before)
    expect(readdirSync(state.root)).toEqual([])
  })

  it('预览只读指定版本全月数据，不创建快照或本机文件记录', async () => {
    const result = await getTemporaryPayrollReportHtml(request)
    expect(result.outputId).toBe(0)
    expect(result.includeEmployer).toBe(false)
    expect(result.html).toContain('虚构乙')
    expect(result.html).toContain('1230.00')
    expect(result.html).not.toContain('单位承担合计')
    expect(count('temporary_payroll_outputs')).toBe(0)
    expect(count('temporary_payroll_local_files')).toBe(0)
    expect(readdirSync(state.root)).toEqual([])
  })
  it('R-SCHOOLHIRE-INDEPENDENT-CLOSE-20261019: 月结版仍可历史打印，标记为历史且不改源工资', async () => {
    state.db!.exec("UPDATE temporary_payroll_periods SET status='archived'")
    const before = state.db!.prepare('SELECT * FROM temporary_payroll_records').all()
    const result = await getTemporaryPayrollReportHtml({ ...request, requireCurrent: false, document: 'salary-package' })
    expect(result.historical).toBe(true)
    expect(result.html).toContain('历史')
    expect(state.db!.prepare('SELECT * FROM temporary_payroll_records').all()).toEqual(before)
  })

  it('Excel 为数值金额与明确文本单元格，导出完整台账并保留账号前导零及恶意公式样式文字', async () => {
    state.db!.prepare('UPDATE temporary_payroll_records SET remark=? WHERE row_index=7')
      .run('=HYPERLINK("https://example.test","虚构")')
    const result = await exportTemporaryPayrollReportExcel(request)
    const workbook = XLSX.readFile(result.filePath, { cellFormula: true, cellNF: true })
    expect(result.includeEmployer).toBe(true)
    expect(workbook.SheetNames).toEqual(['临时人员工资明细', '五险一金汇总', '资金归属', '人员及参保资料', '来源说明'])
    const salary = workbook.Sheets['临时人员工资明细']
    const rows = XLSX.utils.sheet_to_json<unknown[]>(salary, { header: 1 })
    const netColumn = rows[1].indexOf('实发工资')
    expect(salary[XLSX.utils.encode_cell({ r: 2, c: netColumn })]).toMatchObject({ t: 'n', v: 1030 })
    const remark = salary[XLSX.utils.encode_cell({ r: 2, c: rows[1].indexOf('备注') })]
    expect(remark.t).toBe('s')
    expect(remark.v).toBe('=HYPERLINK("https://example.test","虚构")')
    expect(remark.f).toBeUndefined()
    const profile = workbook.Sheets['人员及参保资料']
    expect(profile.H3).toMatchObject({ t: 's', v: '0012345678901234' })
    expect(basename(result.filePath)).toMatch(/^校聘工资台账_202610_v1_\d{8}-\d{6}\.xlsx$/)
    const output = state.db!.prepare('SELECT * FROM temporary_payroll_outputs').get() as Record<string, unknown>
    const saved = JSON.parse(String(output.report_json))
    expect(saved.version).toBe(1)
    expect(saved.rows).toHaveLength(2)
    expect(saved.rows[0].employerInsurance.housing).toBe(75)
    expect(saved.outputOptions).toEqual({ format: 'excel', includeEmployer: true })
    expect(String(output.report_json)).not.toContain(state.root)
    expect(output.voucher_json).toBe('{}')
    const local = state.db!.prepare('SELECT absolute_path FROM temporary_payroll_local_files').get() as { absolute_path: string }
    expect(local.absolute_path).toBe(result.filePath)
  })

  it('同一版本再次导出不覆盖文件，Excel 可以显式匹配默认打印列', async () => {
    const first = await exportTemporaryPayrollReportExcel({ ...request, includeEmployer: false })
    const original = readFileSync(first.filePath)
    const second = await exportTemporaryPayrollReportExcel({ ...request, includeEmployer: false })
    expect(second.filePath).not.toBe(first.filePath)
    expect(readFileSync(first.filePath)).toEqual(original)
    const sheet = XLSX.readFile(second.filePath).Sheets['临时人员工资明细']
    expect(XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1 })[1]).not.toContain('养老单位')
    expect(count('temporary_payroll_outputs')).toBe(2)
  })

  it('当前版改变后拒绝旧版冒充当前，明确历史可从已保存快照重出旧金额与资金配置', async () => {
    const old = await exportTemporaryPayrollReportExcel(request)
    const changed = temporaryPayrollOutputFixture()
    changed.rows[0].earnings.basicSalary = 5000
    changed.funding.salary.fundNature = '新版资金'
    await saveTemporaryPayrollLedger({ period: request.period, expectedVersion: 1, rows: changed.rows, funding: changed.funding })
    await expect(getTemporaryPayrollReportHtml(request)).rejects.toThrow('新版本')
    await expect(exportTemporaryPayrollReportExcel(request)).rejects.toThrow('新版本')
    const history = await getTemporaryPayrollReportHtml({ ...request, requireCurrent: false })
    expect(history.outputId).toBe(old.outputId)
    expect(history.historical).toBe(true)
    expect(history.html).toContain('历史版本')
    expect(history.html).toContain('1230.00')
    expect(history.html).toContain('虚构工资资金')
    expect(history.html).not.toContain('新版资金')
    const historicFile = await exportTemporaryPayrollReportExcel({ ...request, requireCurrent: false })
    expect((state.db!.prepare('SELECT outdated FROM temporary_payroll_outputs WHERE id=?').get(historicFile.outputId) as { outdated: number }).outdated).toBe(1)
  })

  it('同步到另一数据库的快照可重出，不读取原始文件或另一台机器的绝对路径', async () => {
    const first = await exportTemporaryPayrollReportExcel(request)
    const saved = state.db!.prepare('SELECT report_json FROM temporary_payroll_outputs WHERE id=?').get(first.outputId) as { report_json: string }
    state.db!.close()
    state.db = new DatabaseSync(':memory:')
    await seed()
    state.db.prepare('INSERT INTO temporary_payroll_outputs(period_id,kind,report_json) VALUES(1,?,?)').run('ledger-excel', saved.report_json)
    const second = await exportTemporaryPayrollReportExcel(request)
    expect(second.filePath).not.toBe(first.filePath)
    expect(count('temporary_payroll_local_files')).toBe(1)
    const html = await getTemporaryPayrollReportHtml(request)
    expect(html.html).toContain('1230.00')
    expect(html.html).toContain('虚构工资项目')
  })

  it('PDF 与预览使用相同表格，安全窗口拒绝脚本、导航和新窗口，结束清理临时 HTML', async () => {
    const preview = await getTemporaryPayrollReportHtml({ ...request, includeEmployer: true })
    const result = await exportTemporaryPayrollReportPdf({ ...request, includeEmployer: true })
    expect(existsSync(result.filePath)).toBe(true)
    const window = state.windows[0]
    expect(window.html).toBe(preview.html)
    expect(window.options.webPreferences).toMatchObject({ sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false })
    expect(window.options.webPreferences.partition).not.toMatch(/^persist:/)
    expect(window.open?.()).toEqual({ action: 'deny' })
    for (const event of ['will-navigate', 'will-redirect']) {
      const preventDefault = vi.fn()
      window.events.get(event)!({ preventDefault })
      expect(preventDefault).toHaveBeenCalledOnce()
    }
    expect(window.destroyed).toBe(true)
    expect(existsSync(window.path)).toBe(false)
    expect(readdirSync(state.root)).toEqual([basename(result.filePath)])
  })

  it('打印取消和失败都不写输出；成功不改付款状态且记录包含原始完整金额', async () => {
    state.cancelPrint = true
    expect((await printTemporaryPayrollReport(request)).cancelled).toBe(true)
    expect(count('temporary_payroll_outputs')).toBe(0)
    state.cancelPrint = false
    state.failPrint = true
    await expect(printTemporaryPayrollReport(request)).rejects.toThrow('虚构打印失败')
    expect(count('temporary_payroll_outputs')).toBe(0)
    state.failPrint = false
    state.db!.prepare("UPDATE temporary_payroll_periods SET salary_payment_status='paid'").run()
    const printed = await printTemporaryPayrollReport({ ...request, printerName: 'FictionalPrinter' })
    expect(printed.cancelled).toBe(false)
    expect(printed.includeEmployer).toBe(false)
    expect(count('temporary_payroll_outputs')).toBe(1)
    expect(count('temporary_payroll_local_files')).toBe(0)
    expect(state.windows.at(-1)!.printOptions).toMatchObject({ silent: true, deviceName: 'FictionalPrinter', landscape: true, pageSize: 'A4' })
    expect(state.windows.at(-1)!.html).not.toContain('养老单位')
    const period = state.db!.prepare('SELECT status,salary_payment_status FROM temporary_payroll_periods').get()
    expect(period).toEqual({ status: 'draft', salary_payment_status: 'paid' })
    expect(state.windows.every((window) => window.destroyed && !existsSync(window.path))).toBe(true)
  })

  it('写文件失败或 DB 提交失败时清理本次文件及事务，不影响既有输出', async () => {
    const existing = await exportTemporaryPayrollReportExcel(request)
    const original = readFileSync(existing.filePath)
    state.failFileWrite = true
    await expect(exportTemporaryPayrollReportExcel(request)).rejects.toThrow('虚构写文件失败')
    state.failFileWrite = false
    state.failCommit = true
    await expect(exportTemporaryPayrollReportExcel(request)).rejects.toThrow('虚构提交失败')
    state.failCommit = false
    expect(count('temporary_payroll_outputs')).toBe(1)
    expect(count('temporary_payroll_local_files')).toBe(1)
    expect(readFileSync(existing.filePath)).toEqual(original)
    expect(readdirSync(state.root)).toEqual([basename(existing.filePath)])
  })

  it('补偿失败会同时报告原错误和保留文件路径，不吞掉清理错误', async () => {
    state.failCommit = true
    state.failFileCleanup = true
    let caught: unknown
    try { await exportTemporaryPayrollReportExcel(request) } catch (error) { caught = error }
    expect(caught).toBeInstanceOf(AggregateError)
    expect((caught as Error).message).toContain(state.root)
    expect((caught as AggregateError).errors.map((error) => String(error))).toEqual([
      'Error: 虚构提交失败', 'Error: 虚构清理失败'
    ])
    expect(count('temporary_payroll_outputs')).toBe(0)
    expect(readdirSync(state.root).filter((file) => file.endsWith('.xlsx'))).toHaveLength(1)
  })

  it('HTML 加载失败清理窗口和临时目录，不生成 PDF 记录', async () => {
    state.failLoad = true
    await expect(exportTemporaryPayrollReportPdf(request)).rejects.toThrow('虚构加载失败')
    expect(state.windows[0].destroyed).toBe(true)
    expect(readdirSync(state.root)).toEqual([])
    expect(count('temporary_payroll_outputs')).toBe(0)
  })

  it('从读取版本到 PDF 写出期间占有业务锁，并发台账保存被拒绝', async () => {
    let release!: () => void
    const started = new Promise<void>((resolve) => { state.pdfStarted = resolve })
    state.pdfWait = new Promise<void>((resolve) => { release = resolve })
    const running = exportTemporaryPayrollReportPdf(request)
    await started
    const fixture = temporaryPayrollOutputFixture()
    await expect(saveTemporaryPayrollLedger({ period: request.period, expectedVersion: 1, rows: fixture.rows, funding: fixture.funding }))
      .rejects.toThrow('导出临时工资 PDF')
    release()
    const result = await running
    expect(result.version).toBe(1)
    expect(count('temporary_payroll_periods')).toBe(1)
    expect(count('temporary_payroll_outputs')).toBe(1)
  })

  it('月份版本与布尔选项严格验证，不能用字符串 false 绕过当前版本守卫', async () => {
    await expect(getTemporaryPayrollReportHtml({ ...request, version: 0 })).rejects.toThrow('已保存')
    await expect(getTemporaryPayrollReportHtml({ ...request, period: '2026-13' })).rejects.toThrow('已保存')
    await expect(getTemporaryPayrollReportHtml({ ...request, requireCurrent: 'false' as never })).rejects.toThrow('选项无效')
    await expect(getTemporaryPayrollReportHtml({ ...request, version: 99 })).rejects.toThrow('不存在')
    expect(count('temporary_payroll_outputs')).toBe(0)
  })
})

// R-SCHOOLHIRE-ACTIONS-20261019
it('历史报表保留报账月与工资月，读取旧输出并隔离其他单位和不存在的本机路径', async () => {
  const output = await exportTemporaryPayrollReportExcel({ ...request, document: 'salary-sheet', reportPeriod: '2026-11' })
  const records = await listTemporaryPayrollOutputs()
  expect(records).toHaveLength(1)
  expect(records[0]).toMatchObject({ id: output.outputId, period: '2026-10', reportPeriod: '2026-11', document: 'salary-sheet', filePath: output.filePath })
  const actualFs = await vi.importActual<typeof import('node:fs')>('node:fs')
  actualFs.unlinkSync(output.filePath)
  expect((await listTemporaryPayrollOutputs())[0].filePath).toBe('')
  state.db!.exec("UPDATE temporary_payroll_periods SET unit_key='OTHER-UNIT'")
  expect(await listTemporaryPayrollOutputs()).toEqual([])
})

async function schoolHireSeed() {
  state.unitName = '沭阳塘沟高级中学'
  const fixture = temporaryPayrollOutputFixture()
  for (const row of fixture.rows) Object.assign(row.otherDeductions, { attendanceDeduction: 0, backDeduction: 0, otherDeduction: 0 })
  return saveTemporaryPayrollLedger({ period: fixture.period, expectedVersion: 0, rows: fixture.rows })
}
describe('R-SCHOOLHIRE-ACCOUNTING-20261019: 独立记账凭证与推送留痕', () => {
  it('R-COMBINED-20261020 读取登记凭证并导出合并页，编号2且金额一致，文件变化拦截', async () => {
    await schoolHireSeed()
    const generated = await generateTemporaryPayrollAccounting({ ...request, reportPeriod: '2026-11' })
    const bundle = await getTemporaryPayrollOutputBundle(generated.outputId)
    expect(bundle.accounting.rows.every(row => row[2] === '2')).toBe(true)
    expect(bundle.accounting.rows.reduce((sum, row) => sum + Number(row[5]) - Number(row[6]), 0)).toBeCloseTo(0, 2)
    expect(bundle.reimbursement.rows[0][0]).toBe('校聘工资')
    const exported = await exportCombinedPayrollReport({ schoolHireOutputId: generated.outputId, document: '凭证' })
    const rows = XLSX.utils.sheet_to_json(XLSX.readFile(exported.filePath).Sheets['凭证'], { header: 1, raw: true, defval: '' })
    expect(rows).toEqual([bundle.accounting.columns, ...bundle.accounting.rows])
    const fs = await vi.importActual<typeof import('node:fs')>('node:fs')
    fs.appendFileSync(generated.voucherFilePath, 'changed')
    await expect(getTemporaryPayrollOutputBundle(generated.outputId)).rejects.toThrow('变化')
  })
  it('R-COMBINED-20261020 删除整组历史输出保留工资和物理文件，推送或月结后阻止删除', async () => {
    await schoolHireSeed()
    const generated = await generateTemporaryPayrollAccounting({ ...request, reportPeriod: '2026-11' })
    const extra = await exportTemporaryPayrollReportExcel({ ...request, document: 'salary-sheet', reportPeriod: '2026-11' })
    const before = state.db!.prepare('SELECT * FROM temporary_payroll_records').all()
    state.db!.exec("UPDATE temporary_payroll_outputs SET voucher_json=json_set(voucher_json,'$.pushStatus','queued') WHERE id=" + generated.outputId)
    await expect(deleteTemporaryPayrollOutputs({ outputId: generated.outputId })).rejects.toThrow('不能直接删除')
    state.db!.exec("UPDATE temporary_payroll_outputs SET voucher_json=json_set(voucher_json,'$.pushStatus','pending')")
    const deleted = await deleteTemporaryPayrollOutputs({ outputId: generated.outputId })
    expect(deleted.deletedOutputIds.sort()).toEqual([generated.outputId, extra.outputId].sort())
    expect(count('temporary_payroll_outputs')).toBe(0)
    expect(state.db!.prepare('SELECT * FROM temporary_payroll_records').all()).toEqual(before)
    expect(existsSync(generated.voucherFilePath)).toBe(true)
    expect(existsSync(extra.filePath)).toBe(true)
    expect(state.db!.prepare("SELECT COUNT(*) n FROM record_change_logs WHERE table_name='temporary_payroll_outputs' AND action='delete'").get()!.n).toBe(2)
  })
  it('一次生成纸质报表及51列导入凭证，借贷平衡且重复生成复用结果', async () => {
    await schoolHireSeed()
    const result = await generateTemporaryPayrollAccounting({ ...request, reportPeriod: '2026-11' })
    const salary = XLSX.readFile(result.salaryFilePath)
    expect(salary.SheetNames).toEqual(['校聘工资表', '校聘工资报销凭证'])
    const voucher = XLSX.readFile(result.voucherFilePath)
    expect(voucher.SheetNames).toEqual(['凭证'])
    const entries = XLSX.utils.sheet_to_json<unknown[]>(voucher.Sheets['凭证'], { header: 1, raw: true })
    expect(entries[0]).toHaveLength(51)
    expect(entries[0][0]).toBe('凭证日期')
    expect(entries[1][0]).toBe('2026-11-30')
    expect(entries.slice(1).reduce((sum, row) => sum + Number(row[5] || 0) - Number(row[6] || 0), 0)).toBeCloseTo(0, 2)
    expect(entries.some(row => row[11] === '001030')).toBe(true)
    expect(entries.some(row => row[11] === '001031')).toBe(true)
    expect(entries.some(row => row[13] === '321322220000100002079' && row[25] === '2')).toBe(true)
    expect(await generateTemporaryPayrollAccounting({ ...request, reportPeriod: '2026-11' })).toEqual(result)
    const history = await listTemporaryPayrollOutputs()
    expect(history).toHaveLength(1)
    expect(history[0]).toMatchObject({ hasAccountingVoucher: true, pushStatus: 'pending', salaryFilePath: result.salaryFilePath, filePath: result.voucherFilePath })
  })
  it('独立尝试ID回写并拦截重复推送、过期输出和篡改文件', async () => {
    await schoolHireSeed()
    const result = await generateTemporaryPayrollAccounting({ ...request, reportPeriod: '2026-11' })
    const queued = await setTemporaryPayrollVoucherPush({ outputId: result.outputId, status: 'queued' })
    await expect(setTemporaryPayrollVoucherPush({ outputId: result.outputId, status: 'success', attemptId: 'wrong' })).rejects.toThrow('尝试')
    await setTemporaryPayrollVoucherPush({ outputId: result.outputId, status: 'success', attemptId: queued.attemptId })
    await expect(setTemporaryPayrollVoucherPush({ outputId: result.outputId, status: 'queued' })).rejects.toThrow('重复')
    expect((await listTemporaryPayrollOutputs())[0].pushStatus).toBe('success')
    const fs = await vi.importActual<typeof import('node:fs')>('node:fs')
    fs.appendFileSync(result.voucherFilePath, 'changed')
    await expect(setTemporaryPayrollVoucherPush({ outputId: result.outputId, status: 'queued', confirmRepeat: true })).rejects.toThrow('内容')
    state.db!.exec('UPDATE temporary_payroll_outputs SET outdated=1')
    await expect(setTemporaryPayrollVoucherPush({ outputId: result.outputId, status: 'queued', confirmRepeat: true })).rejects.toThrow('过期')
  })
  it('没有确认编码的单位不能套用，写入失败不留半套报账文件', async () => {
    await expect(generateTemporaryPayrollAccounting(request)).rejects.toThrow('编码')
    await schoolHireSeed()
    state.failCommit = true
    await expect(generateTemporaryPayrollAccounting(request)).rejects.toThrow('提交失败')
    expect(readdirSync(state.root)).toEqual([])
    expect(count('temporary_payroll_outputs')).toBe(0)
  })
})

it('R-SCHOOLHIRE-ACCOUNTING-20261019: 已推送后重建丢失文件仍保留成功标记，不能借重生成绕过重复确认', async () => {
  await schoolHireSeed()
  const first = await generateTemporaryPayrollAccounting(request)
  const queued = await setTemporaryPayrollVoucherPush({ outputId: first.outputId, status: 'queued' })
  await setTemporaryPayrollVoucherPush({ outputId: first.outputId, status: 'success', attemptId: queued.attemptId })
  const fs = await vi.importActual<typeof import('node:fs')>('node:fs')
  fs.unlinkSync(first.voucherFilePath)
  const rebuilt = await generateTemporaryPayrollAccounting(request)
  expect(rebuilt.outputId).not.toBe(first.outputId)
  const latest = (await listTemporaryPayrollOutputs()).find(row => row.id === rebuilt.outputId)
  expect(latest?.pushStatus).toBe('success')
  expect(latest?.pushAttempts).toHaveLength(1)
  expect(latest?.pushAttempts?.[0]).toMatchObject({ attemptId: queued.attemptId, status: 'success', outputId: first.outputId })
  await expect(setTemporaryPayrollVoucherPush({ outputId: rebuilt.outputId, status: 'queued' })).rejects.toThrow('重复')
})

describe('第一批回归（02、06）：校聘凭证状态保留、双文件摘要校验与事务外计算', () => {
  it('02: unknown 待核实状态在凭证或报表缺失/篡改重建后完整保留，需人工核实确认成功或授权重推', async () => {
    await schoolHireSeed()
    const first = await generateTemporaryPayrollAccounting({ ...request, reportPeriod: '2026-11' })
    const queued = await setTemporaryPayrollVoucherPush({ outputId: first.outputId, status: 'queued' })
    await setTemporaryPayrollVoucherPush({ outputId: first.outputId, status: 'unknown', attemptId: queued.attemptId, error: '门户上传超时' })

    const fs = await vi.importActual<typeof import('node:fs')>('node:fs')
    fs.appendFileSync(first.salaryFilePath, 'tampered-salary')
    const rebuilt = await generateTemporaryPayrollAccounting({ ...request, reportPeriod: '2026-11' })
    expect(rebuilt.outputId).not.toBe(first.outputId)
    expect(existsSync(first.salaryFilePath)).toBe(true)
    expect(existsSync(first.voucherFilePath)).toBe(true)

    const outputs = await listTemporaryPayrollOutputs()
    expect(outputs).toHaveLength(2)
    const latest = outputs.find(row => row.id === rebuilt.outputId)!
    expect(latest.pushStatus).toBe('unknown')
    expect(latest.pushError).toContain('门户上传超时')
    expect(latest.pushAttempts).toHaveLength(1)
    expect(latest.pushAttempts?.[0]).toMatchObject({ attemptId: queued.attemptId, status: 'unknown', error: '门户上传超时' })

    // 未经明确授权不能直接重推
    await expect(setTemporaryPayrollVoucherPush({ outputId: rebuilt.outputId, status: 'queued' })).rejects.toThrow('待人工核实')

    // 确认门户已生成可直接登记成功，且保留原 unknown 尝试历史
    await setTemporaryPayrollVoucherPush({ outputId: rebuilt.outputId, status: 'success', confirmRepeat: true })
    const afterConfirm = (await listTemporaryPayrollOutputs()).find(row => row.id === rebuilt.outputId)!
    expect(afterConfirm.pushStatus).toBe('success')
    expect(afterConfirm.pushError).toBeUndefined()
    expect(afterConfirm.pushAttempts).toHaveLength(2)
    expect(afterConfirm.pushAttempts?.[0].status).toBe('unknown')
    expect(afterConfirm.pushAttempts?.[1]).toMatchObject({ status: 'success', confirmedManual: true })
  })

  it('02: unknown 重建后经明确授权可重推；failed 明确失败重建保留失败原因与尝试历史', async () => {
    await schoolHireSeed()
    const first = await generateTemporaryPayrollAccounting({ ...request, reportPeriod: '2026-11' })
    const q1 = await setTemporaryPayrollVoucherPush({ outputId: first.outputId, status: 'queued' })
    await setTemporaryPayrollVoucherPush({ outputId: first.outputId, status: 'failed', attemptId: q1.attemptId, error: '凭证借贷不平' })

    const fs = await vi.importActual<typeof import('node:fs')>('node:fs')
    fs.unlinkSync(first.salaryFilePath)
    const rebuiltAfterFailed = await generateTemporaryPayrollAccounting({ ...request, reportPeriod: '2026-11' })
    expect(rebuiltAfterFailed.outputId).not.toBe(first.outputId)
    const failedRow = (await listTemporaryPayrollOutputs()).find(row => row.id === rebuiltAfterFailed.outputId)!
    expect(failedRow.pushStatus).toBe('failed')
    expect(failedRow.pushError).toBe('凭证借贷不平')
    expect(failedRow.pushAttempts).toHaveLength(1)
    expect(failedRow.pushAttempts?.[0]).toMatchObject({ attemptId: q1.attemptId, status: 'failed', error: '凭证借贷不平' })

    // 失败后重推进入 unknown，再重建并经明确授权重推
    const q2 = await setTemporaryPayrollVoucherPush({ outputId: rebuiltAfterFailed.outputId, status: 'queued' })
    await setTemporaryPayrollVoucherPush({ outputId: rebuiltAfterFailed.outputId, status: 'unknown', attemptId: q2.attemptId, error: '网络中断' })
    fs.appendFileSync(rebuiltAfterFailed.voucherFilePath, 'tampered-voucher')
    const rebuiltAfterUnknown = await generateTemporaryPayrollAccounting({ ...request, reportPeriod: '2026-11' })
    const q3 = await setTemporaryPayrollVoucherPush({ outputId: rebuiltAfterUnknown.outputId, status: 'queued', confirmRepeat: true })
    expect(q3.attemptId).not.toBe(q2.attemptId)
    await setTemporaryPayrollVoucherPush({ outputId: rebuiltAfterUnknown.outputId, status: 'success', attemptId: q3.attemptId })
    const finalRow = (await listTemporaryPayrollOutputs()).find(row => row.id === rebuiltAfterUnknown.outputId)!
    expect(finalRow.pushStatus).toBe('success')
    expect(finalRow.pushAttempts?.map(a => a.status)).toEqual(['failed', 'unknown', 'success'])
  })

  it('02: queued 推送中禁止重建和绕过原任务；模拟重启后自动恢复为 unknown 且保留历史', async () => {
    await schoolHireSeed()
    const first = await generateTemporaryPayrollAccounting({ ...request, reportPeriod: '2026-11' })
    const queued = await setTemporaryPayrollVoucherPush({ outputId: first.outputId, status: 'queued' })

    // 推送中即使文件被删除也不允许重建或用新任务绕过
    const fs = await vi.importActual<typeof import('node:fs')>('node:fs')
    fs.unlinkSync(first.salaryFilePath)
    await expect(generateTemporaryPayrollAccounting({ ...request, reportPeriod: '2026-11' })).rejects.toThrow('正在推送')
    await expect(setTemporaryPayrollVoucherPush({ outputId: first.outputId, status: 'queued' })).rejects.toThrow('正在推送')

    // 模拟程序重启：queued 恢复为 unknown 待人工核实
    const recovered = await recoverInterruptedTemporaryPayrollVoucherPushes(state.db as never)
    expect(recovered).toBe(1)
    const afterRestart = (await listTemporaryPayrollOutputs()).find(row => row.id === first.outputId)!
    expect(afterRestart.pushStatus).toBe('unknown')
    expect(afterRestart.pushError).toContain('程序重启')
    expect(afterRestart.pushAttempts?.[0]).toMatchObject({ attemptId: queued.attemptId, status: 'unknown', recoveredFromRestart: true })

    // 重启后因文件缺失重建，依然保留 unknown 待核实状态
    const rebuilt = await generateTemporaryPayrollAccounting({ ...request, reportPeriod: '2026-11' })
    const latest = (await listTemporaryPayrollOutputs()).find(row => row.id === rebuilt.outputId)!
    expect(latest.pushStatus).toBe('unknown')
    expect(latest.pushAttempts?.[0].recoveredFromRestart).toBe(true)
    await expect(setTemporaryPayrollVoucherPush({ outputId: rebuilt.outputId, status: 'queued' })).rejects.toThrow('待人工核实')
  })

  it('06: 报表与凭证分别保存与核验 SHA-256，兼容历史输出缺少 salaryFileHash 的情形', async () => {
    await schoolHireSeed()
    const first = await generateTemporaryPayrollAccounting({ ...request, reportPeriod: '2026-11' })
    const savedRow = state.db!.prepare('SELECT voucher_json FROM temporary_payroll_outputs WHERE id=?').get(first.outputId) as { voucher_json: string }
    const savedMeta = JSON.parse(savedRow.voucher_json)
    expect(savedMeta.voucherFileHash).toMatch(/^[a-f0-9]{64}$/)
    expect(savedMeta.fileHash).toBe(savedMeta.voucherFileHash)
    expect(savedMeta.salaryFileHash).toMatch(/^[a-f0-9]{64}$/)

    // 模拟历史旧输出缺少 salaryFileHash 且曾推送失败：不盲目复用，重建双摘要新套并保留旧件与失败历史
    const legacyMeta = { accounting: true, numberingVersion: 2, pushStatus: 'failed', lastError: '历史失败说明', fileHash: savedMeta.fileHash }
    state.db!.prepare('UPDATE temporary_payroll_outputs SET voucher_json=? WHERE id=?').run(JSON.stringify(legacyMeta), first.outputId)
    const upgraded = await generateTemporaryPayrollAccounting({ ...request, reportPeriod: '2026-11' })
    expect(upgraded.outputId).not.toBe(first.outputId)
    expect(existsSync(first.salaryFilePath)).toBe(true)
    expect(existsSync(first.voucherFilePath)).toBe(true)
    const upgradedMeta = JSON.parse((state.db!.prepare('SELECT voucher_json FROM temporary_payroll_outputs WHERE id=?').get(upgraded.outputId) as { voucher_json: string }).voucher_json)
    expect(upgradedMeta.salaryFileHash).toMatch(/^[a-f0-9]{64}$/)
    expect(upgradedMeta.voucherFileHash).toMatch(/^[a-f0-9]{64}$/)
    expect(upgradedMeta.pushStatus).toBe('failed')
    expect(upgradedMeta.lastError).toBe('历史失败说明')
    expect(upgradedMeta.pushAttempts).toHaveLength(1)
  })

  it('06: 文件摘要严格在写事务外计算，落库前复核当前工资版本变化则回滚并清理新文件', async () => {
    await schoolHireSeed()
    state.readFileSyncInsideTx = 0
    const first = await generateTemporaryPayrollAccounting({ ...request, reportPeriod: '2026-11' })
    expect(state.readFileSyncInsideTx).toBe(0)

    // 模拟在落库 BEGIN IMMEDIATE 瞬间，当前工资期间版本已被置为非当前版本
    const fs = await vi.importActual<typeof import('node:fs')>('node:fs')
    fs.unlinkSync(first.salaryFilePath)
    state.onBeginImmediate = () => {
      state.db!.prepare("UPDATE temporary_payroll_periods SET is_current=0 WHERE year=2026 AND month=10 AND import_version=1").run()
      state.onBeginImmediate = undefined
    }
    await expect(generateTemporaryPayrollAccounting({ ...request, reportPeriod: '2026-11' })).rejects.toThrow('新版本')
    expect(state.readFileSyncInsideTx).toBe(0)
    // 仅保留旧输出记录和旧凭证文件，本次新建文件已清理
    expect(count('temporary_payroll_outputs')).toBe(1)
    expect(readdirSync(state.root)).toEqual([basename(first.voucherFilePath)])
  })

  it('发版复核P0: 重建后旧输出A失去推送资格，B在queued/unknown/success下均禁止经A重复入队；不同报账期保持独立', async () => {
    await schoolHireSeed()
    const fs = await vi.importActual<typeof import('node:fs')>('node:fs')

    // 1) 生成 A，仅篡改工资报表（保留完好凭证），再重建生成 B
    const a = await generateTemporaryPayrollAccounting({ ...request, reportPeriod: '2026-11' })
    fs.appendFileSync(a.salaryFilePath, 'salary-tampered')
    const b = await generateTemporaryPayrollAccounting({ ...request, reportPeriod: '2026-11' })
    expect(b.outputId).not.toBe(a.outputId)

    // 旧输出 A 已被标为 outdated=1，无法绕过 B 直接入队（反向对照同样拦截）
    await expect(setTemporaryPayrollVoucherPush({ outputId: a.outputId, status: 'queued' })).rejects.toThrow('已过期')

    // 2) B 处于 queued / unknown / success 时，旧 ID A 均被拒绝
    const qb = await setTemporaryPayrollVoucherPush({ outputId: b.outputId, status: 'queued' })
    await expect(setTemporaryPayrollVoucherPush({ outputId: a.outputId, status: 'queued' })).rejects.toThrow('已过期')

    await setTemporaryPayrollVoucherPush({ outputId: b.outputId, status: 'unknown', attemptId: qb.attemptId, error: '超时' })
    await expect(setTemporaryPayrollVoucherPush({ outputId: a.outputId, status: 'queued' })).rejects.toThrow('已过期')
    await expect(setTemporaryPayrollVoucherPush({ outputId: a.outputId, status: 'success', confirmRepeat: true })).rejects.toThrow('替代')

    await setTemporaryPayrollVoucherPush({ outputId: b.outputId, status: 'success', confirmRepeat: true })
    await expect(setTemporaryPayrollVoucherPush({ outputId: a.outputId, status: 'queued' })).rejects.toThrow('已过期')

    // 3) 即使数据库中人为把旧记录 outdated 改回 0，按业务身份仍只允许最新输出且拦截同组已有 success
    state.db!.prepare('UPDATE temporary_payroll_outputs SET outdated=0 WHERE id=?').run(a.outputId)
    await expect(setTemporaryPayrollVoucherPush({ outputId: a.outputId, status: 'queued' })).rejects.toThrow('替代')

    // 4) 不同报账期（2026-12）仍可合法独立生成并入队，不受 2026-11 已成功状态拦截
    const dec = await generateTemporaryPayrollAccounting({ ...request, reportPeriod: '2026-12' })
    const qDec = await setTemporaryPayrollVoucherPush({ outputId: dec.outputId, status: 'queued' })
    expect(qDec.attemptId).toBeTruthy()
  })

  it('发版复核P1: 旧A为unknown或success时重建B失败后，界面可识别同组历史风险并按风险明确确认重试，未确认仍被服务端拦截', async () => {
    const { resolveSchoolHirePushConfirmPlan } = await import('../../src/shared/temporaryPayrollReport')
    await schoolHireSeed()
    const fs = await vi.importActual<typeof import('node:fs')>('node:fs')

    for (const [idx, priorStatus] of (['unknown', 'success'] as const).entries()) {
      const reportPeriod = idx === 0 ? '2026-11' : '2026-12'
      // 1) 生成 A 并推进到 unknown / success
      const a = await generateTemporaryPayrollAccounting({ ...request, reportPeriod })
      const qa = await setTemporaryPayrollVoucherPush({ outputId: a.outputId, status: 'queued' })
      await setTemporaryPayrollVoucherPush({
        outputId: a.outputId,
        status: priorStatus,
        attemptId: qa.attemptId,
        ...(priorStatus === 'unknown' ? { error: '网络超时' } : {})
      })

      // 2) 损坏 A 的工资报表，重建 B
      fs.appendFileSync(a.salaryFilePath, 'salary-tampered')
      const b = await generateTemporaryPayrollAccounting({ ...request, reportPeriod })
      expect(b.outputId).not.toBe(a.outputId)

      // 3) 首次以明确确认发起 B 推送，但结果记录为 failed
      const qb1 = await setTemporaryPayrollVoucherPush({ outputId: b.outputId, status: 'queued', confirmRepeat: true })
      await setTemporaryPayrollVoucherPush({ outputId: b.outputId, status: 'failed', attemptId: qb1.attemptId, error: '门户校验失败' })

      // 4) 列表能向界面透出同组历史风险，且确认方案给出风险提示并置 confirmRepeat=true
      const outputs = await listTemporaryPayrollOutputs()
      const bItem = outputs.find((item) => item.id === b.outputId)!
      expect(bItem.pushStatus).toBe('failed')
      expect(bItem.groupPushRiskStatus).toBe(priorStatus)
      expect(bItem.groupPushRiskOutputId).toBe(a.outputId)

      const plan = resolveSchoolHirePushConfirmPlan(bItem)
      expect(plan.confirmRepeat).toBe(true)
      expect(plan.message).toContain(priorStatus === 'unknown' ? '待人工核实' : '已成功推送')

      // 5) 未确认（confirmRepeat=false）仍被服务端严格拦截
      await expect(setTemporaryPayrollVoucherPush({ outputId: b.outputId, status: 'queued', confirmRepeat: false }))
        .rejects.toThrow(priorStatus === 'unknown' ? '待人工核实' : '已推送')

      // 6) 经界面风险确认（confirmRepeat=true）后可顺利重试入队
      const qb2 = await setTemporaryPayrollVoucherPush({ outputId: b.outputId, status: 'queued', confirmRepeat: plan.confirmRepeat })
      expect(qb2.attemptId).toBeTruthy()
      await setTemporaryPayrollVoucherPush({ outputId: b.outputId, status: 'failed', attemptId: qb2.attemptId, error: '清理测试态' })
    }

    // 7) 无同组历史风险的普通失败重试仍保持 confirmRepeat=false，不无条件放宽
    const normalPlan = resolveSchoolHirePushConfirmPlan({
      period: '2026-10',
      version: 1,
      pushStatus: 'failed',
      pushError: '网络抖动'
    })
    expect(normalPlan.confirmRepeat).toBe(false)
  })
})
