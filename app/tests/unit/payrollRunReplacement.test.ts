import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import * as fsp from 'node:fs/promises'
vi.mock('node:fs/promises', async (original) => ({ ...await original<typeof import('node:fs/promises')>() }))
const state = vi.hoisted(() => ({ db: null as any }))
vi.mock('electron', () => ({ app: { isPackaged: true, getName: () => 'test', getPath: () => '/tmp', getVersion: () => 'test' } }))
vi.mock('../../src/main/db/connection', () => ({
  getDatabase: async () => state.db,
  all: async (_db: unknown, sql: string, params: any[] = []) => state.db.prepare(sql).all(...params),
  run: async (_db: unknown, sql: string, params: any[] = []) => state.db.prepare(sql).run(...params)
}))
vi.mock('../../src/main/services/operationLog', () => ({ createOperationBatch: async () => 1, logFileOperation: async () => {} }))
vi.mock('../../src/main/services/mainLog', () => ({ appendMainLog: vi.fn() }))
import { persistMonthlyPayrollRun } from '../../src/main/services/monthly-payroll/monthlyPayrollRuns'
let root: string
let oldFile: string
let newFile: string
const payload = () => ({ year: 2026, month: 10, unitFullName: '虚构测试单位', activeCount: 1, survivorCount: 0, retiredHousingCount: 0,
  salaryTotal: 100, withholdingTotal: 0, taxTotal: 0, actualPay: 100, activeActualPay: 100, survivorActualPay: 0,
  retiredHousingActualPay: 0, retiredHousing: 0, sourceSalaryPath: null, sourceSocialPath: null, sourceTaxPath: null,
  insuranceImportPath: null, voucherImportPath: null, salaryImportPath: newFile, payrollBackpayPath: null,
  retiredSalaryImportPath: null, retiredBackpayPath: null, reportFingerprint: 'new-report', taxField: null,
  dataSourceMode: 'salary-workbook', reportSnapshot: null, quotaMatchLocalSummary: null })
const old = () => state.db.prepare('SELECT * FROM monthly_payroll_runs WHERE id=1').get()
beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'payroll-replace-test-'))
  oldFile = path.join(root, 'old.xlsx'); newFile = path.join(root, 'new.xlsx')
  fs.writeFileSync(oldFile, 'fictional old output'); fs.writeFileSync(newFile, 'fictional new output')
  state.db = new DatabaseSync(':memory:')
  state.db.exec(`CREATE TABLE monthly_payroll_runs (id INTEGER PRIMARY KEY AUTOINCREMENT,
    year INTEGER, month INTEGER, unit_full_name TEXT, active_count INTEGER, survivor_count INTEGER, retired_housing_count INTEGER,
    salary_total REAL, withholding_total REAL, tax_total REAL, actual_pay REAL,
    active_actual_pay REAL, survivor_actual_pay REAL, retired_housing_actual_pay REAL, retired_housing REAL,
    source_salary_path TEXT, source_social_path TEXT, source_tax_path TEXT,
    insurance_import_path TEXT, voucher_import_path TEXT, salary_import_path TEXT, payroll_backpay_path TEXT,
    retired_salary_import_path TEXT, retired_backpay_path TEXT, push_file_results TEXT,
    report_fingerprint TEXT, tax_field TEXT, data_source_mode TEXT, report_snapshot TEXT,
    quota_match_local_summary TEXT, salary_tables_fingerprint TEXT, archived_at TEXT,
    is_outdated INTEGER NOT NULL DEFAULT 0, outdated_at TEXT, outdated_reason TEXT,
    insurance_push_status TEXT, voucher_push_status TEXT, salary_push_status TEXT)`)
  await persistMonthlyPayrollRun({ ...payload(), salaryImportPath: oldFile, reportFingerprint: 'old-report' } as never)
})
afterEach(() => { state.db.close(); fs.rmSync(root, { recursive: true, force: true }); vi.restoreAllMocks() })
it('R-GZ-20261014-04: failed insertion retains usable old record and output', async () => {
  state.db.exec("CREATE TRIGGER fail_insert BEFORE INSERT ON monthly_payroll_runs BEGIN SELECT RAISE(ABORT, 'injected insert failure'); END")
  await expect(persistMonthlyPayrollRun(payload() as never)).rejects.toThrow('injected insert failure')
  expect(old().is_outdated).toBe(0)
  expect(old().salary_import_path).toBe(oldFile)
  expect(fs.readFileSync(oldFile, 'utf8')).toBe('fictional old output')
})
it('R-GZ-20261014-04: successful replacement saves new output before clearing old paths', async () => {
  await persistMonthlyPayrollRun(payload() as never)
  expect(old().is_outdated).toBe(1)
  expect(old().salary_import_path).toBeNull()
  expect(fs.existsSync(oldFile)).toBe(false)
  const current = state.db.prepare('SELECT * FROM monthly_payroll_runs WHERE is_outdated=0').all()
  expect(current).toHaveLength(1)
  expect(fs.readFileSync(current[0].salary_import_path, 'utf8')).toBe('fictional new output')
})
it('R-GZ-20261014-04: paths shared with the new record are not removed', async () => {
  await persistMonthlyPayrollRun({ ...payload(), salaryImportPath: oldFile } as never)
  expect(fs.existsSync(oldFile)).toBe(true)
})
it('R-GZ-20261014-04: old-record update failure leaves both files and old state unchanged', async () => {
  state.db.exec("CREATE TRIGGER fail_update BEFORE UPDATE ON monthly_payroll_runs BEGIN SELECT RAISE(ABORT, 'injected update failure'); END")
  await expect(persistMonthlyPayrollRun(payload() as never)).rejects.toThrow('injected update failure')
  expect(old().is_outdated).toBe(0)
  expect(fs.existsSync(oldFile)).toBe(true)
  expect(state.db.prepare('SELECT COUNT(*) AS n FROM monthly_payroll_runs').get().n).toBe(1)
})
it('R-GZ-20261014-04: failed cleanup does not undo or misreport the saved result', async () => {
  vi.spyOn(fsp, 'unlink').mockRejectedValue(new Error('injected unlink failure'))
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  await expect(persistMonthlyPayrollRun(payload() as never)).resolves.toEqual({ appendedRunId: null })
  expect(fs.existsSync(oldFile)).toBe(true)
  const current = state.db.prepare('SELECT * FROM monthly_payroll_runs WHERE is_outdated=0').get()
  expect(current.salary_import_path).toBe(newFile)
  expect(fs.existsSync(newFile)).toBe(true)
})
