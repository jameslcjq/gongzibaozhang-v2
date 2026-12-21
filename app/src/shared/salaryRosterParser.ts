import { normalizeBriefHeader, normalizeBriefYearMonth } from './salaryBrief'

export type RosterType = 'title_change' | 'annual_promotion' | 'new_hire_grade'

export type PayFieldKey = '岗位工资' | '薪级工资' | '岗位津贴' | '生活补贴' | '教护津贴'

export const ROSTER_TYPE_LABELS: Record<RosterType, string> = {
  title_change: '职称等级变动花名册',
  annual_promotion: '每年一次晋级花名册',
  new_hire_grade: '新参加工作人员工资定级花名册'
}

export interface RosterApprovalCheck {
  declaredCount: number | null
  declaredMonthlyTotal: number | null
  parsedCount: number
  parsedMonthlyTotal: number
  passed: boolean
  warnings: string[]
}

export interface ParsedRosterEntry {
  sourceFileName: string
  rosterType: RosterType
  rowNumber: number
  personCode: string
  name: string
  /** 可选：来自工资档案已绑定人员的身份证 SHA-256 哈希，用于同名教职工精准消歧。 */
  identityHash?: string
  workStartYm?: string
  beforePostLevel?: string
  afterPostLevel?: string
  effectiveYm: string
  before: Partial<Record<PayFieldKey, number>>
  after: Partial<Record<PayFieldKey, number>>
  beforeSubtotal: number
  afterSubtotal: number
  monthlyDelta: number
  // 刻意不提取花名册内静态补发月数/补发金额，一律交由核算引擎按兑现月 T 重算。
}

export interface ParsedRosterFile {
  filePath?: string
  sourceFileName: string
  rosterType: RosterType
  rosterTypeLabel: string
  title: string
  entries: ParsedRosterEntry[]
  approvalCheck: RosterApprovalCheck
  warnings: string[]
}

const NON_DATA_NAME_KEYWORDS = ['小计', '合计', '总计', '负责人', '经办人', '制表人', '审核人', '审批', '单位', '姓名']
const APPROVAL_PATTERN = /同意表中\s*(\d+)\s*人工资变动[，,]\s*月增资\s*([-+]?\d+(?:\.\d+)?)\s*元/

type FieldZoneMap = {
  subtotal: number
  fields: Partial<Record<PayFieldKey, number>>
}

type RosterColumnLayout = {
  headerStartRow: number
  headerEndRow: number
  seqCol: number
  personCodeCol: number
  nameCol: number
  workStartCol: number
  monthlyDeltaCol: number
  effectiveYmCol: number
  beforeZone: FieldZoneMap
  afterZone: FieldZoneMap
}

export function detectRosterTypeFromAoa(aoa: unknown[][]): { rosterType: RosterType | null; title: string } {
  let detectedTitle = ''
  const limit = Math.min(aoa.length, 15)
  for (let rowIdx = 0; rowIdx < limit; rowIdx += 1) {
    const row = aoa[rowIdx] ?? []
    for (const cell of row) {
      const text = String(cell ?? '').replace(/\s+/g, '')
      if (!text) continue
      if (text.includes('职称等级变动花名册') || (text.includes('职称') && text.includes('变动花名册'))) {
        return { rosterType: 'title_change', title: String(cell ?? '').trim() }
      }
      if (text.includes('每年一次晋级花名册') || text.includes('年度晋级花名册') || text.includes('晋级花名册')) {
        return { rosterType: 'annual_promotion', title: String(cell ?? '').trim() }
      }
      if (text.includes('新参加工作人员工资定级花名册') || text.includes('工资定级花名册') || text.includes('定级花名册')) {
        return { rosterType: 'new_hire_grade', title: String(cell ?? '').trim() }
      }
      if (!detectedTitle && text.includes('花名册')) {
        detectedTitle = String(cell ?? '').trim()
      }
    }
  }
  return { rosterType: null, title: detectedTitle }
}

export function looksLikeSalaryRoster(aoa: unknown[][]): boolean {
  const { rosterType } = detectRosterTypeFromAoa(aoa)
  if (rosterType) return true
  try {
    locateColumnLayout(aoa)
    return true
  } catch {
    return false
  }
}

