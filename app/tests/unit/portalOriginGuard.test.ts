import { describe, expect, it, vi } from 'vitest'
import { isAllowedPortalUrl } from '../../src/shared/portalHost'
import {
  executeInAllPortalFrames,
  isInjectablePortalFrameUrl
} from '../../src/main/integration/portalFrameExecution'

const env = { PAYROLL_PORTAL_HOST: '172.24.147.202' }

describe('一体化门户脚本来源判定', () => {
  it('允许配置的一体化门户地址', () => {
    expect(isAllowedPortalUrl('http://172.24.147.202/portal/login', env)).toBe(true)
  })

  it('拒绝外观相似但实际不同的地址', () => {
    expect(isAllowedPortalUrl('http://172.24.147.202.example.com/portal', env)).toBe(false)
  })

  it('拒绝已经跳转到外部站点的页面', () => {
    expect(isAllowedPortalUrl('https://example.com/', env)).toBe(false)
  })

  it('拒绝空白页', () => {
    expect(isAllowedPortalUrl('about:blank', env)).toBe(false)
  })
})

describe('门户子 frame 逐帧判定', () => {
  it('门户地址的 frame 可注入', () => {
    expect(isInjectablePortalFrameUrl('http://172.24.147.202/salary/list', env)).toBe(true)
  })

  it('跨站 frame 不可注入', () => {
    expect(isInjectablePortalFrameUrl('https://example.com/ad', env)).toBe(false)
  })

  it('空白容器 frame 继承门户源，保持可注入', () => {
    expect(isInjectablePortalFrameUrl('about:blank', env)).toBe(true)
    expect(isInjectablePortalFrameUrl('about:srcdoc', env)).toBe(true)
    expect(isInjectablePortalFrameUrl('', env)).toBe(true)
    expect(isInjectablePortalFrameUrl(undefined, env)).toBe(true)
  })

  it('顶层是门户时，跨站子 frame 被跳过，其余照常注入', async () => {
    const mainExec = vi.fn(async () => undefined)
    const portalChildExec = vi.fn(async () => undefined)
    const blankChildExec = vi.fn(async () => undefined)
    const foreignChildExec = vi.fn(async () => undefined)
    const mainFrame = {
      url: 'http://172.24.147.202/portal/businessHome_JS.html',
      executeJavaScript: mainExec,
      framesInSubtree: [
        { url: 'http://172.24.147.202/salary/list', executeJavaScript: portalChildExec },
        { url: 'about:blank', executeJavaScript: blankChildExec },
        { url: 'https://example.com/tracker', executeJavaScript: foreignChildExec }
      ]
    }

    const result = await executeInAllPortalFrames({ mainFrame }, 'void 0', env)

    expect(foreignChildExec).not.toHaveBeenCalled()
    expect(mainExec).toHaveBeenCalledTimes(1)
    expect(portalChildExec).toHaveBeenCalledTimes(1)
    expect(blankChildExec).toHaveBeenCalledTimes(1)
    expect(result.ok).toBe(true)
    expect(result.count).toBe(3)
    expect(result.totalCount).toBe(3)
    expect(result.skippedCount).toBe(1)
    expect(result.mainFrameOk).toBe(true)
  })

  it('所有 frame 都不属于门户时，一个都不执行并说明原因', async () => {
    const exec = vi.fn(async () => undefined)
    const mainFrame = {
      url: 'https://example.com/',
      executeJavaScript: exec,
      framesInSubtree: [{ url: 'https://example.net/', executeJavaScript: exec }]
    }

    const result = await executeInAllPortalFrames({ mainFrame }, 'void 0', env)

    expect(exec).not.toHaveBeenCalled()
    expect(result.ok).toBe(false)
    expect(result.totalCount).toBe(0)
    expect(result.skippedCount).toBe(2)
    expect(result.reason).toContain('不属于允许的一体化门户')
  })
})
