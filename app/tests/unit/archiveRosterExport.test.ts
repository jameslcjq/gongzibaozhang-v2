import { describe, expect, it, vi } from 'vitest'

vi.mock('../../src/main/config/paths', () => ({
  getUniqueDataOutputPath: (fileName: string) => fileName
}))

import { buildArchiveRosterWorkbook, inferBatchChangeType, rosterKindTitle } from '../../src/main/services/archiveRosterExportService'
import type { ArchiveRosterRowItem, ArchiveRosterTableResult } from '../../src/shared/archiveTypes'

function makeRow(seq: number, kind: ArchiveRosterRowItem['rosterKind']): ArchiveRosterRowItem {
  return {
    seq,
    batchId: 'B1',
    batchTitle: '测试批次',
    archiveYear: 2026,
    changeType: kind === 'annual_promotion' ? 'grade_promotion' : kind === 'new_hire_grade' ? 'probation_regular' : 'post_appointment',
    rosterKind: kind,
    pageId: `P${Math.ceil(seq / 10)}`,
    pageNo: Math.ceil(seq / 10),
    rowId: `R${seq}`,
    rowIndex: (seq - 1) % 10,
    personCode: String(seq).padStart(4, '0'),
    name: `教师${seq}`,
    gender: seq % 2 === 0 ? '女' : '男',
    workStartYm: '2016.09',
    workingYears: '10年',
    schoolingYears: '4年',
    education: '本科',
    beforeSubtotal: 5467,
    beforePostLevel: kind === 'new_hire_grade' ? '见习试用' : '专技10级',
    beforePostSalary: 2404,
    beforeGradeLevel: '15 级',
    beforeGradeSalary: 1196,
    beforeTeachingAllowance: null,
    beforePostAllowance: 882,
    beforeLivingAllowance: 985,
    afterSubtotal: 5766,
    afterPostLevel: '专技9级',
    afterPostSalary: 2651,
    afterGradeLevel: '15 级',
    afterGradeSalary: 1196,
    afterTeachingAllowance: null,
    afterPostAllowance: 934,
    afterLivingAllowance: 985,
    monthlyDelta: 299,
    effectiveYm: '2026.03',
    backpayMonths: 9,
    backpayAmount: 2691,
    matchStatus: 'ready'
  }
}

function makeTable(kind: ArchiveRosterRowItem['rosterKind'], count: number): ArchiveRosterTableResult {
  const rows = Array.from({ length: count }, (_, i) => makeRow(i + 1, kind))
  return {
    unitDisplay: '61820 - 沭阳塘沟高级中学',
    rosterKind: kind,
    rosterTitle: rosterKindTitle(kind),
    archiveYear: 2026,
    approvalText: `根据【苏人通〔2006〕322号文】文件规定，同意表中 ${count} 人工资变动，月增资 ${count * 299} 元。`,
    batchCount: 1,
    rowCount: count,
    totalMonthlyDelta: count * 299,
    totalBackpayAmount: count * 2691,
    totals: {
      beforeSubtotal: count * 5467,
      beforePostSalary: count * 2404,
      beforeGradeSalary: count * 1196,
      beforeTeachingAllowance: 0,
      beforePostAllowance: count * 882,
      beforeLivingAllowance: count * 985,
      afterSubtotal: count * 5766,
      afterPostSalary: count * 2651,
      afterGradeSalary: count * 1196,
      afterTeachingAllowance: 0,
      afterPostAllowance: count * 934,
      afterLivingAllowance: count * 985,
      monthlyDelta: count * 299,
      backpayAmount: count * 2691
    },
    rows
  }
}

describe('工资档案电子花名册 Excel 双 Sheet 导出', () => {
  it('职称等级变动花名册(26列)：12人自动分2页(每页10行)并带本页小计与累计合计公式，Sheet2连续1..12', () => {
    const wb = buildArchiveRosterWorkbook(makeTable('title_change', 12))
    expect(wb.worksheets.map((s) => s.name)).toEqual(['花名册', '连续明细'])

    const ws = wb.getWorksheet('花名册')!
    expect(ws.getCell('A6').value).toBe('事业单位专技人员职称等级变动花名册')
    expect(ws.getCell('C14').value).toBe('教师1')
    expect(ws.getCell('J14').value).toBe('专技10级')
    expect(ws.getCell('Q14').value).toBe('专技9级')
    expect((ws.getCell('I24').value as { formula?: string }).formula).toBe('SUM(I14:I23)')
    expect((ws.getCell('I25').value as { formula?: string }).formula).toBe('I24')

    // 第 2 页从第 31 行起，数据第 44-45 行（教师11、教师12），小计第 54 行，累计第 55 行
    expect(ws.getCell('C44').value).toBe('教师11')
    expect(ws.getCell('C45').value).toBe('教师12')
    expect((ws.getCell('I54').value as { formula?: string }).formula).toBe('SUM(I44:I53)')
    expect((ws.getCell('I55').value as { formula?: string }).formula).toBe('SUM(I54,I25)')
    expect((ws.getCell('W55').value as { formula?: string }).formula).toBe('SUM(W54,W25)')

    const flat = wb.getWorksheet('连续明细')!
    expect(flat.getCell('A2').value).toBe(1)
    expect(flat.getCell('A13').value).toBe(12)
    expect(flat.getCell('A14').value).toBe('合计')
    expect((flat.getCell('C14').value as { formula?: string }).formula).toBe('COUNTA(C2:C13)')
    expect((flat.getCell('W14').value as { formula?: string }).formula).toBe('SUM(W2:W13)')
  })

  it('每年一次晋级花名册(26列含教护津贴)与新参加工作定级花名册(25列无工作年限)均对齐官方列结构', () => {
    const annualWb = buildArchiveRosterWorkbook(makeTable('annual_promotion', 3))
    const annualWs = annualWb.getWorksheet('花名册')!
    expect(annualWs.getCell('A6').value).toBe('事业单位工作人员每年一次晋级花名册')
    expect(annualWs.getCell('M10').value).toBe('教护\n津贴')
    expect(annualWs.getCell('T10').value).toBe('教护\n津贴')

    const newHireWb = buildArchiveRosterWorkbook(makeTable('new_hire_grade', 3))
    const newHireWs = newHireWb.getWorksheet('花名册')!
    expect(newHireWs.getCell('A6').value).toBe('事业单位新参加工作人员工资定级花名册')
    expect(newHireWs.getCell('F9').value).toBe('应计\n学龄')
    expect(newHireWs.getCell('H10').value).toBe('小\n计')
    expect((newHireWs.getCell('H24').value as { formula?: string }).formula).toBe('SUM(H14:H23)')
  })

  it('未手工打标的自动导入批次可按标题准确推断变动类型，筛选具体类型不为空', () => {
    expect(inferBatchChangeType('', '2026年每年一次晋级花名册')).toBe('grade_promotion')
    expect(inferBatchChangeType('', '2026事业单位专技人员职称等级变动花名册')).toBe('post_appointment')
    expect(inferBatchChangeType('', '事业单位新参加工作人员工资定级花名册')).toBe('probation_regular')
    expect(inferBatchChangeType('', '2024年调整工资标准')).toBe('salary_standard')
    expect(inferBatchChangeType('post_appointment', '任意自定义标题')).toBe('post_appointment')
  })
})
