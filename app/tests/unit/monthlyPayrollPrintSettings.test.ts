import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getReportPrintProfile, reportPrintProfileKey } from '../../src/shared/reportPrintSettings'
import { isSyncableSettingKey } from '../../src/shared/sync/appSettingsPolicy'

const state = vi.hoisted(() => ({ value: undefined as string | undefined, writes: 0, failWrite: false }))
vi.mock('../../src/main/db/connection', () => ({
  getDatabase: async () => ({}),
  get: async () => state.value === undefined ? undefined : { value: state.value },
  run: async (_db: unknown, _sql: string, params: unknown[]) => {
    await Promise.resolve()
    if (state.failWrite) { state.failWrite = false; throw new Error('虚构保存失败') }
    state.value = String(params[1]); state.writes += 1
  }
}))
import { readMonthlyPayrollPrintSettings, writeMonthlyPayrollPrintSettings } from '../../src/main/services/printSettings'

beforeEach(() => { state.value = undefined; state.writes = 0; state.failWrite = false })

describe('R-PRINT-20261017-01 打印设置迁移和并发局部保存', () => {
  it('只读迁移原本机比例，不写业务数据，JSON再次读取不重复迁移', async () => {
    state.value = JSON.stringify({ reportPrinterName: '虚构打印机', reportScale: 90, reportOffsetX: 4, voucherOffsetX: 0, voucherOffsetY: 0 })
    const migrated = await readMonthlyPayrollPrintSettings()
    expect(getReportPrintProfile(migrated, 'automatic', 'small').scalePercent).toBe(79.5)
    expect(migrated.voucherOffsetX).toBe(10)
    expect(state.writes).toBe(0)
    await writeMonthlyPayrollPrintSettings({ reportPrinterName: '另一台打印机' })
    const reloaded = await readMonthlyPayrollPrintSettings()
    expect(getReportPrintProfile(reloaded, 'automatic', 'small', '虚构打印机').scalePercent).toBe(79.5)
    expect(getReportPrintProfile(reloaded, 'automatic', 'small').scalePercent).toBe(88.3)
  })

  it('两个页面同时保存各自profile时合并最新值，保留另一个页面与凭证校准', async () => {
    const firstKey = reportPrintProfileKey('虚构打印机', 'summary', 'small')
    const secondKey = reportPrintProfileKey('虚构打印机', 'temporary-payroll', 'a4')
    const first = { scalePercent: 95.2, fontFamily: '虚构宋体', offsetXmm: 4, offsetYmm: 1 }
    const second = { scalePercent: 105.6, fontFamily: '虚构黑体', offsetXmm: 2, offsetYmm: 0 }
    await Promise.all([
      writeMonthlyPayrollPrintSettings({ reportProfiles: { [firstKey]: first } }),
      writeMonthlyPayrollPrintSettings({ reportProfiles: { [secondKey]: second } }),
      writeMonthlyPayrollPrintSettings({ voucherOffsetX: 8.5 })
    ])
    const result = await readMonthlyPayrollPrintSettings()
    expect(result.reportProfiles?.[firstKey]).toEqual(first)
    expect(result.reportProfiles?.[secondKey]).toEqual(second)
    expect(result.voucherOffsetX).toBe(8.5)
    expect(result.reportPrinterName).toBe('')
  })

  it('失败明确上报，后续重试不被挂起或写回之前失败的内容', async () => {
    state.failWrite = true
    await expect(writeMonthlyPayrollPrintSettings({ reportPrinterName: '失败打印机' })).rejects.toThrow('虚构保存失败')
    await writeMonthlyPayrollPrintSettings({ reportPrinterName: '重试打印机' })
    expect((await readMonthlyPayrollPrintSettings()).reportPrinterName).toBe('重试打印机')
  })

  it('非法新profile不覆盖已保存配置，打印设置维持本机同步边界', async () => {
    const original = await writeMonthlyPayrollPrintSettings({ reportPrinterName: '虚构打印机' })
    await expect(writeMonthlyPayrollPrintSettings({ reportProfiles: { wrong: { scalePercent: NaN, fontFamily: '', offsetXmm: 0, offsetYmm: 0 } } })).rejects.toThrow()
    expect(await readMonthlyPayrollPrintSettings()).toEqual(original)
    expect(isSyncableSettingKey('monthlyPayrollPrintSettings')).toBe(false)
    expect(isSyncableSettingKey('reimbursement.print.layoutProfiles')).toBe(false)
  })

  it('损坏JSON不默默恢复默认校准，临时纸张选择不改工资纸张', async () => {
    state.value = '{broken'
    await expect(readMonthlyPayrollPrintSettings()).rejects.toThrow('原配置已保留')
    expect(state.value).toBe('{broken')
    state.value = undefined
    await writeMonthlyPayrollPrintSettings({ temporaryPayrollPaper: 'a4', temporaryPayrollPrinterName: '临时工资打印机' })
    const settings = await readMonthlyPayrollPrintSettings()
    expect(settings.salaryPaper).toBe('small')
    expect(settings.temporaryPayrollPaper).toBe('a4')
    expect(settings.reportPrinterName).toBe('')
    expect(settings.temporaryPayrollPrinterName).toBe('临时工资打印机')
  })
})
