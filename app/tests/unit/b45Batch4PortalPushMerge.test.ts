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
  dialog: {},
  ipcMain: {},
  shell: {}
}))

vi.mock('../../src/main/config/paths', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/main/config/paths')>()
  return {
    ...actual,
    assertInsideBusinessRoots: () => undefined
  }
})

vi.mock('../../src/main/services/restoreMarker', () => ({
  readLastBusinessRestoreAt: () => null
}))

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
    exec: async (db: DatabaseSync, sql: string) => db.exec(sql)
  }
})

import { prepareMonthlyPayrollSalaryPush } from '../../src/main/services/monthly-payroll/salaryPushPreparation'
import { recordMonthlyPayrollPushFileResult } from '../../src/main/services/monthly-payroll/monthlyPayrollRuns'
import { buildPushVoucherScript } from '../../src/renderer/src/integration/pushVoucherScript'
import { buildVoucherMergeScript } from '../../src/renderer/src/integration/voucherMergeScript'

type FakeFetchRoute = (url: string, init?: RequestInit) => { status?: number; body: unknown } | Error

function setupFakeVoucherPortal(uploadRes: ReturnType<FakeFetchRoute>) {
  const statusEl = { style: {} as Record<string, string>, textContent: '', parentNode: null }
  const importIframe: Record<string, unknown> = {
    id: 'payroll-voucher-import-iframe',
    src: '',
    style: {},
    parentNode: { removeChild: () => undefined },
    addEventListener: (_evt: string, cb: () => void) => { cb() },
    contentWindow: null
  }
  const route: FakeFetchRoute = (url) => {
    if (url.includes('userAcctSets')) return { body: { status_code: '0000', data: [{ id: 'S1', code: '001', name: '测试学校' }] } }
    if (url.includes('userSession/user')) return { body: { status_code: '0000', data: { userId: 'U1', acctSetId: 'S1', acctSetName: '测试学校' } } }
    if (url.includes('getImportModelList')) {
      return { body: { status_code: '0000', data: [{ id: 'a'.repeat(32), model_type: '29', name: '工资' }] } }
    }
    if (url.includes('gl_import_file_json')) return uploadRes
    return { body: { status_code: '0000', data: [] } }
  }
  const fakeWin: Record<string, unknown> = {
    location: { href: 'http://portal/gld-web/gl/html/voucher/VoucherInput.html?menuid=227b6262406c4afb836d98abe98d4f85' },
    frames: [],
    FormData,
    File,
    Blob,
    AbortController,
    fetch: async (url: string, init?: RequestInit) => {
      const res = route(String(url), init)
      if (res instanceof Error) throw res
      const status = res.status ?? 200
      const text = typeof res.body === 'string' ? res.body : JSON.stringify(res.body)
      return {
        ok: status >= 200 && status < 300,
        status,
        text: async () => text,
        json: async () => JSON.parse(text)
      }
    },
    document: {
      body: { innerText: '凭证录入 修改附件数', appendChild: () => undefined },
      getElementById: () => null,
      createElement: (tag: string) => (tag === 'iframe' ? importIframe : statusEl),
      querySelectorAll: () => []
    }
  }
  importIframe.contentWindow = {
    location: { href: 'http://portal/gld-web/gl/html/common/Import.html?modelType=29' },
    document: { body: { innerText: '导入模板 导入' }, querySelectorAll: () => [] },
    frames: [],
    fetch: fakeWin.fetch,
    FormData,
    File,
    Blob
  }
  fakeWin.top = fakeWin
  vi.stubGlobal('window', fakeWin)
  vi.stubGlobal('document', fakeWin.document)
  vi.stubGlobal('fetch', fakeWin.fetch)
}

