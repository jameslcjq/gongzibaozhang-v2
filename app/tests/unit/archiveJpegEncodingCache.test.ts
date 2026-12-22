import { describe, expect, it, vi } from 'vitest'
import { createArchiveJpegEncodingCache } from '../../src/renderer/src/archiveJpegEncodingCache'

describe('档案中台 JPEG 本地编码缓存', () => {
  const input = { scope: '1:u1', schoolUid: 's1', fileId: 'f1', sha256: 'a'.repeat(64), turn: 0 as const, maxBytes: 1048576 }
  const original = { fileId: input.fileId, sha256: input.sha256, ext: 'jpg' as const, byteLength: 10, dataUrl: 'synthetic' }
  const encoded = { jpegBase64: 'synthetic-jpeg', width: 100, height: 200 }
  it('重复发布仍校验原件与记录访问，只跳过相同 JPEG 编码；角度、单位、大小改变重新编码', async () => {
    const cache = createArchiveJpegEncodingCache()
    const read = vi.fn(async () => original)
    const encode = vi.fn(async () => encoded)
    for (let i = 0; i < 2; i++) expect(await cache.encode(input, read, encode, () => true)).toEqual(encoded)
    expect(read).toHaveBeenCalledTimes(2)
    expect(read).toHaveBeenLastCalledWith(input.sha256)
    expect(encode).toHaveBeenCalledTimes(1)
    await cache.encode({ ...input, turn: 1 }, read, encode, () => true)
    await cache.encode({ ...input, schoolUid: 's2' }, read, encode, () => true)
    await cache.encode({ ...input, maxBytes: 800000 }, read, encode, () => true)
    await cache.encode({ ...input, scope: '2:u1' }, read, encode, () => true)
    expect(encode).toHaveBeenCalledTimes(5)
    cache.clear()
    await cache.encode(input, read, encode, () => true)
    expect(encode).toHaveBeenCalledTimes(6)
  })
  it('原件读取失败、哈希不符和迟到的权限撤销不得复用或留存旧 JPEG', async () => {
    const cache = createArchiveJpegEncodingCache()
    const encode = vi.fn(async () => encoded)
    await cache.encode(input, async () => original, encode, () => true)
    await expect(cache.encode(input, async () => { throw new Error('原件损坏') }, encode, () => true)).rejects.toThrow('原件损坏')
    await expect(cache.encode(input, async () => ({...original, sha256: 'b'.repeat(64)}), encode, () => true)).rejects.toThrow('不一致')
    await expect(cache.encode(input, async () => original, encode, () => false)).rejects.toThrow('权限已变化')
    expect(encode).toHaveBeenCalledTimes(1)
    cache.clear()
    let finish!: (value: typeof encoded) => void
    let allowed = true
    const slow = cache.encode(input, async () => original, () => new Promise(resolve => { finish = resolve }), () => allowed)
    await Promise.resolve()
    allowed = false
    cache.clear()
    finish(encoded)
    await expect(slow).rejects.toThrow('权限已变化')
    await cache.encode(input, async () => original, encode, () => true)
    expect(encode).toHaveBeenCalledTimes(2)
  })
})
