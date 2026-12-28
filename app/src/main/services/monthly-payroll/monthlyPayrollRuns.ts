import { developmentCheckedPath } from '../../config/developmentIsolation'
import { advanceTemporaryMonthClose, assertTemporaryMonthCloseCanReverse, readTemporaryMonthCloseReceipt } from '../temporary-payroll/temporaryPayrollMonthClose'
import { preserveInsuranceResults, assertInsuranceResultDeletable, refreshInsuranceBackpaySnapshot } from '../insuranceFinalResults'
import { readPayrollDeductionClassifications } from './payrollDeductionClassification'
import { withPayrollImportQueue } from '../payrollImportQueue'
import { withExclusiveBusinessOperation } from '../businessOperationGate'
import { existsSync, mkdirSync } from 'node:fs'
import { unlink, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { all, getDatabase, run } from '../../db/connection'
import {
  rebuildMonthlyPayrollImportFiles,
  type MonthlyPayrollImportFileResult
} from './importFileRebuild'
import type {
  MonthlyPayrollArchiveResult,
  MonthlyPayrollDataSourceMode,
  MonthlyPayrollPushGuardResult,
  MonthlyPayrollPushStatus,
  MonthlyPayrollPushTarget,
  MonthlyPayrollReportResult,
  MonthlyPayrollReviewStatus,
  MonthlyPayrollRun,
  MonthlyPayrollWorkflowInput,
  MonthlyPayrollWorksheetPeriodAdvance
} from '../../../shared/types'
import { createOperationBatch, logFileOperation, logRecordSnapshots, logRowsBeforeDelete } from '../operationLog'
import { appendMainLog } from '../mainLog'
import { nextPayrollPeriod } from './payrollPeriod'
import {
  fingerprintReportSheets,
  fingerprintSalaryScopeSheets,
  isSocialAppendToPreviousRun,
  normalizeMonthlyPayrollDataSourceMode
} from './payrollRunFingerprint'
import { buildMonthlyPayrollArchiveFileName } from '../../../shared/monthlyPayrollArchiveNaming'
import { text } from './monthlyPayrollUtils'
import {
  listPeriodPushFileResults,
  parsePushFileResults,
  recordMonthlyPayrollPushFileResult
} from './runPushFileResults'
import {
  mapRunRow,
  normalizeMonthlyPayrollPushStatus,
  normalizeMonthlyPayrollReviewStatus,
  parseArchiveManifest,
  parseJsonObject,
  parseReconciliationLite,
  parseReportSnapshot
} from './runRowMapper'
import { getMonthlyPayrollRunReport } from './runReportSnapshot'
import {
  advanceMonthCloseWorksheetPeriods,
  assertMonthCloseCanBeReversed,
  assertMonthCloseWorksheetState,
  clearMonthCloseAdjustmentFields,
  inspectMonthCloseWorksheetPeriods,
  recomputeMonthlyPayrollWorksheetsAfterAdjustmentChange,
  restoreMonthCloseAdjustmentFields,
  restoreMonthCloseWorksheetPeriods
} from './monthCloseWorksheetPeriods'
import {
  archiveBatchManagesAutomaticHistory,
  cleanupMonthlyPayrollGeneratedFiles,
  cleanupPartiallyArchivedGeneratedFiles,
  cleanupPartiallyArchivedRestoredSources,
  copyArchiveFileAndRemoveSource,
  dateStamp,
  findCompletedArchiveTarget,
  inspectArchiveFileHealth,
  isFileReferencedByOtherRuns,
  latestArchiveOperationBatch,
  monthlyPayrollArchiveDir,
  monthlyPayrollOperationTargetName,
  moveArchiveFile,
  readCompletedArchiveMoves,
  restoreCompletedArchiveMove,
  restoreMonthlyPayrollSourceFiles,
  stringifyReportSnapshotWithArchivePaths,
  uniqueArchivePath
} from './monthCloseArchiveFiles'

export {
  getMonthlyPayrollRunReport,
  recordMonthlyPayrollPushFileResult,
  listPeriodPushFileResults,
  findCompletedArchiveTarget,
  copyArchiveFileAndRemoveSource,
  moveArchiveFile,
  restoreCompletedArchiveMove,
  cleanupPartiallyArchivedGeneratedFiles
}


// 纯逻辑抽到 payrollRunFingerprint.ts（可单测），这里转出口保持既有引用不变。
export { fingerprintReportSheets, fingerprintSalaryScopeSheets, normalizeMonthlyPayrollDataSourceMode }


export type MonthlyPayrollRunInput = Omit<
  MonthlyPayrollRun,
  | 'id'
  | 'createdAt'
  | 'archivedAt'
  | 'archiveDir'
  | 'archiveManifest'
  | 'isOutdated'
  | 'outdatedAt'
  | 'outdatedReason'
  | 'insurancePushStatus'
  | 'voucherPushStatus'
  | 'salaryPushStatus'
  | 'insurancePushedAt'
  | 'voucherPushedAt'
  | 'salaryPushedAt'
  | 'salaryReviewStatus'
  | 'salaryReviewedAt'
  | 'pushFileResults'
>


// 一体化工资明细直接落库后，本月已生成的报账结果不再与三张表一致，需标记过期并提示重推。
// 与源文件变更（markMonthlyPayrollRunsOutdatedForSourceChange）同口径；下月数据提前落库时
// 下月 run 尚不存在，自然空操作，不打扰已完成的本月结果。
export async function markIntegratedPeriodRunsOutdated(year: number, month: number): Promise<void> {
  const database = await getDatabase()
  await run(
    database,
    `UPDATE monthly_payroll_runs
        SET is_outdated = 1,
            outdated_at = COALESCE(outdated_at, ?),
            outdated_reason = COALESCE(outdated_reason, ?),
            insurance_push_status = CASE WHEN insurance_push_status = 'success' THEN 'needs-repush' ELSE insurance_push_status END,
            voucher_push_status = CASE WHEN voucher_push_status = 'success' THEN 'needs-repush' ELSE voucher_push_status END,
            salary_push_status = CASE WHEN salary_push_status = 'success' THEN 'needs-repush' ELSE salary_push_status END
      WHERE year = ? AND month = ? AND archived_at IS NULL AND is_outdated = 0`,
    [new Date().toISOString(), '一体化工资明细已直接更新入库', year, month]
  )
}


export type MonthlyPayrollPersistResult = {
  /** 非空 = 本次没有新增记录，而是把社保结果追加更新到该 id 的工资阶段记录上 */
  appendedRunId: number | null
}


export async function persistMonthlyPayrollRun(
  payload: MonthlyPayrollRunInput,
  options: {
    /** 生成时三张工资表的内容指纹；同步后据此判断这份报表是否仍对得上数据。 */
    salaryTablesFingerprint?: string | null
  } = {}
): Promise<MonthlyPayrollPersistResult> {
  const salaryTablesFingerprint = options.salaryTablesFingerprint ?? null
  const database = await getDatabase()
  const outdatedAt = new Date().toISOString()
  // 同月重新生成不是覆盖旧记录，而是标记旧结果过期，便于追溯并提醒已推送结果需要重推。
  const oldRows = await all<Record<string, unknown>>(
    database,
    `SELECT * FROM monthly_payroll_runs
      WHERE year = ? AND month = ? AND archived_at IS NULL AND is_outdated = 0`,
    [payload.year, payload.month]
  )
  const oldRuns = oldRows.map(mapRunRow)
  // 例外：分两次报（先工资后社保）。上一条是工资阶段结果（未报社保）、本次只是补齐社保、
  // 工资部分内容未变时，把社保结果追加更新到原记录，而不是“标过期 + 新增一条”——
  // 同一业务月历史里只留一条，已完成的工资推送/送审状态原样保留（工资没变，不需重推重审）。
  if (oldRuns.length === 1 && isSocialAppendToPreviousRun(oldRuns[0], payload)) {
    await appendSocialToMonthlyPayrollRun(database, oldRows[0], oldRuns[0], payload, salaryTablesFingerprint)
    return { appendedRunId: oldRuns[0].id }
  }
  // R-GZ-20261014-04：同步事务中只改记录；提交前绝不删除旧输出文件。
  database.exec('BEGIN IMMEDIATE')
  try {
    database.prepare(
      `UPDATE monthly_payroll_runs
          SET is_outdated = 1,
              outdated_at = COALESCE(outdated_at, ?),
              outdated_reason = COALESCE(outdated_reason, ?),
              insurance_push_status = CASE WHEN insurance_push_status = 'success' THEN 'needs-repush' ELSE insurance_push_status END,
              voucher_push_status = CASE WHEN voucher_push_status = 'success' THEN 'needs-repush' ELSE voucher_push_status END,
              salary_push_status = CASE WHEN salary_push_status = 'success' THEN 'needs-repush' ELSE salary_push_status END
        WHERE year = ? AND month = ? AND archived_at IS NULL AND is_outdated = 0`,
    ).run(
        outdatedAt,
        '同月已重新生成工资报账结果',
        payload.year,
        payload.month
    )
    database.prepare(
      `INSERT INTO monthly_payroll_runs (
        year, month, unit_full_name,
        active_count, survivor_count, retired_housing_count,
        salary_total, withholding_total, tax_total, actual_pay,
        active_actual_pay, survivor_actual_pay, retired_housing_actual_pay, retired_housing,
        source_salary_path, source_social_path, source_tax_path,
        insurance_import_path, voucher_import_path, salary_import_path, payroll_backpay_path,
        retired_salary_import_path, retired_backpay_path,
        report_fingerprint, tax_field, data_source_mode, report_snapshot,
        quota_match_local_summary, salary_tables_fingerprint
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
        payload.year,
        payload.month,
        payload.unitFullName,
        payload.activeCount,
        payload.survivorCount,
        payload.retiredHousingCount,
        payload.salaryTotal,
        payload.withholdingTotal,
        payload.taxTotal,
        payload.actualPay,
        payload.activeActualPay,
        payload.survivorActualPay,
        payload.retiredHousingActualPay,
        payload.retiredHousing,
        payload.sourceSalaryPath,
        payload.sourceSocialPath,
        payload.sourceTaxPath,
        payload.insuranceImportPath,
        payload.voucherImportPath,
        payload.salaryImportPath,
        payload.payrollBackpayPath,
        payload.retiredSalaryImportPath ?? null,
        payload.retiredBackpayPath ?? null,
        payload.reportFingerprint,
        payload.taxField,
        payload.dataSourceMode,
        payload.reportSnapshot ? JSON.stringify(payload.reportSnapshot) : null,
        payload.quotaMatchLocalSummary ? JSON.stringify(payload.quotaMatchLocalSummary) : null,
        salaryTablesFingerprint
    )
    database.exec('COMMIT')
  } catch (error) {
    database.exec('ROLLBACK')
    throw error
  }
  // 新记录已可靠保存；清理失败不能再向调用方报告“生成失败”诱发重复生成。
  try {
    const outdatedRows = await all<Record<string, unknown>>(database,
      `SELECT * FROM monthly_payroll_runs WHERE year = ? AND month = ? AND archived_at IS NULL AND is_outdated = 1`,
      [payload.year, payload.month])
    const outdatedRuns = outdatedRows.map(mapRunRow)
    if (outdatedRuns.length > 0) {
      const batchId = await createOperationBatch(database, {
        kind: 'monthly-payroll.replace-generated-files', targetType: 'monthly-payroll',
        targetName: `${payload.year}-${String(payload.month).padStart(2, '0')}`,
        reason: '同月重新生成工资报账结果，清理旧导出文件',
        meta: { year: payload.year, month: payload.month, replacedRunIds: oldRuns.map((run) => run.id) }
      })
      await cleanupMonthlyPayrollGeneratedFiles(database, batchId, outdatedRuns)
      await run(database, `UPDATE monthly_payroll_runs SET insurance_import_path = NULL,
        salary_import_path = NULL, payroll_backpay_path = NULL, voucher_import_path = NULL,
        retired_salary_import_path = NULL, retired_backpay_path = NULL
        WHERE year = ? AND month = ? AND archived_at IS NULL AND is_outdated = 1`, [payload.year, payload.month])
    }
  } catch (error) {
    appendMainLog('warn', 'monthly-payroll', '新报账结果已保存，但旧文件清理未完成', error)
  }
  return { appendedRunId: null }
}


/**
 * 「报表无变化、沿用上次结果」时补记指纹。
 *
 * 报表内容与上次完全相同，说明上次那条就是当前三张表算出来的结果；老记录没有指纹，
 * 或生成时的重算写回改了三张表，都在这里对齐，免得同步到另一台后被当成对不上而判过期。
 */
export async function recordRunSalaryTablesFingerprint(
  runId: number,
  salaryTablesFingerprint: string | null
): Promise<void> {
  if (!salaryTablesFingerprint) return
  const database = await getDatabase()
  await run(
    database,
    `UPDATE monthly_payroll_runs SET salary_tables_fingerprint = ?
      WHERE id = ? AND COALESCE(salary_tables_fingerprint, '') <> ?`,
    [salaryTablesFingerprint, runId, salaryTablesFingerprint]
  )
}


async function appendSocialToMonthlyPayrollRun(
  database: Awaited<ReturnType<typeof getDatabase>>,
  previousRow: Record<string, unknown>,
  previous: MonthlyPayrollRun,
  payload: MonthlyPayrollRunInput,
  salaryTablesFingerprint: string | null
): Promise<void> {
  const nextReportSnapshotJson = preserveInsuranceResults(previousRow.report_snapshot, payload.reportSnapshot)
  const nextQuotaJson = payload.quotaMatchLocalSummary ? JSON.stringify(payload.quotaMatchLocalSummary) : null
  let batchId = 0
  await run(database, 'BEGIN TRANSACTION')
  try {
    batchId = await createOperationBatch(database, {
      kind: 'monthly-payroll.append-social',
      targetType: 'monthly-payroll',
      targetName: `${payload.year}-${String(payload.month).padStart(2, '0')}`,
      reason: '社保补齐，追加更新本月工资阶段报账记录',
      meta: { runId: previous.id, year: payload.year, month: payload.month }
    })
    await logRecordSnapshots(database, {
      batchId,
      tableName: 'monthly_payroll_runs',
      action: 'update',
      rows: [previousRow]
    })
    // 只更新业务结果字段；id/created_at/推送状态/送审状态原样保留。
    // 工资导入、补发工资本次没重新生成时保留原路径（COALESCE），旧文件仅在事务提交成功后再安全清理。
    await run(
      database,
      `UPDATE monthly_payroll_runs SET
          unit_full_name = ?,
          active_count = ?, survivor_count = ?, retired_housing_count = ?,
          salary_total = ?, withholding_total = ?, tax_total = ?, actual_pay = ?,
          active_actual_pay = ?, survivor_actual_pay = ?, retired_housing_actual_pay = ?, retired_housing = ?,
          source_salary_path = COALESCE(?, source_salary_path),
          source_social_path = ?,
          source_tax_path = COALESCE(?, source_tax_path),
          insurance_import_path = ?,
          voucher_import_path = COALESCE(?, voucher_import_path),
          salary_import_path = COALESCE(?, salary_import_path),
          payroll_backpay_path = COALESCE(?, payroll_backpay_path),
          retired_salary_import_path = COALESCE(?, retired_salary_import_path),
          retired_backpay_path = COALESCE(?, retired_backpay_path),
          report_fingerprint = ?, tax_field = ?, data_source_mode = ?,
          report_snapshot = ?, quota_match_local_summary = ?,
          salary_tables_fingerprint = ?
        WHERE id = ?`,
      [
        payload.unitFullName,
        payload.activeCount,
        payload.survivorCount,
        payload.retiredHousingCount,
        payload.salaryTotal,
        payload.withholdingTotal,
        payload.taxTotal,
        payload.actualPay,
        payload.activeActualPay,
        payload.survivorActualPay,
        payload.retiredHousingActualPay,
        payload.retiredHousing,
        payload.sourceSalaryPath,
        payload.sourceSocialPath,
        payload.sourceTaxPath,
        payload.insuranceImportPath,
        payload.voucherImportPath,
        payload.salaryImportPath,
        payload.payrollBackpayPath,
        payload.retiredSalaryImportPath ?? null,
        payload.retiredBackpayPath ?? null,
        payload.reportFingerprint,
        payload.taxField,
        payload.dataSourceMode,
        nextReportSnapshotJson,
        nextQuotaJson,
        salaryTablesFingerprint,
        previous.id
      ]
    )
    await run(database, 'COMMIT')
  } catch (error) {
    await run(database, 'ROLLBACK').catch(() => undefined)
    throw error
  }
  const replacedFiles = [
    { oldPath: previous.voucherImportPath, nextPath: payload.voucherImportPath ?? null },
    { oldPath: previous.insuranceImportPath, nextPath: payload.insuranceImportPath ?? null },
    { oldPath: previous.salaryImportPath, nextPath: payload.salaryImportPath ?? null },
    { oldPath: previous.payrollBackpayPath, nextPath: payload.payrollBackpayPath ?? null },
    { oldPath: previous.retiredSalaryImportPath, nextPath: payload.retiredSalaryImportPath ?? null },
    { oldPath: previous.retiredBackpayPath, nextPath: payload.retiredBackpayPath ?? null }
  ]
  for (const { oldPath, nextPath } of replacedFiles) {
    if (!oldPath || !nextPath || oldPath === nextPath) continue
    if (!existsSync(oldPath)) continue
    try {
      if (await isFileReferencedByOtherRuns(database, oldPath, new Set([previous.id]))) {
        await logFileOperation(database, {
          batchId,
          action: 'skip-delete-generated',
          filePath: oldPath,
          fileLabel: '生成文件',
          error: '文件仍被其他工资报账记录引用'
        })
        continue
      }
      await logFileOperation(database, {
        batchId,
        action: 'delete-generated',
        filePath: oldPath,
        fileLabel: '生成文件'
      })
      await unlink(developmentCheckedPath(oldPath))
    } catch (error) {
      console.warn(`删除生成文件失败：${oldPath}`, error)
      await logFileOperation(database, {
        batchId,
        action: 'delete-generated-failed',
        filePath: oldPath,
        fileLabel: '生成文件',
        error
      })
    }
  }
  appendMainLog(
    'info',
    'monthly-payroll',
    `${payload.year}-${String(payload.month).padStart(2, '0')} 社保补齐：已追加更新到工资阶段记录 ${previous.id}，历史不新增记录`
  )
}


export async function listMonthlyPayrollRuns(): Promise<MonthlyPayrollRun[]> {
  const database = await getDatabase()
  const rows = await all<Record<string, unknown>>(
    database,
    `SELECT id, year, month, unit_full_name, active_count, survivor_count, retired_housing_count,
      salary_total, withholding_total, tax_total, actual_pay,
      active_actual_pay, survivor_actual_pay, retired_housing_actual_pay, retired_housing,
      source_salary_path, source_social_path, source_tax_path,
      insurance_import_path, voucher_import_path, salary_import_path, payroll_backpay_path,
      retired_salary_import_path, retired_backpay_path, push_file_results,
      report_fingerprint, tax_field, data_source_mode, archived_at, archive_dir, archive_manifest,
      is_outdated, outdated_at, outdated_reason,
      insurance_push_status, voucher_push_status, salary_push_status,
      insurance_pushed_at, voucher_pushed_at, salary_pushed_at,
      salary_review_status, salary_reviewed_at,
      report_snapshot,
      quota_match_local_summary,
      created_at
     FROM monthly_payroll_runs ORDER BY created_at DESC`
  )
  return attachIncompleteMonthCloseState(rows.map(mapRunRow))
}


// 历史列表精简版：不取体积巨大的 report_snapshot（整套报表 JSON），只用 json_extract 取出对账摘要。
// 历史表格的对账状态列只需要这一个小字段；点开某条报表时走 getMonthlyPayrollRunReport 懒加载完整快照。
// list-runs 有 15+ 个触发点，避免每次把所有月份的完整报表 JSON 反复 parse + 走 IPC。
export async function listMonthlyPayrollRunListItems(period?: { year: number; month: number }): Promise<MonthlyPayrollRun[]> {
  if (period !== undefined && (!Number.isSafeInteger(period?.year) || !Number.isInteger(period.month) ||
      period.month < 1 || period.month > 12)) throw new Error('无效的报账月份')
  const database = await getDatabase()
  const startedAt = Date.now()
  const rows = await all<Record<string, unknown>>(
    database,
    `SELECT id, year, month, unit_full_name, active_count, survivor_count, retired_housing_count,
      salary_total, withholding_total, tax_total, actual_pay,
      active_actual_pay, survivor_actual_pay, retired_housing_actual_pay, retired_housing,
      source_salary_path, source_social_path, source_tax_path,
      insurance_import_path, voucher_import_path, salary_import_path, payroll_backpay_path,
      retired_salary_import_path, retired_backpay_path, push_file_results,
      report_fingerprint, tax_field, data_source_mode, archived_at, archive_dir, archive_manifest,
      is_outdated, outdated_at, outdated_reason,
      insurance_push_status, voucher_push_status, salary_push_status,
      insurance_pushed_at, voucher_pushed_at, salary_pushed_at,
      salary_review_status, salary_reviewed_at,
      CASE WHEN json_valid(report_snapshot) THEN json_extract(report_snapshot, '$.reconciliation') END AS reconciliation_json,
      CASE WHEN report_snapshot IS NULL THEN 0 ELSE 1 END AS has_report_snapshot,
      quota_match_local_summary,
      created_at
     FROM monthly_payroll_runs ${period ? 'WHERE year = ? AND month = ?' : ''} ORDER BY created_at DESC`,
    period ? [period.year, period.month] : []
  )
  const items = rows.map((row) => {
    const item = mapRunRow(row)
    item.reconciliation = parseReconciliationLite(row.reconciliation_json)
    // 列表不取体积巨大的 report_snapshot，只带一个"有没有快照"的标志：
    // 同步过来的记录路径列为空但快照在，界面据此提供「重出导入文件」。
    item.hasReportSnapshot = Number(row.has_report_snapshot ?? 0) === 1
    return item
  })
  appendMainLog('info', 'perf:list-runs', `lite ${items.length} 条，耗时 ${Date.now() - startedAt}ms`)
  return attachIncompleteMonthCloseState(items)
}


async function attachIncompleteMonthCloseState(items: MonthlyPayrollRun[]): Promise<MonthlyPayrollRun[]> {
  const { hasAutomaticMonthCloseReceipt } = await import('../localSalarySnapshot')
  for (const item of items) {
    if (!item.archivedAt) item.canCancelIncompleteMonthClose = await hasAutomaticMonthCloseReceipt(item)
  }
  return items
}


export async function archiveMonthlyPayrollRun(id: number): Promise<MonthlyPayrollArchiveResult> {
  return withPayrollImportQueue(() => withExclusiveBusinessOperation('工资月结', () => archiveMonthlyPayrollRunExclusive(id)))
}


async function archiveMonthlyPayrollRunExclusive(id: number): Promise<MonthlyPayrollArchiveResult> {
  const database = await getDatabase()
  const rows = await all<Record<string, unknown>>(
    database,
    `SELECT * FROM monthly_payroll_runs WHERE id = ? LIMIT 1`,
    [id]
  )
  const runRow = rows[0]
  if (!runRow) throw new Error('未找到要月结的工资报账记录')

  const requestedRun = mapRunRow(runRow)
  if (requestedRun.archivedAt && requestedRun.archiveDir) {
    return {
      run: requestedRun,
      archiveDir: requestedRun.archiveDir,
      files: requestedRun.archiveManifest
    }
  }
  const archivedMonthRows = await all<Record<string, unknown>>(
    database,
    `SELECT * FROM monthly_payroll_runs
      WHERE year = ? AND month = ? AND archived_at IS NOT NULL
      ORDER BY archived_at DESC, created_at DESC LIMIT 1`,
    [requestedRun.year, requestedRun.month]
  )
  const archivedMonthRun = archivedMonthRows[0] ? mapRunRow(archivedMonthRows[0]) : null
  if (archivedMonthRun?.archiveDir) {
    return {
      run: archivedMonthRun,
      archiveDir: archivedMonthRun.archiveDir,
      files: archivedMonthRun.archiveManifest
    }
  }

  const finalRows = await all<Record<string, unknown>>(
    database,
    `SELECT * FROM monthly_payroll_runs
      WHERE year = ? AND month = ? AND archived_at IS NULL AND COALESCE(is_outdated, 0) = 0
      ORDER BY created_at DESC LIMIT 1`,
    [requestedRun.year, requestedRun.month]
  )
  if (!finalRows[0]) throw new Error('本月报表已过期，请重新生成报表后再月结。')
  const finalRun = mapRunRow(finalRows[0])
  if (!finalRun.sourceSocialPath || !finalRun.insuranceImportPath) {
    // 社保每月必办；只有工资阶段结果时不允许月结，避免把半成品锁成最终档案。
    throw new Error(`${finalRun.year}年${finalRun.month}月社保文件未补齐，当前只是工资阶段结果，不能月结。`)
  }
  const closingPeriod = { year: finalRun.year, month: finalRun.month }
  // 普通工资月结不要求“验收比对”或额外按钮。只核对三张工资表没有混月；
  // 先做无副作用的文件有效性检查，确保缺件或 0 字节必办件在结转历史与创建批次前被拦截。
  const worksheetPeriodState = await inspectMonthCloseWorksheetPeriods(database, closingPeriod)
  const worksheetPeriodDecision = assertMonthCloseWorksheetState(worksheetPeriodState, closingPeriod)
  await readPayrollDeductionClassifications()
  const completedArchiveMoves = await readCompletedArchiveMoves(
    database,
    finalRun.year,
    finalRun.month
  )
  const moveSpecs: Array<{
    sourcePath: string | null
    label: string
    required?: boolean
    archiveNameSourcePath?: string
  }> = [
    {
      sourcePath: finalRun.reportSnapshot?.sourceSalaryOriginalPath ?? null,
      label: '原始工资表',
      archiveNameSourcePath: finalRun.sourceSalaryPath ?? undefined
    },
    {
      sourcePath: finalRun.sourceSalaryPath,
      label: finalRun.reportSnapshot?.sourceSalaryOriginalPath ? '写入个税工资表' : '工资表'
    },
    { sourcePath: finalRun.sourceSocialPath, label: '社保', required: true },
    { sourcePath: finalRun.sourceTaxPath, label: '个税' },
    { sourcePath: finalRun.insuranceImportPath, label: '保险导入', required: true },
    { sourcePath: finalRun.salaryImportPath, label: '工资导入' },
    { sourcePath: finalRun.payrollBackpayPath, label: '补发工资' },
    { sourcePath: finalRun.voucherImportPath, label: '凭证' },
    { sourcePath: finalRun.retiredSalaryImportPath, label: '退休房补变动' },
    { sourcePath: finalRun.retiredBackpayPath, label: '退休补发' }
  ]
  const missingRequiredLabels: string[] = []
  const missingRegisteredLabels: string[] = []
  for (const spec of moveSpecs) {
    if (!spec.sourcePath) {
      if (spec.required) missingRequiredLabels.push(spec.label)
      continue
    }
    const sourceHealth = inspectArchiveFileHealth(spec.sourcePath)
    if (sourceHealth.ok) continue
    const completedTarget = findCompletedArchiveTarget(completedArchiveMoves, spec.sourcePath, spec.label)
    if (completedTarget) {
      const completedHealth = inspectArchiveFileHealth(completedTarget)
      if (completedHealth.ok) continue
      const issue = `${spec.label}（${basename(completedTarget)}：${completedHealth.reason}）`
      if (spec.required) missingRequiredLabels.push(issue)
      else missingRegisteredLabels.push(issue)
      continue
    }
    const issue = `${spec.label}（${basename(spec.sourcePath)}：${sourceHealth.reason}）`
    if (spec.required) missingRequiredLabels.push(issue)
    else missingRegisteredLabels.push(issue)
  }
  if (missingRequiredLabels.length > 0) {
    throw new Error(
      `${finalRun.year}年${finalRun.month}月必办社保文件缺失或无效：${missingRequiredLabels.join('、')}，无法月结，请补齐或重新生成报表后再试。`
    )
  }
  if (missingRegisteredLabels.length > 0) {
    throw new Error(
      `${finalRun.year}年${finalRun.month}月已登记的报账文件缺失或无效：${missingRegisteredLabels.join('、')}，为防止静默丢失已停止月结，请核实文件或重新生成报表后再试。`
    )
  }
  const { saveAutomaticMonthCloseHistory } = await import('../localSalarySnapshot')
  const automaticHistory = await saveAutomaticMonthCloseHistory(
    closingPeriod,
    worksheetPeriodDecision === 'to'
  )
  const temporaryMonthClose = await readTemporaryMonthCloseReceipt(closingPeriod)
  await assertTemporaryMonthCloseCanReverse(closingPeriod)
  if (worksheetPeriodDecision === 'to' && temporaryMonthClose && !temporaryMonthClose.advanced) {
    throw new Error('正式工资已推进但临时工资缺少同一事务的结转留痕，不能继续月结。')
  }
  const archiveDir = monthlyPayrollArchiveDir(finalRun)
  mkdirSync(developmentCheckedPath(archiveDir), { recursive: true })
  const archiveDate = dateStamp()
  const monthRows = await all<Record<string, unknown>>(
    database,
    `SELECT * FROM monthly_payroll_runs
     WHERE year = ? AND month = ? AND archived_at IS NULL`,
    [finalRun.year, finalRun.month]
  )
  const monthRuns = monthRows.map(mapRunRow)
  const outdatedRuns = monthRuns.filter((run) => run.id !== finalRun.id)
  const operationBatchId = await createOperationBatch(database, {
    kind: 'monthly-payroll.archive-month',
    targetType: 'monthly-payroll',
    targetName: `${finalRun.year}-${String(finalRun.month).padStart(2, '0')}`,
    reason: '工资报账月结归档',
    meta: {
      id: finalRun.id,
      requestedId: id,
      year: finalRun.year,
      month: finalRun.month,
      archiveDir,
      temporaryMonthClose,
      automaticHistory: {
        enabled: automaticHistory.enabled,
        created: automaticHistory.created,
        alreadySealed: automaticHistory.alreadySealed,
        rowCount: automaticHistory.result?.rowCount ?? 0
      }
    }
  })
  await logRecordSnapshots(database, {
    batchId: operationBatchId,
    tableName: 'monthly_payroll_runs',
    action: 'archive',
    rows: monthRows
  })
  await cleanupMonthlyPayrollGeneratedFiles(database, operationBatchId, outdatedRuns)

  const movedPaths: Array<string | null> = []
  for (const spec of moveSpecs) {
    movedPaths.push(
      await moveArchiveFile(
        database,
        operationBatchId,
        spec.sourcePath,
        archiveDir,
        spec.label,
        archiveDate,
        spec.archiveNameSourcePath,
        findCompletedArchiveTarget(completedArchiveMoves, spec.sourcePath, spec.label)
      )
    )
  }
  const [
    archivedOriginalSalaryPath,
    archivedSalaryPath,
    archivedSocialPath,
    archivedTaxPath,
    archivedInsuranceImportPath,
    archivedSalaryImportPath,
    archivedPayrollBackpayPath,
    archivedVoucherImportPath,
    archivedRetiredSalaryImportPath,
    archivedRetiredBackpayPath
  ] = movedPaths
  const archivedFiles = [
    archivedOriginalSalaryPath,
    archivedSalaryPath,
    archivedSocialPath,
    archivedTaxPath,
    archivedInsuranceImportPath,
    archivedSalaryImportPath,
    archivedPayrollBackpayPath,
    archivedVoucherImportPath,
    archivedRetiredSalaryImportPath,
    archivedRetiredBackpayPath
  ].filter((item): item is string => Boolean(item))
  const archivedGeneratedPaths = {
    insuranceImportPath: archivedInsuranceImportPath ?? finalRun.insuranceImportPath,
    salaryImportPath: archivedSalaryImportPath ?? finalRun.salaryImportPath,
    payrollBackpayPath: archivedPayrollBackpayPath ?? finalRun.payrollBackpayPath,
    voucherImportPath: archivedVoucherImportPath ?? finalRun.voucherImportPath,
    retiredSalaryImportPath: archivedRetiredSalaryImportPath ?? finalRun.retiredSalaryImportPath,
    retiredBackpayPath: archivedRetiredBackpayPath ?? finalRun.retiredBackpayPath,
    sourceSalaryOriginalPath: archivedOriginalSalaryPath ?? finalRun.reportSnapshot?.sourceSalaryOriginalPath ?? null
  }

  const archivedAt = new Date().toISOString()
  // 若三张表已经在上一次中途执行中推进到下月，本次只补做文件归档，不能再次清理下月数据。
  let periodAdvance: MonthlyPayrollWorksheetPeriodAdvance
  if (worksheetPeriodDecision === 'to') {
    periodAdvance = {
      from: closingPeriod,
      to: nextPayrollPeriod(closingPeriod),
      worksheetRows: worksheetPeriodState.map((item) => ({
        worksheetName: item.worksheetName,
        rowCount: 0
      }))
    }
  } else {
    await run(database, 'BEGIN TRANSACTION')
    try {
      await clearMonthCloseAdjustmentFields(database, operationBatchId)
      periodAdvance = await advanceMonthCloseWorksheetPeriods(database, operationBatchId, closingPeriod)
      await advanceTemporaryMonthClose(closingPeriod, operationBatchId)
      await run(database, 'COMMIT')
    } catch (error) {
      await run(database, 'ROLLBACK').catch(() => undefined)
      throw error
    }
  }

  const manifestPath = uniqueArchivePath(archiveDir, `清单_${archiveDate}.json`)
  const manifestFiles = [...archivedFiles, manifestPath]
  await writeFile(
    manifestPath,
    JSON.stringify(
      {
        year: finalRun.year,
        month: finalRun.month,
        unitFullName: finalRun.unitFullName,
        archivedAt,
        archiveDir,
        files: manifestFiles,
        periodAdvance,
        automaticHistory,
        totals: {
          activeCount: finalRun.activeCount,
          survivorCount: finalRun.survivorCount,
          retiredHousingCount: finalRun.retiredHousingCount,
          salaryTotal: finalRun.salaryTotal,
          withholdingTotal: finalRun.withholdingTotal,
          taxTotal: finalRun.taxTotal,
          actualPay: finalRun.actualPay,
          activeActualPay: finalRun.activeActualPay,
          survivorActualPay: finalRun.survivorActualPay,
          retiredHousingActualPay: finalRun.retiredHousingActualPay,
          retiredHousing: finalRun.retiredHousing
        }
      },
      null,
      2
    ),
    'utf8'
  )
  archivedFiles.push(manifestPath)

  // 将本次归档状态写入与过期运行路径清理合并在同一事务，避免半提交留下悬空路径。
  await run(database, 'BEGIN TRANSACTION')
  try {
    await run(
      database,
      `UPDATE monthly_payroll_runs
         SET archived_at = ?,
             archive_dir = ?,
             archive_manifest = ?,
             insurance_import_path = ?,
             salary_import_path = ?,
             payroll_backpay_path = ?,
             voucher_import_path = ?,
             retired_salary_import_path = ?,
             retired_backpay_path = ?,
             report_snapshot = ?
       WHERE id = ?`,
      [
        archivedAt,
        archiveDir,
        JSON.stringify(archivedFiles),
        archivedGeneratedPaths.insuranceImportPath,
        archivedGeneratedPaths.salaryImportPath,
        archivedGeneratedPaths.payrollBackpayPath,
        archivedGeneratedPaths.voucherImportPath,
        archivedGeneratedPaths.retiredSalaryImportPath,
        archivedGeneratedPaths.retiredBackpayPath,
        stringifyReportSnapshotWithArchivePaths(finalRun.reportSnapshot, archivedGeneratedPaths),
        finalRun.id
      ]
    )
    await run(
      database,
      `UPDATE monthly_payroll_runs
          SET insurance_import_path = NULL,
              salary_import_path = NULL,
              payroll_backpay_path = NULL,
              voucher_import_path = NULL,
              retired_salary_import_path = NULL,
              retired_backpay_path = NULL
        WHERE year = ? AND month = ? AND archived_at IS NULL AND is_outdated = 1`,
      [finalRun.year, finalRun.month]
    )
    await run(database, 'COMMIT')
  } catch (error) {
    await run(database, 'ROLLBACK').catch(() => undefined)
    await unlink(manifestPath).catch(() => undefined)
    throw error
  }

  const updatedRows = await all<Record<string, unknown>>(
    database,
    `SELECT * FROM monthly_payroll_runs WHERE id = ? LIMIT 1`,
    [finalRun.id]
  )
  return {
    run: mapRunRow(updatedRows[0]),
    archiveDir,
    files: archivedFiles,
    periodAdvance
  }
}


export async function cancelMonthlyPayrollMonthClose(id: number): Promise<MonthlyPayrollRun> {
  return withPayrollImportQueue(() => withExclusiveBusinessOperation('撤销月结', () => cancelMonthlyPayrollMonthCloseExclusive(id)))
}


async function cancelMonthlyPayrollMonthCloseExclusive(id: number): Promise<MonthlyPayrollRun> {
  const database = await getDatabase()
  const rows = await all<Record<string, unknown>>(
    database,
    `SELECT * FROM monthly_payroll_runs WHERE id = ? LIMIT 1`,
    [id]
  )
  if (!rows[0]) throw new Error('未找到要取消月结的工资报账记录')
  const targetRun = mapRunRow(rows[0])
  if (!targetRun.archivedAt) return cancelIncompleteMonthClose(database, targetRun)
  const archiveBatch = await latestArchiveOperationBatch(database, targetRun.year, targetRun.month)
  const monthRows = await all<Record<string, unknown>>(
    database,
    `SELECT * FROM monthly_payroll_runs
     WHERE year = ? AND month = ? AND archived_at IS NOT NULL`,
    [targetRun.year, targetRun.month]
  )
  await assertMonthCloseCanBeReversed(database, targetRun.year, targetRun.month)
  const monthRunList = monthRows.map(mapRunRow)
  const completedArchiveMoves = await readCompletedArchiveMoves(
    database,
    targetRun.year,
    targetRun.month
  )
  // 先恢复月结时前滚过且未被后续导入修改的期间；随后恢复补发/补扣并重算，避免
  // 重算刷新 md_updated_at 后把所有期间恢复都误判成冲突。
  let operationBatchId = 0
  await run(database, 'BEGIN TRANSACTION')
  try {
    await assertMonthCloseCanBeReversed(database, targetRun.year, targetRun.month)
    operationBatchId = await createOperationBatch(database, {
      kind: 'monthly-payroll.cancel-month-close',
      targetType: 'monthly-payroll',
      targetName: `${targetRun.year}-${String(targetRun.month).padStart(2, '0')}`,
      reason: '取消月结并清理生成文件',
      meta: { id, year: targetRun.year, month: targetRun.month }
    })
    await logRecordSnapshots(database, {
      batchId: operationBatchId,
      tableName: 'monthly_payroll_runs',
      action: 'cancel-archive',
      rows: monthRows
    })
    await restoreMonthCloseWorksheetPeriods(database, operationBatchId, targetRun.year, targetRun.month)
    await restoreMonthCloseAdjustmentFields(database, operationBatchId, targetRun.year, targetRun.month)
    // 提交前只复制源文件，任何失败都保留完整归档，供重试或继续查看。
    await restoreMonthlyPayrollSourceFiles(monthRunList, completedArchiveMoves, true)
    if (archiveBatchManagesAutomaticHistory(archiveBatch)) {
      const { removeAutomaticMonthCloseHistory } = await import('../localSalarySnapshot')
      await removeAutomaticMonthCloseHistory({ year: targetRun.year, month: targetRun.month }, operationBatchId)
    }

    await run(
      database,
      `UPDATE monthly_payroll_runs
         SET archived_at = NULL, archive_dir = NULL, archive_manifest = NULL,
             insurance_import_path = NULL, salary_import_path = NULL,
             payroll_backpay_path = NULL, voucher_import_path = NULL,
             retired_salary_import_path = NULL, retired_backpay_path = NULL
       WHERE year = ? AND month = ?`,
      [targetRun.year, targetRun.month]
    )

    await run(database, 'COMMIT')
  } catch (error) {
    await run(database, 'ROLLBACK').catch(() => undefined)
    throw error
  }

  // 数据库已解除月结后才删除归档。清理失败不把已成功的反月结误报为失败。
  try {
    await cleanupMonthlyPayrollGeneratedFiles(database, operationBatchId, monthRunList)
    await cleanupPartiallyArchivedGeneratedFiles(database, operationBatchId, completedArchiveMoves)
  } catch (error) {
    appendMainLog('warn', 'monthly-payroll.cancel-month-close', '反月结已完成，部分旧归档文件未清理：' + String(error))
  }
  const updatedRows = await all<Record<string, unknown>>(
    database,
    `SELECT * FROM monthly_payroll_runs WHERE id = ? LIMIT 1`,
    [id]
  )
  return mapRunRow(updatedRows[0])
}


async function cancelIncompleteMonthClose(database: Awaited<ReturnType<typeof getDatabase>>, target: MonthlyPayrollRun): Promise<MonthlyPayrollRun> {
  const { hasAutomaticMonthCloseReceipt, removeAutomaticMonthCloseHistory } = await import('../localSalarySnapshot')
  const period = { year: target.year, month: target.month }
  const assertRecoverable = async () => {
    const archived = await all(database, 'SELECT id FROM monthly_payroll_runs WHERE year=? AND month=? AND archived_at IS NOT NULL', [target.year, target.month])
    if (archived.length) throw new Error('该月已经完成，不能按未完成月结撤销。')
    const decision = assertMonthCloseWorksheetState(await inspectMonthCloseWorksheetPeriods(database, period), period)
    if (decision === 'to') await assertMonthCloseCanBeReversed(database, target.year, target.month)
    await assertTemporaryMonthCloseCanReverse(period)
    if (!await hasAutomaticMonthCloseReceipt(period)) throw new Error('缺少本机未完成月结的可靠留痕，请保留备份交维护核对，不能自动删除历史。')
  }
  await assertRecoverable()
  const monthRows = await all<Record<string, unknown>>(database, 'SELECT * FROM monthly_payroll_runs WHERE year=? AND month=?', [target.year, target.month])
  const moves = await readCompletedArchiveMoves(database, target.year, target.month)
  let batchId = 0
  await run(database, 'BEGIN TRANSACTION')
  try {
    await assertRecoverable()
    batchId = await createOperationBatch(database, { kind: 'monthly-payroll.cancel-incomplete', targetType: 'monthly-payroll',
      targetName: monthlyPayrollOperationTargetName(target.year, target.month), reason: '撤销未完成月结，保留当前工资，重新生成报表' })
    await logRecordSnapshots(database, { batchId, tableName: 'monthly_payroll_runs', action: 'cancel-archive', rows: monthRows })
    // 保留归档原件；复制失败时历史及恢复留痕均保持不变，可重试。
    await restoreMonthlyPayrollSourceFiles(monthRows.map(mapRunRow), moves, true)
    if (assertMonthCloseWorksheetState(await inspectMonthCloseWorksheetPeriods(database, period), period) === 'to') {
      await restoreMonthCloseWorksheetPeriods(database, batchId, target.year, target.month)
      await restoreMonthCloseAdjustmentFields(database, batchId, target.year, target.month)
    }
    await removeAutomaticMonthCloseHistory(period, batchId)
    await run(database, 'UPDATE monthly_payroll_runs SET is_outdated=1 WHERE year=? AND month=?', [target.year, target.month])
    await run(database, 'COMMIT')
  } catch (error) {
    await run(database, 'ROLLBACK')
    throw error
  }
  // 事务提交且源文件已复制回原位后，再清理本轮半成品归档文件与空目录，不误删未恢复的源文件。
  await cleanupPartiallyArchivedGeneratedFiles(database, batchId, moves)
  await cleanupPartiallyArchivedRestoredSources(database, batchId, moves, monthlyPayrollArchiveDir(target))
  return { ...target, isOutdated: true, canCancelIncompleteMonthClose: false }
}


export async function deleteMonthlyPayrollRun(id: number): Promise<boolean> {
  return withExclusiveBusinessOperation('删除工资报账记录', async () => {
    const database = await getDatabase()
    const rows = await all<Record<string, unknown>>(
      database,
      `SELECT * FROM monthly_payroll_runs WHERE id = ? LIMIT 1`,
      [id]
    )
    if (!rows.length) return false
    const current = rows[0]
    if (current.archived_at) {
      throw new Error('已月结归档的工资报账记录不能删除')
    }
    const nonDeletablePushStatuses = new Set(['queued', 'unknown', 'success', 'needs-repush'])
    const pushStatuses = [
      String(current.insurance_push_status ?? ''),
      String(current.voucher_push_status ?? ''),
      String(current.salary_push_status ?? '')
    ]
    const fileResults = parsePushFileResults(current.push_file_results)
    const hasProtectedFilePush = fileResults.some(
      (item) => item.outcome === 'success' || item.outcome === 'unknown'
    )
    if (
      pushStatuses.some((status) => nonDeletablePushStatuses.has(status)) ||
      hasProtectedFilePush ||
      String(current.salary_review_status ?? '') === 'success'
    ) {
      throw new Error('该工资报账记录已推送、正在推送或处于待人工核实状态，为防止重复记账或重发，不能删除')
    }
    const candidateFiles = [
      current.voucher_import_path,
      current.insurance_import_path,
      current.salary_import_path,
      current.payroll_backpay_path,
      current.retired_salary_import_path,
      current.retired_backpay_path
    ].filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
    await run(database, 'BEGIN TRANSACTION')
    try {
      const batchId = await createOperationBatch(database, {
        kind: 'monthly-payroll.delete-run',
        targetType: 'monthly-payroll-run',
        targetName: String(id),
        reason: '删除工资报账历史记录',
        meta: { id }
      })
      await logRowsBeforeDelete(database, {
        batchId,
        tableName: 'monthly_payroll_runs',
        action: 'delete',
        whereSql: '"id" = ?',
        params: [id]
      })
      const latest = await all<{ report_snapshot: string | null }>(database, 'SELECT report_snapshot FROM monthly_payroll_runs WHERE id=?', [id])
      assertInsuranceResultDeletable(latest[0]?.report_snapshot)
      await run(database, `DELETE FROM monthly_payroll_runs WHERE id = ?`, [id])
      await run(database, 'COMMIT')
    } catch (error) {
      await run(database, 'ROLLBACK')
      throw error
    }
    for (const filePath of candidateFiles) {
      if (!existsSync(filePath)) continue
      try {
        if (await isFileReferencedByOtherRuns(database, filePath, new Set([id]))) continue
        await unlink(developmentCheckedPath(filePath))
      } catch (error) {
        console.warn(`删除报账记录导出文件失败：${filePath}`, error)
      }
    }
    return true
  })
}


export async function updateMonthlyPayrollPushStatus(
  id: number,
  target: MonthlyPayrollPushTarget,
  status: MonthlyPayrollPushStatus
): Promise<MonthlyPayrollRun> {
  const database = await getDatabase()
  const columns: Record<MonthlyPayrollPushTarget, { status: string; pushedAt: string }> = {
    insurance: { status: 'insurance_push_status', pushedAt: 'insurance_pushed_at' },
    voucher: { status: 'voucher_push_status', pushedAt: 'voucher_pushed_at' },
    salary: { status: 'salary_push_status', pushedAt: 'salary_pushed_at' }
  }
  const { status: statusColumn, pushedAt: pushedAtColumn } = columns[target]
  const pushedAt = status === 'success' ? new Date().toISOString() : null
  await run(
    database,
    `UPDATE monthly_payroll_runs
        SET ${statusColumn} = ?,
            ${pushedAtColumn} = CASE WHEN ? IS NULL THEN ${pushedAtColumn} ELSE ? END
      WHERE id = ?`,
    [status, pushedAt, pushedAt, id]
  )
  const rows = await all<Record<string, unknown>>(
    database,
    `SELECT * FROM monthly_payroll_runs WHERE id = ? LIMIT 1`,
    [id]
  )
  if (!rows[0]) throw new Error('未找到工资报账记录')
  return mapRunRow(rows[0])
}


// 工资自动送审完成后回写。分两次报（先工资后社保）时，第二次“全部推送”据此跳过重复送审。
export async function updateMonthlyPayrollReviewStatus(
  id: number,
  status: MonthlyPayrollReviewStatus
): Promise<MonthlyPayrollRun> {
  const database = await getDatabase()
  const reviewedAt = status === 'success' ? new Date().toISOString() : null
  await run(
    database,
    `UPDATE monthly_payroll_runs
        SET salary_review_status = ?,
            salary_reviewed_at = CASE WHEN ? IS NULL THEN salary_reviewed_at ELSE ? END
      WHERE id = ?`,
    [status, reviewedAt, reviewedAt, id]
  )
  const rows = await all<Record<string, unknown>>(
    database,
    `SELECT * FROM monthly_payroll_runs WHERE id = ? LIMIT 1`,
    [id]
  )
  if (!rows[0]) throw new Error('未找到工资报账记录')
  return mapRunRow(rows[0])
}


export async function assertMonthlyPayrollRunPushable(
  id: number
): Promise<MonthlyPayrollPushGuardResult> {
  const database = await getDatabase()
  const rows = await all<Record<string, unknown>>(
    database,
    `SELECT * FROM monthly_payroll_runs WHERE id = ? LIMIT 1`,
    [id]
  )
  if (!rows[0]) {
    return { ok: false, reason: '未找到工资报账记录' }
  }
  const run = mapRunRow(rows[0])
  if (run.isOutdated) {
    return { ok: false, reason: '这条报账记录已过期，请使用最新生成的记录重新推送' }
  }
  const reconciliation = run.reportSnapshot?.reconciliation ?? null
  if (!reconciliation) {
    return {
      ok: false,
      reason: '这条报账记录没有自动复核结果，请重新生成报表后再推送。',
      reconciliation
    }
  }
  // 白名单：只放行 passed 和 warning，其余状态（failed、not_run 及以后新增的状态）一律拦下。
  // warning 是"提醒"，例如个税文件里有不在在职工资表的临时人员，金额已核对正确，不能因此
  // 挡住工资/保险/凭证推送（对 warning 的处理与生成侧 monthlyPayroll.ts 一致）。
  // 注意：warning 是整体放行的，以后在复核里新增任何 warning 类型都会自动不挡推送，
  // 新增前要确认这是否符合预期；不该放行的问题应记为 error。
  if (reconciliation.status !== 'passed' && reconciliation.status !== 'warning') {
    const firstIssue = reconciliation.issues.find((issue) => issue.severity === 'error') ??
      reconciliation.issues[0]
    return {
      ok: false,
      reason: firstIssue?.message ?? reconciliation.summary,
      reconciliation
    }
  }
  return { ok: true }
}


/**
 * 按需把一条月结记录的四个一体化导入文件落到本机。
 * 主要场景：另一台机器通过统一同步拿到了这条记录（report_snapshot 会同步、路径列不会），
 * 推送一体化前先用这个把文件重出来，推送链路就不用改。
 */
export async function ensureMonthlyPayrollImportFiles(
  id: number
): Promise<MonthlyPayrollImportFileResult> {
  const database = await getDatabase()
  const rows = await all<Record<string, unknown>>(
    database,
    `SELECT * FROM monthly_payroll_runs WHERE id = ? LIMIT 1`,
    [id]
  )
  const payrollRun = rows[0] ? mapRunRow(rows[0]) : null
  if (!payrollRun) throw new Error('未找到该工资报账记录')
  const before = payrollRun.reportSnapshot
  if (before && !payrollRun.archivedAt) {
    const updated = await refreshInsuranceBackpaySnapshot(id, payrollRun.unitFullName, payrollRun.year, payrollRun.month, before)
    if (JSON.stringify(updated) !== JSON.stringify(before)) payrollRun.payrollBackpayPath = null
    payrollRun.reportSnapshot = updated
  }
  return rebuildMonthlyPayrollImportFiles(payrollRun, payrollRun.reportSnapshot ?? null)
}


export async function getMonthlyPayrollRunById(id: number): Promise<MonthlyPayrollRun | null> {
  const database = await getDatabase()
  const rows = await all<Record<string, unknown>>(
    database,
    `SELECT * FROM monthly_payroll_runs WHERE id = ? LIMIT 1`,
    [id]
  )
  return rows[0] ? mapRunRow(rows[0]) : null
}


export function resolvePayrollPeriod(input?: MonthlyPayrollWorkflowInput): { year: number; month: number } {
  const today = new Date()
  return {
    year: input?.year ?? today.getFullYear(),
    month: input?.month ?? today.getMonth() + 1
  }
}


export async function isMonthlyPayrollMonthArchived(year: number, month: number): Promise<boolean> {
  const database = await getDatabase()
  const rows = await all<{ count: number }>(
    database,
    `SELECT COUNT(*) AS count
       FROM monthly_payroll_runs
      WHERE year = ? AND month = ? AND archived_at IS NOT NULL`,
    [year, month]
  )
  return (rows[0]?.count ?? 0) > 0
}


export async function findSameMonthlyPayrollRun(
  year: number,
  month: number,
  reportFingerprint: string,
  dataSourceMode?: MonthlyPayrollDataSourceMode
): Promise<MonthlyPayrollRun | null> {
  const database = await getDatabase()
  const rows = await all<Record<string, unknown>>(
    database,
    `SELECT * FROM monthly_payroll_runs
     WHERE year = ? AND month = ? AND report_fingerprint = ?
       AND COALESCE(data_source_mode, 'salary-workbook') = ?
       AND COALESCE(is_outdated, 0) = 0
     ORDER BY created_at DESC LIMIT 1`,
    [year, month, reportFingerprint, normalizeMonthlyPayrollDataSourceMode(dataSourceMode)]
  )
  return rows[0] ? mapRunRow(rows[0]) : null
}


export async function findMonthlyPayrollSourceSalaryOriginalPath(
  year: number,
  month: number,
  sourceSalaryPath: string
): Promise<string | null> {
  const database = await getDatabase()
  const rows = await all<Record<string, unknown>>(
    database,
    `SELECT report_snapshot
       FROM monthly_payroll_runs
      WHERE year = ? AND month = ? AND source_salary_path = ?
        AND report_snapshot IS NOT NULL
      ORDER BY id DESC LIMIT 20`,
    [year, month, sourceSalaryPath]
  )
  for (const row of rows) {
    const snapshot = parseReportSnapshot(row.report_snapshot)
    const originalPath = snapshot?.sourceSalaryOriginalPath
    if (originalPath && existsSync(originalPath)) return originalPath
  }
  return null
}
