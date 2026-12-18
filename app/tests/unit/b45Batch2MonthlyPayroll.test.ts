import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import * as XLSX from 'xlsx'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  db: undefined as DatabaseSync | undefined,
  tempDir: ''
}))

vi.mock('electron', () => ({
  app: { isPackaged: true, getName: () => 'test', getVersion: () => '2.6.63', getPath: () => '/tmp' },
  dialog: {},
  ipcMain: {}
}))

vi.mock('../../src/main/db/connection', async (original) => {
  const actual = await original<typeof import('../../src/main/db/connection')>()
  return {
    ...actual,
    getDatabase: async () => state.db as never,
    all: async (db: DatabaseSync, sql: string, params: unknown[] = []) => db.prepare(sql).all(...(params as never[])),
    get: async (db: DatabaseSync, sql: string, params: unknown[] = []) => db.prepare(sql).get(...(params as never[])),
    run: async (db: DatabaseSync, sql: string, params: unknown[] = []) => { db.prepare(sql).run(...(params as never[])) },
    exec: async (db: DatabaseSync, sql: string) => { db.exec(sql) }
  }
})

import { ensureHistorySalarySchema } from '../../src/main/db/historySalarySchema'
import { toPayrollPeriod, parsePeriodInt } from '../../src/main/services/monthly-payroll/payrollPeriod'
import { parseSalaryWorkbook } from '../../src/main/services/monthly-payroll/monthlyPayrollParsers'
import { buildSalaryPageSummaryScript, buildPrintSalaryScript, buildWriteTaxScript } from '../../src/main/services/monthly-payroll/salaryPrintScripts'
import { reconcileActiveBackpayPeople } from '../../src/main/services/monthly-payroll/monthlyPayrollReconciliationCore'
import { buildActiveSalaryChangeFile } from '../../src/main/services/monthly-payroll/activeSalaryChangeFile'
import { buildRetireeHousingChangeFile } from '../../src/main/services/monthly-payroll/retireeHousingChangeFile'
import { readConfirmedIdentityAliasMap } from '../../src/main/services/monthly-payroll/monthlyPayrollIdentityAliases'
import { deleteMonthlyPayrollRun, listMonthlyPayrollRuns } from '../../src/main/services/monthly-payroll/monthlyPayrollRuns'
import { buildSalaryImportWorkbookSheets } from '../../src/main/services/monthly-payroll/salaryImportWorkbook'
import { getWorksheetLocalColumns } from '../../src/main/db/schema'
import { getWorksheetByName, tableNameOf } from '../../src/main/services/worksheetTable'

function createActiveTableInMemory(db: DatabaseSync) {
  const ws = getWorksheetByName('在职工资')
  const cols = getWorksheetLocalColumns(ws)
  const colDefs = cols.map((c) => `"${c.columnName.replace(/"/g, '""')}" TEXT`).join(', ')
  db.exec(`CREATE TABLE ${tableNameOf(ws)} (id INTEGER PRIMARY KEY AUTOINCREMENT, ${colDefs}, sync_uid TEXT)`)
  return { ws, cols }
}

