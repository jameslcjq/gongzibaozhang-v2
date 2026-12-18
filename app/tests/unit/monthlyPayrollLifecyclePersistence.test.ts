import * as temporaryClose from '../../src/main/services/temporary-payroll/temporaryPayrollMonthClose'
import temporaryCloseFixture from '../fixtures/temporary-month-close.json'
import deductionFixture from '../fixtures/payroll-deduction-classification.json'
import { ensureTemporaryPayrollSchema } from '../../src/main/db/temporaryPayrollSchema'
import { insertTemporaryPayrollLedgerRow, normalizeTemporaryPayrollLedgerRows, withTemporaryPayrollAmountSources, readTemporaryPayrollLedgerRows } from '../../src/main/services/temporary-payroll/temporaryPayrollLedgerService'
import { saveAutomaticMonthCloseHistory } from '../../src/main/services/localSalarySnapshot'
import { closeTemporaryPayrollMonth } from '../../src/main/services/temporary-payroll/temporaryIndependentMonthCloseService'
import { getTemporaryPayrollLedger } from '../../src/main/services/temporary-payroll/temporaryPayrollLedgerService'
import { captureTemporaryPayrollReportSnapshot } from '../../src/main/services/temporary-payroll/temporaryPayrollReport'
import { schoolHireCloseReceipts } from '../../src/shared/historySalary'
import { integratedActivePayFields, integratedActiveInsuranceFields } from '../../src/main/services/monthly-payroll/integratedPayrollRules'
import { DatabaseSync } from 'node:sqlite'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ db: undefined as DatabaseSync | undefined, root: '', hasTemporaryStaff: true, failLog: 0, logged: 0, failRecompute: false, failCancelSave: false, columns: [] as string[] }))
const names = ['在职工资', '退休工资', '其他工资']
vi.mock('../../src/main/db/connection', () => ({
  getDatabase: async () => state.db,
  all: async (_db: unknown, sql: string, params: any[] = []) => state.db!.prepare(sql).all(...params),
  get: async (_db: unknown, sql: string, params: any[] = []) => state.db!.prepare(sql).get(...params),
  run: async (_db: unknown, sql: string, params: any[] = []) => {
    if (sql.includes('INSERT INTO file_operation_logs') && ++state.logged === state.failLog) throw new Error('模拟文件日志失败')
    if (state.failCancelSave && sql.includes('SET archived_at = NULL')) throw new Error('模拟解除月结保存失败')
    state.db!.prepare(sql).run(...params)
  },
  runWithLastId: async (_db: unknown, sql: string, params: any[] = []) => {
    const result = state.db!.prepare(sql).run(...params)
    return { lastId: Number(result.lastInsertRowid), changes: result.changes }
  },
  refreshAllPersonnelStatuses: async () => undefined
}))
vi.mock('../../src/main/db/schema', () => ({
  quoteIdentifier: (name: string) => `"${name}"`,
  getWorksheetLocalColumns: () => state.columns.map(name => ({ columnName: name, field: { name } }))
}))
vi.mock('../../src/main/services/worksheetTable', () => ({
  getWorksheetByName: (name: string) => ({ name }), tableNameOf: (sheet: any) => `"${sheet.name}"`,
  findColumnByName: (_sheet: unknown, name: string) => name
}))
vi.mock('../../src/main/services/unitSettings', () => ({ readUnitSettings: async () => ({ unitImportCode: 'u', unitFullName: '测试学校', hasTemporaryStaff: state.hasTemporaryStaff }) }))
vi.mock('../../src/main/config/paths', () => ({ getSalaryPeriodOutputPath: (...parts: any[]) => join(state.root, 'archive', ...parts.map(String)) }))
vi.mock('../../src/main/services/mainLog', () => ({ appendMainLog: () => undefined }))
vi.mock('../../src/main/services/monthly-payroll/integratedPayroll', async original => {
  const actual = await original<typeof import('../../src/main/services/monthly-payroll/integratedPayroll')>()
  return { ...actual, applyTaxAndRecomputeIntegratedActive: async (...args: Parameters<typeof actual.applyTaxAndRecomputeIntegratedActive>) => {
    if (state.failRecompute) throw new Error('模拟重算失败')
    return actual.applyTaxAndRecomputeIntegratedActive(...args)
  } }
})
vi.mock('../../src/main/services/monthly-payroll/salaryHtmlPrintService', () => ({ countReportSheetPrintPages: async () => 1 }))
import { archiveMonthlyPayrollRun, cancelMonthlyPayrollMonthClose, deleteMonthlyPayrollRun } from '../../src/main/services/monthly-payroll/monthlyPayrollRuns'
import { applyIntegratedWriteBackPlan, type IntegratedWriteBackPlan } from '../../src/main/services/monthly-payroll/integratedPayroll'
import { readSalaryImportScope, mergeSalaryImportScopes } from '../../src/main/services/monthly-payroll/salaryImportScope'
import { buildSalaryImportWorkbookSheets } from '../../src/main/services/monthly-payroll/salaryImportWorkbook'
import { clearAllHistorySalary, savePeriod } from '../../src/main/services/historySalary'
import { restoreRecycleBinBatch } from '../../src/main/services/operationLog'

function rows(name = '在职工资') { return (state.db!.prepare(`SELECT * FROM "${name}" ORDER BY id`).all() as any[]).map(row => ({ ...row, 补发工资: String(Number(row.补发工资)), 补扣工资: String(Number(row.补扣工资)) })) }
function historyCount() {
  if (!state.db!.prepare("SELECT 1 FROM sqlite_master WHERE name='history_salary_records'").get()) return 0
  return state.db!.prepare('SELECT count(*) n FROM history_salary_records').get()!.n
}
function runRow() { return state.db!.prepare('SELECT * FROM monthly_payroll_runs WHERE id=1').get() as any }

beforeEach(() => {
  state.hasTemporaryStaff = true
  state.root = mkdtempSync(join(tmpdir(), 'payroll-real-cycle-'))
  state.db = new DatabaseSync(':memory:'); state.failLog = 0; state.logged = 0; state.failRecompute = false; state.failCancelSave = false
  state.columns = [...new Set(['业务年度', '月份', '姓名', '证件号码', '工资类别名称', '补扣工资', '当月个人所得税', '应发工资', '应发工资小计', '代扣工资', '代扣合计', '实发合计', ...integratedActivePayFields, ...integratedActiveInsuranceFields])]
  state.db.exec(`
    CREATE TABLE app_settings (key TEXT PRIMARY KEY, value TEXT, updated_at TEXT);
    CREATE TABLE monthly_payroll_runs (id INTEGER PRIMARY KEY, year INTEGER, month INTEGER, unit_full_name TEXT,
      source_salary_path TEXT, source_social_path TEXT, source_tax_path TEXT, insurance_import_path TEXT,
      salary_import_path TEXT, payroll_backpay_path TEXT, voucher_import_path TEXT, report_snapshot TEXT,
      retired_salary_import_path TEXT, retired_backpay_path TEXT, push_file_results TEXT,
      archived_at TEXT, archive_dir TEXT, archive_manifest TEXT, is_outdated INTEGER DEFAULT 0,
      outdated_at TEXT, outdated_reason TEXT, insurance_push_status TEXT, voucher_push_status TEXT, salary_push_status TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE operation_batches (id INTEGER PRIMARY KEY, kind TEXT, target_type TEXT, target_name TEXT, reason TEXT, meta_json TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE record_change_logs (id INTEGER PRIMARY KEY, batch_id INTEGER, table_name TEXT, worksheet_name TEXT, record_id INTEGER, action TEXT, before_values TEXT, after_values TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE file_operation_logs (id INTEGER PRIMARY KEY, batch_id INTEGER, action TEXT, file_path TEXT, target_path TEXT, file_label TEXT, existed INTEGER, file_size INTEGER, sha256 TEXT, error TEXT);
  `)
  for (const name of names) {
    state.db.exec(`CREATE TABLE "${name}" (id INTEGER PRIMARY KEY, ${state.columns.map(column => '"' + column + '" TEXT').join(',')}, md_updated_at TEXT)`)
    state.db.prepare(`INSERT INTO "${name}" (id,"业务年度","月份","姓名","证件号码","工资类别名称","补发工资","补扣工资",md_updated_at) VALUES (1,'2026','8','甲','identity-${name}','002事业','100','20','initial')`).run()
  }
  mkdirSync(join(state.root, 'input'))
  const salary = join(state.root, 'input', '工资.xlsx'), social = join(state.root, 'input', '社保.xls'), insurance = join(state.root, 'input', '保险导入.xls')
  for (const file of [salary, social, insurance]) writeFileSync(file, file)
  state.db.prepare('INSERT INTO monthly_payroll_runs (id,year,month,unit_full_name,source_salary_path,source_social_path,insurance_import_path) VALUES (1,2026,8,?,?,?,?)').run('测试学校', salary, social, insurance)
})
afterEach(() => {
  vi.restoreAllMocks(); state.db?.close(); rmSync(state.root, { recursive: true, force: true }) })

