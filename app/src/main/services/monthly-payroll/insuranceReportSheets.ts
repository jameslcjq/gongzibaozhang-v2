import {
  assertPayrollOutputPersonnelScope,
  PayrollArrearsAttributionReviewRequired,
  PayrollBlankTaxReviewRequired,
  PayrollPersonalTaxReviewRequired,
  PayrollSocialDiffReviewRequired,
  payrollTaxSourceFingerprint,
  payrollTaxWarnings,
  payrollZeroUnmatchedTaxMessages,
  personallyPaidTaxMessage,
  type ConfirmedBlankTaxZero,
  type ConfirmedSocialActiveDiff
} from '../temporary-payroll/temporaryStaffOutputScope'
import { PayrollWriteReviewRequired, payrollReviewSourceHash } from './integratedPayroll'
import { readFinalInsuranceResults, overlayInsuranceBackpay } from '../insuranceFinalResults'
import { withExclusiveBusinessOperation } from '../businessOperationGate'
import { mkdirSync } from 'node:fs'
import { getDatabase } from '../../db/connection'
import { mergeSalaryImportScopes, readSalaryImportScope } from './salaryImportScope'
import { join } from 'node:path'
import { failRule, okRule } from '../ruleResult'
import type {
  MonthlyPayrollReconciliationResult,
  MonthlyPayrollReportResult,
  MonthlyPayrollReportSheet,
  MonthlyPayrollVoucherPageCounts,
  MonthlyPayrollWorkflowInput,
  RuleResult,
  UnitSettings,
  WorkflowMessageTooltip
} from '../../../shared/types'
import { PAYROLL_SUMMARY_SHEET_NAME } from '../../../shared/reportSheetNames'
import { readUnitSettings } from '../unitSettings'
import { readMonthlyPayrollPrintSettings } from '../printSettings'
import { getReportPrintProfile } from '../../../shared/reportPrintSettings'
import { appendMainLog } from '../mainLog'
import {
  loadIntegratedActiveAggregates,
  loadIntegratedActiveBackpayRows,
  loadIntegratedActiveHousingFund,
  loadIntegratedActivePersonalInsuranceTotals,
  loadIntegratedRetiredBackpayRows,
  loadIntegratedSimpleAggregates,
  loadRetiredHousingDetails,
  loadRetiredSummary,
  runDetailImports
} from './monthlyPayrollDataLoaders'
import { getMonthlyPayrollTempPath } from '../../config/paths'
import {
  parseSalaryWorkbook,
  parseSocialSecurityWorkbook,
  parseTaxWorkbook
} from './monthlyPayrollParsers'
import {
  applyTaxAndRecomputeIntegratedActive,
  buildIntegratedActiveBackpayAdjustmentPlan,
  buildIntegratedActiveIdCardResolver,
  buildIntegratedActiveWriteBackPlan,
  buildIntegratedOtherWriteBackPlan,
  buildMonthlyPayrollWriteBackPreview,
  comparePayrollPeople,
  formatCompareTooltipLines,
  formatCompareMessage,
  formatCompareWarning,
  getActiveCompareFields,
  loadIntegratedTablesSnapshot,
  mergeAppliedWriteBackPreview,
  mergeIntegratedWriteBackPlans,
  recomputeIntegratedOtherLikeWorksheet,
  summarizeIntegratedActive,
  summarizeIntegratedOtherLikeWorksheet,
  survivorCompareFields,
  type CompareSummary,
  type IntegratedIdCardResolver,
} from './integratedPayroll'
import { readMonthlyPayrollSettings } from './monthlyPayrollSettings'
import {
  findSameMonthlyPayrollRun,
  findMonthlyPayrollSourceSalaryOriginalPath,
  fingerprintReportSheets,
  isMonthlyPayrollMonthArchived,
  normalizeMonthlyPayrollDataSourceMode,
  persistMonthlyPayrollRun,
  recordRunSalaryTablesFingerprint,
} from './monthlyPayrollRuns'
import { buildRetireeHousingChangeFile } from './retireeHousingChangeFile'
import { buildActiveSalaryChangeFile } from './activeSalaryChangeFile'
import { buildRetiredBackpaySheet, RETIRED_BACKPAY_SHEET_NAME } from './retiredBackpaySheet'
import { previousRetireePushReminder } from './retireePushReminder'
import { registerMonthlyPayrollSources } from './monthlyPayrollSources'
import { computeSalaryTablesFingerprint } from './salaryTablesFingerprint'
import {
  buildInsuranceVoucherUsage,
  buildSalaryVoucherUsage,
  buildVoucherSheet,
  departmentEconomicSubjectForSocialItem,
  formatVoucherAmount,
  toChineseRmb
} from './voucherSheet'
import { sumSocialByCanonicalName } from './socialSecuritySummary'
import { resolveInsuranceImportPayee } from './insuranceImportPayee'
import { groupInsurancePaymentRows } from './insurancePaymentGrouping'
import { getCachedSalaryPrintSummary } from './salaryPrintPageCache'
import { normalizeSalaryPrintPaper } from '../../../shared/salaryPrintPaper'
import {
  applyVoucherPageCounts,
  countRetiredHousingPrintPages,
  RETIRED_HOUSING_REPORT_SHEET_NAME
} from './voucherPageCounts'
import {
  buildSalaryImportWorkbookSheets,
  writeSalaryImportWorkbookSheets,
  type SalaryImportWorkbookSheet
} from './salaryImportWorkbook'
import {
  addBackpayAdjustment,
  addSignedBackpayAdjustment,
  createBackpayAdjustmentRow,
  hasBackpayAdjustments
} from './backpayAdjustmentRows'
import type {
  IntegratedActiveAggregates,
  IntegratedSimpleAggregates,
  PersonalInsuranceTotals,
  RetiredHousingPerson,
  RetiredSummary,
  SalarySummary,
  SocialSecuritySummary,
  TaxSummary
} from './monthlyPayrollTypes'
import {
  formatMoney,
  normalizeIdCard,
  num,
  roundMoney,
  text
} from './monthlyPayrollUtils'
import { activeBackpayAdjustmentTotals } from './salaryBackpayAdjustments'
import {
  gridColumns,
  timestamp,
  writeWorkbook
} from './monthlyPayrollWorkbookUtils'
import {
  assertCurrentPayrollPeriod,
  assertIntegratedTablesMatchPeriod,
  isIntegratedDataSource,
  missingSourceMessage,
  normalizeList,
  normalizeMonthlyPayrollInput,
  validateMonthlyPayrollSourcePeriods
} from './monthlyPayrollPeriodChecks'
import {
  appendBusinessSummaryMessages,
  buildBusinessSummary,
  buildSalarySummaryFromIntegratedAggregates,
  buildSalaryWorkbookBusinessSummary
} from './monthlyPayrollBusinessSummary'
import {
  readConfirmedIdentityAliasMap,
  saveConfirmedIdentityAliases,
  type ConfirmedIdentityAliasMap
} from './monthlyPayrollIdentityAliases'
import {
  applyTaxToSalarySummary,
  backupAndWriteTaxToSalaryWorkbook,
  buildTaxByIdCardFromSummary,
  buildWorkbookTaxByIdCardMap,
  taxRowsForActivePayroll
} from './monthlyPayrollTax'
import {
  isMonthlyPayrollReconciliationReusable,
  reconcileMonthlyPayrollReport
} from './monthlyPayrollReconciliation'
import { resolveHousingFund } from './monthlyPayrollReportSheets'


