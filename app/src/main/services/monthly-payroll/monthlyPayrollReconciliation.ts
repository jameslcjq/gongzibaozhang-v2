import type {
  MonthlyPayrollDataSourceMode,
  MonthlyPayrollReconciliationCheck,
  MonthlyPayrollReconciliationIssue,
  MonthlyPayrollReconciliationResult,
  MonthlyPayrollReportSheet
} from '../../../shared/types'
import { isPayrollSummarySheetName } from '../../../shared/reportSheetNames'
import { loadIntegratedRows } from './integratedPayroll'
import {
  loadIntegratedActiveAggregates,
  loadIntegratedSimpleAggregates
} from './monthlyPayrollDataLoaders'
import type {
  IntegratedActiveAggregates,
  IntegratedSimpleAggregates,
  SalarySummary,
  SocialSecuritySummary,
  TaxSummary
} from './monthlyPayrollTypes'
import {
  reconcileActiveBackpayPeople,
  type ActiveBackpayIdCardResolver
} from './monthlyPayrollReconciliationCore'
import { readConfirmedIdentityAliasMap } from './monthlyPayrollIdentityAliases'
import { formatMoney, normalizeIdCard, num, roundMoney, text } from './monthlyPayrollUtils'

type ReconcileInput = {
  salary?: SalarySummary
  socialSecurity?: SocialSecuritySummary
  tax?: TaxSummary
  dataSourceMode: MonthlyPayrollDataSourceMode
  allowIdentityFallback?: boolean
  sheets: MonthlyPayrollReportSheet[]
  integratedActiveAggregates?: IntegratedActiveAggregates
  integratedRetiredAggregates?: IntegratedSimpleAggregates
  integratedOtherAggregates?: IntegratedSimpleAggregates
}

type CheckResult = Omit<MonthlyPayrollReconciliationCheck, 'issueCount' | 'status'>

const MONEY_TOLERANCE = 0.01

export function buildMonthlyPayrollReconciliationSummary(
  status: MonthlyPayrollReconciliationResult['status'],
  passedCheckCount: number,
  errorCount: number,
  warningCount: number
): string {
  if (status === 'passed') return `自动复核通过：${passedCheckCount} 项关卡已通过`
  if (status === 'warning') return `自动复核通过，有 ${warningCount} 项提醒`
  return `自动复核未通过：发现 ${errorCount} 项错误、${warningCount} 项提醒`
}

export function isMonthlyPayrollReconciliationReusable(
  status: MonthlyPayrollReconciliationResult['status'] | undefined
): boolean {
  return status === 'passed' || status === 'warning'
}

