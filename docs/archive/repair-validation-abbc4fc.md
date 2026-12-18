# abbc4fc 业务审查修复与验证记录

基线：`abbc4fcb0d515d56c2d611c2ae77ae113b768ac3`，应用版本 `2.6.51`。
修复分支：`codex/fix-business-review-abbc4fc`。

用户在 B38/B39 全业务线审查后明确要求直接修复。本次范围为报告中的 18 个场景；遵循现有维护规则，先建立失败回归再修复。原始代码另存为只读验证基线，既有审查记录保留。

本次为 B38 两项、B39 九项及七个旧问题残留路径，共 18 个修复场景。B38 的 R-GZ-20261017-01 与更早打印问题曾使用相同编号，下文将核定问题标为“B38-01”，不改写原打印问题的历史。代码修复完成；新增 128 项 app 回归全部通过，原基线通过的用例没有退步。

## 修复前确定的文件与行为边界

以下完整路径相对仓库根目录，同一单元格中的短文件名相对该项前述同一目录；发票模块另明确列出主进程路径。涉及既有跨模块业务的修复均包含在用户本次授权内；维护规则、数据库结构、同步登记、依赖锁文件和版本号保持原样。测试只使用虚构数据。

| 问题 | 业务文件计划 | 预期行为与兼容边界 |
|---|---|---|
| B38-01（R-GZ-20261017-01） | `app/src/main/services/insuranceAssessment.ts` | 多批次必须明确唯一非空目标；单行自动选定保留。 |
| R-GZ-20261017-02 | `app/src/main/services/sync/syncSalaryInvalidation.ts` | 五险最终结果同步变动使相关旧报告失效，保留同包已更新报告及其他单位期间。 |
| R-GZ-20261017-03 | `travel-web/server.js` | 公开学校 DTO 最小白名单；管理端保留既有非敏感显示字段；不回显授权码。 |
| R-GZ-20261017-04 | `app/src/main/services/monthly-payroll/monthlyPayroll.ts` | 月报生成跨异步阶段持有既有业务独占门闩，避免旧快照成为新有效报告。 |
| R-GZ-20261017-05 | `app/src/shared/types.ts`、`app/src/renderer/src/syncDiffHelpers.ts`、`app/src/renderer/src/App.vue`、`app/src/main/services/hrMasterSync.ts`、`teacherDetailHrSync.ts`、`townshipHrSync.ts`，新增同目录 `masterSyncConfirmation.ts` | 三个人事同步入口携带用户看到的字段值及源/目标身份；事务内重读并比较，任何所选项过期则整批拒绝；空主表初始化仍直接进行，但绑定本次预览。IPC 通道不变。 |
| R-GZ-20261017-06 | `app/src/main/services/monthly-payroll/integratedAutoImportGuard.ts` | 每条待导入业务行必须有有效期间，保留现有按内容识别、人工预览与月结规则。 |
| R-GZ-20261017-07 | `app/src/main/services/temporary-payroll/activeSideTotals.ts`、`temporaryPayrollReconcileService.ts`、`app/src/shared/insuranceDeclaration.ts`、`app/src/renderer/src/components/MonthlyPayrollPage.vue` | 使用对应期间与数据源的纯个税依据；退税保留负值，明确零保持零，依据不足显示待核实及原因；不改变社保核对关卡。 |
| R-GZ-20261017-08 | `app/src/main/services/statReports.ts` | 分类钻取使用生成时实际入组记录身份，严格保留原分类优先级与去重规则。 |
| R-GZ-20261017-09 | `travel-web/server.js`、`travel-web/public/app.js`、`travel-web/public/admin-travel-auto.js`、`app/src/renderer/src/reimbursement/modules/reimbursement/views/TravelReimbursementDocuments.vue` | 手填住宿晚数在创建、修改、读取与打印中保留；零与旧数据缺值区分。 |
| R-GZ-20261017-10 | `app/src/renderer/src/reimbursement/modules/integration/scripts/voucherCheckScript.ts` | 修复实际生成脚本中的日期正则转义，不修改接口或资产匹配规则。 |
| R-GZ-20261017-11 | `app/src/main/services/sync/historyMonthSync.ts` | 相同业务内容按完整父子身份稳定选定，防止同父不同明细 UID 持续回声；封存和人工冲突规则保留。 |
| R-GZ-20261013-09 | `app/src/main/services/loggedFieldUpdates.ts` | 新撤销以批次稳定 UID 判重；无法可靠解释的旧撤销明确阻止，不猜测异机整数 ID。 |
| R-GZ-20261013-15 | `app/src/main/services/historySalary.ts` | 同月局部重导按明确业务细类替换跨来源技术类型，保留其他类别和旧列；同大类泛称与细分类存在歧义时写入前拒绝。封存及本地主本保护保留。 |
| R-GZ-20261013-22 / 43 | `app/src/main/services/activeRetirementTransfer.ts`、`operationLog.ts` | 合法跨机恢复保留稳定 UID 并分配本地 ID；实质冲突整批回滚；旧期间不得恢复到新工作期。 |
| R-GZ-20261014-26 | `app/src/main/services/sync/autoSync.ts` | 定时同步启动前复核现有授权状态，授权恢复后可重试，不增交互登录要求。 |
| R-GZ-20261014-44 | `app/src/renderer/src/reimbursement/modules/reimbursement/views/InvoiceList.vue`、`app/src/main/reimbursement/repositories/index.ts`、`app/src/main/reimbursement/services/invoiceFileUtils.ts`、`app/src/main/reimbursement/ipc/invoice.ts`，新增 `app/src/main/reimbursement/services/invoiceTrash.ts` | 发票业务校验、记录删除和附件回收由一个入口协调，事务/文件失败时补偿；共享回收助手不增加启动目录副作用。 |
| R-GZ-20261015-13 | `app/src/main/services/unitSettings.ts` | 既有正式历史与临聘期间/明细纳入单位锁定，预算、账户、开关等原有可编辑设置保留。 |

