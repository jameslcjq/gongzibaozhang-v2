import {
  createZeroSubjectMap,
  PERSONNEL_BUDGET_SUBJECTS,
  type BudgetIndicatorFormatType,
  type BudgetIndicatorImportResult,
  type CrossSubjectAuditIssue,
  type CrossSubjectAuditResult,
  type CrossSubjectTransferEdge,
  type ParsedBudgetIndicatorRow,
  type PersonnelBudgetSubjectKey
} from './personnelBudgetTypes'

const subjectLabelByKey: Record<PersonnelBudgetSubjectKey, string> = Object.fromEntries(
  PERSONNEL_BUDGET_SUBJECTS.map((item) => [item.key, item.label])
) as Record<PersonnelBudgetSubjectKey, string>

function normalizeHeader(value: string): string {
  return value.replace(/[\s\u3000\r\n]+/g, '').trim().toLowerCase()
}

function text(value: unknown): string {
  return String(value ?? '').trim()
}

function roundMoney(value: number): number {
  return Math.round((Number(value) || 0) * 100) / 100
}

export function parseMoney(value: unknown): number {
  if (typeof value === 'number') return Number.isFinite(value) ? roundMoney(value) : 0
  const cleaned = String(value ?? '')
    .replace(/,/g, '')
    .replace(/￥/g, '')
    .replace(/元/g, '')
    .replace(/\s+/g, '')
    .trim()
  if (!cleaned) return 0
  const num = Number(cleaned)
  return Number.isFinite(num) ? roundMoney(num) : 0
}

function extractEconCode(raw: string): { code: string; name: string } {
  const trimmed = raw.trim()
  const match = trimmed.match(/^(\d{5})\s*(.*)$/)
  if (!match) return { code: '', name: trimmed }
  return { code: match[1], name: match[2].trim() }
}

function parseUnitCodeAndName(raw: string): { code: string; name: string } {
  const trimmed = raw.trim()
  const match = trimmed.match(/^(\d{4,8})\s*(.+)$/)
  if (!match) return { code: '', name: trimmed }
  return { code: match[1], name: match[2].trim() }
}

function isNonPublicFinance(fundNature: string, fundingSource: string): boolean {
  const combined = `${fundNature} ${fundingSource}`
  return /专户|预算外|自筹/.test(combined)
}

function isPersonnelEconCode(econCode: string, projectName: string, description: string): boolean {
  if (econCode.startsWith('301')) return true
  if (econCode === '30305' || econCode === '30302') return true
  if (/合同教师/.test(`${projectName} ${description}`)) return true
  return false
}

function isSpecialSubItemDescription(description: string, econCode: string): boolean {
  if (econCode !== '30102') return false
  return /心理教师|专职心理|专项津贴|班主任专项|支教/.test(description)
}

function mapEconCodeToSubjectKey(
  econCode: string,
  projectName: string,
  description: string
): { subjectKey: PersonnelBudgetSubjectKey | null; ambiguous30102: boolean } {
  const combined = `${projectName} ${description}`
  if (/合同教师/.test(combined)) return { subjectKey: 'contractTeacher', ambiguous30102: false }
  switch (econCode) {
    case '30101':
      return { subjectKey: 'baseSalary', ambiguous30102: false }
    case '30107':
      return { subjectKey: 'performance', ambiguous30102: false }
    case '30108':
      return { subjectKey: 'pension', ambiguous30102: false }
    case '30109':
      return { subjectKey: 'annuity', ambiguous30102: false }
    case '30110':
      return { subjectKey: 'medical', ambiguous30102: false }
    case '30112':
      return { subjectKey: 'otherInsurance', ambiguous30102: false }
    case '30113':
      return { subjectKey: 'housingFund', ambiguous30102: false }
    case '30305':
      return { subjectKey: 'survivorSubsidy', ambiguous30102: false }
    case '30302':
      return { subjectKey: 'retiredRentSubsidy', ambiguous30102: false }
    case '30102': {
      if (/退休/.test(combined) && /提租|住房补贴/.test(combined)) {
        return { subjectKey: 'retiredRentSubsidy', ambiguous30102: false }
      }
      if (/提租|住房补贴/.test(combined)) {
        return { subjectKey: 'rentSubsidy', ambiguous30102: false }
      }
      if (/津贴补贴|心理教师|专职心理/.test(description)) {
        return { subjectKey: 'allowance', ambiguous30102: false }
      }
      return { subjectKey: 'allowance', ambiguous30102: true }
    }
    default:
      return { subjectKey: null, ambiguous30102: false }
  }
}

