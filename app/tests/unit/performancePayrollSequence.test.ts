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

const { generatePerformancePayroll, generatePerformancePayrollAsync, payrollSourceGuard } = await import(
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
  it('异步生成时来源变化，拒绝落盘，原文件不动', async () => {
    let version = 'unit-a,2025'
    const file = path.join(outputDir, 'brief.xlsx')
    fs.writeFileSync(file, 'v1')
    const check = payrollSourceGuard(() => version, [file])
    check()
    const people = [{ name: '模拟', idCard: '320000199001010011', jobSalary: 2000, salaryLevel: 1000, postAllowance: 300, livingAllowance: 200 }]
    const task = generatePerformancePayrollAsync({
      unitName: '模拟', first: dataset(2025, 12, people), second: dataset(2026, 12, people)
    }, { checkSources: check })
    version = 'unit-b,2026'
    await expect(task).rejects.toThrow('来源发生变化')
    expect(fs.readdirSync(outputDir)).toEqual(['brief.xlsx'])
    const checkFile = payrollSourceGuard(() => version, [file])
    fs.renameSync(file, file + '.old')
    fs.writeFileSync(file, 'v2')
    expect(checkFile).toThrow('来源发生变化')
  })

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
    // 乙：2026-12 任职 → 2027-01 执行，本年按原标准 882 发满 12 月，主表不写备注
    expect(dataRows[2][1]).toBe('次年执行乙')
    expect(dataRows[2][6]).toBe(882)
    expect(dataRows[2][10]).toBe(12)
    expect(String(dataRows[2][12] ?? '')).toBe('')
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

  it('不选外部模板时默认直出 16 列官方过渡表，按简表顺序排、按人连续编号，并区分档案起薪年月与简表任职时间', async () => {
    // 历史工资表全员 departmentSequence = 1，顺序与简表相反
    const first = dataset(2025, 12, [
      { name: '周东舰', idCard: '321322198701221823', jobSalary: 2404, salaryLevel: 1667, postAllowance: 972, livingAllowance: 985, departmentSequence: 1 },
      { name: '彭竹林', idCard: '321322198902103049', jobSalary: 2651, salaryLevel: 1764, postAllowance: 1024, livingAllowance: 985, departmentSequence: 1 }
    ])
    const second = dataset(2026, 12, [
      { name: '周东舰', idCard: '321322198701221823', jobSalary: 2651, salaryLevel: 1764, postAllowance: 1024, livingAllowance: 985, departmentSequence: 1 },
      { name: '彭竹林', idCard: '321322198902103049', jobSalary: 3333, salaryLevel: 1866, postAllowance: 1130, livingAllowance: 985, departmentSequence: 1 },
      { name: '丙新进', idCard: '321322200309010011', jobSalary: 2118, salaryLevel: 656, postAllowance: 578, livingAllowance: 985, departmentSequence: 1 },
      { name: '梁调入', idCard: '320823197808173102', jobSalary: 3586, salaryLevel: 2173, postAllowance: 1189, livingAllowance: 985, departmentSequence: 1 }
    ])

    const result = await generatePerformancePayrollAsync({
      unitName: '沭阳塘沟高级中学',
      first,
      second,
      targetYear: 2026,
      briefRecords: [
        // 简表第 1 人：彭竹林（档案起薪年月 2026-01 -> 当月执行，应全年 12 个月 1130，不拆 1+11）
        {
          rowNumber: 1,
          personCode: '0044',
          name: '彭竹林',
          workStartYm: '2010-12',
          appointmentYm: '2026-01',
          appointmentIsEffectiveYm: true,
          amounts: { 岗位工资: 3333, 薪级工资: 1866, 岗位津贴: 1130, 生活补贴: 985 }
        },
        // 简表第 2 人：周东舰（简表任职时间 2026-02 -> 次月 2026-03 执行，应拆 2 个月 972 + 10 个月 1024）
        {
          rowNumber: 2,
          personCode: '0008',
          name: '周东舰',
          workStartYm: '2011-12',
          appointmentYm: '2026-02',
          amounts: { 岗位工资: 2651, 薪级工资: 1764, 岗位津贴: 1024, 生活补贴: 985 }
        },
        // 简表第 3 人：丙新进（2026-09 参加工作 -> 4 个月，样表同款备注）
        {
          rowNumber: 3,
          personCode: '0268',
          name: '丙新进',
          workStartYm: '2026-09',
          appointmentYm: '',
          amounts: { 岗位工资: 2118, 薪级工资: 656, 岗位津贴: 578, 生活补贴: 985 }
        }
      ]
    })

    const outWb = new ExcelJS.Workbook()
    await outWb.xlsx.readFile(result.filePath)
    const ws = outWb.getWorksheet('奖励性绩效工资过渡表')!
    expect(ws).toBeTruthy()
    expect(outWb.getWorksheet('核对差异与提醒')).toBeTruthy()
    expect(ws.getCell('A1').value).toBe('附件1')
    expect(ws.getCell('A2').value).toBe('沭阳县中小学2026年度奖励性绩效工资计算过渡表')
    expect(ws.getCell('A3').value).toBe('单位（盖章）：沭阳塘沟高级中学')

    // 顺序按简表：第 6 行 彭竹林(序号1, 全年12月1130)；第 7~8 行 周东舰(序号2, 合并A7:A8/P7:P8, 2月972 + 10月1024)；第 9 行 丙新进(序号3, 不跳号!)；第 10 行 梁调入(序号4, 疑似调入)
    expect(ws.getCell('A6').value).toBe(1)
    expect(ws.getCell('B6').value).toBe('彭竹林')
    expect(ws.getCell('F6').value).toBe(1130)
    expect(ws.getCell('J6').value).toBe(12)

    expect(ws.getCell('A7').value).toBe(2)
    expect(ws.getCell('B7').value).toBe('周东舰')
    expect(ws.getCell('F7').value).toBe(972)
    expect(ws.getCell('J7').value).toBe(2)
    expect(ws.getCell('F8').value).toBe(1024)
    expect(ws.getCell('J8').value).toBe(10)
    expect(ws.getCell('A8').isMerged).toBe(true)
    expect(ws.getCell('A8').master.address).toBe('A7')
    expect(ws.getCell('P8').isMerged).toBe(true)
    expect(ws.getCell('P8').master.address).toBe('P7')

    expect(ws.getCell('A9').value).toBe(3)
    expect(ws.getCell('B9').value).toBe('丙新进')
    expect(ws.getCell('J9').value).toBe(4)
    expect(String(ws.getCell('P9').value)).toContain('2026.9新参加工作人员')

    expect(ws.getCell('A10').value).toBe(4)
    expect(ws.getCell('B10').value).toBe('梁调入')
    expect(String(ws.getCell('P10').value)).toContain('疑似调入')

    // 合计行在第 11 行，签字栏在第 12 行，7 条说明在第 13 行
    expect(ws.getCell('B11').value).toBe('合计')
    expect((ws.getCell('E11').value as { formula?: string }).formula).toBe('SUM(E6:E10)')
    expect((ws.getCell('K11').value as { formula?: string }).formula).toBe('SUM(K6:K10)')
    expect(ws.getCell('A12').value).toBe('单位主要负责人签字：')
    expect(String(ws.getCell('A13').value)).toContain('1.此表一式两份（见分进元）')
  })

  it('有年度历史工资时自动填入退休/调出/辞职人员计发月份，并按女55/男60岁以上默认标注退休', () => {
    const first = dataset(2025, 12, [
      // 女，1971年生（2026年满55岁）→ 默认判定退休
      { name: '王女退', idCard: '321322197103150022', jobSalary: 2404, salaryLevel: 1500, postAllowance: 882, livingAllowance: 985, departmentSequence: 1 },
      // 男，1966年生（2026年满60岁）→ 默认判定退休
      { name: '张男退', idCard: '321322196605200011', jobSalary: 2651, salaryLevel: 1800, postAllowance: 1024, livingAllowance: 985, departmentSequence: 2 },
      // 女，1992年生（34岁）→ 判定调出/辞职
      { name: '李调出', idCard: '321322199208100024', jobSalary: 2145, salaryLevel: 1028, postAllowance: 814, livingAllowance: 985, departmentSequence: 3 },
      // 男，1965年生（61岁），2026年全年未发过工资 → 0个月 + 退休（2026年未在岗）
      { name: '赵早退', idCard: '321322196511010013', jobSalary: 2651, salaryLevel: 1800, postAllowance: 1024, livingAllowance: 985, departmentSequence: 4 }
    ])
    const second = dataset(2026, 12, [])
    const historyMonthsByIdCard = new Map<string, number[]>([
      ['321322197103150022', [1, 2, 3, 4, 5, 6, 7]],
      ['321322196605200011', [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]],
      ['321322199208100024', [1, 2, 3, 4, 5, 6, 7, 8]]
    ])
    const availableYearMonths = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]

    const result = generatePerformancePayroll(
      { unitName: '测试中学', first, second, targetYear: 2026 },
      { historyMonthsByIdCard, availableYearMonths }
    )
    const rows = readSheet(result.filePath).slice(1, -1)

    expect(rows.map((row) => [row[1], row[10], row[12]])).toEqual([
      ['王女退', 7, '退休（1-7月在岗）'],
      ['张男退', 10, '退休（1-10月在岗）'],
      ['李调出', 8, '调出/辞职（1-8月在岗）'],
      ['赵早退', 0, '退休（2026年未在岗）']
    ])
  })

  it('新入职见习人员(岗位津贴578)即使11月起发工资，计发月份仍默认按4个月(9-12月)计算，不降为2个月', () => {
    const first = dataset(2025, 12, [])
    const second = dataset(2026, 12, [
      { name: '纪扬', idCard: '321322200309010011', jobSalary: 2398, salaryLevel: 0, postAllowance: 578, livingAllowance: 985, departmentSequence: 1 },
      { name: '梁调入', idCard: '320823197808173102', jobSalary: 3586, salaryLevel: 2173, postAllowance: 1189, livingAllowance: 985, departmentSequence: 2 }
    ])
    const historyMonthsByIdCard = new Map<string, number[]>([
      ['321322200309010011', [11, 12]],
      ['320823197808173102', [10, 11, 12]]
    ])

    const result = generatePerformancePayroll(
      { unitName: '测试中学', first, second, targetYear: 2026 },
      { historyMonthsByIdCard, availableYearMonths: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] }
    )
    const rows = readSheet(result.filePath).slice(1, -1)

    expect(rows.map((row) => [row[1], row[10]])).toEqual([
      ['纪扬', 4],
      ['梁调入', 3]
    ])
  })

  it('1月满整十年/薪级先带涨岗位津贴、年中职称再涨津贴时，段一自动取1月涨后标准(如972)，不影响普通年中晋级人员', () => {
    const first = dataset(2025, 12, [
      { name: '周东舰', idCard: '321322198701221823', jobSalary: 2404, salaryLevel: 1570, postAllowance: 882, livingAllowance: 985, departmentSequence: 8 },
      { name: '赵丽', idCard: '321322198805101824', jobSalary: 2404, salaryLevel: 1106, postAllowance: 882, livingAllowance: 985, departmentSequence: 52 }
    ])
    const second = dataset(2026, 12, [
      { name: '周东舰', idCard: '321322198701221823', jobSalary: 2651, salaryLevel: 1764, postAllowance: 1024, livingAllowance: 985, departmentSequence: 8 },
      { name: '赵丽', idCard: '321322198805101824', jobSalary: 2651, salaryLevel: 1196, postAllowance: 934, livingAllowance: 985, departmentSequence: 52 }
    ])

    const result = generatePerformancePayroll({
      unitName: '测试中学',
      first,
      second,
      targetYear: 2026,
      briefRecords: [
        {
          rowNumber: 8,
          personCode: '0008',
          name: '周东舰',
          workStartYm: '2011-12',
          appointmentYm: '2026-03',
          appointmentIsEffectiveYm: true,
          prePromotionPostAllowance: 972,
          janPostAllowance: 972,
          amounts: { 岗位工资: 2651, 薪级工资: 1764, 岗位津贴: 1024, 生活补贴: 985 }
        },
        {
          rowNumber: 52,
          personCode: '0052',
          name: '赵丽',
          workStartYm: '2014-09',
          appointmentYm: '2026-03',
          appointmentIsEffectiveYm: true,
          prePromotionPostAllowance: 882,
          janPostAllowance: 882,
          amounts: { 岗位工资: 2651, 薪级工资: 1196, 岗位津贴: 934, 生活补贴: 985 }
        }
      ]
    })
    const rows = readSheet(result.filePath).slice(1, -1)

    expect(rows.map((row) => [row[1], row[6], row[10]])).toEqual([
      ['周东舰', 972, 2],
      ['', 1024, 10],
      ['赵丽', 882, 2],
      ['', 934, 10]
    ])
    // 校验备注含专技等级格式
    expect(rows[0][12]).toBe('2026.03由专技10级晋升为专技9级，基础性绩效1-2月填专技10级标准，3-12月填专技9级标准')
    expect(rows[2][12]).toBe('2026.03由专技10级晋升为专技9级，基础性绩效1-2月填专技10级标准，3-12月填专技9级标准')
  })

  it('次年执行(如2027-01起薪)主表不写备注，年中晋级按专技等级输出规范备注', () => {
    const first = dataset(2025, 12, [
      { name: '沈少峰', idCard: '321322198501010011', jobSalary: 3333, salaryLevel: 1800, postAllowance: 1024, livingAllowance: 985, departmentSequence: 1 },
      { name: '许堂娥', idCard: '321322199108291825', jobSalary: 2404, salaryLevel: 1028, postAllowance: 882, livingAllowance: 985, departmentSequence: 2 }
    ])
    const second = dataset(2026, 12, [
      { name: '沈少峰', idCard: '321322198501010011', jobSalary: 3586, salaryLevel: 1900, postAllowance: 1076, livingAllowance: 985, departmentSequence: 1 },
      { name: '许堂娥', idCard: '321322199108291825', jobSalary: 2651, salaryLevel: 1106, postAllowance: 934, livingAllowance: 985, departmentSequence: 2 }
    ])

    const result = generatePerformancePayroll({
      unitName: '测试中学',
      first,
      second,
      targetYear: 2026,
      briefRecords: [
        {
          rowNumber: 1,
          personCode: '0001',
          name: '沈少峰',
          workStartYm: '2008-09',
          appointmentYm: '2026-02',
          appointmentIsEffectiveYm: true,
          beforePostLevel: '专技7级',
          afterPostLevel: '专技6级',
          amounts: { 岗位工资: 3586, 薪级工资: 1900, 岗位津贴: 1076, 生活补贴: 985 }
        },
        {
          rowNumber: 2,
          personCode: '0002',
          name: '许堂娥',
          workStartYm: '2015-09',
          appointmentYm: '2027-01',
          appointmentIsEffectiveYm: true,
          beforePostLevel: '专技10级',
          afterPostLevel: '专技9级',
          amounts: { 岗位工资: 2651, 薪级工资: 1106, 岗位津贴: 934, 生活补贴: 985 }
        }
      ]
    })
    const rows = readSheet(result.filePath).slice(1, -1)

    expect(rows[0][12]).toBe('2026.02由专技7级晋升为专技6级，基础性绩效1月填专技7级标准，2-12月填专技6级标准')
    expect(rows[2][1]).toBe('许堂娥')
    expect(rows[2][12]).toBe('')
  })

  it('去年12月未及时兑资时默认提醒不覆盖，勾选修正后按档案应执行标准生成，且内置工作簿附带总量表', async () => {
    const first = dataset(2025, 12, [
      { name: '周东舰', idCard: '321322199001010011', jobSalary: 2404, salaryLevel: 1570, postAllowance: 882, livingAllowance: 985, departmentSequence: 1 },
      { name: '惠晶晶', idCard: '321322200001010022', jobSalary: 2398, salaryLevel: 0, postAllowance: 578, livingAllowance: 890, departmentSequence: 2 }
    ])
    const second = dataset(2026, 12, [
      { name: '周东舰', idCard: '321322199001010011', jobSalary: 2651, salaryLevel: 1764, postAllowance: 1024, livingAllowance: 985, departmentSequence: 1 },
      { name: '惠晶晶', idCard: '321322200001010022', jobSalary: 2145, salaryLevel: 728, postAllowance: 705, livingAllowance: 985, departmentSequence: 2 }
    ])
    const briefRecords = [
      {
        rowNumber: 1,
        personCode: '0008',
        name: '周东舰',
        workStartYm: '2016-09',
        appointmentYm: '2026-03',
        appointmentIsEffectiveYm: true,
        prePromotionPostAllowance: 972,
        janPostAllowance: 972,
        beforePostLevel: '专技10级',
        afterPostLevel: '专技9级',
        priorDecBasePostSalary: 2404,
        priorDecBaseGradeSalary: 1667,
        amounts: { 岗位工资: 2651, 薪级工资: 1764, 岗位津贴: 1024, 生活补贴: 985 }
      },
      {
        rowNumber: 2,
        personCode: '0230',
        name: '惠晶晶',
        workStartYm: '2025-09',
        appointmentYm: '2026-09',
        appointmentIsEffectiveYm: true,
        beforePostLevel: '见习期',
        afterPostLevel: '专技12级',
        isProbationRegularization: true,
        amounts: { 岗位工资: 2145, 薪级工资: 728, 岗位津贴: 705, 生活补贴: 985 }
      }
    ]

    // 1) 默认不勾选修正：仅提醒不覆盖，周东舰仍保留实发薪级 1570
    const warnOnly = await generatePerformancePayrollAsync({
      unitName: '测试高级中学',
      first,
      second,
      targetYear: 2026,
      briefRecords
    })
    expect(warnOnly.priorDecMismatchCount).toBe(1)
    expect(warnOnly.priorDecCorrected).toBe(false)
    expect(warnOnly.warnings.some((w) => w.includes('前月实发基本工资与档案2025年12月应执行标准不一致'))).toBe(true)

    const wbWarn = new ExcelJS.Workbook()
    await wbWarn.xlsx.load(fs.readFileSync(warnOnly.filePath) as never)
    expect(wbWarn.worksheets.map((w) => w.name)).toEqual(['奖励性绩效工资过渡表', '总量表', '核对差异与提醒'])
    const mainWarn = wbWarn.getWorksheet('奖励性绩效工资过渡表')!
    expect(mainWarn.getCell('D6').value).toBe(1570)
    // 惠晶晶见习转正 2026-09 起薪 -> 8 + 4
    expect(mainWarn.getCell('J8').value).toBe(8)
    expect(mainWarn.getCell('J9').value).toBe(4)
    // 合计行 J10 含 SUM(J6:J9)
    expect((mainWarn.getCell('J10').value as { formula?: string }).formula).toBe('SUM(J6:J9)')
    // 总量表公式联动过渡表
    const totalWs = wbWarn.getWorksheet('总量表')!
    expect((totalWs.getCell('J4').value as { formula?: string }).formula).toBe("'奖励性绩效工资过渡表'!E10")
    expect((totalWs.getCell('G9').value as { formula?: string }).formula).toBe("'奖励性绩效工资过渡表'!K10")
    expect((totalWs.getCell('K9').value as { formula?: string }).formula).toBe("'奖励性绩效工资过渡表'!J10/12")
    expect((totalWs.getCell('G10').value as { formula?: string }).formula).toBe('ROUNDUP(G9/0.7+J4,0)')
    expect((totalWs.getCell('G15').value as { formula?: string }).formula).toBe('ROUNDUP(G10*0.25,0)')
    expect((totalWs.getCell('G17').value as { formula?: string }).formula).toBe('G10-G9')

    // 2) 勾选按档案修正：周东舰自动修正为 1667
    const corrected = await generatePerformancePayrollAsync({
      unitName: '测试高级中学',
      first,
      second,
      targetYear: 2026,
      briefRecords,
      preferArchivePriorDecBaseSalary: true
    })
    expect(corrected.priorDecMismatchCount).toBe(1)
    expect(corrected.priorDecCorrected).toBe(true)
    const wbFixed = new ExcelJS.Workbook()
    await wbFixed.xlsx.load(fs.readFileSync(corrected.filePath) as never)
    expect(wbFixed.getWorksheet('奖励性绩效工资过渡表')!.getCell('D6').value).toBe(1667)
  })

  it('当年历史工资中间缺月时，退休/调出人员计发月份留空待手填而不误填 0', () => {
    const first = dataset(2025, 12, [
      { name: '王退休', idCard: '321322196501010011', jobSalary: 3000, salaryLevel: 1500, postAllowance: 900, livingAllowance: 985, departmentSequence: 1 }
    ])
    const second = dataset(2026, 12, [])
    // 仅同步了 12 月，缺少 1-11 月
    const result = generatePerformancePayroll(
      { unitName: '测试单位', first, second, targetYear: 2026 },
      { historyMonthsByIdCard: new Map(), availableYearMonths: [12] }
    )
    const rows = readSheet(result.filePath).slice(1, -1)
    expect(rows[0][1]).toBe('王退休')
    expect(rows[0][10]).toBe('')
  })
})
