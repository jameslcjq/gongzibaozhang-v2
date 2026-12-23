<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { watchSyncDataRefresh } from '../syncDataRefresh'
import {
  Close,
  Download,
  Link,
  Plus,
  Refresh
} from '@element-plus/icons-vue'
import {
  describeWebviewState,
  pushLogTime,
  sleep,
  stepDetail,
  stepKindLabel,
  usePushLog,
  withTimeout,
  type PushLogEntry,
  type PushLogLevel
} from '../integration/usePushLog'
import {
  usePortalAutomationInstall,
  type PortalAutomationInstallState
} from '../integration/usePortalAutomationInstall'
import {
  buildSalaryExportScript,
  buildSalaryExportFeedbackScript
} from '../integration/salaryExportScript'
import {
  buildBudgetProjectCodeScript,
  type BudgetProjectCodeResult,
  type BudgetProjectCodeTargetUnit
} from '../integration/budgetProjectCodeScript'
import { buildSalaryPeriodProbeScript, reconcileSalaryPeriod, localInitializationPeriod } from '../integration/portalSalaryPeriod'
import { formatSalaryPeriod, type SalaryPeriod } from '@shared/salaryPeriod'
import { buildSalarySendReviewScript } from '../integration/salarySendReviewScript'
import { buildSalarySystemImportScript } from '../integration/salarySystemImportScript'
// 预算 xls 改成被动模式：用户在内网手动点导出，文件按"人员信息"名字拦截 → 预览确认后入库
import { buildPushInsuranceScript } from '../integration/pushInsuranceScript'
import { buildPushVoucherScript } from '../integration/pushVoucherScript'
import {
  pendingPushAutomation,
  pendingPushQueue,
  pushInProgress,
  type PushQueueAutomation,
  type PushStep,
  type SalarySystemImportPushStep
} from '../integration/insurancePushQueue'
import { appendPushLogLine, openPushLogFolder } from '../integration/pushLogger'
import { consumeSalaryBlockedPushFlag } from '../integration/integratedPushController'
import { createPushStatusAggregation } from '../integration/pushStatusAggregation'
import { internalToolsEnabled } from '../internalToolsMode'
import { buildPortalDiagnosticsScript } from '../integration/portalDiagnosticsScript'
import {
  buildIntegrationPushPreflightScript,
  type IntegrationPushPreflightResult,
  type IntegrationPushPreflightUnit
} from '../integration/integrationPushPreflightScript'
import type {
  IntegratedSalaryInitializationResult,
  MonthlyPayrollPushFileOutcome,
  MonthlyPayrollPushStatus,
  SalaryQuotaMatchLocalSummary,
  UnitSettings
} from '@shared/types'
import {
  EXTERNAL_SITE_DEFS,
  defaultExternalSiteUrls,
  externalSitePartition,
  type ExternalSiteDef,
  type ExternalSiteUrls
} from '@shared/externalSites'
import { isAllowedPortalUrl, PORTAL_HOST } from '@shared/portalHost'
import {
  boundedPortalAutomationDelay,
  decidePortalAutomationRecovery,
  PORTAL_AUTOMATION_RETRY_DELAYS_MS,
  PORTAL_AUTOMATION_SAFETY_DELAY_MS
} from '@shared/portalAutomationInstall'
import {
  businessPortalKeySuffix,
  buildPortalPartition,
  normalizePortalUnitCode,
  reviewPortalKeySuffix,
  type PortalKeySuffix
} from '../integration/portalSession'

const props = defineProps<{
  active?: boolean
  refreshKey?: number
}>()

const portalUrl = `http://${PORTAL_HOST}/portal/login`
const showInternalTools = internalToolsEnabled

onMounted(() => {
  void loadExternalSiteUrls()
})

type SalaryExportFile = {
  filename: string
  base64: string
  size: number
  agency: string
  saltype: string
  salbatch: string
}
type SalaryExportSkip = { agency: string; saltype: string; salbatch: string; reason: string }
type SalaryExportFail = { agency: string; saltype: string; salbatch: string; reason: string }
type SalaryExportScriptResult =
  | {
      ok: true
      files: SalaryExportFile[]
      skipped: SalaryExportSkip[]
      failed: SalaryExportFail[]
    }
  | { ok: false; error: string }

type PortalWebview = HTMLElement & {
  executeJavaScript: (code: string) => Promise<unknown>
  getURL: () => string
  getTitle?: () => string
  getWebContentsId: () => number
  reload: () => void
  loadURL: (url: string) => Promise<void>
  src: string
}

type WebviewNewWindowEvent = {
  url: string
  frameName?: string
  disposition?: string
  preventDefault?: () => void
}

type Tab = {
  id: string
  title: string
  url: string
  loading: boolean
  partition: string
  keySuffix?: PortalKeySuffix
  keyRole?: string
  keySerial?: string
  fixedKey?: boolean
  /** 非持久化分区：关闭标签后，下一次新开不会复用此登录态。 */
  temporaryBudgetKey?: boolean
  keepTitle?: boolean
}

const businessKeySuffix = businessPortalKeySuffix
const reviewKeySuffix = reviewPortalKeySuffix
const portalPartitionPrefix = window.salaryApi.appInstance.portalPartitionPrefix
const portalUnitCode = ref('')

function portalKeySerial(suffix: PortalKeySuffix): string {
  return portalUnitCode.value ? `${portalUnitCode.value}-${suffix}` : suffix
}

function portalPartition(suffix: PortalKeySuffix): string {
  return buildPortalPartition(portalPartitionPrefix, portalUnitCode.value, suffix)
}

function portalKeyRole(suffix: PortalKeySuffix): string {
  return suffix === businessKeySuffix ? '业务操作' : '审核'
}

function portalKeyTitle(suffix: PortalKeySuffix): string {
  return `${portalKeyRole(suffix)} ${portalKeySerial(suffix)}`
}

const webviewMap = new Map<string, PortalWebview>()
const portalAutomationInstallStates = new Map<string, PortalAutomationInstallState>()

function portalAutomationInstallState(tabId: string): PortalAutomationInstallState {
  let state = portalAutomationInstallStates.get(tabId)
  if (!state) {
    state = { retryAttempt: 0, safetyPassPending: false, running: false, rerun: false, payloadToken: 0 }
    portalAutomationInstallStates.set(tabId, state)
  }
  return state
}

function clearPortalAutomationInstallState(tabId: string): void {
  const state = portalAutomationInstallStates.get(tabId)
  if (state?.timer !== undefined) window.clearTimeout(state.timer)
  portalAutomationInstallStates.delete(tabId)
}

function bindWebview(id: string) {
  return (el: unknown): void => {
    if (el) webviewMap.set(id, el as PortalWebview)
    else webviewMap.delete(id)
  }
}

let tabSeq = 0
function nextTabId(): string {
  tabSeq += 1
  return `tab-${Date.now().toString(36)}-${tabSeq}`
}

function buildPortalKeyTab(suffix: PortalKeySuffix): Tab {
  return {
    id: nextTabId(),
    title: portalKeyTitle(suffix),
    url: portalUrl,
    loading: true,
    partition: portalPartition(suffix),
    keySuffix: suffix,
    keyRole: portalKeyRole(suffix),
    keySerial: portalKeySerial(suffix),
    fixedKey: true
  }
}

function buildPortalKeyTabs(activeSuffix: PortalKeySuffix = businessKeySuffix): Tab[] {
  const suffixes: PortalKeySuffix[] =
    activeSuffix === reviewKeySuffix ? [businessKeySuffix, reviewKeySuffix] : [businessKeySuffix]
  return suffixes.map((suffix) => buildPortalKeyTab(suffix))
}

const tabs = ref<Tab[]>(buildPortalKeyTabs())
const activeTabId = ref<string>(tabs.value[0].id)
const salaryExporting = ref(false)
// 预算 xls 改成被动模式：不再有 toolbar 按钮、不模拟点击、不自动跳转。
// 用户在内网手动点系统的导出按钮 → main 进程 will-download 按文件名 "人员信息"
// 判定为预算文件 → 落入 预算导出/ 子目录 → 立即调 budgetExcelImport 入库。

const activeTab = computed<Tab | undefined>(() =>
  tabs.value.find((t) => t.id === activeTabId.value)
)
function activeWebview(): PortalWebview | undefined {
  return webviewMap.get(activeTabId.value)
}

function isBusinessPartition(partition?: string): boolean {
  return partition === portalPartition(businessKeySuffix)
}

function isBusinessAutomationTab(tab: Tab | undefined, liveUrl?: string): boolean {
  if (!tab) return false
  if (!isBusinessPartition(tab.partition)) return false
  const url = liveUrl || tab.url || ''
  if (!isAllowedPortalUrl(url)) return false
  if (tab.fixedKey && tab.keySuffix === businessKeySuffix) return true
  if (tab.temporaryBudgetKey) return false
  // 2026-07-21 门户升级（江苏财政统一门户 apaas 壳）后，点应用卡片会 window.open 弹出业务首页
  // businessHome_JS.html，弹窗被主进程转成无 fixedKey 的普通页签，工资/凭证/用款计划等业务页
  // 全部住在这些弹窗页签的 iframe 里。同业务分区且仍在门户站点内的页签必须一并注入，
  // 否则所有注入按钮都到不了业务页面。
  return true
}

function findPortalKeyTabId(suffix: PortalKeySuffix): string | null {
  return tabs.value.find((tab) => tab.keySuffix === suffix)?.id || null
}

function openPortalKeyTab(suffix: PortalKeySuffix, makeActive = true): string {
  const existing = findPortalKeyTabId(suffix)
  if (existing) {
    if (makeActive) activeTabId.value = existing
    return existing
  }
  const tab = buildPortalKeyTab(suffix)
  tabs.value.push(tab)
  if (makeActive) activeTabId.value = tab.id
  return tab.id
}

async function ensurePortalKeyWebview(
  suffix: PortalKeySuffix,
  maxWait = 30000
): Promise<PortalWebview | undefined> {
  let tabId = findPortalKeyTabId(suffix)
  if (!tabId) {
    tabId = openPortalKeyTab(suffix, true)
  }
  if (!tabId) return undefined
  activateTab(tabId)
  return waitForWebview(tabId, maxWait)
}

