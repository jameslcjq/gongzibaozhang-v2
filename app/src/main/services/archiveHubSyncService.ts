import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import { dirname, join } from 'node:path'
import type { Database } from 'better-sqlite3'
import type {
  ArchiveHubConnectionConfig,
  ArchiveHubLoginInput,
  ArchiveHubPublishPageInput,
  ArchiveHubPublishPageResult,
  ArchiveHubRecallBatchResult,
  ArchiveHubSaveConfigInput,
  ArchivePageDetail,
  ArchiveTeacherCandidate
} from '../../shared/archiveTypes'
import { assertDevelopmentExternalAction, isIsolatedDevelopment } from '../config/developmentIsolation'
import { dataRoot } from '../config/paths'
import { buildSchoolTeacherIndex, getEnrichedArchivePageDetail } from './archiveAutoMatchService'
import { checkArchiveArithmetic } from '../../shared/archiveArithmetic'
import { getArchiveBatchMetadata, getArchivePageBusinessYear, isPerspectiveReviewPending, listArchiveBatches, listArchiveBatchPages } from './archiveService'
import { computePageWhitelistMaskLayout } from './archivePublishService'

import { getHardwareIdentity } from './hardwareFingerprint'
import { getSavedLicenseKey } from './licenseService'
import { readUnitSettings } from './unitSettings'

const HUB_CONFIG_FILE = 'archive-hub-client.json'
const HUB_PAGE_TARGET_PREFIX = 'hub-page:'
const CLIENT_APP_CODE = 'payroll'
const CLIENT_PROTOCOL_VERSION = '1'
const DEFAULT_CLIENT_VERSION = '2.6.82'
export const DEFAULT_ARCHIVE_HUB_BASE_URL = 'https://jyj.yunbg.vip'
const DEFAULT_MAX_BYTES = 1_048_576
const REQUEST_TIMEOUT_MS = 25_000
const SUSPECTED_ID_RE = /(?<!\d)\d{17}[\dXx](?!\d)/g
const ID_CARD_18_RE = /^\d{17}[\dX]$/

type StoredHubConfig = {
  baseUrl: string
  instanceUid: string
  instanceTokenEnc: string
  userTokenEnc?: string
  userTokenExpiresAt?: number | null
  userDisplayName?: string
  userLoginName?: string
  userRoles?: string[]
  schoolUid?: string
  schoolName?: string
  financeCode?: string
}

type StoredHubPageRecord = {
  batchId: string
  pageId: string
  schoolUid: string
  remotePageUid: string
  cloudSha256: string
  objectKey: string
  pendingRevokeUid?: string
  status: 'active' | 'revoked'
  syncedAt: string
  contentRevision?: string
}

export type HubRosterItem = {
  personUid: string
  name: string
  inSchool: boolean
  identityMasked: string | null
  identity?: string | null
}

type HubEnvelope<T> = {
  ok: boolean
  data?: T
  error?: { code?: string; message?: string }
}

type HubBootstrapData = {
  school: { schoolUid: string; name: string; financeCode: string }
  account: { accountUid: string; loginName: string; displayName: string; roles: string[] } | null
  capabilities?: {
    archiveImages?: {
      platformEnabled: boolean
      schoolEnabled: boolean
      teacherSelfViewEnabled: boolean
      supportsIdentityBinding?: boolean
      maxBytes: number
    }
  }
}

export type ArchiveHubRuntimeOptions = {
  configPath?: string
  clientVersion?: string
  fetchImpl?: typeof fetch
  now?: () => number
  licenseProvider?: () => Promise<{
    financeCode: string
    licenseKey: string
    deviceId: string
    deviceName: string
    hardware: string
  }>
}

const rosterCache = new Map<string, { fetchedAt: number; items: HubRosterItem[] }>()
const ROSTER_CACHE_TTL_MS = 60_000

function getHubConfigPath(override?: string): string {
  return override || join(dataRoot, HUB_CONFIG_FILE)
}

function getClientVersion(override?: string): string {
  if (override && /^\d+\.\d+\.\d+/.test(override)) return override
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const electron = require('electron') as typeof import('electron')
    const ver = electron?.app?.getVersion?.()
    if (ver && /^\d+\.\d+\.\d+/.test(ver)) return ver
  } catch {
    // non-electron test environment
  }
  return DEFAULT_CLIENT_VERSION
}

function encodeSecret(plain: string): string {
  if (!plain) return ''
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const electron = require('electron') as typeof import('electron')
    if (electron?.safeStorage?.isEncryptionAvailable?.()) {
      return `dpapi:${electron.safeStorage.encryptString(plain).toString('base64')}`
    }
  } catch {
    // fallback in test environment
  }
  return `b64:${Buffer.from(plain, 'utf8').toString('base64')}`
}

function decodeSecret(encoded: string | undefined): string {
  if (!encoded) return ''
  if (encoded.startsWith('dpapi:')) {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const electron = require('electron') as typeof import('electron')
      if (electron?.safeStorage?.isEncryptionAvailable?.()) {
        return electron.safeStorage.decryptString(Buffer.from(encoded.slice(6), 'base64'))
      }
    } catch {
      return ''
    }
    return ''
  }
  if (encoded.startsWith('b64:')) {
    try {
      return Buffer.from(encoded.slice(4), 'base64').toString('utf8')
    } catch {
      return ''
    }
  }
  return encoded
}

export function normalizeHubBaseUrl(raw: string): string {
  const trimmed = String(raw ?? '').trim().replace(/\/+$/, '')
  if (!trimmed) throw new Error('请填写服务中台地址（例如 https://平台域名）')
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new Error('服务中台地址格式无效，请以 https:// 开头')
  }
  const isLocal = ['localhost', '127.0.0.1', '::1'].includes(parsed.hostname)
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLocal)) {
    throw new Error('服务中台地址必须使用 HTTPS（本机测试允许 http://127.0.0.1）')
  }
  const cleanPath = parsed.pathname.replace(/\/api\/client\/v1\/?$/i, '').replace(/\/+$/, '')
  return `${parsed.origin}${cleanPath}`
}

function readStoredConfig(configPath: string): StoredHubConfig | null {
  if (!existsSync(configPath)) return null
  try {
    const parsed = JSON.parse(readFileSync(configPath, 'utf8')) as Partial<StoredHubConfig>
    if (typeof parsed.baseUrl === 'string' && typeof parsed.instanceUid === 'string') {
      return {
        baseUrl: parsed.baseUrl,
        instanceUid: parsed.instanceUid,
        instanceTokenEnc: String(parsed.instanceTokenEnc ?? ''),
        userTokenEnc: parsed.userTokenEnc,
        userTokenExpiresAt: parsed.userTokenExpiresAt ?? null,
        userDisplayName: parsed.userDisplayName ?? '',
        userLoginName: parsed.userLoginName ?? '',
        userRoles: Array.isArray(parsed.userRoles) ? parsed.userRoles.map(String) : [],
        schoolUid: parsed.schoolUid ?? '',
        schoolName: parsed.schoolName ?? '',
        financeCode: parsed.financeCode ?? ''
      }
    }
  } catch {
    // ignore malformed config
  }
  return null
}

function writeStoredConfig(configPath: string, data: StoredHubConfig): void {
  mkdirSync(dirname(configPath), { recursive: true })
  writeFileSync(configPath, JSON.stringify(data, null, 2), 'utf8')
}

