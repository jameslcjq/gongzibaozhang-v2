import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import * as XLSX from 'xlsx'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { temporaryLedgerRow } from '../fixtures/temporaryPayrollLedger'
import type { TemporaryPayrollAccountingRequest, TemporaryPayrollTaxReview } from '../../src/shared/temporaryPayrollReport'

const state = vi.hoisted(() => ({ db: undefined as DatabaseSync | undefined, root: '', enabled: true, canEdit: true, failOutput: false, generates: [] as unknown[] } ))
vi.mock('../../src/main/db/connection', () => ({
  getDatabase: async () => state.db,
  all: async (_db: unknown, sql: string, params: unknown[] = []) => state.db!.prepare(sql).all(...params as []),
  get: async (_db: unknown, sql: string, params: unknown[] = []) => state.db!.prepare(sql).get(...params as []),
  run: async (_db: unknown, sql: string, params: unknown[] = []) => state.db!.prepare(sql).run(...params as []),
  runWithLastId: async (_db: unknown, sql: string, params: unknown[] = []) => {
    const result = state.db!.prepare(sql).run(...params as [])
    return { lastId: Number(result.lastInsertRowid), changes: result.changes }
  }
}))
vi.mock('../../src/main/config/paths', () => ({ getImportPath: () => state.root }))
vi.mock('../../src/main/services/historySalary', () => ({ historyUnitKey: (code: string, name: string) => `${code}|${name}` }))
vi.mock('../../src/main/services/unitSettings', () => ({ readUnitSettings: async () => ({ unitImportCode: 'TEST', unitFullName: '虚构测试单位', hasTemporaryStaff: state.enabled }) }))
vi.mock('../../src/main/services/monthly-payroll/integratedPayroll', () => ({ loadIntegratedRows: async () => [] }))
vi.mock('../../src/main/services/localSalaryCycle', () => ({ resolveCurrentSalaryPeriod: async () => ({ year: 2026, month: 9 }) }))
vi.mock('../../src/main/services/excelImportWatcher', () => ({ classifyMonthlyPayrollFile: async () => 'tax' }))
vi.mock('../../src/main/services/readExternalWorkbook', () => ({ readExternalWorkbook: async (path: string) => XLSX.read(readFileSync(path), { type: 'buffer' }) }))
vi.mock('../../src/main/core/permissions/permissions', () => ({ assertPermission: () => { if (!state.canEdit) throw new Error('缺少编辑权限') } }))
vi.mock('../../src/main/services/temporary-payroll/temporaryPayrollOutputService', () => ({
  generateTemporaryPayrollAccounting: async (request: unknown) => {
    state.generates.push(request)
    if (state.failOutput) throw new Error('模拟文件写入失败')
    return { outputId: 1, salaryFilePath: 'test-salary.xlsx', voucherFilePath: 'test-voucher.xlsx' }
  }
}))
import { ensureHistorySalarySchema } from '../../src/main/db/historySalarySchema'
import { ensureTemporaryPayrollSchema } from '../../src/main/db/temporaryPayrollSchema'
import { emptyTemporaryPayrollFunding } from '../../src/shared/temporaryPayrollLedger'
import { getTemporaryPayrollLedger, saveTemporaryPayrollLedger } from '../../src/main/services/temporary-payroll/temporaryPayrollLedgerService'
import { previewTemporaryPayrollTax, generateTemporaryPayrollAfterTaxReview } from '../../src/main/services/temporary-payroll/temporaryPayrollTaxReview'

const request = { period: '2026-09', reportPeriod: '2026-10', version: 1 }
function taxFile(rows: unknown[][] = [['虚构人员甲', 'TEST-IDENTITY-001', 30]], period = '2026-09', name = '任意名称.xlsx') {
  const book = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([
    ['姓名', '证件号码', '应补(退)税额', '税款所属期起', '税款所属期止'],
    ...rows.map(row => [...row, `${period}-01`, `${period}-30`])
  ]), '个税计算')
  XLSX.writeFile(book, join(state.root, name))
}
const confirm = (review: TemporaryPayrollTaxReview, overrides: Partial<TemporaryPayrollAccountingRequest> = {}) => generateTemporaryPayrollAfterTaxReview({
  ...request, taxReviewId: review.reviewId, selectedTaxRowIndexes: review.differences.map(row => row.rowIndex), confirmUnmatched: true, ...overrides
})
beforeEach(async () => {
  state.root = mkdtempSync(join(tmpdir(), 'schoolhire-tax-regression-'))
  state.db = new DatabaseSync(':memory:')
  state.enabled = true; state.canEdit = true; state.failOutput = false; state.generates = []
  await ensureHistorySalarySchema(state.db as never)
  await ensureTemporaryPayrollSchema(state.db as never)
  await saveTemporaryPayrollLedger({ period: request.period, expectedVersion: 0, rows: [temporaryLedgerRow({ preTaxNetPay: 1000, netHousingIncluded: true })], funding: emptyTemporaryPayrollFunding() })
})
afterEach(() => {
  state.db?.close()
  // root 由本测试 mkdtempSync 创建，绝对路径始终位于系统临时目录。
  if (!state.root.startsWith(join(tmpdir(), 'schoolhire-tax-regression-'))) throw new Error('拒绝清理非测试目录')
  rmSync(state.root, { recursive: true, force: true })
})

