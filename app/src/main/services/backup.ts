import { guardArchiveRestore } from './archiveRestoreGuard'
import { assertDevelopmentFilePath, assertDevelopmentExternalAction } from '../config/developmentIsolation'
import { app, dialog } from 'electron'
import { createHash } from 'node:crypto'
import { closeSync, createWriteStream, existsSync, mkdirSync, openSync, readSync, readdirSync, statSync } from 'node:fs'
import {
  copyFile,
  cp,
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  rm,
  stat,
  rename
} from 'node:fs/promises'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { tmpdir } from 'node:os'
import { pipeline } from 'node:stream/promises'
import type { Readable } from 'node:stream'
import { Worker } from 'node:worker_threads'
import { createRequire } from 'node:module'
import {
  dataRoot,
  dataOutputRoot,
  ensureBusinessFolders,
  businessImportRoot,
  importFolder,
  payrollInstance,
  salaryOutputRoot
} from '../config/paths'
import { closeDatabase, getDatabase, getDatabasePath } from '../db/connection'
import { BUSINESS_BACKUP_ZIP_LIMITS, visitSafeZip } from '../security/safeZip'
import { getCachedLicenseStatus, getEmergencyRestoreLicenseStatus } from './licenseService'
import { inspectEmergencyRestoreDatabase } from './emergencyRestoreDatabase'
import { withExclusiveBusinessOperation } from './businessOperationGate'
import {
  clearRestoreMaintenanceRequired,
  markBusinessDataRestored,
  markRestoreMaintenanceRequired,
  readRestoreMaintenanceRequired
} from './restoreMarker'
import type { BackupSummary, FullBackupSummary } from '../../shared/types'

// 打包（buildFullBackupPackage）与恢复校验（validateManifestEntry）必须共用这一份清单。
// 迁移工资数据/数据输出到顶层目录时只加了打包侧、漏了校验侧，结果是备份照常生成、
// 恢复时一律报「无效文件根目录」——只有数据库损坏后才会发现。别再拆成两份。
const BACKUP_ROOT_KEYS = ['data', 'import', 'exchange', 'salary-output', 'data-output'] as const

type BackupRootKey = (typeof BACKUP_ROOT_KEYS)[number]

// 只用于读取旧版全量备份。新版本不再创建、清理或备份旧交换包目录。
const legacyExchangeRoot = join(dataRoot, '交换包')

type FullBackupFileEntry = {
  root: BackupRootKey
  relativePath: string
  zipPath: string
  sizeBytes: number
  sha256: string
}

type FullBackupManifest = {
  format: typeof FULL_BACKUP_FORMAT
  version: 1
  appName: string
  appVersion: string
  createdAt: string
  sourceInstance: {
    id: string
    displayName: string
    dataRoot: string
    businessImportRoot: string
    importFolder: string
    exchangeRoot: string
    salaryOutputRoot: string
    dataOutputRoot: string
  }
  contains: {
    database: boolean
    dataFiles: number
    importFiles: number
    exchangeFiles: number
    // 迁移前的 version 1 清单没有这两个字段，读取时必须兼容。
    salaryOutputFiles?: number
    dataOutputFiles?: number
  }
  excluded: string[]
  files: FullBackupFileEntry[]
}

const FULL_BACKUP_FORMAT = 'laojiu.salary-system.full-backup'
const FULL_BACKUP_EXTENSION = 'ljgzbackup'
const FULL_BACKUP_FILTER = { name: '老九工资系统全量备份', extensions: [FULL_BACKUP_EXTENSION] }
const DATA_ROOT_EXCLUDED_NAMES = new Set(['backups', 'license', 'userdata', 'temp', 'debug'])
const BACKUP_FILE_EXTENSIONS = new Set(['.ljgzbackup'])
const SQLITE_VOLATILE_FILES = new Set(['salary-system.sqlite-wal', 'salary-system.sqlite-shm', 'salary-system.sqlite-journal'])

export function getBackupFolder(): string {
  const folder = join(dataRoot, 'backups')
  mkdirSync(folder, { recursive: true })
  return folder
}

const SQLITE_HEADER_MAGIC = Buffer.from('SQLite format 3\0', 'ascii')
const ISO_STAMP_PATTERN = '\\d{4}-\\d{2}-\\d{2}T\\d{2}-\\d{2}-\\d{2}-\\d{3}Z'

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function isManagedSingleDbBackupFileName(fileName: string, instanceId = payrollInstance.id): boolean {
  const safeId = escapeRegex(String(instanceId || 'default').trim() || 'default')
  const instancePattern = new RegExp(`^salary-system-${safeId}-${ISO_STAMP_PATTERN}\\.sqlite$`)
  if (instancePattern.test(fileName)) return true
  // 兼容旧版未带实例标识的本目录单库备份；带其他实例标识的文件名不会被此规则命中。
  const legacyPattern = new RegExp(`^salary-system-${ISO_STAMP_PATTERN}\\.sqlite$`)
  return legacyPattern.test(fileName)
}

function hasSqliteMagicHeader(filePath: string): boolean {
  let fd: number | undefined
  try {
    const fileStat = statSync(filePath)
    if (!fileStat.isFile() || fileStat.size < 100) return false
    const header = Buffer.alloc(SQLITE_HEADER_MAGIC.length)
    fd = openSync(filePath, 'r')
    const bytesRead = readSync(fd, header, 0, header.length, 0)
    return bytesRead === header.length && header.equals(SQLITE_HEADER_MAGIC)
  } catch {
    return false
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd) } catch { /* ignore */ }
    }
  }
}

