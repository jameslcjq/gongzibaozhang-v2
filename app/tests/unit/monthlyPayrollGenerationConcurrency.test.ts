// This fixture isolates concurrent edits; personnel scope is covered with real declaration parsing separately.
vi.mock(import('../../src/main/services/temporary-payroll/temporaryStaffOutputScope'), async (importOriginal) => ({
  ...await importOriginal(),
  assertPayrollOutputPersonnelScope: async (_period: string, _path: string, tax?: { schoolHireTax?: number }) => {
    if (state.mixed && tax) tax.schoolHireTax = 3
    return undefined
  }
}))
import { DatabaseSync } from 'node:sqlite'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { integratedActiveInsuranceFields, integratedActivePayFields } from '../../src/main/services/monthly-payroll/integratedPayrollRules'

const state = vi.hoisted(() => ({
  db: undefined as DatabaseSync | undefined,
  root: '', columns: [] as string[], mixed: false, arrears: 0,
  printStarted: undefined as (() => void) | undefined,
  printWait: undefined as Promise<void> | undefined
}))
vi.mock('electron', () => ({ app: { isPackaged: false, getPath: () => '', getName: () => 'test' }, dialog: {} }))
vi.mock('../../src/main/db/connection', () => ({
  getDatabase: async () => state.db,
  all: async (_db: unknown, sql: string, params: unknown[] = []) => state.db!.prepare(sql).all(...params as []),
  get: async (_db: unknown, sql: string, params: unknown[] = []) => state.db!.prepare(sql).get(...params as []),
  run: async (_db: unknown, sql: string, params: unknown[] = []) => { state.db!.prepare(sql).run(...params as []) },
  runWithLastId: async (_db: unknown, sql: string, params: unknown[] = []) => {
    const result = state.db!.prepare(sql).run(...params as [])
    return { lastId: Number(result.lastInsertRowid), changes: result.changes }
  },
  refreshAllPersonnelStatuses: async () => undefined
}))
vi.mock('../../src/main/db/schema', () => ({
  quoteIdentifier: (name: string) => `"${name}"`,
  getWorksheetLocalColumns: () => state.columns.map(name => ({ columnName: name, field: { name, type: 'number' } }))
}))
vi.mock('../../src/main/services/worksheetTable', () => ({
  getWorksheetByName: (name: string) => ({ name }),
  tableNameOf: (sheet: { name: string }) => `"${sheet.name}"`,
  findColumnByName: (_sheet: unknown, name: string) => name
}))
vi.mock('../../src/main/services/unitSettings', () => ({
  readUnitSettings: async () => ({ unitImportCode: 'fictional', unitFullName: state.mixed ? '沭阳塘沟高级中学' : '虚构学校' })
}))
vi.mock('../../src/main/config/paths', () => ({
  getMonthlyPayrollTempPath: () => join(state.root, 'generated'),
  getSalaryPeriodOutputPath: (...parts: Array<string | number>) => join(state.root, 'archive', ...parts.map(String)),
  getDataPath: (...parts: string[]) => join(state.root, ...parts)
}))
vi.mock('../../src/main/services/mainLog', () => ({ appendMainLog: () => undefined }))
vi.mock('../../src/main/services/printSettings', () => ({ readMonthlyPayrollPrintSettings: async () => ({ salaryPaper: 'A4' }) }))
vi.mock('../../src/main/services/monthly-payroll/salaryPrintPageCache', () => ({
  getCachedSalaryPrintSummary: async () => {
    state.printStarted?.()
    await state.printWait
    return { items: [] }
  }
}))
vi.mock('../../src/main/services/monthly-payroll/salaryHtmlPrintService', () => ({ countReportSheetPrintPages: async () => 1 }))
vi.mock('../../src/main/services/monthly-payroll/monthlyPayrollSources', () => ({ registerMonthlyPayrollSources: async () => undefined }))
vi.mock('../../src/main/services/monthly-payroll/monthlyPayrollParsers', () => ({
  parseSocialSecurityWorkbook: async () => state.mixed
    ? { arrearsImportItems: [['校聘补缴养老保险（个人）', state.arrears]], byItem: { '企业养老保险个人': 5, '企业养老保险单位': 10 }, rowCount: 2, periods: [{ startMonth: '2026-10', endMonth: '2026-10', rowCount: 2 }], schoolHire: { byItem: { '企业养老保险个人': 5, '企业养老保险单位': 10 }, regularByItem: {}, personal: 5, employer: 10, tax: 3 } }
    : { byItem: {}, rowCount: 0, periods: [{ startMonth: '2026-10', endMonth: '2026-10', rowCount: 1 }] },
  parseTaxWorkbook: async () => ({ totalTax: 5, rows: [{ idCard: 'ACTIVE-001', name: '虚构在职', taxAmount: 2, rowNumber: 2 }, { idCard: 'SCHOOL-001', name: '虚构校聘', taxAmount: 3, rowNumber: 3 }], missingIdCards: [], periods: [{ startMonth: '2026-09', endMonth: '2026-09', rowCount: 2 }] })
}))
vi.mock('../../src/main/services/monthly-payroll/activeSalaryChangeFile', () => ({
  buildActiveSalaryChangeFile: async () => ({ workbookSheets: [], warnings: [] })
}))
vi.mock('../../src/main/services/monthly-payroll/retireeHousingChangeFile', () => ({
  buildRetireeHousingChangeFile: async () => ({ workbookSheets: [], warnings: [] })
}))
vi.mock('../../src/main/services/monthly-payroll/retireePushReminder', () => ({ previousRetireePushReminder: async () => [] }))

