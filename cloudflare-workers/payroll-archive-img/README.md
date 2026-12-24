# payroll-archive-img Worker

为工资档案私有 R2 存储桶（`payroll-archive-media`）提供**纯只读**短时签名看图服务，绑定域名 `https://archive-img.yunbg.vip`。

## 路由与签名协议

- 健康检查：`GET https://archive-img.yunbg.vip/health`
- 读取查验图：`GET https://archive-img.yunbg.vip/archive-img?k=<objectKey>&exp=<unixSec>&sig=<hex>`
  - `k`：R2 对象键，必须以 `archive/` 开头，禁止 `..` 与 `//`。
  - `exp`：秒级 Unix 过期时间戳，有效期上限 3600 秒。
  - `sig`：`HMAC-SHA256(R2_SIGNING_SECRET, "${k}:${exp}")` 的 64 位小写十六进制字符串。

## 常用运维命令

```powershell
# 部署 Worker
wrangler deploy

# 更新签名密钥（同步更新 VPS /etc/platform/credentials/r2-signing-secret）
wrangler secret put R2_SIGNING_SECRET
```

## 教师查图（离线开发，默认关闭）

管理员仍使用原有 GET 接口。教师通过两种原有中台入口鉴权，试点学校获得 30 秒一次性凭证。浏览器向同一图片域名的 `POST /teacher-image` 发送纯文本凭证，禁止放入 URL。Worker 以独立服务凭据向中台 `POST /api/teacher-image/redeem` 核销，再从私有桶读取同一对象。中台不向浏览器返回原图地址或行坐标。凭证进程内保存，要求签发与核销到达同一个中台进程，重启后重新申请。

测试环境需单独绑定私有测试桶、Images 服务（绑定名 IMAGES）、中台精确 HTTPS 来源 TEACHER_ORIGIN、经授权且可由 Images 读取的中文字体 HTTPS 地址 TEACHER_FONT_URL，以及独立 Secret TEACHER_EDGE_SECRET。服务端通过同名用途的 systemd 凭据 teacher-edge-secret 读取。不要复用原图签名密钥。测试期间不得直接用默认 wrangler 配置部署到正式域名或正式桶。

启用前应在独立测试域名验证字体、工作进程内存和耗时、浏览器跨域、无共享缓存、拒绝撤回和越权请求。多人表使用不透明遮挡层，只放行已审核的本人行、表头与表外区域。校验图片大小和哈希、实际尺寸及坐标后才处理。超过 4000 万像素、非预期格式或水印失败时仅返回错误。正式部署前按真实样本核算处理次数和费用。

本机测试使用 Node 24。把 HUB_ROOT 设为已装好依赖的中台工作区，再运行 `node --test teacher.test.mjs`。测试以中台现有的 Sharp 读取遮挡层并合成 JPEG，模拟 Images 接口。只有测试环境能够验证 Cloudflare 的实际渲染和中文水印。
