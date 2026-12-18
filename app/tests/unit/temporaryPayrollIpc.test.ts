import { readFileSync, mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { transformSync } from 'esbuild'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { roleHasPermission } from '../../src/shared/permissions'
import { temporaryPayrollOutputFixture } from '../fixtures/temporaryPayrollLedgerOutput'
import type { SaveTemporaryPayrollLedgerInput } from '../../src/shared/temporaryPayrollLedger'

const state = vi.hoisted(() => ({
  roles: ['payroll-user'], licensed: true, initialized: true, logs: [] as string[],
  preview: vi.fn(), commit: vi.fn(), reconcile: vi.fn(), list: vi.fn(), get: vi.fn(), save: vi.fn(),
  generate: vi.fn(), push: vi.fn(), remove: vi.fn(), outputs: vi.fn(), html: vi.fn(), excel: vi.fn(), pdf: vi.fn(), print: vi.fn()
}))
vi.mock('electron', () => ({ ipcMain: {} }))
vi.mock('../../src/main/config/paths', () => ({ getImportPath: () => '/fictional-instance/import' }))
vi.mock('../../src/main/services/mainLog', () => ({
  appendMainLog: (_kind: string, _title: string, body: string) => state.logs.push(body)
}))
vi.mock('../../src/main/services/licenseService', () => ({
  getCachedLicenseStatus: async () => ({ valid: state.licensed, message: '测试授权无效' })
}))
vi.mock('../../src/main/core/permissions/permissions', () => ({
  assertPermission: (permission: Parameters<typeof roleHasPermission>[1]) => {
    if (!roleHasPermission(state.roles, permission)) throw new Error('缺少权限')
  }
}))
vi.mock('../../src/main/services/sync/syncBusinessGuard', () => ({
  assertIpcInitialSyncReady: async () => { if (!state.initialized) throw new Error('请完成首次同步') }
}))
vi.mock('../../src/main/services/temporary-payroll/temporaryPayrollStore', () => ({
  previewTemporaryPayrollImport: state.preview, commitTemporaryPayrollImport: state.commit
}))
vi.mock('../../src/main/services/temporary-payroll/temporaryPayrollReconcileService', () => ({ runTemporaryPayrollReconcile: state.reconcile }))
vi.mock('../../src/main/services/temporary-payroll/temporaryPayrollTaxReview', () => ({ previewTemporaryPayrollTax: state.preview, generateTemporaryPayrollAfterTaxReview: state.generate }))
vi.mock('../../src/main/services/temporary-payroll/temporaryIndependentMonthCloseService', () => ({ closeTemporaryPayrollMonth: state.commit }))
vi.mock('../../src/main/services/temporary-payroll/temporaryPayrollLedgerService', () => ({
  deleteTemporaryPayrollRecords: state.remove, listTemporaryPayrollLedgerPeriods: state.list, getTemporaryPayrollLedger: state.get, saveTemporaryPayrollLedger: state.save
}))
vi.mock('../../src/main/services/temporary-payroll/temporaryPayrollOutputService', () => ({
  deleteTemporaryPayrollOutputs: state.remove, getTemporaryPayrollOutputBundle: state.get, exportCombinedPayrollReport: state.excel,
  generateTemporaryPayrollAccounting: state.generate, setTemporaryPayrollVoucherPush: state.push, listTemporaryPayrollOutputs: state.outputs, getTemporaryPayrollReportHtml: state.html, exportTemporaryPayrollReportExcel: state.excel,
  exportTemporaryPayrollReportPdf: state.pdf, printTemporaryPayrollReport: state.print
}))
import { registerTemporaryPayrollIpc } from '../../src/main/ipc/handlers/temporaryPayrollIpc'
import { createSecureIpcMain } from '../../src/main/ipc/ipcSecurity'
import { trustMainWindow } from '../../src/main/ipc/ipcGuard'

const handlers = new Map<string, (event: never, ...args: unknown[]) => unknown>()
const frame = { url: 'file:///fictional-app/index.html' }
const sender = { isDestroyed: () => false, mainFrame: frame }
const event = { sender, senderFrame: frame }
let api: import('../../src/preload/preload').SalaryApi

beforeEach(() => {
  state.roles = ['payroll-user']; state.licensed = true; state.initialized = true; state.logs.length = 0
  for (const value of Object.values(state)) if (vi.isMockFunction(value)) value.mockReset()
  handlers.clear()
  trustMainWindow(sender as never, frame.url)
  registerTemporaryPayrollIpc(createSecureIpcMain({ handle: (channel, listener) => { handlers.set(channel, listener as never) } }))
  // 执行真正的 preload：校验参数经过 contextBridge、授权包装和业务 IPC 后仍完整。
  const source = readFileSync(new URL('../../src/preload/preload.ts', import.meta.url), 'utf8')
  const { code } = transformSync(source, { loader: 'ts', format: 'cjs', target: 'es2022' })
  const module = { exports: {} }
  const electron = {
    contextBridge: { exposeInMainWorld: (name: string, value: unknown) => { if (name === 'salaryApi') api = value as typeof api } },
    ipcRenderer: { invoke: (channel: string, ...args: unknown[]) => {
      const handler = handlers.get(channel)
      if (!handler) throw new Error('未注册测试通道：' + channel)
      return handler(event as never, ...args)
    } }
  }
  new Function('require', 'exports', 'module', 'process', code)(
    (id: string) => { if (id === 'electron') return electron; throw new Error('意外运行期依赖：' + id) },
    module.exports, module, { argv: ['test', '--payroll-instance-summary=' + encodeURIComponent('{}')] }
  )
})

describe('临时工资真实 preload → 安全 IPC 边界', () => {
  it('R-COMBINED-20261020 组合导出和删除均经过真实桥接、权限与授权', async () => {
    state.roles = ['payroll-admin']
    await api.deleteTemporaryPayrollOutputs({ outputId: 12 })
    expect(state.remove).toHaveBeenCalledWith({ outputId: 12 })
    await api.getTemporaryPayrollOutputBundle(12)
    expect(state.get).toHaveBeenCalledWith(12)
    await api.exportCombinedPayrollReport({ schoolHireOutputId: 12, document: '凭证' })
    expect(state.excel).toHaveBeenCalledWith({ schoolHireOutputId: 12, document: '凭证' })
    state.roles = ['payroll-viewer']
    await expect(api.deleteTemporaryPayrollOutputs({ outputId: 12 })).rejects.toThrow('权限')
    state.roles = ['payroll-admin']; state.licensed = false
    await expect(api.exportCombinedPayrollReport({ schoolHireOutputId: 12, document: '凭证' })).rejects.toThrow('授权')
  })
  it('R-SCHOOLHIRE-INDEPENDENT-CLOSE-20261019: 校聘月结经过真实桥接、编辑权限及授权', async () => {
    const request = { outputId: 12 }
    state.roles = ['payroll-admin']
    await api.closeTemporaryPayrollMonth(request)
    expect(state.commit).toHaveBeenCalledWith(request)
    state.roles = ['payroll-viewer']; state.commit.mockClear()
    await expect(api.closeTemporaryPayrollMonth(request)).rejects.toThrow('权限')
    expect(state.commit).not.toHaveBeenCalled()
    state.roles = ['payroll-admin']; state.licensed = false
    await expect(api.closeTemporaryPayrollMonth(request)).rejects.toThrow('授权')
  })
  it('人工重导确认、期版本和来源指纹没有在桥接中丢失', async () => {
    const proof = { expectedVersion: 3, sourceContentHash: 'a'.repeat(64), confirmReplaceManualEdits: true }
    state.commit.mockResolvedValue({ importVersion: 4 })
    await expect(api.commitTemporaryPayrollImport(' 临时人员工资.xlsx ', '2026-10', proof)).resolves.toEqual({ importVersion: 4 })
    expect(state.commit).toHaveBeenCalledWith(join('/fictional-instance/import', '临时人员工资.xlsx'), '2026-10', proof)
  })

  it('保存传送完整单位和个人数据，真实审计日志不写人员、卡号和缴费明细', async () => {
    const ledger = temporaryPayrollOutputFixture()
    const input: SaveTemporaryPayrollLedgerInput = { period: ledger.period, expectedVersion: ledger.importVersion, rows: ledger.rows, funding: ledger.funding }
    state.save.mockResolvedValue(ledger)
    await expect(api.saveTemporaryPayrollLedger(input)).resolves.toEqual(ledger)
    expect(state.save).toHaveBeenCalledWith(input)
    const logs = state.logs.join('\n')
    expect(logs).toContain('[REDACTED]')
    for (const row of ledger.rows) {
      expect(logs).not.toContain(row.name); expect(logs).not.toContain(row.idCard); expect(logs).not.toContain(row.bankAccount)
    }
    expect(logs).not.toContain('employerInsurance'); expect(logs).not.toContain('personalInsurance')
    expect(logs).toContain('"success":true')
  })

  it('只读工资角色可查询和预览，不能保存、重新导入或实际输出', async () => {
    state.roles = ['payroll-viewer']
    await api.getTemporaryPayrollLedger({ period: '2026-10' })
    await api.listTemporaryPayrollLedgerPeriods()
    await api.getTemporaryPayrollReportHtml({ period: '2026-10', version: 3 })
    await api.previewTemporaryPayrollImport('临时工资.xlsx', '2026-10')
    expect(state.get).toHaveBeenCalledOnce(); expect(state.html).toHaveBeenCalledOnce()
    for (const [channel, backend] of [
      ['temporary-payroll:save-ledger', state.save], ['temporary-payroll:commit-import', state.commit],
      ['temporary-payroll:export-report-excel', state.excel], ['temporary-payroll:export-report-pdf', state.pdf],
      ['temporary-payroll:print-report', state.print]
    ] as const) {
      await expect(handlers.get(channel)!(event as never, {})).rejects.toThrow('缺少权限')
      expect(backend).not.toHaveBeenCalled()
    }
  })

  it('报账角色不得借预览读取工资，授权和首次同步检查仍在新增入口生效', async () => {
    state.roles = ['reimbursement-admin']
    await expect(api.getTemporaryPayrollLedger({ period: '2026-10' })).rejects.toThrow('缺少权限')
    await expect(api.previewTemporaryPayrollImport('临时工资.xlsx', '2026-10')).rejects.toThrow('缺少权限')
    state.roles = ['payroll-user']; state.licensed = false
    await expect(api.getTemporaryPayrollLedger({ period: '2026-10' })).rejects.toThrow('授权无效')
    state.roles = ['payroll-admin']; state.licensed = true; state.initialized = false
    await expect(api.exportTemporaryPayrollReportExcel({ period: '2026-10', version: 3 })).rejects.toThrow('首次同步')
    expect(state.get).not.toHaveBeenCalled(); expect(state.preview).not.toHaveBeenCalled(); expect(state.excel).not.toHaveBeenCalled()
  })

  it.each(['../other.xlsx', 'folder/file.xlsx', 'folder\\file.xlsx', 'bad\0.xlsx', '', 42, null])('导入拒绝非法来源 %j，不能越过本实例目录', async (name) => {
    await expect(api.previewTemporaryPayrollImport(name as string, '2026-10')).rejects.toThrow(/来源文件|文件名/)
    expect(state.preview).not.toHaveBeenCalled()
  })

  it('R-SCHOOLHIRE-PICKER-20261018: 本机选择的绝对Excel路径预览和提交保持同一文件及确认依据', async () => {
    const root = mkdtempSync(join(tmpdir(), 'fictional-schoolhire-picker-'))
    try {
      const path = join(root, 'fictional.xlsx')
      writeFileSync(path, 'fictional routing fixture')
      state.preview.mockResolvedValueOnce({ previewId: 'proof' })
      await api.previewTemporaryPayrollImport(path, '2026-09')
      expect(state.preview).toHaveBeenCalledWith(path, '2026-09')
      const proof = { previewId: 'proof', expectedVersion: 1, sourceContentHash: 'a'.repeat(64) }
      await api.commitTemporaryPayrollImport(path, '2026-09', proof)
      expect(state.commit).toHaveBeenCalledWith(path, '2026-09', proof)
    } finally { rmSync(root, { recursive: true, force: true }) }
  })

  it('R-SCHOOLHIRE-PICKER-20261018: 绝对路径仍拒绝目录、非Excel及空字节', async () => {
    const root = mkdtempSync(join(tmpdir(), 'fictional-schoolhire-picker-'))
    try {
      const directory = join(root, 'directory.xlsx')
      mkdirSync(directory)
      await expect(api.previewTemporaryPayrollImport(directory, '2026-09')).rejects.toThrow('普通文件')
      await expect(api.previewTemporaryPayrollImport(join(root, 'not-excel.txt'), '2026-09')).rejects.toThrow('来源文件')
      await expect(api.previewTemporaryPayrollImport(join(root, 'bad\0.xlsx'), '2026-09')).rejects.toThrow('来源文件')
      expect(state.preview).not.toHaveBeenCalled()
    } finally { rmSync(root, { recursive: true, force: true }) }
  })

  it('不接受绕过审计保护层的旧式裸保存对象', async () => {
    await expect(handlers.get('temporary-payroll:save-ledger')!(event as never, { period: '2026-10', rows: [] })).rejects.toThrow('缺少临时工资保存内容')
    expect(state.save).not.toHaveBeenCalled()
  })
})

it('R-SCHOOLHIRE-ACTIONS-20261019: 批量移除经过编辑权限和授权，历史查询经过查看权限', async () => {
  const request = { months: [{ period: '2026-09', expectedVersion: 1, rowIndexes: [1] }] }
  await api.deleteTemporaryPayrollRecords(request)
  expect(state.remove).toHaveBeenCalledWith(request)
  await api.listTemporaryPayrollOutputs()
  expect(state.outputs).toHaveBeenCalledOnce()
  state.licensed = false
  await expect(api.deleteTemporaryPayrollRecords(request)).rejects.toThrow('授权')
  state.licensed = true; state.roles = []
  await expect(api.deleteTemporaryPayrollRecords(request)).rejects.toThrow('权限')
  await expect(api.listTemporaryPayrollOutputs()).rejects.toThrow('权限')
  expect(state.remove).toHaveBeenCalledTimes(1)
})

it('R-SCHOOLHIRE-ACCOUNTING-20261019: 校聘生成与推送回写完整桥接并执行授权', async () => {
  state.roles = ['payroll-admin']
    const request = { period: '2026-09', reportPeriod: '2026-10', version: 1, taxReviewId: 'tax-proof', selectedTaxRowIndexes: [1], confirmUnmatched: true }
    await api.previewTemporaryPayrollTax(request)
    expect(state.preview).toHaveBeenCalledWith(request)
  await api.generateTemporaryPayrollAccounting(request)
  expect(state.generate).toHaveBeenCalledWith(request)
  const status = { outputId: 9, status: 'success' as const, attemptId: 'attempt' }
  await api.setTemporaryPayrollVoucherPush(status)
  expect(state.push).toHaveBeenCalledWith(status)
  state.licensed = false
  await expect(api.generateTemporaryPayrollAccounting(request)).rejects.toThrow('授权')
  await expect(api.setTemporaryPayrollVoucherPush(status)).rejects.toThrow('授权')
})
