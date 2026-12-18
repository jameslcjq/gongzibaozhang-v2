import { readFileSync } from 'node:fs'
import { transformSync } from 'esbuild'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { roleHasPermission } from '../../src/shared/permissions'

const state = vi.hoisted(() => ({
  roles: ['payroll-viewer'], licensed: true,
  getSettings: vi.fn(), setSettings: vi.fn(), fonts: vi.fn(), html: vi.fn(), print: vi.fn(), pdf: vi.fn(), summary: vi.fn(), currentPrint: vi.fn()
}))
vi.mock('electron', () => ({ ipcMain: {} }))
vi.mock('../../src/main/core/audit/auditLog', () => ({ writeAuditLog: vi.fn() }))
vi.mock('../../src/main/core/permissions/permissions', () => ({
  assertPermission: (permission: Parameters<typeof roleHasPermission>[1]) => {
    if (!roleHasPermission(state.roles, permission)) throw new Error('缺少权限')
  }
}))
vi.mock('../../src/main/services/licenseService', () => ({ getCachedLicenseStatus: async () => ({ valid: state.licensed, message: '测试授权无效' }) }))
vi.mock('../../src/main/services/sync/syncBusinessGuard', () => ({ assertIpcInitialSyncReady: async () => {} }))
vi.mock('../../src/main/services/monthly-payroll/monthlyPayroll', () => ({}))
vi.mock('../../src/main/services/monthly-payroll/monthlyPayrollRuns', () => ({}))
vi.mock('../../src/main/services/monthly-payroll/salaryPrintPageCache', () => ({ prewarmSalaryPrintSummary: vi.fn() }))
vi.mock('../../src/main/services/monthly-payroll/integratedSalaryExcelExport', () => ({}))
vi.mock('../../src/main/services/monthly-payroll/monthlyPayrollSources', () => ({}))
vi.mock('../../src/main/services/sync/syncBusy', () => ({ withSyncBusy: (_label: string, action: () => unknown) => action() }))
vi.mock('../../src/main/services/printSettings', () => ({ readMonthlyPayrollPrintSettings: state.getSettings, writeMonthlyPayrollPrintSettings: state.setSettings }))
vi.mock('../../src/main/services/systemPrintFonts', () => ({ listSystemPrintFonts: state.fonts }))
vi.mock('../../src/main/services/monthly-payroll/salaryHtmlPrintService', () => ({
  getSalaryWorkbookHtml: state.html, printSalaryWorkbookHtml: state.print, exportSalaryWorkbookPdf: state.pdf, getSalaryHtmlPrintPageSummary: state.summary
}))
import { createSecureIpcMain } from '../../src/main/ipc/ipcSecurity'
import { trustMainWindow } from '../../src/main/ipc/ipcGuard'
import { registerPrintAndRunsIpc } from '../../src/main/ipc/handlers/printAndRunsIpc'

const handlers = new Map<string, (event: never, ...args: unknown[]) => unknown>()
const frame = { url: 'file:///fictional-app/index.html' }
const sender = { isDestroyed: () => false, mainFrame: frame, print: state.currentPrint }
const event = { sender, senderFrame: frame }
let api: import('../../src/preload/preload').SalaryApi

beforeEach(() => {
  vi.clearAllMocks(); state.roles = ['payroll-viewer']; state.licensed = true
  handlers.clear()
  trustMainWindow(sender as never, frame.url)
  registerPrintAndRunsIpc(createSecureIpcMain({ handle: (channel, listener) => { handlers.set(channel, listener as never) } }))
  const source = readFileSync(new URL('../../src/preload/preload.ts', import.meta.url), 'utf8')
  const { code } = transformSync(source, { loader: 'ts', format: 'cjs', target: 'es2022' })
  const module = { exports: {} }
  new Function('require', 'exports', 'module', 'process', code)((name: string) => {
    if (name !== 'electron') throw new Error('意外运行期依赖：' + name)
    return {
      contextBridge: { exposeInMainWorld: (key: string, value: unknown) => { if (key === 'salaryApi') api = value as typeof api } },
      ipcRenderer: { invoke: (channel: string, ...args: unknown[]) => handlers.get(channel)!(event as never, ...args) }
    }
  }, module.exports, module, { argv: ['test', '--payroll-instance-summary=' + encodeURIComponent('{}')] })
})