export async function reconcileMonthlyPayrollReport(
  input: ReconcileInput
): Promise<MonthlyPayrollReconciliationResult> {
  const [
    activeRows,
    activeAggregates,
    retiredAggregates,
    otherAggregates,
    activeIdentityAliases
  ] = await Promise.all([
    loadIntegratedRows('在职工资'),
    Promise.resolve(input.integratedActiveAggregates ?? loadIntegratedActiveAggregates()),
    Promise.resolve(input.integratedRetiredAggregates ?? loadIntegratedSimpleAggregates('退休工资')),
    Promise.resolve(input.integratedOtherAggregates ?? loadIntegratedSimpleAggregates('其他工资')),
    readConfirmedIdentityAliasMap('在职工资')
  ])
  const activeIdCards = new Set(activeRows.map((row) => normalizeIdCard(row.idCard)).filter(Boolean))
  const targetToSources = new Map<string, string[]>()
  for (const [source, target] of activeIdentityAliases.entries()) {
    const s = normalizeIdCard(source)
    const t = normalizeIdCard(target)
    if (!s || !t || s === t) continue
    const list = targetToSources.get(t) ?? []
    if (!list.includes(s)) list.push(s)
    targetToSources.set(t, list)
  }
  const resolveActiveIdCard: ActiveBackpayIdCardResolver = (idCard) => {
    const normalized = normalizeIdCard(idCard)
    if (!normalized || activeIdCards.has(normalized)) return normalized
    const confirmedTarget = activeIdentityAliases.get(normalized)
    if (confirmedTarget && activeIdCards.has(confirmedTarget)) return confirmedTarget
    const reverseMatches = (targetToSources.get(normalized) ?? []).filter((source) => activeIdCards.has(source))
    if (reverseMatches.length === 1) return reverseMatches[0]
    if (reverseMatches.length > 1) {
      throw new Error(`工资复核发现证件号码 ${normalized} 存在多条已确认身份别名冲突（${reverseMatches.join('、')}），请人工核对后再继续`)
    }
    return normalized
  }

  const issues: MonthlyPayrollReconciliationIssue[] = []
  const checks: MonthlyPayrollReconciliationCheck[] = []
  const pushCheck = (
    check: CheckResult,
    checkIssues: MonthlyPayrollReconciliationIssue[] = []
  ): void => {
    issues.push(...checkIssues)
    const hasError = checkIssues.some((issue) => issue.severity === 'error')
    const hasWarning = checkIssues.some((issue) => issue.severity === 'warning')
    checks.push({
      ...check,
      issueCount: checkIssues.length,
      status: hasError ? 'failed' : hasWarning ? 'warning' : check.checkedCount > 0 ? 'passed' : 'not_run'
    })
  }

  const backpay = reconcileActiveBackpayPeople({
    salary: input.salary,
    dataSourceMode: input.dataSourceMode,
    allowIdentityFallback: input.allowIdentityFallback,
    resolveIdCard: resolveActiveIdCard,
    sheets: input.sheets,
    activeRows,
    classifications: activeAggregates.deductionClassifications
  })
  pushCheck(backpay.check, backpay.issues)

  const activeTotal = reconcileActiveActualPay(input.salary, activeAggregates)
  pushCheck(activeTotal.check, activeTotal.issues)

  const voucherTotal = reconcileSalaryVoucherActualPay(
    input,
    activeAggregates,
    retiredAggregates,
    otherAggregates
  )
  pushCheck(voucherTotal.check, voucherTotal.issues)

  const taxTotal = reconcileBackpayTaxTotal(
    input.tax,
    input.sheets,
    (idCard, name) => activeIdCards.has(resolveActiveIdCard(idCard, name))
  )
  pushCheck(taxTotal.check, taxTotal.issues)

  const socialTotal = reconcileInsuranceVoucherTotal(
    input.socialSecurity,
    input.tax,
    input.sheets,
    activeAggregates
  )
  pushCheck(socialTotal.check, socialTotal.issues)

  const voucherPrint = reconcileVoucherPrintConsistency(input.sheets)
  pushCheck(voucherPrint.check, voucherPrint.issues)

  const summaryFooter = reconcilePayrollSummaryFooter(input.sheets)
  pushCheck(summaryFooter.check, summaryFooter.issues)

  const errorCount = issues.filter((issue) => issue.severity === 'error').length
  const warningCount = issues.filter((issue) => issue.severity === 'warning').length
  const status = errorCount > 0 ? 'failed' : warningCount > 0 ? 'warning' : 'passed'
  return {
    status,
    generatedAt: new Date().toISOString(),
    summary: buildMonthlyPayrollReconciliationSummary(
      status,
      checks.filter((check) => check.status === 'passed').length,
      errorCount,
      warningCount
    ),
    checks,
    issues
  }
}

function reconcileActiveActualPay(
  salary: SalarySummary | undefined,
  activeAggregates: IntegratedActiveAggregates
): { check: CheckResult; issues: MonthlyPayrollReconciliationIssue[] } {
  const checkName = '在职实发总额核对'
  const checkKey = 'active-actual-pay-total'
  const issues: MonthlyPayrollReconciliationIssue[] = []
  if (!salary) {
    return {
      check: {
        key: checkKey,
        name: checkName,
        checkedCount: 0,
        summary: '一体化模式无工资表源，跳过工资表在职实发总额核对'
      },
      issues
    }
  }
  pushDifferenceIssue(issues, {
    checkKey,
    checkName,
    category: '实发合计',
    fieldName: '在职实发合计',
    sourceValue: roundMoney(num(salary.active['实发工资合计'])),
    databaseValue: roundMoney(activeAggregates.实发合计)
  })
  return {
    check: {
      key: checkKey,
      name: checkName,
      checkedCount: 1,
      summary: '已核对工资表在职实发合计与本地在职工资表实发合计'
    },
    issues
  }
}

