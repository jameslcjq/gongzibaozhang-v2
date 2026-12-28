export type WorksheetField = {
  fieldId: string
  name: string
  type: string
  controlType: number
  desc?: string
  options?: string[]
  hidden?: boolean
  displayOrder?: number
  custom?: boolean
  /**
   * 用于一体化预算 xls 导入时的"列匹配键"。形如 "人员基本情况_性别*" / "序号"，
   * 由 xls 表头 row2(分组) + row3(字段) 拼成。
   * 与 name 解耦：name 是 UI 显示名，importSource 是匹配名，可独立演进。
   */
  importSource?: string
}

export type WorksheetMeta = {
  name: string
  worksheetId: string
  fields: WorksheetField[]
  views?: Array<{ viewId?: string; name?: string }>
}

export type PayrollWriteReview = { token: string; rows: SocialBaseReviewRow[]; period: string }

export type MonthlyPayrollPersonalTaxReview = {
  token: string
  period: string
  rows: Array<{ name: string; rowNumber: number; amount: number }>
}

export type MonthlyPayrollBlankTaxReview = {
  token: string
  period: string
  rows: Array<{ name: string; idCard: string; rowNumber: number }>
}

export type MonthlyPayrollArrearsAttributionCohort = 'regular' | 'school'

export type MonthlyPayrollArrearsAttributionRow = {
  key: string
  rowIndex: number
  period: string
  itemName: string
  headcount: number
  amount: number
  defaultCohort: MonthlyPayrollArrearsAttributionCohort
}

export type MonthlyPayrollArrearsAttributionReview = {
  token: string
  period: string
  rows: MonthlyPayrollArrearsAttributionRow[]
}

export type MonthlyPayrollArrearsAttributionSelection = {
  token: string
  decisions: Record<string, MonthlyPayrollArrearsAttributionCohort>
}

export type MonthlyPayrollSocialDiffReview = {
  token: string
  period: string
  items: string[]
}

export type RuleResult = {
  payrollWriteReview?: PayrollWriteReview
  monthlyPayrollPersonalTaxReview?: MonthlyPayrollPersonalTaxReview
  monthlyPayrollBlankTaxReview?: MonthlyPayrollBlankTaxReview
  monthlyPayrollArrearsAttributionReview?: MonthlyPayrollArrearsAttributionReview
  monthlyPayrollSocialDiffReview?: MonthlyPayrollSocialDiffReview
  ok: boolean
  affectedRows: number
  messages: string[]
  warnings: string[]
  messageTooltips?: WorkflowMessageTooltip[]
  monthlyPayrollWriteBack?: MonthlyPayrollWriteBackPreview
  monthlyPayrollReport?: MonthlyPayrollReportResult
}

export type WorkflowMessageTooltip = {
  message: string
  lines: string[]
}

export type WorkflowRunPayload = {
  monthlyPayroll?: MonthlyPayrollWorkflowInput
}

export type MonthlyPayrollProcessScope = 'auto' | 'salary' | 'social' | 'salary-social'
export type MonthlyPayrollDataSourceMode = 'integrated' | 'salary-workbook'

export type MonthlyPayrollWorkflowInput = {
  payrollReviewToken?: string
  personallyPaidTaxToken?: string
  blankTaxZeroToken?: string
  arrearsAttribution?: MonthlyPayrollArrearsAttributionSelection
  socialActiveDiffToken?: string
  salaryWorkbookPath?: string
  socialSecurityWorkbookPath?: string
  taxWorkbookPath?: string
  year?: number
  month?: number
  confirmWriteBack?: boolean
  confirmIdentityFallback?: boolean
  salaryImportFields?: string[]
  salaryImportIdCards?: string[]
  processScope?: MonthlyPayrollProcessScope
  dataSourceMode?: MonthlyPayrollDataSourceMode
}

export type MonthlyPayrollSourcePeriodSummary = {
  periods: string[]
  message: string
}

export type MonthlyPayrollSourcePeriodInspection = {
  socialSecurity?: MonthlyPayrollSourcePeriodSummary
  tax?: MonthlyPayrollSourcePeriodSummary
}

export type MonthlyPayrollTaxField = '补扣工资' | '当月个人所得税'

export type MonthlyPayrollSettings = {
  taxField: MonthlyPayrollTaxField
  /**
   * 权威来源（工资表 Excel / 本地一体化）。存在 app_settings 的 `monthly-payroll` 键里，
   * 该键在同步白名单内（shared/sync/appSettingsPolicy.ts），因此两台机器保持一致。
   * 2026-09-22 之前这个选择存在渲染层 localStorage，两台可能不一致——与决策 6/11 矛盾，已改回。
   */
  dataSourceMode: MonthlyPayrollDataSourceMode
  /** 边远乡镇补贴标准（元/人/月，所有人相同）；0 表示本单位没有这项。乡镇补贴核对时计入应发的「其他一」。 */
  remoteTownshipAllowance: number
}

export type MonthlyPayrollWriteBackPreview = {
  requiresConfirmation: boolean
  requiresIdentityConfirmation: boolean
  applied: boolean
  syncableCount: number
  manualCount: number
  identityReviewCount: number
  identityConfirmableCount: number
  identityBlockedCount: number
  personCount: number
  examples: string[]
  manualExamples: string[]
  identityReviewExamples: string[]
  salaryImportFields: string[]
  salaryImportIdCards: string[]
}

export type MonthlyPayrollIdentityReview = {
  worksheetName: string
  sourceName: string
  sourceIdCard: string
  targetName?: string
  targetIdCard?: string
  confirmable: boolean
  reason: string
}

export type WorkflowDefinition = {
  key: string
  name: string
  module: string
  status: 'ready' | 'needs-rule' | 'blocked-by-source'
  blockedReason?: string
}

export type WorkflowRunResult = RuleResult & {
  workflowKey: string
  workflowName: string
}

export type LookupFailureEntry = {
  id: number
  workflow: string
  worksheet: string
  idCard: string
  name: string
  lookupTable: string
  lookupKey: string
  lookupValue: string
  reason: string
  createdAt: string
}

export type AppSummary = {
  tableCount: number
  fieldCount: number
  databasePath: string
  worksheets: Array<{
    name: string
    worksheetId: string
    fieldCount: number
    viewCount: number
    fields: WorksheetField[]
    views?: Array<{ viewId?: string; name?: string }>
  }>
}

export type WorksheetRecordValue = string | number | null

export type WorksheetRecord = Record<string, WorksheetRecordValue>

