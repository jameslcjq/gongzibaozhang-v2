import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { IPC_CHANNEL_POLICIES } from '../../src/main/ipc/ipcChannelPolicies'
import { permissionsForRoles, roleHasPermission } from '../../src/shared/permissions'

describe('工资档案权限拆分与 IPC 策略守卫', () => {
  it('archiveIpc 注册的所有通道均已登记在 IPC_CHANNEL_POLICIES 且无一设置 licenseFree', () => {
    const src = readFileSync(resolve('src/main/ipc/handlers/archiveIpc.ts'), 'utf8')
    const registered = [...src.matchAll(/ipcMain\.handle\(\s*['"]([^'"]+)['"]/g)].map((m) => m[1])
    expect(registered.length).toBeGreaterThanOrEqual(28)

    for (const channel of registered) {
      expect(channel.startsWith('payroll-archive:')).toBe(true)
      const policy = IPC_CHANNEL_POLICIES[channel]
      expect(policy, `缺少策略登记：${channel}`).toBeDefined()
      expect(policy.module).toBe('archive')
      expect(policy.licenseFree).not.toBe(true)
      expect(policy.permission).toBeDefined()
    }
  })

  it('看原图、采集、复核、绑定、事件与导出/恢复通道均强制开启审计', () => {
    const auditedChannels = [
      'payroll-archive:view-original',
      'payroll-archive:pick-and-import',
      'payroll-archive:record-manual-row',
      'payroll-archive:save-revision',
      'payroll-archive:create-person',
      'payroll-archive:confirm-binding',
      'payroll-archive:revoke-binding',
      'payroll-archive:record-event',
      'payroll-archive:audit-originals',
      'payroll-archive:export-offline-backup',
      'payroll-archive:restore-offline-backup'
    ]
    for (const channel of auditedChannels) {
      expect(IPC_CHANNEL_POLICIES[channel]?.audit, `${channel} 必须开启审计`).toBe(true)
    }
    expect(IPC_CHANNEL_POLICIES['payroll-archive:view-original'].permission).toBe('archive.view_original')
    expect(IPC_CHANNEL_POLICIES['payroll-archive:pick-and-import'].permission).toBe('archive.collect')
    expect(IPC_CHANNEL_POLICIES['payroll-archive:confirm-binding'].permission).toBe('archive.review')
    expect(IPC_CHANNEL_POLICIES['payroll-archive:export-offline-backup'].permission).toBe('archive.export')
  })

  it('人事与独立档案角色默认不含任何工资或报账明细权限，且看原图按权限隔离', () => {
    const hrPerms = permissionsForRoles(['hr-operator'])
    expect(hrPerms).toContain('archive.view')
    expect(hrPerms).toContain('archive.review')
    expect(hrPerms).not.toContain('payroll.view')
    expect(hrPerms).not.toContain('payroll.edit')
    expect(hrPerms).not.toContain('reimbursement.view')
    expect(hrPerms).not.toContain('archive.view_original')

    expect(roleHasPermission(['archive-viewer'], 'archive.view')).toBe(true)
    expect(roleHasPermission(['archive-viewer'], 'archive.view_original')).toBe(false)
    expect(roleHasPermission(['archive-viewer'], 'archive.collect')).toBe(false)
    expect(roleHasPermission(['archive-viewer'], 'payroll.view')).toBe(false)

    expect(roleHasPermission(['archive-operator'], 'archive.collect')).toBe(true)
    expect(roleHasPermission(['archive-operator'], 'archive.view_original')).toBe(true)
    expect(roleHasPermission(['archive-operator'], 'archive.review')).toBe(true)
    expect(roleHasPermission(['archive-operator'], 'archive.export')).toBe(false)
    expect(roleHasPermission(['archive-operator'], 'payroll.view')).toBe(false)

    // 归档机兼岗角色可拥有完整档案权限
    expect(roleHasPermission(['payroll-admin'], 'archive.export')).toBe(true)
    expect(roleHasPermission(['system-admin'], 'archive.view_original')).toBe(true)
  })
})