export function findHeaderRow(rows: unknown[][], predicate: (headers: string[]) => boolean): {
  headerRowIndex: number
  headers: string[]
} | null {
  const limit = Math.min(rows.length, 15)
  for (let i = 0; i < limit; i += 1) {
    const headers = (rows[i] ?? []).map((cell) => normalizeHeader(text(cell)))
    if (predicate(headers)) return { headerRowIndex: i, headers }
  }
  return null
}

function findColIndex(headers: string[], candidates: string[]): number {
  const normalized = candidates.map(normalizeHeader)
  for (const cand of normalized) {
    const idx = headers.indexOf(cand)
    if (idx >= 0) return idx
  }
  return -1
}

/** 纯解析函数：兼容《一般用款计划录入》、直接支付录入《指标余额表》与《单位指标支出进度明细表》。 */
export function parseBudgetIndicatorRows(
  rows: unknown[][],
  meta: { filePath: string; fileName: string }
): BudgetIndicatorImportResult {
  const found = findHeaderRow(
    rows,
    (headers) =>
      (headers.includes(normalizeHeader('指标说明')) || headers.includes(normalizeHeader('指标摘要'))) &&
      headers.includes(normalizeHeader('指标文号')) &&
      (headers.includes(normalizeHeader('部门支出经济分类')) || headers.includes(normalizeHeader('部门经济科目'))) &&
      (headers.includes(normalizeHeader('指标总金额')) ||
        headers.includes(normalizeHeader('指标下达数')) ||
        headers.includes(normalizeHeader('指标生效金额')))
  )
  if (!found) {
    throw new Error(
      '未能识别为《一般用款计划录入》《指标余额表》或《单位指标支出进度明细表》（缺少指标摘要/说明、指标文号、部门经济科目或指标金额列）'
    )
  }

  const { headerRowIndex, headers } = found
  const isPlanEntryFormat =
    headers.includes(normalizeHeader('指标总金额')) && headers.includes(normalizeHeader('指标可用余额'))
  const isProgressFormat = !isPlanEntryFormat && headers.includes(normalizeHeader('指标生效金额'))
  const formatType: BudgetIndicatorFormatType = isPlanEntryFormat
    ? 'plan-entry'
    : isProgressFormat
      ? 'progress'
      : 'balance'

  const colIndicatorId = findColIndex(headers, ['指标ID'])
  const colDocNo = findColIndex(headers, ['指标文号'])
  const colDesc = findColIndex(headers, ['指标说明', '指标摘要'])
  const colFundingSource = findColIndex(headers, ['经费来源'])
  const colProject = findColIndex(headers, ['预算项目', '项目'])
  const colAllocated = findColIndex(headers, ['指标总金额', '指标下达数', '指标生效金额'])
  const colPaid = findColIndex(headers, ['已支付数', '支付金额(包括实拨金额)', '支付金额（包括实拨金额）', '支付金额'])
  const colAvailable = findColIndex(headers, ['可支付余额'])
  const colUnplanned = findColIndex(headers, ['指标可用余额', '指标余额'])
  const colPlanRemain = findColIndex(headers, ['计划剩余金额'])
  const colUnit = findColIndex(headers, ['预算单位'])
  const colUnitCode = findColIndex(headers, ['单位代码'])
  const colFundNature = findColIndex(headers, ['资金性质'])
  const colEcon = findColIndex(headers, ['部门支出经济分类', '部门经济科目'])
  const colIndicatorSource = findColIndex(headers, ['指标来源'])

  let unitCode = ''
  let unitName = ''
  let filteredOutCount = 0
  const parsed: ParsedBudgetIndicatorRow[] = []
  const keySeenCount = new Map<string, number>()

  for (let i = headerRowIndex + 1; i < rows.length; i += 1) {
    const row = rows[i] ?? []
    const desc = colDesc >= 0 ? text(row[colDesc]) : ''
    const docNo = colDocNo >= 0 ? text(row[colDocNo]) : ''
    const econRaw = colEcon >= 0 ? text(row[colEcon]) : ''
    const projectRaw = colProject >= 0 ? text(row[colProject]) : ''
    const fundNature = colFundNature >= 0 ? text(row[colFundNature]) : ''
    const fundingSource = colFundingSource >= 0 ? text(row[colFundingSource]) : ''

    if (!desc && !docNo && !econRaw) continue
    if (/^(总计|合计)$/.test(desc) || row.some((c) => /^(总计|合计)$/.test(text(c)))) continue

    if (!unitName && colUnit >= 0) {
      const parsedUnit = parseUnitCodeAndName(text(row[colUnit]))
      unitCode = (colUnitCode >= 0 ? text(row[colUnitCode]) : '') || parsedUnit.code
      unitName = parsedUnit.name
    }

    const { code: econCode, name: econName } = extractEconCode(econRaw)
    if (isNonPublicFinance(fundNature, fundingSource) || !isPersonnelEconCode(econCode, projectRaw, desc)) {
      filteredOutCount += 1
      continue
    }

    const allocatedAmount = colAllocated >= 0 ? parseMoney(row[colAllocated]) : 0
    const paidAmount = colPaid >= 0 ? parseMoney(row[colPaid]) : 0
    let unplannedBalance = 0
    let planAvailableBalance = 0
    if (formatType === 'plan-entry') {
      unplannedBalance = colUnplanned >= 0 ? parseMoney(row[colUnplanned]) : 0
      planAvailableBalance = 0
    } else if (formatType === 'progress') {
      unplannedBalance = colUnplanned >= 0 ? parseMoney(row[colUnplanned]) : 0
      planAvailableBalance = colPlanRemain >= 0 ? parseMoney(row[colPlanRemain]) : 0
    } else {
      unplannedBalance = 0
      planAvailableBalance = colAvailable >= 0 ? parseMoney(row[colAvailable]) : 0
    }
    const availableBalance = roundMoney(unplannedBalance + planAvailableBalance)

    const indicatorSourceText = colIndicatorSource >= 0 ? text(row[colIndicatorSource]) : ''
    let sourceType: ParsedBudgetIndicatorRow['sourceType'] = 'unknown'
    if (/年初/.test(indicatorSourceText) || /^年初预算/.test(desc) || /财预/.test(docNo)) {
      sourceType = 'initial'
    } else if (/调剂|追加|预算调整/.test(indicatorSourceText) || /财行|财教|财社/.test(docNo)) {
      sourceType = 'adjustment'
    }

    const cleanProjectName = projectRaw.replace(/^\d{8,}[A-Za-z0-9]*\s+/, '').trim()
    const mapped = mapEconCodeToSubjectKey(econCode, cleanProjectName, desc)
    const isSpecialSubItem = isSpecialSubItemDescription(desc, econCode)
    const indicatorId = colIndicatorId >= 0 ? text(row[colIndicatorId]) : ''
    const baseKey = indicatorId || `${docNo}|${econCode}|${allocatedAmount.toFixed(2)}`
    const seen = keySeenCount.get(baseKey) ?? 0
    keySeenCount.set(baseKey, seen + 1)
    const rowKey = seen === 0 ? baseKey : `${baseKey}#${seen}`

    parsed.push({
      rowKey,
      indicatorId,
      docNo,
      description: desc,
      projectName: cleanProjectName,
      econCode,
      econName,
      fundNature,
      sourceType,
      allocatedAmount,
      paidAmount,
      unplannedBalance,
      planAvailableBalance,
      availableBalance,
      subjectKey: mapped.subjectKey,
      isSpecialSubItem,
      excluded: isSpecialSubItem,
      excludeReason: isSpecialSubItem ? '专款专用小指标（如心理教师津贴），默认不计入日常津贴余额' : undefined,
      ambiguous30102: mapped.ambiguous30102
    })
  }

  const ambiguous30102ByDoc = new Map<string, ParsedBudgetIndicatorRow[]>()
  for (const item of parsed) {
    if (item.ambiguous30102 && !item.isSpecialSubItem) {
      const list = ambiguous30102ByDoc.get(item.docNo) ?? []
      list.push(item)
      ambiguous30102ByDoc.set(item.docNo, list)
    }
  }
  for (const list of ambiguous30102ByDoc.values()) {
    if (list.length >= 2) {
      const sorted = [...list].sort((a, b) => b.allocatedAmount - a.allocatedAmount)
      sorted[0].subjectKey = 'rentSubsidy'
      for (let idx = 1; idx < sorted.length; idx += 1) {
        sorted[idx].subjectKey = 'allowance'
      }
    } else if (list.length === 1 && list[0].allocatedAmount >= 200000) {
      list[0].subjectKey = 'rentSubsidy'
    }
  }

  const hasInitialBudget = parsed.some((item) => item.sourceType === 'initial')
  const warnings: string[] = []
  if (formatType === 'balance' && !hasInitialBudget && parsed.length > 0) {
    warnings.push(
      '当前导入的是《直接支付录入》（仅含当前有余额的已下计划指标）；建议同时导入《一般用款计划录入》，即可完整显示年初指标及未下计划余额。'
    )
  } else if (formatType === 'plan-entry' && parsed.length > 0) {
    warnings.push(
      '已读取《一般用款计划录入》（含全年年初指标、年中追加与未下计划余额）；如需并入已下计划的可支付余额，请再导入《直接支付录入》。'
    )
  }
  const specialCount = parsed.filter((item) => item.isSpecialSubItem).length
  if (specialCount > 0) {
    warnings.push(`已自动识别并默认剔除 ${specialCount} 条专项小指标（如心理教师津贴），避免干扰日常津贴补贴余额。`)
  }
  const ambiguousCount = parsed.filter((item) => item.ambiguous30102 && !item.isSpecialSubItem).length
  if (ambiguousCount > 0) {
    warnings.push(
      `检测到 ${ambiguousCount} 条年中追加 30102 指标未写明“提租补贴”或“津贴补贴”，系统已按金额预判归属，您可在「调整指标归属」中一键核对切换。`
    )
  }

  return {
    filePath: meta.filePath,
    fileName: meta.fileName,
    unitCode,
    unitName,
    formatType,
    hasInitialBudget,
    filteredOutCount,
    warnings,
    rows: parsed
  }
}

