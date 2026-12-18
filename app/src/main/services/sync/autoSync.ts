import { isIsolatedDevelopment } from '../../config/developmentIsolation'
import { existsSync } from 'node:fs'
import type { BrowserWindow } from 'electron'
import { get, getDatabase, run } from '../../db/connection'
import { appendMainLog } from '../mainLog'
import { getUnifiedSyncStatus } from './syncIdentity'
import { runUnifiedSync } from './syncEngine'
import { busySize, currentSyncBusyLabels } from './syncBusy'
import type { UnifiedSyncAutoResult, UnifiedSyncAutoSettings } from '../../../shared/types'

/**
 * 自动同步：两台通过共享文件夹摆渡时，打开程序静默同步一次，之后每隔 N 分钟（默认 20）同步一次；
 * 共享文件夹从不可用变为可用时（网络恢复）也立刻同步一次。
 *
 * - 只在已配对、首次同步包已交换完成后自动跑；没完成的照旧手动。
 * - 静默：没有变化不打扰；收到数据、冲突、同步包校验失败、版本不一致、出错时才通知界面。
 * - 正在生成报表、月结、导入时跳过本轮，一分钟后再试，避免数据在操作中途被改。
 * - 冲突永远不自动处理。
 * - 设置存在 app_settings 的 `unified-sync.auto` 键：不在同步白名单里，每台机器各自一份。
 */

const SETTINGS_KEY = 'unified-sync.auto'
const STARTUP_DELAY_MS = 10_000
const TICK_MS = 60_000
export const DEFAULT_AUTO_SYNC_SETTINGS: UnifiedSyncAutoSettings = { enabled: true, intervalMinutes: 20 }

// ---------------------------------------------------------------------------
// 设置
// ---------------------------------------------------------------------------
export async function readAutoSyncSettings(): Promise<UnifiedSyncAutoSettings> {
  const database = await getDatabase()
  const row = await get<{ value: string | null }>(database, 'SELECT value FROM app_settings WHERE key = ?', [SETTINGS_KEY])
  if (!row?.value) return { ...DEFAULT_AUTO_SYNC_SETTINGS }
  try {
    return normalizeSettings(JSON.parse(row.value) as Partial<UnifiedSyncAutoSettings>)
  } catch {
    return { ...DEFAULT_AUTO_SYNC_SETTINGS }
  }
}

export async function writeAutoSyncSettings(input: Partial<UnifiedSyncAutoSettings>): Promise<UnifiedSyncAutoSettings> {
  const next = mergeAutoSyncSettings(await readAutoSyncSettings(), input)
  const database = await getDatabase()
  await run(
    database,
    `INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`,
    [SETTINGS_KEY, JSON.stringify(next)]
  )
  return next
}

export function mergeAutoSyncSettings(
  current: UnifiedSyncAutoSettings,
  input: Partial<UnifiedSyncAutoSettings>
): UnifiedSyncAutoSettings {
  return normalizeSettings({
    enabled: input.enabled === undefined ? current.enabled : input.enabled,
    intervalMinutes: input.intervalMinutes === undefined
      ? current.intervalMinutes
      : input.intervalMinutes
  })
}

export function normalizeSettings(input: Partial<UnifiedSyncAutoSettings>): UnifiedSyncAutoSettings {
  const minutes = Math.round(Number(input.intervalMinutes))
  return {
    enabled: input.enabled === undefined ? DEFAULT_AUTO_SYNC_SETTINGS.enabled : Boolean(input.enabled),
    intervalMinutes: Number.isFinite(minutes) ? Math.min(240, Math.max(5, minutes)) : DEFAULT_AUTO_SYNC_SETTINGS.intervalMinutes
  }
}

// ---------------------------------------------------------------------------
// 调度
// ---------------------------------------------------------------------------
export type AutoSyncDecision = 'run' | 'skip-disabled' | 'skip-restore-rebuild' | 'skip-not-ready' | 'skip-media' | 'skip-busy' | 'wait'