import { generateMonthlyPayrollReportView, generateMonthlyPayrollReports } from '../../src/main/services/monthly-payroll/monthlyPayroll'
import { archiveMonthlyPayrollRun, ensureMonthlyPayrollImportFiles } from '../../src/main/services/monthly-payroll/monthlyPayrollRuns'
import { withBusinessOperation } from '../../src/main/services/businessOperationGate'
import { withSyncBusy } from '../../src/main/services/sync/syncBusy'

const input = () => ({ year: 2026, month: 10, dataSourceMode: 'integrated' as const, socialSecurityWorkbookPath: join(state.root, 'social.xlsx') })
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-10-17T10:00:00Z'))
  state.root = mkdtempSync(join(tmpdir(), 'payroll-generation-concurrency-'))
  state.db = new DatabaseSync(':memory:')
  state.printStarted = undefined; state.printWait = undefined
  state.arrears = 0
  state.mixed = false
  state.columns = [...new Set(['业务年度', '月份', '姓名', '证件号码', '工资类别名称', '工资批次编码',
    '补扣工资', '当月个人所得税', '应发工资', '应发工资小计', '代扣工资', '代扣合计', '实发合计',
    ...integratedActivePayFields, ...integratedActiveInsuranceFields])]
  const amountColumns = ['active_count', 'survivor_count', 'retired_housing_count', 'salary_total', 'withholding_total',
    'tax_total', 'actual_pay', 'active_actual_pay', 'survivor_actual_pay', 'retired_housing_actual_pay', 'retired_housing']
  const textColumns = ['source_salary_path', 'source_social_path', 'source_tax_path', 'insurance_import_path', 'voucher_import_path',
    'salary_import_path', 'payroll_backpay_path', 'retired_salary_import_path', 'retired_backpay_path', 'report_fingerprint',
    'salary_tables_fingerprint', 'tax_field', 'data_source_mode', 'report_snapshot', 'quota_match_local_summary',
    'archived_at', 'archive_dir', 'archive_manifest', 'outdated_at', 'outdated_reason', 'insurance_push_status',
    'voucher_push_status', 'salary_push_status', 'push_file_results']
  state.db.exec(`
    CREATE TABLE app_settings (key TEXT PRIMARY KEY, value TEXT, updated_at TEXT);
    CREATE TABLE monthly_payroll_identity_aliases (worksheet_name TEXT, source_id_card TEXT, target_id_card TEXT);
    CREATE TABLE monthly_payroll_runs (id INTEGER PRIMARY KEY, year INTEGER, month INTEGER, unit_full_name TEXT,
      ${amountColumns.map(name => name + ' REAL DEFAULT 0').join(',')}, ${textColumns.map(name => name + ' TEXT').join(',')},
      is_outdated INTEGER DEFAULT 0, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE operation_batches (id INTEGER PRIMARY KEY, kind TEXT, target_type TEXT, target_name TEXT, reason TEXT, meta_json TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE record_change_logs (id INTEGER PRIMARY KEY, batch_id INTEGER, table_name TEXT, worksheet_name TEXT, record_id INTEGER, action TEXT, before_values TEXT, after_values TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE file_operation_logs (id INTEGER PRIMARY KEY, batch_id INTEGER, action TEXT, file_path TEXT, target_path TEXT, file_label TEXT, existed INTEGER, file_size INTEGER, sha256 TEXT, error TEXT);
  `)
  state.db.prepare('INSERT INTO app_settings (key,value) VALUES (?,?)').run('monthly-payroll', JSON.stringify({ dataSourceMode: 'integrated', taxField: '补扣工资' }))
  for (const name of ['在职工资', '退休工资', '其他工资']) {
    state.db.exec(`CREATE TABLE "${name}" (id INTEGER PRIMARY KEY, ${state.columns.map(column => '"' + column + '" TEXT').join(',')}, md_updated_at TEXT)`)
  }
  state.db.exec(`INSERT INTO "在职工资" (id,"业务年度","月份","姓名","证件号码","工资类别名称","工资批次编码","岗位工资")
    VALUES (1,2026,10,'虚构在职','ACTIVE-001','002事业','001',1000);
    INSERT INTO "退休工资" (id,"业务年度","月份","姓名","证件号码","工资类别名称","工资批次编码","住房补贴")
    VALUES (1,2026,10,'虚构退休','RETIRED-001','006事业退休','001',100);`)
  writeFileSync(join(state.root, 'social.xlsx'), 'fictional social source')
  writeFileSync(join(state.root, 'tax.xlsx'), 'fictional tax source')
})
afterEach(() => {
  state.db?.close()
  rmSync(state.root, { recursive: true, force: true })
  vi.useRealTimers()
})

