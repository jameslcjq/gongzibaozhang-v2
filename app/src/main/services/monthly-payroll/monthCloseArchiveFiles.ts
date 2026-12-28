import { accessSync, constants, existsSync, mkdirSync, statSync } from 'node:fs'
import { copyFile, readdir, rename, rmdir, unlink } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { all, getDatabase } from '../../db/connection'
import { assertDevelopmentFilePath, developmentCheckedPath } from '../../config/developmentIsolation'
import { getSalaryPeriodOutputPath } from '../../config/paths'
import {
  buildMonthlyPayrollArchiveFileName,
  isMonthlyPayrollArchivedFileForLabel
} from '../../../shared/monthlyPayrollArchiveNaming'
import type { MonthlyPayrollReportResult, MonthlyPayrollRun } from '../../../shared/types'
import { logFileOperation } from '../operationLog'
import { appendMainLog } from '../mainLog'
import { parseJsonObject, parseReportSnapshot } from './runRowMapper'
import { text } from './monthlyPayrollUtils'


export function monthlyPayrollArchiveDir(run: MonthlyPayrollRun): string {
  return getSalaryPeriodOutputPath(run.year, run.month)
}


export interface CompletedArchiveMove {
  sourcePath: string
  targetPath: string
  label: string
}


export async function readCompletedArchiveMoves(
  database: Awaited<ReturnType<typeof getDatabase>>,
  year: number,
  month: number
): Promise<CompletedArchiveMove[]> {
  const targetName = `${year}-${String(month).padStart(2, '0')}`
  const rows = await all<{
    sourcePath: string
    targetPath: string
    label: string | null
  }>(
    database,
    `SELECT file_log.file_path AS sourcePath,
            file_log.target_path AS targetPath,
            file_log.file_label AS label
       FROM file_operation_logs file_log
       JOIN operation_batches batch_log ON batch_log.id = file_log.batch_id
      WHERE batch_log.kind = 'monthly-payroll.archive-month'
        AND batch_log.target_name = ?
        AND batch_log.id > COALESCE((SELECT MAX(id) FROM operation_batches WHERE kind IN ('monthly-payroll.cancel-month-close', 'monthly-payroll.cancel-incomplete') AND target_name=batch_log.target_name),0)
        AND file_log.action = 'move-to-archive'
        AND file_log.target_path IS NOT NULL
      ORDER BY file_log.id DESC`,
    [targetName]
  )
  const seen = new Set<string>()
  const result: CompletedArchiveMove[] = []
  for (const row of rows) {
    const key = `${row.sourcePath}\u0000${row.label ?? ''}`
    if (!row.sourcePath || !row.targetPath || seen.has(key)) continue
    seen.add(key)
    result.push({ sourcePath: row.sourcePath, targetPath: row.targetPath, label: row.label ?? '' })
  }
  return result
}


export function findCompletedArchiveTarget(
  moves: CompletedArchiveMove[],
  sourcePath: string | null,
  label: string
): string | null {
  if (!sourcePath) return null
  return moves.find((move) => move.sourcePath === sourcePath && move.label === label)?.targetPath ?? null
}


export async function copyArchiveFileAndRemoveSource(
  sourcePath: string,
  targetPath: string,
  fileOps: { copyFile: typeof copyFile; unlink: typeof unlink } = { copyFile, unlink }
): Promise<void> {
  await fileOps.copyFile(developmentCheckedPath(sourcePath), developmentCheckedPath(targetPath))
  try {
    await fileOps.unlink(developmentCheckedPath(sourcePath))
  } catch (error) {
    // 复制只是 rename 失败后的降级方案；源文件没删成时，目标件不能成为无日志孤儿。
    try {
      await fileOps.unlink(developmentCheckedPath(targetPath))
    } catch {
      // 保留原始删除源文件错误，它更能说明月结为何没有完成。
    }
    throw error
  }
}


