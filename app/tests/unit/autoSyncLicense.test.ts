import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ valid: true, licenseError: null as Error | null }))
vi.mock('node:fs', () => ({ existsSync: () => true }))
vi.mock('../../src/main/db/connection', () => ({
  getDatabase: async () => ({}), get: async () => undefined, run: vi.fn()
}))
vi.mock('../../src/main/services/mainLog', () => ({ appendMainLog: vi.fn() }))
vi.mock('../../src/main/services/sync/syncIdentity', () => ({
  getUnifiedSyncStatus: async () => ({ paired: true, baselineStatus: 'complete', restoreRebuildRequired: false, mediaPath: 'synthetic-media' })
}))
vi.mock('../../src/main/services/licenseService', () => ({
  getCachedLicenseStatus: async () => {
    if (state.licenseError) throw state.licenseError
    return { valid: state.valid, message: state.valid ? '有效' : '授权已到期' }
  }
}))
vi.mock('../../src/main/services/sync/syncEngine', () => ({
  runUnifiedSync: vi.fn(async () => ({ receivedChanges: 0, baselineChunksReceived: 0, conflicts: 0, failedPackages: 0, warnings: [], message: '没有变化' }))
}))

beforeEach(() => {
  vi.resetModules()
  vi.clearAllMocks()
  vi.useFakeTimers()
  state.valid = true
  state.licenseError = null
})
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers() })

async function start() {
  const { startAutoSync } = await import('../../src/main/services/sync/autoSync')
  const { runUnifiedSync } = await import('../../src/main/services/sync/syncEngine')
  startAutoSync(() => null)
  await vi.advanceTimersByTimeAsync(10_000)
  return vi.mocked(runUnifiedSync)
}

it('R-GZ-20261014-26 自动同步在启动时授权失效则不进入写入服务，恢复后下轮继续', async () => {
  state.valid = false
  const sync = await start()
  expect(sync).not.toHaveBeenCalled()
  state.valid = true
  await vi.advanceTimersByTimeAsync(60_000)
  expect(sync).toHaveBeenCalledTimes(1)
})
it('R-GZ-20261014-26 上轮有效不能代替本轮授权，失效暂停且不消耗下一次同步机会', async () => {
  const sync = await start()
  expect(sync).toHaveBeenCalledTimes(1)
  state.valid = false
  await vi.advanceTimersByTimeAsync(21 * 60_000)
  expect(sync).toHaveBeenCalledTimes(1)
  state.valid = true
  await vi.advanceTimersByTimeAsync(60_000)
  expect(sync).toHaveBeenCalledTimes(2)
})
it('R-GZ-20261014-26 授权检查抛错也停止自动同步，不退回默认有效', async () => {
  state.licenseError = new Error('虚构授权校验错误')
  const sync = await start()
  expect(sync).not.toHaveBeenCalled()
  state.licenseError = null
  await vi.advanceTimersByTimeAsync(60_000)
  expect(sync).toHaveBeenCalledTimes(1)
})