it.each(['archive', 'reverse'] as const)('R-GZ-20261013-06: %s waits for an in-flight import', async operation => {
  const { withPayrollImportQueue } = await import('../../src/main/services/payrollImportQueue')
  if (operation === 'reverse') await archiveMonthlyPayrollRun(1)
  const before = rows(), beforeHistory = historyCount(), beforeRun = runRow()
  let release!: () => void
  const importing = withPayrollImportQueue(() => new Promise<void>(resolve => { release = resolve }))
  await Promise.resolve()
  const closing = operation === 'archive' ? archiveMonthlyPayrollRun(1) : cancelMonthlyPayrollMonthClose(1)
  try {
    await new Promise(resolve => setTimeout(resolve, 30))
    expect(historyCount()).toBe(beforeHistory)
    expect(rows()).toEqual(before)
    expect(runRow()).toEqual(beforeRun)
  } finally { release(); await importing; await closing }
  expect(Number(rows()[0].月份)).toBe(operation === 'archive' ? 9 : 8)
})

it('R-GZ-20261014-08: old tax settings still deduct the tax exactly once', async () => {
  state.db!.prepare('INSERT INTO app_settings(key,value) VALUES (?,?)').run('monthly-payroll', JSON.stringify({ taxField: '当月个人所得税', dataSourceMode: 'integrated' }))
  state.db!.exec(`UPDATE "在职工资" SET "证件号码"='110101199001010011',"岗位工资"=1000,"补发工资"=0,"补扣工资"=77,"当月个人所得税"=88`)
  const { applyTaxAndRecomputeIntegratedActive } = await import('../../src/main/services/monthly-payroll/integratedPayroll')
  const { PayrollWriteReviewRequired, payrollReviewSourceHash } = await import('../../src/main/services/monthly-payroll/integratedPayroll')
  const taxWorkbookPath = join(state.root, 'input', 'synthetic-tax.txt')
  writeFileSync(taxWorkbookPath, 'synthetic 100')
  const input = { year: 2026, month: 8, taxWorkbookPath, dataSourceMode: 'integrated' as const }
  const review = { input, sourceHash: payrollReviewSourceHash(input) }
  const before = rows()
  let token: string | undefined
  try { await applyTaxAndRecomputeIntegratedActive({ '110101199001010011': 100 }, {}, {}, review) } catch(error) {
    expect(error).toBeInstanceOf(PayrollWriteReviewRequired)
    token = (error as PayrollWriteReviewRequired).preview.token
  }
  expect(token).toBeTruthy(); expect(rows()).toEqual(before)
  const result = await applyTaxAndRecomputeIntegratedActive({ '110101199001010011': 100 }, {}, {}, { ...review, input: { ...input, payrollReviewToken: token } })
  expect(result.actualPayTotal).toBe(900)
  expect(Number(rows()[0].补扣工资)).toBe(100)
  expect(Number(rows()[0].当月个人所得税)).toBe(0)
  expect((await applyTaxAndRecomputeIntegratedActive({ '110101199001010011': 100 }, {}, {}, review)).actualPayTotal).toBe(900)
})

it('R-GZ-20261013-06: a failed month close releases the next operation', async () => {
  const failed = expect(archiveMonthlyPayrollRun(-1)).rejects.toThrow('未找到')
  const valid = archiveMonthlyPayrollRun(1)
  await failed
  await valid
  expect(historyCount()).toBe(3)
  expect(Number(rows()[0].月份)).toBe(9)
})

