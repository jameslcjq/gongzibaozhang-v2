import { describe, expect, it } from 'vitest'
import type { TemporaryPayrollImportPreview } from '../../src/shared/temporaryPayroll'
import {
  buildTemporaryPayrollImportConfirmation,
  createTemporaryPayrollDraft,
  filterTemporaryPayrollRows,
  newTemporaryPayrollRow,
  setTemporaryPayrollAmount,
  summarizeTemporaryPayrollLedger,
  temporaryAmountColumns,
  temporaryCoverageColumns,
  temporaryEmployerColumns,
  temporaryPayrollDraftSignature,
  temporaryPayrollMoney,
  temporaryPayrollPersonChanges,
  temporaryPayrollRowSourceLabel,
  temporaryPayrollTotalText,
  temporaryPayrollValueText
} from '../../src/renderer/src/temporary-payroll/temporaryPayrollPresentation'
import { temporaryLedger, temporaryLedgerRow } from '../fixtures/temporaryPayrollLedger'

describe('临时工资独立月度表展示与维护', () => {
  it('未知金额和明确零分开显示，未知合计只标为已填小计', () => {
    expect(temporaryPayrollMoney(null)).toBe('未填')
    expect(temporaryPayrollMoney(undefined)).toBe('未填')
    expect(temporaryPayrollMoney(0)).toBe('0.00')
    expect(temporaryPayrollTotalText(1000, false)).toBe('1,000.00（已填小计）')
    expect(temporaryPayrollTotalText(1000, true)).toBe('1,000.00')
    expect(temporaryPayrollValueText(false)).toBe('未参保')
    expect(temporaryPayrollValueText(null)).toBe('未填')
  })

  it('新人员没有自动承接上月名单或假定金额和参保状态', () => {
    const row = newTemporaryPayrollRow([temporaryLedgerRow({ rowIndex: 9 })])
    expect(row.rowIndex).toBe(10)
    expect(row.name).toBe('')
    for (const column of temporaryAmountColumns) expect(row[column.group]).toHaveProperty(column.key, null)
    for (const column of temporaryCoverageColumns) {
      expect(row.coverage[column.key]).toBeNull()
      expect(row.bases[column.key]).toBeNull()
    }
    const totals = summarizeTemporaryPayrollLedger([row])
    expect(totals.complete.netPay).toBe(false)
    expect(totals.complete.employerTotal).toBe(false)
  })

  it('单位承担七项保留且不减个人实发', () => {
    const totals = summarizeTemporaryPayrollLedger([temporaryLedgerRow()])
    expect(temporaryEmployerColumns.map((column) => column.key)).toEqual([
      'pension-enterprise', 'medical-basic', 'medical-large', 'unemployment', 'injury', 'maternity', 'housing'
    ])
    expect(totals).toMatchObject({ grossPay: 1000, deductionTotal: 100, netPay: 900, employerTotal: 200 })
  })

  it('读取副本保留全部档案、基数与参保未知状态，修改草稿不改已保存对象', () => {
    const saved = temporaryLedger()
    saved.funding.salary.fundNature = '虚构资金来源'
    const draft = createTemporaryPayrollDraft(saved)
    expect(draft.rows[0]).toMatchObject({
      jobTitle: '服务岗位', businessType: '临时工资', bankName: '虚构测试银行',
      bankAccount: '0000123456', taxIncomeCategory: '工资薪金',
      coverage: { unemployment: null, injury: false }, bases: { unemployment: null, injury: 0 }
    })
    draft.rows[0].coverage.unemployment = false
    draft.rows[0].earnings.basicSalary = 2000
    draft.funding.salary.fundNature = '另一虚构来源'
    expect(saved.rows[0].coverage.unemployment).toBeNull()
    expect(saved.rows[0].earnings.basicSalary).toBe(1000)
    expect(saved.funding.salary.fundNature).toBe('虚构资金来源')
  })

  it('完整资料及账号可搜索，筛选合计与全月合计独立', () => {
    const rows = [
      temporaryLedgerRow(),
      temporaryLedgerRow({ rowIndex: 2, name: '虚构人员乙', idCard: 'TEST-IDENTITY-002', department: '虚构部门乙', bankAccount: '00998877' })
    ]
    expect(filterTemporaryPayrollRows(rows, '部门甲 0000').map((row) => row.name)).toEqual(['虚构人员甲'])
    expect(filterTemporaryPayrollRows(rows, 'test-identity-002').map((row) => row.name)).toEqual(['虚构人员乙'])
    expect(filterTemporaryPayrollRows(rows, '不存在')).toEqual([])
    expect(summarizeTemporaryPayrollLedger(rows).netPay).toBe(1800)
    expect(summarizeTemporaryPayrollLedger(filterTemporaryPayrollRows(rows, '部门甲')).netPay).toBe(900)
  })

  it('保存预览记录逐人删除、新增及每字段变化，未知改零不被漏掉', () => {
    const before = [temporaryLedgerRow(), temporaryLedgerRow({ rowIndex: 2, name: '虚构人员乙' })]
    const after = [
      temporaryLedgerRow({ coverage: { ...before[0].coverage, unemployment: false }, bases: { ...before[0].bases, unemployment: 0 } }),
      temporaryLedgerRow({ rowIndex: 3, name: '虚构人员丙' })
    ]
    const changes = temporaryPayrollPersonChanges(before, after)
    expect(changes.map((entry) => [entry.kind, entry.name])).toEqual([
      ['removed', '虚构人员乙'], ['changed', '虚构人员甲'], ['added', '虚构人员丙']
    ])
    expect(changes[1].changes).toEqual([
      { field: 'coverage.unemployment', before: null, after: false },
      { field: 'bases.unemployment', before: null, after: 0 }
    ])
  })

  it('金额清空可恢复未知，草稿变化包含资金归属和备注', () => {
    const original = temporaryLedger()
    const draft = createTemporaryPayrollDraft(original)
    const signature = temporaryPayrollDraftSignature(draft)
    setTemporaryPayrollAmount(draft.rows[0], temporaryEmployerColumns[0], undefined)
    expect(draft.rows[0].employerInsurance['pension-enterprise']).toBeNull()
    expect(temporaryPayrollDraftSignature(draft)).not.toBe(signature)
    const unchanged = createTemporaryPayrollDraft(original)
    unchanged.funding.insurance.paymentChannel = '线下转账（虚构）'
    expect(temporaryPayrollDraftSignature(unchanged)).not.toBe(signature)
    const changedRemark = createTemporaryPayrollDraft(original)
    changedRemark.remark = '待核实'
    expect(temporaryPayrollDraftSignature(changedRemark)).not.toBe(signature)
  })

  it('未知缺键与null为同一业务状态，但0不是未知', () => {
    const first = temporaryLedgerRow({ employerInsurance: {} })
    const second = temporaryLedgerRow({ employerInsurance: { 'medical-large': null } })
    expect(temporaryPayrollPersonChanges([first], [second])).toEqual([])
    second.employerInsurance['medical-large'] = 0
    expect(temporaryPayrollPersonChanges([first], [second])[0].changes).toContainEqual({
      field: 'employerInsurance.medical-large', before: null, after: 0
    })
  })

  it('旧表留存值和本次人工填写分别说明来源', () => {
    const original = temporaryLedgerRow()
    original.amountSources['employerInsurance.medical-large'] = 'legacy'
    original.employerInsurance['medical-large'] = null
    const column = temporaryEmployerColumns[2]
    expect(temporaryPayrollRowSourceLabel(original, column, original)).toBe('旧表留存，来源待确认')
    const changed = { ...original, employerInsurance: { ...original.employerInsurance, 'medical-large': 0 } }
    expect(temporaryPayrollRowSourceLabel(changed, column, original)).toBe('本次填写')
  })
})

