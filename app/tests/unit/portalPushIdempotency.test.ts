import { afterEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { transformSync } from 'esbuild'

import { buildPushVoucherScript } from '../../src/renderer/src/integration/pushVoucherScript'
import { buildPushInsuranceScript } from '../../src/renderer/src/integration/pushInsuranceScript'
import { createPushStatusAggregation } from '../../src/renderer/src/integration/pushStatusAggregation'
import { pushStatusText } from '../../src/renderer/src/components/monthlyPayrollPageHelpers'

function sampleDirectPayRecord() {
  return {
    agency_code: '019124',
    agency_code_name: '测试学校',
    dep_bgt_eco_code: '30201',
    dep_bgt_eco_code_name: '办公费',
    use_des: '支付办公费',
    pay_sum_amt: '100.00',
    payee_acct_name: '张三',
    payee_acct_bank_name: '工行',
    payee_acct_no: '6217001',
    operate_user: '',
    audit_user: '',
    hold1: '',
    is_gov_pur_pay: '2',
  }
}

type FakeFetchRoute = (url: string, init?: RequestInit) => { status?: number; body: unknown } | Error

function setupFakeDirectPayPortal(route: FakeFetchRoute) {
  const posts: string[] = []
  const statusEl = { style: {} as Record<string, string>, textContent: '', parentNode: null }
  const fakeWin: any = {
    location: { href: 'http://portal/pay-voucher-web/record/templateslist.html?menuid=1a4a2a50831b467088f25dbbf13d5453' },
    frames: [],
    fetch: async (url: string, init?: RequestInit) => {
      if (String(url).includes('savePayRawData')) posts.push(String(url))
      const res = route(String(url), init)
      if (res instanceof Error) throw res
      const status = res.status ?? 200
      const text = typeof res.body === 'string' ? res.body : JSON.stringify(res.body)
      return {
        ok: status >= 200 && status < 300,
        status,
        text: async () => text,
        json: async () => JSON.parse(text),
      }
    },
    document: {
      body: { innerText: '直接支付外部数据', appendChild: () => undefined },
      getElementById: () => null,
      createElement: () => statusEl,
      querySelectorAll: () => [],
    },
  }
  fakeWin.top = fakeWin
  vi.stubGlobal('window', fakeWin)
  vi.stubGlobal('document', fakeWin.document)
  vi.stubGlobal('fetch', fakeWin.fetch)
  return { posts }
}

function setupFakeVoucherPortal(route: FakeFetchRoute) {
  const uploads: string[] = []
  const statusEl = { style: {} as Record<string, string>, textContent: '', parentNode: null }
  const importIframe: any = {
    id: 'payroll-voucher-import-iframe',
    src: '',
    style: {},
    parentNode: { removeChild: () => undefined },
    addEventListener: (_evt: string, cb: () => void) => { cb() },
    contentWindow: null as any,
  }
  const fakeWin: any = {
    location: { href: 'http://portal/gld-web/gl/html/voucher/VoucherInput.html?menuid=227b6262406c4afb836d98abe98d4f85' },
    frames: [],
    FormData,
    File,
    Blob,
    AbortController,
    fetch: async (url: string, init?: RequestInit) => {
      if (String(url).includes('gl_import_file_json')) uploads.push(String(url))
      const res = route(String(url), init)
      if (res instanceof Error) throw res
      const status = res.status ?? 200
      const text = typeof res.body === 'string' ? res.body : JSON.stringify(res.body)
      return {
        ok: status >= 200 && status < 300,
        status,
        text: async () => text,
        json: async () => JSON.parse(text),
      }
    },
    document: {
      body: { innerText: '凭证录入 修改附件数', appendChild: () => undefined },
      getElementById: () => null,
      createElement: (tag: string) => (tag === 'iframe' ? importIframe : statusEl),
      querySelectorAll: () => [],
    },
  }
  importIframe.contentWindow = {
    location: { href: 'http://portal/gld-web/gl/html/common/Import.html?modelType=29' },
    document: { body: { innerText: '导入模板 导入' }, querySelectorAll: () => [] },
    frames: [],
    fetch: fakeWin.fetch,
    FormData,
    File,
    Blob,
  }
  fakeWin.top = fakeWin
  vi.stubGlobal('window', fakeWin)
  vi.stubGlobal('document', fakeWin.document)
  vi.stubGlobal('fetch', fakeWin.fetch)
  return { uploads }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('BUG-16 凭证与保险推送脚本结果分类（防重复上传）', () => {
  const baseVoucherRoute = (uploadRes: ReturnType<FakeFetchRoute>): FakeFetchRoute => (url) => {
    if (url.includes('userAcctSets')) return { body: { status_code: '0000', data: [{ id: 'S1', code: '019124', name: '测试学校' }] } }
    if (url.includes('userSession/user')) return { body: { status_code: '0000', data: { userId: 'U1', acctSetId: 'S1', acctSetName: '测试学校' } } }
    if (url.includes('getImportModelList')) {
      return {
        body: {
          status_code: '0000',
          data: [
            { id: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', model_type: '29', name: '工资' },
            { id: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', model_type: '29', name: '备用' },
          ],
        },
      }
    }
    if (url.includes('gl_import_file_json')) return uploadRes
    return { body: { status_code: '0000', data: [] } }
  }

  it('凭证上传中途断网或 5xx 返回 outcome=unknown，且只发一次、不切候选模板重试', async () => {
    const portal1 = setupFakeVoucherPortal(baseVoucherRoute(new Error('socket hang up')))
    const r1 = await (0, eval)(buildPushVoucherScript('凭证.xlsx', 'AAAA', '2026-10 测试学校'))
    expect(r1.ok).toBe(false)
    expect(r1.outcome).toBe('unknown')
    expect(portal1.uploads).toHaveLength(1)

    const portal2 = setupFakeVoucherPortal(baseVoucherRoute({ status: 504, body: 'Gateway Timeout' }))
    const r2 = await (0, eval)(buildPushVoucherScript('凭证.xlsx', 'AAAA', '2026-10 测试学校'))
    expect(r2.ok).toBe(false)
    expect(r2.outcome).toBe('unknown')
    expect(portal2.uploads).toHaveLength(1)
  })

  it('凭证接口明确返回业务拒绝（非模板错）返回 outcome=failed 且 rejected=true', async () => {
    const portal = setupFakeVoucherPortal(baseVoucherRoute({ body: { status_code: '9999', reason: '借贷不平' } }))
    const r = await (0, eval)(buildPushVoucherScript('凭证.xlsx', 'AAAA', '2026-10 测试学校'))
    expect(r.ok).toBe(false)
    expect(r.outcome).toBe('failed')
    expect(r.rejected).toBe(true)
    expect(portal.uploads).toHaveLength(1)
  })

  it('凭证接口返回成功 0 条时不得判成功', async () => {
    setupFakeVoucherPortal(baseVoucherRoute({ body: { status_code: '200', data: { successCount: 0 } } }))
    const r = await (0, eval)(buildPushVoucherScript('凭证.xlsx', 'AAAA', '2026-10 测试学校'))
    expect(r.ok).toBe(false)
  })

  it('保险脚本进度显式失败不得判为成功', async () => {
    setupFakeDirectPayPortal((url) => {
      if (url.includes('savePayRawData')) return { body: { status_code: '200', success: true } }
      return { body: { success: false, progress_value: '100%', progress_text: '处理完成，全部失败' } }
    })
    const r = await (0, eval)(buildPushInsuranceScript([sampleDirectPayRecord()]))
    expect(r.ok).toBe(false)
    expect(r.outcome).toBe('unknown')
  })
})

describe('BUG-16 状态汇总与待人工核实门禁', () => {
  it('pushStatusAggregation 正确汇总 unknown 状态，且 helper 显示“待人工核实”', () => {
    const step1 = { runId: 1, pushTarget: 'salary' as const, fileName: 'a.xls' }
    const step2 = { runId: 1, pushTarget: 'salary' as const, fileName: 'b.xls' }
    const agg = createPushStatusAggregation([step1, step2])
    expect(agg.start(step1)).toBe('queued')
    expect((agg.finish as any)(step1, 'unknown')).toBe('unknown')
    expect((agg.finish as any)(step2, 'success')).toBeNull()
    expect(pushStatusText('unknown' as any)).toBe('待人工核实')
  })

  it('队列重试门禁：追加写入类步骤遇结果不明或普通异常只执行1次；仅明确未发送(retryable)才自动重试', async () => {
    const page = readFileSync('src/renderer/src/components/IntegratedPortalPage.vue', 'utf8')
    const start = page.indexOf('let attempt = 0')
    const end = page.indexOf('const successStatus =', start)
    const { code: loopCode } = transformSync(page.slice(start, end), { loader: 'ts', target: 'es2022' })
    const runRetry = async (step: Record<string, unknown>, runOneStep: () => Promise<void>) => {
      const fn = new Function(
        'runOneStep', 'logPush', 'stepDetail', 'wv', 'step', 'runId', 'name',
        'MAX_STEP_ATTEMPTS', 'RETRY_DELAY_MS', 'window',
        `return (async () => { try { ${loopCode} return { ok: true } } catch (e) { return { ok: false, error: e } } })()`
      )
      return fn(runOneStep, () => {}, () => '', {}, step, 1, '测试', 3, 0, { setTimeout: (cb: () => void) => cb() })
    }

    for (const step of [{ kind: 'voucher' }, { kind: 'insurance' }, { kind: 'salary-system-import', mode: 'backpay' }]) {
      const runUnknown = vi.fn(async () => { throw Object.assign(new Error('timeout'), { noRetry: true, outcome: 'unknown' }) })
      const res1 = await runRetry(step, runUnknown)
      expect(res1.ok).toBe(false)
      expect(runUnknown).toHaveBeenCalledTimes(1)

      const runPlain = vi.fn(async () => { throw new Error('unexpected error') })
      const res2 = await runRetry(step, runPlain)
      expect(res2.ok).toBe(false)
      expect(runPlain).toHaveBeenCalledTimes(1)

      const runPreSend = vi.fn()
        .mockRejectedValueOnce(Object.assign(new Error('页面未就绪'), { retryable: true }))
        .mockResolvedValueOnce(undefined)
      const res3 = await runRetry(step, runPreSend)
      expect(res3.ok).toBe(true)
      expect(runPreSend).toHaveBeenCalledTimes(2)
    }
  })
})
