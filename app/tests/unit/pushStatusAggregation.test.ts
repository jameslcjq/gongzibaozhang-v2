import { describe, expect, it } from 'vitest'
import { createPushStatusAggregation } from '../../src/renderer/src/integration/pushStatusAggregation'

const salaryStep = { runId: 7, pushTarget: 'salary' as const }

describe('push status aggregation', () => {
  it('前一个文件失败、后一个成功时，工资目标仍保持失败', () => {
    const tracker = createPushStatusAggregation([salaryStep, salaryStep])

    expect(tracker.start(salaryStep)).toBe('queued')
    expect(tracker.finish(salaryStep, false)).toBe('failed')
    expect(tracker.start(salaryStep)).toBeNull()
    expect(tracker.finish(salaryStep, true)).toBeNull()
  })

  it('所有文件都成功后才把工资目标标记成功', () => {
    const tracker = createPushStatusAggregation([salaryStep, salaryStep])

    expect(tracker.start(salaryStep)).toBe('queued')
    expect(tracker.finish(salaryStep, true)).toBeNull()
    expect(tracker.finish(salaryStep, true)).toBe('success')
  })

  it('不同记录和目标分别汇总', () => {
    const voucherStep = { runId: 7, pushTarget: 'voucher' as const }
    const otherSalaryStep = { runId: 8, pushTarget: 'salary' as const }
    const tracker = createPushStatusAggregation([salaryStep, voucherStep, otherSalaryStep])

    expect(tracker.start(salaryStep)).toBe('queued')
    expect(tracker.finish(salaryStep, true)).toBe('success')
    expect(tracker.start(voucherStep)).toBe('queued')
    expect(tracker.finish(voucherStep, false)).toBe('failed')
    expect(tracker.start(otherSalaryStep)).toBe('queued')
    expect(tracker.finish(otherSalaryStep, true)).toBe('success')
  })
})