## 验证方法

- 每项新增能复现原问题的行为回归，先确认旧实现失败，再确认修复通过；不删除、跳过或弱化原有断言。
- 涉及数据一致性的用例使用隔离的临时 SQLite、虚构人员及本机测试服务；不访问用户真实数据库或业务服务器。
- 类型检查、完整单元测试、注入脚本检查、生产构建，以及工资月结/同步集成回归由根代理统一执行。
- 原始依赖按锁文件恢复；环境导致的失败在恢复运行条件后重试，并与原始基线对照。

## 验证结果

### 完整基线与修复版对照

验证环境为 Ubuntu 24.04.3 LTS、Node v24.19.0、npm 11.9.0；依赖按原锁文件恢复，Electron 42.11.3、Vitest 4.1.11。原始基线和修复版分别运行，不把旧报告中的历史通过记录当成本轮结果。

| 验证 | 原始 abbc4fc | 修复版 | 结论 |
|---|---|---|---|
| app 完整 Vitest | 168 文件；1,162 项，1,160 通过、2 失败 | 175 文件；1,290 项，1,288 通过、2 失败 | 新增 128 项全部通过；逐一比较原用例名称和状态，没有原通过用例退步；0 跳过、0 待办 |
| `npm run typecheck` | 通过 | 通过 | 无新增类型错误 |
| `npm run build` | 通过 | 通过 | 完成 Vue 类型检查、Vite 渲染层/主进程/preload/worker 构建及 worker import 检查 |
| `npm run check:scripts` | 26 个，0 失败 | 26 个，0 失败 | 实际注入产物检查通过 |
| `npm run test:local-master-cycle` | 3 文件，45 项通过 | 3 文件，56 项通过 | 本地主本、导入和月结相关门槛通过 |
| `npm run test:unified-sync-capture` | 通过 | 通过 | 真实 Electron、SQLite 双库及加密包流程，覆盖捕获、首次基线、增量、冲突、失败重试、版本隔离和关联顺序 |
| travel-web `npm test` | 通过 | 通过 | 实际登记 HTTP 持久化、政策、地点和删除回归；修复版包含匿名学校响应及住宿晚数用例 |
| travel-web 语法检查 | 已读基线脚本 | 修复版通过 | server.js、public/app.js、public/admin-travel-auto.js 的 Node 语法检查 |
| 差异检查 | 固定原始文件和 tree | 通过 | 未暂存、暂存及完整基线差异均无空白错误；没有新增 skip / only / todo |

