import { describe, expect, it } from 'vitest'
import {
  INTEGRATED_SALARY_WORKSHEET_NAMES,
  decideIntegratedSalaryImportMode,
  describeAppendOnlyResult,
  isIntegratedSalaryWorksheet
} from '../../src/shared/integratedSalaryImportMode'

/**
 * 三张工资表的导入准入规则:**空表全量、非空只增不改**。
 *
 * 它们是本地权威来源——工资先改这里再送进一体化。允许一体化导出文件改动已有行，
 * 等于让下游把上游盖掉，一次误导入就能冲掉整月的手工调整。整体换数据的正规路径
 * 是「先清空、再导入」:清空是独立动作，自带日志和回收站，破坏性一步单独承担。
 *
 * 这条规则取代了原先按「切换月」判断该不该覆盖的做法。
 */

describe('三张工资表的导入模式', () => {
  it('空表 → 全量导入（首次建账 / 清空后重建）', () => {
    for (const name of INTEGRATED_SALARY_WORKSHEET_NAMES) {
      expect(decideIntegratedSalaryImportMode(name, 0), name).toBe('full')
    }
  })

  it('★非空 → 只增不改，哪怕只有一行', () => {
    for (const name of INTEGRATED_SALARY_WORKSHEET_NAMES) {
      expect(decideIntegratedSalaryImportMode(name, 1), name).toBe('append-only')
      expect(decideIntegratedSalaryImportMode(name, 188), name).toBe('append-only')
    }
  })

  it('行数查询异常（NaN / 负数 / 非有限数）按非空兜底为只增不改，不得落回全量', () => {
    for (const bad of [Number.NaN, -1, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(decideIntegratedSalaryImportMode('在职工资', bad), String(bad)).toBe('append-only')
    }
  })

  it('三张表各自独立判断——退休工资有数据不影响在职工资首次建账', () => {
    expect(decideIntegratedSalaryImportMode('在职工资', 0)).toBe('full')
    expect(decideIntegratedSalaryImportMode('退休工资', 175)).toBe('append-only')
  })

  it('其他工作表不适用本规则，返回 undefined 走各自原有逻辑', () => {
    for (const name of ['人事信息', '预算在职', '社保明细', '在编教职工基本信息']) {
      expect(decideIntegratedSalaryImportMode(name, 100), name).toBeUndefined()
      expect(isIntegratedSalaryWorksheet(name), name).toBe(false)
    }
    expect(decideIntegratedSalaryImportMode(undefined, 0)).toBeUndefined()
  })

  it('三张表的名字就是这三个，别处不要再各写一份', () => {
    expect([...INTEGRATED_SALARY_WORKSHEET_NAMES]).toEqual(['在职工资', '退休工资', '其他工资'])
    for (const name of INTEGRATED_SALARY_WORKSHEET_NAMES) {
      expect(isIntegratedSalaryWorksheet(name)).toBe(true)
    }
  })
})

describe('只增不改的结果说明', () => {
  it('有跳过时必须告诉用户「想整体替换要先清空」', () => {
    const text = describeAppendOnlyResult({ worksheetName: '在职工资', inserted: 2, skipped: 186 })
    expect(text).toContain('新增 2 行')
    expect(text).toContain('跳过已存在 186 行')
    expect(text).toContain('先清空')
  })

  it('没有跳过时不啰嗦清空的事', () => {
    const text = describeAppendOnlyResult({ worksheetName: '其他工资', inserted: 1, skipped: 0 })
    expect(text).toContain('新增 1 行')
    expect(text).not.toContain('先清空')
  })
})
