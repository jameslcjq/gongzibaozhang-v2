import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import * as XLSX from 'xlsx'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { allocateCurrentInsurance, SocialActiveDiffPendingError } from '../../src/main/services/monthly-payroll/monthlyPayrollInsuranceAllocation'
import { INSURANCE_ITEMS } from '../../src/shared/temporaryPayroll'
import scopeFixture from '../fixtures/payroll-scope-current.json'

const state = vi.hoisted(() => ({
  db: undefined as DatabaseSync | undefined,
  root: '',
  unitName: '虚构测试中学',
  hasTemporaryStaff: false,
  salaryPeriodMode: 'previous-month' as 'current-month' | 'previous-month'
}))

const activeFields = [
  '证件号码', '姓名', '工资批次编码', '业务年度', '月份',
  '岗位工资', '薪级工资', '岗位津贴', '生活补贴',
  '绩效工资', '工作性津贴', '教（工）龄补贴', '特岗性津补贴',
  '交通费', '公车补贴', '住房补贴', '基础绩效奖', '补发工资',
  '其他一', '其他二', '其他三',
  '公积金', '养老保险缴费', '职业年金缴费', '医疗保险', '失业保险',
  '支出一', '支出二', '支出三',
  '补扣工资', '当月个人所得税', '应发工资', '代扣工资', '代扣合计', '实发合计'
]

vi.mock('../../src/main/config/paths', () => ({
  getTempPath: (...parts: string[]) => join(state.root, ...parts),
  getMonthlyPayrollTempPath: (...parts: Array<string | number>) => join(state.root, ...parts.map(String)),
  getSalaryPeriodOutputPath: () => state.root,
  getUniqueDataOutputPath: (name: string) => join(state.root, name)
}))
vi.mock('../../src/main/db/connection', () => ({
  getDatabase: async () => state.db,
  all: async (_db: unknown, sql: string, params: unknown[] = []) => state.db!.prepare(sql).all(...(params as [])),
  get: async (_db: unknown, sql: string, params: unknown[] = []) => state.db!.prepare(sql).get(...(params as [])),
  run: async (_db: unknown, sql: string, params: unknown[] = []) => { state.db!.prepare(sql).run(...(params as [])) }
}))
vi.mock('../../src/main/db/schema', () => ({
  quoteIdentifier: (name: string) => `"${name}"`,
  getWorksheetLocalColumns: () => activeFields.map((name) => ({
    columnName: name,
    field: { name, controlType: ['证件号码', '姓名', '工资批次编码'].includes(name) ? 2 : 6 }
  }))
}))
vi.mock('../../src/main/services/worksheetTable', () => ({
  getWorksheetByName: (name: string) => ({ name, worksheetId: name, fields: activeFields.map((f) => ({ name: f, fieldId: f, type: 'text', controlType: 6 })) }),
  tableNameOf: (sheet: { name: string }) => `"${sheet.name}"`,
  findColumnByName: (_sheet: unknown, name: string) => name
}))
vi.mock('../../src/main/services/unitSettings', () => ({
  readUnitSettings: async () => ({
    unitImportCode: 'TEST-UNIT',
    unitFullName: state.unitName,
    hasTemporaryStaff: state.hasTemporaryStaff,
    schoolHireSalaryPeriodMode: state.salaryPeriodMode
  })
}))
vi.mock('../../src/main/services/readExternalWorkbook', () => ({
  readExternalWorkbook: async (path: string) => XLSX.read(readFileSync(path), { type: 'buffer' })
}))
vi.mock('../../src/main/services/localSalaryCycle', () => ({
  resolveCurrentSalaryPeriod: async () => ({ year: 2026, month: 10 })
}))
vi.mock('../../src/main/services/monthly-payroll/invalidateWorksheetPayrollRuns', () => ({
  invalidateWorksheetPayrollRuns: async () => {}
}))

