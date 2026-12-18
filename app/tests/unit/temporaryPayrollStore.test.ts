import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as XLSX from 'xlsx'
import declarationFixture from '../fixtures/social-declaration-2026-09.json'
import templateFixture from '../fixtures/temporary-payroll-template-v1.json'

/**
 * 临时人员工资表的落库与关卡，跑在真实 sqlite 上，只替换数据库连接、单位设置和
 * 工作簿读取三处外部依赖，解析器、建表语句、服务逻辑都是实际那一套。
 *
 * 重点验证两条最容易被「顺手统一」掉的规则：
 *
 *   1. **增量更新并保留版本**（与三张工资表的「非空只增不改」相反，是故意的）；
 *   2. **界面与后台走同一道关卡**——9 月那张差 61.10 的凭证，就是因为拦截只挂在界面上。
 */

const state = vi.hoisted(() => ({
  db: undefined as DatabaseSync | undefined,
  workbooks: new Map<string, unknown>(),
  workbookReads: 0
}))

vi.mock('../../src/main/config/paths', () => ({
  getTempPath: () => '/unused-temporary-payroll-test',
  getSalaryPeriodOutputPath: () => '/unused-temporary-payroll-test',
  getUniqueDataOutputPath: () => '/unused-temporary-payroll-test'
}))
vi.mock('../../src/main/db/connection', () => ({
  getDatabase: async () => state.db,
  all: async (_db: unknown, sql: string, params: unknown[] = []) => state.db!.prepare(sql).all(...(params as [])),
  get: async (_db: unknown, sql: string, params: unknown[] = []) => state.db!.prepare(sql).get(...(params as [])),
  run: async (_db: unknown, sql: string, params: unknown[] = []) => {
    state.db!.prepare(sql).run(...(params as []))
  },
  runWithLastId: async (_db: unknown, sql: string, params: unknown[] = []) => {
    const result = state.db!.prepare(sql).run(...(params as []))
    return { lastId: Number(result.lastInsertRowid), changes: result.changes }
  }
}))
const taxScope = vi.hoisted(() => ({ value: undefined as any }))
vi.mock('../../src/main/services/temporary-payroll/temporaryStaffOutputScope', async importOriginal => { const actual=await importOriginal<typeof import('../../src/main/services/temporary-payroll/temporaryStaffOutputScope')>(); return {...actual,readSavedPayrollTaxScope:async()=>taxScope.value} })
const unitState = vi.hoisted(() => ({
  largeMedicalMonthlyRate: 5,
  schoolHireSalaryPeriodMode: 'current-month' as 'current-month' | 'previous-month'
}))
vi.mock('../../src/main/services/unitSettings', () => ({
  readUnitSettings: async () => ({
    unitImportCode: '019124',
    unitFullName: '沭阳塘沟高级中学',
    hasTemporaryStaff: true,
    largeMedicalMonthlyRate: unitState.largeMedicalMonthlyRate,
    schoolHireSalaryPeriodMode: unitState.schoolHireSalaryPeriodMode
  })
}))
vi.mock('../../src/main/services/historySalary', () => ({
  historyUnitKey: (code: string, name: string) => `${code}|${name}`
}))
vi.mock('../../src/main/services/localSalaryCycle', () => ({
  resolveCurrentSalaryPeriod: async () => ({ year: 2026, month: 9 })
}))
vi.mock('../../src/main/services/readExternalWorkbook', () => ({
  readExternalWorkbook: async (filePath: string) => {
    state.workbookReads += 1
    const workbook = state.workbooks.get(filePath)
    if (!workbook) throw new Error(`测试未准备这个文件：${filePath}`)
    return workbook
  }
}))

import { ensureHistorySalarySchema } from '../../src/main/db/historySalarySchema'
import { ensureTemporaryPayrollSchema } from '../../src/main/db/temporaryPayrollSchema'
import {
  commitTemporaryPayrollImport as commitRawTemporaryImport,
  listTemporaryPayrollPeriods,
  previewTemporaryPayrollImport,
  readTemporaryPayrollTotals
} from '../../src/main/services/temporary-payroll/temporaryPayrollStore'
import {
  assertTemporaryPayrollReconciled,
  runTemporaryPayrollReconcile
} from '../../src/main/services/temporary-payroll/temporaryPayrollReconcileService'

// 新契约：每次测试导入均先取得完整差异预览，再确认同一计划。
async function commitTemporaryPayrollImport(path:string,period?:string) {
 const p=await previewTemporaryPayrollImport(path,period)
 return commitRawTemporaryImport(path,period,{previewId:p.previewId,expectedVersion:p.existingVersion,sourceContentHash:p.sourceContentHash,confirmReplaceManualEdits:true})
}

const templateRows = templateFixture.rows as unknown[][]
const declarationRows = declarationFixture.rows as unknown[][]

function registerWorkbook(filePath: string, rows: unknown[][], sheetName: string): void {
  const workbook = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(rows as never[][]), sheetName)
  state.workbooks.set(filePath, workbook)
}

/** 在真实模板的列名行下方插入数据行，列位置完全按模板来。 */
function templateWith(period: string, ...people: Array<Record<string, string | number>>): unknown[][] {
  const rows = templateRows.map((row) => [...row])
  const monthAt = rows.findIndex((row) =>
    row.some((cell) => String(cell ?? '').replace(/\s/g, '').startsWith('所属月份'))
  )
  const labelAt = rows[monthAt].findIndex((cell) =>
    String(cell ?? '').replace(/\s/g, '').startsWith('所属月份')
  )
  rows[monthAt][labelAt + 1] = period
  const headerAt = rows.findIndex((row) => row.some((cell) => String(cell ?? '').trim() === '证件号码'))
  const headers = rows[headerAt].map((cell) => String(cell ?? '').trim())
  for (const person of people) {
    const row: unknown[] = new Array(headers.length).fill(null)
    for (const [label, value] of Object.entries(person)) {
      const at = headers.indexOf(label)
      if (at < 0) throw new Error(`模板里没有这一列：${label}`)
      row[at] = String(value)
    }
    rows.splice(headerAt + 1, 0, row)
  }
  return rows
}

