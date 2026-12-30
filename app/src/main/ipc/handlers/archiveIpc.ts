import { dialog, shell, type IpcMain } from 'electron'
import { basename, join } from 'node:path'
import { readFileSync } from 'node:fs'
import {
  archiveImportFolder,
  archiveOriginalsRoot,
  businessImportRoot,
  dataOutputRoot,
  dataRoot,
  desktopInstallRoot,
  payrollInstance,
  salaryOutputRoot
} from '../../config/paths'
import { closeDatabase, getDatabase, getDatabasePath } from '../../db/connection'
import { getCurrentAuthSession } from '../../core/auth/authService'
import { hasPermission } from '../../core/permissions/permissions'
import { readUnitSettings } from '../../services/unitSettings'
import { getBackupFolder } from '../../services/backup'
import { runAutomaticArchiveBackup } from '../../services/archiveAutomaticBackup'
import { withBusinessOperation, withExclusiveBusinessOperation } from '../../services/businessOperationGate'
import {
  ARCHIVE_BACKUP_EXTENSION,
  createArchiveOfflineBackup,
  restoreArchiveOfflineBackup,
  type RestoreArchiveOfflineBackupMode
} from '../../services/archiveBackup'
import {
  cancelArchiveBatchOcr,
  cancelArchiveOcrJob,
  getArchiveOcrEngineStatus,
  runArchiveBatchOcr,
  runArchivePageOcr
} from '../../services/archiveOcrService'
import { recomputeArchivePagesRules } from '../../services/archiveRuleRecomputeService'
import {
  lookupArchiveForSalaryPerson,
  queryArchivePersonHistoryMatch,
  rebuildArchiveMatchIndex
} from '../../services/archiveHistoryMatch'
import {
  batchCreateArchivePeopleFromCandidates,
  buildArchiveAuditSummary,
  confirmArchiveBinding,
  confirmArchivePagePerspectiveReview,
  createArchivePerson,
  deleteArchivePages,
  ensureArchiveUnit,
  getArchiveOverview,
  getArchivePageDetail,
  getArchivePersonTimeline,
  importArchiveBatchFiles,
  listArchiveBatches,
  listArchiveBatchPages,
  listArchivePeople,
  listSalaryCandidatePeople,
  markArchiveRowVoided,
  readArchiveFilePreview,
  recordArchiveEvent,
  recordArchiveOcrRun,
  revokeArchiveBinding,
  saveArchiveBatchMetadata,
  saveArchivePageYearOverride,
  setArchivePagesDiscarded,
  saveArchiveReviewRevision
} from '../../services/archiveService'
import {
  assignArchiveRowTeacher,
  autoMatchArchivePageRows,
  buildSchoolTeacherIndex,
  dismissSuspectedVoidAndRematch,
  fixArchiveRowAndRematch,
  getEnrichedArchivePageDetail,
  setArchiveRowLocalOnly
} from '../../services/archiveAutoMatchService'
import {
  getArchiveWatcherStatus,
  enqueueImportedArchiveOcr,
  importDroppedArchiveImages,
  resumeArchiveImportWatcherAfterRestore,
  scanArchiveWatchFolderNow,
  setArchiveWatcherEnabled,
  stageFilesIntoImportFolder,
  suspendArchiveImportWatcherForRestore,
  writeDroppedFilesIntoImportFolder
} from '../../services/archiveImportWatcher'
import {
  computePageWhitelistMaskLayout,
  exportArchivePublishVerificationPackage,
  getArchiveBatchPublishState,
  publishArchiveBatch,
  recallArchiveBatch
} from '../../services/archivePublishService'
import {
  connectArchiveHubByLicense,
  getArchiveHubStatus,
  loginArchiveHubUser,
  listArchiveAutomaticSyncTargets,
  logoutArchiveHubUser,
  publishArchivePageToHub,
  recallArchiveBatchFromHub,
  saveArchiveHubConfig
} from '../../services/archiveHubSyncService'
import {
  exportArchiveRosterExcel,
  queryArchivePersonRecords,
  queryArchiveRosterPage
} from '../../services/archiveRosterExportService'
import {
  extractArchiveBatchForPayroll,
  getArchivePayrollYearReadiness,
  invalidateArchiveBridgeReadinessCache
} from '../../services/archivePayrollBridgeService'
import type {
  ArchiveAuditSummary,
  ArchiveAutoMatchSummary,
  ArchiveBatchCreatePeopleResult,
  ArchiveBatchCreatePersonItem,
  ArchiveBatchImportResult,
  ArchiveBatchMetadata,
  ArchiveBatchOcrResult,
  ArchiveBatchPayrollSummary,
  ArchiveBatchPublishState,
  ArchiveBatchSummary,
  ArchiveConfirmBindingInput,
  ArchiveCreatePersonInput,
  ArchiveDropImportItem,
  ArchiveExportPublishPackageResult,
  ArchiveHubConnectionConfig,
  ArchiveHubLoginInput,
  ArchiveHubPublishPageInput,
  ArchiveHubPublishPageResult,
  ArchiveHubRecallBatchResult,
  ArchiveHubSaveConfigInput,
  ArchiveImportWatcherStatus,
  ArchiveOcrEngineStatus,
  ArchiveOfflineExportResult,
  ArchiveOfflineRestoreResult,
  ArchiveOriginalPreview,
  ArchiveOverview,
  ArchivePageDetail,
  ArchivePageOcrResult,
  ArchivePageSummary,
  ArchivePageWhitelistMaskLayout,
  ArchivePayrollYearReadiness,
  ArchivePersonHistoryMatchReport,
  ArchivePersonRecordsResult,
  ArchivePersonSummary,
  ArchivePersonTimeline,
  ArchiveRebuildMatchIndexResult,
  ArchiveRecomputeRulesInput,
  ArchiveRecomputeRulesResult,
  ArchiveRecordEventInput,
  ArchiveRevokeBindingInput,
  ArchiveRosterExportResult,
  ArchiveRosterTableQuery,
  ArchiveRosterTableResult,
  ArchiveRowKind,
  ArchiveRowRevisionItem,
  ArchiveSalaryCandidatePerson,
  ArchiveSalaryPersonLookupInput,
  ArchiveSalaryPersonLookupResult,
  ArchiveSaveRevisionInput,
  ArchiveStageImportFolderResult,
  ArchiveTeacherCandidate,
  ArchiveUpdateBatchMetaInput,
  ArchiveUpdatePageYearInput
} from '../../../shared/archiveTypes'

