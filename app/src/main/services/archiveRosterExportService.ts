import { writeFileSync } from 'node:fs'
import { basename } from 'node:path'
import type { Database } from 'better-sqlite3'
import ExcelJS from 'exceljs'
import type {
  ArchiveBatchChangeType,
  ArchivePersonRecordItem,
  ArchivePersonRecordsResult,
  ArchiveRosterExportResult,
  ArchiveRosterKind,
  ArchiveRosterRowItem,
  ArchiveRosterTableQuery,
  ArchiveRosterTableResult,
  ArchiveRosterTotals
} from '../../shared/archiveTypes'
import { alignRowCellsToHeadings } from '../../shared/officialSalaryStandards'
import { getUniqueDataOutputPath } from '../config/paths'
import { archiveDataVersion, listArchiveBatches, listArchiveBatchPages, rowArchiveYear } from './archiveService'
import { buildSchoolTeacherReadContext, getEnrichedArchivePageDetail } from './archiveAutoMatchService'

function round2(n: number): number {
  return Math.round(n * 100) / 100
}

function numOrNull(raw: unknown): number | null {
  if (raw === null || raw === undefined) return null
  const s = String(raw).trim().replace(/,/g, '')
  if (!s || /^[-—–]+$/.test(s)) return null
  const m = s.match(/-?\d+(?:\.\d+)?/)
  if (!m) return null
  const n = Number(m[0])
  return Number.isFinite(n) ? round2(n) : null
}

function inferRosterKind(changeType: ArchiveBatchChangeType | '', title: string): ArchiveRosterKind {
  if (changeType === 'probation_regular' || /定级|见习|转正/.test(title)) return 'new_hire_grade'
  if (changeType === 'grade_promotion' || /每年一次晋级|晋级|晋薪/.test(title)) return 'annual_promotion'
  return 'title_change'
}

/** 结合人工分类与批次标题推断变动类型，避免未手工打标的自动导入批次在按类型筛选时全部被滤空。 */
export function inferBatchChangeType(
  changeType: ArchiveBatchChangeType | '',
  title: string
): ArchiveBatchChangeType {
  if (changeType) return changeType
  const kind = inferRosterKind('', title)
  if (kind === 'new_hire_grade') return 'probation_regular'
  if (kind === 'annual_promotion') return 'grade_promotion'
  if (/调标|工资标准/.test(title)) return 'salary_standard'
  if (/职称|聘任|岗位|晋升/.test(title)) return 'post_appointment'
  return 'other'
}

export function rosterKindTitle(kind: ArchiveRosterKind): string {
  if (kind === 'annual_promotion') return '事业单位工作人员每年一次晋级花名册'
  if (kind === 'new_hire_grade') return '事业单位新参加工作人员工资定级花名册'
  return '事业单位专技人员职称等级变动花名册'
}

function formatGradeLevel(n: number | null, fallback = ''): string {
  if (n !== null && Number.isFinite(n) && n > 0) return `${Math.round(n)} 级`
  const cleaned = fallback.trim()
  if (!cleaned || /^[-—–]+$/.test(cleaned)) return '--'
  return cleaned
}

function formatYmDot(ym: string): string {
  const cleaned = String(ym ?? '').trim()
  if (!cleaned) return ''
  return cleaned.replace('-', '.')
}

function pickCellByHeading(
  headings: readonly string[],
  cells: readonly string[],
  pattern: RegExp,
  occurrence: 'first' | 'last' = 'first'
): string {
  let matched = ''
  for (let i = 0; i < headings.length; i += 1) {
    const h = String(headings[i] ?? '').replace(/\s+/g, '')
    if (pattern.test(h)) {
      const val = String(cells[i] ?? '').trim()
      if (occurrence === 'first') return val
      matched = val
    }
  }
  return matched
}

function sumNullable(items: readonly (number | null)[]): number {
  let total = 0
  for (const v of items) {
    if (v !== null && Number.isFinite(v)) total += v
  }
  return round2(total)
}

function computeTotals(rows: readonly ArchiveRosterRowItem[]): ArchiveRosterTotals {
  return {
    beforeSubtotal: sumNullable(rows.map((r) => r.beforeSubtotal)),
    beforePostSalary: sumNullable(rows.map((r) => r.beforePostSalary)),
    beforeGradeSalary: sumNullable(rows.map((r) => r.beforeGradeSalary)),
    beforeTeachingAllowance: sumNullable(rows.map((r) => r.beforeTeachingAllowance)),
    beforePostAllowance: sumNullable(rows.map((r) => r.beforePostAllowance)),
    beforeLivingAllowance: sumNullable(rows.map((r) => r.beforeLivingAllowance)),
    afterSubtotal: sumNullable(rows.map((r) => r.afterSubtotal)),
    afterPostSalary: sumNullable(rows.map((r) => r.afterPostSalary)),
    afterGradeSalary: sumNullable(rows.map((r) => r.afterGradeSalary)),
    afterTeachingAllowance: sumNullable(rows.map((r) => r.afterTeachingAllowance)),
    afterPostAllowance: sumNullable(rows.map((r) => r.afterPostAllowance)),
    afterLivingAllowance: sumNullable(rows.map((r) => r.afterLivingAllowance)),
    monthlyDelta: sumNullable(rows.map((r) => r.monthlyDelta)),
    backpayAmount: sumNullable(rows.map((r) => r.backpayAmount))
  }
}

/**
 * 查询客户端「电子花名册」连续明细表（不按每页 10 行拆页，序号 1..N 连续延伸）。
 * 支持按年份、变动类型（晋薪/聘任/转正等）、单个批次、姓名/人员编号关键词筛选。
 */
const rosterCache = new WeakMap<Database, { key: string; table: ArchiveRosterTableResult }>()
const payFields = ['PostLevel', 'PostSalary', 'GradeLevel', 'GradeSalary', 'TeachingAllowance', 'PostAllowance', 'LivingAllowance'] as const

export function sliceRoster(table: ArchiveRosterTableResult, page: number): ArchiveRosterTableResult {
  const current = Math.min(Math.max(1, Math.ceil(table.rowCount / 60)), Math.max(1, page))
  return { ...table, page: current, rows: table.rows.slice((current - 1) * 60, current * 60) }
}

