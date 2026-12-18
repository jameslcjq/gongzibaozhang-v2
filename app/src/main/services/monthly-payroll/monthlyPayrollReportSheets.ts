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
import {
  buildInsuranceImportItems,
  buildPersonalInsuranceCheck,
  diffPersonalInsuranceTotals,
  personalInsuranceTotals,
  salaryPersonalInsuranceTotals,
  shortInsuranceSummaryUnitName,
  socialPersonalInsuranceTotals
} from './insuranceReportSheets'

// 财政凭证附件要求：保险凭证固定 7 页；工资凭证页数另按工资表、遗补、退休房补动态统计。
export const INSURANCE_VOUCHER_ATTACHMENT_PAGES = 7


export function reconciliationIssueMessages(
  reconciliation: MonthlyPayrollReconciliationResult | undefined
): string[] {
  return (reconciliation?.issues ?? [])
    .slice(0, 8)
    .map((issue) => issue.message)
}


export function buildReportSheets(
  salary: SalarySummary,
  socialSecurity: SocialSecuritySummary | undefined,
  tax: TaxSummary | undefined,
  retired: RetiredSummary = { count: 0, housing: 0, payable: 0, actualPay: 0 },
  unit: UnitSettings,
  integratedActiveHousingFund = 0,
  retiredHousingPeople: RetiredHousingPerson[] = [],
  integratedAggregates?: {
    active: IntegratedActiveAggregates
    retired: IntegratedSimpleAggregates
    other: IntegratedSimpleAggregates
  },
  integratedBackpayRows?: Array<Array<string | number>>,
  activeIdCardResolver?: IntegratedIdCardResolver,
  period: { year: number; month: number } = { year: new Date().getFullYear(), month: new Date().getMonth() + 1 }
): MonthlyPayrollReportSheet[] {
  const active = { ...salary.active }
  const survivor = salary.survivor
  const socialRows = socialSecurity
    ? Object.entries(socialSecurity.byItem).map(([item, amount]) => [item, amount] as [string, number])
    : []
  const arrearsItems = socialSecurity?.arrearsImportItems ?? []
  const arrearsTotal = roundMoney(arrearsItems.reduce((sum, [, amount]) => sum + num(amount), 0))
  const arrearsPension = roundMoney(arrearsItems.filter(([item]) => item.includes('养老')).reduce((sum, [, amount]) => sum + num(amount), 0))
  const arrearsAnnuity = roundMoney(arrearsItems.filter(([item]) => item.includes('年金')).reduce((sum, [, amount]) => sum + num(amount), 0))
  const arrearsOther = roundMoney(arrearsTotal - arrearsPension - arrearsAnnuity)
  const socialTotal = roundMoney(socialRows.reduce((sum, [, amount]) => sum + amount, 0) + arrearsTotal)
  const taxTotal = roundMoney((tax?.totalTax ?? 0) - (tax?.schoolHireTax ?? 0))
  active['住房公积金'] = resolveHousingFund(salary, integratedActiveHousingFund)
  active['个税'] = tax ? taxTotal : 0
  const salaryTotal = num(active['应发工资合计'])
  const survivorTotal = num(survivor['合计'])
  const retiredActualPay = roundMoney(retired.actualPay || retired.payable || retired.housing)
  const retiredHousing = retiredActualPay
  const activeTax = num(active['个税'])
  // 个人代扣合计（含个税）。个税是随保险凭证一起付出去的，工资凭证的平行预算会计和报销凭证用途栏
  // 都必须按含税口径把它从基本工资里扣掉，否则个税会在工资凭证、保险凭证里各记一次。
  // 用「应发−实发」而不是 active['五险一金']：工资表口径该字段已含个税，一体化口径不含，
  // 这个差值两种数据源都成立，也保证报销凭证「报销金额 − 未报销金额 = 实际付款金额」恒等。
  const activeWithholdingTotal = roundMoney(salaryTotal - num(active['实发工资合计']))
  const basicActual = roundMoney(num(active['应发基础工资']) - activeWithholdingTotal)
  const salaryReimburseTotal = roundMoney(salaryTotal + survivorTotal + retiredHousing)
  const actualPay = roundMoney(num(active['实发工资合计']) + survivorTotal + retiredActualPay)
  const withholdingTotal = activeWithholdingTotal
  const useIntegrated = Boolean(integratedAggregates)
  const integratedActive = integratedAggregates?.active
  const integratedRetired = integratedAggregates?.retired
  const integratedOther = integratedAggregates?.other
  const summaryActiveCount = useIntegrated ? integratedActive!.count : salary.activePeople.length
  // 本地一体化模式下「补发工资」独立存放，汇总表末列为「其中在职补发数」，
  // 因此基本工资列与自动生成/凭证 1 借方均须并入补发工资，与工资表模式「应发基础工资」同口径。
  const summaryBasic = useIntegrated
    ? roundMoney(integratedActive!.基本工资 + integratedActive!.补发工资)
    : num(active['应发基础工资'])
  const summaryTeachingAge = useIntegrated ? integratedActive!.教龄津贴 : num(active['教龄津贴'])
  const summaryRural = useIntegrated ? integratedActive!.其他一 : num(active['乡镇补贴'])
  const summaryRemote = useIntegrated ? 0 : num(active['边远乡镇补贴'])
  const summaryHousing = useIntegrated ? integratedActive!.住房补贴 : num(active['住房补贴'])
  const summaryPerformance = useIntegrated ? integratedActive!.基础性绩效 : num(active['基础性绩效'])
  const summaryTraffic = useIntegrated ? integratedActive!.交通补贴 : num(active['交通补贴'])
  const summaryActiveBackpay = useIntegrated
    ? integratedActive!.补发工资
    : roundMoney(num(active['基本补发']) + num(active['绩效补发']))
  // 遗补人数看工资表遗补页的"人数"列（一个遗属代表可能对应多人），不是明细行数；
  // 工资表自己的"汇总"页也是取这一列。取不到时才退回行数。
  const summarySurvivorCount = useIntegrated
    ? integratedOther!.count
    : num(salary.survivor['人数']) || salary.survivorPeople.length
  // 退休、其他工资里的“代扣工资”是以前月份发放错误在本月扣回。
  // 本月报账和记账按本月实际发放额列支，不再把这部分作为本月代扣往来款。
  const summarySurvivorTotal = useIntegrated ? integratedOther!.实发合计 : survivorTotal
  const summaryRetiredHousingTotal = useIntegrated ? integratedRetired!.实发合计 : retiredHousing
  const summaryActivePayable = useIntegrated
    ? integratedActive!.应发工资
    : roundMoney(
        num(active['应发基础工资']) +
          num(active['教龄津贴']) +
          num(active['乡镇补贴']) +
          num(active['边远乡镇补贴']) +
          num(active['住房补贴']) +
          num(active['基础性绩效']) +
          num(active['交通补贴'])
      )
  const salaryBudgetTotal = roundMoney(
    summaryBasic + summaryTeachingAge + summaryRural + summaryRemote + summaryHousing + summaryPerformance
  )
  // 工资汇总页脚的「本月应发/实发」口径：在职 + 遗补 + 退休房补，与表内"财政补助支出"那一行
  // 逐格相加、与报销凭证 C1「工资遗补房补」都一致。工资表模式原来漏了退休房补，两种数据源含义不同。
  const salaryBudgetGrandTotal = useIntegrated
    ? roundMoney(summaryActivePayable + summarySurvivorTotal + summaryRetiredHousingTotal)
    : roundMoney(
        salaryBudgetTotal + summaryTraffic + summarySurvivorTotal + summaryRetiredHousingTotal
      )

  const insuranceTax = roundMoney(activeTax + (tax?.schoolHireTax ?? 0))
  const insuranceVoucherTotal = roundMoney(socialTotal + insuranceTax + num(active['住房公积金']) * 2)
  const payrollMonth = `${period.year}年${period.month}月`
  const today = new Date(period.year, period.month - 1, 1)
  const unitCode = text(unit.unitImportCode)
  const summaryMonth = `${period.month}月份`
  const summaryUnitName = shortInsuranceSummaryUnitName(unit.unitFullName)

  const titleAuto = `${unit.unitFullName}${payrollMonth}工资发放汇总表`
  const subtitleLeft = '       （自动生成表）                单位：元'
  const subtitleRight = '（自动生成表）                            单位：元'
  // 自动生成 / 报销凭证 各行金额：useIntegrated 时全部走本地三张工资表汇总
  const housing = useIntegrated ? integratedActive!.住房补贴 : num(active['住房补贴'])
  const teachingAge = useIntegrated ? integratedActive!.教龄津贴 : num(active['教龄津贴'])
  const traffic = useIntegrated ? integratedActive!.交通补贴 : num(active['交通补贴'])
  const performance = useIntegrated ? integratedActive!.基础性绩效 : num(active['基础性绩效'])
  const ruralTotal = useIntegrated
    ? integratedActive!.其他一
    : roundMoney(num(active['乡镇补贴']) + num(active['边远乡镇补贴']))
  // 自动生成中的"基本工资"=在职工资(岗位+薪级+补发) - 个人代扣(含个税)；其它项保持原口径
  const autoActiveWithholding = useIntegrated
    ? roundMoney(
        integratedActive!.养老保险 +
          integratedActive!.职业年金 +
          integratedActive!.医疗保险 +
          integratedActive!.失业保险 +
          integratedActive!.公积金 +
          integratedActive!.个税 + num(active['保险补缴'])
      )
    : activeWithholdingTotal
  const autoBasicActual = useIntegrated
    ? roundMoney(integratedActive!.基本工资 + integratedActive!.补发工资 - autoActiveWithholding)
    : basicActual
  const autoSurvivorTotal = useIntegrated ? integratedOther!.实发合计 : survivorTotal
  const autoRetiredHousing = useIntegrated ? integratedRetired!.实发合计 : retiredHousing
  const autoActiveTax = useIntegrated ? integratedActive!.个税 : activeTax
  const autoPension = useIntegrated ? integratedActive!.养老保险 : num(active['养老保险'])
  const autoAnnuity = useIntegrated ? integratedActive!.职业年金 : num(active['职业年金'])
  const autoMedical = useIntegrated ? integratedActive!.医疗保险 : num(active['医保大病统筹'])
  const autoUnemployment = useIntegrated ? integratedActive!.失业保险 : num(active['失业保险'])
  const autoHousingFund = useIntegrated ? integratedActive!.公积金 : num(active['住房公积金'])
  const middlePayBasicEtc = roundMoney(autoBasicActual + teachingAge + housing + performance + autoActiveWithholding)
  const middleBorrowTotal = roundMoney(
    middlePayBasicEtc + traffic + ruralTotal + autoSurvivorTotal + autoRetiredHousing
  )
  const leftTotal = roundMoney(
    autoBasicActual + teachingAge + traffic + performance + ruralTotal + housing + autoSurvivorTotal + autoRetiredHousing
  )
  const payrollSummaryTitle = `${unit.unitFullName}${payrollMonth}工资汇总表`
  const summaryWithholdingTotal = useIntegrated ? autoActiveWithholding : withholdingTotal
  const summaryActualPay = roundMoney(salaryBudgetGrandTotal - summaryWithholdingTotal)
  const payrollSummaryFooter = `本月应发：${formatVoucherAmount(salaryBudgetGrandTotal)}，  代扣未发：${formatVoucherAmount(summaryWithholdingTotal)}，  实发：${formatVoucherAmount(summaryActualPay)}。`
  const summaryColumnCount = 13
  const blankRow = (): string[] => Array.from({ length: summaryColumnCount }, () => '')
  const titleRow = (text: string): Array<string | number> => {
    const row: Array<string | number> = blankRow()
    row[0] = text
    return row
  }
  // 上半部分（财政补助支出）13 列；下半部分（代扣款）8 项，靠 2 列合并撑出更宽的视觉宽度
  const summaryColumnWidths = [7, 11, 9, 9, 9, 11, 9, 7, 10, 10, 9, 10, 11]
  const summaryRows: Array<Array<string | number>> = [
    titleRow(payrollSummaryTitle),
    (() => { const r = blankRow() as Array<string | number>; r[summaryColumnCount - 1] = '单位：人、元'; return r })(),
    titleRow('财政补助支出'),
    [
      '在职\n人数',
      '基本\n工资',
      '教龄\n津贴',
      '农村\n补贴',
      '住房\n补贴',
      '基础性\n绩效工资',
      '交通\n补贴',
      '遗补\n人数',
      '遗补\n金额',
      '退休\n房补',
      '民办合同\n人数',
      '民办合同\n金额',
      '其中在职\n补发数'
    ],
    [
      summaryActiveCount,
      summaryBasic,
      summaryTeachingAge,
      summaryRural,
      summaryHousing,
      summaryPerformance,
      summaryTraffic,
      summarySurvivorCount,
      summarySurvivorTotal,
      summaryRetiredHousingTotal,
      0,
      0,
      summaryActiveBackpay
    ],
    blankRow(),
    titleRow('代扣款'),
    (() => {
      const r = blankRow() as Array<string | number>
      const headers = [
        '养老\n保险',
        '职业\n年金',
        '医保\n大病统筹',
        '失业\n保险',
        '住房\n公积金',
        '个税',
        '保险\n补缴',
        '小计'
      ]
      // 0-1, 2-3, 4-5, 6-7, 8-9, 10, 11, 12
      const slots = [0, 2, 4, 6, 8, 10, 11, 12]
      headers.forEach((value, idx) => { r[slots[idx]] = value })
      return r
    })(),
    (() => {
      const r = blankRow() as Array<string | number>
      const values: Array<string | number> = [
        autoPension,
        autoAnnuity,
        autoMedical,
        autoUnemployment,
        autoHousingFund,
        autoActiveTax,
        num(active['保险补缴']),
        summaryWithholdingTotal
      ]
      const slots = [0, 2, 4, 6, 8, 10, 11, 12]
      values.forEach((value, idx) => { r[slots[idx]] = value })
      return r
    })(),
    titleRow(payrollSummaryFooter)
  ]

  // 报销凭证 C1 行：useIntegrated 时全部用本地工资数据口径
  const voucherReimburseTotal = useIntegrated ? salaryBudgetGrandTotal : salaryReimburseTotal
  const voucherWithholding = useIntegrated ? autoActiveWithholding : activeWithholdingTotal
  const voucherActualPay = useIntegrated
    ? roundMoney(salaryBudgetGrandTotal - autoActiveWithholding)
    : actualPay

  const sheets: MonthlyPayrollReportSheet[] = [
    {
      name: '自动生成',
      columns: gridColumns(12),
      showColumnHeader: false,
      columnWidths: [5.16, 16.5, 19.5, 27.75, 1.25, 25.5, 8.5, 11.5, 1.5, 26.5, 9, 9],
      rowHeights: [27, null, null, 21, 13.15, 13.15, 13.15, 13.15, 13.15, 13.15, 13.15, 13.15, 13.15, 13.15, 13.15, 13.15, 13.15, 13.15, 13.15],
      merges: ['A1:D1', 'F1:L1', 'C2:D2', 'F2:L2', 'F3:H3', 'J3:L3', 'I3:I19', 'A13:C13'],
      rows: [
        [titleAuto, '', '', '', '', titleAuto, '', '', '', '', '', ''],
        ['', '', subtitleLeft, '', '', subtitleRight, '', '', '', '', '', ''],
        ['', '', '', '', '', '财务会计', '', '', '', '预算会计', '', ''],
        ['序号', '项目', '账户', '金额', '', '项目', '借方金额', '贷方金额', '', '项目', '借方金额', '贷方金额'],
        [1, '基本工资', '其他应解汇款', autoBasicActual, '', '付基本工资、津补贴、绩效等', middlePayBasicEtc, '', '', '付基本工资', autoBasicActual, ''],
        [2, '教龄津贴、交通补贴', '其他应解汇款', roundMoney(teachingAge + traffic), '', '付交通补贴', traffic, '', '', '付教龄津贴', teachingAge, ''],
        [3, '基础性绩效', '其他应解汇款', performance, '', '付农村工作补贴(含边远)', ruralTotal, '', '', '付农村补贴（含边远）', ruralTotal, ''],
        [4, '乡镇补贴（含边远）', '其他应解汇款', ruralTotal, '', '付遗属补助发放', autoSurvivorTotal, '', '', '付住房补贴', housing, ''],
        [5, '住房补贴', '其他应解汇款', housing, '', '付退休人员房补', autoRetiredHousing, '', '', '付绩效工资', performance, ''],
        [6, '遗属补助', '其他应解汇款', autoSurvivorTotal, '', '付合同教师工资', 0, '', '', '付交通补贴', traffic, ''],
        [7, '退休人员房补', '其他应解汇款', autoRetiredHousing, '', '代扣养老保险', '', autoPension, '', '付遗属补助', autoSurvivorTotal, ''],
        [8, '合同教师', '其他应解汇款', 0, '', '代扣职业年金', '', autoAnnuity, '', '付退休人员房补', autoRetiredHousing, ''],
        ['合计：', '', '', leftTotal, '', '代扣医疗保险', '', autoMedical, '', '付合同教师', 0, ''],
        ['', '', '', '', '', '代扣失业保险', '', autoUnemployment, '', '付工资', '', leftTotal],
        ['', '', '', '', '', '代扣住房公积金', '', autoHousingFund, '', '', '', ''],
        ['', '', '', '', '', '代扣个人所得税', '', autoActiveTax, '', '', '', ''],
        ['', '', '', '', '', '代扣保险补缴', '', num(active['保险补缴']), '', '', '', ''],
        ['', '', '', '', '', '付工资', '', leftTotal, '', '', '', ''],
        ['', '', '', '', '', '合计', middleBorrowTotal, middleBorrowTotal, '', '合计', leftTotal, leftTotal]
      ]
    },
    {
      name: PAYROLL_SUMMARY_SHEET_NAME,
      columns: gridColumns(summaryColumnCount),
      showColumnHeader: false,
      columnWidths: summaryColumnWidths,
      rowHeights: [29.65, 17.25, 22, 36, 24, 8, 22, 34, 24, 23],
      merges: [
        'A1:M1',
        'A3:M3',
        'A7:M7',
        'A10:M10',
        'A8:B8', 'C8:D8', 'E8:F8', 'G8:H8', 'I8:J8',
        'A9:B9', 'C9:D9', 'E9:F9', 'G9:H9', 'I9:J9'
      ],
      rows: summaryRows
    },
    {
      name: '报销凭证',
      columns: ['项目', '报账单位', '报销金额', '未报销金额', '实际付款金额', '支付令', '同城转账', '支付方式', '用途', '大写金额', '年', '月', '日', '未报销大写'],
      rows: [
        ...(socialSecurity
          ? [[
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
            ] as Array<string | number>]
          : []),
        [
          'C1工资遗补房补',
          unit.unitFullName,
          voucherReimburseTotal,
          voucherWithholding,
          voucherActualPay,
          unitCode,
          '',
          '转账支票',
          buildSalaryVoucherUsage(active, autoSurvivorTotal, autoRetiredHousing, autoBasicActual, voucherWithholding, voucherReimburseTotal),
          toChineseRmb(voucherReimburseTotal),
          today.getFullYear(),
          today.getMonth() + 1,
          today.getDate(),
          toChineseRmb(voucherWithholding)
        ]
      ]
    },
    {
      name: '补发工资',
      columns: [
        '证件号码',
        '月份',
        '姓名',
        '工资类别',
        '业务年度',
        '岗位工资',
        '薪级工资',
        '岗位津贴',
        '生活补贴',
        '绩效工资',
        '工作性津贴',
        '教（工）龄补贴',
        '特岗性津补贴',
        '交通费',
        '公车补贴',
        '住房补贴',
        '基础绩效奖',
        '补发工资',
        '补扣工资',
        '其他一',
        '其他二',
        '其他三',
        '当月个人所得税',
        '支出一'
      ],
      columnWidths: [20, 6, 10, 9, 10, 10, 10, 10, 10, 10, 11, 12, 12, 9, 9, 10, 11, 10, 10, 9, 9, 9, 13, 9],
      // 只放在职补发；退休补发按一体化退休 8 列模板另出「退休补发工资」页和文件。
      rows: integratedBackpayRows ?? buildBackpayRows(salary, tax, period, activeIdCardResolver)
    }
  ]

  if (socialSecurity) {
    const voucherSheet = buildVoucherSheet(
      {
        unit,
        today,
        active,
        socialSecurity,
        activeTax: autoActiveTax,
        insuranceTax,
        actualPay: useIntegrated ? voucherActualPay : actualPay,
        basicActual: useIntegrated ? autoBasicActual : basicActual,
        teachingAge,
        ruralTotal,
        housing,
        performance,
        traffic,
        survivorTotal: autoSurvivorTotal,
        retiredHousing: autoRetiredHousing,
        salaryReimburseTotal: voucherReimburseTotal,
        insuranceVoucherTotal,
        withholdingTotal: voucherWithholding,
        salaryVoucherInsurance: useIntegrated ? autoActiveWithholding : activeWithholdingTotal
      },
      { includeSalaryVoucher: true, includeInsuranceVoucher: true }
    )
    sheets.splice(sheets.findIndex((s) => s.name === '报销凭证') + 1, 0, voucherSheet)
  }

  if (socialSecurity) {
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
    sheets.splice(1, 0, {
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
    })
    sheets.push({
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
    })
  }

  if (retiredHousingPeople.length > 0) {
    const integratedTitle = `${unit.unitFullName}${payrollMonth}退休教师房补`
    const integratedRows = retiredHousingPeople.map((row, index) => [
      index + 1,
      row.name,
      row.idCard,
      row.housing,
      row.backpay,
      row.payable,
      row.actualPay
    ])
    const integratedSums = {
      housing: roundMoney(retiredHousingPeople.reduce((s, r) => s + r.housing, 0)),
      backpay: roundMoney(retiredHousingPeople.reduce((s, r) => s + r.backpay, 0)),
      payable: roundMoney(retiredHousingPeople.reduce((s, r) => s + r.payable, 0)),
      actualPay: roundMoney(retiredHousingPeople.reduce((s, r) => s + r.actualPay, 0))
    }
    sheets.push({
      name: RETIRED_HOUSING_REPORT_SHEET_NAME,
      columns: gridColumns(7),
      showColumnHeader: false,
      columnWidths: [6, 12, 22, 12, 12, 14, 14],
      merges: ['A1:G1'],
      rows: [
        [integratedTitle, '', '', '', '', '', ''],
        ['序号', '姓名', '证件号码', '住房补贴', '补发工资', '应发工资小计', '实发合计'],
        ...integratedRows,
        ['合计', '', '', integratedSums.housing, integratedSums.backpay, integratedSums.payable, integratedSums.actualPay]
      ]
    })
  }

  return sheets
}


