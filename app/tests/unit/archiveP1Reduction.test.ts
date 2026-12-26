import { describe, expect, it } from 'vitest'
import { buildBatchSharedExplicitYears, documentBusinessYear } from '../../src/main/services/archiveService'
import { archiveOrientationEvidence } from '../../src/main/services/archiveOcrService'
import { findTeacherCandidatesForRow, normalizeTeacherName } from '../../src/main/services/archiveAutoMatchService'
import { checkArchiveArithmetic } from '../../src/shared/archiveArithmetic'
import type { ArchiveRowStructuredSummary, ArchiveTeacherCandidate } from '../../src/shared/archiveTypes'

function makeTeacher(partial: Partial<ArchiveTeacherCandidate> & { name: string }): ArchiveTeacherCandidate {
  return {
    key: partial.key ?? `id:${partial.name}`,
    name: partial.name,
    gender: partial.gender ?? '男',
    category: partial.category ?? '在职',
    department: partial.department ?? '教务处',
    workStartMonth: partial.workStartMonth ?? '2012-09',
    personnelNo: partial.personnelNo ?? '100234',
    identityHash: partial.identityHash ?? null,
    identityMask: partial.identityMask ?? '321***********1234',
    identityLast4: partial.identityLast4 ?? '1234',
    sourceLabel: partial.sourceLabel ?? '在职工资',
    earliestMonth: partial.earliestMonth ?? 202001
  }
}

function makeStructured(partial: Partial<ArchiveRowStructuredSummary>): ArchiveRowStructuredSummary {
  return {
    name: partial.name ?? '',
    personnelNo: partial.personnelNo ?? '',
    workStartMonth: partial.workStartMonth ?? '',
    gender: partial.gender ?? '',
    isSummaryRow: false,
    changeSummary: '',
    fields: {}
  }
}

function buildLookup(list: ArchiveTeacherCandidate[]) {
  const map = new Map<string, ArchiveTeacherCandidate[]>()
  for (const t of list) {
    const k = normalizeTeacherName(t.name)
    map.set(k, [...(map.get(k) ?? []), t])
  }
  return map
}

describe('P1 归属年份推断优化', () => {
  it('页内有效起薪年月占比 >= 80% 且年份唯一时容忍单行漏识空值', () => {
    const info = {
      batch: 'b1',
      months: ['2024-07', '2024-07', '2024-07', '2024-07', ''],
      headings: [],
      document: { title: '事业单位工作人员职称等级变动花名册', changeType: 'post_appointment' as const }
    }
    expect(documentBusinessYear(info)).toBe(2024)
  })

  it('页内有效起薪跨年时按审批年（须在页内起薪年份中）或众数年整页归属；占比不足 80% 仍保持待确认', () => {
    const crossYearWithApproval = {
      batch: 'b1',
      months: ['2026-03', '2026-03', '2027-01', '2027-01', '2027-01'],
      headings: [],
      document: { title: '事业单位专技人员职称等级变动花名册', changeType: 'post_appointment' as const, approvalDate: '2026-12-01' }
    }
    expect(documentBusinessYear(crossYearWithApproval)).toBe(2026)

    const crossYearNoApproval = {
      batch: 'b1',
      months: ['2023-12', '2024-01', '2024-01', '2024-01', '2024-01'],
      headings: [],
      document: { title: '事业单位工作人员职称等级变动花名册', changeType: 'post_appointment' as const }
    }
    expect(documentBusinessYear(crossYearNoApproval)).toBe(2024)

    const lowCoverage = {
      batch: 'b1',
      months: ['2024-07', '2024-07', '', '', ''],
      headings: [],
      document: { title: '事业单位工作人员职称等级变动花名册', changeType: 'post_appointment' as const }
    }
    expect(documentBusinessYear(lowCoverage)).toBeUndefined()
  })

  it('同套文档共享已推导业务年，且补发截止月与审批年一致时可兜底归属', () => {
    const page1 = {
      batch: 'b1',
      months: ['2024-01', '2024-01', '2024-01', '2024-01', '2024-01'],
      headings: [],
      document: { title: '事业单位工作人员每年一次晋级花名册', changeType: 'grade_promotion' as const, approvalDate: '2024-08-15' }
    }
    const page2 = {
      batch: 'b1',
      months: ['2024-01', '', '', '', ''],
      headings: [],
      document: { title: '事业单位工作人员每年一次晋级花名册', changeType: 'grade_promotion' as const, approvalDate: '2024-08-15' }
    }
    const shared = buildBatchSharedExplicitYears([page1, page2])
    expect(documentBusinessYear(page2, shared)).toBe(2024)

    const endFallback = {
      batch: 'b2',
      months: ['', '', ''],
      headings: [],
      document: { title: '事业单位工作人员每年一次晋级花名册', changeType: 'grade_promotion' as const, approvalDate: '2026-12-01', backpayEndYm: '2026-12' }
    }
    expect(documentBusinessYear(endFallback)).toBe(2026)
  })

  it('同批次同套文档（同标题、同变动类型、同审批日期）共享已确认 explicitYear', () => {
    const page1 = {
      batch: 'b1',
      months: ['2024-07'],
      headings: [],
      document: {
        title: '2024年事业单位工作人员调整工资标准花名册',
        changeType: 'salary_standard' as const,
        explicitYear: 2024,
        approvalDate: '2025-01-11'
      }
    }
    const page2 = {
      batch: 'b1',
      months: ['', ''],
      headings: [],
      document: {
        title: '事业单位工作人员调整工资标准花名册',
        changeType: 'salary_standard' as const,
        approvalDate: '2025-01-11'
      }
    }
    const pageNoApproval = {
      batch: 'b1',
      months: ['', ''],
      headings: [],
      document: {
        title: '事业单位工作人员调整工资标准花名册',
        changeType: 'salary_standard' as const
      }
    }
    const shared = buildBatchSharedExplicitYears([page1, page2, pageNoApproval])
    expect(documentBusinessYear(page2, shared)).toBe(2024)
    expect(documentBusinessYear(pageNoApproval, shared)).toBeUndefined()
  })
})