// Keep exactly one bounded filtered result per connection. The export operation
// always queries the entire range independently of the interactive cursor.
export function queryArchiveRosterPage(db: Database, unitId: string, unitKey: string, unitDisplay: string,
  query: ArchiveRosterTableQuery, actor: string): ArchiveRosterTableResult {
  if (query.page === undefined) return queryArchiveRosterTable(db, unitId, unitKey, unitDisplay, query)
  if (!Number.isSafeInteger(query.page) || query.page < 1) throw new Error('无效的名册页码')
  const stamp = archiveDataVersion(db)
  const key = JSON.stringify([unitId, unitKey, unitDisplay, actor, query.batchId, query.year,
    query.keyword, query.changeType, stamp])
  const cached = rosterCache.get(db)
  if (!db.inTransaction && cached?.key === key) return sliceRoster(cached.table, query.page)
  const table = queryArchiveRosterTable(db, unitId, unitKey, unitDisplay, query)
  table.changedBeforeKeys = payFields.filter(field => table.rows.some(row => {
    const before = row[`before${field}`]
    return before !== row[`after${field}`] || ((before == null || String(before) === '' || String(before) === '--') &&
      field !== 'PostLevel' && field !== 'TeachingAllowance')
  })).map(field => 'before' + field)
  if (!db.inTransaction && table.rowCount <= 5000 && stamp === archiveDataVersion(db)) {
    rosterCache.set(db, { key, table })
  }
  return sliceRoster(table, query.page)
}

