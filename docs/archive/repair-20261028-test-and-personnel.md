# 2026-10-28 测试运行环境与人事详情修复

## 授权、快照与调查

用户在确认“测试环境 → 已确认问题 → 内网离线回归/现场验证”的分阶段顺序后要求开始。此次完成测试入口和人事详情修复；高风险备份修改仅准备方案，未实施。没有操作生产数据或连接内网门户。

- 分支 main，起始 commit `84374eacc6e45f1fac1465cf3e98bf253243b509`，版本 2.6.57。
- 起始未提交内容：docs/review-findings.md（本会话前轮 B42），未跟踪 Claude导出/、audit-test-results.json。三项保持原样；未提交、暂存或还原。
- 已核对 AGENTS.md、maintenance-rules、architecture 核心清单、known-issues 的 ABI/换行/路径/输出清理记录及 B41/B42。
- 修改前重新运行完整 Vitest（默认宿主 Node）、typecheck、build：完整测试退出 1，类型错误 0，构建退出 0。失败基线详见同源码 B42 的 1831/1841、10 项失败；本次 JSON 输出未写入既有 audit-test-results.json。
- 业务影响：测试入口只被 npm test/CI 调用；Vitest 配置作用于测试收集。安全 harness 只由 test:electron-security 调用。人事详情 watcher 由选择人员、主列表刷新、关闭详情/切表触发，经已有 listPersonnelChildRecords IPC 读取子表。没有修改 IPC、权限、表结构、同步登记、导入识别、工资写入、月结或备份范围。

## 计划与实际文件

第一阶段实际文件与事前声明一致：

- app/package.json：test 改为分组运行脚本；版本和依赖不变，lockfile 无需改。
- app/vitest.config.ts：host/electron 测试集合互补，不删除或跳过用例。
- app/scripts/run-unit-tests.mjs（新增）：总入口、并发上限 4、失败码传播和分组报告。
- app/tests/unit/startupFailureGuard.test.ts：源码 CRLF 规整为 LF，保留原有保护断言。
- app/tests/unit/temporaryPayrollIpc.test.ts：预期路径使用 path.join，确认字段断言原样保留。
- app/scripts/run-electron-security-test.mjs、electron-security-harness.ts：准备合法的独立测试根、真实隔离标记、独立 Electron 目录，子进程退出后父进程清理；新增越界拒绝检查。
- 本维护记录（新增）。

第二阶段另行调查并声明后，实际新增范围：

- app/src/renderer/src/components/WorksheetView.vue：唯一修改的业务文件。
- app/tests/unit/personnelChildSelection.test.ts（新增）：执行当前 watcher，使用真实 Vue watch/effectScope 生命周期及延迟 IPC。
- app/tests/fixtures/personnel-child-selection.json（新增）：两个虚构人员，不含生产信息。

人事问题用 B42 / R-GZ-20261028-01 定位，以区别 known-issues 中同日期编号的差旅事项。当前 watcher 每次选择注册失效清理；只允许当前请求修改子表和 loading，切换先清空子表。关闭详情、切表和卸载均使旧请求失效。未改变查询、编辑、删除或工资计算。

## 测试运行方式与边界

完整入口（app 下）：

```powershell
npm.cmd test -- --reporter=dot --silent
npm.cmd run typecheck
npm.cmd run build
npm.cmd run test:electron-security
```

Windows 分组：

- host：除以下两个文件外的全部 tests/unit/**/*.test.ts，以宿主 Node 运行。
- electron：developmentIsolation.test.ts、temporaryPayrollOutputService.test.ts，以现有 Electron 的 Node 运行时运行。原生数据库 ABI 与生产依赖一致，文件输出断言在发布运行时执行。
- 非 Windows 两组均使用宿主 Node；本机没有验证 Linux CI。Electron 安全集成检查明确仅支持 Windows，与 CI flows 的现有位置一致。
- 任一组失败，总命令非零；第一组失败也继续第二组。不设置 passWithNoTests，不改变测试超时，不自动安装或重建依赖。
- 本入口用于完整检查。单文件诊断可直接执行 node node_modules/vitest/vitest.mjs run <文件>；原生测试须使用对应 Electron 运行时。传入只属于一组的文件过滤器会让另一组“无测试”报错，不能把这种诊断命令当作完整检查。
- 若指定 --outputFile=report.json，两组分别写 report.json.host.json 与 report.json.electron.json，不覆盖彼此。JSON stdout 也是两组输出，不能当作一个 JSON 对象解析。

