import type {
  BudgetFieldExpression,
  BudgetPersonCategory,
  BudgetPersonnelDifferenceItem,
  BudgetPersonnelPreviewResult,
  BudgetPersonnelRulesConfig,
  BudgetPersonnelSheetStats
} from './budgetPersonnelTypes'

export interface SheetMergeRange {
  startRow: number
  endRow: number
  startCol: number
  endCol: number
}

/** 1-based 行列坐标的通用二维表格输入（与 Excel 行列号保持一致，便于写回定位）。 */
export interface RawGridSheet {
  name: string
  /** 0-based 二维数组，rows[r - 1][c - 1] 对应 Excel 第 r 行第 c 列 */
  rows: unknown[][]
  merges?: SheetMergeRange[]
}

export interface NormalizedSalaryRecord {
  idCard: string
  name: string
  /** 若明确来自系统三张表或已知类别，可直接指定；否则按 V17 工资条规则自动推断 */
  explicitCategory?: BudgetPersonCategory
  /** 按规范化表头名存储的字段值（数字或字符串） */
  fields: Record<string, unknown>
}

export interface CellWriteInstruction {
  row: number
  col: number
  value: string | number
  asText?: boolean
}

export interface CellHighlightInstruction {
  row: number
  col: number
}

export interface NewRowInstruction {
  row: number
  formatSourceRow: number | null
  cells: CellWriteInstruction[]
  highlights: CellHighlightInstruction[]
}

export interface BudgetSheetMutationPlan {
  category: BudgetPersonCategory
  sheetName: string
  headerRow: number
  /** 需要删除的原“合计”行号（1-based，按降序排列） */
  deletedTotalRows: number[]
  /** 删完合计行之后，追加的新增行列表（行号为删完合计行后的 1-based 行号） */
  appendedRows: NewRowInstruction[]
  /** 删完合计行之后，原地更新的单元格列表（行号为删完合计行后的 1-based 行号） */
  cellUpdates: CellWriteInstruction[]
}

export interface BudgetReconcileEngineInput {
  budgetSheets: RawGridSheet[]
  personnelSheet: RawGridSheet
  salaryRecords: NormalizedSalaryRecord[]
  salarySourceLabel: string
  periodDigits: string
  fiscalEffectiveDigits: string
  rules: BudgetPersonnelRulesConfig
}

export interface BudgetReconcileEngineOutput extends BudgetPersonnelPreviewResult {
  mutations: BudgetSheetMutationPlan[]
}

// ============================ 规范化工具 ============================

export function plainText(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (value instanceof Date) {
    const y = value.getFullYear()
    const m = String(value.getMonth() + 1).padStart(2, '0')
    const d = String(value.getDate()).padStart(2, '0')
    return `${y}${m}${d}`
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return ''
    if (Number.isInteger(value) && Math.abs(value) < 1e18) {
      return value.toFixed(0)
    }
    return String(value)
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>
    if ('result' in record && record.result !== undefined) return plainText(record.result)
    if ('text' in record && typeof record.text === 'string') return record.text
    if ('richText' in record && Array.isArray(record.richText)) {
      return record.richText.map((part) => (part && typeof part === 'object' ? String((part as { text?: unknown }).text ?? '') : '')).join('')
    }
  }
  return String(value)
}

export function normalizeHeader(value: unknown): string {
  return plainText(value).replace(/[* \t\r\n\u3000]/g, '').trim()
}

export function normalizeId(value: unknown): string {
  return plainText(value).replace(/[\s-]/g, '').trim().toUpperCase()
}

export function normalizeName(value: unknown): string {
  return plainText(value).replace(/\s+/g, '').trim()
}

export function digitsOnly(value: unknown): string {
  return plainText(value).replace(/\D/g, '')
}

export function numberValue(value: unknown): number {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0
  const cleaned = plainText(value).replace(/,/g, '').trim()
  if (!cleaned) return 0
  const parsed = Number(cleaned)
  return Number.isFinite(parsed) ? parsed : 0
}

export function formatMoneyText(value: number): string {
  const rounded = Math.round((Number.isFinite(value) ? value : 0) * 100) / 100
  const fixed = rounded.toFixed(2)
  const [intPart, decPart] = fixed.split('.')
  const withCommas = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return `${withCommas}.${decPart}`
}

export function parsePeriodValue(value: unknown): string {
  if (value === null || value === undefined || value === '') return ''
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return `${value.getFullYear()}${String(value.getMonth() + 1).padStart(2, '0')}`
  }

  const digits = digitsOnly(value)
  if (digits.length >= 6) {
    const yearPart = Number(digits.slice(0, 4))
    const monthPart = Number(digits.slice(4, 6))
    if (yearPart >= 1900 && yearPart <= 2200 && monthPart >= 1 && monthPart <= 12) {
      return `${yearPart}${String(monthPart).padStart(2, '0')}`
    }
  } else if (digits.length === 5) {
    const yearPart = Number(digits.slice(0, 4))
    const monthPart = Number(digits.slice(4, 5))
    if (yearPart >= 1900 && yearPart <= 2200 && monthPart >= 1 && monthPart <= 9) {
      return `${yearPart}0${monthPart}`
    }
  }

  if (typeof value === 'number' && value >= 20000 && value <= 60000) {
    const epoch = Date.UTC(1899, 11, 30)
    const date = new Date(epoch + Math.round(value) * 86400000)
    return `${date.getUTCFullYear()}${String(date.getUTCMonth() + 1).padStart(2, '0')}`
  }

  if (digits.length >= 1 && digits.length <= 2) {
    const monthPart = Number(digits)
    if (monthPart >= 1 && monthPart <= 12) {
      return String(monthPart).padStart(2, '0')
    }
  }
  return ''
}

export function monthMatches(value: unknown, selectedPeriod: string): boolean {
  const parsed = parsePeriodValue(value)
  const selected = parsePeriodValue(selectedPeriod)
  if (selected.length !== 6) return false
  if (parsed.length === 6) return parsed === selected
  if (parsed.length === 2) return parsed === selected.slice(4, 6)
  return false
}

export function genderFromIdCard(idCard: string): string {
  const idKey = normalizeId(idCard)
  if (idKey.length !== 18) return ''
  const digit = Number(idKey[16])
  if (!Number.isInteger(digit)) return ''
  return digit % 2 === 1 ? '男' : '女'
}

