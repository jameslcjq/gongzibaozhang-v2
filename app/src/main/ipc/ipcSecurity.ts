import { assertDevelopmentIpc } from '../config/developmentIsolation'
import { ipcMain as electronIpcMain, type IpcMain, type IpcMainInvokeEvent } from 'electron'
import { writeAuditLog } from '../core/audit/auditLog'
import { assertPermission, type ModuleName, type PermissionId } from '../core/permissions/permissions'
import { assertTrustedIpcSender } from './ipcGuard'
import { getCachedLicenseStatus } from '../services/licenseService'
import { moduleFeatures } from '../../shared/moduleFeatures'
import { IPC_CHANNEL_POLICIES } from './ipcChannelPolicies'
import { withBusinessOperation } from '../services/businessOperationGate'
import { assertIpcInitialSyncReady } from '../services/sync/syncBusinessGuard'

export type IpcSensitiveLevel = 'public' | 'internal' | 'sensitive' | 'restricted'

export type IpcChannelPolicy = {
  module: ModuleName
  action: string
  permission?: PermissionId
  audit?: boolean
  sensitiveLevel?: IpcSensitiveLevel
  licenseFree?: boolean
}

export function getIpcChannelPolicy(channel: string): IpcChannelPolicy {
  const policy = Object.hasOwn(IPC_CHANNEL_POLICIES, channel) ? IPC_CHANNEL_POLICIES[channel] : undefined
  if (!policy) throw new Error('接口未配置权限策略：' + channel)
  return policy
}

async function canBootstrapUnitSettingsWithoutLicense(): Promise<boolean> {
  try {
    const { getUnitSettingsLockState, readUnitSettings } = await import('../services/unitSettings')
    const [lockState, current] = await Promise.all([getUnitSettingsLockState(), readUnitSettings()])
    return !lockState.locked && !String(current.unitFullName || '').trim()
  } catch {
    return false
  }
}

async function assertLicenseForPolicy(channel: string, policy: IpcChannelPolicy): Promise<void> {
  if (policy.licenseFree) return
  const status = await getCachedLicenseStatus()
  if (status.valid) return
  if (channel === 'unit-settings:set' && (await canBootstrapUnitSettingsWithoutLicense())) return
  throw new Error(status.message || '授权无效，请先完成授权校验')
}

export async function assertIpcSecurity(event: IpcMainInvokeEvent, channel: string): Promise<IpcChannelPolicy> {
  assertTrustedIpcSender(event)
  assertDevelopmentIpc(channel)
  const policy = getIpcChannelPolicy(channel)
  if (policy.module === 'payroll' && !moduleFeatures.payroll) throw new Error('工资模块已关闭')
  await assertLicenseForPolicy(channel, policy)
  if (policy.permission) assertPermission(policy.permission)
  await assertIpcInitialSyncReady(channel)
  return policy
}

export function createSecureIpcMain(base: Pick<IpcMain, 'handle'> = electronIpcMain): Pick<IpcMain, 'handle'> {
  return {
    handle(channel, listener) {
      getIpcChannelPolicy(channel)
      base.handle(channel, async (event, ...args) => {
        const policy = await assertIpcSecurity(event, channel)
        assertDevelopmentIpc(channel, args)
        if (policy.audit) writeAuditLog({ channel, module: policy.module, action: policy.action, args })
        try {
          const result = await withBusinessOperation(async () => listener(event, ...args))
          if (policy.audit) writeAuditLog({ channel, module: policy.module, action: policy.action, success: true })
          return result
        } catch (error) {
          writeAuditLog({ channel, module: policy.module, action: policy.action, success: false, error })
          throw error
        }
      })
    }
  }
}