export function buildSocialOnlyReportSheets(
  socialSecurity: SocialSecuritySummary | undefined,
  tax: TaxSummary | undefined,
  unit: UnitSettings,
  integratedActiveHousingFund = 0,
  salary?: SalarySummary,
  retired: RetiredSummary = { count: 0, housing: 0, payable: 0, actualPay: 0 },
  period: { year: number; month: number } = { year: new Date().getFullYear(), month: new Date().getMonth() + 1 }
): MonthlyPayrollReportSheet[] {
  if (!socialSecurity) throw new Error('生成社保报账需要放入社保未申报汇总文件')

  const today = new Date(period.year, period.month - 1, 1)
  const payrollMonth = `${period.year}年${period.month}月`
  const summaryMonth = `${period.month}月份`
  const unitCode = text(unit.unitImportCode)
  const summaryUnitName = shortInsuranceSummaryUnitName(unit.unitFullName)
  const subtitleRight = '（自动生成表）                            单位：元'
  const active: Record<string, number> = salary ? { ...salary.active } : {}
  active['住房公积金'] = salary
    ? resolveHousingFund(salary, integratedActiveHousingFund)
    : roundMoney(integratedActiveHousingFund)
  const activeTax = roundMoney((tax?.totalTax ?? 0) - (tax?.schoolHireTax ?? 0))
  active['个税'] = activeTax
  const arrearsItems = socialSecurity.arrearsImportItems ?? []
  const arrearsTotal = roundMoney(arrearsItems.reduce((sum, [, amount]) => sum + num(amount), 0))
  const arrearsPension = roundMoney(arrearsItems.filter(([item]) => item.includes('养老')).reduce((sum, [, amount]) => sum + num(amount), 0))
  const arrearsAnnuity = roundMoney(arrearsItems.filter(([item]) => item.includes('年金')).reduce((sum, [, amount]) => sum + num(amount), 0))
  const arrearsOther = roundMoney(arrearsTotal - arrearsPension - arrearsAnnuity)
  const socialTotal = roundMoney(Object.values(socialSecurity.byItem).reduce((sum, amount) => sum + amount, 0) + arrearsTotal)
  const insuranceTax = roundMoney(activeTax + (tax?.schoolHireTax ?? 0))
  const insuranceVoucherTotal = roundMoney(socialTotal + insuranceTax + num(active['住房公积金']) * 2)
  const survivorTotal = salary ? num(salary.survivor['合计']) : 0
  const retiredActualPay = salary ? roundMoney(retired.actualPay || retired.payable || retired.housing) : 0
  const retiredHousing = retiredActualPay
  // 口径同 buildReportSheets：个人代扣合计含个税，见那里的说明。
  const activeWithholdingTotal = salary
    ? roundMoney(num(active['应发工资合计']) - num(active['实发工资合计']))
    : 0
  const basicActual = salary ? roundMoney(num(active['应发基础工资']) - activeWithholdingTotal) : 0
  const salaryReimburseTotal = salary
    ? roundMoney(num(active['应发工资合计']) + survivorTotal + retiredHousing)
    : 0
  const actualPay = salary
    ? roundMoney(num(active['实发工资合计']) + survivorTotal + retiredActualPay)
    : 0

  const insurancePersonalPension = sumSocialByCanonicalName(socialSecurity, '养老保险个人')
  const insuranceUnitPension = sumSocialByCanonicalName(socialSecurity, '养老保险单位')
  const insurancePersonalAnnuity = sumSocialByCanonicalName(socialSecurity, '职业年金个人')
  const insuranceUnitAnnuity = sumSocialByCanonicalName(socialSecurity, '职业年金单位')
  const insurancePersonalMedical = sumSocialByCanonicalName(socialSecurity, '医保个人')
  const insuranceUnitMedical = sumSocialByCanonicalName(socialSecurity, '医保单位')
  const insuranceMaternity = sumSocialByCanonicalName(socialSecurity, '生育保险')
  const insurancePersonalUnemployment = sumSocialByCanonicalName(socialSecurity, '失业保险个人')
  const insuranceUnitUnemployment = roundMoney(
    sumSocialByCanonicalName(socialSecurity, '失业保险单位') +
      sumSocialByCanonicalName(socialSecurity, '工伤保险')
  )
  const titleInsurance = `${unit.unitFullName}${payrollMonth}五险一金明细`
  const insuranceSheet: MonthlyPayrollReportSheet = {
    name: '五险一金',
    columns: gridColumns(7),
    showColumnHeader: false,
    columnWidths: [25.75, 9.16, 8, 1.75, 26.25, 9.16, 9.16],
    rowHeights: [27, null, 22.5, 21, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null],
    merges: ['A1:G1', 'A2:G2', 'A3:C3', 'E3:G3', 'D3:D21'],
    rows: [
      [titleInsurance, '', '', '', '', '', ''],
      [subtitleRight, '', '', '', '', '', ''],
      ['财务会计', '', '', '', '预算会计', '', ''],
      ['项目', '借方金额', '贷方金额', '', '项目', '借方金额', '贷方金额'],
      ['养老保险', roundMoney(insurancePersonalPension + insuranceUnitPension), '', '', '养老保险（个人）', insurancePersonalPension, ''],
      ['职业年金', roundMoney(insurancePersonalAnnuity + insuranceUnitAnnuity), '', '', '养老保险（单位）', insuranceUnitPension, ''],
      ['医保', roundMoney(insurancePersonalMedical + insuranceUnitMedical), '', '', '职业年金（个人）', insurancePersonalAnnuity, ''],
      ['生育保险', insuranceMaternity, '', '', '职业年金（单位）', insuranceUnitAnnuity, ''],
      ['工伤失业', roundMoney(insurancePersonalUnemployment + insuranceUnitUnemployment), '', '', '医保等（个人）', insurancePersonalMedical, ''],
      ['住房公积金（个人）', num(active['住房公积金']), '', '', '医保等（单位）', insuranceUnitMedical, ''],
      ['住房公积金（单位）', num(active['住房公积金']), '', '', '生育保险', insuranceMaternity, ''],
      ['个税', insuranceTax, '', '', '工伤失业（个人）', insurancePersonalUnemployment, ''],
      ['补缴养老保险', arrearsPension, '', '', '工伤失业（单位）', insuranceUnitUnemployment, ''],
      ['补缴职业年金', arrearsAnnuity, '', '', '住房公积金（个人）', num(active['住房公积金']), ''],
      ['补缴医保、工伤失业等', arrearsOther, '', '', '住房公积金（单位）', num(active['住房公积金']), ''],
      ['付五险一金、个税等（零余额）', '', roundMoney(insuranceVoucherTotal - arrearsTotal), '', '个税', insuranceTax, ''],
      ['付补交各类保险等（9674银行存款）', '', arrearsTotal, '', '补缴养老保险', arrearsPension, ''],
      ['', '', '', '', '补缴职业年金', arrearsAnnuity, ''],
      ['', '', '', '', '补缴医保、工伤失业等', arrearsOther, ''],
      ['', '', '', '', '付五险一金、个税等（零余额）', '', roundMoney(insuranceVoucherTotal - arrearsTotal)],
      ['', '', '', '', '付补交各类保险等（9674银行存款）', '', arrearsTotal]
    ]
  }

  const voucherPrintSheet: MonthlyPayrollReportSheet = {
    name: '报销凭证',
    columns: ['项目', '报账单位', '报销金额', '未报销金额', '实际付款金额', '支付令', '同城转账', '支付方式', '用途', '大写金额', '年', '月', '日', '未报销大写'],
    rows: [[
      '五险一金',
      unit.unitFullName,
      insuranceVoucherTotal,
      '',
      insuranceVoucherTotal,
      unitCode,
      '',
      '转账支票',
      buildInsuranceVoucherUsage(active, socialSecurity, insuranceTax, insuranceVoucherTotal),
      toChineseRmb(insuranceVoucherTotal),
      today.getFullYear(),
      today.getMonth() + 1,
      today.getDate(),
      ''
    ]]
  }

  const voucherSheet = buildVoucherSheet(
    {
      unit,
      today,
      active,
      socialSecurity,
      activeTax,
      insuranceTax,
      actualPay,
      basicActual,
      teachingAge: salary ? num(active['教龄津贴']) : 0,
      ruralTotal: salary ? roundMoney(num(active['乡镇补贴']) + num(active['边远乡镇补贴'])) : 0,
      housing: salary ? num(active['住房补贴']) : 0,
      performance: salary ? num(active['基础性绩效']) : 0,
      traffic: salary ? num(active['交通补贴']) : 0,
      survivorTotal,
      retiredHousing,
      salaryReimburseTotal,
      insuranceVoucherTotal,
      withholdingTotal: activeWithholdingTotal,
      salaryVoucherInsurance: activeWithholdingTotal
    },
    { includeSalaryVoucher: Boolean(salary), includeInsuranceVoucher: true }
  )

  const insuranceImportSheet: MonthlyPayrollReportSheet = {
    name: '保险导入',
    columns: [
      '*单位代码',
      '*单位名称',
      '*部门经济科目代码',
      '*部门经济科目名称',
      '摘要',
      '*金额',
      '*收款账户名称',
      '*收款账户开户行',
      '*收款账户账号',
      '经办人',
      '审核人',
      '支付业务类型',
      '确认不是政府采购项目支付'
    ],
    columnWidths: [12, 18, 14, 18, 28, 12, 22, 22, 22, 10, 10, 14, 22],
    rows: groupInsurancePaymentRows(buildInsuranceImportItems(socialSecurity, active, activeTax).map(([item, amount]) => {
      const payee = resolveInsuranceImportPayee(item, unit)
      const economicSubject = departmentEconomicSubjectForSocialItem(item)
      return [
        unitCode,
        unit.unitFullName,
        economicSubject.code,
        economicSubject.name,
        `${summaryUnitName}${summaryMonth}${item}`,
        amount,
        payee.name,
        payee.bank,
        payee.account,
        '',
        '',
        '',
        '是'
      ]
    }), `${summaryUnitName}${summaryMonth}`)
  }

  return [insuranceSheet, voucherPrintSheet, voucherSheet, insuranceImportSheet]
}


