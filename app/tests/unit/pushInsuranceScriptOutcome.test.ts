import { describe, expect, it } from 'vitest'
import { buildPushInsuranceScript } from '../../src/renderer/src/integration/pushInsuranceScript'

// 保险推送是新增导入：记录提交后说不清的失败必须报"结果不明"，由调用方停止自动重试。
describe('保险推送脚本的结果判定', () => {
  const code = buildPushInsuranceScript([])

  it('生成的注入脚本语法正确', () => {
    expect(() => new Function(code)).not.toThrow()
  })

  it('提交前失败算 failed，提交后除服务端明确拒绝外算 unknown', () => {
    expect(code).toContain("var outcome = SUBMITTED && !REJECTED ? 'unknown' : 'failed'")
    // 标记提交必须在发请求之前
    expect(code.indexOf('SUBMITTED = true')).toBeLessThan(code.indexOf('var postRes = await fetchFn(postUrl'))
    expect(code.indexOf('SUBMITTED = true')).toBeGreaterThan(code.indexOf("var SUBMITTED = false"))
  })
})