it('R-GZ-20261017-04: the real workflow keeps the salary snapshot stable across asynchronous printing and first month close', async () => {
  const reviewed = await generateMonthlyPayrollReports({ monthlyPayroll: input() })
  expect(reviewed.payrollWriteReview?.rows.some(row => row.fieldName === '实发合计')).toBe(true)
  expect(state.db!.prepare('SELECT COUNT(*) AS n FROM monthly_payroll_runs').get()!.n).toBe(0)
  const confirmedInput = { ...input(), payrollReviewToken: reviewed.payrollWriteReview!.token }
  let release!: () => void
  const paused = new Promise<void>(resolve => { state.printStarted = resolve })
  state.printWait = new Promise<void>(resolve => { release = resolve })
  // IPC uses withBusinessOperation and appApi uses withSyncBusy before the workflow registry calls this service.
  const generating = withBusinessOperation(() => withSyncBusy('工资生成', () => generateMonthlyPayrollReports({ monthlyPayroll: confirmedInput })))
  await Promise.race([paused, generating.then(result => { throw new Error([...result.messages, ...result.warnings].join('；')) })])
  const edit = await withBusinessOperation(async () => {
    state.db!.exec('UPDATE "退休工资" SET "住房补贴"=200 WHERE id=1')
    state.db!.exec('UPDATE monthly_payroll_runs SET is_outdated=1 WHERE archived_at IS NULL')
    return 'edited'
  }).then(value => value, error => error as Error)
  release()
  const result = await generating

  expect(edit).toBeInstanceOf(Error)
  expect((edit as Error).message).toContain('生成工资报表')
  expect(result.ok).toBe(true)
  const run = state.db!.prepare('SELECT * FROM monthly_payroll_runs').get()!
  expect(run.is_outdated).toBe(0)
  expect(run.retired_housing).toBe(100)
  const rebuilt = await ensureMonthlyPayrollImportFiles(Number(run.id))
  expect(rebuilt.insuranceImportPath && existsSync(rebuilt.insuranceImportPath)).toBe(true)
  await archiveMonthlyPayrollRun(Number(run.id))
  const history = state.db!.prepare("SELECT values_json FROM history_salary_records WHERE salary_type_id='local-retired'").get()!
  expect(Number(JSON.parse(String(history.values_json))['住房补贴'])).toBe(100)
  expect(Number(state.db!.prepare('SELECT "月份" AS month FROM "退休工资"').get()!.month)).toBe(11)
})