async function callHubApi<T>(
  params: {
    baseUrl: string
    instanceUid: string
    token: string
    method: 'GET' | 'POST' | 'PATCH'
    path: string
    body?: unknown
    idempotencyKey?: string
  },
  options: ArchiveHubRuntimeOptions = {}
): Promise<T> {
  if (!options.fetchImpl) {
    assertDevelopmentExternalAction('档案服务中台网络请求')
  }
  const fetchFn = options.fetchImpl ?? fetch
  const url = `${params.baseUrl}/api/client/v1${params.path}`
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'X-Protocol-Version': CLIENT_PROTOCOL_VERSION,
    'X-Client-App': CLIENT_APP_CODE,
    'X-Client-Version': getClientVersion(options.clientVersion),
    'X-Client-Instance': params.instanceUid,
    Authorization: `Bearer ${params.token}`
  }
  const effectiveIdempotencyKey =
    params.idempotencyKey || (params.method !== 'GET' ? `req-${randomUUID()}` : undefined)
  if (effectiveIdempotencyKey) {
    const safeKey = effectiveIdempotencyKey.slice(0, 128)
    headers['X-Idempotency-Key'] = safeKey
    headers['Idempotency-Key'] = safeKey
  }
  let bodyStr: string | undefined
  if (params.body !== undefined) {
    headers['Content-Type'] = 'application/json; charset=utf-8'
    bodyStr = JSON.stringify(params.body)
  }

  let res: Response
  try {
    res = await fetchFn(url, {
      method: params.method,
      headers,
      body: bodyStr,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    })
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error)
    throw new Error(`无法连接服务中台（${msg}）`)
  }

  let parsed: HubEnvelope<T> | null = null
  try {
    parsed = (await res.json()) as HubEnvelope<T>
  } catch {
    throw new Error(`服务中台返回格式异常（HTTP ${res.status}）`)
  }
  if (!res.ok || !parsed?.ok) {
    const code = parsed?.error?.code ? `[${parsed.error.code}] ` : ''
    const message = parsed?.error?.message || `服务中台请求失败（HTTP ${res.status}）`
    throw new Error(`${code}${message}`)
  }
  return parsed.data as T
}

function emptyConnectionConfig(): ArchiveHubConnectionConfig {
  return {
    configured: false,
    baseUrl: DEFAULT_ARCHIVE_HUB_BASE_URL,
    instanceUid: '',
    hasInstanceToken: false,
    loggedIn: false,
    userDisplayName: '',
    userLoginName: '',
    userRoles: [],
    userTokenExpiresAt: null,
    schoolUid: '',
    schoolName: '',
    financeCode: '',
    platformEnabled: false,
    schoolEnabled: false,
    teacherSelfViewEnabled: false,
    supportsIdentityBinding: true,
    maxBytes: DEFAULT_MAX_BYTES
  }
}

async function resolveLocalLicenseCredentials(
  financeCodeOverride?: string,
  options: ArchiveHubRuntimeOptions = {}
): Promise<{
  financeCode: string
  licenseKey: string
  deviceId: string
  deviceName: string
  hardware: string
}> {
  if (options.licenseProvider) {
    const provided = await options.licenseProvider()
    return {
      ...provided,
      financeCode: String(financeCodeOverride ?? '').trim() || provided.financeCode
    }
  }
  const unit = await readUnitSettings()
  const financeCode = String(financeCodeOverride ?? '').trim() || String(unit.unitImportCode ?? '').trim()
  const licenseKey = getSavedLicenseKey()
  const hw = await getHardwareIdentity()
  return {
    financeCode,
    licenseKey,
    deviceId: hw.deviceId,
    deviceName: os.hostname() || 'desktop',
    hardware: hw.hardware
  }
}

/** 通过本机 6 位财政编码 + 已激活软件授权码静默换取服务中台会话，无需手工填写实例令牌或账号密码。 */
export async function connectArchiveHubByLicense(
  financeCodeOverride?: string,
  options: ArchiveHubRuntimeOptions = {}
): Promise<ArchiveHubConnectionConfig> {
  const configPath = getHubConfigPath(options.configPath)
  const prev = readStoredConfig(configPath)
  const baseUrl = normalizeHubBaseUrl(prev?.baseUrl || DEFAULT_ARCHIVE_HUB_BASE_URL)
  const creds = await resolveLocalLicenseCredentials(financeCodeOverride, options)
  if (!/^\d{6}$/.test(creds.financeCode)) {
    throw new Error('请先在「单位设置」中填写 6 位财政编码（例如 019124）')
  }
  if (!creds.licenseKey) {
    throw new Error('当前客户端尚未激活软件授权码，授权激活后自动开通中台发布')
  }

  if (!options.fetchImpl) {
    assertDevelopmentExternalAction('档案服务中台授权会话连接')
  }
  const fetchFn = options.fetchImpl ?? fetch
  const url = `${baseUrl}/api/client/v1/auth/license-session`
  let res: Response
  try {
    res = await fetchFn(url, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json; charset=utf-8',
        'X-Protocol-Version': CLIENT_PROTOCOL_VERSION,
        'X-Client-App': CLIENT_APP_CODE,
        'X-Client-Version': getClientVersion(options.clientVersion)
      },
      body: JSON.stringify({
        financeCode: creds.financeCode,
        licenseKey: creds.licenseKey,
        deviceId: creds.deviceId,
        deviceName: creds.deviceName,
        hardware: creds.hardware
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    })
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error)
    throw new Error(`无法连接服务中台（${msg}）`)
  }

  type LicenseSessionData = {
    instanceUid: string
    token: string
    expiresAt: number
    school: { schoolUid: string; name: string; financeCode: string }
    account: { accountUid: string; loginName: string; displayName: string; roles: string[] }
    capabilities?: {
      archiveImages?: {
        platformEnabled: boolean
        schoolEnabled: boolean
        teacherSelfViewEnabled: boolean
        supportsIdentityBinding?: boolean
        maxBytes: number
      }
    }
  }

  let parsed: HubEnvelope<LicenseSessionData> | null = null
  try {
    parsed = (await res.json()) as HubEnvelope<LicenseSessionData>
  } catch {
    throw new Error(`服务中台返回格式异常（HTTP ${res.status}）`)
  }
  if (!res.ok || !parsed?.ok || !parsed.data) {
    const code = parsed?.error?.code ? `[${parsed.error.code}] ` : ''
    const message = parsed?.error?.message || `授权直连服务中台失败（HTTP ${res.status}）`
    throw new Error(`${code}${message}`)
  }

  const d = parsed.data
  writeStoredConfig(configPath, {
    baseUrl,
    instanceUid: d.instanceUid,
    instanceTokenEnc: prev?.instanceTokenEnc ?? '',
    userTokenEnc: encodeSecret(d.token),
    userTokenExpiresAt: d.expiresAt,
    userDisplayName: d.account.displayName,
    userLoginName: d.account.loginName,
    userRoles: d.account.roles,
    schoolUid: d.school.schoolUid,
    schoolName: d.school.name,
    financeCode: d.school.financeCode
  })
  rosterCache.clear()

  const cap = d.capabilities?.archiveImages
  return {
    configured: true,
    baseUrl,
    instanceUid: d.instanceUid,
    hasInstanceToken: Boolean(prev?.instanceTokenEnc),
    loggedIn: true,
    userDisplayName: d.account.displayName,
    userLoginName: d.account.loginName,
    userRoles: d.account.roles,
    userTokenExpiresAt: d.expiresAt,
    schoolUid: d.school.schoolUid,
    schoolName: d.school.name,
    financeCode: d.school.financeCode,
    platformEnabled: Boolean(cap?.platformEnabled),
    schoolEnabled: Boolean(cap?.schoolEnabled),
    teacherSelfViewEnabled: Boolean(cap?.teacherSelfViewEnabled),
    supportsIdentityBinding: cap?.supportsIdentityBinding !== false,
    maxBytes: cap?.maxBytes && cap.maxBytes > 0 ? cap.maxBytes : DEFAULT_MAX_BYTES
  }
}

