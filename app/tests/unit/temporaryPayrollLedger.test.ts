vi.mock('../../src/main/services/monthly-payroll/monthlyPayrollSources', () => ({ listMonthlyPayrollSourceVersions: async () => [] }))
import updatedSchoolHire from '../fixtures/schoolhire-payroll-v3-updated.json'
import blankV3 from '../fixtures/schoolhire-payroll-v3-blank.json'
import { buildTemporaryPayrollReport, captureTemporaryPayrollReportSnapshot } from '../../src/main/services/temporary-payroll/temporaryPayrollReport'
import schoolHireV3 from '../fixtures/schoolhire-payroll-v3.json'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as XLSX from 'xlsx'
import declarationFixture from '../fixtures/social-declaration-2026-09.json'

const state = vi.hoisted(() => ({
  db: undefined as DatabaseSync | undefined,
  workbooks: new Map<string, unknown>(),
  enabled: true,
  unitCode: 'TEST-TEMP',
  activeIds: new Set<string>(),
  workbookReads: 0,
  activeMonth: 9,
  salaryPeriodMode: 'current-month' as 'current-month' | 'previous-month',
  activeError: '', beforeStatement: undefined as ((sql: string) => void) | undefined
}))
vi.mock('../../src/main/db/connection', () => ({
  getDatabase: async () => state.db,
  all: async (_db: unknown, sql: string, params: unknown[] = []) => state.db!.prepare(sql).all(...(params as [])),
  get: async (_db: unknown, sql: string, params: unknown[] = []) => state.db!.prepare(sql).get(...(params as [])),
  run: async (_db: unknown, sql: string, params: unknown[] = []) => {
    state.beforeStatement?.(sql)
    return state.db!.prepare(sql).run(...(params as []))
  },
  runWithLastId: async (_db: unknown, sql: string, params: unknown[] = []) => {
    const result = state.db!.prepare(sql).run(...(params as []))
    return { lastId: Number(result.lastInsertRowid), changes: result.changes }
  }
}))
vi.mock('../../src/main/services/unitSettings', () => ({
  readUnitSettings: async () => ({
    unitImportCode: state.unitCode,
    unitFullName: '虚构临时工资单位',
    hasTemporaryStaff: state.enabled,
    largeMedicalMonthlyRate: 5,
    schoolHireSalaryPeriodMode: state.salaryPeriodMode
  })
}))
vi.mock('../../src/main/services/historySalary', () => ({
  historyUnitKey: (code: string, name: string) => `${code}|${name}`
}))
vi.mock('../../src/main/services/localSalaryCycle', () => ({
  resolveCurrentSalaryPeriod: async () => {
    if (state.activeError) throw new Error(state.activeError)
    return { year: 2026, month: state.activeMonth }
  }
}))
vi.mock('../../src/main/services/monthly-payroll/integratedPayroll', () => ({
  loadIntegratedRows: async () => [...state.activeIds].map((idCard) => ({ idCard, name: '虚构在职' }))
}))
vi.mock('../../src/main/services/temporary-payroll/activeSideTotals', () => ({
  loadActiveSideTotals: async () => {
    if (state.activeError) throw new Error(state.activeError)
    return {
    idCards: new Set(state.activeIds), names: new Set<string>(), personal: {}, headcount: 0,
    medicalPersonalMerged: 0, housingPersonal: 0, personalTax: 0, personalTaxSource: 'integrated',
    personalTaxNote: '', source: 'current-tables'
  }}
}))
vi.mock('../../src/main/services/readExternalWorkbook', () => ({
  readExternalWorkbook: async (path: string) => {
    state.workbookReads += 1
    if (!state.workbooks.has(path)) throw new Error(`没有准备虚构工作簿 ${path}`)
    return state.workbooks.get(path)
  }
}))

import { ensureHistorySalarySchema } from '../../src/main/db/historySalarySchema'
import { ensureTemporaryPayrollSchema } from '../../src/main/db/temporaryPayrollSchema'
import {
  deleteTemporaryPayrollRecords,
  getTemporaryPayrollLedger,
  listTemporaryPayrollLedgerPeriods,
  saveTemporaryPayrollLedger
} from '../../src/main/services/temporary-payroll/temporaryPayrollLedgerService'
import { commitTemporaryPayrollImport, previewTemporaryPayrollImport } from '../../src/main/services/temporary-payroll/temporaryPayrollStore'
import { runTemporaryPayrollReconcile } from '../../src/main/services/temporary-payroll/temporaryPayrollReconcileService'
import {
  emptyTemporaryPayrollFunding,
  TEMPORARY_PAYROLL_COVERAGE_FIELDS,
  TEMPORARY_PAYROLL_EARNING_FIELDS,
  TEMPORARY_PAYROLL_EMPLOYER_ITEMS,
  TEMPORARY_PAYROLL_OTHER_DEDUCTION_FIELDS,
  TEMPORARY_PAYROLL_PERSONAL_ITEMS,
  type TemporaryPayrollLedgerRowInput
} from '../../src/shared/temporaryPayrollLedger'

