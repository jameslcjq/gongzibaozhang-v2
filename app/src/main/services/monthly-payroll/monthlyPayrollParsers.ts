import { readExternalWorkbook } from '../readExternalWorkbook'
import { readFile } from 'node:fs/promises'
import * as XLSX from 'xlsx'
import type {
  CellValue,
  PayrollPeriodRange,
  PayrollPerson,
  SalarySummary,
  SocialSecuritySummary,
  TaxPerson,
  TaxSummary
} from './monthlyPayrollTypes'
import {
  isValidIdCard,
  normalizeHeader,
  normalizeIdCard,
  num,
  roundMoney,
  text
} from './monthlyPayrollUtils'

const activeSalaryFields = [
  '岗位工资',
  '薪级工资',
  '基本补发',
  '应发基础工资',
  '教龄津贴',
  '岗位津贴',
  '生活补贴',
  '绩效补发',
  '基础性绩效',
  '乡镇补贴',
  '边远乡镇补贴',
  '住房补贴',
  '交通补贴',
  '应发工资合计',
  '养老保险',
  '职业年金',
  '医保大病统筹',
  '失业保险',
  '住房公积金',
  '个税',
  '扣款补发',
  '补扣工资',
  '五险一金',
  '实发工资合计'
]

function findWorkbookSheet(workbook: XLSX.WorkBook, candidates: readonly string[]): XLSX.WorkSheet | undefined {
  for (const name of candidates) {
    if (workbook.Sheets[name]) return workbook.Sheets[name]
  }
  const normalizedTargets = new Set(candidates.map(normalizeHeader))
  const matchedName = workbook.SheetNames.find((name) => normalizedTargets.has(normalizeHeader(name)))
  return matchedName ? workbook.Sheets[matchedName] : undefined
}

export async function parseSalaryWorkbook(filePath: string): Promise<SalarySummary> {
  const workbook = await readWorkbook(filePath)
  const activeSheet = findWorkbookSheet(workbook, ['公办在职'])
  if (!activeSheet) throw new Error('工资表缺少“公办在职”工作表')

  const survivorSheet = findWorkbookSheet(workbook, ['遗补', '遗属补助'])
  const activeRows = sheetToAoa(activeSheet)
  const survivorRows = survivorSheet ? sheetToAoa(survivorSheet) : []

  assertSalarySheetCells(activeSheet, activeRows, '公办在职', Array.from({ length: 24 }, (_, idx) => 5 + idx))
  if (survivorSheet && survivorRows.length) {
    assertSalarySheetCells(survivorSheet, survivorRows, '遗补', [16, 17, 18, 28])
  }

  return {
    active: parseActiveSummary(activeRows),
    survivor: survivorRows.length ? parseSurvivorSummary(survivorRows) : {},
    activePeople: parseActivePeople(activeRows),
    survivorPeople: survivorRows.length ? parseSurvivorPeople(survivorRows) : []
  }
}

function assertSalarySheetCells(
  sheet: XLSX.WorkSheet,
  rows: CellValue[][],
  sheetLabel: string,
  numericCols: readonly number[]
): void {
  const origin = XLSX.utils.decode_range(sheet['!ref'] ?? 'A1').s
  const headerIdx = rows.findIndex((row) => {
    const joined = row.map((c) => normalizeHeader(text(c))).join('|')
    return joined.includes('姓名') && (joined.includes('身份证') || joined.includes('证件') || joined.includes('合计'))
  })
  const startRow = headerIdx >= 0 ? headerIdx + 1 : 1
  for (let index = startRow; index < rows.length; index += 1) {
    const row = rows[index] ?? []
    const name = text(row[4])
    const compactName = name.replace(/\s+/g, '')
    const isTotal = compactName.includes('合计') || compactName.includes('小计') || compactName.includes('总计')
    const rawId = text(row[2])
    let hasNonZeroAmount = false

    if (name || rawId) {
      for (const col of numericCols) {
        const rawCell = sheet[XLSX.utils.encode_cell({ r: origin.r + index, c: origin.c + col })] as XLSX.CellObject | undefined
        if (rawCell?.t === 'e' || (rawCell?.f && rawCell.v == null)) {
          const detail = String(rawCell?.w ?? rawCell?.v ?? '公式错误')
          throw new Error(
            `工资表「${sheetLabel}」第${index + 1}行（${name || rawId || '未命名'}）存在公式错误或缺少计算结果（${detail}），请先在 Excel 中修正并保存`
          )
        }
        const cellText = text(row[col])
        if (!cellText || cellText === '-' || cellText === '—') continue
        const cleaned = cellText.replace(/[,\s]/g, '')
        if (!/^-?\d+(\.\d+)?$/.test(cleaned) || !Number.isFinite(Number(cleaned))) {
          // 跳过误入表头/说明行的非人员行（既无有效证号又非合计且岗位列像表头文字）
          if (!isTotal && !isValidIdCard(rawId) && /工资|津贴|补贴|合计|保险|公积金|所得|实发|人数/.test(cellText)) {
            break
          }
          throw new Error(
            `工资表「${sheetLabel}」第${index + 1}行（${name || rawId || '未命名'}）金额内容「${cellText}」不是有效数字，请核查原始表格`
          )
        }
        if (Math.abs(Number(cleaned)) >= 0.005) hasNonZeroAmount = true
      }
    }

    if (!isTotal && name && !/^(制表|审核|复核|审批|负责人|单位|签章|日期|说明|备注)/.test(compactName)) {
      if (hasNonZeroAmount && !isValidIdCard(rawId)) {
        throw new Error(
          `工资表「${sheetLabel}」第${index + 1}行（${name}）身份证号无效或变为科学计数法（${rawId || '空'}），但该行含工资金额，请修正身份证号后再生成`
        )
      }
    }
  }
}

