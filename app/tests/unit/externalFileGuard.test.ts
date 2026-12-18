import { writeFile, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it } from 'vitest'
import JSZip from 'jszip'
import {
  assertExternalArchiveForRead,
  assertArchiveEntryLimits,
  assertExternalBufferSize,
  assertExternalFileForRead,
  withExternalReadTimeout,
} from '../../src/main/security/externalFileGuard'

const tempDirs: string[] = []

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('外来文件读取保护', () => {
  it('拒绝超过上限的单个文件', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'external-file-guard-'))
    tempDirs.push(dir)
    const filePath = join(dir, 'abnormal.xlsx')
    await writeFile(filePath, Buffer.alloc(32))

    expect(() =>
      assertExternalFileForRead(filePath, '异常 Excel', { maxFileBytes: 16 })
    ).toThrow(/过大/)
  })

  it('拒绝条目过多、单条目过大或解压总量过大的压缩包', () => {
    const entries = [
      { entryName: '1.xml', header: { size: 8 } },
      { entryName: '2.xml', header: { size: 8 } },
    ]
    expect(() =>
      assertArchiveEntryLimits(entries, '异常 OFD', { maxArchiveEntries: 1 })
    ).toThrow(/文件过多/)
    expect(() =>
      assertArchiveEntryLimits(entries, '异常 OFD', { maxArchiveEntryBytes: 4 })
    ).toThrow(/解压后过大/)
    expect(() =>
      assertArchiveEntryLimits(entries, '异常 OFD', { maxArchiveTotalBytes: 12 })
    ).toThrow(/总大小/)
  })

  it('在具体 ZIP 解析器之前懒加载校验真实压缩包条目', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'external-file-guard-'))
    tempDirs.push(dir)
    const filePath = join(dir, 'abnormal.xlsx')
    const zip = new JSZip()
    zip.file('1.xml', '12345678')
    zip.file('2.xml', '12345678')
    await writeFile(filePath, await zip.generateAsync({ type: 'nodebuffer' }))

    await expect(
      assertExternalArchiveForRead(filePath, '异常 Excel', { maxArchiveEntries: 1 })
    ).rejects.toThrow(/文件过多/)
    await expect(
      assertExternalArchiveForRead(filePath, '异常 Excel', { maxArchiveTotalBytes: 12 })
    ).rejects.toThrow(/总大小/)
  })

  it('拒绝超过上限的 XML 内容', () => {
    expect(() =>
      assertExternalBufferSize(Buffer.alloc(32), '异常 XML', { maxFileBytes: 16 })
    ).toThrow(/过大/)
  })

  it('单个文件读取超时不会无限等待', async () => {
    await expect(
      withExternalReadTimeout(() => new Promise<never>(() => {}), '损坏文件', {
        readTimeoutMs: 10,
      })
    ).rejects.toThrow(/读取超时/)
  })
})