export function queryArchiveRosterTable(
  db: Database,
  unitId: string,
  unitKey: string,
  unitDisplay: string,
  query: ArchiveRosterTableQuery = {}
): ArchiveRosterTableResult {
  const cleanBatchId = String(query.batchId ?? '').trim()
  const filterYear = query.year != null && Number.isFinite(Number(query.year)) ? Number(query.year) : null
  const filterType = query.changeType && query.changeType !== 'all' ? query.changeType : ''
  const kw = String(query.keyword ?? '').trim().toLowerCase()

  const allBatches = listArchiveBatches(db, unitId).filter(
    (b) => b.recognizedPageCount > 0 && b.publishStatus !== 'recalled'
  )
  const targetBatches = allBatches
    .filter((b) => {
      if (cleanBatchId && b.batchId !== cleanBatchId) return false
      if (filterYear !== null && !(b.businessYears ?? [b.archiveYear]).includes(filterYear)) return false
      if (filterType && !Object.values(b.pageTypes ?? {}).includes(filterType) && inferBatchChangeType(b.changeType, b.title || b.batchId) !== filterType) {
        return false
      }
      return true
    })
    .sort((a, b) => a.archiveYear - b.archiveYear || a.batchId.localeCompare(b.batchId))

  const rows: ArchiveRosterRowItem[] = []
  let seq = 1
  let teacherContext: ReturnType<typeof buildSchoolTeacherReadContext> | undefined
  const kindCounts: Record<ArchiveRosterKind, number> = {
    title_change: 0,
    annual_promotion: 0,
    new_hire_grade: 0
  }

  for (const batch of targetBatches) {
    const pages = listArchiveBatchPages(db, unitId, batch.batchId)
      .filter((p) => p.runCount > 0)
      .sort((a, b) => a.pageNo - b.pageNo)

    for (const page of pages) {
      const pageType = batch.pageTypes?.[page.pageId] || batch.changeType
      if (filterType && inferBatchChangeType(pageType,batch.title) !== filterType) continue
      const batchKind = inferRosterKind(pageType,batch.title)
      if (filterYear !== null && batch.pageYears && !batch.pageYears[page.pageId]?.includes(filterYear)) continue
      teacherContext ??= buildSchoolTeacherReadContext(db, unitKey)
      const detail = getEnrichedArchivePageDetail(db, unitId, page.pageId, unitKey, teacherContext.teachers, teacherContext.byName, batch)
      const latestRunId = detail.runs[detail.runs.length - 1]?.runId ?? ''
      const headings = detail.layoutMeta?.headings ?? []
      const pageRows = (latestRunId ? detail.rows.filter((r) => r.runId === latestRunId) : detail.rows).sort(
        (a, b) => a.rowIndex - b.rowIndex
      )

      for (const row of pageRows) {
        if (row.kind === 'unknown' || row.voided || row.localOnly) continue
        if (row.matchStatus === 'non_main' || row.structured?.isSummaryRow) continue

        const rawCells = row.latestRevision?.reviewedCells ?? row.rawCells
        const alignedObj = headings.length > 0 ? alignRowCellsToHeadings(rawCells, headings) : null
        const alignedHeadings = alignedObj ? alignedObj.headings : headings
        const aligned = alignedObj ? alignedObj.cells : rawCells
        const cal = row.calibration?.salary
        if (filterYear !== null && rowArchiveYear(cal?.effectiveYm,batch,batch.pageYearOverrides?.[page.pageId]??batch.pageDocumentYears?.[page.pageId]) !== filterYear) continue
        const fields = row.structured?.fields ?? {}

        const name = String(row.matchedTeacher?.name || row.structured?.name || '').trim()
        if (!name) continue
        const personCode = String(row.matchedTeacher?.personnelNo || row.structured?.personnelNo || '').trim()
        if (kw) {
          const hit =
            name.toLowerCase().includes(kw) ||
            personCode.toLowerCase().includes(kw) ||
            String(row.matchedTeacher?.identityLast4 ?? '').toLowerCase().includes(kw)
          if (!hit) continue
        }

        const gender =
          String(
            row.matchedTeacher?.gender ||
              row.structured?.gender ||
              pickCellByHeading(alignedHeadings, aligned, /性别/)
          ).trim()
        const workStartYm = formatYmDot(
          cal?.workStartYm ||
            row.structured?.workStartMonth ||
            row.matchedTeacher?.workStartMonth ||
            pickCellByHeading(alignedHeadings, aligned, /工作时间/)
        )
        const workingYears =
          (cal?.workingYears !== null && cal?.workingYears !== undefined ? `${cal.workingYears}年` : '') ||
          pickCellByHeading(alignedHeadings, aligned, /工作年限/) ||
          fields['工作年限'] ||
          ''
        const schoolingYears =
          pickCellByHeading(alignedHeadings, aligned, /应计学龄|学龄/) || fields['应计学龄'] || ''
        const education =
          pickCellByHeading(alignedHeadings, aligned, /最高学历|学历/) || fields['最高学历'] || ''

        const beforeTeaching = numOrNull(pickCellByHeading(alignedHeadings, aligned, /教护津贴|教龄津贴/, 'first'))
        const afterTeaching = numOrNull(pickCellByHeading(alignedHeadings, aligned, /教护津贴|教龄津贴/, 'last'))
        const backpayMonths = numOrNull(pickCellByHeading(alignedHeadings, aligned, /月数/, 'last'))
        const backpayAmount = numOrNull(pickCellByHeading(alignedHeadings, aligned, /补发金额|金额/, 'last'))

        const beforePostSalary = cal?.beforePostSalary ?? null
        const beforeGradeSalary = cal?.beforeGradeSalary ?? null
        const beforePostAllowance = cal?.beforePostAllowance ?? null
        const beforeLivingAllowance = cal?.beforeLivingAllowance ?? null
        const beforeSubtotal =
          cal?.beforeSubtotal ??
          sumNullable([beforePostSalary, beforeGradeSalary, beforeTeaching, beforePostAllowance, beforeLivingAllowance])

        const afterPostSalary = cal?.afterPostSalary ?? null
        const afterGradeSalary = cal?.afterGradeSalary ?? null
        const afterPostAllowance = cal?.afterPostAllowance ?? null
        const afterLivingAllowance = cal?.afterLivingAllowance ?? null
        const afterSubtotal =
          cal?.afterSubtotal ??
          sumNullable([afterPostSalary, afterGradeSalary, afterTeaching, afterPostAllowance, afterLivingAllowance])

        const monthlyDelta =
          cal?.monthlyDelta ??
          (afterSubtotal !== null && beforeSubtotal !== null ? round2(afterSubtotal - beforeSubtotal) : null)

        const beforeGradeRaw = pickCellByHeading(alignedHeadings, aligned, /^薪级$|变动前.*薪级/, 'first')
        const afterGradeRaw = pickCellByHeading(alignedHeadings, aligned, /^薪级$|变动后.*薪级/, 'last')

        kindCounts[batchKind] += 1
        rows.push({
          seq: seq++,
          batchId: batch.batchId,
          batchTitle: batch.title || batch.batchId,
          archiveYear: rowArchiveYear(cal?.effectiveYm,batch,batch.pageYearOverrides?.[page.pageId]??batch.pageDocumentYears?.[page.pageId]),
          changeType: batch.pageTypes?.[page.pageId] || batch.changeType,
          rosterKind: batchKind,
          pageId: page.pageId,
          pageNo: page.pageNo,
          rowId: row.rowId,
          rowIndex: row.rowIndex,
          personCode,
          name,
          gender,
          workStartYm,
          workingYears,
          schoolingYears,
          education,
          beforeSubtotal,
          beforePostLevel: cal?.beforePostLevel || (batchKind === 'new_hire_grade' ? '见习试用' : ''),
          beforePostSalary,
          beforeGradeLevel: formatGradeLevel(cal?.beforeGradeLevel ?? null, beforeGradeRaw),
          beforeGradeSalary,
          beforeTeachingAllowance: beforeTeaching,
          beforePostAllowance,
          beforeLivingAllowance,
          afterSubtotal,
          afterPostLevel: cal?.afterPostLevel || '',
          afterPostSalary,
          afterGradeLevel: formatGradeLevel(cal?.afterGradeLevel ?? null, afterGradeRaw),
          afterGradeSalary,
          afterTeachingAllowance: afterTeaching,
          afterPostAllowance,
          afterLivingAllowance,
          monthlyDelta,
          effectiveYm: formatYmDot(cal?.effectiveYm || ''),
          backpayMonths,
          backpayAmount,
          reviewIssueFields: [...new Set((row.calibration?.issues??[]).filter(i=>i.kind!=='context_missing').map(i=>i.field))],
          autoCorrectedFields: row.latestRevision && /^OCR(?:标准双向|双重算式)核验/.test(row.latestRevision.reviewer)
            ? (detail.layoutMeta?.headings??[]).filter((_,i)=>row.rawCells[i]!==row.latestRevision!.reviewedCells[i]) : [],
          matchStatus: row.matchStatus ?? 'unmatched'
        })
      }
    }
  }

  let dominantKind: ArchiveRosterKind = 'title_change'
  if (filterType === 'grade_promotion') dominantKind = 'annual_promotion'
  else if (filterType === 'probation_regular') dominantKind = 'new_hire_grade'
  else if (filterType === 'post_appointment') dominantKind = 'title_change'
  else if (kindCounts.annual_promotion >= kindCounts.title_change && kindCounts.annual_promotion >= kindCounts.new_hire_grade && kindCounts.annual_promotion > 0) {
    dominantKind = 'annual_promotion'
  } else if (kindCounts.new_hire_grade > kindCounts.title_change && kindCounts.new_hire_grade > 0) {
    dominantKind = 'new_hire_grade'
  }

  const totals = computeTotals(rows)
  const rosterTitle = rosterKindTitle(dominantKind)
  const approvalText =
    totals.backpayAmount > 0 && dominantKind === 'annual_promotion'
      ? `根据【苏人通〔2006〕322号文】文件规定，同意表中 ${rows.length} 人工资变动，月增资 ${totals.monthlyDelta} 元，共补发 ${totals.backpayAmount} 元。`
      : `根据【苏人通〔2006〕322号文】文件规定，同意表中 ${rows.length} 人工资变动，月增资 ${totals.monthlyDelta} 元。`

  const archiveYear =
    filterYear ?? (new Set(rows.map(r=>r.archiveYear)).size === 1 ? rows[0]?.archiveYear ?? null : null)

  return {
    unitDisplay,
    rosterKind: dominantKind,
    rosterTitle,
    archiveYear,
    approvalText,
    batchCount: targetBatches.length,
    rowCount: rows.length,
    totalMonthlyDelta: totals.monthlyDelta,
    totalBackpayAmount: totals.backpayAmount,
    totals,
    rows
  }
}

function colLetter(colIdx1Based: number): string {
  let n = colIdx1Based
  let s = ''
  while (n > 0) {
    const rem = (n - 1) % 26
    s = String.fromCharCode(65 + rem) + s
    n = Math.floor((n - 1) / 26)
  }
  return s
}

