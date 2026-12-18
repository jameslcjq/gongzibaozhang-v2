import { all, getDatabase, run } from '../../db/connection'
import { getWorksheetLocalColumns, quoteIdentifier } from '../../db/schema'
import type { MonthlyPayrollWorksheetPeriodAdvance } from '../../../shared/types'
import { assertTemporaryMonthCloseCanReverse } from '../temporary-payroll/temporaryPayrollMonthClose'
import { logRecordSnapshots } from '../operationLog'
import { getWorksheetByName } from '../worksheetTable'
import { applyTaxAndRecomputeIntegratedActive, recomputeIntegratedOtherLikeWorksheet } from './integratedPayroll'
import { normalizeMonthlyPayrollTaxField } from './monthlyPayrollSettings'
import {
  decideMonthCloseWorksheetState,
  nextPayrollPeriod,
  toPayrollPeriod,
  type MonthCloseWorksheetPeriodState
} from './payrollPeriod'
import { latestArchiveOperationBatch } from './monthCloseArchiveFiles'
import { parseJsonObject } from './runRowMapper'
import { text } from './monthlyPayrollUtils'


export const monthCloseAdjustmentWorksheetNames = ['在职工资', '退休工资', '其他工资'] as const

export const monthCloseAdjustmentFieldNames = ['补发工资', '补扣工资'] as const


export async function advanceMonthCloseWorksheetPeriods(
  database: Awaited<ReturnType<typeof getDatabase>>,
  batchId: number,
  from: { year: number; month: number }
): Promise<MonthlyPayrollWorksheetPeriodAdvance> {
  const to = nextPayrollPeriod(from)
  const worksheetRows: MonthlyPayrollWorksheetPeriodAdvance['worksheetRows'] = []
  const updatedAt = new Date().toISOString()
  const snapshots: Array<{ worksheetName: (typeof monthCloseAdjustmentWorksheetNames)[number]; tableName: string; rows: Record<string, unknown>[] }> = []

  await run(database, 'SAVEPOINT advance_periods')
  try {
    for (const worksheetName of monthCloseAdjustmentWorksheetNames) {
      const target = resolveMonthClosePeriodTarget(worksheetName)
      if (!target) {
        worksheetRows.push({ worksheetName, rowCount: 0 })
        continue
      }

      const rows = await all<Record<string, unknown>>(database, `SELECT * FROM ${target.tableName}`)
      const rowsToAdvance = rows.filter((row) => {
        const period = toPayrollPeriod(row[target.yearColumn], row[target.monthColumn])
        return period?.year === from.year && period.month === from.month
      })

      if (rowsToAdvance.length > 0) {
        snapshots.push({ worksheetName, tableName: target.tableName, rows: rowsToAdvance })
        for (const row of rowsToAdvance) {
          const rowId = Number(row.id)
          if (!Number.isFinite(rowId)) continue
          await run(
            database,
            `UPDATE ${target.tableName}
                SET ${quoteIdentifier(target.yearColumn)} = ?,
                    ${quoteIdentifier(target.monthColumn)} = ?,
                    "md_updated_at" = ?
              WHERE "id" = ?`,
            [String(to.year), String(to.month), updatedAt, rowId]
          )
        }
      }
      worksheetRows.push({ worksheetName, rowCount: rowsToAdvance.length })
    }
    // 补扣已清零，必须先进入下月，避免重算仍套用源月的保险补缴分类。
    await recomputeMonthlyPayrollWorksheetsAfterAdjustmentChange()
    // 反月结比较的是下月最终金额，推进留痕必须包含重算后的值。
    for (const snapshot of snapshots) {
      const currentRows = await all<Record<string, unknown>>(database, `SELECT * FROM ${snapshot.tableName}`)
      const currentById = new Map(currentRows.map(row => [Number(row.id), row]))
      for (const before of snapshot.rows) {
        const after = currentById.get(Number(before.id))
        if (!after) throw new Error('月结重算后工资记录缺失，已停止推进')
        await logRecordSnapshots(database, {
          batchId, tableName: snapshot.worksheetName, worksheetName: snapshot.worksheetName,
          action: 'period-advance', rows: [before], afterValues: after
        })
      }
    }
    await run(database, 'RELEASE SAVEPOINT advance_periods')
  } catch (error) {
    await run(database, 'ROLLBACK TO SAVEPOINT advance_periods').catch(() => undefined)
    await run(database, 'RELEASE SAVEPOINT advance_periods').catch(() => undefined)
    throw error
  }

  return { from, to, worksheetRows }
}


export type InspectedMonthCloseWorksheetPeriod = Omit<MonthCloseWorksheetPeriodState, 'worksheetName'> & {
  worksheetName: (typeof monthCloseAdjustmentWorksheetNames)[number]
  periodSummary: string
}


