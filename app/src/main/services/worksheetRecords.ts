import { all, get, getDatabase, refreshAllPersonnelStatuses, run, runWithLastId } from '../db/connection'
import { readWorksheetMetadata } from '../db/metadata'
import { getWorksheetLocalColumns, quoteIdentifier } from '../db/schema'
import {
  getPersonnelStatusViewCondition,
  isPersonnelStatusSourceWorksheet,
  isPersonnelStatusTargetWorksheet
} from './personnelStatus'
import { readMonthlyPayrollSettings } from './monthly-payroll/monthlyPayrollSettings'
import {
  applyIntegratedComputedFieldsForUpdate,
  applyIntegratedComputedFieldsToRows
} from './monthly-payroll/integratedPayrollRules'
import { createOperationBatch, logRecordSnapshots, logRowsBeforeDelete } from './operationLog'
import type {
  WorksheetMeta,
  WorksheetMutationResult,
  WorksheetRecord,
  WorksheetRecordValue
} from '../../shared/types'
import { getWorksheetById } from './worksheetTable'
import { invalidateWorksheetPayrollRuns } from './monthly-payroll/invalidateWorksheetPayrollRuns'

export async function createRecord(
  worksheetId: string,
  values: Record<string, WorksheetRecordValue>,
  options?: { batchId?: number }
): Promise<WorksheetMutationResult & { recordId: number }> {
  const worksheet = getWorksheetById(worksheetId)
  const tableName = quoteIdentifier(worksheet.name)
  const sanitized = sanitizeValues(worksheet, values)
  const monthlyPayrollSettings = await readMonthlyPayrollSettings()
  applyIntegratedComputedFieldsToRows(worksheet, [sanitized], monthlyPayrollSettings.taxField)

  if (Object.keys(sanitized).length === 0) {
    throw new Error('没有可写入的字段')
  }

  const columns = Object.keys(sanitized)
  const placeholders = columns.map(() => '?').join(', ')
  const sql = `INSERT INTO ${tableName} (${columns.map(quoteIdentifier).join(', ')}, "md_created_at", "md_updated_at") VALUES (${placeholders}, ?, ?)`
  const now = new Date().toISOString()
  const params = [...columns.map((column) => sanitized[column]), now, now]

  const database = await getDatabase()
  let lastId: number
  await run(database, 'BEGIN TRANSACTION')
  try {
    ;({ lastId } = await runWithLastId(database, sql, params))
    if (options?.batchId) {
      await run(database,
        `INSERT INTO import_batch_rows (batch_id, worksheet_name, record_id) VALUES (?, ?, ?)`,
        [options.batchId, worksheet.name, lastId])
    }
    await invalidateWorksheetPayrollRuns(database, worksheet, '"id" = ?', [lastId])
    await run(database, 'COMMIT')
  } catch (error) {
    await run(database, 'ROLLBACK')
    throw error
  }
  await refreshPersonnelStatusesForWorksheet(database, worksheet)

  return {
    worksheetId: worksheet.worksheetId,
    worksheetName: worksheet.name,
    affectedRows: 1,
    recordId: lastId
  }
}

const readOnlyIntegratedComputedFieldNames: Record<string, Set<string>> = {
  在职工资: new Set(['应发工资', '代扣工资', '代扣合计', '实发合计']),
  退休工资: new Set(['应发工资小计', '实发合计']),
  其他工资: new Set(['应发工资小计', '实发合计']),
}

