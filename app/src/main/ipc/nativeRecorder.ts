import { app, webFrameMain, type Session, type WebContents, type WebFrameMain } from 'electron'
import { redactText } from '../core/security/redaction'

// 一体化门户「原生录制」机器：主进程级输入/导航/网络抓取 + 帧重载后 DOM 脚本重注入。
// 从 appApi.ts 抽出的自包含集群，供 integration:native-recorder-* 与截图 IPC 使用。

export function sanitizeRecordingPathSegment(value: string): string {
  return value.replace(/[\\/:*?"<>|]/g, '_').replace(/\s+/g, '_').slice(0, 80) || 'recording'
}

export type NativeRecorderEvent = {
  t: number
  kind: string
  webContentsId: number
  url?: string
  title?: string
  [key: string]: unknown
}

type NativeRecorderSession = {
  sessionId: string
  startedAt: number
  events: NativeRecorderEvent[]
  detachByWebContentsId: Map<number, () => void>
  // DOM 录制脚本（renderer 在 start 时下发），用于帧重载后立刻重注入，消除 1.5s 轮询盲窗
  installCode?: string
  // 已挂网络抓取的 Electron session（按分区去重），停录时统一摘钩
  netDetachBySession: Map<Session, () => void>
}

export const nativeRecorderSessions = new Map<string, NativeRecorderSession>()

function nativeRecorderEventBase(session: NativeRecorderSession, wc: WebContents): NativeRecorderEvent {
  let url = ''
  let title = ''
  try {
    url = wc.getURL()
  } catch {}
  try {
    title = wc.getTitle()
  } catch {}
  return {
    t: Date.now() - session.startedAt,
    kind: 'native',
    webContentsId: wc.id,
    url,
    title
  }
}

function pushNativeRecorderEvent(
  session: NativeRecorderSession,
  wc: WebContents,
  kind: string,
  data: Record<string, unknown> = {}
): void {
  if (wc.isDestroyed()) return
  session.events.push({
    ...nativeRecorderEventBase(session, wc),
    kind,
    ...data
  })
  if (session.events.length > 12000) {
    session.events = session.events.slice(-6000)
  }
}

// 网络事件不依赖某个具体 frame，按 session 级别记录（重载/跨帧都不丢）。
function pushNetworkRecorderEvent(
  session: NativeRecorderSession,
  kind: string,
  data: Record<string, unknown>
): void {
  session.events.push({
    t: Date.now() - session.startedAt,
    kind,
    webContentsId: -1,
    ...data
  })
  if (session.events.length > 12000) {
    session.events = session.events.slice(-6000)
  }
}

// 只抓与业务有关的请求，过滤掉图片/样式/脚本等静态资源噪声。
const NET_CAPTURE_RESOURCE_TYPES = new Set(['xhr', 'mainFrame', 'subFrame', 'ping'])

function decodeUploadData(uploadData: unknown): string {
  try {
    if (!Array.isArray(uploadData)) return ''
    const parts: string[] = []
    for (const part of uploadData as Array<{ bytes?: Buffer; file?: string }>) {
      if (part && part.bytes) parts.push(Buffer.from(part.bytes).toString('utf-8'))
      else if (part && part.file) parts.push('[file:' + part.file + ']')
    }
    return redactText(parts.join('').slice(0, 4000))
  } catch {
    return ''
  }
}

// P0：主进程级网络抓取。挂在 webview 分区的 session.webRequest 上，请求体/状态全程记录，
// 即使页面内 XHR hook 因帧重载失效也不丢——切换账套那条请求和 acctSetId 一定能抓到。
export function attachNetworkRecorderToSession(session: NativeRecorderSession, wc: WebContents): void {
  let electronSession: Session
  try {
    electronSession = wc.session
  } catch {
    return
  }
  if (session.netDetachBySession.has(electronSession)) return

  const wr = electronSession.webRequest as unknown as {
    onBeforeRequest: (listener: ((details: Record<string, unknown>, callback: (response: Record<string, unknown>) => void) => void) | null) => void
    onCompleted: (listener: ((details: Record<string, unknown>) => void) | null) => void
    onErrorOccurred: (listener: ((details: Record<string, unknown>) => void) | null) => void
  }

  const onBeforeRequest = (
    details: Record<string, unknown>,
    callback: (response: Record<string, unknown>) => void
  ): void => {
    try {
      if (NET_CAPTURE_RESOURCE_TYPES.has(String(details.resourceType))) {
        pushNetworkRecorderEvent(session, 'net-request', {
          requestId: details.id,
          method: details.method,
          url: details.url,
          resourceType: details.resourceType,
          reqBody: details.uploadData ? decodeUploadData(details.uploadData) : ''
        })
      }
    } catch {}
    callback({})
  }
  const onCompleted = (details: Record<string, unknown>): void => {
    try {
      if (NET_CAPTURE_RESOURCE_TYPES.has(String(details.resourceType))) {
        pushNetworkRecorderEvent(session, 'net-response', {
          requestId: details.id,
          method: details.method,
          url: details.url,
          resourceType: details.resourceType,
          status: details.statusCode,
          fromCache: details.fromCache
        })
      }
    } catch {}
  }
  const onErrorOccurred = (details: Record<string, unknown>): void => {
    try {
      if (NET_CAPTURE_RESOURCE_TYPES.has(String(details.resourceType))) {
        pushNetworkRecorderEvent(session, 'net-error', {
          requestId: details.id,
          method: details.method,
          url: details.url,
          resourceType: details.resourceType,
          error: details.error
        })
      }
    } catch {}
  }

  try {
    wr.onBeforeRequest(onBeforeRequest)
    wr.onCompleted(onCompleted)
    wr.onErrorOccurred(onErrorOccurred)
  } catch {
    return
  }

  session.netDetachBySession.set(electronSession, () => {
    try { wr.onBeforeRequest(null) } catch {}
    try { wr.onCompleted(null) } catch {}
    try { wr.onErrorOccurred(null) } catch {}
  })
}

// P0：帧重载会清掉页面里注入的 DOM 录制脚本。这里在每个 frame 加载完成时立即重注入，
// 不再依赖 renderer 端 1.5s 轮询（那会留出最长 1.5s 的盲窗，且会和页面自身的重载竞态）。
function reinjectInstallToFrame(session: NativeRecorderSession, frame: WebFrameMain | null): void {
  if (!session.installCode || !frame) return
  try {
    void frame.executeJavaScript(session.installCode, false).catch(() => {})
  } catch {}
}

function reinjectInstallToWebContents(session: NativeRecorderSession, wc: WebContents): void {
  if (!session.installCode || wc.isDestroyed()) return
  try {
    reinjectInstallToFrame(session, wc.mainFrame)
    for (const frame of wc.mainFrame.framesInSubtree) {
      reinjectInstallToFrame(session, frame)
    }
  } catch {}
}

function resolveFrame(frameProcessId: number, frameRoutingId: number): WebFrameMain | null {
  try {
    return webFrameMain.fromId(frameProcessId, frameRoutingId) ?? null
  } catch {
    return null
  }
}

// 录制期间自动挂接"新出现"的 portal webview：切换账套等整页跳转有时会换掉 webContents，
// 单靠启动时挂接 + 1.5s 轮询会留盲窗。这里在 app 级别监听 web-contents-created，
// 一旦有新的 webview 类型 webContents 出现且有活跃录制会话，立即挂原生+网络+重注入。
let webContentsCreatedHookInstalled = false
export function ensureWebContentsCreatedHook(): void {
  if (webContentsCreatedHookInstalled) return
  webContentsCreatedHookInstalled = true
  app.on('web-contents-created', (_event, wc) => {
    if (nativeRecorderSessions.size === 0) return
    let type = ''
    try {
      type = wc.getType()
    } catch {}
    if (type !== 'webview') return
    for (const session of nativeRecorderSessions.values()) {
      attachNativeRecorderToWebContents(session, wc)
      attachNetworkRecorderToSession(session, wc)
      reinjectInstallToWebContents(session, wc)
    }
  })
}

function sanitizeNativeInput(input: Record<string, unknown>): Record<string, unknown> {
  const key = typeof input.key === 'string' ? input.key : undefined
  return {
    type: input.type,
    key: key && key.length === 1 ? '<char>' : key,
    code: input.code,
    button: input.button,
    x: input.x,
    y: input.y,
    globalX: input.globalX,
    globalY: input.globalY,
    modifiers: input.modifiers
  }
}

export function attachNativeRecorderToWebContents(
  session: NativeRecorderSession,
  wc: WebContents
): boolean {
  if (wc.isDestroyed() || session.detachByWebContentsId.has(wc.id)) return false

  const inputListener = (_event: unknown, input: Record<string, unknown>): void => {
    pushNativeRecorderEvent(session, wc, 'native-input', sanitizeNativeInput(input))
  }
  const beforeInputListener = (_event: unknown, input: Record<string, unknown>): void => {
    const type = String(input.type || '')
    if (!/^key/i.test(type)) return
    pushNativeRecorderEvent(session, wc, 'native-before-input', sanitizeNativeInput(input))
  }
  const startNavigationListener = (details: Record<string, unknown>): void => {
    pushNativeRecorderEvent(session, wc, 'native-navigation-start', {
      navigationUrl: details.url,
      isMainFrame: details.isMainFrame,
      frameProcessId: details.frameProcessId,
      frameRoutingId: details.frameRoutingId
    })
  }
  const navigateListener = (_event: unknown, url: string): void => {
    pushNativeRecorderEvent(session, wc, 'native-navigation', { navigationUrl: url })
    // 顶层整页跳转（如切换账套触发的 changeAcctSet → businessHome 重载）会清掉注入的钩子，
    // 立刻把脚本铺回当前所有 frame，比只等 dom-ready 更早一拍。
    reinjectInstallToWebContents(session, wc)
  }
  const navigateInPageListener = (_event: unknown, url: string, isMainFrame: boolean): void => {
    pushNativeRecorderEvent(session, wc, 'native-navigation-in-page', { navigationUrl: url, isMainFrame })
    reinjectInstallToWebContents(session, wc)
  }
  const frameNavigateListener = (
    _event: unknown,
    url: string,
    httpResponseCode: number,
    httpStatusText: string,
    isMainFrame: boolean,
    frameProcessId: number,
    frameRoutingId: number
  ): void => {
    pushNativeRecorderEvent(session, wc, 'native-frame-navigation', {
      navigationUrl: url,
      httpResponseCode,
      httpStatusText,
      isMainFrame,
      frameProcessId,
      frameRoutingId
    })
    // 帧导航后立刻把 DOM 录制脚本重注入到这个 frame，闭合重载盲窗。
    reinjectInstallToFrame(session, resolveFrame(frameProcessId, frameRoutingId))
  }
  const frameLoadListener = (
    _event: unknown,
    isMainFrame: boolean,
    frameProcessId: number,
    frameRoutingId: number
  ): void => {
    pushNativeRecorderEvent(session, wc, 'native-frame-load', {
      isMainFrame,
      frameProcessId,
      frameRoutingId
    })
    reinjectInstallToFrame(session, resolveFrame(frameProcessId, frameRoutingId))
  }
  const domReadyListener = (): void => {
    // 主帧 dom-ready：把脚本铺到当前所有子帧，作为逐帧重注入的兜底。
    reinjectInstallToWebContents(session, wc)
  }
  const titleListener = (_event: unknown, title: string): void => {
    pushNativeRecorderEvent(session, wc, 'native-title', { title })
  }
  const destroyedListener = (): void => {
    pushNativeRecorderEvent(session, wc, 'native-destroyed')
    session.detachByWebContentsId.delete(wc.id)
  }

  const wcAny = wc as WebContents & {
    on(event: string, listener: (...args: any[]) => void): WebContents
    off(event: string, listener: (...args: any[]) => void): WebContents
  }
  wcAny.on('input-event', inputListener)
  wcAny.on('before-input-event', beforeInputListener)
  wcAny.on('did-start-navigation', startNavigationListener)
  wcAny.on('did-navigate', navigateListener)
  wcAny.on('did-navigate-in-page', navigateInPageListener)
  wcAny.on('did-frame-navigate', frameNavigateListener)
  wcAny.on('did-frame-finish-load', frameLoadListener)
  wcAny.on('dom-ready', domReadyListener)
  wcAny.on('page-title-updated', titleListener)
  wcAny.on('destroyed', destroyedListener)

  session.detachByWebContentsId.set(wc.id, () => {
    wcAny.off('input-event', inputListener)
    wcAny.off('before-input-event', beforeInputListener)
    wcAny.off('did-start-navigation', startNavigationListener)
    wcAny.off('did-navigate', navigateListener)
    wcAny.off('did-navigate-in-page', navigateInPageListener)
    wcAny.off('did-frame-navigate', frameNavigateListener)
    wcAny.off('did-frame-finish-load', frameLoadListener)
    wcAny.off('dom-ready', domReadyListener)
    wcAny.off('page-title-updated', titleListener)
    wcAny.off('destroyed', destroyedListener)
  })

  pushNativeRecorderEvent(session, wc, 'native-attached')
  return true
}

export function drainNativeRecorderSession(sessionId: string): NativeRecorderEvent[] {
  const session = nativeRecorderSessions.get(sessionId)
  if (!session) return []
  const events = session.events
  session.events = []
  return events
}

export function stopNativeRecorderSession(sessionId: string): NativeRecorderEvent[] {
  const session = nativeRecorderSessions.get(sessionId)
  if (!session) return []
  const events = drainNativeRecorderSession(sessionId)
  for (const detach of session.detachByWebContentsId.values()) {
    try {
      detach()
    } catch {}
  }
  for (const detach of session.netDetachBySession.values()) {
    try {
      detach()
    } catch {}
  }
  nativeRecorderSessions.delete(sessionId)
  return events
}
