import { describe, expect, it } from 'vitest'
import {
  classifyDeclarationRow,
  isReconcilePassed,
  partitionDeclarationRows,
  reconcileInsurance,
  summarizeDeclaration,
  type DeclarationRow
} from '../../src/shared/insuranceDeclaration'
import {
  computeTemporaryPayrollRowTotals,
  findDuplicatePeople,
  findOverlapWithActive,
  summarizeTemporaryPayroll,
  validateTemporaryPayrollRow,
  type TemporaryPayrollRow
} from '../../src/shared/temporaryPayroll'

/**
 * 临时人员工资社保的拆分与核对。
 *
 * 回归样例取自本机 2026-09 实际文件（社保费未申报汇总信息 + 在职工资历史快照），
 * 见 `docs/已实施-临时人员工资社保.md` 第十节。这一组数字里同时藏着两件事：
 *
 *   1. 临时 5 人的个人四险合计 2,613.03；
 *   2. 另有一名缴费基数 7,125 的人员在申报里有、在职工资表里没有，1,038.13。
 *
 * 所以「差额自动认作临时人员」是错的——这组数据就是活证据。
 */

const 九月 = '2026-09'

function row(
  rowIndex: number,
  projectName: string,
  itemName: string,
  headcount: number,
  amount: number,
  unitCode: string,
  overrides: Partial<DeclarationRow> = {}
): DeclarationRow {
  return {
    rowIndex,
    unitCode,
    periodStart: 九月,
    periodEnd: 九月,
    headcount,
    chargeType: '正常应缴',
    projectName,
    itemName,
    amount,
    ...overrides
  }
}

/** 2026-09 社保费未申报汇总信息，14 行原样。 */
const 九月申报: DeclarationRow[] = [
  row(1, '企业职工基本养老保险费', '职工基本养老保险(个人缴纳)', 5, 1980.8, '60259507'),
  row(2, '企业职工基本养老保险费', '职工基本养老保险(单位缴纳)', 5, 3961.6, '60259507'),
  row(3, '失业保险费', '失业保险(个人缴纳)', 246, 7442.35, '60259507'),
  row(4, '失业保险费', '失业保险(单位缴纳)', 246, 7442.35, '60259507'),
  row(5, '工伤保险费', '工伤保险', 246, 5952.89, '60259507'),
  row(6, '基本医疗保险费', '职工大额医疗互助保险(单位缴纳)', 246, 1230, '3213...723726'),
  row(7, '基本医疗保险费', '职工大额医疗互助保险(个人缴纳)', 246, 1230, '3213...723726'),
  row(8, '基本医疗保险费', '职工基本医疗保险(单位缴纳)', 246, 104183.73, '3213...723726'),
  row(9, '基本医疗保险费', '职工基本医疗保险(个人缴纳)', 246, 29766.78, '3213...723726'),
  row(10, '生育保险费', '生育保险', 246, 14883.39, '3213...723726'),
  row(11, '机关事业单位基本养老保险费', '机关事业单位基本养老保险费（个人缴纳）', 241, 117124, '2000000000233545'),
  row(12, '机关事业单位基本养老保险费', '机关事业单位基本养老保险费（单位缴纳）', 241, 234248, '2000000000233545'),
  row(13, '机关事业单位职业年金', '机关事业单位职业年金（个人缴费）', 241, 58562, '2000000000233545'),
  row(14, '机关事业单位职业年金', '机关事业单位职业年金（单位缴费）', 241, 117124, '2000000000233545')
]

/** 在职工资 2026-09 个人代扣合计（历史快照实测值）。 */
const 在职个人 = {
  'pension-institution': 116554,
  annuity: 58277,
  unemployment: 7285.28
} as const

/**
 * 在职「医疗保险」字段的实测合计，**基本医疗与大额医疗是合并在一起的一个数**。
 * 不按人数 × 5 元去拆：大额的每人单价是该期该地的计费标准，不是常数。
 */
const 在职医疗合并 = 30338.5