export async function updateRecord(
  worksheetId: string,
  recordId: number,
  values: Record<string, WorksheetRecordValue>
): Promise<WorksheetMutationResult> {
  const worksheet = getWorksheetById(worksheetId)
  const tableName = quoteIdentifier(worksheet.name)
  const sanitized = sanitizeValues(worksheet, values)
  const readOnlyComputed = readOnlyIntegratedComputedFieldNames[worksheet.name]
  if (readOnlyComputed && Object.keys(sanitized).length > 0) {
    const columnToFieldName = new Map(
      getWorksheetLocalColumns(worksheet).map((col) => [col.columnName, col.field.name])
    )
    const hasWritableField = Object.keys(sanitized).some(
      (col) => !readOnlyComputed.has(columnToFieldName.get(col) ?? '')
    )
    if (!hasWritableField) {
      throw new Error('汇总计算列由系统自动计算，不能直接手工修改')
    }
  }
  const database = await getDatabase()
  const monthlyPayrollSettings = await readMonthlyPayrollSettings()
  await applyIntegratedComputedFieldsForUpdate(
    database,
    worksheet,
    recordId,
    sanitized,
    monthlyPayrollSettings.taxField
  )

  if (Object.keys(sanitized).length === 0) {
    throw new Error('没有可更新的字段')
  }

  const columns = Object.keys(sanitized)
  const assignments = columns.map((column) => `${quoteIdentifier(column)} = ?`).join(', ')
  const sql = `UPDATE ${tableName} SET ${assignments}, "md_updated_at" = ? WHERE "id" = ?`
  const params = [...columns.map((column) => sanitized[column]), new Date().toISOString(), recordId]

  await run(database, 'BEGIN TRANSACTION')
  try {
    await invalidateWorksheetPayrollRuns(database, worksheet, '"id" = ?', [recordId])
    await run(database, sql, params)
    await invalidateWorksheetPayrollRuns(database, worksheet, '"id" = ?', [recordId])
    await run(database, 'COMMIT')
  } catch (error) {
    await run(database, 'ROLLBACK')
    throw error
  }
  await refreshPersonnelStatusesForWorksheet(database, worksheet)

  return {
    worksheetId: worksheet.worksheetId,
    worksheetName: worksheet.name,
    affectedRows: 1
  }
}

export async function deleteRecord(
  worksheetId: string,
  recordId: number
): Promise<WorksheetMutationResult> {
  const worksheet = getWorksheetById(worksheetId)
  const tableName = quoteIdentifier(worksheet.name)
  const database = await getDatabase()
  await run(database, 'BEGIN TRANSACTION')
  try {
    const batchId = await createOperationBatch(database, {
      kind: 'worksheet.delete-record',
      targetType: 'worksheet',
      targetName: worksheet.name,
      reason: '手动删除单条记录',
      meta: { worksheetId, recordId }
    })
    await logRowsBeforeDelete(database, {
      batchId,
      tableName: worksheet.name,
      worksheetName: worksheet.name,
      action: 'delete',
      whereSql: '"id" = ?',
      params: [recordId]
    })
    await invalidateWorksheetPayrollRuns(database, worksheet, '"id" = ?', [recordId])
    await run(database, `DELETE FROM ${tableName} WHERE "id" = ?`, [recordId])
    await run(database, 'COMMIT')
  } catch (error) {
    await run(database, 'ROLLBACK')
    throw error
  }
  await refreshPersonnelStatusesForWorksheet(database, worksheet)

  return {
    worksheetId: worksheet.worksheetId,
    worksheetName: worksheet.name,
    affectedRows: 1
  }
}

export async function deleteRecords(
  worksheetId: string,
  recordIds: number[]
): Promise<WorksheetMutationResult> {
  const worksheet = getWorksheetById(worksheetId)
  if (recordIds.length === 0) {
    return { worksheetId: worksheet.worksheetId, worksheetName: worksheet.name, affectedRows: 0 }
  }
  const tableName = quoteIdentifier(worksheet.name)
  const database = await getDatabase()

  await run(database, 'BEGIN TRANSACTION')
  try {
    const placeholders = recordIds.map(() => '?').join(', ')
    const batchId = await createOperationBatch(database, {
      kind: 'worksheet.delete-records',
      targetType: 'worksheet',
      targetName: worksheet.name,
      reason: '手动批量删除记录',
      meta: { worksheetId, recordIds }
    })
    await logRowsBeforeDelete(database, {
      batchId,
      tableName: worksheet.name,
      worksheetName: worksheet.name,
      action: 'delete',
      whereSql: `"id" IN (${placeholders})`,
      params: recordIds
    })
    await invalidateWorksheetPayrollRuns(database, worksheet, `"id" IN (${placeholders})`, recordIds)
    await run(database, `DELETE FROM ${tableName} WHERE "id" IN (${placeholders})`, recordIds)
    await run(
      database,
      `DELETE FROM import_batch_rows WHERE worksheet_name = ? AND record_id IN (${placeholders})`,
      [worksheet.name, ...recordIds]
    )
    await run(database, 'COMMIT')
  } catch (error) {
    await run(database, 'ROLLBACK')
    throw error
  }
  await refreshPersonnelStatusesForWorksheet(database, worksheet)

  return {
    worksheetId: worksheet.worksheetId,
    worksheetName: worksheet.name,
    affectedRows: recordIds.length
  }
}