export type WorksheetRecordsQuery = {
  limit?: number
  offset?: number
  search?: string
  view?: string
  sortColumn?: string
  sortOrder?: 'asc' | 'desc'
}

export type WorksheetRecordsResult = {
  worksheetId: string
  worksheetName: string
  total: number
  limit: number
  offset: number
  rows: WorksheetRecord[]
}

export type ActiveRetirementTransferPreview = {
  canApply: boolean
  message?: string
  sourceWorksheetId: string
  sourceWorksheetName: string
  targetWorksheetId: string
  targetWorksheetName: string
  idCard: string
  name: string
  activeRowCount: number
  batches: string[]
  duplicateBatches: string[]
}

export type ActiveRetirementTransferResult = ActiveRetirementTransferPreview & {
  insertedRows: number
  deletedRows: number
  statusUpdatedRows: number
  affectedRows: number
}

export type ActiveRetirementRevertPreview = {
  batchId: number
  canRevert: boolean
  message?: string
  idCard: string
  name: string
  batches: string[]
  activeRowsToRestore: number
  retiredRowsToDelete: number
  retiredRowsMissing: number
  modifiedRetiredRows: number
}

export type ActiveRetirementRevertResult = {
  batchId: number
  revertBatchId: number
  idCard: string
  name: string
  restoredActiveRows: number
  conflictActiveRows: number
  deletedRetiredRows: number
  statusRefreshed: boolean
  messages: string[]
}

export type ExcelImportLog = {
  fileName: string
  worksheetName?: string
  ok: boolean
  importedRows: number
  message: string
  createdAt: string
  batchId?: number
}

export type ImportWatcherStatus = {
  folderPath: string
  templateFolderPath: string
  running: boolean
  logs: ExcelImportLog[]
  deferredPortalFiles?: number
  monthlyPayroll?: MonthlyPayrollDetectedFiles
  annualAdjustment?: AnnualAdjustmentDetectedFiles
}

export type SalaryImportProgress = {
  periodConflict: boolean
  tables: Array<{
    name: '在职工资' | '退休工资' | '其他工资'
    people: number
    rows: number
    missingIdentity: number
    periods: Array<{
      period: string | null
      batches: Array<{ code: string; rows: number; people: number; duplicates: number }>
    }>
  }>
}

export type AutomationRectSummary = {
  left: number
  top: number
  width: number
  height: number
}

export type AutomationWindowSummary = {
  hwnd: string
  title: string
  className: string
  processId: number
  processName: string
  isVisible: boolean
  isForeground: boolean
  rect: AutomationRectSummary
  score?: number
  observedAfterMs?: number
}

export type AutomationControlSummary = {
  controlType: string
  localizedControlType?: string
  name?: string
  automationId?: string
  className?: string
  boundingRectangle?: AutomationRectSummary
  patterns: string[]
  score?: number
  items?: string[]
}

export type AutomationKeyCandidateSummary = {
  text: string
  index: number
  controlType: string
  source: string
  isSelected?: boolean | null
  patterns: string[]
  roleGuess: 'operator' | 'reviewer' | 'unknown' | string
  score: number
}

export type AutomationHelperStatus = {
  available: boolean
  helperPath?: string
  debugRoot: string
  message?: string
}

export type AutomationCaptureResult = {
  ok: boolean
  scenario?: string
  phase?: string
  reason?: string
  captureDir?: string
  diagnosticZipPath?: string
  matchedWindow?: AutomationWindowSummary | null
  combos?: AutomationControlSummary[]
  keyCandidates?: AutomationKeyCandidateSummary[]
  buttons?: AutomationControlSummary[]
  comboCount?: number
  keyCandidateCount?: number
  buttonCount?: number
  screenshots?: {
    window?: string | null
    expanded?: string | null
    fullscreen?: string | null
  }
  warnings: string[]
  errors: string[]
}

export type MonthlyPayrollDetectedFiles = {
  salaryWorkbookPath?: string
  salaryWorkbookName?: string
  socialSecurityWorkbookPath?: string
  socialSecurityWorkbookName?: string
  taxWorkbookPath?: string
  taxWorkbookName?: string
  /** 临时人员月度工资表；只在单位开启「有临时人员」时才会用到。 */
  temporaryPayrollWorkbookPath?: string
  temporaryPayrollWorkbookName?: string
  mode:
    | 'missing-source'
    | 'salary-only'
    | 'salary-social'
    | 'salary-tax'
    | 'salary-social-tax'
    | 'social-only'
    | 'social-tax'
}

export type AnnualAdjustmentDetectedFiles = {
  salaryWorkbookPath?: string
  salaryWorkbookName?: string
  housingAccountWorkbookPath?: string
  housingAccountWorkbookName?: string
  insuranceDetailWorkbookPaths: string[]
  insuranceDetailWorkbookNames: string[]
  taxTemplateWorkbookPath?: string
  taxTemplateWorkbookName?: string
  socialBaseTemplateWorkbookPath?: string
  socialBaseTemplateWorkbookName?: string
  salaryBriefWorkbookPath?: string
  salaryBriefWorkbookName?: string
  salaryRosterWorkbookPaths?: string[]
  salaryRosterWorkbookNames?: string[]
}

export type PersonnelExpensePlanPrefillRow = {
  budgetCode?: string
  unitName: string
  amounts: Record<string, number>
}

export type PersonnelExpensePlanPrefillResult = {
  ok: boolean
  filePath?: string
  fileName?: string
  rows: PersonnelExpensePlanPrefillRow[]
  message?: string
}

export type SalaryQuotaMatchLocalSummary = {
  period?: { year: number; month: number }
  ok: boolean
  activeOtherOneTotal: number
  activeBasicPerformanceTotal: number
  activeHousingTotal: number
  activeAllowanceTotal: number
  retiredHousingTotal: number
  retiredBackpayTotal: number
  retiredActualPayTotal: number
  otherActualPayTotal: number
  /** 实发合计 = 在职实发 + 遗补实发 + 退休房补实发（取当月最新未过期报账记录），用于额度匹配前置总额校验 */
  actualPayTotal: number
  /** 002 数币批次的交通费合计，前置校验时从实发合计中扣除 */
  traffic002Total: number
  /**
   * A4 批次预检：在职工资「实发合计」按工资批次编码逐批次汇总（如 {"001":x,"002":y}）。
   * 用于前置校验交叉核对——002 批次实发若不等于 002 交通费合计，说明 002 里混入了
   * 交通费以外的项目，"实发合计−002交通费"的口径即失真，应停止自动匹配。
   */
  activeBatchActualPayTotals?: Record<string, number>
  /**
   * 001 工资批次内的交通费+公车补贴合计。没有数币卡的人员交通费留在 001 批次，
   * 一体化页面把它并入「津贴补贴实发」工资项，故该项校验金额 = 教龄津贴 + 本字段。
   */
  activeTraffic001Total?: number
  message?: string
}

