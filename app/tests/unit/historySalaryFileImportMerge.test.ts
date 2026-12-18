import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  saveCalls: [] as unknown[][],
  preflightError: undefined as Error | undefined
}))

vi.mock('electron', () => ({
  dialog: { showOpenDialog: async () => ({ canceled: false, filePaths: ['fictional-retired.xlsx'] }) }
}))
vi.mock('../../src/main/services/worksheetInference', () => ({
  inferWorksheet: async () => ({ worksheet: { worksheetId: 'retired', name: '退休工资', fields: [] } })
}))
vi.mock('../../src/main/services/worksheetTable', () => ({
  getWorksheetByName: () => ({
    worksheetId: 'retired',
    name: '退休工资',
    fields: [
      { fieldId: 'year', name: '业务年度', type: 'text', controlType: 1 },
      { fieldId: 'month', name: '月份', type: 'text', controlType: 1 },
      { fieldId: 'name', name: '姓名', type: 'text', controlType: 1 },
      { fieldId: 'id', name: '证件号码', type: 'text', controlType: 1 },
      { fieldId: 'category', name: '工资类别名称', type: 'text', controlType: 1 }
    ]
  })
}))
vi.mock('../../src/main/db/schema', () => ({
  getWorksheetLocalColumns: (worksheet: { fields: Array<{ name: string }> }) =>
    worksheet.fields.map((field) => ({ field, columnName: field.name }))
}))
vi.mock('../../src/main/services/excelWorkbookRows', () => ({
  readWorkbookRows: async () => [{
    业务年度: 2025,
    月份: 12,
    单位编码: 'fictional-unit',
    单位名称: '测试学校',
    姓名: '测试退休人员',
    证件号码: 'TEST-RETIRED-001',
    工资类别名称: '退休'
  }]
}))
vi.mock('../../src/main/services/unitSettings', () => ({
  readUnitSettings: async () => ({ unitImportCode: 'fictional-unit', unitFullName: '测试学校' })
}))
vi.mock('../../src/main/services/historySalary', () => ({
  historyUnitKey: (code: string, name: string) => `${code}|${name}`,
  listHistorySalaryPeriods: async () => [],
  assertHistoryPeriodsWritable: async () => {
    if (state.preflightError) throw state.preflightError
  },
  savePeriod: async (...args: unknown[]) => { state.saveCalls.push(args) }
}))

import { importHistorySalaryFiles } from '../../src/main/services/historySalaryFileImport'

beforeEach(() => {
  state.saveCalls = []
  state.preflightError = undefined
})

describe('R-GZ-20261013-15 历史工资文件分类替换', () => {
  it('退休文件只声明替换退休文件类型，不覆盖同月在职', async () => {
    await importHistorySalaryFiles()
    expect(state.saveCalls).toHaveLength(1)
    expect(state.saveCalls[0][6]).toEqual({ replaceSalaryTypeIds: ['file-退休工资'] })
  })

  it('任一月份预检被拒绝时，在写入第一个月份前整体中止', async () => {
    state.preflightError = new Error('2025年12月 历史工资已封存')
    await expect(importHistorySalaryFiles()).rejects.toThrow('已封存')
    expect(state.saveCalls).toHaveLength(0)
  })
})
