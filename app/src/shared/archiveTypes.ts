import type { ArchiveRowCalibrationResult } from './officialSalaryStandards'

export type ArchiveRowKind = 'main' | 'continuation' | 'unknown'

export type ArchiveEventKind = 'qualification' | 'appointment' | 'salary_approval' | 'adjustment' | 'other'

export type ArchiveUnitInfo = {
  unitId: string
  unitKey: string
  schoolUid: string | null
}

export type ArchiveOverview = {
  unit: ArchiveUnitInfo
  stats: {
    batches: number
    pages: number
    files: number
    rows: number
    reviewedRows: number
    activeBindings: number
    people: number
    events: number
  }
}

export type ArchiveBatchChangeType =
  | 'salary_standard'
  | 'grade_promotion'
  | 'post_appointment'
  | 'probation_regular'
  | 'other'

export type ArchiveBatchMetadata = {
  batchId: string
  archiveYear: number
  changeType: ArchiveBatchChangeType | ''
  title: string
  yearInferred: boolean
  updatedAt?: string | null
  updatedBy?: string | null
}

export type ArchiveUpdateBatchMetaInput = {
  batchId: string
  archiveYear: number
  changeType?: ArchiveBatchChangeType | ''
  title?: string
}

export type ArchiveUpdatePageYearInput = { pageId: string; archiveYear: number | null }

export type ArchiveBatchSummary = {
  /** 人工整页归属年度，不覆盖原始起薪年月。 */
  pageYearOverrides?: Record<string, number>
  /** 标题明确的业务年或可靠文件证据推断的整页归属，不改变实际起薪年月。 */
  pageDocumentYears?: Record<string, number>
  businessYears?: number[]
  /** 工资测算仍按实际起薪年度，不能被人工归档分类改变。 */
  payrollYears?: number[]
  pageYears?: Record<string, number[]>
  pageTypes?: Record<string, ArchiveBatchChangeType>
  batchId: string
  archiveYear: number
  changeType: ArchiveBatchChangeType | ''
  title: string
  yearInferred: boolean
  pageCount: number
  recognizedPageCount: number
  publishStatus: ArchiveBatchPublishStatus
  minPageNo: number
  maxPageNo: number
  missingPageNos: number[]
  rowCount: number
  reviewedRowCount: number
  boundRowCount: number
}

export type ArchivePageSummary = {
  /** 最新一次方向识别失败，候选结果只供人工核对。 */
  needsOrientationReview?: boolean
  /** 已弃用（非工资表自动分流或人工移入弃用档案）。 */
  discarded?: boolean
  /** 弃用原因说明。 */
  discardReason?: string
  /** 是否为 OCR 四方向失败自动分流至弃用档案。 */
  discardAuto?: boolean
  pageId: string
  batchId: string
  pageNo: number
  fileId: string
  sha256: string
  byteLength: number
  runCount: number
  rowCount: number
  reviewedRowCount: number
  boundRowCount: number
  unknownRowCount: number
}

export type ArchiveSetPagesDiscardedInput = {
  pageIds: string[]
  discarded: boolean
  reason?: string
}

export type ArchiveDeletePagesResult = {
  deletedPageCount: number
}

export type ArchiveRowRevisionItem = {
  revision: number
  runId: string
  reviewedCells: string[]
  reviewer: string
  reviewedAt: string
}

export type ArchiveRowBindingItem = {
  bindingId: string
  revision: number
  personId: string
  archiveNo: string
  historicalName: string
  confirmedBy: string
  confirmedAt: string
  revokedAt: string | null
  reason: string | null
}

export type ArchiveDocumentMetadata = {
  unitName?: string
  title?: string
  changeType?: ArchiveBatchChangeType
  explicitYear?: number
  approvalDate?: string
  pageNumber?: number
  pageTotal?: number
  backpayEndYm?: string
}

export type ArchiveQuad = [[number, number], [number, number], [number, number], [number, number]]

export type ArchivePerspectiveFallbackMeta = {
  attemptedTurns: Array<0 | 1 | 2 | 3>
  skippedTurns: Array<0 | 1 | 2 | 3>
  errors?: string[]
  elapsedMs: number
  adopted: boolean
  ambiguous?: boolean
}

