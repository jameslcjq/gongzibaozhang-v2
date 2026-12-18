import { beforeEach, describe, expect, it, vi } from 'vitest'

// app_settings 是 key-value 表，这里用内存 map 顶替，只需要 get / run 两个口子。
const store = new Map<string, string>()

vi.mock('../../src/main/db/connection', () => ({
  getDatabase: async () => ({}),
  get: async (_db: unknown, _sql: string, params: unknown[]) => {
    const value = store.get(String(params?.[0] ?? ''))
    return value === undefined ? undefined : { value }
  },
  run: async (_db: unknown, _sql: string, params: unknown[]) => {
    store.set(String(params?.[0] ?? ''), String(params?.[1] ?? ''))
  }
}))

import {
  defaultMonthlyPayrollSettings,
  normalizeMonthlyPayrollDataSourceMode,
  readMonthlyPayrollSettings,
  writeMonthlyPayrollSettings
} from '../../src/main/services/monthly-payroll/monthlyPayrollSettings'

const KEY = 'monthly-payroll'

beforeEach(() => {
  store.clear()
})

it('R-GZ-20261014-08: legacy tax settings use the approved deduction field without changing source mode', async () => {
  store.set(KEY, JSON.stringify({ taxField: '当月个人所得税', dataSourceMode: 'integrated', remoteTownshipAllowance: 12 }))
  expect(await readMonthlyPayrollSettings()).toEqual({ taxField: '补扣工资', dataSourceMode: 'integrated', remoteTownshipAllowance: 12 })
  expect((await writeMonthlyPayrollSettings({ taxField: '当月个人所得税' })).taxField).toBe('补扣工资')
  expect(JSON.parse(store.get(KEY)!).taxField).toBe('补扣工资')
})

describe('月结业务配置的默认口径', () => {
  it('没有记录时返回默认值，权威来源是工资表', () => {
    // AGENTS.md：salary-workbook 是默认模式，未经用户明确同意不得替换为一体化。
    expect(defaultMonthlyPayrollSettings.dataSourceMode).toBe('salary-workbook')
  })

  it('读不到记录时给默认值', async () => {
    await expect(readMonthlyPayrollSettings()).resolves.toEqual({
      taxField: '补扣工资',
      dataSourceMode: 'salary-workbook', remoteTownshipAllowance: 0 })
  })

  it('记录损坏时退回默认值而不是抛错', async () => {
    store.set(KEY, '{ 这不是 JSON')
    await expect(readMonthlyPayrollSettings()).resolves.toEqual({
      taxField: '补扣工资',
      dataSourceMode: 'salary-workbook', remoteTownshipAllowance: 0 })
  })

  it('非法的权威来源值被规范化为默认口径', () => {
    expect(normalizeMonthlyPayrollDataSourceMode('integrated')).toBe('integrated')
    expect(normalizeMonthlyPayrollDataSourceMode('salary-workbook')).toBe('salary-workbook')
    expect(normalizeMonthlyPayrollDataSourceMode('乱填')).toBe('salary-workbook')
    expect(normalizeMonthlyPayrollDataSourceMode(undefined)).toBe('salary-workbook')
    expect(normalizeMonthlyPayrollDataSourceMode(null)).toBe('salary-workbook')
  })
})

describe('合并式更新：只覆盖显式传入的字段', () => {
  it('只保存个税规则时，不会把权威来源重置掉', async () => {
    // 这条是这次改动的要害：两个设置共用 monthly-payroll 一个键，
    // 「保存个税规则」按钮只传 taxField，若按整体替换处理就会静默改掉用户的口径。
    await writeMonthlyPayrollSettings({ dataSourceMode: 'integrated' })
    const after = await writeMonthlyPayrollSettings({ taxField: '当月个人所得税' })

    expect(after).toEqual({ taxField: '补扣工资', dataSourceMode: 'integrated', remoteTownshipAllowance: 0 })
    await expect(readMonthlyPayrollSettings()).resolves.toEqual(after)
  })

  it('只保存权威来源时，保留已统一的个税规则', async () => {
    await writeMonthlyPayrollSettings({ taxField: '当月个人所得税' })
    const after = await writeMonthlyPayrollSettings({ dataSourceMode: 'integrated' })

    expect(after).toEqual({ taxField: '补扣工资', dataSourceMode: 'integrated', remoteTownshipAllowance: 0 })
  })

  it('空对象不改变任何已存的值', async () => {
    await writeMonthlyPayrollSettings({
      taxField: '当月个人所得税',
      dataSourceMode: 'integrated'
    })
    const after = await writeMonthlyPayrollSettings({})
    expect(after).toEqual({ taxField: '补扣工资', dataSourceMode: 'integrated', remoteTownshipAllowance: 0 })
  })

  it('传非法值时落回默认，而不是写进库里', async () => {
    const after = await writeMonthlyPayrollSettings({
      dataSourceMode: '乱填' as never,
      taxField: '乱填' as never
    })
    expect(after).toEqual({ taxField: '补扣工资', dataSourceMode: 'salary-workbook', remoteTownshipAllowance: 0 })
  })

  it('落库的是完整对象，两个字段都在', async () => {
    await writeMonthlyPayrollSettings({ dataSourceMode: 'integrated' })
    expect(JSON.parse(store.get(KEY) ?? '{}')).toEqual({
      taxField: '补扣工资',
      dataSourceMode: 'integrated', remoteTownshipAllowance: 0 })
  })
})

describe('同步白名单', () => {
  it('存储键在 app_settings 同步白名单内，保证两台客户端一致', async () => {
    const { isSyncableSettingKey } = await import('../../src/shared/sync/appSettingsPolicy')
    expect(isSyncableSettingKey(KEY)).toBe(true)
  })
})
