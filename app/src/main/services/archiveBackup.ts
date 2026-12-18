import { randomUUID } from 'node:crypto'
import {
  createWriteStream,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync
} from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { pipeline } from 'node:stream/promises'
import JSZip from 'jszip'
import type { Database } from 'better-sqlite3'
import { ensureArchiveSchema } from '../db/archiveSchema'
import { BUSINESS_BACKUP_ZIP_LIMITS, visitSafeZip } from '../security/safeZip'
import {
  ARCHIVE_TABLE_INSERT_ORDER,
  exportArchiveIndexSnapshot,
  inspectArchiveTables,
  loadExpectedArchiveTables
} from './archiveRestoreGuard'
import {
  ARCHIVE_CACHE_DIR_NAME,
  assertValidArchiveSha256,
  assertValidArchiveUnitId,
  auditArchiveOriginals,
  buildArchiveRelativePath,
  computeSha256,
  detectArchiveImageFormat,
  readArchiveOriginal,
  storeArchiveOriginal,
  validateArchiveStorageRoot,
  type ArchiveImageExt
} from './archiveStorage'

export const ARCHIVE_BACKUP_FORMAT = 'laojiu.payroll-archive.offline-backup'
export const ARCHIVE_BACKUP_EXTENSION = 'ljarchive'

const MANIFEST_ZIP_PATH = 'manifest.json'
const INDEX_DB_ZIP_PATH = 'archive-index.sqlite'
const ORIGINALS_ZIP_PREFIX = 'originals/'

export type ArchiveBackupUnitSummary = {
  unitId: string
  unitKey: string
  schoolUid: string | null
}

export type ArchiveBackupOriginalEntry = {
  unitId: string
  fileId: string
  sha256: string
  byteLength: number
  ext: ArchiveImageExt
  relativePath: string
  zipPath: string
}

export type ArchiveOfflineBackupManifest = {
  format: typeof ARCHIVE_BACKUP_FORMAT
  version: 1
  createdAt: string
  instanceId: string
  units: ArchiveBackupUnitSummary[]
  indexDatabase: {
    zipPath: typeof INDEX_DB_ZIP_PATH
    byteLength: number
    sha256: string
    contentDigest: string
    rowCounts: Record<string, number>
    totalRows: number
  }
  originals: ArchiveBackupOriginalEntry[]
}

export type CreateArchiveOfflineBackupOptions = {
  sourceDbPath: string
  originalsRoot: string
  outputFilePath: string
  instanceId: string
  forbiddenRoots?: readonly string[]
  allowEmptyArchive?: boolean
}

export type CreateArchiveOfflineBackupResult = {
  outputFilePath: string
  manifest: ArchiveOfflineBackupManifest
  orphanCount: number
  stagingLeftoverCount: number
}

export type RestoreArchiveOfflineBackupMode = 'fresh-directory' | 'replace-archive-only'

export type RestoreArchiveOfflineBackupOptions = {
  backupFilePath: string
  targetDbPath: string
  targetOriginalsRoot: string
  mode: RestoreArchiveOfflineBackupMode
  expectedInstanceId?: string
  expectedUnitKeys?: readonly string[]
  expectedSchoolUids?: readonly string[]
  preRestoreSnapshotDir?: string
  forbiddenRoots?: readonly string[]
}

export type RestoreArchiveOfflineBackupResult = {
  manifest: ArchiveOfflineBackupManifest
  restoredOriginals: number
  deduplicatedOriginals: number
  preRestoreSnapshotPath?: string
}

function openSqlite(filePath: string, readonly = false): Database {
  const Sqlite = createRequire(import.meta.url)('better-sqlite3') as typeof import('better-sqlite3')
  return new Sqlite(filePath, readonly ? { readonly: true, fileMustExist: true } : undefined)
}

function listUnits(db: Database): ArchiveBackupUnitSummary[] {
  return db
    .prepare<[], { unit_id: string; unit_key: string; school_uid: string | null }>(
      'SELECT unit_id, unit_key, school_uid FROM archive_units ORDER BY unit_id'
    )
    .all()
    .map((row) => ({
      unitId: row.unit_id,
      unitKey: row.unit_key,
      schoolUid: row.school_uid ?? null
    }))
}

