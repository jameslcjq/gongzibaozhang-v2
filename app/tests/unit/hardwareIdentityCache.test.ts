import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fixture from '../fixtures/hardware-identity-fictional.json'

const state = vi.hoisted(() => ({ probe: vi.fn(), now: 1_000_000 }))
vi.mock('node:child_process', async () => {
  const { promisify } = await import('node:util')
  const execFile = Object.assign(vi.fn(), { [promisify.custom]: state.probe })
  return { execFile }
})
const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
beforeEach(() => {
  vi.resetModules(); state.probe.mockReset(); state.now = 1_000_000
  state.probe.mockResolvedValue({ stdout: JSON.stringify(fixture) })
  Object.defineProperty(process, 'platform', { ...platform, value: 'win32' })
  vi.stubEnv('NODE_ENV', 'production')
  vi.spyOn(Date, 'now').mockImplementation(() => state.now)
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  Object.defineProperty(process, 'platform', platform)
  vi.restoreAllMocks(); vi.unstubAllEnvs()
})

describe('R-INVOICE-PERF-20261021 硬件探测复用不替代授权校验', () => {
  it('连续调用只探测一次，返回值修改不污染后续设备身份', async () => {
    const { getHardwareIdentity } = await import('../../src/main/services/hardwareFingerprint')
    const first = await getHardwareIdentity()
    const expected = structuredClone(first)
    first.deviceId = 'tampered'; first.deviceAliases?.push('tampered')
    expect(await getHardwareIdentity()).toEqual(expected)
    expect(state.probe).toHaveBeenCalledTimes(1)
  })
  it('并发接口只启动一次硬件探测', async () => {
    const { getHardwareIdentity } = await import('../../src/main/services/hardwareFingerprint')
    const results = await Promise.all(Array.from({ length: 8 }, () => getHardwareIdentity()))
    expect(state.probe).toHaveBeenCalledTimes(1)
    expect(results.every(result => result.deviceId === results[0].deviceId)).toBe(true)
    expect(results[0]).not.toBe(results[1])
  })
  it('五分钟内复用，到期重新读取硬件而非返回过期结果', async () => {
    const { getHardwareIdentity } = await import('../../src/main/services/hardwareFingerprint')
    const first = await getHardwareIdentity()
    state.now += 299_999
    expect(await getHardwareIdentity()).toEqual(first)
    expect(state.probe).toHaveBeenCalledTimes(1)
    state.now += 1
    state.probe.mockResolvedValue({ stdout: JSON.stringify({ ...fixture, csProduct: { ...fixture.csProduct, IdentifyingNumber: 'FICTIONAL-ASSET-02' } }) })
    expect((await getHardwareIdentity()).deviceId).not.toBe(first.deviceId)
    expect(state.probe).toHaveBeenCalledTimes(2)
  })
  it('失败后的降级身份不缓存，下次调用重新探测', async () => {
    const { getHardwareIdentity } = await import('../../src/main/services/hardwareFingerprint')
    state.probe.mockRejectedValueOnce(new Error('simulated CIM failure'))
    const fallback = await getHardwareIdentity()
    const recovered = await getHardwareIdentity()
    expect(recovered.deviceId).not.toBe(fallback.deviceId)
    expect(await getHardwareIdentity()).toEqual(recovered)
    expect(state.probe).toHaveBeenCalledTimes(2)
  })
  it('无有效硬件候选也不能缓存降级结果', async () => {
    const { getHardwareIdentity } = await import('../../src/main/services/hardwareFingerprint')
    state.probe.mockResolvedValueOnce({ stdout: '{}' })
    await getHardwareIdentity(); await getHardwareIdentity()
    expect(state.probe).toHaveBeenCalledTimes(2)
  })
  it('时间回拨使缓存失效', async () => {
    const { getHardwareIdentity } = await import('../../src/main/services/hardwareFingerprint')
    await getHardwareIdentity(); state.now -= 1000; await getHardwareIdentity()
    expect(state.probe).toHaveBeenCalledTimes(2)
  })
})