export type ArchivePageOcrLayoutMeta = {
  runId: string
  template: string
  turn: 0 | 1 | 2 | 3
  angle: number
  width: number
  height: number
  xs: number[]
  bands: Array<[number, number]>
  headings: string[]
  warnings: string[]
  suspectedVoidIndices?: number[]
  document?: ArchiveDocumentMetadata
  templateVerified?: boolean
  mergedNameLinks?: Array<{rowIndex:number;nameRowIndex:number}>
  perspectiveCorrected?: boolean
  perspectiveReviewStatus?: 'pending' | 'confirmed'
  perspectiveReviewedAt?: string
  perspectiveReviewedBy?: string
  perspectiveFallbackMeta?: ArchivePerspectiveFallbackMeta
  rowQuads?: ArchiveQuad[]
  perspectiveInvMatrix?: number[][]
}

export type ArchiveRowMatchStatus =
  | 'ready'
  | 'duplicate_name'
  | 'unmatched'
  | 'suspected_void'
  | 'voided'
  | 'local_only'
  | 'non_main'

export type ArchiveTeacherCandidate = {
  key: string
  name: string
  gender: string
  category: string
  department: string
  workStartMonth: string
  personnelNo: string
  identityHash: string | null
  identityMask: string
  identityLast4: string
  sourceLabel: string
  earliestMonth: number
}

export type ArchiveRowStructuredSummary = {
  nameCleaned?: boolean
  name: string
  personnelNo: string
  workStartMonth: string
  gender: string
  isSummaryRow: boolean
  changeSummary: string
  fields: Record<string, string>
}

export type ArchiveOcrNameCorrectionSuggestion = {
  wrongName: string
  targetName: string
  teacherKey?: string
  updatedAt: string
}

export type ArchiveRowDetail = {
  rowId: string
  runId: string
  rowIndex: number
  kind: ArchiveRowKind
  rawCells: string[]
  warning: string
  voided: boolean
  voidReason: string | null
  suspectedVoid?: boolean
  suspectedVoidDismissed?: boolean
  localOnly?: boolean
  matchStatus?: ArchiveRowMatchStatus
  matchNote?: string
  matchedTeacher?: ArchiveTeacherCandidate | null
  duplicateCandidates?: ArchiveTeacherCandidate[]
  suggestedNameCorrection?: ArchiveOcrNameCorrectionSuggestion | null
  structured?: ArchiveRowStructuredSummary
  calibration?: ArchiveRowCalibrationResult
  latestRevision: ArchiveRowRevisionItem | null
  revisions: ArchiveRowRevisionItem[]
  activeBinding: ArchiveRowBindingItem | null
  bindingHistory: ArchiveRowBindingItem[]
}

export type ArchivePageDetail = {
  maskLayout?: ArchivePageWhitelistMaskLayout | null
  page: ArchivePageSummary
  orientationReview?: { turn: 0 | 1 | 2 | 3; message: string; rows: string[][] }
  runs: Array<{
    runId: string
    engine: string
    template: string
    rotation: number
  }>
  layoutMeta: ArchivePageOcrLayoutMeta | null
  rows: ArchiveRowDetail[]
}

export type ArchiveBatchImportFileResult = {
  fileName: string
  pageNo: number
  pageId?: string
  fileId?: string
  sha256?: string
  deduplicated?: boolean
  status: 'imported' | 'skipped' | 'failed'
  message: string
}

export type ArchiveBatchImportResult = {
  batchId: string
  importedCount: number
  deduplicatedCount: number
  skippedCount: number
  failedCount: number
  missingPageNos: number[]
  items: ArchiveBatchImportFileResult[]
}

export type ArchivePersonSummary = {
  personId: string
  archiveNo: string
  personUid: string | null
  latestName: string
  latestPersonnelNo: string
  positionCount: number
  bindingCount: number
  eventCount: number
}

export type ArchivePositionItem = {
  positionId: string
  historicalName: string
  personnelNo: string
  firstMonth: number
  lastMonth: number | null
}

export type ArchiveEventItem = {
  eventId: string
  eventKind: ArchiveEventKind
  approvalDate: string | null
  benefitMonth: number | null
  payMonth: number | null
  backpayEndMonth: number | null
  amountCents: number | null
  rawAmountText: string
  basisRef: string
  bindingId: string | null
  recordedBy: string
  recordedAt: string
  revokedAt: string | null
  revokeReason: string | null
  hubEventUid: string | null
  hubEventVersion: number | null
  hubAckStatus: string | null
}