function listDbFiles(db: Database): Array<{ unit_id: string; file_id: string; sha256: string; byte_length: number }> {
  return db
    .prepare<[], { unit_id: string; file_id: string; sha256: string; byte_length: number }>(
      'SELECT unit_id, file_id, sha256, byte_length FROM archive_files ORDER BY unit_id, file_id'
    )
    .all()
}

function assertCleanFreshOriginalsRoot(root: string): void {
  if (!existsSync(root)) return
  for (const entry of readdirSync(root)) {
    if (entry === ARCHIVE_CACHE_DIR_NAME) continue
    const full = join(root, entry)
    if (lstatSync(full).isDirectory()) {
      if (readdirSync(full).length > 0) {
        throw new Error(`目标原件目录非空（包含 ${entry}），空目录恢复已停止。`)
      }
    } else {
      throw new Error(`目标原件目录包含已有文件（${entry}），空目录恢复已停止。`)
    }
  }
}

/** 生成独立离线档案备份包（含索引快照 SQLite、受控原件及 SHA-256 校验清单；不含工资/报账表）。 */
export async function createArchiveOfflineBackup(
  options: CreateArchiveOfflineBackupOptions
): Promise<CreateArchiveOfflineBackupResult> {
  const safeRoot = validateArchiveStorageRoot(options.originalsRoot, options.forbiddenRoots)
  const instanceId = String(options.instanceId ?? '').trim()
  if (!instanceId) throw new Error('离线档案备份缺少实例标识。')
  if (existsSync(options.outputFilePath)) {
    throw new Error(`目标离线档案包已存在，已拒绝覆盖：${options.outputFilePath}`)
  }

  const workDir = mkdtempSync(join(tmpdir(), 'gzbz-archive-backup-'))
  const partialOutput = options.outputFilePath + '.partial'
  try {
    const sourceDb = openSqlite(options.sourceDbPath, true)
    let audit: ReturnType<typeof auditArchiveOriginals>
    let units: ArchiveBackupUnitSummary[]
    let dbFiles: ReturnType<typeof listDbFiles>
    try {
      const tables = loadExpectedArchiveTables()
      const inspected = inspectArchiveTables(sourceDb, tables)
      if (!options.allowEmptyArchive && inspected.totalRows === 0) {
        throw new Error('当前数据库尚无工资档案记录，无法生成离线档案备份。')
      }
      audit = auditArchiveOriginals(sourceDb, safeRoot, options.forbiddenRoots)
      if (audit.missing.length > 0) {
        throw new Error(`原件目录缺失 ${audit.missing.length} 个已登记原件，已停止打包。`)
      }
      if (audit.corrupted.length > 0) {
        throw new Error(`原件目录存在 ${audit.corrupted.length} 个损坏或哈希不符原件，已停止打包。`)
      }
      units = listUnits(sourceDb)
      dbFiles = listDbFiles(sourceDb)
    } finally {
      sourceDb.close()
    }

    const indexPath = join(workDir, INDEX_DB_ZIP_PATH)
    const indexInspection = exportArchiveIndexSnapshot(options.sourceDbPath, indexPath)
    const indexBytes = readFileSync(indexPath)
    const indexSha = computeSha256(indexBytes)

    const zip = new JSZip()
    zip.file(INDEX_DB_ZIP_PATH, indexBytes, { compression: 'DEFLATE' })

    const originals: ArchiveBackupOriginalEntry[] = []
    for (const row of dbFiles) {
      const original = readArchiveOriginal(safeRoot, row.unit_id, row.sha256, row.byte_length, options.forbiddenRoots)
      const zipPath = ORIGINALS_ZIP_PREFIX + original.relativePath
      zip.file(zipPath, original.bytes, { compression: 'STORE' })
      originals.push({
        unitId: row.unit_id,
        fileId: row.file_id,
        sha256: row.sha256,
        byteLength: row.byte_length,
        ext: original.ext,
        relativePath: original.relativePath,
        zipPath
      })
    }

    const manifest: ArchiveOfflineBackupManifest = {
      format: ARCHIVE_BACKUP_FORMAT,
      version: 1,
      createdAt: new Date().toISOString(),
      instanceId,
      units,
      indexDatabase: {
        zipPath: INDEX_DB_ZIP_PATH,
        byteLength: indexBytes.length,
        sha256: indexSha,
        contentDigest: indexInspection.digest,
        rowCounts: indexInspection.rowCounts,
        totalRows: indexInspection.totalRows
      },
      originals
    }

    zip.file(MANIFEST_ZIP_PATH, JSON.stringify(manifest, null, 2), { compression: 'DEFLATE' })

    mkdirSync(dirname(options.outputFilePath), { recursive: true })
    await pipeline(
      zip.generateNodeStream({ type: 'nodebuffer', streamFiles: true }),
      createWriteStream(partialOutput, { flags: 'wx' })
    )
    renameSync(partialOutput, options.outputFilePath)

    return {
      outputFilePath: options.outputFilePath,
      manifest,
      orphanCount: audit.orphans.length,
      stagingLeftoverCount: audit.stagingLeftovers.length
    }
  } finally {
    rmSync(partialOutput, { force: true })
    rmSync(workDir, { recursive: true, force: true })
  }
}