export type LocalFileBase64 = {
  filePath: string
  fileName: string
  base64: string
  size: number
}

export type BackpaySplitFile = LocalFileBase64 & {
  salaryType: string
  rowCount: number
}

/** v4 之后只需配置类别，批次在运行时通过 getBatchAgency 自动发现 */
export type SalaryExportSaltype = {
  saltype_id: string
  saltype_name: string
  /** 是否只导首批次（退休类用 true，因为它通常没有"数币"等二级批次） */
  onlyFirstBatch?: boolean
}

export type IntegratedHistorySalaryPeriod = {
  year: number
  month: number
}

export type IntegratedHistorySalaryPerson = {
  name: string
  idCard: string
  jobSalary: number
  salaryLevel: number
  postAllowance: number
  livingAllowance: number
  /** 历史工资信息表的「部门内序号」，绩效工资表的序号列直接取它，不另行编号。 */
  departmentSequence?: number
}

export type IntegratedHistorySalaryDataset = IntegratedHistorySalaryPeriod & {
  agencyId: string
  agencyName: string
  agencyCode?: string
  saltypeId: string
  saltypeName: string
  salbatchId: string
  salbatchName: string
  people: IntegratedHistorySalaryPerson[]
  /** 筛选前的历史工资记录数；绩效工资结果用它说明排除了多少人。 */
  sourceRecordCount?: number
  warnings: string[]
}

export type PerformancePayrollGenerateInput = {
  unitName?: string
  first: IntegratedHistorySalaryDataset
  second: IntegratedHistorySalaryDataset
  /** 可选：解析后的调资简表记录（用于按任职时间自动拆分年中晋级月数与取最新津贴补贴）。 */
  briefRecords?: Array<{
    rowNumber: number
    personCode: string
    name: string
    /** 可选：来自工资档案已绑定人员的身份证 SHA-256 哈希，用于精确匹配并防止同名异证误合并。 */
    identityHash?: string
    workStartYm: string
    appointmentYm: string
    /** true 表示 appointmentYm 已是花名册「起薪年月」（当月执行）；false/省略表示简表「任职时间」（次月执行）。 */
    appointmentIsEffectiveYm?: boolean
    /** 年中职称晋升前（如当年1月薪级/满年头先带涨后）的岗位津贴标准，来自工资档案花名册变动前金额。 */
    prePromotionPostAllowance?: number
    /** 当年1月年度晋级/满年头后的岗位津贴标准（用于1月先涨、年中再涨场景）。 */
    janPostAllowance?: number
    /** 变动前岗位等级（如 专技7级 / 专技10级 / 见习期）。 */
    beforePostLevel?: string
    /** 变动后岗位等级（如 专技6级 / 专技9级）。 */
    afterPostLevel?: string
    /** 档案中记录的上年度12月应执行岗位工资（用于核对去年12月是否未及时兑资）。 */
    priorDecBasePostSalary?: number
    /** 档案中记录的上年度12月应执行薪级工资（用于核对去年12月是否未及时兑资）。 */
    priorDecBaseGradeSalary?: number
    /** 是否来自见习转正定级花名册（起薪年月即当月执行，如 2026-09 -> 8+4）。 */
    isProbationRegularization?: boolean
    amounts: Record<string, number>
  }>
  /** 可选：去年12月未及时兑资时，按档案应执行标准修正前月基本工资（默认 false，仅提醒不静默覆盖）。 */
  preferArchivePriorDecBaseSalary?: boolean
  /** 可选：官方《奖励性绩效工资计算过渡表》.xlsx 模板路径，套用并保留原样表与签字说明。 */
  templatePath?: string
  /** 可选：目标考核年度，默认取后月所属年度。 */
  targetYear?: number
}

export type PerformancePayrollHistoryGenerateInput = {
  firstPeriod: IntegratedHistorySalaryPeriod
  secondPeriod: IntegratedHistorySalaryPeriod
  /** 可选：最新《工资相关数据简表》路径（用于自动计算年中晋级分段月数与最新津贴）。 */
  briefPath?: string
  /** 可选：工资档案已识别批次 ID 列表（无 Excel 简表时可直接调用档案批次或照片识别结果参与计算）。 */
  archiveBatchIds?: string[]
  /** 可选：经办人在校准弹窗明确点击「忽略剩余差异」后放行带差异的档案行（默认 false，严禁脏数据入算）。 */
  ignoreArchiveCalibrationIssues?: boolean
  /** 可选：去年12月未及时兑资时，按档案应执行标准修正前月基本工资（默认 false，仅提醒不静默覆盖）。 */
  preferArchivePriorDecBaseSalary?: boolean
  /** 可选：官方《奖励性绩效工资计算过渡表》.xlsx 模板路径。 */
  templatePath?: string
}

export type PerformancePayrollLocalGenerateInput = PerformancePayrollHistoryGenerateInput & {
  firstWorkbookPath: string
  secondWorkbookPath: string
}

export type PerformancePayrollGenerateResult = {
  ok: boolean
  filePath: string
  rowCount: number
  matchedCount: number
  changedCount: number
  normalCount?: number
  firstMissingCount: number
  secondMissingCount: number
  firstEligibleCount: number
  secondEligibleCount: number
  firstExcludedCount: number
  secondExcludedCount: number
  diffCount?: number
  /** 前月实发基本工资与档案上年度12月应执行标准不一致的人数。 */
  priorDecMismatchCount?: number
  /** 本次是否已按档案应执行标准修正前月基本工资。 */
  priorDecCorrected?: boolean
  usedBrief?: boolean
  usedTemplate?: boolean
  warnings: string[]
}

