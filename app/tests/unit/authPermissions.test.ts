import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ files: new Map<string, any>(), sealed: new Map<string, string>(), encryption: true }))
vi.mock('electron', () => ({
  app: { getPath: () => '/isolated-auth-test' },
  safeStorage: {
    isEncryptionAvailable: () => state.encryption,
    encryptString: (value: string) => {
      const id = `protected-${state.sealed.size}`
      state.sealed.set(id, value)
      return Buffer.from(id)
    },
    decryptString: (value: Buffer) => {
      const text = state.sealed.get(value.toString())
      if (!text) throw new Error('Invalid encrypted credential')
      return text
    }
  }
}))
vi.mock('node:fs', () => ({
  existsSync: (p: string) => state.files.has(p), mkdirSync: () => undefined,
  writeFileSync: (p: string, v: any) => state.files.set(p, v),
  readFileSync: (p: string) => state.files.get(p), rmSync: (p: string) => state.files.delete(p)
}))
const original = { users: process.env.GONGZI_AUTH_USERS, roles: process.env.GONGZI_LOCAL_ROLES, payroll: process.env.PAYROLL_LOCAL_ROLES }
beforeEach(() => {
  vi.resetModules(); state.files.clear(); state.sealed.clear(); state.encryption = true
  delete process.env.GONGZI_AUTH_USERS; delete process.env.GONGZI_LOCAL_ROLES; delete process.env.PAYROLL_LOCAL_ROLES
})
afterEach(() => {
  for (const [key, value] of Object.entries({ GONGZI_AUTH_USERS: original.users, GONGZI_LOCAL_ROLES: original.roles, PAYROLL_LOCAL_ROLES: original.payroll })) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value
  }
})
const password = 'test-secure-password'
describe('登录凭据与权限', () => {
  it('admin / 123456 可直接登录，错误密码仍拒绝', async () => {
    const auth = await import('../../src/main/core/auth/authService')
    expect(auth.login({ username: 'admin', password: '123456' })).toMatchObject({ authenticated: true, username: 'admin' })
    expect(() => auth.login({ username: 'admin', password: 'wrong' })).toThrow('用户名或密码错误')
  })
  it('默认密码登录后记住登录可恢复，退出清除会话', async () => {
    let auth = await import('../../src/main/core/auth/authService')
    expect(auth.login({ username: 'payroll', password: '123456' }).roles).toEqual(['payroll-admin'])
    vi.resetModules(); auth = await import('../../src/main/core/auth/authService')
    expect(auth.getCurrentAuthSession()).toMatchObject({ authenticated: true, username: 'payroll' })
    expect(auth.login({ username: 'payroll', password: '123456' }).authenticated).toBe(true)
    auth.logout(); expect(auth.getCurrentAuthSession().authenticated).toBe(false)
  })
  it('纯用户名伪造和损坏凭据均不能恢复登录', async () => {
    const { join } = await import('node:path')
    for (const value of [{ username: 'admin' }, { credential: Buffer.from('forged').toString('base64') }]) {
      vi.resetModules()
      state.files.set(join('/isolated-auth-test', 'auth-remember.json'), JSON.stringify(value))
      const auth = await import('../../src/main/core/auth/authService')
      expect(auth.getCurrentAuthSession().authenticated).toBe(false)
    }
  })
  it('配置的密码或角色变化后旧免登录凭据失效', async () => {
    process.env.GONGZI_AUTH_USERS = JSON.stringify([{ username: 'account', password, roles: ['payroll-admin'] }])
    let auth = await import('../../src/main/core/auth/authService')
    auth.login({ username: 'account', password })
    process.env.GONGZI_AUTH_USERS = JSON.stringify([{ username: 'account', password: 'changed-password', roles: ['payroll-viewer'] }])
    vi.resetModules(); auth = await import('../../src/main/core/auth/authService')
    expect(auth.getCurrentAuthSession().authenticated).toBe(false)
  })
  it('系统加密不可用时不落盘免登录凭据', async () => {
    state.encryption = false
    process.env.GONGZI_AUTH_USERS = JSON.stringify([{ username: 'account', password, roles: ['payroll-viewer'] }])
    const auth = await import('../../src/main/core/auth/authService')
    expect(auth.login({ username: 'account', password }).authenticated).toBe(true)
    expect(state.files.size).toBe(0)
  })
  it('未登录不授予权限，登录后遵守角色范围', async () => {
    const auth = await import('../../src/main/core/auth/authService')
    const permissions = await import('../../src/main/core/permissions/permissions')
    expect(permissions.hasPermission('payroll.view')).toBe(false)
    auth.login({ username: 'payroll', password: '123456', remember: false })
    expect(permissions.hasPermission('payroll.manage')).toBe(true)
    expect(permissions.hasPermission('reimbursement.manage')).toBe(false)
  })
})
