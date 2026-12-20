import { assertDevelopmentFilePath, getDevelopmentRoot, isIsolatedDevelopment, validateDevelopmentTree } from './developmentIsolation'
import { buildDevelopmentSummary } from './developmentIsolationPolicy'
import { app, shell } from 'electron'
import { existsSync, mkdirSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, extname, join, normalize } from 'node:path'
import {
  buildPayrollInstanceSummary,
  resolvePayrollInstanceId,
  type PayrollInstanceId
} from '../../shared/payrollInstance'

// 正式版仍使用固定业务目录；未打包开发版必须显式使用经本机验证的独立副本。
export const isDevelopmentDataMode = isIsolatedDevelopment()

const payrollInstanceId = resolvePayrollInstanceId({
  env: process.env,
  argv: process.argv,
  execPath: process.execPath,
  appName: app.getName()
})

export type DataRootResolution = {
  root: string
  /** ok：目录可用；failed：不可写，主进程弹窗后退出 */
  reason: 'ok' | 'failed'
  failureMessage?: string
}

function canCreateAndWrite(root: string): boolean {
  try {
    mkdirSync(root, { recursive: true })
    const probe = join(root, '.write-probe')
    writeFileSync(probe, '')
    unlinkSync(probe)
    return true
  } catch {
    return false
  }
}

function resolveDataRoot(_id: PayrollInstanceId): DataRootResolution {
  const root = payrollInstance.businessRoot

  if (canCreateAndWrite(root)) return { root, reason: 'ok' }

  // 不换位置：换了就是两套数据各自往前走。这里不抛异常——模块顶层抛出去主进程会在
  // import 期直接死掉，app 还没 ready，弹不出窗也写不了日志，用户看到的是「双击没反应」。
  // 由 main.ts 在 whenReady 后弹窗说明再退出。
  return {
    root,
    reason: 'failed',
    failureMessage: `数据目录不可用：${root}。请确认 D 盘存在且当前账号有写入权限后重试。`
  }
}

const productionInstance = buildPayrollInstanceSummary({
  id: payrollInstanceId, isDevelopment: false, env: process.env
})
export const payrollInstance = isDevelopmentDataMode
  ? buildDevelopmentSummary(productionInstance, getDevelopmentRoot())
  : productionInstance
if (isDevelopmentDataMode) validateDevelopmentTree()
const resolution = resolveDataRoot(payrollInstanceId)

if (payrollInstance.userDataRoot && resolution.reason !== 'failed') {
  try {
    mkdirSync(payrollInstance.userDataRoot, { recursive: true })
    app.setPath('userData', payrollInstance.userDataRoot)
    if (isDevelopmentDataMode) {
      mkdirSync(payrollInstance.tempRoot, { recursive: true })
      app.setPath('sessionData', payrollInstance.userDataRoot)
      app.setPath('temp', payrollInstance.tempRoot)
      process.env.TEMP = payrollInstance.tempRoot
      process.env.TMP = payrollInstance.tempRoot
      process.env.TMPDIR = payrollInstance.tempRoot
    }
  } catch (error) {
    // 数据目录存在但不可写（权限被改、只读介质）也走同一条兜底路径。
    resolution.reason = 'failed'
    resolution.failureMessage =
      `数据目录不可写：${payrollInstance.userDataRoot}（${(error as Error)?.message ?? error}）`
  }
}