describe('B45 Batch 2 回归测试：月度工资别名、002数币分表、基准封存、公式错误阻断与期间解析', () => {
  beforeEach(async () => {
    state.tempDir = mkdtempSync(join(tmpdir(), 'b45-batch2-'))
    state.db = new DatabaseSync(':memory:')
    await ensureHistorySalarySchema(state.db as never)
    state.db.exec(`
      CREATE TABLE app_settings (key TEXT PRIMARY KEY, value TEXT, updated_at TEXT);
      INSERT INTO app_settings (key, value) VALUES ('unit', '{"unitFullName":"测试小学","unitImportCode":"001"}');
      CREATE TABLE "学校对照表" (id INTEGER PRIMARY KEY AUTOINCREMENT, "预算单位编码" TEXT, "学校全称" TEXT);
      INSERT INTO "学校对照表" ("预算单位编码", "学校全称") VALUES ('001', '测试小学');
      CREATE TABLE monthly_payroll_identity_aliases (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        worksheet_name TEXT NOT NULL,
        source_name TEXT,
        source_id_card TEXT NOT NULL,
        target_name TEXT,
        target_id_card TEXT NOT NULL,
        confirmed_at TEXT,
        updated_at TEXT,
        UNIQUE(worksheet_name, source_id_card, target_id_card)
      );
    `)
    createActiveTableInMemory(state.db)
  })

  afterEach(() => {
    state.db?.close()
    if (state.tempDir) rmSync(state.tempDir, { recursive: true, force: true })
  })

  it('R-GZ-20261128-28: parsePeriodInt 将 "1.0" 解析为 1 月而非 10 月，拒绝负数与带小数非零月份', () => {
    expect(parsePeriodInt('1.0')).toBe(1)
    expect(parsePeriodInt('02.00')).toBe(2)
    expect(parsePeriodInt('11月')).toBe(11)
    expect(parsePeriodInt('2026年')).toBe(2026)
    expect(parsePeriodInt('-1')).toBe(0)
    expect(parsePeriodInt('1.5')).toBe(0)
    expect(toPayrollPeriod('2026', '1.0')).toEqual({ year: 2026, month: 1 })
  })

  it('R-GZ-20261128-26: Excel COM 回写个税脚本末行号加上 UsedRange.Row - 1 偏移，避免顶部空行漏写末行人员', () => {
    const writeScript = buildWriteTaxScript({
      salaryWorkbookPath: 'C:/tmp/salary.xlsx',
      taxByIdCard: { 'TEST-ID-01': 12.34 }
    })
    expect(writeScript).toContain('$usedRange.Row + $usedRange.Rows.Count - 1')

    const printScript = buildPrintSalaryScript({
      salaryWorkbookPath: 'C:/tmp/salary.xlsx',
      salarySheetNames: ['公办在职'],
      paper: 'A4',
      printerName: '',
      profile: { scale: 100, offsetXMm: 0, offsetYMm: 0 } as never,
      taxByIdCard: { 'TEST-ID-01': 12.34 }
    })
    expect(printScript).toContain('$usedRange.Row + $usedRange.Rows.Count - 1')
    expect(buildSalaryPageSummaryScript).toBeTypeOf('function')
  })

  it('R-GZ-20261128-22: 工资表 Excel 含公式错误或带金额行的无效/科学计数法身份证号时明确阻断，不静默转 0 或丢人', async () => {
    const errWb = XLSX.utils.book_new()
    const activeSheet = XLSX.utils.aoa_to_sheet([
      ['序号', '部门', '身份证号', '卡号', '姓名', '岗位工资', '薪级工资'],
      [1, '小学', '110101199003070000', '62220000', '测试甲', 2000, 1000],
      ['', '', '', '', '合计', 2000, 1000]
    ])
    // 构造公式报错单元格 #REF!
    activeSheet['F2'] = { t: 'e', v: 0x17, w: '#REF!' } as never
    XLSX.utils.book_append_sheet(errWb, activeSheet, '公办在职')
    const errPath = join(state.tempDir, 'err-formula.xlsx')
    writeFileSync(errPath, XLSX.write(errWb, { type: 'buffer', bookType: 'xlsx' }))
    await expect(parseSalaryWorkbook(errPath)).rejects.toThrow(/公式错误|#REF!|无效/)

    const badIdWb = XLSX.utils.book_new()
    const rows = Array.from({ length: 3 }, () => new Array(29).fill(0))
    rows[0] = ['序号', '部门', '身份证号', '卡号', '姓名', '岗位工资']
    rows[1][0] = 1
    rows[1][2] = '3.21E+17'
    rows[1][4] = '测试科学计数'
    rows[1][5] = 2500
    rows[1][18] = 2500
    rows[1][28] = 2500
    rows[2][4] = '合计'
    rows[2][5] = 2500
    rows[2][18] = 2500
    rows[2][28] = 2500
    XLSX.utils.book_append_sheet(badIdWb, XLSX.utils.aoa_to_sheet(rows), '公办在职')
    const badIdPath = join(state.tempDir, 'bad-id.xlsx')
    writeFileSync(badIdPath, XLSX.write(badIdWb, { type: 'buffer', bookType: 'xlsx' }))
    await expect(parseSalaryWorkbook(badIdPath)).rejects.toThrow(/身份证|证件/)
  })

  it('R-GZ-20261128-25: 本地模式按人补发核对双向检测本地在职工资漏进补发工资页的人员', () => {
    const result = reconcileActiveBackpayPeople({
      dataSourceMode: 'integrated',
      sheets: [{ name: '补发工资', columns: ['证件号码'], rows: [] }],
      activeRows: [
        {
          idCard: 'TEST-MISS-01',
          name: '漏列人员',
          values: { 补发工资: 300, 补扣工资: 0 }
        }
      ]
    })
    expect(result.issues.length).toBeGreaterThan(0)
    expect(result.issues[0].message).toContain('漏列人员')
  })

  it('R-GZ-20261128-04: 上月仅有独立校聘月结（sealed=0 且仅含 local-temporary）时，在职变动与退休房补变动均判定为缺上月封存基准而非 0 人全量新增', async () => {
    const r = state.db!.prepare(
      `INSERT INTO history_salary_periods (unit_key, unit_code, unit_name, year, month, row_count, valid_row_count, raw_complete, salary_categories, field_configs_json, snapshot_source, sealed)
       VALUES ('001|测试小学', '001', '测试小学', 2026, 10, 1, 1, 1, '["校聘工资"]', '[]', 'integrated', 0)`
    ).run()
    state.db!.prepare(
      `INSERT INTO history_salary_records (period_id, salary_type_id, salary_category, batch_id, batch_name, unit_code, unit_name, name, id_card, row_index, values_json, raw_json)
       VALUES (?, 'local-temporary', '校聘工资', 'schoolhire-close:2026-09:v1', '202609校聘工资', '001', '测试小学', '校聘甲', 'TEST-SH-01', 0, '{"姓名":"校聘甲"}', '{}')`
    ).run(r.lastInsertRowid)

    const wsActive = getWorksheetByName('在职工资')
    const activeCols = Object.fromEntries(getWorksheetLocalColumns(wsActive).map((c) => [c.field.name, c.columnName]))
    const activeChange = await buildActiveSalaryChangeFile({
      period: { year: 2026, month: 11 },
      activeRawRows: [
        {
          id: 1,
          [activeCols['姓名']]: '在职甲',
          [activeCols['证件号码']]: 'TEST-AC-01',
          [activeCols['工资类别编码']]: '002',
          [activeCols['工资批次编码']]: '001',
          [activeCols['岗位工资']]: 2600
        }
      ],
      unit: { unitImportCode: '001', unitFullName: '测试小学' }
    })
    expect(activeChange.workbookSheets).toEqual([])
    expect(activeChange.warnings.some((w) => w.includes('封存'))).toBe(true)

    const wsRet = getWorksheetByName('退休工资')
    const retCols = Object.fromEntries(getWorksheetLocalColumns(wsRet).map((c) => [c.field.name, c.columnName]))
    const retChange = await buildRetireeHousingChangeFile({
      period: { year: 2026, month: 11 },
      retiredRawRows: [
        {
          id: 1,
          [retCols['姓名']]: '退休甲',
          [retCols['证件号码']]: 'TEST-RT-01',
          [retCols['工资类别编码']]: '006',
          [retCols['工资类别名称']]: '006事业退休',
          [retCols['工资批次编码']]: '001',
          [retCols['住房补贴']]: 420
        }
      ],
      unit: { unitImportCode: '001', unitFullName: '测试小学' }
    })
    expect(retChange.workbookSheets).toEqual([])
    expect(retChange.warnings.length).toBeGreaterThan(0)
  })

  it('R-GZ-20261128-03 & R-GZ-20261128-02: 工资导入表将数币 002 交通费独立拆出 002-002 工作表且保留备注一；身份别名一对多冲突抛错拦截', async () => {
    const wsActive = getWorksheetByName('在职工资')
    const cols = Object.fromEntries(getWorksheetLocalColumns(wsActive).map((c) => [c.field.name, c.columnName]))
    const insertSql = `INSERT INTO ${tableNameOf(wsActive)} ("${cols['单位编码']}", "${cols['单位名称']}", "${cols['工资类别编码']}", "${cols['工资类别名称']}", "${cols['业务年度']}", "${cols['月份']}", "${cols['姓名']}", "${cols['证件号码']}", "${cols['工资批次编码']}", "${cols['工资批次名称']}", "${cols['内设部门编码']}", "${cols['内设部门名称']}", "${cols['备注一']}") VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    // 同一员工拥有 001 普通工资与 002 数币交通费两批记录，且 001 有既有非乡镇备注
    state.db!.prepare(insertSql).run('001', '测试小学', '002', '002事业', '2026', '11', '数币老师', 'TEST-DC-01', '001', '工资', 'D01', '小学部', '特岗补助')
    state.db!.prepare(insertSql).run('001', '测试小学', '002', '002事业', '2026', '11', '数币老师', 'TEST-DC-01', '002', '数币交通费', 'D01', '小学部', '')

    const sheets = await buildSalaryImportWorkbookSheets(
      {
        active: {},
        survivor: {},
        survivorPeople: [],
        activePeople: [
          {
            idCard: 'TEST-DC-01',
            name: '数币老师',
            account: '62220000',
            rowNumber: 2,
            values: {
              岗位工资: 2600,
              交通费: 300,
              其他一: 200
            }
          }
        ]
      },
      { includedFields: ['岗位工资', '交通费', '其他一'], includedIdCards: ['TEST-DC-01'] }
    )

    const sheetNames = sheets.map((s) => s.name)
    expect(sheetNames).toContain('002')
    expect(sheetNames).toContain('002-002')
    const batch001Sheet = sheets.find((s) => s.name === '002')!
    const batch002Sheet = sheets.find((s) => s.name === '002-002')!
    // 002-002 表的批次编码列（第 9 列，索引 8）必须为 '002'
    expect(batch002Sheet.aoa[1][8]).toBe('002')
    // 001 表保留已有非空备注「特岗补助」，不被硬覆写为「乡镇补贴」
    const remarkIdx001 = batch001Sheet.aoa[0].findIndex((h) => String(h).includes('备注一'))
    expect(batch001Sheet.aoa[1][remarkIdx001]).toBe('特岗补助')

    // 身份别名一对多冲突拦截
    state.db!.prepare(
      `INSERT INTO monthly_payroll_identity_aliases (worksheet_name, source_id_card, target_id_card) VALUES ('在职工资', 'SRC-DUP', 'TGT-1'), ('在职工资', 'SRC-DUP', 'TGT-2')`
    ).run()
    await expect(readConfirmedIdentityAliasMap('在职工资')).rejects.toThrow(/冲突|多条/)
  })

  it('R-GZ-20261128-24 & R-GZ-20261128-27: 禁止删除已推送或待人工核实的工资报账记录；在职实发为 0 时不重复累加遗补实发', async () => {
    state.db!.exec(`
      CREATE TABLE monthly_payroll_runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        year INTEGER, month INTEGER, unit_full_name TEXT,
        active_count INTEGER, survivor_count INTEGER, retired_housing_count INTEGER,
        salary_total REAL, withholding_total REAL, tax_total REAL, actual_pay REAL,
        active_actual_pay REAL, survivor_actual_pay REAL, retired_housing_actual_pay REAL, retired_housing REAL,
        source_salary_path TEXT, source_social_path TEXT, source_tax_path TEXT,
        insurance_import_path TEXT, voucher_import_path TEXT, salary_import_path TEXT,
        payroll_backpay_path TEXT, retired_salary_import_path TEXT, retired_backpay_path TEXT,
        push_file_results TEXT, report_fingerprint TEXT, tax_field TEXT, data_source_mode TEXT,
        archived_at TEXT, archive_dir TEXT, archive_manifest TEXT, report_snapshot TEXT,
        insurance_push_status TEXT DEFAULT 'not-pushed',
        insurance_pushed_at TEXT,
        voucher_push_status TEXT DEFAULT 'not-pushed',
        voucher_pushed_at TEXT,
        salary_push_status TEXT DEFAULT 'not-pushed',
        salary_pushed_at TEXT,
        salary_review_status TEXT DEFAULT 'not-reviewed',
        salary_reviewed_at TEXT,
        is_outdated INTEGER DEFAULT 0,
        outdated_at TEXT,
        outdated_reason TEXT,
        quota_match_local_summary TEXT,
        salary_tables_fingerprint TEXT,
        sync_uid TEXT,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP
      );
    `)
    const ins = state.db!.prepare(
      `INSERT INTO monthly_payroll_runs (year, month, unit_full_name, actual_pay, active_actual_pay, survivor_actual_pay, retired_housing_actual_pay, retired_housing, voucher_push_status)
       VALUES (2026, 11, '测试小学', 1200, 0, 1200, 0, 0, 'unknown')`
    ).run()
    await expect(deleteMonthlyPayrollRun(Number(ins.lastInsertRowid))).rejects.toThrow(/推送|待人工核实/)

    const insReview = state.db!.prepare(
      `INSERT INTO monthly_payroll_runs (year, month, unit_full_name, actual_pay, active_actual_pay, survivor_actual_pay, retired_housing_actual_pay, retired_housing, salary_review_status)
       VALUES (2026, 10, '测试小学', 800, 800, 0, 0, 0, 'success')`
    ).run()
    await expect(deleteMonthlyPayrollRun(Number(insReview.lastInsertRowid))).rejects.toThrow(/推送|待人工核实/)

    const runs = await listMonthlyPayrollRuns()
    expect(runs).toHaveLength(2)
    const novRun = runs.find((r) => r.month === 11)!
    expect(novRun.activeActualPay).toBe(0)
    expect(novRun.survivorActualPay).toBe(1200)
    expect(novRun.activeActualPay + novRun.survivorActualPay + novRun.retiredHousingActualPay).toBe(1200)
  })
})
