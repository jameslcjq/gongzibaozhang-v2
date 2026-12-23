import type { SalaryQuotaMatchLocalSummary } from '../../src/shared/types'
import { describe, expect, it, vi } from 'vitest'
import { runInNewContext } from 'node:vm'
import { buildSalaryPeriodProbeScript, reconcileSalaryPeriod, portalSalaryPeriodSource } from '../../src/renderer/src/integration/portalSalaryPeriod'
import { buildSalarySendReviewScript } from '../../src/renderer/src/integration/salarySendReviewScript'
import { buildSalaryQuotaMatchScript } from '../../src/renderer/src/integration/salaryQuotaMatchScript'
import { payrollSourceStatus } from '../../src/renderer/src/components/payrollSourceStatus'

const january = { year: 2027, month: 1 }
function salaryPage(value = '1月份') {
  return {
    defaultView: {}, location: { href: 'https://example.invalid/salSalaryMain.html?set_year=2027' },
    querySelectorAll: (sel: string) => sel === 'input,select' ? [{ value, getClientRects: () => [1] }] : []
  }
}
function probe(session: object, document: object) {
  return runInNewContext(buildSalaryPeriodProbeScript(), {
    fetch: async () => ({ ok: true, json: async () => ({ data: session }) }),
    AbortSignal, document, URL
  })
}

describe('工资跨年', () => {
  it('一体化可见年月必须与目标工资年月一致', () => {
    expect(reconcileSalaryPeriod({}, january)).toEqual(january)
    expect(() => reconcileSalaryPeriod({ year: 2026, month: 1 }, january)).toThrow('不一致')
    expect(() => reconcileSalaryPeriod({ month: 12 }, january)).toThrow('不一致')
  })

  it('读取可见工资维护子页，忽略隐藏旧页、无关模块及计算机时钟', async () => {
    const root = {
      location: { href: 'https://example.invalid/home' },
      defaultView: { getComputedStyle: () => ({ visibility: 'visible' }) },
      querySelectorAll: () => [
        { contentDocument: salaryPage('12月份'), getClientRects: () => [] },
        { contentDocument: salaryPage(), getClientRects: () => [1] }
      ]
    }
    expect(await probe({}, root)).toEqual(january)
    expect(await probe({ set_year: '2027', sal_month: '01' }, {})).toEqual(january)
    expect(await probe({}, {})).toEqual({ year: undefined, month: undefined })
    await expect(probe({ set_year: 2026 }, root)).rejects.toThrow('冲突')
    await expect(probe({ sal_month: 12 }, root)).rejects.toThrow('冲突')
  })

  it.each(['review', 'quota'])('%s 在门户仍处于上年度时不点击也不提交', async action => {
    const localSummary = { ok: true, period: january, actualPayTotal: 100 } as SalaryQuotaMatchLocalSummary
    const clicked = vi.fn()
    const document = {
      body: { appendChild: vi.fn() },
      location: { href: 'https://example.invalid/' + (action === 'quota' ? 'salSalaryAuditSCZF.html' : 'home') },
      querySelector: () => null,
      querySelectorAll: (selector: string) => selector.includes('button') ? [{ innerText: '额度匹配', click: clicked }] : [],
      getElementById: () => null, createElement: () => ({ style: {} })
    }
    const window = { document, frames: [], addEventListener: vi.fn() }
    const fetch = vi.fn(async () => ({ ok: true, json: async () => ({ data: { set_year: 2026, sal_month: 1 } }) }))
    const script = action === 'quota'
      ? buildSalaryQuotaMatchScript({ localSummary, autoStart: true, showPageButton: false })
      : buildSalarySendReviewScript({ localSummary, autoStart: true, headless: true, showPageButton: false, suppressAlert: true, ...january })
    const result = await runInNewContext(script, { URL, URLSearchParams, AbortSignal, document, window,
      setInterval: () => 1, setTimeout: () => { throw new Error('意外等待') }, fetch })
    expect(result).toMatchObject({ ok: false, message: expect.stringMatching(/2026年1月.*2027年1月/) })
    expect(clicked).not.toHaveBeenCalled()
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(fetch).toHaveBeenCalledWith(expect.stringContaining('getCurrenetSession'), expect.anything())
  })

  it('送审和额度匹配写入前校验同月不同年，不允许用人工确认覆盖冲突', async () => {
    const confirm = vi.fn(() => true)
    const script = '(async () => {' + portalSalaryPeriodSource + 'return verifySalaryPeriod({year:2027, month:1})})()'
    await expect(runInNewContext(script, { document: salaryPage('1月份'), URL, window: { confirm },
      AbortSignal, fetch: async () => ({ ok: true, json: () => ({ data: { year: 2026 } }) })
    })).rejects.toThrow('冲突')
    expect(confirm).not.toHaveBeenCalled()
    const review = buildSalarySendReviewScript()
    const quota = buildSalaryQuotaMatchScript()
    expect(review).not.toContain('new Date().getMonth()')
    expect(review).toContain('await verifySalaryPeriod(summary.period')
    expect(review.indexOf('await verifySalaryPeriod')).toBeLessThan(review.indexOf('await sendOneBatch(ctx, batch001'))
    expect(quota).toContain('await verifySalaryPeriod(summary.period')
    expect(quota.indexOf('await verifySalaryPeriod')).toBeLessThan(quota.indexOf('clickElement(createBtn)'))
  })
})

describe('标题数据提示', () => {
  const empty = { year: 2027, busy: 0, batches: [] }
  const batch = { archiveYear: 2027, entryCount: 2, issueCount: 0 }
  it('空库、空批次、零记录简表、其他年份都不亮绿点', () => {
    expect(payrollSourceStatus(empty)).toBeNull()
    expect(payrollSourceStatus({ ...empty, batches: [{ ...batch, entryCount: 0 }], brief: { cutoff: '2027-01', recordCount: 0 } })).toBeNull()
    expect(payrollSourceStatus({ ...empty, batches: [{ ...batch, archiveYear: 2026 }], brief: { cutoff: '2026-12', recordCount: 1 } })).toBeNull()
  })
  it('有效数据亮绿点，处理中或待校准优先显示橙色', () => {
    expect(payrollSourceStatus({ ...empty, batches: [batch] })?.color).toBe('green')
    expect(payrollSourceStatus({ ...empty, brief: { cutoff: '2027-01', recordCount: 1 } })?.color).toBe('green')
    expect(payrollSourceStatus({ ...empty, batches: [batch], busy: 1 })?.color).toBe('orange')
    expect(payrollSourceStatus({ ...empty, batches: [{ ...batch, issueCount: 1 }] })?.color).toBe('orange')
  })
})