describe('实际月结与反月结服务（隔离 SQLite 和文件目录）', () => {
  it.each(['正常', '失败重试', '金额不足'] as const)('R-GZ-20261114: 已分类保险补缴月结及反月结（%s）', async scenario => {
    const entry = deductionFixture.entries[0]
    state.columns.push('工资批次编码')
    state.db!.exec('ALTER TABLE "在职工资" ADD COLUMN "工资批次编码" TEXT')
    state.db!.prepare('UPDATE "在职工资" SET "证件号码"=?, "工资批次编码"=?, "岗位工资"=1000, "补发工资"=0, "补扣工资"=?').run(entry.idCard, entry.batchCode, entry.amount)
    state.db!.prepare('INSERT INTO operation_batches(kind,meta_json) VALUES (?,?)').run(
      'monthly-payroll.deduction-classification', JSON.stringify({ ...deductionFixture, period: '2026-08' }))
    const { applyTaxAndRecomputeIntegratedActive } = await import('../../src/main/services/monthly-payroll/integratedPayroll')
    await applyTaxAndRecomputeIntegratedActive({})
    expect(Number(rows()[0].实发合计)).toBe(904.69)
    if (scenario === '金额不足') {
      state.db!.exec('UPDATE "在职工资" SET "补扣工资"=0')
      const before = rows(), beforeRun = runRow()
      await expect(archiveMonthlyPayrollRun(1)).rejects.toThrow('补扣工资不足')
      expect(rows()).toEqual(before)
      expect(runRow()).toEqual(beforeRun)
      expect(historyCount()).toBe(0)
      expect(existsSync(beforeRun.source_salary_path)).toBe(true)
      return
    }
    if (scenario === '失败重试') {
      state.failRecompute = true
      await expect(archiveMonthlyPayrollRun(1)).rejects.toThrow('模拟重算失败')
      expect(rows()[0]).toMatchObject({ 月份: '8', 补扣工资: '95.31' })
      state.failRecompute = false
    }
    const closed = await archiveMonthlyPayrollRun(1)
    expect(rows()[0]).toMatchObject({ 月份: '9', 补扣工资: '0' })
    expect(Number(rows()[0].实发合计)).toBe(1000)
    expect(closed.files.every(existsSync)).toBe(true)
    const history = state.db!.prepare('SELECT values_json FROM history_salary_records').all()
    expect(history.some(row => Number(JSON.parse(String(row.values_json))['补扣工资']) === entry.amount)).toBe(true)
    await archiveMonthlyPayrollRun(1)
    expect(Number(rows()[0].月份)).toBe(9)
    await cancelMonthlyPayrollMonthClose(1)
    expect(rows()[0]).toMatchObject({ 月份: '8', 补扣工资: '95.31' })
    expect(Number(rows()[0].实发合计)).toBe(904.69)
    expect(historyCount()).toBe(0)
  })
  const changePlan = (fieldName: string, value: number): IntegratedWriteBackPlan => ({
    manual: [], identityReviews: [], changes: [{ worksheetName: '在职工资', idCard: 'test-person', name: '测试',
      fieldName, sourceValue: value, targetValue: 0, batchCode: '', reason: '测试工资变化', updates: [{ rowId: 1, value }] }]
  })
  it('回写后生成失败，重试无新差异仍保留回传范围并按最新金额重出', async () => {
    const period = { year: 2026, month: 8 }
    const db = state.db! as any
    await applyIntegratedWriteBackPlan(changePlan('岗位工资', 5136), period)
    // 模拟生成被月份校验拦截：没有生成或保存报表；下一次预处理已经没有岗位工资差异。
    await applyIntegratedWriteBackPlan({ changes: [], manual: [], identityReviews: [] }, period)
    await applyIntegratedWriteBackPlan(changePlan('岗位津贴', 1388), period)
    const scope = mergeSalaryImportScopes(await readSalaryImportScope(db, period), { fields: [], idCards: [] })
    expect(scope).toEqual({ fields: ['岗位工资', '岗位津贴'], idCards: ['test-person'] })
    const sheets = await buildSalaryImportWorkbookSheets({ active: {}, survivor: {}, survivorPeople: [], activePeople: [
      { idCard: 'test-person', name: '测试', account: '', rowNumber: 1, values: { 岗位工资: 5200, 岗位津贴: 1388 } }
    ] }, { includedFields: scope.fields, includedIdCards: scope.idCards })
    expect(sheets[0].aoa[1]).toContain(5200)
    expect(sheets[0].aoa[1]).toContain(1388)
    expect(await readSalaryImportScope(db, period)).toEqual(scope)
    expect(await readSalaryImportScope(db, { year: 2026, month: 9 })).toEqual({ fields: [], idCards: [] })
  })
  it('工资回写失败时同时回滚回传范围，损坏的范围记录不能静默丢弃', async () => {
    const period = { year: 2026, month: 8 }
    state.db!.exec(`CREATE TRIGGER reject_pay BEFORE UPDATE ON "在职工资" BEGIN SELECT RAISE(ABORT, '模拟回写失败'); END;`)
    await expect(applyIntegratedWriteBackPlan(changePlan('岗位工资', 5136), period)).rejects.toThrow('模拟回写失败')
    expect(await readSalaryImportScope(state.db! as any, period)).toEqual({ fields: [], idCards: [] })
    state.db!.prepare('INSERT INTO app_settings(key,value) VALUES (?,?)').run('monthly-payroll.salary-import-scope.2026-08', '{"fields":12,"idCards":[]}')
    await expect(readSalaryImportScope(state.db! as any, period)).rejects.toThrow('记录损坏')
  })
  it('首次使用无历史表也能保存原金额，归档后推进一次，反月结恢复月份与补发补扣', async () => {
    const result = await archiveMonthlyPayrollRun(1)
    expect(historyCount()).toBe(3)
    expect(JSON.parse(String(state.db!.prepare('SELECT values_json FROM history_salary_records LIMIT 1').get()!.values_json))['补发工资']).toBe('100')
    expect(rows()[0]).toMatchObject({ 补发工资: '0', 补扣工资: '0' })
    expect(result.files.every(existsSync)).toBe(true)
    await archiveMonthlyPayrollRun(1)
    expect(historyCount()).toBe(3); expect(Number(rows()[0].月份)).toBe(9)
    await cancelMonthlyPayrollMonthClose(1)
    expect(rows()[0]).toMatchObject({ 月份: '8', 补发工资: '100', 补扣工资: '20' })
    expect(historyCount()).toBe(0); expect(runRow().archived_at).toBeNull()
    expect(existsSync(runRow().source_salary_path)).toBe(true)
  })
  it.each(['edit', 'insert', 'delete'])('下月 %s 后拒绝反月结，数据、历史和归档文件均不动', async change => {
    const result = await archiveMonthlyPayrollRun(1)
    if (change === 'edit') state.db!.exec(`UPDATE "在职工资" SET "补发工资"='900', md_updated_at='changed'`)
    if (change === 'insert') state.db!.exec(`INSERT INTO "在职工资" (id,"业务年度","月份") VALUES (2,'2026','9')`)
    if (change === 'delete') state.db!.exec('DELETE FROM "在职工资"')
    const before = rows(), files = result.files.map(path => [path, readFileSync(path).toString('base64')])
    await expect(cancelMonthlyPayrollMonthClose(1)).rejects.toThrow('不能反月结')
    expect(rows()).toEqual(before); expect(historyCount()).toBe(3); expect(runRow().archived_at).toBeTruthy()
    for (const [path, content] of files) expect(readFileSync(path).toString('base64')).toBe(content)
  })
  it('归档中断后可重试，不重复历史或推进', async () => {
    state.failLog = 2
    await expect(archiveMonthlyPayrollRun(1)).rejects.toThrow('模拟文件日志失败')
    expect(Number(rows()[0].月份)).toBe(8); expect(historyCount()).toBe(3)
    state.failLog = 0
    await archiveMonthlyPayrollRun(1)
    expect(Number(rows()[0].月份)).toBe(9); expect(historyCount()).toBe(3)
    await cancelMonthlyPayrollMonthClose(1)
    expect(rows()[0].补发工资).toBe('100')
  })
  it('R-GZ-20261013-07 中断封存后工资内容变化，重跑拒绝且保留原历史', async () => {
    state.failLog = 2
    await expect(archiveMonthlyPayrollRun(1)).rejects.toThrow('模拟文件日志失败')
    const beforeHistory = state.db!.prepare('SELECT values_json FROM history_salary_records ORDER BY id').all()
    state.db!.exec(`UPDATE "在职工资" SET "补发工资"='999', md_updated_at='changed-after-snapshot'`)
    state.failLog = 0

    await expect(archiveMonthlyPayrollRun(1)).rejects.toThrow('后来又被修改')
    expect(Number(rows()[0].月份)).toBe(8)
    expect(state.db!.prepare('SELECT values_json FROM history_salary_records ORDER BY id').all()).toEqual(beforeHistory)
  })
  it('R-GZ-20261013-07 三张表已推进但历史缺失时拒绝重跑', async () => {
    for (const name of names) state.db!.exec(`UPDATE "${name}" SET "月份"='9'`)
    await expect(archiveMonthlyPayrollRun(1)).rejects.toThrow('已经推进到下月')
    expect(historyCount()).toBe(0)
  })
  it('R-GZ-20261013-03 撤销未完成月结保留后来修改的工资，并允许重新生成后月结', async () => {
    state.failLog = 2
    await expect(archiveMonthlyPayrollRun(1)).rejects.toThrow('模拟文件日志失败')
    state.db!.exec(`UPDATE "在职工资" SET "补发工资"='999'`)
    const current = rows()
    state.failLog = 0
    await cancelMonthlyPayrollMonthClose(1)
    expect(rows()).toEqual(current)
    expect(historyCount()).toBe(0)
    expect(runRow().is_outdated).toBe(1)
    expect(existsSync(runRow().source_salary_path)).toBe(true)
    await expect(archiveMonthlyPayrollRun(1)).rejects.toThrow('已过期')
    // 模拟用户核对后重新生成报表，恢复所需输出。
    const insurance = join(state.root, 'input', '重新生成保险.xls')
    writeFileSync(insurance, 'fictional')
    state.db!.prepare('UPDATE monthly_payroll_runs SET is_outdated=0, insurance_import_path=? WHERE id=1').run(insurance)
    await archiveMonthlyPayrollRun(1)
    expect(historyCount()).toBe(3)
    expect(Number(rows()[0].月份)).toBe(9)
  })
  it.each(['missing', 'changed'])('R-GZ-20261013-03 %s 留痕或历史不吻合时禁止撤销', async condition => {
    state.failLog = 2
    await expect(archiveMonthlyPayrollRun(1)).rejects.toThrow('模拟文件日志失败')
    state.failLog = 0
    if (condition === 'missing') state.db!.exec("DELETE FROM app_settings WHERE key LIKE 'local.month-close-receipt.%'")
    else state.db!.exec("UPDATE history_salary_records SET values_json='{}'")
    const current = rows(), before = state.db!.prepare('SELECT * FROM history_salary_records').all()
    await expect(cancelMonthlyPayrollMonthClose(1)).rejects.toThrow('可靠留痕')
    expect(rows()).toEqual(current)
    expect(state.db!.prepare('SELECT * FROM history_salary_records').all()).toEqual(before)
  })
  it('R-GZ-20261013-07 已有一体化封存历史时拒绝月结覆盖', async () => {
    await savePeriod('u|测试学校', { year: 2026, month: 8 }, [{
      year: 2026,
      month: 8,
      salaryTypeId: 'fictional-active',
      salaryCategory: '在职',
      batchId: '001',
      batchName: '测试批次',
      unitCode: 'u',
      unitName: '测试学校',
      name: '历史人员',
      idCard: 'HISTORY-ID-001',
      values: { 岗位工资: 1000 },
      rawValues: { 岗位工资: 1000 }
    }], [], 'integrated', true)

    await expect(archiveMonthlyPayrollRun(1)).rejects.toThrow('已有封存的历史工资')
    expect(historyCount()).toBe(1)
    expect(Number(rows()[0].月份)).toBe(8)
  })
  it('R-GZ-20261013-07 旧批次 automaticHistory.enabled=false 时反月结保留历史', async () => {
    await archiveMonthlyPayrollRun(1)
    const batch = state.db!.prepare("SELECT id, meta_json FROM operation_batches WHERE kind='monthly-payroll.archive-month' ORDER BY id DESC LIMIT 1").get() as { id: number; meta_json: string }
    const meta = JSON.parse(batch.meta_json)
    meta.automaticHistory.enabled = false
    state.db!.prepare('UPDATE operation_batches SET meta_json=? WHERE id=?').run(JSON.stringify(meta), batch.id)

    await cancelMonthlyPayrollMonthClose(1)
    expect(historyCount()).toBe(3)
    expect(Number(rows()[0].月份)).toBe(8)
  })
  it('反月结重算失败时数据库整体回滚，重试可以完成', async () => {
    const archived = await archiveMonthlyPayrollRun(1)
    const files = archived.files.map(path => [path, readFileSync(path).toString('base64')])
    state.failRecompute = true
    await expect(cancelMonthlyPayrollMonthClose(1)).rejects.toThrow('模拟重算失败')
    expect(rows()[0]).toMatchObject({ 补发工资: '0' })
    expect(historyCount()).toBe(3); expect(runRow().archived_at).toBeTruthy()
    for (const [path, content] of files) expect(readFileSync(path).toString('base64')).toBe(content)
    state.failRecompute = false
    await cancelMonthlyPayrollMonthClose(1)
    expect(Number(rows()[0].月份)).toBe(8); expect(historyCount()).toBe(0)
  })
  it('月结重算失败不会留下被清空的补发补扣，重试仍能完成', async () => {
    state.failRecompute = true
    await expect(archiveMonthlyPayrollRun(1)).rejects.toThrow('模拟重算失败')
    expect(rows()[0]).toMatchObject({ 月份: '8', 补发工资: '100', 补扣工资: '20' })
    expect(historyCount()).toBe(3)
    state.failRecompute = false
    await archiveMonthlyPayrollRun(1)
    expect(Number(rows()[0].月份)).toBe(9)
    await cancelMonthlyPayrollMonthClose(1)
    expect(rows()[0]).toMatchObject({ 月份: '8', 补发工资: '100', 补扣工资: '20' })
  })
})

