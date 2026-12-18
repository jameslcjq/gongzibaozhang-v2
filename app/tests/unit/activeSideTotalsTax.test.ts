import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as XLSX from 'xlsx'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ db: undefined as DatabaseSync | undefined, root: '' }))
const amountFields = ['养老保险缴费', '职业年金缴费', '医疗保险', '失业保险', '公积金', '补扣工资', '当月个人所得税']
vi.mock('../../src/main/config/paths', () => ({
  getTempPath: () => state.root,
  getSalaryPeriodOutputPath: () => state.root,
  getUniqueDataOutputPath: () => state.root
}))
vi.mock('../../src/main/db/connection', () => ({
  getDatabase: async () => state.db,
  all: async (_db: unknown, sql: string, params: unknown[] = []) => state.db!.prepare(sql).all(...params as []),
  get: async (_db: unknown, sql: string, params: unknown[] = []) => state.db!.prepare(sql).get(...params as []),
  run: async (_db: unknown, sql: string, params: unknown[] = []) => { state.db!.prepare(sql).run(...params as []) }
}))
vi.mock('../../src/main/services/localSalaryCycle', () => ({ resolveCurrentSalaryPeriod: async () => ({ year: 2026, month: 10 }) }))
vi.mock('../../src/main/services/unitSettings', () => ({ readUnitSettings: async () => ({ unitImportCode: 'fictional', unitFullName: '虚构学校' }) }))
vi.mock('../../src/main/services/worksheetTable', () => ({
  getWorksheetByName: (name: string) => ({ name }), tableNameOf: (sheet: { name: string }) => `"${sheet.name}"`
}))
vi.mock('../../src/main/db/schema', () => ({
  quoteIdentifier: (name: string) => `"${name}"`,
  getWorksheetLocalColumns: () => ['证件号码', '姓名', '工资批次编码', '业务年度', '月份', ...amountFields].map(name => ({
    columnName: name, field: { name, controlType: amountFields.includes(name) ? 6 : 1 }
  }))
}))
vi.mock('../../src/main/services/readExternalWorkbook', () => ({
  readExternalWorkbook: async (path: string) => XLSX.read(readFileSync(path), { type: 'buffer' })
}))

import { loadActiveSideTotals } from '../../src/main/services/temporary-payroll/activeSideTotals'

beforeEach(() => {
  state.root = mkdtempSync(join(tmpdir(), 'active-side-tax-'))
  state.db = new DatabaseSync(':memory:')
  state.db.exec(`
    CREATE TABLE operation_batches(id INTEGER PRIMARY KEY,kind TEXT,meta_json TEXT);
    CREATE TABLE app_settings (key TEXT PRIMARY KEY, value TEXT, updated_at TEXT);
    CREATE TABLE "在职工资" (id INTEGER PRIMARY KEY, "证件号码" TEXT, "姓名" TEXT, "工资批次编码" TEXT, "业务年度" INTEGER DEFAULT 2026, "月份" INTEGER DEFAULT 10,
      ${amountFields.map(field => '"' + field + '" REAL DEFAULT 0').join(',')});
    CREATE TABLE monthly_payroll_identity_aliases (worksheet_name TEXT, source_id_card TEXT, target_id_card TEXT);
    CREATE TABLE history_salary_periods (id INTEGER PRIMARY KEY, unit_key TEXT, year INTEGER, month INTEGER);
    CREATE TABLE history_salary_records (id INTEGER PRIMARY KEY, period_id INTEGER, salary_type_id TEXT, id_card TEXT, name TEXT, batch_id TEXT, values_json TEXT);
    CREATE TABLE monthly_payroll_runs (id INTEGER PRIMARY KEY, year INTEGER, month INTEGER, unit_full_name TEXT, tax_field TEXT,
      data_source_mode TEXT, report_snapshot TEXT, is_outdated INTEGER DEFAULT 0, archived_at TEXT, created_at TEXT);
    CREATE TABLE monthly_payroll_source_versions (id INTEGER PRIMARY KEY, year INTEGER, month INTEGER, kind TEXT,
      file_path TEXT, archive_path TEXT, file_name TEXT, file_size INTEGER, sha256 TEXT, row_count INTEGER,
      total_amount REAL, summary_json TEXT, status TEXT, replaced_at TEXT, created_at TEXT);
  `)
  setMode('integrated')
})
afterEach(() => { state.db?.close(); rmSync(state.root, { recursive: true, force: true }) })

