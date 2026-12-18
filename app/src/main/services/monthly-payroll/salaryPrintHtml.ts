import { readExternalWorkbook } from '../readExternalWorkbook'
/**
 * 工资表 HTML 打印渲染（不依赖打印机驱动、不依赖 Excel）。
 *
 * 背景：工资表原来只能靠 Excel COM `PrintOut` 打印，纸张必须在打印机驱动里预先
 * 定义「发票」自定义纸型，否则退回 A4。本模块把工资表逐格渲染成 HTML，纸张尺寸
 * 直接写进 `@page`，由 Chromium 打印 / 导出 PDF，彻底摆脱「必须在驱动里配纸」。
 * 两个选项都声明 A4 页面：210*130 把可打印内容限制在页面顶部 130mm，A4 则铺满整页。
 *
 * 输出顺序固定为业务顺序：公办在职 → 遗补 → 退休房补。前两张来自工资表工作簿，
 * 退休房补来自已生成报表的 sheet（调用方作为 extraSheets 传入），三张表同在一份
 * 文档里，纸张与版式一致。
 *
 * 保真做法：读工作簿原始网格（合并单元格、隐藏列、Excel 列宽、单元格内换行）
 * 保留表格结构；按正文内容分配最终纸面列宽和字号，金额不折行；纵向按纸高
 * 自然分页，表头逐页重复。Excel 尾部只有格式的空列不进入打印范围。
 */

import { readFileSync } from 'node:fs'
import * as XLSX from 'xlsx'

import type { SalaryPrintPaper } from '../../../shared/types'
import {
  getRecommendedReportPrintProfile, normalizeReportPrintProfile, reportFontCss, reportPrintKindForSheet,
  type ReportPrintKind, type ReportPrintProfile
} from '../../../shared/reportPrintSettings'
import {
  REPORT_PRINT_PAGINATION_CSS, reportPrintPaginationAttributes, reportPrintPaginationStyle,
  type ReportPrintPaginationLayout
} from '../../../shared/reportPrintPagination'
import { MONTHLY_REPORT_PRINT_CSS } from '../../../shared/monthlyReportPrintStyles'

export type { SalaryPrintPaper }

/** 报表侧传进来的附加表（如 退休房补），结构取自 MonthlyPayrollReportSheet。 */
export type SalaryExtraSheet = {
  name: string
  rows: Array<Array<string | number>>
  merges?: string[]
  columnWidths?: number[]
}

export type SalaryPrintHtmlOptions = {
  paper: SalaryPrintPaper
  /** 页面已按打印机、报表种类和纸型解析的本机设置；不传时兼容旧HTML版式。 */
  printProfiles?: Partial<Record<ReportPrintKind, ReportPrintProfile>>
  /** 主进程按报账月份读取的本地/历史工资表。 */
  salarySheets?: SalaryExtraSheet[]
  /** 按身份证号覆盖个税列显示；仅影响显示，不回写工作簿。 */
  taxByIdCard?: Record<string, number>
  /** 跟在工资表之后一并打印的报表页（退休房补）。 */
  extraSheets?: SalaryExtraSheet[]
  title?: string
  /** 只渲染这一张工作簿工作表（用于逐表统计页数）。 */
  onlySheet?: string
  /** 按顺序选择第一张实际存在的工作表（用于“遗属补助”兼容旧表名“遗补”）。 */
  onlySheetCandidates?: string[]
  /** PDF 汇总时先输出附加报表，再输出工资工作簿里的两张表。 */
  extraSheetsBeforeWorkbook?: boolean
  /** 网页预览时按打印内容高度拆成可见页面；打印/PDF 不启用。 */
  screenPagination?: boolean
}

/** 只有明确缺工作表才可被逐表统计跳过；解析、字体和排版失败必须报告。 */
export class SalaryPrintSheetNotFoundError extends Error {}

/** `公办在职` 个税列：第 25 列（0 基 24 = Y），与 Excel 回写口径一致。 */
const ACTIVE_TAX_COL_INDEX = 24
/** `公办在职` 身份证号列：0 基 2 = C（隐藏列，仍用于个税匹配）。 */
const ACTIVE_ID_COL_INDEX = 2
/** 工资工作簿固定输出两张表；第二张兼容旧表名「遗补」。 */
export const SALARY_WORKBOOK_SHEET_CANDIDATES = [
  ['公办在职'],
  ['遗属补助', '遗补']
] as const