export const dataRootResolution: DataRootResolution = resolution
export const appDisplayName = payrollInstance.displayName
export const dataRoot = payrollInstance.dataRoot
export const desktopInstallRoot = payrollInstance.installRoot
export const businessImportRoot = payrollInstance.businessImportRoot
export const importFolder = payrollInstance.importFolder
export const importSucceededFolder = join(importFolder, '已导入')
export const importFailedFolder = join(importFolder, '导入失败')
// 一体化下载先落在这里，完成内容识别后才会分流到正式导入路径。
// 导入监听器只监控 importFolder 根目录（depth: 0），不会抢先读取该子目录。
export const portalDownloadStagingFolder = join(importFolder, '下载待识别')
export const portalDownloadPendingFolder = join(importFolder, '待确认')
// 顶层「工资数据」：只放每月工资报账月结归档（YYYY-MM）。与「数据导入」平级。
export const salaryOutputRoot = payrollInstance.salaryOutputRoot
// 顶层「数据输出」：除工资报账外的一切输出，平铺不建子目录。
export const dataOutputRoot = payrollInstance.dataOutputRoot
// 顶层「工资档案原件」：按单位与 SHA-256 独立存放，不纳入常规工资备份与普通文件读取白名单。
export const archiveOriginalsRoot = payrollInstance.archiveOriginalsRoot
// 扫描件/照片自动监听入口：与「数据导入」合并共用同一目录，已处理移入「已导入」，失败移入「导入失败」。
export const archiveImportFolder = payrollInstance.archiveImportFolder
export const archiveImportSucceededFolder = importSucceededFolder
export const archiveImportFailedFolder = importFailedFolder
export const legacyArchiveImportFolder = payrollInstance.legacyArchiveImportFolder
// 旧输出位置 gzbzdata\工资数据：只读回退，历史文件不迁移。
export const legacySalaryOutputRoot = payrollInstance.legacySalaryOutputRoot
export const tempRoot = payrollInstance.tempRoot
export const portalPartitionPrefix = payrollInstance.portalPartitionPrefix
export const automationDebugRoot = join(dataRoot, 'debug', 'automation')

// 文件读取类 IPC 的路径白名单：只允许读业务目录树内的文件，
// 防止任意盘符路径经渲染层（或未来被误暴露的通道）外带文件内容。
const businessReadRoots = [
  dataRoot,
  businessImportRoot,
  importFolder,
  salaryOutputRoot,
  dataOutputRoot,
  legacySalaryOutputRoot,
  tempRoot
]

export function assertInsideBusinessRoots(filePath: string, label = '文件'): void {
  assertDevelopmentFilePath(filePath)
  const normalized = normalize(filePath || '').toLowerCase()
  const ok = businessReadRoots.some((root) => {
    const prefix = normalize(root).toLowerCase()
    return normalized === prefix || normalized.startsWith(prefix + '\\') || normalized.startsWith(prefix + '/')
  })
  if (!ok) {
    throw new Error(
      `${label}路径不在业务目录内，已拒绝读取：${filePath}。允许的根目录：数据目录、数据导入、工资数据、数据输出、temp`
    )
  }
}

export function getDataPath(...segments: string[]): string {
  return checkedBusinessPath(join(dataRoot, ...segments))
}

export function getImportPath(...segments: string[]): string {
  return checkedBusinessPath(join(importFolder, ...segments))
}

export function getBusinessImportPath(...segments: string[]): string {
  return checkedBusinessPath(join(businessImportRoot, ...segments))
}

export function outputMonthKey(year = new Date().getFullYear(), month = new Date().getMonth() + 1): string {
  return `${year}-${String(month).padStart(2, '0')}`
}

export function outputDateKey(date = new Date()): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

// 「数据输出」根：调用方应只传文件名，不传子目录。
export function getDataOutputPath(...segments: string[]): string {
  return checkedBusinessPath(join(dataOutputRoot, ...segments))
}

// 「数据输出」按当天日期（YYYY-MM-DD）分目录存放；同名已存在时自动加 (2)/(3)… 序号，绝不覆盖。
export function getUniqueDataOutputPath(fileName: string): string {
  const datedDir = checkedBusinessPath(join(dataOutputRoot, outputDateKey()))
  mkdirSync(datedDir, { recursive: true })
  return uniquePath(join(datedDir, fileName))
}

function checkedBusinessPath(path: string): string {
  assertDevelopmentFilePath(path)
  return path
}

function uniquePath(fullPath: string): string {
  assertDevelopmentFilePath(fullPath)
  if (!existsSync(fullPath)) return fullPath
  const dir = dirname(fullPath)
  const ext = extname(fullPath)
  const stem = basename(fullPath, ext)
  let index = 2
  let candidate = join(dir, `${stem}(${index})${ext}`)
  while (existsSync(candidate)) {
    index += 1
    candidate = join(dir, `${stem}(${index})${ext}`)
  }
  return candidate
}

export function getTempPath(...segments: string[]): string {
  return checkedBusinessPath(join(tempRoot, ...segments))
}

export function getArchiveOriginalPath(...segments: string[]): string {
  return checkedBusinessPath(join(archiveOriginalsRoot, ...segments))
}