export function inspectArchiveFileHealth(filePath: string): { ok: true; size: number } | { ok: false; reason: string } {
  if (!existsSync(filePath)) return { ok: false, reason: '文件不存在' }
  try {
    const fileStat = statSync(filePath)
    if (!fileStat.isFile()) return { ok: false, reason: '不是普通文件' }
    if (fileStat.size <= 0) return { ok: false, reason: '文件为空（0 字节）' }
    accessSync(filePath, constants.R_OK)
    return { ok: true, size: fileStat.size }
  } catch {
    return { ok: false, reason: '文件不可读' }
  }
}

export async function moveArchiveFile(
  database: Awaited<ReturnType<typeof getDatabase>>,
  batchId: number,
  sourcePath: string | null,
  targetDir: string,
  label: string,
  archiveDate: string,
  archiveNameSourcePath?: string,
  completedTargetPath?: string | null
): Promise<string | null> {
  if (!sourcePath) return null
  assertDevelopmentFilePath(sourcePath)
  assertDevelopmentFilePath(targetDir)
  if (completedTargetPath) assertDevelopmentFilePath(completedTargetPath)
  if (!existsSync(sourcePath)) {
    if (completedTargetPath) {
      const completedHealth = inspectArchiveFileHealth(completedTargetPath)
      if (completedHealth.ok) return completedTargetPath
      throw new Error(`月结归档缺件：「${label}」已归档文件无效（${completedHealth.reason}：${completedTargetPath}），请补齐或重新生成报表后再月结`)
    }
    throw new Error(`月结归档缺件：「${label}」文件缺失（${sourcePath}），请补齐或重新生成报表后再月结`)
  }
  const sourceHealth = inspectArchiveFileHealth(sourcePath)
  if (!sourceHealth.ok) {
    throw new Error(`月结归档文件无效：「${label}」${sourceHealth.reason}（${sourcePath}），请补齐或重新生成报表后再月结`)
  }
  mkdirSync(developmentCheckedPath(targetDir), { recursive: true })
  const targetPath = uniqueArchivePath(
    targetDir,
    buildMonthlyPayrollArchiveFileName(
      label,
      archiveDate,
      basename(archiveNameSourcePath ?? sourcePath)
    )
  )
  try {
    await rename(developmentCheckedPath(sourcePath), developmentCheckedPath(targetPath))
  } catch {
    await copyArchiveFileAndRemoveSource(sourcePath, targetPath)
  }
  try {
    await logFileOperation(database, {
      batchId,
      action: 'move-to-archive',
      filePath: sourcePath,
      targetPath,
      snapshotPath: targetPath,
      fileLabel: label
    })
  } catch (error) {
    // 记录没有写成就不允许留下“无记录的已搬文件”，尽力退回原位后再报错。
    try {
      mkdirSync(developmentCheckedPath(dirname(sourcePath)), { recursive: true })
      await rename(developmentCheckedPath(targetPath), developmentCheckedPath(sourcePath))
    } catch {
      await copyFile(developmentCheckedPath(targetPath), developmentCheckedPath(sourcePath))
      await unlink(developmentCheckedPath(targetPath))
    }
    throw error
  }
  return targetPath
}


export function stringifyReportSnapshotWithArchivePaths(
  snapshot: MonthlyPayrollReportResult | null | undefined,
  paths: {
    insuranceImportPath: string | null
    salaryImportPath: string | null
    payrollBackpayPath: string | null
    voucherImportPath: string | null
    retiredSalaryImportPath: string | null
    retiredBackpayPath: string | null
    sourceSalaryOriginalPath: string | null
  }
): string | null {
  if (!snapshot) return null
  return JSON.stringify({
    ...snapshot,
    insuranceImportPath: paths.insuranceImportPath ?? snapshot.insuranceImportPath,
    salaryImportPath: paths.salaryImportPath ?? snapshot.salaryImportPath,
    payrollBackpayPath: paths.payrollBackpayPath ?? snapshot.payrollBackpayPath,
    voucherImportPath: paths.voucherImportPath ?? snapshot.voucherImportPath,
    retiredSalaryImportPath: paths.retiredSalaryImportPath ?? snapshot.retiredSalaryImportPath,
    retiredBackpayPath: paths.retiredBackpayPath ?? snapshot.retiredBackpayPath,
    sourceSalaryOriginalPath: paths.sourceSalaryOriginalPath ?? snapshot.sourceSalaryOriginalPath
  })
}


