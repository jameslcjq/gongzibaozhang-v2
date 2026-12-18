import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as XLSX from 'xlsx'
import declarationFixture from '../fixtures/social-declaration-2026-09.json'
import templateFixture from '../fixtures/temporary-payroll-template-v1.json'

const state = vi.hoisted(() => ({
  db: undefined as DatabaseSync | undefined,
  workbooks: new Map<string, unknown>(),
  salaryPeriodMode: 'previous-month' as 'current-month' | 'previous-month',
  currentFormalPeriod: { year: 2026, month: 11 }
}))

vi.mock('../../src/main/config/paths', () => ({
  getTempPath: () => '/unused',
  getSalaryPeriodOutputPath: () => '/unused',
  getUniqueDataOutputPath: () => '/unused'
}))
vi.mock('../../src/main/db/connection', () => ({
  getDatabase: async () => state.db,
  all: async (_db: unknown, sql: string, params: unknown[] = []) => state.db!.prepare(sql).all(...(params as [])),
  get: async (_db: unknown, sql: string, params: unknown[] = []) => state.db!.prepare(sql).get(...(params as [])),
  run: async (_db: unknown, sql: string, params: unknown[] = []) => { state.db!.prepare(sql).run(...(params as [])) },
  runWithLastId: async (_db: unknown, sql: string, params: unknown[] = []) => {
    const res = state.db!.prepare(sql).run(...(params as []))
    return { lastId: Number(res.lastInsertRowid), changes: res.changes }
  }
}))
vi.mock('../../src/main/services/unitSettings', () => ({
  readUnitSettings: async () => ({
    unitImportCode: '019124',
    unitFullName: '沭阳塘沟高级中学',
    hasTemporaryStaff: true,
    largeMedicalMonthlyRate: 5,
    schoolHireSalaryPeriodMode: state.salaryPeriodMode
  })
}))
vi.mock('../../src/main/services/historySalary', () => ({
  historyUnitKey: (code: string, name: string) => `${code}|${name}`
}))
vi.mock('../../src/main/services/localSalaryCycle', () => ({
  resolveCurrentSalaryPeriod: async () => state.currentFormalPeriod
}))
vi.mock('../../src/main/services/readExternalWorkbook', () => ({
  readExternalWorkbook: async (path: string) => state.workbooks.get(path)
}))
vi.mock('../../src/main/services/temporary-payroll/temporaryStaffOutputScope', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/main/services/temporary-payroll/temporaryStaffOutputScope')>()
  return { ...actual, readSavedPayrollTaxScope: async () => undefined }
})

import { ensureHistorySalarySchema } from '../../src/main/db/historySalarySchema'
import { ensureTemporaryPayrollSchema } from '../../src/main/db/temporaryPayrollSchema'
import { currentTemporaryPayrollPeriod, getTemporaryPayrollLedger } from '../../src/main/services/temporary-payroll/temporaryPayrollLedgerService'
import { commitTemporaryPayrollImport, previewTemporaryPayrollImport } from '../../src/main/services/temporary-payroll/temporaryPayrollStore'
import { runTemporaryPayrollReconcile } from '../../src/main/services/temporary-payroll/temporaryPayrollReconcileService'

const templateRows = templateFixture.rows as unknown[][]
const declarationRows = declarationFixture.rows as unknown[][]

function registerWorkbook(filePath: string, rows: unknown[][], sheetName: string): void {
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows as never[][]), sheetName)
  state.workbooks.set(filePath, wb)
}

function templateWith(period: string, ...people: Array<Record<string, string | number>>): unknown[][] {
  const rows = templateRows.map((r) => [...r])
  const monthAt = rows.findIndex((r) => r.some((c) => String(c ?? '').replace(/\s/g, '').startsWith('所属月份')))
  const labelAt = rows[monthAt].findIndex((c) => String(c ?? '').replace(/\s/g, '').startsWith('所属月份'))
  rows[monthAt][labelAt + 1] = period
  const headerAt = rows.findIndex((r) => r.some((c) => String(c ?? '').trim() === '证件号码'))
  const headers = rows[headerAt].map((c) => String(c ?? '').trim())
  for (const person of people) {
    const row: unknown[] = new Array(headers.length).fill(null)
    for (const [k, v] of Object.entries(person)) {
      const idx = headers.indexOf(k)
      if (idx >= 0) row[idx] = String(v)
    }
    rows.splice(headerAt + 1, 0, row)
  }
  return rows
}