这次是建立明确的标准测试运行方式，**并未修复所有跨运行时兼容问题**。宿主 Node 的校聘清理差异、Electron Node 的旧 PDF 解析器问题、Electron 下备份故障注入后的目录清理问题仍保留调查记录；没有修改业务清理、ZIP 或 PDF 依赖来让结果变绿。安全集成不绕过开发隔离检查，不复制真实数据库、授权或凭据。

## 实际验证

| 检查 | 实际结果 |
|---|---|
| 第一阶段 npm test -- --reporter=dot --silent | host 219 文件/1769 项，electron 2 文件/72 项；合计原有 221 文件/1841 项全部通过，0 跳过 |
| 人事新回归，修业务前 | 6 项：5 失败、1 通过，复现顺序返回串显、逆序覆盖、旧失败清空新结果、关闭后回填及卸载后写回 |
| 人事新回归，修业务后 | 6 项全部通过，断言未改 |
| 最终 npm test -- --reporter=dot --silent | host 220 文件/1775 项，electron 2 文件/72 项；合计 222 文件/1847 项全部通过，0 跳过 |
| typecheck | 两阶段修改后均退出 0；0 类型错误 |
| build | 基线、第一阶段、第二阶段均退出 0；原有大 chunk/混合导入提示，未打包安装程序 |
| test:electron-security | 退出 0；真实沙箱 preload、CSP、可信/非可信 IPC、隔离目录越界拒绝、SheetJS/ExcelJS worker。日志中非可信 IPC 拒绝为预期负例 |
| runner 失败传播检查 | 传未知选项时两组均执行并返回整体 1；未运行任何业务 |
| runner 实际脚本内存探针 | 模拟第一组失败、第二组失败、两组成功，均验证运行两组、退出码正确、报告路径分离、Electron 环境变量不污染 host；退出 0 |
| node --check scripts/run-unit-tests.mjs | 退出 0 |
| git diff --check | 退出 0，只有 Git LF/CRLF 提示 |

未执行：本轮 local-master-cycle/双库同步专项（未改工资写入、月结或同步）；Linux CI；人工 GUI 点击；生产应用、真实门户上传、真实双机、Office/打印机；dist/安装/部署。单元测试中的虚构数据和隐藏测试窗口不等于生产验收。

## 四层回滚和剩余工作

- 代码：按本记录文件清单撤回本次差异；保留原有 B42 报告和未跟踪内容。业务仅需撤回 WorksheetView 的 watcher 变化。没有提交，不能用整仓 reset。
- 数据：没有生产写入、schema 或迁移，无生产数据回滚；测试只创建临时虚构文件，测试目录由各自清理流程回收。
- 配置：测试脚本和 Vitest 配置随代码回退；隔离环境变量仅子进程生效。单位、业务根目录、授权和同步配置未改。
- 发布：没有安装包或发布，无发布回滚；若以后发布，按项目单调递增版本及两端同版规则处理。
- 文档：新增本记录；未改已有 review-findings 的历史审查状态，B42 人事问题的最新维护状态以本记录为准。P2 修复未强制新增 known-issues 条目。
- 剩余：备份一致性修复待核心组件确认；9 项内网暂缓问题未修、未上传；运行时兼容性调查不因标准入口通过而自动关闭。

## 下一阶段待确认：全量备份一致性（R-GZ-20261024-01）

**根因**：backup.ts 的 buildFullBackupPackage 先取得 SQLite 快照，再异步遍历附件；普通业务操作可在这段间隙删除票据并移动附件。清单字节/哈希自洽不能保证数据库路径关联完整。

**拟修改清单**：

1. app/src/main/services/backup.ts：让完整打包操作复用现有 withExclusiveBusinessOperation，保护从数据库快照到文件收集及包写出的整个区间。保存对话框放在独占外；不改变备份格式、范围、路径、恢复策略。
2. app/tests/unit/backupWalSnapshot.test.ts：增加真实临时 SQLite/附件的并发场景和嵌套/失败释放回归。
3. 新增一份脱敏 fixture（如测试需要），并在本记录追加验收结果。