/** 查询当前中台配置状态，未连接或会话过期时自动尝试通过本机财政编码 + 软件授权静默连接。 */
export async function getArchiveHubStatus(
  options: ArchiveHubRuntimeOptions & { probeRemote?: boolean } = {}
): Promise<ArchiveHubConnectionConfig> {
  const configPath = getHubConfigPath(options.configPath)
  const stored = readStoredConfig(configPath)
  const nowMs = (options.now ?? Date.now)()

  const instanceToken = decodeSecret(stored?.instanceTokenEnc)
  const rawUserToken = decodeSecret(stored?.userTokenEnc)
  const userValid = Boolean(rawUserToken && (!stored?.userTokenExpiresAt || stored.userTokenExpiresAt > nowMs + 30_000))

  if ((!stored || !userValid) && options.probeRemote !== false && !isIsolatedDevelopment()) {
    try {
      return await connectArchiveHubByLicense(undefined, options)
    } catch {
      // 授权未激活/离线/未配财政编码时静默回退本地状态，不阻塞离线工作
    }
  }

  if (!stored || !stored.baseUrl || !stored.instanceUid) {
    const empty = emptyConnectionConfig()
    try {
      const creds = await resolveLocalLicenseCredentials(undefined, options)
      if (creds.financeCode) empty.financeCode = creds.financeCode
    } catch {
      // ignore
    }
    return empty
  }

  const baseStatus: ArchiveHubConnectionConfig = {
    configured: Boolean(stored.baseUrl && stored.instanceUid && (instanceToken || userValid)),
    baseUrl: stored.baseUrl,
    instanceUid: stored.instanceUid,
    hasInstanceToken: Boolean(instanceToken),
    loggedIn: userValid,
    userDisplayName: userValid ? stored.userDisplayName ?? '' : '',
    userLoginName: userValid ? stored.userLoginName ?? '' : '',
    userRoles: userValid ? stored.userRoles ?? [] : [],
    userTokenExpiresAt: userValid ? stored.userTokenExpiresAt ?? null : null,
    schoolUid: stored.schoolUid ?? '',
    schoolName: stored.schoolName ?? '',
    financeCode: stored.financeCode ?? '',
    platformEnabled: false,
    schoolEnabled: false,
    teacherSelfViewEnabled: false,
    maxBytes: DEFAULT_MAX_BYTES
  }

  if (!baseStatus.configured || options.probeRemote === false) {
    return baseStatus
  }

  try {
    const activeToken = userValid ? rawUserToken : instanceToken
    const boot = await callHubApi<HubBootstrapData>(
      {
        baseUrl: stored.baseUrl,
        instanceUid: stored.instanceUid,
        token: activeToken,
        method: 'GET',
        path: '/bootstrap'
      },
      options
    )
    const schoolUid = boot.school?.schoolUid ?? baseStatus.schoolUid
    const schoolName = boot.school?.name ?? baseStatus.schoolName
    const financeCode = boot.school?.financeCode ?? baseStatus.financeCode
    if (
      schoolUid !== stored.schoolUid ||
      schoolName !== stored.schoolName ||
      financeCode !== stored.financeCode
    ) {
      writeStoredConfig(configPath, { ...stored, schoolUid, schoolName, financeCode })
    }
    const cap = boot.capabilities?.archiveImages
    return {
      ...baseStatus,
      schoolUid,
      schoolName,
      financeCode,
      loggedIn: userValid && Boolean(boot.account),
      userDisplayName: boot.account?.displayName ?? baseStatus.userDisplayName,
      userLoginName: boot.account?.loginName ?? baseStatus.userLoginName,
      userRoles: boot.account?.roles ?? baseStatus.userRoles,
      platformEnabled: Boolean(cap?.platformEnabled),
      schoolEnabled: Boolean(cap?.schoolEnabled),
      teacherSelfViewEnabled: Boolean(cap?.teacherSelfViewEnabled),
      supportsIdentityBinding: cap?.supportsIdentityBinding !== false,
      maxBytes: cap?.maxBytes && cap.maxBytes > 0 ? cap.maxBytes : DEFAULT_MAX_BYTES
    }
  } catch {
    return baseStatus
  }
}

/** 保存服务中台连接地址与实例凭证，并立即调用 /bootstrap 校验连通性。 */
export async function saveArchiveHubConfig(
  input: ArchiveHubSaveConfigInput,
  options: ArchiveHubRuntimeOptions = {}
): Promise<ArchiveHubConnectionConfig> {
  const configPath = getHubConfigPath(options.configPath)
  const prev = readStoredConfig(configPath)
  const baseUrl = normalizeHubBaseUrl(input.baseUrl || prev?.baseUrl || DEFAULT_ARCHIVE_HUB_BASE_URL)
  const instanceUid = String(input.instanceUid ?? '').trim()
  if (!instanceUid) throw new Error('请填写客户端实例标识（instanceUid）')

  const rawToken = String(input.instanceToken ?? '').trim()
  const instanceToken = rawToken || decodeSecret(prev?.instanceTokenEnc)
  if (!instanceToken) {
    throw new Error('请填写服务中台签发的实例接入令牌（instanceToken）')
  }

  const boot = await callHubApi<HubBootstrapData>(
    {
      baseUrl,
      instanceUid,
      token: instanceToken,
      method: 'GET',
      path: '/bootstrap'
    },
    options
  )

  const changedTarget = prev?.baseUrl !== baseUrl || prev?.instanceUid !== instanceUid || Boolean(rawToken)
  writeStoredConfig(configPath, {
    baseUrl,
    instanceUid,
    instanceTokenEnc: encodeSecret(instanceToken),
    userTokenEnc: changedTarget ? undefined : prev?.userTokenEnc,
    userTokenExpiresAt: changedTarget ? null : prev?.userTokenExpiresAt ?? null,
    userDisplayName: changedTarget ? '' : prev?.userDisplayName ?? '',
    userLoginName: changedTarget ? '' : prev?.userLoginName ?? '',
    userRoles: changedTarget ? [] : prev?.userRoles ?? [],
    schoolUid: boot.school.schoolUid,
    schoolName: boot.school.name,
    financeCode: boot.school.financeCode
  })
  rosterCache.clear()

  return getArchiveHubStatus(options)
}

/** 使用经办人中台账号登录，换取 Tier B 用户 Bearer Token（不保存明文密码）。 */
export async function loginArchiveHubUser(
  input: ArchiveHubLoginInput,
  options: ArchiveHubRuntimeOptions = {}
): Promise<ArchiveHubConnectionConfig> {
  const configPath = getHubConfigPath(options.configPath)
  const stored = readStoredConfig(configPath)
  const instanceToken = decodeSecret(stored?.instanceTokenEnc)
  if (!stored || !stored.baseUrl || !stored.instanceUid || !instanceToken) {
    throw new Error('请先配置服务中台地址与客户端实例凭证')
  }

  const loginName = String(input.loginName ?? '').trim()
  const password = String(input.password ?? '')
  if (!loginName || !password) {
    throw new Error('请输入中台登录名和密码')
  }

  const res = await callHubApi<{
    token: string
    expiresAt: number
    account: { accountUid: string; loginName: string; displayName: string; roles: string[] }
  }>(
    {
      baseUrl: stored.baseUrl,
      instanceUid: stored.instanceUid,
      token: instanceToken,
      method: 'POST',
      path: '/auth/login',
      body: { loginName, password }
    },
    options
  )

  writeStoredConfig(configPath, {
    ...stored,
    userTokenEnc: encodeSecret(res.token),
    userTokenExpiresAt: res.expiresAt,
    userDisplayName: res.account.displayName,
    userLoginName: res.account.loginName,
    userRoles: res.account.roles
  })
  rosterCache.clear()

  return getArchiveHubStatus(options)
}

/** 退出当前中台经办人会话并吊销远端 Token。 */
export async function logoutArchiveHubUser(
  options: ArchiveHubRuntimeOptions = {}
): Promise<ArchiveHubConnectionConfig> {
  const configPath = getHubConfigPath(options.configPath)
  const stored = readStoredConfig(configPath)
  if (!stored) return emptyConnectionConfig()
  const userToken = decodeSecret(stored.userTokenEnc)
  if (userToken) {
    try {
      await callHubApi(
        {
          baseUrl: stored.baseUrl,
          instanceUid: stored.instanceUid,
          token: userToken,
          method: 'POST',
          path: '/auth/logout'
        },
        options
      )
    } catch {
      // ignore remote logout failure
    }
  }
  writeStoredConfig(configPath, {
    ...stored,
    userTokenEnc: undefined,
    userTokenExpiresAt: null,
    userDisplayName: '',
    userLoginName: '',
    userRoles: []
  })
  rosterCache.clear()
  return getArchiveHubStatus({ ...options, probeRemote: false })
}