export function birthDateFromIdCard(idCard: string): string {
  const idKey = normalizeId(idCard)
  if (idKey.length !== 18) return ''
  const birth = idKey.slice(6, 14)
  return /^\d{8}$/.test(birth) ? birth : ''
}

export function computeRentSubsidy(housing: number, pension: number, rate: number, roundUpToYuan: boolean): number {
  const raw = Math.round((housing + pension) * rate * 100) / 100
  return roundUpToYuan ? Math.ceil(raw) : raw
}

// ============================ 多层表头识别 ============================

export interface DetectedHeader {
  headerRow: number
  depth: number
  columnMap: Map<string, number>
  lastColumn: number
}

function headerDepthFromMerges(merges: SheetMergeRange[] | undefined, headerRow: number): number {
  if (!merges || merges.length === 0) return 1
  let depth = 1
  for (const merge of merges) {
    if (merge.startRow <= headerRow && merge.endRow >= headerRow) {
      const span = merge.endRow - headerRow + 1
      if (span > depth) depth = span
      if (merge.endCol > merge.startCol && depth < 2) depth = 2
    }
  }
  return Math.min(depth, 8)
}

export function detectSheetHeader(sheet: RawGridSheet, requiredHeaders: string[]): DetectedHeader | null {
  const rowCount = sheet.rows.length
  const normalizedRequired = requiredHeaders.map(normalizeHeader).filter(Boolean)
  const limit = Math.min(rowCount, 30)

  for (let r = 1; r <= limit; r++) {
    const rowValues = sheet.rows[r - 1] ?? []
    const names = new Set<string>()
    for (const cell of rowValues) {
      const h = normalizeHeader(cell)
      if (h) names.add(h)
    }
    if (!names.has('姓名') || !names.has('证件号码')) continue

    const structuralDepth = Math.max(1, headerDepthFromMerges(sheet.merges, r))
    const maxDepth = Math.min(8, rowCount - r + 1)

    for (let d = 2; d <= Math.min(structuralDepth, maxDepth); d++) {
      for (const cell of sheet.rows[r + d - 2] ?? []) {
        const h = normalizeHeader(cell)
        if (h) names.add(h)
      }
    }
    if (normalizedRequired.every((req) => names.has(req))) {
      const depth = Math.min(structuralDepth, maxDepth)
      return buildDetectedHeader(sheet, r, depth)
    }

    for (let d = structuralDepth + 1; d <= maxDepth; d++) {
      for (const cell of sheet.rows[r + d - 2] ?? []) {
        const h = normalizeHeader(cell)
        if (h) names.add(h)
      }
      if (normalizedRequired.every((req) => names.has(req))) {
        return buildDetectedHeader(sheet, r, d)
      }
    }
  }
  return null
}

function buildDetectedHeader(sheet: RawGridSheet, headerRow: number, depth: number): DetectedHeader {
  let lastColumn = 1
  for (let d = 0; d < depth; d++) {
    const row = sheet.rows[headerRow + d - 1] ?? []
    for (let c = row.length; c >= 1; c--) {
      if (normalizeHeader(row[c - 1])) {
        if (c > lastColumn) lastColumn = c
        break
      }
    }
  }
  const columnMap = new Map<string, number>()
  for (let c = 1; c <= lastColumn; c++) {
    let deepestName = ''
    for (let d = 0; d < depth; d++) {
      const candidate = normalizeHeader(sheet.rows[headerRow + d - 1]?.[c - 1])
      if (candidate) deepestName = candidate
    }
    if (deepestName && !columnMap.has(deepestName)) {
      columnMap.set(deepestName, c)
    }
  }
  return { headerRow, depth, columnMap, lastColumn }
}

/** 从原始工资条工作表（可能含多段表头）提取指定月份的 NormalizedSalaryRecord[] */
export function extractSalaryRecordsFromGridSheet(
  sheet: RawGridSheet,
  selectedPeriod: string
): NormalizedSalaryRecord[] {
  const results: NormalizedSalaryRecord[] = []
  let currentHeaderMap: Map<string, number> | null = null

  for (let r = 1; r <= sheet.rows.length; r++) {
    const row = sheet.rows[r - 1] ?? []
    const maybeHeader = tryBuildSalaryHeaderMap(row)
    if (maybeHeader) {
      currentHeaderMap = maybeHeader
      continue
    }
    if (!currentHeaderMap) continue
    const monthCol = currentHeaderMap.get('月份')
    const idCol = currentHeaderMap.get('证件号码')
    const nameCol = currentHeaderMap.get('姓名')
    if (!monthCol || !idCol || !nameCol) continue
    if (!monthMatches(row[monthCol - 1], selectedPeriod)) continue

    const idCard = plainText(row[idCol - 1]).trim()
    const name = plainText(row[nameCol - 1]).trim()
    if (!normalizeId(idCard) && !normalizeName(name)) continue

    const fields: Record<string, unknown> = {}
    for (const [headerName, col] of currentHeaderMap.entries()) {
      fields[headerName] = row[col - 1]
    }
    results.push({ idCard, name, fields })
  }
  return results
}

function tryBuildSalaryHeaderMap(row: unknown[]): Map<string, number> | null {
  let hasMonth = false
  let hasName = false
  let hasId = false
  for (const cell of row) {
    const h = normalizeHeader(cell)
    if (h === '月份') hasMonth = true
    else if (h === '姓名') hasName = true
    else if (h === '证件号码') hasId = true
    if (hasMonth && hasName && hasId) break
  }
  if (!hasMonth || !hasName || !hasId) return null
  const map = new Map<string, number>()
  for (let c = 1; c <= row.length; c++) {
    const h = normalizeHeader(row[c - 1])
    if (h && !map.has(h)) map.set(h, c)
  }
  return map
}

// ============================ 工资索引 ============================

interface IndexedSalaryRecord {
  index: number
  idKey: string
  rawId: string
  nameKey: string
  rawName: string
  score: number
  targetType: BudgetPersonCategory | ''
  record: NormalizedSalaryRecord
}

function salaryFieldNumber(record: NormalizedSalaryRecord, headerName: string): number {
  const key = normalizeHeader(headerName)
  return numberValue(record.fields[key])
}

function salaryFieldText(record: NormalizedSalaryRecord, headerName: string): string {
  const key = normalizeHeader(headerName)
  return plainText(record.fields[key]).trim()
}

