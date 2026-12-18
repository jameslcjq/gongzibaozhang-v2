import { createHash, randomUUID } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { dirname, join, normalize, parse, relative, resolve } from 'node:path'
import type { Database } from 'better-sqlite3'

export const ARCHIVE_MAX_ORIGINAL_BYTES = 12 * 1024 * 1024
export const ARCHIVE_STAGING_DIR_NAME = '.staging'
export const ARCHIVE_CACHE_DIR_NAME = '.cache'

export type ArchiveImageExt = 'jpg' | 'png'

export type StoredArchiveOriginal = {
  unitId: string
  sha256: string
  byteLength: number
  ext: ArchiveImageExt
  relativePath: string
  absolutePath: string
  deduplicated: boolean
}

export type RegisteredArchiveOriginal = StoredArchiveOriginal & {
  fileId: string
  alreadyRegistered: boolean
}

export type ArchiveAuditMissing = {
  unitId: string
  fileId: string
  sha256: string
  expectedBytes: number
}

export type ArchiveAuditCorrupted = {
  unitId: string
  fileId: string
  sha256: string
  relativePath: string
  reason: string
}

export type ArchiveAuditOrphan = {
  relativePath: string
  byteLength: number
  reason: string
}

export type ArchiveStorageAuditReport = {
  root: string
  checkedAt: string
  totalDbFiles: number
  verifiedCount: number
  missing: ArchiveAuditMissing[]
  corrupted: ArchiveAuditCorrupted[]
  orphans: ArchiveAuditOrphan[]
  stagingLeftovers: string[]
  healthy: boolean
}

const UNIT_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/
const SHA256_PATTERN = /^[0-9a-f]{64}$/
const CLOUD_SYNC_PATTERN = /(^|[\\/])(onedrive[^\\/]*|dropbox|google drive|googledrive|icloud[^\\/]*)([\\/]|$)/i

function normalizeCompare(target: string): string {
  return normalize(resolve(target)).replace(/[\\/]+$/, '').toLowerCase()
}

function pathsOverlap(a: string, b: string): boolean {
  const na = normalizeCompare(a)
  const nb = normalizeCompare(b)
  return na === nb || na.startsWith(nb + '\\') || na.startsWith(nb + '/') || nb.startsWith(na + '\\') || nb.startsWith(na + '/')
}

export function assertValidArchiveUnitId(unitId: string): string {
  const trimmed = String(unitId ?? '').trim()
  if (!UNIT_ID_PATTERN.test(trimmed)) {
    throw new Error(`非法的归档单位标识：${trimmed || '(空)'}`)
  }
  return trimmed
}

export function assertValidArchiveSha256(sha256: string): string {
  const normalized = String(sha256 ?? '').trim().toLowerCase()
  if (!SHA256_PATTERN.test(normalized)) {
    throw new Error(`非法的原件 SHA-256：${normalized || '(空)'}`)
  }
  return normalized
}

export function detectArchiveImageFormat(bytes: Buffer): ArchiveImageExt {
  if (!Buffer.isBuffer(bytes) || bytes.length === 0) {
    throw new Error('原件内容为空，已拒绝写入。')
  }
  if (bytes.length > ARCHIVE_MAX_ORIGINAL_BYTES) {
    throw new Error(`原件大小超过上限（最大 ${Math.floor(ARCHIVE_MAX_ORIGINAL_BYTES / (1024 * 1024))} MiB）。`)
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'jpg'
  }
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'png'
  }
  throw new Error('仅支持标准 JPEG 或 PNG 扫描原件，已拒绝写入。')
}

export function computeSha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
}

/** 校验原件根目录合法性：禁止网络路径、云同步盘、路径穿越、软链以及与工资常规业务目录重叠。 */
export function validateArchiveStorageRoot(root: string, forbiddenRoots: readonly string[] = []): string {
  const raw = String(root ?? '').trim()
  if (!raw) throw new Error('原件存储目录不能为空。')
  if (raw.startsWith('\\\\') || raw.startsWith('//')) {
    throw new Error('原件存储目录禁止使用网络共享路径。')
  }
  if (raw.split(/[\\/]/).some((segment) => segment === '..')) {
    throw new Error('原件存储目录禁止包含相对上级跳转。')
  }
  if (CLOUD_SYNC_PATTERN.test(raw)) {
    throw new Error('原件存储目录禁止位于云同步目录。')
  }
  const resolved = resolve(raw)
  for (const forbidden of forbiddenRoots) {
    if (forbidden && pathsOverlap(resolved, forbidden)) {
      throw new Error(`原件存储目录不能与业务或安装目录重叠：${forbidden}`)
    }
  }
  assertNoSymlinkInHierarchy(resolved)
  return resolved
}

