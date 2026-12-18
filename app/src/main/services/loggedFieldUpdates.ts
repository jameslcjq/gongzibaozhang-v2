import { all, getDatabase, run } from '../db/connection'
import { quoteIdentifier } from '../db/schema'
import { createOperationBatch, logRecordSnapshots } from './operationLog'
import { getWorksheetByName, tableNameOf } from './worksheetTable'
import { invalidateWorksheetPayrollRuns } from './monthly-payroll/invalidateWorksheetPayrollRuns'
import {
  applyIntegratedComputedFieldsForUpdate,
  isIntegratedComputedWorksheet
} from './monthly-payroll/integratedPayrollRules'
import { withExclusiveBusinessOperation } from './businessOperationGate'
import type { WorksheetMeta, WorksheetRecordValue } from '../../shared/types'

async function recomputeSalaryTotalsInTransaction(
  database: Awaited<ReturnType<typeof getDatabase>>,
  worksheet: WorksheetMeta,
  recordId: number,
  now: string
): Promise<void> {
  if (!isIntegratedComputedWorksheet(worksheet.name) || !Array.isArray(worksheet.fields) || worksheet.fields.length === 0) {
    return
  }
  const computed: Record<string, WorksheetRecordValue> = {}
  await applyIntegratedComputedFieldsForUpdate(database, worksheet, recordId, computed, '补扣工资')
  const computedColumns = Object.keys(computed)
  if (computedColumns.length === 0) return
  database.prepare(
    `UPDATE ${tableNameOf(worksheet)}
        SET ${computedColumns.map((column) => `${quoteIdentifier(column)} = ?`).join(', ')}, "md_updated_at" = ?
      WHERE "id" = ?`
  ).run(...computedColumns.map((column) => computed[column]), now, recordId)
}

/**
 * 带留痕的逐格改写与撤销。调资简表、乡镇补贴核对共用。
 *
 * 写入：操作批次与所有改写在同一个事务里；每行改写前的整行快照和改写后的格子都记进 record_change_logs。
 * 撤销：只恢复"写入后没再被改过"的格子，已被改过的跳过并报告，不覆盖后来的修改。
 */

export type LoggedRowUpdate = {
  worksheetName: string
  row: Record<string, unknown> & { id: number }
  /** 列名 → 新值。 */
  after: Record<string, string | number | null>
}

export function applyLoggedUpdates(input: {
  kind: string
  targetName: string
  reason: string
  meta?: Record<string, unknown>
  updates: LoggedRowUpdate[]
}): Promise<number> {
  return withExclusiveBusinessOperation(input.reason || '写入工资字段变更', () => applyLoggedUpdatesUnlocked(input))
}

async function applyLoggedUpdatesUnlocked(input: {
  kind: string
  targetName: string
  reason: string
  meta?: Record<string, unknown>
  updates: LoggedRowUpdate[]
}): Promise<number> {
  // 没有要改的格子就什么都不记：空批次会让「撤销上次写入」撤了个空。
  if (!input.updates.some((update) => Object.keys(update.after).length)) return 0
  const database = await getDatabase()
  const now = new Date().toISOString()
  await run(database, 'BEGIN TRANSACTION')
  try {
    const batchId = await createOperationBatch(database, {
      kind: input.kind,
      targetType: 'worksheet',
      targetName: input.targetName,
      reason: input.reason,
      meta: { ...input.meta, loggedUndoIdentityVersion: 1 }
    })
    for (const update of input.updates) {
      const columns = Object.keys(update.after)
      if (!columns.length) continue
      const worksheet = getWorksheetByName(update.worksheetName)
      await logRecordSnapshots(database, {
        batchId,
        tableName: update.worksheetName,
        worksheetName: update.worksheetName,
        action: 'update',
        rows: [update.row],
        afterValues: update.after
      })
      await invalidateWorksheetPayrollRuns(database, worksheet, '"id" = ?', [update.row.id])
      // R-GZ-20261014-15：最后一刻仍须匹配读取时的整行，防止异步准备期间发生覆盖。
      const beforeColumns = Object.keys(update.row).filter(column => column !== 'id')
      const result = database.prepare(
        `UPDATE ${tableNameOf(worksheet)}
            SET ${columns.map((column) => `${quoteIdentifier(column)} = ?`).join(', ')}, "md_updated_at" = ?
          WHERE "id" = ?${beforeColumns.map(column => ` AND ${quoteIdentifier(column)} IS ?`).join('')}`
      ).run(...columns.map(column => update.after[column]), now, update.row.id, ...beforeColumns.map(column => update.row[column] ?? null))
      if (Number(result.changes) !== 1) throw new Error('数据已变化，本次写入已取消，请重新预览确认')
      await recomputeSalaryTotalsInTransaction(database, worksheet, update.row.id, now)
    }
    await run(database, 'COMMIT')
    return batchId
  } catch (error) {
    await run(database, 'ROLLBACK').catch(() => undefined)
    throw error
  }
}

export type LoggedRevertResult = {
  batchId: number
  restoredRows: number
  skippedRows: number
  message: string
}

