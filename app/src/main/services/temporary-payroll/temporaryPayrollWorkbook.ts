import * as XLSX from 'xlsx'
import { readExternalWorkbook } from '../readExternalWorkbook'
import { normalizeHeader, normalizeIdCard, num, text } from '../monthly-payroll/monthlyPayrollUtils'
import type { CellValue } from '../monthly-payroll/monthlyPayrollTypes'
import { computeTemporaryPayrollLedgerRowTotals, type TemporaryPayrollAmountSources } from '../../../shared/temporaryPayrollLedger'
import {
  roundCent,
  validateTemporaryPayrollRow,
  type CoverageFlagKey,
  type InsuranceItemKey,
  type TemporaryEarningField,
  type TemporaryOtherDeductionField,
  type TemporaryPayrollIssue,
  type TemporaryPayrollRow
} from '../../../shared/temporaryPayroll'

/**
 * 临时人员月度工资表（统一模板 v1.0）解析。
 *
 * 模板结构：标题行 → 表头信息行（单位名称 / 所属月份 / 填表人）→ 填报说明 → 分组表头 →
 * 合计行 → **列名行** → 数据行，并预留约 100 行空白。所以：
 *
 *   - 列名行按「姓名 + 证件号码」定位，不按固定行号——模板改版加一行说明就会错位；
 *   - 合计行在列名行**上面**，不会混进数据；
 *   - 预留空行必须整行跳过，否则 100 个空人会进库，人数关卡当场挂掉。
 *
 * 金额缺失沿用原核对小计的 0 存储，但同时逐格保存 missing/imported，台账读取为
 * 空白或明确金额；单位七项和个人实发分别核算，不把缺失推算成已核定金额。
 */

/** 列名 → 工资收入字段。 */
const EARNING_COLUMNS: ReadonlyArray<[string, TemporaryEarningField]> = [
  ['基本工资', 'basicSalary'],
  ['津贴补贴', 'allowance'],
  ['绩效工资', 'performance'],
  ['加班延时补助', 'overtime'],
  ['其他工资', 'otherSalary'],
  ['补发工资', 'backPay']
]

/** 列名 → 个人承担险种。 */
const PERSONAL_COLUMNS: ReadonlyArray<[string, InsuranceItemKey]> = [
  ['养老个人', 'pension-enterprise'],
  ['基本医疗个人', 'medical-basic'],
  ['大额医疗个人', 'medical-large'],
  ['失业个人', 'unemployment'],
  ['公积金个人', 'housing']
]

/** 列名 → 单位承担险种。工伤、生育只在这一侧出现。 */
const EMPLOYER_COLUMNS: ReadonlyArray<[string, InsuranceItemKey]> = [
  ['养老单位', 'pension-enterprise'],
  ['基本医疗单位', 'medical-basic'],
  ['大额医疗单位', 'medical-large'],
  ['失业单位', 'unemployment'],
  ['工伤单位', 'injury'],
  ['生育单位', 'maternity'],
  ['公积金单位', 'housing']
]

const OTHER_DEDUCTION_COLUMNS: ReadonlyArray<[string, TemporaryOtherDeductionField]> = [
  ['个税', 'personalTax'],
  ['考勤扣款', 'attendanceDeduction'],
  ['补扣工资', 'backDeduction'],
  ['其他扣款', 'otherDeduction']
]

const COVERAGE_COLUMNS: ReadonlyArray<[string, CoverageFlagKey]> = [
  ['是否参加养老保险', 'pension'],
  ['是否参加医疗保险', 'medical'],
  ['是否参加失业保险', 'unemployment'],
  ['是否参加工伤保险', 'injury'],
  ['是否参加生育保险', 'maternity'],
  ['是否参加公积金', 'housing']
]

