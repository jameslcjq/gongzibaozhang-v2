import { DatabaseSync } from 'node:sqlite'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import * as XLSX from 'xlsx'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  db: undefined as DatabaseSync | undefined,
  root: '',
  exclusiveCalls: [] as string[],
  queueCalls: 0,
  worksheets: [] as any[]
}))

vi.mock('electron', () => ({
  app: { isPackaged: true, getName: () => 'test', getVersion: () => '2.6.62', getPath: () => '/tmp' },
  shell: { openPath: async () => '' },
  dialog: {}
}))

vi.mock('../../src/main/db/connection', () => ({
  getDatabase: async () => state.db,
  all: async (_db: unknown, sql: string, params: unknown[] = []) => state.db!.prepare(sql).all(...(params as never[])),
  get: async (_db: unknown, sql: string, params: unknown[] = []) => state.db!.prepare(sql).get(...(params as never[])),
  run: async (_db: unknown, sql: string, params: unknown[] = []) => { state.db!.prepare(sql).run(...(params as never[])) },
  runWithLastId: async (_db: unknown, sql: string, params: unknown[] = []) => {
    const r = state.db!.prepare(sql).run(...(params as never[]))
    return { lastId: Number(r.lastInsertRowid), changes: r.changes }
  },
  exec: async (_db: unknown, sql: string) => { state.db!.exec(sql) },
  refreshAllPersonnelStatuses: async () => undefined
}))

vi.mock('../../src/main/db/metadata', () => ({
  readWorksheetMetadata: () => state.worksheets
}))

vi.mock('../../src/main/db/schema', () => ({
  quoteIdentifier: (name: string) => `"${name}"`,
  getWorksheetLocalColumns: (ws: { fields: Array<{ name: string }> }) =>
    ws.fields.map((field) => ({ columnName: field.name, field }))
}))

vi.mock('../../src/main/config/paths', () => ({
  importFolder: '',
  importSucceededFolder: '',
  importFailedFolder: '',
  getDataOutputPath: () => join(state.root, 'output'),
  getUniqueDataOutputPath: (name: string) => join(state.root, 'output', name)
}))

vi.mock('../../src/main/services/personnelExpensePlanPrefill', () => ({
  isPersonnelExpensePlanWorkbook: async () => false
}))

vi.mock('../../src/main/services/payrollImportQueue', () => ({
  withPayrollImportQueue: async <T>(fn: () => Promise<T>): Promise<T> => {
    state.queueCalls += 1
    return fn()
  }
}))

vi.mock('../../src/main/services/businessOperationGate', () => ({
  withExclusiveBusinessOperation: async <T>(label: string, fn: () => Promise<T>): Promise<T> => {
    state.exclusiveCalls.push(label)
    return fn()
  },
  withBusinessOperation: async <T>(fn: () => Promise<T>): Promise<T> => fn()
}))

vi.mock('../../src/main/db/initialSyncGate', () => ({
  assertInitialSyncComplete: () => undefined
}))

import { reservedWorkflowWorksheetName } from '../../src/main/services/excelImportWatcher'
import { commitExcelImport } from '../../src/main/services/excelImport'
import { wipeAllWorksheetData } from '../../src/main/services/worksheetRecords'

