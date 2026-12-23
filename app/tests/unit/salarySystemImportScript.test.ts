import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildSalarySystemImportScript } from '../../src/renderer/src/integration/salarySystemImportScript'

/**
 * 工资系统导入注入脚本：在假门户上真跑一遍，钉住批次选择与"结果不明"的判定。
 */

type Route = (url: string, init?: RequestInit) => { status?: number; body: unknown } | Error

function installFakePortal(route: Route, session = { set_year: 2026, sal_month: 10 }): { uploads: string[] } {
  const uploads: string[] = []
  const element = { style: {} as Record<string, string>, textContent: '', parentNode: null }
  vi.stubGlobal('document', {
    getElementById: () => null,
    createElement: () => element,
    body: { appendChild: () => undefined }
  })
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (String(url).includes('imp_jsbfExcel') || String(url).includes('sal_imp')) uploads.push(String(url))
    const result = String(url).includes('getCurrenetSession') ? { body: { data: session } } : route(String(url), init)
    if (result instanceof Error) throw result
    const status = result.status ?? 200
    const text = typeof result.body === 'string' ? result.body : JSON.stringify(result.body)
    return { ok: status >= 200 && status < 300, status, text: async () => text, json: async () => JSON.parse(text) }
  })
  return { uploads }
}

afterEach(() => vi.unstubAllGlobals())

const agencyRoute = (url: string) => (url.includes('getAllAgencyHN') ? { body: { data: [{ id: 'AG1', code: '019036', name: '测试学校' }] } } : undefined)

async function runScript(options: { mode: 'salary' | 'backpay'; batchCode?: string }): Promise<any> {
  const code = buildSalarySystemImportScript({
    mode: options.mode,
    file: { fileName: '补发.xls', base64: 'AAAA', size: 3 },
    year: 2026,
    month: '10',
    batchCode: options.batchCode
  })
  // eslint-disable-next-line no-eval
  return await (0, eval)(code)
}

describe('工资导入年月核对', () => {
  it.each(['salary', 'backpay'] as const)('%s 在相同月份但不同年度时不上传', async mode => {
    const portal = installFakePortal(url => agencyRoute(url) ?? {
      body: { data: [{ salbatch_id: 'B1', salbatch_name: '[001]工资', is_end: '0' }] }
    }, { set_year: 2027, sal_month: 10 })
    const result = await runScript({ mode, batchCode: '001' })
    expect(result).toMatchObject({ ok: false, periodMismatch: true, outcome: 'failed' })
    expect(result.message).toContain('2027年10月')
    expect(portal.uploads).toEqual([])
  })
})

describe('批次选择', () => {
  it('按批次编码在未结束批次里唯一匹配，不取第一个', async () => {
    const portal = installFakePortal((url) =>
      agencyRoute(url) ??
      (url.includes('getBatchAgency')
        ? { body: { data: [{ salbatch_id: 'B2', salbatch_name: '[002]数币', is_end: '0' }, { salbatch_id: 'B1', salbatch_name: '[001]工资', is_end: '0' }] } }
        : { body: { status_code: '1000', data: '导入成功' } })
    )
    const result = await runScript({ mode: 'backpay', batchCode: '001' })
    expect(result.ok).toBe(true)
    expect(result.batchId).toBe('B1')
    expect(portal.uploads).toHaveLength(1)
  })

  it('批次接口不带编码时，用送审用的 getSalbatchByAgency 补上编码', async () => {
    installFakePortal((url) =>
      agencyRoute(url) ??
      (url.includes('getBatchAgency')
        ? { body: { data: [{ salbatch_id: 'B2', is_end: '0' }, { salbatch_id: 'B1', is_end: '0' }] } }
        : url.includes('getSalbatchByAgency')
          ? { body: { data: [{ id: 'B1', TEXT: '[001]工资' }, { id: 'B2', TEXT: '[002]数币' }] } }
          : { body: { status_code: '1000' } })
    )
    const result = await runScript({ mode: 'salary', batchCode: '001' })
    expect(result.batchId).toBe('B1')
  })

  it('只有已结束的批次：停止，不退回已结束批次', async () => {
    const portal = installFakePortal((url) =>
      agencyRoute(url) ?? (url.includes('getBatchAgency') ? { body: { data: [{ salbatch_id: 'B1', salbatch_name: '[001]工资', is_end: '1' }] } } : { body: {} })
    )
    const result = await runScript({ mode: 'backpay', batchCode: '001' })
    expect(result.ok).toBe(false)
    expect(result.outcome).toBe('failed')
    expect(portal.uploads).toHaveLength(0)
  })
})

describe('上传结果判定', () => {
  const batchRoute = (url: string) =>
    agencyRoute(url) ?? (url.includes('getBatchAgency') ? { body: { data: [{ salbatch_id: 'B1', salbatch_name: '[001]工资', is_end: '0' }] } } : undefined)

  it('补发遇到 5xx：结果不明，只上传一次，不换字段再传', async () => {
    const portal = installFakePortal((url) => batchRoute(url) ?? { status: 502, body: 'Bad Gateway' })
    const result = await runScript({ mode: 'backpay', batchCode: '001' })
    expect(result.ok).toBe(false)
    expect(result.outcome).toBe('unknown')
    expect(portal.uploads).toHaveLength(1)
  })

  it('补发请求中途断网：结果不明', async () => {
    installFakePortal((url) => batchRoute(url) ?? new Error('network down'))
    const result = await runScript({ mode: 'backpay', batchCode: '001' })
    expect(result.outcome).toBe('unknown')
  })

  it('4xx 是服务端明确拒绝：可以换字段再试，最终算失败而不是不明', async () => {
    const portal = installFakePortal((url) => batchRoute(url) ?? { status: 400, body: 'bad field' })
    const result = await runScript({ mode: 'backpay', batchCode: '001' })
    expect(result.outcome).toBe('failed')
    expect(portal.uploads.length).toBeGreaterThan(1)
  })

  it('服务端返回业务失败：算失败', async () => {
    installFakePortal((url) => batchRoute(url) ?? { body: { status_code: '9999', reason: '证件号码不存在' } })
    const result = await runScript({ mode: 'backpay', batchCode: '001' })
    expect(result.outcome).toBe('failed')
    expect(result.message).toContain('证件号码不存在')
  })

  it.each([
    ['', '空响应'],
    ['upstream unavailable', '普通文本'],
    [{}, '空对象']
  ])('%s不能当作导入成功', async (body) => {
    installFakePortal((url) => batchRoute(url) ?? { body })
    const result = await runScript({ mode: 'backpay', batchCode: '001' })
    expect(result.ok).toBe(false)
    expect(result.outcome).toBe('unknown')
  })
})
