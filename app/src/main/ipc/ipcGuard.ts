import type { IpcMainInvokeEvent, WebContents } from 'electron'

let trustedWindow: WebContents | undefined
let trustedPage = ''

export function trustMainWindow(sender: WebContents, page: string): void {
  trustedWindow = sender
  trustedPage = page
}

function pageIdentity(value: string): string {
  const url = new URL(value)
  url.hash = ''
  url.search = ''
  return url.href
}

// 纵深防御：业务 IPC 只允许主窗口渲染进程调用。
// 一体化 webview（内网页面）当前没有 preload、本就触达不到 ipcRenderer；
// 这里再加一道断言，保证将来任何人误给 webview 配置 preload 时，
// 全部业务通道（含全盘文件读取类）也不会暴露给内网页面。
export function assertTrustedIpcSender(event: IpcMainInvokeEvent): void {
  if (!trustedWindow || trustedWindow.isDestroyed() || event.sender !== trustedWindow ||
      event.senderFrame !== trustedWindow.mainFrame || !event.senderFrame ||
      pageIdentity(event.senderFrame.url) !== pageIdentity(trustedPage)) {
    throw new Error('该接口只允许可信主窗口的主页面调用')
  }
}