/** 纯判断：到没到该同步的时候、能不能跑。单测用。 */
export function decideAutoSync(input: {
  settings: UnifiedSyncAutoSettings
  restoreRebuildRequired?: boolean
  paired: boolean
  baselineStatus: string
  mediaAvailable: boolean
  mediaWasAvailable: boolean
  busy: boolean
  now: number
  lastAttemptAt: number | null
  reason: 'startup' | 'tick'
}): AutoSyncDecision {
  if (!input.settings.enabled) return 'skip-disabled'
  if (input.restoreRebuildRequired) return 'skip-restore-rebuild'
  if (!input.paired || !['complete', 'exported'].includes(input.baselineStatus)) return 'skip-not-ready'
  if (!input.mediaAvailable) return 'skip-media'
  const due =
    input.reason === 'startup' ||
    !input.mediaWasAvailable ||
    input.lastAttemptAt === null ||
    input.now - input.lastAttemptAt >= input.settings.intervalMinutes * 60_000
  if (!due) return 'wait'
  if (input.busy) return 'skip-busy'
  return 'run'
}

let started = false
let lastAttemptAt: number | null = null
let mediaWasAvailable = true
let pendingBusyRetry = false
let lastNotifiedError = ''

export function startAutoSync(getWindow: () => BrowserWindow | null): void {
  if (isIsolatedDevelopment()) return
  if (started) return
  started = true
  setTimeout(() => void tick(getWindow, 'startup'), STARTUP_DELAY_MS)
  setInterval(() => void tick(getWindow, 'tick'), TICK_MS)
}

async function tick(getWindow: () => BrowserWindow | null, reason: 'startup' | 'tick'): Promise<void> {
  try {
    const database = await getDatabase()
    const [settings, status] = await Promise.all([readAutoSyncSettings(), getUnifiedSyncStatus(database)])
    const mediaAvailable = Boolean(status.mediaPath && existsSync(status.mediaPath))
    const decision = decideAutoSync({
      settings,
      restoreRebuildRequired: status.restoreRebuildRequired,
      paired: status.paired,
      baselineStatus: status.baselineStatus,
      mediaAvailable,
      mediaWasAvailable,
      busy: busySize() > 0,
      now: Date.now(),
      // 上一轮因为忙跳过的，下一分钟就补上，不再等满一个间隔。
      lastAttemptAt: pendingBusyRetry ? null : lastAttemptAt,
      reason
    })
    const wasAvailable = mediaWasAvailable
    mediaWasAvailable = mediaAvailable
    if (decision === 'skip-busy') {
      pendingBusyRetry = true
      appendMainLog('info', 'auto-sync', `正在${currentSyncBusyLabels().join('、')}，本轮自动同步跳过，稍后重试`)
      return
    }
    if (decision === 'skip-media' && wasAvailable) {
      appendMainLog('warn', 'auto-sync', `共享文件夹暂时不可用：${status.mediaPath ?? '未设置'}，恢复后自动同步`)
    }
    if (decision !== 'run') return
    // R-GZ-20261014-26：后台不经过 IPC，进入同步写入服务前仍须复核商业授权。
    // 暂停不记作一次同步尝试，授权恢复后下一轮即可继续，媒体中的原包保持不动。
    const { getCachedLicenseStatus } = await import('../licenseService')
    const license = await getCachedLicenseStatus()
    if (!license.valid) throw new Error(`自动同步已暂停：${license.message || '授权无效'}；授权恢复后自动重试`)
    pendingBusyRetry = false
    lastAttemptAt = Date.now()
    const result = await runUnifiedSync(database)
    const notable =
      result.receivedChanges > 0 ||
      result.baselineChunksReceived > 0 ||
      result.conflicts > 0 ||
      result.failedPackages > 0 ||
      result.warnings.length > 0
    appendMainLog('info', 'auto-sync', `自动同步完成（${reason === 'startup' ? '启动' : '定时'}）：${result.message}`)
    lastNotifiedError = ''
    if (notable) {
      notify(getWindow, {
        ok: result.conflicts === 0 && result.failedPackages === 0,
        receivedChanges: result.receivedChanges,
        sentChanges: result.sentChanges,
        conflicts: result.conflicts,
        failedPackages: result.failedPackages,
        warnings: result.warnings.slice(0, 5),
        message: result.message
      })
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    appendMainLog('warn', 'auto-sync', `自动同步失败：${message}`)
    // 同一个错误每轮都弹会很烦：只在错误变化时提醒一次。
    if (message !== lastNotifiedError) {
      lastNotifiedError = message
      notify(getWindow, { ok: false, receivedChanges: 0, sentChanges: 0, conflicts: 0, failedPackages: 0, warnings: [], message: `自动同步失败：${message}` })
    }
  }
}

function notify(getWindow: () => BrowserWindow | null, result: UnifiedSyncAutoResult): void {
  const window = getWindow()
  if (window && !window.isDestroyed()) window.webContents.send('unified-sync:auto-result', result)
}