function row(overrides: Partial<TemporaryPayrollLedgerRowInput> = {}): TemporaryPayrollLedgerRowInput {
  return {
    rowIndex: 1, name: '虚构甲', idCard: 'TEMP-001', department: '虚构组', jobTitle: '岗位甲',
    businessType: '临聘', bankName: '测试银行', bankAccount: 'TEST-BANK-001', taxIncomeCategory: '工资薪金',
    earnings: { ...Object.fromEntries(TEMPORARY_PAYROLL_EARNING_FIELDS.map((key) => [key, 0])), basicSalary: 1000 },
    personalInsurance: { ...Object.fromEntries(TEMPORARY_PAYROLL_PERSONAL_ITEMS.map((key) => [key, 0])), 'pension-enterprise': 80 },
    employerInsurance: Object.fromEntries(TEMPORARY_PAYROLL_EMPLOYER_ITEMS.map((key, index) => [key, index + 1])),
    otherDeductions: { ...Object.fromEntries(TEMPORARY_PAYROLL_OTHER_DEDUCTION_FIELDS.map((key) => [key, 0])), personalTax: 20 },
    coverage: {}, bases: Object.fromEntries(TEMPORARY_PAYROLL_COVERAGE_FIELDS.map((key) => [key, null])),
    remark: '虚构测试', ...overrides
  }
}
const input = (rows: TemporaryPayrollLedgerRowInput[] = [row()], expectedVersion = 0) => ({
  period: '2026-09', expectedVersion, rows, funding: emptyTemporaryPayrollFunding()
})
function workbook(basicSalary = 1000, name = '虚构甲'): void {
  const book = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([
    ['虚构单位临时人员9月份工资表'],
    ['所属月份', '2026-09'],
    ['姓名', '证件号码', '基本工资', '个税', '养老单位', '大额医疗单位', '基本医疗个人', '银行账号', '部门'],
    [name, 'TEMP-001', basicSalary, 20, 160, 0, '', 'TEST-BANK-001', '虚构组']
  ]), '临时人员工资')
  state.workbooks.set('/virtual/payroll.xlsx', book)
}

beforeEach(async () => {
  state.db = new DatabaseSync(':memory:')
  state.db.exec('PRAGMA foreign_keys = ON')
  state.enabled = true
  state.unitCode = 'TEST-TEMP'
  state.activeIds.clear()
  state.workbooks.clear()
  state.workbookReads = 0
  state.activeError = ''
  state.activeMonth = 9
  state.salaryPeriodMode = 'current-month'
  state.beforeStatement = undefined
  await ensureHistorySalarySchema(state.db as never)
  await ensureTemporaryPayrollSchema(state.db as never)
})
afterEach(() => state.db?.close())

async function importConfirmed() {
  const preview=await previewTemporaryPayrollImport('/virtual/payroll.xlsx','2026-09')
  return commitTemporaryPayrollImport('/virtual/payroll.xlsx','2026-09',{previewId:preview.previewId,expectedVersion:preview.existingVersion,sourceContentHash:preview.sourceContentHash,confirmReplaceManualEdits:true})
}

