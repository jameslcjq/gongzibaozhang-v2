import type { IpcMain } from 'electron'
import { assertInsideBusinessRoots } from '../../config/paths'

// 凭证/保险推送解析（从 appApi.ts 抽出）
export function registerPushImportIpc(ipcMain: Pick<IpcMain, 'handle'>): void {
  ipcMain.handle(
    'voucher-push:read-xlsx',
    async (
      _event,
      payload: { filePath: string }
    ): Promise<
      | { ok: true; base64: string; fileName: string; size: number }
      | { ok: false; reason: string }
    > => {
      try {
        const { readFileSync, statSync } = await import('node:fs')
        const { basename } = await import('node:path')
        assertInsideBusinessRoots(payload.filePath, '凭证文件')
        const stats = statSync(payload.filePath)
        if (!stats.isFile() || stats.size > 50 * 1024 * 1024) {
          return { ok: false, reason: '凭证文件无效或超过 50MB 大小上限' }
        }
        const buf = readFileSync(payload.filePath)
        return {
          ok: true,
          base64: buf.toString('base64'),
          fileName: basename(payload.filePath),
          size: buf.length
        }
      } catch (error) {
        return { ok: false, reason: error instanceof Error ? error.message : String(error) }
      }
    }
  )

  ipcMain.handle(
    'insurance-push:parse-xlsx',
    async (
      _event,
      payload: { filePath: string }
    ): Promise<
      | {
          ok: true
          records: Array<Record<string, string>>
        }
      | { ok: false; reason: string }
    > => {
      try {
        const { statSync } = await import('node:fs')
        assertInsideBusinessRoots(payload.filePath, '保险导入文件')
        const stats = statSync(payload.filePath)
        if (!stats.isFile() || stats.size > 50 * 1024 * 1024) {
          return { ok: false, reason: '保险导入文件无效或超过 50MB 大小上限' }
        }
        const { parseInsuranceImportXlsx } = await import(
          '../../services/insurance-push/parseInsuranceImportXlsx'
        )
        const records = (await parseInsuranceImportXlsx(payload.filePath))
        return { ok: true, records }
      } catch (error) {
        return { ok: false, reason: error instanceof Error ? error.message : String(error) }
      }
    }
  )


}
