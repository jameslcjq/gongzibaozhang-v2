import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  db: undefined as DatabaseSync | undefined,
  rows: [] as Array<Record<string, unknown>>,
  failCount: false,
  periodError: undefined as Error | undefined,
  conflictError: undefined as Error | undefined,
  invalidations: 0,
  invalidationError: undefined as Error | undefined,
  licenseChecks: [] as boolean[]
}))
vi.mock('../../src/main/services/licenseService', () => ({ getCachedLicenseStatus: async () => ({ valid: state.licenseChecks.shift() ?? true, message: '测试授权暂停' }) }))

const worksheets = vi.hoisted(() => [
  {
    worksheetId: 'active-salary',
    name: '在职工资',
    fields: [
      { fieldId: 'id-card', name: '证件号码', type: 'text', controlType: 1 },
      { fieldId: 'batch', name: '工资批次编码', type: 'text', controlType: 1 },
      { fieldId: 'name', name: '姓名', type: 'text', controlType: 1 },
      { fieldId: 'amount', name: '岗位工资', type: 'number', controlType: 6 },
      { fieldId: 'year', name: '业务年度', type: 'text', controlType: 1 },
      { fieldId: 'month', name: '月份', type: 'text', controlType: 1 }
    ]
  }
])

vi.mock('electron', () => ({ dialog: { showOpenDialog: vi.fn() } }))
vi.mock('../../src/main/services/township-allowance/townshipAllowance', () => ({
  normalizeTownshipAllowanceImportedRows: async () => undefined
}))
vi.mock('../../src/main/db/metadata', () => ({ readWorksheetMetadata: () => worksheets }))
vi.mock('../../src/main/services/excelWorkbookRows', () => ({
  readWorkbookRows: async () => state.rows,
  findSheetForWorksheet: () => undefined,
  isNumericCell: () => false,
  shouldUseMultiRowConfig: () => false
}))
vi.mock('../../src/main/services/unitSettings', () => ({
  readUnitSettings: async () => ({ unitImportCode: '', unitFullName: '' })
}))
vi.mock('../../src/main/services/monthly-payroll/monthlyPayrollSettings', () => ({
  readMonthlyPayrollSettings: async () => ({ taxField: '补扣工资', dataSourceMode: 'salary-workbook', remoteTownshipAllowance: 0 })
}))
vi.mock('../../src/main/services/monthly-payroll/integratedPayrollRules', () => ({
  applyIntegratedComputedFieldsToRows: () => ({
    recalculatedRows: 0,
    mismatchRows: 0,
    mismatchExamples: []
  })
}))
vi.mock('../../src/main/services/monthly-payroll/monthlyPayrollRuns', () => ({
  markIntegratedPeriodRunsOutdated: async () => undefined
}))
vi.mock('../../src/main/services/monthly-payroll/invalidateWorksheetPayrollRuns', () => ({
  invalidateWorksheetPayrollRuns: async () => {
    state.invalidations += 1
    if (state.invalidationError) throw state.invalidationError
  }
}))
vi.mock('../../src/main/services/monthly-payroll/integratedAutoImportGuard', () => ({
  assertIntegratedAutoImportPeriod: async () => {
    if (state.periodError) throw state.periodError
    return { year: 2026, month: 10 }
  }
}))
vi.mock('../../src/main/services/monthly-payroll/retirementImportConflictGuard', () => ({
  assertNoRetirementImportConflict: async () => {
    if (state.conflictError) throw state.conflictError
  }
}))
vi.mock('../../src/main/db/connection', () => ({
  getDatabase: async () => state.db,
  all: async (_db: unknown, sql: string, params: unknown[] = []) => {
    if (state.failCount && /SELECT COUNT\(\*\) AS total FROM "在职工资"/.test(sql)) {
      throw new Error('模拟计数失败')
    }
    return state.db!.prepare(sql).all(...params)
  },
  get: async (_db: unknown, sql: string, params: unknown[] = []) =>
    state.db!.prepare(sql).get(...params),
  run: async (_db: unknown, sql: string, params: unknown[] = []) => {
    state.db!.prepare(sql).run(...params)
  },
  runWithLastId: async (_db: unknown, sql: string, params: unknown[] = []) => {
    const result = state.db!.prepare(sql).run(...params)
    return { lastId: Number(result.lastInsertRowid), changes: result.changes }
  },
  loadPersonnelStatusIdentitySets: async () => ({ activeIds: new Set(), retiredIds: new Set(), otherIds: new Set() }),
  refreshAllPersonnelStatuses: async () => undefined
}))