export async function parseSocialSecurityWorkbook(filePath: string, targetPeriod?: string): Promise<SocialSecuritySummary> {
  const workbook = await readWorkbook(filePath)
  const sheet = workbook.Sheets[workbook.SheetNames[0]]
  if (!sheet) throw new Error('社保文件没有可读取的工作表')

  const rows = sheetToAoa(sheet)
  const headerIndex = findSocialSecurityHeaderRow(rows)
  if (headerIndex < 0) throw new Error('社保文件缺少“征收品目/征收项目”或“应补（退）费额(元)”表头')

  const headers = rows[headerIndex].map((cell) => normalizeHeader(text(cell)))
  const itemIndexes = findSocialSecurityItemIndexes(headers)
  const amountIndex = findHeaderIndex(headers, [
    '应补（退）费额(元)',
    '应补(退)费额(元)',
    '应补（退）费额',
    '应补(退)费额',
    '应缴费额(元)',
    '应缴费额'
  ])
  if (itemIndexes.some((index) => index < 0) || amountIndex < 0) {
    throw new Error('社保文件缺少可识别的征收项目或金额列')
  }
  const periodStartIndex = findHeaderIndex(headers, [
    '费款所属期起',
    '费款所属期开始',
    '费款所属期起始',
    '所属期起',
    '所属期开始',
    '所属期起始'
  ])
  const periodEndIndex = findHeaderIndex(headers, [
    '费款所属期止',
    '费款所属期终',
    '费款所属期结束',
    '所属期止',
    '所属期结束'
  ])
  const periodIndex = findHeaderIndex(headers, ['费款所属期', '所属期'])
  if (periodStartIndex < 0 && periodIndex < 0) {
    throw new Error('社保文件缺少“费款所属期起/止”或“费款所属期”列')
  }
  const byItem = new Map<string, number>()
  const periods = new Map<string, PayrollPeriodRange>()
  const skippedPeriods = new Map<string, PayrollPeriodRange>()
  let rowCount = 0

  for (let index = headerIndex + 1; index < rows.length; index += 1) {
    const row = rows[index]
    const item = itemIndexes.map((itemIndex) => text(row[itemIndex])).filter(Boolean).join(' ')
    if (!item) continue
    const startVal = periodStartIndex >= 0 ? mergedCellValue(sheet, rows, index, periodStartIndex) : periodIndex >= 0 ? mergedCellValue(sheet, rows, index, periodIndex) : undefined
    const endVal = periodEndIndex >= 0 ? mergedCellValue(sheet, rows, index, periodEndIndex) : periodIndex >= 0 ? mergedCellValue(sheet, rows, index, periodIndex) : undefined
    if (targetPeriod) {
      const start = parsePeriodMonth(startVal)
      const end = parsePeriodMonth(endVal)
      if (!start || !end) throw new Error(`社保第${index + 1}行「${item}」缺少有效所属期，无法确认是否属于${targetPeriod}`)
      if (start > targetPeriod || end < targetPeriod) {
        addPeriodRange(skippedPeriods, { startValue: startVal, endValue: endVal })
        continue
      }
      if (start !== targetPeriod || end !== targetPeriod) throw new Error(`社保第${index + 1}行「${item}」跨期${start}至${end}，无法单独分离${targetPeriod}金额`)
      const amount = text(row[amountIndex]).replace(/,/g, '')
      if (!amount || !/^-?\d+(\.\d+)?$/.test(amount) || !Number.isFinite(Number(amount))) throw new Error(`社保第${index + 1}行「${item}」本期金额无效，请核实原始表格`)
    }
    addPeriodRange(periods, { startValue: startVal, endValue: endVal })
    byItem.set(item, roundMoney((byItem.get(item) ?? 0) + num(row[amountIndex])))
    rowCount += 1
  }

  return {
    byItem: Object.fromEntries(byItem),
    rowCount,
    periods: Array.from((rowCount > 0 || !targetPeriod ? periods : skippedPeriods).values())
  }
}

