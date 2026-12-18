/** 后台没有交互登录，不代表可以绕过商业授权；暂停不应把合法源文件当成坏文件。 */
import { ImportDeferredError } from './importDeferred'
export class BackgroundImportPausedError extends ImportDeferredError {}

export async function assertBackgroundImportLicense(): Promise<void> {
  const { getCachedLicenseStatus } = await import('./licenseService')
  let status: Awaited<ReturnType<typeof getCachedLicenseStatus>>
  try {
    status = await getCachedLicenseStatus()
  } catch (error) {
    throw new BackgroundImportPausedError(`授权检查失败，自动导入暂停：${error instanceof Error ? error.message : String(error)}`)
  }
  if (!status.valid) throw new BackgroundImportPausedError(status.message || '授权无效，自动导入暂停，原文件保留')
}