export async function cleanupMonthlyPayrollGeneratedFiles(
  database: Awaited<ReturnType<typeof getDatabase>>,
  batchId: number,
  runs: MonthlyPayrollRun[]
): Promise<void> {
  const removedDirs = new Set<string>()
  const removedFiles = new Set<string>()
  const runIds = new Set(runs.map((run) => run.id))
  for (const run of runs) {
    // 重新生成或取消月结时，旧导入/凭证文件不再作为最终结果保留。
    for (const filePath of [
      run.insuranceImportPath,
      run.salaryImportPath,
      run.payrollBackpayPath,
      run.voucherImportPath,
      run.retiredSalaryImportPath,
      run.retiredBackpayPath
    ]) {
      if (!filePath) continue
      if (removedFiles.has(filePath)) continue
      removedFiles.add(filePath)
      if (existsSync(filePath)) {
        try {
          if (await isFileReferencedByOtherRuns(database, filePath, runIds)) {
            await logFileOperation(database, {
              batchId,
              action: 'skip-delete-generated',
              filePath,
              fileLabel: '生成文件',
              error: '文件仍被其他工资报账记录引用'
            })
            continue
          }
          await logFileOperation(database, {
            batchId,
            action: 'delete-generated',
            filePath,
            fileLabel: '生成文件'
          })
          await unlink(developmentCheckedPath(filePath))
        } catch (error) {
          console.warn(`删除生成文件失败：${filePath}`, error)
          await logFileOperation(database, {
            batchId,
            action: 'delete-generated-failed',
            filePath,
            fileLabel: '生成文件',
            error
          })
        }
      }
    }
    for (const archivedPath of run.archiveManifest) {
      if (!archivedPath || !existsSync(archivedPath)) continue
      try {
        await logFileOperation(database, {
          batchId,
          action: 'delete-archive-copy',
          filePath: archivedPath,
          fileLabel: '归档副本'
        })
        await unlink(developmentCheckedPath(archivedPath))
      } catch (error) {
        console.warn(`删除归档副本失败：${archivedPath}`, error)
        await logFileOperation(database, {
          batchId,
          action: 'delete-archive-copy-failed',
          filePath: archivedPath,
          fileLabel: '归档副本',
          error
        })
      }
    }
    if (run.archiveDir && existsSync(run.archiveDir) && !removedDirs.has(run.archiveDir)) {
      removedDirs.add(run.archiveDir)
      try {
        const remaining = await readdir(run.archiveDir)
        if (remaining.length === 0) {
          await rmdir(developmentCheckedPath(run.archiveDir))
        }
      } catch (error) {
        console.warn(`清理归档目录失败：${run.archiveDir}`, error)
      }
    }
  }
}


export async function latestArchiveOperationBatch(
  database: Awaited<ReturnType<typeof getDatabase>>,
  year: number,
  month: number,
  excludeCancelBatchId?: number
): Promise<{ id: number; metaJson: string | null } | null> {
  const targetName = monthlyPayrollOperationTargetName(year, month)
  const rows = await all<{ id: number; metaJson: string | null }>(
    database,
    `SELECT id, meta_json AS metaJson
       FROM operation_batches
      WHERE kind = 'monthly-payroll.archive-month'
        AND target_name = ?
        AND id > COALESCE((
          SELECT MAX(id)
            FROM operation_batches
           WHERE kind IN ('monthly-payroll.cancel-month-close', 'monthly-payroll.cancel-incomplete')
             AND target_name = ?
             AND id <> ?
        ), 0)
      ORDER BY EXISTS (SELECT 1 FROM record_change_logs l WHERE l.batch_id = operation_batches.id AND l.action = 'period-advance') DESC, created_at DESC, id DESC
      LIMIT 1`,
    [targetName, targetName, excludeCancelBatchId ?? -1]
  )
  return rows[0] ?? null
}


