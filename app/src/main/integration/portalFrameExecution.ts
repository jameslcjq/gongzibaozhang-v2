import type { PortalFrameExecutionResult } from '../../shared/portalAutomationInstall'
import { isAllowedPortalUrl } from '../../shared/portalHost'

export interface ExecutablePortalFrame {
  url?: string
  framesInSubtree?: ExecutablePortalFrame[]
  executeJavaScript: (code: string, userGesture?: boolean) => Promise<unknown>
}

export interface PortalWebContentsLike {
  mainFrame: ExecutablePortalFrame
}

/**
 * 顶层地址判定通过之后，子 frame 仍要逐个判定。
 *
 * 注入载荷里带着本地工资汇总、单位设置和凭证规则，门户页面一旦嵌入跨站 iframe，
 * 只查顶层就等于把这些内容一并送进去。
 *
 * `about:blank` / `about:srcdoc` / 空地址的 frame 继承嵌入方的源：顶层既然已确认是门户，
 * 这类 frame 与门户同源，必须保持可注入——门户业务页大量使用空白容器 iframe，
 * 一刀切拒绝会让注入按钮全部失效。
 */
export function isInjectablePortalFrameUrl(
  url: string | undefined,
  env?: Record<string, string | undefined>
): boolean {
  const value = String(url ?? '').trim()
  if (!value || value === 'about:blank' || value === 'about:srcdoc') return true
  return isAllowedPortalUrl(value, env)
}

export function selectInjectablePortalFrames<T extends { url?: string }>(
  frames: T[],
  env?: Record<string, string | undefined>
): T[] {
  return frames.filter((frame) => isInjectablePortalFrameUrl(frame.url, env))
}

export async function executeInAllPortalFrames(
  webContents: PortalWebContentsLike,
  code: string,
  env?: Record<string, string | undefined>,
  install?: { version: string; index: number }
): Promise<PortalFrameExecutionResult> {
  const mainFrame = webContents.mainFrame
  const subtreeFrames = mainFrame.framesInSubtree ?? []
  const allFrames = Array.from(new Set<ExecutablePortalFrame>([mainFrame, ...subtreeFrames]))
  const frames = selectInjectablePortalFrames(allFrames, env)
  const skippedCount = allFrames.length - frames.length
  let count = 0
  let mainFrameOk = false

  const results = await Promise.all(
    frames.map(async (frame) => {
      try {
        // Mark the live document, not the reusable WebFrameMain. A new iframe
        // or same-URL reload has no marker and must receive the installation.
        if (install && Number.isInteger(install.index) && install.index >= 0 && install.index < 7 &&
            typeof install.version === 'string' && /^[a-f0-9-]{36}$/i.test(install.version)) {
          const mark = 'window.__laojiuInstall' + install.index
          const version = JSON.stringify(install.version)
          const url = frame.url
          const ready = await frame.executeJavaScript(
            `(() => { if (${mark} === ${version}) return true; ${mark} = "pending-" + ${version}; return false })()`, false)
          if (frame.url !== url || !isInjectablePortalFrameUrl(frame.url, env) ||
              !isInjectablePortalFrameUrl(mainFrame.url, env)) return false
          if (ready !== true) {
            await frame.executeJavaScript(code, false)
            if (frame.url !== url) return false
            const marked = await frame.executeJavaScript(
              `(() => { if (${mark} !== "pending-" + ${version}) return false; ${mark} = ${version}; return true })()`, false)
            if (!marked) return false
          }
        } else await frame.executeJavaScript(code, false)
        count += 1
        if (frame === mainFrame) mainFrameOk = true
        return true
      } catch {
        return false
      }
    })
  )

  const failedCount = results.filter((ok) => !ok).length
  const ok = count > 0
  return {
    ok,
    count,
    totalCount: frames.length,
    failedCount,
    mainFrameOk,
    ...(skippedCount ? { skippedCount } : {}),
    ...(ok
      ? {}
      : {
          reason: frames.length
            ? '所有 frame 注入均失败'
            : skippedCount
              ? '当前页面的 frame 均不属于允许的一体化门户，已拒绝执行脚本'
              : '未发现可注入的 frame'
        })
  }
}
