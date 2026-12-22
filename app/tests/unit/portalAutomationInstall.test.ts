import { describe, expect, it, vi } from 'vitest'
import {
  boundedPortalAutomationDelay,
  decidePortalAutomationRecovery,
  PORTAL_AUTOMATION_RETRY_DELAYS_MS,
  PORTAL_AUTOMATION_SAFETY_DELAY_MS,
  type PortalFrameExecutionResult
} from '../../src/shared/portalAutomationInstall'
import {
  executeInAllPortalFrames,
  type ExecutablePortalFrame
} from '../../src/main/integration/portalFrameExecution'

function frame(result: 'success' | 'failure'): ExecutablePortalFrame {
  return {
    executeJavaScript: vi.fn(async () => {
      if (result === 'failure') throw new Error('frame 已销毁')
      return { ok: true }
    })
  }
}

function decision(result: Partial<PortalFrameExecutionResult>) {
  return decidePortalAutomationRecovery({
    ok: true,
    count: 1,
    totalCount: 1,
    failedCount: 0,
    mainFrameOk: true,
    ...result
  })
}

describe('portal automation frame installation', () => {
  it('全部 frame 成功时不执行顶层兜底，也不安排失败重试', async () => {
    const mainFrame = frame('success')
    const childFrame = frame('success')
    mainFrame.framesInSubtree = [mainFrame, childFrame]

    const result = await executeInAllPortalFrames({ mainFrame }, 'install()')

    expect(result).toEqual({
      ok: true,
      count: 2,
      totalCount: 2,
      failedCount: 0,
      mainFrameOk: true
    })
    expect(decidePortalAutomationRecovery(result)).toEqual({
      fallbackTopLevel: false,
      retry: false
    })
  })

it('同一文档复查只补装新 frame，配置变动和同地址重载会重装', async () => {
  const frame = () => {
    let doc: Record<string, unknown> = {}
    let calls = 0
    return {
      executeJavaScript: async (code: string) => code === 'install()' ? ++calls : Function('window', 'return ' + code)(doc),
      reload() { doc = {} }, count: () => calls
    }
  }
  const top = frame(), child = frame()
  const mainFrame = Object.assign(top, { framesInSubtree: [] as Array<typeof child> })
  const check = (version = 'a'.repeat(36)) => executeInAllPortalFrames({ mainFrame }, 'install()', {}, { version, index: 1 })
  await check()
  mainFrame.framesInSubtree.push(child)
  await check()
  await check()
  expect([top.count(), child.count()]).toEqual([1,1])
  child.reload()
  await check()
  expect([top.count(), child.count()]).toEqual([1,2])
  await check('b'.repeat(36))
  expect([top.count(), child.count()]).toEqual([2,3])
})

  it('顶层失败但子 frame 成功时只要求顶层兜底，不再快速重试（成败看兜底结果）', async () => {
    const mainFrame = frame('failure')
    const childFrame = frame('success')
    mainFrame.framesInSubtree = [mainFrame, childFrame]

    const result = await executeInAllPortalFrames({ mainFrame }, 'install()')

    expect(result).toMatchObject({
      ok: true,
      count: 1,
      totalCount: 2,
      failedCount: 1,
      mainFrameOk: false
    })
    expect(decidePortalAutomationRecovery(result)).toEqual({
      fallbackTopLevel: true,
      retry: false
    })
  })

  it('子 frame 部分失败时既不重复顶层注入，也不快速重试（交给 safety pass）', async () => {
    const mainFrame = frame('success')
    const childFrame = frame('failure')
    mainFrame.framesInSubtree = [mainFrame, childFrame]

    const result = await executeInAllPortalFrames({ mainFrame }, 'install()')

    expect(result).toMatchObject({
      ok: true,
      count: 1,
      totalCount: 2,
      failedCount: 1,
      mainFrameOk: true
    })
    expect(decidePortalAutomationRecovery(result)).toEqual({
      fallbackTopLevel: false,
      retry: false
    })
  })

  it('所有 frame 失败时不再误报成功', async () => {
    const mainFrame = frame('failure')
    const childFrame = frame('failure')
    mainFrame.framesInSubtree = [mainFrame, childFrame]

    const result = await executeInAllPortalFrames({ mainFrame }, 'install()')

    expect(result).toMatchObject({
      ok: false,
      count: 0,
      totalCount: 2,
      failedCount: 2,
      mainFrameOk: false,
      reason: '所有 frame 注入均失败'
    })
    expect(decidePortalAutomationRecovery(result)).toEqual({
      fallbackTopLevel: true,
      retry: true
    })
  })

  it('framesInSubtree 未包含顶层时仍显式执行顶层且不重复执行', async () => {
    const mainFrame = frame('success')
    const childFrame = frame('success')
    mainFrame.framesInSubtree = [childFrame, childFrame]

    const result = await executeInAllPortalFrames({ mainFrame }, 'install()')

    expect(result.totalCount).toBe(2)
    expect(mainFrame.executeJavaScript).toHaveBeenCalledTimes(1)
    expect(childFrame.executeJavaScript).toHaveBeenCalledTimes(1)
  })

  it('连续 frame 事件最多将安装推迟两秒，失败重试固定为三次', () => {
    expect(boundedPortalAutomationDelay(900, 1000, 1500)).toBe(900)
    expect(boundedPortalAutomationDelay(900, 1000, 2800)).toBe(200)
    expect(boundedPortalAutomationDelay(900, 1000, 3500)).toBe(0)
    expect(PORTAL_AUTOMATION_RETRY_DELAYS_MS).toEqual([500, 1200, 2000])
    expect(PORTAL_AUTOMATION_SAFETY_DELAY_MS).toBe(1800)
  })

  it('常年注不进的 frame 不再让每次导航烧满三次重试', () => {
    // 门户里总有跨域 / 已销毁 / about:blank 过渡态的 frame 注不进去。
    // 若按 failedCount > 0 判定重试，等于每次导航固定五遍全量注入。
    expect(
      decision({ ok: true, count: 9, totalCount: 10, failedCount: 1, mainFrameOk: true }).retry
    ).toBe(false)
  })

  it('旧式成功 0 个 frame 的结果仍会触发兜底和重试', () => {
    expect(
      decision({ ok: true, count: 0, totalCount: 0, failedCount: 0, mainFrameOk: false })
    ).toEqual({ fallbackTopLevel: true, retry: true })
  })
})