function readSqliteTableNamesReadOnly(filePath: string): Set<string> | null {
  try {
    const req = createRequire(import.meta.url)
    try {
      const BetterSqlite = req('better-sqlite3') as new (
        path: string,
        opts: { readonly: boolean; fileMustExist: boolean }
      ) => { prepare: (sql: string) => { all: () => Array<{ name: string }> }; close: () => void }
      const db = new BetterSqlite(filePath, { readonly: true, fileMustExist: true })
      try {
        return new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => String(r.name)))
      } finally {
        db.close()
      }
    } catch {
      const { DatabaseSync } = req('node:sqlite') as {
        DatabaseSync: new (path: string, opts: { readOnly: boolean }) => {
          prepare: (sql: string) => { all: () => Array<{ name: string }> }
          close: () => void
        }
      }
      const db = new DatabaseSync(filePath, { readOnly: true })
      try {
        return new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => String(r.name)))
      } finally {
        db.close()
      }
    }
  } catch {
    return null
  }
}

function isConfirmedAppInstanceSingleDbBackup(filePath: string, fileName: string, instanceId = payrollInstance.id): boolean {
  if (!isManagedSingleDbBackupFileName(fileName, instanceId)) return false
  if (!hasSqliteMagicHeader(filePath)) return false
  const tables = readSqliteTableNamesReadOnly(filePath)
  if (!tables) return false
  return tables.has('app_settings')
}

/** 仅列出能确认属于本程序、本实例的单库备份（供每日 24 小时判断与 14 份轮换使用）。 */
export function listManagedSingleDbBackups(instanceId = payrollInstance.id): BackupSummary[] {
  const folder = getBackupFolder()
  if (!existsSync(folder)) return []

  return readdirSync(folder)
    .filter((name) => {
      const filePath = join(folder, name)
      return isConfirmedAppInstanceSingleDbBackup(filePath, name, instanceId)
    })
    .map((name) => {
      const filePath = join(folder, name)
      const stat = statSync(filePath)
      return {
        fileName: name,
        filePath,
        sizeBytes: stat.size,
        createdAt: stat.mtime.toISOString()
      }
    })
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
}

export function listBackups(): BackupSummary[] {
  const folder = getBackupFolder()
  if (!existsSync(folder)) return []

  return readdirSync(folder)
    .filter((name) => name.endsWith('.sqlite'))
    .map((name) => {
      const filePath = join(folder, name)
      const stat = statSync(filePath)
      return {
        fileName: name,
        filePath,
        sizeBytes: stat.size,
        createdAt: stat.mtime.toISOString()
      }
    })
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
}

export function listFullBackups(): BackupSummary[] {
  const folder = getBackupFolder()
  if (!existsSync(folder)) return []

  return readdirSync(folder)
    .filter((name) => name.toLowerCase().endsWith(`.${FULL_BACKUP_EXTENSION}`))
    .map((name) => {
      const filePath = join(folder, name)
      const stat = statSync(filePath)
      return {
        fileName: name,
        filePath,
        sizeBytes: stat.size,
        createdAt: stat.mtime.toISOString()
      }
    })
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
}

export async function createBackup(): Promise<BackupSummary> {
  const folder = getBackupFolder()
  const stamp = buildTimestamp()
  const instanceId = String(payrollInstance.id || 'default').trim() || 'default'
  const fileName = `salary-system-${instanceId}-${stamp}.sqlite`
  const filePath = join(folder, fileName)
  await withDatabaseSnapshot((snapshotPath) => copyFile(snapshotPath, filePath))
  const fileStat = await stat(filePath)

  return {
    fileName,
    filePath,
    sizeBytes: fileStat.size,
    createdAt: fileStat.mtime.toISOString()
  }
}

// 每日自动备份（R-10）：启动时检查，最近 24 小时内没有能确认属于本程序、本实例的单库备份就自动建一份；
// 并仅对本程序、本实例的单库备份裁剪到最近 keep 份；无关 .sqlite 与 .ljgzbackup 全量包绝不进入清理名单。
export async function runDailyAutoBackup(keep = 14): Promise<BackupSummary | null> {
  const backups = listManagedSingleDbBackups()
  const newest = backups[0]
  const dayMs = 24 * 60 * 60 * 1000
  let created: BackupSummary | null = null
  if (!newest || Date.now() - new Date(newest.createdAt).getTime() > dayMs) {
    created = await createBackup()
    console.info(`每日自动备份完成：${created.fileName}`)
  }
  const afterList = listManagedSingleDbBackups()
  for (const extra of afterList.slice(keep)) {
    try {
      await rm(extra.filePath, { force: true })
    } catch {
      /* 清理失败不影响业务 */
    }
  }
  return created
}

export async function createFullBackup(): Promise<FullBackupSummary | null> {
  const stamp = buildTimestamp()
  const defaultPath = join(getBackupFolder(), `工资系统全量备份-${stamp}.${FULL_BACKUP_EXTENSION}`)
  const picked = await dialog.showSaveDialog({
    title: '保存全量数据备份',
    defaultPath,
    filters: [FULL_BACKUP_FILTER, { name: '所有文件', extensions: ['*'] }]
  })
  if (picked.canceled || !picked.filePath) return null

  const destinationPath = ensureBackupExtension(picked.filePath)
  return buildFullBackupPackage(destinationPath)
}