export type UnitSettings = {
  unitFullName: string
  unitImportCode: string
  schoolLevel: string
  functionCode: string
  retiredFunctionCode: string
  retiredFunctionName: string
  budgetActiveCode: string
  budgetRetiredCode: string
  socialPayeeName: string
  socialPayeeBank: string
  socialPayeeAccount: string
  /** 默认跟随五险缴存账户；关闭后可单独设置个税收款账户。 */
  taxPayeeSameAsSocial: boolean
  taxPayeeName: string
  taxPayeeBank: string
  taxPayeeAccount: string
  housingPayeeName: string
  housingPayeeBank: string
  housingPayeeAccount: string
  /** 历史兼容字段；一体化工资导出已改为运行时自动探测工资类别 */
  salaryExportSaltypes?: SalaryExportSaltype[]
  /**
   * 本单位有没有临时人员。不是所有单位都有，默认关闭。
   *
   * 打开后工资月结的源文件区多出「临时人员工资表」一项，并启用两类人员的拆分核对；
   * 关闭时整条链路不出现，界面与关闭前完全一致。这个开关在系统已有业务数据后仍可改动
   * ——单位随时可能开始或停止用临时人员，锁死它等于让开关不可用。
   */
  hasTemporaryStaff?: boolean
  /** 月度报账时，校聘工资及其保险金额对应报账当月还是上月。 */
  schoolHireSalaryPeriodMode?: 'current-month' | 'previous-month'
  /**
   * 职工大额医疗互助保险的每人每月标准，单位元。当前是 5 元。
   *
   * **不写死在代码里。** 这是该期该地的计费标准，会变；每月核对时还会拿申报文件
   * 反算一遍（申报大额金额 ÷ 缴费人数），对不上就报出来，而不是按旧标准静默算错。
   * 临时人员工资表里没有大额医疗列时，用它 × 参保人数补出临时侧金额。
   */
  largeMedicalMonthlyRate?: number
}

export type UnitSettingsLockState = {
  locked: boolean
  rowCount: number
  tables: Array<{
    name: string
    rows: number
  }>
}

export type MonthlyPayrollReportSheet = {
  name: string
  columns: string[]
  rows: Array<Array<string | number>>
  showColumnHeader?: boolean
  merges?: string[]
  columnWidths?: number[]
  rowHeights?: Array<number | null>
}

export type MonthlyPayrollRun = {
  id: number
  year: number
  month: number
  unitFullName: string
  activeCount: number
  survivorCount: number
  retiredHousingCount: number
  salaryTotal: number
  withholdingTotal: number
  taxTotal: number
  actualPay: number
  activeActualPay: number
  survivorActualPay: number
  retiredHousingActualPay: number
  retiredHousing: number
  sourceSalaryPath: string | null
  sourceSocialPath: string | null
  sourceTaxPath: string | null
  insuranceImportPath: string | null
  voucherImportPath: string | null
  salaryImportPath: string | null
  payrollBackpayPath: string | null
  /** 退休房补变动文件（一体化工资变动导入，只填住房补贴）。 */
  retiredSalaryImportPath: string | null
  /** 退休补发文件（一体化退休补发 8 列模板）。 */
  retiredBackpayPath: string | null
  /**
   * 逐文件推送结果。「工资」整体只有一个状态，退休变动成功、补发失败时会误报；
   * 补发防重复也要按本期已上传过的内容判断，所以每个上传文件单独留一条。
   */
  pushFileResults: MonthlyPayrollPushFileResult[]
  reportFingerprint: string | null
  taxField: MonthlyPayrollTaxField | null
  dataSourceMode: MonthlyPayrollDataSourceMode | null
  archivedAt: string | null
  archiveDir: string | null
  canCancelIncompleteMonthClose?: boolean
  archiveManifest: string[]
  reportSnapshot?: MonthlyPayrollReportResult | null
  /** 历史列表精简版只带对账摘要（不带完整 reportSnapshot），点开某条报表时再懒加载完整快照。 */
  reconciliation?: MonthlyPayrollReconciliationResult | null
  /** 列表精简版专用：这条记录有没有报表快照。有快照就能重出一体化导入文件。 */
  hasReportSnapshot?: boolean
  isOutdated: boolean
  outdatedAt: string | null
  outdatedReason: string | null
  insurancePushStatus: MonthlyPayrollPushStatus
  voucherPushStatus: MonthlyPayrollPushStatus
  salaryPushStatus: MonthlyPayrollPushStatus
  insurancePushedAt: string | null
  voucherPushedAt: string | null
  salaryPushedAt: string | null
  /** 工资自动送审是否已完成：分两次报（先工资后社保）时，第二次全部推送据此跳过重复送审 */
  salaryReviewStatus: MonthlyPayrollReviewStatus
  salaryReviewedAt: string | null
  /** 额度匹配使用的本地工资汇总。 */
  quotaMatchLocalSummary?: SalaryQuotaMatchLocalSummary | null
  createdAt: string
}

export type MonthlyPayrollReconciliationStatus = 'passed' | 'failed' | 'warning' | 'not_run'

export type MonthlyPayrollReconciliationIssue = {
  severity: 'error' | 'warning'
  checkKey: string
  checkName: string
  category: string
  message: string
  name?: string
  idCard?: string
  fieldName?: string
  sourceValue?: number
  databaseValue?: number
  reportValue?: number
  difference?: number
  suggestion?: string
}

export type MonthlyPayrollReconciliationCheck = {
  key: string
  name: string
  status: MonthlyPayrollReconciliationStatus
  checkedCount: number
  issueCount: number
  summary: string
}

export type MonthlyPayrollReconciliationResult = {
  status: MonthlyPayrollReconciliationStatus
  generatedAt: string
  summary: string
  checks: MonthlyPayrollReconciliationCheck[]
  issues: MonthlyPayrollReconciliationIssue[]
}

export type MonthlyPayrollPushGuardResult =
  | { ok: true }
  | {
      ok: false
      reason: string
      reconciliation?: MonthlyPayrollReconciliationResult | null
    }

export type MonthlyPayrollPushTarget = 'insurance' | 'voucher' | 'salary'

export type MonthlyPayrollPushStatus =
  | 'not-pushed'
  | 'queued'
  | 'success'
  | 'failed'
  | 'unknown'
  | 'needs-repush'

export type MonthlyPayrollReviewStatus = 'not-reviewed' | 'success' | 'failed'

/** 上传到一体化工资系统的文件种类。 */
export type MonthlyPayrollPushFileKind = 'salary' | 'retired-salary' | 'backpay' | 'retired-backpay'

/**
 * 单个文件的上传结果：
 *   - success：接口明确返回成功；
 *   - failed：请求还没发出、或服务端明确拒绝，可以放心重来；
 *   - unknown：请求已经发出但结果不明（超时、网络中断、5xx、返回页面）。补发是累加导入，
 *     结果不明时绝不自动重传，要人到一体化里核实。
 */
export type MonthlyPayrollPushFileOutcome = 'success' | 'failed' | 'unknown'