function parseManifest(raw: string): ArchiveOfflineBackupManifest {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error('离线档案包清单 JSON 格式损坏。')
  }
  if (!parsed || typeof parsed !== 'object') throw new Error('离线档案包清单无效。')
  const manifest = parsed as Partial<ArchiveOfflineBackupManifest>
  if (manifest.format !== ARCHIVE_BACKUP_FORMAT || manifest.version !== 1) {
    throw new Error('不支持的离线档案包格式或版本。')
  }
  if (!manifest.instanceId || typeof manifest.instanceId !== 'string') {
    throw new Error('离线档案包清单缺少实例标识。')
  }
  if (!Array.isArray(manifest.units) || !Array.isArray(manifest.originals)) {
    throw new Error('离线档案包清单缺少单位或原件列表。')
  }
  if (!manifest.indexDatabase || manifest.indexDatabase.zipPath !== INDEX_DB_ZIP_PATH) {
    throw new Error('离线档案包清单缺少索引数据库信息。')
  }
  assertValidArchiveSha256(manifest.indexDatabase.sha256)
  for (const unit of manifest.units) {
    assertValidArchiveUnitId(unit.unitId)
    if (!unit.unitKey || !String(unit.unitKey).trim()) {
      throw new Error('离线档案包单位清单存在空单位键。')
    }
  }
  const seenZipPaths = new Set<string>()
  for (const entry of manifest.originals) {
    const safeUnit = assertValidArchiveUnitId(entry.unitId)
    const safeSha = assertValidArchiveSha256(entry.sha256)
    if (entry.ext !== 'jpg' && entry.ext !== 'png') {
      throw new Error(`离线档案包原件格式非法：${entry.relativePath}`)
    }
    const expectedRel = buildArchiveRelativePath(safeUnit, safeSha, entry.ext)
    if (entry.relativePath !== expectedRel || entry.zipPath !== ORIGINALS_ZIP_PREFIX + expectedRel) {
      throw new Error(`离线档案包原件路径与哈希规则不符：${entry.zipPath}`)
    }
    if (seenZipPaths.has(entry.zipPath)) {
      throw new Error(`离线档案包清单存在重复原件条目：${entry.zipPath}`)
    }
    seenZipPaths.add(entry.zipPath)
  }
  return manifest as ArchiveOfflineBackupManifest
}

