import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const state = vi.hoisted(() => ({ packaged: false, root: '', requests: 0 }))
vi.mock('electron', () => ({
  app: { get isPackaged() { return state.packaged }, getPath: () => state.root },
  safeStorage: { isEncryptionAvailable: () => false }
}))
vi.mock('node:module', () => ({ createRequire: () => (name: string) => {
  if (name !== 'electron') throw new Error('Unexpected module')
  return { app: { get isPackaged() { return state.packaged } } }
} }))
vi.mock('node:http', () => ({ default: { request: () => { state.requests += 1; throw new Error('Unexpected network') } } }))
vi.mock('node:https', () => ({ default: { request: () => { state.requests += 1; throw new Error('Unexpected network') } } }))
vi.mock('../../src/main/config/paths', () => ({ getDataPath: (...parts: string[]) => join(state.root, ...parts) }))
vi.mock('../../src/main/services/hardwareFingerprint', () => ({ getHardwareIdentity: async () => ({ deviceId: 'synthetic-device', hardware: 'synthetic' }) }))
vi.mock('../../src/main/services/unitSettings', () => ({ readUnitSettings: async () => ({ unitImportCode: 'TEST', unitFullName: 'Synthetic' }) }))
import { getCachedLicenseStatus, verifyLicense, claimTrialLicense } from '../../src/main/services/licenseService'

describe('R-GZ-DEV-20261018 preserves existing authorization scope', () => {
  beforeEach(() => {
    vi.stubGlobal('process', { ...process, type: 'browser' })
    state.packaged = false
    state.requests = 0
    state.root = mkdtempSync(join(tmpdir(), 'gzbz-dev-license-test-'))
  })
  afterEach(() => { vi.unstubAllGlobals(); rmSync(state.root, { recursive: true, force: true }) })
  it('retains exactly the existing unpackaged development entitlement without network', async () => {
    for (const status of [await getCachedLicenseStatus(), await verifyLicense()]) {
      expect(status).toMatchObject({ valid: true, license_key: 'DEV-PAYROLL', customer_code: 'DEV', plan: 'development', features: { development: true }, reason: 'development' })
    }
    expect(state.requests).toBe(0)
  })
  it('blocks new online trial requests before device data reaches a transport', async () => {
    expect(await claimTrialLicense('Synthetic', 'TEST')).toMatchObject({ valid: false, reason: 'network_error' })
    expect(state.requests).toBe(0)
  })
  it('never gives the existing development entitlement to packaged builds', async () => {
    state.packaged = true
    const status = await getCachedLicenseStatus()
    expect(status.valid).toBe(false)
    expect(status.license_key).not.toBe('DEV-PAYROLL')
    expect(status.reason).not.toBe('development')
    expect(state.requests).toBe(0)
  })
})
