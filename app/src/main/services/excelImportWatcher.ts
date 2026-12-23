import { assertDevelopmentExternalAction } from '../config/developmentIsolation'
import { readExternalWorkbook } from './readExternalWorkbook'
import { createHash } from 'node:crypto'
import { saveSalaryBriefFile } from './salaryBrief/salaryBriefStore'
import { shell } from 'electron'
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, statSync } from 'node:fs'
import { basename, extname, join, normalize } from 'node:path'
import type { FSWatcher } from 'chokidar'
import * as XLSX from 'xlsx'
import { all, getDatabase, run } from '../db/connection'
import type {
  AnnualAdjustmentDetectedFiles,
  ExcelImportLog,
  ImportWatcherStatus,
  MonthlyPayrollDetectedFiles
} from '../../shared/types'
import { looksLikeSalaryBrief } from '../../shared/salaryBrief'
import { looksLikeSalaryRoster } from '../../shared/salaryRosterParser'
import { markSyncBusy } from './sync/syncBusy'
import { commitExcelImport } from './excelImport'
import { assertBackgroundImportLicense, BackgroundImportPausedError } from './backgroundImportLicense'
import { ImportDeferredError } from './importDeferred'
import { inferWorksheet } from './worksheetInference'
import { isPersonnelExpensePlanWorkbook } from './personnelExpensePlanPrefill'
import { importFailedFolder, importFolder, importSucceededFolder } from '../config/paths'
import { isValidIdCard, normalizeHeader, text } from './monthly-payroll/monthlyPayrollUtils'

const importableExtensions = new Set(['.xlsx', '.xls', '.csv'])
const memoryLogs: ExcelImportLog[] = []
export type MonthlyPayrollFileKind = 'salary' | 'social' | 'tax' | 'temporary-payroll'
const directImportMonthlyPayrollWorksheetNames = new Set(['在职工资', '退休工资', '其他工资'])
const importQueueCooldownMs = 2500
const processedImportFolders = [importSucceededFolder, importFailedFolder]

export type ImportWatcherFileResult =
  | {
      status: 'imported'
      fileName: string
      worksheetName?: string
      importedRows: number
      message: string
      batchId?: number
    }
  | {
      status: 'failed'
      fileName: string
      worksheetName?: string
      importedRows: number
      message: string
      batchId?: number
    }
  | {
      status: 'timeout'
      fileName: string
      message: string
    }

let importQueue: Promise<unknown> = Promise.resolve()
const queuedImportFiles = new Set<string>()
let detectedBrief: { path: string; name: string } | undefined

function enqueueImport<T>(task: () => Promise<T>): Promise<T> {
  const next = importQueue.then(task, task)
  importQueue = next.catch(() => undefined)
  return next
}
const fixedImportFolder = importFolder

let watcher: FSWatcher | undefined
let folderPath = ''
let running = false
const deferredImportFiles = new Set<string>()
let deferredImportRetryTimer: ReturnType<typeof setInterval> | undefined

/**
 * 同步取当前监控文件夹路径（不存在则回退到默认值）。
 * 用于 will-download 等必须同步获取的场景（异步获取会让保存对话框先弹出来）。
 */
export function getCachedImportFolder(): string {
  return folderPath || resolveDefaultFolder()
}

export async function startExcelImportWatcher(_customFolderPath?: string): Promise<ImportWatcherStatus> {
  assertDevelopmentExternalAction('自动导入监听')
  folderPath = resolveDefaultFolder()

  ensureImportFolders(folderPath)

  if (watcher) {
    await watcher.close()
  }

  const chokidar = await import('chokidar')
  watcher = chokidar.watch(folderPath, {
    depth: 0,
    ignored: isInProcessedImportFolder,
    ignoreInitial: true,
    awaitWriteFinish: {
      stabilityThreshold: 1200,
      pollInterval: 250
    }
  })

  watcher.on('add', enqueueImportFile)
  watcher.on('error', (error) => {
    const message = error instanceof Error ? error.message : String(error)
    console.warn(`[import-watcher] 目录监听异常（已忽略并继续运行）：${message}`)
  })

  running = true
  if (deferredImportRetryTimer) clearInterval(deferredImportRetryTimer)
  deferredImportRetryTimer = setInterval(() => {
    if (!running || !deferredImportFiles.size) return
    void assertBackgroundImportLicense().then(() => {
      if (!running) return
      for (const filePath of deferredImportFiles) enqueueImportFile(filePath)
    }).catch(error => {
      if (!(error instanceof BackgroundImportPausedError)) console.warn('自动导入授权复核失败', error)
    })
  }, 30000)
  deferredImportRetryTimer.unref()
  scanExistingImportFiles(folderPath)
  return getImportWatcherStatus()
}

export async function stopExcelImportWatcher(): Promise<ImportWatcherStatus> {
  if (deferredImportRetryTimer) clearInterval(deferredImportRetryTimer)
  deferredImportRetryTimer = undefined
  if (watcher) {
    await watcher.close()
    watcher = undefined
  }

  running = false
  return getImportWatcherStatus()
}

export async function getImportWatcherStatus(): Promise<ImportWatcherStatus> {
  if (!folderPath) {
    folderPath = resolveDefaultFolder()
  }
  ensureImportFolders(folderPath)
  pruneWorkbookFactsCache(listRootImportableFiles(folderPath))

  return {
    folderPath,
    templateFolderPath: getTemplateFolderPath(),
    running,
    logs: await readRecentImportLogs(),
    deferredPortalFiles: [...deferredImportFiles].filter(path => basename(path).startsWith('一体化_')).length,
    monthlyPayroll: await detectMonthlyPayrollFiles(folderPath),
    annualAdjustment: await detectAnnualAdjustmentFiles(folderPath)
  }
}

