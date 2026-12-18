# 打印设置与输出一致性修改（2026-10-17）

## 已确认的范围

用户在讨论报表缩放、系统中文字体、A4 纸张和针式报销凭证后明确要求“修改”。本次按该方案执行。仓库功能冻结、超过五个业务文件和打印 API 扩展所需的确认已由本次明确指令覆盖；不修改这些维护规则。

- 普通报表保留 A4 整页，以及 A4 供纸、每页顶部 210×130 毫米内容的裁剪版。
- 页面显示最终有效缩放，允许小数和放大；推荐值可恢复。迁移既有隐藏缩放与用户校准。
- 读取本机实际安装且具有常用中文字形的字体。字体选择、缩放和偏移按本机打印机、表型、纸型保存。
- 工资报表预览、打印、PDF、凭证附件页数采用一致的 HTML 和设置。字体加载完成后分页，页数缓存包含版式。
- 针式报销凭证保留既有纸张、坐标和 100% 物理比例；字体、字号和偏移独立保存。
- 临时人员输出继续区分个人部分和单位部分，保留既有 A4 横向；显示、打印和 PDF 使用同一设置。

## 变更前快照与调查结论

- 分支：`codex/temporary-payroll-ledger-20261017`。
- 提交：`25a5f87741037ca4422101262b7a71c85fda6bd0`；版本：`2.6.52`。
- 工作区：无已有未提交修改。
- 本次重新运行类型检查和构建：均通过。
- 单元基线：1,385 项；1,382 通过、3 失败、0 跳过。`reimbursementImportPaths` 的 Windows 路径断言和 `monthlyPayrollPrintVisibility` 的 root/Electron 启动限制为已知环境问题。`mobileInitialSyncGuard` 额外失败已单独复核为沙箱不允许监听回环端口；允许本机回环后原测试通过，未改测试或业务代码。
- 历史检查：已阅读 `AGENTS.md`、`maintenance-rules.md`、`architecture.md` 和 `known-issues.md` 打印、临时工资输出、页数等待期间并发保护相关记录。

根因：普通工资报表的 Electron 缩放再次叠加 Vue 内的 0.883 / 0.91；独立工资 HTML 不接收这些设置；普通报表 PDF 使用另一套附加表渲染；报账明细的屏幕纸张视图未应用实际打印缩放。原工资凭证字体是硬编码候选，字体和字号不随设置保存。

### 调用方与影响边界

- `MonthlyPayrollPage.vue`：当前报表、全部打印、工资表预览、PDF 导出、工资/遗补/退休房补附件计页。
- `salaryHtmlPrintService.ts`：由打印 IPC、页数缓存、工资生成及旧记录页数补全调用；`salaryPrintHtml.ts` 是其公共排版入口。
- `monthlyPayroll.ts`、`monthlyPayrollRuns.ts`：仅传入本机打印设置，保持业务独占、金额计算和封存规则。
- `TemporaryPayrollPage.vue` → 临时工资输出 IPC → `temporaryPayrollOutputService.ts` → `temporaryPayrollReport.ts`：只扩展呈现参数，Excel 数值和业务快照不随字号改变。
- `InvoiceList.vue`、`ArchivedInvoiceList.vue` → `reimbursementPrint.ts` / `ReimbursementPrintControls.vue` → 报账打印 IPC：保持针式纸张尺寸和填写位置。
- `TravelReimbursementDocuments.vue`：只修正多页共用字体选择器的作用范围，保留最后一页无额外空白页。
- 共享本机字体查询经可信主窗口 IPC 使用；不放开门户 webview 的权限。
- 无数据库 schema、同步表分类、导入识别、月结、业务路径、备份范围、依赖变更。打印配置继续属于已有本机设置键，不随两机业务同步交换。

### 计划业务文件清单