async function ensureBusinessWebview(maxWait = 30000): Promise<PortalWebview | undefined> {
  return ensurePortalKeyWebview(businessKeySuffix, maxWait)
}

async function preferredBusinessWebview(maxWait = 30000): Promise<PortalWebview | undefined> {
  // 自动化永远回到固定的 0101 业务操作页，不能随当前激活标签运行。
  // 普通新页和临时预算 Key 页即使同域名，也绝不作为自动化目标。
  return ensureBusinessWebview(maxWait)
}

async function waitForWebview(tabId: string, maxWait = 30000): Promise<PortalWebview | undefined> {
  const deadline = Date.now() + maxWait
  while (Date.now() < deadline) {
    const wv = webviewMap.get(tabId)
    if (wv) {
      try {
        wv.getWebContentsId()
        return wv
      } catch {}
    }
    await new Promise((resolve) => window.setTimeout(resolve, 250))
  }
  return webviewMap.get(tabId)
}

function findTabById(id: string): Tab | undefined {
  return tabs.value.find((t) => t.id === id)
}

function findTabByWebContentsId(webContentsId: number): Tab | undefined {
  for (const [id, wv] of webviewMap.entries()) {
    try {
      if (wv.getWebContentsId() === webContentsId) return findTabById(id)
    } catch {}
  }
  return undefined
}

function activateTab(id: string): void {
  if (!findTabById(id)) return
  activeTabId.value = id
  schedulePortalAutomationInstall(id, 250, true, true, true)
}

function openNewTab(
  url: string,
  makeActive = true,
  options: {
    partition?: string
    title?: string
    fixedKey?: boolean
    temporaryBudgetKey?: boolean
    keepTitle?: boolean
  } = {}
): string {
  const id = nextTabId()
  tabs.value.push({
    id,
    title: options.title || '新页签',
    url,
    loading: true,
    partition: options.partition || activeTab.value?.partition || portalPartition('0101'),
    fixedKey: options.fixedKey,
    temporaryBudgetKey: options.temporaryBudgetKey,
    keepTitle: options.keepTitle
  })
  if (makeActive) activeTabId.value = id
  return id
}

// 外部政务站点（人社/公积金）：各自独立 persist 分区，重复点击复用已有页签。
// 站点内手动导出的 Excel 由主进程 will-download 拦截，落「数据导入\下载待识别」。
const externalSiteDefs = EXTERNAL_SITE_DEFS
const externalSiteUrls = ref<ExternalSiteUrls>(defaultExternalSiteUrls())

function findExternalSiteTabId(def: ExternalSiteDef): string | null {
  const partition = externalSitePartition(def.key)
  return tabs.value.find((tab) => tab.partition === partition)?.id || null
}

function openExternalSiteTab(def: ExternalSiteDef): void {
  const existing = findExternalSiteTabId(def)
  if (existing) {
    activateTab(existing)
    return
  }
  const url = externalSiteUrls.value[def.key] || def.defaultUrl
  openNewTab(url, true, {
    partition: externalSitePartition(def.key),
    title: def.name,
    keepTitle: true
  })
}

async function loadExternalSiteUrls(): Promise<void> {
  try {
    externalSiteUrls.value = await window.salaryApi.getExternalSiteUrls()
  } catch (error) {
    console.warn('读取外部站点网址失败，使用默认网址', error)
  }
}

function resetToPortalKeyTabs(activeSuffix: PortalKeySuffix = '0101'): void {
  webviewMap.clear()
  tabs.value = buildPortalKeyTabs(activeSuffix)
  const active = tabs.value.find((tab) => tab.keySuffix === activeSuffix) || tabs.value[0]
  activeTabId.value = active.id
}

function closeTab(id: string): void {
  const idx = tabs.value.findIndex((t) => t.id === id)
  if (idx < 0) return
  if (tabs.value[idx].fixedKey) return
  clearPortalAutomationInstallState(id)
  webviewMap.delete(id)
  if (tabs.value.length === 1) {
    // 不能没有标签，回到默认 0101 业务操作登录页。
    resetToPortalKeyTabs()
    return
  }
  tabs.value.splice(idx, 1)
  if (activeTabId.value === id) {
    const fallback = tabs.value[Math.max(0, idx - 1)] || tabs.value[0]
    activeTabId.value = fallback.id
  }
}

function temporaryBudgetPartition(tabId: string): string {
  const unit = portalUnitCode.value || 'unit'
  // 不使用 persist: 前缀。每次都生成新名称，因此 Cookie、localStorage、IndexedDB、Token
  // 与任何既有页签完全隔离；关闭后也不会被下次新开的预算页复用。
  return `budget-key-${unit}-${tabId}`
}

function openTemporaryBudgetKeyTab(): void {
  const id = nextTabId()
  tabs.value.push({
    id,
    title: '预算 Key（临时）',
    url: portalUrl,
    loading: true,
    partition: temporaryBudgetPartition(id),
    temporaryBudgetKey: true,
    keepTitle: true
  })
  activeTabId.value = id
  ElMessage.info('已新开独立预算页，请使用预算 Key 登录；关闭该页后，下次打开需要重新登录')
}

async function loadPortalUnitSettings(): Promise<void> {
  let settings: UnitSettings | null = null
  try {
    settings = await window.salaryApi.getUnitSettings()
  } catch (error) {
    console.warn('读取单位设置失败，继续使用通用 Key 标签', error)
  }
  const nextCode = normalizePortalUnitCode(settings?.unitImportCode)
  if (!nextCode || nextCode === portalUnitCode.value) {
    refreshFixedKeyTabTitles()
    return
  }

  const activeSuffix = activeTab.value?.keySuffix || '0101'
  const onlyFixedKeyTabs = tabs.value.every((tab) => tab.fixedKey)
  portalUnitCode.value = nextCode
  if (onlyFixedKeyTabs) {
    resetToPortalKeyTabs(activeSuffix)
  } else {
    refreshFixedKeyTabTitles()
  }
}

function refreshFixedKeyTabTitles(): void {
  for (const tab of tabs.value) {
    if (!tab.fixedKey || !tab.keySuffix) continue
    tab.keySerial = portalKeySerial(tab.keySuffix)
    tab.keyRole = portalKeyRole(tab.keySuffix)
    tab.title = portalKeyTitle(tab.keySuffix)
  }
}

// ---------------------------------------------------------------------------
// webview 事件
// ---------------------------------------------------------------------------
// 注：webview 标签的 @new-window 在带 allowpopups 时只是通知用，无法真正阻止默认弹窗。
// 我们改在主进程 setWindowOpenHandler 拦截、通过 IPC 推给宿主开新标签 —— 见 onMounted。

// 兼容：万一某些版本/路径还是触发了 @new-window，也把它接住
function onNewWindow(tabId: string, event: WebviewNewWindowEvent): void {
  event.preventDefault?.()
  if (shouldSuppressPopupTab()) {
    if (event.url && event.url !== 'about:blank') {
      logPush(currentPushRunId, 'info', '准备', `已拦截推送中弹出的新窗口（避免开一堆标签）：${String(event.url).slice(0, 100)}`)
    }
    return
  }
  if (event.url && event.url !== 'about:blank') {
    openNewTab(event.url, true, { partition: findTabById(tabId)?.partition })
  }
}

// 主进程通过 IPC 通知"webview 内有弹窗请求"
let stopOpenTabListener: (() => void) | null = null
let stopDownloadDoneListener: (() => void) | null = null
let stopRecorderDevTools: (() => void) | null = null
// 保险/凭证推送队列：MonthlyPayrollPage 把多步任务塞进 pendingPushQueue。
const processingPushQueue = ref(false)

// ---------------------------------------------------------------------------
// 推送过程日志：把"切模块 / 等页面 / 上传 / 回写状态"每一步显式记录下来，
// 让"点了推送没跳转"从黑盒变成可定位。注意：这里只做可观察性，不改导航逻辑。
// ---------------------------------------------------------------------------
const pushRunLog = ref<PushLogEntry[]>([])
const pushPanelOpen = ref(false)
// 推送进度（面板顶部进度条用）：让用户点完按钮一跳过来就能看到"已经开始、第几步"
const pushTotalSteps = ref(0)
const pushCompletedSteps = ref(0)
const pushCurrentLabel = ref('')
const pushProgressPct = computed(() =>
  pushTotalSteps.value > 0
    ? Math.min(100, Math.round((pushCompletedSteps.value / pushTotalSteps.value) * 100))
    : 0
)
let pushRunSeq = 0
let pushLogSeq = 0
let currentPushRunId = 0
// 实时 console 流已为某个阶段落过脚本日志时，该阶段结束时就不再重复 dump trace
const liveTraceKeys = new Set<string>()
// 推送期间（及结束后短暂宽限）抑制"弹窗转新标签"：自动化点门户菜单会被当成新窗口弹出，
// 而推送本身用页内 iframe 完成、并不需要这些弹窗，否则会开出一堆无用标签页。
let suppressPopupsUntil = 0

function shouldSuppressPopupTab(): boolean {
  return pushInProgress.value || Date.now() < suppressPopupsUntil
}

const {
  logPush,
  logStepTrace,
  maybeLogStepTrace,
  revealPushLogFolder,
  clearPushLog,
  copyPushLog
} = usePushLog({
  pushRunLog,
  pushPanelOpen,
  liveTraceKeys
})

// 单步注入脚本的最长执行时间。超时即判失败并抛出，确保 processingPushQueue 能在 finally 里复位，
// 避免页面跳转导致 executeJavaScript 永不 resolve 而把整条推送队列（含后续保险/工资）永久卡死。
const PUSH_SCRIPT_TIMEOUT_MS = 180000
const DIRECT_PAYMENT_SYNC_TIMEOUT_MS = 120000

// 单步失败后自动重试前的等待，给页面/iframe 一点"焐热"时间，把"第一遍常失败、第二遍就行"的冷启动自动化掉。
// 最多尝试 3 次（即首次 + 自动重试 2 次）。
const RETRY_DELAY_MS = 5000
const MAX_STEP_ATTEMPTS = 3

