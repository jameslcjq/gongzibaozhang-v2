import { describe, expect, it, vi } from 'vitest'
import * as XLSX from 'xlsx'
import fixture from '../fixtures/social-declaration-2026-09.json'
const savedTaxVersions = vi.hoisted(() => vi.fn(() => [] as unknown[]))
vi.mock('../../src/main/services/monthly-payroll/monthlyPayrollSources', () => ({ listMonthlyPayrollSourceVersions: savedTaxVersions }))
const state = vi.hoisted(() => ({ load: vi.fn(async () => ({ headcount: 240, personal: {}, medicalPersonalMerged: 0, idCards: ['REGULAR'] })) }))
vi.mock('../../src/main/services/temporary-payroll/activeSideTotals', () => ({ loadActiveSideTotals: state.load }))
vi.mock('../../src/main/services/temporary-payroll/temporaryPayrollLedgerService', () => ({ readTemporaryPayrollUnitContext: async () => ({ enabled: false, unitKey: 'test' }), readTemporaryPayrollStoredPeriod: vi.fn(), readTemporaryPayrollLedgerRows: vi.fn() }))
vi.mock('../../src/main/services/readExternalWorkbook', () => ({ readExternalWorkbook: async () => {
  const book = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(fixture.rows), '申报')
  return book
} }))
import { assertPayrollOutputPersonnelScope, classifyPayrollTax, PayrollPersonalTaxReviewRequired, payrollTaxWarnings, payrollZeroUnmatchedTaxMessages } from '../../src/main/services/temporary-payroll/temporaryStaffOutputScope'
describe('R-GZ-20261018-TEMP generator scope with real declaration parsing', () => {
  it('stops a mixed social workbook before output', async () => {
    await expect(assertPayrollOutputPersonnelScope('2026-09', '/fictional.xls', undefined)).rejects.toThrow('无法可靠')
  })
  it('stops tax outside formal roster but accepts formal-only tax', async () => {
    const tax = { rows: [{ idCard: 'OTHER', name: '虚构', taxAmount: 5, rowNumber: 1 }], totalTax: 5, missingIdCards: [], periods: [] }
    const unresolved = assertPayrollOutputPersonnelScope('2026-09', undefined, tax)
    await expect(unresolved).rejects.toThrow('无法可靠')
    await expect(unresolved).rejects.toThrow('个税第1行（虚构）税额5.00元，证件号码无法匹配在职或校聘名册，本次工资未代扣。请核对人员归属及缴款状态')
    tax.rows[0].idCard = 'REGULAR'
    await expect(assertPayrollOutputPersonnelScope('2026-09', undefined, tax)).resolves.toBeUndefined()
  })
  it('leaves salary-only processing unchanged', async () => {
    state.load.mockClear()
    await assertPayrollOutputPersonnelScope('2026-09', undefined, undefined)
    expect(state.load).not.toHaveBeenCalled()
  })
})

it('R-GZ-20261018-TEMP: salary workbook mode keeps its own roster without reading integrated salary', async () => {
  state.load.mockClear()
  await expect(assertPayrollOutputPersonnelScope('2026-09', undefined,
    { rows: [{ idCard: 'WORKBOOK', name: '虚构', taxAmount: 5, rowNumber: 1 }], totalTax: 5, missingIdCards: [], periods: [] },
    { active: {}, survivor: {}, survivorPeople: [], activePeople: [{ idCard: 'WORKBOOK', name: '虚构', account: '', rowNumber: 1, values: {} }] }
  )).resolves.toBeUndefined()
  expect(state.load).not.toHaveBeenCalled()
})

