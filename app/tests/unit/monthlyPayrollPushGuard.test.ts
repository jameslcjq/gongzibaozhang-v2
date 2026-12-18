import { describe, expect, it, vi } from 'vitest'

/**
 * 推送前检查是白名单：只放行 passed 和 warning，其余状态（failed、not_run 等）照旧拦下。
 *
 * 2.6.51 的补发个税对账把"个税文件里有不在在职工资表的人（临时人员）"降为提醒，
 * 复核总状态因此是 warning。生成侧（monthlyPayroll.ts）只拦 failed，报表能出；推送侧原来
 * 拦所有非 passed，结果有临时人员个税的月份工资、保险、凭证三项推送全被挡住。
 */
const state = { snapshot: null as unknown }

vi.mock('../../src/main/db/connection', () => ({
  getDatabase: async () => ({}),
  all: async () => [{ id: 1, year: 2026, month: 10, is_outdated: 0, report_snapshot: JSON.stringify(state.snapshot) }],
  get: async () => undefined,
  run: async () => undefined
}))
vi.mock('../../src/main/config/paths', () => ({ getSalaryPeriodOutputPath: () => '' }))
vi.mock('../../src/main/services/mainLog', () => ({ appendMainLog: () => undefined }))

import { assertMonthlyPayrollRunPushable } from '../../src/main/services/monthly-payroll/monthlyPayrollRuns'

function reconciliation(status: string, issues: unknown[] = []) {
  return { reconciliation: { status, summary: `复核${status}`, checks: [], issues } }
}

describe('工资报账推送前检查', () => {
  it('复核通过可以推送', async () => {
    state.snapshot = reconciliation('passed')
    await expect(assertMonthlyPayrollRunPushable(1)).resolves.toEqual({ ok: true })
  })

  it('只有提醒（临时人员个税）不挡推送', async () => {
    state.snapshot = reconciliation('warning', [
      { severity: 'warning', message: '个税文件中有 1 人不在在职工资表（测试甲 61.10）' }
    ])
    await expect(assertMonthlyPayrollRunPushable(1)).resolves.toEqual({ ok: true })
  })

  it('复核未通过照样拦下，原因取第一条错误', async () => {
    state.snapshot = reconciliation('failed', [
      { severity: 'warning', message: '提醒' },
      { severity: 'error', message: '补发工资明细个税扣款不一致' }
    ])
    const result = await assertMonthlyPayrollRunPushable(1)
    expect(result.ok).toBe(false)
    expect(result.reason).toBe('补发工资明细个税扣款不一致')
  })

  it('复核未运行（not_run）照样拦下', async () => {
    state.snapshot = reconciliation('not_run')
    const result = await assertMonthlyPayrollRunPushable(1)
    expect(result.ok).toBe(false)
    expect(result.reason).toBe('复核not_run')
  })

  it('没有复核结果的记录不能推送', async () => {
    state.snapshot = {}
    const result = await assertMonthlyPayrollRunPushable(1)
    expect(result.ok).toBe(false)
    expect(result.reason).toBe('这条报账记录没有自动复核结果，请重新生成报表后再推送。')
  })
})