// 轮询一句无害脚本，直到 webview 真正挂载且 dom-ready，注入才不会报
// "The WebView must be attached to the DOM and the dom-ready event emitted..."。
// 页面跳转/重定向期间 executeJavaScript 会抛错或卡住，这里逐次重试直到就绪或超时。
async function waitForWebviewReady(wv: PortalWebview, timeoutMs = 60000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      await withTimeout(wv.executeJavaScript('1'), 3000, 'probe')
      return true
    } catch {
      await sleep(800)
    }
  }
  return false
}

async function execStepScript(
  wv: PortalWebview,
  code: string,
  label: string,
  timeoutMs = PUSH_SCRIPT_TIMEOUT_MS
): Promise<unknown> {
  // 先确保页面就绪，避免在页面跳转/重载途中注入而直接失败
  if (!(await waitForWebviewReady(wv, 60000))) {
    throw new Error(`${label}：一体化页面未就绪（webview 仍在加载/跳转），已停止本步`)
  }
  return withTimeout(
    wv.executeJavaScript(code),
    timeoutMs,
    `${label}脚本执行超时（${Math.round(timeoutMs / 1000)}s，可能页面发生跳转导致上下文丢失），已停止本步`
  )
}

async function runOneStep(
  wv: PortalWebview,
  step: PushStep,
  runId = currentPushRunId
): Promise<void> {
  if (step.kind === 'insurance') {
    ElMessage.info(`【保险】开始：${step.label}（${step.records.length} 条）`)
    const verifyHint = `请到一体化「直接支付外部数据」核对是否已有这 ${step.records.length} 条，确认没有再手动重推，避免重复支付`
    let r: { ok: boolean; outcome?: 'failed' | 'unknown'; submitted?: boolean; rejected?: boolean; reason?: string; recordCount?: number; trace?: string[]; traceText?: string }
    try {
      r = (await execStepScript(wv, buildPushInsuranceScript(step.records), '保险')) as typeof r
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      // 页面没就绪时脚本没有注入，可以重来；超时/页面跳转时记录可能已经提交。
      if (message.includes('页面未就绪')) throw retryableError(message)
      throw unknownOutcomeError(`保险推送结果不明（${message}），已停止自动重试。${verifyHint}`)
    }
    maybeLogStepTrace(runId, '保险', r?.trace, r?.traceText)
    if (r?.ok) {
      ElMessage.success(`✅ 保险已推送 ${r.recordCount} 条 / ${step.label}`)
    } else if (r?.outcome === 'unknown') {
      // 保险是新增导入：已提交后说不清结果时再推一次就会多出一份待支付记录。
      throw unknownOutcomeError(`保险推送结果不明（${r.reason || '未知错误'}），已停止自动重试。${verifyHint}`)
    } else if (r?.rejected) {
      throw noRetryError(`保险推送被门户拒绝：${r?.reason || '未知错误'}`)
    } else if (r?.submitted === false) {
      throw retryableError(`保险推送失败（尚未提交）：${r?.reason || '未知错误'}`)
    } else {
      throw unknownOutcomeError(`保险推送结果不明（${r?.reason || '未知错误'}），已停止自动重试。${verifyHint}`)
    }
  } else if (step.kind === 'voucher') {
    ElMessage.info(`【凭证】开始：${step.label}（${step.fileName}）`)
    const verifyHint = '请先到一体化账务「凭证列表」核实是否已生成对应凭证，确认未生成再手动重推，避免重复记账'
    let r: { ok: boolean; outcome?: 'failed' | 'unknown'; submitted?: boolean; rejected?: boolean; reason?: string; trace?: string[]; traceText?: string }
    try {
      r = (await execStepScript(
        wv,
        buildPushVoucherScript(step.fileName, step.fileBase64, step.label, {
          unitFullName: step.targetUnitFullName,
          unitImportCode: step.targetUnitImportCode
        }),
        '凭证'
      )) as typeof r
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (message.includes('页面未就绪')) throw retryableError(message)
      throw unknownOutcomeError(`凭证推送结果不明（${message}），已停止自动重试。${verifyHint}`)
    }
    maybeLogStepTrace(runId, '凭证', r?.trace, r?.traceText)
    if (r?.ok) {
      ElMessage.success(`✅ 凭证已导入 / ${step.label}`)
    } else if (r?.outcome === 'unknown') {
      throw unknownOutcomeError(`凭证推送结果不明（${r.reason || '未知错误'}），已停止自动重试。${verifyHint}`)
    } else if (r?.rejected) {
      throw noRetryError(`凭证推送被门户拒绝：${r?.reason || '未知错误'}`)
    } else if (r?.submitted === false) {
      throw retryableError(`凭证推送失败（尚未上传）：${r?.reason || '未知错误'}`)
    } else {
      throw unknownOutcomeError(`凭证推送结果不明（${r?.reason || '未知错误'}），已停止自动重试。${verifyHint}`)
    }
  } else if (step.kind === 'salary-system-import') {
    await runSalarySystemImportStep(wv, step, runId)
  }
}

const SALARY_IMPORT_STEP_NAMES: Record<SalarySystemImportPushStep['fileKind'], string> = {
  salary: '工资导入',
  'retired-salary': '退休房补变动',
  backpay: '补发工资',
  'retired-backpay': '退休补发'
}

/** 带这个标记的错误不走自动重试：追加导入类请求结果不明或被业务拒绝时不得自动重传。 */
function noRetryError(message: string): Error {
  return Object.assign(new Error(message), { noRetry: true })
}

/** 仅在明确确认请求尚未发出（如页面未就绪、尚未提交）时允许自动重试。 */
function retryableError(message: string): Error {
  return Object.assign(new Error(message), { retryable: true })
}

/** 请求已发出但结果不明：停止自动重试并回写“待人工核实（unknown）”状态。 */
function unknownOutcomeError(message: string): Error {
  return Object.assign(new Error(message), { noRetry: true, outcome: 'unknown' as const })
}

async function runSalarySystemImportStep(
  wv: PortalWebview,
  step: SalarySystemImportPushStep,
  runId: number
): Promise<void> {
  const name = SALARY_IMPORT_STEP_NAMES[step.fileKind] ?? (step.mode === 'backpay' ? '补发工资' : '工资导入')
  // 工资走后台接口推送（不跳转页面），明确告知用户，避免被当成"没反应"。
  ElMessage.info(`【${name}】后台接口推送（无需跳转页面）：${step.label}（${step.fileName}）`)
  let filterUnitName = ''
  let filterUnitCode = ''
  try {
    const unit = await window.salaryApi.getUnitSettings()
    filterUnitName = (unit.unitFullName || '').trim()
    filterUnitCode = (unit.unitImportCode || '').trim()
  } catch (error) {
    // 读不到单位设置时交给一体化单位列表判断；只执行一次，绝不因为失败换参数再传一遍。
    console.warn('读取单位设置失败，继续由一体化单位列表判断', error)
  }
  let r: SalarySystemImportResult | undefined
  try {
    r = (await execStepScript(
      wv,
      buildSalarySystemImportScript({
        mode: step.mode,
        file: {
          fileName: step.fileName,
          base64: step.fileBase64,
          size: step.fileSize
        },
        filterUnitName,
        filterUnitCode,
        periodConfirmed: step.periodConfirmed,
        year: step.year,
        month: step.month,
        batchCode: step.batchCode
      }),
      name
    )) as SalarySystemImportResult | undefined
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    // 页面没就绪时脚本根本没注入，可以重来；超时/页面跳转时请求可能已经发出。
    const notInjected = message.includes('页面未就绪')
    const outcome: MonthlyPayrollPushFileOutcome = step.mode === 'backpay' && !notInjected ? 'unknown' : 'failed'
    await recordSalaryImportFileResult(runId, step, outcome, message)
    if (outcome === 'unknown') {
      throw unknownOutcomeError(`${name}上传结果不明（${message}）。补发在一体化里是累加的，已停止自动重试，请到一体化核实是否已导入`)
    }
    throw notInjected ? retryableError(message) : error
  }
  maybeLogStepTrace(runId, name, r?.trace, r?.traceText)
  if (r?.ok) {
    await recordSalaryImportFileResult(runId, step, 'success', '')
    ElMessage.success(`✅ ${name}已导入 / ${step.label}`)
    return
  }
  // 只有补发是累加导入，结果不明才不能重来；工资变动是"设成某个值"，传两次无害，照常自动重试。
  const outcome: MonthlyPayrollPushFileOutcome = step.mode === 'backpay' && r?.outcome === 'unknown' ? 'unknown' : 'failed'
  await recordSalaryImportFileResult(runId, step, outcome, r?.message || '未知错误')
  const message = `${name}失败：${r?.message || '未知错误'}`
  if (r?.periodMismatch) throw noRetryError(message)
  throw outcome === 'unknown' ? unknownOutcomeError(message) : new Error(message)
}

async function recordSalaryImportFileResult(
  runId: number,
  step: SalarySystemImportPushStep,
  outcome: MonthlyPayrollPushFileOutcome,
  message: string
): Promise<void> {
  if (!step.runId) return
  try {
    await window.salaryApi.recordMonthlyPayrollPushFileResult(step.runId, {
      kind: step.fileKind,
      fileName: step.fileName,
      salaryType: step.salaryType,
      outcome,
      message: message || undefined,
      rowKeys: step.mode === 'backpay' ? step.rowKeys : undefined,
      at: new Date().toISOString()
    })
    logPush(runId, outcome === 'success' ? 'info' : 'warn', '结果回写', `${step.fileName} → ${outcome}`)
  } catch (error) {
    // 回写失败不中断推送，但必须留在推送日志里：补发防重复靠这条记录。
    logPush(
      runId,
      'err',
      '结果回写',
      `${step.fileName} 的推送结果（${outcome}）保存失败：${error instanceof Error ? error.message : String(error)}，请到一体化核实，避免重复补发`
    )
  }
}

