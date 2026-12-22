import { readFileSync } from 'node:fs'
import { parse } from '@vue/compiler-sfc'
import ts from 'typescript'
import { ref } from 'vue'
import { describe, expect, it, vi } from 'vitest'
import { withExclusiveBusinessOperation } from '../../src/main/services/businessOperationGate'

function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: Error) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

/** 执行真实页面三个函数，IPC替身使用真实业务锁，复现“核对与生成抢锁”。 */
function screen(branch: 'normal' | 'identity' | 'writeback' | 'both' = 'normal', enabled = true) {
  const pending = deferred<{ passed: boolean }>()
  const started = deferred<void>()
  const period = ref('2026-10'), running = ref(false), generating = ref(false), reconciliation = ref<unknown>(null)
  const events: string[] = [], messages = { error: vi.fn(), warning: vi.fn(), success: vi.fn(), info: vi.fn() }
  const showReport = vi.fn(), workflow = vi.fn()
  let preprocessCount = 0
  const reconcile = vi.fn(() => withExclusiveBusinessOperation('核对临时工资台账', async () => {
    events.push('reconcile:start'); started.resolve()
    try { return await pending.promise } finally { events.push('reconcile:end') }
  }))
  workflow.mockImplementation((name: string) => withExclusiveBusinessOperation(name, async () => {
    if (name.endsWith('.generate')) { events.push('generate'); return { ok: true, messages: ['已生成'], monthlyPayrollReport: { sheets: [] } } }
    const index = preprocessCount++
    const identity = index === 0 && ['identity', 'both'].includes(branch)
    const writeback = (index === 0 && branch === 'writeback') || (index === 1 && branch === 'both')
    return { ok: true, warnings: [], monthlyPayrollWriteBack: identity ? { requiresIdentityConfirmation: true, identityConfirmableCount: 1 }
      : writeback ? { requiresConfirmation: true, syncableCount: 1 } : undefined }
  }))
  const bindings = {
    isSelectedMonthCurrent: ref(true), isSelectedMonthArchived: ref(false), selectedMonthDisplay: ref('2026年10月'), canRun: ref(true),
    running, generating, preprocessConfirming: false, result: ref(null), generateResult: ref(null), report: ref(null), selectedReportRunId: ref(null),
    selectedPeriodText: period, selectedPeriod: { get value() { const [year, month] = period.value.split('-').map(Number); return { year, month } } },
    selectedMonth: ref('2026-10'), selectedMonthLabel: ref('2026-10'),
    confirmMonthlyPayrollPreprocess: vi.fn(async () => true), confirmMonthlyPayrollIdentityFallback: vi.fn(async () => true), confirmMonthlyPayrollWriteBack: vi.fn(async () => true),
    currentPayload: () => ({ monthlyPayroll: { period: period.value } }), runReviewedPayrollWorkflow: workflow,
    refreshSourceVersions: vi.fn(async () => {}), emit: vi.fn(), ElMessage: messages,
    hasTemporaryStaff: ref(enabled), detected: ref({ socialSecurityWorkbookName: '虚构本期社保.xlsx' }), temporaryImported: ref({ period: '2026-10' }),
    temporarySalaryImported: ref({ period: '2026-10' }), temporarySalaryPeriod: ref('2026-10'),
    temporaryReconcileRequestId: 0, temporaryStateRequestId: 0, temporaryReconciling: ref(false), temporaryReconcile: reconciliation,
    window: { salaryApi: { reconcileTemporaryPayroll: reconcile } },
    historyListRequestId: 0, showReportSnapshot: showReport, refreshHistory: vi.fn(async () => []), pickLatestMonthRun: () => undefined
  }
  const source = parse(readFileSync(new URL('../../src/renderer/src/components/MonthlyPayrollPage.vue', import.meta.url), 'utf8')).descriptor.scriptSetup!.content
  const ast = ts.createSourceFile('page.ts', source, ts.ScriptTarget.Latest, true)
  const names = ['runPreprocess', 'runGenerate', 'runTemporaryReconcile']
  const functions = ast.statements.filter(node => ts.isFunctionDeclaration(node) && node.name && names.includes(node.name.text))
  expect(functions).toHaveLength(3)
  const code = ts.transpileModule(functions.map(node => node.getText(ast)).join('\n'), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
  const api = new Function(...Object.keys(bindings), `${code}; return {runPreprocess};`)(...Object.values(bindings))
  return { api, pending, started, period, events, messages, workflow, showReport, reconcile, reconciliation, running, generating }
}

describe('R-RECONCILE-ORDER-20261020 核对完成后生成，保留实际业务锁', () => {
  it.each(['normal', 'identity', 'writeback', 'both'] as const)('%s预处理入口等待核对释放锁，再自动生成且显示报表', async branch => {
    const view = screen(branch)
    const job = view.api.runPreprocess()
    await new Promise<void>(resolve => setImmediate(resolve))
    expect(view.events).toEqual(['reconcile:start'])
    expect(view.showReport).not.toHaveBeenCalled()
    view.pending.resolve({ passed: true }); await job
    expect(view.events).toEqual(['reconcile:start', 'reconcile:end', 'generate'])
    expect(view.showReport).toHaveBeenCalledExactlyOnceWith({ sheets: [] })
    expect(view.messages.error).not.toHaveBeenCalled()
    expect(view.running.value).toBe(false); expect(view.generating.value).toBe(false)
  })
  it('核对差异不自动生成，保留核对结果和提示', async () => {
    const view = screen(), job = view.api.runPreprocess()
    await new Promise<void>(resolve => setImmediate(resolve)); view.pending.resolve({ passed: false }); await job
    expect(view.events).toEqual(['reconcile:start', 'reconcile:end'])
    expect(view.reconciliation.value).toEqual({ passed: false })
    expect(view.messages.warning).toHaveBeenCalled()
    expect(view.showReport).not.toHaveBeenCalled()
  })
  it('核对异常不生成，锁正常释放，错误显示给用户', async () => {
    const view = screen(), job = view.api.runPreprocess()
    await new Promise<void>(resolve => setImmediate(resolve)); view.pending.reject(new Error('虚构申报读取失败')); await job
    expect(view.messages.error).toHaveBeenCalledWith('虚构申报读取失败')
    expect(view.events).not.toContain('generate')
    await expect(withExclusiveBusinessOperation('其他业务', async () => '已释放')).resolves.toBe('已释放')
  })
  it('等待时切换月份不拿旧核对生成新月报表', async () => {
    const view = screen(), job = view.api.runPreprocess()
    await new Promise<void>(resolve => setImmediate(resolve)); view.period.value = '2026-11'; view.pending.resolve({ passed: true }); await job
    expect(view.events).not.toContain('generate')
    expect(view.showReport).not.toHaveBeenCalled()
  })
  it('未启用校聘时保留原生成路径，不调用校聘核对', async () => {
    const view = screen('normal', false)
    await view.api.runPreprocess()
    expect(view.reconcile).not.toHaveBeenCalled()
    expect(view.events).toEqual(['generate'])
    expect(view.showReport).toHaveBeenCalledOnce()
  })
})

