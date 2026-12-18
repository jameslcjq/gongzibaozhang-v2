import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import type { DatabaseConnection as Database } from '../db/connection'
import { quoteIdentifier } from '../db/schema'
import { all, get, getDatabase, refreshAllPersonnelStatuses, run, runWithLastId } from '../db/connection'
import type { RecycleBinBatch, RecycleBinRestoreResult } from '../../shared/types'
import { invalidateWorksheetPayrollRuns } from './monthly-payroll/invalidateWorksheetPayrollRuns'
import { getWorksheetByName } from './worksheetTable'
import { resolveCurrentSalaryPeriod } from './localSalaryCycle'
import { formatSalaryPeriod, isSameSalaryPeriod, type SalaryPeriod } from '../../shared/salaryPeriod'

const salaryWorksheetNames = new Set(['在职工资', '退休工资', '其他工资'])
const RESTORE_ORIGIN_KEY = 'local.recycle-origin'

async function readRestoreOrigin(database: Database, create = false): Promise<string | undefined> {
  const existing = await get<{ value: string }>(database, 'SELECT value FROM app_settings WHERE key = ?', [RESTORE_ORIGIN_KEY])
  if (existing?.value) return existing.value
  if (!create) return undefined
  const origin = randomUUID()
  await run(database, 'INSERT INTO app_settings(key,value) VALUES (?,?)', [RESTORE_ORIGIN_KEY, origin])
  return origin
}
export type OperationBatchInput = {
  kind: string
  targetType?: string
  targetName?: string
  reason?: string
  meta?: Record<string, unknown>
}

export async function createOperationBatch(
  database: Database,
  input: OperationBatchInput
): Promise<number> {
  const { lastId } = await runWithLastId(
    database,
    `INSERT INTO operation_batches (kind, target_type, target_name, reason, meta_json)
     VALUES (?, ?, ?, ?, ?)`,
    [
      input.kind,
      input.targetType ?? null,
      input.targetName ?? null,
      input.reason ?? null,
      input.meta ? JSON.stringify(input.meta) : null
    ]
  )
  return lastId
}

export async function logRecordSnapshots(
  database: Database,
  input: {
    batchId: number
    tableName: string
    worksheetName?: string
    action:
      | 'insert'
      | 'delete'
      | 'clear'
      | 'wipe'
      | 'update'
      | 'archive'
      | 'cancel-archive'
      | 'restore'
      | 'period-advance'
      | 'period-restore'
    rows: Array<Record<string, unknown>>
    afterValues?: Record<string, unknown> | null
  }
): Promise<void> {
  if (input.rows.length && ['delete', 'clear', 'wipe'].includes(input.action)) {
    const batch = await get<{ meta_json: string | null }>(database, 'SELECT meta_json FROM operation_batches WHERE id = ?', [input.batchId])
    if (!batch) throw new Error('删除操作缺少留痕批次，已停止')
    const meta = parseObject(batch.meta_json)
    meta.restoreOrigin = await readRestoreOrigin(database, true)
    await run(database, 'UPDATE operation_batches SET meta_json = ? WHERE id = ?', [JSON.stringify(meta), input.batchId])
  }
  for (const row of input.rows) {
    await run(
      database,
      `INSERT INTO record_change_logs
        (batch_id, table_name, worksheet_name, record_id, action, before_values, after_values)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        input.batchId,
        input.tableName,
        input.worksheetName ?? null,
        Number(row.id ?? 0) || null,
        input.action,
        JSON.stringify(row),
        input.afterValues ? JSON.stringify(input.afterValues) : null
      ]
    )
  }
}

export async function logRowsBeforeDelete(
  database: Database,
  input: {
    batchId: number
    tableName: string
    worksheetName?: string
    action: 'delete' | 'clear' | 'wipe'
    whereSql?: string
    params?: unknown[]
  }
): Promise<number> {
  const where = input.whereSql ? ` WHERE ${input.whereSql}` : ''
  const rows = await all<Record<string, unknown>>(
    database,
    `SELECT * FROM ${quoteIdentifier(input.tableName)}${where}`,
    input.params ?? []
  )
  await logRecordSnapshots(database, {
    batchId: input.batchId,
    tableName: input.tableName,
    worksheetName: input.worksheetName,
    action: input.action,
    rows
  })
  return rows.length
}

export async function logFileOperation(
  database: Database,
  input: {
    batchId: number
    action: string
    filePath: string
    targetPath?: string
    snapshotPath?: string
    fileLabel?: string
    error?: unknown
  }
): Promise<void> {
  const snapshot = await safeFileSnapshot(input.snapshotPath ?? input.filePath)
  await run(
    database,
    `INSERT INTO file_operation_logs
      (batch_id, action, file_path, target_path, file_label, existed, file_size, sha256, error)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      input.batchId,
      input.action,
      input.filePath,
      input.targetPath ?? null,
      input.fileLabel ?? null,
      snapshot.existed ? 1 : 0,
      snapshot.size ?? null,
      snapshot.sha256 ?? null,
      input.error ? String(input.error instanceof Error ? input.error.message : input.error) : snapshot.error ?? null
    ]
  )
}

