// 同步基础表与 sync_uid 列的建立（方案 4.1 / 4.2）。
//
// 全部为**新增**：建同步机制自用的基础表、给同步分类为 'sync' 的表补一个 sync_uid 列
// （可空、不入元数据，故不出现在界面/导出，处理方式同 md_status 等内部列）。不改动任何
// 业务表既有列，不改动业务行为。

import type { DatabaseConnection } from '../../db/connection'
import { all, exec, run } from '../../db/connection'
import { quoteIdentifier } from '../../db/schema'
import { readWorksheetMetadata } from '../../db/metadata'
import { classifySyncTable, isInfraOrInternalTable } from '../../../shared/syncTableRegistry'

async function ensureBaseTables(database: DatabaseConnection): Promise<void> {
  await exec(
    database,
    `
    -- 本节点与已配对节点。node_id 按数据根/实例分配，非按机器。密钥本体在 safeStorage，
    -- 此处仅存引用与元数据。
    CREATE TABLE IF NOT EXISTS sync_nodes (
      node_id TEXT PRIMARY KEY,
      role TEXT NOT NULL,                 -- 'self' | 'peer'
      sync_pair_id TEXT,
      display_name TEXT,
      last_sequence INTEGER NOT NULL DEFAULT 0,  -- 仅 self：已分配到的最大序号
      key_ref TEXT,                       -- safeStorage 中配对密钥的引用键
      paired_at TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    -- 本机产生的可同步业务变更事件日志。sequence 仅在本节点内递增，回滚会留空洞
    -- （voided=1 作废标记用于让对端连续水位越过空洞）。
    CREATE TABLE IF NOT EXISTS sync_change_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      node_id TEXT NOT NULL,
      sequence INTEGER NOT NULL,
      table_name TEXT NOT NULL,
      sync_uid TEXT NOT NULL,
      operation TEXT NOT NULL,            -- 'insert' | 'update' | 'delete'
      base_revision INTEGER NOT NULL DEFAULT 0,
      new_revision INTEGER NOT NULL DEFAULT 0,
      content_hash TEXT NOT NULL DEFAULT '',
      changed_at TEXT NOT NULL,
      payload_json TEXT,
      voided INTEGER NOT NULL DEFAULT 0,
      UNIQUE (node_id, sequence)
    );
    CREATE INDEX IF NOT EXISTS idx_sync_change_log_uid ON sync_change_log (table_name, sync_uid);

    -- 对端已确认接收到的序号：peer 已把 source 节点的变更应用到 cursor 为止。
    CREATE TABLE IF NOT EXISTS sync_peer_cursors (
      peer_node_id TEXT NOT NULL,
      source_node_id TEXT NOT NULL,
      cursor INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (peer_node_id, source_node_id)
    );

    -- 已接收变更的幂等台账：按 change_id 去重，绝不重复入库。
    CREATE TABLE IF NOT EXISTS sync_received_changes (
      change_id TEXT PRIMARY KEY,         -- nodeId#sequence
      source_node_id TEXT NOT NULL,
      sequence INTEGER NOT NULL,
      voided INTEGER NOT NULL DEFAULT 0,
      applied_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_sync_received_source ON sync_received_changes (source_node_id, sequence);

    -- 并发修改冲突台账（方案 5.3.4），阻止静默覆盖，记录人工处理结果。
    CREATE TABLE IF NOT EXISTS sync_conflicts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      table_name TEXT NOT NULL,
      sync_uid TEXT NOT NULL,
      source_node_id TEXT NOT NULL,
      sequence INTEGER NOT NULL,
      base_revision INTEGER,
      local_revision INTEGER,
      incoming_payload_json TEXT,
      local_payload_json TEXT,
      status TEXT NOT NULL DEFAULT 'open', -- 'open' | 'kept-local' | 'took-peer' | 'merged'
      resolved_at TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_sync_conflicts_status ON sync_conflicts (status, created_at DESC);

    -- 运行期捕获抑制标志：应用对端包、补发 sync_uid 和基线导入时置位，避免回声变更。
    CREATE TABLE IF NOT EXISTS sync_runtime_flags (
      key TEXT PRIMARY KEY,
      value TEXT
    );

    -- 本实例的同步状态。配对密钥不在此表，只保存 safeStorage 密文文件的引用。
    CREATE TABLE IF NOT EXISTS sync_local_state (
      key TEXT PRIMARY KEY,
      value TEXT,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    -- 每条同步记录的本机内容版本；业务表不增加 revision 字段，避免污染业务字段和导出。
    CREATE TABLE IF NOT EXISTS sync_record_revisions (
      table_name TEXT NOT NULL,
      sync_uid TEXT NOT NULL,
      revision INTEGER NOT NULL DEFAULT 1,
      content_hash TEXT NOT NULL DEFAULT '',
      deleted INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (table_name, sync_uid)
    );

    -- 接收基线的分块进度；每块独立提交，中断后从 next_chunk 继续。
    CREATE TABLE IF NOT EXISTS sync_baseline_progress (
      sync_pair_id TEXT PRIMARY KEY,
      baseline_id TEXT NOT NULL,
      next_chunk INTEGER NOT NULL DEFAULT 0,
      chunk_count INTEGER NOT NULL,
      backup_path TEXT,
      started_at TEXT DEFAULT CURRENT_TIMESTAMP,
      completed_at TEXT
    );

    -- 日常同步运行摘要，供统一按钮展示最近结果。
    CREATE TABLE IF NOT EXISTS sync_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      started_at TEXT NOT NULL,
      finished_at TEXT,
      status TEXT NOT NULL,
      received_packages INTEGER NOT NULL DEFAULT 0,
      received_changes INTEGER NOT NULL DEFAULT 0,
      sent_packages INTEGER NOT NULL DEFAULT 0,
      sent_changes INTEGER NOT NULL DEFAULT 0,
      conflict_count INTEGER NOT NULL DEFAULT 0,
      failed_packages INTEGER NOT NULL DEFAULT 0,
      message TEXT
    );
    `
  )
}

