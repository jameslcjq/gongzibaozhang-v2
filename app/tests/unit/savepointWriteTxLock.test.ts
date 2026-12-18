import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: {
    getName: () => 'gongzi-reimbursement-electron',
    getPath: () => tmpdir(),
    isPackaged: false
  }
}))

import { run } from '../../src/main/db/connection'

describe('connection write-transaction serialization across SAVEPOINT rollback', () => {
  it('keeps the write-tx lock held after ROLLBACK TO SAVEPOINT until outer COMMIT', async () => {
    const raw = new DatabaseSync(':memory:')
    const db = {
      open: true,
      prepare: (sql: string) => {
        const stmt = raw.prepare(sql)
        return {
          run: (params?: unknown[]) => stmt.run(...((params ?? []) as never[])),
          all: (params?: unknown[]) => stmt.all(...((params ?? []) as never[])),
          get: (params?: unknown[]) => stmt.get(...((params ?? []) as never[]))
        }
      }
    } as unknown as Parameters<typeof run>[0]
    await run(db, 'CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT)')

    const events: string[] = []
    await run(db, 'BEGIN TRANSACTION')
    events.push('tx1:begin')
    await run(db, 'SAVEPOINT sp_test')
    await run(db, 'INSERT INTO items (name) VALUES (?)', ['rolled-back'])
    await run(db, 'ROLLBACK TO SAVEPOINT sp_test')
    await run(db, 'RELEASE SAVEPOINT sp_test')
    events.push('tx1:after-savepoint-rollback')

    let tx2Started = false
    const tx2 = (async () => {
      await run(db, 'BEGIN TRANSACTION')
      tx2Started = true
      events.push('tx2:begin')
      await run(db, 'INSERT INTO items (name) VALUES (?)', ['from-tx2'])
      await run(db, 'COMMIT')
      events.push('tx2:commit')
    })()

    // Yield microtasks/macrotask: tx2 must NOT enter BEGIN while tx1 is still open
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(tx2Started).toBe(false)

    await run(db, 'INSERT INTO items (name) VALUES (?)', ['from-tx1'])
    await run(db, 'COMMIT')
    events.push('tx1:commit')

    await tx2
    expect(tx2Started).toBe(true)
    expect(events).toEqual([
      'tx1:begin',
      'tx1:after-savepoint-rollback',
      'tx1:commit',
      'tx2:begin',
      'tx2:commit'
    ])
  })
})
