import { describe, expect, it } from 'vitest'
import {
  buildHistorySalaryFieldConfig,
  buildHistorySalarySnapshotRecord,
  mergeHistorySalaryFieldColumns,
  reportedHistorySalaryRowTotal,
  selectHistorySalaryFieldConfigs
} from '../../src/main/services/historySalarySnapshot'
import {
  historySalaryBatchFilterCandidates,
  historySalaryFieldDisplayValue,
  normalizeHistorySalaryBatchCode,
  resolveHistorySalaryBatchCode,
  visibleHistorySalaryFieldColumns,
  type HistorySalaryFieldColumn,
  type HistorySalaryRecord
} from '../../src/shared/historySalary'

const columns: HistorySalaryFieldColumn[] = [
  { code: 'person_name', name: '姓名', order: 0, raw: { field_code: 'person_name', width: 120 } },
  { code: 'card_no', name: '证件号码', order: 1, raw: { field_code: 'card_no' } },
  { code: 'post_salary', name: '岗位工资', order: 2, raw: { field_code: 'post_salary' } }
]

describe('历史工资原始快照', () => {
  it('完整保留接口原始字段，同时生成现有业务字段', () => {
    const rawRow = {
      person_name: '张三',
      card_no: '320101199001010011',
      post_salary: 3210.5,
      hidden_internal_field: '接口新增但未配置展示的字段',
      nested: { audit: true }
    }
    const record = buildHistorySalarySnapshotRecord({
      period: { year: 2026, month: 7 },
      salaryType: { saltype_id: '2', saltype_name: '002事业' },
      agency: { agencyCode: '001', agencyName: '测试学校' },
      columns,
      row: rawRow
    })

    expect(record.name).toBe('张三')
    expect(record.idCard).toBe('320101199001010011')
    expect(record.values).toEqual({
      姓名: '张三',
      证件号码: '320101199001010011',
      岗位工资: 3210.5
    })
    expect(record.rawValues).toEqual(rawRow)
    expect(record.rawValues.hidden_internal_field).toBe('接口新增但未配置展示的字段')
    expect(record.rawValues.nested).toEqual({ audit: true })
  })

  it('姓名或证件号码缺失时仍保留原始记录', () => {
    const record = buildHistorySalarySnapshotRecord({
      period: { year: 2026, month: 7 },
      salaryType: { saltype_id: '5', saltype_name: '事业退休' },
      agency: { agencyCode: '001', agencyName: '测试学校' },
      columns,
      row: { post_salary: 1000, raw_only: '保留' }
    })

    expect(record.name).toBe('')
    expect(record.idCard).toBe('')
    expect(record.rawValues).toEqual({ post_salary: 1000, raw_only: '保留' })
  })

  it('保存字段配置原文并合并可显示字段', () => {
    const active = buildHistorySalaryFieldConfig(
      { saltype_id: '2', saltype_name: '002事业' },
      columns
    )
    const retired = buildHistorySalaryFieldConfig(
      { saltype_id: '5', saltype_name: '事业退休' },
      [
        columns[0],
        { code: 'pension', name: '退休费', order: 3, raw: { field_code: 'pension', hidden: false } }
      ]
    )

    const merged = mergeHistorySalaryFieldColumns([active, retired])
    expect(merged.map((column) => column.name)).toEqual(['姓名', '证件号码', '岗位工资', '退休费'])
    expect(retired.columns[1].raw).toEqual({ field_code: 'pension', hidden: false })
  })

  it('识别分页接口报告的总记录数', () => {
    expect(reportedHistorySalaryRowTotal({ totalCount: '123' })).toBe(123)
    expect(reportedHistorySalaryRowTotal({ pageData: [] })).toBeUndefined()
  })

  it('按工资类别选取原页面字段配置，并遵守可见性与显示顺序', () => {
    const active = buildHistorySalaryFieldConfig(
      { saltype_id: '2', saltype_name: '[002]事业' },
      [
        { code: 'hold25', name: '岗位工资', order: 0, raw: { visible: 1, disp_order: 7 } },
        { code: 'hidden', name: '隐藏字段', order: 1, raw: { visible: 0, disp_order: 1 } },
        { code: 'name', name: '姓名', order: 2, raw: { visible: 1, disp_order: 5 } }
      ]
    )
    const retired = buildHistorySalaryFieldConfig(
      { saltype_id: '5', saltype_name: '[006]事业退休' },
      [
        { code: 'sfgz', name: '实发合计', order: 0, raw: { visible: 1, disp_order: 16 } },
        { code: 'hold54', name: '住房补贴', order: 1, raw: { visible: 1, disp_order: 9 } }
      ]
    )

    const selected = selectHistorySalaryFieldConfigs([active, retired], '事业退休')
    expect(selected).toEqual([retired])
    expect(visibleHistorySalaryFieldColumns(selected[0].columns).map((column) => column.name))
      .toEqual(['住房补贴', '实发合计'])
  })

  it('原页面字段使用名称字段并按工资数值格式显示', () => {
    const record: HistorySalaryRecord = {
      id: 1,
      year: 2026,
      month: 7,
      salaryTypeId: '5',
      salaryCategory: '事业退休',
      batchId: '1',
      batchName: '[001]工资',
      unitCode: '019052',
      unitName: '沭阳县扎下中心小学',
      name: '张三',
      idCard: '320101199001010011',
      values: {},
      rawValues: {
        bdep_id: 2080831,
        bdep_codename: '001会计室',
        hold54: 1961
      },
      fieldColumns: [],
      rawComplete: true
    }
    expect(historySalaryFieldDisplayValue(record, {
      code: 'bdep_id',
      name: '内设部门',
      order: 0,
      raw: { field_disptype: '005' }
    })).toBe('001会计室')
    expect(historySalaryFieldDisplayValue(record, {
      code: 'hold54',
      name: '住房补贴',
      order: 1,
      raw: { field_disptype: '002' }
    })).toBe('1,961.00')
  })

  it('统一归一化一体化与本地历史工资批次编码并生成 SQL 查询候选值', () => {
    expect(normalizeHistorySalaryBatchCode('1', '[001]工资')).toBe('001')
    expect(normalizeHistorySalaryBatchCode('01')).toBe('001')
    expect(normalizeHistorySalaryBatchCode('001', '工资')).toBe('001')
    expect(normalizeHistorySalaryBatchCode('2', '[002]数币')).toBe('002')
    expect(normalizeHistorySalaryBatchCode('', '[001]工资')).toBe('001')
    expect(normalizeHistorySalaryBatchCode('987654321', '[001]工资')).toBe('001')
    expect(normalizeHistorySalaryBatchCode('schoolhire-close:2026-12:v1', '[001]工资')).toBe(
      'schoolhire-close:2026-12:v1'
    )
    expect(
      resolveHistorySalaryBatchCode({
        batchId: '1',
        batchName: '[001]工资',
        values: {},
        rawValues: { salbatch_id: '1' }
      })
    ).toBe('001')
    expect(
      resolveHistorySalaryBatchCode({
        batchId: '1',
        batchName: '[001]工资',
        values: { 工资批次编码: '002' },
        rawValues: { salbatch_id: '1' }
      })
    ).toBe('002')
    expect(historySalaryBatchFilterCandidates('001')).toEqual(['001', '1', '01'])
    expect(historySalaryBatchFilterCandidates('1')).toEqual(['1', '001', '01'])
    expect(historySalaryBatchFilterCandidates('002')).toEqual(['002', '2', '02'])
    expect(historySalaryBatchFilterCandidates('')).toEqual([])
  })
})
