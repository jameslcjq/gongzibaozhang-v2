import type {
  MonthlyPayrollDataSourceMode,
  MonthlyPayrollReconciliationIssue,
  MonthlyPayrollReportSheet
} from '../../../shared/types'
import type { DeductionClassification } from './payrollDeductionClassification'
import type { SalarySummary } from './monthlyPayrollTypes'
import { activeBackpayAdjustmentTotals } from './salaryBackpayAdjustments'
import { formatMoney, normalizeIdCard, num, roundMoney, text } from './monthlyPayrollUtils'

export type ActiveBackpayRow = {
  idCard: string
  name: string
  values: Record<string, string | number>
}

export type ActiveBackpayIdCardResolver = (idCard: string, name: string) => string

export type ActiveBackpayCheckResult = {
  check: {
    key: string
    name: string
    checkedCount: number
    summary: string
  }
  issues: MonthlyPayrollReconciliationIssue[]
}

const MONEY_TOLERANCE = 0.01

export function reconcileActiveBackpayPeople(input: {
  salary?: SalarySummary
  dataSourceMode: MonthlyPayrollDataSourceMode
  allowIdentityFallback?: boolean
  resolveIdCard?: ActiveBackpayIdCardResolver
  sheets: MonthlyPayrollReportSheet[]
  activeRows: ActiveBackpayRow[]
  classifications?: DeductionClassification[]
}): ActiveBackpayCheckResult {
  const checkName = '按人核对在职补发补扣'
  const checkKey = 'active-person-backpay'
  const issues: MonthlyPayrollReconciliationIssue[] = []
  const activeById = new Map<string, ActiveBackpayRow>()
  for (const row of input.activeRows) {
    const key = normalizeIdCard(row.idCard)
    if (!key) continue
    const prior = activeById.get(key)
    if (!prior) {
      activeById.set(key, { ...row, values: { ...row.values } })
    } else {
      activeById.set(key, {
        ...prior,
        name: prior.name || row.name,
        values: {
          ...prior.values,
          补发工资: roundMoney(num(prior.values['补发工资']) + num(row.values['补发工资'])),
          补扣工资: roundMoney(num(prior.values['补扣工资']) + num(row.values['补扣工资']))
        }
      })
    }
  }
  const activeByName = buildActiveRowsByName(input.activeRows)
  const reportById = indexBackpaySheetRows(input.sheets)

  const classifiedById = new Map<string, number>()
  for (const entry of input.classifications ?? []) {
    const id = normalizeIdCard(entry.idCard)
    classifiedById.set(id, roundMoney((classifiedById.get(id) ?? 0) + entry.amount))
  }
  for (const [idCard, amount] of classifiedById) {
    const reportRow = reportById.get(idCard)
    pushDifferenceIssue(issues, { checkKey, checkName, category: '补发补扣', name: activeById.get(idCard)?.name,
      idCard, fieldName: '保险补缴', sourceValue: amount, reportValue: reportRow ? roundMoney(-num(reportRow[23])) : 0 })
  }
  const rawRows = input.sheets.find(sheet => sheet.name === '补发工资')?.rows ?? []
  const seenIds = new Set<string>()
  for (const row of rawRows) {
    const id = normalizeIdCard(row[0])
    if (!id) continue
    if (seenIds.has(id)) issues.push({ severity: 'error', checkKey, checkName, category: '补发补扣', idCard: id,
      message: `补发工资存在重复人员：${text(row[2])}，请核对个税及保险补缴，已停止生成。` })
    seenIds.add(id)
  }

  if (!input.salary) {
    let checkedCount = 0
    for (const [idCard, reportRow] of reportById.entries()) {
      const dbRow = activeById.get(idCard)
      const reportTotals = backpayReportTotals(reportRow, classifiedById.get(idCard) ?? 0)
      if (!dbRow) {
        // 五险核定最终补扣（支出一，索引 23）可归属已离职/退休人员，其余在职补发补扣项必须对应在职工资人员。
        const onlyFinalInsuranceAdjustment =
          reportTotals.increaseTotal === 0 &&
          reportTotals.deductionTotal === 0 &&
          num(reportRow[23]) !== 0
        if (!onlyFinalInsuranceAdjustment && input.dataSourceMode === 'integrated') {
          issues.push({
            severity: 'error',
            checkKey,
            checkName,
            category: '补发补扣',
            name: text(reportRow[2]),
            idCard,
            message: `补发工资附表包含非当前在职工资人员：${text(reportRow[2]) || idCard}，请核对后再生成。`
          })
        }
        continue
      }
      checkedCount += 1
      const dbIncrease = roundMoney(num(dbRow.values['补发工资']))
      const dbDeduction = roundMoney(num(dbRow.values['补扣工资']))
      pushDifferenceIssue(issues, {
        checkKey,
        checkName,
        category: '补发补扣',
        name: text(dbRow.name || reportRow[2]),
        idCard,
        fieldName: '补发工资',
        databaseValue: dbIncrease,
        reportValue: reportTotals.increaseTotal
      })
      pushDifferenceIssue(issues, {
        checkKey,
        checkName,
        category: '补发补扣',
        name: text(dbRow.name || reportRow[2]),
        idCard,
        fieldName: '补扣工资',
        databaseValue: dbDeduction,
        reportValue: reportTotals.deductionTotal
      })
    }
    if (input.dataSourceMode === 'integrated') {
      for (const [idCard, dbRow] of activeById.entries()) {
        if (reportById.has(idCard)) continue
        const dbIncrease = roundMoney(num(dbRow.values['补发工资']))
        const dbDeduction = roundMoney(num(dbRow.values['补扣工资']))
        if (dbIncrease === 0 && dbDeduction === 0) continue
        checkedCount += 1
        if (dbIncrease !== 0) {
          pushDifferenceIssue(issues, {
            checkKey,
            checkName,
            category: '补发补扣',
            name: text(dbRow.name),
            idCard,
            fieldName: '补发工资',
            databaseValue: dbIncrease,
            reportValue: 0
          })
        }
        if (dbDeduction !== 0) {
          pushDifferenceIssue(issues, {
            checkKey,
            checkName,
            category: '补发补扣',
            name: text(dbRow.name),
            idCard,
            fieldName: '补扣工资',
            databaseValue: dbDeduction,
            reportValue: 0
          })
        }
      }
    }
    return {
      check: {
        key: checkKey,
        name: checkName,
        checkedCount,
        summary: checkedCount > 0
          ? `一体化模式已核对 ${checkedCount} 条补发工资明细与本地在职工资表`
          : '一体化模式无工资表源，跳过工资表逐人源值核对'
      },
      issues
    }
  }

  let checkedCount = 0
  for (const person of input.salary.activePeople) {
    const sourceIdCard = normalizeIdCard(person.idCard)
    const idCard = normalizeIdCard(input.resolveIdCard?.(person.idCard, person.name) ?? person.idCard)
    const source = activeBackpayAdjustmentTotals(person)
    // 补扣口径：补发负数 + 当月个税(salary 已按个税文件 applyTaxToSalarySummary 写入 person)
    const sourceTax = roundMoney(num(person.values['当月个人所得税']))
    const sourceDeduction = roundMoney(source.deductionTotal + sourceTax + (classifiedById.get(idCard) ?? 0))
    if (!sourceIdCard || (source.increaseTotal === 0 && sourceDeduction === 0)) continue
    checkedCount += 1
    const dbRow = activeById.get(idCard) ??
      activeById.get(sourceIdCard) ??
      (input.allowIdentityFallback ? uniqueActiveRowByName(activeByName, person.name) : undefined)
    const reportRow = reportById.get(idCard) ?? reportById.get(sourceIdCard)
    const reportTotals = reportRow ? backpayReportTotals(reportRow, classifiedById.get(idCard) ?? 0) : { increaseTotal: 0, deductionTotal: 0 }
    if (!dbRow) {
      issues.push({
        severity: 'error',
        checkKey,
        checkName,
        category: '补发补扣',
        name: person.name,
        idCard,
        message: `${person.name} 的工资表有补发/补扣，但本地在职工资表找不到该人员，不能推送。`,
        suggestion: '请先导入或修正本地在职工资数据。'
      })
    }
    pushDifferenceIssue(issues, {
      checkKey,
      checkName,
      category: '补发补扣',
      name: person.name,
      idCard,
      fieldName: '补发工资',
      sourceValue: source.increaseTotal,
      databaseValue: dbRow ? roundMoney(num(dbRow.values['补发工资'])) : 0
    })
    pushDifferenceIssue(issues, {
      checkKey,
      checkName,
      category: '补发补扣',
      name: person.name,
      idCard,
      fieldName: '补扣工资',
      sourceValue: sourceDeduction,
      databaseValue: dbRow ? roundMoney(num(dbRow.values['补扣工资'])) : 0
    })
    pushDifferenceIssue(issues, {
      checkKey,
      checkName,
      category: '补发补扣',
      name: person.name,
      idCard,
      fieldName: '补发工资明细-补发',
      sourceValue: source.increaseTotal,
      reportValue: reportTotals.increaseTotal
    })
    pushDifferenceIssue(issues, {
      checkKey,
      checkName,
      category: '补发补扣',
      name: person.name,
      idCard,
      fieldName: '补发工资明细-补扣',
      sourceValue: sourceDeduction,
      reportValue: reportTotals.deductionTotal
    })
  }

  return {
    check: {
      key: checkKey,
      name: checkName,
      checkedCount,
      summary: checkedCount > 0
        ? `已逐人核对 ${checkedCount} 条工资表补发补扣、在职工资表和补发工资明细`
        : '工资表未发现本月补发补扣人员'
    },
    issues
  }
}

