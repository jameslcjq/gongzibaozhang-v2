// 同步表登记的 DB 落地（方案阶段 A / 4.1）。
//
// 启动时：①建立 sync_table_registry 表；②按代码登记规则播种/刷新；③校验数据库中
// 实际存在的表全部已登记分类。生产启动必须使用严格模式：新增业务表未登记时直接阻断，
// 防止某一端悄悄漏同步。非严格模式只保留给只读诊断界面。
//
// 分类规则来源见 src/shared/syncTableRegistry.ts。这里只负责与数据库交互。

import type { DatabaseConnection } from '../../db/connection'
import { all, exec, run } from '../../db/connection'
import { readWorksheetMetadata } from '../../db/metadata'
import {
  classifySyncTable,
  findUnclassifiedTables,
  isInfraOrInternalTable,
  listStaticSyncTableRules,
  type SyncClass
} from '../../../shared/syncTableRegistry'

export interface SyncRegistryCheckResult {
  /** 数据库中实际存在的业务/系统/报账表（已排除基础设施与内部表）。 */
  liveTables: string[]
  /** 未登记分类的表；为空表示登记完整。 */
  unclassified: string[]
  /** 各分类计数。 */
  counts: Record<SyncClass, number>
}

export interface SyncableTableRegistration {
  tableName: string
  hasFilePathColumns: boolean
  keyWhitelistSplit: boolean
}

async function ensureRegistryTable(database: DatabaseConnection): Promise<void> {
  await exec(
    database,
    `CREATE TABLE IF NOT EXISTS sync_table_registry (
      table_name TEXT PRIMARY KEY,
      sync_class TEXT NOT NULL,
      needs_review INTEGER NOT NULL DEFAULT 0,
      has_file_path_columns INTEGER NOT NULL DEFAULT 0,
      deprecated INTEGER NOT NULL DEFAULT 0,
      key_whitelist_split INTEGER NOT NULL DEFAULT 0,
      note TEXT,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    )`
  )
}

async function listLiveTableNames(database: DatabaseConnection): Promise<string[]> {
  const rows = await all<{ name: string }>(
    database,
    `SELECT name FROM sqlite_master WHERE type = 'table'`
  )
  return rows.map((row) => row.name)
}

function worksheetTableNameSet(): Set<string> {
  return new Set(readWorksheetMetadata().map((worksheet) => worksheet.name))
}

/**
 * 播种/刷新登记表：把代码中的静态规则与"当前存在的工作表业务表"一并写入
 * sync_table_registry，便于查询与界面展示。重复运行为幂等 upsert。
 */
async function seedRegistry(database: DatabaseConnection): Promise<void> {
  const worksheetTables = worksheetTableNameSet()
  const now = new Date().toISOString()

  const upsert = async (rule: {
    table: string
    syncClass: SyncClass
    note: string
    needsReview?: boolean
    hasFilePathColumns?: boolean
    deprecated?: boolean
    keyWhitelistSplit?: boolean
  }): Promise<void> => {
    await run(
      database,
      `INSERT INTO sync_table_registry
         (table_name, sync_class, needs_review, has_file_path_columns, deprecated, key_whitelist_split, note, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(table_name) DO UPDATE SET
         sync_class = excluded.sync_class,
         needs_review = excluded.needs_review,
         has_file_path_columns = excluded.has_file_path_columns,
         deprecated = excluded.deprecated,
         key_whitelist_split = excluded.key_whitelist_split,
         note = excluded.note,
         updated_at = excluded.updated_at`,
      [
        rule.table,
        rule.syncClass,
        rule.needsReview ? 1 : 0,
        rule.hasFilePathColumns ? 1 : 0,
        rule.deprecated ? 1 : 0,
        rule.keyWhitelistSplit ? 1 : 0,
        rule.note,
        now
      ]
    )
  }

  await run(database, 'BEGIN TRANSACTION')
  try {
    for (const rule of listStaticSyncTableRules()) {
      await upsert(rule)
    }
    for (const table of worksheetTables) {
      const rule = classifySyncTable(table, worksheetTables)
      if (rule) await upsert(rule)
    }
    await run(database, 'COMMIT')
  } catch (error) {
    await run(database, 'ROLLBACK').catch(() => undefined)
    throw error
  }
}

async function computeCheckResult(database: DatabaseConnection): Promise<SyncRegistryCheckResult> {
  const worksheetTables = worksheetTableNameSet()
  const liveAll = await listLiveTableNames(database)
  const liveTables = liveAll.filter((table) => !isInfraOrInternalTable(table))
  const unclassified = findUnclassifiedTables(liveAll, worksheetTables)

  const counts: Record<SyncClass, number> = { sync: 0, local: 0, derived: 0 }
  for (const table of liveTables) {
    const rule = classifySyncTable(table, worksheetTables)
    if (rule) counts[rule.syncClass] += 1
  }
  return { liveTables, unclassified, counts }
}

/**
 * 启动入口：建表 → 播种 → 校验。非严格模式下即使存在未登记表也返回结果、不抛错，
 * 但会 console.error 大声告警；严格模式下未登记即抛错。
 */
export async function ensureSyncTableRegistry(
  database: DatabaseConnection,
  options: { strict?: boolean } = {}
): Promise<SyncRegistryCheckResult> {
  await ensureRegistryTable(database)
  await seedRegistry(database)
  const result = await computeCheckResult(database)

  if (result.unclassified.length > 0) {
    const message = `[sync] 发现 ${result.unclassified.length} 张未登记同步分类的表：${result.unclassified.join('、')}。请在 src/shared/syncTableRegistry.ts 中登记分类（同步/本地/派生）。`
    if (options.strict) throw new Error(message)
    console.error(message)
  }
  return result
}

/** 供界面/设置读取当前登记表内容。 */
export async function listSyncTableRegistry(
  database: DatabaseConnection
): Promise<
  Array<{
    tableName: string
    syncClass: SyncClass
    needsReview: boolean
    hasFilePathColumns: boolean
    deprecated: boolean
    keyWhitelistSplit: boolean
    note: string
  }>
> {
  const rows = await all<{
    table_name: string
    sync_class: SyncClass
    needs_review: number
    has_file_path_columns: number
    deprecated: number
    key_whitelist_split: number
    note: string | null
  }>(
    database,
    `SELECT table_name, sync_class, needs_review, has_file_path_columns, deprecated, key_whitelist_split, note
     FROM sync_table_registry
     ORDER BY sync_class, table_name`
  )
  return rows.map((row) => ({
    tableName: row.table_name,
    syncClass: row.sync_class,
    needsReview: row.needs_review === 1,
    hasFilePathColumns: row.has_file_path_columns === 1,
    deprecated: row.deprecated === 1,
    keyWhitelistSplit: row.key_whitelist_split === 1,
    note: row.note ?? ''
  }))
}

export async function listSyncableTableRegistrations(
  database: DatabaseConnection
): Promise<SyncableTableRegistration[]> {
  const rows = await all<{
    table_name: string
    has_file_path_columns: number
    key_whitelist_split: number
  }>(
    database,
    `SELECT registry.table_name,
            registry.has_file_path_columns,
            registry.key_whitelist_split
     FROM sync_table_registry AS registry
     INNER JOIN sqlite_master AS live
       ON live.type = 'table' AND live.name = registry.table_name
     WHERE registry.sync_class = 'sync' AND registry.deprecated = 0
     ORDER BY registry.table_name`
  )
  return rows.map((row) => ({
    tableName: row.table_name,
    hasFilePathColumns: row.has_file_path_columns === 1,
    keyWhitelistSplit: row.key_whitelist_split === 1
  }))
}
