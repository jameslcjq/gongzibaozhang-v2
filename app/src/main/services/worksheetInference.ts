import { readExternalWorkbook } from './readExternalWorkbook'
import { basename, extname } from 'node:path'
import * as XLSX from 'xlsx'
import { readWorksheetMetadata } from '../db/metadata'
import type { WorksheetMeta } from '../../shared/types'

// 表名。一体化在职/退休/其他是改名前的旧名（现为 在职工资/退休工资/其他工资）；
// 预算在职/退休/其他随预算模块在 2026-09-19 删除。两批都已从元数据里移除，
// 留着别名和多级表头配置只会命中一张不存在的表。
const N = {
  activeSalary: '\u5728\u804c\u5de5\u8d44',
  retiredSalary: '\u9000\u4f11\u5de5\u8d44',
  otherSalary: '\u5176\u4ed6\u5de5\u8d44',
  townshipAllowance: '\u4e61\u9547\u8865\u8d34'
}

const F = {
  salaryTypeName: '\u5de5\u8d44\u7c7b\u522b\u540d\u79f0',
  remark1: '\u5907\u6ce8\u4e00',
}

const headerAliases: Record<string, Record<string, string>> = {}

// \u6587\u4ef6\u540d\u522b\u540d\u53ea\u662f\u5019\u9009\uff0c\u547d\u4e2d\u540e\u4ecd\u8981\u6309\u5185\u5bb9\u786e\u8ba4\uff08AGENTS.md \u5bfc\u5165\u89c4\u5219 \u00a77\uff09\u3002
// \u5de5\u8d44\u5e74\u62a5\u66fe\u662f\u552f\u4e00\u4e00\u6761\uff0c\u8be5\u6a21\u5757\u5df2\u4e8e 2026-09-22 \u5220\u9664\u3002
const fileNameAliases: Array<{ keyword: string; worksheetName: string }> = []

export type MultiRowConfig = {
  worksheetName: string
  titleRow: number
  titleKeyword: string
  leafHeaderRow: number
  dataStartRow: number
  hardcodedHeaders?: string[]
  useWorksheetFields?: boolean
  dataColumnCount?: number
  firstColumnMustBeNumeric?: boolean
}

export const multiRowConfigs: MultiRowConfig[] = [
  {
    worksheetName: N.townshipAllowance,
    titleRow: 0,
    titleKeyword: '\u6cad\u9633\u53bf\u4e61\u9547\u5de5\u4f5c\u8865\u8d34\u5ba1\u6279\u8868',
    leafHeaderRow: 3,
    dataStartRow: 4,
    firstColumnMustBeNumeric: true
  }
]

export function getHeaderAliases(worksheetName: string): Record<string, string> {
  return headerAliases[worksheetName] ?? {}
}

export function getMultiRowConfig(worksheetName: string): MultiRowConfig | undefined {
  return multiRowConfigs.find((item) => item.worksheetName === worksheetName)
}

export type SplitRule = {
  match: 'non-empty' | 'empty' | 'equals'
  value?: string
  target: string
}

export type SplitConfig = {
  worksheetName: string
  field: string
  rules: SplitRule[]
}

export const splitConfigs: SplitConfig[] = [
  {
    worksheetName: N.retiredSalary,
    field: F.remark1,
    rules: [
      { match: 'non-empty', target: N.otherSalary },
      { match: 'empty', target: N.retiredSalary }
    ]
  }
]

export function getSplitConfig(worksheetName: string): SplitConfig | undefined {
  return splitConfigs.find((item) => item.worksheetName === worksheetName)
}

export type WorksheetInferenceResult =
  | { worksheet: WorksheetMeta; reason?: undefined }
  | { worksheet?: undefined; reason: string }