/**
 * 构建双 Sheet 电子花名册 Excel 工作簿（纯函数，便于测试校验）：
 * - Sheet 1「花名册」：1:1 复刻人社三类标准花名册（每页 10 行 + 审批意见框 + 本页小计/累计合计公式 + 签字栏）；
 * - Sheet 2「连续明细」：不分页、序号 1..N 连续排到底 + 底部合计行，方便筛选复制。
 */
export function buildArchiveRosterWorkbook(table: ArchiveRosterTableResult): ExcelJS.Workbook {
  const wb = new ExcelJS.Workbook()
  const kind = table.rosterKind
  const isNewHire = kind === 'new_hire_grade'
  const isAnnual = kind === 'annual_promotion'
  const totalCols = isNewHire ? 25 : 26
  const lastCol = colLetter(totalCols)
  const year = table.archiveYear ?? new Date().getFullYear()
  const today = new Date()
  const dateLabel = `${today.getFullYear()}年${today.getMonth() + 1}月${today.getDate()}日`

  const thinBorder: Partial<ExcelJS.Borders> = {
    top: { style: 'thin' },
    left: { style: 'thin' },
    bottom: { style: 'thin' },
    right: { style: 'thin' }
  }
  const baseFont: Partial<ExcelJS.Font> = { name: '宋体', size: 9 }
  const boldFont: Partial<ExcelJS.Font> = { name: '宋体', size: 9, bold: true }

  // -------------------------------------------------------------------------
  // Sheet 1：花名册（1:1 复刻人社 10 人/页打印版）
  // -------------------------------------------------------------------------
  const ws = wb.addWorksheet('花名册', {
    pageSetup: {
      paperSize: 9,
      orientation: 'landscape',
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0
    }
  })

  if (isNewHire) {
    ws.columns = [
      { width: 5 }, { width: 7 }, { width: 8 }, { width: 5 }, { width: 9 }, { width: 6 }, { width: 8 },
      { width: 7 }, { width: 9 }, { width: 7 }, { width: 6 }, { width: 7 }, { width: 7 }, { width: 7 },
      { width: 7 }, { width: 9 }, { width: 7 }, { width: 6 }, { width: 7 }, { width: 7 }, { width: 7 },
      { width: 7 }, { width: 9 }, { width: 5 }, { width: 8 }
    ]
  } else {
    ws.columns = [
      { width: 5 }, { width: 7 }, { width: 8 }, { width: 5 }, { width: 9 }, { width: 6 }, { width: 6 }, { width: 8 },
      { width: 7 }, { width: 9 }, { width: 7 }, { width: 6 }, { width: 7 }, { width: 7 }, { width: 7 },
      { width: 7 }, { width: 9 }, { width: 7 }, { width: 6 }, { width: 7 }, { width: 7 }, { width: 7 },
      { width: 7 }, { width: 9 }, { width: 5 }, { width: 8 }
    ]
  }

  // 列偏移：new_hire_grade 少了 F 列“工作年限”，从第 8 列开始全部左移 1 列
  const off = isNewHire ? -1 : 0
  const cBeforeSub = 9 + off
  const cAfterSub = 16 + off
  const cDelta = 23 + off
  const cEffYm = 24 + off
  const cMonths = 25 + off
  const cAmount = 26 + off

  const sumCols = isAnnual
    ? [cBeforeSub, cBeforeSub + 1, cBeforeSub + 3, cBeforeSub + 4, cBeforeSub + 5, cBeforeSub + 6, cAfterSub, cAfterSub + 1, cAfterSub + 3, cAfterSub + 4, cAfterSub + 5, cAfterSub + 6, cDelta, cAmount]
    : [cBeforeSub, cBeforeSub + 2, cBeforeSub + 4, cBeforeSub + 5, cBeforeSub + 6, cAfterSub, cAfterSub + 2, cAfterSub + 4, cAfterSub + 5, cAfterSub + 6, cDelta, cAmount]

  const pageSize = 10
  const pageCount = Math.max(1, Math.ceil(table.rows.length / pageSize))
  let prevTotalRow = 0

  for (let p = 0; p < pageCount; p += 1) {
    const base = p * 30 // 1-based start row = base + 1
    const rAppTop = base + 1
    const rAppBot = base + 4
    const rTitle = base + 6
    const rUnit = base + 8
    const rHead1 = base + 9
    const rHead2 = base + 10
    const rHead4 = base + 12
    const rHead5 = base + 13
    const rDataStart = base + 14
    const rDataEnd = base + 23
    const rPageSub = base + 24
    const rCumTotal = base + 25
    const rSign1 = base + 27
    const rSign2 = base + 29
    const rSign3 = base + 30

    // 审批机关意见框
    const appLabelCol = isAnnual || isNewHire ? 'Q' : 'R'
    const appTextCol = isAnnual || isNewHire ? 'R' : 'S'
    ws.mergeCells(`${appLabelCol}${rAppTop}:${appLabelCol}${rAppBot}`)
    ws.mergeCells(`${appTextCol}${rAppTop}:${lastCol}${rAppTop + 2}`)
    ws.mergeCells(`${appTextCol}${rAppBot}:${lastCol}${rAppBot}`)
    ws.getCell(`${appLabelCol}${rAppTop}`).value = '审批\n机关\n意见'
    ws.getCell(`${appLabelCol}${rAppTop}`).alignment = { horizontal: 'center', vertical: 'middle', wrapText: true }
    ws.getCell(`${appLabelCol}${rAppTop}`).font = baseFont
    ws.getCell(`${appTextCol}${rAppTop}`).value = table.approvalText
    ws.getCell(`${appTextCol}${rAppTop}`).alignment = { horizontal: 'left', vertical: 'middle', wrapText: true }
    ws.getCell(`${appTextCol}${rAppTop}`).font = baseFont
    ws.getCell(`${appTextCol}${rAppBot}`).value = dateLabel
    ws.getCell(`${appTextCol}${rAppBot}`).alignment = { horizontal: 'right', vertical: 'middle' }
    ws.getCell(`${appTextCol}${rAppBot}`).font = baseFont
    for (let rr = rAppTop; rr <= rAppBot; rr += 1) {
      ws.getRow(rr).height = 16
      for (let cc = appLabelCol.charCodeAt(0) - 64; cc <= totalCols; cc += 1) {
        ws.getCell(rr, cc).border = thinBorder
      }
    }

    // 标题行 & 单位行
    ws.mergeCells(`A${rTitle}:${lastCol}${rTitle}`)
    ws.getCell(`A${rTitle}`).value = table.rosterTitle
    ws.getCell(`A${rTitle}`).font = { name: '宋体', size: 16, bold: true }
    ws.getCell(`A${rTitle}`).alignment = { horizontal: 'center', vertical: 'middle' }
    ws.getRow(rTitle).height = 28

    ws.mergeCells(`A${rUnit}:C${rUnit}`)
    ws.getCell(`A${rUnit}`).value = '单位(盖章)：'
    ws.getCell(`A${rUnit}`).font = baseFont
    ws.getCell(`D${rUnit}`).value = table.unitDisplay
    ws.getCell(`D${rUnit}`).font = baseFont
    const unitRightStart = isAnnual ? 'Y' : isNewHire ? 'W' : 'X'
    ws.mergeCells(`${unitRightStart}${rUnit}:${lastCol}${rUnit}`)
    ws.getCell(`${unitRightStart}${rUnit}`).value = '单位：元'
    ws.getCell(`${unitRightStart}${rUnit}`).alignment = { horizontal: 'right', vertical: 'middle' }
    ws.getCell(`${unitRightStart}${rUnit}`).font = baseFont
    ws.getRow(rUnit).height = 18

    // 5 行合并表头
    const leftHeaders = isNewHire
      ? ['序\n号', '人员\n编号', '姓名', '性别', '工作\n时间', '应计\n学龄', '最高\n学历']
      : ['序\n号', '人员\n编号', '姓名', '性别', '工作\n时间', '工作\n年限', '应计\n学龄', '最高\n学历']
    leftHeaders.forEach((h, i) => {
      const col = colLetter(i + 1)
      ws.mergeCells(`${col}${rHead1}:${col}${rHead5}`)
      ws.getCell(rHead1, i + 1).value = h
    })

    const subHeaders = isAnnual
      ? ['小\n计', '岗位\n工资', '薪级', '薪级\n工资', '教护\n津贴', '义教\n津贴', '义教\n补贴']
      : ['小\n计', '岗位', '岗位\n工资', '薪级', '薪级\n工资', '义教\n津贴', '义教\n补贴']

    ws.mergeCells(`${colLetter(cBeforeSub)}${rHead1}:${colLetter(cBeforeSub + 6)}${rHead1}`)
    ws.getCell(rHead1, cBeforeSub).value = '变动前工资'
    ws.mergeCells(`${colLetter(cAfterSub)}${rHead1}:${colLetter(cAfterSub + 6)}${rHead1}`)
    ws.getCell(rHead1, cAfterSub).value = '变动后工资'

    subHeaders.forEach((h, i) => {
      const c1 = cBeforeSub + i
      const c2 = cAfterSub + i
      ws.mergeCells(`${colLetter(c1)}${rHead2}:${colLetter(c1)}${rHead5}`)
      ws.getCell(rHead2, c1).value = h
      ws.mergeCells(`${colLetter(c2)}${rHead2}:${colLetter(c2)}${rHead5}`)
      ws.getCell(rHead2, c2).value = h
    })

    ws.mergeCells(`${colLetter(cDelta)}${rHead1}:${colLetter(cDelta)}${rHead5}`)
    ws.getCell(rHead1, cDelta).value = '月\n增\n资\n额'
    ws.mergeCells(`${colLetter(cEffYm)}${rHead1}:${colLetter(cEffYm)}${rHead5}`)
    ws.getCell(rHead1, cEffYm).value = '起薪\n年月'
    ws.mergeCells(`${colLetter(cMonths)}${rHead1}:${colLetter(cAmount)}${rHead1 + 2}`)
    ws.getCell(rHead1, cMonths).value = `至${year}年12月补发`
    ws.mergeCells(`${colLetter(cMonths)}${rHead4}:${colLetter(cMonths)}${rHead5}`)
    ws.getCell(rHead4, cMonths).value = '月数'
    ws.mergeCells(`${colLetter(cAmount)}${rHead4}:${colLetter(cAmount)}${rHead5}`)
    ws.getCell(rHead4, cAmount).value = '金\n额'

    for (let rr = rHead1; rr <= rHead5; rr += 1) {
      ws.getRow(rr).height = 14
      for (let cc = 1; cc <= totalCols; cc += 1) {
        const cell = ws.getCell(rr, cc)
        cell.font = boldFont
        cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true }
        cell.border = thinBorder
      }
    }

    // 10 行数据区
    for (let i = 0; i < pageSize; i += 1) {
      const rr = rDataStart + i
      ws.getRow(rr).height = 20
      const item = table.rows[p * pageSize + i]
      ws.getCell(rr, 1).value = p * pageSize + i + 1
      if (item) {
        ws.getCell(rr, 2).value = item.personCode
        ws.getCell(rr, 3).value = item.name
        ws.getCell(rr, 4).value = item.gender
        ws.getCell(rr, 5).value = item.workStartYm
        if (isNewHire) {
          ws.getCell(rr, 6).value = item.schoolingYears
          ws.getCell(rr, 7).value = item.education
        } else {
          ws.getCell(rr, 6).value = item.workingYears
          ws.getCell(rr, 7).value = item.schoolingYears
          ws.getCell(rr, 8).value = item.education
        }

        ws.getCell(rr, cBeforeSub).value = item.beforeSubtotal
        ws.getCell(rr, cAfterSub).value = item.afterSubtotal
        if (isAnnual) {
          ws.getCell(rr, cBeforeSub + 1).value = item.beforePostSalary
          ws.getCell(rr, cBeforeSub + 2).value = item.beforeGradeLevel
          ws.getCell(rr, cBeforeSub + 3).value = item.beforeGradeSalary
          ws.getCell(rr, cBeforeSub + 4).value = item.beforeTeachingAllowance ?? '--'
          ws.getCell(rr, cBeforeSub + 5).value = item.beforePostAllowance
          ws.getCell(rr, cBeforeSub + 6).value = item.beforeLivingAllowance

          ws.getCell(rr, cAfterSub + 1).value = item.afterPostSalary
          ws.getCell(rr, cAfterSub + 2).value = item.afterGradeLevel
          ws.getCell(rr, cAfterSub + 3).value = item.afterGradeSalary
          ws.getCell(rr, cAfterSub + 4).value = item.afterTeachingAllowance ?? '--'
          ws.getCell(rr, cAfterSub + 5).value = item.afterPostAllowance
          ws.getCell(rr, cAfterSub + 6).value = item.afterLivingAllowance
        } else {
          ws.getCell(rr, cBeforeSub + 1).value = item.beforePostLevel
          ws.getCell(rr, cBeforeSub + 2).value = item.beforePostSalary
          ws.getCell(rr, cBeforeSub + 3).value = item.beforeGradeLevel
          ws.getCell(rr, cBeforeSub + 4).value = item.beforeGradeSalary ?? '--'
          ws.getCell(rr, cBeforeSub + 5).value = item.beforePostAllowance
          ws.getCell(rr, cBeforeSub + 6).value = item.beforeLivingAllowance

          ws.getCell(rr, cAfterSub + 1).value = item.afterPostLevel
          ws.getCell(rr, cAfterSub + 2).value = item.afterPostSalary
          ws.getCell(rr, cAfterSub + 3).value = item.afterGradeLevel
          ws.getCell(rr, cAfterSub + 4).value = item.afterGradeSalary
          ws.getCell(rr, cAfterSub + 5).value = item.afterPostAllowance
          ws.getCell(rr, cAfterSub + 6).value = item.afterLivingAllowance
        }

        ws.getCell(rr, cDelta).value = item.monthlyDelta
        ws.getCell(rr, cEffYm).value = item.effectiveYm
        ws.getCell(rr, cMonths).value = item.backpayMonths ?? 0
        ws.getCell(rr, cAmount).value = item.backpayAmount ?? '--'
      }

      for (let cc = 1; cc <= totalCols; cc += 1) {
        const cell = ws.getCell(rr, cc)
        cell.font = baseFont
        cell.alignment = { horizontal: 'center', vertical: 'middle' }
        cell.border = thinBorder
        if (typeof cell.value === 'number' && cc >= cBeforeSub && cc !== cMonths) {
          cell.numFmt = 'General;-General;--_ '
        }
      }
    }

    // 本页小计 & 累计合计
    const mergeLabelEnd = colLetter(cBeforeSub - 1)
    ws.mergeCells(`A${rPageSub}:${mergeLabelEnd}${rPageSub}`)
    ws.mergeCells(`A${rCumTotal}:${mergeLabelEnd}${rCumTotal}`)
    ws.getCell(rPageSub, 1).value = '本页小计'
    ws.getCell(rCumTotal, 1).value = '合计'
    ws.getRow(rPageSub).height = 20
    ws.getRow(rCumTotal).height = 20

    for (const cc of sumCols) {
      const L = colLetter(cc)
      ws.getCell(rPageSub, cc).value = { formula: `SUM(${L}${rDataStart}:${L}${rDataEnd})` }
      ws.getCell(rCumTotal, cc).value =
        p === 0
          ? { formula: `${L}${rPageSub}` }
          : { formula: `SUM(${L}${rPageSub},${L}${prevTotalRow})` }
    }
    for (const rr of [rPageSub, rCumTotal]) {
      for (let cc = 1; cc <= totalCols; cc += 1) {
        const cell = ws.getCell(rr, cc)
        cell.font = boldFont
        cell.alignment = { horizontal: 'center', vertical: 'middle' }
        cell.border = thinBorder
        if (sumCols.includes(cc)) cell.numFmt = 'General;-General;--_ '
      }
    }
    prevTotalRow = rCumTotal

    // 底部签字栏
    const sig1End = isAnnual ? 'H' : 'I'
    const sig2Start = isAnnual ? 'K' : isNewHire ? 'J' : 'L'
    const sig2End = isAnnual || isNewHire ? 'Q' : 'R'
    const sig3Start = isAnnual || isNewHire ? 'R' : 'S'
    ws.mergeCells(`A${rSign1}:${sig1End}${rSign1}`)
    ws.mergeCells(`${sig2Start}${rSign1}:${sig2End}${rSign1}`)
    ws.mergeCells(`${sig3Start}${rSign1}:${lastCol}${rSign1}`)
    ws.getCell(`A${rSign1}`).value = '单位负责人意见'
    ws.getCell(`${sig2Start}${rSign1}`).value = '主管部门意见'
    ws.getCell(`${sig3Start}${rSign1}`).value = '审批机关意见'

    ws.mergeCells(`A${rSign2}:${sig1End}${rSign2}`)
    ws.mergeCells(`${sig2Start}${rSign2}:${sig2End}${rSign2}`)
    ws.mergeCells(`${sig3Start}${rSign2}:${lastCol}${rSign2}`)
    ws.getCell(`A${rSign2}`).value = '制  表  人(签字)：'
    ws.getCell(`${sig2Start}${rSign2}`).value = '审 核 人(签字)：'
    ws.getCell(`${sig3Start}${rSign2}`).value = '审 批 人(签字)：'

    ws.mergeCells(`A${rSign3}:${sig1End}${rSign3}`)
    ws.mergeCells(`${sig2Start}${rSign3}:${sig2End}${rSign3}`)
    ws.mergeCells(`${sig3Start}${rSign3}:${lastCol}${rSign3}`)
    ws.getCell(`A${rSign3}`).value = dateLabel
    ws.getCell(`${sig2Start}${rSign3}`).value = dateLabel
    ws.getCell(`${sig3Start}${rSign3}`).value = dateLabel

    for (const rr of [rSign1, rSign2, rSign3]) {
      ws.getRow(rr).height = 18
      for (const col of ['A', sig2Start, sig3Start]) {
        const cell = ws.getCell(`${col}${rr}`)
        cell.font = baseFont
        cell.alignment = { horizontal: rr === rSign3 ? 'right' : 'left', vertical: 'middle' }
      }
    }
  }

  // -------------------------------------------------------------------------
  // Sheet 2：连续明细（不分页、序号 1..N 连续排到底，方便筛选与核对）
  // -------------------------------------------------------------------------
  const flatWs = wb.addWorksheet('连续明细')
  const flatHeaders = isAnnual
    ? [
        '序号', '人员编号', '姓名', '性别', '工作时间', '工作年限', '应计学龄', '最高学历',
        '变动前小计', '变动前岗位工资', '变动前薪级', '变动前薪级工资', '变动前教护津贴', '变动前义教津贴', '变动前义教补贴',
        '变动后小计', '变动后岗位工资', '变动后薪级', '变动后薪级工资', '变动后教护津贴', '变动后义教津贴', '变动后义教补贴',
        '月增资额', '起薪年月', '补发月数', '补发金额', '来源批次'
      ]
    : [
        '序号', '人员编号', '姓名', '性别', '工作时间', '工作年限', '应计学龄', '最高学历',
        '变动前小计', '变动前岗位', '变动前岗位工资', '变动前薪级', '变动前薪级工资', '变动前义教津贴', '变动前义教补贴',
        '变动后小计', '变动后岗位', '变动后岗位工资', '变动后薪级', '变动后薪级工资', '变动后义教津贴', '变动后义教补贴',
        '月增资额', '起薪年月', '补发月数', '补发金额', '来源批次'
      ]

  flatWs.addRow(flatHeaders)
  flatWs.getRow(1).height = 24
  for (let cc = 1; cc <= flatHeaders.length; cc += 1) {
    const cell = flatWs.getCell(1, cc)
    cell.font = boldFont
    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true }
    cell.border = thinBorder
  }

  for (const item of table.rows) {
    const rowVals = isAnnual
      ? [
          item.seq, item.personCode, item.name, item.gender, item.workStartYm, item.workingYears, item.schoolingYears, item.education,
          item.beforeSubtotal, item.beforePostSalary, item.beforeGradeLevel, item.beforeGradeSalary, item.beforeTeachingAllowance, item.beforePostAllowance, item.beforeLivingAllowance,
          item.afterSubtotal, item.afterPostSalary, item.afterGradeLevel, item.afterGradeSalary, item.afterTeachingAllowance, item.afterPostAllowance, item.afterLivingAllowance,
          item.monthlyDelta, item.effectiveYm, item.backpayMonths, item.backpayAmount, item.batchTitle
        ]
      : [
          item.seq, item.personCode, item.name, item.gender, item.workStartYm, item.workingYears, item.schoolingYears, item.education,
          item.beforeSubtotal, item.beforePostLevel, item.beforePostSalary, item.beforeGradeLevel, item.beforeGradeSalary, item.beforePostAllowance, item.beforeLivingAllowance,
          item.afterSubtotal, item.afterPostLevel, item.afterPostSalary, item.afterGradeLevel, item.afterGradeSalary, item.afterPostAllowance, item.afterLivingAllowance,
          item.monthlyDelta, item.effectiveYm, item.backpayMonths, item.backpayAmount, item.batchTitle
        ]
    const row = flatWs.addRow(rowVals)
    row.height = 20
    row.eachCell({ includeEmpty: true }, (cell) => {
      cell.font = baseFont
      cell.alignment = { horizontal: 'center', vertical: 'middle' }
      cell.border = thinBorder
    })
  }

  const flatTotalRowIdx = table.rows.length + 2
  flatWs.getCell(flatTotalRowIdx, 1).value = '合计'
  flatWs.getCell(flatTotalRowIdx, 3).value =
    table.rows.length > 0 ? { formula: `COUNTA(C2:C${flatTotalRowIdx - 1})` } : 0
  const flatSumCols = isAnnual
    ? [9, 10, 12, 13, 14, 15, 16, 17, 19, 20, 21, 22, 23, 26]
    : [9, 11, 13, 14, 15, 16, 18, 20, 21, 22, 23, 26]
  if (table.rows.length > 0) {
    for (const cc of flatSumCols) {
      const L = colLetter(cc)
      flatWs.getCell(flatTotalRowIdx, cc).value = { formula: `SUM(${L}2:${L}${flatTotalRowIdx - 1})` }
    }
  }
  flatWs.getRow(flatTotalRowIdx).height = 22
  for (let cc = 1; cc <= flatHeaders.length; cc += 1) {
    const cell = flatWs.getCell(flatTotalRowIdx, cc)
    cell.font = boldFont
    cell.alignment = { horizontal: 'center', vertical: 'middle' }
    cell.border = thinBorder
  }
  flatWs.columns = flatHeaders.map((h, idx) => ({
    width: idx === flatHeaders.length - 1 ? 26 : h.length >= 6 ? 12 : 9
  }))

  return wb
}