export function shortInsuranceSummaryUnitName(unitFullName: string): string {
  return text(unitFullName).replace(/^沭阳县/, '')
}


export function buildInsuranceImportItems(
  socialSecurity: SocialSecuritySummary,
  active: Record<string, number>,
  activeTax: number
): Array<[string, number]> {
  const housingFund = num(active['住房公积金'])
  const regular = socialSecurity.schoolHire ? { ...socialSecurity, byItem: socialSecurity.schoolHire.regularByItem } : socialSecurity
  const socialPersonal = socialPersonalInsuranceTotals(regular)
  const schoolItems: Array<[string, number]> = socialSecurity.schoolHire ? [
    ...Object.entries(socialSecurity.schoolHire.byItem).map(([item, amount]): [string, number] => [`校聘${item}`, amount]),
    ['校聘个人所得税', socialSecurity.schoolHire.tax]
  ] : []
  return [
    ['养老保险个人', socialPersonal.pension],
    ['养老保险单位', sumSocialByCanonicalName(regular, '养老保险单位')],
    ['职业年金个人', socialPersonal.annuity],
    ['职业年金单位', sumSocialByCanonicalName(regular, '职业年金单位')],
    ['医保个人', socialPersonal.medical],
    ['医保单位', sumSocialByCanonicalName(regular, '医保单位')],
    ['生育保险', sumSocialByCanonicalName(regular, '生育保险')],
    ['失业保险个人', socialPersonal.unemployment],
    ['失业保险单位', sumSocialByCanonicalName(regular, '失业保险单位')],
    ['工伤保险', sumSocialByCanonicalName(regular, '工伤保险')],
    ['住房公积金个人', housingFund],
    ['住房公积金单位', housingFund],
    ['个人所得税', activeTax],
    ...(socialSecurity.arrearsImportItems ?? []),
    ...schoolItems
  ].filter(([, amount]) => num(amount) !== 0) as Array<[string, number]>
}


