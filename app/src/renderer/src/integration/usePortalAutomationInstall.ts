import { buildVoucherMergeScript } from './voucherMergeScript'
import { buildVoucherCheckScript } from './voucherCheckScript'
import { createDefaultVoucherCheckRuleLibrary } from '@shared/voucherCheckRules'
import { createDefaultAutoVoucherGenerateRuleLibrary } from '@shared/autoVoucherGenerateRules'
import { buildSalaryPlanInputScript } from './salaryPlanInputScript'
import { buildAutoVoucherEntryScript } from './autoVoucherEntryScript'
import { buildSalaryQuotaMatchScript } from './salaryQuotaMatchScript'
import { buildSalarySendReviewScript } from './salarySendReviewScript'
import { buildAutoVoucherGenerateScript } from './autoVoucherGenerateScript'
import type { SalaryQuotaMatchLocalSummary } from '@shared/types'
import {
  boundedPortalAutomationDelay,
  decidePortalAutomationRecovery,
  PORTAL_AUTOMATION_RETRY_DELAYS_MS,
  PORTAL_AUTOMATION_SAFETY_DELAY_MS
} from '@shared/portalAutomationInstall'

export type PortalAutomationScript = { name: string; code: string }

export type PortalAutomationInstallState = {
  timer?: number
  firstQueuedAt?: number
  retryAttempt: number
  safetyPassPending: boolean
  running: boolean
  rerun: boolean
  task?: Promise<boolean>
  payloadToken: number
  payload?: { token: number; scripts: PortalAutomationScript[]; builtAt: number }
  pendingPayload?: { token: number; promise: Promise<PortalAutomationScript[]> }
}

export type PortalInstallWebview = {
  executeJavaScript: (code: string) => Promise<unknown>
  getURL: () => string
  getWebContentsId: () => number
}

export async function buildPortalAutomationScriptsUncached(): Promise<PortalAutomationScript[]> {
  let localSummary: SalaryQuotaMatchLocalSummary = {
    ok: false,
    activeOtherOneTotal: 0,
    activeBasicPerformanceTotal: 0,
    activeHousingTotal: 0,
    activeAllowanceTotal: 0,
    retiredHousingTotal: 0,
    retiredBackpayTotal: 0,
    retiredActualPayTotal: 0,
    otherActualPayTotal: 0,
    actualPayTotal: 0,
    traffic002Total: 0,
    message: '尚未读取本地工资汇总'
  }
  // These are independent local reads. Their own fallback semantics remain
  // unchanged; one failure does not block any other rule or check.
  const fallback = <T>(read: () => Promise<T>, defaultValue: T, warning: string): Promise<T> =>
    Promise.resolve().then(read).catch(error => {
      console.warn(warning, error)
      return defaultValue
    })
  const [summary, unit, voucherCheckRules, autoVoucherGenerateRules, prefill] = await Promise.all([
    Promise.resolve().then(() => window.salaryApi.getSalaryQuotaMatchLocalSummary()).catch(error => {
      console.warn('本地工资汇总读取失败，使用默认脚本配置', error)
      return { ...localSummary, message: error instanceof Error ? error.message : String(error) }
    }),
    fallback(() => window.salaryApi.getUnitSettings(), null, '读取单位设置失败，人员经费录入暂不按单位过滤，凭证检查暂不校验系统功能分类'),
    fallback(() => window.salaryApi.getVoucherCheckRuleLibrary(), createDefaultVoucherCheckRuleLibrary(), '读取凭证检查规则库失败，使用内置默认规则'),
    fallback(() => window.salaryApi.getAutoVoucherGenerateRuleLibrary(), createDefaultAutoVoucherGenerateRuleLibrary(), '读取自动生成凭证规则失败，使用内置默认规则'),
    fallback(() => window.salaryApi.getPersonnelExpensePlanPrefill({ archive: false }), undefined, '人员经费核对表读取失败，使用空预填配置')
  ])
  localSummary = summary
  const planUnit = { name: (unit?.unitFullName || '').trim(), code: (unit?.unitImportCode || '').trim() }
  const voucherCheckUnit = {
    unitFullName: planUnit.name, unitImportCode: planUnit.code,
    functionCode: (unit?.functionCode || '').trim(), retiredFunctionCode: (unit?.retiredFunctionCode || '').trim()
  }
  const salaryQuotaMatchScript = buildSalaryQuotaMatchScript({ autoStart: false, localSummary })
  const salarySendReviewScript = buildSalarySendReviewScript({ localSummary, unit: planUnit })
  const salaryPlanInputScript = buildSalaryPlanInputScript({ showPageButton: true, prefill, unit: planUnit })

  return [
    { name: '凭证按钮', code: buildVoucherMergeScript({ autoStart: false, unit: voucherCheckUnit }) },
    {
      name: '凭证检查',
      code: buildVoucherCheckScript({
        unit: voucherCheckUnit,
        ruleLibrary: voucherCheckRules
      })
    },
    { name: '自动生成凭证', code: buildAutoVoucherGenerateScript({ autoStart: false, ruleLibrary: autoVoucherGenerateRules }) },
    { name: '自动录入', code: buildAutoVoucherEntryScript({ autoStart: false }) },
    { name: '额度匹配', code: salaryQuotaMatchScript },
    { name: '自动送审', code: salarySendReviewScript },
    { name: '人员经费录入', code: salaryPlanInputScript }
  ]
}