export async function inspectMonthCloseWorksheetPeriods(
  database: Awaited<ReturnType<typeof getDatabase>>,
  from: { year: number; month: number }
): Promise<InspectedMonthCloseWorksheetPeriod[]> {
  const to = nextPayrollPeriod(from)
  const inspected: InspectedMonthCloseWorksheetPeriod[] = []

  for (const worksheetName of monthCloseAdjustmentWorksheetNames) {
    const target = resolveMonthClosePeriodTarget(worksheetName)
    if (!target) {
      throw new Error(`${worksheetName} 缺少业务年度或月份，不能执行本地主本月结。`)
    }
    const rows = await all<Record<string, unknown>>(database, `SELECT * FROM ${target.tableName}`)
    let fromRows = 0
    let toRows = 0
    const periodCounts = new Map<string, number>()
    for (const row of rows) {
      const period = toPayrollPeriod(row[target.yearColumn], row[target.monthColumn])
      if (period?.year === from.year && period.month === from.month) fromRows += 1
      if (period?.year === to.year && period.month === to.month) toRows += 1
      const label = period ? `${period.year}年${period.month}月` : '月份为空或无效'
      periodCounts.set(label, (periodCounts.get(label) ?? 0) + 1)
    }
    inspected.push({
      worksheetName,
      totalRows: rows.length,
      fromRows,
      toRows,
      periodSummary:
        rows.length === 0
          ? '无数据'
          : Array.from(periodCounts.entries())
              .map(([label, count]) => `${label}${count}行`)
              .join('、')
    })
  }
  return inspected
}


export function assertMonthCloseWorksheetState(
  state: InspectedMonthCloseWorksheetPeriod[],
  from: { year: number; month: number }
): ReturnType<typeof decideMonthCloseWorksheetState> {
  const decision = decideMonthCloseWorksheetState(state)
  if (decision !== 'mixed') return decision
  const detail = state.map((item) => `${item.worksheetName}：${item.periodSummary}`).join('；')
  throw new Error(
    `三张工资表的月份与本次月结不一致，不能继续。当前为：${detail}；` +
      `本次应处理 ${from.year}年${from.month}月。请先把三张表统一到本月后再月结。`
  )
}


/** 所有记录都可恢复后才允许清理文件；不能跳过冲突行后删除整月历史。 */
export async function assertMonthCloseCanBeReversed(
  database: Awaited<ReturnType<typeof getDatabase>>, year: number, month: number
): Promise<void> {
  await assertTemporaryMonthCloseCanReverse({ year, month })
  const batch = await latestArchiveOperationBatch(database, year, month)
  if (!batch) throw new Error('缺少月结操作记录，不能安全反月结。')
  const logs = await all<{ worksheetName: string; beforeValues: string; afterValues: string }>(database,
    "SELECT worksheet_name AS worksheetName, before_values AS beforeValues, after_values AS afterValues FROM record_change_logs WHERE batch_id = ? AND action = 'period-advance'", [batch.id])
  if (!logs.length) throw new Error('缺少工资月份推进快照，不能安全反月结。')
  for (const name of monthCloseAdjustmentWorksheetNames) {
    const target = resolveMonthClosePeriodTarget(name)
    if (!target) throw new Error(name + '结构不完整，不能安全反月结。')
    const currentRows = await all<Record<string, unknown>>(database, 'SELECT * FROM ' + target.tableName)
    const saved = logs.filter(log => log.worksheetName === name)
    if (currentRows.length !== saved.length) throw new Error(name + '在月结后新增或删除了人员，不能反月结。')
    for (const log of saved) {
      const before = parseJsonObject(log.beforeValues)
      const after = parseJsonObject(log.afterValues)
      const expected = { ...before, ...after }
      const current = currentRows.find(row => Number(row.id) === Number(before.id))
      const fields = Object.keys(expected).filter(key => !key.startsWith('md_') && key !== 'sync_uid' && key !== target.yearColumn && key !== target.monthColumn)
      const expectedPeriod = toPayrollPeriod(after[target.yearColumn], after[target.monthColumn])
      const currentPeriod = current && toPayrollPeriod(current[target.yearColumn], current[target.monthColumn])
      if (!current || !expectedPeriod || currentPeriod?.year !== expectedPeriod.year || currentPeriod?.month !== expectedPeriod.month || !fields.length || fields.some(key => String(current[key] ?? '') !== String(expected[key] ?? ''))) {
        throw new Error(name + '在月结后已被修改，不能反月结。请保留已封存历史，在当前月份处理调整。')
      }
    }
  }
}


