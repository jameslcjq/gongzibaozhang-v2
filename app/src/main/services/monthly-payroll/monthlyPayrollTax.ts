import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { basename, extname, join } from 'node:path'
import { getMonthlyPayrollTempPath } from '../../config/paths'
import { writeTaxToSalaryWorkbookViaExcel } from './printSalaryViaExcel'
import {
  buildIdentityAliasIndex,
  readConfirmedIdentityAliasMap,
  resolveConfirmedAliasToTargetSet,
  type ConfirmedIdentityAliasMap
} from './monthlyPayrollIdentityAliases'
import type { SalarySummary, TaxPerson, TaxSummary } from './monthlyPayrollTypes'
import { normalizeIdCard, num, roundMoney } from './monthlyPayrollUtils'

export function taxRowsForActivePayroll(
  salary: SalarySummary,
  tax: TaxSummary | undefined,
  idCardResolver: (idCard: string, name: string) => string = (idCard) => idCard
): TaxPerson[] {
  const activeIdCards = new Set(
    salary.activePeople
      .map((person) => normalizeIdCard(idCardResolver(person.idCard, person.name)))
      .filter(Boolean)
  )
  return (tax?.rows ?? []).filter((row) => {
    const idCard = normalizeIdCard(idCardResolver(row.idCard, row.name))
    return Boolean(idCard) && activeIdCards.has(idCard)
  })
}

export function buildTaxByIdCardFromSummary(
  tax: TaxSummary | undefined,
  confirmedAliases?: ConfirmedIdentityAliasMap,
  targetIds?: ReadonlySet<string>
): Record<string, number> {
  const map: Record<string, number> = {}
  if (!tax) return map
  const aliasIndex = buildIdentityAliasIndex(confirmedAliases)
  for (const row of tax.rows) {
    const rawId = normalizeIdCard(row.idCard)
    if (!rawId) continue
    const resolvedId = targetIds
      ? resolveConfirmedAliasToTargetSet(rawId, targetIds, aliasIndex, '个税映射')
      : (aliasIndex.sourceToTarget.get(rawId) ?? rawId)
    if (Object.prototype.hasOwnProperty.call(map, resolvedId)) {
      throw new Error(`个税表中存在重复或身份别名冲突的证件号码（${row.name || rawId}），请人工核对后再继续`)
    }
    map[resolvedId] = row.taxAmount
  }
  return map
}

/**
 * 为工资表 Excel（核对、回写、网页打印、Excel 打印）构建按工资表证件号索引的个税表：
 * 统一应用已人工确认的身份证别名（支持工资表笔误或个税表笔误两个方向），冲突即阻断。
 */
export async function buildWorkbookTaxByIdCardMap(
  salary: SalarySummary,
  tax: TaxSummary | undefined,
  options: { confirmedAliases?: ConfirmedIdentityAliasMap; clearTaxWhenMissing?: boolean } = {}
): Promise<Record<string, number>> {
  const map: Record<string, number> = {}
  if (!tax) return map
  const aliases = options.confirmedAliases ?? await readConfirmedIdentityAliasMap('在职工资')
  const aliasIndex = buildIdentityAliasIndex(aliases)
  const salaryIds = new Set(salary.activePeople.map((person) => normalizeIdCard(person.idCard)).filter(Boolean))
  for (const row of tax.rows) {
    const rawId = normalizeIdCard(row.idCard)
    if (!rawId) continue
    const matchedId = resolveConfirmedAliasToTargetSet(rawId, salaryIds, aliasIndex, '工资表个税匹配')
    if (!salaryIds.has(matchedId)) continue
    if (Object.prototype.hasOwnProperty.call(map, matchedId)) {
      throw new Error(`工资表与个税表身份别名映射冲突（${row.name || rawId}），请人工核对后再继续`)
    }
    map[matchedId] = row.taxAmount
  }
  if (options.clearTaxWhenMissing) {
    for (const id of salaryIds) {
      if (!Object.prototype.hasOwnProperty.call(map, id)) map[id] = 0
    }
  }
  return map
}