describe('R-GZ-20261020 个税同时匹配在职和校聘', () => {
  const person = { idCard: 'SCHOOL', name: '校聘甲', taxAmount: 61.1, rowNumber: 2 }
  const ledger = (tax: number | null) => [{ idCard: person.idCard, name: person.name, otherDeductions: { personalTax: tax } }] as any
  const source = () => ({ rows: [person], totalTax: 61.1, missingIdCards: [], periods: [] })
  it('校聘已经扣过且申报相符，不提醒也不重复写在职', () => {
    const tax = source() as any
    tax.personnelScope = classifyPayrollTax(tax, ['REGULAR'], ledger(61.1), '2026-09')
    expect(tax.personnelScope.regular).toEqual([])
    expect(tax.personnelScope.school).toEqual([person])
    expect(payrollTaxWarnings(tax, 1)).toEqual([])
  })
  it.each([0, 60, null])('校聘扣税%s与非零申报不符时仍拦截', amount => {
    expect(() => classifyPayrollTax(source(), [], ledger(amount), '2026-09')).toThrow('校聘个税差异')
  })
  it('未匹配的零税人员降为普通具名提示，不进 warnings 阻断自动生成', () => {
    const tax = source() as any
    tax.rows.push({idCard:'UNKNOWN',name:'待核对乙',taxAmount:0,rowNumber:3})
    tax.personnelScope=classifyPayrollTax(tax, [], ledger(61.1), '2026-09')
    expect(payrollTaxWarnings(tax,2)).toEqual([])
    expect(payrollZeroUnmatchedTaxMessages(tax)).toEqual(['个税表有 1 人未匹配在职或校聘工资（本期应补税额为 0，不记账）：待核对乙'])
  })
  it('缺证件号不能凭同名自动认定，补齐正确证件号后才匹配', () => {
    const tax={...source(), rows:[{...person,taxAmount:0}]}
    const missing=ledger(0);missing[0].idCard=''
    expect(classifyPayrollTax(tax,[],missing,'2026-09').unmatched).toHaveLength(1)
    expect(classifyPayrollTax(tax,[],ledger(0),'2026-09').unmatched).toEqual([])
  })
  it('校聘已经扣税但申报漏人也要拦截，不能只检查申报中已有的人', () => {
    expect(() => classifyPayrollTax({...source(),rows:[]}, [], ledger(61.1), '2026-09')).toThrow('无有效申报记录')
  })
})

describe('R-GZ-20261118-TAX 工资报账中的本人已缴个税', () => {
  const source = () => ({
    rows: [
      { idCard: 'REGULAR', name: '在职甲', taxAmount: 35, rowNumber: 2 },
      { idCard: 'LEAVER', name: '停薪乙', taxAmount: 120, rowNumber: 3 }
    ],
    totalTax: 155,
    missingIdCards: [],
    periods: []
  })
  const options = { sourceSha256: 'test-source' }
  const apply = (tax: ReturnType<typeof source>, confirmation = options) =>
    assertPayrollOutputPersonnelScope('2026-11', undefined, tax, undefined, undefined, confirmation)

  it('先显示待确认明细；本人已缴确认后汇总仅含学校代扣金额', async () => {
    const tax = source()
    const pending = await apply(tax).catch(error => error)
    expect(pending).toBeInstanceOf(PayrollPersonalTaxReviewRequired)
    expect(pending.review).toMatchObject({
      period: '2026-10',
      rows: [{ name: '停薪乙', rowNumber: 3, amount: 120 }]
    })
    expect(tax).toEqual(source())
    const confirmed = { ...options, token: pending.review.token }
    const recorded = await apply(tax, confirmed)
    expect(recorded).toMatchObject({ total: 120, sourceSha256: options.sourceSha256 })
    expect(tax.rows).toEqual(source().rows.slice(0, 1))
    expect(tax.totalTax).toBe(35)
    expect(payrollTaxWarnings(tax, 0)).toEqual([])

    savedTaxVersions.mockReturnValueOnce([{
      kind: 'tax', status: 'current', sha256: options.sourceSha256,
      summary: { personallyPaidTaxToken: pending.review.token }
    }])
    const repeated = source()
    await expect(apply(repeated)).resolves.toMatchObject({ total: 120 })
    expect(repeated.totalTax).toBe(35)
    await expect(apply(source(), { ...confirmed, sourceSha256: 'another-source' }))
      .rejects.toBeInstanceOf(PayrollPersonalTaxReviewRequired)
  })

  it('重复证件号仍需纠正，不能作为本人已缴确认', async () => {
    const tax = source()
    tax.rows.push({ ...tax.rows[1], rowNumber: 4 })
    await expect(apply(tax)).rejects.toThrow('证件号码重复')
  })
})
