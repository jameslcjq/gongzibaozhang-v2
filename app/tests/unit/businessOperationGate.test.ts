import { expect, it } from 'vitest'
import { withBusinessOperation, withExclusiveBusinessOperation } from '../../src/main/services/businessOperationGate'

it('R-GZ-20261013-12: exclusive initialization blocks unrelated operations but permits its own import', async () => {
  let release!: () => void
  const hold = new Promise<void>(resolve => { release = resolve })
  let entered!: () => void
  const ready = new Promise<void>(resolve => { entered = resolve })
  const initialization = withExclusiveBusinessOperation('初始化工资', async () => {
    expect(await withBusinessOperation(async () => 3)).toBe(3)
    entered(); await hold
    throw new Error('模拟失败')
  })
  const failed = expect(initialization).rejects.toThrow('模拟失败')
  await ready
  try { await expect(withBusinessOperation(async () => 1)).rejects.toThrow('初始化工资') }
  finally { release(); await failed }
  expect(await withBusinessOperation(async () => 2)).toBe(2)
})
