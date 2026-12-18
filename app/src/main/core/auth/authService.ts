import { app, safeStorage } from 'electron'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { permissionsForRoles, splitRoleText, type PermissionId } from '../../../shared/permissions'

export type AuthUser = {
  username: string
  displayName: string
  roles: string[]
}

export type AuthSession = {
  authenticated: boolean
  username?: string
  displayName?: string
  roles: string[]
  permissions: PermissionId[]
}

export type AuthLoginInput = {
  username?: string
  password?: string
  remember?: boolean
}

type LocalAuthUser = AuthUser & {
  password: string
}

const DEFAULT_USERS: readonly LocalAuthUser[] = [
  {
    username: 'admin',
    password: '123456',
    displayName: '系统管理员',
    roles: ['system-admin']
  },
  {
    username: 'payroll',
    password: '123456',
    displayName: '工资管理员',
    roles: ['payroll-admin']
  },
  {
    username: 'reimbursement',
    password: '123456',
    displayName: '报账管理员',
    roles: ['reimbursement-admin']
  },
  {
    username: 'viewer',
    password: '123456',
    displayName: '只读用户',
    roles: ['payroll-viewer', 'reimbursement-viewer']
  }
]

const anonymousSession: AuthSession = {
  authenticated: false,
  roles: [],
  permissions: []
}

let currentSession: AuthSession = anonymousSession
let cachedUsers: LocalAuthUser[] | undefined
let sessionRestored = false

// 登录凭据由 Windows 保护，并绑定当前密码与角色；旧的纯用户名记录不再接受。
function rememberFilePath(): string {
  return join(app.getPath('userData'), 'auth-remember.json')
}

function credentialFingerprint(user: LocalAuthUser): string {
  return createHash('sha256').update(JSON.stringify([user.username, user.password, user.roles])).digest('hex')
}

function persistRememberedUsername(user: LocalAuthUser): void {
  try {
    clearRememberedUsername()
    if (!safeStorage.isEncryptionAvailable()) return
    const file = rememberFilePath()
    mkdirSync(dirname(file), { recursive: true })
    const credential = safeStorage.encryptString(JSON.stringify({
      version: 2, username: user.username, fingerprint: credentialFingerprint(user)
    })).toString('base64')
    writeFileSync(file, JSON.stringify({ credential }), 'utf-8')
  } catch {
    // 记不住登录态不致命，忽略
  }
}

function clearRememberedUsername(): void {
  try {
    rmSync(rememberFilePath(), { force: true })
  } catch {
    // 忽略
  }
}

function restoreRememberedSession(): void {
  if (sessionRestored) return
  sessionRestored = true
  try {
    const file = rememberFilePath()
    if (!existsSync(file)) return
    const saved = JSON.parse(readFileSync(file, 'utf-8')) as { credential?: string }
    if (!saved.credential || !safeStorage.isEncryptionAvailable()) return
    const raw = JSON.parse(safeStorage.decryptString(Buffer.from(saved.credential, 'base64')))
    if (raw.version !== 2) return
    const username = normalizeUsername(String(raw.username || ''))
    if (!username) return
    const user = getAuthUsers().find((item) => normalizeUsername(item.username) === username)
    if (user && raw.fingerprint === credentialFingerprint(user)) {
      currentSession = buildSession(user)
    }
  } catch {
    // 记录损坏就当未记住
  }
}

function normalizeUsername(value: string): string {
  return value.trim().toLowerCase()
}

function normalizeRoles(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map((item) => String(item).trim()).filter(Boolean)
  }
  return splitRoleText(typeof value === 'string' ? value : '')
}

function normalizeConfiguredUsers(value: unknown): LocalAuthUser[] {
  if (!Array.isArray(value)) return []
  return value
    .map((item): LocalAuthUser | null => {
      if (!item || typeof item !== 'object') return null
      const record = item as Record<string, unknown>
      const username = String(record.username || '').trim()
      const password = String(record.password || '')
      const roles = normalizeRoles(record.roles)
      if (!username || !password || roles.length === 0) return null
      return {
        username,
        password,
        displayName: String(record.displayName || record.name || username).trim() || username,
        roles
      }
    })
    .filter((item): item is LocalAuthUser => Boolean(item))
}

function loadConfiguredUsers(): LocalAuthUser[] {
  const raw = process.env.GONGZI_AUTH_USERS
  if (!raw) return []
  try {
    return normalizeConfiguredUsers(JSON.parse(raw))
  } catch {
    return []
  }
}

function getAuthUsers(): LocalAuthUser[] {
  if (!cachedUsers) {
    const configured = loadConfiguredUsers()
    const users = configured.length > 0 ? configured : DEFAULT_USERS.map(user => ({ ...user }))
    cachedUsers = users
  }
  return cachedUsers
}

function buildSession(user: AuthUser): AuthSession {
  return {
    authenticated: true,
    username: user.username,
    displayName: user.displayName,
    roles: [...user.roles],
    permissions: permissionsForRoles(user.roles)
  }
}

export function getCurrentAuthSession(): AuthSession {
  // 首次读取时尝试从磁盘恢复“记住的登录”，实现重启后免登录（使用系统加密凭据）。
  if (!sessionRestored && !currentSession.authenticated) restoreRememberedSession()
  return currentSession
}

export function login(input: AuthLoginInput): AuthSession {
  const username = normalizeUsername(String(input?.username || ''))
  const password = String(input?.password || '')
  if (!username || !password) throw new Error('请输入用户名和密码')

  const user = getAuthUsers().find((item) => normalizeUsername(item.username) === username)
  if (!user || user.password !== password) {
    throw new Error('用户名或密码错误')
  }

  currentSession = buildSession(user)
  sessionRestored = true
  // 记住登录（默认开）：持久化系统加密凭据，重启后由 restoreRememberedSession 重建会话。
  if (input?.remember !== false) persistRememberedUsername(user)
  else clearRememberedUsername()
  return currentSession
}

export function logout(): AuthSession {
  currentSession = anonymousSession
  sessionRestored = true
  clearRememberedUsername()
  return currentSession
}
