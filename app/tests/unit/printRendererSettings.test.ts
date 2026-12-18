import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MonthlyPayrollPrintSettings } from '../../src/shared/types'
import { reportPrintProfileKey } from '../../src/shared/reportPrintSettings'

const api = { listSystemPrintFonts: vi.fn(), setMonthlyPayrollPrintSettings: vi.fn() }
const browserFonts = { load: vi.fn(async () => []), ready: Promise.resolve() }

beforeEach(() => {
  vi.resetModules(); vi.clearAllMocks()
  browserFonts.ready = Promise.resolve()
  vi.stubGlobal('window', { salaryApi: api })
  vi.stubGlobal('document', { fonts: browserFonts })
})
afterEach(() => { vi.unstubAllGlobals() })

describe('R-PRINT-20261017-01 页面打印设置与字体准备', () => {
  it('保存只发送当前报表键，旧页面不把其它报表配置覆盖回去', async () => {
    const { saveReportPrintProfile, saveVoucherPrintProfile } = await import('../../src/renderer/src/printing/printSettings')
    const oldKey = reportPrintProfileKey('虚构打印机', 'summary', 'small')
    const settings: MonthlyPayrollPrintSettings = {
      reportPrinterName: '虚构打印机', reportScale: 100, reportOffsetX: 3,
      voucherPrinterName: '虚构针打', voucherOffsetX: 10, voucherOffsetY: 10,
      reportProfiles: { [oldKey]: { scalePercent: 80, fontFamily: '过期页面字体', offsetXmm: 0, offsetYmm: 0 } }
    }
    const current = { scalePercent: 105.5, fontFamily: '虚构字体', offsetXmm: 2, offsetYmm: 1 }
    await saveReportPrintProfile(settings, 'insurance', 'a4', current)
    const payload = api.setMonthlyPayrollPrintSettings.mock.calls[0][0]
    expect(Object.keys(payload.reportProfiles)).toEqual([reportPrintProfileKey('虚构打印机', 'insurance', 'a4')])
    expect(payload.reportProfiles[oldKey]).toBeUndefined()
    await saveVoucherPrintProfile(settings, 'salary', { fontFamily: '针打字体', fontScale: 1.1, offsetXmm: 9, offsetYmm: 12 })
    expect(api.setMonthlyPayrollPrintSettings.mock.calls[1][0].reportProfiles).toBeUndefined()
  })

  it('打印先重新验证已安装字体，再等浏览器字体载入，缺失保持明确失败', async () => {
    const { ensurePrintFontAvailable, loadSystemPrintFonts } = await import('../../src/renderer/src/printing/systemPrintFonts')
    api.listSystemPrintFonts.mockResolvedValue([{ family: 'Fictional CJK', displayName: '虚构字体' }])
    await loadSystemPrintFonts()
    await ensurePrintFontAvailable('Fictional CJK')
    expect(api.listSystemPrintFonts).toHaveBeenLastCalledWith(true)
    expect(browserFonts.load).toHaveBeenCalledWith('16px "Fictional CJK"', '工资发放汇总 123,456.78')
    api.listSystemPrintFonts.mockResolvedValue([])
    await expect(ensurePrintFontAvailable('Fictional CJK')).rejects.toThrow('请重新选择字体后打印')
    expect(browserFonts.load).toHaveBeenCalledTimes(1)
  })

  it('模板默认不要求某个字体安装，但仍等已有网页字体排版就绪', async () => {
    const { ensurePrintFontAvailable } = await import('../../src/renderer/src/printing/systemPrintFonts')
    let ready!: () => void
    browserFonts.ready = new Promise<void>((resolve) => { ready = resolve })
    let finished = false
    const job = ensurePrintFontAvailable('').then(() => { finished = true })
    await Promise.resolve()
    expect(finished).toBe(false)
    expect(api.listSystemPrintFonts).not.toHaveBeenCalled()
    ready(); await job
    expect(finished).toBe(true)
  })
})
