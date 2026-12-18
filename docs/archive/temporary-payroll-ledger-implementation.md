# 临时工资月度台账与可选单位部分打印

## 授权与变更前调查

2026-10-17，用户先讨论临时人员与在职人员的资金性质必须区分，随后明确：临时工资要像在职工资一样可视化，工资明细保留单位负担五险一金，打印时可以不打印单位部分；在具体方案后回复“执行”。本次授权覆盖该方案的界面、存储、编辑保护、打印和导出接线，不代表合并、安装或修改生产数据。

`AGENTS.md` 的功能冻结和高风险提醒已向用户说明；本次按已明确的执行授权实施，不反复请求相同确认。保留功能冻结规则本身。

变更前：

- 分支：`codex/fix-business-review-abbc4fc`。
- 提交：`3ed36d911cdf7a1a9bd6f31eca3b6a667481957b`；工作区干净。
- 实施分支：`codex/temporary-payroll-ledger-20261017`，从上述提交创建。
- 应用原版本：`2.6.51`；本次已执行 `npm version 2.6.52 --no-git-tag-version --ignore-scripts`，同步修改 package 与 lockfile。新增同步字段要求两端运行同一版本。
- 类型检查：通过。
- 完整测试：175 个文件、1,290 项；1,288 通过，2 项原有环境失败（Windows 字面路径断言、Electron 原始打印环境）。受限沙箱还使已有回环端口测试失败，允许回环端口后该项通过，未修改断言。
- 构建：通过。
- 没有连接两台生产数据库。

### 原因与调用链

现有 `temporary_payroll_periods`、`temporary_payroll_records` 已有独立期间、导入版本及工资和单位缴费分项；核对结果存入 `temporary_payroll_reconciliations`。但真实 IPC 仅提供预览导入、提交导入和核对，界面仅显示导入状态及险种汇总，没有月度逐人维护入口。

`App.vue` 的“工资数据”使用通用 worksheet 列表。临时表不是元数据 worksheet，不能伪造工作表 ID 接入通用 CRUD；因此在同组增加专用入口，业务读写仍走临时专用服务。

调用方与影响：

1. `App.vue` → 新临时工资页面 → preload → 临时工资 IPC → 台账服务 → 已有临时业务表。
2. 工资报账页原有导入按钮 → 新增确认内容与版本绑定 → 同一导入服务；原有险种核对读取已保存数据。
3. 台账预览、纸质打印、PDF 和 Excel → 同一服务器端月度版本快照 → 已有输出快照表与本机文件表。
4. 新接口使用现有安全 IPC 包装器、授权策略、业务活动锁及审计脱敏；不新增授权豁免。
5. 现有临时业务表已登记为同步；新增列通过原有整表字段发现和捕获机制同步，验证基线与增量。机器绝对路径只入原有 local 文件表。
6. 临时月份独立保留历史，不进入在职三张表，不改变其导入、月结或历史封存规则；导入识别、实例路径、备份范围不变。

## 实施范围

### 业务行为

- “工资数据”内增加临时工资入口，受单位“有临时人员”开关控制。
- 按月读写、按版本查看历史；录入、修改、删除均保存新版本，旧版保留。
- 工资收入、个人代扣、实发与单位承担分组展示；单位承担不参与个人应发、代扣和实发公式。
- 逐金额保存来源；新缺失值与明确零值区分，旧数据无法恢复的来源如实标为历史来源。
- 重新导入先展示人数、人员增减、金额差异；绑定预览内容指纹和目标版本。有人工编辑的月份，必须明确确认整月替换且保留旧版，旧接口不能静默覆盖。
- 工资、社保、公积金的资金性质、预算项目、付款渠道按月留存配置快照；空配置不猜值。
- 页面“输出包含单位承担”默认关闭；勾选后包含单位承担。预览、Excel、PDF 与实际打印均采用当前选项，同一输出版本的个人应发、代扣和实发不因该选项改变。
- 已发生付款事实随更正保留，不能由生成文件自动变为已付款。编辑使依赖旧版的输出过期。
- 核对推算不得静默改写个人实发或伪装成明细已核定值；过时核对不得把新版本标为通过。

### 计划与实际文件清单

以下均在调查阶段列出的业务范围和配套验证范围内。实际共 38 个文件：修改 18 个、新增 20 个；其中业务代码 19 个，版本、测试、验证脚本和文档 19 个。没有改动三张在职/退休工资表的导入写入规则、同步引擎、依赖版本或功能冻结规则。

后端与共享模型：