function locateColumnLayout(aoa: unknown[][]): RosterColumnLayout {
  const scanLimit = Math.min(aoa.length, 20)
  let changeBandRow = -1
  let beforeStart = -1
  let afterStart = -1

  for (let r = 0; r < scanLimit; r += 1) {
    const row = aoa[r] ?? []
    let bIdx = -1
    let aIdx = -1
    for (let c = 0; c < row.length; c += 1) {
      const norm = normalizeBriefHeader(row[c])
      if (!norm) continue
      if (bIdx < 0 && (norm === '变动前' || norm.startsWith('变动前'))) bIdx = c
      else if (bIdx >= 0 && aIdx < 0 && (norm === '变动后' || norm.startsWith('变动后'))) aIdx = c
    }
    if (bIdx >= 0 && aIdx > bIdx) {
      changeBandRow = r
      beforeStart = bIdx
      afterStart = aIdx
      break
    }
  }

  if (changeBandRow < 0) {
    throw new Error('无法识别花名册表头：未找到「变动前 / 变动后」分栏')
  }

  // 人社打印表头通常占 2~5 行，向上回溯找「序号/姓名」所在首行，向下扫描到第一条数字序号数据行前为止。
  let headerStartRow = changeBandRow
  for (let r = Math.max(0, changeBandRow - 2); r < changeBandRow; r += 1) {
    const norms = (aoa[r] ?? []).map(normalizeBriefHeader)
    if (norms.some((n) => n === '序号' || n === '姓名' || n === '人员编号')) {
      headerStartRow = r
      break
    }
  }

  let headerEndRow = Math.min(aoa.length - 1, changeBandRow + 3)
  for (let r = changeBandRow + 1; r < Math.min(aoa.length, changeBandRow + 6); r += 1) {
    const row = aoa[r] ?? []
    const firstNonEmpty = row.find((cell) => String(cell ?? '').trim() !== '')
    if (firstNonEmpty !== undefined && /^\d+$/.test(String(firstNonEmpty).trim())) {
      headerEndRow = r - 1
      break
    }
    headerEndRow = r
  }

  let maxCols = 0
  for (let r = headerStartRow; r <= headerEndRow; r += 1) {
    maxCols = Math.max(maxCols, (aoa[r] ?? []).length)
  }

  const combinedHeader = (colIdx: number, fromRow = headerStartRow, toRow = headerEndRow): string => {
    const parts: string[] = []
    for (let r = fromRow; r <= toRow; r += 1) {
      const text = normalizeBriefHeader((aoa[r] ?? [])[colIdx])
      if (text && !parts.includes(text)) parts.push(text)
    }
    return parts.join('')
  }

  const subHeader = (colIdx: number): string => combinedHeader(colIdx, changeBandRow + 1, headerEndRow)

  const findOutsideCol = (matcher: (label: string) => boolean, startCol = 0, endCol = maxCols - 1): number => {
    for (let c = startCol; c <= endCol; c += 1) {
      if (c >= beforeStart && c < afterStart) continue
      const label = combinedHeader(c)
      if (!label) continue
      if (matcher(label)) return c
    }
    return -1
  }

  const beforeWidth = afterStart - beforeStart
  // 找到变动后区域右边界：优先以「月增资」列为界，否则与变动前等宽。
  let monthlyDeltaCol = -1
  for (let c = afterStart + 1; c < maxCols; c += 1) {
    const label = combinedHeader(c)
    if (label.includes('月增资') || label === '增资额' || label === '月增减额') {
      monthlyDeltaCol = c
      break
    }
  }
  const afterEnd = monthlyDeltaCol > afterStart ? monthlyDeltaCol - 1 : Math.min(maxCols - 1, afterStart + beforeWidth - 1)

  const mapZone = (startCol: number, endCol: number): FieldZoneMap => {
    const zone: FieldZoneMap = { subtotal: -1, fields: {} }
    for (let c = startCol; c <= endCol; c += 1) {
      const label = subHeader(c) || combinedHeader(c)
      if (!label) continue
      if (label.includes('小计')) {
        zone.subtotal = c
      } else if (label.includes('岗位工资') || label.includes('职务工资')) {
        zone.fields['岗位工资'] = c
      } else if (label.includes('薪级工资') || label.includes('级别工资')) {
        zone.fields['薪级工资'] = c
      } else if (label.includes('义教津贴') || label.includes('岗位津贴')) {
        zone.fields['岗位津贴'] = c
      } else if (label.includes('义教补贴') || label.includes('生活补贴')) {
        zone.fields['生活补贴'] = c
      } else if (label.includes('教护津贴') || label.includes('教护龄津贴') || label.includes('护龄津贴') || label.includes('教龄津贴')) {
        zone.fields['教护津贴'] = c
      }
    }
    return zone
  }

  const beforeZone = mapZone(beforeStart, afterStart - 1)
  const afterZone = mapZone(afterStart, afterEnd)

  const seqCol = findOutsideCol((l) => l === '序号' || l.endsWith('序号'), 0, beforeStart - 1)
  const personCodeCol = findOutsideCol((l) => l.includes('人员编号') || l === '编号', 0, beforeStart - 1)
  const nameCol = findOutsideCol((l) => l === '姓名' || l.endsWith('姓名'), 0, beforeStart - 1)
  const workStartCol = findOutsideCol((l) => l.includes('工作时间') || l.includes('参加工作'), 0, beforeStart - 1)

  let effectiveYmCol = -1
  for (let c = afterEnd + 1; c < maxCols; c += 1) {
    const label = combinedHeader(c)
    if (!label) continue
    // 刻意排除含「补发」的列，绝不误认成起薪年月。
    if (label.includes('补发')) continue
    if (label.includes('起薪') || label.includes('执行年月') || label.includes('执行时间') || label.includes('变动年月')) {
      effectiveYmCol = c
      break
    }
  }

  if (nameCol < 0) {
    throw new Error('无法识别花名册表头：未找到「姓名」列')
  }
  if (Object.keys(beforeZone.fields).length === 0 || Object.keys(afterZone.fields).length === 0) {
    throw new Error('无法识别花名册表头：未找到「变动前 / 变动后」工资明细列')
  }

  return {
    headerStartRow,
    headerEndRow,
    seqCol: seqCol >= 0 ? seqCol : 0,
    personCodeCol,
    nameCol,
    workStartCol,
    monthlyDeltaCol,
    effectiveYmCol,
    beforeZone,
    afterZone
  }
}

