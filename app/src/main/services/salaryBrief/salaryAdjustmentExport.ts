import { basename } from 'node:path'
import * as XLSX from 'xlsx'
import { getUniqueDataOutputPath } from '../../config/paths'
import { buildBackpayContext } from './salaryBriefAdjustment'
import {
  formatMissingMonthsRange,
  type BackpaySegment,
  type PersonAdjustmentPreview
} from '../../../shared/salaryAdjustmentBackpay'
import type {
  SalaryBriefBackpayPreview,
  SalaryBriefExportChangeDetailInput,
  SalaryBriefExportFiscalBackpayInput,
  SalaryBriefExportResult
} from '../../../shared/types'

/** 20 列《工资变动人员明细表（含身份证号）.xlsx》标准表头（动态带兑现月标签）。 */
export function buildChangeDetailHeaders(cashOutMonthLabel: string): string[] {
  return [
    '序号',
    '姓名',
    '身份证号码',
    '变动类别',
    '岗位工资\n(变动前)',
    '岗位工资\n(变动后)',
    '岗位工资\n变动(元/月)',
    `岗位变动\n月数(含${cashOutMonthLabel})`,
    '薪级工资\n(变动前)',
    '薪级工资\n(变动后)',
    '薪级工资\n变动(元/月)',
    `薪级变动\n月数(含${cashOutMonthLabel})`,
    '岗位津贴\n(变动前)',
    '岗位津贴\n(变动后)',
    '岗位津贴\n变动(元/月)',
    `岗位津贴变动\n月数(含${cashOutMonthLabel})`,
    `${cashOutMonthLabel}当月\n月增减额`,
    `${cashOutMonthLabel}以前\n补发/补扣额`,
    `本次变动\n总金额(含${cashOutMonthLabel})`,
    '备注'
  ]
}

export const CHANGE_DETAIL_HEADERS = buildChangeDetailHeaders('当月')

/** Sheet 2（未纳入统发/非在职补充明细）11 列标准表头。 */
export const ISOLATED_DETAIL_HEADERS = [
  '序号',
  '姓名',
  '任职时间',
  '薪级月增资',
  '薪级月数',
  '薪级金额',
  '职称月增资',
  '职称月数',
  '职称金额',
  '调资总金额',
  '备注'
] as const

/** 财政系统导入版《补发工资.xls》24 列模板表头（兼容 backpayPushWorkbook.ts 按第 4 列工资类别拆分）。 */
export const FISCAL_BACKPAY_HEADERS = [
  '证件号码',
  '月份',
  '姓名',
  '工资类别',
  '业务年度',
  '岗位工资',
  '薪级工资',
  '岗位津贴',
  '生活补贴',
  '绩效工资',
  '工作性津贴',
  '教（工）龄补贴',
  '特岗性津补贴',
  '交通费',
  '公车补贴',
  '住房补贴',
  '基础绩效奖',
  '补发工资',
  '补扣工资',
  '其他一',
  '其他二',
  '其他三',
  '当月个人所得税',
  '支出一'
] as const

export const FISCAL_SALARY_TYPES = [
  '行政',
  '事业',
  '行政离休',
  '行政退休',
  '事业离休',
  '事业退休'
] as const

export const FISCAL_COL_POST_SALARY = 5 // 岗位工资（正数补发金额）
export const FISCAL_COL_SCALE_SALARY = 6 // 薪级工资（负数补扣金额，按方案 6.3）

function parseCashOutMonthLabel(cashOutYm: string): string {
  const m = Number(cashOutYm.split('-')[1])
  return Number.isInteger(m) && m >= 1 && m <= 12 ? `${m}月` : '当月'
}

/**
 * 构建 20 列全原生公式版《工资变动人员明细表（含身份证号）.xlsx》工作簿对象（纯函数，便于测试校验公式）。
 */
export function buildChangeDetailWorkbook(preview: SalaryBriefBackpayPreview): XLSX.WorkBook {
  const workbook = XLSX.utils.book_new()
  const cashOutMonthLabel = parseCashOutMonthLabel(preview.calculation.cashOutYm)
  const subtitle = buildSubtitle(preview, cashOutMonthLabel)
  const activeCount = preview.calculation.activeItems.length
  const isolatedCount = preview.calculation.isolatedItems.length

  const activeSheet = buildActiveDetailWorksheet({
    title: `${preview.calculation.adjustmentYear}年${cashOutMonthLabel}在编人员工资变动明细表（${activeCount}人，按工资简表顺序）`,
    subtitle,
    cashOutMonthLabel,
    items: preview.calculation.activeItems
  })
  XLSX.utils.book_append_sheet(
    workbook,
    activeSheet,
    `${cashOutMonthLabel}在编工资变动明细(${activeCount}人)`
  )

  const isolatedSheet = buildIsolatedDetailWorksheet({
    title: `未纳入${cashOutMonthLabel}统发表的调资人员补充明细（${isolatedCount}人）`,
    items: preview.calculation.isolatedItems
  })
  XLSX.utils.book_append_sheet(
    workbook,
    isolatedSheet,
    `未进${cashOutMonthLabel}统发调资补充(${isolatedCount}人)`
  )

  return workbook
}

