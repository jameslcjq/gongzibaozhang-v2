import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * 「本单位有临时人员」开关的写入边界。
 *
 * 单位信息在系统有业务数据后会锁死，只放行一张允许清单。这个开关**必须在清单里**：
 * 单位随时可能开始或停止用临时人员，锁死它等于让开关不可用——而且失败是在保存时
 * 才抛错，用户会以为自己勾上了。这条测试就是为了让漏登记当场变红。
 */

const state = vi.hoisted(() => ({
  stored: undefined as string | undefined,
  lockedRows: 0,
  tableRows: {} as Record<string, number>
}))

vi.mock('../../src/main/db/connection', () => ({
  getDatabase: async () => ({}),
  get: async (_db: unknown, sql: string) => {
    if (sql.includes('FROM app_settings')) return state.stored ? { value: state.stored } : undefined
    if (sql.includes('COUNT(*)')) {
      const matched = Object.entries(state.tableRows).find(([table]) => sql.includes(`"${table}"`))
      return { total: matched ? matched[1] : state.lockedRows }
    }
    return undefined
  },
  run: async (_db: unknown, _sql: string, params: unknown[] = []) => {
    state.stored = String(params[1] ?? '')
  }
}))
vi.mock('../../src/main/db/metadata', () => ({ readWorksheetMetadata: () => [{ name: '在职工资' }] }))
vi.mock('../../src/main/db/schema', () => ({ quoteIdentifier: (name: string) => `"${name}"` }))
vi.mock('../../src/main/services/schoolLookup', () => ({ ensureSchoolLookupSeed: async () => undefined }))

import { defaultUnitSettings, readUnitSettings, writeUnitSettings } from '../../src/main/services/unitSettings'

beforeEach(() => {
  state.stored = undefined
  state.lockedRows = 0
  state.tableRows = {}
})

describe('本单位有临时人员', () => {
  it('默认关闭——不是所有单位都有临时人员', async () => {
    expect(defaultUnitSettings.hasTemporaryStaff).toBe(false)
    expect(defaultUnitSettings.schoolHireSalaryPeriodMode).toBe('previous-month')
    expect((await readUnitSettings()).hasTemporaryStaff).toBe(false)
    expect((await readUnitSettings()).schoolHireSalaryPeriodMode).toBe('previous-month')
  })

  it('保存校聘工资所属月份口径后能读回来', async () => {
    await writeUnitSettings({
      ...defaultUnitSettings,
      unitFullName: '某校',
      hasTemporaryStaff: true,
      schoolHireSalaryPeriodMode: 'current-month'
    })
    expect((await readUnitSettings()).schoolHireSalaryPeriodMode).toBe('current-month')
  })

  it('保存后能读回来', async () => {
    await writeUnitSettings({ ...defaultUnitSettings, unitFullName: '某校', hasTemporaryStaff: true })
    expect((await readUnitSettings()).hasTemporaryStaff).toBe(true)
  })

  it('系统已有业务数据时仍然可以改——否则这个开关等于不可用', async () => {
    await writeUnitSettings({ ...defaultUnitSettings, unitFullName: '某校' })
    state.lockedRows = 240

    const enabled = await writeUnitSettings({
      ...defaultUnitSettings,
      unitFullName: '某校',
      hasTemporaryStaff: true,
      schoolHireSalaryPeriodMode: 'current-month'
    })
    expect(enabled.hasTemporaryStaff).toBe(true)
    expect(enabled.schoolHireSalaryPeriodMode).toBe('current-month')

    // 也要能关回去：单位可能不再用临时人员。
    const disabled = await writeUnitSettings({
      ...defaultUnitSettings,
      unitFullName: '某校',
      hasTemporaryStaff: false
    })
    expect(disabled.hasTemporaryStaff).toBe(false)
  })

  it('锁定后其他字段照旧拦住，放行清单没有被放宽', async () => {
    await writeUnitSettings({ ...defaultUnitSettings, unitFullName: '某校' })
    state.lockedRows = 240
    await expect(
      writeUnitSettings({ ...defaultUnitSettings, unitFullName: '改名了' })
    ).rejects.toThrow('只能修改预算项目编码')
  })

  it('R-GZ-20261015-13：只有历史工资或临聘数据时也锁定单位基础信息', async () => {
    await writeUnitSettings({ ...defaultUnitSettings, unitFullName: '甲学校' })
    state.tableRows.history_salary_periods = 1

    await expect(
      writeUnitSettings({ ...defaultUnitSettings, unitFullName: '乙学校' })
    ).rejects.toThrow('只能修改预算项目编码')
  })

  it('旧库里没有这个字段时按关闭处理，不影响未升级的数据', async () => {
    state.stored = JSON.stringify({ unitFullName: '某校', unitImportCode: '019124' })
    const settings = await readUnitSettings()
    expect(settings.hasTemporaryStaff).toBe(false)
    expect(settings.unitFullName).toBe('某校')
  })
})
