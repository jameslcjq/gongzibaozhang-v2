import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as XLSX from 'xlsx'
import { afterAll, describe, expect, it, vi } from 'vitest'

const root = mkdtempSync(join(tmpdir(), 'gzbz-salary-excel-'))
const used = new Set<string>()

vi.mock('../../src/main/config/paths', () => ({
  getUniqueDataOutputPath: (fileName: string) => {
    let candidate = join(root, fileName)
    for (let index = 1; used.has(candidate); index += 1) candidate = join(root, fileName.replace('.xlsx', `(${index}).xlsx`))
    used.add(candidate)
    return candidate
  }
}))
vi.mock('../../src/main/services/unitSettings', () => ({ readUnitSettings: async () => ({ unitFullName: '沭阳塘沟高级中学' }) }))
vi.mock('../../src/main/services/monthly-payroll/integratedSalaryPrint', () => ({
  loadIntegratedSalaryPrintSheets: async () => [
    {
      name: '在职工资',
      rows: [['沭阳塘沟高级中学 2026年9月在职工资'], ['序号', '姓名', '岗位工资', '实发合计'], [1, '甲', 2145, 5207.22], ['合计', '', 2145, 5207.22]],
      merges: ['A1:D1'],
      columnWidths: [70, 70, 70, 70]
    },
    {
      name: '退休工资',
      rows: [['沭阳塘沟高级中学 2026年9月退休工资'], ['序号', '姓名', '住房补贴'], [1, '乙', 1610], ['合计', '', 1610]],
      merges: ['A1:C1']
    }
  ]
}))

import { exportIntegratedSalaryExcel } from '../../src/main/services/monthly-payroll/integratedSalaryExcelExport'

afterAll(() => rmSync(root, { recursive: true, force: true }))

describe('工资报账页导出 Excel（本地数据模式）', () => {
  it('与打印同一份数据：每张表一个工作表，保留标题合并与合计行，金额是数值', async () => {
    const result = await exportIntegratedSalaryExcel({ year: 2026, month: 9 })
    expect(result.filePath).toContain('工资表_沭阳塘沟高级中学_2026-09.xlsx')
    expect(result.sheetNames).toEqual(['在职工资', '退休工资'])
    const workbook = XLSX.readFile(result.filePath)
    expect(workbook.SheetNames).toEqual(['在职工资', '退休工资'])
    const sheet = workbook.Sheets['在职工资']
    expect(sheet['!merges']?.map((range) => XLSX.utils.encode_range(range))).toEqual(['A1:D1'])
    const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1 })
    expect(rows[1]).toEqual(['序号', '姓名', '岗位工资', '实发合计'])
    expect(rows[3][0]).toBe('合计')
    expect(typeof sheet.D4.v).toBe('number')
    expect(sheet.D4.v).toBe(5207.22)
  })

  it('再次导出不覆盖上一份', async () => {
    const first = await exportIntegratedSalaryExcel({ year: 2026, month: 9 })
    const second = await exportIntegratedSalaryExcel({ year: 2026, month: 9 })
    expect(second.filePath).not.toBe(first.filePath)
  })
})
