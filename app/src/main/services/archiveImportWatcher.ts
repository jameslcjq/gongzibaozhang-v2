import chokidar, { type FSWatcher } from 'chokidar'
import { createHash, randomUUID } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, lstatSync, realpathSync, readdirSync, readFileSync, renameSync, rmdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, extname, join, normalize, relative, resolve, sep } from 'node:path'
import type { Database } from 'better-sqlite3'
import type {
  ArchiveBatchImportResult,
  ArchiveDropImportItem,
  ArchiveImportWatcherLog,
  ArchiveImportWatcherStatus
} from '../../shared/archiveTypes'
import { isIsolatedDevelopment } from '../config/developmentIsolation'
import {
  archiveImportFailedFolder,
  archiveImportFolder,
  archiveImportSucceededFolder,
  archiveOriginalsRoot,
  businessImportRoot,
  dataOutputRoot,
  dataRoot,
  desktopInstallRoot,
  legacyArchiveImportFolder,
  salaryOutputRoot
} from '../config/paths'
import { getDatabase } from '../db/connection'
import { readUnitSettings } from './unitSettings'
import {
  ARCHIVE_MAX_ORIGINAL_BYTES,
  detectArchiveImageFormat, readArchiveOriginal
} from './archiveStorage'
import { ensureArchiveUnit, importArchiveBatchFiles } from './archiveService'
import { archiveOcrEpoch, closeArchiveOcrPersistentWorkers, getArchiveOcrEngineStatus, reverifyBatchUnverifiedPagesWithPeer, runArchivePageOcr } from './archiveOcrService'
import { resolveArchiveOcrPoolSize } from './archiveOcrPersistentWorker'
import { autoMatchArchivePageRows } from './archiveAutoMatchService'

const WATCHER_SETTING_KEY = 'local.archive-watcher-enabled'
const ALLOWED_IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png'])
const MAX_RECENT_LOGS = 80
const RECENT_DEDUP_WINDOW_MS = 5000
const MAX_DROPPED_EXCEL_BYTES = 32 * 1024 * 1024

let watcher: FSWatcher | null = null
let watcherEnabled = true
let watcherSuspended = false
const processingPaths = new Set<string>()
const recentlyHandledPaths = new Map<string, number>()
const pipelineQueue: Array<() => Promise<void>> = []
const ocrTaskQueue: Array<() => Promise<void>> = []
const queuedArchivePages=new Set<string>()
let pipelineRunning = false
let activeOcrWorkers = 0
const pipelineIdleResolvers: Array<() => void> = []
const recentLogs: ArchiveImportWatcherLog[] = []

function estimateBase64DecodedBytes(cleanBase64: string): number {
  const len = cleanBase64.length
  if (len === 0) return 0
  const padding = cleanBase64.endsWith('==') ? 2 : cleanBase64.endsWith('=') ? 1 : 0
  return Math.max(0, Math.floor((len * 3) / 4) - padding)
}

function pruneRecentlyHandledPaths(now: number): void {
  for (const [k, ts] of recentlyHandledPaths.entries()) {
    if (now - ts >= RECENT_DEDUP_WINDOW_MS) {
      recentlyHandledPaths.delete(k)
    }
  }
}

function getForbiddenOriginalRoots(): string[] {
  return [
    dataRoot,
    businessImportRoot,
    salaryOutputRoot,
    dataOutputRoot,
    desktopInstallRoot,
    archiveImportFolder
  ]
}

function pushWatcherLog(entry: Omit<ArchiveImportWatcherLog, 'id' | 'createdAt'>): void {
  recentLogs.unshift({
    id: randomUUID(),
    ...entry,
    createdAt: new Date().toISOString()
  })
  if (recentLogs.length > MAX_RECENT_LOGS) {
    recentLogs.length = MAX_RECENT_LOGS
  }
}

function uniqueTargetPath(targetDir: string, fileName: string): string {
  mkdirSync(targetDir, { recursive: true })
  const ext = extname(fileName)
  const stem = basename(fileName, ext)
  let candidate = join(targetDir, fileName)
  let idx = 2
  while (existsSync(candidate)) {
    candidate = join(targetDir, `${stem}(${idx})${ext}`)
    idx += 1
  }
  return candidate
}