/**
 * 构建财政系统导入版《补发工资.xls》工作簿对象（纯函数，严格按方案 6.3）：
 * - 正数补发金额填入「岗位工资」列（索引 5）；
 * - 负数补扣金额以负值填入「薪级工资」列（索引 6）；
 * - 严禁写入末端不参与汇总计算的备注性「补发工资 / 补扣工资」列（索引 17 / 18）；
 * - 按《工资简表》/在职表序号排列，保留「工资类别」列（索引 3）与第 2 工作表「工资类别」。
 */
export function buildFiscalBackpayWorkbook(
  preview: SalaryBriefBackpayPreview,
  activePeopleOrdered: Array<{ idCard: string; name: string; salaryType: string }>,
  selectedPersonKeys?: string[]
): { workbook: XLSX.WorkBook; nonzeroRowCount: number; totalBackpay: number } {
  const [yearStr, monthStr] = preview.calculation.cashOutYm.split('-')
  const year = Number(yearStr) || preview.period.year
  const month = Number(monthStr) || preview.period.month
  const selectedSet = selectedPersonKeys ? new Set(selectedPersonKeys) : null

  const activeItemById = new Map<string, PersonAdjustmentPreview>()
  for (const item of preview.calculation.activeItems) {
    if (item.status !== 'active') continue
    if (selectedSet && !selectedSet.has(item.personKey)) continue
    activeItemById.set(item.idCard, item)
  }

  const orderedPeople =
    activePeopleOrdered.length > 0
      ? activePeopleOrdered
      : preview.calculation.activeItems.map((item) => ({
          idCard: item.idCard,
          name: item.name,
          salaryType: item.salaryType || '事业'
        }))

  const sheet: XLSX.WorkSheet = {}
  const totalRows = orderedPeople.length + 1
  const totalCols = FISCAL_BACKPAY_HEADERS.length

  // 表头行
  FISCAL_BACKPAY_HEADERS.forEach((header, colIdx) => {
    setCell(sheet, 0, colIdx, { t: 's', v: header })
  })

  let nonzeroRowCount = 0
  let totalBackpay = 0

  orderedPeople.forEach((person, idx) => {
    const rowIdx = idx + 1
    const item = activeItemById.get(person.idCard)
    const backpay = item ? round2(item.totalBackpay) : 0

    setCell(sheet, rowIdx, 0, { t: 's', v: person.idCard, z: '@' })
    setCell(sheet, rowIdx, 1, { t: 'n', v: month })
    setCell(sheet, rowIdx, 2, { t: 's', v: person.name })
    setCell(sheet, rowIdx, 3, { t: 's', v: person.salaryType || '事业' })
    setCell(sheet, rowIdx, 4, { t: 'n', v: year })

    if (backpay > 0) {
      setCell(sheet, rowIdx, FISCAL_COL_POST_SALARY, { t: 'n', v: backpay, z: '0.00' })
      nonzeroRowCount += 1
      totalBackpay = round2(totalBackpay + backpay)
    } else if (backpay < 0) {
      setCell(sheet, rowIdx, FISCAL_COL_SCALE_SALARY, { t: 'n', v: backpay, z: '0.00' })
      nonzeroRowCount += 1
      totalBackpay = round2(totalBackpay + backpay)
    }
    // 索引 17（补发工资）与 18（补扣工资）严禁写入，保持空白。
  })

  sheet['!ref'] = XLSX.utils.encode_range({
    s: { r: 0, c: 0 },
    e: { r: Math.max(0, totalRows - 1), c: totalCols - 1 }
  })
  sheet['!cols'] = [
    { wch: 20 },
    { wch: 6 },
    { wch: 10 },
    { wch: 9 },
    { wch: 10 },
    { wch: 11 },
    { wch: 11 },
    { wch: 10 },
    { wch: 10 },
    { wch: 10 },
    { wch: 11 },
    { wch: 12 },
    { wch: 12 },
    { wch: 9 },
    { wch: 9 },
    { wch: 10 },
    { wch: 11 },
    { wch: 10 },
    { wch: 10 },
    { wch: 9 },
    { wch: 9 },
    { wch: 9 },
    { wch: 13 },
    { wch: 9 }
  ]

  // 第 2 工作表「工资类别」（与财政导出原模板保持一致）
  const typeSheet: XLSX.WorkSheet = {}
  FISCAL_SALARY_TYPES.forEach((label, idx) => {
    setCell(typeSheet, idx, 0, { t: 's', v: label })
  })
  typeSheet['!ref'] = XLSX.utils.encode_range({
    s: { r: 0, c: 0 },
    e: { r: FISCAL_SALARY_TYPES.length - 1, c: 0 }
  })
  typeSheet['!cols'] = [{ wch: 12 }]

  const workbook = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(workbook, sheet, '补发工资')
  XLSX.utils.book_append_sheet(workbook, typeSheet, '工资类别')
  return { workbook, nonzeroRowCount, totalBackpay }
}