export function archiveBatchManagesAutomaticHistory(
  batch: { id: number; metaJson: string | null } | null
): boolean {
  if (!batch) return false
  const meta = parseJsonObject(batch.metaJson)
  const automaticHistory = meta.automaticHistory
  return Boolean(
    automaticHistory &&
      typeof automaticHistory === 'object' &&
      !Array.isArray(automaticHistory) &&
      (automaticHistory as Record<string, unknown>).enabled === true
  )
}


export function monthlyPayrollOperationTargetName(year: number, month: number): string {
  return `${year}-${String(month).padStart(2, '0')}`
}


export async function isFileReferencedByOtherRuns(
  database: Awaited<ReturnType<typeof getDatabase>>,
  filePath: string,
  currentRunIds: Set<number>
): Promise<boolean> {
  const rows = await all<{ id: number }>(
    database,
    `SELECT id FROM monthly_payroll_runs
      WHERE (insurance_import_path = ?
          OR salary_import_path = ?
          OR payroll_backpay_path = ?
          OR voucher_import_path = ?
          OR retired_salary_import_path = ?
          OR retired_backpay_path = ?)
      LIMIT 20`,
    [filePath, filePath, filePath, filePath, filePath, filePath]
  )
  return rows.some((row) => !currentRunIds.has(Number(row.id)))
}


export async function restoreMonthlyPayrollSourceFiles(
  runs: MonthlyPayrollRun[],
  completedMoves: CompletedArchiveMove[] = [],
  copyOnly = false
): Promise<void> {
  const restoredTargets = new Set<string>()
  const sourceLabels = new Set(['原始工资表', '工资表', '写入个税工资表', '社保', '个税'])
  for (const move of completedMoves) {
    if (!sourceLabels.has(move.label)) continue
    await restoreCompletedArchiveMove(move, restoredTargets, copyOnly)
  }
  for (const run of runs) {
    await restoreArchiveSourceFile(run, run.sourceSalaryPath, ['原始工资表', '工资表', '写入个税工资表'], restoredTargets, copyOnly)
    await restoreArchiveSourceFile(run, run.sourceSocialPath, '社保', restoredTargets, copyOnly)
    await restoreArchiveSourceFile(run, run.sourceTaxPath, '个税', restoredTargets, copyOnly)
  }
}


export async function restoreCompletedArchiveMove(
  move: CompletedArchiveMove,
  restoredTargets: Set<string>,
  copyOnly = false
): Promise<void> {
  if (
    restoredTargets.has(move.sourcePath) ||
    existsSync(move.sourcePath) ||
    !existsSync(move.targetPath)
  ) {
    return
  }
  mkdirSync(developmentCheckedPath(dirname(move.sourcePath)), { recursive: true })
  if (copyOnly) {
    await copyFile(developmentCheckedPath(move.targetPath), developmentCheckedPath(move.sourcePath))
    restoredTargets.add(move.sourcePath)
    return
  }
  try {
    await rename(developmentCheckedPath(move.targetPath), developmentCheckedPath(move.sourcePath))
  } catch {
    await copyFile(developmentCheckedPath(move.targetPath), developmentCheckedPath(move.sourcePath))
    await unlink(developmentCheckedPath(move.targetPath))
  }
  restoredTargets.add(move.sourcePath)
}


export async function cleanupPartiallyArchivedGeneratedFiles(
  database: Awaited<ReturnType<typeof getDatabase>>,
  batchId: number,
  completedMoves: CompletedArchiveMove[]
): Promise<void> {
  const generatedLabels = new Set(['保险导入', '工资导入', '补发工资', '凭证', '退休房补变动', '退休补发'])
  for (const move of completedMoves) {
    if (!generatedLabels.has(move.label) || !existsSync(move.targetPath)) continue
    await logFileOperation(database, {
      batchId,
      action: 'delete-partial-archive',
      filePath: move.targetPath,
      fileLabel: move.label
    })
    await unlink(developmentCheckedPath(move.targetPath))
  }
}