function reconcileSalaryVoucherActualPay(
  input: ReconcileInput,
  activeAggregates: IntegratedActiveAggregates,
  retiredAggregates: IntegratedSimpleAggregates,
  otherAggregates: IntegratedSimpleAggregates
): { check: CheckResult; issues: MonthlyPayrollReconciliationIssue[] } {
  const checkName = '工资报销凭证实付核对'
  const checkKey = 'salary-voucher-actual-pay'
  const issues: MonthlyPayrollReconciliationIssue[] = []
  const row = findVoucherPrintRow(input.sheets, 'C1')
  if (!row) {
    return {
      check: {
        key: checkKey,
        name: checkName,
        checkedCount: 0,
        summary: '未生成工资报销凭证行，跳过工资凭证实付核对'
      },
      issues
    }
  }
  const reportValue = roundMoney(num(row[4]))
  const dbValue = roundMoney(
    activeAggregates.实发合计 +
      retiredAggregates.实发合计 +
      otherAggregates.实发合计
  )
  pushDifferenceIssue(issues, {
    checkKey,
    checkName,
    category: '报销凭证',
    fieldName: 'C1工资遗补房补-实际付款金额',
    databaseValue: dbValue,
    reportValue
  })
  if (input.salary) {
    const sourceValue = roundMoney(
      num(input.salary.active['实发工资合计']) +
        num(input.salary.survivor['合计']) +
        retiredAggregates.实发合计
    )
    pushDifferenceIssue(issues, {
      checkKey,
      checkName,
      category: '报销凭证',
      fieldName: 'C1工资遗补房补-工资表源',
      sourceValue,
      reportValue
    })
  }
  return {
    check: {
      key: checkKey,
      name: checkName,
      checkedCount: 1,
      summary: '已核对报销凭证 C1 实际付款金额与工资数据汇总'
    },
    issues
  }
}

/**
 * 个税文件 vs 补发工资明细里从工资扣下的个税。
 *
 * 个税文件按全单位申报，里面可能有不在在职工资表上的人（临时人员等外部人员）：他们的个税
 * 照常随五险一金凭证按源文件缴纳，但没有工资可扣。只拿在职工资表上的人比，不一致才是错误；
 * 不在表上的单列一条提醒，写明是谁、多少钱。以前一律按错误处理，有临时人员个税的月份
 * 报表直接出不来（2026-10 回测 9 月数据时发现：杨振邦 61.10）。
 * @param isOnPayroll 证件号码（已按确认过的身份别名换算）是否在在职工资表上
 */
function reconcileBackpayTaxTotal(
  tax: TaxSummary | undefined,
  sheets: MonthlyPayrollReportSheet[],
  isOnPayroll: (idCard: string, name: string) => boolean = () => true
): { check: CheckResult; issues: MonthlyPayrollReconciliationIssue[] } {
  const checkName = '补发工资个税核对'
  const checkKey = 'backpay-tax-total'
  const issues: MonthlyPayrollReconciliationIssue[] = []
  if (!tax) {
    return {
      check: {
        key: checkKey,
        name: checkName,
        checkedCount: 0,
        summary: '未提供个税文件，跳过补发工资个税核对'
      },
      issues
    }
  }
  const reportTax = roundMoney(
    (findSheet(sheets, '补发工资')?.rows ?? [])
      .reduce((sum, row) => sum + Math.max(-num(row[9]), 0), 0)
  )
  const offPayroll = tax.rows.filter((row) => roundMoney(row.taxAmount) !== 0 && !isOnPayroll(row.idCard, row.name))
  const offPayrollTax = roundMoney(offPayroll.reduce((sum, row) => sum + num(row.taxAmount), 0))
  pushDifferenceIssue(issues, {
    checkKey,
    checkName,
    category: '个税',
    fieldName: '补发工资明细个税扣款',
    sourceValue: roundMoney(tax.totalTax - offPayrollTax),
    reportValue: reportTax
  })
  const unmatched = tax.personnelScope?.unmatched ?? offPayroll
  if (unmatched.length) {
    const who = unmatched.map((row) => `${row.name || row.idCard} ${formatMoney(row.taxAmount)}`).join('、')
    issues.push({
      severity: 'warning',
      checkKey,
      checkName,
      category: '个税',
      fieldName: '不在在职工资表的个税',
      message: tax.personnelScope
        ? `个税文件中有 ${unmatched.length} 人未匹配在职或校聘工资（${who}），请核对人员归属`
        : `个税文件中有 ${offPayroll.length} 人不在在职工资表（${who}），合计 ${formatMoney(offPayrollTax)} 元不从工资中扣除，随五险一金凭证按源文件缴纳`,
      sourceValue: offPayrollTax,
      suggestion: '临时人员等外部人员属正常；若是本单位在职人员，请核对是否漏导入在职工资'
    })
  }
  return {
    check: {
      key: checkKey,
      name: checkName,
      checkedCount: tax.rows.length,
      summary: `已核对 ${tax.rows.length} 条个税记录与补发工资明细个税扣款合计`
    },
    issues
  }
}

