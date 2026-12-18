import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as XLSX from 'xlsx'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ reads: 0 }))

vi.mock('electron', () => ({ shell: { openPath: async () => '' } }))
vi.mock('../../src/main/db/connection', () => ({
  all: async () => [],
  getDatabase: async () => ({}),
  run: async () => undefined
}))
vi.mock('../../src/main/services/excelImport', () => ({ commitExcelImport: async () => ({}) }))
vi.mock('../../src/main/services/personnelExpensePlanPrefill', () => ({
  isPersonnelExpensePlanWorkbook: () => false
}))
vi.mock('../../src/main/config/paths', () => ({
  importFolder: '',
  importSucceededFolder: '',
  importFailedFolder: ''
}))
vi.mock('../../src/main/services/readExternalWorkbook', () => ({
  readExternalWorkbook: async () => {
    state.reads += 1
    if (state.reads === 1) throw new Error('temporary sharing failure')
    const book = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([
      ['身份证号', '姓名', '岗位工资', '薪级工资', '实发工资合计'],
      ['320101199001010011', '张三', 1000, 500, 3000]
    ]), '公办在职')
    return book
  }
}))

import { classifyMonthlyPayrollFile } from '../../src/main/services/excelImportWatcher'

describe('工作簿特征缓存', () => {
  let root = ''

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'workbook-facts-retry-'))
  })

  afterAll(() => rmSync(root, { recursive: true, force: true }))

  it('临时读取失败不缓存，文件签名不变时下一次仍会重试', async () => {
    const filePath = join(root, '中性文件.xlsx')
    writeFileSync(filePath, 'fixed-signature')

    // 同一次分类会经过多个内容判定；第一次读取失败后，后续判定立即重试并恢复。
    expect((await classifyMonthlyPayrollFile(filePath))).toBe('salary')
    expect((await classifyMonthlyPayrollFile(filePath))).toBe('salary')
    expect(state.reads).toBe(2)
  })
})