/** 去掉六个「是否参加…」列名，模拟精简后的模板。 */
function withoutCoverageColumns(rows: unknown[][]): unknown[][] {
  const copy = rows.map((row) => [...row])
  const headerAt = copy.findIndex((row) => row.some((cell) => String(cell ?? '').trim() === '证件号码'))
  copy[headerAt] = copy[headerAt].map((cell) =>
    String(cell ?? '').trim().startsWith('是否参加') ? null : cell
  )
  return copy
}

/** 精简版确实没有大额医疗列；不能再用显式 0 模拟缺失来源。 */
function withoutLargeMedicalColumns(rows: unknown[][]): unknown[][] {
  const copy = rows.map((row) => [...row])
  const headerAt = copy.findIndex((row) => row.some((cell) => String(cell ?? '').trim() === '证件号码'))
  copy[headerAt] = copy[headerAt].map((cell) => /^(大额医疗个人|大额医疗单位)$/.test(String(cell ?? '').trim()) ? null : cell)
  return copy
}

// 旧版已导入的缺列样本，验证升级后核对兼容性；新版录入的空白金额按0保存。
function restoreLegacyLargeMedicalMissing(): void {
  for (const record of state.db!.prepare('SELECT id,amount_sources_json FROM temporary_payroll_records').all()) {
    const sources = JSON.parse(String(record.amount_sources_json))
    sources['personalInsurance.medical-large'] = 'missing'
    sources['employerInsurance.medical-large'] = 'missing'
    state.db!.prepare('UPDATE temporary_payroll_records SET amount_sources_json=? WHERE id=?').run(JSON.stringify(sources), record.id)
  }
}

/** 9 月那 5 名临时人员：养老基数 24,760，医疗与失业基数 24,289。 */
const 临时五人 = [
  { 姓名: '甲', 证件号码: '320000199001010011', 基本工资: 4000, 养老个人: 396.16, 基本医疗个人: 97.16, 大额医疗个人: 5, 失业个人: 24.29, 养老单位: 792.32, 基本医疗单位: 340.05, 大额医疗单位: 5, 失业单位: 24.29, 工伤单位: 19.43, 生育单位: 48.58, 是否参加养老保险: '是', 是否参加医疗保险: '是', 是否参加失业保险: '是', 是否参加工伤保险: '是', 是否参加生育保险: '是' },
  { 姓名: '乙', 证件号码: '320000199001010029', 基本工资: 4000, 养老个人: 396.16, 基本医疗个人: 97.16, 大额医疗个人: 5, 失业个人: 24.29, 养老单位: 792.32, 基本医疗单位: 340.05, 大额医疗单位: 5, 失业单位: 24.29, 工伤单位: 19.43, 生育单位: 48.58, 是否参加养老保险: '是', 是否参加医疗保险: '是', 是否参加失业保险: '是', 是否参加工伤保险: '是', 是否参加生育保险: '是' },
  { 姓名: '丙', 证件号码: '320000199001010037', 基本工资: 4000, 养老个人: 396.16, 基本医疗个人: 97.16, 大额医疗个人: 5, 失业个人: 24.29, 养老单位: 792.32, 基本医疗单位: 340.05, 大额医疗单位: 5, 失业单位: 24.29, 工伤单位: 19.43, 生育单位: 48.58, 是否参加养老保险: '是', 是否参加医疗保险: '是', 是否参加失业保险: '是', 是否参加工伤保险: '是', 是否参加生育保险: '是' },
  { 姓名: '丁', 证件号码: '320000199001010045', 基本工资: 4000, 养老个人: 396.16, 基本医疗个人: 97.16, 大额医疗个人: 5, 失业个人: 24.29, 养老单位: 792.32, 基本医疗单位: 340.05, 大额医疗单位: 5, 失业单位: 24.29, 工伤单位: 19.43, 生育单位: 48.58, 是否参加养老保险: '是', 是否参加医疗保险: '是', 是否参加失业保险: '是', 是否参加工伤保险: '是', 是否参加生育保险: '是' },
  { 姓名: '戊', 证件号码: '320000199001010053', 基本工资: 4000, 养老个人: 396.16, 基本医疗个人: 97.14, 大额医疗个人: 5, 失业个人: 24.29, 养老单位: 792.32, 基本医疗单位: 340.03, 大额医疗单位: 5, 失业单位: 24.29, 工伤单位: 19.44, 生育单位: 48.57, 是否参加养老保险: '是', 是否参加医疗保险: '是', 是否参加失业保险: '是', 是否参加工伤保险: '是', 是否参加生育保险: '是' }
]

/** 按「征收项目｜征收品目」里的关键字剔除申报行，模拟申报文件漏了某一组。 */
function withoutItems(rows: unknown[][], ...keywords: string[]): unknown[][] {
  const header = rows[0].map((cell) => String(cell ?? '').trim())
  const projectAt = header.indexOf('征收项目')
  const itemAt = header.indexOf('征收品目')
  if (projectAt < 0 || itemAt < 0) throw new Error('申报样本里没有征收项目/征收品目列')
  const normalize = (value: unknown) =>
    String(value ?? '').replace(/\s+/g, '').replace(/[（）]/g, (char) => (char === '（' ? '(' : ')'))
  return rows.filter((row, index) => {
    if (index === 0) return true
    const text = `${normalize(row[projectAt])}|${normalize(row[itemAt])}`
    return !keywords.some((keyword) => text.includes(normalize(keyword)))
  })
}