export async function exportSalaryAdjustmentChangeDetail(
  input: SalaryBriefExportChangeDetailInput
): Promise<SalaryBriefExportResult> {
  const ctx = await buildBackpayContext(input)
  const preview: SalaryBriefBackpayPreview = {
    filePath: input.filePath,
    fileName: input.filePath ? basename(input.filePath) : ctx.parsed.title || '照片/工资档案调资',
    title: ctx.parsed.title,
    cutoff: ctx.parsed.cutoff,
    mode: ctx.dataSourceMode,
    period: ctx.period,
    briefCount: ctx.parsed.records.length,
    matchedCount: ctx.matchedCount,
    matchedByName: ctx.matchedByName,
    snapshotHash: ctx.snapshotHash,
    rosters: ctx.rosters,
    calculation: ctx.calculation,
    warnings: ctx.warnings
  }
  const workbook = buildChangeDetailWorkbook(preview)
  const outputPath = getUniqueDataOutputPath(
    `${preview.calculation.cashOutYm}工资变动人员明细表（含身份证号）_${stamp()}.xlsx`
  )
  XLSX.writeFile(workbook, outputPath, { bookType: 'xlsx' })
  return {
    filePath: outputPath,
    fileName: basename(outputPath),
    rowCount: preview.calculation.activeItems.length,
    totalBackpay: preview.calculation.summary.netBackpayTotal,
    messages: [
      `已导出 20 列纯公式版明细表：${outputPath}`,
      `在职变动 ${preview.calculation.activeItems.length} 人（净补发 ${preview.calculation.summary.netBackpayTotal.toFixed(2)} 元），未进统发补充 ${preview.calculation.isolatedItems.length} 人`
    ]
  }
}

export async function exportFiscalBackpayWorkbook(
  input: SalaryBriefExportFiscalBackpayInput
): Promise<SalaryBriefExportResult> {
  const ctx = await buildBackpayContext(input)
  const preview: SalaryBriefBackpayPreview = {
    filePath: input.filePath,
    fileName: input.filePath ? basename(input.filePath) : ctx.parsed.title || '照片/工资档案调资',
    title: ctx.parsed.title,
    cutoff: ctx.parsed.cutoff,
    mode: ctx.dataSourceMode,
    period: ctx.period,
    briefCount: ctx.parsed.records.length,
    matchedCount: ctx.matchedCount,
    matchedByName: ctx.matchedByName,
    snapshotHash: ctx.snapshotHash,
    rosters: ctx.rosters,
    calculation: ctx.calculation,
    warnings: ctx.warnings
  }

  // 按《工资简表》行号优先，其次按在职表序号排序（与变动明细表及主工资表一致）
  const briefRowByIdCard = new Map<string, number>()
  for (const item of preview.calculation.activeItems) {
    if (item.briefRowNumber !== undefined) {
      briefRowByIdCard.set(item.idCard, item.briefRowNumber)
    }
  }
  const orderedPeople = [...ctx.activePeople]
    .sort(
      (a, b) =>
        (briefRowByIdCard.get(a.idCard) ?? 999999) - (briefRowByIdCard.get(b.idCard) ?? 999999) ||
        a.deptOrder - b.deptOrder ||
        a.name.localeCompare(b.name, 'zh-CN')
    )
    .map((p) => ({
      idCard: p.idCard,
      name: p.name,
      salaryType: p.salaryType || '事业'
    }))

  const { workbook, nonzeroRowCount, totalBackpay } = buildFiscalBackpayWorkbook(
    preview,
    orderedPeople,
    input.selectedPersonKeys
  )
  const outputPath = getUniqueDataOutputPath(
    `补发工资_${preview.calculation.cashOutYm}_${stamp()}.xls`
  )
  XLSX.writeFile(workbook, outputPath, { bookType: 'biff8' })
  return {
    filePath: outputPath,
    fileName: basename(outputPath),
    rowCount: nonzeroRowCount,
    totalBackpay,
    messages: [
      `已导出财政系统导入版补发工资：${outputPath}`,
      `含有效补发/补扣 ${nonzeroRowCount} 人（净额 ${totalBackpay.toFixed(2)} 元；按工资简表顺序排列，正数入岗位工资列，负数入薪级工资列）`
    ]
  }
}