const PX_PER_MM = 96 / 25.4
/** 页边距：上 15mm、左右 5mm；A4 下留 10mm。 */
const SIDE_MARGIN_MM = 5
const TOP_MARGIN_MM = 15
const BOTTOM_MARGIN_MM = 10
/**
 * 210*130 是通用贴顶模式：页面仍按 A4 交给 Chromium/打印机，但底边距扩大到 177mm，
 * 因而每页只有顶部 130mm（15mm 上边距 + 105mm 内容区 + 10mm 留白）参与排版。装 A4 时下方留白，
 * 装 210×130 实体纸时内容正好落在整张纸上，不依赖驱动自定义纸型。
 */
const PAGE_MARGIN_CSS: Record<SalaryPrintPaper, string> = {
  small: `${TOP_MARGIN_MM}mm ${SIDE_MARGIN_MM}mm 177mm ${SIDE_MARGIN_MM}mm`,
  a4: `${TOP_MARGIN_MM}mm ${SIDE_MARGIN_MM}mm ${BOTTOM_MARGIN_MM}mm ${SIDE_MARGIN_MM}mm`
}

/**
 * 纸张可用内容宽（毫米）＝纸宽 − 左右页边距。
 * 两种模式都是 A4 竖版页面、宽度相同，所以字号、列宽、缩放完全一致；区别只在
 * 210*130 每页仅使用顶部 130mm，而 A4 使用完整高度。
 */
const PAPER_CONTENT_WIDTH_MM: Record<SalaryPrintPaper, number> = {
  a4: 210 - SIDE_MARGIN_MM * 2,
  small: 210 - SIDE_MARGIN_MM * 2
}
const PAGE_SIZE_CSS: Record<SalaryPrintPaper, string> = {
  a4: 'A4 portrait',
  small: 'A4 portrait'
}

function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function withLineBreaks(value: unknown): string {
  return escapeHtml(value).replace(/\r?\n/g, '<br>')
}

function looksLikeAmount(text: string): boolean {
  const trimmed = text.trim()
  return trimmed !== '' && /^-?[\d,]+(\.\d+)?$/.test(trimmed)
}

type Merge = { r0: number; c0: number; r1: number; c1: number }

/** 渲染用的统一网格模型：工作簿表和报表附加表都先转成它，再走同一套排版。 */
type Grid = {
  cells: string[][]
  /** `px`＝按工资正文内容分配纸面列宽；`percent`＝附加报表按比例铺满页宽。 */
  widthMode: 'px' | 'percent'
  colWidths: number[]
  hiddenCols: boolean[]
  merges: Merge[]
  /** 已知报表在表格主体开始前有几行无边框标题。 */
  borderlessLeadingRows?: number
  /** 证件号码列必须统一按文本居中，不能把纯数字身份证误当金额。 */
  identityCols: Set<number>
  /** 固定纸张模式下每个显式页面最多放多少条表体记录。 */
  maxBodyRowsPerPage?: number
}

/**
 * 表头起始行：第一列内容为「序号」的那一行。
 *
 * 它之前的都是标题、「单位名称：×××」「2026年7月」等说明行——这些行**不画边框**，
 * 否则单位名称会被框起来，与 Excel 打印件对不上。
 */
function findHeaderStartRow(grid: Grid): number {
  const firstVisible = grid.hiddenCols.findIndex((hidden) => !hidden)
  if (firstVisible < 0) return 0
  for (let r = 0; r < grid.cells.length; r += 1) {
    if ((grid.cells[r]?.[firstVisible] ?? '').trim() === '序号') return r
  }
  return 0
}

/** 数据起始行：表头之后第一行序号为 1 的行；找不到就紧跟表头。 */
function findDataStartRow(grid: Grid, headerStart: number): number {
  const firstVisible = grid.hiddenCols.findIndex((hidden) => !hidden)
  for (let r = headerStart + 1; r < grid.cells.length; r += 1) {
    if ((grid.cells[r]?.[firstVisible] ?? '').trim() === '1') return r
  }
  return Math.min(headerStart + 1, grid.cells.length)
}