function extractApprovalOpinion(aoa: unknown[][]): { declaredCount: number | null; declaredMonthlyTotal: number | null } {
  for (let r = 0; r < aoa.length; r += 1) {
    const row = aoa[r] ?? []
    for (const cell of row) {
      const text = String(cell ?? '').replace(/\s+/g, '')
      if (!text || !text.includes('同意表中')) continue
      const match = APPROVAL_PATTERN.exec(text)
      if (match) {
        return {
          declaredCount: Number(match[1]),
          declaredMonthlyTotal: round2(Number(match[2]))
        }
      }
    }
  }
  return { declaredCount: null, declaredMonthlyTotal: null }
}

function parseZoneAmounts(row: unknown[], zone: FieldZoneMap): { amounts: Partial<Record<PayFieldKey, number>>; subtotal: number; hasAnyValue: boolean } {
  const amounts: Partial<Record<PayFieldKey, number>> = {}
  let fieldSum = 0
  let hasAnyValue = false
  for (const [field, colIdx] of Object.entries(zone.fields) as Array<[PayFieldKey, number]>) {
    const raw = row[colIdx]
    if (raw !== '' && raw !== null && raw !== undefined) hasAnyValue = true
    const val = toMoney(raw)
    amounts[field] = val
    fieldSum += val
  }
  const hasSubtotalCell = zone.subtotal >= 0 && row[zone.subtotal] !== '' && row[zone.subtotal] !== null && row[zone.subtotal] !== undefined
  if (hasSubtotalCell) hasAnyValue = true
  const subtotal = hasSubtotalCell ? toMoney(row[zone.subtotal]) : round2(fieldSum)
  return { amounts, subtotal, hasAnyValue }
}

