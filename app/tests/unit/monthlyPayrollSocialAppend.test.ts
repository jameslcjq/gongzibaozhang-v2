import { describe, expect, it } from 'vitest'
import {
  fingerprintReportSheets,
  fingerprintSalaryScopeSheets,
  isSocialAppendToPreviousRun,
  type SocialAppendCheckRun
} from '../../src/main/services/monthly-payroll/payrollRunFingerprint'
import type { MonthlyPayrollReportSheet } from '../../src/shared/types'

// 分两次报（先工资后社保）的追加合并判定：
// 第二次生成只是补齐社保、工资部分未变时，追加更新原记录；工资有变化则回落到“标过期 + 新增”。

function sheet(name: string, rows: Array<Array<string | number>>): MonthlyPayrollReportSheet {
  return { name, columns: ['A', 'B'], rows }
}

/** 工资阶段（无社保）生成的表 */
function salaryStageSheets(basicPay = 1000): MonthlyPayrollReportSheet[] {
  return [
    sheet('自动生成', [['基本工资', basicPay]]),
    sheet('工退遗汇总', [['在职人数', 10]]),
    sheet('报销凭证', [['C1工资遗补房补', basicPay]]),
    sheet('补发工资', [['张三', 50]])
  ]
}

/** 补齐社保后的完整表：工资部分不变，新增社保相关表，报销凭证多出五险一金行 */
function fullSheets(basicPay = 1000): MonthlyPayrollReportSheet[] {
  return [
    sheet('自动生成', [['基本工资', basicPay]]),
    sheet('五险一金', [['养老保险', 200]]),
    sheet('工退遗汇总', [['在职人数', 10]]),
    sheet('报销凭证', [['五险一金', 300], ['C1工资遗补房补', basicPay]]),
    sheet('凭证', [['付工资', basicPay]]),
    sheet('补发工资', [['张三', 50]]),
    sheet('保险导入', [['单位养老', 150]])
  ]
}

function stageRun(sheets: MonthlyPayrollReportSheet[]): SocialAppendCheckRun {
  return {
    sourceSocialPath: null,
    insuranceImportPath: null,
    dataSourceMode: 'salary-workbook',
    reportSnapshot: { sheets }
  }
}

function fullPayload(sheets: MonthlyPayrollReportSheet[]): SocialAppendCheckRun {
  return {
    sourceSocialPath: 'D:/社保费未申报汇总信息.xls',
    insuranceImportPath: 'D:/工资报账_保险导入_x.xlsx',
    dataSourceMode: 'salary-workbook',
    reportSnapshot: { sheets }
  }
}

describe('社保追加合并判定', () => {
  it('工资阶段 → 补社保、工资部分未变：判定为追加', () => {
    const previous = stageRun(salaryStageSheets())
    const payload = fullPayload(fullSheets())
    // 整表指纹必然不同（多了社保表），但工资口径指纹一致
    expect(fingerprintReportSheets(salaryStageSheets())).not.toBe(fingerprintReportSheets(fullSheets()))
    expect(isSocialAppendToPreviousRun(previous, payload)).toBe(true)
  })

  it('工资部分有变化：不追加，回落到标过期+新增', () => {
    const previous = stageRun(salaryStageSheets(1000))
    const payload = fullPayload(fullSheets(1234))
    expect(isSocialAppendToPreviousRun(previous, payload)).toBe(false)
  })

  it('上一条已经报过社保：不追加', () => {
    const previous = {
      ...stageRun(salaryStageSheets()),
      sourceSocialPath: 'D:/旧社保.xls',
      insuranceImportPath: 'D:/旧保险导入.xlsx'
    }
    expect(isSocialAppendToPreviousRun(previous, fullPayload(fullSheets()))).toBe(false)
  })

  it('本次没有社保结果：不追加', () => {
    const payload = { ...fullPayload(fullSheets()), sourceSocialPath: null, insuranceImportPath: null }
    expect(isSocialAppendToPreviousRun(stageRun(salaryStageSheets()), payload)).toBe(false)
  })

  it('数据源模式不同：不追加', () => {
    const payload = { ...fullPayload(fullSheets()), dataSourceMode: 'integrated' as const }
    expect(isSocialAppendToPreviousRun(stageRun(salaryStageSheets()), payload)).toBe(false)
  })

  it('任一侧缺少报表快照：不追加', () => {
    expect(
      isSocialAppendToPreviousRun({ ...stageRun([]), reportSnapshot: null }, fullPayload(fullSheets()))
    ).toBe(false)
    expect(
      isSocialAppendToPreviousRun(stageRun(salaryStageSheets()), { ...fullPayload(fullSheets()), reportSnapshot: { sheets: [] } })
    ).toBe(false)
  })

  it('工资口径指纹：忽略受社保影响的表（五险一金/凭证/保险导入/报销凭证）', () => {
    const changedSocial = fullSheets().map((item) =>
      item.name === '保险导入' ? sheet('保险导入', [['单位养老', 999]]) : item
    )
    expect(fingerprintSalaryScopeSheets(fullSheets())).toBe(fingerprintSalaryScopeSheets(changedSocial))
    expect(fingerprintSalaryScopeSheets(fullSheets())).toBe(fingerprintSalaryScopeSheets(salaryStageSheets()))
  })

  it('工资口径指纹：工资表内容变化能被识别', () => {
    expect(fingerprintSalaryScopeSheets(salaryStageSheets(1000))).not.toBe(
      fingerprintSalaryScopeSheets(salaryStageSheets(1001))
    )
  })

  it('打印类表（退休工资/退休房补）不参与任何指纹', () => {
    const withPrintSheet = [...salaryStageSheets(), sheet('退休房补', [['王五', 800]])]
    expect(fingerprintReportSheets(withPrintSheet)).toBe(fingerprintReportSheets(salaryStageSheets()))
  })
})