function assertNoSymlinkInHierarchy(target: string): void {
  let current = resolve(target)
  for (;;) {
    if (existsSync(current)) {
      const stat = lstatSync(current)
      if (stat.isSymbolicLink()) {
        throw new Error(`原件路径存在符号链接，已拒绝访问：${current}`)
      }
      if (realpathSync(current).toLowerCase() !== resolve(current).toLowerCase()) {
        throw new Error(`原件路径存在路径别名或挂载重定向，已拒绝访问：${current}`)
      }
    }
    const parent = dirname(current)
    if (parent === current || current === parse(current).root) break
    current = parent
  }
}

export function buildArchiveRelativePath(unitId: string, sha256: string, ext: ArchiveImageExt): string {
  const safeUnit = assertValidArchiveUnitId(unitId)
  const safeSha = assertValidArchiveSha256(sha256)
  return `${safeUnit}/${safeSha.slice(0, 2)}/${safeSha.slice(2, 4)}/${safeSha}.${ext}`
}

export function resolveArchiveOriginalFile(
  root: string,
  unitId: string,
  sha256: string,
  forbiddenRoots: readonly string[] = []
): { ext: ArchiveImageExt; relativePath: string; absolutePath: string } | null {
  const safeRoot = validateArchiveStorageRoot(root, forbiddenRoots)
  const safeUnit = assertValidArchiveUnitId(unitId)
  const safeSha = assertValidArchiveSha256(sha256)
  const matches: Array<{ ext: ArchiveImageExt; relativePath: string; absolutePath: string }> = []
  for (const ext of ['jpg', 'png'] as const) {
    const relativePath = buildArchiveRelativePath(safeUnit, safeSha, ext)
    const absolutePath = join(safeRoot, ...relativePath.split('/'))
    if (existsSync(absolutePath)) {
      assertNoSymlinkInHierarchy(absolutePath)
      matches.push({ ext, relativePath, absolutePath })
    }
  }
  if (matches.length > 1) {
    throw new Error(`原件目录出现同哈希多格式文件冲突：${safeUnit}/${safeSha}`)
  }
  return matches[0] ?? null
}

function makeReadOnly(filePath: string): void {
  try {
    chmodSync(filePath, 0o444)
  } catch {
    // 部分文件系统不支持 POSIX 只读位，不阻断落盘。
  }
}

function forceRemoveFile(filePath: string): void {
  if (!existsSync(filePath)) return
  try {
    chmodSync(filePath, 0o666)
  } catch {
    // ignore
  }
  rmSync(filePath, { force: true })
}

/** 原子落盘单个原件：临时目录写入 → 校验哈希 → 原子移入目标位置 → 设只读。同单位同哈希自动去重。 */
export function storeArchiveOriginal(
  root: string,
  unitId: string,
  bytes: Buffer,
  forbiddenRoots: readonly string[] = []
): StoredArchiveOriginal {
  const safeRoot = validateArchiveStorageRoot(root, forbiddenRoots)
  const safeUnit = assertValidArchiveUnitId(unitId)
  const ext = detectArchiveImageFormat(bytes)
  const sha256 = computeSha256(bytes)
  const relativePath = buildArchiveRelativePath(safeUnit, sha256, ext)
  const targetPath = join(safeRoot, ...relativePath.split('/'))

  const existing = resolveArchiveOriginalFile(safeRoot, safeUnit, sha256, forbiddenRoots)
  if (existing) {
    if (existing.ext !== ext) {
      throw new Error(`已存原件格式与新写入内容冲突：${existing.relativePath}`)
    }
    const existingBytes = readFileSync(existing.absolutePath)
    if (existingBytes.length !== bytes.length || computeSha256(existingBytes) !== sha256) {
      throw new Error(`已存原件内容与哈希不符，可能已损坏：${existing.relativePath}`)
    }
    return {
      unitId: safeUnit,
      sha256,
      byteLength: bytes.length,
      ext,
      relativePath: existing.relativePath,
      absolutePath: existing.absolutePath,
      deduplicated: true
    }
  }

  const stagingDir = join(safeRoot, ARCHIVE_STAGING_DIR_NAME)
  mkdirSync(stagingDir, { recursive: true })
  const stagingPath = join(stagingDir, `${randomUUID()}.tmp`)

  try {
    writeFileSync(stagingPath, bytes, { flag: 'wx' })
    const written = readFileSync(stagingPath)
    if (written.length !== bytes.length || computeSha256(written) !== sha256) {
      throw new Error('原件暂存写入校验失败，已终止入库。')
    }

    mkdirSync(dirname(targetPath), { recursive: true })
    try {
      renameSync(stagingPath, targetPath)
    } catch (error) {
      if (existsSync(targetPath)) {
        const raced = readFileSync(targetPath)
        if (raced.length === bytes.length && computeSha256(raced) === sha256) {
          return {
            unitId: safeUnit,
            sha256,
            byteLength: bytes.length,
            ext,
            relativePath,
            absolutePath: targetPath,
            deduplicated: true
          }
        }
      }
      throw error
    }
    makeReadOnly(targetPath)
    return {
      unitId: safeUnit,
      sha256,
      byteLength: bytes.length,
      ext,
      relativePath,
      absolutePath: targetPath,
      deduplicated: false
    }
  } finally {
    forceRemoveFile(stagingPath)
  }
}