export type MonthlyPayrollPushFileResult = {
  kind: MonthlyPayrollPushFileKind
  fileName: string
  /** 拆分后的工资类别（补发按类别拆、退休变动按类别编码拆）。 */
  salaryType?: string
  outcome: MonthlyPayrollPushFileOutcome
  message?: string
  /** 补发文件逐行的业务键（证件号码|年|月|类别），用于本期跨记录防重复。 */
  rowKeys?: string[]
  at: string
}

/** 推送前的补发文件检查结果：被拦下的不自动上传。 */
export type BackpayPushFilePlan = BackpaySplitFile & {
  kind: 'backpay' | 'retired-backpay'
  rowKeys: string[]
  blockedReason?: string
}

/** 推送前拆出的工资变动文件（在职工资导入 / 退休房补变动），每个工资类别 × 批次一份。 */
export type SalaryChangePushFile = LocalFileBase64 & {
  salaryType: string
  rowCount: number
  /** 文件里的工资批次编码（如 001），上传时用来唯一匹配一体化批次。 */
  batchCode: string
}

export type MonthlyPayrollSalaryPushPlan = {
  /** 在职工资导入：每个工资类别 × 批次一份，走工资变动导入接口。 */
  salaryFiles: SalaryChangePushFile[]
  /** 退休房补变动：每个工资类别一份，走工资变动导入接口。 */
  retiredSalaryFiles: SalaryChangePushFile[]
  /** 在职补发与退休补发，按工资类别拆好，带防重复判断。被拦下的不自动上传。 */
  backpayFiles: BackpayPushFilePlan[]
  warnings: string[]
}

export type MonthlyPayrollSourceKind = 'salary' | 'social' | 'tax'

export type MonthlyPayrollSourceVersionStatus = 'current' | 'replaced'

export type MonthlyPayrollSourceVersion = {
  id: number
  year: number
  month: number
  kind: MonthlyPayrollSourceKind
  filePath: string
  archivePath: string | null
  fileName: string
  fileSize: number
  sha256: string
  rowCount: number
  totalAmount: number
  summary: Record<string, unknown>
  status: MonthlyPayrollSourceVersionStatus
  replacedAt: string | null
  createdAt: string
}

export type RecycleBinBatch = {
  id: number
  kind: string
  targetType: string | null
  targetName: string | null
  reason: string | null
  recordCount: number
  createdAt: string
}

export type RecycleBinRestoreResult = {
  batchId: number
  restoredRows: number
  skippedRows: number
  conflictRows: number
  failedRows: number
  messages: string[]
}

export type MonthlyPayrollArchiveResult = {
  run: MonthlyPayrollRun
  archiveDir: string
  files: string[]
  /** 本次月结后，作为中转工作区的三张工资数据表前滚结果。 */
  periodAdvance?: MonthlyPayrollWorksheetPeriodAdvance
}

export type MonthlyPayrollWorksheetPeriodAdvance = {
  from: { year: number; month: number }
  to: { year: number; month: number }
  worksheetRows: Array<{
    worksheetName: '在职工资' | '退休工资' | '其他工资'
    rowCount: number
  }>
}

export type MonthlyPayrollReportResult = {
  insuranceOutputAmounts?: Record<string, number>
  insuranceFinalResults?: import('./insuranceAssessment').InsuranceFinalResult[]
  ok: boolean
  message: string
  outputWorkbookPath?: string
  insuranceImportPath?: string
  salaryImportPath?: string
  payrollBackpayPath?: string
  voucherImportPath?: string
  sourceSalaryOriginalPath?: string
  taxField?: MonthlyPayrollTaxField
  processScope?: MonthlyPayrollProcessScope
  dataSourceMode?: MonthlyPayrollDataSourceMode
  voucherPageCounts?: MonthlyPayrollVoucherPageCounts
  reconciliation?: MonthlyPayrollReconciliationResult
  sheets: MonthlyPayrollReportSheet[]
  /**
   * 工资导入 .xls 的落盘素材。保险导入/凭证/补发工资都能直接从 sheets 重出，
   * 只有工资导入是从原始工资表解析结果生成的、sheets 里没有，所以单独留一份，
   * 让快照自足——另一台机器同步到这条记录后可以一比一重出四个导入文件。
   */
  salaryImportSheets?: SalaryImportWorkbookSheetPayload[]
  /** 退休房补变动文件路径与落盘素材（同理：让另一台机器能一比一重出）。 */
  retiredSalaryImportPath?: string
  retiredSalaryImportSheets?: SalaryImportWorkbookSheetPayload[]
  /** 退休补发文件路径；素材就是 sheets 里的「退休补发工资」。 */
  retiredBackpayPath?: string
  /** 生成时的提醒（不阻断报账），例如退休房补变动无法判断、上月变动文件未记录推送成功。 */
  warnings?: string[]
}

export type SalaryImportWorkbookSheetPayload = {
  name: string
  aoa: Array<Array<string | number>>
}

export type MonthlyPayrollImportFileKind =
  | 'insurance'
  | 'voucher'
  | 'backpay'
  | 'salary'
  | 'retiredSalary'
  | 'retiredBackpay'

export type MonthlyPayrollImportFileOutcome = 'reused' | 'rebuilt' | 'unavailable'

export type MonthlyPayrollImportFileItem = {
  kind: MonthlyPayrollImportFileKind
  label: string
  outcome: MonthlyPayrollImportFileOutcome
  path?: string
  reason?: string
}

/** 「重出一体化导入文件」的结果：哪几个复用了本机已有、哪几个从快照重建、哪几个建不出来。 */
export type MonthlyPayrollImportFileResult = {
  runId: number
  outputDir: string
  items: MonthlyPayrollImportFileItem[]
  insuranceImportPath?: string
  voucherImportPath?: string
  payrollBackpayPath?: string
  salaryImportPath?: string
  retiredSalaryImportPath?: string
  retiredBackpayPath?: string
  message: string
}

export type MonthlyPayrollVoucherPageCounts = {
  insuranceAttachmentPages: number
  salaryWorkbookPages: number
  survivorWorkbookPages: number
  retiredHousingPages: number
  salaryAttachmentPages: number
}

export type PrinterSummary = {
  name: string
  displayName: string
  isDefault: boolean
  status?: string
}

/**
 * 工资表及相关报表的打印纸张。选中哪种，所有相关表就按哪种排版。
 *   small  A4 供纸、顶部 210×130mm 为裁剪内容区
 *   a4     A4 页面铺满
 * 两者页面宽度相同，所以字号、列宽、缩放完全一致，只是 A4 每页装的行更多。
 */