export async function clearImportWatcherLogs(): Promise<ImportWatcherStatus> {
  memoryLogs.splice(0)
  const database = await getDatabase()
  await run(database, `DELETE FROM import_logs`)
  return getImportWatcherStatus()
}

export async function openImportWatcherFolder(): Promise<ImportWatcherStatus> {
  if (!folderPath) {
    folderPath = resolveDefaultFolder()
  }
  ensureImportFolders(folderPath)
  await shell.openPath(folderPath)
  return getImportWatcherStatus()
}

async function readRecentImportLogs(): Promise<ExcelImportLog[]> {
  const database = await getDatabase()
  const persistedLogs = await all<{
    file_name: string
    worksheet_name: string | null
    ok: number
    imported_rows: number
    message: string | null
    batch_id: number | null
    created_at: string
  }>(
    database,
    `
      SELECT file_name, worksheet_name, ok, imported_rows, message, batch_id, created_at
      FROM import_logs
      ORDER BY id DESC
      LIMIT 50
    `
  )

  if (persistedLogs.length === 0) return memoryLogs.slice(0, 50)

  return persistedLogs.map((log) => ({
    fileName: log.file_name,
    worksheetName: log.worksheet_name ?? undefined,
    ok: log.ok === 1,
    importedRows: log.imported_rows,
    message: log.message ?? '',
    batchId: log.batch_id ?? undefined,
    createdAt: log.created_at
  }))
}

async function importExcelFile(filePath: string): Promise<void> {
  // 导入期间自动同步跳过本轮。
  const releaseSyncBusy = markSyncBusy('导入文件')
  try {
    await importExcelFileUnguarded(filePath)
  } finally {
    releaseSyncBusy()
  }
}

async function importExcelFileUnguarded(filePath: string): Promise<void> {
  const extension = extname(filePath).toLowerCase()
  if (!importableExtensions.has(extension) || basename(filePath).startsWith('~$')) return
  let commitAttempted = false
  try {
    const factsProbe = await tryGetWorkbookFacts(filePath)
    if (!factsProbe.ok) {
      if (!deferredImportFiles.has(filePath)) {
        pushMemoryLog({
          fileName: basename(filePath),
          ok: false,
          importedRows: 0,
          message: `文件读取识别失败（${factsProbe.error}），原文件已保留在导入目录，未移入导入失败`,
          createdAt: new Date().toISOString()
        })
      }
      deferredImportFiles.add(filePath)
      return
    }
    const reserved = await reservedWorkflowWorksheetName(filePath)
    if (reserved === '社保个税' && factsProbe.facts.looksLikeSalaryBrief) {
      await assertBackgroundImportLicense()
      try {
        const saved = await saveSalaryBriefFile(filePath)
        const snapshot = JSON.parse(readFileSync(saved.snapshotPath,'utf8'))
        if (!saved.recordCount || snapshot.sha256 !== saved.sha256 || snapshot.records?.length !== saved.recordCount ||
            createHash('sha256').update(readFileSync(saved.storedPath)).digest('hex') !== saved.sha256) {
          throw new Error('简表归档副本或快照校验失败')
        }
        if (createHash('sha256').update(readFileSync(filePath)).digest('hex') !== saved.sha256) {
          deferredImportFiles.add(filePath)
          return
        }
        detectedBrief = {path:saved.storedPath,name:saved.fileName}
        moveProcessedFile(filePath, 'imported')
        deferredImportFiles.delete(filePath)
        pushMemoryLog({fileName:basename(filePath),ok:true,importedRows:saved.recordCount,
          message:'工资简表已归档并校验',createdAt:new Date().toISOString()})
      } catch (error) {
        moveProcessedFile(filePath, 'failed')
        pushMemoryLog({fileName:basename(filePath),ok:false,importedRows:0,
          message:error instanceof Error ? error.message : '简表归档失败',createdAt:new Date().toISOString()})
      }
      return
    }
    if (reserved) {
      // 专项处理文件保留给业务模块使用，不在导入监控里刷提示。
      return
    }

    const result = (await inferWorksheet(filePath))
    if (!result.worksheet) {
      throw new Error(result.reason || '未匹配到工作表')
    }
    const worksheet = result.worksheet

    // 一体化导出的三张工资表：本地三张表才是权威来源，导入按「空表全量、非空只增不改」，
    // 已有行一律不动。下载阶段已按内容确认了工作簿；期间护栏阻止旧文件回滚/异常未来数据，
    // 在职/退休换表的人在写入前整份拦下，然后直接落库，不弹出字段差异确认。
    if (directImportMonthlyPayrollWorksheetNames.has(worksheet.name)) {
      commitAttempted = true
      const summary = await commitExcelImport(filePath, worksheet.worksheetId, {
        integratedAutoConfirm: true,
        backgroundImport: true
      })
      moveProcessedFile(filePath, 'imported')
      deferredImportFiles.delete(filePath)
      const totalRows = summary.rowCount + (summary.splitSummaries ?? []).reduce((sum, item) => sum + item.rowCount, 0)
      pushMemoryLog({
        fileName: basename(filePath),
        worksheetName: worksheet.name,
        ok: true,
        importedRows: totalRows,
        message: summary.message ?? `一体化工资已自动导入：${totalRows} 行`,
        batchId: summary.id,
        createdAt: new Date().toISOString()
      })
      return
    }

    // 其他表维持默认，需人工确认更新。
    commitAttempted = true
    const summary = await commitExcelImport(filePath, worksheet.worksheetId, {
      integratedAutoConfirm: false,
      backgroundImport: true
    })
    moveProcessedFile(filePath, 'imported')
    deferredImportFiles.delete(filePath)
    pushMemoryLog({
      fileName: basename(filePath),
      worksheetName: worksheet.name,
      ok: true,
      importedRows: summary.rowCount,
      message: summary.message ?? `导入完成：${summary.rowCount} 行`,
      batchId: summary.id,
      createdAt: new Date().toISOString()
    })
  } catch (error) {
    if (error instanceof ImportDeferredError) {
      if (!deferredImportFiles.has(filePath)) pushMemoryLog({ fileName: basename(filePath), ok: false, importedRows: 0,
        message: error instanceof BackgroundImportPausedError ? `${error.message}；原文件保留，授权恢复后自动重试` : error.message, createdAt: new Date().toISOString() })
      deferredImportFiles.add(filePath)
      return
    }
    if (existsSync(filePath) && isTransientFileLockError(error, filePath)) {
      if (!deferredImportFiles.has(filePath)) {
        pushMemoryLog({
          fileName: basename(filePath),
          ok: false,
          importedRows: 0,
          message: '文件正被写入或被 Excel 占用，已转入后台等待解除占用后自动重试',
          createdAt: new Date().toISOString()
        })
      }
      deferredImportFiles.add(filePath)
      return
    }
    deferredImportFiles.delete(filePath)
    const reservedWorkflowNameAfterFailure = (await reservedWorkflowWorksheetName(filePath))
    if (reservedWorkflowNameAfterFailure) {
      // 专项处理文件保留给业务模块使用，不在导入监控里刷提示。
      return
    }
    moveProcessedFile(filePath, 'failed')
    const message = error instanceof Error ? error.message : '导入失败'
    pushMemoryLog({
      fileName: basename(filePath),
      ok: false,
      importedRows: 0,
      message,
      createdAt: new Date().toISOString()
    })
    if (!commitAttempted) {
      await persistFailedLog(basename(filePath), message)
    }
  }
}