export async function listRecycleBinBatches(limit = 100): Promise<RecycleBinBatch[]> {
  const database = await getDatabase()
  const safeLimit = normalizeLimit(limit, 500)
  const rows = await all<{
    id: number
    kind: string
    targetType: string | null
    targetName: string | null
    reason: string | null
    recordCount: number
    createdAt: string
  }>(
    database,
    `SELECT b.id,
            b.kind,
            b.target_type AS targetType,
            b.target_name AS targetName,
            b.reason,
            COUNT(l.id) AS recordCount,
            b.created_at AS createdAt
       FROM operation_batches b
       JOIN record_change_logs l ON l.batch_id = b.id
      WHERE l.action IN ('delete', 'clear', 'wipe')
        AND l.before_values IS NOT NULL
      GROUP BY b.id
      ORDER BY b.created_at DESC, b.id DESC
      LIMIT ?`,
    [safeLimit]
  )
  return rows.map((row) => ({
    id: Number(row.id),
    kind: String(row.kind ?? ''),
    targetType: row.targetType ?? null,
    targetName: row.targetName ?? null,
    reason: row.reason ?? null,
    recordCount: Number(row.recordCount ?? 0),
    createdAt: String(row.createdAt ?? '')
  }))
}

export async function restoreRecycleBinBatch(batchId: number): Promise<RecycleBinRestoreResult> {
  const database = await getDatabase()
  const records = await all<RecycleBinRecordRow>(
    database,
    `SELECT id,
            batch_id,
            table_name,
            worksheet_name,
            record_id,
            action,
            before_values,
            created_at
       FROM record_change_logs
      WHERE batch_id = ?
        AND action IN ('delete', 'clear', 'wipe')
        AND before_values IS NOT NULL
      ORDER BY table_name ASC, id ASC`,
    [batchId]
  )

  if (records.length === 0) {
    return {
      batchId,
      restoredRows: 0,
      skippedRows: 0,
      conflictRows: 0,
      failedRows: 0,
      messages: ['该批次没有可恢复的删除快照']
    }
  }

  const batch = await get<{ meta_json: string | null }>(database, 'SELECT meta_json FROM operation_batches WHERE id = ?', [batchId])
  const origin = batch && parseObject(batch.meta_json).restoreOrigin
  if (typeof origin !== 'string' || !origin || origin !== await readRestoreOrigin(database)) {
    throw new Error('请在执行删除的原实例恢复；旧批次缺少可靠的原实例标记，不能自动恢复，请保留快照交由维护核对')
  }
  const result: RecycleBinRestoreResult = {
    batchId,
    restoredRows: 0,
    skippedRows: 0,
    conflictRows: 0,
    failedRows: 0,
    messages: []
  }

  await assertSalarySnapshotsMatchCurrentPeriod(records)
  const orderedRecords = await sortRecordsParentTableFirst(database, records)

  await run(database, 'BEGIN TRANSACTION')
  try {
    const restoreBatchId = await createOperationBatch(database, {
      kind: 'recycle-bin.restore-batch',
      targetType: 'operation-batch',
      targetName: String(batchId),
      reason: '从回收站恢复删除记录',
      meta: { sourceBatchId: batchId }
    })

    for (const row of orderedRecords) {
      const status = await restoreRecordSnapshot(database, restoreBatchId, row)
      if (status.kind === 'restored') {
        result.restoredRows += 1
        const candidateName = row.worksheet_name || row.table_name
        if (candidateName && salaryWorksheetNames.has(candidateName) && row.record_id !== null) {
          let targetWorksheet: ReturnType<typeof getWorksheetByName> | null = null
          try {
            targetWorksheet = getWorksheetByName(candidateName)
          } catch {
            targetWorksheet = null
          }
          if (targetWorksheet) {
            await invalidateWorksheetPayrollRuns(
              database,
              targetWorksheet,
              '"id" = ?',
              [row.record_id]
            )
          }
        }
      }
      if (status.kind === 'skipped') result.skippedRows += 1
      if (status.kind === 'conflict') result.conflictRows += 1
      if (status.kind === 'failed') result.failedRows += 1
      if (status.message && result.messages.length < 12) result.messages.push(status.message)
    }

    await run(database, 'COMMIT')
  } catch (error) {
    await run(database, 'ROLLBACK')
    throw error
  }

  if (result.restoredRows > 0) {
    await refreshAllPersonnelStatuses(database)
  }

  if (result.messages.length === 0) {
    result.messages.push(`已恢复 ${result.restoredRows} 行`)
  }
  return result
}

