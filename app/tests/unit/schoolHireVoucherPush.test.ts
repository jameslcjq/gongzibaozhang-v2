import { readFileSync } from 'node:fs'
import { transformSync } from 'esbuild'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { TemporaryPayrollOutputHistory } from '../../src/shared/temporaryPayrollReport'
vi.mock('element-plus', () => ({ ElMessage: { info: vi.fn(), warning: vi.fn(), success: vi.fn() }, ElMessageBox: { confirm: vi.fn() } }))
import { ElMessageBox } from 'element-plus'
import { pushSchoolHireVoucher } from '../../src/renderer/src/integration/integratedPushController'
import { pendingPushQueue, pendingPushAutomation, pushInProgress, setSwitchToIntegration } from '../../src/renderer/src/integration/insurancePushQueue'
const output: TemporaryPayrollOutputHistory = { id: 8, period: '2026-09', reportPeriod: '2026-10', version: 1, document: 'salary-package', format: 'excel', generatedAt: '', outdated: false, fileName: '凭证.xlsx', filePath: '/test/凭证.xlsx', hasAccountingVoucher: true, pushStatus: 'pending' }
let setStatus: ReturnType<typeof vi.fn>
beforeEach(() => {
  vi.useFakeTimers()
  pendingPushQueue.value = []; pendingPushAutomation.value = null; pushInProgress.value = false
  setSwitchToIntegration(vi.fn())
  vi.mocked(ElMessageBox.confirm).mockResolvedValue('confirm')
  setStatus = vi.fn().mockResolvedValue({ attemptId: 'attempt', filePath: '/test/凭证.xlsx', fileBase64: 'verified-by-backend', fileSize: 20, unitName: '测试学校', unitImportCode: 'TEST' })
  vi.stubGlobal('window', { salaryApi: { setTemporaryPayrollVoucherPush: setStatus }, setTimeout: globalThis.setTimeout })
})
afterEach(async () => { await vi.runAllTimersAsync(); setSwitchToIntegration(null); vi.unstubAllGlobals(); vi.useRealTimers() })
it('R-SCHOOLHIRE-ACCOUNTING-20261019: 独立输出ID及尝试ID入队，没有正式工资runId；交接期间不会覆盖队列', async () => {
  await pushSchoolHireVoucher(output)
  await expect(pushSchoolHireVoucher({ ...output, id: 9 })).rejects.toThrow('已有')
  await vi.runAllTimersAsync()
  expect(pendingPushQueue.value).toHaveLength(1)
  expect(pendingPushQueue.value[0]).toMatchObject({ kind: 'voucher', schoolHireOutputId: 8, schoolHireAttemptId: 'attempt', fileBase64: 'verified-by-backend', targetUnitFullName: '测试学校', targetUnitImportCode: 'TEST' })
  expect(pendingPushQueue.value[0]).not.toHaveProperty('runId')
  expect(setStatus).toHaveBeenCalledTimes(1)
})
it('取消确认不登记推送；已成功输出重推携带明确确认', async () => {
  vi.mocked(ElMessageBox.confirm).mockRejectedValueOnce('cancel')
  await expect(pushSchoolHireVoucher(output)).rejects.toBe('cancel')
  expect(setStatus).not.toHaveBeenCalled()
  await pushSchoolHireVoucher({ ...output, pushStatus: 'success' })
  expect(setStatus).toHaveBeenCalledWith({ outputId: 8, status: 'queued', confirmRepeat: true })
})
it('校聘结果回写只命中独立输出，不改正式工资的状态；开始前校验失败必须向上抛出', async () => {
  const source = readFileSync(new URL('../../src/renderer/src/components/IntegratedPortalPage.vue', import.meta.url), 'utf8')
  const start = source.indexOf('async function markPushStatus(')
  const end = source.indexOf('function moduleTabTitle(', start)
  const { code } = transformSync(source.slice(start, end), { loader: 'ts', target: 'es2022' })
  const formal = vi.fn()
  const mark = new Function('window', 'logPush', 'currentPushRunId', code + ';return markPushStatus;')({ salaryApi: { setTemporaryPayrollVoucherPush: setStatus, updateMonthlyPayrollPushStatus: formal } }, vi.fn(), 1)
  const step = { kind: 'voucher', schoolHireOutputId: 8, schoolHireAttemptId: 'attempt' }
  await mark(step, 'success')
  expect(setStatus).toHaveBeenCalledWith({ outputId: 8, attemptId: 'attempt', status: 'success' })
  expect(formal).not.toHaveBeenCalled()
  setStatus.mockRejectedValueOnce(new Error('已过期'))
  await expect(mark(step, 'queued')).rejects.toThrow('已过期')
  setStatus.mockResolvedValueOnce({})
  await mark(step, 'failed', '门户返回借贷不平')
  expect(setStatus).toHaveBeenCalledWith({ outputId: 8, attemptId: 'attempt', status: 'failed', error: '门户返回借贷不平' })
})
it('推送中(queued)前端直接拦停，不得绕过原任务；待核实(unknown)支持人工确认成功或二次确认重推', async () => {
  await expect(pushSchoolHireVoucher({ ...output, pushStatus: 'queued' })).rejects.toThrow('正在推送')
  expect(setStatus).not.toHaveBeenCalled()

  // unknown -> 门户已生成，直接登记 success，不入队
  vi.mocked(ElMessageBox.confirm).mockResolvedValueOnce('confirm')
  await pushSchoolHireVoucher({ ...output, pushStatus: 'unknown' })
  expect(setStatus).toHaveBeenCalledWith({ outputId: 8, status: 'success', confirmRepeat: true })
  expect(pendingPushQueue.value).toHaveLength(0)

  // unknown -> 门户未生成 + 二次确认重推，携带 confirmRepeat: true 入队
  vi.mocked(ElMessageBox.confirm)
    .mockRejectedValueOnce('cancel')
    .mockResolvedValueOnce('confirm')
  await pushSchoolHireVoucher({ ...output, pushStatus: 'unknown' })
  expect(setStatus).toHaveBeenLastCalledWith({ outputId: 8, status: 'queued', confirmRepeat: true })
})
