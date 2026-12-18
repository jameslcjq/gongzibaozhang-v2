import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
const state = vi.hoisted(() => ({ isPackaged: false as boolean | undefined, appAvailable: true, requireFailure: false, calls: 0 }))
vi.mock('node:module', () => ({
  createRequire: () => (name: string) => {
    state.calls += 1
    if (state.requireFailure) throw new Error('Synthetic require failure')
    if (!state.appAvailable) return {}
    if (name !== 'electron') throw new Error('Unexpected module')
    return { app: { get isPackaged() { return state.isPackaged } } }
  }
}))
import { assertDevelopmentExternalAction, assertDevelopmentIpc, isIsolatedDevelopment } from '../../src/main/config/developmentIsolation'

describe('R-GZ-DEV-20261018 main-process backend guards', () => {
  beforeEach(() => {
    state.isPackaged = false
    state.appAvailable = true
    state.requireFailure = false
    state.calls = 0
    vi.stubGlobal('process', { ...process, type: 'browser' })
  })
  afterEach(() => vi.unstubAllGlobals())
  it.each([
    'sync:run', 'sync:get-status', 'sync:create-initial-package', 'sync:download',
    'integration:exec-in-all-frames', 'history-salary:resync-period',
    'app:open-path', 'print:current-view'
  ])('rejects %s in the backend without resolving a data path', channel => {
    expect(isIsolatedDevelopment()).toBe(true)
    expect(() => assertDevelopmentIpc(channel)).toThrow('已禁用')
  })
  it('does not load Electron in ordinary Node or parsing workers', () => {
    vi.stubGlobal('process', { ...process, type: undefined })
    expect(isIsolatedDevelopment()).toBe(false)
    expect(state.calls).toBe(0)
  })
  it('fails closed if actual main-process Electron app is unavailable', () => {
    state.appAvailable = false
    expect(() => isIsolatedDevelopment()).toThrow('打包状态')
    state.appAvailable = true
    state.requireFailure = true
    expect(() => isIsolatedDevelopment()).toThrow('Synthetic require failure')
  })
  it('blocks direct service gateways independently of renderer controls', () => {
    expect(() => assertDevelopmentExternalAction('自动同步')).toThrow('已禁用')
    expect(() => assertDevelopmentExternalAction('手机远程收发')).toThrow('已禁用')
    expect(() => assertDevelopmentExternalAction('Excel 外部进程')).toThrow('已禁用')
  })
  it('preserves packaged behavior and fails closed on unknown main-process state', () => {
    state.isPackaged = true
    expect(isIsolatedDevelopment()).toBe(false)
    expect(() => assertDevelopmentExternalAction('sync')).not.toThrow()
    state.isPackaged = undefined
    expect(() => isIsolatedDevelopment()).toThrow('打包状态')
  })
})