describe('申报文件逐行分类', () => {
  it('全角括号与「缴费 / 缴纳」用词差异都要归一化', () => {
    expect(classifyDeclarationRow(九月申报[12])).toEqual({ ok: true, item: 'annuity', side: 'personal' })
    expect(classifyDeclarationRow(九月申报[10])).toEqual({
      ok: true,
      item: 'pension-institution',
      side: 'personal'
    })
  })

  it('养老按参保体系拆开：机关事业归在职，企业职工归临时', () => {
    expect(classifyDeclarationRow(九月申报[0])).toEqual({ ok: true, item: 'pension-enterprise', side: 'personal' })
    expect(classifyDeclarationRow(九月申报[11])).toEqual({
      ok: true,
      item: 'pension-institution',
      side: 'employer'
    })
  })

  it('大额医疗互助不能被基本医疗吃掉', () => {
    expect(classifyDeclarationRow(九月申报[5])).toEqual({ ok: true, item: 'medical-large', side: 'employer' })
    expect(classifyDeclarationRow(九月申报[7])).toEqual({ ok: true, item: 'medical-basic', side: 'employer' })
  })

  it('工伤、生育没有个人侧，品目未标注缴费方时落到单位侧', () => {
    expect(classifyDeclarationRow(九月申报[4])).toEqual({ ok: true, item: 'injury', side: 'employer' })
    expect(classifyDeclarationRow(九月申报[9])).toEqual({ ok: true, item: 'maternity', side: 'employer' })
  })

  it('工伤出现个人金额是源表口径异常，提示而不是丢弃', () => {
    const 异常 = row(99, '工伤保险费', '工伤保险(个人缴纳)', 246, 1, '60259507')
    expect(classifyDeclarationRow(异常)).toEqual({
      ok: false,
      failure: { reason: 'side-not-applicable', item: 'injury', side: 'personal', text: '工伤保险费|工伤保险(个人缴纳)' }
    })
  })

  it('认不出来的行不得静默忽略', () => {
    const 未知 = row(98, '某新险种', '某新险种(个人缴纳)', 1, 1, '60259507')
    const partition = partitionDeclarationRows([未知], 九月)
    expect(partition.unclassified).toHaveLength(1)
    expect(partition.unclassified[0]?.failure.reason).toBe('unknown-item')
  })
})

describe('当期正常应缴与调整项切分', () => {
  it('9 月全部 14 行都是当期正常应缴', () => {
    const partition = partitionDeclarationRows(九月申报, 九月)
    expect(partition.current).toHaveLength(14)
    expect(partition.adjustments).toHaveLength(0)
    expect(partition.unclassified).toHaveLength(0)
  })

  it('跨期与补缴进调整项，不参与等式', () => {
    const 补缴 = row(15, '失业保险费', '失业保险(个人缴纳)', 1, 30, '60259507', {
      periodStart: '2026-08',
      periodEnd: '2026-08',
      chargeType: '补缴'
    })
    const partition = partitionDeclarationRows([...九月申报, 补缴], 九月)
    expect(partition.current).toHaveLength(14)
    expect(partition.adjustments).toHaveLength(1)
    expect(partition.adjustments[0]?.item).toBe('unemployment')
  })
})

describe('申报汇总', () => {
  const summary = summarizeDeclaration(partitionDeclarationRows(九月申报, 九月).current)

  it('人数不跨行相加：医疗四行都是 246 人，取 246 而不是 984', () => {
    expect(summary['medical-basic']?.headcount).toBe(246)
    expect(summary['medical-large']?.headcount).toBe(246)
    expect(summary['medical-basic']?.headcountConflict).toBeUndefined()
  })

  it('逐险种金额与文件一致', () => {
    expect(summary['pension-enterprise']).toMatchObject({ personal: 1980.8, employer: 3961.6, headcount: 5 })
    expect(summary['pension-institution']).toMatchObject({ personal: 117124, employer: 234248, headcount: 241 })
    expect(summary.annuity).toMatchObject({ personal: 58562, employer: 117124, headcount: 241 })
    expect(summary['medical-basic']).toMatchObject({ personal: 29766.78, employer: 104183.73 })
    expect(summary['medical-large']).toMatchObject({ personal: 1230, employer: 1230 })
    expect(summary.unemployment).toMatchObject({ personal: 7442.35, employer: 7442.35 })
    expect(summary.injury).toMatchObject({ personal: 0, employer: 5952.89 })
    expect(summary.maternity).toMatchObject({ personal: 0, employer: 14883.39 })
  })

  it('同一险种同一缴费方当期分多批申报时，按缴费方累加人数（246+18=264）而不误报冲突', () => {
    const 多批 = summarizeDeclaration(
      partitionDeclarationRows(
        [
          九月申报[2], // 失业个人 246 人
          { ...九月申报[2], rowIndex: 101, headcount: 18, amount: 452.34 }, // 失业个人另批 18 人
          九月申报[3], // 失业单位 246 人
          { ...九月申报[3], rowIndex: 102, headcount: 18, amount: 452.34 }, // 失业单位另批 18 人
          九月申报[4], // 工伤单位 246 人
          { ...九月申报[4], rowIndex: 103, headcount: 18, amount: 361.8 } // 工伤单位另批 18 人
        ],
        九月
      ).current
    )
    expect(多批.unemployment?.headcount).toBe(264)
    expect(多批.unemployment?.headcountConflict).toBeUndefined()
    expect(多批.injury?.headcount).toBe(264)
    expect(多批.injury?.headcountConflict).toBeUndefined()
  })

  it('同一险种各行人数不一致时记为冲突，绝不相加', () => {
    const 冲突 = summarizeDeclaration(
      partitionDeclarationRows(
        [九月申报[2], { ...九月申报[3], headcount: 245 }],
        九月
      ).current
    )
    expect(冲突.unemployment?.headcountConflict).toEqual([246, 245])
    expect(isReconcilePassed(reconcileInsurance({
      declaration: 冲突,
      temporaryPersonal: {},
      temporaryEmployer: {},
      temporaryHeadcount: {},
      activePersonal: {}
    }))).toBe(false)
  })
})

