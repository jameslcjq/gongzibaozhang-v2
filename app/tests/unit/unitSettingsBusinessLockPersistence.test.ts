import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ db: null as any }))
vi.mock('../../src/main/db/connection', () => ({
  getDatabase: async () => state.db,
  get: async (_db: unknown, sql: string, params: any[] = []) => state.db.prepare(sql).get(...params),
  run: async (_db: unknown, sql: string, params: any[] = []) => state.db.prepare(sql).run(...params)
}))
vi.mock('../../src/main/db/metadata', () => ({
  readWorksheetMetadata: () => [{ name: '在职工资' }, { name: '学校对照表' }]
}))
vi.mock('../../src/main/db/schema', () => ({ quoteIdentifier: (name: string) => `"${name}"` }))
vi.mock('../../src/main/services/schoolLookup', () => ({ ensureSchoolLookupSeed: async () => undefined }))

import { defaultUnitSettings, getUnitSettingsLockState, readUnitSettings, writeUnitSettings } from '../../src/main/services/unitSettings'

const salaryTables = [
  ['history_salary_periods', '历史工资期间'],
  ['history_salary_records', '历史工资明细'],
  ['temporary_payroll_periods', '临聘工资期间'],
  ['temporary_payroll_records', '临聘工资明细']
] as const
const existingTables = [
  '在职工资', '学校对照表', 'monthly_payroll_runs', 'invoice', 'reimbursement_batch',
  'reimbursement_source_item', 'travel_application_edit', 'payment_voucher',
  'mobile_invoice_captures', 'integrated_direct_payment_entry', 'integrated_direct_payment_notice'
]

beforeEach(async () => {
  state.db = new DatabaseSync(':memory:')
  state.db.exec('CREATE TABLE app_settings (key TEXT PRIMARY KEY, value TEXT, updated_at TEXT)')
  for (const table of [...existingTables, ...salaryTables.map(([name]) => name)]) {
    state.db.exec(`CREATE TABLE "${table}" (id INTEGER PRIMARY KEY)`)
  }
  // 留存的基础对照和本机设置不会单独锁定单位。
  state.db.exec('INSERT INTO "学校对照表" VALUES (1)')
  await writeUnitSettings({ ...defaultUnitSettings, unitFullName: '甲学校' })
})
afterEach(() => state.db.close())

describe('R-GZ-20261015-13 单独留存历史或临聘工资仍锁定单位身份', () => {
  it.each(salaryTables)('只有 %s 时拒绝变更单位，保留原有允许修改项', async (table, name) => {
    state.db.exec(`INSERT INTO "${table}" VALUES (1)`)
    expect(await getUnitSettingsLockState()).toMatchObject({
      locked: true,
      rowCount: 1,
      tables: [{ name, rows: 1 }]
    })
    await expect(writeUnitSettings({ ...defaultUnitSettings, unitFullName: '乙学校' })).rejects.toThrow('已有业务数据')
    expect((await readUnitSettings()).unitFullName).toBe('甲学校')

    const saved = await writeUnitSettings({
      ...defaultUnitSettings,
      unitFullName: '甲学校',
      hasTemporaryStaff: true,
      socialPayeeAccount: 'fixture-account',
      budgetActiveCode: 'fixture-budget'
    })
    expect(saved).toMatchObject({ hasTemporaryStaff: true, socialPayeeAccount: 'fixture-account', budgetActiveCode: 'fixture-budget' })
  })

  it('清空当前工资后留存临聘期间，仍不能改成另一单位', async () => {
    state.db.exec('INSERT INTO "在职工资" VALUES (1); INSERT INTO temporary_payroll_periods VALUES (1)')
    expect((await getUnitSettingsLockState()).locked).toBe(true)
    // 现有清表操作只删除当前工资，不删除已经独立保存的临聘期间。
    state.db.exec('DELETE FROM "在职工资"')
    await expect(writeUnitSettings({ ...defaultUnitSettings, unitFullName: '乙学校' })).rejects.toThrow('已有业务数据')
    expect(state.db.prepare('SELECT COUNT(*) total FROM temporary_payroll_periods').get().total).toBe(1)
  })

  it('全部正式业务表为空时仍可正常设置单位', async () => {
    expect(await getUnitSettingsLockState()).toEqual({ locked: false, rowCount: 0, tables: [] })
    expect((await writeUnitSettings({ ...defaultUnitSettings, unitFullName: '乙学校' })).unitFullName).toBe('乙学校')
  })
})