import { parseTaxWorkbook } from '../../src/main/services/monthly-payroll/monthlyPayrollParsers'
import { validateMonthlyPayrollSourcePeriods } from '../../src/main/services/monthly-payroll/monthlyPayrollPeriodChecks'
import { loadIntegratedActiveAggregates } from '../../src/main/services/monthly-payroll/monthlyPayrollDataLoaders'
import {
  applyTaxToSalarySummary,
  buildTaxByIdCardFromSummary,
  buildWorkbookTaxByIdCardMap
} from '../../src/main/services/monthly-payroll/monthlyPayrollTax'
import {
  assertPayrollOutputPersonnelScope,
  PayrollBlankTaxReviewRequired
} from '../../src/main/services/temporary-payroll/temporaryStaffOutputScope'
import { applyTaxAndRecomputeIntegratedActive, payrollReviewSourceHash } from '../../src/main/services/monthly-payroll/integratedPayroll'
import { reconcileMonthlyPayrollReport } from '../../src/main/services/monthly-payroll/monthlyPayrollReconciliation'
import { ensureTemporaryPayrollSchema } from '../../src/main/db/temporaryPayrollSchema'
import { ensureHistorySalarySchema } from '../../src/main/db/historySalarySchema'

function writeXlsx(fileName: string, rows: unknown[][], mutate?: (sheet: XLSX.WorkSheet) => void): string {
  const path = join(state.root, fileName)
  const wb = XLSX.utils.book_new()
  const ws = XLSX.utils.aoa_to_sheet(rows)
  mutate?.(ws)
  XLSX.utils.book_append_sheet(wb, ws, 'Sheet1')
  XLSX.writeFile(wb, path)
  return path
}

beforeEach(async () => {
  state.root = mkdtempSync(join(tmpdir(), 'batch2-tax-alias-'))
  state.db = new DatabaseSync(':memory:')
  state.hasTemporaryStaff = false
  state.salaryPeriodMode = 'previous-month'
  await ensureTemporaryPayrollSchema(state.db as never)
  await ensureHistorySalarySchema(state.db as never)
  const cols = activeFields.map((f) => `"${f}" ${['证件号码', '姓名', '工资批次编码'].includes(f) ? 'TEXT' : 'REAL DEFAULT 0'}`).join(', ')
  state.db.exec(`
    CREATE TABLE app_settings (key TEXT PRIMARY KEY, value TEXT, updated_at TEXT);
    CREATE TABLE operation_batches (id INTEGER PRIMARY KEY, kind TEXT, target_name TEXT, meta_json TEXT);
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
    CREATE TABLE monthly_payroll_source_versions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      year INTEGER, month INTEGER, kind TEXT, file_path TEXT, archive_path TEXT,
      file_name TEXT, file_size INTEGER, sha256 TEXT, row_count INTEGER,
      total_amount REAL, summary_json TEXT, status TEXT, replaced_at TEXT, created_at TEXT
    );
    CREATE TABLE monthly_payroll_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      year INTEGER, month INTEGER, unit_full_name TEXT, tax_field TEXT,
      data_source_mode TEXT, report_snapshot TEXT, is_outdated INTEGER DEFAULT 0,
      archived_at TEXT, created_at TEXT
    );
    CREATE TABLE "在职工资" (id INTEGER PRIMARY KEY AUTOINCREMENT, ${cols}, md_updated_at TEXT);
    CREATE TABLE "退休工资" (id INTEGER PRIMARY KEY AUTOINCREMENT, "证件号码" TEXT, "姓名" TEXT, "工资批次编码" TEXT, "业务年度" INTEGER DEFAULT 2026, "月份" INTEGER DEFAULT 10, "住房补贴" REAL DEFAULT 0, "补发工资" REAL DEFAULT 0, "其他一" REAL DEFAULT 0, "代扣工资" REAL DEFAULT 0, "应发工资小计" REAL DEFAULT 0, "实发合计" REAL DEFAULT 0, md_updated_at TEXT);
    CREATE TABLE "其他工资" (id INTEGER PRIMARY KEY AUTOINCREMENT, "证件号码" TEXT, "姓名" TEXT, "工资批次编码" TEXT, "业务年度" INTEGER DEFAULT 2026, "月份" INTEGER DEFAULT 10, "住房补贴" REAL DEFAULT 0, "补发工资" REAL DEFAULT 0, "其他一" REAL DEFAULT 0, "代扣工资" REAL DEFAULT 0, "应发工资小计" REAL DEFAULT 0, "实发合计" REAL DEFAULT 0, md_updated_at TEXT);
  `)
  state.db.prepare('INSERT INTO app_settings (key, value) VALUES (?, ?)').run(
    'monthly-payroll',
    JSON.stringify({ dataSourceMode: 'integrated', taxField: '补扣工资' })
  )
})

afterEach(() => {
  state.db?.close()
  rmSync(state.root, { recursive: true, force: true })
})

