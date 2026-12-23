import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, extname, join } from 'node:path'
import type {
  IntegratedSalaryInitializationFile,
  IntegratedSalaryInitializationResult
} from '../../shared/types'
import { all, getDatabase, refreshAllPersonnelStatuses, run } from '../db/connection'
import { quoteIdentifier } from '../db/schema'
import { readWorksheetMetadata } from '../db/metadata'
import { createBackup } from './backup'
import { commitExcelImport, previewExcelFile } from './excelImport'
import { listMonthlyPayrollRuns } from './monthly-payroll/monthlyPayrollRuns'
import { createOperationBatch, logRowsBeforeDelete } from './operationLog'
import { tableNameOf } from './worksheetTable'
import { withExclusiveBusinessOperation } from './businessOperationGate'

const integratedSalaryWorksheetNames = ['在职工资', '退休工资', '其他工资'] as const
const allowedExtensions = new Set(['.xls', '.xlsx', '.csv'])

type IntegratedSalaryWorksheetName = (typeof integratedSalaryWorksheetNames)[number]
type WorksheetSnapshot = {
  worksheetName: IntegratedSalaryWorksheetName
  tableName: string
  rows: Array<Record<string, unknown>>
}

/**
 * 只在本地三张工资表全部为空时，用一体化导出文件建立初始数据。
 * 日常导入不得借此入口覆盖已有数据；确需整体重建时，必须先逐张执行独立的清空操作。
 */
export async function initializeIntegratedSalaryData(
  files: IntegratedSalaryInitializationFile[]
): Promise<IntegratedSalaryInitializationResult> {
  return withExclusiveBusinessOperation('初始化工资数据', () => initializeIntegratedSalaryDataExclusive(files))
}

async function initializeIntegratedSalaryDataExclusive(
  files: IntegratedSalaryInitializationFile[]
): Promise<IntegratedSalaryInitializationResult> {
  if (!Array.isArray(files) || files.length === 0) {
    throw new Error('没有可用于初始化的一体化工资导出文件')
  }

  // 初始化只允许在三张表为空时执行——它是首次建账的动作，不是月度更新手段。
  // 三张表成为本地主本后更是如此：这里放行等于允许一键清空核心数据。
  // 确需重置的正规路径是「先清空三张表，再初始化」：清空是独立动作，自带操作日志
  // 和回收站，破坏性一步单独承担，不藏在导入里被顺手触发。
  const existingRows = await countIntegratedSalaryRows()
  const existingTotal = existingRows.reduce((sum, item) => sum + item.rowCount, 0)
  if (existingTotal > 0) {
    const detail = existingRows
      .filter((item) => item.rowCount > 0)
      .map((item) => `${item.worksheetName} ${item.rowCount} 行`)
      .join('、')
    throw new Error(
      `本地工资数据已存在（${detail}），不能重新初始化。` +
        '日常更新请用导入或界面编辑；确需整体重置，请先在工资数据页面逐张清空这三张表，再执行初始化。'
    )
  }

  const activeRuns = (await listMonthlyPayrollRuns()).filter((item) => !item.archivedAt && !item.isOutdated)
  if (activeRuns.length > 0) {
    const periods = activeRuns
      .map((item) => `${item.year}年${item.month}月`)
      .filter((value, index, values) => values.indexOf(value) === index)
      .join('、')
    throw new Error(`存在未月结的工资报账记录（${periods}），不能重新初始化工资数据`)
  }

  const tempDir = await mkdtemp(join(tmpdir(), 'laojiu-integrated-salary-init-'))
  const database = await getDatabase()
  const importedBatchIds: number[] = []

  try {
    const staged = await stageAndVerifyFiles(tempDir, files)
    const snapshots = await snapshotIntegratedSalaryWorksheets(database)
    const backup = await createBackup()

    const operationBatchId = await clearIntegratedSalaryWorksheets(database, snapshots, {
      sourceFiles: staged.length,
      backupPath: backup.filePath
    })

    const summaries: Array<{ worksheetName: IntegratedSalaryWorksheetName; importedRows: number }> = []
    try {
      for (const item of staged) {
        const summary = await commitExcelImport(item.path, item.worksheetId, {
          integratedAutoConfirm: true,
          expectedPeriod: item.expectedPeriod
        })
        const allBatches = [summary, ...(summary.splitSummaries ?? [])]
        for (const batch of allBatches) {
          importedBatchIds.push(batch.id)
          if (!integratedSalaryWorksheetNames.includes(batch.worksheetName as IntegratedSalaryWorksheetName)) {
            throw new Error(`初始化文件未导入到工资数据三表：${batch.worksheetName}`)
          }
          summaries.push({
            worksheetName: batch.worksheetName as IntegratedSalaryWorksheetName,
            importedRows: batch.rowCount
          })
        }
      }
    } catch (error) {
      await restoreIntegratedSalarySnapshots(database, snapshots, importedBatchIds)
      await markInitializationRollback(database, operationBatchId, error)
      throw error
    }

    await refreshAllPersonnelStatuses(database)
    return {
      backupPath: backup.filePath,
      sourceFiles: staged.length,
      clearedRows: snapshots.reduce((total, item) => total + item.rows.length, 0),
      importedRows: summaries.reduce((total, item) => total + item.importedRows, 0),
      worksheets: summarizeWorksheets(summaries)
    }
  } finally {
    await rm(tempDir, { recursive: true, force: true }).catch(() => undefined)
  }
}

