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
import { preprocessMonthlyPayroll } from './monthlyPayrollPreprocess'
import {
  buildPersonalInsuranceCheck,
  buildSocialOnlyReportSheets
} from './insuranceReportSheets'
import {
  buildActiveBackpayDeductionMap,
  buildReportSheets,
  buildVoucherPageCounts,
  reconciliationIssueMessages
} from './monthlyPayrollReportSheets'

export { preprocessMonthlyPayroll }

export {
  archiveMonthlyPayrollRun,
  cancelMonthlyPayrollMonthClose,
  deleteMonthlyPayrollRun,
  getMonthlyPayrollRunReport,
  listMonthlyPayrollRuns,
  assertMonthlyPayrollRunPushable,
  updateMonthlyPayrollPushStatus,
  updateMonthlyPayrollReviewStatus
} from './monthlyPayrollRuns'

export { inspectMonthlyPayrollSourcePeriods } from './monthlyPayrollPeriodChecks'

const generateWorkflowName = '月度工资报账汇总生成'


export async function generateMonthlyPayrollReports(
  payload?: { monthlyPayroll?: MonthlyPayrollWorkflowInput }
): Promise<RuleResult> {
  try {
    const report = await generateMonthlyPayrollReportView(payload?.monthlyPayroll)
    const affectedRows = report.sheets.reduce((total, sheet) => total + sheet.rows.length, 0)
    if (!report.ok) {
      const result = failRule(generateWorkflowName, report.message)
      result.affectedRows = affectedRows
      result.warnings = [
        ...result.warnings,
        ...reconciliationIssueMessages(report.reconciliation)
      ]
      result.monthlyPayrollReport = report
      return result
    }
    const outputMessages = [
      report.insuranceImportPath ? `保险导入：${report.insuranceImportPath}` : '',
      report.salaryImportPath ? `工资导入：${report.salaryImportPath}` : '',
      report.payrollBackpayPath ? `补发工资：${report.payrollBackpayPath}` : '',
      report.retiredSalaryImportPath ? `退休房补变动：${report.retiredSalaryImportPath}` : '',
      report.retiredBackpayPath ? `退休补发：${report.retiredBackpayPath}` : '',
      report.voucherImportPath ? `凭证导入：${report.voucherImportPath}` : ''
    ].filter(Boolean)
    const result = okRule(
      generateWorkflowName,
      affectedRows,
      [report.message, ...outputMessages],
      report.warnings ?? []
    )
    result.monthlyPayrollReport = report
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
    return failRule(generateWorkflowName, error)
  }
}


export async function generateMonthlyPayrollReportView(
  input?: MonthlyPayrollWorkflowInput
): Promise<MonthlyPayrollReportResult> {
  // 重算、读取三表、打印计页和保存必须属于同一次独占操作。
  // 只标记已有报表过期挡不住在途生成随后保存的旧工资快照。
  return withExclusiveBusinessOperation('生成工资报表', () => generateMonthlyPayrollReportViewExclusive(input))
}