describe('两处临时工资导入入口共用的确认说明', () => {
  function preview(): TemporaryPayrollImportPreview {
    return {
      period: '2026-10', unitName: '虚构测试单位', preparedBy: '', existingVersion: 2, hasManualEdits: true,
      sourceContentHash: 'DO-NOT-DISPLAY-INTERNAL-HASH', existingPeopleCount: 2, rowCount: 1, peopleCount: 1,
      skippedBlankRows: 0, grossPay: 1000, deductionTotal: 100, netPay: 900, employerTotal: 200, personalTax: 10,
      addedPeople: ['虚构新增人员'], removedPeople: ['虚构被移除人员'], rowsWithoutIdCard: 0,
      warnings: ['示例核对提示'], blockers: [], issues: [],
      personDifferences: [{
        name: '虚构人员甲', idCard: 'TEST-IDENTITY-001', kind: 'changed',
        changes: [
          { field: 'earnings.basicSalary', before: 900, after: 1000 },
          { field: 'employerInsurance.medical-large', before: null, after: 0 },
          { field: 'coverage.unemployment', before: null, after: false }
        ]
      }]
    }
  }

  it('明确增量更新人工修改、保留旧版，并列全量人员增减与逐字段变化', () => {
    const text = buildTemporaryPayrollImportConfirmation(preview())
    for (const phrase of [
      '2026-10', '应发 1,000.00', '个人代扣 100.00', '实发 900.00', '单位承担 200.00',
      '已有人工修改', '增量更新', '旧版本保留', '被移除人员：虚构被移除人员',
      '新增人员：虚构新增人员', '基本工资：900.00 → 1,000.00',
      '大额医疗单位：未填 → 0.00', '失业参保状态：未填 → 未参保', '示例核对提示'
    ]) expect(text).toContain(phrase)
    expect(text).not.toContain('DO-NOT-DISPLAY-INTERNAL-HASH')
  })

  it('首次导入和普通重复导入不用人工编辑警告，阻断原因完整显示', () => {
    const first = preview()
    first.hasManualEdits = false
    first.existingVersion = 0
    expect(buildTemporaryPayrollImportConfirmation(first)).toContain('本月第一版')
    first.existingVersion = 1
    first.blockers = ['虚构重复身份', '虚构期间不符']
    const text = buildTemporaryPayrollImportConfirmation(first)
    expect(text).toContain('当前第 1 版')
    expect(text).toContain('不会累加工资')
    expect(text).not.toContain('本月已有人工修改')
    expect(text).toContain('虚构重复身份\n虚构期间不符')
  })
})