export async function buildVoucherPageCounts(
  input: MonthlyPayrollWorkflowInput,
  sheets: MonthlyPayrollReportSheet[]
): Promise<MonthlyPayrollVoucherPageCounts> {
  // 报销凭证要打印附件页数：工资附件跟实际打印页数走，保险附件按固定规则走。
  const salaryPrintSummary = await getGeneratedSalaryPrintSummary(input)
  const salaryWorkbookPages =
    salaryPrintSummary?.items.filter((item) => ['工资表', '在职工资', '退休工资'].includes(item.label))
      .reduce((sum, item) => sum + item.pages, 0) ?? 0
  const survivorWorkbookPages = salaryPrintSummary?.items
    .filter((item) => ['遗补', '其他工资'].includes(item.label))
    .reduce((sum, item) => sum + item.pages, 0) ?? 0
  const retiredHousingPages = await countRetiredHousingPrintPages(sheets)
  return {
    insuranceAttachmentPages: INSURANCE_VOUCHER_ATTACHMENT_PAGES,
    salaryWorkbookPages,
    survivorWorkbookPages,
    retiredHousingPages,
    salaryAttachmentPages: salaryWorkbookPages + survivorWorkbookPages + retiredHousingPages
  }
}


export async function getGeneratedSalaryPrintSummary(
  input: MonthlyPayrollWorkflowInput
) {
  if ((!input.salaryWorkbookPath && input.dataSourceMode !== 'integrated') || input.processScope === 'social') return null
  try {
    const printSettings = await readMonthlyPayrollPrintSettings()
    const paper = normalizeSalaryPrintPaper(printSettings.salaryPaper)
    return await getCachedSalaryPrintSummary({
      salaryWorkbookPath: input.salaryWorkbookPath ?? '',
      integratedPeriod: input.dataSourceMode === 'integrated' ? { year: Number(input.year), month: Number(input.month) } : undefined,
      taxWorkbookPath: input.taxWorkbookPath,
      paper,
      printProfiles: {
        salary: getReportPrintProfile(printSettings, 'salary', paper),
        survivor: getReportPrintProfile(printSettings, 'survivor', paper)
      }
    })
  } catch (error) {
    console.warn('生成报表时统计工资表页数失败：', error)
    return null
  }
}