const BASE_COLUMNS: ReadonlyArray<[readonly string[], CoverageFlagKey]> = [
  [['养老基数（选填）', '养老基数'], 'pension'],
  [['医疗基数（选填）', '医疗基数'], 'medical'],
  [['失业基数（选填）', '失业基数'], 'unemployment'],
  [['工伤基数（选填）', '工伤基数'], 'injury'],
  [['生育基数（选填）', '生育基数'], 'maternity'],
  [['公积金基数（选填）', '公积金基数'], 'housing']
]

export interface TemporaryPayrollWorkbookResult {
  /** 表头填写的所属月份，YYYY-MM；表里没有这一格时为空串。 */
  period: string
  /** 标题原文，例如「沭阳塘沟高级中学校聘人员9月份工资表」。 */
  title: string
  /**
   * 从标题里认出的月份数字（1-12），认不出为 0。
   *
   * 精简后的模板没有「所属月份」格位，月份只写在标题里、而且不带年份。所以它不作为
   * 期间来源，只用来交叉校验——挡住「把上个月的表又交回来」。
   */
  titleMonth: number
  unitName: string
  preparedBy: string
  reviewedBy: string
  rows: TemporaryPayrollRow[]
  /** 每人各险种缴费基数；只留存，不参与计算。 */
  basesByRow: Array<Partial<Record<CoverageFlagKey, number>>>
  /** 每人的部门与银行账号，下发模板要按这个回填。 */
  profilesByRow: Array<{
    department: string; bankAccount: string; jobTitle?: string; businessType?: string;
    bankName?: string; taxIncomeCategory?: string
  }>
  /** 明确填写 0 与未提供列/空白格分别标记；可选仅兼容既有解析测试替身。 */
  amountSourcesByRow?: TemporaryPayrollAmountSources[]
  netAmountsByRow?: Array<{ preTaxNetPay: number | null; netHousingIncluded: boolean | null }>
  /** v3收入是扣险后金额；缺税可保存为待核实，不能退回应发扣险算法。 */
  compactNetBasis?: boolean
  /** 模板里有没有六个参保开关。没有时参保人数口径降级，见 `isInsured`。 */
  hasCoverageFlags: boolean
  /** 跳过的空白预留行数，用于导入预览如实说明。 */
  skippedBlankRows: number
  issues: TemporaryPayrollIssue[]
}

export async function parseTemporaryPayrollWorkbook(filePath: string, options: { deferDeclaredTotals?: boolean } = {}): Promise<TemporaryPayrollWorkbookResult> {
  const workbook = await readExternalWorkbook(filePath, { cellDates: false, type: 'buffer' })
  const sheetName =
    workbook.SheetNames.find((name) => normalizeHeader(name).includes('临时人员工资')) ?? workbook.SheetNames[0]
  const sheet = sheetName ? workbook.Sheets[sheetName] : undefined
  if (!sheet) throw new Error('临时人员工资表没有可读取的工作表')
  // 月份是个日期单元格，显示成 9/1/26 这类本地格式；要拿到底层序列值才能可靠还原，
  // 所以额外读一份未格式化的原值。
  return parseTemporaryPayrollSheet(sheetToAoa(sheet), sheetToAoa(sheet, true), options)
}

/**
 * 纯解析：只吃二维单元格数组，便于用真实样本做回归而不碰文件 IO。
 *
 * @param rows 显示值（`raw: false`）
 * @param rawRows 未格式化的原值（`raw: true`），只用于还原日期单元格；不给也能跑
 */