export async function restoreMonthCloseWorksheetPeriods(
  database: Awaited<ReturnType<typeof getDatabase>>,
  batchId: number,
  year: number,
  month: number
): Promise<void> {
  const archiveBatch = await latestArchiveOperationBatch(database, year, month, batchId)
  if (!archiveBatch) return

  const logs = await all<{
    worksheetName: string | null
    recordId: number | null
    beforeValues: string | null
    afterValues: string | null
  }>(
    database,
    `SELECT l.worksheet_name AS worksheetName,
            l.record_id AS recordId,
            l.before_values AS beforeValues,
            l.after_values AS afterValues
       FROM record_change_logs l
      WHERE l.batch_id = ? AND l.action = 'period-advance'
      ORDER BY l.table_name ASC, l.id ASC`,
    [archiveBatch.id]
  )
  if (logs.length === 0) return

  const restoredAt = new Date().toISOString()

  await run(database, 'SAVEPOINT reverse_periods')
  try {
    for (const worksheetName of monthCloseAdjustmentWorksheetNames) {
      const target = resolveMonthClosePeriodTarget(worksheetName)
      if (!target) continue
      const worksheetLogs = logs.filter((log) => log.worksheetName === worksheetName)

      for (const log of worksheetLogs) {
        const beforeValues = parseJsonObject(log.beforeValues)
        const afterValues = parseJsonObject(log.afterValues)
        const rowId = Number(beforeValues.id ?? log.recordId)
        const beforePeriod = toPayrollPeriod(
          beforeValues[target.yearColumn],
          beforeValues[target.monthColumn]
        )
        const expectedPeriod = toPayrollPeriod(
          afterValues[target.yearColumn],
          afterValues[target.monthColumn]
        )
        if (!Number.isFinite(rowId) || !beforePeriod || !expectedPeriod) {
          throw new Error('月结恢复记录不完整或工资数据已变化，反月结已取消')
        }

        const currentRows = await all<Record<string, unknown>>(
          database,
          `SELECT * FROM ${target.tableName} WHERE "id" = ? LIMIT 1`,
          [rowId]
        )
        const current = currentRows[0]
        const currentPeriod = current
          ? toPayrollPeriod(current[target.yearColumn], current[target.monthColumn])
          : undefined
        const unchangedSinceAdvance = Boolean(
          current &&
          currentPeriod?.year === expectedPeriod.year &&
          currentPeriod.month === expectedPeriod.month
        )
        if (!unchangedSinceAdvance) {
          throw new Error('工资期间在恢复过程中发生变化，反月结已取消')
        }

        await logRecordSnapshots(database, {
          batchId,
          tableName: worksheetName,
          worksheetName,
          action: 'period-restore',
          rows: [current],
          afterValues: {
            [target.yearColumn]: beforeValues[target.yearColumn],
            [target.monthColumn]: beforeValues[target.monthColumn],
            md_updated_at: restoredAt
          }
        })
        await run(
          database,
          `UPDATE ${target.tableName}
              SET ${quoteIdentifier(target.yearColumn)} = ?,
                  ${quoteIdentifier(target.monthColumn)} = ?,
                  "md_updated_at" = ?
            WHERE "id" = ?`,
          [beforeValues[target.yearColumn], beforeValues[target.monthColumn], restoredAt, rowId]
        )
      }
    }
    await run(database, 'RELEASE SAVEPOINT reverse_periods')
  } catch (error) {
    await run(database, 'ROLLBACK TO SAVEPOINT reverse_periods').catch(() => undefined)
    await run(database, 'RELEASE SAVEPOINT reverse_periods').catch(() => undefined)
    throw error
  }

}


export async function clearMonthCloseAdjustmentFields(
  database: Awaited<ReturnType<typeof getDatabase>>,
  batchId: number
): Promise<void> {
  const updatedAt = new Date().toISOString()

  for (const worksheetName of monthCloseAdjustmentWorksheetNames) {
    const target = resolveMonthCloseAdjustmentTarget(worksheetName)
    if (!target) continue

    const whereSql = target.columns
      .map((column) => `CAST(COALESCE(${quoteIdentifier(column.columnName)}, 0) AS REAL) <> 0`)
      .join(' OR ')
    const rows = await all<Record<string, unknown>>(
      database,
      `SELECT * FROM ${target.tableName} WHERE ${whereSql}`
    )
    if (rows.length === 0) continue

    await logRecordSnapshots(database, {
      batchId,
      tableName: worksheetName,
      worksheetName,
      action: 'update',
      rows,
      afterValues: Object.fromEntries(target.columns.map((column) => [column.columnName, 0]))
    })

    const assignments = [
      ...target.columns.map((column) => `${quoteIdentifier(column.columnName)} = 0`),
      '"md_updated_at" = ?'
    ].join(', ')
    for (const row of rows) {
      const rowId = Number(row.id)
      if (!Number.isFinite(rowId)) continue
      await run(
        database,
        `UPDATE ${target.tableName}
            SET ${assignments}
          WHERE "id" = ?`,
        [updatedAt, rowId]
      )
    }
  }
}