/** 合并《一般用款计划录入》与《直接支付录入》（或单表《单位指标支出进度明细表》），并保留用户手工调整过的归属与剔除状态。 */
export function mergeBudgetIndicatorData(
  planIndicator: BudgetIndicatorImportResult | null,
  balanceIndicator: BudgetIndicatorImportResult | null,
  previousRows: ParsedBudgetIndicatorRow[] = []
): ParsedBudgetIndicatorRow[] {
  const overrideByKey = new Map<string, { subjectKey: PersonnelBudgetSubjectKey | null; excluded: boolean }>()
  for (const row of previousRows) {
    overrideByKey.set(row.rowKey, { subjectKey: row.subjectKey, excluded: row.excluded })
  }

  const applyOverride = (row: ParsedBudgetIndicatorRow): ParsedBudgetIndicatorRow => {
    const prev = overrideByKey.get(row.rowKey)
    if (!prev) return { ...row }
    return {
      ...row,
      subjectKey: prev.subjectKey,
      excluded: prev.excluded
    }
  }

  if (planIndicator?.formatType === 'progress') {
    return planIndicator.rows.map(applyOverride)
  }

  if (planIndicator && balanceIndicator) {
    const merged = planIndicator.rows.map((row) => ({
      ...applyOverride(row),
      planAvailableBalance: 0,
      paidAmount: 0,
      availableBalance: row.unplannedBalance
    }))

    const findMatch = (bal: ParsedBudgetIndicatorRow): ParsedBudgetIndicatorRow | undefined => {
      if (bal.indicatorId) {
        const byId = merged.find((r) => r.indicatorId && r.indicatorId === bal.indicatorId)
        if (byId) return byId
      }
      const byKey = merged.find((r) => r.rowKey === bal.rowKey)
      if (byKey) return byKey
      return merged.find(
        (r) =>
          r.docNo === bal.docNo &&
          r.econCode === bal.econCode &&
          Math.abs(r.allocatedAmount - bal.allocatedAmount) < 0.01
      )
    }

    for (const bal of balanceIndicator.rows) {
      const target = findMatch(bal)
      if (target) {
        target.planAvailableBalance = roundMoney(target.planAvailableBalance + bal.planAvailableBalance)
        target.paidAmount = roundMoney(target.paidAmount + bal.paidAmount)
        target.availableBalance = roundMoney(target.unplannedBalance + target.planAvailableBalance)
      } else {
        merged.push(applyOverride(bal))
      }
    }
    return merged
  }

  if (planIndicator) {
    return planIndicator.rows.map(applyOverride)
  }
  if (balanceIndicator) {
    return balanceIndicator.rows.map(applyOverride)
  }
  return []
}

