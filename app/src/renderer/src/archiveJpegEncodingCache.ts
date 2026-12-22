import type { ArchiveOriginalPreview } from '@shared/archiveTypes'
import { createArchivePreviewCache } from './archivePreviewCache'

export type EncodedArchiveJpeg = { jpegBase64: string; width: number; height: number }

/** In-memory only, scoped to the current archive view. The server still validates every publish. */
export function createArchiveJpegEncodingCache() {
  const cache = createArchivePreviewCache<string, EncodedArchiveJpeg>(16, 16 * 1024 * 1024)
  return {
    clear: () => cache.clear(),
    async encode(
      input: { scope: string; schoolUid: string; fileId: string; sha256: string; turn: 0 | 1 | 2 | 3; maxBytes: number },
      readVerifiedOriginal: () => Promise<ArchiveOriginalPreview>,
      encodeJpeg: (dataUrl: string, turn: 0 | 1 | 2 | 3, maxBytes: number) => Promise<EncodedArchiveJpeg>,
      stillCurrent: () => boolean
    ): Promise<EncodedArchiveJpeg> {
      if (!stillCurrent()) throw new Error('档案单位或权限已变化，请重新打开批次后发布')
      // Always read via the existing authenticated IPC, even on cache hit. It
      // checks the source file hash, byte length and records the access audit.
      const original = await readVerifiedOriginal()
      if (!stillCurrent()) throw new Error('档案单位或权限已变化，请重新打开批次后发布')
      if (original.fileId !== input.fileId || original.sha256 !== input.sha256) {
        throw new Error('原件与批次页登记不一致，请刷新后核对')
      }
      const key = JSON.stringify(['jpeg-v1', input.scope, input.schoolUid, input.fileId, input.sha256, input.turn, input.maxBytes])
      const cached = cache.get(key)
      if (cached) return cached
      const jpeg = await encodeJpeg(original.dataUrl, input.turn, input.maxBytes)
      if (!stillCurrent()) throw new Error('档案单位或权限已变化，请重新打开批次后发布')
      cache.set(key, jpeg, jpeg.jpegBase64.length * 2 + 64)
      return jpeg
    }
  }
}