beforeEach(async () => {
  state.db = new DatabaseSync(':memory:')
  state.workbooks.clear()
  state.salaryPeriodMode = 'previous-month'
  state.currentFormalPeriod = { year: 2026, month: 11 }
  await ensureHistorySalarySchema(state.db as never)
  await ensureTemporaryPayrollSchema(state.db as never)
  state.db.exec(`
    CREATE TABLE app_settings (key TEXT PRIMARY KEY, value TEXT, updated_at TEXT);
    CREATE TABLE operation_batches (id INTEGER PRIMARY KEY, kind TEXT, meta_json TEXT);
    CREATE TABLE monthly_payroll_runs (id INTEGER PRIMARY KEY, year INTEGER, month INTEGER, unit_full_name TEXT, tax_field TEXT, data_source_mode TEXT, report_snapshot TEXT, is_outdated INTEGER DEFAULT 0, archived_at TEXT, created_at TEXT);
    CREATE TABLE "在职工资" (
      id INTEGER PRIMARY KEY AUTOINCREMENT, "证件号码" TEXT, "姓名" TEXT, "工资批次编码" TEXT,
      "业务年度" INTEGER, "月份" INTEGER, "养老保险缴费" REAL, "职业年金缴费" REAL,
      "医疗保险" REAL, "失业保险" REAL, "公积金" REAL, "补扣工资" REAL, "当月个人所得税" REAL
    );
  `)
  state.db.prepare('INSERT INTO app_settings (key, value) VALUES (?, ?)').run(
    'monthly-payroll',
    JSON.stringify({ dataSourceMode: 'integrated', taxField: '补扣工资' })
  )
})

afterEach(() => {
  state.db?.close()
})

describe('R-AUDIT-20261126-03 校聘工资所属月份严格按发放模式及跨年计算', () => {
  it.each([
    [{ year: 2026, month: 11 }, 'current-month' as const, '2026-11'],
    [{ year: 2026, month: 11 }, 'previous-month' as const, '2026-10'],
    [{ year: 2026, month: 12 }, 'current-month' as const, '2026-12'],
    [{ year: 2026, month: 12 }, 'previous-month' as const, '2026-11'],
    [{ year: 2027, month: 1 }, 'current-month' as const, '2027-01'],
    [{ year: 2027, month: 1 }, 'previous-month' as const, '2026-12']
  ])('正式工资当前期 %o 在 %s 模式下默认校聘工资所属月为 %s（不取电脑月份）', async (formalPeriod, mode, expected) => {
    state.currentFormalPeriod = formalPeriod
    state.salaryPeriodMode = mode
    expect(await currentTemporaryPayrollPeriod()).toBe(expected)
  })

  it('发放上月工资模式下（含跨年 2027-01 报账），社保核对正确读取 2026-12 校聘工资台账并保存核对快照', async () => {
    state.currentFormalPeriod = { year: 2027, month: 1 }
    state.salaryPeriodMode = 'previous-month'
    const person = {
      姓名: '虚构甲', 证件号码: '320000199001010011', 基本工资: 4000,
      养老个人: 396.16, 基本医疗个人: 97.16, 大额医疗个人: 5, 失业个人: 24.29,
      养老单位: 792.32, 基本医疗单位: 340.05, 大额医疗单位: 5, 失业单位: 24.29,
      工伤单位: 19.43, 生育单位: 48.58,
      是否参加养老保险: '是', 是否参加医疗保险: '是', 是否参加失业保险: '是', 是否参加工伤保险: '是', 是否参加生育保险: '是'
    }
    registerWorkbook('/temp-dec.xlsx', templateWith('', person), '临时人员工资')
    const preview = await previewTemporaryPayrollImport('/temp-dec.xlsx')
    expect(preview.period).toBe('2026-12')
    expect(preview.blockers).toEqual([])
    await commitTemporaryPayrollImport('/temp-dec.xlsx', undefined, {
      previewId: preview.previewId,
      expectedVersion: preview.existingVersion,
      sourceContentHash: preview.sourceContentHash,
      confirmReplaceManualEdits: true
    })

    // 将申报样本所属期替换为 2027-01
    const decRows = declarationRows.map((r, idx) => idx === 0 ? [...r] : r.map((cell) =>
      typeof cell === 'string' && cell.startsWith('2026-09') ? cell.replace('2026-09', '2027-01') : cell
    ))
    registerWorkbook('/decl-2027-01.xls', decRows, '申报')

    const report = await runTemporaryPayrollReconcile('2027-01', '/decl-2027-01.xls')
    expect(report.period).toBe('2027-01')
    expect(report.salaryPeriod).toBe('2026-12')
    expect(report.temporaryPeopleCount).toBe(1)
    expect(report.blockers.join('；')).not.toContain('还没有导入临时人员工资表')

    // 读取 2026-12 校聘台账时也能正常加载该核对快照而不报格式错误
    const ledger = await getTemporaryPayrollLedger({ period: '2026-12' })
    expect(ledger.lastReconciliation?.report.period).toBe('2027-01')
    expect(ledger.lastReconciliation?.report.salaryPeriod).toBe('2026-12')
  })
})
