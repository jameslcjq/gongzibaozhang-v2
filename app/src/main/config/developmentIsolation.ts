import { createRequire } from 'node:module'
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs'
import { dirname, join, parse, resolve } from 'node:path'
import type { Database } from 'better-sqlite3'
import {
  DEVELOPMENT_FORMAT, DEVELOPMENT_MARKER, assertPathInsideDevelopmentRoot,
  developmentChannelBlocked, inspectDevelopmentPaths, validateDevelopmentRoot, resolveDevelopmentRuntimeMode
} from './developmentIsolationPolicy'

/** Only Electron's main process owns business I/O. Node tests and parsing workers do not. */
export function isIsolatedDevelopment(): boolean {
  const processType = (process as NodeJS.Process & { type?: string }).type
  if (processType !== 'browser') return false
  const electron = createRequire(import.meta.url)('electron') as { app?: { isPackaged?: boolean } }
  return resolveDevelopmentRuntimeMode(processType, electron.app?.isPackaged)
}

export function assertDevelopmentDatabaseFile(path: string): void {
  if (!isIsolatedDevelopment()) return
  assertDevelopmentFilePath(path)
  if (!lstatSync(path).isFile()) throw new Error('开发副本缺少已准备的数据库文件，启动已停止')
}

/** No implicit development fallback to production. Packaged builds never read this override. */
export function getDevelopmentRoot(): string {
  if (!isIsolatedDevelopment()) throw new Error('打包正式版不支持开发数据目录')
  if (process.platform !== 'win32') throw new Error('隔离开发数据目前仅支持 Windows')
  const root = validateDevelopmentRoot(
    process.env.PAYROLL_DEV_DATA_ROOT || '',
    process.env.LOCALAPPDATA || '',
    resolve(process.cwd(), '..')
  )
  if (!existsSync(root)) throw new Error('开发数据目录尚未由本机准备，请先完成独立副本校验')
  assertNoPathAliases(root)
  const markerPath = join(root, DEVELOPMENT_MARKER)
  assertNoPathAliases(markerPath)
  const marker = JSON.parse(readFileSync(markerPath, 'utf8'))
  if (marker?.format !== DEVELOPMENT_FORMAT || marker?.copyReady !== true) {
    throw new Error('开发数据副本缺少有效的本机准备标记')
  }
  return root
}

export function assertNoPathAliases(candidate: string): void {
  let current = resolve(candidate)
  for (;;) {
    let stat: ReturnType<typeof lstatSync> | undefined
    try { stat = lstatSync(current) } catch (error) {
      if (!(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT')) throw error
    }
    if (stat) {
      if (stat.isSymbolicLink() || (stat.isFile() && stat.nlink > 1) ||
          realpathSync(current).toLowerCase() !== resolve(current).toLowerCase()) {
        throw new Error('开发目录存在链接、硬链接或路径别名，已拒绝访问')
      }
    }
    const parent = dirname(current)
    if (parent === current || current === parse(current).root) break
    current = parent
  }
}

export function assertDevelopmentFilePath(candidate: string): void {
  if (!isIsolatedDevelopment()) return
  const root = getDevelopmentRoot()
  assertPathInsideDevelopmentRoot(root, candidate)
  assertNoPathAliases(candidate)
}

export function validateDevelopmentTree(): void {
  if (!isIsolatedDevelopment()) return
  const root = getDevelopmentRoot()
  const pending = [root]
  while (pending.length) {
    const path = pending.pop()!
    assertNoPathAliases(path)
    if (lstatSync(path).isDirectory()) {
      for (const name of readdirSync(path)) pending.push(join(path, name))
    }
  }
}

export function assertDevelopmentExternalAction(action: string): void {
  if (isIsolatedDevelopment()) throw new Error('开发隔离模式已禁用外部业务操作：' + action)
}

export function assertDevelopmentIpc(channel: string, args: unknown[] = []): void {
  if (!isIsolatedDevelopment()) return
  if (developmentChannelBlocked(channel)) assertDevelopmentExternalAction(channel)
  inspectDevelopmentPaths(args, assertDevelopmentFilePath)
}

/** Read-only validation before migrations or any business mutation of a copied database. */
export function validateDevelopmentDatabase(database: Database): void {
  if (!isIsolatedDevelopment()) return
  validateDevelopmentDatabaseContents(database, getDevelopmentRoot())
}

/** Pure database audit, also used by synthetic SQLite regression tests. */
export function validateDevelopmentDatabaseContents(database: Database, root: string): void {
  const tables = database.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all() as Array<{name: string}>
  const names = new Set(tables.map(table => table.name))
  if (!['app_settings', 'sync_nodes', 'sync_local_state', 'sync_runtime_flags'].every(name => names.has(name))) {
    throw new Error('开发副本缺少已准备的业务/同步控制表，启动已停止')
  }
  const quote = (name: string) => '"' + name.replace(/"/g, '""') + '"'
  if (names.has('sync_nodes') && database.prepare('SELECT 1 FROM sync_nodes LIMIT 1').get()) {
    throw new Error('开发副本仍包含正式同步身份，启动已停止')
  }
  if (names.has('sync_local_state') && database.prepare('SELECT 1 FROM sync_local_state LIMIT 1').get()) {
    throw new Error('开发副本仍包含同步接收状态，启动已停止')
  }
  if (names.has('sync_runtime_flags')) {
    const flag = database.prepare("SELECT value FROM sync_runtime_flags WHERE key='suppress_capture'").get() as {value?: string} | undefined
    if (flag?.value !== '1') throw new Error('开发副本未禁用同步采集，启动已停止')
  }
  if (names.has('app_settings') && database.prepare(
    "SELECT 1 FROM app_settings WHERE key LIKE 'external-site-cred.%' OR key LIKE 'unified_sync_%' OR key LIKE 'mobile.sync.%' LIMIT 1"
  ).get()) throw new Error('开发副本仍包含外部连接或同步配置，启动已停止')
  for (const { name } of tables) {
    for (const row of database.prepare('SELECT * FROM ' + quote(name)).iterate()) {
      try {
        inspectDevelopmentPaths(row, candidate => assertPathInsideDevelopmentRoot(root, candidate))
      } catch {
        // No row data, credentials or payroll values in the error/log.
        throw new Error('开发副本存在未重映射的外部文件路径或无效路径快照，请在本机检查表：' + name)
      }
    }
  }
}

export function developmentCheckedPath(path: string): string {
  assertDevelopmentFilePath(path)
  return path
}