async function generateMonthlyPayrollReportViewExclusive(
  input?: MonthlyPayrollWorkflowInput
): Promise<MonthlyPayrollReportResult> {
  input = normalizeMonthlyPayrollInput(input)
  const targetDate = assertCurrentPayrollPeriod(input)
  if (await isMonthlyPayrollMonthArchived(targetDate.year, targetDate.month)) {
    throw new Error(`${targetDate.year}年${targetDate.month}月工资已月结，不能重新生成报表。请在历史报表中查看月结记录。`)
  }
  // 两种数据源都会读写本地工资表，必须在重算与校验前先核对期间。
  await assertIntegratedTablesMatchPeriod(targetDate)
  const sourceError = missingSourceMessage(input)
  if (sourceError) {
    throw new Error(sourceError)
  }

  const sourceHash = payrollReviewSourceHash(input)
  const taxSourceSha = input.taxWorkbookPath ? payrollTaxSourceFingerprint(input.taxWorkbookPath) : undefined
  const socialSourceSha = input.socialSecurityWorkbookPath ? payrollTaxSourceFingerprint(input.socialSecurityWorkbookPath) : undefined
  const [rawSalary, socialSecurity, tax] = await Promise.all([
    input.salaryWorkbookPath
      ? parseSalaryWorkbook(input.salaryWorkbookPath)
      : Promise.resolve<SalarySummary | undefined>(undefined),
    input.socialSecurityWorkbookPath
      ? parseSocialSecurityWorkbook(input.socialSecurityWorkbookPath, `${targetDate.year}-${String(targetDate.month).padStart(2, '0')}`)
      : Promise.resolve<SocialSecuritySummary | undefined>(undefined),
    input.taxWorkbookPath
      ? parseTaxWorkbook(input.taxWorkbookPath)
      : Promise.resolve<TaxSummary | undefined>(undefined)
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
  const monthlyPayrollSettings = await readMonthlyPayrollSettings()
  const taxField = monthlyPayrollSettings.taxField
  const dataSourceMode = normalizeMonthlyPayrollDataSourceMode(input.dataSourceMode)
  const useIntegratedDataSource = dataSourceMode === 'integrated'
  // 两种数据源都会读写本地工资表，必须在重算前核对期间。
  await assertIntegratedTablesMatchPeriod(targetDate)
  const activeIdentityAliases = await readConfirmedIdentityAliasMap('在职工资')
  const hasCompleteValidTax = Boolean(tax && tax.missingIdCards.length === 0)
  const taxByIdCard = buildTaxByIdCardFromSummary(tax, activeIdentityAliases)
  const workbookTaxByIdCard = rawSalary
    ? await buildWorkbookTaxByIdCardMap(rawSalary, tax, {
        confirmedAliases: activeIdentityAliases,
        clearTaxWhenMissing: hasCompleteValidTax
      })
    : {}
  const salary = rawSalary
    ? applyTaxToSalarySummary(rawSalary, workbookTaxByIdCard, { clearTaxWhenMissing: hasCompleteValidTax })
    : undefined
  const integratedActiveSummary = await applyTaxAndRecomputeIntegratedActive(
    taxByIdCard,
    useIntegratedDataSource
      ? { clearTaxWhenMissing: hasCompleteValidTax, preserveExistingTaxField: !tax }
      : { clearTaxWhenMissing: hasCompleteValidTax, preserveExistingTaxField: !tax, recomputeBackpayInTaxCol: Boolean(tax) },
    useIntegratedDataSource ? {} : buildActiveBackpayDeductionMap(salary, activeIdentityAliases), { input, sourceHash }
  )
  const integratedOtherPaySummary = await recomputeIntegratedOtherLikeWorksheet('其他工资')
  const integratedRetiredPaySummary = await recomputeIntegratedOtherLikeWorksheet('退休工资')

  // 性能：三张工资表在下面被 ~9 个 loader 反复全表读。此处（重算写库已完成后、聚合读取之前）
  // 各表只读一次，快照供所有 loader 复用。之后到 Promise.all 之间无写入，快照 === 各 loader 现读，结果等价。
  const aggregateStartedAt = Date.now()
  const integratedSnapshot = await loadIntegratedTablesSnapshot()
  // 指纹必须取自这份快照：个税、应发的重算写回已经完成，报表就是按它算的，
  // 对方同步过来的也正是这份落库后的数据。
  const salaryTablesFingerprint = computeSalaryTablesFingerprint(integratedSnapshot)

  const [
    retired,
    retiredHousingPeople,
    unit,
    integratedActiveHousingFund,
    integratedActiveAggregates,
    integratedRetiredAggregates,
    integratedOtherAggregates,
    integratedBackpayRows,
    retiredBackpayRows
  ] = await Promise.all([
    loadRetiredSummary(integratedSnapshot),
    loadRetiredHousingDetails(integratedSnapshot),
    readUnitSettings(),
    loadIntegratedActiveHousingFund(integratedSnapshot),
    loadIntegratedActiveAggregates({}, integratedSnapshot),
    loadIntegratedSimpleAggregates('退休工资', integratedSnapshot),
    loadIntegratedSimpleAggregates('其他工资', integratedSnapshot),
    loadIntegratedActiveBackpayRows(targetDate, integratedSnapshot),
    loadIntegratedRetiredBackpayRows(targetDate, integratedSnapshot)
  ])
  appendMainLog('info', 'perf:generate', `快照+聚合读取 ${Date.now() - aggregateStartedAt}ms（数据源 ${dataSourceMode}）`)
  // 支出一/二/三 已按一体化口径从实发里扣掉，但工资凭证、自动生成表还没有它的代扣科目：
  // 照常生成会得到借贷不平的凭证（实发少了、代扣里却没有这笔）。在定下入账科目之前明确拦下。
  // 「只做社保」不出工资凭证，不受影响。
  if (useIntegratedDataSource && input.processScope !== 'social' && integratedActiveAggregates.支出合计 !== 0) {
    throw new Error(
      `在职工资「支出一/二/三」合计 ${formatMoney(integratedActiveAggregates.支出合计)} 元。` +
        '这部分已从实发中扣除，但工资凭证还没有对应的代扣科目，生成的凭证会借贷不平。' +
        '请先把这几列清零后生成，或联系维护人员配置该款项的入账科目。'
    )
  }
  const unsupportedExtendedPayItems = integratedActiveAggregates.unsupportedExtendedPayItems ?? []
  if (useIntegratedDataSource && input.processScope !== 'social' && unsupportedExtendedPayItems.length > 0) {
    const details = unsupportedExtendedPayItems
      .map((item) => `「${item.fieldName}」（涉及 ${item.count} 人，合计 ${formatMoney(item.total)} 元）`)
      .join('；')
    throw new Error(
      `在职工资存在暂未纳入工资凭证科目的扩展工资项目：${details}。` +
        '继续生成会导致工资凭证借贷不平，已停止生成报表（未自动清零或改动任何工资金额）。请核实上述项目或联系维护人员配置会计科目后再生成。'
    )
  }
  const integratedAggregates = {
    active: integratedActiveAggregates,
    retired: integratedRetiredAggregates,
    other: integratedOtherAggregates
  }
  const reportSalary = useIntegratedDataSource
    ? buildSalarySummaryFromIntegratedAggregates(integratedActiveAggregates, integratedOtherAggregates)
    : salary
  const reportRetired = useIntegratedDataSource
    ? {
        count: integratedRetiredAggregates.count,
        housing: integratedRetiredAggregates.住房补贴,
        payable: integratedRetiredAggregates.应发工资小计,
        actualPay: integratedRetiredAggregates.实发合计
      }
    : retired
  const activeIdCardResolver = await buildIntegratedActiveIdCardResolver()
  const sheets = input.processScope === 'social'
    ? buildSocialOnlyReportSheets(
        socialSecurity,
        tax,
        unit,
        integratedActiveHousingFund,
        reportSalary,
        reportRetired,
        targetDate
      )
    : buildReportSheets(
        reportSalary!,
        socialSecurity,
        tax,
        reportRetired,
        unit,
        integratedActiveHousingFund,
        retiredHousingPeople,
        useIntegratedDataSource ? integratedAggregates : undefined,
        useIntegratedDataSource ? integratedBackpayRows : undefined,
        activeIdCardResolver,
        targetDate
    )
  // 退休两个回传文件（方案第五、六节）：只在完整报账里生成，社保单独补报不动它们。
  let insuranceOutputAmounts: Record<string, number> | undefined
  if (input.processScope !== 'social' && useIntegratedDataSource) {
    const finalInsurance = await readFinalInsuranceResults(unit.unitFullName)
    const merged = overlayInsuranceBackpay({ ok: true, message: '', sheets }, finalInsurance.items.map(item => item.result), `${targetDate.year}-${String(targetDate.month).padStart(2, '0')}`)
    sheets.splice(0, sheets.length, ...merged.sheets)
    insuranceOutputAmounts = merged.insuranceOutputAmounts
  }
  const retireeWarnings: string[] = []
  let retiredSalaryImportSheets: SalaryImportWorkbookSheet[] = []
  // 本地数据模式没有工资表可比，在职变动改用上月封存作基准（工资表模式不动）。
  let activeChangeSheets: SalaryImportWorkbookSheet[] = []
  if (input.processScope !== 'social' && useIntegratedDataSource) {
    const activeRawRows = integratedSnapshot.get('在职工资')
    if (activeRawRows) {
      const activeChange = await buildActiveSalaryChangeFile({ period: targetDate, activeRawRows, unit })
      retireeWarnings.push(...activeChange.warnings)
      activeChangeSheets = activeChange.workbookSheets
      if (activeChange.reportSheet) sheets.push(activeChange.reportSheet)
    }
  }
  if (input.processScope !== 'social') {
    const retiredRawRows = integratedSnapshot.get('退休工资')
    if (retiredRawRows) {
      const retireeChange = await buildRetireeHousingChangeFile({ period: targetDate, retiredRawRows, unit })
      retireeWarnings.push(...retireeChange.warnings)
      retiredSalaryImportSheets = retireeChange.workbookSheets
      if (retireeChange.reportSheet) sheets.push(retireeChange.reportSheet)
    }
    retireeWarnings.push(...retiredBackpayRows.warnings)
    const retiredBackpaySheet = buildRetiredBackpaySheet(retiredBackpayRows.rows)
    if (retiredBackpaySheet) sheets.push(retiredBackpaySheet)
    retireeWarnings.push(...(await previousRetireePushReminder(targetDate)))
  }
  if (socialSecurity?.arrearsWarnings?.length) {
    retireeWarnings.push(...socialSecurity.arrearsWarnings)
  }
  if (socialSecurity?.allocationWarnings?.length) {
    retireeWarnings.push(...socialSecurity.allocationWarnings)
  }
  const voucherPageCounts = await buildVoucherPageCounts({ ...input, ...targetDate }, sheets)
  applyVoucherPageCounts(sheets, voucherPageCounts)
  const reportFingerprint = fingerprintReportSheets(sheets)
  const period = targetDate
  const reconciliation = await reconcileMonthlyPayrollReport({
    salary,
    socialSecurity,
    tax,
    dataSourceMode,
    allowIdentityFallback: Boolean(input.confirmIdentityFallback),
    sheets,
    integratedActiveAggregates,
    integratedRetiredAggregates,
    integratedOtherAggregates
  })
  if (reconciliation.status === 'failed') {
    return {
      ok: false,
      message: reconciliation.summary,
      taxField,
      processScope: input.processScope,
      dataSourceMode,
      voucherPageCounts,
      reconciliation,
      sheets
    }
  }
  const retainedScope = !useIntegratedDataSource && input.processScope !== 'social'
    ? await readSalaryImportScope(await getDatabase(), period)
    : { fields: [], idCards: [] }
  const importScope = mergeSalaryImportScopes(retainedScope, {
    fields: normalizeList(input.salaryImportFields), idCards: normalizeList(input.salaryImportIdCards)
  })
  const salaryImportFields = importScope.fields
  const salaryImportIdCards = importScope.idCards
  const shouldGenerateSalaryImport = Boolean(
    salary &&
      !useIntegratedDataSource &&
      input.processScope !== 'social' &&
      salary.activePeople.length > 0 &&
      salaryImportFields.length > 0 &&
      salaryImportIdCards.length > 0
  )
  const shouldWriteTaxSalaryWorkbook = Boolean(
    rawSalary && salary && !useIntegratedDataSource && tax && input.salaryWorkbookPath
  )
  const stamp = timestamp()
  const preTaxSalarySha = shouldWriteTaxSalaryWorkbook && input.salaryWorkbookPath
    ? payrollTaxSourceFingerprint(input.salaryWorkbookPath)
    : undefined
  const existingSalaryOriginalPath = shouldWriteTaxSalaryWorkbook && input.salaryWorkbookPath
    ? await findMonthlyPayrollSourceSalaryOriginalPath(period.year, period.month, input.salaryWorkbookPath)
    : null
  const taxWriteBackupPath = shouldWriteTaxSalaryWorkbook && rawSalary && input.salaryWorkbookPath
    ? await backupAndWriteTaxToSalaryWorkbook(
        input.salaryWorkbookPath,
        rawSalary,
        workbookTaxByIdCard,
        period,
        stamp,
        existingSalaryOriginalPath,
        preTaxSalarySha
      )
    : null
  const sourceSalaryOriginalPath = taxWriteBackupPath ?? existingSalaryOriginalPath
  await registerMonthlyPayrollSources(input, {
    salary,
    socialSecurity,
    tax,
    personallyPaidTax,
    confirmedBlankTaxZero,
    confirmedSocialActiveDiff,
    inPlaceUpdatedSalaryFromSha256: taxWriteBackupPath ? preTaxSalarySha : undefined
  })
  const previousRun = await findSameMonthlyPayrollRun(
    period.year,
    period.month,
    reportFingerprint,
    dataSourceMode
  )
  if (
    previousRun &&
      isMonthlyPayrollReconciliationReusable(previousRun.reportSnapshot?.reconciliation?.status) &&
      !shouldGenerateSalaryImport
  ) {
    await recordRunSalaryTablesFingerprint(previousRun.id, salaryTablesFingerprint)
    return {
      ok: true,
      message: ['本次报表内容无变化，未重新生成文件，已沿用上次输出结果', taxSettlementMessage].filter(Boolean).join('。'),
      insuranceImportPath: previousRun.insuranceImportPath ?? undefined,
      salaryImportPath: previousRun.salaryImportPath ?? undefined,
      payrollBackpayPath: previousRun.payrollBackpayPath ?? undefined,
      voucherImportPath: previousRun.voucherImportPath ?? undefined,
      retiredSalaryImportPath: previousRun.retiredSalaryImportPath ?? undefined,
      retiredBackpayPath: previousRun.retiredBackpayPath ?? undefined,
      taxField,
      processScope: input.processScope,
      dataSourceMode,
      voucherPageCounts,
      reconciliation,
      insuranceOutputAmounts,
      sheets,
      warnings: retireeWarnings.length ? retireeWarnings : undefined
    }
  }

  const outputDir = getMonthlyPayrollTempPath(period.year, period.month)
  mkdirSync(outputDir, { recursive: true })
  const sourceSalaryPath = input.salaryWorkbookPath ?? null
  const insuranceImportPath = socialSecurity ? join(outputDir, `保险导入_${stamp}.xlsx`) : undefined
  const salaryImportPath = shouldGenerateSalaryImport || activeChangeSheets.length
    ? join(outputDir, `工资导入_${stamp}.xls`)
    : undefined
  const backpaySheet = sheets.find((sheet) => sheet.name === '补发工资')
  const hasBackpayRows = Boolean(backpaySheet?.rows.length)
  const payrollBackpayPath = hasBackpayRows ? join(outputDir, `补发工资_${stamp}.xls`) : undefined
  const voucherSheet = sheets.find((sheet) => sheet.name === '凭证')
  const voucherImportPath = voucherSheet ? join(outputDir, `凭证_${stamp}.xlsx`) : undefined
  const retiredSalaryImportPath = retiredSalaryImportSheets.length
    ? join(outputDir, `退休房补变动_${stamp}.xls`)
    : undefined
  const retiredBackpaySheet = sheets.find((sheet) => sheet.name === RETIRED_BACKPAY_SHEET_NAME)
  const retiredBackpayPath = retiredBackpaySheet?.rows.length ? join(outputDir, `退休补发_${stamp}.xls`) : undefined

  if (insuranceImportPath) {
    const insuranceSheet = sheets.find((sheet) => sheet.name === '保险导入')
    if (insuranceSheet) writeWorkbook(insuranceImportPath, [{ ...insuranceSheet, name: 'Sheet1' }])
  }
  if (voucherImportPath && voucherSheet) {
    writeWorkbook(voucherImportPath, [voucherSheet])
  }
  // 素材先建后写：同一份素材既落盘，也进快照，供另一台机器同步后原样重出。
  let salaryImportSheets: SalaryImportWorkbookSheet[] = []
  if (salaryImportPath && activeChangeSheets.length) {
    salaryImportSheets = activeChangeSheets
    writeSalaryImportWorkbookSheets(salaryImportPath, salaryImportSheets)
  } else if (salaryImportPath && salary) {
    salaryImportSheets = await buildSalaryImportWorkbookSheets(salary, {
      includedFields: salaryImportFields,
      includedIdCards: salaryImportIdCards,
      resolveIdCard: activeIdCardResolver
    })
    writeSalaryImportWorkbookSheets(salaryImportPath, salaryImportSheets)
  }
  if (payrollBackpayPath) {
    if (backpaySheet) {
      writeWorkbook(
        payrollBackpayPath,
        [
          backpaySheet,
          {
            name: '工资类别',
            columns: ['A'],
            showColumnHeader: false,
            rows: [['行政'], ['事业'], ['行政离休'], ['行政退休'], ['事业离休'], ['事业退休'], ['司法']]
          }
        ],
        'xls'
      )
    }
  }

  if (retiredSalaryImportPath) {
    writeSalaryImportWorkbookSheets(retiredSalaryImportPath, retiredSalaryImportSheets)
  }
  if (retiredBackpayPath && retiredBackpaySheet) {
    // 落盘时工作表名用一体化模板的「补发工资」，报表里叫「退休补发工资」以免和在职混淆。
    writeWorkbook(
      retiredBackpayPath,
      [
        { ...retiredBackpaySheet, name: '补发工资' },
        {
          name: '工资类别',
          columns: ['A'],
          showColumnHeader: false,
          rows: [['行政'], ['事业'], ['行政离休'], ['行政退休'], ['事业离休'], ['事业退休'], ['司法']]
        }
      ],
      'xls'
    )
  }

  const outputMessages = [
    insuranceImportPath ? '保险导入文件' : '',
    salaryImportPath ? '工资导入文件' : '',
    payrollBackpayPath ? '补发工资文件' : '',
    retiredSalaryImportPath ? '退休房补变动文件' : '',
    retiredBackpayPath ? '退休补发文件' : '',
    voucherImportPath ? '凭证导入文件' : '',
    taxWriteBackupPath ? '工资表个税已直接回写' : ''
  ].filter(Boolean)
  const businessSummary = useIntegratedDataSource
    ? buildBusinessSummary({
        active: integratedActiveSummary,
        survivor: integratedOtherPaySummary,
        retiredHousing: integratedRetiredPaySummary
      })
    : buildSalaryWorkbookBusinessSummary(reportSalary, reportRetired)

  const reportMessage = [`已生成 ${sheets.length} 张报表预览${outputMessages.length ? `，并输出${outputMessages.join('、')}` : ''}`, taxSettlementMessage].filter(Boolean).join('。')

  const persistResult = await persistMonthlyPayrollRun({
    year: period.year,
    month: period.month,
    unitFullName: unit.unitFullName,
    activeCount: businessSummary.activeCount,
    survivorCount: businessSummary.survivorCount,
    retiredHousingCount: businessSummary.retiredHousingCount,
    salaryTotal: useIntegratedDataSource
      ? integratedActiveAggregates.应发工资
      : reportSalary ? num(reportSalary.active['应发工资合计']) : 0,
    withholdingTotal: useIntegratedDataSource
      ? integratedActiveAggregates.五险一金合计
      : reportSalary ? num(reportSalary.active['五险一金']) : 0,
    taxTotal: useIntegratedDataSource ? integratedActiveAggregates.个税 : (tax ? tax.totalTax : 0),
    actualPay: roundMoney(
      businessSummary.activeActualPay +
        businessSummary.survivorActualPay +
        businessSummary.retiredHousingActualPay
    ),
    activeActualPay: businessSummary.activeActualPay,
    survivorActualPay: businessSummary.survivorActualPay,
    retiredHousingActualPay: businessSummary.retiredHousingActualPay,
    retiredHousing: reportRetired.payable,
    sourceSalaryPath,
    sourceSocialPath: input.socialSecurityWorkbookPath ?? null,
    sourceTaxPath: input.taxWorkbookPath ?? null,
    insuranceImportPath: insuranceImportPath ?? null,
    voucherImportPath: voucherImportPath ?? null,
    salaryImportPath: salaryImportPath ?? null,
    payrollBackpayPath: payrollBackpayPath ?? null,
    retiredSalaryImportPath: retiredSalaryImportPath ?? null,
    retiredBackpayPath: retiredBackpayPath ?? null,
    reportFingerprint,
    taxField,
    dataSourceMode,
    reportSnapshot: {
      ok: true,
      message: reportMessage,
      insuranceImportPath,
      salaryImportPath,
      payrollBackpayPath,
      voucherImportPath,
      sourceSalaryOriginalPath: sourceSalaryOriginalPath ?? undefined,
      taxField,
      processScope: input.processScope,
      dataSourceMode,
      voucherPageCounts,
      reconciliation,
      insuranceOutputAmounts,
      sheets,
      salaryImportSheets: salaryImportSheets.length ? salaryImportSheets : undefined,
      retiredSalaryImportPath,
      retiredSalaryImportSheets: retiredSalaryImportSheets.length ? retiredSalaryImportSheets : undefined,
      retiredBackpayPath,
      warnings: retireeWarnings.length ? retireeWarnings : undefined
    }
  }, { salaryTablesFingerprint })

  return {
    ok: true,
    message: persistResult.appendedRunId
      ? `${reportMessage}；社保补齐，工资部分无变化，结果已追加更新到本月工资阶段记录（历史不新增记录，已完成的工资推送/送审无需重做）`
      : reportMessage,
    insuranceImportPath,
    salaryImportPath,
    payrollBackpayPath,
    voucherImportPath,
    sourceSalaryOriginalPath: sourceSalaryOriginalPath ?? undefined,
    taxField,
    processScope: input.processScope,
    dataSourceMode,
    voucherPageCounts,
    reconciliation,
    insuranceOutputAmounts,
    sheets,
    salaryImportSheets: salaryImportSheets.length ? salaryImportSheets : undefined,
    retiredSalaryImportPath,
    retiredSalaryImportSheets: retiredSalaryImportSheets.length ? retiredSalaryImportSheets : undefined,
    retiredBackpayPath,
    warnings: retireeWarnings.length ? retireeWarnings : undefined
  }
}