export type ArchivePersonTimeline = {
  person: ArchivePersonSummary
  positions: ArchivePositionItem[]
  bindings: Array<ArchiveRowBindingItem & { pageId: string; batchId: string; pageNo: number; rowId: string }>
  events: ArchiveEventItem[]
}

export type ArchiveOriginalPreview = {
  fileId: string
  sha256: string
  ext: 'jpg' | 'png'
  byteLength: number
  dataUrl: string
}

export type ArchiveCreatePersonInput = {
  archiveNo: string
  historicalName: string
  personnelNo: string
  firstMonth: number
  lastMonth?: number | null
  personUid?: string | null
}

export type ArchiveSaveRevisionInput = {
  pageId: string
  rowId: string
  runId: string
  reviewedCells: string[]
}

export type ArchiveConfirmBindingInput = {
  pageId: string
  rowId: string
  revision: number
  personId: string
}

export type ArchiveRevokeBindingInput = {
  bindingId: string
  reason: string
}

export type ArchiveRecordEventInput = {
  personId: string
  eventKind: ArchiveEventKind
  approvalDate?: string | null
  benefitMonth?: number | null
  payMonth?: number | null
  backpayEndMonth?: number | null
  amountCents?: number | null
  rawAmountText?: string
  basisRef?: string
  bindingId?: string | null
}

export type ArchiveAuditSummary = {
  checkedAt: string
  totalDbFiles: number
  verifiedCount: number
  missingCount: number
  corruptedCount: number
  orphanCount: number
  stagingLeftoverCount: number
  healthy: boolean
  details: {
    missing: Array<{ unitId: string; fileId: string; sha256: string; expectedBytes: number }>
    corrupted: Array<{ unitId: string; fileId: string; sha256: string; relativePath: string; reason: string }>
    orphans: Array<{ relativePath: string; byteLength: number; reason: string }>
    stagingLeftovers: string[]
  }
}

export type ArchiveOfflineExportResult = {
  cancelled?: boolean
  outputFilePath?: string
  totalRows?: number
  originalCount?: number
  orphanCount?: number
}

export type ArchiveOfflineRestoreResult = {
  cancelled?: boolean
  backupFilePath?: string
  restoredOriginals?: number
  deduplicatedOriginals?: number
  totalRows?: number
}

export type ArchiveOcrEngineStatus = {
  available: boolean
  engineSha256: string
  runtimeSource: 'env' | 'packaged' | 'dev-venv' | 'none'
  message: string
}

export type ArchivePageOcrResult = {
  jobId: string
  runId: string
  pageId: string
  template: string
  rotation: number
  deskewAngle: number
  rowCount: number
  mainRowCount: number
  continuationRowCount: number
  unknownRowCount: number
  warnings: string[]
}

export type ArchiveHistoryMatchBasis = 'identity_hash' | 'name_position_candidate'

export type ArchiveHistorySalaryMatchItem = {
  period: number
  year: number
  month: number
  snapshotSource: 'integrated' | 'local'
  sealed: boolean
  category: string
  batchId: string
  batchName: string
  matchBasis: ArchiveHistoryMatchBasis
  /** 仅拥有 payroll.view 权限时返回，否则为 null。 */
  postSalaryCents: number | null
  gradeSalaryCents: number | null
  postAllowanceCents: number | null
  livingSubsidyCents: number | null
  grossPayCents: number | null
  netPayCents: number | null
  relatedEventIds: string[]
  matchStatus: 'matched' | 'diff' | 'missing_archive' | 'pending_review'
  deltaCents: number | null
}

export type ArchivePersonHistoryMatchReport = {
  personId: string
  archiveNo: string
  latestName: string
  amountsVisible: boolean
  hasConfirmedIdentityHash: boolean
  items: ArchiveHistorySalaryMatchItem[]
  unmatchedEventIds: string[]
}

export type ArchiveRebuildMatchIndexResult = {
  unitId: string
  rebuiltPeopleCount: number
  indexedRows: number
  matchedCount: number
  diffCount: number
  missingPayrollCount: number
  missingArchiveCount: number
  pendingReviewCount: number
}

