import type { ComputedRef, Ref } from 'vue'
import { ElMessage } from 'element-plus'

export type IpcResponse<T> = {
  success: boolean
  data?: T
  error?: string
}

export type LicenseStatus = {
  valid: boolean
  source?: 'online' | 'offline' | 'cache'
  product_key?: string
  product_name?: string
  license_key?: string
  customer_name?: string
  expires_at?: string
  seats?: number
  used_seats?: number
  reason?: string
  message?: string
  cached?: boolean
  checkedAt?: string
  device_id?: string
}

export type LicenseDeviceInfo = {
  product_key: string
  license_key?: string
  device_id: string
  device_name: string
  app_version: string
  hardware: string
}

export function unwrapIpc<T>(response: IpcResponse<T>): T {
  if (!response?.success) throw new Error(response?.error || '授权操作失败')
  return response.data as T
}

export function getLicenseReasonText(status: LicenseStatus | null): string {
  if (!status) return '正在读取授权状态'
  if (status.valid) return '授权有效'
  const reasonMap: Record<string, string> = {
    not_found: '授权码不存在',
    expired: '授权已过期',
    disabled: '授权已停用',
    product_disabled: '产品授权已停用',
    missing_product_or_license: '请输入授权码',
    network_error: '无法连接授权中心',
    seats_exceeded: '授权电脑数量已达上限',
    device_mismatch: '授权文件不属于当前电脑',
    unit_mismatch: '授权单位与本机单位不一致',
    license_mismatch: '离线授权文件异常，请从授权中心重新生成后导入',
    offline_invalid: '离线授权文件无效',
    offline_key_missing: '缺少离线授权公钥',
    clock_rollback: '检测到本机时间异常'
  }
  return status.message || reasonMap[status.reason || ''] || '授权无效'
}

export function getLicenseSourceText(source?: string): string {
  if (source === 'online') return '在线校验'
  if (source === 'offline') return '离线授权'
  if (source === 'cache') return '本地缓存'
  return '未校验'
}

export function useLicense(deps: {
  isLoggedIn: ComputedRef<boolean>
  licenseLoading: Ref<boolean>
  licenseKey: Ref<string>
  licenseStatus: Ref<LicenseStatus | null>
  licenseDevice: Ref<LicenseDeviceInfo | null>
  openSettings: (initialTab?: string) => Promise<void>
}) {
  async function refreshLicenseStatus() {
    const status = unwrapIpc<LicenseStatus>(await window.salaryApi.licenseStatus())
    deps.licenseStatus.value = status
    if (status.license_key && !deps.licenseKey.value) deps.licenseKey.value = status.license_key
  }

  async function refreshLicenseDevice() {
    deps.licenseDevice.value = unwrapIpc<LicenseDeviceInfo>(
      await window.salaryApi.licenseDeviceInfo(deps.licenseKey.value)
    )
  }

  async function claimTrialFromSavedUnitSettings(showMessage: boolean) {
    try {
      const settings = await window.salaryApi.getUnitSettings()
      const unitName = settings.unitFullName.trim()
      if (!unitName) {
        if (showMessage) {
          ElMessage.info('请先填写并保存学校单位信息，保存后将自动开通试用')
          await deps.openSettings('unit')
        }
        return
      }

      const status = unwrapIpc<LicenseStatus>(
        await window.salaryApi.licenseClaimTrial(unitName, settings.unitImportCode)
      )
      deps.licenseStatus.value = status
      if (status.license_key) deps.licenseKey.value = status.license_key
      await refreshLicenseDevice()
      if (status.valid && showMessage) {
        ElMessage.success('试用授权已自动开通')
      }
    } catch (error) {
      if (showMessage) {
        ElMessage.warning(error instanceof Error ? `自动授权失败：${error.message}` : '自动授权失败')
      }
    }
  }

  async function bootstrapLicense() {
    if (!deps.isLoggedIn.value) return
    deps.licenseLoading.value = true
    try {
      deps.licenseKey.value = unwrapIpc<string>(await window.salaryApi.licenseGetKey()) || ''
      await refreshLicenseStatus()
      await refreshLicenseDevice()
      if (deps.licenseStatus.value?.valid !== true) {
        await claimTrialFromSavedUnitSettings(false)
      }
    } catch (error) {
      deps.licenseStatus.value = {
        valid: false,
        reason: 'license_bootstrap_failed',
        message: error instanceof Error ? error.message : '读取授权状态失败'
      }
    } finally {
      deps.licenseLoading.value = false
    }
  }

  async function checkLicenseOnline() {
    if (!deps.licenseKey.value.trim()) {
      ElMessage.warning('请输入授权码')
      return
    }
    deps.licenseLoading.value = true
    try {
      unwrapIpc<void>(await window.salaryApi.licenseSaveKey(deps.licenseKey.value))
      const status = unwrapIpc<LicenseStatus>(await window.salaryApi.licenseCheck(deps.licenseKey.value))
      deps.licenseStatus.value = status
      await refreshLicenseDevice()
      if (status.valid) {
        ElMessage.success('授权校验成功')
      } else {
        ElMessage.error(getLicenseReasonText(status))
      }
    } catch (error) {
      ElMessage.error(error instanceof Error ? error.message : '授权校验失败')
    } finally {
      deps.licenseLoading.value = false
    }
  }

  async function exportLicenseMachineRequest() {
    deps.licenseLoading.value = true
    try {
      const result = unwrapIpc<{ canceled?: boolean; filePath?: string }>(
        await window.salaryApi.licenseExportMachineRequest(deps.licenseKey.value)
      )
      if (!result.canceled) ElMessage.success('机器码文件已导出')
    } catch (error) {
      ElMessage.error(error instanceof Error ? error.message : '导出机器码失败')
    } finally {
      deps.licenseLoading.value = false
    }
  }

  async function importOfflineLicense() {
    deps.licenseLoading.value = true
    try {
      const result = unwrapIpc<{ canceled?: boolean; status?: LicenseStatus }>(
        await window.salaryApi.licenseImportOffline()
      )
      if (result.canceled) return
      if (result.status) deps.licenseStatus.value = result.status
      await refreshLicenseDevice()
      if (result.status?.valid) {
        ElMessage.success('离线授权已导入')
      } else {
        ElMessage.error(getLicenseReasonText(result.status ?? deps.licenseStatus.value))
      }
    } catch (error) {
      ElMessage.error(error instanceof Error ? error.message : '导入离线授权失败')
    } finally {
      deps.licenseLoading.value = false
    }
  }

  return {
    refreshLicenseStatus,
    refreshLicenseDevice,
    bootstrapLicense,
    claimTrialFromSavedUnitSettings,
    checkLicenseOnline,
    exportLicenseMachineRequest,
    importOfflineLicense
  }
}