describe('临时工资月度台账：版本保存与独立核算', () => {
  it('R-SCHOOLHIRE-20261018: 选择独立所属月份并保留各月份数据', async () => {
    const empty = await getTemporaryPayrollLedger({ period: '2024-01' })
    expect(empty).toMatchObject({ importVersion: 0, isCurrent: true, status: 'draft', rows: [], readOnlyReason: '' })
    await saveTemporaryPayrollLedger({ ...input([]), period: '2024-01' })
    expect(await listTemporaryPayrollLedgerPeriods()).toHaveLength(1)
    expect((await getTemporaryPayrollLedger({})).period).toBe('2024-01')
  })

  it('R-SCHOOLHIRE-20261018: 首次空库不读取三张表，建议上月且跨年正确', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2027, 0, 12))
    state.salaryPeriodMode = 'previous-month'
    state.activeError = '三张工资表里没有数据，无法判断当前月份。'
    try {
      const ledger = await getTemporaryPayrollLedger({})
      expect(ledger.period).toBe('2026-12')
      expect(ledger.readOnlyReason).toBe('')
    } finally { vi.useRealTimers() }
  })

  it('R-SCHOOLHIRE-20261018: 在职已到10月，v3九月工资可预览并提交为独立版本', async () => {
    state.activeMonth = 10
    const book = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(schoolHireV3.rows), '校聘人员工资')
    state.workbooks.set('/virtual/v3.xlsx', book)
    const preview = await previewTemporaryPayrollImport('/virtual/v3.xlsx', '2026-09')
    expect(preview.blockers).toEqual([])
    const result = await commitTemporaryPayrollImport('/virtual/v3.xlsx', '2026-09', {
      previewId: preview.previewId, expectedVersion: preview.existingVersion, sourceContentHash: preview.sourceContentHash
    })
    expect(result.period).toBe('2026-09')
    const ledger = await getTemporaryPayrollLedger({ period: '2026-09' })
    expect(ledger.rows[0]).toMatchObject({ preTaxNetPay: 2400, netHousingIncluded: true })
    expect(ledger.totals.netPay).toBe(2338.9)
    expect(ledger.totals.complete.netPay).toBe(true)
    expect(ledger.rows[0].personalInsurance.housing).toBe(1031)
    expect(ledger.totals.employerTotal).toBe(2287.23)
  })

  it('R-SCHOOLHIRE-BLANK-20261019: 空白金额按0保存计算，19人可直接输出且不重复扣保险', async () => {
    const book = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(blankV3.rows), '校聘工资')
    state.workbooks.set('/virtual/blank-v3.xlsx', book)
    const preview = await previewTemporaryPayrollImport('/virtual/blank-v3.xlsx', '2026-09')
    expect(preview.blockers).toEqual([])
    expect(preview.netPay).toBe(94938.9)
    expect(preview.deductionTotal).toBe(61.1)
    expect(preview.warnings.join()).not.toContain('待核查')
    await commitTemporaryPayrollImport('/virtual/blank-v3.xlsx', '2026-09', {
      previewId: preview.previewId, expectedVersion: preview.existingVersion, sourceContentHash: preview.sourceContentHash
    })
    const ledger = await getTemporaryPayrollLedger({ period: '2026-09' })
    expect(ledger.rows).toHaveLength(19)
    expect(ledger.rows[0].preTaxNetPay).toBe(5000)
    expect(ledger.rows[0].earnings.otherSalary).toBe(0)
    expect(ledger.rows[0].totals.netPay).toBe(4938.9)
    expect(ledger.rows[1].otherDeductions.personalTax).toBe(0)
    expect(ledger.rows[1].personalInsurance.housing).toBe(0)
    expect(ledger.rows[1].totals.netPay).toBe(5000)
    expect(ledger.totals.complete.netPay).toBe(true)
    expect(() => buildTemporaryPayrollReport(captureTemporaryPayrollReportSnapshot(ledger, '2026-10-19T00:00:00Z'), { includeEmployer: false, historical: false })).not.toThrow()
  })

  it('R-SCHOOLHIRE-BLANK-20261019: 明确填税后仍核实实发，错误金额不能作为空白放过', async () => {
    const rows = structuredClone(blankV3.rows)
    for (const row of rows.slice(2)) row[12] = 0
    rows[2][7] = 4990
    const book = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), '校聘工资')
    state.workbooks.set('/virtual/blank-wrong.xlsx', book)
    const preview = await previewTemporaryPayrollImport('/virtual/blank-wrong.xlsx', '2026-09')
    expect(preview.blockers.join()).toContain('实发工资不通过校验')
    expect((await getTemporaryPayrollLedger({ period: '2026-09' })).rows).toHaveLength(0)
  })

  it('R-SCHOOLHIRE-BLANK-20261019: 已扣公积金不重复扣除，空白公积金按0保存', async () => {
    const personalInsurance = { ...row().personalInsurance, housing: null }
    const saved = await saveTemporaryPayrollLedger(input([row({ preTaxNetPay: 5000, netHousingIncluded: true, personalInsurance })]))
    expect(saved.rows[0].totals.netPay).toBe(4980)
    expect(saved.rows[0].totals.complete.netPay).toBe(true)
    expect(saved.rows[0].personalInsurance.housing).toBe(0)
    const changed = await saveTemporaryPayrollLedger(input([row({ preTaxNetPay: 5000, netHousingIncluded: false, personalInsurance })], 1))
    expect(changed.rows[0].totals.complete.netPay).toBe(true)
  })

  it('完整单位七项单独汇总，既有个人应发/代扣/实发不随单位部分变化', async () => {
    const saved = await saveTemporaryPayrollLedger(input())
    expect(saved.totals).toMatchObject({ grossPay: 1000, deductionTotal: 100, netPay: 900, employerTotal: 28, complete: { employerTotal: true, netPay: true } })
    expect(saved.rows[0]).toMatchObject({ jobTitle: '岗位甲', businessType: '临聘', bankName: '测试银行', bankAccount: 'TEST-BANK-001', taxIncomeCategory: '工资薪金', bases: { medical: null } })
    expect(saved.rows[0].amountSources['employerInsurance.medical-large']).toBe('manual')
    const edited = await saveTemporaryPayrollLedger(input([row({ employerInsurance: { ...row().employerInsurance, 'medical-large': 900 } })], 1))
    expect(edited.totals).toMatchObject({ grossPay: 1000, deductionTotal: 100, netPay: 900, employerTotal: 925 })
  })

  it('更正形成新版本，旧明细保留、旧输出过期，资金归属及付款事实不会重置', async () => {
    const first = await saveTemporaryPayrollLedger({ ...input(), funding: { ...emptyTemporaryPayrollFunding(), salary: { fundNature: '单位资金', budgetProject: '虚构项目', paymentChannel: '银行' } } })
    state.db!.exec("UPDATE temporary_payroll_periods SET salary_payment_status='paid', insurance_payment_status='paid', housing_payment_status='paid'")
    state.db!.exec("INSERT INTO temporary_payroll_outputs (period_id,kind) SELECT id,'excel' FROM temporary_payroll_periods WHERE is_current=1")
    const saved = await saveTemporaryPayrollLedger({ ...input([row({ earnings: { ...row().earnings, basicSalary: 1200 } })], 1), funding: first.funding })
    expect(saved).toMatchObject({ importVersion: 2, salaryPaymentStatus: 'paid', insurancePaymentStatus: 'paid', housingPaymentStatus: 'paid', funding: first.funding, lastReconciliation: null })
    const old = await getTemporaryPayrollLedger({ period: '2026-09', version: 1 })
    expect(old).toMatchObject({ isCurrent: false, totals: { grossPay: 1000 } })
    expect(old.readOnlyReason).toContain('历史版本')
    expect(state.db!.prepare('SELECT outdated FROM temporary_payroll_outputs').get()).toMatchObject({ outdated: 1 })
    expect(saved.versions.map((item) => [item.importVersion, item.isCurrent])).toEqual([[2, true], [1, false]])
  })

  it('过时 expectedVersion 和同时保存不会覆盖新版本', async () => {
    await saveTemporaryPayrollLedger(input())
    const results = await Promise.allSettled([
      saveTemporaryPayrollLedger(input([row({ name: '虚构乙' })], 1)),
      saveTemporaryPayrollLedger(input([row({ name: '虚构丙' })], 1))
    ])
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    await expect(saveTemporaryPayrollLedger(input([row()], 1))).rejects.toThrow(/版本|刷新/)
    expect(state.db!.prepare('SELECT COUNT(*) AS n FROM temporary_payroll_periods').get()).toMatchObject({ n: 2 })
  })

  it('停用后仍可读历史但禁止保存，已归档版本也不能写', async () => {
    await saveTemporaryPayrollLedger(input())
    state.enabled = false
    expect((await getTemporaryPayrollLedger({ period: '2026-09' })).readOnlyReason).toContain('停用')
    await expect(saveTemporaryPayrollLedger(input([row()], 1))).rejects.toThrow(/启用|停用/)
    state.enabled = true
    state.db!.exec("UPDATE temporary_payroll_periods SET status='archived'")
    await expect(saveTemporaryPayrollLedger(input([row()], 1))).rejects.toThrow('归档')
  })

  it('空白金额和显式0均保存为0，参保及基数仍保留三态', async () => {
    const saved = await saveTemporaryPayrollLedger(input([row({
      employerInsurance: { ...row().employerInsurance, 'medical-large': 0, maternity: null },
      coverage: { medical: null, maternity: false }, bases: { medical: 0, maternity: null }
    })]))
    expect(saved.rows[0]).toMatchObject({
      employerInsurance: { 'medical-large': 0, maternity: 0 }, coverage: { medical: null, maternity: false },
      bases: { medical: 0, maternity: null },
      amountSources: { 'employerInsurance.medical-large': 'manual', 'employerInsurance.maternity': 'manual' }
    })
    expect(saved.totals.complete.employerTotal).toBe(true)
    expect(saved.totals.netPay).toBe(900)
  })

  it('旧记录无金额来源时保留非零数值，旧 0 不冒充已经核定', async () => {
    await saveTemporaryPayrollLedger(input())
    state.db!.exec("UPDATE temporary_payroll_records SET amount_sources_json='{}',medical_large_employer=0,medical_basic_employer=35")
    const result = await getTemporaryPayrollLedger({ period: '2026-09' })
    expect(result.rows[0]).toMatchObject({ employerInsurance: { 'medical-large': null, 'medical-basic': 35 }, amountSources: { 'employerInsurance.medical-large': 'legacy' } })
    expect(result.totals.complete.employerTotal).toBe(false)
  })

  it.each([
    ['temporary_payroll_records', 'amount_sources_json', '{bad'],
    ['temporary_payroll_records', 'amount_sources_json', '[]'],
    ['temporary_payroll_periods', 'funding_json', '{bad'],
    ['temporary_payroll_periods', 'funding_json', 'null']
  ])('损坏的 %s.%s 必须明确报错，不降级成空来源/空资金', async (table, column, value) => {
    await saveTemporaryPayrollLedger(input())
    state.db!.prepare(`UPDATE ${table} SET ${column}=?`).run(value)
    await expect(getTemporaryPayrollLedger({ period: '2026-09' })).rejects.toThrow(/损坏|无效/)
  })

  it('损坏的核对快照不能被当成有效结果或悄悄变空', async () => {
    await saveTemporaryPayrollLedger(input())
    state.db!.exec("INSERT INTO temporary_payroll_reconciliations (period_id,result_json) SELECT id,'{bad' FROM temporary_payroll_periods")
    await expect(getTemporaryPayrollLedger({ period: '2026-09' })).rejects.toThrow(/损坏|无效/)
  })

  it.each(['2026-00', '2026-13', 'bad-period'])('后台拒绝非法月份 %s', async (period) => {
    await expect(saveTemporaryPayrollLedger({ ...input(), period })).rejects.toThrow(/月份|期间/)
  })

  it('后台拒绝非有限/负金额、重复证件和当期在职身份重叠', async () => {
    await expect(saveTemporaryPayrollLedger(input([row({ earnings: { basicSalary: Number.NaN } })]))).rejects.toThrow(/金额|数字/)
    await expect(saveTemporaryPayrollLedger(input([row({ earnings: { basicSalary: -1 } })]))).rejects.toThrow(/金额|负/)
    await expect(saveTemporaryPayrollLedger(input([row(), row({ rowIndex: 2 })]))).rejects.toThrow('重复')
    state.activeIds.add('TEMP-001')
    await expect(saveTemporaryPayrollLedger(input())).rejects.toThrow('重叠')
    expect(state.db!.prepare('SELECT COUNT(*) AS n FROM temporary_payroll_periods').get()).toMatchObject({ n: 0 })
  })

  it('R-SCHOOLHIRE-20261018: 三张表为空仍能读取和保存校聘，其他SQL错误仍抛出', async () => {
    await saveTemporaryPayrollLedger(input())
    state.activeError = '三张工资表里没有数据，无法判断当前月份。'
    const next = await saveTemporaryPayrollLedger(input([row()], 1))
    expect(next.importVersion).toBe(2)
    expect(next.readOnlyReason).toBe('')
    expect((await getTemporaryPayrollLedger({})).period).toBe('2026-09')
    state.activeError = 'SQL读取失败'
    await expect(saveTemporaryPayrollLedger(input([row()], 2))).rejects.toThrow('SQL读取失败')
    expect((await getTemporaryPayrollLedger({ period: '2026-09', version: 1 })).rows).toHaveLength(1)
    expect(state.db!.prepare('SELECT COUNT(*) AS n FROM temporary_payroll_periods').get()).toMatchObject({ n: 2 })
  })

  it('R-SCHOOLHIRE-20261018: 在职封存不锁校聘上月工资，校聘自身归档仍锁定', async () => {
    await saveTemporaryPayrollLedger(input())
    state.db!.prepare("INSERT INTO history_salary_periods(unit_key,year,month,row_count,salary_categories,sealed) VALUES(?,2026,9,0,'[]',1)")
      .run('TEST-TEMP|虚构临时工资单位')
    const saved = await saveTemporaryPayrollLedger(input([row()], 1))
    expect(saved.importVersion).toBe(2)
    expect(saved.readOnlyReason).toBe('')
    state.db!.exec("UPDATE temporary_payroll_periods SET status='archived' WHERE is_current=1")
    await expect(saveTemporaryPayrollLedger(input([row()], 2))).rejects.toThrow('归档')
  })

  it('事务内重新检查期间版本、单位及开关，失败后旧行和输出一起回滚', async () => {
    await saveTemporaryPayrollLedger(input())
    state.beforeStatement = (sql) => {
      if (sql !== 'BEGIN IMMEDIATE') return
      state.beforeStatement = undefined
      state.enabled = false
    }
    await expect(saveTemporaryPayrollLedger(input([row({ name: '不得写入' })], 1))).rejects.toThrow('停用')
    state.enabled = true
    expect((await getTemporaryPayrollLedger({ period: '2026-09' })).rows[0].name).toBe('虚构甲')
    expect(state.db!.prepare('SELECT COUNT(*) AS n FROM temporary_payroll_periods').get()).toMatchObject({ n: 1 })
  })

  it('R-SCHOOLHIRE-20261018: 在职月份推进后仍保存所选校聘月份', async () => {
    await saveTemporaryPayrollLedger(input())
    state.beforeStatement = (sql) => {
      if (sql !== 'BEGIN IMMEDIATE') return
      state.beforeStatement = undefined
      state.activeMonth = 10
    }
    const saved = await saveTemporaryPayrollLedger(input([row({ name: '虚构次月补录' })], 1))
    expect(saved.period).toBe('2026-09')
    expect(saved.importVersion).toBe(2)
    expect((await getTemporaryPayrollLedger({ period: '2026-09', version: 1 })).rows[0].name).toBe('虚构甲')
  })

  it('新版本插入失败时回滚旧版本 current 和输出状态，不留下半月明细', async () => {
    await saveTemporaryPayrollLedger(input())
    state.db!.exec("INSERT INTO temporary_payroll_outputs (period_id,kind) SELECT id,'excel' FROM temporary_payroll_periods")
    state.beforeStatement = (sql) => {
      if (!sql.startsWith('INSERT INTO temporary_payroll_records')) return
      state.beforeStatement = undefined
      throw new Error('虚构写入失败')
    }
    await expect(saveTemporaryPayrollLedger(input([row({ name: '不得留下' })], 1))).rejects.toThrow('虚构写入失败')
    expect(state.db!.prepare('SELECT import_version,is_current FROM temporary_payroll_periods').all()).toEqual([{ import_version: 1, is_current: 1 }])
    expect(state.db!.prepare('SELECT outdated FROM temporary_payroll_outputs').get()).toMatchObject({ outdated: 0 })
    expect((await getTemporaryPayrollLedger({ period: '2026-09' })).rows[0].name).toBe('虚构甲')
  })

  it('只改备注或姓名保持未改金额原来源，不接受客户端伪造金额来源', async () => {
    workbook()
    await importConfirmed()
    const original = await getTemporaryPayrollLedger({ period: '2026-09' })
    const edited = { ...original.rows[0], name: '虚构姓名更正', remark: '仅改资料', amountSources: { 'earnings.basicSalary': 'manual' } }
    const next = await saveTemporaryPayrollLedger(input([edited], 1))
    expect(next.rows[0].amountSources['earnings.basicSalary']).toBe('imported')
    expect(next.rows[0].amountSources['personalInsurance.medical-basic']).toBe('imported')
  })
})

