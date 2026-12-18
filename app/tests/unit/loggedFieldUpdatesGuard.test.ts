import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
const state = vi.hoisted(() => ({ db: null as any }))
vi.mock('../../src/main/db/connection', () => ({
  getDatabase: async () => state.db,
  get: async (_db: unknown, sql: string, params: any[] = []) => state.db.prepare(sql).get(...params),
  all: async (_db: unknown, sql: string, params: any[] = []) => state.db.prepare(sql).all(...params),
  run: async (_db: unknown, sql: string, params: any[] = []) => state.db.prepare(sql).run(...params),
  runWithLastId: async (_db: unknown, sql: string, params: any[] = []) => ({ lastId: Number(state.db.prepare(sql).run(...params).lastInsertRowid) })
}))
vi.mock('../../src/main/db/schema', () => ({ quoteIdentifier: (s: string) => `"${s}"` }))
vi.mock('../../src/main/services/worksheetTable', () => ({ getWorksheetByName: (name: string) => ({ name }), tableNameOf: (s: any) => `"${s.name}"` }))
vi.mock('../../src/main/services/monthly-payroll/invalidateWorksheetPayrollRuns', () => ({ invalidateWorksheetPayrollRuns: async () => {} }))
import { applyLoggedUpdates, revertLatestLoggedUpdates } from '../../src/main/services/loggedFieldUpdates'
beforeEach(() => {
  state.db = new DatabaseSync(':memory:')
  state.db.exec(`CREATE TABLE "在职工资" (id INTEGER PRIMARY KEY, amount REAL, md_updated_at TEXT);
    INSERT INTO "在职工资" VALUES (1,100,NULL),(2,200,NULL);
    CREATE TABLE operation_batches (id INTEGER PRIMARY KEY, sync_uid TEXT, kind TEXT, target_type TEXT, target_name TEXT, reason TEXT, meta_json TEXT);
    CREATE TRIGGER batch_uid AFTER INSERT ON operation_batches WHEN NEW.sync_uid IS NULL BEGIN UPDATE operation_batches SET sync_uid='test-batch-'||NEW.id WHERE id=NEW.id; END;
    CREATE TABLE record_change_logs (id INTEGER PRIMARY KEY, batch_id INTEGER, table_name TEXT, worksheet_name TEXT, record_id INTEGER, action TEXT, before_values TEXT, after_values TEXT);`)
})
afterEach(() => state.db.close())
const apply = (rows: any[]) => applyLoggedUpdates({ kind: 'test', targetName: '在职工资', reason: '虚构测试', updates: rows.map(row => ({ worksheetName: '在职工资', row, after: { amount: 150 } })) })
const revert = () => revertLatestLoggedUpdates({ applyKind: 'test', revertKind: 'undo-test', reason: '虚构撤销', emptyMessage: '没有可撤销记录' })
it('R-GZ-20261013-09: different machine row ids cannot redirect an undo to another person', async () => {
  state.db.exec(`ALTER TABLE "在职工资" ADD COLUMN sync_uid TEXT;
    UPDATE "在职工资" SET sync_uid='uid-'||id`)
  await apply(state.db.prepare('SELECT * FROM "在职工资" WHERE id=1').all())
  state.db.exec(`UPDATE "在职工资" SET id=7 WHERE sync_uid='uid-1';
    UPDATE "在职工资" SET id=1,amount=150 WHERE sync_uid='uid-2'`)
  expect((await revert()).restoredRows).toBe(1)
  expect(state.db.prepare('SELECT amount FROM "在职工资" WHERE sync_uid=?').get('uid-1').amount).toBe(100)
  expect(state.db.prepare('SELECT amount FROM "在职工资" WHERE sync_uid=?').get('uid-2').amount).toBe(150)
})
it('R-GZ-20261013-09: legacy snapshots without stable identity cannot guess by integer id', async () => {
  await apply(state.db.prepare('SELECT * FROM "在职工资" WHERE id=1').all())
  await expect(revert()).rejects.toThrow('身份')
  expect(state.db.prepare('SELECT amount FROM "在职工资" WHERE id=1').get().amount).toBe(150)
})
it('R-GZ-20261013-09: synced undo identifies its source batch by UID without hiding an unrelated local batch', async () => {
  state.db.exec(`ALTER TABLE "在职工资" ADD COLUMN sync_uid TEXT;
    UPDATE "在职工资" SET sync_uid='uid-'||id;
    UPDATE "在职工资" SET amount=150 WHERE id=2;
    INSERT INTO operation_batches(id,sync_uid,kind,meta_json) VALUES
      (10,'B-apply','test','{"loggedUndoIdentityVersion":1}'),
      (20,'A-apply','test','{"loggedUndoIdentityVersion":1}');
    INSERT INTO operation_batches(id,sync_uid,kind,target_name,meta_json) VALUES
      (21,'A-revert','undo-test','10','{"sourceBatchSyncUid":"A-apply"}');
    INSERT INTO record_change_logs(batch_id,table_name,record_id,before_values,after_values) VALUES
      (10,'在职工资',2,'{"sync_uid":"uid-2","amount":200}','{"amount":150}'),
      (20,'在职工资',1,'{"sync_uid":"uid-1","amount":100}','{"amount":150}');`)
  expect(await revert()).toMatchObject({ batchId: 10, restoredRows: 1, skippedRows: 0 })
  expect(state.db.prepare('SELECT amount FROM "在职工资" ORDER BY id').all().map((r: any) => r.amount)).toEqual([100, 200])
  const saved = state.db.prepare("SELECT meta_json FROM operation_batches WHERE kind='undo-test' ORDER BY id DESC").get()
  expect(JSON.parse(saved.meta_json).sourceBatchSyncUid).toBe('B-apply')
  await expect(revert()).rejects.toThrow('没有可撤销记录')
})
it('R-GZ-20261013-09: ambiguous legacy undo cannot guess the source of an old apply batch', async () => {
  state.db.exec(`ALTER TABLE "在职工资" ADD COLUMN sync_uid TEXT;
    UPDATE "在职工资" SET sync_uid='uid-'||id;
    UPDATE "在职工资" SET amount=150 WHERE id=1;
    INSERT INTO operation_batches(id,kind) VALUES(10,'test');
    INSERT INTO operation_batches(id,kind,target_name) VALUES(20,'undo-test','999');
    INSERT INTO record_change_logs(batch_id,table_name,record_id,before_values,after_values)
      VALUES(10,'在职工资',1,'{"sync_uid":"uid-1","amount":100}','{"amount":150}');`)
  await expect(revert()).rejects.toThrow('旧撤销记录')
  expect(state.db.prepare('SELECT amount FROM "在职工资" WHERE id=1').get().amount).toBe(150)
  expect(state.db.prepare('SELECT count(*) n FROM operation_batches').get().n).toBe(2)
})
it('R-GZ-20261013-09: a new apply remains undoable when unrelated legacy undo records exist', async () => {
  state.db.exec(`ALTER TABLE "在职工资" ADD COLUMN sync_uid TEXT;
    UPDATE "在职工资" SET sync_uid='uid-'||id;
    INSERT INTO operation_batches(id,kind,target_name) VALUES(10,'undo-test','999');`)
  await apply(state.db.prepare('SELECT * FROM "在职工资" WHERE id=1').all())
  expect((await revert()).restoredRows).toBe(1)
  expect(state.db.prepare('SELECT amount FROM "在职工资" WHERE id=1').get().amount).toBe(100)
})
it('R-GZ-20261013-09: an old apply with stable row and batch identities remains undoable without ambiguous reversals', async () => {
  state.db.exec(`ALTER TABLE "在职工资" ADD COLUMN sync_uid TEXT;
    UPDATE "在职工资" SET sync_uid='uid-'||id;
    UPDATE "在职工资" SET amount=150 WHERE id=1;
    INSERT INTO operation_batches(id,kind) VALUES(10,'test');
    INSERT INTO record_change_logs(batch_id,table_name,record_id,before_values,after_values)
      VALUES(10,'在职工资',1,'{"sync_uid":"uid-1","amount":100}','{"amount":150}');`)
  expect((await revert()).restoredRows).toBe(1)
  expect(state.db.prepare('SELECT amount FROM "在职工资" WHERE id=1').get().amount).toBe(100)
})
it('R-GZ-20261014-15: stale second row rolls back the first write and both logs', async () => {
  const rows = state.db.prepare('SELECT * FROM "在职工资" ORDER BY id').all()
  state.db.exec('UPDATE "在职工资" SET amount=300 WHERE id=2')
  await expect(apply(rows)).rejects.toThrow('重新预览')
  expect(state.db.prepare('SELECT amount FROM "在职工资" ORDER BY id').all().map((r: any) => r.amount)).toEqual([100, 300])
  expect(state.db.prepare('SELECT count(*) n FROM operation_batches').get().n).toBe(0)
  expect(state.db.prepare('SELECT count(*) n FROM record_change_logs').get().n).toBe(0)
})
it('R-GZ-20261014-15: unchanged row is written and logged', async () => {
  await apply(state.db.prepare('SELECT * FROM "在职工资" WHERE id=1').all())
  expect(state.db.prepare('SELECT amount FROM "在职工资" WHERE id=1').get().amount).toBe(150)
  expect(state.db.prepare('SELECT count(*) n FROM record_change_logs').get().n).toBe(1)
})
