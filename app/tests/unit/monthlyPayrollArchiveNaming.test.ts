import { describe, expect, it } from 'vitest'
import {
  buildMonthlyPayrollArchiveFileName,
  findMonthlyPayrollArchivedSourcePaths,
  isMonthlyPayrollArchivedFileForLabel,
  stripMonthlyPayrollFileNameMarker
} from '../../src/shared/monthlyPayrollArchiveNaming'

describe('工资报账月结归档文件名', () => {
  it('新归档文件不再保留任何“工资报账”字样', () => {
    const name = buildMonthlyPayrollArchiveFileName(
      '工资导入',
      '20260808',
      '工资报账_工资导入_20260808183000.xls'
    )
    expect(name).toBe('工资导入_20260808_工资导入_20260808183000.xls')
    expect(name).not.toContain('工资报账')
    expect(stripMonthlyPayrollFileNameMarker('工资报账月结_清单_20260808.json')).toBe('清单_20260808.json')
  })

  it('新旧归档文件都能继续识别', () => {
    const originalName = '512扎下小学.xlsx'
    expect(
      isMonthlyPayrollArchivedFileForLabel(
        '工资表_20260808_512扎下小学.xlsx',
        '工资表',
        originalName
      )
    ).toBe(true)
    expect(
      isMonthlyPayrollArchivedFileForLabel(
        '工资导入_20260808_工资导入_20260808183000.xls',
        '工资导入',
        '工资报账_工资导入_20260808183000.xls'
      )
    ).toBe(true)
    expect(
      isMonthlyPayrollArchivedFileForLabel(
        '工资报账月结_工资表_20260808_512扎下小学.xlsx',
        '工资表',
        originalName
      )
    ).toBe(true)
    expect(
      isMonthlyPayrollArchivedFileForLabel('社保_20260808_其他文件.xlsx', '工资表', originalName)
    ).toBe(false)
  })

  it('分别解析工资表和个税的月结归档回退路径', () => {
    const manifest = [
      'D:\\工资数据\\2026-08\\工资表_2026-08-24_工资表.xlsx',
      'D:\\工资数据\\2026-08\\个税_2026-08-24_个税.xlsx',
      'D:\\工资数据\\2026-08\\社保_2026-08-24_社保.xlsx'
    ]
    expect(findMonthlyPayrollArchivedSourcePaths(
      manifest,
      'D:\\数据导入\\工资表.xlsx',
      ['写入个税工资表', '工资表']
    )).toEqual([manifest[0]])
    expect(findMonthlyPayrollArchivedSourcePaths(
      manifest,
      'D:\\数据导入\\个税.xlsx',
      ['个税']
    )).toEqual([manifest[1]])
  })
})