export function usePortalAutomationInstall<TTab>(deps: {
  webviewMap: Map<string, PortalInstallWebview>
  portalAutomationInstallState: (tabId: string) => PortalAutomationInstallState
  findTabById: (id: string) => TTab | undefined
  isBusinessAutomationTab: (tab: TTab | undefined, liveUrl?: string) => boolean
}) {
  async function buildPortalAutomationScripts(tabId: string): Promise<PortalAutomationScript[] | null> {
    const state = deps.portalAutomationInstallState(tabId)
    if (state.payload?.token === state.payloadToken) return state.payload.scripts

    const token = state.payloadToken
    let pending = state.pendingPayload
    if (!pending || pending.token !== token) {
      pending = { token, promise: buildPortalAutomationScriptsUncached() }
      state.pendingPayload = pending
    }
    try {
      const scripts = await pending.promise
      // Unit/settings/salary change or tab disposal while the local reads were
      // pending: never inject the previous configuration into this webview.
      if (!deps.findTabById(tabId) || deps.portalAutomationInstallState(tabId) !== state ||
          state.payloadToken !== token) return null
      state.payload = { token, scripts, builtAt: Date.now() }
      return scripts
    } finally {
      if (state.pendingPayload === pending) state.pendingPayload = undefined
    }
  }

  async function installPortalAutomationScriptsNow(tabId: string): Promise<boolean> {
    const tab = deps.findTabById(tabId)
    const wv = deps.webviewMap.get(tabId)
    if (!wv) return false
    let liveUrl = ''
    try {
      liveUrl = wv.getURL()
    } catch {}
    if (!deps.isBusinessAutomationTab(tab, liveUrl)) return false

    const state = deps.portalAutomationInstallState(tabId)
    const token = state.payloadToken
    const stillCurrent = () => {
      const currentTab = deps.findTabById(tabId)
      if (!currentTab || deps.webviewMap.get(tabId) !== wv ||
          deps.portalAutomationInstallState(tabId) !== state || state.payloadToken !== token) return false
      try { return deps.isBusinessAutomationTab(currentTab, wv.getURL()) } catch { return false }
    }
    const scripts = await buildPortalAutomationScripts(tabId)
    if (!scripts || !stillCurrent()) return false

    let webContentsId: number
    try {
      webContentsId = wv.getWebContentsId()
    } catch (error) {
      console.warn('获取 webview webContentsId 失败，回退到顶层注入', error)
      for (const script of scripts) {
        try {
          if (!stillCurrent()) return false
          await wv.executeJavaScript(script.code)
        } catch (e) {
          console.warn(`${script.name}注入失败`, e)
        }
      }
      return true
    }

    let retryNeeded = false
    for (const script of scripts) {
      if (!stillCurrent()) return false
      let needsTopLevelFallback = false
      let installedThisScript = false
      try {
        const res = await window.salaryApi.execInAllPortalFrames(webContentsId, script.code)
        if (!stillCurrent()) return false
        const recovery = decidePortalAutomationRecovery(res)
        installedThisScript = !recovery.retry
        needsTopLevelFallback = recovery.fallbackTopLevel
        if (res.failedCount > 0) {
          console.warn(
            `${script.name}仅注入成功 ${res.count}/${res.totalCount} 个 frame，交给 safety pass 补装`
          )
        }
        if (needsTopLevelFallback) {
          console.warn(`${script.name}顶层 frame 未注入，执行顶层兜底：`, res.reason || '顶层执行失败')
        }
      } catch (error) {
        needsTopLevelFallback = true
        console.warn(`${script.name}跨 frame 注入异常，回退到顶层注入`, error)
      }
      if (needsTopLevelFallback) {
        try {
          if (!stillCurrent()) return false
          await wv.executeJavaScript(script.code)
          installedThisScript = true
        } catch (error) {
          console.warn(`${script.name}顶层注入失败`, error)
        }
      }
      if (!installedThisScript) retryNeeded = true
    }
    return retryNeeded
  }

  async function installPortalAutomationScripts(tabId: string): Promise<void> {
    const installState = deps.portalAutomationInstallState(tabId)
    if (installState.running) {
      installState.rerun = true
      await installState.task?.catch(() => {})
      return
    }
    installState.running = true
    const task = installPortalAutomationScriptsNow(tabId)
    installState.task = task
    let retryNeeded = false
    try {
      retryNeeded = await task
    } catch (error) {
      retryNeeded = true
      console.warn('一体化页面脚本安装异常，将延迟重试', error)
    } finally {
      installState.running = false
      installState.task = undefined
      if (!deps.findTabById(tabId) || deps.portalAutomationInstallState(tabId) !== installState) return
      if (installState.rerun) {
        installState.rerun = false
        schedulePortalAutomationInstall(tabId, 500, false)
      } else if (retryNeeded) {
        if (
          installState.retryAttempt < PORTAL_AUTOMATION_RETRY_DELAYS_MS.length &&
          deps.findTabById(tabId)
        ) {
          const delayMs = PORTAL_AUTOMATION_RETRY_DELAYS_MS[installState.retryAttempt]
          installState.retryAttempt += 1
          schedulePortalAutomationInstall(tabId, delayMs, false)
        } else {
          installState.safetyPassPending = false
        }
      } else if (installState.safetyPassPending && deps.findTabById(tabId)) {
        installState.safetyPassPending = false
        schedulePortalAutomationInstall(tabId, PORTAL_AUTOMATION_SAFETY_DELAY_MS, false)
      } else {
        installState.retryAttempt = 0
      }
    }
  }

  function schedulePortalAutomationInstall(
    tabId: string,
    delayMs = 600,
    resetRetryBudget = true,
    reuseRecentPayload = false
  ): void {
    if (!deps.findTabById(tabId)) return
    const state = deps.portalAutomationInstallState(tabId)
    if (resetRetryBudget) {
      state.retryAttempt = 0
      state.safetyPassPending = true
      // DOM-ready/finish/frame-finish often describe the same load. Reuse
      // only a current, recent payload; explicit config invalidation and
      // new-document start invalidate the version regardless of the age.
      if (!reuseRecentPayload || (state.payload && Date.now() - state.payload.builtAt > 15_000)) {
        state.payloadToken += 1
        state.payload = undefined
      }
    }
    const now = Date.now()
    if (state.firstQueuedAt === undefined) state.firstQueuedAt = now
    const boundedDelayMs = boundedPortalAutomationDelay(delayMs, state.firstQueuedAt, now)
    if (state.timer !== undefined) window.clearTimeout(state.timer)
    state.timer = window.setTimeout(() => {
      state.timer = undefined
      state.firstQueuedAt = undefined
      void installPortalAutomationScripts(tabId)
    }, boundedDelayMs)
  }

  return {
    schedulePortalAutomationInstall,
    installPortalAutomationScripts,
    buildPortalAutomationScripts
  }
}