function renderGrid(grid: Grid, paper: SalaryPrintPaper, sheetName: string, printProfiles?: SalaryPrintHtmlOptions['printProfiles']): string {
  const kind = reportPrintKindForSheet(sheetName)
  const profile = printProfiles === undefined
    ? undefined
    : normalizeReportPrintProfile(printProfiles[kind], getRecommendedReportPrintProfile(kind, paper))
  const designWidthMm = profile && grid.widthMode === 'percent'
    ? kind === 'automatic' ? 206 : kind === 'insurance' ? 182 : 200
    : PAPER_CONTENT_WIDTH_MM[paper]
  const layout: ReportPrintPaginationLayout | undefined = profile ? {
    pageWidthMm: profile.orientation === 'landscape' ? 297 : 210,
    pageHeightMm: profile.orientation === 'landscape' ? 210 : 297,
    contentHeightMm: paper === 'small' ? 130 : profile.orientation === 'landscape' ? 210 : 297,
    ...profile,
    designWidthMm, topMarginMm: profile.marginTopMm ?? (['automatic', 'insurance', 'summary'].includes(kind) ? 6 : TOP_MARGIN_MM),
    bottomMarginMm: profile.marginBottomMm ?? BOTTOM_MARGIN_MM,
    maxBodyRowsPerPage: profile.rowsPerPage ?? grid.maxBodyRowsPerPage
  } : undefined
  if (layout && profile) {
    if (profile.widthMode === 'fit') {
      layout.marginLeftMm ??= SIDE_MARGIN_MM
      layout.marginRightMm ??= SIDE_MARGIN_MM
    }
    const availableWidth = layout.pageWidthMm - (layout.marginLeftMm ?? 0) - (layout.marginRightMm ?? 0)
      - (profile.widthMode === 'fit' ? 2 * Math.abs(profile.offsetXmm) : 0)
    if (availableWidth <= 0) throw new Error('打印左右边距没有留下可用宽度')
    if (profile.widthMode === 'fit') layout.scalePercent = availableWidth / designWidthMm * 100
  }
  const colCount = grid.colWidths.length
  const visibleCols: number[] = []
  for (let c = 0; c < colCount; c += 1) if (!grid.hiddenCols[c]) visibleCols.push(c)
  if (visibleCols.length === 0) return ''

  const headerStart = grid.borderlessLeadingRows ?? findHeaderStartRow(grid)
  const dataStart = findDataStartRow(grid, headerStart)
  const rowCount = grid.cells.length
  // 只标记表尾连续的合计/签字行，不改变任何单元格内容或工作簿。
  let footerStart = rowCount
  for (let r = rowCount - 1; r >= dataStart; r -= 1) {
    const text = (grid.cells[r] ?? []).join(' ').trim()
    if (!text || /^(合计|总计|备注|制表|审核|复核|签字|签名|负责人|单位负责人|会计|出纳)/.test(text)) footerStart = r
    else break
  }

  // HTML 的 rowspan 不能跨 thead/tbody 行组。自动生成右页和五险一金的中间空白列
  // 正是从第 3 行一路纵向合并到末行。视觉上仍是一条完整空白列，但在行组边界
  // 拆成上下两段合法 rowspan，避免进入 tbody 后右半区整体左移一列。
  const renderMerges = grid.merges.flatMap((merge): Merge[] => {
    if (merge.r0 < dataStart && merge.r1 >= dataStart) {
      return [
        { ...merge, r1: dataStart - 1 },
        { ...merge, r0: dataStart }
      ]
    }
    return [merge]
  })

  const spanByTopLeft = new Map<string, Merge>()
  const covered = new Set<string>()
  for (const merge of renderMerges) {
    spanByTopLeft.set(`${merge.r0},${merge.c0}`, merge)
    for (let r = merge.r0; r <= merge.r1; r += 1) {
      for (let c = merge.c0; c <= merge.c1; c += 1) {
        if (!(r === merge.r0 && c === merge.c0)) covered.add(`${r},${c}`)
      }
    }
  }

  const rowHtml = (r: number): string => {
    const rowClass =
      r < headerStart ? 'r-title' : r < dataStart ? 'r-head' : r === rowCount - 1 ? 'r-last' : 'r-data'
    let html = `<tr class="${rowClass}"${profile ? ` data-source-row="${r}"${r >= footerStart ? ' data-print-footer="true"' : ''}` : ''}>`
    for (const c of visibleCols) {
      const key = `${r},${c}`
      if (covered.has(key)) continue
      const merge = spanByTopLeft.get(key)
      let colspan = 1
      let rowspan = 1
      if (merge) {
        if (grid.hiddenCols[merge.c0]) continue
        for (let cc = merge.c0; cc <= merge.c1; cc += 1) {
          if (!grid.hiddenCols[cc] && cc !== merge.c0) colspan += 1
        }
        rowspan = merge.r1 - merge.r0 + 1
      }
      const text = grid.cells[r]?.[c] ?? ''
      const classes: string[] = []
      if (r === 0 && rowClass === 'r-title') classes.push('title-txt')
      if (grid.identityCols.has(c)) classes.push('id-card')
      else if (rowClass !== 'r-head' && rowClass !== 'r-title' && looksLikeAmount(text)) classes.push('num')
      const attrs =
        (rowspan > 1 ? ` rowspan="${rowspan}"` : '') +
        (colspan > 1 ? ` colspan="${colspan}"` : '') +
        (classes.length > 0 ? ` class="${classes.join(' ')}"` : '')
      html += `<td${attrs}>${withLineBreaks(text)}</td>`
    }
    return `${html}</tr>`
  }

  let thead = ''
  for (let r = 0; r < dataStart; r += 1) thead += rowHtml(r)
  const bodyRanges: Array<[number, number]> = []
  // 新排版由Chromium按实际字体测量；不能预先把跨25行的rowspan截断。
  const maxBodyRows = profile ? undefined : grid.maxBodyRowsPerPage
  if (maxBodyRows && maxBodyRows > 0) {
    for (let start = dataStart; start < rowCount; start += maxBodyRows) {
      bodyRanges.push([start, Math.min(start + maxBodyRows, rowCount)])
    }
  } else {
    bodyRanges.push([dataStart, rowCount])
  }
  if (bodyRanges.length === 0) bodyRanges.push([dataStart, dataStart])

  const bodyHtml = ([start, end]: [number, number]): string => {
    let html = ''
    for (let r = start; r < end; r += 1) html += rowHtml(r)
    return html
  }
  const sectionClass = grid.widthMode === 'px' ? 'sheet salary-workbook-sheet' : 'sheet'
  const sectionHtml = (content: string): string => {
    if (!profile || !layout) return `<section class="${sectionClass}">${content}</section>`
    const fontStyle = profile.fontFamily ? `;--print-font:${reportFontCss(profile.fontFamily)}` : ''
    return `<section class="${sectionClass}" data-sheet-name="${escapeHtml(sheetName)}" data-report-kind="${kind}" data-print-kind="${kind}" data-print-paper="${paper}" data-print-font="${encodeURIComponent(profile.fontFamily)}" ${reportPrintPaginationAttributes(layout)} style="${escapeHtml(reportPrintPaginationStyle(layout) + fontStyle)}"><div class="print-profile-content">${content}</div></section>`
  }

  if (grid.widthMode === 'percent') {
    const total = visibleCols.reduce((sum, c) => sum + (grid.colWidths[c] || 1), 0)
    const colgroup =
      '<colgroup>' +
      visibleCols
        .map((c) => `<col style="width:${(((grid.colWidths[c] || 1) / total) * 100).toFixed(3)}%">`)
        .join('') +
      '</colgroup>'
    return bodyRanges
      .map((range) => sectionHtml(`<table class="grid" style="width:100%">${colgroup}<thead>${thead}</thead><tbody>${bodyHtml(range)}</tbody></table>`))
      .join('')
  }

  const availablePx = designWidthMm * PX_PER_MM
  // Excel 列宽受工作簿默认字体影响，不能连同正文一起缩小。按实际正文所需宽度
  // 分配列宽；多级表头允许折行，金额仍完整单行显示。字号使用最终纸面像素。
  const textUnits = (text: string): number => Math.max(...text.split(/\r?\n/).map((line) =>
    Array.from(line).reduce((sum, char) => sum + (/[^\x00-\xff]/.test(char) ? 1 : 0.62), 0)), 0)
  const units = visibleCols.map((c) => {
    let width = 2
    for (let r = headerStart; r < rowCount; r += 1) {
      if (covered.has(`${r},${c}`)) continue
      const merge = spanByTopLeft.get(`${r},${c}`)
      if (merge && merge.c1 > merge.c0) continue
      const value = textUnits(grid.cells[r]?.[c] ?? '')
      width = Math.max(width, r < dataStart ? Math.min(4, value) : value)
    }
    return width
  })
  const paddingPx = 3
  const unitTotal = units.reduce((sum, width) => sum + width, 0)
  const fontPx = Math.min(11, (availablePx - paddingPx * visibleCols.length) / unitTotal)
  const extraPx = Math.max(0, availablePx - unitTotal * fontPx - paddingPx * visibleCols.length)
  const originalWidth = visibleCols.reduce((sum, c) => sum + (grid.colWidths[c] || 50), 0)
  const widths = units.map((width, index) => width * fontPx + paddingPx +
    extraPx * (grid.colWidths[visibleCols[index]] || 50) / originalWidth)
  const colgroup =
    '<colgroup>' + widths.map((width) => `<col style="width:${width.toFixed(3)}px">`).join('') + '</colgroup>'
  return bodyRanges
    .map((range) => sectionHtml(`<div class="zoomer" style="--salary-font:${fontPx.toFixed(3)}px"><table class="grid" style="width:${availablePx}px">${colgroup}<thead>${thead}</thead><tbody>${bodyHtml(range)}</tbody></table></div>`))
    .join('')
}

