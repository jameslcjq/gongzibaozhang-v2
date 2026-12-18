import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
const state = vi.hoisted(() => ({ db: undefined as DatabaseSync | undefined }))
vi.mock('electron', () => ({ app: { isPackaged: true, getVersion: () => 'test', getPath: () => '/tmp', getName: () => 'test' }, dialog: {} }))
vi.mock('../../src/main/db/connection', () => ({
  getDatabase: async () => state.db,
  all: async (_: unknown, sql: string, params: any[] = []) => state.db!.prepare(sql).all(...params),
  get: async (_: unknown, sql: string, params: any[] = []) => state.db!.prepare(sql).get(...params),
  run: async (_: unknown, sql: string, params: any[] = []) => { state.db!.prepare(sql).run(...params) },
  exec: async (_: unknown, sql: string) => { state.db!.exec(sql) }
}))
import { applyIncomingChanges } from '../../src/main/services/sync/syncEngine'
import { ensureSyncSchema } from '../../src/main/services/sync/syncSchema'
import type { SyncChange } from '../../src/shared/sync/changeLog'
const registrations = ['history_salary_periods', 'history_salary_records'].map(tableName => ({ tableName, hasFilePathColumns: false, keyWhitelistSplit: false }))
function parent(uid: string, baseRevision = 1): SyncChange {
  return { nodeId: 'peer', sequence: 1, tableName: 'history_salary_periods', syncUid: uid, operation: 'update', baseRevision, newRevision: baseRevision + 1, contentHash: '',
    payload: { values: { unit_key: 'fictional', year: 2026, month: 8, snapshot_source: 'local', sealed: 1 } } }
}
beforeEach(async () => {
  state.db = new DatabaseSync(':memory:')
  await ensureSyncSchema(state.db as never)
  state.db.exec(`CREATE TABLE history_salary_periods(id INTEGER PRIMARY KEY, sync_uid TEXT UNIQUE, unit_key TEXT, year INTEGER, month INTEGER, snapshot_source TEXT, sealed INTEGER, UNIQUE(unit_key,year,month));
    CREATE TABLE history_salary_records(id INTEGER PRIMARY KEY, sync_uid TEXT UNIQUE, period_id INTEGER REFERENCES history_salary_periods(id), amount REAL);
    INSERT INTO history_salary_periods VALUES(1,'local-month','fictional',2026,8,'local',1);
    INSERT INTO history_salary_records VALUES(1,'local-person',1,100);
    INSERT INTO sync_record_revisions(table_name,sync_uid,revision) VALUES('history_salary_periods','local-month',3);`)
})
afterEach(() => state.db?.close())
it.each(['same-key', 'concurrent'])('R-GZ-20261013-16/17 %s 整月拒绝且原明细不混入对端人员', async kind => {
  const change = parent(kind === 'same-key' ? 'peer-month' : 'local-month', kind === 'same-key' ? 0 : 1)
  const child: SyncChange = { nodeId: 'peer', sequence: 2, tableName: 'history_salary_records', syncUid: 'peer-person', operation: 'insert', baseRevision: 0, newRevision: 1, contentHash: '',
    payload: { values: { amount: 200 }, references: { period_id: { tableName: 'history_salary_periods', syncUid: change.syncUid } } } }
  await expect(applyIncomingChanges(state.db as never, { kind: 'incremental', changes: [change, child] } as never, registrations, 'peer')).rejects.toThrow('整月')
  expect(state.db!.prepare('SELECT sync_uid,amount FROM history_salary_records').all()).toEqual([{ sync_uid: 'local-person', amount: 100 }])
  expect(state.db!.prepare('SELECT COUNT(*) n FROM sync_received_changes').get()!.n).toBe(0)
})
it('R-GZ-20261013-17 正常同一期间基于已同步版本的更新仍通过', async () => {
  const result = await applyIncomingChanges(state.db as never, { kind: 'incremental', changes: [parent('local-month', 3)] } as never, registrations, 'peer')
  expect(result.applied).toBe(1)
})
it('R-GZ-20261013-17 版本一致也不允许一体化覆盖本地封存月', async () => {
  const change = parent('local-month', 3)
  change.payload = { values: { unit_key: 'fictional', year: 2026, month: 8, snapshot_source: 'integrated', sealed: 1 } }
  await expect(applyIncomingChanges(state.db as never, { kind: 'incremental', changes: [change] } as never, registrations, 'peer')).rejects.toThrow('整月')
  expect(state.db!.prepare('SELECT snapshot_source FROM history_salary_periods').get()!.snapshot_source).toBe('local')
})