function setMode(dataSourceMode: string): void {
  state.db!.prepare('INSERT OR REPLACE INTO app_settings (key,value) VALUES (?,?)')
    .run('monthly-payroll', JSON.stringify({ dataSourceMode, taxField: '补扣工资' }))
}
function current(tax = 100, oldTax = 0, batch = '001'): void {
  state.db!.prepare('INSERT INTO "在职工资" ("证件号码","姓名","工资批次编码","补扣工资","当月个人所得税") VALUES (?,?,?,?,?)')
    .run('ACTIVE-001', '虚构在职', batch, tax, oldTax)
}
function history(tax = 100, oldTax = 0): void {
  state.db!.prepare('INSERT INTO history_salary_periods VALUES (1,?,2026,9)').run('fictional|虚构学校')
  state.db!.prepare('INSERT INTO history_salary_records VALUES (1,1,\'local-active\',?,?,\'001\',?)')
    .run('ACTIVE-001', '虚构在职', JSON.stringify({ '补扣工资': tax, '当月个人所得税': oldTax }))
}
function archivedRun(taxField = '补扣工资', mode = 'integrated', snapshot?: unknown): void {
  state.db!.prepare('INSERT INTO monthly_payroll_runs (year,month,unit_full_name,tax_field,data_source_mode,report_snapshot,is_outdated,archived_at,created_at) VALUES (2026,9,?,?,?,?,0,?,?)')
    .run('虚构学校', taxField, mode, snapshot ? JSON.stringify(snapshot) : null, '2026-10-01', '2026-09-30')
}
function taxVersion(amount = 100, month = '2026-09', activeId = 'ACTIVE-001'): string {
  const path = join(state.root, 'current-tax.xlsx'), workbook = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
    ['姓名', '证件号码', '应补（退）税额', '税款所属期起', '税款所属期止'],
    ['虚构在职', activeId, amount, `${month}-01`, `${month}-28`],
    ['虚构外部', 'EXTERNAL-001', 30, `${month}-01`, `${month}-28`]
  ]), '个税')
  XLSX.writeFile(workbook, path)
  const bytes = readFileSync(path)
  state.db!.prepare('INSERT INTO monthly_payroll_source_versions (year,month,kind,file_path,archive_path,file_name,file_size,sha256,row_count,total_amount,summary_json,status,created_at) VALUES (2026,10,\'tax\',?,?,?,?,?,2,?,\'{}\',\'current\',\'2026-10-17\')')
    .run(path, path, 'current-tax.xlsx', bytes.length, createHash('sha256').update(bytes).digest('hex'), amount + 30)
  return path
}

