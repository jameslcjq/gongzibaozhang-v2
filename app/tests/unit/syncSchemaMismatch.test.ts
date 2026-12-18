import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { SyncChange } from '../../src/shared/sync/changeLog'

const state = vi.hoisted(() => ({ db: undefined as DatabaseSync | undefined }))
vi.mock('electron', () => ({ app: { isPackaged: true, getVersion: () => 'test', getName: () => 'test' }, dialog: {} }))
vi.mock('../../src/main/services/backup', () => ({ getBackupFolder: () => { throw new Error('本测试不得访问备份目录') } }))
vi.mock('../../src/main/config/paths', () => ({ getDataPath: (...parts: string[]) => [process.env.TEMP, 'sync-schema-unused', ...parts].join('/') }))
vi.mock('../../src/main/db/connection', () => ({
  getDatabase: async () => state.db,
  all: async (db: DatabaseSync, sql: string, params: never[] = []) => db.prepare(sql).all(...params),
  get: async (db: DatabaseSync, sql: string, params: never[] = []) => db.prepare(sql).get(...params),
  run: async (db: DatabaseSync, sql: string, params: never[] = []) => { db.prepare(sql).run(...params) },
  exec: async (db: DatabaseSync, sql: string) => { db.exec(sql) }
}))

import { applyIncomingChanges, resolveUnifiedSyncConflict } from '../../src/main/services/sync/syncEngine'
import { ensureSyncSchema } from '../../src/main/services/sync/syncSchema'

const registration = { tableName: '人事信息', hasFilePathColumns: true, keyWhitelistSplit: false }
function change(sequence: number, values: Record<string, unknown>, references?: Record<string, { tableName: string; syncUid: string }>): SyncChange {
  return { nodeId: 'synthetic-peer', sequence, tableName: registration.tableName, syncUid: `person-${sequence}`,
    operation: 'insert', baseRevision: 0, newRevision: 1, contentHash: '', changedAt: '2026-10-20',
    payload: { values, ...(references ? { references } : {}) } }
}
const receive = (changes: SyncChange[]) => applyIncomingChanges(state.db as never,
  { kind: 'incremental', changes } as never, [registration], 'synthetic-peer')

beforeEach(async () => {
  state.db = new DatabaseSync(':memory:')
  state.db.exec('CREATE TABLE 人事信息(id INTEGER PRIMARY KEY, sync_uid TEXT, amount REAL, file_path TEXT)')
  await ensureSyncSchema(state.db as never)
})
afterEach(() => state.db?.close())

it('R-GZ-20261020-SYNC-SCHEMA: 缺业务字段时整包回滚，不确认接收；补齐结构后原包可重试', async () => {
  const changes = [change(1, { amount: 100 }), change(2, { amount: 200, custom_amount: 50 })]
  await expect(receive(changes)).rejects.toThrow(/人事信息.*custom_amount/)
  expect(state.db!.prepare('SELECT * FROM 人事信息').all()).toEqual([])
  expect(state.db!.prepare('SELECT * FROM sync_received_changes').all()).toEqual([])
  expect(state.db!.prepare('SELECT * FROM sync_record_revisions').all()).toEqual([])
  state.db!.exec('ALTER TABLE 人事信息 ADD COLUMN custom_amount REAL')
  expect((await receive(changes)).applied).toBe(2)
  expect(state.db!.prepare("SELECT amount,custom_amount FROM 人事信息 WHERE sync_uid='person-2'").get())
    .toMatchObject({ amount: 200, custom_amount: 50 })
})

it('R-GZ-20261020-SYNC-SCHEMA: 缺少引用列也不能静默确认', async () => {
  await expect(receive([change(1, { amount: 100 }, { missing_parent: { tableName: '人事信息', syncUid: 'parent' } })]))
    .rejects.toThrow(/人事信息.*missing_parent/)
  expect(state.db!.prepare('SELECT * FROM sync_received_changes').all()).toEqual([])
})

it('R-GZ-20261020-SYNC-SCHEMA: 已存在的本机路径列继续排除，不跨机写入', async () => {
  expect((await receive([change(1, { amount: 100, file_path: 'other-machine-path' })])).applied).toBe(1)
  expect(state.db!.prepare('SELECT amount,file_path FROM 人事信息').get()).toMatchObject({ amount: 100, file_path: null })
})

it('R-GZ-20261020-SYNC-SCHEMA: 冲突采用对方也必须拒绝缺列，保留本机记录及待处理冲突', async () => {
  state.db!.exec(`
    CREATE TABLE sync_table_registry(table_name TEXT PRIMARY KEY, sync_class TEXT, has_file_path_columns INTEGER, key_whitelist_split INTEGER, deprecated INTEGER);
    INSERT INTO sync_table_registry VALUES('人事信息','sync',1,0,0);
    INSERT INTO sync_nodes(node_id,role,created_at,updated_at) VALUES('local','self','2026-10-20','2026-10-20');
    INSERT INTO 人事信息(sync_uid,amount) VALUES('person-1',80);
    INSERT INTO sync_record_revisions(table_name,sync_uid,revision,content_hash,deleted,updated_at)
      VALUES('人事信息','person-1',2,'',0,'2026-10-20');
  `)
  const incoming = { ...change(1, { amount: 200, custom_amount: 50 }), operation: 'update' as const, baseRevision: 1, newRevision: 2 }
  expect((await receive([incoming])).conflicts).toBe(1)
  const conflict = state.db!.prepare("SELECT id FROM sync_conflicts WHERE status='open'").get()!
  await expect(resolveUnifiedSyncConflict(state.db as never, Number(conflict.id), 'take-peer')).rejects.toThrow(/人事信息.*custom_amount/)
  expect(state.db!.prepare("SELECT amount FROM 人事信息 WHERE sync_uid='person-1'").get()).toMatchObject({ amount: 80 })
  expect(state.db!.prepare('SELECT status FROM sync_conflicts WHERE id=?').get(conflict.id)).toMatchObject({ status: 'open' })
})
