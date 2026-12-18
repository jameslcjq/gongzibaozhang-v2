import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import * as XLSX from 'xlsx'
import {
  parseTemporaryPayrollSheet,
  readTitleMonth
} from '../../src/main/services/temporary-payroll/temporaryPayrollWorkbook'
import { summarizeTemporaryPayroll } from '../../src/shared/temporaryPayroll'
import type { CellValue } from '../../src/main/services/monthly-payroll/monthlyPayrollTypes'

/**
 * 临时人员工资表模板的契约。样本是单位实际在用的那份（姓名与银行账号已脱敏，
 * 结构、公式、行列一律未动）。
 *
 * 这张表是人工维护的，已经改版三次，每次都带出真问题：
 *
 *   1. 删列时公式的 `COUNT(...)=n` 没跟着改，三个合计列永远算不出来；
 *   2. 删列留下 `#REF!`；
 *   3. 证件号码被删掉，解析器连列名行都定位不到；
 *   4. **合计行挪到了数据行下方**，「合　计」写在序号列——空表时金额全是 0 侥幸没事，
 *      一填真实数据就会变成最后一个「人」，人数多一个、金额翻倍。
 *
 * 所以这里盯的是结构，不是好看：列名、合计行能不能被识别、解析器读出来的人对不对。
 */

const TEMPLATE = resolve(__dirname, '../fixtures/临时人员月度工资表_v3.xlsx')

function sheetRows(raw = false): CellValue[][] {
  const workbook = XLSX.readFile(TEMPLATE)
  return XLSX.utils.sheet_to_json<CellValue[]>(workbook.Sheets[workbook.SheetNames[0]], {
    header: 1,
    defval: null,
    raw
  })
}

/** 分组行在列名行上方；「实发工资」「说明」两列的标签竖向合并，落在分组行里。 */
const GROUP_ROW = 2
const HEADER_ROW = 3
const FIRST_DATA_ROW = 4

function headers(): string[] {
  return (sheetRows()[HEADER_ROW] ?? []).map((cell) => String(cell ?? '').trim())
}

/** 按列名往数据行里填值，列位置完全按模板来。 */
function withValues(rowOffset: number, values: Record<string, string | number>): CellValue[][] {
  const rows = sheetRows().map((row) => [...(row ?? [])]) as CellValue[][]
  const head = (rows[HEADER_ROW] ?? []).map((cell) => String(cell ?? '').trim())
  for (const [label, value] of Object.entries(values)) {
    const at = head.indexOf(label)
    if (at < 0) throw new Error(`模板里没有这一列：${label}`)
    rows[rowOffset][at] = String(value)
  }
  return rows
}

describe('模板列结构', () => {
  it('证件号码在——少了它解析器连列名行都定位不到', () => {
    expect(headers()).toContain('证件号码')
    expect(() => parseTemporaryPayrollSheet(sheetRows())).not.toThrow()
  })

  it('大额医疗两列已移除，改由「每人每月标准 × 人数」推算', () => {
    expect(headers()).not.toContain('大额医疗个人')
    expect(headers()).not.toContain('大额医疗单位')
    expect(headers()).toContain('基本医疗个人')
    expect(headers()).toContain('基本医疗单位')
  })

  it('工伤、生育没有个人侧，模板里没有这两列', () => {
    expect(headers()).not.toContain('工伤个人')
    expect(headers()).not.toContain('生育个人')
  })

  it('其他扣款排在个税之后，不在应发合计的求和区间里', () => {
    const head = headers()
    expect(head.indexOf('其他扣款')).toBeGreaterThan(head.indexOf('个税'))
    expect(head.indexOf('其他扣款')).toBeGreaterThan(head.indexOf('应发合计'))
    // 应发合计只由基本工资与补发工资组成。
    expect(head.slice(head.indexOf('基本工资'), head.indexOf('应发合计'))).toEqual(['基本工资', '补发工资'])
  })

  it('实发工资的列名是竖向合并的，标签在分组行里', () => {
    // 上下两行都填一遍在界面上太难看，所以表就是这么做的——解析器要认这种写法。
    const nameRow = (sheetRows()[HEADER_ROW] ?? []).map((cell) => String(cell ?? '').trim())
    const groupRow = (sheetRows()[GROUP_ROW] ?? []).map((cell) => String(cell ?? '').trim())
    const at = groupRow.indexOf('实发工资')
    expect(at).toBeGreaterThan(0)
    expect(nameRow[at]).toBe('')
  })

  it('月份是列名行上方的日期格，能还原成 YYYY-MM', () => {
    const rows = sheetRows()
    const beforeHeader = rows.slice(0, HEADER_ROW).flat().map((cell) => String(cell ?? ''))
    expect(beforeHeader.join()).not.toContain('所属月份')
    // 标题里已经不带月份了。
    expect(readTitleMonth(String(rows[0]?.[0] ?? ''))).toBe(0)
    expect(parseTemporaryPayrollSheet(rows, sheetRows(true)).period).toBe('2026-09')
  })

  it('不给原值时月份仍能从显示值还原', () => {
    expect(parseTemporaryPayrollSheet(sheetRows()).period).toBe('2026-09')
  })

  it('表头里没有日期格式的普通数字不会被当成月份', () => {
    const display = sheetRows().map((row) => [...(row ?? [])]) as CellValue[][]
    const raw = sheetRows(true).map((row) => [...(row ?? [])]) as CellValue[][]
    display[1][0] = null
    raw[1][0] = null
    // 一个未格式化的五位数：显示值与原值相同，说明它只是个数字。
    display[1][1] = '46266'
    raw[1][1] = 46266
    expect(parseTemporaryPayrollSheet(display, raw).period).toBe('')
  })
})

