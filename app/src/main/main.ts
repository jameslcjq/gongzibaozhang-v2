import { closeWorkbookWorkers } from './services/writeExternalWorkbook'
import { closeArchiveOcrPersistentWorkers } from './services/archiveOcrService'
import './config/developmentNetworkBootstrap'
import { isIsolatedDevelopment, assertDevelopmentExternalAction, assertDevelopmentFilePath, assertNoPathAliases } from './config/developmentIsolation'
import { setSyncCaptureSuppressed } from './services/sync/syncCapture'
import {
  app,
  BrowserWindow,
  dialog,
  session,
  webFrameMain,
  type Session,
  type DownloadItem
} from 'electron'
import { mkdirSync, existsSync, renameSync } from 'node:fs'
import { basename, join, resolve, relative, isAbsolute } from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { trustMainWindow } from './ipc/ipcGuard'
import { installWindowSecurity } from './security/windowSecurity'
import { payrollInstance } from './config/paths'
import { getDatabase } from './db/connection'
import { registerAppIpc } from './ipc/appApi'
import { registerLicenseIpc } from './ipc/licenseApi'
import {
  appDisplayName,
  dataOutputRoot,
  dataRootResolution,
  ensureBusinessFolders,
  ensureImportFolderDesktopShortcut,
  portalDownloadPendingFolder,
  portalDownloadStagingFolder
} from './config/paths'
import {
  getCachedImportFolder,
  startExcelImportWatcher
} from './services/excelImportWatcher'
import {
  startArchiveImportWatcher,
  stopArchiveImportWatcher
} from './services/archiveImportWatcher'
import { applyAnnualTownshipYearIncreaseIfNeeded } from './services/township-allowance/townshipAllowance'
import { appendMainLog, installMainProcessLogging } from './services/mainLog'
import { offerEmergencyRestore, runDailyAutoBackup, runScheduledRestoreAtStartup } from './services/backup'
import { recoverInterruptedTemporaryPayrollVoucherPushes } from './services/temporary-payroll/temporaryPayrollOutputService'
import { readRestoreMaintenanceRequired } from './services/restoreMarker'
import { ensureSyncTableRegistry } from './services/sync/syncRegistryStore'
import { ensureSyncSchema } from './services/sync/syncSchema'
import { initializeUnifiedSyncRuntime } from './services/sync/syncEngine'
import { classifyPortalDownloadWorkbook } from './services/portalDownloadClassifier'
import { EXTERNAL_SITE_KEYS, externalSitePartition, type ExternalSiteKey } from '../shared/externalSites'
import { readExternalSiteCredentialSecret } from './services/externalSiteCredentials'
import { buildExternalSiteAutofillScript } from './services/externalSiteAutofill'
import { resolvePortalHost } from '../shared/portalHost'

const isDev = process.env.NODE_ENV === 'development'
const isolatedDevelopment = isIsolatedDevelopment()

