import { closeSync, openSync, readSync, statSync } from 'node:fs'
import { visitSafeZip } from './safeZip'

export const EXTERNAL_FILE_LIMITS = {
  maxFileBytes: 128 * 1024 * 1024,
  maxArchiveEntries: 2048,
  maxArchiveEntryBytes: 64 * 1024 * 1024,
  maxArchiveTotalBytes: 512 * 1024 * 1024,
  readTimeoutMs: 30_000,
} as const

export interface ExternalFileLimitOverrides {
  maxFileBytes?: number
  maxArchiveEntries?: number
  maxArchiveEntryBytes?: number
  maxArchiveTotalBytes?: number
  readTimeoutMs?: number
}

function limits(overrides: ExternalFileLimitOverrides = {}) {
  return { ...EXTERNAL_FILE_LIMITS, ...overrides }
}

export function assertExternalBufferSize(
  buffer: Buffer,
  label: string,
  overrides: ExternalFileLimitOverrides = {}
): void {
  const configured = limits(overrides)
  if (buffer.length > configured.maxFileBytes) {
    throw new Error(
      `${label}过大（${formatMb(buffer.length)} MB），最多允许 ${formatMb(configured.maxFileBytes)} MB`
    )
  }
}

export function assertExternalFileForRead(
  filePath: string,
  label: string,
  options: ExternalFileLimitOverrides = {}
): void {
  const configured = limits(options)
  const size = statSync(filePath).size
  if (size > configured.maxFileBytes) {
    throw new Error(
      `${label}过大（${formatMb(size)} MB），最多允许 ${formatMb(configured.maxFileBytes)} MB`
    )
  }
}

/** ZIP/OFD/XLSX 先懒加载中央目录校验条目上限，再交给具体解析器。 */
export async function assertExternalArchiveForRead(
  filePath: string,
  label: string,
  options: ExternalFileLimitOverrides = {}
): Promise<void> {
  assertExternalFileForRead(filePath, label, options)
  if (!isZipFile(filePath)) return
  const configured = limits(options)
  await visitSafeZip(filePath, label, {
    maxArchiveBytes: configured.maxFileBytes,
    maxEntries: configured.maxArchiveEntries,
    maxEntryBytes: configured.maxArchiveEntryBytes,
    maxTotalBytes: configured.maxArchiveTotalBytes,
  })
}

export function assertArchiveEntryLimits(
  entries: Array<{
    isDirectory?: boolean
    entryName?: string
    header?: { size?: number; compressedSize?: number }
  }>,
  label: string,
  overrides: ExternalFileLimitOverrides = {}
): void {
  const configured = limits(overrides)
  if (entries.length > configured.maxArchiveEntries) {
    throw new Error(`${label}包含的文件过多（${entries.length} 个），最多允许 ${configured.maxArchiveEntries} 个`)
  }
  let total = 0
  for (const entry of entries) {
    if (entry.isDirectory) continue
    const size = Number(entry.header?.size ?? 0)
    if (!Number.isFinite(size) || size < 0) throw new Error(`${label}包含无效的压缩条目`)
    if (size > configured.maxArchiveEntryBytes) {
      throw new Error(
        `${label}中的“${entry.entryName || '未命名文件'}”解压后过大，已拒绝读取`
      )
    }
    total += size
    if (total > configured.maxArchiveTotalBytes) {
      throw new Error(`${label}解压后的总大小超过安全上限，已拒绝读取`)
    }
  }
}

export async function withExternalReadTimeout<T>(
  operation: () => Promise<T>,
  label: string,
  overrides: ExternalFileLimitOverrides = {}
): Promise<T> {
  const timeoutMs = limits(overrides).readTimeoutMs
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      operation(),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`${label}读取超时，已停止处理该文件`)), timeoutMs)
      }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

export function assertExternalProcessingDeadline(
  startedAt: number,
  label: string,
  overrides: ExternalFileLimitOverrides = {}
): void {
  if (Date.now() - startedAt > limits(overrides).readTimeoutMs) {
    throw new Error(`${label}处理超时，已停止处理该文件`)
  }
}

function isZipFile(filePath: string): boolean {
  const fd = openSync(filePath, 'r')
  try {
    const header = Buffer.alloc(4)
    const bytesRead = readSync(fd, header, 0, header.length, 0)
    if (bytesRead < 4) return false
    const magic = header.toString('hex')
    return magic === '504b0304' || magic === '504b0506' || magic === '504b0708'
  } finally {
    closeSync(fd)
  }
}

function formatMb(bytes: number): string {
  return (bytes / 1024 / 1024).toFixed(1)
}