export async function restoreMonthCloseAdjustmentFields(
  database: Awaited<ReturnType<typeof getDatabase>>,
  batchId: number,
  year: number,
  month: number
): Promise<void> {
  const archiveBatch = await latestArchiveOperationBatch(database, year, month, batchId)
  if (!archiveBatch) return

  const logs = await all<{
    worksheetName: string | null
    recordId: number | null
    beforeValues: string | null
  }>(
    database,
    `SELECT l.worksheet_name AS worksheetName,
            l.record_id AS recordId,
            l.before_values AS beforeValues
       FROM record_change_logs l
      WHERE l.batch_id = ?
        AND l.action = 'update'
        AND l.worksheet_name IN (${monthCloseAdjustmentWorksheetNames.map(() => '?').join(', ')})
      ORDER BY l.table_name ASC, l.id ASC`,
    [archiveBatch.id, ...monthCloseAdjustmentWorksheetNames]
  )
  if (logs.length === 0) return

  let touched = false
  const updatedAt = new Date().toISOString()
  for (const worksheetName of monthCloseAdjustmentWorksheetNames) {
    const target = resolveMonthCloseAdjustmentTarget(worksheetName)
    if (!target) continue

    const worksheetLogs = logs.filter((log) => log.worksheetName === worksheetName)
    if (worksheetLogs.length === 0) continue
    const currentRows: Record<string, unknown>[] = []

    for (const log of worksheetLogs) {
      const beforeValues = parseJsonObject(log.beforeValues)
      const rowId = Number(beforeValues.id ?? log.recordId)
      if (!Number.isFinite(rowId)) continue

      const current = await all<Record<string, unknown>>(
        database,
        `SELECT * FROM ${target.tableName} WHERE "id" = ? LIMIT 1`,
        [rowId]
      )
      if (!current[0]) continue
      currentRows.push(current[0])

      const restoreColumns = target.columns.filter((column) =>
        Object.prototype.hasOwnProperty.call(beforeValues, column.columnName)
      )
      if (restoreColumns.length === 0) continue

      const assignments = [
        ...restoreColumns.map((column) => `${quoteIdentifier(column.columnName)} = ?`),
        '"md_updated_at" = ?'
      ].join(', ')
      await run(
        database,
        `UPDATE ${target.tableName}
            SET ${assignments}
          WHERE "id" = ?`,
        [
          ...restoreColumns.map((column) => beforeValues[column.columnName]),
          updatedAt,
          rowId
        ]
      )
      touched = true
    }

    if (currentRows.length > 0) {
      await logRecordSnapshots(database, {
        batchId,
        tableName: worksheetName,
        worksheetName,
        action: 'restore',
        rows: currentRows
      })
    }
  }

  if (touched) {
    await recomputeMonthlyPayrollWorksheetsAfterAdjustmentChange()
  }
}


export function resolveMonthCloseAdjustmentTarget(
  worksheetName: (typeof monthCloseAdjustmentWorksheetNames)[number]
): {
  tableName: string
  columns: Array<{ fieldName: string; columnName: string }>
} | null {
  try {
    const worksheet = getWorksheetByName(worksheetName)
    const localColumns = getWorksheetLocalColumns(worksheet)
    const columns: Array<{ fieldName: string; columnName: string }> = []
    for (const fieldName of monthCloseAdjustmentFieldNames) {
      const matched = localColumns.find((column) => column.field.name === fieldName)
      if (matched) columns.push({ fieldName, columnName: matched.columnName })
    }
    if (columns.length === 0) return null
    return {
      tableName: quoteIdentifier(worksheet.name),
      columns
    }
  } catch {
    return null
  }
}


export function resolveMonthClosePeriodTarget(
  worksheetName: (typeof monthCloseAdjustmentWorksheetNames)[number]
): {
  tableName: string
  yearColumn: string
  monthColumn: string
} | null {
  try {
    const worksheet = getWorksheetByName(worksheetName)
    const localColumns = getWorksheetLocalColumns(worksheet)
    const yearColumn = localColumns.find((column) => column.field.name === '业务年度')?.columnName
    const monthColumn = localColumns.find((column) => column.field.name === '月份')?.columnName
    if (!yearColumn || !monthColumn) return null
    return {
      tableName: quoteIdentifier(worksheet.name),
      yearColumn,
      monthColumn
    }
  } catch {
    return null
  }
}


export async function recomputeMonthlyPayrollWorksheetsAfterAdjustmentChange(): Promise<void> {
  await applyTaxAndRecomputeIntegratedActive({})
  await recomputeIntegratedOtherLikeWorksheet('退休工资')
  await recomputeIntegratedOtherLikeWorksheet('其他工资')
}