describe('临时工资导入：人工修改保护与预览绑定', () => {
  it('R-GZ-20261018-DIFF: 明确预览确认，新来源空白按0保存并记录导入来源', async () => {
    workbook()
    const first = await importConfirmed()
    expect(first.importVersion).toBe(1)
    expect(state.workbookReads).toBe(2)
    const ledger = await getTemporaryPayrollLedger({ period: '2026-09' })
    expect(ledger).toMatchObject({ hasManualEdits: false, versionSource: 'import' })
    expect(ledger.rows[0]).toMatchObject({
      employerInsurance: { 'medical-large': 0 }, personalInsurance: { 'medical-basic': 0 },
      amountSources: { 'employerInsurance.medical-large': 'imported', 'personalInsurance.medical-basic': 'imported' }
    })
    expect(ledger.sourceContentHash).toMatch(/^[a-f0-9]{64}$/)
    expect((await importConfirmed()).importVersion).toBe(2)
  })

  it('人工修改后旧调用不能覆盖，精确预览确认后新建版本并保留旧人工版本', async () => {
    const saved = await saveTemporaryPayrollLedger({ ...input(), funding: { ...emptyTemporaryPayrollFunding(), insurance: { fundNature: '测试专项资金', budgetProject: 'TEST-PROJECT', paymentChannel: '测试渠道' } } })
    state.db!.exec("UPDATE temporary_payroll_periods SET salary_payment_status='paid',insurance_payment_status='paid',housing_payment_status='paid'")
    workbook(1400)
    const preview = await previewTemporaryPayrollImport('/virtual/payroll.xlsx', '2026-09')
    expect(preview.hasManualEdits).toBe(true)
    expect(preview.personDifferences).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'changed', idCard: 'TEMP-001', changes: expect.arrayContaining([{ field: 'earnings.basicSalary', before: 1000, after: 1400 }]) })
    ]))
    await expect(commitTemporaryPayrollImport('/virtual/payroll.xlsx', '2026-09')).rejects.toThrow('预览')
    await expect(commitTemporaryPayrollImport('/virtual/payroll.xlsx', '2026-09', { previewId: preview.previewId, expectedVersion: 1, sourceContentHash: preview.sourceContentHash })).rejects.toThrow('人工')
    const result = await commitTemporaryPayrollImport('/virtual/payroll.xlsx', '2026-09', { previewId: preview.previewId, expectedVersion: 1, sourceContentHash: preview.sourceContentHash, confirmReplaceManualEdits: true })
    expect(result.importVersion).toBe(2)
    expect((await getTemporaryPayrollLedger({ period: '2026-09', version: 1 })).rows).toEqual(saved.rows)
    expect(await getTemporaryPayrollLedger({ period: '2026-09' })).toMatchObject({
      hasManualEdits: true, funding: saved.funding, salaryPaymentStatus: 'paid', insurancePaymentStatus: 'paid', housingPaymentStatus: 'paid'
    })
  })

  it('同文件名内容变化或预览后版本变化必须重新预览，不能用旧确认覆盖', async () => {
    workbook()
    const preview = await previewTemporaryPayrollImport('/virtual/payroll.xlsx', '2026-09')
    workbook(1800)
    await expect(commitTemporaryPayrollImport('/virtual/payroll.xlsx', '2026-09', { previewId: preview.previewId, expectedVersion: 0, sourceContentHash: preview.sourceContentHash })).rejects.toThrow(/内容|预览/)
    workbook()
    await importConfirmed()
    await expect(commitTemporaryPayrollImport('/virtual/payroll.xlsx', '2026-09', { previewId: preview.previewId, expectedVersion: 0, sourceContentHash: preview.sourceContentHash })).rejects.toThrow(/版本|刷新/)
    expect(state.db!.prepare('SELECT COUNT(*) AS n FROM temporary_payroll_periods').get()).toMatchObject({ n: 1 })
  })
})

