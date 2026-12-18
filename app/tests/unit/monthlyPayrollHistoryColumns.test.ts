import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { historySocialTaxTotal } from '../../src/renderer/src/components/monthlyPayrollPageHelpers'

describe('工资报账历史报表列', () => {
  it('工资表模式不重复加个税，本地工资数据模式合并社保和个税', () => {
    expect(historySocialTaxTotal({
      dataSourceMode: 'salary-workbook',
      withholdingTotal: 300,
      taxTotal: 20
    })).toBe(300)
    expect(historySocialTaxTotal({
      dataSourceMode: 'integrated',
      withholdingTotal: 300,
      taxTotal: 20
    })).toBe(320)
  })

  it('去掉单位，金额列放在实发合计前，年月和生成时间放在最后', () => {
    const page = readFileSync(
      resolve(process.cwd(), 'src/renderer/src/components/MonthlyPayrollPage.vue'),
      'utf8'
    )
    const start = page.indexOf('<section class="history-panel">')
    const end = page.indexOf('<section v-if="report" class="report-view">', start)
    const history = page.slice(start, end)

    expect(history).not.toContain('<el-table-column label="单位"')
    const columns = [
      '在职',
      '遗补',
      '退休房补',
      '应发工资',
      '社保个税',
      '实发合计',
      '在职实发',
      '遗补实发',
      '退休房补实发',
      '状态',
      '推送',
      '数据来源',
      '年月',
      '生成时间'
    ]
    let previous = -1
    for (const label of columns) {
      const current = history.indexOf(`<el-table-column label="${label}"`)
      expect(current, `${label} 列应存在`).toBeGreaterThan(previous)
      previous = current
    }
  })
})