export function parseTemporaryPayrollSheet(
  rows: CellValue[][],
  rawRows?: CellValue[][],
  options: { deferDeclaredTotals?: boolean } = {}
): TemporaryPayrollWorkbookResult {
  const headerIndex = findHeaderRow(rows, ['姓名', '证件号码'])
  if (headerIndex < 0) throw new Error('临时人员工资表缺少「姓名」或「证件号码」列名行')

  const headers = resolveHeaders(rows, headerIndex)
  const column = (...candidates: string[]): number => findHeaderIndex(headers, candidates)

  const compactNetBasis = column('月份') >= 0 && column('实发合计') >= 0 && column('基本工资') >= 0 && column('其他工资') >= 0
  const rowPeriodIndex = column('月份')
  const rowPeriods = new Set<string>()
  const preTaxNetIndex = column('本月实发数', '扣五险后个税前金额')
  const netHousingIndex = column('本月实发数已扣公积金')
  const netAmountsByRow: NonNullable<TemporaryPayrollWorkbookResult['netAmountsByRow']> = []
  const nameIndex = column('姓名')
  const idCardIndex = column('证件号码')
  const earningIndexes = EARNING_COLUMNS.map(([label, field]) => [column(label), field] as const)
  const personalIndexes = PERSONAL_COLUMNS.map(([label, item]) => [column(label), item] as const)
  const employerIndexes = EMPLOYER_COLUMNS.map(([label, item]) => [column(label), item] as const)
  const otherIndexes = OTHER_DEDUCTION_COLUMNS.map(([label, field]) => [column(label), field] as const)
  const coverageIndexes = COVERAGE_COLUMNS.map(([label, flag]) => [column(label), flag] as const)
  const baseIndexes = BASE_COLUMNS.map(([labels, flag]) => [column(...labels), flag] as const)

  // 工资项按模板实际有哪些列读：精简版只有「基本工资 + 补发工资」，早期模板有六项。
  // 全部缺失才报错——一列工资都没有的表不是工资表。
  if (preTaxNetIndex < 0 && earningIndexes.every(([at]) => at < 0)) {
    throw new Error(`临时人员工资表没有任何工资收入列（应至少有 ${EARNING_COLUMNS.map(([label]) => label).join(' / ')} 之一）`)
  }

  const grossIndex = column('应发合计')
  const deductionTotalIndex = column('代扣合计')
  const netIndex = column('实发工资', '实发合计')
  const remarkIndex = column('备注及扣款说明', '备注')
  const departmentIndex = column('部门', '部门或年级')
  // 合计行的「合　计」写在序号列，不在姓名列。
  const totalMarkerIndex = column('序号')
  const bankAccountIndex = column('银行账号')
  const profileIndexes = [
    ['jobTitle', column('岗位', '职务', '岗位名称')],
    ['businessType', column('业务类别', '人员类别')],
    ['bankName', column('开户银行', '银行名称')],
    ['taxIncomeCategory', column('所得项目', '个税所得类别')]
  ] as const

  const title = rows
    .slice(0, headerIndex)
    .map((row) => (row ?? []).map((cell) => text(cell)).find((value) => value.length > 4) ?? '')
    .find((value) => value.length > 4) ?? ''

  const parsed: TemporaryPayrollRow[] = []
  const bases: Array<Partial<Record<CoverageFlagKey, number>>> = []
  const profiles: TemporaryPayrollWorkbookResult['profilesByRow'] = []
  const amountSourcesByRow: TemporaryPayrollAmountSources[] = []
  const issues: TemporaryPayrollIssue[] = []
  let skippedBlankRows = 0

  for (let index = headerIndex + 1; index < rows.length; index += 1) {
    const row = rows[index] ?? []
    const name = text(row[nameIndex])
    const idCard = normalizeIdCard(row[idCardIndex])

    const earnings: Partial<Record<TemporaryEarningField, number>> = {}
    for (const [at, field] of earningIndexes) if (at >= 0) earnings[field] = roundCent(num(row[at]))
    const personalInsurance: Partial<Record<InsuranceItemKey, number>> = {}
    for (const [at, item] of personalIndexes) if (at >= 0) personalInsurance[item] = roundCent(num(row[at]))
    const employerInsurance: Partial<Record<InsuranceItemKey, number>> = {}
    for (const [at, item] of employerIndexes) if (at >= 0) employerInsurance[item] = roundCent(num(row[at]))
    const otherDeductions: Partial<Record<TemporaryOtherDeductionField, number>> = {}
    for (const [at, field] of otherIndexes) if (at >= 0) otherDeductions[field] = roundCent(num(row[at]))

    const compactWageColumns = [column('基本工资'), column('其他工资')]
    const compactNet = compactNetBasis && compactWageColumns.some(at => hasValue(row[at]))
      // 与 v3 的 SUM(基本工资:其他工资) 一致；原明细的 missing 标记仍保留。
      ? compactWageColumns.filter(at => hasValue(row[at])).reduce((sum, at) => sum + Number(text(row[at]).replace(/,/g, '')), 0) : null
    const netValue = compactNetBasis ? compactNet : preTaxNetIndex >= 0 && hasValue(row[preTaxNetIndex]) ? Number(text(row[preTaxNetIndex]).replace(/,/g, '')) : null
    const anyAmount = (preTaxNetIndex >= 0 && hasValue(row[preTaxNetIndex])) || [
      ...Object.values(earnings),
      ...Object.values(personalInsurance),
      ...Object.values(employerInsurance),
      ...Object.values(otherDeductions)
    ].some((value) => value !== 0)

    // 模板预留的空白行：无姓名、无证件号码、无任何金额，整行跳过。
    if (!name && !idCard && !anyAmount) {
      skippedBlankRows += 1
      continue
    }

    /**
     * **没有姓名就不是人。**
     *
     * 模板把合计行放在数据行**下方**，「合　计」写在序号列而不是姓名列。之前只判断
     * 「姓名含合计」，空白模板侥幸躲过（金额全是 0，被当空行跳掉），一旦填上真实金额，
     * 合计行就会变成最后一个「人」——人数多一个、金额整整翻一倍，而且核对时看不出来。
     *
     * 所以改成按姓名判断：无姓名一律不算人。序号列写着合计的静默跳过；既没姓名、
     * 序号列也看不出是合计、却带着金额的行，记一条提示而不是悄悄丢掉——那多半是
     * 填串了行。
     */
    if (!name) {
      const marker = totalMarkerIndex >= 0 ? text(row[totalMarkerIndex]) : ''
      if (!anyAmount || /合\s*计|小\s*计|总\s*计/.test(marker)) {
        skippedBlankRows += 1
        continue
      }
      issues.push({
        rowIndex: index + 1,
        code: 'missing-identity',
        message: '这一行没有姓名却有金额，已跳过；如果是数据行请补上姓名，如果是合计行请放在数据区之外'
      })
      continue
    }
    // 姓名列直接写着合计的也不能当人处理。
    if (/合\s*计|小\s*计|总\s*计/.test(name)) continue

    if (rowPeriodIndex >= 0) {
      const rawPeriod = text(row[rowPeriodIndex])
      const period = /^\d{6}$/.test(rawPeriod) ? parsePeriodText(rawPeriod) : ''
      if (!period) throw new Error(`第 ${index + 1} 行所属月份应填写六位年月，如 202609`)
      rowPeriods.add(period)
    }
    const amountSources: TemporaryPayrollAmountSources = {}
    for (const [group, indexes] of [
      ['earnings', earningIndexes], ['personalInsurance', personalIndexes],
      ['employerInsurance', employerIndexes], ['otherDeductions', otherIndexes], ['bases', baseIndexes]
    ] as const) {
      for (const [at, key] of indexes) {
        const supplied = at >= 0 && hasValue(row[at])
        amountSources[`${group}.${key}`] = supplied ? 'imported' : 'missing'
        if (supplied && !Number.isFinite(Number(text(row[at]).replace(/,/g, '')))) {
          issues.push({ rowIndex: index + 1, code: 'invalid-amount', message: `${group}.${key} 不是有效金额，请填数字或留空` })
        }
      }
    }

    const coverage: Partial<Record<CoverageFlagKey, boolean>> = {}
    for (const [at, flag] of coverageIndexes) {
      if (at < 0) continue
      const value = parseYesNo(row[at])
      if (value !== undefined) coverage[flag] = value
    }
    const base: Partial<Record<CoverageFlagKey, number>> = {}
    for (const [at, flag] of baseIndexes) {
      if (at < 0) continue
      const value = roundCent(num(row[at]))
      if (hasValue(row[at])) base[flag] = value
    }

    if (netValue != null && (!Number.isFinite(netValue) || netValue < 0 || netValue > Number.MAX_SAFE_INTEGER / 100)) issues.push({rowIndex:index+1,code:'invalid-amount',message:'本月实发数必须是非负数字'})
    if (compactNetBasis) {
      for (const key of ['attendanceDeduction', 'backDeduction', 'otherDeduction'] as const) {
        otherDeductions[key] = 0
        amountSources['otherDeductions.' + key] = 'imported'
      }
    }
    const netHousingIncluded = compactNetBasis ? true : netHousingIndex >= 0 ? parseYesNo(row[netHousingIndex]) : undefined
    if (netHousingIndex >= 0 && hasValue(row[netHousingIndex]) && netHousingIncluded === undefined) {
      issues.push({rowIndex:index+1,code:'invalid-amount',message:'本月实发数已扣公积金须明确填写是或否；空白保留原值，不能填写不明确口径'})
    }
    netAmountsByRow.push({preTaxNetPay: netValue == null ? null : roundCent(netValue), netHousingIncluded: netHousingIncluded ?? null})
    const record: TemporaryPayrollRow = {
      // 行号按工作表实际行号（1 基），报错时用户能直接定位。
      rowIndex: index + 1,
      name,
      idCard,
      earnings,
      personalInsurance,
      employerInsurance,
      otherDeductions,
      coverage,
      declaredGrossPay: grossIndex >= 0 && hasValue(row[grossIndex]) ? roundCent(num(row[grossIndex])) : undefined,
      declaredDeductionTotal:
        !compactNetBasis && deductionTotalIndex >= 0 && hasValue(row[deductionTotalIndex])
          ? roundCent(num(row[deductionTotalIndex]))
          : undefined,
      declaredNetPay: netIndex >= 0 && hasValue(row[netIndex]) ? roundCent(num(row[netIndex])) : undefined,
      remark: remarkIndex >= 0 ? text(row[remarkIndex]) : ''
    }
    profiles.push({
      department: departmentIndex >= 0 ? text(row[departmentIndex]) : '',
      bankAccount: bankAccountIndex >= 0 ? text(row[bankAccountIndex]) : '',
      ...Object.fromEntries(profileIndexes.filter(([, at]) => at >= 0).map(([key, at]) => [key, text(row[at])]))
    })

    parsed.push(record)
    bases.push(base)
    amountSourcesByRow.push(amountSources)
    const validationRecord = options.deferDeclaredTotals
      ? { ...record, declaredGrossPay: undefined, declaredDeductionTotal: undefined, declaredNetPay: undefined }
      : netValue == null ? record : { ...record, declaredDeductionTotal: undefined, declaredNetPay: undefined }
    issues.push(...validateTemporaryPayrollRow(validationRecord))
    if (!options.deferDeclaredTotals && netValue != null && Number.isFinite(netValue) && netValue >= 0) {
      const nullable = <K extends string>(group: string, values: Partial<Record<K, number>>): Partial<Record<K, number | null>> => {
        const result: Partial<Record<K, number | null>> = {}
        for (const key in values) result[key] = amountSources[group + '.' + key] === 'missing' ? null : values[key]
        return result
      }
      const totals = computeTemporaryPayrollLedgerRowTotals({
        ...record, department: '', jobTitle: '', businessType: '', bankName: '', bankAccount: '',
        taxIncomeCategory: '', remark: record.remark ?? '', bases: base,
        preTaxNetPay: roundCent(netValue), netHousingIncluded: netHousingIncluded ?? null,
        earnings: nullable('earnings', earnings), personalInsurance: nullable('personalInsurance', personalInsurance),
        employerInsurance: nullable('employerInsurance', employerInsurance), otherDeductions: nullable('otherDeductions', otherDeductions)
      })
      for (const [declared, key, code, label] of [
        [record.declaredDeductionTotal, 'deductionTotal', 'deduction-total-mismatch', '代扣合计'],
        [record.declaredNetPay, 'netPay', 'net-pay-mismatch', '实发工资']
      ] as const) {
        if (compactNetBasis && key === 'netPay' && !totals.complete.netPay) continue
        if (declared !== undefined && (!totals.complete[key] || Math.abs(declared - totals[key]) >= 0.005)) {
          issues.push({ rowIndex: index + 1, code, message: label + '与扣五险后个税前口径不一致或口径待核查' })
        }
      }
    }
  }

  if (rowPeriods.size > 1) throw new Error('同一份校聘工资表包含多个所属月份，请按月分别导入')
  const headerPeriod = resolveSheetPeriod(rows, rawRows, headerIndex)
  const rowPeriod = [...rowPeriods][0]
  if (headerPeriod && rowPeriod && headerPeriod !== rowPeriod) throw new Error('表头所属月份与人员行月份不一致')
  return {
    period: rowPeriod || headerPeriod,
    compactNetBasis,
    unitName: readLabeledValue(rows, headerIndex, ['单位名称']),
    preparedBy: readLabeledValue(rows, headerIndex, ['填表人']),
    reviewedBy: readLabeledValue(rows, headerIndex, ['复核人']),
    title,
    titleMonth: readTitleMonth(title),
    rows: parsed,
    basesByRow: bases,
    profilesByRow: profiles,
    amountSourcesByRow,
    netAmountsByRow,
    /** 模板没有参保开关时，参保人数只能退回「金额非零」判断，界面要如实标注这处降级。 */
    hasCoverageFlags: coverageIndexes.some(([at]) => at >= 0),
    skippedBlankRows,
    issues
  }
}