export type ArchiveSalaryPersonLookupInput = {
  idCard?: string
  name?: string
  period?: number
}

export type ArchiveSalaryPersonLookupMatch = {
  matchBasis: ArchiveHistoryMatchBasis
  timeline: ArchivePersonTimeline
  periodEventIds: string[]
}

export type ArchiveSalaryPersonLookupResult = {
  matched: boolean
  matches: ArchiveSalaryPersonLookupMatch[]
}

export type ArchiveBatchOcrPageItem = {
  pageId: string
  pageNo: number
  status: 'succeeded' | 'skipped' | 'failed' | 'cancelled'
  template?: string
  rowCount?: number
  unknownRowCount?: number
  message: string
}

export type ArchiveBatchOcrResult = {
  batchId: string
  totalPages: number
  succeededCount: number
  skippedCount: number
  failedCount: number
  cancelled: boolean
  items: ArchiveBatchOcrPageItem[]
}

export type ArchiveSalaryCandidatePerson = {
  key: string
  name: string
  personnelNo: string
  identityHash: string | null
  identityMask: string
  sourceLabel: string
  suggestedArchiveNo: string
  suggestedFirstMonth: number
  alreadyInArchive: boolean
}

export type ArchiveBatchCreatePersonItem = {
  archiveNo: string
  historicalName: string
  personnelNo: string
  firstMonth: number
  identityHash?: string | null
  identityMask?: string
}

export type ArchiveBatchCreatePeopleResult = {
  createdCount: number
  skippedCount: number
  createdPersonIds: string[]
}

export type ArchiveImportWatcherLog = {
  id: string
  fileName: string
  batchId?: string
  pageId?: string
  status: 'imported' | 'deduplicated' | 'failed'
  message: string
  createdAt: string
}

export type ArchiveImportWatcherStatus = {
  enabled: boolean
  running: boolean
  folderPath: string
  succeededFolderPath: string
  failedFolderPath: string
  processingCount: number
  queueLength: number
  recentLogs: ArchiveImportWatcherLog[]
}

export type ArchiveDropImportItem = {
  fileName: string
  base64: string
}

export type ArchiveAutoMatchSummary = {
  pageId: string
  readyCount: number
  duplicateCount: number
  unmatchedCount: number
  suspectedVoidCount: number
  voidedCount: number
  localOnlyCount: number
}

export type ArchiveMaskRect = [number, number, number, number]

export type ArchivePageWhitelistMaskLayout = {
  pageId: string
  turn: 0 | 1 | 2 | 3
  width: number
  height: number
  headerBox: ArchiveMaskRect
  footerStampBoxes: ArchiveMaskRect[]
  rowBoxes: Record<string, ArchiveMaskRect>
  rowCoverBoxes?: Record<string, ArchiveMaskRect>
  summaryRowIds: string[]
  maskBlockedReason?: string
}

export type ArchiveBatchPublishStatus = 'draft' | 'published' | 'recalled'

export type ArchiveBatchIssueKind =
  | 'duplicate_name'
  | 'suspected_void'
  | 'unmatched'
  | 'unknown_layout'
  | 'perspective_review_pending'
  | 'arithmetic_mismatch'
  | 'standard_mismatch'
  | 'required_missing'
  | 'unprocessed_page'

export type ArchiveBatchIssueItem = {
  kind: ArchiveBatchIssueKind
  pageId: string
  pageNo: number
  rowId?: string
  runId?: string
  rowIndex?: number
  name: string
  changeSummary: string
  note: string
  duplicateCandidates?: ArchiveTeacherCandidate[]
  suggestedNameCorrection?: ArchiveOcrNameCorrectionSuggestion | null
}

export type ArchiveBatchPublishState = {
  batchId: string
  archiveYear: number
  changeType: ArchiveBatchChangeType | ''
  title: string
  yearInferred: boolean
  status: ArchiveBatchPublishStatus
  publishedAt: string | null
  publishedBy: string | null
  recalledAt: string | null
  recalledBy: string | null
  readyRowCount: number
  duplicateRowCount: number
  suspectedVoidCount: number
  unmatchedRowCount: number
  voidedRowCount: number
  localOnlyRowCount: number
  unprocessedPageCount: number
  unknownLayoutRowCount: number
  issues: ArchiveBatchIssueItem[]
}