export async function clearWorksheet(
  worksheetId: string
): Promise<WorksheetMutationResult> {
  const worksheet = getWorksheetById(worksheetId)
  const tableName = quoteIdentifier(worksheet.name)
  const database = await getDatabase()

  const totalRow = await get<{ total: number }>(
    database,
    `SELECT COUNT(*) AS total FROM ${tableName}`
  )
  const total = totalRow?.total ?? 0

  await run(database, 'BEGIN TRANSACTION')
  try {
    const batchId = await createOperationBatch(database, {
      kind: 'worksheet.clear',
      targetType: 'worksheet',
      targetName: worksheet.name,
      reason: '手动清空工作表',
      meta: { worksheetId, total }
    })
    await logRowsBeforeDelete(database, {
      batchId,
      tableName: worksheet.name,
      worksheetName: worksheet.name,
      action: 'clear'
    })
    await invalidateWorksheetPayrollRuns(database, worksheet)
    await run(database, `DELETE FROM ${tableName}`)
    await run(database, `DELETE FROM import_batch_rows WHERE worksheet_name = ?`, [worksheet.name])
    await run(database, 'COMMIT')
  } catch (error) {
    await run(database, 'ROLLBACK')
    throw error
  }
  await refreshPersonnelStatusesForWorksheet(database, worksheet)

  return {
    worksheetId: worksheet.worksheetId,
    worksheetName: worksheet.name,
    affectedRows: total
  }
}

export async function wipeAllWorksheetData(): Promise<{ tables: number; rows: number }> {
  const { withExclusiveBusinessOperation } = await import('./businessOperationGate')
  return withExclusiveBusinessOperation('清空本机业务数据', () => wipeAllWorksheetDataUnlocked())
}

