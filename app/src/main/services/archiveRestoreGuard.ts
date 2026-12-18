import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, renameSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import type { Database } from 'better-sqlite3'
import { ensureArchiveSchema } from '../db/archiveSchema'

export const ARCHIVE_TABLE_INSERT_ORDER = [
  'archive_units',
  'archive_people',
  'archive_positions',
  'archive_identities',
  'archive_files',
  'archive_file_locations',
  'archive_pages',
  'archive_runs',
  'archive_rows',
  'archive_revisions',
  'archive_bindings',
  'archive_events',
  'archive_match_index',
  'archive_jobs',
  'archive_activity'
] as const

type ColumnSpec = {
  name: string
  type: string
  notnull: number
  pk: number
}

export type ArchiveTableSpec = {
  name: string
  sql: string
  order: string
  columns: ColumnSpec[]
  columnList: string
}

export type ArchiveTableInspection = {
  digest: string
  rowCounts: Record<string, number>
  totalRows: number
}

function archiveObjects(db: Database) {
  return db.prepare(`SELECT type, name, sql FROM sqlite_master
    WHERE type IN ('table','view') AND lower(name) GLOB 'archive_*' ORDER BY name`).all() as Array<{ type: string; name: string; sql: string }>
}

function readTableColumns(db: Database, tableName: string): ColumnSpec[] {
  const rows = db.pragma('table_info(' + tableName + ')') as Array<{ name: string; type: string; notnull: number; pk: number }>
  return rows.map((col) => ({
    name: col.name,
    type: String(col.type || '').trim().toUpperCase(),
    notnull: Number(col.notnull) ? 1 : 0,
    pk: Number(col.pk) || 0
  }))
}

function columnsMatch(expected: ColumnSpec[], actual: ColumnSpec[]): boolean {
  if (expected.length !== actual.length) return false
  const byName = new Map(actual.map((col) => [col.name, col]))
  for (const col of expected) {
    const found = byName.get(col.name)
    if (!found || found.type !== col.type || found.notnull !== col.notnull || found.pk !== col.pk) {
      return false
    }
  }
  return true
}

export function buildExpectedArchiveTables(schema: Database): ArchiveTableSpec[] {
  ensureArchiveSchema(schema)
  return archiveObjects(schema).map(table => {
    const columns = readTableColumns(schema, table.name)
    const order = columns.filter(c => c.pk).sort((a,b) => a.pk-b.pk).map(c => c.name).join(',')
    const columnList = columns.map(c => c.name).join(',')
    return { name: table.name, sql: table.sql, order, columns, columnList }
  })
}

export function loadExpectedArchiveTables(): ArchiveTableSpec[] {
  const Sqlite = createRequire(import.meta.url)('better-sqlite3') as typeof import('better-sqlite3')
  const schema = new Sqlite(':memory:')
  try {
    return buildExpectedArchiveTables(schema)
  } finally {
    schema.close()
  }
}

// 仅使用程序自身建表语句和标识符。按表结构（PRAGMA table_info）校验并按显式列序流式读取，
// 不依赖 sqlite_master.sql 原文格式（避免后续 ALTER TABLE 迁移导致合法库误判），也不执行备份库 SQL。
export function inspectArchiveTables(db: Database, tables: ArchiveTableSpec[], copy?: Database): ArchiveTableInspection {
  db.pragma('trusted_schema = OFF')
  return db.transaction(() => {
    const found = archiveObjects(db)
    const rowCounts: Record<string, number> = {}
    for (const table of tables) rowCounts[table.name] = 0
    if (!found.length) return { digest: '', rowCounts, totalRows: 0 }
    if (found.length !== tables.length || found.some((obj, i) => obj.type !== 'table' || obj.name !== tables[i].name)) {
      throw new Error('工资档案表结构不完整或版本不兼容，已停止恢复。')
    }
    for (const table of tables) {
      if (!columnsMatch(table.columns, readTableColumns(db, table.name))) {
        throw new Error('工资档案表结构不完整或版本不兼容，已停止恢复。')
      }
    }
    const digest = createHash('sha256')
    let count = 0
    for (const table of tables) {
      const query = db.prepare('SELECT ' + table.columnList + ' FROM ' + table.name + ' ORDER BY ' + table.order)
      const params = table.columns.map(() => '?').join(',')
      const insert = copy?.prepare('INSERT INTO ' + table.name + ' (' + table.columnList + ') VALUES (' + params + ')')
      digest.update(table.name + '\n')
      let tableCount = 0
      for (const row of query.raw().safeIntegers().iterate() as Iterable<unknown[]>) {
        if (row.some(v => Buffer.isBuffer(v))) throw new Error('工资档案含异常二进制字段，已停止恢复。')
        digest.update(JSON.stringify(row, (_,v) => typeof v === 'bigint' ? { integer: String(v) } : v) + '\n')
        insert?.run(...row)
        tableCount++
        count++
      }
      rowCounts[table.name] = tableCount
    }
    return { digest: count ? digest.digest('hex') : '', rowCounts, totalRows: count }
  })()
}