async function listLiveTables(database: DatabaseConnection): Promise<string[]> {
  const rows = await all<{ name: string }>(
    database,
    `SELECT name FROM sqlite_master WHERE type = 'table'`
  )
  return rows.map((row) => row.name)
}

async function tableHasColumn(
  database: DatabaseConnection,
  table: string,
  column: string
): Promise<boolean> {
  const cols = await all<{ name: string }>(
    database,
    `PRAGMA table_info(${quoteIdentifier(table)})`
  )
  return cols.some((c) => c.name === column)
}

/**
 * 给同步分类为 'sync' 的、当前实际存在的表补 sync_uid 列（可空）与部分唯一索引。
 * 仅新增列，不写值——存量补发（backfill）是独立的一次性迁移，另行触发。
 * @returns 本次新增了 sync_uid 列的表名
 */
export async function ensureSyncUidColumns(database: DatabaseConnection): Promise<string[]> {
  const worksheetTables = new Set(readWorksheetMetadata().map((w) => w.name))
  const live = await listLiveTables(database)
  const added: string[] = []

  for (const table of live) {
    if (isInfraOrInternalTable(table)) continue
    const rule = classifySyncTable(table, worksheetTables)
    if (!rule || rule.syncClass !== 'sync') continue
    if (await tableHasColumn(database, table, 'sync_uid')) continue

    await exec(database, `ALTER TABLE ${quoteIdentifier(table)} ADD COLUMN sync_uid TEXT`)
    const indexName = `uniq_sync_uid_${table}`.replace(/[^a-zA-Z0-9一-鿿_]/g, '_')
    await exec(
      database,
      `CREATE UNIQUE INDEX IF NOT EXISTS ${quoteIdentifier(indexName)}
       ON ${quoteIdentifier(table)} (sync_uid)
       WHERE sync_uid IS NOT NULL`
    )
    added.push(table)
  }
  return added
}

/** 启动入口：建同步基础表 + 给 sync 表补 sync_uid 列。全部为新增，不改业务行为。 */
export async function ensureSyncSchema(
  database: DatabaseConnection
): Promise<{ addedSyncUidTables: string[] }> {
  await ensureBaseTables(database)
  const addedSyncUidTables = await ensureSyncUidColumns(database)
  return { addedSyncUidTables }
}

/** 分配本节点的下一个变更序号（在调用方事务内使用，保证与业务写同事务）。 */
export async function allocateNextSequence(
  database: DatabaseConnection,
  selfNodeId: string
): Promise<number> {
  await run(
    database,
    `UPDATE sync_nodes SET last_sequence = last_sequence + 1, updated_at = ? WHERE node_id = ? AND role = 'self'`,
    [new Date().toISOString(), selfNodeId]
  )
  const row = await all<{ last_sequence: number }>(
    database,
    `SELECT last_sequence FROM sync_nodes WHERE node_id = ? AND role = 'self'`,
    [selfNodeId]
  )
  if (row.length === 0) throw new Error(`本节点未登记：${selfNodeId}`)
  return row[0].last_sequence
}
