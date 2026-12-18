import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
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
  dialog: { showMessageBox: vi.fn(), showOpenDialog: vi.fn() },
  session: { fromPartition: vi.fn() },
  ipcMain: {}
}))

vi.mock('../../src/main/config/paths', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/main/config/paths')>()
  return {
    ...actual,
    get fixedImportFolder() {
      return state.tempDir
    },
    getImportPath: (...parts: string[]) => join(state.tempDir, ...parts),
    get dataOutputPath() {
      return state.tempDir
    },
    getDataOutputPath: (...parts: string[]) => join(state.tempDir, ...parts),
    getUniqueDataOutputPath: (name: string) => join(state.tempDir, name)
  }
})

vi.mock('../../src/main/core/permissions/permissions', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/main/core/permissions/permissions')>()
  return {
    ...actual,
    assertPermission: () => undefined
  }
})

const bind = (params: unknown[]) =>
  params.map((p) => (p === undefined ? null : typeof p === 'boolean' ? (p ? 1 : 0) : p)) as never[]

vi.mock('../../src/main/db/connection', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/main/db/connection')>()
  return {
    ...actual,
    getDatabase: async () => state.db as never,
    all: async (db: DatabaseSync, sql: string, params: unknown[] = []) => db.prepare(sql).all(...bind(params)),
    get: async (db: DatabaseSync, sql: string, params: unknown[] = []) => db.prepare(sql).get(...bind(params)),
    run: async (db: DatabaseSync, sql: string, params: unknown[] = []) => {
      const res = db.prepare(sql).run(...bind(params))
      return { lastID: Number(res.lastInsertRowid), changes: Number(res.changes) }
    },
    runWithLastId: async (db: DatabaseSync, sql: string, params: unknown[] = []) => {
      const res = db.prepare(sql).run(...bind(params))
      return { lastId: Number(res.lastInsertRowid), changes: Number(res.changes) }
    },
    exec: async (db: DatabaseSync, sql: string) => {
      db.exec(sql)
    },
    loadPersonnelStatusIdentitySets: async () => ({ activeIds: new Set<string>(), retiredIds: new Set<string>() }),
    refreshAllPersonnelStatuses: async () => 0
  }
})

import { ensureHistorySalarySchema } from '../../src/main/db/historySalarySchema'
import { ensureTemporaryPayrollSchema } from '../../src/main/db/temporaryPayrollSchema'
import { chooseAgency } from '../../src/main/integration/historySalaryPortal'
import {
  currentTemporaryPayrollPeriod,
  getTemporaryPayrollLedger,
  persistTemporaryPayrollLedgerVersion,
  readTemporaryPayrollUnitContext,
  withTemporaryPayrollAmountSources
} from '../../src/main/services/temporary-payroll/temporaryPayrollLedgerService'
import {
  generateTemporaryPayrollAfterTaxReview,
  previewTemporaryPayrollTax
} from '../../src/main/services/temporary-payroll/temporaryPayrollTaxReview'
import { getTemporaryPayrollReportHtml } from '../../src/main/services/temporary-payroll/temporaryPayrollOutputService'
import { newTemporaryPayrollRow } from '../../src/renderer/src/temporary-payroll/temporaryPayrollPresentation'
import { historySalaryFieldDisplayValue } from '../../src/shared/historySalary'
import {
  historyUnitKey,
  queryHistorySalaryRecords,
  savePeriod
} from '../../src/main/services/historySalary'
import { importHistorySalaryFiles } from '../../src/main/services/historySalaryFileImport'
import { commitExcelImport } from '../../src/main/services/excelImport'
import { readRetainedSchemaSql } from '../../src/main/db/schema'
import { getWorksheetByName } from '../../src/main/services/worksheetTable'
import { resolveMonthlyPayrollSourceVersion } from '../../src/renderer/src/monthly-payroll/sourceVersionSelection'

function createSalaryWorksheetsInMemory(db: DatabaseSync) {
  db.exec(readRetainedSchemaSql())
}

