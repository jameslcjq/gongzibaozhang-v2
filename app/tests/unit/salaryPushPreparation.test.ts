import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as XLSX from 'xlsx'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * 工资推送准备：退休变动按类别拆分、补发按业务内容跨记录防重复（隔离 SQLite 与目录）。
 */
const state = vi.hoisted(() => ({ db: undefined as DatabaseSync | undefined, root: '', restoredAt: null as Date | null }))

vi.mock('../../src/main/db/connection', () => ({
  getDatabase: async () => state.db,
  all: async (_db: unknown, sql: string, params: any[] = []) => state.db!.prepare(sql).all(...params),
  run: async (_db: unknown, sql: string, params: any[] = []) => {
    state.db!.prepare(sql).run(...params)
  }
}))
vi.mock('../../src/main/config/paths', () => ({ assertInsideBusinessRoots: () => undefined }))
vi.mock('../../src/main/services/restoreMarker', () => ({ readLastBusinessRestoreAt: () => state.restoredAt }))
vi.mock('../../src/main/services/readExternalWorkbook', async () => {
  const XLSXModule = await import('xlsx')
  return {
    readWorkbookBuffer: async (data: string | Buffer, options: XLSX.ParsingOptions) => XLSXModule.read(data, options),
    readExternalWorkbook: async () => {
      throw new Error('not used')
    }
  }
})

import { prepareMonthlyPayrollSalaryPush, recordSalaryPushFileResult } from '../../src/main/services/monthly-payroll/salaryPushPreparation'

function writeXls(name: string, sheets: Array<{ name: string; aoa: unknown[][] }>): string {
  const workbook = XLSX.utils.book_new()
  for (const sheet of sheets) XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(sheet.aoa), sheet.name)
  const path = join(state.root, name)
  XLSX.writeFile(workbook, path, { bookType: 'xls' })
  return path
}

const BACKPAY_HEADER = ['证件号码', '月份', '姓名', '工资类别', '业务年度', '住房补贴', '补发工资', '其他一']

function insertRun(id: number, paths: { retiredSalary?: string; retiredBackpay?: string; backpay?: string }): void {
  state.db!.prepare(
    `INSERT INTO monthly_payroll_runs (id, year, month, retired_salary_import_path, retired_backpay_path, payroll_backpay_path)
     VALUES (?, 2026, 3, ?, ?, ?)`
  ).run(id, paths.retiredSalary ?? null, paths.retiredBackpay ?? null, paths.backpay ?? null)
}

beforeEach(() => {
  state.root = mkdtempSync(join(tmpdir(), 'gzbz-push-prep-'))
  state.restoredAt = null
  state.db = new DatabaseSync(':memory:')
  // 与生产一致：mapRunRow 读的列都建上
  state.db.exec(`CREATE TABLE monthly_payroll_runs (
    id INTEGER PRIMARY KEY, year INTEGER, month INTEGER, unit_full_name TEXT,
    insurance_import_path TEXT, voucher_import_path TEXT, salary_import_path TEXT, payroll_backpay_path TEXT,
    retired_salary_import_path TEXT, retired_backpay_path TEXT, push_file_results TEXT, salary_push_status TEXT DEFAULT 'not-pushed',
    report_snapshot TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE monthly_payroll_backpay_push_ledger (
      id INTEGER PRIMARY KEY, year INTEGER, month INTEGER, kind TEXT, row_key TEXT,
      outcome TEXT, file_name TEXT, message TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP
    )`)
})
afterEach(() => {
  state.db?.close()
  rmSync(state.root, { recursive: true, force: true })
})

describe('退休房补变动推送准备', () => {
  it('一个类别原样上传，多个类别按工作表拆开并各自带参照表与批次编码', async () => {
    const header = ['单位编码', '工资批次编码', '住房补贴']
    const single = writeXls('single.xls', [
      { name: '006', aoa: [header, ['u', '001', 1610]] },
      { name: '工资类别', aoa: [['事业退休']] }
    ])
    const multi = writeXls('multi.xls', [
      { name: '004', aoa: [header, ['u', '001', 900]] },
      { name: '006', aoa: [header, ['u', '001', 1610], ['u', '001', 1700]] },
      { name: '工资类别', aoa: [['行政退休'], ['事业退休']] }
    ])
    insertRun(1, { retiredSalary: single })
    insertRun(2, { retiredSalary: multi })

    const one = await prepareMonthlyPayrollSalaryPush(1)
    expect(one.retiredSalaryFiles.map((file) => [file.salaryType, file.rowCount, file.batchCode])).toEqual([['006', 1, '001']])

    const two = await prepareMonthlyPayrollSalaryPush(2)
    expect(two.retiredSalaryFiles.map((file) => [file.salaryType, file.rowCount])).toEqual([['004', 1], ['006', 2]])
    const split = XLSX.read(two.retiredSalaryFiles[1].base64, { type: 'base64' })
    expect(split.SheetNames).toEqual(['006', '工资类别'])
  })
})