describe('R-GZ-20261013-19 历史工资实际写入门禁', () => {
  const record = (period: { year: number; month: number }, amount: number) => ({
    ...period,
    salaryTypeId: 'fictional-active',
    salaryCategory: '在职',
    batchId: '001',
    batchName: '测试批次',
    unitCode: 'fictional-unit',
    unitName: '测试学校',
    name: '测试人员',
    idCard: 'TEST-ID-001',
    values: { 岗位工资: amount },
    rawValues: { 岗位工资: amount }
  })

  it('本地快照月份拒绝一体化覆盖，旧明细保持不变', async () => {
    const period = { year: 2025, month: 12 }
    await savePeriod('fictional-unit|测试学校', period, [record(period, 1000)], [], 'local', false)

    await expect(savePeriod('fictional-unit|测试学校', period, [record(period, 9000)], [], 'integrated'))
      .rejects.toThrow('不能用一体化同步覆盖')
    const stored = state.db!.prepare('SELECT values_json FROM history_salary_records').get() as { values_json: string }
    expect(JSON.parse(stored.values_json)).toMatchObject({ 岗位工资: 1000 })
  })

  it('已封存月份拒绝任何来源再写，旧明细保持不变', async () => {
    const period = { year: 2025, month: 11 }
    await savePeriod('fictional-unit|测试学校', period, [record(period, 1000)], [], 'local', true)

    await expect(savePeriod('fictional-unit|测试学校', period, [record(period, 9000)], [], 'local', true))
      .rejects.toThrow('已封存，不能再写入')
    const stored = state.db!.prepare('SELECT values_json FROM history_salary_records').get() as { values_json: string }
    expect(JSON.parse(stored.values_json)).toMatchObject({ 岗位工资: 1000 })
  })

  it('清空后从回收站恢复期间和明细，保留同步身份与外键', async () => {
    const period = { year: 2025, month: 10 }
    await savePeriod('fictional-unit|测试学校', period, [record(period, 1000)], [], 'local', true)
    state.db!.exec('ALTER TABLE history_salary_periods ADD COLUMN sync_uid TEXT')
    state.db!.exec('ALTER TABLE history_salary_records ADD COLUMN sync_uid TEXT')
    state.db!.exec("UPDATE history_salary_periods SET sync_uid='period-uid'")
    state.db!.exec("UPDATE history_salary_records SET sync_uid='record-uid'")
    const originalPeriodId = Number(state.db!.prepare('SELECT id FROM history_salary_periods').get()!.id)

    await clearAllHistorySalary()
    expect(state.db!.prepare('SELECT COUNT(*) AS total FROM history_salary_periods').get()).toMatchObject({ total: 0 })
    expect(state.db!.prepare('SELECT COUNT(*) AS total FROM history_salary_records').get()).toMatchObject({ total: 0 })
    const batchId = Number(state.db!.prepare("SELECT id FROM operation_batches WHERE kind='history-salary.clear-all'").get()!.id)
    const restored = await restoreRecycleBinBatch(batchId)

    expect(restored).toMatchObject({ restoredRows: 2, conflictRows: 0, failedRows: 0 })
    expect(state.db!.prepare('SELECT id, sync_uid FROM history_salary_periods').get())
      .toMatchObject({ id: originalPeriodId, sync_uid: 'period-uid' })
    expect(state.db!.prepare('SELECT period_id, sync_uid FROM history_salary_records').get())
      .toMatchObject({ period_id: originalPeriodId, sync_uid: 'record-uid' })
  })
})

describe('R-GZ-20261013-15 历史工资分类文件分次导入', () => {
  const row = (category: string, idCard: string) => ({
    year: 2025,
    month: 12,
    salaryTypeId: category,
    salaryCategory: category,
    batchId: '001',
    batchName: '测试批次',
    unitCode: 'fictional-unit',
    unitName: '测试学校',
    name: `测试-${category}`,
    idCard,
    values: {},
    rawValues: {}
  })

  it('同月先写在职和退休，再单独导入退休时保留在职', async () => {
    const period = { year: 2025, month: 12 }
    const unitKey = 'fictional-unit|测试学校'
    await savePeriod(unitKey, period, [row('在职', 'ACTIVE-001'), row('退休', 'RETIRED-001')], [], 'integrated')
    await savePeriod(unitKey, period, [row('退休', 'RETIRED-001')], [], 'integrated', false, {
      replaceSalaryTypeIds: ['退休']
    })

    const records = state.db!.prepare('SELECT salary_category FROM history_salary_records ORDER BY id').all() as Array<{ salary_category: string }>
    expect(records.map((item) => item.salary_category).sort()).toEqual(['在职', '退休'].sort())
    const summary = state.db!.prepare('SELECT row_count, valid_row_count, salary_categories FROM history_salary_periods').get() as {
      row_count: number
      valid_row_count: number
      salary_categories: string
    }
    expect(summary).toMatchObject({ row_count: 2, valid_row_count: 2 })
    expect(JSON.parse(summary.salary_categories).sort()).toEqual(['在职', '退休'].sort())
  })

  it.each(['portal-to-file', 'file-to-portal'] as const)('R-GZ-20261013-15: %s replaces the same business category across technical type ids', async direction => {
    const period = { year: 2025, month: 12 }, unitKey = 'fictional-unit|测试学校'
    const oldType = direction === 'portal-to-file' ? '5' : 'file-退休工资'
    const newType = direction === 'portal-to-file' ? 'file-退休工资' : '5'
    const retired = (salaryTypeId: string, amount: number) => ({ ...row('事业退休', 'RETIRED-001'), salaryTypeId,
      salaryCategory: salaryTypeId === '5' ? '5' : '事业退休',
      values: { '住房补贴': amount }, rawValues: salaryTypeId === '5' ? { saltype_codename: '006事业退休' } : {} })
    const config = (salaryTypeId: string) => ({ salaryTypeId, salaryCategory: salaryTypeId === '5' ? '事业退休' : '退休工资', columns: [] })
    await savePeriod(unitKey, period, [row('在职', 'ACTIVE-001'), retired(oldType, 100)], [config(oldType)], 'integrated')
    await savePeriod(unitKey, period, [retired(newType, 200)], [config(newType)], 'integrated', false, { replaceSalaryTypeIds: [newType] })

    const records = state.db!.prepare('SELECT id_card, salary_type_id, values_json FROM history_salary_records ORDER BY id').all()
    expect(records).toHaveLength(2)
    expect(records.find(record => record.id_card === 'ACTIVE-001')).toBeDefined()
    expect(records.filter(record => record.id_card === 'RETIRED-001')).toHaveLength(1)
    expect(JSON.parse(String(records.find(record => record.id_card === 'RETIRED-001')!.values_json))['住房补贴']).toBe(200)
    const configs = JSON.parse(String(state.db!.prepare('SELECT field_configs_json FROM history_salary_periods').get()!.field_configs_json))
    expect(configs.map((item: { salaryTypeId: string }) => item.salaryTypeId)).toEqual([newType])
  })

  it.each([
    ['portal-to-file', '退休工资', '事业退休'], ['file-to-portal', '退休工资', '事业退休'],
    ['portal-to-file', '在职工资', '事业'], ['file-to-portal', '在职工资', '事业'],
    ['portal-to-file', '其他工资', '遗属'], ['file-to-portal', '其他工资', '遗属']
  ])('R-GZ-20261013-15: %s rejects ambiguous worksheet fallback %s versus %s without changing history', async (direction, worksheet, category) => {
    const period = { year: 2025, month: 12 }, unitKey = 'fictional-unit|测试学校', fileType = `file-${worksheet}`
    // 与文件实际入口相同：缺类别列时，记录和字段配置都回退到工作表名。
    const fileRecord = { ...row(worksheet, 'SAME-001'), salaryTypeId: fileType, values: { '住房补贴': 200, '工资类别名称': '' } }
    const portalRecord = { ...row('5', 'SAME-001'), salaryTypeId: '5', values: { '住房补贴': 100 }, rawValues: { saltype_codename: `006${category}` } }
    const fileConfig = { salaryTypeId: fileType, salaryCategory: worksheet, columns: [] }
    const portalConfig = { salaryTypeId: '5', salaryCategory: category, columns: [] }
    const oldRecord = direction === 'portal-to-file' ? portalRecord : fileRecord
    const newRecord = direction === 'portal-to-file' ? fileRecord : portalRecord
    const oldConfig = direction === 'portal-to-file' ? portalConfig : fileConfig
    const newConfig = direction === 'portal-to-file' ? fileConfig : portalConfig
    await savePeriod(unitKey, period, [oldRecord, row('独立类别', 'KEEP-001')], [oldConfig], 'integrated')
    const beforeRecords = state.db!.prepare('SELECT * FROM history_salary_records ORDER BY id').all()
    const beforePeriod = state.db!.prepare('SELECT * FROM history_salary_periods').get()
    await expect(savePeriod(unitKey, period, [newRecord], [newConfig], 'integrated', false, {
      replaceSalaryTypeIds: [newConfig.salaryTypeId]
    })).rejects.toThrow('补齐工资类别')
    expect(state.db!.prepare('SELECT * FROM history_salary_records ORDER BY id').all()).toEqual(beforeRecords)
    expect(state.db!.prepare('SELECT * FROM history_salary_periods').get()).toEqual(beforePeriod)
  })

  it('R-GZ-20261013-15: partial replacement retains another real category sharing the file type and its field config', async () => {
    const period = { year: 2025, month: 12 }, unitKey = 'fictional-unit|测试学校'
    const fileType = 'file-退休工资'
    await savePeriod(unitKey, period, [
      { ...row('事业退休', 'RETIRED-001'), salaryTypeId: fileType, values: { '住房补贴': 100 } },
      { ...row('行政退休', 'ADMIN-001'), salaryTypeId: fileType, values: { '住房补贴': 300 } }
    ], [{ salaryTypeId: fileType, salaryCategory: '退休工资', columns: [] }], 'integrated')
    await savePeriod(unitKey, period, [{ ...row('事业退休', 'RETIRED-001'), salaryTypeId: '5', values: { '住房补贴': 200 } }],
      [{ salaryTypeId: '5', salaryCategory: '事业退休', columns: [] }], 'integrated', false, { replaceSalaryTypeIds: ['5'] })
    const records = state.db!.prepare('SELECT id_card, values_json FROM history_salary_records ORDER BY id').all()
    expect(records).toHaveLength(2)
    expect(JSON.parse(String(records.find(record => record.id_card === 'ADMIN-001')!.values_json))['住房补贴']).toBe(300)
    expect(JSON.parse(String(records.find(record => record.id_card === 'RETIRED-001')!.values_json))['住房补贴']).toBe(200)
    const configs = JSON.parse(String(state.db!.prepare('SELECT field_configs_json FROM history_salary_periods').get()!.field_configs_json))
    expect(configs.map((item: { salaryTypeId: string }) => item.salaryTypeId).sort()).toEqual(['5', fileType].sort())
  })

  it('R-GZ-20261013-15: reimporting a shared file type retains columns still used by another category', async () => {
    const period = { year: 2025, month: 12 }, unitKey = 'fictional-unit|测试学校', fileType = 'file-退休工资'
    const amountColumn = { code: 'housing', name: '住房补贴', order: 1, raw: { version: 'old' } }
    const retainedColumn = { code: 'admin-grade', name: '职务等级', order: 2, raw: {} }
    await savePeriod(unitKey, period, [
      { ...row('事业退休', 'RETIRED-001'), salaryTypeId: fileType, values: { '住房补贴': 100 } },
      { ...row('行政退休', 'ADMIN-001'), salaryTypeId: fileType, values: { '住房补贴': 300, '职务等级': '原职级' } }
    ], [{ salaryTypeId: fileType, salaryCategory: '退休工资', columns: [amountColumn, retainedColumn] }], 'integrated')
    await savePeriod(unitKey, period, [{ ...row('事业退休', 'RETIRED-001'), salaryTypeId: fileType, values: { '住房补贴': 200 } }],
      [{ salaryTypeId: fileType, salaryCategory: '退休工资', columns: [{ ...amountColumn, raw: { version: 'new' } }] }],
      'integrated', false, { replaceSalaryTypeIds: [fileType] })
    const records = state.db!.prepare('SELECT id_card, values_json FROM history_salary_records ORDER BY id').all()
    expect(records).toHaveLength(2)
    expect(JSON.parse(String(records.find(record => record.id_card === 'ADMIN-001')!.values_json)))
      .toEqual({ '住房补贴': 300, '职务等级': '原职级' })
    const configs = JSON.parse(String(state.db!.prepare('SELECT field_configs_json FROM history_salary_periods').get()!.field_configs_json))
    expect(configs).toEqual([{ salaryTypeId: fileType, salaryCategory: '退休工资', columns: [
      { ...amountColumn, raw: { version: 'new' } }, retainedColumn
    ] }])
  })

  it('R-GZ-20261013-15: explicit type replacement removes unidentified legacy rows but retains recognized other categories', async () => {
    const period = { year: 2025, month: 12 }, unitKey = 'fictional-unit|测试学校', fileType = 'file-退休工资'
    await savePeriod(unitKey, period, [
      { ...row('5', 'RETIRED-001'), salaryTypeId: fileType, values: { '住房补贴': 100 } },
      { ...row('5', 'ADMIN-001'), salaryTypeId: fileType, values: { '住房补贴': 300 }, rawValues: { saltype_codename: '005行政退休' } },
      { ...row('9', 'OTHER-001'), salaryTypeId: '9' }
    ], [{ salaryTypeId: fileType, salaryCategory: '5', columns: [] }], 'integrated')
    await savePeriod(unitKey, period, [{ ...row('事业退休', 'RETIRED-001'), salaryTypeId: fileType, values: { '住房补贴': 200 } }],
      [{ salaryTypeId: fileType, salaryCategory: '退休工资', columns: [] }], 'integrated', false, { replaceSalaryTypeIds: [fileType] })
    const records = state.db!.prepare('SELECT id_card, values_json FROM history_salary_records ORDER BY id').all()
    expect(records).toHaveLength(3)
    expect(records.filter(record => record.id_card === 'RETIRED-001')).toHaveLength(1)
    expect(JSON.parse(String(records.find(record => record.id_card === 'RETIRED-001')!.values_json))['住房补贴']).toBe(200)
    expect(JSON.parse(String(records.find(record => record.id_card === 'ADMIN-001')!.values_json))['住房补贴']).toBe(300)
    expect(records.find(record => record.id_card === 'OTHER-001')).toBeDefined()
  })
})