function inferIndicatorSubjectFromVoucherRow(
  indicatorSummary: string,
  projectName: string,
  voucherEconCode: string,
  indicatorAmount: number
): PersonnelBudgetSubjectKey | null {
  const combined = `${indicatorSummary} ${projectName}`
  if (/合同教师/.test(combined)) return 'contractTeacher'
  if (/退休/.test(combined) && /提租|住房补贴|退休费/.test(combined)) return 'retiredRentSubsidy'
  if (/遗属/.test(combined)) return 'survivorSubsidy'
  if (/提租补贴/.test(combined)) return 'rentSubsidy'
  if (/基本工资/.test(indicatorSummary)) return 'baseSalary'
  if (/绩效工资/.test(indicatorSummary)) return 'performance'
  if (/津贴补贴|心理教师/.test(indicatorSummary)) return 'allowance'
  if (/基本养老保险|养老保险/.test(combined)) return 'pension'
  if (/职业年金/.test(combined)) return 'annuity'
  if (/基本医疗保险|医疗保险/.test(combined)) return 'medical'
  if (/其他社会保障|其他社会保险/.test(combined)) return 'otherInsurance'
  if (/住房公积金/.test(combined)) return 'housingFund'

  if (voucherEconCode === '30102') {
    return indicatorAmount >= 200000 ? 'rentSubsidy' : 'allowance'
  }
  return mapEconCodeToSubjectKey(voucherEconCode, projectName, indicatorSummary).subjectKey
}

