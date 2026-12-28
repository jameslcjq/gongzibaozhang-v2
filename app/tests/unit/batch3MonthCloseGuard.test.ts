import { DatabaseSync } from 'node:sqlite'
import { existsSync, mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { integratedActivePayFields, integratedActiveInsuranceFields } from '../../src/main/services/monthly-payroll/integratedPayrollRules'

const state = vi.hoisted(() => ({
  db: undefined as DatabaseSync | undefined,
  root: '',
  columns: [] as string[],
  failFinalArchiveUpdate: false
}))
const names = ['在职工资', '退休工资', '其他工资']

vi.mock('../../src/main/db/connection', () => ({
  getDatabase: async () => state.db,
  all: async (_db: unknown, sql: string, params: any[] = []) => state.db!.prepare(sql).all(...params),
  get: async (_db: unknown, sql: string, params: any[] = []) => state.db!.prepare(sql).get(...params),
  run: async (_db: unknown, sql: string, params: any[] = []) => {
    if (state.failFinalArchiveUpdate && sql.includes('SET archived_at = ?')) {
      throw new Error('模拟归档状态落库失败')
    }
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
  getWorksheetLocalColumns: () => state.columns.map((name) => ({ columnName: name, field: { name } }))
}))
vi.mock('../../src/main/services/worksheetTable', () => ({
  getWorksheetByName: (name: string) => ({ name }),
  tableNameOf: (sheet: any) => `"${sheet.name}"`,
  findColumnByName: (_sheet: unknown, name: string) => name
}))
vi.mock('../../src/main/services/unitSettings', () => ({
  readUnitSettings: async () => ({ unitImportCode: 'u', unitFullName: '测试学校', hasTemporaryStaff: false })
}))
vi.mock('../../src/main/config/paths', () => ({
  getSalaryPeriodOutputPath: (...parts: any[]) => join(state.root, 'archive', ...parts.map(String))
}))
vi.mock('../../src/main/services/mainLog', () => ({ appendMainLog: () => undefined }))
vi.mock('../../src/main/services/monthly-payroll/salaryHtmlPrintService', () => ({
  countReportSheetPrintPages: async () => 1
}))

import { archiveMonthlyPayrollRun } from '../../src/main/services/monthly-payroll/monthlyPayrollRuns'

function activeRow() {
  return state.db!.prepare('SELECT "业务年度" AS y, "月份" AS m, "补发工资" AS bp, "补扣工资" AS bd FROM "在职工资" WHERE id=1').get() as {
    y: string; m: string; bp: string; bd: string
  }
}

let files: { salary: string; social: string; insurance: string; voucher: string }

beforeEach(() => {
  state.root = mkdtempSync(join(tmpdir(), 'gzbz-batch3-mc-'))
  state.db = new DatabaseSync(':memory:')
  state.failFinalArchiveUpdate = false
  state.columns = [
    ...new Set([
      '业务年度', '月份', '姓名', '证件号码', '工资类别名称', '补扣工资', '当月个人所得税',
      '应发工资', '应发工资小计', '代扣工资', '代扣合计', '实发合计',
      ...integratedActivePayFields, ...integratedActiveInsuranceFields
    ])
  ]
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
    state.db.exec(`CREATE TABLE "${name}" (id INTEGER PRIMARY KEY, ${state.columns.map((column) => `"${column}" TEXT`).join(',')}, md_updated_at TEXT)`)
    state.db.prepare(
      `INSERT INTO "${name}" (id,"业务年度","月份","姓名","证件号码","工资类别名称","补发工资","补扣工资",md_updated_at) VALUES (1,'2026','8','甲','id-${name}','002事业','100','20','initial')`
    ).run()
  }
  mkdirSync(join(state.root, 'input'))
  files = {
    salary: join(state.root, 'input', '工资.xlsx'),
    social: join(state.root, 'input', '社保.xls'),
    insurance: join(state.root, 'input', '保险导入.xls'),
    voucher: join(state.root, 'input', '凭证.xlsx')
  }
  for (const file of Object.values(files)) writeFileSync(file, file)
  state.db.prepare(
    `INSERT INTO monthly_payroll_runs (id,year,month,unit_full_name,source_salary_path,source_social_path,insurance_import_path,voucher_import_path)
     VALUES (1,2026,8,?,?,?,?,?)`
  ).run('测试学校', files.salary, files.social, files.insurance, files.voucher)
})

afterEach(() => {
  state.db?.close()
  state.db = undefined
  rmSync(state.root, { recursive: true, force: true })
})

describe('第三批（04）：正式月结缺件阻断、可选件区分与重试不重复推进/不清下月调整', () => {
  function historyRecordCount(): number {
    if (!state.db!.prepare("SELECT 1 FROM sqlite_master WHERE name='history_salary_records'").get()) return 0
    return Number((state.db!.prepare('SELECT COUNT(*) AS n FROM history_salary_records').get() as { n: number }).n)
  }
  function batchCount(): number {
    return Number((state.db!.prepare('SELECT COUNT(*) AS n FROM operation_batches').get() as { n: number }).n)
  }

  it('必办社保件在磁盘缺失时直接阻断，不提前结转历史、不新增批次、不推进三张表', async () => {
    unlinkSync(files.insurance)
    await expect(archiveMonthlyPayrollRun(1)).rejects.toThrow('必办社保文件缺失或无效')
    expect(activeRow()).toEqual({ y: '2026', m: '8', bp: '100', bd: '20' })
    expect(historyRecordCount()).toBe(0)
    expect(batchCount()).toBe(0)
    const run = state.db!.prepare('SELECT archived_at FROM monthly_payroll_runs WHERE id=1').get() as { archived_at: string | null }
    expect(run.archived_at).toBeNull()
  })

  it('发版复核P1: 必办社保源文件或保险导入文件为 0 字节时直接阻断，不得归档或推进三张表', async () => {
    writeFileSync(files.social, '')
    await expect(archiveMonthlyPayrollRun(1)).rejects.toThrow('0 字节')
    expect(activeRow()).toEqual({ y: '2026', m: '8', bp: '100', bd: '20' })
    expect(historyRecordCount()).toBe(0)
    expect(batchCount()).toBe(0)

    writeFileSync(files.social, 'valid-social-content')
    writeFileSync(files.insurance, '')
    await expect(archiveMonthlyPayrollRun(1)).rejects.toThrow('0 字节')
    expect(activeRow()).toEqual({ y: '2026', m: '8', bp: '100', bd: '20' })
    expect(historyRecordCount()).toBe(0)
    expect(batchCount()).toBe(0)
  })

  it('已登记的报账文件（如凭证）在磁盘缺失时直接阻断，不得静默丢弃或提前封存历史', async () => {
    unlinkSync(files.voucher)
    await expect(archiveMonthlyPayrollRun(1)).rejects.toThrow('已登记的报账文件缺失或无效')
    expect(activeRow()).toEqual({ y: '2026', m: '8', bp: '100', bd: '20' })
    expect(historyRecordCount()).toBe(0)
    expect(batchCount()).toBe(0)
    expect(existsSync(files.social)).toBe(true)
    expect(existsSync(files.insurance)).toBe(true)
  })

  it('无需生成的可选件（路径为空）正常跳过；中断后重试复用已归档件，不重复推进且不清除下月新录调整', async () => {
    // 模拟第一次月结：结转历史 + 归档文件 + 推进三张表到 9 月均完成，但在最终写入 archived_at 时失败中断
    state.failFinalArchiveUpdate = true
    await expect(archiveMonthlyPayrollRun(1)).rejects.toThrow('模拟归档状态落库失败')
    state.failFinalArchiveUpdate = false

    // 确认三张表已推进到 9 月且 8 月补发/补扣已清零
    expect(activeRow().y).toBe('2026')
    expect(activeRow().m).toBe('9')
    expect(Number(activeRow().bp)).toBe(0)
    expect(Number(activeRow().bd)).toBe(0)

    // 用户在 9 月录入了新的补发/补扣调整
    state.db!.prepare(`UPDATE "在职工资" SET "补发工资"='350', "补扣工资"='45' WHERE id=1`).run()

    // 重试月结：复用已归档文件，不报错，不再次推进到 10 月，且不清除 9 月已录入的补发/补扣
    const archived = await archiveMonthlyPayrollRun(1)
    expect(archived.run.archivedAt).toBeTruthy()
    expect(archived.files.some((f) => f.includes('保险导入') && existsSync(f))).toBe(true)
    expect(archived.files.some((f) => f.includes('凭证') && existsSync(f))).toBe(true)
    expect(activeRow()).toEqual({ y: '2026', m: '9', bp: '350', bd: '45' })
  })
})