export function applyTaxToSalarySummary(
  salary: SalarySummary,
  taxByIdCard: Record<string, number>,
  options: { clearTaxWhenMissing?: boolean } = {}
): SalarySummary {
  // 个税表是本月扣税来源；未提供个税表时可按业务口径把本月扣税清零重新算实发。
  if (Object.keys(taxByIdCard).length === 0 && !options.clearTaxWhenMissing) return salary

  let oldTaxTotal = 0
  let nextTaxTotal = 0
  const activePeople = salary.activePeople.map((person) => {
    const currentTax = num(person.values['当月个人所得税'])
    const hasOverride = Object.prototype.hasOwnProperty.call(taxByIdCard, person.idCard)
    const nextTax = hasOverride
      ? roundMoney(taxByIdCard[person.idCard])
      : options.clearTaxWhenMissing ? 0 : currentTax
    oldTaxTotal = roundMoney(oldTaxTotal + currentTax)
    nextTaxTotal = roundMoney(nextTaxTotal + nextTax)
    if (nextTax === currentTax) return person

    const values = { ...person.values }
    values['当月个人所得税'] = nextTax
    values['代扣合计'] = roundMoney(num(values['代扣合计']) - currentTax + nextTax)
    values['实发合计'] = roundMoney(num(values['实发合计']) + currentTax - nextTax)
    return { ...person, values }
  })

  const delta = roundMoney(nextTaxTotal - oldTaxTotal)
  return {
    ...salary,
    active: {
      ...salary.active,
      个税: roundMoney(num(salary.active['个税']) + delta),
      五险一金: roundMoney(num(salary.active['五险一金']) + delta),
      实发工资合计: roundMoney(num(salary.active['实发工资合计']) - delta)
    },
    activePeople
  }
}

export async function backupAndWriteTaxToSalaryWorkbook(
  salaryWorkbookPath: string,
  salary: SalarySummary,
  taxByIdCard: Record<string, number>,
  period: { year: number; month: number },
  stamp: string,
  existingOriginalPath: string | null = null,
  preTaxSha256?: string
): Promise<string | null> {
  if (!salaryWorkbookNeedsTaxWrite(salary, taxByIdCard)) return null
  const canReuseExistingBackup =
    existingOriginalPath &&
    existsSync(existingOriginalPath) &&
    preTaxSha256 &&
    createHash('sha256').update(readFileSync(existingOriginalPath)).digest('hex') === preTaxSha256
  const backupPath = canReuseExistingBackup
    ? existingOriginalPath
    : backupSalaryWorkbookBeforeTaxWrite(salaryWorkbookPath, period, stamp)
  await writeTaxToSalaryWorkbookViaExcel({
    salaryWorkbookPath,
    taxByIdCard
  })
  return backupPath
}

function salaryWorkbookNeedsTaxWrite(
  salary: SalarySummary,
  taxByIdCard: Record<string, number>
): boolean {
  if (Object.keys(taxByIdCard).length === 0) return false
  return salary.activePeople.some((person) => {
    if (!Object.prototype.hasOwnProperty.call(taxByIdCard, person.idCard)) return false
    return num(person.values['当月个人所得税']) !== roundMoney(taxByIdCard[person.idCard])
  })
}

function backupSalaryWorkbookBeforeTaxWrite(
  salaryWorkbookPath: string,
  period: { year: number; month: number },
  stamp: string
): string {
  const backupDir = getMonthlyPayrollTempPath(period.year, period.month, '工资表回写备份')
  mkdirSync(backupDir, { recursive: true })
  const extension = extname(salaryWorkbookPath) || '.xlsx'
  const baseName = basename(salaryWorkbookPath, extension).replace(/[<>:"/\\|?*]+/g, '_') || '工资表'
  const backupPath = uniqueLocalPath(backupDir, `个税回写前_${stamp}_${baseName}${extension}`)
  copyFileSync(salaryWorkbookPath, backupPath)
  return backupPath
}

function uniqueLocalPath(targetDir: string, fileName: string): string {
  let candidate = join(targetDir, fileName)
  if (!existsSync(candidate)) return candidate

  const dotIndex = fileName.lastIndexOf('.')
  const stem = dotIndex > 0 ? fileName.slice(0, dotIndex) : fileName
  const extension = dotIndex > 0 ? fileName.slice(dotIndex) : ''
  for (let index = 2; ; index += 1) {
    candidate = join(targetDir, `${stem}_${index}${extension}`)
    if (!existsSync(candidate)) return candidate
  }
}