/** 所有自动安全快照统一生成当前格式。 */
export async function createFullBackupAtPath(destinationPath: string): Promise<FullBackupSummary> {
  return buildFullBackupPackage(ensureBackupExtension(destinationPath))
}

const RESTORE_ARGUMENT = '--gongzi-restore-file='

export function normalRestartArguments(): string[] {
  return process.argv.slice(1).filter(arg => !arg.startsWith(RESTORE_ARGUMENT))
}

export async function scheduleFullBackupRestore(fileName?: string): Promise<null> {
  assertDevelopmentExternalAction('恢复备份')
  let sourcePath: string | undefined
  if (fileName) sourcePath = resolveBackupPackagePath(fileName)
  else {
    const selected = await dialog.showOpenDialog({ title: '选择全量数据备份', properties: ['openFile'],
      filters: [{ name: '全量备份（含旧版）', extensions: ['ljgzbackup', 'zip'] }] })
    if (selected.canceled) return null
    sourcePath = selected.filePaths[0]
  }
  if (!sourcePath || !existsSync(sourcePath)) throw new Error('全量备份文件不存在')
  const choice = await dialog.showMessageBox({ type: 'warning', title: '进入专用恢复阶段',
    message: '程序将关闭业务窗口并重启，暂停所有后台任务后校验备份。',
    detail: '请先保存正在编辑的内容。备份校验完成后，还会再次确认是否覆盖数据。',
    buttons: ['保存后重启恢复', '取消'], defaultId: 1, cancelId: 1 })
  if (choice.response !== 0) return null
  app.relaunch({ args: [...normalRestartArguments(), RESTORE_ARGUMENT + resolve(sourcePath)] })
  app.quit()
  return null
}

/** 必须在启动业务模块和后台任务之前调用。 */
export async function runScheduledRestoreAtStartup(): Promise<boolean> {
  const requests = process.argv.filter(arg => arg.startsWith(RESTORE_ARGUMENT))
  if (!requests.length) return false
  try {
    if (requests.length !== 1) throw new Error('恢复启动参数重复')
    const source = requests[0].slice(RESTORE_ARGUMENT.length)
    if (!source) throw new Error('缺少待恢复备份路径')
    const result = await restoreFullBackup(undefined, source)
    if (result) app.relaunch({ args: normalRestartArguments() })
  } catch (error) {
    dialog.showErrorBox('恢复未完成', error instanceof Error ? error.message : String(error))
    if (!readRestoreMaintenanceRequired()) app.relaunch({ args: normalRestartArguments() })
  }
  app.quit()
  return true
}