function scanExistingImportFiles(path: string): void {
  for (const filePath of listRootImportableFiles(path)) {
    enqueueImportFile(filePath)
  }
}

function enqueueImportFile(filePath: string): void {
  const key = normalize(filePath).toLowerCase()
  if (queuedImportFiles.has(key)) return
  queuedImportFiles.add(key)
  void enqueueImport(async () => {
    let shouldCooldown = true
    try {
      if (!existsSync(filePath)) {
        deferredImportFiles.delete(filePath)
        shouldCooldown = false
        return
      }
      if (await waitForStableImportFile(filePath)) {
        await importExcelFile(filePath)
      } else if (existsSync(filePath)) {
        if (!deferredImportFiles.has(filePath)) {
          pushMemoryLog({
            fileName: basename(filePath),
            ok: false,
            importedRows: 0,
            message: '文件仍在写入或被占用，已转入后台定时复检并自动重试导入',
            createdAt: new Date().toISOString()
          })
        }
        deferredImportFiles.add(filePath)
      } else {
        deferredImportFiles.delete(filePath)
        shouldCooldown = false
      }
    } finally {
      if (shouldCooldown) await sleep(importQueueCooldownMs)
      queuedImportFiles.delete(key)
    }
  })
}

export async function waitForImportWatcherFileResult(
  filePath: string,
  timeoutMs = 120_000
): Promise<ImportWatcherFileResult> {
  const fileName = basename(filePath)
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const result = await findImportWatcherFileResult(fileName)
    if (result) return result
    await sleep(500)
  }
  return {
    status: 'timeout',
    fileName,
    message: `已保存到导入目录，但 ${Math.round(timeoutMs / 1000)} 秒内未确认入库结果`
  }
}

async function findImportWatcherFileResult(
  fileName: string
): Promise<ImportWatcherFileResult | null> {
  const database = await getDatabase()
  const log = await all<{
    file_name: string
    worksheet_name: string | null
    ok: number
    imported_rows: number
    message: string | null
    batch_id: number | null
  }>(
    database,
    `
      SELECT file_name, worksheet_name, ok, imported_rows, message, batch_id
      FROM import_logs
      WHERE file_name = ?
      ORDER BY id DESC
      LIMIT 1
    `,
    [fileName]
  )
  if (log[0]) {
    return {
      status: log[0].ok === 1 ? 'imported' : 'failed',
      fileName: log[0].file_name,
      worksheetName: log[0].worksheet_name ?? undefined,
      importedRows: log[0].imported_rows,
      message: log[0].message ?? '',
      batchId: log[0].batch_id ?? undefined
    }
  }

  const batch = await all<{
    source_name: string
    worksheet_name: string | null
    status: string
    row_count: number
    message: string | null
    id: number
  }>(
    database,
    `
      SELECT source_name, worksheet_name, status, row_count, message, id
      FROM import_batches
      WHERE source_name = ?
      ORDER BY id DESC
      LIMIT 1
    `,
    [fileName]
  )
  const item = batch[0]
  if (!item || item.status === 'pending') return null
  if (item.status === 'imported' || item.status === 'failed') {
    return {
      status: item.status,
      fileName: item.source_name,
      worksheetName: item.worksheet_name ?? undefined,
      importedRows: item.row_count,
      message: item.message ?? '',
      batchId: item.id
    }
  }
  return null
}

async function waitForStableImportFile(filePath: string): Promise<boolean> {
  const deadline = Date.now() + 30_000
  let lastSignature = ''
  let stableSince = 0

  while (Date.now() < deadline) {
    let signature = ''
    try {
      const stats = statSync(filePath)
      if (!stats.isFile()) return false
      signature = `${stats.size}:${stats.mtimeMs}`
    } catch {
      return false
    }

    if (signature === lastSignature) {
      if (Date.now() - stableSince >= 1_200) return true
    } else {
      lastSignature = signature
      stableSince = Date.now()
    }
    await sleep(250)
  }

  return false
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}