type StagedSalaryFile = {
  path: string
  worksheetId: string
  expectedPeriod?: IntegratedSalaryInitializationFile['expectedPeriod']
}

async function stageAndVerifyFiles(
  tempDir: string,
  files: IntegratedSalaryInitializationFile[]
): Promise<StagedSalaryFile[]> {
  const staged: StagedSalaryFile[] = []
  for (const [index, file] of files.entries()) {
    const extension = extname(file.filename || '').toLowerCase()
    if (!allowedExtensions.has(extension)) {
      throw new Error(`初始化文件格式不支持：${file.filename || '未命名文件'}`)
    }
    if (!file.base64?.trim()) {
      throw new Error(`初始化文件内容为空：${file.filename || '未命名文件'}`)
    }
    const safeName = sanitizeFileName(basename(file.filename || `salary-${index + 1}${extension}`))
    const path = join(tempDir, `${String(index + 1).padStart(2, '0')}_${safeName}`)
    await writeFile(path, Buffer.from(file.base64, 'base64'))
    const preview = await previewExcelFile(path, undefined, file.expectedPeriod)
    if (!integratedSalaryWorksheetNames.includes(preview.worksheetName as IntegratedSalaryWorksheetName)) {
      throw new Error(`不是工资数据三表的导出文件：${file.filename}（识别为 ${preview.worksheetName}）`)
    }
    if (preview.totalRows <= 0) {
      throw new Error(`初始化文件没有可导入数据：${file.filename}`)
    }
    staged.push({ path, worksheetId: preview.worksheetId, expectedPeriod: file.expectedPeriod })
  }
  return staged
}

async function snapshotIntegratedSalaryWorksheets(
  database: Awaited<ReturnType<typeof getDatabase>>
): Promise<WorksheetSnapshot[]> {
  const worksheets = readWorksheetMetadata()
  const snapshots: WorksheetSnapshot[] = []
  for (const worksheetName of integratedSalaryWorksheetNames) {
    const worksheet = worksheets.find((item) => item.name === worksheetName)
    if (!worksheet) throw new Error(`未找到工资数据工作表：${worksheetName}`)
    const tableName = tableNameOf(worksheet)
    const rows = await all<Record<string, unknown>>(database, `SELECT * FROM ${tableName}`)
    snapshots.push({ worksheetName, tableName, rows })
  }
  return snapshots
}

async function clearIntegratedSalaryWorksheets(
  database: Awaited<ReturnType<typeof getDatabase>>,
  snapshots: WorksheetSnapshot[],
  meta: { sourceFiles: number; backupPath: string }
): Promise<number> {
  await run(database, 'BEGIN TRANSACTION')
  try {
    const current = await countIntegratedSalaryRows()
    if (current.some(item => item.rowCount > 0)) throw new Error('初始化准备期间工资数据已变化，已停止；请重新核对三张表')
    const batchId = await createOperationBatch(database, {
      kind: 'integrated-salary.initialize',
      targetType: 'integrated-salary',
      targetName: integratedSalaryWorksheetNames.join('、'),
      reason: '从一体化初始化工资数据三表',
      meta
    })
    for (const snapshot of snapshots) {
      await logRowsBeforeDelete(database, {
        batchId,
        tableName: snapshot.worksheetName,
        worksheetName: snapshot.worksheetName,
        action: 'wipe'
      })
      await run(database, `DELETE FROM ${snapshot.tableName}`)
    }
    await run(database, 'COMMIT')
    return batchId
  } catch (error) {
    await run(database, 'ROLLBACK').catch(() => undefined)
    throw error
  }
}

