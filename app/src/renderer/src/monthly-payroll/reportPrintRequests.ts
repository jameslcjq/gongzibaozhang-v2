import type { MonthlyPayrollPrintSettings, SalaryPrintPaper } from '@shared/types'
import { getReportPrintProfile, type ReportPrintKind, type ReportPrintProfile } from '@shared/reportPrintSettings'

/** 同一请求同时用于预览、打印、PDF 和附件计页，不把缩放留在某一个按钮里。 */
export function monthlyReportPrintProfiles(
  settings: MonthlyPayrollPrintSettings,
  paper: SalaryPrintPaper
): Partial<Record<ReportPrintKind, ReportPrintProfile>> {
  return {
    automatic: getReportPrintProfile(settings, 'automatic', paper),
    insurance: getReportPrintProfile(settings, 'insurance', paper),
    summary: getReportPrintProfile(settings, 'summary', paper),
    'retired-housing': getReportPrintProfile(settings, 'retired-housing', paper),
    salary: getReportPrintProfile(settings, 'salary', paper),
    survivor: getReportPrintProfile(settings, 'survivor', paper)
  }
}
