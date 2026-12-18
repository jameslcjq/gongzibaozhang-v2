import { describe, expect, it, vi } from 'vitest'
import vm from 'node:vm'
import { buildBudgetProjectCodeScript } from '../../src/renderer/src/integration/budgetProjectCodeScript'

function jsonResponse(payload: unknown) {
  return {
    ok: true,
    status: 200,
    headers: { get: (name: string) => (name.toLowerCase() === 'content-type' ? 'application/json' : '') },
    text: async () => JSON.stringify(payload),
    json: async () => payload
  }
}

describe('budget project code script', () => {
  it('首次读取前按当前单位自动切换到目标账套', async () => {
    let currentAcctSetId = 'acct-wrong'
    const changedTo: string[] = []
    const fetch = vi.fn(async (url: string) => {
      if (url.includes('/new-framework-engin2/userAcctSets')) {
        return jsonResponse({
          status_code: '0000',
          data: [
            { id: 'acct-wrong', agency_code: '000001', text: '其他学校' },
            { id: 'acct-target', agency_code: '019052', text: '沭阳县扎下中心小学' }
          ]
        })
      }
      if (url.includes('/new-framework-engin2/userSession/user')) {
        return jsonResponse({
          status_code: '0000',
          data: { userId: 'u1', acctSetId: currentAcctSetId, acctSetName: currentAcctSetId }
        })
      }
      if (url.includes('/new-framework-engin2/changeAcctSet')) {
        const acctSetId = new URL('http://local' + url).searchParams.get('acctSetId') || ''
        currentAcctSetId = acctSetId
        changedTo.push(acctSetId)
        return jsonResponse({ status_code: '0000', data: true })
      }
      if (url.includes('/gld-web/gl/html/common/BaseInfo.html')) {
        return jsonResponse({ status_code: '0000' })
      }
      if (url.includes('/gld-account-server/baseInfo/getBaseInfoListInside')) {
        return jsonResponse({
          status_code: '0000',
          data: [
            { code: '500101', name: '事业人员工资' },
            { code: '500202', name: '退休提租补贴' }
          ]
        })
      }
      return jsonResponse({ status_code: '0000', data: [] })
    })

    const script = buildBudgetProjectCodeScript({
      unit: { unitImportCode: '019052', unitFullName: '沭阳县扎下中心小学' }
    })
    const result = await vm.runInNewContext(script, { fetch, URL, Date, JSON, String, Array, setTimeout, clearTimeout })

    expect(result.ok).toBe(true)
    expect(result.activeCode).toBe('500101')
    expect(result.retiredCode).toBe('500202')
    expect(changedTo).toEqual(['acct-target'])
  })
})