export async function parseTaxWorkbook(filePath: string): Promise<TaxSummary> {
  const workbook = await readWorkbook(filePath)
  const sheet = workbook.Sheets[workbook.SheetNames[0]]
  if (!sheet) throw new Error('个税文件没有可读取的工作表')

  const rows = sheetToAoa(sheet)
  const headerIndex = findHeaderRow(rows, ['姓名', '证件号码'])
  if (headerIndex < 0) throw new Error('个税文件缺少“姓名”或“证件号码”表头')

  const headers = rows[headerIndex].map((cell) => normalizeHeader(text(cell)))
  const nameIndex = headers.indexOf(normalizeHeader('姓名'))
  const idIndex = headers.indexOf(normalizeHeader('证件号码'))
  const amountIndex = findTaxAmountColumn(headers)
  const periodStartIndex = findHeaderIndex(headers, ['税款所属期起', '税款所属期开始', '税款所属期起始', '所得期间起'])
  const periodEndIndex = findHeaderIndex(headers, ['税款所属期止', '税款所属期终', '税款所属期结束', '所得期间止'])
  const periodIndex = findHeaderIndex(headers, ['税款所属期', '所得期间'])
  const taxRows: TaxPerson[] = []
  const blankTaxRows: TaxPerson[] = []
  const missingIdCards: TaxPerson[] = []
  const invalidPeriodRows: TaxPerson[] = []
  const periods = new Map<string, PayrollPeriodRange>()
  const sheetOrigin = XLSX.utils.decode_range(sheet['!ref'] ?? 'A1').s

  for (let index = headerIndex + 1; index < rows.length; index += 1) {
    const row = rows[index]
    const name = text(row[nameIndex])
    const idCard = normalizeIdCard(row[idIndex])
    const rawTaxAmount = text(row[amountIndex])
    const compactName = name.replace(/\s+/g, '')
    // 跳过完全空白行和表尾合计/小计行
    if (!name && !idCard && !rawTaxAmount) continue
    if (!idCard && /^(合计|小计|总计|汇总)/.test(compactName)) continue

    const rawCell = sheet[XLSX.utils.encode_cell({ r: sheetOrigin.r + index, c: sheetOrigin.c + amountIndex })] as XLSX.CellObject | undefined
    if (rawCell?.t === 'e' || (rawCell?.f && rawCell.v == null)) {
      const detail = String(rawCell?.w ?? rawCell?.v ?? '公式错误')
      throw new Error(`个税文件第${index + 1}行（${name || idCard || '未命名'}）税额公式错误或缺少计算结果（${detail}），已阻止报账，请在 Excel 中核查后重新保存`)
    }

    const periodStartValue = periodStartIndex >= 0
      ? mergedCellValue(sheet, rows, index, periodStartIndex)
      : periodIndex >= 0
        ? mergedCellValue(sheet, rows, index, periodIndex)
        : undefined
    const periodEndValue = periodEndIndex >= 0
      ? mergedCellValue(sheet, rows, index, periodEndIndex)
      : periodIndex >= 0
        ? mergedCellValue(sheet, rows, index, periodIndex)
        : undefined

    // 人员存在但金额为空白：不自动按 0 覆盖，也不沿用旧税额，记入 blankTaxRows 转人工核对。
    if (!rawTaxAmount) {
      if (!name && !idCard) continue
      const blankItem: TaxPerson = {
        idCard,
        name,
        taxAmount: 0,
        rowNumber: index + 1
      }
      blankTaxRows.push(blankItem)
      const hasPeriod = addPeriodRange(periods, { startValue: periodStartValue, endValue: periodEndValue })
      if (!hasPeriod && (periodStartIndex >= 0 || periodEndIndex >= 0 || periodIndex >= 0)) {
        invalidPeriodRows.push(blankItem)
      }
      continue
    }

    const cleanedAmount = rawTaxAmount.replace(/[,\s]/g, '')
    if (!/^-?\d+(\.\d+)?$/.test(cleanedAmount) || !Number.isFinite(Number(cleanedAmount)) || !Number.isSafeInteger(Math.round(Number(cleanedAmount) * 100))) {
      throw new Error(`个税文件第${index + 1}行（${name || idCard || '未命名'}）税额内容「${rawTaxAmount}」不是有效金额，已阻止报账，请核实原申报文件`)
    }
    const taxAmount = Number(cleanedAmount)
    const item = {
      idCard,
      name,
      taxAmount: roundMoney(taxAmount),
      rowNumber: index + 1
    }
    taxRows.push(item)
    if (!item.idCard) missingIdCards.push(item)
    const hasPeriod = addPeriodRange(periods, {
      startValue: periodStartValue,
      endValue: periodEndValue
    })
    if (!hasPeriod) invalidPeriodRows.push(item)
  }

  return {
    totalTax: roundMoney(taxRows.reduce((sum, row) => sum + row.taxAmount, 0)),
    rows: taxRows,
    blankTaxRows,
    missingIdCards,
    invalidPeriodRows,
    periods: Array.from(periods.values())
  }
}

