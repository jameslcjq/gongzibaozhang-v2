import type { Ref } from 'vue'
import { ElMessage } from 'element-plus'
import type { PushStep } from './insurancePushQueue'
import { appendPushLogLine, openPushLogFolder } from './pushLogger'

export type PushLogLevel = 'info' | 'ok' | 'warn' | 'err'

export type PushLogEntry = {
  id: number
  runId: number
  ts: number
  level: PushLogLevel
  phase: string
  target?: string
  message: string
}

export type PortalWebviewLike = {
  getURL: () => string
  getTitle?: () => string
}

export function pushLogTime(ts: number): string {
  return new Date(ts).toLocaleTimeString('zh-CN', { hour12: false })
}

export function describeWebviewState(
  wv: PortalWebviewLike
): { url: string; title: string; looksLikeLogin: boolean; looksLikeError: boolean } {
  let url = ''
  let title = ''
  try {
    url = wv.getURL()
  } catch {}
  try {
    title = typeof wv.getTitle === 'function' ? wv.getTitle() : ''
  } catch {}
  const looksLikeError = /^chrome-error:|^about:blank$/i.test(url)
  const looksLikeLogin = /\/login|\/sso|passport|signin/i.test(url)
  return { url, title, looksLikeLogin, looksLikeError }
}

export function stepKindLabel(step: PushStep): string {
  if (step.kind === 'insurance') return '保险'
  if (step.kind === 'voucher') return '凭证'
  return step.mode === 'backpay' ? '补发工资' : '工资'
}

export function stepDetail(step: PushStep): string {
  if (step.kind === 'insurance') return `${step.records.length} 条`
  return step.fileName
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms))
}

export function withTimeout<T>(p: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: number | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = window.setTimeout(() => reject(new Error(message)), ms)
  })
  return Promise.race([p, timeout]).finally(() => {
    if (timer !== undefined) window.clearTimeout(timer)
  })
}

export function usePushLog(deps: {
  pushRunLog: Ref<PushLogEntry[]>
  pushPanelOpen: Ref<boolean>
  liveTraceKeys: Set<string>
}) {
  let pushLogSeq = 0

  function logPush(
    runId: number,
    level: PushLogLevel,
    phase: string,
    message: string,
    target?: string
  ): void {
    pushLogSeq += 1
    deps.pushRunLog.value.push({ id: pushLogSeq, runId, ts: Date.now(), level, phase, target, message })
    if (deps.pushRunLog.value.length > 200) {
      deps.pushRunLog.value.splice(0, deps.pushRunLog.value.length - 200)
    }
    if (level === 'err' || level === 'warn' || phase === '准备') deps.pushPanelOpen.value = true
    const tag = `[push#${runId}][${phase}]${target ? '[' + target + ']' : ''}`
    if (level === 'err') console.error(tag, message)
    else if (level === 'warn') console.warn(tag, message)
    else console.log(tag, message)
    appendPushLogLine(`#${runId} [${phase}]${target ? '[' + target + ']' : ''} ${level.toUpperCase()} ${message}`)
  }

  function logStepTrace(runId: number, kindLabel: string, trace: unknown, traceText?: unknown): void {
    let lines: string[] = []
    if (Array.isArray(trace)) lines = trace.map((x) => String(x ?? ''))
    else if (typeof traceText === 'string') lines = traceText.split('\n')
    let any = false
    for (const raw of lines) {
      const line = raw.trim()
      if (line) {
        logPush(runId, 'info', '脚本', `${kindLabel}｜${line}`)
        any = true
      }
    }
    if (!any && trace === undefined && traceText === undefined) {
      logPush(runId, 'warn', '脚本', `${kindLabel}｜未取到脚本内部 trace（返回值缺少 trace 字段）`)
    }
  }

  function maybeLogStepTrace(runId: number, kindLabel: string, trace: unknown, traceText?: unknown): void {
    if (deps.liveTraceKeys.has(`${runId}:${kindLabel}`)) return
    logStepTrace(runId, kindLabel, trace, traceText)
  }

  async function revealPushLogFolder(): Promise<void> {
    try {
      await openPushLogFolder()
    } catch (error) {
      ElMessage.error(`打开日志文件夹失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  function clearPushLog(): void {
    deps.pushRunLog.value = []
  }

  async function copyPushLog(): Promise<void> {
    const text = deps.pushRunLog.value
      .map(
        (e) =>
          `#${e.runId} ${pushLogTime(e.ts)} [${e.phase}]${e.target ? '[' + e.target + ']' : ''} ${e.level.toUpperCase()} ${e.message}`
      )
      .join('\n')
    try {
      await navigator.clipboard.writeText(text)
      ElMessage.success('推送调试信息已复制到剪贴板')
    } catch (error) {
      console.warn('复制推送日志失败', error)
      ElMessage.warning('复制失败，请手动选择面板内容复制')
    }
  }

  return {
    logPush,
    logStepTrace,
    maybeLogStepTrace,
    revealPushLogFolder,
    clearPushLog,
    copyPushLog
  }
}
