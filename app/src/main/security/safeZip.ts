import { stat } from 'node:fs/promises'
import type { Readable } from 'node:stream'
import * as yauzl from 'yauzl'

export type SafeZipLimits = {
  maxArchiveBytes: number
  maxEntries: number
  maxEntryBytes: number
  maxTotalBytes: number
}

export type SafeZipEntry = {
  fileName: string
  isDirectory: boolean
  compressedSize: number
  uncompressedSize: number
}

type ZipSource = string | Buffer

export const BUSINESS_BACKUP_ZIP_LIMITS: SafeZipLimits = {
  // 流式读取，不把整个包放进内存；仍保留磁盘和处理时长的硬边界。
  maxArchiveBytes: 16 * 1024 * 1024 * 1024,
  maxEntries: 100_000,
  maxEntryBytes: 8 * 1024 * 1024 * 1024,
  maxTotalBytes: 64 * 1024 * 1024 * 1024,
}

export async function visitSafeZip(
  source: ZipSource,
  label: string,
  limits: SafeZipLimits,
  visitor: (
    entry: SafeZipEntry,
    openStream: () => Promise<Readable>
  ) => Promise<void> | void = () => undefined
): Promise<{ entries: number; totalBytes: number }> {
  const archiveBytes = typeof source === 'string' ? (await stat(source)).size : source.length
  if (archiveBytes > limits.maxArchiveBytes) {
    throw new Error(`${label}过大，最多允许 ${formatGb(limits.maxArchiveBytes)} GB`)
  }

  const zip = await openZip(source)
  let entries = 0
  let totalBytes = 0

  return await new Promise((resolve, reject) => {
    let settled = false
    const fail = (error: unknown) => {
      if (settled) return
      settled = true
      try { zip.close() } catch { /* ignore */ }
      const normalized = error instanceof Error ? error : new Error(String(error))
      if (/invalid relative path|absolute path/i.test(normalized.message)) {
        reject(new Error(`${label}包含越界文件路径`))
      } else {
        reject(normalized)
      }
    }

    zip.on('error', fail)
    zip.on('end', () => {
      if (settled) return
      settled = true
      resolve({ entries, totalBytes })
    })
    zip.on('entry', (rawEntry: yauzl.Entry) => {
      void (async () => {
        entries += 1
        if (entries > limits.maxEntries) {
          throw new Error(`${label}包含的文件过多，最多允许 ${limits.maxEntries} 个条目`)
        }
        if (rawEntry.isEncrypted()) throw new Error(`${label}包含加密条目，已拒绝读取`)
        const invalidName = yauzl.validateFileName(rawEntry.fileName)
        if (invalidName) throw new Error(`${label}包含非法路径：${rawEntry.fileName}`)

        const isDirectory = /\/$/.test(rawEntry.fileName)
        const size = rawEntry.uncompressedSize
        if (!Number.isSafeInteger(size) || size < 0 || size > limits.maxEntryBytes) {
          throw new Error(`${label}中的“${rawEntry.fileName}”解压后过大或大小无效`)
        }
        if (!isDirectory) {
          totalBytes += size
          if (!Number.isSafeInteger(totalBytes) || totalBytes > limits.maxTotalBytes) {
            throw new Error(`${label}解压后的总大小超过安全上限`)
          }
        }

        let opened = false
        const openStream = async (): Promise<Readable> => {
          if (isDirectory) throw new Error('目录条目不能读取内容')
          if (opened) throw new Error(`压缩条目被重复读取：${rawEntry.fileName}`)
          opened = true
          return await new Promise<Readable>((streamResolve, streamReject) => {
            zip.openReadStream(rawEntry, (error, stream) => {
              if (error) streamReject(error)
              else streamResolve(stream)
            })
          })
        }

        await visitor({
          fileName: rawEntry.fileName,
          isDirectory,
          compressedSize: rawEntry.compressedSize,
          uncompressedSize: rawEntry.uncompressedSize,
        }, openStream)
        if (!settled) zip.readEntry()
      })().catch(fail)
    })

    zip.readEntry()
  })
}

async function openZip(source: ZipSource): Promise<yauzl.ZipFile> {
  const options: yauzl.Options = {
    lazyEntries: true,
    autoClose: true,
    decodeStrings: true,
    validateEntrySizes: true,
    strictFileNames: true,
  }
  return await new Promise<yauzl.ZipFile>((resolve, reject) => {
    const callback = (error: Error | null, zip: yauzl.ZipFile) => error ? reject(error) : resolve(zip)
    if (typeof source === 'string') yauzl.open(source, options, callback)
    else yauzl.fromBuffer(source, options, callback)
  })
}

function formatGb(bytes: number): string {
  return (bytes / 1024 / 1024 / 1024).toFixed(1)
}