function normalizeSheetName(name: string): string {
  return String(name ?? '').replace(/\s+/g, '')
}

function findWorkbookSheetEntry(
  workbook: XLSX.WorkBook,
  candidates: readonly string[]
): { actualName: string; canonicalName: string } | undefined {
  for (const candidate of candidates) {
    if (workbook.Sheets[candidate]) return { actualName: candidate, canonicalName: candidate }
  }
  for (const candidate of candidates) {
    const normalized = normalizeSheetName(candidate)
    const matched = workbook.SheetNames.find((name) => normalizeSheetName(name) === normalized)
    if (matched) return { actualName: matched, canonicalName: candidate }
  }
  return undefined
}

function buildWorkbookGrid(
  workbook: XLSX.WorkBook,
  sheetName: string,
  options: SalaryPrintHtmlOptions
): Grid | null {
  const sheet = workbook.Sheets[sheetName]
  if (!sheet || !sheet['!ref']) return null
  const range = XLSX.utils.decode_range(sheet['!ref'])
  let colCount = range.e.c + 1
  const rowCount = range.e.r + 1
  const cols = sheet['!cols'] ?? []

  // !ref 包括只剩格式的空白格。仅裁掉尾部全空列，不移除表内空金额格或有表头的备注栏。
  // 有内容的合并单元格保留完整跨度，避免裁掉标题/签字栏的一部分。
  let lastContentCol = -1
  for (const address of Object.keys(sheet)) {
    if (address.startsWith('!')) continue
    const cell = sheet[address] as XLSX.CellObject
    if (String(cell.w ?? cell.v ?? '').trim() !== '') {
      lastContentCol = Math.max(lastContentCol, XLSX.utils.decode_cell(address).c)
    }
  }
  for (const merge of sheet['!merges'] ?? []) {
    const cell = sheet[XLSX.utils.encode_cell(merge.s)] as XLSX.CellObject | undefined
    if (String(cell?.w ?? cell?.v ?? '').trim() !== '') lastContentCol = Math.max(lastContentCol, merge.e.c)
  }
  // 个税是打印时补上的内容：源表这一列尚为空，也不能被当作格式残留裁掉。
  const isActive = normalizeSheetName(sheetName) === '公办在职'
  if (isActive && range.e.c >= ACTIVE_TAX_COL_INDEX) {
    const hasTaxHeaderAnchor = Array.from({ length: Math.min(rowCount, 8) }, (_, r) => {
      const cell = sheet[XLSX.utils.encode_cell({ r, c: ACTIVE_TAX_COL_INDEX - 1 })]
      return String(cell?.w ?? cell?.v ?? '').includes('公积金')
    }).some(Boolean)
    const hasTaxOverride = Array.from({ length: rowCount }, (_, r) => {
      const cell = sheet[XLSX.utils.encode_cell({ r, c: ACTIVE_ID_COL_INDEX })]
      return Object.prototype.hasOwnProperty.call(options.taxByIdCard ?? {}, String(cell?.w ?? cell?.v ?? '').trim().toUpperCase())
    }).some(Boolean)
    if (hasTaxHeaderAnchor || hasTaxOverride) lastContentCol = Math.max(lastContentCol, ACTIVE_TAX_COL_INDEX)
  }
  if (lastContentCol < 0) return null
  colCount = Math.min(colCount, lastContentCol + 1)

  const colWidths: number[] = []
  const hiddenCols: boolean[] = []
  for (let c = 0; c < colCount; c += 1) {
    const meta = cols[c] as { wpx?: number; hidden?: boolean } | undefined
    colWidths.push(meta?.wpx ? Math.round(meta.wpx) : 50)
    hiddenCols.push(Boolean(meta?.hidden))
  }

  const rawCell = (r: number, c: number): string => {
    const cell = sheet[XLSX.utils.encode_cell({ r, c })] as { w?: string; v?: unknown } | undefined
    if (!cell) return ''
    return String(cell.w !== undefined ? cell.w : (cell.v ?? ''))
  }

  const taxMap = options.taxByIdCard ?? {}
  const cells: string[][] = []
  for (let r = 0; r < rowCount; r += 1) {
    const row: string[] = []
    for (let c = 0; c < colCount; c += 1) {
      let text = rawCell(r, c)
      if (isActive && c === ACTIVE_TAX_COL_INDEX) {
        const idCard = rawCell(r, ACTIVE_ID_COL_INDEX).trim().toUpperCase()
        if (idCard && Object.prototype.hasOwnProperty.call(taxMap, idCard)) {
          text = taxMap[idCard].toFixed(2)
        }
      }
      row.push(text)
    }
    cells.push(row)
  }

  // 个税列在源文件里表头为空（值由系统写入）：在「住房公积金」同层补上「个税」。
  if (isActive) {
    for (let r = 0; r < Math.min(rowCount, 8); r += 1) {
      const self = (cells[r]?.[ACTIVE_TAX_COL_INDEX] ?? '').trim()
      const left = (cells[r]?.[ACTIVE_TAX_COL_INDEX - 1] ?? '').trim()
      if (self === '' && left.includes('公积金')) {
        cells[r][ACTIVE_TAX_COL_INDEX] = '个税'
        break
      }
    }
  }

  const merges: Merge[] = (sheet['!merges'] ?? []).filter((m) => m.s.c < colCount).map((m) => ({
    r0: m.s.r,
    c0: m.s.c,
    r1: m.e.r,
    c1: Math.min(m.e.c, colCount - 1)
  }))

  return {
    cells,
    widthMode: 'px',
    colWidths,
    hiddenCols,
    merges,
    identityCols: findIdentityColumns(cells),
    // 210*130 的公办在职、遗补统一每页最多 25 条；A4 保持 Chromium 自然分页。
    maxBodyRowsPerPage: options.paper === 'small' ? 25 : undefined
  }
}

