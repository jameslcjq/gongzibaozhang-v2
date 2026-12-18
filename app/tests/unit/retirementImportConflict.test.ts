import { describe, expect, it } from 'vitest'
import { findRetirementImportConflicts, formatRetirementImportConflicts } from '../../src/shared/retirementImportConflict'

describe('在职/退休导入冲突', () => {
  const active = new Set(['A1'])
  const retired = new Set(['R1'])

  it('一体化已转退休、本地还在在职：拦下', () => {
    const conflicts = findRetirementImportConflicts({
      rows: [{ idCard: 'A1', name: '甲', target: '退休工资' }],
      activeIdCards: active,
      retiredIdCards: retired
    })
    expect(conflicts).toEqual([{ idCard: 'A1', name: '甲', direction: 'retired-but-still-active' }])
    expect(formatRetirementImportConflicts(conflicts)).toContain('转退休')
  })

  it('本地已转退休、旧在职文件又导回：拦下', () => {
    const conflicts = findRetirementImportConflicts({
      rows: [{ idCard: 'R1', name: '乙', target: '在职工资' }],
      activeIdCards: active,
      retiredIdCards: retired
    })
    expect(conflicts.map((item) => item.direction)).toEqual(['active-but-already-retired'])
  })

  it('拆到其他工资的行（高龄护工费等）不算退休转换', () => {
    const conflicts = findRetirementImportConflicts({
      rows: [{ idCard: 'A1', name: '丙', target: '其他工资' }],
      activeIdCards: active,
      retiredIdCards: retired
    })
    expect(conflicts).toEqual([])
  })

  it('同表导入（已在退休表的人再导退休数据）不是冲突，交给只增不改', () => {
    const conflicts = findRetirementImportConflicts({
      rows: [
        { idCard: 'R1', name: '乙', target: '退休工资' },
        { idCard: 'A1', name: '甲', target: '在职工资' }
      ],
      activeIdCards: active,
      retiredIdCards: retired
    })
    expect(conflicts).toEqual([])
  })
})
