import type { ArchiveOriginalPreview } from '@shared/archiveTypes'
import { createArchivePreviewCache } from './archivePreviewCache'

export type EncodedArchiveJpeg = { jpegBase64: string; width: number; height: number }

async function encodeOffThread(dataUrl: string, turn: 0 | 1 | 2 | 3, maxBytes: number, angle = 0) {
  const worker = new Worker(new URL('./archiveJpeg.worker.ts', import.meta.url), { type: 'module' })
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await new Promise<EncodedArchiveJpeg>((resolve, reject) => {
      const fail = () => reject(new Error('后台图片处理失败'))
      timer = setTimeout(fail, 60_000)
      worker.onerror = fail
      worker.onmessageerror = fail
      worker.onmessage = ({ data }) => {
        if (!data?.jpegBase64 || !data.width || !data.height) fail()
        else resolve(data)
      }
      worker.postMessage({dataUrl, turn, maxBytes, angle})
    })
  } finally {
    clearTimeout(timer)
    worker.terminate()
  }
}

/** In-memory only, scoped to the current archive view. The server still validates every publish. */
export function createArchiveJpegEncodingCache() {
  const cache = createArchivePreviewCache<string, EncodedArchiveJpeg>(16, 16 * 1024 * 1024)
  return {
    clear: () => cache.clear(),
    async encode(
      input: { scope: string; schoolUid: string; fileId: string; sha256: string; turn: 0 | 1 | 2 | 3; maxBytes: number; angle?: number },
      readVerifiedOriginal: (knownSha256?: string) => Promise<ArchiveOriginalPreview>,
      encodeJpeg: (dataUrl: string, turn: 0 | 1 | 2 | 3, maxBytes: number, angle?: number) => Promise<EncodedArchiveJpeg>,
      stillCurrent: () => boolean
    ): Promise<EncodedArchiveJpeg> {
      if (!stillCurrent()) throw new Error('档案单位或权限已变化，请重新打开批次后发布')
      // Always read via the existing authenticated IPC, even on cache hit. It
      // checks the source file hash, byte length and records the access audit.
      const key = JSON.stringify(['jpeg-v1', input.scope, input.schoolUid, input.fileId, input.sha256, input.turn, input.maxBytes, input.angle ?? 0])
      const cached = cache.get(key)
      const original = await readVerifiedOriginal(cached ? input.sha256 : undefined)
      if (!stillCurrent()) throw new Error('档案单位或权限已变化，请重新打开批次后发布')
      if (original.fileId !== input.fileId || original.sha256 !== input.sha256) {
        throw new Error('原件与批次页登记不一致，请刷新后核对')
      }
      if (cached) return cached
      const fallback = () => {
        if (!stillCurrent()) throw new Error('档案单位或权限已变化')
        return encodeJpeg(original.dataUrl, input.turn, input.maxBytes, input.angle ?? 0)
      }
      const jpeg = typeof Worker === 'undefined' || typeof OffscreenCanvas === 'undefined'
        ? await fallback()
        : await encodeOffThread(original.dataUrl, input.turn, input.maxBytes, input.angle ?? 0).catch(fallback)
      if (!stillCurrent()) throw new Error('档案单位或权限已变化，请重新打开批次后发布')
      cache.set(key, jpeg, jpeg.jpegBase64.length * 2 + 64)
      return jpeg
    }
  }
}
