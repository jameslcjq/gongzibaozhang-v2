import { DatabaseSync } from 'node:sqlite'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import ts from 'typescript'

const state = vi.hoisted(() => ({
  db: null as DatabaseSync | null,
}))

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getName: () => 'gongzibaozhang-test',
    getVersion: () => '2.6.63',
    getPath: () => '/tmp',
  },
  dialog: {},
  ipcMain: { handle: () => undefined },
  session: { fromPartition: () => ({}) },
}))

vi.mock('../../src/main/db/connection', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/main/db/connection')>()
  return {
    ...actual,
    getDatabase: async () => state.db as never,
    getDatabaseSync: () => state.db as never,
    all: async (_db: unknown, sql: string, params: unknown[] = []) =>
      state.db!.prepare(sql).all(...(params as never[])),
    get: async (_db: unknown, sql: string, params: unknown[] = []) =>
      state.db!.prepare(sql).get(...(params as never[])),
    run: async (_db: unknown, sql: string, params: unknown[] = []) => {
      state.db!.prepare(sql).run(...(params as never[]))
    },
    runWithLastId: async (_db: unknown, sql: string, params: unknown[] = []) => {
      const r = state.db!.prepare(sql).run(...(params as never[]))
      return { lastId: Number(r.lastInsertRowid), changes: Number(r.changes) }
    },
    exec: async (_db: unknown, sql: string) => {
      state.db!.exec(sql)
    },
    tableExists: async (_db: unknown, tableName: string) => {
      const row = state.db!
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
        .get(tableName)
      return Boolean(row)
    },
    refreshAllPersonnelStatuses: async () => undefined,
    refreshPersonnelStatusesWithoutSyncNoise: async () => undefined,
  }
})

import { readWorksheetMetadata } from '../../src/main/db/metadata'
import { getWorksheetLocalColumns, quoteIdentifier } from '../../src/main/db/schema'
import { getWorksheetByName } from '../../src/main/services/worksheetTable'
import { missingSourceMessage } from '../../src/main/services/monthly-payroll/monthlyPayrollPeriodChecks'
import { generateMonthlyPayrollReportView, preprocessMonthlyPayroll } from '../../src/main/services/monthly-payroll/monthlyPayroll'
import { wipeAllWorksheetData } from '../../src/main/services/worksheetRecords'
import { listRecycleBinBatches, restoreRecycleBinBatch } from '../../src/main/services/operationLog'
import { increaseTownshipYears } from '../../src/main/services/township-allowance/townshipAllowance'
import { modules as appModules } from '../../src/renderer/src/appModules'
import { buildVoucherCheckScript } from '../../src/renderer/src/integration/voucherCheckScript'
import { buildAutoVoucherGenerateScript } from '../../src/renderer/src/integration/autoVoucherGenerateScript'
import { buildAutoVoucherEntryScript } from '../../src/renderer/src/integration/autoVoucherEntryScript'