function reconcileInsuranceVoucherTotal(
  socialSecurity: SocialSecuritySummary | undefined,
  tax: TaxSummary | undefined,
  sheets: MonthlyPayrollReportSheet[],
  activeAggregates: IntegratedActiveAggregates
): { check: CheckResult; issues: MonthlyPayrollReconciliationIssue[] } {
  const checkName = '保险凭证金额核对'
  const checkKey = 'insurance-voucher-total'
  const issues: MonthlyPayrollReconciliationIssue[] = []
  if (!socialSecurity) {
    return {
      check: {
        key: checkKey,
        name: checkName,
        checkedCount: 0,
        summary: '未提供社保文件，跳过保险凭证金额核对'
      },
      issues
    }
  }
  const row = findVoucherPrintRow(sheets, '五险一金')
  if (!row) {
    return {
      check: {
        key: checkKey,
        name: checkName,
        checkedCount: 0,
        summary: '未生成五险一金报销凭证行，跳过保险凭证金额核对'
      },
      issues
    }
  }
  const arrearsTotal = roundMoney(
    (socialSecurity.arrearsImportItems ?? []).reduce((sum, [, amount]) => sum + num(amount), 0)
  )
  const sourceValue = roundMoney(
    Object.values(socialSecurity.byItem).reduce((sum, amount) => sum + amount, 0) +
      arrearsTotal +
      (tax?.totalTax ?? 0) +
      activeAggregates.公积金 * 2
  )
  pushDifferenceIssue(issues, {
    checkKey,
    checkName,
    category: '报销凭证',
    fieldName: '五险一金-实际付款金额',
    sourceValue,
    reportValue: roundMoney(num(row[4]))
  })
  return {
    check: {
      key: checkKey,
      name: checkName,
      checkedCount: socialSecurity.rowCount,
      summary: `已核对 ${socialSecurity.rowCount} 条社保记录与五险一金凭证金额`
    },
    issues
  }
}

function findSheet(
  sheets: MonthlyPayrollReportSheet[],
  name: string
): MonthlyPayrollReportSheet | undefined {
  return sheets.find((sheet) => sheet.name === name)
}

/**
 * 报销凭证自身的勾稽关系，与任何外部数据源无关：
 * 1) 报销金额 − 未报销金额 = 实际付款金额；
 * 2) 用途栏的明细相加 = 用途栏的合计。
 * 2026-07 的个税重复计入（工资凭证预算段与用途栏各多一个个税）就是从这两条漏出去的。
 */
function reconcileVoucherPrintConsistency(
  sheets: MonthlyPayrollReportSheet[]
): { check: CheckResult; issues: MonthlyPayrollReconciliationIssue[] } {
  const checkName = '报销凭证自洽核对'
  const checkKey = 'voucher-print-consistency'
  const issues: MonthlyPayrollReconciliationIssue[] = []
  const rows = findSheet(sheets, '报销凭证')?.rows ?? []
  if (!rows.length) {
    return {
      check: {
        key: checkKey,
        name: checkName,
        checkedCount: 0,
        summary: '未生成报销凭证，跳过报销凭证自洽核对'
      },
      issues
    }
  }
  for (const row of rows) {
    const label = text(row[0]) || '报销凭证'
    pushDifferenceIssue(issues, {
      checkKey,
      checkName,
      category: '报销凭证',
      fieldName: `${label}-报销金额减未报销金额`,
      sourceValue: roundMoney(num(row[2]) - num(row[3])),
      reportValue: roundMoney(num(row[4]))
    })
    const usageLines = text(row[8]).split('\n').filter(Boolean)
    const totalLine = usageLines.find((line) => line.startsWith('合计'))
    if (!totalLine) continue
    pushDifferenceIssue(issues, {
      checkKey,
      checkName,
      category: '报销凭证',
      fieldName: `${label}-用途明细合计`,
      sourceValue: roundMoney(
        usageLines
          .filter((line) => line !== totalLine)
          .reduce((sum, line) => sum + usageLineAmount(line), 0)
      ),
      reportValue: roundMoney(usageLineAmount(totalLine))
    })
  }
  return {
    check: {
      key: checkKey,
      name: checkName,
      checkedCount: rows.length,
      summary: `已核对 ${rows.length} 行报销凭证的金额勾稽与用途明细合计`
    },
    issues
  }
}

/**
 * 工资汇总的页脚「本月应发／代扣未发／实发」，必须与报销凭证 C1「工资遗补房补」那一行
 * 的报销金额／未报销金额／实际付款金额逐个对上——两处描述的是同一笔工资报账。
 * 2026-07 之前工资表模式下页脚漏了退休房补，就是从这条漏出去的。
 */
