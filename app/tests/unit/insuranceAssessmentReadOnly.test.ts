import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import * as XLSX from 'xlsx'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { inspectInsuranceAssessmentWorkbook } from '../../src/main/services/insuranceAssessmentReadOnly'

let root = ''
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'insurance-inspection-')) })
afterEach(() => { rmSync(root, { recursive: true, force: true }) })
function save(sheets: Record<string, unknown[][]>, filename = '无意义名称.xlsx') {
  const workbook = XLSX.utils.book_new()
  for (const [name, rows] of Object.entries(sheets)) XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(rows), name)
  const path = join(root, filename); XLSX.writeFile(workbook, path); return path
}
it('B-READ-01 inspects every sheet, preserves raw amount and source bytes without identifying kind by filename', () => {
  const path = save({ 封面: [['说明']], 明细: [['姓名', '证件号码', '个人应缴费额', '费率'], ['虚构甲', 'TEST-ID', '1.005', '8%']] }, '医疗保险.xlsx')
  const before = readFileSync(path), result = inspectInsuranceAssessmentWorkbook(path)
  expect(readFileSync(path)).toEqual(before)
  expect(result.status).toBe('inspection-only')
  expect(result.sha256).toMatch(/^[a-f0-9]{64}$/)
  expect(result.sheets).toHaveLength(2)
  expect(result.sheets[1].rows[0].cells.personalAmount?.[0].value).toBe('1.005')
  expect(result.sheets[1].rows[0].cells.rate?.[0].value).toBe('8%')
  expect(result.sheets[1].issues.join()).toContain('所属期')
})
it('B-READ-02 retains malformed, blank, negative and duplicate amount columns rather than choosing or coercing', () => {
  const path = save({ 明细: [['姓名', '身份证号', '应缴费额', '个人应缴费额', '个人应缴费额'],
    ['虚构乙', 'TEST-ID', 100, 'not-money', -1.005], ['虚构丙', 'OTHER-ID', '', '', '']] })
  const sheet = inspectInsuranceAssessmentWorkbook(path).sheets[0]
  expect(sheet.issues.join()).toContain('重复列')
  expect(sheet.issues.join()).toContain('保留两列')
  expect(sheet.rows[0].cells.personalAmount?.map(c => c.value)).toEqual(['not-money', -1.005])
  expect(sheet.rows[1].cells.personalAmount?.[0].value).toBe('')
})
it('B-READ-03 recognized empty data never proves completeness; generic amount remains ambiguous', () => {
  const sheet = inspectInsuranceAssessmentWorkbook(save({ 明细: [['姓名', '证件号码', '应缴费额']] })).sheets[0]
  expect(sheet.rows).toHaveLength(0)
  expect(sheet.issues.join()).toContain('无数据')
  expect(sheet.issues.join()).toContain('未明确为个人')
})
it('B-READ-04 preserves formula evidence and flags numeric identity', () => {
  const path = join(root, 'formula.xlsx'), workbook = XLSX.utils.book_new()
  const sheet = XLSX.utils.aoa_to_sheet([['姓名', '身份证号', '个人应缴费额'], ['虚构甲', 123456, 10]])
  sheet.C2.f = '5+5'; XLSX.utils.book_append_sheet(workbook, sheet, '明细'); XLSX.writeFile(workbook, path)
  const row = inspectInsuranceAssessmentWorkbook(path).sheets[0].rows[0]
  expect(row.cells.personalAmount?.[0].formula).toBe('5+5')
  expect(row.issues.join()).toContain('公式')
  expect(row.issues.join()).toContain('数值型证件号码')
})