- `app/src/shared/types.ts`、`salaryPrintPaper.ts`、新增 `reportPrintSettings.ts`、新增 `monthlyReportPrintStyles.ts`、`temporaryPayrollReport.ts`。
- `app/src/main/services/printSettings.ts`、新增 `systemPrintFonts.ts`。
- `app/src/main/ipc/handlers/printAndRunsIpc.ts`、`app/src/main/ipc/ipcChannelPolicies.ts`（如现有策略抽取路径不同，以同名策略文件为准）、`app/src/preload/preload.ts`。
- `app/src/main/services/monthly-payroll/salaryPrintHtml.ts`、`salaryHtmlPrintService.ts`、`salaryPrintPageCache.ts`、`monthlyPayroll.ts`、`monthlyPayrollRuns.ts`。
- `app/src/main/services/temporary-payroll/temporaryPayrollReport.ts`、`temporaryPayrollOutputService.ts`。
- `app/src/renderer/src/components/MonthlyPayrollPage.vue`、`TemporaryPayrollPage.vue`、新增 `SystemPrintFontSelect.vue`，新增 `app/src/renderer/src/printing/systemPrintFonts.ts`，必要的纯打印设置辅助文件。
- `app/src/renderer/src/reimbursement/modules/reimbursement/views/reimbursementPrint.ts`、`ReimbursementPrintControls.vue`、`InvoiceList.vue`、`ArchivedInvoiceList.vue`、`invoiceListHelpers.ts`、`TravelReimbursementDocuments.vue`。
- 对应的脱敏 fixtures、行为回归与隔离 Electron 纸面验证脚本；本文和 `known-issues.md`。
- 通过 npm 同步递增 `app/package.json` 和 `app/package-lock.json`，供两台机器从同一提交打包。

### 实际范围与计划差异

本次共 53 个文件：33 个 `app/src` 文件、13 个测试、3 个隔离检查脚本、2 个版本文件、2 个文档。修改前没有用户未提交的工作。

调查与实现过程中明确落到的直接辅助文件为 `shared/reportPrintPagination.ts`、`renderer/src/monthly-payroll/reportPrintRequests.ts`、`renderer/src/monthly-payroll/printOptionsCache.ts`、`renderer/src/printing/printSettings.ts`、`reimbursementReportPreview.ts`，以及报账本机设置白名单 `main/reimbursement/security/settingsAccess.ts`。这些分别服务于实际分页、统一请求、阻止迟到初始化覆盖新设置、局部保存及报账预览，没有扩展到工资计算、同步或路径修复。

按三个问题分别提交：R-PRINT-20261017-01 为共享设置、工资与临时工资输出；R-PRINT-20261017-02 为报账预览与针式凭证；R-PRINT-20261017-03 为差旅多页字体选择器。版本通过 `npm version 2.6.53 --no-git-tag-version` 修改，lockfile 同步。

## 修改后的具体行为

### 报表纸张与最终比例

- 工资及普通报表：A4 整页，或 A4 供纸、顶部 210×130 毫米裁剪区。裁剪版的 PDF 仍是 A4，裁剪区下面留白，屏幕参考线不打印。
- 临时工资：默认保留 A4 横向，也可选择裁剪版；个人/单位列开关独立生效，所有输出仍包含全月已保存版本，不受页面搜索筛选影响。
- 最终比例支持 10%–200%、0.1% 精度；字体和毫米偏移一起按本机打印机、报表、纸张保存。旧自动生成比例迁移为原 UI 比例乘 0.883，汇总和退休房补为乘 0.91，已经实际以 100% 输出的工资和临时工资保留 100%。打印驱动请求保持 100%，不再叠加隐藏缩放。
- 打印纸面超界、合并块放不进一页或文字/金额超出单元格时明确阻止输出。五险一金的 21 行合并模板通过调整行距与上下留白适应裁剪区，保留 9.5pt 与默认 100% 比例。

### 预览、字体与实际输出

工资和临时工资先等待字体加载，再测量真实高度、重复表头和完整合并区域，生成明确的逐页静态 HTML。预览、PDF 和打印使用同一排版。返回页面的预览 iframe 不允许脚本；隐藏测量窗口只运行主进程传入的受控分页代码，HTML 的 CSP 禁止页面脚本，并保留隔离、沙箱、禁止 Node、导航与新窗口的设置。故意嵌入的内联脚本哨兵在实测中未运行。

报账明细和导入表复用同一个分页 DOM；末行与合计一起移到最后一页，合计只出现一次。原归档浏览表的备注继续显示在浏览表，纸面预览按实际打印的四列显示。

字体列表取本机实际安装且有常用中文字形的字体，不按一组硬编码名字假定存在。缺失的已选字体会提示，不自动替换。指定字体时工资计页重新测量，避免字体卸载或同名字体更新后命中旧缓存。选择模板默认时保留工资金额和证件列的原字体规则。

针式报销凭证保持 230×132 毫米、原坐标及 100% 物理比例。字体、字号和偏移按凭证打印机独立保存；报账单行字形不再被原 16px 高的容器裁底。预印底板仅用于屏幕对位，成品由已有底板与输出文字共同组成。差旅既有纸型不变，只将多页字体规则应用到所有页。