- `app/src/shared/temporaryPayroll.ts`
- `app/src/shared/insuranceDeclaration.ts`（仅临时核对报告的可选版本、明细/推算说明和临时个税完整性字段，兼容旧快照）。
- 新 `app/src/shared/temporaryPayrollLedger.ts`
- 新 `app/src/shared/temporaryPayrollReport.ts`
- `app/src/main/db/temporaryPayrollSchema.ts`
- `app/src/main/services/temporary-payroll/temporaryPayrollStore.ts`
- `app/src/main/services/temporary-payroll/temporaryPayrollWorkbook.ts`
- `app/src/main/services/temporary-payroll/temporaryPayrollReconcileService.ts`
- 新 `app/src/main/services/temporary-payroll/temporaryPayrollLedgerService.ts`
- 新 `app/src/main/services/temporary-payroll/temporaryPayrollOutputService.ts`
- 新 `app/src/main/services/temporary-payroll/temporaryPayrollReport.ts`（纯输出构造）。

入口与界面：

- `app/src/main/ipc/handlers/temporaryPayrollIpc.ts`
- `app/src/main/ipc/ipcChannelPolicies.ts`
- `app/src/preload/preload.ts`
- `app/src/renderer/src/App.vue`
- `app/src/renderer/src/components/MonthlyPayrollPage.vue`
- 新 `app/src/renderer/src/components/TemporaryPayrollPage.vue`
- 新 `app/src/renderer/src/temporary-payroll/temporaryPayrollPresentation.ts`
- `app/src/shared/syncTableRegistry.ts`（仅更新临时期间说明，分类不变）。

版本与验证：

- `app/package.json`
- `app/package-lock.json`
- `app/tests/unit/temporaryPayrollStore.test.ts`
- 新 `app/tests/unit/temporaryPayrollIpc.test.ts`
- 新 `app/tests/unit/temporaryPayrollLedger.test.ts`
- 新 `app/tests/unit/temporaryPayrollMonthlyState.test.ts`
- 新 `app/tests/unit/temporaryPayrollOutputService.test.ts`
- 新 `app/tests/unit/temporaryPayrollPage.test.ts`
- 新 `app/tests/unit/temporaryPayrollPresentation.test.ts`
- 新 `app/tests/unit/temporaryPayrollReport.test.ts`
- 新 `app/tests/unit/temporaryPayrollSync.test.ts`
- 新 `app/tests/fixtures/temporaryPayrollLedger.ts`
- 新 `app/tests/fixtures/temporaryPayrollLedgerOutput.ts`
- 新 `app/scripts/run-temporary-payroll-report-pdf-test.mjs`
- 新 `app/scripts/temporary-payroll-report-pdf-harness.ts`

文档：

- 新 `docs/temporary-payroll-ledger-implementation.md`（本文件）
- `docs/已实施-临时人员工资社保.md`
- `docs/known-issues.md`
- `docs/business-rules.md`

## 明确的业务边界

本次把临时工资维护与完整明细输出接通。财政正式凭证、保险支付导入中的科目映射仍需真实业务配置或实物依据；不根据人员类别猜经济科目，也不把完整明细表冒充已可直接付款的财政导入文件。现有社保申报全额输出的待拆分限制须继续如实显示、记录。

## 风险与四层回滚

- 代码：实施分支可回退到上述基线；功能提交与原审查修复分开。
- 数据：新增来源及资金配置列不删除旧字段；每次更正保留旧版。两台已升级并同步后，新增 schema 按项目规则视为不可逆，不执行自动删列降级。生产数据如需恢复，先用现有全量备份工具备份，按恢复后重建首次同步流程处理。
- 配置：沿用原“有临时人员”开关；新增资金配置随期间快照保存，更正保留原版本，不改变既有单位身份或输出根目录。
- 发布：未合并、未安装；若未来发布后需撤销，回退代码并升一个更高版本，两台同时安装，不能安装更低版本。版本号仅通过 npm 修改。

## 实际验证结果（2026-10-17）

验证状态：**功能代码、构建及新增回归已验证；Windows 安装包与实体打印机仍待验证。** 所有工资、人员、银行账号及数据库样本均为虚构测试数据。未访问、修复或同步生产数据库。

### 命令与基线对比

下列 npm 命令均在 `app` 目录执行。最终构建与完整测试在源代码冻结后运行；随后仅补充本实施记录。

| 检查 | 实际结果 | 说明 |
| --- | --- | --- |
| `npm run typecheck` | 通过 | 最终 `npm run build` 再次包含 `vue-tsc --noEmit`，没有新增类型错误。 |
| `npm test` | 183 个文件；1,385 项，1,383 通过、2 失败 | 相比基线增加 95 项通过；失败仍是基线原有的两个环境问题。完整测试允许已有测试使用本机回环端口。 |
| `npm run build` | 通过 | renderer、main、worker、preload 构建及 worker import 修补通过。 |
| `npm run check:scripts` | 26 个脚本，失败 0 个 | 同名注入脚本仍复用公共脚本，未更改门户自动化。 |
| `npm run test:local-master-cycle` | 3 个文件、56 项全部通过 | 包括三张工资表“空表全量、非空只增不改”及月结/历史流程。 |
| `node scripts/run-temporary-payroll-report-pdf-test.mjs` | 实际 Electron PDF 生成与文字断言通过 | 使用隔离的临时显示环境、中文字体和虚构样本；另已检查页面图像。 |
| `npm run dist` | 未通过，环境限制 | 首次被下载网络限制阻断；允许下载后进入 Windows NSIS 阶段，因缺少 Wine 报 `spawn wine ENOENT`。没有生成可交付且验证通过的安装包。 |

