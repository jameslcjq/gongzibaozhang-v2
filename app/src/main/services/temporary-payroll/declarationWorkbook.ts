import * as XLSX from 'xlsx'
import { readExternalWorkbook } from '../readExternalWorkbook'
import { normalizeHeader, num, text } from '../monthly-payroll/monthlyPayrollUtils'
import type { CellValue } from '../monthly-payroll/monthlyPayrollTypes'
import { roundCent } from '../../../shared/temporaryPayroll'
import type { DeclarationRow } from '../../../shared/insuranceDeclaration'
import { parsePeriodText } from './temporaryPayrollWorkbook'

/**
 * 社保申报文件（社保费未申报汇总信息）的**逐行**解析。
 *
 * 与 `monthlyPayrollParsers.parseSocialSecurityWorkbook` 并存，不替换它：那一支把整份
 * 文件压成「征收品目 → 金额」喂给凭证生成，口径已经稳定，不动；这一支多留下人数、
 * 缴费类型、单位编号和逐行期间，人数关卡与跨期过滤要用。
 *
 * 金额列的优先级沿用既有实现：**应补（退）费额 优先**。这不是随手选的——实际文件里
 * 「实际应缴纳费额」整列为空，而「应补（退）费额」才是与保险导入表金额一致的那一列。
 */

export interface DeclarationParseRow extends DeclarationRow {
  sourceSheet: string
  serialNumber?: string
  contributionWage: number
  contributionBase: number
  rate: number
  payableAmount: number
  reductionAmount: number
  supplementAmount: number
  offsetAmount: number
  actualAmount: number
}

export interface DeclarationParseResult {
  rows: DeclarationParseRow[]
  /** 文件覆盖到的所有费款所属期，去重。用于提示「这份文件不止一个月」。 */
  periods: string[]
  /** 表头用的是哪一列做金额，写进导入预览，避免口径说不清。 */
  amountColumn: string
}

const AMOUNT_COLUMN_CANDIDATES = [
  ['应补（退）费额(元)', '应补(退)费额(元)', '应补（退）费额', '应补(退)费额'],
  ['实际应缴纳费额(元)', '实际应缴纳费额'],
  ['应缴费额(元)', '应缴费额']
] as const

export async function parseDeclarationWorkbook(filePath: string): Promise<DeclarationParseResult> {
  const workbook = await readExternalWorkbook(filePath, { cellDates: false, type: 'buffer' })
  const sheetName = workbook.SheetNames[0]
  const sheet = sheetName ? workbook.Sheets[sheetName] : undefined
  if (!sheet) throw new Error('社保申报文件没有可读取的工作表')
  return parseDeclarationSheet(sheetToAoa(sheet), sheetName ?? '')
}

