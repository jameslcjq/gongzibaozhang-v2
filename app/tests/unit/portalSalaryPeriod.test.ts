import type { SalaryQuotaMatchLocalSummary } from '../../src/shared/types'
import { describe, expect, it, vi } from 'vitest'
import { runInNewContext } from 'node:vm'
import { buildSalaryPeriodProbeScript, reconcileSalaryPeriod, localInitializationPeriod, portalSalaryPeriodSource } from '../../src/renderer/src/integration/portalSalaryPeriod'
import { buildSalaryExportScript } from '../../src/renderer/src/integration/salaryExportScript'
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
  it('按最近已月结期间跨年，不按电脑日期或记录排列顺序', () => {
    const run = { year: 2026, month: 12, archivedAt: '2026-12-23', isOutdated: false }
    expect(localInitializationPeriod([run, { ...run, month: 10 }])).toEqual(january)
    expect(localInitializationPeriod([])).toBeUndefined()
    expect(() => localInitializationPeriod([{ ...run, archivedAt: null }])).toThrow('未月结')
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

  it('14 个类别批次组合均按 1 月请求，区分空数据与接口异常', async () => {
    const requests: any[] = []
    const result = await runInNewContext(buildSalaryExportScript(january), {
      document: { getElementById: () => ({ style: {} }) },
      setTimeout: (fn: () => void) => fn(),
      fetch: async (url: string, options: RequestInit) => {
        const body = JSON.parse(String(options.body || '{}'))
        let data
        if (url.includes('getAllAgencyHN')) data = [{ id: 'TEST' }]
        else if (url.includes('getBatchAgency')) data = [{ salbatch_id: 'A' }, { salbatch_id: 'B' }]
        else if (url.includes('loadSalaryCollection')) data = { itemColList: Number(body.saltype_id) <= 7 ? [{ item_id: 1 }] : [] }
        else if (url.endsWith('/expExcelPost')) {
          requests.push(body)
          if (requests.length === 1) return { ok: false, status: 500 }
          return { ok: true, blob: () => ({ size: 42 }) }
        } else throw new Error(url)
        return { ok: true, json: () => ({ data }) }
      }
    })
    expect(requests).toHaveLength(14)
    expect(requests.every(item => item.month === '1')).toBe(true)
    expect(result.skipped).toHaveLength(13)
    expect(result.failed).toMatchObject([{ reason: 'expExcelPost HTTP 500' }])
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
