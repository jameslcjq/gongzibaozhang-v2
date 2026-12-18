import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { generateKeyPairSync, sign } from 'node:crypto'
const state = vi.hoisted(() => ({ root: '', device: 'device-a', available: true, secrets: new Map<string, string>() }))
vi.mock('electron', () => ({ app: { isPackaged: true, getPath: () => state.root }, safeStorage: {
  isEncryptionAvailable: () => state.available,
  encryptString: (value: string) => { const token = 'protected-' + state.secrets.size; state.secrets.set(token, value); return Buffer.from(token) },
  decryptString: (value: Buffer) => { const decoded = state.secrets.get(value.toString()); if (!decoded) throw new Error('authentication failed'); return decoded }
} }))
vi.mock('../../src/main/config/paths', () => ({ getDataPath: (...parts: string[]) => join(state.root, ...parts) }))
vi.mock('../../src/main/services/hardwareFingerprint', () => ({ getHardwareIdentity: async () => ({ deviceId: state.device, hardware: 'fictional' }) }))
vi.mock('../../src/main/services/unitSettings', () => ({ readUnitSettings: async () => ({ unitImportCode: 'TEST', unitFullName: '虚构学校' }) }))
import { getCachedLicenseStatus, getEmergencyRestoreLicenseStatus } from '../../src/main/services/licenseService'
const valid = () => ({ valid: true, source: 'online', product_key: 'payroll', license_key: 'TEST-KEY', device_id: 'device-a',
  customer_code: 'TEST', customer_name: '虚构学校', expires_at: '2099-12-31', cachedAt: new Date().toISOString() })
function save(value: object, protectedCache = true) {
  const token = 'cache-' + state.secrets.size
  state.secrets.set(token, JSON.stringify(value))
  writeFileSync(join(state.root, 'license', 'license_cache.json'), JSON.stringify(protectedCache
    ? { format: 'payroll.license-cache', version: 1, protected: Buffer.from(token).toString('base64') } : value))
}
beforeEach(() => {
  state.root = mkdtempSync(join(tmpdir(), 'license-trust-')); state.device = 'device-a'; state.available = true; state.secrets.clear()
  mkdirSync(join(state.root, 'license'))
  writeFileSync(join(state.root, 'license', 'license_config.json'), JSON.stringify({ license_key: 'b64:' + Buffer.from('TEST-KEY').toString('base64') }))
})
afterEach(() => { vi.unstubAllEnvs(); rmSync(state.root, { recursive: true, force: true }) })
describe('R-GZ-20261014-23/24 实际授权缓存边界', () => {
  it('拒绝伪造的明文有效标记', async () => { save(valid(), false); expect((await getCachedLicenseStatus()).valid).toBe(false) })
  it('受保护的本机近期结果可用，并供应急恢复核对单位', async () => {
    save(valid()); expect((await getCachedLicenseStatus()).valid).toBe(true)
    expect((await getEmergencyRestoreLicenseStatus({ unitImportCode: 'OTHER', unitFullName: '其他学校' })).reason).toBe('unit_mismatch')
  })
  it.each(['device', 'product', 'key', 'stale', 'offline-cache', 'unavailable', 'tampered'])('拒绝 %s 缓存', async condition => {
    const value = valid()
    if (condition === 'device') state.device = 'device-b'
    if (condition === 'product') value.product_key = 'other'
    if (condition === 'key') value.license_key = 'OTHER'
    if (condition === 'stale') value.cachedAt = '2020-01-01T00:00:00Z'
    if (condition === 'offline-cache') value.source = 'offline'
    if (condition === 'unavailable') state.available = false
    save(value)
    if (condition === 'tampered') writeFileSync(join(state.root, 'license', 'license_cache.json'), JSON.stringify({ format: 'payroll.license-cache', version: 1, protected: Buffer.from('forged').toString('base64') }))
    expect((await getCachedLicenseStatus()).valid).toBe(false)
  })
  it('旧无效离线文件不遮挡可信在线续期', async () => {
    save(valid()); writeFileSync(join(state.root, 'license', 'offline_license.lic'), '{}')
    expect((await getCachedLicenseStatus()).valid).toBe(true)
    expect((await getEmergencyRestoreLicenseStatus({ unitImportCode: 'TEST', unitFullName: '虚构学校' })).valid).toBe(true)
  })
  it('有效签名离线文件可独立使用，但不能覆盖服务器明确停用', async () => {
    const keys = generateKeyPairSync('rsa', { modulusLength: 2048 })
    vi.stubEnv('PAYROLL_LICENSE_PUBLIC_KEY', keys.publicKey.export({ type: 'spki', format: 'pem' }).toString())
    const payload = { product_key: 'payroll', license_key: 'TEST-KEY', expires_at: '2099-12-31', device_ids: ['device-a'], customer_code: 'TEST', customer_name: '虚构学校' }
    const canonical = JSON.stringify(Object.fromEntries(Object.entries(payload).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)))
    const signature = sign('sha256', Buffer.from(canonical), keys.privateKey).toString('base64')
    writeFileSync(join(state.root, 'license', 'offline_license.lic'), JSON.stringify({ format: 'yunbg.offline-license', version: 1, payload, signature }))
    expect(await getCachedLicenseStatus()).toMatchObject({ valid: true, source: 'offline' })
    save({ ...valid(), valid: false, reason: 'disabled' })
    expect(await getCachedLicenseStatus()).toMatchObject({ valid: false, reason: 'disabled' })
    save({ ...valid(), cachedAt: '2020-01-01T00:00:00Z' })
    expect(await getCachedLicenseStatus()).toMatchObject({ valid: true, source: 'offline' })
  })
})