export function buildPersonalInsuranceCheck(
  socialSecurity: SocialSecuritySummary | undefined,
  salary: SalarySummary | undefined,
  integrated: PersonalInsuranceTotals,
  options?: { socialActiveDiffConfirmed?: boolean }
): { messages: string[]; warnings: string[] } {
  if (!socialSecurity) return { messages: [], warnings: [] }
  const social = socialPersonalInsuranceTotals(socialSecurity.schoolHire ? { ...socialSecurity, byItem: socialSecurity.schoolHire.regularByItem } : socialSecurity)
  const salaryTotals = salary ? salaryPersonalInsuranceTotals(salary) : undefined
  const salaryDiffs = salaryTotals
    ? diffPersonalInsuranceTotals(social, salaryTotals, '工资表', { includeHousing: false })
    : []
  const integratedDiffs = diffPersonalInsuranceTotals(social, integrated, '在职工资', { includeHousing: false })
  const socialFourTotal = roundMoney(social.pension + social.annuity + social.medical + social.unemployment)
  const salaryFourTotal = salaryTotals
    ? roundMoney(salaryTotals.pension + salaryTotals.annuity + salaryTotals.medical + salaryTotals.unemployment)
    : 0
  const integratedFourTotal = roundMoney(
    integrated.pension + integrated.annuity + integrated.medical + integrated.unemployment
  )
  const messages = [
    salaryTotals
      ? `个人四险核对：社保文件四项合计 ${formatMoney(socialFourTotal)}，工资表 ${formatMoney(salaryFourTotal)}，在职工资 ${formatMoney(integratedFourTotal)}`
      : `个人四险核对：社保文件四项合计 ${formatMoney(socialFourTotal)}，在职工资 ${formatMoney(integratedFourTotal)}`
  ]
  // 公积金双方对比（社保 XLS 没有公积金数据）
  const housingDiff = salaryTotals ? roundMoney(salaryTotals.housing - integrated.housing) : 0
  if (salaryTotals) {
    messages.push(
      `公积金个人核对：工资表 ${formatMoney(salaryTotals.housing)}，在职工资 ${formatMoney(integrated.housing)}` +
        (Math.abs(housingDiff) < 0.01 ? '（一致）' : `，差额 ${formatMoney(housingDiff)}`)
    )
  }
  const socialDiffConfirmed = options?.socialActiveDiffConfirmed === true
  if (socialDiffConfirmed) {
    if (salaryDiffs.length) messages.push(`社保个人四险与工资表不一致（已人工确认，按实际社保申报入账）：${salaryDiffs.join('；')}`)
    if (integratedDiffs.length) messages.push(`社保个人四险与在职工资不一致（已人工确认，按实际社保申报入账）：${integratedDiffs.join('；')}`)
  }
  const warnings = [
    ...(!socialDiffConfirmed && salaryDiffs.length ? [`社保个人四险与工资表不一致：${salaryDiffs.join('；')}`] : []),
    ...(!socialDiffConfirmed && integratedDiffs.length ? [`社保个人四险与在职工资不一致：${integratedDiffs.join('；')}`] : []),
    ...(salaryTotals && Math.abs(housingDiff) >= 0.01
      ? [`公积金个人与在职工资不一致：差额 ${formatMoney(housingDiff)}`]
      : [])
  ]
  if (warnings.length === 0 && !socialDiffConfirmed) {
    messages.push(
      salaryTotals
        ? '个人五险一金核对：社保文件、工资表、在职工资金额一致'
        : '个人四险核对：社保文件与在职工资金额一致'
    )
  }
  return { messages, warnings }
}