it('已过期的报表不能月结，工资和源文件保持不变', async () => {
 state.db!.exec('UPDATE monthly_payroll_runs SET is_outdated=1');
 const before=rows(), source=runRow().source_salary_path;
 await expect(archiveMonthlyPayrollRun(1)).rejects.toThrow('已过期');
 expect(rows()).toEqual(before); expect(historyCount()).toBe(0); expect(existsSync(source)).toBe(true);
});

it.each(['salary-workbook', 'integrated'] as const)('%s 模式遇到其他月份在重算前拒绝，工资保持原值', async dataSourceMode => {
 const now=new Date();
 for (const name of names) state.db!.prepare('UPDATE "'+name+'" SET "业务年度"=?').run(String(now.getFullYear()+1));
 const before=rows();
 const { generateMonthlyPayrollReportView }=await import('../../src/main/services/monthly-payroll/monthlyPayroll');
 await expect(generateMonthlyPayrollReportView({year:now.getFullYear(), month:now.getMonth()+1,dataSourceMode})).rejects.toThrow('三张工资表必须全部为');
 expect(rows()).toEqual(before); expect(historyCount()).toBe(0);
});

it('源文件已复制后数据库保存失败，完整归档仍保留且能重试', async () => {
 const archived=await archiveMonthlyPayrollRun(1);
 const files=archived.files.map(path=>[path,readFileSync(path).toString('base64')]);
 state.failCancelSave=true;
 await expect(cancelMonthlyPayrollMonthClose(1)).rejects.toThrow('模拟解除月结保存失败');
 expect(runRow().archived_at).toBeTruthy(); expect(historyCount()).toBe(3); expect(Number(rows()[0].月份)).toBe(9);
 for(const [path,content] of files) expect(readFileSync(path).toString('base64')).toBe(content);
 state.failCancelSave=false;
 await cancelMonthlyPayrollMonthClose(1);
 expect(runRow().archived_at).toBeNull(); expect(Number(rows()[0].月份)).toBe(8);
});

it('final insurance result survives an attempted ordinary delete with SQLite rollback', async () => {
  const snapshot={ok:true,message:'虚构最终报账',sheets:[],insuranceFinalResults:[] as unknown[]}
  snapshot.insuranceFinalResults=[{key:'final-1',status:'scheduled',amount:80,details:[]}]
  state.db!.prepare('UPDATE monthly_payroll_runs SET report_snapshot=? WHERE id=1').run(JSON.stringify(snapshot))
  const before=runRow().report_snapshot
  await expect(deleteMonthlyPayrollRun(1)).rejects.toThrow('不能普通删除')
  expect(runRow().report_snapshot).toBe(before)
  expect(state.db!.prepare("SELECT count(*) n FROM operation_batches WHERE kind='monthly-payroll.delete-run'").get()!.n).toBe(0)
})


// R-GZ-20261017-TEMP-CLOSE: exercise the real archive/cancel entry points and SQLite.
async function seedTemporaryClose(month = 8, overrides: Partial<import('../../src/shared/temporaryPayrollLedger').TemporaryPayrollLedgerRowInput> = {}): Promise<number> {
  await ensureTemporaryPayrollSchema(state.db as never)
  const original = { ...temporaryCloseFixture, ...overrides }
  const normalized = normalizeTemporaryPayrollLedgerRows([original])
  // 旧月结样本来自升级前：保留原来的 null，不能用新版空白归零语义重建旧记录。
  for (const group of ['earnings', 'personalInsurance', 'employerInsurance', 'otherDeductions'] as const) {
    for (const [key, value] of Object.entries(original[group])) {
      if (value === null) (normalized[0][group] as Record<string, number | null>)[key] = null
    }
  }
  const ledgerRows = withTemporaryPayrollAmountSources(normalized, 'manual')
  const inserted = state.db!.prepare(`INSERT INTO temporary_payroll_periods
    (unit_key,unit_code,unit_name,year,month,import_version,is_current,status,funding_json)
    VALUES ('u|测试学校','u','测试学校',2026,?,1,1,'draft',?)`).run(month, JSON.stringify({ salary: { budgetProject: '虚构项目', fundNature: '测试资金', paymentChannel: '银行' } }))
  const id = Number(inserted.lastInsertRowid)
  for (const row of ledgerRows) await insertTemporaryPayrollLedgerRow(id, row)
  return id
}
const temporaryPeriods = () => state.db!.prepare('SELECT * FROM temporary_payroll_periods ORDER BY year,month,import_version').all() as any[]