export async function restoreFullBackup(fileName?: string, startupSourcePath?: string): Promise<FullBackupSummary | null> {
  assertDevelopmentExternalAction('恢复备份')
  let sourcePath: string
  if (startupSourcePath) {
    sourcePath = startupSourcePath
  } else if (fileName) {
    sourcePath = resolveBackupPackagePath(fileName)
  } else {
    const picked = await dialog.showOpenDialog({
      title: '选择全量数据备份',
      properties: ['openFile'],
      filters: [{ name: '全量备份', extensions: ['ljgzbackup'] }, { name: '所有文件', extensions: ['*'] }]
    })
    if (picked.canceled || picked.filePaths.length === 0) return null
    sourcePath = picked.filePaths[0]
  }

  if (!existsSync(sourcePath)) throw new Error('全量备份文件不存在')
  const sourceStatBeforeCopy = await stat(sourcePath)
  if (sourceStatBeforeCopy.size > BUSINESS_BACKUP_ZIP_LIMITS.maxArchiveBytes) {
    throw new Error('全量备份包超过安全大小上限')
  }
  // 后续会先校验、再询问、再写盘，期间不能继续读取可能被替换的外部文件。
  // 固定到临时快照后，校验与恢复始终针对同一组字节。
  const snapshotDir = await mkdtemp(join(tmpdir(), 'gongzi-full-restore-'))
  const snapshotPath = join(snapshotDir, 'restore-source.ljgzbackup')
  try {
    await copyFile(sourcePath, snapshotPath)
    const manifest = await readFullBackupManifest(snapshotPath)
  // 必须在任何当前数据被清理前，流式验完整个包的路径、大小和哈希。
  // 不再把整个压缩包或条目一次性放进主进程内存。
    await validateFullBackupContents(snapshotPath, manifest)
    const targetLicense = await getCachedLicenseStatus()
    if (!targetLicense.valid) {
      throw new Error(targetLicense.message || '当前电脑未完成授权校验，不能恢复全量备份')
    }

    const confirmation = await dialog.showMessageBox({
    type: 'warning',
    title: '恢复全量数据备份',
    message: `将恢复 ${basename(sourcePath)} 中的全部业务数据，确认后程序需要重启。`,
    detail:
      '恢复会覆盖当前业务数据库、发票图片/附件、工资数据、数据输出、数据导入和旧交换包文件夹；当前电脑的授权、备份库、登录缓存不会被覆盖。恢复前系统会自动保存一份当前全量备份。',
    buttons: ['确认恢复并重启', '取消'],
    cancelId: 1,
    defaultId: 1
  })
    if (confirmation.response !== 0) {
      throw new Error('用户取消恢复')
    }

  // 用清单实际条目数判断，不用 manifest.contains：迁移前生成的老备份包没有
  // salaryOutputFiles / dataOutputFiles 字段，读出来是 undefined。
    const candidate = await extractRestoreDatabase(snapshotPath, snapshotDir)
    const safetyBackupPath = await createPreRestoreFullBackup()
    guardArchiveRestore(getDatabasePath(), candidate, getBackupFolder())
    // 标记在任何当前数据被清理前持久化；失败时整次恢复尚未触碰业务数据。
    markBusinessDataRestored()
    markRestoreMaintenanceRequired(safetyBackupPath, '恢复尚未完成，请使用恢复前安全备份处理。')
    let restoredFiles: number
    try {
      restoredFiles = await overwriteBusinessDataFromCurrentBackup(snapshotPath, manifest)
      clearRestoreMaintenanceRequired()
    } catch (restoreError) {
      const restoreMessage = restoreError instanceof Error ? restoreError.message : String(restoreError)
      try {
        await restoreSafetyBackupAfterFailedRestore(safetyBackupPath)
        clearRestoreMaintenanceRequired()
      } catch (rollbackError) {
        const rollbackMessage = rollbackError instanceof Error ? rollbackError.message : String(rollbackError)
        try {
          markRestoreMaintenanceRequired(safetyBackupPath, `恢复失败：${restoreMessage}；自动回滚失败：${rollbackMessage}`)
        } finally {
          // 即使磁盘不能再更新错误详情，覆盖前留下的维护记录仍有效，当前进程也必须退出。
          setTimeout(() => app.exit(1), 500)
        }
        throw new Error(`恢复失败且自动回滚失败，程序已进入维护状态。安全备份：${safetyBackupPath}。${rollbackMessage}`)
      }
      if (!startupSourcePath) relaunchSoon()
      throw new Error(`恢复失败，已使用恢复前安全备份自动还原当前数据：${restoreMessage}`)
    }
    if (!startupSourcePath) relaunchSoon()

    return {
      fileName: basename(sourcePath),
      filePath: sourcePath,
      sizeBytes: sourceStatBeforeCopy.size,
      createdAt: sourceStatBeforeCopy.mtime.toISOString(),
      includedFiles: restoredFiles,
      databaseIncluded: manifest.contains.database,
      importFolderIncluded: manifest.contains.importFiles > 0,
      exchangeFolderIncluded: manifest.contains.exchangeFiles > 0
    }
  } finally {
    await rm(snapshotDir, { recursive: true, force: true })
  }
}

async function validateFullBackupContents(sourcePath: string, manifest: FullBackupManifest): Promise<void> {
  const seenZipPaths = new Set<string>()
  const seenTargets = new Set<string>()
  const expected = new Map<string, FullBackupFileEntry>()
  let databaseIncluded = false

  for (const entry of manifest.files) {
    validateManifestEntry(entry)
    const zipPathKey = entry.zipPath.toLowerCase()
    if (seenZipPaths.has(zipPathKey)) {
      throw new Error(`全量备份包包含重复文件：${entry.zipPath}`)
    }
    seenZipPaths.add(zipPathKey)

    const targetPath = resolveManagedRestorePath(entry.root, entry.relativePath)
    const targetKey = targetPath.toLowerCase()
    if (seenTargets.has(targetKey)) {
      throw new Error(`全量备份包包含重复目标文件：${entry.relativePath}`)
    }
    seenTargets.add(targetKey)
    expected.set(entry.zipPath, entry)
    if (entry.root === 'data' && entry.relativePath === 'salary-system.sqlite') {
      databaseIncluded = true
    }
  }

  const visited = new Set<string>()
  let manifestEntries = 0
  await visitSafeZip(sourcePath, '全量备份包', BUSINESS_BACKUP_ZIP_LIMITS, async (zipEntry, openStream) => {
    if (zipEntry.isDirectory) return
    if (zipEntry.fileName === 'manifest.json') {
      manifestEntries += 1
      return
    }
    const entry = expected.get(zipEntry.fileName)
    if (!entry) throw new Error(`全量备份包包含清单外文件：${zipEntry.fileName}`)
    if (visited.has(zipEntry.fileName)) throw new Error(`全量备份包包含重复文件：${zipEntry.fileName}`)
    if (zipEntry.uncompressedSize !== entry.sizeBytes) {
      throw new Error(`全量备份包文件大小校验失败：${entry.relativePath}`)
    }
    const hash = createHash('sha256')
    const stream = await openStream()
    await consumeReadable(stream, (chunk) => hash.update(chunk))
    if (hash.digest('hex') !== entry.sha256) {
      throw new Error(`全量备份包文件校验失败：${entry.relativePath}`)
    }
    visited.add(zipEntry.fileName)
  })

  if (manifestEntries !== 1) throw new Error('全量备份包必须且只能包含一个 manifest.json')
  for (const entry of manifest.files) {
    if (!visited.has(entry.zipPath)) throw new Error(`全量备份包缺少文件：${entry.zipPath}`)
  }

  if (!databaseIncluded || manifest.contains.database !== true) {
    throw new Error('全量备份包缺少业务数据库，不能恢复')
  }
}

