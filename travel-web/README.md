# 差旅登记 Web

当前模式为填写、登记、查看，取消线上审批。

**网页端不打印。** 四张纸质单据（出差登记单、差旅费报销单、学校报销单、财务支出
审核监督表）一律由工资报账客户端套打——那边才有对着纸校准过的版面和打印机设置。
网页端曾经有一套并行的打印页，样表脚本靠 `build-forms.cjs` 从客户端的 shared 源码
打包过来；客户端每调一次套打位置，这里就落后一次，最后印出来的是两张不一样的纸。
2026-09-19 整页删除（print.html / print.js / print-plq.css / travel-school-forms.js /
build-forms.cjs），网页端只留登记与查看。

管理入口：https://jyj.yunbg.vip/admin-portal/sso/travel 。通过已有统一登录建立差旅会话；访问 `/travel/` 未登录时自动转统一入口。学校二维码填报仍无需登录。

## 启动

```powershell
cd E:\工资报账\travel-web
npm.cmd start
```

默认地址：

```text
http://127.0.0.1:8788
```

局域网手机访问时，用电脑局域网 IP 替换 `127.0.0.1`。

## 默认账号

```text
admin / 123456
```

## 当前能力

- 手机扫码或电脑填写，保存后为“已登记”。
- 按学校隔离登记、设置和附件；授权学校校验保留。
- 保留历史记录和日志；历史审批状态不再阻止查询。
- 取消提交审批、通过、退回、标记报销和归档操作；旧接口也拒绝状态变更。
- 停用审批账号管理，原有学校权限范围保留。
- 四张纸质单据在工资报账客户端打印，网页端不提供打印入口。
- 列表里的「登记单 ×N / 报销 ×N」是网页打印时代留下的历史计数，不再增长。

## 构建与验证

在 travel-web 目录执行 `npm run check`、`npm test`。测试使用临时数据库，不操作现有数据。

## 授权中心与二维码

授权中心需要提供服务端同步接口：

```text
GET /api/license/travel/eligible-schools
Authorization: Bearer <TRAVEL_SYNC_TOKEN>
```

差旅系统启动时配置：

```text
TRAVEL_AUTH_CENTER_URL=https://jyj.yunbg.vip
TRAVEL_SYNC_TOKEN=授权中心和差旅系统一致的同步密钥
TRAVEL_WEB_PUBLIC_BASE_URL=https://jyj.yunbg.vip/travel
```

配置后，差旅系统只允许授权中心里 `工资报账` 授权有效的学校使用。管理员登录后进入“差旅设置”，点击“同步授权学校”，系统会创建或更新学校，并为每所学校生成二维码。二维码地址格式：

```text
https://jyj.yunbg.vip/travel/public-form.html?s=<学校二维码标识>
```

老师扫码后，填报页自动绑定到对应学校；后端提交时仍会按二维码标识重新校验学校和授权状态。

## 部署到授权中心服务器

当前服务可以部署到授权中心服务器旁边，建议作为独立 Web 服务运行，再由 Nginx 反向代理到 HTTPS 域名，例如：

```text
https://jyj.yunbg.vip/travel/
```

部署前建议补齐：

- 设置强密码和 `TRAVEL_WEB_SESSION_SECRET`。
- 把 `TRAVEL_WEB_DB` 指向服务器持久化目录。
- 把 `uploads/` 放在服务器备份范围内。
- Nginx 配置请求体大小，保证附件上传可用。
- 用 systemd 单独注册服务，例如 `travel-web.service`。
- 授权中心作为学校准入入口，差旅系统只消费授权中心返回的 `工资报账` 有效学校。

## 报账业务集成（工资报账软件对接 · 授权中心中转）

工资报账软件「报账业务 → 差旅报账」**不直接**连差旅系统，也**不在客户端填任何令牌**：

```text
工资报账软件 ──(凭已有授权 license_key)──► 授权中心 ──(携共享令牌，内网)──► travel-web
```

