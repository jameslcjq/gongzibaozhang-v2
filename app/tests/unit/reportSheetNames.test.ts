import { describe, expect, it } from 'vitest'
import {
  LEGACY_PAYROLL_SUMMARY_SHEET_NAME,
  PAYROLL_SUMMARY_SHEET_NAME,
  PREVIOUS_PAYROLL_SUMMARY_SHEET_NAME,
  isPayrollSummarySheetName,
  payrollSummaryDisplayName,
  payrollSummaryDisplayTitle
} from '../../src/shared/reportSheetNames'
import { isCustomStyledSheet, reportSheetClass } from '../../src/renderer/src/monthly-payroll/reportPresentation'

describe('工资汇总的表名兼容', () => {
  it('写入用新名', () => {
    expect(PAYROLL_SUMMARY_SHEET_NAME).toBe('工资汇总')
  })

  // 表名同时是报表快照里的标识：2.5.17 及以前生成的记录，快照里存的是老名字。
  // 读的地方只认新名的话，历史记录会表格空白、页脚核对静默跳过、打印全部漏掉它。
  it('识别时新旧都认', () => {
    expect(isPayrollSummarySheetName(PAYROLL_SUMMARY_SHEET_NAME)).toBe(true)
    expect(isPayrollSummarySheetName(PREVIOUS_PAYROLL_SUMMARY_SHEET_NAME)).toBe(true)
    expect(isPayrollSummarySheetName(LEGACY_PAYROLL_SUMMARY_SHEET_NAME)).toBe(true)
    expect(PREVIOUS_PAYROLL_SUMMARY_SHEET_NAME).toBe('工资发放汇总')
    expect(LEGACY_PAYROLL_SUMMARY_SHEET_NAME).toBe('工退遗汇总')
    expect(payrollSummaryDisplayName(LEGACY_PAYROLL_SUMMARY_SHEET_NAME)).toBe('工资汇总')
    expect(payrollSummaryDisplayTitle('某单位工资发放汇总表')).toBe('某单位工资汇总表')
  })

  it('不误伤其它表', () => {
    for (const name of ['自动生成', '五险一金', '报销凭证', '凭证', '补发工资', '保险导入', '退休房补']) {
      expect(isPayrollSummarySheetName(name)).toBe(false)
    }
    expect(isPayrollSummarySheetName(undefined)).toBe(false)
  })

  // 版式是按表名派生的，老快照必须拿到跟新名一样的样式，否则打印会走错版面。
  it('新旧名拿到同一套版式', () => {
    for (const name of [PAYROLL_SUMMARY_SHEET_NAME, PREVIOUS_PAYROLL_SUMMARY_SHEET_NAME, LEGACY_PAYROLL_SUMMARY_SHEET_NAME]) {
      expect(reportSheetClass(name)).toBe('sheet-summary')
      expect(isCustomStyledSheet(name)).toBe(true)
    }
  })
})