async function restoreFullBackupContents(
  sourcePath: string,
  manifest: FullBackupManifest
): Promise<number> {
  const expected = new Map(manifest.files.map((entry) => [entry.zipPath, entry]))
  let restoredFiles = 0
  await visitSafeZip(sourcePath, '全量备份包', BUSINESS_BACKUP_ZIP_LIMITS, async (zipEntry, openStream) => {
    if (zipEntry.isDirectory || zipEntry.fileName === 'manifest.json') return
    const entry = expected.get(zipEntry.fileName)
    if (!entry) throw new Error(`全量备份包包含清单外文件：${zipEntry.fileName}`)
    const targetPath = resolveManagedRestorePath(entry.root, entry.relativePath)
    await mkdir(dirname(targetPath), { recursive: true })
    await pipeline(await openStream(), createWriteStream(targetPath, { flags: 'w' }))
    restoredFiles += 1
  })
  return restoredFiles
}

async function overwriteBusinessDataFromCurrentBackup(
  sourcePath: string,
  manifest: FullBackupManifest
): Promise<number> {
  const backedUpFileCount = (root: BackupRootKey): number =>
    manifest.files.filter((entry) => entry.root === root).length
  const declaresOutputRoot = (
    field: 'salaryOutputFiles' | 'dataOutputFiles',
    root: 'salary-output' | 'data-output'
  ): boolean => Object.prototype.hasOwnProperty.call(manifest.contains, field) || backedUpFileCount(root) > 0

  await closeDatabase()
  await clearDirectoryContents(dataRoot, DATA_ROOT_EXCLUDED_NAMES)
  await clearDirectoryContents(businessImportRoot)
  if (backedUpFileCount('exchange') > 0) await clearDirectoryContents(legacyExchangeRoot)
  if (declaresOutputRoot('salaryOutputFiles', 'salary-output')) await clearDirectoryContents(salaryOutputRoot)
  if (declaresOutputRoot('dataOutputFiles', 'data-output')) await clearDirectoryContents(dataOutputRoot)
  const restoredFiles = await restoreFullBackupContents(sourcePath, manifest)
  ensureBusinessFolders()
  await removeStaleSqliteWalFiles()
  return restoredFiles
}

export async function restoreSafetyBackupAfterFailedRestore(sourcePath: string): Promise<void> {
  const manifest = await readFullBackupManifest(sourcePath)
  await validateFullBackupContents(sourcePath, manifest)
  await overwriteBusinessDataFromCurrentBackup(sourcePath, manifest)
}

/** 仅由启动失败分支调用，此时业务窗口、监控和自动同步均尚未启动。 */
export async function offerEmergencyRestore(reason: string): Promise<void> {
  assertDevelopmentExternalAction('恢复备份')
  const choice = await dialog.showMessageBox({
    type: 'error', title: '需要恢复业务数据', message: reason,
    detail: '可选择当前格式全量备份（.ljgzbackup）。程序会先检查备份和授权，再原样留存当前文件；取消则退出，不开启业务。',
    buttons: ['选择备份恢复', '退出'], defaultId: 1, cancelId: 1
  })
  if (choice.response !== 0) return
  const selected = await dialog.showOpenDialog({ title: '选择应急恢复备份', properties: ['openFile'], filters: [FULL_BACKUP_FILTER] })
  if (selected.canceled || !selected.filePaths[0]) return
  try {
    await restoreEmergencyFullBackup(selected.filePaths[0])
    app.relaunch({ args: normalRestartArguments() })
  } catch (error) {
    dialog.showErrorBox('应急恢复未完成', error instanceof Error ? error.message : String(error))
  }
}

async function extractRestoreDatabase(snapshot: string, temp: string): Promise<string> {
  const candidate = join(temp, 'candidate.sqlite')
  await visitSafeZip(snapshot, '恢复备份', BUSINESS_BACKUP_ZIP_LIMITS, async (entry, openStream) => {
    if (entry.fileName === 'data/salary-system.sqlite') {
      await pipeline(await openStream(), createWriteStream(candidate, { flags: 'wx' }))
    }
  })
  return candidate
}