import { commitExcelImport } from '../../src/main/services/excelImport'

function salaryRows(): Array<Record<string, unknown>> {
  return state.db!.prepare('SELECT * FROM "在职工资" ORDER BY id').all() as Array<Record<string, unknown>>
}

beforeEach(() => {
  state.rows = []
  state.failCount = false
  state.periodError = undefined
  state.conflictError = undefined
  state.invalidations = 0
  state.invalidationError = undefined
  state.licenseChecks = []
  state.db = new DatabaseSync(':memory:')
  state.db.exec(`
    CREATE TABLE "在职工资" (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      "证件号码" TEXT,
      "工资批次编码" TEXT,
      "姓名" TEXT,
      "岗位工资" REAL,
      "业务年度" TEXT,
      "月份" TEXT,
      md_created_at TEXT,
      md_updated_at TEXT
    );
    CREATE TABLE import_batches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      source_name TEXT,
      worksheet_id TEXT,
      worksheet_name TEXT,
      status TEXT,
      row_count INTEGER,
      message TEXT
    );
    CREATE TABLE import_batch_rows (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      batch_id INTEGER,
      worksheet_name TEXT,
      record_id INTEGER,
      action TEXT,
      previous_values TEXT
    );
    CREATE TABLE import_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      file_name TEXT,
      worksheet_name TEXT,
      ok INTEGER,
      imported_rows INTEGER,
      message TEXT,
      batch_id INTEGER
    );
  `)
})

afterEach(() => state.db?.close())

it('R-GZ-20261013-12: exclusive initialization can call the real import queue while unrelated imports wait', async () => {
  const { withExclusiveBusinessOperation } = await import('../../src/main/services/businessOperationGate')
  let release!: () => void
  let entered!: () => void
  const ready = new Promise<void>(resolve => { entered = resolve })
  const hold = new Promise<void>(resolve => { release = resolve })
  const initialization = withExclusiveBusinessOperation('初始化工资数据', async () => {
    entered(); await hold
    state.rows = [{ 证件号码: 'INIT-OWN', 工资批次编码: '001', 姓名: '测试', 岗位工资: 2000 }]
    return commitExcelImport('initial.xlsx', 'active-salary')
  })
  await ready
  try {
    await expect(commitExcelImport('other.xlsx', 'active-salary')).rejects.toThrow('初始化工资数据')
    expect(salaryRows()).toHaveLength(0)
  } finally { release(); await initialization }
  expect(salaryRows()).toHaveLength(1)
  expect(salaryRows()[0].证件号码).toBe('INIT-OWN')
})

it('R-GZ-20261013-06: imports wait until an active payroll operation completes', async () => {
  const { withPayrollImportQueue } = await import('../../src/main/services/payrollImportQueue')
  let release!: () => void
  const blocker = withPayrollImportQueue(() => new Promise<void>(resolve => { release = resolve }))
  await Promise.resolve()
  state.rows = [{ 证件号码: 'QUEUE-NEW', 工资批次编码: '001', 姓名: '测试', 岗位工资: 2000 }]
  const importing = commitExcelImport('fictional-active.xlsx', 'active-salary')
  try {
    await new Promise(resolve => setTimeout(resolve, 30))
    expect(salaryRows()).toHaveLength(0)
    expect(state.db!.prepare('SELECT COUNT(*) n FROM import_batches').get()!.n).toBe(0)
  } finally { release(); await blocker; await importing }
  expect(salaryRows()).toHaveLength(1)
})