// ---------------------------------------------------------------------------
// Sheet 1：20 列在编工资变动明细（完全对齐 D 盘标准表结构与纯公式）
// ---------------------------------------------------------------------------

function computeInclusiveMonths(segments: BackpaySegment[], hasDelta: boolean): number {
  if (!segments.length) return hasDelta ? 1 : 0
  if (segments.length === 1) {
    return round2(segments[0].monthsCount + 1)
  }
  // 多段（如双重岗位津贴）：列 P 显示主/最晚晋升段含兑现月数，同时在 R 列按拆段公式与 T 列备注说明
  const latest = [...segments].sort((a, b) => b.effectiveYm.localeCompare(a.effectiveYm))[0]
  return round2(latest.monthsCount + 1)
}

function buildFieldPriorTerm(
  deltaColRef: string,
  monthsColRef: string,
  segments: BackpaySegment[],
  fieldDelta: number
): string | null {
  if (!segments.length) {
    return Math.abs(fieldDelta) > 0.005 ? `${deltaColRef}*MAX(${monthsColRef}-1,0)` : null
  }
  if (segments.length === 1) {
    const seg = segments[0]
    const expected = round2(fieldDelta * seg.monthsCount)
    if (Math.abs(expected - seg.backpayAmount) <= 0.02) {
      return `${deltaColRef}*MAX(${monthsColRef}-1,0)`
    }
    return `${round2(seg.monthlyDelta)}*${round2(seg.monthsCount)}`
  }
  // 多段拆解（如周东舰：90*11+52*9）
  const parts = segments
    .filter((s) => Math.abs(s.backpayAmount) > 0.005 || Math.abs(s.monthlyDelta) > 0.005)
    .map((s) => {
      const d = round2(s.monthlyDelta)
      const m = round2(s.monthsCount)
      return d < 0 ? `(${d})*${m}` : `${d}*${m}`
    })
  return parts.length ? parts.join('+') : null
}