/** 工资批次编码带上：一个人可以有多条行（数币卡人员的交通费走 002），人数必须按人算。 */
function seedActiveSalary(
  rows: Array<{ idCard: string; name?: string; batch?: string; pension: number; annuity: number; medical: number; unemployment: number; housing: number; tax: number }>
): void {
  state.db!.exec(`CREATE TABLE IF NOT EXISTS 在职工资 (
    id INTEGER PRIMARY KEY AUTOINCREMENT, 证件号码 TEXT, 姓名 TEXT, 工资批次编码 TEXT, 养老保险缴费 REAL, 职业年金缴费 REAL,
    医疗保险 REAL, 失业保险 REAL, 公积金 REAL, 补扣工资 REAL, 当月个人所得税 REAL DEFAULT 0)`)
  for (const row of rows) {
    state.db!
      .prepare('INSERT INTO 在职工资 (证件号码, 姓名, 工资批次编码, 养老保险缴费, 职业年金缴费, 医疗保险, 失业保险, 公积金, 补扣工资) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(row.idCard, row.name ?? '', row.batch ?? '001', row.pension, row.annuity, row.medical, row.unemployment, row.housing, row.tax)
  }
}

/** 241 个在职人员，合计与 9 月历史快照一致，最后一人可按需要剔除来模拟「漏一个人」。 */
function seedActiveFrom241(count: number): void {
  const rows = Array.from({ length: count }, (_, index) => ({
    idCard: `A${String(index).padStart(6, '0')}`,
    name: `在职${index}`,
    pension: 0,
    annuity: 0,
    medical: 0,
    unemployment: 0,
    housing: 0,
    tax: 0
  }))
  // 合计值直接落在第一行，人数与金额分开构造，便于单独验证人数关卡。
  const full = count === 241
  rows[0] = {
    idCard: 'A000000',
    name: '在职0',
    pension: full ? 117124 : 116554,
    annuity: full ? 58562 : 58277,
    medical: full ? 30486 : 30338.5,
    unemployment: full ? 7320.9 : 7285.28,
    housing: 229444,
    tax: 163.53
  }
  seedActiveSalary(rows)
}

beforeEach(async () => {
  taxScope.value=undefined
  unitState.largeMedicalMonthlyRate = 5
  state.db = new DatabaseSync(':memory:')
  state.db.exec('PRAGMA foreign_keys = ON')
  state.db.exec(`CREATE TABLE operation_batches(id INTEGER PRIMARY KEY,kind TEXT,meta_json TEXT);
    CREATE TABLE app_settings (key TEXT PRIMARY KEY, value TEXT, updated_at TEXT);
    INSERT INTO app_settings (key, value) VALUES ('monthly-payroll', '{"dataSourceMode":"integrated","taxField":"补扣工资"}')`)
  state.workbooks.clear()
  state.workbookReads = 0
  await ensureHistorySalarySchema(state.db as never)
  await ensureTemporaryPayrollSchema(state.db as never)
  registerWorkbook('/declaration.xls', declarationRows, 'Sheet1')
})

afterEach(() => {
  state.db?.close()
  state.db = undefined
})

describe('临时人员工资表导入', () => {
  it('首次导入：明细入库，版本为 1', async () => {
    seedActiveFrom241(241)
    registerWorkbook('/t1.xlsx', templateWith('2026-09', ...临时五人), '临时人员工资')
    const result = await commitTemporaryPayrollImport('/t1.xlsx')
    expect(result).toMatchObject({ period: '2026-09', importVersion: 1, peopleCount: 5, replacedVersion: 0 })

    const totals = await readTemporaryPayrollTotals('2026-09')
    expect(totals.personal['pension-enterprise']).toBe(1980.8)
    expect(totals.employer.injury).toBe(97.16)
    expect(totals.headcount['pension-enterprise']).toBe(5)
  })

  it('同月再导入：整月覆盖名单、旧版本保留，金额不累加', async () => {
    seedActiveFrom241(241)
    registerWorkbook('/t1.xlsx', templateWith('2026-09', ...临时五人), '临时人员工资')
    await commitTemporaryPayrollImport('/t1.xlsx')

    // 第二版少一个人：按新表整月覆盖名单，缺席者从当月移除，旧版本仍完整保留。
    registerWorkbook('/t2.xlsx', templateWith('2026-09', ...临时五人.slice(0, 4)), '临时人员工资')
    const second = await commitTemporaryPayrollImport('/t2.xlsx')
    expect(second).toMatchObject({ importVersion: 2, peopleCount: 4, replacedVersion: 1 })

    const totals = await readTemporaryPayrollTotals('2026-09')
    expect(totals.peopleCount).toBe(4)
    expect(totals.personal['pension-enterprise']).toBe(1584.64)

    const retained = state.db!.prepare(
      'SELECT name, pension_personal FROM temporary_payroll_records WHERE period_id=(SELECT id FROM temporary_payroll_periods WHERE is_current=1) AND id_card=?'
    ).get(临时五人[4].证件号码)
    expect(retained).toBeUndefined()

    // 旧版本原样留着，只是不再生效。
    const versions = state.db!
      .prepare('SELECT import_version, is_current, people_count FROM temporary_payroll_periods ORDER BY import_version')
      .all() as Array<{ import_version: number; is_current: number; people_count: number }>
    expect(versions).toEqual([
      { import_version: 1, is_current: 0, people_count: 5 },
      { import_version: 2, is_current: 1, people_count: 4 }
    ])
    // 同月只能有一条生效版本，靠部分唯一索引兜着。
    expect(versions.filter((row) => row.is_current === 1)).toHaveLength(1)
  })

  it('人员增减在预览里列明，不因某人消失就悄悄忽略', async () => {
    seedActiveFrom241(241)
    registerWorkbook('/t1.xlsx', templateWith('2026-09', ...临时五人), '临时人员工资')
    await commitTemporaryPayrollImport('/t1.xlsx')

    registerWorkbook(
      '/t2.xlsx',
      templateWith('2026-09', ...临时五人.slice(0, 4), { 姓名: '新来', 证件号码: '320000199001010061', 基本工资: 3000 }),
      '临时人员工资'
    )
    const preview = await previewTemporaryPayrollImport('/t2.xlsx')
    expect(preview.addedPeople).toEqual(['新来|320000199001010061'])
    expect(preview.removedPeople).toEqual([`${临时五人[4].姓名}|${临时五人[4].证件号码}`])
    expect(preview.existingVersion).toBe(1)
  })

  it('与当月在职人员身份重叠要拦住：同一个人不能两边都算', async () => {
    seedActiveSalary([
      { idCard: '320000199001010011', name: '甲', pension: 0, annuity: 0, medical: 0, unemployment: 0, housing: 0, tax: 0 }
    ])
    registerWorkbook('/t1.xlsx', templateWith('2026-09', ...临时五人), '临时人员工资')
    const preview = await previewTemporaryPayrollImport('/t1.xlsx')
    expect(preview.blockers.join()).toContain('与当月在职人员身份重叠')
    await expect(commitTemporaryPayrollImport('/t1.xlsx')).rejects.toThrow('身份重叠')
  })

  it('同月证件号码重复要拦住', async () => {
    seedActiveFrom241(241)
    registerWorkbook('/t1.xlsx', templateWith('2026-09', 临时五人[0], 临时五人[0]), '临时人员工资')
    const preview = await previewTemporaryPayrollImport('/t1.xlsx')
    expect(preview.blockers.join()).toContain('证件号码重复')
  })

  it('表内合计不平要拦住，不按算出的值悄悄改掉', async () => {
    seedActiveFrom241(241)
    registerWorkbook(
      '/t1.xlsx',
      templateWith('2026-09', { ...临时五人[0], 实发工资: 1 }),
      '临时人员工资'
    )
    const preview = await previewTemporaryPayrollImport('/t1.xlsx')
    expect(preview.issues.map((issue) => issue.code)).toContain('net-pay-mismatch')
    await expect(commitTemporaryPayrollImport('/t1.xlsx')).rejects.toThrow('不通过校验')
  })

  it('R-GZ-20261017-WF: 来源未填期间时使用正式工资当前期，不取电脑月份', async () => {
    seedActiveFrom241(241)
    registerWorkbook('/t1.xlsx', templateWith('', 临时五人[0]), '临时人员工资')
    const preview = await previewTemporaryPayrollImport('/t1.xlsx')
    expect(preview.period).toBe('2026-09')
    expect(preview.blockers).toEqual([])
    const result = await commitTemporaryPayrollImport('/t1.xlsx')
    expect(result.period).toBe('2026-09')
  })

  it('原始文件的绝对路径只进本机表，业务表里没有它', async () => {
    seedActiveFrom241(241)
    registerWorkbook('/import/临时人员工资表.xlsx', templateWith('2026-09', ...临时五人), '临时人员工资')
    await commitTemporaryPayrollImport('/import/临时人员工资表.xlsx')

    const local = state.db!.prepare('SELECT role, absolute_path FROM temporary_payroll_local_files').all()
    expect(local).toEqual([{ role: 'source', absolute_path: '/import/临时人员工资表.xlsx' }])
    const period = state.db!
      .prepare('SELECT source_file_name FROM temporary_payroll_periods WHERE is_current = 1')
      .get() as { source_file_name: string }
    // 业务表只留文件名做追溯，绝对路径在另一台机器上没有意义。
    expect(period.source_file_name).toBe('临时人员工资表.xlsx')
  })

  it('期间列表只返回当前生效版本', async () => {
    seedActiveFrom241(241)
    registerWorkbook('/t1.xlsx', templateWith('2026-09', ...临时五人), '临时人员工资')
    await commitTemporaryPayrollImport('/t1.xlsx')
    registerWorkbook('/t2.xlsx', templateWith('2026-09', ...临时五人.slice(0, 3)), '临时人员工资')
    await commitTemporaryPayrollImport('/t2.xlsx')

    const periods = await listTemporaryPayrollPeriods()
    expect(periods).toHaveLength(1)
    expect(periods[0]).toMatchObject({ period: '2026-09', importVersion: 2, peopleCount: 3, status: 'draft' })
  })
})

describe('月度核对关卡', () => {
  it('R-GZ-20261020 本期可独立核对时忽略明确属于其他月份的行，跨本期金额仍拦截', async () => {
    seedActiveFrom241(241)
    registerWorkbook('/t1.xlsx', templateWith('2026-09', ...临时五人), '临时人员工资')
    await commitTemporaryPayrollImport('/t1.xlsx')
    const rows=declarationRows.map(row=>[...row])
    const headers=rows[0]
    const start=headers.indexOf('费款所属期起'),end=headers.indexOf('费款所属期止')
    expect(start).toBeGreaterThanOrEqual(0);expect(end).toBeGreaterThanOrEqual(0)
    const old=[...rows[1]];old[start]='2026-08-01';old[end]='2026-08-31'
    rows.push(old);registerWorkbook('/mixed.xls',rows,'申报')
    const current=await runTemporaryPayrollReconcile('2026-09','/mixed.xls')
    expect(current.passed).toBe(true);expect(current.blockers).toEqual([])
    old[end]='2026-09-30';registerWorkbook('/mixed-cross.xls',[...declarationRows.map(row=>[...row]),old],'申报')
    const cross=await runTemporaryPayrollReconcile('2026-09','/mixed-cross.xls')
    expect(cross.passed).toBe(false);expect(cross.blockers.join()).toContain('无法分离')
  })

  it('临时人员还没导入时，不能显示核对通过', async () => {
    seedActiveFrom241(241)
    const report = await runTemporaryPayrollReconcile('2026-09', '/declaration.xls')
    expect(report.passed).toBe(false)
    expect(report.blockers.join()).toContain('还没有导入临时人员工资表')
  })

  it('人数对不上时先报人数，不必去猜金额怎么拆', async () => {
    // 在职 240 人 + 临时 5 人 = 245，申报是 246：正是 9 月的真实情况。
    seedActiveFrom241(240)
    registerWorkbook('/t1.xlsx', templateWith('2026-09', ...临时五人), '临时人员工资')
    await commitTemporaryPayrollImport('/t1.xlsx')

    const report = await runTemporaryPayrollReconcile('2026-09', '/declaration.xls')
    expect(report.passed).toBe(false)
    expect(report.blockers[0]).toContain('人数对不上')
    expect(report.activeHeadcount).toBe(240)
    expect(report.temporaryPeopleCount).toBe(5)
  })

  it('一个人两个批次只算一个人：行数不是人数', async () => {
    // 数币卡人员的交通费走 002 批次，基本工资在 001，同一个人两行。
    // 按行数算会变成 241 人，人数关卡就会拿一个虚高的数去拦本来正常的月份。
    seedActiveFrom241(240)
    seedActiveSalary([
      { idCard: 'A000000', name: '在职0', batch: '002', pension: 0, annuity: 0, medical: 0, unemployment: 0, housing: 0, tax: 0 }
    ])
    expect(state.db!.prepare('SELECT COUNT(*) AS n FROM 在职工资').get()).toMatchObject({ n: 241 })

    registerWorkbook('/t1.xlsx', templateWith('2026-09', ...临时五人), '临时人员工资')
    await commitTemporaryPayrollImport('/t1.xlsx')
    const report = await runTemporaryPayrollReconcile('2026-09', '/declaration.xls')

    expect(report.activeHeadcount).toBe(240)
  })

  it('同一个人跨批次的金额要相加，不能只取一条', async () => {
    seedActiveSalary([
      { idCard: 'A000001', name: '甲', batch: '001', pension: 100, annuity: 0, medical: 30, unemployment: 0, housing: 0, tax: 0 },
      { idCard: 'A000001', name: '甲', batch: '002', pension: 20, annuity: 0, medical: 5, unemployment: 0, housing: 0, tax: 0 }
    ])
    registerWorkbook('/t1.xlsx', templateWith('2026-09', ...临时五人), '临时人员工资')
    await commitTemporaryPayrollImport('/t1.xlsx')
    const report = await runTemporaryPayrollReconcile('2026-09', '/declaration.xls')

    expect(report.activeHeadcount).toBe(1)
    expect(report.insurance.items.find((item) => item.item === 'pension-institution')?.personal?.active).toBe(120)
  })

  it('申报文件缺了工伤、生育：先报缺行，而不是把人支去查临时工资表', async () => {
    seedActiveFrom241(241)
    registerWorkbook('/t1.xlsx', templateWith('2026-09', ...临时五人), '临时人员工资')
    await commitTemporaryPayrollImport('/t1.xlsx')
    // 去掉工伤与生育两组行，模拟漏下载了人社局那一家的数据。
    registerWorkbook('/missing.xls', withoutItems(declarationRows, '工伤', '生育'), 'Sheet1')

    const report = await runTemporaryPayrollReconcile('2026-09', '/missing.xls')

    expect(report.passed).toBe(false)
    expect(report.blockers[0]).toContain('缺少')
    expect(report.blockers[0]).toContain('工伤保险（单位）')
    expect(report.blockers[0]).toContain('生育保险（单位）')

    const injury = report.insurance.items.find((item) => item.item === 'injury')
    expect(injury?.employer?.declaredMissing).toBe(true)
    // 临时人员确实参了工伤，所以「分摊为负」也会响——但它说的是「临时侧金额大于申报，
    // 先查临时工资表」，方向完全是反的：错的是申报文件，不是临时工资表。
    expect(injury?.employer?.negative).toBe(true)
    expect(report.blockers.join()).toContain('分摊为负')
  })

  it('临时人员那一项也没金额时，缺行是唯一拦得住的关卡', async () => {
    seedActiveFrom241(241)
    // 临时人员未参保工伤、生育：临时侧为 0，「申报 − 临时」= 0 − 0 = 0，分摊不为负。
    const 未参工伤生育 = 临时五人.map((person) => {
      const copy = { ...person }
      delete (copy as Record<string, unknown>)['工伤单位']
      delete (copy as Record<string, unknown>)['生育单位']
      copy['是否参加工伤保险'] = '否'
      copy['是否参加生育保险'] = '否'
      return copy
    })
    registerWorkbook('/t1.xlsx', templateWith('2026-09', ...未参工伤生育), '临时人员工资')
    await commitTemporaryPayrollImport('/t1.xlsx')
    registerWorkbook('/missing.xls', withoutItems(declarationRows, '工伤', '生育'), 'Sheet1')

    const report = await runTemporaryPayrollReconcile('2026-09', '/missing.xls')

    const injury = report.insurance.items.find((item) => item.item === 'injury')
    expect(injury?.employer?.declaredMissing).toBe(true)
    // 缺行与「申报 0 元」金额同形：金额、人数两关全都不会响。
    expect(injury?.employer?.declared).toBe(0)
    expect(injury?.employer?.active).toBe(0)
    expect(injury?.employer?.negative).toBe(false)
    expect(injury?.headcountMatched).toBeUndefined()
    expect(report.blockers.join()).not.toContain('工伤保险」单位分摊为负')
    // 只剩缺行这一条拦得住。
    expect(report.passed).toBe(false)
    expect(report.blockers[0]).toContain('工伤保险（单位）')
    expect(report.blockers[0]).toContain('生育保险（单位）')
  })

  it('申报文件里只缺单位侧：个人侧照常，单位侧单独报缺行', async () => {
    seedActiveFrom241(241)
    registerWorkbook('/t1.xlsx', templateWith('2026-09', ...临时五人), '临时人员工资')
    await commitTemporaryPayrollImport('/t1.xlsx')
    registerWorkbook('/missing.xls', withoutItems(declarationRows, '失业保险(单位缴纳)'), 'Sheet1')

    const report = await runTemporaryPayrollReconcile('2026-09', '/missing.xls')

    const unemployment = report.insurance.items.find((item) => item.item === 'unemployment')
    expect(unemployment?.employer?.declaredMissing).toBe(true)
    expect(unemployment?.personal?.declaredMissing).toBe(false)
    expect(report.blockers[0]).toContain('失业保险（单位）')
  })

  it('完整的申报文件不会误报缺行', async () => {
    seedActiveFrom241(241)
    registerWorkbook('/t1.xlsx', templateWith('2026-09', ...临时五人), '临时人员工资')
    await commitTemporaryPayrollImport('/t1.xlsx')

    const report = await runTemporaryPayrollReconcile('2026-09', '/declaration.xls')

    expect(report.blockers.join()).not.toContain('缺少')
    for (const entry of report.insurance.items) {
      expect(entry.personal?.declaredMissing ?? false).toBe(false)
      expect(entry.employer?.declaredMissing ?? false).toBe(false)
    }
  })

  it('核对结果落库成快照，状态改为待核对', async () => {
    seedActiveFrom241(240)
    registerWorkbook('/t1.xlsx', templateWith('2026-09', ...临时五人), '临时人员工资')
    await commitTemporaryPayrollImport('/t1.xlsx')
    await runTemporaryPayrollReconcile('2026-09', '/declaration.xls')

    const saved = state.db!
      .prepare('SELECT passed, blocked_reason FROM temporary_payroll_reconciliations')
      .all() as Array<{ passed: number; blocked_reason: string }>
    expect(saved).toHaveLength(1)
    expect(saved[0].passed).toBe(0)
    const status = state.db!
      .prepare('SELECT status FROM temporary_payroll_periods WHERE is_current = 1')
      .get() as { status: string }
    expect(status.status).toBe('reconciling')
  })

  it('公积金不在社保申报文件里，报告要如实说明缺什么', async () => {
    seedActiveFrom241(241)
    registerWorkbook('/t1.xlsx', templateWith('2026-09', ...临时五人), '临时人员工资')
    await commitTemporaryPayrollImport('/t1.xlsx')
    const report = await runTemporaryPayrollReconcile('2026-09', '/declaration.xls')
    expect(report.housing.activePersonal).toBe(229444)
    expect(report.housing.note).toContain('公积金汇缴依据')
  })

  it('个税两边合计分别列出——9 月漏掉的 61.10 就藏在这里', async () => {
    taxScope.value={totalTax:224.63, personnelScope:{period:'2026-08',school:[{taxAmount:61.1}]}}
    seedActiveFrom241(241)
    registerWorkbook(
      '/t1.xlsx',
      templateWith('2026-09', { ...临时五人[0], 个税: 61.1 }),
      '临时人员工资'
    )
    await commitTemporaryPayrollImport('/t1.xlsx')
    const report = await runTemporaryPayrollReconcile('2026-09', '/declaration.xls')
    expect(report.tax).toEqual({ activePersonalTax: 163.53, temporaryPersonalTax: 61.1, temporaryPersonalTaxComplete: true })
  })

  it.each([240, 241])('R-GZ-20261017-07: unavailable active tax does not change insurance checks for %s active staff', async count => {
    seedActiveFrom241(count)
    registerWorkbook('/t1.xlsx', templateWith('2026-09', ...临时五人), '临时人员工资')
    await commitTemporaryPayrollImport('/t1.xlsx')
    const before = await runTemporaryPayrollReconcile('2026-09', '/declaration.xls')
    state.db!.exec(`CREATE TABLE monthly_payroll_source_versions (id INTEGER PRIMARY KEY, year INTEGER, month INTEGER,
      kind TEXT, status TEXT, created_at TEXT);
      UPDATE app_settings SET value='{"dataSourceMode":"salary-workbook","taxField":"补扣工资"}' WHERE key='monthly-payroll'`)
    const after = await runTemporaryPayrollReconcile('2026-09', '/declaration.xls')
    expect(after.tax.activePersonalTax).toBeNull()
    expect(after.tax.note).toContain('个税')
    expect(after.tax.temporaryPersonalTax).toBe(before.tax.temporaryPersonalTax)
    expect(after.insurance).toEqual(before.insurance)
    expect(after.blockers).toEqual(before.blockers)
    expect(after.passed).toBe(before.passed)
    expect(after.passed).toBe(count === 241)
  })

  it('大额医疗按「每人每月标准 × 参保人数」推算，并用申报文件反算校验', async () => {
    seedActiveFrom241(241)
    // 模板已删掉大额医疗两列，模拟真实缺列；明确填写的 0 现在必须原样保留。
    registerWorkbook('/t1.xlsx', withoutLargeMedicalColumns(templateWith('2026-09', ...临时五人)), '临时人员工资')
    await commitTemporaryPayrollImport('/t1.xlsx')
    restoreLegacyLargeMedicalMissing()

    const report = await runTemporaryPayrollReconcile('2026-09', '/declaration.xls')
    expect(report.largeMedical).toMatchObject({
      rate: 5,
      source: 'derived',
      headcount: 5,
      derivedAmount: 25,
      // 申报：1,230 ÷ 246 人 = 5 元
      declaredUnitPrice: 5,
      rateMatchesDeclaration: true
    })
    // 推算值进了拆分：在职大额个人 = 1,230 − 25
    const large = report.insurance.items.find((item) => item.item === 'medical-large')
    expect(large?.personal?.temporary).toBe(25)
  })

  it('标准与申报反算不一致时拦住，不按旧标准静默算错', async () => {
    unitState.largeMedicalMonthlyRate = 8
    seedActiveFrom241(241)
    registerWorkbook('/t1.xlsx', withoutLargeMedicalColumns(templateWith('2026-09', ...临时五人)), '临时人员工资')
    await commitTemporaryPayrollImport('/t1.xlsx')
    restoreLegacyLargeMedicalMissing()

    const report = await runTemporaryPayrollReconcile('2026-09', '/declaration.xls')
    expect(report.largeMedical.rateMatchesDeclaration).toBe(false)
    expect(report.blockers.join()).toContain('大额医疗标准对不上')
    expect(report.passed).toBe(false)
  })

  it('表里确实填了大额医疗时以填报值为准，不覆盖', async () => {
    seedActiveFrom241(241)
    registerWorkbook('/t1.xlsx', templateWith('2026-09', ...临时五人), '临时人员工资')
    await commitTemporaryPayrollImport('/t1.xlsx')

    const report = await runTemporaryPayrollReconcile('2026-09', '/declaration.xls')
    expect(report.largeMedical.source).toBe('reported')
    expect(report.insurance.items.find((item) => item.item === 'medical-large')?.personal?.temporary).toBe(25)
  })

  it('没有参保开关的表：参保人数退回按金额算，不会变成零', async () => {
    // 模板精简后删掉了六个「是否参加…」开关。入库时开关全写 0，如果核对时不回退到
    // 「该险种金额非零」，参保人数就会是 0——人数关卡误报，大额医疗按人数推算也漏算。
    seedActiveFrom241(241)
    const 无开关 = 临时五人.map((person) => {
      const copy: Record<string, string | number> = { ...person }
      for (const key of Object.keys(copy)) if (key.startsWith('是否参加')) delete copy[key]
      return copy
    })
    // 光清空值不够——列还在就仍算「有开关」。要把列名也去掉，才是精简版模板的样子。
    registerWorkbook('/t1.xlsx', withoutCoverageColumns(templateWith('2026-09', ...无开关)), '临时人员工资')
    await commitTemporaryPayrollImport('/t1.xlsx')

    const totals = await readTemporaryPayrollTotals('2026-09')
    expect(totals.headcount['pension-enterprise']).toBe(5)
    expect(totals.headcount['medical-basic']).toBe(5)
    expect(totals.headcount.injury).toBe(5)
    // 谁都没交公积金，金额为零，人数就该是零。
    expect(totals.headcount.housing).toBe(0)
  })

  it('有参保开关时仍以开关为准，不被金额反推覆盖', async () => {
    seedActiveFrom241(241)
    // 甲标记不参加工伤，但工伤单位金额非零——以开关为准，人数少一个。
    const 人员 = [{ ...临时五人[0], 是否参加工伤保险: '否', 工伤单位: 0 }, ...临时五人.slice(1)]
    registerWorkbook('/t1.xlsx', templateWith('2026-09', ...人员), '临时人员工资')
    await commitTemporaryPayrollImport('/t1.xlsx')

    const totals = await readTemporaryPayrollTotals('2026-09')
    expect(totals.headcount.injury).toBe(4)
    expect(totals.headcount['pension-enterprise']).toBe(5)
  })

  it('R-GZ-20261015-01：参保开关留空不落成未参保，回读按金额判断', async () => {
    seedActiveFrom241(241)
    const 人员 = [{ ...临时五人[0], 是否参加工伤保险: '' }]
    registerWorkbook('/t1.xlsx', templateWith('2026-09', ...人员), '临时人员工资')
    await commitTemporaryPayrollImport('/t1.xlsx')

    const stored = state.db!.prepare(
      'SELECT coverage_injury, coverage_known_mask FROM temporary_payroll_records'
    ).get() as { coverage_injury: number; coverage_known_mask: number }
    expect(stored.coverage_injury).toBe(0)
    expect(stored.coverage_known_mask & (1 << 3)).toBe(0)

    const totals = await readTemporaryPayrollTotals('2026-09')
    expect(totals.headcount.injury).toBe(1)
  })

  it('R-GZ-20261018-DIFF: 预览及确认各读取一次，确认重新检查来源', async () => {
    seedActiveFrom241(241)
    registerWorkbook('/t1.xlsx', templateWith('2026-09', 临时五人[0]), '临时人员工资')
    await commitTemporaryPayrollImport('/t1.xlsx')
    expect(state.workbookReads).toBe(2)
  })

  it('没填证件号码的人照样算人——按姓名认，不能只统计非空证件号码', async () => {
    // 之前这里只数非空证件号码，结果是「导入成功 1 人、核对显示 0 人，金额却照样算进去」。
    seedActiveFrom241(241)
    registerWorkbook(
      '/t1.xlsx',
      templateWith('2026-09', { ...临时五人[0], 证件号码: '' }),
      '临时人员工资'
    )
    const imported = await commitTemporaryPayrollImport('/t1.xlsx')
    expect(imported.peopleCount).toBe(1)

    const totals = await readTemporaryPayrollTotals('2026-09')
    expect(totals.peopleCount).toBe(1)
    expect(totals.headcount['pension-enterprise']).toBe(1)
    expect(totals.personal['pension-enterprise']).toBe(396.16)
  })

  it('后台生成走同一道关卡：不通过就抛错，没有绕过页面的路径', async () => {
    seedActiveFrom241(240)
    registerWorkbook('/t1.xlsx', templateWith('2026-09', ...临时五人), '临时人员工资')
    await commitTemporaryPayrollImport('/t1.xlsx')
    await expect(assertTemporaryPayrollReconciled('2026-09', '/declaration.xls')).rejects.toThrow('核对未通过，不能生成')
  })

  it('申报文件认不出来的行必须列出，不得静默忽略', async () => {
    seedActiveFrom241(241)
    const 掺杂 = declarationRows.map((row) => [...row])
    掺杂.push([...(掺杂[1] as unknown[])])
    const 末行 = 掺杂[掺杂.length - 1] as unknown[]
    末行[13] = '某新险种'
    末行[14] = '某新险种(个人缴纳)'
    registerWorkbook('/declaration-odd.xls', 掺杂, 'Sheet1')
    registerWorkbook('/t1.xlsx', templateWith('2026-09', ...临时五人), '临时人员工资')
    await commitTemporaryPayrollImport('/t1.xlsx')

    const report = await runTemporaryPayrollReconcile('2026-09', '/declaration-odd.xls')
    expect(report.unclassified).toHaveLength(1)
    expect(report.unclassified[0]).toMatchObject({ itemName: '某新险种(个人缴纳)', reason: 'unknown-item' })
    expect(report.blockers.join()).toContain('认不出险种')
  })
})

describe('R-GZ-20261018-DIFF 增量净额保存与确认', () => {
  const period='2026-09'
  const headers=['姓名','证件号码','基本工资','津贴补贴','绩效工资','加班延时补助','其他工资','补发工资','本月实发数','本月实发数已扣公积金','养老个人','基本医疗个人','大额医疗个人','失业个人','公积金个人','养老单位','基本医疗单位','大额医疗单位','失业单位','工伤单位','生育单位','公积金单位','个税','考勤扣款','补扣工资','其他扣款','实发工资']
  type Person=Record<string,string|number|null>
  function workbook(path:string, people:Person[]) {
    registerWorkbook(path,[['所属月份',period],headers,...people.map(person=>headers.map(label=>person[label]??null))],'临时人员工资')
  }
  function complete(person:Person):Person {
    return {...Object.fromEntries(headers.filter(label=>!['姓名','证件号码','本月实发数','本月实发数已扣公积金','实发工资'].includes(label)).map(label=>[label,0])),...person}
  }
  async function ledger(version?:number) {
    const {getTemporaryPayrollLedger}=await import('../../src/main/services/temporary-payroll/temporaryPayrollLedgerService')
    return getTemporaryPayrollLedger({period,version})
  }
  async function seed() {
    seedActiveFrom241(241)
    workbook('/diff-initial.xlsx',[
      complete({姓名:'虚构甲',证件号码:'TEST-DIFF-A',本月实发数:1000,本月实发数已扣公积金:'否',公积金个人:50,个税:10,养老单位:160,实发工资:940}),
      complete({姓名:'虚构无证乙',证件号码:'',本月实发数:200,本月实发数已扣公积金:'是',实发工资:200}),
      complete({姓名:'虚构旧丙',证件号码:'TEST-DIFF-C',基本工资:300,实发工资:300})
    ])
    await commitTemporaryPayrollImport('/diff-initial.xlsx',period)
  }
  const options=(p:Awaited<ReturnType<typeof previewTemporaryPayrollImport>>)=>({previewId:p.previewId,expectedVersion:p.existingVersion,sourceContentHash:p.sourceContentHash,confirmReplaceManualEdits:true})
  it('重排稳定身份、金额空白归零、口径保留、整月覆盖移除缺席者并保留旧版、token一次性',async()=>{
    await seed()
    const before=await ledger(),first=before.rows.find(r=>r.idCard==='TEST-DIFF-A')!,second=before.rows.find(r=>r.name==='虚构无证乙')!,legacy=before.rows.find(r=>r.idCard==='TEST-DIFF-C')!
    expect(legacy).toMatchObject({preTaxNetPay:null,netHousingIncluded:null,totals:{netPay:300}})
    workbook('/diff-update.xlsx',[
      {姓名:'虚构无证乙',证件号码:'',本月实发数:0,本月实发数已扣公积金:'否',实发工资:0},
      {姓名:'虚构甲',证件号码:'TEST-DIFF-A',个税:20,实发工资:980}
    ])
    const preview=await previewTemporaryPayrollImport('/diff-update.xlsx',period)
    expect(preview.blockers).toEqual([]);expect(preview.issues).toEqual([])
    expect(preview).toMatchObject({existingVersion:1,peopleCount:2,addedPeople:[],removedPeople:['虚构旧丙|TEST-DIFF-C'],netPay:980})
    expect(preview.personDifferences).toEqual(expect.arrayContaining([
      expect.objectContaining({idCard:'TEST-DIFF-A',kind:'changed',changes:expect.arrayContaining([
        {field:'otherDeductions.personalTax',before:10,after:20},{field:'totals.netPay',before:940,after:980}
      ])}),
      expect.objectContaining({name:'虚构无证乙',kind:'changed',changes:expect.arrayContaining([
        {field:'preTaxNetPay',before:200,after:0},{field:'netHousingIncluded',before:true,after:false}
      ])}),
      expect.objectContaining({idCard:'TEST-DIFF-C',kind:'removed'})
    ]))
    await expect(commitRawTemporaryImport('/diff-update.xlsx',period,options(preview))).resolves.toMatchObject({importVersion:2,replacedVersion:1,peopleCount:2})
    const after=await ledger()
    expect(after.rows.find(r=>r.idCard==='TEST-DIFF-A')).toMatchObject({rowIndex:first.rowIndex,preTaxNetPay:1000,netHousingIncluded:false,personalInsurance:{housing:0},employerInsurance:{'pension-enterprise':0},otherDeductions:{personalTax:20},totals:{netPay:980,complete:{netPay:true}}})
    expect(after.rows.find(r=>r.name==='虚构无证乙')).toMatchObject({rowIndex:second.rowIndex,preTaxNetPay:0,netHousingIncluded:false,totals:{netPay:0,complete:{netPay:true}}})
    expect(after.rows.find(r=>r.idCard==='TEST-DIFF-C')).toBeUndefined()
    expect((await ledger(1)).rows).toEqual(before.rows)
    await expect(commitRawTemporaryImport('/diff-update.xlsx',period,options(preview))).rejects.toThrow('旧预览或无预览不可提交')
    expect((await ledger()).rows).toEqual(after.rows)
    expect(state.db!.prepare('SELECT COUNT(*) AS n FROM temporary_payroll_periods').get()).toEqual({n:2})
    expect(state.db!.prepare('PRAGMA foreign_key_check').all()).toEqual([])
  })
  it('部分来源声明必须按合并后核对，不能按传入零小计放行',async()=>{
    await seed();const before=await ledger()
    registerWorkbook('/diff-good.xlsx', [['所属月份',period], ['姓名','证件号码','基本工资','实发工资'], ['虚构甲','TEST-DIFF-A',0,940]], '临时人员工资')
    const good=await previewTemporaryPayrollImport('/diff-good.xlsx',period)
    expect(good.blockers).toEqual([]);expect(good.issues).toEqual([]);expect(good.netPay).toBe(940)
    registerWorkbook('/diff-bad.xlsx', [['所属月份',period], ['姓名','证件号码','基本工资','实发工资'], ['虚构甲','TEST-DIFF-A',0,0]], '临时人员工资')
    const bad=await previewTemporaryPayrollImport('/diff-bad.xlsx',period)
    expect(bad.issues.map(i=>i.code)).toContain('net-pay-mismatch')
    await expect(commitRawTemporaryImport('/diff-bad.xlsx',period,options(bad))).rejects.toThrow('不通过校验')
    expect((await ledger()).rows).toEqual(before.rows)
    expect(state.db!.prepare('SELECT COUNT(*) AS n FROM temporary_payroll_periods').get()).toEqual({n:1})
  })
  it('同版本原值改变拒绝旧预览且不覆盖目标',async()=>{
    await seed()
    workbook('/diff-stale.xlsx',[{姓名:'虚构甲',证件号码:'TEST-DIFF-A',个税:20}])
    const preview=await previewTemporaryPayrollImport('/diff-stale.xlsx',period)
    expect(preview.blockers).toEqual([])
    state.db!.prepare('UPDATE temporary_payroll_records SET pre_tax_net_pay=1001 WHERE id_card=?').run('TEST-DIFF-A')
    const changed=await ledger()
    expect(changed.importVersion).toBe(1)
    await expect(commitRawTemporaryImport('/diff-stale.xlsx',period,options(preview))).rejects.toThrow('预览来源或目标工资已变化')
    expect((await ledger()).rows).toEqual(changed.rows)
    expect(state.db!.prepare('SELECT COUNT(*) AS n FROM temporary_payroll_periods').get()).toEqual({n:1})
  })
  it('不明确的非空公积金口径不能沿用旧确认值',async()=>{
    await seed();const before=await ledger()
    workbook('/diff-unknown.xlsx',[{姓名:'虚构甲',证件号码:'TEST-DIFF-A',本月实发数:950,本月实发数已扣公积金:'待定'}])
    const preview=await previewTemporaryPayrollImport('/diff-unknown.xlsx',period)
    expect(preview.issues.some(i=>i.message.includes('须明确填写是或否'))).toBe(true)
    await expect(commitRawTemporaryImport('/diff-unknown.xlsx',period,options(preview))).rejects.toThrow('不通过校验')
    expect((await ledger()).rows).toEqual(before.rows)
    expect(state.db!.prepare('SELECT COUNT(*) AS n FROM temporary_payroll_periods').get()).toEqual({n:1})
  })
})