it('R-GZ-20261017-04: generation refuses an already-running edit and releases its operation after failure', async () => {
  let release!: () => void
  const editing = withBusinessOperation(() => new Promise<void>(resolve => { release = resolve }))
  let error: unknown
  try { await generateMonthlyPayrollReportView(input()) } catch (caught) { error = caught }
  finally { release(); await editing }
  expect(error).toBeInstanceOf(Error)
  expect((error as Error).message).toContain('其他业务操作')
  expect(state.db!.prepare('SELECT COUNT(*) AS n FROM monthly_payroll_runs').get()!.n).toBe(0)
  await expect(withBusinessOperation(async () => 'available')).resolves.toBe('available')
  await expect(generateMonthlyPayrollReportView({ ...input(), month: 9 })).rejects.toThrow('当月业务')
  await expect(withBusinessOperation(async () => 'available')).resolves.toBe('available')
})

it('R-GZ-20261019-SCOPE: complete generation keeps school tax out of salary and reconciles combined payments with separate school lines', async () => {
  state.mixed = true
  const request = { ...input(), taxWorkbookPath: join(state.root, 'tax.xlsx') }
  const preview = await generateMonthlyPayrollReports({ monthlyPayroll: request })
  expect(preview.payrollWriteReview).toBeDefined()
  const result = await generateMonthlyPayrollReports({ monthlyPayroll: { ...request, payrollReviewToken: preview.payrollWriteReview!.token } })
  expect(result.ok, JSON.stringify(result)).toBe(true)
  const run = state.db!.prepare('SELECT report_snapshot FROM monthly_payroll_runs').get()!
  const report = JSON.parse(String(run.report_snapshot))
  const payment = report.sheets.find((s: { name: string }) => s.name === '保险导入')
  expect(payment.rows.reduce((sum: number, row: unknown[]) => sum + Number(row[5]), 0)).toBe(20)
  expect(payment.rows.filter((row: unknown[]) => String(row[4]).includes('校聘')).reduce((sum: number, row: unknown[]) => sum + Number(row[5]), 0)).toBe(18)
  expect(payment.rows.filter((row: unknown[]) => String(row[4]).includes('校聘')).every((row: unknown[]) => row[2] === '30199')).toBe(true)
  expect(Number(state.db!.prepare('SELECT "补扣工资" AS tax FROM "在职工资"').get()!.tax)).toBe(2)
  const voucher = report.sheets.find((s: { name: string }) => s.name === '凭证')
  expect(voucher.rows.find((row: unknown[]) => row[3] === '410102')?.[6]).toBe(18)
})

it('R-GZ-20261019-SCOPE: social-only generation uses the same separated payment amounts', async () => {
  state.mixed = true
  const request = { ...input(), processScope: 'social' as const, taxWorkbookPath: join(state.root, 'tax.xlsx') }
  const preview = await generateMonthlyPayrollReports({ monthlyPayroll: request })
  const result = await generateMonthlyPayrollReports({ monthlyPayroll: { ...request, payrollReviewToken: preview.payrollWriteReview!.token } })
  expect(result.ok, JSON.stringify(result)).toBe(true)
  const run = state.db!.prepare('SELECT report_snapshot FROM monthly_payroll_runs').get()!
  const report = JSON.parse(String(run.report_snapshot))
  const payment = report.sheets.find((s: { name: string }) => s.name === '保险导入')
  expect(payment.rows.reduce((sum: number, row: unknown[]) => sum + Number(row[5]), 0)).toBe(20)
  expect(report.sheets.find((s: { name: string }) => s.name === '报销凭证').rows[0][4]).toBe(20)
})

it.each(['full', 'social'] as const)('includes arrears once in the current %s insurance import', async (scope) => {
  state.mixed = true
  state.arrears = 7.25
  const request = { ...input(), ...(scope === 'social' ? { processScope: scope } : {}), taxWorkbookPath: join(state.root, 'tax.xlsx') }
  const preview = await generateMonthlyPayrollReports({ monthlyPayroll: request })
  const result = await generateMonthlyPayrollReports({ monthlyPayroll: { ...request, payrollReviewToken: preview.payrollWriteReview!.token } })
  expect(result.ok, JSON.stringify(result)).toBe(true)
  const run = state.db!.prepare('SELECT report_snapshot FROM monthly_payroll_runs').get()!
  const sheets = JSON.parse(String(run.report_snapshot)).sheets
  const rows: unknown[][] = sheets.find((sheet: { name: string }) => sheet.name === '保险导入').rows
  expect(rows.reduce((total, row) => total + Number(row[5]), 0)).toBe(27.25)
  expect(rows.filter(row => row[2] === '30199').reduce((total, row) => total + Number(row[5]), 0)).toBe(25.25)
})