app 完整套件仍返回退出码 1，不能写成“全部通过”。两项失败对象与基线相同：

1. **`reimbursementImportPaths.test.ts`** 使用 Windows `D:\OneDrive\桌面\银行账号.xlsx` 的字面路径断言，Linux 的路径解析结果不同；原实现和原断言保留。
2. **`monthlyPayrollPrintVisibility.test.ts`** 的默认整套命令受 Electron 显示/运行条件限制。随后在隔离 Xvfb 显示环境中，基线和修复版均通过 Electron 正常退出、屏幕状态可见并生成报表、凭证 PDF；两版随后都在锁定的 pdf-parse 1.1.4 / pdf.js v1.10.100 解析阶段报 `FormatError: bad XRef entry`。因此 PDF 文本内容及隐藏提示的最终断言仍未完成。原测试文件在两版的 SHA-256 均为 `97fde16fd0d46e023dd82ee7d5f9f884a18c359984b77f64ebbf8fa13da963c8`。

Electron 同步 harness 使用临时 headless 包装器；原生 SQLite 模块按 Electron ABI 146 重建后，基线和修复版均通过，再恢复 Node 24 ABI 137 运行最终完整 Vitest。Xvfb 及运行适配只放在临时目录，没有改依赖、系统配置、仓库测试或业务代码来消除环境失败。

构建存在包体积及静态/动态导入提示，均为警告；本次没有借此重构或升级依赖。实际 package.json 的 build 不调用 .NET helper，因此本轮构建通过不包含 Windows .NET 助手或安装包。

### 业务回归证据及其限度

| 场景 | 本次实际执行的回归 | 关键结果 |
|---|---|---|
| B38-01 核定目标批次 | insuranceAssessmentWorkflow 等四文件 30 项组合 | 多候选空串、空格先红后绿；单候选兼容 |
| R17-02 五险同步失效 | syncSalaryInvalidation 新增十项实际 SQLite 同步路径；相关六文件 109 项组合 | 新增、取消、删除、执行期变化、同包顺序、冲突采用、跨单位和归档边界通过 |
| R17-03 公开学校响应 | travel-web 实际匿名 HTTP 路由 | 虚构授权值及新增私有列均不返回，管理所需非敏感字段保留 |
| R17-04 月报生成并发 | 实际生成在打印异步点暂停；生成、持久化、导入文件重建和月结 | 已有写入与生成互斥，生成途中写入受阻，失败释放，正常重入有效；外部打印依赖为环境替身 |
| R17-05 人事确认 | 三种真实同步服务、SQLite、渲染层确认映射；27 项专项 | 来源/目标值或身份变化、删除、旧载荷、重复、整批过期拒绝；额外只读复核探针验证局部选择和第二次 SQL 写入失败时整体回滚 |
| R17-06 自动导入期间 | 实际期间关卡；与 payrollPeriod 组合 29 项 | 有效行不能掩盖任一坏期间。调用链确认关卡先于拆分和写入；没有执行真实 Excel 到 commitExcelImport 的完整端到端链路 |
| R17-07 临聘个税 | SQLite、虚构工作簿、真实解析/来源检查和历史快照；临聘保险对照 | 当前及历史纯税来源、别名、外部人员排除、零和负退税、依据缺失通过；保险通过与不通过两种状态均保持原结果 |
| R17-08 统计钻取 | 真实 runStatReport、drillStatReport 和 SQLite | 分类重叠、其他、身份去重、每个实际统计列及空集合一致 |
| R17-09 住宿晚数 | 实际登记 HTTP 创建/修改/读取及本地打印模型 | 0/1/2 晚往返保留；旧缺值仍按既有规则推算 |
| R17-10 资产日期 | 实际 buildVoucherCheckScript 的生成代码；9 项专项 | 正常日期进入金额核对，无效日期与时间范围原规则保留 |
| R17-11 整月身份收敛 | 真实 SQLite 整月接收、导出、ACK 清理；两文件 16 项 | 同父不同子 UID 稳定收敛，没有继续回声，金额保持 |
| 旧13-09 批次撤销 | 四个调资相关测试文件 34 项组合 | 稳定源批次身份判重，旧歧义明确停止，正常新旧批次兼容 |
| 旧13-15 历史分类替换 | 实际 SQLite 事务及门户/文件真实记录形态 | 精确跨来源双向替换、其他细类和列保留；三种大类泛称歧义双向六用例先红后绿，拒绝时所有原行和期间元数据不变 |
| 旧13-22 跨机退休恢复 | 实际 SQLite 不同整数 ID 布局及恢复冲突 | 合法稳定身份分配本地 ID，真实冲突整体回滚并保留退休行 |
| 旧13-43 退休撤销期间 | 退休相关三文件 17 项及共享期间守卫两文件 45 项组合 | 跨月拒绝、同月合法及三表全空兼容 |
| 旧14-26 自动同步许可 | 真实调度器、假时钟、写入服务边界替身；三文件 13 项 | 无效许可及检查异常不启动业务同步、不推进尝试时间，恢复后可重试；没有在真实授权中心制造失效 |
| 旧14-44 附件删除补偿 | SQLite 事务和临时真实文件；五文件 39 项组合 | 活动分期拒删时附件不动；移动失败回滚，提交失败恢复，二次补偿失败保留完整错误与回收路径 |
| 旧15-13 单位锁 | 真实 SQLite 先形成业务再清空当前表；两文件 12 项 | 独立历史/临聘仍锁定基础单位，原允许编辑配置保持 |

