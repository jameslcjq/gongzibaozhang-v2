import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as XLSX from 'xlsx'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { readWorkbookRows } from '../../src/main/services/excelWorkbookRows'
import type { WorksheetMeta } from '../../src/shared/types'

describe('普通工作表读取沿用内容识别找到的表头行', () => {
  let root = ''

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'workbook-header-'))
  })

  afterAll(() => rmSync(root, { recursive: true, force: true }))

  const worksheet: WorksheetMeta = {
    worksheetId: 'header-test',
    name: '表头测试',
    fields: ['姓名', '证件号码', '金额'].map((name, index) => ({
      fieldId: `field-${index}`,
      name,
      type: 'text',
      controlType: 1
    }))
  }

  function write(rows: unknown[][]): string {
    const book = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), 'Sheet1')
    const filePath = join(root, `header-${Date.now()}-${Math.random()}.xlsx`)
    XLSX.writeFile(book, filePath)
    return filePath
  }

  it('标题下的合法表头可读取为同样的数据行', async () => {
    const filePath = write([
      ['工资明细导出'],
      ['姓名', '证件号码', '金额'],
      ['张三', '320101199001010011', 100]
    ])

    await expect(readWorkbookRows(filePath, worksheet)).resolves.toEqual([
      { 姓名: '张三', 证件号码: '320101199001010011', 金额: '100' }
    ])
  })

  it('真正的未知字段仍会被拒绝', async () => {
    const filePath = write([
      ['标题'],
      ['姓名', '证件号码', '未登记金额'],
      ['张三', '320101199001010011', 100]
    ])

    await expect(readWorkbookRows(filePath, worksheet)).rejects.toThrow('未登记金额')
  })
})