export async function assertSalarySnapshotsMatchCurrentPeriod(
  records: ReadonlyArray<Pick<RecycleBinRecordRow, 'batch_id' | 'table_name' | 'worksheet_name' | 'before_values'>>
): Promise<void> {
  const salaryRecords = records.filter((row) =>
    salaryWorksheetNames.has(String(row.worksheet_name ?? row.table_name))
  )
  if (salaryRecords.length === 0) return

  const snapshotPeriods = new Map<string, SalaryPeriod>()
  for (const row of salaryRecords) {
    const values = parseObject(row.before_values)
    const year = Number(String(values['业务年度'] ?? values['年度'] ?? '').trim())
    const month = Number(String(values['月份'] ?? '').trim())
    if (!Number.isInteger(year) || year < 1 || !Number.isInteger(month) || month < 1 || month > 12) {
      throw new Error(`回收站批次 ${row.batch_id} 的工资快照缺少有效业务期间，不能恢复。`)
    }
    snapshotPeriods.set(`${year}-${month}`, { year, month })
  }
  if (snapshotPeriods.size !== 1) {
    throw new Error('回收站批次包含多个工资月份，不能恢复到三张工资表。')
  }

  let currentPeriod: SalaryPeriod
  try {
    currentPeriod = await resolveCurrentSalaryPeriod()
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (message.includes('三张工资表里没有数据')) return
    throw error
  }
  const snapshotPeriod = Array.from(snapshotPeriods.values())[0]
  if (!isSameSalaryPeriod(snapshotPeriod, currentPeriod)) {
    throw new Error(
      `回收站工资快照是 ${formatSalaryPeriod(snapshotPeriod)}，当前三张工资表是 ${formatSalaryPeriod(currentPeriod)}，不能跨月恢复。请恢复对应月份的月结状态后再操作。`
    )
  }
}

type RecycleBinRecordRow = {
  id: number
  batch_id: number
  table_name: string
  worksheet_name: string | null
  record_id: number | null
  action: string
  before_values: string | null
  after_values?: string | null
  created_at: string
}

type TableInfoRow = {
  name: string
  pk: number
}

type RestoreStatus =
  | { kind: 'restored'; message?: string }
  | { kind: 'skipped'; message?: string }
  | { kind: 'conflict'; message?: string }
  | { kind: 'failed'; message?: string }

async function restoreRecordSnapshot(
  database: Database,
  restoreBatchId: number,
  row: RecycleBinRecordRow
): Promise<RestoreStatus> {
  const beforeValues = parseObject(row.before_values)
  if (Object.keys(beforeValues).length === 0) {
    return { kind: 'skipped', message: `日志 ${row.id} 没有可恢复的数据` }
  }

  const tableColumns = await readTableColumns(database, row.table_name)
  if (tableColumns.length === 0) {
    return { kind: 'skipped', message: `表 ${row.table_name} 不存在，已跳过` }
  }

  const columnNames = tableColumns.map((column) => column.name)
  const hasIdColumn = columnNames.includes('id')
  const values: Record<string, unknown> = { ...beforeValues }
  const originalId = hasOwn(values, 'id') ? values.id : row.record_id

  if (hasIdColumn && originalId !== null && originalId !== undefined && originalId !== '') {
    const existing = await get<{ id: number }>(
      database,
      `SELECT "id" FROM ${quoteIdentifier(row.table_name)} WHERE "id" = ? LIMIT 1`,
      [originalId]
    )
    if (existing) {
      return {
        kind: 'conflict',
        message: `${row.table_name} 原记录 ${originalId} 已存在，未覆盖`
      }
    }
    values.id = originalId
  }

  const insertColumns = columnNames.filter((column) => hasOwn(values, column))
  if (insertColumns.length === 0) {
    return { kind: 'skipped', message: `日志 ${row.id} 没有匹配当前表结构的字段` }
  }

  const placeholders = insertColumns.map(() => '?').join(', ')
  const sql = `INSERT INTO ${quoteIdentifier(row.table_name)}
    (${insertColumns.map(quoteIdentifier).join(', ')})
    VALUES (${placeholders})`
  const params = insertColumns.map((column) => values[column])

  try {
    await run(database, sql, params)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (isSqliteConstraintError(message)) {
      return {
        kind: 'conflict',
        message: `${row.table_name} 原记录 ${originalId ?? row.record_id ?? row.id} 触发唯一约束，未恢复`
      }
    }
    return {
      kind: 'failed',
      message: `${row.table_name} 日志 ${row.id} 恢复失败：${message}`
    }
  }

  await run(
    database,
    `INSERT INTO record_change_logs
      (batch_id, table_name, worksheet_name, record_id, action, before_values, after_values)
     VALUES (?, ?, ?, ?, 'restore', ?, ?)`,
    [
      restoreBatchId,
      row.table_name,
      row.worksheet_name ?? null,
      Number(values.id ?? row.record_id ?? 0) || null,
      null,
      JSON.stringify({ sourceChangeLogId: row.id, sourceBatchId: row.batch_id, values })
    ]
  )

  return { kind: 'restored' }
}