表中的组合测试有重叠，不可相加作为完整套件总数。所有新增缺陷回归都先在修复前确认失败；交叉复核追加的历史退税、缺失税分项、泛称类别和字段保留边界也经过先红后绿。没有删除、弱化或跳过旧断言。

### 交付范围与独立复核

源码共 33 个文件（app 30、travel-web 3），测试共 21 个文件（app 20、travel-web 1），另有三份仓库文档。新增源文件仅为 masterSyncConfirmation.ts 和 invoiceTrash.ts；新增 app 测试文件七个。

独立复核将 55 个保护文件的 Git blob 与原始基线逐个比较：两端 package/lock、版本、生产 DB/schema/迁移、同步登记/捕获/引擎及维护规则均一致。没有生产表结构或同步登记变更。IPC 通道保留；公开学校响应有意收紧，人事同步确认增加完整快照校验，不能笼统描述为“所有接口参数和返回均未改变”。

审查原始证据仍保留在 [B38/B39 审查记录](../review-findings.md)，修复复盘写入 [已知问题](../known-issues.md)。每个独立问题单独提交，提交映射见下节。

## 分项提交映射

所有 18 个修复提交均已逐笔核对 GitHub tree 与本地对应提交完全一致。源码验收终点为 GitHub `90f83605dd59cf8ae38dc731854de7618f3f9e74`，tree 为 `1d499385fcb64e3faf15c7cb91ef3bb6c7e05e9f`；此后仅增加验收和复盘文档。