**调用方与风险**：普通 backup:create-full IPC → createFullBackup；旧 ZIP 恢复 → createFullBackupAtPath；新格式恢复内部 → createPreRestoreFullBackup；它们共享打包函数。工资/报账 IPC 已由 withBusinessOperation 包裹，导入和同步服务也有业务关卡。复用现有可重入身份，不修改 businessOperationGate、syncEngine、IPC 策略或恢复流程。主要风险是独占期间业务提示稍后重试，以及恢复内部嵌套误用造成自锁。操作系统外部直接修改文件不受应用锁控制，不能承诺原子文件系统快照。实施时如发现必须改其他后台写入文件，应重新报告范围，不顺手扩大。

**预定验收**：快照后暂停、正常删除/移动入口被拒绝且附件关联完整；已经运行的普通操作使备份明确拒绝；同 owner 嵌套备份成功；快照/读取/写包失败均释放关卡；WAL、清单、恢复前安全备份及旧 ZIP 恢复回归保持通过。全部使用临时虚构数据。

**四层回滚**：代码只撤备份包装与测试；不修改生产数据，无数据回滚；无业务配置/schema/备份格式变化；不发布，后续正式发布若回退仍升新版本并双端一致。

**确认依据**：architecture.md“备份”核心组件清单明确列出 backup.ts/globalBackupService.ts，AGENTS.md 要求核心组件修改调查后等待人工确认。因此本轮已完成低风险工作和具体方案，备份源码保持未改，等待该阶段确认。

## 备份阶段实施（用户随后回复“好”确认）

本节更新上节待确认状态：已获得确认并实施 R-GZ-20261024-01。分支仍为 main，HEAD 84374ea，版本 2.6.57。既有人事、测试入口、审查文档等未提交改动全部保留；本阶段目标 backup.ts 和 backupWalSnapshot.test.ts 修改前干净。

实际修改与批准清单一致：backup.ts、backupWalSnapshot.test.ts、新增 tests/fixtures/backup-attachment.json，以及本记录。业务代码仅增加共享打包入口的独占包装，保护数据库快照、文件收集、压缩及落盘整个过程；保存对话框仍在独占之外。同一次恢复调用使用既有身份重入，不修改业务关卡本身。未改任何备份根目录、包格式、数据库结构、同步规则、IPC、依赖或版本。

验证使用临时 SQLite 和脱敏附件，不读取生产数据：

- 修改前：npm.cmd test -- --reporter=dot --silent，222 文件 / 1847 项通过；npm.cmd run typecheck 和 npm.cmd run build 均退出 0。
- 先补测试：原代码下新增并发场景 2 项失败，显示删除附件操作和忙碌时备份均未被拒绝；其余 7 项通过。
- 修改后专项：npx.cmd vitest run tests/unit/backupWalSnapshot.test.ts tests/unit/fullBackupRestore.test.ts tests/unit/globalBackupOutputRestore.test.ts --maxWorkers=2，3 文件 / 25 项全部通过。覆盖 WAL、清单、新旧格式恢复，以及新增的快照间隙删除拦截、其他业务忙碌拒绝、同身份嵌套、快照/读取/写包失败释放及重试。
- 修改后完整单元：npm.cmd test -- --reporter=dot --silent，host 220 文件 / 1781 项，Electron 2 文件 / 72 项，共 222 文件 / 1853 项全部通过，无跳过。
- 修改后 npm.cmd run typecheck：退出 0，无类型错误。
- 修改后 npm.cmd run build：退出 0；保留现有大 chunk / 混合导入提示，未生成安装包。
- git diff --check：退出 0，仅 Git 换行提示。

回滚：代码仅撤本阶段四个文件的增量，保留前阶段和原有改动；数据没有生产写入或迁移，无数据回滚；配置没有业务配置变更；发布未执行，后续发布若需撤回仍须回退代码后升新版本、两台机器同版，不能降级安装。

边界：应用业务关卡不能阻止系统外部程序直接改文件。并发删除回归通过真实业务关卡调用模拟删除，不等于人工点击完整 UI 验收。本轮未运行生产备份/恢复、真实双机、内网业务提交、打包/安装、工资月结专项；本轮未改对应流程。9 项内网暂缓事项及跨运行时兼容性调查仍未关闭。未改既有 review-findings.md；最新状态以本节为准。