describe('在职工资导入推送准备', () => {
  function insertSalaryRun(id: number, path: string): void {
    state.db!.prepare('INSERT INTO monthly_payroll_runs (id, year, month, salary_import_path) VALUES (?, 2026, 3, ?)').run(id, path)
  }

  it('本地数据模式的文件按批次拆开：002-002 改回表名 002，批次编码各自取表内的值', async () => {
    const header = ['单位编码', '单位名称', '工资类别编码', '工资类别名称', '业务年度', '月份', '姓名', '证件号码', '工资批次编码', '工资批次名称', '内设部门编码', '内设部门名称', '部门内序号', '交通费']
    const path = writeXls('工资导入.xls', [
      { name: '002', aoa: [header, ['u', '学校', '002', '事业', 2026, 3, '甲', 'A', '001', '工资', '001', '财务室', 1, '']] },
      { name: '002-002', aoa: [header, ['u', '学校', '002', '事业', 2026, 3, '甲', 'A', '002', '数币', '001', '财务室', 1, 350]] },
      { name: '单位', aoa: [['学校']] }
    ])
    insertSalaryRun(1, path)
    const plan = await prepareMonthlyPayrollSalaryPush(1)
    expect(plan.salaryFiles.map((file) => [file.salaryType, file.batchCode])).toEqual([['002', '001'], ['002-002', '002']])
    expect(XLSX.read(plan.salaryFiles[1].base64, { type: 'base64' }).SheetNames).toEqual(['002', '单位'])
  })

  it('工资表模式的老文件（单表、只含个别字段列）原样上传，批次按固定版式取到 001', async () => {
    const header = ['单位编码', '单位名称', '工资类别编码', '工资类别名称', '业务年度', '月份', '姓名', '证件号码', '工资批次编码', '工资批次名称', '内设部门编码', '内设部门名称', '部门内序号', '岗位工资']
    const path = writeXls('工资导入_老.xls', [
      { name: '002', aoa: [header, ['u', '学校', '002', '事业', 2026, 3, '甲', 'A', '001', '工资', '001', '财务室', 1, 2200]] },
      { name: '工资类别', aoa: [['事业']] }
    ])
    insertSalaryRun(2, path)
    const plan = await prepareMonthlyPayrollSalaryPush(2)
    expect(plan.salaryFiles).toHaveLength(1)
    expect(plan.salaryFiles[0].batchCode).toBe('001')
    expect(plan.salaryFiles[0].fileName).toBe('工资导入_老.xls')
  })
})