function buildActiveDetailWorksheet(params: {
  title: string
  subtitle: string
  cashOutMonthLabel: string
  items: PersonAdjustmentPreview[]
}): XLSX.WorkSheet {
  const sheet: XLSX.WorkSheet = {}
  const headers = buildChangeDetailHeaders(params.cashOutMonthLabel)
  const colCount = headers.length

  // 第 1 行（索引 0）：主标题
  setCell(sheet, 0, 0, { t: 's', v: params.title })
  // 第 2 行（索引 1）：说明副标题
  setCell(sheet, 1, 0, { t: 's', v: params.subtitle })
  // 第 3 行（索引 2）：20 列标准表头
  headers.forEach((header, c) => {
    setCell(sheet, 2, c, { t: 's', v: header })
  })

  const dataStartRow = 3 // Excel 第 4 行
  params.items.forEach((item, index) => {
    const r = dataStartRow + index
    const excelRow = r + 1

    const postSegs = item.segments.filter((s) => s.field === '岗位工资')
    const scaleSegs = item.segments.filter((s) => s.field === '薪级工资')
    const allowanceSegs = item.segments.filter((s) => s.field === '岗位津贴')
    const otherSegs = item.segments.filter((s) => s.field === '生活补贴' || s.field === '教护津贴')

    const postBefore = round2(
      item.beforeAmounts?.['岗位工资'] ?? item.standardDiff['岗位工资']?.before ?? postSegs[0]?.beforeAmount ?? 0
    )
    const postAfter = round2(
      item.afterAmounts?.['岗位工资'] ?? item.standardDiff['岗位工资']?.after ?? postSegs[postSegs.length - 1]?.afterAmount ?? postBefore
    )
    const postDelta = round2(postAfter - postBefore)

    const scaleBefore = round2(
      item.beforeAmounts?.['薪级工资'] ?? item.standardDiff['薪级工资']?.before ?? scaleSegs[0]?.beforeAmount ?? 0
    )
    const scaleAfter = round2(
      item.afterAmounts?.['薪级工资'] ?? item.standardDiff['薪级工资']?.after ?? scaleSegs[scaleSegs.length - 1]?.afterAmount ?? scaleBefore
    )
    const scaleDelta = round2(scaleAfter - scaleBefore)

    const allowanceBefore = round2(
      item.beforeAmounts?.['岗位津贴'] ?? item.standardDiff['岗位津贴']?.before ?? allowanceSegs[0]?.beforeAmount ?? 0
    )
    const allowanceAfter = round2(
      item.afterAmounts?.['岗位津贴'] ?? item.standardDiff['岗位津贴']?.after ?? allowanceSegs[allowanceSegs.length - 1]?.afterAmount ?? allowanceBefore
    )
    const allowanceDelta = round2(allowanceAfter - allowanceBefore)

    const postMonths = computeInclusiveMonths(postSegs, Math.abs(postDelta) > 0.005)
    const scaleMonths = computeInclusiveMonths(scaleSegs, Math.abs(scaleDelta) > 0.005)
    const allowanceMonths = computeInclusiveMonths(allowanceSegs, Math.abs(allowanceDelta) > 0.005)

    // A..D：序号、姓名、身份证号码、变动类别
    setCell(sheet, r, 0, { t: 'n', v: index + 1 })
    setCell(sheet, r, 1, { t: 's', v: item.name })
    setCell(sheet, r, 2, { t: 's', v: item.idCard, z: '@' })
    setCell(sheet, r, 3, { t: 's', v: buildChangeCategory(item, postDelta, scaleDelta, allowanceDelta) })

    // E..H：岗位工资
    setCell(sheet, r, 4, { t: 'n', v: postBefore, z: '0.00' })
    setCell(sheet, r, 5, { t: 'n', v: postAfter, z: '0.00' })
    setCell(sheet, r, 6, { t: 'n', f: `F${excelRow}-E${excelRow}`, v: postDelta, z: '0.00' })
    setCell(sheet, r, 7, { t: 'n', v: postMonths })

    // I..L：薪级工资
    setCell(sheet, r, 8, { t: 'n', v: scaleBefore, z: '0.00' })
    setCell(sheet, r, 9, { t: 'n', v: scaleAfter, z: '0.00' })
    setCell(sheet, r, 10, { t: 'n', f: `J${excelRow}-I${excelRow}`, v: scaleDelta, z: '0.00' })
    setCell(sheet, r, 11, { t: 'n', v: scaleMonths })

    // M..P：岗位津贴
    setCell(sheet, r, 12, { t: 'n', v: allowanceBefore, z: '0.00' })
    setCell(sheet, r, 13, { t: 'n', v: allowanceAfter, z: '0.00' })
    setCell(sheet, r, 14, { t: 'n', f: `N${excelRow}-M${excelRow}`, v: allowanceDelta, z: '0.00' })
    setCell(sheet, r, 15, { t: 'n', v: allowanceMonths })

    // Q：当月月增减额 = G+K+O
    const monthlyTotalDelta = round2(postDelta + scaleDelta + allowanceDelta)
    setCell(sheet, r, 16, {
      t: 'n',
      f: `G${excelRow}+K${excelRow}+O${excelRow}`,
      v: monthlyTotalDelta,
      z: '0.00'
    })

    // R：当月以前补发/补扣额（一一对应《补发工资.xls》金额）
    const priorBackpay = round2(item.totalBackpay)
    const isSimpleRow =
      postSegs.length <= 1 &&
      scaleSegs.length <= 1 &&
      allowanceSegs.length <= 1 &&
      otherSegs.length === 0
    let priorFormula: string
    if (isSimpleRow) {
      const pCheck =
        postSegs.length === 0 ||
        Math.abs(round2(postDelta * postSegs[0].monthsCount) - postSegs[0].backpayAmount) <= 0.02
      const sCheck =
        scaleSegs.length === 0 ||
        Math.abs(round2(scaleDelta * scaleSegs[0].monthsCount) - scaleSegs[0].backpayAmount) <= 0.02
      const aCheck =
        allowanceSegs.length === 0 ||
        Math.abs(round2(allowanceDelta * allowanceSegs[0].monthsCount) - allowanceSegs[0].backpayAmount) <= 0.02
      if (pCheck && sCheck && aCheck) {
        priorFormula = `G${excelRow}*MAX(H${excelRow}-1,0)+K${excelRow}*MAX(L${excelRow}-1,0)+O${excelRow}*MAX(P${excelRow}-1,0)`
      } else {
        const terms = [
          buildFieldPriorTerm(`G${excelRow}`, `H${excelRow}`, postSegs, postDelta),
          buildFieldPriorTerm(`K${excelRow}`, `L${excelRow}`, scaleSegs, scaleDelta),
          buildFieldPriorTerm(`O${excelRow}`, `P${excelRow}`, allowanceSegs, allowanceDelta)
        ].filter(Boolean)
        priorFormula = terms.length ? terms.join('+') : '0'
      }
    } else {
      const terms = [
        buildFieldPriorTerm(`G${excelRow}`, `H${excelRow}`, postSegs, postDelta),
        buildFieldPriorTerm(`K${excelRow}`, `L${excelRow}`, scaleSegs, scaleDelta),
        buildFieldPriorTerm(`O${excelRow}`, `P${excelRow}`, allowanceSegs, allowanceDelta),
        ...otherSegs
          .filter((s) => Math.abs(s.backpayAmount) > 0.005)
          .map((s) => {
            const d = round2(s.monthlyDelta)
            const m = round2(s.monthsCount)
            return d < 0 ? `(${d})*${m}` : `${d}*${m}`
          })
      ].filter(Boolean)
      priorFormula = terms.length ? terms.join('+') : '0'
    }
    setCell(sheet, r, 17, {
      t: 'n',
      f: priorFormula,
      v: priorBackpay,
      z: '0.00'
    })

    // S：本次变动总金额(含兑现月) = Q+R
    const grandTotal = round2(monthlyTotalDelta + priorBackpay)
    setCell(sheet, r, 18, {
      t: 'n',
      f: `Q${excelRow}+R${excelRow}`,
      v: grandTotal,
      z: '0.00'
    })

    // T：简明备注
    setCell(sheet, r, 19, {
      t: 's',
      v: buildConciseRemark(item, allowanceSegs, allowanceDelta)
    })
  })

  // 末行动态 SUM / COUNTA 合计（月数列 H/L/P 不汇总）
  const totalRow = dataStartRow + params.items.length
  const firstExcelRow = dataStartRow + 1
  const lastExcelRow = dataStartRow + params.items.length
  setCell(sheet, totalRow, 0, { t: 's', v: '合计' })
  if (params.items.length > 0) {
    setCell(sheet, totalRow, 1, {
      t: 'n',
      f: `COUNTA(B${firstExcelRow}:B${lastExcelRow})`,
      v: params.items.length
    })
  } else {
    setCell(sheet, totalRow, 1, { t: 'n', v: 0 })
  }

  const sumCols = [4, 5, 6, 8, 9, 10, 12, 13, 14, 16, 17, 18]
  for (const colIdx of sumCols) {
    const colLetter = XLSX.utils.encode_col(colIdx)
    if (params.items.length > 0) {
      const cachedSum = round2(sumColumnValues(sheet, colIdx, dataStartRow, totalRow - 1))
      setCell(sheet, totalRow, colIdx, {
        t: 'n',
        f: `SUM(${colLetter}${firstExcelRow}:${colLetter}${lastExcelRow})`,
        v: cachedSum,
        z: '0.00'
      })
    } else {
      setCell(sheet, totalRow, colIdx, { t: 'n', v: 0, z: '0.00' })
    }
  }

  sheet['!ref'] = XLSX.utils.encode_range({
    s: { r: 0, c: 0 },
    e: { r: totalRow, c: colCount - 1 }
  })
  sheet['!merges'] = [
    { s: { r: 0, c: 0 }, e: { r: 0, c: colCount - 1 } },
    { s: { r: 1, c: 0 }, e: { r: 1, c: colCount - 1 } }
  ]
  sheet['!cols'] = [
    { wch: 6 },
    { wch: 10 },
    { wch: 21 },
    { wch: 15 },
    { wch: 12 },
    { wch: 12 },
    { wch: 12 },
    { wch: 12 },
    { wch: 12 },
    { wch: 12 },
    { wch: 12 },
    { wch: 12 },
    { wch: 12 },
    { wch: 12 },
    { wch: 12 },
    { wch: 12 },
    { wch: 13 },
    { wch: 14 },
    { wch: 15 },
    { wch: 40 }
  ]
  return sheet
}