export function revertLatestLoggedUpdates(input: {
  applyKind: string
  revertKind: string
  reason: string
  emptyMessage: string
}): Promise<LoggedRevertResult> {
  return withExclusiveBusinessOperation(input.reason || '撤销工资字段变更', () => revertLatestLoggedUpdatesUnlocked(input))
}

async function revertLatestLoggedUpdatesUnlocked(input: {
  applyKind: string
  revertKind: string
  reason: string
  emptyMessage: string
}): Promise<LoggedRevertResult> {
  const database = await getDatabase()
  const reversals = await all<{ meta_json: string | null }>(
    database,
    'SELECT meta_json FROM operation_batches WHERE kind = ?',
    [input.revertKind]
  )
  const revertedSyncUids = new Set<string>()
  let hasLegacyReversal = false
  for (const reversal of reversals) {
    const source = parseObject(reversal.meta_json ?? '{}').sourceBatchSyncUid
    if (typeof source === 'string' && source.trim()) revertedSyncUids.add(source.trim())
    else hasLegacyReversal = true
  }
  const batches = await all<{ id: number; sync_uid: string | null; meta_json: string | null }>(
    database,
    'SELECT id, sync_uid, meta_json FROM operation_batches WHERE kind = ? ORDER BY id DESC',
    [input.applyKind]
  )
  const batch = batches.find(item => !revertedSyncUids.has(String(item.sync_uid ?? '').trim()))
  if (!batch) throw new Error(input.emptyMessage)
  const sourceBatchSyncUid = String(batch.sync_uid ?? '').trim()
  if (!sourceBatchSyncUid) throw new Error('这批旧操作缺少可靠的批次身份，不能自动撤销，请人工核对')
  // R-GZ-20261013-09：旧 target_name 是另一台的整数 id，不能据此排除或选中本机批次。
  // 新格式写入不可能被旧格式撤销引用，因此旧库仍可正常撤销升级后的新写入。
  if (hasLegacyReversal && parseObject(batch.meta_json ?? '{}').loggedUndoIdentityVersion !== 1) {
    throw new Error('旧撤销记录缺少来源批次的稳定身份，无法确认这批旧写入是否已撤销；已停止自动撤销，请人工核对')
  }
  const logs = await all<{ table_name: string; record_id: number; before_values: string; after_values: string | null }>(
    database,
    `SELECT table_name, record_id, before_values, after_values FROM record_change_logs WHERE batch_id = ? ORDER BY id DESC`,
    [batch.id]
  )
  if (logs.some(log => typeof parseObject(log.before_values).sync_uid !== 'string' || !String(parseObject(log.before_values).sync_uid).trim())) {
    throw new Error('这批旧操作缺少可靠的记录身份，不能按本机行号自动撤销，请人工核对')
  }
  let restored = 0
  let skipped = 0
  const now = new Date().toISOString()
  await run(database, 'BEGIN TRANSACTION')
  try {
    await createOperationBatch(database, {
      kind: input.revertKind,
      targetType: 'operation-batch',
      targetName: String(batch.id),
      reason: input.reason,
      meta: { sourceBatchSyncUid }
    })
    for (const log of logs) {
      const before = parseObject(log.before_values)
      const after = parseObject(log.after_values ?? '{}')
      const table = tableNameOf(getWorksheetByName(log.table_name))
      // R-GZ-20261013-09：同步不会映射日志里的整数行号，必须按快照的稳定身份找人。
      const candidates = await all<Record<string, unknown>>(database, `SELECT * FROM ${table} WHERE sync_uid = ?`, [before.sync_uid])
      const current = candidates.length === 1 ? candidates[0] : undefined
      const columns = Object.keys(after)
      if (!current || !columns.every((column) => String(current[column] ?? '') === String(after[column] ?? ''))) {
        skipped += 1
        continue
      }
      await invalidateWorksheetPayrollRuns(database, getWorksheetByName(log.table_name), '"id" = ?', [current.id])
      const result = database.prepare(
        `UPDATE ${table} SET ${columns.map((column) => `${quoteIdentifier(column)} = ?`).join(', ')}, "md_updated_at" = ?
         WHERE sync_uid = ?${columns.map(column => ` AND ${quoteIdentifier(column)} IS ?`).join('')}`
      ).run(...columns.map(column => before[column] ?? null), now, before.sync_uid, ...columns.map(column => current[column] ?? null))
      if (Number(result.changes) !== 1) throw new Error('撤销期间记录发生变化，本批已取消，请重新核对')
      await recomputeSalaryTotalsInTransaction(database, getWorksheetByName(log.table_name), Number(current.id), now)
      restored += 1
    }
    await run(database, 'COMMIT')
  } catch (error) {
    await run(database, 'ROLLBACK').catch(() => undefined)
    throw error
  }
  return {
    batchId: batch.id,
    restoredRows: restored,
    skippedRows: skipped,
    message: skipped ? `已撤销 ${restored} 行；${skipped} 行写入后又被修改过，未恢复，请人工核对` : `已撤销 ${restored} 行`
  }
}

function parseObject(value: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(value) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}
