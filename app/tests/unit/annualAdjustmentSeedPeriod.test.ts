import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  period: { year: 2025, month: 12 },
  periodError: undefined as Error | undefined,
  salaryInsertSql: '',
  salaryInsertParams: [] as unknown[],
  invalidations: 0,
  invalidationError: undefined as Error | undefined
}))

const fields = [
  '业务年度',
  '月份',
  '姓名',
  '证件号码',
  '工资批次编码',
  '工资批次名称',
  '岗位工资'
]
const worksheet = {
  worksheetId: 'active-salary',
  name: '在职工资',
  fields: fields.map((name, index) => ({ fieldId: `field-${index}`, name, type: 'text', controlType: 1 }))
}

vi.mock('electron', () => ({ app: { getPath: () => '', isPackaged: true, getName: () => '测试', setPath: () => undefined } }))
vi.mock('../../src/main/config/paths', () => ({
  getDataPath: (...parts: string[]) => parts.join('/'),
  getUniqueDataOutputPath: (...parts: string[]) => parts.join('/')
}))
vi.mock('../../src/main/services/localSalaryCycle', () => ({
  resolveCurrentSalaryPeriod: async () => {
    if (state.periodError) throw state.periodError
    return state.period
  }
}))
vi.mock('../../src/main/services/worksheetTable', () => ({
  getWorksheetByName: () => worksheet,
  tableNameOf: () => '"在职工资"'
}))
vi.mock('../../src/main/db/schema', () => ({
  getWorksheetLocalColumns: () => worksheet.fields.map((field) => ({ field, columnName: field.name })),
  quoteIdentifier: (name: string) => `"${name}"`
}))
vi.mock('../../src/main/services/unitSettings', () => ({
  readUnitSettings: async () => ({ unitImportCode: 'fictional-unit', unitFullName: '测试学校' })
}))
vi.mock('../../src/main/services/monthly-payroll/monthlyPayrollSettings', () => ({
  readMonthlyPayrollSettings: async () => ({ taxField: '补扣工资' })
}))
vi.mock('../../src/main/services/monthly-payroll/integratedPayrollRules', () => ({
  applyIntegratedComputedFieldsForUpdate: () => undefined,
  applyIntegratedComputedFieldsToRows: () => undefined
}))
vi.mock('../../src/main/services/monthly-payroll/invalidateWorksheetPayrollRuns', () => ({
  invalidateWorksheetPayrollRuns: async () => {
    state.invalidations += 1
    if (state.invalidationError) throw state.invalidationError
  }
}))
vi.mock('../../src/main/db/connection', () => ({
  getDatabase: async () => ({}),
  all: async (_db: unknown, sql: string) => sql.includes('COUNT(*)') ? [{ total: 0 }] : [],
  run: async () => undefined,
  runWithLastId: async (_db: unknown, sql: string, params: unknown[] = []) => {
    if (sql.includes('INSERT INTO "在职工资"')) {
      state.salaryInsertSql = sql
      state.salaryInsertParams = params
    }
    return { lastId: 1, changes: 1 }
  },
  refreshAllPersonnelStatuses: async () => undefined
}))

import { seedIntegratedActiveFromSalarySummary } from '../../src/main/services/annualAdjustmentHelpers'

beforeEach(() => {
  state.period = { year: 2025, month: 12 }
  state.periodError = undefined
  state.salaryInsertSql = ''
  state.salaryInsertParams = []
  state.invalidations = 0
  state.invalidationError = undefined
})

describe('R-GZ-20261013-14 五险一金种子行期间', () => {
  it('在职表为空但其他工资表有数据时，使用三表当前期间', async () => {
    const inserted = await seedIntegratedActiveFromSalarySummary({
      active: {},
      survivor: {},
      activePeople: [{
        idCard: 'TEST-ID-001',
        name: '测试人员',
        account: '',
        rowNumber: 1,
        values: { 岗位工资: 1234 }
      }],
      survivorPeople: []
    }, [])

    expect(inserted).toBe(1)
    expect(state.salaryInsertSql).toContain('"业务年度"')
    expect(state.salaryInsertSql).toContain('"月份"')
    expect(state.salaryInsertParams).toContain(2025)
    expect(state.salaryInsertParams).toContain(12)
    expect(state.invalidations).toBe(1)
  })

  it('旧报表失效失败时中止五险一金种子写入', async () => {
    state.invalidationError = new Error('模拟报表失效失败')

    await expect(seedIntegratedActiveFromSalarySummary({
      active: {}, survivor: {}, survivorPeople: [],
      activePeople: [{ idCard: 'TEST-ID-004', name: '测试人员四', account: '', rowNumber: 1, values: {} }]
    }, [])).rejects.toThrow('模拟报表失效失败')
  })

  it('三张表全空时才回退到当前自然月', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 0, 15))
    state.periodError = new Error('三张工资表里没有数据，无法判断当前月份。')
    try {
      await seedIntegratedActiveFromSalarySummary({
        active: {}, survivor: {}, survivorPeople: [],
        activePeople: [{ idCard: 'TEST-ID-002', name: '测试人员二', account: '', rowNumber: 1, values: {} }]
      }, [])
      expect(state.salaryInsertParams).toContain(2026)
      expect(state.salaryInsertParams).toContain(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('三张表混月或期间无效时不用自然月掩盖错误', async () => {
    state.periodError = new Error('三张工资表里同时存在多个月份')
    await expect(seedIntegratedActiveFromSalarySummary({
      active: {}, survivor: {}, survivorPeople: [],
      activePeople: [{ idCard: 'TEST-ID-003', name: '测试人员三', account: '', rowNumber: 1, values: {} }]
    }, [])).rejects.toThrow('同时存在多个月份')
    expect(state.salaryInsertSql).toBe('')
  })
})