async function restoreIntegratedSalarySnapshots(
  database: Awaited<ReturnType<typeof getDatabase>>,
  snapshots: WorksheetSnapshot[],
  importedBatchIds: number[]
): Promise<void> {
  await run(database, 'BEGIN TRANSACTION')
  try {
    for (const snapshot of snapshots) {
      await run(database, `DELETE FROM ${snapshot.tableName}`)
      for (const row of snapshot.rows) {
        const columns = Object.keys(row)
        if (columns.length === 0) continue
        const placeholders = columns.map(() => '?').join(', ')
        await run(
          database,
          `INSERT INTO ${snapshot.tableName} (${columns.map(quoteIdentifier).join(', ')}) VALUES (${placeholders})`,
          columns.map((column) => row[column] ?? null)
        )
      }
    }
    if (importedBatchIds.length > 0) {
      const placeholders = importedBatchIds.map(() => '?').join(', ')
      await run(database, `DELETE FROM import_batch_rows WHERE batch_id IN (${placeholders})`, importedBatchIds)
      await run(
        database,
        `UPDATE import_batches SET status = 'rolled-back', message = '初始化失败，已自动还原原工资数据' WHERE id IN (${placeholders})`,
        importedBatchIds
      )
      await run(database, `DELETE FROM import_logs WHERE batch_id IN (${placeholders})`, importedBatchIds)
    }
    await run(database, 'COMMIT')
  } catch (error) {
    await run(database, 'ROLLBACK').catch(() => undefined)
    throw new Error(`初始化失败且自动还原失败，请使用备份恢复：${error instanceof Error ? error.message : String(error)}`)
  }
  await refreshAllPersonnelStatuses(database)
}

async function markInitializationRollback(
  database: Awaited<ReturnType<typeof getDatabase>>,
  operationBatchId: number,
  error: unknown
): Promise<void> {
  const message = error instanceof Error ? error.message : String(error)
  // 已经自动还原原数据，不让这次失败的清空操作继续出现在回收站，避免再次恢复时重复插入旧行。
  await run(database, 'DELETE FROM record_change_logs WHERE batch_id = ?', [operationBatchId])
  await run(
    database,
    `UPDATE operation_batches SET reason = ? WHERE id = ?`,
    [`从一体化初始化工资数据失败，已自动还原：${message}`, operationBatchId]
  )
}

function summarizeWorksheets(
  summaries: Array<{ worksheetName: IntegratedSalaryWorksheetName; importedRows: number }>
): IntegratedSalaryInitializationResult['worksheets'] {
  return integratedSalaryWorksheetNames.map((worksheetName) => ({
    worksheetName,
    importedRows: summaries
      .filter((item) => item.worksheetName === worksheetName)
      .reduce((total, item) => total + item.importedRows, 0)
  }))
}

function sanitizeFileName(value: string): string {
  const cleaned = value.replace(/[\\/:*?"<>|]/g, '_').replace(/\s+/g, '_').slice(0, 120)
  return cleaned || 'salary-export.xls'
}

/** 三张表当前各有多少行——用于判断是不是首次初始化。 */
async function countIntegratedSalaryRows(): Promise<
  Array<{ worksheetName: IntegratedSalaryWorksheetName; rowCount: number }>
> {
  const database = await getDatabase()
  const worksheets = readWorksheetMetadata()
  const result: Array<{ worksheetName: IntegratedSalaryWorksheetName; rowCount: number }> = []
  for (const worksheetName of integratedSalaryWorksheetNames) {
    const worksheet = worksheets.find((item) => item.name === worksheetName)
    if (!worksheet) {
      throw new Error('无法确认三张工资表是否为空，请关闭占用程序后重试')
    }
    try {
      const rows = await all<{ total: number }>(
        database,
        `SELECT COUNT(*) AS total FROM ${tableNameOf(worksheet)}`
      )
      result.push({ worksheetName, rowCount: Number(rows[0]?.total ?? 0) })
    } catch {
      throw new Error('无法确认三张工资表是否为空，请关闭占用程序后重试')
    }
  }
  return result
}