| 场景 | GitHub 独立提交 |
|---|---|
| B38-01 核定目标批次 | [b957118](https://github.com/jameslcjq/gzbz/commit/b95711839fb31559ec746fc512d6784f8ad3653e) |
| R-GZ-20261017-02 五险同步失效 | [360f440](https://github.com/jameslcjq/gzbz/commit/360f4402232b8d54884b947d802baf6e12890b72) |
| R-GZ-20261017-03 公开学校响应 | [a8996e9](https://github.com/jameslcjq/gzbz/commit/a8996e99376bb7dd4301230dbcb299eb49b20fdd) |
| R-GZ-20261017-04 月报生成并发 | [a925bf1](https://github.com/jameslcjq/gzbz/commit/a925bf1a7567bace7e9fe79148393d43f0c674d5) |
| R-GZ-20261017-05 人事确认 | [1c71028](https://github.com/jameslcjq/gzbz/commit/1c71028787dd54044d2b494dc903c0f35954a40e) |
| R-GZ-20261017-06 自动导入期间 | [ea9f998](https://github.com/jameslcjq/gzbz/commit/ea9f9988d50f00be2a3c1fedbed145313009e699) |
| R-GZ-20261017-07 临聘个税 | [90f8360](https://github.com/jameslcjq/gzbz/commit/90f83605dd59cf8ae38dc731854de7618f3f9e74) |
| R-GZ-20261017-08 统计钻取 | [dce4bfb](https://github.com/jameslcjq/gzbz/commit/dce4bfb68ba96bb7101f08f4893b04467c1dbd27) |
| R-GZ-20261017-09 住宿晚数 | [178e621](https://github.com/jameslcjq/gzbz/commit/178e6210354728a758bc6b4af208dc884a9606c1) |
| R-GZ-20261017-10 资产日期 | [c3b4df3](https://github.com/jameslcjq/gzbz/commit/c3b4df3d93715f08e274d1736e74041bbc7777f2) |
| R-GZ-20261017-11 整月身份收敛 | [09ecec9](https://github.com/jameslcjq/gzbz/commit/09ecec959bfa369d660dc904102683801eb5c52e) |
| R-GZ-20261013-09 批次撤销 | [65ee625](https://github.com/jameslcjq/gzbz/commit/65ee6258eee0acc6c0d8ab79fe14e93139b452d2) |
| R-GZ-20261013-15 历史分类替换 | [b02b330](https://github.com/jameslcjq/gzbz/commit/b02b330d7b19060afe3273ec5e34c40277c82a86) |
| R-GZ-20261013-22 跨机退休恢复 | [1f133d1](https://github.com/jameslcjq/gzbz/commit/1f133d1c90946b747b12998a00be10b76414c92e) |
| R-GZ-20261013-43 退休撤销期间 | [80e83e9](https://github.com/jameslcjq/gzbz/commit/80e83e9f5be81b4eb1f3ec85544eb3a3a03ae812) |
| R-GZ-20261014-26 自动同步许可 | [1b70db5](https://github.com/jameslcjq/gzbz/commit/1b70db5f4df2d65b7d16de0d652509cc277d66c6) |
| R-GZ-20261014-44 附件删除补偿 | [6c3778a](https://github.com/jameslcjq/gzbz/commit/6c3778a3046372451aa9c0ef1225684f62f9d692) |
| R-GZ-20261015-13 单位锁 | [1859735](https://github.com/jameslcjq/gzbz/commit/18597357de26be5c079c208fce8907af5cc3562d) |

## 回滚边界

| 层面 | 本次影响与边界 |
|---|---|
| 代码 | 18 个独立修复提交和审查/验收文档，可按问题审阅并在源码层回退；跨机退休两个问题在共享文件中也分开提交。 |
| 数据 | 只使用虚构人员、临时工作簿、SQLite 测试库及本机测试服务；未读取或修复真实业务数据。旧版已经覆盖的住宿晚数、丢失的附件等不会由新代码自动恢复。 |
| 配置 | 应用仍为 2.6.51，travel-web 仍为 0.1.0；依赖、schema、同步登记、单位配置和维护规则均未变。临时显示和原生模块适配仅服务本次验证。 |
| 发布 | 交付为 GitHub 修复分支和草稿 PR；不合并、不部署、不安装、不制作发布安装包。源码回退后的正式发布仍须使用更高版本号，两机安装同一提交构建版本。 |

真实 Windows 安装环境、Office/COM、内网门户推送、真实授权中心、物理双机共享介质和打印机均未在本轮验收；本地集成通过不替代这些环境结果。公开响应修复只阻止修复版后续回显，不代表线上已部署或历史凭据已轮换。B39 已列的其他环境待验旧问题继续沿原编号保留，本次没有把它们一并标为已解决。