describe('R-GZ-20261013-13 实际工资导入链路', () => {
  it('非空表只追加新人，不覆盖已有人金额', async () => {
    state.db!.prepare('INSERT INTO "在职工资" ("证件号码","工资批次编码","姓名","岗位工资") VALUES (?,?,?,?)')
      .run('ID-OLD', '001', '甲', 1000)
    state.rows = [
      { 证件号码: 'ID-OLD', 工资批次编码: '001', 姓名: '甲', 岗位工资: 9000 },
      { 证件号码: 'ID-NEW', 工资批次编码: '001', 姓名: '乙', 岗位工资: 2000 }
    ]

    const result = await commitExcelImport('fictional-active.xlsx', 'active-salary')

    expect(salaryRows()).toMatchObject([
      { 证件号码: 'ID-OLD', 岗位工资: 1000 },
      { 证件号码: 'ID-NEW', 岗位工资: 2000 }
    ])
    expect(result).toMatchObject({ insertedRows: 1, updatedRows: 0, rowCount: 1 })
    expect(result.message).toContain('跳过已存在 1 行')
    expect(state.invalidations).toBe(1)
  })

  it.each([[false], [true, false]])('R-GZ-20261014-26 授权在排队后或写入前失效时暂停：%j', async (...checks) => {
    state.rows = [{ 证件号码: 'TEST-A', 工资批次编码: '001', 姓名: '虚构人员', 岗位工资: 100 }]
    state.licenseChecks = checks
    await expect(commitExcelImport('fictional-active.xlsx', 'active-salary', { backgroundImport: true } as any)).rejects.toThrow('测试授权暂停')
    expect(salaryRows()).toHaveLength(0)
    expect(state.db!.prepare('SELECT count(*) AS total FROM import_batches').get()).toMatchObject({ total: 0 })
    state.licenseChecks = [true, true]
    await commitExcelImport('fictional-active.xlsx', 'active-salary', { backgroundImport: true } as any)
    expect(salaryRows()).toHaveLength(1)
  })

  it('旧报表失效失败时回滚工资导入', async () => {
    state.rows = [{ 证件号码: 'ID-NEW', 工资批次编码: '001', 姓名: '乙', 岗位工资: 2000 }]
    state.invalidationError = new Error('模拟报表失效失败')

    await expect(commitExcelImport('fictional-active.xlsx', 'active-salary'))
      .rejects.toThrow('模拟报表失效失败')
    expect(salaryRows()).toHaveLength(0)
  })

  it('计数查询失败时仍按非空表处理，不覆盖旧值', async () => {
    state.db!.prepare('INSERT INTO "在职工资" ("证件号码","工资批次编码","姓名","岗位工资") VALUES (?,?,?,?)')
      .run('ID-OLD', '001', '甲', 1000)
    state.rows = [{ 证件号码: 'ID-OLD', 工资批次编码: '001', 姓名: '甲', 岗位工资: 9000 }]
    state.failCount = true

    const result = await commitExcelImport('fictional-active.xlsx', 'active-salary')

    expect(salaryRows()[0]).toMatchObject({ 证件号码: 'ID-OLD', 岗位工资: 1000 })
    expect(result).toMatchObject({ insertedRows: 0, updatedRows: 0, rowCount: 0 })
    expect(result.message).toContain('跳过已存在 1 行')
  })

  it('自动导入期间护栏拒绝时不写入数据', async () => {
    state.rows = [{ 证件号码: 'ID-OLD', 工资批次编码: '001', 姓名: '甲', 岗位工资: 1000 }]
    state.periodError = new Error('旧期间文件禁止导入')

    await expect(commitExcelImport('fictional-old-period.xlsx', 'active-salary', { integratedAutoConfirm: true }))
      .rejects.toThrow('旧期间文件禁止导入')
    expect(salaryRows()).toHaveLength(0)
    expect(state.db!.prepare('SELECT count(*) AS total FROM import_batches').get()).toMatchObject({ total: 0 })
  })

  it('在职退休冲突在建立导入批次前拦截整份文件', async () => {
    state.rows = [{ 证件号码: 'ID-CONFLICT', 工资批次编码: '001', 姓名: '甲', 岗位工资: 1000 }]
    state.conflictError = new Error('在职退休换表冲突')

    await expect(commitExcelImport('fictional-conflict.xlsx', 'active-salary'))
      .rejects.toThrow('在职退休换表冲突')
    expect(salaryRows()).toHaveLength(0)
    expect(state.db!.prepare('SELECT count(*) AS total FROM import_batches').get()).toMatchObject({ total: 0 })
  })
})
