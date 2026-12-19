import { describe, expect, it } from 'vitest'
import {
  applyRaiseTenPercent,
  calibrateArchiveSalaryRow,
  getAllowedGradeSalaries,
  getAllowedPostAllowances,
  getAllowedPostSalaries,
  inferStandardVersionByYm,
  normalizeOfficialPostLevel,
  parseOfficialGradeNumber,
  SHUYANG_COMPULSORY_POST_ALLOWANCE,
  SHUYANG_GENERAL_POST_ALLOWANCE
} from '../../src/shared/officialSalaryStandards'

describe('官方多版本事业单位工资标准与 OCR 自动校准', () => {
  it('正确计算江苏见分进元 +10% 规则', () => {
    expect(applyRaiseTenPercent(1950)).toBe(2145)
    expect(applyRaiseTenPercent(1925)).toBe(2118)
    expect(applyRaiseTenPercent(934)).toBe(1028)
    expect(applyRaiseTenPercent(692)).toBe(762)
    expect(applyRaiseTenPercent(745)).toBe(820)
    expect(applyRaiseTenPercent(804)).toBe(885)
    expect(applyRaiseTenPercent(863)).toBe(950)
  })

  it('精准涵盖 2018 / 2021 / 2024 三版普通专技、高中+10%、义务教育三轨标准', () => {
    expect(inferStandardVersionByYm('2024.07')).toBe('2024')
    expect(inferStandardVersionByYm('2024.06')).toBe('2021')
    expect(inferStandardVersionByYm('2021.10')).toBe('2021')
    expect(inferStandardVersionByYm('2021.09')).toBe('2018')

    expect(normalizeOfficialPostLevel('专技11级')).toBe('专技11级')
    expect(normalizeOfficialPostLevel('专业技术十一级')).toBe('专技11级')
    expect(normalizeOfficialPostLevel('技术工3级')).toBe('技工3级')
    expect(parseOfficialGradeNumber('13级')).toBe(13)

    // 2024 专技11级：普通 1950 / 高中+10% 2145 / 义教 2160
    const post11 = getAllowedPostSalaries('专技11级', ['2024'])
    expect(post11).toEqual(expect.arrayContaining([1950, 2145, 2160]))

    // 2024 专技12级：普通 1925 / 高中+10% 2118 / 义教 2133
    const post12 = getAllowedPostSalaries('专技12级', ['2024'])
    expect(post12).toEqual(expect.arrayContaining([1925, 2118, 2133]))

    // 2024 13级薪级：普通 934 / 高中+10% 1028 / 义教 1033
    const grade13 = getAllowedGradeSalaries(13, { versions: ['2024'] })
    expect(grade13).toEqual(expect.arrayContaining([934, 1028, 1033]))

    // 2021 专技11级：普通 1740 / 高中+10% 1914 / 义教 1929
    const post11v21 = getAllowedPostSalaries('专技11级', ['2021'])
    expect(post11v21).toEqual(expect.arrayContaining([1740, 1914, 1929]))

    // 沭阳 2022.01 义教津贴 & 岗位津贴 5 档工龄标准
    expect(SHUYANG_COMPULSORY_POST_ALLOWANCE['专技11级']).toEqual([744, 814, 894, 984, 1084])
    expect(SHUYANG_GENERAL_POST_ALLOWANCE['专技11级']).toEqual([604, 664, 734, 814, 904])
    expect(getAllowedPostAllowances('专技11级', 4)).toEqual(expect.arrayContaining([744, 604]))
  })

  it('2024 调标花名册合法行（高中+10%）全自动通过校验', () => {
    const headings = [
      '序号', '人员编号', '姓名', '参加工作时间', '工作年限', '应计学龄', '最高学历',
      '岗位等级', '起薪时间',
      '小计', '岗位工资', '见习工资', '薪级', '薪级工资',
      '小计', '岗位工资', '见习工资', '薪级', '薪级工资',
      '月增资额', '起薪年月', '月数', '金额'
    ]
    const cells = [
      '108', '0118', '张明', '2020.10', '6年', '4年', '本科',
      '专技12级', '2024.07',
      '2620', '1892', '--', '10级', '728',
      '2938', '2118', '--', '10级', '820',
      '318', '2024.07', '3', '954'
    ]

    const result = calibrateArchiveSalaryRow(cells, headings)
    expect(result.status).toBe('ok')
    expect(result.issues).toHaveLength(0)
    expect(result.salary.afterPostSalary).toBe(2118)
    expect(result.salary.afterGradeSalary).toBe(820)
    expect(result.salary.monthlyDelta).toBe(318)
    expect(result.salary.effectiveYm).toBe('2024-07')
  })

  it('2024 职称变动花名册合法行（含义教津贴与 985 义教补贴）自动通过校验', () => {
    const headings = [
      '序号', '人员编号', '姓名', '性别', '工作时间', '工作年限', '应计学龄', '最高学历',
      '小计', '岗位', '岗位工资', '薪级', '薪级工资', '义教津贴', '义教补贴',
      '小计', '岗位', '岗位工资', '薪级', '薪级工资', '义教津贴', '义教补贴',
      '月增资', '起薪年月', '月数', '金额'
    ]
    // 2021版（2024.09/10调标前）：专技12级1892→专技11级1914，9级薪级676，义教津贴705→744，义教补贴985
    const cells = [
      '41', '0155', '李雷', '女', '2021.04', '4年', '4年', '本科',
      '4258', '专技12级', '1892', '9级', '676', '705', '985',
      '4319', '专技11级', '1914', '9级', '676', '744', '985',
      '61', '2024.10', '0', '--'
    ]

    const result = calibrateArchiveSalaryRow(cells, headings, { archiveYear: 2024 })
    expect(result.status).toBe('ok')
    expect(result.issues).toHaveLength(0)
    expect(result.salary.afterPostSalary).toBe(1914)
    expect(result.salary.afterPostAllowance).toBe(744)
    expect(result.salary.afterLivingAllowance).toBe(985)
  })

  it('OCR 识别错数字时精准捕获并给出官方标准候选值与行内算式异常', () => {
    const headings = [
      '序号', '人员编号', '姓名', '参加工作时间', '工作年限', '应计学龄', '最高学历',
      '岗位等级', '起薪时间',
      '小计', '岗位工资', '见习工资', '薪级', '薪级工资',
      '小计', '岗位工资', '见习工资', '薪级', '薪级工资',
      '月增资额', '起薪年月', '月数', '金额'
    ]
    // 故意把变动后岗位工资 2145 识别错成 2148（差 3 元）
    const cells = [
      '108', '0118', '张明', '2020.10', '6年', '4年', '本科',
      '专技11级', '2024.10',
      '2819', '1914', '--', '13级', '905',
      '3173', '2148', '--', '13级', '1028',
      '354', '2024.10', '4', '1416'
    ]

    const result = calibrateArchiveSalaryRow(cells, headings)
    expect(result.status).toBe('mismatch')
    expect(result.issues.length).toBeGreaterThanOrEqual(2)

    const postIssue = result.issues.find((i) => i.field === '变动后岗位工资')
    expect(postIssue).toBeDefined()
    expect(postIssue?.ocrValue).toBe('2148')
    expect(postIssue?.suggestedValues).toContain(2145)
    expect(postIssue?.cellIndex).toBe(15)

    const subtotalIssue = result.issues.find((i) => i.field === '变动后小计')
    expect(subtotalIssue).toBeDefined()
    expect(subtotalIssue?.suggestedValues).toEqual([3176])
  })

  it('OCR 因窄空白「教护龄」列多切或漏切导致整行错位 1 列时自动按内容锚点纠偏并通过校验', () => {
    const headings = [
      '序号', '人员编号', '姓名', '性别', '工作时间', '工作年限', '应计学龄', '最高学历',
      '小计', '岗位', '岗位工资', '薪级', '薪级工资', '义教津贴', '义教补贴',
      '小计', '岗位', '岗位工资', '薪级', '薪级工资', '义教津贴', '义教补贴',
      '月增资', '起薪年月', '月数', '金额'
    ]
    // 场景 A：多出一列窄空白「教护龄」在最高学历后（index 8），导致后面所有列右移 1 格
    const shiftedRightCells = [
      '1', '0009', '王芳', '女', '2006.09', '20年', '3年', '大专', '',
      '6976', '专技8级', '2935', '23级', '1980', '1076', '985',
      '7451', '专技7级', '3356', '23级', '1980', '1130', '985',
      '475', '2026.01', '0', '-'
    ]
    const resA = calibrateArchiveSalaryRow(shiftedRightCells, headings, { archiveYear: 2026 })
    expect(resA.status).toBe('ok')
    expect(resA.issues).toHaveLength(0)
    expect(resA.salary.afterPostLevel).toBe('专技7级')
    expect(resA.salary.afterPostSalary).toBe(3356)
    expect(resA.salary.monthlyDelta).toBe(475)
    expect(resA.salary.effectiveYm).toBe('2026-01')

    // 场景 B：表头带「教护龄」，但 OCR 漏切该列导致后面所有列左移 1 格
    const headingsWithExtra = [
      '序号', '人员编号', '姓名', '性别', '工作时间', '工作年限', '应计学龄', '最高学历', '教护龄',
      '小计', '岗位', '岗位工资', '薪级', '薪级工资', '义教津贴', '义教补贴',
      '小计', '岗位', '岗位工资', '薪级', '薪级工资', '义教津贴', '义教补贴',
      '月增资', '起薪年月', '月数', '金额'
    ]
    const shiftedLeftCells = [
      '1', '0009', '王芳', '女', '2006.09', '20年', '3年', '大专',
      '6976', '专技8级', '2935', '23级', '1980', '1076', '985',
      '7451', '专技7级', '3356', '23级', '1980', '1130', '985',
      '475', '2026.01', '0', '-'
    ]
    const resB = calibrateArchiveSalaryRow(shiftedLeftCells, headingsWithExtra, { archiveYear: 2026 })
    expect(resB.status).toBe('ok')
    expect(resB.issues).toHaveLength(0)
    expect(resB.salary.afterPostLevel).toBe('专技7级')
    expect(resB.salary.monthlyDelta).toBe(475)

    // 场景 C（第 39 页真实场景）：27 列「职称变动+教护龄」被 OCR 误标为 27 列「年度晋级扩展版(含提高10%/上年考核)」
    const wrong27ExtendedHeadings = [
      '序号', '人员编号', '姓名', '性别', '工作时间', '工作年限', '应计学龄', '最高学历', '教护龄', '提高10%', '岗位', '上年考核',
      '变动前小计', '变动前岗位工资', '变动前薪级', '变动前薪级工资', '变动前义教津贴', '变动前义教补贴',
      '变动后小计', '变动后岗位工资', '变动后薪级', '变动后薪级工资', '变动后义教津贴', '变动后义教补贴',
      '月增资额', '补发月数', '补发金额'
    ]
    const resC = calibrateArchiveSalaryRow(shiftedRightCells, wrong27ExtendedHeadings, { archiveYear: 2026 })
    expect(resC.status).toBe('ok')
    expect(resC.issues).toHaveLength(0)
    expect(resC.salary.beforePostLevel).toBe('专技8级')
    expect(resC.salary.beforePostSalary).toBe(2935)
    expect(resC.salary.afterPostLevel).toBe('专技7级')
    expect(resC.salary.afterPostSalary).toBe(3356)
    expect(resC.salary.monthlyDelta).toBe(475)
    expect(resC.salary.effectiveYm).toBe('2026-01')
  })

  it('应计学龄含小数（如硕士 6.5年）正确计入套改年限，避免岗位津贴档位误报', () => {
    const headings = [
      '序号', '人员编号', '姓名', '性别', '工作时间', '工作年限', '应计学龄', '最高学历',
      '小计', '岗位', '岗位工资', '薪级', '薪级工资', '义教津贴', '义教补贴',
      '小计', '岗位', '岗位工资', '薪级', '薪级工资', '义教津贴', '义教补贴',
      '月增资额', '起薪年月', '月数', '金额'
    ]
    const cells = [
      '24', '0128', '庄攸柠', '女', '2020.02', '5年', '6.5年', '硕士学位',
      '4678', '专技12级', '1892', '15级', '1036', '765', '985',
      '4749', '专技11级', '1914', '15级', '1036', '814', '985',
      '71', '2024.10', '0', '--'
    ]
    const res = calibrateArchiveSalaryRow(cells, headings, { archiveYear: 2024 })
    expect(res.status).toBe('ok')
    expect(res.issues).toHaveLength(0)
  })
})
