import { describe, expect, it, vi } from 'vitest'
import { roleHasPermission } from '../../src/shared/permissions'
const state = vi.hoisted(() => ({ roles: ['payroll-viewer'] }))
vi.mock('electron', () => ({ ipcMain: {} }))
vi.mock('../../src/main/services/sync/syncBusinessGuard', () => ({ assertIpcInitialSyncReady: async () => {} }))
vi.mock('../../src/main/core/audit/auditLog', () => ({ writeAuditLog: () => undefined }))
vi.mock('../../src/main/services/licenseService', () => ({ getCachedLicenseStatus: async () => ({ valid: true }) }))
vi.mock('../../src/main/core/permissions/permissions', () => ({
  assertPermission: (permission: any) => { if (!roleHasPermission(state.roles, permission)) throw new Error('缺少权限') }
}))
import { assertIpcSecurity } from '../../src/main/ipc/ipcSecurity'
import { trustMainWindow } from '../../src/main/ipc/ipcGuard'
const frame = { url: 'file:///app/index.html' }
const sender = { isDestroyed: () => false, mainFrame: frame } as any
trustMainWindow(sender, frame.url)
const event = { sender, senderFrame: frame } as any
describe('工资写接口权限矩阵', () => {
  it('R-GZ-20261017-ANNUAL-A 年度导出和确认写入均要求工资写权限并审计', async () => {
    for (const channel of ['social-base:export', 'social-base:apply']) {
      state.roles = ['payroll-viewer']
      await expect(assertIpcSecurity(event, channel)).rejects.toThrow('缺少权限')
      state.roles = ['payroll-user']
      const policy = await assertIpcSecurity(event, channel)
      expect(policy.permission).toBe('payroll.edit')
      expect(policy.audit).toBe(true)
      expect(policy.licenseFree).not.toBe(true)
    }
  })
  it('R-GZ-20261014-25 历史工资与初始化进度遵守工资查看权限', async () => {
    for (const channel of ['integrated-salary:progress', 'history-salary:list-periods', 'history-salary:query-records', 'history-salary:get-record-raw']) {
      for (const role of ['reimbursement-viewer', 'reimbursement-user', 'reimbursement-admin']) {
        state.roles = [role]
        await expect(assertIpcSecurity(event, channel)).rejects.toThrow('缺少权限')
      }
      for (const role of ['payroll-viewer', 'payroll-user', 'payroll-admin']) {
        state.roles = [role]
        await expect(assertIpcSecurity(event, channel)).resolves.toMatchObject({ permission: 'payroll.view' })
      }
    }
  })
  it('旧工资初始化写入通道已移除，查看进度仍需授权', async () => {
    state.roles = ['payroll-admin']
    await expect(assertIpcSecurity(event, 'integrated-salary:initialize')).rejects.toThrow('未配置权限策略')
    expect((await assertIpcSecurity(event, 'integrated-salary:progress')).licenseFree).not.toBe(true)
  })
  it('只读角色不能月结、反月结、删记录或运行写工作流', async () => {
    state.roles = ['payroll-viewer']
    for (const channel of ['monthly-payroll:archive-run', 'monthly-payroll:cancel-month-close', 'monthly-payroll:delete-run', 'app:run-workflow', 'monthly-payroll:update-review-status', 'monthly-payroll:export-import-files', 'performance-payroll:generate-from-history', 'personnel-expense-plan:prefill']) {
      await expect(assertIpcSecurity(event, channel)).rejects.toThrow('缺少权限')
    }
    await expect(assertIpcSecurity(event, 'monthly-payroll:get-run-report')).resolves.toBeDefined()
  })
  it('普通工资用户可处理工资，但月结管理需管理员', async () => {
    state.roles = ['payroll-user']
    await expect(assertIpcSecurity(event, 'app:run-workflow')).resolves.toBeDefined()
    await expect(assertIpcSecurity(event, 'monthly-payroll:archive-run')).rejects.toThrow()
    state.roles = ['payroll-admin']
    await expect(assertIpcSecurity(event, 'monthly-payroll:archive-run')).resolves.toBeDefined()
    await expect(assertIpcSecurity(event, 'monthly-payroll:cancel-month-close')).resolves.toBeDefined()
  })
  it('未知工资接口默认需要写权限', async () => {
    state.roles = ['payroll-viewer']
    await expect(assertIpcSecurity(event, 'monthly-payroll:future-operation')).rejects.toThrow()
  })
})