describe('合计行不能被当成人', () => {
  it('空白模板：10 个有名字的人，合计行不在其中', () => {
    const result = parseTemporaryPayrollSheet(sheetRows())
    expect(result.rows).toHaveLength(10)
    expect(result.rows.map((row) => row.name)).not.toContain('合    计')
  })

  it('填上真实金额后，合计行仍然不算人', () => {
    // 合计行在数据区**下方**，「合　计」写在序号列。之前只看姓名列，空表侥幸没事，
    // 填了金额就会多出一个「人」，人数多一个、金额整整翻一倍。
    const rows = sheetRows().map((row) => [...(row ?? [])]) as CellValue[][]
    const head = headers()
    const at = (name: string): number => head.indexOf(name)
    const totalRow = rows.length - 1

    rows[FIRST_DATA_ROW][at('基本工资')] = '4000'
    rows[FIRST_DATA_ROW][at('养老个人')] = '396.16'
    rows[FIRST_DATA_ROW][at('养老单位')] = '792.32'
    rows[totalRow][at('基本工资')] = '4000'
    rows[totalRow][at('养老个人')] = '396.16'
    rows[totalRow][at('养老单位')] = '792.32'

    const result = parseTemporaryPayrollSheet(rows)
    expect(result.rows).toHaveLength(10)
    const summary = summarizeTemporaryPayroll(result.rows)
    // 只有第一个人有金额，合计行没有被重复计入。
    expect(summary.grossPay).toBe(4000)
    expect(summary.personalByItem['pension-enterprise']).toBe(396.16)
  })

  it('没有姓名却有金额、序号列也看不出是合计的行，报提示而不是静默丢掉', () => {
    const rows = withValues(FIRST_DATA_ROW + 1, { 基本工资: 3000 })
    const head = headers()
    rows[FIRST_DATA_ROW + 1][head.indexOf('姓名')] = null
    rows[FIRST_DATA_ROW + 1][head.indexOf('序号')] = null

    const result = parseTemporaryPayrollSheet(rows)
    expect(result.rows.map((row) => row.name)).not.toContain('')
    expect(result.issues.some((issue) => issue.message.includes('没有姓名却有金额'))).toBe(true)
  })
})

describe('数据行解析', () => {
  it('读出姓名、部门、银行账号与金额', () => {
    const rows = withValues(FIRST_DATA_ROW, {
      基本工资: 4000,
      补发工资: 0,
      养老个人: 396.16,
      基本医疗个人: 97.16,
      失业个人: 24.29,
      个税: 12.28,
      养老单位: 792.32,
      基本医疗单位: 340.05,
      失业单位: 24.29,
      工伤单位: 19.43,
      生育单位: 48.58
    })
    const result = parseTemporaryPayrollSheet(rows)
    const first = result.rows[0]
    expect(first.name).toBe('测试1')
    expect(first.earnings.basicSalary).toBe(4000)
    expect(first.personalInsurance['pension-enterprise']).toBe(396.16)
    expect(first.employerInsurance.injury).toBe(19.43)
    expect(result.profilesByRow[0]).toEqual({ department: '教务', bankAccount: '6222000000000000001' })
    // 模板没有大额医疗列，这一项读出来是 0，由核对那层按标准补。
    expect(first.personalInsurance['medical-large'] ?? 0).toBe(0)
  })

  it('证件号码是选填的：全空也照常读出来，不报缺身份', () => {
    const result = parseTemporaryPayrollSheet(sheetRows())
    expect(result.rows).toHaveLength(10)
    expect(result.issues.filter((issue) => issue.code === 'missing-identity')).toEqual([])
    // 但降级要能看见：这 10 个人只能按姓名认。
    expect(summarizeTemporaryPayroll(result.rows).rowsWithoutIdCard).toBe(10)
  })

  it('姓名仍然必填——没有姓名就不是人', () => {
    const rows = withValues(FIRST_DATA_ROW, { 基本工资: 4000 })
    rows[FIRST_DATA_ROW][headers().indexOf('姓名')] = null
    const result = parseTemporaryPayrollSheet(rows)
    expect(result.rows.map((row) => row.name)).not.toContain('')
  })

  it('没有参保开关，如实标注口径降级', () => {
    expect(parseTemporaryPayrollSheet(sheetRows()).hasCoverageFlags).toBe(false)
  })
})

describe('标题月份', () => {
  it('只认月份，不认年份——标题里本来就没有年', () => {
    expect(readTitleMonth('沭阳塘沟高级中学校聘人员9月份工资表')).toBe(9)
    expect(readTitleMonth('某某单位校聘人员12月份工资表')).toBe(12)
    expect(readTitleMonth('校聘人员工资表')).toBe(0)
    expect(readTitleMonth('13月份')).toBe(0)
  })
})