/** 解包到临时隔离目录并完整验证离线档案包（清单、索引库、外键、表摘要与全部原件哈希）。 */
async function stageAndVerifyOfflineBackup(
  backupFilePath: string,
  workDir: string
): Promise<{
  manifest: ArchiveOfflineBackupManifest
  stagedIndexPath: string
  stagedOriginals: Map<string, { entry: ArchiveBackupOriginalEntry; filePath: string }>
}> {
  if (!existsSync(backupFilePath)) {
    throw new Error(`离线档案包不存在：${backupFilePath}`)
  }

  let manifestText = ''
  const extractedEntries = new Map<string, string>()

  await visitSafeZip(backupFilePath, '离线档案包', BUSINESS_BACKUP_ZIP_LIMITS, async (entry, openStream) => {
    if (entry.isDirectory) return
    const zipPath = entry.fileName
    if (extractedEntries.has(zipPath)) {
      throw new Error(`离线档案包存在重复压缩条目：${zipPath}`)
    }
    if (zipPath === MANIFEST_ZIP_PATH) {
      const target = join(workDir, 'manifest.json')
      await pipeline(await openStream(), createWriteStream(target, { flags: 'wx' }))
      manifestText = readFileSync(target, 'utf8')
      extractedEntries.set(zipPath, target)
      return
    }
    if (zipPath === INDEX_DB_ZIP_PATH) {
      const target = join(workDir, INDEX_DB_ZIP_PATH)
      await pipeline(await openStream(), createWriteStream(target, { flags: 'wx' }))
      extractedEntries.set(zipPath, target)
      return
    }
    if (zipPath.startsWith(ORIGINALS_ZIP_PREFIX)) {
      const rel = zipPath.slice(ORIGINALS_ZIP_PREFIX.length)
      const target = join(workDir, 'originals', ...rel.split('/'))
      mkdirSync(dirname(target), { recursive: true })
      await pipeline(await openStream(), createWriteStream(target, { flags: 'wx' }))
      extractedEntries.set(zipPath, target)
      return
    }
    throw new Error(`离线档案包包含未登记条目，已拒绝恢复：${zipPath}`)
  })

  if (!manifestText) throw new Error('离线档案包缺少清单 manifest.json。')
  const manifest = parseManifest(manifestText)

  const expectedZipPaths = new Set<string>([MANIFEST_ZIP_PATH, INDEX_DB_ZIP_PATH])
  for (const original of manifest.originals) expectedZipPaths.add(original.zipPath)
  for (const foundPath of extractedEntries.keys()) {
    if (!expectedZipPaths.has(foundPath)) {
      throw new Error(`离线档案包包含清单外条目，已拒绝恢复：${foundPath}`)
    }
  }

  const stagedIndexPath = extractedEntries.get(INDEX_DB_ZIP_PATH)
  if (!stagedIndexPath || !existsSync(stagedIndexPath)) {
    throw new Error('离线档案包缺少 archive-index.sqlite。')
  }
  const indexBytes = readFileSync(stagedIndexPath)
  if (indexBytes.length !== manifest.indexDatabase.byteLength || computeSha256(indexBytes) !== manifest.indexDatabase.sha256) {
    throw new Error('离线档案包索引数据库哈希校验失败。')
  }

  const tables = loadExpectedArchiveTables()
  const stagedDb = openSqlite(stagedIndexPath, true)
  try {
    stagedDb.pragma('trusted_schema = OFF')
    const inspected = inspectArchiveTables(stagedDb, tables)
    if (inspected.digest !== manifest.indexDatabase.contentDigest || inspected.totalRows !== manifest.indexDatabase.totalRows) {
      throw new Error('离线档案包索引内容摘要与清单不一致。')
    }
    if ((stagedDb.pragma('foreign_key_check') as unknown[]).length > 0) {
      throw new Error('离线档案包索引数据库存在外键完整性错误。')
    }
    if (stagedDb.pragma('integrity_check', { simple: true }) !== 'ok') {
      throw new Error('离线档案包索引数据库完整性校验失败。')
    }

    const dbUnits = listUnits(stagedDb)
    if (JSON.stringify(dbUnits) !== JSON.stringify(manifest.units)) {
      throw new Error('离线档案包清单单位列表与索引数据库不一致。')
    }

    const dbFiles = listDbFiles(stagedDb)
    if (dbFiles.length !== manifest.originals.length) {
      throw new Error('离线档案包原件清单数量与索引数据库 archive_files 不一致。')
    }
    const manifestByKey = new Map(manifest.originals.map((o) => [`${o.unitId}:${o.fileId}`, o]))
    for (const row of dbFiles) {
      const matched = manifestByKey.get(`${row.unit_id}:${row.file_id}`)
      if (!matched || matched.sha256 !== row.sha256 || matched.byteLength !== row.byte_length) {
        throw new Error(`离线档案包缺少或篡改了登记原件：${row.unit_id}/${row.file_id}`)
      }
    }
  } finally {
    stagedDb.close()
  }

  const stagedOriginals = new Map<string, { entry: ArchiveBackupOriginalEntry; filePath: string }>()
  for (const original of manifest.originals) {
    const filePath = extractedEntries.get(original.zipPath)
    if (!filePath || !existsSync(filePath)) {
      throw new Error(`离线档案包缺失原件文件：${original.zipPath}`)
    }
    const bytes = readFileSync(filePath)
    if (bytes.length !== original.byteLength || computeSha256(bytes) !== original.sha256) {
      throw new Error(`离线档案包原件哈希或大小校验失败：${original.zipPath}`)
    }
    const detectedExt = detectArchiveImageFormat(bytes)
    if (detectedExt !== original.ext) {
      throw new Error(`离线档案包原件格式校验失败：${original.zipPath}`)
    }
    stagedOriginals.set(original.zipPath, { entry: original, filePath })
  }

  return { manifest, stagedIndexPath, stagedOriginals }
}

