import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { basename, extname, join } from 'node:path'
import * as XLSX from 'xlsx'
import { dataRoot } from '../../config/paths'
import { readExternalWorkbook } from '../readExternalWorkbook'
import {
  parseSalaryBrief,
  type SalaryBriefParseResult,
  type SalaryBriefRecord
} from '../../../shared/salaryBrief'
import type { SavedSalaryBriefSummary } from '../../../shared/types'

/**
 * 本地《工资相关数据简表》历史归档库（纯本机存储，不入 SQLite 同步表，不参与双机同步）。
 *
 * 目录结构：`<dataRoot>/salary-brief/`
 *   - `index.json`：归档索引与当前默认简表 ID
 *   - `files/<id><ext>`：原始 Excel 文件副本（供调资测算、绩效工资等直接读取）
 *   - `snapshots/<id>.json`：结构化 JSON 快照（保留学历、工作年限、职级、薪级、任职时间、各工资项，供未来服务中台提取简历）
 */

const STORE_DIR_NAME = 'salary-brief'
const INDEX_FILE_NAME = 'index.json'
const FILES_DIR_NAME = 'files'
const SNAPSHOTS_DIR_NAME = 'snapshots'

type SavedBriefIndexEntry = {
  id: string
  fileName: string
  storedFileName: string
  snapshotFileName: string
  title: string
  cutoff: string
  recordCount: number
  sha256: string
  importedAt: string
}

type SavedBriefIndexFile = {
  schemaVersion: 1
  currentId: string
  items: SavedBriefIndexEntry[]
}

export type SavedSalaryBriefSnapshot = {
  schemaVersion: 1
  id: string
  fileName: string
  title: string
  cutoff: string
  sha256: string
  importedAt: string
  recordCount: number
  warnings: string[]
  records: SalaryBriefRecord[]
}

function getStoreRoot(): string {
  return join(dataRoot, STORE_DIR_NAME)
}

function getIndexPath(): string {
  return join(getStoreRoot(), INDEX_FILE_NAME)
}

function getFilesDir(): string {
  return join(getStoreRoot(), FILES_DIR_NAME)
}

function getSnapshotsDir(): string {
  return join(getStoreRoot(), SNAPSHOTS_DIR_NAME)
}

function ensureStoreDirs(): void {
  mkdirSync(getFilesDir(), { recursive: true })
  mkdirSync(getSnapshotsDir(), { recursive: true })
}

function readIndex(): SavedBriefIndexFile {
  const indexPath = getIndexPath()
  if (!existsSync(indexPath)) {
    return { schemaVersion: 1, currentId: '', items: [] }
  }
  try {
    const parsed = JSON.parse(readFileSync(indexPath, 'utf8')) as Partial<SavedBriefIndexFile>
    const items = Array.isArray(parsed.items)
      ? parsed.items.filter(
          (item): item is SavedBriefIndexEntry =>
            Boolean(item && typeof item.id === 'string' && typeof item.storedFileName === 'string')
        )
      : []
    return {
      schemaVersion: 1,
      currentId: typeof parsed.currentId === 'string' ? parsed.currentId : '',
      items
    }
  } catch {
    return { schemaVersion: 1, currentId: '', items: [] }
  }
}

function writeIndex(index: SavedBriefIndexFile): void {
  ensureStoreDirs()
  writeFileSync(getIndexPath(), JSON.stringify(index, null, 2), 'utf8')
}

function sortEntries(entries: SavedBriefIndexEntry[]): SavedBriefIndexEntry[] {
  return [...entries].sort((a, b) => {
    const cutoffDiff = (b.cutoff || '').localeCompare(a.cutoff || '')
    if (cutoffDiff !== 0) return cutoffDiff
    return (b.importedAt || '').localeCompare(a.importedAt || '')
  })
}

function toSummaryList(index: SavedBriefIndexFile): SavedSalaryBriefSummary[] {
  const existing = sortEntries(
    index.items.filter((entry) => existsSync(join(getFilesDir(), entry.storedFileName)))
  )
  if (!existing.length) return []
  const effectiveCurrentId = existing.some((entry) => entry.id === index.currentId)
    ? index.currentId
    : existing[0].id
  return existing.map((entry) => ({
    id: entry.id,
    fileName: entry.fileName,
    storedPath: join(getFilesDir(), entry.storedFileName),
    snapshotPath: join(getSnapshotsDir(), entry.snapshotFileName),
    title: entry.title,
    cutoff: entry.cutoff,
    recordCount: entry.recordCount,
    sha256: entry.sha256,
    importedAt: entry.importedAt,
    isCurrent: entry.id === effectiveCurrentId
  }))
}

async function parseBriefWorkbook(filePath: string): Promise<SalaryBriefParseResult> {
  const workbook = await readExternalWorkbook(filePath, { type: 'buffer', cellDates: false })
  if (!workbook.SheetNames.length) {
    throw new Error('所选 Excel 工作簿为空，无法归档为《工资相关数据简表》')
  }
  let lastError: unknown = null
  for (const sheetName of workbook.SheetNames) {
    const sheet = workbook.Sheets[sheetName]
    if (!sheet) continue
    const aoa = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: '', raw: true })
    try {
      const parsed = parseSalaryBrief(aoa)
      if (parsed.records.length > 0) return parsed
      lastError = new Error('调资简表里没有有效人员记录')
    } catch (error) {
      lastError = error
    }
  }
  throw lastError instanceof Error ? lastError : new Error('所选文件不是有效的《工资相关数据简表》')
}