describe('B45 Batch 3 回归测试：历史工资门户防串校、校聘 0 税回写与跨空月、历史导入预检与引用展示、分流批次与源版本优先级', () => {
  beforeEach(async () => {
    state.tempDir = mkdtempSync(join(tmpdir(), 'b45-batch3-'))
    state.db = new DatabaseSync(':memory:')
    await ensureHistorySalarySchema(state.db as never)
    await ensureTemporaryPayrollSchema(state.db as never)
    createSalaryWorksheetsInMemory(state.db)
    state.db.exec(`
      CREATE TABLE app_settings (key TEXT PRIMARY KEY, value TEXT, updated_at TEXT);
      INSERT INTO app_settings (key, value) VALUES (
        'unit',
        '{"unitFullName":"测试中心小学","unitImportCode":"001","hasTemporaryStaff":true,"schoolHireSalaryPeriodMode":"previous-month","largeMedicalMonthlyRate":5}'
      );
      CREATE TABLE sync_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      INSERT INTO sync_meta (key, value) VALUES ('initial_sync_status', 'completed');
      CREATE TABLE operation_batches (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT, target_type TEXT, target_name TEXT, reason TEXT, meta_json TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
      CREATE TABLE record_change_logs (id INTEGER PRIMARY KEY AUTOINCREMENT, batch_id INTEGER, table_name TEXT, worksheet_name TEXT, record_id TEXT, action TEXT, before_json TEXT, after_json TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
      CREATE TABLE import_batches (id INTEGER PRIMARY KEY AUTOINCREMENT, source_name TEXT, worksheet_id TEXT, worksheet_name TEXT, row_count INTEGER, status TEXT, message TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
      CREATE TABLE import_batch_rows (id INTEGER PRIMARY KEY AUTOINCREMENT, batch_id INTEGER, worksheet_name TEXT, record_id INTEGER, action TEXT, previous_values TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
      CREATE TABLE import_logs (id INTEGER PRIMARY KEY AUTOINCREMENT, file_name TEXT, worksheet_name TEXT, ok INTEGER, imported_rows INTEGER, message TEXT, batch_id INTEGER, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
      CREATE TABLE monthly_payroll_runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        year INTEGER, month INTEGER, archived_at TEXT, is_outdated INTEGER DEFAULT 0,
        outdated_at TEXT, outdated_reason TEXT,
        insurance_push_status TEXT DEFAULT 'not-pushed',
        voucher_push_status TEXT DEFAULT 'not-pushed',
        salary_push_status TEXT DEFAULT 'not-pushed'
      );
    `)
  })

  afterEach(() => {
    state.db?.close()
    if (state.tempDir) rmSync(state.tempDir, { recursive: true, force: true })
  })

  it('R-GZ-20261128-08: 门户历史工资选单位强制要求本地已配置且精确唯一匹配编码或全称，拒绝空单位取首项与子串误中', () => {
    const agencies = [
      { agencyId: 'a1', agencyCode: '002', agencyName: '测试中心小学分校' },
      { agencyId: 'a2', agencyCode: '001', agencyName: '测试中心小学' }
    ]
    expect(() => chooseAgency(agencies, '', '')).toThrow(/配置/)
    expect(chooseAgency(agencies, '测试中心小学', '001').agencyId).toBe('a2')
    // 子串相似但编码不匹配时严禁回退首项或包含匹配
    expect(() => chooseAgency([agencies[0]], '测试中心小学', '009')).toThrow(/未匹配/)
    // 无编码时仅允许单位全称精确唯一匹配
    const codeLessAgencies = [
      { agencyId: 'b1', agencyCode: '', agencyName: '测试中心小学分校' },
      { agencyId: 'b2', agencyCode: '', agencyName: '测试中心小学' }
    ]
    expect(() => chooseAgency([codeLessAgencies[0]], '测试中心小学', '')).toThrow(/未精确匹配/)
    expect(chooseAgency(codeLessAgencies, '测试中心小学', '').agencyId).toBe('b2')
  })

  it('R-GZ-20261128-29: 校聘空白个税经税表核定为 0 元后回写台账解除实发待核查；跳过空月后默认期间取更新未归档月份', async () => {
    const row = newTemporaryPayrollRow([])
    row.rowIndex = 1
    row.name = '校聘零税老师'
    row.idCard = '110101199001010000'
    for (const k of Object.keys(row.earnings) as Array<keyof typeof row.earnings>) row.earnings[k] = 0
    row.earnings.basicSalary = 3200
    for (const k of Object.keys(row.personalInsurance) as Array<keyof typeof row.personalInsurance>) row.personalInsurance[k] = 0
    for (const k of Object.keys(row.employerInsurance) as Array<keyof typeof row.employerInsurance>) row.employerInsurance[k] = 0
    row.otherDeductions.attendanceDeduction = 0
    row.otherDeductions.backDeduction = 0
    row.otherDeductions.otherDeduction = 0
    row.otherDeductions.personalTax = null

    const unitCtx = await readTemporaryPayrollUnitContext()
    await persistTemporaryPayrollLedgerVersion({
      period: '2026-10',
      expectedVersion: 0,
      unit: unitCtx,
      rows: withTemporaryPayrollAmountSources([row], 'imported'),
      versionSource: 'imported',
      hasManualEdits: false,
      remark: ''
    })

    // 放置一份 2026-11 报账期的 0 元个税表
    const taxWb = XLSX.utils.book_new()
    const taxSheet = XLSX.utils.aoa_to_sheet([
      ['姓名', '证件类型', '证件号码', '税款所属期起', '税款所属期止', '本期收入', '应补（退）税额'],
      ['校聘零税老师', '居民身份证', '110101199001010000', '2026-10-01', '2026-10-31', 3200, 0]
    ])
    XLSX.utils.book_append_sheet(taxWb, taxSheet, '正常工资薪金')
    writeFileSync(join(state.tempDir, '202611_税款计算_工资薪金所得.xlsx'), XLSX.write(taxWb, { type: 'buffer', bookType: 'xlsx' }))

    const preview = await previewTemporaryPayrollTax({
      period: '2026-10',
      version: 1,
      reportPeriod: '2026-11',
      document: 'salary-package'
    })
    expect(preview.differences).toHaveLength(1)
    expect(preview.differences[0].newTax).toBe(0)

    await expect(
      generateTemporaryPayrollAfterTaxReview({
        period: '2026-10',
        version: 1,
        reportPeriod: '2026-11',
        document: 'salary-package',
        taxReviewId: preview.reviewId,
        selectedTaxRowIndexes: [1],
        confirmUnmatched: true
      })
    ).rejects.toThrow(/个税已保存第2版/)

    const updated = await getTemporaryPayrollLedger({ period: '2026-10' })
    expect(updated.rows[0].otherDeductions.personalTax).toBe(0)
    expect(updated.totals.complete.netPay).toBe(true)
    const ledgerReport = await getTemporaryPayrollReportHtml({
      period: '2026-10',
      version: updated.importVersion,
      document: 'ledger'
    })
    expect(ledgerReport.html).toContain('校聘零税老师')

    // 跨空月场景：上次校聘月结回执 nextPeriod = 2026-09，但 9 月跳过未办、已录入 2026-10 未归档台账
    const unitKey = historyUnitKey('001', '测试中心小学')
    const closeMeta = JSON.stringify([
      {
        salaryTypeId: '__school_hire_close_meta__',
        salaryCategory: '',
        columns: [],
        schoolHireCloses: [
          {
            outputId: 1,
            salaryPeriod: '2026-08',
            version: 1,
            reportPeriod: '2026-09',
            nextPeriod: '2026-09',
            nextReportPeriod: '2026-10',
            contentHash: 'b'.repeat(64),
            closedAt: '2026-09-20T00:00:00.000Z'
          }
        ]
      }
    ])
    state.db!.prepare(
      `INSERT INTO history_salary_periods (unit_key, unit_code, unit_name, year, month, row_count, valid_row_count, raw_complete, salary_categories, field_configs_json, snapshot_source, sealed)
       VALUES (?, '001', '测试中心小学', 2026, 9, 0, 0, 1, '[]', ?, 'integrated', 0)`
    ).run(unitKey, closeMeta)

    expect(await currentTemporaryPayrollPeriod()).toBe('2026-10')
  })

  it('R-GZ-20261128-30: 历史工资文件导入覆盖门户数字类别未封存记录必须触发确认拦截；分页查询保留引用列中文名称', async () => {
    const unitKey = historyUnitKey('001', '测试中心小学')
    await savePeriod(
      unitKey,
      { year: 2026, month: 8 },
      [
        {
          year: 2026,
          month: 8,
          salaryTypeId: '2',
          salaryCategory: '002事业',
          batchId: '001',
          batchName: '工资',
          unitCode: '001',
          unitName: '测试中心小学',
          name: '门户老师',
          idCard: '110101198501010000',
          values: { 姓名: '门户老师', 证件号码: '110101198501010000', 工资类别名称: '002事业', 实发合计: 6500 },
          rawValues: {
            bdep_id: '2080831',
            bdep_id_codename: '小学部',
            heavy_unused_blob: 'x'.repeat(2048)
          }
        }
      ],
      [
        {
          salaryTypeId: '2',
          salaryCategory: '002事业',
          columns: [
            { code: 'bdep_id', name: '内设部门', order: 1, raw: { field_disptype: '005' } }
          ]
        }
      ],
      'integrated',
      false
    )

    // 分页查询在原页面布局下能读取 bdep_id_codename 展示「小学部」，且不携带大字段
    const queried = await queryHistorySalaryRecords({ year: 2026, month: 8, salaryCategory: '002事业', page: 1, pageSize: 20 })
    expect(queried.records).toHaveLength(1)
    expect(historySalaryFieldDisplayValue(queried.records[0], queried.fieldColumns[0])).toBe('小学部')
    expect(queried.records[0].rawValues.heavy_unused_blob).toBeUndefined()

    // 构造同月同单位在职工资导出 Excel，未确认覆盖时必须被拦截
    const wsActive = getWorksheetByName('在职工资')
    const headers = wsActive.fields.map((f) => f.name)
    const rowValues = headers.map((h) => {
      if (h === '单位编码') return '001'
      if (h === '单位名称') return '测试中心小学'
      if (h === '工资类别编码') return '002'
      if (h === '工资类别名称') return '002事业'
      if (h === '业务年度') return '2026'
      if (h === '月份') return '8'
      if (h === '姓名') return '门户老师'
      if (h === '证件号码') return '110101198501010000'
      if (h === '工资批次编码') return '001'
      if (h === '实发合计') return 6600
      return ''
    })
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([headers, rowValues]), '在职工资')
    const excelPath = join(state.tempDir, 'hist-active-202608.xlsx')
    writeFileSync(excelPath, XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }))

    await expect(
      importHistorySalaryFiles({ filePaths: [excelPath], confirmOverwriteExisting: false })
    ).rejects.toThrow(/未确认替换/)
  })

  it('R-GZ-20261128-31 & R-GZ-20261128-35: 退休工资分流其他工资返回完整子批次摘要；已替换源版本让位于数据库 currentVersion', async () => {
    const wsRet = getWorksheetByName('退休工资')
    const headers = wsRet.fields.map((f) => f.name)
    const makeRow = (name: string, idCard: string, remark1: string) =>
      headers.map((h) => {
        if (h === '单位编码') return '001'
        if (h === '单位名称') return '测试中心小学'
        if (h === '工资类别编码') return '006'
        if (h === '工资类别名称') return '006事业退休'
        if (h === '业务年度') return '2026'
        if (h === '月份') return '11'
        if (h === '姓名') return name
        if (h === '证件号码') return idCard
        if (h === '工资批次编码') return '001'
        if (h === '备注一') return remark1
        if (h === '住房补贴') return 300
        return ''
      })
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.aoa_to_sheet([
        headers,
        makeRow('退休甲', '110101195501010000', ''),
        makeRow('遗属乙', '110101195601010000', '遗属生活困难补助')
      ]),
      '退休工资'
    )
    const retPath = join(state.tempDir, 'retired-split.xlsx')
    writeFileSync(retPath, XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }))

    const summary = await commitExcelImport(retPath, wsRet.worksheetId, { integratedAutoConfirm: true })
    expect(summary.worksheetName).toBe('退休工资')
    expect(summary.rowCount).toBe(1)
    expect(summary.splitSummaries).toHaveLength(1)
    expect(summary.splitSummaries![0].worksheetName).toBe('其他工资')
    expect(summary.splitSummaries![0].rowCount).toBe(1)

    const currentVer = {
      id: 1,
      year: 2026,
      month: 11,
      kind: 'salary' as const,
      filePath: 'D:/import/old.xlsx',
      archivePath: 'D:/archive/v1_old.xlsx',
      fileName: 'old.xlsx',
      fileSize: 100,
      sha256: 'abc',
      rowCount: 10,
      totalAmount: 1000,
      summary: {},
      status: 'current' as const,
      replacedAt: null,
      createdAt: '2026-11-01'
    }
    expect(
      resolveMonthlyPayrollSourceVersion({
        detectedValue: 'D:/import/new-replaced.xlsx',
        detectedReplaced: true,
        selectedVersion: null,
        currentVersion: currentVer,
        versionValue: (v) => v.archivePath || v.filePath
      })
    ).toBe('D:/archive/v1_old.xlsx')
    expect(
      resolveMonthlyPayrollSourceVersion({
        detectedValue: 'D:/import/brand-new.xlsx',
        detectedReplaced: false,
        selectedVersion: null,
        currentVersion: currentVer,
        versionValue: (v) => v.archivePath || v.filePath
      })
    ).toBe('D:/import/brand-new.xlsx')
  })
})