describe('两类人员拆分核对', () => {
  const declaration = summarizeDeclaration(partitionDeclarationRows(九月申报, 九月).current)

  /** 临时 5 人：养老基数 24,760，医疗与失业基数 24,289，大额按本期观察到的 5 元／人。 */
  const 临时个人 = {
    'pension-enterprise': 1980.8,
    'medical-basic': 485.78,
    'medical-large': 25,
    unemployment: 121.45
  }
  const 临时单位 = {
    'pension-enterprise': 3961.6,
    'medical-basic': 1700.23,
    'medical-large': 25,
    unemployment: 121.45,
    injury: 97.16,
    maternity: 242.89
  }
  const 临时人数 = {
    'pension-enterprise': 5,
    'medical-basic': 5,
    'medical-large': 5,
    unemployment: 5,
    injury: 5,
    maternity: 5
  }

  function run(overrides: Partial<Parameters<typeof reconcileInsurance>[0]> = {}) {
    return reconcileInsurance({
      declaration,
      temporaryPersonal: 临时个人,
      temporaryEmployer: 临时单位,
      temporaryHeadcount: 临时人数,
      activePersonal: 在职个人,
      activeMedicalPersonalMerged: 在职医疗合并,
      ...overrides
    })
  }

  it('养老不需要相减：机关事业归在职、企业职工归临时，各自独占', () => {
    const results = run().items
    const 企业养老 = results.find((item) => item.item === 'pension-enterprise')
    expect(企业养老?.personal).toMatchObject({ declared: 1980.8, temporary: 1980.8, active: 0, matched: true })
    const 机关养老 = results.find((item) => item.item === 'pension-institution')
    expect(机关养老?.personal?.temporary).toBe(0)
  })

  it('单位侧一律标成分摊计算，不得显示核对通过', () => {
    const results = run().items
    for (const entry of results) {
      if (entry.item === 'pension-enterprise') continue
      if (!entry.employer) continue
      expect(entry.employer.derivation).toBe('allocated')
      expect(entry.employer.matched).toBeUndefined()
    }
    // 在职医疗单位 = 104,183.73 − 1,700.23
    expect(results.find((item) => item.item === 'medical-basic')?.employer?.active).toBe(102483.5)
  })

  it('在职医疗是合并字段，基本与大额的个人侧只能分摊，真核对放在合并组里', () => {
    const result = run()
    for (const key of ['medical-basic', 'medical-large']) {
      const entry = result.items.find((item) => item.item === key)
      expect(entry?.personal?.derivation).toBe('allocated')
      expect(entry?.personal?.matched).toBeUndefined()
    }
    const group = result.groups.find((item) => item.key === 'medical-personal')
    // 申报 30,996.78 − 在职合并 30,338.50 − 临时 510.78 = 147.50（那名漏掉人员的医疗）
    expect(group).toMatchObject({ declared: 30996.78, active: 30338.5, temporary: 510.78, difference: 147.5 })
  })

  it('不给合并值时退回逐项核对，医疗两项各自是观测值', () => {
    const result = reconcileInsurance({
      declaration,
      temporaryPersonal: 临时个人,
      temporaryEmployer: 临时单位,
      temporaryHeadcount: 临时人数,
      activePersonal: { ...在职个人, 'medical-basic': 29138.5, 'medical-large': 1200 }
    })
    expect(result.groups).toEqual([])
    expect(result.items.find((item) => item.item === 'medical-basic')?.personal?.derivation).toBe('observed')
  })

  it('临时侧金额大于申报时分摊为负，必须拦住', () => {
    const result = run({ temporaryEmployer: { ...临时单位, injury: 99999 } })
    expect(result.items.find((item) => item.item === 'injury')?.employer?.negative).toBe(true)
    expect(isReconcilePassed(result)).toBe(false)
  })

  it('9 月：临时侧填对之后，剩下的差额正好是那名基数 7,125 的人员', () => {
    const result = run()
    const 差额 = (key: string): number =>
      result.items.find((item) => item.item === key)?.personal?.difference ?? 0
    // 570 = 7,125 × 0.08；285 = 7,125 × 0.04；35.62 ≈ 7,125 × 0.005；147.50 = 医疗合并组
    expect(差额('pension-institution')).toBe(570)
    expect(差额('annuity')).toBe(285)
    expect(差额('unemployment')).toBe(35.62)
    expect(差额('pension-enterprise')).toBe(0)
    const 合计 =
      result.items.reduce((total, entry) => total + (entry.personal?.difference ?? 0), 0) +
      result.groups.reduce((total, group) => total + group.difference, 0)
    expect(Math.round(合计 * 100) / 100).toBe(1038.12)
    expect(isReconcilePassed(result)).toBe(false)
  })

  it('补上那个人之后，个人侧与医疗合并组全部对平', () => {
    const result = run({
      activePersonal: {
        'pension-institution': 116554 + 570,
        annuity: 58277 + 285,
        unemployment: 7285.28 + 35.62
      },
      activeMedicalPersonalMerged: 在职医疗合并 + 147.5,
      activeHeadcount: {
        'pension-institution': 241,
        annuity: 241,
        'medical-basic': 241,
        'medical-large': 241,
        unemployment: 241,
        injury: 241,
        maternity: 241
      }
    })
    for (const entry of result.items) {
      if (entry.personal?.derivation === 'observed') expect(entry.personal.matched).toBe(true)
      expect(entry.headcountMatched).toBe(true)
    }
    expect(result.groups.every((group) => group.matched)).toBe(true)
    expect(isReconcilePassed(result)).toBe(true)
  })

  it('人数关卡先于金额发现问题：241 ≠ 240 + 5', () => {
    const result = run({
      activeHeadcount: {
        'pension-institution': 240,
        annuity: 240,
        'medical-basic': 240,
        'medical-large': 240,
        unemployment: 240,
        injury: 240,
        maternity: 240
      }
    })
    expect(result.items.find((item) => item.item === 'pension-institution')?.headcountMatched).toBe(false)
    expect(result.items.find((item) => item.item === 'medical-basic')?.headcountMatched).toBe(false)
    expect(isReconcilePassed(result)).toBe(false)
  })

  it('分项一增一减、总额相同，仍然发现错误', () => {
    // 以对平的那组数据为基线，把医疗调高 100、失业调低 100：合计不变，两项都必须报错。
    const 基线 = {
      activePersonal: {
        'pension-institution': 116554 + 570,
        annuity: 58277 + 285,
        unemployment: 7285.28 + 35.62 - 100
      },
      activeMedicalPersonalMerged: 在职医疗合并 + 147.5 + 100
    }
    const result = run(基线)
    expect(result.groups.find((group) => group.key === 'medical-personal')?.matched).toBe(false)
    expect(result.items.find((item) => item.item === 'unemployment')?.personal?.matched).toBe(false)
    expect(isReconcilePassed(result)).toBe(false)
  })
})