function parseActiveSummary(rows: CellValue[][]): Record<string, number> {
  const totalRow = findTotalRow(rows, 4)
  if (!totalRow) throw new Error('公办在职表未找到“合计”行')

  const result: Record<string, number> = {}
  activeSalaryFields.forEach((field, offset) => {
    result[field] = num(totalRow[5 + offset])
  })
  result['人数'] = num(totalRow[0])
  return result
}

function parseSurvivorSummary(rows: CellValue[][]): Record<string, number> {
  const totalRow = findTotalRow(rows, 4)
  if (!totalRow) throw new Error('遗补表未找到“合计”行')
  return {
    人数: num(totalRow[16]) || num(totalRow[0]),
    遗属补助: num(totalRow[17]),
    补发数: num(totalRow[18]),
    合计: num(totalRow[28])
  }
}

function parseActivePeople(rows: CellValue[][]): PayrollPerson[] {
  return rows
    .map((row, index) => ({ row, index }))
    .filter(({ row }) => text(row[4]) && !text(row[4]).includes('合计') && isValidIdCard(row[2]))
    .map(({ row, index }) => ({
      idCard: normalizeIdCard(row[2]),
      name: text(row[4]),
      account: text(row[3]),
      rowNumber: index + 1,
      values: {
        序号: num(row[0]),
        岗位工资: num(row[5]),
        薪级工资: num(row[6]),
        岗位津贴: num(row[10]),
        生活补贴: num(row[11]),
        基本补发: num(row[7]),
        绩效补发: num(row[12]),
        基础性绩效工资: num(row[13]),
        '教（工）龄补贴': num(row[9]),
        乡镇补贴: num(row[14]),
        农村教师补贴: num(row[14]),
        住房补贴: num(row[16]),
        边远补贴: num(row[15]),
        边远乡镇补贴: num(row[15]),
        其他一: roundMoney(num(row[14]) + num(row[15])),
        交通费: num(row[17]),
        应发工资: num(row[18]),
        养老保险缴费: num(row[19]),
        职业年金缴费: num(row[20]),
        医疗保险: num(row[21]),
        失业保险: num(row[22]),
        公积金: num(row[23]),
        当月个人所得税: num(row[24]),
        代扣合计: num(row[27]),
        实发合计: num(row[28])
      }
    }))
}

function parseSurvivorPeople(rows: CellValue[][]): PayrollPerson[] {
  return rows
    .map((row, index) => ({ row, index }))
    .filter(({ row }) => text(row[4]) && !text(row[4]).includes('合计') && isValidIdCard(row[2]))
    .map(({ row, index }) => ({
      idCard: normalizeIdCard(row[2]),
      name: text(row[4]),
      account: text(row[3]),
      rowNumber: index + 1,
      values: {
        人数: num(row[16]),
        遗属补助: num(row[17]),
        补发数: num(row[18]),
        应发工资小计: num(row[28]),
        实发合计: num(row[28])
      }
    }))
}

function findTaxAmountColumn(headers: string[]): number {
  const candidates = [
    '应补（退）税额',
    '应补(退)税额',
    '本期应补（退）税额',
    '本期应补(退)税额'
  ].map(normalizeHeader)
  const matched = headers.findIndex((header) => candidates.includes(header))
  if (matched >= 0) return matched

  throw new Error('个税文件缺少“应补(退)税额”列')
}