async function wipeAllWorksheetDataUnlocked(): Promise<{ tables: number; rows: number }> {
  const database = await getDatabase()
  const worksheets = readWorksheetMetadata()
  const retainedBaseTables = new Set(['乡镇工作年限对照', '学校对照表'])
  const businessRecordTables = [
    { tableName: 'monthly_payroll_backpay_push_ledger', label: '补发工资推送防重账本' },
    { tableName: 'monthly_payroll_runs', label: '工资报账记录' },
    { tableName: 'monthly_payroll_source_versions', label: '工资报账源文件版本' },
    { tableName: 'monthly_payroll_backpay_push_ledger', label: '补发工资推送防重账本' },
    { tableName: 'monthly_payroll_identity_aliases', label: '工资身份证对应关系' },
    { tableName: 'exchange_packages', label: '工资报账摆渡包记录' },
    { tableName: 'history_salary_records', label: '历史工资明细' },
    { tableName: 'history_salary_periods', label: '历史工资期间' },
    { tableName: 'temporary_payroll_records', label: '校聘工资明细' },
    { tableName: 'temporary_payroll_outputs', label: '校聘工资报账输出' },
    { tableName: 'temporary_payroll_reconciliations', label: '校聘工资核对记录' },
    { tableName: 'temporary_payroll_reconcile_states', label: '校聘工资核对状态' },
    { tableName: 'temporary_payroll_local_files', label: '校聘工资本地文件路径' },
    { tableName: 'temporary_payroll_periods', label: '校聘工资期间' },
    { tableName: 'travel_application_edit', label: '差旅本地编辑记录' }
  ]
  const reimbursementBusinessTables = [
    { tableName: 'reimbursement_source_item', label: '差旅报账明细' },
    { tableName: 'voucher_detail', label: '凭证明细' },
    { tableName: 'comparison', label: '支付凭证对账' },
    { tableName: 'payment_voucher', label: '支付凭证' },
    { tableName: 'invoice', label: '报账发票登记' },
    { tableName: 'payment_voucher', label: '支付凭证' },
    { tableName: 'voucher_detail', label: '凭证明细' },
    { tableName: 'comparison', label: '支付凭证对账' },
    { tableName: 'integration', label: '报账一体化记录' },
    { tableName: 'balance', label: '报账余额表' },
    { tableName: 'bank_account', label: '银行账号' },
    { tableName: 'reimbursement_source_item', label: '差旅报账明细' },
    { tableName: 'reimbursement_batch', label: '报账批次' },
    { tableName: 'pending_files', label: '待处理发票文件' },
    { tableName: 'ocr_result_cache', label: '发票识别缓存' },
    { tableName: 'ocr_quota_log', label: 'OCR 配额日志' },
    { tableName: 'mobile_invoice_captures', label: '手机扫码发票暂存' },
    { tableName: 'integrated_direct_payment_entry', label: '一体化直接支付录入' },
    { tableName: 'integrated_direct_payment_notice', label: '一体化入账通知书' },
    { tableName: 'invoice_attachments', label: '手机扫码附件' },
    { tableName: 'invoice_captures', label: '手机扫码服务记录' },
    { tableName: 'sync_events', label: '手机同步事件' }
  ]
  const syncStateTables = [
    'sync_change_log',
    'sync_peer_cursors',
    'sync_received_changes',
    'sync_conflicts',
    'sync_record_revisions',
    'sync_baseline_progress',
    'sync_runs',
    'sync_local_state'
  ]

  const seenWipeTables = new Set<string>()
  const uniqueRecordTables = (items: Array<{ tableName: string; label: string }>) =>
    items.filter((item) => {
      if (seenWipeTables.has(item.tableName)) return false
      seenWipeTables.add(item.tableName)
      return true
    })
  let totalRows = 0
  let clearedTables = 0
  await run(database, 'BEGIN TRANSACTION')
  try {
    if (await tableExists(database, 'sync_runtime_flags')) {
      await run(
        database,
        `INSERT INTO sync_runtime_flags (key, value) VALUES ('suppress_capture', '1')
         ON CONFLICT(key) DO UPDATE SET value = '1'`
      )
    }
    const batchId = await createOperationBatch(database, {
      kind: 'system.wipe-all',
      targetType: 'system',
      targetName: 'all-worksheet-data',
      reason: '手动一键清空本机全部业务数据并解除原双机同步配对'
    })
    for (const worksheet of worksheets) {
      if (retainedBaseTables.has(worksheet.name)) continue
      const tableName = quoteIdentifier(worksheet.name)
      const totalRow = await get<{ total: number }>(database, `SELECT COUNT(*) AS total FROM ${tableName}`)
      totalRows += totalRow?.total ?? 0
      clearedTables += 1
      await logRowsBeforeDelete(database, { batchId, tableName: worksheet.name, worksheetName: worksheet.name, action: 'wipe' })
      await run(database, `DELETE FROM ${tableName}`)
    }
    for (const table of uniqueRecordTables(businessRecordTables)) {
      if (!(await tableExists(database, table.tableName))) continue
      const totalRow = await get<{ total: number }>(database, `SELECT COUNT(*) AS total FROM ${quoteIdentifier(table.tableName)}`)
      totalRows += totalRow?.total ?? 0
      clearedTables += 1
      await logRowsBeforeDelete(database, { batchId, tableName: table.tableName, action: 'wipe' })
      await run(database, `DELETE FROM ${quoteIdentifier(table.tableName)}`)
    }
    for (const table of uniqueRecordTables(reimbursementBusinessTables)) {
      if (!(await tableExists(database, table.tableName))) continue
      const totalRow = await get<{ total: number }>(database, `SELECT COUNT(*) AS total FROM ${quoteIdentifier(table.tableName)}`)
      totalRows += totalRow?.total ?? 0
      clearedTables += 1
      await logRowsBeforeDelete(database, { batchId, tableName: table.tableName, action: 'wipe' })
      await run(database, `DELETE FROM ${quoteIdentifier(table.tableName)}`)
    }
    if (await tableExists(database, 'app_settings')) {
      const wipedSettings = await all<Record<string, unknown>>(database, "SELECT * FROM app_settings WHERE key IN ('unit', 'unit_code', 'unit_name', 'unit_short') OR key LIKE 'monthly-payroll.salary-import-scope.%' OR key LIKE 'local.month-close-receipt.%'")
      if (wipedSettings.length > 0) await logRecordSnapshots(database, { batchId, tableName: 'app_settings', action: 'wipe', rows: wipedSettings })
      await run(
        database,
        `DELETE FROM app_settings
          WHERE key IN ('unit', 'unit_code', 'unit_name', 'unit_short')
             OR key LIKE 'monthly-payroll.salary-import-scope.%'
             OR key LIKE 'local.month-close-receipt.%'`
      )
    }
    for (const syncTable of syncStateTables) {
      if (await tableExists(database, syncTable)) {
        await run(database, `DELETE FROM ${quoteIdentifier(syncTable)}`)
      }
    }
    if (await tableExists(database, 'sync_nodes')) {
      await run(database, `DELETE FROM sync_nodes WHERE role = 'peer'`)
      await run(
        database,
        `UPDATE sync_nodes
            SET sync_pair_id = NULL, key_ref = NULL, last_sequence = 0, paired_at = NULL, updated_at = ?
          WHERE role = 'self'`,
        [new Date().toISOString()]
      )
    }
    await run(database, `DELETE FROM import_batch_rows`)
    await run(database, `DELETE FROM import_batches`)
    await run(database, `DELETE FROM import_logs`)
    await run(database, `DELETE FROM workflow_runs`)
    await run(database, `DELETE FROM personnel_status_index`)
    await run(database, 'COMMIT')
  } catch (error) {
    await run(database, 'ROLLBACK')
    throw error
  }

  return { tables: clearedTables, rows: totalRows }
}

