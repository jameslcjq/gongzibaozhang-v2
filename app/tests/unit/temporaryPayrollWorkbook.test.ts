import schoolHireV3 from '../fixtures/schoolhire-payroll-v3.json'
import { computeTemporaryPayrollLedgerRowTotals } from '../../src/shared/temporaryPayrollLedger'
import { describe, expect, it } from 'vitest'
import declarationFixture from '../fixtures/social-declaration-2026-09.json'
import templateFixture from '../fixtures/temporary-payroll-template-v1.json'
import { parseDeclarationSheet, parseRate } from '../../src/main/services/temporary-payroll/declarationWorkbook'
import {
  parsePeriodText,
  parseTemporaryPayrollSheet,
  parseYesNo
} from '../../src/main/services/temporary-payroll/temporaryPayrollWorkbook'
import {
  isReconcilePassed,
  partitionDeclarationRows,
  reconcileInsurance,
  summarizeDeclaration
} from '../../src/shared/insuranceDeclaration'
import { summarizeTemporaryPayroll } from '../../src/shared/temporaryPayroll'
import type { CellValue } from '../../src/main/services/monthly-payroll/monthlyPayrollTypes'

/**
 * 解析回归，样本是本机真实文件：
 *
 *   - `social-declaration-2026-09.json` —— 2026-09 社保费未申报汇总信息，原样 15 行；
 *   - `temporary-payroll-template-v1.json` —— 临时人员月度工资统一模板 v1.0 的前 12 行
 *     （标题、表头信息、填报说明、分组表头、合计行、列名行，以及预留空白行）。
 *
 * 模板是空白的，这恰好是最该测的一条：**预留空行不能变成 100 个空人**。
 */

const declarationRows = declarationFixture.rows as CellValue[][]
const templateRows = templateFixture.rows as CellValue[][]

describe('社保申报文件逐行解析', () => {
  const result = parseDeclarationSheet(declarationRows, declarationFixture.sheetName)

  it('读出 14 行申报明细', () => {
    expect(result.rows).toHaveLength(14)
  })

  it('金额取「应补（退）费额」——实际文件里「实际应缴纳费额」整列为空', () => {
    expect(result.amountColumn).toBe('应补（退）费额(元)')
    expect(result.rows.every((row) => row.actualAmount === 0)).toBe(true)
    expect(result.rows[0]?.amount).toBe(1980.8)
  })

  it('保留了现有解析器丢掉的人数、缴费类型与单位编号', () => {
    expect(result.rows[0]).toMatchObject({
      unitCode: '60259507',
      headcount: 5,
      chargeType: '正常应缴',
      periodStart: '2026-09',
      periodEnd: '2026-09'
    })
    expect(new Set(result.rows.map((row) => row.unitCode)).size).toBe(3)
  })

  it('保留缴费基数与费率，供差异诊断使用', () => {
    // 临时人员养老基数 24,760，与医疗／失业基数 24,289 相差 471。
    expect(result.rows[0]?.contributionBase).toBe(24760)
    expect(result.rows[0]?.rate).toBe(0.08)
    expect(result.rows[10]?.contributionBase).toBe(1464050)
  })

  it('费率是带百分号的显示值，直接当数字读会得到 0', () => {
    expect(parseRate('8.00%')).toBe(0.08)
    expect(parseRate('0.50%')).toBe(0.005)
    expect(parseRate('0.08')).toBe(0.08)
    expect(parseRate('')).toBe(0)
  })

  it('整份文件只覆盖 2026-09 一个期间', () => {
    expect(result.periods).toEqual(['2026-09'])
  })
})

