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
import { buildPersonalInsuranceCheck } from './insuranceReportSheets'
import { buildActiveBackpayDeductionMap, resolveHousingFund } from './monthlyPayrollReportSheets'


export const workflowName = '月度工资报账预处理'


export function buildCompareMessageTooltips(summaries: CompareSummary[]): WorkflowMessageTooltip[] {
  const tooltips: WorkflowMessageTooltip[] = []
  for (const summary of summaries) {
    const lines = formatCompareTooltipLines(summary)
    if (lines.length === 0) continue
    tooltips.push({
      message: formatCompareMessage(summary),
      lines
    })
    if (summary.added + summary.removed + summary.changed > 0) {
      tooltips.push({
        message: formatCompareWarning(summary),
        lines
      })
    }
  }
  return tooltips
}


export async function preprocessMonthlyPayroll(payload?: { monthlyPayroll?: MonthlyPayrollWorkflowInput }): Promise<RuleResult> {
  return withExclusiveBusinessOperation('预处理工资报账', () => preprocessMonthlyPayrollExclusive(payload))
}


export async function preprocessMonthlyPayrollExclusive(
  payload?: { monthlyPayroll?: MonthlyPayrollWorkflowInput }
): Promise<RuleResult> {
  try {
    const input = normalizeMonthlyPayrollInput(payload?.monthlyPayroll)
    const targetDate = assertCurrentPayrollPeriod(input)
    if (await isMonthlyPayrollMonthArchived(targetDate.year, targetDate.month)) {
      return {
        ok: false,
        affectedRows: 0,
        messages: [],
        warnings: [`${targetDate.year}年${targetDate.month}月工资已月结，不能再次开始预处理。请在历史报表中查看月结记录。`]
      }
    }
    // 预处理是**会写三张工资表的**（重算退休/其他工资、回写个税、重算在职应发实发），
    // 所以期间核对必须排在写库之前，和生成报表那一步用同一句。
    // 曾经只有生成报表做这个核对：万一三张表已经前滚到下月而这里还在处理上月，
    // 上月的税额会先被写进下月的行、下月实发被按上月口径重算一遍，
    // 然后才在生成报表时被拦下 —— 用户看到的是「月份不一致」，被改坏的却是下月的钱。
    await assertIntegratedTablesMatchPeriod(targetDate)

    const sourceError = missingSourceMessage(input)
    if (sourceError) {
      return {
        ok: false,
        affectedRows: 0,
        messages: [],
        warnings: [sourceError]
      }
    }

    const sourceHash = payrollReviewSourceHash(input)
    const taxSourceSha = input.taxWorkbookPath ? payrollTaxSourceFingerprint(input.taxWorkbookPath) : undefined
    const socialSourceSha = input.socialSecurityWorkbookPath ? payrollTaxSourceFingerprint(input.socialSecurityWorkbookPath) : undefined
    const [socialSecurity, tax, rawSalary] = await Promise.all([
      input.socialSecurityWorkbookPath
        ? parseSocialSecurityWorkbook(input.socialSecurityWorkbookPath, `${targetDate.year}-${String(targetDate.month).padStart(2, '0')}`)
        : Promise.resolve<SocialSecuritySummary | undefined>(undefined),
      input.taxWorkbookPath
        ? parseTaxWorkbook(input.taxWorkbookPath)
        : Promise.resolve<TaxSummary | undefined>(undefined),
      input.salaryWorkbookPath ? parseSalaryWorkbook(input.salaryWorkbookPath) : Promise.resolve<SalarySummary | undefined>(undefined)
    ])
    validateMonthlyPayrollSourcePeriods(targetDate, socialSecurity, tax)
    if (input.taxWorkbookPath && payrollTaxSourceFingerprint(input.taxWorkbookPath) !== taxSourceSha) {
      throw new Error('个税来源已变化，请重新选择并核对')
    }
    if (input.socialSecurityWorkbookPath && payrollTaxSourceFingerprint(input.socialSecurityWorkbookPath) !== socialSourceSha) {
      throw new Error('社保来源已变化，请重新选择并核对')
    }
    let confirmedBlankTaxZero: ConfirmedBlankTaxZero | undefined
    let confirmedSocialActiveDiff: ConfirmedSocialActiveDiff | undefined
    // R-GZ-20261128-02：先识别并持久化经人工确认的身份证别名，再执行人员范围核对、计税与写库，
    // 防止笔误身份证人员在确认前被误判为「本人已缴个税」或在确认后把补扣工资按 0 写回。
    const identityFallbackOptions = { allowIdentityFallback: Boolean(input.confirmIdentityFallback) }
    let savedIdentityAliasCount = 0
    if (!isIntegratedDataSource(input) && rawSalary && input.processScope !== 'social') {
      const preIdentityPlan = mergeIntegratedWriteBackPlans(
        await buildIntegratedActiveWriteBackPlan(rawSalary.activePeople, identityFallbackOptions),
        await buildIntegratedActiveBackpayAdjustmentPlan(rawSalary.activePeople, identityFallbackOptions),
        await buildIntegratedOtherWriteBackPlan(rawSalary.survivorPeople, identityFallbackOptions)
      )
      const blockedPre = preIdentityPlan.identityReviews.filter((review) => !review.confirmable)
      const confirmablePre = preIdentityPlan.identityReviews.filter((review) => review.confirmable)
      if (blockedPre.length > 0 || (confirmablePre.length > 0 && !input.confirmIdentityFallback)) {
        const pendingPreview = buildMonthlyPayrollWriteBackPreview(preIdentityPlan, {
          requiresConfirmation: false,
          requiresIdentityConfirmation: blockedPre.length === 0 && confirmablePre.length > 0,
          applied: false
        })
        const warnings = blockedPre.length > 0
          ? ['发现 ' + blockedPre.length + ' 条身份无法自动确认，请先修正后重新预处理。', ...pendingPreview.identityReviewExamples]
          : ['发现 ' + confirmablePre.length + ' 条姓名唯一匹配，需要人工确认身份后继续。', ...pendingPreview.identityReviewExamples]
        const pending = okRule(workflowName, 0, ['身份确认前不会回写或更新本地工资数据。'], warnings)
        pending.monthlyPayrollWriteBack = pendingPreview
        return pending
      }
      if (input.confirmIdentityFallback && confirmablePre.length > 0) {
        savedIdentityAliasCount = await saveConfirmedIdentityAliases(confirmablePre)
      }
    }
    const personallyPaidTax = await assertPayrollOutputPersonnelScope(
      `${targetDate.year}-${String(targetDate.month).padStart(2, '0')}`,
      input.socialSecurityWorkbookPath,
      tax,
      isIntegratedDataSource(input) ? undefined : rawSalary,
      socialSecurity,
      taxSourceSha
        ? {
            sourceSha256: taxSourceSha,
            token: input.personallyPaidTaxToken,
            blankTaxZeroToken: input.blankTaxZeroToken,
            onBlankTaxConfirmed: (confirmed) => { confirmedBlankTaxZero = confirmed }
          }
        : undefined,
      { requireReview: true, selection: input.arrearsAttribution },
      socialSourceSha
        ? {
            sourceSha256: socialSourceSha,
            token: input.socialActiveDiffToken,
            onConfirmed: (confirmed) => { confirmedSocialActiveDiff = confirmed }
          }
        : undefined
    )
    const taxSettlementMessage = personallyPaidTaxMessage(personallyPaidTax)
    const activeIdentityAliases = await readConfirmedIdentityAliasMap('在职工资')
    const hasCompleteValidTax = Boolean(tax && tax.missingIdCards.length === 0)
    const taxByIdCard = buildTaxByIdCardFromSummary(tax, activeIdentityAliases)
    const workbookTaxByIdCard = rawSalary
      ? await buildWorkbookTaxByIdCardMap(rawSalary, tax, {
          confirmedAliases: activeIdentityAliases,
          clearTaxWhenMissing: hasCompleteValidTax
        })
      : {}
    const monthlyPayrollSettings = await readMonthlyPayrollSettings()
    const taxField = monthlyPayrollSettings.taxField

    const salary = rawSalary
      ? applyTaxToSalarySummary(
          rawSalary,
          workbookTaxByIdCard,
          { clearTaxWhenMissing: hasCompleteValidTax }
        )
      : undefined
    // 身份、来源和完整金额计划必须在业务写入前准备完成。
    let preparedWriteBackPlan = mergeIntegratedWriteBackPlans()
    if (!isIntegratedDataSource(input) && salary && input.processScope !== 'social') {
      preparedWriteBackPlan = mergeIntegratedWriteBackPlans(
        await buildIntegratedActiveWriteBackPlan(salary.activePeople, identityFallbackOptions),
        await buildIntegratedActiveBackpayAdjustmentPlan(salary.activePeople, identityFallbackOptions),
        await buildIntegratedOtherWriteBackPlan(salary.survivorPeople, identityFallbackOptions)
      )
    }
    const blockedIdentityReviews = preparedWriteBackPlan.identityReviews.filter(review => !review.confirmable)
    const confirmableIdentityReviews = preparedWriteBackPlan.identityReviews.filter(review => review.confirmable)
    if (blockedIdentityReviews.length > 0 || (confirmableIdentityReviews.length > 0 && !input.confirmIdentityFallback)) {
      const pendingPreview = buildMonthlyPayrollWriteBackPreview(preparedWriteBackPlan, {
        requiresConfirmation: false,
        requiresIdentityConfirmation: blockedIdentityReviews.length === 0 && confirmableIdentityReviews.length > 0,
        applied: false
      })
      const warnings = blockedIdentityReviews.length > 0
        ? ['发现 ' + blockedIdentityReviews.length + ' 条身份无法自动确认，请先修正后重新预处理。', ...pendingPreview.identityReviewExamples]
        : ['发现 ' + confirmableIdentityReviews.length + ' 条姓名唯一匹配，需要人工确认身份后继续。', ...pendingPreview.identityReviewExamples]
      const pending = okRule(workflowName, 0, ['身份确认前不会回写或更新本地工资数据。'], warnings)
      pending.monthlyPayrollWriteBack = pendingPreview
      return pending
    }
    if (input.processScope === 'social' && !socialSecurity) {
      return { ok: false, affectedRows: 0, messages: [], warnings: ['社保每月必办，请先放入社保未申报汇总文件。'] }
    }
    const confirmedActiveRecompute = await applyTaxAndRecomputeIntegratedActive(
      taxByIdCard,
      isIntegratedDataSource(input)
        ? { clearTaxWhenMissing: hasCompleteValidTax, preserveExistingTaxField: !tax }
        : { clearTaxWhenMissing: hasCompleteValidTax, preserveExistingTaxField: !tax, recomputeBackpayInTaxCol: Boolean(tax) },
      isIntegratedDataSource(input) ? {} : buildActiveBackpayDeductionMap(salary, activeIdentityAliases),
      { input, sourceHash, activeWriteBackPlan: preparedWriteBackPlan }
    )
    if (input.confirmIdentityFallback && savedIdentityAliasCount === 0 && confirmableIdentityReviews.length > 0) {
      savedIdentityAliasCount = await saveConfirmedIdentityAliases(confirmableIdentityReviews)
    }
    await registerMonthlyPayrollSources(input, { salary, socialSecurity, tax, personallyPaidTax, confirmedBlankTaxZero, confirmedSocialActiveDiff })
    const integratedOtherPaySummary = preparedWriteBackPlan.changes.some(change => change.worksheetName === '其他工资')
      ? await summarizeIntegratedOtherLikeWorksheet('其他工资') : await recomputeIntegratedOtherLikeWorksheet('其他工资')
    const integratedRetiredPaySummary = await recomputeIntegratedOtherLikeWorksheet('退休工资')
    if (!input.confirmWriteBack) await runDetailImports(input, salary)

    if (input.processScope === 'social') {
      if (!socialSecurity) {
        return {
          ok: false,
          affectedRows: 0,
          messages: [],
          warnings: ['社保每月必办，请先放入社保未申报汇总文件。']
        }
      }
      const [integratedPersonalInsurance, integratedActiveHousingFund] = await Promise.all([
        loadIntegratedActivePersonalInsuranceTotals(),
        loadIntegratedActiveHousingFund()
      ])
      const activePaySummary = isIntegratedDataSource(input)
        ? confirmedActiveRecompute
        : salary ? await summarizeIntegratedActive(taxByIdCard) : undefined
      const insuranceCheck = buildPersonalInsuranceCheck(
        socialSecurity,
        isIntegratedDataSource(input) ? undefined : salary,
        integratedPersonalInsurance,
        { socialActiveDiffConfirmed: Boolean(confirmedSocialActiveDiff) }
      )
      const socialTotal = roundMoney(Object.values(socialSecurity.byItem).reduce((sum, value) => sum + value, 0))
      const detailMessages = [
        ...(taxSettlementMessage ? [taxSettlementMessage] : []),
        ...payrollZeroUnmatchedTaxMessages(tax),
        ...(socialSecurity?.arrearsWarnings ?? []),
        ...(socialSecurity?.allocationWarnings ?? []),
        `报账模式：社保补齐处理${tax ? '，包含个税扣款' : '，不处理个税'}`,
        salary
          ? '工资表：已读取，仅用于同时生成工资凭证；本次不生成工资相关打印报表'
          : '工资表：未检测到，本次只能生成社保凭证',
        `社保：读取 ${socialSecurity.rowCount} 行，按征收品目汇总 ${Object.keys(socialSecurity.byItem).length} 类，合计 ${formatMoney(socialTotal)}`,
        `住房公积金：按${salary ? '工资表/在职工资' : '在职工资'}当前公积金合计 ${formatMoney(salary ? resolveHousingFund(salary, integratedActiveHousingFund) : integratedActiveHousingFund)} 生成个人和单位公积金`,
        tax
          ? `个税：读取 ${tax.rows.length} 人，总额 ${formatMoney(tax.totalTax)}${isIntegratedDataSource(input) && activePaySummary ? `，已写入在职工资「${taxField}」 ${activePaySummary.taxApplied} 人` : ''}`
          : '个税：未检测到个税文件，本次不报个税',
        ...insuranceCheck.messages
      ]
      const messages = insuranceCheck.warnings.length === 0 && salary
        ? appendBusinessSummaryMessages(detailMessages, buildBusinessSummary({
            active: activePaySummary,
            survivor: integratedOtherPaySummary,
            retiredHousing: integratedRetiredPaySummary
          }))
        : detailMessages
      return okRule(
        workflowName,
        (salary?.activePeople.length ?? 0) + (salary?.survivorPeople.length ?? 0) + socialSecurity.rowCount + (tax?.rows.length ?? 0),
        messages,
        insuranceCheck.warnings
      )
    }

    if (isIntegratedDataSource(input)) {
      const integratedActiveRecompute = confirmedActiveRecompute
      const [integratedPersonalInsurance, integratedActiveHousingFund] = await Promise.all([
        loadIntegratedActivePersonalInsuranceTotals(),
        loadIntegratedActiveHousingFund()
      ])
      const insuranceCheck = buildPersonalInsuranceCheck(socialSecurity, undefined, integratedPersonalInsurance, {
        socialActiveDiffConfirmed: Boolean(confirmedSocialActiveDiff)
      })
      const socialTotal = socialSecurity
        ? roundMoney(Object.values(socialSecurity.byItem).reduce((sum, value) => sum + value, 0))
        : 0
      const mode = socialSecurity ? '工资+社保' : '工资阶段结果'
      const detailMessages = [
        ...(taxSettlementMessage ? [taxSettlementMessage] : []),
        ...payrollZeroUnmatchedTaxMessages(tax),
        ...(socialSecurity?.arrearsWarnings ?? []),
        ...(socialSecurity?.allocationWarnings ?? []),
        `权威来源：本地在职工资、退休工资、其他工资；工资表 Excel${salary ? '仅作为附件、页数统计和辅助核对' : '未参与本次金额计算'}`,
        `报账模式：${mode}${tax ? '，包含个税扣款' : '，不处理个税'}`,
        `在职工资已按公式重算 ${integratedActiveRecompute.rowCount} 人：应发合计 ${formatMoney(integratedActiveRecompute.payableTotal)}，实发合计 ${formatMoney(integratedActiveRecompute.actualPayTotal)}`,
        `其他工资 ${integratedOtherPaySummary.rowCount} 人：实发 ${formatMoney(integratedOtherPaySummary.actualPayTotal)}`,
        `退休工资 ${integratedRetiredPaySummary.rowCount} 人：实发 ${formatMoney(integratedRetiredPaySummary.actualPayTotal)}`,
        socialSecurity
          ? `社保：读取 ${socialSecurity.rowCount} 行，按征收品目汇总 ${Object.keys(socialSecurity.byItem).length} 类，合计 ${formatMoney(socialTotal)}`
          : '社保：未检测到社保文件，本次只生成工资阶段结果；补齐社保后重新点击工资报账即可生成最终结果，未补齐前不能月结',
        `住房公积金：按在职工资当前公积金合计 ${formatMoney(integratedActiveHousingFund)} 生成个人和单位公积金`,
        tax
          ? `个税：读取 ${tax.rows.length} 人，总额 ${formatMoney(tax.totalTax)}，已写入在职工资「${taxField}」 ${integratedActiveRecompute.taxApplied} 人${tax.personnelScope ? `，匹配校聘 ${tax.personnelScope.school.length} 人` : integratedActiveRecompute.taxMissing ? `，库中缺失 ${integratedActiveRecompute.taxMissing} 人` : ''}`
          : '个税：未检测到个税文件，本次不报个税',
        ...insuranceCheck.messages
      ]
      const warnings = [
        ...(tax?.missingIdCards.length
          ? [`个税表有 ${tax.missingIdCards.length} 行缺少身份证号，需要人工核对`]
          : []),
        ...payrollTaxWarnings(tax, integratedActiveRecompute.taxMissing),
        ...insuranceCheck.warnings
      ]
      const messages = warnings.length === 0
        ? appendBusinessSummaryMessages(detailMessages, buildBusinessSummary({
            active: integratedActiveRecompute,
            survivor: integratedOtherPaySummary,
            retiredHousing: integratedRetiredPaySummary
          }))
        : detailMessages

      return okRule(
        workflowName,
        integratedActiveRecompute.rowCount +
          integratedOtherPaySummary.rowCount +
          integratedRetiredPaySummary.rowCount +
          (socialSecurity?.rowCount ?? 0) +
          (tax?.rows.length ?? 0),
        messages,
        warnings
      )
    }

    if (!salary) {
      if (!socialSecurity) {
        return {
          ok: false,
          affectedRows: 0,
          messages: [],
          warnings: ['社保每月必办，请先放入社保未申报汇总文件。']
        }
      }
      const [integratedPersonalInsurance, integratedActiveHousingFund] = await Promise.all([
        loadIntegratedActivePersonalInsuranceTotals(),
        loadIntegratedActiveHousingFund()
      ])
      const insuranceCheck = buildPersonalInsuranceCheck(socialSecurity, undefined, integratedPersonalInsurance, {
        socialActiveDiffConfirmed: Boolean(confirmedSocialActiveDiff)
      })
      const socialTotal = roundMoney(Object.values(socialSecurity.byItem).reduce((sum, value) => sum + value, 0))
      const messages = [
        ...(taxSettlementMessage ? [taxSettlementMessage] : []),
        ...payrollZeroUnmatchedTaxMessages(tax),
        ...(socialSecurity?.arrearsWarnings ?? []),
        ...(socialSecurity?.allocationWarnings ?? []),
        `报账模式：社保补齐处理${tax ? '，包含个税扣款' : '，不处理个税'}`,
        `社保：读取 ${socialSecurity.rowCount} 行，按征收品目汇总 ${Object.keys(socialSecurity.byItem).length} 类，合计 ${formatMoney(socialTotal)}`,
        `住房公积金：按在职工资当前公积金合计 ${formatMoney(integratedActiveHousingFund)} 生成个人和单位公积金`,
        tax
          ? `个税：读取 ${tax.rows.length} 人，总额 ${formatMoney(tax.totalTax)}`
          : '个税：未检测到个税文件，本次只处理五险一金',
        ...insuranceCheck.messages
      ]
      return okRule(
        workflowName,
        socialSecurity.rowCount + (tax?.rows.length ?? 0),
        messages,
        insuranceCheck.warnings
      )
    }
    const remainingWriteBackPlan = mergeIntegratedWriteBackPlans(
      await buildIntegratedActiveWriteBackPlan(salary.activePeople, identityFallbackOptions),
      await buildIntegratedActiveBackpayAdjustmentPlan(salary.activePeople, identityFallbackOptions),
      await buildIntegratedOtherWriteBackPlan(salary.survivorPeople, identityFallbackOptions)
    )
    const writeBackPreview = preparedWriteBackPlan.changes.length > 0
      ? mergeAppliedWriteBackPreview(preparedWriteBackPlan, remainingWriteBackPlan)
      : buildMonthlyPayrollWriteBackPreview(remainingWriteBackPlan, {
          requiresConfirmation: false, requiresIdentityConfirmation: false, applied: false
        })
    const integratedActiveRecompute = confirmedActiveRecompute

    const [activeCompare, survivorCompare, integratedPersonalInsurance] = await Promise.all([
      comparePayrollPeople('公办在职', salary.activePeople, '在职工资', getActiveCompareFields(taxField), identityFallbackOptions),
      comparePayrollPeople('遗补', salary.survivorPeople, '其他工资', survivorCompareFields, identityFallbackOptions),
      loadIntegratedActivePersonalInsuranceTotals()
    ])
    const messageTooltips = buildCompareMessageTooltips([activeCompare, survivorCompare])
    const insuranceCheck = buildPersonalInsuranceCheck(socialSecurity, salary, integratedPersonalInsurance, {
      socialActiveDiffConfirmed: Boolean(confirmedSocialActiveDiff)
    })

    const salaryActualPay = num(salary.active['实发工资合计'])
    const actualPayDiff = roundMoney(salaryActualPay - integratedActiveRecompute.actualPayTotal)
    const actualPayMatched = Math.abs(actualPayDiff) < 0.01

    const mode = socialSecurity ? '工资+社保' : '工资阶段结果'
    const detailMessages = [
      ...(taxSettlementMessage ? [taxSettlementMessage] : []),
      ...payrollZeroUnmatchedTaxMessages(tax),
      ...(socialSecurity?.arrearsWarnings ?? []),
      ...(socialSecurity?.allocationWarnings ?? []),
      `报账模式：${mode}${tax ? '，包含个税扣款' : '，不处理个税'}`,
      `工资表：在职 ${salary.activePeople.length} 人，遗补 ${salary.survivorPeople.length} 人`,
      formatCompareMessage(activeCompare),
      formatCompareMessage(survivorCompare),
      socialSecurity
        ? `社保：读取 ${socialSecurity.rowCount} 行，按征收品目汇总 ${Object.keys(socialSecurity.byItem).length} 类`
        : '社保：未检测到社保文件，本次只生成工资阶段结果；补齐社保后重新点击工资报账即可生成最终结果，未补齐前不能月结',
      tax
        ? `个税：读取 ${tax.rows.length} 人，总额 ${formatMoney(tax.totalTax)}，已写入在职工资「${taxField}」 ${integratedActiveRecompute.taxApplied} 人${tax.personnelScope ? `，匹配校聘 ${tax.personnelScope.school.length} 人` : integratedActiveRecompute.taxMissing ? `，库中缺失 ${integratedActiveRecompute.taxMissing} 人` : ''}`
        : '个税：未检测到个税文件，本次跳过个税扣款和补发工资；如本单位无个税或个税另行代收，可继续不提供个税文件',
      ...(writeBackPreview.applied
        ? [`工资表金额差异已自动回写 ${writeBackPreview.syncableCount} 项，复核后${activeCompare.changed === 0 ? '在职工资已一致' : `仍有 ${activeCompare.changed} 人存在差异`}`]
        : []),
      ...(writeBackPreview.identityReviewCount > 0 && input.confirmIdentityFallback
        ? [`身份核对：已人工确认 ${writeBackPreview.identityConfirmableCount} 条姓名唯一匹配，已记住 ${savedIdentityAliasCount} 条身份匹配关系，本次未自动修改身份证号`]
        : []),
      `在职工资已按公式重算 ${integratedActiveRecompute.rowCount} 人：应发合计 ${formatMoney(integratedActiveRecompute.payableTotal)}，实发合计 ${formatMoney(integratedActiveRecompute.actualPayTotal)}`,
      actualPayMatched
        ? `实发核对：工资表 ${formatMoney(salaryActualPay)} 与 在职工资 ${formatMoney(integratedActiveRecompute.actualPayTotal)} 一致`
        : `实发核对：工资表 ${formatMoney(salaryActualPay)} 与 在职工资 ${formatMoney(integratedActiveRecompute.actualPayTotal)} 差 ${formatMoney(actualPayDiff)}`,
      ...insuranceCheck.messages
    ]
    const warnings = [
      ...(activeCompare.added + activeCompare.removed + activeCompare.changed > 0
        ? [formatCompareWarning(activeCompare)]
        : []),
      ...(survivorCompare.added + survivorCompare.removed + survivorCompare.changed > 0
        ? [formatCompareWarning(survivorCompare)]
        : []),
      ...(tax?.missingIdCards.length
        ? [`个税表有 ${tax.missingIdCards.length} 行缺少身份证号，需要人工核对`]
        : []),
      ...payrollTaxWarnings(tax, integratedActiveRecompute.taxMissing),
      ...(writeBackPreview.applied && activeCompare.changed > 0
        ? ['自动回写后工资表与在职工资仍有差异，请人工介入；本次不会自动生成报表']
        : []),
      ...(actualPayMatched
        ? []
        : [`工资表实发合计 ${formatMoney(salaryActualPay)} 与在职工资实发合计 ${formatMoney(integratedActiveRecompute.actualPayTotal)} 不一致（差 ${formatMoney(actualPayDiff)}），请先排查后再生成报表`]),
      ...insuranceCheck.warnings
    ]
    const messages = warnings.length === 0
      ? appendBusinessSummaryMessages(detailMessages, buildBusinessSummary({
          active: integratedActiveRecompute,
          survivor: integratedOtherPaySummary,
          retiredHousing: integratedRetiredPaySummary
        }))
      : detailMessages

    const result = okRule(
      workflowName,
      salary.activePeople.length + salary.survivorPeople.length + (socialSecurity?.rowCount ?? 0) + (tax?.rows.length ?? 0),
      messages,
      warnings
    )
    result.monthlyPayrollWriteBack = writeBackPreview
    result.messageTooltips = messageTooltips
    return result
  } catch (error) {
    if (error instanceof PayrollBlankTaxReviewRequired) {
      return { ok: false, affectedRows: 0, messages: [], warnings: [error.message], monthlyPayrollBlankTaxReview: error.review }
    }
    if (error instanceof PayrollPersonalTaxReviewRequired) {
      return { ok: false, affectedRows: 0, messages: [], warnings: [error.message], monthlyPayrollPersonalTaxReview: error.review }
    }
    if (error instanceof PayrollArrearsAttributionReviewRequired) {
      return { ok: false, affectedRows: 0, messages: [], warnings: [error.message], monthlyPayrollArrearsAttributionReview: error.review }
    }
    if (error instanceof PayrollSocialDiffReviewRequired) {
      return { ok: false, affectedRows: 0, messages: [], warnings: [error.message], monthlyPayrollSocialDiffReview: error.review }
    }
    if (error instanceof PayrollWriteReviewRequired) return {ok:false,affectedRows:0,messages:[],warnings:[error.message],payrollWriteReview:error.preview}
    return failRule(workflowName, error)
  }
}
