# 工资报账性能优化：阶段 0 基线（2026-12-22）
基线 main d3a8368（2.7.11），仅使用新建合成 SQLite 和现有单元测试。不读取真实账库，不调用中台、真实财政门户、R2 或实际安装。

## 可重复测量
在 app 目录运行 `node scripts/benchmark-archive-performance.mjs`；仅测当前配置用 `--baseline-only`。使用实际 archive schema 和 listArchiveBatches/listArchiveBatchPages 服务，两个模拟单位，每单位40批、每批10页、每页15行，含已发布后撤回记录。固定数据、每配置30次，输出 SQL 次数、P50/P95、CPU 和 RSS。重新连接是 SQLite 新连接，不等同于 OS 冷缓存。试验只测数据库查询，不代表完整应用首屏。生产配置不因一次测试自动变化。

初次云端 Node 24.24.0 / SQLite 3.53.2：
- 8 MB / mmap 0，热连接：P50 196.27 ms，P95 273.85 ms；332 条 SQL/次（批次列表 + 指定批次页列表）。
- 8 MB / mmap 0，重开连接：P50 153.71 ms，P95 180.80 ms；332 条 SQL/次。
- 64 MB / mmap 256 MB 样本 P50 152.04 ms，P95 184.29 ms；但早期采样与基线单测重叠，机器负载不稳定，本轮不据此更改 PRAGMA。
- 完成批量 SQL 改造后以相同 fixture 重测，并在战99隔离环境补测冷启动、登录、真正页面打开、切换、IPC、批量导入、OCR/图片、内存持久运行。目标值为建议验收标准，不是已实现性能。

## 基线回归
- npm ci：成功（使用隔离缓存，跳过 Electron 二进制下载）。
- npm run typecheck：通过。
- npm test：host 1544 通过、6 失败；electron 分组在 Linux Host Node 下 112 通过。原基线失败为 5 个实际 Chromium/PDF 打印环境错误（X server/DBus/权限）及 1 个 installerPaths 图标 SHA-256 断言不符。不得将它们当作本次优化新增缺陷或忽略发布阻断。
- Windows Electron、安装包实际入口、安全与业务金标仍未验收；不发布。不调用 dist，避免清理历史安装包。
