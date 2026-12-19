import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import ExcelJS from 'exceljs'
import * as XLSX from 'xlsx'
import { afterEach, describe, expect, it, vi } from 'vitest'

const outputDir = fs.mkdtempSync(path.join(os.tmpdir(), 'perf-seq-'))

vi.mock('../../src/main/config/paths', () => ({
  getDataOutputPath: () => outputDir,
  getUniqueDataOutputPath: (fileName: string) => {
    const parsed = path.parse(fileName)
    let candidate = path.join(outputDir, fileName)
    let index = 2
    while (fs.existsSync(candidate)) {
      candidate = path.join(outputDir, `${parsed.name}(${index})${parsed.ext}`)
      index += 1
    }
    return candidate
  }
}))

const { generatePerformancePayroll, generatePerformancePayrollAsync } = await import(
  '../../src/main/services/performancePayroll'
)

type Person = {
  name: string
  idCard: string
  jobSalary: number
  salaryLevel: number
  postAllowance: number
  livingAllowance: number
  departmentSequence?: number
}

function dataset(year: number, month: number, people: Person[]) {
  return {
    year,
    month,
    agencyId: '',
    agencyName: '测试单位',
    agencyCode: '',
    saltypeId: '',
    saltypeName: '事业',
    salbatchId: '',
    salbatchName: '',
    people,
    sourceRecordCount: people.length,
    warnings: []
  } as never
}

function readSheet(filePath: string, sheetIndex = 0): Array<Array<string | number>> {
  const workbook = XLSX.read(fs.readFileSync(filePath), { type: 'buffer' })
  return XLSX.utils.sheet_to_json(workbook.Sheets[workbook.SheetNames[sheetIndex]], {
    header: 1,
    defval: ''
  })
}

afterEach(() => {
  vi.useRealTimers()
  for (const file of fs.readdirSync(outputDir)) fs.unlinkSync(path.join(outputDir, file))
})