function setupTestDb() {
  state.root = mkdtempSync(join(tmpdir(), 'batch4-import-audit-wipe-'))
  state.db = new DatabaseSync(':memory:')
  state.exclusiveCalls = []
  state.queueCalls = 0
  state.worksheets = [
    {
      worksheetId: 'ws-active',
      name: '在职工资',
      fields: [
        { fieldId: 'idcard', name: '证件号码', type: 'text', controlType: 1 },
        { fieldId: 'name', name: '姓名', type: 'text', controlType: 1 },
        { fieldId: 'unit', name: '单位名称', type: 'text', controlType: 1 },
        { fieldId: 'year', name: '业务年度', type: 'text', controlType: 1 },
        { fieldId: 'month', name: '月份', type: 'text', controlType: 1 }
      ]
    },
    {
      worksheetId: 'ws-retired',
      name: '退休工资',
      fields: [
        { fieldId: 'idcard', name: '证件号码', type: 'text', controlType: 1 },
        { fieldId: 'name', name: '姓名', type: 'text', controlType: 1 }
      ]
    },
    {
      worksheetId: 'ws-lookup',
      name: '乡镇工作年限对照',
      fields: [{ fieldId: 'k', name: '乡镇工作年限', type: 'text', controlType: 1 }]
    }
  ]
  state.db.exec(`
    CREATE TABLE "在职工资" (id INTEGER PRIMARY KEY, "证件号码" TEXT, "姓名" TEXT, "单位名称" TEXT, "业务年度" TEXT, "月份" TEXT, md_updated_at TEXT);
    CREATE TABLE "退休工资" (id INTEGER PRIMARY KEY, "证件号码" TEXT, "姓名" TEXT, md_updated_at TEXT);
    CREATE TABLE "乡镇工作年限对照" (id INTEGER PRIMARY KEY, "乡镇工作年限" TEXT, md_updated_at TEXT);
    CREATE TABLE monthly_payroll_runs (id INTEGER PRIMARY KEY, year INTEGER, month INTEGER, archived_at TEXT, is_outdated INTEGER DEFAULT 0, outdated_at TEXT, outdated_reason TEXT, insurance_push_status TEXT, voucher_push_status TEXT, salary_push_status TEXT);
    CREATE TABLE monthly_payroll_source_versions (id INTEGER PRIMARY KEY, year INTEGER, month INTEGER);
    CREATE TABLE exchange_packages (id INTEGER PRIMARY KEY);
    CREATE TABLE history_salary_periods (id INTEGER PRIMARY KEY, unit_key TEXT, year INTEGER, month INTEGER);
    CREATE TABLE history_salary_records (id INTEGER PRIMARY KEY, period_id INTEGER);
    CREATE TABLE temporary_payroll_periods (id INTEGER PRIMARY KEY);
    CREATE TABLE temporary_payroll_records (id INTEGER PRIMARY KEY);
    CREATE TABLE travel_application_edit (id INTEGER PRIMARY KEY, local_note TEXT);
    CREATE TABLE import_batch_rows (id INTEGER PRIMARY KEY);
    CREATE TABLE import_batches (id INTEGER PRIMARY KEY);
    CREATE TABLE import_logs (id INTEGER PRIMARY KEY, file_name TEXT, worksheet_name TEXT, ok INTEGER, imported_rows INTEGER, message TEXT);
    CREATE TABLE workflow_runs (id INTEGER PRIMARY KEY);
    CREATE TABLE personnel_status_index (id INTEGER PRIMARY KEY);
    CREATE TABLE operation_batches (id INTEGER PRIMARY KEY, kind TEXT, target_type TEXT, target_name TEXT, reason TEXT, meta_json TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE record_change_logs (id INTEGER PRIMARY KEY, batch_id INTEGER, table_name TEXT, worksheet_name TEXT, record_id INTEGER, action TEXT, before_values TEXT, after_values TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE app_settings (key TEXT PRIMARY KEY, value TEXT, updated_at TEXT);
    CREATE TABLE sync_nodes (node_id TEXT PRIMARY KEY, role TEXT, sync_pair_id TEXT, key_ref TEXT, last_sequence INTEGER DEFAULT 0, paired_at TEXT, updated_at TEXT);
    CREATE TABLE sync_change_log (id INTEGER PRIMARY KEY, node_id TEXT, sequence INTEGER, table_name TEXT, sync_uid TEXT);
    CREATE TABLE sync_peer_cursors (peer_node_id TEXT, source_node_id TEXT, cursor INTEGER);
    CREATE TABLE sync_received_changes (change_id TEXT PRIMARY KEY);
    CREATE TABLE sync_conflicts (id INTEGER PRIMARY KEY, status TEXT);
    CREATE TABLE sync_record_revisions (table_name TEXT, sync_uid TEXT, revision INTEGER);
    CREATE TABLE sync_baseline_progress (sync_pair_id TEXT PRIMARY KEY);
    CREATE TABLE sync_runs (id INTEGER PRIMARY KEY);
    CREATE TABLE sync_local_state (key TEXT PRIMARY KEY, value TEXT, updated_at TEXT);
    CREATE TABLE sync_runtime_flags (key TEXT PRIMARY KEY, value TEXT);
  `)
}