export async function restoreEmergencyFullBackup(sourcePath: string): Promise<void> {
  assertDevelopmentExternalAction('恢复备份')
  const temp = await mkdtemp(join(tmpdir(), 'gongzi-emergency-'))
  try {
    if ((await stat(sourcePath)).size > BUSINESS_BACKUP_ZIP_LIMITS.maxArchiveBytes) throw new Error('备份超过安全大小上限')
    const snapshot = join(temp, 'source.ljgzbackup')
    await copyFile(sourcePath, snapshot)
    const manifest = await readFullBackupManifest(snapshot)
    await validateFullBackupContents(snapshot, manifest)
    const candidate = await extractRestoreDatabase(snapshot, temp)
    const unit = inspectEmergencyRestoreDatabase(candidate)
    const license = await getEmergencyRestoreLicenseStatus(unit)
    if (!license.valid || (!license.customer_code && !license.customer_name)) {
      throw new Error(license.message || '无法验证备份单位与本机授权，未恢复')
    }
    const confirmation = await dialog.showMessageBox({
      type: 'warning', title: '确认应急恢复',
      message: `将以 ${unit.unitFullName} 的备份恢复本机业务数据。`,
      detail: '当前所有业务文件（含损坏数据库和 WAL 原件）会原样保存在备份目录。恢复后必须人工重建两机同步。',
      buttons: ['保留原件并恢复', '取消'], defaultId: 1, cancelId: 1
    })
    if (confirmation.response !== 0) throw new Error('已取消恢复，当前数据未改动')
    await closeDatabase()
    const original = await mkdtemp(join(getBackupFolder(), '应急恢复前原件-'))
    const roots = [
      ['data', dataRoot], ['import', businessImportRoot],
      ['salary-output', salaryOutputRoot], ['data-output', dataOutputRoot]
    ] as const
    // 不打开当前数据库、不 checkpoint；保留损坏文件和 WAL 供后续抢救。
    for (const [key, root] of roots) {
      await mkdir(join(original, key), { recursive: true })
      if (!existsSync(root)) continue
      for (const child of await readdir(root)) {
        if (key === 'data' && DATA_ROOT_EXCLUDED_NAMES.has(child.toLowerCase())) continue
        await cp(join(root, child), join(original, key, child), { recursive: true, errorOnExist: true, force: false })
      }
    }
    // 只打开第二份副本，避免 SQLite 创建共享内存或改动留存的 WAL 原件。
    const working = join(temp, 'current.sqlite')
    const preserved = join(original, 'data', 'salary-system.sqlite')
    for (const suffix of ['', '-wal', '-journal']) {
      if (existsSync(preserved + suffix)) await copyFile(preserved + suffix, working + suffix)
    }
    const status = guardArchiveRestore(working, candidate, getBackupFolder(), true)
    if (status === 'unreadable') {
      const risk = await dialog.showMessageBox({
        type: 'warning', title: '无法核对工资档案',
        message: '当前数据库损坏，无法确认备份是否会回退工资档案。继续恢复可能丢失档案索引或复核记录。',
        detail: '请先保管原件及 WAL 副本。恢复后需人工核对档案。原件保留位置：' + original,
        buttons: ['已了解风险，保留原件并恢复', '取消'], defaultId: 1, cancelId: 1
      })
      if (risk.response !== 0) throw new Error('已取消应急恢复，当前数据未改动。')
    }
    markBusinessDataRestored()
    markRestoreMaintenanceRequired(original, '应急恢复尚未完成；此路径为原件目录，不是普通备份包。')
    try {
      await overwriteBusinessDataFromCurrentBackup(snapshot, manifest)
      clearRestoreMaintenanceRequired()
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      try {
        for (const [key, root] of roots) {
          await clearDirectoryContents(root, key === 'data' ? DATA_ROOT_EXCLUDED_NAMES : undefined)
          for (const child of await readdir(join(original, key))) {
            if (key === 'data' && DATA_ROOT_EXCLUDED_NAMES.has(child.toLowerCase())) continue
            await cp(join(original, key, child), join(root, child), { recursive: true })
          }
        }
      } catch (rollbackError) {
        throw new Error(`应急恢复及原件回滚失败，保持维护状态。原件目录：${original}。${String(rollbackError)}`)
      }
      // 原始状态本来就可能损坏；还原原件后继续保留维护状态。
      throw new Error(`应急恢复失败，已还原原件并保持维护状态。原件目录：${original}。${message}`)
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
}

async function withDatabaseSnapshot<T>(consume: (snapshotPath: string) => Promise<T>): Promise<T> {
  const database = await getDatabase()
  const source = getDatabasePath()
  if (!source || !existsSync(source)) {
    throw new Error('数据库尚未初始化，无法备份')
  }
  // R-GZ-20261020-BACKUP-WAL：读事务可能阻止 checkpoint，但不会让它抛错。
  // 使用 SQLite backup API 获取含已提交 WAL 的一致性快照，绝不直接复制活动主库。
  const directory = await mkdtemp(join(tmpdir(), 'gongzi-database-snapshot-'))
  try {
    const snapshotPath = join(directory, 'salary-system.sqlite')
    assertDevelopmentFilePath(snapshotPath)
    await database.backup(snapshotPath)
    return await consume(snapshotPath)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

async function buildFullBackupPackage(destinationPath: string): Promise<FullBackupSummary> {
  // 数据库快照与关联文件必须来自同一次受保护的业务状态；恢复前备份复用调用方身份。
  return withExclusiveBusinessOperation('创建全量备份', () => buildFullBackupPackageExclusive(destinationPath))
}

async function buildFullBackupPackageExclusive(destinationPath: string): Promise<FullBackupSummary> {
  assertDevelopmentFilePath(destinationPath)
  const metadata: Omit<FullBackupManifest, 'contains'> = {
    format: FULL_BACKUP_FORMAT,
    version: 1,
    appName: app.getName(),
    appVersion: app.getVersion(),
    createdAt: new Date().toISOString(),
    sourceInstance: {
      id: payrollInstance.id,
      displayName: payrollInstance.displayName,
      dataRoot,
      businessImportRoot,
      importFolder,
      exchangeRoot: legacyExchangeRoot,
      salaryOutputRoot,
      dataOutputRoot
    },
    excluded: ['授权文件', '授权缓存', '备份库', '网页登录缓存', '临时文件', '调试日志'],
    files: []
  }
  await mkdir(dirname(destinationPath), { recursive: true })
  const staging = await mkdtemp(join(dirname(destinationPath), '.payroll-backup-'))
  const output = join(staging, 'pending.ljgzbackup')
  let manifest: FullBackupManifest
  try {
    assertDevelopmentFilePath(output)
    await withDatabaseSnapshot(async snapshot => {
      const require = createRequire(import.meta.url)
      const root = resolve(require.resolve('xlsx'), '../../..')
      const script = await readFile(join(root, 'workers/write-full-backup.cjs'), 'utf8')
      await new Promise<void>((resolveJob, rejectJob) => {
        const worker = new Worker(script, {
          eval: true, resourceLimits: { maxOldGenerationSizeMb: 512 },
          workerData: {
            requireFrom: join(root, 'package.json'), snapshot, output, manifest: metadata,
            limits: BUSINESS_BACKUP_ZIP_LIMITS, backupExtensions: [...BACKUP_FILE_EXTENSIONS],
            roots: [
              { key: 'data', path: dataRoot, excludeRootNames: new Set([...DATA_ROOT_EXCLUDED_NAMES, 'salary-system.sqlite']),
                excludeFileNames: SQLITE_VOLATILE_FILES },
              { key: 'import', path: businessImportRoot },
              { key: 'salary-output', path: salaryOutputRoot },
              { key: 'data-output', path: dataOutputRoot }
            ]
          }
        })
        let settled = false
        const finish = (error?: Error) => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          void worker.terminate().then(() => error ? rejectJob(error) : resolveJob(), rejectJob)
        }
        const timer = setTimeout(() => finish(new Error('备份写入超时，请检查磁盘后重试')), 30 * 60_000)
        worker.once('message', result => finish(result?.ok ? undefined : new Error(result?.error || '备份失败')))
        worker.once('error', error => finish(error instanceof Error ? error : new Error(String(error))))
        worker.once('exit', () => finish(new Error('备份组件异常退出')))
      })
    })
    // Reuse the existing restore reader before publishing the completed file.
    manifest = await readFullBackupManifest(output)
    await validateFullBackupContents(output, manifest)
    await rename(output, destinationPath)
  } finally {
    await rm(staging, { recursive: true, force: true })
  }
  const fileStat = await stat(destinationPath)

  return {
    fileName: basename(destinationPath),
    filePath: destinationPath,
    sizeBytes: fileStat.size,
    createdAt: fileStat.mtime.toISOString(),
    includedFiles: manifest.files.length,
    databaseIncluded: manifest.contains.database,
    importFolderIncluded: manifest.contains.importFiles > 0,
    exchangeFolderIncluded: manifest.contains.exchangeFiles > 0
  }
}

export function describeBackupBytes(
  root: BackupRootKey,
  relativePath: string,
  bytes: Buffer
): FullBackupFileEntry {
  return {
    root,
    relativePath,
    zipPath: `${root}/${relativePath}`,
    sizeBytes: bytes.length,
    sha256: sha256(bytes)
  }
}

async function readFullBackupManifest(sourcePath: string): Promise<FullBackupManifest> {
  const chunks: Buffer[] = []
  let manifestEntries = 0
  await visitSafeZip(sourcePath, '全量备份包', BUSINESS_BACKUP_ZIP_LIMITS, async (entry, openStream) => {
    if (entry.isDirectory || entry.fileName !== 'manifest.json') return
    manifestEntries += 1
    if (manifestEntries > 1) throw new Error('全量备份包包含重复 manifest.json')
    if (entry.uncompressedSize > 16 * 1024 * 1024) throw new Error('全量备份包清单过大')
    const stream = await openStream()
    await consumeReadable(stream, (chunk) => chunks.push(Buffer.from(chunk)))
  })
  if (manifestEntries === 0) throw new Error('全量备份包缺少 manifest.json')
  let manifest: FullBackupManifest
  try {
    manifest = JSON.parse(Buffer.concat(chunks).toString('utf8')) as FullBackupManifest
  } catch {
    throw new Error('全量备份包清单损坏')
  }
  if (manifest.format !== FULL_BACKUP_FORMAT) {
    throw new Error('这不是老九工资系统全量备份包')
  }
  if (manifest.version !== 1) {
    throw new Error(`不支持的全量备份版本：${manifest.version}`)
  }
  if (!Array.isArray(manifest.files)) {
    throw new Error('全量备份包清单无效')
  }
  for (const entry of manifest.files) validateManifestEntry(entry)
  return manifest
}

function validateManifestEntry(entry: FullBackupFileEntry): void {
  if (!entry || !BACKUP_ROOT_KEYS.includes(entry.root)) {
    throw new Error('全量备份包包含无效文件根目录')
  }
  assertSafeRelativePath(entry.relativePath)
  const pathParts = entry.relativePath.split('/')
  const firstPart = pathParts[0]?.toLowerCase() || ''
  const fileName = pathParts[pathParts.length - 1]?.toLowerCase() || ''
  if (entry.root === 'data' && DATA_ROOT_EXCLUDED_NAMES.has(firstPart)) {
    throw new Error('全量备份包不能覆盖授权、备份库或本机缓存目录')
  }
  if (entry.root === 'data' && SQLITE_VOLATILE_FILES.has(fileName)) {
    throw new Error('全量备份包不能包含 SQLite 临时锁文件')
  }
  if (isBackupPackageFile(fileName)) {
    throw new Error('全量备份包不能嵌套其他全量备份包')
  }
  if (entry.zipPath !== `${entry.root}/${entry.relativePath}`) {
    throw new Error('全量备份包文件路径不一致')
  }
  if (!/^[a-f0-9]{64}$/i.test(entry.sha256 || '')) {
    throw new Error('全量备份包文件校验信息无效')
  }
  if (!Number.isSafeInteger(entry.sizeBytes) || entry.sizeBytes < 0) {
    throw new Error('全量备份包文件大小信息无效')
  }
}

async function consumeReadable(stream: Readable, onChunk: (chunk: Buffer) => void): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    stream.on('data', (chunk) => onChunk(Buffer.from(chunk)))
    stream.once('end', resolve)
    stream.once('error', reject)
  })
}