describe('真实申报文件跑通整条核对链', () => {
  const parsed = parseDeclarationSheet(declarationRows, declarationFixture.sheetName)
  const partition = partitionDeclarationRows(parsed.rows, '2026-09')
  const declaration = summarizeDeclaration(partition.current)

  it('14 行全部当期正常应缴，没有认不出来的行', () => {
    expect(partition.current).toHaveLength(14)
    expect(partition.adjustments).toHaveLength(0)
    expect(partition.unclassified).toEqual([])
  })

  it('逐险种汇总与文件一致，人数不跨行相加', () => {
    expect(declaration['pension-enterprise']).toMatchObject({ personal: 1980.8, employer: 3961.6, headcount: 5 })
    expect(declaration['pension-institution']).toMatchObject({ personal: 117124, employer: 234248, headcount: 241 })
    expect(declaration.annuity).toMatchObject({ personal: 58562, employer: 117124, headcount: 241 })
    expect(declaration['medical-basic']).toMatchObject({ personal: 29766.78, employer: 104183.73, headcount: 246 })
    expect(declaration['medical-large']).toMatchObject({ personal: 1230, employer: 1230, headcount: 246 })
    expect(declaration.injury).toMatchObject({ employer: 5952.89, headcount: 246 })
    expect(declaration.maternity).toMatchObject({ employer: 14883.39, headcount: 246 })
  })

  it('9 月真实数据：临时侧一片空白时对不平，关卡必须拦住', () => {
    const result = reconcileInsurance({
      declaration,
      temporaryPersonal: {},
      temporaryEmployer: {},
      temporaryHeadcount: {},
      // 在职工资 2026-09 历史快照实测值。医疗是合并字段，按合并口径给。
      activePersonal: { 'pension-institution': 116554, annuity: 58277, unemployment: 7285.28 },
      activeMedicalPersonalMerged: 30338.5
    })
    expect(isReconcilePassed(result)).toBe(false)
    const 个人差额合计 =
      result.items.reduce((total, entry) => total + (entry.personal?.difference ?? 0), 0) +
      result.groups.reduce((total, group) => total + group.difference, 0)
    // 3,651.15 = 临时 5 人 2,613.03 + 另一名基数 7,125 的人员 1,038.13
    expect(Math.round(个人差额合计 * 100) / 100).toBe(3651.15)
  })
})

describe('临时人员工资表模板解析', () => {
  const result = parseTemporaryPayrollSheet(templateRows)

  it('空白模板读出 0 个人，预留空行全部跳过', () => {
    expect(result.rows).toHaveLength(0)
    expect(result.skippedBlankRows).toBeGreaterThan(0)
    expect(result.issues).toEqual([])
  })

  it('列名行按「姓名 + 证件号码」定位，不写死行号', () => {
    // 模板列名行在第 7 行（标题、表头信息、填报说明、分组表头、合计行之后）。
    expect(() => parseTemporaryPayrollSheet(templateRows.slice(6))).not.toThrow()
  })

  it('少一列工资项不报错——模板精简过，工资列按实际有哪些读', () => {
    // v1.0 有六项工资，精简版只剩「基本工资 + 补发工资」。缺一项不是错。
    const 少一列 = withoutColumns(['基本工资'])
    expect(() => parseTemporaryPayrollSheet(少一列)).not.toThrow()
  })

  it('一列工资都没有才报错：那就不是工资表了', () => {
    const 全缺 = withoutColumns([
      '基本工资', '津贴补贴', '绩效工资', '加班延时补助', '其他工资', '补发工资'
    ])
    expect(() => parseTemporaryPayrollSheet(全缺)).toThrow(/没有任何工资收入列/)
  })

  function withoutColumns(labels: string[]): CellValue[][] {
    const rows = templateRows.map((row) => [...row]) as CellValue[][]
    const headerAt = rows.findIndex((row) => row.some((cell) => String(cell ?? '').trim() === '基本工资'))
    for (const label of labels) {
      const at = rows[headerAt].findIndex((cell) => String(cell ?? '').trim() === label)
      if (at >= 0) rows[headerAt][at] = null
    }
    return rows
  }
})