describe('绩效工资表序号与基础口径', () => {
  it('同一时刻重复生成不会覆盖上一份文件', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-08-16T12:00:00.000Z'))
    const first = dataset(2026, 1, [
      { name: '甲', idCard: '320000199001010011', jobSalary: 2000, salaryLevel: 1000, postAllowance: 300, livingAllowance: 200, departmentSequence: 1 }
    ])
    const second = dataset(2026, 7, [
      { name: '甲', idCard: '320000199001010011', jobSalary: 2000, salaryLevel: 1000, postAllowance: 300, livingAllowance: 200, departmentSequence: 1 }
    ])

    const original = generatePerformancePayroll({ unitName: '测试单位', first, second })
    const repeated = generatePerformancePayroll({ unitName: '测试单位', first, second })

    expect(repeated.filePath).not.toBe(original.filePath)
    expect(path.basename(repeated.filePath)).toMatch(/\(2\)\.xlsx$/)
    expect(fs.existsSync(original.filePath)).toBe(true)
    expect(fs.existsSync(repeated.filePath)).toBe(true)
  })

  it('序号取历史工资信息表的部门内序号且含末行合计，无晋级时基本工资取前月、津贴补贴取后月', () => {
    const first = dataset(2026, 1, [
      { name: '甲', idCard: '320000199001010011', jobSalary: 2000, salaryLevel: 1000, postAllowance: 300, livingAllowance: 200, departmentSequence: 7 },
      { name: '乙', idCard: '320000199001010022', jobSalary: 2100, salaryLevel: 1100, postAllowance: 300, livingAllowance: 200, departmentSequence: 12 }
    ])
    const second = dataset(2026, 12, [
      // 甲仅调薪级/津贴，岗位工资不变：基本工资仍取前月(2000/1000)，津贴补贴取后月(390/250)
      { name: '甲', idCard: '320000199001010011', jobSalary: 2000, salaryLevel: 1120, postAllowance: 390, livingAllowance: 250, departmentSequence: 7 },
      { name: '乙', idCard: '320000199001010022', jobSalary: 2100, salaryLevel: 1100, postAllowance: 300, livingAllowance: 200, departmentSequence: 12 }
    ])

    const result = generatePerformancePayroll({ unitName: '测试单位', first, second })
    const workbook = XLSX.read(fs.readFileSync(result.filePath), { type: 'buffer', cellFormula: true })
    expect(workbook.SheetNames).toEqual(['绩效工资', '核对差异与提醒'])
    const ws = workbook.Sheets['绩效工资']
    const sheet = readSheet(result.filePath)

    expect(sheet[0][0]).toBe('序号')
    expect(sheet[0][1]).toBe('姓名')
    // 不是 1、2 重新编号，原样带出 7、12，末尾为合计行
    expect(sheet.slice(1).map((row) => [row[0], row[1]])).toEqual([
      [7, '甲'],
      [12, '乙'],
      ['合计', '2人']
    ])
    // 验证甲：基本工资取前月 2000/1000，津贴补贴取后月 390/250
    expect(sheet[1][3]).toBe(2000)
    expect(sheet[1][4]).toBe(1000)
    expect(sheet[1][6]).toBe(390)
    expect(sheet[1][7]).toBe(250)
    // 验证原生公式
    expect(ws['F2'].f).toBe('IF(K2="","",ROUNDUP((D2+E2)/12*K2,0))')
    expect(ws['J2'].f).toBe('SUM(G2:I2)')
    expect(ws['L2'].f).toBe('IF(K2="","",ROUND(J2*K2,2))')
    expect(ws['F4'].f).toBe('SUM(F2:F3)')
    expect(ws['L4'].f).toBe('SUM(L2:L3)')
  })

  it('新进人员基本工资填 0、默认 4 个月、按所在月序号输出，缺序号时留空', () => {
    const first = dataset(2026, 1, [
      { name: '甲', idCard: '320000199001010011', jobSalary: 2000, salaryLevel: 1000, postAllowance: 300, livingAllowance: 200, departmentSequence: 3 }
    ])
    const second = dataset(2026, 12, [
      { name: '甲', idCard: '320000199001010011', jobSalary: 2000, salaryLevel: 1000, postAllowance: 300, livingAllowance: 200, departmentSequence: 3 },
      { name: '丙', idCard: '320000199001010033', jobSalary: 2200, salaryLevel: 1200, postAllowance: 300, livingAllowance: 200, departmentSequence: 21 },
      { name: '丁', idCard: '320000199001010044', jobSalary: 2300, salaryLevel: 1300, postAllowance: 300, livingAllowance: 200 }
    ])

    const result = generatePerformancePayroll({ unitName: '测试单位', first, second })
    const dataRows = readSheet(result.filePath).slice(1, -1)

    expect(dataRows.map((row) => [row[0], row[1], row[3], row[10], row[12]])).toEqual([
      [3, '甲', 2000, 12, ''],
      [21, '丙', 0, 4, '新进/调入'],
      ['', '丁', 0, 4, '新进/调入']
    ])
  })

  it('未关联简表时晋级人员拆为 PROMO_1 + PROMO_2 两行，第二行基本工资留空且首行小计公式合并两段月数', () => {
    const first = dataset(2026, 1, [
      { name: '甲', idCard: '320000199001010011', jobSalary: 2000, salaryLevel: 1000, postAllowance: 300, livingAllowance: 200, departmentSequence: 5 }
    ])
    const second = dataset(2026, 12, [
      { name: '甲', idCard: '320000199001010011', jobSalary: 2400, salaryLevel: 1000, postAllowance: 380, livingAllowance: 200, departmentSequence: 6 }
    ])

    const result = generatePerformancePayroll({ unitName: '测试单位', first, second })
    const workbook = XLSX.read(fs.readFileSync(result.filePath), { type: 'buffer', cellFormula: true })
    const ws = workbook.Sheets['绩效工资']
    const dataRows = readSheet(result.filePath).slice(1, -1)

    expect(dataRows).toHaveLength(2)
    expect(dataRows[0][0]).toBe(5)
    expect(dataRows[0][3]).toBe(2000)
    expect(dataRows[1][0]).toBe('')
    expect(dataRows[1][3]).toBe('')
    expect(dataRows[1][6]).toBe(380)
    expect(ws['F2'].f).toBe('IF(AND(K2="",K3=""),"",ROUNDUP((D2+E2)/12*(N(K2)+N(K3)),0))')
    expect(ws['F3']).toBeUndefined()
  })

  it('联动《工资简表》按任职时间自动算年中晋级分段月数、次年执行与年初前生效，并写入核对差异页', () => {
    const first = dataset(2025, 12, [
      { name: '年中晋级甲', idCard: 'ID-1', jobSalary: 2400, salaryLevel: 1200, postAllowance: 882, livingAllowance: 985, departmentSequence: 1 },
      { name: '次年执行乙', idCard: 'ID-2', jobSalary: 2400, salaryLevel: 1200, postAllowance: 882, livingAllowance: 985, departmentSequence: 2 },
      { name: '年初生效丙', idCard: 'ID-3', jobSalary: 2400, salaryLevel: 1200, postAllowance: 882, livingAllowance: 985, departmentSequence: 3 }
    ])
    const second = dataset(2026, 12, [
      { name: '年中晋级甲', idCard: 'ID-1', jobSalary: 2600, salaryLevel: 1200, postAllowance: 972, livingAllowance: 985, departmentSequence: 1 },
      { name: '次年执行乙', idCard: 'ID-2', jobSalary: 2600, salaryLevel: 1200, postAllowance: 972, livingAllowance: 985, departmentSequence: 2 },
      { name: '年初生效丙', idCard: 'ID-3', jobSalary: 2600, salaryLevel: 1200, postAllowance: 972, livingAllowance: 985, departmentSequence: 3 }
    ])

    const result = generatePerformancePayroll({
      unitName: '测试单位',
      first,
      second,
      targetYear: 2026,
      briefRecords: [
        { rowNumber: 1, personCode: '01', name: '年中晋级甲', workStartYm: '2016-09', appointmentYm: '2026-04', amounts: { 岗位工资: 2600, 薪级工资: 1200, 岗位津贴: 972, 生活补贴: 985 } },
        { rowNumber: 2, personCode: '02', name: '次年执行乙', workStartYm: '2016-09', appointmentYm: '2026-12', amounts: { 岗位工资: 2600, 薪级工资: 1200, 岗位津贴: 972, 生活补贴: 985 } },
        { rowNumber: 3, personCode: '03', name: '年初生效丙', workStartYm: '2016-09', appointmentYm: '2025-12', amounts: { 岗位工资: 2600, 薪级工资: 1200, 岗位津贴: 972, 生活补贴: 985 } }
      ]
    })

    expect(result.usedBrief).toBe(true)
    expect(result.changedCount).toBe(1)
    expect(result.normalCount).toBe(2)

    const dataRows = readSheet(result.filePath).slice(1, -1)
    expect(dataRows).toHaveLength(4) // 甲2行 + 乙1行 + 丙1行
    // 甲：2026-04 任职 → 5 月起新标准 → 1-4 月(4个月)原标准 882 + 5-12 月(8个月)新标准 972
    expect(dataRows[0][1]).toBe('年中晋级甲')
    expect(dataRows[0][6]).toBe(882)
    expect(dataRows[0][10]).toBe(4)
    expect(dataRows[0][5]).toBe(3600) // (2400+1200)/12 * (4+8) = 3600
    expect(dataRows[1][1]).toBe('')
    expect(dataRows[1][6]).toBe(972)
    expect(dataRows[1][10]).toBe(8)
    // 乙：2026-12 任职 → 2027-01 执行，本年按原标准 882 发满 12 月
    expect(dataRows[2][1]).toBe('次年执行乙')
    expect(dataRows[2][6]).toBe(882)
    expect(dataRows[2][10]).toBe(12)
    expect(String(dataRows[2][12])).toContain('次月(2027-01)起执行新标准')
    // 丙：2025-12 任职 → 2026-01 起执行，本年按新标准 972 发满 12 月
    expect(dataRows[3][1]).toBe('年初生效丙')
    expect(dataRows[3][6]).toBe(972)
    expect(dataRows[3][10]).toBe(12)

    const diffRows = readSheet(result.filePath, 1).slice(1)
    expect(diffRows.map((r) => [r[0], r[1]])).toEqual([
      ['过渡表-年中晋级', '年中晋级甲'],
      ['过渡表-次年执行', '次年执行乙']
    ])
  })

  it('支持套用官方《奖励性绩效工资计算过渡表》.xlsx 模板，保留样表与底部签字并填入动态公式', async () => {
    const tplPath = path.join(outputDir, '官方过渡表模板.xlsx')
    const tplWb = new ExcelJS.Workbook()
    const sampleWs = tplWb.addWorksheet('样表')
    sampleWs.getCell('A1').value = '样表保留测试'

    const ws = tplWb.addWorksheet('过渡表')
    ws.getCell('A1').value = '2026年度奖励性绩效工资计算过渡表'
    ws.getCell('A2').value = '单位（盖章）：'
    ws.getRow(4).values = [
      '序号', '姓名', '岗位工资', '薪级工资', '小计', '岗位津贴', '生活补贴',
      '农村学校教师补贴', '月标准小计', '计发月份', '全年金额', '', '', '', '', '备注'
    ]
    ws.getRow(5).values = ['', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '']
    ws.getRow(6).values = ['合计', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '']
    ws.getRow(7).values = ['单位负责人：        审核人：        制表人：']
    fs.writeFileSync(tplPath, Buffer.from((await tplWb.xlsx.writeBuffer()) as ArrayBuffer))

    const first = dataset(2025, 12, [
      { name: '甲', idCard: 'ID-1', jobSalary: 2400, salaryLevel: 1200, postAllowance: 882, livingAllowance: 985, departmentSequence: 1 },
      { name: '乙', idCard: 'ID-2', jobSalary: 2400, salaryLevel: 1200, postAllowance: 882, livingAllowance: 985, departmentSequence: 2 }
    ])
    const second = dataset(2026, 12, [
      { name: '甲', idCard: 'ID-1', jobSalary: 2600, salaryLevel: 1200, postAllowance: 972, livingAllowance: 985, departmentSequence: 1 },
      { name: '乙', idCard: 'ID-2', jobSalary: 2400, salaryLevel: 1200, postAllowance: 920, livingAllowance: 985, departmentSequence: 2 }
    ])

    const res = await generatePerformancePayrollAsync({
      unitName: '测试中学',
      first,
      second,
      templatePath: tplPath,
      targetYear: 2026,
      briefRecords: [
        { rowNumber: 1, personCode: '01', name: '甲', workStartYm: '2016-09', appointmentYm: '2026-06', amounts: { 岗位工资: 2600, 薪级工资: 1200, 岗位津贴: 972, 生活补贴: 985 } },
        { rowNumber: 2, personCode: '02', name: '乙', workStartYm: '2016-09', appointmentYm: '2024-01', amounts: { 岗位工资: 2400, 薪级工资: 1200, 岗位津贴: 920, 生活补贴: 985 } }
      ]
    })

    expect(res.usedTemplate).toBe(true)
    const outWb = new ExcelJS.Workbook()
    await outWb.xlsx.load(fs.readFileSync(res.filePath) as never)
    expect(outWb.getWorksheet('样表')?.getCell('A1').value).toBe('样表保留测试')
    expect(Boolean(outWb.getWorksheet('核对差异与提醒'))).toBe(true)

    const outWs = outWb.getWorksheet('过渡表')!
    expect(outWs.getCell('A2').value).toBe('单位（盖章）：测试中学')
    // 3 数据行（甲2行 + 乙1行）位于第 5、6、7 行，合计行顺延至第 8 行，签字栏顺延至第 9 行
    expect(outWs.getCell('B5').value).toBe('甲')
    expect(outWs.getCell('J5').value).toBe(6)
    expect(outWs.getCell('J6').value).toBe(6)
    expect((outWs.getCell('E5').value as { formula?: string }).formula).toBe(
      'IF(AND(J5="",J6=""),"",ROUNDUP((C5+D5)/12*(N(J5)+N(J6)),0))'
    )
    // 年中晋级两行自动合并 A 列序号与 P 列备注（对齐官方样表）
    expect(outWs.getCell('A6').isMerged).toBe(true)
    expect(outWs.getCell('A6').master.address).toBe('A5')
    expect(outWs.getCell('P6').isMerged).toBe(true)
    expect(outWs.getCell('P6').master.address).toBe('P5')
    expect(outWs.getCell('B7').value).toBe('乙')
    expect(outWs.getCell('F7').value).toBe(920)
    expect(outWs.getCell('A8').value).toBe('合计')
    expect((outWs.getCell('E8').value as { formula?: string }).formula).toBe('SUM(E5:E7)')
    expect((outWs.getCell('K8').value as { formula?: string }).formula).toBe('SUM(K5:K7)')
    expect(String(outWs.getCell('A9').value)).toContain('单位负责人')
  })

  it('后月缺失时按身份证查询人事状态，分别标注退休、调出和缺失', () => {
    const first = dataset(2026, 1, [
      { name: '退休人员', idCard: '320000199001010011', jobSalary: 2000, salaryLevel: 1000, postAllowance: 300, livingAllowance: 200, departmentSequence: 1 },
      { name: '调出人员', idCard: '320000199001010022', jobSalary: 2100, salaryLevel: 1100, postAllowance: 300, livingAllowance: 200, departmentSequence: 2 },
      { name: '未查到人员', idCard: '320000199001010033', jobSalary: 2200, salaryLevel: 1200, postAllowance: 300, livingAllowance: 200, departmentSequence: 3 }
    ])
    const second = dataset(2026, 7, [])
    const personnelStatusByIdCard = new Map([
      ['320000199001010011', '退休'],
      ['320000199001010022', '调出']
    ])

    const result = generatePerformancePayroll(
      { unitName: '测试单位', first, second },
      { personnelStatusByIdCard }
    )
    const rows = readSheet(result.filePath).slice(1, -1)

    expect(rows.map((row) => [row[1], row[12]])).toEqual([
      ['退休人员', '退休'],
      ['调出人员', '调出'],
      ['未查到人员', '缺失']
    ])
  })

  it('生成结果按序号从小到大排序，空序号排在最后', () => {
    const first = dataset(2026, 1, [
      { name: '十二号', idCard: '320000199001010012', jobSalary: 2000, salaryLevel: 1000, postAllowance: 300, livingAllowance: 200, departmentSequence: 12 },
      { name: '无序号', idCard: '320000199001010099', jobSalary: 2000, salaryLevel: 1000, postAllowance: 300, livingAllowance: 200 },
      { name: '二号', idCard: '320000199001010002', jobSalary: 2000, salaryLevel: 1000, postAllowance: 300, livingAllowance: 200, departmentSequence: 2 }
    ])
    const second = dataset(2026, 7, [
      { name: '十二号', idCard: '320000199001010012', jobSalary: 2000, salaryLevel: 1000, postAllowance: 300, livingAllowance: 200, departmentSequence: 12 },
      { name: '无序号', idCard: '320000199001010099', jobSalary: 2000, salaryLevel: 1000, postAllowance: 300, livingAllowance: 200 },
      { name: '二号', idCard: '320000199001010002', jobSalary: 2000, salaryLevel: 1000, postAllowance: 300, livingAllowance: 200, departmentSequence: 2 }
    ])

    const result = generatePerformancePayroll({ unitName: '测试单位', first, second })
    const rows = readSheet(result.filePath).slice(1, -1)

    expect(rows.map((row) => [row[0], row[1]])).toEqual([
      [2, '二号'],
      [12, '十二号'],
      ['', '无序号']
    ])
  })
})