export async function cleanupPartiallyArchivedRestoredSources(
  database: Awaited<ReturnType<typeof getDatabase>>,
  batchId: number,
  completedMoves: CompletedArchiveMove[],
  archiveDir: string
): Promise<void> {
  const sourceLabels = new Set(['原始工资表', '工资表', '写入个税工资表', '社保', '个税'])
  const candidateDirs = new Set<string>()
  if (archiveDir) candidateDirs.add(archiveDir)
  for (const move of completedMoves) {
    if (move.targetPath) candidateDirs.add(dirname(move.targetPath))
    if (!sourceLabels.has(move.label)) continue
    if (!move.targetPath || move.targetPath === move.sourcePath) continue
    if (!existsSync(move.targetPath) || !existsSync(move.sourcePath)) continue
    try {
      await logFileOperation(database, {
        batchId,
        action: 'delete-partial-archive-source',
        filePath: move.targetPath,
        fileLabel: move.label
      })
      await unlink(developmentCheckedPath(move.targetPath))
    } catch (error) {
      console.warn(`清理未完成月结源归档副本失败：${move.targetPath}`, error)
    }
  }
  for (const dir of candidateDirs) {
    if (!dir || !existsSync(dir)) continue
    try {
      const remaining = await readdir(dir)
      if (remaining.length === 0) {
        await rmdir(developmentCheckedPath(dir))
      }
    } catch (error) {
      console.warn(`清理未完成月结空归档目录失败：${dir}`, error)
    }
  }
}


export async function restoreArchiveSourceFile(
  run: MonthlyPayrollRun,
  originalPath: string | null,
  label: string | string[],
  restoredTargets: Set<string>,
  copyOnly = false
): Promise<void> {
  if (!originalPath || restoredTargets.has(originalPath) || existsSync(originalPath)) return
  const archivedPath = findArchivedSourcePath(run, originalPath, label)
  if (!archivedPath || !existsSync(archivedPath)) return

  mkdirSync(developmentCheckedPath(dirname(originalPath)), { recursive: true })
  const targetPath = uniqueArchivePath(dirname(originalPath), basename(originalPath))
  if (copyOnly) {
    await copyFile(developmentCheckedPath(archivedPath), developmentCheckedPath(targetPath))
    restoredTargets.add(originalPath)
    return
  }
  try {
    await rename(developmentCheckedPath(archivedPath), developmentCheckedPath(targetPath))
  } catch {
    await copyFile(developmentCheckedPath(archivedPath), developmentCheckedPath(targetPath))
    await unlink(developmentCheckedPath(archivedPath))
  }
  restoredTargets.add(originalPath)
}


export function findArchivedSourcePath(
  run: MonthlyPayrollRun,
  originalPath: string,
  label: string | string[]
): string | null {
  const originalName = basename(originalPath)
  const labels = Array.isArray(label) ? label : [label]
  const match = run.archiveManifest.find((filePath) =>
    labels.some((item) => isArchivedFileForLabel(basename(filePath), item, originalName))
  )
  return match ?? null
}


export function isArchivedFileForLabel(name: string, label: string, originalName: string): boolean {
  return isMonthlyPayrollArchivedFileForLabel(name, label, originalName)
}


export function uniqueArchivePath(targetDir: string, fileName: string): string {
  let candidate = join(targetDir, fileName)
  if (!existsSync(candidate)) return candidate

  const dotIndex = fileName.lastIndexOf('.')
  const stem = dotIndex > 0 ? fileName.slice(0, dotIndex) : fileName
  const extension = dotIndex > 0 ? fileName.slice(dotIndex) : ''
  for (let index = 2; ; index += 1) {
    candidate = join(targetDir, `${stem}_${index}${extension}`)
    if (!existsSync(candidate)) return candidate
  }
}


export function dateStamp(): string {
  const date = new Date()
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}`
}
