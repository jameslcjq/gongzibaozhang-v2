import { describe, expect, it } from 'vitest'
import { archivePreviewBytes, createArchivePreviewCache } from '../../src/renderer/src/archivePreviewCache'

describe('工资档案预览缓存', () => {
  it('按最近使用淘汰，并同时限制条数与实际估算大小', () => {
    const cache = createArchivePreviewCache<string, string>(2, 100)
    cache.set('one', 'a', 30)
    cache.set('two', 'b', 40)
    expect(cache.get('one')).toBe('a')
    cache.set('three', 'c', 40)
    expect(cache.get('two')).toBeUndefined()
    expect(cache.size).toBe(2)
    expect(cache.bytes).toBe(70)
    cache.set('large', 'd', 101)
    expect(cache.get('large')).toBeUndefined()
    expect(cache.size).toBe(2)
    cache.set('one', 'new', 90)
    expect(cache.get('three')).toBeUndefined()
    expect(cache.bytes).toBe(90)
    cache.clear()
    expect(cache.size).toBe(0)
    expect(cache.bytes).toBe(0)
  })
  it('估算包含解码内存，默认拒绝超过128MiB或无法估算的图', () => {
    const cache = createArchivePreviewCache<string, string>()
    expect(archivePreviewBytes('abcd', 10, 20, null)).toBe(816)
    cache.set('oversized', 'x', archivePreviewBytes('x', 10000, 10000, null))
    cache.set('unknown', 'x', archivePreviewBytes('x', 0, 0, null))
    expect(cache.size).toBe(0)
    for (let i = 0; i < 17; i++) cache.set(String(i), 'x', 100)
    expect(cache.size).toBe(16)
    expect(cache.get('0')).toBeUndefined()
  })
})
