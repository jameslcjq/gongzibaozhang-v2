import { session, type Session, type WebContents, type WebPreferences } from 'electron'
import { getDatabaseSync } from '../db/connection'
import { normalizeExternalSiteUrls } from '../../shared/externalSites'
import { isAllowedPortalUrl } from '../../shared/portalHost'

export function allowedGuestUrl(url: string, partition: string): boolean {
  try {
    const target = new URL(url)
    if (target.username || target.password) return false
    if (/^(persist:integrated-portal2?-|budget-key-)/.test(partition)) {
      return isAllowedPortalUrl(url, process.env)
    }
    const site = partition === 'persist:external-renshe' ? 'renshe' : partition === 'persist:external-gongjijin' ? 'gongjijin' : undefined
    if (!site || target.protocol !== 'https:') return false
    const row = getDatabaseSync().prepare('SELECT value FROM app_settings WHERE key = ?').get('external-site-urls') as { value?: string } | undefined
    const config = normalizeExternalSiteUrls(row?.value ? JSON.parse(row.value) : {})
    return target.origin === new URL(config[site]).origin
  } catch { return false }
}

export function installWindowSecurity(contents: WebContents): void {
  const partitions = new Map<Session, string>()
  contents.on('will-navigate', event => event.preventDefault())
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  contents.on('will-attach-webview', (event, preferences: WebPreferences, params) => {
    const partition = String(params.partition || '')
    if (!allowedGuestUrl(params.src, partition)) { event.preventDefault(); return }
    partitions.set(session.fromPartition(partition), partition)
    delete preferences.preload
    preferences.nodeIntegration = false
    preferences.nodeIntegrationInSubFrames = false
    preferences.nodeIntegrationInWorker = false
    preferences.contextIsolation = true
    preferences.sandbox = true
    preferences.webSecurity = true
    preferences.allowRunningInsecureContent = false
    preferences.webviewTag = false
  })
  contents.on('did-attach-webview', (_event, guest) => {
    const partition = partitions.get(guest.session) || ''
    guest.on('will-navigate', (event, url) => {
      if (!allowedGuestUrl(url, partition)) event.preventDefault()
    })
    guest.on('will-redirect', (event, url) => {
      if (!allowedGuestUrl(url, partition)) event.preventDefault()
    })
    guest.session.setPermissionRequestHandler((_wc, _permission, callback) => callback(false))
    guest.session.setPermissionCheckHandler(() => false)
  })
}