// ---------------------------------------------------------------------------
// Sheet 2：11 列未纳入统发/非在职补充明细（对齐 D 盘标准表）
// ---------------------------------------------------------------------------

function buildIsolatedDetailWorksheet(params: {
  title: string
  items: PersonAdjustmentPreview[]
}): XLSX.WorkSheet {
  const sheet: XLSX.WorkSheet = {}
  const colCount = ISOLATED_DETAIL_HEADERS.length

  // 第 1 行：标题
  setCell(sheet, 0, 0, { t: 's', v: params.title })
  // 第 2 行：11 列表头
  ISOLATED_DETAIL_HEADERS.forEach((header, c) => {
    setCell(sheet, 1, c, { t: 's', v: header })
  })

  const dataStartRow = 2 // Excel 第 3 行
  params.items.forEach((item, index) => {
    const r = dataStartRow + index
    const excelRow = r + 1

    const scaleSegs = item.segments.filter(
      (s) => s.field === '薪级工资' || (s.field === '岗位津贴' && s.rosterType === 'annual_promotion')
    )
    const titleSegs = item.segments.filter(
      (s) => s.field === '岗位工资' || (s.field === '岗位津贴' && s.rosterType !== 'annual_promotion')
    )

    const scaleDelta = round2(scaleSegs.reduce((acc, s) => acc + s.monthlyDelta, 0))
    const scaleMonths = scaleSegs.length ? round2(Math.max(...scaleSegs.map((s) => s.monthsCount))) : 0
    const scaleAmount = round2(scaleDelta * scaleMonths)

    const titleDelta = round2(titleSegs.reduce((acc, s) => acc + s.monthlyDelta, 0))
    const titleMonths = titleSegs.length ? round2(Math.max(...titleSegs.map((s) => s.monthsCount))) : 0
    const titleAmount = round2(titleDelta * titleMonths)

    const totalAmount = round2(scaleAmount + titleAmount)

    setCell(sheet, r, 0, { t: 'n', v: index + 1 })
    setCell(sheet, r, 1, { t: 's', v: item.name })
    setCell(sheet, r, 2, { t: 's', v: item.appointmentYm ? item.appointmentYm.replace('-', '.') : '' })
    setCell(sheet, r, 3, { t: 'n', v: scaleDelta, z: '0.00' })
    setCell(sheet, r, 4, { t: 'n', v: scaleMonths })
    setCell(sheet, r, 5, { t: 'n', f: `D${excelRow}*E${excelRow}`, v: scaleAmount, z: '0.00' })
    setCell(sheet, r, 6, { t: 'n', v: titleDelta, z: '0.00' })
    setCell(sheet, r, 7, { t: 'n', v: titleMonths })
    setCell(sheet, r, 8, { t: 'n', f: `G${excelRow}*H${excelRow}`, v: titleAmount, z: '0.00' })
    setCell(sheet, r, 9, { t: 'n', f: `F${excelRow}+I${excelRow}`, v: totalAmount, z: '0.00' })

    const noteParts: string[] = []
    if (item.remark) noteParts.push(item.remark)
    if (item.status === 'departed_or_inactive') {
      const m = Math.max(scaleMonths, titleMonths)
      noteParts.push(m > 0 ? `年内离校/停发（按在岗 ${m} 个月补发，不在当月统发表）` : '非在职/停发（不在当月统发表）')
    } else if (item.status === 'unmatched' && !item.remark) {
      noteParts.push('未匹配到当期在职工资表')
    }
    setCell(sheet, r, 10, { t: 's', v: noteParts.join('；') })
  })

  const totalRow = dataStartRow + params.items.length
  const firstExcelRow = dataStartRow + 1
  const lastExcelRow = dataStartRow + params.items.length
  setCell(sheet, totalRow, 0, { t: 's', v: '合计' })
  if (params.items.length > 0) {
    setCell(sheet, totalRow, 1, {
      t: 'n',
      f: `COUNTA(B${firstExcelRow}:B${lastExcelRow})`,
      v: params.items.length
    })
  } else {
    setCell(sheet, totalRow, 1, { t: 'n', v: 0 })
  }
  for (const colIdx of [3, 5, 6, 8, 9]) {
    const colLetter = XLSX.utils.encode_col(colIdx)
    if (params.items.length > 0) {
      const cachedSum = round2(sumColumnValues(sheet, colIdx, dataStartRow, totalRow - 1))
      setCell(sheet, totalRow, colIdx, {
        t: 'n',
        f: `SUM(${colLetter}${firstExcelRow}:${colLetter}${lastExcelRow})`,
        v: cachedSum,
        z: '0.00'
      })
    } else {
      setCell(sheet, totalRow, colIdx, { t: 'n', v: 0, z: '0.00' })
    }
  }

  sheet['!ref'] = XLSX.utils.encode_range({
    s: { r: 0, c: 0 },
    e: { r: totalRow, c: colCount - 1 }
  })
  sheet['!merges'] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: colCount - 1 } }]
  sheet['!cols'] = [
    { wch: 6 },
    { wch: 10 },
    { wch: 11 },
    { wch: 11 },
    { wch: 10 },
    { wch: 12 },
    { wch: 11 },
    { wch: 10 },
    { wch: 12 },
    { wch: 13 },
    { wch: 36 }
  ]
  return sheet
}