// 升级前的缺失来源样本，不能再通过已改为零语义的新保存入口构造。
function restoreLegacyMissing(fields: string[]): void {
  const records = state.db!.prepare('SELECT id,amount_sources_json FROM temporary_payroll_records WHERE period_id IN (SELECT id FROM temporary_payroll_periods WHERE is_current=1) AND row_index=1').all() as { id: number; amount_sources_json: string }[]
  for (const record of records) {
    const sources = JSON.parse(record.amount_sources_json)
    for (const field of fields) sources[field] = 'missing'
    state.db!.prepare('UPDATE temporary_payroll_records SET amount_sources_json=? WHERE id=?').run(JSON.stringify(sources), record.id)
  }
}

describe('临时工资核对：版本绑定和大额医疗观察值', () => {
  function declaration(): void {
    const book = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(declarationFixture.rows as unknown[][]), '申报')
    state.workbooks.set('/virtual/declaration.xlsx', book)
  }

  it('升级前个税 null 草稿只显示已填小计，补成明确 0 不改变在职税源和保险关卡', async () => {
    declaration()
    await saveTemporaryPayrollLedger(input([row({ otherDeductions: { ...row().otherDeductions, personalTax: null } })]))
    restoreLegacyMissing(['otherDeductions.personalTax'])
    const missing = await runTemporaryPayrollReconcile('2026-09', '/virtual/declaration.xlsx')
    expect(missing.tax.temporaryPersonalTax).toBe(0)
    expect(missing.tax.temporaryPersonalTaxComplete).toBe(false)
    expect(missing.tax.note).toContain('缺少本期已登记个税依据')
    const ledger = await getTemporaryPayrollLedger({ period: '2026-09' })
    expect(ledger.rows[0].otherDeductions.personalTax).toBeNull()
    expect(ledger.lastReconciliation?.report.tax.temporaryPersonalTaxComplete).toBe(false)

    const explicitZero = { ...ledger.rows[0], otherDeductions: { ...ledger.rows[0].otherDeductions, personalTax: 0 } }
    await saveTemporaryPayrollLedger(input([explicitZero], 1))
    const complete = await runTemporaryPayrollReconcile('2026-09', '/virtual/declaration.xlsx')
    // 修正口径：工资填0不能替代缺失的申报依据，仍须明确显示待核实。
    expect(complete.tax.temporaryPersonalTaxComplete).toBe(false)
    expect(complete.tax.temporaryPersonalTax).toBe(0)
    expect(complete.tax.activePersonalTax).toBe(missing.tax.activePersonalTax)
    expect(complete.tax.note).toContain('缺少本期已登记个税依据')
    expect(complete.insurance).toEqual(missing.insurance)
    expect(complete.blockers).toEqual(missing.blockers)
    expect(complete.passed).toBe(missing.passed)
  })

  it('台账明确填写的大额医疗 0 不会被核对推算替换', async () => {
    declaration()
    await saveTemporaryPayrollLedger(input([row({
      personalInsurance: { ...row().personalInsurance, 'medical-large': 0 },
      employerInsurance: { ...row().employerInsurance, 'medical-large': 0 }, coverage: { medical: true }
    })]))
    const report = await runTemporaryPayrollReconcile('2026-09', '/virtual/declaration.xlsx')
    expect(report).toMatchObject({ importVersion: 1, largeMedical: { source: 'reported' }, ledgerAmounts: { largeMedicalPersonal: 0, largeMedicalEmployer: 0, largeMedicalPersonalComplete: true, largeMedicalEmployerComplete: true } })
    expect(report.insurance.items.find((item) => item.item === 'medical-large')?.personal?.temporary).toBe(0)
  })

  it('缺失的大额医疗推算只用于核对，旧版核对快照不能跟随新版生效', async () => {
    declaration()
    await saveTemporaryPayrollLedger(input([row({
      personalInsurance: { ...row().personalInsurance, 'medical-large': null },
      employerInsurance: { ...row().employerInsurance, 'medical-large': null }, coverage: { medical: true }
    })]))
    restoreLegacyMissing(['personalInsurance.medical-large', 'employerInsurance.medical-large'])
    const saved = await getTemporaryPayrollLedger({ period: '2026-09' })
    const report = await runTemporaryPayrollReconcile('2026-09', '/virtual/declaration.xlsx')
    expect(report).toMatchObject({ importVersion: 1, largeMedical: { source: 'derived', derivedAmount: 5 } })
    const current = await getTemporaryPayrollLedger({ period: '2026-09' })
    expect(current.rows).toEqual(saved.rows)
    expect(current.lastReconciliation?.importVersion).toBe(1)
    expect(current.lastReconciliation?.note).toContain('未写入')
    const next = await saveTemporaryPayrollLedger(input(current.rows, 1))
    expect(next.lastReconciliation).toBeNull()
    expect((await getTemporaryPayrollLedger({ period: '2026-09', version: 1 })).lastReconciliation?.importVersion).toBe(1)
  })

  it('仅缺一侧时不覆盖另一侧显式金额，部分人员缺额时不能按整月人数覆盖', async () => {
    declaration()
    const first = await saveTemporaryPayrollLedger(input([row({
      personalInsurance: { ...row().personalInsurance, 'medical-large': null },
      employerInsurance: { ...row().employerInsurance, 'medical-large': 0 }, coverage: { medical: true }
    })]))
    restoreLegacyMissing(['personalInsurance.medical-large'])
    const oneSide = await runTemporaryPayrollReconcile('2026-09', '/virtual/declaration.xlsx')
    const large = oneSide.insurance.items.find((item) => item.item === 'medical-large')
    expect(large?.personal?.temporary).toBe(5)
    expect(large?.employer?.temporary).toBe(0)
    await saveTemporaryPayrollLedger(input([
      first.rows[0], row({ rowIndex: 2, idCard: 'TEMP-002', personalInsurance: { ...row().personalInsurance, 'medical-large': 5 }, coverage: { medical: true } })
    ], 1))
    restoreLegacyMissing(['personalInsurance.medical-large'])
    const partial = await runTemporaryPayrollReconcile('2026-09', '/virtual/declaration.xlsx')
    expect(partial.insurance.items.find((item) => item.item === 'medical-large')?.personal?.temporary).toBe(5)
    expect(partial.blockers.join()).toContain('仅部分人员有来源')
  })

  it('核对保存时发现版本已变化，不能给新的当前版本写 passed/reconciling', async () => {
    declaration()
    await saveTemporaryPayrollLedger(input())
    state.beforeStatement = (sql) => {
      if (sql !== 'BEGIN IMMEDIATE') return
      state.beforeStatement = undefined
      state.db!.exec('UPDATE temporary_payroll_periods SET import_version=2')
    }
    await expect(runTemporaryPayrollReconcile('2026-09', '/virtual/declaration.xlsx')).rejects.toThrow(/版本|重新核对/)
    expect(state.db!.prepare('SELECT status FROM temporary_payroll_periods').get()).toMatchObject({ status: 'draft' })
    expect(state.db!.prepare('SELECT COUNT(*) AS n FROM temporary_payroll_reconciliations').get()).toMatchObject({ n: 0 })
  })
})