describe('R-PRINT-20261017-01 打印偏好和字体的真实preload/IPC权限', () => {
  it('只读工资角色可以保存本机偏好，但不能借设置权限打印或导出工资', async () => {
    const patch = { temporaryPayrollPrinterName: '虚构打印机', temporaryPayrollPaper: 'a4' as const }
    state.setSettings.mockResolvedValue(patch)
    await api.getMonthlyPayrollPrintSettings()
    await expect(api.setMonthlyPayrollPrintSettings(patch)).resolves.toEqual(patch)
    expect(state.setSettings).toHaveBeenCalledWith(patch)
    await expect(api.printCurrentView()).rejects.toThrow('缺少权限')
    await expect(api.printSalaryWorkbookHtml({ salaryWorkbookPath: '', paper: 'small', extraSheetsOnly: true })).rejects.toThrow('缺少权限')
    await expect(api.exportSalaryWorkbookPdf({ salaryWorkbookPath: '', paper: 'small', extraSheetsOnly: true })).rejects.toThrow('缺少权限')
    expect(state.currentPrint).not.toHaveBeenCalled(); expect(state.print).not.toHaveBeenCalled(); expect(state.pdf).not.toHaveBeenCalled()
  })

  it('报账角色可读本机字体，仍不能读取工资设置；新字体通道保留授权校验', async () => {
    state.roles = ['reimbursement-viewer']
    state.fonts.mockResolvedValue([{ family: 'Fictional CJK', displayName: '虚构中文字体' }])
    await expect(api.listSystemPrintFonts(true)).resolves.toEqual([{ family: 'Fictional CJK', displayName: '虚构中文字体' }])
    expect(state.fonts).toHaveBeenCalledWith(true)
    await expect(api.getMonthlyPayrollPrintSettings()).rejects.toThrow('缺少权限')
    state.licensed = false
    await expect(api.listSystemPrintFonts()).rejects.toThrow('授权无效')
    expect(state.fonts).toHaveBeenCalledTimes(1)
  })

  it('字体列表不能被外部页面或子框架读取', async () => {
    const handler = handlers.get('print:list-system-fonts')!
    await expect(handler({ sender: { ...sender }, senderFrame: frame } as never, true)).rejects.toThrow()
    await expect(handler({ sender, senderFrame: { ...frame } } as never, true)).rejects.toThrow()
    expect(state.fonts).not.toHaveBeenCalled()
  })

  it('预览、打印、PDF和页数沿同一preload完整传递纸张与每表最终配置', async () => {
    state.roles = ['payroll-admin']
    const request = {
      salaryWorkbookPath: '', paper: 'a4' as const, extraSheetsOnly: true,
      extraSheets: [{ name: '工资汇总', rows: [['虚构学校', 123.45]] }],
      printProfiles: { summary: { scalePercent: 105.7, fontFamily: '虚构中文字体', offsetXmm: 2.5, offsetYmm: -1 } }
    }
    state.html.mockResolvedValue('<html>虚构预览</html>')
    state.pdf.mockResolvedValue({ pdfPath: '/tmp/fictional.pdf' })
    state.summary.mockResolvedValue({ items: [], totalPages: 0 })
    await api.getSalaryWorkbookHtml(request)
    await api.printSalaryWorkbookHtml(request)
    await api.exportSalaryWorkbookPdf(request)
    await api.getSalaryWorkbookPrintPageSummary(request)
    for (const mock of [state.html, state.print, state.pdf, state.summary]) expect(mock).toHaveBeenCalledWith(request)
  })
})