export type SalaryPrintPaper = 'a4' | 'small'

/** 跟在工资表之后一并打印的报表页（退休房补），取自 MonthlyPayrollReportSheet。 */
export type SalaryPrintExtraSheet = {
  name: string
  rows: Array<Array<string | number>>
  merges?: string[]
  columnWidths?: number[]
}

export type MonthlyPayrollPrintSettings = {
  reportPrinterName: string
  reportOffsetX: number
  reportScale: number
  voucherPrinterName: string
  voucherOffsetX: number
  voucherOffsetY: number
  voucherOffsetPresetVersion?: number
  /** 工资表 HTML 打印/导出 PDF 的纸张，默认 210×130。 */
  salaryPaper?: SalaryPrintPaper
  /** 临时工资原默认 A4 横向；其当前纸张和打印机独立于在职工资报表。 */
  temporaryPayrollPrinterName?: string
  temporaryPayrollPaper?: SalaryPrintPaper
  /** 本机打印配置版本；只迁移一次旧界面比例和模板比例的乘积。 */
  printProfileVersion?: 1
  /** 按打印机、报表、纸张保存的最终排版参数，不参加两机同步。 */
  reportProfiles?: Record<string, import('./reportPrintSettings').ReportPrintProfile>
  /** 针式套打只记字体、字号和毫米偏移，整张纸始终按 100% 输出。 */
  voucherProfiles?: Record<string, import('./reportPrintSettings').VoucherPrintProfile>
}

export type SystemPrintFont = {
  family: string
  displayName: string
}

export type MonthlyPayrollSalaryPrintPageSummary = {
  items: Array<{
    label: string
    sheetName: string
    pages: number
  }>
  totalPages: number
}

export type PrintRequest = {
  printerName?: string
  landscape?: boolean
  scaleFactor?: number
  pageSize?: {
    width: number
    height: number
  }
}

export type AnnualAdjustmentFilePick = {
  filePath: string
  fileName: string
}

export type AnnualAdjustmentChooseFilesRequest = {
  title?: string
  multi?: boolean
}

export type AnnualAdjustmentPreviewInput = {
  salaryWorkbookPath: string
  housingAccountWorkbookPath?: string
  insuranceDetailWorkbookPaths: string[]
}

export type AnnualAdjustmentSourceRow = {
  sourceFile: string
  rowNumber: number
  idCard: string
  name: string
  rate: string
  amount: number
  fieldName: string
  targetIdCard?: string
  status: 'matched' | 'id-conflict' | 'missing' | 'skipped'
  reason: string
}

export type AnnualIntegratedChangePreview = {
  idCard: string
  name: string
  fieldName: string
  sourceValue: number
  targetValue: number
  reason: string
}

export type PersonalTaxImportGenerateInput = {
  templateWorkbookPath?: string
  incomeFields: string[]
}

export type PersonalTaxImportGenerateResult = {
  ok: boolean
  filePath: string
  rowCount: number
  incomeTotal: number
  pensionTotal: number
  medicalTotal: number
  unemploymentTotal: number
  housingTotal: number
  annuityTotal: number
}

// ===== 社保基数两阶段（预览→确认→应用）流程 =====
// 数据源：salary-workbook=工资表花名册；integrated=本地在职工资(一体化数据)。默认 salary-workbook。
export type SocialBaseDataSourceMode = 'salary-workbook' | 'integrated'

export type SocialBasePreviewInput = {
  dataSourceMode: SocialBaseDataSourceMode
  includeHousing?: boolean
  salaryWorkbookPath?: string
  housingAccountWorkbookPath?: string
  socialBaseTemplatePath?: string
  housingTemplatePath?: string
}

// 多批次歧义时的可选批次及其当前值，供用户选目标批次（默认 001）
export type SocialBaseBatchOption = {
  batchCode: string
  currentValue: number
}

export type SocialBaseManualChange = AnnualIntegratedChangePreview & {
  batchOptions: SocialBaseBatchOption[]
  defaultBatchCode: string
}

// 用户对某人某字段选定的目标批次
export type SocialBaseBatchSelection = {
  idCard: string
  fieldName: string
  batchCode: string
}

export type SocialBasePreview = {
  previewId: string
  version: number
  executionPeriod?: { year: number; month: number }
  dataSourceMode: SocialBaseDataSourceMode
  unitName: string
  personCount: number
  changedPeopleCount: number
  baseTotal: number
  housingAmountTotal: number
  autoChanges: AnnualIntegratedChangePreview[]
  manualChanges: SocialBaseManualChange[]
  missing: AnnualIntegratedChangePreview[]
  canWriteSalaryWorkbook: boolean
  housingAccountAvailable: boolean
  warnings: string[]
}

export type SocialBaseApplyInput = {
  previewId: string
  version: number
}

export type SocialBaseExportInput = SocialBaseApplyInput & {
  batchSelections: SocialBaseBatchSelection[]
}

export type SocialBaseReviewRow = {
  name: string
  idCard: string
  fieldName: string
  batchCode: string
  oldValue: number
  newValue: number
  difference: number
  reason: string
}

// 变动明细表行：只保留新值（旧值不保留）
export type SocialBaseChangeRow = {
  idCard: string
  name: string
  pension: number
  annuity: number
  medical: number
  unemployment: number
  housing: number
  deductionTotal: number
  netPay: number
  batchNote?: string
}

export type SocialBaseApplyResult = {
  previewId: string
  version: number
  reviewPath: string
  reviewRows: SocialBaseReviewRow[]
  canApply: boolean
  blockers: string[]
  status: 'exported' | 'applied' | 'no-changes'
  ok: boolean
  message: string
  socialBasePath: string
  housingDeclarationPath?: string
  housingMissingLogPath?: string
  changeDetailPath?: string
  changedPeopleCount: number
  salaryOutputPath?: string
  salaryBackupPath?: string
  salaryApplied?: number
  integratedApplied?: number
  baseTotal: number
  housingAmountTotal?: number
  warnings: string[]
}

export type ImportBatchSummary = {
  id: number
  sourceName: string
  worksheetName?: string
  worksheetId?: string
  status: 'imported' | 'failed' | 'rolled-back'
  rowCount: number
  insertedRows?: number
  updatedRows?: number
  unchangedRows?: number
  message?: string
  createdAt: string
  splitSummaries?: ImportBatchSummary[]
}

export type ImportPreviewChange = {
  fieldName: string
  columnName: string
  currentValue: WorksheetRecordValue
  nextValue: WorksheetRecordValue
}