/** 纯解析：只吃二维单元格数组，便于用真实样本做回归而不碰文件 IO。 */
export function parseDeclarationSheet(rows: CellValue[][], sheetName: string): DeclarationParseResult {
  const headerIndex = findHeaderRow(rows, ['征收品目'])
  if (headerIndex < 0) throw new Error('社保申报文件缺少「征收品目」列名行')

  const headers = rows[headerIndex].map((cell) => normalizeHeader(text(cell)))
  const column = (...candidates: string[]): number => findHeaderIndex(headers, candidates)

  const itemIndex = column('征收品目', '征收品目名称')
  const projectIndex = column('征收项目', '征收项目名称')
  const unitCodeIndex = column('单位编号', '单位代码')
  const headcountIndex = column('缴费人数', '人数')
  const chargeTypeIndex = column('缴费类型')
  const periodStartIndex = column('费款所属期起', '费款所属期开始', '所属期起')
  const periodEndIndex = column('费款所属期止', '费款所属期终', '所属期止')
  const periodIndex = column('费款所属期', '所属期')
  const wageIndex = column('缴费工资合计(元)', '缴费工资合计')
  const baseIndex = column('缴费基数(元)', '缴费基数')
  const rateIndex = column('费率')
  const payableIndex = column('应缴费额(元)', '应缴费额')
  const reductionIndex = column('减免金额(元)', '减免金额')
  const supplementIndex = column('应补（退）费额(元)', '应补(退)费额(元)', '应补（退）费额', '应补(退)费额')
  const offsetIndex = column('抵缴金额(元)', '抵缴金额')
  const actualIndex = column('实际应缴纳费额(元)', '实际应缴纳费额')
  const serialNumberIndex = column('社保流水号', '流水号')

  const amountChoice = AMOUNT_COLUMN_CANDIDATES.map((candidates) => ({
    label: candidates[0],
    index: column(...candidates)
  })).find((item) => item.index >= 0)
  if (itemIndex < 0 || !amountChoice) throw new Error('社保申报文件缺少可识别的征收品目或金额列')

  const parsed: DeclarationParseRow[] = []
  const periods = new Set<string>()

  for (let index = headerIndex + 1; index < rows.length; index += 1) {
    const row = rows[index] ?? []
    const itemName = text(row[itemIndex])
    if (!itemName) continue

    const periodStart = parsePeriodText(
      periodStartIndex >= 0 ? row[periodStartIndex] : periodIndex >= 0 ? row[periodIndex] : undefined
    )
    const periodEnd = parsePeriodText(
      periodEndIndex >= 0 ? row[periodEndIndex] : periodIndex >= 0 ? row[periodIndex] : undefined
    )
    if (periodStart) periods.add(periodStart)
    if (periodEnd) periods.add(periodEnd)

    parsed.push({
      rowIndex: index + 1,
      sourceSheet: sheetName ?? '',
      serialNumber: serialNumberIndex >= 0 ? text(row[serialNumberIndex]) : '',
      unitCode: unitCodeIndex >= 0 ? text(row[unitCodeIndex]) : '',
      periodStart,
      periodEnd,
      headcount: headcountIndex >= 0 ? Math.round(num(row[headcountIndex])) : 0,
      chargeType: chargeTypeIndex >= 0 ? text(row[chargeTypeIndex]) : '',
      projectName: projectIndex >= 0 ? text(row[projectIndex]) : '',
      itemName,
      amount: roundCent(num(row[amountChoice.index])),
      contributionWage: wageIndex >= 0 ? roundCent(num(row[wageIndex])) : 0,
      contributionBase: baseIndex >= 0 ? roundCent(num(row[baseIndex])) : 0,
      rate: rateIndex >= 0 ? parseRate(row[rateIndex]) : 0,
      payableAmount: payableIndex >= 0 ? roundCent(num(row[payableIndex])) : 0,
      reductionAmount: reductionIndex >= 0 ? roundCent(num(row[reductionIndex])) : 0,
      supplementAmount: supplementIndex >= 0 ? roundCent(num(row[supplementIndex])) : 0,
      offsetAmount: offsetIndex >= 0 ? roundCent(num(row[offsetIndex])) : 0,
      actualAmount: actualIndex >= 0 ? roundCent(num(row[actualIndex])) : 0
    })
  }

  return { rows: parsed, periods: [...periods].sort(), amountColumn: amountChoice.label }
}

/**
 * 费率。实际文件里这一列是带百分号的显示值（`8.00%`），直接 `num()` 会得到 0。
 * 费率只作差异诊断用，存错比不存更糟——反推出来的基数会整体偏掉。
 */
export function parseRate(value: unknown): number {
  const raw = text(value)
  if (!raw) return 0
  if (raw.endsWith('%')) {
    const percent = Number(raw.slice(0, -1).replace(/,/g, '').trim())
    return Number.isFinite(percent) ? percent / 100 : 0
  }
  return num(raw)
}

function findHeaderIndex(headers: string[], candidates: string[]): number {
  const normalized = candidates.map(normalizeHeader)
  return headers.findIndex((header) => normalized.includes(header))
}

function findHeaderRow(rows: CellValue[][], requiredHeaders: string[]): number {
  const normalizedRequired = requiredHeaders.map(normalizeHeader)
  return rows.findIndex((row) => {
    const normalized = new Set(row.map((cell) => normalizeHeader(text(cell))))
    return normalizedRequired.every((header) => normalized.has(header))
  })
}

function sheetToAoa(sheet: XLSX.WorkSheet): CellValue[][] {
  return XLSX.utils.sheet_to_json<CellValue[]>(sheet, { header: 1, defval: null, raw: false })
}