function inferActualSubjectFromPaymentSummary(
  summary: string,
  indicatorSubject: PersonnelBudgetSubjectKey | null,
  voucherSubject: PersonnelBudgetSubjectKey | null
): {
  subject: PersonnelBudgetSubjectKey | null
  hasPersonalInUnitIndicator: boolean
  isNonCentralDirectPay: boolean
} {
  const s = summary.trim()
  const hasPersonalInUnitIndicator =
    /单位及部分个人|单位及个人|单位和个人/.test(s) &&
    indicatorSubject !== null &&
    ['pension', 'annuity', 'medical', 'otherInsurance', 'housingFund'].includes(indicatorSubject)

  if (/退休/.test(s) && /提租|住房补贴/.test(s)) {
    return { subject: 'retiredRentSubsidy', hasPersonalInUnitIndicator, isNonCentralDirectPay: false }
  }
  if (/遗属/.test(s)) {
    return { subject: 'survivorSubsidy', hasPersonalInUnitIndicator, isNonCentralDirectPay: false }
  }
  if (/住房补贴|提租补贴/.test(s)) {
    return { subject: 'rentSubsidy', hasPersonalInUnitIndicator, isNonCentralDirectPay: false }
  }
  if (/津贴补贴实发|津贴补贴/.test(s)) {
    return { subject: 'allowance', hasPersonalInUnitIndicator, isNonCentralDirectPay: false }
  }
  if (/奖励性绩效|班主任津贴|基础性绩效|绩效工资/.test(s)) {
    return { subject: 'performance', hasPersonalInUnitIndicator, isNonCentralDirectPay: false }
  }
  if (/基本工资实发/.test(s)) {
    return { subject: 'baseSalary', hasPersonalInUnitIndicator, isNonCentralDirectPay: false }
  }
  if (/个人所得税|个税/.test(s)) {
    return { subject: 'baseSalary', hasPersonalInUnitIndicator, isNonCentralDirectPay: false }
  }

  if (/(养老|职业年金|年金|医保|医疗|失业|工伤|公积金|五险).*个人/.test(s) && !/单位/.test(s)) {
    return { subject: 'baseSalary', hasPersonalInUnitIndicator, isNonCentralDirectPay: false }
  }

  if (/住房公积金.*单位|单位.*住房公积金/.test(s)) {
    return { subject: 'housingFund', hasPersonalInUnitIndicator, isNonCentralDirectPay: false }
  }
  if (/养老保险.*单位|单位.*养老保险/.test(s)) {
    return { subject: 'pension', hasPersonalInUnitIndicator, isNonCentralDirectPay: false }
  }
  if (/职业年金.*单位|单位.*职业年金/.test(s)) {
    return { subject: 'annuity', hasPersonalInUnitIndicator, isNonCentralDirectPay: false }
  }
  if (/(医保|医疗|生育).*单位|生育保险/.test(s)) {
    return { subject: 'medical', hasPersonalInUnitIndicator, isNonCentralDirectPay: false }
  }
  if (/(工伤|失业).*单位|工伤保险/.test(s)) {
    return { subject: 'otherInsurance', hasPersonalInUnitIndicator, isNonCentralDirectPay: false }
  }

  if (/住房公积金/.test(s)) {
    if (indicatorSubject === 'baseSalary') {
      return { subject: 'baseSalary', hasPersonalInUnitIndicator, isNonCentralDirectPay: false }
    }
    return { subject: 'housingFund', hasPersonalInUnitIndicator, isNonCentralDirectPay: false }
  }
  if (/养老职金|五险及职业年金|医保工伤失业/.test(s)) {
    if (
      indicatorSubject === 'baseSalary' ||
      indicatorSubject === 'pension' ||
      indicatorSubject === 'annuity' ||
      indicatorSubject === 'medical' ||
      indicatorSubject === 'otherInsurance'
    ) {
      return { subject: indicatorSubject, hasPersonalInUnitIndicator, isNonCentralDirectPay: false }
    }
    return { subject: voucherSubject ?? 'pension', hasPersonalInUnitIndicator, isNonCentralDirectPay: false }
  }

  const isNonCentralDirectPay =
    /工资/.test(s) && !/工资汇总|绩效|津贴|补贴|代扣|公积金|养老|医保|个税/.test(s)
  if (isNonCentralDirectPay) {
    return { subject: 'baseSalary', hasPersonalInUnitIndicator, isNonCentralDirectPay: true }
  }

  return { subject: voucherSubject ?? indicatorSubject, hasPersonalInUnitIndicator, isNonCentralDirectPay: false }
}