export function listSavedSalaryBriefs(): SavedSalaryBriefSummary[] {
  return toSummaryList(readIndex())
}

export function getCurrentSavedSalaryBrief(): SavedSalaryBriefSummary | null {
  const list = listSavedSalaryBriefs()
  return list.find((item) => item.isCurrent) ?? list[0] ?? null
}

export async function saveSalaryBriefFile(sourceFilePath: string): Promise<SavedSalaryBriefSummary> {
  const normalizedPath = String(sourceFilePath ?? '').trim()
  if (!normalizedPath || !existsSync(normalizedPath)) {
    throw new Error(`找不到要归档的简表文件：${normalizedPath || '（空路径）'}`)
  }

  const rawBytes = readFileSync(normalizedPath)
  const sha256 = createHash('sha256').update(rawBytes).digest('hex')
  const index = readIndex()

  // 同内容（SHA-256 相同）去重复用，并切换为当前默认简表
  const existing = index.items.find(
    (entry) => entry.sha256 === sha256 && existsSync(join(getFilesDir(), entry.storedFileName)) &&
      existsSync(join(getSnapshotsDir(), entry.snapshotFileName)) &&
      createHash('sha256').update(readFileSync(join(getFilesDir(), entry.storedFileName))).digest('hex') === sha256
  )
  if (existing) {
    index.currentId = existing.id
    writeIndex(index)
    const updated = toSummaryList(index).find((item) => item.id === existing.id)
    if (updated) return updated
  }

  // 解析校验并提取结构化快照
  const parsed = await parseBriefWorkbook(normalizedPath)
  const fileName = basename(normalizedPath)
  const rawExt = extname(normalizedPath).toLowerCase()
  const safeExt = rawExt === '.xls' || rawExt === '.xlsx' || rawExt === '.xlsm' ? rawExt : '.xls'
  const cutoffSlug = (parsed.cutoff || 'unknown').replace(/[^0-9a-zA-Z-]/g, '')
  const id = `${cutoffSlug}_${sha256.slice(0, 12)}`
  const storedFileName = `${id}${safeExt}`
  const snapshotFileName = `${id}.json`
  const importedAt = new Date().toISOString()

  ensureStoreDirs()
  const storedPath = join(getFilesDir(), storedFileName)
  const snapshotPath = join(getSnapshotsDir(), snapshotFileName)

  writeFileSync(storedPath, rawBytes)
  const snapshot: SavedSalaryBriefSnapshot = {
    schemaVersion: 1,
    id,
    fileName,
    title: parsed.title,
    cutoff: parsed.cutoff,
    sha256,
    importedAt,
    recordCount: parsed.records.length,
    warnings: parsed.warnings,
    records: parsed.records
  }
  writeFileSync(snapshotPath, JSON.stringify(snapshot, null, 2), 'utf8')

  const nextEntry: SavedBriefIndexEntry = {
    id,
    fileName,
    storedFileName,
    snapshotFileName,
    title: parsed.title,
    cutoff: parsed.cutoff,
    recordCount: parsed.records.length,
    sha256,
    importedAt
  }

  index.items = [nextEntry, ...index.items.filter((entry) => entry.id !== id)]
  index.currentId = id
  writeIndex(index)

  return {
    id,
    fileName,
    storedPath,
    snapshotPath,
    title: parsed.title,
    cutoff: parsed.cutoff,
    recordCount: parsed.records.length,
    sha256,
    importedAt,
    isCurrent: true
  }
}

export function setCurrentSavedSalaryBrief(id: string): SavedSalaryBriefSummary[] {
  const targetId = String(id ?? '').trim()
  const index = readIndex()
  if (targetId && index.items.some((entry) => entry.id === targetId)) {
    index.currentId = targetId
    writeIndex(index)
  }
  return toSummaryList(index)
}

export function deleteSavedSalaryBrief(id: string): SavedSalaryBriefSummary[] {
  const targetId = String(id ?? '').trim()
  const index = readIndex()
  const removed = index.items.find((entry) => entry.id === targetId)
  if (!removed) return toSummaryList(index)

  index.items = index.items.filter((entry) => entry.id !== targetId)
  try {
    rmSync(join(getFilesDir(), removed.storedFileName), { force: true })
  } catch {
    // ignore
  }
  try {
    rmSync(join(getSnapshotsDir(), removed.snapshotFileName), { force: true })
  } catch {
    // ignore
  }

  if (index.currentId === targetId) {
    const remaining = sortEntries(
      index.items.filter((entry) => existsSync(join(getFilesDir(), entry.storedFileName)))
    )
    index.currentId = remaining[0]?.id ?? ''
  }
  writeIndex(index)
  return toSummaryList(index)
}
