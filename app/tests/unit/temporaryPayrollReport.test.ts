import { buildSchoolHireAccountingVoucher } from '../../src/main/services/temporary-payroll/temporaryPayrollAccounting'
import updatedSchoolHire from '../fixtures/schoolhire-payroll-v3-updated.json'
import { parseTemporaryPayrollSheet } from '../../src/main/services/temporary-payroll/temporaryPayrollWorkbook'
import { describe, expect, it } from 'vitest'
import { computeTemporaryPayrollLedgerRowTotals, summarizeTemporaryPayrollLedger } from '../../src/shared/temporaryPayrollLedger'
import { temporaryPayrollOutputFixture } from '../fixtures/temporaryPayrollLedgerOutput'
import {
  buildTemporaryPayrollReport,
  captureTemporaryPayrollReportSnapshot,
  parseTemporaryPayrollReportSnapshot
} from '../../src/main/services/temporary-payroll/temporaryPayrollReport'

const capturedAt = '2026-10-17T12:34:56.000Z'
const snapshot = () => captureTemporaryPayrollReportSnapshot(temporaryPayrollOutputFixture(), capturedAt)

describe('临时工资台账：指定版本的全月输出', () => {
  it('默认 HTML 隐藏整个单位金额组，完整输出保留分项，个人应发代扣实发不变', () => {
    const source = snapshot()
    const normal = buildTemporaryPayrollReport(source, { includeEmployer: false, historical: false })
    const full = buildTemporaryPayrollReport(source, { includeEmployer: true, historical: false })
    expect(normal.html).not.toContain('data-group="employer"')
    expect(normal.html).not.toContain('养老单位')
    expect(normal.html).not.toContain('单位承担合计')
    expect(full.html).toContain('data-group="employer"')
    for (const label of ['养老单位', '基本医疗单位', '大额医疗单位', '失业单位', '工伤单位', '生育单位', '公积金单位', '单位承担合计']) {
      expect(full.html).toContain(label)
    }
    for (const report of [normal, full]) {
      expect(report.html).toContain('1410.00')
      expect(report.html).toContain('180.00')
      expect(report.html).toContain('1230.00')
      expect(report.html).toContain('虚构甲')
      expect(report.html).toContain('虚构乙')
      expect(report.html).toContain('全月 2 行')
    }
    expect(source.totals.netPay).toBe(1230)
    expect(full.html).toContain('319.00')
    expect(full.html).toContain('75.00') // 单位公积金不按个人 50 元乘二或同额补齐。
  })

  it('捕获后人员、配置和合计不随原台账对象变化，序列化后能独立重出', () => {
    const ledger = temporaryPayrollOutputFixture()
    const captured = captureTemporaryPayrollReportSnapshot(ledger, capturedAt)
    ledger.rows[0].earnings.basicSalary = 99999
    ledger.rows[0].name = '后来修改的名字'
    ledger.funding.salary.fundNature = '后来修改的资金'
    ledger.totals.netPay = 99999
    const loaded = parseTemporaryPayrollReportSnapshot(JSON.stringify(captured), '2026-10', 3)
    const report = buildTemporaryPayrollReport(loaded, { includeEmployer: true, historical: true })
    expect(report.html).toContain('虚构甲')
    expect(report.html).toContain('虚构工资资金')
    expect(report.html).toContain('1230.00')
    expect(report.html).not.toContain('后来修改')
    expect(report.html).toContain('历史版本')
    expect(loaded.capturedAt).toBe(capturedAt)
    expect(() => parseTemporaryPayrollReportSnapshot(JSON.stringify(captured), '2026-11', 3)).toThrow('快照')
    expect(() => parseTemporaryPayrollReportSnapshot(JSON.stringify(captured), '2026-10', 4)).toThrow('快照')
  })

  it('未知额、旧来源和已填小计保留语义，明确零额仍为数值零', () => {
    const source = snapshot()
    source.rows[0].employerInsurance.housing = null
    source.rows[0].amountSources['employerInsurance.housing'] = 'legacy'
    source.rows[0].earnings.overtime = null
    source.rows[0].amountSources['earnings.overtime'] = 'missing'
    source.rows[0].totals.complete.grossPay = false
    source.totals.complete.grossPay = false
    source.totals.missingAmountCount = 1
    source.totals.legacyAmountCount = 1
    const report = buildTemporaryPayrollReport(source, { includeEmployer: true, historical: false })
    expect(report.html).toContain('待补')
    expect(report.html).toContain('旧数据未确认')
    expect(report.html).toContain('已填小计')
    expect(report.html).toContain('0.00')
    expect(report.warnings.join('；')).toContain('旧数据')
    expect(report.sheets.find((sheet) => sheet.name === '来源说明')?.rows.flat()).toContain('旧数据未确认')
  })

  it('资金配置原文留存，缺配置标明待配置，不推定经济科目或支付格式', () => {
    const source = snapshot()
    source.funding.insurance.fundNature = ''
    source.funding.housing.paymentChannel = ''
    const report = buildTemporaryPayrollReport(source, { includeEmployer: true, historical: false })
    expect(report.html).toContain('虚构工资项目')
    expect(report.html).toContain('待配置')
    expect(report.html).toContain('不能作为财政支付导入文件')
    expect(report.html).not.toContain('30108')
    expect(report.html).not.toContain('30112')
    expect(report.sheets.map((sheet) => sheet.name)).toContain('资金归属')
  })

  it('HTML 转义所有人员和配置内容，静态 CSP 禁止脚本、联网及表单', () => {
    const source = snapshot()
    source.rows[0].name = '<img src=x onerror=alert(1)>'
    source.rows[0].remark = '</td><script>alert(1)</script>'
    source.funding.salary.budgetProject = '<iframe src="https://example.test">'
    const report = buildTemporaryPayrollReport(source, { includeEmployer: true, historical: false })
    expect(report.html).not.toContain('<script')
    expect(report.html).not.toContain('<img')
    expect(report.html).not.toContain('<iframe')
    expect(report.html).toContain('&lt;img')
    expect(report.html).toContain('Content-Security-Policy')
    expect(report.html).toContain("default-src 'none'")
    expect(report.html).toContain("form-action 'none'")
  })

  it('输出所有人员行，并把银行账号和公式样式文字保留为文本', () => {
    const source = snapshot()
    source.rows[0].bankAccount = '0012345678901234'
    source.rows[0].remark = '=HYPERLINK("https://example.test","虚构")'
    for (let index = 0; index < 77; index += 1) {
      const row = structuredClone(source.rows[1])
      row.rowIndex = 100 + index
      row.name = `全月尾部-${index + 1}`
      source.rows.push(row)
    }
    const report = buildTemporaryPayrollReport(source, { includeEmployer: false, historical: false })
    expect(report.html).toContain('全月尾部-77')
    expect(report.html).toContain('全月 79 行')
    const profile = report.sheets.find((sheet) => sheet.name === '人员及参保资料')!
    expect(profile.rows.flat()).toContain('0012345678901234')
    expect(report.sheets[0].rows.flat()).toContain('=HYPERLINK("https://example.test","虚构")')
    expect(report.html).toContain('table-header-group')
    expect(report.html).toContain('A4 landscape')
  })

  it('无效或损坏的同步输出快照不会被当成当前有效数据重出', () => {
    expect(() => parseTemporaryPayrollReportSnapshot('{}', '2026-10', 3)).toThrow('快照')
    expect(() => parseTemporaryPayrollReportSnapshot('not json', '2026-10', 3)).toThrow('快照')
    const source = snapshot()
    source.rows[0].earnings.basicSalary = Number.NaN
    expect(() => parseTemporaryPayrollReportSnapshot(JSON.stringify(source), '2026-10', 3)).toThrow('快照')
  })
})

