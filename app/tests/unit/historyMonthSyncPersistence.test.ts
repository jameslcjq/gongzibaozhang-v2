import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
vi.mock('electron', () => ({ app: { isPackaged: true, getName: () => 'test', getVersion: () => 'test', getPath: () => '/tmp' }, dialog: {} }))
vi.mock('../../src/main/db/connection', () => ({
  all: async (db: DatabaseSync, sql: string, params: any[] = []) => db.prepare(sql).all(...params),
  get: async (db: DatabaseSync, sql: string, params: any[] = []) => db.prepare(sql).get(...params),
  run: async (db: DatabaseSync, sql: string, params: any[] = []) => { db.prepare(sql).run(...params) },
  exec: async (db: DatabaseSync, sql: string) => { db.exec(sql) }
}))
import { ensureSyncSchema } from '../../src/main/services/sync/syncSchema'
import { ensureHistorySalarySchema } from '../../src/main/db/historySalarySchema'
import { seedHistoryMonths, prepareHistoryMonthChanges, historyBaselineStates, adoptHistoryBaselineStates } from '../../src/main/services/sync/historyMonthSync'
import { applyIncomingChanges, resolveUnifiedSyncConflict, listUnifiedSyncConflicts } from '../../src/main/services/sync/syncEngine'
import type { SyncChange } from '../../src/shared/sync/changeLog'
const reg = ['history_salary_periods', 'history_salary_records'].map(tableName => ({ tableName, hasFilePathColumns: false, keyWhitelistSplit: false }))
let a: DatabaseSync, b: DatabaseSync
async function open(node: string) {
  const db = new DatabaseSync(':memory:'); db.exec('PRAGMA foreign_keys=ON')
  await ensureSyncSchema(db as never); await ensureHistorySalarySchema(db as never)
  db.exec('ALTER TABLE history_salary_periods ADD COLUMN sync_uid TEXT; CREATE UNIQUE INDEX period_uid ON history_salary_periods(sync_uid)')
  db.exec('ALTER TABLE history_salary_records ADD COLUMN sync_uid TEXT; CREATE UNIQUE INDEX record_uid ON history_salary_records(sync_uid)')
  db.prepare("INSERT INTO sync_nodes(node_id,role) VALUES(?,'self')").run(node)
  return db
}
function put(db: DatabaseSync, uid: string, amount: number, source = 'local', month = 8) {
  const existing = db.prepare('SELECT id FROM history_salary_periods WHERE month=?').get(month)
  if (existing) db.prepare('DELETE FROM history_salary_periods WHERE id=?').run(existing.id)
  const result = db.prepare(`INSERT INTO history_salary_periods(unit_key,year,month,row_count,salary_categories,snapshot_source,sealed,sync_uid) VALUES('school',2026,?,1,'[]',?,1,?)`).run(month, source, uid)
  db.prepare(`INSERT INTO history_salary_records(period_id,salary_type_id,salary_category,batch_id,batch_name,name,id_card,row_index,values_json,sync_uid) VALUES(?,'active','在职','1','工资','测试甲','TEST-ID',1,?,?)`).run(result.lastInsertRowid, JSON.stringify({ 姓名: '测试甲', 实发合计: amount }), uid + '-person')
}
async function outgoing(db: DatabaseSync) {
  db.exec('BEGIN')
  try { await prepareHistoryMonthChanges(db as never); db.exec('COMMIT') } catch (e) { db.exec('ROLLBACK'); throw e }
  return db.prepare('SELECT payload_json FROM sync_change_log WHERE voided=0 AND payload_json IS NOT NULL ORDER BY sequence').all().map(r => JSON.parse(String(r.payload_json)) as SyncChange)
}
const receive = (db: DatabaseSync, changes: SyncChange[]) => applyIncomingChanges(db as never, { kind: 'incremental', changes } as never, reg, changes[0]?.nodeId ?? 'peer')
function amount(db: DatabaseSync, month = 8) { return db.prepare('SELECT values_json FROM history_salary_records r JOIN history_salary_periods p ON r.period_id=p.id WHERE month=?').all(month).map(r => JSON.parse(String(r.values_json)).实发合计) }
beforeEach(async () => { a = await open('A'); b = await open('B'); await seedHistoryMonths(a as never); await seedHistoryMonths(b as never) })
afterEach(() => { a?.close(); b?.close() })

