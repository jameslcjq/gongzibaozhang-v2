const http = require('node:http')
const fs = require('node:fs')
const path = require('node:path')
const { URL } = require('node:url')
const crypto = require('node:crypto')
const QRCode = require('qrcode')

let DatabaseSync
try {
  ({ DatabaseSync } = require('node:sqlite'))
} catch {
  DatabaseSync = require('better-sqlite3')
}

const ROOT = __dirname
const PUBLIC_DIR = path.join(ROOT, 'public')
const DATA_DIR = path.join(ROOT, 'data')
const UPLOAD_DIR = path.join(ROOT, 'uploads')
const HOST = process.env.TRAVEL_WEB_HOST || '0.0.0.0'
const PORT = Number(process.env.TRAVEL_WEB_PORT || 8788)
const DB_PATH = process.env.TRAVEL_WEB_DB || path.join(DATA_DIR, 'travel.sqlite')
const SESSION_SECRET = process.env.TRAVEL_WEB_SESSION_SECRET || 'travel-web-local-secret'
const DEFAULT_ADMIN_PASSWORD = process.env.TRAVEL_WEB_ADMIN_PASSWORD || '123456'
// 是否通过环境变量显式提供了管理员密码（提供时启动会把 admin 密码同步成该值）。
const ADMIN_PASSWORD_FROM_ENV = typeof process.env.TRAVEL_WEB_ADMIN_PASSWORD === 'string'
  && process.env.TRAVEL_WEB_ADMIN_PASSWORD.trim() !== ''
const PUBLIC_BASE_URL = String(process.env.TRAVEL_WEB_PUBLIC_BASE_URL || '').replace(/\/+$/, '')
const AUTH_CENTER_URL = String(process.env.TRAVEL_AUTH_CENTER_URL || process.env.AUTH_CENTER_URL || '').replace(/\/+$/, '')
const AUTH_CENTER_TOKEN = String(process.env.TRAVEL_SYNC_TOKEN || process.env.TRAVEL_AUTH_CENTER_TOKEN || '').trim()
const AUTH_CENTER_PRODUCT_KEY = 'payroll'
// 工资报账软件「报账业务」拉取差旅数据用的集成令牌。未配置则集成接口关闭。
const INTEGRATION_TOKEN = String(process.env.TRAVEL_INTEGRATION_TOKEN || process.env.TRAVEL_SYNC_TOKEN || '').trim()
const MAX_JSON_BYTES = 16 * 1024 * 1024
const MAX_TRIP_LINES = 50
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000
// Cookie 是否带 Secure：显式开关优先，否则按公开地址是否 https 推断。
const SECURE_COOKIE = /^(1|true|yes)$/i.test(String(process.env.TRAVEL_WEB_SECURE_COOKIE || ''))
  || /^https:/i.test(PUBLIC_BASE_URL)

// 生产环境使用默认密钥/密码时给出醒目告警（不阻断本地开发）。
if (SESSION_SECRET === 'travel-web-local-secret') {
  console.warn('[travel-web] 警告：正在使用默认会话密钥，请设置 TRAVEL_WEB_SESSION_SECRET')
}
if (DEFAULT_ADMIN_PASSWORD === '123456') {
  console.warn('[travel-web] 警告：admin 使用默认密码 123456，请设置 TRAVEL_WEB_ADMIN_PASSWORD 或尽快修改')
}

fs.mkdirSync(DATA_DIR, { recursive: true })
fs.mkdirSync(UPLOAD_DIR, { recursive: true })

const db = new DatabaseSync(DB_PATH)
db.exec('PRAGMA journal_mode = WAL')
db.exec('PRAGMA foreign_keys = ON')

function nowText() {
  const d = new Date()
  const pad = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

function todayText() {
  return nowText().slice(0, 10)
}

function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.pbkdf2Sync(String(password), salt, 120000, 32, 'sha256').toString('hex')
  return `${salt}:${hash}`
}

// 账号不存在时拿它来走一遍同样代价的 PBKDF2。否则「查无此人」立刻返回、
// 「密码错误」要算 12 万轮，响应时间本身就是账号存在性探针，提示语再一致也没用。
const DUMMY_PASSWORD_HASH = hashPassword(crypto.randomBytes(32).toString('hex'))

function safeEqualHex(a, b) {
  const bufA = Buffer.from(String(a || ''), 'hex')
  const bufB = Buffer.from(String(b || ''), 'hex')
  if (bufA.length === 0 || bufA.length !== bufB.length) return false
  return crypto.timingSafeEqual(bufA, bufB)
}

function verifyPassword(password, stored) {
  const [salt, hash] = String(stored || '').split(':')
  if (!salt || !hash) return false
  const actual = hashPassword(password, salt).split(':')[1]
  return safeEqualHex(actual, hash)
}