两项既有失败分别为：

1. `monthlyPayrollPrintVisibility.test.ts`：原有 Electron 打印测试在当前 Linux/root 显示环境下无法按原测试启动方式完成。保留原测试与断言；本次临时工资的真实 Electron/PDF 验证另行通过，不把它当作该原测试已修复。
2. `reimbursementImportPaths.test.ts`：Windows 字面路径与 Linux 解析后的路径断言不一致。未修改该模块或断言。

既有临时工资测试仅适配已确认的业务语义：开启临时人员功能的测试 fixture、将“缺失大额医疗列”样本改为确实缺列（不再用明确的 0 冒充缺失），以及在完整个税核对结果中断言新的完整性标志。没有删除、跳过测试或减少金额断言。

### 关键业务与同步验证

- 台账保存：工资与单位承担计算独立；缺失、明确零值、导入/人工/历史来源分别保留；非法金额及损坏 JSON 不以默认值掩盖。
- 版本与并发：保存生成完整新版本，历史版本保留；导入绑定预览解析内容指纹和目标版本；人工修改后重导必须明确确认。单位、开关、归档、版本及异步核对结果在服务端提交前复核。
- 月度状态：重新打开工资报账页可读取已保存的临时月份；月份、版本、设置变化时忽略过时响应。同步发生在其他页面时，再回到同一工资表也会刷新。
- 权限与边界：实际 preload → 安全 IPC → 业务处理器验证查看、修改、输出权限，授权和首次同步门禁仍生效；拒绝导入路径穿越，审计中脱敏完整工资载荷。
- 输出：HTML、Excel、PDF 与纸质打印共享服务端版本快照；预览不写输出记录，成功输出才保存快照，失败/取消清理临时资源。完整快照保留单位部分，显示隐藏不删除数据。HTML 转义、Excel 文本单元格、前导零银行账号、旧版输出和并发修改均有回归覆盖。
- 同步：使用两个独立的真实 SQLite 测试数据库，运行现有加密首次基线及增量同步。验证新增字段、全部历史版本、三组资金配置、金额来源、支付事实和输出快照；验证新增、修改、删除及级联关系通过 `sync_uid` 正确关联。机器文件路径不跨机器；版本不一致时在清空业务数据前拒绝导入。

### 界面与打印的实际操作验证

29 项页面/展示回归包含实际生产 SFC 挂载交互及 `App.vue` 同步刷新回归。另在隔离 Electron 环境中使用真实 Vue 页面和 Element Plus 控件完成下列操作，检查截图和运行错误记录：

1. 打开临时工资月度列表：显示虚构的 2 人，应发 1,410.00、个人代扣 180.00、实发 1,230.00、单位承担 319.00。
2. 打开人员明细编辑：个人收入、个人代扣、单位承担及金额来源分组可见。
3. 保持默认选项预览：隐藏单位承担，个人工资金额不变。
4. 勾选“输出包含单位承担”再次预览：显示单位分项，预览与页面所选月份/版本一致。

实际 PDF 使用 80 人样本，个人版 13 页、完整版本 12 页，均为 A4 横向。已核对首尾人员、跨页表格、三组资金归属、银行账号前导零、大金额以及中文显示；两版应发均为 1,250,577.89、实发均为 1,250,397.89。完整版本的单位承担 319.00、公积金单位 75.00 只在包含单位部分时出现。上述页数是本次虚构样本的实际输出，并非固定页数要求。

生产操作系统的实体打印机、Windows 打印驱动、安装包安装与两台生产机器升级未执行：当前环境没有这些设备及运行条件。安装包仍需在 Windows 环境完成 `npm run dist` 和安装验收，不能用本次构建通过替代。

### 剩余事项与文档同步

- 本功能具备独立临时工资数据库台账、资金归属记录和完整明细输出；正式财政凭证、保险支付导入按资金性质拆分，仍需真实科目与导入格式依据。未自行填写映射，未宣称正式支付链路已经拆分。
- 既有两项环境测试失败和安装包环境限制均如实保留；未修改依赖或 CI 来绕过检查。
- 已同步业务规则、临时人员实施文档与已知问题，记录旧版来源不完整、重新导入确认、按月资金配置、输出选项和同步要求。
- 四层回滚按上文执行，尤其是两端已升级并同步后的 schema 变更不可逆，以及发布回退必须升更高版本。

相关历史记录：R-GZ-20261017-01 打印状态混入、R-GZ-20261017-07 临聘个税来源、R-GZ-20261015-13 单位锁，以及已有人工主本被导入覆盖和异步生成期间数据变化案例。
