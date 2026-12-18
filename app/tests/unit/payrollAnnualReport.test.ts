import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import ExcelJS from 'exceljs'
import * as XLSX from 'xlsx'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ANNUAL_REPORT_COLUMNS,
  buildPayrollAnnualReportRows,
  deriveBirthYmFromIdCard,
  deriveGenderFromIdCard,
  distributeAmount,
  distributeNonNegativeAmount,
  getAnnualReportRowMissingFields,
  lookupGradeNumberByAmount,
  lookupPostLevelByAmount,
  lookupTownshipYearsByAmount,
  normalizeEducationOfficial,
  normalizeEthnicity,
  normalizeGradeNumber,
  normalizePostLevel,
  normalizeYearMonth6,
  parsePreviousAnnualReportSheets,
  sanitizeAnnualReportRows,
  type AnnualReportBasePerson
} from '../../src/shared/payrollAnnualReport'

vi.mock('../../src/main/config/paths', () => ({
  getDataOutputPath: () => os.tmpdir(),
  getUniqueDataOutputPath: (fileName: string) => path.join(os.tmpdir(), fileName),
  getDataPath: (...segments: string[]) => path.join(os.tmpdir(), ...segments)
}))

const { writeOfficial75AnnualReportWorkbook, writeStandard42AnnualReportWorkbook } = await import(
  '../../src/main/services/payrollAnnualReportService'
)

const tempFiles: string[] = []

function makeTempXlsxPath(prefix: string): string {
  const filePath = path.join(os.tmpdir(), `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.xlsx`)
  tempFiles.push(filePath)
  return filePath
}

afterEach(() => {
  while (tempFiles.length) {
    const file = tempFiles.pop()!
    try {
      if (fs.existsSync(file)) fs.unlinkSync(file)
    } catch {
      // 忽略清理异常
    }
  }
})

/** 构造一份合成的官方 8-sheet 75 列事业单位工资年报 .xlsx（全部为虚构测试数据）。 */
async function createSyntheticOfficial75Workbook(filePath: string, year = 2025): Promise<void> {
  const wb = new ExcelJS.Workbook()

  const infoSheet = wb.addWorksheet('事业单位信息表')
  infoSheet.getCell(1, 1).value = '事业单位信息表'
  infoSheet.getCell(2, 24).value = '编制内实有\n在职人数'
  infoSheet.getCell(6, 7).value = '测试示例学校'
  infoSheet.getCell(6, 24).value = 2

  const staff = wb.addWorksheet('事业单位工作人员信息表')
  staff.getCell(1, 1).value = '事业单位人员信息表'
  const headerByCol: Record<number, string> = {
    1: '序号',
    2: '姓名',
    3: '身份证号',
    4: '性别',
    5: '民族',
    6: '出生年月',
    7: '学历',
    8: '是否在编',
    9: '人员类别',
    10: '学科门类(选填)',
    11: '是否从事基础研究',
    12: '领取工资月数',
    13: '12月份是否在岗',
    14: '参加工作时间',
    15: '乡镇工作年限（年）',
    16: '工龄（年）',
    17: '不计算工龄的大专以上学龄',
    18: '职务名称',
    19: '是否军转干部',
    20: '执行基本工资对应岗位',
    21: '执行基本工资对应岗位聘用时间',
    22: '薪级（含浮动薪级和浮动改固定薪级）',
    23: '是否属于义务教育教师',
    24: '是否属于护士或教师（基本工资提高10%）',
    25: '是否属于地质、测绘行业野外工作人员',
    26: '岗位工资（试用期工资）',
    27: '薪级工资',
    28: '岗位津贴',
    29: '生活补贴',
    30: '农村学校教师补贴',
    32: `${year}年度奖励性`,
    33: '基础绩效增核（元/月）',
    35: '项目说明',
    36: '津贴',
    45: '乡镇工作补贴（元/月）',
    46: '教师课后延时补贴（元/年）',
    47: '单位缴存的住房公积金（元/月）',
    48: '住房补贴（元/月）',
    50: '上下班交通费补贴（元/月）',
    51: '公务用车改革补贴（元/月）',
    74: '备注',
    75: '说明'
  }
  for (let c = 1; c <= 75; c += 1) {
    if (headerByCol[c]) staff.getCell(4, c).value = headerByCol[c]
    staff.getCell(6, c).value = c
  }

  // 上年已有 2 名虚构教师
  const row7 = staff.getRow(7)
  row7.getCell(1).value = 1
  row7.getCell(2).value = '测试甲'
  row7.getCell(3).value = '321322198506151011'
  row7.getCell(4).value = '男'
  row7.getCell(5).value = '汉族'
  row7.getCell(6).value = '198506'
  row7.getCell(7).value = '大学本科'
  row7.getCell(8).value = '在编'
  row7.getCell(9).value = '专技'
  row7.getCell(12).value = 12
  row7.getCell(13).value = '是'
  row7.getCell(14).value = '200809'
  row7.getCell(15).value = 12
  row7.getCell(16).value = 18
  row7.getCell(17).value = 0
  row7.getCell(19).value = '否'
  row7.getCell(20).value = '专技七级'
  row7.getCell(21).value = '202003'
  row7.getCell(22).value = 24
  row7.getCell(23).value = '是'
  row7.getCell(24).value = '否'
  row7.getCell(25).value = '否'
  row7.getCell(26).value = 3356
  row7.getCell(27).value = 2083
  row7.getCell(74).value = '骨干教师'

  const row8 = staff.getRow(8)
  row8.getCell(1).value = 2
  row8.getCell(2).value = '测试乙'
  row8.getCell(3).value = '321322199203082022'
  row8.getCell(4).value = '女'
  row8.getCell(5).value = '回族'
  row8.getCell(6).value = '199203'
  row8.getCell(7).value = '硕士研究生'
  row8.getCell(8).value = '在编'
  row8.getCell(9).value = '专技'
  row8.getCell(12).value = 12
  row8.getCell(13).value = '是'
  row8.getCell(14).value = '201609'
  row8.getCell(15).value = 0 // 城区学校无乡镇年限，跨年时应保持 0
  row8.getCell(16).value = 10
  row8.getCell(17).value = 0
  row8.getCell(19).value = '否'
  row8.getCell(20).value = '专技十级'
  row8.getCell(21).value = '202109'
  row8.getCell(22).value = 15
  row8.getCell(23).value = '是'
  row8.getCell(24).value = '否'
  row8.getCell(25).value = '否'
  row8.getCell(26).value = 2420
  row8.getCell(27).value = 1203

  wb.addWorksheet('运动员信息表')
  wb.addWorksheet('消防员信息表')
  wb.addWorksheet('年薪制（项目工资、协议工资等）人员')
  wb.addWorksheet('事业离休人员信息表')
  wb.addWorksheet('编外人员')
  const dict = wb.addWorksheet('数据字典')
  dict.state = 'hidden'
  dict.getCell(1, 1).value = '专技三级'

  const buf = Buffer.from(await wb.xlsx.writeBuffer())
  fs.writeFileSync(filePath, buf)
}