export async function inferWorksheet(filePath: string): Promise<WorksheetInferenceResult> {
  const worksheets = readWorksheetMetadata()

  let workbook: XLSX.WorkBook
  try {
    workbook = (await readExternalWorkbook(filePath, { cellDates: false, type: 'buffer' }))
  } catch (error) {
    return { reason: `read failed: ${(error as Error).message}` }
  }

  const aoa = readFirstSheetAoa(workbook)

  // 文件名别名只作候选：命中后仍要用工作簿内容（多级表头标题行）验真，
  // 避免「其他人员」这类宽泛关键词把一体化工资明细误判成预算表。验真失败则回落到内容推断。
  const fileName = basename(filePath, extname(filePath))
  const alias = fileNameAliases.find((item) => fileName.includes(item.keyword))
  if (alias && aliasMatchesContent(aoa, alias.worksheetName)) {
    const worksheet = worksheets.find((item) => item.name === alias.worksheetName)
    if (worksheet) return { worksheet }
  }

  const multiRowMatch = matchMultiRowForm(aoa, worksheets)
  if (multiRowMatch) return { worksheet: multiRowMatch }

  const headerRow = findBestHeaderRow(aoa, worksheets)
  if (!headerRow) {
    return { reason: 'no matching header row found' }
  }

  const matches = getSignatureMatches(headerRow.headers, worksheets)
  // 混了多种工资类别的工作簿一律拒收：整本只能落进一张表，按第一行猜就会把
  // 在职和退休拌在一起写进同一张表，而且写进去之后没有任何地方看得出来。
  const salaryCategories = collectSalaryWorksheetTargets(aoa, headerRow)
  if (salaryCategories.length > 1) {
    return {
      reason: `工作簿同时包含多种工资类别（${salaryCategories.join('、')}），无法确定应导入哪张工资表。请在一体化按工资类别分别导出后再导入。`
    }
  }
  if (matches.length === 1) return { worksheet: matches[0].worksheet }
  if (matches.length > 1) {
    const salaryMatch = pickSalaryWorksheetMatch(aoa, headerRow, matches, salaryCategories[0])
    if (salaryMatch) return { worksheet: salaryMatch }
    const best = pickUniqueBestMatch(matches)
    if (best) return { worksheet: best }
    return { reason: `header matched multiple worksheets: ${matches.map((item) => item.worksheet.name).join(', ')}` }
  }

  const closest = findClosest(headerRow.headers, worksheets)
  return { reason: buildMismatchReason(headerRow.headers, closest) }
}

function readFirstSheetAoa(workbook: XLSX.WorkBook): unknown[][] {
  const sheetName = workbook.SheetNames[0]
  if (!sheetName) return []
  const sheet = workbook.Sheets[sheetName]
  return XLSX.utils.sheet_to_json<unknown[]>(sheet, {
    header: 1,
    defval: null,
    raw: false
  })
}

export function findBestHeaderRow(
  aoa: unknown[][],
  worksheets: WorksheetMeta[]
): { rowIndex: number; headers: string[] } | undefined {
  let best: { rowIndex: number; headers: string[]; score: number } | undefined

  aoa.slice(0, 30).forEach((row, rowIndex) => {
    const headers = getHeadersFromRow(row)
    if (headers.length === 0) return
    const closest = findClosest(headers, worksheets)
    const score = closest?.matchedCount ?? 0
    if (!best || score > best.score) {
      best = { rowIndex, headers, score }
    }
  })

  return best && best.score >= 2 ? { rowIndex: best.rowIndex, headers: best.headers } : undefined
}

function getHeadersFromRow(row: unknown[]): string[] {
  return trimTrailing(row).map((value) => normalize(value))
}

// 校验某文件名别名的目标表是否与工作簿内容一致：目标表都是带多级表头的预算/年报表，
// 用其 multiRowConfig 的标题行关键字验真；无配置或标题行不含关键字都算不一致。
function aliasMatchesContent(aoa: unknown[][], worksheetName: string): boolean {
  const config = getMultiRowConfig(worksheetName)
  if (!config) return false
  const titleRow = aoa[config.titleRow]
  if (!titleRow) return false
  const flat = titleRow.map((value) => normalize(value)).join('')
  return flat.includes(config.titleKeyword)
}

function matchMultiRowForm(
  aoa: unknown[][],
  worksheets: WorksheetMeta[]
): WorksheetMeta | undefined {
  for (const config of multiRowConfigs) {
    const titleRow = aoa[config.titleRow]
    if (!titleRow) continue
    const flat = titleRow.map((value) => normalize(value)).join('')
    if (!flat.includes(config.titleKeyword)) continue

    const target = worksheets.find((item) => item.name === config.worksheetName)
    if (target) return target
  }
  return undefined
}

type SignatureMatch = {
  worksheet: WorksheetMeta
  matchedCount: number
}

function getSignatureMatches(headers: string[], worksheets: WorksheetMeta[]): SignatureMatch[] {
  return worksheets
    .map((worksheet) => ({
      worksheet,
      matchedCount: countMatches(headers, worksheet)
    }))
    .filter((match) => {
      return match.matchedCount >= Math.max(2, Math.min(headers.length, match.worksheet.fields.length) * 0.8)
    })
}