function getForbiddenRoots(): string[] {
  return [dataRoot, businessImportRoot, salaryOutputRoot, dataOutputRoot, desktopInstallRoot, archiveImportFolder]
}

function resolveSessionActor(): string {
  const session = getCurrentAuthSession()
  if (!session.authenticated) {
    throw new Error('请先登录后再执行工资档案操作。')
  }
  const actor = String(session.displayName || session.username || '').trim()
  if (!actor) throw new Error('当前登录会话缺少有效用户名。')
  return actor
}

async function resolveCurrentArchiveUnit() {
  const [database, unitSettings] = await Promise.all([getDatabase(), readUnitSettings()])
  const unitKey = String(unitSettings.unitImportCode || unitSettings.unitFullName || '').trim()
  if (!unitKey) {
    throw new Error('请先在「单位设置」中填写单位全称或预算编码，再使用工资档案模块。')
  }
  const unit = ensureArchiveUnit(database, unitKey)
  return { database, unit }
}

function parsePageNoFromFileName(fileName: string): number | undefined {
  const stem = fileName.replace(/\.[^.]+$/, '')
  const match = stem.match(/(?:^|[^\d])(\d{1,4})$/)
  if (!match) return undefined
  const num = Number(match[1])
  return Number.isInteger(num) && num > 0 ? num : undefined
}