### 页数与异步状态

- 工资凭证附件数使用当前字体、纸张、比例及同一个历史/当前工资与税源；不再退回旧快照页数伪装为当前值。保险凭证既有固定附件口径保留。
- 全部打印在激活凭证之后等待有效计页；打印中改变月份、报表或排版会中止后续发送，控件和页签也锁定。
- 临时工资重开预览立即移除旧 HTML，设置读取完成前不能输出；晚到的旧请求不能覆盖新月预览。
- 设置采用串行部分更新，迟到的初次读取不能覆盖其间保存的字体或比例。月度与临时工资各自的打印机/纸型不会互相覆盖。
- 本机偏好读取/保存允许工资查看权限；打印和 PDF 仍要求原输出权限。报账沿用自身设置权限，新增本机键不随两机业务同步交换。

## 风险与四层回滚

- 代码：打印修改独立提交，可 revert 后重新验证；修改前提交见上。
- 数据：不改业务数据或 schema，无需业务数据迁移或修复。临时工资仍保存原数值快照，呈现参数不参与资金核算。
- 配置：保留原打印字段供兼容；新 profile 只存在本机设置。可在界面恢复推荐值；精确回到旧校准可还原变更前本机打印设置备份。打印页数缓存为可重建数据，通过口径版本失效。
- 发布：保持单调递增版本；需要回退时 revert 代码、另升新版本，两台机器安装同版同提交；不要求安装旧版本。草稿 PR 不等于已发布。

## 验证记录

验证状态为**部分验证：代码与隔离纸面检查已通过，Windows 安装和实体打印待验**。

| 实际命令或检查 | 结果 |
| --- | --- |
| `npm run typecheck`；最终冻结源码后再次执行 | 通过，0 类型错误 |
| `npm run build`；`npm run dist` 内再次完整构建 | 源码构建通过 |
| `npm test -- --reporter=json --outputFile=…`（允许测试回环端口） | 193 个文件、1,440 项；1,438 通过、2 项既有失败、0 跳过、0 todo；新增 55 项全部通过 |
| `npm run check:scripts` | 26 个脚本、0 失败 |
| `npm run test:electron-security`（隔离 Xvfb/Electron） | 通过：CSP、preload、可信主窗口 IPC、SheetJS/ExcelJS 及打包工作簿 worker |
| `GZBZ_REPORT_PDF_PROFILE_CHECK=1 GZBZ_REPORT_PDF_FONT_FAMILY='Noto Sans CJK SC' node scripts/run-temporary-payroll-report-pdf-test.mjs`（隔离 Electron） | 最终四组虚构数据 PDF 通过；原脚本断言保留 |
| `node scripts/check-reimbursement-print-layout.mjs`（隔离 Xvfb、实际 Noto CJK 字体） | 实际 Vue 模板、报表/套打、超界阻止、差旅跨页字体通过 |
| 工资服务隔离 Electron 探针 | 真实虚构工作簿和生产模板结构；工资/遗补/自动生成/保险/汇总/退休房补共 9 场景、16 页，静态预览再输出与直接 PDF 逐页像素一致 |
| `git diff --check` | 通过 |
| `npm run dist` | 普通沙箱在下载构建组件时被网络限制；允许构建下载后到 Windows NSIS 阶段，因缺少 Wine 报 `spawn wine ENOENT`，未获得通过验收的安装包 |

完整单元测试两项既有失败：`monthlyPayrollPrintVisibility.test.ts` 在原始 Linux/root 环境不能启动无 `--no-sandbox` 参数的 Electron；`reimbursementImportPaths.test.ts` 的 Windows 字面路径断言与 Linux 解析不同。原可见性测试还在隔离桌面中复核过，能启动并生成 PDF，但其旧 `pdf-parse` 报 `Illegal character` / `bad XRef entry`，该项仍记失败；未修改测试、降级断言或升级依赖使其变绿。新的纸面检查使用实际 Chromium PDF 与 Poppler/像素核对，不代替这项原测试的状态。

### GitHub CI 最终源码复核