function isolateRendererNetwork(target: Session): void {
  if (!isolatedDevelopment) return
  target.setSpellCheckerEnabled(false)
  const configured = process.env.VITE_DEV_SERVER_URL
  const devUrl = configured ? new URL(configured) : null
  if (devUrl && !['localhost', '127.0.0.1', '[::1]'].includes(devUrl.hostname)) {
    throw new Error('开发服务器必须运行于本机回环地址')
  }
  target.webRequest.onBeforeRequest((details, callback) => {
    try {
      const url = new URL(details.url)
      let localAsset = ['data:', 'blob:'].includes(url.protocol)
      if (url.protocol === 'file:' && !url.hostname) {
        const file = fileURLToPath(url)
        try {
          assertDevelopmentFilePath(file)
          localAsset = true
        } catch {
          const rendererRoot = resolve(__dirname, '../dist')
          const child = relative(rendererRoot, file)
          if (child && !child.startsWith('..') && !isAbsolute(child)) {
            assertNoPathAliases(file)
            localAsset = true
          }
        }
      }
      const sameDevServer = !!devUrl && url.hostname === devUrl.hostname && url.port === devUrl.port &&
        ['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol)
      callback({ cancel: !localAsset && !sameDevServer })
    } catch { callback({ cancel: true }) }
  })
  target.on('will-download', event => event.preventDefault())
}
if (isolatedDevelopment) app.on('session-created', isolateRendererNetwork)

function getWindowIconPath(): string {
  return app.isPackaged
    ? join(process.resourcesPath, 'app-icon.ico')
    : join(process.cwd(), 'installer', 'assets', 'app-icon.ico')
}

// 单实例锁：同一安装实例双开会导致同一 SQLite 双进程写、导入监听把同一文件导两遍、
// 一体化自动化重复执行。锁按 userData 目录生效——实例1、实例2各有独立 userData
// （见 config/paths 的 payrollInstance），相互不受影响；这里只挡“同一实例开第二次”。
const hasSingleInstanceLock = app.requestSingleInstanceLock()
if (!hasSingleInstanceLock) {
  app.quit()
}

let mainWindowRef: BrowserWindow | null = null

app.on('second-instance', () => {
  if (mainWindowRef && !mainWindowRef.isDestroyed()) {
    if (mainWindowRef.isMinimized()) mainWindowRef.restore()
    mainWindowRef.focus()
  }
})

// 防止给同一个 session 重复挂 will-download 监听
const hookedSessions = new WeakSet<Session>()
// 外部政务站点（人社/公积金）的独立分区 session → 站点 key，
// 用于把其下载与一体化区分处理，并在页面就绪时按站点注入账号密码自动填充。
const externalSiteSessions = new Map<Session, ExternalSiteKey>()

function normalizeDownloadName(filename: string): string {
  return filename.trim().replace(/\s+/g, '')
}

function uniqueDownloadPath(dir: string, fileName: string): string {
  const dotIdx = fileName.lastIndexOf('.')
  const stem = dotIdx > 0 ? fileName.slice(0, dotIdx) : fileName
  const ext = dotIdx > 0 ? fileName.slice(dotIdx) : ''
  let serial = 1
  let target = join(dir, fileName)
  while (existsSync(target)) {
    serial += 1
    target = join(dir, `${stem}_${serial}${ext}`)
  }
  return target
}

// 凭证合并脚本（voucherMergeScript）产出的合并 PDF，文件名形如
// “财政凭证合并版_20260625_(总15张).pdf”。脚本在 webview 内用 blob 的
// <a download> 触发下载，Electron 默认会弹“另存为”对话框，而内网 webview 里这个
// blob 下载经常落不了盘——表现就是“每个凭证都点过了但没有合并文件”。
function isMergedVoucherPdf(filename: string): boolean {
  return /^财政凭证合并版.*\.pdf$/i.test(normalizeDownloadName(filename))
}

function localDownloadTimestamp(now = new Date()): string {
  const yyyy = now.getFullYear()
  const mm = String(now.getMonth() + 1).padStart(2, '0')
  const dd = String(now.getDate()).padStart(2, '0')
  const hh = String(now.getHours()).padStart(2, '0')
  const mi = String(now.getMinutes()).padStart(2, '0')
  const ss = String(now.getSeconds()).padStart(2, '0')
  const ms = String(now.getMilliseconds()).padStart(3, '0')
  return `${yyyy}${mm}${dd}_${hh}${mi}${ss}_${ms}`
}

// 静默存盘到“数据输出”，绕开“另存为”对话框（项目全程无弹窗约定）。不自动打开。
function saveMergedVoucherPdf(item: DownloadItem, filename: string): void {
  try {
    const dir = dataOutputRoot
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true })

    const safe = filename.replace(/[\\/:*?"<>|]/g, '_')
    const ts = localDownloadTimestamp()
    const dotIdx = safe.lastIndexOf('.')
    const stem = dotIdx > 0 ? safe.slice(0, dotIdx) : safe
    const ext = dotIdx > 0 ? safe.slice(dotIdx) : '.pdf'
    const fullPath = join(dir, `${stem}_${ts}${ext}`)

    // setSavePath 必须同步调用，否则 Electron 会先弹出另存为对话框
    item.setSavePath(fullPath)
    item.once('done', (_e, state) => {
      if (state === 'completed') {
        console.info('[will-download] 凭证合并 PDF 已保存：', fullPath)
      } else {
        console.warn('[will-download] 凭证合并 PDF 下载未完成：', state)
      }
    })
  } catch (error) {
    console.warn('[will-download] 凭证合并 PDF 保存异常', error)
  }
}

// 公积金个人信息表落地时保证文件名以 grxxlist 开头：年度调整靠该前缀发现它、监控器靠它跳过。
// 原名已是 grxxlist* 就不再加前缀，避免 grxxlist_grxxlist… 叠加。
function grxxlistNamePrefix(filePath: string): string {
  return /^grxxlist/i.test(basename(filePath)) ? '' : 'grxxlist_'
}

function movePortalWorkbook(filePath: string, targetFolder: string, prefix = ''): string {
  if (!existsSync(targetFolder)) mkdirSync(targetFolder, { recursive: true })
  const targetPath = uniqueDownloadPath(targetFolder, `${prefix}${basename(filePath)}`)
  renameSync(filePath, targetPath)
  return targetPath
}

async function routeCompletedPortalWorkbook(
  filePath: string,
  originalName: string,
  url: string,
  hostWindow: BrowserWindow
): Promise<void> {
  try {
    const classified = (await classifyPortalDownloadWorkbook(filePath))
    let savedPath = filePath
    if (classified.kind === 'budget-personnel') {
      // 预算三张表由 D:\预算 下的 VBS 脚本处理（一体化原样下载的工作簿 + 工资条 + 人员明细）。
      // 这里只把它留在「下载待识别」，不再自动入库——预算模块已于 2026-09-19 删除。
      savedPath = movePortalWorkbook(filePath, portalDownloadPendingFolder, '预算_')
    } else if (classified.kind === 'salary-current' || classified.kind === 'worksheet-import') {
      // 只有已通过内容识别的日常表才释放到监控根目录；历史工资始终留在下载待识别。
      savedPath = movePortalWorkbook(filePath, getCachedImportFolder(), '一体化_')
    } else if (classified.kind === 'housing-account') {
      savedPath = movePortalWorkbook(filePath, getCachedImportFolder(), grxxlistNamePrefix(filePath))
    } else if (classified.kind === 'unknown') {
      savedPath = movePortalWorkbook(filePath, portalDownloadPendingFolder, '待确认_')
    }
    if (!hostWindow.isDestroyed()) {
      hostWindow.webContents.send('integration:webview-download-done', {
        ok: true,
        state: 'completed',
        originalName,
        savedPath,
        url,
        kind: classified.kind,
        period: classified.period,
        reason: classified.reason
      })
    }
  } catch (error) {
    console.warn('[will-download] 工作簿内容识别/分流失败', error)
    if (!hostWindow.isDestroyed()) {
      hostWindow.webContents.send('integration:webview-download-done', {
        ok: false,
        state: 'classification-failed',
        originalName,
        savedPath: filePath,
        url,
        reason: error instanceof Error ? error.message : String(error)
      })
    }
  }
}

// 外部站点下载：先落「下载待识别」，再尝试内容识别。识别为可导入日常表则释放到监控根目录交
// watcher 入库；识别不出（人社/公积金源表格式规则尚未补齐）则留在待识别并通知，等待人工/补规则。
async function routeCompletedExternalSiteDownload(
  filePath: string,
  originalName: string,
  url: string,
  hostWindow: BrowserWindow
): Promise<void> {
  try {
    const classified = (await classifyPortalDownloadWorkbook(filePath))
    let savedPath = filePath
    let released = false
    if (classified.kind === 'budget-personnel') {
      savedPath = movePortalWorkbook(filePath, portalDownloadPendingFolder, '预算_')
      released = false
    } else if (classified.kind === 'salary-current' || classified.kind === 'worksheet-import') {
      savedPath = movePortalWorkbook(filePath, getCachedImportFolder(), '外部站点_')
      released = true
    } else if (classified.kind === 'housing-account') {
      // 公积金个人信息表（grxxlist）：放行到数据导入根目录并保证文件名以 grxxlist 开头，
      // 监控器按“专项处理文件”跳过、年度调整按 grxxlist 前缀自动拾取生成公积金导入表。
      savedPath = movePortalWorkbook(filePath, getCachedImportFolder(), grxxlistNamePrefix(filePath))
      released = true
    }
    // kind === 'unknown'：暂不识别，保留在「下载待识别」原地，只通知。
    if (!hostWindow.isDestroyed()) {
      hostWindow.webContents.send('integration:webview-download-done', {
        ok: true,
        state: 'completed',
        originalName,
        savedPath,
        url,
        kind: classified.kind,
        externalSite: true,
        staged: !released,
        reason: released ? classified.reason : '已保存到「数据导入\\下载待识别」，暂未匹配到识别规则'
      })
    }
  } catch (error) {
    console.warn('[will-download] 外部站点工作簿识别/分流失败', error)
    if (!hostWindow.isDestroyed()) {
      hostWindow.webContents.send('integration:webview-download-done', {
        ok: false,
        state: 'classification-failed',
        originalName,
        savedPath: filePath,
        url,
        externalSite: true,
        reason: error instanceof Error ? error.message : String(error)
      })
    }
  }
}

function stageExternalSiteDownload(item: DownloadItem, hostWindow: BrowserWindow): boolean {
  const url = item.getURL()
  const filename = item.getFilename() || 'download.bin'
  const isImportable = /\.(xls|xlsx|csv)$/i.test(filename)
  if (!isImportable) return false // 非表格（页面/图片等）不接管，走默认下载
  try {
    if (!existsSync(portalDownloadStagingFolder)) mkdirSync(portalDownloadStagingFolder, { recursive: true })
  } catch (e) {
    console.warn('[will-download] 建下载待识别目录失败', e)
  }
  const safe = filename.replace(/[\\/:*?"<>|]/g, '_')
  const ts = localDownloadTimestamp()
  const dotIdx = safe.lastIndexOf('.')
  const stem = dotIdx > 0 ? safe.slice(0, dotIdx) : safe
  const ext = dotIdx > 0 ? safe.slice(dotIdx) : '.xls'
  const fullPath = uniqueDownloadPath(portalDownloadStagingFolder, `${stem}_${ts}${ext}`)
  item.setSavePath(fullPath)
  item.once('done', async (_e, state) => {
    if (state === 'completed') (await routeCompletedExternalSiteDownload(fullPath, filename, url, hostWindow))
    else if (!hostWindow.isDestroyed())
      hostWindow.webContents.send('integration:webview-download-done', {
        ok: false,
        state,
        originalName: filename,
        savedPath: fullPath,
        url,
        externalSite: true
      })
  })
  return true
}

function installDownloadInterception(targetSession: Session, hostWindow: BrowserWindow): void {
  if (hookedSessions.has(targetSession)) return
  hookedSessions.add(targetSession)

  targetSession.on('will-download', (_event, item: DownloadItem) => {
    try {
      const url = item.getURL()
      const filename = item.getFilename() || 'download.bin'

      // 外部政务站点：按分区 session 识别，所有表格下载先落「下载待识别」。
      if (externalSiteSessions.has(targetSession)) {
        stageExternalSiteDownload(item, hostWindow)
        return
      }

      // 凭证合并 PDF：webview 内 blob 下载落不了盘，这里识别后静默存盘（不自动打开）。
      if (isMergedVoucherPdf(filename)) {
        saveMergedVoucherPdf(item, filename)
        return
      }

      // 一体化工作簿一律先进入“下载待识别”，下载完成后只按内容（而非文件名）分流。
      const portalHostPattern = resolvePortalHost(process.env).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      const isPortalSource = new RegExp(`${portalHostPattern}|portal|sal-|bim\\/`, 'i').test(url)
      const isImportable = /\.(xls|xlsx|csv)$/i.test(filename)
      if (!isPortalSource || !isImportable) {
        return // 让它正常走默认下载行为（操作系统的另存为对话框）
      }

      try {
        if (!existsSync(portalDownloadStagingFolder)) mkdirSync(portalDownloadStagingFolder, { recursive: true })
      } catch (e) {
        console.warn('[will-download] 建目录失败', e)
      }

      const safe = filename.replace(/[\\/:*?"<>|]/g, '_')
      const ts = localDownloadTimestamp()
      const dotIdx = safe.lastIndexOf('.')
      const stem = dotIdx > 0 ? safe.slice(0, dotIdx) : safe
      const ext = dotIdx > 0 ? safe.slice(dotIdx) : '.xls'
      const fullPath = uniqueDownloadPath(portalDownloadStagingFolder, `${stem}_${ts}${ext}`)

      // setSavePath 必须同步调用。内容识别只能在下载完成、文件实际落盘后执行。
      item.setSavePath(fullPath)

      item.once('done', async (_e, state) => {
        if (state === 'completed') (await routeCompletedPortalWorkbook(fullPath, filename, url, hostWindow))
        else if (!hostWindow.isDestroyed()) hostWindow.webContents.send('integration:webview-download-done', {
          ok: false,
          state,
          originalName: filename,
          savedPath: fullPath,
          url
        })
      })
    } catch (error) {
      console.warn('[will-download] 处理异常', error)
    }
  })
}

function hostWindowFor(wc: Electron.WebContents): BrowserWindow | null {
  const owner = BrowserWindow.fromWebContents(wc)
  if (owner) return owner
  return BrowserWindow.getAllWindows()[0] || null
}

function createWindow(): void {
  const mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 1100,
    minHeight: 720,
    title: appDisplayName,
    autoHideMenuBar: true,
    icon: getWindowIconPath(),
    webPreferences: {
      preload: join(__dirname, 'preload.js'),
      sandbox: true,
      additionalArguments: [`--payroll-instance-summary=${encodeURIComponent(JSON.stringify(payrollInstance))}`],
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: !isolatedDevelopment,
      devTools: !isolatedDevelopment,
      webviewTag: !isolatedDevelopment
    }
  })

  mainWindowRef = mainWindow
  if (isolatedDevelopment) {
    mainWindow.on('page-title-updated', event => { event.preventDefault(); mainWindow.setTitle(appDisplayName) })
    mainWindow.webContents.on('will-attach-webview', event => event.preventDefault())
  }
  const page = isDev && process.env.VITE_DEV_SERVER_URL
    ? process.env.VITE_DEV_SERVER_URL : pathToFileURL(join(__dirname, '../dist/index.html')).href
  trustMainWindow(mainWindow.webContents, page)
  installWindowSecurity(mainWindow.webContents)
  mainWindow.maximize()

  if (isDev && process.env.VITE_DEV_SERVER_URL) {
    void mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL)
  } else {
    void mainWindow.loadFile(join(__dirname, '../dist/index.html'))
  }

  if (!isolatedDevelopment && isDev && process.env.PAYROLL_OPEN_DEVTOOLS === '1') {
    mainWindow.webContents.openDevTools({ mode: 'detach' })
  }

  // 开发期排障：把渲染层的 console 和未捕获错误转发到主进程终端。
  // 渲染层报错平时只落在 DevTools 里，终端看不到，出问题时很难定位。
  // 仅开发模式生效，打包版走不到这里。
  if (isDev) {
    mainWindow.webContents.on('console-message', (_event, level, message, line, sourceId) => {
      if (level >= 2) console.error(`[渲染层] ${message}  (${sourceId}:${line})`)
    })
    mainWindow.webContents.on('render-process-gone', (_event, details) => {
      console.error('[渲染层] 进程异常退出：', details.reason)
    })
  }

  // 拦截 webview 内的弹窗（window.open / target=_blank），转成宿主侧 "新标签" 请求
  mainWindow.webContents.on('did-attach-webview', (_event, guestWebContents) => {
    guestWebContents.setWindowOpenHandler(({ url, disposition }) => {
      // 通知宿主开新标签
      mainWindow.webContents.send('integration:webview-open-tab', {
        sourceWebContentsId: guestWebContents.id,
        url,
        disposition
      })
      return { action: 'deny' }
    })

    // 给该 webview 的 session 装下载拦截（同一 partition 多次挂载会被 WeakSet 去重）
    const host = hostWindowFor(mainWindow.webContents) || mainWindow
    installDownloadInterception(guestWebContents.session, host)

    // 外部站点 webview：每个 frame 加载完成时自动填充已保存的账号密码（只填不点）。
    // 按 frame 注入而非只在顶层跑 window.frames 遍历——公积金登录框在 iframe 里，且在 webview 中
    // 可能跨域，顶层 JS 读不到；主进程按 frame 注入是特权操作，同域/跨域都能填到。
    const siteKey = externalSiteSessions.get(guestWebContents.session)
    if (siteKey) {
      guestWebContents.on(
        'did-frame-finish-load',
        (_event, _isMainFrame, frameProcessId, frameRoutingId) => {
          const frame = webFrameMain.fromId(frameProcessId, frameRoutingId)
          if (frame) void autofillExternalSiteCredential(guestWebContents, frame, siteKey)
        }
      )
    }
  })

  // 下载拦截在每个 webview attach 后按其独立 partition 安装。
}

// 预建外部站点分区 session 并挂下载拦截：即便用户尚未打开对应页签，
// externalSiteSessions 也已登记，之后该分区 webview 的下载会走「下载待识别」分支。
function registerExternalSiteSessions(hostWindow: BrowserWindow): void {
  for (const key of EXTERNAL_SITE_KEYS) {
    const siteSession = session.fromPartition(externalSitePartition(key))
    externalSiteSessions.set(siteSession, key)
    installDownloadInterception(siteSession, hostWindow)
  }
}

function safeHost(url: string | undefined): string {
  try {
    return new URL(url || '').host.toLowerCase()
  } catch {
    return ''
  }
}

// 可注册域（registrable domain）：用于判定某 frame 是否属于“本站自己”。
// 处理 gov.cn / com.cn 等二级公共后缀：rs.jshrss.jiangsu.gov.cn → jiangsu.gov.cn；
// wt.sqzfgjj.cn → sqzfgjj.cn。第三方（如验证码 gtimg.com）落在不同可注册域，会被排除。
function registrableDomain(host: string): string {
  const parts = host.split('.').filter(Boolean)
  if (parts.length <= 2) return parts.join('.')
  const twoLevelTlds = new Set([
    'gov.cn',
    'com.cn',
    'org.cn',
    'net.cn',
    'edu.cn',
    'ac.cn',
    'mil.cn'
  ])
  const lastTwo = parts.slice(-2).join('.')
  return twoLevelTlds.has(lastTwo) ? parts.slice(-3).join('.') : lastTwo
}

// 外部站点某 frame 加载完成时，用主进程解密出的账号密码填充其登录框（只填不点）。
// 明文只在主进程与目标 frame 之间流转，不经过渲染进程；且只注入“与顶层同一可注册域”的
// frame——绝不把密码注入第三方（验证码/统计等）跨域 iframe。
async function autofillExternalSiteCredential(
  guest: Electron.WebContents,
  frame: Electron.WebFrameMain,
  siteKey: ExternalSiteKey
): Promise<void> {
  try {
    if (guest.isDestroyed() || !frame) return
    const topReg = registrableDomain(safeHost(guest.mainFrame.url))
    const frameReg = registrableDomain(safeHost(frame.url))
    if (!topReg || !frameReg || frameReg !== topReg) return
    const secret = await readExternalSiteCredentialSecret(siteKey)
    if (!secret || (!secret.code && !secret.username && !secret.password)) return
    await frame.executeJavaScript(
      buildExternalSiteAutofillScript(secret.username, secret.password, secret.code),
      true
    )
  } catch (error) {
    console.warn('[autofill] 外部站点填充失败', error)
  }
}

app.whenReady().then(async () => {
  if (!hasSingleInstanceLock) return

  // 数据目录不可写：日志也写不进去，只能直接告知并退出。
  // 这一步必须在 installMainProcessLogging 之前——它本身就要写数据目录。
  if (dataRootResolution.reason === 'failed') {
    dialog.showErrorBox(
      `${appDisplayName}无法启动`,
      [
        dataRootResolution.failureMessage ?? '无法创建数据目录。',
        '',
        '目录位置是固定的，程序不会自动换到别处——换了会把数据劈成两份。'
      ].join('\n')
    )
    app.quit()
    return
  }

  const restoreMaintenance = readRestoreMaintenanceRequired()
  if (restoreMaintenance) {
    await offerEmergencyRestore(`数据恢复未完成：${restoreMaintenance.message}\n\n原安全备份或原件位置：${restoreMaintenance.safetyBackupPath}`)
    app.quit()
    return
  }

  if (isolatedDevelopment && process.argv.some(arg => arg.startsWith('--gongzi-restore-file='))) {
    assertDevelopmentExternalAction('启动恢复正式备份')
  }
  if (!isolatedDevelopment && await runScheduledRestoreAtStartup()) return
  if (isolatedDevelopment) isolateRendererNetwork(session.defaultSession)

  installMainProcessLogging()
  appendMainLog('info', 'startup', `应用启动 ${appDisplayName} v${app.getVersion()}`)
  ensureBusinessFolders()
  ensureImportFolderDesktopShortcut()

  // 先初始化数据库和注册 IPC，再建窗。渲染层不得在 handler 尚未注册时启动，
  // 否则慢磁盘/首次迁移时会把 "No handler" 当成未登录且不再重试。
  const dbReady = getDatabase()

  try {
    await dbReady
  } catch (error) {
    // 数据库打不开继续跑只会让后续每个操作散点报错——明示并退出（R-07 fail-fast）。
    appendMainLog('fatal', 'startup', '数据库初始化失败', error)
    await offerEmergencyRestore(`工资数据库无法打开：${error instanceof Error ? error.message : String(error)}`)
    app.quit()
    return
  }
  try {
    const recoveredCount = await recoverInterruptedTemporaryPayrollVoucherPushes(await dbReady)
    if (recoveredCount > 0) {
      appendMainLog('warn', 'startup', `已将 ${recoveredCount} 条中断的校聘凭证推送恢复为待核实（unknown）`)
    }
  } catch (error) {
    appendMainLog('warn', 'startup', '恢复中断的校聘凭证推送状态失败', error)
  }
  // 每日自动备份（保留最近 14 份），失败只记日志不打扰启动
  runDailyAutoBackup().catch((error) => {
    console.error('每日自动备份失败', error)
  })
  // IPC 注册依赖 DB 已就绪。
  try {
    registerAppIpc()
    registerLicenseIpc()
  } catch (error) {
    appendMainLog('fatal', 'startup', '业务模块初始化失败', error)
    dialog.showErrorBox(
      '业务模块初始化失败',
      `业务模块或接口初始化失败，程序无法继续运行。\n\n${error instanceof Error ? error.message : String(error)}\n\n请保留当前数据，不要反复操作；排除磁盘或数据库问题后重试。`
    )
    app.quit()
    return
  }

  createWindow()
  if (mainWindowRef && !isolatedDevelopment) registerExternalSiteSessions(mainWindowRef)

  // 同步表分类登记与校验（方案阶段 A）。放在报账迁移之后，确保系统表、工作表业务表、
  // 服务表与报账表都已建好，校验可覆盖全部实际存在的表。任何未登记业务表都属于
  // 发布阻断问题，不能带着“只告警”的未知同步边界继续运行。
  const database = await dbReady
  try {
    const registry = await ensureSyncTableRegistry(database, { strict: true })
    appendMainLog(
      registry.unclassified.length > 0 ? 'warn' : 'info',
      'sync-registry',
      `同步表登记校验完成：同步 ${registry.counts.sync}、本地 ${registry.counts.local}、派生 ${registry.counts.derived}` +
        (registry.unclassified.length > 0 ? `；未登记 ${registry.unclassified.length} 张：${registry.unclassified.join('、')}` : '')
    )
  } catch (error) {
    appendMainLog('fatal', 'sync-registry', '同步表登记校验失败，程序已停止', error)
    dialog.showErrorBox(
      '数据同步登记不完整',
      `发现数据库中有尚未明确同步规则的数据表，程序已停止，避免两台电脑的数据出现遗漏。\n\n${error instanceof Error ? error.message : String(error)}\n\n请升级到修复版本后重试。`
    )
    app.quit()
    return
  }

  try {
    // 同步基础表 + sync_uid 列（全部新增，不改业务行为）。
    const schema = await ensureSyncSchema(database)
    if (schema.addedSyncUidTables.length > 0) {
      appendMainLog(
        'info',
        'sync-schema',
        `已为 ${schema.addedSyncUidTables.length} 张同步表补建 sync_uid 列`
      )
    }
    if (isolatedDevelopment) {
      await setSyncCaptureSuppressed(database, true)
    } else {
      await initializeUnifiedSyncRuntime(database)
    }
  } catch (error) {
    appendMainLog('fatal', 'sync-runtime', '同步基础设施初始化失败，程序已停止', error)
    dialog.showErrorBox(
      '数据同步初始化失败',
      `同步结构或变更采集保护未能完整启动，程序已停止，避免两台电脑出现漏同步。\n\n${error instanceof Error ? error.message : String(error)}\n\n请升级或修复数据库问题后重试。`
    )
    app.quit()
    return
  }

  try {
    const { hasIncompleteInitialSync } = await import('./services/sync/syncBusinessGuard')
    if (!hasIncompleteInitialSync(database)) {
      const townshipAnnualIncrease = await applyAnnualTownshipYearIncreaseIfNeeded()
      if (townshipAnnualIncrease.applied) {
        console.info(
          `乡镇补贴年度递增已执行：${townshipAnnualIncrease.year}，影响 ${townshipAnnualIncrease.affectedRows} 行`
        )
        for (const warning of townshipAnnualIncrease.warnings) {
          console.warn(`乡镇补贴年度递增提醒：${warning}`)
        }
      }
    }
  } catch (error) {
    console.error('乡镇补贴年度递增检查失败', error)
  }

  if (!isolatedDevelopment) {
    startExcelImportWatcher().catch((error) => {
      console.error('Excel 导入监听启动失败', error)
    })
    startArchiveImportWatcher().catch((error) => {
      console.error('工资档案目录监听启动失败', error)
    })
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

app.on('before-quit', () => {
  closeWorkbookWorkers()
  closeArchiveOcrPersistentWorkers()
  void stopArchiveImportWatcher()
})
