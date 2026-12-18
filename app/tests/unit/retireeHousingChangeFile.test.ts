import { describe, expect, it, vi } from 'vitest'

vi.mock('../../src/main/services/housing-subsidy/retireeHousingData', () => ({
  toRetiredTableRows: () => [],
  loadRetireeHistoryRows: async () => null
}))

import {
  assembleRetireeHousingChangeFile,
  RETIRED_IMPORT_HEADERS
} from '../../src/main/services/monthly-payroll/retireeHousingChangeFile'
import type { RetiredTableRow } from '../../src/main/services/housing-subsidy/retireeHousingData'
import { diffRetireeHousing, parseHousingAmount } from '../../src/shared/retireeHousing'

const unit = { unitImportCode: '019036', unitFullName: '测试中心小学' }
const period = { year: 2026, month: 10 }
const previousPeriod = { year: 2026, month: 9 }

function tableRow(idCard: string, housing: number, extra: Record<string, unknown> = {}): RetiredTableRow {
  const fields: Record<string, unknown> = {
    单位编码: '019036',
    单位名称: '测试中心小学',
    工资类别编码: '006',
    工资类别名称: '事业退休',
    业务年度: 2026,
    月份: 10,
    姓名: `人员${idCard}`,
    证件号码: idCard,
    工资批次编码: '001',
    工资批次名称: '工资',
    内设部门编码: '001',
    内设部门名称: '会计室',
    住房补贴: housing,
    补发工资: 300,
    ...extra
  }
  return {
    id: 1,
    fields,
    housingRow: {
      idCard,
      name: String(fields['姓名']),
      categoryCode: String(fields['工资类别编码']),
      categoryName: String(fields['工资类别名称']),
      batchCode: String(fields['工资批次编码']),
      housing: parseHousingAmount(housing)
    }
  }
}

function assemble(current: RetiredTableRow[], previous: RetiredTableRow[] | null) {
  const diff = diffRetireeHousing({
    current: current.map((item) => item.housingRow),
    previous: previous ? previous.map((item) => item.housingRow) : null
  })
  return assembleRetireeHousingChangeFile({ period, previousPeriod, current, diff, unit })
}

describe('退休房补变动文件格式（照一体化 006 样例）', () => {
  it('工作表名是类别编码，20 列表头，只填住房补贴，其余金额留空', () => {
    const result = assemble([tableRow('A', 1610), tableRow('B', 1500)], [tableRow('A', 1500), tableRow('B', 1500)])
    const [data, ...lookups] = result.workbookSheets
    expect(data.name).toBe('006')
    expect(data.aoa[0]).toEqual([...RETIRED_IMPORT_HEADERS])
    expect(data.aoa[0]).toHaveLength(20)
    expect(data.aoa).toHaveLength(2) // 只有 A 变了
    const header = data.aoa[0] as string[]
    const cell = (name: string) => data.aoa[1][header.indexOf(name)]
    expect(cell('证件号码')).toBe('A')
    expect(cell('业务年度')).toBe(2026)
    expect(cell('月份')).toBe(10)
    expect(cell('工资批次编码')).toBe('001')
    expect(cell('住房补贴')).toBe(1610)
    // 补发走补发文件；变动文件里留空，一体化才不会改它
    for (const name of ['补发工资', '其他一', '应发工资小计', '代扣工资', '实发合计', '备注一', '备注']) {
      expect(cell(name)).toBe('')
    }
    expect(lookups.map((sheet) => sheet.name)).toEqual(['单位', '工资类别', '工资批次', '备注一'])
    expect(result.reportSheet?.rows).toEqual([[1, '人员A', 'A', '事业退休', 1500, 1610, '调整']])
  })

  it('清零明确写数值 0，不留空', () => {
    const result = assemble([tableRow('A', 0)], [tableRow('A', 1500)])
    const header = result.workbookSheets[0].aoa[0] as string[]
    expect(result.workbookSheets[0].aoa[1][header.indexOf('住房补贴')]).toBe(0)
  })

  it('没有变化就不生成文件', () => {
    const result = assemble([tableRow('A', 1500)], [tableRow('A', 1500)])
    expect(result.workbookSheets).toEqual([])
    expect(result.reportSheet).toBeNull()
  })

  it('上月没有封存：不生成、明确提示"不是无变化"', () => {
    const result = assemble([tableRow('A', 1500)], null)
    expect(result.baselineMissing).toBe(true)
    expect(result.workbookSheets).toEqual([])
    expect(result.warnings.join('')).toContain('不是"无变化"')
  })

  it('按实际类别分表，不写死 006', () => {
    const result = assemble(
      [tableRow('A', 1610), tableRow('X', 900, { 工资类别编码: '004', 工资类别名称: '行政退休' })],
      [tableRow('A', 1500), tableRow('X', 800, { 工资类别编码: '004', 工资类别名称: '行政退休' })]
    )
    expect(result.workbookSheets.slice(0, 2).map((sheet) => sheet.name)).toEqual(['004', '006'])
  })

  it('类别认不出、同一类别多批次：停止对应部分并提示', () => {
    const unknown = assemble(
      [tableRow('A', 1610, { 工资类别编码: '', 工资类别名称: '遗属补助' })],
      [tableRow('A', 1500, { 工资类别编码: '', 工资类别名称: '遗属补助' })]
    )
    expect(unknown.workbookSheets).toEqual([])
    expect(unknown.warnings.join('')).toContain('无法识别')

    const multiBatch = assemble(
      [tableRow('A', 1610), tableRow('B', 1700, { 工资批次编码: '002' })],
      [tableRow('A', 1500), tableRow('B', 1500, { 工资批次编码: '002' })]
    )
    expect(multiBatch.workbookSheets).toEqual([])
    expect(multiBatch.warnings.join('')).toContain('多个工资批次')
  })
})