export type ImportPreviewDiffExample = {
  rowNumber?: number
  key: string
  action: 'insert' | 'update'
  changes: ImportPreviewChange[]
}

export type ImportPreviewDiff = {
  uniqueFieldName?: string
  insertedRows: number
  updatedRows: number
  unchangedRows: number
  missingKeyRows: number
  changedCells: number
  requiresConfirmation: boolean
  examples: ImportPreviewDiffExample[]
}

export type ImportPreviewRow = {
  rowNumber: number
  values: Record<string, WorksheetRecordValue>
  warnings: string[]
}

export type ImportPreview = {
  worksheetId: string
  worksheetName: string
  matchedHeaders: Array<{ source: string; columnName: string; fieldName: string }>
  unknownHeaders: string[]
  rows: ImportPreviewRow[]
  totalRows: number
  diff?: ImportPreviewDiff
}

export type WorksheetMutationResult = {
  worksheetId: string
  worksheetName: string
  affectedRows: number
}

export type TownshipNameIssue = {
  name: string
  rowId: number
  reason: 'not-found' | 'duplicate' | 'conflict'
  matchedCount: number
}

export type TownshipIdCardFillResult = {
  updatedRows: number
  notFoundRows: number
  duplicateRows: number
  conflictRows: number
  issues: TownshipNameIssue[]
}

export type BackupSummary = {
  fileName: string
  filePath: string
  sizeBytes: number
  createdAt: string
}

export type FullBackupSummary = BackupSummary & {
  includedFiles: number
  databaseIncluded: boolean
  importFolderIncluded: boolean
  exchangeFolderIncluded: boolean
}

// ---------------------------------------------------------------------------
// 调资简表比对（shared/salaryBrief.ts 的对外形状）
// ---------------------------------------------------------------------------

export type SalaryBriefPreviewInput = {
  filePath: string
  /** 人工指定：简表人员编号 → 在职工资里的证件号码。 */
  assignments?: Record<string, string>
}

export type SalaryBriefChangeView = {
  key: string
  idCard: string
  personCode: string
  name: string
  field: string
  localValue: number
  briefValue: number
  /** decrease：简表低于本地；zeroing：简表为 0、本地不是 0。两者默认不勾选，逐条确认。 */
  flag: 'normal' | 'decrease' | 'zeroing'
}

export type SalaryBriefPreview = {
  filePath: string
  fileName: string
  title: string
  cutoff: string
  /** 当前单位的报账模式：integrated 写本地在职工资；salary-workbook 只导出差异清单。 */
  mode: MonthlyPayrollDataSourceMode
  briefCount: number
  matchedCount: number
  matchedByName: number
  changes: SalaryBriefChangeView[]
  unmatched: Array<{
    personCode: string
    name: string
    rank: string
    reason: string
    candidates: Array<{ idCard: string; name: string }>
  }>
  localOnly: Array<{ idCard: string; name: string }>
  warnings: string[]
}

export type SalaryBriefApplyInput = SalaryBriefPreviewInput & {
  selectedKeys: string[]
}

export type SalaryBriefApplyResult = {
  batchId: number
  mode: MonthlyPayrollDataSourceMode
  updatedRows: number
  updatedFields: number
  exportPath?: string
  messages: string[]
}

export type SalaryBriefRevertResult = {
  batchId: number
  restoredRows: number
  skippedRows: number
  message: string
}

/** 本地历史《工资相关数据简表》归档条目（不纳入双机同步）。 */
export type SavedSalaryBriefSummary = {
  id: string
  fileName: string
  storedPath: string
  snapshotPath: string
  title: string
  /** 简表标题中的截止年月（YYYY-MM），未识别时为空字符串。 */
  cutoff: string
  recordCount: number
  sha256: string
  importedAt: string
  isCurrent: boolean
}

// ---------------------------------------------------------------------------
// 年度调资补发测算与落账（Phase 3 扩展）
// ---------------------------------------------------------------------------

import type {
  BackpayCalculationOutput,
  EnginePreference,
  ManualOverridePatch,
  PersonAdjustmentPreview
} from './salaryAdjustmentBackpay'
import type { ParsedRosterFile } from './salaryRosterParser'

export type SalaryBriefParseRostersInput = {
  filePaths: string[]
}

export type SalaryBriefParseRostersResult = {
  rosters: ParsedRosterFile[]
  warnings: string[]
}

export type SalaryBriefBackpayPreviewInput = {
  filePath: string
  rosterPaths?: string[]
  /** 可选：引入「工资档案」中已识别的批次 ID 列表（支持与简表/花名册组合，也支持无 Excel 单独测算）。 */
  archiveBatchIds?: string[]
  /** 可选：经办人在校准弹窗明确点击「忽略剩余差异」后放行带差异的档案行（默认 false，严禁脏数据入算）。 */
  ignoreArchiveCalibrationIssues?: boolean
  adjustmentYear: number
  cashOutYm: string
  defaultPromotionEffectiveYm?: string
  enginePreference?: EnginePreference
  assignments?: Record<string, string>
  overrides?: ManualOverridePatch[]
}

export type SalaryBriefBackpayPreview = {
  filePath: string
  fileName: string
  title: string
  cutoff: string
  mode: MonthlyPayrollDataSourceMode
  period: { year: number; month: number }
  briefCount: number
  matchedCount: number
  matchedByName: number
  /** 防陈旧落账签名：绑定当前在职台账四项标准+基本补发+期间+模式。 */
  snapshotHash: string
  rosters: ParsedRosterFile[]
  calculation: BackpayCalculationOutput
  /** 兼容展示与核对的原简表汇总告警。 */
  warnings: string[]
}

export type SalaryBriefBackpayApplyMode = 'overwrite' | 'accumulate'

export type SalaryBriefBackpayApplyInput = SalaryBriefBackpayPreviewInput & {
  snapshotHash: string
  /** 是否更新在职工资四项标准（岗位工资、薪级工资、岗位津贴、生活补贴；含教护津贴时联动）。 */
  applyStandards: boolean
  /** 是否将补发金额写入在职工资「基本补发」列（正数=补发，负数=补扣）。 */
  applyBasicBackpay: boolean
  /** 基本补发写入策略：覆盖当前值或累加到当前值。 */
  basicBackpayMode: SalaryBriefBackpayApplyMode
  /** 明确勾选要落账的在职人员 personKey（即 idCard）列表。 */
  selectedPersonKeys: string[]
}

export type SalaryBriefBackpayApplyResult = {
  batchId: number
  mode: MonthlyPayrollDataSourceMode
  updatedRows: number
  updatedStandardFields: number
  updatedBackpayRows: number
  totalBackpayWritten: number
  messages: string[]
}