/**
 * 列名行的有效表头。
 *
 * **列名可能是竖向合并的。** 「实发工资」「说明」这两列的标签跨了分组行和列名行两行，
 * 合并之后值只落在最上面那格，列名行读出来是空的——上下都填一遍在界面上太难看，
 * 所以表是这么做的，不是漏填。这里对空列名回退到分组行同列的标签。
 *
 * 但分组标签（「人员与发放信息」「工资收入」这类）是**横向**跨多列的，绝不能当列名。
 * 横向合并在二维数组里只有首列有值、右边为空，所以「右边一列也有值」就说明这个标签
 * 只占一列，那才是竖向合并的列名。
 */
function resolveHeaders(rows: CellValue[][], headerIndex: number): string[] {
  const nameRow = rows[headerIndex] ?? []
  const groupRow = headerIndex > 0 ? rows[headerIndex - 1] ?? [] : []
  return nameRow.map((cell, column) => {
    const own = normalizeHeader(text(cell))
    if (own) return own
    const above = text(groupRow[column])
    if (!above) return ''
    const spansMoreColumns = column + 1 < groupRow.length && !text(groupRow[column + 1])
    return spansMoreColumns ? '' : normalizeHeader(above)
  })
}

/**
 * 表里的所属月份。
 *
 * 模板已经没有「所属月份」标签格了，月份是列名行上方单独一格的**日期**。所以：
 * 先按标签找（老模板），找不到就在列名行以上扫一遍，取第一个能还原成 YYYY-MM 的格子。
 *
 * 扫描只认**带日期格式的格子**：Excel 日期底层是个序列号，如果显示值和原值一模一样，
 * 说明那就是个普通数字，不是日期，跳过——否则表头里随便一个五位数都会被当成月份。
 */