// R-GZ-20261018-DIFF: 新净额列使用普通同步字段规则，旧行NULL不改变计算。
it('净额及公积金口径持久化，旧版保持，普通同步列不会丢失',async()=>{
 const saved=await saveTemporaryPayrollLedger(input([row({preTaxNetPay:900,netHousingIncluded:true})]))
 expect(saved.rows[0].preTaxNetPay).toBe(900)
 expect(saved.rows[0].netHousingIncluded).toBe(true)
 const {isSynchronizedBusinessColumn}=await import('../../src/shared/sync/columnPolicy')
 const columns=state.db!.prepare('PRAGMA table_info(temporary_payroll_records)').all()
 for(const name of ['pre_tax_net_pay','net_housing_included']){
  const col=columns.find(c=>c.name===name)!
  expect(isSynchronizedBusinessColumn(col as never,{tableName:'temporary_payroll_records',hasFilePathColumns:false})).toBe(true)
 }
})

// R-SCHOOLHIRE-ACTIONS-20261019
it('跨月批量清空生成空版本并保留旧版本；版本冲突整批回滚', async () => {
  await saveTemporaryPayrollLedger(input())
  await saveTemporaryPayrollLedger({ ...input(), period: '2026-10' })
  await expect(deleteTemporaryPayrollRecords({ months: [
    { period: '2026-09', expectedVersion: 1, rowIndexes: [1] },
    { period: '2026-10', expectedVersion: 0, rowIndexes: [1] }
  ] })).rejects.toThrow('版本')
  expect((await getTemporaryPayrollLedger({ period: '2026-09' })).importVersion).toBe(1)
  await deleteTemporaryPayrollRecords({ months: ['2026-09', '2026-10'].map(period => ({ period, expectedVersion: 1, rowIndexes: [1] })) })
  for (const period of ['2026-09', '2026-10']) {
    expect((await getTemporaryPayrollLedger({ period })).rows).toHaveLength(0)
    expect((await getTemporaryPayrollLedger({ period, version: 1 })).rows).toHaveLength(1)
  }
})
it('跨月移除遇归档月份整体拒绝，未归档月份也不改变', async () => {
  await saveTemporaryPayrollLedger(input())
  await saveTemporaryPayrollLedger({ ...input(), period: '2026-10' })
  state.db!.exec("UPDATE temporary_payroll_periods SET status='archived' WHERE month=10")
  await expect(deleteTemporaryPayrollRecords({ months: ['2026-09', '2026-10'].map(period => ({ period, expectedVersion: 1, rowIndexes: [1] })) })).rejects.toThrow('归档')
  expect((await getTemporaryPayrollLedger({ period: '2026-09' })).importVersion).toBe(1)
})

