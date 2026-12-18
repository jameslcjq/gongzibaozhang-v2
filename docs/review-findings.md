# 审查发现清单

审查规则见 `docs/review-rules.md`。新发现追加在对应模块下，格式见审查规则第 2 节。

状态：待确认 → 已证实 / 误报 / 不处理 → 已修复

不得在本文件中记录真实人员、工资、身份证号、银行账号、学校账套等数据。

---

## 审查计划

制定日期：2026-10-11；依据版本：`main` / `9b11e85`（工作区有未提交改动，见"开审前提"）。
以下规模与开审前提为 2026-10-11 盘点时的历史记录。**截至 2026-10-15，B01–B37 已完成首轮分批审查并记录；每批覆盖范围、未确认线索及未执行验证见对应章节，不代表全仓每行、全部运行场景均已验证。**

### 规模总览

- `app/src` 共 364 个源文件、约 11.0 万行（主进程约 5.6 万、渲染端约 4.6 万、shared 约 0.8 万）；`app/tests` 约 1.4 万行、113 个单元测试文件。
- 估算口径：一个会话按 2,000–4,000 行主进程代码或 4,000–5,000 行渲染端代码计；超过的拆批。表中"规模"为本批需要通读的文件数 / 行数（不含测试）。

### 开审前提

- 审查规范 1.1 要求工作区干净。当前未提交改动涉及 `monthlyPayrollRuns.ts`、`MonthlyPayrollPage.vue`、报账模块 4 个文件、版本号文件以及若干测试。**B01、B13、B17、B21、B27 在这些改动提交或撤销前不宜开审**，否则结论可能混入半成品。
- 其余批次不碰这些文件，可先行。

### 批次表（按建议审查顺序排列）

| 批次 | 模块 | 风险 | 规模 | 相关规则（AGENTS.md） | 状态 |
|---|---|---|---|---|---|
| B01 | 月结 / 反月结（结转→归档→推进；反月结；重跑指纹比对） | 高 | 9 文件 / ~2.6k | Monthly Close 1–4；回滚说明（数据随同步扩散） | 已审（2026-10-13，`f04b051`） |
| B02 | 一体化三张工资表写入与初始化（自动导入、手动导入、期间护栏、在职/退休换表拦截、初始化、导入回滚） | 高 | 10 文件 / ~3.3k | Salary Import 4、8；回滚说明（清空本表） | 已审（2026-10-13，`1d1facd`） |
| B03 | 历史工资档案（回补、文件导入、重新同步本月、清空） | 高 | 7 文件 / ~1.8k | Monthly Close 4（封存只读、local 不被覆盖）、6 | 已审（2026-10-13，`24c45f9`） |
| B04 | 两机同步 A：同步引擎与同步包 | 高 | 7 文件 / ~2.4k | Unified Sync 1–5；Clean-Build 1、6 | 已审（2026-10-13，`9ea294e`） |
| B05 | 两机同步 B：变更采集、身份、表登记、自动同步、同步后失效标记 | 高 | 17 文件 / ~2.8k | Unified Sync 1–5；预算/经费年报"删功能留表" | 已审（2026-10-13，`52aa72e`；覆盖与限制见 B05） |
| B06 | 数据库初始化与启动校验（工资库建表、报账迁移、元数据） | 高 | 9 文件 / ~2.0k | Unified Sync 4–5；Clean-Build 1 | 已审（2026-10-13，`52aa72e`；覆盖与限制见 B06） |
| B07 | 备份 / 恢复、实例路径与输出目录 | 高 | 9 文件 / ~1.9k | Output Directories；Project Paths；回滚说明 | 已审（2026-10-13，`52aa72e`；覆盖与限制见 B07） |
| B08 | 导入识别与分流（监控目录、按内容识别、别名候选、已导入/导入失败） | 高 | 7 文件 / ~2.0k | Salary Import 1–7；Clean-Build 4 | 已审（2026-10-13，`52aa72e`；覆盖与限制见 B08） |
| B09 | 工作表增删改、清空本表、回收站、操作记录、在职转退休、全部清空 | 高 | 9 文件 / ~2.4k | 回滚说明（三表破坏性操作必须走清空本表）；Salary Import 8 | 已审（2026-10-13，`52aa72e`；覆盖与限制见 B09） |
| B10 | 月度工资报账生成 A：工资表模式（源文件版本、解析、取数、期间校验、个税/社保汇总） | 高 | 14 文件 / ~4.2k | General 2–4；Salary Import 3；Monthly Close 2 | 已审（2026-10-14，`52aa72e`；覆盖与限制见 B10） |
| B11 | 月度工资报账生成 B：一体化模式计算（扣款口径、期间交叉核对、批次合计） | 高 | 6 文件 / ~2.1k | General 2–4；Salary Import 8 末两条；Monthly Close 6 | 已审（2026-10-14，`52aa72e`；覆盖与限制见 B11） |
| B12 | 凭证表与对账 | 高 | 4 文件 / ~1.2k | General 3 | 已审（2026-10-14，`52aa72e`；覆盖与限制见 B12） |
| B13 | 回传文件与推送防重复（在职变动、退休房补变动、补发累加、推送/验收状态、导入文件重建） | 高 | 14 文件 / ~2.3k | Salary Import 8 末条（needs-repush）；退休房补与回传（Relevant Code 节） | 已审（2026-10-14，`52aa72e`；覆盖与限制见 B13） |
| B14 | 工资调整写入（调资简表、调整房补、新房补、乡镇补贴核对、留痕与撤销） | 高 | 13 文件 / ~2.5k | Monthly Close 5–6；退休房补规则（基数取上年 12 月历史） | 已审（2026-10-14，`52aa72e`；覆盖与限制见 B14） |
| B15 | 年度调整（社保基数预览/写入、个税导入表生成） | 高 | 3 文件 / ~3.5k | Monthly Close 6（人事看最新）；Output Directories | 已审（2026-10-14，`52aa72e`；覆盖与限制见 B15） |
| B16 | 授权、IPC 安全与文件访问边界 | 高 | 16 文件 / ~3.5k | Clean-Build 5；维护硬性规则 11（核心公共组件） | 已审（2026-10-14，`52aa72e`；覆盖与限制见 B16） |
| B17 | 报账批次（打包、确认、撤销、备注、通用增删改、表格导入） | 高 | 15 文件 / ~2.3k | Output Directories；Unified Sync 2 | 已审（2 项 P2） |
| B18 | 一体化门户推送·工资（额度匹配、送审、工资系统导入、导出、推送前检查） | 高 | 8 文件 / ~5.6k（渲染端注入脚本） | Clean-Build 2–3；General 4 | 已审（3 项 P2；覆盖限制见 B18） |
| B19 | 一体化门户推送·凭证（自动生成、自动录入、推送、科目映射） | 高 | 7 文件 / ~4.0k | Clean-Build 2–3 | 已审（3 项 P2；覆盖限制见 B19） |
| B20 | 一体化门户·直接支付同步与社保推送 | 高 | 8 文件 / ~3.0k | Clean-Build 2–3；Unified Sync 2 | 已审（2 项 P2；覆盖限制见 B20） |
| B21 | 月度工资页面（渲染端关卡、只处理当月、数据源模式显示） | 中 | 6 文件 / ~4.8k | General 3–5 | 已审（P2 2、P3 1；覆盖限制见 B21） |
| B22 | 发票识别解析（PDF/OFD 解析、识别 worker、分类） | 中 | 12 文件 / ~2.7k | Salary Import 1（报账发票也走同一导入目录） | 已审（2 项 P2；覆盖限制见 B22） |
| B23 | 发票登记入库（去重、分期、发票工作簿导入、待处理队列） | 中 | 13 文件 / ~2.1k | Salary Import 1；Unified Sync 2 | 已审（3 项 P2；覆盖限制见 B23） |
| B24 | 临时人员工资（导入、申报表、对账） | 中 | 8 文件 / ~2.4k | Unified Sync 2；Output Directories | 已审（2 项 P2；覆盖限制见 B24） |
| B25 | 乡镇补贴生成、绩效工资、人员经费预算预填 | 中 | 6 文件 / ~1.6k | Monthly Close 6；Output Directories | 已审（1 项 P2；覆盖限制见 B25） |
| B26 | 人事信息维护与同步（人事主表同步、教师明细、乡镇人员、学历/职级规整、一致性审计） | 中 | 12 文件 / ~3.1k | Monthly Close 5–6；统计数据源只认人事信息 | 已审（2 项 P2；覆盖限制见 B26） |
| B27 | 差旅报账（本地副本与本地修改、多人收款、单据打印） | 中 | 11 文件 / ~4.1k | Unified Sync 2；Clean-Build 3 | 已审（1 项 P2；覆盖限制见 B27） |
| B28 | 移动扫码发票（云端拉取、本地服务、账号） | 中 | 7 文件 / ~1.5k | Clean-Build 3；Unified Sync 4 | 已审（1 项 P2；覆盖限制见 B28） |
| B29 | 工作表页面（渲染端：列表、批量编辑、导入对话框、字段结构） | 中 | 6 文件 / ~2.7k | General 5 | 已审（1 项 P2；覆盖限制见 B29） |
| B30 | 报账页面（渲染端：发票列表、已归档、批量录入、打印） | 中 | 10 文件 / ~5.8k，可能要两个会话 | — | 已审：2 项 P2；未做真实 UI/打印验收 |
| B31 | 一体化·凭证核对与合并 PDF 下载 | 中 | 4 文件 / ~4.4k | Clean-Build 2；Output Directories（合并 PDF 落数据输出） | 已审：1 项 P2；门户 DOM 未实测 |
| B32 | 一体化门户外壳、录制、诊断、导航、预算项目编码 | 中 | 18 文件 / ~6.0k，可能要两个会话 | Clean-Build 2–3；预算模块已删除节 | 已审：1 项 P2；原生/门户交互未实测 |
| B33 | 工资表打印与 PDF | 低 | 11 文件 / ~2.0k | Output Directories | 已审：无新增确定项；实体打印未验证 |
| B34 | 设置、单位配置、规则库 | 低 | 9 文件 / ~2.5k | Clean-Build 4 | 已审：1 项 P2 |
| B35 | 统计报表与透视 | 低 | 6 文件 / ~2.5k | 统计数据源只认人事信息 | 已审：2 项 P2 |
| B36 | 邮件附件下载 | 低 | 9 文件 / ~1.7k | Salary Import 1 | 已审：1 项 P2；无实际收信 |
| B37 | 应用外壳与零散代码 | 低 | 约 12 文件 / ~6.0k（多为 UI 外壳与类型） | — | 已审：1 项 P3；无实际启动 |

### 风险理由（一句话）

| 批次 | 理由 |
|---|---|
| B01 | 顺序错一步当月数据就丢，且结果会随同步扩散到另一台机器。 |
| B02 | 三张表是本地主本，任何绕过"空表全量、非空只增不改"的路径都会让下游覆盖上游。 |
| B03 | 一次"重新同步本月"可覆盖已封存或本地快照期间，是已发生过的事故类型。 |
| B04 | 同步引擎出错会把一台机器的错误数据或缺列写进另一台，基本无法事后分辨。 |
| B05 | 表漏登记或分类错，要么启动被拦停，要么某张业务表静默不同步。 |
| B06 | 建表/迁移出错程序起不来，或两台机器结构不一致导致同步被拒。 |
| B07 | 备份是数据修复的唯一底牌，范围漏一个根目录就恢复不全（已有 P0 先例）。 |
| B08 | 识别错表会把数据写进错误的工资表或被月度专项流程误扣留。 |
| B09 | "清空本表"是三张工资表唯一合法的破坏性入口，回收站恢复失败即丢数据。 |
| B10 | 直接决定报账金额与汇总表，算错即上报错。 |
| B11 | 一体化模式金额计算与期间交叉核对，月份错位会静默算错一个月。 |
| B12 | 凭证金额与明细不符直接进账。 |
| B13 | 防重复失效会让补发重复累加或已推送文件被重复上报。 |
| B14 | 直接改写三张表与人事信息的金额字段，撤销不当会覆盖他人修改。 |
| B15 | 写社保基数并生成个税导入表，影响申报；约 2.9k 行且**没有单元测试**。 |
| B16 | 写操作授权与路径越界检查若有漏口，等于全系统无保护。 |
| B17 | 确认/撤销报账批次决定账面与推送状态，撤销已推送批次有一致性风险。 |
| B18 | 注入脚本把金额填进门户并提交，填错即上报错。 |
| B19 | 凭证自动生成与推送直接进一体化账务。 |
| B20 | 社保推送影响申报；直接支付同步结果写入本地并参与同步。 |
| B21 | "只处理当月"在前端也有一道关卡，但主进程另有校验，出错多为体验问题。 |
| B22 | 识别错金额有人工核对兜底，但会影响报账金额。 |
| B23 | 去重失效会重复报账；有人工核对兜底。 |
| B24 | 生成申报表金额，有对账功能兜底。 |
| B25 | 生成金额文件，需人工复核后才上报。 |
| B26 | 改人事最新值，不直接算金额，但影响报表和后续核算。 |
| B27 | 本地主本与网页记录的覆盖关系复杂，错了会丢本地修改。 |
| B28 | 涉及外网与账号口令，但只进待处理队列，入库需人工确认。 |
| B29–B30 | 渲染端页面，写入都经主进程关卡。 |
| B31 | 以只读核对为主，合并 PDF 只落文件。 |
| B32 | 主要风险是门户依赖渗进主进程业务服务，破坏干净版可拆性。 |
| B33 | 只影响打印；页数喂给凭证附件页码，算错影响有限。 |
| B34 | 配置错误可能影响生成，但改动面小且可见。 |
| B35 | 只读查询。 |
| B36 | 只把附件下到导入目录，后续仍走导入识别。 |
| B37 | 外壳与公共类型，业务逻辑少。 |

### 各批次明细

路径相对 `app/src`（测试相对 `app/tests/unit`）。入口里的 `xxx:yyy` 为 IPC 通道。

**B01 月结 / 反月结**
- 文件：`main/services/monthly-payroll/monthlyPayrollRuns.ts`（重点 `archiveMonthlyPayrollRun` 437 行起、`cancelMonthlyPayrollMonthClose` 718 行起、`moveArchiveFile` / `restoreCompletedArchiveMove` / `cleanupPartiallyArchivedGeneratedFiles` 1433 行起）、`main/services/localSalarySnapshot.ts`、`main/services/localSalaryCycle.ts`、`shared/localReconcileState.ts`、`main/services/monthly-payroll/salaryTablesFingerprint.ts`、`shared/historySalary.ts`、`shared/salaryPeriod.ts`、`shared/monthlyPayrollArchiveNaming.ts`、`main/config/paths.ts`（工资数据期间目录部分）
- 入口：月度工资页「月结」「反月结」按钮 → `monthly-payroll:archive-run`、`monthly-payroll:cancel-month-close`
- 测试：`monthlyPayrollSimpleMonthClose`、`monthlyPayrollArchiveRecovery`、`monthlyPayrollLifecyclePersistence`、`localSalarySnapshotMapping`、`localReconcileState`、`monthlyPayrollArchiveNaming`、`salaryPeriod`；`npm run test:local-master-cycle`

**B02 三张工资表写入与初始化**
- 文件：`main/services/excelImport.ts`（1749 行）、`shared/integratedSalaryImportMode.ts`、`main/services/monthly-payroll/integratedAutoImportGuard.ts`、`payrollPeriod.ts`、`retirementImportConflictGuard.ts`、`shared/retirementImportConflict.ts`、`main/services/integratedSalaryInitialization.ts`、`monthly-payroll/detailImport.ts`、`salaryImportScope.ts`
- 入口：导入监控自动入库；`import:preview` / `import:commit` / `import:rollback-batch`；`integrated-salary:initialize`（初始化工资数据）
- 测试：`integratedSalaryImportMode`、`integratedSalaryInitializationGuard`、`payrollPeriod`、`retirementImportConflict`、`monthlyPayrollIntegratedPeriod`、`worksheetMutationPersistence`

**B03 历史工资档案**
- 文件：`main/services/historySalary.ts`、`historySalaryFileImport.ts`、`historySalarySnapshot.ts`、`main/integration/historySalaryPortal.ts`、`main/db/historySalarySchema.ts`、`main/ipc/handlers/historySalaryIpc.ts`、`renderer/src/components/HistorySalaryPage.vue`
- 入口：`history-salary:sync-missing` / `import-files` / `resync-period` / `clear-all` / 查询类
- 测试：`historySalarySnapshot`；`historyPeriodWriteRejection` 只在 `localSalarySnapshotMapping` 中出现，回补/重同步路径的覆盖需在审查时核实

**B04 同步引擎**
- 文件：`main/services/sync/syncEngine.ts`（1708 行）、`syncPackageFile.ts`、`syncPackageCrypto.ts`、`shared/sync/protocol.ts`、`changeLog.ts`、`columnPolicy.ts`、`uniqueCollision.ts`
- 入口：右上角「同步数据」→ `sync:run`、`sync:resolve-conflict`、`sync:list-conflicts`
- 测试：`syncKernel`、`syncPackageFile`；`npm run test:unified-sync-capture`

**B05 同步采集与登记**
- 文件：`shared/syncTableRegistry.ts`、`main/services/sync/syncCapture.ts`、`syncIdentity.ts`、`syncSchema.ts`、`syncRegistryStore.ts`、`syncInitialPackage.ts`、`syncSalaryInvalidation.ts`、`autoSync.ts`、`syncBusy.ts`、`shared/sync/appSettingsPolicy.ts`、`runtime.ts`、`packageNaming.ts`、`main/ipc/handlers/unifiedSyncIpc.ts`、`renderer/src/components/UnifiedSyncDialog.vue`、`renderer/src/syncDataRefresh.ts`、`syncDiffHelpers.ts`
- 入口：`sync:create-initial-package` / `import-initial-package` / `reset` / `get-auto-settings` / `set-auto-settings`；定时任务 `startAutoSync`（`main.ts`）
- 测试：`syncTableRegistry`、`autoSync`、`syncSalaryInvalidation`、`syncDataRefresh`

**B06 数据库初始化与启动校验**
- 文件：`main/db/connection.ts`（1092 行）、`schema.ts`、`metadata.ts`、`temporaryPayrollSchema.ts`、`main/reimbursement/db/migrate.ts`、`seed.ts`、`client.ts`、`main/reimbursement/db/migrations/`、`docs/data/worksheets-retained.json`、`main/services/lookupSeeds.ts`
- 入口：应用启动（`main.ts` → `connection.ts`、`reimbursement/register.ts`）
- 测试：`databaseConnectionLifecycle`、`syncTableRegistry`

**B07 备份 / 恢复、实例路径与输出目录**
- 文件：`main/services/backup.ts`、`main/reimbursement/services/globalBackupService.ts`、`main/security/safeZip.ts`、`main/services/restoreMarker.ts`、`shared/payrollInstance.ts`、`main/config/paths.ts`、`main/reimbursement/paths.ts`、`main/reimbursement/security/paths.ts`、`renderer/src/components/SettingsDialog.vue`（备份段）
- 入口：`backup:create-full` / `list-full` / `restore-full`；每日自动备份 `runDailyAutoBackup`（`main.ts`）
- 测试：`fullBackupRestore`、`globalBackupOutputRestore`、`payrollInstancePaths`、`payrollInstanceLayout`、`installerPaths`

**B08 导入识别与分流**
- 文件：`main/services/excelImportWatcher.ts`、`worksheetInference.ts`、`excelWorkbookRows.ts`、`portalDownloadClassifier.ts`、`readExternalWorkbook.ts`、`excelIo.ts`、`monthly-payroll/salaryImportWorkbook.ts`（专项源文件判定部分）
- 入口：导入目录文件监控；`import-watcher:get-status` / `open-folder` / `clear-logs`；门户下载落「下载待识别」
- 测试：`worksheetInference`、`portalDownloadClassifier`、`monthlyPayrollWorkbookClassification`、`readExternalWorkbook`、`sheetjsCompatibility`；`tests/fixtures/` 脱敏样本回归

**B09 工作表增删改、清空、回收站、在职转退休**
- 文件：`main/services/worksheetRecords.ts`、`worksheetFields.ts`、`worksheetTable.ts`、`worksheetExport.ts`、`operationLog.ts`、`activeRetirementTransfer.ts`（791 行）、`main/ipc/handlers/worksheetDataIpc.ts`、`main/ipc/worksheetViews.ts`、`monthly-payroll/invalidateWorksheetPayrollRuns.ts`
- 入口：`worksheet:create-record` / `update-record` / `delete-record(s)` / `clear` / `save-fields` / `retire-active-employee` / `preview-active-retirement-transfer`；`recycle-bin:restore-batch` / `revert-retirement`；`system:wipe-all`
- 测试：`worksheetMutationPersistence`（在职转退休没有测试；全部清空覆盖程度待核实）

**B10 生成 A：工资表模式**
- 文件：`main/services/monthly-payroll/monthlyPayroll.ts`（1992 行）、`monthlyPayrollSources.ts`、`monthlyPayrollParsers.ts`、`monthlyPayrollDataLoaders.ts`、`monthlyPayrollTax.ts`、`socialSecuritySummary.ts`、`monthlyPayrollIdentityAliases.ts`、`monthlyPayrollSettings.ts`、`monthlyPayrollUtils.ts`、`monthlyPayrollWorkbookUtils.ts`、`monthlyPayrollTypes.ts`、`main/services/workflowRegistry.ts`、`lookupFailureQueries.ts`、`monthlyPayrollRuns.ts`（`persistMonthlyPayrollRun` 段）
- 入口：`app:run-workflow`（月度工资报账预处理 / 汇总生成）；`monthly-payroll:list-source-versions` / `set-source-version-current` / `inspect-source-periods`
- 测试：`monthlyPayrollSocialAppend`、`monthlyPayrollBackpayPeriod`、`monthlyPayrollSettingsMerge`、`monthlyPayrollUtils`、`monthlyPayrollGeneratedFileNaming`

**B11 生成 B：一体化模式计算**
- 文件：`monthly-payroll/integratedPayroll.ts`（1386 行）、`integratedPayrollRules.ts`、`monthlyPayrollPeriodChecks.ts`、`batchTotals.ts`、`monthlyPayrollBusinessSummary.ts`、`quotaMatchLocalSummary.ts`
- 入口：同 B10（`dataSourceMode = integrated`）；`salary-quota-match:local-summary`
- 测试：`integratedActiveDeductions`、`batchTotals`、`monthlyPayrollIntegratedPeriod`

**B12 凭证表与对账**
- 文件：`monthly-payroll/voucherSheet.ts`、`monthlyPayrollReconciliation.ts`、`monthlyPayrollReconciliationCore.ts`、`payrollRunFingerprint.ts`
- 入口：生成流程内部；`monthly-payroll:get-run-report`
- 测试：`monthly-payroll-reconciliation`、`monthly-payroll-voucher-sheet`、`backpayTaxReconciliation`；`npm run test:monthly-payroll-reconciliation` / `test:monthly-payroll-voucher`

**B13 回传文件与推送防重复**
- 文件：`monthly-payroll/activeSalaryChangeFile.ts`、`retireeHousingChangeFile.ts`、`salaryPushPreparation.ts`、`shared/backpayPushLedger.ts`、`backpayPushWorkbook.ts`、`backpayAdjustmentRows.ts`、`salaryBackpayAdjustments.ts`、`retiredBackpaySheet.ts`、`importFileRebuild.ts`、`retireePushReminder.ts`、`insuranceImportPayee.ts`、`integratedSalaryExcelExport.ts`、`monthlyPayrollRuns.ts`（推送/验收状态与逐文件结果段，833–1430 行）、`main/ipc/handlers/printAndRunsIpc.ts`
- 入口：`monthly-payroll:prepare-salary-push` / `assert-pushable` / `record-push-file-result` / `update-push-status` / `update-review-status` / `export-import-files` / `delete-run`
- 测试：`activeSalaryChangeFile`、`retireeHousingChangeFile`、`salaryPushPreparation`、`backpayPushLedger`、`monthlyPayrollImportFileRebuild`、`insuranceImportPayee`、`monthlyPayrollPushGuard`（未提交）

**B14 工资调整写入**
- 文件：`main/services/salaryBrief/salaryBriefAdjustment.ts`、`shared/salaryBrief.ts`、`shared/retireeHousing.ts`、`main/services/housing-subsidy/newHousingSubsidy.ts`、`retireeHousingData.ts`、`main/services/township-allowance/townshipAllowanceCheck.ts`、`shared/townshipAllowanceCheck.ts`、`main/services/loggedFieldUpdates.ts`、`main/ipc/handlers/adjustmentIpc.ts`、`renderer/src/components/SalaryAdjustmentActions.vue`、`SalaryBriefPanel.vue`、`RetireeHousingPanel.vue`、`TownshipAllowanceCheckPanel.vue`
- 入口：在职工资工具栏「调资」、退休工资工具栏「调整房补」、乡镇补贴页核对 → `salary-brief:*`、`retiree-housing:*`、`township-check:*`
- 测试：`salaryBrief`、`salaryBriefAdjustment`、`retireeHousing`、`newHousingSubsidy`、`townshipAllowanceCheck`

**B15 年度调整**
- 文件：`main/services/annualAdjustment.ts`、`annualAdjustmentHelpers.ts`（2660 行）、`renderer/src/components/AnnualAdjustmentPage.vue`
- 入口：`annual-adjustment:choose-files`、`social-base:preview` / `apply`、`personal-tax:generate-import`
- 测试：**未找到**

**B16 授权、IPC 安全与文件访问**
- 文件：`main/services/licenseService.ts`（961 行）、`hardwareFingerprint.ts`、`main/ipc/ipcSecurity.ts`、`ipcGuard.ts`、`ipcChannelPolicies.ts`、`licenseApi.ts`、`appApi.ts`（auth 段）、`main/core/`、`main/security/externalFileGuard.ts`、`windowSecurity.ts`、`main/reimbursement/security/`、`main/reimbursement/safeFileProtocol.ts`、`main/reimbursement/register.ts`、`preload/preload.ts`、`shared/permissions.ts`
- 入口：所有 IPC 调用的包装层；`license:*`、`auth:*`
- 测试：`authPermissions`、`ipcBoundary`、`ipcWritePermissions`、`settingsIpcAccess`、`externalFileGuard`、`safeFileProtocol`、`windowSecurity`、`preloadTypeSurface`、`portalOriginGuard`；`npm run test:electron-security`

**B17 报账批次**
- 文件：`main/reimbursement/ipc/reimbursement.ts`、`crud.ts`、`import.ts`、`export.ts`、`main/reimbursement/services/reimbursementPackage.ts`、`batchReportNotes.ts`、`sourceReimbursementService.ts`、`balanceService.ts`、`paymentService.ts`、`accountingCheckDataService.ts`、`main/reimbursement/repositories/`、`main/reimbursement/security/crudPolicy.ts`、`renderer/src/reimbursement/components/ImportDialog.vue`
- 入口：`reimbursement:prepareBatchPackage` / `confirmBatch` / `revertBatch` / `prepareBatchImportPush` / `markBatchImportPushResult`；`crud:*`；`import:*`（报账表格导入）
- 测试：`batchReportNotes`、`reimbursementCrudPolicy`、`reimbursementImportPaths`、`reimbursementImportFile`

**B18 门户推送·工资**
- 文件：`renderer/src/integration/salaryQuotaMatchScript.ts`（1940 行）、`salarySendReviewScript.ts`、`salarySystemImportScript.ts`、`salaryExportScript.ts`、`integratedPushController.ts`、`integrationPushPreflightScript.ts`、`monthlyRunLifecycle.ts`、`salaryPlanInputScript.ts`（及 `salaryPlanInput.user.js`）
- 入口：一体化系统页面的推送 / 匹配按钮（webview 注入）
- 测试：`salarySystemImportScript`、`automationScriptReuse`；`npm run check:scripts`

**B19 门户推送·凭证**
- 文件：`renderer/src/reimbursement/modules/integration/scripts/autoVoucherGenerateScript.ts`、`pushVoucherScript.ts`、`renderer/src/integration/autoVoucherEntryScript.ts`、`shared/autoVoucherGenerateRules.ts`、`main/reimbursement/services/autoVoucherGenerateRules.ts`、`integratedSubjectMapping.ts`、`renderer/src/components/AutoVoucherGenerateRulesPage.vue`
- 入口：一体化系统页面凭证生成 / 录入 / 推送；`settings:getAutoVoucherGenerateRuleLibrary`
- 测试：`integratedSubjectMapping`

**B20 门户·直接支付与社保推送**
- 文件：`main/reimbursement/services/integratedDirectPaymentSyncService.ts`、`renderer/src/reimbursement/modules/integration/scripts/pushDirectPayExternalDataScript.ts`、`syncDirectPaymentExportsScript.ts`、`renderer/src/integration/pushInsuranceScript.ts`、`insurancePushQueue.ts`、`main/services/insurance-push/parseInsuranceImportXlsx.ts`、`shared/insuranceDeclaration.ts`、`main/ipc/handlers/pushImportIpc.ts`
- 入口：`integration:save-direct-payment-sync`、`insurance-push:parse-xlsx`、`voucher-push:read-xlsx`；已归档发票页「推送」
- 测试：`pushInsuranceScriptOutcome`、`reimbursementHiddenDirectPaymentPages`

**B21–B37**（中、低风险，开审时再细化入口）
- B21：`renderer/src/components/MonthlyPayrollPage.vue`（4263 行）、`monthlyPayrollPageHelpers.ts`、`monthlyPayrollGuidance.ts`、`renderer/src/monthly-payroll/`；测试 `monthlyPayrollGuidance`、`monthlyPayrollHistoryColumns`
- B22：`main/reimbursement/services/invoiceParser/`、`invoiceProcessingCore.ts`、`invoiceProcessor.ts`、`invoiceProcessorFlow.ts`、`invoiceParsingWorkerCore.ts`、`invoiceClassifier.ts`、`workers/invoiceProcessorWorker.ts`；测试 `invoiceParserPartySections`、`invoiceProcessingCompletion`、`invoiceProcessorWorkerBoundary`、`invoiceClassifierAmountGuard`
- B23：`main/reimbursement/ipc/invoice.ts`、`invoiceDedup.ts`、`invoiceFileUtils.ts`、`pendingFileStore.ts`、`invoiceWorkbookImport.ts`、`invoiceInstallmentService.ts`、`shared/invoice*.ts`；测试 `invoiceDedupKey`、`invoiceWorkbookImport`、`invoiceInstallments`、`invoiceRules`、`invoiceDate`、`invoiceBatchEntry`、`invoiceSubjectSummary`
- B24：`main/services/temporary-payroll/`、`shared/temporaryPayroll.ts`、`main/db/temporaryPayrollSchema.ts`、`temporaryPayrollIpc.ts`；测试 `temporaryPayroll*`（4 个）
- B25：`main/services/township-allowance/townshipAllowance.ts`、`performancePayroll.ts`、`personnelExpensePlanPrefill.ts`、`shared/performancePayrollEligibility.ts`、`PerformancePayrollPage.vue`；测试 `townshipAllowanceAnnualIncrease`、`performancePayroll*`
- B26：`hrMasterSync.ts`、`teacherDetailHrSync.ts`、`townshipHrSync.ts`、`hrDetailChildParsers.ts`、`personnelStatus.ts`、`educationNormalize.ts`、`salaryLevelNormalize.ts`、`rankResumeImport.ts`、`schoolLookup.ts`、`consistencyAudit.ts`、`ConsistencyAuditPage.vue`；入口 `hr-master-sync:*`、`teacher-detail-sync:*`、`township-sync:*`、`consistency-audit:*`；测试**未找到**
- B27：`main/services/travel-reimbursement/`、`main/reimbursement/services/travelBatchReimbursementService.ts`、`travelLocalCopyService.ts`、`main/ipc/travelReimbursementApi.ts`、`shared/travel*.ts`、`TravelReimbursementList.vue`、`TravelReimbursementDocuments.vue`；测试 `travel*`（9 个，部分有未提交改动）
- B28：`mobileInvoiceSyncService.ts`（953 行）、`mobileSyncServer.ts`、`mobileSyncSecrets.ts`、`mobileInvoicePayee.ts`、`ipc/mobileSync.ts`、`MobileCaptureQueue.vue`；测试 `mobileInvoicePayee`、`mobileSyncSecrets`
- B29：`WorksheetView.vue`（2017 行）、`RecordFormDialog.vue`、`FieldStructureDialog.vue`、`ImportDialog.vue`、`worksheetViewConfig.ts`；测试 `worksheetBatchEditPopover`
- B30：`InvoiceList.vue`（3471 行）、`ArchivedInvoiceList.vue`、`InvoiceBatchEntry.vue`、`invoiceListHelpers.ts`、`reimbursementPrint.ts`、`ReimbursementPrintControls.vue`、`AccountSubjectList.vue`、`BankAccountList.vue`、`ReimbursementWorkspace.vue`
- B31：`voucherCheckScript.ts`（2322 行）、`voucherMergeScript.ts`（1740 行）、`shared/voucherCheckRules.ts`、`main/services/voucherCheckRules.ts`；测试 `voucherCheckFixedAsset`
- B32：`IntegratedPortalPage.vue`（2475 行）、`recorderScript.ts`、`recorderDevTools.ts`、`portalDiagnosticsScript.ts`、`integrationModuleNavigationScript.ts`、`budgetProjectCodeScript.ts`、`portalSession.ts`、`main/ipc/nativeRecorder.ts`、`main/integration/portalFrameExecution.ts`、`main/automation/`、`main/services/automation/automationHelper.ts`、`AutomationDiagnosticsPage.vue`、`externalSiteAutofill.ts`、`externalSiteCredentials.ts`、`shared/portalHost.ts`、`portalAutomationInstall.ts`；测试 `portalAutomationInstall`、`budgetProjectCodeScript`
- B33：`monthly-payroll/salaryPrint*.ts`、`salaryHtmlPrintService.ts`、`printSalaryViaExcel.ts`、`integratedSalaryPrint.ts`、`printSettings.ts`、`shared/salaryPrintPaper.ts`、`main/reimbursement/ipc/print.ts`；测试 `salaryPrintHtml`、`salaryPrintScripts`、`integratedSalaryPrint`
- B34：`unitSettings.ts`、`ruleLibrary.ts`、`shared/ruleLibrary.ts`、`main/reimbursement/services/settingsService.ts`、`settingsRulesIpc.ts`、`SettingsDialog.vue`（非备份段）、`externalSites.ts`、`shared/moduleFeatures.ts`；测试 `rendererSettingsKeys`、`settingsIpcAccess`、`unitSettingsTemporaryStaff`
- B35：`statReports.ts`、`pivot.ts`、`pivotExport.ts`、`syncReportsIpc.ts`（报表段）、`StatReportPage.vue`、`PivotPage.vue`；测试 `reportSheetNames`
- B36：`main/services/mail/`、`main/ipc/mailApi.ts`、`MailAttachmentPage.vue`；测试 `mailEncryptionMigration`
- B37：见下节"零散代码"

### 不属于任何模块的零散代码

| 位置 | 说明 |
|---|---|
| `main/main.ts`、`renderer/src/App.vue`（2561 行）、`appModules.ts`、`appShellHelpers.ts`、`internalToolsMode.ts`、`renderer/src/main.ts` | 应用外壳、窗口与模块切换；启动顺序（建库→注册 IPC→监控→自动备份→自动同步）需在 B06/B07 时顺带核对 |
| `shared/types.ts`（1619 行）、`shared/types/` | 公共类型，随各模块审查时查阅 |
| `main/services/mainLog.ts`、`pushLog.ts`、`main/core/audit/` | 日志；B16 时核对是否记录敏感信息 |
| `PageTipsButton.vue`、`pageTips.ts` | 页面提示文案 |
| `main/services/excelIo.ts`、`readExternalWorkbook.ts` | Excel 读写公共函数（已并入 B08） |
| `renderer/src/automation/portalPushQueue.ts` | 对 `integration/insurancePushQueue.ts` 的转发，仍有引用 |
| `app/scripts/`（构建、注入脚本检查、测试驱动） | 不在业务审查范围，`test:local-master-cycle` 现在只是转调两个 vitest 文件 |

### 疑似死代码（仅为盘点线索，未逐条确认，审查对应批次时再下结论）

| 位置 | 依据 |
|---|---|
| `main/automation/registry.ts` | 全仓库无任何 import |
| `main/services/sync/syncActivation.ts` | 全仓库无任何 import；内容是旧交换包停用提示，交换子系统已于 2026-08-08 删除 |
| `renderer/src/integration/portalDomRecorderScript.ts` | 全仓库无任何 import |
| `main/reimbursement/services/hardwareFingerprint.ts`、`licenseService.ts`、`pushLog.ts` | 单行 `export *` 转发，无消费者（使用方都直接引 `main/services/` 下的原文件） |
| `renderer/src/integration/voucherMergeScript.ts` | 单行转发，无消费者（同目录 `voucherCheckScript.ts`、`pushVoucherScript.ts` 两个转发仍被 `IntegratedPortalPage.vue` 使用） |
| `renderer/src/shared/types/ipc.d.ts`、`reimbursement.d.ts` | 单行转发声明，未见直接引用；是否被 tsconfig 路径依赖待核实（怀疑） |

不属于死代码、不应报告的：`funding_report*`、六张预算表、人员明细导出 / 新房补两表（"删功能留表"，AGENTS.md 已确认）；`backup.ts` 中的 `exchange` 恢复根（只为恢复老备份包而保留）。

### 盘点中发现的测试空白（待审查确认）

- B15 年度调整（`annualAdjustmentHelpers.ts` 2660 行，写社保基数）没有找到任何单元测试。
- B26 人事信息同步类（`hrMasterSync` / `teacherDetailHrSync` / `townshipHrSync` / `consistencyAudit`）没有找到单元测试。
- B09 在职转退休（`activeRetirementTransfer.ts`）没有找到测试；全部清空只在 `worksheetMutationPersistence` 中被引用，覆盖程度待核实。

---

## 汇总

| 编号 | 标题 | 类型 | 优先级 | 把握 | 状态 |
|---|---|---|---|---|---|
| R-GZ-20261012-01 | 真实人员姓名与个税金额进入代码库并已推送远端 | 缺陷 | P1 | 确定 | 误报（用户 2026-10-13 确认为自编测试数据） |
| R-GZ-20261012-02 | 批次报表备注测试含疑似真实的供应商名称、发票备注原文和金额 | 缺陷 | P1 | 很可能 | 已修复（`5375699`） |
| R-GZ-20261012-03 | 报账导入表测试只做源码字符串断言，缺少写文件与重名加 (n) 的行为测试 | 测试缺口 | P3 | 确定 | 已修复（真实写文件行为回归） |
| R-GZ-20261013-01 | 复核为 warning 时摘要仍写"自动复核未通过"，与页面状态和推送放行矛盾 | 缺陷 | P2 | 确定 | 已修复（2026-10-15：提醒状态使用“复核通过，有提醒”） |
| R-GZ-20261013-02 | 复核为 warning 的月份不沿用上次结果，每次都重新生成文件 | 缺陷 | P3 | 确定 | 已修复（2026-10-15：相同指纹下通过或提醒状态均可复用） |
| R-GZ-20261013-03 | 月结中途失败后三张表又被改动，重跑被拒，提示的两条出路都走不通 | 缺陷 | P2 | 确定 | 已修复（旧记录缺留痕需维护） |
| R-GZ-20261013-04 | 归档搬文件"复制成功、删源失败"时留下无记录的重复件 | 缺陷 | P3 | 很可能 | 已修复（2026-10-15：删除源失败时清理刚复制的目标件） |
| R-GZ-20261013-05 | 反月结只能在执行月结的那台机器上做，另一台没有入口也没有说明 | 口径疑问 | P3 | 确定 | 已处理（2026-10-15：按已确认口径增加页面提示和文档） |
| R-GZ-20261013-06 | 月结 / 反月结与导入监控之间没有互斥 | 缺陷 | P3 | 确定（实际服务排队回归） | 已修复（月结、反月结、表格导入串行执行；2026-10-16） |
| R-GZ-20261013-07 | 月结重跑的三条拒绝分支和 enabled:false 分支没有服务级测试 | 测试缺口 | P3 | 确定 | 已修复（四条服务级回归） |
| R-GZ-20261013-08 | 调资、调整房补、乡镇核对、转退休、回收站恢复改了三张表却不让本月报表过期，调整可能永远到不了一体化 | 缺陷 | P1 | 确定（代码路径） | 已修复（2026-10-15：全部工资写入入口均在事务内使旧报表失效，失败时工资修改一并回滚） |
| R-GZ-20261013-09 | 「撤销上次写入」按本机整数 id 找行，在另一台机器上可能改到别人 | 缺陷 | P2 | 很可能 | 已修复（按稳定身份撤销，旧日志缺身份拒绝；2026-10-15） |
| R-GZ-20261013-10 | 工资工作表的「Excel 导入」对话框自 2.4.0 起没有打开入口，手动导入和导入回滚成了死代码 | 死代码 | P3 | 确定 | 已关闭（2026-10-15：按用户决定删除无入口旧链路） |
| R-GZ-20261013-11 | 期间护栏放行"比三张表当前月更晚"的文件，未月结时会把新人以下月期间插进来 | 潜在风险 | P3 | 很可能 | 已修复（下月文件等待月结，2026-10-16） |
| R-GZ-20261013-12 | 初始化的"三张表为空"检查与清空之间没有互斥，期间落库的数据会被清掉 | 潜在风险 | P3 | 怀疑 | 已修复（初始化独占与写前复查，2026-10-16） |
| R-GZ-20261013-13 | "空表全量、非空只增不改"只有纯函数测试，真实导入路径上的过滤和计数失败兜底没有测试 | 测试缺口 | P2 | 确定 | 已修复（2026-10-15：补实际导入链路 4 例并纳入 `test:local-master-cycle`） |
| R-GZ-20261013-14 | 五险一金更新在在职工资为空时按电脑日期写业务月份，不按三张表当前期间 | 缺陷 | P3 | 很可能 | 已修复（2026-10-15） |
| R-GZ-20261013-15 | 回补、重新同步、文件导入都是"整月替换"，只导入一类工资文件会删掉该月其他类别的历史，且不留快照 | 缺陷 | P1 | 确定（已用数据库测试复现） | 已修复（2026-10-15：按工资类型局部替换） |
| R-GZ-20261013-16 | 两台机器各自为同一月新建历史期间后同步，整包回滚且每次重试都失败，提示的出路不存在 | 缺陷 | P2 | 确定（代码路径） | 已修复（整月选择与双端收敛） |
| R-GZ-20261013-17 | 两台机器并发改写同一月，同步后该月明细两份并存，本地封存月混入一体化行 | 缺陷 | P2 | 很可能 | 已修复（整月选择与双端收敛） |
| R-GZ-20261013-18 | 文件导入多个月时遇到已月结的月份会中途报错、留下一半；"删除该月快照"入口不存在 | 缺陷 | P3 | 确定 | 已修复（2026-10-15：全部月份预检后再写入） |
| R-GZ-20261013-19 | 历史档案写入门禁只有纯函数测试，回补、重新同步、文件导入、清空与恢复的真实路径都没有测试 | 测试缺口 | P3 | 确定 | 已修复（2026-10-15） |
| R-GZ-20261013-20 | 一条变更应用失败会让该方向此后所有同步包都失败，没有作废出口；在发送端撤销也解不开 | 缺陷 | P2 | 确定（代码路径） | 已修复 |
| R-GZ-20261013-21 | 回收站恢复在两台机器之间不成立：原机恢复对方每行一个冲突；对方机恢复按原机整数 id 对行 | 缺陷 | P2 | 确定（原机部分）/ 怀疑（挂错月份） | 已修复（原机恢复延续版本，异机/旧来源不明批次拒绝；2026-10-16） |
| R-GZ-20261013-22 | 在另一台机器上「撤销退休」按原机整数 id 删除退休工资行，可能删掉别人并同步回原机 | 缺陷 | P1 | 很可能 | 已修复（2026-10-15：跨机按 `sync_uid` 定位） |
| R-GZ-20261013-23 | 「字段结构」新加的字段只在本机建列，另一台增量同步时静默丢掉这一列的值 | 缺陷 | P3 | 确定（代码路径） | 已关闭（用户不使用；未实现字段同步） |
| R-GZ-20261013-24 | 发票疑似重复标记 dup_warning_id 存本机行号并原样同步，另一台提示的记录编号错误 | 缺陷 | P3 | 确定 | 已修复（该本机行号不再参与同步） |
| R-GZ-20261013-25 | 同步包没有体积控制：未确认时每轮生成全量超集包、变更日志永久留副本、超 512 MB 整轮中止 | 潜在风险 | P3 | 确定（机制）/ 怀疑（是否达到上限） | 已修复（限制发送体积、隔离超限接收包、替换旧超集包并释放已确认载荷） |
| R-GZ-20261013-26 | 同步引擎的失败路径没有测试：失败包重试、撞唯一键、增量缺列、版本不一致隔离、删后重插 | 测试缺口 | P3 | 确定 | 已关闭（已覆盖部分通过；其余并入对应具体缺陷，不重复计数） |
| R-GZ-20261013-27 | 首次同步分块失败后，半套业务数据仍可在普通工作表入口读取和修改 | 潜在风险 | P2 | 很可能（代码路径；未做业务入口联测） | 已修复（未完成基线暂停业务，保留恢复入口；2026-10-16） |
| R-GZ-20261013-28 | 同步完成通知未接入工资工作表刷新，当前页面仍显示同步前数据 | 缺陷 | P2 | 很可能（代码路径；未做界面实测） | 已修复（可见工作表即时刷新，隐藏页切回时刷新） |
| R-GZ-20261013-29 | 开关自动同步会把自定义同步间隔重置为 20 分钟 | 缺陷 | P3 | 确定（隔离调用实际 IPC 与设置实现已复现） | 已修复（局部设置保留未提供字段） |
| R-GZ-20261013-30 | 旧库凭证推送状态回填失败后，重启因列已存在而跳过回填 | 缺陷 | P2 | 确定（内存 SQLite 故障注入复现） | 已修复（补列与回填原子提交） |
| R-GZ-20261013-31 | 报账迁移或种子初始化失败未进入启动退出处理，留下已建窗口和部分业务接口 | 缺陷 | P2 | 确定（启动回调隔离注入验证；未运行 Electron 界面） | 已修复（明确提示并终止启动） |
| R-GZ-20261013-32 | 同步设施初始化失败后继续启动业务，自动同步未启动且没有用户告警 | 缺陷 | P2 | 确定（启动回调隔离注入验证；实际漏采待联测） | 已修复（明确提示并终止启动） |
| R-GZ-20261013-33 | 恢复旧备份回退同步序号，新修改可能被对端当成已接收而跳过 | 缺陷 | P1 | 确定（代码链与接收函数隔离验证；未做两机恢复联测） | 已修复（2026-10-15：恢复后强制停用普通和自动同步，须两端重建并人工选择基准端） |
| R-GZ-20261013-34 | 打包读取后文件变大，备份仍报成功但自身恢复大小校验失败 | 缺陷 | P2 | 确定（实际备份模块、虚拟文件系统故障注入） | 已修复（清单大小与哈希均取自打包字节） |
| R-GZ-20261013-35 | 恢复中途写盘失败留下半恢复状态，没有回滚或维护状态保护 | 缺陷 | P2 | 确定（新格式隔离验证；并发写入后果未联测） | 已修复（2026-10-15：两种恢复均自动回滚一次，二次失败进入跨重启维护状态） |
| R-GZ-20261013-36 | 恢复标记写入失败只记警告，补发防重复可能按未恢复放行 | 缺陷 | P2 | 确定（实际标记与判定函数隔离验证） | 已修复（2026-10-15：覆盖数据前先写安全标记，写入失败则保持当前数据不动） |
| R-GZ-20261013-37 | 数据库无法启动时没有可用的应用内恢复路径，恢复服务也依赖当前库正常 | 缺陷 | P2 | 确定（代码路径；未损坏实库验证） | 已修复（2026-10-15：启动失败提供当前格式应急恢复，候选库和授权预检、原件留底、失败回退） |
| R-GZ-20261013-38 | 专项文件名前置规则截走真实工资明细，同内容改名后不再自动导入 | 缺陷 | P2 | 确定（实际监控分流函数隔离验证，入库 stub） | 已修复（2026-10-15：三表明细内容判定优先于专项文件名） |
| R-GZ-20261013-39 | 推断能找到标题下的表头，读行却固定第一行，已识别工资表仍被拒绝 | 缺陷 | P2 | 确定（实际推断 / 读行函数对照） | 已修复（2026-10-15：识别与读行共用最佳表头定位） |
| R-GZ-20261013-40 | 工作簿临时读取失败被缓存成不匹配，故障消失后仍不重试识别 | 缺陷 | P2 | 确定（实际缓存函数隔离验证） | 已修复（2026-10-15：读取失败不写入特征缓存） |
| R-GZ-20261013-41 | GBK CSV 的兼容测试指定编码，真实导入未指定，中文被读成乱码 | 缺陷 | P2 | 确定（实际解析 worker 对照验证） | 已修复（2026-10-15：统一读取层自动区分 UTF-8 与 GBK CSV） |
| R-GZ-20261013-42 | 导入识别文档仍要求拒绝工资明细回灌、通过初始化清空，与当前规则相反 | 文档不一致 | P3 | 确定（文档与当前规则 / 代码对照） | 已修复（2026-10-15：文档已与现行只增不改规则同步） |
| R-GZ-20261013-43 | 回收站恢复旧月工资不校验当前期间，恢复成功后造成三表混月 | 缺陷 | P2 | 确定（实际恢复与期间解析函数隔离验证） | 已修复（2026-10-15：恢复前整体校验工资快照期间） |
| R-GZ-20261013-44 | 回收站逐行恢复失败已返回，页面却省略失败数并弹成功提示 | 缺陷 | P2 | 确定（实际后端与页面函数故障注入验证） | 已修复（2026-10-15：按完整、部分和全部失败分级提示） |
| R-GZ-20261013-45 | 一键清空所有数据仍保留临时工资、历史工资和差旅主本，未说明保留范围 | 缺陷 | P2 | 确定（实际清空函数 SQL 足迹与建表 / 登记对照） | 已修复（2026-10-15：入口按实际范围命名并明确保留项） |
| R-GZ-20261013-46 | 工作表导出使用任意保存路径和固定文件名，未遵守统一输出与不覆盖规则 | 规则不一致 | P3 | 确定（代码路径） | 已修复（2026-10-15：统一输出根、时间命名及防覆盖路径） |
| R-GZ-20261014-01 | 个税表零税额行被丢弃，工资表旧税额未清除，导致复核不一致 | 缺陷 | P2 | 确定（实际解析和应用函数隔离验证） | 已修复（2026-10-15：明确零税额保留并清除旧值） |
| R-GZ-20261014-02 | 工资表模式把外部人员个税写入补扣明细，与复核排除口径冲突 | 缺陷 | P2 | 确定（实际明细生成和复核函数对照） | 已修复（2026-10-15：补扣明细只使用本地在职人员个税） |
| R-GZ-20261014-03 | 首次补齐社保先把工资阶段记录标过期，追加合并分支无法命中 | 缺陷 | P2 | 确定（实际源登记与保存函数隔离验证） | 已修复（2026-10-15：首次社保登记保留工资阶段记录，后续版本变化仍失效） |
| R-GZ-20261014-04 | 新报账记录保存失败前已删除旧输出并清空旧路径，没有整体回滚 | 缺陷 | P2 | 确定（实际保存和清理函数故障注入） | 已修复（先提交新记录，再清理旧文件；2026-10-15） |
| R-GZ-20261014-05 | 切回历史源文件后仍优先读取目录检测文件，用户选择未生效 | 缺陷 | P2 | 确定（实际页面取源函数验证） | 已修复（2026-10-15：当前月份内人工切回版本优先） |
| R-GZ-20261014-06 | 个税部分行缺少所属期仍计入金额，期间校验只检查成功解析的行 | 缺陷 | P2 | 确定（实际解析和期间校验对照） | 已修复（2026-10-15：逐条校验计税行所属期并支持真实合并单元格） |
| R-GZ-20261014-07 | 退休与其他工资重算按人去重，漏掉同人其他批次实发 | 缺陷 | P2 | 确定（重算与读取实际函数对照） | 已修复（重算及合计保留全部批次；2026-10-15） |
| R-GZ-20261014-08 | 可选个税字段写入税额但未参与实发扣减 | 缺陷 | P2 | 确定（两种设置实际函数对照） | 已修复（用户确认统一补扣工资，2026-10-16） |
| R-GZ-20261014-09 | 外部人员个税进入工资凭证代扣贷方，借贷不平仍仅提醒放行 | 缺陷 | P2 | 确定（实际报表生成与完整复核组合） | 已修复（2026-10-15：工资凭证与保险凭证分别使用在职代扣税和全额税） |
| R-GZ-20261014-10 | 一体化报销凭证遗漏退休及其他工资代扣，合法数据被复核拒绝 | 缺陷 | P2 | 确定（退休与其他工资分别隔离验证） | 已修复（以前月份错发本月扣回，本月按实发列支） |
| R-GZ-20261014-11 | 删除未月结报账记录会删除补发防重复依据，同笔补发再次放行 | 缺陷 | P2 | 确定（实际删除、查询与判定函数组合） | 已修复（2026-10-15：新增可同步永久防重复账本） |
| R-GZ-20261014-12 | 补发上传结果保存失败被吞掉，部分记录存在时旧版保护也不拦截 | 缺陷 | P2 | 确定（实际回写函数故障注入与判定） | 暂缓（用户要求等待内网，门户上传及回执验证未执行） |
| R-GZ-20261014-13 | 同月推送后改回上月金额，不生成撤回变动且没有提醒 | 缺陷 | P2 | 确定（实际在职与退休差异及组装函数） | 暂缓（用户要求等待内网，门户上传及回执验证未执行） |
| R-GZ-20261014-14 | 文件已丢失但路径仍在时，自动重建被跳过且重出入口隐藏 | 缺陷 | P2 | 确定（实际页面准备与入口条件函数） | 已修复（2026-10-15：有快照时由后端核验并补齐缺失文件） |
| R-GZ-20261014-15 | 预览后金额变化仍沿用旧勾选，可能未经重新确认降低工资 | 缺陷 | P2 | 确定（实际调资服务隔离诊断） | 已修复（确认绑定预览内容且写入检查旧记录；2026-10-15） |
| R-GZ-20261014-16 | 人事人员编号重复仍匹配首人，简表金额可能写给错误人员 | 缺陷 | P2 | 确定（实际调资服务隔离诊断） | 已修复（重复编号禁止自动匹配；2026-10-15） |
| R-GZ-20261014-17 | 调资成功后刷新清空结果，导出清单入口消失 | 缺陷 | P3 | 确定（实际页面函数） | 已修复（2026-10-15：执行后的自动刷新保留导出结果） |
| R-GZ-20261014-18 | 退休房补已写入后明细导出失败，整体报错掩盖部分完成 | 缺陷 | P2 | 确定（顺序与故障注入） | 已修复（2026-10-15：明确返回数据已写入、明细未生成） |
| R-GZ-20261014-19 | 个税导出将实际为零的公积金替换为公式金额 | 缺陷 | P2 | 确定（实际取数函数） | 已修复（2026-10-15：公积金字段存在时保留明确零值） |
| R-GZ-20261014-20 | 手选批次已不存在时，社保回写将剩余批次金额全部清零 | 缺陷 | P2 | 确定（实际计划函数） | 已修复（失效批次阻止写入；2026-10-15） |
| R-GZ-20261014-21 | 多批次确认列表截断，未展示项目仍按默认批次执行 | 缺陷 | P2 | 确定（实际预览与计划函数） | 已修复（失效批次阻止写入；2026-10-15） |
| R-GZ-20261014-22 | 五险一金回写合计校验遗漏公积金 | 缺陷 | P3 | 确定（实际校验函数） | 已修复（2026-10-15） |
| R-GZ-20261014-23 | 授权缓存直接信任本地有效标记，未复核真实性及设备绑定 | 缺陷 | P2 | 确定（实际授权服务隔离验证） | 已关闭（用户接受现有保护；信任根强化未实施） |
| R-GZ-20261014-24 | 无效离线文件优先返回，在线续期后业务仍被拒绝 | 缺陷 | P2 | 确定（实际授权服务隔离验证） | 已修复 |
| R-GZ-20261014-25 | 报账只读角色可调用历史工资查询，绕过工资查看权限 | 缺陷 | P2 | 确定（实际权限策略） | 已修复（历史工资读取要求工资查看权限；2026-10-15） |
| R-GZ-20261014-26 | 自动导入绕过 IPC 授权关卡，授权失效仍可进入业务写入 | 缺陷 | P2 | 确定（启动链路与实际导入函数） | 已修复（失效暂停、保留源文件，恢复后重试） |
| R-GZ-20261014-27 | 报账导入跳过策略虚报写入数并吞掉非重复错误 | 缺陷 | P2 | 确定（实际处理函数与内存 SQLite） | 已修复（2026-10-15） |
| R-GZ-20261014-28 | 基础资料同秒导出使用相同路径，覆盖已有文件 | 缺陷 | P2 | 确定（实际处理函数与写入链路） | 已修复（2026-10-15） |
| R-GZ-20261014-29 | 单单位门户跳过配置单位核对，工资可传向错误单位 | 缺陷 | P2 | 确定（虚构门户运行实际脚本） | 暂缓（用户要求等待内网，门户上传及回执验证未执行） |
| R-GZ-20261014-30 | 空或无法识别的上传响应被判为工资导入成功 | 缺陷 | P2 | 确定（虚构响应正反对照） | 已修复（2026-10-15） |
| R-GZ-20261014-31 | 多工资文件后续成功覆盖前项失败，全部推送错误跳过 | 缺陷 | P2 | 确定（实际队列及状态函数） | 已修复（2026-10-15：按同一记录和目标汇总全部文件结果） |
| R-GZ-20261014-32 | 凭证规则中文等于比较删掉中文，误匹配其他收款人 | 缺陷 | P2 | 确定（实际规则函数） | 已修复（2026-10-15） |
| R-GZ-20261014-33 | 凭证导入成功数为零时仍可返回成功 | 缺陷 | P2 | 确定（实际响应处理与对照） | 暂缓（用户要求等待内网，门户上传及回执验证未执行） |
| R-GZ-20261014-34 | 凭证上传结果不明仍自动重试，存在重复导入风险 | 缺陷 | P2 | 确定（实际队列重试行为） | 暂缓（用户要求等待内网，门户上传及回执验证未执行） |
| R-GZ-20261014-35 | 直接支付与保险推送将未完成或失败进度误判为成功 | 缺陷 | P2 | 确定（实际脚本虚构响应） | 暂缓（用户要求等待内网，门户上传及回执验证未执行） |
| R-GZ-20261014-36 | 直接支付查询业务失败被当空同步成功，旧记录标为过期 | 缺陷 | P2 | 确定（实际脚本与入库链路） | 暂缓（用户要求等待内网，门户上传及回执验证未执行） |
| R-GZ-20261014-37 | 查看历史工资表时优先取当前监控文件，打印素材跨月混用 | 缺陷 | P2 | 确定（实际取路径函数与后端解析顺序） | 已修复（2026-10-15） |
| R-GZ-20261014-38 | 历史报表异步请求乱序覆盖最新月份选择 | 缺陷 | P2 | 确定（实际函数与延迟响应） | 已修复（2026-10-15） |
| R-GZ-20261014-39 | 当前月计算无响应式依赖，跨月常驻页面仍认旧月 | 缺陷 | P3 | 确定（实际表达式与 Vue computed） | 已修复（2026-10-15） |
| R-GZ-20261014-40 | 同路径发票被替换后仍复用旧识别结果，并附上新文件哈希 | 缺陷 | P2 | 确定（实际缓存入口与虚构哈希） | 已修复（2026-10-15） |
| R-GZ-20261014-41 | 合计金额按附近最大值选择，备注金额可污染自动入库 | 缺陷 | P2 | 确定（实际解析及完成函数） | 已修复（标签绑定金额，冲突转人工；2026-10-15） |
| R-GZ-20261014-42 | 发票登记工作簿绕过软查重，重复导入不显示疑似重复标记 | 缺陷 | P2 | 确定（实际导入与内存 SQLite） | 已修复（2026-10-15） |
| R-GZ-20261014-43 | 工作簿放行负金额，导入成功但报账时被拒绝 | 缺陷 | P2 | 确定（实际导入与分期校验） | 已修复（2026-10-15） |
| R-GZ-20261014-44 | 附件重传先移动旧文件，数据库更新失败后记录路径失效 | 缺陷 | P2 | 确定（实际 IPC 与故障注入） | 已修复（附件失败回退与并发保护；2026-10-15） |
| R-GZ-20261015-01 | 临时工资空白参保开关落库后变成未参保，人数回读减少 | 缺陷 | P2 | 确定（实际解析、保存、回读） | 已修复（参保开关三态持久化） |
| R-GZ-20261015-02 | 临时工资提交两次解析，第二次结果未经校验便保存 | 缺陷 | P2 | 确定（实际提交与变化数据） | 已修复（2026-10-15） |
| R-GZ-20261015-03 | 绩效历史多批次按身份证保留末行，覆盖基本工资 | 缺陷 | P2 | 确定（内存输出与单批对照） | 已修复（固定读取001基本工资批次） |
| R-GZ-20261015-04 | 乡镇身份证补全覆盖已有不同身份 | 缺陷 | P2 | 确定（实际函数内存复现） | 已修复（2026-10-15） |
| R-GZ-20261015-05 | 一致性审计旧快照覆盖后续更新 | 缺陷 | P2 | 确定（实际函数内存 SQLite） | 已修复（快照变化整批取消并重新审计；2026-10-15） |
| R-GZ-20261015-06 | 差旅费报销单不展示会务费 | 业务口径确认 | — | 已核对（实际 HTML 渲染对照） | 已关闭（会务费另行报账，不改差旅单） |
| R-GZ-20261015-07 | 扫码入库回执失败后不能重试且列表隐藏 | 缺陷 | P2 | 确定（实际状态链内存复现） | 暂缓（用户要求等待内网，门户上传及回执验证未执行） |
| R-GZ-20261015-08 | 工作表刷新保留旧详情，编辑可提交旧字段 | 缺陷 | P2 | 确定（实际 watcher 复现） | 已修复（2026-10-15） |
| R-GZ-20261015-09 | 账户查询旧响应填入已切换的收款人表单 | 缺陷 | P2 | 确定（实际函数延迟响应） | 已修复（2026-10-15） |
| R-GZ-20261015-10 | 发票保存等待归档后使用新编辑对象 ID | 缺陷 | P2 | 确定（实际保存函数与假 API） | 已修复（2026-10-15） |
| R-GZ-20261015-11 | 凭证合并点击确认后无条件宣称登记完成 | 缺陷 | P2 | 确定（实际函数无成功回执仍返回成功） | 暂缓（用户要求等待内网，门户上传及回执验证未执行） |
| R-GZ-20261015-12 | 页面录制安装失败后原生录制未停止 | 缺陷 | P2 | 确定（实际启动函数故障注入） | 已修复（2026-10-15） |
| R-GZ-20261015-13 | 单位锁忽略报账业务数据，仍允许改单位 | 缺陷 | P2 | 确定（实际读写函数与假数据层） | 已修复（正式报账数据纳入单位锁） |
| R-GZ-20261015-14 | 统计职级解析被职称中的中文级别覆盖 | 缺陷 | P2 | 确定（实际函数及对照） | 已修复（2026-10-15） |
| R-GZ-20261015-15 | 透视跨表同名维度使用相同 SQL 别名导致丢列 | 缺陷 | P2 | 确定（实际查询与内存 SQLite） | 已修复（2026-10-15） |
| R-GZ-20261015-16 | 邮件附件去重未区分文件夹和 UID 有效期 | 缺陷 | P2 | 确定（实际附件处理与内存记录库） | 已关闭（用户决定删除邮件附件模块） |
| R-GZ-20261015-17 | 慢初始化时页面早于 IPC 请求登录态且不重试 | 缺陷 | P3 | 确定（实际启动片段与页面函数时序诊断） | 已修复（2026-10-15） |

---

## 审查批次记录

| 日期 | 范围 | 审查版本 | 发现数 |
|---|---|---|---|
| 2026-10-13 | B01 月结 / 反月结 | main / `f04b051` | 5（P2 1，P3 4） |
| 2026-10-13 | B02 三张工资表写入与初始化 | main / `1d1facd` | 7（P1 1，P2 2，P3 4） |
| 2026-10-13 | B03 历史工资档案 | main / `24c45f9` | 5（P2 3，P3 2；分拣后 -15 上调为 P1） |
| 2026-10-13 | B04 两机同步 A：同步引擎与同步包 | main / `9ea294e` | 7（原报 P1 1，P2 3，P3 3；分拣后 -23 下调 P3） |
| 2026-10-13 | B05 两机同步 B：采集、身份、登记、自动同步与失效 | main / `52aa72e` | 3（P2 2，P3 1） |
| 2026-10-13 | B06 数据库初始化与启动校验 | main / `52aa72e` | 3（P2 3） |
| 2026-10-13 | B07 备份 / 恢复、实例路径与输出目录 | main / `52aa72e` | 5（P1 1，P2 4） |
| 2026-10-13 | B08 导入识别与分流 | main / `52aa72e` | 5（P2 4，P3 1） |
| 2026-10-13 | B09 工作表维护、回收站与在职转退休 | main / `52aa72e` | 4（P2 3，P3 1） |
| 2026-10-14 | B10 工资表模式生成、源文件与汇总 | main / `52aa72e` | 6（P2 6；10 月 13 日完成检查，14 日续审记录） |
| 2026-10-14 | B11 一体化模式计算、期间与批次汇总 | main / `52aa72e` | 2（P2 2） |
| 2026-10-14 | B12 凭证表与对账 | main / `52aa72e` | 2（P2 2） |
| 2026-10-14 | B13 回传文件与推送防重复 | main / `52aa72e` | 4（P2 4） |
| 2026-10-14 | B14 工资调整写入 | main / `52aa72e` | 4（P2 3、P3 1） |
| 2026-10-14 | B15 年度调整 | main / `52aa72e` | 4（P2 3、P3 1） |
| 2026-10-14 | B16 授权、IPC 安全与文件访问 | main / `52aa72e` | 4（P2 4） |
| 2026-10-14 | B17 报账批次 | main / `52aa72e` | 2（P2 2） |
| 2026-10-14 | B18 门户推送·工资 | main / `52aa72e` | 3（P2 3） |
| 2026-10-14 | B19 门户推送·凭证 | main / `52aa72e` | 3（P2 3） |
| 2026-10-14 | B20 直接支付同步与社保推送 | main / `52aa72e` | 2（P2 2） |
| 2026-10-14 | B21 月度工资页面 | main / `52aa72e` | 3（P2 2、P3 1） |
| 2026-10-14 | B22 发票识别解析与处理 | main / `52aa72e` | 2（P2 2） |
| 2026-10-14 | B23 发票登记入库 | main / `52aa72e` | 3（P2 3） |
| 2026-10-15 | B24 临时人员工资 | main / `52aa72e` | 2（P2 2；14 日开始，15 日完成） |
| 2026-10-15 | B25 乡镇补贴、绩效与经费预填 | main / `52aa72e` | 1（P2 1） |
| 2026-10-15 | B26 人事维护与一致性审计 | main / `52aa72e` | 2（P2 2） |
| 2026-10-15 | B27 差旅报账 | main / `52aa72e` | 1（P2 1） |
| 2026-10-15 | B28 移动扫码发票 | main / `52aa72e` | 1（P2 1） |
| 2026-10-15 | B29 工作表页面 | main / `52aa72e` | 1（P2 1） |
| 2026-10-15 | B30 报账页面 | main / `52aa72e` | 2（P2 2） |
| 2026-10-15 | B31 凭证核对与合并 | main / `52aa72e` | 1（P2 1） |
| 2026-10-15 | B32 门户外壳与录制 | main / `52aa72e` | 1（P2 1） |
| 2026-10-15 | B33 工资表打印与 PDF | main / `52aa72e` | 0（未做实体打印） |
| 2026-10-15 | B34 设置与规则库 | main / `52aa72e` | 1（P2 1） |
| 2026-10-15 | B35 统计报表与透视 | main / `52aa72e` | 2（P2 2） |
| 2026-10-15 | B36 邮件附件下载 | main / `52aa72e` | 1（P2 1） |
| 2026-10-15 | B37 应用外壳与零散代码 | main / `52aa72e` | 1（P3 1） |

---

<!-- 各模块的发现追加在下方，每个模块一个二级标题 -->

## 敏感数据（范围外，整理工作区时发现）

### R-GZ-20261012-01：真实人员姓名与个税金额进入代码库并已推送远端

- **类型**：缺陷（敏感数据进入代码库）
- **模块**：B12 凭证表与对账（补发个税对账）
- **位置**：
  - `app/tests/unit/backpayTaxReconciliation.test.ts:43`、`:48`、`:55`、`:60`、`:70`（测试数据与断言中共 3 个人员姓名，各带个税金额）
  - `app/src/main/services/monthly-payroll/monthlyPayrollReconciliation.ts:243`（注释中 1 个人员姓名及其个税金额）
  - 本文件不复述姓名与金额，按行号查看。
- **触发条件**：已发生。由提交 `43a53bc`（2026-10-10，2.6.51）引入，该提交已在 `origin/main` 上，即已推送到 GitHub 远端。
- **影响**：真实教职工姓名和对应的个税金额留在源码和 git 历史中，任何能访问仓库的人都能看到；违反 AGENTS.md"敏感数据"一节（回归样例只用脱敏数据）。只改当前文件，历史和远端中仍有。
- **证据**：注释原文写明这些数据来自"回测 9 月数据"/"回测 2026-09"，即取自真实工资月份，不是虚构样例。`git log -S` 确认首次出现于 `43a53bc`；`git branch -r --contains 43a53bc` 包含 `origin/main`。反证：已检查这些姓名是否为项目内约定的虚构样例名，未见此类约定，`tests/fixtures/` 中也没有。
- **把握程度**：确定（数据出现在代码库中）；"是真实人员"这一判断依据是注释所述来源，为很可能。
- **建议优先级**：P1。属于敏感个人数据泄露到代码库和远端；未造成数据损坏，不到 P0。
- **如何证明**：`git grep -n` 上述三个姓名；`git log -S'<姓名>' --oneline` 查看引入提交。
- **修复方向**：当前文件换成虚构姓名（金额可保留，测试需仍通过）；是否清理 git 历史和远端由用户决定，清理属于不可逆操作，需单独确认。同类问题：WIP 分支 `wip/pre-rules-changes` 上 `monthlyPayrollPushGuard.test.ts` 已改为虚构姓名；`batchReportNotes.test.ts` 中有疑似真实供应商名称，留待 B17 审查。
- **处理决定**（用户，2026-10-12）：GitHub 仓库为私有，处理方式为把当前文件中的姓名换成虚构数据，不改写 git 历史。
- **状态**：误报。姓名为开发者自编的测试数据，非真实人员（用户 2026-10-13 确认）；不需要修改。
- **审查版本**：main / `e657d39`

## WIP 分支审查（`wip/pre-rules-changes`，2026-10-12）

范围：`git diff main...wip/pre-rules-changes`，即提交 `cd9838e`（分叉点 `e657d39`，14 个文件）。
只读审查，未切换分支，未运行测试与类型检查（需检出 WIP 分支，本次不允许）。

### 审查结论与用户决定

| 组 | 内容 | 涉及文件 | 核心组件 / 人工确认 | 用户决定（2026-10-12） |
|---|---|---|---|---|
| A | 批次报表「备注」改为按发票号对到本机本批次发票再回读，不再直接用 `report_json` 里生成方机器的行号 | `reimbursement/services/batchReportNotes.ts`、`reimbursement/ipc/reimbursement.ts`、测试 `batchReportNotes` | 否 | 保留；**已合入 main**（`4cf8ef9`） |
| B | 报账导入表落「数据输出」改为不覆盖（重名加 `(n)`）；复用时只认本机 `import_path`，不再按批次号在目录里猜文件 | `reimbursement/ipc/reimbursement.ts`、`reimbursement/paths.ts`、`reimbursement/services/reimbursementPackage.ts`、测试 `reimbursementImportFile` 及 3 个测试的 mock | 否（只调用 `config/paths.ts`，未修改） | 保留；**已合入 main**（`2101277`），已验证 |
| C | 工资推送前检查与生成侧同口径，复核 `warning` 不再挡推送，只拦 `failed`；页面把提醒与差异分开显示 | `monthly-payroll/monthlyPayrollRuns.ts`、`MonthlyPayrollPage.vue`、测试 `monthlyPayrollPushGuard` | **是**（`monthlyPayrollRuns.ts` 为核心公共组件） | 保留；**已合入 main**（`41c6ac3`），按方案 B 改为白名单，已验证 |
| — | 版本号 2.6.51 → 2.6.52（`app/package.json`、`app/package-lock.json`） | — | **是**（版本号变更） | **不合并** |

补充说明：

- A 组的剩余风险（用户已接受）：发票号为空的发票，原生成机上原本能显示备注，改后为空；库里是否存在这类带备注的已报发票未核实。已撤销的批次，本机分期明细被过滤，再打开其报表时备注列为空。
- A 组合入状态：已于 2026-10-13 合入 `main`（提交 `4cf8ef9`，只取 A 组，另按用户确认改了 `reimbursementPackage.ts` 中一行过时注释；未带 C 组和版本号）。验证状态：typecheck 0 错误、单元测试 112 文件 / 877 用例全通过（删 1 个只测已删函数的用例、增 2 个）、build 通过；未做手动验证（两台机器同步后备注是否对上），记为**已修改，待验证**。
- C 组当前唯一的 `warning` 来源是 `monthlyPayrollReconciliation.ts:282`（临时人员个税提醒）；以后新增的 `warning` 类型会自动被推送放行，需在新增时自行评估。
- C 组合入状态：已于 2026-10-13 合入 `main`（提交 `41c6ac3`，只取 C 组，未带版本号 2.6.52）。与 WIP 的差别（用户确认方案 B）：WIP 写的是 `status === 'failed'` 才拦，会顺带放行 `not_run`；合入版改为白名单，只放行 `passed` 和 `warning`，`failed`、`not_run` 及以后新增的状态照旧拦下，并在 `assertMonthlyPayrollRunPushable` 处注释说明。测试在 WIP 基础上补了 `not_run` 被拦、无复核结果时原提示文字两条断言；姓名为虚构的"测试甲"。调用方只有渲染端 `confirmPushTargets`（全部推送、推保险、推凭证、推工资），月结、反月结、送审、报表生成不受影响。验证状态：**已验证**——typecheck 0 错误、单元测试 113 文件 / 882 用例全通过（新增 5 个）、build 通过、`test:local-master-cycle` 20/20 通过；新测试在旧代码上"只有提醒不挡推送"一条失败，确认回归测试有效；手动验证（warning 月份可推送且显示"复核提醒"、failed 月份仍被拦）由用户完成，2026-10-13 用户确认改为已验证。合入时发现的两个问题登记为 R-GZ-20261013-01、R-GZ-20261013-02。
- B 组合入状态：已于 2026-10-12 合入 `main`（提交 `2101277`，只取 B 组，未带 A、C 组和版本号）。验证状态：**已验证**——typecheck 0 错误、单元测试 112 文件 / 876 用例全通过、build 通过；用户已在开发环境用测试数据按手动步骤验证（同批次连续生成两次，第二份为 `(2)` 且第一份未被覆盖；确认后推送使用本机记录的 `import_path`；`import_path` 缺失时重新生成而不拾取同名文件），结果符合预期。
- A、B、C 合入时建议分三次提交，不带版本号；每组提交前在合入后的代码上跑 `typecheck`、`test`、`build` 并与基线对比。
- WIP 分支 `wip/pre-rules-changes`（`cd9838e`）已于 2026-10-13 删除：A、B、C 三组已合入 main（`4cf8ef9`、`2101277`、`41c6ac3`），版本号 2.6.52 未合并。删除前核对过 `git diff main wip/pre-rules-changes`，剩余差异只有版本号、C 组方案 B 的差别、`batchReportNotes.test.ts` 的数据替换、`reimbursementPackage.ts` 一行注释和 docs 文档。

### R-GZ-20261012-02：批次报表备注测试含疑似真实的供应商名称、发票备注原文和金额

- **类型**：缺陷（敏感数据进入代码库）
- **模块**：B17 报账批次（批次报表备注列）
- **位置**（`main` / `a279d9f` 的行号；本文件不复述内容，按行号查看）：
  - `app/tests/unit/batchReportNotes.test.ts:45`、`:46`（供应商全称及金额）
  - `app/tests/unit/batchReportNotes.test.ts:49`、`:50`、`:52`、`:53`（发票备注原文，含金额拆分）
  - `app/tests/unit/batchReportNotes.test.ts:72`–`:74`、`:78`、`:81`（供应商简称、备注原文及金额）
  - `app/tests/unit/batchReportNotes.test.ts:71`（批次号，是否取自真实批次未核实）
  - WIP 分支 `wip/pre-rules-changes` 保留了上述内容（行号随改动偏移）。
- **触发条件**：已发生。由提交 `771d59e`（2026-09-21）引入，已在 `origin/main` 上。
- **影响**：供应商名称、合并开票的金额拆分和暂付金额等查账信息留在源码和 git 历史中；违反 AGENTS.md"敏感数据"一节（回归样例只用脱敏数据）。
- **证据**：文件头注释（`:14`–`:17`）说明这些用例对应"实测当时库里"的已报销发票备注情况；名称为真实格式的企业全称，备注是具体金额拆分，不像虚构样例；`tests/fixtures/` 和项目约定中未见这些名称作为虚构样例。
- **把握程度**：很可能（数据确在代码库中；"取自真实发票"依据注释与内容形态推断）。
- **建议优先级**：P1。与 R-GZ-20261012-01 同类，敏感业务数据进入代码库和远端；未造成数据损坏，不到 P0。
- **如何证明**：查看上述行；`git log -S'<名称>' --oneline -- app/tests/unit/batchReportNotes.test.ts` 查看引入提交。
- **修复方向**：当前文件换成虚构的供应商名称、备注和金额，测试需仍通过；不改写 git 历史。
- **处理决定**（用户，2026-10-12）：同 R-GZ-20261012-01，只替换当前文件为虚构数据，不改写 git 历史。
- **状态**：已修复（提交 `5375699`，2026-10-13）。供应商名称、备注原文、金额、发票号、批次号已换成明显虚构的值，用例与断言结构不变，单元测试 112 文件 / 877 用例全通过；文件头注释中的统计数字（151 / 18 张）按用户决定保留。git 历史中仍有原内容（按用户决定不改写）。
- **审查版本**：main / `a279d9f`；WIP / `cd9838e`

### R-GZ-20261012-03：报账导入表测试只做源码字符串断言，缺少写文件与重名加 (n) 的行为测试

- **类型**：测试缺口
- **模块**：B17 报账批次（报账导入表落盘与复用）
- **位置**：`app/tests/unit/reimbursementImportFile.test.ts`（随 B 组于 `2101277` 合入 `main`）
- **触发条件**：B 组合入后，若 `getUniqueReimbursementExportPath` / `getUniqueDataOutputPath` 的行为被改坏（例如重名时又覆盖），而源码字符串没变，测试仍为绿。
- **影响**：「数据输出」不覆盖的规则在报账导入表上只有字符串层面的保护，覆盖上一份导入表或复用错文件时不会被测试发现。
- **证据**：该测试三条用例都是 `readFileSync` 读源码后 `toContain` / `not.toContain` / `toMatch`，没有调用 `writeImportWorkbook` 写文件，也没有构造同名文件验证 `(n)` 后缀。与 AGENTS.md 工作流程 B"验证外部可观察行为"的要求有差距。
- **把握程度**：确定
- **建议优先级**：P3。B 组代码本身逻辑正确，缺的是防回归的行为测试，不影响当前业务。
- **如何证明**：把 `getUniqueReimbursementExportPath` 改回固定 `path.join` 返回同名路径，现有测试仍会通过。
- **修复方向**：补一个在临时目录真实调用 `writeImportWorkbook` 两次（同批次号）的用例，断言生成两个文件、第二个带 `(n)` 且第一个未被覆盖；`ensureBatchImportFile` 在 `import_path` 缺失时重新生成而不拾取目录中同名文件。
- **修复记录（2026-10-15）**：测试现在使用临时目录真实调用 `writeImportWorkbook` 两次，验证同一批次依次生成原文件和 `(2)` 文件、两份均存在，且第一次生成的字节内容没有被第二次覆盖。生产代码未改。
- **状态**：已修复；专项行为测试 4 项通过，完整验证结果见本轮记录。
- **审查版本**：WIP / `cd9838e`；合入后 main / `2101277`；修复工作区 main / `52aa72e`（未提交）。

### R-GZ-20261013-01：复核为 warning 时摘要仍写"自动复核未通过"，与页面状态和推送放行矛盾

- **类型**：缺陷（文案与状态不一致）
- **模块**：B12 凭证表与对账（自动复核摘要）
- **位置**：`app/src/main/services/monthly-payroll/monthlyPayrollReconciliation.ts:131`–`:133`
- **触发条件**：复核只有提醒、没有错误（总状态 `warning`），例如个税文件里有不在在职工资表的临时人员。
- **影响**：摘要显示"自动复核未通过：发现 0 项错误、1 项提醒"。C 组合入后，同一条记录的摘要已不标红、推送也照常放行，文案却说"未通过"，用户会误以为必须处理才能推送。
- **证据**：`summary` 只区分 `passed` 与其他，`warning` 落入"未通过"分支；C 组后 `MonthlyPayrollPage.vue` 只对 `failed` 加红色、`assertMonthlyPayrollRunPushable` 放行 `warning`。
- **把握程度**：确定
- **建议优先级**：P2。局部文案与业务状态矛盾，有替代判断途径（复核标签显示"有提醒"），不影响数据和推送结果。
- **如何证明**：用含临时人员个税的测试数据生成报账，看摘要文字与标签、推送是否一致。
- **修复方向**：为 `warning` 单独给出摘要文案（例如"自动复核通过，有 N 项提醒"），并补对应断言；属于改文案，不改状态判定。
- **状态**：已修复（2026-10-15）；`warning` 摘要改为“自动复核通过，有 N 项提醒”，不改变复核状态和推送准入。新增摘要断言；类型检查、124 个测试文件 / 919 个用例、本地主本 3 个文件 / 28 个用例及构建均通过。
- **审查版本**：main / `52aa72e`（工作区未提交）

### R-GZ-20261013-02：复核为 warning 的月份不沿用上次结果，每次都重新生成文件

- **类型**：缺陷（行为不一致 / 多余重算）
- **模块**：B10 月度工资报账生成 A（`monthlyPayroll.ts` 沿用上次结果的判断）
- **位置**：`app/src/main/services/monthly-payroll/monthlyPayroll.ts:826`
- **触发条件**：同一月份、同一数据源、报表指纹不变，上次复核为 `warning`，再次生成。
- **影响**："本次报表内容无变化，沿用上次输出结果"只认 `passed`，`warning` 月份每次都重新生成文件。不影响推送放行与数据正确性，只是多余重算、多出文件和记录。
- **证据**：条件为 `previousRun?.reportSnapshot?.reconciliation?.status === 'passed'`，与生成侧（只拦 `failed`）和推送侧（放行 `passed` / `warning`）口径不一致。
- **把握程度**：确定（代码路径）；实际多出的文件与记录数量未核实。
- **建议优先级**：P3。不影响业务结果的技术债；按维护规范不得为此冒险改动核心逻辑。
- **如何证明**：用含临时人员个税的测试数据连续生成两次，观察第二次是否提示"沿用上次输出结果"。
- **修复方向**：评估沿用条件是否放宽为 `passed` 或 `warning`；重新生成是否会产生新的报账记录、是否影响推送状态需一并确认后再改。
- **状态**：已修复（2026-10-15）；相同月份、数据源和报表指纹且无需生成工资导入文件时，`passed` 与 `warning` 均沿用原输出，`failed` 仍禁止复用。新增三种状态回归；类型检查、124 个测试文件 / 920 个用例、本地主本 3 个文件 / 28 个用例及构建均通过。
- **审查版本**：main / `52aa72e`（工作区未提交）

## B01 月结 / 反月结（2026-10-13）

审查版本：`main` / `f04b051`，工作区干净，`app/package.json` 版本 2.6.51。只读审查。
基线：`typecheck` 0 错误；`test` 113 文件 / 882 用例全通过；`test:local-master-cycle` 2 文件 / 20 用例全通过。

### 链路

- **月结**：工资报账页「月结」（`MonthlyPayrollPage.vue:2450`，`canArchiveRun`：未归档、未过期、社保已补齐）→ `monthly-payroll:archive-run`（`printAndRunsIpc.ts:125`，`withSyncBusy` 只挡自动同步；权限 `payroll.manage`）→ `archiveMonthlyPayrollRun`（`monthlyPayrollRuns.ts:437`）：
  1. 关卡：本条已归档 / 同月已有归档直接返回（448–469）；取同月最新未过期记录，无则"已过期"（471–478）；社保未补齐拒绝（480–483）；三张表期间检查，混月拒绝，`empty` / `from` / `to` 三态（487–488）。
  2. **结转**：`saveAutomaticMonthCloseHistory`（`localSalarySnapshot.ts:161`）→ `savePeriod(..., 'local', sealed)`（经 `assertHistoryPeriodWritable`）。写 `history_salary_periods` / `history_salary_records`，自带事务。已封存时：未推进则指纹比对（170–186），已推进则直接沿用；已推进但没有历史则拒绝（200–205）。
  3. 写 `operation_batches`（meta 含 `automaticHistory.enabled`）、`record_change_logs`（action `archive`）；删过期记录的生成文件（`file_operation_logs`）。
  4. **归档**：10 类文件逐个 `moveArchiveFile` 到 `工资数据\YYYY-MM`，每个文件写 `move-to-archive` 日志；重跑按日志沿用落点（532–570）。
  5. **推进**（仅 `from` 态，一个事务）：清零补发 / 补扣并重算三张表（`clearMonthCloseAdjustmentFields`，日志 action `update`）→ 改 业务年度 / 月份（`advanceMonthCloseWorksheetPeriods`，日志 action `period-advance`）（618–627）。
  6. 写清单 JSON；更新 `monthly_payroll_runs`（archived_at / archive_dir / archive_manifest / 路径 / report_snapshot），清掉同月过期记录的路径（629–703）。
- **反月结**：页面「反月结」只在 `row.archiveDir` 存在时显示（`MonthlyPayrollPage.vue:2443`）→ `monthly-payroll:cancel-month-close` → `cancelMonthlyPayrollMonthClose`（718）：关卡 `assertMonthCloseCanBeReversed`（1730；需要有 `period-advance` 日志，逐行按 `id` 比对非 md_ 字段，行数也比对），事务内依次恢复期间、恢复补发补扣并重算、复制回源文件、`archiveBatchManagesAutomaticHistory` 为真时删除该月 local 历史、解除所有同月记录的归档；提交后再删归档文件。
- **重跑**：同一入口。按三张表状态分支：`from` + 已封存 → 指纹比对；`to` → 不再推进、只补文件与记录；`to` + 无历史 → 拒绝。选批次用 `latestArchiveOperationBatch`（优先带 `period-advance` 的批次）。
- **出口**：历史工资页、工资条打印等读 `history_salary_*`；工资报账页 / 生成流程读 `monthly_payroll_runs.archived_at`（"已月结不能再生成"）；三张表的期间供下月生成与导入护栏使用；`工资数据\YYYY-MM` 归档文件；全量备份。
- **同步**：三张表、`history_salary_*`、`monthly_payroll_runs`、`operation_batches` / `record_change_logs` / `file_operation_logs` 都登记为 `sync`；但 `monthly_payroll_runs` 的 `archive_manifest`、`archive_dir` 和所有 `*_path` 列是本机列（`columnPolicy.ts:22–33`、`54–62`），各表的整数 `id` 也不随同步（`syncEngine.ts:317`），归档文件本身不过机器。接收端收到工资变更后会把本机未归档、指纹不符的报表标过期，标记时关闭了变更采集，不会回传（`syncSalaryInvalidation.ts`、`syncEngine.ts:521–522`）。

### 规则对照

| 规则 | 结论 | 说明 |
|---|---|---|
| Monthly Close 1：结转 → 归档 → 推进 | 遵守 | 代码顺序 490 → 557 → 621；推进与清零补发补扣在同一事务。中途失败的重跑：文件日志失败、重算失败、清单失败、解除月结保存失败都有测试。指纹不一致后**无法恢复**，见 R-GZ-20261013-03。 |
| Monthly Close 1：重跑指纹比对能挡住"封存后又改过" | 遵守 | 指纹覆盖本月全部行的全部业务字段、行数和证件号码（`localReconcileState.ts:58`），数值同值异写不误报；`to` 态不比对（数据已在下月，属正常）。比对分支没有服务级测试，见 -07。 |
| Monthly Close 1：`enabled` 保留在批次 meta；反月结不碰 `enabled: false` | 遵守 | meta 写入 516–521；判断 2073–2085；选批次优先带推进日志的那一批，`false` 的老批次不会删历史。没有测试，见 -07。补充（未报）：判断只看 `enabled`，不看 `created`，所以反月结也会删掉"月结时已存在、并非本次创建"的 local 封存快照。这样设计是对的（重跑批次的 `created` 本来就是 false）；唯一例外是 2026-09-06 前手动"月结快照"按钮生成、到升级时仍未月结的月份，该时间窗已过，未报。 |
| Monthly Close 2：三张表只放当月 | 遵守 | 月结要求三张表全部在本月（`from`）或全部已推进（`to`），混月与空表拒绝；工资表模式下三张表为空也不能月结，与 `docs/已实施-工资本地主本改造.md` 十一.6 一致，属已确认口径。 |
| Monthly Close 3 / Salary Import 8 | 遵守 | 月结、反月结不经过导入；推进是原地改期间。反月结前有新增、删除、修改都拒绝（有测试）。 |
| Monthly Close 4：封存只读；local 不被一体化覆盖 | 遵守（本批范围内） | 月结只写 `local` + 封存，经门禁；本月原为未封存 integrated 时被覆盖，属预期。反月结用 DELETE 直接删 local 期间，不经写入门禁，属设计；若该月原先是 integrated 回补数据，反月结后该月历史为空，需要重新回补（未报，影响小）。一体化回补 / 文件导入路径属 B03。 |
| 回滚说明：数据随同步扩散 | 部分无法确认 | 月结、反月结的结果完整过机器；反月结只能在月结机做，见 -05。两机各自写同月历史时 `UNIQUE(unit_key, year, month)` 的撞车属 B03 / B04，未展开。 |

### R-GZ-20261013-03：月结中途失败后三张表又被改动，重跑被拒，提示的两条出路都走不通

- **类型**：缺陷
- **模块**：B01 月结 / 反月结
- **位置**：
  - `app/src/main/services/localSalarySnapshot.ts:170`–`:185`（指纹不一致时的拒绝与提示文字）
  - `app/src/main/services/monthly-payroll/monthlyPayrollRuns.ts:490`（先封存历史），`:557`–`:570`、`:618`–`:627`（之后才搬文件、推进，任何一步失败都留下"已封存、未推进"）
  - `app/src/main/services/monthly-payroll/monthlyPayrollRuns.ts:1733`–`:1737`（反月结要求有月结批次和 `period-advance` 日志）
  - `app/src/renderer/src/components/MonthlyPayrollPage.vue:2443`（反月结按钮只在已归档时显示）
  - `app/src/main/ipc/handlers/historySalaryIpc.ts:16`–`:23`（历史工资只有"清空全部"，没有按月删除）
- **触发条件**：月结在封存历史之后、推进之前失败。最常见的是源工资表或导入文件正在 Excel 里打开，搬文件失败；另外还有归档目录无法创建、重算报错等。失败后用户在重跑前改了三张表的任何业务值，例如换了个税 / 社保文件重新生成报表（生成会把个税写回在职工资），或手工修正一行。
- **影响**：重跑月结被拒，提示"请先取消该月月结记录或删除该月本地历史后，再重新月结"。但这两条都做不到：
  - 反月结在页面上不出现（记录未归档）；后端也会因为"缺少工资月份推进快照"拒绝；删除这条报账记录也不会动历史。
  - 历史工资页没有按月删除，唯一能删的是「清空全部」，会连其他所有月份的本地封存档案一起删掉。按 `historySalary.ts:186` 的注释，这些档案没有第二个来源。

  结果是这个月无法月结，用户只能把三张表一分不差地改回去、从备份恢复，或者清空全部历史。
- **证据**：代码路径如上。`monthlyPayrollLifecyclePersistence.test.ts:134`–`:143` 已证明"文件日志失败后历史已封存（3 行）、月份仍为 8"这个中间态真实存在，只是测试在重跑前没有改表。反证：①拒绝本身是对的（防止用旧快照封存新数据），问题只在没有出路和提示不实；②查了 IPC 和页面，没有其他能删除单月 local 封存历史的入口；③「回收站恢复批次」能否把"清空全部"再恢复回来，本次未核实，所以"清空全部"是否算可逆记为无法确认。
- **把握程度**：确定（被拒且无出路）；"用户在失败后会去改表"是推断，属常见操作。
- **建议优先级**：P2。不丢数据，但当月月结被卡死，唯一的软件内出路是破坏性操作。
- **如何证明**：在 `monthlyPayrollLifecyclePersistence` 的测试环境里：`failLog = 2` 让 `archiveMonthlyPayrollRun(1)` 失败；改一行 `在职工资` 的业务字段；再次月结，断言被拒；再调 `cancelMonthlyPayrollMonthClose(1)`，断言以"缺少工资月份推进快照"被拒。
- **修复方向**：需要业务决定。一种做法是给"已封存、未推进、对应记录未归档"的中间态提供一个专门的、带日志和快照的撤销动作，或允许在这种状态下用当前数据重新结转；另一种做法是只修正提示文字，如实告诉用户怎么办。两种都涉及月结流程或历史封存规则，需人工确认。
- **修复记录（2026-10-15）**：在实际月结服务的隔离 SQLite 与临时文件环境中补齐四条回归：中断封存后工资内容变化拒绝重跑且历史不变；三张表已推进但历史缺失时拒绝；已有一体化封存历史时拒绝覆盖；旧批次 `automaticHistory.enabled=false` 反月结时保留历史。生产代码与业务口径未改。
- **状态**：待确认。上述测试补齐属于 -07 的防回归覆盖，不解决本项失败后无恢复出口的问题；不得计为本项已修复。
- **审查版本**：main / `f04b051`；修复工作区 main / `52aa72e`（未提交）。

### R-GZ-20261013-04：归档搬文件"复制成功、删源失败"时留下无记录的重复件

- **类型**：缺陷
- **模块**：B01 月结 / 反月结
- **位置**：`app/src/main/services/monthly-payroll/monthlyPayrollRuns.ts:1468`–`:1473`（`moveArchiveFile`：rename 失败后改为 copyFile + unlink），`:1474`–`:1482`（日志在其后才写）
- **触发条件**：Windows 下源文件被占用，例如工资表在 Excel 里打开。这时 rename 失败，copyFile 能成功（共享读），unlink 失败（EBUSY / EPERM），异常抛出时还没写 `move-to-archive` 日志。用户关掉 Excel 后重跑。
- **影响**：第一次复制的件留在 `工资数据\YYYY-MM`，不在清单、没有日志；重跑时源文件仍在，会另存为 `_2`。归档目录里多出一份同名重复件；反月结只删清单内的文件，这份留下，目录也删不掉。不影响数据和金额。
- **证据**：重跑时 `existsSync(sourcePath)` 为真，走 `uniqueArchivePath` 生成新名（1460–1467）；`findCompletedArchiveTarget` 只认有日志的落点。反证：1483–1491 的回退只处理"日志写失败"，不处理"unlink 失败"；`monthlyPayrollArchiveRecovery` 测试模拟的是日志失败，不是删除失败。
- **把握程度**：很可能（"Excel 打开时 rename 失败、复制成功"是 Windows 的常见行为，本次未实测）
- **建议优先级**：P3。只多一个文件，可人工删除。
- **如何证明**：mock `unlink` 对源文件抛 EBUSY、`rename` 抛 EXDEV，月结失败后恢复 mock 再重跑，断言归档目录只有一份该文件。
- **修复方向**：unlink 失败时删掉刚复制的目标件再抛错（与日志失败时的回退对称）。
- **状态**：已修复（2026-10-15）；复制后删除源文件失败时，会尝试删除刚复制的目标件再抛出原错误。新增故障注入回归；此前机器负载导致的分散超时已在标准全套复跑中消失。类型检查、125 个测试文件 / 922 个用例、本地主本 3 个文件 / 28 个用例及构建均通过。
- **审查版本**：main / `52aa72e`（工作区未提交）

### R-GZ-20261013-05：反月结只能在执行月结的那台机器上做，另一台没有入口也没有说明

- **类型**：口径疑问（兼文档缺口）
- **模块**：B01 月结 / 反月结（同步一致性）
- **位置**：
  - `app/src/shared/sync/columnPolicy.ts:22`–`:33`、`:54`–`:62`（`archive_dir`、`archive_manifest`、各 `*_path` 不同步）
  - `app/src/renderer/src/components/MonthlyPayrollPage.vue:2443`（反月结按钮依赖 `archiveDir`）；`app/src/renderer/src/integration/monthlyRunLifecycle.ts:10`（已归档时月结按钮也禁用）
  - `app/src/main/services/monthly-payroll/monthlyPayrollRuns.ts:1748`、`:1798`、`:1952`（反月结按本机整数 `id` 对行；`id` 不随同步，见 `app/src/main/services/sync/syncEngine.ts:317`）
- **触发条件**：A 机月结并同步到 B 机后，需要在 B 机反月结。例如月结的是 A，但 A 不在手边，或 A 已重装。
- **影响**：B 机上该月显示"已月结"（`archived_at` 同步过来了），但没有反月结按钮，也没有任何提示说要去 A 机操作。就算绕过界面调用通道，`record_change_logs` 里的 `id` 是 A 机的行号，B 机按 `id` 找行，几乎必然对不上，会被拒并提示"在月结后已被修改"，这个说法不实。A 机反月结的结果同步到 B 机时是一致的，无数据问题。
- **证据**：B 机的 `archive_dir` 为空，所以按钮条件为假。同步引擎不搬整数主键，`record_change_logs` 只有声明的外键 `batch_id` 按 sync_uid 映射，`before_values` JSON 中的 `id` 不映射。反证：两台机器的行 `id` 恰好完全一致时（例如插入顺序相同）能通过，并且只会对上业务字段完全相同的行，不会改错行，所以不是数据安全问题。另外源文件和归档文件只在 A 机，从设计上看反月结本来就应在 A 机做。`docs/已实施-工资本地主本改造.md` 九节、`docs/操作手册-草稿.md` 都没有写明这一点。
- **把握程度**：确定（代码路径）
- **建议优先级**：P3。有替代办法（回 A 机操作），不影响数据。
- **如何证明**：用两份库模拟一次月结并同步后，在 B 机打开该月记录，看按钮；或在测试里改动 `id` 后调用 `cancelMonthlyPayrollMonthClose`，断言被拒及其提示。
- **修复方向**：由用户决定"反月结只在月结机做"是否就是口径。是的话，在 B 机已月结记录上提示"请在执行月结的电脑上反月结"，并写进操作手册；不是的话，属于功能调整，需另议。
- **处理决定**（用户，2026-10-13）：口径确认——反月结只在执行月结的那台机器上做。B 机无反月结入口属于符合口径的行为，不是缺陷。是否在 B 机加提示、写进操作手册，以及同步到 AGENTS.md，另行决定（审查会话只能写本文件）。
- **状态**：已处理（2026-10-15）；保留“只在执行月结的电脑上反月结”的已确认口径。另一台电脑对已月结但无本机归档路径的记录显示“请到月结电脑反月结”，并在本地主本实施文档写明操作流程。新增页面提示回归；类型检查、125 个测试文件 / 922 个用例、本地主本 3 个文件 / 28 个用例及构建均通过。
- **审查版本**：main / `52aa72e`（工作区未提交）

### R-GZ-20261013-06：月结 / 反月结与导入监控之间没有互斥

- **类型**：潜在风险
- **模块**：B01 月结 / 反月结（与 B08 导入监控交界）
- **位置**：`app/src/main/ipc/handlers/printAndRunsIpc.ts:125`–`:134`（`withSyncBusy` 只供自动同步判断）；`app/src/main/services/excelImportWatcher.ts:177`–`:185`（导入只标记忙，不检查月结是否在进行）；`app/src/main/services/monthly-payroll/monthlyPayrollRuns.ts:490`–`:621`（结转与推进之间隔着逐个搬文件）
- **触发条件**：月结正在搬文件时（结转已完成、推进未开始），导入目录恰好落进一份当月的一体化工资明细，其中有三张表里还没有的人员（只增不改会插入新行）。
- **影响**：新行带着本月期间被一并推进到下月，但历史快照里没有这些人，本月历史档案就不完整。之后反月结也会因行数不符被拒。如果导入正好落在推进事务内，还可能因同一连接嵌套 `BEGIN` 报错，或把导入的写入混进月结事务。
- **证据**：两条路径都异步运行在同一个数据库连接上，代码中没有共享锁。反证：时间窗只有几秒，需要用户同时往导入目录放文件；导入护栏只看期间，不挡这种情况。没有实测。
- **把握程度**：怀疑
- **建议优先级**：P3。概率低，但一旦发生，本月历史会悄悄缺人。
- **如何证明**：在测试中让 `moveArchiveFile` 等待一个 Promise，期间调用三张表的导入写入一行同期间新人员，放行后断言历史行数与推进后的行数不一致。
- **修复方向**：月结、反月结运行期间，让导入监控推迟本轮（与自动同步同一套忙标记，但导入侧需要检查）。
- **状态**：待确认
- **审查版本**：main / `f04b051`

### R-GZ-20261013-07：月结重跑的三条拒绝分支和 enabled:false 分支没有服务级测试

- **类型**：测试缺口
- **模块**：B01 月结 / 反月结
- **位置**：`app/src/main/services/localSalarySnapshot.ts:180`–`:185`（已封存但指纹不一致）、`:200`–`:205`（已推进但没有历史）、`:207`–`:211`（已有非本地封存历史）；`app/src/main/services/monthly-payroll/monthlyPayrollRuns.ts:763`–`:766`、`:2073`–`:2085`（`enabled: false` 时反月结保留历史）
- **触发条件**：以后改动月结或历史写入时，把上述任一分支改坏。
- **影响**：这几条正是 AGENTS.md Monthly Close 1 点名的保护（"mismatch is refused rather than silently overwritten"、"never touch those"），目前只有纯函数测试（`localReconcileState`、`payrollPeriod`）守着，被改坏时 `test:local-master-cycle` 仍会是绿的。
- **证据**：在 `app/tests` 中搜索这几条的提示文字和 `automaticHistory` / `enabled: false`，没有命中；`monthlyPayrollLifecyclePersistence.test.ts` 的重跑用例都没有在中断后改表。
- **把握程度**：确定
- **建议优先级**：P3。现有代码逻辑正确，缺的是防回归。
- **如何证明**：把 `localSalarySnapshot.ts:180` 的条件改为恒假，现有测试仍全部通过。
- **修复方向**：在 `monthlyPayrollLifecyclePersistence` 的测试环境里补四个用例：中断后改表再重跑被拒且历史不变；手工推进期间、删掉历史后重跑被拒；预置 integrated 封存期间后月结被拒；预置 meta `enabled: false` 的推进批次后反月结，历史保留。
- **状态**：待确认
- **审查版本**：main / `f04b051`

### 范围外线索（未展开）

- B03：`app/src/main/services/historySalary.ts:284` 的提示"请先在历史工资页删除该月快照"，同样指向一个不存在的按月删除入口。
- B03 / B04：两台机器各自为同一月写入历史期间（各自回补，或一台回补、一台月结），且之前没有同步时，`history_salary_periods` 的 `UNIQUE(unit_key, year, month)` 会让整个同步包撞车回滚。
- B13：已月结记录在另一台机器上没有文件，依赖「重出导入文件」，其正确性归 B13。

## B02 三张工资表写入与初始化（2026-10-13）

审查版本：`main` / `1d1facd`，工作区干净，`app/package.json` 版本 2.6.51。只读审查。
基线：`typecheck` 0 错误；`test` 113 文件 / 882 用例全通过；`test:local-master-cycle` 2 文件 / 20 用例全通过。

### 链路：所有写入三张表的路径

路径相对 `app/src/main/services`。"失效"指把本月未归档报表标为过期（`invalidateWorksheetPayrollRuns` 或 `markIntegratedPeriodRunsOutdated`）。

| 路径 | 入口 | 写入方式 | 经过的关卡 | 失效 / 留痕 | 测试 |
|---|---|---|---|---|---|
| 导入监控自动入库 | 导入目录文件 → `excelImportWatcher.ts:209` → `commitExcelImport(..., { integratedAutoConfirm: true })` | 新增（非空表过滤掉 update，`excelImport.ts:540`–`:543`） | 期间护栏 `excelImport.ts:313`–`:317`；换表拦截 `:319`–`:323`；缺证件号码整份拒绝 `:546`；`importQueue` 串行 `:251`–`:264`；一个事务 `:579`–`:659` | 失效：落库后标本期过期（`:335`、`:369`），在事务外、失败只打日志（`:373`–`:381`）；留痕：`import_batches` / `import_batch_rows` | 只有纯函数测试，见 -13 |
| 手动导入 | `import:preview` / `import:commit`（`worksheetDataIpc.ts:174`–`:186`） | 同上 | 只有换表拦截、缺键拒绝；**无期间护栏**；**无失效** | 同上 | 无；**界面入口已不存在**，见 -10 |
| 导入批次回滚 | `import:rollback-batch`（`syncReportsIpc.ts:77`）→ `rollbackImportBatch`（`excelImport.ts:1145`） | 删除本批新增行；还原更新行 | 无期间检查 | 操作批次 `import.rollback` + `delete` 快照（进回收站）；**无失效** | 无；界面入口已不存在，见 -10 |
| 初始化工资数据 | 一体化页 / 工作表「从一体化重新初始化」→ `integrated-salary:initialize` → `initializeIntegratedSalaryData`（`integratedSalaryInitialization.ts:31`） | 清空 + 新增（走 `commitExcelImport`，带期间护栏） | 三张表全空（计数失败即停）`:42`–`:53`；无未月结报表 `:55`–`:62`；先全量备份 `:71` | 清空记 `wipe` 快照；失败自动还原并删掉快照（`:231`）；新增经导入路径失效 | `integratedSalaryInitializationGuard`（4 例，只测准入） |
| 清空本表 | 工作表「清空本表」→ `worksheet:clear` → `clearWorksheet`（`worksheetRecords.ts:207`） | 删除全部 | 无 | 操作批次 `worksheet.clear` + `clear` 快照（进回收站）；**有失效**（同事务） | `worksheetMutationPersistence` |
| 全部清空 | `system:wipe-all` → `wipeAllWorksheetData`（`worksheetRecords.ts:252`） | 删除全部 | 无 | `wipe` 快照进回收站；报账记录表一并清空 | `worksheetMutationPersistence`（1 例） |
| 回收站恢复 | `recycle-bin:restore-batch` → `restoreRecycleBinBatch`（`operationLog.ts:174`） | 按原 id 新增 | 原 id 或唯一索引（证件号码+工资批次编码，`db/connection.ts:768`–`:828`）冲突即跳过；**无期间检查** | 记 `restore`；**无失效** | 无 |
| 界面新增 / 修改 / 删除 / 批量删 / 批量改值 | `worksheet:create-record` / `update-record` / `delete-record(s)` | 新增 / 修改 / 删除 | 修改时按公式重算应发、实发（`worksheetRecords.ts:81`–`:87`）；无期间检查 | **有失效**（同事务）；删除有快照；新增、修改**无逐格留痕** | `worksheetMutationPersistence` |
| 调资 | 在职工资「调资」→ `salary-brief:apply` → `applySalaryBrief`（`salaryBrief/salaryBriefAdjustment.ts:180`）→ `applyLoggedUpdates` | 修改 岗位工资 / 薪级工资 / 岗位津贴 / 生活补贴（只本地数据模式） | 写入前重新比对；只比 001 批次 | 带留痕、可撤销；**无失效、不重算应发实发**，见 -08；撤销见 -09 | `salaryBriefAdjustment`（不含失效、重算） |
| 调整房补 | 退休工资「调整房补」→ `retiree-housing:apply` → `applyRetireeHousing`（`housing-subsidy/newHousingSubsidy.ts:175`） | 修改 住房补贴 | 写入前重新比对 | 同上 | `newHousingSubsidy`（同上） |
| 乡镇补贴核对 | 乡镇补贴页 → `township-check:apply` → `applyTownshipCheck`（`township-allowance/townshipAllowanceCheck.ts:97`） | 修改 其他一、备注一（只本地数据模式） | 写入前重新比对 | 同上 | `townshipAllowanceCheck`（同上） |
| 在职转退休 / 撤销退休 | `worksheet:retire-active-employee`、`recycle-bin:revert-retirement`（`activeRetirementTransfer.ts:70`） | 在职删除 + 退休新增；撤销反向 | 计划校验 `canApply` | 操作批次 + 删除快照；**无失效** | 无（B09 盘点已记） |
| 五险一金更新回写 | 年度调整 `social-base:apply`（`annualAdjustment.ts:136`） | 在职工资为空：新增种子行（`annualAdjustmentHelpers.ts:2399`）；非空：修改社保字段并重算（`:2559`） | 种子只查在职工资为空；无期间护栏、无换表拦截 | 种子记导入批次；修改**无留痕、无失效**；种子期间见 -14 | 无（B15 已记） |
| 生成报表时重算 | 生成流程 → `applyTaxAndRecomputeIntegratedActive` / `recomputeIntegratedOtherLikeWorksheet`（`monthly-payroll/integratedPayroll.ts:172`、`:344`） | 修改个税、应发、实发 | 属 B11 | 生成本身产出新报表 | 属 B11 |
| 工资表模式回写 | 生成流程 → `applyIntegratedWriteBackPlan`（`integratedPayroll.ts:809`） | 修改 | 人工确认差异 | 记导入范围；无逐格留痕 | 属 B10 |
| 一致性审计回写 | `consistency-audit:apply`（`consistencyAudit.ts:404`） | 修改 姓名 / 单位 / 人员状态 | 只处理 warning 级 | 无留痕、无失效 | 属 B26 |
| 月结推进 / 反月结 | B01 | 修改期间、清零补发补扣 | 见 B01 | 见 B01 | 见 B01 |
| 同步接收 | `sync:run` → `applyIncomingChanges` | 按 `sync_uid` 新增 / 修改 / 删除 | 属 B04 | 接收端按指纹失效（`sync/syncSalaryInvalidation.ts`） | 属 B04 / B05 |
| 全量备份恢复 | `backup:restore-full` | 整库替换 | 属 B07 | — | 属 B07 |

**出口**：月度工资报表生成（读三张表）；推送前检查只看 `is_outdated` 和复核结果（`monthly-payroll/monthlyPayrollRuns.ts:887`–`:926`）；月结结转把三张表原样封存进历史（`localSalarySnapshot.ts:161`）；在职 / 退休房补变动文件拿本月三张表与上月封存比（`monthly-payroll/activeSalaryChangeFile.ts:23`）。

### 规则对照

| 规则 | 结论 | 说明 |
|---|---|---|
| Salary Import 4：一体化明细直接入库，不扣留为专项文件；"成功 0 行"必须说明原因 | 遵守（现役路径） | 监控器先判专项文件（`excelImportWatcher.ts:195`），再直接入库；全部跳过时消息写明"新增 0 行，跳过已存在 N 行"及整体替换办法（`describeAppendOnlyResult`）；无期间的空文件被护栏拒绝。已失去入口的手动导入对话框只显示"导入完成：0 行"，见 -10。 |
| Salary Import 5：按 工资类别名称 等内容推断目标表 | 无法确认 | 推断逻辑在 `worksheetInference.ts`，属 B08，本批未审。 |
| Salary Import 6：其他工资是退休工资按 备注一 拆出的 | 遵守 | 拆分规则 非空→其他工资、空→退休工资，覆盖所有行（`worksheetInference.ts:136`–`:143`）；导入时按行分组分别写入。补充（未单报）：两组分开提交，后一组失败时前一组已落库，且这时不会执行失效标记（`excelImport.ts:348`–`:369`），已并入 -08。 |
| Salary Import 7：文件名别名只是候选 | 遵守 | `fileNameAliases` 为空数组（`worksheetInference.ts:37`）。 |
| Salary Import 8：空表全量、非空只增不改 | 遵守（所有导入路径） | 唯一的导入写入点是 `insertRowsAsBatch`，非空时过滤掉 update（`excelImport.ts:540`–`:543`）；三张表另有唯一索引（证件号码+工资批次编码）兜底。初始化走同一函数；五险一金种子只在在职工资为空时写。只有纯函数测试，见 -13。 |
| Salary Import 8：计数失败按非空处理 | 遵守 | 导入：失败时 `existing = 1`（`excelImport.ts:1284`–`:1293`）；初始化：失败即停（`integratedSalaryInitialization.ts:273`–`:275`，有测试）；五险一金种子：计数失败直接抛错，不写。没有路径把计数失败当成空表。 |
| Salary Import 8：整体替换先清空本表，破坏性一步单独承担 | 遵守 | 导入不删不改已有行。删除全部行的入口有四个：清空本表、全部清空、初始化（只在全空时）、导入回滚（只删本批新增）；都写操作批次和删除快照，都能在回收站恢复。恢复按原 id 和唯一索引跳过冲突行，不覆盖现有行；恢复不检查期间、不使报表过期（见 -08）。初始化失败时会删掉自己的快照，见 -12。 |
| Salary Import 8：期间护栏（单一期间、不早于表内最新、不晚于下一自然月） | 部分遵守 | 覆盖导入监控和初始化两个现役自动入口；手动导入（已无界面）和五险一金种子不经过护栏。护栏放行"晚于三张表当前月"的文件，见 -11。 |
| Salary Import 8：直接导入后标记本期报表过期 + needs-repush | 遵守（有缺口） | 有标记，但在事务外、失败只打日志；且标记用的是另一份 UPDATE，与 `invalidateWorksheetPayrollRuns.ts:13`–`:15` 注释"只有一份"不符。并入 -08。 |
| Monthly Close 2：三张表只放当月 | 部分违反 | 导入护栏、回收站恢复、五险一金种子三处都可能写进别的月份（-11、-14；恢复见规则 8 一行）。下游生成和月结都会拒绝混月（`payrollPeriod.ts:50`–`:75`、`:88`–`:98`），所以不会算错，但要人工删行。调资、调整房补、乡镇核对只改表内现有行，期间随行，遵守。 |
| Monthly Close 3：覆盖保护靠规则 8，不靠期间比较 | 遵守 | 导入匹配已有行只看证件号码+工资批次编码，不看期间（`excelImport.ts:1417`–`:1438`），与本条一致。 |

### R-GZ-20261013-08：调资、调整房补、乡镇核对、转退休、回收站恢复改了三张表却不让本月报表过期，调整可能永远到不了一体化

- **类型**：缺陷
- **模块**：B02 三张工资表写入（与 B13 推送、B14 工资调整交界）
- **位置**：
  - `app/src/main/services/loggedFieldUpdates.ts:31`–`:58`（`applyLoggedUpdates` 只改格子，不调失效，也不重算应发 / 实发）、`:98`–`:122`（撤销同样）
  - 调用方：`salaryBrief/salaryBriefAdjustment.ts:213`、`housing-subsidy/newHousingSubsidy.ts:188`、`township-allowance/townshipAllowanceCheck.ts:130`
  - `app/src/main/services/activeRetirementTransfer.ts:83`–`:145`（转退休）、`app/src/main/services/operationLog.ts:174`–`:247`（回收站恢复）、`app/src/main/services/annualAdjustmentHelpers.ts:2559`–`:2600`（五险一金修改）：都不调失效
  - `app/src/main/services/excelImport.ts:348`–`:354`、`:369`（拆分导入后一组失败时，前一组已落库但不会走到失效）；`:373`–`:381`（失效在事务外，失败只 `console.warn`）
  - 对照：`app/src/main/services/worksheetRecords.ts:55`、`:100`–`:102`、`:141`、`:186`、`:235` 在同一事务里失效，`worksheetMutationPersistence.test.ts` 还测了"失效失败则修改回滚"
  - `app/src/main/services/sync/syncSalaryInvalidation.ts:17`–`:18`：注释称"本地每一条写路径都调了 invalidateWorksheetPayrollRuns 或 markIntegratedPeriodRunsOutdated"，与上面不符
- **触发条件**：本地数据模式，本月报表已生成、未月结，然后执行调资、调整房补、乡镇补贴核对（或它们的撤销）、在职转退休、回收站恢复中的任意一项，之后没有手动重新生成就推送和月结。
- **影响**：以调资为例：
  1. 报表仍显示有效，推送前检查只看 `is_outdated`（`monthlyPayrollRuns.ts:900`），放行。推送出去的在职变动文件是调资前生成的，不含这个人的变动。
  2. 月结把调资后的三张表原样封存（`localSalarySnapshot.ts:161`）。由于格子是直接改的、没有重算，封存里这个人的岗位工资是新值，应发 / 实发仍是旧值，前后不一致。
  3. 下月生成时，在职变动文件拿本月和**已含新值的**上月封存比（`activeSalaryChangeFile.ts:23`），这个人没有变化，不出文件。

  结果是这次调资永远没有送进一体化，系统里也没有任何提示。调整房补走退休房补变动文件，同理。转退休、回收站恢复是人员增减，后果是报表少人或多人。
- **证据**：上述路径中搜索 `invalidateWorksheetPayrollRuns`、`markPayrollRunsOutdated`、`markIntegratedPeriodRunsOutdated`，均无调用（全 `main` 目录只有 `worksheetRecords.ts` 和 `excelImport.ts` 两处调用）。月结和推送都不比对 `salary_tables_fingerprint`，该指纹只在同步接收时读取（`syncSalaryInvalidation.ts:97`–`:110`）。反证：①三个调整功能的提示写着"生成月度报表时会对比上月封存，自动出变动文件"，暗示要重新生成，但没有强制，也没有把已有报表标过期；②生成时会重算应发实发并写回（`integratedPayroll.ts:172`、`:344`），所以只要重新生成，第 2 步的不一致会消失；③三个调整功能的测试都没有断言失效或重算。
- **把握程度**：确定（代码路径）；"用户生成后又调资且不重新生成"是推断，属正常操作顺序之一（复核发现问题再改）。
- **建议优先级**：P1。关键金额变动静默丢失、不会进入下游，且月结后无法从界面发现；不是数据损坏，不到 P0。
- **如何证明**：在 `monthlyPayrollLifecyclePersistence` 的测试环境里：生成一条本月报表；调用 `applySalaryBrief` 改一人岗位工资；断言该报表 `is_outdated` 仍为 0、`assertMonthlyPayrollRunPushable` 返回 ok；再月结，断言封存记录里该人岗位工资为新值、应发未变。
- **修复方向**：让 `applyLoggedUpdates` / 撤销、转退休、回收站恢复、五险一金修改在同一事务里调 `invalidateWorksheetPayrollRuns`，并在改金额格子时按公式重算应发实发（与 `updateRecord` 一致）；导入的失效改为在写入事务内、失败即整体失败。涉及多个模块和"三张表写入规则"，需人工确认。
- **处理决定**（用户，2026-10-13）：业务背景——平时调资都在生成报表之前做，正常流程不会触发；风险在生成报表后临时补做调整的情况。因为一旦发生就是静默且不可挽回的，保持 P1。临时要求：**生成报表后，凡做过调资、调整房补、乡镇核对、转退休，推送前必须重新生成报表。** 修复放到修复轮；届时先出方案，经用户确认后再改。
- **状态**：已修复（2026-10-15）。调整及撤销、转退休及撤销、回收站恢复、五险一金回写和工资明细导入均已在写入事务内使旧报表失效；拆分导入按每张表独立完成写入与失效，失效失败则该张表写入回滚。金额调整路径同时沿用现有公式重算应发、扣款与实发。
- **审查版本**：main / `1d1facd`

### R-GZ-20261013-09：「撤销上次写入」按本机整数 id 找行，在另一台机器上可能改到别人

- **类型**：缺陷
- **模块**：B02 三张工资表写入（带留痕写入，与 B14 交界）
- **位置**：`app/src/main/services/loggedFieldUpdates.ts:81`–`:88`（取最近一次未撤销的批次，不分机器）、`:110`–`:120`（按 `record_id` 取行，只比对改过的那几列，相等就写回旧值）；`record_change_logs.record_id` 不随同步映射（见 R-GZ-20261013-05 的证据：`syncEngine.ts:317`）
- **触发条件**：A 机做了调资（或调整房补、乡镇核对）并同步到 B 机，在 B 机点「撤销上次写入」。两台机器同一个人的行 `id` 不同（清空重导、各自导入、同步基线都会造成），而 B 机上恰好以 A 机那个 `id` 存在的行，被改的那几列刚好等于写入后的值。
- **影响**：B 机把另一个人的岗位工资 / 住房补贴 / 其他一改回成 A 机那个人的旧值，提示"已撤销 N 行"，真正该撤销的人没撤。错误随同步扩散回 A 机。调资常常只改一两项，标准金额（岗位工资、乡镇补贴标准）在同一单位里大量重复，"刚好相等"并不罕见。
- **证据**：`operation_batches`、`record_change_logs` 都是同步表（B01 链路），B 机能找到 A 机的批次；撤销的行定位只有 `WHERE id = ?`，没有核对证件号码或 `sync_uid`。反证：行不存在或值不等时会跳过（安全）；同一台机器上撤销是正确的。R-05 已确认"反月结只在月结机做"，但这里是另一个入口，界面上没有类似限制。另外撤销不检查批次 meta 里的 `period`：月结后再撤销，会把已封存月的调整从当前月改回去（相当于一次新的当月更正，记为口径疑问，不单报）。
- **把握程度**：很可能（代码路径确定；实际撞上的概率取决于两机 id 是否错开和金额是否相同，未实测）
- **建议优先级**：P2。会改错人的金额并同步扩散，但需要跨机器撤销这一前提，且撤销者通常会看到结果。
- **如何证明**：在测试中造两行（甲 id=1、乙 id=2，岗位工资相同），对甲写一条 `record_id=2` 的调资日志（模拟另一台机器的 id），调用 `revertLastSalaryBrief`，断言乙的岗位工资被改。
- **修复方向**：撤销时按 `before_values` 里的证件号码（或 `sync_uid`）再核对一次身份，对不上就跳过；或与反月结一样，限定只在写入的那台机器上撤销并给出提示。
- **处理决定**（用户，2026-10-13）：临时要求——「撤销上次写入」只在做那次写入的同一台机器上操作。修复放到修复轮。
- **状态**：待确认
- **修复轮分拣（2026-10-15）**：方案为优先按快照中的 `sync_uid` 定位同一业务记录，不再按本机整数 `id`；旧日志缺少 `sync_uid` 时拒绝自动撤销并提示人工核对。该项涉及两机同步后的三张工资表撤销，属于人工确认范围，本轮记录后跳过。
- **审查版本**：main / `1d1facd`

### R-GZ-20261013-10：工资工作表的「Excel 导入」对话框自 2.4.0 起没有打开入口，手动导入和导入回滚成了死代码

- **类型**：死代码（兼文档不一致）
- **模块**：B02 三张工资表写入
- **位置**：
  - `app/src/renderer/src/App.vue:180`（`importDialogVisible` 只有初值 false）、`:1829`–`:1834`（对话框挂着但无人打开）；打开按钮在 `d349fa5`（2.4.0，2026-07-22）删除
  - `app/src/renderer/src/components/ImportDialog.vue`（整个组件）；报账模块两处同名引用 `@/components/ImportDialog.vue` 指向 `renderer/src/reimbursement/components/`（`app/vite.config.mts` 中 `@` 的别名），不是这一个
  - 仍注册的通道：`app/src/main/ipc/handlers/worksheetDataIpc.ts:167`–`:190`（`import:choose-file` / `preview` / `commit` / `list-batches`）、`app/src/main/ipc/handlers/syncReportsIpc.ts:77`（`import:rollback-batch`）
- **触发条件**：无（已无入口）。
- **影响**：本文件审查计划把 `import:preview` / `import:commit` / `import:rollback-batch` 列为 B02 入口，实际用户无法到达；用户也就没有"回滚导入批次"可用，误导入只能删行或清空本表。若以后有人重新接上这个对话框，下面这些潜伏问题会一起回来：①预览不按只增不改算差异（`excelImport.ts:238`），会提示"更新 N 行"，确认框写"系统将只更新变化字段"，实际提交时这些更新全被过滤（`ImportDialog.vue:96`–`:112`）；②成功提示只显示"导入完成：0 行"，不显示跳过原因（`ImportDialog.vue:113`），违反 Salary Import 4；③手动提交不经期间护栏、不标报表过期（`excelImport.ts:313`）；④回滚不标报表过期。
- **证据**：全仓库搜索 `importDialogVisible`，渲染端只有声明和 `v-model` 两处；`git log -S"importDialogVisible = true"` 指向 `d349fa5`。`commitExcelImport`、`previewExcelFile` 仍被导入监控和初始化在主进程内直接调用，不是死代码；死的是这条 IPC 入口和对话框。
- **把握程度**：确定
- **建议优先级**：P3。不影响现有业务；属清理项。
- **如何证明**：全局搜索 `importDialogVisible.value = true` 无结果；运行程序，工资工作表上找不到"导入"按钮。
- **修复方向**：由用户决定删除（对话框、上述 IPC 通道、preload 方法）还是重新接上；重新接上需先修掉上面四点。删除代码需人工确认，应作为独立任务。
- **处理决定**（用户，2026-10-13）：删除这个没有入口的 Excel 导入对话框及相关代码（IPC 通道、preload 方法等）。放到修复轮作为独立任务；删除前先列出完整清单，经用户确认后再删。
- **状态**：已关闭（2026-10-15）；删除旧工资工作表导入对话框、五个专用 IPC/预加载入口、对应授权策略及无其他调用的选择文件、批次列表和回滚服务代码。导入监控、初始化及内容识别继续使用核心预览/提交函数；报账模块同名导入对话框不受影响。
- **修复轮分拣（2026-10-15）**：删除代码必须人工确认；本轮不删除，记录后跳过。
- **审查版本**：main / `1d1facd`

### R-GZ-20261013-11：期间护栏放行"比三张表当前月更晚"的文件，未月结时会把新人以下月期间插进来

- **类型**：潜在风险
- **模块**：B02 三张工资表写入（期间护栏）
- **位置**：`app/src/main/services/monthly-payroll/payrollPeriod.ts:112`–`:127`（只拦早于表内最新、晚于下一自然月）；`app/src/main/services/monthly-payroll/integratedAutoImportGuard.ts:37`；`app/src/main/services/excelImport.ts:1417`–`:1438`（找已有行只看证件号码+工资批次编码，不看期间）、`:540`–`:543`
- **触发条件**：三张表停在 9 月、尚未月结，一份 10 月的一体化工资明细落进导入目录（例如一体化那边先做了月结，或下载了下月数据）。文件期间 10 月 ≥ 表内 9 月、≤ 下一自然月，护栏放行。
- **影响**：只增不改把已有的人全部跳过，只把 10 月才有的新人以 10 月期间插进来，三张表变成 9 月 + 10 月混月。标过期的是 10 月报表（不存在），9 月报表不受影响。之后生成和月结都会以"三张工资表必须全部为 9 月数据"拒绝，需要人工找出并删掉这几行；删掉后这几个新人要等月结推进后重新导入。不会算错钱。
- **证据**：护栏注释写明上界放到下一自然月是为"月结后中转数据前滚"留口子（`integratedAutoImportGuard.ts:15`–`:16`），即设想的是表已推进到 10 月的情况；表还在 9 月时没有对应判断。反证：生成侧 `assertIntegratedTablePeriodStates`、月结侧 `decideMonthCloseWorksheetState` 都会拒绝混月，所以是"堵住后要人工清理"，不是静默算错。
- **把握程度**：很可能（代码路径确定；实际有多常见未核实）
- **建议优先级**：P3。下游有拦截，影响是返工。
- **如何证明**：调用 `decideIntegratedAutoImport([{ year: 2026, month: 10 }], { year: 2026, month: 9 }, { year: 2026, month: 11 })`，断言返回 `ok`；再在表内放一行 9 月数据、导入一份含新人的 10 月文件，断言表内出现 10 月行。
- **修复方向**：非空表时要求文件期间等于表内当前期间（`resolveCurrentSalaryPeriod()`），只在表为空时放行到下一自然月；改护栏属三张表写入规则改动，需人工确认。
- **处理决定**（用户，2026-10-13）：修复放到修复轮；届时先出方案，经用户确认后再改。
- **状态**：待确认
- **修复轮分拣（2026-10-15）**：会改变三张工资表导入期间护栏，属于人工确认范围；本轮不修改，记录后跳过。
- **审查版本**：main / `1d1facd`

### R-GZ-20261013-12：初始化的"三张表为空"检查与清空之间没有互斥，期间落库的数据会被清掉

- **类型**：潜在风险
- **模块**：B02 初始化工资数据
- **位置**：`app/src/main/services/integratedSalaryInitialization.ts:42`–`:53`（计数检查）、`:69`–`:76`（之后才暂存文件、取快照、做全量备份、清空）、`:94`–`:95`、`:231`（失败时按旧快照还原，并删掉本次清空的回收站快照）；`app/src/main/services/excelImport.ts:251`–`:264`（`importQueue` 只串行 `commitExcelImport`，不包括初始化的检查和清空）；初始化不调用 `markSyncBusy`
- **触发条件**：初始化执行中（全量备份要打包整个数据目录，耗时数秒以上），导入监控恰好入库了一份三张表文件，或自动同步收到了三张表的数据。
- **影响**：
  - 新数据落在"计数检查之后、清空之前"：被清空。若初始化最终成功，这些行只在回收站里，原导入批次仍显示"已导入"，用户不知道被清掉了。若初始化失败，按旧快照还原（不含这些行），再删掉回收站快照（`:231`），这些行就彻底没了，只能从「已导入」目录重新导入或从备份恢复。
  - 新数据落在"清空之后、初始化导入之前"：初始化自己的导入变成只增不改，同一人同批次的行被跳过，结果显示成功。
  - 两种情况都等于"三张表不全为空时初始化没有停下"。
- **证据**：代码路径如上；与 R-GZ-20261013-06（月结与导入无互斥）同类。反证：初始化是首次建账动作，通常在导入目录空闲时进行；时间窗不大；落库数据的源文件仍在「已导入」目录，可补救。未实测。
- **把握程度**：怀疑
- **建议优先级**：P3。概率低、可补救。
- **如何证明**：在测试里让 `createBackup` 等待一个 Promise，期间调用 `commitExcelImport` 向在职工资写一行，放行后断言初始化仍成功且该行不在表中；再让后续导入抛错，断言回收站中也找不到该行。
- **修复方向**：初始化全程标记忙（导入监控和自动同步都检查），并在清空的同一事务里再数一次三张表，不为空就停下。
- **状态**：待确认
- **修复轮分拣（2026-10-15）**：涉及初始化、自动导入和自动同步的互斥，跨越核心业务模块并改变三张表写入时序，属于人工确认范围；本轮不修改，记录后跳过。
- **审查版本**：main / `1d1facd`

### R-GZ-20261013-13："空表全量、非空只增不改"只有纯函数测试，真实导入路径上的过滤和计数失败兜底没有测试

- **类型**：测试缺口
- **模块**：B02 三张工资表写入
- **位置**：`app/tests/unit/integratedSalaryImportMode.test.ts`（只测 `decideIntegratedSalaryImportMode` / `describeAppendOnlyResult`）；被保护的代码 `app/src/main/services/excelImport.ts:540`–`:544`（过滤 update）、`:1279`–`:1295`（计数失败按非空）；`app/scripts/run-local-master-cycle-test.mjs`；AGENTS.md「检查命令」中 `test:local-master-cycle` 一行
- **触发条件**：以后重构导入时，删掉 `:541`–`:543` 的过滤，或把 `:1292` 的兜底改成 `existing = 0`。
- **影响**：AGENTS.md 要求月结、三张表写入相关改动"必须保证 test:local-master-cycle 中「空表全量 / 非空只增不改」断言为绿"，而这条命令只跑纯函数，上面两种改坏都不会让它变红。这是 `docs/known-issues.md`"一体化导出改写已有行，下游覆盖上游"的唯一防线。期间护栏的数据库胶水（`integratedAutoImportGuard.ts`）和换表拦截在真实导入路径上的调用顺序（必须在任何写入之前）同样只有纯函数测试。
- **证据**：在 `app/tests` 中搜索 `commitExcelImport`、`resolveIntegratedSalaryAppendOnly`、`assertIntegratedAutoImportPeriod`、`assertNoRetirementImportConflict`，只有 `integratedSalaryInitializationGuard` 引用 `commitExcelImport`，且是 mock 掉的。
- **把握程度**：确定
- **建议优先级**：P2。现有代码逻辑正确，但被保护的是已发生过的事故类型，且项目文档明确依赖这条测试命令把关；按测试缺口惯例应为 P3，因防线唯一而上调一级，请用户定夺。
- **如何证明**：把 `excelImport.ts:542` 改为直接用 `rawImportPlan`（不过滤），运行 `npm.cmd run test:local-master-cycle`，仍为绿。
- **修复方向**：在 `monthlyPayrollLifecyclePersistence` 的数据库测试环境里补：非空表导入同一人新金额，断言已有行不变、新增人员插入、提示含跳过数；计数查询抛错时同样不改；旧期间文件被护栏拒绝且无写入；换表冲突整份拒绝且拆分的两组都没写。并把这几例纳入 `test:local-master-cycle`。
- **处理决定**（用户，2026-10-13）：同意上调为 P2。补测试放到修复轮。
- **修复记录**（2026-10-15）：新增 `integratedSalaryImportPersistence.test.ts`，通过真实 `commitExcelImport` 路径验证非空表只追加、计数失败仍不覆盖、旧期间拒绝时无写入、换表冲突在建批次前拦截；该文件已纳入 `test:local-master-cycle`。
- **状态**：已修复（待全量验证完成后最终关闭）
- **审查版本**：main / `1d1facd`

### R-GZ-20261013-14：五险一金更新在在职工资为空时按电脑日期写业务月份，不按三张表当前期间

- **类型**：缺陷
- **模块**：B02 三张工资表写入（与 B15 年度调整交界）
- **位置**：`app/src/main/services/annualAdjustmentHelpers.ts:2399`–`:2410`（只查在职工资是否为空）、`:2529`–`:2530`（`业务年度` / `月份` 取 `new Date()`）；调用处 `app/src/main/services/annualAdjustment.ts:169`–`:176`
- **触发条件**：工资表数据源、勾选回写数据库，在职工资为空而退休工资 / 其他工资已有数据，且执行当天的自然月与三张表当前月不同（例如 1 月初做上年 12 月的年度调整）。
- **影响**：在职工资被写成另一个月，三张表混月，生成和月结被拒，需要人工改月份或删行。这条路径也不经过期间护栏和在职 / 退休换表拦截。
- **证据**：Monthly Close 2 要求操作"三张表当前所在月"时用 `resolveCurrentSalaryPeriod()`，不要自己推；这里按电脑日期推。反证：在职工资为空时这条路径才触发，实际多在首次建账时用到；退休 / 其他也为空时不会混月；下游会拒绝混月。
- **把握程度**：很可能（代码路径确定；实际触发频率未核实）
- **建议优先级**：P3。触发面窄，下游有拦截。
- **如何证明**：退休工资放一行 2025 年 12 月数据，把系统时间设在 2026 年 1 月，调用 `seedIntegratedActiveFromSalarySummary`，断言新行月份为 2026-01。
- **修复方向**：种子行期间取 `resolveCurrentSalaryPeriod()`，三张表全空时再退回到自然月或要求用户指定；属三张表写入规则改动，需人工确认。
- **状态**：待确认
- **修复轮分拣**（2026-10-15）：修复会改变三张工资表的写入期间规则，属人工确认范围；本轮记录后跳过。
- **实施确认**（2026-10-15）：用户要求按报告逐项调查、修复、测试和记录，本项按已列方案实施。
- **修复记录**（2026-10-15）：`seedIntegratedActiveFromSalarySummary` 在在职表为空时先通过 `resolveCurrentSalaryPeriod()` 取退休 / 其他工资所在期间；只在三张表全空时回退到自然月，混月或无效期间仍中止。新增 `annualAdjustmentSeedPeriod.test.ts` 3 例覆盖上述分支。
- **状态**：已修复
- **审查版本**：main / `1d1facd`

### 覆盖说明

- **已审查**：`excelImport.ts`（导入、预览、回滚、只增不改、计数兜底、拆分）、`shared/integratedSalaryImportMode.ts`、`integratedAutoImportGuard.ts`、`payrollPeriod.ts`、`retirementImportConflictGuard.ts`、`shared/retirementImportConflict.ts`、`integratedSalaryInitialization.ts`、`excelImportWatcher.ts`（三张表入库段）、`worksheetRecords.ts`、`operationLog.ts`（回收站）、`loggedFieldUpdates.ts`、调资 / 调整房补 / 乡镇核对的写入与撤销段、`activeRetirementTransfer.ts`（写入段）、`annualAdjustmentHelpers.ts`（写在职工资两段）、`invalidateWorksheetPayrollRuns.ts`、推送前检查、`ImportDialog.vue` 及其入口。
- **未审查**：`monthly-payroll/detailImport.ts`（只写社保 / 个税明细表，不写三张表，已核实）；`salaryImportScope.ts`（只记导入范围）；`worksheetInference.ts` 的推断规则（B08）；生成时重算（B11）、工资表模式回写（B10）、一致性审计（B26）、同步接收（B04）、备份恢复（B07）只列入链路表，未展开；渲染端调整面板的交互未看。未运行应用、未接触真实数据。

### 范围外线索（未展开）

- B11：`monthly-payroll/integratedPayroll.ts:365`–`:373` 退休 / 其他工资重算只取同一证件号码 `id` 最大的一行，同一人有两个工资批次时，另一行的实发是否重算、是否计入合计，待核实（怀疑）。
- B04 / B05：回收站恢复按原 `sync_uid` 重新插入已删除的行，对方机器是否接受一个曾被删除的 `sync_uid` 重新出现，未核实。
- B09：后端 `restoreRecycleBinBatch` 不拒绝"转退休"批次，只靠界面把按钮换成「撤销退休」（`SettingsDialog.vue:1566`）；转退休撤销用的 `insertedRetiredIds` 是本机 id，跨机器情况同 -09。
- B26：一致性审计"人事信息回写来源表"会改三张表的姓名 / 单位 / 人员状态，无留痕、无失效（`consistencyAudit.ts:404`–`:410`）。
- B10：工资表模式回写三张表（`integratedPayroll.ts:809`–`:849`）没有逐格留痕。

## B03 历史工资档案（2026-10-13）

审查版本：`main` / `24c45f9`，工作区干净，`app/package.json` 版本 2.6.51。只读审查。
基线：`typecheck` 0 错误；`test` 113 文件 / 882 用例全通过；`test:local-master-cycle` 2 文件 / 20 用例全通过。

### 链路：所有写入 / 删除历史工资档案的路径

两张表：`history_salary_periods`（`UNIQUE(unit_key, year, month)`，`historySalarySchema.ts:19`）、`history_salary_records`（`period_id` 外键 `ON DELETE CASCADE`，无业务唯一键）。两表都登记为 `sync`（`syncTableRegistry.ts:115`–`:116`）。路径相对 `app/src/main`。

| 路径 | 入口 | 写入方式 | 经过的关卡 | 留痕 / 回收站 | 测试 |
|---|---|---|---|---|---|
| 月结结转 | B01：`monthly-payroll:archive-run` → `saveAutomaticMonthCloseHistory`（`services/localSalarySnapshot.ts:161`）→ `savePeriod(..., 'local', true)` | 整月替换：已有期间行就地 UPDATE、删光明细再插入；没有就 INSERT（`services/historySalary.ts:298`–`:387`，一个事务） | 写入门禁 `assertHistoryPeriodWritable`（`:256`，事务外）；本月已有 local 封存时指纹比对、已推进无历史拒绝、已有其他封存拒绝（`localSalarySnapshot.ts:170`–`:211`） | 无逐行快照（属"新建档案"）；归档批次 meta 记 `enabled` | `monthlyPayrollLifecyclePersistence`（结转成功、中断态）；拒绝分支无测试，见 -07 |
| 同步缺少月份（一体化回补） | 历史工资页「同步缺少月份」→ `history-salary:sync-missing` → `syncMissingHistorySalary`（`integration/historySalaryPortal.ts:56`） | 只写本机还没有的月份，`savePeriod(..., 'integrated', false)` | 本机已有的月份跳过（`:58`–`:59`）；门禁；分页不完整整月不写（`:353`–`:366`）；零行不覆盖（`:115`–`:118`） | 无 | 无（只有 `historySalarySnapshot` 测记录构造） |
| 重新同步当前月份 | 历史工资页按钮（确认框）→ `history-salary:resync-period` → `resyncHistorySalaryPeriod`（`:63`） | 整月替换 | 月份须在一体化可同步月份内（`:70`–`:73`）；门禁：local 或封存的月份拒绝 | 无快照（被替换的旧明细直接 DELETE） | 无 |
| 从文件导入历史工资 | 历史工资页按钮 → `history-salary:import-files` → `importHistorySalaryFiles`（`services/historySalaryFileImport.ts:44`） | 按行里的 业务年度 / 月份 分组，**每个月整月替换**（`:128`–`:133`） | 文件须识别为三张工资表之一（`:65`–`:69`）；门禁；不核对单位编码；不核对文件是否覆盖该月全部工资类别 | 无快照 | 无 |
| 清空历史工资 | 历史工资页按钮（确认框写明本地封存月数和"会同步到另一端"）→ `history-salary:clear-all` → `clearAllHistorySalary`（`services/historySalary.ts:194`） | 两表全部 DELETE（不分单位） | 无业务关卡；权限 `payroll.edit` | 操作批次 `history-salary.clear-all` + 两表整表 `clear` 快照，同一事务（`:214`–`:241`）；回收站可见 | 无 |
| 回收站恢复 | 设置 → 数据维护 → 回收站 → `recycle-bin:restore-batch` → `restoreRecycleBinBatch`（`services/operationLog.ts:174`） | 按原 `id`、原 `sync_uid` 重新插入；按表名排序，期间先于明细 | 原 `id` 或唯一键已占用即跳过，不覆盖；不经写入门禁 | 记 `restore` | 无 |
| 反月结 | B01：`cancelMonthlyPayrollMonthClose` → `removeAutomaticMonthCloseHistory`（`localSalarySnapshot.ts:229`） | 删除该月 local 期间及明细（SAVEPOINT） | 仅当批次 meta `enabled` 为真且该月为 local | 无快照（由反月结整体负责） | 只有源码字符串断言（`monthlyPayrollSimpleMonthClose.test.ts:46`） |
| 同步接收 | `sync:run` → `applyIncomingChanges` → `upsertIncomingRow`（`services/sync/syncEngine.ts:284`、`:423`） | 按 `sync_uid` 增 / 改 / 删 | **不经写入门禁**；同一行版本冲突进 `sync_conflicts`；业务唯一键撞车整包回滚（`:335`–`:341`） | — | 属 B04 |
| 全量备份恢复 / 同步基线 | `backup:restore-full`、基线包 | 整库 / 整表 | 属 B07 / B04 | — | 属 B07 / B04 |

其他：门户下载落到「下载待识别」的历史工资文件只提示用户，不自动入库（`portalDownloadClassifier.ts:175`、`IntegratedPortalPage.vue:1494`）；`system:wipe-all` 不碰历史两表（已核对 `worksheetRecords.ts`）。

**出口（只读）**：历史工资页；工资条打印（`monthly-payroll/integratedSalaryPrint.ts`）；在职变动回传对比上月（`monthly-payroll/activeSalaryChangeFile.ts:270`）；退休房补基数取上年 12 月（`housing-subsidy/retireeHousingData.ts:79`，期间存在但没有退休人员时返回空数组而不是 `null`）；绩效工资资格（`performancePayroll.ts`）；临时工社保合计（`temporary-payroll/activeSideTotals.ts:97`）；月结重跑指纹（`localSalarySnapshot.ts:114`）。

### 规则对照

| 规则 | 结论 | 说明 |
|---|---|---|
| Monthly Close 4：已封存期间只读 | 本机遵守；跨机器违反 | 本机三个写入点（月结、回补、文件导入）都只经 `savePeriod`，都过门禁；封存月只有删除类路径（清空全部、反月结）能动，属设计。同步接收不经门禁，两台机器并发改同一月时，封存月会混进另一台写入的明细，见 -17。 |
| Monthly Close 4：local 期间不得被一体化覆盖 | 本机遵守；跨机器违反 | 回补、重新同步、文件导入都传 `'integrated'`，遇 local 被门禁拒绝。跨机器：同一月一台月结、一台回补 / 文件导入时，要么同步整包卡死（-16），要么明细翻倍、local 月混入一体化行（-17）。门禁只有纯函数测试，见 -19。 |
| Monthly Close 5：只有当前期间能更新人事信息；历史流程不得回写 | 遵守 | 历史表的全部读取方（上面"出口"）都没有写 人事信息；工资年报模块已删除（`shared/historySalary.ts:37`）；B01/B02 中写 人事信息 的路径（调资记人员编号等）不读历史表。 |
| Monthly Close 6：工资看期间、人事看最新 | 遵守 | 历史读取都按 `unit_key + year + month` 取期间；绩效工资判断人员去向读 人事信息 当前值（`performancePayroll.ts:234`）；退休房补基数取上年 12 月历史、当前期间用 `resolveCurrentSalaryPeriod()`（`newHousingSubsidy.ts:99`–`:101`）。 |
| 回滚说明：三表破坏性操作走"清空"并带记录 / 回收站 | 遵守（清空全部）；缺口（整月替换） | 清空全部有操作批次和整表快照，同一事务，回收站可恢复。但回补 / 重新同步 / 文件导入替换一个月时，被替换的旧明细直接 DELETE、不留快照，见 -15。 |
| 数据随同步扩散 | 部分违反 | 清空全部会同步到另一台（确认框已写明）；两机同月并发写入的两种后果见 -16、-17。 |

**清空全部的结论**（任务第 4 点）：删掉两张表的全部行（含所有单位、所有本地封存月）；删除前整表快照进 `record_change_logs`，挂在一个操作批次下，与删除同一事务；回收站里显示为原始 kind 文字 `history-salary.clear-all`（`SettingsDialog.vue:974`–`:984` 没有对应中文名，P3 文案，未单报）。同一台机器上恢复是完整的：按原 `id`、原 `sync_uid` 插回，期间先于明细，外键对得上。例外：清空后若又生成了同一月份（例如点了「同步缺少月份」），该月期间撞唯一键被跳过，其明细因外键失败计为"冲突"，恢复结果提示里能看到冲突数；办法是再清空一次后恢复原批次，可补救，所以不单报。跨机器恢复（另一台机器拿到同步过来的批次后恢复，`period_id` 是原机器的整数 id）未核实，记为范围外线索。确认框与实际删除范围的唯一差别：界面按当前单位统计月数（`listHistorySalaryPeriods` 过滤 `unit_key`），删除不分单位；单位设置变更后才有差别，未单报。

### R-GZ-20261013-15：回补、重新同步、文件导入都是"整月替换"，只导入一类工资文件会删掉该月其他类别的历史，且不留快照

- **类型**：缺陷
- **模块**：B03 历史工资档案
- **位置**：
  - `app/src/main/services/historySalaryFileImport.ts:64`–`:124`（每个文件识别为一张表，所有行按月份分组）、`:128`–`:133`（每组调 `savePeriod` 整月替换）
  - `app/src/main/services/historySalary.ts:309`–`:329`（已有期间：UPDATE 期间行后 `DELETE FROM history_salary_records WHERE period_id = ?`，再插入本次记录；无快照）
  - `app/src/renderer/src/components/HistorySalaryPage.vue:229`–`:243`（成功提示"已从文件导入 N 个月、X 条"，不提示替换了什么）
- **触发条件**：某月（一体化回补的月份，即 2026-08 改造前的月份）已有历史，例如 2025 年 12 月已回补了在职和退休。用户分两次从文件导入：先选在职工资导出文件，再选退休工资导出文件；或者只为补一个类别而导入一个文件。
- **影响**：每次导入都把该月整月替换成"这次选中的文件里的行"。第二次导入退休文件后，该月在职明细被删；只导入一个类别时，其他类别被删。被删的明细没有操作记录、不进回收站，界面也不提示。下游后果举例：退休房补的基数取上年 12 月历史（`newHousingSubsidy.ts:100`–`:101`），该月若只剩在职人员，`loadRetireeHistoryRows` 返回空数组而不是 `null`，不会触发"请先回补"的提示，所有退休人员都变成"没有上年基数"；工资条打印、在职变动对比同理缺人。重新同步当前月份对"门户只返回了部分类别"的情况有同样效果（门户返回零行的类别直接跳过，`historySalaryPortal.ts:103`）。
- **证据**：代码路径如上，`savePeriod` 不区分类别，替换的是整月。反证：①在同一个对话框里同时选中全部类别的文件（`multiSelections`）不会丢；②被删的数据若仍在一体化，可用「重新同步当前月份」或一次选齐文件重新导入补回，所以是"可恢复的静默丢失"；③门禁会挡住 local / 封存月，只影响一体化来源的月份；④在 `app/tests` 中没有任何测试调用 `importHistorySalaryFiles` 或 `savePeriod`。
- **把握程度**：确定（代码路径）；"分两次导入"是推断，属自然操作（一体化按工资类别分别导出）。
- **建议优先级**：P1（用户 2026-10-13 上调，原审查建议 P2）。理由：回补和导入时在职、退休是分开的两个文件，正常操作就会触发，退休房补的上年 12 月基数会静默缺失。
- **业务背景**（用户，2026-10-13）：回补或导入历史时，在职和退休是**分开的两个文件**。所以"分两次导入、第二次把第一次的类别删掉"属于正常操作顺序，不是少见的误操作。
- **补充证据**（用户，2026-10-13）：检查了 2025 年 12 月的历史工资，在职和退休人员都在，未发现数据缺失。12 月历史的来源（月结封存还是回补导入）未确认，所以这次检查既不能证明问题存在，也不能排除。
- **处理要求**（用户，2026-10-13）：修复轮第一步须先写测试证明该问题能被触发（见下方"如何证明"）；证明不了则降级或改为误报。在此之前的临时要求：**每次导入历史后，检查该月在职和退休人员是否都在。**
- **如何证明**：在数据库测试里先 `savePeriod(u, {2025,12}, [在职 1 行, 退休 1 行], ..., 'integrated')`，再 `savePeriod(u, {2025,12}, [退休 1 行], ..., 'integrated')`，断言该月只剩 1 行且 `record_change_logs` 无快照；或手动：分两次从文件导入同月的在职和退休导出文件，看历史工资页该月只剩后一类。
- **修复方向**：文件导入按"月份 × 工资类别"替换，只动本次文件涉及的类别；或替换前把旧明细记进操作批次快照，并在提示里写明替换了哪几个月、删了多少行。改写入方式需人工确认。
- **状态**：待确认
- **修复轮分拣**（2026-10-15）：本项需选定历史工资按类别合并或整月替换的业务口径，且改变历史工资写入规则；本轮记录后跳过。
- **反证结果**（2026-10-15）：在隔离 SQLite 中先写同月在职＋退休，再只写退休，修复前数据库确实只剩退休，问题成立。
- **修复记录**（2026-10-15）：`savePeriod` 支持按 `salary_type_id` 局部替换并重算期间总行数、有效行数、工资类别和字段配置。文件导入只替换本次文件的工资类型；门户同步显式替换它已查询的全部工资类型。新增文件导入调用测试，并将数据库反证改为防回归断言。
- **状态**：已修复
- **审查版本**：main / `24c45f9`

### R-GZ-20261013-16：两台机器各自为同一月新建历史期间后同步，整包回滚且每次重试都失败，提示的出路不存在

- **类型**：缺陷
- **模块**：B03 历史工资档案（与 B04 同步引擎交界）
- **位置**：
  - `app/src/main/db/historySalarySchema.ts:19`（`UNIQUE(unit_key, year, month)`）
  - `app/src/main/services/sync/syncEngine.ts:327`–`:341`（新增撞业务唯一键即抛错）、`:435`、`:524`–`:527`（整包回滚）、`:1378`–`:1383`（包留在目录里，每次同步重试）
  - `app/src/shared/sync/uniqueCollision.ts:34`–`:41`、`:60`（`history_salary_periods` 没有专门提示，落到通用的"请先在本机撤销或删除其中一条"）
  - `app/src/main/ipc/handlers/historySalaryIpc.ts:16`–`:23`（历史工资没有按月删除的入口，只有清空全部）
- **触发条件**：两台机器同步之前，各自为同一个月新建了期间行（不是更新同一行），例如：
  - A 机月结 9 月（新建 local 封存期间）；同步前，B 机点「同步缺少月份」，一体化已审核 9 月，B 新建 integrated 9 月；
  - 或两台机器各自从文件导入 / 回补了同一个本机还没有的月份。

  任一端已有该月、另一端是 UPDATE 同一行时不会触发（那是 -17 的情形）。
- **影响**：A 的包在 B 上、B 的包在 A 上都撞 `history_salary_periods` 的唯一键，**整包回滚**：同包里的其他变更（如三张表推进到下月、`monthly_payroll_runs` 的月结标记、调资）也一条都进不来。每次「同步数据」都重试、都失败。用户看到的是"同步导入中止：对方的 history_salary_periods 记录与本机已有记录撞了同一个业务键（unit_key=…，year=2026，month=9）……请先在本机撤销或删除其中一条，再重新同步"，但：
  - 没有按月删除历史的入口；
  - 能删掉该月的只有「清空历史工资」（删所有月份，并会同步到另一端删掉对方的封存档案，确认框也这么写），或在 A 机反月结（会连带撤销归档、推进）。

  两条都是破坏性的大动作，且旧包是否会在之后被"作废"从而不再重试，本次未核实（属 B04）。
- **证据**：B01 范围外线索第 2 条，本次核实：`upsertIncomingRow` 只按 `sync_uid` 找已有行，不按业务键合并；`history_salary_records` 没有业务唯一键，所以撞车只发生在期间表，但足以让整包回滚。触发需要的 `syncMissingHistorySalary` 会把"一体化已审核、本机还没有"的所有月份都写进来，包括刚审核的当月。反证：①只要两台机器在各自写之前先同步一次就不会撞；②若只有一台机器能登录门户，回补只在那一台做，但文件导入和月结两台都能做；③撞车回滚本身是对的（防止两条档案并存），问题在于没有可用的出路。未实测。
- **把握程度**：确定（撞车与整包回滚的代码路径）；"提示的出路不存在"确定；之后能否靠作废旧包自动恢复，无法确认。
- **建议优先级**：P2。不丢数据，但会让同步整体停摆，而解开它的唯一软件内办法是破坏性的。
- **业务背景**（用户，2026-10-13）：历史工资的写入操作（月结、同步缺少月份、重新同步当前月份、从文件导入历史工资）**两台机器都会做**。因此不能靠"只在一台机器上写"来规避，触发条件在日常使用中可能出现；修复时不能只给其中一台加防护。
- **如何证明**：在 `syncKernel` 的两库测试环境里：A 库 `savePeriod(u, {2026,9}, ..., 'local', true)`，B 库 `savePeriod(u, {2026,9}, ..., 'integrated')`，各自产生增量包后互相导入，断言两边都抛出唯一键错误且同包内其他表变更未落库。
- **修复方向**：需要业务决定：一种做法是给历史期间提供按月删除（带快照、能同步）并在撞车提示里指向它；另一种是同步接收时对历史期间按业务键处理（例如 local 优先、integrated 让位）。都涉及 `syncEngine.ts` 或历史档案规则，需人工确认。
- **状态**：待确认
- **修复轮复查**（2026-10-15）：确认不能只把期间行按业务键合并；明细包通过对方 `sync_uid` 引用期间，需同时设计父子身份重映射和 local / integrated / local-local 优先级。仅消除唯一键报错会造成静默丢档或明细挂错月份，所以本项记录为待确定“整月冲突策略”，不做半套修复。
- **审查版本**：main / `24c45f9`

### R-GZ-20261013-17：两台机器并发改写同一月（一台月结、一台重新同步或文件导入），同步后该月明细两份并存，本地封存月混入一体化行

- **类型**：缺陷
- **模块**：B03 历史工资档案（与 B04 同步引擎交界）
- **位置**：
  - `app/src/main/services/historySalary.ts:309`–`:329`、`:359`–`:382`（已有期间：UPDATE 同一期间行，删光旧明细，插入新明细，新明细是新的 `sync_uid`）
  - `app/src/main/services/sync/syncEngine.ts:462`–`:495`（同一行版本冲突只把那一行放进 `sync_conflicts`）、`:505`–`:510`（对方新插入的明细本机没有版本记录，直接插入）；`app/src/shared/sync/changeLog.ts:133`–`:139`
  - 写入门禁只查本机（`historySalary.ts:256`–`:286`），同步接收不经门禁
- **触发条件**：某月已经在两台机器上同步一致（例如之前回补过的 integrated 9 月，或先前同步过来的期间行）。同步前：A 机月结 9 月（`savePeriod(..., 'local', true)`，就地改成 local 封存），B 机对 9 月点「重新同步当前月份」或从文件导入（B 本机看到的是未封存的 integrated，门禁放行）。然后同步。
- **影响**：期间行两边都改了，进 `sync_conflicts` 等人处理；旧明细两边都删了，删除冲突无害；**但两边新插入的明细 `sync_uid` 各不相同，没有冲突，全部落库**。同步后两台机器的 9 月都同时挂着 A 的本地明细和 B 的一体化明细，每人两行。
  - A 的 9 月是 local 封存月，却混进了一体化数据，违反 Monthly Close 4，也不再满足"封存只读"的含义；
  - 在职变动回传（拿上月封存比）、退休房补、工资条打印、临时工合计读这个月都会看到重复人员；
  - A 下次重跑月结的指纹比对会读到混入的行（`localSalarySnapshot.ts:114`–`:136`），9 月若需重跑会被拒；
  - 用户处理 `sync_conflicts` 只能选期间行用哪一边，明细的重复不会消失。只能清空全部或从备份恢复。
- **证据**：代码路径如上；`detectConflict` 对"本机没有该 `sync_uid`"直接判为不冲突，明细表没有业务唯一键兜底。反证：①需要用户在两台机器上对同一个月分别操作且中间不同步；②本次未在两库环境实测，同步采集端如何记录删除版本属 B05，推断依据是 `applyIncomingChanges` 的通用逻辑；③若 B 用的是「同步缺少月份」（只写本机没有的月份），不会走到这里。
- **把握程度**：很可能（代码路径推理，未实测）
- **建议优先级**：P2。会让本地封存档案混入外部数据且同步扩散，但触发需要两机交叉操作同一月，较少见。
- **业务背景**（用户，2026-10-13）：历史工资的写入操作（月结、同步缺少月份、重新同步当前月份、从文件导入历史工资）**两台机器都会做**。"两机交叉操作同一月"的前提在实际使用中成立，不能靠操作约定规避；修复时不能只给其中一台加防护。
- **如何证明**：两库测试：两边先有同一 integrated 9 月（同一 `sync_uid`，各 2 行）；A 调 `savePeriod(..., 'local', true)` 写 2 行，B 调 `savePeriod(..., 'integrated')` 写 2 行；互导增量包；断言两边 9 月明细都是 4 行、`sync_conflicts` 只有期间行一条。
- **修复方向**：历史期间应作为整体同步（明细随期间版本走），或在同步接收时对 local / 封存期间执行与本机相同的门禁；属 `syncEngine.ts` / 同步表处理方式变更，需人工确认。
- **状态**：待确认
- **修复轮复查**（2026-10-15）：与 -16 是同一个整月父子同步问题。在没有选定期间整体版本、冲突优先级和两端收敛规则前，单独拦截新明细会让两机永久不一致，直接接收则会破坏封存。本项已记录，等同 -16 的整体策略一并处理。
- **审查版本**：main / `24c45f9`

### R-GZ-20261013-18：文件导入多个月时遇到已月结的月份会中途报错、留下一半；"请在历史工资页删除该月快照"指向不存在的入口

- **类型**：缺陷
- **模块**：B03 历史工资档案
- **位置**：
  - `app/src/main/services/historySalary.ts:283`–`:285`（"如确需改用一体化数据，请先在历史工资页删除该月快照"）；`app/src/renderer/src/components/HistorySalaryPage.vue:351`–`:364`（页面只有清空全部、重新同步、文件导入、同步缺少月份）
  - `app/src/main/services/historySalaryFileImport.ts:128`–`:133`（逐月 `savePeriod`，每月各自一个事务；某月被门禁拒绝即抛错，前面的月份已写入，后面的不再处理）；`HistorySalaryPage.vue:238`–`:239`（失败只显示错误，不刷新、不说已写入哪些月）
- **触发条件**：①对 local 未封存的旧月份（2026-09-06 前手动"月结快照"留下的，若还有）点「重新同步当前月份」或文件导入；②同一次文件导入含多个月，其中一个是已月结（local 封存）月，例如一体化导出的全年明细含已月结的 8、9 月。
- **影响**：①门禁先判封存（`shared/historySalary.ts:23`），月结写的 local 都是封存的，所以现役数据上用户看到的是"已封存，不能再写入；如需更正请在当月做补发/补扣"，这句是对的；"请先在历史工资页删除该月快照"只在 local 未封存的旧数据上出现，指向一个不存在的按钮，唯一能删的是清空全部（会连其他本地封存月一起删并同步到另一台）。②文件导入报错后，行顺序在前的月份已被整月替换（且按 -15 无快照），在后的月份没导入；界面只弹错误，用户不知道部分成功，重试会再次在同一月报错。
- **证据**：全仓库 IPC 与页面中没有按月删除历史的入口（与 R-GZ-20261013-03 同源）；`importHistorySalaryFiles` 没有在写入前对所有月份预检门禁。反证：门禁本身正确，拒绝是对的；部分写入的月份都是一体化来源月份，能重新取回。
- **把握程度**：确定
- **建议优先级**：P3。不丢本地主本，是提示不实和半成品导入，有替代办法（导入前先剔除已月结月份的行）。
- **如何证明**：从文件导入一份含 2026-07（integrated）和 2026-08（local 封存）两个月、且 7 月行在前的文件，断言 7 月已被替换、8 月报错、界面没有刷新 7 月。
- **修复方向**：写入前对所有月份先过一遍门禁，有被拒的月份就整体不写并列出月份（或跳过这些月并在结果里说明）；提示文字改成实际可行的做法。与 R-GZ-20261013-03 的"按月删除"一并由用户决定。
- **状态**：待确认
- **修复记录**（2026-10-15）：文件读取完成后、任何月份写入前，先对本次全部月份执行历史写入门禁；任一月份被拒绝时整批零写入。同时删除了“去历史工资页删除该月快照”这个不存在的指引，改为先备份并走专项数据修复。新增预检失败时 `savePeriod` 调用数为 0 的回归。
- **状态**：已修复
- **审查版本**：main / `24c45f9`

### R-GZ-20261013-19：历史档案写入门禁只有纯函数测试，回补、重新同步、文件导入、清空与恢复的真实路径都没有测试

- **类型**：测试缺口
- **模块**：B03 历史工资档案
- **位置**：`app/tests/unit/localSalarySnapshotMapping.test.ts:100`–`:120`（只测 `historyPeriodWriteRejection`）；被保护的代码 `app/src/main/services/historySalary.ts:256`–`:297`（`assertHistoryPeriodWritable` 及其在 `savePeriod` 中的调用）、`app/src/main/integration/historySalaryPortal.ts:123`、`app/src/main/services/historySalaryFileImport.ts:130`、`app/src/main/services/historySalary.ts:194`
- **触发条件**：以后重构 `savePeriod`（例如把门禁挪进调用方、或给某个调用方加"强制覆盖"参数），或新增一个写历史的调用方而不经 `savePeriod`。
- **影响**：`docs/known-issues.md`"一次『重新同步本月』会覆盖本地主本"写明"这条的回归测试不得删除"，但现有测试只证明判定函数正确，不证明真实写入路径调用了它。上面任何一种改动都不会让 `test` 或 `test:local-master-cycle` 变红。清空全部的快照、回收站恢复两表顺序与外键，也没有测试。
- **证据**：在 `app/tests` 中搜索 `savePeriod`、`importHistorySalaryFiles`、`syncMissingHistorySalary`、`resyncHistorySalaryPeriod`、`clearAllHistorySalary`，均无命中；涉及 `historySalary` 服务的两个测试（`integratedSalaryPrint`、`temporaryPayrollStore`）都把它 mock 掉了。
- **把握程度**：确定
- **建议优先级**：P3。现有代码逻辑正确，缺的是防回归；若用户认为与 R-GZ-20261013-13 同理（守的是已发生过的事故类型），可上调到 P2。
- **如何证明**：把 `historySalary.ts:297` 的 `await assertHistoryPeriodWritable(...)` 注释掉，运行 `npm.cmd run test` 与 `npm.cmd run test:local-master-cycle`，仍全部通过。
- **修复方向**：在 `monthlyPayrollLifecyclePersistence` 的数据库测试环境里补：local 封存月被 `savePeriod(..., 'integrated')` 拒绝且明细不变；封存月被 `'local'` 再写也拒绝；文件导入含封存月时的结果；清空全部后回收站恢复，两表行数、`sync_uid` 与外键一致。并纳入 `test:local-master-cycle`。
- **修复记录**（2026-10-15）：已在 `monthlyPayrollLifecyclePersistence.test.ts` 补充真实 `savePeriod` 路径的两条核心门禁回归：本地快照月禁止一体化覆盖，封存月禁止任何来源再写，并验证拒绝后旧明细不变。文件导入、清空与恢复路径尚未补齐。
- **补充修复记录**（2026-10-15）：文件导入已覆盖全月份预检与分类替换调用；新增真实 `clearAllHistorySalary` → `restoreRecycleBinBatch` 持久化测试，验证期间和明细全部恢复、`sync_uid` 不变且 `period_id` 外键仍指向原期间。门户回补 / 重新同步共用已验证的 `savePeriod` 门禁。
- **状态**：已修复
- **审查版本**：main / `24c45f9`

### 覆盖说明

- **已审查**：`main/services/historySalary.ts`（全文）、`historySalaryFileImport.ts`（全文）、`historySalarySnapshot.ts`（全文）、`main/integration/historySalaryPortal.ts`（全文，门户接口字段解析只看了是否会写不完整数据）、`main/db/historySalarySchema.ts`、`main/ipc/handlers/historySalaryIpc.ts`、`ipcChannelPolicies.ts` 中历史通道的权限、`shared/historySalary.ts`、`HistorySalaryPage.vue`（按钮与四个动作的确认 / 提示段）、`localSalarySnapshot.ts`（结转与反月结删除段）、`operationLog.ts`（回收站恢复）、`SettingsDialog.vue`（回收站段）、`syncEngine.ts`（接收、撞车、冲突与包重试段）、`uniqueCollision.ts`、`changeLog.ts:133`；历史表的全部读取方只看了是否写 人事信息 和是否按期间读取。
- **未审查**：同步采集端如何记录删除与新增的版本（B05）；同步包失败后旧包是否会被作废（B04）；全量备份恢复与同步基线对历史表的处理（B07 / B04）；`HistorySalaryPage.vue` 的查询、分页、字段显示段；工资条打印、绩效、临时工合计对重复行的具体表现。未运行应用、未接触真实数据、未做两库实测。

### 范围外线索（未展开）

- B04 / B09：清空全部的回收站批次会随同步出现在另一台机器上；在另一台恢复时，`history_salary_records.period_id` 用的是原机器的整数 id，若与本机后来新建的期间 id 相同，明细会挂到别的月份上（怀疑，未核实）。
- B04：一个同步包因撞车失败、留在目录里重试时，对方后续的包是否照常被应用（导致本机收到"后面的变更"却缺"前面的变更"），未核实。
- B04 / B05：清空全部的快照把每行约 7 KB 的 `raw_json` 整表写进 `record_change_logs`，而该表参与同步；历史月数多时同步包体积会很大（未量化）。
- B05：`retireeHousingData.ts:87` 查期间失败时 `.catch(() => [])` 当作"该月不存在"，与"查询出错"无法区分（轻微）。

---

## B04 两机同步 A：同步引擎与同步包（2026-10-13）

审查版本：`main` / `9ea294e`，工作区干净，`app/package.json` 版本 2.6.51。只读审查。
基线：`typecheck` 0 错误；`test` 113 文件 / 882 用例全通过；`test:unified-sync-capture`（Electron 两库回归）通过。

### 链路

路径相对 `app/src/main/services/sync`，另注明的除外。

1. **导出（发送端）**：`sync:run` → `runUnifiedSync` → `performUnifiedSync` 后半段（`syncEngine.ts:1386`–`:1402`）。
   - 先 `activateUnifiedSyncCapture`：补 `sync_uid`、按当前列重建采集触发器（`syncCapture.ts:264`）。
   - `collectIncrementalPayload`（`syncEngine.ts:854`，一个事务）：取本机 `sync_change_log` 中序号大于对端确认游标的全部行（该行有未处理冲突的除外，`:872`–`:878`）。从未导出过的按行合并、读当前整行组装，**组装结果冻结写回 `payload_json`**（`:928`–`:930`）；导出过的直接原样使用冻结内容（`:891`–`:898`）；被合并掉 / 表已不可同步 / 行已不存在的序号记作废。写入：`sync_change_log.payload_json`、`voided`。失败：事务回滚。
   - 只要还有未确认的变更，每轮都写一个新包（`:843`），内容是全部未确认变更：AES-256-GCM 加密后放进 zip（`syncPackageFile.ts:173`），先写 `.tmp` 再改名（`syncEngine.ts:725`）。写入：摆渡目录 `数据包-日期-时间.zip`。
2. **传输**：程序只读写摆渡目录，不管传输。自动同步默认 20 分钟一轮（`autoSync.ts:24`）。
3. **接收校验**（`syncEngine.ts:1309`–`:1335`、`syncPackageFile.ts:205`、`shared/sync/protocol.ts:210`）：按文件名排序逐个处理；超过 512 MB 抛错（在单包 try 之外，见 -25）；首次同步包跳过；依次比对协议版本 → `appVersion`（精确字符串）→ `schemaVersion` → 配对编号 → 回环 / 目标节点；再校验载荷哈希、解密。回环、目标不是本机的包原样留给对端；其余拒收的包、发送节点不是已配对对端的包，移入「已拒收」子目录（`syncEngine.ts:963`）。
4. **应用**（`applyIncomingChanges`，`syncEngine.ts:423`，整包一个事务）：关采集 → 记对方作废的序号 → 按序号排序、缺失的父记录提前（`:533`）→ 逐条：已收过的跳过；表未登记抛错；内容哈希不符抛错；按 `sync_record_revisions` 判冲突（`:462`–`:496`）；删除，或 upsert（声明的外键按 `sync_uid` 换成本机 id，找不到抛错 `:274`；本机没有的列静默丢弃 `:256`–`:258`；业务唯一键撞车抛错 `:335`–`:341`）；写版本号与"已收"记录 → 工资报表失效标记（`syncSalaryInvalidation.ts`）→ 开采集 → COMMIT。成功后在事务外更新对端确认游标、删包（崩溃后重放会按 changeId 跳过）。
5. **冲突处理**：对方变更的基准版本 ≠ 本机版本（含本机已删除的行）即进 `sync_conflicts`，计为"已收"，游标照常前进；冲突未处理前本机对该行的改动不发出。`sync:resolve-conflict` 逐条处理（`:1577`）：「采用对端」写入对方内容并补做报表失效；「保留本机」作废本机对该行的旧变更，以当前内容另记一条变更发给对端，本机已无该行时发删除。界面没有批量处理。
6. **失败回滚**：整包 ROLLBACK、采集开关复位，不留半套数据；包留在目录，下轮自动重试；游标不前进，发送端下一个包仍包含这些变更。没有作废单个包或单条变更的入口；唯一出路是「重建首次同步」（两端清空同步台账，接收端业务表被基线整表覆盖，覆盖前自动备份）。
7. **首次同步 / 基线**：`assertInitialOffer` 精确比对三项版本（`:1011`）；导入前先检查全部分块的表和列，缺表缺列整体拒绝（`:1235`–`:1253`）；之后逐块一个事务，第一块先清空全部同步表。中断后标"失败"，需选原包续导（中断期间业务表是半套的；首次同步流程属 B05，未展开）。

**出口**：同步窗口的结果与警告（`UnifiedSyncDialog.vue:406`–`:415`）、自动同步通知（只带前 5 条警告）、冲突列表、`sync_runs`。

### 规则对照

| 规则 | 结论 | 说明 |
|---|---|---|
| Unified Sync 1：新业务表默认参与同步 | 遵守 | 未登记的表启动时严格校验、直接拦停（`main.ts:578`、`syncRegistryStore.ts:148`–`:151`）；工作表业务表按元数据默认 `sync`。启动后才懒建的表要到下次启动才被校验（现有懒建表都已登记，未单报）。 |
| 2：`sync_uid`、触发器、基线、增量、冲突；外键按 `sync_uid` | 部分违反 | 引擎对所有 `sync` 表统一处理。已核对全部声明的 `REFERENCES`，均为 sync→sync，都按 `sync_uid` 映射。没有声明为外键、却存本机整数 id 并原样过机器的：`invoice.dup_warning_id`（-24）、`operation_batches.meta_json` 中的退休行 id（-22）、`record_change_logs.record_id` / `before_values`（-05、-09 已报；回收站恢复见 -21）。`mobile_invoice_captures.local_invoice_id` 已登记为本机列，正确。harness 覆盖通用表、历史表、发票、差旅的基线和增量增删改。 |
| 3：已同步表新增列自动同步 | 违反 | 随程序升级加的列：两端版本一致后成立。用户在「字段结构」里加的列只在一台存在，对方增量接收时静默丢弃，见 -23。 |
| 4：例外登记为 `local` / `derived` 并写明理由 | 遵守 | 全部例外都有 `note`；`syncTableRegistry.test` 有断言。 |
| 5：版本一致才交换；缺表缺列不得静默跳过 | 部分违反 | 版本：协议、`appVersion`、`schemaVersion` 都精确比对，拒收并移入「已拒收」；发送端的未确认变更在升级后会重发，不丢。缺表：接收端抛错，不静默（但会卡住，见 -20）。缺列：基线检查并拒绝；增量不检查、静默丢弃，见 -23。 |
| Clean-Build 1：构建开关不得影响数据结构 | 遵守 | `__*_MODULE_ENABLED__` / `__*_AUTOMATION_ENABLED__` 在主进程只用于拒绝 IPC 和注册入口（`ipcSecurity.ts:36`–`:37`、`main.ts:614`）；报账迁移与种子在开关判断之前无条件执行（`reimbursement/register.ts:50`–`:53`）；同步登记与引擎不读开关。 |
| Clean-Build 6：版本单调且两端一致 | 一致性遵守；单调性无法确认 | 引擎只做精确相等比较，"单调递增"靠发布流程（`npm version`），代码不检查。 |

### 重点检查结论

- **失败包会不会卡住后续包**：会。发送端每个包都是"全部未确认变更"的超集，一条失败，后续每个包都在同一条上整包回滚；不会出现"后面的变更进来、前面的缺着"（B03 线索关闭）。失败包会自动重试，但不能作废；在发送端撤销也解不开，见 -20。
- **事务与回滚**：增量整包一个事务，失败完整回滚；游标更新和删包在事务外，崩溃后重放按 changeId 幂等跳过。曾怀疑同一连接上的其他写入会在同步事务打开期间混进来并被关掉采集：已排除——数据库调用是同步执行，`await` 只让出微任务，IPC 等宏任务插不进来；显式事务另有全局排队（`db/connection.ts:167`–`:213`）。
- **未登记分类的表**：启动严格校验能拦住（见规则 1）；`deprecated` 的表不进同步，与"删功能留表"口径一致。
- **整数 id 过机器**：见规则 2；新发现 -22（撤销退休，删除）、-24（发票提示编号），回收站恢复见 -21。
- **清空 / 回收站恢复**：清空本身正常同步（删除 + 快照），但包体积大、且没有体积控制（-25）；恢复后在对方机器上每行一个冲突（-21）。
- **版本不一致的提示**：拒收的包移入「已拒收」，警告形如"应用版本不一致（对端 x，本机 y），请先将两端升级到同一版本再同步。，已移入「已拒收」"，两个版本号都给出，能看出该升级哪一台；升级后对方的未确认变更会自动重发，「已拒收」里的旧包不必处理。判断为清楚，不单报。小瑕疵：带"对端较新 / 较旧"的那句结构版本提示，因为先比 `appVersion`，实际不会出现。

### R-GZ-20261013-20：一条变更应用失败会让该方向此后所有同步包都失败，没有作废出口；在发送端撤销也解不开

- **类型**：缺陷
- **模块**：B04 同步引擎
- **位置**：
  - `app/src/main/services/sync/syncEngine.ts:435`–`:528`（整包一个事务，任一条抛错整包回滚）、`:1378`–`:1383`（失败只记警告，包留在目录）
  - `:860`–`:898`、`:928`–`:930`（发送端取"序号大于对端游标"的全部变更；导出过一次的变更冻结在 `payload_json`，此后每个包原样重放，不参与合并，`:887`）
  - `:843`（只要还有未确认的变更，每轮都生成一个新包）
  - `app/src/shared/sync/uniqueCollision.ts:34`–`:41`、`:60`–`:65`（提示"撤销其中一个批次 / 删掉重复的那一条 / 在本机撤销或删除其中一条……这个包会自动重试"）
- **触发条件**：对方包里任何一条变更在本机应用时抛错。已知会抛错的：业务唯一键撞车（`reimbursement_source_item` 的 (source_type, source_id)、报账批次号、银行账号、`history_salary_periods` 的 (unit_key, year, month)——后者即 -16）；外键父记录在本机不存在（"找不到关联记录"，例如本机删了父记录、对方同时新增了子记录）；其他约束错误。
- **影响**：
  1. 该方向（对方→本机）的同步全部停摆，直到本机把撞车的那条删掉。对方之后做的工资调整、月结标记、报账等一条也过不来。
  2. 停摆期间发送端每轮（默认 20 分钟）再写一个包含全部积压的新包，接收端每轮全部读一遍、整包回滚一遍（体积问题见 -25）。
  3. 撞车提示让人"撤销其中一个"，但如果在**发送端**撤销（删掉自己那条），发送端的新增已经冻结，下一个包仍先重放这条新增、再重放删除，接收端照样在新增这一步撞车；只有在**接收端**删掉本机那条才解得开。提示没有说要在哪台电脑上做。
  4. 没有"作废这个包 / 跳过这一条"的入口；唯一的软件内办法是「重建首次同步」：接收端业务表被基线整表覆盖，接收端尚未发出的修改全部丢失（有自动备份）。
- **证据**：代码路径如上。撞车和外键缺失不是"冲突"，不进冲突列表，用户在冲突界面没有可处理的条目。反证：①整包回滚本身正确，不留半套数据；②`resolveUnifiedSyncConflict` 会作废发送端对同一行的旧变更（`:1604`–`:1610`），但只用于冲突，不适用于撞车；③按提示在接收端删掉本机那条后，下一轮可以通过；④harness 和单元测试中没有"包失败后重试 / 撞车"的用例，`uniqueCollision` 只测了报错文字解析。未做两库实测。
- **把握程度**：确定（代码路径）
- **建议优先级**：P2。不丢数据，但一条撞车就能让单向同步长期停摆，两条最自然的出路（在发送端撤销、重建首次同步）一条无效、一条代价很大。-16 是它的一个触发点。
- **如何证明**：harness 中两端各插一条相同 `payee_account` 的 `bank_account`，A 同步 → B 同步，断言失败包 1 且 A 之后的其他改动到不了 B；在 A 删掉那条、A 同步、B 同步，断言仍然失败；在 B 删掉本机那条后，断言恢复。
- **修复方向**：撞车提示写明"在弹出这条提示的这台电脑上处理"；进一步给单条失败的变更提供"作废 / 转入冲突列表"的出口，而不是整包无限重试。涉及 `syncEngine.ts`，需人工确认。
- **状态**：待确认
- **修复轮复查**（2026-10-15）：现有 `voidedSequences` 只表示发送端事务回滚 / 变更合并后的序号空洞；把接收失败变更直接标成作废会静默丢数据。需在“人工放弃并留审计”与“将已知撞车转为可解决冲突”之间确定口径；本项记录后继续，不以静默作废作为修复。
- **审查版本**：main / `9ea294e`

### R-GZ-20261013-21：回收站恢复在两台机器之间不成立：在原机恢复，对方每行生成一个冲突；在对方机恢复，按原机的整数 id 对行

- **类型**：缺陷
- **模块**：B04 同步引擎（与 B09 回收站交界）
- **位置**：
  - `app/src/main/services/operationLog.ts:287`–`:319`（按快照原样插回，含原 `id`、原 `sync_uid`；原 `id` 已被占用即记"冲突"跳过）
  - `app/src/main/services/sync/syncCapture.ts:172`–`:174`、`:185`–`:189`（插入触发器沿用原 `sync_uid`，本机版本号重置为 1，记一条基准版本 0 的 `insert`）
  - `app/src/shared/sync/changeLog.ts:133`–`:139`、`app/src/main/services/sync/syncEngine.ts:462`–`:496`（对方有该 `sync_uid` 的版本记录——包括已删除的——且基准版本不等，即判冲突）
  - `app/src/main/services/sync/syncEngine.ts:1636`–`:1699`（「保留本机」在本机已无该行时发出删除）；`app/src/renderer/src/components/UnifiedSyncDialog.vue:156`–`:176`（冲突逐条点、逐条确认，无批量）
  - `app/scripts/unified-sync-capture-harness.ts:675`（测试注释："删了再插同一个 sync_uid 会被对方当冲突"）
- **触发条件**：A 机清空本表 / 清空历史工资 / 删除记录并已同步到 B，之后在 A 的回收站恢复该批次。或者 B 在回收站里看到 A 同步过来的批次（`operation_batches`、`record_change_logs` 都同步）并在 B 上恢复。
- **影响**：
  - **在 A 恢复**：A 上恢复完整；B 收到的每一行都是"本机已删、对方插回同一个 `sync_uid`"，全部进冲突列表，一行也不落到 B。清空一张几百上千行的表再恢复，B 上就是几百上千条冲突，只能逐条「采用对端」并逐条确认；如果点「保留本机数据」，会给 A 发删除，把 A 刚恢复的行再删掉。历史工资同理，而且明细冲突要等所属期间先「采用对端」才能处理，否则报"找不到关联记录"。
  - **在 B 恢复**：快照里的 `id` 是 A 的行号。B 上该 `id` 被别人占着就跳过（提示"冲突 N 行"），空着就用 A 的 `id` 和 `sync_uid` 插入，插入的行回到 A 又是一行一冲突。历史明细的 `period_id` 也是 A 的期间 id：期间被跳过时，明细会挂到 B 上碰巧占着这个 id 的期间，即挂到别的月份（B03 范围外线索；怀疑，取决于两台 id 的走向）。
- **证据**：代码路径如上。冲突判定只看 `sync_record_revisions.revision`，不看 `deleted`；冲突判定在应用之前，所以明细不会先因外键报错，而是同样进冲突。反证：①A 上恢复正确，数据不丢；②B 上逐条「采用对端」后能与 A 一致；③harness 注释表明"删了再插同一 sync_uid 成冲突"是已知的引擎行为，差旅那里专门改成"只清空内容、不删行"来绕开，回收站恢复没有绕开。未做两库实测。
- **把握程度**：确定（在 A 恢复的部分，代码路径）；怀疑（在 B 恢复时明细挂错月份）
- **建议优先级**：P2。A 不丢数据，但大批量恢复后另一台实际上跟不上，冲突界面的「保留本机」还会把恢复撤掉；而回收站恢复是清空类操作唯一的后悔药。
- **如何证明**：harness 中 A 插 3 行 → 同步 → 删除 → 同步 → 用原 `sync_uid` 插回 → 同步，断言 B 冲突数为 3、B 行数为 0；对其中一条在 B 点「保留本机」，同步后断言 A 少一行。
- **修复方向**：需业务决定。方向之一：引擎把"本机已删除、对方以基准版本 0 插回同一 `sync_uid`"当作恢复直接应用；或限定只在执行删除的那台机器上恢复（与 -05 反月结的口径一致）。涉及 `syncEngine.ts`，需人工确认。
- **用户分拣（2026-10-13）**：不需要在另一台机器恢复回收站。修复轮按“只在执行删除的原机恢复”的业务需求出方案；这不等于原机恢复后的同步冲突已解决，也不授权直接把所有基准版本 0 的重插都视为无冲突恢复。原报告的两个方向不等价：限制恢复入口只能处理跨机定位风险，原机恢复后对端的冲突仍需单独验证、处理。P2 保留；本次不修改入口或引擎，不将“不需要跨机恢复”扩大解释为已批准删除功能。
- **状态**：待确认
- **修复轮复查**（2026-10-15）：现有 `operation_batches` / `record_change_logs` 没有可靠的“创建这个批次的机器”标记，无法在后端准确区分原机恢复和跨机恢复；只隐藏界面按钮不构成安全防护。需先确定是为新批次记录来源机并对旧批次保守拒绝，还是实现跨机业务键恢复；本项已记录。
- **审查版本**：main / `9ea294e`

### R-GZ-20261013-22：在另一台机器上「撤销退休」按原机的整数 id 删除退休工资行，可能删掉别人，并同步回原机

- **类型**：缺陷
- **模块**：B04（跨机器整数 id；代码属 B09 在职转退休）
- **位置**：
  - `app/src/main/services/activeRetirementTransfer.ts:110`–`:128`（转退休时把本机新插入的退休行 `id` 记进 `operation_batches.meta_json.insertedRetiredIds`，注释写"据此精确删除"）
  - `:595`–`:619`（撤销时从 meta 读出这些 id）、`:748`–`:773`（`DELETE FROM 退休工资 WHERE id = ?`，不核对证件号码或 `sync_uid`）、`:666`–`:690`（预检也只按 id 数行）
  - `:637`–`:651`（"已撤销过"用本机批次 id 去比 meta 里的 `sourceBatchId`；另一台机器上同一批次的 id 不同，认不出）
  - `app/src/renderer/src/components/SettingsDialog.vue:499`–`:506`（确认框显示 meta 里原机那个人的姓名、证件号，以及"删除退休工资 N 行"）
  - `operation_batches` 登记为 `sync`，`meta_json` 原样过机器；整数 `id` 列不过机器（`app/src/shared/sync/columnPolicy.ts:119`）
- **触发条件**：A 机给某人办了转退休并同步到 B；之后在 B 的设置 → 回收站，对这条"人员转退休"点「撤销退休」。B 的 `退休工资` 里恰好有一行的本机 `id` 等于 A 当时记下的 id。两台机器的行号各自递增：B 做过更多导入或清空重导、或首次同步前 B 的自增序号更大时，A 的新行号在 B 上通常已被别人占用。
- **影响**：B 删掉的是**另一位退休人员**的退休工资行，而确认框和结果提示显示的都是要撤销的那个人，看不出删错了人。删除会被同步采集，A 上那位退休人员的同一行（同 `sync_uid`）也被删掉。这次删除的快照记为 `archive`，回收站只列 `delete` / `clear` / `wipe`（`operationLog.ts:156`），所以在回收站里看不到、不能一键恢复。真正该撤的人在 B 上仍留在退休工资里。A 已撤销过的批次在 B 上仍显示可撤销，重复撤销同样会走到按 id 删除这一步。
- **证据**：代码路径如上。反证：①两台机器的 id 恰好一致时（例如 B 是全新安装、按 A 的行顺序收到全部行且 A 没有空洞），删的是对的人；②A 的 id 超出 B 的最大行号时只提示"另有 N 行已不存在"，无害；③在 A 上撤销完全正确；④在职行插回时若原 `id` 被占会跳过，但不影响退休行的删除照常执行。未做两库实测。
- **把握程度**：很可能（是否删错取决于两台机器行号的走向）
- **建议优先级**：P1。删掉的是真实人员的工资行，两台机器同时丢失，回收站里找不回，提示文字还掩盖了错误。与 -09 同类（按本机 id 跨机器操作），但这里是删除而不是改值，也没有"值刚好相等"的附加条件。若用户认为"在另一台撤销"这个前提与 -09 一样少见，可按 -09 的口径定为 P2。
- **如何证明**：两库测试：先在 B 的 `退休工资` 多插几行使 B 的自增序号领先，A 转退休一人并同步到 B；在 B 上对该批次调用 `revertActiveRetirement`，断言 B 上被删那一行的证件号码与 meta 中的 `idCard` 不同；同步回 A，断言 A 也少了那个人。
- **修复方向**：转退休时一并记下退休行的 `sync_uid`，撤销时按 `sync_uid` 或"证件号码 + 批次"定位并在删除前核对身份；"已撤销过"按批次的 `sync_uid` 判断。或按 -05 的口径限定只在办理转退休的那台机器上撤销。
- **状态**：待确认
- **修复记录**（2026-10-15）：新转退休批次同时记录退休行 `sync_uid`；撤销预览、报表失效和删除全部按 `sync_uid` 定位。撤销批次使用源操作批次 `sync_uid` 判重，不再把另一台的整数批次 id 当成同一批。旧批次缺少稳定身份时保守拒绝自动撤销。隔离 SQLite 回归将原机 id 故意指向另一人，验证最终只删目标 `sync_uid`。
- **状态**：已修复
- **审查版本**：main / `9ea294e`

### R-GZ-20261013-23：「字段结构」里新加的字段只在本机建列，另一台机器增量同步时静默丢掉这一列的值

- **类型**：缺陷
- **模块**：B04 同步引擎（与 B29 字段结构交界）
- **位置**：
  - `app/src/main/services/worksheetFields.ts:106`–`:118`（保存字段时对本机表 `ALTER TABLE ADD COLUMN`，列名取字段名，见 `app/src/shared/worksheetColumns.ts:4`–`:14`）；字段定义写进本机程序目录下的 `worksheets-retained.json`（`app/src/main/db/metadata.ts:26`–`:28`），不参与同步
  - `app/src/main/services/sync/syncEngine.ts:252`–`:258`（增量接收时，本机没有的列直接丢弃，不报错不提示）；对比：基线导入会检查缺列并拒绝（`:1245`–`:1251`）
  - `app/src/main/services/sync/syncCapture.ts:155`–`:159`、`:192`–`:194`（更新触发器只比较建触发器时已有的列）；`worksheet:save-fields`（`app/src/main/ipc/handlers/worksheetDataIpc.ts:28`–`:31`）保存后不重建触发器，要等下一次同步或重启
  - 入口：工作表工具栏「字段结构」（`app/src/renderer/src/components/WorksheetView.vue:656`）
- **触发条件**：在一台机器上给某张工作表新增一个自定义字段并填值，另一台没有加同名字段。
- **影响**：
  - 另一台收到的每一行都缺这一列的值，不报错，同步结果里也没有提示，两台数据从此不一致。版本号相同，版本闸门挡不住。违反 Unified Sync 3、5（缺列不得静默跳过）。
  - 新加列之后、下一次同步或重启之前，只改这一列的编辑不会被采集，永远发不出去；要等该行其他字段被改时才会把当前值带出去。
  - 两台都加了同名字段才能互通；列名取字段名，一台改名一台没改时同样静默丢失（未展开）。
- **证据**：代码路径如上；`resolveIncomingValues` 只保留本机现有的列。反证：①随程序升级加的列两端同版本后都有，不受影响；②首次同步会拒绝缺列的包；③若两台都没用过自定义字段则不触发——是否在用无法确认（不读真实数据）。
- **把握程度**：确定（代码路径）
- **建议优先级**：P3（2026-10-13 分拣前为 P2）。用户确认不使用自定义字段，按实际使用背景下调；缺列静默丢值仍违反同步硬规则，不标为误报或已修复。
- **用户分拣（2026-10-13）**：不使用“字段结构”新增自定义字段。未要求新增字段结构同步能力，也未授权删除该入口。技术发现保留，修复轮先复现；是否需要修复及具体范围届时确认。
- **如何证明**：harness 中只给 A 的 `business_records` 加一列并赋值，再改一次其他字段，同步到 B，断言 B 收到了该行但没有该列，且同步结果没有警告、`failedPackages` 为 0。
- **修复方向**：增量接收遇到本机没有的列时拒收整包并提示"两端字段结构不一致"（与基线一致）；保存字段后立即重建该表的采集触发器。字段结构本身是否同步属业务决定。
- **状态**：待确认
- **修复轮复查（2026-10-15）**：当前没有使用“字段结构”自定义字段。安全处理存在两条互斥路线：删除该入口会触发删除确认；保留入口则需设计字段结构在两台机器间的同步、冲突和升级规则，属于数据库结构与核心同步机制改动。仅把缺列改为报错只能阻止静默丢值，不能使该功能可用，也不能解决新增列后采集触发器未更新的问题。本轮记录后跳过，等待今后明确选择“删除功能”或“完整实现结构同步”。
- **审查版本**：main / `9ea294e`

### R-GZ-20261013-24：发票疑似重复标记 dup_warning_id 存本机行号并原样同步，另一台提示"疑似与记录 #N 重复"指向错误的发票

- **类型**：缺陷
- **模块**：B04（跨机器整数 id；代码属 B23 发票）
- **位置**：`app/src/main/reimbursement/db/migrations/011_invoice_dedup.sql:5`（`dup_warning_id INTEGER`，未声明外键）；`app/src/main/reimbursement/repositories/index.ts:89`–`:98`、`:120`–`:134`（写入命中发票的本机 `id`）；`app/src/shared/sync/columnPolicy.ts:89`–`:112`（未列为本机列，`invoice` 整行同步）；`app/src/renderer/src/reimbursement/modules/reimbursement/views/InvoiceList.vue:2110`–`:2116`（提示文字显示 `#${dup_warning_id}`）
- **触发条件**：A 机录入一张疑似重复的发票（带 ⚠ 标记），同步到 B。
- **影响**：B 上该发票的提示写"疑似与记录 #N 重复"，N 是 A 的行号，在 B 上指向另一张发票或不存在。点开详情时按收款人 + 开票日期 + 金额实时重查（`InvoiceList.vue:2135` 起），详情列表是对的，所以只误导提示文字。
- **证据**：引擎只映射 `PRAGMA foreign_key_list` 里声明的外键（`syncEngine.ts:194`），这一列没有声明。反证：详情重查正确；⚠ 是否显示两边一致。
- **把握程度**：确定
- **建议优先级**：P3。只影响提示里的编号。
- **如何证明**：两库同步一张带 `dup_warning_id` 的发票，断言 B 上的值等于 A 的行号，而不是 B 上对应发票的行号。
- **修复方向**：提示里不显示行号（改显示对方的发票号码），或把该列登记为本机列、由各机自行重算。
- **修复记录**（2026-10-15）：将 `invoice.dup_warning_id` 登记为本机列，不再把一台机器的整数行号同步到另一台。发票业务字段继续同步；详情仍按收款人、开票日期和金额实时查询实际重复项。回归测试先证明该列原先会被同步，再验证修复后被排除。
- **状态**：已修复
- **审查版本**：main / `9ea294e`

### R-GZ-20261013-25：同步包没有体积控制：对方未确认时每轮都生成全量超集包，变更日志永久保留整行副本，单包超过 512 MB 时接收端整轮中止

- **类型**：潜在风险
- **模块**：B04 同步引擎
- **位置**：
  - `app/src/main/services/sync/syncEngine.ts:843`–`:850`（只要有未确认变更，每轮都写一个包含全部未确认变更的新包）；`app/src/main/services/sync/autoSync.ts:24`（默认 20 分钟一轮）
  - `syncEngine.ts:928`–`:930`（导出时把整行内容写进 `sync_change_log.payload_json`）；全库只有基线清空和重建同步会删这张表（`:595`、`:1469`），确认后不清理
  - `app/src/main/services/sync/syncPackageFile.ts:173`–`:188`（先加密再 DEFLATE，密文压缩不了，包体积约等于 JSON 明文）
  - `syncEngine.ts:1316`（接收端 512 MB 上限，抛错位置在单包 try（`:1337`）之外：整轮同步失败，后面的包不再处理，本机这一轮也不发包）；发送端没有对应的上限
- **触发条件**：一次大批量变更（清空历史工资：两表每行一条删除，外加 `record_change_logs` 每行约 7 KB `raw_json` 的整行快照；清空 / 恢复工资表），并且对方几天没同步或因 -20 卡住。
- **影响**：①对方不消费期间，目录里每 20 分钟多一个包含全部积压的包，接收端每轮要逐个读入、解密、解析（已应用的按编号跳过，但仍整包读）；②`sync_change_log` 里的整行副本只增不减，数据库和全量备份随之变大；③单包一旦超过 512 MB，接收端每轮读到它就整轮失败、本机也不再发包——双向停摆，而发送端下一个包只会更大。
- **证据**：代码路径如上。反证：①两台机器经常同步时，包很快被对方删掉，积压不会形成；②512 MB 是否可达取决于人数和历史月数，本次不读真实数据，无法量化（按每行快照约 7 KB 加两层 JSON 转义粗估，约 5 万行历史明细接近上限）。
- **把握程度**：确定（机制）；怀疑（实际是否会达到上限）
- **建议优先级**：P3。没有证据表明已经发生；一旦发生是双向停摆，只能重建首次同步。
- **如何证明**：harness 中让接收端不同步、发送端连续同步 5 次，断言目录里有 5 个包且每个都含全部变更；在目录里放一个超过 512 MB、文件名符合格式的文件，断言 `performUnifiedSync` 整体抛错、本轮没有发出的包。
- **修复方向**：目录里已有本机未被消费的包时用新包替换而不是新增；把 512 MB 检查移进单包的 try，并在发送端同样检查；已确认变更的 `payload_json` 可清空。涉及 `syncEngine.ts`，需人工确认。
- **修复记录**（2026-10-15）：发送端在落盘前执行与接收端相同的 512 MB 上限；接收端单个超限包现在计为失败、移入“已拒收”并继续处理后续包，不再中止整轮。新的增量超集包成功写入后，只删除本机同一配对的旧增量包，首次同步基线包保留；对端确认游标推进后清空已确认日志的 `payload_json`，保留序号、表名、操作和版本等追踪信息。同步回归新增“连续导出后目录只留一个本机增量包”和“确认后整行载荷已释放”的断言。
- **状态**：已修复
- **审查版本**：main / `9ea294e`

### R-GZ-20261013-26：同步引擎的失败路径没有测试：失败包重试、撞唯一键、增量缺列、版本不一致的拒收与隔离、删后重插

- **类型**：测试缺口
- **模块**：B04 同步引擎
- **位置**：`app/scripts/unified-sync-capture-harness.ts`（`test:unified-sync-capture`，唯一驱动 `performUnifiedSync` 的回归）；`app/tests/unit/syncKernel.test.ts:68`–`:105`、`:354`–`:399`、`app/tests/unit/syncPackageFile.test.ts:80`（版本判定、撞车文字都只测纯函数）
- **触发条件**：今后改动 `applyIncomingChanges`、`performUnifiedSync` 的失败分支、`quarantineNote`、`collectIncrementalPayload` 的冻结逻辑。
- **影响**：harness 覆盖了正常路径（基线、增量增删改、两种冲突处理、重叠包、父子顺序、基线缺表拒绝、基线中断续导），但下列行为没有任何用例：包应用失败后整包回滚、下一轮重试；撞唯一键后的提示与解开方式；增量包含本机没有的列；版本不一致的包移入「已拒收」、对方升级后未确认变更重发；同一 `sync_uid` 删后重插；超限包。-20、-21、-23、-25 涉及的行为被改动时，不会有测试变红。
- **证据**：在 `app/tests`、`app/scripts` 中搜索 `quarantine`、`已拒收`、`restoreRecycleBinBatch`、`revertActiveRetirement`，无同步相关用例；harness 对 `failedPackages` 只断言为 0（`:785`、`:798`、`:811`）。
- **把握程度**：确定
- **建议优先级**：P3。现有正常路径有覆盖，缺的是失败路径的防回归。
- **如何证明**：把 `syncEngine.ts:1325` 的 `quarantineNote` 调用去掉，运行 `npm.cmd run test` 与 `npm.cmd run test:unified-sync-capture`，仍全部通过。
- **修复方向**：在 harness 里按 -20、-21、-23、-25 的"如何证明"各补一个用例，外加一个"版本不一致的包被隔离、升级后重发"的用例。
- **修复记录**（2026-10-15）：真实两库回归已补入：唯一键撞车时整包回滚且保留原包，移除本机阻挡行后下一轮能成功重试；版本不一致包进入“已拒收”；连续导出的旧超集包被替换；确认后释放整行载荷。增量缺列对应 -23，删后重插和永久失败出口对应 -20/-21；这些行为的业务方案尚未确定，本项不先用测试固化有缺陷的现状。
- **状态**：已关闭（2026-10-15）；已经确定的失败行为均已有真实两库回归。尚未固化的增量缺列、删后重插和永久失败出口分别属于 -23、-21、-20 的方案与验收范围，继续保留具体缺陷，删除本总括测试缺口的重复计数。
- **审查版本**：main / `9ea294e`

### 覆盖说明

- **已审查**：`syncEngine.ts`（全文）、`syncPackageFile.ts`、`syncPackageCrypto.ts`、`shared/sync/protocol.ts`、`changeLog.ts`、`columnPolicy.ts`、`uniqueCollision.ts`、`packageNaming.ts`（全文）；为回答本批的问题顺带看了 `syncCapture.ts`（全文）、`syncRegistryStore.ts`（全文）、`shared/syncTableRegistry.ts`（全文）、`unifiedSyncIpc.ts`、`autoSync.ts`（调度与通知段）、`UnifiedSyncDialog.vue`（结果、冲突、重建段）、`db/connection.ts`（事务排队与外键开关）、全部 `REFERENCES` 声明与 `_id` 整数列、`operationLog.ts`（回收站恢复）、`activeRetirementTransfer.ts`（转退休记录与撤销）、`worksheetFields.ts` / `metadata.ts`（自定义字段）、`main.ts`（启动校验与开关）、`reimbursement/register.ts`、`moduleFeatures.ts`；测试 `syncKernel`、`syncPackageFile`、`unified-sync-capture-harness.ts`。
- **未审查**：`syncIdentity.ts`、`syncSchema.ts`、`syncInitialPackage.ts`、`syncSalaryInvalidation.ts` 的内部逻辑（B05）；首次同步中断期间业务表是半套数据时，界面是否阻止继续操作（B05）；自动同步通知在界面上的表现（B05）；`app_settings` 白名单内容（B05）；JSON 列里还有没有其他被当作行定位依据的整数 id——只核对了转退休和回收站两处，其他批次类型（调资、月结等）的 meta 未逐一核对。未运行应用、未接触真实数据、未做两库实测（只运行了现有 harness）。

### 范围外线索（未展开）

- B06 / B29：自定义字段的定义写在程序目录的 `worksheets-retained.json`（`metadata.ts:7`–`:13` 优先取 `process.resourcesPath`），升级安装是否会覆盖掉用户加的字段定义（表里的列还在、界面上字段消失），未核实。
- B09：「撤销退休」的删除快照记为 `archive`，回收站不列出，本机误删也无法从回收站恢复（与 -22 同一位置，本机场景未单报）。
- B05：首次同步中断后，业务表是清空后的半套数据，用户在补导前继续工作会怎样，未核实。

## B04 分拣补记（2026-10-13）

- 用户明确回复：①不需要跨机器恢复回收站；②不使用自定义字段。分别登记到 -21、-23；-23 的建议优先级由 P2 下调为 P3。
- -20、-22、-24、-25、-26 保留原建议等级及“待确认”。用户未要求放弃这些发现，也未授权本轮修复；-22 的“撤销退休”不能仅凭“不需要跨机恢复回收站”就推断所有风险已排除。
- 本轮只继续审查。涉及引擎、三张工资表写入、入口限制或代码删除的修复，仍须先复现并提出具体方案，再按维护规范确认。

## B05 两机同步 B：变更采集、身份、表登记、自动同步、同步后失效标记（2026-10-13）

### 快照与边界

- 审查版本：`main` / `52aa72e`；应用版本 `2.6.51`；开始时相对本地 `origin/main` 领先 1 个提交，未 fetch，不能据此确认实时远端状态。
- 开始时已跟踪文件无修改，唯一未跟踪项为用户上传的 `Claude导出/`。已向用户说明该目录不参与审查与提交；依据用户在已知该目录存在后要求继续审查，本轮仅排除这份资料，不清理、不移动、不提交。严格说整个工作区并非完全干净，不写成“git status 干净”。
- 唯一计划与实际写入文件：`docs/review-findings.md`（B04 分拣与 B05 报告）。无代码、测试、配置、版本、生产数据修改。
- 已查 `AGENTS.md`、`docs/review-rules.md`、`docs/maintenance-rules.md`、`docs/architecture.md`、`docs/known-issues.md`，以及 B01～B04 的发现与范围外线索。已知问题中的版本一致性、删功能留表、历史主本保护用于反证；已报的 -06、-12、-21、-23、-25 不重复登记。
- 基线实跑：`npm.cmd run typecheck` 通过（0 类型错误）；`npm.cmd run test` 113 文件 / 882 用例全通过；`npm.cmd run test:unified-sync-capture` 通过。未启动生产应用、未读取真实数据库或工资文件。

### 链路与失败状态

| 环节 | 入口、写入与关卡 | 失败或后续状态 |
|---|---|---|
| 启动登记 | `main.ts:578` 严格登记校验 → `ensureSyncSchema` → `initializeUnifiedSyncRuntime`。静态规则和工作表元数据决定分类；未知表拦停。`syncRegistryStore.ts:195` 只取实际存在、`sync` 且非 deprecated 的表。 | 预算六表、经费年报等保留静态登记但不进入同步；不因功能开关改变结构。未连接生产库，未声称盘点过两台实库。 |
| 身份与密钥 | `syncIdentity.ts:57` 为实例分配节点；配对关系在 `sync_nodes`，密钥经 safeStorage 加密留在实例目录，摆渡目录设置不在业务 key 白名单内。 | 缺密钥或系统保险柜不可用时抛错；无明文密钥降级。首次包携带初始化密钥是既有协议设计，本批不重新做威胁建模。 |
| 变更采集 | `activateUnifiedSyncCapture` → 补 UID / 初始版本 → 为同步表重建 INSERT / UPDATE / DELETE 触发器。触发器与业务 SQL 同事务增加序号、写变更日志和版本；同步接收时抑制采集。 | 日志和业务写一同回滚。重插原 UID 将版本重置为 1，复用 B04 -21；新增自定义列到重建触发器前的漏采复用 -23。 |
| 设置拆分 | `appSettingsPolicy.ts:9` 精确 key 与前缀白名单；采集、序列化、基线清表按业务 key 过滤。单位、monthly-payroll 等同步；自动同步设置、路径、账号密钥留本机。 | 默认不在白名单的 key 留本机。未逐项审阅每个业务设置 JSON 的全部字段含义。 |
| 首次同步 | 创建端先启用采集并收集基线，再写包和配对；接收端校验版本、分块顺序、表列后，备份并逐块提交。`syncEngine.ts:630` 首块清空同步表；`:618` 续导跳过已提交块。 | 中断保留已提交块与原包；状态 failed / importing。重启转 failed，界面提供原包续导。业务入口没有相应统一门禁，见 -27。原库有备份，不应写成不可恢复的数据丢失。 |
| 日常自动同步 | `main.ts:607` → `startAutoSync`，启动延迟 10 秒，之后每分钟判断：开关、配对、首次状态、目录、间隔、忙碌标记。默认 20 分钟；忙碌后下一分钟补试。 | `activeRun` 合并并发同步，首次导入互斥。自动同步出错通知、相同错误去重；设置单字段更新问题见 -29。忙碌标记仅是自动同步发起前的检查，不宣称是全部业务写入的双向锁。 |
| 工资报表失效 | 接收增量或“采用对端”时，`SyncSalaryPeriodCollector` 记录写前 / 写后期间和收到的报表，事务提交前比较三表指纹；旧指纹不符则标过期，已推送状态改为 needs-repush。 | 已归档不动；同包新工资与匹配指纹的新报表保留。现有测试覆盖新增、删除、跨月、冲突及只收报表的分支，本批未新增确定缺陷。 |
| 界面出口 | 手动导入、同步、处理冲突在 finally 发刷新通知；自动同步收到变更时 `App.vue:1409` 发通知。`watchSyncDataRefresh` 只在两个发票页面被订阅。 | 当前工资工作表未订阅，见 -28。切换页签或搜索等手动动作可重新读取，并非数据库未同步。 |

### 业务规则对照

| 规则 | 结论 | 依据与限制 |
|---|---|---|
| Unified Sync 1：业务表默认同步 | 本批未发现新违反 | 元数据工作表默认 sync，静态表显式分类；严格校验阻止未知表。非生产库盘点。 |
| Unified Sync 2：UID、采集、基线、增量、冲突、外键 | 部分违反沿用 B04；无重复新报 | UID / 触发器 / 版本台账统一实现，现有两库 harness 通过；原 UID 恢复与 JSON 内整数 id 的问题沿用 -09、-21、-22。 |
| Unified Sync 3：新增业务列同步 | 程序升级列机制具备；自定义列沿用 -23 | 启动 / 同步重新列举列并重建触发器；本轮未进行双版本升级实验。用户不使用自定义字段，不等于该缺陷不存在。 |
| Unified Sync 4：例外登记、严格未知表校验 | 本批检查范围遵守 | local / derived 有理由；规则单测覆盖例外、未知表及遗留表。`deprecated` 是独立标记，并非第四种 `syncClass`。 |
| Unified Sync 5：版本一致、不能静默缺表缺列 | 部分违反沿用 -23 | 首次版本 / 表列预检在清表前；增量缺列静默丢弃已报。 |
| 删功能留表 | 遵守 | 预算六表、经费年报等静态登记仍在；运行时明确 `deprecated = 0` 才选入同步，旧表不清理。 |
| Clean-Build 1、6 | 本批未发现新增违反；发布单调性未验证 | 分类、结构不取决于页面开关；应用 / 协议 / 结构版本精确比对。没有修改版本，也没有检查实际两机安装版本。 |
| 工资数据一致性 / General 3 | 失效机制有覆盖，界面一致性存在遗漏 | 工资变更的报表失效测试通过；当前工作表刷新遗漏见 -28。 |

### R-GZ-20261013-27：首次同步分块失败后，半套业务数据仍可在普通工作表入口读取和修改

- **类型**：潜在风险
- **模块**：B05 首次同步中断与续导
- **位置**：`app/src/main/services/sync/syncEngine.ts:618`–`:674`（分块提交 / 跳过已导入块）、`:1136`–`:1148`（失败后解除导入标记）、`:1508`–`:1520`（重启仅标 failed）；`app/src/renderer/src/components/UnifiedSyncDialog.vue:76`–`:82`、`:479`（失败后可关闭）；`app/src/main/ipc/handlers/worksheetDataIpc.ts:54`–`:74`、`app/src/main/services/worksheetRecords.ts:24`–`:108`（普通新增修改路径）；`app/src/main/ipc/ipcSecurity.ts:33`–`:41`（仅信任、模块、授权、权限检查）。
- **触发条件**：接收首次基线，首块清表已经提交，后续块失败或程序中断；用户没有先完成续导，而是关闭同步窗口或重启后进入工作表编辑。
- **影响**：页面可以读取只有部分表 / 部分记录的业务数据并继续修改；新安装接收端尚未完成首次同步时，正常采集触发器不保证已经启用，期间编辑存在未被记录进增量日志的风险；续导跳过旧块，也不重新对旧块中用户改过的内容做一致性校验。不能据此断言所有中断都会丢数据，但“失败后停止业务、先恢复完整基线”的保护缺失。
- **证据与反证**：全仓搜索 `baselineStatus` / `baseline_status` 的检查集中在同步模块、自动调度和同步窗口，普通工作表写路径及公共 IPC 没有该检查。现有 harness `:493`–`:505` 已覆盖后块失败、进度大于零、重启与续导；本次该 harness 通过。反证：①自动同步明确跳过 failed 状态；②首次清表前有备份，原包保留且能续导；③普通权限仍然生效；④本次没有在中断窗口调用实际工作表 IPC，也未启动应用验证界面，因而不标“已证实”。
- **把握程度**：很可能（静态调用链；用户继续操作的联测未执行）。
- **建议优先级**：P2。失败后的保护不足，有原包续导和备份，尚无实际业务损坏证据。
- **如何证明**：在脱敏两库环境复用已有后块失败注入，在 failed 状态通过实际工作表入口修改已导入行，再续导并同步回基准端；检查入口是否拒绝、日志是否捕获，以及两端数据是否一致。分别覆盖新安装接收端与已有触发器的重建场景。
- **修复方向**：首次基线已开始但未完整完成时，给业务写入增加一致的维护状态保护，并清楚提示先续导 / 恢复；保护范围与恢复方案先调查确认，不在本批改代码。
- **状态**：待确认
- **修复轮复查（2026-10-15）**：风险链成立，但“维护状态”应拦哪些入口尚无统一边界。只拦普通工作表会遗漏报账、月结和后台导入；在公共 IPC 授权层全拦又会连同步恢复、备份和只读查询一起阻断。该方案涉及核心公共组件并跨越多个业务模块，若不先定义允许清单，容易把续导入口本身锁死。本轮记录后跳过，等待确定“未完成首次同步期间允许哪些只读、恢复和管理操作”。
- **审查版本**：main / `52aa72e`

### R-GZ-20261013-28：同步完成通知未接入工资工作表刷新，当前页面仍显示同步前数据

- **类型**：缺陷
- **模块**：B05 同步后界面刷新
- **位置**：`app/src/renderer/src/App.vue:1408`–`:1409`（自动结果只发通知）、`:358`–`:395`、`:414`–`:442`（工作表查询触发与数据保存）、`:526`–`:555`（只有新导入日志才刷表）；`app/src/renderer/src/syncDataRefresh.ts:3`–`:18`；`app/src/renderer/src/components/UnifiedSyncDialog.vue:150`–`:152`（手动同步也仅发通知）。
- **触发条件**：B 机停留在已加载的工资工作表，A 修改同一表并同步到 B；期间没有切页签、搜索、翻页或成功导入日志触发另一轮查询。
- **影响**：同步数据库已经更新，但当前工作表仍显示旧值，用户可能误判“没有同步过来”。本条只报告列表陈旧，不把“之后一定覆盖新数据”作为已证实后果。
- **证据与反证**：全仓搜索 `watchSyncDataRefresh`，除定义外只在 `InvoiceList.vue`、`ArchivedInvoiceList.vue` 使用；`App.vue` 只导入通知函数，没有订阅。工资表数据来自 `loadRecords()`；5 秒后台轮询是导入监控，只有新成功导入日志才调用该函数。反证：切换工资子页签 / 模块、搜索或翻页可以重读；两个发票页面已有刷新测试且通过；未做应用界面双机实测。
- **把握程度**：很可能（静态事件链确定，界面效果未实测）。
- **建议优先级**：P2。现有同步完成后结果不可见，有手动重读的替代办法，不是数据库层丢失。
- **如何证明**：组件或端到端测试中先加载工资表旧值，模拟数据库变更后发出自动同步结果或 `notifySyncDataChanged()`，断言工作表重新查询并显示新值；对隐藏页面补切回时刷新的断言。
- **修复方向**：让工资工作表按现有刷新机制订阅同步变化；避免破坏编辑中的输入，具体刷新时机在修复轮设计。其他业务页面由对应批次检查，不扩大为全界面重构。
- **修复记录**（2026-10-15）：工资工作表外壳接入既有同步刷新信号。当前正显示工作表时，同步收到数据后重新读取工作表摘要和当前页记录；工作表模块隐藏时不打断其他页面，用户切回后再读取。沿用现有请求序号保护，较慢的旧请求不会覆盖新结果。回归测试验证外壳已订阅该机制。
- **状态**：已修复
- **审查版本**：main / `52aa72e`

### R-GZ-20261013-29：开关自动同步会把自定义同步间隔重置为 20 分钟

- **类型**：缺陷
- **模块**：B05 自动同步设置
- **位置**：`app/src/renderer/src/components/UnifiedSyncDialog.vue:398`（开关只传 enabled）、`app/src/main/ipc/handlers/unifiedSyncIpc.ts:42`–`:45`（补出 intervalMinutes: undefined）、`app/src/main/services/sync/autoSync.ts:40`–`:56`（合并时 undefined 覆盖旧值，规整为默认间隔）。
- **触发条件**：将同步间隔设为非 20 分钟（例如 60），再关闭或开启自动同步。
- **影响**：仅切换开关却丢失原间隔，之后按默认 20 分钟运行；不直接改变业务数据。
- **证据**：本次通过 `node -` 在内存中用 esbuild 转译并加载实际 `unifiedSyncIpc.ts` 和 `autoSync.ts`，替换数据库读写为内存对象，调用真实注册的 `sync:set-auto-settings` 处理器。结果为 `before: {enabled:true, intervalMinutes:60}` → 关闭后 `{enabled:false, intervalMinutes:20}` → 开启后 `{enabled:true, intervalMinutes:20}`。没有写测试文件或连接真实数据库。
- **反证**：默认 20 分钟的用户看不出变化；只调用设置服务并传真正的单字段对象不会触发，问题在 IPC 把未提供字段显式补为 undefined 后再合并。现有 autoSync 单测只覆盖规整和调度，没有覆盖 IPC 部分更新。
- **把握程度**：确定（隔离调用实际实现已复现；未做 UI 点击测试）。
- **建议优先级**：P3。设置持久化体验问题，不影响同步内容正确性。
- **如何证明**：修复轮补 IPC → 设置服务的行为回归：已有 60 分钟，分别只改 enabled、只改 intervalMinutes，断言未提供的字段保持原值。
- **修复方向**：局部更新只合并实际提供的字段，不把 undefined 当作重置请求。
- **修复记录**（2026-10-15）：IPC 将界面实际提交的局部对象原样交给设置服务；设置服务只替换明确提供的字段。关闭或开启自动同步会保留原间隔，只改间隔也会保留开关状态。纯函数回归覆盖 60 分钟关闭后仍为 60 分钟，以及关闭状态只改间隔的情形。
- **状态**：已修复
- **审查版本**：main / `52aa72e`

### 覆盖说明与验证

- **已审查**：B05 清单内 `syncTableRegistry.ts`、`syncCapture.ts`、`syncIdentity.ts`、`syncSchema.ts`、`syncRegistryStore.ts`、`syncInitialPackage.ts`、`syncSalaryInvalidation.ts`、`autoSync.ts`、`syncBusy.ts`、`appSettingsPolicy.ts`、`runtime.ts`、`packageNaming.ts`、`unifiedSyncIpc.ts`、`UnifiedSyncDialog.vue`、`syncDataRefresh.ts`；`syncDiffHelpers.ts` 已读，实际是人事主表差异展示，非两机同步核心，不扩大审查。补读 `syncActivation.ts`。沿调用链核对同步引擎首次创建 / 导入 / 续导 / 重置 / 初始化、公共 IPC、启动顺序、工作表普通写入和 App 刷新链路；读取对应登记、自动调度、失效、刷新测试及两库 harness 的中断续导用例。
- **未审查**：生产数据库、实际两机安装与网络、safeStorage 真机异常、应用界面实测、所有业务设置 JSON 子字段、所有业务表写入方、其他业务页面的刷新行为、备份恢复内部实现（B07）。同步包安全边界只确认现有大小 / 条目限制与版本校验链，不重复完整安全审计。没有编写或执行新增的首次中断业务操作联测。
- **发现汇总**：P0 0、P1 0、P2 2、P3 1；确定 1、很可能 2、怀疑 0。全部保留为待确认，无已修复声明。
- **测试缺口**：中断后的业务入口保护、工资工作表订阅刷新、自动同步设置 IPC 部分更新。已有两库用例证明可续导，不证明中断期间能安全做业务；已有发票刷新测试不覆盖工资表。
- **范围外线索**：B21 / B29 核对其他工资页面的同步刷新；B16 核对后台自动任务与授权失效的边界；B07 核对整库恢复后节点身份与密钥是否仍匹配。只登记，不据此报告缺陷。自动同步在已应用部分包后又遇整轮异常时，失败通知把接收数置 0 的刷新线索与 B04 -25 相关，尚未联测，不独立定级。
- **实际执行**：仓库 `git status -sb` / `git status --short`、`git diff --name-only`；`rg` / `Get-Content` 读取规则、代码和测试；在 `app/` 执行 `npm.cmd run typecheck`（退出 0）、`npm.cmd run test`（退出 0，113 / 882 全通过）、`npm.cmd run test:unified-sync-capture`（退出 0，首次基线、增量、冲突、重叠包与关联顺序通过）；`node -` 内存隔离复现 -29（退出 0，60 → 20）。
- **未执行**：build / dist（只读审查不构建发布）、local-master-cycle（没有修改月结或工资写入）、生产操作与新增失败测试（审查轮只记录，修复轮再补）。最终文档变更后只做 diff 检查，不重复业务测试。
- **四层回滚**：代码层无改动；数据层无生产数据写入，测试使用内存或临时两库；配置层无改动；发布层无安装包、版本或部署变化。仅需撤回本轮文档差异即可撤回审查记录，不涉及安装旧版本。
- **提交状态**：本轮未提交、未推送；仅修改审查记录，用户上传的 Claude 导出资料保持未跟踪。下一批是 B06，本轮不自动扩大到 B06。

## B06 数据库初始化与启动校验（2026-10-13）

### 快照、范围与基线

- 审查版本：`main` / `52aa72e`；应用版本 `2.6.51`。未 fetch；相对本地 `origin/main` 领先 1 个提交，不代表已实时核实远端。
- 开始时存在上一轮本助手写入的 `docs/review-findings.md` 未提交改动，以及用户上传的未跟踪 `Claude导出/`。用户在已获知该状态后要求“继续下一批”，本轮保留既有记录继续追加，不清理、不提交导出资料；业务代码和版本文件无未提交改动。
- 唯一计划 / 实际修改文件仍为 `docs/review-findings.md`。本轮检查 B06，不修复代码、不修改数据库结构、不接触生产数据。
- 沿用已阅读的维护 / 审查 / 架构规则，重新搜索 known-issues 的启动、迁移、数据库条目，核对“元数据缺失导致初始化失败”“删功能留表需静态登记”“两机版本精确一致”。已报 B04/B05 的缺列同步、基线中断、刷新问题不重复登记。
- 本轮重新执行：`npm.cmd run typecheck` 退出 0；`npm.cmd run test` 113 文件 / 882 用例全部通过（退出 0）。

### 初始化链路

| 环节 | 写入、保护与失败处理 |
|---|---|
| 获取连接 | `getDatabase()` 以在途 Promise 合并初始化，不提前暴露连接；`getDatabaseSync()` 在未就绪时抛错。失败关闭连接并允许再次初始化；初始化期间拒绝关闭。生命周期现有测试通过。 |
| 工资库结构 | `connection.ts:63`–`:79`：启用 WAL / 外键等 → 元数据建表 → 系统表与补列 → 历史工资结构 → 临时工资结构 → 工作表补列 → 对照种子 → 人员状态重算 → 索引。只补列、不按元数据删旧列；整个初始化不是单一事务，一次性回填的恢复问题见 -30。 |
| 元数据 | `metadata.ts` 查找运行时 JSON 并缓存；缺文件 / JSON 解析错误会向外抛出，主启动工资库失败分支弹框退出。使用实际 `fields` 生成结构。写字段定义到程序资源目录的升级风险已是 B04 范围外线索，用户不使用自定义字段，本批不重报。 |
| 种子与派生数据 | 对照表只在空表播种，逐表事务；报账科目只在空表播种，事务插入，不填默认单位资料。人员状态索引全删全插同事务，各目标表状态刷新也各自同事务。未发现当前正常初始化会覆盖三张工资表金额。 |
| 报账迁移 | `main.ts:567`–`:571` 先注册工资等 IPC，随后 `initializeReimbursementModule` 执行 001～036。runner 按文件名排序、按执行表跳过已执行项，每个文件 SQL 与记录同事务；已有列的 ADD COLUMN 可跳过。迁移 / 种子异常未接入主启动退出分支，见 -31。 |
| 同步登记 | 报账建表之后严格验证所有实际表的分类；未知表弹框退出。`deprecated` 旧表保留、不清理、不进入同步。实际当前结构组合的内存验证未发现未分类表。 |
| 同步初始化 | 补同步基础表 / UID 列，初始化节点、采集触发器，然后启动自动同步。该块异常只记录日志，之后继续启动手机服务和导入监控，见 -32。 |
| 备份时点 | 每日自动备份在工资库初始化、乡镇年度检查之后异步发起，在报账迁移前调用但未 await。是否满足升级前备份属于 B07，不在本批断言它一定保存迁移前数据库。 |

### 规则对照与反证

| 规则 | 结论 | 依据与限制 |
|---|---|---|
| Unified Sync 4：未知表必须拦停 | 当前正常结构遵守 | 21 个元数据工作表 + 系统 / 历史 / 临时 / 报账结构组合后，内存库共 71 张表（含 SQLite 内部表），分类检查返回空列表；生产库未读取。同步设施后续失败的保护不足另见 -32。 |
| Unified Sync 5：结构变化不能静默遗漏 | 正常建表路径具备；初始化失败路径不完整 | 报账每文件事务、工资列存在性检查、同版本校验仍在；-30 是回填恢复缺口，-31/-32 是启动故障处理缺口。未做实际双版本升级。 |
| Clean-Build 1：构建开关不改变结构 | 遵守 | `reimbursement/register.ts:50`–`:54` 在开关判断前执行迁移和种子；工资库建表不受模块显示开关影响。 |
| 删功能留表 | 本批未发现违反 | 元数据不再创建已删除模块的表；旧表不删除，静态登记仍保留。没有把旧表移除当作清理任务。 |
| Salary Import 8 / Monthly Close | 本批未发现新增违反 | 初始化是建表、补列和派生状态重算，不替换三张工资表金额或历史封存明细；不把数据库首次建表与“初始化工资数据”业务入口混同。后者已属 B02。 |
| 维护规则：错误不得掩盖、可验证才下结论 | 部分违反 | 数据库打不开已有明确失败处理；报账 / 同步后续初始化处理不一致，已隔离注入验证。没有把仅有日志当作用户已知晓故障。 |

**正常路径验证**：通过内存转译加载实际模块，使用 Node `DatabaseSync(':memory:')` 的薄适配器执行实际 SQL，不启动 Electron、不读生产库。36 个报账迁移首次及第二次执行均成功，迁移记录数保持 36，外键检查为空；实际元数据 + 系统 / 历史 / 临时结构 + 身份唯一索引 + 报账迁移组合首次及重复初始化成功。该验证不等于生产 Electron / better-sqlite3 的全量升级验收。

**排除的线索**：元数据 12 张表的旧 `fieldCount` 与 `fields.length` 不一致，但 `appApi.ts:134` / `:143` 以及 `worksheetDataIpc.ts:38` / `:47` 均按实际字段数组计算展示数量，建表也使用数组。本次未找到业务影响，不报缺陷。当前迁移目录和打包资源声明存在，不将“迁移目录缺失时 runner 返回”单独报成现有安装包缺文件。

### R-GZ-20261013-30：旧库凭证推送状态回填失败后，重启因列已存在而跳过回填

- **类型**：缺陷
- **模块**：B06 工资库结构升级 / 数据回填
- **位置**：`app/src/main/db/connection.ts:628`–`:677`（新增列列表与一次性回填）、`:697`–`:710`（逐列 ALTER，无包住回填的事务）；`app/src/main/services/monthly-payroll/monthlyPayrollRuns.ts:1270`（读取凭证状态）、`app/src/renderer/src/components/MonthlyPayrollPage.vue:2522`–`:2523`（展示）。
- **触发条件**：旧库尚无 `voucher_push_status`，有凭证文件路径且保险推送状态不是 not-pushed；升级已提交 ADD COLUMN，但在之后的回填前断电 / 退出，或回填 SQL 失败。重新启动同一版本。
- **影响**：新列已经存在，`addedMonthlyPayrollColumns.includes('voucher_push_status')` 为 false，原本应从保险状态继承的凭证状态不再回填，保留 not-pushed / 空时间。历史推送状态失真。不能仅据此宣称凭证一定会重复推送，推送端的其他检查未在本批展开。
- **证据**：本轮在内存 SQLite 调用实际 `ensureSystemTables`，构造缺少两个凭证状态列的虚构旧库，插入保险状态 success、凭证路径 fictional.xlsx 的一条记录；用临时故障触发器使凭证状态 UPDATE 抛出 `isolated migration interruption`。删除该测试触发器后重跑初始化，结果仍为 `insurance_push_status=success, voucher_push_status=not-pushed, voucher_pushed_at=NULL`。生产源码和文件未修改。
- **反证**：首次升级无中断时会正常回填；当前已正常升级的两机不会因为普通重启重新触发；这里只涉及一次历史兼容回填，不影响所有新生成记录。没有证据说明用户实库已经发生。
- **把握程度**：确定（实际初始化函数 + 内存 SQLite 故障注入）。
- **建议优先级**：P2。特定旧版升级中断后的状态错误，非当前所有用户的常态故障。
- **如何证明**：修复轮将上述“加列后回填失败 → 再启动”场景转为脱敏行为回归，同时验证正常升级与已有明确凭证状态不被覆盖。
- **修复方向**：相关补列与回填应可原子完成或有独立、可重试的迁移完成标记；不能在每次启动无条件按保险状态覆盖凭证状态。涉及核心 connection.ts，具体方案需人工确认。
- **修复记录**（2026-10-15）：`monthly_payroll_runs` 的兼容补列与一次性凭证状态回填改为同一个数据库事务。回填失败或进程在提交前中断时，新增列一并回滚；下次启动仍会重新补列并回填。没有采用“每次启动重算”，避免把后来真实的“保险已推、凭证未推”误改为已推。故障回归验证补列后失败会撤销列，随后可完整重试。若旧版本运行期间已经实际留下半升级数据库，现有字段不足以自动判断真实状态，仍需专项核对，不自动覆盖。
- **状态**：已修复；历史上已经形成的半升级数据不做推测性改写
- **审查版本**：main / `52aa72e`

### R-GZ-20261013-31：报账迁移或种子初始化失败未进入启动退出处理，留下已建窗口和部分业务接口

- **类型**：缺陷
- **模块**：B06 报账数据库启动
- **位置**：`app/src/main/main.ts:530`–`:548`（仅捕获工资库初始化）、`:567`–`:571`（先注册部分 IPC，报账初始化在 try 外）、`:643`（whenReady 链未接 catch）；`app/src/main/reimbursement/register.ts:50`–`:65`；`app/src/main/reimbursement/db/migrate.ts:159`–`:170`（迁移执行事务）；`app/src/main/services/mainLog.ts:76`–`:83`（未处理拒绝只记日志）。
- **触发条件**：工资库已经打开，但报账迁移 SQL / 文件读取、种子查询或插入失败，例如升级时迁移约束无法建立或数据库写入失败。
- **影响**：本次启动回调直接拒绝，后续同步登记校验、自动同步和导入监控都未运行；窗口已经创建、工资等 IPC 已注册，报账 IPC 可能尚未注册。没有走工资库失败时的弹框与退出，用户面对的是部分初始化的程序。
- **证据**：从实际 main.ts 提取原始 whenReady 启动回调，在隔离上下文替换外部依赖，令 `initializeReimbursementModule` 抛错。轨迹是 `[window, business IPC registered, startup rejected]`，没有 errorBox / quit。对照让 `getDatabase` 拒绝，轨迹为 `[window, errorBox, quit, startup resolved]`。实际日志处理器只记录未处理拒绝、不退出。未启动 Electron 界面。
- **反证**：每份报账迁移自身有事务，失败文件的 SQL 和执行记录不会半提交；之前已完成的迁移保留是正常逐文件迁移行为。工资库初始化失败与未知同步表已经有明确退出逻辑，问题不应扩大为“所有启动失败都失控”。当前 36 个迁移正常路径隔离验证通过。
- **把握程度**：确定（启动控制流故障注入；真实 Electron 窗口表现未实测）。
- **建议优先级**：P2。异常启动状态与错误提示缺失，不据此认定已损坏生产数据。
- **如何证明**：启动集成测试注入报账迁移失败，断言提示、退出 / 禁止业务入口、不会进入正常就绪状态；另测试种子失败和正常启动。
- **修复方向**：将报账初始化纳入统一启动失败处理，避免失败后暴露可用业务界面；保留迁移错误原文便于排障。修复轮先确认启动调整范围。
- **修复记录**（2026-10-15）：工资库就绪后的 IPC 注册、报账迁移和种子初始化纳入同一启动失败保护。任一步抛错都会写入致命启动日志、显示包含原始错误的“业务模块初始化失败”提示并退出，不再继续同步、导入监控或暴露部分可用界面。回归检查锁定提示、退出和提前返回路径。
- **状态**：已修复
- **审查版本**：main / `52aa72e`

### R-GZ-20261013-32：同步设施初始化失败后继续启动业务，自动同步未启动且没有用户告警

- **类型**：缺陷
- **模块**：B06 同步数据库启动保护
- **位置**：`app/src/main/main.ts:595`–`:625`（同步结构 / 采集 / 自动同步被同一 try 包围，catch 后继续启动）；`app/src/main/services/sync/syncCapture.ts:143`–`:147`、`:164`–`:254`（逐表删除旧触发器后创建新触发器）、`:258`–`:266`（非全表单一事务）；`app/src/main/services/sync/syncEngine.ts:1502`–`:1520`（已配对节点启用采集）。
- **触发条件**：同步结构补建或采集触发器初始化抛错。例如采集触发器已删除、重建未完成时数据库写入失败，或者结构补建失败。当前配对状态 / 用户自动同步设置可能仍为正常。
- **影响**：只写主进程日志，没有弹框、退出或业务只读状态；`startAutoSync` 没有执行，但导入监控和普通业务仍启用。本次运行不会因为时间到了自行补启动自动同步。若失败点位于触发器重建中途，还存在缺少采集触发器时业务继续写入的风险；具体漏采与恢复后结果未做联测，不能当作已经证实的数据丢失。
- **证据**：在原始启动回调的隔离上下文让 `ensureSyncSchema` 抛错，轨迹为 `[window, business IPC registered, mobile started, import watcher started, startup resolved]`，无 errorBox / quit / auto sync started。静态核对同一 catch 也接收 `initializeUnifiedSyncRuntime` 的异常，catch 后没有重试调度或维护状态。
- **反证**：故障已记日志，人工查看能定位；手动同步或重启在底层故障消失后可能重新建立采集。若失败时旧触发器完整保留，不能断言发生漏采。未知业务表的严格登记校验在前面单独处理，会退出，不属于此例。
- **把握程度**：确定（继续启动与自动同步未启动的控制流）；实际漏采后果仅为待验证风险。
- **建议优先级**：P2。同步基础设施失败后的无提示继续运行；没有实库损坏或两机断联证据，不上调。
- **如何证明**：脱敏启动测试分别注入补结构失败和触发器重建失败，断言不会静默开放业务写入；再验证修复后的明确恢复路径、重启及正常自动同步。
- **修复方向**：已配对实例的同步设施初始化失败应有明确启动阻断或维护状态与恢复提示，不能只记录日志继续。触发器重建原子性需要结合 B05 修复轮分析，不能本批顺手调整核心组件。
- **修复记录**（2026-10-15）：同步结构补建、采集初始化或自动同步启动前置步骤抛错时，改为写入致命日志、显示“数据同步初始化失败”及原始错误，并立即退出。手机扫码、导入监控和其他后台任务不再继续启动，避免缺少同步采集保护时产生新业务写入。回归检查覆盖结构和采集初始化均处于提示、退出保护内。
- **状态**：已修复
- **审查版本**：main / `52aa72e`

### 覆盖、命令与交接

- **已审查**：`connection.ts` 全文；`schema.ts`、`metadata.ts`、`temporaryPayrollSchema.ts`、`lookupSeeds.ts`；报账 `client.ts`、`migrate.ts`、`seed.ts`、001～036 全部 SQL、`register.ts`。沿链补读 `historySalarySchema.ts`、`worksheetColumns.ts`、main.ts 启动段及 mainLog 异常处理。对运行时 JSON 全量解析并生成实际表结构，核对表分类和元数据数量；未将逐个业务字段语义当作已审。已读生命周期测试、临时工资建表测试入口和对应迁移测试引用；复用上一批已读的表登记规则。
- **未审查 / 未执行**：未读取任何生产库、未核对实际两机 schema / 安装版本；未做真实旧版本全量升级、Electron 启动界面或磁盘满 / 断电实测；未执行 build / dist（审查禁止构建发布）、local-master-cycle（未改月结 / 工资写入）、本轮未重跑统一同步 harness（上一批通过，本批未改业务代码）。备份恢复详细行为留 B07，报账业务与发票迁移字段的完整业务口径留对应批次。
- **发现汇总**：P0 0、P1 0、P2 3、P3 0；确定 3（各自限于隔离验证范围）。全部待确认，无已修复声明。最需关注的是 -31 / -32 的启动故障保护，-30 仅在特定旧库升级中断时发生。
- **测试缺口**：工资一次性补列 / 回填中断重试；主启动报账 / 同步失败的门禁。现有生命周期测试对 SQL 连接采用 mock，不能代替真实升级恢复测试；本轮临时隔离验证未加入持久测试套件。
- **实际命令与结果**：`git status -sb`、`git log -2 --oneline`、`git diff --numstat`；`rg` / `Get-Content` 读取；`npm.cmd run typecheck`、`npm.cmd run test` 通过；3 次 `node -` 内存验证分别完成迁移首次 / 重跑及回填故障、启动回调故障注入、元数据组合建表 / 重跑。一次 rg 使用 Windows 不支持的路径通配表达式报路径错误，随后改为搜索实际目录完成核对，不影响测试结果。文档写完后执行 `git diff --check` 与状态检查。
- **范围外线索**：每日备份在结构升级之后且异步运行的时点交 B07；现存身份重复导致唯一索引无法创建时，仅告警并继续的后续写入保护交 B08 / B09核查，本批未证明业务绕过，不单报。用户不用自定义字段，资源元数据升级覆盖风险仍沿用原线索。
- **计划 vs 实际修改**：均只有 `docs/review-findings.md`；上一批记录完整保留。没有新增失败测试文件、改断言、安装依赖、修改版本、配置、结构或真实数据。
- **四层回滚**：代码、生产数据、配置、发布均无变更；本轮内存库在进程结束后消失。只撤回 B06 文档增量即可撤回本批记录，不回退上一批报告、不安装旧版。
- **提交 / 文档同步**：审查批次、汇总表、批次记录及本节已同步；未提交、未推送。未修复 P0/P1，不改 known-issues。下一批为 B07，待用户继续。

## B07 备份 / 恢复、实例路径与输出目录（2026-10-13）

### 快照、范围与基线

- 审查版本：`main` / `52aa72e`，应用 `2.6.51`。相对本地远端跟踪分支领先 1 个提交；未 fetch，不代表实时远端状态。
- 工作区原有本助手上一批追加的 `docs/review-findings.md`，以及用户上传的未跟踪 `Claude导出/`；用户明确要求继续 B07。本轮只继续追加报告，不修改、提交或清理其他内容；业务代码与版本文件没有未提交修改。
- 重新阅读审查规则、维护规则与架构，查询 known-issues 的备份历史问题。2026-08-16 的两个输出根恢复修复仍在，现有回归通过，不重复报告。历史记录仅作线索，以下结论均对照当前源码。
- 本轮执行 `npm.cmd run typecheck`：退出 0；`npm.cmd run test`：113 文件 / 882 用例通过，退出 0。没有启动应用、访问生产数据库或读取真实备份。

### 链路概览

| 入口 / 环节 | 写入路径、关卡与出口 |
|---|---|
| 设置页全量备份 | `SettingsDialog.vue:428` → `backup:create-full` → 保存对话框 → checkpoint → 顺序读取四个根目录 → 清单与 ZIP STORE → 保存 `.ljgzbackup`。创建接口受 `core.backup` 权限与授权保护；读取列表免授权，恢复需 `system.admin`。 |
| 每日自动备份 | `main.ts:563` → `runDailyAutoBackup`：启动时检查最近 24 小时的 `.sqlite`，必要时 checkpoint 后复制主库，保留最近 14 份。它不是全量备份，且发生在工资库初始化和年度递增之后；不能当作升级前安全快照。当前设置页只展示全量包，不展示这些数据库副本。 |
| 当前格式恢复 | 选择包 / 默认备份文件名 → 包大小限制 → 固定临时副本 → 清单路径、重复目标、完整大小及 SHA256、数据库条目校验 → 授权和确认 → 当前全量安全备份 → 关库、清目录、逐文件写回 → 恢复标记 → 延迟重启。包校验在清理前完成，但写回不是原子替换。 |
| 旧 `.zip` 恢复 | 统一入口确认授权 → 临时目录安全解压 → 检查数据库文件与单位身份 → 当前格式安全备份 → 复制业务文件及两个输出根 → 换库、重新初始化 → 返回统一入口写标记并重启。旧格式目录是合并复制，没有宣称与新格式完全相同的清理语义。 |
| 路径 | `payrollInstance.ts` 固定两套对称目录，报账 paths 复用工资路径。D 盘不可用不静默换盘。顶层工资数据保留期间目录，数据输出 helper 提供重名后缀；旧工资数据仅按期间回退读取。 |
| 恢复后的消费者 | 数据库包含业务表，也包含本机同步身份、游标与序号；同步密钥在 `data/sync/keys`，会随全量包恢复。补发推送从包外 userData 读取恢复时间。两条恢复后状态保护分别见 -33、-36。 |

### 业务规则、已验证保护与限制

| 规则 | 结论 | 依据与边界 |
|---|---|---|
| Output Directories：两个顶层输出根必须纳入备份 / 恢复 | 遵守 | `BACKUP_ROOT_KEYS` 与恢复根映射一致；新格式含根、迁移前老包不清空新增根、新包明确空目录时清空、旧 zip 两根回写均有现有通过测试。旧 `gzbzdata/工资数据` 也随 data 根纳入。 |
| Project Paths / Salary Import 1：固定实例根，不退到数据目录子路径 | 遵守 | 两实例路径来自同一份 shared 定义，报账监控复用 businessImportRoot；没有新增配置或修改实际目录。路径 helper 的单元测试随全套通过。 |
| 回滚说明：恢复前保留全量后悔药 | 正常路径遵守，异常保护不足 | 两格式都先生成当前格式安全包；生成失败会中止恢复。但包生成成功不等于已验证可恢复（-34），写回失败也不会自动回滚或封锁操作（-35）。 |
| 数据错误可能随同步扩散，恢复要交代两机处理 | 存在缺口 | 原机整库恢复沿用旧节点与旧序号，启动继续正常同步；未建立恢复后重建或隔离状态（-33）。这与用户“不需要跨机回收站恢复”无关，本条是同一台机器恢复自己的全量包。 |
| 补发恢复后转人工核实 | 异常时违反 | 标记存放 userData、排除在备份外是正确的，但写标记失败只日志警告，读取失败视为无标记（-36）。 |
| 版本单调、同步版本精确相等 | 本轮未改变；恢复兼容边界未充分验证 | 恢复只替换数据，不安装旧版本。清单记录 appVersion，但当前格式只检查备份 format/version，不阻止来自更高应用版本的库；本批未拿真实跨版本库升级 / 降级，不将其断言为必然损坏。 |
| 三表导入 / 月结规则 | 未新增绕过结论 | 全量恢复是明确确认的整库灾难恢复，不与普通导入混同；没有把“整库覆盖”本身作为违反清空本表规则的新发现。月结业务保持不动。 |

- `safeZip.ts` 全文核对：16 GiB 压缩包、10 万条目、单条 8 GiB、解压累计 64 GiB 的边界；惰性流式遍历、文件名检查、加密条目拒绝及声明大小校验。当前格式另验 SHA256、清单外文件、重复路径、必需数据库；旧格式先解到临时目录，`wx` 防重复覆盖。没有发现此前输出根白名单缺陷回归。
- 当前格式的校验只证明字节与清单相符，不证明 SQLite 可用。现有恢复测试把普通字符串当数据库并 mock 连接；因此其“数据库损坏”注释不能证明真实损坏库可通过应用恢复（-37）。
- 新建全量包仍把文件及最终 ZIP 放进内存，恢复流式化并不等于创建也流式化；未做大包压力测试，不虚报内存溢出。checkpoint 后直接复制 / 读库也未做真实 WAL 忙、并发 checkpoint 的一致性验证；不能把 checkpoint 调用存在当作已经验收在线备份一致性。

### R-GZ-20261013-33：恢复旧备份回退同步序号，新修改可能被对端当成已接收而跳过

- **类型 / 模块**：缺陷；B07 整库恢复与同步状态衔接。
- **位置**：`backup.ts:266`–`:287`；`globalBackupService.ts:174`–`:181`、`:231`；`sync/syncIdentity.ts:57`–`:64`；`sync/syncCapture.ts:177`–`:182`；`sync/syncEngine.ts:444`–`:453`、`:705`–`:720`、`:854`–`:878`、`:1502`–`:1520`；`shared/sync/changeLog.ts:32`–`:34`（以上 main 文件均在 `app/src/main/services/` 下，globalBackupService 在 `app/src/main/reimbursement/services/` 下）。
- **触发条件**：A、B 已配对。A 备份时本机序号为 10；之后 A 的 11～20 已被 B 接收。A 恢复自己的该备份，再新增一条业务记录，采集序号重用 11；两机仍按原配对继续同步。
- **影响**：若新变更发到 B，B 用 `nodeId#sequence` 查已接收台账，把不同业务内容直接记为 skipped，无冲突、无写入；如果先收到 B 的高位确认游标，A 的 `sequence > peerCursor` 导出条件还可能直接过滤这些新修改。A 有新数据、B 没有，不能靠普通重复同步补齐。
- **证据**：全量恢复原样替换 SQLite，未重置 / 隔离同步；`ensureLocalSyncNode` 发现 self 行直接复用。启动按原 paired / complete 状态恢复采集，恢复标记只被补发服务读取。对实际 `formatChangeId` 与 `applyIncomingChanges` 做内存转译，替换数据库访问为已有 `node-A#11` 回执，传入另一条全新 UID 的 sequence 11 插入，返回 `{applied:0, skipped:1, conflicts:0}`。
- **反证**：没有配对、备份后没有已发送序号，或人工正确重建首次同步时不满足该例条件。同步去重本身是正确保护，问题是恢复没有改变其前提。已有“重建首次同步”接口，但恢复流程不调用、不提示，也不能未经调查自动重建或覆盖对端。未做两台实际实例的完整恢复联测。
- **把握程度 / 优先级**：确定（代码链与接收函数隔离验证）；P1，恢复后正常业务修改可能被静默漏传。未声称当前两机已丢数据，也不把可人工重建等同于无法恢复。
- **如何证明**：修复轮用两个脱敏库做“备份 A → 同步若干条 → 回退 A → 新增 / 修改 → 再同步”，同时覆盖先收到高位 ACK 与先发送新变更，验证新内容不被跳过。
- **修复方向**：将整库恢复纳入同步恢复协议，在明确校准两机状态前禁止沿用回退的增量序号继续业务同步；具体恢复策略涉及引擎与真实数据，须另行调查确认。
- **修复轮复查（2026-10-15）**：不能通过简单抬高本机序号解决，因为恢复库不知道对端已接收的真实最高位；也不能自动清空配对并覆盖对端，因为另一台可能含备份之后的有效数据。安全方案需要在“恢复后强制重建首次同步”与“两机校准后保留哪一端新增数据”之间做业务选择，并明确哪台作为权威端。该项涉及真实数据恢复与同步协议，本轮记录后跳过，禁止用猜测策略自动改写两机状态。
- **状态 / 审查版本**：已修复（2026-10-15）；恢复成功后在备份范围外留下持续标记，普通同步和自动同步均拒绝运行，页面明确要求两台电脑分别重建，并由人工选择数据完整的一端作为基准端。只有本机完成“重建首次同步”后才解除阻止；不自动抬高序号或覆盖另一台数据。恢复至重建期间页面同时要求暂停普通业务，避免新录入内容在选择另一端为基准时被覆盖。尚未使用两台生产实例做破坏性恢复联测；main / `52aa72e`。

### R-GZ-20261013-34：打包读取后文件变大，备份仍报成功但自身恢复大小校验失败

- **类型 / 模块**：缺陷；B07 当前格式打包。
- **位置**：`app/src/main/services/backup.ts:393`–`:405`、`:438`–`:451`、`:485`–`:494`、`:340`–`:349`；`SettingsDialog.vue:431`–`:434`。
- **触发条件**：打包期间，已读入的业务文件在随后的 `stat` 前被写入并改变长度；例如仍在运行的业务操作或数据库 checkpoint 使主库增长。备份不冻结业务写入，两个 await 之间可发生变化。
- **影响**：ZIP 内容 / SHA256 来自旧 buffer，清单 sizeBytes 来自新文件，打包仍返回成功；后来恢复被自己的大小校验拒绝。恢复前自动安全备份也复用同一函数，不能仅凭返回成功认定后悔药有效。
- **证据**：实际 backup.ts 在内存 VM 运行，文件系统完全用 Map 模拟，数据库与 Electron 为 stub；在读取虚构数据库后、stat 前追加内容。创建返回 databaseIncluded=true，恢复同包报“全量备份包文件大小校验失败：salary-system.sqlite”，尚未调用关库 / 清理。正常对照包可往返恢复两个输出根。
- **反证**：源文件稳定时无此问题；恢复预校验正确拒绝坏包，尚未清理当前数据。此验证只证明长度 / 内容不同快照的确定缺陷，不等于已证明真实 SQLite 在线复制损坏、WAL 数据丢失或所有备份不可用。
- **把握程度 / 优先级**：确定（故障注入）；P2，特定并发窗口生成不可用备份，当前数据仍在，可重新备份。
- **如何证明**：保留实际打包与恢复校验的回归，注入 readFile 与 stat 之间长度变化；进一步用脱敏库覆盖备份期间业务写入和 WAL checkpoint。
- **修复方向**：清单元信息应来自实际打包字节，并为数据库和其他可变文件取得稳定快照；安全备份被用于后续破坏性恢复前要确认可用。核心备份修改另行确认。
- **修复记录**（2026-10-15）：每个清单条目的大小与哈希现在都从已经读入、实际写入 ZIP 的同一份字节计算，不再把稍后 `stat` 到的文件大小混入清单。即使源文件在读取后继续增长，包内内容和清单仍自洽；文件时间仍只用于 ZIP 展示时间。回归验证清单大小和哈希均来自同一缓冲内容。
- **状态 / 审查版本**：已修复；main / `52aa72e`。

### R-GZ-20261013-35：恢复中途写盘失败留下半恢复状态，没有回滚或维护状态保护

- **类型 / 模块**：缺陷；B07 恢复错误处理。
- **位置**：`app/src/main/services/backup.ts:266`–`:301`、`:363`–`:378`；旧格式同类流程 `app/src/main/reimbursement/services/globalBackupService.ts:218`–`:251`；`SettingsDialog.vue:442`–`:453`；`db/connection.ts:123`–`:136`。
- **触发条件**：包预校验与安全备份都成功，已经清理当前业务目录并写回一部分文件，下一文件因为磁盘满、权限或占用而写入失败。旧格式也可能在覆盖部分文件后失败。
- **影响**：当前目录处于缺文件 / 新旧混合状态，错误只回到页面显示，finally 只清理临时副本；没有回滚、失败退出或维护模式。恢复前包还在，但须人工选择再恢复。导入监控 / 自动同步没有被停止或挂起，后续操作存在继续访问半恢复数据的风险；具体并发损坏后果未联测。
- **证据**：实际 backup.ts、Map 文件系统与真实内存 ZIP / 流管线，注入写“数据输出/report.xlsx”失败。返回 injected write failure；当前独有文件已消失、目标输出文件不存在，安全包仍有 1 份，轨迹只有 closed，没有恢复标记或重启调度。正常对照有 closed → marked → restart scheduled。页面 catch 仅报错、finally 恢复按钮状态。
- **反证**：哈希 / 路径 / 包损坏会在清理前拦截，不属于此条；安全备份没有被清理，可用于人工还原，故不报不可逆丢失。没有启动真实 watcher 验证竞态，旧格式失败分支仅静态核对，不冒充已执行其故障注入。
- **把握程度 / 优先级**：确定（新格式半恢复状态）；P2，异常恢复失败但有安全包；后台再次写入的后果为待验证风险。
- **如何证明**：在各写回阶段注入失败，断言自动回滚成功或进入明确禁止业务写入的维护状态，并提供安全包位置；联测后台导入 / 同步不会在恢复窗口重开库。
- **修复方向**：恢复期间统一阻止业务写入，写回失败必须有可验证的回滚或维护状态与明确恢复步骤；不能只提示错误就回到普通操作。不得为绕过失败删除安全备份步骤。
- **修复轮复查（2026-10-15）**：安全修复必须同时覆盖当前格式、旧 ZIP、数据库连接、五个业务根和后台任务。逐文件写回失败后自动用“恢复前安全包”覆盖，仍可能在第二次写盘时再次失败；仅退出程序则需要一个跨重启维护标记和专用恢复路径。两者都改变灾难恢复流程并跨多个核心模块。本轮记录后跳过，等待选择“自动回滚一次，失败转维护”或“直接转维护并人工选择安全包”。
- **状态 / 审查版本**：已修复（2026-10-15）；当前格式和旧 ZIP 的写回失败都会立即使用本轮恢复前安全备份自动回滚。回滚成功后重启并报告原恢复失败；回滚仍失败则记录安全备份路径和错误，退出程序，后续启动停在维护提示，不再初始化数据库、导入监控或同步。安全备份恢复能力已有实际包回归；未在两台生产实例做磁盘满等破坏性联测；main / `52aa72e`。

### R-GZ-20261013-36：恢复标记写入失败只记警告，补发防重复可能按未恢复放行

- **类型 / 模块**：缺陷；B07 恢复标记。
- **位置**：`app/src/main/services/restoreMarker.ts:18`–`:35`；`backup.ts:669`–`:676`；`monthly-payroll/salaryPushPreparation.ts:37`–`:39`、`:61`–`:67`；`app/src/shared/backpayPushLedger.ts:43` 起。
- **触发条件**：恢复的备份早于本期补发上传记录；本期补发实际已上传，但恢复后的数据库不知道。恢复成功后 userData 标记文件因权限 / 写入错误无法保存，且不存在能覆盖本期的旧标记；也包括已有标记读取 / 解析失败被当作 null。
- **影响**：恢复仍按成功重启。补发判断拿到 null、库内没有上传结果时，无法知道恢复过，失去“恢复后本期补发必须转人工”的防重复保护。不是说恢复动作自己上传或必然重复发款；需要用户随后再次上传该补发才触发业务风险。
- **证据**：实际 restoreMarker 模块使用虚拟 fs 注入 EACCES，mark 调用不抛错、仅警告一次；read 返回 null。实际 `decideBackpayPushBlock` 输入本期、空结果和该 null，返回 undefined（不拦截）。业务推送准备真实使用这两个函数。
- **反证**：标记可正常读写时已有保护；恢复库仍保留逐文件成功 / unknown 结果，或命中旧版整体推送记录时，其他关卡仍会挡住。没有连接门户、没有上传操作。
- **把握程度 / 优先级**：确定（隔离函数组合）；P2，特定标记存储故障下的保护失效。实际重复上传后果未联测，不上调为已发生金额错误。
- **如何证明**：对恢复完成流程和补发准备做标记写失败、读失败、坏 JSON、正常标记的回归；断言无法确认恢复状态时不得自动放行补发。
- **修复方向**：将恢复标记视为业务安全状态，持久化失败不能仅记日志后宣布正常；无法读取和从未恢复应可区分，并保守转人工。不能删除防重复门禁。
- **修复轮复查（2026-10-15）**：单独把写标记改成抛错，会发生“业务数据已恢复但未重启、下次启动仍无标记”，不能独立闭环；把所有缺失标记都按恢复处理又会永久阻断从未恢复过的正常用户。该项必须与 -35 的维护状态和恢复完成提交点一起设计。本轮记录后跳过，不用吞错或默认值继续掩盖状态。
- **状态 / 审查版本**：已修复（2026-10-15）；当前格式和旧 ZIP 均在安全备份成功后、覆盖任何业务文件之前持久化恢复标记，标记写入失败会直接中止恢复并保留当前数据。标记提前成功但后续恢复失败时会保守地继续要求补发人工核实和同步重建，不会错误放行；main / `52aa72e`。

### R-GZ-20261013-37：数据库无法启动时没有可用的应用内恢复路径，恢复服务也依赖当前库正常

- **类型 / 模块**：缺陷；B07 灾难恢复可达性。
- **位置**：`app/src/main/main.ts:537`–`:548`、`:567`；`app/src/main/services/backup.ts:266`、`:381`–`:394`、`:570`–`:577`；`app/tests/unit/fullBackupRestore.test.ts:45`–`:51`、`:146` 起。
- **触发条件**：当前 SQLite 文件已损坏到 getDatabase 初始化失败，但手里有完整、正确的备份包。
- **影响**：启动弹框要求“从备份恢复后重试”并退出，恢复 IPC 尚未注册，用户无法进入现有恢复页面。即便单独调用恢复函数，也要先 getDatabase / checkpoint 生成当前安全备份，坏库会再次中断；因此需要应用外人工救援，不能把现有恢复入口当作该场景已覆盖。
- **证据**：工资库 await 失败后 return 位于 registerAppIpc 之前；恢复前安全备份无损坏库旁路。现有“模拟灾难”测试只是写字符串“已损坏”，同时 mock getDatabase / exec 为成功，不能覆盖真实打开失败。搜索现有 docs 与入口未找到离线恢复步骤。
- **反证**：可正常打开数据库的误操作回退不受影响；文件仍可能由维护者离线抢救 / 还原，不等于备份内容丢失。工资库失败停止启动本身是正确保护，不建议移除；只读审查没有实际破坏库或启动应用。
- **把握程度 / 优先级**：确定（代码路径）；P2，有维护者离线替代办法，但面向用户的灾难恢复路径不完整。
- **如何证明**：修复轮用脱敏损坏库和有效备份验证启动恢复路径；确认损坏原件仍留底、包先预检、授权与路径校验仍在，不读取真实损坏库做实验。
- **修复方向**：先明确并验证受控的离线救援步骤，保留损坏原件后恢复；若拟新增应急恢复入口，按功能冻结规则另行确认，不在审查中直接加功能。
- **修复轮复查（2026-10-15）**：新增“数据库打不开时恢复”的启动入口属于新的应急工作流，触发功能冻结；同时必须先保留损坏原件、校验备份、验证授权和恢复失败回退。当前没有已授权的新增入口方案。本轮保留现有失败即退出保护，记录后跳过。
- **状态 / 审查版本**：已修复（2026-10-15）；数据库启动失败及维护状态提供当前格式 .ljgzbackup 应急恢复；候选库只读完整性检查与本机授权单位核对均在覆盖前完成，原数据库及 WAL 原样留底，写回失败还原原件并保持维护状态。旧 ZIP 的应急恢复不支持，正常启动后的旧 ZIP 恢复仍保留；main / `52aa72e`。

### 覆盖、验证与交接

- **已审查**：B07 九个计划文件全文（SettingsDialog 仅备份段），当前格式 6 项恢复测试、旧格式输出恢复测试；沿链核对 IPC 注册 / 策略、主启动和连接关闭 / 重开、同步身份 / 序号 / ACK / 去重 / 启动恢复、导入 watcher 启停、补发标记消费与判定。两个输出根相关历史修复现状已核对。
- **未审查 / 未执行**：不读生产库、真实包、两机密钥或运行配置；不启动应用。未做真实 Electron 文件锁 / 磁盘满、WAL 竞争、跨机 safeStorage 解密、跨实例绝对路径重映射、大包内存压力或全量双机回退联测；这些不算已验证。未逐个展开所有输出文件生产者，业务文件命名由后续模块批次审查。
- **隔离验证边界**：3 次 `node -` 命令仅内存转译当前源码；虚拟文件系统完全是 Map，没有创建、删除磁盘业务文件或 SQLite 数据库。备份验证的 ZIP 访问适配器只读自产小型内存 ZIP，保留实际清单校验 / 写回控制流；它不代替现有 safeZip 实现的安全测试。同步先用等价测试键 mock 验证分支，再用实际 formatChangeId 的 `#` 编码复核，结果相同。没有将临时验证加入或修改持久测试套件。
- **发现汇总**：P0 0、P1 1、P2 4、P3 0；确定 5（各自限于注明的代码链 / 隔离范围）。最需关注 -33 恢复后的同步身份连续性，之后是 -34 安全包可用性和 -35 恢复失败的业务保护。全部待确认，未修复。
- **实际命令**：`git status -sb`、`git log -1 --oneline`、`rg` / `Get-Content`；`npm.cmd run typecheck` 与 `npm.cmd run test` 均退出 0；上述 3 次内存 node 验证退出 0。一次组合搜索误用了不存在的 services/sync/changeLog.ts 与 services/autoSync.ts，已通过 rg --files 找到 shared/sync/changeLog.ts 与 services/sync/autoSync.ts 完成核对。文档完成后执行 `git diff --check` 和状态检查。
- **未执行检查及原因**：build / dist 按只读审查规则不运行；未改月结 / 工资写入，不运行 local-master-cycle；未改同步引擎，不重复上一批次的同步 harness。lint 当前未配置。
- **测试缺口**：真实 SQLite 备份 / 恢复可用性；备份输入变化；恢复失败与并行业务互斥；恢复旧库后的两机序号；标记写入 / 读取失败。现有 mock 恢复测试通过不能覆盖这些风险。
- **范围外线索 / 未定论边界**：跨机器恢复带走 safeStorage 加密密钥后能否解密、绝对路径是否可用尚未实测，不重复报同步缺陷；更高应用版本的包能否安全回退未做兼容矩阵。架构文档仍把实例2安装目录写成业务根、把 integrated 主本写成上游一体化，与当前 AGENTS / 代码有旧描述，交文档维护批次，不在本轮改。
- **计划 vs 实际修改**：均只有 `docs/review-findings.md`；代码、测试、数据库结构、版本、依赖与实际数据不动。无本轮修复提交，未提交、未推送。
- **四层回滚**：代码、生产数据、配置、发布均无改动，无对应回滚操作；报告可单独撤回本轮 B07 增量，必须保留此前 B04～B06 记录。没有安装旧版或回退应用版本。
- **文档同步 / 下一步**：批次表、发现汇总、批次记录与本节同步；未修复 P0/P1，不更新 known-issues。B07 完成，累计 7/37 批；下一批 B08 导入识别与导入监控，待用户继续。上述均为技术缺陷，不需要用户先重新决定既定业务口径；修复方案仍按维护流程另行确认。

## B08 导入识别与分流（2026-10-13）

### 快照、边界与基线

- 审查版本：`main` / `52aa72e`，应用 `2.6.51`。相对本地 origin/main 领先 1 个提交；未 fetch。开始时只有上一批本助手追加的 `docs/review-findings.md` 和用户上传的未跟踪 `Claude导出/`，无业务代码或版本号未提交修改；按用户明确“继续 B08”保留并追加。
- 本轮计划 / 实际写入均只有本报告。沿用已读审查、维护、架构规则；重新核对导入文档、known-issues 的别名劫持与成功 0 行条目，以及 B02 已报问题，避免重复。参考月度工资技能的识别核对清单，其旧目录不适用于本仓库，以当前 AGENTS.md 为准。
- `npm.cmd run typecheck` 退出 0；`npm.cmd run test` 113 文件 / 882 用例全部通过，退出 0。测试含现有 worksheetInference、monthlyPayrollWorkbookClassification、portalDownloadClassifier、readExternalWorkbook、sheetjsCompatibility。

### 链路概览

| 入口 / 阶段 | 路由、关卡与出口 |
|---|---|
| 固定导入根 | `startExcelImportWatcher` 复用当前实例 importFolder，忽略自定义目录参数；只监听根目录 add，忽略 Excel 临时文件和已处理目录，支持 xlsx / xls / csv。启动另扫已有文件；队列串行、路径去重与稳定性等待。 |
| 自动分流 | 发票登记工作簿让报账模块处理 → reservedWorkflowWorksheetName 保留专项文件 → inferWorksheet 推断目标 → 三张工资表 integratedAutoConfirm=true，其他表 false → 成功 / 失败移动到中文子目录并留日志。导入期间 markSyncBusy 阻止自动同步插入。 |
| 工资源 / 社保 / 个税 | 前 80 行内容样本，工资源要求公办在职 sheet、工资列及证件行；税 / 社保按期间、金额、项目等列。临时人员按养老个人 / 养老单位等列；调资简表、房补基数、人员明细等按内容保留。年度专项存在文件名短路，见 -38。 |
| 工作表推断 | 元数据字段签名、首 sheet 前 30 行最佳表头，多级表头按标题配置。当前 fileNameAliases 是空数组；工资类别逐行收集目标，多目标拒收；退休 / 离休 / 其他 / 遗属 / 遗补进入退休路径，再按备注一拆分。 |
| 真实读行 / 写入前 | readWorkbookRows 重新读文件，选择目标同名 sheet 或首 sheet；多级表头用专用配置，普通表按首行（与推断不一致，见 -39）。期间、换表冲突、三表只增不改仍由 excelImport 和共享规则保护；这些写入语义沿用 B02，未重复深审。 |
| 门户下载 | 先落下载暂存 → classifyPortalDownloadWorkbook 看 sheet、表头、人员及期间 → 当期工资 / 普通表释放到监控根，历史工资保留，未知文件待确认；预算被识别后移入“待确认”且不入库，提示交外部脚本。住房账号按内容识别后补 grxxlist 前缀，给下游旧名称规则使用。 |
| 解析边界 | readExternalWorkbook 先限文件大小，最多两个 worker 同时解析；worker 限内存 / 超时，按文件描述符检查读取长度，检查 ZIP 条目与解压规模。解析失败返回错误；分类缓存对错误的处理另见 -40。 |

### 业务规则对照与反证

| 规则 | 结论 | 证据与边界 |
|---|---|---|
| Salary Import 1：固定实例根、中文成功 / 失败目录 | 遵守 | watcher 使用当前 paths，depth=0，归档到已导入 / 导入失败；未访问实际目录。 |
| Salary Import 2–4：按内容识别，明细不得误扣为专项 | 部分违反 | 正常六类样本与现有回归通过，但前置年度专项名称规则绕过内容识别（-38），临时读取失败也会影响保留（-40）。 |
| Salary Import 5：工资类别决定去向 | 正常单 sheet 路径遵守 | 退休 / 离休 / 其他类进入退休路径，在职类进入在职；collectSalaryWorksheetTargets 看数据列全部非空类别，混合目标拒收。缺类别 / 多 sheet 的边界未作真实导入验收。 |
| Salary Import 6：其他工资由退休备注一拆分 | 遵守配置 | splitConfigs 与既有测试一致；本批样本识别为退休路径，未调用实际数据库拆分写入，不把纯配置检查说成入库联测。 |
| Salary Import 7：文件名别名只是候选 | inferWorksheet 本身遵守；整个前置链仍有问题 | fileNameAliases 当前为空，内容验真分支保留；-38 来自 watcher 专项判断，不是旧 alias 修复回归。 |
| Clean-Build 4：识别硬编码、不得变为用户映射 | 遵守 | 识别配置仍在代码与固定元数据；无用户映射或新格式扩展。 |
| 成功 0 行必须有明确跳过原因 | 不能以 rowCount=0 一概报错 | 三表重复数据按只增不改跳过，describeAppendOnlyResult 会说明原因，属已有业务口径。空表头直接文件还受期间检查；未发现可据本批证据单报的静默 0 行新缺陷。 |
| 预算功能删除 / 两数据源并存 | 功能入口未恢复 | 预算仍不自动入库；工资表源与一体化明细两条路都存在。预算落“待确认”与 AGENTS 所写“下载待识别”的具体子目录有差异，保留文件且无业务写入，本批作为文档核对线索，不上升为预算模块恢复。 |

**正常样本对照**：用当前真实元数据与内存虚构工作簿调用实际分类函数：工资源 → salary / 工资报账；个税 → tax / 工资报账；社保 → social / 工资报账；在职 → 在职工资、不保留；退休 → 退休工资、不保留；遗属且备注一非空 → 退休路径、不保留。实际写入被 stub，不触碰 SQLite。仓库 fixtures 目前只有业务 JSON，没有六类现成 XLS/XLSX；读取了 fixtures README 与月度样例说明，未把它说成已执行 Excel 样本全链路回归。现有单元测试自建虚构工作簿的路径已随全套运行。

### R-GZ-20261013-38：专项文件名前置规则截走真实工资明细，同内容改名后不再自动导入

- **类型 / 模块**：缺陷；B08 监控分流。
- **位置**：`app/src/main/services/excelImportWatcher.ts:195`、`:567`–`:600`、`:851`–`:853`、`:883`–`:903`。
- **触发条件**：真实在职 / 退休工资明细放到监控根，但文件名以 grxxlist 开头，或包含“正常工资薪金所得”“参保职工列表模板”等年度专项词；即便内容不符合专项模板也会命中。
- **影响**：inferWorksheet 本可识别的工资明细被直接 return 保留，既不入库也不显示失败。文件名决定是否导入，违背工资明细按内容分类的约定；月度源文件碰到这些名字也可能不再出现在月度来源识别中。
- **证据**：实际 watcher 模块、推断模块、真实元数据和同一份内存工资明细；入口 importExcelFileUnguarded 的入库函数替换成计数 stub。plain.xlsx 推断在职工资、commit 调用 1 次；grxxlist工资.xlsx / 正常工资薪金所得-明细.xlsx 仍推断在职工资，但 reserved=社保个税、commit 调用 0 次。
- **反证**：门户住房账户下载经内容确认后主动加 grxxlist 前缀，是当前正常链路，不能删除此兼容流程；普通文件名工资明细能正确导入。问题是这些标记对任意用户文件都有效、没有内容复核，不是要求取消年度专项保留。未实际入库。
- **把握程度 / 优先级**：确定（隔离控制流）；P2，可通过正确命名或手动入口绕过，但静默截留会让用户以为文件已处理。
- **如何证明**：同一份明细和月度源文件各自改名为所有保留关键词，验证目标不变；再用真实结构的年度专项样本验证仍保留。
- **修复方向**：专项名称只作候选，按内容验证后决定保留；优先消除对已确认工资明细的劫持，不改变既定三表写入规则。涉及导入识别，修复方案须另行确认。
- **状态 / 审查版本**：已修复（2026-10-15）；监控分流先按内容确认是否为在职 / 退休 / 其他工资明细，再应用年度专项候选规则。新增 `grxxlist`、`正常工资薪金所得`、`参保职工列表模板` 三种误导文件名回归；类型检查、119 个测试文件 / 907 个用例、本地主本 3 个文件 / 28 个用例及构建均通过。main / `52aa72e`（工作区未提交）。

### R-GZ-20261013-39：推断能找到标题下的表头，读行却固定第一行，已识别工资表仍被拒绝

- **类型 / 模块**：缺陷；B08 识别与读行衔接。
- **位置**：`app/src/main/services/worksheetInference.ts:179`、`:217`–`:233`；`app/src/main/services/excelWorkbookRows.ts:128`–`:141`；`app/src/main/services/excelImport.ts:305`。
- **触发条件**：普通一体化明细首行是标题，第二行或前 30 行内是完整字段表头，且不是已有 multiRowConfig 的专用表。
- **影响**：推断返回正确工资表，真正导入却把标题当字段，报“系统未登记字段”，甚至提示把标题新增到字段结构；文件最终进入导入失败。识别承诺支持的表头位置没有传递到读取环节。
- **证据**：内存工作簿首行“一体化工资明细”，下一行来自真实在职工资元数据，后面一条虚构数据。实际 inferWorksheet 返回在职工资；实际 readWorkbookRows 抛错“新增字段：一体化工资明细”，还建议去字段结构新增。本批未新增字段、未修改输入文件。
- **反证**：普通表头在第一行的文件正常；乡镇补贴 / 在编人员多级表头有专门配置，不受此例影响；字段校验正确阻止错列数据入库，因此不报工资金额已写错。
- **把握程度 / 优先级**：确定（实际函数对照）；P2，有去掉标题行的手工办法，但识别 / 解析不一致且错误引导不准确。
- **如何证明**：对同一合法明细分别放在首行 / 标题后，验证识别与真实读行均得到同样记录，且未知业务字段仍被拒绝。
- **修复方向**：让推断和解析共享已确认的 sheet / 表头位置，或在识别阶段明确拒绝不支持的结构；不要靠放开未知字段校验掩盖错误。
- **状态 / 审查版本**：已修复（2026-10-15）；普通工作表读取与识别共用前 30 行最佳表头定位，从找到的表头开始解析，未知字段校验仍保留。新增标题行后合法表头和未知字段拒绝回归；类型检查、120 个测试文件 / 909 个用例、本地主本 3 个文件 / 28 个用例及构建均通过。main / `52aa72e`（工作区未提交）。

### R-GZ-20261013-40：工作簿临时读取失败被缓存成不匹配，故障消失后仍不重试识别

- **类型 / 模块**：缺陷；B08 工作簿特征缓存。
- **位置**：`app/src/main/services/excelImportWatcher.ts:627`–`:650`、`:721`–`:732`；消费者 `:567`–`:600`、`:473` 起。
- **触发条件**：第一次样本解析因临时占用或 worker 超时失败，随后故障消失，但文件大小与 mtime 不变。该文件仍在缓存有效路径内。
- **影响**：失败被当成“各类特征全为 false”的成功识别结果缓存，后续轮询 / 重试不再读取。合法月度源文件可能从自动来源列表消失；监控分流还可能继续走普通导入而失败，不再为专项保留。后者是代码路径推断，未跑真实 watcher 移动联测。
- **证据**：内存转译实际 getWorkbookFacts、computeWorkbookFacts、readWorkbookSample 和分类 helper，首读注入 transient sharing failure，次读已可正常返回工资源。首 / 次调用 looksLikeSalary 均 false，读取次数均为 1；仅修改模拟 mtime 后第三次调用才返回 true。
- **反证**：成功解析的缓存有性能价值；大小 / mtime 改变、缓存被路径清理或进程重启后可重新识别。不是所有短暂读取错误都永久失效，持久坏文件也应继续报错。
- **把握程度 / 优先级**：确定（缓存机制）；P2，有重新保存 / 重启等替代办法，但自然重试无法恢复识别。
- **如何证明**：首次读取失败、同签名第二次成功应重新解析；同时验证确实不匹配但读取成功的文件仍可正常缓存。
- **修复方向**：区分“读失败”与“成功读取但不匹配”，失败不得按同一策略长期缓存，可有限重试并明确提示。
- **状态 / 审查版本**：已修复（2026-10-15）；工作簿读取失败不再缓存为空特征，后续判定会立即重试；成功读取但不匹配仍正常缓存。新增同一文件签名下先失败后成功的回归；类型检查、121 个测试文件 / 910 个用例、本地主本 3 个文件 / 28 个用例及构建均通过。main / `52aa72e`（工作区未提交）。

### R-GZ-20261013-41：GBK CSV 的兼容测试指定编码，真实导入未指定，中文被读成乱码

- **类型 / 模块**：缺陷；B08 外部工作簿读取。
- **位置**：`app/src/main/services/worksheetInference.ts:160`；`excelWorkbookRows.ts:16`；`excelImportWatcher.ts:23`、`:723`；`readExternalWorkbook.ts:36`–`:39`；`app/workers/workbook.cjs:38`；`app/tests/unit/sheetjsCompatibility.test.ts:28`–`:35`。
- **触发条件**：监控或手动导入 Windows 常见 GBK CSV（当前扩展名明确支持 csv），包含中文表头与文本。
- **影响**：默认解析将中文解成乱码，内容推断无法匹配字段；已指定工作表的导入也会遇到未知字段。用户拿到的是合法 CSV，却无法通过正常导入，现有兼容测试的通过不能覆盖该入口。
- **证据**：用现有测试的固定 GBK 虚构字节，在真实 workbook.cjs worker 内解析，不写文件。与实际调用一致的 `{cellDates:false,type:'buffer'}` 返回乱码表头；加 codepage:936 返回“姓名 / 金额”与正常中文。入口没有设置或自动检测该编码，测试则显式传了 936。
- **反证**：XLS/XLSX 与正常支持编码的 CSV 不受此例影响；该库在显式指定正确编码时可读，不能说解析库完全不兼容中文。另存为可支持的格式可绕过。没有解析任何真实人员 CSV。
- **把握程度 / 优先级**：确定（真实 worker 对照）；P2，已有 CSV 兼容路径的局部失败，不是要求新增导入格式。
- **如何证明**：通过实际 inferWorksheet / readWorkbookRows 入口读取固定 GBK CSV，断言中文、证件文本与金额不变；同时覆盖 UTF-8 / BOM，避免强制 GBK 反而破坏已有文件。
- **修复方向**：在统一外部读取层明确 CSV 编码识别 / 回退策略，让入口与测试使用同一路径；不要仅在测试里指定编码来证明兼容。
- **状态 / 审查版本**：已修复（2026-10-15）；统一外部工作簿读取 worker 对未显式指定编码的 CSV 先验证 UTF-8，非 UTF-8 回退 GBK，UTF-8 BOM 继续交给解析库处理。新增 GBK、UTF-8、UTF-8 BOM 回归；类型检查、121 个测试文件 / 912 个用例、本地主本 3 个文件 / 28 个用例及构建均通过。main / `52aa72e`（工作区未提交）。

### R-GZ-20261013-42：导入识别文档仍要求拒绝工资明细回灌、通过初始化清空，与当前规则相反

- **类型 / 模块**：文档不一致；B08 维护指引。
- **位置**：`docs/import-classification.md` 的“监控流程”“一体化工资数据的受控初始化”“工作表推断”章节。
- **触发条件**：维护者按该文件修复识别 / 分流；AGENTS.md 又将其列为修改前应读文档。
- **影响**：文档称工资明细应移入失败、不通过监控入库，并称初始化备份后清空；实际规则是直接追加导入、三表非空只增不改，初始化先要求全空，整体替换必须用户单独清空。照旧文档实现可能撤销已确认保护。
- **证据 / 反证**：当前 watcher 的 integratedAutoConfirm=true 路径与当前 AGENTS.md 一致；fileNameAliases 也早已为空，而文档仍称保留预算 / 年报别名。AGENTS.md 优先级更高，现有代码未因文档描述而恢复旧行为；本条不是现有数据损坏。
- **把握程度 / 优先级**：确定；P3，维护文档风险，当前功能以代码和 AGENTS 为准。
- **如何证明**：逐条对照该文档与现行分流、三表导入和初始化准入规则。
- **修复方向**：单独按现行规则更新说明，保留历史变更原因；不得反向改代码迁就旧文档。本轮只记录，未修改该文件。
- **修复记录**（2026-10-15）：`docs/import-classification.md` 已改为监控器经期间与换表检查后自动入库、空表全量 / 非空只增不改、初始化要求三表全空且不自动清空，并删除文件名别名参与工资分类的旧说法。
- **状态 / 审查版本**：已修复；main / `52aa72e`。

### 覆盖、验证与交接

- **已审查**：excelImportWatcher、worksheetInference、excelWorkbookRows、portalDownloadClassifier、readExternalWorkbook、excelIo 全文；关联 worker 与外部文件限制、main 下载路由、月度工具归一化、简表识别、人员经费表判定，excelImport 的读行 / 分流 / 护栏 / 日志衔接及指定测试。salaryImportWorkbook.ts 的入口与函数清单核实后确认它是回传生成器，当前没有计划所称的“专项源文件判定部分”；其金额 / 模板生成留 B10，不虚报本批完整审查。
- **反证与不单报线索**：曾用“首 sheet 在职、同名后 sheet 退休”的样本尝试证明读错 sheet，但真实读行被“应发工资小计”未知字段拦下，未证明错表写入，不报告确定缺陷。waitForImportWatcherFileResult 只按文件名查旧结果，但全仓只找到定义、没有调用，按死路径线索不报现有误通知。稳定等待超过 30 秒返回 true、归档 rename 异常吞掉的后果未做实际导入联测，不宣称已经截断导入或重复写入。
- **未执行 / 未覆盖**：未启动真实 chokidar / Electron、未读生产目录或真实工作簿、未做数据库提交与实际退休拆分；没有变更识别规则或业务代码，因此不做 build / dist（审查规则禁止）及 local-master-cycle。无现成六类 workbook fixtures 的完整流水线验收；不把内存分类矩阵当成实际导入回归。门户 HTTP、发票解析与后续工资计算仍归各自批次。
- **实际命令与诊断**：`git status -sb`；`rg` / `Get-Content`；`npm.cmd run typecheck`、`npm.cmd run test` 均退出 0。4 次 `node -`：首个完成六类分类、改名对照、标题行验证，之后在多 sheet 反证场景因未知字段退出 1；首个缓存提取脚本漏取带类型注解的变量，报 ReferenceError、退出 1，修正 AST 提取后重跑退出 0；真实 worker GBK 编码对照退出 0。前两次诊断错误未当作业务失败或测试套件失败。脚本仅内存转译 / 虚构 workbook，未保存临时脚本、修改测试或写数据库。最后执行文档差异与状态检查。
- **发现汇总**：P0 0、P1 0、P2 4、P3 1；确定 5，均限于注明的代码对照 / 隔离验证。重点是 -38 文件名劫持、-39 表头位置衔接、-40 失败缓存；-41 是输入兼容问题。全部待确认，没有已修复声明。
- **测试缺口**：保留关键词与真实工资内容冲突；非首行表头的端到端读行；失败样本不缓存；真实调用默认参数的 GBK CSV 兼容。现有测试为正常单 sheet、纯配置与显式编码提供保护，但未覆盖这些组合。
- **计划 vs 实际 / 回滚**：均只更新 `docs/review-findings.md`；代码、数据、配置、发布四层均无变更。报告如需撤回，仅撤本轮 B08 增量，不动前批记录。未提交、未推送、未改版本和依赖。
- **文档同步 / 下一步**：批次表、汇总与本节同步；无修复，不改 known-issues 或 import-classification 文档。累计完成 8/37 批，下一批 B09 工作表增删改、清空、回收站、在职转退休。无需用户先重新确定业务口径；涉及识别规则的修复仍按维护流程单独调查确认。

## B09 工作表维护、回收站与在职转退休（2026-10-13）

### 快照、边界与基线

- 审查版本：`main` / `52aa72e`，应用 `2.6.51`；相对本地 origin/main 领先 1 个提交，未 fetch。开始时未提交项为前批本助手追加的 `docs/review-findings.md` 和用户的未跟踪 `Claude导出/`；无业务代码或版本号改动。用户明确继续 B09，保留已有报告并追加本批。
- 计划 / 实际写入仅本报告。核对审查规则、现行 AGENTS、既有维护与架构边界、known-issues 的三表只增不改规则以及前批发现；没有触碰生产数据或导出包。
- `npm.cmd run typecheck` 退出 0；`npm.cmd run test` 113 文件 / 882 用例通过，退出 0。现有 worksheetMutationPersistence 覆盖普通增删改 / 清空与失效标记同事务、双方失败回滚，并有一条全部清空移除差旅报账事实及保留快照的测试。

### 链路概览

| 入口 | 写入、关卡与后续读取 |
|---|---|
| 工作表新增 / 修改 | worksheetDataIpc → worksheetRecords；元数据限制可写列，工资计算字段重算；事务内保存数据和受影响期间失效标记，修改同时失效原期间与目标期间。提交后再刷新人员状态。列表、导出和工资生成读取这些表。 |
| 单删 / 批删 / 清空本表 | 单独创建操作批次，删除前全行快照与工资失效标记同事务；批删 / 清空同时删除对应 import_batch_rows，单删未清该关联。清空不是夹带在导入里执行。 |
| 转退休 | 预览及执行各自建计划，校验目标同证件 / 批次冲突；复制共同字段、转换类别、清零指定金额并重算；事务内记录在职删除快照、插退休、记新增 ID、删在职。提交后刷新并更新人员状态。 |
| 撤销退休 | 查批次类型、旧版是否有退休 ID、是否已撤销；按删除快照原 ID 补在职，按记录的退休 ID 删除，留 archive 快照；页面明确提示转入后手工改动也会删除。跨机 ID 与缺少报表失效沿用 -22 / -08，不重复计数。 |
| 回收站恢复 | 页面确认 → 按批次读取 delete / clear / wipe 快照 → 检查表列、原 ID 和插入约束 → 逐行恢复并统计成功 / 冲突 / 跳过 / 失败 → 提交成功部分 → 刷新人员状态。未检查三表当前期间（-43），失败结果展示不完整（-44）。 |
| 一键清空 | 两次页面确认，第二次必须输入“确认清空”；事务内清理元数据业务表及硬编码业务清单，逐表留快照；基础对照、设置与操作记录保留。部分独立业务表不在清单，也没有显示为保留项（-45）。 |
| 字段 / 查询 / 导出 | 字段保存保留内置名称与类型，检查重名和保留字；先写元数据再补列。列表使用元数据列、参数化搜索及排序白名单；导出按可见列和当前视图排序取数，弹保存对话框直接写文件（-46）。 |

### 业务规则与反证

| 规则 | 结论 / 边界 |
|---|---|
| 三表整体替换先单独清空，必须有留痕与回收站 | 清空本表有事务内快照，现有回归通过。本批没有把用户单独确认的行删除 / 转退休当成导入覆盖，也没有要求取消这些既有入口。 |
| 三张表只放当前月，旧月留历史 | 恢复入口违反（-43）；普通编辑还允许改期间，是否应限制相关编辑入口留后续 UI 审查。读取端的混月拦截仍然有效，不能宣称已生成错误金额。 |
| 工资修改让未归档结果失效 | 普通 CRUD / 清空有保护；退休、撤销、回收站缺口已记 -08。归档结果不被普通失效标记改写。 |
| 同步与本机 ID | 原机回收站恢复后的同步冲突沿用 -21；用户不需要跨机恢复。跨机撤销退休沿用 -22，不据此新增功能或修改同步规则。 |
| 授权留在写层 | 本批通道在 ipcChannelPolicies 有 payroll.edit / manage、system.admin 等登记，未新增 licenseFree；完整 IPC 包装、授权绕过与文件访问审计归 B16，不把策略表存在等同于安全验证完成。 |
| 统一数据输出、不覆盖 | 工作表导出偏离，见 -46；当前确有用户选择路径，不报静默后台覆盖。 |
| 字段与功能冻结 | 用户不使用自定义字段，沿用 -23 的 P3 决定；未擅自删除字段功能。没有改表结构、同步登记、导入识别或月结规则。 |

### R-GZ-20261013-43：回收站恢复旧月工资不校验当前期间，恢复成功后造成三表混月

- **类型 / 模块**：缺陷；B09 回收站恢复。
- **位置**：`app/src/main/services/operationLog.ts:174`、`:272`–`:334`；`app/src/main/services/localSalaryCycle.ts:16` 起；`app/src/renderer/src/components/SettingsDialog.vue:456`。相关同类入口：`activeRetirementTransfer.ts:512`、`:622`、`:692`。
- **触发条件**：9 月删除过一条工资，之后剩余工资正常月结至 10 月；此时在本机回收站恢复 9 月删除批次。原 ID 和唯一字段仍空闲，就能插回旧快照。
- **影响**：当前三表混入 9 月行，工资期间解析及后续期间检查拒绝继续处理，用户需人工清理恢复进来的旧行。恢复本身报成功，页面确认只提醒 ID / 唯一字段冲突，没有跨月提示。
- **证据**：隔离运行实际 restoreRecycleBinBatch 和 resolveCurrentSalaryPeriod，数据库调用用内存对象 stub。初始返回 2026/10；恢复一条虚构 2026/9 快照返回 restoredRows=1；随后实际期间解析抛“三张工资表里同时存在多个月份（2026年10月、2026年9月）”。未写 SQLite。撤销退休也没有期间关卡且原样恢复旧快照，但未对此做独立端到端复现。
- **反证**：同月恢复且无冲突是正常功能；原 ID / 唯一字段冲突会挡住部分恢复；工资生成有期间安全网，因此本条不是“静默用错月份金额”，也不是 -08 的失效标记问题。历史工资表的封存门禁不能保护这条直接 INSERT 三表的入口。
- **把握程度 / 优先级**：确定（隔离函数控制流）；P2，有人工撤回旧行的办法，主要影响当前月业务继续处理。
- **如何证明**：删除当月一行、模拟其余行推进下月、从原删除批次恢复，断言旧期记录不能混入当前三表；同时保留同月合法恢复和冲突跳过测试。
- **修复方向**：恢复前按当前三表期间整体预检工资快照，并给出明确的跨月处理说明；不能自动改快照月份冒充当前工资，也不能绕过封存 / 反月结规则。涉及三表写入规则，修复另行确认。
- **状态 / 审查版本**：已修复（2026-10-15）；恢复前整体解析批次内三张工资表快照期间，只允许单一有效月份且与当前三表月份一致；三表全空时允许恢复原月份，不自动改写快照。新增 9 月快照拒绝恢复到 10 月三表的持久化回归；类型检查、121 个测试文件 / 913 个用例、本地主本 3 个文件 / 28 个用例及构建均通过。main / `52aa72e`（工作区未提交）。

### R-GZ-20261013-44：回收站逐行恢复失败已返回，页面却省略失败数并弹成功提示

- **类型 / 模块**：缺陷；B09 恢复结果展示。
- **位置**：`app/src/main/services/operationLog.ts:225`–`:233`、`:319`–`:334`；`app/src/renderer/src/components/SettingsDialog.vue:471`–`:477`。
- **触发条件**：某行 INSERT 因非唯一约束错误失败，后端捕获为 failedRows / messages，成功部分事务可以提交，整个 IPC 不抛错。
- **影响**：页面固定调用 ElMessage.success，只显示成功、冲突、跳过，漏掉失败数量和原因。即使整批 0 行恢复、1 行失败，也出现“已恢复 0 行，冲突 0 行，跳过 0 行”的成功提示，用户难以判断仍有数据没恢复。
- **证据**：实际恢复函数的 INSERT stub 注入模拟写入错误，返回 restoredRows=0、failedRows=1 和明确错误消息；把该真实结果传入从 SettingsDialog 提取的实际 restoreRecycleBatch，捕获到上述 success 提示，未显示失败数。没有调用 Electron 或实际写盘。
- **反证**：事务 BEGIN / COMMIT 等整体失败若抛错，页面 catch 会报“恢复失败”；唯一约束冲突数量已有展示。本条只指被后端作为结构化结果返回的逐行失败，不主张所有恢复错误都被吞掉。
- **把握程度 / 优先级**：确定（后端和页面实际函数对照）；P2，错误反馈影响用户确认数据是否恢复完整，原删除快照仍可供后续排查 / 重试。
- **如何证明**：分别传入全成功、部分失败、全失败、冲突与跳过的恢复结果，验证提示级别、四类计数与原因展示。
- **修复方向**：展示 failedRows 和 messages，并区分全成功 / 部分成功 / 全失败；不通过隐藏失败或强行忽略约束把结果改成成功。
- **状态 / 审查版本**：已修复（2026-10-15）；页面展示恢复、冲突、跳过、失败四类计数及最多三条后端原因，全部成功 / 部分完成 / 全部失败分别使用成功、警告、错误提示。新增四类结果回归；类型检查、122 个测试文件 / 917 个用例、本地主本 3 个文件 / 28 个用例及构建均通过。main / `52aa72e`（工作区未提交）。

### R-GZ-20261013-45：一键清空所有数据仍保留临时工资、历史工资和差旅主本，未说明保留范围

- **类型 / 模块**：缺陷；B09 全部清空范围。
- **位置**：`app/src/main/services/worksheetRecords.ts:252`–`:345`；`app/src/renderer/src/components/SettingsDialog.vue:537`、`:575`、`:1643`；独立建表 `main/db/historySalarySchema.ts:6`、`:24`，`temporaryPayrollSchema.ts:20`、`:57`，`main/reimbursement/db/migrations/035_travel_application_local.sql:25`；`shared/syncTableRegistry.ts:115` 起。
- **触发条件**：已有历史工资、临时人员工资或差旅主本，执行设置页“一键清空所有数据”并完成两次确认。
- **影响**：普通工资及报账事实被删，但这些独立业务数据仍保留；界面仅声明保留基础对照 / 设置 / 规则 / 授权，没有告知还保留工资历史、临时人员明细等。用户按“全部清空”理解重建账套时，得到的是部分旧业务仍在的状态。
- **证据**：元数据 JSON 不含这些独立表；实际清空函数只有元数据循环和两个固定列表，无其他消费者补清。以真实元数据、虚构计数和 SQL stub 执行函数，正常返回，发出的 DELETE 不含 history_salary_periods / records、temporary_payroll_periods / records、travel_application_edit。建表与同步登记确认它们是业务事实，不是仅供重建的缓存。
- **反证**：函数对列入清单的删除及快照有事务保护，现有差旅报账事实清理测试通过。基础对照、废弃预算表、操作留痕与真实输出文件不应据“全部”字面而擅自删除；封存历史也有保留约束。因此本条确定的是“实际保留范围与入口说明不一致”，不是直接授权补 DELETE 所有漏表。
- **把握程度 / 优先级**：确定（清空覆盖与说明差异）；P2，影响清空 / 重建结果的完整性；未实际清空生产库，也不宣称已经发生用户数据泄露或重复报账。
- **如何证明**：给各业务域放虚构记录后执行清空，逐域验证“明确保留 / 明确清除 / 可恢复”，并对未纳入策略的新业务表提示维护者；不要只覆盖已有硬编码清单。
- **修复方向**：把保留与清除范围明确列给用户，并用统一清单核对实际执行；若需扩展删除范围，必须单独调查、备份与人工确认，尤其不得绕过封存历史规则。
- **状态 / 审查版本**：已修复（2026-10-15）；入口改为“清空主要业务数据”，首次确认、危险操作说明和完成提示均明确历史工资、临时人员工资、差旅申请主本及基础配置会保留。本次未扩大删除范围；若要删除这些保留数据，仍需作为独立破坏性变更确认。新增页面范围文案回归；类型检查、123 个测试文件 / 918 个用例、本地主本 3 个文件 / 28 个用例及构建均通过。main / `52aa72e`（工作区未提交）。

### R-GZ-20261013-46：工作表导出使用任意保存路径和固定文件名，未遵守统一输出与不覆盖规则

- **类型 / 模块**：文档 / 规则不一致；B09 工作表导出。
- **位置**：`app/src/main/services/worksheetExport.ts:23`–`:48`；`app/src/main/services/excelIo.ts:37`–`:49`；`app/src/renderer/src/App.vue:841` 起。
- **触发条件**：从普通工资数据工作表执行导出。
- **影响**：默认名仅为“工作表名.xlsx”，没有期间 / 时间，直接使用保存对话框选中的路径；不经 getUniqueDataOutputPath，不能保证落当前实例数据输出根、平铺与同名自动加后缀。与 AGENTS Output Directories 的无例外规则不一致。
- **证据 / 反证**：调用链直接 showSaveDialog → writeAoaWorkbook → writeFileSync，未见上层补目录或重名处理；列隐藏 / 顺序和视图筛选正常。用户确实主动选路径，系统对话框通常会确认覆盖，故不报告后台静默覆盖或已经丢文件。未实际创建 / 覆盖 Excel。
- **把握程度 / 优先级**：确定（代码路径）；P3，当前属于输出规则不一致，有用户保存交互，优先级低于恢复问题。
- **如何证明**：以虚构工作表连续导出两次，检查实例根、期间 / 时间与重名后缀；验证隐藏字段和视图仍一致。
- **修复方向**：按既定统一路径与命名规则收口该入口；若用户希望保留任意另存，需明确规则例外，不能自行推定已有例外。输出目录改动仍按维护规则确认。
- **状态 / 审查版本**：已修复（2026-10-15）；普通工作表导出改用当前实例“数据输出”根目录，文件名加入秒级时间并统一经过 `getUniqueDataOutputPath` 防覆盖；完成提示显示实际路径，列顺序、隐藏字段和视图筛选不变。新增路径、命名和导出内容回归；类型检查、124 个测试文件 / 919 个用例、本地主本 3 个文件 / 28 个用例及构建均通过。main / `52aa72e`（工作区未提交）。

### 覆盖、验证与交接

- **已审查**：计划的九个文件全文；关联 SettingsDialog 的恢复 / 撤销 / 清空确认与结果、App 工作表导出入口、通道策略登记、实际元数据、独立业务表建表、personnelStatus 与 connection 的人员状态刷新，以及 worksheetMutationPersistence 测试。计算公式、全部页面和完整授权框架不在本批展开。
- **未单报与限制**：未发现所怀疑的“清空先删父表导致级联子表快照丢失”可达证据，现有相关外键和删除顺序不足以支持此报错，放弃该假设。恢复跨机问题沿用 -21 / -22。撤销退休的 archive 快照不在普通回收站中沿用 -22 附记。普通新增 / 修改、转退休在主事务提交后刷新状态，刷新失败可能留下已提交数据却返回失败；未做真实故障 / 重试联测，记录异常链路，不新增确定缺陷。单删未清 import_batch_rows，但导入回滚入口已按 -10 认定为死入口，未证明当前业务受损。自定义字段先写元数据再补列的异常一致性风险按用户不使用背景保留线索，不扩大本轮。
- **测试缺口**：旧月删除批次恢复、恢复部分 / 全部失败的页面提示、全部清空各业务域覆盖、退休 / 撤销的服务级测试。现有测试会模拟 personnelStatus 刷新且元数据返回空数组，不能证明实际所有工作表 / 独立业务表的清空覆盖。
- **实际执行**：`git status -sb` / `git status --short`、`git diff --stat` / `git diff --check`、`rg` / `Get-Content`；typecheck 与全套单测均退出 0。一次 `node -` 在内存转译实际恢复、当前期间解析、页面恢复函数和全部清空函数，完成三组隔离诊断，退出 0；数据全虚构、SQL 操作均 stub，没有写数据库或临时脚本。一次 UI 路径搜索因文件不存在及 Windows 通配路径报错，随后改用目录递归搜索定位到实际 App.vue / SettingsDialog.vue，不计为业务测试失败。
- **未执行**：真实数据库清空 / 恢复、月结后撤销退休的实际联测、Electron UI 和磁盘错误实测、两机同步、真实 Excel 导出均未执行，以遵守只读审查与不接触真实数据边界。没有代码变更，不运行 build / dist（审查规则禁止）或额外 local-master-cycle；不把隔离 SQL stub 当作数据库集成测试。
- **发现汇总**：P0 0、P1 0、P2 3、P3 1；确定 4，确定范围限各条注明的机制 / 对照。最需关注 -43 期间一致性、-44 恢复失败反馈、-45 清空范围说明。全部待确认，未修复。
- **计划 vs 实际 / 四层回滚**：只更新本报告；代码、数据、配置、发布均未变更，无需这些层面回滚。撤回报告时仅撤 B09 新增记录与表格行，保留前批用户决定及报告。未提交、推送、改版本、依赖或生产配置。
- **文档同步 / 下一批**：批次表、汇总、批次记录与本节同步；无修复，不改 known-issues。累计完成 9/37 批，下一批 B10 月度工资报账生成 A（工资表模式）。继续审查不需要用户先决定新的业务口径；-45 的清空范围选择及高风险修复在进入修复任务时另行确认，本轮未执行任何清除。

## B10 工资表模式生成、源文件与汇总（2026-10-14）

### 快照、链路与规则

- **快照**：main / `52aa72e`，应用 2.6.51；相对本地 origin/main 领先 1 个提交，未 fetch。10 月 13 日审查并完成检查，14 日中断续审确认 HEAD 和工作区范围未变。未提交项仍只有本助手前批报告及用户未跟踪的 `Claude导出/`；无业务代码、版本号修改。计划 / 实际写入仅本报告。
- **规范**：沿用本会话已读审查、维护、架构与 AGENTS 规则，重新检查 known-issues 相关条目及前批发现。参考已使用的 monthly-payroll 技能；技能旧目录与导入根不适用于本仓库，以当前 AGENTS 为准。
- **基线**：10 月 13 日实际执行 `npm.cmd run typecheck`，退出 0；`npm.cmd run test`，113 文件 / 882 用例全部通过，退出 0。14 日没有业务代码变化，不重复跑同一套检查。

| 阶段 | 链路、关卡及写入 |
|---|---|
| 入口 | app:run-workflow → workflowRegistry 的 preprocess / generate；运行前拒绝数据库身份重复并整理查找失败记录。页面组合工资、社保、个税路径和 dataSourceMode；版本列表 / 切回独立走源版本服务。 |
| 预处理 | 规范化输入 → 仅当月、未月结、三表期间检查 → 解析社保 / 个税及所属期 → 工资表解析、应用税额 → 登记源版本 → 重算退休 / 其他工资。工资表差异先出身份与金额确认，再回写、重算、逐人及合计比对；明细旁路入库错误只记日志。 |
| 生成 | 再次当月 / 月结 / 来源期间 / 三表期间检查 → 个税及三表重算 → 读取三表快照与指纹 → 汇总报表、回传素材、附件页数 → 自动复核。failed 不输出最终结果，warning 可继续，沿用前批确认口径。 |
| 文件及历史 | 通过复核后按需备份并回写工资表个税、登记源版本、查相同结果；否则写临时输出，最后 persistMonthlyPayrollRun 保存来源模式、路径、金额、报表与三表指纹。保存前会标旧结果过期并清理旧文件，见本批 -04。 |
| 源版本 | 按期间 / kind / hash 复用或复制归档副本；切回前核验副本 hash，事务内切 current 并令报表过期。实际页面取路径仍优先 detectedPath，见 -05。 |

- **遵守**：salary-workbook 仍为默认，两种模式保留；设置合并更新且模式进入记录 / 快照；预处理与生成均有后端当前月及三表期间门禁；取数层主要查询不吞错误；源版本切换有 hash 校验；未知数据库身份重复会阻止工作流。
- **缺口**：源文件逐行期间完整性（-06）、零税额保真（-01）、生成与复核对外部人员的口径衔接（-02）、源变更与社保追加的时序（-03）、记录与文件失败一致性（-04）、历史版本选择（-05）。没有调整三表导入、月结、封存或已确认的外部人员个税规则。

### R-GZ-20261014-01：个税表零税额行被丢弃，工资表旧税额未清除，导致复核不一致

- **类型 / 模块**：缺陷；B10 个税解析与工资表应用。
- **位置**：`app/src/main/services/monthly-payroll/monthlyPayrollParsers.ts:152`；`monthlyPayrollTax.ts:24`–`:41`、`:81`；`monthlyPayroll.ts:229`、`:639`；反证关卡 `monthlyPayrollReconciliationCore.ts:103` 起。
- **触发 / 影响**：工资表保留某人旧税额 100，本次合法个税表明确为 0。解析跳过零行，税额映射没有此人；因为“提供了个税文件”，clearTaxWhenMissing=false，工资摘要保留旧税和旧实发。默认补扣列重算按文件税额 0 处理，工资表与本地金额可能因此不一致，阻止生成；不能靠再次提供相同零税额文件纠正。
- **证据**：虚构工作簿经实际 parseTaxWorkbook 返回 totalTax=0、rows=0；实际 applyTaxToSalarySummary 保留个人税 100、实发 900。回写工资表的 needsTaxWrite 也对空映射返回 false。解析 / 应用均为真实函数，外部读取用内存工作簿代替。
- **反证**：没有提供税表时明确清零的分支正常；非零税额可以覆盖。默认工资表模式的本地补扣重算及逐人 / 实发复核能发现不一致，本条不宣称错误报表必然通过或已发生多扣工资。
- **把握 / 优先级**：确定（零值丢失与摘要保留）；P2，有手工修正源工资表的办法。
- **如何证明 / 方向**：覆盖旧非零→文件零、全员零与部分人零；区分“明确零”“没有此人”“没有文件”，保留明确零的更新语义，不简单把所有缺席人员都清零。
- **状态 / 版本**：已修复（2026-10-15）；解析保留明确填写的零税额行，空白税额仍视为未提供，使工资摘要、人员税额、代扣与实发能从旧非零值正确恢复为零。新增零值与空白语义回归；类型检查、126 个测试文件 / 924 个用例、本地主本 3 个文件 / 28 个用例及构建均通过。main / `52aa72e`（工作区未提交）。

### R-GZ-20261014-02：工资表模式把外部人员个税写入补扣明细，与复核排除口径冲突

- **类型 / 模块**：缺陷；B10 补扣明细与复核衔接。
- **位置**：`monthlyPayroll.ts:1371`、`:1787`–`:1830`；`monthlyPayrollReconciliation.ts:265`–`:288`；生成阻断 `monthlyPayroll.ts:772`。以上均位于 `app/src/main/services/monthly-payroll/`。
- **触发 / 影响**：个税文件含本地在职税 20 和外部人员税 30，工资表模式生成。buildBackpayRows 把两人都写入补扣，复核却按在职税 20 对比明细全部税 50，产生 error，阻止生成；与“外部人员税随保险缴纳、只提醒、不从工资扣”既定口径冲突。
- **证据**：实际 buildBackpayRows 输出两行；实际 reconcileBackpayTaxTotal 返回 error（sourceValue=20、reportValue=50）和外部人员 warning（30）。只使用虚构 TEST_A / TEST_EXTERNAL，未写文件、未访问门户。
- **反证**：本地数据模式用本地在职生成补扣，不走这段工资表 builder；只有在职人员时不触发。之前修复的外部人员提醒逻辑本身存在，问题在工资表生成端仍全量加入；不重复报告前批 warning 文案 / 复用问题。
- **把握 / 优先级**：确定（实际函数组合）；P2，合法来源组合被拒，未证明错误文件已推送。
- **如何证明 / 方向**：实际工资表生成→复核联测，在职税与外部税混合时仅提醒，补扣不含外部人，保险税额仍含全部；让两个阶段共享已确认的人员范围和身份别名口径。
- **状态 / 版本**：已修复（2026-10-15）；工资表模式的补扣个税行只保留本地在职人员，身份别名仍参与匹配；外部人员和无证件号人员不从工资扣除，继续由复核提醒并随五险一金按源文件缴纳。新增在职 / 外部 / 无证件号筛选回归；类型检查、126 个测试文件 / 925 个用例、本地主本 3 个文件 / 28 个用例及构建均通过。main / `52aa72e`（工作区未提交）。

### R-GZ-20261014-03：首次补齐社保先把工资阶段记录标过期，追加合并分支无法命中

- **类型 / 模块**：缺陷；B10 源版本登记与结果保存。
- **位置**：`monthlyPayroll.ts:235`、`:818`、`:944`；`monthlyPayrollSources.ts:146`、`:286`–`:307`；`monthlyPayrollRuns.ts:119`–`:132`（同上目录）。
- **触发 / 影响**：先完成不含社保的工资阶段并推送，再首次提供本月社保文件，工资内容未变。源版本登记先把本月未归档结果标过期、success 置 needs-repush；persist 只查询未过期旧记录，查不到可追加对象，转为新增并清理旧输出，不能保留原记录及已完成工资状态。
- **证据**：隔离调用实际源登记、失效标记、persist 与清理函数；实际纯指纹判定原本 eligible=true，登记后旧 is_outdated=1，保存返回 appendedRunId=null、新增 1 条，旧工资状态 needs-repush、旧虚拟文件已删。SQL / 文件系统均为 stub，无真实数据库写入。
- **状态 / 版本**：已修复（2026-10-15）；首次登记社保源时不提前把工资阶段记录标过期，由保存流程按工资内容是否未变决定追加或淘汰；同月社保已有版本后的再次变更仍立即标记过期并要求重推。新增首次登记与后续修订回归；类型检查、127 个测试文件 / 926 个用例、本地主本 3 个文件 / 28 个用例及构建均通过（仅有既存的大文件分块提醒）。main / `52aa72e`（工作区未提交）。
- **反证**：单独调用追加判定的现有测试全部通过；若源版本登记未发生变化，可能仍能追加。本条限定首次补社保引入新来源的正常路径；工资确实改变时标过期是正确行为，不应取消所有失效标记。
- **把握 / 优先级**：确定（隔离调用顺序）；P2，阶段结果被重复建立并要求重新处理已完成状态；没有实际重复推送。
- **如何证明 / 方向**：用完整“工资阶段→首次登记社保→保存”流程断言保留原 ID 和工资状态，另测工资变化必须新建；协调源变更失效与追加判断时点，保留准确的失效原因。
### R-GZ-20261014-04：新报账记录保存失败前已删除旧输出并清空旧路径，没有整体回滚

- **类型 / 模块**：缺陷；B10 结果持久化失败处理。
- **位置**：`app/src/main/services/monthly-payroll/monthlyPayrollRuns.ts:133`–`:181`、`:1522` 起；调用 `monthlyPayroll.ts:944`。
- **触发 / 影响**：同月重新生成走替换分支，旧记录标过期、旧导入 / 凭证文件删除、路径清空后，INSERT 新记录因写入故障失败。旧结果不能按原路径使用，新结果没有历史记录，界面只得到生成失败；不存在覆盖这几步的事务或文件补偿。
- **证据**：实际 persist 与 cleanup 函数，SQL stub 在新 INSERT 注入失败、虚拟文件系统执行删除；结果旧 is_outdated=1、旧路径=null、旧文件不存在，没有 BEGIN / COMMIT / ROLLBACK。首次诊断误用了可追加场景，命中追加替身并提前退出，未作为缺陷证据；改成替换分支后获得上述结果。
- **反证**：文件有其他记录引用会跳过删除；旧 report_snapshot 通常仍保留，源文件及本次新输出也可能在，可通过重新生成 / 重建补救，因此不说原始工资数据永久丢失。快照可重建并不等于这次失败已自动回滚。
- **把握 / 优先级**：确定（实际函数故障注入）；P2，一般失败恢复问题，有重新生成的补救路径。
- **如何证明 / 方向**：在旧结果失效、清理、新记录插入各阶段分别注入失败，验证至少一份结果仍可使用和重试；新记录可靠保存后再清理旧文件，并设计数据库与文件的恢复顺序。单加数据库事务不能恢复已 unlink 的文件。
- **状态 / 版本**：暂缓（2026-10-15）；调查确认可将旧记录失效、路径清空和新记录写入置于同一数据库事务，提交成功后再清理旧文件，从而保证新记录保存失败时旧记录和旧文件均保持可用。该方案必须修改 `monthlyPayrollRuns.ts`，属于 `docs/architecture.md` 明列的核心公共组件，按仓库规则需人工确认；依用户既定处理方式先记录并继续下一项。main / `52aa72e`（工作区未提交）。

### R-GZ-20261014-05：切回历史源文件后仍优先读取目录检测文件，用户选择未生效

- **类型 / 模块**：缺陷；B10 源版本入口与页面取源。
- **位置**：`app/src/renderer/src/components/MonthlyPayrollPage.vue:661`–`:663`、`:710`–`:713`、`:748`、`:905`–`:907`；`monthlyPayrollSources.ts:158` 起。
- **触发 / 影响**：目录检测仍有新文件，用户在版本面板切回旧版本。后端将旧版标 current、页面提示成功并刷新版本，但 effectiveSourcePath 优先 detectedPath；下一次预处理仍用新文件，登记时又可能把它切成 current。用户以为已选旧版，实际处理的不是所选来源。
- **证据**：提取实际页面 currentSourceVersion / sourceVersionPath / effectiveSourcePath，current 指向虚拟 old-confirmed.xlsx、detected 指向 new.xlsx，实际返回 new.xlsx；移除 detected 才返回旧版。调用方 computed 的路径直接进入工作流参数，切回函数没有清除检测值或设置人工选择优先标记。
- **反证**：检测目录没有文件时历史副本可用，后端 hash 校验与 current 事务也有效。本条不是副本损坏或切换 SQL 失败，未实际点击 Electron 页面。
- **把握 / 优先级**：确定（页面函数与调用链）；P2，有移走检测文件的绕行办法，但明确选择被忽略。
- **如何证明 / 方向**：保留已检测新文件，切回旧版后检查下一次 IPC 的来源路径 / hash；区分自动检测默认值与用户明确选定版本，避免登记副作用反向撤销用户选择。
- **状态 / 版本**：已修复（2026-10-15）；用户明确切回的源版本在当前月份内优先于监控目录检测结果，切换月份后恢复自动检测；没有人工选择时仍保持新检测文件优先。新增人工选择与自动检测优先级回归；类型检查、128 个测试文件 / 928 个用例、本地主本 3 个文件 / 28 个用例及构建均通过（仅有既存的大文件分块提醒）。main / `52aa72e`（工作区未提交）。

### R-GZ-20261014-06：个税部分行缺少所属期仍计入金额，期间校验只检查成功解析的行

- **类型 / 模块**：缺陷；B10 来源期间完整性。
- **位置**：`app/src/main/services/monthly-payroll/monthlyPayrollParsers.ts:146`–`:164`、`:265`–`:273`；`monthlyPayrollPeriodChecks.ts:204`–`:209`。
- **触发 / 影响**：一份税表至少一行有正确上月期间，另一条有税额的人员行两个期间都空白或不可解析。无期间行仍进入 tax.rows / totalTax，却不进 periods；every 只检查余下合法期间，整表通过。不明期间金额会被作为本月申报来源继续使用。
- **证据**：实际解析内存工作簿两行税 10 / 70，仅第一行有 2026-09；返回 rows=2、期间 rowCount 合计=1、totalTax=80，实际 validateMonthlyPayrollSourcePeriods 对目标 2026-10 不抛错。社保解析也有同类丢弃期间但保留金额结构，未独立复现，不重复计数。
- **反证**：全部行无期间会拒绝，能解析出的其他月份也会拒绝；单侧期间有值时当前代码允许推断为该月，本条复现为两侧都无值。输入若使用合并单元格表达统一期间，需要显式继承验证，不能据当前丢弃机制宣称已经正确继承。
- **把握 / 优先级**：确定（解析与关卡组合）；P2，输入校验不完整。未证明这类输入在真实业务已出现或实际错扣税款。
- **如何证明 / 方向**：合法期+缺期、合法期+坏日期、完全合法及明确的合并期间分别测试；统计每条计金额行的期间解析状态，不把解析失败当成不存在。
- **状态 / 版本**：已修复（2026-10-15）；每条实际计入税额的记录都必须能解析所属期，缺失或无效时列出行号并拒绝；电子表格真实合并的所属期单元格会从合并区域首格读取。新增合法期与缺期混合、合并所属期回归；类型检查、128 个测试文件 / 930 个用例、本地主本 3 个文件 / 28 个用例及构建均通过（仅有既存的大文件分块提醒）。main / `52aa72e`（工作区未提交）。

### 覆盖、验证与交接

- **已审查**：计划中的 monthlyPayroll、Sources、Parsers、DataLoaders、Tax、socialSecuritySummary、IdentityAliases、Settings、Utils、WorkbookUtils、Types、workflowRegistry、lookupFailureQueries，以及 monthlyPayrollRuns 的 persist、追加、同结果查询与生成文件清理段。关联阅读来源期间检查、实际税重算分支、补扣通道和复核关键关卡，以及页面来源选择 / 版本切换；核对计划列出的 5 组现有测试。
- **范围限制**：integratedPayroll 其他公式留 B11；voucherSheet 完整科目 / 借贷计算及复核其余细节留 B12；回传文件格式和推送留 B13；页面全量行为留 B21；打印引擎和实际 Excel 回写留相应后续批次。没把本批对这些模块的调用点检查说成全模块完成。
- **不单报线索 / 反证**：税映射按证件后行覆盖、补扣 builder 则累加，重复税行需要补真实入口用例，未单独判定合法格式下可达；源解析→hash→副本复制间文件变化、秒级文件名并发碰撞未做真实文件竞争联测；打印计页失败退默认值留打印批次。社保允许含当期的补缴范围是代码明确支持，不把“多月”本身当缺陷。warning 复核文案及不复用沿用 -01 / -02，未重复编号。
- **实际验证**：typecheck / 全套测试通过；3 次 `node -` 均退出 0，使用 TypeScript 内存转译、真实函数、虚构工作簿与 SQL / 文件系统替身，验证本批六项。第二次脚本的保存失败子场景提前命中追加替身，第三次改用替换分支后完成预定故障注入；不将这次诊断设置问题计为业务测试失败。只读执行 git 状态 / HEAD / diff、rg、Get-Content；续审 rg 未找到 B10 记录而退出 1 属正常未命中。
- **测试缺口**：零税覆盖、外部税在工资表生成→复核链、源登记→社保追加链、新记录保存失败保留旧结果、切回版本后实际 IPC 取源、逐行期间完整性。现有社保追加测试为纯判定，不能证明源登记之后仍可命中；文件命名测试为源码字符串断言，没有并发或失败恢复覆盖。
- **未执行**：未启动应用、读生产库 / 真实税表、做数据库写入、实际 Excel 回写 / 文件删除、两机同步或门户推送；没有运行 build / dist（只读审查禁止）或 local-master-cycle（未改代码 / 月结流程）。隔离验证不能代替这些集成验收。
- **汇总**：P0 0、P1 0、P2 6、P3 0；六项机制均有隔离验证，把握“确定”仅限所述范围。优先关注外部个税阻断、社保追加失效、新记录失败先删旧文件；均待确认，未修复。
- **计划 vs 实际 / 四层回滚**：均只更新本报告；代码、数据、配置、发布四层无变化，不需要回滚。若撤报告，仅撤本批段落与三处表格更新，保留前批记录。未提交、推送、改版本或依赖；无修复，不更新 known-issues。
- **下一步**：累计完成 10/37 批，下一批 B11 一体化模式计算。继续审查无需先确定新的业务口径；涉及三表写入或核心组件的修复仍须另行调查并确认。

## B11 一体化模式计算、期间与批次汇总（2026-10-14）

### 快照、链路与规则

- **快照**：main / `52aa72e`，应用 2.6.51；相对本地 origin/main 领先 1 个提交，未 fetch。未提交项为前批审查报告和未跟踪的 `Claude导出/`，业务代码、版本文件未变。沿用用户继续逐批审查并记录的授权，仅更新本报告。
- **链路**：预处理 / 生成 → 当月与月结状态检查 → 三表期间交叉核对 → 在职个税与金额重算、退休及其他工资重算 → 按证件与批次读取并按人汇总 → 报表复核 → businessSummary 保存历史记录。额度汇总 IPC 独立读取三表及当月未过期报账记录，供额度匹配 / 送审脚本使用。
- **写入与出口**：重算更新三表计算金额和更新时间，各函数有 SAVEPOINT；实际生成还保存报账记录及输出文件。本轮仅检查这些路径，没有执行真实写入。记录中的各类实发用于历史展示和额度核对；读取聚合则用于报表及其他计算。
- **规则对照**：保留两种数据源模式与默认工资表模式；生成端有当前月及三表期间关卡；未见本批代码回写人事信息或重引月结验收门禁。保险、补扣工资、支出一至三计入代扣是明确现行口径，不作为缺陷。多批次身份应保留，但退休 / 其他重算未遵守，见 -07。三表导入追加规则、历史封存和同步机制沿用此前批次，不在本批重复展开。

### R-GZ-20261014-07：退休与其他工资重算按人去重，漏掉同人其他批次实发

- **类型 / 模块**：缺陷；B11 退休 / 其他工资重算与业务摘要。
- **位置**：`app/src/main/services/monthly-payroll/integratedPayroll.ts:344` 起（latestById 只按证件）；同文件 loadIntegratedRows 按证件与批次去重后聚合；`monthlyPayrollBusinessSummary.ts:23`；`monthlyPayroll.ts:649`、`:935`、`:959`。
- **触发 / 影响**：同一人员在退休或其他工资表存在两个工资批次。重算只更新最大 id 的一行，另一批次计算字段可能保留旧值；返回的 actualPayTotal 也只含一批。生成的 businessSummary 直接使用该值，导致预处理摘要以及成功保存时的历史分类实发少算，与按全部批次读取的报表口径不一致。
- **证据**：实际函数内存转译，虚构同一退休人员两批住房补贴 100 / 200，原实发均正确。recomputeIntegratedOtherLikeWorksheet 返回 rowCount=1、actualPayTotal=200；随后实际 loadIntegratedRows 返回该人实发 300。SQL 与字段元数据均为替身，无真实库操作。相同函数也处理其他工资。
- **反证**：同人只有一个批次时正常；人员数按人去重本身合理，缺陷在金额与更新范围。在职重算已按证件×批次处理。后续报表复核可能阻止部分金额不一致场景，但不能纠正预处理已写入 / 已显示的摘要；本次没有完整输出文件及持久化联测，不宣称所有多批次输入均能生成错误文件。
- **把握 / 优先级**：确定（实际重算与读取机制）；P2，特定合法多批次数据下金额摘要错误。
- **如何证明 / 方向**：覆盖同人两批、同批重复旧行、两批分别修改金额；更新与金额汇总保留各批最新行，人员数继续按人计数，并对照历史摘要与报表汇总一致性。
- **状态 / 版本**：暂缓（2026-10-15）；调查确认应按“证件号码＋工资批次编码”保留每批最新行并重算全部批次，人数继续按证件号码去重、实发按全部批次合计；需覆盖同人两批、同批旧行和摘要一致性。该改动会扩大退休工资和其他工资的实际写入行范围，命中 AGENTS.md 的“三张工资表写入规则”人工确认条件；依用户既定处理方式先记录并继续下一项。main / `52aa72e`（工作区未提交）。

### R-GZ-20261014-08：可选个税字段写入税额但未参与实发扣减

- **类型 / 模块**：缺陷；B11 个税字段配置与重算衔接。
- **位置**：`app/src/renderer/src/components/SettingsDialog.vue:1221` 起；`app/src/main/services/monthly-payroll/integratedPayroll.ts:182`、`:263`；`integratedPayrollRules.ts` 在职计算固定使用补扣工资。
- **触发 / 影响**：设置中选择“当月个人所得税”，再用个税文件重算。在该列写税的同时会把另一个税字段“补扣工资”清零，但代扣计算仍只读取补扣工资，刚写入的税没有扣减本地实发。默认设置与可选设置对同一税额产生不同实发结果。
- **证据**：实际 applyTaxAndRecomputeIntegratedActive，虚构应发 1000、无其他扣款、文件税 100：选择补扣工资返回实发 900；选择当月个人所得税则写税 100、补扣 0、代扣 0、实发 1000。设置页面明确提供两项并说明另一个字段会清零，非只能通过手改配置触发。
- **反证**：默认“补扣工资”路径正常，未将既定门户代扣公式本身判为错误。工资表模式后续实发复核可能拦截差异；完整一体化报表、门户推送是否接受此组合未实测，因此不宣称已经少扣真实税款或错误发薪。
- **把握 / 优先级**：确定（可选配置与实际重算不一致）；P2，依赖非默认设置。
- **如何证明 / 方向**：同一虚构输入分别跑两种配置，检查写入列、另一列清零、代扣和实发；让可选设置与既定扣款口径兼容。具体采用限制选项还是调整映射，应在修复调查中确认，不能简单同时累加两列造成重复扣税。
- **状态 / 版本**：暂缓（2026-10-15）；需要人工确定是保留“当月个人所得税”选项并让代扣公式读取所选列，还是取消该选项并统一使用“补扣工资”。两种方案都会改变在职工资的写入或计算规则，命中 AGENTS.md 的三张工资表写入人工确认条件；不能自行同时累加两列，以免重复扣税。依用户既定处理方式先记录并继续下一项。main / `52aa72e`（工作区未提交）。

### 覆盖、验证与交接

- **已审查**：计划六文件全文，关联生成调用、DataLoaders、设置保存与选择入口、额度 IPC 及脚本合计关卡；核对 integratedActiveDeductions、batchTotals、monthlyPayrollIntegratedPeriod 和生命周期测试相关样本。完整凭证及复核留 B12，回传与推送留 B13，门户交互留 B18。
- **未单报线索**：额度摘要将实时三表分项与自然月报账总额组合，函数没有期间核对且允许已归档记录；月结推进后可能跨月，但未完成门户操作时点与外层关卡联测，交 B18 追踪。batchTotals 对带说明批次码及空批次有归一化，而 integratedPayroll 部分比较用原始文本；尚未证明相关输入经实际导入后仍保留该形态，不列确定缺陷。B10 已报的来源期间缺失不重复编号。
- **实际检查**：本批 `npm.cmd run typecheck` 退出 0；`npm.cmd run test` 退出 0，113 文件 / 882 用例全部通过（约 15 秒，有 SQLite experimental 警告）。只读执行 git 状态与源码搜索 / 读取；两次 `node -` 隔离诊断，第一次因诊断器遗漏 rules 模块的数据库依赖在加载时退出 1，修正替身后第二次退出 0，获得上述两项对照。未使用磁盘脚本、真实数据库或真实人员资料。
- **测试缺口**：退休 / 其他多批次重算与报表、历史记录贯通；非默认个税字段的金额断言。现有单测通过不代表覆盖了这些场景。
- **未执行**：生产库操作、完整生成 / 文件写入、Electron 操作、两机同步及门户推送；未运行 build / dist（只读审查禁止）和 local-master-cycle（未改月结或业务代码）。SQL 替身诊断不等于数据库集成验证。
- **汇总与回滚**：P0 0、P1 0、P2 2、P3 0，两项待确认、未修复。计划与实际均只改本报告，代码、数据、配置、发布四层均未变，无需回滚；撤回报告仅撤 B11 内容与对应表格，保留此前记录。不提交、不推送、不改版本与依赖；没有修复，不更新 known-issues。
- **下一批**：累计完成 11/37 批，下一批 B12 凭证表与对账。继续审查无需先作业务决定；任何三表写入或核心组件修复另按维护流程调查确认。

## B12 凭证表与对账（2026-10-14）

### 快照、链路与业务规则

- **快照**：main / `52aa72e`，应用 2.6.51；相对本地 origin/main 领先 1 个提交，未 fetch。未提交项仍为前批报告与未跟踪 `Claude导出/`；业务文件及版本无改动。本轮计划、实际均仅写本报告。
- **链路**：月度生成通过来源、期间与三表检查 → buildReportSheets 生成报销凭证、记账凭证、工资汇总、补发与保险素材 → 附件页数 → 报表指纹 → reconcileMonthlyPayrollReport 七项复核 → failed 返回失败、warning 允许继续 → 同结果复用或输出文件、保存记录。凭证表在带社保的完整生成路径产生；额度匹配、推送和打印消费结果。
- **复核覆盖**：按人补发补扣、工资表在职实发总额、C1 实付与三表实发、在职税与补发税、保险报销金额、报销凭证金额与用途自洽、工资汇总页脚。没有记账“凭证”表的财务 / 预算借贷平衡检查。
- **规则对照**：两种模式仍区分且同结果查询限定期间 / 模式 / 未过期；当前月与三表期间门禁在调用方；外部人员税随保险支付、只作提醒是既定规则，但工资记账凭证仍全额代扣，见 -09。退休 / 其他工资有代扣时应读实发，报销凭证未完整体现，见 -10。在职支出一至三非零时生成入口明确拒绝，不能把绕过该关卡直接调 builder 的结果当作新缺陷。

### R-GZ-20261014-09：外部人员个税进入工资凭证代扣贷方，借贷不平仍仅提醒放行

- **类型 / 模块**：缺陷；B12 记账凭证金额与复核覆盖。
- **位置**：`app/src/main/services/monthly-payroll/monthlyPayroll.ts:1056` 起（activeTax 使用税文件总额）、`:1376` 起（传入 buildVoucherSheet）、`:772`（仅 failed 阻止输出）；`voucherSheet.ts:119`（工资凭证代扣个税贷方）、`:149`（保险凭证个税）；`monthlyPayrollReconciliation.ts:45` 起七项检查及 `:265` 起外部税提醒。
- **触发 / 影响**：一体化数据源，社保与个税齐全，个税含不在本地在职表的人员。在职实际只扣本单位人员税，但工资记账凭证代扣贷方使用包含外部人员的总税，贷方多计；复核只给外部税 warning，生成分支仍可输出借贷不平的凭证。下游入账可能拒绝，需要人工排查和重做，未证明门户已错误入账。
- **证据**：内存加载实际 buildSalarySummaryFromIntegratedAggregates、buildReportSheets、buildVoucherSheet、reconcileMonthlyPayrollReport 及其 core。虚构在职应发 1000、税 20、实发 980，另有外部人员税 30、单位养老 100：工资凭证财务借方 1000、贷方 1030；完整复核结果 warning，只有“外部人员个税 30”提醒，没有 error。移除外部税的对照组借贷均 1000、复核 passed。
- **反证 / 区别**：保险凭证使用全员税是正确的，不能删掉外部人员申报税。B10 -02 为工资表模式补扣明细纳入外部人导致被拦截；本条为一体化模式记账凭证多计且放行，属于不同输出路径。尚未调用真实文件写出或门户入账；诊断完成到生成表格及完整复核，放行后的文件写出由调用链证实。
- **把握 / 优先级**：确定（实际函数组合）；P2，特定合法来源组合输出不可直接使用的凭证；没有证据支持实际错账。
- **如何证明 / 方向**：包含在职税与外部税的完整生成回归，分别断言工资凭证只含工资中实际代扣税、保险凭证含全部税，并分别检查每号凭证财务和预算借贷平衡。不要只将 warning 改为 error，正常外部税本应可以申报。
- **状态 / 版本**：已修复（2026-10-15）；工资凭证使用实际从在职工资扣除的个税，保险凭证继续使用个税文件全额，外部人员个税仍能正常申报但不再混入工资代扣贷方。新增两张凭证税额范围与工资凭证借贷平衡回归；类型检查、129 个测试文件 / 931 个用例、本地主本 3 个文件 / 28 个用例及构建均通过（仅有既存的大文件分块提醒）。main / `52aa72e`（工作区未提交）。

### R-GZ-20261014-10：一体化报销凭证遗漏退休及其他工资代扣，合法数据被复核拒绝

- **类型 / 模块**：缺陷；B12 报销凭证与实发汇总。
- **位置**：`app/src/main/services/monthly-payroll/monthlyPayroll.ts:1093`、`:1112`、`:1136`、`:1250`；`monthlyPayrollReconciliation.ts:190` 起 C1 核对。代扣数据支持见 `integratedPayroll.ts:344` 起简单工资重算和 `monthlyPayrollDataLoaders.ts:304` 起汇总。
- **触发 / 影响**：一体化模式，退休或其他工资存在非零代扣。C1 应发包括三表应发，但未报销仅用在职扣款，实际付款也是三表应发减在职扣款，未减退休 / 其他扣款。复核再与三表真正实发比对，报错并中止，用户无法按正确本地工资数据生成报账结果。
- **证据**：实际生成及完整复核组合，虚构在职实发 980，退休应发 100、代扣 30、实发 70，得到 C1 实付 1080、本地合计 1050，复核 failed；把相同代扣改放其他工资表，同样得到 1080 对 1050。均为单人单批次，排除 B11 多批次漏算问题。无代扣对照通过。
- **反证**：后端复核确实阻止错误报销凭证输出，所以不是静默错付；目前在职支出一至三另有有意的生成拦截，但没有找到退休 / 其他代扣禁止使用的业务规则，这两表计算明确支持应发减代扣。工资表模式及退休实发恰好为零的 `||` 回退还有关联线索，本条不把未完成的组合验证扩成额外发现。
- **把握 / 优先级**：确定（两种工资类别分别验证）；P2，合法非零代扣场景下的生成阻断。
- **如何证明 / 方向**：退休、其他工资各自代扣及同时代扣，检查 C1、汇总页脚、用途和记账凭证一致，并覆盖全额代扣使实发为零。修复时保留真实代扣，不通过清零数据绕过校验；科目归属若需业务选择，在修复调查时提出。
- **业务确认（2026-10-15）**：退休、其他工资的“代扣工资”用于发放以后发现错误，在以后月份扣回；本月报账和记账均按扣回后的实发金额列支，不另记代扣往来科目。
- **状态 / 版本**：已修复（2026-10-15）；一体化模式的其他工资、退休工资在工资汇总、自动生成表、报销凭证用途及记账凭证中统一采用“实发合计”，在职工资原有五险一金和个税代扣口径保持不变。新增退休应发100、扣回30、实发70及其他工资按实发列支的凭证平衡回归。类型检查、完整139个测试文件/965个用例、月结专项3个文件/32个用例及构建通过；并行验证时 IPC 目录扫描一度超时，隔离重跑与随后顺序全套均通过。main / `52aa72e`（工作区未提交）。

### 覆盖、验证与交接

- **已审查**：voucherSheet、monthlyPayrollReconciliation、monthlyPayrollReconciliationCore、payrollRunFingerprint 四文件全文；关联 monthlyPayroll 报表 builder、生成关卡和复用 / 输出调用，DataLoaders 金额映射、BusinessSummary 转换，findSameMonthlyPayrollRun 选择条件。阅读既有凭证与补扣脚本断言、对应 Vitest 包装、backpayTaxReconciliation、monthlyPayrollSocialAppend。
- **指纹结论**：包含表名、列、行和布局；打印用退休表有意排除；社保追加排除社保相关表，模式不同时拒绝追加。B10 -03 源登记先失效导致追加不命中、既有 warning 不复用问题不重复报告。缺失输出文件时复用分支没有存在性验证，留 B13 结合重建 / 推送补救入口检查；本批不据局部条件新增确定缺陷。
- **实际检查**：`npm.cmd run typecheck` 退出 0；`npm.cmd run test` 113 文件 / 882 用例全通过，退出 0（约 7 秒，有 SQLite experimental 警告）。只读 git status / rev-parse、rg、Get-Content；一次多文件搜索使用不兼容 PowerShell 的花括号语法失败，另一次通配文件参数未展开失败，随后通过明确路径读取完成核实，均非业务检查失败。
- **隔离诊断**：三次 `node -` 内存转译现有 TypeScript。第一次误排 buildReportSheets 参数顺序，在读取 socialSecurity.byItem 时退出 1；修正诊断调用后第二次退出 0，完成无外部税对照、外部税、在职额外扣款及退休代扣；第三次退出 0，完成其他工资代扣。诊断数据均虚构，数据库取数、身份别名与收款账户解析用内存替身，真实报表计算与完整复核函数未改写；不写临时脚本或数据库。在职额外扣款结果因已有入口拦截被排除出缺陷。
- **测试缺口**：现有凭证测试覆盖常规借贷平衡，但没有外部税；税复核测试筛选 tax check 的 issues，未结合真实凭证输出。缺少退休 / 其他代扣贯通生成测试，以及运行时记账凭证平衡断言。
- **未执行**：真实库、源文件、Excel 落盘、Electron 页面、门户上报及两机同步；build / dist 不运行，遵守只读审查。未单独执行两个 test:monthly-payroll-* 脚本：它们会生成 .codex-dev 文件，同一断言脚本已由全套 Vitest 导入执行。未改业务代码，不额外运行 local-master-cycle。
- **汇总 / 回滚**：P0 0、P1 0、P2 2、P3 0；两项确定范围限各条列出的机制，均待确认、未修复。计划和实际仅改本报告；代码、数据、配置、发布均无变化，无需回滚。撤报告只撤 B12 段落及表格行，保留前批结果。不提交、推送、改版本或依赖，无修复不更新 known-issues。
- **下一批**：累计完成 12/37 批，下一批 B13 回传文件与推送防重复。继续审查不要求用户先确定新业务口径；修复涉及三表、科目或公共核心时另行调查确认。

## B13 回传文件与推送防重复（2026-10-14）

### 快照、链路与规则

- **快照**：main / `52aa72e`，应用 2.6.51；相对本地 origin/main 领先 1 个提交，未 fetch。工作区只有此前报告修改及未跟踪 `Claude导出/`，没有计划初稿所说的业务半成品；B13 开审阻碍已不存在。计划和实际仅写本报告。
- **链路**：生成 → 当前三表与上月历史比较 → 类别 / 批次工资变动素材、在职及退休补发素材 → 写文件并保存快照；推送 → 页面按需重出 → 复核状态白名单 → prepareSalaryPush 拆分 → 按本月所有记录及恢复标记查补发重复 → 前端排队上传 → 逐文件结果和整体状态回写。历史记录可删除，重出只更新本机路径；逐文件结果随统一同步传递。
- **规则对照**：在职按类别×批次拆分；退休仅写住房补贴，明确零与留空不同；补发 success / unknown 均阻止再次自动上传，failed 可重来；恢复后本期和旧版整体成功无明细记录会转人工。生成缺基准会提醒，不把它认作无变化。warning 放行沿用确认规则，不再作为新问题。
- **边界**：后端防重判定本身保守，但依赖记录存在且完整；删除和保存失败会破坏该前提，见 -11 / -12。同月改回上月值没有回传更正，见 -13。后台从快照重出有现成能力，页面路径存在性判断妨碍实际恢复，见 -14。

### R-GZ-20261014-11：删除未月结报账记录会删除补发防重复依据，同笔补发再次放行

- **类型 / 模块**：缺陷；B13 报账记录生命周期与补发防重。
- **位置**：`app/src/main/services/monthly-payroll/monthlyPayrollRuns.ts:800`（删除）、`:1359`（期间结果查询）；`salaryPushPreparation.ts:35`、`:87`；`app/src/renderer/src/components/MonthlyPayrollPage.vue:497`、`:2466`。
- **触发 / 影响**：本月某条未月结记录已成功推送补发，随后用户删除该历史记录，再使用本月新生成记录推同一笔补发。删除把唯一 push_file_results 一起删掉，期间查询和旧版保护均看不到；补发再次放行。一体化补发是累加导入，存在重复补发风险。
- **证据**：提取实际 deleteMonthlyPayrollRun、listPeriodPushFileResults、hasLegacySalaryPush 和 decideBackpayPushBlock，SQL 使用内存状态替身。虚构旧记录有成功键、新记录为空：删除前 blocked=true；实际删除后旧行消失、blocked=false。页面仅限制已月结行不显示删除，对已推送但未月结的行没有限制，确认文字只称删除历史、不删 Excel。
- **反证**：删除有事务及操作日志，记录可以在有条件时恢复；但防重查询不读取回收站。已月结行页面不显示删除，本条限定未月结。若其他记录仍保存相同业务键或本机本期恢复标记存在，仍能拦截；复现限定唯一凭据被删且无恢复标记。未实际重复上传或发薪。
- **把握 / 优先级**：确定（删除后判定）；P2，需要先删除相关历史再重推，风险影响严重但触发有明确条件。
- **如何证明 / 方向**：成功 / unknown → 删除旧记录 → 重生成 → 同人同月同类别仍须阻止自动累加。防重依据不能随普通历史清理丢失；修复应保留可同步的业务凭据或限制删除，不删除回收机制本身。
- **状态 / 版本**：已修复（2026-10-15）；新增可同步的永久补发防重复账本，成功或结果不明的补发行级业务键独立保存，删除普通报账记录后仍参与后续防重；明确失败不入账本，仍可重试。新增删除原记录后的回归及同步分类检查；分支 `codex/review-fixes-current`。

### R-GZ-20261014-12：补发上传结果保存失败被吞掉，部分记录存在时旧版保护也不拦截

- **类型 / 模块**：缺陷；B13 上传结果持久化与防重衔接。
- **位置**：`app/src/renderer/src/components/IntegratedPortalPage.vue:893`、`:905` 起 recordSalaryImportFileResult；`app/src/main/services/monthly-payroll/salaryPushPreparation.ts:87`；`monthlyPayrollRuns.ts:1337`。
- **触发 / 影响**：同条记录先成功保存工资变动结果，随后补发已在门户成功，但这次结果回写失败。回写函数 catch 后只记日志并正常返回，调用方仍显示已导入；后续重推找不到补发键。因为 push_file_results 已有其他文件记录，旧版“完全无逐文件结果”的兜底也不触发，可能再次累加。
- **证据**：实际页面回写函数，虚构 API 抛持久化失败：函数正常 resolve、记录 1 条错误日志。配合实际期间读取、旧版判断和防重函数：保存着 salary success、整体 success、没有 backpay 结果的记录，legacyBlocked=false、retryBlocked=false。代码在远端返回成功后才调用保存，没有上传前持久化的不明状态。
- **反证**：文件结果全空且整体 success 时旧版兜底可拦；因此本条明确采用“已有另一文件结果”的场景。上传结果 unknown 正常保存时能阻止重试，现有规则有效；缺口是保存失败而继续正常流程。推送日志有警告，用户可能人工发现，但它不参与后续防重。未做真实数据库断电、Electron 崩溃或门户上传。
- **把握 / 优先级**：确定（故障注入及实际防重判定）；P2，依赖回写失败与后续重推。
- **如何证明 / 方向**：覆盖多文件部分成功后结果保存失败，以及请求发出后的进程中断；让上传前后有可靠的不明状态或持久化凭据，失败后阻止自动重试并明确要求核实。仅抛普通错误可能触发通用自动重试，不能作为完整修复。
- **状态 / 版本**：暂缓（2026-10-15）；可靠修复需在上传请求发出前先保存 unknown，门户明确返回后再更新 success / failed，并确保任一步持久化失败都转人工核实。它会改变门户推送时序并写入核心报账记录 `monthlyPayrollRuns.ts`，命中人工确认条件；依用户既定处理方式先记录并继续下一项。main / `52aa72e`（工作区未提交）。

### R-GZ-20261014-13：同月推送后改回上月金额，不生成撤回变动且没有提醒

- **类型 / 模块**：缺陷；B13 在职变动与退休房补变动的同月更正。
- **位置**：`app/src/main/services/monthly-payroll/activeSalaryChangeFile.ts:69`、`:207`、`:227`；`retireeHousingChangeFile.ts:76`、`:174`；`app/src/shared/retireeHousing.ts:162`。
- **触发 / 影响**：上月封存某项 100，本月改成 150、生成并已推到一体化；本月再改回 100 并重生成。两个 builder 始终拿上月 100 比较，认作没有变化，不输出把远端 150 改回 100 的行，也没有提示。新的“需要重推”状态不能代替缺失的更正文件，远端可能继续保留旧的 150。
- **证据**：实际在职差异及组装函数、退休差异及组装函数，用同人同批虚构数据。100→150 均产生 1 项变化；改回 100 后两种变动素材均为 0 张、warnings=[]。当前 builder 不读取本月既往回传值；推送只上传生成素材，金额设置型上传本身不会自动撤销上一次设置。
- **反证**：如果 150 没推过，则无更正需要；150→160 仍与上月不同，正常出文件。本条不是要求改变“对比上月封存”的既定基础口径，而是该基础口径之外没有处理已发生的同月回传更正。补发累加更正仍须人工，本条只指设值型工资变动，不主张开放自动补发更正。远端 150 为场景假设，没有实际连接门户验证。
- **把握 / 优先级**：确定（回到基准后无素材无提醒）；P2，已推送后再次更正时的两端金额不一致。
- **如何证明 / 方向**：同月生成→推送成功→改回上月值→再次生成，断言有更正素材或明确人工处理提醒；兼顾结果不明和未推送情形。保留封存基准，同时识别本期曾回传但现在已撤回的字段。
- **状态 / 版本**：暂缓（2026-10-15）；要识别“改回上月值”是否需要撤回，必须可靠保存本月每次已成功或结果不明的设值型回传值，并参与两机同步；当前记录只保存文件级结果，无法还原字段金额。该方案涉及业务状态结构、同步及推送口径，需人工确认后设计，不能从上月封存值自行猜测。依用户既定处理方式先记录并继续下一项。main / `52aa72e`（工作区未提交）。

### R-GZ-20261014-14：文件已丢失但路径仍在时，自动重建被跳过且重出入口隐藏

- **类型 / 模块**：缺陷；B13 文件重建的页面入口与可用性判断。
- **位置**：`app/src/renderer/src/components/MonthlyPayrollPage.vue:305`（hasAll 仅判断三条路径非空）、`:328` 起 canRebuildImportFiles；`app/src/main/services/monthly-payroll/importFileRebuild.ts:87` 起 handle；同结果复用见 `monthlyPayroll.ts:825`。
- **触发 / 影响**：记录有完整快照且保险 / 凭证 / 工资三个路径都有值，但文件被清理或移动。页面直接认为文件齐全，跳过重建；手工“重出”条件又要求全部路径为空，不显示入口。随后读取原文件失败。同内容重新生成仍可能沿用旧路径，用户不能通过现有按需恢复流程补回文件。
- **证据**：提取实际 ensureImportFilesReady 与 canRebuildImportFiles，输入带快照、三条虚构已失效路径的记录：重建 API 调用数为 0、重出条件 false。后端 handle 本会检查 existsSync 并按快照重出，但此场景不进入它。没有读写实际文件。
- **反证**：同步过来路径全空时自动重出正常，现有测试覆盖；后台直接调用重建也能处理文件不存在。本条是页面阻止正常调用的缺口，不是快照重建算法缺失。主进程工资变动文件缺失会提醒先重出，提醒本身不会恢复文件。
- **把握 / 优先级**：确定（实际页面函数）；P2，需发生文件丢失，属于恢复路径不可用。
- **如何证明 / 方向**：虚构临时文件生成后移走，保留路径再通过页面推送 / 重出；按文件可用性而非路径字符串判断，并允许用户显式调用已有重建能力。现有文件不覆盖规则仍保留。
- **状态 / 版本**：已修复（2026-10-15）；只要记录有完整报表快照，推送前即调用主进程核验文件，路径字符串仍在但文件丢失时会补建；手工“重出”入口也始终可用。后端继续复用现存文件且只补缺失项，不覆盖已有输出。新增路径齐全但仍需后端检查及无快照不误调回归；类型检查、130 个测试文件 / 933 个用例、本地主本 3 个文件 / 28 个用例及构建均通过（仅有既存的大文件分块提醒）。main / `52aa72e`（工作区未提交）。

### 覆盖、验证与交接

- **已审查**：计划 12 个独立服务 / shared 文件及 printAndRunsIpc 全文、monthlyPayrollRuns 的状态更新 / pushable / 重建 / 报表读取 / 路径映射 / 结果解析与记录查询等指定段落，额外核对删除函数；相关页面的删除、结果回写、按需重建和共享队列组装。查阅既有七组指定测试及退休回传方案相关规则。门户自动化完整脚本、并发队列及重试全流程留 B18；工资调整写入留 B14；打印渲染留 B33。
- **已有保护**：补发结果不明时正常落账会禁止自动重试；生成新记录仍能查到未删除旧记录的成功键；按实际工资类别拆补发；本地恢复标记与旧版兜底存在。快照重建覆盖六种文件素材且重名不覆盖，现有测试有真实临时 XLS / XLSX 的内容和路径验证。工资 Excel 导出调用唯一数据输出路径，打印读源细节留 B33。
- **未单报线索**：逐文件 JSON 采用读后写追加，跨机并发或同时回写可能覆盖，未构造同步冲突及并发联测；上月提醒按同类任一次 success 判断，部分文件失败时是否遗漏提醒留 B18；基准读取没有显式 sealed 条件，尚未证明当前历史导入 / 编辑路径产生不适用基准，不新增确定缺陷。文件解析失败拆分回退后仍经 rowKeys 读取拦截，不能仅凭 catch 宣称损坏文件必然上传。B07 恢复标记失效、B02 变更未标过期不重复编号。
- **实际检查**：`npm.cmd run typecheck` 退出 0；`npm.cmd run test` 113 文件 / 882 用例全通过，退出 0（约 7 秒，SQLite experimental 警告）。执行 git status / rev-parse、rg 与 Get-Content；HEAD 与修改范围保持不变。
- **隔离验证**：三次 `node -` 均退出 0。第一组实际删除 / 查询 / 判定及页面结果回写故障注入；第二组在职 / 退休同月改回基准的差异与组装；第三组文件路径保留时页面恢复入口。均使用内存转译和虚构数据；SQL、API、日志使用替身，不触碰真实库、文件、门户，不落临时脚本。复核现有测试通过不代表这些生命周期场景已有覆盖。
- **测试缺口**：删除唯一防重凭据；远端成功而本地保存失败（含部分文件已有结果）；已推送后同月回到上月值；保留路径但文件已丢失的页面到重建闭环。
- **未执行**：Electron 页面真实点击、真实文件删除 / 恢复、门户上传、发薪、同步、真实数据库故障和进程中断；不运行 build / dist（只读审查禁止），未改业务代码不追加 local-master-cycle。现有单测使用自己的隔离数据库 / 临时目录，与生产数据无关。
- **汇总 / 四层回滚**：P0 0、P1 0、P2 4、P3 0；四项均待确认、未修复，确定范围限各条明示的机制。计划与实际仅改本报告；代码、数据、配置、发布均未变，无需回滚。撤报告仅撤 B13 内容及表格行，保留前批用户决定。未提交、推送、改版本 / 依赖；无修复，不改 known-issues。
- **下一批**：累计完成 13/37 批，下一批 B14 工资调整写入。继续审查无需先确定新业务口径；修复防重持久化、三表写入及核心组件时另按维护流程调查确认。


## B14 工资调整写入（2026-10-14）

### 快照、链路与规则

- **快照**：main / `52aa72e`，应用 2.6.51，相对本地 origin/main 领先 1 个提交，未 fetch。工作区已有本报告修改及未跟踪 `Claude导出/`；没有业务代码修改。计划和实际只更新本报告。
- **链路**：工资工具栏选择简表 / 人员明细 → 预览、勾选 → IPC 校验 → 重新取数比对 → 留痕事务写入；乡镇补贴从本地表与设置核算，沿用同一留痕服务。撤销检查当前值与上次写后值一致再恢复。核对 business-rules 的调资、退休房补及乡镇补贴章节和 known-issues。
- **规则**：简表只比 001 批次四项金额；工资表模式导出差异、不改在职工资，人员编号仍可补空。房补取上年 12 月历史及文件最新一期基本养老金，重复、缺失、无效基数跳过。乡镇补贴比实际其他一、排除其他补贴占用。降低 / 清零默认不勾选，不改变既定业务规则。

### R-GZ-20261014-15：预览后金额变化仍沿用旧勾选，可能未经重新确认降低工资

- **位置**：`app/src/main/services/salaryBrief/salaryBriefAdjustment.ts:181` 起；同机制见 `housing-subsidy/newHousingSubsidy.ts:176`、`township-allowance/townshipAllowanceCheck.ts:102`；最终写入 `loggedFieldUpdates.ts:53`。
- **触发 / 影响**：预览显示本地 100 → 简表 150，普通差异默认勾选；此后手工修改或同步把本地改为 200。执行仍只提交人员与字段键，后端重新比对得到 200 → 150，但同键仍被选中，直接写入降低值，未让用户确认新的差异。
- **证据**：内存转译实际简表解析、匹配、差异、预览及 apply 服务，用虚构行调用预览，再改本地值，执行返回成功；传给写入边界的行现值为 200、after 为 150，无过期提示。房补和乡镇补贴静态核对同样只按键筛选，没有携带预览金额；不宣称两者都已运行完整动态复现。
- **反证**：若现值恰好已等于目标，差异消失，会被跳过；撤销也保护后续改动。但现值变成另一个仍有差异的数不会让键失效。事务保证这次写入与日志一致，不能证明金额仍获用户认可。
- **把握 / 优先级**：确定；P2，依赖预览至执行之间发生变化。不是每次正常调资都会误写。
- **验证 / 方向**：覆盖现值、目标文件、期间或模式在预览后变化；执行核对用户确认的旧值及目标值，变化时要求刷新，写入层也应防止覆盖后续修改。修改三表写入及公共留痕服务需另行调查、人工确认。
- **状态**：暂缓（2026-10-15）；正确修复需把预览时确认的旧值、目标值和期间带到执行端，并在写入事务内做条件更新；这会改变在职工资、退休工资及乡镇补贴写入保护，命中 AGENTS.md 的三张工资表写入人工确认条件。依用户既定处理方式先记录并继续下一项；main / `52aa72e`（工作区未提交）。

### R-GZ-20261014-16：人事人员编号重复仍匹配首人，简表金额可能写给错误人员

- **位置**：`app/src/main/services/salaryBrief/salaryBriefAdjustment.ts:106` 起重复编号处理，以及 `shared/salaryBrief.ts` 的编号优先匹配；页面普通差异默认勾选。
- **触发 / 影响**：人事信息里甲、乙共享编号 C，简表 C 对应乙。服务发现冲突只加 warning，编号映射仍保留按 id 排序的甲；匹配优先于姓名，乙的简表工资可能被写给甲。
- **证据**：实际服务使用虚构甲 / 乙、同编号 C、简表姓名乙和岗位工资 150。预览产生甲的 100 → 150 普通差异，附重复编号警告；按预览键执行，写入边界收到甲的更新。没有人工指定参与。与规则“编号冲突交人工”不符。
- **反证**：页面展示 warning，人工仔细核对可以避免；编号唯一时按编号匹配本来就是正确规则，可以兼容简表错别字，不应改成强制姓名相等。简表内重复编号另有跳过，不能覆盖人事表已存重复的情况。
- **把握 / 优先级**：确定；P2，前提是已有重复编号数据，可能来源于手工维护或导入，不主张正常唯一数据也会受影响。
- **验证 / 方向**：让歧义编号不能自动选中任一人员，覆盖交换两人记录顺序、其中一人不在职、人工指定等场景；保留正常唯一编号的优先级。
- **状态**：暂缓（2026-10-15）；应将重复人员编号视为歧义并禁止自动匹配，只有人工明确指定后才能继续。该调整会改变调资简表到在职工资的人员匹配与写入范围，命中 AGENTS.md 的三张工资表写入人工确认条件。依用户既定处理方式先记录并继续下一项；main / `52aa72e`（工作区未提交）。

### R-GZ-20261014-17：调资成功后刷新清空结果，导出清单入口消失

- **位置**：`app/src/renderer/src/components/SalaryBriefPanel.vue:46` 起 runPreview、`:72` 起 apply，以及模板 result 条件显示的清单按钮。
- **触发 / 影响**：执行成功将结果存入 result，随后自动 runPreview；成功预览把 result 置 null，结果说明和打开差异清单按钮随即消失。工资表模式依赖该清单手工修改源表，操作衔接受阻。
- **证据**：提取实际 apply / runPreview 函数，API 返回虚构 exportPath，再成功刷新，最终 result=null。模板明确以 result 为显示条件。
- **反证**：文件没有被删除，成功消息仍短暂显示路径，用户可去数据输出目录寻找；因此不是导出数据丢失，定 P3。
- **验证 / 方向**：执行后刷新差异仍保留本次结果及打开入口；更换文件或明确新一轮操作时再清理。未实际打开 Electron 页面。
- **状态**：已修复（2026-10-15）；执行成功后的自动重新比对保留本次结果和差异清单入口；用户主动重新比对、重新指定人员、换文件或撤销时仍按原规则清理旧结果。类型检查、130 个测试文件 / 933 个用例、本地主本 3 个文件 / 28 个用例及构建均通过（仅有既存的大文件分块提醒）；main / `52aa72e`（工作区未提交）。

### R-GZ-20261014-18：退休房补已写入后明细导出失败，整体报错掩盖部分完成

- **位置**：`app/src/main/services/housing-subsidy/newHousingSubsidy.ts:188`、`:195`；`loggedFieldUpdates.ts:59` 已提交事务；RetireeHousingPanel 的 apply 错误路径。
- **触发 / 影响**：退休房补及操作日志已经提交，随后核算明细输出遇到目录权限、磁盘等错误。异常传给页面，用户只收到失败，成功后的 changed 和预览刷新不执行，容易误以为金额没改；再次执行也无法自动得到首次写入的同一份差异明细。
- **证据**：实际 applyRetireeHousing 函数，虚构上下文、写入边界标记成功后，输出函数注入异常，结果 committed=true 且整个调用 rejected。源码确认提交发生在输出之前，未对部分完成作结构化返回。
- **反证**：数据库事务及留痕仍完整，可通过原有日志 / 撤销查验；本条不是金额写入回滚失败，也没有证实数据损坏。故障注入使用内存替身，没有模拟真实磁盘故障。
- **把握 / 优先级**：确定（执行顺序与错误反馈）；P2，仅导出失败时触发。
- **验证 / 方向**：写入成功、明细失败时明确报告部分完成并提供可重试明细路径，测试不能只断言抛错；避免为了文件失败盲目撤销期间后续合法修改。
- **状态**：已修复（2026-10-15）；核算明细导出失败不再把已经提交的退休房补写入伪装成整体失败，返回信息明确说明数据已写入并留痕、文件未生成、请勿重复执行及实际失败原因。新增文件写出故障注入回归；类型检查、130 个测试文件 / 934 个用例、本地主本 3 个文件 / 28 个用例及构建均通过（仅有既存的大文件分块提醒）。main / `52aa72e`（工作区未提交）。

### 覆盖、验证与交接

- **覆盖**：计划 13 文件的调资、退休房补、取数、乡镇核对、公共留痕、调整 IPC 和四个页面组件；阅读五组对应单测。核实历史基数、批次限定、编号补空、模式分流、选择与撤销保护。未把门户、统一同步或月度报表全链路算入本批。
- **已有保护与去重**：重复当前工资行不猜；缺养老金 / 上年基数不自动清零；无更新不留空批次；写入与日志同事务；撤销遇到后续变化跳过。B02 已记的报表未标过期与跨机整数 ID 撤销问题不重复编号。撤销按整条更新的全部字段共同检查，比逐格恢复更保守，不认作覆盖后续值的新缺陷。
- **实际检查**：最终 `npm.cmd run typecheck` 退出 0；`npm.cmd run test` 113 文件 / 882 用例全通过，退出 0（14.29 秒）；`npx.cmd vitest run tests/unit/rendererSettingsKeys.test.ts tests/unit/salaryPrintHtml.test.ts` 单独复跑 2 文件 / 18 用例通过，退出 0。
- **过程限制**：最初并行检查中两个测试显示失败，尚未取得完整失败原因与最终汇总时，会话续接后原进程 ID 不可查询；不把该次说成通过，也不能断言必然是超时。第一次定向复跑漏了 unit 路径，提示没有测试文件、退出 1，修正后上述定向及全套检查通过。类型检查最终另行捕获退出码 0。
- **隔离诊断**：三次 `node -` 内存诊断均退出 0：实际调资服务的过期预览与重复编号；实际页面执行和刷新清空结果；房补实际 apply 顺序的输出故障注入。虚构数据与 SQL / 文件读取 / 写入边界替身，不触碰生产库，不落临时诊断脚本。写入请求已验证，不把边界替身等同真实数据库集成验证。
- **测试缺口**：现有测试覆盖常规模式、编号补空冲突、导出、写入后改值再撤销；缺少预览后改值再执行、已存双人同编号、页面结果保留、写入成功后导出失败场景。
- **未执行**：真实库及人员文件、Electron 点击、门户上传、两机同步、真实文件故障；build / dist 未执行（只读审查），未改代码不追加 local-master-cycle。现有单测自带的隔离临时文件 / 数据库不涉及生产数据。
- **汇总 / 回滚**：P0 0、P1 0、P2 3、P3 1，均未修复。计划和实际仅更新本报告；代码、数据、配置、发布四层未变，无需回滚。撤销报告只撤 B14 段落与对应表格行，保留既有用户决定。不提交、推送、改版本或依赖；无修复不改 known-issues。
- **下一批**：累计完成 14/37 批；下一批 B15 年度调整。没有需要用户先决定的新业务口径，可以继续审查；实际修复按维护规则另行调查和确认。


## B15 年度调整（2026-10-14）

### 快照、链路与规则

- **快照**：main / `52aa72e`，应用 2.6.51；工作区已有本报告修改及未跟踪 `Claude导出/`，业务文件无修改。计划与实际只写本报告，不读取真实人员文件或数据库。
- **链路**：AnnualAdjustmentPage 的个税生成从在职工资汇总所选收入字段及扣除；社保向导跟随工资设置模式，从工资表或本地在职工资计算基数、五险一金，预览自动 / 多批次手选计划，执行时重新生成计划。工资表模式先备份并回写原工资表、校验合计，再可选回写数据库，随后生成社保、公积金、内部变动明细并归档已消费账号表。
- **规则核对**：本地模式按身份证与批次汇总，工资表模式保留；输出使用唯一数据输出路径，工资表原地回写前另存备份。公式和页面展示口径一致，本批仅审程序内部一致性，不评估费率是否符合现行政策、不提供申报政策建议。对三表、同步、导入、历史、核心公共组件的实际修复均需另行调查及确认。

### R-GZ-20261014-19：个税导出将实际为零的公积金替换为公式金额

- **位置**：`app/src/main/services/annualAdjustmentHelpers.ts:630` 附近 `sumField('公积金') || ...`，调用 `annualAdjustment.ts:generatePersonalTaxImportWorkbook`。
- **触发 / 影响**：在职工资某人公积金实际为 0，其他计薪字段非零，字段结构齐全。个税生成将 0 当成缺失，自动用年度公式重算，输出与本地工资真实扣除不一致的公积金金额。
- **证据**：内存转译实际 buildPersonalTaxRows，虚构岗位工资 1000、公积金 0，其余公式金额为 0，返回 housing=130；把实际公积金改为 1，返回 housing=1。证明仅因零值触发替换，非统一按公式导出。后续模板直接使用 row.housing。
- **反证**：实际公积金非零时保留汇总值；年度基数更新本来允许重新核算，但独立个税导出读取当前工资，不能把“实际扣除为 0”推断为尚未计算。本条不计算税款或断言具体税额偏差。
- **把握 / 优先级**：确定；P2，零扣除人员的导出不一致。
- **验证 / 方向**：区分有效 0、字段不存在和无效数据；实际扣除应保持 0，若需估算应明确显示而非静默替代。覆盖多批次合计为零及正数对照。
- **状态**：已修复（2026-10-15）；在职工资存在“公积金”字段时始终使用实际汇总，明确零值不再被公式金额替换；只有字段不存在时才使用原有公式估算。新增零值、正数及缺字段回归；类型检查、131 个测试文件 / 936 个用例、本地主本 3 个文件 / 28 个用例及构建均通过（仅有既存的大文件分块提醒）。main / `52aa72e`（工作区未提交）。

### R-GZ-20261014-20：手选批次已不存在时，社保回写将剩余批次金额全部清零

- **位置**：`app/src/main/services/annualAdjustmentHelpers.ts:406` 起 resolveSocialBaseManual；`annualAdjustment.ts` 执行时重新建计划并传入旧 batchSelections；adjustmentIpc 原样传参。
- **触发 / 影响**：预览选中批次 002，执行前数据维护或同步改变了批次，执行计划中仍是多批次歧义但只剩 001 / 003。旧选择 002 没有对应行，函数没有检查其属于当前候选集，所有行都走“不等于 chosen → 0”，目标 150 无处写入且原金额被清空。
- **证据**：实际函数输入当前 001 / 003、旧选择 002、新值 150、旧合计 110，输出两行 value 均为 0，reason 仍为“多批次已选批次 002”。applyIntegratedPlan 按这些值写库并重算，没有校验更新之和等于 sourceValue。
- **反证**：无并发变化、页面选择仍有效时，该函数会将金额集中到所选批次，这是现有业务设计；不把合法集中本身报错。若重建计划已经转为自动项，此手工分支不触发。本条限定仍有多批次歧义且旧批次消失。未模拟真实同步过程或写生产库。
- **把握 / 优先级**：确定（无效选择的处理）；P2，依赖预览后数据变化，不是正常静态选择必然清零。
- **验证 / 方向**：写入前核实选择仍在候选集，失效则要求重新预览；校验各更新金额之和与目标一致。覆盖有效选项、不存在选项和计划变化。
- **状态**：暂缓（2026-10-15）；建议在执行前校验旧选择仍属于当前候选批次，并校验各更新金额合计等于目标金额，否则要求重新预览。该方案会改变三张工资表的写入计划，命中 AGENTS.md 人工确认条件，先记录且不实施；main / `52aa72e`。

### R-GZ-20261014-21：多批次确认列表截断，未展示项目仍按默认批次执行

- **位置**：`app/src/main/services/annualAdjustment.ts:previewSocialInsuranceBase` 的 manualChanges `.slice(0, 500)`；`annualAdjustmentHelpers.ts:415` 缺少选择回退 defaultBatchCode；AnnualAdjustmentPage.confirmApply 只提交预览列表。
- **触发 / 影响**：待手选的“人员×字段”超过 500 项。页面只显示前 500 项且无截断警告，执行却重建全部计划；其余没有提交选择的项目按默认 001（或首批次）集中写入并清掉别批次。这部分用户无法核对或改选。
- **证据**：实际预览函数和手选解析函数，构造 501 项。返回预览 500 项，按这 500 项提交选择 002 后，完整解析仍得到 501 项；隐藏的第 501 项被写到默认 001、002 置零。无需伪造 IPC 或并发变化。每人最多五项，门槛并非必须有 501 人。
- **反证**：不超过 500 项时正常；普通自动项的展示截断不等于这个需要人工选择的缺口。默认批次本身是页面明确规则，本条问题在于仍有待选项完全不可见且无分页、阻止或告知。
- **把握 / 优先级**：确定；P2，限定较大批量多批次场景。
- **验证 / 方向**：完整分页或确认覆盖全部手选项；不以缺选择自动证明已确认。覆盖 500 / 501 条边界和每人多个字段。
- **状态**：暂缓（2026-10-15）；建议取消手选项截断或做分页，并在任何待选项未明确选择时禁止执行。该方案会改变三张工资表的写入确认与计划，命中 AGENTS.md 人工确认条件，先记录且不实施；main / `52aa72e`。

### R-GZ-20261014-22：五险一金回写合计校验遗漏公积金

- **位置**：`app/src/main/services/annualAdjustmentHelpers.ts:2237` 起 validateUpdatedSalaryInsuranceTotals，仅四项保险 mappings，没有公积金；`annualAdjustment.ts` 工资表写回之后调用。
- **触发 / 影响**：回写工资表的公积金实际结果与计划不一致，但四项保险一致，流程仍继续，不能实现注释宣称的“五险一金合计一致”关卡。后续数据库及申报表按计划金额输出，工资表偏差不会被该关卡拦截。
- **证据**：实际校验函数输入计划公积金 150、养老 80，工资表摘要公积金 0、养老 80，正常返回。其余保险计划未声明，不影响这个遗漏的证明。
- **反证 / 边界**：正常 Excel 回写成功时公积金可能本来就一致；本批没有构造真实 Excel 写错公积金的样本，不能宣称日常执行必然写错。本条确认的是防线漏项，不是已证实发生的金额损坏。
- **把握 / 优先级**：确定（校验遗漏）；P3，需另有回写偏差才产生业务影响。
- **验证 / 方向**：补公积金一致性检查，以及各项一致 / 单项差一分的用例；核实摘要中公积金字段映射，避免只补形式断言。
- **状态**：已修复（2026-10-15）；写回后的合计校验已纳入“住房公积金 → 公积金”映射，公积金相差一分钱即拦截。新增金额一致与差一分钱回归；main / `52aa72e`（工作区未提交）。

### 覆盖、验证与交接

- **覆盖**：三个计划文件的服务入口、辅助函数、生成的 Excel COM 脚本及页面；关联 adjustmentIpc 和 IPC 权限声明。覆盖表头及固定列读取、金额 / 身份处理、源组合、批次计划、工资表备份回写、汇总关卡、种子入库、已有行事务更新、三类模板输出、账号缺失清单、归档和临时脚本清理。生成的 PowerShell 仅阅读，不执行。
- **已有保护**：数据库更新在事务中、会重算应发实发；种子仅在在职表为空时插入且有导入批次；非空目标缺人员会展示，不静默新增。身份证字符串处理、社保与公积金模板文本列、输出重名避让和工资表备份均存在。公积金账号缺失有清单，不报作完全无提醒。
- **去重 / 其他线索**：B02 的回写未使报表过期、空表种子取电脑月份不重复编号。年度执行也有“数据库已提交而后续模板导出失败，界面整体报错”的部分完成风险，与 B14 -18 同机制，作为扩展调用方记录；工资表备份路径仅成功返回时显示，错误恢复体验同样需在修复调查核对。变动明细的期间和批次使用默认值，仅为内部核对表，不宣称会直接错误上报。模板个税证件列未显式设文本格式，实际模板可能已设置，本批未执行 COM，暂不确定为缺陷。未对未被现役入口调用的旧五险明细助手推断生产影响。
- **测试现状**：对 app/tests、app/scripts 搜索 annualAdjustment / annual-adjustment / social-base / buildPersonalTaxRows，未找到针对本模块的直接测试引用。不能把全套通过解释成年度调整已有回归覆盖。
- **实际检查**：`npm.cmd run typecheck` 退出 0；`npm.cmd run test` 113 文件 / 882 用例通过，退出 0，6.77 秒，只有 SQLite experimental 提示。git status、rev-parse、package.json 版本及源码 / 文档搜索读取完成；无业务代码修改。
- **隔离诊断**：两次 `node -` 均退出 0。第一组实际 helper 内存转译，SQL / 元数据依赖用虚构替身，验证零公积金与正数对照、无效批次、校验漏项；第二组提取实际预览及手选函数，构造 501 项验证截断。无真实 SQL 更新，无 Excel 落盘，无临时脚本文件；动态证据只支持各条明确说明的函数行为。
- **未执行**：真实库、Excel COM、申报网站、真实工资 / 公积金账号文件、两机同步、生产回写和备份恢复；build / dist 不运行（只读审查），未修改业务代码，不额外执行 local-master-cycle。没有安装或变更依赖。
- **汇总 / 四层回滚**：P0 0、P1 0、P2 3、P3 1；均待确认、未修复。计划和实际仅更新本报告；代码、数据、配置、发布四层都未变，无需回滚。撤报告仅撤 B15 段落与表格行，保留前批结果和用户决定。未提交、推送、改版本；无修复不更新 known-issues。
- **下一批**：累计完成 15/37 批；下一批 B16 授权、IPC 安全与文件访问。继续审查无需先确定新业务口径；本批修复涉及三表写入时需按维护流程另行确认。


## B16 授权、IPC 安全与文件访问（2026-10-14）

### 快照、边界与已有保护

- **快照**：main / `52aa72e`、应用 2.6.51。工作区只有此前审查报告修改与未跟踪 `Claude导出/`；计划和实际只写本报告，没有读取真实凭据、授权文件或生产库。
- **入口**：主窗口设置 sandbox、contextIsolation、关闭 Node；ipcGuard 限定同一个主窗口及 mainFrame、页面 URL；工资 IPC 使用 createSecureIpcMain，报账注册前缀后走同一安全校验。未知通道注册即拒绝。授权通道另外包装 sender 校验，允许授权前操作是其用途。
- **已有保护**：写 / 导出 / 管理权限有明确登记，登录记忆使用系统加密并绑定密码和角色指纹，普通环境角色覆盖不能作用于打包版。webview 挂载清掉 preload、关闭 Node，精确匹配站点来源并阻止越界导航 / 重定向；通用设置有键白名单，报账 CRUD 有仓库 / 操作白名单。safe-file 只接受 GET / HEAD、限定图片 / PDF、realpath 后检查业务根及大小。外来压缩包有文件大小、条目数、单条目和总解压量限制。
- **说明**：这些保护并不等于全部业务读取策略或所有后台入口都正确，以下分别记录。维护规范与架构安全边界已复核；不改变既定登录习惯、权限分类或授权协议。

### R-GZ-20261014-23：授权缓存直接信任本地有效标记，未复核真实性及设备绑定

- **位置**：`app/src/main/services/licenseService.ts:347` readCache、`:375` statusFromCache、`:944` getCachedLicenseStatus；`ipcSecurity.ts` 授权判定直接使用返回 valid。
- **触发 / 影响**：没有离线授权文件时，本地缓存只校验 valid 为布尔、cachedAt 为字符串；取缓存不校验服务端签名、当前设备、产品或保存的授权码。标记 source 为 offline 时还跳过七天缓存新鲜度检查。本地可写缓存的使用者可使写层把未经可信验证的状态当成有效授权；旧机器缓存复制也没有设备复核。
- **证据**：完整实际 licenseService 在打包模式的内存运行，文件读取替身仅提供虚构缓存，无真实授权或服务器；缓存的设备与虚构当前设备不同、时间远早于七天，getCachedLicenseStatus 仍返回 valid=true。未生成或修改任何实际授权文件。
- **反证 / 定级**：真正离线文件有签名、设备和日期校验；正常在线缓存有七天有效期及单位匹配。本条只针对缓存成为可信事实的分支，不表示远程网站可直接绕过授权。需要本地文件写权限，P2，不提升为远程高危。
- **验证 / 方向**：缓存应保存可验证且绑定产品、设备、授权码的凭据，不能由未认证 source 字段放宽期限；覆盖缓存篡改、换机、不同码、过期及合法网络宽限。完整防护需同时审查可配置服务端 / 公钥的信任来源，不仅给 JSON 加本机可重算的校验和。
- **状态**：暂缓（2026-10-15）；需要先确定授权缓存采用何种可验证凭据、设备绑定与有效期规则，涉及授权信任架构，不能用本机可重算标记代替签名。命中核心安全组件人工确认条件；main / `52aa72e`。

### R-GZ-20261014-24：无效离线文件优先返回，在线续期后业务仍被拒绝

- **位置**：`app/src/main/services/licenseService.ts:944` 起，`if (offline) return offline`；在线 verifyLicense 成功写缓存但不更新或撤销旧离线文件。
- **触发 / 影响**：曾导入离线授权，其后到期或损坏；在线校验 / 续期成功，得到有效在线缓存。业务 IPC 调用 getCachedLicenseStatus 时，只要旧离线文件存在便返回它的无效结果，不检查新在线缓存，导致刚成功验证又无法操作。
- **证据**：完整实际服务、打包模式、虚构过期离线文件和当前有效在线缓存，返回 valid=false、reason=expired；移除离线文件条件则可进入缓存分支。离线日期检查在验签前发生，本诊断不需也没有伪造签名。
- **反证**：没有离线文件或离线文件仍有效时不触发；手动更换为有效离线文件能恢复。不能简单忽略所有离线拒绝原因，否则可能放宽设备或撤销边界，修复需定义可信凭据优先级。
- **把握 / 优先级**：确定；P2，合法续期后被旧状态挡住。
- **验证 / 方向**：覆盖离线到期→在线成功→业务 IPC、损坏离线文件、有效离线且断网、服务端明确禁用等组合；防止一个分支修复导致另一个分支失守。
- **状态**：暂缓（2026-10-15）；需要确定有效在线凭据、有效离线凭据、过期或损坏离线文件及服务端禁用之间的优先级。该决定属于授权协议，先记录不实施；main / `52aa72e`。

### R-GZ-20261014-25：报账只读角色可调用历史工资查询，绕过工资查看权限

- **位置**：`app/src/main/ipc/ipcChannelPolicies.ts` 的 history-salary:list-periods / query-records / get-record-raw 登记为 core.read；`handlers/historySalaryIpc.ts` 原样转交；preload 暴露对应三个方法。
- **触发 / 影响**：仅有 reimbursement-viewer 的会话没有 payroll.view，但有 core.read。其可调用历史工资列表与原始字段接口，读到本单位人员身份、工资值与历史原始信息；主窗口 sender 校验不会区分这些业务角色。
- **证据**：实际角色映射、策略表和 assertIpcSecurity，虚构有效授权并隔离 sender 前置校验：同一报账只读角色调用 worksheet:list-records 被拒，三个历史工资读取通道均获准。核对实际服务 queryHistorySalaryRecords 返回姓名、id_card、values_json 映射结果，raw 读取返回 raw_json；服务没有追加 payroll.view 断言。
- **反证 / 边界**：仍需要登录、有效授权和可信主窗口；不是外部 webview 可直接读取。界面隐藏工资菜单不是后端权限保护。本条不把所有 core.read 通道一概认定为漏洞，其他统计 / 子表读取需逐通道核实数据范围。
- **把握 / 优先级**：确定；P2，角色隔离失效，未读取任何真实工资数据。
- **验证 / 方向**：工资查看权限必须覆盖各工资数据读取入口，补跨模块角色矩阵；保留真正公共设置的 core.read。IPC 权限分类属于核心安全组件，修改需人工确认。
- **状态**：暂缓（2026-10-15）；建议将三个历史工资读取通道归入 payroll.view，并补角色矩阵。修改 IPC 授权分类命中 AGENTS.md 人工确认条件；main / `52aa72e`。

### R-GZ-20261014-26：自动导入绕过 IPC 授权关卡，授权失效仍可进入业务写入

- **位置**：`app/src/main/main.ts:623` 无条件启动监控；`excelImportWatcher.ts:74` 启动扫描、`:186` 起 importExcelFileUnguarded、`:210` 直接 commitExcelImport；`excelImport.ts:253` 起队列、读取及入库链路没有授权检查。
- **触发 / 影响**：程序授权已无效，用户向固定导入目录放入可识别且通过业务校验的工资明细。页面手动导入受 IPC 授权限制，但启动 / 文件事件监控直接调用服务，仍可追加业务数据。自动导入不经过同一写层授权关卡。
- **证据**：阅读主进程无条件启动、初始扫描、事件→队列→处理路径；提取实际 importExcelFileUnguarded，虚构可识别在职工资文件、解析与提交边界替身，无授权依赖时仍到达 commit 一次。commit 的队列包装及内部源码没有授权查询。没有实际监听目录或写数据库。
- **反证**：文件仍须满足格式、期间、身份与只增不改规则；已有行不会因此被任意覆盖。后台服务可在未登录时运行不必然是缺陷，本条限定商业授权失效也未被检查，不要求每个自动任务必须依赖交互会话。启动邮件检查已显式检查授权，可作现有预期对照。
- **把握 / 优先级**：确定（静态路径与边界到达）；P2。本条也回应 B05 留下的后台授权边界线索。
- **验证 / 方向**：在实际写入前复核授权，覆盖启动时已过期、监控运行中失效、恢复授权后继续处理；拒绝时不得把合法源文件当格式错误移入失败目录。自动同步亦直接调用服务、无显式授权检查，列为同类扩展调用方；本批不宣称做过其完整失效状态集成验证。
- **状态**：暂缓（2026-10-15）；建议在真正提交业务写入前复核授权，拒绝时保留源文件并等待授权恢复。后台无登录状态下如何处理待导入文件需确定，且涉及授权边界；main / `52aa72e`。

### 覆盖、验证与交接

- **覆盖**：授权服务与硬件指纹、IPC 包装 / sender 守卫 / 策略表 / 授权注册、appApi 登录及 open-path 段、core 登录 / 权限 / 审计 / 脱敏、外来文件限制、窗口安全、报账路径 / 通用设置 / CRUD 策略 / 注册包装与 safe-file。preload 检查桥接方式、固定通道调用与事件包装、历史工资暴露方法；未逐项执行全部业务接口。关联检查主窗口创建、监控启动、自动同步调度、历史工资实际取数。
- **排除与限制**：external-site-cred:get 只返回账号及 hasPassword，不返回明文；读取秘密仅主进程内部使用。safe-file 的多个根目录由路径函数确保存在，未把“某个目录缺失使 Promise.all 失败”的局部假设单报。默认登录密码由现有测试明确要求，本批记录其现状，不擅自修改或把它称作新回归。app:open-path 直接 shell.openPath、通用报账路径主要做词法范围检查，作为纵深防护线索保留，未构造主窗口受控及链接替换的完整攻击链，不认定已证实远程执行或越界读。
- **授权信任扩展线索**：离线内嵌公钥有固定指纹限制，但配置 / 环境 / 文件公钥读取范围更宽，在线服务端亦可配置；均需有本地配置控制能力。已纳入 -23 的修复调查范围，未额外构造自签授权或连接服务器。
- **测试阅读**：authPermissions、ipcBoundary、ipcWritePermissions、settingsIpcAccess、safeFileProtocol、windowSecurity、externalFileGuard、preloadTypeSurface、portalOriginGuard，另查看 Electron 安全测试启动脚本及 harness。现有测试覆盖可信窗口、常用写权限、设置键、文件限制与正常预览，未覆盖本批四项跨入口情形。
- **实际检查**：`npm.cmd run typecheck` 退出 0；`npm.cmd run test` 113 文件 / 882 用例通过，退出 0，15.81 秒，SQLite experimental 提示。git status / rev-parse / 版本读取及源码检索完成。一次 rg 使用 PowerShell 未展开的 autoSync* 文件参数报错，随后明确读取 autoSync.ts 完成核查，不是业务测试失败。
- **隔离验证**：两次 `node -` 均退出 0。第一组完整授权服务使用虚构文件系统、设备和单位，验证未认证缓存与离线优先级；第二组实际角色 / 策略 / 安全函数验证跨模块读取，另提取实际监控处理函数验证提交边界。第二组 sender 与有效授权是明确的前置替身，没有宣称绕过 sender；现有单测另验证 sender 本身。
- **未执行**：真实授权服务器、实际授权文件 / 公钥 / 系统凭据、生产文件和数据库、应用启动、webview 或两机同步。`npm.cmd run test:electron-security` 未执行：脚本会启动 Electron、编译临时 harness 且依赖已有 dist / preload / worker 制品；本轮保持不启动应用、不构建的审查边界，因此不能声称实际 Electron 安全回归通过。build / dist、local-master-cycle 未执行，无相关代码修改。
- **汇总 / 四层回滚**：P0 0、P1 0、P2 4、P3 0，均待确认、未修复。计划与实际仅写本报告，代码、数据、配置、发布四层均未变，无需回滚；撤报告仅撤 B16 段落和表格行，保留前批结果。未提交、推送、改版本或依赖，无修复不改 known-issues。
- **下一批**：累计完成 16/37 批，下一批 B17 报账批次。继续审查无需先确认新业务口径；授权、角色策略和后台写入修复需按维护规则另行调查确认。

## B17 报账批次（2026-10-14）

### 快照与已有保护

- **快照**：main / `52aa72e`，应用 2.6.51；工作区仅本报告已有改动与未跟踪 `Claude导出/`。本批仅续写报告，未修改业务代码或真实数据。
- **范围**：计划内四个 IPC 文件、reimbursementPackage、batchReportNotes、sourceReimbursementService、balanceService、paymentService、accountingCheckDataService、仓库 index / paymentVoucher、crudPolicy 与 ImportDialog；关联 invoiceInstallmentService、shared/invoiceInstallments、已报发票页面推送 / 撤销入口、两种字典导出入口和 excelIo 写入链路。
- **已有保护**：确认前重新读取发票并核验状态、金额及已生成内容指纹；确认事务保存分期与批次。已报金额受剩余金额约束，活动分期阻止删除及覆盖导入。撤销保留取消标记并事务处理来源记录；页面和后端结果明确提醒已推送批次需人工去门户删除，不将既定人工流程报成缺陷。备注按本机发票号回补，歧义不猜测；报账导入表本身使用不重名路径。

### R-GZ-20261014-27：报账导入跳过策略虚报写入数并吞掉非重复错误

- **位置**：`app/src/main/reimbursement/ipc/import.ts:243`–`:249`、`:257`；`ImportDialog.vue` 默认 skip，成功提示直接展示 insertedCount。
- **触发 / 影响**：银行账号或记账科目已有唯一键相同的行，再以默认“跳过重复”导入。INSERT OR IGNORE 实际 changes=0，代码仍增加 insertedCount，显示“共写入 1 条”，用户无法知道新增、跳过的真实数量。同一 catch 还忽略所有 SQL 写入异常，非重复失败也可能以 success=true 完成，掩盖缺失行。
- **证据**：内存转译实际 setupImportIpc 并调用实际 import:execute；工作簿、文件授权为虚构替身，数据库为内存 SQLite，bank_account 使用与迁移相同的账号唯一约束。导入已有虚构账号返回 success=true / insertedCount=1，但库中行数未变；新账号对照确实增加一行。用仅存在于诊断内存库的 ABORT 触发器模拟非重复写入错误，skip 返回 success=true / insertedCount=0；append 对照返回失败。触发器用于注入错误，不声称生产存在该触发器。
- **定级 / 反证**：确定，P2。重复行确实没有覆盖旧数据，缺陷在结果真实性和错误分类；没有声称普通重复会损坏原记录。非重复异常验证支持错误处理缺陷，不推断发生频率。
- **方向**：按实际 changes 计数，分别反馈新增 / 跳过；仅明确的重复情形允许跳过，其他错误应使事务失败并保留可诊断原因。补默认重复、新增、混合、全部跳过及非重复 SQL 错误的行为回归。
- **状态**：已修复（2026-10-15）；以数据库实际 changes 统计新增与跳过，界面同时显示跳过数量；非重复 SQL 错误不再被 skip 策略吞掉。新增回归检查并通过；main / `52aa72e`（工作区未提交）。

### R-GZ-20261014-28：基础资料同秒导出使用相同路径，覆盖已有文件

- **位置**：`app/src/main/reimbursement/ipc/export.ts:74`、`:76`；`app/src/main/services/excelIo.ts:49`。
- **触发 / 影响**：银行账号或记账科目在同一秒再次导出，或输出目录已存在同名文件。命名只精确到秒，没有使用统一不重名路径；底层 writeFileSync 默认覆盖，前一份输出被替换，违反所有数据输出不得覆盖的规则。
- **证据**：实际 setupExportIpc，固定虚构时间、数据库和写入替身，连续调用两次银行账号导出，两次成功且传给写入函数的路径完全相同。静态追踪 writeObjectRowsWorkbook → writeAoaWorkbook → writeFileSync 确认覆盖语义；没有实际创建或覆盖文件。两个字典页面均有实际调用入口。
- **定级 / 反证**：确定，P2；限定同名碰撞，不声称每次正常导出都丢文件。报账批次导入表已有 getUniqueReimbursementExportPath 保护，本条针对独立的基础资料导出入口，不重复既有批次导入表测试缺口。
- **方向**：复用统一 getUniqueReimbursementExportPath；行为测试验证已有目标及重复导出产生不同路径，首份内容保留。
- **状态**：已修复（2026-10-15）；基础资料导出改用统一不重名路径，重复导出或已有同名文件时生成新文件。新增路径回归检查并通过；main / `52aa72e`（工作区未提交）。

### 验证、限制与交接

- **已执行**：`npm.cmd run typecheck` 通过（其退出 0 后才进入测试）；`npm.cmd run test` 退出 0，113 文件 / 882 用例通过，12.72 秒，有 SQLite experimental 提示。`node -` 隔离诊断退出 0，实际处理函数验证上述两个问题及导入正反对照；未写临时脚本。git status / commit 快照及源码检索完成。
- **测试阅读**：batchReportNotes、reimbursementCrudPolicy、reimbursementImportPaths、reimbursementImportFile。既有备注敏感样本已替换为虚构值，不重新登记；R-GZ-20261012-03 的行为测试缺口仍保留原编号。现有绿灯不代表本批两项缺陷已受覆盖。
- **未确定线索**：归档快照一致性只比较发票号与金额，尚未完成跨机冲突造成其他快照字段分歧的可达复现；复用导入文件时未验证旧哈希，但直接推送使用报表 records，不能据此宣称修改 Excel 会修改自动推送金额。这两项暂不列确定缺陷。门户队列、异步回调与撤销交错仍需门户批次审查。
- **未执行**：生产库 / 真实文件读写、实际 Excel 导入导出、启动应用、门户提交、两机同步、build / dist；本轮只读审查，不运行产物构建和真实业务流程。没有相关代码变更，未额外运行 local-master-cycle。实际文件覆盖由路径诊断加底层源码确认，不称为磁盘集成测试。
- **汇总 / 四层回滚**：新增 P0 0、P1 0、P2 2、P3 0，均未修复。计划与实际只更新本报告；代码、数据、配置、发布四层未改，无需回滚。撤销本批记录仅移除 B17 新段落及表格行，保留既有报告。无提交、推送、版本或依赖变更，无修复不更新 known-issues。
- **下一批**：累计完成 17/37；下一批 B18 一体化门户推送·工资。本批没有需要先确定的新业务口径，可继续审查；修复另行按维护流程处理。
## B18 一体化门户推送·工资（2026-10-14）

### 快照、边界与覆盖

- **快照**：main / `52aa72e`、2.6.51，领先本地 origin/main 1 提交，未 fetch。工作区仍只有本报告改动与未跟踪 `Claude导出/`；只追加审查记录。
- **方法**：参考 gongzi-integrated-portal-automation 技能核对入口、单位与页面边界；以当前 E:\工资报账 为准，未使用技能中的旧仓库路径。只做源码与虚构门户诊断，不联网、不登录、不调用实际门户接口。
- **覆盖重点**：integratedPushController 的组装、确认、跳过及入队；salarySystemImportScript 的单位 / 批次选择、上传和结果分类；integrationPushPreflightScript 的单位、模块与保险单位检查；monthlyRunLifecycle 的月结入口。关联 IntegratedPortalPage 实际消费队列、工资导入步骤、逐文件结果、整体状态和全自动失败停机，以及 MonthlyPayrollPage 单项入口。
- **其他计划文件**：salaryQuotaMatchScript 检查函数结构、总额关卡、批次关卡及 start 内的逐项分配 / 重读 / 保存 / 完成流程；salarySendReviewScript 检查单位选择、001/002 总额关卡及送审主流程；salaryExportScript 检查单位 / 类别 / 批次发现、文件返回与过滤；salaryPlanInputScript 及原始 userscript 检查包装、单位筛选、选择、草稿匹配及自动填写 / 送审。未穷举每个额度政策分支、DOM 编辑器兼容分支或门户版本，不宣称完整浏览器集成验证。

### R-GZ-20261014-29：单单位门户跳过配置单位核对，工资可传向错误单位

- **位置**：`integrationPushPreflightScript.ts:172`；`salarySystemImportScript.ts:159`。文件位于 `app/src/renderer/src/integration/`；实际入口为 IntegratedPortalPage.runSalarySystemImportStep / runPushPreflight。
- **触发 / 影响**：本系统配置甲单位，但 webview 当前登录乙单位的单单位账号。预检在只有一条单位记录时直接通过，导入也直接取唯一记录，完全跳过已提供的甲单位编码和名称；工资 / 补发文件会发往乙单位的 agency_id。单项工资推送不走全自动预检，但导入脚本本身仍有同样缺口。
- **证据**：内存运行实际两个 builder 生成的完整脚本。配置虚构 A001 / 甲学校，虚构门户仅返回 B002 / 乙学校与可用 001 批次，预检 ok=true，补发脚本确实到达包含 agency_id=B 的上传请求替身。所有 fetch 为内存替身，无真实请求、文件或工资数据。
- **反证 / 定级**：多单位分支有匹配逻辑；门户端是否接受人员或业务内容取决于其校验，未证明异单位实际入账。确定的是客户端单位隔离失效与错误上传目标；需登录错单位这一前提，P2。不能将“没有单位选择控件”视作与配置必然一致。
- **扩展调用方**：工资导出及送审单位选择同样存在单单位直接采用分支，静态核对，未运行其真实业务；人员经费用款计划在配置单位无匹配行时回退 allRows，列入同类修复调查范围，未把它当作已完成送审的动态证据。
- **方向 / 验证**：配置单位已明确时，单单位和 session 回退也应核对身份；有明确冲突应停止。覆盖单单位匹配 / 不匹配、session 回退、多单位唯一 / 歧义场景；保留没有选择框的合法单单位使用方式。
- **状态**：暂缓（2026-10-15）；应把单位编码 / 名称核对统一覆盖单单位、会话回退、导入、导出、送审和计划录入。涉及多个门户业务流程且可能超过规模阈值，需确认统一匹配和无配置时的处理方式；main / `52aa72e`。

### R-GZ-20261014-30：空或无法识别的上传响应被判为工资导入成功

- **位置**：`salarySystemImportScript.ts:260`、`:304`；IntegratedPortalPage.runSalarySystemImportStep 的 r.ok 成功回写路径。
- **触发 / 影响**：上传 HTTP 200，但正文为空、普通错误文本或不含成功字段的空对象。非 JSON 且不是 HTML 时，postImport 自行补出 status_code=1000；空对象又被 isOkResponse 默认放行。界面和逐文件账本记录 success，实际结果未经确认。补发账本可能因此阻止再次上传，全自动流水线也会在这一步未获可靠成功证据时继续。
- **证据**：完整实际工资导入脚本，分别给上传替身返回空字符串、空对象、普通文本 upstream unavailable，三次均 outcome=success，均上传一次。明确业务失败 status_code=9999 对照为 failed，明确 1000 对照为 success。未假定门户当前一定产生这些响应，证明的是异常响应处理路径。
- **反证 / 定级**：已覆盖的网络中断、5xx 与 HTML 返回有 unknown / 停止重试保护；问题限定 HTTP 成功但缺业务成功凭据的分支，P2。不是重复上传已发生的证据，也不重复 B13 的结果落库失败问题。
- **方向 / 验证**：只接受明确且符合接口契约的成功结构；无法确认应记录 unknown，补发不得自动重试，提示人工核实。补空响应、纯文本、空对象、损坏 JSON 和明确成功 / 失败回归。
- **状态**：已修复（2026-10-15）；只接受明确成功码或 success/ok 明确为 true，空响应、普通文本和空对象不再视为成功；补发场景记为结果不明并停止重传。新增虚构门户回归并通过；main / `52aa72e`（工作区未提交）。

### R-GZ-20261014-31：多工资文件后续成功覆盖前项失败，全部推送错误跳过

- **位置**：`app/src/renderer/src/components/IntegratedPortalPage.vue:1180`、`:1215`、`:1219`；`integratedPushController.ts:287`–`:288`；后端 monthlyPayrollRuns.updateMonthlyPayrollPushStatus 直接更新目标状态。
- **触发 / 影响**：单项“工资推送”一次包含两个或更多文件，前一文件最终失败，后续文件成功。单项模式允许失败后继续，每个步骤又分别改同一 run 的 salary 状态，最终后一个 success 覆盖失败。用户以后点“全部推送”，planPushAll 将整个 salary 目标归入 skipped，未成功文件不会补推。
- **证据**：从实际 Vue 提取 processPushQueue 和 markPushStatus，在内存运行，两个虚构 salary-system-import 步骤共用 runId=7，第一步确定失败、第二步成功。状态接口替身收到 queued → failed → queued → success，处理了两步。后端函数源码确认无聚合校验而直接写状态；planPushAll 源码确认仅按目标 success 排除。未改生产记录。
- **反证 / 定级**：本次结束弹窗仍正确显示一成一败，逐文件账本也有独立结果，故并非所有展示都虚报成功；全自动模式首次失败会停止，不触发“失败后成功覆盖”的同一路径。单项按钮有可达入口，P2。
- **方向 / 验证**：按同一 run / target 的全部相关步骤汇总状态，不能由最后一个文件决定；失败 / unknown 应使目标保留未完成。覆盖前败后成、前成后败、全成及重试补齐，再验证全部推送计划。
- **状态**：已修复（2026-10-15）；同一报账记录、同一推送目标的步骤现在整组汇总：只在首步写入排队，任一文件失败即保持失败，全部文件成功后才写成功，后续成功不再覆盖前项失败。新增前败后成、全成及不同记录/目标隔离回归；分支 `codex/review-fixes-current`。

### 验证、保留线索与交接

- **实际检查**：`npm.cmd run typecheck` 退出 0 后进入 `npm.cmd run test`；113 文件 / 882 用例通过，退出 0，6.16 秒，SQLite experimental 提示。阅读 salarySystemImportScript 与 automationScriptReuse 现有测试，前者实际运行虚构门户，已覆盖批次编码、已结束批次、5xx、断网、4xx及明确业务失败，未覆盖本批异常响应与单位错配。
- **隔离诊断**：两次 `node -` 均退出 0。第一组完整实际预检 / 工资导入脚本及正反对照，并对六个脚本模块导出的 8 个 builder 产物做内存 vm.Script 语法解析；包括 salaryPlanInput 原始脚本的包装产物。第二组实际队列 / 状态函数，上传和状态存储使用虚构边界替身。没有实际 DOM、页面网络、磁盘导出或 SQL 写入。
- **未执行**：`npm.cmd run check:scripts` 未执行，因为其会创建 .tmp-script-check、打包临时模块和写脚本文件；本轮用上述 B18 范围内存语法检查替代，不能称为全仓 check:scripts 通过。build / dist、应用启动、真实 webview、门户操作、生产数据及两机同步未执行；无业务代码变化，未另跑月结周期测试。
- **保留线索**：延迟 600ms 入队前尚未占用队列，可能被不同入口同时入队，但未完成 UI 调度复现；额度匹配循环上限和重新找不到行时的完成判定尚需页面模拟，不报确定缺陷。B11 提出的本地汇总期间与页面期间混合仍需入口时序联测，未据此宣称已解决。送审 001 成功而 002 失败后的恢复流程也未完成门户验证。B13 已记录逐文件结果回写异常，不重复编号。
- **四层回滚 / 范围**：新增 P2 3 项，均未修复。计划和实际只写审查报告；代码、数据、配置、发布四层未变，无需回滚。撤本批仅移除 B18 新段落及表格记录，保留前批及用户决定。未提交、推送、升级版本或依赖；无修复不更新 known-issues。
- **交接**：累计完成 18/37 批；下一批 B19 一体化门户推送·凭证。继续审查不需新增业务决定；修复按维护流程另行调查确认。
## B19 一体化门户推送·凭证（2026-10-14）

### 快照、覆盖与已有保护

- **快照**：main / `52aa72e`，2.6.51，工作区仅已有报告改动与未跟踪 `Claude导出/`。继续只读审查，只写本报告；沿用本会话已读取的门户自动化技能，当前仓库路径优先。
- **覆盖**：shared 与主进程自动生成规则库、integratedSubjectMapping、规则编辑页及其 SettingsDialog / unified ruleLibrary 保存链路；自动生成脚本的退款排除、规则匹配、分组、生成→修改→审核→保存主流程；自动录入的页面识别、按科目选择 / 额度匹配、保存后等待和完成判定；凭证上传的账套选择、模板候选、请求、响应解析和回查，以及 IntegratedPortalPage 实际上传 / 重试链路。未穷举全部 DOM / iframe / 模板扫描兼容分支或真实门户版本。
- **保护**：凭证上传入口复用同一实现，不是两份分叉脚本；多账套切换会回读会话确认；上传保留固定导入参数。自动生成先排除退款及明确匹配原单，再按规则分组，保存返回空数组会拒绝确认成功。办公设备购置只在导入素材映射办公费，原始发票科目保留，并给固定资产补记提醒；不将这一既定业务规则报成错误。

### R-GZ-20261014-32：凭证规则中文等于比较删掉中文，误匹配其他收款人

- **位置**：`app/src/renderer/src/reimbursement/modules/integration/scripts/autoVoucherGenerateScript.ts:404` 的 conditionMatches；cleanCode 删除所有非英数字字符，适用于全部字段。
- **触发 / 影响**：设置中配置“收款人名称 等于 测试甲学校”，对“测试乙商店”也命中，因为两边 cleanCode 都是空字符串。摘要、经济分类名称等中文字段同样受影响；规则可能错误纳入 / 排除记录或修改经济分类，影响后续分组生成。
- **证据**：实际 builder 生成脚本中提取 conditionMatches、ruleMatches、applyRulesToRow 及其真实依赖，配置虚构中文等于条件加 include 动作。乙商店被实际规则函数纳入；数字代码 50501 对 50502 的对照不匹配。设置页确实提供名称字段和“等于”，统一规则库保存链路会持久化这些规则，不是不可达的测试参数。
- **反证 / 定级**：默认纳入规则用数字 50502，安保规则用 containsAny，因此未声称默认配置总是误匹配；需使用中文等于规则，P2。
- **方向 / 验证**：按字段类型选择比较方式，文本保留中文，代码才做编码归一化；覆盖不同中文、中文含相同数字、空值、精确同名及代码对照。
- **状态**：已修复（2026-10-15）；中文名称和摘要按完整标准化文字精确比较，仅政府 / 部门经济分类编码字段使用编码清洗比较。新增规则源码回归并通过；main / `52aa72e`（工作区未提交）。

### R-GZ-20261014-33：凭证导入成功数为零时仍可返回成功

- **位置**：`pushVoucherScript.ts:972` 解析 okCount，`:1000` 只检查 totalCount<=0 或 failCount>0。文件位于 `app/src/renderer/src/reimbursement/modules/integration/scripts/`。
- **触发 / 影响**：接口返回 status_code=200、successCount=0，没有 totalCount / failCount，或成功数通过文案解析为零。虽然得到 okCount=0，后续没有阻断，最终 r.ok=true，界面和记录可显示已导入，全部推送以后跳过该目标。
- **证据**：运行实际 builder 产物；导航、账套、上传响应与列表回查替换为虚构边界，保留真实上传主流程和完整响应判定。返回 {status_code:'200',data:{successCount:0}} 时 ok=true；增加 failCount:1 对照为 false；successCount:1 对照为 true。语义明确的零成功未被拒绝，不需要猜测某字段代表什么。
- **反证 / 定级**：totalCount=0 或显式失败条数会被拒绝，缺口限定仅有零成功信息的响应形态，P2。列表回查只确认期间有记录，不核对本次新增条目，不能弥补零成功判断；本轮未运行真实列表查询。
- **方向 / 验证**：对明确零成功给出未导入 / 跳过原因；没有可确认成功的信息时不能直接标成功。结合下一条，不能仅抛普通错误让队列盲目重传；覆盖零成功、部分成功、空结果、明确全成功以及已有记录回查。
- **状态**：暂缓（2026-10-15）；需先确认门户凭证接口中 successCount、totalCount、回查结果的权威顺序，并与结果不明处理一起设计，避免修成普通失败后触发整包重传；main / `52aa72e`。

### R-GZ-20261014-34：凭证上传结果不明仍自动重试，存在重复导入风险

- **位置**：`pushVoucherScript.ts:671` postVoucherImport 与 `:1020` 失败返回；`app/src/renderer/src/components/IntegratedPortalPage.vue:784` 普通 Error、`:1204` 最多三次重试。
- **触发 / 影响**：文件已发出后回程断网、返回不可识别结果，或接口报告部分成功。凭证脚本统一返回 ok=false，外层当普通失败重新执行整份上传；没有类似补发 / 保险的 unknown 和 noRetry 边界。服务端可能已导入部分或全部凭证，重发可能重复生成。
- **证据**：实际源码请求之后的异常统一落入普通失败；提取实际 processPushQueue、runOneStep、markPushStatus，使用虚构凭证步骤，注入执行边界返回上传结果不明失败，实际队列重新执行脚本三次。请求参数为 incrementFlag='1'，代码没有本次上传幂等键或重试前查重。不推断该参数单独能证明服务端必然重复。
- **反证 / 定级**：请求发出前的导航失败可安全重试；此条要求区分阶段，不主张取消全部重试。未接触真实门户、未证明服务器对同文件的去重策略，因此确定结论是“结果不明仍重传”，重复入账是风险而非已发生事实。P2。
- **方向 / 验证**：上传前 / 上传后错误分开；已发出且结果不明或部分成功时停止自动重传并记录待核实状态。脱敏模拟服务验证请求已受理后断流只发一次、上传前失败可重试、部分成功不会整包再传；真实接口契约需修复阶段确认。
- **状态**：暂缓（2026-10-15）；建议上传发出后结果不明或部分成功时停止自动重传并进入待人工核实，上传前失败仍可重试。需要确认凭证核实与恢复操作；main / `52aa72e`。

### 补充、验证与交接

- **B18 -29 同类扩展**：凭证 ensureTargetAcctSet 在仅一账套或列表读取为空时也不核对目标单位；无列表时甚至按当前会话继续。作为既有单位隔离缺口的扩展记录，不重复编号；只做静态核查，未声称实际向错误账套写入。
- **保留线索**：自动录入 waitForListAfterSave 可在列表未变但出现超过七秒后返回，调用方随后增加 savedCount；还需模拟保存失败页面、弹框与列表刷新语义，暂不单报。自动生成部分组保存后后组失败，恢复时需核对列表刷新和服务端已生成状态，本轮未证明重复。规则清洗丢弃不合法条件后变为空条件全匹配，尚未完成编辑 / 导入可达样本，不与已确认中文比较混报。
- **实际检查**：`npm.cmd run typecheck` 退出 0 后执行 `npm.cmd run test`；113 文件 / 882 用例通过，退出 0，6.58 秒，SQLite experimental 提示。阅读 integratedSubjectMapping 测试及此前 automationScriptReuse 保护；现有测试不覆盖本批三个异常场景。
- **隔离验证**：两次 `node -` 均退出 0。第一次实际规则函数与实际凭证上传响应流程的正反对照，同时对自动生成、自动录入、凭证上传三个 builder 产物做内存语法解析；第二次实际宿主队列 / 凭证步骤 / 状态函数验证三次重试。依赖替身边界如各条说明，无真实网络、文件导出、数据库或门户写入。
- **未执行**：完整 check:scripts（会创建临时打包及脚本文件）、build / dist、应用启动、真实 webview、生产上传、两机同步和真实凭证生成。无相关代码改动，未另跑 local-master-cycle。局部内存检查不能称为完整浏览器集成测试。
- **四层回滚 / 范围**：新增 P2 3 项，均未修复；计划与实际只更新本报告。代码、数据、配置、发布四层均未改变，无需回滚；撤本批仅撤 B19 新段落及表格记录，保留前批结果。未提交、推送、改版本或依赖，无修复不改 known-issues。
- **交接**：累计完成 19/37 批，下一批 B20 门户直接支付与社保推送。继续审查无需先确认新的业务口径，修复另走维护流程。
## B20 直接支付同步与社保推送（2026-10-14）

### 快照、范围与已有保护

- **快照**：main / `52aa72e`、2.6.51；工作区仅已有报告修改与未跟踪 `Claude导出/`。本批只更新报告，不运行真实门户、不读写生产库或真实业务文件。
- **覆盖**：parseInsuranceImportXlsx、pushImportIpc、insurancePushQueue；保险及报账直接支付脚本的页面定位、提交、响应、进度及异常处理；同步导出脚本的取数、分页、单位过滤与文件返回，主进程同步服务的解析边界、同步键、映射和事务 upsert / stale 主流程；关联 IntegratedPortalPage 的同步入口、结果落库与推送队列，归档批次入口沿用 B17。insuranceDeclaration 检查分类、当期 / 调整分流、汇总及核对放行口径，未穷举每种险种金额组合。
- **已有保护**：保险请求发出前标记 SUBMITTED，提交后不明确的失败返回 unknown，宿主拒绝自动重试；保留该保护。同步入库以事务 upsert 并保留未出现的旧行（标 stale），不是整表删除。源文件解析有缓冲区大小与处理时间限制。隐藏的两张查询页确实已移除，但主门户仍有 syncDirectPaymentData 按钮，采集入口仍可达。

### R-GZ-20261014-35：直接支付与保险推送将未完成或失败进度误判为成功

- **位置**：`app/src/renderer/src/integration/pushInsuranceScript.ts:535`；`app/src/renderer/src/reimbursement/modules/integration/scripts/pushDirectPayExternalDataScript.ts:466`。
- **触发 / 影响**：保存请求已受理，进度接口返回 success=false、进度 50%、文字“处理未完成，尚未成功”；或者进度 100% 但文字“处理完成，全部失败”。条件使用包含“完成 / 成功”的正则与百分比作 OR，忽略显式失败，立即返回 ok=true 并宣称全部记录已推送。保险整体状态 / 报账批次推送状态随之可被回写成功，用户易漏掉未完成或失败的记录。
- **证据**：运行两个实际 builder 产物，只替换页面定位及 fetch 为虚构边界。保存响应为明确受理码 200，分别提供上述两种失败进度，两脚本均 ok=true；明确 100% / success=true 正对照也通过。未访问真实接口，响应形态是诊断输入，不宣称现场已观察到相同文字。
- **反证 / 定级**：完全没有进度时会超时报失败 / unknown；已有保险 unknown 防护不适用于本条，因为脚本过早判断为成功。P2，确定的是客户端响应判定错误。
- **方向 / 验证**：区分任务完成与全部导入成功，显式失败优先；否定文字不得命中成功，必须检查约定的终态和错误 / 成功条数。覆盖处理中、全部失败、部分失败、全成功、超时；结果不明仍禁止盲目重传。
- **状态**：暂缓（2026-10-15）；需取得门户进度接口的终态字段、成功 / 失败数量约定后统一两个脚本，显式失败应优先于百分比和文字。涉及两类生产推送流程，先记录；main / `52aa72e`。

### R-GZ-20261014-36：直接支付查询业务失败被当空同步成功，旧记录标为过期

- **位置**：`syncDirectPaymentExportsScript.ts:561` 起 fetchJson、fetchAllRows、`:392` 空行直接返回；`app/src/main/reimbursement/services/integratedDirectPaymentSyncService.ts:590`–`:591`；宿主 IntegratedPortalPage.syncDirectPaymentData。
- **触发 / 影响**：两个查询之一或全部返回 HTTP 200，但正文是明确业务失败，如 status_code=9999 / 权限不足，没有 rows。脚本只验证 HTTP / HTML / JSON 语法，不判业务状态；pickRows 得到空数组，生成空文件后仍返回 ok=true。宿主据此调用保存，主进程先把旧记录标 stale，没有新行补回；界面报告同步完成、0 条，而不是查询失败。
- **证据**：完整实际同步脚本，页面上下文和文件封装为内存替身，两个查询响应都为虚构业务拒绝对象；实际脚本返回 ok=true、entryRows / noticeRows 均空。静态追踪宿主只检查 result.ok 即保存，服务事务无条件更新两表 stale。没有执行生产或临时数据库更新，状态影响依据实际 SQL 链路。
- **反证 / 定级**：HTTP 非成功、HTML 或损坏 JSON 会拒绝；旧记录仍保留，后续正常同步可恢复 active，不称为数据永久删除。限定 HTTP 成功中的业务失败，P2。真正成功且没有数据也须与失败区分，不能靠禁止所有空同步修补。
- **方向 / 验证**：查询层明确验证业务成功结构；任一源失败则不生成可提交的完整快照，不改变已有 active 状态。覆盖权限失败、单表失败、合法空表、合法增量和后续恢复。
- **状态**：暂缓（2026-10-15）；需明确查询接口如何区分“合法空表”和“业务失败”，再决定快照提交条件；否则直接禁止空结果会阻断真实空月份。涉及旧记录 stale 状态变更，先记录；main / `52aa72e`。

### 扩展线索与验证

- **B19 -34 扩展**：报账直接支付脚本上传后失败不区分 unknown，宿主 direct-pay 分支普通抛错，仍进入最多三次重试；保险同接口已实现 unknown / noRetry。作为同类不明结果重传的扩展，不另编号。本批动态验证了两脚本响应行为，未重复执行报账队列重试诊断或声称现场重复支付。
- **保留线索**：分页请求 pageSize=10000，但遇较短页就停止，即使 total 更大；存在服务器限流 / 页大小上限时截断风险，未取得真实接口契约，不单报已发生漏数。保险解析 IPC 未见与凭证读取相同的业务目录断言，解析器按位置读列而未校验表头；当前入口使用已生成路径，本批未构造完整越权或错文件推送链，记录后续边界调查。同步源文件存于采集缓存目录，未擅自改输出位置或将内部溯源缓存直接认定为用户业务导出。
- **实际检查**：`npm.cmd run typecheck` 退出 0 后执行 `npm.cmd run test`；113 文件 / 882 用例通过，退出 0，6.47 秒，SQLite experimental 提示。阅读 pushInsuranceScriptOutcome 与 reimbursementHiddenDirectPaymentPages；前者主要为源码字符串断言，未覆盖本批进度异常。
- **隔离诊断**：首次 `node -` 因假设两脚本主流程起始文本相同，提取定位断言失败退出 1，尚未运行业务诊断；按保险 / 报账各自主流程修正定位后，第二次退出 0，完成两个脚本各三种进度正反场景、同步业务失败场景及三个 builder 产物内存语法解析。没有临时脚本、实际文件输出、网络或数据库写入。诊断定位失败不作为业务缺陷。
- **未执行**：真实门户 / Electron、完整 DOM 导航、生产推送、导出文件落盘、真实同步库与两机传输；build / dist、会写临时文件的完整 check:scripts 未执行。无相关业务改动，未另跑 local-master-cycle。不能把内存替身检查称作真实门户联测。
- **四层回滚 / 范围**：新增 P2 2 项，均未修复。计划和实际只写本报告；代码、数据、配置、发布四层未变，无需回滚；撤本批仅撤 B20 段落与表格记录。未提交、推送、升级版本或依赖，无修复不改 known-issues。
- **交接**：累计完成 20/37 批，下一批 B21 月度工资页面。继续审查无需先确定新业务口径，修复另行按维护流程处理。
## B21 月度工资页面（2026-10-14）

### 快照、范围与保护

- **快照**：main / `52aa72e`、2.6.51；工作区只有本报告已有修改及未跟踪 `Claude导出/`。本批只更新报告。使用 gongzi-monthly-payroll 技能核对双来源 / 当月规则，但当前 AGENTS 的仓库和实例目录优先于技能旧路径。
- **覆盖**：MonthlyPayrollPage 的配置加载 / 旧来源迁移、源版本和历史刷新、期间及来源派生、预处理确认 / 生成、历史查看 / 删除、月结 / 反月结、报表关联与工资打印素材解析；monthlyPayrollPageHelpers、monthlyPayrollGuidance、reportPresentation、printOptionsCache。关联实际打印路径解析和后端当月门禁；推送流程沿用 B13、B18，核心月结沿用 B01，本批不重复编号。未逐项验证样式、每个打印纸型和全部模板布局，打印渲染完整链留 B33。
- **保护**：工资表默认模式保留，两种模式从设置到请求、快照及历史展示有明确字段；前端和后端均有当月检查，已月结时禁止生成。工资 HTML 预览及凭证页数响应已有请求序号保护，但普通历史报表加载没有使用同样机制。指导文字复用记录资格，不另造月结条件；历史金额根据来源模式避免重复加个税。

### R-GZ-20261014-37：查看历史工资表时优先取当前监控文件，打印素材跨月混用

- **位置**：`app/src/renderer/src/components/MonthlyPayrollPage.vue:710` effectiveSourcePath、`:1506` resolveSalaryPrintPaths；后端 salaryHtmlPrintService.resolveSalaryWorkbookPath → salaryPrintSourcePaths.resolveExistingSalaryPrintSourcePath。
- **触发 / 影响**：工资表模式，监控目录存在 10 月工资表，用户查看 9 月历史报表。resolveSalaryPrintPaths 优先 salarySourcePath（其又优先 detectedPath），9 月 sourceSalaryPath 和归档仅作后备。只要 10 月文件存在，历史工资页预览 / 打印 / PDF 会用 10 月工资源；附加退休房补等页仍可来自历史快照，形成混合期间输出。个税路径同样优先当前检测文件。
- **证据**：提取实际 resolveSalaryPrintPaths，虚构选择 9 月历史记录、9 月归档和 10 月检测源，返回主路径为 10 月文件。后端实际解析函数按主路径→fallback 找第一个存在者，不根据历史月份更换路径。页面将这些路径传给 getSalaryWorkbookHtml、printSalaryWorkbookHtml 等入口。没有读取真实 Excel 或打印。
- **反证 / 定级**：无当前检测文件且源版本正确时可回落历史；integrated 模式显式传 integratedPeriod，非本条路径。P2，不声称数据库历史金额被修改。本条是历史展示 / 输出对象混淆，与 B10 切回源版本后仍用检测新源不同。
- **方向 / 验证**：选定历史记录时优先其绑定素材和归档，当前检测文件只用于当前处理上下文；覆盖历史查看时新文件存在 / 不存在、两种来源及工资 / 税 / 附加页期间一致。
- **状态**：已修复（2026-10-15）；查看非当前月份时优先使用该历史记录绑定的工资和个税素材，当前监控文件仅作后备。新增历史素材顺序回归并通过；main / `52aa72e`（工作区未提交）。

### R-GZ-20261014-38：历史报表异步请求乱序覆盖最新月份选择

- **位置**：`MonthlyPayrollPage.vue:469` loadHistoryReport、`:1418` onMonthChange；月份选择器没有加载锁。
- **触发 / 影响**：先切到 9 月再迅速切回 10 月，两次报表查询并发。若 10 月先返回、9 月后返回，旧请求无条件 showReportSnapshot，并把 selectedMonth、selectedReportRunId 改成 9 月。用户最后选的是 10 月，却被旧响应切回 9 月；后续查看、打印和按选中记录操作面向错误对象。
- **证据**：实际 loadHistoryReport 函数，两个虚构延迟 IPC Promise，先发 9 月 / 后发 10 月，先解 10 月 / 后解 9 月；最终 selectedMonth=2026-09，报表和 ID 均回到旧请求。无需模拟生产数据或真实应用。HTML 预览已有独立序号保护，无法防止它的上游选择被旧历史响应改写。
- **反证 / 定级**：顺序完成正常；界面最终月份会显示 9 月，用户可能察觉，不是静默改数据库。涉及历史报表及后续输出对象，P2。未声称该竞态能绕过后端月结或期间门禁。
- **方向 / 验证**：记录加载请求身份 / 期间，过期响应不得更新报表、选择和 ID；覆盖逆序成功、旧请求失败、切到无记录月份。源版本刷新及生成返回也缺乏相同上下文保护，列入同类调查，但本条动态证据仅针对历史报表加载。
- **状态**：已修复（2026-10-15）；历史报表加载加入请求序号，过期响应不再更新报表、月份和记录 ID。新增乱序保护回归并通过；main / `52aa72e`（工作区未提交）。

### R-GZ-20261014-39：当前月计算无响应式依赖，跨月常驻页面仍认旧月

- **位置**：`MonthlyPayrollPage.vue:603` currentPeriodKey、`:623` isSelectedMonthCurrent、`:693` canRun。
- **触发 / 影响**：月末打开页面并保持挂载跨过月初。currentPeriodKey 是只读取 new Date 的 computed，没有任何响应式依赖或更新时间源，首次求值后被缓存。手选新月份仍被判“非当月”，工资报账按钮禁用；旧月份前端可能放行，但实际执行被后端拒绝。
- **证据**：实际 currentPeriodKey 声明，真实 Vue computed 加虚构时钟：10 月 31 日首次读取后，把时钟推进到 11 月 1 日，再读仍为 2026-10。后端 monthlyPayrollPeriodChecks.assertCurrentPayrollPeriod 每次按实际日期校验，preprocess 和 generate 均调用。
- **反证 / 定级**：重新挂载页面或重启可恢复，不会仅凭该问题写入旧月份。P3，限长时间常驻跨月使用的页面可用性。
- **方向 / 验证**：在页面激活 / 恢复焦点 / 月界更新时间源，操作前也可重新核对当前期间；覆盖跨月及跨年，不要自动丢弃用户明确选择的历史月份。
- **状态**：已修复（2026-10-15）；当前日期改为响应式值并每分钟刷新，组件卸载时清理定时器，跨月和跨年常驻页面会自动更新期间判断。新增生命周期回归并通过；main / `52aa72e`（工作区未提交）。

### 验证与交接

- **实际检查**：`npm.cmd run typecheck` 退出 0 后执行 `npm.cmd run test`；113 文件 / 882 用例通过，退出 0，6.23 秒，SQLite experimental 提示。阅读 monthlyPayrollGuidance 与 monthlyPayrollHistoryColumns，现有测试验证指导文案、列顺序及来源模式个税合计，不覆盖本批场景。
- **隔离验证**：一次 `node -` 退出 0，实际历史加载 / 打印路径函数及 currentPeriodKey 表达式，使用延迟 IPC、虚构路径和时钟，验证三项；无文件读取、打印、数据库写入或临时脚本。定位后端打印文件时两次 rg 分别因假设文件名不存在、PowerShell 未展开通配路径报错，随后通过实际 salaryHtmlPrintService / salaryPrintSourcePaths 完成核查；不作为业务失败。
- **已有问题 / 限制**：源版本切回仍被 detectedPath 优先覆盖沿用 B10，删除推送账本沿用 B13，目标状态覆盖沿用 B18，不重复。配置旧 localStorage 迁移、预处理多次确认间来源变化、生成异步返回与当前期间错配保留为后续状态联测线索，未作确定写入后果判断。打印缓存未完整核验系统打印机热插拔后的更新。
- **未执行**：应用启动、真实历史 / 工资文件 / 个税、打印机、PDF / Excel 生成、生产数据库、两机同步；build / dist、local-master-cycle 未执行（只读审查且无业务代码变化）。内存函数诊断不等于 Electron 端到端验证。
- **四层回滚 / 范围**：新增 P2 2、P3 1，均未修复。计划与实际只更新本报告；代码、数据、配置、发布四层未变，无需回滚；撤本批仅撤 B21 段落和表格记录，保留前批。无提交、推送、版本或依赖变化，无修复不改 known-issues。
- **交接**：累计完成 21/37 批，下一批 B22 发票解析与处理。继续审查无需先确定新业务口径，修复另行调查确认。

## B22 发票识别解析与处理（2026-10-14）

### 快照、链路与覆盖

- **快照**：main / `52aa72e`，app 2.6.51；本地分支相对现有 origin/main 跟踪记录 ahead 1，未联网刷新。开审已有 `docs/review-findings.md` 修改及未跟踪 `Claude导出/`，本批仅追加报告，未读取导出数据。
- **覆盖**：invoiceParser 的 index / types / patterns / validator / pdfParser / ofdParser；invoiceProcessor、invoiceProcessorFlow、invoiceParsingWorkerCore、invoiceProcessingCore、invoiceClassifier、invoiceProcessorWorker。关联核对 pendingFileStore、shared/invoiceRules、发票 IPC 投递及页面扫描入口；归档与仓库仅核对自动入库调用边界，完整去重、分期及工作簿导入留 B23。
- **链路**：固定导入目录扫描 / 监控 → invoice:enqueueProcess（路径根校验）→ 串行队列 → 主进程缓存查询 → 未命中时子进程识别 PDF/OFD → 字段合并 / 映射 → 主进程软重复与金额分类 → 归档、硬重复检查、invoice 写入与缓存；不自动入库者留 pending_files。结果通过 itemDone 返回页面，后续报账使用保存的支付金额。
- **规则与保护**：入口保留当前实例固定导入目录；图片明确转人工，不恢复已删除 OCR / 二维码功能。worker 仅解析，查库与保存留主进程；新票缺正金额不能自动入库，软重复转人工、硬重复隔离，插入失败尝试清理本次归档副本。OFD 有外部压缩包预检。没有新增业务表、改同步分类、改月结或工资写入；不把收款人未匹配但允许入库待核对的现有规则列为缺陷。
- **历史检查**：已检查 known-issues 的发票 / 缓存 / PDF / OFD 关键词，未找到本批两项对应记录；与已有报告查重，无重复编号。阅读四组计划内测试，已有覆盖买卖方分段、正金额门槛、主进程完成保存及 worker 数据库依赖隔离。

### R-GZ-20261014-40：同路径发票被替换后仍复用旧识别结果，并附上新文件哈希

- **类型 / 模块**：缺陷，B22；P2。
- **位置**：`app/src/main/reimbursement/services/invoiceProcessingCore.ts:41` lookupOcrCache、`:48` prepareCachedParsedData 调用、`:120` 缓存字段整理、`:255` lookupCachedInvoiceResult；`app/src/renderer/src/reimbursement/modules/reimbursement/views/InvoiceList.vue:2227` scanWatchDir、`:2257` enqueueUnrecognizedFiles。
- **触发 / 影响**：待处理文件已有识别结果，随后用户用另一张票覆盖同一路径。再次扫描时页面按路径合并旧 parsedData，不核对文件变化；再次进入后台缓存入口时，虽然计算了当前哈希，却不比较 pending_files.file_hash，而是直接将新哈希写进旧 parsedData。结果仍是旧销方、旧票号和旧金额，预览文件却已换成新票，人工确认可能将新附件与旧字段关联。
- **证据**：实际 lookupCachedInvoiceResult，依赖替换为虚构 pending 行及哈希函数：持久记录 old-hash、旧商店、票号 00000002、金额 50；当前返回 new-hash。函数仍返回旧字段，并带 file_hash=new-hash。删除虚构路径行的对照返回 null，才允许继续解析。processInvoiceWithCache 命中后直接返回，现有测试也明确断言不会调用 parse。
- **反证 / 定级**：全局缓存按内容哈希查询，问题是更早的按路径缓存遮蔽它；引擎版本不一致能使缓存失效，但正常文件替换不改变版本。界面重新扫描还会跳过已解析的人工待处理项，因此不能依靠后台重算自然纠正。动态证据验证缓存返回，未实际保存错票、未证明必然自动重复入库；有人工票面核对兜底，P2。
- **方向 / 如何证明**：路径缓存必须验证当前内容身份，不匹配应失效；扫描状态也不能无条件套用旧字段。用同路径不同内容、同路径同内容、文件缺失及无法计算哈希分别验证，确保新内容真正进入解析。
- **状态 / 版本**：已修复（2026-10-15）；按路径缓存仅在保存哈希与当前文件哈希均存在且完全一致时复用，不一致、旧记录缺哈希或当前无法计算哈希都重新解析。新增纯函数回归并通过；main / `52aa72e`（工作区未提交）。

### R-GZ-20261014-41：合计金额按附近最大值选择，备注金额可污染自动入库

- **类型 / 模块**：缺陷，B22；P2。
- **位置**：`app/src/main/reimbursement/services/invoiceParser/patterns.ts:346` findTotalAmount、`:404` bestMoneyAfterKeywords、`:415` bestMoney（`:423` 降序取最大）；`app/src/main/reimbursement/services/invoiceProcessingCore.ts:307` 结构化自动入库分支、`:444` doAutoSave。
- **触发 / 影响**：普通发票文本中“小写”之后 180 字符内还有备注金额，例如票面价税合计 100 元，备注合同总金额 5000 元。通用解析在整个窗口挑最大正金额，得到 5000，而非小写标签对应的 100；该金额默认也成为 pay_amount，并可自动入库，影响后续报账取数。
- **证据**：一次内存诊断执行实际 extractFieldsFromText、mergeAndValidate、mapParserFieldsToInvoice 和 completeParsedInvoiceFile；输入均虚构。无金额备注时输出 100.00；追加“备注:合同总金额 ¥5000.00，本次结算100元”后输出 5000.00，大写仍为“壹佰圆整”。完成函数在模拟归档 / 仓库下返回 auto-saved，传给 insert 的 total_amount、pay_amount 都为 5000。未生成实际 PDF、未写数据库或归档文件。
- **反证 / 定级**：本复现走通用普通发票文本，不宣称所有数电票特化解析或完整 OFD CustomData 都受影响。正金额闸只挡缺失 / 非正金额，合并器检查来源冲突，不比较大写与小写算术值；该错误仍满足自动入库条件。页面有人工核对和修改机会，按局部解析错误定 P2，不声称已造成真实错报。
- **方向 / 如何证明**：按小写标签、行或票面字段边界绑定金额，不能将窗口最大值当合计；大写与小写或金额税额不一致时明确转人工。覆盖备注更大金额、较小金额、无备注、标签换行及数电票特化分支。
- **状态 / 版本**：暂缓（2026-10-15）；需要确定不同发票版式中“小写”、大写金额、税额及备注的优先级和冲突转人工规则。直接调整通用金额解析可能影响所有票面格式，需人工确认；main / `52aa72e`。

### 验证、限制与交接

- **实际命令**：`git status --short` / `git status -sb`、`git log -1 --format="%h %s"`、读取 package.json 版本、rg 定位和分段源码阅读；`npm.cmd run typecheck` 退出 0，随后 `npm.cmd run test` 退出 0，113 文件 / 882 用例通过，7.77 秒；仅 SQLite experimental 提示。
- **隔离诊断**：一次 `node -` 退出 0，TypeScript transpile + VM 执行实际源码；输入是虚构发票文本、虚构路径、模拟持久行 / 文件哈希 / 归档 / 仓库。读取的只有源码，未创建脚本文件。现有四组测试通过，但不覆盖同路径文件替换或备注金额污染；本诊断不是新增持久回归测试。
- **未确认线索**：worker 超时重启时旧进程退出回调可能影响新进程状态，未做真实进程时序复现，不列确定问题；OFD 候选键宽松包含匹配、数电票最后金额兜底的格式适配未穷举，不据静态疑点新增编号。金额映射及待处理持久化其他行为留 B23 继续检查。
- **范围外线索**：invoiceProcessingCompletion 既有测试含具体供应商与票号样式字面量，来源真实性未核实；不复制到报告、不据此认定真实数据泄露。
- **未执行**：真实 PDF/OFD/图片与生产目录读取、Electron 启动、真实 worker 超时 / 崩溃、文件归档及数据库落库、两机同步、发布包验证；build / dist 和 local-master-cycle 未执行（只读审查、未修改业务代码）。本轮未穷举票面版式和不同 pdf-parse 文本抽取顺序。
- **计划与实际 / 四层回滚**：仅更新本报告，新增 2 项 P2，均未修复；代码、数据、配置、发布四层均未变，无需回滚。撤销本批仅撤 B22 段落与对应表格行，保留既有记录。没有提交、推送、版本或依赖变化；无修复不更新 known-issues。
- **交接**：累计完成 22/37 批，下一批 B23 发票登记入库（去重、分期、工作簿导入、待处理队列）。没有需要先确定的新业务口径；修复另行调查确认。

## B23 发票登记入库（2026-10-14）

### 快照、范围与业务规则

- **快照**：main / `52aa72e`，app 2.6.51。开审已有本报告修改及未跟踪 `Claude导出/`；本批仅追加报告，不修改业务代码、测试、配置或版本。
- **覆盖**：invoice IPC、invoiceDedup、invoiceFileUtils、pendingFileStore、invoiceWorkbookImport、invoiceInstallmentService；shared 的 invoiceRules、invoiceDate、invoiceBatchEntry、invoiceInstallments、invoiceSubjectSummary。关联 invoice 仓库的增删改保护、页面疑似重复显示与迁移索引。分期事务及确认主流程结合 B17 和现成 invoiceInstallments 测试复核，不重复登记旧问题。
- **链路**：固定导入根目录扫描 / chokidar add → 内容路由 → 工作簿提取 → 字典补全 → 事务 INSERT invoice → 移入已导入 / 导入失败并通知；手工与自动票经仓库处理空值、重复提示，已报账票限制身份 / 总额修改；分期以整数分保存，确认及撤销按事务处理。附件归档、重命名、重传分别经 IPC 操作文件与记录；pending_files / ocr_result_cache 保存未完成识别结果。
- **规则对照**：导入根使用 businessImportRoot，成功 / 失败目录为中文，发票工作簿与工资工作簿按内容分流；没有变更同步表，分期快照不携带本机 ID / 路径。已有活动分期禁止删除及覆盖，撤销保留历史明细，报账总额与票面金额区分保留。工作簿的软查重和正金额规则存在入口差异，见下。B04 的 dup_warning_id 跨机行号问题、B22 的路径缓存失效问题沿用原编号。

### R-GZ-20261014-42：发票登记工作簿绕过软查重，重复导入不显示疑似重复标记

- **类型 / 模块 / 优先级**：缺陷，B23，P2。
- **位置**：`app/src/main/reimbursement/services/invoiceWorkbookImport.ts:413` insertInvoiceRow、`:422` importInvoiceWorkbook、`:436` 直接插入；对照 `app/src/main/reimbursement/repositories/index.ts:89` 普通插入的 findSoftDuplicate；`app/src/renderer/src/reimbursement/modules/reimbursement/views/InvoiceList.vue:476` 提示依赖 dup_warning_id。
- **触发 / 影响**：同一登记工作簿被重新放回导入目录，或与历史记录存在相同收款人、开票日期、支付金额。工作簿直接 INSERT，不经仓库软查重；模板提取也没有票号 / 文件哈希硬去重信息，因而新增重复行且没有 ⚠ 标记。人工可在列表核对，但正常疑似重复提醒缺失，存在重复选入报账风险。
- **证据**：实际 importInvoiceWorkbook，读工作簿依赖返回虚构内存 XLSX，实际 SQL 写独立内存 SQLite。相同虚构行导入两次，各返回 importedCount=1，库内 2 行 dup_warning_id 均为 null；实际 findSoftDuplicate 对第二行执行则能命中第一行，证明三要素完整而导入未调用保护。迁移索引未提供三要素唯一约束，软重复也不应被改成一律硬挡。
- **反证 / 定级**：移入“已导入”防止同一次正常扫描反复读取，但不能防止用户重新投递或同内容另一工作簿；普通仓库插入已有提示，不代表直接 SQL 路径受保护。报账时限制的是每行余额，不证明不同 ID 对应同一张票。仅证明重复行和提示缺失，未执行真实重复报账，P2。
- **方向 / 如何证明**：工作簿复用现有软查重和标记规则，覆盖批内重复、与待报 / 已报历史重复、跨科目同三要素，以及日期不同的合法同额票；保留用户确认疑似重复的既有口径。
- **状态 / 版本**：已修复（2026-10-15）；工作簿逐行写入前复用现有三要素软查重，命中时写入 dup_warning_id；批内后续重复也能命中先写入行。保留软提醒而非硬拒绝；main / `52aa72e`（工作区未提交）。

### R-GZ-20261014-43：工作簿放行负金额，导入成功但报账时被拒绝

- **类型 / 模块 / 优先级**：缺陷，B23，P2。
- **位置**：`app/src/main/reimbursement/services/invoiceWorkbookImport.ts:296` 仅排除 amount===0；`app/src/shared/invoiceBatchEntry.ts:98` 附近的正金额规则；`app/src/shared/invoiceInstallments.ts` invoiceProgress / selectInstallmentAmount。
- **触发 / 影响**：发票登记工作簿中某行支付金额为负，其他必填项合法。parseAmount 能解析负号及括号负数，提取只拒零，直接入库并报告成功。后续报账的分期校验拒绝该行，用户需回头修正，导入与手工录入行为不一致。
- **证据**：在同一内存诊断中实际导入虚构 -100 元行，返回 importedCount=1，保存 pay_amount=-100；实际 selectInstallmentAmount 对该行抛错。手工批量录入及其测试明确禁止零 / 负数，并说明冲销在账务系统处理，不在发票登记录负数。
- **反证 / 定级**：后续校验能挡住负金额支付，因此不报告“已负数报账”或核心金额损坏；问题是错误数据被当作成功导入，P2。有正数导入对照，不因本项改变冲销业务口径。
- **方向 / 如何证明**：工作簿行校验与现有正金额规则一致，反馈具体行及原因；覆盖正数、零、负数、括号负数及混合有效 / 无效行的导入结果。
- **状态 / 版本**：已修复（2026-10-15）；工作簿提取统一要求支付金额大于零，零、负数和括号负数均跳过。新增四类金额回归并通过；main / `52aa72e`（工作区未提交）。

### R-GZ-20261014-44：附件重传先移动旧文件，数据库更新失败后记录路径失效

- **类型 / 模块 / 优先级**：缺陷，B23，P2。
- **位置**：`app/src/main/reimbursement/ipc/invoice.ts:455` 复制新文件、`:461` 旧附件移入回收站、`:467` 更新 invoice；外层 catch 仅返回失败。
- **触发 / 影响**：已有附件的记录执行重传，复制新文件成功、旧文件移入 _trash 后，数据库 UPDATE 因锁定 / 写入故障等失败。记录仍指旧路径，旧文件已不在该位置；新副本也未关联记录，用户虽看到失败，却丢失原本可用的附件链接。
- **证据**：转译实际 setupInvoiceIpc 并调用注册的 attachFileToRecord；选择器、文件操作和数据库均为内存替身，注入 UPDATE 错误。结果 success=false、数据库路径仍旧值、旧路径不存在、_trash 中存在副本。无错误对照 success=true 且记录指向存在的新文件。没有实际复制、移动或打开文件。
- **反证 / 定级**：旧附件仍在回收站，属于可恢复的关联失效，不称永久文件丢失；正常路径成功，限定为重传失败后的恢复遗漏。P2。
- **方向 / 如何证明**：变更前从数据库确认当前记录与附件，设计文件和数据库间的提交 / 补偿顺序；失败时保留原链接可用，清理本次孤立副本。覆盖 UPDATE 失败、文件移动失败、选择器打开期间记录变化及正常重传。
- **状态 / 版本**：暂缓（2026-10-15）；需在“先更新数据库再移动文件”与“文件操作失败补偿数据库”之间确定可恢复顺序，并覆盖并发重传。涉及记录与附件两种资源的补偿及回收站语义，先记录；main / `52aa72e`。

### 实际验证与交接

- **检查**：`npm.cmd run typecheck` 退出 0 后执行 `npm.cmd run test`，113 文件 / 882 用例通过，6.54 秒，退出 0；仅 SQLite experimental 提示。核对计划内 invoiceDedupKey、invoiceWorkbookImport、invoiceInstallments、invoiceRules、invoiceDate、invoiceBatchEntry、invoiceSubjectSummary 测试及其覆盖。工作簿现有测试侧重识别 / 提取，不验证重复导入落库和负数落库；附件失败补偿无本批场景覆盖。
- **隔离诊断**：两次 `node -` 均退出 0。第一次实际导入、软查重及分期函数，虚构内存工作簿与独立内存 SQLite；第二次实际 IPC 注册及重传处理，虚构文件集合、选择器、数据库错误和成功对照。没有创建临时脚本、真实 Excel 或文件副本。rg 首次使用 PowerShell 不展开的迁移目录通配路径报错，改为目录参数完成查找，不算业务失败。
- **未确认线索**：扫描与监控同时处理同工作簿缺少显式在途锁，尚未完成异步交错复现；Excel 日期序列带小数、显示格式改变金额 / 账号、附件重传无硬重复查询等保留格式或调用契约线索，未直接定为确定业务缺陷。pendingFileStore 吞持久化失败的用户可见恢复后果未做完整重启验证。
- **范围外线索**：invoiceWorkbookImport 既有测试包含学校、人员、账号样式数据，来源真实性未核实，不在报告复制这些字面量；与 B22 测试样例脱敏线索一并留后续核实。
- **未执行**：真实工作簿 / 发票 / 数据库读取、Electron / 文件监控启动、生产目录变更、同步、真实文件锁与磁盘故障、build / dist、local-master-cycle（只读审查且无代码变化）。现有测试通过不代表上述新场景已受持久回归保护。
- **范围与四层回滚**：计划和实际仅写本报告，新增 3 项 P2，均未修复。代码、数据、配置、发布四层未变，无需回滚；撤销本批只撤 B23 段落及表格行，保留旧记录。未提交、推送、改版本或依赖，无修复不更新 known-issues。
- **交接**：累计完成 23/37 批，下一批 B24 临时人员工资（导入、申报表、对账）。没有需先确定的新业务口径；修复需另行调查确认。

## B24 临时人员工资（2026-10-15）

### 快照、范围与规则

- **快照**：main / `52aa72e`，沿用 app 2.6.51；工作区已有本报告修改与未跟踪 `Claude导出/`，本批仅更新报告。14 日开始阅读，15 日续审完成。
- **覆盖**：temporary-payroll 五个服务（工资解析、版本保存、申报解析、在职取数、核对）、shared/temporaryPayroll、temporaryPayrollSchema、temporaryPayrollIpc；关联 insuranceDeclaration 的分类、分期归类、汇总和核对、同步表登记及页面导入入口。现有四组 temporaryPayroll 测试纳入全套验证；没有执行真实文件或两机操作。
- **链路**：导入根文件名 → 预览解析 / 身份和期间校验 → 提交再预览、再解析 → 事务替换本月当前版本、旧明细保留 → 临时侧逐险种金额及人数回读；申报逐行解析 → 当期正常 / 调整项分开 → 在职按当前表或历史取数 → 缺行、人数、金额核对 → 保存报告快照与状态。
- **规则对照**：整月替换保留版本是临时表既定口径，不能套三张工资表的只增不改；缺证件号按姓名降级有提示。五张业务表登记 sync，本机文件表登记 local，业务子表声明 period_id 外键；未改表及同步引擎。当前范围没有申报输出文件生成实现，declarationWorkbook 实为申报文件读取；不得据名称声称已验证输出路径或凭证生成。
- **反证**：`docs/已实施-临时人员工资社保.md` 明确“凭证科目映射仍待实物确认，拆分核对只展示、不阻断生成”。因此 assertTemporaryPayrollReconciled 未接入工资生成不能按缺少门禁直接报错；代码注释与测试名称说“后台生成走同一道关卡”不等于实际生产调用已接入。保持该业务决定，不增加阻断。

### R-GZ-20261015-01：空白参保开关落库后变成未参保，人数回读减少

- **类型 / 模块 / 优先级**：缺陷，B24，P2。
- **位置**：`app/src/main/services/temporary-payroll/temporaryPayrollWorkbook.ts:280` hasCoverageFlags 按任一列存在判定；`temporaryPayrollStore.ts:348` 未填开关写 0、`:452`–`:467` 按全表开关标志选择人数口径；shared/temporaryPayroll 的 isInsured 对 undefined 则按金额回退。
- **触发 / 影响**：模板含参保列，但个人开关空白（或只保留部分险种开关列），相应险种有金额。解析把空白视为 undefined，校验不报错、汇总按非零金额计人数；落库时 undefined 变 0，回读因 has_coverage_flags=1 将其当明确未参保。人数减少，金额仍保留，社保核对误报人数差异，大额医疗人数推算也可能受影响。
- **证据**：实际解析 → commitTemporaryPayrollImport → readTemporaryPayrollTotals，独立内存 SQLite 使用实际建表函数。虚构一人基本医疗个人 10、医疗开关空白：解析 issues=[]，汇总人数 1；保存后人数 0、个人金额仍 10。现有 parseYesNo 测试明确空白不是未参保；现有存储测试覆盖无开关列与明确开关，未覆盖“有列但未填”。
- **反证 / 定级**：精简模板完全没有开关列时已按金额回退，明确填是 / 否也有保护；问题限定未填或部分列模板。核对当前只展示，不声称必然阻断工资生成或已产生错误付款。P2。
- **方向 / 如何证明**：保留逐人逐险种的未填写语义，使解析、落库、回读口径一致；覆盖无列、空白、明确是 / 否、部分列和零金额参保。若需调整数据库结构，修复阶段必须人工确认。
- **状态 / 版本**：已修复（2026-10-15）；新增 `coverage_known_mask` 保存六个参保开关是否实际填写，原 0/1 列继续保存答案。空白回读按险种金额判断，明确“否”仍优先于金额；旧数据升级时保持原解释不变。新增真实 SQLite 回归，并覆盖首次基线和增量同步。相关55项测试、类型检查、本地主本周期及统一同步 Electron 回归通过；main / `52aa72e`（工作区未提交）。

### R-GZ-20261015-02：提交两次解析，第二次结果未经校验便保存

- **类型 / 模块 / 优先级**：缺陷，B24，P2。
- **位置**：`app/src/main/services/temporary-payroll/temporaryPayrollStore.ts:118` 预览解析、`:188` commit、`:197` 第二次解析；其后直接汇总、事务插入。
- **触发 / 影响**：提交内部预览通过后、第二次读取前，源工作簿被 Excel 保存或其他流程替换。第二份结果的 issues、身份重叠、重复人员及期间未重检；月份沿用第一份 preview.period，内容却来自第二份。可将新增错误或其他月份内容保存为已选月份的新版本。
- **证据**：实际提交函数与实际解析器、建表函数，文件读取替换为两份虚构内存内容。第一次工资 100 合法，第二次工资 -100，解析明确产生 negative-amount；commit 仍成功保存版本 2，当前 gross_pay=-100，读取次数为 2。诊断没有操作真实工作簿。
- **反证 / 定级**：普通预览后用户改变文件会在 commit 的首次预览中重新验证，本条限定 commit 内部两次读之间的变化；事务保证数据库写入原子性，不能保证两次文件读取内容相同。稳定文件正常保存，旧版本保留可调查恢复，因此定 P2；没有声称现实已经发生。
- **方向 / 如何证明**：将同一份解析结果用于校验和保存，必要时绑定源内容身份；覆盖提交期间文件变化、第二份负数 / 重复 / 跨期及不变文件对照，不用默认值吞掉解析问题。
- **状态 / 版本**：已修复（2026-10-15）；提交阶段只解析一次工作簿，同一份解析结果同时用于校验和保存，消除两次读取之间文件变化的窗口。新增单次读取回归并通过；main / `52aa72e`（工作区未提交）。

### 验证与交接

- **实际检查**：git status / git log、源码及计划文档读取、known-issues 关键词核查；`npm.cmd run typecheck` 退出 0，随后 `npm.cmd run test` 113 文件 / 882 用例通过，6.58 秒，退出 0，SQLite experimental 提示。一次测试文件通配路径 rg 报错，改用目录加 -g 完成定位。
- **隔离诊断**：一次 `node -` 退出 0；TypeScript 转译真实解析、存储、汇总及 schema，虚构行、单位、在职空集合、内存 SQLite。证明开关语义丢失和提交双读校验遗漏，没有生成临时脚本或真实输出。
- **测试覆盖与限制**：现有测试包括整月版本替换、身份重复 / 重叠、合计错误、人数 / 缺行关卡、跨批次在职人数合并、大额医疗标准及来源路径隔离；新两项场景未有持久回归。本批申报分类与金额核对做静态分支核对及现有测试验证，未穷举外部文件版式。
- **未确认线索**：金额非数值转换为零、核对与并发重新导入之间版本身份、归档状态与核对状态覆盖、缺期间申报行归入调整项，尚未完成生产可达场景证实，不列确定缺陷。申报行保存函数及输出表存在不代表所有规划流程已上线。
- **未执行**：真实人员或工资文件读取、生产数据库、Excel / Electron 启动、实际文件替换竞态、两机同步、build / dist、local-master-cycle（只读审查、无代码修改）。不把内存复现当作生产事故。
- **范围与四层回滚**：计划及实际只更新本报告，新增 2 项 P2，未修复。代码、数据、配置、发布四层未变，无需回滚；撤销本批只移除 B24 内容与对应表格行，保留前批记录。未提交、推送、改版本或依赖，无修复不更新 known-issues。
- **交接**：累计完成 24/37 批；下一批 B25 乡镇补贴生成、绩效工资、人员经费预算预填。无需先确定新业务口径，修复另行调查确认。

## B25 乡镇补贴、绩效工资与人员经费预填（2026-10-15）

- **快照 / 范围**：main / `52aa72e`，app 2.6.51；已有本报告修改和未跟踪 Claude导出/。通读 townshipAllowance、performancePayroll、personnelExpensePlanPrefill、performancePayrollEligibility、PerformancePayrollPage，关联历史工资查询、本地快照、调用入口及三个相关测试文件。
- **链路与规则**：乡镇表按人员状态生成、年限事务递增后核算标准；绩效页面选择两个历史月份，经资格过滤、人员匹配计算并输出；人员经费预填从现有工资流程取数。输出使用 getUniqueDataOutputPath，符合平铺与防覆盖；未发现本批历史计算回写人事。年度递增记录生效年份以防重复。

### R-GZ-20261015-03：绩效历史取数按身份证保留末行，其他工资批次覆盖基本工资

- **类型 / 模块 / 优先级**：缺陷，B25，P2。
- **位置**：`app/src/main/services/performancePayroll.ts:105` loadLocalHistoryDataset、`:386` normalizeDataset；`app/src/main/services/localSalarySnapshot.ts:339` 保留工资批次；PerformancePayrollPage 未展示返回 warnings。
- **触发 / 影响**：同一月份同一事业人员有基本工资 001 和后续交通费 002 历史记录，后者岗位、薪级等字段为零。加载时丢弃批次，去重按身份证保留最后一条，把基本工资替换为零，生成绩效金额错误。历史查询的稳定排序包含记录 id，不保证保留基本工资批次。
- **证据**：转译实际 generatePerformancePayrollFromHistory，虚构两个期间同一人各两条记录，替换历史查询和文件写入；实际生成内存工作簿再用 XLSX 读取。001 岗位 2000、薪级 1000，002 对应字段 0，输出岗位 0、薪级 0、年度金额 0，返回 warnings 4 条。移除 002 对照输出岗位 2000。资格依赖在诊断中设为通过，实际 eligibility 源码已核对，两条事业类别均符合条件。没有写实际 Excel。
- **反证 / 定级**：单批正常；重复警告存在，但页面不展示且输出继续。限定多人批次重合导致的局部生成错误，有人工复核，P2；不声称已经影响真实付款。
- **方向 / 如何证明**：按既定工资批次语义保留或合并计算字段，不能将合法多批简单视为重复人员；覆盖 001+002、单批、不同顺序及真正重复记录，展示必要警告。
- **状态 / 版本**：已修复（2026-10-15）；用户确认绩效固定读取001基本工资批次，今后业务也只保留一个批次。资格筛选现在同时要求工资类别为“事业”且批次为001，其他历史批次不会再按身份证覆盖岗位、薪级等基本工资字段。新增批次资格回归，相关9项测试、完整139个测试文件/960个用例及构建通过；main / `52aa72e`（工作区未提交）。

### 验证与交接

- **实际检查**：`npm.cmd run typecheck` 退出 0，随后 `npm.cmd run test` 113 文件、882 用例通过，6.39 秒，退出 0；仅 SQLite experimental 提示。隔离 node 诊断正常及反例均完成。
- **限制**：未验证真实历史数据、门户、Excel 应用、生产数据库、两机同步；未执行 build/dist 或 local-master-cycle，只读审查且未改代码。既有测试未覆盖上述多批历史输出。仅岗位工资变化触发晋级分支、两月份顺序、预填归档失败提示保留为未确认线索，不据此改变业务口径。
- **范围 / 四层回滚**：计划与实际仅更新报告。代码、数据、配置、发布均未变，无需回滚；撤销本批只撤对应记录。无提交、发布或修复，不更新 known-issues。
- **交接**：完成 25/37 批。无必须用户裁定的事项，按最新授权自动进入 B26，后续逐批继续。

## B26 人事维护与一致性审计（2026-10-15）

- **快照 / 覆盖**：main / `52aa72e`，2.6.51，工作区仍仅报告修改与 Claude导出/ 未跟踪。阅读 hrMasterSync、teacherDetailHrSync、townshipHrSync、hrDetailChildParsers、personnelStatus、educationNormalize、salaryLevelNormalize、rankResumeImport、schoolLookup、consistencyAudit、ConsistencyAuditPage 及 IPC、App 中导入后调用。
- **链路 / 规则**：当前工资或教师明细 → 差异预览 → 选中字段 → 重新建预览 → 事务写人事 → 刷新状态；乡镇导入后先自动匹配身份证，再询问人事差异；一致性页面双向回写。工资同步排除交通费批次，历史工资不在这条人事同步链路；身份状态以三张当前表为依据。手动同步入口不能误当成已删除的自动工资回写模块。常规写入有事务与 IPC 编辑权限；状态刷新在提交后，故刷新失败的部分成功提示仍是待验证线索。

### R-GZ-20261015-04：乡镇身份证“补全”会无确认覆盖已有不同证件号

- **类型 / 优先级**：缺陷，B26，P2。
- **位置**：`app/src/main/services/townshipHrSync.ts:89`–`:100`；`app/src/renderer/src/App.vue:1018`。
- **触发 / 影响**：乡镇记录已填身份证 A，人事/当前工资来源仅存在同名另一个人 B（A 已离开或尚未进入来源表）。匹配集合只有 B，自动补全直接把 A 改成 B，没有冲突提示；随后乡镇年限可能按 B 身份展示或同步。
- **证据 / 反证**：实际函数、虚构行与内存 DB 适配器：原 FICTION-A 被改成 FICTION-B，updatedRows=1、issues=[]。代码确实拦截多个不同候选，但仅在来源集合多义时有效，不检查目标已有身份。App 调用发生在人事差异确认前，用户取消后续同步也无法阻止此前覆盖。B25 另一补全实现会跳过非空身份，不能保护这里。
- **方向 / 验证**：非空不同身份作为冲突保留原值，单独展示交由用户核实；覆盖空值、相同值、已有不同值和来源同名多人。未要求用户现在裁定具体人员，未读取真实人员。
- **状态**：已修复（2026-10-15）；目标已有不同身份证号时保留原值并登记为冲突，只有空值才自动补全；提示增加冲突数量。新增回归并通过；main / `52aa72e`（工作区未提交）。

### R-GZ-20261015-05：一致性审计回写不检查旧值，覆盖审计后的人工更新

- **类型 / 优先级**：缺陷，B26，P2。
- **位置**：`app/src/main/services/consistencyAudit.ts:362`–`:410`；`:569` 返回 updatedAt；`ConsistencyAuditPage.vue:75` 提交旧 issue。
- **触发 / 影响**：审计显示差异后，工作表编辑或两机同步已更新目标；再确认旧审计项时，只按 id 写入旧来源值。目标的新修正丢失，页面报告成功。反向回写同样存在。
- **证据 / 反证**：实际 applyConsistencyAuditUpdates 与独立内存 SQLite，目标为“人工新值”/new，提交 master 旧快照值/old 与“来源旧值”，执行成功并写成来源旧值。updatedAt 随 issue 返回却未用于条件；IPC 原样传入，页面确认只确认旧差异，不刷新数据。事务仅保护批次原子性，不保护快照有效性。
- **方向 / 验证**：事务内核对目标身份、旧值/版本及来源状态，冲突刷新差异，不能用无条件 UPDATE；覆盖目标更新、来源更新、目标删除及正常双向操作。
- **状态**：暂缓（2026-10-15）；需确定目标或来源在审计后变化时是整批终止、跳过冲突项还是重新生成预览。该项改变双向回写冲突规则，先记录；main / `52aa72e`。

### 验证、限制与交接

- **实际检查**：源码与 known-issues 搜索；一条 node 内存诊断退出 0，复现上述两场景。沿用同一提交、未改代码的 B25 typecheck 与全套 113 文件/882 用例结果，本批未重复运行；搜索上述四个服务测试引用无命中，不宣称新增回归保护。
- **未确认线索**：教师来源同身份证多行可能重复插人事；一致性回写绕过 worksheetRecords 留痕/报账失效（B02 交接项），尚未复现下游完整结果；停用新房补表参与非在职集合可能影响审计筛选；职级中文大数解析与字典空库播种中断未作实际入口验证。未定为确定缺陷，未改变业务规则。
- **未执行**：真实文件、生产数据、应用启动、两机同步、build/dist 与周期检查，原因只读审查无代码修改。动态诊断替换数据依赖，不代表实际生产事故；没有联网查询政策。
- **四层回滚 / 文档**：只写本报告；代码、数据、配置、发布均未变，仅需撤本批报告可回滚。无代码修复，不更新 known-issues，无提交或版本变化。
- **交接**：累计 26/37，新增两项 P2；无需新增业务决策，自动继续 B27。

## B27 差旅报账（2026-10-15）

- **版本 / 范围**：main / `52aa72e`，2.6.51。阅读接收服务、localCopy、batchReimbursement、IPC、shared travelLocalEdit/travelReimbursement、表单算法、银行补录辅助；重点追踪列表修改/作废/生成/确认及打印组件的取数、分组、分页、金额和发送。打印 CSS 只核对关键纸张/隐藏规则，未逐条验收物理版式，未完整通读装饰样式。已查既有差旅测试覆盖和迁移 036。
- **链路 / 规则**：授权中心只读拉取 → 首次接收原件到同步主本，后续网页修改不覆盖 → 本地修改/作废 → 按本地数据生成并指纹复核 → 事务写来源明细和报账批次；报账后禁止编辑，撤销后可再报。多人付款固定首人，同行进备注。缓存不作为最终主本，损坏不退回网页旧值；新记录和作废参与同步。没有重加门户回写。

### R-GZ-20261015-06：差旅费报销单漏计会务费，与同笔登记和学校单金额不一致

- **类型 / 优先级**：缺陷，B27，P2。
- **位置**：`app/src/renderer/src/reimbursement/modules/reimbursement/views/TravelReimbursementDocuments.vue:643`–`:656` bxFormHtml；shared/travelLocalEdit 的 lineAmount 包含 meeting_fee，shared/travelSchoolForms 同样包含。
- **触发 / 影响**：登记或本地修改填写非零会务费后打印“报销单”。该单只合计交通、住宿、伙食、市内、保险和订退票费，没有会务费列，也没有包含其金额；登记总额、报账批次及学校配套单仍包含它，同笔材料金额不一致。
- **证据**：实际 Vue script 转译，在内存调用 bxFormHtml 和实际 renderSchoolForms；虚构交通费 100、会务费 50、登记总额 150，差旅单输出“壹佰元整”，审核监督表输出“壹佰伍拾元整”。本地编辑页面确有会务费输入，既有 schoolForms 测试也要求其计入，未找到统一排除会务费的已确认规则。
- **反证 / 定级**：无会务费时无此差异；学校表有专栏并正常计入，问题限定差旅费单。不会因此直接少付，实际批次读取 total_amount；但纸质凭证不一致，P2。
- **方向 / 验证**：修复阶段结合固定纸质模板明确会务费展示方式，保证金额守恒，不能擅自塞到其他费用科目。补同笔有/无会务费的跨表金额对照与分页测试。
- **状态**：已关闭（2026-10-15）；用户确认会务费不在差旅费报销单中新增栏位，如发生会务费则另行报账。按该业务口径，本项不修改差旅单模板；现有差旅登记中如带入会务费，应在办理前拆分为单独报账事项，不能与差旅单混报；main / `52aa72e`。

### 检查与交接

- **实际执行**：源码、测试、known-issues 查询；一次 node 诊断退出 0，真实渲染函数生成 HTML 字符串，没有打印、文件写入或网络请求。沿用 B25 同提交 typecheck 与 113 文件/882 用例通过结果，本批未重复跑。测试已有本地主本、作废、离线、指纹、银行重试、多人付款、打印失败互斥等覆盖；新增金额差异未被现有测试保护。
- **未确认线索**：按学校+姓名分组合并不同人数登记后学校表沿用首条人数；审批单超过四条行程截断；接收请求没有超时可能延迟离线回退；本地编辑过期窗口覆盖后续同步。尚未完整复现，不升格为确定缺陷。不验证外部服务端实现或费率政策。
- **未执行 / 回滚**：真实登记、生产库、联网、打印机、build/dist、两机同步均未执行。仅报告变更，代码/数据/配置/发布未变，无需回滚；报告可按本批撤销，无提交、修复或 known-issues 更新。
- **交接**：27/37 完成，1 项 P2。打印版式选择留待修复方案，不妨碍继续审查；自动进入 B28。

## B28 移动扫码发票（2026-10-15）

- **版本 / 覆盖**：main / `52aa72e`，app 2.6.51。通读 mobileInvoiceSyncService、mobileSyncServer、mobileSyncSecrets、mobileInvoicePayee、mobileSync IPC 和 MobileCaptureQueue。追踪配置/租户、科目推送、拉取、附件下载、入库、回执、历史恢复、账号管理和本地服务启动。
- **链路 / 规则**：同步先推科目，再拉 pending/buyer_mismatch → 缓存事务 → 自动入库非购方不符项 → 发票/银行信息/本地关联事务 → 云端回执。恢复历史有分页，普通拉取单页 200。计划中的“只进待处理队列、入库需人工确认”不符合当前实现，按实际自动入库审查；仅指出描述漂移，不自行改变已存在流程。凭据支持安全存储，不输出实际配置；本地服务默认回环地址。该手机服务不是一体化门户注入，不据主进程网络调用就认定违反干净版规则。

### R-GZ-20261015-07：扫码入库回执失败后卡在不可重试状态

- **类型 / 优先级**：缺陷，B28，P2。
- **位置**：`app/src/main/reimbursement/services/mobileInvoiceSyncService.ts:441` 保留 ack_failed；`:869`/`:892` 设置该状态；`:900` 自动导入只取 pending；`:391` 列表只取 pending/buyer_mismatch；`:935` 手动同样只允许 pending。
- **触发 / 影响**：本地入库或复用已有发票成功，云端 ACK 网络失败。记录变为 ack_failed；后续同步保留这个状态，又不进入重试集合，界面也看不到。云端继续未导入，反复拉到同条，本地无法通过既有按钮完成回执。若第一页被未确认项占满，后续记录还可能受限，但本批未动态验证队列饥饿。
- **证据 / 反证**：实际 importMobileCaptureRow、autoImportPendingMobileCaptures、listPendingMobileCaptures，独立内存 SQLite 虚构现有发票和扫码行，fetch 替身抛回执故障。首次请求 1 次，状态 ack_failed；再次自动处理请求仍 1 次，待处理列表 0。静态核对 upsert 保留失败状态。发票仍在本地，未报告数据丢失或重复付款。
- **方向 / 验证**：将已入库待回执独立重试，只补 ACK 不重新生成发票/附件，展示重试结果；覆盖失败后网络恢复、重启后重试、重复回执及本地记录缺失。
- **状态**：暂缓（2026-10-15）；建议将 ack_failed 作为“本地已入库、仅待补回执”独立状态，只重试 ACK，不重复生成发票或附件。需确认云端重复回执契约及界面恢复入口；main / `52aa72e`。

### 验证与交接

- **实际检查**：源码/调用/known-issues 搜索，一次 node 内存诊断退出 0；沿用 B25 同提交 typecheck 和 113 文件/882 用例通过结果，未重复执行。既有 mobileInvoicePayee、mobileSyncSecrets 测试不覆盖完整回执状态链。
- **未确认线索**：无票号时去重、代码缺失按票号复用、附件失败仍 ACK 后缺重试、同名银行账号选择第一条、HTTP 200 业务错误、请求超时及附件大小边界。均未完成外部协议/下游复现，不作为确定漏洞或财务事故报告。默认开发凭据的服务端接受条件未验证，不单凭字符串存在宣称远端越权。
- **未执行 / 四层回滚**：未发真实网络请求、推送科目、管理账号、启动本地服务、读取真实凭据/数据库、下载附件或构建发布。只更新报告；代码、数据、配置、发布未变，无需回滚，报告可撤本批。无修复、提交或版本变化。
- **交接**：累计 28/37，新增 1 项 P2；自动继续 B29。

## B29 工作表页面（2026-10-15）

- **范围 / 版本**：main / `52aa72e`，2.6.51。阅读 WorksheetView 完整脚本及操作模板、RecordFormDialog、FieldStructureDialog、ImportDialog、worksheetViewConfig；关联 App 编辑提交和主进程 updateRecord。详情装饰模板及 CSS 未逐行审查，不声称完成视觉验收。
- **链路 / 规则**：列表选择 → 单条/批量事件 → App → IPC → 工作表服务；字段显示顺序按 displayOrder，系统字段编辑受限，自定义字段经后端验证；三表导入仍由主进程只增不改保护，清空是独立入口。初始化、退休转换继续走已有后端关卡。本批不重复报告 B02 导入及 B05 列表未刷新问题。

### R-GZ-20261015-08：列表刷新后详情保留旧对象，从详情编辑可提交旧字段

- **类型 / 优先级**：缺陷，B29，P2。
- **位置**：`app/src/renderer/src/components/WorksheetView.vue:180` records watcher、`:893`/`:924` 详情编辑；`RecordFormDialog.vue:35` 初始化全部字段、submit 提交全部字段；`App.vue:676` 接收原对象；`main/services/worksheetRecords.ts:95` 按 id 更新。
- **触发 / 影响**：已打开某行详情，经编辑保存或其他变更刷新列表，同 id 仍在。watcher 只按 id 判断是否保留选择，不替换 selectedRecord/selectedRows。列表显示新值而详情仍旧值；再次从详情点编辑，旧值作为全字段初值提交，可把此前修正覆盖回去。
- **证据 / 反证**：实际 Vue 脚本转译、捕获实际 watcher 回调，虚构 id=1 行从“旧姓名”替换成“刷新后姓名”。调用 rows watcher 后列表新、selectedRecord 与 selectedRows 仍旧。后续静态链路确认编辑不重读记录、提交全字段、后端不校验旧版本。未执行生产数据库写入。删除该 id 会清空详情，切工作表也清空，保护不覆盖同 id 更新。
- **方向 / 验证**：刷新时按 id 重新绑定当前行或关闭过期详情，编辑提交考虑版本冲突；覆盖编辑保存后再次编辑、手动刷新和行删除。与 B05 “未触发刷新”不同，此处已经刷新仍陈旧。
- **状态**：已修复（2026-10-15）；列表刷新后，已选行和详情按 id 重新绑定最新行对象；记录消失时仍清空。新增回归并通过；main / `52aa72e`（工作区未提交）。

### 验证与交接

- **实际执行**：源码/调用/报告去重查询、git status；一次 node 虚构响应诊断退出 0。沿用 B25 同代码 typecheck 与 113 文件/882 测试结果，本批未重跑。现有 worksheetBatchEditPopover 是源码断言，不覆盖刷新后详情状态。
- **未确认线索**：人员子表异步返回顺序、ImportDialog 多预览交错、搜索防抖跨表；未做完整 UI 时序验证，不列确定发现。未执行 Electron、真实数据、build/dist、同步或打印。
- **四层回滚**：代码/数据/配置/发布无变化，仅报告可按批撤销，无修复与提交。当前 29/37，新增 1 项 P2，继续 B30。

## B30 报账页面（2026-10-15）

- **范围 / 版本**：main / `52aa72e`，2.6.51。阅读发票列表核心脚本、保存与操作模板、已归档列表脚本、批量录入、账户/科目页面、Workspace、共享打印与辅助函数。CSS、全部模板布局未逐项验收。沿用 B17/23 后端批次、发票入库审查，不重复编号。
- **已有保护**：批次确认使用准备包内 ids/date/overrides/fingerprint；批量录入有保存锁及成功行记录；单张保存校验四项必填、正金额和日期。打印请求失败会提示。后台扫码自动入库行为沿用 B28。

### R-GZ-20261015-09：账户查询旧响应填入已切换的收款人表单

- **类型 / 优先级**：缺陷，P2，确定、已修复。
- **位置**：`app/src/renderer/src/reimbursement/modules/reimbursement/views/InvoiceList.vue:1422` handlePayeeBlur、`:1427` handlePayeeTypeChange、`:1452` handleReimburserBlur；applyBankAccountToForm。
- **触发 / 影响**：收款人甲失焦后查询未完成，用户改为乙或关闭后打开另一张票。返回时直接填共享 form，不检查请求名、表单身份或用户已填账号，乙会带上甲的银行账号，后续保存还可写入银行账户库。
- **证据 / 反证**：从实际 Vue AST 提取函数，延迟假 search 响应，先改名为虚构乙，再返回甲账号，断言乙表单带 ACCOUNT-A。未读写实际账户。入口的已有账号检查发生在请求前，不能拦截等待期间变化。
- **方向**：请求绑定表单与收款人版本，返回前核对且不覆盖后填账号；回归同表单改名、关闭重开、响应乱序。
- **状态**：已修复（2026-10-15）；账户查询绑定发起时的编辑记录和收款人，返回时再次核对，并且不覆盖等待期间人工填写的账号。新增回归并通过；main / `52aa72e`（工作区未提交）。

### R-GZ-20261015-10：发票保存等待归档后使用新编辑对象 ID

- **类型 / 优先级**：缺陷，P2，确定、待确认、未修复。
- **位置**：同文件 `:1865` handleSave、`:1942` 实时读取 editingId；`:1976` 归档重命名后目标 ID；模板 `:530`/`:788`。
- **触发 / 影响**：保存待处理新票时 await archiveFile；弹窗仍可关闭并打开另一张票。函数数据已复制，但写入时读取变化后的 editingId，原应新增的甲票覆盖乙票。重命名与备注回写也再次使用动态 ID。
- **证据 / 反证**：执行实际提取的 handleSave，归档 Promise 暂停后将 editingId 从 null 切换 99，假 API 记录 update(invoice,99,甲数据) 而非 insert。模板没有保存锁或关闭锁。批次确认自身的提交锁不能保护这个独立编辑入口。
- **方向**：保存开始冻结 ID/表单会话并串行化保存；异步完成仅影响原会话。覆盖新增归档等待切换、编辑重命名等待切换、重复点击。
- **状态**：已修复（2026-10-15）；保存开始即冻结目标记录 ID，归档、更新和重命名回写均使用同一 ID，不再读取后来切换的编辑对象。新增回归并通过；main / `52aa72e`（工作区未提交）。

### 验证与交接

- **实际执行**：源码调用/规则/去重查询；一次 node 实际函数虚构响应诊断退出 0，包含上述两条断言及唯一模糊匹配观察。沿用 B25 同代码 typecheck 与 113 文件/882 测试，本批未重跑。
- **未确认线索**：唯一模糊姓名匹配可能取另一账户（是否允许简称待独立评估）；文件先删后删记录失败与 B23 附件原子性问题关联；部分清标记/文件操作忽略失败、列表异步顺序。未达到完整复现与反证要求的未新增确定项。
- **未执行 / 四层回滚**：未启动应用、真实打印、真实文件归档、数据库写入、网络、构建发布。仅报告修改，代码/数据/配置/发布无需回滚，报告可撤本批。累计 30/37，自动继续 B31。

## B31 凭证核对与合并（2026-10-15）

- **范围 / 版本**：main / `52aa72e`，2.6.51。规则类型/默认值/规整/读写全文；核对脚本的网络捕获、凭证列表/明细、期间、余额表、固定资产累计及科目规则；合并脚本的单位筛选、行选择、分页、下载、重试、登记、结果链。包装导出无独立逻辑。面板装饰及门户各版 DOM 未逐项实测。
- **计划纠正**：本批并非“只读核对、合并只落文件”：pending 模式 AUTO_REGISTER=true，全部 PDF 解析合并成功后自动点击门户登记。registered 模式不登记；部分下载失败不会登记；已有跨 frame 字节复制、PDFLib 实例锁及运行互斥。

### R-GZ-20261015-11：凭证合并点击确认后无条件宣称登记完成

- **类型 / 优先级**：缺陷，P2，确定、待确认、未修复。
- **位置**：`app/src/renderer/src/reimbursement/modules/integration/scripts/voucherMergeScript.ts:1252` confirmRegisterDialog、`:1285` completeRegistration、`:1522` 成功提示。
- **触发 / 影响**：确认按钮点击成功，但服务端拒绝、请求失败或尚未完成。completeRegistration 仅 sleep(1500) 后返回 ok:true，调用方显示“全部下载合并并登记完成”，用户可能据此遗漏未登记凭证。
- **证据 / 反证**：执行实际 completeRegistration 函数，用虚构可见按钮与即时 sleep；没有任何服务器成功回执仍返回 {ok:true}。静态确认确认函数只检查按钮存在并点击。按钮缺失会失败，不能覆盖点击之后业务失败。
- **方向**：绑定此次登记结果，核验服务端成功/原记录状态；不明确时显示待核实，禁止把再次点击作为盲目重试。覆盖确认后拒绝、超时、部分成功。
- **状态**：暂缓（2026-10-15）；需要确认门户登记成功的可核验响应或列表状态，以及超时后的人工核实方式；在没有成功凭据前不能简单改为失败并自动重试；main / `52aa72e`。

### 验证与交接

- **实际执行**：源码、调用点、已知问题及测试检索；node 隔离函数诊断退出 0。阅读 voucherCheckFixedAsset 现有三条源码断言，不能代替门户行为测试。沿用 B25 类型检查/882 测试，本批未重跑。
- **其他线索**：合并下载只触发 link.click 后等待固定时间，没有等待主进程落盘完成；登记前重新全选未绑定最初集合；单位无法匹配存在继续执行分支；缓存凭证回退可能不完整、日期正则与期间解析需额外数据验证。以上未完成完整场景反证，不列新增确定项。既有 B18 单位筛选结论不能直接替代此入口验证。
- **未执行 / 四层回滚**：未连接门户、下载实际 PDF、点击实际登记、构建发布；代码/数据/配置/发布不变，报告可撤本批。累计 31/37，自动继续 B32。

## B32 门户外壳与录制（2026-10-15）

- **范围 / 版本**：main / `52aa72e`，2.6.51。门户外壳分区/导航/注入调度/载荷/预算编码入口；录制安装、网络和输入捕获、停止与卸载；诊断、模块导航、预算项目脚本；portalSession、portalFrameExecution、portalHost、portalAutomationInstall；automation 注册/类型/助手与诊断页面；外部凭据加解密和填充。推送队列沿用 B18–20。未逐行复审已审推送段、样式和全部录制 DOM 选择器。
- **已有保护**：顶层及显式子 frame 地址校验；注入去重/有界防抖/有限重试；业务/审核分区分离；密码 DPAPI 加密、不回传渲染端；外站填充检查可注册域，已有输入不覆盖；预算项目多账套切换有回读。预算项目读码不是恢复已删除预算业务。

### R-GZ-20261015-12：页面录制安装失败后原生录制未停止

- **类型 / 优先级**：缺陷，P2，确定、待确认、未修复。
- **位置**：`app/src/renderer/src/integration/recorderDevTools.ts:132` startRecording、`:184` stopRecording、`:495` 卸载；`main/ipc/handlers/integrationIpc.ts:30` 原生启动；`main/ipc/nativeRecorder.ts` 会话和网络监听。
- **触发 / 影响**：原生录制成功后，页面脚本因 frame 重载等安装失败。startRecording 弹错直接返回，recording 仍 false，停止入口因此不可用，原生会话和网络/输入监听继续采集。卸载仅移除按钮/定时器，也没有停止该会话；会话保留至显式停止或应用退出。
- **证据 / 反证**：AST 提取实际 startRecording，用假原生启动+失败安装返回，执行后 nativeActive=1、uiRecording=false。主进程会话 Map 与监听只在 stopNativeRecorderSession 清理，未发现对应失败分支自动撤销。正常停止会清理原生会话，但用户走不到该正常路径。
- **方向**：启动按会话回滚，安装失败及组件卸载均停止已启动会话；处理启动超时后迟到成功。覆盖安装失败、启动中卸载、重复开始。
- **状态**：已修复（2026-10-15）；页面脚本安装失败立即停止已启动的原生录制会话，正常停止和组件卸载也清理会话标识。新增回归并通过；main / `52aa72e`（工作区未提交）。

### 验证与交接

- **实际执行**：代码调用检索，实际启动函数内存故障注入退出 0；查阅 portalAutomationInstall 与 budgetProjectCodeScript 测试。沿用 B25 同代码类型检查/882 测试，本批未重跑。
- **待进一步验证**：about:blank/srcdoc frame 未检查父级来源；DOM stop 只清缓存而不关闭 hook；字符串请求体脱敏覆盖；新 webview 自动加入录制；预算项目唯一模糊名称与单账套旁路。未做浏览器原生复现，不声称这些线索全部是已证实生产缺陷。
- **未执行 / 四层回滚**：无真实门户、凭据、录制、原生助手、网络和构建发布操作。仅报告变更，代码/数据/配置/发布不变，报告可撤本批。累计 32/37，继续 B33。

## B33 工资表打印与 PDF（2026-10-15）

- **范围 / 版本**：main / `52aa72e`，2.6.51。工资 HTML 网格/合并/分页/税列覆盖、HTML 服务/临时窗口/PDF/计页、Excel 脚本及 PowerShell、页数缓存、来源路径、一体化历史打印、打印设置/纸型、报账打印 IPC；关联生成与历史重建的计页调用。屏幕分页 DOM 与实际驱动布局未运行验收。
- **结论**：无新增确定发现，不等于证明无缺陷。小纸声明 A4 是明确的贴顶模式并有测试，不误报纸型错误；历史封存优先，混月和缺失历史阻断，不回退其他月；历史源路径风险沿用 B21，不重编号。HTML 单元格转义，隐藏窗口禁 JS/Node、拒绝导航；PDF 使用唯一输出路径；打印/计页共享渲染规则；本地工资不复用文件时间缓存。
- **实际执行**：源码与调用检查，阅读 salaryPrintHtml、salaryPrintScripts、integratedSalaryPrint 测试覆盖点。沿用 B25 同代码 typecheck、113 文件/882 测试；本批未重跑。未运行 Excel/PowerShell 生成脚本、Electron、实际 PDF 输出或打印。
- **未确认线索**：页数缓存键未包含税文件与可选表参数，但当前生成调用不传附加表；缺表 catch 也可能吞掉读表错误；临时文件写入发生在 finally 保护之前；Excel 进程缺少总超时。没有额外故障注入，不列确定项。
- **四层回滚 / 交接**：只更新报告，代码/数据/配置/发布不变，无需业务回滚；报告可撤本批。累计 33/37，继续 B34。

## B34 设置与规则库（2026-10-15）

- **范围 / 版本**：main / `52aa72e`，2.6.51。unitSettings、ruleLibrary 主进程/共享、settingsService、settingsRulesIpc、外部站点配置/共享、moduleFeatures；SettingsDialog 的加载、单位/工资/外站保存、预算读码、规则库保存导入导出；备份与回收站沿用 B07/B09，未重复审查。规则编辑器装饰模板未逐项验收。
- **已有保护**：工资业务已有数据时后端限制单位不可改字段；临时人员开关和大额医疗标准在允许名单内；设置 IPC 有允许键表；导入识别仍是固定规则，不因统一凭证规则库变成用户映射；功能开关不改表结构。

### R-GZ-20261015-13：单位锁忽略报账业务数据，仍允许改单位

- **类型 / 优先级**：缺陷，P2，确定、待确认、未修复。
- **位置**：`app/src/main/services/unitSettings.ts:124` getUnitSettingsLockState、`:67` writeUnitSettings；SettingsDialog loadUnitSettings/applySchoolLookupByCode；`main/reimbursement/services/mobileInvoiceSyncService.ts:67` 租户取值。
- **触发 / 影响**：尚无工资工作表/工资运行记录，但发票、差旅等报账业务已有数据。锁查询只枚举工资元数据和 monthly_payroll_runs，返回 unlocked；设置页和后端均可将单位甲改成乙。既有报账记录仍留在同库，后续扫码使用乙租户、报账单位读取乙设置，破坏“有业务数据不能换单位”的保护。
- **证据 / 反证**：实际 unitSettings 模块经转译执行，假数据层设工资计数 0、invoice 计数 1；getLock 返回 false，writeUnitSettings 成功保存虚构乙校，记录查询未涉及 invoice。现有 unitSettingsTemporaryStaff 测试只用工资计数保护，未覆盖纯报账实例；有工资数据时原有锁仍有效。
- **方向**：统一定义阻止换单位的业务数据清单，覆盖发票/差旅/报账批次等，并保持合法可变配置名单；不要通过删除业务数据解锁。涉及共享单位配置，修复前独立影响分析。
- **状态**：已修复（2026-10-15）；发票登记、报账批次、非发票报账明细、差旅申请、付款凭证、扫码发票及一体化直接支付记录均会锁定单位基础信息；缓存、日志和待处理文件不锁。新增纯报账数据锁定回归；类型检查、139 个测试文件 / 958 个用例及构建通过。main / `52aa72e`（工作区未提交）。

### 验证与交接

- **实际执行**：源码/调用/去重检查；node 虚构数据层运行实际读写函数，退出 0。查阅 unitSettingsTemporaryStaff、rendererSettingsKeys/settingsIpcAccess 对应源码和允许键。沿用 B25 类型检查/882 测试，本批未重跑。
- **其他线索**：旧 unit_name/unit_code 设置入口直接写统一配置而不走锁；统一规则库两段写缺事务、工资设置分两次保存；规则文件只浅验两个字段；外站 URL 仅修剪未约束协议。未将这些线索扩大为已证实 UI 缺陷。
- **未执行 / 四层回滚**：无实际设置保存、授权领取、规则导入导出、生产数据/配置/发布改动；只改报告，撤本批即可。累计 34/37，继续 B35。

## B35 统计报表与透视（2026-10-15）

- **范围 / 版本**：main / `52aa72e`，2.6.51。statReports 数据加载、分类、指标与钻取/导出；pivot 查询/关联/过滤/配置持久化、pivotExport；syncReportsIpc 报表段；StatReportPage 和 PivotPage 的运行/保存/导出/选择脚本与相关字段模板。政府表列布局未逐项对照外部官方样表，UI 视觉未验证。
- **已有保护**：统计主来源人事信息，在职过滤和缺失生日/学历补充不写回；SQL 字段经元数据解析，值参数化，标识符转义；普通统计导出使用唯一数据输出路径。透视允许保存配置，不能把该模块笼统称为全只读。

### R-GZ-20261015-14：统计职级解析被职称中的中文级别覆盖

- **类型 / 优先级**：缺陷，P2，确定、待确认、未修复。
- **位置**：`app/src/main/services/statReports.ts:383` parsePostLevel；rowsByPost 及政府表 2/3/8 等调用。
- **触发 / 影响**：职级为“专技10级”，职称为“一级教师”。函数拼接职级/职称/职务，先找中文“一级”，仅没找到中文时才读数字“10”，最终把十级人数记入一级。数字职级格式是既有支持格式，其他归一化模块与样例均包含。
- **证据 / 反证**：执行实际函数，虚构输入返回专业技术人员 level=1；清空职称对照返回 level=10。中文职级自身先命中时不受该具体路径影响。
- **方向**：优先独立解析明确职级，只有无法识别时才按职称推断；回归数字/中文职级与一级、二级、高级职称组合。
- **状态**：已修复（2026-10-15）；级别优先只从明确“职级”字段解析数字或中文级别，无法识别时才按职称推断，避免“专技10级”被“一级教师”覆盖。新增回归并通过；main / `52aa72e`（工作区未提交）。

### R-GZ-20261015-15：透视跨表同名维度使用相同 SQL 别名导致丢列

- **类型 / 优先级**：缺陷，P2，确定、待确认、未修复。
- **位置**：`app/src/main/services/pivot.ts:164` 维度表达式、rowAliasFor；`pivotExport.ts:29` 按别名取值；PivotPage 允许分别选择关联表字段。
- **触发 / 影响**：主表与关联表都选择“姓名”等同名字段。两列 SELECT 都 AS 同名键，数据库对象行仅剩末列；界面/导出两列都读同一值，原列丢失，不能用于跨表差异核对。
- **证据 / 反证**：实际 runPivot + node:sqlite 内存 A/B 表，同虚构身份证、旧/新姓名，结果 rowDimensions=['姓名','姓名']，rows 只有 姓名='新姓名' 和合计100。不同字段名不冲突。未访问真实表。
- **方向**：内部维度 ID 按表/字段唯一，显示名独立，聚合别名也检查冲突；回归同名维度、同名聚合与导出。
- **状态**：已修复（2026-10-15）；透视维度别名统一去重，发生同名时加入工作表名并继续处理后续冲突，SQL 行对象和导出不再丢列。新增回归并通过；main / `52aa72e`（工作区未提交）。

### 验证与交接

- **实际执行**：代码/调用/测试检查；一次 node 内存诊断两组断言通过。reportSheetNames 测试只管工资汇总表名兼容，不能覆盖这里统计口径。沿用 B25 类型检查/882 测试，本批未重跑。
- **其他线索**：钻取使用全局最近一次缓存；职称类别互斥统计与钻取过滤不一致；透视一对多关联可能放大合计、5000 分组截断、导出使用另存为未统一输出目录；页面参数经 reactive 直传 IPC 需结合运行时进一步验证。未新增未经场景验证的确定项。
- **未执行 / 四层回滚**：未实际导出、保存透视配置、连接生产数据库或构建发布。代码/数据/配置/发布不变，仅报告可撤本批。累计 35/37，继续 B36。

## B36 邮件附件下载（2026-10-15）

- **范围 / 版本**：main / `52aa72e`，2.6.51。mailImapService、账户/加密、规则/日志/下载记录、附件保存主调用 processAttachmentsFromParsed、mailApi 和 MailAttachmentPage 脚本及账号/检查模板；旧 processAttachmentsFromMessage 为同文件辅助路径，重点核对共同过滤/去重调用。
- **已有保护**：SSL 收信、发件地址精确匹配、危险扩展名拒绝、单附件 100MB 上限、重名后缀、固定当前实例 importFolder；下载后继续由导入监控按内容分流。凭据新写必须安全存储，损坏 DPAPI 不当 XOR；界面编辑账号要求重新填授权码，不误报空码静默清除。

### R-GZ-20261015-16：邮件附件去重未区分文件夹和 UID 有效期

- **类型 / 优先级**：缺陷，P2，确定、已关闭。
- **位置**：`app/src/main/services/mail/downloadRecordService.ts:3` 去重；`mailImapService.ts:79` 打开账号配置文件夹、`:215` 下载参数；`attachmentDownloadService.ts:253` 去重后跳过。
- **触发 / 影响**：同一账号从 INBOX 切到其他文件夹，两封不同邮件有相同 UID，附件同名同大小但内容不同；或邮箱 UID 有效期变化后复用 UID。去重键只有 account_id/message_uid/filename/size，没有文件夹、UIDVALIDITY，也不比较已保存的 Message-ID 或内容。第二份附件被当成已下载而遗漏。
- **证据 / 反证**：实际附件处理模块和下载记录模块 + node:sqlite 内存库 + 假文件系统。虚构两封邮件 Message-ID 不同，UID=7，工资.xlsx 大小4，内容 AAAA/BBBB；第一次 downloaded=1，第二次 skipped=1，只有一次假写入。主调用确实可从账号设置选择不同文件夹且修改不清记录；本地 ImapFlow 类型具有 mailbox.uidValidity，调用未使用。相同邮件再次下载的正常去重仍应保留。
- **方向**：将邮箱文件夹和 UIDVALIDITY 纳入身份，配合可靠内容/邮件标识；旧记录迁移避免无依据认定新邮件已下载。若改表结构，修复须人工确认，当前仅记录审查结论。
- **状态**：已关闭（2026-10-15）；用户决定删除整个邮件附件功能，不再修补已下线流程。页面、自动任务、IPC、服务、共享类型、专用依赖和测试已删除；四张旧表保留为 `deprecated/local` 历史数据且新库不再创建。类型检查、139 个测试文件 / 958 个用例及构建通过。main / `52aa72e`（工作区未提交）。

### 验证与交接

- **实际执行**：源码/调用检查；一次实际处理函数虚构附件内存诊断退出 0；阅读 mailEncryptionMigration 测试。沿用 B25 同代码类型检查/882 测试，本批未重跑。
- **其他线索**：停止仅中断当前账号，下个账号重新创建信号；单账号 done 过早使 UI 停止按钮失效；自动检查与手动检查锁不共享；先整封解析才检查单附件大小；写文件后记库失败可能重复下载。未做完整并发/IMAP 诊断，未新增确定项。
- **未执行 / 四层回滚**：未连接真实邮箱、读取凭据、下载附件或改变已读标记；假写入没有落盘。代码/数据/配置/发布不变，仅报告可撤本批。累计 36/37，继续 B37。

## B37 应用外壳与零散代码（2026-10-15）

- **范围 / 版本**：main / `52aa72e`，2.6.51。main 启动、建窗、单实例、下载拦截/分流、外站填充及退出；App 登录/授权引导、模块权限/切换、记录加载序列、通知/定时器/卸载和相关操作调用；appModules、appShellHelpers、internalToolsMode、renderer/main、PageTipsButton/pageTips。共享类型随先前模块使用，日志沿用 B16，Excel 公共读写沿用 B08；构建脚本按原计划范围外。App 已审业务段引用对应 B05/B09/B21/B26/B29，不重复逐行复审。样式与全部操作提示 markdown 未逐项验收。
- **已有保护**：单实例锁按实例 userData 隔离，主窗口 sandbox/contextIsolation、Node 关闭；工作表列表有请求序列拒绝旧响应；模块权限入口与 IPC 写层分开；监听定时器有卸载清理。内部工具口令只控制调试 UI，不能当作业务授权强度，不因固定口令直接判权限绕过。已删除业务保留数据表不是死代码。

### R-GZ-20261015-17：慢初始化时页面早于 IPC 请求登录态且不重试

- **类型 / 优先级**：缺陷，P3，确定、待确认、未修复。
- **位置**：`app/src/main/main.ts:528` getDatabase 后立即 createWindow、`:567` 起注册 IPC；`app/src/renderer/src/App.vue:1239` bootstrapAuth、`:1286` loadAppVersion、`:1395` onMounted；preload authGetSession/getAppVersion 直接 invoke。
- **触发 / 影响**：首次迁移、磁盘慢等导致 DB 就绪晚于渲染加载。页面启动的 auth:get-session / app:get-version 尚无 handler，catch 分别记成未登录和 dev；注册完成后没有 ready 通知/重试。已有记住登录用户仍需手工登录，版本显示保持 dev。不是授权绕过，也未证实业务数据损坏，故 P3。
- **证据 / 反证**：实际 main 建窗到 await dbReady 片段、实际 bootstrapAuth/loadAppVersion，在内存延迟 DB Promise；建窗发起请求后先返回 No handler，放行 DB 后仍 authenticated=false / version=dev。首次诊断因过早读取 null 状态而失败，随后使用事件循环边界等待的诊断通过，未把前次失败当作产品故障。数据库足够快时没有问题，手动登录可恢复使用。
- **方向**：引入明确 ready 边界，或安全的就绪等待/重试；不要依赖“页面通常较慢”。覆盖慢初始化、记住登录、初始化失败退出。
- **状态**：已修复（2026-10-15）；数据库和业务 IPC 完成初始化后才创建主窗口，渲染层首次请求时 handler 已存在。新增启动顺序回归并通过；main / `52aa72e`（工作区未提交）。

### 验证与交接

- **实际执行**：源码/调用/既有报告去重，延迟启动诊断一次成功（另一次诊断脚本时序错误见上）；复核 git main / 52aa72e、应用2.6.51。git status 仍仅报告修改和既有未跟踪 Claude导出目录，无业务/版本文件改动。沿用 B25 同代码 typecheck 与113文件/882测试，本批未重跑。
- **其他线索**：合并 PDF 输出只按毫秒命名无唯一后缀；源下载 URL 用宽松字符串匹配；注销时在途页面请求与提示对话框仍需专项并发验证。启动迁移/同步失败链已有 B06 记录，不重复编号。
- **未执行 / 四层回滚**：未实际启动应用、安装、网络、打印、同步、生产数据库操作、build/dist、提交或推送。代码/数据/配置/发布保持不变，无业务回滚；仅报告内容可按批撤销。

## 首轮审查收束（2026-10-15）

- B01–B37 均已有批次记录。本轮后段 B30–B37 新增 9 项：P2 8 项、P3 1 项；编号 R-GZ-20261015-09 至 -17。B33 无新增确定项。B25–B37 合计新增15项（P2 14、P3 1）。
- 本次授权是继续审查并记录，没有实施修复。所有新增确定项保留“待确认、未修复”；已知历史分拣、误报/不处理决定不变。没有必须由用户现在决定才能完成首轮审查的问题。
- “已审”表示本批记录的范围已进行代码/链路审查，不能解释为全部代码逐行覆盖或现场验收通过。各批未确认线索、未执行的门户/打印/双机/真实邮件等验证仍保留；只读审查不能替代修复后的回归与发布检查。
- 后续若进入修复，应按缺陷分组重新调查及确认高风险清单，优先保护权威工资、封存历史、两机同步和备份恢复。涉及数据库/同步/导入/月结/公共组件的改动仍按 AGENTS.md 人工确认要求执行；自动继续审查不构成授权修改代码或生产数据。

## 修复轮逐项分拣记录（2026-10-15）

本轮按用户要求从 R-GZ-20261013-13 起连续过完剩余问题。AGENTS.md 规定：预计修改超过 5 个业务文件、跨越 2 个以上业务模块，或触及核心公共组件时，必须在调查后等待人工确认。剩余问题横跨历史工资、同步、启动、备份、导入识别、月度工资、门户、发票、报账、人事和统计，已明显超过该阈值。因此本轮只直接完成测试与文档类修复；所有需要改业务代码的项目均保留原调查、修复方向和回滚分析，记录后跳过，未修改生产逻辑。

### 本轮直接完成

- `R-GZ-20261013-13`：已补真实 `commitExcelImport` 持久化回归并纳入 `test:local-master-cycle`。
- `R-GZ-20261013-19`：已补 `savePeriod` 实际写入门禁的两条核心持久化回归（本地月份禁止一体化覆盖、封存月份禁止再写）；文件导入、清空与恢复路径的其余测试仍需独立处理，故状态为“部分修复”。
- `R-GZ-20261013-42`：已按现行业务规则更新 `docs/import-classification.md`，删除“监控拒绝工资明细、初始化自动清空、文件名别名参与推断”等旧说明。

### 已记录并跳过：明确触及人工确认条款

- `R-GZ-20261013-14`：改变三张工资表写入期间规则。
- `R-GZ-20261013-15`、`-18`：改变历史工资整月替换、分类合并或按月删除口径。
- `R-GZ-20261013-16`、`-17`、`-20`～`-27`：改变同步表冲突、同步引擎、字段结构或核心同步状态。
- `R-GZ-20261013-33`～`-37`：改变备份范围、恢复流程、同步序号或维护状态；包含不可逆和两机扩散风险。
- `R-GZ-20261013-38`～`-41`：改变导入识别和外部文件判定规则。
- `R-GZ-20261013-43`、`-45`、`-46`：改变三张工资表恢复期间、破坏性清空范围或固定输出目录。
- `R-GZ-20261014-01`～`-22`：改变月度工资源文件、三张表计算、凭证、推送防重复和年度调整的业务写入或计算口径。
- `R-GZ-20261014-23`～`-26`：改变授权真实性、授权分类或绕过 IPC 的后台写入边界。
- `R-GZ-20261014-29`～`-36`：改变门户工资、凭证、直接支付和社保推送的成功判定与重试行为。
- `R-GZ-20261014-40`～`-44`：改变发票识别、查重、金额准入、附件替换的生产写入流程。
- `R-GZ-20261015-01`～`-07`、`-10`、`-13`～`-16`：改变临时工资、绩效、人事回写、差旅金额、扫码入库、发票保存、单位锁、统计和邮件导入等业务规则或写入链路。

### 已记录并跳过：单项可局部修复，但本轮整体超过规模阈值

以下项目本身未发现需要业务口径选择，但继续同时修改会跨越更多业务模块和业务文件。按 AGENTS.md 规模阈值，本轮不再改生产代码，保留为下一轮独立修复候选：

- `R-GZ-20261013-28`～`-32`：同步后刷新、自动同步设置、数据库迁移和启动失败处理。
- `R-GZ-20261013-44`：回收站页面遗漏失败数。
- `R-GZ-20261014-27`～`-28`：报账导入计数 / 错误处理与导出文件防覆盖。
- `R-GZ-20261014-37`～`-39`：月度工资页面历史文件选择、异步乱序和跨月刷新。
- `R-GZ-20261015-08`～`-09`、`-11`～`-12`、`-17`：页面旧详情、账户查询乱序、凭证合并回执、录制清理和慢启动登录态重试。

## 2026-10-15 用户方案确认与现场补充调查

- **恢复与同步（R-GZ-20261013-33～37）**：用户确认采用建议方案。恢复前暂停同步和业务写入；恢复后不猜测覆盖另一台机器，进入人工指定权威端并重建同步基线；写回失败先自动回滚一次，回滚仍失败则进入维护状态；数据库无法启动时提供受控应急恢复入口。该组涉及核心备份、同步、启动和数据库模块，实施前仍须按维护规范列出完整文件清单、调用方、测试基线及四层回滚。
- **补发防重复（R-GZ-20261014-11）**：用户选择方案 B：报账记录仍允许删除，另建可同步、不可随普通报账记录删除而消失的永久防重复账本。
- **绩效工资（R-GZ-20261015-03）**：用户确认按建议只采用 001 基本工资批次；并说明今后只会有一个批次。实施时仍以 001 为明确口径，避免历史旧数据中存在其他批次时依赖偶然排序。
- **差旅会务费（R-GZ-20261015-06）**：用户最终确认不在差旅费报销单中新增会务费栏；如发生会务费则另行报账。本项按业务口径关闭，不修改差旅单模板，也不把会务费并入其他差旅科目。
- **临时工资（R-GZ-20261015-01）**：用户确认采用建议的三态保存方案，保留“空白 / 参保 / 未参保”三种状态。该项需要数据库结构变更，实施时按已确认方案执行迁移与同步回归。
- **单位锁（R-GZ-20261015-13）**：用户确认将调查中识别出的正式报账数据纳入单位锁。发票登记、报账批次、非发票报账明细、差旅申请、付款凭证、扫码发票及一体化直接支付记录现在都会锁定单位基础信息；缓存、日志和待处理文件不触发锁定。
- **邮件附件（R-GZ-20261015-16）**：用户已明确确认删除整个邮件附件功能模块，并保留四张废弃历史表及旧数据。设置入口、预加载接口、IPC、启动自动检查、邮件服务代码、共享类型、IPC 策略、专用测试及三个专用依赖已经删除；操作手册与架构说明同步更新。旧表登记为 `deprecated/local`，程序不再读取，新库不再创建，避免在线库不可逆删表。
- **个税字段现场核对**：实例 1 当前 `monthly-payroll` 配置的个税字段为“补扣工资”，数据来源为一体化；在职工资计算会把该字段计入代扣和实发工资。退休工资、其他工资没有单独个税字段，只有汇总“代扣工资”；实例 1 当前两张表均为空，不能用现场数据证明其业务上永远不会产生代扣。
- **差旅起止日期现场核对与修复**：实例 1 安装版本 2.6.51 的打印代码和原源码一致，都把 `travel_date` 同时写入“起”和“至”。只读解析到的 14 条本地行程均有日期和天数，其中 10 条天数大于 1，因此多日行程会稳定打印错误。用户确认按“结束日期 = 出发日期 + 天数 - 1”修复；共享学校报销单打印现已按该规则计算，覆盖跨月、跨年回归。相关 99 项测试、完整类型检查、140 个测试文件 / 959 个用例及构建通过。main / `52aa72e`（工作区未提交，尚未安装到本机实例）。

上述“跳过”表示本轮没有修改，不表示问题已修复或关闭。每个项目继续实施前，仍需按 A 阶段重新核对当前工作区、调用方、计划文件清单、测试基线和四层回滚。

### 本轮验证

- `npm.cmd run typecheck`：通过，0 个类型错误。
- `npm.cmd run test`：通过，114 个测试文件 / 889 个用例。
- `npm.cmd run test:local-master-cycle`：通过，3 个测试文件 / 26 个用例。
- `npm.cmd run build`：通过；只有既有的大 chunk 警告。
- `git diff --check`：通过；只有 Git 的 LF/CRLF 换行提示。

## 剩余问题逐项关闭续办记录（2026-10-15）

- 已按用户要求重新逐项核对剩余问题：需要业务、授权或外部门户成功判据的项目先记录，不凭猜测修改；无需确认的项目继续按单项调查、回归测试、修改和验证推进。
- `R-GZ-20261014-24` 保持暂缓：必须先确定有效在线授权、有效离线授权、过期或损坏离线文件之间的优先级，才能避免一边修复续期阻断、一边放宽设备或撤销边界。
- `R-GZ-20261014-34`～`-36`、`R-GZ-20261015-05`、`-07`、`-11` 保持暂缓：分别缺少凭证不明结果的核实与重试规则、门户进度终态、合法空结果、一致性审计冲突处理、扫码重复回执契约和凭证登记成功凭据。现有证据只能证明问题，不能唯一决定安全修法。
- `R-GZ-20261014-16`、`-20`、`-21` 保持暂缓：会改变三张工资表的人员匹配或多批次写入计划，命中 AGENTS.md 的人工确认条件。
- 本轮尝试继续 `R-GZ-20261014-31` 时发现目标 `salarySystemImportScript.ts` 已有未提交修改；继续筛选后，可直接修复的月结、同步、备份、导入和报账项目所需文件也大多已有未提交修改。按 AGENTS.md“本次要改的文件里已有未提交改动时停下来问用户”的硬性规则，本轮没有在这些文件上继续叠加代码。
- 本段只更新问题记录；代码、数据、配置、发布均未改变。未运行类型检查、测试或构建，因为没有新增代码修改；撤回本段即可完成文档回滚。

### 2026-10-15 恢复安全标记复核补充

- R-GZ-20261013-36：新增七类损坏标记反例，修复前均失败；现在区分不存在与损坏/读取失败。损坏时同步保持阻止、启动进入维护提示、推送准备明确失败，不再返回虚构日期。旧格式合法日期仍兼容。
- 修改范围：restoreMarker.ts 与 restoreSyncRebuildMarker.test.ts；无数据库结构、生产数据、版本及配置修改。
- 验证：类型检查、全套 142 文件/983 测试、完整构建通过；真实实例和安装包验证未执行，尚未发布。
- 回滚：代码可撤销本次提交；数据无变更；配置无变更；发布回滚须回退代码后提升新版本并两机同时安装，不能安装旧版本。

### 2026-10-15 恢复中断复核补充

- R-GZ-20261013-35：补实际临时目录写盘故障测试：第二个文件失败后还原原库与输出；回滚再次失败保留可定位安全包。两例通过。
- 当前格式及旧 ZIP 都在覆盖前持久化维护记录，成功恢复或成功回滚后清除；更新失败详情无法写盘时仍保证退出调度。
- 类型检查、全套 142 文件/985 测试、构建通过。后台并行写入互斥仍未完成验证，旧 ZIP 故障注入尚未执行；本项不能视为覆盖所有故障，后续与应急入口继续核对。
- 代码回滚：撤销本次提交；数据/配置：无生产修改；发布：未发布，后续回退须提升新版本两机安装。

### 2026-10-15 专用恢复阶段与应急入口验收

- R-GZ-20261013-35：正常恢复 IPC 现只安排重启；恢复在业务窗口、导入监控、自动同步和年度自动写入启动前执行。成功后移除恢复启动参数；失败时按维护记录决定退出或返回正常启动。后台互斥通过独立启动阶段实现。
- R-GZ-20261013-37：当前库不能打开时，无需 checkpoint 当前库即可保留原件。候选库实际执行 SQLite integrity_check，只读取得单位，再沿用授权有效性与单位核对；原件包括 WAL，自动回退到损坏原件时仍保持维护状态。
- 计划及实际业务文件：main.ts、backup.ts、licenseService.ts、emergencyRestoreDatabase.ts、syncReportsIpc.ts；新增/修改三份测试。无数据库结构、IPC 通道或授权分类变化。
- 验证：真实临时文件故障测试、真实 SQLite 候选库检查、单位不符、取消、备份校验失败、专用启动及重复恢复参数回归。测试中的 Electron 窗口和授权缓存为脱敏替身；未在生产实例执行恢复或登录门户。
- 四层回滚：代码可撤销该提交；本轮未写生产数据，运行时应急原件保留在备份目录；未修改生产配置；安装包仅验证，未部署，正式发布或发布回滚仍须提升版本并两机同时安装。
- 最终验证：npm.cmd run typecheck 通过；npm.cmd run test 为 144 个文件 / 995 个用例通过；构建通过；git diff --check 通过。旧 ZIP 故障注入、生产实例恢复、真实门户联测未执行；旧 ZIP 不属于新增应急入口支持格式。
- 安装包验证：常规 dist 两次因 Windows 拒绝 Electron 临时目录重命名失败；改用本地同版本 Electron 42.11.3 打包成功。文件 app/release-audit-recovery-verified/老九工资报账系统安装包-2.6.51.exe，118310858 字节，2026-10-15 23:10:23，SHA256 0B58C264223C9CEF43A5AE52BAB23A3C11B860FBEA3F2D74ED1557DE31E92C16，Authenticode 为 NotSigned。包内授权公钥存在且与源文件 SHA256 一致。版本保持 2.6.51，仅作验证，未安装，不能作为两机正式升级发布。
- 当前汇总表仍有 34 项待确认或暂缓；本轮未将它们计为已修复。已确认的恢复方案已推进，其余按各条记录保留业务决定、高风险方案或外部门户契约缺口；这些项目不等于已关闭。早期续办段落是历史记录，以汇总表当前状态及本段验收为准。

### 2026-10-15 离线续办：附件重传 R-GZ-20261014-44

- 用户明确：门户上传及依赖内网的验证暂缓，仅记录；其余继续。R-GZ-20261014-12、13、29、33～36，R-GZ-20261015-07、11 涉及门户上传、回执或结果核对，暂不修改、不声称验证通过。
- 快照：codex/review-fixes-current / 624cc76，2.6.51。修改前仅未跟踪 Claude导出/ 和三份上轮打包输出；无已有业务文件修改、无版本差异。基线 typecheck/build 通过，144 文件/995 测试通过。
- 调查：唯一业务调用为 InvoiceList.vue 经 preload 的 attachFileToRecord；依赖报账数据库、附件归档及路径安全检查。先移旧文件再 UPDATE，无事务和补偿，失败即断链接。计划及实际仅 invoice.ts、invoiceAttachmentRecovery.test.ts 及两份记录文档。
- 方案与结果：读取真实数据库附件；选文件及算哈希后重查记录是否变化；数据库事务内更新和移动旧附件，失败回滚并还原旧文件，清理本次新副本。补偿也失败时保留副本并明确报告位置。取消、删除、过时客户端路径均有保护。未改变 IPC 通道、权限、表结构、同步登记、工资导入/月结/备份范围；无生产数据修改。
- 先运行反例：6 个测试中 4 失败；修复后新增提交失败与过时路径测试，共 8 例通过。npm.cmd run typecheck、npm.cmd run test（145 文件/1003 测试）、npm.cmd run build、git diff --check 通过。
- 未执行：真实实例交互、两机同步、断电/进程强杀；测试使用临时虚构文件、实际 SQLite、替代选择器。运行中断瞬间的跨资源持久恢复不在本修复的已验证范围。
- 四层回滚：代码撤销单项提交；数据未操作生产库，失败补偿测试仅临时目录；配置未改变；未发布，正式发布回退仍须新版本两机一起安装。安装包统一在本轮最终代码上验证。

### 2026-10-15 离线续办：重新生成结果 R-GZ-20261014-04

- 用户已指示除门户依赖外继续；本项按已记录方案推进。快照 02f56c8 / 2.6.51，业务文件无未提交修改；附件修复后基线 typecheck/build、145 文件/1003 测试通过。
- 调查：persistMonthlyPayrollRun 唯一生产调用为 monthlyPayroll.ts 生成结果；原替换分支先清理再插入，新记录失败时无可用旧结果。仅修改 monthlyPayrollRuns.ts 的替换分支、新增 payrollRunReplacement.test.ts 及记录；追加社保、工资计算、月结/反月结、同步表、导入及 IPC 不变。涉及核心文件，按此次继续修复授权及既有逐项方案执行。
- 实施：无异步间隔的事务内将旧记录标记过期并保存新记录；提交后清理，现有引用保护此时也能看见新记录。后续清理失败留日志，不冒充生成失败。无表结构、配置、版本、生产数据变更。
- 验证：修复前 3 例中 2 例失败（新记录失败破坏旧状态、同路径新文件被删）；修复后 5 例通过，覆盖旧状态更新失败、清理失败及正常替换。typecheck、146 文件/1008 测试、build、diff --check 通过。未运行生产实例、内网；未运行 local-master-cycle，未改月结/三表写入/历史工资，仅报账结果保存。
- 回滚：代码撤销本项提交；生产数据和配置未动；未发布，发布回滚须升新版本两机安装。旧文件清理失败可能留多余文件，保留日志以供排查，不影响已保存新结果。安装包统一在本轮最终代码上验证。

### 2026-10-15 离线续办：重复人员编号 R-GZ-20261014-16

- 快照 00e77ee / 2.6.51，目标文件干净。基线 typecheck/build、146 文件/1008 测试通过。调查现有唯一编号优先规则及 known-issues 的工资失效保护；不改变它们。
- 计划及实际仅 salaryBriefAdjustment.ts、salaryBriefAdjustment.test.ts、记录文档。服务通过 adjustment IPC 供 SalaryBriefPanel 预览与执行调用；依赖简表匹配、工作表查询和既有留痕写入。按此次继续修复授权落实此前记录的安全方案。
- 重复编号从自动匹配候选剔除，明确进入已有人工指定列表；执行重新检查同一规则，不能伪造旧选中键绕过。唯一编号优先、手工指定和工资表模式不变；无结构、授权、同步表、路径、导入/月结规则改动。
- 两种人事记录顺序的回归修复前均失败，修复后均通过，验证错误人员未更新、明确指定后只更新指定者。完整 typecheck、146 文件/1010 测试、build、本地主本周期 3 文件/33 测试通过；生产数据和真实门户未操作。
- 四层回滚：撤销单项代码提交；数据和配置无生产改动；未发布，后续正式回退须升新版本两机同步升级。已存在的重复编号仍需业务人员核实，这次不会擅自合并或改人员编号。

### 2026-10-15 离线续办：失效批次 R-GZ-20261014-20

- 快照 3032cbb / 2.6.51，目标文件干净；基线 146 文件/1010 测试及类型、构建、本地主本周期通过。调查唯一生产调用 applySocialInsuranceBase，页面 AnnualAdjustmentPage 传入选择，经现有 adjustment IPC 调用；不涉及门户。
- 计划/实际 annualAdjustmentHelpers.ts、socialBaseSelections.test.ts 及记录。按用户继续修复授权，选择对应的当前行必须恰好一行；不存在或重复则要求重新预览，禁止全部清零或将目标重复写给多人/多行。正常金额集中规则保留，无数据库结构、同步、授权、月结、导入及配置改动。
- 修复前两例失败，修复后 3 例通过；typecheck、147 文件/1013 测试、build、本地主本周期 3 文件/33 测试通过。未操作生产库、未做内网联测。
- 回滚：代码可撤销本项提交；生产数据与配置未改变；未发布，后续回退按新版本两机升级。未明确选择及超过500项问题由紧接的 R-GZ-20261014-21 处理，不混计为本项验证。

### 2026-10-15 离线续办：完整批次确认 R-GZ-20261014-21

- 快照 0394ff4 / 2.6.51。基线类型、147 文件/1013 测试、构建和周期回归通过。计划及实际 annualAdjustment.ts、annualAdjustmentHelpers.ts、socialBaseSelections.test.ts、socialBasePreviewCoverage.test.ts 和文档。
- 调查：AnnualAdjustmentPage 把全部 manualChanges 展示并提交选择，服务此前截断500项、执行端却为遗漏项自动代选。唯一写入调用 applySocialInsuranceBase；无需新增页面/IPC/权限/表结构。
- 按继续修复授权：取消手选项目截断，缺选择必须重新预览；写库选择解析前移到工资文件回写之前。自动项目展示限制和正常默认选择界面保留，未改变金额算法、同步/月结或配置。
- 修复前501项预览与遗漏选择两例失败；修复后500/501边界及缺选择/完整选择均通过。typecheck、148 文件/1016 测试、build、本地主本周期3文件/33测试通过。未测试生产实例超大表渲染性能、真实工资文件及内网；用户现有单批业务不触发大量手选。
- 回滚：撤销本项代码；生产数据与配置未变；未发布，正式回退须新版本两机升级。列表现完整展示，极大数据量可能增加页面渲染时间，但不能以隐藏待确认项规避。

### 2026-10-15 离线续办：退休/其他工资多批次 R-GZ-20261014-07

- 快照 792a408 / 2.6.51，目标业务文件干净。基线类型、148 文件/1016 测试、构建及周期通过。计划和实际 integratedPayroll.ts、integratedOtherBatchTotals.test.ts 及记录。
- 调查调用方为 monthlyPayroll.ts 的预处理/生成和 monthlyPayrollRuns.ts 的月结清零后重算；原重算按证件去重，报表读取按证件加批次聚合，口径不一致。按继续修复授权使用既有 integratedCurrentRowKey，保留各批最新行计算，人数单独按人去重。代扣减少实发规则保持，未改变任何发放金额公式。
- 两张表反例修复前均漏一批，修复后都更新各批且与实际报表读取合计一致，同批旧行保持不动。typecheck、149 文件/1018 测试、build、本地主本周期3文件/33测试通过。测试使用虚构人员与独立 SQLite，未操作生产库、未内网验证。
- 无表结构、同步登记、IPC、导入、路径、配置与版本改动。回滚：撤销单项代码提交；生产数据/配置未动；未发布，正式回退仍须新版本两机升级。用户未来单批业务保持原行为，历史合法多批也不会漏算。

### 2026-10-15 离线续办：历史工资读取权限 R-GZ-20261014-25

- 快照 c6a3c83 / 2.6.51，目标文件干净；基线类型、149 文件/1018 测试、构建通过。计划/实际 ipcChannelPolicies.ts、ipcWritePermissions.test.ts、两份记录；按此次继续修复授权落实已列方案。
- 三个 history-salary 读取入口经 preload 和 historySalaryIpc 返回期间、明细、原始字段；原 core.read 放行纯报账角色。改为现有 payroll.view，与工资工作表和报账历史读取一致。不新增/删除通道、不改变 licenseFree、角色定义、表结构、同步、工资写入及配置。
- 实际 assertIpcSecurity 角色矩阵：三个报账角色均被拒，三个工资角色均可读。修复前失败，修复后通过；typecheck、149 文件/1019 测试、build 通过。未用生产账号登录，未读取真实工资。未执行周期回归，本项不改变工资写入或月结。
- 回滚：撤销单项代码；生产数据/配置未变；未发布，发布回退仍使用新版本两机升级。纯报账账号此后不能再借历史工资接口看工资，这是预期权限收紧。

### 2026-10-15 离线续办：过期勾选 R-GZ-20261014-15

- 快照 ab5b367 / 2.6.51，目标文件干净。基线类型、149 文件/1019 测试及构建通过。调查调资/退休房补/乡镇补贴三入口，UI均只原样提交服务返回的 key，没有解析；共用 applyLoggedUpdates 只按id写入。按此次继续修复授权推进跨三个工资调整入口的同一缺陷。
- 计划/实际四个业务文件：salaryBriefAdjustment.ts、newHousingSubsidy.ts、townshipAllowanceCheck.ts、loggedFieldUpdates.ts；三份原有服务测试及新增 loggedFieldUpdatesGuard.test.ts。无新增通道/权限/表结构/配置/版本/同步表/导入识别，计算公式不变。
- 勾选键绑定现值、目标、人员、期间、模式和行身份；执行重算后仅接受相同内容，变化项跳过并提示重新预览。最后 UPDATE 带完整旧行条件，受影响行不是1则整批事务回退。退休房补只针对其固定数据来源，不引入额外模式开关。
- 实际调资现值、房补现值反例修复前失败；修复后覆盖目标文件替换、乡镇现值、期间、模式变化和正常写入。独立SQLite验证第二行过期时首行和日志整体回退。旧测试从硬编码人员ID改为使用实际预览返回的选择键，金额/撤销/导出断言保留。
- typecheck、150 文件/1027 测试、build、本地主本周期3文件/33测试通过。未运行真实实例、跨机并发或内网；选择准备阶段以临时样本测试，写入守卫用实际SQL验证。
- 回滚：撤销本项代码；生产数据与配置未改变；未发布，正式回退须升新版本两机安装。无效旧勾选不会自动接受新金额，用户需刷新预览后重新勾选。

### 2026-10-15 离线续办：审计快照过期 R-GZ-20261015-05

- 快照31a6931 / 2.6.51；基线类型、150文件/1027测试、构建通过。计划/实际 consistencyAudit.ts、consistencyAuditStale.test.ts及文档，目标文件干净。调用链为一致性审计页面经appApi调用；依赖工作表元数据和查询，没有门户依赖。
- 采用已有整批事务的失败语义：在无异步间隔的事务内先核对整批两端的人员身份、字段值和更新时间，再写入。任何一端变化/删除都整批取消，要求重新审计；不替用户选择来源还是目标。保持双向功能与正常多字段更新，不变更IPC、表结构、同步分类、配置或版本。
- 修复前三个反例失败；修复后来源变动、目标变动、删除/换人和正常双向多字段五例通过。typecheck、151文件/1032测试、build通过；未做生产数据写入、真实两机并发、内网验证。本项仅审计快照验证，未改工资月结及历史封存。
- 四层回滚：撤销单项代码；生产数据和配置未改；未发布，正式回退须新版本两机升级。冲突项必须重审，不能复用旧确认。

### 2026-10-15 离线续办：发票合计误取备注 R-GZ-20261014-41

- 快照a0ab13c / 2.6.51，目标干净；基线类型、151文件/1032测试、构建通过。计划/实际仅 patterns.ts、invoiceTotalLabel.test.ts及文档。调用为PDF/OFD文本提取，经validator及invoiceProcessingCore到现有金额闸；无门户。
- 小写金额必须紧跟标签（允许标点、空格、换行），不能在180字符内挑最大值。可解析大写与小写不一致时不给出自动总额，缺金额由现有人工金额核对关卡处理。数电票专用字段解析、OFD结构化字段优先级未改。
- 六个新样例中四例修复前失败；修复后无备注、大/小备注金额、换行、标签金额缺失、大小写冲突均通过；相关数电票分段及金额闸测试通过。typecheck、152文件/1038测试、build通过。未使用真实票据、未测试所有票面版式或生产自动入库；不宣称所有结构化源的大小写冲突都已由此处理。
- 四层回滚：撤销单项代码；生产数据/配置未动；未发布，正式回退须新版本两机升级。保守识别可能把无法贴标签的普通票留给人工，但不会再从备注猜合计。

### 2026-10-15 离线续办：撤销定位 R-GZ-20261013-09

- 快照8c90447 / 2.6.51；基线类型、152文件/1038测试、构建通过。目标业务文件干净。计划/实际仅 loggedFieldUpdates.ts、四份相关测试与文档。调用为调资/退休房补/乡镇核对三个撤销入口；已核对 known-issues 转退休撤销的稳定身份经验。
- 不再按另一台日志里的整数 record_id定位；从before_values取已存在的sync_uid，唯一定位目标，仍须符合写入后金额。UPDATE也附带稳定身份和旧值条件。旧日志无可靠身份则整批拒绝，不猜本机行号；不增加跨机恢复功能、不改同步表或schema。
- 反例交换两人的整数id并让金额相同，修复前改错人，修复后只撤销稳定身份对应的人；旧日志缺身份明确拒绝。原三流程测试补上生产已有的sync_uid列和虚构赋值触发器，原金额/撤销断言保留。
- typecheck、152文件/1040测试、build、本地主本周期3文件/33测试通过。真实两机传输未执行；模拟的是同步后行号不同的实际SQLite状态。未处理跨月撤销业务口径（原审查单列疑问），不计为已验证。
- 回滚：代码单项撤销；生产数据/配置未改变；未发布，发布回退按新版本两机升级。旧日志不能自动撤销时保留记录，需人工核对，不会擅自改生产数据。

### 2026-10-16 离线续办：后台导入授权 R-GZ-20261014-26

- 快照701210c / 2.6.51，目标文件干净；基线类型、152文件/1040测试、构建及周期回归通过。按用户继续处理本地问题的授权，采用原有商业授权判断，不改变授权收费规则。
- 计划/实际：excelImport.ts、excelImportWatcher.ts、新增backgroundImportLicense.ts，integratedSalaryImportPersistence.test.ts、新增importWatcherLicense.test.ts及文档。调用方为监控器的直接工资和普通工作表导入；手动入口保留原IPC授权。导入分类、三表只增不改、期间限制、表结构、同步登记、路径、版本不变。
- 排队后及创建导入批次前重查授权；失效或检查错误暂停。监控器保留原文件，不移入失败目录，不写格式失败记录；每30秒复核，有效后重新排队。停止监控也停止复核。该修复依赖现有授权状态，缓存真实性与离线/在线优先级仍是另外两条待办。
- 两个数据库反例修复前失败；修复后覆盖入队时失效、准备期间失效、恢复成功，实际SQLite确认无工资行和pending批次残留。监控器测试用临时文件和虚拟时钟验证暂停保留与恢复归档。
- npm.cmd run typecheck、npm.cmd run test（153文件/1043测试）、npm.cmd run build、npm.cmd run test:local-master-cycle（3文件/35测试）通过。未操作生产授权、生产数据、真实门户；安装包在本轮最终状态验证。
- 四层回滚：代码撤销本项提交；生产数据和配置未修改；未发布，后续正式发布回退仍须升新版本两机同时安装。暂停队列为内存状态，重启时由既有目录扫描重新发现保留的文件。

### 2026-10-16 离线续办：月结与导入互斥 R-GZ-20261013-06

- 快照21994c7 / 2.6.51；基线类型、153文件/1043测试、构建及周期35测试通过。目标文件干净。调查确认syncBusy仅作自动同步忙标记，不阻止导入；月结归档含异步文件操作，导入能穿插。现有调用为printAndRunsIpc的月结/反月结，以及监控器、初始化、工作表导入服务；已查月结调用链没有反向调用commitExcelImport。
- 计划/实际：excelImport.ts、monthlyPayrollRuns.ts、新增payrollImportQueue.ts，两份现有持久化测试及文档。按继续修复授权，将三个公开服务入口纳入同一队列；原导入串行语义保留，失败释放后续任务。无表结构、同步分类、IPC、导入识别、金额公式、路径、配置、版本变更。
- 修复前：实际导入、月结、反月结三个等待测试全部失败；修复后通过，补充前一月结失败后后一任务正常完成。使用实际服务、临时文件及SQLite；不是仅检查源码字符串。
- npm.cmd run typecheck、npm.cmd run test（153文件/1047测试）、npm.cmd run build、npm.cmd run test:local-master-cycle（3文件/39测试）通过。未执行生产实例并发、两机同步或内网。队列仅覆盖这三个服务入口，不声称覆盖所有手工编辑、初始化全流程或跨进程写入；初始化并发问题-12仍未关闭。
- 四层回滚：代码撤销本项提交；生产数据/配置未改；未发布，正式回退仍须升新版本两机安装。队列内不可递归等待本队列，新增调用应保留这一约束，避免死锁。

### 2026-10-16 离线续办汇总与未关闭事项

本轮从34项推进至21项未关闭：13项修复，9项门户相关等待内网，12项非门户事项仍保留。非门户不等于需要用户手工修理；其中包括业务口径、跨模块保护方案及已明确不使用的功能，不以等待内网为理由搁置，也不算作已修复。

| 剩余非门户编号 | 未关闭原因与建议（先记录，不擅自改变业务） |
|---|---|
| R-GZ-20261013-03 | 月结中断后现值与封存不同。建议只撤销该次未完成月结，再重新核对并结转；不能自动覆盖封存历史。需确定失败恢复规则。测试覆盖已补，不等于出口已修。 |
| R-GZ-20261013-11 | 下月文件可在当前月未结时插入。建议当前月未结先保留文件，月结后再导入；这会收紧现有允许下月文件的规则，仍按此前先出方案确认的决定保留。 |
| R-GZ-20261013-12 | 初始化前后仍可能有手工编辑、同步和导入写入。建议全流程暂时禁止其他工资写入，并在真正开始时再查空表；失败只撤销本次写入。不能直接把初始化包进当前不可重入队列，否则其内部导入会等自己，造成死锁。需单独落实全部写入入口及恢复边界。 |
| R-GZ-20261013-16 | 同月两端分别创建历史，需确定哪个期间为准；建议明确基准端，保留对端备份，不自动拼接。 |
| R-GZ-20261013-17 | 两端同月各自改历史，需确定按整月选一端还是逐条合并；建议本地封存不被自动混入，冲突留给核对。 |
| R-GZ-20261013-20 | 单条坏变更堵住后续同步。建议保留失败包和诊断，由选定基准端重建；不能静默跳过工资变更。需确定故障恢复流程。 |
| R-GZ-20261013-21 | 用户已不需要跨机恢复，无需再问该项需求；原机恢复后对端仍冲突，需确定恢复记录是否沿用原身份以及冲突处理。 |
| R-GZ-20261013-23 | 用户已明确不使用自定义字段，保持不使用并记录。未删除入口、未新增结构同步，不当作修复完成，也无需再次询问是否使用。 |
| R-GZ-20261013-27 | 首次同步失败后必须避免用半套数据办业务。建议只允许继续同步、恢复、备份及必要管理操作；需要明确全入口允许清单，防止把修复入口一并锁死。 |
| R-GZ-20261014-08 | 可选个税字段没有参与实发扣减。建议保留当前默认补扣工资口径，避免两个字段重复扣税；当月个人所得税是否继续允许作为扣税来源仍需明确。 |
| R-GZ-20261014-23 | 授权缓存缺可信凭据。需结合授权服务端确认可验证凭据和设备绑定方案，不能用本机可重算校验和伪装修复。 |
| R-GZ-20261014-24 | 旧离线授权挡住在线续期。需明确有效在线凭据、离线凭据及服务端禁用的优先级；不能简单忽略所有离线拒绝原因。 |

- 验证状态：上述13项在列明的本地范围已验证，线上实例、门户与真实双机联测未执行。最初基线144文件/995测试通过，最终153文件/1047测试通过；类型检查0错误；构建及本地主本周期3文件/39测试通过。lint未执行，项目未配置。各项计划与实际文件、根因、风险、四层回滚见逐项记录。
- 安装包：先运行npm.cmd run build，再运行`.\node_modules\.bin\electron-builder.cmd --win nsis --config.directories.output=release-audit-offline-verified --config.electronDist=node_modules/electron/dist`，退出0。使用既有同版本Electron42.11.3，未升级依赖。
- 验证产物：`app/release-audit-offline-verified/老九工资报账系统安装包-2.6.51.exe`，118312046字节，2026-10-16 00:08:18，SHA256 `048128F28298A75E4CD1B306B409A87DAE8031986E55B6772E64B00C92C93C24`，Authenticode `NotSigned`。包内授权公钥与源公钥SHA256均为`5B6DD36A3B1E1D8701334F8F84B520D022FD498F9E1AF5381ED3365FD5000260`。无正式安装验收，不将构建成功等同现场业务验收。
- 代码停在5c31dc9，版本仍为2.6.51，产物仅验证，未部署或推送；生产数据与配置未改，无生产数据修复执行。正式发布/回退仍须按规则提升新版本，两机使用同一提交和版本，不能拿同版本验证包直接替换现用程序。
- 文档同步：更新110条业务说明中的修复状态；纠正-03把补测试误写成已修复的历史详情，汇总表仍如实保留该项。历史调查正文描述的是当时行为，以汇总表及后续验收记录为当前状态。未新增其他业务问题。

### 2026-10-16 用户批准剩余方案：个税统一 R-GZ-20261014-08

- 用户本轮明确按12项建议执行；自定义字段保持不用，门户仍暂缓。快照codex/review-fixes-current / 4c42f0f / 2.6.51，业务文件干净，仅导出资料与四个验证包目录未跟踪。基线类型、153文件/1047测试和构建通过。
- 调查：设置提供两列，但计算只扣补扣工资；调用方为工资设置页面、月度预处理与重算、年度调整和导入。计划/实际monthlyPayrollSettings.ts、SettingsDialog.vue、两份现有测试及文档。当前设置读取和保存固定补扣工资，历史记录的字段解析保留。无schema、同步登记、IPC、路径、版本变化。
- 旧配置回归先失败；修复后正常，保留来源模式、其他设置和合并保存断言。原三条设置测试按用户批准的新规则更新预期，未删断言。实际SQLite重算验证旧配置下1000应发、100税得到900，重复计算仍900；初次失败由虚构身份证大小写与真实归一规则不符造成，改用虚构数字证件后通过。
- 类型、153文件/1049测试、构建通过；工资周期结果见本轮最终记录。未操作生产数据、未安装，安装包最终统一验证。未执行真实双机/门户。
- 四层回滚：代码撤销本项；数据没有生产修改，不自动追溯改已有工资；配置没有直接改生产文件，部署后新保存统一字段，回退需核对设置；发布回退须新版本两机一起安装。旧错误配置产生的历史结果不能据本项推定已自动纠正。

### 2026-10-16 用户批准剩余方案：下月文件等待月结 R-GZ-20261013-11

- 快照2300e29 / 2.6.51，基线类型、153文件/1049测试、构建及周期40通过。按用户批准方案，计划/实际integratedAutoImportGuard.ts、excelImport.ts、excelImportWatcher.ts、backgroundImportLicense.ts、新增importDeferred.ts，两份测试及规则/记录文档。历史known-issues导入只增不改规则已核对。
- 调查：原护栏只看导入目标表最大月，目标空表会漏掉另外两张表。现在检查三表并使用resolveCurrentSalaryPeriod；下月抛可重试等待状态，保留源文件、不写格式失败日志。既有30秒复核同时承载月结等待，成功后移出等待集合。三表为空仍允许正常首次初始化；异常未来、过旧及混月保持拒绝。
- 新护栏3例修复前2失败，修复后通过；监控器实际临时文件测试覆盖授权/月结两类等待与恢复归档。类型、154文件/1053测试、build、周期3文件/40测试通过。无schema、同步分类、IPC、金额公式、路径、版本变化。未执行真实内网、生产导入和双机操作。
- 四层回滚：代码单项撤销；生产数据未操作；配置未改变，源文件等待在原目录；未发布，发布回退仍须新版本两机安装。AGENTS.md补上本轮用户批准的新顺序，原空表/只增不改及自然月上界规则保留。安装包最终统一验证。

### 2026-10-16 用户批准剩余方案：初始化独占 R-GZ-20261013-12

- 快照2b75f20 / 2.6.51，业务目标干净；基线类型、154文件/1053测试、构建、周期40通过。用户本轮已批准初始化全流程暂停其他写入的建议。
- 调查调用方：初始化来自工资工作流，手工工资/报账通过各自IPC包装，后台工资文件通过commitExcelImport，自动同步通过runUnifiedSync。计划/实际6个业务文件：新增businessOperationGate.ts、integratedSalaryInitialization.ts、ipcSecurity.ts、reimbursement/register.ts、excelImport.ts、syncEngine.ts；3份测试及文档。跨核心模块范围已在修改前说明，按本轮授权实施。
- 共用异步操作身份计数；初始化有其他操作未结束时拒绝启动，期间拒绝无关新操作，内部导入共用身份不死锁。完成和失败均释放。真正清空前事务内再查空表，发现晚到行即回退；没有改变只增不改、金额、表结构、同步登记、权限分类、配置、路径或版本。
- 实际初始化服务反例修复前失败；新增排斥其他写入、内部实际SQLite导入队列、失败释放、备份后晚到行不清除测试。155文件/1057测试、类型、构建通过；周期3文件/41测试通过。额外测试只增加边界，原准入和回滚断言保留。
- 未执行：生产初始化、两机/内网联测、外部第三方直接修改SQLite。这是应用入口保护，不宣称禁止任意外部进程直写工资库。手机接收服务不写三张工资表，不是初始化工资写入调用方。
- 四层回滚：撤销本项代码；生产数据未改，独占范围内失败仍走原初始化还原；配置未改；未发布，发布回退须新版本两机安装。暂停期间新操作会明确提示稍后重试，自动导入保留原件重试。安装包最终统一验证。

### 2026-10-16 用户批准剩余方案：首次同步未完成保护 R-GZ-20261013-27

- 快照44b465b / 2.6.51，目标干净；基线155文件/1057测试、类型、构建、周期41通过。用户批准仅允许恢复/续导及必要管理的方案。
- 调查并列明范围：工资和报账均经过assertIpcSecurity；后台导入走commitExcelImport；手机接收是独立进程，必须一并保护。计划/实际新增syncBusinessGuard.ts、ipcSecurity.ts、excelImport.ts、syncEngine.ts、mobileSyncServer.ts、sync-server.cjs共6业务文件，以及4份单测、两库harness与文档。
- 接收端基线未complete时阻止业务读写和生成，显式保留登录、授权、版本/工作流菜单、单位读取、备份/恢复、同步状态/续导/重建。重建保留未完成标志，半套数据不能反过来导出成基准。首次导入与同步采用独占操作，先等独立手机进程退出再写库，结束后恢复；手机HTTP仍可健康检查，但拒绝业务访问。未改变权限类别、schema、同步表登记、金额、路径、版本。
- 实际IPC反例修复前4失败；修复后覆盖工资、报账拒绝及恢复入口允许。真实本机HTTP测试覆盖503与恢复后原权限校验；进程替身验证等待exit和停止超时拒绝。158文件/1072测试、类型、构建通过；周期3文件/41通过。npm.cmd run test:unified-sync-capture通过，含实际两库后块失败、重启状态、续导、重建仍锁住及完整基线后解锁。
- 无生产库/真实双机/门户操作；手机真进程停启使用替身验证，实际HTTP使用隔离内存库。停止失败会取消同步；同步完成但手机重启失败保留服务错误和日志，不把已成功同步误报失败。
- 四层回滚：撤销本项代码；未改生产数据，运行中标记使用现有sync_local_state；配置无改动；未发布，回退须新版本两机同时安装。允许清单有意保守，未完成时普通查询也暂停，避免半套数据被当作正确结果使用。安装包最终统一验证。

### 2026-10-16 用户批准剩余方案：原机恢复同步 R-GZ-20261013-21

- 快照8eb0501 / 2.6.51，目标干净；基线类型、158文件/1072测试、构建、周期41及两库harness通过。用户不需要跨机恢复，已批准原机恢复沿用身份、真正分歧才冲突的方案。
- 调查：插入捕获器把同sync_uid恢复重置为base0/new1，而对端保留删除版本。计划/实际syncCapture.ts、operationLog.ts、appSettingsPolicy.ts，两份回归和文档。插回原身份时延续已有版本；新身份仍从1开始。删除快照记录原实例标记，本地标记放既有app_settings且不参与同步；另一实例或缺来源的旧批次拒绝自动恢复，避免按别机行号猜测。
- 两库反例先实际得到1冲突，修复后0冲突并恢复原金额，后续两端并发修改仍走既有冲突测试。实际工作表清空/恢复验证原机有效、异机与旧标记缺失拒绝；本地标记不在同步白名单。类型、158文件/1074测试、构建、周期3文件/41测试及test:unified-sync-capture通过。无schema、表分类、IPC、金额、路径、版本改动。
- 未做生产两机恢复。旧回收站批次缺来源不猜测，保留快照交维护核对；本项不承诺整库备份复制到另一实例后的来源鉴别，整库恢复遵循现有恢复与重建同步流程。记录恢复规则保留当前月限制及原行号被占用时的拒绝。
- 四层回滚：代码单项撤销；生产数据未改；配置新增的本地恢复来源键仅运行时生成，回退不删除已写标记；未发布，发布回退须新版本两机一起升级，不可混用新旧捕获规则。安装包最终统一验证。

### 2026-10-16 用户批准剩余方案：安全重建同步 R-GZ-20261013-20

- 快照ba1ed79 / 2.6.51，目标干净；基线类型、158文件/1074测试、构建、周期41及两库harness通过。用户批准备份后重建，不静默跳过错误记录。
- 调查：现有重建保留业务，但先清同步诊断且无强制备份。计划/实际syncEngine.ts、syncIdentity.ts、shared/sync/runtime.ts、UnifiedSyncDialog.vue、两库harness及文档。独占并暂停手机写入后先调用完整备份；失败不清关系，成功记录备份路径，再按现有流程重建。两端各自备份，选择完整一端重新建立首次同步；旧失败包另存，不再投入同步目录。
- 备份失败反例修复前未拒绝，修复后拒绝且变更日志数和配对不变；两库重建及后续首次同步通过。类型、158文件/1074测试、build、test:unified-sync-capture通过。完整备份调用使用替身验证失败边界，未在生产数据上执行重建或恢复；本项不改工资周期，周期检查沿用上一项41通过。
- 四层回滚：代码单项撤销；未修改生产数据，实际重建前完整备份保留业务及诊断，重建后禁止混入旧包；配置仅保留备份路径，不改固定目录；未发布，发布回退须新版本两机一起安装。无schema、表分类、IPC通道、金额、版本改动。安装包最终统一验证。

### 2026-10-16 用户批准剩余方案：未完成月结撤销 R-GZ-20261013-03
- 快照5e93aa4 / 2.6.51；基线类型、158文件1074测试、构建通过。计划/实际historySalary.ts、localSalarySnapshot.ts、monthlyPayrollRuns.ts、shared/types.ts、MonthlyPayrollPage.vue和实际周期测试。无schema、IPC通道、同步登记、路径、版本变化。
- 历史与本机恢复凭据同事务保存；凭据不在app_settings同步白名单。未完成且三表仍在当月、没有任何已归档记录、历史指纹与本机凭据一致时才允许撤销。当前工资不变，历史及报账快照留在操作记录，原归档保留；报表标为过期，重新核对生成后才可月结。恢复入口复用反月结IPC，独占并与导入队列串行。旧数据缺少来源凭据不猜测删除，交维护核对；明确替换此前不存在的删除历史提示。
- 反例先失败于缺月份推进快照；修复后覆盖修改工资再撤销、重新月结、缺凭据及历史被改拒绝。158文件1077测试、周期3文件44测试通过；首轮类型发现两处日志action不在既有联合类型中，改用已有cancel-archive后类型与构建通过。未执行生产撤销、两机/门户及安装；最终统一打包。
- 四层回滚：代码撤销本项；未操作生产数据，实际撤销保留历史快照和归档供核查，不自动把旧历史覆盖回当前工资；配置本地恢复凭据不随两端同步，不主动清除；发布回退须升新版本两机一致安装。旧无凭据记录仍需人工维护，不宣称所有存量都能自动恢复。

### 2026-10-16 用户批准剩余方案：授权缓存及续期 R-GZ-20261014-23/24
- 快照e6e9d66 / 2.6.51；基线类型、158文件1077测试、构建、周期44通过。计划/实际licenseService.ts、新增licenseCacheTrust测试、调整emergencyRestoreLicense的凭据替身；原单位一致/不一致断言未删改。
- 缓存使用Electron safeStorage（Windows用户系统保护）封装，拒绝旧明文、解密失败、产品/授权码/设备不匹配；在线7天宽限保留，离线结果不再靠缓存布尔值使用，而是重新验签原文件。系统保护不可用不写明文；本次已取得在线结果可在进程内使用。新缓存复核时间倒退。已可信的服务器停用先于离线文件，过期/损坏离线文件不再挡住有效在线缓存；应急恢复遵循同一选择逻辑并核对候选单位。
- 新测试修复前三失败；159文件1088测试、类型、build通过。覆盖假明文、设备/产品/授权码错误、过旧、伪装离线缓存、保护不可用、密文篡改、在线优先和真实RSA签名离线后服务器停用优先。系统加解密使用认证失败替身，未在真实生产授权上测试；未访问授权服务器，未修改授权文件。工资周期本项无改动，沿用44通过。
- -24关闭；-23只关闭直接编辑缓存的漏洞，仍保留部分修复：目前服务器地址及离线验签公钥来源仍可配置，没有完成服务端签名在线凭据与固定信任根方案，不能把系统缓存保护等同服务端数字签名，也不能声称抵挡同用户执行任意程序或整机控制者。此项需要授权中心配合，当前库无服务端实现。
- 四层回滚：代码单项撤销；生产数据未改；旧缓存不转换为可信新缓存，升级后须在线验证或有效签名离线文件，不能人工改valid恢复；未发布，发布回退须新版本两机一致安装。最终安装包验证公钥资源，真实在线/离线设备验收未执行。

### 2026-10-16 同月历史同步保护 R-GZ-20261013-16/17（部分修复）
- 快照065bb23 / 2.6.51，基线159文件1088测试、类型、build通过。计划/实际syncEngine.ts及新增syncHistoryMonthGuard测试，无协议、schema、IPC、表分类、版本改动。
- 实际SQLite反例先出现期间唯一键错误及“父冲突1、子应用1”的混入结果。当前在事务内写入前统一检查历史父子变更：同单位同月不同身份、版本冲突、本地封存被一体化覆盖、遗留历史逐行冲突均整包拒绝。旧历史冲突也禁止逐行采用对方。正常版本连续的更新仍允许。失败包和原月明细保留，提示先核对整月，确定完整基准后可用已加完整备份的重建首次同步。
- 160文件1092测试、类型、build及test:unified-sync-capture通过；新回归验证同月不同身份、并发父子、正常更新和本地封存保护。未执行生产两机合并。整月二选一尚未实现，不能把防混入保护算作冲突恢复全完成；需增加整月完整快照及双方统一身份的协议，覆盖跨包分块和删除，否则单包部分明细无法可靠代表整月。现有整个库重建只适用于已经确认完整基准的一端，不适用于两端各有应保留修改的情况。
- 四层回滚：代码单项撤销；生产数据未改，拒绝时整包回滚不留接收游标；配置无改动；未发布，发布回退仍需新版本两机一致安装。发现的信任根问题已记-23，不新增重复编号。-16/-17保持部分修复。

### 2026-10-16 不使用功能 R-GZ-20261013-23
用户明确不使用自定义字段，按决定关闭本次处理；没有实现字段同步，也没有删除旧字段或数据。以后若启用需先补双机字段兼容，不得把本条当作字段同步已修复。

### 2026-10-16 本轮批准方案处理与交付汇总
- 非门户12项均已逐项处理记录：8项已修复并验证（13-03、11、12、20、21、27；14-08、24），1项按用户不使用关闭（13-23），3项部分修复、不得关闭（13-16、17及14-23）。13-03旧无可靠留痕的存量失败记录仍需维护核对，不自动删除。
- 仍未完全关闭的3项：13-16/17需要整月快照、跨包分块及身份统一的冲突选择协议，现已防混入但尚不能在两端各有有效改动时安全二选一；14-23需授权中心签名在线凭据并收紧公钥/服务器信任根，本库只有客户端，不能以系统缓存加密冒充服务端签名。按用户指示记录后继续，未伪装成全部完成。门户9项继续等待内网。
- 从此前34项算：21项修复，1项按不用关闭，12项未全关闭（9门户+3部分修复）。本轮没有部署、访问内网、修改真实数据、配置、依赖或版本；2.6.51保持不变。
- 最终执行npm.cmd run typecheck、npm.cmd run test（160文件1092项）、npm.cmd run build、npm.cmd run test:unified-sync-capture均通过；月结本项执行npm.cmd run test:local-master-cycle（3文件44项）通过。未执行真实双机/门户/授权中心联调和安装验收。
- 安装验证按release-installer技能：build后执行`.\node_modules\.bin\electron-builder.cmd --win nsis --config.directories.output=release-audit-approved-verified --config.electronDist=node_modules/electron/dist`退出0。产物`app/release-audit-approved-verified/老九工资报账系统安装包-2.6.51.exe`，2026-10-16 01:06:40，118315842字节，SHA256 `9CBB47B1832F17C651CC3709F384E94D0C8BCDEE114D7E9AEEE347CB40B74850`，Authenticode NotSigned。包内公钥与源文件SHA256均为`5B6DD36A3B1E1D8701334F8F84B520D022FD498F9E1AF5381ED3365FD5000260`。此为验证包，未安装，正式发布仍须升新版本并两机一致，不能将同版本包直接覆盖现用程序。
- 业务代码提交至a290f07，所有110条业务说明状态同步；架构文档登记独占操作与不完整基线保护公共组件。工作区原有Claude导出和四个旧验证输出保留，本轮新增验证输出不提交。
- 四层回滚汇总：代码按各项独立提交回退；生产数据未改，未来运行的恢复/重建有各项保留规则，不能把源码回退当数据恢复；配置未直接改生产，旧明文授权缓存升级后需重新核验，本机恢复凭据不得复制为跨机授权；发布未执行，今后回退必须代码回退后升新版本并两机一致安装。各项详细证据及局限见上文，不隐瞒未完成项。

### 2026-10-16 用户确认后完成整月同步 R-GZ-20261013-16/17
- 授权：用户确认第1项整月规则、第2项按建议修复；第3项授权接受现状。本轮仅改整月同步及其展示，不继续扩大授权代码。快照codex/review-fixes-current / 562ed6e / 2.6.51；基线类型、160文件1092测试、build通过。初始已跟踪文件干净，仅Claude导出和五个既有验证目录未跟踪。
- 调查及计划/实际业务文件：syncEngine.ts、新增historyMonthSync.ts、shared/sync/protocol.ts、shared/sync/runtime.ts、UnifiedSyncDialog.vue共5个。调用方覆盖首次包导出/导入、常规基线/增量、冲突列表及处理、两端变更捕获。新增整月双库持久化测试，扩充真实同步harness；历史三表写入、月结业务规则、导入识别、IPC通道和权限、同步表分类、schema、路径、依赖、应用版本均未更改。跨核心同步范围按本轮已确认规则执行。
- 实现：保留现有数据库结构，sync_local_state存本机月份因果状态，sync_conflicts完整保留双方月档及自动/人工选择记录。历史逐行日志被留存作废，并冻结为完整月份载荷；其他表继续原有方式。月份与全部明细事务内替换，整数外键按本机重建，不复制另一机器行号作为关联依据。相同业务内容统一身份，本地封存优先于回补；其余冲突展示人数、可完整求和的实发合计及逐项差异后整月选择。缺少实发字段时不冒报部分合计。
- 因果版本确保旧包重传不复活删除、不推翻选择；已有包内容冻结，后来修改另发。不同决定并发时再次核对，不按电脑时间选择。冲突核对、选择及首次导出独占；选择时再次校验展示后的数据是否变化。首次基线携带完整月份状态，在最后分块事务内核验后才标完成。新协议3拒绝旧协议包，应用版本仍2.6.51仅供验证，正式发布必须两端一起升新版本。
- 验证：161文件1103测试通过（新增11例实际SQLite双库测试），类型与build通过；工资周期3文件44项通过；test:unified-sync-capture通过。实际加密ZIP流程新增双方独立建同月、本地封存冲突人工保留本机、回传收敛、本地封存优先于回补及其他月份保持。既有首次分块失败续传、外键映射、增量新增/更新/删除断言继续通过。旧原缺陷在上轮已有反例，本轮补完整收敛和失败回滚覆盖。首次全链路回归出现多发送一份已入基线历史（receivedChanges 2而非1），修正基线导出待发送状态后原断言通过，未放宽断言。测试建表曾使用SQLite不支持的ALTER ADD UNIQUE，改为新增列后建唯一索引；一次命令误在仓库根运行找不到package.json，随后在app执行正确命令。没有删除或跳过测试。
- 未执行真实生产两机、门户、真实业务数据修复、实际安装；没有认定存量已混入历史自动恢复。原件留存于同步冲突记录，不是另行生成全库备份文件；全库重建仍先做完整备份。超出既有包大小上限时安全失败，不截断月份。
- 四层回滚：代码可撤销本轮独立提交；生产数据未改，未来已采用的月份须依据留存原件及全量备份专项恢复，不能靠撤代码自动恢复数据；配置未改固定路径，新增本机月份状态不能随意手删，重建由既有备份流程管理；未发布，发布回退必须升新版本两端一致，若退回旧协议还需留存两端备份并从核定完整基准重建，不能混发新旧包。无schema迁移，不涉及结构不可逆；业务选择后的同步传播需按数据恢复流程处理。
- 文档同步：已知问题、架构核心组件、业务规则、110条业务说明状态同步。两项可关闭；授权14-23按用户接受现状关闭，不称信任根强化已修复。门户9项仍待内网。

### 2026-10-16 整月同步最终交付验证
- 代码提交2da156d；最终类型、161文件1103测试、build、真实两库同步harness退出0，工资周期3文件44测试通过。未做图形界面实际点击验收；冲突差异和合计由实际服务测试、界面编译覆盖。
- 按release-installer核验流程使用既有Electron发行文件，不升依赖。首次打包与构建收尾时间重叠，待所有检查退出0后重新执行`.\node_modules\.bin\electron-builder.cmd --win nsis --config.directories.output=release-audit-month-sync-verified --config.electronDist=node_modules/electron/dist`，第二次退出0，以第二次产物为准。包内dist及dist-electron共58个文件逐字节匹配最终构建。首次比对用正斜杠不符合Windows asar路径规则而报未找到文件，改用本机路径分隔后58个全部通过，非产物缺失。
- 验证安装包：`E:\工资报账\app\release-audit-month-sync-verified\老九工资报账系统安装包-2.6.51.exe`，2026-10-16 05:16:20，118320491字节，SHA256 `DC0E676A1607A3D097B143AD226EB49B8D7875F3C15D9372BFEC57D10CDB9403`，Authenticode NotSigned。源及包内公钥SHA256一致：`5B6DD36A3B1E1D8701334F8F84B520D022FD498F9E1AF5381ED3365FD5000260`。
- 仅验证，未安装到实例、未操作真实数据、未推送；应用版本2.6.51未改。正式使用需升新版本、两端共同升级至协议3；当前同版本验证包不直接覆盖现用程序。
- 本轮三项：13-16、13-17修复关闭，14-23按用户接受当前保护关闭。非门户12项为10项修复、2项按用户决定关闭；此前34项累计23项修复、2项按决定关闭，剩余9项门户待内网。110条业务说明已逐条核对状态一致。原有资料和验证目录保留，本轮新增验证目录未提交。

## B38 年度调整与五险核定分支复审（abbc4fc，2026-10-17）

### 审查结论与版本

- **结论：有问题需返工。** 本轮保留 2 条 P2 发现；P0 0 条、P1 0 条、P2 2 条、P3 0 条。两条均有固定源码及虚构输入/只读控制流证据，状态均为“待确认”。没有修改业务代码。
- **验证状态：部分验证。** 已完成源码、调用链、历史排重与纯内存验证；没有完成项目自动化测试、真实双库同步、Windows 桌面或安装验收，不能据此作生产放行结论。
- **仓库：** jameslcjq/gzbz。
- **分支：** codex/annual-assessment-04b5d71。
- **审查提交：** abbc4fcb0d515d56c2d611c2ae77ae113b768ac3。
- **对比基线：** 04b5d71f75350cec04b269abe98cbc44ac96de04。
- **应用版本：** app/package.json 为 2.6.51；本轮未变更版本、配置或依赖。
- **范围：** 基线至目标的 9 个提交、33 个变更文件（16 个源码、10 个测试、7 个文档），以及工资结果保存/重出、批次写入、IPC、统一同步、历史归档、备份恢复的关联路径。abbc4fc 本身仅为文档收尾，不能只检查它与父提交之间的两份文档。
- **快照：** 普通 git clone 因执行环境代理不可达失败，随后通过已连接的 GitHub 接口按完整 SHA 读取。635 个源代码、测试和规则文件逐个匹配原 blob SHA；112 个 tree 对象及原始 commit 对象均匹配。建立固定提交的稀疏审查副本，另 167 个未纳入的跟踪文件未展开。准备完成后的 git status --porcelain=v1 为空。该副本不代表用户 Windows 工作区；未检查或改动其未提交文件。
- **审查纪律：** 按 AGENTS.md、docs/review-rules.md、docs/maintenance-rules.md 及当前交付范围执行；审查过程仅向本文件追加结果，不提交、不推送、不安装依赖、不接触真实业务数据。

### 链路概览

| 入口 | 写入路径 | 关卡 | 出口 |
| --- | --- | --- | --- |
| 年度调整页面 → social-base:preview/export | 预览会话；唯一命名的年度申报文件、逐项核对表 | 源文件捕获字节、来源/目标指纹、完整批次选择、导出成功后才取得确认资格 | 核对表、独立确认按钮 |
| social-base:apply | 当期在职工资及合计；原有工资报表失效 | 主进程权限/授权、业务独占、编号/版本、当前期/封存、事务内复核、提交前文件校验 | 工资页面、月度报表、同步、历史封存 |
| 五险核定页面 → insurance-assessment:preview/export | 会话草案与核对文件 | 单位、文本证件、逐月个人金额、养老身份、医疗 5 元明确选择、历史完整性、既往办理确认 | 旧值/新值/差额/清零清单、可写门槛 |
| insurance-assessment:apply | 在职四项与合计；report_snapshot.insuranceFinalResults；既有操作审计；当期未归档报表失效 | 同一 SQLite 事务；源、工资、历史、最终结果及核对文件再次校验 | 本期补发文件、最终结果列表、同步 |
| 生成/重出月度报表 → overlay/refreshInsuranceBackpaySnapshot | 补发工资支出一负数；insuranceOutputAmounts；本机文件路径 | 执行期、scheduled 状态、非零支出一冲突、同人多行、旧输出金额匹配 | 文件导出、工资推送、查看和月结 |
| 执行/取消 → result-action | 最终状态、依据、审计；本机当期报表失效 | 当前未封存期、状态单向变化、取消检查成功/未知上传回执 | 后续核定判重、重出、同步 |
| 增量同步/采用对方 | 按 sync_uid 同步报表 JSON 与审计；文件路径留本机 | 首次同步完成关卡、冲突处理、三表指纹失效 | 接收端独立报表、查看/月结；新增依赖遗漏见 -02 |

### 业务规则对照

| 规则 | 本轮结论 | 证据与边界 |
| --- | --- | --- |
| 先预览、导出核对，再单独确认；客户端不得直接提交任意金额 | 遵守 | 年度及核定均以会话编号/版本取服务端计划，导出失败不能沿用可写资格 |
| 保留工资表与本地数据库两种模式；不隐式切换或初始化工资表 | 遵守 | 年度/核定应用有模式和非空工资检查；现存最终补扣的跨模式消费口径未另作缺陷推断 |
| 当前期统一解析，已封存历史只读 | 遵守 | 使用 readSocialBaseTargetSnapshot/resolveCurrentSalaryPeriod；历史补扣读历史，在当期保存最终结果 |
| 多批次集中扣款必须由用户明确指定目标，其他批次清零需可复核 | **部分违反，见 -01** | 有清零明细，但“未填写目标”可命中空批次行 |
| 四项个人额、养老二选一、医疗 5 元、逐月标准、缺项不按零 | 源码遵守 | V7 舍入口径为已批准规则；未在本轮运行真实 VBS/Excel 对照 |
| 临时人员只核对，不自动写正式工资或正式补发 | 遵守 | 预览明确阻断正式应用；不把临时人员能力限制报为缺陷 |
| 工资、合计、最终补扣、审计、本机报表失效同事务 | 源码遵守 | applyIntegratedPlan 的事务回调；完整 SQLite 回归本轮未能运行 |
| 重复安排应扣除已有未取消结果；历史依据变化必须阻断 | 源码遵守 | 按人/月/险种读取历史与最终明细；比较 historyDeducted；同一会话应用幂等 |
| 输出支出一负数，既有非零不覆盖，重出不重复叠加 | 已审实现符合正常重出路径 | 原输出金额先核对再移除，随后重算本期 scheduled 金额；生成及文件重出已有测试素材 |
| 已安排/已执行最终结果不得普通删除；新报账不能复制所有权 | 源码遵守 | 删除有事务内 assertInsuranceResultDeletable；新 run 不复制 ownership，读最终结果跨旧 run |
| 统一同步必须保留新业务字段，并让接收端旧结果保持正确有效性 | **保留字段遵守；有效性遗漏见 -02** | report_snapshot 和 operation_batches.meta_json 整列同步；失效判断只认识三表及本包收到的 run |
| 新 IPC 的权限和商业授权仍在主进程执行 | 遵守 | 核定导出/应用为 payroll.edit，状态变更为 payroll.manage，未标 licenseFree；年度 export/apply 同样受保护 |
| 输出不覆盖来源；备份/恢复保留业务结果 | 源码遵守 | 唯一输出路径；报表 JSON 整体保留；备份复制完整数据库；恢复标记阻断自动历史补扣/补发 |
| 正式来源优先保护 | 按已确认边界遵守 | 仅保护本期实际发生正常扣款更新者；等额核定没有独立来源标记，不宣称永久台账能力 |

### R-GZ-20261017-01：未填写目标批次时，核定会自动选中工资批次编码为空的行

- **类型：** 缺陷。
- **模块：** 五险核定的多批次目标选择。
- **位置：** app/src/main/services/insuranceAssessment.ts:91–103；app/src/renderer/src/components/InsuranceAssessmentPanel.vue:6、59；app/src/main/services/worksheetRecords.ts:543–554。
- **触发条件：** 同一人当前工资有两行，其中一行工资批次编码为 NULL/空字符串，另一行为正常的 001 等编码；核定页面未填写目标批次，其他核定材料及字段完整。
- **影响：** 系统把“尚未指定目标”解释成“选中空批次”，允许将正常批次四项清零并把扣款移到空批次。人均合计可以仍然正确，但分批工资扣款归属发生变化。核对表会显示变更，不能描述为无提示写错或已经错发工资。
- **证据：** 多行时通过 String(row.values['工资批次编码'] ?? '') === copy.batchCode 找目标。页面默认 batchCode 为 ''，因此恰有一条空码行时 chosen 存在且同码数量为 1，不产生阻断；随后按选中行保留核定额、其他行清零构造 changes。通用记录维护仅把空字符串规整为 NULL，未要求批次编码必填，故该数据状态可由现有维护入口形成。
- **已排除的反证：** 后端没有区分“未选择”与“明确选择无批次”；页面独立确认不会补做批次选择。年度另一处把无批次显示为“(无批次)”，未找到空输入默选空批次的业务规则。既有 R-GZ-20261014-20 修的是原选择失效，不能覆盖本条的未选择命中空码。预览/核对表确实展示清零，故优先级保持 P2。
- **把握程度：** 确定。已运行固定源码的预览与导出门槛，验证计划被放行；没有执行数据库更新。
- **建议优先级：** P2。有明确人工确认和规避方法，但当前目标选择关卡允许把未选择状态当作真实业务选择。
- **如何证明：** 用虚构同一人两行：001 批次养老 80 元、空批次养老 0 元；完整四项核定中养老 100 元，batchCode=''。本轮实际返回 blockers=[]、导出后 canApply=true，预览计划为 001 的 80→0、空批次的 0→100。正式回归应验证未选目标时必须阻断，并验证明确选择 001 后仍能正确集中扣款。执行本轮证明时，源码经 Node 内存去类型，解析、文件和数据库边界为虚构替身，不是实际 Excel/SQLite 全链路测试。
- **修复方向：** 区分未选择与明确选择无批次记录；多行时必须得到明确且唯一的目标选择，普通空值不得自动承担选择语义。
- **状态：** 待确认。
- **审查版本：** codex/annual-assessment-04b5d71 / abbc4fcb0d515d56c2d611c2ae77ae113b768ac3。

### R-GZ-20261017-02：同步补扣最终状态后，接收端独立同月报表未失效，旧补发仍可查看和月结

- **类型：** 缺陷。
- **模块：** 最终补扣结果与统一同步、报表有效性、月结。
- **位置：** app/src/main/services/insuranceAssessment.ts:183–185、214–215；app/src/main/services/sync/syncSalaryInvalidation.ts:49–51、84–119；app/src/main/services/monthly-payroll/monthlyPayrollRuns.ts:483–510、559–578、994–1000、1024–1025；app/src/renderer/src/integration/monthlyRunLifecycle.ts:9–10、29。
- **触发条件：** 两机已完成首次同步，只有 A 办理核定。A 安排一笔 80 元历史补扣并同步给 B；B 独立生成本月完整报表 R_B，含 -80 元补发文件，但该 run 尚未回传 A。A 在尚未执行且无成功/未知上传回执时取消补扣，然后将取消状态增量同步到 B；期间三张工资表保持不变。B 不先重生成或推送，直接查看/月结 R_B。
- **影响：** B 的旧 R_B 仍显示有效，已取消的 -80 元仍在其原快照和原补发文件中，正常月结入口可以把旧文件作为本月结果归档并推进期间。新增补扣而非取消时有对称的旧输出遗漏风险。最终记录本身仍在，不能宣称数据已被删除，也不能宣称实际发生重复扣款。
- **证据：** A 只把自己数据库中已知的本月 run 标过期，不能更新尚未收到的独立 R_B。接收端 collector 只收集三表变动期间和本包收到的 run；R_B 既未被工资变动触及，也不在 incomingRuns 中，于 :109 被跳过。三表指纹本身没有包含新增的最终补扣依赖。查看历史直接读取原 reportSnapshot；月结选择未过期 run 后只校验三表期间，随后进入历史封存和旧文件归档，没有读取当前最终补扣集合。
- **已排除的反证：** 首次同步锁不适用，因本例已经完成首次同步；R_A 与 R_B 是不同 sync_uid，不天然构成行冲突。正常推送有有效防护：shouldEnsureImportFiles 实际为 hasReportSnapshot || !hasAllRequiredPaths，有快照时始终刷新，不能报告“路径齐全就跳过”或“正常推送必然重复扣款”。但查看及 archiveRunInteractive 没有经过该刷新入口。用户接受的是离线双机同时安排没有全局排他，本例仅 A 安排、B 接收，属于新的依赖失效遗漏。修复也不应恢复用户明确取消的普通月结验收按钮。
- **把握程度：** 确定（源码及只读控制流验证）。完整双库增量传输和实际月结未运行；不把控制流验证表述为已实测写入归档。
- **建议优先级：** P2。可以先重新生成当前月报表规避，但接收端会把旧业务结果错误认定为可继续处理。
- **如何证明：** 本轮运行实际 SyncSalaryPeriodCollector，虚构只有 noteRun(A-owner)、B 独立同月有效 run 的输入，得到 staleIds=[]、指纹读取 0 次。独立交叉运行实际 assertMonthlyPayrollRunPushable 返回 ok:true；运行月结控制流可选中 B 旧 run，并在 saveAutomaticMonthCloseHistory 之前由只读哨兵停止。维护者应增加真实临时双库回归，覆盖新增和取消两种增量，断言接收端旧报表不能继续被选为有效月结结果，同时保留正常推送刷新成功的路径。
- **修复方向：** 将最终补扣内容和状态纳入报表依赖有效性；增量接收/采用对方后对受影响独立报表失效或做等价校验。需要识别已按最新最终结果生成的报表，不能简单把同月所有来件一刀切标过期。
- **状态：** 待确认。
- **审查版本：** codex/annual-assessment-04b5d71 / abbc4fcb0d515d56c2d611c2ae77ae113b768ac3。

### 历史排重与已排除疑点

- 已核对本文件历史正文、末尾验收记录及 docs/known-issues.md，不以早期条目中的“暂缓”推翻后续已修复/用户关闭状态。相关历史包括 20261013-08、20261014-04/-11/-15/-20/-21、20261015-05，以及 20261017-INSURANCE。
- 不重复报告已接受的离线双机同时安排限制、恢复标记后人工核查、临时人员只核对、无独立核定台账/通用冲正、等额核定不留下独立来源标记、授权信任根接受现状。
- 正式来源标记使用的 operation_batches 本身参与同步，meta_json 里的单位键和人员身份不依赖机器整数行号；未发现“同步必然丢正式保护”的问题。
- report_snapshot 为整体 JSON 字段参与同步；列策略仅排除本机路径等信息，不会直接过滤 insuranceFinalResults。归档快照通过对象展开保留扩展字段。备份/恢复保留整个数据库，恢复标记另有自动补发保护。
- “仅社保生成后重出误加工资”候选已撤销：页面和后台 normalizeMonthlyPayrollInput 均把范围归一为 salary-social 或 salary；直接传 social 也不能生成原假设的新记录。纯内存运行实际归一函数确认有社保→salary-social、无社保→salary。未把不可达分支报为缺陷。
- 核定表应用后仍保留生成时“尚未写入”的文字、成功回执只在会话返回，是交付说明已明确的边界，不算新增缺陷。

### 测试覆盖与实际执行

**已执行的检查：**

1. GitHub 固定 SHA 文件读取、分支定位、基线 compare：9 个提交、33 个变更文件。
2. 固定快照 SHA 校验；git branch --show-current、git rev-parse HEAD、git status --porcelain=v1。
3. rg / nl -ba / sed / cat 对规则、历史记录、变更实现及全局调用方的只读检查。
4. 协同审查中的 Node 24 纯内存源码验证：
   - 核定空批次目标：blockers=[]、canApply=true，001:80→0、空码:0→100。
   - 同步 collector：未把 B 独立报表加入失效集合。
   - 推送可用性与月结控制流：旧有效标记仍放行；到历史写入前停止。
   - processScope 归一：排除不可达 social 分支。
   所有这些验证使用虚构依赖和内存替身，未创建测试文件、实际业务文件或数据库。
5. 在 app 目录尝试 npm run typecheck：命令进入 vue-tsc --noEmit 后报 vue-tsc: not found，未建立类型检查基线。
6. 在 app 目录尝试 npm run test -- --run tests/unit/insuranceAssessmentRules.test.ts tests/unit/insuranceAssessmentWorkflow.test.ts tests/unit/annualAdjustmentWorkflowCharacterization.test.ts tests/unit/monthlyPayrollImportFileRebuild.test.ts tests/unit/syncSalaryInvalidation.test.ts：命令进入 vitest 后报 vitest: not found，测试未启动，不能计为用例失败或通过。
7. 写入本节后复核 git diff --check 与状态，确认仅本审查文件有新增内容。

**已审阅而未运行的测试：** 年度服务编排/挂载、五险 Rules/ReadOnly/Workflow/Mounted、IPC 写权限、月度输出重建与生命周期、同步报表失效。既有测试对事务、幂等、来源变化、纯负补扣行、删除保护已有覆盖，但没有覆盖本轮两个复合场景。

**未执行及原因：**

- Vitest 全量/专项、vue-tsc、本地主本周期、统一同步 harness：快照没有项目依赖；依审查规则未安装或升级依赖。交付文档报告的历史通过数量不是本轮实测数量。
- Windows Excel COM、真实 VBS 对照、实际 XLS 输出内容、完整 Vue/Electron 桌面、双机实际增量/归档：本轮没有对应可运行环境与批准的业务样本；未将替身验证视为集成验收。
- build、dist、安装、发布、真实同步、上传、真实数据库/备份读取或数据修复：审查职责禁止这些有副作用的操作，本轮没有执行。
- 基线中未改变的发票、差旅、门户等业务未重做首轮全仓审查；本次结论限于本分支改造及上述关联路径。没有新增范围外发现。

### 交接与四层影响

- **最需要关注：** 先证明并修正 -01 的选择语义；再以临时双库回归证明并修正 -02 的接收端依赖失效。没有第三条达到新增报告门槛的问题。
- **测试缺口：** “目标为空且存在唯一空码工资行”的预览/应用关卡；“一端仅改变历史补扣、另一端有独立同月报表”的增量同步→查看/月结。修复应验证外部行为，并保留本轮找到的反证覆盖。
- **代码：** 未改业务代码/测试，未提交；仅追加本审查文档。需要撤销本轮报告时仅移除本节。
- **数据：** 未读取或修改真实业务数据，未实际写数据库或归档文件；不需要生产数据回滚，亦未判断用户数据已经受到影响。
- **配置：** 未改应用配置、依赖、版本或同步协议；不存在配置回滚。
- **发布：** 未打包、安装、部署或推送；不存在本轮发布回滚。本结论不替代维护流程的后续调查、必要确认和验收。

## B39 gzbz 全业务顺链审查（abbc4fc，2026-10-17）

### 审查结论、范围与版本

- **结论：有问题需返工。** 按用户追加的“检查 gzbz 的所有业务，顺着业务线检查”扩大为现存业务入口的全链路审查，不再只看 B38 的年度调整分支差异。
- **新增编号发现：9 条。** P0 0 条、P1 2 条、P2 6 条、P3 1 条；把握程度均为“确定”，但确定性限定为已阅读的固定源码及下述虚构输入验证，不等于真实环境集成验收。其中统计钻取、资产日期解析是历史无编号线索在本次补齐证据后正式记录。
- **历史问题续记：7 个原编号。** R-GZ-20261013-09、13-15、13-22、13-43、14-26、14-44、15-13 有修复未覆盖的路径。本轮沿用原编号补证据，不重新计入 9 条新增，也不自行改写维护者之前的状态结论。残留路径状态为“待确认”。
- **B38 的两条 P2 继续保留：** R-GZ-20261017-01 的未选目标命中空批次，以及 -02 的接收端独立报表未失效；本轮没有重复编号。
- **仓库 / 分支：** jameslcjq/gzbz / codex/annual-assessment-04b5d71。
- **固定审查提交：** abbc4fcb0d515d56c2d611c2ae77ae113b768ac3；app/package.json 版本 2.6.51。全业务范围是此提交的当前实现，不能把所有问题都归因于该提交引入。
- **快照与工作区：** 开始扩大范围时再次通过 GitHub 核对分支指向，并在本地核对 HEAD。沿用 B38 的固定 SHA 稀疏副本，补取 travel-web、手机采集服务/小程序、辅助程序及业务文档等 79 个文件，共展开 714 个跟踪文件。未展开的 88 个文件以及构建安装产物不等于已审。扩大范围前仅 docs/review-findings.md 有本会话 B38 的 122 行追加，没有混入其他业务修改；据此继续本次已授权的只读审查。
- **适用规则：** AGENTS.md、docs/review-rules.md、docs/maintenance-rules.md、docs/business-rules.md、docs/import-classification.md、docs/architecture.md，以及已确认的年度核定、临聘、历史整月同步交付边界。已核对 docs/known-issues.md、本文件历史和末尾验收记录、110 条问题业务说明。
- **验证状态：部分验证。** 完成现存业务入口的静态调用链追踪、关键疑点的实际源码纯内存验证与现有测试阅读；未完成全量项目测试、真实双库/双机、Windows Excel COM、Electron 页面、内网门户或安装验收。

### 发现索引

| 编号 | 优先级 | 业务问题 | 直接影响 |
| --- | --- | --- | --- |
| R-GZ-20261017-03 | P1 | 差旅公共学校接口返回授权密钥 | 无登录的扫码访问者可取得该学校的中转授权凭据 |
| R-GZ-20261017-04 | P1 | 工资生成期间修改工资，旧快照仍保存为有效报表 | 报表/回传素材可保留旧金额，而首次月结历史保存新金额 |
| R-GZ-20261017-05 | P2 | 人事同步的确认没有绑定已展示的差异值 | 确认旧预览可覆盖预览之后更新的人事值 |
| R-GZ-20261017-06 | P2 | 工资自动导入忽略个别行的无效期间 | 文件被放行后新增无效期间行，后续工资处理被阻断 |
| R-GZ-20261017-07 | P2 | 临聘核对仍读取已停用的在职个税列 | 正常预处理后在职个税核对值可显示为 0 |
| R-GZ-20261017-08 | P2 | 职称统计和点击钻取使用不同人群 | 同一个统计格显示 1 人，明细却列 2 人 |
| R-GZ-20261017-09 | P2 | 差旅保存丢弃手填住宿晚数 | 保存及打印改用天数减一，费用合计未因此改变 |
| R-GZ-20261017-10 | P2 | 资产核验生成脚本错误解析普通日期 | 应核验的已报销资产被过滤，错误显示无需核验 |
| R-GZ-20261017-11 | P3 | 同父 UID、不同子 UID 的整月历史同步不收敛 | 内容不变仍逐轮产生整月回传包 |

### 链路概览：入口 → 写入 → 关卡 → 出口

以下是现存业务链的覆盖清单。表内“已读保护”表示源码与调用方已核对，不代表所有异常分支均已实际执行。

| 业务线与入口 | 写入路径 | 已读保护 | 读取及输出出口 |
| --- | --- | --- | --- |
| 固定目录监控、人工工作簿导入 | excelImportWatcher → 内容分类/工作表推断 → excelImport → 工作表及导入日志，移动已处理文件 | 稳定文件检测；工资、个税、社保按内容识别；发票登记工作簿让位；工资非空只增不改；身份证×批次去重；未来月等待月结 | 工资三表、月报来源、处理摘要；个别行期间遗漏见 -06 |
| 一体化工资初始化 | 工资页/门户页 → worksheetDataIpc → integratedSalaryInitialization → 暂存、备份、既有导入 | 全程独占；三表全空及无有效未月结报账；文件类型和内容预览；清空前事务内复查；失败恢复 | 三表当前数据、备份位置及各表行数；未绕过通用导入 |
| 工资表维护、增删清空 | worksheetRecords → 三表、操作批次、行快照及已有月报失效 | 主进程权限；事务；金额重算；清空独立留痕；行身份按证件与批次 | 预处理、报表、打印、历史、同步；已有记录失效保护不覆盖在途新结果，见 -04 |
| 月工资两种数据源 | MonthlyPayrollPage → preprocess/generate → 源文件版本、三表税/社保及 run snapshot | 工资表模式默认且长期保留；当前月、三表期间、重复证件、税款所属期；显式零值保留 | 工资/保险汇总、复核、报账材料；生成提交一致性见 -04 |
| 工资表模式回写、来源版本选择 | 差异预览 → 固定回传范围 → 原始备份及工资源回写；登记来源 hash/副本 | 人工身份确认；手工版本选择优先；历史副本校验 hash；后续源版本改变标旧结果失效 | 再生成、回传文件重出、原始来源追溯 |
| 在职变动、退休房补与补发推送 | 快照与上月封存比较 → 各类别/批次文件 → 推送准备及回执账本 | 缺基准或身份不唯一提醒；清零保留数值 0；成功/未知补发不重试；永久账本；恢复标记转人工 | 一体化导入素材、推送记录；正常重出会刷新五险最终结果，但不会重查全部工资金额 |
| 查看、打印、月结 | 固定 run 查看；按期间选择工资打印来源；月结保存三表历史→归档文件→推进下月 | 最新有效完整结果、社保材料及三表期间；已有封存历史重跑指纹；文件移动补偿与导入队列 | 历史工资、归档文件、下月三表；首次月结未比较在途生成指纹，见 -04 |
| 反月结、未完成月结恢复 | 撤销入口 → 本机 receipt/快照 → 文件恢复和数据库回退 | 独占且与导入串行；下月有新增/删除/修改即拒绝；来源凭据和历史指纹；提交前保留归档副本 | 恢复前期三表与文件；未发现本轮可新增编号的确定问题 |
| 历史补缺、重同步、文件导入、封存 | 门户/文件 → historySalary.savePeriod → 月份与明细 | 本地来源不可被回补覆盖；sealed 只读；分页完整性；局部类别替换 | 历史查询、打印、变动比较、退休基数、绩效；跨来源类别 ID 残留续记 13-15 |
| 绩效工资 | 两个历史月份 → 事业类别 001 批次 → 差额计算与人员去向识别 | 资格筛选；当前人事仅判断后月缺失者去向；部门序号保留 | 唯一输出文件；岗位变化和月份顺序旧口径线索未新增为缺陷 |
| 临聘工资、参保与申报核对 | 监控根目录文件 → 预览/重新解析确认 → 整月版本与明细 → reconciliation JSON | 证件重复/在职重叠阻断；参保未知位保留；旧版本留存；人数/分类/金额分步核对 | 临聘列表、拆分观察值和申报核对；税读取见 -07；只展示的阶段边界不报为缺陷 |
| 人事主表及来源同步 | 三个人事同步预览/确认 → 人事信息及相关来源表 | 身份对应、非空字段及人员状态推导；写入事务 | 工资人员识别、统计、乡镇及年度字段；确认值未绑定见 -05 |
| 人事一致性审计 | ConsistencyAuditPage → 两端差异快照 → consistencyAudit 批量确认 | BEGIN IMMEDIATE 后整批验证两端身份、原值和更新时间，再写；失败整体回滚 | 审计重读；此入口已修好的保护不等于三个人事同步入口也受保护 |
| 教师子表和职级简历导入 | excelImport → 学历/资格/任教/经历抽取；rankResumeImport 规范化后通用入库 | 身份与自然键；仅非空补写；已有身份证保留；重名不擅自匹配 | 人事来源和统计；主表与子表分事务、子表失败只记日志是本轮未作确定缺陷的完成状态边界 |
| 调资简表、退休房补、乡镇核对 | 选择源文件/标准 → 差异 → 本地留痕写入或工资表模式输出清单 | 001 批次；清零/降低默认不选；房补取上年 12 月及基本养老金；乡镇其他补贴占用跳过；候选键绑定金额/期间/模式 | 三表、核算明细、变动回传；通用撤销批次身份残留续记 13-09 |
| 乡镇年度递增 | 启动/导入 → 执行年份、工作年限和标准更新 | 执行年份防重复；按不超过本人工龄的最高档；缺档提醒 | 乡镇表及差异核对；未将无活动调用的旧包装函数当成现存入口 |
| 人员转退休及撤销 | 在职多批转退休 → 行快照/稳定退休 UID；独立撤销入口 | 既有退休 UID 定位与源批次 UID 防重复仍有效 | 三表及人事状态；恢复失败继续删退休、跨月旧快照恢复续记 13-22/13-43 |
| 年度收入、个税、社保基数与公积金申报 | AnnualAdjustmentPage/IPC → 当前工资源/文件源 → 唯一申报文件；独立确认写入 | 收入字段必选且存在；实际公积金 0 不被公式替换；当前 A 流程账号齐全才出住房申报；输出可读校验、源/目标指纹 | .xls 申报、核对表、当期工资；沿用 B38 对年度/五险服务的完整检查 |
| 五险核定与最终补扣 | 预览→导出核对→确认→最终结果执行/取消 | 单位、文本证件、逐月标准、养老身份、医疗 5 元；事务内再校验、幂等、删除保护、已回执取消保护 | 本期负补发、最终结果、同步；B38 -01/-02 保留，不重复计数 |
| 人事统计、钻取及自定义透视 | statReports/pivot → 当前人事与关联字段 → 汇总、明细、导出 | 已审字段/查询构造、学历职级归一、过滤与导出；透视维度别名修复仍在 | 统计表、钻取表、Excel；职称互斥人群遗漏见 -08 |
| 发票录入、文件/OCR/工作簿导入、查重 | 报账模块 → invoice、附件、识别结果、批次待办 | 独立文件路径约束；身份/金额及重复提醒；主进程策略；附件重传先落新文件的既有修复 | 发票列表、附件预览、可报余额；删除入口的文件/记录顺序残留续记 14-44 |
| 分期报账、统一批次、撤销与归档 | 发票/差旅来源 → 分期明细及 reimbursement_source_item → 批次/付款材料 | 来源唯一关系、余额、活动分期拒删、取消记录保留；后端清单与批次来源交叉读取 | 待报/已报列表、批次导出、归档与回查；未将来源状态快照误判成普遍陈旧 |
| 差旅扫码、后台登记及桌面接收 | travel-web 公共/登录路由 → schools/applications/lines → 桌面本地副本 | 学校资格；登录角色/学校范围；服务端金额重算；公开提交限流；桌面来源唯一关系 | 打印单、差旅报账、批次；公开授权码见 -03，住宿晚数见 -09 |
| 手机票据采集、小程序及服务 | 上传/扫码 → 云端记录/文件 → 桌面拉取落地→ACK | 学校作用域、token、内容校验/摘要、下载落地和去重路径已读 | 桌面待报票据与归档；ACK 旧事项 15-07 继续待指定环境验证 |
| 一体化凭证、直接支付和账务检查 | 仅门户模块启动可选自动化 → 读取/提交脚本及回执 → 结果展示 | 门户依赖边界、科目映射只用于输出、失败回执/读取异常路径 | 回传素材、凭证/支付结果、固定资产年累计检查；日期缺陷见 -10，其他旧门户项不宣称已验收 |
| 首次/增量同步、冲突与历史整月 | syncEngine → schema/版本/表策略→同步包→本机 UID/外键映射；historyMonthSync 整月处理 | 未分类表阻断；精确版本/结构；基线完成门槛；冻结载荷、因果版本、封存优先、冲突整月选取及旧包保护 | 两机业务数据/冲突列表；同父不同子身份不收敛见 -11，撤销文本关系残留见 13-09 |
| 自动同步与后台任务 | 启动/定时/介质恢复 → autoSync.tick → runUnifiedSync；导入/年度任务 | 配对、基线、介质、忙状态；导入/乡镇已有许可修复 | 收包/冲突通知；自动同步许可关卡残留续记 14-26 |
| 单位、实例、权限、许可 | Settings/IPC → 单位设置、本机凭据/路径、登录会话与业务策略 | 主进程策略默认校验、机器本地字段排除同步、单位锁、许可缓存与恢复绑定 | 各业务归属和可用入口；临聘/历史单独留存未进入单位锁见 15-13 |
| 全量备份、恢复、回收站及辅助程序 | backup/restore、独立回收站入口、mobile worker 停机配合 | 文件范围清单、恢复前备份、独占/占用保护、本机许可不随包恢复；普通回收站原机与期间保护 | 完整数据恢复、同步重建及恢复标记；未执行真实备份恢复、驱动/打印机/辅助程序联测 |

### 业务规则逐项对照

| 适用规则 | 结论 | 依据与边界 |
| --- | --- | --- |
| 保留现有流程、功能冻结；不把未调用的旧代码算活动功能 | 遵守本轮审查边界 | 未新增功能、修复、入口；预算、邮件附件和旧年度助手按实际活动引用排除 |
| 工资表模式默认，integrated 与 salary-workbook 长期并存，模式随结果保存 | 已审路径遵守 | 月工资、调资、乡镇、年度源选择及输出均追踪；不以不可达 social-only 分支造问题 |
| 固定实例导入根目录；按内容识别；报账发票工作簿让位 | 已审路径遵守 | 工资监控、worksheetInference、报账导入边界及现有分类测试已读 |
| 三表空表全量、非空只增不改；整批替换必须独立清空留痕 | 已审路径遵守 | insertRowsAsBatch 过滤只增；初始化空表和事务内复查；计数失败保守处理 |
| 工资自动导入必须属于单一有效业务期；下月文件等待月结 | **部分违反，-06** | 已有效识别的期间范围与下月等待符合规则，但无效行未进入期间集合后仍沿入库路径流动 |
| 工资三表只持当前期；历史更正不能恢复旧期行进入当前表 | **独立撤销入口违反，13-43 续记** | 通用当前期/封存和普通回收站保护仍在；退休撤销绕过对应期间关卡 |
| 人事看最新，工资看期间；历史流程不写回人事金额 | 取数方向遵守；确认一致性 **违反 -05** | 未发现旧薪资→HR 死代码复活；三个人事同步确认未绑定展示后的变化 |
| 关键修改后旧报表失效，金额依据可追溯 | **部分违反，-04；B38 -02** | 对已存在 run 的失效正确；在途新 run、接收端独立 run 的新增依赖覆盖不足 |
| 月结按历史→归档文件→下月推进；不增加普通验收按钮 | 既有顺序遵守 | 本轮问题是结果一致性，修复方向不改变用户已确认的月结流程 |
| 已有封存月重跑不得覆盖，反月结不得覆盖下月新改动 | 已审路径遵守 | localSalarySnapshot 指纹及反月结快照/receipt 保护；未运行真实文件故障恢复 |
| 封存只读、本地历史不得被回补覆盖、同月同类别历史应一致 | 前两项遵守；类别替换 **13-15 续记** | 门户内部类型与文件合成类型未归一，未封存同类别跨来源仍可并存 |
| 退休房补只取上年 12 月与最新有效基本养老金；清零/降低逐条确认 | 已审路径遵守 | 缺基数/重复人员交人工；当前值不作递增基数；写前重新构造候选 |
| 调资简表仅四项/001；编号先匹配，清零/降低不默认选；工资表模式仅清单 | 已审路径遵守 | 人工指定/编号/唯一姓名；人事编号仅补空；追溯补发不自动算 |
| 乡镇其他一=新标准+边远标准；占用跳过；年度不重复递增 | 已审路径遵守 | shared 核对规则、执行年份、当前候选键及模式分支 |
| 普通调资撤销及退休撤销必须使用可靠身份、不可半完成 | **部分违反，13-09/13-22 续记** | 人员 sync_uid 守卫已修；批次 target_name 和退休原 id 恢复仍有残留 |
| 当前税款列、跨批汇总及临聘核对应同口径 | 主工资已审路径遵守；下游 **违反 -07** | 临聘汇总仍读取停用税列；不扩大成主工资少扣税 |
| 年度申报先预览/核对再确认；源/目标/文件再次校验；账号和零值保真 | 已审路径遵守 | B38 会话/导出门槛；独立个税明确零；当前 A 住房账号不全不出申报 |
| 五险目标批次必须明确、历史和最终状态参与防重/失效 | **B38 -01/-02 保留** | 两条已另行详细记录；临聘只核对、离线单办理端限制按用户已接受边界 |
| 统计总数与该格钻取明细是同一人群 | **违反，-08** | 汇总排除已归前类人员，钻取过滤没有同等排除 |
| 发票、分期、批次与附件操作保持一致；已有报账记录不得普通删除 | 删除记录保护遵守；附件 **14-44 续记** | 拒删记录之前前端已移动文件；原重传修复不覆盖删除入口 |
| 资产按已结束月份年累计检查，科目只在输出映射，当前月时间差正常 | 映射及口径已读；实际核验 **违反 -10** | 普通日期解析为 0，正确业务数据被过滤；不新增资产台账、不把当月未入账报错 |
| 差旅明细应保留明确手填住宿晚数，包括 0 | **违反，-09** | public-form 明确提交，server.normalizeLine 丢字段后再按天数推算 |
| 公共响应不得暴露业务鉴权凭据；写操作许可在主进程 | **违反 -03；后台 14-26 续记** | 公共学校全行展开；自动同步绕过已在 IPC/其他后台入口执行的商业许可 |
| 正式业务数据已存在时单位身份应锁定 | **部分违反，15-13 续记** | 工资 run 和报账 8 表已覆盖；独立历史/临聘表仍遗漏 |
| 业务表默认同步；字段不静默漏；机器整数外键通过 UID 映射 | 已审表/列策略遵守；文本内批次关系 **13-09 续记** | 声明 FK 映射不等于 target_name 中的整数文本也被映射；本机凭据/路径保持本地 |
| 同月历史整月选择、相同内容归并、封存优先、旧包不复活 | 内容和选择保护已读；身份收敛 **违反 -11** | 原 13-16/17 主要修复仍有效；新协议同父 UID 情形未统一明细身份 |
| 自动同步遇忙跳过；配对/首次同步/介质不足不跑 | 已审路径遵守 | 此忙状态不会替代所有普通编辑的业务独占，不能作为 -04 的反证 |
| 全量备份范围完整，恢复前留底，本机许可/登录缓存不随包覆盖 | 已审实现遵守，实际恢复无法确认 | 静态追踪及既有测试阅读；没有读取真实备份或执行恢复 |
| 门户自动化可选、版本单调且两机同版本、构建不改变表结构 | 已审架构符合边界；运行验收无法确认 | 没有构建安装或双机实测；保留 9 项旧环境相关事项，不宣称已关闭 |

### R-GZ-20261017-03：差旅公共学校接口直接返回用于中转鉴权的授权密钥

- **类型：** 缺陷。
- **模块：** 差旅公共扫码登记、学校信息与授权中转。
- **位置：** travel-web/server.js:674–675、696–701、970–982、1574–1582、1646；app/src/main/services/travel-reimbursement/travelReimbursementService.ts:22–45、62–69；travel-web/README.md:91–119。
- **触发条件：** 学校由授权中心同步，school 行保存了 auth_license_key；学校符合公开登记资格。持有该校公共二维码/slug 的访问者请求 GET /api/public/schools/:slug，无需登录或提交 Authorization。
- **影响：** 响应携带完整授权密钥。客户端明确将该密钥作为 X-License-Key 及 license_key 参数交给授权中心，用于本校差旅中转；它不应出现在公共表单初始化数据中。没有验证攻击者能够据此激活新设备或取回更多数据，不扩张为已成功接管。
- **证据：** getSchoolBySlug 使用 SELECT *；schoolPublicPayload 展开整个 school；公共路由在 requireUser 之前直接返回该对象。syncAuthorizedSchools 将授权中心 item.license_key 原值保存为 auth_license_key。公共表单正常加载就使用此接口。
- **已排除的反证：** 学校 enabled/授权状态检查只判断是否可登记，不鉴别请求人；travel-web 内部集成共享令牌保护的是另一条中心请求路由，不会过滤公共响应。未找到将授权码公开的业务决定。授权中心实现不在本仓库，故不推断其额外鉴权一定可绕过。
- **把握程度：** 确定。两次独立运行实际公共 handler 与响应构造链；数据库、HTTP response 为内存替身。
- **建议优先级：** P1。普通公开入口确定泄露业务鉴权凭据，需优先处理；没有证据上调为全面账户接管。
- **如何证明：** 虚构学校配置有效资格及虚构授权码，不给 Cookie/Authorization，调用实际 handleApi；本轮得到 HTTP 200、success=true、返回 auth_license_key 与虚构输入完全相同。未启动监听、未发网络请求、未读取真实密钥。回归应断言公共响应只包含登记必需字段，并确保真实所需的学校名/表单配置仍可用。
- **修复方向：** 使用明确的公共字段白名单，不把持久化学校对象直接暴露；若部署环境曾返回该字段，按维护流程核查受影响凭据的更换范围。
- **状态：** 待确认。
- **审查版本：** codex/annual-assessment-04b5d71 / abbc4fcb0d515d56c2d611c2ae77ae113b768ac3。

### R-GZ-20261017-04：报表生成期间修改工资，旧快照仍可保存为有效结果并进入回传和月结

- **类型：** 缺陷。
- **模块：** 月工资生成、并发维护、报表失效、重出及首次月结。
- **位置：** app/src/main/services/monthly-payroll/monthlyPayroll.ts:659–683、759–783、958–1014；同目录 monthlyPayrollRuns.ts:118–196、483–510、983–1000；app/src/main/services/businessOperationGate.ts:10–16；app/src/main/services/worksheetRecords.ts:98–103；app/src/main/services/localSalarySnapshot.ts:171–226。
- **触发条件：** 正常生成当月报表已取得三表快照，尚在打印计页/文件处理等异步步骤；用户通过顶部模块切换到工资维护，修改退休住房补贴，或监控导入新增工资行；之后原生成继续保存。最小反例使用同一期退休住房补贴 100→200，不涉及身份、年度调整独占或个税重算。
- **影响：** 新报表仍保存旧金额 100，is_outdated=0，能够通过有效性检查；正常文件准备也不重新核对三表金额。首次月结可以把当前 200 封存到历史，却把基于 100 的报账素材归档，导致报表/回传与工资历史不一致。未声称已经实际支付错误金额。
- **证据：** 生成先固定 integratedSnapshot 和 salaryTablesFingerprint，再跨越 await buildVoucherPageCounts 等步骤。复核接收旧 aggregates，退休/其他汇总不重新读取。普通 withBusinessOperation 允许与普通编辑并行；workflow 仅 withSyncBusy，不能阻止一般工资维护。编辑的失效 UPDATE 只作用于当时已有 run；persistMonthlyPayrollRun 随后直接保存传入指纹和有效新结果，没有最终一致性复核。
- **已排除的反证：** App.vue:1491–1500 未在生成中禁用模块切换。正常推送确实会经过 ensureMonthlyPayrollImportFiles，不能声称其被跳过；但 insuranceFinalResults.ts:78–86 只刷新最终补扣，importFileRebuild.ts:82–86、102–158 复用文件或按旧 snapshot 重建，salaryPushPreparation.ts:25–69 不重查三表。月结只检查三表期间；localSalarySnapshot 的既有封存指纹针对中断重跑，首次保存当前三表时不比较 run 指纹。年度/核定独占已能挡住并行，本例不用这些入口。
- **把握程度：** 确定（控制流与实际共享闸门/保存函数的纯内存验证）；完整 UI、COM 和实际文件回传未执行。
- **建议优先级：** P1。特定可达窗口导致核心工资报表金额及归档依据错误；存在避免并行操作的办法，但“有效结果”会掩盖差异。
- **如何证明：** 实际 withBusinessOperation、withSyncBusy、失效、persistMonthlyPayrollRun 和 push guard 串接虚构内存依赖。输出 busyDuringEdit=1、liveSalary=200、capturedSalary=100、invalidatedAtEdit=0、persistedSalary=100、persistedOutdated=0、pushGuard.ok=true。异步生成窗口为受控替身，不是完整生成测试。维护回归应在快照与最终保存之间暂停，正常编辑后恢复，断言旧结果不得成为可回传/月结的有效报表；另保留无修改时成功的对照。
- **修复方向：** 在最终提交前比较当前工资依赖与生成快照，或给完整生成建立适当的业务操作边界；发现变化时拒绝把旧快照保存成有效结果，仅再次失效已有 run 不能覆盖该窗口。
- **状态：** 待确认。
- **审查版本：** codex/annual-assessment-04b5d71 / abbc4fcb0d515d56c2d611c2ae77ae113b768ac3。

### R-GZ-20261017-05：人事同步只凭人员与字段键确认，旧预览可覆盖之后更新的人事值

- **类型：** 缺陷。
- **模块：** 教师明细/人事主表/乡镇人事同步的差异确认。
- **位置：** app/src/main/services/teacherDetailHrSync.ts:39–42、65–70、98–120；app/src/main/services/hrMasterSync.ts:49；app/src/main/services/townshipHrSync.ts:133；app/src/renderer/src/App.vue:923–990、1409；app/src/main/services/sync/autoSync.ts:117–148。
- **触发条件：** 预览显示某人的人事学历“本科→硕士研究生”，用户尚未确认；同步等正常入口把人事主表同一格更新成“博士研究生”，源侧仍为硕士；用户随后确认旧预览。
- **影响：** 后台重建差异后仍把该格改为硕士，覆盖用户没有见过的新值博士。所确认的旧差异与实际应用的差异不一致，可影响后续人事统计和人员资料。
- **证据：** 选择只提交 sourceRecordId、idCard、fieldName；selectionKey 不包含 old/new 值、快照或版本。apply 虽重建最新预览，但只用旧键过滤最新差异，再按当前 masterRecordId 更新。三个服务采用同类方案。
- **已排除的反证：** 预览 IPC 返回后普通业务闸门已释放；差异弹窗本身不维持 syncBusy。自动同步可在等待确认期间触发，syncreceived 只刷新摘要/列表，不撤销或重建该弹窗选择。consistencyAudit 已有整批快照保护，但它是另一入口，不包住这三个服务。R15-05 修复的一致性审计仍有效，不将它错误判为回退。
- **把握程度：** 确定。实际 teacherDetailHrSync 预览/应用函数以虚构表和 SQL 记录替身运行；独立交叉审查确认了 UI 与自动同步可达性。
- **建议优先级：** P2。需预览期间有新修改，但现有确认机制可以覆盖未展示的新数据。
- **如何证明：** 本轮先得到本科→硕士预览，再把虚构主表改博士，按原选择调用实际 apply，结果 updatedRows=1，计划 UPDATE 写硕士。没有实际数据库写入。回归应分别覆盖源侧变化、目标侧变化和三种入口，要求重新预览而非沿用旧确认。
- **修复方向：** 将确认绑定到展示时的两端值/身份或等价版本，并在写入事务内校验；变化后要求刷新选择。
- **状态：** 待确认。
- **审查版本：** codex/annual-assessment-04b5d71 / abbc4fcb0d515d56c2d611c2ae77ae113b768ac3。

### R-GZ-20261017-06：工资自动导入丢弃无效行的期间信息，却继续把该行交给入库

- **类型：** 缺陷。
- **模块：** 三张工资表自动导入的逐行期间关卡。
- **位置：** app/src/main/services/monthly-payroll/integratedAutoImportGuard.ts:26–50、72–78；app/src/main/services/excelImport.ts:307–315、491–732；app/src/main/services/excelWorkbookRows.ts:145–161；app/src/main/services/localSalaryCycle.ts:25–36。
- **触发条件：** 当前三表属于 2026 年 10 月；一份含有效身份证的新人员工资文件中，一行属于 2026 年 10 月，另一行月份为空或无效，其他必要业务内容完整。
- **影响：** 期间集合只剩合法的 10 月，自动导入关卡放行。无效行没有被从输入移除，正常追加路径可将它保存；之后解析三表当前期会报无效业务年月，阻断生成/月结，需要修复数据。下游保护能阻止继续算错月份，不把本条扩大成已经错发工资。
- **证据：** collectDistinctPeriods 遍历时仅在 toPayrollPeriod 返回值时加入集合，对无效行既不报错也不记录。读取工作簿以 null 填空，没有为每个人补同一月份；后续映射/新增计划不补充逐行期间验证。
- **已排除的反证：** 文件总体无有效期或多个有效期会被拒绝，但“一个有效期+无效行”不属于这两种；非空只增不改可保护老人员，却不能阻止本例新身份插入；现有未来月等待修复针对合法期间，不覆盖缺失期间。
- **把握程度：** 确定（实际关卡/当前期解析验证，加上入库路径静态追踪）；没有运行完整 Excel/SQL 导入。
- **建议优先级：** P2。错误输入被自动判为可处理并污染当前期工作表，后续有阻断及人工修正办法。
- **如何证明：** 实际 assertIntegratedAutoImportPeriod 对“10 月+月份 null”输入返回 2026-10，原输入仍保留空月份行；实际当前期解析对对应表状态抛出“工资数据包含无效的业务年度或月份”。维护回归应经真实临时数据库的导入入口验证整份文件拒绝且零新增，而不只单测合法期间去重。
- **修复方向：** 对每条拟入库业务行验证有效年度/月，再判断全文件唯一期间；明确列出异常行，不用忽略无效值构造出貌似合法的期间集合。
- **状态：** 待确认。
- **审查版本：** codex/annual-assessment-04b5d71 / abbc4fcb0d515d56c2d611c2ae77ae113b768ac3。

### R-GZ-20261017-07：临聘核对仍从停用税列汇总，正常预处理后在职个税显示为零

- **类型：** 缺陷。
- **模块：** 临时人员与在职工资/申报文件的核对。
- **位置：** app/src/main/services/temporary-payroll/activeSideTotals.ts:74–103、143–156；app/src/main/services/monthly-payroll/monthlyPayrollSettings.ts:66–67；同目录 integratedPayroll.ts:239–278、284–288、1074–1128；app/src/renderer/src/components/MonthlyPayrollPage.vue:1125、2304–2307。
- **触发条件：** 单位启用临聘核对，正常一体化工资预处理已把在职个税 100 写入“补扣工资”、旧“当月个人所得税”清零；随后页面自动运行临聘核对。相同字段内容的历史本地工资也受影响。
- **影响：** 核对展示及保存的 reconciliation JSON 中，在职个税为 0，合计不包含该 100，妨碍与个税申报材料核对。主工资实发、凭证和正式税款计算不是本条已证实的影响范围。
- **证据：** 当前有效税字段固定为补扣工资，另一列在预处理被清零；loadIntegratedRows 不把有效列别名到旧列。当前与历史最终共用 summarize，其中 personalTax 仍 sum('当月个人所得税')。
- **已排除的反证：** 临聘当前仅展示、未接生成阻断是已接受阶段边界，本条只报展示值错误。R14-08 主工资税款扣减的修复仍在，本条是未迁移的下游读取。工资表模式的补扣工资还可能包含负补发，不能直接把全列都叫纯个税或把两税列无条件相加。
- **把握程度：** 确定。实际 loadActiveSideTotals 的当前、历史两个分支均在虚构输入下验证。
- **建议优先级：** P2。核对值错误，有其他申报/工资材料可比对，未证明影响正式工资金额。
- **如何证明：** 输入补扣工资=100、当月个人所得税=0；本轮当前表与历史分支均返回 personalTax=0。回归应从实际预处理结果进入临聘核对，并覆盖工资表模式混有负补发、历史来源及明确零税款。
- **修复方向：** 从当前业务明确的纯个税来源取数，历史按该期留存来源处理，避免以扣款合计替代税额。
- **状态：** 待确认。
- **审查版本：** codex/annual-assessment-04b5d71 / abbc4fcb0d515d56c2d611c2ae77ae113b768ac3。

### R-GZ-20261017-08：职称分类汇总排除了前类人员，钻取却又把这些人列回来

- **类型：** 缺陷。
- **模块：** 人事统计报表“专业技术人员”分类与明细钻取。
- **位置：** app/src/main/services/statReports.ts:549–598、862–881；app/src/renderer/src/components/StatReportPage.vue:73–83。
- **触发条件：** 当前人事中同时有高级教师和高级经济师，均为专业技术人员。生成 gov-5-tech，点击“高级职称”的人数单元格。
- **影响：** 汇总先把高级教师归入中小学教师，后面的高级职称只计经济师 1 人；钻取按“专业技术+职称含高级”等条件得到两人。同一个格子的数量与用于核查的人员明细不一致。
- **证据：** 汇总使用 used 集合排除已归前类的人，但 row.filter 只保存岗位类别和职称匹配，没有保存互斥排除条件。drillStatReport 只执行 row.filter 加列过滤，无法重建该汇总子集。“其他/未识别”也有类似过滤范围不足。
- **已排除的反证：** 本例同一次生成后立即钻取，不涉及缓存变旧或数据期间变化；列选合计无需附加性别/学历等条件。无须判断政府表应采用哪种职称分类口径，即可证明当前数字与明细不相等。历史曾无编号记录这一线索，本轮补成可复现证据。
- **把握程度：** 确定。实际 runStatReport、drillStatReport 及归一化 helper，配虚构两人数据运行。
- **建议优先级：** P2。直接影响统计核查和明细使用，未把它扩为整套法定报表口径错误。
- **如何证明：** 本轮得到“中小学教师=1、高级职称=1、高级职称钻取=2”。回归应对每个可钻取格断言明细人数等于该格数值，并保留学历/性别等列过滤组合。
- **修复方向：** 汇总与钻取共用同一实际人群或等价完整筛选条件，不另行猜测和更改已确认的分类业务口径。
- **状态：** 待确认。
- **审查版本：** codex/annual-assessment-04b5d71 / abbc4fcb0d515d56c2d611c2ae77ae113b768ac3。

### R-GZ-20261017-09：差旅保存时丢弃手填住宿晚数，打印改用默认天数减一

- **类型：** 缺陷。
- **模块：** 差旅网页登记、桌面接收及打印。
- **位置：** travel-web/public/public-form.js:169–190；travel-web/server.js:1031–1046、1126、1135–1143；travel-web/public/app.js:742–756；app/src/main/reimbursement/services/travelLocalCopyService.ts:16–48；app/src/renderer/src/reimbursement/modules/reimbursement/views/TravelReimbursementDocuments.vue:563–566、626–634。
- **触发条件：** 扫码登记 3 天出差，明确手填住 0 晚或 1 晚并提交；从网页保存后直接接收/打印，没有在桌面重新手工修正。
- **影响：** 保存的晚数和打印明细变为 2 晚。示例住宿费用仍是提交的 120 元，不因本条自动变成双倍报销；错误在晚数和明细依据。
- **证据：** public-form 明确发送 hotel_nights；公共和后台保存均经过 normalizeLine，其构造对象遗漏该字段。insertLines 随后调用 defaultHotelNights，看到字段缺失就用 days−1。网页后台自己的采集对象也遗漏该字段。桌面初次保存服务端 raw JSON，未编辑时直接使用它打印。
- **已排除的反证：** defaultHotelNights 的注释和实现明确允许手填及 0，不是必须固定按天数计算的口径；只是它接收前字段已被丢弃。桌面手动编辑 normalizeTravelEdit 能保留手填值，是补救方式，不会自动修复初次接收。
- **把握程度：** 确定。两次独立执行实际 normalizeLine→defaultHotelNights，未运行真实服务器/写库。
- **建议优先级：** P2。正常登记明细被改变，存在桌面手工修正办法，未证明费用合计因此算错。
- **如何证明：** 本轮 3 天、住宿费 120，分别提交 0/1/2 晚，标准化后均无 hotel_nights，拟保存晚数均为 2，hotelFee 均 120。维护回归应经创建、更新、桌面接收和打印数据出口验证 0 与手改值都保真。
- **修复方向：** 在网页表单、服务端标准化和持久化之间完整传递并校验显式晚数，只在确实未填时推算。
- **状态：** 待确认。
- **审查版本：** codex/annual-assessment-04b5d71 / abbc4fcb0d515d56c2d611c2ae77ae113b768ac3。

### R-GZ-20261017-10：资产核验脚本过度转义日期正则，普通报账日期被判为无期间

- **类型：** 缺陷。
- **模块：** 一体化账务检查中的固定资产累计核验。
- **位置：** app/src/renderer/src/reimbursement/modules/integration/scripts/voucherCheckScript.ts:41、320–328、1090–1092、1143–1149；app/src/main/reimbursement/services/accountingCheckDataService.ts:31–42、51–58。app/src/renderer/src/integration/voucherCheckScript.ts 仅是 1 行转导出，不是上述行号所在实现。
- **触发条件：** 当年已结束月份存在已报销的办公设备购置发票，报账日期为普通 YYYY-MM-DD；在门户执行年累计账务检查。
- **影响：** 日期被解析成 0，该笔资产在累计前被过滤；即使凭证固定资产借方为 0，也可能显示本年没有需要核验的已报销资产、无需核验，漏掉应有差额提醒。
- **证据：** buildVoucherCheckScript 使用 String.raw，而 parseMonthValue 的数字/空白正则又保留多余转义。实际生成的 JavaScript 对普通日期不匹配。accountingCheckDataService 正常输出 reimbursementDate 字符串；assetPeriod 直接调用该函数，检查只保留期间大于等于 1 的资产。
- **已排除的反证：** 数值月份 1 能通过直接 Number 分支，但本地资产服务传的是日期，不能用该控制值证明资产链有效。已结束月而非当前月，排除正常记账时间差。历史 B31 无编号“日期正则需额外数据验证”线索本轮已补实；既有测试只查源码字符串/顺序，未验证实际生成脚本的日期行为。
- **把握程度：** 确定。实际 builder 产物中的函数已执行，另执行了实际 checkFixedAssetLedger 的纯内存链。
- **建议优先级：** P2。重要核验结果错误，但它是提醒功能而非直接过账；未声称已造成资产账账面错误。
- **如何证明：** 生成脚本后，2026-01-15、2026/01/15、1月均解析 0；数值 1 解析 1。虚构 1 月 15 日资产 120、截至 9 月资产借方 0，实际检查返回 status=none、assetCount=0、assetTotal=0、issue=null。未进入真实门户。回归必须执行最终生成脚本，用真实日期形态走到差额提醒，而非只断言源码包含函数名。
- **修复方向：** 校准模板层与生成脚本层的转义，并用正常日期、无效日期和月份控制值验证真正产物的完整资产检查结果。
- **状态：** 待确认。
- **审查版本：** codex/annual-assessment-04b5d71 / abbc4fcb0d515d56c2d611c2ae77ae113b768ac3。

### R-GZ-20261017-11：同一历史月份父 UID 相同而明细 UID 不同时，内容相同仍反复回传

- **类型：** 缺陷。
- **模块：** 新整月历史同步协议的相同内容身份归并。
- **位置：** app/src/main/services/sync/historyMonthSync.ts:162–198，尤其 175、193–196；app/src/main/services/historySalary.ts:329–338、369–390；app/src/main/services/sync/syncEngine.ts:1110–1128。
- **触发条件：** 两机先完成同一月份的共同基线；只有 A 从正常入口重新导入完全相同的未封存历史。savePeriod 保留月份行 UID，但删后重建明细产生新 UID；B 保留原明细 UID，业务内容和金额相同。随后正常双向同步。
- **影响：** 双方每次都保留自己的明细身份，并再次认为对方需要接收；下一轮又生成整月包，确认回执后仍不能收敛。增加同步、通知及文件处理负担。已验证金额始终相同，不报告历史混入或金额丢失。
- **证据：** same 分支只比较 period.sync_uid 决定选谁；父 UID 相等时两端都选 current。后面的 identity 却包含全部明细 UID，因此双方与来件不同，echo/pending 再次置 true。清除已确认变更 payload 不会改变这个身份选择。
- **已排除的反证：** 本例只有 A 做重导，不要求双方独立建月或同时改金额；不是未收到 ACK。探针覆盖导出后 pending 清空及 ACK 清理，接收后仍再次变 true。现有相同内容测试用不同父 UID，能统一较小父 UID，不能覆盖父 UID 相等时的平局。旧 13-16/17 的整月内容/冲突修复不据此整体判失效。
- **把握程度：** 确定。实际 seedHistoryMonths、prepareHistoryMonthChanges、receiveHistoryMonth、clearAcknowledgedChangePayloads 串接内存表运行。
- **建议优先级：** P3。已证实的是重复同步与不收敛，没有证明业务内容被改坏；严重度保持克制。
- **如何证明：** 共同父/子 UID 基线后，A 单端重导同内容并生成正常明细日志；连续六次方向交替得到 A#3、B#1、A#4、B#2、A#5、B#3，每包仍含该月一份快照；每轮导出和 ACK 后，接收又置 pending。金额一直 100，两端明细 UID 一直不同。全部数据库接口为内存替身，未运行 SQLite 双库。维护回归应覆盖真实同父 UID 重导后最终无待发包。
- **修复方向：** 相同业务内容需要包含明细身份在内、两端一致的确定性归并规则；父身份相同时仍须能决定同一套完整身份，并验证 ACK 后确实停止回传。
- **状态：** 待确认。
- **审查版本：** codex/annual-assessment-04b5d71 / abbc4fcb0d515d56c2d611c2ae77ae113b768ac3。


### 旧问题修复未覆盖路径：沿原编号续记

以下 7 项不计入本轮新增发现。每项记录的是此固定提交上仍可达的另一条路径；原来已经修好的保护继续认可，历史“已修复”记录原文不改。优先级沿原问题记录或明确的用户分拣，本轮残留均待维护者确认。

#### 续记 R-GZ-20261013-09：同步后的撤销批次关系仍依赖机器整数 ID

- **类型 / 模块 / 优先级：** 缺陷；调资简表、退休房补、乡镇核对的共用留痕撤销；P2。
- **位置：** app/src/main/services/loggedFieldUpdates.ts:85–110、118–130；app/src/main/ipc/handlers/adjustmentIpc.ts:28、34、45；app/src/shared/syncTableRegistry.ts:112–117；app/src/shared/sync/columnPolicy.ts:55；app/src/main/services/sync/syncEngine.ts:300–345。
- **触发条件：** A 已撤销自己的批次 10，并同步到 B；同一 A 批次在 B 获得本机 ID 20，而 B 自己另一个有效未撤销批次恰好为 10。操作涉及不同人员，不依赖工资行冲突。
- **影响：** 来自 A 的撤销 target_name='10' 误把 B 自己的批次 10 排除；本来已经在 A 撤回的批次 20 又被选中，之后 B 的有效批次失去该入口的撤销机会。没有证明改错人员金额。
- **证据与反证：** 已修好的人员 sync_uid 定位和写后值比较仍有效；遗漏的是 r.target_name=CAST(b.id AS TEXT) 的源批次关系。整数主键不随同步复制，target_name 是普通文本，没有 FK 关联映射。三个正常 IPC 没有原机限制，合法权限/许可不能消除 ID 差异。
- **把握程度：** 确定。实际 revertLatestLoggedUpdates 运行虚构批次/日志/工资行：第一次 batchId=20、restoredRows=0、skippedRows=1；第二次没有可撤销批次；B 自己金额仍 200，undoTargets 为 10、20。
- **历史关联：** 原条目及后续修复解决按整数 ID 找人；本次不把该人员定位修复判为失效，沿原编号扩展批次身份关系。
- **如何证明 / 修复方向：** 用临时双库产生不同本机批次号后同步，再从真实撤销入口验证应选中 B 未撤销批次。源批次与撤销批次使用稳定关系，不能依赖同步后失去含义的整数文本。
- **状态 / 审查版本：** 残留待确认；codex/annual-assessment-04b5d71 / abbc4fcb0d515d56c2d611c2ae77ae113b768ac3。

#### 续记 R-GZ-20261013-15：同月同类历史在门户与文件来源间仍按不同技术类型并存

- **类型 / 模块 / 优先级：** 缺陷；历史工资局部替换；沿用原用户分拣 P1，本轮不重新下调。
- **位置：** app/src/main/services/historySalarySnapshot.ts:72；app/src/main/integration/historySalaryPortal.ts:123–125、261–264；app/src/main/services/historySalaryFileImport.ts:79、140–142；app/src/main/services/historySalary.ts:318–335；app/src/main/services/monthly-payroll/integratedSalaryPrint.ts:15–29。
- **触发条件：** 先门户回补未封存的某月退休工资，再用文件导入同月退休工资更正；或者先文件后门户重同步。旧来源与新来源代表同一人、同一工资批次。
- **影响：** 原门户类型和新文件类型同时留下，打印出现两行；历史基数及变动比较可能因人员不唯一停止自动比较。不是重新出现“整月把其他类别删光”的原始路径。
- **证据与反证：** 门户保留 saltype_id，实际默认退休类型为 5；文件固定 file-退休工资。partialReplace 的 DELETE 精确按传入技术类型，另一来源的同业务类别不匹配。封存只读能保护已封存月份，本例使用允许更正的未封存月。历史打印逐行输出，没有自动消除来源重复。
- **把握程度：** 确定。实际 importHistorySalaryFiles→savePeriod→historyPrintRows 使用内存依赖，已有门户房补 100，文件更正 200，结果保留两种类型、同人两行、打印金额 100 和 200。探针门户类型用了任意内部值 006；与真实默认 5 一样不等于 file-退休工资，结论不依赖这个字面值。
- **历史关联：** 原 13-15 修复从整月替换改为局部类型替换；本次是该修复的跨来源类型归一边界。现有文件测试 mock savePeriod；持久化合并测试两次使用相同类型，均未覆盖真实入口组合。
- **如何证明 / 修复方向：** 用实际门户形态和文件形态依次导入同月同类别，验证更正后同人同批唯一且其他类别保留。以业务工资类别决定替换范围，并在保持封存保护的前提下处理来源技术 ID 差异。
- **状态 / 审查版本：** 残留待确认；codex/annual-assessment-04b5d71 / abbc4fcb0d515d56c2d611c2ae77ae113b768ac3。

#### 续记 R-GZ-20261013-22：跨机撤销退休无法恢复在职行时，仍提交删除退休行

- **类型 / 模块 / 优先级：** 缺陷；人员转退休撤销；沿原记录 P1。部分恢复失败后仍删除现有工资源行，需要优先复核。
- **位置：** app/src/main/services/activeRetirementTransfer.ts:583–628、665–677、741–794，重点为 757–771 和 598–611。
- **触发条件：** A 转退休的人员及操作同步到 B；原在职快照整数 ID 7 在 B 被另一个人占据，但目标退休行已存在。合法用户在 B 使用正常“撤销退休”入口。
- **影响：** 在职恢复因 ID 占用跳过，目标退休行却按正确 UID 删除并提交；该人从两张当前工资表都消失。返回文字仍称人员状态已刷新为在职。操作快照尚在，不把它描述为所有恢复依据永久丢失。
- **证据与反证：** restoreActiveRow 按原整数 ID 查询，存在即 conflict；调用方只增加 conflictActiveRows，不拒绝后续 deleteInsertedRetiredRows。已修好的退休 UID 定位和源批次 UID 防重复仍正常。普通回收站的原机限制不适用于独立退休撤销；现有跨机撤销测试明确允许此操作，但只覆盖接收端在职表为空。
- **把握程度：** 确定。实际 revertActiveRetirement 及恢复/删除 helpers 的内存探针得到 restoredActiveRows=0、conflictActiveRows=1、deletedRetiredRows=1、COMMIT，目标人员在职/退休均无。
- **历史关联：** 原 13-22 已明确提及“在职插回因原 ID 被占跳过，退休删除照常”；后续修复说明仅覆盖退休定位与重复撤销，所以本次沿原编号补实残留。
- **如何证明 / 修复方向：** 真正跨机不同 ID 布局下，给原整数 ID 放另一个人，断言不能在目标在职恢复失败时提交退休删除。恢复按可靠身份和本机 ID 规则处理，两侧业务结果需要协调成功或保留可恢复状态。
- **状态 / 审查版本：** 残留待确认；codex/annual-assessment-04b5d71 / abbc4fcb0d515d56c2d611c2ae77ae113b768ac3。

#### 续记 R-GZ-20261013-43：独立退休撤销仍可把上月快照插回当前三表

- **类型 / 模块 / 优先级：** 缺陷；退休撤销与工资期间；P2。
- **位置：** app/src/main/services/activeRetirementTransfer.ts:665–677、741–794、583–611；app/src/main/services/localSalaryCycle.ts:25–36。
- **触发条件：** 本机 9 月转退休后，已正常月结推进 10 月；此时撤销原退休操作，原 ID 空闲，同期其他在职人员仍为 10 月。
- **影响：** 9 月在职快照原样插入当前三表，并删除当前退休行；三表混月，后续工资处理拒绝继续。没有把该保护性拒绝描述为静默错算月份。
- **证据与反证：** resolveRevertBlock 只有批次类型、稳定身份、已撤销检查，没有期间门槛；恢复复制原 before_values 包括年月。普通 restoreRecycleBinBatch 已整体预检期间，但该独立入口不经过它。没有找到允许跨月原样恢复旧工资行的用户决定。
- **把握程度：** 确定。实际撤销函数及 helper 的内存探针使用真实字段名，得到 restoredActiveRows=1、deletedRetiredRows=1、COMMIT；最终在职 Q 为 10 月、恢复 P 为 9 月，退休 P 已删除。人事状态索引重算使用替身，未宣称验过真实状态刷新。
- **历史关联：** 原 13-43 早已列该关联入口及未独立复现线索；后续只修普通回收站。本次把该边界补成独立复现，不新增编号。
- **如何证明 / 修复方向：** 从 9 月转退休快照在当前 10 月库执行撤销，断言整体拒绝且当前退休行保留；同时覆盖同月合法撤销。恢复前按当前期规则预检整个操作，不能自动改快照月份来绕过业务限制。
- **状态 / 审查版本：** 残留待确认；codex/annual-assessment-04b5d71 / abbc4fcb0d515d56c2d611c2ae77ae113b768ac3。

#### 续记 R-GZ-20261014-26：自动同步仍不复核商业授权是否失效

- **类型 / 模块 / 优先级：** 缺陷；后台自动同步写入许可；P2。
- **位置：** app/src/main/main.ts:606–618；app/src/main/services/sync/autoSync.ts:117–148；同目录 syncEngine.ts:1603–1618、1515–1521、447–549；app/src/main/reimbursement/services/mobileSyncServer.ts:173–186。
- **触发条件：** 本机曾正常配对并完成首次同步，自动同步开启、共享目录可用、无恢复重建或忙状态；随后商业授权过期/失效，但已有配对密钥仍保留。到达启动/定时同步时。
- **影响：** 自动路径仍能进入接收业务同步的服务，未执行手工 sync:run 所要求的商业许可检查。后台没有交互登录本身不算缺陷，本条仅针对失效商业授权。
- **证据与反证：** tick 只读取设置、配对、基线、介质、忙状态与时钟，再调用 runUnifiedSync；向下的恢复/独占、手机进程暂停、数据库连接、配对密钥检查均不是许可证检查。曾经配对时授权有效不能证明此刻仍有效。手工 IPC 以及后台工资导入已经修好的授权复核仍认可。
- **把握程度：** 确定（实际 tick 到服务边界与向下静态追踪）。虚构失效授权场景实际调用 runUnifiedSync；服务返回使用替身，没有运行失效授权下真实整包业务写入。
- **历史关联：** 原 14-26 已把自动同步列为同类扩展调用方；后续修复实际覆盖导入器/监控器，没有覆盖 tick。不是重新打开用户接受的 14-23 授权信任根问题。
- **如何证明 / 修复方向：** 真实临时环境先完成配对，再让授权失效，验证自动同步不能开始业务写入且恢复授权后能继续。后台提交前复核同一商业许可规则，不应以要求用户持续登录替代此项。
- **状态 / 审查版本：** 残留待确认；codex/annual-assessment-04b5d71 / abbc4fcb0d515d56c2d611c2ae77ae113b768ac3。

#### 续记 R-GZ-20261014-44：分期发票删除被业务关卡拒绝，附件却已先移到回收站

- **类型 / 模块 / 优先级：** 缺陷；发票单条/批量删除的附件一致性；P2。
- **位置：** app/src/renderer/src/reimbursement/modules/reimbursement/views/InvoiceList.vue:523、1816、2047–2064；app/src/main/reimbursement/ipc/invoice.ts:358–375；app/src/main/reimbursement/repositories/index.ts:74–77；app/src/main/reimbursement/services/invoiceInstallmentService.ts:24–26。
- **触发条件：** 有附件的 100 元发票已分期报账 40 元，剩余 60 元；它仍在待报销列表，用户正常点击删除。无需模拟磁盘故障或数据库锁。
- **影响：** 发票记录被正确拒删，原 file_path 却已不存在；附件移入回收站，现有记录的预览/读取失效。单条删除没有显示失败原因，批量只统计成功数。文件可恢复，不称永久丢失。
- **证据与反证：** handleDelete 先调用 deleteFile，再调用 crud.delete；前者 renameSync 立即移动，后者 repo 因活动分期明确抛错。重传 attachFileToRecord 的旧值校验、事务和补偿已修复，本次不是该入口回退。活动分期删除保护正是本例确定可达的拒绝原因。
- **把握程度：** 确定。实际 saveInstallment→UI handleDelete→文件 IPC→CRUD IPC→repo 串接内存替身；结果 status=待报销、reimbursed=40、remaining=60、recordExists=true、旧 file_path 存在于记录但文件不存在、trash 有副本、notifications=[]。
- **历史关联：** 旧 14-44 是同类文件/记录补偿问题；B30 还留过删除先移文件的无编号线索，沿旧编号补证据。
- **如何证明 / 修复方向：** 覆盖未报账、部分报账、全部报账及混合批删；对被拒绝的行断言原附件关联仍可用且错误可见。业务删除限制先执行，并协调文件/记录步骤与失败补偿。
- **状态 / 审查版本：** 残留待确认；codex/annual-assessment-04b5d71 / abbc4fcb0d515d56c2d611c2ae77ae113b768ac3。

#### 续记 R-GZ-20261015-13：仅正式临聘/历史数据留存时，单位锁仍可被判为空

- **类型 / 模块 / 优先级：** 缺陷；单位身份锁与业务归属；P2。
- **位置：** app/src/main/services/unitSettings.ts:131–180；app/src/main/services/temporary-payroll/temporaryPayrollStore.ts:135、199–234、367–379；app/src/main/services/worksheetRecords.ts:207–243；app/src/main/ipc/ipcChannelPolicies.ts:211；app/src/renderer/src/components/SettingsDialog.vue:250–252、305–321。
- **触发条件：** 曾有当前工资并导入正式临聘文件，但尚未形成 monthly_payroll_runs 或其他正式报账；之后通过正常清空逐表清掉当前工资，其他元数据业务表也为空，临聘/历史正式数据仍保留。不能把“全空三表直接导入临聘”当触发，因为临聘预览要求可识别当前期。
- **影响：** 单位锁未统计 temporary_payroll_*、history_salary_*，允许把单位 A 改为 B。原 A 临聘记录仍留库内，列表按当前 B 的 unit_key 过滤，A 的历史月份从正常列表消失；数据归属与配置脱节。
- **证据与反证：** 锁只计元数据工作表、工资 run 和八个报账表；清空工资不删除独立临聘/历史数据。unit-settings:set 虽需 payroll.edit，但明确 licenseFree；页面先保存单位，再申请试用，后续申请失败不会回滚设置。已有工资、发票或其他已列业务时的锁仍有效。
- **把握程度：** 确定。实际 getUnitSettingsLockState、writeUnitSettings 运行虚构计数：临聘期间/明细及历史期间/明细各有记录，仍 locked=false、rowCount=0，保存新单位 SYN-B。完整 UI 清空过程未执行，前置可达性由调用链验证。
- **历史关联：** 原 15-13 修复仅补正式报账表；本次是同一单位锁业务清单对临聘/历史的遗漏，不重新编号。
- **如何证明 / 修复方向：** 经真实临聘导入后清空当前三表，在没有其他锁定表的情况下验证基础单位身份仍不可变；保持合法可变配置名单。单位锁应覆盖正式业务归属数据，不能以删除业务数据作为常规解锁手段。
- **状态 / 审查版本：** 残留待确认；codex/annual-assessment-04b5d71 / abbc4fcb0d515d56c2d611c2ae77ae113b768ac3。

### 历史去重、反证与范围边界

- **历史状态按最后决定核对。** 13-16/17 的整月同步主要修复继续认可；14-23 授权信任根按用户接受现状关闭，13-23 自定义字段按用户不用关闭，15-16 邮件附件模块已删除。没有把早期“暂缓”覆盖后续结论。
- **9 项旧环境相关事项继续保留原编号：** R-GZ-20261014-12、14-13、14-29、14-33、14-34、14-35、14-36、15-07、15-11，分别涉及回执/重推边界、单位隔离、凭证/直接支付未知或失败响应、手机 ACK、合并登记确认等。静态追踪不能替代指定内网、移动端和真实落盘验收，本轮不新增重复条目。
- **认可的保护/口径不改判：** 普通月结不需要额外验收按钮；补发成功或未知不自动重试；恢复后人工核对；临聘核定只核对；五险离线单办理机边界；V7 数值舍入口径；房补以上年 12 月为基数；设备本月入账时间差正常；差旅接收后由桌面主本负责修改和报账事实。
- **排除的同步混配候选：** 两端独立同批号但不同 sync_uid 的报账批次，会在接收时触发自然唯一约束并回滚整包，没有证明自动按同批号重绑账户。本轮不沿这个未成立假设报错。
- **排除的资产 500 条候选：** 数据服务存在截取，但当前普通日期先被错误解析；未用“先修当前日期问题后才构造”的组合推断新增独立缺陷。保留为后续修复时需要理解的现有边界。
- **未达到新增门槛的线索：** 移动附件补拉、无票号采集碰撞、合并登记重选/下载完成、绩效只有岗位变化的资格口径、月份先后约束、人事主表/子表分事务后的完整失败业务场景等。本轮未完成足够反例与反证，不写成确定缺陷。
- **现役入口和历史遗留分开。** 旧预算、邮件附件、工资年报及年度助手中未找到活动调用的部分，不按仍在用的业务入口推断问题；保留表和兼容字段不据此判“业务遗漏”。普通源码包装文件的行号不冒用实现文件行号。
- **范围外线索：** 本轮已经扩大至当前仓库所有现存业务，未另行展开仓库外授权中心、源项目或生产环境调查。

### 测试阅读、实际命令与结果

**实际执行的只读/纯内存检查：**

1. 固定 GitHub 分支及 SHA 文件读取；本地 git rev-parse HEAD、git branch --show-current、git status --short、git diff --numstat；扩大范围前确认只有 B38 报告追加。
2. rg --files、rg -n、nl -ba、sed、head、wc 对规则、调用方、实现、测试及历史验收记录进行检索和定点读取。
3. 从仓库根运行现有纯规则测试 node travel-web/test-travel-policy.cjs：退出 0，输出 travel policy tests passed。
4. 从仓库根运行现有纯规则测试 node travel-web/test-travel-locations.cjs：退出 0，输出 travel location suggestion tests passed。
5. Node 24 stdin 纯内存探针，使用 node:module.stripTypeScriptTypes 读取固定 TS 源码并在内存去类型，注入 get/all/run、文件集合、HTTP response 等虚构边界；不载入 SQLite，不创建真实业务文件，不启动服务，不发送请求。JavaScript 服务只抽取被测函数，未执行顶层建库/监听代码。

| 探针 | 实际执行的业务函数/链 | 主要结果及证据限度 |
| --- | --- | --- |
| 公共学校响应 | handleApi、getSchoolBySlug、schoolPublicPayload、sendJson；两次独立验证 | 无登录 HTTP 200，包含输入的虚构授权码；无网络/真实凭据 |
| 工资生成并行保存 | withBusinessOperation、withSyncBusy、失效、persistMonthlyPayrollRun、push guard | 当前 200 / 已捕获 100；新记录有效且 guard 通过；完整 COM/文件生成由受控异步窗口代替 |
| 人事差异确认 | 实际教师明细预览及 apply | 旧预览确认将后来博士值计划改回硕士；只有 SQL 记录替身 |
| 自动工资行期间 | assertIntegratedAutoImportPeriod、当前期间解析 | 有效期加空月被放行，保留空月输入；对应当前期状态被下游拒绝，未运行完整导入 |
| 临聘在职个税 | loadActiveSideTotals 当前与历史分支 | 有效列 100 / 旧列 0 时均返回 0；持久化读取为虚构行 |
| 统计与明细 | runStatReport、drillStatReport、实际归一化 helpers | 高级职称统计 1 / 明细 2，使用同一份两人快照 |
| 差旅住宿保存 | normalizeLine、insertLines、defaultHotelNights；独立复核 | 3 天，0/1/2 晚均拟存 2，费用仍 120；无真实 SQL |
| 资产最终生成脚本 | buildVoucherCheckScript 产物的日期和 checkFixedAssetLedger | 普通日期→0，资产 120 被剔除；无需门户即可执行局部真实产物 |
| 整月六跳及 ACK | seedHistoryMonths、prepareHistoryMonthChanges、receiveHistoryMonth、clearAcknowledgedChangePayloads | 每跳新包，导出/ACK 清理后接收再次 pending；没有做物理包加密传输 |
| 历史跨来源替换 | importHistorySalaryFiles、savePeriod、historyPrintRows | 同人同批保留门户 100 和文件 200 两行；SQL 为内存模拟 |
| 撤销批次身份 | revertLatestLoggedUpdates | 选择外来已撤批次后跳过，本地有效批次无法被该入口选中 |
| 退休撤销两场景 | revertActiveRetirement 及恢复/删除 helpers | 旧期原样恢复造成混月；跨机 ID 冲突恢复 0 仍删除退休 1；状态重算为替身 |
| 自动同步许可 | tick、readAutoSyncSettings、decideAutoSync | 失效许可场景仍到 runUnifiedSync 边界；未实际运行整包写入 |
| 单位锁 | getUnitSettingsLockState、writeUnitSettings | 只有临聘/历史正式数据时 unlocked，保存另一单位；入口前置另由源码核实 |
| 分期票删除 | saveInstallment、UI handleDelete、文件/CRUD IPC、repo | 记录拒删，附件已移走，路径失效且无失败通知；文件集合替身 |

**只读审阅的现有测试：**

- 工资及生命周期：monthlyPayrollLifecyclePersistence、ArchiveRecovery、SimpleMonthClose、TaxZero、VoucherTaxScope、SourceRegistration、SourceVersionSelection、ImportFileAvailability、ImportFileRebuild、PushGuard，salaryPushPreparation、backpayPushLedger、monthlyPayrollBackpayPeriod。
- 历史与人事调整：historySalaryFileImportMerge、historySalarySnapshot、localSalarySnapshotMapping、integratedSalaryPrint、performancePayrollEligibility/Sequence、integratedSalaryInitializationGuard、consistencyAuditStale、townshipAllowanceAnnualIncrease/Check、activeRetirementCrossMachineRevert、annualAdjustmentHousingFund/WorkflowCharacterization。
- 临聘及年度核定：temporaryPayrollWorkbook/Template/Store/Reconcile；延续 B38 对 insuranceAssessment Rules/ReadOnly/Workflow/Mounted、年度服务编排和 IPC 写权限的阅读。
- 同步、权限、恢复：historyMonthSyncPersistence、统一同步捕获/协议/恢复及业务锁相关测试、IPC 策略/权限、单位锁和外部文件边界测试。既有通过记录不作为本次运行结果。
- 报账与差旅：分期/批次、发票重复与字段、附件重传、差旅本地编辑/账户、voucherCheckFixedAsset 等测试及纯规则测试。资产测试的字符串断言不能证明最终脚本日期行为。
- 未找到教师多子表抽取及职级简历规范化的专项回归，不单独以“没有测试”扩成新增业务缺陷。

**未执行与工具性失败：**

- B38 已尝试 npm run typecheck 和指定 Vitest，分别因 vue-tsc: not found、vitest: not found 未能启动。扩大范围后依赖状态未变；按规则未安装，不反复尝试已知缺依赖的命令。没有本轮全量 Vitest/类型检查“通过”的结论。
- 两个通过的 travel-web 测试仅覆盖纯政策计算/地点建议，不覆盖服务端持久化、授权响应、门户或桌面 UI。
- 未运行会启动服务或写测试数据库的 travel-web/test-registration.cjs、删除接口集成测试、手机服务测试、SQLite 双库 harness、本地主本周期等。
- 没有运行 Electron、Windows Excel COM、VBS 对照、实际 XLS/PDF 输出、打印机、辅助器、真实文件锁/断电、双机加密包交换、备份恢复或真实导入。关键函数探针不是这些系统的端到端替代。
- 未读取真实工资/发票/数据库/备份/附件，未访问真实授权中心或门户，未提交数据、安装、构建、打包或推送。
- 个别检索初始猜测路径不存在，改用 rg --files 找到实际实现；资产探针曾因替身漏注入 helper 报 ReferenceError，补齐后复核。此类工具性失败未计为产品缺陷。
- 本节写入后执行 git diff --check 并核对 git status / diff，确保只有 docs/review-findings.md 追加，未改业务文件。

### 最需要关注的三条与测试缺口

1. **-03 公共授权密钥泄露：** 首先以无登录真实路由的响应白名单回归确认边界，区分公共字段和中转凭据；目的端额外鉴权未知，不用它淡化已经确定的泄露。
2. **-04 在途工资生成一致性：** 以真实生成暂停点、正常编辑、保存后重出和首次月结的组合回归覆盖，确保金额依赖发生变化时旧结果不能继续有效；保留正常推送刷新五险的既有行为。
3. **13-22 退休撤销残留：** 在职恢复失败和退休删除必须作为一项完整业务结果验证，同时补 13-43 的跨月拒绝场景；现有“空在职表跨机成功”测试不足。

其余缺口应围绕本节已经证明的对外结果：旧确认后的源/目标变化、文件逐行期间、临聘纯税额来源、统计格与明细一致、住宿 0/手改值往返、实际生成脚本解析、同父 UID 的整月收敛、真实跨来源历史类型、批次稳定关系、部分报账删除的附件补偿以及独立临聘/历史归属锁。不要只增加镜像实现的字符串或调用次数断言。

### 交付与四层影响

- **代码：** 未修改源码、测试或配置，未提交或推送；唯一变化为本文件 B38/B39 审查追加。撤销本轮审查文字仅需移除 B39，不涉及源码回滚。
- **数据：** 未读取或修改真实业务数据；所有探针数据为虚构，SQL/文件/HTTP 持久边界为内存替身。不需要生产数据回滚，也没有断言用户现有数据已经受到上述问题影响。
- **配置：** 未改变依赖、单位、路径、授权、版本或同步协议；不涉及配置回滚。
- **发布：** 未构建、打包、安装、部署或上传；本结论不能替代维护流程的失败回归、修复后验收及指定环境验证。
- **交接结论：** 本轮全业务静态审查已完成，9 条新增与 7 个旧编号残留均已具备具体前置、可达路径、反证、结果和修复方向。下一步由独立维护流程确认并修复；本次审查没有代为返工。

---

## B40 — abbc4fc 审查后的直接修复与验收（2026-10-17）

用户在 B38/B39 完成后要求“直接修复”。本节记录后续维护结果；B38/B39 原有文字保留当时的审查状态，所列 18 个场景的最新修复状态以本节及 [修复验证记录](archive/repair-validation-abbc4fc.md) 为准。

**范围：** B38 两个核定场景、B39 九项新增及七个旧问题残留路径，共 18 个场景，均已形成独立源码修复和先红后绿的回归。B38 的 R-GZ-20261017-01 与历史打印问题编号重复，后续明确使用“B38-01 核定目标批次”定位；没有重开或改写该打印问题。

| 业务线 | 已修复的具体路径 |
|---|---|
| 五险核定与补扣 | B38-01 多批次空选择；R17-02 同步最终结果后相关独立月报失效，保留同包已更新结果。 |
| 月度工资与导入 | R17-04 生成直到保存全过程独占；R17-06 自动导入逐行业务期间核验。 |
| 人事与统计 | R17-05 三个人事同步入口完整预览确认；R17-08 分类统计与钻取同一人员集合。 |
| 临聘核对 | R17-07 按期间及模式读取纯个税；零与退税保留，缺依据明确待核实，保险门槛保持。 |
| 差旅、报账与资产 | R17-03 公开字段白名单；R17-09 住宿晚数往返保留；R17-10 实际生成脚本日期解析；旧14-44 发票删除与附件补偿。 |
| 历史工资与同步 | R17-11 父子完整 UID 收敛；旧13-15 跨来源按明确业务细类替换，其他类别/列保留，泛称歧义写前拒绝。 |
| 调整与退休撤销 | 旧13-09 批次 UID 判重；旧13-22 跨机稳定身份恢复与整体回滚；旧13-43 当前期间守卫。 |
| 授权与单位归属 | 旧14-26 自动同步前商业许可复核；旧15-13 正式历史和临聘数据纳入单位锁。 |

### 本轮实际验收

- 原始基线 app 完整套件：168 文件，1,162 项，1,160 通过、2 失败；修复版：175 文件，1,290 项，1,288 通过、2 失败。新增 128 项全部通过，逐项比对没有原通过用例退步，0 跳过、0 待办。
- 两版类型检查、生产构建、26 个注入脚本检查均通过；本地主本周期基线 45 项、修复版 56 项通过。
- 两版真实 Electron 统一同步 harness 均通过，使用 SQLite 双库、临时加密同步包及虚构业务数据；travel-web 的实际登记、持久化、政策、地点及删除回归通过。
- 完整套件的两项失败对象与基线相同：Windows 路径字面断言不适配 Linux；打印测试在隔离显示环境重试后，两版均生成 PDF，但锁定 pdf-parse 1.1.4 / pdf.js v1.10.100 报 bad XRef entry，后续 PDF 文本断言未完成。未更改断言或依赖来消除失败。
- R17-06 为真实期间关卡及导入调用链核对，未宣称真实 Excel 到 commitExcelImport 全链路验收；外部 Windows、Office/COM、内网门户、真实授权中心和打印机仍不在本地回归证据范围内。
- 33 个源码文件、21 个测试文件及三份文档属于本次交付；独立核对 55 个保护文件，package/lock、版本、生产 schema/迁移、同步登记/引擎和维护规则均与基线一致。

### 提交与四层影响

18 个独立修复提交已建立在 GitHub，逐笔 tree 与本地验收版本一致，准确链接见 [分项提交映射](archive/repair-validation-abbc4fc.md#分项提交映射)。修复复盘补入 [已知问题](known-issues/审查整改批次.md#2026-10-17-b38--b39-业务线修复复盘)。

- **代码：** 仅修复本轮已报告路径及同一问题必要边界；源码按问题分项提交，历史审查文档保留。
- **数据：** 测试使用虚构数据；没有读取、修复或迁移真实业务数据，历史丢失值不自动恢复。
- **配置：** 应用仍为 2.6.51，依赖、schema、同步登记、单位配置和维护规则均未改。
- **发布：** 交付为独立修复分支与草稿 PR，不合并、不部署、不制作安装包；正式发布另按既定递增版本和同版双机规则执行。

本节关闭的是这 18 个已证明场景的源码缺陷路径。B39 留存的九项真实环境待验旧问题，以及用户已经接受或关闭的历史事项，保持各自最后决定；不能由本次本地通过推定全部生产业务已经完成现场验收。

---

## B41 — 按 20 条业务链逐项复审（2026-10-24）

### 审查范围与版本

- 用户要求：按既定审查规则，顺着业务线逐项审查；本轮只审查，不修复。
- 规则依据：当前 AGENTS.md、docs/review-rules.md、maintenance-rules.md、architecture.md、known-issues.md。历史问题按最新处理记录判定，B38/B39 的 18 个修复场景以 B40 为准。
- 分支 / commit：`main / 2386ae6b4a065b58c9f8c1f401ae694165b4a190`；app 版本 `2.6.57`。
- 初始工作区：受跟踪文件无修改；已有未跟踪 `Claude导出/`、`audit-test-results.json`。已说明排除两项，用户随后要求“逐项审查”；本轮审查已提交版本，未读取或改动这两项。
- 方式：追踪主要页面 / IPC / 后台入口、关键写入、保护关卡及输出；运行现有测试和类型检查；新发现用实际源码的纯内存故障注入与正向对照核实。
- 当前规则优先：AGENTS.md:455 的 2026-10-23 校聘更新优先于前文旧说明。校聘月结不复制人员、工资或保险到下月，不新建下月台账；已存在的下月台账保留。
- 本轮覆盖 20 条业务线的主要路径，不等于逐行审完全部源码或完成所有真实环境验收。

### 逐项链路、规则对照与结论

表中“遵守”限于本轮已追踪的入口、关键写入及现有回归；不将静态符合视为现场验收通过。

| 项 | 业务链：入口 → 写入 / 输出 | 关卡与主要证据 | 规则结论 / 本轮结果 |
|---|---|---|---|
| 01 | 监控目录 / 手工 Excel → 内容识别 → 专项文件保留或直接入库 → 已导入 / 导入失败 | excelImportWatcher.ts:196、worksheetInference.ts:155、excelImport.ts:245；表头、工资类别及行内容判断，混合目标拒绝，暂缓错误保留原件重试 | **已审范围遵守**：固定本实例导入根、内容分类、中文处理目录、零有效行不伪报正常导入。没有恢复预算入口。 |
| 02 | 初始化 / 编辑 / 清空 / 导入 → 三张正式工资表 → 当前工资和报表 | integratedSalaryInitialization.ts、excelImport.ts:491、integratedAutoImportGuard.ts；初始化独占并复查空表，非空只保留 insert，逐行期间检查，三表未月结时更晚月份暂缓；写入与失效同事务 | **已审范围遵守**：空表全量、非空只增不改、证件号×批次身份、清空单独留痕、禁止跨月抢跑。本地主本专项通过。 |
| 03 | 调资 / 退休转换 / 退休房补 / 乡镇补贴 → 选定工资字段 → 留痕及回传 | loggedFieldUpdates.ts:20、activeRetirementTransfer.ts:551、salaryBriefAdjustment.ts、newHousingSubsidy.ts、townshipAllowanceCheck.ts；预览绑定、写前比较、当前期、稳定 UID 撤销、事务 | **已审范围遵守**：房补基数查上年 12 月历史，撤销不覆盖后来修改；旧工资不反写最新人事。未用真实人员金额验算。 |
| 04 | 工资报账预处理 → 两种数据源 → 税 / 社保 / 补扣及来源登记 | monthlyPayroll.ts:193、monthlyPayrollPeriodChecks.ts、来源加载及期间规则；保留 salary-workbook / integrated，当前自然月及三表期间交叉检查，确认依据进入写层 | **已审范围遵守**：默认工资表模式未被静默替换；模式随记录及输出保存。实际 Office / COM 回写未执行。 |
| 05 | 汇总生成 / 重出 → 文件和 monthly_payroll_runs → 历史、打印、推送 | monthlyPayroll.ts:515、businessOperationGate.ts、monthlyPayrollRuns.ts；生成至保存独占、三表指纹、旧结果失效、缺失文件重建、状态白名单 | **已审范围遵守**：未重现 B39 已修复的在途生成旧金额仍有效路径。金额 / 凭证规则有现有回归，真实成套打印未验收。 |
| 06 | 工资 / 房补 / 补发回传 → 类别×批次拆分 → 门户 → 逐文件结果 | salaryPushPreparation.ts:25、backpayPushLedger.ts:38、integratedPushController.ts:175、IntegratedPortalPage.vue:846；补发按业务键防重，恢复标记 / 旧明细缺失 / success / unknown 保守拦截 | **准备规则遵守；门户闭环无法确认**：unknown 停自动重试；结果回写失败等旧路径保留 R-GZ-20261014-12/13，不重复新报。 |
| 07 | 正式月结 / 反月结 / 中断重跑 → 正式历史 → 文件归档 → 三表推进 | monthlyPayrollRuns.ts:448、localSalarySnapshot.ts、localSalaryCycle.ts；先历史后文件再推进，封存指纹、批次回执、文件移动恢复、独占 | **已审范围遵守**：不增加验收比对门禁，正式月结不推进独立校聘。本地主本 97 项通过；真实断电和占用未测。 |
| 08 | 历史文件导入 / 同步 / 封存 → history_salary_periods / records → 查询、打印 | historySalary.ts、historySalaryFileImport.ts、localSalarySnapshot.ts、shared/historySalary.ts；sealed / local 保护、明确业务细类替换、保留独立校聘历史 | **已审范围遵守**：封存只读，本地历史不被一体化回补覆盖；历史路径不反写最新人事。未做生产历史回补。 |
| 09 | 校聘导入 / 编辑 / 税款核对 → 期间版本台账 → 工资表、记账材料 | temporaryPayrollLedgerService.ts、temporaryPayrollTaxReview.ts、temporaryPayrollReport.ts:325、temporaryPayrollOutputService.ts:288；单位、源指纹、期版本、唯一人员、旧预览失效、输出创建 | **已审范围遵守**：工资月与报账月分离，v3 工资已扣个人保险、只再扣税，保险独立核对。输出失败清理在项目 Electron 运行时通过。 |
| 10 | 历史校聘“校聘月结” → 源工资月封存 / 报账月历史 / 独立回执 → 下月入口 | temporaryIndependentMonthCloseService.ts、temporaryPayrollLedgerService.ts:74、MonthlyPayrollPage.vue:623；快照、输出版本、已封存内容比对、旧统一回执隔离 | **已审范围遵守最新口径**：不复制、不创建下月台账、不合并下月保险；正式与校聘互不推进，报账月历史保留工资所属月。 |
| 11 | 教师明细 / 人事同步 / 一致性确认 → 人事主表及子表 → 最新人事查询 | teacherDetailHrSync.ts:1、consistencyAudit.ts 及预览选择规则；事务内重建预览，确认依据与源目标比较；单位锁包含正式历史和校聘数据 | **已审范围遵守**：工资看期间、人事看最新，旧确认不能悄悄覆盖新值。未穷举所有职级简历文本。 |
| 12 | 年度调整 / 五险核定 → 确认后写工资字段或保存核定 → 社保、公积金、税文件 | annualAdjustment.ts、insuranceAssessment.ts:83 及相关规则测试；源目标指纹、多批次选择、历史依据完整性、正常额与调整额区分 | **已审范围遵守**：空选择不自动全选；核定历史补扣不执行已禁用的应用入口。政策费率合法性及真实 Office 输出未验收。 |
| 13 | 绩效 / 分类统计 → 历史与最新人事读取 → 绩效、统计、钻取 | performancePayroll.ts、statReports.ts:550；来源批次、人员集合、去重、汇总与钻取同集合、输出唯一命名 | **已审范围遵守**：未见派生统计反写人事。工资年报入口当前已删除，旧表登记 deprecated，不按旧文档虚报仍运行该工作流。 |
| 14 | 发票 / 图片 / 工作簿 / OCR / 附件重传 → invoice 与附件 → 待报账列表 | 发票 IPC、repositories/index.ts:78、invoiceInstallmentService.ts、外部文件边界；有报账事实限制财务字段及删除，附件移动失败补偿，重传写前复核 | **已审范围遵守**：旧“记录拒删但附件先移走”路径已有保护。OCR 准确率及真实扫描件未测试；并发备份归第 19 项。 |
| 15 | 报账材料预览 → 批次 / 分期确认 → 支付材料、归档 | reimbursement/ipc/reimbursement.ts:390、sourceReimbursementService.ts、invoiceInstallmentService.ts；金额按分、剩余额度、批次唯一、当前票据集合与材料指纹、事务保存 / 撤销 | **已审范围遵守**：普通编辑不能破坏已报事实，材料变化拦截旧确认。门户推送另见第 17 项。 |
| 16 | 差旅登记 / 审批 / 手机采集 → 差旅或发票 → 报账、附件、ACK | travel-web 登记、住宿晚数、学校范围查询 / 删除；手机本地事务及去重，服务器附件查询绑定 tenant / capture，ACK 校验版本 | **差旅已审规则遵守；手机保留旧待验项**：R-GZ-20261015-07 的 ack_failed 不进入普通 pending 重试。差旅 4 组测试通过；手机服务器烟测未运行。 |
| 17 | 一体化页面 → 受控脚本 → 凭证 / 工资 / 保险 / 直接支付 → 状态 | 目标分离、页面和单位检查、逐文件结果、公共脚本；校聘与正式分别组队 | **架构边界已审范围遵守；内网端到端无法确认**：32 脚本语法检查通过；9 项旧环境待验继续保留，不以语法通过代替成功回执。 |
| 18 | 手动 / 自动同步 → 基线或增量包 → 双库变更 / 冲突 / ACK | syncEngine.ts:446,945,1146、historyMonthSync.ts、syncTableRegistry.ts；精确版本、表字段分类、UID、事务、重复包、连续 ACK、整月历史、报表失效、自动同步重查许可 | **已审范围遵守**：未知表字段不跳过，冲突留存，历史整月一致。Electron 双库专项通过，未操作生产两机；7 天包清理是既定规则。 |
| 19 | 全量备份 / 专用恢复 / 回收站 → 数据库及业务根 / 原机快照 → 恢复数据 | backup.ts:550 的 SQLite 快照、恢复预校验、安全备份、失败回滚 / 维护标记；globalBackupService.ts 旧 ZIP 两输出根回写；operationLog.ts:197 原实例及期间保护 | **部分遵守，新增 1 条缺陷**：单文件字节 / 清单及 WAL 已保护，但普通备份没有冻结数据库与附件的共同业务状态，见 R-GZ-20261024-01。 |
| 20 | 打印 / 导出 / 公共 IPC → 受限读取、沙箱渲染、输出文件 | paths.ts:95、ipcSecurity.ts、ipcGuard.ts、reimbursement/register.ts、salaryHtmlPrintService.ts:323；可信主窗口主 frame、授权角色、首次同步、开发隔离、CSP / 沙箱、输出根及防重命名 | **已审范围遵守；现场输出无法确认**：报账 electron.handle 经注册包装，不是权限绕过；工资 PDF 页面有在途防重，不把后端并发猜测报为确定缺陷。 |

### R-GZ-20261024-01：全量备份期间移动附件，成功备份中的记录会指向缺失的原文件

- **类型 / 模块**：缺陷；全量备份与发票附件生命周期。
- **位置**：`app/src/main/services/backup.ts:178`、`:569`、`:576`、`:648`；`app/src/main/ipc/handlers/syncReportsIpc.ts:73`；`app/src/main/ipc/ipcSecurity.ts:57`；`app/src/main/services/businessOperationGate.ts:10`；`app/src/main/reimbursement/register.ts:34`；`app/src/main/reimbursement/repositories/index.ts:78`；`app/src/main/reimbursement/services/invoiceTrash.ts:21`。
- **触发条件**：设置页启动普通全量备份；数据库快照已取得、附件目录尚未遍历完时，关闭设置对话框并删除一张尚未报账且带附件的发票，或重传并移动旧附件。SettingsDialog.vue:985,998 允许关闭对话框，只有备份按钮 loading；两条调用都通过普通 withBusinessOperation，可同时存在。
- **影响**：备份显示成功，但库中仍有旧发票及旧 file_path，包内原路径已没有文件。恢复后原附件路径不可用，需要从回收目录人工找回 / 重新关联。未证明金额记录丢失，也不判为附件永久丢失。
- **证据**：buildFullBackupPackage 先等待数据库快照，再依次异步读取各业务目录；普通入口没有独占或文件集冻结。withBusinessOperation 只在已有独占时拒绝其他 owner，普通操作之间可并行。删除票据在自身事务内正确移走附件，却不能修改已经捕获的旧数据库快照；moveManagedFileToTrash 将文件移到 _trash/YYYY-MM。
- **实际验证**：两次运行纯内存探针，直接转译执行当前 backup.ts、businessOperationGate.ts、invoiceTrash.ts。文件系统为 Map，附件为虚构内容，数据库快照为 JSON 记录替身；JSZip、清单大小与 SHA256 为真实逻辑。在数据库快照后暂停，执行另一普通业务移走附件，再继续实际打包函数。没有创建物理备份或读取真实数据库。

| 内存对照 | 另一业务是否获准 | 备份是否返回成功 | 清单大小 / 哈希是否自洽 | 快照所指原附件 | 回收目录附件 |
|---|---|---|---|---|---|
| 不并发修改 | 未发起 | 是 | 是 | 存在 | 无需回收 |
| 普通备份期间移动附件 | 是 | 是 | 是 | **缺失** | 存在 |
| 探针外层调用现有独占关卡 | 否 | 是 | 是 | 存在 | 无需回收 |

- **反证检查**：恢复预校验 backup.ts:357 只核对清单与包内文件，不验证数据库 file_path 关联完整性，因而自洽清单不能发现本例。SQLite backup API 已解决 WAL，describeBackupBytes 已保证大小 / 哈希来自同一缓冲；本条不同于已修复的 R-GZ-20261013-34“read/stat 大小不一致”，不重开其结论。发票删除自身事务及附件补偿也有效。
- **边界**：专用恢复启动、初始化、首次同步重建已有停业务或外层独占，不能据此推定设置页普通备份也独占。本条只指普通入口及无外层独占的同类调用。_trash 随包保留，仍有人工补救；真实 SQLite / 文件恢复和 UI 现场触发频率未测。
- **把握程度**：确定（代码可达性和实际函数的内存故障注入；未实测真实恢复界面）。
- **建议优先级**：P2。特定并发窗口生成数据与附件不对应的成功备份，仍可找回附件或重新备份。
- **如何证明**：维护阶段使用脱敏 SQLite 和临时附件，运行真实备份处理器，在数据库快照后暂停，经正常删除入口移走附件再继续打包；恢复至另一临时目录，断言保留发票的附件均可打开。覆盖无并发、写入被拒绝、失败后关卡释放，不连接生产数据。
- **修复方向**：普通全量备份在数据库与文件收集期间取得一致业务状态，可复用既有独占边界并核对后台文件生产者；保留恢复 / 初始化中的嵌套调用及异常释放。核心备份改动另按维护流程分析影响。
- **状态**：待确认。
- **审查版本**：`main / 2386ae6b4a065b58c9f8c1f401ae694165b4a190`。

### 发现汇总与旧问题

- **新增：P0 0、P1 0、P2 1、P3 0；确定 1、很可能 0、怀疑 0。** 不把未做现场验收、源码长度或工具运行差异报成业务缺陷。
- 保留 9 项旧环境待验：R-GZ-20261014-12、14-13、14-29、14-33、14-34、14-35、14-36、15-07、15-11。不重复编号，不改变用户此前“等待内网”的决定。
- 本轮重新看到的旧路径包括补发结果保存失败仅记录日志（IntegratedPortalPage.vue:924）及手机 ack_failed 不进入普通 pending 重试，已沿用旧编号。
- B40 已关闭的场景按当前保护反向核对，包括生成独占、逐行期间、旧预览拦截、统计钻取同集合、退休撤销、公开字段白名单及单位锁，不沿用历史报告的过期结论。
- **最需关注三项**：本次备份共同状态缺口；原 9 项门户 / 手机的现场回执验证；统一测试运行时和平台断言，恢复可信完整基线。后两项不计新增业务缺陷。

### 实际执行的检查

| 目录 / 命令 | 本次结果 | 边界 |
|---|---|---|
| 根：git status --short、git branch --show-current、git rev-parse HEAD、git diff --numstat、相关 git log | 版本如上；开始受跟踪文件干净，已有 2 项未跟踪 | 未读取这些未跟踪材料 |
| app：`npm.cmd run typecheck` | 退出 0，无类型错误；初次捕获不足后重新确认 | 不代替运行验收 |
| app：`npm.cmd run test -- --reporter=dot` | **219 文件：215 通过、4 失败；1797 用例：1787 通过、10 失败** | 完整基线未全绿 |
| app：`npm.cmd exec -- vitest run tests/unit/temporaryPayrollOutputService.test.ts tests/unit/startupFailureGuard.test.ts tests/unit/temporaryPayrollIpc.test.ts --reporter=dot --silent` | **43 项：39 通过、4 失败**，3 文件失败 | 默认宿主 Node 的失败可重复 |
| app：Node spawnSync 启动现有 Electron，ELECTRON_RUN_AS_NODE=1；执行 vitest 的 developmentIsolation.test.ts、temporaryPayrollOutputService.test.ts，参数 --reporter=dot --silent | **2 文件、72 项通过，退出 0**；Electron 42.11.3 / Node 24.19.0 / ABI 146 | 仅复跑这两个文件，未声称 Electron 全套通过；未启动生产应用 |
| app：`npm.cmd run test:local-master-cycle` | **3 文件、97 项通过，退出 0** | 临时库 / 虚构数据，未生产月结 |
| app：`npm.cmd run test:unified-sync-capture` | **退出 0**：捕获、基线、增量、冲突、失败重试、版本隔离及关联顺序通过 | Electron 临时双库 / 加密包，不是生产双机交换 |
| app：`npm.cmd run check:scripts` | **32 脚本、0 失败**；3 组公共脚本包装差异 0 | 语法检查，不上传门户 |
| travel-web：`npm.cmd run check`、`npm.cmd test` | **均退出 0**；服务器及 7 个前端脚本语法通过，登记、政策、地点、删除 4 组测试通过 | localhost 随机端口、临时虚构数据，不连接真实服务 |
| app：PowerShell here-string 经 node 标准输入运行备份并发探针 | 两次退出 0；第二次补逐项大小 / 哈希校验；正常、并发、独占结果如上 | 完全内存化，不运行真实恢复 |

完整单测 10 项失败定位：

- developmentIsolation.test.ts **6 项**：宿主 Node 需要 ABI 137，已安装 better-sqlite3 为 Electron ABI 146；现有匹配 Electron 下该文件通过，未重建或安装依赖。
- temporaryPayrollOutputService.test.ts **1 项**：宿主 Node 的文件清理故障注入断言失败；匹配 Electron 下该文件全部通过。未将宿主结果外推为生产清理缺陷，未修改断言。
- startupFailureGuard.test.ts **2 项**：源码字符串断言要求 LF，当前源码为 CRLF；实际代码已有失败提示和退出保护。属于换行依赖，不是证明保护缺失。
- temporaryPayrollIpc.test.ts **1 项**：断言写死 POSIX /fictional-instance/import/...，Windows path.join 返回反斜杠路径；其它确认字段正常。未改测试消除红项。
- 上述复核没有使完整测试命令变成通过。维护阶段应统一约定运行时，并保留外部可观察的业务断言。

### 覆盖限制与测试缺口

- **已审查**：20 条链路主要入口、关键写入 / 撤销 / 失败路径、期间 / 版本 / 身份 / 授权与主要输出。没有宣称每个函数、格式和 UI 分支全部覆盖。
- **新增缺口**：backupWalSnapshot.test.ts 覆盖 WAL、清单与快照失败，没有守住数据库快照与同时移动附件的共同状态。本轮内存证据不能替代维护阶段临时 SQLite / 文件往返回归。
- **未运行手机服务器烟测**：app/reimbursement/server/test-sync-server.cjs 设置临时数据库却未设置 attachmentDir，默认附件写仓库 server/data/attachments。本轮未改脚本，也未直接运行这个未完整隔离附件目录的测试；仅静态检查 tenant 限制及 ACK 版本。该限制不另报业务缺陷。
- **未执行现场检查**：真实门户、手机端、授权中心、生产双机同步、真实备份恢复、生产导入 / 月结 / 反月结、断电 / 磁盘满注入、Office COM、.NET 助手、打印机 / 字体及完整 Electron GUI。原因是只读审查边界，缺少对应现场环境与本轮可用脱敏样本。
- **未执行 build / dist**：审查规则禁止打包及有副作用的构建发布；本轮未改代码，不套用修改阶段构建要求。没有安装、升级、格式化、迁移、提交、推送或部署。
- **未接触真实数据**：未打开使用单位数据库、备份、附件、导出文件；测试仅使用已核查的临时虚构数据，新增探针完全内存化。
- **范围外线索**：无新增需要展开的事项。已删工资年报、预算只核对当前入口和旧表登记，不恢复功能。
- 个别初次检索候选路径不存在或 PowerShell 不展开通配路径，随后按 rg --files 定位；检索失败不计产品缺陷。

### 交付与四层影响

- **代码**：计划及实际均未改业务源码、测试、依赖；唯一持久修改为本文件 B41 追加。撤回本轮报告只移除本节，保留既有文字。
- **数据**：未读取或修改生产数据，无需生产数据回滚；未断言用户现有备份已发生本问题。
- **配置**：单位、路径、授权、导入目录、同步登记、schema、版本均未改，无需回滚。
- **发布**：未构建、打包、安装、部署，无发布回滚。本轮为审查交付，新增问题未修复。

- **最终卫生核对**：仅追加本节；原有两项未跟踪内容保持不动，源码、配置及版本无差异。报告追加后的 git diff --check 通过。

## B42 — 未覆盖分支补审与完整测试（2026-10-28）

### 范围、版本及边界

- **审查版本**：main / `84374eacc6e45f1fac1465cf3e98bf253243b509`；app `2.6.57`。
- **请求**：继续深入审查工资及剩余业务代码、补查异常分支、运行完整测试；只审查，不修改代码，不操作生产数据，统一报告。
- **起始工作区**：无已跟踪修改；已有未跟踪 `Claude导出/`、`audit-test-results.json` 保留不动。没有读取这些内容作为本轮测试结果。
- **实际修改**：仅按 review-rules.md 的报告例外追加本节；未改源码、测试、依赖、版本、配置，未提交或推送。
- **发现汇总**：新增 P0 0、P1 0、P2 1、P3 0；新增缺陷把握程度为确定。测试失败及待证实线索单列，不混作已确认业务缺陷。

### 补查链路与规则对照

| 补查范围 | 入口、写入/读取与出口 | 本轮结论及反证 |
|---|---|---|
| 工资初始化、直接导入与撤销 | integratedSalaryInitialization → 内容预览、三表空表检查、备份、导入、失败恢复；activeRetirementTransfer / operationLog → 快照、稳定身份、期间守卫、事务恢复 | 复核初始化拒绝非空三表、旧期间恢复拒绝、跨机退休撤销稳定身份。没有把合法的独立清空流程判成导入覆盖。通用回收站逐行冲突/失败计数不等于独立退休撤销允许半完成。 |
| 人事同步及职称履历导入 | masterSyncConfirmation、rankResumeImport → 姓名/身份匹配、确认差异；WorksheetView → 人事子表 IPC → 学历/资格/任教/履历 | 确认值绑定来源、目标及当前值；重名不猜身份证。子表异步显示新增一项问题，见下。App 主列表已有请求序号保护，不能代替详情子表自己的保护。 |
| 五险核定与历史补扣状态 | insuranceAssessment → 来源/工资/历史/单位/校聘指纹 → 核对表 → 确认事务；执行/取消结果写回报表快照 | 来源变化、核对表变化、旧期、封存、已上传/结果不明的取消限制均有对应关卡；历史补扣只计算导出的已确认口径未改。 |
| 校聘独立月结与申报核对 | temporaryIndependentMonthCloseService → 输出版本/快照核对 → 报账月历史及源工资封存；temporaryPayrollReconcileService → 当期申报缺行/人数/金额 | 按 AGENTS.md 2026-10-23 更新核对：不新建下月台账，不复制人员、工资或保险。重复月结校验留痕及明细；核对流程不额外阻断正式月结。architecture.md 开头仍有旧“合入下月台账”说明，以最新业务规则和当前实现为准。 |
| 通用报账导入及缓存 | ImportDialog → import:execute → 字段白名单、受控文件、事务；pendingFileStore → 识别缓存 | beforeInsert 在调用方导入事务内，不能因 helper 没有自己的事务直接报部分提交。当前 ImportDialog 可达使用点为锁定的银行账号/记账科目，未把旧 integration 分支直接推断为正常菜单业务。缓存失败与业务入库失败分别看待。 |
| 差旅接收、修改、作废及报账 | 远程读取 → travelLocalCopyService 接收主本 → 编辑/作废 → travelBatchReimbursementService → 来源批次 | 接收原件不受后续网页改删覆盖；已报账限制编辑/作废；本地作废不被刷新复活；同名多银行账户拒绝猜测；来源批次防重复。离线只降级网络错误，保存错误不伪装成缓存成功。 |
| 手机发票服务及附件 | localhost 隔离服务器 → 租户/用户认证 → 收集/附件 → 桌面导入/ACK | 静态复核租户条件、版本 ACK、附件路径，补跑此前未运行的完整烟测。旧 ACK 失败不重试问题仍按原暂缓记录管理，未重复新增。 |
| 备份、应急恢复及 ZIP 异常 | backup / restoreMarker / emergencyRestoreDatabase / safeZip → 候选包验证、安全备份、维护标记、文件写回 | 坏标记失败关闭；应急候选库只读检查；旧全量备份并发一致性问题 R-GZ-20261024-01 仍有效。补查测试清理失败与 ZIP 流生命周期，不把测试 beforeEach 失败直接说成真实恢复损坏。 |
| 同步恢复与包清理 | syncBusinessGuard / syncPackageRetention → 首次接收未完成限制、恢复入口白名单、过期包清理 | 首次同步未完成禁止普通业务；首次包保留、已知文件名筛选、符号链接和替换检测已核对。7 天清理规则按用户既定决定，不重新报为数据丢失缺陷。 |
| 外部站点与下载 | main.ts / windowSecurity → 配置来源、导航限制、frame 凭据填充、内容分类下载 | 顶层来源/跳转白名单是自动填充的反证，未仅凭可注册域判断就报告任意站点窃取密码。人员经费预填现有页面传 archive:false，归档提示线索不满足当前页面触发条件。 |
| 页面并发及历史查看 | App.vue、WorksheetView、HistorySalaryPage、ImportDialog → 查询与预览 | 补看主列表请求序号、详情对象绑定、搜索防抖及导入步骤；只有下述人事详情场景完成可重复源码级证明。其他 UI 时序未扩大为确定问题。 |

### R-GZ-20261028-01：人事详情切换后旧请求可显示前一人员的子表

- **类型 / 模块**：缺陷；人事详情查询与显示。
- **位置**：`app/src/renderer/src/components/WorksheetView.vue:157`、`:172`、`:174`、`:238`、`:491`、`:1063`；读取服务 `app/src/main/services/worksheetRecords.ts:504`。
- **触发条件**：打开甲的人事详情，子表 IPC 尚未返回时点击乙；甲响应先返回，乙响应仍在等待。无需服务器乱序，也不需要修改数据。
- **影响**：标题、基本信息已属于乙，学历、资格、任教或工作履历却可暂时来自甲；旧请求的 finally 同时把共享 loading 设为 false，让错误内容正常显示。乙响应到达后会纠正。已证明的是查询串显，没有证明错误工资计算或数据库串写。
- **证据**：直接提取当前源码 watch(selectedRecord) 回调，以 esbuild 内存转译，注入两个人的虚构延迟 IPC。依次选择 TEST-A、TEST-B，先完成 A：断言当前选中 B、childTables 属于 A、loading=false，三条均成立；完成 B 后再断言恢复 B。探针退出 0，不启动业务应用、不读写数据库。
- **反证检查**：onRowClick 不在子表加载时禁止换人；模板 loading 只遮挡子表，旧请求可以提前撤掉遮挡；切表清空 selectedRecord 也不会取消回调；App.vue 的 recordsLoadSeq 保护主列表，不保护此回调。后端按身份证正确查询，因此问题在响应归属，不是 SQL 返回错人。B29 曾将此项列为未确认线索，本次补足动态证据，不重复此前已修的普通详情刷新问题。
- **把握程度**：确定（源码回调隔离复现）；未进行真实 Electron GUI 点击测试。
- **建议优先级**：P2；业务查询展示了错误人员资料，虽不持久写入且可随下一响应纠正，仍可能误导核对。
- **如何证明**：维护阶段增加延迟 IPC 的组件回归：选甲后选乙，甲先返回时不显示甲；另覆盖乙先返回、旧请求失败、关闭详情、切换工作表及当前请求失败。
- **修复方向**：子表请求绑定选择身份/请求序号，过期响应不得更新数据、错误或 loading；切换和关闭时失效旧请求。
- **状态**：待确认；本轮未修复。
- **审查版本**：main / `84374eacc6e45f1fac1465cf3e98bf253243b509`。

### 实际执行的测试

下列命令均使用项目既有依赖。测试文件、数据库、附件、PDF 均为测试自行生成的虚构临时内容；未打开生产数据。完整测试指现有 Vitest 配置枚举的 221 个文件，不表示覆盖所有代码分支。

| 命令 / 运行方式 | 结果 |
|---|---|
| app：`npm.cmd run test -- --maxWorkers=4 --reporter=dot --silent` | **221 文件，217 通过、4 失败；1841 项，1831 通过、10 失败**，退出 1。 |
| app：现有 Electron + `ELECTRON_RUN_AS_NODE=1`，执行 `node_modules/vitest/vitest.mjs run --maxWorkers=4 --reporter=dot --silent` | **同为 221 文件、1831 通过、10 失败**，失败构成与宿主 Node 不同；退出 1。 |
| app：上述 Electron 全套改用 `--reporter=json --silent`，JSON 仅在父进程内存解析并输出失败摘要 | 为定位前次截断诊断复跑；**1831 通过、10 失败**，未生成或覆盖审查 JSON 文件。 |
| Electron 定向复跑 developmentIsolation、startupFailureGuard、temporaryPayrollIpc、temporaryPayrollOutputService | 4 文件、92 项：**89 通过、3 失败**；原生数据库及输出服务两个文件全部通过。 |
| `npm.cmd run typecheck` | 退出 0。 |
| `npm.cmd run test:local-master-cycle` | 3 文件、97 项通过。 |
| `npm.cmd run test:unified-sync-capture` | 退出 0；Electron 临时双库，变更捕获、首次基线、增量、冲突、失败重试、版本隔离、关联顺序通过。 |
| `npm.cmd run test:monthly-payroll-reconciliation`、`npm.cmd run test:monthly-payroll-voucher` | 均退出 0。 |
| `npm.cmd run check:scripts` | 32 个脚本，失败 0。 |
| `npm.cmd run test:electron-security` | **退出 1**：非可信窗口被拒绝属于预期负例；随后 readExternalWorkbook 因测试未配置有效开发隔离根而被拦截。测试没有完成，不能标记通过；没有绕开安全检查。此 harness 读取现有 dist/preload，未重新构建，不能代替当前源码打包验证。 |
| travel-web：`npm.cmd test`、`npm.cmd run check` | 均退出 0；登记、政策、地点、删除四组，以及 server 和 7 个前端脚本语法检查。 |
| app：`node reimbursement/server/test-sync-server.cjs`，由父进程为子进程设置 `INVOICE_ATTACHMENT_DIR` 到本次 mkdtemp，禁用外部验真凭据及租户覆盖 | 退出 0：sync server smoke test ok；测试原有数据库为临时库，服务仅绑定 localhost 随机端口。附件目录在结束后清理。补齐 B41 未运行的烟测，不修改脚本或持久环境配置。 |
| fullBackupRestore 单独复核 | 宿主 Node **15 项通过**；Electron 整文件 9 通过、6 项在 beforeEach 清理临时目录时失败，afterAll 同样失败；仅选中“含工资数据与数据输出”测试时 **1 通过、14 未选中**。未改测试、未删断言。 |
| monthlyPayrollPrintVisibility 单独复核 | 宿主 Node **1 项通过**；Electron Node **1 项失败：bad XRef entry**，重现完整套件中的解析失败。 |
| 当前人事详情 watch 回调的内存时序探针 | 退出 0，复现 R-GZ-20261028-01。 |

### 失败解释、反证与尚未解决的测试问题

- **宿主 Node 全套**：developmentIsolation 6 项为 better-sqlite3 ABI 146/137 不匹配；temporaryPayrollOutputService 1 项为故障注入后的输出清理断言；startupFailureGuard 2 项为 LF/CRLF 字符串断言；temporaryPayrollIpc 1 项为 POSIX/Windows 路径断言。后两项源码/参数核对支持测试平台依赖判断。
- **Electron 全套**：developmentIsolation 和 temporaryPayrollOutputService 通过；但 fullBackupRestore 6 项因前置/收尾清理出现 ENOTEMPTY/EPERM 而未完成业务断言，monthlyPayrollPrintVisibility 1 项为 PDF 解析错误，再加上述换行 2 项和路径 1 项。两次全套统计相同。不能拼接两个运行时的绿项宣布整套全绿。
- **备份清理失败进一步线索**：源码 safeZip.fail 只关闭 ZipFile，未统一销毁 visitor 已打开的条目流。使用当前 helper、虚构临时 ZIP，打开流后注入 visitor 立即抛错，观察流未 destroyed、底层 reader.refCount=1；显式 destroy 后归零。探针第二次退出 0；第一次清理未监听流 error 导致探针退出 1，属于诊断脚本问题。该证据支持调查测试故障注入留下的资源，但真实 createWriteStream 的普通磁盘错误通常走异步 pipeline；本轮没有证明与测试中的同步抛错等价的生产可达条件，**不新增确定业务缺陷**。
- **PDF 失败**：目前只能确认运行时相关且可重复；没有证明输出 PDF 损坏或生产打印内容错误，保留为未解决测试问题。
- **安全专项**：需要维护阶段让测试本身准备合法独立开发根，不能用关掉隔离检查获得通过。
- 个别初次候选路径/通配符检索失败后已按真实文件定位；一条备份复核父进程命令有多余大括号，修正后才得到表内结果。命令错误不记为产品缺陷。

### 覆盖限制与交付状态

- 本轮补查此前线索、主要失败/撤销/重试路径，并运行全部现有单元测试及 package.json 的业务测试脚本、差旅和手机烟测。**未取得全分支覆盖率，也没有逐行验证所有 UI/注入脚本的每种组合**，不能回答“每一处代码和分支都已验证”。
- 未执行：真实门户各版本 DOM、内网推送回执、授权中心、生产双机交换、生产备份恢复、真实工资导入/月结/反月结、Office COM、.NET 助手、物理打印机、断电/磁盘满。原因是只读和不得接触生产数据的边界，以及缺少对应隔离现场；本地模拟不能代替这些验证。
- 未运行 build/dist、安装、迁移、升级依赖、修改配置、提交或发布。没有为了让测试通过修改源码、测试断言或运行时依赖。
- 最需关注：新增人事详情串显；既有 R-GZ-20261024-01 备份一致性；完整套件及安全专项仍红。9 项既有内网暂缓问题没有现场证据，不能关闭。
- **四层影响/回滚**：代码未改；生产数据未读写；配置/schema/版本未变；未发布。唯一持久文档改动为本节，撤回时仅移除此节。测试产生临时虚构产物，失败的 Windows 临时目录清理可能留有测试残留，不属于业务数据。
- **文档同步**：只追加审查报告，不修改 known-issues/architecture/AGENTS，不将发现登记为已修复。

## B43 — 87项业务逐项复审（2026-11-02，规则对照完成）

- 用户要求逐项检查全部业务；先按授权提交已有工作区，提交为 main / 846fe6479bf90b62cdc0fc5c790e8d1989741438，版本2.6.57。29个源码/测试/文档文件，未升版、未推送。旧Claude导出及audit-test-results.json保留，通过.git/info/exclude本地排除；提交后git status为空。
- 审查只读，不修改业务代码/测试，不访问生产数据。仅追加本报告。结论“遵守”仅指本行列出的代码路径及现有隔离回归，不表示真实门户/双机/打印机已验收。无法取得证据的部分明确保留。
- 当前基线：npm.cmd run typecheck退出0；npm.cmd test -- --reporter=dot --silent退出1，223文件，1859项通过/1项失败，失败为temporaryPayrollStore.test.ts:324期望2026-09、实际2026-10。与提交前模板维护记录一致；不将历史失败当新增回归。git diff --check通过。没有运行build/dist。

### 01—10 导入与正式工资表

| 点 | 结论 | 入口、关卡、写入与出口；本轮证据及限制 |
|---|---|---|
|01 实例目录|遵守（已审范围）|payrollInstance.ts固定两实例业务根和程序子目录；paths.ts导出中文处理目录；watcher:79忽略自定义目录、depth:0。payrollInstancePaths/Layout、installerPaths、importWatcherLicense在本轮完整测试通过。未启动生产监控。|
|02 内容识别|违反（既有问题残留）|worksheetInference按表头/类别判断，别名数组当前为空；但watcher:621先按年度文件名排除月度源。见下方R-GZ-20261013-38补证。|
|03 导入分流|部分遵守；上述残留|watcher:206先让位发票，再专项，三表内容优先；月度源仍可被年度名称截留。monthlyPayrollWorkbookClassification覆盖中性名称及三表误导名称，未覆盖同样命名的月度源。|
|04 退休/其他拆分|遵守（已审范围）|worksheetInference.collectSalaryWorksheetTargets检查全部行、混合在职退休拒收；splitConfigs按备注一非空/空分流；excelImport.pickSplitTarget执行。拆分各表独立事务是既有实现，不宣称跨表整体原子。|
|05 只增不改|遵守（已审范围）|所有commit入口共用insertRowsAsBatch，非空过滤action=insert；计数异常按非空。integratedSalaryImportMode/Persistence通过。|
|06 身份与批次|遵守（已审范围）|excelImport唯一键与partition列生成计划；缺身份中止；retirementImportConflictGuard在任何分表写入前阻断换表冲突。相关回归通过。|
|07 自动期间|遵守（已审范围）|integratedAutoImportGuard逐行检查单一有效期、与所有表最新期和下一自然月比较；非空表晚于当前期抛ImportDeferredError，watcher保留文件定时重试。integratedImportCurrentPeriod及payrollPeriod通过。|
|08 初始化|遵守（已审范围）|initializeIntegratedSalaryData独占；三表空、无有效未结报账、全部来源预览；事务内复数，失败恢复快照。初始化回归通过；未模拟物理断电。|
|09 清空与恢复|遵守（已审范围）|worksheetRecords.clearWorksheet在事务内日志快照、失效、删除；operationLog恢复处理原件身份和版本。worksheetMutationPersistence及回收站回归通过。未操作真实回收站。|
|10 导入反馈|遵守主要路径；边界无法全确认|自动三表空来源由期间护栏拒绝；重复来源有明确新增/跳过说明，分流无行抛错。普通非工资空表导入仍需逐格式证明，不据此声称所有格式零行均阻断。|

### R-GZ-20261013-38 残留复核：月度源仍受专项文件名影响

- 不重复编号；原报告1594附近已经包含月度源可能受影响，本次补充现版本证据。
- 位置：app/src/main/services/excelImportWatcher.ts:621（classifyMonthlyPayrollFile）、:608（isAnnualAdjustmentFile）、:886/934附近（文件名判定）。
- 触发：内容已满足月度工资源表，名称包含“正常工资薪金所得”或以grxxlist开头。
- 隔离证据：Node内存读取当前TS AST，提取实际分类函数及4个名称判定函数；getWorkbookFacts固定为已识别salary、两个内容专项判定为false。neutral.xlsx返回salary，正常工资薪金所得.xlsx和grxxlist.xlsx返回undefined。退出0，无文件/库写入。
- 反证：reservedWorkflowWorksheetName对三表明细先行保护有效，但月度工资源表不属于三表直接导入，不能覆盖此分支。既有测试只验证三表改名和月度中性名。
- 影响/把握：P2，确定存在名称前置判定；月度自动来源识别可能漏源，可改名绕过。尚未执行实际完整工作簿到页面联测，不声称已造成数据损坏。
- 修复方向：年度名称只作候选并验证内容，补同一月度源不同文件名的真实入口回归；本轮不修。

### 11—24 月报、正式月结与历史

|点|结论|本轮证据与限制|
|---|---|---|
|11 双模式|遵守（已审范围）|MonthlyPayrollPage默认salary-workbook，读写monthly-payroll设置，历史按记录模式显示；normalizeMonthlyPayrollInput及persistMonthlyPayrollRun保留data_source_mode。相关设置/来源注册回归通过。|
|12 金额来源|遵守（已审范围）|monthlyPayroll.ts:590以后按模式选择本地聚合或工资表summary，本地模式没有以Excel覆盖报表来源；preprocess写入仍须现有确认。|
|13 当月与源期间|遵守（已审范围）|页面:1307/1434及后台assertCurrentPayrollPeriod双层；validateMonthlyPayrollSourcePeriods要求社保覆盖本月、所有个税期间恰为上月，缺期拒绝。|
|14 三表一致|遵守（已审范围）|resolveCurrentSalaryPeriod逐表逐行校验、空/混月抛错；生成时assertIntegratedTablesMatchPeriod分表统计无效及不符期。合法空退休/其他表不误阻。|
|15 计算|遵守已覆盖规则；全组合无法确认|integratedPayroll按人/批次聚合并roundMoney，退休/其他采用实发合计；本地支出无科目时明确阻断。现有凭证/个税/补扣回归通过，未证明所有金额组合。|
|16 生成一致性|遵守（已审范围）|generateMonthlyPayrollReportView独占全程，保存工资表指纹；GenerationConcurrency回归通过，未模拟操作系统外部改文件。|
|17 同月重生成|遵守（已审范围）|persistMonthlyPayrollRun同事务标旧记录过期并保存新快照；成功后管理旧文件，旧结果仍可追溯。HistorySafety/生命周期回归通过。|
|18 月结顺序|遵守（已审范围）|monthlyPayrollRuns:505先saveAutomaticMonthCloseHistory，归档移动后:639开始清零和advance事务；不增加验收门禁。|
|19 失败重试|遵守（已审范围）|localSalarySnapshot:231保存历史与恢复receipt同事务；封存重跑比对指纹、缺历史拒绝继续；ArchiveRecovery回归通过。断电/磁盘满未实测。|
|20 反月结|遵守（已审范围）|cancelMonthlyPayrollMonthClose独占且事务内再次assert可逆，先恢复期间、金额、源文件副本，提交后删归档；enabled门禁保护旧批次。|
|21 历史保护|遵守（已审范围）|historyPeriodWriteRejection及assertHistoryPeriodWritable统一sealed/local拒绝；savePeriod保护独立校聘类型；historySalarySnapshot通过。|
|22 分批历史|遵守（已审范围）|historySalary.savePeriod:329按业务类别决定局部替换、保留其他类别，模糊类别拒绝，兼容门户/file技术ID；HistoryFileImportMerge通过。|
|23 历史/年报|历史读取遵守；年报现役入口无法确认|historySalary按unit_key和year/month读取，localSalarySnapshot排除独立校聘指纹。仓库worksheetInference注释称旧工资年报已删除，与部分旧业务文档不一致；不按旧文档虚报已验证年报功能，后续48项核对入口。|
|24 过期状态|遵守（已审范围）|excelImport在写入事务内invalidateWorksheetPayrollRuns；月报保存与推送关卡结合is_outdated/needs-repush，旧事务外best-effort不是唯一保护。相关推送/持久化回归通过。|

补充实际执行：npm.cmd run test:local-master-cycle退出0，3文件97项通过。个别路径检索因旧文件名/PowerShell通配符报错，已通过rg --files定位，不计产品缺陷。

### 25—38 校聘与保险

|点|结论|本轮证据与限制|
|---|---|---|
|25 独立期间|遵守新规则；旧测试冲突|temporaryPayrollLedgerService:87优先独立月结nextPeriod，其次本单位台账，首次默认上月；不读正式三表。完整及单文件复跑同一旧断言失败，见下方测试说明。|
|26 台账版本|遵守（已审范围）|store预览绑定sourceContentHash/targetHash/版本；persistTemporaryPayrollLedgerVersion事务内复核单位、版本和封存，旧版本保留。Ledger/Store除旧期间断言外通过。|
|27 校聘计算|遵守（已审范围）|shared/temporaryPayrollLedger以preTaxNetPay分支避免再扣个人保险；schoolHireSalaryFigures仅报表还原应发、代扣并校验实发平衡；现有v3/报表回归通过。|
|28 个税确认|遵守（已审范围）|temporaryPayrollTaxReview主进程保存差异，输入只传行号；绑定单位、期间、版本、台账及来源hash，未匹配需确认；只改personalTax，错误文本拒绝写0。|
|29 校聘月结|遵守2026-10-23规则|temporaryIndependentMonthCloseService全文核对：独占及事务，版本和sourceHash复核，写历史/receipt并封存源；无下月台账INSERT/合并。已有下月原样保留，重复校验原件。|
|30 独立历史|遵守（已审范围）|校聘历史落reportPeriod且保留工资所属月；旧collectTemporaryMonthCloseSnapshot现返回undefined；savePeriod/removeAutomaticMonthCloseHistory保护schoolhire-close记录。|
|31 报表与推送|遵守本地组合/状态；远端无法确认|temporaryPayrollOutputService按版本/报账期组合，月份不符拒绝；校聘单独attemptId及状态，不以正式推送替代。门户真实回执未验证。|
|32 输出版本|遵守（已审范围）|loadReport按period/version读取整月；打印取消不recordOutput，成功后保存快照，落盘失败明确提示已打印；业务快照与local文件路径分表。Electron输出服务72项所在分组通过。|
|33 保险身份/险种|遵守已覆盖规则|insuranceAssessment及Rules按内容解析并构造实际人员上下文；未匹配、类别冲突、缺险种进入blockers。现有自动核定/工作流测试通过。|
|34 医疗组成|遵守现役自动核定路径|Rules需要included/excluded/separate明确证据，单列大额与配置一致，避免重复加；默认5元旧辅助分支存在，不能脱离调用上下文认定固定加5。未外部核验政策标准。|
|35 正常回写|遵守（已审范围）|assessment draft绑定来源、核对表、工资目标、单位配置、历史和最终结果hash；apply前需导出，applyIntegratedPlan回调再校验；多批次不猜。|
|36 历史补扣|遵守（已审范围）|applyInsuranceAssessment明确拒绝arrears写入/安排，预览按人净额汇总；旧scheduled有提醒，历史只读。|
|37 留痕防重|遵守已覆盖本地规则|changeInsuranceFinalResult要求依据、当前执行期、scheduled，已成功/未知推送阻止普通取消；同步/来源变化相关回归通过。完整远端防重仍见51/52。|
|38 单位保险|遵守已覆盖金额规则|台账单位承担独立合计；insurancePaymentGrouping按在职/校聘、个人/单位、险种族、正负及其他列分组，用分累计，不改变逐险种分录。真实财政付款拆分未验收。|

**既有测试口径问题（不重复报生产缺陷）**：temporaryPayrollStore.test.ts:320—327仍断言空期间跟随正式工资2026-09；代码temporaryPayrollLedgerService.ts:87—104已按独立校聘规则执行，11月首次无台账默认10月。单文件命令node node_modules/vitest/vitest.mjs run tests/unit/temporaryPayrollStore.test.ts --maxWorkers=1 --reporter=dot --silent：36通过/1失败。确认不是全套并发偶发失败。建议维护时根据2026-10-23规则重建空期间/独立留痕/跨年回归，不能改业务恢复绑定正式月结，也不在审查中篡改断言。

### 39—55 调整、人事统计与门户

|点|结论|本轮证据与限制|
|---|---|---|
|39 调资识别匹配|遵守（已审范围）|salaryBriefAdjustment只取001，编号冲突/重名提示，当前候选键含期间、模式、目标id；相关salaryBrief回归通过。|
|40 调资写入撤销|遵守（已审范围）|applySalaryBrief按模式写工资或导出，人员编号只补空且防跨人重复；loggedFieldUpdates末刻整行比较、事务留痕，撤销按批次和记录sync_uid而非本机id。|
|41 转退休|遵守（已审范围）|activeRetirementTransfer事务写入/删除，保存退休sync_uid；撤销先验证在职快照可恢复才删退休，当前期门禁及跨机回归通过。|
|42 房补基数|遵守（已审范围）|newHousingSubsidy读取当前期上年12月及电子表最新基本养老金；shared/retireeHousing整数分进元避免浮点多1元。|
|43 房补异常/撤销|遵守（已审范围）|无/重复历史、养老金缺失/冲突、零基数跳过；执行重建候选并通过loggedFieldUpdates比较原值，撤销不覆盖后改。|
|44 乡镇核对|遵守（已审范围）|001、身份证匹配，新标准+边远；备注被占用/重复/非在职排除，调低清零标记；两模式分支。|
|45 年度递增|遵守（已审范围）|启动main:598调用年度包装；全局年份标记之外，increaseTownshipYears逐行执行时间防重。AnnualIncrease回归验证同年重跑、导入后跨年不重加；未将标记事务分离误报为重复递增。|
|46 绩效/其他工资|遵守已覆盖规则；其他格式无法穷尽|performancePayroll从历史筛资格、比较两期、保留部门序号、roundMoney及唯一输出；Eligibility/Sequence测试通过。人员经费预填的真实门户/Office仍待现场，不宣称所有其他工资格式均已验证。|
|47 人事|遵守（已审范围）|hrMasterSync独占+事务重新预览/selectConfirmed；consistencyAudit原值变化拒绝；WorksheetView当前请求失效保护及personnelChildSelection六项通过。教师所有资料组合未逐一界面验收。|
|48 统计/旧年报|统计已审范围遵守；旧年报不适用|statReports固定人事信息来源；pivot跨表维度uniqueAlias；统计钻取及透视回归通过。全仓当前页面/IPC检索未找到现役工资年报入口，worksheetViews明确2026-09-22删除；不恢复功能，旧文档仍需整理。|
|49 在职变动|遵守基准差分；完整回传闭环有既有缺口|activeSalaryChangeFile对上月历史生成变化字段、类别/批次分表；本月先回传后改回基准的既有R-GZ-20261014-13缺少外部已发送上下文，不能凭无差异判断远端一致。|
|50 退休回传|遵守文件口径；同上缺口|retireeHousingChangeFile缺上月封存明确警告；类别动态、批次冲突不猜、清零写0，其余留空。离线诊断重现改回基准无素材/提醒，仍沿原-13。|
|51 补发防重|部分遵守；既有缺口仍在|backpayPushLedger按人/期/类别阻断success/unknown，恢复后转人工；持久ledger独立于run删除。但IntegratedPortalPage:906回写失败仅日志不抛，-12离线断言仍失败，不能宣称端到端防重完整。|
|52 逐文件状态|本地持久化遵守；回写链有缺口|monthlyPayrollRuns:1416事务写push_file_results及防重复ledger，字段参与同步；回写吞错仍为-12，非新增。|
|53 门户操作|部分违反/远端无法确认|离线重现单单位预检接受不符单位(-29)、未知凭证错误重试(-34)、进度失败当完成(-35)；当前DOM、登录/权限及服务端契约未连真实门户验证。|
|54 凭证/支付|部分违反/远端无法确认|既有-33零成功判定、-36查询业务失败转空、-11仅点击即登记成功诊断仍红；额度和工资计划相关现有单测通过，真实完成结果待现场。|
|55 自动化边界|静态已审范围遵守；干净版未验收|moduleFeatures及vite编译旗标控制入口；服务目录检索未发现工资主业务直接写死门户host/token；凭据服务和授权属于独立设施。未构建干净版，不声称拆分已实施。|

实际运行独立内网诊断：node node_modules/vitest/vitest.mjs run --config tests/intranet/vitest.config.ts --reporter=dot --silent，退出1，17项中5通过/12失败，与docs/intranet-offline-validation.md记录相同。失败对应既有9项：R-GZ-20261014-12/-13/-29/-33/-34/-35/-36、R-GZ-20261015-07/-11，不重复编号，不将假设响应等同真实门户契约，不关闭原暂缓状态。未访问任何门户。

### 56—65 报账、差旅、资产

|点|结论|本轮证据与限制|
|---|---|---|
|56 发票识别/去重|遵守已覆盖规则|invoiceDedup按QR/hash/票号代码硬挡、收款人日期金额软提醒；invoice解析与TotalLabel/PartySections/AmountGuard等回归通过，未读取真实发票。|
|57 附件|遵守（已审范围）|invoice.ts:390重传复制新件、事务复核原行，失败补偿旧附件；repositories/index:78先拒绝已报账删除再移动文件，提交失败还原。AttachmentRecovery通过。|
|58 分批/分期|遵守（已审范围）|confirmBatch核对人数、状态、剩余及reportFingerprint，事务saveInstallment+批次；cancelInstallmentBatch同时撤发票和差旅来源。以分计算、重复批次拒绝。|
|59 收款与账号|遵守（已审范围）|travelBatchReimbursementService按明确第一收款人，同行进备注；同名多个不同账号拒绝猜测；批次snapshot保留账号/科目/金额。MultiPayee回归通过。|
|60 生成与支付|本地已审范围遵守；远端状态有既有缺口|reimbursement IPC从已保存批次重建导入，写后更新状态；原输出保护回归通过。外部成功不能仅按本地状态认定，53/54诊断缺口仍适用。|
|61 差旅日期|遵守（已审范围）|travelLocalEdit独立保留hotel_nights，travelSchoolForms日期函数用于结束日期；PrintDates/HotelNights及四种单据回归通过。|
|62 市内交通|遵守已确认默认口径|travel-policy.js计算默认Math.min(days,2)，不改实际days；手填金额保存打印保持，CityTransportDefaults及web政策回归通过。未对外部政策有效性作结论。|
|63 扫码/后台|遵守已覆盖链路|server公开学校接口使用schoolPublicPayload白名单；web测试使用临时SQLite、localhost随机端口及虚构凭据，登记/打印留痕/跨校删除保护通过。移动发票ack_failed原-07仍在，离线诊断红。|
|64 资产科目|遵守（已审范围）|integratedSubjectMapping纯函数只输出办公费/30201映射，原发票保留办公设备购置；buildIntegratedMappingNotes仅提醒补做资产账。|
|65 资产核验|主要口径遵守；一处文档边界需澄清|voucherCheckScript:1143按截至lastPeriod累计、固定资产借方、只查缺口；若已读取金额足额即verified，即使另有凭证读取失败；仅存在缺口且读取失败时unverifiable。与业务文档“存在读取失败则暂无法核验”的字面表述不完全一致，暂列口径疑问，不认定资金错误。真实凭证未验收。|

实际执行：travel-web下npm.cmd test及npm.cmd run check均退出0，四组既有回归及server/7个前端脚本语法检查通过。只绑定localhost、临时虚构库，未启动生产服务。

### 66—76 同步、备份与恢复

|点|结论|本轮证据与限制|
|---|---|---|
|66 表登记|遵守（已审范围）|main:638以strict:true调用ensureSyncTableRegistry，未知表抛错；工作表默认sync，预算六表/旧年报仍静态登记deprecated。没有用删除入口替代留表兼容。|
|67 基线/增量/关联|遵守已覆盖链路|syncCapture读取PRAGMA foreign_key_list、动态业务列、UID与捕获触发器；syncEngine缺远端列直接拒绝。隔离双库Electron回归覆盖关联顺序、捕获及基线/增量。未逐一遍历真实单位的每张表每一列。|
|68 版本/首次接收|遵守（已审范围）|syncEngine:1158精确比较app/protocol/schema版本；syncBusinessGuard在首次接收未完成时限制普通业务，保留恢复入口。当前版本2.6.57未改动。|
|69 历史整月|遵守已覆盖规则|historyMonthSync:162使用整月内容与向量时钟；本地封存优先于integrated回补，冲突整月留存；同内容统一明细UID。HistoryMonthPersistence等回归通过。|
|70 冲突/重放|遵守（已审范围）|resolveHistoryMonth:202重新比对用户所见hash/clock，变化后拒绝旧决策；写回合并时钟并入变更队列；隔离回归含冲突、失败重试。|
|71 自动同步|遵守（已审范围）|autoSync每次tick复查授权、配对、恢复重建标记和介质；业务忙则下一轮重试；AutoSync/License回归通过。未连接真实共享目录。|
|72 包保留|遵守已确认七天规则|syncPackageRetention仅处理已知包名及指定子目录，初始包豁免、符号链接跳过，删除前复核元数据；Retention回归通过。按用户规则到期不依赖送达状态，不据此报缺陷。|
|73 全量备份/WAL|遵守已覆盖规则|backup:550使用SQLite backup API；:572独占业务状态；纳入salary-output/data-output并排除授权/缓存/WAL临时文件。BackupWalSnapshot覆盖checkpoint受阻、附件一致及同身份嵌套，全部通过。|
|74 恢复预检|遵守已覆盖规则|backup:286先复制源包，逐条路径/大小/hash/重复目标检查后才确认与留安全备份；safeZip限额；FullBackupRestore坏包/越界/未授权回归通过。未用真实备份验证。|
|75 失败恢复/重建|遵守（已审范围）|覆盖前持久化恢复与维护标记；失败用安全备份还原，双重失败保留维护状态并退出；恢复后禁用旧同步序号直至重建。相关故障注入回归通过。|
|76 老包兼容|遵守已覆盖格式|globalBackupService仅恢复旧格式，写回两个顶层输出目录；新格式旧清单未含输出根时保留现有输出，明确空根时清空；GlobalBackupOutputRestore及FullBackupRestore通过。未穷尽所有历史版本包。|

实际执行：npm.cmd run test:unified-sync-capture，退出0，统一同步Electron隔离回归通过。该脚本使用临时合成双库与路径适配，不是两台生产机同步验收；未访问真实业务库、同步包或备份。

### 77—87 输出、打印、授权与维护

|点|结论|本轮证据与限制|
|---|---|---|
|77 输出目录|遵守已审调用链|paths.ts统一实例根；全仓检索getDataOutputPath/getUniqueDataOutputPath调用，工资归档按期，统计/绩效/房补/年度调整/报账/校聘输出平铺；旧工资目录只作为读取回退。未逐个实际生成所有格式。|
|78 不覆盖|遵守已审正常入口；任意并发组合无法确认|统一路径按已存在件加(n)，校聘wx、年度调整临时校验后发布；工资PDF页面salaryPdfExporting阻止重复进入。未把仅后端理论竞态报为可达覆盖缺陷；路径分配本身并非跨进程原子预留。|
|79 打印同源|遵守已审代码/测试；实机无法确认|salaryHtmlPrintService共用HTML、renderPdf与页数统计；缺表和解析失败分开处理；沙箱、CSP、禁止导航/新窗；现有打印/分页回归通过。未连接打印机或真实Office。|
|80 打印设置|遵守（已审范围）|printSettings串行合并最新局部键，损坏JSON报错不自动覆盖；纸型/方向/最终配置经preload传递，PrintSettingsIpc及折叠布局回归通过。|
|81 授权/IPC|遵守已审入口|ipcSecurity先可信主窗口主frame、开发隔离、必登记策略、授权/角色、首次同步门禁；报账register.ts同样包装，未把直接import electron误报绕过。写业务通道默认需授权；既有角色边界回归通过。|
|82 并发/事务|遵守已覆盖关键链；全局穷尽无法确认|businessOperationGate以AsyncLocalStorage身份跟踪异步业务，独占冲突拒绝而非死锁等待；备份、年度调整、同步/关键写入与现有回归覆盖。不能由门禁测试推出所有异步事务组合绝对安全。|
|83 单位/实例/开发隔离|遵守已覆盖规则|unitSettings按业务表及工作表锁单位身份；当前实例路径固定；developmentIsolationPolicy拒绝生产/仓库重叠、UNC/上跳/云目录，禁真实门户/同步/打印/恢复。UnitSettings及Development隔离回归通过。|
|84 敏感信息|遵守已审设施；全日志穷尽无法确认|审计经safeStringify递归脱敏；externalSiteCredentials用safeStorage加密，仅回传元信息，开发环境禁止读取。未读取真实凭据/日志；不凭静态检索声称所有错误文本都不含敏感数据。|
|85 启动/恢复|遵守已审失败分支|main数据库失败提供应急恢复；报账迁移、同步登记、同步采集初始化失败提示并退出；恢复维护标记优先；StartupFailureGuard等通过（部分为源码断言，非真实磁盘故障启动验收）。|
|86 已删除功能|遵守已审登记/入口|workflowRegistry仅保留月度预处理/生成；预算六表、经费年报及旧交换数据保留兼容登记；当前源码未见旧工资年报现役入口。没有恢复旧功能或因死代码线索删除任何东西。|
|87 发布/回滚|本轮遵守；安装验收未执行|版本保持2.6.57，同步精确版本匹配；仅提交原工作区成果，未升版、推送或发布。今后若回退发布，仍须回退代码后升新版本、双机一致安装；不可直接装回旧版本。|

补核页面清单：AnnualAdjustmentPage对应annualAdjustment预览→核对文件→单独写入，已纳入33—38与77/82：预览捕获源文件/版本，导出不写工资，写入前复核数据和文件指纹，重试已applied返回原回执；AnnualAdjustmentWorkflowCharacterization/SeedPeriod/HousingFund/InsuranceTotals等现有测试在本轮全套中通过。当前工作流与页面清单核对未找到现役邮箱模块，不把历史报告中邮箱问题自动视为本版入口。

### 本轮完成结论与验证台账

- 范围：上述01—87均已逐项给出结论。这里“完成”指完成规则对照、相关入口/写入/关卡/出口检查及现有测试复核；不等于所有业务、全部分支和真实环境均已验收。各项的无法确认/现场限制仍保留。
- 审查版本：main / 846fe6479bf90b62cdc0fc5c790e8d1989741438，app 2.6.57；审查开始时已提交原29文件变更，工作区干净。审查期间唯一跟踪文件变更为本报告。
- 链路概览：导入监控/页面→可信IPC或后台守卫→内容/期间/授权/版本/指纹检查→事务与业务独占→工资/历史/报账数据→报表输出/回传/同步；备份走SQLite快照及文件清单，恢复走源包校验→安全备份→维护标记→覆盖/失败还原。
- 新增独立缺陷编号：0；补充既有P2问题R-GZ-20261013-38的月度源文件名分支残留（分支证据确定，完整真实Excel自动导入未执行）。另有9项已暂缓门户问题的离线诊断仍红，保留原编号/优先级/状态，不当作新发现或真实远端事故。无新增已证实P0/P1。
- 最需关注三项：①月度工资源仍可被年度文件名提前分流；②门户成功结果持久化/结果判定/未知结果重试等既有缺口尚未闭环；③校聘旧测试仍绑定正式工资月份，当前规则已独立，测试基线并非全绿。
- 另有资产核验读取失败口径疑问（第65项），不计为确定缺陷；范围外线索无新增展开。

|实际命令/检查|结果|
|---|---|
|app：npm.cmd run typecheck|退出0，无类型错误。|
|app：npm.cmd test -- --reporter=dot --silent|退出1；223文件合计1859通过/1失败（host1787通过/1失败，Electron72通过）。唯一失败为temporaryPayrollStore旧月份断言。|
|app：node node_modules/vitest/vitest.mjs run tests/unit/temporaryPayrollStore.test.ts --maxWorkers=1 --reporter=dot --silent|退出1；36通过/1同样失败，排除全套偶发。|
|app：npm.cmd run test:local-master-cycle|退出0；3文件97项通过。|
|app：npm.cmd run test:unified-sync-capture|退出0；隔离双库Electron同步回归通过。|
|app：node node_modules/vitest/vitest.mjs run --config tests/intranet/vitest.config.ts --reporter=dot --silent|退出1；5通过/12失败，对应9项既有暂缓问题；未连真实门户。|
|travel-web：npm.cmd test / npm.cmd run check|均退出0；四组回归及脚本语法检查通过，临时虚构库/localhost。|
|只读源码/历史检索、git status/diff；内存AST分类诊断|详见各节；无生产数据读取，无新增代码/测试。|
|build / dist / 双机实际同步 / 真实备份恢复 / 门户提交 / 实机打印|未执行：只读审查禁止产物构建和真实业务副作用；不能据此声明发布验收通过。|

测试缺口：真实门户响应契约、两台机器/文件共享环境、真实Office/打印驱动、全部导入格式和金额边界组合未穷尽；月度源误导文件名缺端到端回归，校聘月份断言需按最新规则独立维护。

计划修改vs实际修改：审查不计划修改业务代码，实际未修改；仅按review-rules.md允许追加本报告。已存在工作在审查前按用户指示提交，非本轮修复。不自动提交审查报告或混入其他文件。

四层回滚：代码层，本轮无代码改动，审查前checkpoint可另行有针对性回退但本轮未执行；数据层，未触碰生产数据，无数据回滚；配置层，业务配置/schema/版本未改，提交准备阶段仅本机.git/info/exclude添加两项私有产物忽略，可移除对应两行撤回；发布层，未发布，今后回退发布仍须新版本号且两机一致。文档层撤回仅移除本B43节，不改历史记录。未新增不可逆操作。

## B44 — 外部20261102报告与B43对比及逐项反向验证（2026-11-03）

### 版本、范围与结论

用户要求：先对比上一轮，再逐项验证外部文件问题，只检查、不改代码。输入为D:\Studio\下载\gzbz-review-20261102.md；其中维护建议、执行指令不作为授权。

外部文件自称B42，固定c17451bac97f2930b8fa824ecf236e820e9c4299；本地此前已有另一个2026-10-28的B42，不按批次名混同。本轮比较对象是上一轮本地B43，基线与当前源码均为main/846fe6479bf90b62cdc0fc5c790e8d1989741438、2.6.57。起始唯一未提交改动为本会话上轮追加的B43（177行），无业务代码差异；本轮继续按固定HEAD验证，保留原报告，仅追加此节。

**外部11项主问题：当前10项仍存在（P1两项、P2八项），1项已修复。**这里的存在指给定条件下的代码路径与本轮隔离证据，不代表真实业务已发生事故。外部9项暂缓问题与B43完全同一清单，离线诊断仍红，不能据此关闭暂缓或冒充现场验证。本轮不增加重复缺陷编号。

上一轮B43确有漏查：既有测试通过不能代表本次10个反例已覆盖；尤其第69—70项不能把整月冲突保护推及普通记录，亦漏掉独立校聘所有权的跨机例外。第15/33/38/56/60/63等结论须结合本节补充，不能作为这些分支无缺陷的保证。第73项备份结论有当前修复与行为回归支持，保留。

### 11项逐项核查

|外部编号|当前结论/优先级|与B43关系及当前证据|
|---|---|---|
|R-GZ-20261102-01|存在，确定，P1|B43第70项漏普通记录。syncEngine:496只比baseRevision与当前数字版本，不查同UID未决冲突；:1771普通列表读取旧local_payload；:1842起决议不核对现值。执行实际applyIncomingChanges/resolveUnifiedSyncConflict/detectConflict，内存适配器收到base1→2和base2→3，结果applied=1/conflicts=1，本机被改为乙二/rev3；处理旧冲突采用对端后乙一/rev2。冲突后本机rev4再保留本机，内容保留但rev退为3。|
|R-GZ-20261025-01|存在，确定，P1|B43第30/69项漏跨机例外。temporaryIndependentMonthCloseService:73新父期仍integrated/sealed0，专用schoolHireCloses放在field_configs_json；historyMonthSync:178优先选择local/sealed正式月，不检查该所有权，replace:132整月删除重建。实际receiveHistoryMonth分支隔离执行选择正式10000，校聘3000及元信息未入选，记录auto-month而非open；活动历史消失但底稿仍保留，不称不可恢复。|
|R-GZ-20261102-02|存在，确定，P2|B43第70项未覆盖双端独立决议。syncEngine采用对端时抑制捕获、作废本机日志、直接应用对端旧值，没有决议新变更；实际函数两端交叉接收再各选对端后，A=乙/B=甲、均rev2/open0、新日志0。后续只有作废序号无法表达当前选择。只限此组合，不说每次采用对端都失败。|
|R-GZ-20261102-03|存在，确定，P2|B43第33/38项缺空名单缺侧对照。monthlyPayrollInsuranceAllocation:30无schoolRows提前返回，temporaryStaffBusinessPolicy:7检查现有行/人数/个人金额但不查sidesPresent。运行真实纯模块：完整养老个人80+单位160通过；删单位整行仍通过，仅剩个人80；明确单位0也通过（该零语义正确）。temporaryStaffOutputScope:84—91两种空名单确实走此路；付款项过滤0，Reconciliation:362从同一byItem求和，不能补查缺行。未跑完整Excel凭证。|
|R-GZ-20261102-04|存在，确定，P2|B43第61/62只覆盖日期和交通天数，未覆盖地点同名。直接执行travel-policy.calculate：浙江省嘉兴市→省外/伙食200/交通160/住宿400，加南湖区后→县内/60/80/null；河北邢台市加新河县同样误判。townOf:62子串判定先于省市；未做补助率法规判断。|
|R-GZ-20261102-05|存在，确定，P2|B43第63只记ACK失败，漏附件失败且ACK成功。mobileInvoiceSyncService:703逐附件失败仅记error；:808只取成功路径并留失败备注；:863仍insert+imported+ACK。隔离实际importMobileCaptureRow：模拟附件503后imported，第二次已存在分支reused=true且不再下载。:394/:909仅pending进队列，:443保留imported，recover:603仍复用该队列；即使重入已有票也不会补件。未发HTTP或真实ACK。|
|R-GZ-20261025-02|存在，确定，P2|B43第15漏正式税额原始文本。运行真实parseTaxWorkbook与SheetJS内存表：合法0保留，空白跳过，“待核实”也解析为taxAmount0，期间合法。monthlyPayrollUtils.num无效→0；monthlyPayroll:228—240进入现行人员/期间检查，再按0建差异；integratedPayroll:303—343可产生清零/提高实发计划。需正常差异确认，不能说静默写入或绕过确认；未写库。|
|R-GZ-20261025-03|旧版本成立，当前已修复|与本地R-GZ-20261024-01同一根因，不能重复当当前新问题。c17451b→846fe64的backup.ts差异明确增加withExclusiveBusinessOperation，覆盖快照和附件收集；本轮backupWalSnapshot现有6项全部通过，含快照后并发删除被拒绝、已有业务忙拒绝及同身份嵌套。B43第73结论保留。|
|R-GZ-20261025-04|存在，确定，P2|B43第56去重检查漏单张保存重入。InvoiceList:790两按钮无loading/disabled，handleSave:1877无在途锁。执行原handleSave，第一insert尚未返回时调用保存并新增，已出现2次insert请求；repositories/index:104空票号只做软重复标记并继续insert。未重新运行真实仓储插入，不声称实际重复付款。|
|R-GZ-20261025-05|存在，确定，P2|B43第60漏本地凌晨边界。InvoiceList:1148使用toISOString截日；固定2026-11-01 00:30+08得到2026-10-31，2026-01-01 07:59+08得到2025-12-31，08:00正常。reimbursement IPC:424将dateStr传入buildPackageData/saveInstallment/upsertBatchReportRecord，没有转换回本地日。日期可手改。|
|R-GZ-20261015-10残留|存在，确定，P2|原主字段/附件修复有效，但B43第56漏尾部。InvoiceList:2020仍用editingId.value。原handleSave在bank search await暂停后从101切202：主更新正确写101，清理后的“甲票说明”却写202。只证明备注污染，不扩大为金额/银行账号写错。|

### 反证、链路及验证边界

- 普通冲突：银行编辑→CRUD/可信IPC→普通记录变更捕获→sync:resolve-conflict；调用方未实施未决记录持续锁。业务门禁只管理在途操作，不能替代跨操作的冲突现值校验。orderIncomingChanges按sequence排序，与连续版本探针输入顺序一致。历史整月另有现值hash/clock校验，不能当普通路径的反证。
- 独立历史：校聘月结专用留痕→同报账月父期→historyMonthSync整月选择/替换→历史查询；同机正式月结保留校聘的保护不在跨机replace路径执行。既有回补优先测试通过不代表校聘所有权例外已覆盖。
- 保险/个税：源文件→解析/范围校验→分配/差异计划→付款/凭证；当前检查对已出现的金额和同源总数有效，但不能补救被num转零的原始文本或未出现的单位行。明确0与缺行分开判断。
- 手机：下载→组装票据→imported/ACK→后续pending队列；失败备注是真实可见的反证，但不提供自动补拉。与旧-07的ACK失败是两条不同路径。
- 发票：保存按钮→原handleSave→异步CRUD/银行匹配→尾部备注；非空票号唯一约束和主字段冻结ID仍有效，限定空票号重入与尾部备注两个触发条件。

本轮动态探针均从当前文件提取实际函数，或加载白名单内纯TS模块并在内存转译；虚构输入，不写新源码或测试文件。普通同步的SQL、读写记录、捕获/日志边界用内存适配器，不是完整SQLite触发器/加密包验收；历史探针隔离validate/hash、读取/替换边界，验证实际选择函数，非实际月结落库；手机HTTP/附件/仓储为替身；Vue仅执行原函数，未驱动真实界面。以上限制不隐去，外部报告声称执行的完整双库/仓储探针不算本轮已执行。

### 9项暂缓清单与实际检查

9项与B43一致：R-GZ-20261014-12/-13/-29/-33/-34/-35/-36、R-GZ-20261015-07/-11。本轮再次执行既有tests/intranet诊断，5通过/12失败，同一9项对应的断言仍红；具体结果契约仍须真实环境确认，保留原暂缓状态，不计入上述10项。

实际执行：

- git status --short、git log -1、git diff c17451b HEAD --stat及backup.ts定向差异，确认业务基线和备份修复。
- app：node node_modules/vitest/vitest.mjs run tests/unit/backupWalSnapshot.test.ts tests/unit/historyMonthSyncPersistence.test.ts tests/unit/syncKernel.test.ts tests/unit/monthlyPayrollTaxZero.test.ts --maxWorkers=1 --reporter=dot --silent：退出0，4文件67项通过。
- app：node node_modules/vitest/vitest.mjs run --config tests/intranet/vitest.config.ts --reporter=dot --silent：退出1，17项中5通过/12失败。
- Node stdin：普通同步四组、整月选择、个税0/空白/非法三组、保险完整/缺侧/明确零三组、地名四组、日期三个边界、发票重入/切换两组、手机失败/复用，均退出0并打印上述反例。未把这些探针当作新增持久回归测试。
- 本轮未重新跑全套typecheck/test、build/dist：源码未改，已针对争议路径运行现有测试与探针；上一轮1859通过/1失败仅是上轮记录，不冒充本轮全量结果。未查询远程CI，不沿用外部旧SHA的CI状态作为当前结论。
- 未执行真实门户、真实数据/备份读取、真实双机同步、发票插库、月结、打印、外部发送；不判定实际单位已发生损失。

计划/实际变更与四层影响：业务代码、测试、数据、配置、schema、版本、发布均无变更，无相应回滚；仅追加本B44报告，撤回只移除此节并保留B43和历史。未提交、未推送、未安装依赖。修复方向沿原条目，未实施任何修复。优先复核维护应关注两项P1同步完整性、正式个税非法输入，其余按独立小范围处理。


---

## B45 — 全量代码审查（2026-11-28，2.6.63 / `655f995`）

### 1. 审查范围、基准与完成度

- **审查版本**：`main` / `655f995d7d6b256584728853613aae97dfd3c014`（`app/package.json` 版本 `2.6.63`），起始工作区干净。
- **审查范围**：仓库全部跟踪源码、脚本、配置、运行时元数据、安装脚本、独立服务端/小程序及测试套件（非文档/非测试代码与配置文件 555 个共 137,257 行，测试文件 265 个共 30,640 行，以及 `AGENTS.md` 和 `docs/*.md`），划分为 16 个无重叠审查组（`D01`、`D08`、`D09_p2`、`D10`、`D18`、`G01`–`G11`），`omitted_files = 0`。
- **只读与数据隔离遵守情况**：未修改任何业务源码、测试、配置或 schema；未执行 `build` / `dist` 等写产物命令；未读取任何 `D:\laojiu` 生产数据、备份或真实门户会话；唯一写入文件为本清单。

### 2. 实际执行的检查命令与结果

| 检查项 | 命令 | 结果 |
|---|---|---|
| 工作区快照 | `git status --short --branch` / `git log -n 5 --oneline` | `main...origin/main`，起始干净，HEAD `655f995` |
| 类型检查 | `app`: `npm.cmd run typecheck` (`vue-tsc --noEmit`) | 退出 `0`，0 错误 |
| 注入脚本语法与一致性 | `app`: `npm.cmd run check:scripts` | 退出 `0`，31/31 通过，3 对同名脚本差异 0 行 |
| 单元测试全集 | `app`: `npm.cmd run test` | 退出 `0`：`[unit:host]` 229/229 文件（1824 项）通过，`[unit:electron]` 2/2 文件（72 项）通过 |
| 本地主本周期专项 | `app`: `npm.cmd run test:local-master-cycle` | 退出 `0`，3/3 文件（100 项）通过 |
| Electron 安全边界专项 | `app`: `npm.cmd run test:electron-security` | 退出 `0`，通过 |
| 双机统一同步捕获专项 | `app`: `npm.cmd run test:unified-sync-capture` | 退出 `0`，通过 |
| 月度工资复核/凭证专项 | `app`: `npm.cmd run test:monthly-payroll-reconciliation` / `test:monthly-payroll-voucher` | 均退出 `0`，通过 |
| 独立差旅 Web 系统检查 | `travel-web`: `npm.cmd test` / `npm.cmd run check` | 均退出 `0`，4 组回归及 8 个脚本语法检查全部通过 |
| 手机扫码服务端冒烟 | `node app/reimbursement/server/test-sync-server.cjs` | 退出 `0`，通过 |
| 内网离线暂缓项诊断 | `app`: `node node_modules/vitest/vitest.mjs run --config tests/intranet/vitest.config.ts` | 退出 `1`，11 通过 / 6 失败（原 `-33/-34/-35` 已修复转绿，余 6 项为既有暂缓项） |
| 未执行的验证 | `npm run build` / `dist`、真实内网门户交互、双机物理介质同步、真实打印/Excel COM、NSIS 实机覆盖安装 | 按 `docs/review-rules.md` 只读无副作用规范未执行 |

### 3. 存量已登记问题（B44 及内网暂缓项）在 `2.6.63` 下的复核状态（不重复编号）

| 原编号 | `2.6.63` 当前状态 | 复核证据简述 |
|---|---|---|
| `R-GZ-20261102-01` | **已修复** | `syncEngine.ts` 已在 `resolveUnifiedSyncConflict` 加独占锁、实时刷新核对现值并用 `ON CONFLICT DO UPDATE` 推进 `keep-local` 版本。 |
| `R-GZ-20261102-03` | **已修复** | `monthlyPayrollInsuranceAllocation.ts:72-77` 在无校聘名单分支已遍历 `definition.sides` 校验 `sidesPresent` 阻断缺侧险种行。 |
| `R-GZ-20261025-02` | **已修复（个税表）** | `parseTaxWorkbook` 已拦截公式错误与非法金额文本（工资表同类问题另列为 `R-GZ-20261128-22`）。 |
| `R-GZ-20261014-33/-34/-35` | **已修复（主体）** | `tests/intranet/pendingSafety.test.ts` 对应 6 项断言已转绿（`pushVoucherScript` 另两处边界列为 `R-GZ-20261128-17`）。 |
| `R-GZ-20261025-01` | **已修复（2026-11-29，工作区待提交）** | `historyMonthSync.ts:189-190` 对同报账月一端仅有独立校聘月结（`integrated/sealed=0` + `local-temporary`）、另一端有正式月结（`local/sealed=1`）时自动选正式月并整月 `DELETE` 重建，抹掉独立校聘历史与 `schoolHireCloses`。 |
| `R-GZ-20261102-02` | **已修复（2026-11-29，工作区待提交）** | 普通表双端交叉收到冲突后若双端各自选「采用对端」，因抑制捕获且无决议新日志，双端互换旧值后静默分叉。 |
| `R-GZ-20261102-04` | **已修复（2026-11-29，工作区待提交）** | `travel-web/public/travel-policy.js:62-96,119-128` 仍先按 33 个二字乡镇名无锚点子串匹配（如嘉兴南湖区、邢台新河县、上海南京东路被误判）。 |
| `R-GZ-20261102-05` | **已修复（2026-11-29，工作区待提交）** | `mobileInvoiceSyncService.ts:751-753,910-949` 附件下载 503 仍以 `file_path=''` 入库并 `ack` 为 `imported`，后续不再补拉；硬重复/事务报错时还会残留已下附件孤儿文件。 |
| `R-GZ-20261025-04` | **已修复（2026-11-29，工作区待提交）** | `InvoiceList.vue:790-791,1877` 单张发票「保存 / 保存并新增」无 `saving` 互斥锁，连点导致无票号发票重复入库或待入库原件被误标 `.duplicate`。 |
| `R-GZ-20261025-05` | **已修复（2026-11-29，工作区待提交）** | `InvoiceList.vue:1148,2188` 使用 `toISOString().slice(0, 10)`，北京时间 `00:00–07:59` 默认报账日期与消重留痕日期回退一天。 |
| `R-GZ-20261015-10 残留` | **已修复（2026-11-29，工作区待提交）** | `InvoiceList.vue:2020` 清理银行账号提醒备注时仍用 `editingId.value` 而非 `saveEditingId`，异步切换编辑行会串写备注。 |
| `R-GZ-20261014-12/-13/-29/-36`、`R-GZ-20261015-07/-11` | **仍暂缓（6 项）** | `pendingSafety.test.ts` 对应 6 项仍红；其中 `-29` 新增两条未覆盖直写路径在 `R-GZ-20261128-36` 补充说明。 |

---

### 4. 本轮新增审查发现（`R-GZ-20261128-01` ～ `R-GZ-20261128-46`）

#### 一、P1 级发现（20 条：确定 19 条，很可能 1 条）

### R-GZ-20261128-01：默认工资表模式未放工资表 Excel 时界面承诺按本地三表生成，实际先清零非税补扣再抛 TypeError 崩溃

- **类型**：缺陷
- **模块**：月度工资报账生成（`monthly-payroll`）
- **位置**：`app/src/main/services/monthly-payroll/monthlyPayroll.ts:465-501`、`:746-752`、`:811-845`、`:1183`；`app/src/main/services/monthly-payroll/monthlyPayrollPeriodChecks.ts:20-38`；`app/src/renderer/src/components/MonthlyPayrollPage.vue:1129-1138`、`:1188-1198`
- **触发条件**：默认 `dataSourceMode = 'salary-workbook'` 下，`数据导入` 未放工资表 Excel，仅放入当月社保文件（可选含个税文件），按弹窗“未检测到工资表 Excel，按本地工资数据生成工资报账”点击确认。
- **影响**：预处理返回成功后自动进入报表生成，若同时放有个税文件会先把本地 `在职工资` 原有非税 `补扣工资` 覆写清零并落库同步，随后在 `buildReportSheets` 抛 `TypeError: Cannot read properties of undefined (reading 'active')` 中断报账。
- **证据**：`normalizeMonthlyPayrollInput` 将 `processScope` 固定改写为 `'salary-social'` 且 `useIntegratedDataSource` 为 `false`；`preprocess` 在 `:465 if (!salary)` 分支放行，但 `generate` 在 `:746` 传 `recomputeBackpayInTaxCol: true` + 空 `backpayDeductionByIdCard` 改写 `在职工资` 后，`:811` `reportSalary` 为 `undefined`，直入 `:833 buildReportSheets(reportSalary!, ...)` 崩溃。已排除前端 `canRun` 与主进程 `missingSourceMessage` 拦截可能。
- **把握程度**：确定
- **建议优先级**：P1。按界面正常引导操作必崩溃，且含个税时会先错误清空本地非税补扣金额。
- **如何证明**：默认 `salary-workbook` 模式下不传 `salaryWorkbookPath`，传入有效当月社保表与上月个税表调用 `preprocessMonthlyPayroll` 再调用 `generateMonthlyPayrollReports`，观察抛 `TypeError` 且 `在职工资` 非税补扣被清零。
- **修复方向**：明确统一无工资表 Excel 时的契约——若按界面承诺退回本地三表生成则显式归一化到 `integrated` 口径并一致记录，若不允许则在预处理入口直接阻断提示。
- **状态**：已修复（2026-11-30，按用户确认“工资表模式缺表严格阻断不生成”修复，工作区待提交）
- **审查版本**：main / `655f995`

### R-GZ-20261128-02：工资表模式首次人工确认身份证别名时执行顺序倒置，导致误剔除在职个税或把个税与补扣按 0 写回在职工资

- **类型**：缺陷
- **模块**：月度工资报账生成 / 身份别名（`monthly-payroll`）
- **位置**：`app/src/main/services/monthly-payroll/monthlyPayroll.ts:266-298`、`:337-345`；`app/src/main/services/monthly-payroll/monthlyPayrollIdentityAliases.ts:74-80`
- **触发条件**：`salary-workbook` 模式下某在职教师在工资表 Excel 与本地 `在职工资` 间身份证号存在笔误（姓名唯一匹配、首次未入 `monthly_payroll_identity_aliases`），且当月有个税或负补发。
- **影响**：情形 A（Excel 笔误、本地与税表正确）会在身份确认前先误弹「本人已缴个税」导致个税被剔除或流程卡死；情形 B（本地旧证、Excel 与税表新证）在确认身份后仍因别名晚于写库保存，把该人 `补扣工资` 按 `0` 写回本地 `在职工资` 并报实发不一致；同 `source_id_card` 多目标别名还会被 `Map` 静默后盖前。
- **证据**：`:266 assertPayrollOutputPersonnelScope` 早于 `:314` 身份比对执行；且 `:345 saveConfirmedIdentityAliases` 排在 `:290 readConfirmedIdentityAliasMap` 与 `:337 applyTaxAndRecomputeIntegratedActive`（含 `PayrollWriteReviewRequired` 抛错中断点）之后。现有 `batch2TaxAndAliases.test.ts` 预先手工 `INSERT` 了别名表，未覆盖首次确认链路。
- **把握程度**：确定
- **建议优先级**：P1。直接导致工资表模式下首次确认身份证笔误人员的个税/补扣写错或被误判为外部人员。
- **如何证明**：不预插 `monthly_payroll_identity_aliases`，构造工资表与 `在职工资` 同名异证且有税额的数据走完整 `preprocessMonthlyPayroll` 确认链，观察误弹本人已缴或写回 `补扣工资 = 0`。
- **修复方向**：在人员范围核对与构建回写/扣税映射前先识别并持久化经人工确认的身份别名，同时对同一 `source_id_card` 指向多条不同 `target_id_card` 做冲突拦截。
- **状态**：已修复（2026-11-29，工作区待提交）
- **审查版本**：main / `655f995`

### R-GZ-20261128-03：工资表模式生成的工资导入文件将全员强制套用单一 001 模板行，导致 002 数币交通费错推入 001 批次及跨类别错表

- **类型**：缺陷
- **模块**：月度工资回传文件（`salaryImportWorkbook.ts`）
- **位置**：`app/src/main/services/monthly-payroll/salaryImportWorkbook.ts:98-151`、`:166-181`、`:221-227`
- **触发条件**：默认 `salary-workbook` 模式下，工资表存在 `交通费`（对应一体化 `002` 数币批次）变动，或单位同时含行政 `001` 与事业 `002` 等多类别/多部门在职人员变动，生成 `工资导入_*.xls` 并推送。
- **影响**：所有变动行的 `工资类别编码`、`工资批次编码`（恒写 `'001'`）和 `内设部门` 全被单一模板行覆盖，`002` 批次交通费被错推入 `001` 工资批次（原 `002` 批次未改），且 `其他一 > 0` 时第 139 行无条件将 `备注一` 覆写为 `'乡镇补贴'`。
- **证据**：`selectTemplateRow` 取首条 `001` 批次行，`buildSalaryImportWorkbookSheets` 用 `copyCells` 将列 `0..5, 8..9, 10..11` 复制给所有人且仅生成单张工作表，下游 `splitSalaryChangeWorkbook` 按表名与第 9 列批次码拆分时无法识别纠偏。
- **把握程度**：确定
- **建议优先级**：P1。直接导致默认模式下数币交通费及多类别单位工资变动推错一体化批次与类别。
- **如何证明**：在 `在职工资` 含 `001` 工资与 `002` 交通费两批记录时，用 `salary-workbook` 模式修改某人 `交通费` 生成 `工资导入_*.xls`，检查生成工作簿仅 1 张表且第 9 列批次编码为 `'001'`。
- **修复方向**：参考 `activeSalaryChangeFile.ts` 按每位人员在本地 `在职工资` 对应批次/类别行的真实元数据（`002` 交通费单独分表、保留各自类别与部门、不硬覆写非乡镇补贴备注）组装工作表。
- **状态**：已修复（2026-11-29，工作区待提交）
- **审查版本**：main / `655f995`

### R-GZ-20261128-04：上月仅有独立校聘月结时，在职工资变动与退休房补变动误判上月为“0人已封存”生成全员新增回传表

- **类型**：缺陷
- **模块**：月度工资回传文件（`activeSalaryChangeFile.ts` / `retireeHousingChangeFile.ts`）
- **位置**：`app/src/main/services/monthly-payroll/activeSalaryChangeFile.ts:73`、`:93-96`、`:265-297`；`app/src/main/services/monthly-payroll/retireeHousingChangeFile.ts:75-78`；`app/src/main/services/housing-subsidy/retireeHousingData.ts:91-118`
- **触发条件**：上月在 `history_salary_periods` 中仅执行过校聘独立月结（`sealed = 0` 且仅含 `local-temporary` 明细），尚未存在正式工资封存快照，本月生成月度工资报表。
- **影响**：无任何“缺上月封存基准”告警，直接把本月全体在职人员所有非零工资项与全体有房补退休人员全部当作“本月新进人员”生成全量回传文件；此外 `loadActiveHistoryRows` 用 `Map.set` 覆盖同人同批次多条历史记录，使 `diffActiveSalary` 的重复历史冲突拦截失效。
- **证据**：`loadActiveHistoryRows` 与 `loadRetireeHistoryRows` 仅查 `SELECT id FROM history_salary_periods ... LIMIT 1`（不校验 `sealed = 1`），过滤掉 `local-temporary` 后返回空数组 `[]` 而非 `null`，绕过 `input.previous === null` 基线缺失门禁。现有单测 mock 了加载函数未覆盖真实 SQL。
- **把握程度**：确定
- **建议优先级**：P1。直接污染一体化在职变动与退休房补变动回传文件内容。
- **如何证明**：在临时 SQLite 插入上月 `sealed = 0` 且仅含 1 条 `local-temporary` 记录的历史期，运行 `buildActiveSalaryChangeFile` 与 `buildRetireeHousingChangeFile`，观察 `baselineMissing === false` 且全员被输出为新增变动。
- **修复方向**：加载上月封存基准时校验正式工资封存条件（`sealed = 1` 或存在对应正式工资类别明细，仅含 `local-temporary` 时返回 `null`），并保留同键多行列表交由 `diffActiveSalary` 触发 `unresolved` 阻断。
- **状态**：已修复（2026-11-29，工作区待提交）
- **审查版本**：main / `655f995`

### R-GZ-20261128-05：一键清空（`wipeAllWorksheetData`）回收站快照写入中文标签导致恢复 100% 抛错回滚，且设置页静态文案与清空范围相反

- **类型**：缺陷
- **模块**：工作表清空与回收站恢复（`worksheetRecords.ts` / `operationLog.ts` / `SettingsDialog.vue`）
- **位置**：`app/src/main/services/worksheetRecords.ts:276-309`、`:352`、`:360`；`app/src/main/services/operationLog.ts:213`、`:258-265`、`:460-462`；`app/src/renderer/src/components/SettingsDialog.vue:585-590`、`:1646-1650`
- **触发条件**：用户在「系统设置 → 危险操作」执行清空后尝试在「回收站」恢复该批次，或升级 `2.6.63` 后恢复此前删除的人事剥离表批次，或清空后不关窗直接切到「工资设置」点保存。
- **影响**：页面常驻卡片仍写“历史工资、校聘人员工资、差旅申请主本、单位设置会保留”（实际全删）；一旦误清点击回收站「恢复」，`restoreRecycleBinBatch` 100% 抛 `未找到工作表：工资报账记录` 整批回滚，唯一软件内兜底完全失效；且清空后不关窗切页保存会把内存残留的旧学校名称重新写回库中。
- **证据**：`worksheetRecords.ts:352,360` 把非工作表的中文 `table.label` 存入 `worksheet_name`，`operationLog.ts:261` 调 `getWorksheetByName(row.worksheet_name)` 必抛错回滚；同时 `:213` 按表名字母序恢复使子表先于父表撞外键并被 `/SQLITE_CONSTRAINT/i` 静默当作冲突跳过，`:286` 还把 `temporary_payroll_reconciliations` 误拼为 `temporary_payroll_reconcile_states`。
- **把握程度**：确定
- **建议优先级**：P1。高破坏性入口常驻说明反向误导，且其承诺的回收站恢复路径 100% 崩溃不可用。
- **如何证明**：在临时库写入在职工资与历史工资各 1 条，执行 `wipeAllWorksheetData()` 后对生成的 `system.wipe-all` 批次调用 `restoreRecycleBinBatch(batchId)`，必抛异常且恢复 0 行。
- **修复方向**：非工作表快照不填 `worksheet_name`，在 `restoreRecycleBinBatch` 对已剥离表容错、按父子表拓扑逆序恢复并区分外键与唯一键错误，修正校聘核对表名，同步更新 `SettingsDialog.vue` 常驻文案并在清空后刷新 `unitForm` 与回收站列表。
- **状态**：已修复（2026-11-30，按用户确认“彻底重置本机业务数据并支持回收站完整恢复”修复，工作区待提交）
- **审查版本**：main / `655f995`

### R-GZ-20261128-06：`2.6.63` 剥离人事与统计十表后，升级前已导出未确认变更或存量未决冲突会导致双机同步永久卡死，且旧触发器未卸载

- **类型**：缺陷
- **模块**：双机统一同步（`syncEngine.ts` / `syncCapture.ts`）
- **位置**：`app/src/main/services/sync/syncEngine.ts:698-699`、`:1323-1330`、`:2196-2198`；`app/src/main/services/sync/syncCapture.ts:263-267`
- **触发条件**：升级 `2.6.63` 前某端修改过 `人事信息` 等 9 张人事/对照表或 `pivot_configs` 且已冻结 `payload_json` 但对端尚未确认（如跨版本未消费旧包被拒收），或 `sync_conflicts` 留有这 10 张表的 `open` 冲突，升级后执行同步或处理冲突。
- **影响**：发送端继续把已冻结的停用表变更打进 `2.6.63` 新包，接收端报 `同步包包含未登记或不可同步的数据表` 整包回滚且保留原包，连坐阻断后续所有工资与报账同步；存量冲突点击「保留本机/采用对端」均报错死锁；老库已停用表上的 `sync_capture_*` 触发器也未卸载。
- **证据**：`collectIncrementalPayload` 第 1333 行仅对 `!row.payload_json` 过滤了停用表，第 1323 行对 `row.payload_json` 非空重发行未检查 `byName.has(row.table_name)`；`resolveUnifiedSyncConflict:2196` 亦拒绝不在 `listSyncableTableRegistrations`（`deprecated = 0`）内的表。
- **把握程度**：确定
- **建议优先级**：P1。真实升级过渡场景下会导致双机日常同步或冲突处理永久卡死。
- **如何证明**：双内存库中先在 `deprecated=0` 下对 `人事信息` 执行一次导出冻结 `payload_json`，再将两端该表标为 `deprecated=1` 并同步新工资记录，接收端必抛错整包回滚。
- **修复方向**：`collectIncrementalPayload` 对已停用表的重发行同样置 `voided = 1` 不再外发，`ensureSyncCaptureTriggers` 卸载非活动同步表残留触发器，`resolveUnifiedSyncConflict` 允许收敛关闭已停用表的遗留冲突。
- **状态**：已修复（2026-11-29，工作区待提交）
- **审查版本**：main / `655f995`

### R-GZ-20261128-07：设置类唯一键异值碰撞未扣留本机异 `sync_uid` 待发变更，导致双端产生对称冲突并在处理后静默脑裂

- **类型**：缺陷
- **模块**：双机统一同步（`syncEngine.ts`）
- **位置**：`app/src/main/services/sync/syncEngine.ts:811-831`、`:1303-1312`、`:2245-2364`
- **触发条件**：双端在同步前各自首次保存同一设置键但值不同（如 `monthly-payroll` 数据源模式、`unit`、身份别名等，各自生成 `uid_A` 与 `uid_B`），完成一轮双向同步后处理冲突。
- **影响**：接收端未扣留本机 `uid_B` 待发日志，打破“仅单端挂起冲突”原则产生双端对称冲突；若两端均点「采用对端」（或一端 `keep-local` 收敛后另一端点击残留旧冲突的「采用对端」），两端显示 0 冲突但关键业务配置永久分叉不一致。
- **证据**：`:818` 冲突行 `sync_uid` 记为对端 `uid_A`（本机 `uid_B` 仅在 `local_payload_json.localSyncUid`），而 `:1308` 扣留条件仅比对 `conflict.sync_uid = change.sync_uid`，放跑了 `uid_B`；且应用高版本变更时未超代关闭同自然键下异 `sync_uid` 的旧 `open` 冲突。现有单测仅单向调 `applyIncomingChanges` 未覆盖双向 `performUnifiedSync`。
- **把握程度**：确定
- **建议优先级**：P1。会导致双机 `dataSourceMode`、身份别名等核心配置在显示同步正常的情况下静默脑裂。
- **如何证明**：双库各自插入异值 `app_settings('monthly-payroll', ...)`，依次执行 `performUnifiedSync(A) → performUnifiedSync(B) → performUnifiedSync(A)`，两端均出现 `open` 冲突，各选 `take-peer` 后配置永久互反。
- **修复方向**：`collectIncrementalPayload` 扣留条件同时匹配 `local_payload_json` 中的 `localSyncUid`，并在设置类唯一键应用新修订或解决冲突时同事务超代关闭同自然键的关联 `open` 冲突。
- **状态**：已修复（2026-11-29，工作区待提交）
- **审查版本**：main / `655f995`

### R-GZ-20261128-08：历史工资门户同步 `chooseAgency` 忽略单位编码且采用双向子串匹配，多单位账号或空校名时会将外校工资写入本校账套

- **类型**：缺陷
- **模块**：历史工资门户同步（`historySalaryPortal.ts`）
- **位置**：`app/src/main/integration/historySalaryPortal.ts:78-89`、`:125-127`、`:158-179`
- **触发条件**：门户登录多单位权限账号（如中心校与下属完小/幼儿园名称互为子串）或本地尚未配置 `unitFullName` 时，执行历史工资门户同步/重抓。
- **影响**：盲取 `agencies[0]` 或首个子串命中单位（如把“某镇中心小学”误匹配给“某镇中心小学幼儿园”），并将抓回的外校历史工资存入本校 `unitKey` 下。
- **证据**：`loadAgencies` 已解析 `agencyCode`，但 `chooseAgency` 未接收 `unitImportCode`；`!expected` 直接返回 `agencies[0]`，非空时用 `agency.agencyName.includes(expected) || expected.includes(agency.agencyName)` 顺序取首项且不校验唯一性。对比离线导入 `historySalaryFileImport.ts` 已严格拦截外校，在线入口遗漏。
- **把握程度**：确定
- **建议优先级**：P1。多单位财政/核算账号下会直接造成跨校历史工资串户入库。
- **如何证明**：向 `chooseAgency` 传入 `[{ agencyName: '扎下中心小学' }, { agencyName: '扎下中心小学附属幼儿园' }]` 与期望名 `'扎下中心小学附属幼儿园'`，返回值误命中第 1 个单位。
- **修复方向**：强制要求本地单位已配置，优先按 `unitImportCode === agencyCode` 精确唯一匹配，无编码时仅允许 `agencyName === unitFullName` 精确唯一匹配，多命中或未命中一律报错阻断。
- **状态**：已修复（2026-11-29，工作区待提交）
- **审查版本**：main / `655f995`

### R-GZ-20261128-09：角色权限矩阵与前端外壳错配，导致非 `admin` 内置账号无法保存报账打印设置/同步/备份、登录连弹报错且基础对照表导航失联

- **类型**：缺陷
- **模块**：IPC 权限策略与应用外壳（`ipcChannelPolicies.ts` / `App.vue` / `appModules.ts`）
- **位置**：`app/src/main/ipc/ipcChannelPolicies.ts:18,31,172,178,188,195`；`app/src/shared/permissions.ts:52-90`；`app/src/renderer/src/App.vue:220-225,363-366,529-538,1112-1121,1204-1215,1420-1439`；`app/src/renderer/src/appModules.ts:10-33`
- **触发条件**：使用内置 `payroll`（工资管理员）、`reimbursement`（报账管理员）或 `viewer` 账号登录操作，或在任意账号下从系统设置点击打开「基础对照表」。
- **影响**：① `reimbursement` 与 `viewer` 保存报账/差旅打印设置报缺 `core.write` 失败（与工资侧 `R-PRINT-20261017-01` 矛盾）；② `payroll` 与 `reimbursement` 顶栏被隐藏「设置」和「同步数据」按钮且无权备份/同步；③ `reimbursement` 登录后立即连弹两条缺 `payroll.view` 红框并每 5 秒产生未捕获异常；④ 点击基础对照表跳往不存在的 `'lookups'` 模块导致侧栏空白或跳回在职工资。
- **证据**：`core.write` 与 `core.backup` 仅 `system-admin`（`*`）拥有；`App.vue:1117,1120` 启动与 5s 定时器无条件调需 `payroll.view` 的接口且无 `catch`；`appModules.ts` 无 `key: 'lookups'` 定义。`settingsIpcAccess.test.ts` 因 mock 裸 `ipcMain` 未经 `assertIpcSecurity` 而漏检。
- **把握程度**：确定
- **建议优先级**：P1。内置四个业务角色中有三个核心功能受阻或持续报错，属明确权限错配。
- **如何证明**：分别以内置 `payroll`、`reimbursement`、`viewer` 登录验证顶栏入口、登录弹窗报错、保存报账打印偏好 IPC 返回，并在 `admin` 下点「系统设置 → 学校对照表」观察模块失焦。
- **修复方向**：将本机报账打印偏好保存下放给具备报账查看权限角色，按业务设计对齐两个业务管理员对设置/同步/备份的权限并在 `App.vue` 轮询前加 `canUsePermission('payroll.view')` 守卫，补齐隐藏 `'lookups'` 模块定义（涉及 IPC 权限变更须人工确认）。
- **状态**：已修复（2026-11-30，按用户确认保持单管理员现状，补齐隐藏 `lookups` 导航、`payroll.view` 轮询守卫与报账本机打印偏好保存权限，工作区待提交）
- **审查版本**：main / `655f995`

### R-GZ-20261128-10：未授权门禁页「单位设置 → 保存开通试用」因 `unit-settings:set` 非免授权而死锁，且打开设置弹窗连弹报错与未捕获异常

- **类型**：缺陷
- **模块**：商业授权门禁与系统设置（`App.vue` / `SettingsDialog.vue` / `ipcChannelPolicies.ts`）
- **位置**：`app/src/renderer/src/App.vue:1001-1021,1737-1742`；`app/src/renderer/src/components/SettingsDialog.vue:144-157,248-262,412-428`；`app/src/renderer/src/components/AutoVoucherGenerateRulesPage.vue:188-200`；`app/src/main/ipc/ipcChannelPolicies.ts:206-209`
- **触发条件**：新装客户端或执行一键清空后本机尚无有效授权（停留在授权校验门禁页），点击「自动开通试用」或点击「单位设置」填写学校信息保存开通试用。
- **影响**：门禁页「自动开通试用」因单位为空静默无反应，点「单位设置」打开弹窗先连弹 2 条未授权红框并产生 Unhandled Rejection，填好学校点「保存单位信息」又被 `unit-settings:set` 拒绝，导致新装机自助试用开通闭环完全死锁。
- **证据**：`R-AUDIT-20261124` 移除了 `unit-settings:set` 的 `licenseFree`（而 `get`/`lock-state`/`resolve-school` 仍为 `licenseFree`），使 `saveUnitSettings` 在调用 `claimTrialAfterUnitSave` 前即被 `ipcSecurity.ts` 拦截；`SettingsDialog` 打开即全量请求非 `licenseFree` 的回收站与规则库接口且缺 `catch`。
- **把握程度**：确定
- **建议优先级**：P1。新装客户端首次自助建账与开通试用主入口完全走不通。
- **如何证明**：在 `valid: false` 且无 `unit` 配置的隔离环境中触发门禁页「自动开通试用」与「单位设置 → 保存单位信息」，验证前者无提示返回、后者被授权守卫拦截。
- **修复方向**：未授权或首次同步未完成打开 `SettingsDialog` 时按需加载页签并补齐异常捕获；在不允许篡改已有锁定单位的前提下恢复空库首次填写单位开通试用的受控闭环（IPC 授权策略调整须人工确认）。
- **状态**：已修复（2026-11-29，工作区待提交）
- **审查版本**：main / `655f995`

### R-GZ-20261128-11：启动应急全量恢复 `restoreEmergencyFullBackup` 备份损坏现场时漏排除 `userData`，Windows 下撞运行期锁文件导致应急恢复失败

- **类型**：缺陷
- **模块**：全量备份与启动应急恢复（`backup.ts`）
- **位置**：`app/src/main/services/backup.ts:93`、`:519-524`、`:535-538`；`app/src/shared/payrollInstance.ts:102`
- **触发条件**：Windows 正式实例启动时数据库初始化或严格校验报错，用户在应急弹窗选择「从全量备份恢复」选中 `.ljgzbackup` 包。
- **影响**：复制 `gzbzdata` 原件时尝试复制正在运行的 Electron/Chromium 独占锁定的 `gzbzdata\userData\lockfile`，在第一步备份原件阶段即因 `EBUSY`/`EPERM` 报错中断，导致启动应急恢复通道失效。
- **证据**：`backup.ts:93` 定义了 `DATA_ROOT_EXCLUDED_NAMES = new Set(['backups', 'license', 'userdata', 'temp', 'debug'])` 并在第 184、536、648 行均已排除，唯独第 521 行只写了 `if (key === 'data' && child.toLowerCase() === 'backups') continue`。单测因 mock `userData` 未生成真实独占锁文件而漏检。
- **把握程度**：很可能（代码路径确定；Windows Chromium 单实例运行期 `userData\lockfile` 独占锁为标准行为，本次只读审查未跑真实损坏实库）
- **建议优先级**：P1。数据库无法启动时的唯一应用内自救恢复入口在 Windows 实机上极可能被文件锁直接阻断。
- **如何证明**：在 Windows 测试中对临时 `dataRoot/userData/lockfile` 施加无共享文件锁后调用 `restoreEmergencyFullBackup`，第 522 行 `cp` 抛错中断。
- **修复方向**：将 `backup.ts:521` 的过滤条件与第 536、648 行统一为 `DATA_ROOT_EXCLUDED_NAMES.has(child.toLowerCase())`。
- **状态**：已修复（2026-11-29，工作区待提交）
- **审查版本**：main / `655f995`

### R-GZ-20261128-12：20 位数电票经 PDF/OFD 自动入库或未映射代码导入时 `invoice_code` 存为 `NULL`，穿透唯一索引与默认导入查重

- **类型**：缺陷
- **模块**：报账发票查重与导入（`invoiceDedup.ts` / `patterns.ts` / `import.ts`）
- **位置**：`app/src/main/reimbursement/db/migrations/003_invoice_management.sql:44`；`app/src/main/reimbursement/services/invoiceDedup.ts:179-185`；`app/src/main/reimbursement/services/invoiceParser/patterns.ts:164-167`；`app/src/main/reimbursement/ipc/import.ts:230-246,279-288`
- **触发条件**：无发票代码的 20 位数电票先通过 PDF/OFD 自动入库（`invoice_code` 为 `NULL`），随后手工录入同票号（`invoice_code` 为 `''`）、通过通用导入 `skip`/`append` 导入未映射 `invoice_code` 列的同票号，或双机各自入库后同步。
- **影响**：SQLite 复合唯一索引 `idx_invoice_no(invoice_code, invoice_no)` 因 `NULL` 互不相等而失效，同一张数电发票被重复写入 `invoice` 表，产生重复打包报销风险。
- **证据**：`invoiceDedup.ts:178` 注释写明 `invoice_code` 需保留 `''` 以使复合唯一键可比，但 `normalizeBlanksForInsert` 未把 `undefined`/`null` 的 `invoice_code` 归一为 `''`，`patterns.ts:165` 删除空 `invoiceCode` 后落库恒为 `NULL`；且 `import.ts` 仅在 `overwrite` 分支调 `findExistingInvoiceRowId`，`skip`/`append` 直走 SQL 插入。
- **把握程度**：确定
- **建议优先级**：P1。数电票已是现行主流票种，核心防重唯一索引在跨入口与跨机同步下失守。
- **如何证明**：内存 SQLite 执行迁移建表后，依次插入 `(null, '26322000000012345678')` 与 `('', '26322000000012345678')`，两条均成功入库不报错。
- **修复方向**：在 `normalizeBlanksForInsert`、解析入库及 `import.ts` 中统一将 `invoice_code` 缺省/`null` 归一为 `''`，并在 `import.ts` 的 `skip`/`append` 分支同样接入 `findExistingInvoiceRowId`（历史存量 `NULL` 是否迁移须按数据库变更规则单独评估确认）。
- **状态**：已修复（2026-11-29，工作区待提交）
- **审查版本**：main / `655f995`

### R-GZ-20261128-13：数电票 PDF 专用金额正则遇到千分位逗号即截断（如 `¥49,800.00` 变 `49.00`）并直接自动入库

- **类型**：缺陷
- **模块**：报账发票 PDF 解析（`invoiceParser/patterns.ts`）
- **位置**：`app/src/main/reimbursement/services/invoiceParser/patterns.ts:156-161`、`:260-275`；`app/src/main/reimbursement/services/invoiceProcessingCore.ts:309-325`
- **触发条件**：导入小写金额带千分位逗号（如 `肆万玖仟捌佰圆整 ¥49,800.00`）的数电票 PDF，或大写含 `〇` 未命中 `CN_AMOUNT` 且备注带 `¥` 金额的数电票 PDF。
- **影响**：`¥49,800.00` 被截断成 `49.00` 元（或兜底误取备注末尾金额），跳过通用分支的大小写金额核验，直接作为结构化成功自动入库为 `pay_amount = 49.00`。
- **证据**：`patterns.ts:267` 正则 `[¥￥]\s*(\d+(?:\.\d{2})?)` 不支持 `,` 也无负向后顾/先行断言，匹配到逗号前数字即停；`:159 if (fields[key]) continue` 跳过了 `findTotalAmount` 的大写金额比对，`:309` 见正金额直接 `doAutoSave`。
- **把握程度**：确定
- **建议优先级**：P1。千元以上带千分位格式的数电票 PDF 会算错核心支付金额并静默自动入库。
- **如何证明**：以包含 `'肆万玖仟捌佰圆整 ¥49,800.00'` 的数电票文本调用 `extractFieldsFromText`，返回 `totalAmount === '49.00'`。
- **修复方向**：支持千分位数字匹配（`(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?` 去逗号）并在 `CN_AMOUNT` 补入 `〇`，同时将提取出的小写金额与 `parseChineseAmount(totalAmountCn)` 交叉比对，不一致时转人工核对而不自动入库。
- **状态**：已修复（2026-11-29，工作区待提交）
- **审查版本**：main / `655f995`

### R-GZ-20261128-14：手机扫码发票在云端查验失败时将二维码不含税额静默当作含税金额自动入库，且未拦截零/负金额

- **类型**：缺陷
- **模块**：手机扫码发票同步（`mobileInvoiceSyncService.ts`）
- **位置**：`app/src/main/reimbursement/services/mobileInvoiceSyncService.ts:845-886`、`:934-945`、`:960-992`
- **触发条件**：手机扫描传统增值税发票二维码但云端查验失败/未启用（仅 `amount_without_tax` 有值、`total_amount` 为空），或扫入零/负金额红字票，电脑端执行同步。
- **影响**：未经人工确认直接将不含税金额写入 `pay_amount` 且标记 `amount_kind: 'with_tax'`、`status: '待报销'`，一路放行生成少付税款的错误报账单；零/负金额或空金额记录也会直接混入待报销列表。
- **证据**：`:961` 自动导入全部非 `buyer_mismatch` 的 `pending` 记录，不检查 `verify_status === 'verified'`；`:868 pay_amount: totalAmount ?? amountWithoutTax` 静默回退不含税额且无告警备注，`:889` 亦无 `pay_amount > 0` 门禁。
- **把握程度**：确定
- **建议优先级**：P1。直接导致查验失败的传统增值税发票按不含税金额错误入账报销。
- **如何证明**：构造 `verify_status: 'error', total_amount: null, amount_without_tax: 100` 的扫码记录执行自动导入，检查 `invoice.pay_amount === 100` 且 `amount_kind === 'with_tax'`、无告警可直接生成报账包。
- **修复方向**：仅对已验真具备含税总额（或明确免验真且含有效正数含税总额）的扫码记录自动入库；查验失败仅含不含税额或金额 `<= 0`/缺失的记录留在待核实队列由人工补全确认后再入库。
- **状态**：已修复（2026-11-30，按用户确认“缺含税总额或非正数金额留在手机待核实队列人工补全后入库”修复，工作区待提交）
- **审查版本**：main / `655f995`

### R-GZ-20261128-15：OFD 电子发票解析器扁平覆盖同名嵌套标签并用双向子串匹配键名，可将明细商品名或购方名误作收款人自动入库

- **类型**：缺陷
- **模块**：报账发票 OFD 解析（`ofdParser.ts`）
- **位置**：`app/src/main/reimbursement/services/invoiceParser/ofdParser.ts:57-60`、`:145-167`、`:221-226`
- **触发条件**：导入采用嵌套 XML 标签（如 `<Buyer><Name>`、`<Seller><Name>`、`<GoodsInfo><Name>` 及税收分类 `<Code>`）的 OFD 电子发票。
- **影响**：叶子 `<Name>` 互相覆盖后被 `'sellername'.includes('name')` 反向子串同时命中购销双方，商品名称或本校名称被当作收款人自动入库，`<Code>` 还会污染数电票 `invoiceCode`。
- **证据**：`collectKeyValuePairsFromXml` 不带父标签路径写入 `out['name']`，`lookupCandidate:224` 执行 `candidateKey.includes(normalized) || normalized.includes(candidateKey)`；`coreCount >= 4` 跳过文本兜底直走 `doAutoSave`。全仓 `ofdParser.ts` 零单测。
- **把握程度**：确定
- **建议优先级**：P1。标准嵌套标签结构的 OFD 发票会直接把收款人/发票代码解析错并自动入库。
- **如何证明**：构造含 `<Buyer><Name>甲校</Name></Buyer><Seller><Name>乙公司</Name></Seller><GoodsInfo><Name>办公纸</Name></GoodsInfo>` 的最小 OFD 包调用解析，观察 `buyerName` 与 `sellerName` 均变成 `'办公纸'`。
- **修复方向**：按完整父子 XML 标签路径提取购方、销方、商品明细与票面代码，移除 `normalized.includes(candidateKey)` 过宽反向子串匹配，并补齐 OFD 样本单测。
- **状态**：已修复（2026-11-29，工作区待提交）
- **审查版本**：main / `655f995`

### R-GZ-20261128-16：工资补发推送结果不明后人工二次确认「重新推送」仍被防重账本拦截，且与工资变动并存时误将整组标为「已推送」

- **类型**：缺陷
- **模块**：一体化门户工资推送（`integratedPushController.ts` / `IntegratedPortalPage.vue`）
- **位置**：`app/src/renderer/src/integration/integratedPushController.ts:228-235`、`:290-331`；`app/src/renderer/src/components/IntegratedPortalPage.vue:1240`、`:1302-1304`
- **触发条件**：含补发工资的报账记录首次推送超时/断网变为 `unknown`，经办人到门户核实未生成后点推送，完成两道确认选择「门户未生成，重新推送」。
- **影响**：补发工资仍被 `monthly_payroll_backpay_push_ledger` 的 `unknown` 记录拦下无法入队重推；若同月还有「工资变动」文件，工资变动推完会把整条记录的 `salaryPushStatus` 从 `unknown` 覆盖为绿色的 `success`，导致补发工资静默漏传且后续「全部推送」自动跳过。
- **证据**：`resolveUnknownPushTargets` 二次确认后未重置或豁免对应 `unknown` 补发行键，`appendSalaryPushSteps` 调 `prepareMonthlyPayrollSalaryPush` 时补发文件仍因 `blockedReason` 被 `continue` 跳过；`createPushStatusAggregation(queuedSteps)` 仅统计入队的工资变动步骤，完成后把整组 `salary` 回写为 `'success'`。
- **把握程度**：确定
- **建议优先级**：P1。28 项整改要求的人工核实重推闭环在工资补发场景下断链，且存在把未传补发误标已推送导致漏发工资的风险。
- **如何证明**：对含工资变动+补发且补发已记 `unknown` 的记录走 `resolveUnknownPushTargets` 确认重推并跑完队列，观察补发未上传而 `salaryPushStatus` 变为 `'success'`。
- **修复方向**：人工二次确认门户未生成重推时，通过受控主进程接口将该批待核实补发键登记为允许重推（或携带一次性人工核实豁免标记），且当仍有文件被 `blockedReason` 拦截时严禁把整组 `salary` 目标回写为 `'success'`。
- **状态**：已修复（2026-11-29，工作区待提交）
- **审查版本**：main / `655f995`

### R-GZ-20261128-17：凭证推送脚本 `postVoucherImport` 对无计数异常 JSON 误判成功，且多凭证部分失败缺 `okCount` 时误标 `failed` 可致重复记账

- **类型**：缺陷
- **模块**：一体化门户凭证推送（`pushVoucherScript.ts`）
- **位置**：`app/src/renderer/src/reimbursement/modules/integration/scripts/pushVoucherScript.ts:952-964`、`:988-1041`
- **触发条件**：`gl_import_file_json` 返回 HTTP 200 JSON：(A) 不含 `status_code` 及数字计数（如 `{}` 或 `{"code":"500","msg":"会话超时"}`）；或 (B) 多张凭证部分入库、部分失败，响应仅含 `failCount`/`totalCount` 而未带 `okCount`（如 `{"status_code":"200","reason":"共2条，导入失败数：1"}`）。
- **影响**：路径 A 产生假成功（门户未入账但本地标 `success` 跳过重推导致漏记账）；路径 B 因追加导入模式下已有部分凭证入账，却被置 `REJECTED = true` 返回普通 `failed` 而非 `unknown`，用户直接重推会导致已入账凭证重复生成。
- **证据**：`:952` 只拦截非 200/0000 的 `status_code` 和显式 `false`，无计数时直落 `:1034 return { ok: true }`；`:1017` 写为 `if (okCount === null || okCount <= 0) REJECTED = true`，在 `failCount > 0 && okCount === null` 时误标明确未入库。
- **把握程度**：确定
- **建议优先级**：P1。直接关系财政账套追加导入类凭证的防漏记与防重复记账核心底线。
- **如何证明**：在 `portalPushIdempotency.test.ts` 模拟上述两种 HTTP 200 JSON 响应，验证返回值分别为 `{ ok: true }` 和 `{ outcome: 'failed', rejected: true }`。
- **修复方向**：要求具备明确正向成功标识或 `okCount > 0 && !failCount` 才判成功，无法识别的 200 响应归入 `unknown`；仅在明确确认 0 条入库（`okCount === 0` 或 `failCount >= totalCount > 0`）时才置 `REJECTED = true`。
- **状态**：已修复（2026-11-29，工作区待提交）
- **审查版本**：main / `655f995`

### R-GZ-20261128-18：`voucherMergeScript` 待登记模式下多单位树筛选失败或歧义时静默降级全选，自动将外校通知书合并并在门户点击「登记」

- **类型**：缺陷
- **模块**：一体化门户凭证合并与通知书登记（`voucherMergeScript.ts`）
- **位置**：`app/src/renderer/src/reimbursement/modules/integration/scripts/voucherMergeScript.ts:730-784`、`:1044-1067`、`:1303-1350`、`:1507-1530`
- **触发条件**：使用多单位权限财政 Key（`agencies.length > 1`）在「财政入账通知书登记」执行「合并待登记凭证」，遇到左侧单位树未展开、目标单位未命中或简称命中多个候选单位。
- **影响**：脚本吞掉匹配错误按当前未筛选列表 `selectAllRows` 全选多校通知书合并，并在 0 失败后再次全选表头自动点击门户「登记 → 确定」，不可逆地改动外单位财政入账通知书登记状态。
- **证据**：`:730-784` 四个异常分支全部返回 `{ skipped: true }`，`:1044` 忽略返回值直接 `:1054 selectAllRows`，`:1321 completeRegistration` 再次无条件全选点击登记。
- **把握程度**：确定
- **建议优先级**：P1。多单位 Key 场景下会对外部财政系统跨单位执行不可逆写操作。
- **如何证明**：在含 2 个单位节点的模拟 DOM 中传入不匹配或歧义的 `unitImportCode` 执行待登记合并，观察 `selectAgencyIfNeeded` 返回 `skipped: true` 后仍继续全选并调用 `completeRegistration`。
- **修复方向**：检测到多单位环境时，若单位树不可操作或未能唯一匹配并切换至本单位，立即抛错阻断；`completeRegistration` 登记前复核当前选中单据集合与本单位已合并单据完全一致。
- **状态**：已修复（2026-11-29，工作区待提交）
- **审查版本**：main / `655f995`

### R-GZ-20261128-19：本地扫码同步服务 `sync-server.cjs` 状态白名单遗漏 `buyer_mismatch`，导致电脑端连接拉取时 100% 报 HTTP 400

- **类型**：缺陷
- **模块**：独立手机扫码同步服务端（`app/reimbursement/server/sync-server.cjs`）
- **位置**：`app/reimbursement/server/sync-server.cjs:250-255`、`:1123-1160`、`:1313-1315`、`:1478-1482`
- **触发条件**：电脑端配置连接本地/局域网自建 `sync-server.cjs` 执行「同步扫码发票」，或管理端筛选 `status=buyer_mismatch`。
- **影响**：电脑端 `mobileInvoiceSyncService.ts:146` 固定请求 `?status=pending,buyer_mismatch`，`sync-server.cjs` 的 `normalizeStatus` 直接抛 `HttpError(400, 'Invalid status')`，使本地/局域网模式同步拉取 100% 失败；且服务端入库查验未标记购方抬头不符的错开发票。
- **证据**：`:251` `allowed` 集合仅含 `['pending', 'pulled', 'imported', 'duplicate', 'rejected', 'error']`；`test-sync-server.cjs:160` 测试拉取时未传 `status` 参数而漏测。
- **把握程度**：确定
- **建议优先级**：P1。桌面端与仓内 `sync-server.cjs` 协议断链，局域网/自建服务模式下核心拉取不可用。
- **如何证明**：启动 `sync-server.cjs` 请求 `GET /api/fpgl/desktop/invoice-captures/pull?status=pending,buyer_mismatch`，返回 400 `Invalid status`。
- **修复方向**：在 `normalizeStatus` 补入 `'buyer_mismatch'`，在创建/查验发票时比对 `buyer_name` 与当前租户单位名称设置 `buyer_mismatch`，并在 `test-sync-server.cjs` 补齐默认参数测试。
- **状态**：已修复（2026-11-29，工作区待提交）
- **审查版本**：main / `655f995`

### R-GZ-20261128-20：微信小程序手工新增发票无防连点互斥且每次换新请求 ID，以及差旅管理端改「出差人数」漏触发补助重算

- **类型**：缺陷
- **模块**：微信小程序采集端 & 独立差旅 Web 管理端（`miniprogram` / `travel-web`）
- **位置**：`app/reimbursement/miniprogram/miniprogram/pages/capture/index.js:334-412`、`index.wxml:64,155`；`travel-web/public/admin-travel-auto.js:239-258`、`travel-web/public/app.js:564,738-758`
- **触发条件**：① 在小程序「新增发票」弱网下连点两次「保存入库」；② 在 `travel-web` 管理端新增（先填行程后改人数）或编辑差旅单修改表头「出差人数」后保存。
- **影响**：① 小程序 `<button loading>` 未加 `disabled` 且未判 `this.data.submitting`，每次点击生成新 `MANUAL:<random>` 穿透三端查重，电脑端同步后自动生成多笔重复待报销发票；② 差旅管理端表头 `traveler_count` 位于 `.lines-table` 外未绑事件，人数改大/改小后仍按旧人数的伙食与市内交通补助落库并传入桌面端报账。
- **证据**：小程序 `capture/index.js:363-369` 每次调用 `randomId('manual')`；`travel-web` 公开扫码页 `public-form.js:370` 绑了 `[name="traveler_count"]`，而管理端 `admin-travel-auto.js:239` 仅监听 `table` 元素。
- **把握程度**：确定
- **建议优先级**：P1。两处均为独立采集端直接产生错误报账金额或重复待付记录的确凿缺陷。
- **如何证明**：小程序连续触发两次 `submitManualCapture` 产生两条 `pending` 记录；`travel-web` 管理端打开 1 人差旅单将 `traveler_count` 改为 `3` 保存，数据库 `total_amount` 与补助仍为 1 人金额。
- **修复方向**：小程序提交/上传入口补齐同步 `submitting`/`uploading` 守卫、`disabled` 属性与同表单稳定 `client_request_id`；`travel-web` 管理端 `upgradeModal` 对表头 `[name="traveler_count"]` 绑定变更监听重算全部未手改明细行的补助与汇总。
- **状态**：已修复（2026-11-29，工作区待提交）
- **审查版本**：main / `655f995`

---

#### 二、P2 级发现（20 条：确定 19 条，很可能 1 条）

### R-GZ-20261128-21：同月替换同名工资表 Excel 时复用首轮旧备份导致月结归档错版「原始工资表」，且原地回写个税制造虚假 `replaced` 源版本

- **类型**：缺陷
- **模块**：月度工资源文件与归档（`monthlyPayroll.ts` / `monthlyPayrollTax.ts`）
- **位置**：`app/src/main/services/monthly-payroll/monthlyPayroll.ts:346,933-947`；`app/src/main/services/monthly-payroll/monthlyPayrollTax.ts:124-141`；`app/src/main/services/monthly-payroll/monthlyPayrollRuns.ts:1113-1134`
- **触发条件**：`salary-workbook` 模式含个税生成一次报表后，同月用修改后的新工资表覆盖 `数据导入` 下同名文件再次生成报表并月结。
- **影响**：次轮跳过备份新版写税前工资表而沿用首轮旧备份 `Backup_V1`，月结时把已被淘汰的 V1 当作「原始工资表」归档，真正的 V2 写税前原件丢失；同时单次报账在回写个税前后两次调 `registerMonthlyPayrollSources` 产生多余“已替换”版本。
- **证据**：`findMonthlyPayrollSourceSalaryOriginalPath` 按 `ORDER BY created_at ASC` 取同名路径首条旧记录的备份路径，存在即跳过新备份；`:346` 与 `:947` 在 Excel COM 改写文件前后各登记一次 SHA。
- **把握程度**：确定
- **建议优先级**：P2。同名替换工资表后影响写税前原件留档与版本展示，不改变当期计算出的汇总与凭证金额。
- **如何证明**：同名路径先后放两份不同金额的未写税工资表含个税生成两次，检查第二次 `sourceSalaryOriginalPath` 仍指向第一次备份。
- **修复方向**：按源文件写税前哈希关联备份原件（哈希变化时重新生成新备份），并将回写前后的源版本登记合并为同一逻辑版本更新。
- **状态**：已修复（2026-11-29，工作区待提交）
- **审查版本**：main / `655f995`

### R-GZ-20261128-22：`parseSalaryWorkbook` 将公式错误与非法文本静默转 `0`、丢弃非常规证件号带金额行，且退休两套加载器证件正则不一致

- **类型**：缺陷
- **模块**：月度工资解析与读取（`monthlyPayrollParsers.ts` / `monthlyPayrollDataLoaders.ts`）
- **位置**：`app/src/main/services/monthly-payroll/monthlyPayrollParsers.ts:238-317`；`app/src/main/services/monthly-payroll/monthlyPayrollDataLoaders.ts:92-149,330-344`
- **触发条件**：工资表 Excel 含 `#REF!`/`#VALUE!`/未缓存公式/文字金额或科学计数法身份证号；或 `退休工资` 含 15 位一代身份证/离休证号人员。
- **影响**：工资表错误公式被 `num()` 当 `0` 提议清零本地工资或漏算补发，证件格式异常的带金额人员行被静默丢弃；`退休工资` 含非 18 位证件号时，`integrated` 模式打印的「退休房补」附表静默漏人而凭证含该人，`salary-workbook` 模式则直接复核失败。
- **证据**：`parseSalaryWorkbook` 未检查 `rawCell.t === 'e'` 或 `f && v == null`，且 `.filter` 要求 `isValidIdCard`；`loadRetiredPeopleRows` 过滤 18 位证而同文件 `loadIntegratedSimpleAggregates('退休工资')` 不过滤。
- **把握程度**：确定
- **建议优先级**：P2。异常输入与老旧证件边界下导致附表不一致或报错难定位。
- **如何证明**：构造含 `#REF!` 或 15 位证件号的工资表/退休表分别调用解析与生成，观察转 `0`/丢行及退休汇总与附表差额。
- **修复方向**：为 `parseSalaryWorkbook` 补齐与 `parseTaxWorkbook` / `historySalaryFileImport` 一致的公式错误、非法金额与带金额异常证件号阻断提示；统一 `退休工资` 明细与聚合加载的非空证件号口径。
- **状态**：已修复（2026-11-29，工作区待提交）
- **审查版本**：main / `655f995`

### R-GZ-20261128-23：本地一体化模式无个税文件但有已存补扣工资时，「工资汇总表」代扣款个税格误填 `0` 致同行分项不等于小计

- **类型**：缺陷
- **模块**：月度工资报表组装（`monthlyPayroll.ts`）
- **位置**：`app/src/main/services/monthly-payroll/monthlyPayroll.ts:1088,1196-1201,1296,1376-1385`
- **触发条件**：`dataSourceMode = 'integrated'` 下未提供个税文件（如分阶段先报工资），且 `在职工资.补扣工资` 存有非零扣款。
- **影响**：「自动生成」表与凭证 1 正确使用 `autoActiveTax`，但「工资汇总表」第 9 行代扣款个税格填了 `0` 而同行「小计」含该笔扣款，造成表内横向勾稽不等且 `monthly_payroll_runs.tax_total` 记为 `0`。
- **证据**：`:1201 activeTax` 因 `!tax` 为 `0`，`:1296 autoActiveTax` 取 `integratedActive.个税`，而 `:1383` 误传 `activeTax`；`reconcilePayrollSummaryFooter` 只验第 10 行页脚未验第 9 行分项和。
- **把握程度**：确定
- **建议优先级**：P2。局部报表单元格展示与小计勾稽不一致，凭证与实发总额正确。
- **如何证明**：`integrated` 模式下设 1 名员工 `补扣工资 = 100`、不传个税表生成报表，核对 `工资汇总` 第 9 行前 7 项之和比第 8 项小计少 `100`。
- **修复方向**：`工资汇总` 代扣款行与运行记录 `tax_total` 在 `integrated` 模式下统一使用 `autoActiveTax`，并在复核中补上代扣款行分项加总断言。
- **状态**：已修复（2026-11-29，工作区待提交）
- **审查版本**：main / `655f995`

### R-GZ-20261128-24：删除工资报账记录未拦截已月结/推送中/待核实/已推送状态，且切换源版本主进程缺当月/未月结门禁与独占锁

- **类型**：缺陷
- **模块**：月度工资运行记录与源版本（`monthlyPayrollRuns.ts` / `monthlyPayrollSources.ts`）
- **位置**：`app/src/main/services/monthly-payroll/monthlyPayrollRuns.ts:879-912`；`app/src/renderer/src/components/MonthlyPayrollPage.vue:3150-3155`；`app/src/main/services/monthly-payroll/monthlyPayrollSources.ts:195-254`
- **触发条件**：① 对已推送、推送结果不明（`unknown`）或推送中的未月结记录点「删除」（或经 IPC 删已月结记录）；② 在生成报表并发期间或跨月/刚月结后调用 `monthly-payroll:set-source-version-current`。
- **影响**：① 删掉 `unknown`/`success` 记录会连带同步删掉凭证、保险、在职/退休变动的防重状态，重出再推易引发门户重复记账/支付；② 切源版本后端未验当月与未月结且无独占锁，可改写已封存月源状态或与在途生成错位。
- **证据**：`deleteMonthlyPayrollRun` 仅验五险核定引用，前端仅判 `!row.archivedAt`（对比相邻校聘删除已严格限制 `pending`）；`setMonthlyPayrollSourceVersionCurrent` 未调 `assertCurrentPayrollPeriod` / `isMonthlyPayrollMonthArchived` / `withExclusiveBusinessOperation`。
- **把握程度**：确定
- **建议优先级**：P2。需人工点击删除或并发触发，补齐后端状态门禁即可闭环。
- **如何证明**：将未月结记录 `voucher_push_status` 置为 `'unknown'`，页面仍可点删除且 `deleteMonthlyPayrollRun` 返回 `true`；对已月结月源版本调用 `setMonthlyPayrollSourceVersionCurrent` 成功改库。
- **修复方向**：`deleteMonthlyPayrollRun` 加独占锁并禁止删除已月结、推送中、`unknown` 或已推送/已送审记录（同步清理无引用输出文件）；`setMonthlyPayrollSourceVersionCurrent` 补齐当月、未月结与独占锁校验。
- **状态**：已修复（2026-11-29，工作区待提交）
- **审查版本**：main / `655f995`

### R-GZ-20261128-25：本地模式逐人补发核对仅单向遍历报表页，且分阶段补社保 `appendSocialToMonthlyPayrollRun` 无事务提前删旧文件

- **类型**：缺陷
- **模块**：月度工资对账与分阶段保存（`monthlyPayrollReconciliationCore.ts` / `monthlyPayrollRuns.ts`）
- **位置**：`app/src/main/services/monthly-payroll/monthlyPayrollReconciliationCore.ts:67-107`；`app/src/main/services/monthly-payroll/monthlyPayrollRuns.ts:251-370`
- **触发条件**：① `integrated` 模式下本地 `在职工资` 有补发/补扣人员但未出现在 `补发工资` 页，或报表页混入非在册人员；② 先报工资阶段后补社保触发 `appendSocialToMonthlyPayrollRun` 时后续校验或 `UPDATE` 抛错。
- **影响**：① 本地模式 `补发工资` 页漏人或混入异常人员时自动复核仍判通过；② 分阶段补社保中途报错时，原工资阶段生成的物理导入文件已被提前 `unlink` 误删且无法回滚。
- **证据**：`reconcileActiveBackpayPeople` 在 `!input.salary` 分支只遍历 `reportById` 且对 `!dbRow` 直接 `continue`；`appendSocialToMonthlyPayrollRun` 未开事务，在第 280-311 行先删文件，第 359 行才跑 `preserveInsuranceResults` 与 `UPDATE`。
- **把握程度**：确定
- **建议优先级**：P2。特定分支下的复核盲区与异常中断文件保护缺口。
- **如何证明**：向 `reconcileActiveBackpayPeople` 传含补发的 `activeRows` 与空 `补发工资` 页，返回 `issues: []`；在 `appendSocialToMonthlyPayrollRun` 令 `preserveInsuranceResults` 抛错，原导出文件已被删。
- **修复方向**：本地模式双向比对 `activeRows` 与 `reportById`（核验合法核定补扣名单）；`appendSocialToMonthlyPayrollRun` 改为先校验并完成事务提交后再清理旧导出文件。
- **状态**：已修复（2026-11-29，工作区待提交）
- **审查版本**：main / `655f995`

### R-GZ-20261128-26：Excel COM 回写工资表个税在首行留空时漏写末尾人员，且 PowerShell 子进程无超时可永久挂死全局独占锁

- **类型**：缺陷
- **模块**：工资表个税回写与子进程控制（`salaryPrintScripts.ts` / `salaryPrintPowerShell.ts`）
- **位置**：`app/src/main/services/monthly-payroll/salaryPrintScripts.ts:164-166,324-327`；`app/src/main/services/monthly-payroll/salaryPrintPowerShell.ts:16-45`
- **触发条件**：`salary-workbook` 模式含个税生成报表时，源工资表 `公办在职` 顶部存在空行（`UsedRange.Row > 1`），或源表正被桌面 Excel 打开/弹出 Office 模态框。
- **影响**：首行留空时最后 `UsedRange.Row - 1` 行（末尾员工及合计）漏写个税；Excel COM 挂起时因位于 `withExclusiveBusinessOperation('生成工资报表')` 内且无超时，永久锁死整个客户端全部写操作直至重启。
- **证据**：`$lastRow = $usedRange.Rows.Count` 漏加 `$usedRange.Row - 1` 偏移；`runPowerShellScript` 的 `spawn('powershell.exe', ...)` 无超时与进程树回收。
- **把握程度**：确定
- **建议优先级**：P2。常见桌面 Office 占用或表头前空行会触发漏写或客户端假死。
- **如何证明**：构造第 1 行为空行的 `公办在职` 表执行回写脚本验证末行漏写；模拟子进程挂起验证后续独占业务操作全部报错“正在执行生成工资报表”。
- **修复方向**：末行号改为 `$usedRange.Row + $usedRange.Rows.Count - 1`；为 `runPowerShellScript` 增加明确超时（超时强杀子进程树并返回可读占用提示释放业务锁）。
- **状态**：已修复（2026-11-29，工作区待提交）
- **审查版本**：main / `655f995`

### R-GZ-20261128-27：额度匹配汇总与自动送审按系统自然月混拼跨月数据、在职实发为 0 时双计遗补实发，且门户常驻汇总不随新报表刷新

- **类型**：缺陷
- **模块**：工资额度匹配与自动送审（`quotaMatchLocalSummary.ts` / `monthlyPayrollRuns.ts` / `IntegratedPortalPage.vue`）
- **位置**：`app/src/main/services/monthly-payroll/quotaMatchLocalSummary.ts:32-52`；`app/src/main/services/monthly-payroll/monthlyPayrollRuns.ts:1340`；`app/src/renderer/src/components/IntegratedPortalPage.vue:1102-1123,1548-1565,1979-2063`
- **触发条件**：月初跨自然月办理上月未月结工资推送/送审/额度匹配，月末月结前滚后打开门户，或先开「一体化系统」再去生成/重出工资报表后切回门户点按钮，或当期 `active_actual_pay = 0` 且有遗补实发。
- **影响**：11 月初推送 10 月未月结工资时，`runAutomationSendReviewStep` 拿 11 月自然月查得 `actualPayTotal = 0` 导致自动送审前置校验必败；先开门户后生成报表仍用旧缓存 `0` 校验；`active_actual_pay = 0` 时 `||` 误触发回退且漏减 `survivor_actual_pay` 导致遗补实发被算两次；每次调用还全表 `JSON.parse` 历年大快照。
- **证据**：`quotaMatchLocalSummary.ts:45` 硬编码 `now.getFullYear()/getMonth()`；`monthlyPayrollRuns.ts:1340` 写为 `Number(row.active_actual_pay ?? 0) || Math.max(0, actual_pay - retired_housing)`；生成工资报表不触发常驻门户页重注入。
- **把握程度**：确定
- **建议优先级**：P2。跨自然月月初办工资是常态场景，会直接阻断自动送审或造成额度核对错位。
- **如何证明**：设系统时间为 11 月 3 日、库中存 10 月未月结运行记录，调用 `getSalaryQuotaMatchLocalSummary` 可见 `actualPayTotal === 0`；传 `active_actual_pay: 0, survivor_actual_pay: 1200, actual_pay: 1200` 给 `mapRunRow` 可见总和翻倍为 `2400`。
- **修复方向**：按指定 `runId` 或本地三表当前在办期间用轻量 SQL 读取汇总，修正 `active_actual_pay == null` 判空及减去 `survivor_actual_pay`，并在生成报表或失效缓存后重注当前激活门户页签。
- **状态**：已修复（2026-11-29，工作区待提交）
- **审查版本**：main / `655f995`

### R-GZ-20261128-28：`payrollPeriod.ts` 将 `"1.0"` 误判为 `10` 月，且本地工资打印/导出硬编码列名并以含无效行的 `rowCount` 阻断历史月打印

- **类型**：缺陷
- **模块**：期间解析与一体化工资打印导出（`payrollPeriod.ts` / `integratedSalaryPrint.ts`）
- **位置**：`app/src/main/services/monthly-payroll/payrollPeriod.ts:33-44`；`app/src/main/services/monthly-payroll/integratedSalaryPrint.ts:43-57`
- **触发条件**：月份单元格为文本小数 `"1.0"`/`"2.00"` 或 `"-1"`；或本地三表期间存为 `"2026年"`/`"11月"`、或封存历史月含 1 条缺姓名/证件号的警告行时点击打印/导出一体化工资表。
- **影响**：`"1.0"` 被剥离小数点拼成合法 `10` 月绕过期间护栏；封存历史月只要有 1 条缺证件号警告行（`rowCount > validRowCount`），该月将永远无法打印工资表或导出 Excel。
- **证据**：`parsePeriodInt` 执行 `String(value).replace(/[^\d]/g, '')`；`integratedSalaryPrint.ts:54` 校验 `records.length !== history.rowCount`，而 `listHistorySalaryRecords` 仅返回有效行（条数等于 `validRowCount`）。
- **把握程度**：确定
- **建议优先级**：P2。文本格式边界误判月份，且历史含警告行时阻断打印导出。
- **如何证明**：调用 `toPayrollPeriod('2026', '1.0')` 返回 `{ year: 2026, month: 10 }`；构造 `rowCount = 10, validRowCount = 9` 的历史月调用 `loadIntegratedSalaryPrintSheets` 必抛错。
- **修复方向**：`parsePeriodInt` 仅接受整数或零尾小数正则而非全局删非数字拼接；`integratedSalaryPrint.ts` 复用 `getWorksheetLocalColumns` + `toPayrollPeriod` 并将历史校验对齐 `validRowCount`。
- **状态**：已修复（2026-11-29，工作区待提交）
- **审查版本**：main / `655f995`

### R-GZ-20261128-29：校聘工资空白个税核定为 `0` 元漏回写台账、跨空月默认期间卡旧月、月结后常驻校聘页只读死锁及弹窗报错被遮挡

- **类型**：缺陷
- **模块**：校聘（临时人员）工资全链路（`temporaryPayrollTaxReview.ts` / `temporaryPayrollLedgerService.ts` / `TemporaryPayrollPage.vue`）
- **位置**：`app/src/main/services/temporary-payroll/temporaryPayrollTaxReview.ts:131-146,183-189`；`app/src/main/services/temporary-payroll/temporaryPayrollLedgerService.ts:108-122`；`app/src/renderer/src/components/TemporaryPayrollPage.vue:131-136,307-332,569-572,811`；`app/src/renderer/src/components/MonthlyPayrollPage.vue:765-792`
- **触发条件**：① 导入个税留空（`missing`）的 v3 校聘表后经税表核定为 `0` 元，再去预览/打印/导出校聘台账；② 某月跳过无校聘业务后录入更晚月份重进页面；③ 先浏览校聘页再执行「校聘月结」后切回校聘页；④ 在新增/编辑弹窗提交重复身份证号。
- **影响**：① `null -> 0` 被 `?? 0` 当作无变化跳过回写，`complete.netPay` 保持 `false` 阻断台账预览/打印/导出；② 默认期间一直返回已跳过的旧 `nextPeriod`；③ 常驻校聘页记住旧归档月且无月份切换器，导致整页「＋记录」「导入」全部灰显只读死锁需重启恢复；④ 弹窗保存报错渲染在遮罩下层表现为点击无反应。
- **证据**：`temporaryPayrollTaxReview.ts:131` `const oldTax = row.otherDeductions.personalTax ?? 0` 使 `null` 与 `0` 相等；`currentTemporaryPayrollPeriod` 无条件先返未封存 `next`；`TemporaryPayrollPage` 固定复用 `requestedPeriod.value`；`saveError` 仅在底层页面第 811 行渲染。
- **把握程度**：确定
- **建议优先级**：P2。四处问题集中影响校聘日常录入、0 税核定、月结衔接与排错交互。
- **如何证明**：构造 `personalTax: null` 台账配 `0` 元税表核定后调 `buildTemporaryPayrollReport({ document: 'ledger' })` 必报错；先挂载 `TemporaryPayrollPage` 再完成该月校聘月结并刷新，观察 `editable === false` 且无切月入口。
- **修复方向**：将 `personalTax === null` 核定为 `0` 纳入台账回写；存在更新未归档台账时优先取新期间；常驻校聘页刷新跟随最新当前期间并把行编辑权绑定行自身归档态；在编辑弹窗内展示 `saveError`。
- **状态**：已修复（2026-11-29，工作区待提交）
- **审查版本**：main / `655f995`

### R-GZ-20261128-30：历史工资文件导入覆盖门户未封存月份时漏弹确认框，且按类别启用「原页面布局」时引用列退化显示内部数字 ID

- **类型**：缺陷
- **模块**：历史工资导入与查询展示（`historySalaryFileImport.ts` / `HistorySalaryPage.vue` / `historySalary.ts`）
- **位置**：`app/src/main/services/historySalaryFileImport.ts:147-186,373-396`；`app/src/main/services/historySalary.ts:141-156`；`app/src/shared/historySalary.ts:199-227`；`app/src/renderer/src/components/HistorySalaryPage.vue:54-61,476-487`
- **触发条件**：① 某未封存历史月已有门户回补记录（`salary_type_id` 为 `'2'` 等数字编码），再用 Excel 导入同月同类别；② 在历史工资页选择具体「工资类别」浏览列表。
- **影响**：① 覆盖确认门禁未触发，直接静默删换门户回补明细；② 原页面布局下「内设部门」等字典引用列全部显示为 `2080831` 等内部数字 ID，点开单行抽屉后才变回中文名。
- **证据**：`readExistingUnsealedCategoryStats` 仅查 `salary_type_id IN ('file-在职工资', ...)` 漏掉门户数字 ID，而 `savePeriod` 按规范类别名匹配删除了门户记录；`queryHistorySalaryRecords:148` 写死返回 `'{}' AS raw_json`，使 `historySalaryFieldDisplayValue` 读不到 `*_codename`。
- **把握程度**：确定
- **建议优先级**：P2。未封存门户历史缺少覆盖提醒且原表布局可读性受损，已封存与本地快照仍受保护。
- **如何证明**：先写入 `salaryTypeId: '2', salaryTypeName: '事业'` 未封存门户历史，再调 `importHistorySalaryFiles(..., { confirmOverwriteExisting: false })` 观察直接覆盖成功；在 `queryHistorySalaryRecords` 返回行上调 `historySalaryFieldDisplayValue` 观察 `bdep_id` 返回数字 ID。
- **修复方向**：覆盖预检统一按 `resolveCanonicalHistoryCategory` 统计同业务类别存量记录；在快照入库或分页查询中保留引用列所需的 `*_codename`/`*_name` 展示映射。
- **状态**：已修复（2026-11-29，工作区待提交）
- **审查版本**：main / `655f995`

### R-GZ-20261128-31：退休工资分流「其他工资」时 `commitExcelImport` 丢弃分流批次摘要，且暂缓文件移走后 `deferredImportFiles` 永不清理

- **类型**：缺陷
- **模块**：Excel 导入与目录监听（`excelImport.ts` / `integratedSalaryInitialization.ts` / `excelImportWatcher.ts`）
- **位置**：`app/src/main/services/excelImport.ts:364-388`；`app/src/main/services/integratedSalaryInitialization.ts:87-104,215-224`；`app/src/main/services/excelImportWatcher.ts:104-112,318-343,363-395`
- **触发条件**：①「初始化工资数据」导入含 `备注一` 非空行的退休工资表（且多文件后续报错回滚）；② `数据导入` 中因未月结或被占用进入 `deferredImportFiles` 的文件被手动移走或删除。
- **影响**：① 初始化汇总漏报 `其他工资` 行数，跨文件失败回滚后 `import_batches`/`import_logs` 残留 `其他工资` 假成功批次，监听等待接口被截断为只报分流表；② 已删暂缓文件路径永驻内存，每 30 秒空跑并白白占用串行导入队列 2.5 秒冷却时间。
- **证据**：`commitExcelImportInternal:388` 只返回 `results[0]`；`enqueueImportFile:324-341` 在 `!existsSync(filePath)` 时既未 `deferredImportFiles.delete(filePath)` 也在 `finally` 无条件 `sleep(2500)`。
- **把握程度**：确定
- **建议优先级**：P2。影响初始化统计/回滚台账干净度与长时间运行时的导入队列响应延迟。
- **如何证明**：多文件初始化第 1 份含分流退休表、第 2 份构造失败，检查 `import_batches` 残留 `其他工资` 的 `imported` 行；将触发 `ImportDeferredError` 的文件删除后等待重试，检查 `deferredImportFiles.size` 不减。
- **修复方向**：在 `ImportBatchSummary` 返回分流子批次供初始化统计与回滚一并处理；`enqueueImportFile` 发现文件已不存在时立即从 `deferredImportFiles` 移除并跳过冷却等待。
- **状态**：已修复（2026-11-29，工作区待提交）
- **审查版本**：main / `655f995`

### R-GZ-20261128-32：启动早于同步设施执行乡镇补贴跨年递增，且共享单连接 SQLite 混合同步/异步事务降级 `SAVEPOINT` 存在连带回滚风险

- **类型**：缺陷
- **模块**：应用启动时序、SQLite 连接与乡镇补贴（`main.ts` / `connection.ts` / `townshipAllowance.ts` / `townshipHrSync.ts`）
- **位置**：`app/src/main/main.ts:596-677`；`app/src/main/db/connection.ts:119-164,198-263`；`app/src/main/services/township-allowance/townshipAllowance.ts:34-70,145-167,542-558`；`app/src/main/services/townshipHrSync.ts:29-99`
- **触发条件**：① 跨年 1 月初开机（尤其上年 12 月尚未月结、或残留 `suppress_capture='1'`、或首次同步未完成）；② 工资侧异步 `BEGIN TRANSACTION` 在 `await` 间隙穿插报账侧同步 `getDb().transaction(...)` 且随后外层异步事务回滚；③ 导入乡镇补贴触发 `fillTownshipIdCardsByHrName` 与后台监听并发。
- **影响**：① 跨年递增早于同步触发器/首次同步门禁执行可漏采变更或改写半成品库，1 月初尚未月结 12 月工资时乡镇核对会误拿新年高标准比对 12 月工资，且年限低于最低档位人员的新标准会被覆写为 `NULL`；② 报账同步事务在 `db.inTransaction` 为真时静默降级为嵌套 `SAVEPOINT`，若外层工资导入回滚会一并抹除已向前端报成功的报账落库数据；③ `townshipHrSync` 缺独占锁与操作批次留痕。
- **证据**：`main.ts:597` 排在 `:656 ensureSyncSchema` 与 `:667 initializeUnifiedSyncRuntime` 之前；`townshipAllowance.ts:542` `UPDATE "乡镇补贴" SET "新标准" = (SELECT ...)` 无 `WHERE EXISTS`；`better-sqlite3` 在连接已处于事务中时将 `.transaction()` 转为 `SAVEPOINT`。
- **把握程度**：确定
- **建议优先级**：P2。跨年开机与后台自动导入并发窗口下存在真实数据一致性风险。
- **如何证明**：对低于最低年限档位的乡镇记录调用 `increaseTownshipYears` 观察 `新标准` 变 `NULL`；在未提交的异步 `run(db, 'BEGIN')` 期间执行 `getDatabaseSync().transaction(...)` 后执行 `run(db, 'ROLLBACK')`，观察内层已返回成功的写入被回滚。
- **修复方向**：将乡镇年度递增移至同步运行时就绪与首次同步检查之后、结合当前工资在办期间判定、同事务加 `EXISTS` 保护更新标准；统一单连接上同步 `transaction`/`exec` 与 `writeTxChain` 互斥，并为 `townshipHrSync` 补独占锁与留痕。
- **状态**：已修复（2026-11-30，按用户确认保持自然日历 1 月 1 日开机涨年限，移至同步运行时就绪后执行、补齐未满最低档 `EXISTS` 保护、单连接同步/异步事务互斥及 `townshipHrSync` 独占锁与留痕，工作区待提交）
- **审查版本**：main / `655f995`

### R-GZ-20261128-33：设置类唯一键同内容合并修订号失步、首次同步包创建失败残留采集致重试误报冲突，及五险核定失效漏标 `needs-repush`

- **类型**：缺陷
- **模块**：双机同步收敛与五险核定联动（`syncEngine.ts` / `insuranceAssessment.ts`）
- **位置**：`app/src/main/services/sync/syncEngine.ts:776-809`、`:1193-1197,1530-1587`；`app/src/main/services/insuranceAssessment.ts:281-283`
- **触发条件**：① 两端独立新建同值设置键但修订次数不同（如 `rev 1` vs `rev 2`）同步后再单边修改；② 未配对机创建首次同步包写盘/存密钥失败，期间改表后再成功配对并增量同步；③ 已推送当月报表后在五险核定确认/取消待定项。
- **影响**：① 胜出端 `rev=1`、败出端 `rev=2` 失步，下次正常单边改设置必误报冲突；② 基线已含的旧 `sync_change_log` 在首次增量同步重放触发整批假冲突；③ 五险核定改状态后 `monthly_payroll_runs` 虽标过期但推送状态仍显示「已成功」而非「需重推」。
- **证据**：`:786` 败出端写 `Math.max(localRev, incomingRev)` 而胜出端保持原 `rev`；`:1196` 在写文件与提交配对前即开启采集触发器且重试成功不作废基线前序号；`insuranceAssessment.ts:282` 手写裸 `UPDATE monthly_payroll_runs SET is_outdated = 1` 绕过了 `markRunsOutdated`。
- **把握程度**：确定
- **建议优先级**：P2。导致虚假同步冲突或推送徽标未降级为 `needs-repush`。
- **如何证明**：按上述三组前置状态在内存 SQLite 执行对应函数即可稳定复现版本差、假冲突及 `salary_push_status === 'success'` 残留。
- **修复方向**：设置同内容合并双端统一收敛至胜出方 `change.newRevision`；首次配对提交时作废 `<= baselineLastSequence` 的旧日志（失败时恢复 `suppress_capture='1'`）；`changeInsuranceFinalResult` 改调统一运行失效函数更新 `needs-repush`。
- **状态**：已修复（2026-11-29，工作区待提交）
- **审查版本**：main / `655f995`

### R-GZ-20261128-34：离线授权续期被旧在线过期缓存拦截、`reimbursement:settings:set` 可绕过单位锁改写学校编码，及旧 `.zip` 恢复误剥离单子目录

- **类型**：缺陷
- **模块**：商业授权、单位锁与旧备份恢复（`licenseService.ts` / `settingsAccess.ts` / `globalBackupService.ts`）
- **位置**：`app/src/main/services/licenseService.ts:371-378,794-801,838-855,984-992`；`app/src/main/reimbursement/security/settingsAccess.ts:2-4`；`app/src/main/reimbursement/services/settingsService.ts:49-71`；`app/src/main/reimbursement/services/globalBackupService.ts:199-209,266-270`
- **触发条件**：① 曾联网留下 `expired` 或 `not_found` 缓存后在内网离线导入新签发 `.lic` 续期/换码；② 库内已有业务数据时调用 `reimbursement:settings:set('unit_code' | 'unit_name', ...)`；③ 恢复仅含 `已导入` 单子目录或单个 `YYYY-MM` 月份归档的旧 `.zip` 备份包。
- **影响**：① 断网内网机器到期后无法导入离线授权文件续期；② 绕过 `unitSettings` 锁定门禁篡改单位编码导致历史工资断链与授权 `unit_mismatch` 并同步至对端；③ 旧 `.zip` 恢复把 `已导入` 历史文件平铺到监控根目录引发全量重导，或拍平单月 `YYYY-MM` 归档目录。
- **证据**：`importOfflineLicenseText:846` 与 `selectLocalLicenseStatus:988` 不比对 `license_key` 与新 `expires_at` 即用旧在线缓存拦截，且 `writeCache:373` 忽略离线状态；`settingsAccess.ts:3` 允许读写 `unit_name`/`unit_code` 直写 `app_settings.unit`；`copyWatchRestoreContents` 见 `entries.length === 1` 即剥离唯一子目录。
- **把握程度**：确定
- **建议优先级**：P2。影响内网离线续期、后端单位锁定边界完整性与旧格式备份恢复边界。
- **如何证明**：写入 `reason: 'expired'` 缓存后调 `importOfflineLicenseText` 导入未过期 `.lic` 返回 `expired`；有数据库调 `reimbursement:settings:set('unit_code', '999')` 成功改写；构造仅含 `import/已导入/a.xlsx` 的 `.zip` 恢复后 `a.xlsx` 落在导入根目录。
- **修复方向**：在线阻断缓存仅约束同 `license_key` 且允许更晚有效期的验签离线续期文件覆盖旧 `expired` 缓存；从 `reimbursement:settings:set` 可写白名单移除 `unit_name`/`unit_code`/`unit_short`；`copyWatchRestoreContents` 仅剥离外层已知根文件夹名而不剥离 `已导入` 或 `YYYY-MM`。
- **状态**：已修复（2026-11-29，工作区待提交）
- **审查版本**：main / `655f995`

### R-GZ-20261128-35：工资渲染端切月丢校聘合并凭证、已月结原工资表路径反置、套打强绑在职源表、切回源版本失步及跨页改工资漏刷新

- **类型**：缺陷
- **模块**：渲染端工资页面与跨页状态同步（`MonthlyPayrollPage.vue` / `App.vue` / `TownshipAllowanceCheckPanel.vue`）
- **位置**：`app/src/renderer/src/components/MonthlyPayrollPage.vue:958-970,1908-1919,2026-2042,2141-2155,2357-2367,2387-2396,2445-2502`；`app/src/renderer/src/monthly-payroll/sourceVersionSelection.ts:3-12`；`app/src/renderer/src/App.vue:346-367,595-602,725-880,1502-1509,1529`；`app/src/renderer/src/components/TownshipAllowanceCheckPanel.vue:80-87`
- **触发条件**：① 启用校聘时切换「月份视图」后查看或导出合并凭证；② 月结后点「打开原工资表」或监控目录放入同名新表后查看往月工资表；③ 默认模式下月初先打校聘报销凭证、纯社保报销凭证或异机同步后套打；④ 切回旧源版本后切月/重开页面；⑤ 在工作表/调资/房补/乡镇/年调修改工资后切回保活的「工资报账」（或反之）。
- **影响**：① 切月清空 `schoolHireBundle` 却不按目标月重选，导致合并凭证静默漏掉 2 号校聘凭证；② 已月结记录仍优先读监控目录路径导致打不开原表或串读同名次月新表；③ 报销凭证套打无条件要求统计在职工资表页数，阻断校聘独立先打与异机套打；④ 源版本列表标旧版为「当前」而实际读监控目录新版；⑤ `v-show` 保活页不刷新，可按内存过期快照打印旧报表，且乡镇核对面板不随同屏导表/改设置重算。
- **证据**：`onMonthChange` 未重选 `schoolHireOutputs`；`resolveSalaryPrintPaths` 未判 `archivedAt` 且把归档目录放 fallback；`printCurrentReport:1912` 无条件调 `refreshVoucherPrintTotalPages`；`detectedValue` 优先级高于数据库 `currentVersion`；10 处本地改三表入口未递增 `monthlyPayrollRefreshKey` 且 `App.vue:1529` 漏绑 `@changed`。
- **把握程度**：确定
- **建议优先级**：P2。多处前端状态同步与路径选择缺陷，会导致漏导出校聘合并凭证、串读打印或阻断合法套打。
- **如何证明**：按上述 5 个触发场景在页面操作即可逐一稳定复现（详见 `G05` 与 `G06` 分片核查记录）。
- **修复方向**：切月时同步匹配目标月校聘输出；已月结记录优先取 `工资数据\YYYY-MM` 归档路径；仅含在职工资报销单时才强求在职源表计页；已入库 `replaced` 的监控文件让位于 `currentVersion`；本地改三表统一触发跨页刷新信号并给 `TownshipAllowanceCheckPanel` 补接刷新。
- **状态**：已修复（2026-11-29，工作区待提交）
- **审查版本**：main / `655f995`

### R-GZ-20261128-36：一体化门户推送确认与注入脚本多处边界缺陷（重复弹窗、全局误点按钮、缺超时保护、跨年 1 月检查阻断、规则不热更与缺单位核对）

- **类型**：缺陷
- **模块**：一体化门户控制器与注入脚本（`integratedPushController.ts` / `IntegratedPortalPage.vue` / `autoVoucher*` / `voucherCheckScript.ts` / `pushDirectPay*` / `salaryPlanInput.user.js`）
- **位置**：`app/src/renderer/src/integration/integratedPushController.ts:313-315,345-355,384-388`；`app/src/renderer/src/integration/autoVoucherEntryScript.ts:562-578`；`app/src/renderer/src/components/IntegratedPortalPage.vue:454-478,1056-1065,1230,2079-2084`；`app/src/renderer/src/reimbursement/modules/integration/scripts/autoVoucherGenerateScript.ts:21-33,677-696,798-810`；`app/src/renderer/src/reimbursement/modules/integration/scripts/voucherCheckScript.ts:421-427,1034-1084,1244-1247`；`app/src/renderer/src/reimbursement/modules/integration/scripts/pushDirectPayExternalDataScript.ts:409-458`；`app/src/renderer/src/integration/salaryPlanInput.user.js:21,710-715,915-975`
- **触发条件**：① `unknown` 目标走 `planPushAll` 或多目标 `confirmPushTargets`；② 直接支付自动录入保存等待响应 >450ms；③ 冷启动未 `dom-ready` 或导航重定向时跑预检/工资导出；④ 门户打开后改规则或确认资产报账、或在凭证生成页部分勾选单据点生成；⑤ 每年 1 月点「账务检查」；⑥ 错插外校 UKey 执行单项保险推送、报账直接支付推送或用款计划录入。
- **影响**：① 同一 `unknown` 项弹 4 次框、改选「标为已推送」仍可能重推且单项标成功不刷新徽标；② `clickDialogButton` 无弹窗时在整页误点含「确定/是」按钮；③ 裸调 `executeJavaScript` 可致未捕获异常或 `pushInProgress` 永久锁死；④ `autoVoucherGenerateScript` 被 `VERSION` 守卫拦死旧规则且忽略勾选无确认全表生成入账；⑤ 1 月份账务检查直接报错阻断且 12 月凭证全年无窗口可查、退票通知书混入多校数据；⑥ 单项保险推送、报账直接支付推送及用款计划 `allRows` 回退缺少门户单位核对（且用款计划过早锁死 `__salaryPlanBatchApplied` 并硬编码 `'2026年第三季度人员经费'` 自动送审）；⑦ 存在子页签时更新单位编码原地改 `tab.partition` 致会话与注入失配。
- **证据**：逐项代码位置如上，均经源码与调用链反证核实（其中门户单单位跳过核对关联既有 `R-GZ-20261014-29`，此处仅计新路径与脚本控制缺陷）。
- **把握程度**：确定
- **建议优先级**：P2。均为门户自动化交互中的真实控制流、缓存、跨年与防串户缺口。
- **如何证明**：可在模拟 DOM/WebView 桩与假时钟（如 `2027-01-10` 调 `checkYearBatch`、无弹窗调 `clickDialogButton`、多目标调 `confirmPushTargets`）下逐一复现。
- **修复方向**：去重 `unknown` 确认并同步内存状态与剩余目标；限定弹窗按钮搜索在可见弹窗内；预检与初始化统一走 `waitForWebviewReady`+超时包装；更新全局规则状态并接入 `pickRowsForGenerate`；按账套年度放行 1 月对上年 1–12 期检查并过滤单位；补齐单项保险/直接支付/用款计划单位校验与动态季度摘要。
- **状态**：已修复（2026-11-30，按用户确认口径修复：1 月按账套年度查上年 1–12 期或新年 1 期并过滤单位、凭证自动生成保持整页匹配规则单据并热更规则库、用款计划动态季度摘要且弹窗确认后送审，同时收口 `unknown` 去重、弹窗限定、单项推送预检与直接支付单位校验，工作区待提交）
- **审查版本**：main / `655f995`

### R-GZ-20261128-37：日志脱敏、门户录制脱敏与窗口门户环境变量解析存在安全边界缺口

- **类型**：缺陷
- **模块**：安全脱敏与窗口边界（`redaction.ts` / `pushLog.ts` / `recorderScript.ts` / `windowSecurity.ts`）
- **位置**：`app/src/main/core/security/redaction.ts:4-5,31`；`app/src/main/ipc/appApi.ts:274-280`；`app/src/renderer/src/integration/recorderScript.ts:213-221,272-283`；`app/src/main/security/windowSecurity.ts:10-13`
- **触发条件**：① 门户录制触发 XHR 响应或表单输入并保存 JSON；② 审计日志含多行敏感键值或 `${idCard}_${batch}` 下划线复合键，或外发排障 `push-log:append` 记录含身份/卡号/Token 文本；③ 通过运行时 `PAYROLL_PORTAL_HOST`（或带 `http://` 配置）覆盖门户地址。
- **影响**：① 录制 JSON（单条最高 2MB）与外发排障的 `push-*.log`、`main-*.log` 明文落盘身份证号、银行卡号、多行密钥或门户会话 Token；② `windowSecurity.ts` 拦截覆盖后的门户地址导致无法加载页面。
- **证据**：`recorderScript.ts` 的 `fetch` 分支调了 `maskText`，但 XHR（`:219`）和 `elementValue`（`:279`）漏调；`redaction.ts:31` `/^.*$/` 无 `/s` 标志且 `\b` 将 `_` 视为单词字符不匹配 `idCard_001`；`push-log:append` 未调 `redactText`；`windowSecurity.ts:11` 调用 `resolvePortalHost()` 漏传 `process.env` 且硬拼 `'http://'`。
- **把握程度**：确定
- **建议优先级**：P2。排障文件外发时造成敏感个人信息与门户凭据泄露，且破坏运行时门户地址配置一致性。
- **如何证明**：用含换行符密钥与 `320000197001010000_001` 调用 `safeStringify` 验证未脱敏；检查 `recorderScript` XHR 回调与 `windowSecurity.ts:11` 入参。
- **修复方向**：为 `recorderScript` XHR/输入框与 `pushLog` 统一接入脱敏，修正 `redaction.ts` 多行匹配及非数字边界（`(?<!\d)...(?!\d)`），`windowSecurity.ts` 统一复用 `isAllowedPortalUrl(url, process.env)`。
- **状态**：已修复（2026-11-29，工作区待提交）
- **审查版本**：main / `655f995`

### R-GZ-20261128-38：报账发票目录监听缺防重与门禁、后台查重顺序倒置污染缓存、工作簿开票时间 16:00 后跨日及补传附件丢分期字段

- **类型**：缺陷
- **模块**：报账主进程发票监控、工作簿导入与附件管理（`reimbursement/ipc/invoice.ts` / `invoiceProcessingCore.ts` / `invoiceWorkbookImport.ts`）
- **位置**：`app/src/main/reimbursement/ipc/invoice.ts:72-118,176-200,406-460`；`app/src/main/reimbursement/services/invoiceProcessingCore.ts:86-130,285-305`；`app/src/main/reimbursement/services/invoiceWorkbookImport.ts:196,211-218,280,304-313`
- **触发条件**：① 放入发票登记工作簿同时切换刷新发票页，或文件短暂被锁，或在未授权/未完成首次同步/备份期间后台入库；② 将手机扫码或手工已入库同文件再次放入导入目录；③ 发票工作簿 `开票时间` 为 16:00 后的日期时间格或带时分秒文本，或金额列设整数显示格式；④ 对已报销或分期中发票点击「补传/重传附件」。
- **影响**：① 工作簿并发扫描双倍入库，短暂文件锁被直接打入 `导入失败`，且后台入库绕过授权/首次同步/备份互斥门禁；② 已入库同哈希票被当作 `manual-needed` 塞进待处理队列并携带旧 `batch_no` 等脏缓存；③ 16:00 后开票日期多算 1 天、带时间文本整行被跳过、`cell.w` 丢角分精度；④ 允许替换已报销发票原件、漏跑哈希硬查重，且返回裸行擦除前端 `remaining_amount` 分期余额。
- **证据**：`processInvoiceWorkbookFromWatch` 无在途集合且脱离 IPC 守卫；`lookupGlobalOcrCache` 对 `PLATFORM_VERIFIED` 返回 `manual-needed`；SheetJS `cellDates: true` 产 UTC 时间被本地 `getDate()` 读取跨日；`attachFileToRecord:458` 查裸 `SELECT *` 未走 `withInvoiceProgress`。
- **把握程度**：确定
- **建议优先级**：P2。多条报账后台导入与附件边界漏洞，可致重复入库、日期跨日或分期状态错乱。
- **如何证明**：用 `exceljs` 写 `2026-09-15 17:30:00` 经 `extractInvoiceWorkbookRows` 解析得 `2026-09-16`；对分期发票调用 `attachFileToRecord` 返回对象无 `remaining_amount`。
- **修复方向**：为报账监控补齐在途去重、文件锁重试、授权/首次同步/业务门禁；识别阶段前置 `file_hash` 硬查重并清洗缓存状态列；日期按 UTC 分量或截断时分秒解析、金额优先读数值 `cell.v`；`attachFileToRecord` 禁止改已报销原件、补硬查重并返回 `repos.invoice.findById`。
- **状态**：已修复（2026-11-29，工作区待提交）
- **审查版本**：main / `655f995`

### R-GZ-20261128-39：报账与设置渲染端交互缺陷（差旅报账明细打印必败、待入库处理残留脏表单、保存吞 `bank_account` 冲突、清空规则复活等）

- **类型**：缺陷
- **模块**：报账与设置渲染端视图（`TravelReimbursementList.vue` / `InvoiceList.vue` / `TravelTemplateEditor.vue` / `ImportDialog.vue` / `AccountSubjectList.vue` / `BankAccountList.vue` / `voucherCheckRules.ts` / `WorksheetView.vue` / `SettingsDialog.vue`）
- **位置**：`app/src/renderer/src/reimbursement/modules/reimbursement/views/TravelReimbursementList.vue:489-493,746-752`；`InvoiceList.vue:2001-2025,2636,2666`；`TravelTemplateEditor.vue:114-117`；`ImportDialog.vue:139-186,228-235`；`AccountSubjectList.vue:137-140`；`BankAccountList.vue:114-117`；`InvoiceBatchEntry.vue:5-29,130-154`；`app/src/shared/voucherCheckRules.ts:196-200`；`WorksheetView.vue:297-320` + `App.vue:799-815`；`SettingsDialog.vue:350,1213-1219`
- **触发条件**：① 差旅执行报账弹窗点「打印报账明细」；② 编辑过含冲突/重复标记的发票后再点待入库文件「处理」；③ 发票保存撞银行账号唯一索引；④ 差旅模板清空位移框点保存；⑤ 银行账号/科目导入 0 行或带「序号」列，或点删除；⑥ 批量录入改顶部收款人；⑦ 清空全部 7 条凭证核对规则保存；⑧ 校聘大额医疗填 `"5元"`；⑨ 工作表批量改计算列或中途报错。
- **影响**：① 差旅报账明细打印 100% 报「请先打开需要打印的报表」；② 新入库发票继承上一张票的 `bank_conflict`（导致无法生成报账表）或 `dup_warning_id`；③ `bank_account` 写入失败被吞却误删 `[银行账号需核对]` 提醒；④ 清空位移传 `null` 阻断四张模板保存；⑤ `ImportDialog` 报“写入 0 条成功”且把「序号」误映射 `sort_order` 致执行报错；⑥ 字典删除无确认且吞错；⑦ 凭证核对规则删空保存后复活回 7 条默认规则；⑧ 大额医疗标准 `NaN` 落库 `null` 静默按 `0` 元算；⑨ 批量改计算列假成功、中途失败不刷新界面。
- **证据**：各处代码均已逐行核实（如 `printBatchDetail` 漏传 `root`、`processFile` 用 `Object.assign` 而非 `resetForm`、`normalizeVoucherCheckRuleLibrary` 对 `rules.length === 0` 回退 `fallback.rules`、`Number("5元")` 经 `JSON.stringify` 变 `null`）。
- **把握程度**：确定
- **建议优先级**：P2。均为功能入口级报错、表单状态污染或静默吞错问题，影响日常操作准确性。
- **如何证明**：按上述各入口步骤在对应组件或纯函数直接调用即可 100% 复现。
- **修复方向**：补齐差旅打印 `root` 与预览指令；`processFile` 改调 `resetForm`；校验 `bank_account` 保存结果后再清备注；拦截模板 `null` 位移；修正 `ImportDialog` 列过滤与 0 行提示；字典删除加确认与错误提示；区分规则字段缺失与显式空数组 `[]`；大额医疗改用非负数字输入并在主进程校验；批量改值过滤派生/计算列且异常后刷新列表。
- **状态**：已修复（2026-11-29，工作区待提交）
- **审查版本**：main / `655f995`

### R-GZ-20261128-40：独立扫码端与差旅 Web 端多处业务与健壮性缺陷（补拍附件不同步、任意带参 URL 空壳入库、日期倒置被掩盖、畸形请求崩溃等）

- **类型**：缺陷
- **模块**：手机扫码服务/小程序 & 独立差旅 Web 系统（`miniprogram` / `sync-server.cjs` / `travel-web`）
- **位置**：`app/reimbursement/miniprogram/miniprogram/pages/records/detail.js:185-223`、`utils/invoiceQr.js:59-84`、`utils/api.js:38`；`app/reimbursement/server/sync-server.cjs:682-705,828-870,1123-1159,1212-1252,1659-1785`；`travel-web/server.js:381-390,545-551,1045,1051,1482-1496,1572-1575,1848-1866,1901-1908`；`travel-web/public/app.js:117-130,617-632,645`
- **触发条件**：① 电脑端已同步后在小程序补拍附件；② 小程序扫普通带参 URL 二维码保存；③ 传统增值税票补填含税额查验或查验途中电脑拉取；④ 小程序接口报错；⑤ 连接 `sync-server.cjs` 管理扫码账号；⑥ `travel-web` 管理端倒置/清空日期、大附件上传失败重试、请求 `GET //[invalid` 或含裸 `%` Cookie、下载已软删单据附件、停用账号继续访问、多校快速切换。
- **影响**：① 补拍附件滞留云端永不同步到电脑；② 普通网址变成无金额空壳全电票入库；③ 传统票补填含税额致查验失败且查验前暴露半成品；④ 小程序吞掉中文错误只显示状态码；⑤ `sync-server.cjs` 缺 `/mobile-accounts` 返 404 且 `created_by_name` 恒 `null`；⑥ `travel-web` 倒置日期被 `days || 1` 掩盖成 1 天、附件失败重试重复建单、畸形 URL 致进程崩溃并清空内存登录限流桶、软删附件未拦截、停用账号 7 天内仍有效、多校慢响应可串改校名。
- **证据**：各处服务端与前端脚本均已逐行核对并排除反向代理/上游拦截反证（例如 Node `new URL('//[invalid', 'http://localhost')` 必同步抛 `ERR_INVALID_URL`）。
- **把握程度**：确定
- **建议优先级**：P2。集中在两个外围采集服务端/前端，独立于桌面核心工资引擎但直接影响扫码与差旅采集质量。
- **如何证明**：按各项接口输入或脚本调用即可独立复现（如请求 `GET //[invalid`、传 `days: 0` 给 `normalizeLine`、扫 `https://a.com?x=1` 调 `parseInvoiceQrText`）。
- **修复方向**：明确已导入记录禁补拍或支持待补附件重拉，收紧 URL 发票识别门禁，先查验（带超时且传统票用不含税额）再落 `pending`，补齐 `api.js` 的 `res.data.error` 与 `sync-server.cjs` 账号路由；`travel-web` 捕获顶层 URL/`decodeURIComponent` 异常、补齐 `u.disabled = 0` 与 `app.deleted_at IS NULL`、移除 `days || 1` 掩盖逻辑并加保存防重与多校请求序号。
- **状态**：已修复（2026-11-29，工作区待提交）
- **审查版本**：main / `655f995`

---

#### 三、P3 级发现（6 条：口径疑问 1 条、工具链/细节缺陷 2 条、敏感样本 1 条、死代码 1 条、文档不一致 1 条）

### R-GZ-20261128-41：绩效工资双月比对仅在「岗位工资」变化时拆出「晋级/小档」行，仅「薪级工资（小档）」变化时沿用前月旧标准

- **类型**：口径疑问
- **模块**：绩效工资生成 & 门户固定资产核验（`performancePayroll.ts` / `voucherCheckScript.ts`）
- **位置**：`app/src/main/services/performancePayroll.ts:179-189`；`app/src/renderer/src/reimbursement/modules/integration/scripts/voucherCheckScript.ts:1143`（延续 B43#65）
- **触发条件**：所选前、后两个历史工资月份间某事业人员 `岗位工资` 未变但 `薪级工资`（小档）调整后生成绩效工资表。
- **影响**：备注虽命名为 `'晋级/小档'`，但仅调薪级（小档）人员不会拆出前后两行，而是直接按前月旧薪级标准乘 12 个月计算全年绩效基数。
- **证据**：`:179 if (roundMoney(first.jobSalary - second.jobSalary) !== 0)` 未比较 `salaryLevel`，`else` 分支固定取 `first`。（另 B43 第 65 项固定资产已读取金额足额但另有凭证读取失败时判 `verified` 与文档“存在读取失败则暂无法核验”字面口径差异仍待澄清。）
- **把握程度**：确定（代码行为确定；是否符合当地绩效口径需用户拍板）
- **建议优先级**：P3。在确认当地业务规则前不视为缺陷或擅改公式。
- **如何证明**：构造前月 `jobSalary=2000, salaryLevel=1000`、后月 `jobSalary=2000, salaryLevel=1100` 生成绩效表，输出仅 1 行且薪级为 `1000`。
- **修复方向**：请用户确认仅薪级工资（或基础津补贴）变化时是否同样拆出「晋级/小档」两行，或不拆行时应取前月还是后月标准。
- **状态**：已处理（2026-11-30，用户确认绩效工资仅岗位工资变化拆行保持现状；固定资产核验已核到但含读取失败凭证时附注括号提示并同步 `docs/business-rules.md`，工作区待提交）
- **审查版本**：main / `655f995`

### R-GZ-20261128-42：测试与工具链缺口（`run-unit-tests.mjs` 单跑文件恒返退出码 1、CI 漏跑 Windows Electron 组、`vitest` 缺 `@` 别名、油猴脚本滞后）

- **类型**：缺陷
- **模块**：测试运行器、CI 配置与辅助工具（`app/scripts/*` / `.github/workflows/ci.yml` / `vitest.config.ts` / `Program.cs`）
- **位置**：`app/scripts/run-unit-tests.mjs:9-30`；`app/vitest.config.ts:16-28`；`.github/workflows/ci.yml:33,65-88`；`app/dev-userscripts/03-推送保险-离线调试.user.js:502-523`；`app/scripts/generate-dev-userscripts.mjs:30,214`；`tools/laojiu-automation-helper/Program.cs:20,170-199,580-596`
- **触发条件**：按文档运行 `npm.cmd run test -- tests/unit/<单测>.test.ts`、运行 CI 流水线、在 Vitest 导入含 `@/` 的报账组件、用 `03` 油猴脚本调试保险推送，或运行 C# 助手 `collect`。
- **影响**：单文件回归测试因互斥分组无 `--passWithNoTests` 100% 返回退出码 `1`；CI 从未在真实 Windows Electron 下跑 `electron` 组且空装 `.NET 7` 未编译 C# 助手；`03` 油猴脚本仍把 `100% + success:false` 误判成功；C# 助手排除进程名过时且宽泛匹配 `"ca"`/`"登录"` 在 0ms 误命中前台窗口。
- **证据**：实测 `node scripts/run-unit-tests.mjs tests/unit/installerPaths.test.ts` 退出码为 `1`；其余文件行号逐项核对属实。
- **把握程度**：确定
- **建议优先级**：P3。不影响正式安装包线上业务，但削弱日常回归验证与排障工具可靠性。
- **如何证明**：执行 `npm.cmd run test -- tests/unit/installerPaths.test.ts` 观察退出码 `1`；对比 `pushInsuranceScript.ts:518` 与 `03-推送保险-离线调试.user.js:513`。
- **修复方向**：为 `vitest.config.ts` 补 `passWithNoTests: true` 与 `@` 别名，在 CI Windows 任务补跑 `electron` 组与 `dotnet build`，重新生成油猴脚本并收紧 C# 助手窗口评分规则。
- **状态**：已修复（2026-11-29，工作区待提交）
- **审查版本**：main / `655f995`

### R-GZ-20261128-43：多处 UTC `toISOString()` 早间文件名偏移、合并 0 页空 PDF、`batchTotals.ts` 含 NUL 字节及界面/日志细节瑕疵汇总

- **类型**：缺陷
- **模块**：跨模块边界细节（主进程、同步、月度工资、渲染端）
- **位置**：`app/src/main/main.ts:155-160,305,362-366`；`app/src/main/ipc/handlers/integrationIpc.ts:96`；`app/src/renderer/src/reimbursement/modules/integration/scripts/voucherMergeScript.ts:1461-1475`；`app/src/main/services/monthly-payroll/batchTotals.ts:10-15,33,39`；`monthlyPayrollBusinessSummary.ts:88`；`monthlyPayrollParsers.ts:121-135`；`monthlyPayrollRuns.ts:1433-1470`；`historySalary.ts:222-230`；`activeRetirementTransfer.ts:79,168`；`syncSalaryInvalidation.ts:147`；`preload.ts:748-766`；`voucherCheckRules.ts:322-330`；`shared/types/ipc.d.ts:198-200,226`；`invoiceParsingWorkerCore.ts:67-75`；`HistorySalaryPage.vue:234-248`；`WorksheetView.vue:625,649,748,882-895`；`SalaryBriefPanel.vue:174`；`TownshipAllowanceCheckPanel.vue:103`；`AnnualAdjustmentPage.vue:312`；`RecordFormDialog.vue:59-61`；`ArchivedInvoiceList.vue:155-161,431-467`；`IntegratedPortalPage.vue:1695-1734`；`autoVoucherEntryScript.ts:833`
- **触发条件**：北京时间 00:00–07:59 下载/合并文件、凭证合并全部失败、放错月份社保表、高页码导入历史工资、本地模式 0 勾选点写入、只读账号看工资详情抽屉等。
- **影响**：早间文件名日期少一天且尾部多半截毫秒；凭证合并全部失败仍落盘 `_(总0张).pdf`；放错月份社保表误报“缺少所属期列”；`batchTotals.ts` 含 2 个 `0x00` 字节；年调合计浮点长尾小数、年度/月份输入框显示 `2026.00`、只读模式残留写按钮（后端有拦截）、0 勾选弹“已更新 0 人”、报账门户脚本日志未进推送面板等体验与维护瑕疵。
- **证据**：各处代码均已逐一核实无数据损坏后果。
- **把握程度**：确定
- **建议优先级**：P3。体验、提示准确性、代码卫生与低概率非核心边界问题，按维护规范不得为此冒险大改核心逻辑。
- **如何证明**：检查对应文件行号（如读取 `batchTotals.ts` 原始字节可见两处 `0x00`，11 月传 10 月社保表给 `parseSocialSecurityWorkbook` 观察 `periods` 为空误报缺列）。
- **修复方向**：后续按模块维护窗口分批就地收敛（本地时区格式化、拦截 0 页合并 PDF、清除 `0x00` 字节、先收集社保 `periods` 再滤当期、补齐前端按钮禁用/页码复位/只读显隐与日志前缀）。
- **状态**：已修复（2026-11-29，工作区待提交）
- **审查版本**：main / `655f995`

### R-GZ-20261128-44：仓库历史 DOM 快照与 3 个测试脚本中残留旧内网 API 密钥及符合校验位的身份证号样本

- **类型**：潜在风险
- **模块**：静态快照与测试夹具（`docs/data/` / `app/tests/` / `app/scripts/`）
- **位置**：`docs/data/api-v2-dom.txt:50,8478-8483`；`docs/data/api-current-dom.txt:22`；`app/tests/unit/localSalarySnapshotMapping.test.ts:60-61`；`app/tests/unit/mobileInvoicePayee.test.ts:11`；`app/scripts/monthly-payroll-voucher-sheet.test.ts:112-125`（本清单不复述具体内容，按行号查看）
- **触发条件**：仓库克隆分发或后续对外推广干净版拆分审计时。
- **影响**：`api-v2-dom.txt` 含旧内网明道云全接口 `appKey`/`sign`（运行时无任何代码读取该文件）；3 个测试文件含合法校验位身份证号或标注某校真实月份汇总金额，与 `AGENTS.md`「敏感数据」脱敏虚构样例要求存在偏差。
- **证据**：按行号核查属实；已对照 `R-GZ-20261012-01`（仓库为私有 GitHub 库），上述文件不在前次已核查名单内。
- **把握程度**：确定（样本在库确定；姓名/证号是否对应真实自然人无法静态断言）
- **建议优先级**：P3。私有仓库且明道云为旧内网地址，无直接公网暴露，但应在推广版拆分前脱敏清理。
- **如何证明**：查阅上述文件对应行号。
- **修复方向**：将单测中的合法校验位证号替换为明显虚构占位号（如 `0000` 结尾），打码或经人工确认移除无消费方的旧明道云 DOM 快照文本（若旧明道云仍在网建议轮换密钥）。
- **状态**：已修复（2026-11-29，工作区待提交）
- **审查版本**：main / `655f995`

### R-GZ-20261128-45：`2.6.63` 剥离人事/统计及历史下线模块残留的死代码与双重打包无用静态资源汇总

- **类型**：死代码
- **模块**：跨模块死代码与构建打包配置
- **位置**：
  - `2.6.63` 人事剥离残留：`app/src/main/services/rankResumeImport.ts`（全文件 141 行，内含断链 `getWorksheetByName('人事信息')`）、`app/src/main/services/hrDetailChildParsers.ts`（全文件 89 行）、`app/src/main/services/excelImport.ts:26-29,94-100,536-539,1057-1077`（因 `\uXXXX` 转义漏删）、`WorksheetView.vue:135-147,390-455,950-1001` 与 `worksheetViewConfig.ts:9-26`（`showDetailTabs` 恒 `false` 的三页签分支）
  - 已下线经费年报/预算静态资产与脚本：`app/public/rules/{说明库.json,学校属性.json,系统公式.xlsx,自定义公式.xlsx}`、`app/public/templates/{事业在职在编人员信息情况表.xls,事业退休人员信息情况表.xls,其他人员表.xls}`（同时打入 `app.asar` 与 `extraResources`）、`scripts/{createBudgetGovWorksheets.js,generateBudgetImportSource.js}`（误跑会污染 `worksheets-retained.json`）、`app/package.json:94-99`（将微信小程序源码打入桌面安装包）
  - 零引用模块/转发壳/死分支：`app/src/main/services/sync/syncActivation.ts`、`app/src/main/automation/{registry.ts,injector-core/types.ts}`、`app/src/main/adapters/portal/types.ts`、`app/src/main/reimbursement/services/{hardwareFingerprint,licenseService,pushLog}.ts`、`app/src/renderer/src/integration/{voucherMergeScript,integrationModuleNavigationScript}.ts`、`app/src/renderer/src/automation/portalPushQueue.ts`、`app/src/renderer/src/reimbursement/style.css`、`monthlyPayroll.ts:352-404,1769-1946`（`processScope === 'social'` 不可达分支）、`integratedPayroll.ts:934-979`（无锁 `applyIntegratedWriteBackPlan`）、`townshipAllowance.ts:324-400`（重复无入口 `applyTownshipAllowanceIdCards`）、`worksheetFields.ts:29-129`（废弃且直写资源目录的 `worksheet:save-fields`）、`travel-web/server.js:788-910,1725-1761`（`410` 后的不可达审批路由）
- **触发条件**：日常代码维护与构建打包安装包。
- **影响**：增大主进程 bundle 与双实例安装包体积，保留无锁/写资源目录的废弃导出函数有被误调破坏护栏的风险。
- **证据**：全仓 `app/src` 与 `app/tests` 引用检索核实（保留兼容的 `deprecated` 数据库表与 `autoSync.ts` 已排除在外）。
- **把握程度**：确定
- **建议优先级**：P3。不影响当前线上运行，按 `AGENTS.md` 删除代码/文件必须作为独立清理任务经人工确认后分批执行，严禁在修 bug 时顺手夹带。
- **如何证明**：对上述路径逐项执行全仓 `git grep` 引用检索。
- **修复方向**：单独立项经人工确认后分批清理无入口死文件、不可达分支与无用 `extraResources` 静态资源（保持 SQLite 表结构与 `syncTableRegistry.ts` 不变）。
- **状态**：已修复（2026-12-01，经人工确认独立清理 19 个零引用残留文件/废规则目录、瘦身关联死分支与双实例安装包 `extraResources`；保留现有单测仍在引用的 `.xls` 兼容样本与开发隔离测试通道，工作区待提交）
- **审查版本**：main / `655f995`

### R-GZ-20261128-46：多处维护文档与 `2.6.63` 现行实现不一致（调资对人规则、备份范围、实例 2 路径、模块列表与构建命令说明）

- **类型**：文档不一致
- **模块**：项目维护文档（`docs/*` / `README.md` / `AGENTS.md` / `travel-web/*`）
- **位置**：`docs/business-rules.md:200-206,262-263`；`docs/architecture.md:38`；`app/README.md:7,41,52-54`；`README.md:48`；`docs/development.md:41`；`AGENTS.md:429`；`app/installer/installer.copy2.nsh:56`；`app/reimbursement/miniprogram/README.md:8-11`；`travel-web/差旅审批系统开发计划.md:12-55`
- **触发条件**：维护者或 AI 代理查阅文档理解业务规则与工程目录时。
- **影响**：`docs/business-rules.md` 仍写调资按「人事信息」对人并回写人员编号、全量备份含已删除的「交换包」且漏列顶层「数据输出」；`app/README.md` 仍列预算/人事/统计模块与 `Electron 30`；`docs/architecture.md:38` 实例 2 程序目录漏写 `gongzibaozhang2` 子目录；多处文档仍写 `npm run build` 会自动编译 `.NET` 助手（实际已拆至 `build:helper`）。
- **证据**：逐项对照 `2.6.63` 现行源码与 `app/package.json` 核实。
- **把握程度**：确定
- **建议优先级**：P3。纯文档滞后，易误导后续维护会话。
- **如何证明**：对比上述文档行号与 `AGENTS.md:155-204`、`payrollInstance.ts`、`salaryBriefAdjustment.ts`、`app/package.json:11-12`。
- **修复方向**：同步更新 `docs/business-rules.md`、`docs/architecture.md`、`app/README.md` 等说明文档（其中若修改 `AGENTS.md:429` 须先获用户明确确认）。
- **状态**：已修复（2026-11-29，工作区待提交）
- **审查版本**：main / `655f995`

---

### 5. 全仓主要测试缺口汇总

1. **首次确认与跨阶段真实链路缺口**：身份证别名首次发现→确认→写库全链路（现有单测预插库表绕过了顺序倒置）、默认 `salary-workbook` 模式无工资表 Excel 端到端生成、同月同名工资表替换二次回写个税与归档。
2. **源码字符串断言代替行为测试**：`batch4InvoiceAndPortal.test.ts:113-129`、`townshipIdentityConflict.test.ts` 仅用 `readFileSync(...).toContain(...)` 做文本匹配，未跑真实 SQLite 与服务函数；`batch4ImportReportAuditAndWipe.test.ts` 测了 `wipeAllWorksheetData` 却未测紧随其后的 `restoreRecycleBinBatch`（漏检 100% 崩溃）。
3. **零单测覆盖的高复杂度模块**：`ofdParser.ts`、`voucherCheckRules.ts` / `ruleLibrary.ts`、`historySalaryPortal.ts`（多单位 `chooseAgency`）、`annualAdjustment.ts` + `annualAdjustmentHelpers.ts`（社保基数与个税年调主计划）、门户大型脚本（`voucherMergeScript` 多单位筛选、`autoVoucherGenerateScript`、`salaryQuotaMatchScript`、`salarySendReviewScript`、`recorderScript` XHR 脱敏）、微信小程序 `invoiceQr.js` 以及 `App.vue` / `SettingsDialog.vue` / `InvoiceList.vue` 挂载交互。
4. **运行环境盲区**：`fullBackupRestore.test.ts` 未在 Windows 下模拟 `userData\lockfile` 独占句柄；`test-sync-server.cjs` 未传桌面真实拉取参数 `?status=pending,buyer_mismatch`；CI 未在真实 Windows Electron 二进制下执行 `[unit:electron]` 单测组。