async function schoolHireOutput(period = '2026-07', reportPeriod = '2026-08'): Promise<number> {
  const ledger = await getTemporaryPayrollLedger({ period })
  const snapshot = captureTemporaryPayrollReportSnapshot(ledger, '2026-10-19T00:00:00Z')
  const source = state.db!.prepare('SELECT id FROM temporary_payroll_periods WHERE year=? AND month=? AND is_current=1').get(...period.split('-').map(Number))!
  const output = state.db!.prepare('INSERT INTO temporary_payroll_outputs(period_id,kind,report_json,voucher_json) VALUES(?,?,?,?)').run(source.id, 'ledger-excel', JSON.stringify({ ...snapshot, outputOptions: { document: 'salary-package', reportPeriod } }), JSON.stringify({ accounting: true, pushStatus: 'pending' }))
  return Number(output.lastInsertRowid)
}
describe('R-SCHOOLHIRE-INDEPENDENT-CLOSE-20261019: 校聘按报账月存历史、独立推进', () => {
  it.each(['校聘先结', '在职先结', '在职已存历史尚未推进'])('%s；正式反月结不得删校聘历史或改校聘月份', async order => {
    const sourceId = await seedTemporaryClose(7, { preTaxNetPay: 1000, netHousingIncluded: true,
      earnings: { ...temporaryCloseFixture.earnings, backPay: 0 }, otherDeductions: { personalTax: 20, attendanceDeduction: 10, backDeduction: 30, otherDeduction: 5 } })
    const outputId = await schoolHireOutput()
    const before = await getTemporaryPayrollLedger({ period: '2026-07' })
    if (order === '在职先结') await archiveMonthlyPayrollRun(1)
    if (order === '在职已存历史尚未推进') await saveAutomaticMonthCloseHistory({ year: 2026, month: 8 })
    const result = await closeTemporaryPayrollMonth({ outputId })
    expect(result).toEqual({ period: '2026-07', reportPeriod: '2026-08', nextPeriod: '2026-08', nextReportPeriod: '2026-09', version: 1, alreadyClosed: false })
    if (order !== '在职先结') await archiveMonthlyPayrollRun(1)
    // 正式月结重试的指纹不包含新增校聘档案。
    await archiveMonthlyPayrollRun(1)
    const source = await getTemporaryPayrollLedger({ period: '2026-07' })
    expect(source.status).toBe('archived'); expect(source.rows).toEqual(before.rows)
    expect((await getTemporaryPayrollLedger({ period: '2026-08' })).rows).toEqual([])
    const schoolHistory = () => state.db!.prepare("SELECT p.year,p.month,r.values_json FROM history_salary_records r JOIN history_salary_periods p ON p.id=r.period_id WHERE r.batch_id LIKE 'schoolhire-close:%'").all()
    const stored = schoolHistory()
    expect(stored).toHaveLength(1)
    expect(stored[0]).toMatchObject({ year: 2026, month: 8 })
    expect(JSON.parse(String(stored[0].values_json))).toMatchObject({ 报账月份: '202608', 工资所属月份: '202607', 应发工资: 1080, 个人代扣: 145, 实发工资: 935 })
    await cancelMonthlyPayrollMonthClose(1)
    expect(schoolHistory()).toEqual(stored)
    expect((await getTemporaryPayrollLedger({ period: '2026-07' })).status).toBe('archived')
    expect((await getTemporaryPayrollLedger({ period: '2026-08' })).importVersion).toBe(0)
    expect(state.db!.prepare('SELECT id FROM temporary_payroll_periods WHERE id=?').get(sourceId)).toBeTruthy()
    // 正式月结仍能重新执行，并继续保留校聘档案。
    await saveAutomaticMonthCloseHistory({ year: 2026, month: 8 })
    expect(schoolHistory()).toEqual(stored)
  })
  it('重复月结只返回已完成；没有重复历史、下月或操作批次', async () => {
    await seedTemporaryClose(7)
    const outputId = await schoolHireOutput()
    await closeTemporaryPayrollMonth({ outputId })
    expect((await closeTemporaryPayrollMonth({ outputId })).alreadyClosed).toBe(true)
    expect(temporaryPeriods()).toHaveLength(1)
    expect(historyCount()).toBe(1)
    expect(state.db!.prepare("SELECT id FROM operation_batches WHERE kind='schoolhire.close-month'").all()).toHaveLength(1)
  })
  it('R-SCHOOLHIRE-20261023 已有下月工资仍可封存，本月月结不改下月', async () => {
    await seedTemporaryClose(7); await seedTemporaryClose(8)
    const outputId = await schoolHireOutput(), before = temporaryPeriods()
    await closeTemporaryPayrollMonth({ outputId })
    expect(temporaryPeriods().slice(1)).toEqual(before.slice(1)); expect(historyCount()).toBe(1)
  })
  it.each(['values_json', 'raw_json'])('已月结历史的%s被改动时拒绝重复成功，不自动覆盖', async column => {
    await seedTemporaryClose(7)
    const outputId = await schoolHireOutput()
    await closeTemporaryPayrollMonth({ outputId })
    state.db!.prepare(`UPDATE history_salary_records SET ${column}=? WHERE salary_type_id='local-temporary'`).run(JSON.stringify({ 姓名: '被改动的虚构记录' }))
    await expect(closeTemporaryPayrollMonth({ outputId })).rejects.toThrow('历史明细与月结留痕不一致')
    expect(temporaryPeriods()).toHaveLength(1)
    expect(temporaryPeriods()[0].status).toBe('archived')
  })
  it('封存失败撤回历史、状态及操作批次，重试正常', async () => {
    await seedTemporaryClose(7)
    const outputId = await schoolHireOutput()
    state.db!.exec("CREATE TRIGGER fail_schoolhire_carry BEFORE UPDATE OF status ON temporary_payroll_periods WHEN NEW.status='archived' BEGIN SELECT RAISE(ABORT,'模拟独立结转失败'); END")
    await expect(closeTemporaryPayrollMonth({ outputId })).rejects.toThrow('模拟独立结转失败')
    expect(historyCount()).toBe(0); expect(temporaryPeriods()).toHaveLength(1); expect(temporaryPeriods()[0].status).toBe('draft')
    expect(state.db!.prepare("SELECT id FROM operation_batches WHERE kind='schoolhire.close-month'").all()).toHaveLength(0)
    state.db!.exec('DROP TRIGGER fail_schoolhire_carry')
    await closeTemporaryPayrollMonth({ outputId }); expect(historyCount()).toBe(1)
  })
  it('过期报表、推送中及未启用单位均不能月结', async () => {
    await seedTemporaryClose(7)
    const outputId = await schoolHireOutput()
    state.db!.prepare('UPDATE temporary_payroll_outputs SET outdated=1 WHERE id=?').run(outputId)
    await expect(closeTemporaryPayrollMonth({ outputId })).rejects.toThrow('过期')
    state.db!.prepare('UPDATE temporary_payroll_outputs SET outdated=0,voucher_json=? WHERE id=?').run(JSON.stringify({ accounting: true, pushStatus: 'queued' }), outputId)
    await expect(closeTemporaryPayrollMonth({ outputId })).rejects.toThrow('正在推送')
    state.hasTemporaryStaff = false
    await expect(closeTemporaryPayrollMonth({ outputId })).rejects.toThrow('未启用')
    expect(temporaryPeriods()).toHaveLength(1); expect(historyCount()).toBe(0)
  })
  it('报表之后源金额被改变即拦截，不用不一致的金额封存', async () => {
    await seedTemporaryClose(7)
    const outputId = await schoolHireOutput()
    state.db!.exec('UPDATE temporary_payroll_records SET personal_tax=200')
    await expect(closeTemporaryPayrollMonth({ outputId })).rejects.toThrow('金额与当前台账不一致')
    expect(historyCount()).toBe(0)
  })
  it('跨年：12月工资存入次年1月报账历史，下一工资期为次年1月', async () => {
    await seedTemporaryClose(12)
    const outputId = await schoolHireOutput('2026-12', '2027-01')
    expect(await closeTemporaryPayrollMonth({ outputId })).toMatchObject({ reportPeriod: '2027-01', nextPeriod: '2027-01' })
    expect(temporaryPeriods().map(row => [row.year, row.month])).toEqual([[2026, 12]])
    expect(state.db!.prepare('SELECT year,month FROM history_salary_periods').get()).toMatchObject({ year: 2027, month: 1 })
  })
  it('历史导入只替换正式类别，保留同报账月份的独立校聘历史', async () => {
    await seedTemporaryClose(7)
    await closeTemporaryPayrollMonth({ outputId: await schoolHireOutput() })
    const before = state.db!.prepare("SELECT * FROM history_salary_records WHERE salary_type_id='local-temporary'").all()
    await savePeriod('u|测试学校', { year: 2026, month: 8 }, [{ year: 2026, month: 8, salaryTypeId: 'file-active', salaryCategory: '在职工资', batchId: '1', batchName: '工资', unitCode: 'u', unitName: '测试学校', name: '虚构在职', idCard: 'ACTIVE-TEST', values: { 姓名: '虚构在职', 应发工资: 100 }, rawValues: {} }], [], 'integrated')
    expect(state.db!.prepare("SELECT * FROM history_salary_records WHERE salary_type_id='local-temporary'").all()).toEqual(before)
    const period = state.db!.prepare('SELECT * FROM history_salary_periods').get()!
    expect(period.row_count).toBe(2)
    expect(schoolHireCloseReceipts(JSON.parse(String(period.field_configs_json)))).toHaveLength(1)
    await expect(savePeriod('u|测试学校', { year: 2026, month: 8 }, [{ year: 2026, month: 8, salaryTypeId: 'file-schoolhire', salaryCategory: '校聘工资', batchId: '1', batchName: '工资', unitCode: 'u', unitName: '测试学校', name: '虚构人员', idCard: 'FICTIONAL-SCHOOL', values: { 工资类别名称: '校聘工资' }, rawValues: {} }], [], 'integrated')).rejects.toThrow('不能由普通历史导入')
    expect(state.db!.prepare("SELECT * FROM history_salary_records WHERE salary_type_id='local-temporary'").all()).toEqual(before)
  })
  it('旧统一月结留痕不自动转换、混入或解封', async () => {
    await seedTemporaryClose(7)
    const outputId = await schoolHireOutput()
    const { ensureHistorySalaryTables } = await import('../../src/main/services/historySalary')
    await ensureHistorySalaryTables()
    const configs = [{ salaryTypeId: 'local-temporary', salaryCategory: '临时工资', columns: [{ code: '姓名', name: '姓名', order: 0, raw: { temporaryMonthClose: { version: 1, token: '旧留痕' } } }] }]
    state.db!.prepare("INSERT INTO history_salary_periods(unit_key,year,month,row_count,salary_categories,field_configs_json,snapshot_source,sealed) VALUES('u|测试学校',2026,8,0,'[]',?,'local',1)").run(JSON.stringify(configs))
    await expect(closeTemporaryPayrollMonth({ outputId })).rejects.toThrow('旧统一月结')
    expect(temporaryPeriods()).toHaveLength(1)
    expect(temporaryPeriods()[0].status).toBe('draft')
    expect(JSON.parse(String(state.db!.prepare('SELECT field_configs_json FROM history_salary_periods').get()!.field_configs_json))).toEqual(configs)
  })
})