/** 只读核验离线档案包是否完整可读，不修改任何本地文件或数据库。 */
export async function inspectArchiveOfflineBackup(backupFilePath: string): Promise<ArchiveOfflineBackupManifest> {
  const workDir = mkdtempSync(join(tmpdir(), 'gzbz-archive-inspect-'))
  try {
    const { manifest } = await stageAndVerifyOfflineBackup(backupFilePath, workDir)
    return manifest
  } finally {
    rmSync(workDir, { recursive: true, force: true })
  }
}

function assertSchoolAndInstanceScope(
  manifest: ArchiveOfflineBackupManifest,
  options: RestoreArchiveOfflineBackupOptions,
  targetExistingUnits: ArchiveBackupUnitSummary[]
): void {
  if (options.expectedInstanceId && manifest.instanceId !== options.expectedInstanceId) {
    throw new Error(`离线档案包实例不匹配（包：${manifest.instanceId}，当前：${options.expectedInstanceId}），已拒绝恢复。`)
  }
  if (options.expectedUnitKeys && options.expectedUnitKeys.length > 0) {
    const allowed = new Set(options.expectedUnitKeys.map((k) => k.trim()).filter(Boolean))
    for (const unit of manifest.units) {
      if (!allowed.has(unit.unitKey)) {
        throw new Error(`离线档案包含跨校单位（${unit.unitKey}），已拒绝恢复。`)
      }
    }
  }
  if (options.expectedSchoolUids && options.expectedSchoolUids.length > 0) {
    const allowed = new Set(options.expectedSchoolUids.map((s) => s.trim()).filter(Boolean))
    for (const unit of manifest.units) {
      if (unit.schoolUid && !allowed.has(unit.schoolUid)) {
        throw new Error(`离线档案包含跨校 school_uid（${unit.schoolUid}），已拒绝恢复。`)
      }
    }
  }
  if (targetExistingUnits.length > 0) {
    const targetKeys = new Set(targetExistingUnits.map((u) => u.unitKey))
    const targetSchoolUids = new Set(targetExistingUnits.map((u) => u.schoolUid).filter((v): v is string => Boolean(v)))
    for (const unit of manifest.units) {
      if (!targetKeys.has(unit.unitKey)) {
        throw new Error(`离线档案单位（${unit.unitKey}）与目标库既有单位不匹配，已拒绝跨校覆盖。`)
      }
      if (targetSchoolUids.size > 0 && unit.schoolUid && !targetSchoolUids.has(unit.schoolUid)) {
        throw new Error(`离线档案学校标识（${unit.schoolUid}）与目标库不一致，已拒绝跨校覆盖。`)
      }
    }
  }
}