function moveProcessedFile(filePath: string, marker: 'imported' | 'failed'): void {
  const targetFolder = marker === 'imported' ? importSucceededFolder : importFailedFolder
  const targetPath = uniqueSiblingPath(targetFolder, basename(filePath))

  try {
    if (statSync(filePath).isFile()) {
      mkdirSync(targetFolder, { recursive: true })
      renameSync(filePath, targetPath)
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code
    if (code === 'ENOENT') return
    const reason = error instanceof Error ? error.message : String(error)
    console.warn(`[excel-import-watcher] 移动已处理文件失败（${filePath}）：${reason}`)
    pushMemoryLog({
      fileName: basename(filePath),
      ok: false,
      importedRows: 0,
      message: `文件已处理但无法移动到「${marker === 'imported' ? '已导入' : '导入失败'}」（可能正被 Excel 占用），请关闭文件后手动移走：${reason}`,
      createdAt: new Date().toISOString()
    })
  }
}

function pushMemoryLog(log: ExcelImportLog): void {
  memoryLogs.unshift(log)
  memoryLogs.splice(20)
}

async function persistFailedLog(fileName: string, message: string): Promise<void> {
  try {
    const database = await getDatabase()
    await run(
      database,
      `INSERT INTO import_logs (file_name, worksheet_name, ok, imported_rows, message) VALUES (?, NULL, 0, 0, ?)`,
      [fileName, message]
    )
  } catch {
    // best-effort
  }
}

function ensureImportFolders(path: string): void {
  mkdirSync(path, { recursive: true })
  mkdirSync(importSucceededFolder, { recursive: true })
  mkdirSync(importFailedFolder, { recursive: true })
}

function resolveDefaultFolder(): string {
  return fixedImportFolder
}

function getTemplateFolderPath(): string {
  return folderPath || resolveDefaultFolder()
}

function isInProcessedImportFolder(filePath: string): boolean {
  const normalized = normalize(filePath).toLowerCase()
  return processedImportFolders.some((folder) => {
    const root = normalize(folder).toLowerCase()
    return normalized === root || normalized.startsWith(`${root}\\`) || normalized.startsWith(`${root}/`)
  })
}

function uniqueSiblingPath(folder: string, fileName: string): string {
  const extension = extname(fileName)
  const stem = extension ? fileName.slice(0, -extension.length) : fileName
  let candidate = join(folder, fileName)
  let index = 2
  while (true) {
    try {
      statSync(candidate)
      candidate = join(folder, `${stem}_v${index}${extension}`)
      index += 1
    } catch {
      return candidate
    }
  }
}

async function detectMonthlyPayrollFiles(path: string): Promise<MonthlyPayrollDetectedFiles> {
  const files = listRootImportableFiles(path)
  const classified = await Promise.all(files.map(async (filePath) => ({
    filePath,
    kind: (await classifyMonthlyPayrollFile(filePath))
  })))
  const salary = pickLatestFile(classified.filter((file) => file.kind === 'salary').map((file) => file.filePath))
  const socialSecurity = pickLatestFile(classified.filter((file) => file.kind === 'social').map((file) => file.filePath))
  const tax = pickLatestFile(classified.filter((file) => file.kind === 'tax').map((file) => file.filePath))
  const temporaryPayroll = pickLatestFile(
    classified.filter((file) => file.kind === 'temporary-payroll').map((file) => file.filePath)
  )

  const mode: MonthlyPayrollDetectedFiles['mode'] = salary
    ? socialSecurity && tax
      ? 'salary-social-tax'
      : socialSecurity
        ? 'salary-social'
        : tax
          ? 'salary-tax'
          : 'salary-only'
    : socialSecurity && tax
      ? 'social-tax'
      : socialSecurity
        ? 'social-only'
        : 'missing-source'

  return {
    salaryWorkbookPath: salary,
    salaryWorkbookName: salary ? basename(salary) : undefined,
    socialSecurityWorkbookPath: socialSecurity,
    socialSecurityWorkbookName: socialSecurity ? basename(socialSecurity) : undefined,
    taxWorkbookPath: tax,
    taxWorkbookName: tax ? basename(tax) : undefined,
    temporaryPayrollWorkbookPath: temporaryPayroll,
    temporaryPayrollWorkbookName: temporaryPayroll ? basename(temporaryPayroll) : undefined,
    // mode 只描述工资/社保/个税三件套的组合，临时人员是独立一路，不参与组合判断。
    mode
  }
}

async function detectAnnualAdjustmentFiles(path: string): Promise<AnnualAdjustmentDetectedFiles> {
  const files = listRootImportableFiles(path)
  const salaryCandidates = await Promise.all(files.map(async filePath => ({ filePath, matches: await isSalaryWorkbook(filePath) })))
  const salary = pickLatestFile(salaryCandidates.filter(item => item.matches).map(item => item.filePath))
  const housingCandidates = await Promise.all(
    files.map(async (filePath) => ({ filePath, matches: await isHousingAccountWorkbook(filePath) }))
  )
  const housingAccount = pickLatestFile(housingCandidates.filter((item) => item.matches).map((item) => item.filePath))
  const insuranceDetails = files
    .filter((filePath) => isPersonalInsuranceDetailWorkbook(filePath))
    .map((filePath) => ({ filePath, mtimeMs: safeMtimeMs(filePath) }))
    .sort((left, right) => right.mtimeMs - left.mtimeMs)
    .map((item) => item.filePath)
  const taxTemplate = pickLatestFile(files.filter((filePath) => isPersonalTaxTemplateWorkbook(filePath)))
  const socialBaseTemplate = pickLatestFile(files.filter((filePath) => isSocialBaseTemplateWorkbook(filePath)))
  const briefCandidates = await Promise.all(
    files.map(async (filePath) => ({ filePath, matches: await isSalaryBriefWorkbook(filePath) }))
  )
  const salaryBrief = pickLatestFile(briefCandidates.filter((item) => item.matches).map((item) => item.filePath)) ??
    (detectedBrief && existsSync(detectedBrief.path) ? detectedBrief.path : undefined)
  const rosterCandidates = await Promise.all(
    files.map(async (filePath) => ({ filePath, matches: await isSalaryRosterWorkbook(filePath) }))
  )
  const salaryRosters = rosterCandidates
    .filter((item) => item.matches)
    .map((item) => ({ filePath: item.filePath, mtimeMs: safeMtimeMs(item.filePath) }))
    .sort((left, right) => right.mtimeMs - left.mtimeMs)
    .map((item) => item.filePath)

  return {
    salaryWorkbookPath: salary,
    salaryWorkbookName: salary ? basename(salary) : undefined,
    housingAccountWorkbookPath: housingAccount,
    housingAccountWorkbookName: housingAccount ? basename(housingAccount) : undefined,
    insuranceDetailWorkbookPaths: insuranceDetails,
    insuranceDetailWorkbookNames: insuranceDetails.map((filePath) => basename(filePath)),
    taxTemplateWorkbookPath: taxTemplate,
    taxTemplateWorkbookName: taxTemplate ? basename(taxTemplate) : undefined,
    socialBaseTemplateWorkbookPath: socialBaseTemplate,
    socialBaseTemplateWorkbookName: socialBaseTemplate ? basename(socialBaseTemplate) : undefined,
    salaryBriefWorkbookPath: salaryBrief,
    salaryBriefWorkbookName: salaryBrief ? (detectedBrief?.path === salaryBrief ? detectedBrief.name : basename(salaryBrief)) : undefined,
    salaryRosterWorkbookPaths: salaryRosters,
    salaryRosterWorkbookNames: salaryRosters.map((filePath) => basename(filePath))
  }
}

function listRootImportableFiles(path: string): string[] {
  try {
    return readdirSync(path, { withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(path, entry.name))
      .filter((filePath) => importableExtensions.has(extname(filePath).toLowerCase()))
      .filter((filePath) => !basename(filePath).startsWith('~$'))
  } catch {
    return []
  }
}

function pickLatestFile(files: string[]): string | undefined {
  return files
    .map((filePath) => ({ filePath, mtimeMs: safeMtimeMs(filePath) }))
    .sort((left, right) => right.mtimeMs - left.mtimeMs)[0]?.filePath
}

function safeMtimeMs(filePath: string): number {
  try {
    return statSync(filePath).mtimeMs
  } catch {
    return 0
  }
}

export async function reservedWorkflowWorksheetName(filePath: string): Promise<string | undefined> {
  // 三张工资表明细已经由字段和工资类别确认时，文件名不能把它截到年度专项流程。
  // 这也保持监控入口与 inferWorksheet 的“按内容分类”结果一致。
  if (await isDirectImportMonthlyPayrollWorkbook(filePath)) return undefined
  if ((await classifyMonthlyPayrollFile(filePath))) {
    return '工资报账'
  }
  if ((await isPersonnelExpensePlanWorkbook(filePath))) return '人员经费核对'
  if ((await isAnnualAdjustmentFile(filePath))) return '社保个税'
  // 人员明细导出一年只用于核算一次新房补，核算时直接读文件，不入库。
  const facts = await getWorkbookFacts(filePath)
  if (facts.looksLikePersonnelDetail) return '退休房补'
  // 经费检测使用的指标余额表与集中支付凭证明细表保留在导入目录供页面直接读取，不自动入库。
  if (facts.looksLikeBudgetIndicator || facts.looksLikeCentralizedPaymentVoucher) return '经费检测'
  return undefined
}

async function isAnnualAdjustmentFile(filePath: string): Promise<boolean> {
  return (
    (await isHousingAccountWorkbook(filePath)) ||
    isPersonalInsuranceDetailWorkbook(filePath) ||
    isPersonalTaxTemplateWorkbook(filePath) ||
    isSocialBaseTemplateWorkbook(filePath) ||
    (await isHousingBaseAdjustmentWorkbook(filePath)) ||
    (await isSalaryBriefWorkbook(filePath)) ||
    (await isSalaryRosterWorkbook(filePath))
  )
}

export async function classifyMonthlyPayrollFile(filePath: string): Promise<MonthlyPayrollFileKind | undefined> {
  // 先按工作簿内容判断是否为月度工资/社保/个税/校聘源文件，避免文件名启发式误拦月度文件。
  let facts = (await getWorkbookFacts(filePath))
  // 临时人员工资表放在最前：它同时含「姓名」「证件号码」，别的判定不该抢走它。
  if (facts.looksLikeTemporaryPayroll) return 'temporary-payroll'
  if (facts.looksLikeSalary) return 'salary'
  if (facts.looksLikeSocial) return 'social'
  if (facts.looksLikeTax) return 'tax'
  if ((await isAnnualAdjustmentFile(filePath))) return undefined
  // 首次读取遇到临时占用失败未缓存时，若后续内容判别已重试成功并入缓存，复核分类结果。
  facts = (await getWorkbookFacts(filePath))
  if (facts.looksLikeTemporaryPayroll) return 'temporary-payroll'
  if (facts.looksLikeSalary) return 'salary'
  if (facts.looksLikeSocial) return 'social'
  if (facts.looksLikeTax) return 'tax'
  return undefined
}

// 5 秒轮询会对导入目录里每个 Excel 反复识别，若每次都读盘解析（同一文件一轮里还被读 3~4 次）
// 会周期性卡住主进程。这里按“路径 + 大小 + mtime”缓存所有由工作簿内容推导出的判定，
// 文件未变化时直接命中缓存，只有新增/修改的文件才重新解析一次。
type WorkbookFacts = {
  isHousingAccount: boolean
  isHousingBaseAdjustment: boolean
  looksLikeSalary: boolean
  looksLikeSocial: boolean
  looksLikeTax: boolean
  looksLikeIntegrated: boolean
  looksLikeTemporaryPayroll: boolean
  looksLikeSalaryBrief: boolean
  looksLikeSalaryRoster: boolean
  looksLikePersonnelDetail: boolean
  looksLikeBudgetIndicator: boolean
  looksLikeCentralizedPaymentVoucher: boolean
}

const emptyWorkbookFacts: WorkbookFacts = {
  isHousingAccount: false,
  isHousingBaseAdjustment: false,
  looksLikeSalary: false,
  looksLikeSocial: false,
  looksLikeTax: false,
  looksLikeIntegrated: false,
  looksLikeTemporaryPayroll: false,
  looksLikeSalaryBrief: false,
  looksLikeSalaryRoster: false,
  looksLikePersonnelDetail: false,
  looksLikeBudgetIndicator: false,
  looksLikeCentralizedPaymentVoucher: false
}

const workbookFactsCache = new Map<string, { signature: string; facts: WorkbookFacts }>()

async function tryGetWorkbookFacts(
  filePath: string
): Promise<{ ok: true; facts: WorkbookFacts } | { ok: false; error: string }> {
  const key = normalize(filePath).toLowerCase()
  let signature: string
  try {
    const stats = statSync(filePath)
    if (!stats.isFile()) {
      workbookFactsCache.delete(key)
      return { ok: true, facts: emptyWorkbookFacts }
    }
    signature = `${stats.size}:${stats.mtimeMs}`
  } catch (error) {
    workbookFactsCache.delete(key)
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
  const cached = workbookFactsCache.get(key)
  if (cached && cached.signature === signature) return { ok: true, facts: cached.facts }
  const computed = await computeWorkbookFacts(filePath)
  if (!computed.ok) return computed
  workbookFactsCache.set(key, { signature, facts: computed.facts })
  return { ok: true, facts: computed.facts }
}

async function getWorkbookFacts(filePath: string): Promise<WorkbookFacts> {
  const result = await tryGetWorkbookFacts(filePath)
  // 读取失败与“读取成功但不匹配”不是同一种结果。失败不进缓存，下一轮继续尝试。
  return result.ok ? result.facts : emptyWorkbookFacts
}

async function computeWorkbookFacts(
  filePath: string
): Promise<{ ok: true; facts: WorkbookFacts } | { ok: false; error: string }> {
  const sample = await readWorkbookSample(filePath)
  if (!sample.ok) return sample
  const workbook = sample.workbook
  return {
    ok: true,
    facts: {
      isHousingAccount: workbookLooksLikeHousingAccount(workbook),
      isHousingBaseAdjustment: workbookLooksLikeHousingBaseAdjustment(workbook),
      looksLikeSalary: looksLikeSalaryWorkbook(workbook),
      looksLikeSocial: looksLikeSocialSecurityWorkbook(workbook),
      looksLikeTax: looksLikeTaxWorkbook(workbook),
      looksLikeIntegrated: looksLikeIntegratedSalaryDetailWorkbook(workbook),
      looksLikeTemporaryPayroll: looksLikeTemporaryPayrollWorkbook(workbook),
      looksLikeSalaryBrief: workbook.SheetNames.some((sheetName) =>
        looksLikeSalaryBrief(sheetToRows(workbook.Sheets[sheetName]).slice(0, 10))
      ),
      looksLikeSalaryRoster: workbook.SheetNames.some((sheetName) =>
        looksLikeSalaryRoster(sheetToRows(workbook.Sheets[sheetName]).slice(0, 22))
      ),
      looksLikePersonnelDetail: looksLikePersonnelDetailWorkbook(workbook),
      looksLikeBudgetIndicator: looksLikeBudgetIndicatorWorkbook(workbook),
      looksLikeCentralizedPaymentVoucher: looksLikeCentralizedPaymentVoucherWorkbook(workbook)
    }
  }
}

/** 一般用款计划录入、指标余额表（直接支付录入导出）或单位指标支出进度明细表。 */
function looksLikeBudgetIndicatorWorkbook(workbook: XLSX.WorkBook): boolean {
  return workbook.SheetNames.some((sheetName) =>
    sheetToRows(workbook.Sheets[sheetName])
      .slice(0, 12)
      .some((row) => {
        const headers = row.map((cell) => normalizeHeader(text(cell)))
        return (
          hasAnyHeader(headers, ['指标说明', '指标摘要']) &&
          hasAllHeaders(headers, ['指标文号']) &&
          hasAnyHeader(headers, ['部门支出经济分类', '部门经济科目']) &&
          hasAnyHeader(headers, ['指标总金额', '指标可用余额', '指标下达数', '指标生效金额', '可支付余额', '计划剩余金额'])
        )
      })
  )
}

/** 集中支付凭证明细查询表。 */
function looksLikeCentralizedPaymentVoucherWorkbook(workbook: XLSX.WorkBook): boolean {
  return workbook.SheetNames.some((sheetName) =>
    sheetToRows(workbook.Sheets[sheetName])
      .slice(0, 12)
      .some((row) => {
        const headers = row.map((cell) => normalizeHeader(text(cell)))
        return (
          hasAllHeaders(headers, ['凭证编号', '部门支出经济分类', '支付金额']) &&
          hasAnyHeader(headers, ['指标摘要', '指标文号'])
        )
      })
  )
}

/** 人员明细导出（退休人员待遇明细）：列名行同时有证件号码、待遇类别、待遇标准、费款所属期。 */
function looksLikePersonnelDetailWorkbook(workbook: XLSX.WorkBook): boolean {
  const required = ['证件号码', '待遇类别', '待遇标准', '费款所属期'].map(normalizeHeader)
  return workbook.SheetNames.some((sheetName) =>
    sheetToRows(workbook.Sheets[sheetName])
      .slice(0, 10)
      .some((row) => {
        const headers = new Set(row.map((cell) => normalizeHeader(String(cell ?? '').trim())))
        return required.every((header) => headers.has(header))
      })
  )
}


/**
 * 调资简表：按内容认（表头同时有人员编号、姓名和 4 项工资列）。在职工资页点「调资」时手动选它，
 * 自动归档并校验，后续通过简表库读取。
 */
async function isSalaryBriefWorkbook(filePath: string): Promise<boolean> {
  return (await getWorkbookFacts(filePath)).looksLikeSalaryBrief
}

/**
 * 人社审批调资花名册（职称变动 / 年度晋级 / 新进定级）：按标题或表头变动前/变动后分区识别，
 * 放入「数据导入」目录时保留供「年度调资」自动检出，不当成导入失败移走。
 */
async function isSalaryRosterWorkbook(filePath: string): Promise<boolean> {
  return (await getWorkbookFacts(filePath)).looksLikeSalaryRoster
}

/**
 * 临时人员月度工资表的内容识别。
 *
 * 按 AGENTS.md 的工资导入规则 2：看工作簿内容，不看文件名。判据是列名行同时出现
 * 「姓名」「证件号码」「养老个人」「养老单位」——个人／单位成对出现的列是这张表独有的，
 * 在职工资、社保申报、个税申报都没有。
 */
function looksLikeTemporaryPayrollWorkbook(workbook: XLSX.WorkBook): boolean {
  const required = ['姓名', '证件号码', '养老个人', '养老单位'].map(normalizeHeader)
  return workbook.SheetNames.some((sheetName) => {
    const rows = sheetToRows(workbook.Sheets[sheetName]).slice(0, 15)
    return rows.some((row) => {
      const headers = new Set(row.map((cell) => normalizeHeader(String(cell ?? '').trim())))
      return required.every((header) => headers.has(header))
    })
  })
}

function pruneWorkbookFactsCache(currentPaths: string[]): void {
  const valid = new Set(currentPaths.map((filePath) => normalize(filePath).toLowerCase()))
  for (const key of Array.from(workbookFactsCache.keys())) {
    if (!valid.has(key)) workbookFactsCache.delete(key)
  }
}

async function isDirectImportMonthlyPayrollWorkbook(filePath: string): Promise<boolean> {
  try {
    const facts = await getWorkbookFacts(filePath)
    if ((facts.isHousingAccount || facts.isHousingBaseAdjustment) && !facts.looksLikeIntegrated) {
      return false
    }
    const result = (await inferWorksheet(filePath))
    return result.worksheet ? directImportMonthlyPayrollWorksheetNames.has(result.worksheet.name) : false
  } catch {
    return false
  }
}

async function readWorkbookSample(
  filePath: string
): Promise<{ ok: true; workbook: XLSX.WorkBook } | { ok: false; error: string }> {
  try {
    const workbook = await readExternalWorkbook(filePath, {
      cellDates: false,
      type: 'buffer',
      sheetRows: 80
    })
    return { ok: true, workbook }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    console.warn(`[import-watcher] 无法读取工作簿用于识别：${basename(filePath)}，${message}`)
    return { ok: false, error: message }
  }
}

function looksLikeSalaryWorkbook(workbook: XLSX.WorkBook): boolean {
  const activeSheetName = workbook.SheetNames.find((name) => normalizeHeader(name) === normalizeHeader('公办在职'))
  if (!activeSheetName) return false
  const rows = sheetToRows(workbook.Sheets[activeSheetName])
  const headerRows = rows.slice(0, 12)
  const hasExpectedHeaders = [
    '身份证号',
    '姓名',
    '岗位工资',
    '薪级工资',
    '实发工资合计'
  ].filter((keyword) => rowsContainNormalized(headerRows, keyword)).length >= 4
  const idCardRows = rows.filter((row) => row.some((cell) => isValidIdCard(cell))).length
  return hasExpectedHeaders && idCardRows > 0
}

function looksLikeIntegratedSalaryDetailWorkbook(workbook: XLSX.WorkBook): boolean {
  return workbook.SheetNames.some((sheetName) => {
    const rows = sheetToRows(workbook.Sheets[sheetName]).slice(0, 12)
    return rows.some((row) => {
      const headers = row.map((cell) => normalizeHeader(text(cell)))
      return hasAllHeaders(headers, [
        '单位编码',
        '单位名称',
        '工资类别名称',
        '业务年度',
        '月份',
        '姓名',
        '证件号码'
      ]) && hasAnyHeader(headers, [
        '工资批次编码',
        '工资批次名称'
      ]) && hasAnyHeader(headers, [
        '岗位工资',
        '薪级工资',
        '住房补贴',
        '实发工资合计',
        '实发合计'
      ])
    })
  })
}

function looksLikeSocialSecurityWorkbook(workbook: XLSX.WorkBook): boolean {
  return workbook.SheetNames.some((sheetName) => {
    const rows = sheetToRows(workbook.Sheets[sheetName])
    return rows.some((row) => {
      const headers = row.map((cell) => normalizeHeader(text(cell)))
      return hasAnyHeader(headers, [
        '征收品目',
        '征收项目',
        '征收品目名称',
        '征收项目名称',
        '征收子目',
        '征收子目名称'
      ]) && hasAnyHeader(headers, [
        '应补（退）费额(元)',
        '应补(退)费额(元)',
        '应补（退）费额',
        '应补(退)费额',
        '应缴费额(元)',
        '应缴费额'
      ]) && hasAnyHeader(headers, [
        '费款所属期起',
        '费款所属期开始',
        '费款所属期起始',
        '所属期起',
        '所属期开始',
        '所属期起始',
        '费款所属期',
        '所属期'
      ])
    })
  })
}

function looksLikeTaxWorkbook(workbook: XLSX.WorkBook): boolean {
  return workbook.SheetNames.some((sheetName) => {
    const rows = sheetToRows(workbook.Sheets[sheetName])
    return rows.some((row) => {
      const headers = row.map((cell) => normalizeHeader(text(cell)))
      return hasAllHeaders(headers, ['姓名', '证件号码']) &&
        hasAnyHeader(headers, ['应补（退）税额', '应补(退)税额', '本期应补（退）税额', '本期应补(退)税额']) &&
        hasAnyHeader(headers, ['税款所属期起', '税款所属期开始', '税款所属期起始', '所得期间起', '税款所属期', '所得期间'])
    })
  })
}

function sheetToRows(sheet: XLSX.WorkSheet | undefined): unknown[][] {
  if (!sheet) return []
  return XLSX.utils.sheet_to_json<unknown[]>(sheet, {
    header: 1,
    defval: null,
    raw: false
  })
}

function rowsContainNormalized(rows: unknown[][], keyword: string): boolean {
  const expected = normalizeHeader(keyword)
  return rows.some((row) => row.some((cell) => normalizeHeader(text(cell)).includes(expected)))
}

function hasAnyHeader(headers: string[], candidates: string[]): boolean {
  const normalized = candidates.map(normalizeHeader)
  return headers.some((header) => normalized.includes(header))
}

function hasAllHeaders(headers: string[], candidates: string[]): boolean {
  const set = new Set(headers)
  return candidates.map(normalizeHeader).every((header) => set.has(header))
}

async function isSalaryWorkbook(filePath: string): Promise<boolean> {
  return (await classifyMonthlyPayrollFile(filePath)) === 'salary'
}

function isTransientFileLockError(error: unknown, filePath: string): boolean {
  const code = String((error as NodeJS.ErrnoException | undefined)?.code ?? '').toUpperCase()
  if (['EBUSY', 'EACCES', 'EPERM', 'EMFILE', 'ENFILE', 'EAGAIN'].includes(code)) {
    return true
  }
  const message = error instanceof Error ? error.message : String(error ?? '')
  if (/EBUSY|EACCES|EPERM|resource busy|locked|sharing violation|being used by another process/i.test(message)) {
    return true
  }
  try {
    const fd = openSync(filePath, 'r')
    closeSync(fd)
    return false
  } catch (probeError) {
    const probeCode = String((probeError as NodeJS.ErrnoException | undefined)?.code ?? '').toUpperCase()
    return ['EBUSY', 'EACCES', 'EPERM', 'EMFILE', 'ENFILE', 'EAGAIN'].includes(probeCode)
  }
}

async function isHousingAccountWorkbook(filePath: string): Promise<boolean> {
  return (await getWorkbookFacts(filePath)).isHousingAccount
}

function workbookLooksLikeHousingAccount(workbook: XLSX.WorkBook): boolean {
  const strip = (value: unknown): string => normalizeHeader(text(value)).replace(/[（）()]/g, '')
  return workbook.SheetNames.some((sheetName) =>
    sheetToRows(workbook.Sheets[sheetName])
      .slice(0, 30)
      .some((row) => {
        const headers = row.map(strip)
        const hasId = headers.some((header) => ['证件号码', '身份证号', '身份证'].includes(header))
        const hasAccount = headers.includes('个人账号')
        const hasBase = headers.some((header) => ['个人缴存基数', '缴存基数'].includes(header))
        return hasId && hasAccount && hasBase
      })
  )
}

async function isHousingBaseAdjustmentWorkbook(filePath: string): Promise<boolean> {
  return (await getWorkbookFacts(filePath)).isHousingBaseAdjustment
}

function workbookLooksLikeHousingBaseAdjustment(workbook: XLSX.WorkBook): boolean {
  return workbook.SheetNames.some((sheetName) => {
    const rows = sheetToRows(workbook.Sheets[sheetName]).slice(0, 6)
    const hasTitle = rows.some((row) =>
      row.some((cell) => normalizeHeader(text(cell)).includes(normalizeHeader('缴存基数调整列表')))
    )
    const hasHeaders = rows.some((row) => {
      const headers = row.map((cell) => normalizeHeader(text(cell)))
      return hasAllHeaders(headers, [
        '证件号码',
        '姓名',
        '调整前缴存基数',
        '调整后缴存基数',
        '调整后单位月缴存额',
        '调整后个人月缴存额',
        '调整后月缴存额',
        '调整后住房补贴月缴存额',
        '个人账号'
      ])
    })
    return hasTitle && hasHeaders
  })
}

function isPersonalInsuranceDetailWorkbook(filePath: string): boolean {
  const name = basename(filePath)
  if (!name.includes('未申报信息明细')) return false
  if (name.startsWith('社保费未申报汇总信息')) return false
  return (
    name.includes('个人缴纳') ||
    name.includes('个人缴费') ||
    name.includes('养老保险费') ||
    name.includes('职业年金') ||
    name.includes('医疗保险') ||
    name.includes('失业保险')
  )
}

function isPersonalTaxTemplateWorkbook(filePath: string): boolean {
  return basename(filePath).includes('正常工资薪金所得')
}

function isSocialBaseTemplateWorkbook(filePath: string): boolean {
  return basename(filePath).includes('参保职工列表模板')
}