function findIdentityColumns(cells: string[][]): Set<number> {
  const columns = new Set<number>()
  for (const row of cells.slice(0, 10)) {
    row.forEach((value, columnIndex) => {
      if (/^(?:身份证(?:号|号码)?|证件号码)$/.test(value.trim())) columns.add(columnIndex)
    })
  }
  return columns
}

function extraBorderlessLeadingRows(sheetName: string): number | undefined {
  if (sheetName === '自动生成' || sheetName === '五险一金') return 3
  if (sheetName === '工资汇总' || sheetName === '工资发放汇总' || sheetName === '工退遗汇总') return 2
  return undefined
}

function buildExtraGrid(sheet: SalaryExtraSheet): Grid {
  const cells = sheet.rows.map((row) => row.map((cell) => String(cell ?? '')))
  const colCount = cells.reduce((max, row) => Math.max(max, row.length), 0)
  for (const row of cells) while (row.length < colCount) row.push('')
  const colWidths =
    sheet.columnWidths && sheet.columnWidths.length === colCount
      ? sheet.columnWidths.slice()
      : new Array<number>(colCount).fill(1)
  const merges: Merge[] = []
  for (const spec of sheet.merges ?? []) {
    try {
      const range = XLSX.utils.decode_range(spec)
      merges.push({ r0: range.s.r, c0: range.s.c, r1: range.e.r, c1: range.e.c })
    } catch {
      // 少一个合并声明不影响可读性；为此抛错会挡住整份打印。
    }
  }
  return {
    cells,
    widthMode: 'percent',
    colWidths,
    hiddenCols: new Array<boolean>(colCount).fill(false),
    merges,
    borderlessLeadingRows: extraBorderlessLeadingRows(sheet.name),
    identityCols: findIdentityColumns(cells)
  }
}