export function buildBackpayRows(
  salary: SalarySummary,
  tax: TaxSummary | undefined,
  period: { year: number; month: number },
  activeIdCardResolver?: IntegratedIdCardResolver
): Array<Array<string | number>> {
  // 业务年度/月份取本次报账期间，不取电脑日期。
  const { year, month } = period
  const rowsById = new Map<string, Array<string | number>>()

  const ensureRow = (idCard: string, name: string): Array<string | number> => {
    const outputIdCard = activeIdCardResolver?.(idCard, name) ?? idCard
    const key = normalizeIdCard(outputIdCard)
    const existing = rowsById.get(key)
    if (existing) return existing
    const row = createBackpayAdjustmentRow(key, name, year, month)
    rowsById.set(key, row)
    return row
  }

  for (const person of salary.activePeople) {
    const basicBackpay = num(person.values['基本补发'])
    const performanceBackpay = num(person.values['绩效补发'])
    if (basicBackpay === 0 && performanceBackpay === 0) continue
    const row = ensureRow(person.idCard, person.name)
    addSignedBackpayAdjustment(row, basicBackpay, 'basicIncrease', 'basicDeduction')
    addSignedBackpayAdjustment(row, performanceBackpay, 'performanceIncrease', 'performanceDeduction')
  }

  for (const item of taxRowsForActivePayroll(salary, tax, activeIdCardResolver)) {
    const taxBackpay = -item.taxAmount
    const row = ensureRow(item.idCard, item.name)
    addBackpayAdjustment(row, 'taxDeduction', taxBackpay)
  }

  return [...rowsById.values()].filter(hasBackpayAdjustments)
}


// 工资表口径下，按身份证汇总每人补发负数(补扣)，供重算补扣工资 = 补发负数 + 个税(文件)
export function buildActiveBackpayDeductionMap(
  salary: SalarySummary | undefined,
  confirmedAliases?: ConfirmedIdentityAliasMap
): Record<string, number> {
  const map: Record<string, number> = {}
  for (const person of salary?.activePeople ?? []) {
    const rawId = normalizeIdCard(person.idCard)
    if (!rawId) continue
    const id = confirmedAliases?.get(rawId) ?? rawId
    map[id] = roundMoney((map[id] ?? 0) + activeBackpayAdjustmentTotals(person).deductionTotal)
  }
  return map
}


export function resolveHousingFund(salary: SalarySummary, integratedActiveHousingFund: number): number {
  const peopleTotal = roundMoney(
    salary.activePeople.reduce((sum, person) => sum + num(person.values['公积金']), 0)
  )
  return peopleTotal || num(salary.active['住房公积金']) || roundMoney(integratedActiveHousingFund)
}
