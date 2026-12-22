import { createHash } from 'node:crypto'
import { closeSync, fstatSync, openSync, readSync, statSync, type Stats } from 'node:fs'
import { open, stat } from 'node:fs/promises'

const CHUNK_BYTES = 256 * 1024

function ensureUnchanged(path: string, before: Stats, after: Stats, current: Stats, bytes: number): void {
  const same = (a: Stats, b: Stats) =>
    a.dev === b.dev && a.ino === b.ino && a.size === b.size &&
    a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs
  if (bytes !== before.size || !same(before, after) || !same(before, current)) {
    throw new Error('读取期间来源文件已变化，请重新选择并核对：' + path)
  }
}

/** Outside write transactions: bounded asynchronous reads, without buffering the entire workbook. */
export async function hashPayrollSourceAsync(path: string): Promise<string> {
  const file = await open(path, 'r')
  try {
    const before = await file.stat()
    if (!before.isFile()) throw new Error('来源不是普通文件：' + path)
    const hash = createHash('sha256')
    const buffer = Buffer.allocUnsafe(CHUNK_BYTES)
    let bytes = 0
    for (;;) {
      const { bytesRead } = await file.read(buffer, 0, buffer.length, null)
      if (!bytesRead) break
      bytes += bytesRead
      hash.update(buffer.subarray(0, bytesRead))
    }
    ensureUnchanged(path, before, await file.stat(), await stat(path), bytes)
    return hash.digest('hex')
  } finally {
    await file.close()
  }
}

/** Final savepoint checks must not add asynchronous yields inside the existing write transaction. */
export function hashPayrollSourceSync(path: string): string {
  const fd = openSync(path, 'r')
  try {
    const before = fstatSync(fd)
    if (!before.isFile()) throw new Error('来源不是普通文件：' + path)
    const hash = createHash('sha256')
    const buffer = Buffer.allocUnsafe(CHUNK_BYTES)
    let bytes = 0
    for (;;) {
      const count = readSync(fd, buffer, 0, buffer.length, null)
      if (!count) break
      bytes += count
      hash.update(buffer.subarray(0, count))
    }
    ensureUnchanged(path, before, fstatSync(fd), statSync(path), bytes)
    return hash.digest('hex')
  } finally {
    closeSync(fd)
  }
}