async function requireLoggedInHubContext(options: ArchiveHubRuntimeOptions): Promise<{
  baseUrl: string
  instanceUid: string
  userToken: string
  schoolUid: string
  userRoles: string[]
}> {
  const configPath = getHubConfigPath(options.configPath)
  let stored = readStoredConfig(configPath)
  const nowMs = (options.now ?? Date.now)()
  let userToken = decodeSecret(stored?.userTokenEnc)
  const expired = !userToken || Boolean(stored?.userTokenExpiresAt && stored.userTokenExpiresAt <= nowMs + 15_000)

  if (!stored || !stored.baseUrl || !stored.instanceUid || !stored.schoolUid || expired) {
    await connectArchiveHubByLicense(undefined, options)
    stored = readStoredConfig(configPath)
    userToken = decodeSecret(stored?.userTokenEnc)
  }

  if (!stored || !stored.baseUrl || !stored.instanceUid || !stored.schoolUid || !userToken) {
    throw new Error('服务中台自动鉴权未就绪，请检查本机 6 位财政编码与软件授权状态。')
  }
  return {
    baseUrl: stored.baseUrl,
    instanceUid: stored.instanceUid,
    userToken,
    schoolUid: stored.schoolUid,
    userRoles: stored.userRoles ?? []
  }
}

async function fetchHubRosterCached(
  ctx: { baseUrl: string; instanceUid: string; userToken: string; schoolUid: string; userRoles: string[] },
  options: ArchiveHubRuntimeOptions
): Promise<HubRosterItem[]> {
  const nowMs = (options.now ?? Date.now)()
  const cacheKey = `${ctx.baseUrl}|${ctx.schoolUid}|${ctx.userRoles.includes('school_hr') ? 'hr' : 'std'}`
  const cached = rosterCache.get(cacheKey)
  if (cached && nowMs - cached.fetchedAt < ROSTER_CACHE_TTL_MS) {
    return cached.items
  }
  const wantPlain = ctx.userRoles.includes('school_hr')
  const query = wantPlain ? '?includeLeft=1&includeIdentity=1' : '?includeLeft=1'
  const res = await callHubApi<{ total: number; items: HubRosterItem[] }>(
    {
      baseUrl: ctx.baseUrl,
      instanceUid: ctx.instanceUid,
      token: ctx.userToken,
      method: 'GET',
      path: `/schools/${encodeURIComponent(ctx.schoolUid)}/hr/roster${query}`
    },
    options
  )
  const items = Array.isArray(res?.items) ? res.items : []
  rosterCache.set(cacheKey, { fetchedAt: nowMs, items })
  return items
}

function sha256Text(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

function normalizeNameKey(name: string): string {
  return String(name ?? '').replace(/\s+/g, '').trim()
}

/** 将本地工资库教师精确映射到服务中台 people_persons.personUid，严防重名错绑。 */
export function matchTeacherToHubPersonUid(
  teacher: ArchiveTeacherCandidate,
  roster: readonly HubRosterItem[]
): string | null {
  // 1) 若具备明文身份证（school_hr 角色），用 SHA-256 哈希 100% 精确匹配
  if (teacher.identityHash) {
    for (const item of roster) {
      if (item.identity) {
        const cleanId = item.identity.trim().toUpperCase()
        if (sha256Text(cleanId) === teacher.identityHash) {
          return item.personUid
        }
      }
    }
  }

  const targetName = normalizeNameKey(teacher.name)
  if (!targetName) return null
  const sameName = roster.filter((item) => normalizeNameKey(item.name) === targetName)
  if (sameName.length === 0) return null

  // 2) 姓名 + 脱敏身份证前3后4（identityMask）精确匹配
  const localMask = String(teacher.identityMask ?? '').trim().toUpperCase()
  if (localMask) {
    const maskHits = sameName.filter(
      (item) => String(item.identityMasked ?? '').trim().toUpperCase() === localMask
    )
    if (maskHits.length === 1) return maskHits[0].personUid
  }

  // 3) 姓名 + 身份证后 4 位唯一匹配
  const localLast4 = String(teacher.identityLast4 ?? '').trim().toUpperCase()
  if (localLast4 && localLast4.length === 4) {
    const last4Hits = sameName.filter((item) =>
      String(item.identityMasked ?? '').trim().toUpperCase().endsWith(localLast4)
    )
    if (last4Hits.length === 1) return last4Hits[0].personUid
  }

  // 4) 本校唯一姓名且无身份证尾号冲突
  if (sameName.length === 1) {
    const only = sameName[0]
    if (!localLast4 || !only.identityMasked || only.identityMasked.toUpperCase().endsWith(localLast4)) {
      return only.personUid
    }
  }

  return null
}

function clampInt(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Math.round(value)))
}

function sanitizeSummary(raw: string): string {
  return String(raw ?? '').replace(SUSPECTED_ID_RE, '***').trim().slice(0, 180)
}