describe('旧格式临时工资统一月结生命周期兼容', () => {
  beforeEach(() => { vi.spyOn(temporaryClose, 'collectTemporaryMonthCloseSnapshot').mockImplementation(temporaryClose.captureLegacyTemporaryMonthCloseSnapshot) })
  afterEach(() => vi.restoreAllMocks())
  it('完整历史保留未知、来源、单位金额与资金，结转只重置补发补扣且可完整反月结', async () => {
    const sourceId = await seedTemporaryClose()
    const sourceRows = await readTemporaryPayrollLedgerRows(sourceId)
    const result = await archiveMonthlyPayrollRun(1)
    expect(historyCount()).toBe(4)
    const historical = state.db!.prepare("SELECT values_json FROM history_salary_records WHERE salary_type_id='local-temporary'").get()!
    const values = JSON.parse(String(historical.values_json))
    const complete = JSON.parse(values['临时工资完整快照'])
    expect(complete.row).toEqual(sourceRows[0])
    expect(complete.period.funding_json).toContain('虚构项目')
    expect(values['单位承担合计']).toBeNull()
    expect(values['employerInsurance.medical-large']).toBeNull()
    expect(temporaryPeriods().map(p => [p.month, p.status])).toEqual([[8, 'archived'], [9, 'draft']])
    const next = temporaryPeriods()[1], nextRows = await readTemporaryPayrollLedgerRows(next.id)
    expect(nextRows[0]).toMatchObject({ earnings: { basicSalary: 1000, backPay: 0 }, otherDeductions: { personalTax: 20, backDeduction: 0 },
      employerInsurance: { 'medical-large': null }, coverage: { medical: null, maternity: false },
      amountSources: { 'employerInsurance.medical-large': 'missing' }, totals: { grossPay: 1000, deductionTotal: 100, netPay: 900 } })
    expect(next.funding_json).toBe(temporaryPeriods()[0].funding_json)
    await archiveMonthlyPayrollRun(1)
    expect(temporaryPeriods()).toHaveLength(2)
    expect(result.files.every(existsSync)).toBe(true)
    await cancelMonthlyPayrollMonthClose(1)
    expect(temporaryPeriods()).toHaveLength(1)
    expect(temporaryPeriods()[0].status).toBe('draft')
    expect(await readTemporaryPayrollLedgerRows(sourceId)).toEqual(sourceRows)
    expect(historyCount()).toBe(0)
  })

  it.each([
    { label: '已扣公积金', amount: 900, included: true, housing: 50, tax: 20, backDeduction: 30, sourceNet: 850, nextNet: 880 },
    { label: '未扣公积金', amount: 900, included: false, housing: 50, tax: 20, backDeduction: 30, sourceNet: 800, nextNet: 830 },
    { label: '明确零额', amount: 0, included: null, housing: 0, tax: 0, backDeduction: 0, sourceNet: 0, nextNet: 0 },
    { label: '旧模式空值', amount: null, included: null, housing: 0, tax: 20, backDeduction: 30, sourceNet: 970, nextNet: 900 }
  ])('R-GZ-20261018-DIFF: $label 净额口径完整封存、结转和反月结', async testCase => {
    const sourceId = await seedTemporaryClose(8, {
      preTaxNetPay: testCase.amount, netHousingIncluded: testCase.included,
      personalInsurance: { ...temporaryCloseFixture.personalInsurance, housing: testCase.housing },
      otherDeductions: { ...temporaryCloseFixture.otherDeductions, personalTax: testCase.tax, backDeduction: testCase.backDeduction }
    })
    const sourceRows = await readTemporaryPayrollLedgerRows(sourceId)
    expect(sourceRows[0].totals.netPay).toBe(testCase.sourceNet)
    const result = await archiveMonthlyPayrollRun(1)
    const historical = state.db!.prepare("SELECT values_json FROM history_salary_records WHERE salary_type_id='local-temporary'").get()!
    const values = JSON.parse(String(historical.values_json))
    expect(values['扣五险后个税前金额']).toBe(testCase.amount)
    expect(values['本月金额已扣公积金']).toBe(testCase.included)
    expect(values['实发合计']).toBe(testCase.sourceNet)
    expect(JSON.parse(values['临时工资完整快照']).row).toEqual(sourceRows[0])
    const next = temporaryPeriods()[1]
    const nextRows = await readTemporaryPayrollLedgerRows(next.id)
    expect(nextRows[0]).toMatchObject({
      preTaxNetPay: testCase.amount, netHousingIncluded: testCase.included,
      earnings: { basicSalary: 1000, backPay: 0 },
      otherDeductions: { personalTax: testCase.tax, backDeduction: 0 },
      totals: { netPay: testCase.nextNet }
    })
    expect(nextRows[0].employerInsurance).toEqual(sourceRows[0].employerInsurance)
    expect(nextRows[0].amountSources.preTaxNetPay).toBe(sourceRows[0].amountSources.preTaxNetPay)
    expect(next.funding_json).toBe(temporaryPeriods()[0].funding_json)
    expect(result.files.every(existsSync)).toBe(true)
    await archiveMonthlyPayrollRun(1)
    expect(temporaryPeriods()).toHaveLength(2)
    await cancelMonthlyPayrollMonthClose(1)
    expect(temporaryPeriods()).toHaveLength(1)
    expect(temporaryPeriods()[0].status).toBe('draft')
    expect(await readTemporaryPayrollLedgerRows(sourceId)).toEqual(sourceRows)
    expect(historyCount()).toBe(0)
  })
  it('预先存在的下月版本在封存及移动文件之前阻断，绝不覆盖', async () => {
    await seedTemporaryClose(); await seedTemporaryClose(9)
    const before = temporaryPeriods(), original = runRow().source_salary_path
    await expect(archiveMonthlyPayrollRun(1)).rejects.toThrow('下月已有')
    expect(temporaryPeriods()).toEqual(before); expect(historyCount()).toBe(0); expect(existsSync(original)).toBe(true)
  })
  it.each(['funding', 'employer', 'source', 'netAmount', 'netHousing'])('封存后 %s 变化会阻止重试并保留旧历史', async change => {
    await seedTemporaryClose()
    state.failLog = 2
    await expect(archiveMonthlyPayrollRun(1)).rejects.toThrow('模拟文件日志失败')
    const history = state.db!.prepare('SELECT * FROM history_salary_records').all()
    if (change === 'funding') state.db!.exec("UPDATE temporary_payroll_periods SET funding_json='{}'")
    if (change === 'employer') state.db!.exec('UPDATE temporary_payroll_records SET pension_employer=999')
    if (change === 'source') state.db!.exec("UPDATE temporary_payroll_records SET amount_sources_json='{}'")
    if (change === 'netAmount') state.db!.exec('UPDATE temporary_payroll_records SET pre_tax_net_pay=900')
    if (change === 'netHousing') state.db!.exec('UPDATE temporary_payroll_records SET net_housing_included=0')
    state.failLog = 0
    await expect(archiveMonthlyPayrollRun(1)).rejects.toThrow('临时工资源版本或内容已变化')
    expect(state.db!.prepare('SELECT * FROM history_salary_records').all()).toEqual(history)
    expect(Number(rows()[0].月份)).toBe(8)
  })
  it('临时下月写入失败回滚整个推进事务，重试只生成一次', async () => {
    await seedTemporaryClose()
    state.db!.exec(`CREATE TRIGGER fail_temp_next BEFORE INSERT ON temporary_payroll_records
      WHEN (SELECT month FROM temporary_payroll_periods WHERE id=NEW.period_id)=9
      BEGIN SELECT RAISE(ABORT, '模拟临时结转失败'); END;`)
    await expect(archiveMonthlyPayrollRun(1)).rejects.toThrow('模拟临时结转失败')
    expect(Number(rows()[0].月份)).toBe(8); expect(temporaryPeriods()).toHaveLength(1)
    expect(temporaryPeriods()[0].status).toBe('draft'); expect(historyCount()).toBe(4)
    state.db!.exec('DROP TRIGGER fail_temp_next')
    await archiveMonthlyPayrollRun(1)
    expect(Number(rows()[0].月份)).toBe(9); expect(temporaryPeriods()).toHaveLength(2)
  })
  it.each(['retry', 'cancel'])('推进后最终归档保存失败，可安全 %s', async action => {
    await seedTemporaryClose()
    state.db!.exec(`CREATE TRIGGER fail_final_archive BEFORE UPDATE OF archived_at ON monthly_payroll_runs
      WHEN NEW.archived_at IS NOT NULL BEGIN SELECT RAISE(ABORT, '模拟归档保存失败'); END;`)
    await expect(archiveMonthlyPayrollRun(1)).rejects.toThrow('模拟归档保存失败')
    expect(Number(rows()[0].月份)).toBe(9); expect(temporaryPeriods()).toHaveLength(2)
    state.db!.exec('DROP TRIGGER fail_final_archive')
    if (action === 'retry') {
      await archiveMonthlyPayrollRun(1); expect(temporaryPeriods()).toHaveLength(2); expect(historyCount()).toBe(4)
    } else {
      await cancelMonthlyPayrollMonthClose(1); expect(temporaryPeriods()).toHaveLength(1)
      expect(Number(rows()[0].月份)).toBe(8); expect(historyCount()).toBe(0)
    }
  })
  it.each(['amount', 'payment', 'version', 'output', 'reconciliation'])('下月 %s 变化拒绝反月结且不丢失历史或归档', async change => {
    await seedTemporaryClose(); const result = await archiveMonthlyPayrollRun(1)
    const next = temporaryPeriods()[1]
    if (change === 'amount') state.db!.prepare('UPDATE temporary_payroll_records SET basic_salary=999 WHERE period_id=?').run(next.id)
    if (change === 'payment') state.db!.prepare("UPDATE temporary_payroll_periods SET salary_payment_status='paid' WHERE id=?").run(next.id)
    if (change === 'version') state.db!.exec("INSERT INTO temporary_payroll_periods (unit_key,year,month,import_version,is_current) VALUES ('u|测试学校',2026,9,2,0)")
    if (change === 'output') state.db!.prepare("INSERT INTO temporary_payroll_outputs(period_id,kind) VALUES (?,'excel')").run(next.id)
    if (change === 'reconciliation') state.db!.prepare('INSERT INTO temporary_payroll_reconciliations(period_id) VALUES (?)').run(next.id)
    const before = temporaryPeriods()
    await expect(cancelMonthlyPayrollMonthClose(1)).rejects.toThrow('不能反月结')
    expect(temporaryPeriods()).toEqual(before); expect(historyCount()).toBe(4); expect(result.files.every(existsSync)).toBe(true)
  })
  it('恢复失败连同临时撤销一起回滚，重试可还原', async () => {
    const sourceId = await seedTemporaryClose(); await archiveMonthlyPayrollRun(1)
    state.failCancelSave = true
    await expect(cancelMonthlyPayrollMonthClose(1)).rejects.toThrow('模拟解除月结保存失败')
    expect(temporaryPeriods()).toHaveLength(2); expect(temporaryPeriods()[0].status).toBe('archived'); expect(historyCount()).toBe(4)
    state.failCancelSave = false
    await cancelMonthlyPayrollMonthClose(1)
    expect(temporaryPeriods()).toHaveLength(1); expect((await readTemporaryPayrollLedgerRows(sourceId))[0].earnings.backPay).toBe(100)
  })
  it('旧半完成历史缺少临时标记时继续旧流程，不补写临时或建立下月', async () => {
    await saveAutomaticMonthCloseHistory({ year: 2026, month: 8 })
    const saved = state.db!.prepare('SELECT id,field_configs_json FROM history_salary_periods').get()!
    const configs = JSON.parse(String(saved.field_configs_json)).filter((c: any) => c.salaryTypeId !== 'local-temporary')
    state.db!.prepare('UPDATE history_salary_periods SET field_configs_json=? WHERE id=?').run(JSON.stringify(configs), saved.id)
    await seedTemporaryClose()
    await archiveMonthlyPayrollRun(1)
    expect(historyCount()).toBe(3); expect(temporaryPeriods()).toHaveLength(1); expect(temporaryPeriods()[0].status).toBe('draft')
  })
  it('临时记录跨机本地整数 ID 改变不影响版本和内容校验', async () => {
    await seedTemporaryClose(); await archiveMonthlyPayrollRun(1)
    state.db!.exec('PRAGMA foreign_keys=OFF; UPDATE temporary_payroll_records SET period_id=period_id+1000; UPDATE temporary_payroll_periods SET id=id+1000; PRAGMA foreign_keys=ON;')
    await cancelMonthlyPayrollMonthClose(1)
    expect(temporaryPeriods()).toHaveLength(1); expect(temporaryPeriods()[0].id).toBeGreaterThan(1000); expect(historyCount()).toBe(0)
  })
})


