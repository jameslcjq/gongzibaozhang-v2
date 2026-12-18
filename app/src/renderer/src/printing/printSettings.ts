import type { MonthlyPayrollPrintSettings, SalaryPrintPaper } from '../../../shared/types'
import {
  getRecommendedReportPrintProfile,
  getRecommendedVoucherPrintProfile,
  normalizeReportPrintProfile,
  normalizeVoucherPrintProfile,
  reportPrintProfileKey,
  voucherPrintProfileKey,
  type ReportPrintKind,
  type ReportPrintProfile,
  type VoucherPrintKind,
  type VoucherPrintProfile
} from '../../../shared/reportPrintSettings'

/** 只发送本次修改字段，禁止把页面持有的整份过期 profile map 覆盖回后台。 */
export function saveMonthlyPrintSettingsPatch(patch: Partial<MonthlyPayrollPrintSettings>): Promise<MonthlyPayrollPrintSettings> {
  return window.salaryApi.setMonthlyPayrollPrintSettings(patch)
}

export function saveReportPrintProfile(
  settings: Partial<MonthlyPayrollPrintSettings>, kind: ReportPrintKind, paper: SalaryPrintPaper,
  profile: ReportPrintProfile, printerName = settings.reportPrinterName ?? ''
): Promise<MonthlyPayrollPrintSettings> {
  return saveMonthlyPrintSettingsPatch({
    reportPrinterName: printerName,
    salaryPaper: paper,
    reportProfiles: {
      [reportPrintProfileKey(printerName, kind, paper)]: normalizeReportPrintProfile(profile, getRecommendedReportPrintProfile(kind, paper))
    }
  })
}

export function saveVoucherPrintProfile(
  settings: Partial<MonthlyPayrollPrintSettings>, kind: VoucherPrintKind, profile: VoucherPrintProfile,
  printerName = settings.voucherPrinterName ?? ''
): Promise<MonthlyPayrollPrintSettings> {
  return saveMonthlyPrintSettingsPatch({
    voucherPrinterName: printerName,
    voucherProfiles: {
      [voucherPrintProfileKey(printerName, kind)]: normalizeVoucherPrintProfile(profile, getRecommendedVoucherPrintProfile(kind))
    }
  })
}
