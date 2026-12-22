import { describe, expect, it } from 'vitest'
import { selectSqliteCacheKiB } from '../../src/main/db/sqliteCachePolicy'
const MiB = 1024 * 1024
describe('bounded desktop SQLite page cache', () => {
  it('keeps baseline for small databases and lower-memory machines', () => {
    expect(selectSqliteCacheKiB(47 * MiB, 32 * 1024 * MiB)).toBe(8000)
    expect(selectSqliteCacheKiB(60 * MiB, 4096 * MiB)).toBe(8000)
    expect(selectSqliteCacheKiB(NaN, 8192 * MiB)).toBe(8000)
  })
  it('uses measured larger cache only with a sufficient database and RAM', () => {
    expect(selectSqliteCacheKiB(48 * MiB, 8192 * MiB)).toBe(65536)
    expect(selectSqliteCacheKiB(4 * 1024 * MiB, 64 * 1024 * MiB)).toBe(65536)
  })
})