function screenPaginationCss(paper: SalaryPrintPaper): string {
  const pageHeight = paper === 'small' ? 130 : 297
  return `
  @media screen {
    body.preview-paginated {
      min-width: calc(210mm + 40px);
      padding: 20px;
      background: #eef1f5;
    }
    body.preview-paginated > section.sheet { display: none; }
    .preview-pages {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 20px;
    }
    .preview-page {
      width: 210mm;
      height: ${pageHeight}mm;
      flex: 0 0 auto;
      overflow: hidden;
      padding: ${TOP_MARGIN_MM}mm ${SIDE_MARGIN_MM}mm ${BOTTOM_MARGIN_MM}mm;
      background: #fff;
      box-shadow: 0 2px 12px rgba(15, 23, 42, 0.18);
    }
    .preview-page .sheet {
      width: 100%;
      break-after: auto;
      page-break-after: auto;
    }
  }`
}

function screenPaginationScript(paper: SalaryPrintPaper): string {
  const contentHeightPx = (paper === 'small' ? 105 : 272) * PX_PER_MM
  return `<script>
  (() => {
    const sources = Array.from(document.querySelectorAll('body > section.sheet'));
    const pagesRoot = document.createElement('main');
    pagesRoot.className = 'preview-pages';
    document.body.classList.add('preview-paginated');
    document.body.appendChild(pagesRoot);
    const maxContentHeight = ${contentHeightPx.toFixed(3)};

    for (const source of sources) {
      const sourceTable = source.querySelector('table.grid');
      if (!sourceTable) continue;
      const sourceZoomer = sourceTable.parentElement && sourceTable.parentElement.classList.contains('zoomer')
        ? sourceTable.parentElement
        : null;
      const sourceRows = Array.from(sourceTable.tBodies[0]?.rows || []);

      const createPage = () => {
        const page = document.createElement('article');
        page.className = 'preview-page';
        const sheet = document.createElement('section');
        sheet.className = source.className;
        const table = sourceTable.cloneNode(false);
        for (const child of Array.from(sourceTable.children)) {
          if (child.tagName === 'COLGROUP' || child.tagName === 'THEAD') {
            table.appendChild(child.cloneNode(true));
          }
        }
        const tbody = document.createElement('tbody');
        table.appendChild(tbody);
        if (sourceZoomer) {
          const zoomer = sourceZoomer.cloneNode(false);
          zoomer.appendChild(table);
          sheet.appendChild(zoomer);
        } else {
          sheet.appendChild(table);
        }
        page.appendChild(sheet);
        pagesRoot.appendChild(page);
        return { sheet, tbody };
      };

      let current = createPage();
      for (const sourceRow of sourceRows) {
        const row = sourceRow.cloneNode(true);
        current.tbody.appendChild(row);
        if (current.sheet.getBoundingClientRect().height > maxContentHeight + 0.5 && current.tbody.rows.length > 1) {
          current.tbody.removeChild(row);
          current = createPage();
          current.tbody.appendChild(row);
        }
      }
    }
    document.body.dataset.previewPages = String(pagesRoot.children.length);
  })();
  </script>`
}