describe('工资年报纯规则、反查表与双格式导出', () => {
  it('1. 2025/2026 更新后的岗位工资、薪级工资与乡镇年限反查表覆盖全部新增档次', () => {
    expect(ANNUAL_REPORT_COLUMNS).toHaveLength(42)
    expect(ANNUAL_REPORT_COLUMNS[23]).toBe('是否属于护士或教师（基本工资提高10%）')

    // 岗位反查（含新增 专技三级 5779、普通工 1710、未提高10% 专技十一级 1950）
    expect(lookupPostLevelByAmount(5779)).toBe('专技三级')
    expect(lookupPostLevelByAmount(3356)).toBe('专技七级')
    expect(lookupPostLevelByAmount(1950)).toBe('专技十一级')
    expect(lookupPostLevelByAmount(1940)).toBe('技术工三级')
    expect(lookupPostLevelByAmount(1710)).toBe('普通工')

    // 薪级反查（含新增 43级 4497、未提高10% 1427→19、工勤 1785→28）
    expect(lookupGradeNumberByAmount(660)).toBe(7)
    expect(lookupGradeNumberByAmount(3352)).toBe(35)
    expect(lookupGradeNumberByAmount(4497)).toBe(43)
    expect(lookupGradeNumberByAmount(1427)).toBe(19)
    expect(lookupGradeNumberByAmount(1785)).toBe(28)

    // 乡镇补贴反查
    expect(lookupTownshipYearsByAmount(560)).toBe(1)
    expect(lookupTownshipYearsByAmount(740)).toBe(15)
    expect(lookupTownshipYearsByAmount(1040)).toBe(40)
    expect(lookupTownshipYearsByAmount(0)).toBe(0)

    // 字段标准化
    expect(deriveGenderFromIdCard('321322198506151011')).toBe('男')
    expect(deriveBirthYmFromIdCard('321322198506151011')).toBe('198506')
    expect(normalizeEducationOfficial('本科')).toBe('大学本科')
    expect(normalizeEducationOfficial('大专')).toBe('大学专科')
    expect(normalizeEthnicity('汉')).toBe('汉族')
    expect(normalizePostLevel('专业技术岗位七级')).toBe('专技七级')
    expect(normalizeGradeNumber('35级')).toBe(35)
    expect(normalizeYearMonth6('2023.05')).toBe('202305')
  })

  it('2. 绩效随机分配与延时均摊保证非负且整数精确守恒', () => {
    const perf = distributeAmount(123456, 7, () => 0.37)
    expect(perf).toHaveLength(7)
    expect(perf.every((n) => Number.isInteger(n) && n >= 0)).toBe(true)
    expect(perf.reduce((a, b) => a + b, 0)).toBe(123456)

    const overtime = distributeNonNegativeAmount(10000, 3)
    expect(overtime).toEqual([3334, 3333, 3333])
    expect(overtime.reduce((a, b) => a + b, 0)).toBe(10000)

    expect(distributeAmount(0, 4)).toEqual([0, 0, 0, 0])
  })

  it('3. 无上一年工资年报时也可直接生成，并准确标注待手动补充空缺项', () => {
    const basePeople: AnnualReportBasePerson[] = [
      {
        name: '测试丙',
        idCard: '321322199011203013',
        departmentSequence: 1,
        postWage: 5779,
        gradeWage: 4497,
        postAllowance: 1850,
        livingAllowance: 1450,
        teachingAllowance: 10,
        townshipAllowance: 740,
        housingFund: 1120,
        housingSubsidy: 500,
        transportAllowance: 0,
        officialCarAllowance: 0
      }
    ]

    const result = buildPayrollAnnualReportRows({
      year: 2026,
      basePeople,
      totalPerformance: 30000,
      totalHeadTeacher: 2400,
      totalOvertime: 4000,
      defaultCompulsoryEdu: '是',
      defaultRaiseTen: '否',
      defaultRuralAllowance: 300,
      townshipRecords: [
        {
          idCard: '321322199011203013',
          name: '测试丙',
          workStartYm: '201309',
          workingYears: 14,
          townshipYears: 13
        }
      ],
      rng: () => 0.5
    })

    expect(result.rows).toHaveLength(1)
    expect(result.inheritedCount).toBe(0)
    expect(result.newOrUnmatchedCount).toBe(1)
    expect(result.rowsWithMissingFields).toBe(1)

    const row = result.rows[0]
    expect(row['性别']).toBe('男')
    expect(row['出生年月']).toBe('199011')
    expect(row['参加工作时间']).toBe('201309')
    expect(row['工龄（年）']).toBe(14)
    expect(row['乡镇工作年限（年）']).toBe(13)
    expect(row['执行基本工资对应岗位']).toBe('专技三级')
    expect(row['薪级（含浮动薪级和浮动改固定薪级）']).toBe(43)
    expect(row['奖励性绩效工资']).toBe(32400)
    expect(row['教龄津贴']).toBe('教龄津贴')
    expect(row['教龄津贴金额']).toBe(10)
    expect(row['教师课后延时补贴（元/年）']).toBe(4000)

    const missing = getAnnualReportRowMissingFields(row)
    expect(missing).toContain('民族')
    expect(missing).toContain('学历')
    expect(missing).toContain('执行基本工资对应岗位聘用起始时间')

    // 模拟用户手动补充空缺项并保存清理
    const sanitized = sanitizeAnnualReportRows([
      {
        ...row,
        民族: '汉',
        学历: '本科',
        执行基本工资对应岗位聘用起始时间: '2024.09'
      }
    ])
    expect(sanitized[0]['民族']).toBe('汉族')
    expect(sanitized[0]['学历']).toBe('大学本科')
    expect(sanitized[0]['执行基本工资对应岗位聘用起始时间']).toBe('202409')
    expect(getAnnualReportRowMissingFields(sanitized[0])).toEqual([])
  })

  it('4. 解析上年官方 75 列 8-sheet 年报、自动递增工龄/非零乡镇年限、并完成 42 列与官方 75 列回填导出', async () => {
    const templatePath = makeTempXlsxPath('official-2025-template')
    await createSyntheticOfficial75Workbook(templatePath, 2025)

    // 通过 XLSX 解析上年官方 75 列工作簿
    const rawWb = XLSX.read(fs.readFileSync(templatePath), { type: 'buffer', cellDates: false })
    const parsedPrev = parsePreviousAnnualReportSheets(
      rawWb.SheetNames.map((name) => ({
        name,
        aoa: XLSX.utils.sheet_to_json<unknown[]>(rawWb.Sheets[name], { header: 1, defval: '', raw: true })
      })),
      path.basename(templatePath)
    )
    expect(parsedPrev.format).toBe('official75')
    expect(parsedPrev.detectedYear).toBe(2025)
    expect(parsedPrev.peopleCount).toBe(2)

    const basePeople: AnnualReportBasePerson[] = [
      {
        name: '测试甲',
        idCard: '321322198506151011',
        departmentSequence: 1,
        postWage: 3610, // 晋升专技六级
        gradeWage: 2187, // 晋升 25 级
        postAllowance: 1800,
        livingAllowance: 1400,
        teachingAllowance: 10,
        townshipAllowance: 680,
        housingFund: 1100,
        housingSubsidy: 450,
        transportAllowance: 0,
        officialCarAllowance: 0
      },
      {
        name: '测试乙',
        idCard: '321322199203082022',
        departmentSequence: 2,
        postWage: 2420,
        gradeWage: 1294, // 晋升 16 级
        postAllowance: 1500,
        livingAllowance: 1200,
        teachingAllowance: 5,
        townshipAllowance: 0,
        housingFund: 900,
        housingSubsidy: 350,
        transportAllowance: 0,
        officialCarAllowance: 0
      }
    ]

    const built = buildPayrollAnnualReportRows({
      year: 2026,
      basePeople,
      totalPerformance: 50000,
      totalHeadTeacher: 4000,
      totalOvertime: 6000,
      defaultCompulsoryEdu: '是',
      defaultRaiseTen: '否',
      defaultRuralAllowance: 0,
      previousReport: parsedPrev,
      briefRecords: [
        {
          name: '测试甲',
          rank: '专业技术六级',
          workStartYm: '2008-09',
          appointmentYm: '2026-01',
          levelGrade: '25级',
          postWage: 3610,
          gradeWage: 2187
        }
      ],
      rng: () => 0.42
    })

    expect(built.inheritedCount).toBe(2)
    expect(built.rowsWithMissingFields).toBe(0)

    const p1 = built.rows[0]
    expect(p1['民族']).toBe('汉族')
    expect(p1['学历']).toBe('大学本科')
    expect(p1['工龄（年）']).toBe(19) // 18 + 1
    expect(p1['乡镇工作年限（年）']).toBe(13) // 12 + 1
    expect(p1['执行基本工资对应岗位']).toBe('专技六级')
    expect(p1['执行基本工资对应岗位聘用起始时间']).toBe('202601') // 岗位变动时取简表最新任职时间
    expect(p1['薪级（含浮动薪级和浮动改固定薪级）']).toBe(25)
    expect(p1['备注']).toBe('骨干教师')

    const p2 = built.rows[1]
    expect(p2['民族']).toBe('回族')
    expect(p2['学历']).toBe('硕士研究生')
    expect(p2['工龄（年）']).toBe(11) // 10 + 1
    expect(p2['乡镇工作年限（年）']).toBe(0) // 原为 0 且无乡镇补贴，保持 0
    expect(p2['薪级（含浮动薪级和浮动改固定薪级）']).toBe(16)

    // 导出 42 列标准表并读回核验
    const out42Path = makeTempXlsxPath('annual-42-out')
    await writeStandard42AnnualReportWorkbook(out42Path, 2026, built.rows)
    const wb42 = new ExcelJS.Workbook()
    await wb42.xlsx.load(fs.readFileSync(out42Path) as never)
    const sheet42 = wb42.getWorksheet('2026年工资年报')
    expect(Boolean(sheet42)).toBe(true)
    expect(sheet42!.getCell(1, 24).value).toBe('是否属于护士或教师（基本工资提高10%）')
    expect(sheet42!.getCell(2, 3).value).toBe('321322198506151011')
    expect(sheet42!.getCell(2, 3).numFmt).toBe('@')

    // 导出官方 75 列 8-sheet 回填表并读回核验
    const out75Path = makeTempXlsxPath('annual-75-out')
    const exportWarnings = await writeOfficial75AnnualReportWorkbook(templatePath, out75Path, 2026, built.rows)
    expect(exportWarnings).toEqual([])

    const wb75 = new ExcelJS.Workbook()
    await wb75.xlsx.load(fs.readFileSync(out75Path) as never)
    expect(wb75.worksheets.map((s) => s.name)).toHaveLength(8)
    const outInfo = wb75.getWorksheet('事业单位信息表')!
    expect(outInfo.getCell(6, 24).value).toBe(2)
    const outStaff = wb75.getWorksheet('事业单位工作人员信息表')!
    expect(outStaff.getCell(4, 32).value).toBe('2026年度奖励性')
    expect(outStaff.getCell(7, 2).value).toBe('测试甲')
    expect(outStaff.getCell(7, 3).value).toBe('321322198506151011')
    expect(outStaff.getCell(7, 20).value).toBe('专技六级')
    expect(outStaff.getCell(7, 22).value).toBe(25)
    expect(outStaff.getCell(7, 35).value).toBe('教龄津贴')
    expect(outStaff.getCell(7, 36).value).toBe(10)
    expect(outStaff.getCell(7, 57).value).toBe(0)
    expect(outStaff.getCell(8, 2).value).toBe('测试乙')
    expect(outStaff.getCell(8, 15).value).toBe(0)
  })
})