export type ArchivePublishPayloadItem = {
  rowId: string
  pageId: string
  pageNo: number
  identityHash: string
  identityMask: string
  teacherName: string
  effectiveMonth: string
  rowBox: ArchiveMaskRect | null
  changeSummary: string
  fields: Record<string, string>
}

export type ArchivePublishPayloadPage = {
  archiveYear?: number
  pageId: string
  pageNo: number
  sha256: string
  turn: 0 | 1 | 2 | 3
  width: number
  height: number
  headerBox: ArchiveMaskRect
  footerStampBoxes: ArchiveMaskRect[]
  compressedImageBase64?: string
  compressedImageMime?: 'image/jpeg' | 'image/webp'
  compressedByteLength?: number
}

export type ArchiveBatchPublishPayload = {
  schemaVersion: '1.0'
  unitKey: string
  schoolUid: string | null
  batchId: string
  archiveYear: number
  changeType: ArchiveBatchChangeType | ''
  batchTitle: string
  status: ArchiveBatchPublishStatus
  generatedAt: string
  generatedBy: string
  pages: ArchivePublishPayloadPage[]
  items: ArchivePublishPayloadItem[]
}

export type ArchiveExportPublishPackageResult = {
  filePath: string
  batchId: string
  pageCount: number
  itemCount: number
  maxImageBytes: number
}

export type ArchiveHubConnectionConfig = {
  configured: boolean
  baseUrl: string
  instanceUid: string
  hasInstanceToken: boolean
  loggedIn: boolean
  userDisplayName: string
  userLoginName: string
  userRoles: string[]
  userTokenExpiresAt: number | null
  schoolUid: string
  schoolName: string
  financeCode: string
  platformEnabled: boolean
  schoolEnabled: boolean
  teacherSelfViewEnabled: boolean
  supportsIdentityBinding?: boolean
  maxBytes: number
}

export type ArchiveHubSaveConfigInput = {
  baseUrl: string
  instanceUid: string
  instanceToken?: string
}

export type ArchiveHubLoginInput = {
  loginName: string
  password: string
}

export type ArchiveHubPublishPageInput = {
  batchId: string
  pageId: string
  /** 已经按当前页 layoutMeta.turn 旋正并压缩后的 JPEG Base64（不含 data: 前缀或含前缀均可） */
  jpegBase64: string
  width: number
  height: number
  /** 自动同步版本围栏；原件压缩期间修改过的页面必须重新排队。 */
  expectedRevision?: string
}

export type ArchiveHubPublishPageResult = {
  pageId: string
  pageNo: number
  action: 'created' | 'updated' | 'skipped'
  remotePageUid: string | null
  uploadedImage: boolean
  mappedRowCount: number
  unmappedNames: string[]
  message: string
}

export type ArchiveHubRecallBatchResult = {
  batchId: string
  revokedCount: number
  failedCount: number
  errors: string[]
}

export type ArchiveBatchCalibrationRowIssue = {
  batchId: string
  pageId: string
  pageNo: number
  fileId: string
  rowId: string
  runId: string
  rowIndex: number
  name: string
  matchStatus: ArchiveRowMatchStatus
  headings: string[]
  cells: string[]
  issues: ArchiveRowCalibrationResult['issues']
}

export type ArchiveBatchPayrollSummary = {
  batchId: string
  title: string
  archiveYear: number
  changeType: ArchiveBatchChangeType | ''
  pageCount: number
  recognizedPageCount: number
  entryCount: number
  autoVerifiedCount: number
  issueCount: number
  issues: ArchiveBatchCalibrationRowIssue[]
  warnings: string[]
}

export type ArchivePayrollYearReadiness = {
  revision?: string
  year: number
  watcherProcessingCount: number
  watcherQueueLength: number
  batches: ArchiveBatchPayrollSummary[]
  totalEntryCount: number
  totalIssueCount: number
}

export type ArchiveStageImportFolderResult = {
  cancelled?: boolean
  folderPath: string
  stagedExcelPaths: string[]
  stagedImagePaths: string[]
}

export type ArchiveRosterKind = 'title_change' | 'annual_promotion' | 'new_hire_grade'

