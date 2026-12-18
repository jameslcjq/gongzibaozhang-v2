import { describe, expect, it } from 'vitest'
import {
  getAllowedPostAllowances,
  getAllowedPostSalaries,
  getExtendedAllowedGradeSalaries,
  SHUYANG_EXTENDED_LIVING_SUBSIDIES
} from '../../src/shared/officialSalaryStandards'

describe('全机关事业单位扩展官方工资标准库（2018/2021/2024 + 沭阳 2022.01 津补贴）', () => {
  it('覆盖机关综合、机关干部、警务执勤、机关执法、机关工人职级工资标准', () => {
    expect(getAllowedPostSalaries('一级巡视员', ['2024'])).toContain(4160)
    expect(getAllowedPostSalaries('二级调研员', ['2024'])).toContain(2600)
    expect(getAllowedPostSalaries('一级警长', ['2024'])).toContain(1780)
    expect(getAllowedPostSalaries('一级专员', ['2024'])).toContain(4160)
    expect(getAllowedPostSalaries('高级技师', ['2024'])).toContain(2020)
    expect(getAllowedPostSalaries('乡科正职', ['2024'])).toEqual([1570, 1680])
  })

  it('覆盖公务员与警务级别×档次矩阵及司法档次标准', () => {
    expect(getExtendedAllowedGradeSalaries('1.01', undefined, ['2024'])).toContain(8248) // 公务员 1 级 1 档
    expect(getExtendedAllowedGradeSalaries('1.01', undefined, ['2024'])).toContain(4727) // 警务 1 级 1 档
    expect(getExtendedAllowedGradeSalaries('司法一高', 1, ['2024'])).toEqual([9470])
    expect(getExtendedAllowedGradeSalaries('高级技师', 1, ['2024'])).toEqual([2340])
  })

  it('覆盖沭阳现行 2022.01 全系列津补贴与生活补贴', () => {
    expect(getAllowedPostAllowances('一级警长')).toContain(1875)
    expect(getAllowedPostAllowances('一级调研员')).toContain(2615)
    expect(getAllowedPostAllowances('高级技师')).toContain(1590)
    expect(SHUYANG_EXTENDED_LIVING_SUBSIDIES).toContain(1550) // 机关生活补贴
    expect(SHUYANG_EXTENDED_LIVING_SUBSIDIES).toContain(985) // 义教补贴
    expect(SHUYANG_EXTENDED_LIVING_SUBSIDIES).toContain(830) // 普事生活补贴
  })
})