async function markPushStatus(step: PushStep, status: MonthlyPayrollPushStatus): Promise<void> {
  if (step.kind === 'voucher' && step.schoolHireOutputId) {
    if (status !== 'queued' && status !== 'success' && status !== 'failed' && status !== 'unknown') throw new Error('校聘推送状态无效')
    await window.salaryApi.setTemporaryPayrollVoucherPush({ outputId: step.schoolHireOutputId, attemptId: step.schoolHireAttemptId, status })
    logPush(currentPushRunId, 'info', '状态回写', `校聘凭证 → ${status}（输出 ${step.schoolHireOutputId}）`)
    return
  }

  if (!('runId' in step) || !('pushTarget' in step) || !step.runId || !step.pushTarget) return
  const targetText =
    step.pushTarget === 'voucher' ? '凭证' : step.pushTarget === 'salary' ? '工资' : '保险'
  try {
    await window.salaryApi.updateMonthlyPayrollPushStatus(step.runId, step.pushTarget, status)
    // 回写留痕：内网排查"推送成功但状态仍是待推送"，必须能在推送日志里看到每次状态写入。
    logPush(currentPushRunId, 'info', '状态回写', `${targetText} → ${status}（记录 ${step.runId}）`)
  } catch (error) {
    // 回写失败绝不中断推送，但必须落推送日志可见（console.warn 在内网机器上看不到）。
    logPush(
      currentPushRunId,
      'warn',
      '状态回写',
      `${targetText} 状态(${status})回写失败：${error instanceof Error ? error.message : String(error)}`
    )
  }
}

function moduleTabTitle(target: 'budget' | 'accounting'): string {
  return target === 'accounting' ? '核算凭证推送' : '预算执行推送'
}

function collectInsuranceUnits(steps: PushStep[]): IntegrationPushPreflightUnit[] {
  const map = new Map<string, IntegrationPushPreflightUnit>()
  for (const step of steps) {
    if (step.kind !== 'insurance') continue
    for (const record of step.records) {
      const code = String(record.agency_code || '').trim()
      const name = String(record.agency_code_name || '').trim()
      const key = `${code}|${name}`
      if (code || name) map.set(key, { code, name })
    }
  }
  return Array.from(map.values())
}

async function runPushPreflight(wv: PortalWebview, steps: PushStep[]): Promise<boolean> {
  // 真正注入前先在一体化页面核对单位和目标模块，防止把文件推到错误单位或错误页面。
  const needsSalary = steps.some((step) => step.kind === 'salary-system-import')
  const needsInsurance = steps.some((step) => step.kind === 'insurance')
  const needsVoucher = steps.some((step) => step.kind === 'voucher')
  let unitFullName = ''
  let unitImportCode = ''

  try {
    const unit = await window.salaryApi.getUnitSettings()
    unitFullName = (unit.unitFullName || '').trim()
    unitImportCode = (unit.unitImportCode || '').trim()
  } catch (error) {
    ElMessage.error(`读取单位设置失败：${error instanceof Error ? error.message : String(error)}`)
    return false
  }

  let result: IntegrationPushPreflightResult | undefined
  try {
    result = (await execStepScript(
      wv,
      buildIntegrationPushPreflightScript({
        unitFullName,
        unitImportCode,
        needsSalary,
        needsInsurance,
        needsVoucher,
        insuranceUnits: collectInsuranceUnits(steps)
      }),
      '推送前检测',
      25000
    )) as IntegrationPushPreflightResult | undefined
  } catch (error) {
    const errMsg = error instanceof Error ? error.message : String(error)
    await ElMessageBox.alert(errMsg, '推送前检测', {
      type: 'error',
      confirmButtonText: '知道了'
    })
    return false
  }

  if (result?.ok) {
    const agency = result.matchedAgency
    ElMessage.success(
      agency
        ? `推送前检测通过：${agency.agency_code} ${agency.agency_name}`
        : result.message || '推送前检测通过'
    )
    return true
  }

  const details = result?.details?.filter(Boolean) ?? []
  await ElMessageBox.alert(
    [result?.message || '一体化推送前检测未通过', ...details].join('\n'),
    '推送前检测',
    { type: 'error', confirmButtonText: '知道了' }
  )
  return false
}

async function readAutomationUnit(): Promise<{ code: string; name: string }> {
  const unit = await window.salaryApi.getUnitSettings()
  return {
    code: (unit.unitImportCode || '').trim(),
    name: (unit.unitFullName || '').trim()
  }
}

async function runAutomationSendReviewStep(
  wv: PortalWebview,
  runId: number,
  automation: PushQueueAutomation
): Promise<void> {
  pushCurrentLabel.value = '自动送审'
  logPush(runId, 'info', '自动送审', '读取系统设置单位和当月历史报表，准备自动匹配送审单位')

  const [localSummary, unit] = await Promise.all([
    window.salaryApi.getSalaryQuotaMatchLocalSummary(
      automation.runId ? { runId: automation.runId } : undefined
    ),
    readAutomationUnit()
  ])
  if (!unit.code) {
    logPush(runId, 'warn', '自动送审', '系统设置未配置单位编码，按当前登录单单位继续')
  }

  const result = (await execStepScript(
    wv,
    buildSalarySendReviewScript({
      localSummary,
      unit,
      periodConfirmed: automation.periodConfirmed,
      year: automation.year,
      month: automation.month,
      autoStart: true,
      headless: true,
      showPageButton: false,
      suppressAlert: true
    }),
    '自动送审',
    300000
  )) as SalarySendReviewResult | undefined
  maybeLogStepTrace(runId, '自动送审', result?.trace, result?.traceText)

  if (!result?.ok) {
    throw new Error(`自动送审失败：${result?.message || '未知错误'}`)
  }

  logPush(runId, 'ok', '自动送审', result.message || '自动送审完成')
  if (automation.runId) {
    // 送审完成落库：分两次报（先工资后社保）时，第二次“全部推送”据此跳过重复送审。
    try {
      await window.salaryApi.updateMonthlyPayrollReviewStatus(automation.runId, 'success')
      logPush(runId, 'info', '状态回写', `工资送审 → success（记录 ${automation.runId}）`)
    } catch (error) {
      logPush(
        runId,
        'warn',
        '状态回写',
        `工资送审状态回写失败：${error instanceof Error ? error.message : String(error)}`
      )
    }
  }
  ElMessage.success('自动送审完成')
}

async function runFullAutomationAfterPush(
  wv: PortalWebview,
  runId: number,
  automation: PushQueueAutomation,
  sourceSteps: PushStep[]
): Promise<void> {
  // 分两次报（先工资后社保）：工资送审此前已完成时跳过送审步骤，避免重复送审或
  // 因"[001]工资没有待送审数据"误报流水线失败。
  const sendReviewOrSkip = async (): Promise<void> => {
    if (automation.skipSendReview) {
      pushCurrentLabel.value = '自动送审'
      logPush(runId, 'ok', '自动送审', '工资送审此前已完成（记录已标记送审成功），本次跳过自动送审')
      ElMessage.info('工资已送审过，本次跳过自动送审')
      return
    }
    await runAutomationSendReviewStep(wv, runId, automation)
  }
  const pushedText = sourceSteps.length > 0 ? '推送已全部成功' : '无推送文件'
  logPush(runId, 'info', '流水线', `${automation.label}：${pushedText}，继续自动送审工资`)
  await sendReviewOrSkip()
  pushCompletedSteps.value += 1
}

async function checkSalaryQueuePeriod(
  wv: PortalWebview, steps: PushStep[], automation: PushQueueAutomation | null
): Promise<void> {
  const files = steps.filter((step): step is SalarySystemImportPushStep => step.kind === 'salary-system-import')
  const actions = automation && !automation.skipSendReview ? [...files, automation] : files
  if (!actions.length) return
  const target = { year: actions[0].year, month: Number(actions[0].month) }
  if (!Number.isInteger(target.year) || !Number.isInteger(target.month) || target.year < 2000 || target.year > 2099 ||
      target.month < 1 || target.month > 12 || actions.some(item => item.year !== target.year || Number(item.month) !== target.month)) {
    throw new Error('推送队列中的工资所属年月缺失或不一致。')
  }
  const observed = await wv.executeJavaScript(buildSalaryPeriodProbeScript()) as Partial<SalaryPeriod>
  reconcileSalaryPeriod(observed, target)
  if (observed.year && observed.month) return
  await ElMessageBox.confirm(
    `一体化未完整显示工资年月。请核对登录年度和工资信息维护月份，确认本批操作对应${formatSalaryPeriod(target)}。`,
    '核对工资期', { type: 'warning', confirmButtonText: '确认本批工资期', cancelButtonText: '停止推送' }
  )
  // 仅本批复用人工确认。各次操作仍读取门户，明确的年月冲突始终拦截。
  for (const action of actions) action.periodConfirmed = true
}