it('临时历史独立类别不会与在职历史补入的通用类别形成歧义或被替换', async () => {
  const period = { year: 2025, month: 12 }, unitKey = 'u|测试学校'
  const temporary = { ...period, salaryTypeId: 'local-temporary', salaryCategory: '临时工资', batchId: '1', batchName: '临时工资',
    unitCode: 'u', unitName: '测试学校', name: temporaryCloseFixture.name, idCard: temporaryCloseFixture.idCard,
    values: { 工资类别名称: '临时工资' }, rawValues: {} }
  await savePeriod(unitKey, period, [temporary], [{ salaryTypeId: 'local-temporary', salaryCategory: '临时工资', columns: [] }], 'integrated')
  await savePeriod(unitKey, period, [{ ...temporary, salaryTypeId: 'file-active', salaryCategory: '在职工资', idCard: 'FICTIONAL-ACTIVE', values: { 工资类别名称: '在职工资' } }],
    [{ salaryTypeId: 'file-active', salaryCategory: '在职工资', columns: [] }], 'integrated', false, { replaceSalaryTypeIds: ['file-active'] })
  expect(state.db!.prepare('SELECT salary_type_id FROM history_salary_records ORDER BY id').all()).toEqual([
    { salary_type_id: 'local-temporary' }, { salary_type_id: 'file-active' }
  ])
})

it('十二月临时工资与正式工资同一次推进到次年一月', async () => {
  const legacy = vi.spyOn(temporaryClose, 'collectTemporaryMonthCloseSnapshot').mockImplementation(temporaryClose.captureLegacyTemporaryMonthCloseSnapshot)
  for (const name of names) state.db!.exec('UPDATE "' + name + '" SET "月份"=12')
  state.db!.exec('UPDATE monthly_payroll_runs SET month=12')
  await seedTemporaryClose(12)
  await archiveMonthlyPayrollRun(1)
  expect(temporaryPeriods().map(p => [p.year, p.month])).toEqual([[2026, 12], [2027, 1]])
  await cancelMonthlyPayrollMonthClose(1)
  expect(temporaryPeriods().map(p => [p.year, p.month])).toEqual([[2026, 12]])
})


it('允许无证件号码的临时人员完整封存，正式打印仍能通过完整性检查', async () => {
  const legacy = vi.spyOn(temporaryClose, 'collectTemporaryMonthCloseSnapshot').mockImplementation(temporaryClose.captureLegacyTemporaryMonthCloseSnapshot)
  const sourceId = await seedTemporaryClose()
  state.db!.prepare("UPDATE temporary_payroll_records SET id_card='' WHERE period_id=?").run(sourceId)
  await archiveMonthlyPayrollRun(1)
  const { listHistorySalaryRecords } = await import('../../src/main/services/historySalary')
  const historical = await listHistorySalaryRecords({ year: 2026, month: 8 })
  expect(historical).toHaveLength(4)
  expect(state.db!.prepare('SELECT raw_complete,valid_row_count,row_count FROM history_salary_periods').get()).toMatchObject({ raw_complete: 1, valid_row_count: 4, row_count: 4 })
  expect(historical.find(record => record.salaryTypeId === 'local-temporary')).toMatchObject({ name: temporaryCloseFixture.name, idCard: '' })
  const { loadIntegratedSalaryPrintSheets } = await import('../../src/main/services/monthly-payroll/integratedSalaryPrint')
  const sheets = await loadIntegratedSalaryPrintSheets({ year: 2026, month: 8 })
  expect(sheets.map(sheet => sheet.name)).toEqual(['在职工资', '退休工资', '其他工资'])
  expect(JSON.stringify(sheets)).not.toContain(temporaryCloseFixture.name)
})

// R-GZ-20261018-TEMP: dormant rows must not enter formal history or advance.
it('disabled unit closes and reverses formal salary without changing old temporary data', async () => {
  await seedTemporaryClose()
  const before = temporaryPeriods()
  const oldRows = state.db!.prepare('SELECT * FROM temporary_payroll_records').all()
  state.hasTemporaryStaff = false
  await archiveMonthlyPayrollRun(1)
  expect(temporaryPeriods()).toEqual(before)
  expect(state.db!.prepare('SELECT * FROM temporary_payroll_records').all()).toEqual(oldRows)
  expect(historyCount()).toBe(3)
  expect(Number(rows()[0].月份)).toBe(9)
  await cancelMonthlyPayrollMonthClose(1)
  expect(temporaryPeriods()).toEqual(before)
  expect(Number(rows()[0].月份)).toBe(8)
})

// R-SCHOOLHIRE-20261018: default production archive must leave independent periods untouched.
it('在职月结及反月结均不封存、复制或删除独立校聘月份', async () => {
  const sourceId = await seedTemporaryClose(8)
  await seedTemporaryClose(9)
  const before = temporaryPeriods()
  const beforeRows = await readTemporaryPayrollLedgerRows(sourceId)
  await archiveMonthlyPayrollRun(1)
  expect(historyCount()).toBe(3)
  expect(temporaryPeriods()).toEqual(before)
  expect(await readTemporaryPayrollLedgerRows(sourceId)).toEqual(beforeRows)
  await cancelMonthlyPayrollMonthClose(1)
  expect(temporaryPeriods()).toEqual(before)
  expect(await readTemporaryPayrollLedgerRows(sourceId)).toEqual(beforeRows)
})

it('R-SCHOOLHIRE-20261023 月结只推进月份，不创建下月台账', async () => {
  await seedTemporaryClose(7)
  const result = await closeTemporaryPayrollMonth({ outputId: await schoolHireOutput() })
  expect(result.nextPeriod).toBe('2026-08')
  expect(temporaryPeriods()).toHaveLength(1)
  const next = await getTemporaryPayrollLedger({})
  expect(next.period).toBe('2026-08')
  expect(next.rows).toEqual([])
  expect(next.importVersion).toBe(0)
})