function initDb() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schools (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      school_code TEXT NOT NULL UNIQUE,
      school_name TEXT NOT NULL,
      short_name TEXT,
      qr_slug TEXT,
      auth_source TEXT,
      auth_product_key TEXT,
      auth_license_key TEXT,
      auth_customer_code TEXT,
      auth_expires_at TEXT,
      auth_status TEXT,
      auth_synced_at TEXT,
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      display_name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'admin',
      disabled INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS user_schools (
      user_id INTEGER NOT NULL,
      school_id INTEGER NOT NULL,
      role TEXT NOT NULL DEFAULT 'school_admin',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY(user_id, school_id),
      FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY(school_id) REFERENCES schools(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(user_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS travel_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS school_settings (
      school_id INTEGER NOT NULL,
      key TEXT NOT NULL,
      value TEXT NOT NULL,
      PRIMARY KEY(school_id, key),
      FOREIGN KEY(school_id) REFERENCES schools(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS travel_applications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      application_no TEXT NOT NULL UNIQUE,
      school_id INTEGER,
      unit_name TEXT NOT NULL,
      applicant_name TEXT NOT NULL,
      department TEXT,
      transport TEXT,
      status TEXT NOT NULL DEFAULT 'draft',
      source_channel TEXT NOT NULL DEFAULT 'web',
      traveler_count INTEGER NOT NULL DEFAULT 1,
      total_days REAL NOT NULL DEFAULT 0,
      total_amount REAL NOT NULL DEFAULT 0,
      remark TEXT,
      rejection_reason TEXT,
      batch_no TEXT,
      approval_print_count INTEGER NOT NULL DEFAULT 0,
      approval_printed_at TEXT,
      reimbursement_print_count INTEGER NOT NULL DEFAULT 0,
      reimbursement_printed_at TEXT,
      created_by INTEGER,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      submitted_at TEXT,
      approved_at TEXT,
      archived_at TEXT,
      FOREIGN KEY(school_id) REFERENCES schools(id),
      FOREIGN KEY(created_by) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS travel_trip_lines (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      application_id INTEGER NOT NULL,
      travel_date TEXT NOT NULL,
      start_place TEXT NOT NULL,
      end_place TEXT NOT NULL,
      purpose TEXT NOT NULL,
      days REAL NOT NULL DEFAULT 1,
      allowance_standard REAL NOT NULL DEFAULT 0,
      allowance_amount REAL NOT NULL DEFAULT 0,
      transport_fee REAL NOT NULL DEFAULT 0,
      hotel_fee REAL NOT NULL DEFAULT 0,
      meal_allowance REAL NOT NULL DEFAULT 0,
      city_transport_fee REAL NOT NULL DEFAULT 0,
      insurance_fee REAL NOT NULL DEFAULT 0,
      ticket_fee REAL NOT NULL DEFAULT 0,
      line_amount REAL NOT NULL DEFAULT 0,
      sort_order INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY(application_id) REFERENCES travel_applications(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS travel_approval_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      application_id INTEGER NOT NULL,
      step_name TEXT NOT NULL,
      approver_name TEXT NOT NULL,
      decision TEXT NOT NULL,
      comment TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY(application_id) REFERENCES travel_applications(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS travel_attachments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      application_id INTEGER NOT NULL,
      file_name TEXT NOT NULL,
      file_path TEXT NOT NULL,
      file_type TEXT,
      file_size INTEGER NOT NULL DEFAULT 0,
      uploaded_by INTEGER,
      created_at TEXT NOT NULL,
      FOREIGN KEY(application_id) REFERENCES travel_applications(id) ON DELETE CASCADE,
      FOREIGN KEY(uploaded_by) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS travel_print_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      application_id INTEGER NOT NULL,
      print_type TEXT NOT NULL,
      printed_by INTEGER,
      created_at TEXT NOT NULL,
      FOREIGN KEY(application_id) REFERENCES travel_applications(id) ON DELETE CASCADE,
      FOREIGN KEY(printed_by) REFERENCES users(id)
    );

    CREATE INDEX IF NOT EXISTS idx_travel_applications_status ON travel_applications(status);
    CREATE INDEX IF NOT EXISTS idx_travel_applications_created_at ON travel_applications(created_at);
    CREATE INDEX IF NOT EXISTS idx_travel_trip_lines_date ON travel_trip_lines(travel_date);
  `)

  // 住宿晚数：表单里一直算得出也能手改，但从来没存过，于是桌面端打报销单时
  // 「住宿费·天数」那一格永远是空的。补一列存下来。
  // 默认按「出差天数 − 1」推算（当天来回不住宿，今天去明天回住一晚），手改优先。
  ensureColumn('travel_trip_lines', 'hotel_nights', 'REAL')
  ensureColumn('travel_trip_lines', 'meeting_fee', 'REAL NOT NULL DEFAULT 0')
  // 出差人数：整单一个。伙食补助和市内交通补助按「日标准 × 天数 × 人数」算，
  // 其余费用（住宿费、城市间交通费、票据费等）实报实销，不乘人数。
  // 老登记没有这一列，读不到按 1 人兜底——和 hotel_nights 一个路子。
  ensureColumn('travel_applications', 'traveler_count', 'INTEGER NOT NULL DEFAULT 1')
  ensureColumn('travel_applications', 'school_id', 'INTEGER')
  // 报账端删除错误登记：软删除。行留着，deleted_at 一置，网页列表、集成拉取、
  // 详情、编辑、附件、打印全都当它不存在。误删还能靠改库捞回来，application_no
  // 也不会被重新占用。
  ensureColumn('travel_applications', 'deleted_at', 'TEXT')
  ensureColumn('schools', 'qr_slug', 'TEXT')
  ensureColumn('schools', 'auth_source', 'TEXT')
  ensureColumn('schools', 'auth_product_key', 'TEXT')
  ensureColumn('schools', 'auth_license_key', 'TEXT')
  ensureColumn('schools', 'auth_customer_code', 'TEXT')
  ensureColumn('schools', 'auth_expires_at', 'TEXT')
  ensureColumn('schools', 'auth_status', 'TEXT')
  ensureColumn('schools', 'auth_synced_at', 'TEXT')
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_schools_qr_slug ON schools(qr_slug)')

  const admin = db.prepare('SELECT id, password_hash FROM users WHERE username = ?').get('admin')
  if (!admin) {
    db.prepare(`
      INSERT INTO users (username, display_name, password_hash, role, created_at)
      VALUES (?, ?, ?, ?, ?)
    `).run('admin', '管理员', hashPassword(DEFAULT_ADMIN_PASSWORD), 'superadmin', nowText())
  } else {
    db.prepare("UPDATE users SET role = 'superadmin' WHERE username = 'admin' AND role = 'admin'").run()
    // 通过环境变量提供了管理员密码时强制同步（用于让 travel-web 后台密码与授权中心一致）。
    if (ADMIN_PASSWORD_FROM_ENV && !verifyPassword(DEFAULT_ADMIN_PASSWORD, admin.password_hash)) {
      db.prepare('UPDATE users SET password_hash = ? WHERE username = ?').run(hashPassword(DEFAULT_ADMIN_PASSWORD), 'admin')
      console.warn('[travel-web] 已按 TRAVEL_WEB_ADMIN_PASSWORD 同步 admin 密码')
    }
  }

  const defaults = {
    unitName: '沭阳县桑墟初级中学',
    approvalTitle: '沭阳县教育系统工作人员出差审批单',
    reimbursementTitle: '差旅费报销单',
    defaultTransport: '小汽车',
    defaultAllowanceStandard: '40',
    approverName: '',
    handlerName: '',
    reimbursementSubject: '差旅费',
    noteText: '注：出差人员出差前需填写本单，办理差旅费报销手续时作为差旅费报销单附件。'
  }
  const insertSetting = db.prepare('INSERT OR IGNORE INTO travel_settings (key, value) VALUES (?, ?)')
  for (const [key, value] of Object.entries(defaults)) insertSetting.run(key, value)

  db.prepare(`
    INSERT OR IGNORE INTO schools (school_code, school_name, short_name, enabled, created_at)
    VALUES (?, ?, ?, 1, ?)
  `).run('default', defaults.unitName, '默认学校', nowText())
  const defaultSchool = db.prepare('SELECT id FROM schools WHERE school_code = ?').get('default')
  if (defaultSchool?.id) {
    db.prepare('UPDATE travel_applications SET school_id = ? WHERE school_id IS NULL').run(defaultSchool.id)
    const adminUser = db.prepare('SELECT id FROM users WHERE username = ?').get('admin')
    if (adminUser?.id) {
      db.prepare(`
        INSERT OR IGNORE INTO user_schools (user_id, school_id, role, created_at)
        VALUES (?, ?, 'school_admin', ?)
      `).run(adminUser.id, defaultSchool.id, nowText())
    }
  }
  ensureSchoolQrSlugs()
}

initDb()

function ensureColumn(tableName, columnName, definition) {
  const columns = db.prepare(`PRAGMA table_info(${tableName})`).all()
  if (!columns.some((column) => column.name === columnName)) {
    db.exec(`ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${definition}`)
  }
}

function makeQrSlug(seed = '') {
  const clean = String(seed || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 32)
  const base = clean || crypto.randomBytes(5).toString('hex')
  let slug = base
  let index = 1
  while (db.prepare('SELECT id FROM schools WHERE qr_slug = ?').get(slug)) {
    slug = `${base}-${index++}`
  }
  return slug
}

function ensureSchoolQrSlugs() {
  const rows = db.prepare("SELECT id, school_code FROM schools WHERE qr_slug IS NULL OR trim(qr_slug) = ''").all()
  const update = db.prepare('UPDATE schools SET qr_slug = ? WHERE id = ?')
  for (const row of rows) update.run(makeQrSlug(row.school_code || String(row.id)), row.id)
}

function sendJson(res, status, body) {
  const text = JSON.stringify(body)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(text)
  })
  res.end(text)
}

function sendText(res, status, text, contentType = 'text/plain; charset=utf-8') {
  res.writeHead(status, {
    'Content-Type': contentType,
    'Content-Length': Buffer.byteLength(text)
  })
  res.end(text)
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > MAX_JSON_BYTES) {
        reject(new Error('请求内容过大'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim()
      if (!raw) {
        resolve({})
        return
      }
      try {
        resolve(JSON.parse(raw))
      } catch {
        reject(new Error('JSON 格式不正确'))
      }
    })
    req.on('error', reject)
  })
}

function safeDecodeUri(value) {
  try {
    return decodeURIComponent(String(value || ''))
  } catch {
    return null
  }
}

function parseCookies(req) {
  const header = req.headers.cookie || ''
  const cookies = {}
  for (const part of header.split(';')) {
    const index = part.indexOf('=')
    if (index === -1) continue
    const key = part.slice(0, index).trim()
    const rawVal = part.slice(index + 1).trim()
    const decoded = safeDecodeUri(rawVal)
    cookies[key] = decoded === null ? rawVal : decoded
  }
  return cookies
}

function signToken(token) {
  return crypto.createHmac('sha256', SESSION_SECRET).update(token).digest('hex')
}

function packCookieToken(token) {
  return `${token}.${signToken(token)}`
}

function unpackCookieToken(value) {
  const [token, sig] = String(value || '').split('.')
  if (!token || !sig) return ''
  if (!safeEqualHex(sig, signToken(token))) return ''
  return token
}

function sessionCookie(value, maxAgeSeconds) {
  const parts = [
    `travel_session=${value}`,
    'HttpOnly',
    'Path=/',
    'SameSite=Lax',
    `Max-Age=${maxAgeSeconds}`
  ]
  if (SECURE_COOKIE) parts.push('Secure')
  return parts.join('; ')
}

function pruneExpiredSessions() {
  try {
    db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(nowText())
  } catch {
    // 清理失败不影响主流程
  }
}

// 简单的内存频率限制：按 key 统计滑动窗口内的次数。用于公开扫码提交防刷。
const rateBuckets = new Map()
function rateLimit(key, limit, windowMs) {
  const now = Date.now()
  const bucket = rateBuckets.get(key)
  if (!bucket || now > bucket.reset) {
    rateBuckets.set(key, { count: 1, reset: now + windowMs })
    return true
  }
  if (bucket.count >= limit) return false
  bucket.count += 1
  return true
}

// 登录失败限制。和上面的 rateLimit 不同，这里只累计"失败"：用请求次数限流会把
// 正常用户也算进去，输错一次就往上限走，最后要么限得太松、要么把人锁在门外。
// 公开填报接口已经防刷，登录入口之前是漏的。
const LOGIN_FAILURE_WINDOW_MS = 15 * 60 * 1000
const LOGIN_FAILURE_LIMIT_ACCOUNT = 5
const LOGIN_FAILURE_LIMIT_IP = 30
const loginFailures = new Map()

// 两族键各带前缀、用 \u0000 分隔。用户名来自请求体，直接拼 `${ip}|${username}`
// 的话，账号名就叫 `*` 的人会撞上地址计数那把 `${ip}|*`。
function accountFailureKey(ip, username) {
  return `account\u0000${ip}\u0000${username}`
}

function addressFailureKey(ip) {
  return `address\u0000${ip}`
}

function liveLoginFailure(key) {
  const entry = loginFailures.get(key)
  if (!entry || Date.now() > entry.reset) return null
  return entry
}

function isLoginBlocked(ip, username) {
  const account = liveLoginFailure(accountFailureKey(ip, username))
  if (account && account.count >= LOGIN_FAILURE_LIMIT_ACCOUNT) return true
  const address = liveLoginFailure(addressFailureKey(ip))
  return Boolean(address && address.count >= LOGIN_FAILURE_LIMIT_IP)
}

function recordLoginFailure(ip, username, { unknownAccount } = {}) {
  const now = Date.now()
  for (const [key, entry] of loginFailures) {
    if (now > entry.reset) loginFailures.delete(key)
  }
  const keys = [accountFailureKey(ip, username)]
  // 地址计数只收"账号根本不存在"的失败，用来拦换着账号名撞库的情况。
  // 老师输错自己的密码只记进自己那一档，不会把同一出口地址下的其他人一起
  // 顶到上限——地址锁一旦撞顶是连正确密码都拒的，正常使用绝不能喂得满它。
  if (unknownAccount) keys.push(addressFailureKey(ip))
  for (const key of keys) {
    const entry = liveLoginFailure(key)
    if (entry) entry.count += 1
    else loginFailures.set(key, { count: 1, reset: now + LOGIN_FAILURE_WINDOW_MS })
  }
}

function clearLoginFailures(ip, username) {
  // 只清这个账号自己那一档，地址计数一概不碰。地址计数只由"账号不存在"的失败
  // 喂大，而不存在的账号永远登录不成功，所以成功登录本来就没有它的份可退——
  // 也就不存在"登录一下自己来复位地址计数"这个开关。
  loginFailures.delete(accountFailureKey(ip, username))
}

// 反代跳数。Nginx 的 $proxy_add_x_forwarded_for 是往链尾追加它看到的地址，
// 所以真实客户端在倒数第 TRUSTED_PROXY_HOPS 个位置。取链首会让请求自带的
// X-Forwarded-For 赢过反代，等于把限流的键交给攻击者随手挑——换一个值就是
// 一个全新的计数桶，按账号和按地址两条限制会同时失效。
const trustedProxyHopsRaw = String(process.env.TRAVEL_WEB_TRUSTED_PROXY_HOPS ?? '').trim()
const TRUSTED_PROXY_HOPS = trustedProxyHopsRaw === ''
  ? 1
  : Math.max(0, Math.trunc(Number(trustedProxyHopsRaw)) || 0)
// 反代不在本机/内网时（少见）用它显式放行，否则所有人会被并到反代那一个地址上。
const TRUSTED_PROXY_IPS = new Set(
  String(process.env.TRAVEL_WEB_TRUSTED_PROXY_IPS || '')
    .split(',')
    .map((item) => normalizeIp(item))
    .filter(Boolean)
)

function normalizeIp(value) {
  const ip = String(value ?? '').trim()
  return ip.startsWith('::ffff:') ? ip.slice(7) : ip
}

// 只有直连方是反代自己（同机回环或内网）时才认 X-Forwarded-For。
// 公网直连过来的这个头是客户端自己写的，一律以 socket 地址为准。
function isTrustedProxyPeer(ip) {
  if (!ip) return true
  if (TRUSTED_PROXY_IPS.has(ip)) return true
  if (ip === '::1') return true
  if (/^127\./.test(ip)) return true
  if (/^10\./.test(ip)) return true
  if (/^192\.168\./.test(ip)) return true
  if (/^169\.254\./.test(ip)) return true
  return /^172\.(1[6-9]|2\d|3[01])\./.test(ip)
}

function clientIp(req) {
  const peer = normalizeIp(req.socket?.remoteAddress)
  if (!TRUSTED_PROXY_HOPS || !isTrustedProxyPeer(peer)) return peer || 'unknown'
  const chain = String(req.headers['x-forwarded-for'] || '')
    .split(',')
    .map((item) => normalizeIp(item))
    .filter(Boolean)
  if (!chain.length) return peer || 'unknown'
  return chain[Math.max(0, chain.length - TRUSTED_PROXY_HOPS)] || peer || 'unknown'
}

function getCurrentUser(req) {
  const cookieToken = parseCookies(req).travel_session
  const token = unpackCookieToken(cookieToken)
  if (!token) return null
  const row = db.prepare(`
    SELECT u.id, u.username, u.display_name, u.role
    FROM sessions s
    JOIN users u ON u.id = s.user_id
    WHERE s.token = ? AND s.expires_at > ? AND COALESCE(u.disabled, 0) = 0
  `).get(token, nowText())
  return row || null
}

function isSuperAdmin(user) {
  return user && (user.role === 'superadmin' || user.role === 'admin')
}

function schoolRoleForUser(user, schoolId) {
  if (isSuperAdmin(user)) return 'superadmin'
  const row = db.prepare('SELECT role FROM user_schools WHERE user_id = ? AND school_id = ?')
    .get(user?.id, Number(schoolId))
  return row?.role || ''
}

function canEditSchoolApplications(user, schoolId) {
  const role = schoolRoleForUser(user, schoolId)
  return role === 'superadmin' || role === 'school_admin'
}

function canApproveSchoolApplications(user, schoolId) {
  const role = schoolRoleForUser(user, schoolId)
  return role === 'superadmin' || role === 'school_admin' || role === 'approver'
}

function canReimburseSchoolApplications(user, schoolId) {
  const role = schoolRoleForUser(user, schoolId)
  return role === 'superadmin' || role === 'school_admin'
}

function manageableSchoolIds(user) {
  if (isSuperAdmin(user)) {
    return db.prepare('SELECT id FROM schools WHERE enabled = 1').all().map((row) => Number(row.id))
  }
  return db.prepare(`
    SELECT school_id AS id
    FROM user_schools
    WHERE user_id = ? AND role = 'school_admin'
  `).all(user?.id).map((row) => Number(row.id))
}

function canManageSchoolAccounts(user) {
  return manageableSchoolIds(user).length > 0
}

function assertManageableSchool(user, schoolId) {
  const id = Number(schoolId)
  if (manageableSchoolIds(user).includes(id)) return id
  throw new Error('无权管理该学校账号')
}

function listSchoolsForUser(user) {
  if (isSuperAdmin(user)) {
    return db.prepare(`
      SELECT id, school_code, school_name, short_name, qr_slug, auth_source,
             auth_product_key, auth_license_key, auth_customer_code,
             auth_expires_at, auth_status, auth_synced_at, enabled, created_at
      FROM schools
      WHERE enabled = 1
      ORDER BY school_code, id
    `).all()
  }
  return db.prepare(`
    SELECT s.id, s.school_code, s.school_name, s.short_name, s.qr_slug, s.auth_source,
           s.auth_product_key, s.auth_license_key, s.auth_customer_code,
           s.auth_expires_at, s.auth_status, s.auth_synced_at,
           s.enabled, s.created_at, us.role AS user_school_role
    FROM user_schools us
    JOIN schools s ON s.id = us.school_id
    WHERE us.user_id = ? AND s.enabled = 1
    ORDER BY s.school_code, s.id
  `).all(user.id)
}

function normalizeSchoolId(value, user) {
  const requested = Number(value)
  const schools = listSchoolsForUser(user)
  if (requested && schools.some((school) => Number(school.id) === requested)) return requested
  if (isSuperAdmin(user) && requested) {
    const school = db.prepare('SELECT id FROM schools WHERE id = ? AND enabled = 1').get(requested)
    if (school?.id) return Number(school.id)
  }
  if (schools[0]?.id) return Number(schools[0].id)
  throw new Error('当前账号没有可用学校')
}

function assertSchoolAccess(user, schoolId) {
  const normalized = normalizeSchoolId(schoolId, user)
  if (schoolId && Number(normalized) !== Number(schoolId)) throw new Error('无权访问该学校')
  return normalized
}

function assertApplicationAccess(application, user) {
  if (!application) throw new Error('差旅申请不存在')
  assertSchoolAccess(user, application.school_id)
  return application
}

function assertCanEditApplication(application, user) {
  assertApplicationAccess(application, user)
  if (!canEditSchoolApplications(user, application.school_id)) throw new Error('当前账号无权修改本校差旅登记')
}

function assertCanCreateApplication(user, schoolId) {
  assertSchoolAccess(user, schoolId)
  if (!canEditSchoolApplications(user, schoolId)) throw new Error('当前账号无权新增本校差旅登记')
}

function isAuthCenterConfigured() {
  return Boolean(AUTH_CENTER_URL && AUTH_CENTER_TOKEN)
}

function isSchoolEligible(school) {
  if (!school || Number(school.enabled) !== 1) return false
  if (!isAuthCenterConfigured()) return true
  return school.auth_product_key === AUTH_CENTER_PRODUCT_KEY
    && school.auth_status === 'active'
    && String(school.auth_expires_at || '') >= todayText()
}

function getSchoolById(schoolId) {
  return db.prepare('SELECT * FROM schools WHERE id = ?').get(Number(schoolId))
}

function getSchoolBySlug(slug) {
  return db.prepare('SELECT * FROM schools WHERE qr_slug = ? AND enabled = 1').get(text(slug))
}

function assertSchoolEligibleById(schoolId) {
  const school = getSchoolById(schoolId)
  if (!school) throw new Error('学校不存在')
  if (!isSchoolEligible(school)) throw new Error('该学校未开通或工资报账授权已过期，暂不能使用差旅审批')
  return school
}

function requestBaseUrl(req) {
  if (PUBLIC_BASE_URL) return PUBLIC_BASE_URL
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() || 'http'
  const host = req.headers['x-forwarded-host'] || req.headers.host || `127.0.0.1:${PORT}`
  return `${proto}://${host}`
}

function publicSchoolUrl(req, school) {
  return `${requestBaseUrl(req)}/public-form.html?s=${encodeURIComponent(school.qr_slug || '')}`
}

function schoolPublicPayload(school) {
  // R-GZ-20261017-03: the unauthenticated registration form only needs school identity.
  // Never spread the database row: it also contains the authorization-center license.
  return {
    id: school.id,
    school_name: school.school_name
  }
}

function schoolManagementPayload(req, school) {
  return {
    ...schoolPublicPayload(school),
    school_code: school.school_code,
    short_name: school.short_name,
    qr_slug: school.qr_slug,
    enabled: school.enabled,
    created_at: school.created_at,
    user_school_role: school.user_school_role,
    auth_source: school.auth_source,
    auth_status: school.auth_status,
    auth_expires_at: school.auth_expires_at,
    auth_synced_at: school.auth_synced_at,
    eligible: isSchoolEligible(school),
    qr_url: publicSchoolUrl(req, school)
  }
}

function requireUser(req, res) {
  const user = getCurrentUser(req)
  if (!user) {
    sendJson(res, 401, { success: false, error: '请先登录' })
    return null
  }
  return user
}

function getSettings(schoolId) {
  const rows = db.prepare('SELECT key, value FROM travel_settings').all()
  const result = Object.fromEntries(rows.map((row) => [row.key, row.value]))
  if (schoolId) {
    const school = db.prepare('SELECT * FROM schools WHERE id = ?').get(schoolId)
    const schoolRows = db.prepare('SELECT key, value FROM school_settings WHERE school_id = ?').all(schoolId)
    for (const row of schoolRows) result[row.key] = row.value
    if (school) result.unitName = school.school_name
  }
  return result
}

function setSettings(schoolId, payload) {
  const allowed = [
    'approvalTitle',
    'reimbursementTitle',
    'defaultTransport',
    'defaultAllowanceStandard',
    'approverName',
    'handlerName',
    'reimbursementSubject',
    'noteText'
  ]
  const stmt = db.prepare(`
    INSERT INTO school_settings (school_id, key, value) VALUES (?, ?, ?)
    ON CONFLICT(school_id, key) DO UPDATE SET value = excluded.value
  `)
  if (Object.prototype.hasOwnProperty.call(payload, 'unitName')) {
    const unitName = text(payload.unitName)
    if (unitName) db.prepare('UPDATE schools SET school_name = ? WHERE id = ?').run(unitName, schoolId)
  }
  for (const key of allowed) {
    if (Object.prototype.hasOwnProperty.call(payload, key)) stmt.run(schoolId, key, String(payload[key] ?? ''))
  }
  return getSettings(schoolId)
}

function createSchool(payload) {
  const schoolName = text(payload.school_name || payload.unitName)
  if (!schoolName) throw new Error('缺少学校名称')
  const schoolCode = text(payload.school_code) || `school-${Date.now()}`
  const shortName = text(payload.short_name)
  const qrSlug = makeQrSlug(schoolCode)
  const result = db.prepare(`
    INSERT INTO schools (school_code, school_name, short_name, qr_slug, auth_status, enabled, created_at)
    VALUES (?, ?, ?, ?, 'manual', 1, ?)
  `).run(schoolCode, schoolName, shortName, qrSlug, nowText())
  const schoolId = Number(result.lastInsertRowid)
  const defaults = getSettings()
  const stmt = db.prepare('INSERT OR IGNORE INTO school_settings (school_id, key, value) VALUES (?, ?, ?)')
  for (const key of ['approvalTitle', 'reimbursementTitle', 'defaultTransport', 'defaultAllowanceStandard', 'reimbursementSubject', 'noteText']) {
    if (defaults[key] !== undefined) stmt.run(schoolId, key, String(defaults[key]))
  }
  return db.prepare('SELECT * FROM schools WHERE id = ?').get(schoolId)
}

function listApproverUsers(user) {
  const schoolIds = manageableSchoolIds(user)
  if (!schoolIds.length) return []
  const params = []
  const clauses = ["u.role IN ('school_approver', 'school_admin')"]
  if (!isSuperAdmin(user)) {
    clauses.push("u.role = 'school_approver'")
    clauses.push(`EXISTS (
      SELECT 1 FROM user_schools us2
      WHERE us2.user_id = u.id
        AND us2.school_id IN (${schoolIds.map(() => '?').join(',')})
    )`)
    params.push(...schoolIds)
  }
  return db.prepare(`
    SELECT
      u.id,
      u.username,
      u.display_name,
      u.role,
      u.disabled,
      u.created_at,
      GROUP_CONCAT(s.school_code || ' ' || s.school_name, '、') AS school_names,
      GROUP_CONCAT(s.id, ',') AS school_ids
    FROM users u
    LEFT JOIN user_schools us ON us.user_id = u.id
    LEFT JOIN schools s ON s.id = us.school_id
    WHERE ${clauses.join(' AND ')}
    GROUP BY u.id
    ORDER BY u.disabled, u.username
  `).all(...params)
}

function normalizeUsername(value) {
  return text(value).replace(/\s+/g, '').slice(0, 64)
}

function accountRoleFromPayload(payload, user) {
  if (!isSuperAdmin(user)) return 'school_approver'
  const role = text(payload.account_role || payload.role || 'school_approver')
  if (role === 'school_admin') return 'school_admin'
  return 'school_approver'
}

function schoolLinkRoleForAccountRole(accountRole) {
  return accountRole === 'school_admin' ? 'school_admin' : 'approver'
}

function createApproverUser(payload, user) {
  const username = normalizeUsername(payload.username)
  const displayName = text(payload.display_name || payload.displayName)
  const password = String(payload.password || '')
  const schoolId = assertManageableSchool(user, payload.school_id)
  const accountRole = accountRoleFromPayload(payload, user)
  const schoolRole = schoolLinkRoleForAccountRole(accountRole)
  if (!username) throw new Error('缺少账号')
  if (!/^[A-Za-z0-9_.@-]{3,64}$/.test(username)) throw new Error('账号只能使用字母、数字、点、下划线、横线或@，至少3位')
  if (!displayName) throw new Error('缺少姓名')
  if (password.length < 6) throw new Error('密码至少6位')
  const school = getSchoolById(schoolId)
  if (!school || Number(school.enabled) !== 1) throw new Error('学校不存在或已停用')
  const exists = db.prepare('SELECT id FROM users WHERE username = ?').get(username)
  if (exists) throw new Error('账号已存在')
  const now = nowText()
  db.exec('BEGIN')
  try {
    const result = db.prepare(`
      INSERT INTO users (username, display_name, password_hash, role, disabled, created_at)
      VALUES (?, ?, ?, ?, 0, ?)
    `).run(username, displayName, hashPassword(password), accountRole, now)
    const userId = Number(result.lastInsertRowid)
    db.prepare(`
      INSERT INTO user_schools (user_id, school_id, role, created_at)
      VALUES (?, ?, ?, ?)
    `).run(userId, schoolId, schoolRole, now)
    db.exec('COMMIT')
    return listApproverUsers(user).find((item) => Number(item.id) === userId)
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

function getManagedSchoolUser(userId, actor) {
  const user = db.prepare('SELECT id, username, display_name, role, disabled FROM users WHERE id = ?')
    .get(Number(userId))
  if (!user || !['school_approver', 'school_admin'].includes(user.role)) {
    throw new Error('学校账号不存在')
  }
  if (isSuperAdmin(actor)) return user
  if (user.role !== 'school_approver') throw new Error('无权管理学校管理员账号')
  const schoolIds = manageableSchoolIds(actor)
  if (!schoolIds.length) throw new Error('无权管理学校账号')
  const owned = db.prepare(`
    SELECT 1
    FROM user_schools
    WHERE user_id = ?
      AND school_id IN (${schoolIds.map(() => '?').join(',')})
    LIMIT 1
  `).get(user.id, ...schoolIds)
  if (!owned) throw new Error('无权管理其他学校账号')
  return user
}

function resetApproverPassword(userId, payload, actor) {
  const user = getManagedSchoolUser(userId, actor)
  if (!isSuperAdmin(actor) && user.id === actor.id) {
    throw new Error('不能在此处重置自己的密码')
  }
  const password = String(payload.password || '')
  if (password.length < 6) throw new Error('密码至少6位')
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(password), user.id)
  return listApproverUsers(actor).find((item) => Number(item.id) === Number(user.id))
}

function setApproverDisabled(userId, payload, actor) {
  const user = getManagedSchoolUser(userId, actor)
  if (user.id === actor.id) throw new Error('不能停用自己的账号')
  const disabled = payload.disabled ? 1 : 0
  db.prepare('UPDATE users SET disabled = ? WHERE id = ?').run(disabled, user.id)
  if (disabled) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(user.id)
  return listApproverUsers(actor).find((item) => Number(item.id) === Number(user.id))
}

function n(value) {
  const num = Number(value)
  return Number.isFinite(num) ? num : 0
}

function money(value) {
  return Math.round(n(value) * 100) / 100
}

function text(value) {
  return String(value ?? '').trim()
}

function getSettingValue(key, fallback = '') {
  const row = db.prepare('SELECT value FROM travel_settings WHERE key = ?').get(key)
  return row?.value ?? fallback
}

function setSettingValue(key, value) {
  db.prepare(`
    INSERT INTO travel_settings (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `).run(key, String(value ?? ''))
}

async function fetchAuthorizedPayrollSchools() {
  if (!isAuthCenterConfigured()) {
    throw new Error('未配置授权中心地址或同步密钥')
  }
  const url = `${AUTH_CENTER_URL}/api/license/travel/eligible-schools`
  const response = await fetch(url, {
    headers: {
      Authorization: `Bearer ${AUTH_CENTER_TOKEN}`,
      Accept: 'application/json'
    }
  })
  const data = await response.json().catch(() => null)
  if (!response.ok || !data?.success) {
    throw new Error(data?.error || `授权中心同步失败：HTTP ${response.status}`)
  }
  return Array.isArray(data.schools) ? data.schools : []
}

function normalizeSchoolCode(value, fallback) {
  const clean = text(value || fallback).replace(/[^\w\u4e00-\u9fa5-]/g, '').slice(0, 80)
  return clean || `school-${Date.now()}`
}

async function syncAuthorizedSchools() {
  const schools = await fetchAuthorizedPayrollSchools()
  const syncedAt = nowText()
  db.exec('BEGIN')
  try {
    db.prepare(`
      UPDATE schools
      SET auth_status = 'missing', auth_synced_at = ?
      WHERE auth_source = 'authorization-center'
    `).run(syncedAt)
    const insertSettings = db.prepare('INSERT OR IGNORE INTO school_settings (school_id, key, value) VALUES (?, ?, ?)')
    const defaults = getSettings()
    for (const item of schools) {
      const schoolCode = normalizeSchoolCode(item.school_code, item.license_key)
      const schoolName = text(item.school_name) || schoolCode
      const existing = db.prepare(`
        SELECT * FROM schools
        WHERE auth_license_key = ?
           OR auth_customer_code = ?
           OR school_code = ?
      `).get(text(item.license_key), schoolCode, schoolCode)
      if (existing) {
        db.prepare(`
          UPDATE schools
          SET school_code = ?,
              school_name = ?,
              qr_slug = COALESCE(NULLIF(qr_slug, ''), ?),
              auth_source = 'authorization-center',
              auth_product_key = ?,
              auth_license_key = ?,
              auth_customer_code = ?,
              auth_expires_at = ?,
              auth_status = ?,
              auth_synced_at = ?,
              enabled = 1
          WHERE id = ?
        `).run(
          schoolCode,
          schoolName,
          makeQrSlug(schoolCode),
          AUTH_CENTER_PRODUCT_KEY,
          text(item.license_key),
          schoolCode,
          text(item.expires_at),
          text(item.status) || 'active',
          syncedAt,
          existing.id
        )
      } else {
        const result = db.prepare(`
          INSERT INTO schools (
            school_code, school_name, short_name, qr_slug, auth_source, auth_product_key,
            auth_license_key, auth_customer_code, auth_expires_at, auth_status, auth_synced_at,
            enabled, created_at
          ) VALUES (?, ?, ?, ?, 'authorization-center', ?, ?, ?, ?, ?, ?, 1, ?)
        `).run(
          schoolCode,
          schoolName,
          '',
          makeQrSlug(schoolCode),
          AUTH_CENTER_PRODUCT_KEY,
          text(item.license_key),
          schoolCode,
          text(item.expires_at),
          text(item.status) || 'active',
          syncedAt,
          syncedAt
        )
        const schoolId = Number(result.lastInsertRowid)
        for (const key of ['approvalTitle', 'reimbursementTitle', 'defaultTransport', 'defaultAllowanceStandard', 'reimbursementSubject', 'noteText']) {
          if (defaults[key] !== undefined) insertSettings.run(schoolId, key, String(defaults[key]))
        }
      }
    }
    setSettingValue('authCenter.lastSyncAt', syncedAt)
    setSettingValue('authCenter.lastSyncCount', String(schools.length))
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
  return { syncedAt, count: schools.length }
}

function normalizeLine(line, index, settings) {
  const startDate = text(line.start_date)
  const endDate = text(line.end_date)
  if (startDate && endDate && endDate < startDate) {
    throw new Error(`第${index + 1}条明细结束日期不能早于起始日期`)
  }
  const hasExplicitDays = line.days !== undefined && line.days !== null && String(line.days).trim() !== ''
  const rawDays = hasExplicitDays ? n(line.days) : 1
  const days = Number.isFinite(rawDays) ? rawDays : 0
  // 前端明确送 0 表示「不发旧版出差补助」（补助已拆成伙食补助和市内交通补助），
  // 用 || 会把 0 当成没填、回退到默认标准，等于每条登记又多算一遍天数×标准。
  const standard = n(line.allowance_standard ?? settings.defaultAllowanceStandard ?? 0)
  const allowance = money(Math.max(0, days) * standard)
  const hasExplicitDateField = line.travel_date !== undefined || line.start_date !== undefined
  const resolvedTravelDate = text(line.travel_date) || startDate || (hasExplicitDateField ? '' : todayText())
  const item = {
    travel_date: resolvedTravelDate,
    start_place: text(line.start_place),
    end_place: text(line.end_place),
    purpose: text(line.purpose),
    days,
    allowance_standard: standard,
    allowance_amount: allowance,
    transport_fee: money(line.transport_fee),
    hotel_fee: money(line.hotel_fee),
    hotel_nights: defaultHotelNights(line),
    meal_allowance: money(line.meal_allowance),
    city_transport_fee: money(line.city_transport_fee),
    insurance_fee: money(line.insurance_fee),
    ticket_fee: money(line.ticket_fee),
    meeting_fee: money(line.meeting_fee),
    sort_order: index + 1
  }
  item.line_amount = money(
    item.allowance_amount +
    item.transport_fee +
    item.hotel_fee +
    item.meal_allowance +
    item.city_transport_fee +
    item.insurance_fee +
    item.ticket_fee +
    item.meeting_fee
  )
  return item
}

function validateApplicationPayload(payload, schoolId) {
  const settings = getSettings(schoolId)
  const app = {
    unit_name: text(payload.unit_name) || settings.unitName || '',
    applicant_name: text(payload.applicant_name),
    department: text(payload.department),
    transport: text(payload.transport) || settings.defaultTransport || '',
    // 出差人数：整单一个，至少 1。伙食补助和市内交通补助按人头算，其余费用实报实销。
    traveler_count: Math.max(1, Math.round(n(payload.traveler_count)) || 1),
    remark: text(payload.remark)
  }
  if (!app.unit_name) throw new Error('缺少工作单位')
  if (!app.applicant_name) throw new Error('缺少出差人')
  const rawLines = Array.isArray(payload.lines) ? payload.lines : []
  if (rawLines.length > MAX_TRIP_LINES) throw new Error(`出差明细不能超过${MAX_TRIP_LINES}条`)
  const lines = rawLines.map((line, index) => normalizeLine(line, index, settings))
  if (!lines.length) throw new Error('至少填写一条出差明细')
  lines.forEach((line, index) => {
    const prefix = `第${index + 1}条明细`
    if (!line.travel_date) throw new Error(`${prefix}缺少日期`)
    if (!line.start_place) throw new Error(`${prefix}缺少起点`)
    if (!line.end_place) throw new Error(`${prefix}缺少讫点`)
    if (!line.purpose) throw new Error(`${prefix}缺少事由`)
    if (line.days <= 0) throw new Error(`${prefix}天数必须大于0`)
  })
  app.total_days = money(lines.reduce((sum, line) => sum + line.days, 0))
  app.total_amount = money(lines.reduce((sum, line) => sum + line.line_amount, 0))
  return { app, lines }
}

function nextApplicationNo() {
  const prefix = `CL${todayText().replace(/-/g, '')}`
  const row = db.prepare('SELECT MAX(application_no) AS max_no FROM travel_applications WHERE application_no LIKE ?').get(`${prefix}%`)
  const seq = row?.max_no ? Number(row.max_no.slice(prefix.length)) + 1 : 1
  return `${prefix}${String(seq).padStart(4, '0')}`
}

function insertLines(applicationId, lines) {
  const stmt = db.prepare(`
    INSERT INTO travel_trip_lines (
      application_id, travel_date, start_place, end_place, purpose, days,
      allowance_standard, allowance_amount, transport_fee, hotel_fee,
      meal_allowance, city_transport_fee, insurance_fee, ticket_fee, meeting_fee,
      line_amount, sort_order, hotel_nights
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `)
  for (const line of lines) {
    stmt.run(
      applicationId,
      line.travel_date,
      line.start_place,
      line.end_place,
      line.purpose,
      line.days,
      line.allowance_standard,
      line.allowance_amount,
      line.transport_fee,
      line.hotel_fee,
      line.meal_allowance,
      line.city_transport_fee,
      line.insurance_fee,
      line.ticket_fee,
      line.meeting_fee,
      line.line_amount,
      line.sort_order,
      defaultHotelNights(line)
    )
  }
}

/**
 * 住宿晚数：表单填了就用表单的（允许手改），没填按「出差天数 − 1」推算 ——
 * 当天来回不住宿，今天去明天回住一晚。负数按 0。
 */
function defaultHotelNights(line) {
  const raw = line.hotel_nights
  if (raw !== undefined && raw !== null && String(raw).trim() !== '') {
    const value = Number(raw)
    if (Number.isFinite(value) && value >= 0) return value
  }
  const days = Number(line.days)
  return Number.isFinite(days) ? Math.max(days - 1, 0) : 0
}

function createApplication(payload, user, options = {}) {
  const schoolId = user ? assertSchoolAccess(user, payload.school_id) : Number(payload.school_id)
  if (user) assertCanCreateApplication(user, schoolId)
  assertSchoolEligibleById(schoolId)
  const { app, lines } = validateApplicationPayload(payload, schoolId)
  const now = nowText()
  const status = 'registered'
  const sourceChannel = options.sourceChannel || 'web'
  const submittedAt = status === 'submitted' ? now : null
  const insertApp = db.prepare(`
    INSERT INTO travel_applications (
      application_no, school_id, unit_name, applicant_name, department, transport, status,
      source_channel, traveler_count, total_days, total_amount, remark, created_by, created_at, updated_at, submitted_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `)
  // 申请编号并发冲突时重试：整体放进事务，保证主表与明细一致。
  let id = 0
  let lastError = null
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const appNo = nextApplicationNo()
    db.exec('BEGIN')
    try {
      const result = insertApp.run(
        appNo,
        schoolId,
        app.unit_name,
        app.applicant_name,
        app.department,
        app.transport,
        status,
        sourceChannel,
        app.traveler_count,
        app.total_days,
        app.total_amount,
        app.remark,
        user?.id || null,
        now,
        now,
        submittedAt
      )
      id = Number(result.lastInsertRowid)
      insertLines(id, lines)
      addApprovalLog(id, '登记', app.applicant_name, 'register', '差旅登记')
      db.exec('COMMIT')
      lastError = null
      break
    } catch (error) {
      db.exec('ROLLBACK')
      lastError = error
      if (!/UNIQUE|application_no/i.test(String(error && error.message))) throw error
    }
  }
  if (lastError) throw lastError
  return getApplicationDetail(id)
}

function updateApplication(id, payload, user) {
  const current = db.prepare('SELECT * FROM travel_applications WHERE id = ? AND deleted_at IS NULL').get(id)
  if (!current) throw new Error('差旅登记不存在或已删除')
  assertCanEditApplication(current, user)
  if (current.status === 'archived') throw new Error('已归档申请不能修改')
  const { app, lines } = validateApplicationPayload(payload, current.school_id)
  const now = nowText()
  db.exec('BEGIN')
  try {
    db.prepare(`
      UPDATE travel_applications
      SET unit_name = ?, applicant_name = ?, department = ?, transport = ?,
          traveler_count = ?, total_days = ?, total_amount = ?, remark = ?, updated_at = ?
      WHERE id = ?
    `).run(
      app.unit_name,
      app.applicant_name,
      app.department,
      app.transport,
      app.traveler_count,
      app.total_days,
      app.total_amount,
      app.remark,
      now,
      id
    )
    db.prepare('DELETE FROM travel_trip_lines WHERE application_id = ?').run(id)
    insertLines(id, lines)
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
  return getApplicationDetail(id)
}

function addApprovalLog(id, stepName, approverName, decision, comment) {
  db.prepare(`
    INSERT INTO travel_approval_logs (application_id, step_name, approver_name, decision, comment, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(id, stepName, approverName, decision, comment || '', nowText())
}

const STATUS_LABELS = { registered: '已登记', draft: '历史登记', submitted: '历史登记', approved: '历史登记', returned: '历史登记', reimbursed: '历史已报销', archived: '历史已归档' }

function setStatus() {
  throw new Error('差旅已改为登记打印模式，不再办理审批、退回或报销状态流转')
}

function listApplications(query, user) {
  const schoolId = assertSchoolAccess(user, query.schoolId)
  const clauses = []
  const params = []
  clauses.push('a.school_id = ?')
  params.push(schoolId)
  clauses.push('a.deleted_at IS NULL')
  if (query.status) {
    clauses.push('a.status = ?')
    params.push(query.status)
  }
  if (query.month) {
    clauses.push(`EXISTS (
      SELECT 1 FROM travel_trip_lines tl
      WHERE tl.application_id = a.id AND substr(tl.travel_date, 1, 7) = ?
    )`)
    params.push(query.month)
  }
  if (query.keyword) {
    clauses.push(`(
      a.application_no LIKE ? OR a.applicant_name LIKE ? OR a.unit_name LIKE ?
      OR EXISTS (
        SELECT 1 FROM travel_trip_lines tl
        WHERE tl.application_id = a.id
          AND (tl.start_place LIKE ? OR tl.end_place LIKE ? OR tl.purpose LIKE ?)
      )
    )`)
    const kw = `%${query.keyword}%`
    params.push(kw, kw, kw, kw, kw, kw)
  }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
  return db.prepare(`
    SELECT
      a.*,
      s.school_code,
      s.school_name,
      COUNT(DISTINCT l.id) AS line_count,
      MIN(l.travel_date) AS start_date,
      MAX(l.travel_date) AS end_date,
      COUNT(DISTINCT att.id) AS attachment_count
    FROM travel_applications a
    LEFT JOIN schools s ON s.id = a.school_id
    LEFT JOIN travel_trip_lines l ON l.application_id = a.id
    LEFT JOIN travel_attachments att ON att.application_id = a.id
    ${where}
    GROUP BY a.id
    ORDER BY a.created_at DESC, a.id DESC
  `).all(...params)
}

function integrationTokenOk(req) {
  if (!INTEGRATION_TOKEN) return false
  const header = String(req.headers.authorization || '')
  const match = /^Bearer\s+(.+)$/i.exec(header.trim())
  const provided = match ? match[1].trim() : String(req.headers['x-integration-token'] || '').trim()
  if (!provided || provided.length !== INTEGRATION_TOKEN.length) return false
  try {
    return crypto.timingSafeEqual(Buffer.from(provided), Buffer.from(INTEGRATION_TOKEN))
  } catch {
    return false
  }
}

// 报账业务集成：拉取已审批/已报销的差旅申请（含明细与所属学校打印设置）。
function listIntegrationApplications(query = {}) {
  const clauses = ['a.deleted_at IS NULL']
  const params = []
  const statuses = text(query.status)
    ? text(query.status).split(',').map((s) => s.trim()).filter(Boolean)
    : ['registered', 'draft', 'submitted', 'approved', 'returned', 'reimbursed', 'archived']
  if (statuses.length) {
    clauses.push(`a.status IN (${statuses.map(() => '?').join(',')})`)
    params.push(...statuses)
  }
  if (text(query.school_code)) {
    clauses.push('s.school_code = ?')
    params.push(text(query.school_code))
  }
  if (text(query.month)) {
    clauses.push(`EXISTS (
      SELECT 1 FROM travel_trip_lines tl
      WHERE tl.application_id = a.id AND substr(tl.travel_date, 1, 7) = ?
    )`)
    params.push(text(query.month))
  }
  if (text(query.keyword)) {
    const kw = `%${text(query.keyword)}%`
    clauses.push('(a.application_no LIKE ? OR a.applicant_name LIKE ? OR a.unit_name LIKE ?)')
    params.push(kw, kw, kw)
  }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
  const rows = db.prepare(`
    SELECT a.*, s.school_code, s.school_name
    FROM travel_applications a
    LEFT JOIN schools s ON s.id = a.school_id
    ${where}
    ORDER BY a.created_at DESC, a.id DESC
  `).all(...params)
  const settingsBySchool = {}
  for (const row of rows) {
    row.lines = db.prepare('SELECT * FROM travel_trip_lines WHERE application_id = ? ORDER BY sort_order, id').all(row.id)
    if (row.school_id != null && !settingsBySchool[row.school_id]) {
      settingsBySchool[row.school_id] = getSettings(row.school_id)
    }
  }
  return { applications: rows, settingsBySchool }
}

function markIntegrationReimbursed() {
  throw new Error('差旅已改为登记打印模式，不再标记报销状态')
}

// 报账业务集成：删除一条登记错了的差旅（软删除）。
//
// 集成令牌是全局一把，拿到它就能点名任意 id，所以这里必须再按 school_code 兜一道：
// 授权中心是按 license_key 认出学校的，删除只允许发生在同一所学校自己的登记上。
// 少了这道校验，一个串号的 id 就能删掉别的学校的数据。
function deleteIntegrationApplication(id, schoolCode) {
  const code = text(schoolCode)
  if (!code) throw new Error('缺少 school_code，无法确认删除范围')
  const app = db.prepare(`
    SELECT a.id, a.application_no, a.applicant_name, a.unit_name, a.total_amount,
           a.deleted_at, s.school_code
    FROM travel_applications a
    LEFT JOIN schools s ON s.id = a.school_id
    WHERE a.id = ?
  `).get(Number(id))
  if (!app || app.deleted_at) throw new Error('差旅登记不存在或已删除')
  if (text(app.school_code) !== code) throw new Error('该差旅登记不属于本校，不能删除')
  const now = nowText()
  db.prepare('UPDATE travel_applications SET deleted_at = ?, updated_at = ? WHERE id = ?').run(now, now, app.id)
  return {
    id: app.id,
    application_no: app.application_no,
    applicant_name: app.applicant_name,
    unit_name: app.unit_name,
    total_amount: Number(app.total_amount || 0),
    deleted_at: now
  }
}

function getApplicationDetail(id) {
  const app = db.prepare(`
    SELECT a.*, s.school_code, s.school_name
    FROM travel_applications a
    LEFT JOIN schools s ON s.id = a.school_id
    WHERE a.id = ? AND a.deleted_at IS NULL
  `).get(id)
  if (!app) return null
  app.lines = db.prepare('SELECT * FROM travel_trip_lines WHERE application_id = ? ORDER BY sort_order, id').all(id)
  app.logs = db.prepare('SELECT * FROM travel_approval_logs WHERE application_id = ? ORDER BY created_at, id').all(id)
  app.attachments = db.prepare('SELECT id, file_name, file_type, file_size, created_at FROM travel_attachments WHERE application_id = ? ORDER BY created_at DESC, id DESC').all(id)
  return app
}

function getPrintData(ids, user) {
  const uniqueIds = [...new Set(ids.map((id) => Number(id)).filter(Boolean))]
  return uniqueIds
    .map(getApplicationDetail)
    .filter(Boolean)
    .filter((application) => {
      try {
        assertApplicationAccess(application, user)
        return true
      } catch {
        return false
      }
    })
}

function markPrinted(ids, type, user) {
  if (!['approval', 'reimbursement', 'both', 'school-expense', 'school-audit'].includes(type)) throw new Error('打印类型无效')
  const accessibleApplications = getPrintData(ids, user)
  const uniqueIds = accessibleApplications.map((application) => Number(application.id))
  const now = nowText()
  db.exec('BEGIN')
  try {
    const insert = db.prepare('INSERT INTO travel_print_logs (application_id, print_type, printed_by, created_at) VALUES (?, ?, ?, ?)')
    for (const id of uniqueIds) {
      if (type === 'school-expense' || type === 'school-audit') insert.run(id, type, user.id, now)
      if (type === 'approval' || type === 'both') {
        db.prepare(`
          UPDATE travel_applications
          SET approval_print_count = approval_print_count + 1, approval_printed_at = ?, updated_at = ?
          WHERE id = ?
        `).run(now, now, id)
        insert.run(id, 'approval', user.id, now)
      }
      if (type === 'reimbursement' || type === 'both') {
        db.prepare(`
          UPDATE travel_applications
          SET reimbursement_print_count = reimbursement_print_count + 1, reimbursement_printed_at = ?, updated_at = ?
          WHERE id = ?
        `).run(now, now, id)
        insert.run(id, 'reimbursement', user.id, now)
      }
    }
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
  return { count: uniqueIds.length, printedAt: now }
}

function saveAttachment(payload, user) {
  const applicationId = Number(payload.application_id)
  const app = db.prepare('SELECT id, school_id FROM travel_applications WHERE id = ? AND deleted_at IS NULL').get(applicationId)
  if (!app) throw new Error('差旅登记不存在或已删除')
  assertCanEditApplication(app, user)
  const fileName = text(payload.file_name) || 'attachment.bin'
  const dataUrl = String(payload.data_url || '')
  const match = dataUrl.match(/^data:([^;]+);base64,(.+)$/)
  if (!match) throw new Error('附件内容格式不正确')
  const buffer = Buffer.from(match[2], 'base64')
  if (!buffer.length) throw new Error('附件为空')
  if (buffer.length > 10 * 1024 * 1024) throw new Error('单个附件不能超过10MB')
  const safeExt = path.extname(fileName).replace(/[^a-zA-Z0-9.]/g, '').slice(0, 12) || '.bin'
  const dir = path.join(UPLOAD_DIR, todayText().slice(0, 7))
  fs.mkdirSync(dir, { recursive: true })
  const diskName = `${crypto.randomUUID()}${safeExt}`
  const filePath = path.join(dir, diskName)
  fs.writeFileSync(filePath, buffer)
  let result
  try {
    result = db.prepare(`
      INSERT INTO travel_attachments (application_id, file_name, file_path, file_type, file_size, uploaded_by, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(applicationId, fileName, filePath, match[1], buffer.length, user.id, nowText())
  } catch (error) {
    try { fs.unlinkSync(filePath) } catch {}
    throw error
  }
  return db.prepare('SELECT id, file_name, file_type, file_size, created_at FROM travel_attachments WHERE id = ?').get(Number(result.lastInsertRowid))
}

function contentType(filePath) {
  const ext = path.extname(filePath).toLowerCase()
  const types = {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.pdf': 'application/pdf'
  }
  return types[ext] || 'application/octet-stream'
}

function serveStatic(req, res, pathname) {
  const decodedPath = safeDecodeUri(pathname === '/' ? '/index.html' : pathname)
  if (!decodedPath || decodedPath.includes('\0')) {
    sendText(res, 400, 'Bad Request')
    return
  }
  const filePath = path.normalize(path.join(PUBLIC_DIR, decodedPath))
  if (!filePath.startsWith(PUBLIC_DIR)) {
    sendText(res, 403, 'Forbidden')
    return
  }
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    sendText(res, 404, 'Not found')
    return
  }
  res.writeHead(200, { 'Content-Type': contentType(filePath) })
  const stream = fs.createReadStream(filePath)
  stream.on('error', () => {
    if (!res.headersSent) sendText(res, 500, 'Read failed')
    else res.destroy()
  })
  stream.pipe(res)
}

function parseIdPath(pathname, prefix, suffix = '') {
  if (!pathname.startsWith(prefix)) return null
  const rest = pathname.slice(prefix.length)
  if (suffix && !rest.endsWith(suffix)) return null
  const idText = suffix ? rest.slice(0, -suffix.length) : rest
  if (!/^\d+$/.test(idText)) return null
  return Number(idText)
}

async function handleApi(req, res, url) {
  const pathname = url.pathname
  try {
    if (req.method === 'GET' && pathname === '/api/health') {
      sendJson(res, 200, { success: true, data: { ok: true, time: nowText() } })
      return
    }

    if (req.method === 'POST' && pathname === '/api/auth/login') {
      const body = await readJson(req)
      const ip = clientIp(req)
      const username = text(body.username)
      if (isLoginBlocked(ip, username)) {
        sendJson(res, 429, { success: false, error: '登录失败次数过多，请稍后再试' })
        return
      }
      // 查询不带 disabled 过滤：停用的账号也算"存在"，否则被停用的老师反复尝试
      // 会被当成撞库去顶地址计数。能不能登录仍由下面的 disabled 判断决定。
      const record = db.prepare('SELECT * FROM users WHERE username = ?').get(username)
      const user = record && !record.disabled ? record : null
      // 账号不存在时也拿假 hash 验一遍，两条分支花掉同样的 12 万轮 PBKDF2。
      // 只统一提示语是不够的：短路掉验证会让「查无此人」秒回、「密码错误」慢上
      // 几十毫秒，响应时间本身就成了账号存在性探针。
      const passwordOk = verifyPassword(body.password, record ? record.password_hash : DUMMY_PASSWORD_HASH)
      if (!user || !passwordOk) {
        recordLoginFailure(ip, username, { unknownAccount: !record })
        sendJson(res, 401, { success: false, error: '用户名或密码不正确' })
        return
      }
      clearLoginFailures(ip, username)
      pruneExpiredSessions()
      const token = crypto.randomBytes(32).toString('hex')
      const expires = new Date(Date.now() + SESSION_TTL_MS)
      const expiresText = expires.toISOString().slice(0, 19).replace('T', ' ')
      db.prepare('INSERT INTO sessions (token, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)').run(token, user.id, expiresText, nowText())
      res.setHeader('Set-Cookie', sessionCookie(encodeURIComponent(packCookieToken(token)), SESSION_TTL_MS / 1000))
      sendJson(res, 200, { success: true, data: { id: user.id, username: user.username, display_name: user.display_name, role: user.role } })
      return
    }

    if (req.method === 'POST' && pathname === '/api/auth/logout') {
      const token = unpackCookieToken(parseCookies(req).travel_session)
      if (token) db.prepare('DELETE FROM sessions WHERE token = ?').run(token)
      res.setHeader('Set-Cookie', sessionCookie('', 0))
      sendJson(res, 200, { success: true })
      return
    }

    if (req.method === 'GET' && pathname === '/api/auth/me') {
      const user = getCurrentUser(req)
      sendJson(res, 200, { success: true, data: user })
      return
    }

    const publicSchoolMatch = /^\/api\/public\/schools\/([^/]+)$/.exec(pathname)
    if (req.method === 'GET' && publicSchoolMatch) {
      const slug = safeDecodeUri(publicSchoolMatch[1])
      const school = slug ? getSchoolBySlug(slug) : null
      if (!school || !isSchoolEligible(school)) {
        sendJson(res, 404, { success: false, error: '该学校暂未开通差旅登记' })
        return
      }
      sendJson(res, 200, { success: true, data: { school: schoolPublicPayload(school), settings: getSettings(school.id) } })
      return
    }

    if (req.method === 'POST' && pathname === '/api/public/applications') {
      const ip = clientIp(req)
      // 单 IP 每分钟最多 10 次，全局每分钟最多 120 次，防止扫码接口被刷。
      if (!rateLimit(`pub:${ip}`, 10, 60 * 1000) || !rateLimit('pub:all', 120, 60 * 1000)) {
        sendJson(res, 429, { success: false, error: '提交过于频繁，请稍后再试' })
        return
      }
      const body = await readJson(req)
      const school = getSchoolBySlug(body.school_slug || body.qr_slug || body.s)
      if (!school || !isSchoolEligible(school)) {
        sendJson(res, 403, { success: false, error: '该学校未开通或工资报账授权已过期，暂不能提交差旅申请' })
        return
      }
      const payload = { ...body, school_id: school.id, unit_name: school.school_name }
      const saved = createApplication(payload, null, { sourceChannel: 'qr' })
      sendJson(res, 200, { success: true, data: saved })
      return
    }

    // === 报账业务集成接口（服务端令牌鉴权，供工资报账软件调用）===
    if (pathname === '/api/integration/applications' && req.method === 'GET') {
      if (!integrationTokenOk(req)) {
        sendJson(res, 403, { success: false, error: '集成令牌无效或未配置' })
        return
      }
      sendJson(res, 200, {
        success: true,
        data: listIntegrationApplications({
          status: url.searchParams.get('status'),
          month: url.searchParams.get('month'),
          school_code: url.searchParams.get('school_code'),
          keyword: url.searchParams.get('keyword')
        })
      })
      return
    }

    const integrationReimbId = parseIdPath(pathname, '/api/integration/applications/', '/reimbursed')
    if (integrationReimbId && req.method === 'POST') {
      if (!integrationTokenOk(req)) {
        sendJson(res, 403, { success: false, error: '集成令牌无效或未配置' })
        return
      }
      const body = await readJson(req)
      sendJson(res, 200, { success: true, data: markIntegrationReimbursed(integrationReimbId, body.batch_no, body.school_code) })
      return
    }

    const integrationDeleteId = parseIdPath(pathname, '/api/integration/applications/')
    if (integrationDeleteId && req.method === 'DELETE') {
      if (!integrationTokenOk(req)) {
        sendJson(res, 403, { success: false, error: '集成令牌无效或未配置' })
        return
      }
      sendJson(res, 200, {
        success: true,
        data: deleteIntegrationApplication(integrationDeleteId, url.searchParams.get('school_code'))
      })
      return
    }

    const user = requireUser(req, res)
    if (!user) return
    if (pathname.startsWith('/api/approvers')) { sendJson(res, 410, { success: false, error: '审批账号管理已停用，请使用统一入口' }); return }

    if (req.method === 'GET' && pathname === '/api/auth-center/status') {
      sendJson(res, 200, {
        success: true,
        data: {
          configured: isAuthCenterConfigured(),
          url: AUTH_CENTER_URL,
          product_key: AUTH_CENTER_PRODUCT_KEY,
          lastSyncAt: getSettingValue('authCenter.lastSyncAt'),
          lastSyncCount: Number(getSettingValue('authCenter.lastSyncCount', '0') || 0)
        }
      })
      return
    }

    if (req.method === 'POST' && pathname === '/api/auth-center/sync') {
      if (!isSuperAdmin(user)) {
        sendJson(res, 403, { success: false, error: '只有管理员可以同步授权中心' })
        return
      }
      sendJson(res, 200, { success: true, data: await syncAuthorizedSchools() })
      return
    }

    const schoolQrId = parseIdPath(pathname, '/api/schools/', '/qr.svg')
    if (schoolQrId && req.method === 'GET') {
      const schoolId = assertSchoolAccess(user, schoolQrId)
      const school = getSchoolById(schoolId)
      if (!school) {
        sendText(res, 404, '学校不存在')
        return
      }
      const svg = await QRCode.toString(publicSchoolUrl(req, school), {
        type: 'svg',
        width: 260,
        margin: 1,
        errorCorrectionLevel: 'M'
      })
      sendText(res, 200, svg, 'image/svg+xml; charset=utf-8')
      return
    }

    if (req.method === 'GET' && pathname === '/api/schools') {
      sendJson(res, 200, { success: true, data: listSchoolsForUser(user).map((school) => schoolManagementPayload(req, school)) })
      return
    }

    if (req.method === 'POST' && pathname === '/api/schools') {
      if (!isSuperAdmin(user)) {
        sendJson(res, 403, { success: false, error: '只有管理员可以新增学校' })
        return
      }
      sendJson(res, 200, { success: true, data: schoolManagementPayload(req, createSchool(await readJson(req))) })
      return
    }

    if (req.method === 'GET' && pathname === '/api/approvers') {
      if (!canManageSchoolAccounts(user)) {
        sendJson(res, 403, { success: false, error: '无权管理学校账号' })
        return
      }
      sendJson(res, 200, { success: true, data: listApproverUsers(user) })
      return
    }

    if (req.method === 'POST' && pathname === '/api/approvers') {
      if (!canManageSchoolAccounts(user)) {
        sendJson(res, 403, { success: false, error: '无权创建学校账号' })
        return
      }
      sendJson(res, 200, { success: true, data: createApproverUser(await readJson(req), user) })
      return
    }

    const approverPasswordId = parseIdPath(pathname, '/api/approvers/', '/password')
    if (approverPasswordId && req.method === 'POST') {
      if (!canManageSchoolAccounts(user)) {
        sendJson(res, 403, { success: false, error: '无权重置学校账号密码' })
        return
      }
      sendJson(res, 200, { success: true, data: resetApproverPassword(approverPasswordId, await readJson(req), user) })
      return
    }

    const approverDisabledId = parseIdPath(pathname, '/api/approvers/', '/disabled')
    if (approverDisabledId && req.method === 'POST') {
      if (!canManageSchoolAccounts(user)) {
        sendJson(res, 403, { success: false, error: '无权启停学校账号' })
        return
      }
      sendJson(res, 200, { success: true, data: setApproverDisabled(approverDisabledId, await readJson(req), user) })
      return
    }

    if (req.method === 'GET' && pathname === '/api/settings/travel') {
      const schoolId = assertSchoolAccess(user, url.searchParams.get('school_id'))
      sendJson(res, 200, { success: true, data: getSettings(schoolId) })
      return
    }

    if (req.method === 'PUT' && pathname === '/api/settings/travel') {
      const body = await readJson(req)
      const schoolId = assertSchoolAccess(user, body.school_id || url.searchParams.get('school_id'))
      if (!canEditSchoolApplications(user, schoolId)) {
        sendJson(res, 403, { success: false, error: '当前账号不能修改学校设置' })
        return
      }
      sendJson(res, 200, { success: true, data: setSettings(schoolId, body) })
      return
    }

    if (req.method === 'GET' && pathname === '/api/travel/applications') {
      sendJson(res, 200, {
        success: true,
        data: listApplications({
          schoolId: url.searchParams.get('school_id'),
          status: text(url.searchParams.get('status')),
          month: text(url.searchParams.get('month')),
          keyword: text(url.searchParams.get('keyword'))
        }, user)
      })
      return
    }

    if (req.method === 'POST' && pathname === '/api/travel/applications') {
      sendJson(res, 200, { success: true, data: createApplication(await readJson(req), user) })
      return
    }

    const appId = parseIdPath(pathname, '/api/travel/applications/')
    if (appId && req.method === 'GET') {
      const detail = getApplicationDetail(appId)
      assertApplicationAccess(detail, user)
      sendJson(res, 200, { success: true, data: detail })
      return
    }

    if (appId && req.method === 'PUT') {
      sendJson(res, 200, { success: true, data: updateApplication(appId, await readJson(req), user) })
      return
    }

    const submitId = parseIdPath(pathname, '/api/travel/applications/', '/submit')
    if (submitId && req.method === 'POST') {
      sendJson(res, 200, { success: true, data: setStatus(submitId, 'submit', await readJson(req), user) })
      return
    }

    const approveId = parseIdPath(pathname, '/api/travel/applications/', '/approve')
    if (approveId && req.method === 'POST') {
      sendJson(res, 200, { success: true, data: setStatus(approveId, 'approve', await readJson(req), user) })
      return
    }

    const rejectId = parseIdPath(pathname, '/api/travel/applications/', '/reject')
    if (rejectId && req.method === 'POST') {
      sendJson(res, 200, { success: true, data: setStatus(rejectId, 'reject', await readJson(req), user) })
      return
    }

    const reimbursedId = parseIdPath(pathname, '/api/travel/applications/', '/reimbursed')
    if (reimbursedId && req.method === 'POST') {
      sendJson(res, 200, { success: true, data: setStatus(reimbursedId, 'reimbursed', await readJson(req), user) })
      return
    }

    const archiveId = parseIdPath(pathname, '/api/travel/applications/', '/archive')
    if (archiveId && req.method === 'POST') {
      sendJson(res, 200, { success: true, data: setStatus(archiveId, 'archive', await readJson(req), user) })
      return
    }

    if (req.method === 'POST' && pathname === '/api/travel/attachments') {
      sendJson(res, 200, { success: true, data: saveAttachment(await readJson(req), user) })
      return
    }

    const attachId = parseIdPath(pathname, '/api/travel/attachments/', '/download')
    if (attachId && req.method === 'GET') {
      const item = db.prepare(`
        SELECT att.*, app.school_id
        FROM travel_attachments att
        JOIN travel_applications app ON app.id = att.application_id
        WHERE att.id = ? AND app.deleted_at IS NULL
      `).get(attachId)
      if (!item) {
        sendText(res, 404, '附件不存在')
        return
      }
      assertApplicationAccess(item, user)
      if (!fs.existsSync(item.file_path)) {
        sendText(res, 404, '附件不存在')
        return
      }
      res.writeHead(200, {
        'Content-Type': item.file_type || contentType(item.file_path),
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(item.file_name)}`
      })
      const stream = fs.createReadStream(item.file_path)
      stream.on('error', () => {
        if (!res.headersSent) sendText(res, 500, '附件读取失败')
        else res.destroy()
      })
      stream.pipe(res)
      return
    }

    if (req.method === 'GET' && pathname === '/api/travel/print-data') {
      const ids = text(url.searchParams.get('ids')).split(',').map(Number)
      const applications = getPrintData(ids, user)
      const settingsBySchool = {}
      for (const application of applications) {
        settingsBySchool[application.school_id] = getSettings(application.school_id)
      }
      sendJson(res, 200, {
        success: true,
        data: {
          settings: applications[0] ? settingsBySchool[applications[0].school_id] : getSettings(assertSchoolAccess(user, url.searchParams.get('school_id'))),
          settingsBySchool,
          applications
        }
      })
      return
    }

    if (req.method === 'POST' && pathname === '/api/travel/print/mark') {
      const body = await readJson(req)
      sendJson(res, 200, { success: true, data: markPrinted(body.ids || [], text(body.type), user) })
      return
    }

    sendJson(res, 404, { success: false, error: '接口不存在' })
  } catch (error) {
    sendJson(res, 400, { success: false, error: error.message || String(error) })
  }
}

const server = http.createServer((req, res) => {
  let url
  try {
    const rawReqUrl = String(req.url || '/')
    if (rawReqUrl.startsWith('//')) {
      throw new Error('Invalid request target')
    }
    url = new URL(rawReqUrl, 'http://localhost')
  } catch {
    if (String(req.url || '').startsWith('/api/')) {
      sendJson(res, 400, { success: false, error: '请求地址格式不正确' })
    } else {
      sendText(res, 400, 'Bad Request')
    }
    return
  }
  try {
    if (url.pathname.startsWith('/api/')) {
      void handleApi(req, res, url)
      return
    }
    serveStatic(req, res, url.pathname)
  } catch {
    if (!res.headersSent) sendText(res, 500, 'Internal Server Error')
    else res.destroy()
  }
})

pruneExpiredSessions()
// 每小时清理一次过期会话，避免 sessions 表无限增长。
const sessionCleanupTimer = setInterval(pruneExpiredSessions, 60 * 60 * 1000)
if (typeof sessionCleanupTimer.unref === 'function') sessionCleanupTimer.unref()

server.listen(PORT, HOST, () => {
  console.log(`Travel web server listening on http://127.0.0.1:${PORT}`)
  console.log(`Database: ${DB_PATH}`)
})