async function readTableColumns(database: Database, tableName: string): Promise<TableInfoRow[]> {
  try {
    return await all<TableInfoRow>(database, `PRAGMA table_info(${quoteIdentifier(tableName)})`)
  } catch {
    return []
  }
}

function parseObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'string') return {}
  try {
    const parsed = JSON.parse(value)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : {}
  } catch {
    return {}
  }
}

function normalizeLimit(value: number, max: number): number {
  const next = Math.trunc(Number(value))
  if (!Number.isFinite(next) || next <= 0) return Math.min(100, max)
  return Math.min(next, max)
}

function hasOwn(source: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(source, key)
}

async function sortRecordsParentTableFirst(
  database: Database,
  records: RecycleBinRecordRow[]
): Promise<RecycleBinRecordRow[]> {
  const tableNames = Array.from(new Set(records.map((row) => row.table_name)))
  const parentsByTable = new Map<string, string[]>()
  for (const tableName of tableNames) {
    try {
      const fks = await all<{ table: string }>(database, `PRAGMA foreign_key_list(${quoteIdentifier(tableName)})`)
      parentsByTable.set(
        tableName,
        Array.from(new Set(fks.map((fk) => String(fk.table || '').trim()).filter((t) => t && t !== tableName)))
      )
    } catch {
      parentsByTable.set(tableName, [])
    }
  }
  const depthMemo = new Map<string, number>()
  const visiting = new Set<string>()
  const depthOf = (tableName: string): number => {
    if (depthMemo.has(tableName)) return depthMemo.get(tableName)!
    if (visiting.has(tableName)) return 0
    visiting.add(tableName)
    let depth = 0
    for (const parent of parentsByTable.get(tableName) ?? []) {
      depth = Math.max(depth, depthOf(parent) + 1)
    }
    visiting.delete(tableName)
    depthMemo.set(tableName, depth)
    return depth
  }
  for (const tableName of tableNames) depthOf(tableName)
  return [...records].sort((left, right) => {
    const diff = (depthMemo.get(left.table_name) ?? 0) - (depthMemo.get(right.table_name) ?? 0)
    if (diff !== 0) return diff
    if (left.table_name !== right.table_name) return left.table_name.localeCompare(right.table_name)
    return left.id - right.id
  })
}

function isSqliteConstraintError(message: string): boolean {
  if (/FOREIGN KEY constraint/i.test(message)) return false
  return /SQLITE_CONSTRAINT_UNIQUE|SQLITE_CONSTRAINT_PRIMARYKEY|UNIQUE constraint|PRIMARY KEY/i.test(message)
}

async function safeFileSnapshot(
  filePath: string
): Promise<{ existed: boolean; size?: number; sha256?: string; error?: string }> {
  try {
    const info = await stat(filePath)
    if (!info.isFile()) return { existed: true, size: info.size, error: 'not-a-file' }
    return {
      existed: true,
      size: info.size,
      sha256: await hashFile(filePath)
    }
  } catch (error) {
    return {
      existed: false,
      error: error instanceof Error ? error.message : String(error)
    }
  }
}

function hashFile(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256')
    const stream = createReadStream(filePath)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('error', reject)
    stream.on('end', () => resolve(hash.digest('hex')))
  })
}