async function createPreRestoreFullBackup(): Promise<string> {
  const stamp = buildTimestamp()
  const destinationPath = join(getBackupFolder(), `恢复前全量备份-${stamp}.${FULL_BACKUP_EXTENSION}`)
  try {
    await buildFullBackupPackage(destinationPath)
    return destinationPath
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    throw new Error(`恢复前自动全量备份当前数据失败，已停止恢复：${message}`)
  }
}

async function clearDirectoryContents(folderPath: string, preserveNames = new Set<string>()): Promise<void> {
  assertManagedFolder(folderPath)
  await mkdir(folderPath, { recursive: true })
  const children = await readdir(folderPath, { withFileTypes: true })
  for (const child of children) {
    if (preserveNames.has(child.name.toLowerCase())) continue
    await rm(join(folderPath, child.name), {
      recursive: true,
      force: true,
      maxRetries: 3,
      retryDelay: 200
    })
  }
}

function resolveManagedRestorePath(rootKey: BackupRootKey, relativePath: string): string {
  // Record<BackupRootKey, ...> 是刻意的：以后往 BACKUP_ROOT_KEYS 里加根目录时，
  // 这里少一项就编译不过，不会再出现「打包认、恢复不认」的漏改。
  const rootPaths: Record<BackupRootKey, string> = {
    data: dataRoot,
    import: businessImportRoot,
    exchange: legacyExchangeRoot,
    'salary-output': salaryOutputRoot,
    'data-output': dataOutputRoot
  }
  const rootPath = rootPaths[rootKey]
  const target = resolve(rootPath, ...relativePath.split('/'))
  const normalizedRoot = resolve(rootPath).toLowerCase()
  const normalizedTarget = target.toLowerCase()
  if (normalizedTarget !== normalizedRoot && !normalizedTarget.startsWith(normalizedRoot + sep)) {
    throw new Error('全量备份包包含越界文件路径')
  }
  return target
}