function stamp(): string {
  const d = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`
}

export async function exportArchiveRosterExcel(
  db: Database,
  unitId: string,
  unitKey: string,
  unitDisplay: string,
  query: ArchiveRosterTableQuery = {}
): Promise<ArchiveRosterExportResult> {
  const table = queryArchiveRosterTable(db, unitId, unitKey, unitDisplay, query)
  if (table.rows.length === 0) {
    throw new Error('当前筛选条件下没有可导出的已识别档案记录')
  }
  const wb = buildArchiveRosterWorkbook(table)
  const yearTag = table.archiveYear ? `${table.archiveYear}年` : ''
  const outputPath = getUniqueDataOutputPath(`${yearTag}${table.rosterTitle}_${stamp()}.xlsx`)
  const buf = await wb.xlsx.writeBuffer()
  writeFileSync(outputPath, Buffer.from(buf as ArrayBuffer))
  return {
    filePath: outputPath,
    fileName: basename(outputPath),
    rowCount: table.rowCount,
    pageCount: Math.max(1, Math.ceil(table.rowCount / 10)),
    rosterTitle: table.rosterTitle
  }
}

/**
 * 跨全部年份与批次按人查找该教职工命中的所有档案图片/记录（用于「按人查档」）。
 */
export function queryArchivePersonRecords(
  db: Database,
  unitId: string,
  unitKey: string,
  queryRaw: string
): ArchivePersonRecordsResult {
  const q = String(queryRaw ?? '').trim()
  const kw = q.toLowerCase()
  if (!kw) {
    return { query: '', totalCount: 0, records: [] }
  }

  const allBatches = listArchiveBatches(db, unitId).filter(
    (b) => b.recognizedPageCount > 0 && b.publishStatus !== 'recalled'
  )
  const records: ArchivePersonRecordItem[] = []
  let teacherContext: ReturnType<typeof buildSchoolTeacherReadContext> | undefined

  for (const batch of allBatches) {
    const pages = listArchiveBatchPages(db, unitId, batch.batchId).filter((p) => p.runCount > 0)
    for (const page of pages) {
      teacherContext ??= buildSchoolTeacherReadContext(db, unitKey)
      const detail = getEnrichedArchivePageDetail(db, unitId, page.pageId, unitKey, teacherContext.teachers, teacherContext.byName, batch)
      const latestRunId = detail.runs[detail.runs.length - 1]?.runId ?? ''
      const headings = detail.layoutMeta?.headings ?? []
      const pageRows = latestRunId ? detail.rows.filter((r) => r.runId === latestRunId) : detail.rows

      for (const row of pageRows) {
        if (row.kind === 'unknown' || row.voided || row.localOnly) continue
        if (row.matchStatus === 'non_main' || row.structured?.isSummaryRow) continue

        const name = String(row.matchedTeacher?.name || row.structured?.name || '').trim()
        const personCode = String(row.matchedTeacher?.personnelNo || row.structured?.personnelNo || '').trim()
        const identityLast4 = String(row.matchedTeacher?.identityLast4 || '').trim()
        const hit =
          name.toLowerCase().includes(kw) ||
          personCode.toLowerCase().includes(kw) ||
          (identityLast4 && identityLast4.toLowerCase().includes(kw))
        if (!hit) continue

        const rawCells = row.latestRevision?.reviewedCells ?? row.rawCells
        const alignedObj = headings.length > 0 ? alignRowCellsToHeadings(rawCells, headings) : null
        const alignedHeadings = alignedObj ? alignedObj.headings : headings
        const aligned = alignedObj ? alignedObj.cells : rawCells
        const fields = row.structured?.fields ?? {}
        const cal = row.calibration?.salary
        const pageType = batch.pageTypes?.[page.pageId] || batch.changeType
        const batchKind = inferRosterKind(pageType, batch.title)

        const workingYears =
          (cal?.workingYears !== null && cal?.workingYears !== undefined ? `${cal.workingYears}年` : '') ||
          pickCellByHeading(alignedHeadings, aligned, /工作年限/) ||
          fields['工作年限'] ||
          ''
        const schoolingYears =
          pickCellByHeading(alignedHeadings, aligned, /应计学龄|学龄/) || fields['应计学龄'] || ''
        const education =
          pickCellByHeading(alignedHeadings, aligned, /最高学历|学历/) || fields['最高学历'] || ''

        const beforeTeaching = numOrNull(pickCellByHeading(alignedHeadings, aligned, /教护津贴|教龄津贴/, 'first'))
        const afterTeaching = numOrNull(pickCellByHeading(alignedHeadings, aligned, /教护津贴|教龄津贴/, 'last'))
        const backpayMonths = numOrNull(pickCellByHeading(alignedHeadings, aligned, /月数/, 'last'))
        const backpayAmount = numOrNull(pickCellByHeading(alignedHeadings, aligned, /补发金额|金额/, 'last'))

        const beforePostSalary = cal?.beforePostSalary ?? null
        const beforeGradeSalary = cal?.beforeGradeSalary ?? null
        const beforePostAllowance = cal?.beforePostAllowance ?? null
        const beforeLivingAllowance = cal?.beforeLivingAllowance ?? null
        const beforeSubtotal =
          cal?.beforeSubtotal ??
          sumNullable([beforePostSalary, beforeGradeSalary, beforeTeaching, beforePostAllowance, beforeLivingAllowance])

        const afterPostSalary = cal?.afterPostSalary ?? null
        const afterGradeSalary = cal?.afterGradeSalary ?? null
        const afterPostAllowance = cal?.afterPostAllowance ?? null
        const afterLivingAllowance = cal?.afterLivingAllowance ?? null
        const afterSubtotal =
          cal?.afterSubtotal ??
          sumNullable([afterPostSalary, afterGradeSalary, afterTeaching, afterPostAllowance, afterLivingAllowance])

        const monthlyDelta =
          cal?.monthlyDelta ??
          (afterSubtotal !== null && beforeSubtotal !== null ? round2(afterSubtotal - beforeSubtotal) : null)

        const beforeGradeRaw = pickCellByHeading(alignedHeadings, aligned, /^薪级$|变动前.*薪级/, 'first')
        const afterGradeRaw = pickCellByHeading(alignedHeadings, aligned, /^薪级$|变动后.*薪级/, 'last')

        records.push({
          batchId: batch.batchId,
          batchTitle: batch.title || batch.batchId,
          archiveYear: rowArchiveYear(cal?.effectiveYm,batch,batch.pageYearOverrides?.[page.pageId]??batch.pageDocumentYears?.[page.pageId]),
          changeType: pageType,
          pageId: page.pageId,
          pageNo: page.pageNo,
          fileId: page.fileId,
          rowId: row.rowId,
          rowIndex: row.rowIndex,
          name,
          personCode,
          identityLast4,
          effectiveYm: formatYmDot(cal?.effectiveYm || ''),
          workingYears,
          schoolingYears,
          education,
          beforeSubtotal,
          beforePostLevel: cal?.beforePostLevel || (batchKind === 'new_hire_grade' ? '见习试用' : ''),
          beforePostSalary,
          beforeGradeLevel: formatGradeLevel(cal?.beforeGradeLevel ?? null, beforeGradeRaw),
          beforeGradeSalary,
          beforeTeachingAllowance: beforeTeaching,
          beforePostAllowance,
          beforeLivingAllowance,
          afterSubtotal,
          afterPostLevel: cal?.afterPostLevel || '',
          afterPostSalary,
          afterGradeLevel: formatGradeLevel(cal?.afterGradeLevel ?? null, afterGradeRaw),
          afterGradeSalary,
          afterTeachingAllowance: afterTeaching,
          afterPostAllowance,
          afterLivingAllowance,
          monthlyDelta,
          backpayMonths,
          backpayAmount,
          changeSummary: row.structured?.changeSummary || '',
          reviewIssueFields: [...new Set((row.calibration?.issues??[]).filter(i=>i.kind!=='context_missing').map(i=>i.field))],
          autoCorrectedFields: row.latestRevision && /^OCR(?:标准双向|双重算式)核验/.test(row.latestRevision.reviewer)
            ? (detail.layoutMeta?.headings??[]).filter((_,i)=>row.rawCells[i]!==row.latestRevision!.reviewedCells[i]) : [],
          matchStatus: row.matchStatus ?? 'unmatched'
        })
      }
    }
  }

  records.sort(
    (a, b) =>
      b.archiveYear - a.archiveYear ||
      b.effectiveYm.localeCompare(a.effectiveYm) ||
      a.batchId.localeCompare(b.batchId) ||
      a.pageNo - b.pageNo ||
      a.rowIndex - b.rowIndex
  )

  return {
    query: q,
    totalCount: records.length,
    records
  }
}