function resolveSheetPeriod(
  rows: CellValue[][],
  rawRows: CellValue[][] | undefined,
  headerIndex: number
): string {
  const labeled = parsePeriodText(readLabeledValue(rows, headerIndex, ['所属月份', '月份']))
  if (labeled) return labeled

  for (let rowAt = 0; rowAt < headerIndex; rowAt += 1) {
    const displayRow = rows[rowAt] ?? []
    const rawRow = rawRows?.[rowAt] ?? []
    for (let columnAt = 0; columnAt < displayRow.length; columnAt += 1) {
      const display = text(displayRow[columnAt])
      if (!display) continue
      // 只认写成日期样子的显示值。`parsePeriodText` 会把裸数字当成 Excel 日期序列号，
      // 所以这里必须先要求有年月分隔符，否则表头里任何一个五位数都会被当成月份。
      if (/[-/年.]/.test(display)) {
        const fromDisplay = parsePeriodText(display)
        if (fromDisplay) return fromDisplay
      }
      const raw = rawRow[columnAt]
      // 显示值和原值一模一样，说明这格没套日期格式，就是个普通数字。
      if (typeof raw !== 'number' || String(raw) === display) continue
      const fromSerial = parsePeriodText(raw)
      if (fromSerial) return fromSerial
    }
  }
  return ''
}