function moveToSubfolder(filePath: string, targetDir: string): string | null {
  try {
    if (!existsSync(filePath)) return null
    const dest = uniqueTargetPath(targetDir, basename(filePath))
    renameSync(filePath, dest)
    return dest
  } catch {
    return null
  }
}

/** 成功入库后只保留受控原件。若像素查重但原始字节不同，或原件校验失败，仍保留采集文件。 */
function finishImportedImage(filePath:string, targetDir:string, db:Database, unitId:string,
  originalsRoot:string, bytes:Buffer, forbidden:readonly string[]):void {
  mkdirSync(targetDir,{recursive:true})
  const moved=moveToSubfolder(filePath,targetDir)
  if(!moved)return
  try{
    const sha=createHash('sha256').update(bytes).digest('hex')
    const registered=db.prepare('SELECT byte_length FROM archive_files f WHERE unit_id=? AND sha256=? AND EXISTS(SELECT 1 FROM archive_pages p WHERE p.unit_id=f.unit_id AND p.file_id=f.file_id)').get(unitId,sha) as {byte_length:number}|undefined
    if(!registered)return
    readArchiveOriginal(originalsRoot,unitId,sha,registered.byte_length,forbidden)
    const stat=lstatSync(moved)
    if(stat.isSymbolicLink() || !stat.isFile() || createHash('sha256').update(readFileSync(moved)).digest('hex')!==sha)return
    unlinkSync(moved)
  }catch{ /* 已导入副本保留，绝不因校验异常丢失原始扫描件 */ }
}