it('13-16 相同内容不同身份自动统一；重传不重复，不不断生成回包', async () => {
  put(a, 'a-month', 100); put(b, 'b-month', 100)
  const aa = await outgoing(a), bb = await outgoing(b)
  await receive(a, bb); await receive(b, aa)
  await receive(b, await outgoing(a)); await receive(a, await outgoing(b))
  expect(amount(a)).toEqual([100]); expect(amount(b)).toEqual([100])
  expect(a.prepare('SELECT sync_uid FROM history_salary_periods').get()).toEqual(b.prepare('SELECT sync_uid FROM history_salary_periods').get())
  const count = (await outgoing(a)).length
  await receive(a, await outgoing(b)); expect((await outgoing(a)).length).toBe(count)
})
it('R-GZ-20261017-11 同父 UID 的同内容重导统一明细身份，确认后不再反复回传整月', async () => {
  put(a, 'shared-month', 100, 'integrated'); put(b, 'shared-month', 100, 'integrated')
  await seedHistoryMonths(a as never); await seedHistoryMonths(b as never)
  a.exec("INSERT INTO sync_nodes(node_id,role) VALUES('B','peer')")
  b.exec("INSERT INTO sync_nodes(node_id,role) VALUES('A','peer')")

  // 重导保留期间，删除后重建明细；仅身份变化，业务内容及整月因果版本没有变化。
  const original = a.prepare('SELECT * FROM history_salary_records').get()!
  a.exec('DELETE FROM history_salary_records')
  a.prepare(`INSERT INTO history_salary_records(period_id,salary_type_id,salary_category,batch_id,batch_name,name,id_card,row_index,values_json,sync_uid)
    VALUES(?,?,?,?,?,?,?,?,?,?)`).run(original.period_id, original.salary_type_id, original.salary_category,
      original.batch_id, original.batch_name, original.name, original.id_card, original.row_index, original.values_json, 'a-reimported-person')
  for (const [sequence, operation, syncUid] of [[1, 'delete', 'shared-month-person'], [2, 'insert', 'a-reimported-person']] as const) {
    a.prepare(`INSERT INTO sync_change_log(node_id,sequence,table_name,sync_uid,operation,base_revision,new_revision,content_hash,changed_at)
      VALUES('A',?,'history_salary_records',?,?,0,1,'','2026-08-31')`).run(sequence, syncUid, operation)
  }
  a.exec("UPDATE sync_nodes SET last_sequence=2 WHERE node_id='A'")

  async function exchange(from: DatabaseSync, to: DatabaseSync, fromNode: string, toNode: string) {
    const changes = await outgoing(from)
    await receive(to, changes)
    const sequence = Number(from.prepare('SELECT last_sequence FROM sync_nodes WHERE node_id=?').get(fromNode)!.last_sequence)
    from.prepare(`INSERT INTO sync_peer_cursors(peer_node_id,source_node_id,cursor) VALUES(?,?,?)
      ON CONFLICT(peer_node_id,source_node_id) DO UPDATE SET cursor=excluded.cursor`).run(toNode, fromNode, sequence)
    from.prepare('UPDATE sync_change_log SET payload_json=NULL WHERE node_id=? AND sequence<=?').run(fromNode, sequence)
    return changes.length
  }
  expect(await exchange(a, b, 'A', 'B')).toBe(1)
  await exchange(b, a, 'B', 'A')
  expect(a.prepare('SELECT sync_uid FROM history_salary_records').all())
    .toEqual(b.prepare('SELECT sync_uid FROM history_salary_records').all())
  expect(amount(a)).toEqual([100]); expect(amount(b)).toEqual([100])
  expect(await exchange(a, b, 'A', 'B')).toBe(0)
  expect(await exchange(b, a, 'B', 'A')).toBe(0)
})
it('13-16 本地封存优先于不同内容回补，两端一致且保留被替换整月', async () => {
  put(a, 'local', 100); put(b, 'integrated', 200, 'integrated')
  const aa = await outgoing(a), bb = await outgoing(b)
  await receive(a, bb); await receive(b, aa)
  await receive(b, await outgoing(a)); await receive(a, await outgoing(b))
  expect(amount(a)).toEqual([100]); expect(amount(b)).toEqual([100])
  expect(b.prepare("SELECT COUNT(*) n FROM sync_conflicts WHERE status='auto-month'").get()!.n).toBeGreaterThan(0)
})
it.each(['keep-local', 'take-peer'] as const)('13-17 两端本地封存差异 %s 后整月收敛，不动其他月份，旧包不反悔', async decision => {
  put(a, 'a-month', 100); put(b, 'b-month', 200); put(b, 'other-month', 900, 'local', 9)
  const aa = await outgoing(a), bb = await outgoing(b)
  await receive(a, bb); await receive(b, aa)
  const conflict = (await listUnifiedSyncConflicts(a as never))[0]
  expect(conflict.historyMonth?.localActualPay).toBe('100.00')
  expect(conflict.historyMonth?.peerActualPay).toBe('200.00')
  expect(conflict.historyMonth?.differences.some(d => d.field === '实发合计' && d.local === '100' && d.peer === '200')).toBe(true)
  await resolveUnifiedSyncConflict(a as never, conflict.id, decision)
  await receive(b, await outgoing(a)); await receive(a, await outgoing(b))
  const expected = decision === 'keep-local' ? 100 : 200
  expect(amount(a)).toEqual([expected]); expect(amount(b)).toEqual([expected]); expect(amount(b, 9)).toEqual([900])
  await receive(a, bb); await receive(b, aa)
  expect(amount(a)).toEqual([expected]); expect(amount(b)).toEqual([expected])
})
it('13-17 核对后本机又变化时拒绝旧选择，刷新后可选', async () => {
  put(a, 'a-month', 100); put(b, 'b-month', 200)
  await receive(a, await outgoing(b)); const conflict = (await listUnifiedSyncConflicts(a as never))[0]
  put(a, 'new-local', 300)
  await expect(resolveUnifiedSyncConflict(a as never, conflict.id, 'take-peer')).rejects.toThrow('已变化')
  expect(amount(a)).toEqual([300])
  await listUnifiedSyncConflicts(a as never)
  await resolveUnifiedSyncConflict(a as never, conflict.id, 'take-peer')
  expect(amount(a)).toEqual([200])
})
it('整月保存中途失败整包回滚，重试完成，不确认半份', async () => {
  put(a, 'a-month', 100); const changes = await outgoing(a)
  b.exec("CREATE TRIGGER fail_history BEFORE INSERT ON history_salary_records BEGIN SELECT RAISE(ABORT,'模拟明细失败'); END")
  await expect(receive(b, changes)).rejects.toThrow('模拟明细失败')
  expect(b.prepare('SELECT COUNT(*) n FROM history_salary_periods').get()!.n).toBe(0)
  expect(b.prepare('SELECT COUNT(*) n FROM sync_received_changes').get()!.n).toBe(0)
  b.exec('DROP TRIGGER fail_history'); await receive(b, changes); expect(amount(b)).toEqual([100])
})
it('有因果关系的更新和删除正常传播，删除后旧包不能复活', async () => {
  put(a, 'a-month', 100); const original = await outgoing(a); await receive(b, original)
  put(b, 'updated-month', 200); await receive(a, await outgoing(b)); expect(amount(a)).toEqual([200])
  a.exec('DELETE FROM history_salary_periods'); await receive(b, await outgoing(a)); expect(amount(b)).toEqual([])
  await receive(b, original); expect(amount(b)).toEqual([])
})
it('首次基线保留整月因果状态，后续两端更新不误判新建月份', async () => {
  put(a, 'a-month', 100); await outgoing(a)
  const states = await historyBaselineStates(a as never)
  put(b, 'a-month', 100); await adoptHistoryBaselineStates(b as never, states)
  put(b, 'b-month', 300); const result = await receive(a, await outgoing(b))
  expect(result.conflicts).toBe(0); expect(amount(a)).toEqual([300])
})
it('已经导出的旧版本冻结不变，后改的完整月份另发；确认后的载荷清理不制造新包', async () => {
  put(a, 'a-month', 100); const original = await outgoing(a)
  put(a, 'a-month', 200); const next = await outgoing(a)
  expect(next[0]).toEqual(original[0]); expect(next).toHaveLength(2)
  await receive(b, next); expect(amount(b)).toEqual([200])
  a.exec("INSERT INTO sync_nodes(node_id,role) VALUES('B','peer')")
  a.prepare('INSERT INTO sync_peer_cursors(peer_node_id,source_node_id,cursor) VALUES(?,?,?)').run('B', 'A', next[1].sequence)
  a.exec('UPDATE sync_change_log SET payload_json=NULL')
  expect(await outgoing(a)).toEqual([])
})
it('双端各自选择不同版本仍再次冲突，不按包到达时间覆盖', async () => {
  put(a, 'a-month', 100); put(b, 'b-month', 200)
  const aa = await outgoing(a), bb = await outgoing(b)
  await receive(a, bb); await receive(b, aa)
  const ca = (await listUnifiedSyncConflicts(a as never))[0], cb = (await listUnifiedSyncConflicts(b as never))[0]
  await resolveUnifiedSyncConflict(a as never, ca.id, 'keep-local'); await resolveUnifiedSyncConflict(b as never, cb.id, 'keep-local')
  await receive(a, await outgoing(b)); await receive(b, await outgoing(a))
  expect(amount(a)).toEqual([100]); expect(amount(b)).toEqual([200])
  expect(await listUnifiedSyncConflicts(a as never)).toHaveLength(1)
  expect(await listUnifiedSyncConflicts(b as never)).toHaveLength(1)
})
it('人工采用对端时失败保留原月和未处理冲突，重试只产生一次选择结果', async () => {
  put(a, 'a-month', 100); put(b, 'b-month', 200)
  await receive(a, await outgoing(b)); const conflict = (await listUnifiedSyncConflicts(a as never))[0]
  const before = a.prepare('SELECT COUNT(*) n FROM sync_change_log').get()!.n
  a.exec("CREATE TRIGGER reject_choice BEFORE INSERT ON history_salary_records BEGIN SELECT RAISE(ABORT,'模拟选择保存失败'); END")
  await expect(resolveUnifiedSyncConflict(a as never, conflict.id, 'take-peer')).rejects.toThrow('模拟选择保存失败')
  expect(amount(a)).toEqual([100]); expect(a.prepare('SELECT COUNT(*) n FROM sync_change_log').get()!.n).toBe(before)
  expect(await listUnifiedSyncConflicts(a as never)).toHaveLength(1)
  a.exec('DROP TRIGGER reject_choice')
  await resolveUnifiedSyncConflict(a as never, conflict.id, 'take-peer')
  expect(amount(a)).toEqual([200]); expect(await listUnifiedSyncConflicts(a as never)).toHaveLength(0)
  await expect(resolveUnifiedSyncConflict(a as never, conflict.id, 'take-peer')).rejects.toThrow('已经处理')
})