export type SalaryBriefExportChangeDetailInput = SalaryBriefBackpayPreviewInput

export type SalaryBriefExportFiscalBackpayInput = SalaryBriefBackpayPreviewInput & {
  /** 仅导出勾选人员或导出全部变动在职人员（默认仅勾选）。 */
  selectedPersonKeys?: string[]
}

export type SalaryBriefExportResult = {
  filePath: string
  fileName: string
  rowCount: number
  totalBackpay: number
  messages: string[]
}

export type SalaryBriefPersonPreviewItem = PersonAdjustmentPreview

// ---------------------------------------------------------------------------
// 乡镇补贴核对（shared/townshipAllowanceCheck.ts 的对外形状）
// ---------------------------------------------------------------------------

export type TownshipCheckChangeView = {
  key: string
  idCard: string
  name: string
  current: number
  expected: number
  township: number
  remote: number
  flag: 'normal' | 'decrease' | 'zeroing'
  notInTable: boolean
}

export type TownshipCheckPreview = {
  mode: MonthlyPayrollDataSourceMode
  remoteStandard: number
  tableCount: number
  /** 程序最近一次自动递增乡镇工作年限的年份。 */
  lastIncreaseYear: number | null
  changes: TownshipCheckChangeView[]
  tableOnly: Array<{ idCard: string; name: string }>
  warnings: string[]
}

export type TownshipCheckApplyResult = {
  mode: MonthlyPayrollDataSourceMode
  updatedRows: number
  exportPath?: string
  messages: string[]
}

export type TownshipCheckRevertResult = {
  batchId: number
  restoredRows: number
  skippedRows: number
  message: string
}

// ---------------------------------------------------------------------------
// 退休房补调整（退休工资页「调整房补」）
// ---------------------------------------------------------------------------

export type RetireeHousingChangeView = {
  key: string
  idCard: string
  name: string
  previousDecember: number
  pension: number
  current: number
  target: number
  /** decrease：新房补低于当前；默认不勾选，逐条确认。 */
  flag: 'normal' | 'decrease'
}

export type RetireeHousingPreview = {
  filePath: string
  fileName: string
  /** 上年房补基数取的期间（YYYY-12）。 */
  basePeriod: string
  /** 基本养老金取的费款所属期（YYYY-MM）；文件没有所属期列时为空。 */
  pensionPeriod: string
  changes: RetireeHousingChangeView[]
  /** 已经是新标准、无需调整的人数。 */
  unchanged: number
  skipped: Array<{ idCard: string; name: string; reason: string }>
  /** 人员明细导出里有、退休工资里没有的人。 */
  pensionOnly: Array<{ idCard: string; name: string }>
}

export type RetireeHousingApplyInput = {
  filePath: string
  selectedKeys: string[]
}

export type RetireeHousingApplyResult = {
  updatedRows: number
  detailPath: string
  messages: string[]
}

export type RetireeHousingRevertResult = {
  batchId: number
  restoredRows: number
  skippedRows: number
  message: string
}

// ---------------------------------------------------------------------------
// 自动同步（共享文件夹摆渡）
// ---------------------------------------------------------------------------

/** 每台机器各自的设置（不参与两端同步）。 */
export type UnifiedSyncAutoSettings = {
  enabled: boolean
  /** 定时同步间隔（分钟），5～240，默认 20。 */
  intervalMinutes: number
}

/** 自动同步有值得告诉用户的结果时，主进程推给界面的通知。 */
export type UnifiedSyncAutoResult = {
  ok: boolean
  receivedChanges: number
  sentChanges: number
  conflicts: number
  failedPackages: number
  warnings: string[]
  message: string
}

// ---------------------------------------------------------------------------
// 工资年报（shared/payrollAnnualReport.ts 的对外形状）
// ---------------------------------------------------------------------------

import type { AnnualReportRow } from './payrollAnnualReport'

export type PayrollAnnualReportBaseSource = 'history' | 'active'

export type PayrollAnnualReportBasePeriodOption = {
  /** 形如 YYYY-MM */
  period: string
  year: number
  month: number
  source: PayrollAnnualReportBaseSource
  label: string
  rowCount: number
}

export type PayrollAnnualReportYearSummary = {
  year: number
  basePeriod: string
  baseSource: PayrollAnnualReportBaseSource
  rowCount: number
  updatedAt: string
}

export type PayrollAnnualReportDetail = {
  year: number
  basePeriod: string
  baseSource: PayrollAnnualReportBaseSource
  totalPerformance: number
  totalHeadTeacher: number
  totalOvertime: number
  defaultCompulsoryEdu: '是' | '否'
  defaultRaiseTen: '是' | '否'
  defaultRuralAllowance: number
  referenceFileName: string
  rows: AnnualReportRow[]
  updatedByName: string
  updatedAt: string
}

export type PayrollAnnualReportGenerateInput = {
  year: number
  basePeriod: string
  baseSource?: PayrollAnnualReportBaseSource
  totalPerformance: number
  totalHeadTeacher: number
  totalOvertime: number
  defaultCompulsoryEdu?: '是' | '否'
  defaultRaiseTen?: '是' | '否'
  defaultRuralAllowance?: number
  /** 可选：上一年工资年报文件（75 列官方表或 42 列简表）；不传也能生成。 */
  previousReportPath?: string
  /** 可选：最新工资相关数据简表（辅助补全学历、工龄、任职时间）。 */
  briefPath?: string
}

export type PayrollAnnualReportGenerateResult = {
  report: PayrollAnnualReportDetail
  inheritedCount: number
  newOrUnmatchedCount: number
  rowsWithMissingFields: number
  warnings: string[]
}

export type PayrollAnnualReportSaveRowsInput = {
  year: number
  rows: AnnualReportRow[]
  /** 可选：乐观锁版本（页面加载或上次保存时的 updatedAt），不一致时拒绝覆盖。 */
  expectedUpdatedAt?: string
}

export type PayrollAnnualReportExportFormat = 'standard42' | 'official75'

export type PayrollAnnualReportExportInput = {
  year: number
  format: PayrollAnnualReportExportFormat
  /** format === 'official75' 时必填：官方 8-sheet 75 列事业单位年报模板/上年表路径。 */
  templatePath?: string
}

export type PayrollAnnualReportExportResult = {
  filePath: string
  fileName: string
  format: PayrollAnnualReportExportFormat
  rowCount: number
  warnings: string[]
}