function salaryHasField(record: NormalizedSalaryRecord, headerName: string): boolean {
  const key = normalizeHeader(headerName)
  return Object.prototype.hasOwnProperty.call(record.fields, key)
}

function computeSalaryScore(record: NormalizedSalaryRecord): number {
  let score = salaryFieldNumber(record, '应发工资')
  if (score === 0) score = salaryFieldNumber(record, '实发合计')
  if (score === 0) score = salaryFieldNumber(record, '应发工资小计')
  if (score === 0) score = salaryFieldNumber(record, '岗位工资') + salaryFieldNumber(record, '薪级工资')
  return score
}

function resolveSalaryTargetType(
  record: NormalizedSalaryRecord,
  rules: BudgetPersonnelRulesConfig
): BudgetPersonCategory | '' {
  if (record.explicitCategory) return record.explicitCategory

  const sc = rules.salaryColumns
  if (sc.activeMarkerHeaders.some((h) => salaryHasField(record, h))) {
    return '在职'
  }
  const noteText = sc.noteHeaders.map((h) => salaryFieldText(record, h)).join('')
  if (sc.survivorNoteKeywords.some((kw) => kw && noteText.includes(kw))) return '遗属'
  if (sc.retiredNoteKeywords.some((kw) => kw && noteText.includes(kw))) return '退休'

  const otherOne = salaryFieldNumber(record, sc.otherAllowanceHeader)
  const housing = salaryFieldNumber(record, sc.housingHeader)
  if (Math.abs(otherOne) >= 0.005 && Math.abs(housing) < 0.005) return '遗属'
  if (Math.abs(housing) >= 0.005 && Math.abs(otherOne) < 0.005) return '退休'
  return ''
}

interface SalaryIndex {
  records: IndexedSalaryRecord[]
  byId: Map<string, IndexedSalaryRecord>
  /** 若同名对应不同身份证，值为 null（表示姓名不唯一） */
  byName: Map<string, IndexedSalaryRecord | null>
}

function buildSalaryIndex(
  salaryRecords: NormalizedSalaryRecord[],
  rules: BudgetPersonnelRulesConfig
): SalaryIndex {
  const records: IndexedSalaryRecord[] = []
  const byId = new Map<string, IndexedSalaryRecord>()
  const byName = new Map<string, IndexedSalaryRecord | null>()

  salaryRecords.forEach((raw, idx) => {
    const normalizedFields: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(raw.fields)) {
      const nk = normalizeHeader(k)
      if (nk && !(nk in normalizedFields)) normalizedFields[nk] = v
    }
    const normalizedRecord: NormalizedSalaryRecord = { ...raw, fields: normalizedFields }
    const idKey = normalizeId(raw.idCard)
    const nameKey = normalizeName(raw.name)
    if (!idKey && !nameKey) return

    const item: IndexedSalaryRecord = {
      index: idx,
      idKey,
      rawId: plainText(raw.idCard).trim(),
      nameKey,
      rawName: plainText(raw.name).trim(),
      score: computeSalaryScore(normalizedRecord),
      targetType: resolveSalaryTargetType(normalizedRecord, rules),
      record: normalizedRecord
    }
    records.push(item)

    if (idKey) {
      const existing = byId.get(idKey)
      if (!existing || item.score > existing.score) {
        byId.set(idKey, item)
      }
    }
    if (nameKey) {
      if (!byName.has(nameKey)) {
        byName.set(nameKey, item)
      } else {
        const existing = byName.get(nameKey)
        if (existing) {
          if (existing.idKey !== idKey) {
            byName.set(nameKey, null)
          } else if (item.score > existing.score) {
            byName.set(nameKey, item)
          }
        }
      }
    }
  })

  return { records, byId, byName }
}

type MatchMode = '' | 'id' | 'name' | 'conflict'

function matchSalaryRecord(
  salaryIndex: SalaryIndex,
  idCard: string,
  personName: string,
  acceptNameMatchWhenIdDiffers: boolean
): { matched: IndexedSalaryRecord | null; mode: MatchMode } {
  const idKey = normalizeId(idCard)
  const nameKey = normalizeName(personName)
  if (idKey) {
    const byId = salaryIndex.byId.get(idKey)
    if (byId) return { matched: byId, mode: 'id' }
  }
  if (!nameKey) return { matched: null, mode: '' }
  const byName = salaryIndex.byName.get(nameKey)
  if (!byName) return { matched: null, mode: '' }
  if (idKey && byName.idKey && idKey !== byName.idKey) {
    return { matched: byName, mode: acceptNameMatchWhenIdDiffers ? 'name' : 'conflict' }
  }
  return { matched: byName, mode: 'name' }
}

// ============================ 人员明细索引 ============================

export interface PensionIndex {
  mode: 'new' | 'legacy'
  latestPeriod: string
  pensionById: Map<string, number>
  duplicateCountById: Map<string, number>
}

