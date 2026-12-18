# 临时人员单位长期配置：实施与回滚

目标副本：`C:\Users\work\source\gzbz-pr12-test`，基线 `5bc5da1ac8dec9b30a37c37ac841f6c950b91e4f`，2.6.53。工作区开始时干净。

## 范围与语义

只统一已有 hasTemporaryStaff 的生效边界。关闭后隐藏临时工资入口及其前面的间隔，不导入、不输出、不新封存/推进临时工资、不以临时名册参与保险核定。保留已有版本、历史只读、同步、备份及既有月结恢复与撤销保护。开关不表示本月是否发工资。

正式预处理与文件/预览生成共用范围核验，排在工资重算之前。社保按正式人数、正式个人代扣与申报逐项核验，医疗保留基本医疗加大额的合并口径；不明确期间、调整、未知险种/缴费方、企业养老、人数或金额不符均停止。税额必须匹配正式人员证件，不把混合文件全额继续用于正式付款。已知含临时人员的混合正式付款仍需可靠拆分及财政映射，本次没有补造映射。

## 验证

变更前类型检查、构建通过；全量 1606 通过、10 失败。失败为 developmentIsolation 6 项原生 ABI、startupFailureGuard 2 项源码文本匹配、temporaryPayrollIpc 1 项参数、temporaryPayrollOutputService 1 项清理。相关旧测试补足“临时业务启用”的显式配置，所有原断言保留；并发测试隔离新增范围核验，范围服务另用实际申报解析独立验证。

本地主本周期 82 项通过，含真实归档/撤销、空表全量/非空只增不改。新增关闭输出和关闭月结的回归在还原旧行为时均失败，恢复修复后通过。生产库与真实人员文件未读取、未写入。手动界面/真实打印机验收未执行。

## 四层回滚

- 代码：逐文件撤销本次变更，基线为上述 commit；不影响其他目录或分支。
- 数据：无 schema 变更、不修生产数据、不删旧记录；验证仅使用虚构内存库及临时目录。若产出已被外部系统导入或付款，撤回代码不能撤回外部结果，需另行核对处理。
- 配置：沿用原 unit 设置、同步策略、固定路径，未修改生产开关实际值。若用户以后调整配置，恢复原值并通过原同步流程保持两端一致。
- 发布：仅构建验证实例 1，版本未升、未安装。若将来发布后回滚，回退代码再用 npm 升更高版本，两台机器安装同一新版本；不得安装较旧版本号。

本次不提交、不推送，不修改三张工资表业务规则、数据库结构、IPC 通道/授权分类、同步登记和引擎、输出根目录或备份范围。


## 最终检查与变更清单

- `npm.cmd run typecheck`：0 类型错误。
- `npm.cmd run build`：变更前通过；最终 `npm.cmd run dist` 包含同一构建检查。
- `npm.cmd run test`：1618 通过、10 失败（1628 项），失败名称与基线逐项比较一致；新增 12 项通过。
- `npm.cmd run test:local-master-cycle`：82 项通过。
- `git diff --check`：通过。
- 未执行：生产安装、真实 UI 点击/打印、双机实物同步；本轮不操作生产数据或已安装程序。

计划与实际：沿用已确认的统一开关及追加的台账输出、临时月结、保险核定范围。实际业务文件 11 个：App.vue、SettingsDialog.vue、MonthlyPayrollPage.vue、insuranceAssessment.ts、localSalarySnapshot.ts、monthlyPayroll.ts、temporaryPayrollMonthClose.ts、temporaryPayrollOutputService.ts、temporaryPayrollStore.ts，以及新增 temporaryStaffBusinessPolicy.ts、temporaryStaffOutputScope.ts。回归文件 7 个，文档 2 个。

无需修改 appModules.ts（该分支已有独立临时入口）；无需修改导入内容识别与监控（仍应识别并保留临时来源、避免误入普通表），在临时导入服务入口拒绝停用调用。无需修改台账保存/核对已有开关保护，也不增加 IPC 或改动同步分类。正式工资表模式用自身源文件核验，integrated 模式用本地正式名册；二者不相互替代。

剩余风险：社保汇总只有险种人数和金额时，核验采取保守策略，正式名册人数或个人代扣无法对齐即停止，不能提供完整临时财政付款拆分；既有历史和已付款事实不自动重算。全量存量测试失败及真实界面验收未完成，因此状态为部分验证，不作为可直接发布的全绿版本。

## 最终验证安装包

最终构建经 npm run dist 的 build 阶段完成；默认打包的重复下载停滞后，使用本机同版本 Electron 42.11.3 完成：

npm.cmd exec --no -- electron-builder --win nsis --config.electronDist=node_modules/electron/dist

该命令退出 0；没有修改 package.json 或 lockfile。仅实例 1，未安装、未发布、未提交。

路径：C:\Users\work\source\gzbz-pr12-test\app\release\老九工资报账系统安装包-2.6.53.exe
时间（本机）：2026-10-18 13:19:09
字节：118379023
SHA256：2D9C2761FB6CC2671A96B4579BF9CDD3FF02393B010BFA3317A91F1E8DCAC176
Authenticode：NotSigned

这是同版本开发验证包，存在上述基线失败和未执行的实物验收，不能直接当作双机正式升级发布。