beforeEach(() => setupTestDb())
afterEach(() => {
  state.db?.close()
  rmSync(state.root, { recursive: true, force: true })
})

describe('R-AUDIT-20261126-21 公积金个人信息表按内容识别不依赖文件名', () => {
  it('改名为任意中文名的公积金个人信息表仍被识别保留给社保个税年调', async () => {
    const filePath = join(state.root, '本校公积金人员信息导出.xlsx')
    const wb = XLSX.utils.book_new()
    const sheet = XLSX.utils.aoa_to_sheet([
      ['个人账号', '姓名', '证件号码', '个人缴存基数'],
      ['10088001', '测试甲', '320101199001010011', 5000]
    ])
    XLSX.utils.book_append_sheet(wb, sheet, 'Sheet1')
    XLSX.writeFile(wb, filePath)

    const reserved = await reservedWorkflowWorksheetName(filePath)
    expect(reserved).toBe('社保个税')
  })
})

describe('R-AUDIT-20261126-24 彻底本机清空、解除双机配对与升级保留登录工具', () => {
  it('NSIS 主实例与实例 2 安装脚本均在 customRemoveFiles 白名单保留 native 目录', () => {
    const nsh1 = readFileSync(resolve(process.cwd(), 'installer/installer.nsh'), 'utf8')
    const nsh2 = readFileSync(resolve(process.cwd(), 'installer/installer.copy2.nsh'), 'utf8')
    expect(nsh1).toContain('StrCmp $R1 "native" remove_next')
    expect(nsh2).toContain('StrCmp $R1 "native" remove_next')
  })

  it('wipeAllWorksheetData 清空历史工资/校聘/差旅本地记录/学校锁定并解除双机配对，同时保留基础对照与打印/外部网址设置', async () => {
    state.db!.prepare(`INSERT INTO "在职工资" (id, "证件号码", "姓名") VALUES (1, 'ID-1', '甲')`).run()
    state.db!.prepare(`INSERT INTO "乡镇工作年限对照" (id, "乡镇工作年限") VALUES (1, '10')`).run()
    state.db!.prepare(`INSERT INTO history_salary_periods (id, unit_key, year, month) VALUES (1, 'u', 2026, 8)`).run()
    state.db!.prepare(`INSERT INTO history_salary_records (id, period_id) VALUES (1, 1)`).run()
    state.db!.prepare(`INSERT INTO temporary_payroll_periods (id) VALUES (1)`).run()
    state.db!.prepare(`INSERT INTO travel_application_edit (id, local_note) VALUES (1, '本地差旅修改')`).run()
    state.db!.prepare(`INSERT INTO app_settings (key, value) VALUES ('unit', '{"unitFullName":"旧学校"}')`).run()
    state.db!.prepare(`INSERT INTO app_settings (key, value) VALUES ('monthlyPayrollPrintSettings', '{"salaryPaper":"A4"}')`).run()
    state.db!.prepare(`INSERT INTO app_settings (key, value) VALUES ('external-site-urls', '{"social":"http://x"}')`).run()
    state.db!.prepare(`INSERT INTO sync_nodes (node_id, role, sync_pair_id, last_sequence) VALUES ('SELF', 'self', 'pair-1', 12)`).run()
    state.db!.prepare(`INSERT INTO sync_nodes (node_id, role, sync_pair_id) VALUES ('PEER', 'peer', 'pair-1')`).run()
    state.db!.prepare(`INSERT INTO sync_change_log (node_id, sequence, table_name, sync_uid) VALUES ('SELF', 1, '在职工资', 'u1')`).run()

    await wipeAllWorksheetData()

    expect(state.exclusiveCalls.length).toBeGreaterThan(0)
    expect(state.db!.prepare('SELECT COUNT(*) n FROM "在职工资"').get()!.n).toBe(0)
    expect(state.db!.prepare('SELECT COUNT(*) n FROM history_salary_periods').get()!.n).toBe(0)
    expect(state.db!.prepare('SELECT COUNT(*) n FROM temporary_payroll_periods').get()!.n).toBe(0)
    expect(state.db!.prepare('SELECT COUNT(*) n FROM travel_application_edit').get()!.n).toBe(0)
    // 学校锁定信息已清
    expect(state.db!.prepare("SELECT COUNT(*) n FROM app_settings WHERE key = 'unit'").get()!.n).toBe(0)
    // 原双机同步已清除并解除配对
    expect(state.db!.prepare("SELECT COUNT(*) n FROM sync_nodes WHERE role = 'peer'").get()!.n).toBe(0)
    expect(state.db!.prepare('SELECT COUNT(*) n FROM sync_change_log').get()!.n).toBe(0)
    expect((state.db!.prepare("SELECT sync_pair_id, last_sequence FROM sync_nodes WHERE role = 'self'").get() as any)).toEqual({
      sync_pair_id: null,
      last_sequence: 0
    })
    // 保留基础对照、打印设置与外部网址
    expect(state.db!.prepare('SELECT COUNT(*) n FROM "乡镇工作年限对照"').get()!.n).toBe(1)
    expect(state.db!.prepare("SELECT COUNT(*) n FROM app_settings WHERE key = 'monthlyPayrollPrintSettings'").get()!.n).toBe(1)
    expect(state.db!.prepare("SELECT COUNT(*) n FROM app_settings WHERE key = 'external-site-urls'").get()!.n).toBe(1)
  })
})