async function processPushQueue(): Promise<void> {
  // 推送串行执行；某一步失败则跳过该步、继续推其余，最后统一汇总成功/失败。
  if (processingPushQueue.value) return
  const queuedAutomation = pendingPushAutomation.value
  if (!pendingPushQueue.value.length && queuedAutomation?.mode !== 'full-auto') return
  processingPushQueue.value = true
  pushInProgress.value = true
  const runId = ++pushRunSeq
  currentPushRunId = runId
  liveTraceKeys.clear()
  const schoolHireCompleted = new Set<number>()
  const schoolHireSteps = pendingPushQueue.value.filter(step => step.kind === 'voucher' && step.schoolHireOutputId)
  try {
    const queuedSteps = pendingPushQueue.value.slice()
    const automation = queuedAutomation
    const isFullAutomation = automation?.mode === 'full-auto'
    const automationExtraSteps = isFullAutomation ? 1 : 0
    const isReviewOnly = isFullAutomation && queuedSteps.length === 0
    pushTotalSteps.value = queuedSteps.length + automationExtraSteps
    pushCompletedSteps.value = 0
    pushCurrentLabel.value = '启动中…'
    logPush(
      runId,
      'info',
      '准备',
      isReviewOnly
        ? '全自动流水线开始：无推送文件，直接自动送审工资'
        : isFullAutomation
        ? `全自动流水线开始：推送 ${queuedSteps.length} 步 + 自动送审`
        : `推送开始：共 ${queuedSteps.length} 步`
    )
    ElMessage.info(
      isReviewOnly
        ? '无推送文件，开始自动送审工资'
        : isFullAutomation
        ? `全自动流水线开始：推送 ${queuedSteps.length} 步后自动送审`
        : `一体化推送开始：共 ${queuedSteps.length} 步`
    )

    logPush(runId, 'info', '等待页面', '等待 0101 业务操作 webview 就绪 …')
    const wv = await ensureBusinessWebview(45000)
    if (!wv) {
      const msg = '0101 业务操作 webview 尚未就绪，推送任务已停止，请重新触发'
      logPush(runId, 'err', '等待页面', msg)
      ElMessage.error(msg)
      pendingPushQueue.value = []
      return
    }
    const state = describeWebviewState(wv)
    if (state.looksLikeLogin) {
      logPush(
        runId,
        'warn',
        '等待页面',
        `当前页面疑似登录页，可能无法跳转，请先登录一体化系统后再推送：${state.url}`
      )
    } else {
      logPush(runId, 'info', '等待页面', `当前页面：${state.url || '未知'}`)
    }

    if (queuedSteps.length > 0 && !(await runPushPreflight(wv, queuedSteps))) {
      const msg = isFullAutomation ? '推送前检测未通过，流水线已停止' : '推送前检测未通过，已停止推送'
      logPush(runId, 'err', '停止', msg)
      ElMessage.error(msg)
      pendingPushQueue.value = []
      return
    }

    try {
      await checkSalaryQueuePeriod(wv, queuedSteps, automation)
    } catch (error) {
      const message = error instanceof Error ? error.message : '未确认工资期，已停止推送。'
      logPush(runId, 'err', '核对工资期', message)
      ElMessage.error(message)
      pendingPushQueue.value = []
      return
    }

    const succeeded: string[] = []
    const failed: { name: string; msg: string }[] = []
	    const pushStatusAggregation = createPushStatusAggregation(queuedSteps)
    let stoppedMessage = ''
    // 用开工时的快照 queuedSteps 迭代，而不是边推边 shift 实时队列：
    // 推送途中 pendingPushQueue 若被响应式改动（页面切换/enqueue setTimeout/watcher 时序），
    // 实时 shift 会把最后一步吞掉——曾致「全部推送」最后一步「凭证」整步不推、
    // 状态停在待推送。先清空实时队列避免 onMounted/watcher 重复触发，再按快照逐步推。
    pendingPushQueue.value = []
    for (const step of queuedSteps) {
      const name = stepKindLabel(step)
      pushCurrentLabel.value = name
      try {
	        const queuedStatus = pushStatusAggregation.start(step)
	        if (step.kind === 'voucher' && step.schoolHireOutputId) await markPushStatus(step, 'queued')
	        else if (queuedStatus) await markPushStatus(step, queuedStatus)
        if (step.kind === 'salary-system-import') {
          logPush(runId, 'info', '上传', `${name}：后台接口推送，无需跳转页面`, '后台接口')
        } else {
          // 不再做外层模块切换：保险/凭证脚本内部会自己开模块并带 iframe 兜底；
          // 外层 ensureModuleTarget 只是重复点菜单，既慢（曾空耗 84-90s）又可能把页面切到导航中途、
          // 导致 webview 未就绪而整步失败。
          logPush(runId, 'info', '准备', `${name}：交由页面脚本自行导航到目标页（含 iframe 兜底）`)
        }
        // 自动重试：第一次常因页面/iframe 冷启动失败，等几秒重试，把"第二次才行"自动化
        let attempt = 0
        for (;;) {
          attempt++
          try {
            logPush(
              runId,
              'info',
              '上传',
              `${name}：开始执行${attempt > 1 ? `（自动第 ${attempt} 次）` : ''}（${stepDetail(step)}）`
            )
            await runOneStep(wv, step, runId)
            break
          } catch (stepError) {
            // 追加写入类步骤（凭证/保险/直接支付/补发）仅在明确确认尚未发出请求（retryable=true）时才自动重试；
            // 任何结果不明、超时或未标可重试异常均立即停止自动重试，杜绝重复支付与重复记账。
            const errMeta = stepError as { noRetry?: boolean; retryable?: boolean }
            const isAppendOnlyStep =
              step.kind === 'voucher' ||
              step.kind === 'insurance' ||
              (step.kind === 'salary-system-import' && step.mode === 'backpay')
            if (
              (step.kind === 'voucher' && step.schoolHireOutputId) ||
              attempt >= MAX_STEP_ATTEMPTS ||
              errMeta.noRetry ||
              (isAppendOnlyStep && !errMeta.retryable)
            ) {
              throw stepError
            }
            const m = stepError instanceof Error ? stepError.message : String(stepError)
            logPush(
              runId,
              'warn',
              '上传',
              `${name}：第 ${attempt} 次未成功（${m}），${Math.round(RETRY_DELAY_MS / 1000)} 秒后自动重试 …`
            )
            await new Promise((r) => window.setTimeout(r, RETRY_DELAY_MS))
          }
        }
        const successStatus = pushStatusAggregation.finish(step, true)
        let effectiveSuccessStatus = successStatus
        if (
          effectiveSuccessStatus === 'success' &&
          step.kind === 'salary-system-import' &&
          step.pushTarget === 'salary' &&
          typeof step.runId === 'number' &&
          consumeSalaryBlockedPushFlag(step.runId)
        ) {
          effectiveSuccessStatus = 'unknown'
          logPush(
            runId,
            'warn',
            '状态回写',
            '工资变动已上传，但存在被防重/待核实拦截未自动上传的补发文件，工资整体状态保持待人工核实（unknown）'
          )
        }
        if (step.kind === 'voucher' && step.schoolHireOutputId) { await markPushStatus(step, 'success'); schoolHireCompleted.add(step.schoolHireOutputId) }
        else if (effectiveSuccessStatus) await markPushStatus(step, effectiveSuccessStatus)
        logPush(runId, 'ok', '完成', `${name}：完成`)
        succeeded.push(name)
      } catch (error) {
	        const isUnknown = (error as { outcome?: string }).outcome === 'unknown'
	        const failureStatus = pushStatusAggregation.finish(step, isUnknown ? 'unknown' : 'failed')
	        if (step.kind === 'voucher' && step.schoolHireOutputId) {
              try { await markPushStatus(step, isUnknown ? 'unknown' : 'failed'); schoolHireCompleted.add(step.schoolHireOutputId) } catch (writeError) { logPush(runId, 'warn', '状态回写', String(writeError)) }
            } else if (failureStatus) await markPushStatus(step, failureStatus)
        const msg = error instanceof Error ? error.message : String(error)
        failed.push({ name, msg })
        stoppedMessage = isFullAutomation ? `${name}：推送失败，流水线已停止：${msg}` : ''
        logPush(
          runId,
          'err',
          '失败',
          isFullAutomation
            ? stoppedMessage
            : `${name}：推送失败，已跳过并继续推其余：${msg}`
        )
        // 失败时自动抓取门户结构快照（只读），便于在看不到内网页面时定位菜单/iframe 布局
        try {
          if (await waitForWebviewReady(wv, 15000)) {
            const diag = (await withTimeout(
              wv.executeJavaScript(buildPortalDiagnosticsScript()),
              15000,
              '门户结构诊断超时'
            )) as unknown
            logStepTrace(runId, '诊断', Array.isArray(diag) ? diag : [String(diag)])
          } else {
            logPush(runId, 'warn', '诊断', '页面未就绪，未能抓取门户结构（webview 仍在加载/跳转）')
          }
        } catch (diagError) {
          logPush(
            runId,
            'warn',
            '诊断',
            `抓取门户结构失败：${diagError instanceof Error ? diagError.message : String(diagError)}`
          )
        }
        if (isFullAutomation) {
          pendingPushQueue.value = []
          break
        }
      }
      pushCompletedSteps.value++
      // 步骤间隔，让浮窗状态可读
      await new Promise((r) => window.setTimeout(r, 1200))
    }
    if (stoppedMessage) {
      await ElMessageBox.alert(stoppedMessage, '全自动流水线停止', {
        type: 'error',
        confirmButtonText: '知道了'
      })
      return
    }
    if (isFullAutomation && automation) {
      try {
        await runFullAutomationAfterPush(wv, runId, automation, queuedSteps)
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error)
        logPush(runId, 'err', '停止', `全自动流水线停止：${msg}`)
        await ElMessageBox.alert(msg, '全自动流水线停止', {
          type: 'error',
          confirmButtonText: '知道了'
        })
        return
      }
      logPush(
        runId,
        'ok',
        '完成',
        isReviewOnly
          ? '全自动流水线完成：无推送文件，工资自动送审成功'
          : automation?.skipSendReview
          ? '全自动流水线完成：推送成功（工资已送审过，跳过自动送审）'
          : '全自动流水线完成：推送、自动送审成功'
      )
      ElMessage.success(
        isReviewOnly
          ? '工资自动送审完成（无推送文件）'
          : automation?.skipSendReview
          ? '推送完成，工资已送审过（跳过自动送审）'
          : '推送和自动送审完成'
      )
      return
    }
    // 汇总：跳过失败项、继续推其余后，统一报告成功/失败
    if (succeeded.length === 0 && failed.length === 0) {
      // 一步都没真正执行（队列被时序清空等）——绝不能报"成功"，否则用户误以为推过了。
      const msg = `本次推送没有实际执行任何步骤（准备 ${queuedSteps.length} 步却未推送），请重试或查看推送日志`
      logPush(runId, 'err', '完成', msg)
      ElMessage.error(msg)
    } else if (failed.length === 0) {
      logPush(runId, 'ok', '完成', `一体化推送完成：全部 ${succeeded.length} 项成功`)
      ElMessage.success(`一体化推送完成：全部 ${succeeded.length} 项成功`)
    } else {
      logPush(
        runId,
        'warn',
        '完成',
        `推送结束：成功 ${succeeded.length} 项（${succeeded.join('、') || '无'}），失败 ${failed.length} 项（${failed.map((f) => f.name).join('、')}）`
      )
      void ElMessageBox.alert(
        [
          `成功 ${succeeded.length} 项：${succeeded.join('、') || '无'}`,
          '',
          `失败 ${failed.length} 项：`,
          ...failed.map((f) => `· ${f.name}：${f.msg}`),
          '',
          '可对失败项单独重新推送（失败原因见右下角面板/推送日志）。'
        ].join('\n'),
        '推送结果汇总',
        { type: succeeded.length === 0 ? 'error' : 'warning', confirmButtonText: '知道了' }
      )
    }
  } finally {
    for (const step of schoolHireSteps) {
      if (step.kind === 'voucher' && step.schoolHireOutputId && schoolHireCompleted.has(step.schoolHireOutputId)) continue
      try { await markPushStatus(step, 'failed') } catch (error) { logPush(runId, 'warn', '状态核实', String(error)) }
    }
    processingPushQueue.value = false
    pushInProgress.value = false
    pendingPushAutomation.value = null
    // 再宽限 8 秒，拦住推送收尾后才迟到弹出的窗口
    suppressPopupsUntil = Date.now() + 8000
  }
}