function pickUniqueBestMatch(matches: SignatureMatch[]): WorksheetMeta | undefined {
  const sorted = [...matches].sort((left, right) => right.matchedCount - left.matchedCount)
  const best = sorted[0]
  const second = sorted[1]
  if (!best) return undefined
  if (!second || second.matchedCount < best.matchedCount) return best.worksheet
  // On a tie, prefer the worksheet that owns a splitConfig — it's the routing source
  const topScore = best.matchedCount
  const tied = sorted.filter((m) => m.matchedCount === topScore)
  const withSplit = tied.find((m) => splitConfigs.some((c) => c.worksheetName === m.worksheet.name))
  if (withSplit) return withSplit.worksheet
  return undefined
}

function pickSalaryWorksheetMatch(
  aoa: unknown[][],
  headerRow: { rowIndex: number; headers: string[] },
  matches: SignatureMatch[],
  targetName: string | undefined
): WorksheetMeta | undefined {
  const salaryMatches = matches.filter((item) =>
    [N.activeSalary, N.retiredSalary, N.otherSalary].includes(item.worksheet.name)
  )
  if (salaryMatches.length < 2) return undefined
  if (!targetName) return undefined
  return salaryMatches.find((item) => item.worksheet.name === targetName)?.worksheet
}

/**
 * 按「工资类别名称」列逐行判断这本工作簿要落到哪张工资表，返回**去重后的全部**目标。
 *
 * 以前这里读到第一条非空就 return，整本按第一行定去向。一体化哪天把在职和退休导在
 * 同一个 sheet 里，全部行就会一起写进第一行所属的那张表——金额照样算、报表照样出，
 * 没有任何地方会提示。所以改成看完全表：出现两种及以上就交给调用方拒收。
 *
 * 归类口径见 AGENTS.md「Salary Import Rules」第 5 条：
 * 退休/离休 → 退休工资；其他/遗属/遗补 也走退休工资导入路径，再由 备注一 分流出其他工资。
 */
function collectSalaryWorksheetTargets(
  aoa: unknown[][],
  headerRow: { rowIndex: number; headers: string[] }
): string[] {
  const typeIndex = headerRow.headers.findIndex((header) => header === normalize(F.salaryTypeName))
  if (typeIndex === -1) return []

  const targets = new Set<string>()
  for (let rowIndex = headerRow.rowIndex + 1; rowIndex < aoa.length; rowIndex += 1) {
    const salaryTypeName = normalize(aoa[rowIndex]?.[typeIndex])
    if (!salaryTypeName) continue
    targets.add(
      /退休|离休|其他|遗属|遗补/.test(salaryTypeName) ? N.retiredSalary : N.activeSalary
    )
  }
  return Array.from(targets)
}

function findClosest(
  headers: string[],
  worksheets: WorksheetMeta[]
): { worksheet: WorksheetMeta; matchedCount: number } | undefined {
  let best: { worksheet: WorksheetMeta; matchedCount: number } | undefined
  for (const worksheet of worksheets) {
    const matchedCount = countMatches(headers, worksheet)
    if (!best || matchedCount > best.matchedCount) {
      best = { worksheet, matchedCount }
    }
  }
  return best
}

function countMatches(headers: string[], worksheet: WorksheetMeta): number {
  const fieldNames = new Set(worksheet.fields.map((field) => normalize(field.name)))
  const aliases = headerAliases[worksheet.name] ?? {}
  let matched = 0

  for (const header of headers) {
    if (fieldNames.has(header)) {
      matched += 1
      continue
    }
    const alias = aliases[header]
    if (alias && fieldNames.has(normalize(alias))) matched += 1
  }
  return matched
}

function buildMismatchReason(
  headers: string[],
  closest: { worksheet: WorksheetMeta; matchedCount: number } | undefined
): string {
  if (!closest || closest.matchedCount === 0) {
    return `no worksheet matched ${headers.length} header columns`
  }
  return `closest worksheet ${closest.worksheet.name} matched ${closest.matchedCount} columns, below threshold`
}

function trimTrailing(row: unknown[]): unknown[] {
  let lastIndex = row.length - 1
  while (lastIndex >= 0) {
    const value = row[lastIndex]
    if (value !== null && value !== undefined && value !== '') break
    lastIndex -= 1
  }
  return row.slice(0, lastIndex + 1)
}

function normalize(value: unknown): string {
  if (value === null || value === undefined) return ''
  return String(value).trim().replace(/\s+/g, '')
}