/** 先原子落盘并校验原件，再在数据库事务中登记 archive_files（同单位同哈希幂等返回既有 file_id）。 */
export function storeAndRegisterArchiveOriginal(
  database: Database,
  root: string,
  unitId: string,
  bytes: Buffer,
  forbiddenRoots: readonly string[] = []
): RegisteredArchiveOriginal {
  const stored = storeArchiveOriginal(root, unitId, bytes, forbiddenRoots)
  try {
    const record = database.transaction(() => {
      const existing = database
        .prepare<[string, string], { file_id: string; byte_length: number }>(
          'SELECT file_id, byte_length FROM archive_files WHERE unit_id = ? AND sha256 = ?'
        )
        .get(stored.unitId, stored.sha256)
      if (existing) {
        if (existing.byte_length !== stored.byteLength) {
          throw new Error(`数据库原件记录字节数不一致：${existing.file_id}`)
        }
        return { fileId: existing.file_id, alreadyRegistered: true }
      }
      const fileId = randomUUID()
      database
        .prepare('INSERT INTO archive_files (unit_id, file_id, sha256, byte_length) VALUES (?, ?, ?, ?)')
        .run(stored.unitId, fileId, stored.sha256, stored.byteLength)
      return { fileId, alreadyRegistered: false }
    })()

    return { ...stored, ...record }
  } catch (error) {
    if (!stored.deduplicated) {
      try {
        forceRemoveFile(stored.absolutePath)
      } catch {
        // 若撤销失败，留由盘点工具标记为孤件，避免掩盖原始数据库异常。
      }
    }
    throw error
  }
}

/** 只读读取原件并实时校验 SHA-256 与字节长度。 */
export function readArchiveOriginal(
  root: string,
  unitId: string,
  sha256: string,
  expectedByteLength?: number,
  forbiddenRoots: readonly string[] = []
): { bytes: Buffer; ext: ArchiveImageExt; relativePath: string } {
  const located = resolveArchiveOriginalFile(root, unitId, sha256, forbiddenRoots)
  if (!located) {
    throw new Error(`未找到原件文件：${unitId}/${sha256}`)
  }
  const bytes = readFileSync(located.absolutePath)
  const actualSha = computeSha256(bytes)
  const safeSha = assertValidArchiveSha256(sha256)
  if (actualSha !== safeSha) {
    throw new Error(`原件文件哈希校验失败（可能已损坏）：${located.relativePath}`)
  }
  if (expectedByteLength !== undefined && bytes.length !== expectedByteLength) {
    throw new Error(`原件文件字节数校验失败：${located.relativePath}`)
  }
  return { bytes, ext: located.ext, relativePath: located.relativePath }
}

function walkFiles(dir: string): string[] {
  if (!existsSync(dir)) return []
  const result: string[] = []
  const stack = [dir]
  while (stack.length > 0) {
    const current = stack.pop()!
    for (const entry of readdirSync(current)) {
      const fullPath = join(current, entry)
      const stat = lstatSync(fullPath)
      if (stat.isSymbolicLink()) {
        throw new Error(`原件目录包含非法符号链接：${fullPath}`)
      }
      if (stat.isDirectory()) {
        stack.push(fullPath)
      } else if (stat.isFile()) {
        result.push(fullPath)
      }
    }
  }
  return result.sort()
}

