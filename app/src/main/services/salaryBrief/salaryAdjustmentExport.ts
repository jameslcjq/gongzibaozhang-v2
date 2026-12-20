import { basename } from 'node:path'
import { writeFileSync } from 'node:fs'
import ExcelJS from 'exceljs'
import * as XLSX from 'xlsx'
import { getUniqueDataOutputPath } from '../../config/paths'
import { getWorksheetLocalColumns } from '../../db/schema'
import { readUnitSettings } from '../unitSettings'
import {
  activeSalaryImportHeaders,
  buildLookupSheets,
  writeSalaryImportWorkbookSheets,
  type SalaryImportWorkbookSheet
} from '../monthly-payroll/salaryImportWorkbook'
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
      v: buildConciseRemark(item, postSegs, scaleSegs, allowanceSegs, allowanceDelta)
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

    const isAbnormalStructure =
      item.remark.includes('工资结构异常') || item.remark.includes('单独核定')
    const noteParts: string[] = []
    if (item.remark) noteParts.push(item.remark)
    if (!isAbnormalStructure) {
      if (item.status === 'departed_or_inactive') {
        const m = Math.max(scaleMonths, titleMonths)
        noteParts.push(m > 0 ? `年内离校/停发（按在岗 ${m} 个月补发，不在当月统发表）` : '非在职/停发（不在当月统发表）')
      } else if (item.status === 'unmatched' && !item.remark) {
        noteParts.push('未匹配到当期在职工资表')
      }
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
  if (
    item.isProbationConversion ||
    item.segments.some((s) => s.rosterType === 'new_hire_grade') ||
    (postDelta < -0.005 && scaleDelta > 0.005)
  ) {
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

function isScaleDrivenAllowanceSegment(
  seg: BackpaySegment,
  postSegs: BackpaySegment[],
  scaleSegs: BackpaySegment[]
): boolean {
  const matchesScaleYm = scaleSegs.some((s) => s.effectiveYm === seg.effectiveYm)
  const matchesPostYm = postSegs.some((s) => s.effectiveYm === seg.effectiveYm)
  if (matchesScaleYm && !matchesPostYm) return true
  if (matchesPostYm && !matchesScaleYm) return false
  if (seg.rosterType === 'annual_promotion') return true
  if (seg.rosterType === 'title_change') return false
  if (seg.effectiveYm.endsWith('-01') && !matchesPostYm) return true
  return false
}

function buildConciseRemark(
  item: PersonAdjustmentPreview,
  postSegs: BackpaySegment[],
  scaleSegs: BackpaySegment[],
  allowanceSegs: BackpaySegment[],
  allowanceDelta: number
): string {
  const parts: string[] = []
  if (allowanceSegs.length > 1) {
    const sortedAllow = [...allowanceSegs].sort((a, b) => a.effectiveYm.localeCompare(b.effectiveYm))
    const detail = sortedAllow
      .map((s) => {
        const tag = isScaleDrivenAllowanceSegment(s, postSegs, scaleSegs) ? '薪级带动' : '职称带动'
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

// ---------------------------------------------------------------------------
// 导出表 3：32 列《XX学校YYYY年一年一档、晋级等兑现补发统计表.xlsx》
// ---------------------------------------------------------------------------

export async function buildAnnualPromotionStatsWorkbook(
  preview: SalaryBriefBackpayPreview,
  unitName: string,
  selectedPersonKeys?: string[]
): Promise<ExcelJS.Workbook> {
  const year = preview.calculation.adjustmentYear
  const cashOutMonthLabel = parseCashOutMonthLabel(preview.calculation.cashOutYm)
  const selectedSet = selectedPersonKeys ? new Set(selectedPersonKeys) : null
  const items = preview.calculation.activeItems.filter(
    (item) => item.status === 'active' && (!selectedSet || selectedSet.has(item.personKey))
  )

  const wb = new ExcelJS.Workbook()
  const ws = wb.addWorksheet('Sheet1', {
    pageSetup: {
      paperSize: 9,
      orientation: 'landscape',
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0
    }
  })

  const thinBorder: Partial<ExcelJS.Borders> = {
    top: { style: 'thin' },
    left: { style: 'thin' },
    bottom: { style: 'thin' },
    right: { style: 'thin' }
  }
  const baseFont: Partial<ExcelJS.Font> = { name: '宋体', size: 10 }

  ws.columns = [
    { width: 9 },  // A 序号
    { width: 10 }, // B 姓名
    { width: 9 },  // C 岗位原
    { width: 9 },  // D 薪级原
    { width: 9 },  // E 津贴原
    { width: 9 },  // F 岗位现
    { width: 9 },  // G 薪级现
    { width: 9 },  // H 津贴现
    { width: 6 },  // I 月数
    { width: 10 }, // J 补发金额
    { width: 8 },  // K 教龄原
    { width: 8 },  // L 教龄现
    { width: 6 },  // M 月数
    { width: 9 },  // N 补发金额
    { width: 8 },  // O 农村原
    { width: 8 },  // P 农村现
    { width: 6 },  // Q 月数
    { width: 9 },  // R 补发金额
    { width: 9 },  // S 职称原岗位
    { width: 9 },  // T 职称原薪级
    { width: 9 },  // U 职称原津贴
    { width: 9 },  // V 职称现岗位
    { width: 9 },  // W 职称现薪级
    { width: 9 },  // X 职称现津贴
    { width: 6 },  // Y 月数
    { width: 10 }, // Z 补发金额
    { width: 9 },  // AA 调整后岗位
    { width: 9 },  // AB 调整后薪级
    { width: 7 },  // AC 教龄
    { width: 9 },  // AD 岗位津贴
    { width: 8 },  // AE 农村补贴
    { width: 11 }  // AF 补发合计
  ]

  // 第 1 行：上报说明
  ws.mergeCells('A1:AF1')
  ws.getCell('A1').value = `  注：此表电子档以《${unitName || 'XX学校'}${year}年一年一档、晋级等兑现补发统计表》命名，同时带调资表（复印件盖章）到会计核算中心核对。`
  ws.getCell('A1').font = { name: '宋体', size: 10, color: { argb: 'FFFF0000' } }
  ws.getCell('A1').alignment = { horizontal: 'left', vertical: 'middle' }
  ws.getRow(1).height = 22

  // 第 2 行：大标题
  ws.mergeCells('A2:AF2')
  ws.getCell('A2').value = `沭阳县中小学${year}年一年一档、晋级等兑现补发统计表`
  ws.getCell('A2').font = { name: '宋体', size: 16, bold: true }
  ws.getCell('A2').alignment = { horizontal: 'center', vertical: 'middle' }
  ws.getRow(2).height = 30

  // 第 3 行：签章与日期
  const today = new Date()
  ws.mergeCells('A3:AF3')
  ws.getCell('A3').value = `   填报单位(盖章)：${unitName || ''}                                                校长(签字)：                       会计(签字)：                                  ${today.getFullYear()}年${today.getMonth() + 1}月${today.getDate()}日  `
  ws.getCell('A3').font = { name: '宋体', size: 11 }
  ws.getCell('A3').alignment = { horizontal: 'left', vertical: 'middle' }
  ws.getRow(3).height = 22

  // 第 4~7 行：4 层合并表头（严格对齐模板 A4:AF7）
  ws.getCell('A4').value = `${year}年${cashOutMonthLabel}工资表序号`
  ws.getCell('B4').value = '姓  名'
  ws.getCell('C4').value = '晋  级  等'
  ws.getCell('S4').value = '职称晋级（只填变动人员）'
  ws.getCell('AA4').value = '调整后工资情况'

  ws.getCell('C5').value = '每年晋级（含满年头）'
  ws.getCell('I5').value = '月\n\n数'
  ws.getCell('J5').value = '补\n发\n金\n额'
  ws.getCell('K5').value = '教龄津贴'
  ws.getCell('M5').value = '月\n\n数'
  ws.getCell('N5').value = '补\n发\n金\n额'
  ws.getCell('O5').value = '农村工作\n补贴'
  ws.getCell('Q5').value = '月\n\n数'
  ws.getCell('R5').value = '补\n发\n金\n额'
  ws.getCell('S5').value = '原标准'
  ws.getCell('V5').value = '现标准'
  ws.getCell('Y5').value = '月\n\n数'
  ws.getCell('Z5').value = '补发\n金额'
  ws.getCell('AA5').value = '岗位\n工资'
  ws.getCell('AB5').value = '薪级\n工资'
  ws.getCell('AC5').value = '教龄'
  ws.getCell('AD5').value = '岗位\n津贴'
  ws.getCell('AE5').value = '农村\n工作\n补贴'
  ws.getCell('AF5').value = '补发\n合计'

  ws.getCell('C6').value = '原标准'
  ws.getCell('F6').value = '现标准'
  ws.getCell('K6').value = '原标准'
  ws.getCell('L6').value = '现标准'
  ws.getCell('O6').value = '原标准'
  ws.getCell('P6').value = '现标准'
  ws.getCell('S6').value = '岗位\n工资'
  ws.getCell('T6').value = '薪级\n工资'
  ws.getCell('U6').value = '岗位\n津贴'
  ws.getCell('V6').value = '岗位\n工资'
  ws.getCell('W6').value = '薪级\n工资'
  ws.getCell('X6').value = '岗位\n津贴'

  ws.getCell('C7').value = '岗位工资'
  ws.getCell('D7').value = '薪级\n工资'
  ws.getCell('E7').value = '岗位\n津贴'
  ws.getCell('F7').value = '岗位工资'
  ws.getCell('G7').value = '薪级\n工资'
  ws.getCell('H7').value = '岗位\n津贴'

  const headerMerges = [
    'A4:A7', 'B4:B7', 'C4:R4', 'S4:Z4', 'AA4:AF4',
    'C5:H5', 'I5:I7', 'J5:J7', 'K5:L5', 'M5:M7', 'N5:N7', 'O5:P5', 'Q5:Q7', 'R5:R7',
    'S5:U5', 'V5:X5', 'Y5:Y7', 'Z5:Z7',
    'AA5:AA7', 'AB5:AB7', 'AC5:AC7', 'AD5:AD7', 'AE5:AE7', 'AF5:AF7',
    'C6:E6', 'F6:H6', 'K6:K7', 'L6:L7', 'O6:O7', 'P6:P7',
    'S6:S7', 'T6:T7', 'U6:U7', 'V6:V7', 'W6:W7', 'X6:X7'
  ]
  for (const m of headerMerges) ws.mergeCells(m)
  ws.getRow(4).height = 20
  ws.getRow(5).height = 22
  ws.getRow(6).height = 20
  ws.getRow(7).height = 26

  for (let r = 4; r <= 7; r += 1) {
    for (let c = 1; c <= 32; c += 1) {
      const cell = ws.getCell(r, c)
      cell.font = { name: '宋体', size: 10, bold: true }
      cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true }
      cell.border = thinBorder
    }
  }

  // 第 8 行：来源提示行（含绿 #99CC00 / 黄 #FFFF00 高亮）
  ws.mergeCells('A8:B8')
  ws.getCell('A8').value = `复制${cashOutMonthLabel}份工资表`
  ws.mergeCells('G8:H8')
  ws.getCell('G8').value = '摘抄<事业单位工作人员每年一次晋级花名册>'
  ws.mergeCells('S8:U8')
  ws.mergeCells('V8:X8')
  ws.getCell('V8').value = '摘抄人事局核定调资表'
  ws.mergeCells('AA8:AE8')
  ws.getCell('AA8').value = '与最新调资表核对是否相符'
  ws.getRow(8).height = 22
  for (let c = 1; c <= 32; c += 1) {
    const cell = ws.getCell(8, c)
    cell.font = { name: '宋体', size: 9 }
    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true }
    cell.border = thinBorder
  }
  ws.getCell('G8').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF99CC00' } }
  ws.getCell('V8').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF99CC00' } }
  ws.getCell('AA8').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFF00' } }

  // 第 9 行：合计行（先占位，数据写完后填动态 SUM 公式）
  const dataStartRow = 10
  const lastDataRow = Math.max(dataStartRow, dataStartRow + items.length - 1)
  ws.mergeCells('A9:B9')
  ws.getCell('A9').value = '合计'
  ws.getRow(9).height = 22
  for (let c = 1; c <= 32; c += 1) {
    const cell = ws.getCell(9, c)
    cell.font = { name: '宋体', size: 10, bold: true }
    cell.alignment = { horizontal: 'center', vertical: 'middle' }
    cell.border = thinBorder
    if (c >= 3) {
      const colLetter = XLSX.utils.encode_col(c - 1)
      cell.value = items.length > 0 ? { formula: `SUM(${colLetter}${dataStartRow}:${colLetter}${lastDataRow})` } : 0
      cell.numFmt = 'General;-General;--_ '
    }
  }

  // 第 10 行起：逐人填充数据与原生公式
  items.forEach((item, idx) => {
    const r = dataStartRow + idx
    ws.getRow(r).height = 20

    const postSegs = item.segments.filter((s) => s.field === '岗位工资')
    const scaleSegs = item.segments.filter((s) => s.field === '薪级工资')
    const allowanceSegs = item.segments.filter((s) => s.field === '岗位津贴')
    const teachingSegs = item.segments.filter((s) => s.field === '教护津贴')

    const postBefore = round2(item.beforeAmounts?.['岗位工资'] ?? item.standardDiff['岗位工资']?.before ?? 0)
    const postAfter = round2(item.afterAmounts?.['岗位工资'] ?? item.standardDiff['岗位工资']?.after ?? postBefore)
    const postDelta = round2(postAfter - postBefore)

    const scaleBefore = round2(item.beforeAmounts?.['薪级工资'] ?? item.standardDiff['薪级工资']?.before ?? 0)
    const scaleAfter = round2(item.afterAmounts?.['薪级工资'] ?? item.standardDiff['薪级工资']?.after ?? scaleBefore)
    const scaleDelta = round2(scaleAfter - scaleBefore)

    const allowBefore = round2(item.beforeAmounts?.['岗位津贴'] ?? item.standardDiff['岗位津贴']?.before ?? 0)
    const allowAfter = round2(item.afterAmounts?.['岗位津贴'] ?? item.standardDiff['岗位津贴']?.after ?? allowBefore)

    const isProbation =
      item.isProbationConversion || (postDelta < -0.005 && scaleDelta > 0.005)
    const isTitlePromo = !isProbation && postDelta > 0.005

    // 区分薪级带动津贴 vs 职称带动津贴
    let scaleAllowDelta = 0
    for (const s of allowanceSegs) {
      if (isProbation || !isTitlePromo || isScaleDrivenAllowanceSegment(s, postSegs, scaleSegs)) {
        scaleAllowDelta = round2(scaleAllowDelta + s.monthlyDelta)
      }
    }
    const allowAfterAnnual = round2(allowBefore + scaleAllowDelta)
    const hasAnnualPromo = Math.abs(scaleDelta) > 0.005 || Math.abs(scaleAllowDelta) > 0.005 || isProbation

    const annualMonths = scaleSegs.length
      ? round2(scaleSegs[0].monthsCount)
      : isProbation && postSegs.length
        ? round2(postSegs[0].monthsCount)
        : 0
    const titleMonths = isTitlePromo && postSegs.length ? round2(postSegs[0].monthsCount) : 0

    ws.getCell(r, 1).value = idx + 1
    ws.getCell(r, 2).value = item.name

    // 每年晋级（含满年头 / 转正定级）C..J
    if (hasAnnualPromo) {
      ws.getCell(r, 3).value = postBefore
      ws.getCell(r, 4).value = scaleBefore
      ws.getCell(r, 5).value = allowBefore
      ws.getCell(r, 6).value = isProbation ? postAfter : postBefore
      ws.getCell(r, 7).value = scaleAfter
      ws.getCell(r, 8).value = isProbation ? allowAfter : allowAfterAnnual
      ws.getCell(r, 9).value = annualMonths
    }
    const annualBackpayVal = hasAnnualPromo
      ? round2(
          ((isProbation ? postAfter : postBefore) +
            scaleAfter +
            (isProbation ? allowAfter : allowAfterAnnual) -
            postBefore -
            scaleBefore -
            allowBefore) *
            annualMonths
        )
      : 0
    ws.getCell(r, 10).value = {
      formula: `(F${r}+G${r}+H${r}-C${r}-D${r}-E${r})*I${r}`,
      result: annualBackpayVal
    }

    // 教龄津贴 K..N
    let teachingBackpayVal = 0
    if (teachingSegs.length > 0) {
      const tb = round2(item.beforeAmounts?.['教护津贴'] ?? teachingSegs[0].beforeAmount)
      const ta = round2(item.afterAmounts?.['教护津贴'] ?? teachingSegs[teachingSegs.length - 1].afterAmount)
      const tm = round2(teachingSegs[0].monthsCount)
      ws.getCell(r, 11).value = tb
      ws.getCell(r, 12).value = ta
      ws.getCell(r, 13).value = tm
      teachingBackpayVal = round2((ta - tb) * tm)
    }
    ws.getCell(r, 14).value = { formula: `(L${r}-K${r})*M${r}`, result: teachingBackpayVal }

    // 农村工作补贴 O..R（留空公式占位）
    ws.getCell(r, 18).value = { formula: `(P${r}-O${r})*Q${r}`, result: 0 }

    // 职称晋级（只填变动人员）S..Z
    let titleBackpayVal = 0
    if (isTitlePromo) {
      ws.getCell(r, 19).value = postBefore
      ws.getCell(r, 20).value = scaleAfter
      ws.getCell(r, 21).value = allowAfterAnnual
      ws.getCell(r, 22).value = postAfter
      ws.getCell(r, 23).value = scaleAfter
      ws.getCell(r, 24).value = allowAfter
      ws.getCell(r, 25).value = titleMonths
      titleBackpayVal = round2((postAfter + scaleAfter + allowAfter - postBefore - scaleAfter - allowAfterAnnual) * titleMonths)
    }
    ws.getCell(r, 26).value = {
      formula: `(V${r}+W${r}+X${r}-S${r}-T${r}-U${r})*Y${r}`,
      result: titleBackpayVal
    }

    // 调整后工资情况 AA..AF
    ws.getCell(r, 27).value = postAfter
    ws.getCell(r, 28).value = scaleAfter
    ws.getCell(r, 29).value = { formula: `L${r}`, result: teachingSegs.length ? round2(item.afterAmounts?.['教护津贴'] ?? 0) : 0 }
    ws.getCell(r, 30).value = allowAfter
    ws.getCell(r, 31).value = { formula: `P${r}`, result: 0 }
    ws.getCell(r, 32).value = {
      formula: `J${r}+N${r}+R${r}+Z${r}`,
      result: round2(annualBackpayVal + teachingBackpayVal + titleBackpayVal)
    }

    for (let c = 1; c <= 32; c += 1) {
      const cell = ws.getCell(r, c)
      cell.font = baseFont
      cell.border = thinBorder
      cell.alignment = { horizontal: 'center', vertical: 'middle' }
    }
  })

  return wb
}

export async function exportAnnualPromotionStatsWorkbook(
  input: SalaryBriefExportFiscalBackpayInput
): Promise<SalaryBriefExportResult> {
  const ctx = await buildBackpayContext(input)
  const unit = await readUnitSettings()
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
  const unitName = String(unit.unitFullName || '').trim()
  const safeUnit = unitName.replace(/[\\/:*?"<>|\s]/g, '') || '学校'
  const wb = await buildAnnualPromotionStatsWorkbook(preview, unitName, input.selectedPersonKeys)
  const outputPath = getUniqueDataOutputPath(
    `${safeUnit}${preview.calculation.adjustmentYear}年一年一档、晋级等兑现补发统计表_${stamp()}.xlsx`
  )
  const buf = await wb.xlsx.writeBuffer()
  writeFileSync(outputPath, Buffer.from(buf as ArrayBuffer))

  const selectedSet = input.selectedPersonKeys ? new Set(input.selectedPersonKeys) : null
  const activeSelected = preview.calculation.activeItems.filter(
    (item) => item.status === 'active' && (!selectedSet || selectedSet.has(item.personKey))
  )
  const totalBackpay = round2(activeSelected.reduce((acc, i) => acc + i.totalBackpay, 0))
  return {
    filePath: outputPath,
    fileName: basename(outputPath),
    rowCount: activeSelected.length,
    totalBackpay,
    messages: [
      `已导出一年一档、晋级等兑现补发统计表：${outputPath}`,
      `共 ${activeSelected.length} 人（补发合计 ${totalBackpay.toFixed(2)} 元，含 32 列原生公式）`
    ]
  }
}

// ---------------------------------------------------------------------------
// 导出表 4：一体化系统导入版《工资-事业_{兑现月}.xls》（50 列 002 表 + 6 张隐藏字典表）
// ---------------------------------------------------------------------------

const INTEGRATED_EARNING_HEADERS = new Set([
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
  '其他一',
  '其他二',
  '其他三'
])

const INTEGRATED_DEDUCTION_HEADERS = new Set([
  '补扣工资',
  '当月个人所得税',
  '公积金',
  '养老保险缴费',
  '职业年金缴费',
  '医疗保险',
  '失业保险',
  '支出一',
  '支出二',
  '支出三'
])

function toFiniteNumber(value: string | number | undefined): number {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0
  if (typeof value === 'string') {
    const trimmed = value.trim().replace(/,/g, '')
    if (!trimmed) return 0
    const parsed = Number(trimmed)
    return Number.isFinite(parsed) ? parsed : 0
  }
  return 0
}

/**
 * 构建并重算一体化导入版 002 主工资表单行（纯函数，便于测试校验）：
 * - 仅更新四项标准（岗位工资、薪级工资、岗位津贴、生活补贴）；
 * - 补发工资列恒置 0（补发金额由独立《补发工资.xls》导入，严禁重复发放）；
 * - 严格按当行各应发项重新求和写入「应发工资」，按扣款项求和写入「代扣工资」，「实发合计 = 应发工资 - 代扣工资」。
 */
export function buildAdjustedIntegratedSalaryRow(params: {
  headers: string[]
  colNameByHeader: Map<string, string>
  rawRow: Record<string, unknown>
  targetYear: number
  targetMonth: number
  deptOrder: number
  adj?: PersonAdjustmentPreview
}): Array<string | number> {
  const { headers, colNameByHeader, rawRow, targetYear, targetMonth, deptOrder, adj } = params
  const rowValues: Array<string | number> = headers.map((header) => {
    const colName = colNameByHeader.get(header)
    const rawVal = colName ? rawRow[colName] : ''
    if (header === '业务年度') return targetYear
    if (header === '月份') return targetMonth
    if (header === '部门内序号') return deptOrder
    if (header === '补发工资') return 0
    if (adj) {
      if (header === '岗位工资' && adj.afterAmounts?.['岗位工资'] !== undefined) {
        return round2(adj.afterAmounts['岗位工资'])
      }
      if (header === '薪级工资' && adj.afterAmounts?.['薪级工资'] !== undefined) {
        return round2(adj.afterAmounts['薪级工资'])
      }
      if (header === '岗位津贴' && adj.afterAmounts?.['岗位津贴'] !== undefined) {
        return round2(adj.afterAmounts['岗位津贴'])
      }
      if (header === '生活补贴' && adj.afterAmounts?.['生活补贴'] !== undefined) {
        return round2(adj.afterAmounts['生活补贴'])
      }
    }
    if (rawVal === null || rawVal === undefined) return ''
    if (typeof rawVal === 'number') return Number.isFinite(rawVal) ? rawVal : 0
    return String(rawVal)
  })

  let grossPay = 0
  let totalDeductions = 0
  let grossIdx = -1
  let deductionIdx = -1
  let netIdx = -1

  headers.forEach((header, idx) => {
    if (INTEGRATED_EARNING_HEADERS.has(header)) {
      grossPay = round2(grossPay + toFiniteNumber(rowValues[idx]))
    } else if (INTEGRATED_DEDUCTION_HEADERS.has(header)) {
      totalDeductions = round2(totalDeductions + toFiniteNumber(rowValues[idx]))
    }
    if (header === '应发工资') grossIdx = idx
    if (header === '代扣工资') deductionIdx = idx
    if (header === '实发合计') netIdx = idx
  })

  if (deductionIdx >= 0) rowValues[deductionIdx] = totalDeductions
  if (grossIdx >= 0) rowValues[grossIdx] = grossPay
  if (netIdx >= 0) rowValues[netIdx] = round2(grossPay - totalDeductions)

  return rowValues
}

export async function exportAdjustedIntegratedSalaryWorkbook(
  input: SalaryBriefExportFiscalBackpayInput
): Promise<SalaryBriefExportResult> {
  const ctx = await buildBackpayContext(input)
  const [yearStr, monthStr] = ctx.calculation.cashOutYm.split('-')
  const targetYear = Number(yearStr) || ctx.period.year
  const targetMonth = Number(monthStr) || ctx.period.month
  const selectedSet = input.selectedPersonKeys ? new Set(input.selectedPersonKeys) : null

  const adjByIdCard = new Map<string, PersonAdjustmentPreview>()
  const briefRowByIdCard = new Map<string, number>()
  for (const item of ctx.calculation.activeItems) {
    if (item.briefRowNumber !== undefined) briefRowByIdCard.set(item.idCard, item.briefRowNumber)
    if (item.status !== 'active') continue
    if (selectedSet && !selectedSet.has(item.personKey)) continue
    adjByIdCard.set(item.idCard, item)
  }

  const headers = activeSalaryImportHeaders()
  const localCols = getWorksheetLocalColumns(ctx.active)
  const colNameByHeader = new Map<string, string>()
  for (const col of localCols) {
    colNameByHeader.set(col.field.importSource || col.field.name, col.columnName)
    colNameByHeader.set(col.field.name, col.columnName)
  }

  const orderedPeople = [...ctx.activePeople].sort(
    (a, b) =>
      (briefRowByIdCard.get(a.idCard) ?? 999999) - (briefRowByIdCard.get(b.idCard) ?? 999999) ||
      a.deptOrder - b.deptOrder ||
      a.name.localeCompare(b.name, 'zh-CN')
  )

  const aoa: Array<Array<string | number>> = [headers]
  let updatedCount = 0
  let firstTemplateRow: Array<string | number> = []

  orderedPeople.forEach((person, idx) => {
    const rawRow = ctx.rowByIdCard.get(person.idCard)
    if (!rawRow) return
    const adj = adjByIdCard.get(person.idCard)
    const rowValues = buildAdjustedIntegratedSalaryRow({
      headers,
      colNameByHeader,
      rawRow,
      targetYear,
      targetMonth,
      deptOrder: idx + 1,
      adj
    })

    if (adj) {
      updatedCount += 1
    }
    if (!firstTemplateRow.length) firstTemplateRow = rowValues
    aoa.push(rowValues)
  })

  const sheets: SalaryImportWorkbookSheet[] = [
    { name: '002', aoa },
    ...buildLookupSheets(firstTemplateRow)
  ]
  const outputPath = getUniqueDataOutputPath(
    `工资-事业_${ctx.calculation.cashOutYm}_${stamp()}.xls`
  )
  const rowCount = writeSalaryImportWorkbookSheets(outputPath, sheets)
  return {
    filePath: outputPath,
    fileName: basename(outputPath),
    rowCount,
    totalBackpay: 0,
    messages: [
      `已导出一体化导入版工资-事业表：${outputPath}`,
      `共 ${rowCount} 人（其中更新四项调资标准 ${updatedCount} 人，补发工资列清零防重复发放，已重算应发与实发合计；含 002 主表及 6 张字典表）`
    ]
  }
}