// 「工资数据」根：每月工资报账归档，保留 YYYY-MM 结构。
export function getSalaryOutputPath(...segments: string[]): string {
  return checkedBusinessPath(join(salaryOutputRoot, ...segments))
}

export function getSalaryPeriodOutputPath(
  year: number,
  month: number,
  ...segments: string[]
): string {
  return checkedBusinessPath(join(salaryOutputRoot, outputMonthKey(year, month), ...segments))
}

// 按期间读取当月工资数据目录：新根不存在但旧根存在时回退到 legacy（历史文件不迁移）。
export function resolveSalaryPeriodOutputDirForRead(year: number, month: number): string {
  const preferred = getSalaryPeriodOutputPath(year, month)
  if (existsSync(preferred)) return preferred
  const legacy = join(legacySalaryOutputRoot, outputMonthKey(year, month))
  if (existsSync(legacy)) return legacy
  return preferred
}

export function getMonthlyPayrollTempPath(
  year: number,
  month: number,
  ...segments: string[]
): string {
  return checkedBusinessPath(join(tempRoot, '工资报账', outputMonthKey(year, month), ...segments))
}

export function ensureBusinessFolders(): void {
  for (const folder of [
    dataRoot,
    desktopInstallRoot,
    businessImportRoot,
    importFolder,
    importSucceededFolder,
    importFailedFolder,
    portalDownloadStagingFolder,
    portalDownloadPendingFolder,
    salaryOutputRoot,
    dataOutputRoot,
    archiveImportFolder,
    archiveImportSucceededFolder,
    archiveImportFailedFolder,
    tempRoot,
    automationDebugRoot
  ]) {
    assertDevelopmentFilePath(folder)
    mkdirSync(folder, { recursive: true })
  }
}

export function ensureImportFolderDesktopShortcut(): void {
  if (isDevelopmentDataMode) return
  ensureBusinessFolders()
  const desktop = app.getPath('desktop')
  mkdirSync(desktop, { recursive: true })
  const importSuffix = payrollInstance.shortcutSuffix
  cleanupLegacyDesktopShortcuts(desktop, importSuffix)
  ensureDesktopShortcut(
    join(desktop, `数据导入${importSuffix}.lnk`),
    businessImportRoot,
    `打开${appDisplayName}数据导入文件夹`
  )
  // 「数据输出」与「数据导入」并排，作为“出”的入口；「工资数据」不加桌面快捷方式。
  ensureDesktopShortcut(
    join(desktop, `数据输出${importSuffix}.lnk`),
    dataOutputRoot,
    `打开${appDisplayName}数据输出文件夹`
  )
}

function cleanupLegacyDesktopShortcuts(desktop: string, suffix: string): void {
  unlinkIfExists(join(desktop, `工资数据${suffix}.lnk`))

  let entries: string[]
  try {
    entries = readdirSync(desktop)
  } catch {
    return
  }

  const duplicatePrefixes = [`数据导入${suffix}`, `工资数据${suffix}`]
  for (const entry of entries) {
    if (!entry.endsWith('.lnk')) continue
    for (const prefix of duplicatePrefixes) {
      if (entry === `${prefix}.lnk`) continue
      if (entry.startsWith(`${prefix} (`) || entry.startsWith(`${prefix} - `)) {
        unlinkIfExists(join(desktop, entry))
      }
    }
  }
}

function unlinkIfExists(filePath: string): void {
  if (!existsSync(filePath)) return
  try {
    unlinkSync(filePath)
  } catch {
    // Desktop shortcuts are convenience links only; a locked shortcut should not block startup.
  }
}

function ensureDesktopShortcut(shortcutPath: string, target: string, description: string): void {
  if (shortcutTargetMatches(shortcutPath, target)) return

  if (existsSync(shortcutPath)) {
    try {
      unlinkSync(shortcutPath)
    } catch {
      return
    }
  }

  shell.writeShortcutLink(shortcutPath, {
    target,
    cwd: dirname(target),
    description
  })
}

function shortcutTargetMatches(shortcutPath: string, target: string): boolean {
  if (!existsSync(shortcutPath)) return false

  try {
    return normalize(shell.readShortcutLink(shortcutPath).target).toLowerCase() === normalize(target).toLowerCase()
  } catch {
    return false
  }
}