function inspect(db: Database, tables: ArchiveTableSpec[], copy?: Database): string {
  return inspectArchiveTables(db, tables, copy).digest
}

/** 从指定数据库导出独立的档案索引 SQLite 快照（仅含 archive_* 表，带外键与完整性校验）。 */
export function exportArchiveIndexSnapshot(
  sourceDbPath: string,
  targetPath: string,
  expectedDigest?: string
): ArchiveTableInspection {
  const Sqlite = createRequire(import.meta.url)('better-sqlite3') as typeof import('better-sqlite3')
  const tables = loadExpectedArchiveTables()
  mkdirSync(dirname(targetPath), { recursive: true })
  const staging = targetPath + '.partial'
  try {
    const snapshot = new Sqlite(staging)
    let inspected: ArchiveTableInspection
    try {
      // 先复制完整历史，再安装仅约束新写入的版本、撤销及不可变触发器。
      snapshot.pragma('foreign_keys = OFF')
      inspected = snapshot.transaction(() => {
        for (const table of tables) snapshot.exec(table.sql)
        const source = new Sqlite(sourceDbPath, { readonly: true, fileMustExist: true })
        try {
          const result = inspectArchiveTables(source, tables, snapshot)
          if (expectedDigest !== undefined && result.digest !== expectedDigest) {
            throw new Error('工资档案已变化，请重新操作。')
          }
          return result
        } finally {
          source.close()
        }
      })()
      snapshot.transaction(() => {
        ensureArchiveSchema(snapshot)
      })()
      snapshot.pragma('foreign_keys = ON')
      const verify = inspectArchiveTables(snapshot, tables)
      if (
        (snapshot.pragma('foreign_key_check') as unknown[]).length ||
        snapshot.pragma('integrity_check', { simple: true }) !== 'ok' ||
        verify.digest !== inspected.digest
      ) {
        throw new Error('档案索引快照校验失败。')
      }
    } finally {
      snapshot.close()
    }
    renameSync(staging, targetPath)
    return inspected
  } finally {
    rmSync(staging, { force: true })
  }
}

function unreadable(error: unknown): boolean {
  return error instanceof Error && 'code' in error &&
    (error.code === 'SQLITE_CORRUPT' || error.code === 'SQLITE_NOTADB')
}

/** 仅供启动恢复使用。应急模式的 current 必须是原件及 WAL 的工作副本。 */
export function guardArchiveRestore(current: string, candidate: string, folder: string, emergency = false): 'safe' | 'unreadable' {
  const Sqlite = createRequire(import.meta.url)('better-sqlite3') as typeof import('better-sqlite3')
  const open = (file: string) => new Sqlite(file, { readonly: true, fileMustExist: true })
  const tables = loadExpectedArchiveTables()
  if (['-wal','-journal'].some(suffix => existsSync(candidate + suffix))) {
    throw new Error('备份数据库含独立事务文件，无法确认恢复内容，已停止恢复。')
  }
  const incoming = open(candidate)
  let next: string
  try { next = inspect(incoming, tables) } finally { incoming.close() }

  let previous = ''
  if (existsSync(current)) {
    let source: Database | undefined
    try {
      source = open(current)
      previous = inspect(source, tables)
    } catch (error) {
      if (emergency && unreadable(error)) return 'unreadable'
      throw error
    } finally { source?.close() }
  }
  if (previous) {
    mkdirSync(folder, { recursive: true })
    const target = join(folder, '恢复前档案索引-' + randomUUID() + '.archive-index')
    exportArchiveIndexSnapshot(current, target, previous)
  }
  if (previous !== next) {
    throw new Error('备份与本机工资档案不一致，已停止覆盖。请先核对档案索引和原件，当前工资数据未被替换。')
  }
  return 'safe'
}