export type ArchiveRosterTableQuery = {
  page?: number
  year?: number | null
  changeType?: ArchiveBatchChangeType | '' | 'all'
  batchId?: string
  keyword?: string
}

export type ArchiveRosterRowItem = {
  reviewIssueFields?: string[]
  autoCorrectedFields?: string[]
  seq: number
  batchId: string
  batchTitle: string
  archiveYear: number
  changeType: ArchiveBatchChangeType | ''
  rosterKind: ArchiveRosterKind
  pageId: string
  pageNo: number
  rowId: string
  rowIndex: number
  personCode: string
  name: string
  gender: string
  workStartYm: string
  workingYears: string
  schoolingYears: string
  education: string
  beforeSubtotal: number | null
  beforePostLevel: string
  beforePostSalary: number | null
  beforeGradeLevel: string
  beforeGradeSalary: number | null
  beforeTeachingAllowance: number | null
  beforePostAllowance: number | null
  beforeLivingAllowance: number | null
  afterSubtotal: number | null
  afterPostLevel: string
  afterPostSalary: number | null
  afterGradeLevel: string
  afterGradeSalary: number | null
  afterTeachingAllowance: number | null
  afterPostAllowance: number | null
  afterLivingAllowance: number | null
  monthlyDelta: number | null
  effectiveYm: string
  backpayMonths: number | null
  backpayAmount: number | null
  matchStatus: ArchiveRowMatchStatus
}

export type ArchiveRosterTotals = {
  beforeSubtotal: number
  beforePostSalary: number
  beforeGradeSalary: number
  beforeTeachingAllowance: number
  beforePostAllowance: number
  beforeLivingAllowance: number
  afterSubtotal: number
  afterPostSalary: number
  afterGradeSalary: number
  afterTeachingAllowance: number
  afterPostAllowance: number
  afterLivingAllowance: number
  monthlyDelta: number
  backpayAmount: number
}

export type ArchiveRosterTableResult = {
  page?: number
  changedBeforeKeys?: string[]
  unitDisplay: string
  rosterKind: ArchiveRosterKind
  rosterTitle: string
  archiveYear: number | null
  approvalText: string
  batchCount: number
  rowCount: number
  totalMonthlyDelta: number
  totalBackpayAmount: number
  totals: ArchiveRosterTotals
  rows: ArchiveRosterRowItem[]
}

export type ArchiveRosterExportResult = {
  filePath: string
  fileName: string
  rowCount: number
  pageCount: number
  rosterTitle: string
}

export type ArchivePersonRecordItem = {
  reviewIssueFields?: string[]
  autoCorrectedFields?: string[]
  batchId: string
  batchTitle: string
  archiveYear: number
  changeType: ArchiveBatchChangeType | ''
  pageId: string
  pageNo: number
  fileId: string
  rowId: string
  rowIndex: number
  name: string
  personCode: string
  identityLast4: string
  effectiveYm: string
  workingYears?: string
  schoolingYears?: string
  education?: string
  beforeSubtotal?: number | null
  beforePostLevel: string
  beforePostSalary?: number | null
  beforeGradeLevel?: string
  beforeGradeSalary?: number | null
  beforeTeachingAllowance?: number | null
  beforePostAllowance?: number | null
  beforeLivingAllowance?: number | null
  afterSubtotal?: number | null
  afterPostLevel: string
  afterPostSalary?: number | null
  afterGradeLevel?: string
  afterGradeSalary?: number | null
  afterTeachingAllowance?: number | null
  afterPostAllowance?: number | null
  afterLivingAllowance?: number | null
  monthlyDelta: number | null
  backpayMonths?: number | null
  backpayAmount?: number | null
  changeSummary: string
  matchStatus: ArchiveRowMatchStatus
}

export type ArchivePersonRecordsResult = {
  query: string
  totalCount: number
  records: ArchivePersonRecordItem[]
}

export type ArchiveRecomputeRulesInput = {
  pageIds?: string[]
}

export type ArchiveRecomputeRulesResult = {
  totalPages: number
  recomputedPages: number
  newlyVerifiedPages: number
  updatedRevisionRows: number
  restoredRevisionRows: number
  skippedManualRows: number
  matchedReadyRows: number
  failedPages: Array<{ pageId: string; message: string }>
}