export function registerArchiveIpc(ipcMain: Pick<IpcMain, 'handle'>): void {
  ipcMain.handle('payroll-archive:auto-sync-targets', async () => {
    const { database, unit } = await resolveCurrentArchiveUnit()
    return listArchiveAutomaticSyncTargets(database, unit.unitId, unit.unitKey)
  })
  ipcMain.handle('payroll-archive:auto-backup', async () => {
    const { database } = await resolveCurrentArchiveUnit()
    return withBusinessOperation(() => runAutomaticArchiveBackup(database, {
      sourceDbPath: getDatabasePath(), originalsRoot: archiveOriginalsRoot, backupRoot: getBackupFolder(),
      instanceId: payrollInstance.id, forbiddenRoots: getForbiddenRoots()
    }))
  })

  ipcMain.handle('payroll-archive:overview', async (): Promise<ArchiveOverview> => {
    const { database, unit } = await resolveCurrentArchiveUnit()
    return getArchiveOverview(database, unit)
  })

  ipcMain.handle('payroll-archive:list-batches', async (): Promise<ArchiveBatchSummary[]> => {
    const { database, unit } = await resolveCurrentArchiveUnit()
    return listArchiveBatches(database, unit.unitId)
  })

  ipcMain.handle(
    'payroll-archive:extract-payroll-batch',
    async (_event, batchId: string): Promise<ArchiveBatchPayrollSummary> => {
      const cleanId = String(batchId ?? '').trim()
      if (!cleanId) throw new Error('请选择有效的工资档案批次')
      const { database, unit } = await resolveCurrentArchiveUnit()
      return extractArchiveBatchForPayroll(database, unit.unitId, unit.unitKey, cleanId).summary
    }
  )

  ipcMain.handle(
    'payroll-archive:year-readiness',
    async (_event, year?: number, knownRevision?: string): Promise<ArchivePayrollYearReadiness | null> => {
      const targetYear =
        Number.isInteger(Number(year)) && Number(year) >= 1990 && Number(year) <= 2099
          ? Number(year)
          : new Date().getFullYear()
      const [database, unitSettings] = await Promise.all([getDatabase(), readUnitSettings()])
      const unitKey = String(unitSettings.unitImportCode || unitSettings.unitFullName || '').trim()
      if (!unitKey) {
        const watcher = getArchiveWatcherStatus()
        return {
          year: targetYear,
          watcherProcessingCount: watcher.processingCount,
          watcherQueueLength: watcher.queueLength,
          batches: [],
          totalEntryCount: 0,
          totalIssueCount: 0
        }
      }
      const unit = ensureArchiveUnit(database, unitKey)
      const status = getArchivePayrollYearReadiness(database, unit.unitId, unit.unitKey, targetYear)
      if (knownRevision && status.revision === knownRevision && !status.watcherProcessingCount && !status.watcherQueueLength) return null
      return status
    }
  )

  ipcMain.handle(
    'payroll-archive:pick-stage-import-folder',
    async (
      _event,
      options?: { mode?: 'all' | 'image' | 'excel'; title?: string }
    ): Promise<ArchiveStageImportFolderResult> => {
      resolveSessionActor()
      const mode = options?.mode ?? 'all'
      const filters =
        mode === 'image'
          ? [{ name: '扫描照片 (JPEG / PNG)', extensions: ['jpg', 'jpeg', 'png'] }]
          : mode === 'excel'
            ? [{ name: 'Excel 表格 (.xls / .xlsx)', extensions: ['xls', 'xlsx'] }]
            : [
                { name: 'Excel 表格或审批表照片 (.xls/.xlsx/.jpg/.png)', extensions: ['xls', 'xlsx', 'jpg', 'jpeg', 'png'] },
                { name: 'Excel 表格', extensions: ['xls', 'xlsx'] },
                { name: '扫描照片', extensions: ['jpg', 'jpeg', 'png'] }
              ]
      const picked = await dialog.showOpenDialog({
        title: options?.title || '选择调资 Excel（简表/花名册）或审批表照片（自动放入「数据导入」目录）',
        properties: ['openFile', 'multiSelections'],
        filters
      })
      if (picked.canceled || picked.filePaths.length === 0) {
        return {
          cancelled: true,
          folderPath: archiveImportFolder,
          stagedExcelPaths: [],
          stagedImagePaths: []
        }
      }
      const staged = stageFilesIntoImportFolder(picked.filePaths, archiveImportFolder)
      return {
        cancelled: false,
        folderPath: archiveImportFolder,
        ...staged
      }
    }
  )

  ipcMain.handle(
    'payroll-archive:drop-stage-import-folder',
    async (
      _event,
      items: Array<{ fileName: string; base64: string }>
    ): Promise<ArchiveStageImportFolderResult> => {
      resolveSessionActor()
      const staged = writeDroppedFilesIntoImportFolder(Array.isArray(items) ? items : [], archiveImportFolder)
      return {
        cancelled: false,
        folderPath: archiveImportFolder,
        ...staged
      }
    }
  )

  ipcMain.handle(
    'payroll-archive:list-pages',
    async (_event, batchId: string): Promise<ArchivePageSummary[]> => {
      const { database, unit } = await resolveCurrentArchiveUnit()
      return listArchiveBatchPages(database, unit.unitId, String(batchId ?? '').trim())
    }
  )

  ipcMain.handle(
    'payroll-archive:get-page-detail',
    async (_event, pageId: string): Promise<ArchivePageDetail> => {
      const { database, unit } = await resolveCurrentArchiveUnit()
      const detail = getEnrichedArchivePageDetail(database, unit.unitId, String(pageId ?? '').trim(), unit.unitKey)
      return { ...detail, maskLayout: computePageWhitelistMaskLayout(detail) }
    }
  )

  ipcMain.handle(
    'payroll-archive:list-people',
    async (_event, keyword?: string): Promise<ArchivePersonSummary[]> => {
      const { database, unit } = await resolveCurrentArchiveUnit()
      return listArchivePeople(database, unit.unitId, String(keyword ?? ''))
    }
  )

  ipcMain.handle(
    'payroll-archive:person-timeline',
    async (_event, personId: string): Promise<ArchivePersonTimeline> => {
      const { database, unit } = await resolveCurrentArchiveUnit()
      return getArchivePersonTimeline(database, unit.unitId, String(personId ?? '').trim())
    }
  )

  ipcMain.handle(
    'payroll-archive:view-original',
    async (_event, fileId: string, knownSha256?: string): Promise<ArchiveOriginalPreview> => {
      const actor = resolveSessionActor()
      const { database, unit } = await resolveCurrentArchiveUnit()
      return readArchiveFilePreview(
        database,
        archiveOriginalsRoot,
        unit.unitId,
        String(fileId ?? '').trim(),
        actor,
        getForbiddenRoots(),
        typeof knownSha256 === 'string' ? knownSha256 : undefined
      )
    }
  )

  ipcMain.handle(
    'payroll-archive:pick-and-import',
    async (_event, batchId: string): Promise<ArchiveBatchImportResult | { cancelled: true }> => {
      const actor = resolveSessionActor()
      const cleanBatch = String(batchId ?? '').trim()
      if (!cleanBatch) throw new Error('请先输入采集批次编号（例如 2026-调资审批）。')

      const picked = await dialog.showOpenDialog({
        title: '选择工资档案扫描原件（JPEG/PNG）',
        properties: ['openFile', 'multiSelections'],
        filters: [{ name: '扫描图片', extensions: ['jpg', 'jpeg', 'png'] }]
      })
      if (picked.canceled || picked.filePaths.length === 0) {
        return { cancelled: true }
      }

      const files = picked.filePaths
        .map((filePath) => {
          const fileName = basename(filePath)
          return {
            fileName,
            bytes: readFileSync(filePath),
            pageNo: parsePageNoFromFileName(fileName)
          }
        })
        .sort((a, b) => (a.pageNo ?? 999999) - (b.pageNo ?? 999999) || a.fileName.localeCompare(b.fileName, 'zh-CN'))

      const { database, unit } = await resolveCurrentArchiveUnit()
      // 文件名尾号仅决定排序；同日再次导入不会因页号相同误跳过。
      const result=importArchiveBatchFiles(database, archiveOriginalsRoot, {
        unitId: unit.unitId,batchId:cleanBatch,files:files.map(f=>({fileName:f.fileName,bytes:f.bytes})),actor,
        deviceId:`desktop-${payrollInstance.id}`,forbiddenRoots:getForbiddenRoots()
      })
      enqueueImportedArchiveOcr(database,archiveOriginalsRoot,{unitId:unit.unitId,unitKey:unit.unitKey,actor,
        forbiddenRoots:getForbiddenRoots(),pages:result.items.filter(i=>i.status==='imported' && i.pageId).map(i=>({pageId:i.pageId!,fileName:i.fileName}))})
      return result
    }
  )

  ipcMain.handle(
    'payroll-archive:record-manual-row',
    async (
      _event,
      input: { pageId: string; kind: ArchiveRowKind; cells: string[]; template?: string }
    ): Promise<{ runId: string; rowIds: string[] }> => {
      const actor = resolveSessionActor()
      const { database, unit } = await resolveCurrentArchiveUnit()
      return recordArchiveOcrRun(database, {
        unitId: unit.unitId,
        pageId: String(input?.pageId ?? '').trim(),
        engine: 'manual',
        template: String(input?.template ?? 'manual-entry').trim() || 'manual-entry',
        rotation: 0,
        rows: [{ kind: input?.kind ?? 'unknown', cells: Array.isArray(input?.cells) ? input.cells : [] }],
        actor
      })
    }
  )

  ipcMain.handle(
    'payroll-archive:save-revision',
    async (_event, input: ArchiveSaveRevisionInput): Promise<ArchiveRowRevisionItem> => {
      const actor = resolveSessionActor()
      const { database, unit } = await resolveCurrentArchiveUnit()
      const result = saveArchiveReviewRevision(database, unit.unitId, input, actor)
      return result
    }
  )

  ipcMain.handle(
    'payroll-archive:create-person',
    async (_event, input: ArchiveCreatePersonInput): Promise<ArchivePersonSummary> => {
      const actor = resolveSessionActor()
      const { database, unit } = await resolveCurrentArchiveUnit()
      return createArchivePerson(database, unit.unitId, input, actor)
    }
  )

  ipcMain.handle(
    'payroll-archive:confirm-binding',
    async (_event, input: ArchiveConfirmBindingInput): Promise<{ bindingId: string }> => {
      const actor = resolveSessionActor()
      const { database, unit } = await resolveCurrentArchiveUnit()
      const res = confirmArchiveBinding(database, unit.unitId, input, actor)
      invalidateArchiveBridgeReadinessCache()
      return res
    }
  )

  ipcMain.handle(
    'payroll-archive:revoke-binding',
    async (_event, input: ArchiveRevokeBindingInput): Promise<{ ok: true }> => {
      const actor = resolveSessionActor()
      const { database, unit } = await resolveCurrentArchiveUnit()
      revokeArchiveBinding(database, unit.unitId, input, actor)
      invalidateArchiveBridgeReadinessCache()
      return { ok: true }
    }
  )

  ipcMain.handle(
    'payroll-archive:record-event',
    async (_event, input: ArchiveRecordEventInput): Promise<{ eventId: string }> => {
      const actor = resolveSessionActor()
      const { database, unit } = await resolveCurrentArchiveUnit()
      return recordArchiveEvent(database, unit.unitId, input, actor)
    }
  )

  ipcMain.handle('payroll-archive:audit-originals', async (): Promise<ArchiveAuditSummary> => {
    const { database } = await resolveCurrentArchiveUnit()
    return buildArchiveAuditSummary(database, archiveOriginalsRoot, getForbiddenRoots())
  })

  ipcMain.handle(
    'payroll-archive:export-offline-backup',
    async (): Promise<ArchiveOfflineExportResult> => {
      const { unit } = await resolveCurrentArchiveUnit()
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
      const picked = await dialog.showSaveDialog({
        title: '导出独立离线工资档案备份包',
        defaultPath: `${unit.unitKey}-工资档案-${stamp}.${ARCHIVE_BACKUP_EXTENSION}`,
        filters: [{ name: '工资档案离线备份包', extensions: [ARCHIVE_BACKUP_EXTENSION] }]
      })
      if (picked.canceled || !picked.filePath) {
        return { cancelled: true }
      }

      const result = await createArchiveOfflineBackup({
        sourceDbPath: getDatabasePath(),
        originalsRoot: archiveOriginalsRoot,
        outputFilePath: picked.filePath,
        instanceId: payrollInstance.id,
        forbiddenRoots: getForbiddenRoots()
      })
      return {
        outputFilePath: result.outputFilePath,
        totalRows: result.manifest.indexDatabase.totalRows,
        originalCount: result.manifest.originals.length,
        orphanCount: result.orphanCount
      }
    }
  )

  ipcMain.handle(
    'payroll-archive:restore-offline-backup',
    async (_event, mode: RestoreArchiveOfflineBackupMode = 'fresh-directory'): Promise<ArchiveOfflineRestoreResult> => {
      const { unit } = await resolveCurrentArchiveUnit()
      const picked = await dialog.showOpenDialog({
        title: '选择离线工资档案备份包进行恢复',
        defaultPath: join(getBackupFolder(),'工资档案自动备份'),
        properties: ['openFile'],
        filters: [{ name: '工资档案离线备份包', extensions: [ARCHIVE_BACKUP_EXTENSION] }]
      })
      if (picked.canceled || picked.filePaths.length === 0) {
        return { cancelled: true }
      }

      const backupFilePath = picked.filePaths[0]
      const targetDbPath = getDatabasePath()
      const restoreMode: RestoreArchiveOfflineBackupMode =
        mode === 'replace-archive-only' ? 'replace-archive-only' : 'fresh-directory'

      return withExclusiveBusinessOperation('恢复离线工资档案包', async () => {
        const watcherWasRunning = await suspendArchiveImportWatcherForRestore()
        try {
          await closeDatabase()
          const restored = await restoreArchiveOfflineBackup({
            backupFilePath,
            targetDbPath,
            targetOriginalsRoot: archiveOriginalsRoot,
            mode: restoreMode,
            expectedInstanceId: payrollInstance.id,
            expectedUnitKeys: [unit.unitKey],
            preRestoreSnapshotDir: getBackupFolder(),
            forbiddenRoots: getForbiddenRoots()
          })
          invalidateArchiveBridgeReadinessCache()
          return {
            backupFilePath,
            restoredOriginals: restored.restoredOriginals,
            deduplicatedOriginals: restored.deduplicatedOriginals,
            totalRows: restored.manifest.indexDatabase.totalRows
          }
        } finally {
          await getDatabase()
          await resumeArchiveImportWatcherAfterRestore(watcherWasRunning)
        }
      })
    }
  )

  ipcMain.handle('payroll-archive:ocr-status', (): ArchiveOcrEngineStatus => {
    return getArchiveOcrEngineStatus()
  })

  ipcMain.handle(
    'payroll-archive:run-page-ocr',
    async (_event, pageId: string, forcedTurnRaw?: unknown): Promise<ArchivePageOcrResult> => {
      const actor = resolveSessionActor()
      const { database, unit } = await resolveCurrentArchiveUnit()
      const cleanPageId = String(pageId ?? '').trim()
      let forcedTurn: 0 | 1 | 2 | 3 | undefined
      if (forcedTurnRaw !== undefined && forcedTurnRaw !== null) {
        if (forcedTurnRaw !== 0 && forcedTurnRaw !== 1 && forcedTurnRaw !== 2 && forcedTurnRaw !== 3) {
          throw new Error('手动旋转角度参数无效（仅支持 0/1/2/3）')
        }
        forcedTurn = forcedTurnRaw
      }
      const result = await runArchivePageOcr(database, archiveOriginalsRoot, {
        unitId: unit.unitId,
        pageId: cleanPageId,
        actor,
        forcedTurn,
        forbiddenRoots: getForbiddenRoots()
      })
      autoMatchArchivePageRows(database, unit.unitId, cleanPageId, unit.unitKey, actor)
      return result
    }
  )

  ipcMain.handle('payroll-archive:cancel-ocr', (_event, jobId: string): { cancelled: boolean } => {
    return { cancelled: cancelArchiveOcrJob(String(jobId ?? '').trim()) }
  })

  ipcMain.handle(
    'payroll-archive:person-history-match',
    async (_event, personId: string): Promise<ArchivePersonHistoryMatchReport> => {
      const { database, unit } = await resolveCurrentArchiveUnit()
      // 严守“人事角色无默认工资明细权限”红线：仅具备 payroll.view 时才返回工资金额列。
      const includeAmounts = hasPermission('payroll.view')
      return queryArchivePersonHistoryMatch(database, unit.unitId, String(personId ?? '').trim(), {
        includeAmounts,
        unitKeyFilter: unit.unitKey
      })
    }
  )

  ipcMain.handle('payroll-archive:rebuild-match-index', async (): Promise<ArchiveRebuildMatchIndexResult> => {
    const { database, unit } = await resolveCurrentArchiveUnit()
    return rebuildArchiveMatchIndex(database, unit.unitId, unit.unitKey)
  })

  ipcMain.handle(
    'payroll-archive:lookup-by-salary-person',
    async (_event, input: ArchiveSalaryPersonLookupInput): Promise<ArchiveSalaryPersonLookupResult> => {
      const { database, unit } = await resolveCurrentArchiveUnit()
      return lookupArchiveForSalaryPerson(database, unit.unitId, input ?? {})
    }
  )

  ipcMain.handle(
    'payroll-archive:list-salary-candidates',
    async (): Promise<ArchiveSalaryCandidatePerson[]> => {
      const { database, unit } = await resolveCurrentArchiveUnit()
      return listSalaryCandidatePeople(database, unit.unitId, unit.unitKey)
    }
  )

  ipcMain.handle(
    'payroll-archive:batch-create-people',
    async (_event, items: ArchiveBatchCreatePersonItem[]): Promise<ArchiveBatchCreatePeopleResult> => {
      const actor = resolveSessionActor()
      const { database, unit } = await resolveCurrentArchiveUnit()
      return batchCreateArchivePeopleFromCandidates(database, unit.unitId, Array.isArray(items) ? items : [], actor)
    }
  )

  ipcMain.handle(
    'payroll-archive:run-batch-ocr',
    async (_event, input: { batchId: string; onlyUnprocessed?: boolean }): Promise<ArchiveBatchOcrResult> => {
      const actor = resolveSessionActor()
      const { database, unit } = await resolveCurrentArchiveUnit()
      const result = await runArchiveBatchOcr(database, archiveOriginalsRoot, {
        unitId: unit.unitId,
        batchId: String(input?.batchId ?? '').trim(),
        onlyUnprocessed: input?.onlyUnprocessed !== false,
        actor,
        forbiddenRoots: getForbiddenRoots()
      })
      for (const item of result.items) {
        if (item.status === 'succeeded') {
          autoMatchArchivePageRows(database, unit.unitId, item.pageId, unit.unitKey, actor)
        }
      }
      return result
    }
  )

  ipcMain.handle('payroll-archive:cancel-batch-ocr', (_event, batchId: string): { cancelled: boolean } => {
    return { cancelled: cancelArchiveBatchOcr(String(batchId ?? '').trim()) }
  })

  ipcMain.handle(
    'payroll-archive:mark-row-voided',
    async (
      _event,
      input: { pageId: string; rowId: string; runId: string; reason?: string }
    ): Promise<ArchiveRowRevisionItem> => {
      const actor = resolveSessionActor()
      const { database, unit } = await resolveCurrentArchiveUnit()
      return markArchiveRowVoided(database, unit.unitId, input, actor)
    }
  )

  ipcMain.handle('payroll-archive:watcher:status', (): ArchiveImportWatcherStatus => {
    return getArchiveWatcherStatus()
  })

  ipcMain.handle(
    'payroll-archive:watcher:set-enabled',
    async (_event, enabled: boolean): Promise<ArchiveImportWatcherStatus> => {
      return setArchiveWatcherEnabled(Boolean(enabled))
    }
  )

  ipcMain.handle(
    'payroll-archive:watcher:scan-now',
    async (): Promise<{ queuedCount: number; status: ArchiveImportWatcherStatus }> => {
      return scanArchiveWatchFolderNow()
    }
  )

  ipcMain.handle('payroll-archive:watcher:open-folder', async (): Promise<{ ok: true; folderPath: string }> => {
    const status = getArchiveWatcherStatus()
    await shell.openPath(status.folderPath)
    return { ok: true, folderPath: status.folderPath }
  })

  ipcMain.handle(
    'payroll-archive:drop-import',
    async (_event, input: { batchId: string; items: ArchiveDropImportItem[] }): Promise<ArchiveBatchImportResult> => {
      const actor = resolveSessionActor()
      const { database, unit } = await resolveCurrentArchiveUnit()
      return importDroppedArchiveImages(database, archiveOriginalsRoot, {
        unitId: unit.unitId,
        unitKey: unit.unitKey,
        batchId: String(input?.batchId ?? '').trim(),
        items: Array.isArray(input?.items) ? input.items : [],
        actor,
        forbiddenRoots: getForbiddenRoots()
      })
    }
  )

  ipcMain.handle('payroll-archive:list-teachers', async (): Promise<ArchiveTeacherCandidate[]> => {
    const { database, unit } = await resolveCurrentArchiveUnit()
    return buildSchoolTeacherIndex(database, unit.unitKey)
  })

  ipcMain.handle(
    'payroll-archive:auto-match-page',
    async (_event, pageId: string): Promise<ArchiveAutoMatchSummary> => {
      const actor = resolveSessionActor()
      const { database, unit } = await resolveCurrentArchiveUnit()
      return autoMatchArchivePageRows(database, unit.unitId, String(pageId ?? '').trim(), unit.unitKey, actor)
    }
  )

  ipcMain.handle(
    'payroll-archive:assign-row-teacher',
    async (
      _event,
      input: { pageId: string; rowId: string; runId: string; teacherKey: string }
    ): Promise<ArchivePageDetail> => {
      const actor = resolveSessionActor()
      const { database, unit } = await resolveCurrentArchiveUnit()
      const detail = assignArchiveRowTeacher(
        database,
        unit.unitId,
        {
          pageId: String(input?.pageId ?? '').trim(),
          rowId: String(input?.rowId ?? '').trim(),
          runId: String(input?.runId ?? '').trim(),
          teacherKey: String(input?.teacherKey ?? '').trim(),
          unitKey: unit.unitKey
        },
        actor
      )
      invalidateArchiveBridgeReadinessCache()
      return detail
    }
  )

  ipcMain.handle(
    'payroll-archive:fix-row-and-rematch',
    async (
      _event,
      input: { pageId: string; rowId: string; runId: string; reviewedCells: string[] }
    ): Promise<ArchivePageDetail> => {
      const actor = resolveSessionActor()
      const { database, unit } = await resolveCurrentArchiveUnit()
      const detail = fixArchiveRowAndRematch(
        database,
        unit.unitId,
        {
          pageId: String(input?.pageId ?? '').trim(),
          rowId: String(input?.rowId ?? '').trim(),
          runId: String(input?.runId ?? '').trim(),
          reviewedCells: Array.isArray(input?.reviewedCells) ? input.reviewedCells : [],
          unitKey: unit.unitKey
        },
        actor
      )
      invalidateArchiveBridgeReadinessCache()
      return detail
    }
  )

  ipcMain.handle(
    'payroll-archive:set-row-local-only',
    async (_event, input: { pageId: string; rowId: string; localOnly: boolean }): Promise<ArchivePageDetail> => {
      const actor = resolveSessionActor()
      const { database, unit } = await resolveCurrentArchiveUnit()
      const detail = setArchiveRowLocalOnly(
        database,
        unit.unitId,
        {
          pageId: String(input?.pageId ?? '').trim(),
          rowId: String(input?.rowId ?? '').trim(),
          localOnly: Boolean(input?.localOnly),
          unitKey: unit.unitKey
        },
        actor
      )
      invalidateArchiveBridgeReadinessCache()
      return detail
    }
  )

  ipcMain.handle(
    'payroll-archive:dismiss-suspected-void',
    async (_event, input: { pageId: string; rowId: string }): Promise<ArchivePageDetail> => {
      const actor = resolveSessionActor()
      const { database, unit } = await resolveCurrentArchiveUnit()
      const detail = dismissSuspectedVoidAndRematch(
        database,
        unit.unitId,
        {
          pageId: String(input?.pageId ?? '').trim(),
          rowId: String(input?.rowId ?? '').trim(),
          unitKey: unit.unitKey
        },
        actor
      )
      invalidateArchiveBridgeReadinessCache()
      return detail
    }
  )

  ipcMain.handle(
    'payroll-archive:confirm-perspective-review',
    async (_event, pageId: string): Promise<ArchivePageDetail> => {
      const actor = resolveSessionActor()
      const { database, unit } = await resolveCurrentArchiveUnit()
      const cleanPageId = String(pageId ?? '').trim()
      confirmArchivePagePerspectiveReview(database, unit.unitId, cleanPageId, actor)
      const detail = getEnrichedArchivePageDetail(database, unit.unitId, cleanPageId, unit.unitKey)
      invalidateArchiveBridgeReadinessCache()
      return detail
    }
  )

  ipcMain.handle(
    'payroll-archive:get-mask-layout',
    async (_event, pageId: string): Promise<ArchivePageWhitelistMaskLayout | null> => {
      const { database, unit } = await resolveCurrentArchiveUnit()
      const detail = getEnrichedArchivePageDetail(database, unit.unitId, String(pageId ?? '').trim(), unit.unitKey)
      return computePageWhitelistMaskLayout(detail)
    }
  )

  ipcMain.handle(
    'payroll-archive:batch-publish-state',
    async (_event, batchId: string): Promise<ArchiveBatchPublishState> => {
      const { database, unit } = await resolveCurrentArchiveUnit()
      return getArchiveBatchPublishState(database, unit.unitId, String(batchId ?? '').trim(), unit.unitKey)
    }
  )

  ipcMain.handle(
    'payroll-archive:publish-batch',
    async (_event, batchId: string): Promise<ArchiveBatchPublishState> => {
      const actor = resolveSessionActor()
      const { database, unit } = await resolveCurrentArchiveUnit()
      return publishArchiveBatch(database, unit.unitId, String(batchId ?? '').trim(), unit.unitKey, actor)
    }
  )

  ipcMain.handle(
    'payroll-archive:recall-batch',
    async (_event, batchId: string): Promise<ArchiveBatchPublishState> => {
      const actor = resolveSessionActor()
      const { database, unit } = await resolveCurrentArchiveUnit()
      return recallArchiveBatch(database, unit.unitId, String(batchId ?? '').trim(), unit.unitKey, actor)
    }
  )

  ipcMain.handle(
    'payroll-archive:update-page-year',
    async (_event, input: ArchiveUpdatePageYearInput): Promise<void> => {
      const actor = resolveSessionActor()
      const { database, unit } = await resolveCurrentArchiveUnit()
      saveArchivePageYearOverride(database, unit.unitId, input, actor)
      invalidateArchiveBridgeReadinessCache()
    }
  )

  ipcMain.handle(
    'payroll-archive:update-batch-meta',
    async (_event, input: ArchiveUpdateBatchMetaInput): Promise<ArchiveBatchMetadata> => {
      const actor = resolveSessionActor()
      const { database, unit } = await resolveCurrentArchiveUnit()
      const meta = saveArchiveBatchMetadata(
        database,
        unit.unitId,
        {
          batchId: String(input?.batchId ?? '').trim(),
          archiveYear: Number(input?.archiveYear),
          changeType: input?.changeType ?? '',
          title: String(input?.title ?? '').trim()
        },
        actor
      )
      invalidateArchiveBridgeReadinessCache()
      return meta
    }
  )

  ipcMain.handle(
    'payroll-archive:hub:status',
    async (_event, probeRemote?: boolean): Promise<ArchiveHubConnectionConfig> => {
      return getArchiveHubStatus({ probeRemote: probeRemote !== false })
    }
  )

  ipcMain.handle(
    'payroll-archive:hub:connect-license',
    async (_event, financeCode?: string): Promise<ArchiveHubConnectionConfig> => {
      return connectArchiveHubByLicense(financeCode ? String(financeCode).trim() : undefined)
    }
  )

  ipcMain.handle(
    'payroll-archive:hub:save-config',
    async (_event, input: ArchiveHubSaveConfigInput): Promise<ArchiveHubConnectionConfig> => {
      return saveArchiveHubConfig({
        baseUrl: String(input?.baseUrl ?? '').trim(),
        instanceUid: String(input?.instanceUid ?? '').trim(),
        instanceToken: input?.instanceToken !== undefined ? String(input.instanceToken).trim() : undefined
      })
    }
  )

  ipcMain.handle(
    'payroll-archive:hub:login',
    async (_event, input: ArchiveHubLoginInput): Promise<ArchiveHubConnectionConfig> => {
      return loginArchiveHubUser({
        loginName: String(input?.loginName ?? '').trim(),
        password: String(input?.password ?? '')
      })
    }
  )

  ipcMain.handle('payroll-archive:hub:logout', async (): Promise<ArchiveHubConnectionConfig> => {
    return logoutArchiveHubUser()
  })

  ipcMain.handle(
    'payroll-archive:hub:publish-page',
    async (_event, input: ArchiveHubPublishPageInput): Promise<ArchiveHubPublishPageResult> => {
      const actor = resolveSessionActor()
      const { database, unit } = await resolveCurrentArchiveUnit()
      return publishArchivePageToHub(
        database,
        unit.unitId,
        unit.unitKey,
        {
          batchId: String(input?.batchId ?? '').trim(),
          pageId: String(input?.pageId ?? '').trim(),
          jpegBase64: String(input?.jpegBase64 ?? ''),
          width: Number(input?.width ?? 0),
          height: Number(input?.height ?? 0),
          expectedRevision: input?.expectedRevision ? String(input.expectedRevision) : undefined
        },
        actor
      )
    }
  )

  ipcMain.handle(
    'payroll-archive:hub:recall-batch',
    async (_event, batchId: string, reason?: string): Promise<ArchiveHubRecallBatchResult> => {
      const actor = resolveSessionActor()
      const { database, unit } = await resolveCurrentArchiveUnit()
      return recallArchiveBatchFromHub(
        database,
        unit.unitId,
        String(batchId ?? '').trim(),
        actor,
        reason ? String(reason).trim() : undefined
      )
    }
  )

  ipcMain.handle(
    'payroll-archive:export-publish-package',
    async (_event, batchId: string): Promise<ArchiveExportPublishPackageResult> => {
      const actor = resolveSessionActor()
      const { database, unit } = await resolveCurrentArchiveUnit()
      return exportArchivePublishVerificationPackage(
        database,
        archiveOriginalsRoot,
        unit,
        String(batchId ?? '').trim(),
        actor,
        { forbiddenRoots: getForbiddenRoots() }
      )
    }
  )

  ipcMain.handle(
    'payroll-archive:roster-table',
    async (_event, query?: ArchiveRosterTableQuery): Promise<ArchiveRosterTableResult> => {
      const [{ database, unit }, unitSettings] = await Promise.all([resolveCurrentArchiveUnit(), readUnitSettings()])
      const unitDisplay = [unitSettings.unitImportCode, unitSettings.unitFullName].filter(Boolean).join(' - ') || unit.unitKey
      return queryArchiveRosterPage(database, unit.unitId, unit.unitKey, unitDisplay, query ?? {}, resolveSessionActor())
    }
  )

  ipcMain.handle(
    'payroll-archive:export-roster-excel',
    async (_event, query?: ArchiveRosterTableQuery): Promise<ArchiveRosterExportResult> => {
      const [{ database, unit }, unitSettings] = await Promise.all([resolveCurrentArchiveUnit(), readUnitSettings()])
      const unitDisplay = [unitSettings.unitImportCode, unitSettings.unitFullName].filter(Boolean).join(' - ') || unit.unitKey
      return exportArchiveRosterExcel(database, unit.unitId, unit.unitKey, unitDisplay, query ?? {})
    }
  )

  ipcMain.handle(
    'payroll-archive:person-records',
    async (_event, query: string): Promise<ArchivePersonRecordsResult> => {
      const { database, unit } = await resolveCurrentArchiveUnit()
      return queryArchivePersonRecords(database, unit.unitId, unit.unitKey, String(query ?? ''))
    }
  )

  ipcMain.handle(
    'payroll-archive:recompute-rules',
    async (_event, input?: ArchiveRecomputeRulesInput): Promise<ArchiveRecomputeRulesResult> => {
      const actor = resolveSessionActor()
      const { database, unit } = await resolveCurrentArchiveUnit()
      const pageIds = Array.isArray(input?.pageIds)
        ? input!.pageIds.map((id) => String(id ?? '').trim()).filter(Boolean)
        : undefined
      const result = recomputeArchivePagesRules(database, unit.unitId, unit.unitKey, actor, { pageIds })
      invalidateArchiveBridgeReadinessCache()
      return result
    }
  )

  ipcMain.handle(
    'payroll-archive:set-pages-discarded',
    async (_event, input: import('../../../shared/archiveTypes').ArchiveSetPagesDiscardedInput): Promise<{ updatedCount: number }> => {
      const actor = resolveSessionActor()
      const { database, unit } = await resolveCurrentArchiveUnit()
      const result = setArchivePagesDiscarded(database, unit.unitId, input, actor)
      invalidateArchiveBridgeReadinessCache()
      return result
    }
  )

  ipcMain.handle(
    'payroll-archive:delete-pages',
    async (_event, pageIds: string[]): Promise<import('../../../shared/archiveTypes').ArchiveDeletePagesResult> => {
      const actor = resolveSessionActor()
      const { database, unit } = await resolveCurrentArchiveUnit()
      const result = deleteArchivePages(database, unit.unitId, archiveOriginalsRoot, pageIds, actor, getForbiddenRoots())
      invalidateArchiveBridgeReadinessCache()
      return result
    }
  )
}