/** 盘点原件目录与数据库 archive_files 一致性：报告缺失、损坏、孤件与暂存残留，绝不自动删除。 */
export function auditArchiveOriginals(
  database: Database,
  root: string,
  forbiddenRoots: readonly string[] = []
): ArchiveStorageAuditReport {
  const safeRoot = validateArchiveStorageRoot(root, forbiddenRoots)
  const dbRows = database
    .prepare<[], { unit_id: string; file_id: string; sha256: string; byte_length: number }>(
      'SELECT unit_id, file_id, sha256, byte_length FROM archive_files ORDER BY unit_id, file_id'
    )
    .all()

  const missing: ArchiveAuditMissing[] = []
  const corrupted: ArchiveAuditCorrupted[] = []
  const accounted = new Set<string>()
  let verifiedCount = 0

  for (const row of dbRows) {
    let located: { ext: ArchiveImageExt; relativePath: string; absolutePath: string } | null = null
    try {
      located = resolveArchiveOriginalFile(safeRoot, row.unit_id, row.sha256, forbiddenRoots)
    } catch (error) {
      corrupted.push({
        unitId: row.unit_id,
        fileId: row.file_id,
        sha256: row.sha256,
        relativePath: `${row.unit_id}/${row.sha256.slice(0, 2)}/${row.sha256.slice(2, 4)}/${row.sha256}.*`,
        reason: error instanceof Error ? error.message : String(error)
      })
      continue
    }

    if (!located) {
      missing.push({
        unitId: row.unit_id,
        fileId: row.file_id,
        sha256: row.sha256,
        expectedBytes: row.byte_length
      })
      continue
    }

    accounted.add(located.relativePath.toLowerCase())
    const bytes = readFileSync(located.absolutePath)
    if (bytes.length !== row.byte_length) {
      corrupted.push({
        unitId: row.unit_id,
        fileId: row.file_id,
        sha256: row.sha256,
        relativePath: located.relativePath,
        reason: `字节数不匹配：期望 ${row.byte_length}，实际 ${bytes.length}`
      })
      continue
    }
    const actualSha = computeSha256(bytes)
    if (actualSha !== row.sha256) {
      corrupted.push({
        unitId: row.unit_id,
        fileId: row.file_id,
        sha256: row.sha256,
        relativePath: located.relativePath,
        reason: `SHA-256 不匹配：期望 ${row.sha256}，实际 ${actualSha}`
      })
      continue
    }
    verifiedCount += 1
  }

  const orphans: ArchiveAuditOrphan[] = []
  const stagingLeftovers: string[] = []

  if (existsSync(safeRoot)) {
    for (const topEntry of readdirSync(safeRoot)) {
      const topPath = join(safeRoot, topEntry)
      const stat = lstatSync(topPath)
      if (stat.isSymbolicLink()) {
        throw new Error(`原件目录包含非法符号链接：${topPath}`)
      }
      if (topEntry === ARCHIVE_CACHE_DIR_NAME) {
        continue
      }
      if (topEntry === ARCHIVE_STAGING_DIR_NAME) {
        if (stat.isDirectory()) {
          for (const file of walkFiles(topPath)) {
            stagingLeftovers.push(relative(safeRoot, file).replace(/\\/g, '/'))
          }
        } else {
          stagingLeftovers.push(topEntry)
        }
        continue
      }
      if (stat.isFile()) {
        orphans.push({
          relativePath: topEntry,
          byteLength: stat.size,
          reason: '原件根目录存在未归属文件'
        })
        continue
      }
      if (stat.isDirectory()) {
        for (const file of walkFiles(topPath)) {
          const rel = relative(safeRoot, file).replace(/\\/g, '/')
          if (!accounted.has(rel.toLowerCase())) {
            orphans.push({
              relativePath: rel,
              byteLength: statSync(file).size,
              reason: '磁盘存在但数据库 archive_files 无登记记录'
            })
          }
        }
      }
    }
  }

  return {
    root: safeRoot,
    checkedAt: new Date().toISOString(),
    totalDbFiles: dbRows.length,
    verifiedCount,
    missing,
    corrupted,
    orphans,
    stagingLeftovers,
    healthy: missing.length === 0 && corrupted.length === 0 && orphans.length === 0 && stagingLeftovers.length === 0
  }
}