async function tableExists(
  database: Awaited<ReturnType<typeof getDatabase>>,
  tableName: string
): Promise<boolean> {
  const row = await get<{ name: string }>(
    database,
    `SELECT name FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1`,
    [tableName]
  )
  return Boolean(row)
}

async function refreshPersonnelStatusesForWorksheet(
  database: Awaited<ReturnType<typeof getDatabase>>,
  worksheet: WorksheetMeta
): Promise<void> {
  if (!isPersonnelStatusSourceWorksheet(worksheet.name) && !isPersonnelStatusTargetWorksheet(worksheet)) return
  await refreshAllPersonnelStatuses(database)
}

export async function listRecords(
  worksheetId: string,
  options: {
    limit?: number
    offset?: number
    search?: string
    view?: string
    sortColumn?: string
    sortOrder?: 'asc' | 'desc'
  } = {}
): Promise<{
  worksheetId: string
  worksheetName: string
  total: number
  limit: number
  offset: number
  rows: WorksheetRecord[]
}> {
  const worksheet = getWorksheetById(worksheetId)
  const tableName = quoteIdentifier(worksheet.name)
  const limit = clamp(options.limit ?? 100, 1, 100000)
  const offset = Math.max(0, Math.trunc(options.offset ?? 0))
  const search = (options.search ?? '').trim()
  const view = (options.view ?? '').trim()

  const localColumns = getWorksheetLocalColumns(worksheet).map((column) => column.columnName)
  const params: unknown[] = []
  const conditions: string[] = []

  if (search && localColumns.length > 0) {
    const searchConditions = localColumns
      .map((column) => `${quoteIdentifier(column)} LIKE ?`)
      .join(' OR ')
    conditions.push(`(${searchConditions})`)
    for (let index = 0; index < localColumns.length; index += 1) {
      params.push(`%${search}%`)
    }
  }
  const viewCondition = getViewCondition(worksheet, view)
  if (viewCondition) conditions.push(viewCondition)

  const whereClause = conditions.length > 0 ? ` WHERE ${conditions.join(' AND ')}` : ''

  let orderBy = `ORDER BY "id" DESC`
  const requestedSort = (options.sortColumn ?? '').trim()
  if (requestedSort && localColumns.includes(requestedSort)) {
    const direction = options.sortOrder === 'asc' ? 'ASC' : 'DESC'
    orderBy = `ORDER BY ${quoteIdentifier(requestedSort)} ${direction}, "id" DESC`
  }

  const database = await getDatabase()
  const rows = await all<WorksheetRecord>(
    database,
    `SELECT * FROM ${tableName}${whereClause} ${orderBy} LIMIT ? OFFSET ?`,
    [...params, limit, offset]
  )
  const totalRow = await get<{ total: number }>(
    database,
    `SELECT COUNT(*) AS total FROM ${tableName}${whereClause}`,
    params
  )

  return {
    worksheetId: worksheet.worksheetId,
    worksheetName: worksheet.name,
    total: totalRow?.total ?? 0,
    limit,
    offset,
    rows
  }
}