function normalizeEffectiveDateForHub(rawMonth: string, fallbackYear: number): string {
  const m = /(20\d{2})[.\-/](0?[1-9]|1[0-2])/.exec(String(rawMonth ?? '').trim())
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}`
  if (Number.isInteger(fallbackYear) && fallbackYear >= 1990 && fallbackYear <= 2099) {
    return String(fallbackYear)
  }
  return String(new Date().getFullYear())
}

function extractPageEffectiveMonth(detail: ArchivePageDetail): string {
  const counts = new Map<string, number>()
  const latestRunId = detail.runs[detail.runs.length - 1]?.runId ?? ''
  for (const row of detail.rows) {
    if (latestRunId && row.runId !== latestRunId) continue
    if (row.matchStatus !== 'ready') continue
    const fields = row.structured?.fields ?? {}
    let found = ''
    for (const key of ['起薪年月', '起薪时间', '变动时间']) {
      const m = /(20\d{2})[.\-/](0?[1-9]|1[0-2])/.exec(String(fields[key] ?? '').trim())
      if (m) {
        found = `${m[1]}-${m[2].padStart(2, '0')}`
        break
      }
    }
    if (!found) {
      const cells = row.latestRevision?.reviewedCells ?? row.rawCells
      let bestNum = 0
      for (let i = 4; i < cells.length; i += 1) {
        const m = /(?:^|[^\d])(20\d{2})[.\-/](0?[1-9]|1[0-2])(?:[^\d]|$)/.exec(String(cells[i] ?? '').trim())
        if (!m) continue
        const n = Number(m[1]) * 100 + Number(m[2])
        if (n > bestNum) {
          bestNum = n
          found = `${m[1]}-${m[2].padStart(2, '0')}`
        }
      }
    }
    if (found) counts.set(found, (counts.get(found) ?? 0) + 1)
  }
  let best = ''
  let bestCount = 0
  for (const [ym, cnt] of counts.entries()) {
    if (cnt > bestCount) {
      best = ym
      bestCount = cnt
    }
  }
  return best
}

/**
 * 仅在主进程内存中按本地工资表与历史工资表构建「身份证 SHA-256 -> 规范化 18 位身份证号」反查表，
 * 用于在服务中台人事库尚未建档时通过迁移 048 的 personName + identityNumber 绑定通道直推；
 * 绝不落盘、绝不写日志、绝不返回给渲染进程。
 */
export function buildLocalIdentityMapByHash(db: Database): Map<string, string> {
  const map = new Map<string, string>()
  const addRaw = (raw: unknown): void => {
    const clean = String(raw ?? '').trim().toUpperCase()
    if (!ID_CARD_18_RE.test(clean)) return
    const h = sha256Text(clean)
    if (!map.has(h)) map.set(h, clean)
  }

  for (const table of ['在职工资', '退休工资', '其他工资']) {
    try {
      const cols = db
        .prepare<[], { name: string }>(`PRAGMA table_info("${table}")`)
        .all()
        .map((c) => c.name)
      const idCol = cols.find((c) => ['身份证号', '身份证号码', '证件号码', 'id_card'].includes(c))
      if (!idCol) continue
      const rows = db
        .prepare<[], { id_val: unknown }>(`SELECT "${idCol}" AS id_val FROM "${table}" WHERE "${idCol}" IS NOT NULL`)
        .all()
      for (const r of rows) addRaw(r.id_val)
    } catch {
      // 表不存在或列缺失时静默跳过
    }
  }

  try {
    const hasHist = db
      .prepare<[], { n: number }>(
        "SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name='history_salary_records'"
      )
      .get()
    if (hasHist && hasHist.n > 0) {
      const rows = db
        .prepare<[], { id_card: unknown }>(
          "SELECT DISTINCT id_card FROM history_salary_records WHERE id_card IS NOT NULL AND TRIM(id_card) <> ''"
        )
        .all()
      for (const r of rows) addRaw(r.id_card)
    }
  } catch {
    // ignore
  }

  return map
}

export type HubRowPayload =
  | {
      personUid: string
      rowIndex: number
      bands: Array<{ x1: number; y1: number; x2: number; y2: number }>
      summary: string
    }
  | {
      personName: string
      identityNumber: string
      rowIndex: number
      bands: Array<{ x1: number; y1: number; x2: number; y2: number }>
      summary: string
    }

/** 按压缩后旋正 JPEG 的真实像素尺寸，换算中台 Sharp 遮罩所需的 maskLayout 与按人合并的 bands（支持中台迁移 048 身份证直绑回退）。 */
export function buildHubMaskAndRows(
  detail: ArchivePageDetail,
  targetWidth: number,
  targetHeight: number,
  roster: readonly HubRosterItem[],
  identityByHash?: ReadonlyMap<string, string>
): {
  maskLayout: {
    tableArea: { x1: number; y1: number; x2: number; y2: number }
    headerArea: { x1: number; y1: number; x2: number; y2: number }
  }
  rows: HubRowPayload[]
  unmappedNames: string[]
} {
  const meta = detail.layoutMeta
  if (!meta || meta.width <= 0 || meta.height <= 0 || meta.bands.length === 0) {
    throw new Error('本页尚无有效的表格识别坐标，无法生成白名单遮罩')
  }

  const scaleX = targetWidth / meta.width
  const scaleY = targetHeight / meta.height
  const rawTableLeft = meta.xs.length >= 2 ? meta.xs[0] : 0
  const rawTableRight = meta.xs.length >= 2 ? meta.xs[meta.xs.length - 1] : meta.width

  const tableLeft = clampInt(rawTableLeft * scaleX, 0, Math.max(0, targetWidth - 2))
  const tableRight = clampInt(rawTableRight * scaleX, tableLeft + 1, targetWidth)
  const firstBandTop = clampInt(meta.bands[0][0] * scaleY, 1, Math.max(1, targetHeight - 2))
  const lastBandBottom = clampInt(
    meta.bands[meta.bands.length - 1][1] * scaleY,
    firstBandTop + 1,
    targetHeight
  )

  const maskLayout = {
    headerArea: { x1: tableLeft, y1: 0, x2: tableRight, y2: firstBandTop },
    tableArea: { x1: tableLeft, y1: firstBandTop, x2: tableRight, y2: lastBandBottom }
  }

  const latestRunId = detail.runs[detail.runs.length - 1]?.runId ?? meta.runId
  const insetY = Math.max(1, Math.round(2 * scaleY))

  const grouped = new Map<
    string,
    {
      personUid: string | null
      personName: string
      identityNumber: string | null
      rowIndex: number
      bands: Array<{ x1: number; y1: number; x2: number; y2: number }>
      summaries: string[]
    }
  >()
  const unmappedSet = new Set<string>()

  for (const row of detail.rows) {
    if (latestRunId && row.runId !== latestRunId) continue
    if (row.matchStatus !== 'ready' || !row.matchedTeacher) continue
    const band = meta.bands[row.rowIndex]
    if (!band) continue

    const personUid = matchTeacherToHubPersonUid(row.matchedTeacher, roster)
    const fallbackName = sanitizeSummary(row.matchedTeacher.name || row.structured?.name || '').slice(0, 80)
    const fallbackId =
      !personUid && row.matchedTeacher.identityHash && identityByHash
        ? identityByHash.get(row.matchedTeacher.identityHash) ?? null
        : null

    if (!personUid && (!fallbackId || !fallbackName)) {
      unmappedSet.add(fallbackName || `第${row.rowIndex + 1}行`)
      continue
    }

    const groupKey = personUid ? `uid:${personUid}` : `id:${fallbackId}`
    const rawY1 = clampInt(band[0] * scaleY + insetY, 0, targetHeight - 2)
    const rawY2 = clampInt(band[1] * scaleY - insetY, rawY1 + 1, targetHeight)
    const rectBand = { x1: tableLeft, y1: rawY1, x2: tableRight, y2: rawY2 }

    const existing = grouped.get(groupKey)
    const summaryText = sanitizeSummary(row.structured?.changeSummary ?? '')
    if (existing) {
      if (existing.bands.length < 10) existing.bands.push(rectBand)
      if (summaryText && !existing.summaries.includes(summaryText)) existing.summaries.push(summaryText)
    } else {
      grouped.set(groupKey, {
        personUid,
        personName: fallbackName,
        identityNumber: fallbackId,
        rowIndex: row.rowIndex + 1,
        bands: [rectBand],
        summaries: summaryText ? [summaryText] : []
      })
    }
  }

  const rows: HubRowPayload[] = Array.from(grouped.values()).map((entry) => {
    const summary = sanitizeSummary(entry.summaries.join('；'))
    if (entry.personUid) {
      return {
        personUid: entry.personUid,
        rowIndex: entry.rowIndex,
        bands: entry.bands,
        summary
      }
    }
    return {
      personName: entry.personName,
      identityNumber: entry.identityNumber!,
      rowIndex: entry.rowIndex,
      bands: entry.bands,
      summary
    }
  })

  return { maskLayout, rows, unmappedNames: Array.from(unmappedSet) }
}

function hubPageTargetRef(pageId: string): string {
  return `${HUB_PAGE_TARGET_PREFIX}${pageId}`
}

function loadStoredHubPageRecord(db: Database, unitId: string, pageId: string): StoredHubPageRecord | null {
  const row = db
    .prepare<[string, string], { payload_json: string }>(
      `SELECT payload_json FROM archive_jobs
       WHERE unit_id = ? AND job_kind = 'hub_sync' AND target_ref = ?
       ORDER BY rowid DESC LIMIT 1`
    )
    .get(unitId, hubPageTargetRef(pageId))
  if (!row?.payload_json) return null
  try {
    const parsed = JSON.parse(row.payload_json) as Partial<StoredHubPageRecord>
    if (parsed.remotePageUid && parsed.cloudSha256) {
      return {
        batchId: String(parsed.batchId ?? ''),
        pageId,
        schoolUid: String(parsed.schoolUid ?? ''),
        remotePageUid: parsed.remotePageUid,
        cloudSha256: parsed.cloudSha256,
        objectKey: String(parsed.objectKey ?? ''),
        pendingRevokeUid: typeof parsed.pendingRevokeUid === 'string' ? parsed.pendingRevokeUid : undefined,
        status: parsed.status === 'revoked' ? 'revoked' : 'active',
        syncedAt: String(parsed.syncedAt ?? ''),
        contentRevision: typeof parsed.contentRevision === 'string' ? parsed.contentRevision : undefined
      }
    }
  } catch {
    // ignore malformed
  }
  return null
}

function persistHubPageRecord(db: Database, unitId: string, record: StoredHubPageRecord, actor: string): void {
  const targetRef = hubPageTargetRef(record.pageId)
  const existing = db
    .prepare<[string, string], { job_id: string }>(
      `SELECT job_id FROM archive_jobs
       WHERE unit_id = ? AND job_kind = 'hub_sync' AND target_ref = ?
       ORDER BY rowid DESC LIMIT 1`
    )
    .get(unitId, targetRef)
  if (existing) {
    db.prepare(
      `UPDATE archive_jobs SET payload_json = ?, status = 'succeeded', updated_at = CURRENT_TIMESTAMP
       WHERE unit_id = ? AND job_id = ?`
    ).run(JSON.stringify(record), unitId, existing.job_id)
  } else {
    db.prepare(
      `INSERT INTO archive_jobs(unit_id, job_id, job_kind, status, target_ref, engine_version, payload_json, attempts, created_by)
       VALUES(?, ?, 'hub_sync', 'succeeded', ?, 'hub-page-v1', ?, 1, ?)`
    ).run(unitId, randomUUID(), targetRef, JSON.stringify(record), actor)
  }
}

/** 哈希只标记具体档案版本，避免重启后重复发送，也不把查阅日志当作修改。 */
export function archiveHubContentRevision(db: Database, unitId: string, detail: ArchivePageDetail): string {
  const meta = getArchiveBatchMetadata(db, unitId, detail.page.batchId)
  return createHash('sha256').update(JSON.stringify({
    page: detail.page, runs: detail.runs, rows: detail.rows, layout: detail.layoutMeta,
    orientationReview: detail.orientationReview, title: meta.title, year: meta.archiveYear,
    changeType: meta.changeType, yearOverride: getArchivePageBusinessYear(db, unitId, detail.page.pageId)
  })).digest('hex')
}

function hasBlockingCalibrationIssue(row: ArchivePageDetail['rows'][number]): boolean {
  return (row.calibration?.issues ?? []).some((i) => i.kind !== 'context_missing')
}

function isAutomaticPageReady(detail:ArchivePageDetail):boolean {
  if(!detail.page.runCount || detail.orientationReview || !detail.layoutMeta?.bands.length || detail.layoutMeta.templateVerified===false) return false
  if(isPerspectiveReviewPending(detail.layoutMeta)) return false
  if(computePageWhitelistMaskLayout(detail)?.maskBlockedReason) return false
  const latestRows = detail.rows.filter(r=>r.runId===detail.runs.at(-1)?.runId)
  const hasBlocking = latestRows.some(r=>
    (['duplicate_name','suspected_void'].includes(r.matchStatus??'') ||
      (r.kind==='unknown' && !r.voided && r.matchStatus!=='local_only') ||
      (detail.layoutMeta?.templateVerified===true && r.matchStatus==='ready' && (hasBlockingCalibrationIssue(r)||checkArchiveArithmetic(r.latestRevision?.reviewedCells??r.rawCells,detail.layoutMeta.headings).conflict))))
  if (hasBlocking) return false
  if (latestRows.some(r=>r.matchStatus==='unmatched') && !latestRows.some(r=>r.matchStatus==='ready')) return false
  return true
}
type AutoTarget={pageId:string;batchId:string;revision:string}
const automaticPlanCache=new WeakMap<Database,Map<string,{token:string;time:number;targets:AutoTarget[]}>>()
/** 只差异扫描业务版本；查档日志不影响同步，无变化时返回上次结果。 */
export function listArchiveAutomaticSyncTargets(db: Database, unitId: string, unitKey: string):AutoTarget[] {
  const token=createHash('sha256').update(JSON.stringify([
    db.prepare("SELECT count(*) n,max(rowid) latest FROM archive_activity WHERE unit_id=? AND action<>'view_original'").get(unitId),
    db.prepare("SELECT job_id,status,target_ref,payload_json FROM archive_jobs WHERE unit_id=? AND job_kind='hub_sync' ORDER BY job_id").all(unitId),
    db.prepare("SELECT job_id,status,updated_at FROM archive_jobs WHERE unit_id=? AND job_kind='ocr' ORDER BY job_id").all(unitId)
  ])).digest('hex')
  const cache=automaticPlanCache.get(db)??new Map()
  const previous=cache.get(unitId)
  if(previous?.token===token && Date.now()-previous.time<60000)return previous.targets
  const teachers = buildSchoolTeacherIndex(db, unitKey)
  const targets:AutoTarget[]=[]
  for (const batch of listArchiveBatches(db, unitId)) {
    if (batch.publishStatus === 'recalled') continue
    for (const page of listArchiveBatchPages(db, unitId, batch.batchId)) {
      if (!page.runCount || page.needsOrientationReview || batch.pageYears?.[page.pageId]?.includes(0)) continue
      const detail = getEnrichedArchivePageDetail(db, unitId, page.pageId, unitKey, teachers)
      if (!isAutomaticPageReady(detail)) continue
      const record = loadStoredHubPageRecord(db, unitId, page.pageId)
      const latestRun = detail.runs.at(-1)?.runId
      const rows = detail.rows.filter(r => r.runId === latestRun)
      if (!rows.some(r => r.matchStatus === 'ready') && record?.status !== 'active') continue
      const revision = archiveHubContentRevision(db, unitId, detail)
      if (!record || record.status === 'revoked' || record.pendingRevokeUid || record.contentRevision !== revision) {
        targets.push({ pageId: page.pageId, batchId: page.batchId, revision })
      }
    }
  }
  cache.set(unitId,{token,time:Date.now(),targets});automaticPlanCache.set(db,cache)
  return targets
}

function decodeJpegBase64(raw: string): Buffer {
  const stripped = String(raw ?? '').replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/, '').trim()
  if (!stripped) throw new Error('压缩后的查验图片内容为空')
  const buf = Buffer.from(stripped, 'base64')
  if (buf.length < 32 || buf[0] !== 0xff || buf[1] !== 0xd8) {
    throw new Error('推送给服务中台的查验图必须为有效的 JPEG 格式')
  }
  return buf
}

// 同一数据库、单位和批次的远端写入不能交错覆盖本地撤回记录。
const busyBatches = new WeakMap<Database, Set<string>>()
async function withBatchLock<T>(db: Database, unitId: string, batchId: string, run: () => Promise<T>): Promise<T> {
  const busy = busyBatches.get(db) ?? new Set<string>()
  const key = JSON.stringify([unitId, batchId])
  if (busy.has(key)) throw new Error('本批次正在同步，请稍后重试')
  busyBatches.set(db, busy)
  busy.add(key)
  try { return await run() } finally { busy.delete(key) }
}

type HubSession = Awaited<ReturnType<typeof requireLoggedInHubContext>>
async function revokeRemote(ctx: HubSession, uid: string, reason: string, options: ArchiveHubRuntimeOptions) {
  const response = await callHubApi<{ page: { status: string } }>({
    baseUrl: ctx.baseUrl, instanceUid: ctx.instanceUid, token: ctx.userToken,
    method: 'POST',
    path: `/schools/${encodeURIComponent(ctx.schoolUid)}/archive-images/pages/${encodeURIComponent(uid)}/revoke`,
    idempotencyKey: 'revoke-page-' + createHash('sha256').update(JSON.stringify([uid, reason])).digest('hex'),
    body: { reason }
  }, options)
  if (response?.page?.status !== 'revoked') throw new Error('中台未确认撤回状态')
}

/** 将单个档案页（已由前端 Canvas 旋正压缩）推送或零重传更新到服务中台与 R2。 */
export async function publishArchivePageToHub(
  db: Database,
  unitId: string,
  unitKey: string,
  input: ArchiveHubPublishPageInput,
  actor: string,
  options: ArchiveHubRuntimeOptions = {}
): Promise<ArchiveHubPublishPageResult> {
  return withBatchLock(db, unitId, input.batchId, () => publishArchivePageToHubLocked(db, unitId, unitKey, input, actor, options))
}

async function publishArchivePageToHubLocked(
  db: Database,
  unitId: string,
  unitKey: string,
  input: ArchiveHubPublishPageInput,
  actor: string,
  options: ArchiveHubRuntimeOptions = {}
): Promise<ArchiveHubPublishPageResult> {
  const ctx = await requireLoggedInHubContext(options)
  if (!options.fetchImpl) {
    assertDevelopmentExternalAction('档案服务中台发布上传')
  }
  const fetchFn = options.fetchImpl ?? fetch
  const teachers = buildSchoolTeacherIndex(db, unitKey)
  const detail = getEnrichedArchivePageDetail(db, unitId, input.pageId, unitKey, teachers)
  const batchMeta = getArchiveBatchMetadata(db, unitId, input.batchId)
  if (detail.page.batchId !== input.batchId) throw new Error('档案页与批次不一致，请刷新')
  const contentRevision = archiveHubContentRevision(db, unitId, detail)
  if (input.expectedRevision && input.expectedRevision !== contentRevision) throw new Error('档案已修改，等待自动重试')
  if (input.expectedRevision) {
    const batch = listArchiveBatches(db, unitId).find(b=>b.batchId===input.batchId)
    const published = loadStoredHubPageRecord(db, unitId, input.pageId)
    if (batch?.publishStatus==='recalled' || !isAutomaticPageReady(detail) ||
        batch?.pageYears?.[input.pageId]?.includes(0) ||
        (published?.status==='active' && !published.pendingRevokeUid && published.contentRevision===contentRevision)) {
      throw new Error('本页已同步或仍有待确认问题，不自动发布')
    }
  }

  if(getArchivePageBusinessYear(db,unitId,input.pageId)===0)throw new Error('归属年份仍待确认，请确认整页年份后发布')
  if(isPerspectiveReviewPending(detail.layoutMeta))throw new Error('本页经透视矫正重识，需人工确认复核后才允许发布')
  const maskCheck = computePageWhitelistMaskLayout(detail)
  if(maskCheck?.maskBlockedReason)throw new Error(maskCheck.maskBlockedReason)
  if(detail.layoutMeta?.templateVerified===false || (detail.layoutMeta?.templateVerified===true && detail.rows.some(r=>r.runId===detail.runs.at(-1)?.runId&&r.matchStatus==='ready'&&(hasBlockingCalibrationIssue(r)||checkArchiveArithmetic(r.latestRevision?.reviewedCells??r.rawCells,detail.layoutMeta!.headings).conflict)))){
    throw new Error('表格版式或金额算式仍待确认，不允许自动或手工发布该页')
  }

  if (!detail.layoutMeta || detail.layoutMeta.bands.length === 0) {
    return {
      pageId: input.pageId,
      pageNo: detail.page.pageNo,
      action: 'skipped',
      remotePageUid: null,
      uploadedImage: false,
      mappedRowCount: 0,
      unmappedNames: [],
      message: '本页尚未完成表格识别，已跳过推送'
    }
  }

  const width = Math.round(Number(input.width))
  const height = Math.round(Number(input.height))
  if (!Number.isSafeInteger(width) || width < 1 || !Number.isSafeInteger(height) || height < 1) {
    throw new Error('压缩图片宽高参数无效')
  }

  const roster = await fetchHubRosterCached(ctx, options)
  const identityByHash = buildLocalIdentityMapByHash(db)
  const { maskLayout, rows, unmappedNames } = buildHubMaskAndRows(detail, width, height, roster, identityByHash)

  if (rows.length === 0) {
    if (input.expectedRevision && unmappedNames.length === 0) {
      const previous = loadStoredHubPageRecord(db, unitId, input.pageId)
      const currentRows = detail.rows.filter(r => r.runId === detail.runs.at(-1)?.runId)
      if (previous?.status === 'active' && previous.schoolUid === ctx.schoolUid &&
          currentRows.every(r => r.matchStatus !== 'ready') &&
          currentRows.some(r => r.matchStatus === 'voided' || r.matchStatus === 'local_only')) {
        if(previous.pendingRevokeUid){
          await revokeRemote(ctx,previous.pendingRevokeUid,'客户端更新了新版查验图',options)
          previous.pendingRevokeUid=undefined;persistHubPageRecord(db,unitId,previous,actor)
        }
        await revokeRemote(ctx, previous.remotePageUid, '本页有效记录已由经办人全部作废或仅本地留档', options)
        persistHubPageRecord(db, unitId, { ...previous, status: 'revoked', contentRevision,
          syncedAt: new Date((options.now ?? Date.now)()).toISOString() }, actor)
        return { pageId: input.pageId, pageNo: detail.page.pageNo, action: 'updated',
          remotePageUid: null, uploadedImage: false, mappedRowCount: 0, unmappedNames: [],
          message: '已自动更新：本页不再公开' }
      }
    }
    return {
      pageId: input.pageId,
      pageNo: detail.page.pageNo,
      action: 'skipped',
      remotePageUid: null,
      uploadedImage: false,
      mappedRowCount: 0,
      unmappedNames,
      message:
        unmappedNames.length > 0
          ? `本页无已映射到服务中台花名册的就绪教师（未映射：${unmappedNames.slice(0, 4).join('、')}）`
          : '本页无已就绪的教师行，已跳过推送'
    }
  }

  const jpegBytes = decodeJpegBase64(input.jpegBase64)
  const cloudSha256 = createHash('sha256').update(jpegBytes).digest('hex')
  const titleBase = detail.layoutMeta?.document?.title || batchMeta.title || batchMeta.batchId
  const pageYear = getArchivePageBusinessYear(db, unitId, input.pageId)
  const title = sanitizeSummary(pageYear !== undefined ? '归属' + pageYear + '年 · ' + titleBase :
    titleBase.includes(String(batchMeta.archiveYear)) ? titleBase : `${batchMeta.archiveYear}年 ${titleBase}`
  ) || `${batchMeta.archiveYear}年工资变动花名册`
  const effectiveDate = normalizeEffectiveDateForHub(extractPageEffectiveMonth(detail), pageYear ?? batchMeta.archiveYear)

  const prevRecord = loadStoredHubPageRecord(db, unitId, input.pageId)
  if (detail.page.batchId !== input.batchId) throw new Error('档案页与批次不一致，请刷新')
  if (prevRecord && (prevRecord.status === 'active' || prevRecord.pendingRevokeUid) &&
      prevRecord.schoolUid !== ctx.schoolUid) throw new Error('中台学校已变更，请先核对原学校的发布记录')

  async function finishReplacement(record: StoredHubPageRecord) {
    if (!record.pendingRevokeUid) return
    try {
      await revokeRemote(ctx, record.pendingRevokeUid, '客户端更新了新版查验图', options)
    } catch {
      throw new Error('新版已登记，但旧页撤回未完成，旧图可能仍可见。请重试更新发布或撤回本批次')
    }
    record.pendingRevokeUid = undefined
    persistHubPageRecord(db, unitId, record, actor)
  }
  if (prevRecord) await finishReplacement(prevRecord)
  async function rememberReplacement(remotePageUid: string, objectKey: string) {
    const record: StoredHubPageRecord = {
      batchId: input.batchId, pageId: input.pageId, schoolUid: ctx.schoolUid, remotePageUid,
      cloudSha256, objectKey, status: 'active', syncedAt: new Date((options.now ?? Date.now)()).toISOString(),
      contentRevision: unmappedNames.length ? undefined : contentRevision,
      pendingRevokeUid: prevRecord?.status === 'active' && prevRecord.remotePageUid !== remotePageUid
        ? prevRecord.remotePageUid : undefined
    }
    // 先持久化两页的关联，断网或重启后仍能定位待撤回的旧页。
    persistHubPageRecord(db, unitId, record, actor)
    await finishReplacement(record)
  }
  // 场景 A：本页已推送过且图片内容未变 -> 直接 PATCH 零重传更新行坐标、标题与人员绑定
  if (
    prevRecord &&
    prevRecord.status === 'active' &&
    prevRecord.schoolUid === ctx.schoolUid &&
    prevRecord.cloudSha256 === cloudSha256
  ) {
    try {
      await callHubApi<{ page: { pageUid: string } }>(
        {
          baseUrl: ctx.baseUrl,
          instanceUid: ctx.instanceUid,
          token: ctx.userToken,
          method: 'PATCH',
          path: `/schools/${encodeURIComponent(ctx.schoolUid)}/archive-images/pages/${encodeURIComponent(prevRecord.remotePageUid)}`,
          body: {
            title,
            effectiveDate,
            reviewed: true,
            maskLayout,
            rows
          }
        },
        options
      )
      persistHubPageRecord(
        db,
        unitId,
        { ...prevRecord, contentRevision: unmappedNames.length ? undefined : contentRevision, syncedAt: new Date((options.now ?? Date.now)()).toISOString() },
        actor
      )
      return {
        pageId: input.pageId,
        pageNo: detail.page.pageNo,
        action: 'updated',
        remotePageUid: prevRecord.remotePageUid,
        uploadedImage: false,
        mappedRowCount: rows.length,
        unmappedNames,
        message: `已零重传更新第 ${detail.page.pageNo} 页（${rows.length} 人）`
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      // 若远端已被撤回/删除，自动降级走重新登记
      if (!/not_found|revoked|已撤回|404/i.test(msg)) {
        throw err
      }
    }
  }

  // 场景 B：首次推送或图片有变动 -> 申请预签名 PUT 地址 -> 传 R2 -> 登记页面
  const grant = await callHubApi<{
    alreadyExists: boolean
    objectKey: string
    existingPageUid: string | null
    upload: { method: 'PUT'; url: string; headers: Record<string, string>; expiresAt: number } | null
  }>(
    {
      baseUrl: ctx.baseUrl,
      instanceUid: ctx.instanceUid,
      token: ctx.userToken,
      method: 'POST',
      path: `/schools/${encodeURIComponent(ctx.schoolUid)}/archive-images/upload-url`,
      body: {
        cloudSha256,
        contentLength: jpegBytes.length,
        contentType: 'image/jpeg'
      }
    },
    options
  )

  let uploadedImage = false
  if (!grant.alreadyExists && grant.upload) {
    let putRes: Response
    try {
      putRes = await fetchFn(grant.upload.url, {
        method: 'PUT',
        headers: grant.upload.headers,
        body: new Uint8Array(jpegBytes),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
      })
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      throw new Error(`上传压缩图到 Cloudflare R2 失败（请检查网络能否访问 R2）：${msg}`)
    }
    if (!putRes.ok) {
      throw new Error(`上传压缩图到 Cloudflare R2 被拒绝（HTTP ${putRes.status}）`)
    }
    uploadedImage = true
  }

  // 若远端已有同哈希活动页（例如换机或重复发布），直接 PATCH 它避免重复两条
  if (grant.alreadyExists && grant.existingPageUid) {
    await callHubApi<{ page: { pageUid: string } }>(
      {
        baseUrl: ctx.baseUrl,
        instanceUid: ctx.instanceUid,
        token: ctx.userToken,
        method: 'PATCH',
        path: `/schools/${encodeURIComponent(ctx.schoolUid)}/archive-images/pages/${encodeURIComponent(grant.existingPageUid)}`,
        body: {
          title,
          effectiveDate,
          reviewed: true,
          maskLayout,
          rows
        }
      },
      options
    )
    await rememberReplacement(grant.existingPageUid, grant.objectKey)
    return {
      pageId: input.pageId,
      pageNo: detail.page.pageNo,
      action: 'updated',
      remotePageUid: grant.existingPageUid,
      uploadedImage: false,
      mappedRowCount: rows.length,
      unmappedNames,
      message: `云端已有同图，已直接更新第 ${detail.page.pageNo} 页（${rows.length} 人）`
    }
  }

  const registered = await callHubApi<{ page: { pageUid: string; objectKey: string } }>(
    {
      baseUrl: ctx.baseUrl,
      instanceUid: ctx.instanceUid,
      token: ctx.userToken,
      method: 'POST',
      path: `/schools/${encodeURIComponent(ctx.schoolUid)}/archive-images/pages`,
      idempotencyKey: `apg-${input.pageId}-${cloudSha256.slice(0, 16)}`,
      body: {
        pageKind: 'collective',
        title,
        docNumber: '',
        effectiveDate,
        pageNo: detail.page.pageNo,
        localRefNo: sanitizeSummary(input.batchId).slice(0, 90),
        originalSha256: detail.page.sha256,
        cloudSha256,
        byteSize: jpegBytes.length,
        width,
        height,
        reviewed: true,
        maskLayout,
        rows
      }
    },
    options
  )

  await rememberReplacement(registered.page.pageUid, registered.page.objectKey ?? grant.objectKey)

  return {
    pageId: input.pageId,
    pageNo: detail.page.pageNo,
    action: 'created',
    remotePageUid: registered.page.pageUid,
    uploadedImage,
    mappedRowCount: rows.length,
    unmappedNames,
    message: `已发布第 ${detail.page.pageNo} 页到服务中台（${rows.length} 人）`
  }
}

/** 撤回指定批次已推送到服务中台的全部档案查验页（中台同步清理无引用 R2 孤儿图）。 */
export async function recallArchiveBatchFromHub(
  db: Database,
  unitId: string,
  batchId: string,
  actor: string,
  reason = '经办人在桌面端撤回批次发布',
  options: ArchiveHubRuntimeOptions = {}
): Promise<ArchiveHubRecallBatchResult> {
  return withBatchLock(db, unitId, batchId, () => recallArchiveBatchFromHubLocked(db, unitId, batchId, actor, reason, options))
}

async function recallArchiveBatchFromHubLocked(
  db: Database,
  unitId: string,
  batchId: string,
  actor: string,
  reason = '经办人在桌面端撤回批次发布',
  options: ArchiveHubRuntimeOptions = {}
): Promise<ArchiveHubRecallBatchResult> {
  const ctx = await requireLoggedInHubContext(options)
  const pages = db
    .prepare<[string, string], { page_id: string }>(
      'SELECT page_id FROM archive_pages WHERE unit_id = ? AND batch_id = ? ORDER BY page_no ASC'
    )
    .all(unitId, batchId)

  let revokedCount = 0
  let failedCount = 0
  const errors: string[] = []

  for (const p of pages) {
    const rec = loadStoredHubPageRecord(db, unitId, p.page_id)
    if (!rec || (!rec.pendingRevokeUid && rec.status !== 'active')) continue
    if (rec.schoolUid !== ctx.schoolUid) {
      failedCount++
      errors.push('中台学校不一致，未撤回其他学校的图片')
      continue
    }
    const targets = new Set([rec.pendingRevokeUid, rec.status === 'active' ? rec.remotePageUid : undefined])
    for (const uid of targets) {
      if (!uid) continue
      try {
        const cause = uid === rec.pendingRevokeUid ? '客户端更新了新版查验图' : sanitizeSummary(reason) || '经办人撤回批次发布'
        await revokeRemote(ctx, uid, cause, options)
      } catch (error) {
        failedCount++
        errors.push(`${uid}: ${error instanceof Error ? error.message : String(error)}`)
        continue
      }
      if (uid === rec.pendingRevokeUid) rec.pendingRevokeUid = undefined
      if (uid === rec.remotePageUid) rec.status = 'revoked'
      rec.syncedAt = new Date((options.now ?? Date.now)()).toISOString()
      persistHubPageRecord(db, unitId, rec, actor)
      revokedCount++
    }
  }

  return { batchId, revokedCount, failedCount, errors }
}