watch(
  () => [pendingPushQueue.value.length, pendingPushAutomation.value?.mode] as const,
  ([len, mode]) => {
    if (len > 0 || mode === 'full-auto') void processPushQueue()
  },
  { immediate: false }
)

async function mountRecorderDevTools(): Promise<void> {
  if (stopRecorderDevTools || !showInternalTools.value) return
  await nextTick()
  const actions = document.querySelector<HTMLElement>('.portal-actions')
  if (!actions || !showInternalTools.value || stopRecorderDevTools) return
  const mod = await import('../integration/recorderDevTools')
  if (!showInternalTools.value || stopRecorderDevTools) return
  stopRecorderDevTools = mod.mountPortalRecorderDevTools({
    target: actions,
    activeWebview,
    webviews: () => Array.from(webviewMap.values()),
    api: window.salaryApi
  })
}

function unmountRecorderDevTools(): void {
  if (!stopRecorderDevTools) return
  stopRecorderDevTools()
  stopRecorderDevTools = null
}

function invalidatePortalAutomationPayloads(): void {
  for (const state of portalAutomationInstallStates.values()) {
    state.payloadToken += 1
    state.payload = undefined
  }
}

watchSyncDataRefresh(
  () => true,
  async () => {
    invalidatePortalAutomationPayloads()
    // 修改设置不打扰正在执行的在途推送批次，仅刷新后续新建任务的单位与规则配置。
    if (!pushInProgress.value) {
      await loadPortalUnitSettings()
      if (props.active && activeTabId.value) {
        schedulePortalAutomationInstall(activeTabId.value, 200, true)
      }
    }
  },
  () => undefined
)

watch(
  () => props.refreshKey,
  () => {
    invalidatePortalAutomationPayloads()
    if (props.active && !pushInProgress.value && activeTabId.value) {
      schedulePortalAutomationInstall(activeTabId.value, 200, true)
    }
  }
)

watch(
  () => props.active,
  (isActive) => {
    if (!isActive || pushInProgress.value || !activeTabId.value) return
    const state = portalAutomationInstallStates.get(activeTabId.value)
    if (state && !state.payload) {
      schedulePortalAutomationInstall(activeTabId.value, 200, true)
    }
  }
)

onMounted(() => {
  void loadPortalUnitSettings()
  if (showInternalTools.value) void mountRecorderDevTools()
  watch(
    showInternalTools,
    (enabled) => {
      if (enabled) void mountRecorderDevTools()
      else unmountRecorderDevTools()
    }
  )
  if (pendingPushQueue.value.length > 0 || pendingPushAutomation.value?.mode === 'full-auto') {
    void nextTick(() => {
      if (pushQueueInitTimer !== null) window.clearTimeout(pushQueueInitTimer)
      pushQueueInitTimer = window.setTimeout(() => {
        pushQueueInitTimer = null
        void processPushQueue()
      }, 800)
    })
  }
  stopDownloadDoneListener = window.salaryApi.onWebviewDownloadDone((payload: {
    ok: boolean
    state: string
    originalName: string
    savedPath: string
    url: string
    kind?: string
    period?: { year: number; month: number }
    reason?: string
    unitName?: string
    externalSite?: boolean
    staged?: boolean
  }) => {
    if (payload.externalSite) {
      if (!payload.ok) {
        ElMessage.warning(`外部站点下载未完成（${payload.state}）：${payload.originalName}`)
      } else if (payload.staged) {
        ElMessage.info(
          `已下载到「数据导入\\下载待识别」：${payload.originalName}${payload.reason ? `。${payload.reason}` : ''}`
        )
      } else {
        ElMessage.success(`已自动入库：${payload.originalName} → ${payload.savedPath}（watcher 会自动导入）`)
      }
      return
    }
    if (payload.ok) {
      if (payload.kind === 'budget-personnel') {
        ElMessage.info(`预算人员表已下载到「下载待识别」：${payload.savedPath}。预算三张表由 VBS 脚本处理（D 盘「预算」文件夹），请自行取用。`)
      } else if (payload.kind === 'history-salary') {
        const period = payload.period ? `${payload.period.year}年${payload.period.month}月` : '该期间'
        ElMessage.info(`历史工资文件（${period}）已保留在下载待识别，可在历史工资页面同步入库`)
      } else if (payload.kind === 'unknown') {
        ElMessage.warning(`下载文件未识别，已移到待确认：${payload.reason || payload.savedPath}`)
      } else {
        ElMessage.success(
          `已自动入库：${payload.originalName} → ${payload.savedPath}（watcher 会自动导入）`
        )
      }
    } else {
      ElMessage.warning(`一体化下载未完成（${payload.state}）：${payload.originalName}`)
    }
  })

  stopOpenTabListener = window.salaryApi.onWebviewOpenTabRequest((payload: { sourceWebContentsId: number; url: string; disposition?: string }) => {
    if (!payload?.url || payload.url === 'about:blank') return
    const sourceTab = findTabByWebContentsId(payload.sourceWebContentsId)
    const sourceTabTitle = sourceTab?.title || ''
    const sourcePartition = sourceTab?.partition || activeTab.value?.partition
    if (shouldSuppressPopupTab()) {
      logPush(currentPushRunId, 'info', '准备', `已拦截推送中弹出的新窗口（避免开一堆标签）：${String(payload.url).slice(0, 100)}`)
      return
    }
    console.log(
      '[portal] 拦截弹窗，转新标签 ←',
      sourceTabTitle || payload.sourceWebContentsId,
      payload.url
    )
    openNewTab(payload.url, true, { partition: sourcePartition })
  })
})
let pushQueueInitTimer: number | null = null

onBeforeUnmount(() => {
  if (pushQueueInitTimer !== null) {
    window.clearTimeout(pushQueueInitTimer)
    pushQueueInitTimer = null
  }
  for (const tabId of portalAutomationInstallStates.keys()) {
    clearPortalAutomationInstallState(tabId)
  }
  if (stopOpenTabListener) {
    stopOpenTabListener()
    stopOpenTabListener = null
  }
  if (stopDownloadDoneListener) {
    stopDownloadDoneListener()
    stopDownloadDoneListener = null
  }
  if (stopRecorderDevTools) {
    unmountRecorderDevTools()
  }
})

function onDomReady(tabId: string): void {
  const t = findTabById(tabId)
  if (!t) return
  t.loading = false
  const wv = webviewMap.get(tabId)
  if (wv) {
    try {
      t.url = wv.getURL()
    } catch {}
    try {
      const title = wv.getTitle?.()
      if (title && !t.fixedKey && !t.keepTitle) t.title = title
    } catch {}
  }
  schedulePortalAutomationInstall(tabId, 350, true, true)
}

function onStartLoading(tabId: string): void {
  const t = findTabById(tabId)
  if (t) t.loading = true
  // A real new document (including reload of the same URL) invalidates the
  // prior payload. The following DOM/frame finish events only debounce install.
  const state = portalAutomationInstallStates.get(tabId)
  if (state) {
    state.payloadToken += 1
    state.payload = undefined
  }
}

// 推送进行中，把推送脚本的 console 日志（[insurance-push]/[voucher-push]/[salary-system-import]）
// 实时转发到面板与日志文件——解决"推送中看不到进度、以为没在工作"。
// 自动化脚本日志前缀：这些 console 输出无论是否在推送流程中，都转发主进程落盘（R-07/A3），
// 现场排障不再依赖看不见的控制台。
const automationLogPrefixes = [
  '[salary-quota-match]',
  '[insurance-push]',
  '[voucher-push]',
  '[salary-system-import]',
  '[auto-voucher-entry]',
  '[salary-send-review]',
  '[salary-export]',
  '[voucher-merge]',
  '[auto-voucher-generate]',
  '[voucher-check]'
]
let webviewLogWindowStart = 0
let webviewLogWindowCount = 0

function forwardWebviewLogToDisk(raw: string, level: number): void {
  const isAutomation = automationLogPrefixes.some((prefix) => raw.startsWith(prefix))
  if (!isAutomation && level < 2) return
  // 限流：每分钟最多 200 行，防止异常页面刷屏写满磁盘
  const now = Date.now()
  if (now - webviewLogWindowStart > 60000) {
    webviewLogWindowStart = now
    webviewLogWindowCount = 0
  }
  if (webviewLogWindowCount >= 200) return
  webviewLogWindowCount += 1
  void window.salaryApi.appendAppLog('webview', raw.slice(0, 2000)).catch(() => {})
}