it('R-SCHOOLHIRE-GROSS-20261019: 更新表格的脱敏样本经真实预览和提交导入19人，个人保险留存且不二次扣款', async () => {
  const book = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(updatedSchoolHire), '临时人员工资')
  state.workbooks.set('/virtual/payroll.xlsx', book)
  const preview = await previewTemporaryPayrollImport('/virtual/payroll.xlsx', '2026-09')
  expect(preview.blockers).toEqual([])
  await importConfirmed()
  const saved = await getTemporaryPayrollLedger({ period: '2026-09' })
  expect(saved.rows).toHaveLength(19)
  expect(saved.totals.netPay).toBe(94938.9)
  expect(saved.totals.personalInsuranceTotal).toBe(5496.78)
  expect(saved.totals.personalTax).toBe(61.1)
  expect(saved.totals.employerTotal).toBe(9838.38)
  const rendered = buildTemporaryPayrollReport(captureTemporaryPayrollReportSnapshot(saved, '2026-10-19T00:00:00Z'), { includeEmployer: false, historical: false, document: 'salary-package' })
  const salary = rendered.sheets[0]
  expect(salary.rows.at(-1)![salary.rows[1].indexOf('应发工资')]).toBe(100496.78)
  expect(salary.rows.at(-1)![salary.rows[1].indexOf('个人代扣')]).toBe(5557.88)
})