describe('临时工资行校验', () => {
  const base: TemporaryPayrollRow = {
    rowIndex: 2,
    name: '张三',
    idCard: '320000199001010011',
    earnings: { basicSalary: 4000, allowance: 500, performance: 0, overtime: 0, otherSalary: 0, backPay: 0 },
    personalInsurance: {
      'pension-enterprise': 396.16,
      'medical-basic': 97.16,
      'medical-large': 5,
      unemployment: 24.29,
      housing: 0
    },
    employerInsurance: {
      'pension-enterprise': 792.32,
      'medical-basic': 340.05,
      'medical-large': 5,
      unemployment: 24.29,
      injury: 19.43,
      maternity: 48.58,
      housing: 0
    },
    otherDeductions: { personalTax: 12.22, attendanceDeduction: 0, backDeduction: 0, otherDeduction: 0 },
    coverage: { pension: true, medical: true, unemployment: true, injury: true, maternity: true, housing: false }
  }

  it('应发、代扣、实发三条恒等式', () => {
    const totals = computeTemporaryPayrollRowTotals(base)
    expect(totals.grossPay).toBe(4500)
    expect(totals.personalInsuranceTotal).toBe(522.61)
    expect(totals.deductionTotal).toBe(534.83)
    expect(totals.netPay).toBe(3965.17)
    expect(validateTemporaryPayrollRow({ ...base, declaredGrossPay: 4500, declaredNetPay: 3965.17 })).toEqual([])
  })

  it('表内合计与算出的值不一致时报错', () => {
    const issues = validateTemporaryPayrollRow({ ...base, declaredNetPay: 3965.18 })
    expect(issues.map((item) => item.code)).toContain('net-pay-mismatch')
  })

  it('工伤、生育填了个人金额要报异常', () => {
    const issues = validateTemporaryPayrollRow({
      ...base,
      personalInsurance: { ...base.personalInsurance, injury: 10 }
    })
    expect(issues.map((item) => item.code)).toContain('side-not-applicable')
  })

  it('机关事业养老、职业年金不得出现在临时人员表里', () => {
    const issues = validateTemporaryPayrollRow({
      ...base,
      personalInsurance: { ...base.personalInsurance, annuity: 100 }
    })
    expect(issues.map((item) => item.code)).toContain('active-only-item')
  })

  it('标记未参保却填了金额，是口径冲突', () => {
    const issues = validateTemporaryPayrollRow({
      ...base,
      personalInsurance: { ...base.personalInsurance, housing: 300 }
    })
    expect(issues.map((item) => item.code)).toContain('coverage-amount-conflict')
  })
})