export function buildPensionIndex(
  sheet: RawGridSheet,
  rules: BudgetPersonnelRulesConfig
): PensionIndex {
  const pd = rules.personnelDetail
  let mode: 'new' | 'legacy' = 'new'
  let detected = detectSheetHeader(sheet, pd.newModeRequiredHeaders)
  if (!detected) {
    mode = 'legacy'
    detected = detectSheetHeader(sheet, pd.legacyModeRequiredHeaders)
  }
  if (!detected) {
    throw new Error(
      `人员明细导出表头未识别。新版需包含「${pd.newModeRequiredHeaders.join('、')}」，旧版需包含「${pd.legacyModeRequiredHeaders.join('、')}」。`
    )
  }

  const idCol = detected.columnMap.get(normalizeHeader('证件号码')) ?? 0
  const periodCol =
    detected.columnMap.get(normalizeHeader(mode === 'new' ? pd.newModePeriodHeader : pd.legacyModePeriodHeader)) ?? 0
  const amountCol =
    detected.columnMap.get(normalizeHeader(mode === 'new' ? pd.newModeAmountHeader : pd.legacyModeAmountHeader)) ?? 0
  const categoryCol =
    mode === 'legacy' ? (detected.columnMap.get(normalizeHeader(pd.legacyModeCategoryHeader)) ?? 0) : 0

  let latestPeriod = ''
  for (let r = detected.headerRow + detected.depth; r <= sheet.rows.length; r++) {
    const row = sheet.rows[r - 1] ?? []
    const p = parsePeriodValue(row[periodCol - 1])
    if (p.length === 6 && (!latestPeriod || p > latestPeriod)) {
      latestPeriod = p
    }
  }
  if (!latestPeriod) {
    throw new Error('人员明细导出中未找到有效的费款所属期（6位年月）。')
  }

  const countById = new Map<string, number>()
  const amountById = new Map<string, number>()

  for (let r = detected.headerRow + detected.depth; r <= sheet.rows.length; r++) {
    const row = sheet.rows[r - 1] ?? []
    const p = parsePeriodValue(row[periodCol - 1])
    if (p !== latestPeriod) continue

    let includeRow = mode === 'new'
    if (!includeRow && categoryCol > 0) {
      const catText = plainText(row[categoryCol - 1])
      if (catText.includes(pd.legacyModeCategoryKeyword)) includeRow = true
    }
    if (!includeRow) continue

    const idKey = normalizeId(row[idCol - 1])
    if (!idKey) continue
    const amount = numberValue(row[amountCol - 1])
    if (countById.has(idKey)) {
      countById.set(idKey, (countById.get(idKey) ?? 0) + 1)
    } else {
      countById.set(idKey, 1)
      amountById.set(idKey, amount)
    }
  }

  const pensionById = new Map<string, number>()
  const duplicateCountById = new Map<string, number>()
  for (const [idKey, count] of countById.entries()) {
    if (count === 1) {
      pensionById.set(idKey, amountById.get(idKey) ?? 0)
    } else {
      duplicateCountById.set(idKey, count)
    }
  }

  return { mode, latestPeriod, pensionById, duplicateCountById }
}

// ============================ 预算表核心核对 ============================

interface WorkingBudgetRow {
  /** 删完合计行后的 1-based Excel 行号 */
  row: number
  idKey: string
  nameKey: string
  isNew: boolean
  /** 内存快照（按规范化列名）用于新增跨表复制等读取 */
  valuesByHeader: Map<string, unknown>
}

interface WorkingBudgetSheet {
  category: BudgetPersonCategory
  sheetName: string
  header: DetectedHeader
  deletedTotalRows: number[]
  rows: WorkingBudgetRow[]
  byId: Map<string, WorkingBudgetRow>
  /** 若同名多人，值为 null */
  byName: Map<string, WorkingBudgetRow | null>
  lastRow: number
  maxSeq: number
  maxPersonNo: number
  appendedRows: NewRowInstruction[]
  cellUpdates: Map<string, CellWriteInstruction>
  updatedCount: number
  addedCount: number
  adjustedCount: number
  deletedCount: number
  manualCount: number
}

function targetTypeLabel(cat: BudgetPersonCategory | ''): string {
  if (cat === '在职') return '预算在职'
  if (cat === '退休') return '预算退休'
  if (cat === '遗属') return '预算其他'
  return '待人工判断'
}

function buildWorkingBudgetSheet(
  rawSheet: RawGridSheet,
  category: BudgetPersonCategory,
  rules: BudgetPersonnelRulesConfig,
  globalBudgetIds: Map<string, BudgetPersonCategory>,
  globalBudgetIdByName: Map<string, string>
): WorkingBudgetSheet {
  const sheetRule = rules.sheets[category]
  const header = detectSheetHeader(rawSheet, sheetRule.requiredHeaders)
  if (!header) {
    throw new Error(`预算工作表「${rawSheet.name}」表头未识别，请确认是否为原始财政模板。`)
  }
  if (!header.columnMap.has('财政生效年月') || !header.columnMap.has('变动类型')) {
    throw new Error(`预算工作表「${rawSheet.name}」未找到「财政生效年月」或「变动类型」列，请检查表头。`)
  }

  const deletedTotalRows: number[] = []
  const keptRows: Array<{ originalRow: number; values: unknown[] }> = []
  const dataStartRow = header.headerRow + header.depth

  for (let r = 1; r <= rawSheet.rows.length; r++) {
    const rowValues = rawSheet.rows[r - 1] ?? []
    let isTotalRow = false
    if (rules.options.removeTotalRows && r >= dataStartRow) {
      for (let c = 0; c < Math.min(rowValues.length, 5); c++) {
        if (normalizeHeader(rowValues[c]) === '合计') {
          isTotalRow = true
          break
        }
      }
    }
    if (isTotalRow) {
      deletedTotalRows.push(r)
    } else {
      keptRows.push({ originalRow: r, values: rowValues })
    }
  }
  deletedTotalRows.sort((a, b) => b - a)

  const idCol = header.columnMap.get('证件号码') ?? 0
  const nameCol = header.columnMap.get('姓名') ?? 0
  const seqCol = header.columnMap.get('序号') ?? 0
  const personNoCol = header.columnMap.get('人员序号') ?? 0

  const rows: WorkingBudgetRow[] = []
  const byId = new Map<string, WorkingBudgetRow>()
  const byName = new Map<string, WorkingBudgetRow | null>()
  let lastRow = header.headerRow + header.depth - 1
  let maxSeq = 0
  let maxPersonNo = 0

  for (let idx = 0; idx < keptRows.length; idx++) {
    const excelRow = idx + 1
    if (excelRow < dataStartRow) continue
    const rowValues = keptRows[idx].values
    const rawName = plainText(rowValues[nameCol - 1])
    const rawId = plainText(rowValues[idCol - 1])
    const idKey = normalizeId(rawId)
    const nameKey = normalizeName(rawName)

    if (idKey && nameKey && normalizeHeader(rawName) !== '姓名' && normalizeHeader(rawId) !== '证件号码') {
      const valuesByHeader = new Map<string, unknown>()
      for (const [h, col] of header.columnMap.entries()) {
        valuesByHeader.set(h, rowValues[col - 1])
      }
      const workRow: WorkingBudgetRow = { row: excelRow, idKey, nameKey, isNew: false, valuesByHeader }
      rows.push(workRow)
      if (!byId.has(idKey)) byId.set(idKey, workRow)
      if (byName.has(nameKey)) {
        byName.set(nameKey, null)
      } else {
        byName.set(nameKey, workRow)
      }
      if (excelRow > lastRow) lastRow = excelRow
      if (!globalBudgetIds.has(idKey)) globalBudgetIds.set(idKey, category)
      if (globalBudgetIdByName.has(nameKey)) {
        if (globalBudgetIdByName.get(nameKey) !== idKey) globalBudgetIdByName.set(nameKey, '')
      } else {
        globalBudgetIdByName.set(nameKey, idKey)
      }
    }

    if (seqCol > 0) {
      const d = digitsOnly(rowValues[seqCol - 1])
      if (d.length > 0 && d.length <= 9) {
        const n = Number(d)
        if (n > maxSeq) maxSeq = n
      }
    }
    if (personNoCol > 0) {
      const d = digitsOnly(rowValues[personNoCol - 1])
      if (d.length > 0 && d.length <= 9) {
        const n = Number(d)
        if (n > maxPersonNo) maxPersonNo = n
      }
    }
  }

  return {
    category,
    sheetName: rawSheet.name,
    header,
    deletedTotalRows,
    rows,
    byId,
    byName,
    lastRow,
    maxSeq,
    maxPersonNo,
    appendedRows: [],
    cellUpdates: new Map(),
    updatedCount: 0,
    addedCount: 0,
    adjustedCount: 0,
    deletedCount: 0,
    manualCount: 0
  }
}