function addPeriodRange(
  ranges: Map<string, PayrollPeriodRange>,
  values: { startValue: CellValue; endValue: CellValue }
): boolean {
  const startMonth = parsePeriodMonth(values.startValue)
  const endMonth = parsePeriodMonth(values.endValue)
  const start = startMonth ?? endMonth
  const end = endMonth ?? startMonth
  if (!start || !end) return false
  const key = `${start}|${end}`
  const current = ranges.get(key)
  if (current) {
    current.rowCount += 1
  } else {
    ranges.set(key, { startMonth: start, endMonth: end, rowCount: 1 })
  }
  return true
}

function mergedCellValue(
  sheet: XLSX.WorkSheet,
  rows: CellValue[][],
  rowIndex: number,
  columnIndex: number
): CellValue {
  const direct = rows[rowIndex]?.[columnIndex]
  if (text(direct)) return direct
  const merged = (sheet['!merges'] ?? []).find((range) =>
    rowIndex >= range.s.r && rowIndex <= range.e.r &&
    columnIndex >= range.s.c && columnIndex <= range.e.c
  )
  return merged ? rows[merged.s.r]?.[merged.s.c] : direct
}

function parsePeriodMonth(value: CellValue): string | undefined {
  if (value instanceof Date && Number.isFinite(value.getTime())) {
    return formatMonthKey(value.getFullYear(), value.getMonth() + 1)
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    const parsed = XLSX.SSF.parse_date_code(value)
    if (parsed) return formatMonthKey(parsed.y, parsed.m)
  }
  const raw = text(value)
  if (!raw) return undefined
  const chinese = raw.match(/(\d{4})\s*年\s*(\d{1,2})\s*月/)
  if (chinese) return formatMonthKey(Number(chinese[1]), Number(chinese[2]))
  const separated = raw.match(/(\d{4})[-/.](\d{1,2})(?:[-/.]\d{1,2})?/)
  if (separated) return formatMonthKey(Number(separated[1]), Number(separated[2]))
  const compact = raw.replace(/\D/g, '').match(/^(\d{4})(\d{2})(?:\d{2})?$/)
  if (compact) return formatMonthKey(Number(compact[1]), Number(compact[2]))
  return undefined
}

function formatMonthKey(year: number, month: number): string | undefined {
  if (!Number.isInteger(year) || !Number.isInteger(month) || year < 1900 || month < 1 || month > 12) {
    return undefined
  }
  return `${year}-${String(month).padStart(2, '0')}`
}

function findSocialSecurityHeaderRow(rows: CellValue[][]): number {
  const itemCandidates = [
    '征收品目',
    '征收项目',
    '征收品目名称',
    '征收项目名称',
    '征收子目',
    '征收子目名称'
  ].map(normalizeHeader)
  const amountCandidates = [
    '应补（退）费额(元)',
    '应补(退)费额(元)',
    '应补（退）费额',
    '应补(退)费额',
    '应缴费额(元)',
    '应缴费额'
  ].map(normalizeHeader)
  return rows.findIndex((row) => {
    const normalized = row.map((cell) => normalizeHeader(text(cell)))
    return normalized.some((header) => itemCandidates.includes(header)) &&
      normalized.some((header) => amountCandidates.includes(header))
  })
}

function findSocialSecurityItemIndexes(headers: string[]): number[] {
  const indexes = [
    findHeaderIndex(headers, ['征收品目', '征收品目名称']),
    findHeaderIndex(headers, ['征收项目', '征收项目名称', '征收子目', '征收子目名称'])
  ].filter((index, position, values) => index >= 0 && values.indexOf(index) === position)
  return indexes.length ? indexes : [findHeaderIndex(headers, ['征收品目', '征收项目'])]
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

function findTotalRow(rows: CellValue[][], nameColumnIndex: number): CellValue[] | undefined {
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    if (text(rows[index][nameColumnIndex]).replace(/\s+/g, '').includes('合计')) {
      return rows[index]
    }
  }
  return undefined
}

async function readWorkbook(filePath: string): Promise<XLSX.WorkBook> {
  return (await readExternalWorkbook(filePath, { cellDates: false, type: 'buffer' }))
}

function sheetToAoa(sheet: XLSX.WorkSheet): CellValue[][] {
  return XLSX.utils.sheet_to_json<CellValue[]>(sheet, {
    header: 1,
    defval: null,
    raw: false
  })
}