/**
 * 读取「标签 + 右侧取值」式的表头信息。
 *
 * 模板里这些格子是合并单元格，值可能落在标签右边第一格，也可能因为合并落在更右边，
 * 所以向右扫到下一个标签为止，取第一个非空值。
 */
function readLabeledValue(rows: CellValue[][], headerIndex: number, labels: readonly string[]): string {
  const normalizedLabels = labels.map(normalizeHeader)
  for (let rowAt = 0; rowAt < headerIndex; rowAt += 1) {
    const row = rows[rowAt] ?? []
    for (let columnAt = 0; columnAt < row.length; columnAt += 1) {
      const cell = normalizeHeader(text(row[columnAt])).replace(/\*$/, '')
      if (!normalizedLabels.includes(cell)) continue
      for (let scan = columnAt + 1; scan < row.length; scan += 1) {
        const value = text(row[scan])
        if (!value) continue
        // 撞上下一个标签就停：说明本标签的值是空的。
        if (/[*＊]$/.test(value)) return ''
        return value
      }
      return ''
    }
  }
  return ''
}

/** 所属月份统一成 YYYY-MM。接受 2026-09 / 2026/9 / 2026年9月 / Excel 日期序列值。 */
export function parsePeriodText(value: unknown): string {
  const raw = text(value)
  if (!raw) return ''
  if (/^\d{6}$/.test(raw)) {
    const year = Number(raw.slice(0, 4)), month = Number(raw.slice(4))
    return year > 0 && month >= 1 && month <= 12 ? `${year}-${String(month).padStart(2, '0')}` : ''
  }
  const matched = raw.match(/(\d{4})\s*[-/年.]\s*(\d{1,2})/)
  if (matched) {
    const month = Number(matched[2])
    if (month >= 1 && month <= 12) return `${matched[1]}-${String(month).padStart(2, '0')}`
    return ''
  }
  // Excel 日期序列值：1899-12-30 起算。
  const serial = Number(raw)
  if (Number.isFinite(serial) && serial > 20000 && serial < 80000) {
    const date = new Date(Date.UTC(1899, 11, 30) + serial * 86400000)
    return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`
  }
  return ''
}

/** 标题里的「9月份」这类写法。只认月份，标题通常不带年份。 */
export function readTitleMonth(title: string): number {
  const matched = String(title ?? '').match(/(\d{1,2})\s*月/)
  const month = matched ? Number(matched[1]) : 0
  return month >= 1 && month <= 12 ? month : 0
}

/** 参保开关：是 / 否。空白返回 undefined（未填写，不等于未参保）。 */
export function parseYesNo(value: unknown): boolean | undefined {
  const raw = text(value).replace(/\s+/g, '').toLowerCase()
  if (!raw) return undefined
  if (['是', 'y', 'yes', 'true', '1', '√', '✓', '参加'].includes(raw)) return true
  if (['否', 'n', 'no', 'false', '0', '×', '不参加', '未参加'].includes(raw)) return false
  return undefined
}

function hasValue(cell: CellValue): boolean {
  return text(cell) !== ''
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

function sheetToAoa(sheet: XLSX.WorkSheet, raw = false): CellValue[][] {
  return XLSX.utils.sheet_to_json<CellValue[]>(sheet, { header: 1, defval: null, raw })
}