function matchBudgetRow(
  ws: WorkingBudgetSheet,
  idCard: string,
  personName: string,
  acceptNameMatchWhenIdDiffers: boolean
): { matched: WorkingBudgetRow | null; mode: MatchMode } {
  const idKey = normalizeId(idCard)
  const nameKey = normalizeName(personName)
  if (idKey) {
    const byId = ws.byId.get(idKey)
    if (byId) return { matched: byId, mode: 'id' }
  }
  if (!nameKey) return { matched: null, mode: '' }
  const byName = ws.byName.get(nameKey)
  if (!byName) return { matched: null, mode: '' }
  if (idKey && byName.idKey && idKey !== byName.idKey) {
    return { matched: byName, mode: acceptNameMatchWhenIdDiffers ? 'name' : 'conflict' }
  }
  return { matched: byName, mode: 'name' }
}

function writeCellToWorkingSheet(
  ws: WorkingBudgetSheet,
  workRow: WorkingBudgetRow,
  headerName: string,
  value: string | number,
  asText = false
): void {
  const key = normalizeHeader(headerName)
  const col = ws.header.columnMap.get(key)
  if (!col) return
  workRow.valuesByHeader.set(key, value)
  if (workRow.isNew) {
    const instruction = ws.appendedRows.find((item) => item.row === workRow.row)
    if (instruction) {
      const existing = instruction.cells.find((c) => c.col === col)
      if (existing) {
        existing.value = value
        existing.asText = asText
      } else {
        instruction.cells.push({ row: workRow.row, col, value, asText })
      }
      return
    }
  }
  ws.cellUpdates.set(`${workRow.row}|${col}`, { row: workRow.row, col, value, asText })
}

function writeMoneyCell(
  ws: WorkingBudgetSheet,
  workRow: WorkingBudgetRow,
  headerName: string,
  amount: number,
  formatMoneyAsText: boolean
): void {
  if (formatMoneyAsText) {
    writeCellToWorkingSheet(ws, workRow, headerName, formatMoneyText(amount), true)
  } else {
    writeCellToWorkingSheet(ws, workRow, headerName, Math.round(amount * 100) / 100, false)
  }
}

function evaluateExpression(
  expr: BudgetFieldExpression,
  salaryRecord: NormalizedSalaryRecord,
  pensionValue: number | undefined,
  rules: BudgetPersonnelRulesConfig
): number | undefined {
  switch (expr.kind) {
    case 'constant':
      return expr.value
    case 'salaryField':
      return salaryFieldNumber(salaryRecord, expr.field)
    case 'salarySum':
      return expr.fields.reduce((sum, field) => sum + salaryFieldNumber(salaryRecord, field), 0)
    case 'salaryMultiply':
      return salaryFieldNumber(salaryRecord, expr.field) * expr.factor
    case 'pension':
      return pensionValue
    case 'rentSubsidy': {
      if (pensionValue === undefined) return undefined
      const housing = salaryFieldNumber(salaryRecord, rules.salaryColumns.housingHeader)
      return computeRentSubsidy(
        housing,
        pensionValue,
        rules.options.rentSubsidyRate,
        rules.options.roundRentSubsidyUpToYuan
      )
    }
  }
}

