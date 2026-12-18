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

/** 20 列《工资变动人员明细表（含身份证号）.xlsx》标准表头。 */
export const CHANGE_DETAIL_HEADERS = [
  '序号',
  '姓名',
  '身份证号码',
  '变动类别/来源说明',
  '岗位工资变动前',
  '岗位工资变动后',
  '岗位工资月增减',
  '岗位补发月数',
  '岗位补发金额',
  '薪级工资变动前',
  '薪级工资变动后',
  '薪级工资月增减',
  '薪级补发月数',
  '薪级补发金额',
  '岗位津贴月增减',
  '岗位津贴补发月数',
  '岗位津贴补发金额',
  '生活补贴/教护津贴补发金额',
  '补发合计',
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

export const FISCAL_COL_POST_SALARY = 5 // 岗位工资（正数补发金额）
export const FISCAL_COL_SCALE_SALARY = 6 // 薪级工资（负数补扣金额，按方案 6.3）

/**
 * 构建 20 列全原生公式版《工资变动人员明细表（含身份证号）.xlsx》工作簿对象（纯函数，便于测试校验公式）。
 */
export function buildChangeDetailWorkbook(preview: SalaryBriefBackpayPreview): XLSX.WorkBook {
  const workbook = XLSX.utils.book_new()
  const subtitle = buildSubtitle(preview)

  const activeSheet = buildDetailWorksheet({
    title: `${preview.calculation.adjustmentYear}年度工资变动人员明细表（兑现月份：${preview.calculation.cashOutYm}）`,
    subtitle,
    items: preview.calculation.activeItems
  })
  XLSX.utils.book_append_sheet(workbook, activeSheet, '在职人员变动明细')

  const isolatedSheet = buildDetailWorksheet({
    title: `${preview.calculation.adjustmentYear}年度非在职及未匹配人员明细表（兑现月份：${preview.calculation.cashOutYm}）`,
    subtitle: `${subtitle}；本页仅作隔离留档与单独补发依据，不计入在职合计`,
    items: preview.calculation.isolatedItems
  })
  XLSX.utils.book_append_sheet(workbook, isolatedSheet, '非在职及未匹配人员明细')

  return workbook
}

/**
 * 构建财政系统导入版《补发工资.xls》工作簿对象（纯函数，严格按方案 6.3）：
 * - 正数补发金额填入「岗位工资」列（索引 5）；
 * - 负数补扣金额以负值填入「薪级工资」列（索引 6）；
 * - 严禁写入末端不参与汇总计算的备注性「补发工资 / 补扣工资」列（索引 17 / 18）；
 * - 保留全员在职行序与「工资类别」列（索引 3），兼容 splitBackpayWorkbookBySalaryType 自动拆分。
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

  const workbook = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(workbook, sheet, '补发工资')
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
      `在职变动 ${preview.calculation.activeItems.length} 人（净补发 ${preview.calculation.summary.netBackpayTotal.toFixed(2)} 元），非在职/未匹配隔离 ${preview.calculation.isolatedItems.length} 人`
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

  const orderedPeople = ctx.activePeople.map((p) => ({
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
      `含有效补发/补扣 ${nonzeroRowCount} 人（净额 ${totalBackpay.toFixed(2)} 元；正数入岗位工资列，负数入薪级工资列，保留全员在职行序与工资类别）`
    ]
  }
}

// ---------------------------------------------------------------------------
// Sheet 构建细节（纯公式，无硬编码死数）
// ---------------------------------------------------------------------------

function buildDetailWorksheet(params: {
  title: string
  subtitle: string
  items: PersonAdjustmentPreview[]
}): XLSX.WorkSheet {
  const sheet: XLSX.WorkSheet = {}
  const colCount = CHANGE_DETAIL_HEADERS.length

  // 第 1 行（索引 0）：主标题
  setCell(sheet, 0, 0, { t: 's', v: params.title })
  // 第 2 行（索引 1）：数据源与估算提示副标题
  setCell(sheet, 1, 0, { t: 's', v: params.subtitle })
  // 第 3 行（索引 2）：20 列标准表头
  CHANGE_DETAIL_HEADERS.forEach((header, c) => {
    setCell(sheet, 2, c, { t: 's', v: header })
  })

  const dataStartRow = 3 // Excel 第 4 行
  params.items.forEach((item, index) => {
    const r = dataStartRow + index
    const excelRow = r + 1

    const postDiff = item.standardDiff['岗位工资']
    const scaleDiff = item.standardDiff['薪级工资']
    const allowanceDiff = item.standardDiff['岗位津贴']

    const postSegs = item.segments.filter((s) => s.field === '岗位工资')
    const scaleSegs = item.segments.filter((s) => s.field === '薪级工资')
    const allowanceSegs = item.segments.filter((s) => s.field === '岗位津贴')
    const otherSegs = item.segments.filter((s) => s.field === '生活补贴' || s.field === '教护津贴')

    const postBefore = round2(postDiff?.before ?? postSegs[0]?.beforeAmount ?? 0)
    const postAfter = round2(postDiff?.after ?? postSegs[postSegs.length - 1]?.afterAmount ?? postBefore)
    const postDelta = round2(postAfter - postBefore)

    const scaleBefore = round2(scaleDiff?.before ?? scaleSegs[0]?.beforeAmount ?? 0)
    const scaleAfter = round2(scaleDiff?.after ?? scaleSegs[scaleSegs.length - 1]?.afterAmount ?? scaleBefore)
    const scaleDelta = round2(scaleAfter - scaleBefore)

    const allowanceDelta = round2(
      allowanceDiff?.delta ?? allowanceSegs.reduce((acc, s) => acc + s.monthlyDelta, 0)
    )

    // 1..4 身份与来源说明
    setCell(sheet, r, 0, { t: 'n', v: index + 1 })
    setCell(sheet, r, 1, { t: 's', v: item.name })
    setCell(sheet, r, 2, { t: 's', v: item.idCard, z: '@' })
    setCell(sheet, r, 3, { t: 's', v: buildSourceLabel(item) })

    // 5..9 岗位工资
    setCell(sheet, r, 4, { t: 'n', v: postBefore, z: '0.00' })
    setCell(sheet, r, 5, { t: 'n', v: postAfter, z: '0.00' })
    setCell(sheet, r, 6, { t: 'n', f: `ROUND(F${excelRow}-E${excelRow},2)`, v: postDelta, z: '0.00' })
    writeSegmentMonthsAndAmount(sheet, r, 7, 8, `G${excelRow}`, postSegs)

    // 10..14 薪级工资
    setCell(sheet, r, 9, { t: 'n', v: scaleBefore, z: '0.00' })
    setCell(sheet, r, 10, { t: 'n', v: scaleAfter, z: '0.00' })
    setCell(sheet, r, 11, { t: 'n', f: `ROUND(K${excelRow}-J${excelRow},2)`, v: scaleDelta, z: '0.00' })
    writeSegmentMonthsAndAmount(sheet, r, 12, 13, `L${excelRow}`, scaleSegs)

    // 15..17 岗位津贴（支持多段拆分公式，如 =ROUND(90*12+52*10,2)）
    setCell(sheet, r, 14, { t: 'n', v: allowanceDelta, z: '0.00' })
    writeSegmentMonthsAndAmount(sheet, r, 15, 16, `O${excelRow}`, allowanceSegs)

    // 18 生活补贴/教护津贴补发金额
    const otherTotal = round2(otherSegs.reduce((acc, s) => acc + s.backpayAmount, 0))
    if (otherSegs.length > 0) {
      const formula = buildMultiSegmentFormula(otherSegs)
      setCell(sheet, r, 17, { t: 'n', f: formula, v: otherTotal, z: '0.00' })
    } else {
      setCell(sheet, r, 17, { t: 'n', v: 0, z: '0.00' })
    }

    // 19 补发合计 =I+N+Q+R
    const rowTotal = round2(
      postSegs.reduce((acc, s) => acc + s.backpayAmount, 0) +
        scaleSegs.reduce((acc, s) => acc + s.backpayAmount, 0) +
        allowanceSegs.reduce((acc, s) => acc + s.backpayAmount, 0) +
        otherTotal
    )
    setCell(sheet, r, 18, {
      t: 'n',
      f: `ROUND(I${excelRow}+N${excelRow}+Q${excelRow}+R${excelRow},2)`,
      v: rowTotal,
      z: '0.00'
    })

    // 20 备注
    setCell(sheet, r, 19, { t: 's', v: buildRemarkText(item) })
  })

  // 末行动态 SUM 合计
  const totalRow = dataStartRow + params.items.length
  setCell(sheet, totalRow, 0, { t: 's', v: '合计' })
  setCell(sheet, totalRow, 1, { t: 's', v: `${params.items.length}人` })

  const sumCols = [4, 5, 6, 8, 9, 10, 11, 13, 14, 16, 17, 18]
  const firstExcelRow = dataStartRow + 1
  const lastExcelRow = dataStartRow + params.items.length
  for (const colIdx of sumCols) {
    const colLetter = XLSX.utils.encode_col(colIdx)
    if (params.items.length > 0) {
      const cachedSum = round2(sumColumnValues(sheet, colIdx, dataStartRow, totalRow - 1))
      setCell(sheet, totalRow, colIdx, {
        t: 'n',
        f: `ROUND(SUM(${colLetter}${firstExcelRow}:${colLetter}${lastExcelRow}),2)`,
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
    { wch: 20 },
    { wch: 12 },
    { wch: 12 },
    { wch: 12 },
    { wch: 11 },
    { wch: 13 },
    { wch: 12 },
    { wch: 12 },
    { wch: 12 },
    { wch: 11 },
    { wch: 13 },
    { wch: 12 },
    { wch: 16 },
    { wch: 14 },
    { wch: 16 },
    { wch: 14 },
    { wch: 36 }
  ]
  return sheet
}

function writeSegmentMonthsAndAmount(
  sheet: XLSX.WorkSheet,
  rowIdx: number,
  monthsCol: number,
  amountCol: number,
  deltaCellRef: string,
  segments: BackpaySegment[]
): void {
  const excelRow = rowIdx + 1
  const monthsCellRef = `${XLSX.utils.encode_col(monthsCol)}${excelRow}`
  const totalAmount = round2(segments.reduce((acc, s) => acc + s.backpayAmount, 0))

  if (segments.length === 0) {
    setCell(sheet, rowIdx, monthsCol, { t: 'n', v: 0 })
    setCell(sheet, rowIdx, amountCol, { t: 'n', f: `ROUND(${deltaCellRef}*${monthsCellRef},2)`, v: 0, z: '0.00' })
    return
  }

  if (segments.length === 1) {
    const seg = segments[0]
    setCell(sheet, rowIdx, monthsCol, { t: 'n', v: seg.monthsCount })
    const expected = round2(seg.monthlyDelta * seg.monthsCount)
    const formula =
      Math.abs(expected - totalAmount) <= 0.02
        ? `ROUND(${deltaCellRef}*${monthsCellRef},2)`
        : `ROUND(${seg.monthlyDelta}*${seg.monthsCount},2)`
    setCell(sheet, rowIdx, amountCol, { t: 'n', f: formula, v: totalAmount, z: '0.00' })
    return
  }

  // 多段拆分（例如双重津贴：90×12 + 52×10）
  const splitLabel = segments.map((s) => `${s.effectiveYm}:${s.monthsCount}月`).join(' + ')
  setCell(sheet, rowIdx, monthsCol, { t: 's', v: splitLabel })
  setCell(sheet, rowIdx, amountCol, {
    t: 'n',
    f: buildMultiSegmentFormula(segments),
    v: totalAmount,
    z: '0.00'
  })
}

function buildMultiSegmentFormula(segments: BackpaySegment[]): string {
  const terms = segments.map((s) => {
    const delta = round2(s.monthlyDelta)
    const months = round2(s.monthsCount)
    return `(${delta}*${months})`
  })
  return `ROUND(${terms.join('+')},2)`
}

function buildSubtitle(preview: SalaryBriefBackpayPreview): string {
  const parts: string[] = [`数据源：简表（${preview.fileName}）`]
  if (preview.rosters.length > 0) {
    parts.push(`${preview.rosters.length}份人社花名册`)
  } else {
    parts.push('未上传花名册（简表智能推定）')
  }
  const missing = preview.calculation.windowReadiness.missingMonths
  if (preview.calculation.effectiveCalcMode === 'history_exact') {
    parts.push('历史工资逐月实算')
  } else if (missing.length > 0) {
    parts.push(`含降级估算（缺失历史月份：${formatMissingMonthsRange(missing)}），请核对实发基数`)
  } else {
    parts.push('手动切换降级估算模式，请核对实发基数')
  }
  return parts.join(' + ')
}

function buildSourceLabel(item: PersonAdjustmentPreview): string {
  if (item.status === 'departed_or_inactive') return '非在职/已离校隔离'
  if (item.status === 'unmatched') return '未匹配在职台账'
  const tags: string[] = []
  if (item.rosterVerified) tags.push('花名册已核')
  else if (item.segments.some((s) => s.source === 'roster')) tags.push('花名册+差额待核')
  else tags.push('简表推定')
  if (item.isProbationConversion) tags.push('见习转正')
  if (item.manualAdjusted) tags.push('人工微调')
  if (item.missingHistoryMonths.length > 0) tags.push(`降级估算·缺${item.missingHistoryMonths.length}月`)
  return tags.join(' / ')
}

function buildRemarkText(item: PersonAdjustmentPreview): string {
  const parts: string[] = []
  const effSummary = item.segments
    .map((s) => `${s.field}${s.effectiveYm}起(${s.monthsCount}月)`)
    .join('；')
  if (effSummary) parts.push(effSummary)
  const rosterFiles = [...new Set(item.segments.map((s) => s.sourceFileName).filter(Boolean))]
  if (rosterFiles.length > 0) parts.push(`依据：${rosterFiles.join('、')}`)
  if (item.missingHistoryMonths.length > 0) {
    parts.push(`含降级估算（缺失历史月份：${formatMissingMonthsRange(item.missingHistoryMonths)}），请核对实发基数`)
  }
  if (item.remark) parts.push(`简表备注：${item.remark}`)
  return parts.join(' | ')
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