function createTestDatabase(): DatabaseSync {
  const db = new DatabaseSync(':memory:')
  db.exec('PRAGMA foreign_keys = ON')
  for (const ws of readWorksheetMetadata()) {
    const colDefs = getWorksheetLocalColumns(ws)
      .map((c) => `${quoteIdentifier(c.columnName)} TEXT`)
      .join(', ')
    db.exec(
      `CREATE TABLE IF NOT EXISTS ${quoteIdentifier(ws.name)} (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ${colDefs ? `${colDefs},` : ''}
        raw_json TEXT,
        sync_uid TEXT,
        md_rowid TEXT,
        md_ctime TEXT,
        md_utime TEXT,
        md_updated_at TEXT
      )`
    )
  }
  db.exec(`
    CREATE TABLE operation_batches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      kind TEXT NOT NULL,
      target_type TEXT,
      target_name TEXT,
      period_year INTEGER,
      period_month INTEGER,
      operator TEXT,
      reason TEXT,
      meta_json TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      sync_uid TEXT
    );
    CREATE TABLE record_change_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      batch_id INTEGER NOT NULL,
      table_name TEXT NOT NULL,
      worksheet_name TEXT,
      record_id INTEGER,
      action TEXT NOT NULL,
      before_values TEXT,
      after_values TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      sync_uid TEXT
    );
    CREATE TABLE file_operation_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      batch_id INTEGER,
      operation TEXT,
      source_path TEXT,
      target_path TEXT,
      file_sha256 TEXT,
      meta_json TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE sync_runtime_flags (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE sync_local_state (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE import_batch_rows (id INTEGER PRIMARY KEY AUTOINCREMENT);
    CREATE TABLE import_batches (id INTEGER PRIMARY KEY AUTOINCREMENT);
    CREATE TABLE import_logs (id INTEGER PRIMARY KEY AUTOINCREMENT);
    CREATE TABLE workflow_runs (id INTEGER PRIMARY KEY AUTOINCREMENT);
    CREATE TABLE personnel_status_index (id INTEGER PRIMARY KEY AUTOINCREMENT);
    CREATE TABLE app_settings (
      key TEXT PRIMARY KEY,
      value TEXT,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      sync_uid TEXT
    );
    CREATE TABLE monthly_payroll_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      unit_key TEXT,
      unit_full_name TEXT,
      year INTEGER NOT NULL,
      month INTEGER NOT NULL,
      archived_at TEXT,
      is_outdated INTEGER DEFAULT 0,
      outdated_at TEXT,
      outdated_reason TEXT,
      insurance_push_status TEXT,
      voucher_push_status TEXT,
      salary_push_status TEXT,
      sync_uid TEXT
    );
    CREATE TABLE history_salary_periods (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      unit_key TEXT NOT NULL,
      unit_name TEXT,
      year INTEGER NOT NULL,
      month INTEGER NOT NULL,
      row_count INTEGER DEFAULT 0,
      valid_row_count INTEGER DEFAULT 0,
      snapshot_source TEXT DEFAULT 'local',
      sealed INTEGER DEFAULT 1,
      sync_uid TEXT
    );
    CREATE TABLE history_salary_records (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      period_id INTEGER NOT NULL REFERENCES history_salary_periods(id) ON DELETE CASCADE,
      salary_type_id TEXT,
      salary_type_name TEXT,
      id_card TEXT,
      person_name TEXT,
      fields_json TEXT,
      raw_json TEXT,
      sync_uid TEXT
    );
    CREATE TABLE temporary_payroll_periods (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      unit_key TEXT NOT NULL,
      year INTEGER NOT NULL,
      month INTEGER NOT NULL,
      version INTEGER NOT NULL DEFAULT 1,
      is_current INTEGER NOT NULL DEFAULT 1,
      archived_at TEXT,
      sync_uid TEXT
    );
    CREATE TABLE temporary_payroll_records (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      period_id INTEGER NOT NULL REFERENCES temporary_payroll_periods(id) ON DELETE CASCADE,
      person_name TEXT,
      id_card TEXT,
      sync_uid TEXT
    );
    CREATE TABLE temporary_payroll_reconciliations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      period_id INTEGER NOT NULL REFERENCES temporary_payroll_periods(id) ON DELETE CASCADE,
      status TEXT,
      sync_uid TEXT
    );
    CREATE TABLE reimbursement_batch (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      batch_no TEXT NOT NULL UNIQUE,
      reimbursement_date TEXT,
      sync_uid TEXT
    );
    CREATE TABLE invoice (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      invoice_code TEXT DEFAULT '',
      invoice_no TEXT,
      invoice_date TEXT,
      reimbursement_date TEXT,
      check_code TEXT,
      amount REAL,
      tax_amount REAL,
      total_amount REAL,
      seller_name TEXT,
      seller_tax_no TEXT,
      buyer_name TEXT,
      buyer_tax_no TEXT,
      invoice_type TEXT,
      status TEXT DEFAULT '待报销',
      batch_no TEXT,
      reimbursement_subject TEXT,
      dept_eco_class TEXT,
      summary TEXT,
      remark TEXT,
      file_path TEXT DEFAULT '',
      file_hash TEXT,
      payee_type TEXT,
      reimburser_name TEXT,
      payee_name TEXT,
      pay_amount REAL,
      payee_bank TEXT,
      payee_account TEXT,
      payee_match_status TEXT,
      qr_raw TEXT,
      ocr_raw TEXT,
      verify_status TEXT,
      verify_source TEXT,
      amount_source TEXT,
      amount_kind TEXT,
      import_status TEXT,
      dup_warning_id INTEGER,
      notes TEXT DEFAULT '',
      sync_uid TEXT
    );
    CREATE TABLE reimbursement_source_item (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      batch_id INTEGER NOT NULL REFERENCES reimbursement_batch(id) ON DELETE CASCADE,
      invoice_id INTEGER REFERENCES invoice(id) ON DELETE CASCADE,
      sync_uid TEXT
    );
    CREATE TABLE account_subject (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT,
      default_summary TEXT,
      dept_eco_class TEXT
    );
    CREATE TABLE bank_account (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      payee_name TEXT,
      payee_bank TEXT,
      payee_account TEXT UNIQUE
    );
    CREATE TABLE mobile_invoice_captures (
      id TEXT PRIMARY KEY,
      invoice_code TEXT,
      invoice_no TEXT,
      issue_date TEXT,
      check_code TEXT,
      amount_without_tax REAL,
      tax_amount REAL,
      total_amount REAL,
      seller_name TEXT,
      seller_tax_no TEXT,
      buyer_name TEXT,
      buyer_tax_no TEXT,
      invoice_type TEXT,
      account_subject TEXT,
      reimburser_name TEXT,
      remark TEXT,
      qr_raw TEXT,
      verify_status TEXT,
      verify_provider TEXT,
      verify_result_json TEXT,
      raw_json TEXT,
      attachments_json TEXT,
      status TEXT DEFAULT 'pending',
      sync_state TEXT DEFAULT 'pending',
      imported_invoice_id INTEGER,
      local_invoice_id INTEGER,
      imported_at TEXT,
      synced_at TEXT DEFAULT CURRENT_TIMESTAMP,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
  `)
  return db
}

