# 年度调整与五险核定实施调查

> 本文记录首次调查时状态。用户随后已批准批次 A 公共接口及写入门槛，实施与最新验收见 `annual-adjustment-phase-a.md`；本文的“待确认”和“尚未实现”不代表最新状态。

## 状态与隔离

本记录为实施第一批交付：调查及现有编排特征测试。年度拆分、核定和历史补扣尚未实现，不得据此发布。

- 主机：ZBOOK；实际源仓库 `E:\工资报账`，origin 为 `https://github.com/jameslcjq/gzbz.git`。
- 源 main、codex/review-fixes-current 均为 `04b5d71f75350cec04b269abe98cbc44ac96de04`；版本 `2.6.51`。
- 原工作区只有未跟踪目录：`Claude导出/`、`app/release-audit-approved-verified/`、`app/release-audit-month-sync-verified/`、`app/release-audit-offline-verified/`、`app/release-audit-recovery-2/`、`app/release-audit-recovery-verified/`、`app/release-audit-recovery/`。全部保留。
- 独立副本：`C:\Users\work\Documents\Codex\2026-10-17\task\gzbz`，分支 `codex/annual-assessment-04b5d71`；副本 origin 指向本地源仓库，不推送。
- 通过 junction 复用源 app/node_modules，未安装或升级依赖；实际 Vitest 为 4.1.11。不是重新按 lockfile 安装的洁净环境。
- 已读取根 AGENTS.md、CLAUDE.md、maintenance-rules.md、architecture.md，并检查 known-issues.md。仓库只有根 AGENTS.md。

## 调查结论

年度唯一应用链：`AnnualAdjustmentPage.vue` 的 `applySocialInsuranceBase` 调用 → preload 同名方法 → `adjustmentIpc.ts` 的 `social-base:apply` → `annualAdjustment.ts` → `annualAdjustmentHelpers.ts`。

预览链同构，对应 `social-base:preview`。两个服务分别调用 `resolveSocialBaseSource` 和 `buildSocialBaseIntegratedPlan`，没有共同持久化的预览编号、导出版本或目标原值确认。

当前 apply 顺序为：检查批次选择 → 修改原工资 Excel → 数据库更新 → 社保/公积金导出 → 变动明细。`writeDatabase=false` 只控制数据库，不能阻止 Excel 修改。`writeAnnualValuesBackToSalaryWorkbook` 先备份，然后把 `salaryOutputPath` 设为原输入路径。公积金账户文件成功后还会移动归档。因此“只生成核对表”不能直接复用现有 apply。

`applyIntegratedPlan` 对工资字段、合计重算和相关报表失效已有事务，但这不覆盖随后的报表文件生成，也没有同一事务内的预览回执。不能把导出失败解释为工资未变。

依赖：单位设置、工作表元数据与数据库、工资解析器、基数/公积金模板、固定输出路径、工资合计规则、报表失效、批次选择。正式拆分影响公共 IPC 和三表写入条件；持久化台账还影响 schema、同步、备份恢复及旧记录兼容。此次未改以上业务代码。

历史记录检查：

- R-GZ-20261014-20 已保护无效/重复批次选择。
- R-GZ-20261014-21 已保证全部人工选择可见，且在文件回写前验证。
- R-GZ-20261014-11 已有 `monthly_payroll_backpay_push_ledger` 保全推送凭据。这不是本次新增一次性补扣的安排/执行台账，恢复、同步、重建仍需专门验收。
- `backpayAdjustmentRows.ts` 当前只识别七个既有通道（岗位工资、薪级工资、岗位津贴、生活补贴、绩效工资、补发工资、补扣工资），尚无“支出一”社保补扣通道。本次未修改字段或符号。

## 已实施的独立部分

只新增 `app/tests/unit/annualAdjustmentWorkflowCharacterization.test.ts` 和本记录，与修改前声明一致。测试完全 mock 文件系统、数据库及业务边界，使用虚构人员，不创建真实工资文件。

四项特征：预览不调用写入；关闭数据库回写仍调用 Excel 回写；申报导出失败时工资写入已经发生；批次选择错误在任何写入前阻止执行。

这些是现状特征测试，不是目标验收通过。获批拆分后须将危险现状断言替换为经批准的新行为断言，并新增真实临时 SQLite/Excel 与挂载 UI 测试，不能保留危险行为以迁就测试。

## 验证

- 修改前 `npm.cmd run typecheck`：通过。
- 修改前 `npm.cmd run test`：162 文件，161 通过、1 失败；1102 项通过、2 失败。
- 两项失败均为 `startupFailureGuard.test.ts`：源码字符串断言依赖 LF，Windows 检出 CRLF 导致匹配失败；属于基线问题，未修改断言或源文件换行。
- 新增测试单独运行：1 文件、4 项通过。
- 修改后 `npm.cmd run typecheck`：通过；全量 `npm.cmd run test`：163 文件，162 通过、1 失败；1106 项通过、同样 2 项基线失败。没有新增失败。
- `npm.cmd run test:local-master-cycle`：3 文件、44 项通过，含临时真实 SQLite 持久化用例。
- `npm.cmd run build`：通过，仅独立副本生成构建输出。当前 package 的 build 没有调用 build:helper，与 AGENTS 的旧描述不同；未执行 .NET helper 打包。
- lint：package 未配置，未运行。
- 新年度真实 SQLite/Excel、挂载 UI、迁移和恢复演练：未执行，因为新业务实现待具体确认。
- 安装包、安装版本核验及部署：未执行；未启动或修改生产实例。
- 原始日志保存在副本 app 下 `baseline-*.log`、`annual-characterization.log`、`final-*.log`，均不提交。

## 待确认与缺项

已提交批次 A 的具体确认问题，状态为待回复，不是被拒绝：

新增年度导出接口；原应用改为接受已导出的预览编号和版本；服务端验证源内容、目标原值和工资期，取消原 Excel 默认覆盖。计划文件为 AnnualAdjustmentPage.vue、annualAdjustment.ts/helpers、shared/types.ts、adjustmentIpc.ts、preload.ts、ipcSecurity.ts 及测试。先实现会话版本门槛，不能宣称跨重启防重；持久化台账须另报 schema、同步、备份及迁移精确设计。依据 `docs/maintenance-rules.md` §3.2：“修改公共 API 的参数、返回结构或语义”必须人工确认。用户本次授权也明确保留该门槛。

VBS 查找范围为仓库（含未跟踪目录）、`D:\预算`、`D:\Studio\下载`，未发现 `.vbs`；不代表整机不存在。尚缺最终 VBS 路径和批准脱敏样例对应关系、舍入时点、历史适用区间、跨险种抵销和临时人员适用项。没有读取真实工资 Excel 来替代样例。B/D 的业务计算不能猜测实施。

## 四层回滚

- 代码：本批只有测试和文档，可逐提交 revert；原 main 和现有修复分支未改。
- 数据：没有新增 schema 或业务写入，无需数据恢复；不得删除生产补发台账。
- 配置：无版本、依赖清单和业务配置修改。junction 仅属于隔离验证环境。
- 发布：未发布。未来如发布后撤回，应回退代码后升新的版本号并两机一致安装，不能降级安装旧版本。

无数据修复需求；没有将任何新功能标记为完成。
