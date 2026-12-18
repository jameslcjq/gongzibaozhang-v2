import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

describe('R-GZ-20261015-12 录制会话清理', () => {
  const body = readFileSync(resolve(process.cwd(), 'src/renderer/src/integration/recorderDevTools.ts'), 'utf8')

  it('安装失败和卸载都停止原生录制会话', () => {
    expect(body).toMatch(/if \(!installRes\.ok \|\| installRes\.frameCount <= 0\) \{\s*await stopNativeRecording\(\)/)
    expect(body).toContain("if (sessionId) void stopNativeRecording().finally(() => { sessionId = '' })")
  })
})