function onConsoleMessage(event: { message?: string; level?: number } | undefined): void {
  const rawForDisk = String(event?.message ?? '')
  if (rawForDisk) forwardWebviewLogToDisk(rawForDisk, Number(event?.level ?? 0))
  if (!processingPushQueue.value) return
  const raw = rawForDisk
  let label = ''
  if (raw.startsWith('[insurance-push]')) label = '保险'
  else if (raw.startsWith('[voucher-push]')) label = '凭证'
  else if (raw.startsWith('[salary-system-import]')) label = '工资'
  else if (raw.startsWith('[auto-voucher-entry]')) label = '自动录入'
  else if (raw.startsWith('[salary-send-review]')) label = '自动送审'
  else if (raw.startsWith('[auto-voucher-generate]')) label = '凭证生成'
  else if (raw.startsWith('[voucher-check]')) label = '账务检查'
  else return
  const text = raw.replace(/^\[[^\]]+\]\s*/, '').trim()
  if (!text) return
  liveTraceKeys.add(`${currentPushRunId}:${label}`)
  // 一体化返回里出现校验/失败提示时标黄，作为"状态提醒"，避免被绿色"完成"盖住
  const level: PushLogLevel = /校验失败|失败数|请到导入界面|导入日志里查看/.test(text)
    ? 'warn'
    : 'info'
  logPush(currentPushRunId, level, '脚本', `${label}｜${text}`)
}

function onFinishLoad(tabId: string): void {
  const t = findTabById(tabId)
  if (t) t.loading = false
  schedulePortalAutomationInstall(tabId, 500, true, true)
}

function onPageTitleUpdated(
  tabId: string,
  event: { title?: string } | undefined
): void {
  const t = findTabById(tabId)
  if (t && event?.title && !t.fixedKey && !t.keepTitle) t.title = event.title
}

function onDidNavigate(tabId: string, event: { url?: string } | undefined): void {
  const t = findTabById(tabId)
  if (t && event?.url) t.url = event.url
  if (event?.url && !isAllowedPortalUrl(event.url)) {
    clearPortalAutomationInstallState(tabId)
  }
}

function handleDidNavigate(tabId: string, event: unknown): void {
  onDidNavigate(tabId, event as { url?: string } | undefined)
}

function handlePageTitle(tabId: string, event: unknown): void {
  onPageTitleUpdated(tabId, event as { title?: string } | undefined)
}

function handleNewWindow(tabId: string, event: unknown): void {
  onNewWindow(tabId, event as WebviewNewWindowEvent)
}

function onFrameFinishLoad(tabId: string): void {
  // 新门户会连续加载多层 iframe；等待这一波 frame 安静后只安装一次，
  // 避免每个 frame 完成都把全部自动化脚本重新铺一遍。
  schedulePortalAutomationInstall(tabId, 900, true, true)
}

// ---------------------------------------------------------------------------
// toolbar 操作
// ---------------------------------------------------------------------------
function reload(): void {
  activeWebview()?.reload()
}

function reloadTab(id: string): void {
  webviewMap.get(id)?.reload()
}

async function openExternal(): Promise<void> {
  const url = activeTab.value?.url || portalUrl
  try {
    await window.salaryApi.openIntegrationExternal(url)
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '外部浏览器打开失败')
  }
}

type SalarySystemImportResult =
  | {
      ok: true
      response?: unknown
      agency?: { agency_name?: string }
      batchId?: string
      trace?: string[]
      traceText?: string
    }
  | { ok: false; periodMismatch?: boolean; outcome?: 'failed' | 'unknown'; message?: string; trace?: string[]; traceText?: string }

type SalarySendReviewResult =
  | {
      ok: true
      message?: string
      batch001Total?: number
      batch002Total?: number
      trace?: string[]
      traceText?: string
    }
  | { ok: false; message?: string; trace?: string[]; traceText?: string }

// ---------------------------------------------------------------------------
// 一体化页面脚本注入（跨 frame）
// ---------------------------------------------------------------------------
const { schedulePortalAutomationInstall, refreshPortalPassiveVisibility } = usePortalAutomationInstall({
  webviewMap,
  portalAutomationInstallState,
  findTabById,
  isBusinessAutomationTab,
  isPassiveTabActive: tabId => props.active && activeTabId.value === tabId
})

// Toggle only the passive button-discovery hint on the previous/current tab.
// No scripts are stopped and no webview/session settings are altered.
watch([() => props.active, activeTabId], ([, currentId], [, previousId]) => {
  if (previousId && previousId !== currentId) void refreshPortalPassiveVisibility(previousId)
  if (currentId) void refreshPortalPassiveVisibility(currentId)
})

// ---------------------------------------------------------------------------
// 工资数据初始化
// ---------------------------------------------------------------------------
async function resolveInitializationPeriod(wv: PortalWebview): Promise<SalaryPeriod | null> {
  const local = localInitializationPeriod(await window.salaryApi.listMonthlyPayrollRuns())
  const observed = await wv.executeJavaScript(buildSalaryPeriodProbeScript()) as Partial<SalaryPeriod>
  const suggested = reconcileSalaryPeriod(observed, local)
  if (observed.year && observed.month) return { year: observed.year, month: observed.month }
  const initial = suggested.year && suggested.month
    ? `${suggested.year}-${String(suggested.month).padStart(2, '0')}` : ''
  const hint = local ? `本地月结后为${formatSalaryPeriod(local)}。` : ''
  const response = await ElMessageBox.prompt(
    `${hint}一体化未完整显示工资年月，请核对登录年度和“工资信息维护”月份，确认工资期（YYYY-MM）。`,
    '确认初始化工资期', {
      inputValue: initial, inputPattern: /^20\d{2}-(0[1-9]|1[0-2])$/, inputErrorMessage: '请按 YYYY-MM 填写有效工资期',
      confirmButtonText: '按此工资期查询', cancelButtonText: '取消'
    }
  ).catch(() => null)
  if (!response) return null
  const [year, month] = response.value.split('-').map(Number)
  reconcileSalaryPeriod(observed, { year, month })
  reconcileSalaryPeriod({ year, month }, local)
  return { year, month }
}

async function initializeSalaryData(): Promise<IntegratedSalaryInitializationResult | null> {
  const wv = await ensureBusinessWebview(15000)
  if (!wv) {
    ElMessage.warning('0101 业务操作页面尚未就绪')
    return null
  }
  if (salaryExporting.value) return null
  salaryExporting.value = true

  try {
    const unit = await window.salaryApi.getUnitSettings()
    const period = await resolveInitializationPeriod(wv)
    if (!period) return null
    const label = formatSalaryPeriod(period)
    ElMessage.info(`正在查询${label}工资数据`)
    const result = (await wv.executeJavaScript(
      buildSalaryExportScript({
        ...period,
        filterUnitName: (unit.unitFullName || '').trim(),
        filterUnitCode: (unit.unitImportCode || '').trim()
      })
    )) as SalaryExportScriptResult

    if (!result || !result.ok) {
      const message = (result && !result.ok && result.error) || '未知错误'
      ElMessage.error(`一体化工资导出失败：${message}`)
      return null
    }
    if (result.failed.length) {
      const reasons = [...new Set(result.failed.map(item => item.reason))].slice(0, 3).join('、')
      const message = `${label}工资导出不完整，${result.failed.length} 个组合失败（${reasons}），未执行初始化。`
      ElMessage.error(message)
      await wv.executeJavaScript(buildSalaryExportFeedbackScript(false, `✗ ${message}`)).catch(() => undefined)
      return null
    }
    if (!result.files.length) {
      const missing = result.skipped.filter(item => item.reason === '无工资项配置').length
      const message = `${label}没有可导出的工资数据。无工资项配置 ${missing} 个组合，未返回有效数据 ${result.skipped.length - missing} 个组合。请核对一体化登录年度及工资信息维护月份。`
      ElMessage.warning({ message, duration: 8000 })
      await wv.executeJavaScript(buildSalaryExportFeedbackScript(false, `⊘ ${message}`)).catch(() => undefined)
      return null
    }

    let initialized: IntegratedSalaryInitializationResult
    try {
      initialized = await window.salaryApi.initializeIntegratedSalaryData(
        result.files.map((file) => ({ filename: file.filename, base64: file.base64, expectedPeriod: period }))
      )
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      ElMessage.error(`初始化失败：${message}`)
      await wv.executeJavaScript(buildSalaryExportFeedbackScript(false, `✗ 初始化失败：${message}`)).catch(() => undefined)
      return null
    }

    const worksheetSummary = initialized.worksheets
      .filter((item) => item.importedRows > 0)
      .map((item) => `${item.worksheetName} ${item.importedRows} 行`)
      .join('；')
    const message = `已初始化${label}工资数据：导入 ${initialized.importedRows} 行${worksheetSummary ? `（${worksheetSummary}）` : ''}`
    ElMessage.success(message)
    await wv.executeJavaScript(
      buildSalaryExportFeedbackScript(true, `✅ ${message}\n备份：${initialized.backupPath}`)
    ).catch(() => undefined)
    return initialized
  } catch (error) {
    ElMessage.error(`读取单位或执行工资导出失败：${error instanceof Error ? error.message : String(error)}`)
    return null
  } finally {
    salaryExporting.value = false
  }
}

async function resolveBudgetProjectCodesFromPortal(
  unitOverride?: BudgetProjectCodeTargetUnit
): Promise<BudgetProjectCodeResult> {
  await loadPortalUnitSettings()
  const wv = await preferredBusinessWebview(30000)
  if (!wv) {
    return { ok: false, message: '一体化业务页面尚未就绪，请先打开“一体化系统”页签' }
  }
  try {
    if (!(await waitForWebviewReady(wv, 10000))) {
      return { ok: false, message: '一体化业务页面还在加载，请稍后重试' }
    }
    return (await withTimeout(
      wv.executeJavaScript(buildBudgetProjectCodeScript({ unit: unitOverride })),
      20000,
      '读取预算项目编码超时，请确认 0101 账号已登录'
    )) as BudgetProjectCodeResult
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : '读取预算项目编码失败'
    }
  }
}

defineExpose({
  resolveBudgetProjectCodesFromPortal,
  initializeSalaryData
})

void nextTick(() => {
  // 占位：触发渲染后建立 ref 映射
})
</script>

