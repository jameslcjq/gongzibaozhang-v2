import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => 'C:/test-user-data' } }))
vi.mock('node:fs', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:fs')>()
  return {
    ...original,
    writeFileSync: () => { throw new Error('模拟恢复标记写入失败') }
  }
})

import { markBusinessDataRestored } from '../../src/main/services/restoreMarker'

describe('R-GZ-20261013-36 恢复安全标记', () => {
  it('标记无法持久化时明确失败，不再把恢复当作成功继续', () => {
    expect(() => markBusinessDataRestored()).toThrow('模拟恢复标记写入失败')
  })
})