- 授权中心用 `license_key` 定位该客户对应学校（`customer_code`，与同步学校口径一致），
  再携 `TRAVEL_SYNC_TOKEN` 内网调用 travel-web 集成接口，只返回**本校**数据。
- 客户端零配置：装了工资报账、激活了授权即可用。

travel-web 集成接口（由授权中心服务端调用，令牌鉴权，未配置令牌返回 403）：

```text
GET  /api/integration/applications?status=&month=&school_code=&keyword=
POST /api/integration/applications/:id/reimbursed   body: { "batch_no": "可选", "school_code": "归属校校验" }
Authorization: Bearer <TRAVEL_INTEGRATION_TOKEN 或 TRAVEL_SYNC_TOKEN>
```

- 列表默认返回已登记及所有历史状态，含出差明细与所属学校打印设置。
- 原报销写回接口保留兼容路由，但拒绝状态变更；客户端已移除该操作。
- 令牌用 `TRAVEL_INTEGRATION_TOKEN`，未单独设置时回退 `TRAVEL_SYNC_TOKEN`（与授权中心共用的同一密钥）。

**授权中心侧**（`stcw-license-server/dist/app.js`）新增中转端点，客户端调用：

```text
GET  /api/license/travel/applications?license_key=<key>&status=&month=&keyword=
POST /api/license/travel/applications/:id/reimbursed   body/header 带 license_key
```

授权中心可选环境变量 `TRAVEL_WEB_INTERNAL_URL`（默认 `http://127.0.0.1:8788`）指向本机 travel-web 服务端口。

## 安全相关环境变量

```text
TRAVEL_WEB_SESSION_SECRET=强随机会话密钥（默认值会在启动时告警）
TRAVEL_WEB_ADMIN_PASSWORD=管理员初始密码（默认 123456 会在启动时告警）
TRAVEL_WEB_SECURE_COOKIE=1   # 反代 HTTPS 时给会话 Cookie 加 Secure；https 公开地址会自动开启
TRAVEL_WEB_TRUSTED_PROXY_HOPS=1   # 取 X-Forwarded-For 倒数第几段作为客户端地址；0 = 完全不认这个头
TRAVEL_WEB_TRUSTED_PROXY_IPS=     # 反代不在本机/内网时，逗号分隔列出它的地址
```

登录失败限流按客户端地址计数：同一地址同一账号 15 分钟最多失败 5 次；为避免学校共用
出口地址下某位老师输错密码锁住所有人，地址级 30 次总桶只累计“账号不存在”的失败。
而地址是从 `X-Forwarded-For` 取的。Nginx 的 `$proxy_add_x_forwarded_for` 往链尾追加它
看到的地址，所以默认取**倒数第 1 段**；取链首会让请求自带的这个头赢过反代，限流的键
就等于交给调用方随便挑了。多加一层反代（如 CDN 回源）就把 `HOPS` 相应调大。
直连方不是本机/内网时一律忽略该头、以 socket 地址为准，需要例外就用 `TRUSTED_PROXY_IPS`。

## 本地数据

- SQLite 数据库：`data/travel.sqlite`
- 附件目录：`uploads/`

这些运行时数据已被仓库 `.gitignore` 忽略。

## 环境变量

```text
TRAVEL_WEB_HOST=0.0.0.0
TRAVEL_WEB_PORT=8788
TRAVEL_WEB_DB=E:\工资报账\travel-web\data\travel.sqlite
TRAVEL_WEB_SESSION_SECRET=change-me
TRAVEL_WEB_ADMIN_PASSWORD=change-admin-password
TRAVEL_AUTH_CENTER_URL=https://jyj.yunbg.vip
TRAVEL_SYNC_TOKEN=change-me-too
TRAVEL_WEB_PUBLIC_BASE_URL=https://jyj.yunbg.vip/travel
```