export function getViewCondition(worksheet: WorksheetMeta, view: string): string {
  const personnelCondition = getPersonnelStatusViewCondition(worksheet, view)
  if (personnelCondition) return personnelCondition

  const integratedBatchCondition = getIntegratedBatchViewCondition(worksheet, view)
  if (integratedBatchCondition) return integratedBatchCondition

  if (worksheet.name !== '\u4e61\u9547\u8865\u8d34' || view !== '\u5f53\u5e74\u5e94\u8c03\u6574') {
    return ''
  }
  const columns = getWorksheetLocalColumns(worksheet)
  const townshipYears = columns.find((column) => column.field.name === '\u4e61\u9547\u5de5\u4f5c\u5e74\u9650')
  const lookup = readWorksheetMetadata().find(
    (item) => item.name === '\u4e61\u9547\u5de5\u4f5c\u5e74\u9650\u5bf9\u7167'
  )
  if (!townshipYears || !lookup) return ''

  const lookupYears = getWorksheetLocalColumns(lookup).find(
    (column) => column.field.name === '\u4e61\u9547\u5de5\u4f5c\u5e74\u9650'
  )
  if (!lookupYears) return ''

  const allowanceTable = quoteIdentifier(worksheet.name)
  const lookupTable = quoteIdentifier(lookup.name)
  const allowanceYears = `${allowanceTable}.${quoteIdentifier(townshipYears.columnName)}`
  const lookupYearsColumn = `${lookupTable}.${quoteIdentifier(lookupYears.columnName)}`

  return `
    EXISTS (
      SELECT 1 FROM ${lookupTable}
      WHERE CAST(${lookupYearsColumn} AS REAL) = CAST(${allowanceYears} AS REAL)
        AND CAST(${lookupYearsColumn} AS REAL) > 1
    )
  `
}

function getIntegratedBatchViewCondition(worksheet: WorksheetMeta, view: string): string {
  if (worksheet.name !== '在职工资') return ''
  if (!view || view === '全部') return ''
  const batchCodeByView: Record<string, string> = {
    '工资(001)': '001',
    '数币(002)': '002'
  }
  const code = batchCodeByView[view]
  if (!code) return ''
  const batchColumn = getWorksheetLocalColumns(worksheet).find(
    (column) => column.field.name === '工资批次编码'
  )
  if (!batchColumn) return ''
  return `${quoteIdentifier(batchColumn.columnName)} = '${code}'`
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.trunc(value)))
}

function sanitizeValues(
  worksheet: WorksheetMeta,
  values: Record<string, WorksheetRecordValue>
): Record<string, WorksheetRecordValue> {
  const allowed = new Set(getWorksheetLocalColumns(worksheet).map((column) => column.columnName))
  const result: Record<string, WorksheetRecordValue> = {}
  for (const [key, value] of Object.entries(values)) {
    if (!allowed.has(key)) continue
    if (value === undefined) continue
    result[key] = value === '' ? null : value
  }
  return result
}

function hasOwn(values: Record<string, WorksheetRecordValue>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(values, key)
}
