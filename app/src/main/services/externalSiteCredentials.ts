import { assertDevelopmentExternalAction } from '../config/developmentIsolation'
import { safeStorage } from 'electron'
import { getDatabase, get, run } from '../db/connection'
import {
  EXTERNAL_SITE_KEYS,
  type ExternalSiteCredentialInput,
  type ExternalSiteCredentialMeta,
  type ExternalSiteCredentialsMeta,
  type ExternalSiteKey
} from '../../shared/externalSites'

// 外部站点账号密码：存 app_settings，key 形如 external-site-cred.<站点>。
// 密码经 safeStorage（Windows DPAPI）机器绑定加密后再落库，绝不同步、绝不明文回传渲染层。
// 明文密码只在主进程解密、并直接注入到对应 webview 的登录框，不经过渲染进程。

const KEY_PREFIX = 'external-site-cred.'
const settingKey = (site: ExternalSiteKey): string => `${KEY_PREFIX}${site}`

type StoredCredential = {
  /** 编码（统一社会信用代码/单位编号等），非密文明文存储；人社单位登录需要。 */
  code?: string
  username?: string
  /** safeStorage 加密后的 base64；不存在表示未保存密码。 */
  password?: string
}

function isKnownSite(site: unknown): site is ExternalSiteKey {
  return typeof site === 'string' && (EXTERNAL_SITE_KEYS as string[]).includes(site)
}

async function readStored(site: ExternalSiteKey): Promise<StoredCredential> {
  const database = await getDatabase()
  const row = await get<{ value: string }>(
    database,
    'SELECT value FROM app_settings WHERE key = ?',
    [settingKey(site)]
  )
  if (!row?.value) return {}
  try {
    const parsed = JSON.parse(row.value) as StoredCredential
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

/** 供渲染层/设置页读取：只含用户名与"是否已存密码"，不含明文密码。 */
export async function readExternalSiteCredentialsMeta(): Promise<ExternalSiteCredentialsMeta> {
  const result = {} as ExternalSiteCredentialsMeta
  for (const key of EXTERNAL_SITE_KEYS) {
    const stored = await readStored(key)
    result[key] = {
      code: stored.code ?? '',
      username: stored.username ?? '',
      hasPassword: !!stored.password
    }
  }
  return result
}

/** 仅主进程调用：解密出明文用于自动填充。换机后 DPAPI 解不开则视为无密码。 */
export async function readExternalSiteCredentialSecret(
  site: ExternalSiteKey
): Promise<{ code: string; username: string; password: string } | null> {
  assertDevelopmentExternalAction('读取门户凭据')
  if (!isKnownSite(site)) return null
  const stored = await readStored(site)
  let password = ''
  if (stored.password && safeStorage.isEncryptionAvailable()) {
    try {
      password = safeStorage.decryptString(Buffer.from(stored.password, 'base64'))
    } catch {
      password = ''
    }
  }
  const code = stored.code ?? ''
  const username = stored.username ?? ''
  if (!code && !username && !password) return null
  return { code, username, password }
}

export async function writeExternalSiteCredential(
  input: ExternalSiteCredentialInput
): Promise<ExternalSiteCredentialMeta> {
  assertDevelopmentExternalAction('保存门户凭据')
  if (!input || !isKnownSite(input.key)) throw new Error('未知的外部站点')
  const database = await getDatabase()
  const existing = await readStored(input.key)
  const code = typeof input.code === 'string' ? input.code.trim() : existing.code ?? ''
  const username = typeof input.username === 'string' ? input.username.trim() : existing.username ?? ''

  let password = existing.password // 默认保持既有密码
  const newPassword = typeof input.password === 'string' ? input.password : ''
  if (newPassword) {
    if (!safeStorage.isEncryptionAvailable()) {
      throw new Error('当前系统无法安全保存密码，请确认 Windows 用户环境和系统密钥服务正常后重试。')
    }
    password = safeStorage.encryptString(newPassword).toString('base64')
  }

  const stored: StoredCredential = { username }
  if (code) stored.code = code
  if (password) stored.password = password
  await run(
    database,
    `INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`,
    [settingKey(input.key), JSON.stringify(stored)]
  )
  return { code, username, hasPassword: !!password }
}
