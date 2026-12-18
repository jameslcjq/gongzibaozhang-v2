import { describe, expect, it } from 'vitest'
import {
  isEligiblePerformanceSalaryRecord,
  isPublicInstitutionSalaryCategory
} from '../../src/shared/performancePayrollEligibility'

describe('绩效工资人员范围', () => {
  it('只接受工资类别为事业的记录', () => {
    expect(isPublicInstitutionSalaryCategory('事业')).toBe(true)
    expect(isPublicInstitutionSalaryCategory('006事业')).toBe(true)
    expect(isPublicInstitutionSalaryCategory(' 事业 ')).toBe(true)
    expect(isPublicInstitutionSalaryCategory('事业退休')).toBe(false)
    expect(isPublicInstitutionSalaryCategory('行政')).toBe(false)
    expect(isPublicInstitutionSalaryCategory('其他')).toBe(false)
    expect(isPublicInstitutionSalaryCategory('')).toBe(false)
  })

  it('只依据对应月份历史记录中的工资类别，不读取当前人员状态', () => {
    const record = {
      salaryCategory: '事业',
      batchId: '001',
      values: {},
      rawValues: {}
    }
    expect(isEligiblePerformanceSalaryRecord(record)).toBe(true)
    expect(
      isEligiblePerformanceSalaryRecord({ ...record, values: { 工资类别名称: '事业退休' } })
    ).toBe(false)
    expect(
      isEligiblePerformanceSalaryRecord({ ...record, values: { 工资类别名称: '事业' } })
    ).toBe(true)
  })

  it('R-GZ-20261015-03：只取001基本工资批次，其他批次不能覆盖绩效基数', () => {
    const record = {
      salaryCategory: '事业',
      batchId: '001',
      values: {},
      rawValues: {}
    }
    expect(isEligiblePerformanceSalaryRecord(record)).toBe(true)
    expect(isEligiblePerformanceSalaryRecord({ ...record, batchId: '002' })).toBe(false)
    expect(
      isEligiblePerformanceSalaryRecord({
        ...record,
        batchId: '001',
        values: { 工资批次编码: '002' }
      })
    ).toBe(false)
  })

  it('兼容一体化历史同步写入的 batchId="1"（[001]工资），同时仍排除非 001 批次', () => {
    const integrated001 = {
      salaryCategory: '事业',
      batchId: '1',
      batchName: '[001]工资',
      values: {},
      rawValues: { salbatch_id: '1', salbatch_code: null, salbatch_name: null, saltype_name: '事业' }
    }
    expect(isEligiblePerformanceSalaryRecord(integrated001)).toBe(true)
    expect(
      isEligiblePerformanceSalaryRecord({
        ...integrated001,
        batchId: '2',
        batchName: '[002]数币',
        rawValues: { salbatch_id: '2', saltype_name: '事业' }
      })
    ).toBe(false)
    expect(
      isEligiblePerformanceSalaryRecord({
        ...integrated001,
        values: { 工资批次编码: '002' }
      })
    ).toBe(false)
    expect(
      isEligiblePerformanceSalaryRecord({
        salaryCategory: '事业',
        batchId: 'schoolhire-close:2026-12:v1',
        batchName: '[001]工资',
        values: {},
        rawValues: {}
      })
    ).toBe(false)
    expect(
      isEligiblePerformanceSalaryRecord({
        salaryCategory: '事业',
        batchId: '',
        batchName: '',
        values: {},
        rawValues: {}
      })
    ).toBe(false)
  })
})