function indexBackpaySheetRows(
  sheets: MonthlyPayrollReportSheet[]
): Map<string, Array<string | number>> {
  const result = new Map<string, Array<string | number>>()
  for (const row of sheets.find((sheet) => sheet.name === '补发工资')?.rows ?? []) {
    const idCard = normalizeIdCard(row[0])
    if (!idCard) continue
    result.set(idCard, row)
  }
  return result
}

function buildActiveRowsByName(rows: ActiveBackpayRow[]): Map<string, ActiveBackpayRow[]> {
  const result = new Map<string, ActiveBackpayRow[]>()
  for (const row of rows) {
    const name = normalizePersonName(row.name)
    if (!name) continue
    const grouped = result.get(name) ?? []
    grouped.push(row)
    result.set(name, grouped)
  }
  return result
}

function uniqueActiveRowByName(
  rowsByName: Map<string, ActiveBackpayRow[]>,
  name: string
): ActiveBackpayRow | undefined {
  const rows = rowsByName.get(normalizePersonName(name)) ?? []
  return rows.length === 1 ? rows[0] : undefined
}

function normalizePersonName(value: unknown): string {
  return text(value).replace(/\s+/g, '')
}

function backpayReportTotals(row: Array<string | number>, classifiedInsurance: number): { increaseTotal: number; deductionTotal: number } {
  return {
    increaseTotal: roundMoney(num(row[5]) + num(row[6])),
    deductionTotal: roundMoney(Math.max(-num(row[7]), 0) + Math.max(-num(row[8]), 0) + Math.max(-num(row[9]), 0) + (classifiedInsurance ? Math.max(-num(row[23]), 0) : 0))
  }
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
