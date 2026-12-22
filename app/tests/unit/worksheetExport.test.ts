import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  outputName: '',
  writtenPath: '',
  writtenRows: [] as unknown[][]
}))

vi.mock('../../src/main/db/connection', () => ({
  getDatabase: async () => ({}),
  all: async () => [{ id: 1, name_col: '张三', hidden_col: '不导出' }]
}))
vi.mock('../../src/main/db/schema', () => ({
  getWorksheetLocalColumns: () => [
    { field: { name: '姓名' }, columnName: 'name_col' },
    { field: { name: '内部字段' }, columnName: 'hidden_col' }
  ]
}))
vi.mock('../../src/main/config/paths', () => ({
  getUniqueDataOutputPath: (fileName: string) => {
    state.outputName = fileName
    return `D:/数据输出/${fileName}`
  }
}))
vi.mock('../../src/main/services/excelIo', () => ({
  writeAoaWorkbook: async (destination: string | (() => string), _sheet: string, rows: unknown[][]) => {
    state.writtenPath = typeof destination === 'function' ? destination() : destination
    state.writtenRows = rows
    return state.writtenPath
  }
}))
vi.mock('../../src/main/services/worksheetTable', () => ({
  getWorksheetById: () => ({
    worksheetId: 'sheet-1',
    name: '工资明细',
    fields: [
      { name: '姓名', displayOrder: 0 },
      { name: '内部字段', displayOrder: 1, hidden: true }
    ]
  }),
  tableNameOf: () => '"工资明细"'
}))
vi.mock('../../src/main/services/worksheetRecords', () => ({ getViewCondition: () => '' }))

import { exportWorksheetToExcel } from '../../src/main/services/worksheetExport'

describe('普通工作表导出', () => {
  beforeEach(() => {
    state.outputName = ''
    state.writtenPath = ''
    state.writtenRows = []
  })

  it('使用统一数据输出路径和带时间的防重名文件名', async () => {
    const result = await exportWorksheetToExcel('sheet-1')
    expect(state.outputName).toMatch(/^工资明细_\d{8}_\d{6}\.xlsx$/)
    expect(state.writtenPath).toBe(`D:/数据输出/${state.outputName}`)
    expect(state.writtenRows).toEqual([['姓名'], ['张三']])
    expect(result).toEqual({ filePath: state.writtenPath, rowCount: 1 })
  })
})
