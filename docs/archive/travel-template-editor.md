# 四种差旅单据可视化模板（2026-11-02）

【验证状态】软件自动化验证通过；实体纸张、现场打印机套打和安装运行未执行，待内网现场验证。完整单测仍有修改前已存在的一项失败，不能称全绿。

## 使用

差旅打印工具栏 → **编辑四种模板**。同一窗口切换出差登记单、差旅费报销单、学校报销单、财务支出审核监督表；最后点“保存全部四张模板”。四张各自保存，不会互相覆盖。

- 拖动蓝框文字，或选中右侧字段后输入左右/上下毫米、字号、宽度、对齐。正数向右/向下。上下填 10 表示相对当前默认位置下移 1cm。
- 同一单元格内的日期或金额大写位作为一组移动。签字空栏不自动填写。固定表格线、标题、金额计算及字段绑定不开放编辑。
- 差旅费报销单和学校报销单可改明细行距增量：第一行不动，后续各行累计增加间距。行数、分页规则不变；学校单仍每页四行。
- “恢复选中字段”或“恢复本张默认”仅改变草稿，保存后生效。关闭未保存草稿须确认放弃。保存失败保留草稿。
- 可上传空白单据 PNG/JPEG 作为参考底图，图片仅在编辑器显示，不随业务打印输出。选图最多 5MB，压缩后本地保存。恢复本张默认同时移除底图。
- 模板位置以现有已校准版式为起点；内置参考表格不等于实际印刷纸。先用“试打当前草稿（虚构数据）”核对纸面。试打需要已选打印机，只调用打印接口，不保存业务单据。
- 打印机整体纸型、偏移、缩放仍在原“打印设置”。模板仅本机生效，不随两机同步传输；不同打印机分别校准。

## 调查与变更范围

【根因/需求】原打印函数和 CSS 固定字段位置，细调需维护代码。用户已明确批准功能冻结例外，范围为四种模板一起编辑。

【变更前快照】main，84374eacc6e45f1fac1465cf3e98bf253243b509，package.json 2.6.57。未升版、未提交、未推送。工作区已有本轮此前测试运行器、备份互斥、人员子表、学校大写金额下移等改动；另有 Claude导出/、audit-test-results.json，均未纳入编辑器修改。package.json 原有未提交变更为测试命令，版本号未变。

【计划修改 = 实际业务修改】三个文件：

1. `app/src/renderer/src/reimbursement/modules/reimbursement/views/TravelReimbursementDocuments.vue`：入口、原打印流程接入、现有设置键读写。
2. 同目录 `TravelTemplateEditor.vue`：四标签编辑器及草稿交互。
3. 同目录 `travelTemplateLayout.ts`：纯配置验证、字段结构识别、绝对定位文字层、虚构预览数据。

辅助文件：`tests/unit/travelTemplateLayout.test.ts`、`tests/fixtures/travel-template-layout.json`、`tests/travel-template-renderer.mjs`；已有 `tests/unit/travelPrintDates.test.ts` 仅增加新依赖隔离，原断言未变。本说明文档。未超出三个业务文件的范围。

【调用方/影响】打印工具栏、单笔 printApplication、批量/全部打印、编辑器试打共用原 printOneForm。模板应用保留原文字占位，叠加定位文字，不撑高表格。原日期、计算、学校科目、四行/六行与页数测试均保留。

现有 `reimbursement.print.travel.layout` 设置增加 `fieldTemplates`，版本1；旧设置无该字段时保持默认。使用已有 settings.get/set 和 print.currentView，不新增 IPC、授权分类、数据库字段、同步表登记或依赖。不涉及导入、工资月结、历史工资、备份范围和实例路径。该设置键按既有设置同步策略为本地配置。

【历史问题检查】已查维护规范、核心公共组件清单、已知打印结束日期及学校科目来源回归；保留此前 school-expense 合计大写下移10mm的默认值。模板调整叠加于这个默认值。

## 实际验证

所有命令在 `E:\工资报账\app` 执行。

