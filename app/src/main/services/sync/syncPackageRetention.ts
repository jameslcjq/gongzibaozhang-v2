import { lstat, readdir, readFile, realpath, unlink } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { isUnifiedSyncPackageFileName } from '../../../shared/sync/packageNaming'
import { isSyncInitialPackage } from './syncInitialPackage'

export const SYNC_PACKAGE_RETENTION_MS = 7 * 24 * 60 * 60 * 1000
const MAX_INITIAL_BYTES = 1024 * 1024 * 1024
const samePath = (a: string, b: string): boolean => resolve(a).toLowerCase() === resolve(b).toLowerCase()
const missing = (error: unknown): boolean => error instanceof Error && 'code' in error && error.code === 'ENOENT'

/** User-approved seven-day expiry, regardless of acceptance or delivery status. Initial offers are exempt. */
export async function cleanupExpiredSyncPackages(folder: string, now = Date.now()): Promise<{ deleted: number; warnings: string[] }> {
  const result = { deleted: 0, warnings: [] as string[] }
  const root = await realpath(folder)
  for (const subfolder of ['', '已拒收', '待清理']) {
    const directory = join(root, subfolder)
    try {
      const directoryStat = await lstat(directory)
      if (!directoryStat.isDirectory() || directoryStat.isSymbolicLink()) continue
      if (!samePath(await realpath(directory), directory)) continue
      for (const entry of await readdir(directory, { withFileTypes: true })) {
        // Quarantine adds (n) to names; only known package names are eligible, never arbitrary ZIPs.
        const originalName = entry.name.replace(/\(\d+\)(?=\.[^.]+$)/, '')
        if (!entry.isFile() || entry.isSymbolicLink() || !isUnifiedSyncPackageFileName(originalName)) continue
        const path = join(directory, entry.name)
        try {
          const before = await lstat(path)
          if (!before.isFile() || before.isSymbolicLink() || now - before.mtimeMs <= SYNC_PACKAGE_RETENTION_MS) continue
          // Valid initial packages cannot exceed the format's 1 GiB limit. Oversized corrupt packages expire too.
          if (before.size <= MAX_INITIAL_BYTES && await isSyncInitialPackage(await readFile(path))) continue
          // Another client may have replaced the file or redirected the directory while it was read.
          if (!samePath(await realpath(directory), directory)) continue
          const after = await lstat(path)
          if (!after.isFile() || after.isSymbolicLink() || before.ino !== after.ino || before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) continue
          await unlink(path)
          result.deleted++
        } catch (error) {
          if (!missing(error)) result.warnings.push(`${entry.name}：过期同步包清理失败，${error instanceof Error ? error.message : String(error)}`)
        }
      }
    } catch (error) {
      if (!missing(error)) result.warnings.push(`${subfolder || '同步目录'}：无法清理，${error instanceof Error ? error.message : String(error)}`)
    }
  }
  return result
}