function dropArchiveTriggers(db: Database): void {
  const triggers = db
    .prepare<[], { name: string }>(
      `SELECT name FROM sqlite_master WHERE type = 'trigger' AND lower(tbl_name) GLOB 'archive_*'`
    )
    .all()
  for (const trigger of triggers) {
    const quoted = '"' + trigger.name.replace(/"/g, '""') + '"'
    db.exec(`DROP TRIGGER IF EXISTS ${quoted}`)
  }
}

/**
 * 独立恢复离线档案包：
 * - 先在隔离临时目录完成清单、索引库、外键与全部原件哈希校验；
 * - 仅写入受控原件目录与目标库的 9 张 archive_* 表，绝不修改或回滚工资、历史工资、报账或校聘表。
 */
export async function restoreArchiveOfflineBackup(
  options: RestoreArchiveOfflineBackupOptions
): Promise<RestoreArchiveOfflineBackupResult> {
  const safeTargetRoot = validateArchiveStorageRoot(options.targetOriginalsRoot, options.forbiddenRoots)
  const workDir = mkdtempSync(join(tmpdir(), 'gzbz-archive-restore-'))
  try {
    const { manifest, stagedIndexPath, stagedOriginals } = await stageAndVerifyOfflineBackup(
      options.backupFilePath,
      workDir
    )

    if (options.mode === 'fresh-directory') {
      assertCleanFreshOriginalsRoot(safeTargetRoot)
    }

    mkdirSync(dirname(options.targetDbPath), { recursive: true })
    const targetDb = openSqlite(options.targetDbPath, false)
    let preRestoreSnapshotPath: string | undefined
    try {
      targetDb.pragma('foreign_keys = ON')
      ensureArchiveSchema(targetDb)
      const tables = loadExpectedArchiveTables()
      const currentInspection = inspectArchiveTables(targetDb, tables)
      const targetUnits = listUnits(targetDb)

      if (options.mode === 'fresh-directory' && currentInspection.totalRows > 0) {
        throw new Error('目标数据库已存在工资档案记录，空目录恢复已停止。')
      }

      assertSchoolAndInstanceScope(manifest, options, targetUnits)

      if (options.mode === 'replace-archive-only' && currentInspection.totalRows > 0) {
        const snapshotDir = options.preRestoreSnapshotDir ?? dirname(options.targetDbPath)
        mkdirSync(snapshotDir, { recursive: true })
        preRestoreSnapshotPath = join(snapshotDir, `档案回灌前索引-${randomUUID()}.archive-index`)
        exportArchiveIndexSnapshot(options.targetDbPath, preRestoreSnapshotPath, currentInspection.digest)
      }

      // 1) 先把校验通过的原件原子写入目标原件目录（同哈希自动去重，不覆盖损坏）。
      let restoredOriginals = 0
      let deduplicatedOriginals = 0
      for (const { entry, filePath } of stagedOriginals.values()) {
        const bytes = readFileSync(filePath)
        const stored = storeArchiveOriginal(safeTargetRoot, entry.unitId, bytes, options.forbiddenRoots)
        if (stored.deduplicated) deduplicatedOriginals += 1
        else restoredOriginals += 1
      }

      // 2) 在单一 SQLite 事务中仅替换/回灌 9 张 archive_* 表，绝不触碰任何工资/报账/同步表。
      const tableSpecByName = new Map(tables.map((t) => [t.name, t]))
      const stagedDb = openSqlite(stagedIndexPath, true)
      try {
        stagedDb.pragma('trusted_schema = OFF')
        targetDb.transaction(() => {
          dropArchiveTriggers(targetDb)
          if (options.mode === 'replace-archive-only') {
            for (const tableName of [...ARCHIVE_TABLE_INSERT_ORDER].reverse()) {
              targetDb.exec('DELETE FROM ' + tableName)
            }
          }
          for (const tableName of ARCHIVE_TABLE_INSERT_ORDER) {
            const spec = tableSpecByName.get(tableName)
            if (!spec) throw new Error(`缺少档案表定义：${tableName}`)
            const selectStmt = stagedDb.prepare('SELECT ' + spec.columnList + ' FROM ' + spec.name + ' ORDER BY ' + spec.order)
            const placeholders = spec.columns.map(() => '?').join(',')
            const insertStmt = targetDb.prepare(
              'INSERT INTO ' + spec.name + ' (' + spec.columnList + ') VALUES (' + placeholders + ')'
            )
            for (const row of selectStmt.raw().safeIntegers().iterate() as Iterable<unknown[]>) {
              insertStmt.run(...row)
            }
          }
          ensureArchiveSchema(targetDb)
        })()
      } finally {
        stagedDb.close()
      }

      if ((targetDb.pragma('foreign_key_check') as unknown[]).length > 0) {
        throw new Error('恢复后档案外键校验失败。')
      }
      const afterInspection = inspectArchiveTables(targetDb, tables)
      if (afterInspection.digest !== manifest.indexDatabase.contentDigest) {
        throw new Error('恢复后档案索引摘要校验不一致。')
      }
      const audit = auditArchiveOriginals(targetDb, safeTargetRoot, options.forbiddenRoots)
      if (audit.missing.length > 0 || audit.corrupted.length > 0) {
        throw new Error('恢复后原件目录完整性终验失败。')
      }

      return {
        manifest,
        restoredOriginals,
        deduplicatedOriginals,
        preRestoreSnapshotPath
      }
    } finally {
      targetDb.close()
    }
  } finally {
    rmSync(workDir, { recursive: true, force: true })
  }
}