function assertManagedFolder(folderPath: string): void {
  const normalized = resolve(folderPath).toLowerCase()
  const allowed = [
    dataRoot,
    businessImportRoot,
    importFolder,
    legacyExchangeRoot,
    salaryOutputRoot,
    dataOutputRoot
  ].map((item) => resolve(item).toLowerCase())
  if (!allowed.includes(normalized)) {
    throw new Error(`拒绝清理非业务目录：${folderPath}`)
  }
}

function assertSafeRelativePath(relativePath: string): void {
  if (!relativePath || relativePath.includes('\\') || relativePath.includes('\0')) {
    throw new Error('全量备份包包含无效文件路径')
  }
  if (relativePath.startsWith('/') || /^[a-zA-Z]:/.test(relativePath)) {
    throw new Error('全量备份包包含绝对路径')
  }
  const parts = relativePath.split('/')
  if (parts.some((part) => !part || part === '.' || part === '..')) {
    throw new Error('全量备份包包含越界文件路径')
  }
}

function resolveBackupPackagePath(fileName: string): string {
  const normalizedFileName = basename(fileName)
  if (
    fileName.includes('/') ||
    fileName.includes('\\') ||
    normalizedFileName !== fileName ||
    normalizedFileName === '.' ||
    normalizedFileName === '..' ||
    !normalizedFileName.toLowerCase().endsWith(`.${FULL_BACKUP_EXTENSION}`)
  ) {
    throw new Error('全量备份文件名无效')
  }
  return join(getBackupFolder(), normalizedFileName)
}

async function removeStaleSqliteWalFiles(): Promise<void> {
  const dbPath = join(dataRoot, 'salary-system.sqlite')
  for (const suffix of ['-wal', '-shm']) {
    const path = `${dbPath}${suffix}`
    if (existsSync(path)) {
      await rm(path, { force: true }).catch(() => undefined)
    }
  }
}

function relaunchSoon(): void {
  setTimeout(() => {
    app.relaunch({ args: normalRestartArguments() })
    app.exit(0)
  }, 200)
}

function ensureBackupExtension(filePath: string): string {
  return filePath.toLowerCase().endsWith(`.${FULL_BACKUP_EXTENSION}`)
    ? filePath
    : `${filePath}.${FULL_BACKUP_EXTENSION}`
}

function isBackupPackageFile(lowerName: string): boolean {
  return Array.from(BACKUP_FILE_EXTENSIONS).some((extension) => lowerName.endsWith(extension))
}

function buildTimestamp(): string {
  return new Date().toISOString().replace(/[:.]/g, '-')
}

function sha256(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex')
}