it('R-GZ-20261018-DIFF 未知公积金扣除口径阻止所有输出，不相信保存的完整标记', () => {
  const source = snapshot()
  source.rows[0].preTaxNetPay = 900
  source.rows[0].netHousingIncluded = null
  source.rows[0].totals.complete.netPay = true
  expect(() => buildTemporaryPayrollReport(source,{includeEmployer:true,historical:false})).toThrow('到账金额待核查')
})
it.each([{ preTaxNetPay: -1 }, { preTaxNetPay: Number.MAX_VALUE }, { netHousingIncluded: 2 }])('R-GZ-20261018-DIFF 损坏新增快照字段拒绝重出 %j', fields => {
  const source = snapshot()
  Object.assign(source.rows[0],fields)
  expect(() => parseTemporaryPayrollReportSnapshot(JSON.stringify(source),source.period,source.version)).toThrow('快照无效')
})

describe('R-GZ-20261018-DIFF 新口径输出不信任失配快照合计', () => {
  function valid() {
    const source=snapshot()
    source.rows[0].preTaxNetPay=900.13
    source.rows[0].netHousingIncluded=false
    source.rows[0].totals=computeTemporaryPayrollLedgerRowTotals(source.rows[0])
    source.totals=summarizeTemporaryPayrollLedger(source.rows)
    return source
  }
  it.each([false,true])('一致快照按当前或历史模式原样输出：%s', historical => {
    const source=valid()
    const loaded=parseTemporaryPayrollReportSnapshot(JSON.stringify(source),source.period,source.version)
    const before=JSON.stringify(loaded)
    expect(buildTemporaryPayrollReport(loaded,{includeEmployer:true,historical}).html).toContain('828.13')
    expect(JSON.stringify(loaded)).toBe(before)
  })
  it.each(['net','deduction','complete','aggregate'])('不一致%s拒绝而不重写历史', kind => {
    const source=valid()
    if(kind==='net')source.rows[0].totals.netPay+=1
    if(kind==='deduction')source.rows[0].totals.deductionTotal+=1
    if(kind==='complete')source.rows[0].totals.complete.netPay=false
    if(kind==='aggregate')source.totals.netPay+=1
    const before=JSON.stringify(source)
    expect(()=>buildTemporaryPayrollReport(source,{includeEmployer:true,historical:true})).toThrow('不一致')
    expect(JSON.stringify(source)).toBe(before)
  })
})

