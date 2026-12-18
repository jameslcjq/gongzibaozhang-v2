import { readFileSync, readdirSync } from 'node:fs'
import { resolve, join } from 'node:path'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'
vi.mock('electron', () => ({ ipcMain: {} }))
vi.mock('../../src/main/core/audit/auditLog', () => ({ writeAuditLog() {} }))
vi.mock('../../src/main/core/permissions/permissions', () => ({ assertPermission() {} }))
vi.mock('../../src/main/services/licenseService', () => ({ getCachedLicenseStatus: async () => ({ valid: true }) }))
import { assertTrustedIpcSender, trustMainWindow } from '../../src/main/ipc/ipcGuard'
import { getIpcChannelPolicy } from '../../src/main/ipc/ipcSecurity'

describe('IPC 信任边界', () => {
  it('拒绝其他窗口、子框架、导航后的页面和已关闭窗口', () => {
    const frame = { url: 'file:///app/index.html#/home' }
    let destroyed = false
    const sender = { mainFrame: frame, isDestroyed: () => destroyed } as any
    trustMainWindow(sender, 'file:///app/index.html')
    expect(() => assertTrustedIpcSender({ sender, senderFrame: frame } as any)).not.toThrow()
    for (const event of [{ sender: { ...sender }, senderFrame: frame }, { sender, senderFrame: { ...frame } }]) {
      expect(() => assertTrustedIpcSender(event as any)).toThrow()
    }
    frame.url = 'https://untrusted.example/'
    expect(() => assertTrustedIpcSender({ sender, senderFrame: frame } as any)).toThrow()
    frame.url = 'file:///app/index.html'
    destroyed = true
    expect(() => assertTrustedIpcSender({ sender, senderFrame: frame } as any)).toThrow()
  })
  it('所有现有业务注册均有显式策略，未知通道拒绝', () => {
    const channels = new Set<string>()
    function scan(dir: string) {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name)
        if (entry.isDirectory()) { scan(path); continue }
        if (!path.endsWith('.ts')) continue
        const source = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true)
        function visit(node: ts.Node) {
          if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'handle' && node.expression.expression.getText(source) !== 'protocol') {
            const arg = node.arguments[0]
            if (arg && ts.isStringLiteral(arg)) channels.add((path.includes(`${require('node:path').sep}reimbursement${require('node:path').sep}`) ? 'reimbursement:' : '') + arg.text)
          }
          ts.forEachChild(node, visit)
        }
        visit(source)
      }
    }
    scan(resolve('src/main'))
    // 下限只防扫描器静默失效（扫不到任何注册），不是通道数量要求；移除报账通道后约 170+ 条。
    expect(channels.size).toBeGreaterThan(150)
    for (const channel of channels) expect(() => getIpcChannelPolicy(channel), channel).not.toThrow()
    for (const channel of ['unknown:write', 'reimbursement:future:read', '__proto__']) expect(() => getIpcChannelPolicy(channel)).toThrow('未配置权限策略')
  })
})