export function runBudgetPersonnelReconcile(input: BudgetReconcileEngineInput): BudgetReconcileEngineOutput {
  const { rules, periodDigits, fiscalEffectiveDigits, salarySourceLabel } = input
  if (!/^\d{6}$/.test(periodDigits)) {
    throw new Error(`工资期间格式不正确：${periodDigits}（应为 6 位年月，如 202609）`)
  }
  if (!/^\d{6}$/.test(fiscalEffectiveDigits)) {
    throw new Error(`财政生效年月格式不正确：${fiscalEffectiveDigits}（应为 6 位年月，如 202701）`)
  }
  if (!input.salaryRecords.length) {
    throw new Error(`所选工资来源（${salarySourceLabel}）中未找到任何工资记录。`)
  }

  const salaryIndex = buildSalaryIndex(input.salaryRecords, rules)
  if (!salaryIndex.records.length) {
    throw new Error(`所选工资来源（${salarySourceLabel}）中未找到有效姓名或证件号码的记录。`)
  }
  const pensionIndex = buildPensionIndex(input.personnelSheet, rules)

  const categories: BudgetPersonCategory[] = ['在职', '退休', '遗属']
  const workingSheets = new Map<BudgetPersonCategory, WorkingBudgetSheet>()
  const globalBudgetIds = new Map<string, BudgetPersonCategory>()
  const globalBudgetIdByName = new Map<string, string>()

  for (const cat of categories) {
    const expectedName = rules.sheets[cat].sheetName
    const rawSheet = input.budgetSheets.find((s) => s.name === expectedName)
    if (rawSheet) {
      workingSheets.set(cat, buildWorkingBudgetSheet(rawSheet, cat, rules, globalBudgetIds, globalBudgetIdByName))
    }
  }
  if (workingSheets.size === 0) {
    const names = categories.map((c) => rules.sheets[c].sheetName).join('、')
    throw new Error(`预算工作簿中未找到任何已知预算工作表（至少需包含 ${names} 之一）。`)
  }

  const differences: BudgetPersonnelDifferenceItem[] = []
  const addDiff = (item: BudgetPersonnelDifferenceItem) => differences.push(item)
  const acceptConflictAsName = rules.options.acceptNameMatchWhenIdDiffers

  // 1. 新增工资源有但目标预算表没有的人员
  let newAdded = 0
  const reportedIdentity = new Set<string>()
  for (const item of salaryIndex.records) {
    const identityKey = item.idKey ? `I:${item.idKey}` : `N:${item.nameKey}`
    if (reportedIdentity.has(identityKey)) continue
    reportedIdentity.add(identityKey)

    const preferred = item.idKey ? (salaryIndex.byId.get(item.idKey) ?? item) : item
    const targetType = preferred.targetType
    if (!targetType) continue

    const targetWs = workingSheets.get(targetType)
    if (!targetWs) {
      addDiff({
        personType: targetType,
        differenceType: '目标预算表缺失',
        name: preferred.rawName,
        budgetId: '',
        sourceId: preferred.rawId,
        source: salarySourceLabel,
        note: `工资数据判断应进入${targetTypeLabel(targetType)}，但当前预算工作簿没有该工作表，本次无法自动新增。现有工作表继续正常处理，请补充对应财政模板后再新增。`
      })
      continue
    }

    const { matched: targetRow, mode } = matchBudgetRow(targetWs, preferred.rawId, preferred.rawName, acceptConflictAsName)
    if (mode === 'conflict' || targetRow) continue

    // 在其他表查找同名同证的人用于跨表复制公共字段
    let sourceWs: WorkingBudgetSheet | null = null
    let sourceRow: WorkingBudgetRow | null = null
    for (const cat of categories) {
      const ws = workingSheets.get(cat)
      if (!ws) continue
      const found = matchBudgetRow(ws, preferred.rawId, preferred.rawName, acceptConflictAsName)
      if (found.matched && found.mode === 'id') {
        sourceWs = ws
        sourceRow = found.matched
        break
      }
    }

    const formatSourceRow = targetWs.rows.some((r) => r.row === targetWs.lastRow) ? targetWs.lastRow : null
    const newRowIndex = targetWs.lastRow + 1
    targetWs.lastRow = newRowIndex
    targetWs.maxSeq += 1
    targetWs.maxPersonNo += 1

    const newInstruction: NewRowInstruction = {
      row: newRowIndex,
      formatSourceRow,
      cells: [],
      highlights: []
    }
    targetWs.appendedRows.push(newInstruction)

    const newWorkRow: WorkingBudgetRow = {
      row: newRowIndex,
      idKey: preferred.idKey,
      nameKey: preferred.nameKey,
      isNew: true,
      valuesByHeader: new Map()
    }

    // 复制跨表公共字段或单位默认信息
    if (sourceWs && sourceRow) {
      for (const fieldName of rules.copyCommonFields) {
        const nk = normalizeHeader(fieldName)
        if (sourceWs.header.columnMap.has(nk) && targetWs.header.columnMap.has(nk)) {
          const val = sourceRow.valuesByHeader.get(nk)
          if (val !== undefined && val !== null && plainText(val) !== '') {
            writeCellToWorkingSheet(targetWs, newWorkRow, fieldName, plainText(val), true)
          }
        }
      }
    } else if (targetWs.rows.length > 0) {
      const firstRow = targetWs.rows[0]
      for (const unitField of ['单位代码', '单位名称']) {
        const nk = normalizeHeader(unitField)
        const val = firstRow.valuesByHeader.get(nk)
        if (val !== undefined && val !== null && plainText(val) !== '') {
          writeCellToWorkingSheet(targetWs, newWorkRow, unitField, plainText(val), true)
        }
      }
    }

    writeCellToWorkingSheet(targetWs, newWorkRow, '序号', targetWs.maxSeq, false)
    if (targetWs.header.columnMap.has('人员序号')) {
      writeCellToWorkingSheet(targetWs, newWorkRow, '人员序号', String(targetWs.maxPersonNo).padStart(4, '0'), true)
    }
    writeCellToWorkingSheet(targetWs, newWorkRow, '变动类型', rules.changeTypes.added, false)
    writeCellToWorkingSheet(targetWs, newWorkRow, '姓名', preferred.rawName, true)
    writeCellToWorkingSheet(targetWs, newWorkRow, '证件类型', '身份证', false)
    writeCellToWorkingSheet(targetWs, newWorkRow, '证件号码', preferred.rawId, true)
    writeCellToWorkingSheet(targetWs, newWorkRow, '财政生效年月', fiscalEffectiveDigits, true)

    if (!plainText(newWorkRow.valuesByHeader.get('性别')).trim()) {
      const gender = genderFromIdCard(preferred.rawId)
      if (gender) writeCellToWorkingSheet(targetWs, newWorkRow, '性别', gender, false)
    }
    if (!plainText(newWorkRow.valuesByHeader.get('出生日期')).trim()) {
      const birth = birthDateFromIdCard(preferred.rawId)
      if (birth) writeCellToWorkingSheet(targetWs, newWorkRow, '出生日期', birth, true)
    }

    const personStatus = rules.sheets[targetType].personStatusForNew
    if (personStatus) {
      writeCellToWorkingSheet(targetWs, newWorkRow, '人员状态', personStatus, false)
    }

    for (const highlightHeader of rules.sheets[targetType].highlightBlankHeadersOnNew ?? []) {
      const nk = normalizeHeader(highlightHeader)
      const col = targetWs.header.columnMap.get(nk)
      if (col && !plainText(newWorkRow.valuesByHeader.get(nk)).trim()) {
        newInstruction.highlights.push({ row: newRowIndex, col })
      }
    }

    // 注册到索引
    targetWs.rows.push(newWorkRow)
    if (preferred.idKey && !targetWs.byId.has(preferred.idKey)) targetWs.byId.set(preferred.idKey, newWorkRow)
    if (preferred.nameKey) {
      if (targetWs.byName.has(preferred.nameKey)) targetWs.byName.set(preferred.nameKey, null)
      else targetWs.byName.set(preferred.nameKey, newWorkRow)
    }
    if (preferred.idKey && !globalBudgetIds.has(preferred.idKey)) globalBudgetIds.set(preferred.idKey, targetType)
    if (preferred.nameKey) {
      if (globalBudgetIdByName.has(preferred.nameKey)) {
        if (globalBudgetIdByName.get(preferred.nameKey) !== preferred.idKey) {
          globalBudgetIdByName.set(preferred.nameKey, '')
        }
      } else {
        globalBudgetIdByName.set(preferred.nameKey, preferred.idKey)
      }
    }

    targetWs.addedCount += 1
    newAdded += 1

    const reqNote =
      targetType === '退休'
        ? '退休时间单元格已标红并保持空白，请人工填写退休时间；其余新增行人事必填项也请核对。'
        : '请核对新增行的人事必填项。'
    if (sourceRow) {
      addDiff({
        personType: targetType,
        differenceType: '跨表自动新增',
        name: preferred.rawName,
        budgetId: '',
        sourceId: preferred.rawId,
        source: salarySourceLabel,
        note: `工资数据判断应进入${targetTypeLabel(targetType)}；已在目标表自动新增并标记${rules.changeTypes.added}，原预算表后续标记${rules.changeTypes.deleted}。${reqNote}`
      })
    } else {
      addDiff({
        personType: targetType,
        differenceType: '自动新增',
        name: preferred.rawName,
        budgetId: '',
        sourceId: preferred.rawId,
        source: salarySourceLabel,
        note: `工资数据有此人、预算各表原无此人；已自动新增到${targetTypeLabel(targetType)}并标记${rules.changeTypes.added}。${reqNote}`
      })
    }
  }

  // 2. 金额更新
  for (const cat of categories) {
    const ws = workingSheets.get(cat)
    if (!ws) continue
    const mappings = rules.fieldMappings[cat]
    for (const workRow of ws.rows) {
      const { matched, mode } = matchSalaryRecord(salaryIndex, workRow.idKey, workRow.nameKey, acceptConflictAsName)
      if (!matched || mode === 'conflict' || matched.targetType !== cat) continue

      const pensionValue = cat === '退休' ? pensionIndex.pensionById.get(workRow.idKey) : undefined
      let wroteAllRequired = true
      for (const rule of mappings) {
        if (rule.requiresPension && pensionValue === undefined) {
          wroteAllRequired = false
          continue
        }
        const val = evaluateExpression(rule.expression, matched.record, pensionValue, rules)
        if (val !== undefined) {
          writeMoneyCell(ws, workRow, rule.targetHeader, val, rules.options.formatMoneyAsText)
        }
      }
      if (cat !== '退休' || wroteAllRequired) {
        ws.updatedCount += 1
      }
    }
  }

  // 3. 变动类型、人员属性与财政生效年月
  let changeAdjusted = 0
  let changeDeleted = 0
  let changeManual = 0
  for (const cat of categories) {
    const ws = workingSheets.get(cat)
    if (!ws) continue
    const attr = rules.personnelAttributes[cat]

    for (const workRow of ws.rows) {
      if (!workRow.isNew) {
        const { matched, mode } = matchSalaryRecord(salaryIndex, workRow.idKey, workRow.nameKey, acceptConflictAsName)
        if (mode === 'conflict') {
          ws.manualCount += 1
          changeManual += 1
        } else {
          const matchedSource = Boolean(matched && (matched.targetType === cat || !matched.targetType))
          if (matchedSource) {
            writeCellToWorkingSheet(ws, workRow, '变动类型', rules.changeTypes.adjusted, false)
            ws.adjustedCount += 1
            changeAdjusted += 1
          } else {
            writeCellToWorkingSheet(ws, workRow, '变动类型', rules.changeTypes.deleted, false)
            ws.deletedCount += 1
            changeDeleted += 1
          }
        }
      }

      // 人员属性（模板无“人员属性”列会自动跳过；不覆盖“在职人员属性”）
      writeCellToWorkingSheet(ws, workRow, '人员属性', cat, false)
      writeCellToWorkingSheet(ws, workRow, '是否财政供养人员', attr.isFiscal, false)
      writeCellToWorkingSheet(ws, workRow, '是否保民生及其他刚性支出人员', attr.isRigid, false)
      writeCellToWorkingSheet(ws, workRow, '是否参加养老保险', attr.isPension, false)
      writeCellToWorkingSheet(ws, workRow, '是否参加医疗保险', attr.isMedical, false)
      writeCellToWorkingSheet(ws, workRow, '是否参加工伤保险', attr.isInjury, false)
      writeCellToWorkingSheet(ws, workRow, '财政生效年月', fiscalEffectiveDigits, true)
    }
  }

  // 4. 差异报告
  for (const cat of categories) {
    const ws = workingSheets.get(cat)
    if (!ws) continue
    const typeLabel = cat === '遗属' ? '其他人员' : cat
    for (const workRow of ws.rows) {
      const { matched, mode } = matchSalaryRecord(salaryIndex, workRow.idKey, workRow.nameKey, acceptConflictAsName)
      if (mode === 'conflict' && matched) {
        addDiff({
          personType: typeLabel,
          differenceType: '证件号码冲突未处理',
          name: workRow.nameKey,
          budgetId: workRow.idKey,
          sourceId: matched.idKey,
          source: salarySourceLabel,
          note: '同名但证件号码不同：本次未更新该人金额、未改变动类型，也未把工资来源上的同名人员自动新增，请人工确认是同一人换证还是两个人。'
        })
      } else if (!matched) {
        addDiff({
          personType: typeLabel,
          differenceType: '预算有、工资无',
          name: workRow.nameKey,
          budgetId: workRow.idKey,
          sourceId: '',
          source: salarySourceLabel,
          note: `所选工资月份没有此人，已标记为${rules.changeTypes.deleted}。`
        })
      } else {
        const targetType = matched.targetType
        if (!targetType) {
          addDiff({
            personType: typeLabel,
            differenceType: '工资类别待人工判断',
            name: workRow.nameKey,
            budgetId: workRow.idKey,
            sourceId: matched.idKey,
            source: salarySourceLabel,
            note: `工资数据存在此人，但无法可靠判断应进入哪张预算表；当前记录暂按${rules.changeTypes.adjusted}保留。`
          })
        } else if (targetType !== cat) {
          const targetAvailable = workingSheets.has(targetType)
          addDiff({
            personType: typeLabel,
            differenceType: '人员类别变化',
            name: workRow.nameKey,
            budgetId: workRow.idKey,
            sourceId: matched.idKey,
            source: salarySourceLabel,
            note: targetAvailable
              ? `工资数据判断应进入${targetTypeLabel(targetType)}；当前表将标${rules.changeTypes.deleted}，目标表已自动新增并标记${rules.changeTypes.added}，请核对补齐资料。`
              : `工资数据判断应进入${targetTypeLabel(targetType)}；当前表将标${rules.changeTypes.deleted}，但当前预算工作簿没有目标工作表，无法自动新增。请补充对应财政模板后新增。`
          })
        } else if (mode === 'name' && matched.idKey && matched.idKey !== workRow.idKey) {
          addDiff({
            personType: typeLabel,
            differenceType: '证件号码不一致',
            name: workRow.nameKey,
            budgetId: workRow.idKey,
            sourceId: matched.idKey,
            source: salarySourceLabel,
            note: '按唯一姓名匹配，未按身份证匹配。'
          })
        }

        if (cat === '退休' && targetType === '退休') {
          const dupCount = pensionIndex.duplicateCountById.get(workRow.idKey)
          if (dupCount) {
            addDiff({
              personType: typeLabel,
              differenceType: '人员明细同证件多条',
              name: workRow.nameKey,
              budgetId: workRow.idKey,
              sourceId: '',
              source: '人员明细导出',
              note: `最新所属期 ${pensionIndex.latestPeriod} 中同一证件号码存在 ${dupCount} 条符合退休费口径的记录；本次未自动写入退休费及提租补贴，请人工核对。`
            })
          } else if (!pensionIndex.pensionById.has(workRow.idKey)) {
            addDiff({
              personType: typeLabel,
              differenceType: '人员明细缺少退休费',
              name: workRow.nameKey,
              budgetId: workRow.idKey,
              sourceId: '',
              source: '人员明细导出',
              note: `最新所属期 ${pensionIndex.latestPeriod} 未按身份证找到金额；人员仍按工资数据判断存在，但退休费/提租补贴不能完整更新。`
            })
          }
        }

        if (cat === '遗属' && targetType === '遗属') {
          const otherOne = salaryFieldNumber(matched.record, rules.salaryColumns.otherAllowanceHeader)
          if (Math.abs(otherOne) < 0.005) {
            addDiff({
              personType: typeLabel,
              differenceType: '遗补金额为0',
              name: workRow.nameKey,
              budgetId: workRow.idKey,
              sourceId: matched.idKey,
              source: salarySourceLabel,
              note: `已判断为预算其他人员，但工资「${rules.salaryColumns.otherAllowanceHeader}」为 0，请人工确认本期是否应发。`
            })
          }
        }
      }
    }
  }

  // 仅工资源存在、预算各表无匹配的人员
  const reportedOnly = new Set<string>()
  for (const item of salaryIndex.records) {
    const identityKey = item.idKey ? `I:${item.idKey}` : `N:${item.nameKey}`
    if (reportedOnly.has(identityKey)) continue
    reportedOnly.add(identityKey)

    const hasBudgetMatch =
      (item.idKey && globalBudgetIds.has(item.idKey)) ||
      (item.nameKey && Boolean(globalBudgetIdByName.get(item.nameKey)))
    if (hasBudgetMatch) continue

    const targetType = item.targetType
    if (targetType) {
      const targetAvailable = workingSheets.has(targetType)
      addDiff({
        personType: '工资来源',
        differenceType: `疑似新增${targetTypeLabel(targetType).replace('预算', '')}`,
        name: item.rawName,
        budgetId: '',
        sourceId: item.rawId,
        source: salarySourceLabel,
        note: targetAvailable
          ? `工资数据有此人、当前预算人员表均无；根据工资结构判断应进入${targetTypeLabel(targetType)}，请检查模板字段后人工补齐。`
          : `工资数据有此人、当前预算人员表均无；根据工资结构判断应进入${targetTypeLabel(targetType)}，但当前工作簿没有该目标工作表，请补充对应财政模板后新增。`
      })
    } else {
      addDiff({
        personType: '工资来源',
        differenceType: '工资有、预算各表无',
        name: item.rawName,
        budgetId: '',
        sourceId: item.rawId,
        source: salarySourceLabel,
        note: '工资数据有此人但无法可靠判断在职/退休/其他类别，请人工判断后决定新增到哪张预算表。'
      })
    }
  }

  const sheetStats: BudgetPersonnelSheetStats[] = categories.map((cat) => {
    const ws = workingSheets.get(cat)
    if (!ws) {
      return {
        category: cat,
        sheetName: rules.sheets[cat].sheetName,
        present: false,
        existingRows: 0,
        removedTotalRows: 0,
        updatedCount: 0,
        addedCount: 0,
        adjustedCount: 0,
        deletedCount: 0,
        manualCount: 0
      }
    }
    return {
      category: cat,
      sheetName: ws.sheetName,
      present: true,
      existingRows: ws.rows.length - ws.addedCount,
      removedTotalRows: ws.deletedTotalRows.length,
      updatedCount: ws.updatedCount,
      addedCount: ws.addedCount,
      adjustedCount: ws.adjustedCount,
      deletedCount: ws.deletedCount,
      manualCount: ws.manualCount
    }
  })

  const mutations: BudgetSheetMutationPlan[] = []
  for (const cat of categories) {
    const ws = workingSheets.get(cat)
    if (!ws) continue
    mutations.push({
      category: cat,
      sheetName: ws.sheetName,
      headerRow: ws.header.headerRow,
      deletedTotalRows: ws.deletedTotalRows,
      appendedRows: ws.appendedRows,
      cellUpdates: Array.from(ws.cellUpdates.values())
    })
  }

  return {
    summary: {
      periodDigits,
      fiscalEffectiveDigits,
      salarySourceLabel,
      personnelDetailMode: pensionIndex.mode,
      personnelLatestPeriod: pensionIndex.latestPeriod,
      activeUpdated: workingSheets.get('在职')?.updatedCount ?? 0,
      retiredUpdated: workingSheets.get('退休')?.updatedCount ?? 0,
      otherUpdated: workingSheets.get('遗属')?.updatedCount ?? 0,
      newAdded,
      changeAdjusted,
      changeDeleted,
      changeManual,
      diffCount: differences.length,
      sheets: sheetStats,
      warnings: []
    },
    differences,
    mutations
  }
}