it('R-GZ-20261017-07: current integrated tax uses the active field across batches, without adding the inactive field', async () => {
  current(70, 0); current(30, 0, '002')
  const result = await loadActiveSideTotals('2026-10')
  expect(result.headcount).toBe(1)
  expect(result.personalTax).toBe(100)
})
it('R-GZ-20261017-07: historical integrated tax uses that archived period and preserves old field choices', async () => {
  setMode('salary-workbook')
  history(400, 100); archivedRun('当月个人所得税')
  state.db!.prepare('INSERT INTO monthly_payroll_runs (year,month,unit_full_name,tax_field,data_source_mode,is_outdated,created_at) VALUES (2026,9,?,?,\'integrated\',1,\'2026-11-01\')').run('虚构学校', '补扣工资')
  state.db!.prepare('INSERT INTO monthly_payroll_runs (year,month,unit_full_name,tax_field,data_source_mode,is_outdated,created_at) VALUES (2026,9,?,?,\'integrated\',0,\'2026-11-01\')').run('虚构学校', '补扣工资')
  state.db!.prepare('INSERT INTO monthly_payroll_runs (year,month,unit_full_name,tax_field,data_source_mode,is_outdated,archived_at,created_at) VALUES (2026,9,?,?,\'integrated\',0,\'2026-11-01\',\'2026-11-01\')').run('另一学校', '补扣工资')
  expect((await loadActiveSideTotals('2026-09')).personalTax).toBe(100)
})
it('R-GZ-20261017-07: historical current-field tax sums batches and ignores the inactive field', async () => {
  history(70, 0); archivedRun()
  state.db!.prepare('INSERT INTO history_salary_records VALUES (2,1,\'local-active\',?,?,\'002\',?)')
    .run('ACTIVE-001', '虚构在职', JSON.stringify({ '补扣工资': 30, '当月个人所得税': 0 }))
  expect((await loadActiveSideTotals('2026-09')).personalTax).toBe(100)
})
it('R-GZ-20261017-07: historical workbook mode uses the saved pure-tax channel, not mixed deductions', async () => {
  history(300, 0)
  const row = Array.from({ length: 24 }, () => '' as string | number)
  row[0] = 'ACTIVE-001'; row[7] = -200; row[9] = -100
  archivedRun('补扣工资', 'salary-workbook', { ok: true, message: '', sheets: [{ name: '补发工资', columns: [], rows: [row] }] })
  expect((await loadActiveSideTotals('2026-09')).personalTax).toBe(100)
})
it('R-GZ-20261017-07: historical pure-tax channel preserves a refund as negative tax', async () => {
  history(300, 0)
  const row = Array.from({ length: 24 }, () => '' as string | number)
  row[0] = 'ACTIVE-001'; row[9] = 30
  archivedRun('补扣工资', 'salary-workbook', { ok: true, sheets: [{ name: '补发工资', columns: [], rows: [row] }] })
  expect((await loadActiveSideTotals('2026-09')).personalTax).toBe(-30)
})
it.each(['missing-sheet', 'short-row'] as const)('R-GZ-20261017-07: %s historical tax evidence is unknown, not zero', async problem => {
  history(300, 0)
  const sheets = problem === 'missing-sheet' ? [] : [{ name: '补发工资', columns: [], rows: [['ACTIVE-001', 9, '虚构在职']] }]
  archivedRun('补扣工资', 'salary-workbook', { ok: true, processScope: problem === 'missing-sheet' ? 'social' : 'all', sheets })
  const result = await loadActiveSideTotals('2026-09')
  expect(result.personalTax).toBeNull()
  expect(result.personalTaxNote).toMatch(/个税/)
})
it('R-GZ-20261017-07: an explicit empty backpay sheet in the complete historical report confirms zero tax', async () => {
  history(300, 0)
  archivedRun('补扣工资', 'salary-workbook', { ok: true, processScope: 'all', sheets: [{ name: '补发工资', columns: [], rows: [] }] })
  expect((await loadActiveSideTotals('2026-09')).personalTax).toBe(0)
})
it('R-GZ-20261017-07: current workbook mode reads its tax version and excludes off-payroll tax', async () => {
  setMode('salary-workbook'); current(300); taxVersion()
  expect((await loadActiveSideTotals('2026-10')).personalTax).toBe(100)
})
it('R-GZ-20261017-07: an explicit zero in a valid current tax version remains zero', async () => {
  setMode('salary-workbook'); current(300); taxVersion(0)
  expect((await loadActiveSideTotals('2026-10')).personalTax).toBe(0)
})
it('R-GZ-20261017-07: a refund in a valid current tax version remains negative', async () => {
  setMode('salary-workbook'); current(300); taxVersion(-30)
  expect((await loadActiveSideTotals('2026-10')).personalTax).toBe(-30)
})
it('R-GZ-20261017-07: current workbook tax follows confirmed identities and does not guess by a matching name', async () => {
  setMode('salary-workbook'); current(300); taxVersion(100, '2026-09', 'OLD-ACTIVE-001')
  expect((await loadActiveSideTotals('2026-10')).personalTax).toBe(0)
  state.db!.prepare('INSERT INTO monthly_payroll_identity_aliases VALUES (?,?,?)')
    .run('在职工资', 'OLD-ACTIVE-001', 'ACTIVE-001')
  expect((await loadActiveSideTotals('2026-10')).personalTax).toBe(100)
})
it.each(['missing', 'unreadable', 'mismatched', 'wrong-period'] as const)('R-GZ-20261017-07: %s current workbook tax evidence is unknown, never mixed deductions or an invented zero', async problem => {
  setMode('salary-workbook'); current(300)
  if (problem !== 'missing') taxVersion(100, problem === 'wrong-period' ? '2026-08' : '2026-09')
  if (problem === 'unreadable') state.db!.exec("UPDATE monthly_payroll_source_versions SET archive_path='missing-tax.xlsx'")
  if (problem === 'mismatched') state.db!.exec("UPDATE monthly_payroll_source_versions SET sha256='wrong-version'")
  const result = await loadActiveSideTotals('2026-10')
  expect(result.personalTax).toBeNull()
  expect(result).toHaveProperty('personalTaxNote', expect.stringMatching(/个税/))
  expect(result.headcount).toBe(1)
})
it('R-GZ-20261017-07: history without an eligible report does not borrow current settings or an outdated run', async () => {
  history(300, 0)
  state.db!.exec("INSERT INTO monthly_payroll_runs (year,month,unit_full_name,tax_field,data_source_mode,is_outdated,created_at) VALUES (2026,9,'虚构学校','补扣工资','integrated',1,'2026-09-30')")
  expect((await loadActiveSideTotals('2026-09')).personalTax).toBeNull()
})

it('R-GZ-20261020: 核对页在职个税扣除已有分类的保险补缴，不修改原补扣工资', async () => {
  const evidence=(await import('../fixtures/payroll-deduction-classification.json')).default
  const entry=evidence.entries[0]
  state.db!.prepare('INSERT INTO "在职工资"("证件号码","姓名","工资批次编码","补扣工资") VALUES(?,?,?,115.31)').run(entry.idCard,entry.name,entry.batchCode)
  state.db!.prepare('INSERT INTO operation_batches(kind,meta_json) VALUES(?,?)').run('monthly-payroll.deduction-classification',JSON.stringify({...evidence,unitName:'虚构学校'}))
  expect((await loadActiveSideTotals('2026-10')).personalTax).toBe(20)
  expect(state.db!.prepare('SELECT "补扣工资" AS mixed FROM "在职工资"').get()!.mixed).toBe(115.31)
})