describe('补发推送防重复', () => {
  it('上传成功后重新生成报表（新记录、新文件名），同样的补发不再自动上传', async () => {
    const first = writeXls('退休补发_1.xls', [{ name: '补发工资', aoa: [BACKPAY_HEADER, ['A1', 3, '甲', '事业退休', 2026, 220, '', '']] }])
    insertRun(1, { retiredBackpay: first })
    const plan1 = await prepareMonthlyPayrollSalaryPush(1)
    expect(plan1.backpayFiles).toHaveLength(1)
    expect(plan1.backpayFiles[0].blockedReason).toBeUndefined()
    expect(plan1.backpayFiles[0].rowKeys).toEqual(['A1|2026|3|事业退休'])

    await recordSalaryPushFileResult(1, {
      kind: 'retired-backpay',
      fileName: '退休补发_1.xls',
      outcome: 'success',
      rowKeys: plan1.backpayFiles[0].rowKeys,
      at: '2026-03-10T00:00:00.000Z'
    })

    // 金额改了、换了文件名、换了记录：仍然按人/期/类别认出来
    const second = writeXls('退休补发_2.xls', [{ name: '补发工资', aoa: [BACKPAY_HEADER, ['A1', 3, '甲', '事业退休', 2026, 300, '', '']] }])
    insertRun(2, { retiredBackpay: second })
    const plan2 = await prepareMonthlyPayrollSalaryPush(2)
    expect(plan2.backpayFiles[0].blockedReason).toContain('已经上传过')
  })

  it('删除原报账记录后，永久账本仍阻止同一笔补发再次上传', async () => {
    const first = writeXls('退休补发_删除前.xls', [{ name: '补发工资', aoa: [BACKPAY_HEADER, ['A1', 3, '甲', '事业退休', 2026, 220, '', '']] }])
    insertRun(1, { retiredBackpay: first })
    await recordSalaryPushFileResult(1, {
      kind: 'retired-backpay',
      fileName: '退休补发_删除前.xls',
      outcome: 'success',
      rowKeys: ['A1|2026|3|事业退休'],
      at: '2026-03-10T00:00:00.000Z'
    })
    state.db!.prepare('DELETE FROM monthly_payroll_runs WHERE id = 1').run()

    const second = writeXls('退休补发_删除后.xls', [{ name: '补发工资', aoa: [BACKPAY_HEADER, ['A1', 3, '甲', '事业退休', 2026, 300, '', '']] }])
    insertRun(2, { retiredBackpay: second })
    expect((await prepareMonthlyPayrollSalaryPush(2)).backpayFiles[0].blockedReason).toContain('已经上传过')
  })

  it('结果不明也拦；明确失败可以重来', async () => {
    const file = writeXls('补发.xls', [{ name: '补发工资', aoa: [BACKPAY_HEADER, ['A1', 3, '甲', '事业退休', 2026, 220, '', '']] }])
    insertRun(1, { retiredBackpay: file })
    await recordSalaryPushFileResult(1, { kind: 'retired-backpay', fileName: '补发.xls', outcome: 'failed', rowKeys: ['A1|2026|3|事业退休'], at: '' })
    expect((await prepareMonthlyPayrollSalaryPush(1)).backpayFiles[0].blockedReason).toBeUndefined()

    await recordSalaryPushFileResult(1, { kind: 'retired-backpay', fileName: '补发.xls', outcome: 'unknown', rowKeys: ['A1|2026|3|事业退休'], at: '' })
    expect((await prepareMonthlyPayrollSalaryPush(1)).backpayFiles[0].blockedReason).toContain('结果不明')
  })

  it('升级前已经推送过工资（没有逐文件记录）：补发一律转人工', async () => {
    const file = writeXls('补发.xls', [{ name: '补发工资', aoa: [BACKPAY_HEADER, ['A1', 3, '甲', '事业退休', 2026, 220, '', '']] }])
    state.db!.prepare("INSERT INTO monthly_payroll_runs (id, year, month, salary_push_status) VALUES (9, 2026, 3, 'needs-repush')").run()
    insertRun(1, { retiredBackpay: file })
    expect((await prepareMonthlyPayrollSalaryPush(1)).backpayFiles[0].blockedReason).toContain('升级前')
  })

  it('本期恢复过备份：补发一律转人工', async () => {
    const file = writeXls('补发.xls', [{ name: '补发工资', aoa: [BACKPAY_HEADER, ['A1', 3, '甲', '事业退休', 2026, 220, '', '']] }])
    insertRun(1, { retiredBackpay: file })
    state.restoredAt = new Date(2026, 2, 20)
    expect((await prepareMonthlyPayrollSalaryPush(1)).backpayFiles[0].blockedReason).toContain('恢复过备份')
  })

  it('推送结果只追加，反月结后重新生成的记录也能看到上一条的成功记录', async () => {
    insertRun(1, {})
    await recordSalaryPushFileResult(1, { kind: 'backpay', fileName: 'a.xls', outcome: 'success', rowKeys: ['X|2026|3|事业'], at: '' })
    await recordSalaryPushFileResult(1, { kind: 'retired-salary', fileName: 'b.xls', outcome: 'success', at: '' })
    const stored = JSON.parse(String((state.db!.prepare('SELECT push_file_results FROM monthly_payroll_runs WHERE id = 1').get() as { push_file_results: string }).push_file_results))
    expect(stored.map((item: { kind: string }) => item.kind)).toEqual(['backpay', 'retired-salary'])
  })
})