describe('临时工资月度汇总', () => {
  const 甲: TemporaryPayrollRow = {
    rowIndex: 2,
    name: '张三',
    idCard: 'A',
    earnings: { basicSalary: 4000 },
    personalInsurance: { 'pension-enterprise': 396.16 },
    employerInsurance: { 'pension-enterprise': 792.32, injury: 19.43 },
    otherDeductions: { personalTax: 30 },
    coverage: { pension: true, injury: true, medical: false, unemployment: false, maternity: false, housing: false }
  }
  const 乙: TemporaryPayrollRow = {
    rowIndex: 3,
    name: '李四',
    idCard: 'B',
    earnings: { basicSalary: 3000 },
    personalInsurance: {},
    employerInsurance: {},
    otherDeductions: { personalTax: 31.1 },
    coverage: { pension: false, medical: false, unemployment: false, injury: false, maternity: false, housing: false }
  }

  it('不参保的人按参保开关排除在人数之外，而不是看金额是否为零', () => {
    const summary = summarizeTemporaryPayroll([甲, 乙])
    expect(summary.peopleCount).toBe(2)
    expect(summary.insuredCountByItem['pension-enterprise']).toBe(1)
    expect(summary.insuredCountByItem.injury).toBe(1)
    expect(summary.insuredCountByItem.housing).toBe(0)
  })

  it('个税合计单列，供个税申报核对使用（9 月漏掉的正是这 61.10）', () => {
    expect(summarizeTemporaryPayroll([甲, 乙]).personalTax).toBe(61.1)
  })

  it('同月证件号码重复要挡住', () => {
    expect(findDuplicatePeople([甲, 乙, { ...甲, rowIndex: 4 }])).toEqual([{ label: 'A', byName: false }])
    expect(findDuplicatePeople([甲, 乙])).toEqual([])
  })

  it('证件号码选填：没填的按姓名认，重复标成「可能是两个同名的人」', () => {
    const 无证件 = { ...甲, idCard: '', name: '同名' }
    expect(findDuplicatePeople([无证件, { ...无证件, rowIndex: 9 }])).toEqual([
      { label: '同名', byName: true }
    ])
  })

  it('与当月在职人员身份重叠要挡住', () => {
    expect(findOverlapWithActive([甲, 乙], ['B', 'C'])).toEqual([{ label: 'B', byName: false }])
    expect(findOverlapWithActive([甲, 乙], ['C'])).toEqual([])
  })

  it('没填证件号码时退到按姓名比对在职人员，并标出这是降级判定', () => {
    const 无证件 = { ...甲, idCard: '', name: '张三' }
    expect(findOverlapWithActive([无证件], [], ['张三'])).toEqual([{ label: '张三', byName: true }])
    // 有证件号码就只按证件号码比：同名不同证件的是两个人。
    expect(findOverlapWithActive([甲], [], ['张三'])).toEqual([])
  })

  it('汇总如实统计有多少人没填证件号码', () => {
    expect(summarizeTemporaryPayroll([甲, 乙]).rowsWithoutIdCard).toBe(0)
    expect(summarizeTemporaryPayroll([{ ...甲, idCard: '' }, 乙]).rowsWithoutIdCard).toBe(1)
  })
})