function buildSubtitle(preview: SalaryBriefBackpayPreview, cashOutMonthLabel: string): string {
  const parts: string[] = [
    `说明：变动月数均含${cashOutMonthLabel}当月（其中${cashOutMonthLabel}当月进工资表，以前月进补发工资表）；数据源：简表（${preview.fileName}）`
  ]
  if (preview.rosters.length > 0) {
    parts.push(`${preview.rosters.length}份人社花名册`)
  }
  const missing = preview.calculation.windowReadiness.missingMonths
  if (preview.calculation.effectiveCalcMode === 'history_exact') {
    parts.push('历史工资逐月实算')
  } else if (missing.length > 0) {
    parts.push(`含降级估算（缺${formatMissingMonthsRange(missing)}）`)
  }
  return parts.join(' · ') + '。单位：元'
}

function buildChangeCategory(
  item: PersonAdjustmentPreview,
  postDelta: number,
  scaleDelta: number,
  allowanceDelta: number
): string {
  if (item.isProbationConversion || item.segments.some((s) => s.rosterType === 'new_hire_grade')) {
    return '转正定级'
  }
  const hasPost = Math.abs(postDelta) > 0.005
  const hasScale = Math.abs(scaleDelta) > 0.005
  if (hasPost && hasScale) return '薪级+职称晋升'
  if (hasPost) return '职称晋升'
  if (hasScale) return '薪级普调'
  if (Math.abs(allowanceDelta) > 0.005) return '津贴调整'
  return '标准修正'
}