export function socialPersonalInsuranceTotals(socialSecurity: SocialSecuritySummary): PersonalInsuranceTotals {
  return personalInsuranceTotals({
    pension: sumSocialByCanonicalName(socialSecurity, '养老保险个人'),
    annuity: sumSocialByCanonicalName(socialSecurity, '职业年金个人'),
    medical: sumSocialByCanonicalName(socialSecurity, '医保个人'),
    unemployment: sumSocialByCanonicalName(socialSecurity, '失业保险个人'),
    housing: 0
  })
}


export function salaryPersonalInsuranceTotals(salary: SalarySummary): PersonalInsuranceTotals {
  return personalInsuranceTotals({
    pension: num(salary.active['养老保险']),
    annuity: num(salary.active['职业年金']),
    medical: num(salary.active['医保大病统筹']),
    unemployment: num(salary.active['失业保险']),
    housing: num(salary.active['住房公积金'])
  })
}


export function personalInsuranceTotals(
  values: Omit<PersonalInsuranceTotals, 'total'>
): PersonalInsuranceTotals {
  return {
    ...values,
    total: roundMoney(
      values.pension + values.annuity + values.medical + values.unemployment + values.housing
    )
  }
}


export function diffPersonalInsuranceTotals(
  social: PersonalInsuranceTotals,
  target: PersonalInsuranceTotals,
  targetName: string,
  options: { includeHousing?: boolean } = {}
): string[] {
  const includeHousing = options.includeHousing ?? true
  const itemDiffs: Array<[keyof PersonalInsuranceTotals, string]> = [
    ['pension', '养老保险个人'],
    ['annuity', '职业年金个人'],
    ['medical', '医保个人'],
    ['unemployment', '失业保险个人'],
    ...(includeHousing ? [['housing', '住房公积金个人'] as [keyof PersonalInsuranceTotals, string]] : [])
  ]
  const messages: string[] = []
  for (const [key, label] of itemDiffs) {
    const difference = roundMoney(social[key] - target[key])
    if (Math.abs(difference) >= 0.01) {
      messages.push(`${label} 社保=${formatMoney(social[key])} / ${targetName}=${formatMoney(target[key])} / 差额=${formatMoney(difference)}`)
    }
  }
  // 合计单独算：不含公积金时，仅对 4 项求和；包含公积金时用 5 项 total
  const socialSum = includeHousing
    ? social.total
    : roundMoney(social.pension + social.annuity + social.medical + social.unemployment)
  const targetSum = includeHousing
    ? target.total
    : roundMoney(target.pension + target.annuity + target.medical + target.unemployment)
  const totalDiff = roundMoney(socialSum - targetSum)
  if (Math.abs(totalDiff) >= 0.01) {
    const label = includeHousing ? '五项合计' : '四项合计'
    messages.push(`${label} 社保=${formatMoney(socialSum)} / ${targetName}=${formatMoney(targetSum)} / 差额=${formatMoney(totalDiff)}`)
  }
  return messages
}