// R-SCHOOLHIRE-RECORDS-20261019: standalone salary reporting must not pay insurance again.
it('校聘工资独立输出工资表及报销凭证，分别选择打印且合计一致', () => {
  const source = snapshot()
  for (const row of source.rows) {
    for (const group of ['earnings', 'personalInsurance', 'employerInsurance', 'otherDeductions'] as const) {
      for (const key of Object.keys(row[group])) {
        const amounts = row[group] as Record<string, number | null>
        amounts[key] ??= 0
        row.amountSources[`${group}.${key}`] = 'imported'
      }
    }
    row.totals = computeTemporaryPayrollLedgerRowTotals(row)
  }
  source.totals = summarizeTemporaryPayrollLedger(source.rows)
  const report = buildTemporaryPayrollReport(source, { includeEmployer: false, historical: false, document: 'salary-package' })
  expect(report.sheets.map(sheet => sheet.name)).toEqual(['校聘工资表', '校聘工资报销凭证'])
  expect(report.sheets[0].groups).toEqual([])
  for (const [key, label] of [['allowance', '津贴补贴'], ['performance', '绩效工资'], ['backPay', '补发工资']] as const) {
    if (source.rows.some(row => (row.earnings[key] ?? 0) !== 0)) expect(report.sheets[0].rows[1]).toContain(label)
  }
  expect(report.sheets[1].rows.flat()).toContain(source.totals.netPay)
  expect(report.sheets.some(sheet => sheet.name.includes('保险'))).toBe(false)
  const salary = buildTemporaryPayrollReport(source, { includeEmployer: false, historical: false, document: 'salary-sheet' })
  const voucher = buildTemporaryPayrollReport(source, { includeEmployer: false, historical: false, document: 'salary-voucher' })
  expect(salary.sheets.map(sheet => sheet.name)).toEqual(['校聘工资表'])
  expect(voucher.sheets.map(sheet => sheet.name)).toEqual(['校聘工资报销凭证'])
  expect(voucher.html).not.toContain('单位承担合计')
})

// R-SCHOOLHIRE-ACTIONS-20261019
it('校聘工资报账工资表不输出单位承担字段或合计', () => {
  const report = buildTemporaryPayrollReport(snapshot(), { includeEmployer: true, historical: false, document: 'salary-sheet' })
  expect(report.sheets[0].rows[1].some(value => String(value).includes('单位'))).toBe(false)
  expect(report.html).not.toContain('单位承担合计')
})