打印源码提交 `4ce0132eda500d99f079ef6c3d2f9f3e31142075` 的 [CI run 39030762767](https://github.com/jameslcjq/gzbz/actions/runs/39030762767) 已完成，整体仍为失败。本节是该源码的验证补记，后续文档提交不改变被测源码。

- Windows：月结完整流程、两机同步完整流程和桌面源码构建通过；此前 PR #11 的完整同步超时在这次没有重现，原超时原因仍未定位，不能据此宣称已修复。
- Windows：Electron 安全回归在 `app:get-version` 的 `assertTrustedIpcSender` 报“该接口只允许可信主窗口的主页面调用”，后续同步服务 HTTP 回归被跳过。本地隔离测试通过不能替代这项 Windows 验收。
- 改动前 `3ed36d9`（2.6.51）的 [CI run 39006771178，attempt 3](https://github.com/jameslcjq/gzbz/actions/runs/39006771178/attempts/3) 已出现相同安全回归失败。相关 guard、主窗口信任登记、安全 harness、runner 和 workflow 在 `3ed36d9`、`25a5f87` 与本轮源码之间完全相同；字体/打印设置服务不在该 harness 的依赖链中。因此已确认失败早于打印改动，具体断言分支的失败原因仍待在 Windows 定位，不归为已确认的打印回归或误报。
- Ubuntu：类型检查通过；单元测试 1,438 通过、上述两项既有失败。注入脚本检查因前置测试失败被跳过；本地独立执行的 26 项检查通过。

### 纸面样本结果

| 虚构样本 | 纸型与比例 | 预览 / 直接 PDF |
| --- | --- | --- |
| 64 人工资和遗属 | 裁剪版，默认 | 4 / 4 页 |
| 同一工资样本 | A4，默认 / 102.1% | 均 2 / 2 页 |
| 自动生成左右页、五险一金、工资汇总 | 裁剪版，对应推荐比例 | 各 1 / 1 页 |
| 36 人退休房补 | 裁剪版 | 3 / 3 页，末人和合计完整 |
| 80 人临时工资，隐藏单位列 | A4 横向 100% / 裁剪版 95.5% | 12 / 12 页、14 / 14 页 |
| 同一临时工资，显示单位列 | A4 横向 92.5% / 裁剪版 90.5% | 10 / 10 页、14 / 14 页 |
| 45 行报账明细加合计 | A4 105.5% / 裁剪版 92.5% | 2 页 / 4 页，末行与合计同页 |
| 针式报销凭证 | 230×132 毫米，100% | 1 页，字形不裁底 |
| 超宽导入表 | 150% | 明确提示超界，没有提交打印 |

临时工资四组的每页文本和 72 DPI 渲染像素亦逐页相同；工资样本和报账样本已实际查看代表页及末页图像。验证包括金额完整、账号前导零、中文、单位列显隐、合计仅一次，以及数据行跨页无丢失。所有人员、工资和账号均为虚构，未使用真实业务库或真实打印机。

## 本机同步与验收

继续使用 `codex/temporary-payroll-ledger-20261017` 分支，之前的批处理无需改分支；同步后版本应为 `2.6.53`。按原教程运行 Windows 的 `npm.cmd run dist -- --publish never` / `npm.cmd run dist:copy2 -- --publish never`。构建、安装与实体试打是不同的验证步骤。

本机试打选同一份数据：先用模板推荐值核对，再换一个本机中文字体和小数比例，确认预览重新分页。A4 裁剪版测量顶部裁剪区；针式先打一张核对进纸和横纵偏移。让驱动使用正确纸型及 100% 比例，避免驱动再次适应页面。检查末行、合计、凭证附件数，并验证重启后、切换打印机后各自校准仍保留。单位列较多时 A4 横向可提供更大的可读面积。

## 剩余限制与其他已知事项

- Windows 的真实字体枚举、驱动、非打印边距和针式进纸误差未实机验证；屏幕缩放也不代表用尺量屏幕会等于纸张的物理尺寸。
- 当前环境缺 Wine，不能把源码构建或未完成的 Windows 产物称为已验收安装包。
- PR #11 先前的 Windows 完整同步超时仍未定位；最终源码 CI 的完整同步已通过，本次不改同步 harness、断言或时限，也不以单次通过认定原超时已修复。
- Windows Electron 安全回归在改动前和当前源码均因可信主窗口断言失败；HTTP 回归随之被跳过。相关代码未变，根因未定位，整体 CI 未全绿。
- 本次未改变既有业务资金计算、正式财政科目映射或临时工资与混合社保付款的后续业务边界。
- 已无新增阻断性的打印代码问题；上述平台、原测试和既有 CI 限制保留，不宣称整个仓库所有历史问题都已解决。