function extractScriptDeclarations(scriptSource: string, fnNames: string[], varNames: string[] = []): string {
  const sf = ts.createSourceFile('script.js', scriptSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
  const wantedFns = new Set(fnNames)
  const wantedVars = new Set(varNames)
  const chunks: string[] = []
  const visit = (node: ts.Node) => {
    if (ts.isFunctionDeclaration(node) && node.name && wantedFns.has(node.name.text)) {
      chunks.push(node.getText(sf))
      return
    }
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && wantedVars.has(node.name.text)) {
      chunks.push(`const ${node.getText(sf)};`)
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return chunks.join('\n')
}

describe('B45 Batch 7 — 用户拍板确认的 7 项业务口径回归', () => {
  beforeEach(() => {
    state.db = createTestDatabase()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
    state.db?.close()
    state.db = null
  })

  it('R-GZ-20261128-01: 默认工资表模式未放工资表 Excel 时前后端立即阻断，且绝不清零本地补扣工资', async () => {
    const now = new Date()
    const year = now.getFullYear()
    const month = now.getMonth() + 1
    state.db!
      .prepare(
        `INSERT INTO "在职工资" ("姓名", "证件号码", "业务年度", "月份", "补扣工资", sync_uid)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run('甲虚构', '320000199001010000', String(year), String(month), '350', 'uid-active-1')

    const msg = missingSourceMessage({
      year,
      month,
      dataSourceMode: 'salary-workbook',
      socialSecurityWorkbookPath: 'C:/fake/社保.xls',
    })
    expect(msg).toContain('当前为 Excel 工资表模式')
    expect(
      missingSourceMessage({
        year,
        month,
        dataSourceMode: 'integrated',
      })
    ).toBeNull()

    const preRes = await preprocessMonthlyPayroll({
      monthlyPayroll: {
        year,
        month,
        dataSourceMode: 'salary-workbook',
        socialSecurityWorkbookPath: 'C:/fake/社保.xls',
      },
    })
    expect(preRes.ok).toBe(false)
    expect(preRes.warnings.join(' ')).toContain('当前为 Excel 工资表模式')

    await expect(
      generateMonthlyPayrollReportView({
        year,
        month,
        dataSourceMode: 'salary-workbook',
        socialSecurityWorkbookPath: 'C:/fake/社保.xls',
      })
    ).rejects.toThrow('当前为 Excel 工资表模式')

    const row = state.db!
      .prepare(`SELECT "补扣工资" AS deduction FROM "在职工资" WHERE sync_uid = 'uid-active-1'`)
      .get() as { deduction: string }
    expect(row.deduction).toBe('350')
  })

  it('R-GZ-20261128-05: 危险操作彻底重置本机业务数据后，回收站可按父子表外键拓扑完整恢复且保留基础对照表', async () => {
    const schoolFirstCol = getWorksheetLocalColumns(getWorksheetByName('学校对照表'))[0].columnName
    state.db!
      .prepare(`INSERT INTO "学校对照表" (${quoteIdentifier(schoolFirstCol)}, sync_uid) VALUES (?, ?)`)
      .run('虚构实验小学', 'uid-school-1')
    state.db!
      .prepare(`INSERT INTO "在职工资" ("姓名", "证件号码", "业务年度", "月份", sync_uid) VALUES (?, ?, ?, ?, ?)`)
      .run('乙虚构', '320000199202020000', '2026', '11', 'uid-active-2')
    state.db!
      .prepare(`INSERT INTO app_settings (key, value, sync_uid) VALUES ('unit', ?, 'uid-unit')`)
      .run(JSON.stringify({ unitFullName: '虚构实验小学', unitImportCode: '099001' }))

    state.db!
      .prepare(
        `INSERT INTO history_salary_periods (id, unit_key, unit_name, year, month, row_count, valid_row_count, sync_uid)
         VALUES (10, '099001', '虚构实验小学', 2026, 10, 1, 1, 'uid-hp-10')`
      )
      .run()
    state.db!
      .prepare(
        `INSERT INTO history_salary_records (id, period_id, salary_type_id, salary_type_name, id_card, person_name, fields_json, raw_json, sync_uid)
         VALUES (100, 10, '2', '事业', '320000199202020000', '乙虚构', '{}', '{}', 'uid-hr-100')`
      )
      .run()

    state.db!
      .prepare(
        `INSERT INTO temporary_payroll_periods (id, unit_key, year, month, version, is_current, sync_uid)
         VALUES (20, '099001', 2026, 11, 1, 1, 'uid-tp-20')`
      )
      .run()
    state.db!
      .prepare(
        `INSERT INTO temporary_payroll_records (id, period_id, person_name, id_card, sync_uid)
         VALUES (200, 20, '丙临聘', '320000199303030000', 'uid-tr-200')`
      )
      .run()
    state.db!
      .prepare(
        `INSERT INTO temporary_payroll_reconciliations (id, period_id, status, sync_uid)
         VALUES (201, 20, 'matched', 'uid-trec-201')`
      )
      .run()

    state.db!
      .prepare(`INSERT INTO reimbursement_batch (id, batch_no, reimbursement_date, sync_uid) VALUES (30, 'BX-TEST-01', '2026-11-15', 'uid-rb-30')`)
      .run()
    state.db!
      .prepare(`INSERT INTO invoice (id, invoice_code, invoice_no, total_amount, pay_amount, sync_uid) VALUES (300, '', '26322000000000000001', 200, 200, 'uid-inv-300')`)
      .run()
    state.db!
      .prepare(`INSERT INTO reimbursement_source_item (id, batch_id, invoice_id, sync_uid) VALUES (301, 30, 300, 'uid-rsi-301')`)
      .run()

    await wipeAllWorksheetData()

    expect((state.db!.prepare(`SELECT COUNT(*) AS c FROM "学校对照表"`).get() as { c: number }).c).toBe(1)
    expect((state.db!.prepare(`SELECT COUNT(*) AS c FROM "在职工资"`).get() as { c: number }).c).toBe(0)
    expect((state.db!.prepare(`SELECT COUNT(*) AS c FROM history_salary_records`).get() as { c: number }).c).toBe(0)
    expect((state.db!.prepare(`SELECT COUNT(*) AS c FROM temporary_payroll_reconciliations`).get() as { c: number }).c).toBe(0)
    expect((state.db!.prepare(`SELECT COUNT(*) AS c FROM reimbursement_source_item`).get() as { c: number }).c).toBe(0)
    expect((state.db!.prepare(`SELECT COUNT(*) AS c FROM app_settings WHERE key = 'unit'`).get() as { c: number }).c).toBe(0)

    const batches = await listRecycleBinBatches()
    expect(batches.length).toBeGreaterThan(0)
    const wipeBatch = batches.find((b) => b.kind === 'system.wipe-all')!
    expect(wipeBatch).toBeTruthy()

    const restored = await restoreRecycleBinBatch(wipeBatch.id)
    expect(restored.conflictRows).toBe(0)
    expect(restored.failedRows).toBe(0)
    expect(restored.restoredRows).toBeGreaterThanOrEqual(8)

    expect((state.db!.prepare(`SELECT COUNT(*) AS c FROM "在职工资"`).get() as { c: number }).c).toBe(1)
    expect((state.db!.prepare(`SELECT COUNT(*) AS c FROM history_salary_periods`).get() as { c: number }).c).toBe(1)
    expect((state.db!.prepare(`SELECT COUNT(*) AS c FROM history_salary_records`).get() as { c: number }).c).toBe(1)
    expect((state.db!.prepare(`SELECT COUNT(*) AS c FROM temporary_payroll_periods`).get() as { c: number }).c).toBe(1)
    expect((state.db!.prepare(`SELECT COUNT(*) AS c FROM temporary_payroll_records`).get() as { c: number }).c).toBe(1)
    expect((state.db!.prepare(`SELECT COUNT(*) AS c FROM temporary_payroll_reconciliations`).get() as { c: number }).c).toBe(1)
    expect((state.db!.prepare(`SELECT COUNT(*) AS c FROM reimbursement_source_item`).get() as { c: number }).c).toBe(1)
    expect((state.db!.prepare(`SELECT COUNT(*) AS c FROM app_settings WHERE key = 'unit'`).get() as { c: number }).c).toBe(1)
  })

  it('R-GZ-20261128-09: 单管理员架构保留隐藏基础对照表导航', () => {
    const lookupsModule = appModules.find((m) => m.key === 'lookups')
    expect(lookupsModule).toBeDefined()
    expect(lookupsModule?.hidden).toBe(true)
    expect(lookupsModule?.tables).toEqual(['乡镇工作年限对照', '学校对照表'])
  })

  it('R-GZ-20261128-32: 乡镇跨年涨年限对未满最低档新进人员保留原标准不置空，且单连接异步事务期间阻断同步嵌套事务', async () => {
    state.db!
      .prepare(
        `INSERT INTO "乡镇工作年限对照" ("乡镇工作年限", "金额", sync_uid) VALUES ('5', '300', 'lut-5'), ('10', '400', 'lut-10')`
      )
      .run()
    state.db!
      .prepare(
        `INSERT INTO "乡镇补贴" ("姓名", "身份证号", "工龄", "乡镇工作年限", "原标准", "新标准", "执行时间", sync_uid)
         VALUES ('丁新师', '320000200001010000', '2', '2', '200', '200', '2026.01', 'tw-sub-min'),
                ('戊骨干', '320000199001010000', '4', '4', '260', '260', '2026.01', 'tw-hit-tier')`
      )
      .run()

    const result = await increaseTownshipYears(new Date('2027-01-03T09:00:00+08:00'))
    expect(result.ok).toBe(true)

    const rows = state.db!
      .prepare(`SELECT "姓名" AS name, "乡镇工作年限" AS years, "新标准" AS std FROM "乡镇补贴" ORDER BY id ASC`)
      .all() as Array<{ name: string; years: string; std: string | null }>
    expect({ name: rows[0].name, years: Number(rows[0].years), std: rows[0].std }).toEqual({
      name: '丁新师',
      years: 3,
      std: '200',
    })
    expect({ name: rows[1].name, years: Number(rows[1].years), std: rows[1].std }).toEqual({
      name: '戊骨干',
      years: 5,
      std: '300',
    })

    const actualConn = await vi.importActual<typeof import('../../src/main/db/connection')>('../../src/main/db/connection')
    const fakeRawDb: any = {
      inTransaction: false,
      prepare: (_sql: string) => ({
        run: () => {
          if (_sql.startsWith('BEGIN')) fakeRawDb.inTransaction = true
          if (_sql.startsWith('COMMIT') || _sql.startsWith('ROLLBACK')) fakeRawDb.inTransaction = false
          return { changes: 0, lastInsertRowid: 0 }
        },
      }),
      transaction: (fn: (...args: unknown[]) => unknown) => (...args: unknown[]) => fn(...args),
    }
    actualConn.guardSyncTransactionOnConnection(fakeRawDb)

    await actualConn.run(fakeRawDb, 'BEGIN TRANSACTION')
    const wrappedSyncTx = fakeRawDb.transaction(() => 'ok')
    expect(() => wrappedSyncTx()).toThrow('数据库当前存在未提交的异步写事务')
    await actualConn.run(fakeRawDb, 'ROLLBACK')
    expect(wrappedSyncTx()).toBe('ok')
  })

  it('R-GZ-20261128-36 & 41: 门户 1 月账套跨年检查、单位过滤、规则库热更、弹窗限定、直接支付防串户及固定资产未读出附注', async () => {
    // 1) voucherCheckScript: 1 月按账套年度查上年 1..12 期或新年 1 期 + 通知书单位过滤 + 固定资产未读出附注
    const checkScript = buildVoucherCheckScript({
      unit: {
        unitImportCode: '019124',
        unitFullName: '虚构测试小学',
      },
      accountingCheckData: {
        assetCandidates: [
          {
            id: 1,
            batchNo: 'BX-ASSET-01',
            reimbursementDate: '2026-09-15',
            invoiceNo: '26322000000000009999',
            payeeName: '虚构设备商',
            payeeAccount: '6217000000000000',
            amount: 3000,
            summary: '办公电脑',
            reimbursementSubject: '办公设备购置',
            deptEcoClass: '31002',
          },
        ],
      },
    })
    const checkDecls = extractScriptDeclarations(
      checkScript,
      [
        'normalizeText',
        'compactText',
        'normalizeCode',
        'firstValue',
        'amount',
        'formatMoney',
        'parseDateValue',
        'parseMonthValue',
        'accountingCheckData',
        'arrayValue',
        'rowAmount',
        'currentCheckerOptions',
        'checkYear',
        'completedPeriods',
        'normalizePortalNotice',
        'noticeInCheckYear',
        'assetPeriod',
        'assetLabel',
        'startsWithAnyCode',
        'checkFixedAssetLedger',
      ],
      ['OPTIONS', 'FIXED_ASSET_PREFIXES']
    )

    const runCheckHelper = (expr: string, fakeDocYearText: string, fakeDateIso: string) => {
      const RealDate = Date
      class MockDate extends RealDate {
        constructor(...args: any[]) {
          if (args.length === 0) super(fakeDateIso)
          else super(...(args as [any]))
        }
      }
      const doc = {
        querySelector: () => (fakeDocYearText ? { textContent: fakeDocYearText } : null),
      }
      const win: any = { document: doc, location: { href: 'http://portal/gld-web/voucher' } }
      win.top = win
      const fn = new Function(
        'window',
        'document',
        'location',
        'Date',
        `${checkDecls}\nreturn (${expr});`
      )
      return fn(win, doc, win.location, MockDate)
    }

    expect(
      runCheckHelper('{ year: checkYear(), periods: completedPeriods() }', '2026年度账套', '2027-01-12T09:00:00+08:00')
    ).toEqual({
      year: 2026,
      periods: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
    })
    expect(
      runCheckHelper('{ year: checkYear(), periods: completedPeriods() }', '2027年度账套', '2027-01-25T09:00:00+08:00')
    ).toEqual({
      year: 2027,
      periods: [1],
    })
    expect(
      runCheckHelper(
        `[
          noticeInCheckYear(normalizePortalNotice({ pay_date: '2026-12-20', agency_code: '019124', agency_name: '虚构测试小学' }, '1')),
          noticeInCheckYear(normalizePortalNotice({ pay_date: '2026-12-20', agency_code: '099888', agency_name: '外校幼儿园' }, '1'))
        ]`,
        '2026年度账套',
        '2027-01-12T09:00:00+08:00'
      )
    ).toEqual([true, false])

    const assetVerifiedWithFailed = runCheckHelper(
      `checkFixedAssetLedger([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], [{
        results: [
          { issues: [], voucher: { details: [{ subjectCode: '160101', debit: 3000 }] } },
          { issues: [{ rule: '读取凭证' }], voucher: { details: [] } },
          { issues: [{ rule: '读取凭证' }], voucher: { details: [] } }
        ]
      }])`,
      '2026年度账套',
      '2026-11-10T09:00:00+08:00'
    )
    expect(assetVerifiedWithFailed.summary.status).toBe('verified')
    expect(assetVerifiedWithFailed.summary.text).toContain('另有 2 张凭证读取失败未计入')

    // 2) autoVoucherGenerateScript: 重注入热更新规则库
    const fakeWin: any = {
      document: {
        getElementById: () => null,
        createElement: () => ({ style: {}, addEventListener: () => undefined }),
        body: { appendChild: () => undefined },
      },
      addEventListener: () => undefined,
      setInterval: () => 1,
    }
    vi.stubGlobal('window', fakeWin)
    vi.stubGlobal('document', fakeWin.document)
    await (0, eval)(buildAutoVoucherGenerateScript({ ruleLibrary: { rules: [{ id: 'r1' } as any], updatedAt: 't1' } as any }))
    expect(fakeWin.__zhangwuAutoVoucherGenerateRuleLibrary.updatedAt).toBe('t1')
    await (0, eval)(buildAutoVoucherGenerateScript({ ruleLibrary: { rules: [{ id: 'r1' } as any, { id: 'r2' } as any], updatedAt: 't2' } as any }))
    expect(fakeWin.__zhangwuAutoVoucherGenerateRuleLibrary.updatedAt).toBe('t2')
    expect(fakeWin.__zhangwuAutoVoucherGenerateRuleLibrary.rules).toHaveLength(2)

    // 3) autoVoucherEntryScript: 无弹窗时 clickDialogButton 绝不误点页面普通“确定”按钮
    const entryScript = buildAutoVoucherEntryScript()
    const clickDialogFn = extractScriptDeclarations(entryScript, ['normalize', 'isVisible', 'clickDialogButton'])
    let pageButtonClicked = false
    const entryDoc = {
      querySelectorAll: (sel: string) => {
        if (sel.includes('messager-window')) return []
        return [
          {
            innerText: '确定',
            ownerDocument: { defaultView: { getComputedStyle: () => ({ display: 'block', visibility: 'visible' }) } },
            getBoundingClientRect: () => ({ width: 80, height: 32 }),
            click: () => {
              pageButtonClicked = true
            },
          },
        ]
      },
    }
    const clicked = new Function('getReachableDocs', `${clickDialogFn}\nreturn clickDialogButton(['确定']);`)(
      () => [entryDoc]
    )
    expect(clicked).toBe(false)
    expect(pageButtonClicked).toBe(false)

    // 4) salaryPlanInput.user.js: 动态季度摘要 & 送审前人工确认
    const salaryPlanSource = readFileSync(resolve('src/renderer/src/integration/salaryPlanInput.user.js'), 'utf8')
    const buildSummaryDecl = extractScriptDeclarations(salaryPlanSource, ['buildDefaultQuarterlySummary'])
    const buildDefaultQuarterlySummary = new Function(`${buildSummaryDecl}\nreturn buildDefaultQuarterlySummary;`)()
    expect(buildDefaultQuarterlySummary(new Date('2027-01-15T09:00:00+08:00'))).toBe('2027年第一季度人员经费')
    expect(buildDefaultQuarterlySummary(new Date('2026-10-10T09:00:00+08:00'))).toBe('2026年第四季度人员经费')
    expect(salaryPlanSource).toContain('window.confirm(')
  })
})
