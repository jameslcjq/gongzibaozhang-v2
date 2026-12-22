import { describe, expect, it, vi } from 'vitest'
import { clearStatementCache, prepareCached } from '../../src/main/db/statementCache'
import type { DatabaseConnection } from '../../src/main/db/connection'

function connection() {
  const prepare = vi.fn((sql: string) => ({ sql }))
  return { db: { prepare } as unknown as DatabaseConnection, prepare }
}
describe('connection-scoped SQL Statement LRU', () => {
  it('same SQL reuses its own connection statement; clear/restore does not reuse old handles', () => {
    const a = connection(), b = connection()
    const one = prepareCached(a.db, 'SELECT * FROM t WHERE id=?')
    expect(prepareCached(a.db, 'SELECT * FROM t WHERE id=?')).toBe(one)
    expect(prepareCached(b.db, 'SELECT * FROM t WHERE id=?')).not.toBe(one)
    clearStatementCache(a.db)
    expect(prepareCached(a.db, 'SELECT * FROM t WHERE id=?')).not.toBe(one)
    expect(a.prepare).toHaveBeenCalledTimes(2)
  })
  it('bounded at 128 and moves last-used SQL to the end', () => {
    const { db, prepare } = connection()
    const first = prepareCached(db, 'SELECT 0')
    for (let i = 1; i < 128; i++) prepareCached(db, 'SELECT ' + i)
    expect(prepareCached(db, 'SELECT 0')).toBe(first)
    prepareCached(db, 'SELECT 128')
    expect(prepareCached(db, 'SELECT 0')).toBe(first)
    expect(prepare).toHaveBeenCalledTimes(129)
    prepareCached(db, 'SELECT 1')
    expect(prepare).toHaveBeenCalledTimes(130)
  })
  it('transaction control not cached; schema and PRAGMA clear old statements', () => {
    const { db, prepare } = connection()
    const first = prepareCached(db, 'SELECT * FROM t')
    expect(prepareCached(db, 'BEGIN')).not.toBe(prepareCached(db, 'BEGIN'))
    expect(prepareCached(db, 'SELECT * FROM t')).toBe(first)
    prepareCached(db, 'ALTER TABLE t ADD COLUMN x')
    const next = prepareCached(db, 'SELECT * FROM t')
    expect(next).not.toBe(first)
    prepareCached(db, 'PRAGMA table_info(t)')
    expect(prepareCached(db, 'SELECT * FROM t')).not.toBe(next)
    expect(prepare).toHaveBeenCalledTimes(7)
  })
})