describe('2021 拆分义教津贴1/2 算式核验', () => {
  it('变动前/后义教津贴1与义教津贴2计入小计核验', () => {
    const headings = [
      '姓名',
      '变动前小计', '变动前岗位工资', '变动前薪级工资', '变动前义教津贴1', '变动前义教津贴2',
      '变动后小计', '变动后岗位工资', '变动后薪级工资', '变动后义教津贴1', '变动后义教津贴2',
      '月增资额', '补发月数', '补发金额'
    ]
    const cells = ['张三', '3100', '1800', '1000', '200', '100', '3300', '1900', '1100', '200', '100', '200', '3', '600']
    expect(checkArchiveArithmetic(cells, headings)).toEqual({ conflict: false, checks: 3, correction: undefined })
  })
})

describe('P1 人员匹配容错优化', () => {
  it('全校唯一姓名命中时允许人员编号 1 位 OCR 误差，差异 >= 2 位仍拦截', () => {
    const t = makeTeacher({ name: '张伟', personnelNo: '100234', workStartMonth: '2012-09' })
    const map = buildLookup([t])

    const oneDiff = findTeacherCandidatesForRow(
      makeStructured({ name: '张伟', personnelNo: '100239', workStartMonth: '2012-09' }),
      map
    )
    expect(oneDiff.unique?.key).toBe(t.key)

    const twoDiff = findTeacherCandidatesForRow(
      makeStructured({ name: '张伟', personnelNo: '109239', workStartMonth: '2012-09' }),
      map
    )
    expect(twoDiff.unique).toBeNull()
    expect(twoDiff.disambiguatedBy).toContain('人员编号冲突')
  })

  it('全校唯一姓名命中且编号精确一致时，允许工作年月 1 位 OCR 误差', () => {
    const t = makeTeacher({ name: '李敏', personnelNo: '200511', workStartMonth: '2012-08' })
    const map = buildLookup([t])

    const res = findTeacherCandidatesForRow(
      makeStructured({ name: '李敏', personnelNo: '200511', workStartMonth: '2012-03' }),
      map
    )
    expect(res.unique?.key).toBe(t.key)
  })

  it('精确人员编号命中唯一教师且姓名仅差 1 字时直接匹配（缺工作年月也放行）', () => {
    const t = makeTeacher({ name: '王建国', personnelNo: '300888', workStartMonth: '2010-08' })
    const map = buildLookup([t])

    const res = findTeacherCandidatesForRow(
      makeStructured({ name: '玉建国', personnelNo: '300888' }),
      map
    )
    expect(res.unique?.key).toBe(t.key)

    const shortNoTeacher = makeTeacher({ name: '王伟', personnelNo: '12', workStartMonth: '2010-08' })
    const shortRes = findTeacherCandidatesForRow(
      makeStructured({ name: '张伟', personnelNo: '12' }),
      buildLookup([shortNoTeacher])
    )
    expect(shortRes.unique).toBeNull()
  })

  it('历史库缺失编号和工作年月时，唯一同名 + 性别一致放行；历史库有字段但未匹配仍拦截', () => {
    const hEmpty = makeTeacher({
      name: '赵老',
      gender: '男',
      personnelNo: '',
      workStartMonth: '',
      sourceLabel: '历史工资'
    })
    const res1 = findTeacherCandidatesForRow(
      makeStructured({ name: '赵老', gender: '男' }),
      buildLookup([hEmpty])
    )
    expect(res1.unique?.key).toBe(hEmpty.key)

    const hHasNo = makeTeacher({
      name: '钱老',
      gender: '女',
      personnelNo: '500123',
      workStartMonth: '',
      sourceLabel: '历史工资'
    })
    const res2 = findTeacherCandidatesForRow(
      makeStructured({ name: '钱老', gender: '女' }),
      buildLookup([hHasNo])
    )
    expect(res2.unique).toBeNull()
  })
})

describe('单人页含小计合计行的方向验收', () => {
  it('1 行正文 + 本页小计 + 合计（总计 3 行、有效正文 main=1）时仍按单人页正常通过方向验收', () => {
    const headings = ['序号', '人员编号', '姓名', '性别', '工作时间', '工作年限', '最高学历', '岗位等级', '变动前小计', '变动前岗位工资', '变动后小计', '变动后岗位工资', '月增资额', '起薪年月']
    const xs = Array.from({ length: headings.length + 1 }, (_, i) => 60 + i * 100)
    const rows = [
      ['1', '0293', '张三', '男', '2000.08', '25年', '本科', '专技8级', '6368', '2627', '6459', '2627', '91', '2024.01'],
      ['本页小计', '', '', '', '', '', '', '', '6368', '2627', '6459', '2627', '91', ''],
      ['合计', '', '', '', '', '', '', '', '6368', '2627', '6459', '2627', '91', '']
    ]
    const ev = archiveOrientationEvidence({
      v: 1,
      job: 'single-person-test',
      sha: '0'.repeat(64),
      engine: '0'.repeat(64),
      turn: 0,
      angle: 0,
      width: 1920,
      height: 1080,
      xs,
      bands: [[400, 440], [440, 480], [480, 520]],
      headings,
      rows,
      warnings: ['', '', ''],
      document: { title: '事业单位工作人员每年一次晋级花名册', changeType: 'grade_promotion' },
      templateVerified: true
    })
    expect(ev.accepted).toBe(true)
    expect(ev.identityColumn).toBe(2)
  })
})