function reconcilePayrollSummaryFooter(
  sheets: MonthlyPayrollReportSheet[]
): { check: CheckResult; issues: MonthlyPayrollReconciliationIssue[] } {
  const checkName = '工资汇总页脚核对'
  const checkKey = 'payroll-summary-footer'
  const issues: MonthlyPayrollReconciliationIssue[] = []
  // 按名字找表要新旧都认：2.5.17 及以前这张表叫「工退遗汇总」，旧快照里存的是老名字。
  const summarySheet = sheets.find((sheet) => isPayrollSummarySheetName(sheet.name))
  const footer = (summarySheet?.rows ?? [])
    .map((row) => text(row[0]))
    .find((value) => value.includes('本月应发'))
  const voucherRow = findVoucherPrintRow(sheets, 'C1')
  if (!footer || !voucherRow) {
    return {
      check: {
        key: checkKey,
        name: checkName,
        checkedCount: 0,
        summary: '未生成工资汇总或工资报销凭证行，跳过页脚核对'
      },
      issues
    }
  }
  const footerAmount = (label: string): number | undefined => {
    // 用 [0-9.] 而不是 \d：这里是模板字符串拼正则，反斜杠转义一旦写错会静默匹配不到。
    const matched = footer.match(new RegExp(`${label}：(-?[0-9.]+)`))
    return matched ? Number(matched[1]) : undefined
  }
  const pairs: Array<[string, number | undefined, number]> = [
    ['本月应发', footerAmount('本月应发'), roundMoney(num(voucherRow[2]))],
    ['代扣未发', footerAmount('代扣未发'), roundMoney(num(voucherRow[3]))],
    ['实发', footerAmount('实发'), roundMoney(num(voucherRow[4]))]
  ]
  let checkedCount = 0
  for (const [fieldName, footerValue, voucherValue] of pairs) {
    if (footerValue === undefined) continue
    checkedCount += 1
    pushDifferenceIssue(issues, {
      checkKey,
      checkName,
      category: '工资汇总',
      fieldName: `${fieldName}（页脚与报销凭证C1）`,
      sourceValue: voucherValue,
      reportValue: roundMoney(footerValue)
    })
  }
  return {
    check: {
      key: checkKey,
      name: checkName,
      checkedCount,
      summary: '已核对工资汇总页脚与工资报销凭证 C1 的应发、代扣、实发'
    },
    issues
  }
}

/** 用途栏每行形如「基本工资160197.97」，金额永远在行尾。 */
function usageLineAmount(line: string): number {
  const matched = line.match(/-?\d+(?:\.\d+)?$/)
  return matched ? Number(matched[0]) : 0
}

function findVoucherPrintRow(
  sheets: MonthlyPayrollReportSheet[],
  keyword: string
): Array<string | number> | undefined {
  return (findSheet(sheets, '报销凭证')?.rows ?? [])
    .find((row) => text(row[0]).includes(keyword))
}

function pushDifferenceIssue(
  issues: MonthlyPayrollReconciliationIssue[],
  input: {
    checkKey: string
    checkName: string
    category: string
    fieldName: string
    name?: string
    idCard?: string
    sourceValue?: number
    databaseValue?: number
    reportValue?: number
  }
): void {
  const values = [
    input.sourceValue,
    input.databaseValue,
    input.reportValue
  ].filter((value): value is number => typeof value === 'number')
  if (values.length < 2) return
  const reference = roundMoney(values[0])
  const differentValue = values.find((value) => moneyDiff(reference, value))
  if (differentValue === undefined) return
  const compared = [
    typeof input.sourceValue === 'number' ? `源表 ${formatMoney(input.sourceValue)}` : '',
    typeof input.databaseValue === 'number' ? `本地库 ${formatMoney(input.databaseValue)}` : '',
    typeof input.reportValue === 'number' ? `报表 ${formatMoney(input.reportValue)}` : ''
  ].filter(Boolean).join('，')
  const difference = roundMoney(reference - differentValue)
  const who = input.name ? `${input.name} ` : ''
  issues.push({
    severity: 'error',
    checkKey: input.checkKey,
    checkName: input.checkName,
    category: input.category,
    message: `${who}${input.fieldName} 金额不一致：${compared}，差额 ${formatMoney(difference)}`,
    name: input.name,
    idCard: input.idCard,
    fieldName: input.fieldName,
    sourceValue: input.sourceValue,
    databaseValue: input.databaseValue,
    reportValue: input.reportValue,
    difference,
    suggestion: '请先修正源表或本地工资数据，再重新生成报表。'
  })
}

function moneyDiff(left: number, right: number): boolean {
  return Math.abs(roundMoney(left) - roundMoney(right)) >= MONEY_TOLERANCE
}