describe('B45 Batch 4 回归测试：门户补发重推闭环、凭证防重与多单位通知书隔离', () => {
  beforeEach(() => {
    state.tempDir = mkdtempSync(join(tmpdir(), 'b45-batch4-'))
    state.db = new DatabaseSync(':memory:')
    state.db.exec(`
      CREATE TABLE monthly_payroll_runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        year INTEGER, month INTEGER, unit_full_name TEXT,
        active_count INTEGER DEFAULT 0, survivor_count INTEGER DEFAULT 0, retired_housing_count INTEGER DEFAULT 0,
        salary_total REAL DEFAULT 0, withholding_total REAL DEFAULT 0, tax_total REAL DEFAULT 0, actual_pay REAL DEFAULT 0,
        active_actual_pay REAL DEFAULT 0, survivor_actual_pay REAL DEFAULT 0, retired_housing_actual_pay REAL DEFAULT 0, retired_housing REAL DEFAULT 0,
        source_salary_path TEXT, source_social_path TEXT, source_tax_path TEXT,
        insurance_import_path TEXT, voucher_import_path TEXT, salary_import_path TEXT,
        payroll_backpay_path TEXT, retired_salary_import_path TEXT, retired_backpay_path TEXT,
        push_file_results TEXT, report_fingerprint TEXT, tax_field TEXT, data_source_mode TEXT,
        archived_at TEXT, archive_dir TEXT, archive_manifest TEXT, report_snapshot TEXT,
        is_outdated INTEGER DEFAULT 0, outdated_at TEXT, outdated_reason TEXT,
        insurance_push_status TEXT DEFAULT 'not-pushed', insurance_pushed_at TEXT,
        voucher_push_status TEXT DEFAULT 'not-pushed', voucher_pushed_at TEXT,
        salary_push_status TEXT DEFAULT 'not-pushed', salary_pushed_at TEXT,
        salary_review_status TEXT DEFAULT 'not-reviewed', salary_reviewed_at TEXT,
        quota_match_local_summary TEXT, salary_tables_fingerprint TEXT, sync_uid TEXT,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE monthly_payroll_backpay_push_ledger (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        year INTEGER NOT NULL, month INTEGER NOT NULL,
        kind TEXT NOT NULL, row_key TEXT NOT NULL, outcome TEXT NOT NULL,
        file_name TEXT, message TEXT, sync_uid TEXT, created_at TEXT NOT NULL
      );
    `)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    state.db?.close()
    if (state.tempDir) rmSync(state.tempDir, { recursive: true, force: true })
  })

  it('R-GZ-20261128-16: 补发推送 unknown 后默认仍拦截，经人工二次确认重推后放行 unknown 行，但已 success 行继续严禁重复上传', async () => {
    const backpayPath = join(state.tempDir, '补发工资_202611.xls')
    const wb = XLSX.utils.book_new()
    const aoa = [
      ['证件号码', '月份', '姓名', '工资类别', '业务年度', '岗位工资'],
      ['110101199001010000', 11, '补发甲', '002事业', 2026, 300]
    ]
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), '补发工资')
    writeFileSync(backpayPath, XLSX.write(wb, { type: 'buffer', bookType: 'xls' }))

    const ins = state.db!.prepare(
      `INSERT INTO monthly_payroll_runs (year, month, unit_full_name, payroll_backpay_path, salary_push_status)
       VALUES (2026, 11, '测试学校', ?, 'unknown')`
    ).run(backpayPath)
    const runId = Number(ins.lastInsertRowid)

    await recordMonthlyPayrollPushFileResult(runId, {
      kind: 'backpay',
      fileName: '补发工资_202611.xls',
      salaryType: '002事业',
      outcome: 'unknown',
      rowKeys: ['110101199001010000|2026|11|002事业'],
      at: '2026-11-10T08:00:00.000Z'
    })

    const blockedPlan = await prepareMonthlyPayrollSalaryPush(runId)
    expect(blockedPlan.backpayFiles).toHaveLength(1)
    expect(blockedPlan.backpayFiles[0].blockedReason).toContain('结果不明')

    const confirmedPlan = await prepareMonthlyPayrollSalaryPush(runId, { confirmRetryUnknownBackpay: true })
    expect(confirmedPlan.backpayFiles).toHaveLength(1)
    expect(confirmedPlan.backpayFiles[0].blockedReason).toBeUndefined()

    // 若该行已经明确上传成功过，即便带 confirmRetryUnknownBackpay 也绝不放行重复累加
    await recordMonthlyPayrollPushFileResult(runId, {
      kind: 'backpay',
      fileName: '补发工资_202611.xls',
      salaryType: '002事业',
      outcome: 'success',
      rowKeys: ['110101199001010000|2026|11|002事业'],
      at: '2026-11-10T09:00:00.000Z'
    })
    const afterSuccessPlan = await prepareMonthlyPayrollSalaryPush(runId, { confirmRetryUnknownBackpay: true })
    expect(afterSuccessPlan.backpayFiles[0].blockedReason).toContain('已上传成功过')
  })

  it('R-GZ-20261128-17: 凭证推送遇到无正向标识的 HTTP 200 JSON 或部分失败缺 okCount 时返回 outcome=unknown，仅明确 0 条入库判 failed', async () => {
    // 场景 A1：无计数空对象 {}
    setupFakeVoucherPortal({ body: {} })
    const rEmpty = await (0, eval)(buildPushVoucherScript('凭证.xlsx', 'AAAA', '2026-11 测试学校'))
    expect(rEmpty.ok).toBe(false)
    expect(rEmpty.outcome).toBe('unknown')

    // 场景 A2：网关/会话异常返回 200 {"code":"500","msg":"会话超时"}
    setupFakeVoucherPortal({ body: { code: '500', msg: '会话超时' } })
    const rCodeErr = await (0, eval)(buildPushVoucherScript('凭证.xlsx', 'AAAA', '2026-11 测试学校'))
    expect(rCodeErr.ok).toBe(false)
    expect(rCodeErr.outcome).toBe('unknown')

    // 场景 B：共 2 条，失败 1 条（已有 1 条入库），无 okCount → 必须返回 unknown 而非 rejected=true
    setupFakeVoucherPortal({ body: { status_code: '200', reason: '共2条，导入失败数：1' } })
    const rPartial = await (0, eval)(buildPushVoucherScript('凭证.xlsx', 'AAAA', '2026-11 测试学校'))
    expect(rPartial.ok).toBe(false)
    expect(rPartial.outcome).toBe('unknown')
    expect(rPartial.rejected).toBe(false)

    // 对照：共 2 条，失败 2 条（明确 0 条入库）→ 允许返回 failed + rejected=true
    setupFakeVoucherPortal({ body: { status_code: '200', reason: '共2条，导入失败数：2' } })
    const rAllFailed = await (0, eval)(buildPushVoucherScript('凭证.xlsx', 'AAAA', '2026-11 测试学校'))
    expect(rAllFailed.ok).toBe(false)
    expect(rAllFailed.outcome).toBe('failed')
    expect(rAllFailed.rejected).toBe(true)
  })

  it('R-GZ-20261128-18: 多单位环境下单位树不可见或目标单位未匹配时，voucherMergeScript 严格阻断而非静默全选合并', () => {
    const script = buildVoucherMergeScript({
      autoStart: false,
      unit: { unitFullName: '本校小学', unitImportCode: '001' }
    })
    // 验证脚本中不再包含多单位失败返回 skipped: true 的降级逻辑，而是抛错阻断，且 0 页不触发下载
    expect(script).not.toContain("reason: 'agency-tree-hidden'")
    expect(script).not.toContain("reason: 'agency-match-error'")
    expect(script).not.toContain("reason: 'agency-not-matched'")
    expect(script).not.toContain("reason: 'agency-node-missing'")
    expect(script).toContain('为防止误操作外单位')
    expect(script).toContain('if (successCount > 0 && mergedPdf.getPageCount() > 0)')
  })
})