// R-SCHOOLHIRE-GROSS-20261019: restore employee gross without adding tax twice.
describe('校聘工资还原应发与个人代扣', () => {
  function importedSnapshot() {
    const parsed = parseTemporaryPayrollSheet(updatedSchoolHire, updatedSchoolHire, { deferDeclaredTotals: true })
    expect(parsed.period).toBe('2026-09')
    expect(parsed.rows).toHaveLength(19)
    expect(parsed.issues).toEqual([])
    const source = snapshot()
    source.period = parsed.period
    const blank = structuredClone(source.rows[0])
    for (const group of ['earnings', 'personalInsurance', 'employerInsurance', 'otherDeductions'] as const) {
      for (const key of Object.keys(blank[group])) (blank[group] as Record<string, number>)[key] = 0
    }
    source.rows = parsed.rows.map((row, index) => {
      const next = { ...structuredClone(blank), ...row, department: '', bankAccount: '', remark: '',
        ...parsed.netAmountsByRow![index], coverage: {}, bases: {} }
      next.totals = computeTemporaryPayrollLedgerRowTotals(next)
      return next
    })
    source.totals = summarizeTemporaryPayrollLedger(source.rows)
    return source
  }
  it.each([false, true])('更新模板可以解析，当前/历史两份报表都满足应发减个人代扣等于实发：%s', historical => {
    const source = importedSnapshot()
    const before = JSON.stringify(source)
    const report = buildTemporaryPayrollReport(source, { includeEmployer: true, historical, document: 'salary-package' })
    const salary = report.sheets[0]
    const columns = salary.rows[1]
    const amounts = (row: typeof salary.rows[number]) => ['应发工资', '个人代扣', '实发工资'].map(label => row[columns.indexOf(label)])
    expect(amounts(salary.rows[2])).toEqual([6563.63, 1624.73, 4938.9])
    expect(amounts(salary.rows.at(-1)!)).toEqual([100496.78, 5557.88, 94938.9])
    for (const row of salary.rows.slice(2)) {
      const [gross, deduction, net] = amounts(row) as number[]
      expect(Math.round((gross - deduction) * 100)).toBe(Math.round(net * 100))
    }
    const voucher = report.sheets[1]
    expect(voucher.rows.find(row => row[0] === '应发工资合计')?.[2]).toBe(100496.78)
    expect(voucher.rows.find(row => row[0] === '个人代扣合计')?.[2]).toBe(5557.88)
    expect(voucher.rows.find(row => row[0] === '实发工资合计')?.[2]).toBe(94938.9)
    expect(report.html).not.toContain('单位承担')
    expect(JSON.stringify(source)).toBe(before)
  })
  it('原应发模式仍用原应发，不能再次加个人保险', () => {
    const source = snapshot()
    const sheet = buildTemporaryPayrollReport(source, { includeEmployer: false, historical: false, document: 'salary-sheet' }).sheets[0]
    expect(sheet.rows.at(-1)![sheet.rows[1].indexOf('应发工资')]).toBe(1410)
    expect(sheet.rows.at(-1)![sheet.rows[1].indexOf('个人代扣')]).toBe(180)
  })
  it('R-SCHOOLHIRE-ACCOUNTING-20261019: 更新表格生成标准校聘凭证，财务和预算分开平衡且不记单位保险费用', () => {
    const source = importedSnapshot()
    source.unitName = '沭阳塘沟高级中学'
    const before = JSON.stringify(source)
    const sheet = buildSchoolHireAccountingVoucher(source, '2026-10')
    expect(sheet.rows[0]).toHaveLength(51)
    expect(sheet.rows[1][0]).toBe('2026-10-31')
    const byCode = (code: string) => sheet.rows.slice(1).filter(row => row[3] === code)
    expect(byCode('500101')[0][5]).toBe(100496.78)
    expect(byCode('410102')[0][6]).toBe(94938.9)
    expect(byCode('210207')[0][6]).toBe(61.1)
    expect(byCode('2307').find(row => row[11] === '001030')?.[6]).toBe(2301)
    expect(byCode('2307').find(row => row[11] === '001031')?.[6]).toBe(3195.78)
    expect(byCode('7201010103')[0][5]).toBe(94938.9)
    expect(byCode('61010202')[0][6]).toBe(94938.9)
    for (const budget of [false, true]) {
      const rows = sheet.rows.slice(1).filter(row => Boolean(row[13]) === budget)
      expect(rows.reduce((sum, row) => sum + Number(row[5]) - Number(row[6]), 0)).toBeCloseTo(0, 2)
    }
    expect(JSON.stringify(source)).toBe(before)
    expect(() => buildSchoolHireAccountingVoucher({ ...source, unitName: '未确认学校' }, '2026-10')).toThrow('编码')
  })

})

it('R-SCHOOLHIRE-20261023 工资表金额仅扣个税，保险差额不调整实发，报账月份明示', () => {
  const source = snapshot()
  source.period = '2026-09'
  source.rows = [source.rows[0]]
  const row = source.rows[0]
  row.preTaxNetPay = 3000; row.netHousingIncluded = true
  row.otherDeductions = { personalTax: 80, attendanceDeduction: 0, backDeduction: 0, otherDeduction: 0 }
  for (const insurance of [500, 520]) {
    row.personalInsurance.pension = insurance
    row.totals = computeTemporaryPayrollLedgerRowTotals(row)
    source.totals = summarizeTemporaryPayrollLedger(source.rows)
    const report = buildTemporaryPayrollReport(source, { includeEmployer: false, historical: false, document: 'salary-sheet', reportPeriod: '2026-10' })
    expect(row.totals.netPay).toBe(2920)
    expect(report.sheets[0].rows[2].at(-1)).toBe(2920)
    expect(report.html).toContain('报账月份202610')
    expect(report.html).toContain('保险核对月份202610')
  }
})
