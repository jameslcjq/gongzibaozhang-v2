import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * 初始化工资数据的准入规则：**只允许在三张表为空时执行**。
 *
 * 它是首次建账的动作，不是月度更新手段——放行等于允许一键清空核心数据，
 * 三张表成为本地主本之后后果更重。确需重置的正规路径是「先清空三张表，再初始化」：
 * 清空是独立动作、自带操作日志和回收站，破坏性一步单独承担。
 *
 * 这里锁的是"非空必拒、且没有绕过参数"这条规则本身。
 */

const mockState = vi.hoisted(() => ({
  rowCounts: { 在职工资: 0, 退休工资: 0, 其他工资: 0 },
  countQueryShouldFail: false,
  backupAddsRows: false,
  runSqlStatements: [] as string[]
}))

vi.mock('../../src/main/db/connection', () => ({
  getDatabase: async () => ({}),
  all: async (_db: unknown, sql: string) => {
    if (mockState.countQueryShouldFail) throw new Error('database is busy')
    const name = (Object.keys(mockState.rowCounts) as Array<keyof typeof mockState.rowCounts>).find((key) =>
      sql.includes(key)
    )
    return [{ total: name ? mockState.rowCounts[name] : 0 }]
  },
  run: async (_db: unknown, sql: string) => {
    mockState.runSqlStatements.push(sql)
    return undefined
  },
  refreshAllPersonnelStatuses: async () => undefined
}))
vi.mock('../../src/main/db/schema', () => ({ quoteIdentifier: (v: string) => `"${v}"` }))
vi.mock('../../src/main/db/metadata', () => ({
  readWorksheetMetadata: () => [
    { id: '1', name: '在职工资' },
    { id: '2', name: '退休工资' },
    { id: '3', name: '其他工资' }
  ]
}))
vi.mock('../../src/main/services/worksheetTable', () => ({
  tableNameOf: (worksheet: { name: string }) => `"${worksheet.name}"`
}))
vi.mock('../../src/main/services/backup', () => ({ createBackup: async () => {
  if (mockState.backupAddsRows) mockState.rowCounts.在职工资 = 1
  return { filePath: '' }
} }))
vi.mock('../../src/main/services/excelImport', () => ({
  commitExcelImport: async () => ({ id: 1, worksheetName: '在职工资', rowCount: 1 }),
  previewExcelFile: async () => ({ worksheetName: '在职工资', worksheetId: '1', totalRows: 1 })
}))
vi.mock('../../src/main/services/monthly-payroll/monthlyPayrollRuns', () => ({
  listMonthlyPayrollRuns: async () => []
}))
vi.mock('../../src/main/services/operationLog', () => ({
  createOperationBatch: async () => 1,
  logRowsBeforeDelete: async () => undefined
}))

import { initializeIntegratedSalaryData } from '../../src/main/services/integratedSalaryInitialization'
import { withBusinessOperation } from '../../src/main/services/businessOperationGate'

const someFile = [{ filename: 'x.xls', base64: 'AA==' }]

describe('初始化工资数据的准入', () => {
  beforeEach(() => {
    mockState.rowCounts.在职工资 = 0
    mockState.rowCounts.退休工资 = 0
    mockState.rowCounts.其他工资 = 0
    mockState.countQueryShouldFail = false
    mockState.backupAddsRows = false
    mockState.runSqlStatements.length = 0
  })

  it('三张表非空时必须拒绝，并说明重置要先清空', async () => {
    mockState.rowCounts.在职工资 = 188
    mockState.rowCounts.退休工资 = 175
    mockState.rowCounts.其他工资 = 35
    await expect(initializeIntegratedSalaryData(someFile)).rejects.toThrow(/不能重新初始化/)
    await expect(initializeIntegratedSalaryData(someFile)).rejects.toThrow(/先在工资数据页面逐张清空/)
  })

  it('R-GZ-20261013-12: initialization refuses while another write is in flight, then releases after failure', async () => {
    let release!: () => void
    const editing = withBusinessOperation(() => new Promise<void>(resolve => { release = resolve }))
    mockState.rowCounts.在职工资 = 1
    try {
      await expect(initializeIntegratedSalaryData(someFile)).rejects.toThrow('其他业务操作')
      expect(mockState.runSqlStatements).toEqual([])
    } finally { release(); await editing }
    await expect(initializeIntegratedSalaryData(someFile)).rejects.toThrow('不能重新初始化')
    await expect(withBusinessOperation(async () => '可继续')).resolves.toBe('可继续')
  })

  it('只要有一张表非空就拒绝', async () => {
    mockState.rowCounts.其他工资 = 3
    await expect(initializeIntegratedSalaryData(someFile)).rejects.toThrow(/不能重新初始化/)
  })

  it('R-GZ-20261013-12: a late row discovered after backup is never cleared', async () => {
    mockState.backupAddsRows = true
    await expect(initializeIntegratedSalaryData(someFile)).rejects.toThrow('初始化准备期间工资数据已变化')
    expect(mockState.runSqlStatements.some(sql => /DELETE FROM/.test(sql))).toBe(false)
    expect(mockState.rowCounts.在职工资).toBe(1)
  })

  // 关键：不能有"传个参数就放行"的后门——破坏性重置必须走清空那条独立路径
  it('没有任何绕过参数：多传参数照样被拒', async () => {
    mockState.rowCounts.在职工资 = 1
    const withExtraArg = initializeIntegratedSalaryData as unknown as (
      files: unknown,
      options?: unknown
    ) => Promise<unknown>
    await expect(withExtraArg(someFile, { confirmReplaceExisting: true })).rejects.toThrow(
      /不能重新初始化/
    )
    expect(initializeIntegratedSalaryData.length).toBe(1)
  })

  it('无法确认表是否为空时必须停止，且不能执行任何清空语句', async () => {
    mockState.countQueryShouldFail = true

    await expect(initializeIntegratedSalaryData(someFile)).rejects.toThrow(
      '无法确认三张工资表是否为空，请关闭占用程序后重试'
    )
    expect(mockState.runSqlStatements.some((sql) => /\bDELETE\s+FROM\b/i.test(sql))).toBe(false)
  })
})