export async function buildSalaryPrintHtml(workbookPath: string, options: SalaryPrintHtmlOptions): Promise<string> {
  if (options.printProfiles !== undefined && (!options.printProfiles || typeof options.printProfiles !== 'object' || Array.isArray(options.printProfiles))) {
    throw new Error('打印报表配置无效')
  }
  const workbookSections: string[] = []
  const extraSections: string[] = []
  for (const sheet of options.salarySheets ?? []) {
    if (options.onlySheetCandidates && !options.onlySheetCandidates.includes(sheet.name)) continue
    const grid = buildExtraGrid(sheet)
    grid.widthMode = 'px'
    grid.maxBodyRowsPerPage = options.paper === 'small' ? 25 : undefined
    workbookSections.push(renderGrid(grid, options.paper, sheet.name, options.printProfiles))
  }
  if (workbookPath) {
    const workbook = (await readExternalWorkbook(workbookPath, { cellStyles: true }))
    const candidateEntry = options.onlySheetCandidates
      ? findWorkbookSheetEntry(workbook, options.onlySheetCandidates)
      : undefined
    if (options.onlySheetCandidates && !candidateEntry) throw new SalaryPrintSheetNotFoundError('工资表中没有所选工作表')
    const onlyEntry = options.onlySheet ? findWorkbookSheetEntry(workbook, [options.onlySheet]) : undefined
    const targets: Array<{ actualName: string; canonicalName: string }> = options.onlySheet
      ? onlyEntry ? [onlyEntry] : [{ actualName: options.onlySheet, canonicalName: options.onlySheet }]
      : options.onlySheetCandidates
        ? candidateEntry ? [candidateEntry] : []
        : SALARY_WORKBOOK_SHEET_CANDIDATES.reduce<Array<{ actualName: string; canonicalName: string }>>((entries, candidates) => {
            const matched = findWorkbookSheetEntry(workbook, candidates)
            if (matched) entries.push(matched)
            return entries
          }, [])
    for (const target of targets) {
      const grid = buildWorkbookGrid(workbook, target.actualName, options)
      if (!grid) continue
      const html = renderGrid(grid, options.paper, target.canonicalName, options.printProfiles)
      if (html) workbookSections.push(html)
    }
  }
  for (const extra of options.extraSheets ?? []) {
    const grid = buildExtraGrid(extra)
    if (extra.name === '校聘工资表') {
      grid.widthMode = 'px'
      grid.maxBodyRowsPerPage = options.paper === 'small' ? 25 : undefined
    }
    const html = renderGrid(grid, options.paper, extra.name, options.printProfiles)
    if (html) extraSections.push(html)
  }
  const sections = options.extraSheetsBeforeWorkbook
    ? [...extraSections, ...workbookSections]
    : [...workbookSections, ...extraSections]
  if (sections.length === 0) {
    throw new SalaryPrintSheetNotFoundError('没有可打印的内容（公办在职 / 遗补 / 退休房补）')
  }

  return `<!DOCTYPE html>
<html>
<head>
<meta charset="UTF-8">
${options.printProfiles !== undefined ? '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'none\'; style-src \'unsafe-inline\'; img-src data:; font-src \'none\'; connect-src \'none\'; base-uri \'none\'; form-action \'none\'">' : ''}
<title>${escapeHtml(options.title || '工资表')}</title>
<style>
  @page { size: ${PAGE_SIZE_CSS[options.paper]}; margin: ${PAGE_MARGIN_CSS[options.paper]}; }
  * { box-sizing: border-box; margin: 0; padding: 0; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
  body { font-family: '宋体', 'SimSun', serif; color: #000; }
  /* 每张表另起一页；最后一张不多留白纸。 */
  .sheet { break-after: page; page-break-after: always; }
  .sheet:last-child { break-after: auto; page-break-after: auto; }
  .zoomer { zoom: 1; }
  .grid { border-collapse: collapse; table-layout: fixed; }
  .grid td { border: 0.5px solid #000; padding: 1px 3px; font-size: 9px; line-height: 1.1; text-align: center; vertical-align: middle; white-space: nowrap; overflow: hidden; }
  /* 工资明细使用纸面字号，避免宽列把字体整体缩小。 */
  .salary-workbook-sheet .grid td { font-size: var(--salary-font); padding: 0.5px 1px; }
  .salary-workbook-sheet .grid td.num { font-family: Arial, sans-serif; text-align: center; }
  .salary-workbook-sheet .r-head td { white-space: normal; overflow-wrap: anywhere; }
  .salary-workbook-sheet .r-last td { white-space: normal; }
  .grid td.num { text-align: right; font-family: 'Consolas', 'Courier New', monospace; }
  .grid td.id-card { text-align: center; font-family: 'Consolas', 'Courier New', monospace; }
  .grid tr { break-inside: avoid; page-break-inside: avoid; }
  /* 表头逐页重复。 */
  .grid thead { display: table-header-group; }
  /* 标题与「单位名称/月份」行不画边框，与 Excel 打印件一致。 */
  .r-title td { border: none; font-weight: bold; }
  .r-title td.title-txt { font-size: 15px; letter-spacing: 2px; padding: 6px 0 2px; text-align: center; }
  tr.r-title + tr.r-title td { font-size: 10px; text-align: left; font-weight: normal; letter-spacing: 0; padding-bottom: 4px; }
  .salary-workbook-sheet .r-title td.title-txt { font-size: 17px; }
  .salary-workbook-sheet tr.r-title + tr.r-title td { font-size: 12px; }
  /* 表头只加粗，不加背景色。 */
  .r-head td { font-weight: bold; }
  .r-last td { white-space: pre; }
  ${options.printProfiles !== undefined ? `${REPORT_PRINT_PAGINATION_CSS}\n${MONTHLY_REPORT_PRINT_CSS}\n.sheet[data-print-layout]:not([data-print-font=""]) .print-profile-content, .sheet[data-print-layout]:not([data-print-font=""]) .grid td { font-family: var(--print-font); }` : options.screenPagination ? screenPaginationCss(options.paper) : ''}
</style>
</head>
<body>
${sections.join('\n')}
${options.screenPagination && options.printProfiles === undefined ? screenPaginationScript(options.paper) : ''}
</body>
</html>`
}

/** 两种模式都按 A4 页面送给 Chromium；210*130 由页边距把内容限制在顶部。 */
export function salaryPaperMicrons(_paper: SalaryPrintPaper): { width: number; height: number } {
  return { width: 210000, height: 297000 }
}