| 命令 | 结果 |
| --- | --- |
| 修改前 `npm.cmd test -- --reporter=dot --silent` | 1846通过、7失败：临时工资期间1项；Electron首项超时及后续业务互斥6项 |
| 修改前 `npm.cmd run typecheck` / `npm.cmd run build` | 均退出0 |
| 修改后 `npm.cmd test -- --reporter=dot --silent` | 1859通过、1失败；Electron72项全通过 |
| `npx.cmd vitest run tests/unit/travelTemplateLayout.test.ts tests/unit/travelPrintDates.test.ts tests/unit/travelReimbursementViews.test.ts tests/unit/travelDetailPrint.test.ts --maxWorkers=2 --reporter=dot` | 98项通过；最后设置保存合并调整后重跑仍全通过 |
| 修改后 `npm.cmd run typecheck` / `npm.cmd run build` | 均退出0；最终构建另记录于打包日志 |
| `node tests/travel-template-renderer.mjs` | 实际 Vue + Element Plus + Electron Chromium，四种表10mm位移、125%缩放拖拽、页面高度不变、保存失败保留草稿、保存四张重开、拒绝过期覆盖、四种模拟打印、学校四行及行距恢复全部通过 |

新增单测编号 TRAVEL-TEMPLATE-20261102，覆盖配置往返、四表独立、无效位移、禁止脚本底图/任意选择器/未知版本。新增单测最早失败是模块尚不存在，不宣称业务行为先红。

Electron验收只加载两个真实渲染组件与内存模拟 settings/print，不加载生产主进程、数据库或账号。独立 Chromium 配置目录及截图在临时 `travel-template-test-*` 目录。它不是实体打印验收。

【基线对比】类型错误0→0；单测失败7→1，其中剩余 `temporaryPayrollStore` 预期2026-09、实际2026-10，与修改前相同。没有修改/跳过失败断言。项目无 lint 命令。

【未执行】实体打印、安装、生产业务、内网门户、双机同步、工资月结专项：本次不改相应业务或数据，且无现场打印设备验收条件。隔离内网诊断失败项不是本次修复范围。

## 回滚与剩余事项

- 代码：只回退以上三个业务文件和本功能测试，不回退工作区原有修复；未创建提交。
- 数据：没有业务数据/数据库结构变更，不需要数据修复或还原业务库。
- 配置：编辑器逐张“恢复本张默认”并保存，清除模板调整；整体打印机参数保留。用户调整前应保留纸面参数记录。
- 发布：已发两机时不得降级安装旧版；回退代码后经用户批准升一个新版本，两机安装相同版本再同步。本次沿用2.6.57，属于尚未正式升版的本地构建。
- 不可逆部分：无。

【剩余风险】字段可被拖到纸外或相互重叠，界面限制±50mm但不能代替实纸检查；不同打印机仍需试打。字段位置依赖单据结构，未来修改表格骨架须迁移模板版本并补回归。现有模板与印刷纸有历史校准偏移，推荐上传准确空白底图核对。不得把模拟打印调用通过当成真实打印效果通过。

【其他问题】P2：临时工资无期间时的现有期间测试失败，影响临时工资期间回退验证；单独调查，未在本次顺手修改。

【文档同步】本文件记录操作、设置含义、验证与回滚。

## 安装包核验

最终 `npm.cmd run build` 与 `npx.cmd electron-builder --win nsis` 均退出0。沿用实例1安装程序，未安装、未变更版本、未提交推送。安装包包含当前工作区此前已完成修复以及本模板编辑器。

- 文件：`E:\工资报账\app\release\老九工资报账系统安装包-2.6.57.exe`
- 时间：2026-11-02 18:17:21 +08:00；大小：118332588 bytes。
- SHA256：`9668B4754DCB7C7CF0EDA5BE01C81739ACD86700CDA874950559720E7352CE0C`
- Authenticode：NotSigned。
- 包内 app.asar 的 dist、dist-electron 共64个文件逐字节与最终构建一致，包内版本2.6.57。
- 日志：`app/release/travel-template-package.log`；核验：`app/release/travel-template-package-verification.json`。
- 同目录旧ZIP未更新，不用于本次交付。