function buildConciseRemark(
  item: PersonAdjustmentPreview,
  allowanceSegs: BackpaySegment[],
  allowanceDelta: number
): string {
  const parts: string[] = []
  if (allowanceSegs.length > 1) {
    const detail = allowanceSegs
      .map((s) => {
        const tag = s.rosterType === 'annual_promotion' ? '薪级带动' : '职称带动'
        const sign = s.monthlyDelta >= 0 ? '+' : ''
        return `${tag}${sign}${round2(s.monthlyDelta)}元×${round2(s.monthsCount + 1)}个月(${s.effectiveYm}起)`
      })
      .join('、')
    parts.push(`岗位津贴${allowanceDelta >= 0 ? '+' : ''}${round2(allowanceDelta)}元含：${detail}`)
  }
  if (item.isProbationConversion) {
    const eff = item.segments[0]?.effectiveYm
    parts.push(eff ? `见习转正(${eff}起薪)` : '见习转正')
  } else if (item.appointmentYm) {
    const crossYearSeg = item.segments.find(
      (s) => s.effectiveYm && s.effectiveYm < `${item.appointmentYm.slice(0, 4)}-01`
    )
    if (crossYearSeg) {
      parts.push(`跨年补发(${crossYearSeg.effectiveYm}起薪)`)
    } else if (item.segments.some((s) => s.field === '岗位工资' && Math.abs(s.monthlyDelta) > 0.005)) {
      parts.push(`任职时间${item.appointmentYm.replace('-', '.')}`)
    }
  }
  if (item.missingHistoryMonths.length > 0) {
    parts.push(`缺历史${formatMissingMonthsRange(item.missingHistoryMonths)}`)
  }
  if (item.remark) {
    parts.push(item.remark)
  }
  return parts.join('；')
}

function setCell(sheet: XLSX.WorkSheet, r: number, c: number, cell: XLSX.CellObject): void {
  sheet[XLSX.utils.encode_cell({ r, c })] = cell
}

function sumColumnValues(sheet: XLSX.WorkSheet, colIdx: number, startRow: number, endRow: number): number {
  let sum = 0
  for (let r = startRow; r <= endRow; r += 1) {
    const cell = sheet[XLSX.utils.encode_cell({ r, c: colIdx })]
    if (cell && typeof cell.v === 'number' && Number.isFinite(cell.v)) {
      sum += cell.v
    }
  }
  return sum
}

function round2(value: number): number {
  return Math.round(value * 100) / 100
}

function stamp(): string {
  const now = new Date()
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
}
