import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mutation = vi.hoisted(() => ({ path: '', data: undefined as Uint8Array | undefined }))
vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    open: async (path: string, flags: string) => {
      const file = await actual.open(path, flags)
      const read = file.read.bind(file)
      if (path === mutation.path) {
        // Change the real file after the first read, not before the hash starts.
        file.read = (async (...args: Parameters<typeof read>) => {
          const result = await read(...args)
          if (mutation.data) {
            const data = mutation.data
            mutation.data = undefined
            await actual.writeFile(path, data)
          }
          return result
        }) as typeof file.read
      }
      return file
    }
  }
})

import { hashPayrollSourceAsync, hashPayrollSourceSync } from '../../src/main/services/monthly-payroll/payrollSourceHash'

let dir: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'payroll-file-hash-')); mutation.path = ''; mutation.data = undefined })
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('bounded payroll source hashes', () => {
  it.each([0, 1, 256 * 1024, 256 * 1024 + 13, 3 * 1024 * 1024 + 5])('preserves byte-exact SHA-256 for %i bytes', async size => {
    const path = join(dir, 'fixture.bin')
    const bytes = Buffer.alloc(size)
    for (let i = 0; i < bytes.length; i++) bytes[i] = i % 251
    writeFileSync(path, bytes)
    const expected = createHash('sha256').update(bytes).digest('hex')
    expect(hashPayrollSourceSync(path)).toBe(expected)
    expect(await hashPayrollSourceAsync(path)).toBe(expected)
  })
  it('rejects a source changed during asynchronous hashing', async () => {
    const path = join(dir, 'mutable.bin')
    writeFileSync(path, Buffer.alloc(1024 * 1024, 1))
    mutation.path = path
    mutation.data = Buffer.alloc(1024 * 1024, 2)
    await expect(hashPayrollSourceAsync(path)).rejects.toThrow('来源文件已变化')
    expect(await hashPayrollSourceAsync(path)).toBe(hashPayrollSourceSync(path))
  })
  it('rejects missing and non-file paths', async () => {
    expect(() => hashPayrollSourceSync(dir)).toThrow()
    await expect(hashPayrollSourceAsync(dir)).rejects.toThrow()
    await expect(hashPayrollSourceAsync(join(dir, 'missing'))).rejects.toThrow()
  })
})
