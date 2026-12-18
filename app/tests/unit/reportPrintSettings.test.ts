import { describe, expect, it } from 'vitest'
import {
  getRecommendedReportPrintProfile,
  getReportPrintProfile,
  getVoucherPrintProfile,
  migratePrintProfiles,
  normalizeReportPrintProfile,
  reportFontCss,
  reportPrintKindForSheet,
  withReportPrintProfile,
  withVoucherPrintProfile
} from '../../src/shared/reportPrintSettings'
import type { MonthlyPayrollPrintSettings } from '../../src/shared/types'

const legacy = (): MonthlyPayrollPrintSettings => ({
  reportPrinterName: '虚构激光打印机', reportOffsetX: 4.5, reportScale: 90,
  voucherPrinterName: '虚构针式打印机', voucherOffsetX: 10, voucherOffsetY: 11,
  voucherOffsetPresetVersion: 1, salaryPaper: 'small'
})

describe('R-PRINT-20261017-01 本机打印配置与实际比例', () => {
  it('R-PRINT-20261021-01 横纵向随打印机、报表和纸型保存，旧配置不变', () => {
    const configured = withReportPrintProfile(legacy(), 'salary', 'a4', {
      scalePercent: 100, fontFamily: '', offsetXmm: 0, offsetYmm: 0, orientation: 'landscape'
    })
    expect(getReportPrintProfile(JSON.parse(JSON.stringify(configured)), 'salary', 'a4').orientation).toBe('landscape')
    expect(getReportPrintProfile(configured, 'salary', 'small').orientation).toBeUndefined()
    expect(getReportPrintProfile(configured, 'summary', 'a4').orientation).toBeUndefined()
    expect(getReportPrintProfile(configured, 'salary', 'a4', '另一台').orientation).toBeUndefined()
    expect(() => normalizeReportPrintProfile({ orientation: 'sideways' })).toThrow('方向')
  })
  it('迁移旧缩放与隐藏模板比例，工资HTML原未使用的比例和偏移不被误套用', () => {
    const settings = { ...legacy(), ...migratePrintProfiles(legacy()) }
    expect(getReportPrintProfile(settings, 'automatic', 'small')).toEqual({ scalePercent: 79.5, fontFamily: '', offsetXmm: 4.5, offsetYmm: 0 })
    expect(getReportPrintProfile(settings, 'summary', 'small').scalePercent).toBe(81.9)
    expect(getReportPrintProfile(settings, 'insurance', 'small').scalePercent).toBe(90)
    expect(getReportPrintProfile(settings, 'salary', 'small')).toEqual({ scalePercent: 100, fontFamily: '', offsetXmm: 0, offsetYmm: 0 })
  })

  it('按打印机、报表、纸张隔离，并保持已设置的最终95.2%不再叠乘', () => {
    const profile = { scalePercent: 95.2, fontFamily: '虚构中文字体', offsetXmm: 1, offsetYmm: 2 }
    const settings = withReportPrintProfile(legacy(), 'automatic', 'small', profile)
    expect(getReportPrintProfile(settings, 'automatic', 'small')).toEqual(profile)
    expect(getReportPrintProfile(settings, 'automatic', 'a4').scalePercent).toBe(79.5)
    expect(getReportPrintProfile(settings, 'summary', 'small').scalePercent).toBe(81.9)
    expect(getReportPrintProfile(settings, 'automatic', 'small', '另一台打印机').scalePercent).toBe(88.3)
    expect(getReportPrintProfile(JSON.parse(JSON.stringify(settings)), 'automatic', 'small')).toEqual(profile)
  })

  it('允许小数缩小和放大，拒绝非数字配置', () => {
    expect(normalizeReportPrintProfile({ scalePercent: 115.27 }).scalePercent).toBe(115.3)
    expect(normalizeReportPrintProfile({ scalePercent: 1 }).scalePercent).toBe(10)
    expect(normalizeReportPrintProfile({ scalePercent: 999 }).scalePercent).toBe(200)
    expect(() => normalizeReportPrintProfile({ scalePercent: 'not-a-number' })).toThrow('缩放')
    expect(() => normalizeReportPrintProfile({ offsetXmm: Infinity })).toThrow('偏移')
  })

  it('恢复推荐值与旧迁移值分开，A4裁剪区不改变字体默认语义', () => {
    expect(getRecommendedReportPrintProfile('automatic', 'small').scalePercent).toBe(88.3)
    expect(getRecommendedReportPrintProfile('summary', 'a4').scalePercent).toBe(91)
    expect(getRecommendedReportPrintProfile('salary', 'a4').fontFamily).toBe('')
  })

  it('针式凭证只保存字体、字号和偏移，保持独立打印机配置', () => {
    const settings = withVoucherPrintProfile(legacy(), 'salary', { fontFamily: '虚构字体', fontScale: 1.2, offsetXmm: 12, offsetYmm: 9 })
    expect(getVoucherPrintProfile(settings, 'salary')).toEqual({ fontFamily: '虚构字体', fontScale: 1.2, offsetXmm: 12, offsetYmm: 9 })
    expect(getVoucherPrintProfile(settings, 'salary', '另一台针打').fontScale).toBe(1.1)
    expect(getReportPrintProfile(settings, 'summary', 'small').scalePercent).toBe(81.9)
  })

  it('单个字体名不能逃出CSS字符串或注入style标签，默认仍由模板提供', () => {
    const css = reportFontCss('虚构"字体</style><script>bad()</script>\\名称')
    expect(css).not.toContain('</style>')
    expect(css).not.toContain('<script>')
    expect(css).toContain('\\3c ')
    expect(reportFontCss('', 'serif')).toBe('serif')
  })

  it('旧报表名称与当前名称使用相同配置，未知普通表不会误套工资明细', () => {
    expect(reportPrintKindForSheet('自动生成')).toBe('automatic')
    expect(reportPrintKindForSheet('五险一金')).toBe('insurance')
    expect(reportPrintKindForSheet('工资发放汇总')).toBe('summary')
    expect(reportPrintKindForSheet('退休房补')).toBe('retired-housing')
    expect(reportPrintKindForSheet('遗属补助')).toBe('survivor')
    expect(reportPrintKindForSheet('退休工资')).toBe('salary')
    expect(reportPrintKindForSheet('其他工资')).toBe('salary')
  })
})