describe('R-AUDIT-20261126-01 扩展工资项目借贷不平拦截', () => {
  it('统计六个暂不使用项目的非零人数与合计金额，全为零时不拦截', async () => {
    state.db!.prepare(`
      INSERT INTO "在职工资" ("证件号码","姓名","工资批次编码","业务年度","月份","岗位工资","基础绩效奖","其他二","应发工资","实发合计")
      VALUES ('320101199001010011','虚构甲','001',2026,10,3000,500,120,3620,3620),
             ('320101199001010029','虚构乙','001',2026,10,3000,300,0,3300,3300)
    `).run()

    const agg = await loadIntegratedActiveAggregates()
    expect(agg.基础绩效奖).toBe(800)
    expect(agg.unsupportedExtendedPayItems).toEqual([
      { fieldName: '基础绩效奖', count: 2, total: 800 },
      { fieldName: '其他二', count: 1, total: 120 }
    ])
  })
})

describe('R-AUDIT-20261126-02 个税异常金额、空白确认与换表清旧税', () => {
  it('非数字文本、乱码及 Excel 错误公式立即阻断并列出人员与原内容', async () => {
    const badTextFile = writeXlsx('bad-text.xlsx', [
      ['姓名', '证件号码', '应补（退）税额', '税款所属期起', '税款所属期止'],
      ['虚构张三', '320101199001010011', '待定核实', '2026-09-01', '2026-09-30']
    ])
    await expect(parseTaxWorkbook(badTextFile)).rejects.toThrow(/虚构张三.*待定核实/)

    const badFormulaFile = writeXlsx('bad-formula.xlsx', [
      ['姓名', '证件号码', '应补（退）税额', '税款所属期起', '税款所属期止'],
      ['虚构李四', '320101199001010029', 0, '2026-09-01', '2026-09-30']
    ], (ws) => {
      ws.C2 = { t: 'e', v: 0x0f, w: '#VALUE!' }
    })
    await expect(parseTaxWorkbook(badFormulaFile)).rejects.toThrow(/虚构李四.*公式错误|#VALUE!/)
  })

  it('有人员但税额空白进入人工核对流程，不静默清零也不自动沿用旧税', async () => {
    state.db!.prepare(`
      INSERT INTO "在职工资" ("证件号码","姓名","工资批次编码","业务年度","月份","岗位工资","补扣工资","应发工资","代扣工资","实发合计")
      VALUES ('320101199001010011','虚构张三','001',2026,10,5000,80,5000,80,4920),
             ('320101199001010029','虚构李四','001',2026,10,5000,50,5000,50,4950)
    `).run()
    const blankFile = writeXlsx('blank-tax.xlsx', [
      ['姓名', '证件号码', '应补（退）税额', '税款所属期起', '税款所属期止'],
      ['虚构张三', '320101199001010011', '', '2026-09-01', '2026-09-30'],
      ['虚构李四', '320101199001010029', 20, '2026-09-01', '2026-09-30']
    ])
    const tax = await parseTaxWorkbook(blankFile)
    expect(tax.rows).toHaveLength(1)
    expect(tax.blankTaxRows).toHaveLength(1)
    expect(tax.blankTaxRows?.[0]).toMatchObject({ name: '虚构张三', idCard: '320101199001010011', rowNumber: 2 })
    expect(() => validateMonthlyPayrollSourcePeriods({ year: 2026, month: 10 }, undefined, tax)).not.toThrow()

    const sha = createHash('sha256').update(readFileSync(blankFile)).digest('hex')
    let caught: PayrollBlankTaxReviewRequired | undefined
    try {
      await assertPayrollOutputPersonnelScope('2026-10', undefined, tax, undefined, undefined, { sourceSha256: sha })
    } catch (error) {
      if (error instanceof PayrollBlankTaxReviewRequired) caught = error
      else throw error
    }
    expect(caught).toBeInstanceOf(PayrollBlankTaxReviewRequired)
    expect(caught!.review.rows[0]).toMatchObject({ name: '虚构张三', rowNumber: 2 })

    // 确认后按 0 元并入 tax.rows
    await assertPayrollOutputPersonnelScope('2026-10', undefined, tax, undefined, undefined, {
      sourceSha256: sha,
      blankTaxZeroToken: caught!.review.token
    })
    expect(tax.rows.find((r) => r.idCard === '320101199001010011')?.taxAmount).toBe(0)
  })
})

describe('R-AUDIT-20261126-04 无校聘人员单位社保差异可人工确认', () => {
  const regularDeclarations = () => scopeFixture.items
    .filter(([key]) => key !== 'pension-enterprise')
    .flatMap(([key, _count, personal, employer], index) => {
      const item = INSURANCE_ITEMS.find((def) => def.key === key)!
      return item.sides.map((side) => ({
        rowIndex: index * 2 + (side === 'personal' ? 1 : 2),
        unitCode: 'TEST',
        periodStart: scopeFixture.period,
        periodEnd: scopeFixture.period,
        headcount: 2,
        chargeType: '正常应缴',
        projectName: '',
        itemName: `${item.label}（${side === 'personal' ? '个人缴纳' : '单位缴纳'}）`,
        amount: Number(side === 'personal' ? personal : employer)
      }))
    })

  it('无校聘单位遇到在职人数或个人四险差异进入待确认，确认后按实际申报入账且不归入校聘', () => {
    const rows = regularDeclarations()
    const active = {
      headcount: 3, // 与申报 2 人不一致（如调出减员时间差）
      idCards: ['A', 'B', 'C'],
      personal: { 'pension-institution': 25, annuity: 10, unemployment: 2 },
      medicalPersonalMerged: 10
    }
    // 未启用确认收集时保持默认阻断
    expect(() => allocateCurrentInsurance(rows, scopeFixture.period, active, [], 0)).toThrow()

    // 启用收集时抛出 SocialActiveDiffPendingError
    expect(() => allocateCurrentInsurance(rows, scopeFixture.period, active, [], 0, { collectActiveDiffs: true }))
      .toThrow(SocialActiveDiffPendingError)

    // 人工确认后放行：按实际申报金额入账，不生成 schoolHire，写入提醒
    const confirmed = allocateCurrentInsurance(rows, scopeFixture.period, active, [], 0, { allowActiveDiff: true })
    expect(confirmed.schoolHire).toBeUndefined()
    expect(confirmed.allocationWarnings?.length).toBeGreaterThan(0)
    expect(confirmed.allocationWarnings?.join('\n')).toContain('已人工确认')
  })

  it('无校聘单位出现企业养老险种冲突时仍硬阻断，不可人工放行', () => {
    const rowsWithEnterprise = scopeFixture.items.flatMap(([key, count, personal, employer], index) => {
      const item = INSURANCE_ITEMS.find((def) => def.key === key)!
      return item.sides.map((side) => ({
        rowIndex: index * 2 + (side === 'personal' ? 1 : 2),
        unitCode: 'TEST',
        periodStart: scopeFixture.period,
        periodEnd: scopeFixture.period,
        headcount: Number(count),
        chargeType: '正常应缴',
        projectName: '',
        itemName: `${item.label}（${side === 'personal' ? '个人缴纳' : '单位缴纳'}）`,
        amount: Number(side === 'personal' ? personal : employer)
      }))
    })
    const active = { headcount: 2, idCards: ['A', 'B'], personal: { 'pension-institution': 20, annuity: 10, unemployment: 2 }, medicalPersonalMerged: 8 }
    expect(() => allocateCurrentInsurance(rowsWithEnterprise, scopeFixture.period, active, [], 0, { collectActiveDiffs: true }))
      .toThrow('企业职工养老')
    expect(() => allocateCurrentInsurance(rowsWithEnterprise, scopeFixture.period, active, [], 0, { allowActiveDiff: true }))
      .toThrow('企业职工养老')
  })
})

describe('R-AUDIT-20261126-08 身份证笔误人工确认结果全链路贯通', () => {
  it('已确认别名同时覆盖人员分流、工资表扣税、库表写税及打印映射，不误判本人已缴', async () => {
    // 本地库在职工资存正确身份证 TARGET-ID，工资表或个税表存在笔误 SOURCE-ID，且已人工确认别名
    state.db!.prepare(`
      INSERT INTO "在职工资" ("证件号码","姓名","工资批次编码","业务年度","月份","岗位工资","应发工资","实发合计")
      VALUES ('TARGET-ID-001','虚构王五','001',2026,10,4000,4000,4000)
    `).run()
    state.db!.prepare(`
      INSERT INTO monthly_payroll_identity_aliases (worksheet_name, source_name, source_id_card, target_name, target_id_card)
      VALUES ('在职工资', '虚构王五', 'SOURCE-TYPO-001', '虚构王五', 'TARGET-ID-001')
    `).run()

    const taxFile = writeXlsx('alias-tax.xlsx', [
      ['姓名', '证件号码', '应补（退）税额', '税款所属期起', '税款所属期止'],
      ['虚构王五', 'SOURCE-TYPO-001', 45, '2026-09-01', '2026-09-30']
    ])
    const tax = await parseTaxWorkbook(taxFile)
    const sha = createHash('sha256').update(readFileSync(taxFile)).digest('hex')

    // 1. 人员分流：不再误判为未匹配/本人已缴
    const personallyPaid = await assertPayrollOutputPersonnelScope('2026-10', undefined, tax, undefined, undefined, { sourceSha256: sha })
    expect(personallyPaid).toBeUndefined()
    expect(tax.personnelScope?.regular).toHaveLength(1)
    expect(tax.personnelScope?.unmatched).toHaveLength(0)

    // 2. 工资表模式：工资表是笔误 SOURCE-TYPO-001，个税表是正确 TARGET-ID-001，也能通过已确认别名正确扣税与打印
    const workbookSalary = {
      active: { 个税: 0, 五险一金: 0, 实发工资合计: 4000 },
      survivor: {},
      activePeople: [{ idCard: 'SOURCE-TYPO-001', name: '虚构王五', account: '', rowNumber: 5, values: { 当月个人所得税: 0, 代扣合计: 0, 实发合计: 4000 } }],
      survivorPeople: []
    }
    const taxWithTargetId = {
      totalTax: 45,
      rows: [{ idCard: 'TARGET-ID-001', name: '虚构王五', taxAmount: 45, rowNumber: 2 }],
      missingIdCards: [],
      periods: [{ startMonth: '2026-09', endMonth: '2026-09', rowCount: 1 }]
    }
    const workbookTaxMap = await buildWorkbookTaxByIdCardMap(workbookSalary, taxWithTargetId)
    expect(workbookTaxMap['SOURCE-TYPO-001']).toBe(45)
    const updatedSalary = applyTaxToSalarySummary(workbookSalary, workbookTaxMap, { clearTaxWhenMissing: true })
    expect(updatedSalary.activePeople[0].values['当月个人所得税']).toBe(45)
    expect(updatedSalary.active['实发工资合计']).toBe(3955)

    // 3. 本地库在职表写税：个税表为笔误 SOURCE-TYPO-001，能正确映射到 TARGET-ID-001
    const dbTaxMap = buildTaxByIdCardFromSummary(tax, new Map([['SOURCE-TYPO-001', 'TARGET-ID-001']]))
    expect(dbTaxMap['TARGET-ID-001']).toBe(45)
    const wfInput = { year: 2026, month: 10, taxWorkbookPath: taxFile, dataSourceMode: 'integrated' as const }
    let reviewToken = ''
    try {
      await applyTaxAndRecomputeIntegratedActive(dbTaxMap, { clearTaxWhenMissing: true }, {}, { input: wfInput, sourceHash: payrollReviewSourceHash(wfInput) })
    } catch (err: any) {
      if (err?.preview?.token) reviewToken = err.preview.token
      else throw err
    }
    expect(reviewToken).not.toBe('')
    await applyTaxAndRecomputeIntegratedActive(dbTaxMap, { clearTaxWhenMissing: true }, {}, { input: { ...wfInput, payrollReviewToken: reviewToken }, sourceHash: payrollReviewSourceHash(wfInput) })
    const savedRow = state.db!.prepare('SELECT "补扣工资" AS tax, "实发合计" AS actual FROM "在职工资"').get() as { tax: number; actual: number }
    expect(savedRow).toEqual({ tax: 45, actual: 3955 })

    // 4. 复核核对：工资表实发、补发工资明细与本地库实发完全一致
    const backpayRow = Array.from({ length: 24 }, () => '' as string | number)
    backpayRow[0] = 'TARGET-ID-001'
    backpayRow[2] = '虚构王五'
    backpayRow[9] = -45
    const reconciliation = await reconcileMonthlyPayrollReport({
      salary: updatedSalary,
      tax: taxWithTargetId,
      dataSourceMode: 'salary-workbook',
      sheets: [{ name: '补发工资', columns: [], rows: [backpayRow] }]
    })
    expect(reconciliation.issues.filter((i) => i.severity === 'error')).toEqual([])
  })
})
