# 老九工资报账系统

`E:\工资报账` 是工资业务和报账业务合并后的独立桌面应用仓库。应用主体在 `app/`，使用 Electron、Vue 3、TypeScript、Element Plus、SQLite 和若干本地自动化脚本构建。

本仓库是独立合并工作区。除非明确切回源项目，后续维护应只改 `E:\工资报账`，不要回写 `E:\工资系统\gongzi` 或 `E:\账务辅助`。

## 目录

- `app/`：Electron 桌面应用、主进程、渲染端、预加载、打包配置和测试。
- `docs/`：当前维护文档，记录架构、业务规则、导入识别、开发验证和发布流程。
- `tests/fixtures/`：脱敏回归样例，主要用于人工回归和未来自动测试。
- `.agents/`、`.codex/`：代理工作上下文。
- `AGENTS.md`：高优先级项目规则，尤其是工资导入、数据源模式、实例路径和验证要求。

## 固定业务路径

实例1：

- 数据根目录：`D:\laojiu\gzbz\gzbzdata`
- 程序目录：`D:\laojiu\gzbz\gongzibaozhang`
- 数据导入目录：`D:\laojiu\gzbz\数据导入`

实例2：

- 数据根目录：`D:\laojiu\gzbz2\gzbzdata`
- 程序目录：`D:\laojiu\gzbz2\gongzibaozhang2`
- 数据导入目录：`D:\laojiu\gzbz2\数据导入2`

导入监控目录固定为当前实例的数据导入目录。处理后的导入文件进入该目录下的 `已导入` 或 `导入失败`。

## 本地开发

```powershell
cd E:\工资报账\app
npm.cmd install
npm.cmd run dev
```

常用验证：

```powershell
cd E:\工资报账\app
npm.cmd run typecheck
npm.cmd run test
npm.cmd run build
```

`npm.cmd run build` 会清理构建目录，依次执行类型检查、Vite 构建和报账 worker import 修补；如需重新编译 `tools/laojiu-automation-helper` 的 .NET 单文件助手，请单独执行 `npm.cmd run build:helper`。

## 文档索引

- [项目规则](AGENTS.md)
- [应用开发说明](app/README.md)
- [脱敏测试样例](tests/fixtures/README.md)
- [操作手册草稿](docs/操作手册-草稿.md)

## 敏感数据

不要提交真实人员、工资、社保、个税、发票、银行账号、授权文件、数据库、日志或导出包。需要回归样例时，使用脱敏 JSON 或虚构 Excel 样本，并放到 `tests/fixtures/` 或明确的临时目录。
