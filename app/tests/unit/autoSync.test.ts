import { describe, expect, it, vi } from 'vitest'

vi.mock('../../src/main/db/connection', () => ({ get: vi.fn(), getDatabase: vi.fn(), run: vi.fn() }))
vi.mock('../../src/main/services/mainLog', () => ({ appendMainLog: vi.fn() }))
vi.mock('../../src/main/services/sync/syncIdentity', () => ({ getUnifiedSyncStatus: vi.fn() }))
vi.mock('../../src/main/services/sync/syncEngine', () => ({ runUnifiedSync: vi.fn() }))

import { decideAutoSync, mergeAutoSyncSettings, normalizeSettings } from '../../src/main/services/sync/autoSync'
import { currentSyncBusyLabels, markSyncBusy, withSyncBusy } from '../../src/main/services/sync/syncBusy'

const MINUTE = 60_000
const base = {
  settings: { enabled: true, intervalMinutes: 20 },
  paired: true,
  baselineStatus: 'complete',
  mediaAvailable: true,
  mediaWasAvailable: true,
  busy: false,
  now: 100 * MINUTE,
  lastAttemptAt: 90 * MINUTE,
  reason: 'tick' as const
}

describe('自动同步调度', () => {
  it('启动时立即同步一次，之后等满间隔', () => {
    expect(decideAutoSync({ ...base, reason: 'startup' })).toBe('run')
    expect(decideAutoSync(base)).toBe('wait')
    expect(decideAutoSync({ ...base, now: 110 * MINUTE })).toBe('run')
  })

  it('首次同步没完成、没配对、关闭时都不自动跑', () => {
    expect(decideAutoSync({ ...base, reason: 'startup', paired: false })).toBe('skip-not-ready')
    for (const baselineStatus of ['not-paired', 'ready-to-export', 'awaiting-baseline', 'importing', 'failed']) {
      expect(decideAutoSync({ ...base, reason: 'startup', baselineStatus })).toBe('skip-not-ready')
    }
    expect(decideAutoSync({ ...base, reason: 'startup', baselineStatus: 'exported' })).toBe('run')
    expect(decideAutoSync({ ...base, reason: 'startup', settings: { enabled: false, intervalMinutes: 20 } })).toBe('skip-disabled')
  })

  it('恢复过旧备份后停止自动同步，等待人工重建首次同步', () => {
    expect(decideAutoSync({ ...base, reason: 'startup', restoreRebuildRequired: true }))
      .toBe('skip-restore-rebuild')
  })

  it('共享文件夹不可用时跳过，恢复后不等间隔立即同步', () => {
    expect(decideAutoSync({ ...base, now: 200 * MINUTE, mediaAvailable: false })).toBe('skip-media')
    expect(decideAutoSync({ ...base, mediaWasAvailable: false })).toBe('run')
  })

  it('正在月结/生成/导入时跳过本轮', () => {
    expect(decideAutoSync({ ...base, reason: 'startup', busy: true })).toBe('skip-busy')
    // 不到时间时报 wait 而不是 busy，不会无谓地记"跳过待重试"
    expect(decideAutoSync({ ...base, busy: true })).toBe('wait')
  })

  it('设置规整：默认开启 20 分钟，间隔限制在 5–240', () => {
    expect(normalizeSettings({})).toEqual({ enabled: true, intervalMinutes: 20 })
    expect(normalizeSettings({ enabled: false, intervalMinutes: 1 })).toEqual({ enabled: false, intervalMinutes: 5 })
    expect(normalizeSettings({ intervalMinutes: 9999 }).intervalMinutes).toBe(240)
    expect(normalizeSettings({ intervalMinutes: Number.NaN }).intervalMinutes).toBe(20)
  })

  it('局部修改开关或间隔时保留未提供的设置', () => {
    expect(mergeAutoSyncSettings(
      { enabled: true, intervalMinutes: 60 },
      { enabled: false, intervalMinutes: undefined }
    )).toEqual({ enabled: false, intervalMinutes: 60 })
    expect(mergeAutoSyncSettings(
      { enabled: false, intervalMinutes: 60 },
      { intervalMinutes: 30 }
    )).toEqual({ enabled: false, intervalMinutes: 30 })
  })

  it('忙碌标记在操作结束（含抛错）后释放', async () => {
    const release = markSyncBusy('导入')
    expect(currentSyncBusyLabels()).toEqual(['导入'])
    release()
    await expect(withSyncBusy('月结', async () => {
      expect(currentSyncBusyLabels()).toEqual(['月结'])
      throw new Error('x')
    })).rejects.toThrow('x')
    expect(currentSyncBusyLabels()).toEqual([])
  })
})
