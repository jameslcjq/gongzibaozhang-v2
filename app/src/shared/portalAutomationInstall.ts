export interface PortalFrameExecutionResult {
  ok: boolean
  count: number
  totalCount: number
  failedCount: number
  mainFrameOk: boolean
  /** 因来源不属于允许的门户而被跳过的 frame 数；便于排查“按钮没出现”。 */
  skippedCount?: number
  reason?: string
}

export interface PortalAutomationRecoveryDecision {
  fallbackTopLevel: boolean
  retry: boolean
}

export const PORTAL_AUTOMATION_RETRY_DELAYS_MS = [500, 1200, 2000] as const
export const PORTAL_AUTOMATION_MAX_DEBOUNCE_MS = 2000
export const PORTAL_AUTOMATION_SAFETY_DELAY_MS = 1800

export function boundedPortalAutomationDelay(
  requestedDelayMs: number,
  firstQueuedAt: number,
  now: number
): number {
  const remainingDebounceMs = Math.max(
    0,
    PORTAL_AUTOMATION_MAX_DEBOUNCE_MS - Math.max(0, now - firstQueuedAt)
  )
  return Math.min(Math.max(0, requestedDelayMs), remainingDebounceMs)
}

// 重试只为“这一遍等于没装上”的情况保留：顶层没进去，或一个 frame 都没进去。
// 门户里常年有注不进的 frame（跨域、已销毁、about:blank 过渡态），若按
// failedCount > 0 判定，等于每次导航都必然烧满三次重试 + 一次 safety pass，
// 五遍全量注入。子 frame 零星失败交给随后的 safety pass 补一次就够。
export function decidePortalAutomationRecovery(
  result: PortalFrameExecutionResult
): PortalAutomationRecoveryDecision {
  const nothingInstalled = !result.ok || result.totalCount === 0 || result.count === 0

  return {
    fallbackTopLevel: !result.mainFrameOk,
    retry: nothingInstalled
  }
}