describe('模板填入数据后的解析', () => {
  /** 在真实模板的列名行下方追加数据行，列位置完全按模板来。 */
  function withRows(...people: Array<Record<string, string | number>>): CellValue[][] {
    const rows = templateRows.map((row) => [...row]) as CellValue[][]
    const headerAt = rows.findIndex((row) =>
      row.some((cell) => String(cell ?? '').trim() === '证件号码')
    )
    const headers = rows[headerAt].map((cell) => String(cell ?? '').trim())
    for (const person of people) {
      const row: CellValue[] = new Array(headers.length).fill(null)
      for (const [label, value] of Object.entries(person)) {
        const at = headers.indexOf(label)
        if (at < 0) throw new Error(`模板里没有这一列：${label}`)
        row[at] = String(value)
      }
      rows.splice(headerAt + 1, 0, row)
    }
    return rows
  }

  it('按模板列名读出金额、参保开关与基数', () => {
    const result = parseTemporaryPayrollSheet(
      withRows({
        姓名: '张三',
        证件号码: '320000199001010011',
        基本工资: 4000,
        津贴补贴: 500,
        应发合计: 4500,
        养老个人: 396.16,
        基本医疗个人: 97.16,
        大额医疗个人: 5,
        失业个人: 24.29,
        个税: 12.22,
        代扣合计: 534.83,
        实发工资: 3965.17,
        养老单位: 792.32,
        工伤单位: 19.43,
        生育单位: 48.58,
        是否参加养老保险: '是',
        是否参加公积金: '否',
        '养老基数（选填）': 4952
      })
    )
    expect(result.rows).toHaveLength(1)
    expect(result.issues).toEqual([])
    const row = result.rows[0]
    expect(row.earnings.basicSalary).toBe(4000)
    expect(row.personalInsurance['pension-enterprise']).toBe(396.16)
    expect(row.employerInsurance.injury).toBe(19.43)
    expect(row.coverage.pension).toBe(true)
    expect(row.coverage.housing).toBe(false)
    expect(result.basesByRow[0]?.pension).toBe(4952)
  })

  it('表内合计填错要报出来，不按算出的值悄悄改掉', () => {
    const result = parseTemporaryPayrollSheet(
      withRows({ 姓名: '李四', 证件号码: '320000199001010029', 基本工资: 3000, 实发工资: 2999 })
    )
    expect(result.issues.map((issue) => issue.code)).toContain('net-pay-mismatch')
    // 行号按工作表实际行号报出，用户能直接定位。
    expect(result.issues[0]?.rowIndex).toBe(result.rows[0]?.rowIndex)
  })

  it('只缴社保不发工资的人：应发为零也要保留，这是离职当月的位置', () => {
    const result = parseTemporaryPayrollSheet(
      withRows({ 姓名: '王五', 证件号码: '320000199001010037', 养老单位: 792.32, 是否参加养老保险: '是' })
    )
    expect(result.rows).toHaveLength(1)
    expect(result.rows[0].employerInsurance['pension-enterprise']).toBe(792.32)
    expect(summarizeTemporaryPayroll(result.rows).grossPay).toBe(0)
  })

  it('工伤填了个人金额——模板没有这一列，所以只可能来自改过的表，要拦住', () => {
    const rows = templateRows.map((row) => [...row]) as CellValue[][]
    const headerAt = rows.findIndex((row) => row.some((cell) => String(cell ?? '').trim() === '证件号码'))
    const headers = rows[headerAt].map((cell) => String(cell ?? '').trim())
    // 把「工伤单位」列名改成「工伤个人」，模拟有人自行改了模板
    rows[headerAt][headers.indexOf('工伤单位')] = '工伤个人'
    const result = parseTemporaryPayrollSheet(rows)
    // 列名对不上时不会被误读成单位侧金额
    expect(result.rows).toHaveLength(0)
  })
})

describe('期间与是否参保的取值', () => {
  it('所属月份统一成 YYYY-MM', () => {
    expect(parsePeriodText('2026-09')).toBe('2026-09')
    expect(parsePeriodText('2026/9')).toBe('2026-09')
    expect(parsePeriodText('2026年9月')).toBe('2026-09')
    expect(parsePeriodText('2026-09-01')).toBe('2026-09')
    expect(parsePeriodText('')).toBe('')
    expect(parsePeriodText('2026-13')).toBe('')
  })

  it('参保开关空白是「未填写」，不等于「未参保」', () => {
    expect(parseYesNo('是')).toBe(true)
    expect(parseYesNo('否')).toBe(false)
    expect(parseYesNo('')).toBeUndefined()
    expect(parseYesNo('待定')).toBeUndefined()
  })
})

describe('R-GZ-20261018-DIFF 扣五险后税前口径', () => {
  const headers = ['姓名','证件号码','本月实发数','本月实发数已扣公积金','养老个人','公积金个人','个税','考勤扣款','补扣工资','其他扣款','代扣合计','实发工资']
  it.each([['是',10,890],['否',60,840]] as const)('公积金%s不重复扣五险', (included,deduction,net) => {
    const parsed = parseTemporaryPayrollSheet([headers,['虚构净额','TEST-NET',900,included,80,50,10,0,0,0,deduction,net]])
    expect(parsed.issues).toEqual([])
    expect(parsed.netAmountsByRow?.[0]).toEqual({preTaxNetPay:900,netHousingIncluded:included==='是'})
  })
  it('明确未扣公积金时错误实发仍拒绝', () => {
    expect(parseTemporaryPayrollSheet([headers,['虚构净额','TEST-NET',900,'否',80,50,10,0,0,0,60,890]]).issues.map(i=>i.code)).toContain('net-pay-mismatch')
  })
  it.each([900, '无效'])('净额独有的无姓名行不能丢失：%s', amount => {
    expect(parseTemporaryPayrollSheet([['姓名','证件号码','本月实发数'],['','',amount]]).issues.map(i=>i.code)).toContain('missing-identity')
  })
})