function looksLikeIndividualPayee(payee: string): boolean {
  const trimmed = payee.trim()
  return /^[\u4e00-\u9fa5·]{2,4}$/.test(trimmed)
}

/** 纯分析函数：解析《集中支付凭证明细查询表》并执行 4 类串科体检。 */
export function analyzeCentralizedPaymentVouchersFromRows(
  rows: unknown[][],
  meta: { filePath: string; fileName: string }
): CrossSubjectAuditResult {
  const found = findHeaderRow(
    rows,
    (headers) =>
      headers.includes(normalizeHeader('凭证编号')) &&
      headers.includes(normalizeHeader('部门支出经济分类')) &&
      headers.includes(normalizeHeader('支付金额')) &&
      (headers.includes(normalizeHeader('指标摘要')) || headers.includes(normalizeHeader('指标文号')))
  )
  if (!found) {
    throw new Error('未能识别为《集中支付凭证明细查询表》（缺少凭证编号、部门支出经济分类、支付金额或指标摘要列）')
  }

  const { headerRowIndex, headers } = found
  const colVoucherNo = findColIndex(headers, ['凭证编号'])
  const colFundingSource = findColIndex(headers, ['经费来源'])
  const colEcon = findColIndex(headers, ['部门支出经济分类'])
  const colProject = findColIndex(headers, ['项目名称', '预算项目'])
  const colAmount = findColIndex(headers, ['支付金额'])
  const colPayDate = findColIndex(headers, ['支付日期', '清算日期'])
  const colPayee = findColIndex(headers, ['收款人名称'])
  const colSummary = findColIndex(headers, ['摘要', '用途'])
  const colDocNo = findColIndex(headers, ['指标文号'])
  const colIndicatorAmount = findColIndex(headers, ['指标金额'])
  const colIndicatorSummary = findColIndex(headers, ['指标摘要', '指标说明'])
  const colFundNature = findColIndex(headers, ['资金性质'])

  const byIndicatorSubject = createZeroSubjectMap()
  const byActualSubject = createZeroSubjectMap()
  const edgeMap = new Map<string, CrossSubjectTransferEdge>()
  const issues: CrossSubjectAuditIssue[] = []

  let totalVoucherRows = 0
  let personnelVoucherRows = 0
  let refundRowCount = 0
  let crossSubjectAmount = 0

  for (let i = headerRowIndex + 1; i < rows.length; i += 1) {
    const row = rows[i] ?? []
    const voucherNo = colVoucherNo >= 0 ? text(row[colVoucherNo]) : ''
    const amount = colAmount >= 0 ? parseMoney(row[colAmount]) : 0
    const projectName = colProject >= 0 ? text(row[colProject]) : ''
    if (!voucherNo || /^(总计|合计)$/.test(projectName)) continue

    totalVoucherRows += 1

    const fundNature = colFundNature >= 0 ? text(row[colFundNature]) : ''
    const fundingSource = colFundingSource >= 0 ? text(row[colFundingSource]) : ''
    const econRaw = colEcon >= 0 ? text(row[colEcon]) : ''
    const { code: econCode, name: econName } = extractEconCode(econRaw)
    const indicatorSummary = colIndicatorSummary >= 0 ? text(row[colIndicatorSummary]) : ''
    const indicatorAmount = colIndicatorAmount >= 0 ? parseMoney(row[colIndicatorAmount]) : 0

    if (isNonPublicFinance(fundNature, fundingSource) || !isPersonnelEconCode(econCode, projectName, indicatorSummary)) {
      continue
    }

    personnelVoucherRows += 1
    const summary = colSummary >= 0 ? text(row[colSummary]) : ''
    const payee = colPayee >= 0 ? text(row[colPayee]) : ''
    const payDate = colPayDate >= 0 ? text(row[colPayDate]).slice(0, 10) : ''
    const indicatorDocNo = colDocNo >= 0 ? text(row[colDocNo]) : ''

    const indicatorSubject = inferIndicatorSubjectFromVoucherRow(
      indicatorSummary,
      projectName,
      econCode,
      indicatorAmount
    )
    const voucherMapped = mapEconCodeToSubjectKey(econCode, projectName, indicatorSummary)
    const voucherSubject =
      econCode === '30102' && indicatorSubject && (indicatorSubject === 'allowance' || indicatorSubject === 'rentSubsidy')
        ? indicatorSubject
        : voucherMapped.subjectKey

    const inferred = inferActualSubjectFromPaymentSummary(summary, indicatorSubject, voucherSubject)
    const actualSubject = inferred.subject ?? voucherSubject ?? indicatorSubject

    if (indicatorSubject) {
      byIndicatorSubject[indicatorSubject] = roundMoney(byIndicatorSubject[indicatorSubject] + amount)
    }
    if (actualSubject) {
      byActualSubject[actualSubject] = roundMoney(byActualSubject[actualSubject] + amount)
    }

    if (amount < 0 || /^退/.test(voucherNo)) {
      refundRowCount += 1
      continue
    }
    if (amount === 0) continue

    const isExplicitMismatch =
      indicatorSubject !== null &&
      voucherSubject !== null &&
      indicatorSubject !== voucherSubject &&
      !(indicatorSubject === 'rentSubsidy' && econCode === '30102') &&
      !(indicatorSubject === 'allowance' && econCode === '30102')

    const isImplicitMismatch =
      !isExplicitMismatch &&
      indicatorSubject !== null &&
      actualSubject !== null &&
      indicatorSubject !== actualSubject

    if (isExplicitMismatch || isImplicitMismatch) {
      crossSubjectAmount = roundMoney(crossSubjectAmount + amount)
      if (indicatorSubject && actualSubject && indicatorSubject !== actualSubject) {
        const edgeKey = `${indicatorSubject}->${actualSubject}`
        const existing = edgeMap.get(edgeKey)
        if (existing) {
          existing.amount = roundMoney(existing.amount + amount)
          existing.count += 1
        } else {
          edgeMap.set(edgeKey, {
            fromSubjectKey: indicatorSubject,
            toSubjectKey: actualSubject,
            amount,
            count: 1
          })
        }
      }
      const fromLabel = indicatorSubject ? subjectLabelByKey[indicatorSubject] : indicatorSummary
      const toLabel = actualSubject ? subjectLabelByKey[actualSubject] : econName
      issues.push({
        id: `${voucherNo}-${i}`,
        kind: isExplicitMismatch ? 'explicit-mismatch' : 'implicit-summary-mismatch',
        severity: 'high',
        voucherNo,
        payDate,
        amount,
        payee,
        summary,
        indicatorDocNo,
        indicatorSummary,
        indicatorSubjectKey: indicatorSubject,
        voucherEconCode: econCode,
        voucherEconName: econName,
        actualSubjectKey: actualSubject,
        reason: isExplicitMismatch
          ? `显性串科：从「${fromLabel}」指标列支了「${econCode} ${econName}」（实际用途：${toLabel}）`
          : `隐性串科：从「${fromLabel}」指标列支，但摘要显示实际用于「${toLabel}」`
      })
    } else if (inferred.hasPersonalInUnitIndicator) {
      issues.push({
        id: `${voucherNo}-${i}`,
        kind: 'personal-in-unit-indicator',
        severity: 'medium',
        voucherNo,
        payDate,
        amount,
        payee,
        summary,
        indicatorDocNo,
        indicatorSummary,
        indicatorSubjectKey: indicatorSubject,
        voucherEconCode: econCode,
        voucherEconName: econName,
        actualSubjectKey: actualSubject,
        reason: `单位指标混付个人扣款：摘要含「单位及部分个人」，个人代扣部分应严格走 30101 基本工资指标`
      })
    } else if (inferred.isNonCentralDirectPay && looksLikeIndividualPayee(payee)) {
      issues.push({
        id: `${voucherNo}-${i}`,
        kind: 'non-central-direct-pay',
        severity: 'info',
        voucherNo,
        payDate,
        amount,
        payee,
        summary,
        indicatorDocNo,
        indicatorSummary,
        indicatorSubjectKey: indicatorSubject,
        voucherEconCode: econCode,
        voucherEconName: econName,
        actualSubjectKey: actualSubject,
        reason: `未进统发零星单笔直付（收款人：${payee}），预测全年支出时请确认是否需在手工调整中纳入月标准`
      })
    }
  }

  const transferEdges = Array.from(edgeMap.values()).sort((a, b) => b.amount - a.amount)
  const recommendations: string[] = []
  const highIssues = issues.filter((item) => item.severity === 'high')
  const personalMixIssues = issues.filter((item) => item.kind === 'personal-in-unit-indicator')
  const directPayIssues = issues.filter((item) => item.kind === 'non-central-direct-pay')

  if (highIssues.length === 0 && personalMixIssues.length === 0) {
    recommendations.push('本年度人员经费集中支付流水未发现跨科目串科或单位指标混付个人扣款情况，执行口径规范。')
  } else {
    if (transferEdges.length > 0) {
      const top = transferEdges.slice(0, 3)
      for (const edge of top) {
        recommendations.push(
          `「${subjectLabelByKey[edge.toSubjectKey]}」借用了「${subjectLabelByKey[edge.fromSubjectKey]}」指标共 ${edge.count} 笔、合计 ${edge.amount.toLocaleString('zh-CN', { minimumFractionDigits: 2 })} 元，下年应在「${subjectLabelByKey[edge.toSubjectKey]}」余额低于 1～2 个月标准前提前申请追加。`
        )
      }
    }
    if (personalMixIssues.length > 0) {
      recommendations.push(
        `发现 ${personalMixIssues.length} 笔单位五险一金指标混付个人扣款（摘要含“单位及部分个人”），下年请严格拆分：单位部分走 30108/30109/30110/30112/30113，个人代扣统一走 30101 基本工资。`
      )
    }
  }
  if (directPayIssues.length > 0) {
    const names = Array.from(new Set(directPayIssues.map((item) => item.payee))).join('、')
    recommendations.push(
      `发现 ${directPayIssues.length} 笔未进统发的个人零星直付工资（涉及：${names}），请在预测表「手工调整」列补足，避免全年缺口少算。`
    )
  }

  return {
    filePath: meta.filePath,
    fileName: meta.fileName,
    totalVoucherRows,
    personnelVoucherRows,
    refundRowCount,
    issueCount: issues.length,
    crossSubjectAmount,
    byIndicatorSubject,
    byActualSubject,
    transferEdges,
    issues,
    recommendations
  }
}
