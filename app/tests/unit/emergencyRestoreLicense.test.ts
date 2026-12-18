import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: {}, safeStorage: { isEncryptionAvailable: () => true,
  decryptString: () => JSON.stringify({ valid: true, source: 'online', product_key: 'payroll', license_key: 'TEST', device_id: 'test-device',
    cachedAt: new Date().toISOString(), expires_at: '2099-12-31', customer_code: 'TEST', customer_name: '虚构学校' }) } }))
vi.mock('../../src/main/config/paths', () => ({ getDataPath: (...parts: string[]) => parts.join('/') }))
vi.mock('../../src/main/services/unitSettings', () => ({ readUnitSettings: () => { throw new Error('不应打开损坏的当前库') } }))
vi.mock('../../src/main/services/hardwareFingerprint', () => ({ getHardwareIdentity: async () => ({ deviceId: 'test-device', hardware: 'fictional' }) }))
vi.mock('node:fs', () => ({ default: {
  existsSync: (path: string) => !path.endsWith('offline_license.lic'),
  readFileSync: (path: string) => JSON.stringify(path.endsWith('license_config.json')
    ? { license_key: 'b64:' + Buffer.from('TEST').toString('base64') }
    : { format: 'payroll.license-cache', version: 1, protected: Buffer.from('authenticated-test-cache').toString('base64') })
} }))

import { getEmergencyRestoreLicenseStatus } from '../../src/main/services/licenseService'

describe('R-GZ-20261013-37 应急恢复单位核对', () => {
  it('使用候选单位核对授权，不依赖当前库', async () => {
    expect(await getEmergencyRestoreLicenseStatus({ unitImportCode: 'TEST', unitFullName: '虚构学校' })).toMatchObject({ valid: true })
  })
  it('其他单位的备份仍被拒绝', async () => {
    expect(await getEmergencyRestoreLicenseStatus({ unitImportCode: 'OTHER', unitFullName: '其他学校' })).toMatchObject({ valid: false, reason: 'unit_mismatch' })
  })
})