<template>
  <section class="portal-page">
    <header class="portal-toolbar">
      <strong>一体化系统</strong>
      <span class="portal-url" :title="activeTab?.url">{{ activeTab?.url }}</span>
      <div class="portal-actions">
        <el-button :icon="Refresh" @click="reload">刷新</el-button>
        <el-button
          :icon="Download"
          :loading="salaryExporting"
          @click="initializeSalaryData()"
          >初始化工资数据</el-button
        >
        <!-- 外部政务站点导航：各站独立 persist 分区登录；导出的 Excel 由主进程拦截落「下载待识别」。 -->
        <el-button
          v-for="site in externalSiteDefs"
          :key="site.key"
          :icon="Link"
          @click="openExternalSiteTab(site)"
          >{{ site.shortName }}</el-button
        >
        <el-button v-if="showInternalTools" :icon="Link" @click="openExternal">外部浏览器</el-button>
        <el-button v-if="showInternalTools" @click="revealPushLogFolder">推送日志</el-button>
      </div>
    </header>

    <div class="portal-tabbar">
      <div
        v-for="tab in tabs"
        :key="tab.id"
        class="portal-tab"
        :class="{ active: tab.id === activeTabId }"
        :title="tab.url"
        @click="activateTab(tab.id)"
      >
        <span v-if="tab.loading" class="portal-tab-spin" />
        <span v-if="tab.keyRole" class="portal-tab-key">{{ tab.keyRole }}</span>
        <span class="portal-tab-title">{{ tab.title || '加载中…' }}</span>
        <button
          v-if="!tab.fixedKey"
          class="portal-tab-close"
          title="关闭标签"
          @click.stop="closeTab(tab.id)"
        >
          <el-icon><Close /></el-icon>
        </button>
        <button
          v-else
          class="portal-tab-close"
          title="刷新页面"
          @click.stop="reloadTab(tab.id)"
        >
          <el-icon><Refresh /></el-icon>
        </button>
      </div>
      <button class="portal-tab-add" title="用预算 Key 新开独立页" @click="openTemporaryBudgetKeyTab">
        <el-icon><Plus /></el-icon>
      </button>
    </div>

    <div class="portal-webview-host">
      <webview
        v-for="tab in tabs"
        :key="tab.id"
        :ref="bindWebview(tab.id)"
        class="portal-webview"
        :class="{ active: tab.id === activeTabId }"
        :src="tab.url"
        :partition="tab.partition"
        allowpopups
        @dom-ready="onDomReady(tab.id)"
        @console-message="onConsoleMessage($event)"
        @did-start-loading="onStartLoading(tab.id)"
        @did-finish-load="onFinishLoad(tab.id)"
        @did-frame-finish-load="onFrameFinishLoad(tab.id)"
        @did-navigate="handleDidNavigate(tab.id, $event)"
        @did-navigate-in-page="handleDidNavigate(tab.id, $event)"
        @page-title-updated="handlePageTitle(tab.id, $event)"
        @new-window="handleNewWindow(tab.id, $event)"
      />

      <div v-if="pushRunLog.length" class="push-log-panel" :class="{ collapsed: !pushPanelOpen }">
        <div class="push-log-header">
          <strong>推送过程</strong>
          <span class="push-log-spacer" />
          <button class="push-log-btn" title="复制全部日志" @click="copyPushLog">复制</button>
          <button class="push-log-btn" title="打开日志文件夹" @click="revealPushLogFolder">日志文件</button>
          <button class="push-log-btn" title="清空日志" @click="clearPushLog">清空</button>
          <button class="push-log-btn" @click="pushPanelOpen = !pushPanelOpen">
            {{ pushPanelOpen ? '收起' : '展开' }}
          </button>
        </div>
        <div v-if="pushTotalSteps > 0" class="push-progress">
          <div class="push-progress-text">
            {{ pushInProgress ? '推送中' : '推送结束' }}
            {{ pushCompletedSteps }}/{{ pushTotalSteps }}{{ pushCurrentLabel ? '：' + pushCurrentLabel : '' }}
          </div>
          <div class="push-progress-track">
            <div
              class="push-progress-fill"
              :class="{ done: !pushInProgress }"
              :style="{ width: pushProgressPct + '%' }"
            />
          </div>
        </div>
        <div v-show="pushPanelOpen" class="push-log-body">
          <div
            v-for="entry in pushRunLog"
            :key="entry.id"
            class="push-log-row"
            :class="'lvl-' + entry.level"
          >
            <span class="push-log-time">{{ pushLogTime(entry.ts) }}</span>
            <span class="push-log-run">#{{ entry.runId }}</span>
            <span class="push-log-phase">{{ entry.phase }}</span>
            <span class="push-log-msg">{{ entry.message }}</span>
          </div>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.portal-page {
  display: flex;
  flex: 1;
  min-width: 0;
  min-height: 0;
  flex-direction: column;
  background: var(--surface);
}

.portal-toolbar {
  display: flex;
  align-items: center;
  gap: 12px;
  min-height: 48px;
  padding: 8px 14px;
  border-bottom: 1px solid var(--border);
  background: var(--surface);
}

.portal-toolbar strong {
  color: var(--text);
  font-size: 14px;
}

.portal-url {
  min-width: 0;
  flex: 1;
  overflow: hidden;
  color: var(--text-3);
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.portal-actions {
  display: flex;
  gap: 8px;
}

.portal-tabbar {
  display: flex;
  flex-wrap: nowrap;
  overflow-x: auto;
  align-items: stretch;
  gap: 2px;
  padding: 4px 8px 0;
  background: var(--surface-2, #f4f4f5);
  border-bottom: 1px solid var(--border);
}

.portal-tab {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 240px;
  padding: 6px 10px;
  border: 1px solid transparent;
  border-bottom: none;
  border-radius: 6px 6px 0 0;
  background: transparent;
  color: var(--text-3);
  font-size: 13px;
  cursor: pointer;
  user-select: none;
  white-space: nowrap;
}

.portal-tab:hover {
  background: rgba(0, 0, 0, 0.04);
}

.portal-tab.active {
  background: var(--surface);
  color: var(--text);
  border-color: var(--border);
}

.portal-tab-title {
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 180px;
}

.portal-tab-key {
  flex: 0 0 auto;
  padding: 1px 5px;
  border-radius: 4px;
  background: rgba(64, 158, 255, 0.12);
  color: #1d63b7;
  font-size: 12px;
  line-height: 18px;
}

.portal-tab-spin {
  display: inline-block;
  width: 10px;
  height: 10px;
  border: 2px solid var(--text-3);
  border-top-color: transparent;
  border-radius: 50%;
  animation: portal-tab-spin 0.8s linear infinite;
}

@keyframes portal-tab-spin {
  to {
    transform: rotate(360deg);
  }
}

.portal-tab-close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  padding: 0;
  border: none;
  background: transparent;
  color: var(--text-3);
  border-radius: 3px;
  cursor: pointer;
}

.portal-tab-close:hover {
  background: rgba(0, 0, 0, 0.08);
  color: var(--text);
}

.portal-tab-add {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  margin: 2px 0 0 4px;
  padding: 0;
  border: 1px dashed var(--border);
  background: transparent;
  color: var(--text-3);
  border-radius: 4px;
  cursor: pointer;
}

.portal-tab-add:hover {
  color: var(--text);
  border-color: var(--text-3);
}

.portal-webview-host {
  position: relative;
  flex: 1;
  min-height: 0;
}

.portal-webview {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  border: 0;
  visibility: hidden;
}

.portal-webview.active {
  visibility: visible;
  z-index: 1;
}

/* 推送过程日志面板：浮在 webview 右下角，让"切模块/等页面/上传/回写"每步可见。
   用 fixed 脱离 webview 的层叠上下文，确保盖在内嵌 webview 之上（与全局 toast 一致）。 */
.push-log-panel {
  position: fixed;
  right: 16px;
  bottom: 16px;
  z-index: 20;
  display: flex;
  flex-direction: column;
  width: 420px;
  max-width: calc(100% - 32px);
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-radius: 8px;
  background: rgba(28, 28, 30, 0.94);
  color: #f5f5f5;
  box-shadow: 0 8px 28px rgba(0, 0, 0, 0.4);
  overflow: hidden;
}

.push-log-panel.collapsed {
  width: auto;
}

.push-log-header {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  font-size: 13px;
  background: rgba(255, 255, 255, 0.06);
}

.push-log-spacer {
  flex: 1;
}

.push-progress {
  padding: 8px 12px;
  background: rgba(255, 255, 255, 0.03);
  border-top: 1px solid rgba(255, 255, 255, 0.06);
}

.push-progress-text {
  font-size: 12px;
  margin-bottom: 6px;
  color: #ffd27a;
}

.push-progress-track {
  height: 6px;
  border-radius: 3px;
  background: rgba(255, 255, 255, 0.12);
  overflow: hidden;
}

.push-progress-fill {
  height: 100%;
  border-radius: 3px;
  background: #409eff;
  transition: width 0.3s ease;
}

.push-progress-fill.done {
  background: #67c23a;
}

.push-log-btn {
  padding: 2px 10px;
  border: 1px solid rgba(255, 255, 255, 0.18);
  border-radius: 4px;
  background: transparent;
  color: #f5f5f5;
  font-size: 12px;
  cursor: pointer;
}

.push-log-btn:hover {
  background: rgba(255, 255, 255, 0.12);
}

.push-log-body {
  max-height: 240px;
  padding: 6px 0;
  overflow-y: auto;
  font-size: 12px;
  line-height: 1.55;
}

.push-log-row {
  display: flex;
  gap: 8px;
  padding: 2px 12px;
  white-space: pre-wrap;
  word-break: break-word;
}

.push-log-time {
  flex: none;
  color: #9aa0a6;
  font-variant-numeric: tabular-nums;
}

.push-log-run {
  flex: none;
  color: #9aa0a6;
}

.push-log-phase {
  flex: none;
  min-width: 56px;
  color: #c0c6cc;
}

.push-log-msg {
  flex: 1;
  min-width: 0;
}

.push-log-row.lvl-ok .push-log-msg {
  color: #7ee2a8;
}

.push-log-row.lvl-warn .push-log-msg {
  color: #ffcf66;
}

.push-log-row.lvl-err .push-log-msg {
  color: #ff8a8a;
}
</style>
