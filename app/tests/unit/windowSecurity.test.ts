import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
const state = vi.hoisted(() => ({ sessions: new Map<string, any>() }))
vi.mock('electron', () => ({ session: { fromPartition: (key: string) => {
  if (!state.sessions.has(key)) state.sessions.set(key, { setPermissionRequestHandler: vi.fn(), setPermissionCheckHandler: vi.fn() })
  return state.sessions.get(key)
} } }))
vi.mock('../../src/main/db/connection', () => ({ getDatabaseSync: () => ({ prepare: () => ({ get: () => undefined }) }) }))
import { allowedGuestUrl, installWindowSecurity } from '../../src/main/security/windowSecurity'
describe('远程 webview 挂载与导航', () => {
  it('限制固定分区及精确来源，拒绝凭据 URL 和伪造域名', () => {
    expect(allowedGuestUrl('http://172.24.147.202/portal/login', 'persist:integrated-portal-512001-0101')).toBe(true)
    expect(allowedGuestUrl('https://rs.jshrss.jiangsu.gov.cn/index/', 'persist:external-renshe')).toBe(true)
    for (const url of ['file:///secret', 'http://172.24.147.202.evil.test/', 'http://user:pass@172.24.147.202/']) {
      expect(allowedGuestUrl(url, 'persist:integrated-portal-512001-0101')).toBe(false)
    }
    expect(allowedGuestUrl('http://172.24.147.202/', 'persist:unregistered')).toBe(false)
  })
  it('挂载前移除 preload 和 Node 权限，首个重定向也受来源限制', () => {
    const main = Object.assign(new EventEmitter(), { setWindowOpenHandler: vi.fn() })
    installWindowSecurity(main as any)
    const event = { preventDefault: vi.fn() }
    const preferences: any = { preload: 'evil.js', nodeIntegration: true, sandbox: false }
    const partition = 'persist:integrated-portal-512001-0101'
    main.emit('will-attach-webview', event, preferences, { partition, src: 'http://172.24.147.202/portal/login' })
    expect(event.preventDefault).not.toHaveBeenCalled()
    expect(preferences.preload).toBeUndefined()
    expect(preferences.nodeIntegration).toBe(false)
    expect(preferences.sandbox).toBe(true)
    const guest = Object.assign(new EventEmitter(), { session: state.sessions.get(partition) })
    main.emit('did-attach-webview', {}, guest)
    guest.emit('will-redirect', event, 'http://172.24.147.202/portal/home')
    expect(event.preventDefault).not.toHaveBeenCalled()
    guest.emit('will-redirect', event, 'https://evil.test/')
    expect(event.preventDefault).toHaveBeenCalledOnce()
  })
})