it.each([false,true])('R-GZ-20261018-DIFF 非空但不明确的公积金口径拒绝，不冒充空白：%s', deferDeclaredTotals => {
  const headers=['姓名','证件号码','本月实发数','本月实发数已扣公积金']
  const bad=parseTemporaryPayrollSheet([headers,['虚构','TEST-UNKNOWN',900,'待定']], undefined, {deferDeclaredTotals})
  expect(bad.issues.some(issue=>issue.message.includes('须明确填写是或否'))).toBe(true)
  const blank=parseTemporaryPayrollSheet([headers,['虚构','TEST-UNKNOWN',900,'']], undefined, {deferDeclaredTotals})
  expect(blank.issues).toEqual([])
  expect(blank.netAmountsByRow?.[0].netHousingIncluded).toBeNull()
})

describe('R-SCHOOLHIRE-20261018: 校聘v3净额与独立所属月份', () => {
  it('接受数字和文本六位年月，拒绝非法月份而不误当日期序列', () => {
    expect(parsePeriodText(202609)).toBe('2026-09')
    expect(parsePeriodText('202610')).toBe('2026-10')
    expect(parsePeriodText(202613)).toBe('')
    expect(parsePeriodText('000009')).toBe('')
  })
  it('2400元已扣保险公积金，只扣61.10个税，单位部分独立留存', () => {
    const result = parseTemporaryPayrollSheet(schoolHireV3.rows as CellValue[][])
    expect(result.period).toBe('2026-09')
    expect(result.netAmountsByRow[0]).toEqual({ preTaxNetPay: 2400, netHousingIncluded: true })
    const row = result.rows[0]
    const totals = computeTemporaryPayrollLedgerRowTotals({
      ...row, ...result.netAmountsByRow[0], department: '', jobTitle: '', businessType: '',
      bankName: '', bankAccount: '', taxIncomeCategory: '', remark: '', bases: {}
    })
    expect(totals.netPay).toBe(2338.9)
    expect(totals.complete.netPay).toBe(true)
    expect(totals.employerTotal).toBe(2287.23)
    expect(row.personalInsurance.housing).toBe(1031)
    expect(row.declaredNetPay).toBe(2338.9)
    expect(result.issues.filter(issue => issue.code.includes('mismatch'))).toEqual([])
  })
  it('混月、缺年份均阻断，不能默认为电脑年份', () => {
    const rows = structuredClone(schoolHireV3.rows) as CellValue[][]
    rows.push([...rows[2]])
    rows[3][0] = '虚构乙'; rows[3][1] = 'FICTIONAL-V3-002'; rows[3][3] = 202610
    expect(() => parseTemporaryPayrollSheet(rows)).toThrow('多个所属月份')
    rows.pop(); rows[2][3] = 9
    expect(() => parseTemporaryPayrollSheet(rows)).toThrow('六位年月')
  })
  it('未填工资和税仍保持待补，不能作为核定的零元', () => {
    const rows = structuredClone(schoolHireV3.rows) as CellValue[][]
    rows[2][5] = ''; rows[2][6] = ''; rows[2][12] = ''
    const result = parseTemporaryPayrollSheet(rows, undefined, { deferDeclaredTotals: true })
    expect(result.netAmountsByRow[0].preTaxNetPay).toBeNull()
    expect(result.amountSourcesByRow[0]['otherDeductions.personalTax']).toBe('missing')
    expect(result.amountSourcesByRow[0]['earnings.basicSalary']).toBe('missing')
  })
})

it('R-SCHOOLHIRE-BLANK-20261019: v3基本工资已填而其他工资空白仍保留净额口径', () => {
  const rows = structuredClone(schoolHireV3.rows) as CellValue[][]
  rows[2][5] = 5000; rows[2][6] = ''; rows[2][7] = 4938.9
  const result = parseTemporaryPayrollSheet(rows)
  expect(result.netAmountsByRow?.[0]).toEqual({ preTaxNetPay: 5000, netHousingIncluded: true })
  expect(result.amountSourcesByRow?.[0]['earnings.otherSalary']).toBe('missing')
  expect(result.issues.filter(issue => issue.code.includes('mismatch'))).toEqual([])
})