export function parseSalaryRoster(
  aoa: unknown[][],
  options: { sourceFileName: string; filePath?: string }
): ParsedRosterFile {
  const { rosterType: titleDetectedType, title } = detectRosterTypeFromAoa(aoa)
  const layout = locateColumnLayout(aoa)

  // 若标题未显式命中，按表头特征兜底归类（含教护津贴→年度晋级；列数<=25→定级；其余→职称变动）
  const maxCols = aoa.reduce((acc, row) => Math.max(acc, row?.length ?? 0), 0)
  const rosterType: RosterType =
    titleDetectedType ??
    (layout.beforeZone.fields['教护津贴'] !== undefined || layout.afterZone.fields['教护津贴'] !== undefined
      ? 'annual_promotion'
      : maxCols <= 25
        ? 'new_hire_grade'
        : 'title_change')

  const warnings: string[] = []
  const approvalWarnings: string[] = []
  const entries: ParsedRosterEntry[] = []

  for (let r = layout.headerEndRow + 1; r < aoa.length; r += 1) {
    const row = aoa[r] ?? []
    const seqText = String(row[layout.seqCol] ?? '').trim()
    if (!/^\d+$/.test(seqText) || Number(seqText) <= 0) continue

    const name = String(row[layout.nameCol] ?? '').replace(/\s+/g, '')
    if (!name) continue
    if (NON_DATA_NAME_KEYWORDS.some((keyword) => name.includes(keyword))) continue

    const beforeParsed = parseZoneAmounts(row, layout.beforeZone)
    const afterParsed = parseZoneAmounts(row, layout.afterZone)
    const effectiveYm = layout.effectiveYmCol >= 0 ? normalizeBriefYearMonth(row[layout.effectiveYmCol]) : ''

    // 末页空白占位行或非数据行拦截：变动后小计与起薪年月不能同时无效。
    if (!effectiveYm && !afterParsed.hasAnyValue) continue

    const personCode = layout.personCodeCol >= 0 ? String(row[layout.personCodeCol] ?? '').replace(/\s+/g, '') : ''
    const workStartYm = layout.workStartCol >= 0 ? normalizeBriefYearMonth(row[layout.workStartCol]) || undefined : undefined

    const computedDelta = round2(afterParsed.subtotal - beforeParsed.subtotal)
    const hasExplicitMonthlyDelta =
      layout.monthlyDeltaCol >= 0 &&
      row[layout.monthlyDeltaCol] !== '' &&
      row[layout.monthlyDeltaCol] !== null &&
      row[layout.monthlyDeltaCol] !== undefined
    const monthlyDelta = hasExplicitMonthlyDelta ? toMoney(row[layout.monthlyDeltaCol]) : computedDelta

    if (hasExplicitMonthlyDelta && Math.abs(round2(afterParsed.subtotal - beforeParsed.subtotal) - monthlyDelta) > 0.01) {
      approvalWarnings.push(
        `第 ${r + 1} 行 ${name}：变动后小计(${afterParsed.subtotal}) − 变动前小计(${beforeParsed.subtotal}) = ${computedDelta}，与月增资额(${monthlyDelta})不一致`
      )
    }

    if (!effectiveYm) {
      warnings.push(`第 ${r + 1} 行 ${name} 未识别到起薪年月，请人工核对`)
    }

    entries.push({
      sourceFileName: options.sourceFileName,
      rosterType,
      rowNumber: r + 1,
      personCode,
      name,
      ...(workStartYm ? { workStartYm } : {}),
      effectiveYm,
      before: beforeParsed.amounts,
      after: afterParsed.amounts,
      beforeSubtotal: beforeParsed.subtotal,
      afterSubtotal: afterParsed.subtotal,
      monthlyDelta
    })
  }

  if (!entries.length) {
    throw new Error(`花名册 ${options.sourceFileName} 未提取到有效人员变动数据`)
  }

  const { declaredCount, declaredMonthlyTotal } = extractApprovalOpinion(aoa)
  const parsedCount = entries.length
  const parsedMonthlyTotal = round2(entries.reduce((acc, item) => acc + item.monthlyDelta, 0))

  let passed = approvalWarnings.length === 0
  if (declaredCount === null || declaredMonthlyTotal === null) {
    approvalWarnings.push('未在花名册中识别到「审批机关意见（同意表中X人工资变动，月增资Y元）」，请人工核对人数与月增资总额')
    passed = false
  } else {
    if (parsedCount !== declaredCount) {
      approvalWarnings.push(`人数闭环核对失败：审批意见 ${declaredCount} 人，实际提取 ${parsedCount} 人（差异 ${parsedCount - declaredCount} 人）`)
      passed = false
    }
    if (Math.abs(parsedMonthlyTotal - declaredMonthlyTotal) > 0.01) {
      approvalWarnings.push(
        `月增资额闭环核对失败：审批意见 ${declaredMonthlyTotal.toFixed(2)} 元，实际提取 ${parsedMonthlyTotal.toFixed(2)} 元（差额 ${round2(parsedMonthlyTotal - declaredMonthlyTotal).toFixed(2)} 元）`
      )
      passed = false
    }
  }

  return {
    ...(options.filePath ? { filePath: options.filePath } : {}),
    sourceFileName: options.sourceFileName,
    rosterType,
    rosterTypeLabel: ROSTER_TYPE_LABELS[rosterType],
    title: title || ROSTER_TYPE_LABELS[rosterType],
    entries,
    approvalCheck: {
      declaredCount,
      declaredMonthlyTotal,
      parsedCount,
      parsedMonthlyTotal,
      passed,
      warnings: approvalWarnings
    },
    warnings: [...warnings, ...approvalWarnings]
  }
}

function toMoney(value: unknown): number {
  if (value === null || value === undefined || value === '') return 0
  const parsed = Number(String(value).replace(/,/g, '').trim())
  return Number.isFinite(parsed) ? round2(parsed) : 0
}

function round2(value: number): number {
  return Math.round(value * 100) / 100
}