describe('R-SCHOOLHIRE-TAX-20261019: 报账前核对及另存版本', () => {
  it('预览不写入；确认真实税额后另存新版本，原值和保险、税前基数不变', async () => {
    taxFile()
    const review = await previewTemporaryPayrollTax(request)
    expect(review).toMatchObject({ matchedCount: 1, blockers: [], differences: [{ rowIndex: 1, oldTax: 10, newTax: 30, oldNet: 990, newNet: 970 }] })
    expect((await getTemporaryPayrollLedger({ period: request.period })).importVersion).toBe(1)
    await confirm(review)
    const current = await getTemporaryPayrollLedger({ period: request.period })
    const old = await getTemporaryPayrollLedger({ period: request.period, version: 1 })
    expect(current.importVersion).toBe(2)
    expect(current.rows[0].otherDeductions.personalTax).toBe(30)
    expect(current.rows[0].totals.netPay).toBe(970)
    expect(current.rows[0].preTaxNetPay).toBe(1000)
    expect(current.rows[0].personalInsurance).toEqual(old.rows[0].personalInsurance)
    expect(current.rows[0].amountSources['otherDeductions.personalTax']).toBe('manual')
    expect(old.rows[0].otherDeductions.personalTax).toBe(10)
    expect(state.generates).toEqual([expect.objectContaining({ version: 2 })])
    await expect(confirm(review)).rejects.toThrow('失效')
  })
  it('明确0可以经确认清除旧税额，取消勾选则原版生成、不制造空版本', async () => {
    taxFile([['虚构人员甲', 'TEST-IDENTITY-001', 0]])
    const review = await previewTemporaryPayrollTax(request)
    expect(review.differences[0].newTax).toBe(0)
    await confirm(review, { selectedTaxRowIndexes: [] })
    expect((await getTemporaryPayrollLedger({ period: request.period })).importVersion).toBe(1)
    const next = await previewTemporaryPayrollTax(request)
    await confirm(next)
    expect((await getTemporaryPayrollLedger({ period: request.period })).rows[0].otherDeductions.personalTax).toBe(0)
  })
  it.each([
    [[['虚构人员甲', 'TEST-IDENTITY-001', 20], ['虚构人员甲', 'TEST-IDENTITY-001', 30]], '重复'],
    [[['另一个姓名', 'TEST-IDENTITY-001', 20]], '姓名不同'],
    [[['虚构人员甲', '', 20]], '无对应']
  ])('重复、错名及缺证件号未匹配只提示，不能按姓名或最后一行自动覆盖 %#', async (rows, reason) => {
    taxFile(rows)
    const review = await previewTemporaryPayrollTax(request)
    expect(review.differences).toEqual([])
    expect(review.unmatched[0].reason).toContain(reason)
    await expect(confirm(review, { confirmUnmatched: false })).rejects.toThrow('未匹配')
    await confirm(review)
    expect((await getTemporaryPayrollLedger({ period: request.period })).importVersion).toBe(1)
  })
  it('R-AUDIT-20261126-02: 最新完整有效个税表无此人时生成清零差异；空白税额需人工确认按0处理', async () => {
    // 1. 完整有效个税表不含虚构人员甲（仅有他人），生成 10 -> 0 差异以清除旧税
    taxFile([['虚构人员乙', 'TEST-IDENTITY-002', 20]])
    const absentReview = await previewTemporaryPayrollTax(request)
    expect(absentReview.unmatched).toEqual([])
    expect(absentReview.differences).toEqual([expect.objectContaining({ rowIndex: 1, oldTax: 10, newTax: 0, newNet: 1000 })])
    await confirm(absentReview)
    expect((await getTemporaryPayrollLedger({ period: request.period })).rows[0].otherDeductions.personalTax).toBe(0)

    // 2. 人员在表内但税额空白：先恢复原税额 10，再核对空白表必须经人工确认才能按 0 处理
    const current = await getTemporaryPayrollLedger({ period: request.period })
    await saveTemporaryPayrollLedger({
      period: request.period,
      expectedVersion: current.importVersion,
      rows: [{ ...current.rows[0], otherDeductions: { ...current.rows[0].otherDeductions, personalTax: 10 } }],
      funding: current.funding
    })
    taxFile([['虚构人员甲', 'TEST-IDENTITY-001', '']])
    const blankReview = await previewTemporaryPayrollTax({ ...request, version: 3 })
    expect(blankReview.blankTaxRows).toHaveLength(1)
    await expect(confirm(blankReview, { version: 3, confirmBlankTaxAsZero: false })).rejects.toThrow('空白税额')
    await confirm(blankReview, { version: 3, confirmBlankTaxAsZero: true })
    expect((await getTemporaryPayrollLedger({ period: request.period })).rows[0].otherDeductions.personalTax).toBe(0)
  })
  it('无个税表也必须明确确认保留原值，不能把未匹配当0写入', async () => {
    const review = await previewTemporaryPayrollTax(request)
    expect(review.unmatched).toHaveLength(1)
    await expect(confirm(review, { confirmUnmatched: false })).rejects.toThrow('未匹配')
    await confirm(review)
    expect((await getTemporaryPayrollLedger({ period: request.period })).rows[0].otherDeductions.personalTax).toBe(10)
  })
  it.each(['2026-08', '2026-10'])('按报账申报口径核对期间，%s不能当9月个税生成', async period => {
    taxFile(undefined, period)
    const review = await previewTemporaryPayrollTax(request)
    expect(review.blockers.join()).toContain('税款所属期')
    await expect(confirm(review)).rejects.toThrow('税款所属期')
    expect(state.generates).toHaveLength(0)
  })
  it.each(['#VALUE!', '错误文字', -10, 2000])('错误、负税或导致负实发的税额 %s 拦截生成', async tax => {
    taxFile([['虚构人员甲', 'TEST-IDENTITY-001', tax]])
    const review = await previewTemporaryPayrollTax(request)
    expect(review.blockers.length).toBeGreaterThan(0)
    await expect(confirm(review)).rejects.toThrow()
    expect((await getTemporaryPayrollLedger({ period: request.period })).importVersion).toBe(1)
  })
  it('确认前来源文件变化或新增另一份个税表时拒绝旧预览', async () => {
    taxFile()
    const review = await previewTemporaryPayrollTax(request)
    taxFile([['虚构人员甲', 'TEST-IDENTITY-001', 40]])
    await expect(confirm(review)).rejects.toThrow('文件已变化')
    const next = await previewTemporaryPayrollTax(request)
    taxFile(undefined, '2026-09', '第二份.xlsx')
    await expect(confirm(next)).rejects.toThrow('文件已变化')
    expect((await previewTemporaryPayrollTax(request)).blockers.join()).toContain('多份')
    expect((await getTemporaryPayrollLedger({ period: request.period })).importVersion).toBe(1)
  })
  it('Excel真正的错误单元格不能被解析器当作空白税额继续生成', async () => {
    taxFile()
    const file = join(state.root, '任意名称.xlsx')
    const book = XLSX.read(readFileSync(file), { type: 'buffer' })
    book.Sheets[book.SheetNames[0]].C2 = { t: 'e', v: 15 }
    XLSX.writeFile(book, file)
    const review = await previewTemporaryPayrollTax(request)
    expect(review.blockers.join()).toContain('公式错误')
    await expect(confirm(review)).rejects.toThrow('公式错误')
    expect((await getTemporaryPayrollLedger({ period: request.period })).importVersion).toBe(1)
  })
  it('工资版本变化及伪造行号必须拦截，不能从界面传入任意金额', async () => {
    taxFile()
    const review = await previewTemporaryPayrollTax(request)
    await expect(confirm(review, { selectedTaxRowIndexes: [999] })).rejects.toThrow('选择无效')
    const ledger = await getTemporaryPayrollLedger({ period: request.period })
    await saveTemporaryPayrollLedger({ period: request.period, expectedVersion: 1, rows: ledger.rows, funding: ledger.funding })
    await expect(confirm(review)).rejects.toThrow('工资已变化')
    expect(state.generates).toHaveLength(0)
  })
  it('未授编辑权限不写税额，未启用单位不生成', async () => {
    taxFile()
    const review = await previewTemporaryPayrollTax(request)
    state.canEdit = false
    await expect(confirm(review)).rejects.toThrow('编辑权限')
    state.enabled = false
    await expect(confirm(review)).rejects.toThrow()
    expect(state.generates).toHaveLength(0)
  })
  it('报表失败明确告知已保存的新版本，重试不重复创建版本', async () => {
    taxFile()
    const review = await previewTemporaryPayrollTax(request)
    state.failOutput = true
    await expect(confirm(review)).rejects.toThrow('已保存第2版')
    expect((await getTemporaryPayrollLedger({ period: request.period })).importVersion).toBe(2)
    state.failOutput = false
    const retry = await previewTemporaryPayrollTax({ ...request, version: 2 })
    expect(retry.differences).toEqual([])
    await confirm(retry, { version: 2 })
    expect((await getTemporaryPayrollLedger({ period: request.period })).importVersion).toBe(2)
  })
})