function defaultAutoBatchId(now = new Date()): string {
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${y}-${m}-${d} 自动采集`
}

function parseTrailingPageNo(fileName: string): number | undefined {
  const stem = fileName.replace(/\.[^.]+$/, '')
  const match = stem.match(/(?:^|[^\d])(\d{1,4})$/)
  if (!match) return undefined
  const num = Number(match[1])
  return Number.isInteger(num) && num > 0 ? num : undefined
}

function resolveNextFreePageNo(db: Database, unitId: string, batchId: string, preferred?: number): number {
  const used = new Set(
    db
      .prepare<[string, string], { page_no: number }>(
        'SELECT page_no FROM archive_pages WHERE unit_id = ? AND batch_id = ?'
      )
      .all(unitId, batchId)
      .map((r) => r.page_no)
  )
  if (preferred && preferred > 0 && !used.has(preferred)) return preferred
  let maxNo = 0
  for (const n of used) {
    if (n > maxNo) maxNo = n
  }
  return maxNo + 1
}

function enqueuePipelineTask(task: () => Promise<void>): void {
  pipelineQueue.push(task)
  if (pipelineRunning) return
  void drainPipelineQueue()
}

function notifyIdleIfDrained(): void {
  if (!pipelineRunning && pipelineQueue.length === 0 && activeOcrWorkers === 0 && ocrTaskQueue.length === 0) {
    while (pipelineIdleResolvers.length > 0) {
      pipelineIdleResolvers.shift()?.()
    }
  }
}

function enqueueOcrTask(task: () => Promise<void>): void {
  ocrTaskQueue.push(task)
  pumpOcrTaskQueue()
}

function pumpOcrTaskQueue(): void {
  const maxConcurrency = Math.max(1, resolveArchiveOcrPoolSize())
  while (activeOcrWorkers < maxConcurrency && ocrTaskQueue.length > 0) {
    const next = ocrTaskQueue.shift()
    if (!next) continue
    activeOcrWorkers += 1
    void (async () => {
      try {
        await next()
      } catch (error) {
        console.warn('[archive-watcher] 后台识别任务异常', error)
      } finally {
        activeOcrWorkers -= 1
        pumpOcrTaskQueue()
        notifyIdleIfDrained()
      }
    })()
  }
}

async function drainPipelineQueue(): Promise<void> {
  if (pipelineRunning) return
  pipelineRunning = true
  try {
    while (pipelineQueue.length > 0) {
      const next = pipelineQueue.shift()
      if (!next) continue
      try {
        await next()
      } catch (error) {
        console.warn('[archive-watcher] 后台流水线任务异常', error)
      }
    }
  } finally {
    pipelineRunning = false
    notifyIdleIfDrained()
  }
}

/** 导入成功后串行触发离线 OCR + 划掉检测 + 全校自动匹配。 */
export async function runAutoOcrAndMatchForPage(
  db: Database,
  originalsRoot: string,
  input: {
    unitId: string
    unitKey: string
    pageId: string
    actor: string
    forbiddenRoots?: readonly string[]
  }
): Promise<{ ocrRan: boolean; ocrError?: string }> {
  const ocrStatus = getArchiveOcrEngineStatus()
  if (!ocrStatus.available) {
    return { ocrRan: false }
  }
  try {
    const ocrResult = await runArchivePageOcr(db, originalsRoot, {
      unitId: input.unitId,
      pageId: input.pageId,
      actor: input.actor,
      forbiddenRoots: input.forbiddenRoots
    })
    autoMatchArchivePageRows(db, input.unitId, input.pageId, input.unitKey, input.actor)
    if (ocrResult.template.startsWith('grid-')) {
      try {
        const reverified = await reverifyBatchUnverifiedPagesWithPeer(db, originalsRoot, {
          unitId: input.unitId,
          sourcePageId: input.pageId,
          actor: input.actor,
          forbiddenRoots: input.forbiddenRoots
        })
        for (const revPageId of reverified) {
          autoMatchArchivePageRows(db, input.unitId, revPageId, input.unitKey, input.actor)
        }
      } catch {
        // 回捞复核失败不影响当前页入库结果
      }
    }
    return { ocrRan: true }
  } catch (error) {
    return { ocrRan: false, ocrError: error instanceof Error ? error.message : String(error) }
  }
}

async function resolveWatcherUnit(): Promise<{ db: Database; unitId: string; unitKey: string } | null> {
  const [database, unitSettings] = await Promise.all([getDatabase(), readUnitSettings()])
  const unitKey = String(unitSettings.unitImportCode || unitSettings.unitFullName || '').trim()
  if (!unitKey) return null
  const unit = ensureArchiveUnit(database as Database, unitKey)
  return { db: database as Database, unitId: unit.unitId, unitKey: unit.unitKey }
}

/** 处理单个落盘原图文件（可由监听器或手动扫描复用，纯测试亦可注入目录与库）。 */
export async function processWatchedArchiveImageFile(
  filePath: string,
  options?: {
    db?: Database
    unitId?: string
    unitKey?: string
    originalsRoot?: string
    succeededFolder?: string
    failedFolder?: string
    forbiddenRoots?: readonly string[]
    batchId?: string
    actor?: string
    runOcr?: boolean
  }
): Promise<{ status: 'imported' | 'deduplicated' | 'failed'; pageId?: string; message: string }> {
  const fileName = basename(filePath)
  const ext = extname(fileName).toLowerCase()
  const succeededDir = options?.succeededFolder ?? archiveImportSucceededFolder
  const failedDir = options?.failedFolder ?? archiveImportFailedFolder
  const originalsDir = options?.originalsRoot ?? archiveOriginalsRoot
  const forbidden = options?.forbiddenRoots ?? getForbiddenOriginalRoots()
  const actor = options?.actor ?? '目录自动采集'

  if (!ALLOWED_IMAGE_EXTS.has(ext)) {
    const message = `不支持的文件格式（仅接受 JPG/PNG）：${fileName}`
    moveToSubfolder(filePath, failedDir)
    pushWatcherLog({ fileName, status: 'failed', message })
    return { status: 'failed', message }
  }

  try {
    if (!existsSync(filePath)) {
      return { status: 'failed', message: '文件已不存在' }
    }
    const st = statSync(filePath)
    if (!st.isFile() || st.size <= 0) {
      const message = '文件为空或不可读取'
      moveToSubfolder(filePath, failedDir)
      pushWatcherLog({ fileName, status: 'failed', message })
      return { status: 'failed', message }
    }
    if (st.size > ARCHIVE_MAX_ORIGINAL_BYTES) {
      const message = `原图超过 12 MiB 上限（${(st.size / 1024 / 1024).toFixed(1)} MiB）`
      moveToSubfolder(filePath, failedDir)
      pushWatcherLog({ fileName, status: 'failed', message })
      return { status: 'failed', message }
    }

    const bytes = readFileSync(filePath)
    // 严格魔数校验（防止伪造扩展名）
    detectArchiveImageFormat(bytes)

    let db = options?.db
    let unitId = options?.unitId
    let unitKey = options?.unitKey
    if (!db || !unitId || !unitKey) {
      const resolved = await resolveWatcherUnit()
      if (!resolved) {
        const message = '尚未配置「单位设置」，暂无法自动归档原件（文件保留在待导入目录）'
        pushWatcherLog({ fileName, status: 'failed', message })
        return { status: 'failed', message }
      }
      db = resolved.db
      unitId = resolved.unitId
      unitKey = resolved.unitKey
    }

    const batchId = options?.batchId?.trim() || defaultAutoBatchId()
    const pageNo = resolveNextFreePageNo(db, unitId, batchId, parseTrailingPageNo(fileName))
    const imported = importArchiveBatchFiles(db, originalsDir, {
      unitId,
      batchId,
      actor,
      forbiddenRoots: forbidden,
      files: [{ fileName, pageNo, bytes }]
    })

    const item = imported.items[0]
    if (!item || item.status === 'failed' || (item.status === 'skipped' && !item.deduplicated)) {
      const message = item?.message || '归档原件落盘失败'
      moveToSubfolder(filePath, failedDir)
      pushWatcherLog({ fileName, batchId, status: 'failed', message })
      return { status: 'failed', message }
    }

    if (item.deduplicated && item.status === 'skipped') {
      finishImportedImage(filePath,succeededDir,db,unitId,originalsDir,bytes,forbidden)
      pushWatcherLog({ fileName, batchId, status: 'deduplicated', message: item.message })
      return { status: 'deduplicated', message: item.message }
    }
    finishImportedImage(filePath,succeededDir,db,unitId,originalsDir,bytes,forbidden)
    const status = 'imported'
    const baseMsg = `已自动入库「${batchId}」第 ${item.pageNo} 页`

    let fullMsg = item.message.startsWith('疑似重复') ? item.message : baseMsg
    if (item.pageId && options?.runOcr !== false) {
      const ocrRes = await runAutoOcrAndMatchForPage(db, originalsDir, {
        unitId,
        unitKey,
        pageId: item.pageId,
        actor,
        forbiddenRoots: forbidden
      })
      if (ocrRes.ocrRan) {
        fullMsg = `${fullMsg}，并已完成离线识别与自动匹配`
      } else if (ocrRes.ocrError) {
        fullMsg = `${fullMsg}（离线识别失败：${ocrRes.ocrError}）`
      }
    }

    pushWatcherLog({ fileName, batchId, pageId: item.pageId, status, message: fullMsg })
    return { status, pageId: item.pageId, message: fullMsg }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    moveToSubfolder(filePath, failedDir)
    pushWatcherLog({ fileName, status: 'failed', message })
    return { status: 'failed', message }
  }
}

function handleDetectedFile(filePath: string, options?: { fromWatcher?: boolean }): void {
  if (watcherSuspended) return
  if (options?.fromWatcher && !watcherEnabled) return
  const key = normalize(filePath).toLowerCase()
  const base = basename(filePath)
  if (base.startsWith('.') || base.startsWith('~$')) return
  const ext = extname(base).toLowerCase()
  if (!ALLOWED_IMAGE_EXTS.has(ext)) return
  const now = Date.now()
  pruneRecentlyHandledPaths(now)
  const lastHandledAt = recentlyHandledPaths.get(key)
  if (processingPaths.has(key) || (lastHandledAt !== undefined && now - lastHandledAt < RECENT_DEDUP_WINDOW_MS)) {
    return
  }
  processingPaths.add(key)
  recentlyHandledPaths.set(key, now)

  const sub = relative(archiveImportFolder, dirname(filePath))
  const detectedBatchId = defaultAutoBatchId() + (sub ? ' · ' + sub : '')
  enqueuePipelineTask(async () => {
    try {
      if (!safeImportPath(filePath, archiveImportFolder)) return
      await processWatchedArchiveImageFile(filePath, {
        batchId: detectedBatchId
      })
    } finally {
      processingPaths.delete(key)
    }
  })
}

async function readWatcherEnabledSetting(): Promise<boolean> {
  try {
    const db = (await getDatabase()) as Database
    const row = db
      .prepare<[string], { value: string }>('SELECT value FROM app_settings WHERE key = ?')
      .get(WATCHER_SETTING_KEY)
    if (!row) return true
    return row.value !== '0' && row.value !== 'false'
  } catch {
    return true
  }
}

async function writeWatcherEnabledSetting(enabled: boolean): Promise<void> {
  const db = (await getDatabase()) as Database
  db.prepare(
    `INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`
  ).run(WATCHER_SETTING_KEY, enabled ? '1' : '0')
}

const ignoredFolders = new Set(['已归档', '已导入', '导入失败', '下载待识别', '待确认', '预算导出'])

function safeImportPath(file: string, root: string) {
  if (!resolve(file).toLowerCase().startsWith(resolve(root).toLowerCase() + sep)) return false
  try {
    return !lstatSync(file).isSymbolicLink() && realpathSync.native(file).toLowerCase() === resolve(file).toLowerCase()
  } catch { return false }
}

export function scanArchiveImages(root: string): string[] {
  const files: string[] = []
  function walk(folder: string) {
    for (const entry of readdirSync(folder, { withFileTypes: true }).sort((a,b) => a.name.localeCompare(b.name, 'zh', {numeric:true}))) {
      if (entry.name.startsWith('.') || entry.name.startsWith('~$') || entry.isSymbolicLink()) continue
      const full = join(folder, entry.name)
      if (!safeImportPath(full, root)) continue
      if (entry.isDirectory() && !ignoredFolders.has(entry.name)) walk(full)
      if (entry.isFile() && ALLOWED_IMAGE_EXTS.has(extname(entry.name).toLowerCase())) files.push(full)
    }
  }
  walk(root)
  return files
}

function isIgnoredSubpath(filePath: string): boolean {
  const norm = normalize(filePath).toLowerCase()
  const root = normalize(archiveImportFolder).toLowerCase()
  if (norm === root) return false
  if (relative(root, norm).split(sep).some(part => ignoredFolders.has(part) || part.startsWith('.'))) return true
  for (const sub of [archiveImportSucceededFolder, archiveImportFailedFolder]) {
    const subNorm = normalize(sub).toLowerCase()
    if (norm === subNorm || norm.startsWith(`${subNorm}\\`) || norm.startsWith(`${subNorm}/`)) {
      return true
    }
  }
  return false
}

/**
 * 兼容旧版独立「工资档案待导入」目录：
 * - 若旧目录根下仍有未处理的 JPG/PNG，自动迁入统一「数据导入」目录排队识别；
 * - 若旧目录及其空子目录（已归档 / 导入失败）已无任何文件，自动清理空目录不留尾巴。
 */
export function sweepLegacyArchiveImportFolder(
  legacyDir: string | undefined = legacyArchiveImportFolder,
  targetDir: string = archiveImportFolder
): number {
  if (!legacyDir || !existsSync(legacyDir)) return 0
  if (normalize(legacyDir).toLowerCase() === normalize(targetDir).toLowerCase()) return 0
  let migrated = 0
  try {
    mkdirSync(targetDir, { recursive: true })
    for (const entry of readdirSync(legacyDir, { withFileTypes: true })) {
      if (!entry.isFile()) continue
      const ext = extname(entry.name).toLowerCase()
      if (!ALLOWED_IMAGE_EXTS.has(ext)) continue
      const src = join(legacyDir, entry.name)
      const dest = uniqueTargetPath(targetDir, entry.name)
      try {
        renameSync(src, dest)
        migrated += 1
      } catch {
        // 被占用文件留原处
      }
    }
    for (const subName of ['已归档', '已导入', '导入失败']) {
      const subDir = join(legacyDir, subName)
      if (existsSync(subDir) && readdirSync(subDir).length === 0) {
        try { rmdirSync(subDir) } catch { /* ignore */ }
      }
    }
    if (readdirSync(legacyDir).length === 0) {
      try { rmdirSync(legacyDir) } catch { /* ignore */ }
    }
  } catch {
    // 清理异常不阻塞主启动
  }
  return migrated
}

/**
 * 将用户在界面选择（或拖入）的 Excel / 照片文件统一投递进「数据导入」文件夹，
 * 与用户手动把文件丢入「数据导入」走完全一致的后台自动识别与检测流水线。
 */
export function stageFilesIntoImportFolder(
  sourceFilePaths: readonly string[],
  targetDir: string = archiveImportFolder
): {
  stagedExcelPaths: string[]
  stagedImagePaths: string[]
} {
  mkdirSync(targetDir, { recursive: true })
  const targetNorm = normalize(targetDir).toLowerCase()
  const stagedExcelPaths: string[] = []
  const stagedImagePaths: string[] = []

  for (const rawPath of sourceFilePaths) {
    const src = String(rawPath ?? '').trim()
    if (!src || !existsSync(src)) continue
    const ext = extname(src).toLowerCase()
    const isImage = ALLOWED_IMAGE_EXTS.has(ext)
    const isExcel = ext === '.xls' || ext === '.xlsx'
    if (!isImage && !isExcel) continue

    const srcNorm = normalize(src).toLowerCase()
    const alreadyInRoot =
      srcNorm.startsWith(`${targetNorm}\\`) &&
      !srcNorm.slice(targetNorm.length + 1).includes('\\') &&
      !srcNorm.slice(targetNorm.length + 1).includes('/')

    let finalPath = src
    if (!alreadyInRoot) {
      finalPath = uniqueTargetPath(targetDir, basename(src))
      copyFileSync(src, finalPath)
    }

    if (isImage) {
      stagedImagePaths.push(finalPath)
      if (targetDir === archiveImportFolder && watcherEnabled && !watcherSuspended) {
        handleDetectedFile(finalPath)
      }
    } else {
      stagedExcelPaths.push(finalPath)
    }
  }

  return { stagedExcelPaths, stagedImagePaths }
}

/**
 * 将用户在界面拖入的 Excel / 照片文件（DataURL 或 Base64）写入统一「数据导入」目录并立即触发后台流水线。
 */
export function writeDroppedFilesIntoImportFolder(
  items: ReadonlyArray<{ fileName: string; base64: string }>,
  targetDir: string = archiveImportFolder
): {
  stagedExcelPaths: string[]
  stagedImagePaths: string[]
} {
  mkdirSync(targetDir, { recursive: true })
  const stagedExcelPaths: string[] = []
  const stagedImagePaths: string[] = []

  for (const item of items) {
    const safeName = basename(String(item?.fileName ?? '').trim())
    if (!safeName) continue
    const ext = extname(safeName).toLowerCase()
    const isImage = ALLOWED_IMAGE_EXTS.has(ext)
    const isExcel = ext === '.xls' || ext === '.xlsx'
    if (!isImage && !isExcel) continue

    const rawB64 = String(item?.base64 ?? '').trim()
    const cleanB64 = rawB64.replace(/^data:[^;]+;base64,/, '').replace(/\s+/g, '')
    if (!cleanB64) continue
    const maxBytes = isImage ? ARCHIVE_MAX_ORIGINAL_BYTES : MAX_DROPPED_EXCEL_BYTES
    const estimatedBytes = estimateBase64DecodedBytes(cleanB64)
    if (estimatedBytes > maxBytes) {
      const limitMiB = Math.round(maxBytes / (1024 * 1024))
      throw new Error(`文件「${safeName}」体积超过 ${limitMiB} MiB 上限，已拦截未落盘`)
    }
    const buf = Buffer.from(cleanB64, 'base64')
    if (buf.length === 0) continue
    if (buf.length > maxBytes) {
      const limitMiB = Math.round(maxBytes / (1024 * 1024))
      throw new Error(`文件「${safeName}」体积超过 ${limitMiB} MiB 上限，已拦截未落盘`)
    }

    const dest = uniqueTargetPath(targetDir, safeName)
    writeFileSync(dest, buf)
    if (isImage) {
      stagedImagePaths.push(dest)
      if (targetDir === archiveImportFolder && watcherEnabled && !watcherSuspended) {
        handleDetectedFile(dest)
      }
    } else {
      stagedExcelPaths.push(dest)
    }
  }

  return { stagedExcelPaths, stagedImagePaths }
}

export async function startArchiveImportWatcher(): Promise<ArchiveImportWatcherStatus> {
  if (isIsolatedDevelopment()) {
    watcherEnabled = false
    return getArchiveWatcherStatus()
  }
  mkdirSync(archiveImportFolder, { recursive: true })
  mkdirSync(archiveImportSucceededFolder, { recursive: true })
  mkdirSync(archiveImportFailedFolder, { recursive: true })
  sweepLegacyArchiveImportFolder()

  watcherEnabled = await readWatcherEnabledSetting()
  if (!watcherEnabled) {
    return getArchiveWatcherStatus()
  }

  if (!watcher) {
    watcher = chokidar.watch(archiveImportFolder, {
      followSymlinks: false,
      ignored: isIgnoredSubpath,
      ignoreInitial: false,
      awaitWriteFinish: {
        stabilityThreshold: 600,
        pollInterval: 150
      }
    })
    watcher.on('add', (filePath: string) => handleDetectedFile(filePath, { fromWatcher: true }))
    watcher.on('error', (error: unknown) => {
      console.warn('[archive-watcher] 目录监听异常', error)
    })
    void resumeUnprocessedArchivePages()
  }
  return getArchiveWatcherStatus()
}

export async function stopArchiveImportWatcher(): Promise<void> {
  if (!watcher) return
  const current = watcher
  watcher = null
  await current.close().catch(() => undefined)
}

/**
 * 离线档案备份恢复前调用：停止目录监听、清空未开始任务并等待当前正在执行的入库任务完成，
 * 避免恢复关闭数据库连接期间后台任务重新唤起 getDatabase() 造成文件锁冲突。
 */
export async function suspendArchiveImportWatcherForRestore(): Promise<boolean> {
  const wasRunning = Boolean(watcher)
  watcherSuspended = true
  closeArchiveOcrPersistentWorkers()
  await stopArchiveImportWatcher()
  pipelineQueue.length = 0
  ocrTaskQueue.length = 0
  queuedArchivePages.clear()
  if (pipelineRunning || activeOcrWorkers > 0) {
    await new Promise<void>((resolve) => {
      pipelineIdleResolvers.push(resolve)
    })
  }
  return wasRunning
}

/** 离线档案备份恢复结束后调用（置于 finally）：解除暂停并按需恢复目录监听。 */
export async function resumeArchiveImportWatcherAfterRestore(wasRunning: boolean): Promise<void> {
  watcherSuspended = false
  if (wasRunning && watcherEnabled && !isIsolatedDevelopment()) {
    await startArchiveImportWatcher()
  }
}

export async function setArchiveWatcherEnabled(enabled: boolean): Promise<ArchiveImportWatcherStatus> {
  watcherEnabled = Boolean(enabled)
  await writeWatcherEnabledSetting(watcherEnabled)
  if (watcherEnabled) {
    return startArchiveImportWatcher()
  }
  await stopArchiveImportWatcher()
  return getArchiveWatcherStatus()
}

export async function scanArchiveWatchFolderNow(): Promise<{
  queuedCount: number
  status: ArchiveImportWatcherStatus
}> {
  mkdirSync(archiveImportFolder, { recursive: true })
  mkdirSync(archiveImportSucceededFolder, { recursive: true })
  mkdirSync(archiveImportFailedFolder, { recursive: true })

  let queuedCount = 0
  for (const full of scanArchiveImages(archiveImportFolder)) {
    handleDetectedFile(full)
    queuedCount += 1
  }
  return { queuedCount, status: getArchiveWatcherStatus() }
}

export function getArchiveWatcherStatus(): ArchiveImportWatcherStatus {
  return {
    enabled: watcherEnabled,
    running: Boolean(watcher),
    folderPath: archiveImportFolder,
    succeededFolderPath: archiveImportSucceededFolder,
    failedFolderPath: archiveImportFailedFolder,
    processingCount: processingPaths.size + (pipelineRunning ? 1 : 0) + activeOcrWorkers,
    queueLength: pipelineQueue.length + ocrTaskQueue.length,
    recentLogs: recentLogs.slice(0, 30)
  }
}

/** 支持从界面直接拖入图片批量入库，并自动顺序排队 OCR + 自动匹配本校教师。 */
export async function importDroppedArchiveImages(
  db: Database,
  originalsRoot: string,
  input: {
    unitId: string
    unitKey: string
    batchId: string
    actor: string
    items: ArchiveDropImportItem[]
    forbiddenRoots?: readonly string[]
    autoRunOcr?: boolean
  }
): Promise<ArchiveBatchImportResult> {
  const batchId = String(input.batchId ?? '').trim() || defaultAutoBatchId()
  if (!Array.isArray(input.items) || input.items.length === 0) {
    throw new Error('请至少拖入一张 JPEG 或 PNG 图片。')
  }

  const usedPages = new Set(
    db
      .prepare<[string, string], { page_no: number }>(
        'SELECT page_no FROM archive_pages WHERE unit_id = ? AND batch_id = ?'
      )
      .all(input.unitId, batchId)
      .map((r) => r.page_no)
  )
  let nextPage = usedPages.size ? Math.max(...usedPages) + 1 : 1

  const files = input.items.map((item) => {
    const cleanB64 = String(item.base64 ?? '').replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/, '').replace(/\s+/g, '')
    if (estimateBase64DecodedBytes(cleanB64) > ARCHIVE_MAX_ORIGINAL_BYTES) {
      const limitMiB = Math.round(ARCHIVE_MAX_ORIGINAL_BYTES / (1024 * 1024))
      throw new Error(`图片「${item.fileName}」体积超过 ${limitMiB} MiB 上限，已拦截`)
    }
    const bytes = Buffer.from(cleanB64, 'base64')
    if (bytes.length > ARCHIVE_MAX_ORIGINAL_BYTES) {
      const limitMiB = Math.round(ARCHIVE_MAX_ORIGINAL_BYTES / (1024 * 1024))
      throw new Error(`图片「${item.fileName}」体积超过 ${limitMiB} MiB 上限，已拦截`)
    }
    const preferred = parseTrailingPageNo(item.fileName)
    let pageNo: number
    if (preferred && !usedPages.has(preferred)) {
      pageNo = preferred
    } else {
      while (usedPages.has(nextPage)) nextPage += 1
      pageNo = nextPage
      nextPage += 1
    }
    usedPages.add(pageNo)
    return { fileName: item.fileName, pageNo, bytes }
  })

  const result = importArchiveBatchFiles(db, originalsRoot, {
    unitId: input.unitId,
    batchId,
    actor: input.actor,
    forbiddenRoots: input.forbiddenRoots,
    files
  })

  if (input.autoRunOcr !== false) enqueueImportedArchiveOcr(db, originalsRoot, {
    unitId:input.unitId,unitKey:input.unitKey,actor:input.actor,forbiddenRoots:input.forbiddenRoots,
    pages:result.items.filter(i=>i.status==='imported' && i.pageId).map(i=>({pageId:i.pageId!,fileName:i.fileName}))
  })

  return result
}


/** 手选、拖入及重启恢复共用同一个串行 OCR 队列。重复导入不重复识别。 */
export function enqueueImportedArchiveOcr(db:Database,originalsRoot:string,input:{
  unitId:string;unitKey:string;actor:string;forbiddenRoots?:readonly string[];pages:Array<{pageId:string;fileName:string}>
}):void{
  if(watcherSuspended || !getArchiveOcrEngineStatus().available)return
  for(const item of input.pages){
    const key=input.unitId+':'+item.pageId,epoch=archiveOcrEpoch()
    if(queuedArchivePages.has(key))continue
    queuedArchivePages.add(key)
    enqueueOcrTask(async()=>{
      try{
        if(epoch!==archiveOcrEpoch() || !db.open || watcherSuspended)return
        if(db.prepare('SELECT 1 FROM archive_runs WHERE unit_id=? AND page_id=?').get(input.unitId,item.pageId))return
        const result=await runAutoOcrAndMatchForPage(db,originalsRoot,{...input,pageId:item.pageId})
        if(result.ocrError)pushWatcherLog({fileName:item.fileName,pageId:item.pageId,status:'failed',message:'离线识别失败：'+result.ocrError})
      }finally{queuedArchivePages.delete(key)}
    })
  }
}

async function resumeUnprocessedArchivePages(){
  try{
    const unit=await resolveWatcherUnit()
    if(!unit || watcherSuspended)return
    const rows=unit.db.prepare("SELECT page_id,batch_id,page_no FROM archive_pages p WHERE unit_id=? AND NOT EXISTS(SELECT 1 FROM archive_runs r WHERE r.unit_id=p.unit_id AND r.page_id=p.page_id) AND COALESCE((SELECT status FROM archive_jobs j WHERE j.unit_id=p.unit_id AND j.target_ref=p.page_id AND j.job_kind='ocr' ORDER BY rowid DESC LIMIT 1),'pending') IN ('running','pending')").all(unit.unitId) as Array<{page_id:string;batch_id:string;page_no:number}>
    enqueueImportedArchiveOcr(unit.db,archiveOriginalsRoot,{unitId:unit.unitId,unitKey:unit.unitKey,actor:'自动恢复采集',forbiddenRoots:getForbiddenOriginalRoots(),pages:rows.map(r=>({pageId:r.page_id,fileName:r.batch_id+' 第'+r.page_no+'页'}))})
  }catch(err){console.warn('[archive-watcher] 恢复未开始识别任务失败',err)}
}
