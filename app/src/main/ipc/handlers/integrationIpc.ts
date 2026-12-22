import type { IpcMain } from 'electron'
import type { NativeRecorderEvent } from '../nativeRecorder'
import { attachNativeRecorderToWebContents, attachNetworkRecorderToSession, drainNativeRecorderSession, ensureWebContentsCreatedHook, nativeRecorderSessions, sanitizeRecordingPathSegment, stopNativeRecorderSession } from '../nativeRecorder'
import { getImportWatcherStatus } from '../../services/excelImportWatcher'
import { shell } from 'electron'
import {
  executeInAllPortalFrames,
  selectInjectablePortalFrames
} from '../../integration/portalFrameExecution'
import type { PortalFrameExecutionResult } from '../../../shared/portalAutomationInstall'
import { isAllowedPortalUrl } from '../../../shared/portalHost'

// 一体化门户自动化：外链、原生录制、门户 token、跨帧执行（从 appApi.ts 抽出）
export function registerIntegrationIpc(ipcMain: Pick<IpcMain, 'handle'>): void {
  ipcMain.handle('integration:open-external', async (_event, url: string): Promise<void> => {
    // 只放行 http/https，挡掉 file:、自定义协议处理器等可被滥用的协议。
    let protocol = ''
    try {
      protocol = new URL(String(url)).protocol.toLowerCase()
    } catch {
      throw new Error(`无法打开外部链接：URL 非法（${String(url).slice(0, 200)}）`)
    }
    if (protocol !== 'http:' && protocol !== 'https:') {
      throw new Error(`已拒绝打开非 http/https 链接：${protocol}`)
    }
    await shell.openExternal(url)
  })

  ipcMain.handle(
    'integration:native-recorder-start',
    async (
      _event,
      payload: { sessionId: string; webContentsIds: number[]; installCode?: string }
    ): Promise<{ ok: true; attached: number; tracked: number } | { ok: false; reason: string }> => {
      try {
        const { webContents } = await import('electron')
        const sessionId = sanitizeRecordingPathSegment(payload.sessionId || '一体化录制')
        let session = nativeRecorderSessions.get(sessionId)
        if (!session) {
          session = {
            sessionId,
            startedAt: Date.now(),
            events: [],
            detachByWebContentsId: new Map(),
            netDetachBySession: new Map()
          }
          nativeRecorderSessions.set(sessionId, session)
        }
        // 每次（含轮询）刷新一次重注入用的脚本，保证后续帧重载用的是最新版本。
        if (typeof payload.installCode === 'string' && payload.installCode) {
          session.installCode = payload.installCode
        }
        // 录制中自动挂接新出现的 webview（覆盖整页跳转换 webContents 的情况）。
        ensureWebContentsCreatedHook()

        let attached = 0
        const ids = Array.from(new Set((payload.webContentsIds || []).filter(Number.isFinite)))
        for (const id of ids) {
          const wc = webContents.fromId(id)
          if (!wc || wc.isDestroyed()) continue
          if (attachNativeRecorderToWebContents(session, wc)) attached += 1
          attachNetworkRecorderToSession(session, wc)
        }
        return { ok: true, attached, tracked: session.detachByWebContentsId.size }
      } catch (error) {
        return { ok: false, reason: error instanceof Error ? error.message : String(error) }
      }
    }
  )

  ipcMain.handle(
    'integration:native-recorder-drain',
    (_event, payload: { sessionId: string }): { ok: true; events: NativeRecorderEvent[] } => {
      return { ok: true, events: drainNativeRecorderSession(sanitizeRecordingPathSegment(payload.sessionId || '一体化录制')) }
    }
  )

  ipcMain.handle(
    'integration:native-recorder-stop',
    (_event, payload: { sessionId: string }): { ok: true; events: NativeRecorderEvent[] } => {
      return { ok: true, events: stopNativeRecorderSession(sanitizeRecordingPathSegment(payload.sessionId || '一体化录制')) }
    }
  )

  ipcMain.handle(
    'integration:save-recording',
    async (
      _event,
      payload: { json: string; defaultFileName?: string }
    ): Promise<{ ok: true; path: string } | { ok: false; reason: string; canceled?: boolean }> => {
      try {
        const { dialog } = await import('electron')
        const { writeFileSync } = await import('node:fs')
        const now = new Date()
        const localStamp = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}_${String(now.getHours()).padStart(2, '0')}-${String(now.getMinutes()).padStart(2, '0')}-${String(now.getSeconds()).padStart(2, '0')}`
        const def =
          payload.defaultFileName ||
          `一体化录制_${localStamp}.json`
        const res = await dialog.showSaveDialog({
          title: '保存录制文件',
          defaultPath: def,
          filters: [{ name: 'JSON', extensions: ['json'] }]
        })
        if (res.canceled || !res.filePath) {
          return { ok: false, reason: '用户取消', canceled: true }
        }
        writeFileSync(res.filePath, payload.json, 'utf-8')
        return { ok: true, path: res.filePath }
      } catch (error) {
        return { ok: false, reason: error instanceof Error ? error.message : String(error) }
      }
    }
  )

  ipcMain.handle(
    'integration:capture-recording-screenshot',
    async (
      _event,
      payload: {
        webContentsId: number
        sessionId: string
        sequence: number
        kind?: string
      }
    ): Promise<{
      ok: true
      path: string
      fileName: string
      folder: string
    } | { ok: false; reason: string }> => {
      try {
        const { webContents } = await import('electron')
        const { mkdir, writeFile } = await import('node:fs/promises')
        const { join } = await import('node:path')
        const wc = webContents.fromId(payload.webContentsId)
        if (!wc || wc.isDestroyed()) return { ok: false, reason: '找不到 webContents' }

        const status = await getImportWatcherStatus()
        const sessionId = sanitizeRecordingPathSegment(payload.sessionId || '一体化录制')
        const kind = sanitizeRecordingPathSegment(payload.kind || 'step')
        const folder = join(status.folderPath, '一体化页面采集', `${sessionId}-screenshots`)
        await mkdir(folder, { recursive: true })

        const sequence = Number.isFinite(payload.sequence) && payload.sequence > 0
          ? Math.floor(payload.sequence)
          : 1
        const fileName = `${String(sequence).padStart(4, '0')}-${kind}.png`
        const filePath = join(folder, fileName)
        // capturePage 只能截"当前真正在绘制"的页面：窗口最小化/标签不在前台/正在跳转时会得到空图。
        // 跳转中途的空图给一次短重试；仍为空则返回可操作的原因提示。
        let image = await wc.capturePage()
        if (image.isEmpty()) {
          await new Promise((resolve) => setTimeout(resolve, 400))
          image = await wc.capturePage()
        }
        if (image.isEmpty()) {
          return {
            ok: false,
            reason: '截图为空（页面可能不在前台或正在跳转）。录制时请保持一体化标签页在前台、应用窗口不要最小化。'
          }
        }

        await writeFile(filePath, image.toPNG())
        return { ok: true, path: filePath, fileName, folder }
      } catch (error) {
        return { ok: false, reason: error instanceof Error ? error.message : String(error) }
      }
    }
  )

  ipcMain.handle(
    'integration:drain-all-frames',
    async (
      _event,
      payload: { webContentsId: number; code: string }
    ): Promise<{
      ok: true
      results: Array<{ frameUrl: string; value: unknown }>
    } | { ok: false; reason: string }> => {
      try {
        const { webContents } = await import('electron')
        const wc = webContents.fromId(payload.webContentsId)
        if (!wc) return { ok: false, reason: '找不到 webContents' }
        if (!isAllowedPortalUrl(wc.getURL(), process.env)) {
          return { ok: false, reason: '当前页面不是允许的一体化门户，已拒绝执行脚本' }
        }
        // 顶层通过还不够：门户页里若嵌了跨站 iframe，脚本同样不能进。
        const frames = selectInjectablePortalFrames(wc.mainFrame.framesInSubtree, process.env)
        const results: Array<{ frameUrl: string; value: unknown }> = []
        await Promise.all(
          frames.map(async (frame) => {
            try {
              const v = await frame.executeJavaScript(payload.code, false)
              results.push({ frameUrl: frame.url, value: v })
            } catch (error) {
              results.push({ frameUrl: frame.url, value: { __error: String(error) } })
            }
          })
        )
        return { ok: true, results }
      } catch (error) {
        return { ok: false, reason: error instanceof Error ? error.message : String(error) }
      }
    }
  )

  ipcMain.handle(
    'integration:exec-in-all-frames',
    async (
      _event,
      payload: { webContentsId: number; code: string; install?: { version: string; index: number } }
    ): Promise<PortalFrameExecutionResult> => {
      try {
        const { webContents } = await import('electron')
        const wc = webContents.fromId(payload.webContentsId)
        if (!wc) {
          return {
            ok: false,
            count: 0,
            totalCount: 0,
            failedCount: 0,
            mainFrameOk: false,
            reason: '找不到 webContents'
          }
        }
        if (!isAllowedPortalUrl(wc.getURL(), process.env)) {
          return {
            ok: false,
            count: 0,
            totalCount: 0,
            failedCount: 0,
            mainFrameOk: false,
            reason: '当前页面不是允许的一体化门户，已拒绝执行脚本'
          }
        }
        return executeInAllPortalFrames(wc, payload.code, process.env, payload.install)
      } catch (error) {
        return {
          ok: false,
          count: 0,
          totalCount: 0,
          failedCount: 0,
          mainFrameOk: false,
          reason: error instanceof Error ? error.message : String(error)
        }
      }
    }
  )
}
