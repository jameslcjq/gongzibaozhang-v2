import { mkdtempSync, readFileSync, rmSync, writeFileSync, truncateSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import JSZip from 'jszip'
import * as XLSX from 'xlsx'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readExternalWorkbook } from '../../src/main/services/readExternalWorkbook'
import { EXTERNAL_FILE_LIMITS } from '../../src/main/security/externalFileGuard'
let root: string
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'workbook-limit-')) })
afterEach(() => rmSync(root, { recursive: true, force: true }))
describe('工作簿解析前的限制', () => {
  it('正常工作簿仍可读取', async () => {
    const file = join(root, '正常.xlsx'), book = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['姓名', '金额'], ['甲', 100]]), '工资')
    writeFileSync(file, XLSX.write(book, { bookType: 'xlsx', type: 'buffer' }))
    expect((await readExternalWorkbook(file)).SheetNames).toEqual(['工资'])
  })
  it('超大文件在读取与解析前拒绝', async () => {
    const file = join(root, 'large.xlsx')
    writeFileSync(file, '')
    truncateSync(file, EXTERNAL_FILE_LIMITS.maxFileBytes + 1)
    await expect(async () => await readExternalWorkbook(file)).rejects.toThrow('过大')

  })
  it('解压条目大小超限在 XLSX 解析前拒绝', async () => {
    const zip = new JSZip(); zip.file('sheet1.xml', 'small')
    const data = await zip.generateAsync({ type: 'nodebuffer' })
    const central = data.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]))
    data.writeUInt32LE(EXTERNAL_FILE_LIMITS.maxArchiveEntryBytes + 1, central + 24)
    const file = join(root, 'expanded.xlsx'); writeFileSync(file, data)
    await expect(async () => await readExternalWorkbook(file)).rejects.toThrow('解压后过大')

  })
  it('条目数超限在分配条目列表前拒绝', async () => {
    const zip = new JSZip()
    for (let i = 0; i <= EXTERNAL_FILE_LIMITS.maxArchiveEntries; i++) zip.file(`entry-${i}`, '')
    const file = join(root, 'entries.xlsx'); writeFileSync(file, await zip.generateAsync({ type: 'nodebuffer' }))
    await expect(async () => await readExternalWorkbook(file)).rejects.toThrow('条目过多')

  })
  it('加密工作簿在解析前拒绝', async () => {
    const zip = new JSZip(); zip.file('sheet1.xml', 'secret')
    const data = await zip.generateAsync({ type: 'nodebuffer' })
    const central = data.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]))
    data.writeUInt16LE(data.readUInt16LE(central + 8) | 1, central + 8)
    const file = join(root, 'encrypted.xlsx'); writeFileSync(file, data)
    await expect(async () => await readExternalWorkbook(file)).rejects.toThrow('加密')
  })
  it('workbook.cjs 运行时 require 仅依赖生产 dependencies（防止打包漏包）', () => {
    const workerSrc = readFileSync(resolve('workers/workbook.cjs'), 'utf8')
    const pkg = JSON.parse(readFileSync(resolve('package.json'), 'utf8')) as { dependencies?: Record<string, string> }
    const prodDeps = new Set(Object.keys(pkg.dependencies ?? {}))
    const requiredModules = Array.from(workerSrc.matchAll(/\breq\(\s*['"]([^'"]+)['"]\s*\)/g)).map((m) => m[1])
    expect(requiredModules.length).toBeGreaterThan(0)
    for (const mod of requiredModules) {
      expect(prodDeps.has(mod), `workers/workbook.cjs 运行时依赖 "${mod}" 缺失于 package.json dependencies`).toBe(true)
    }
  })
})