describe('R-AUDIT-20261126-22 空 Excel 导入区分必需表与允许无人员表且不覆盖旧数据', () => {
  it('在职工资 0 行判异常空表拒导入，退休工资 0 行提示无人员数据且保留已有记录', async () => {
    state.db!.prepare(`INSERT INTO "在职工资" (id, "证件号码", "姓名") VALUES (1, 'ID-A', '原在职')`).run()
    state.db!.prepare(`INSERT INTO "退休工资" (id, "证件号码", "姓名") VALUES (1, 'ID-R', '原退休')`).run()

    const emptyActiveFile = join(state.root, '空在职工资.xlsx')
    const wb1 = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb1, XLSX.utils.aoa_to_sheet([['证件号码', '姓名']]), '在职工资')
    XLSX.writeFile(wb1, emptyActiveFile)
    await expect(commitExcelImport(emptyActiveFile, 'ws-active')).rejects.toThrow(/判定为异常空表/)
    expect(state.db!.prepare('SELECT COUNT(*) n FROM "在职工资"').get()!.n).toBe(1)

    const emptyRetiredFile = join(state.root, '空退休工资.xlsx')
    const wb2 = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb2, XLSX.utils.aoa_to_sheet([['证件号码', '姓名']]), '退休工资')
    XLSX.writeFile(wb2, emptyRetiredFile)
    const retiredResult = await commitExcelImport(emptyRetiredFile, 'ws-retired')
    expect(retiredResult.rowCount).toBe(0)
    expect(retiredResult.insertedRows).toBe(0)
    expect(retiredResult.message).toContain('退休工资 本期无人员数据（未变更已有数据）')
    expect(state.db!.prepare('SELECT COUNT(*) n FROM "退休工资"').get()!.n).toBe(1)
  })
})
