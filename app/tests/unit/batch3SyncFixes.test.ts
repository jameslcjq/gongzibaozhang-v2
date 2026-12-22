import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  refreshCalls: 0,
  exclusiveCalls: [] as string[],
  tempDir: ''
}))

vi.mock('electron', () => ({
  app: { isPackaged: true, getName: () => 'test', getVersion: () => '2.6.62', getPath: () => '/tmp' },
  dialog: {}
}))

vi.mock('../../src/main/db/connection', async (original) => {
  const actual = await original<typeof import('../../src/main/db/connection')>()
  return {
    ...actual,
    all: async (db: DatabaseSync, sql: string, params: unknown[] = []) => db.prepare(sql).all(...(params as never[])),
    get: async (db: DatabaseSync, sql: string, params: unknown[] = []) => db.prepare(sql).get(...(params as never[])),
    run: async (db: DatabaseSync, sql: string, params: unknown[] = []) => { db.prepare(sql).run(...(params as never[])) },
    runWithLastId: async (db: DatabaseSync, sql: string, params: unknown[] = []) => {
      const r = db.prepare(sql).run(...(params as never[]))
      return { lastId: Number(r.lastInsertRowid), changes: r.changes }
    },
    exec: async (db: DatabaseSync, sql: string) => { db.exec(sql) },
    refreshPersonnelStatusesWithoutSyncNoise: async () => {
      state.refreshCalls += 1
    }
  }
})

vi.mock('../../src/main/services/businessOperationGate', async (original) => {
  const actual = await original<typeof import('../../src/main/services/businessOperationGate')>()
  return {
    ...actual,
    withExclusiveBusinessOperation: async <T>(label: string, fn: () => Promise<T>): Promise<T> => {
      state.exclusiveCalls.push(label)
      return actual.withExclusiveBusinessOperation(label, fn)
    }
  }
})

import { ensureSyncSchema } from '../../src/main/services/sync/syncSchema'
import { ensureHistorySalarySchema } from '../../src/main/db/historySalarySchema'
import { ensureSyncCaptureTriggers } from '../../src/main/services/sync/syncCapture'
import { prepareHistoryMonthChanges, seedHistoryMonths } from '../../src/main/services/sync/historyMonthSync'
import {
  applyIncomingChanges,
  createUnifiedSyncInitialPackage,
  importUnifiedSyncInitialPackage,
  listUnifiedSyncConflicts,
  resolveUnifiedSyncConflict
} from '../../src/main/services/sync/syncEngine'
import { canonicalizeForHash, type SyncChange } from '../../src/shared/sync/changeLog'
import { sha256Hex } from '../../src/main/services/sync/syncPackageCrypto'

const baseRegs = [
  { tableName: 'app_settings', hasFilePathColumns: false, keyWhitelistSplit: true },
  { tableName: '在职工资', hasFilePathColumns: false, keyWhitelistSplit: false },
  { tableName: 'bank_account', hasFilePathColumns: false, keyWhitelistSplit: false },
  { tableName: 'history_salary_periods', hasFilePathColumns: false, keyWhitelistSplit: false },
  { tableName: 'history_salary_records', hasFilePathColumns: false, keyWhitelistSplit: false }
]

async function openNode(nodeId: string, peerId?: string): Promise<DatabaseSync> {
  const db = new DatabaseSync(':memory:')
  db.exec('PRAGMA foreign_keys = ON')
  await ensureSyncSchema(db as never)
  await ensureHistorySalarySchema(db as never)
  db.exec(`
    CREATE TABLE IF NOT EXISTS sync_table_registry (
      table_name TEXT PRIMARY KEY,
      sync_class TEXT NOT NULL,
      needs_review INTEGER NOT NULL DEFAULT 0,
      has_file_path_columns INTEGER NOT NULL DEFAULT 0,
      deprecated INTEGER NOT NULL DEFAULT 0,
      key_whitelist_split INTEGER NOT NULL DEFAULT 0,
      note TEXT,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE app_settings (
      key TEXT PRIMARY KEY,
      value TEXT,
      updated_at TEXT,
      sync_uid TEXT
    );
    CREATE UNIQUE INDEX uniq_sync_uid_app_settings ON app_settings(sync_uid) WHERE sync_uid IS NOT NULL;
    CREATE TABLE "在职工资" (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      "姓名" TEXT,
      "证件号码" TEXT,
      "业务年度" TEXT,
      "月份" TEXT,
      sync_uid TEXT
    );
    CREATE UNIQUE INDEX uniq_sync_uid_active ON "在职工资"(sync_uid) WHERE sync_uid IS NOT NULL;
    CREATE TABLE bank_account (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      payee_name TEXT,
      payee_account TEXT UNIQUE,
      sync_uid TEXT
    );
    CREATE UNIQUE INDEX uniq_sync_uid_bank ON bank_account(sync_uid) WHERE sync_uid IS NOT NULL;
    CREATE TABLE monthly_payroll_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      year INTEGER,
      month INTEGER,
      unit_full_name TEXT,
      archived_at TEXT,
      is_outdated INTEGER DEFAULT 0,
      outdated_at TEXT,
      outdated_reason TEXT,
      salary_tables_fingerprint TEXT,
      insurance_push_status TEXT,
      voucher_push_status TEXT,
      salary_push_status TEXT,
      sync_uid TEXT
    );
    ALTER TABLE history_salary_periods ADD COLUMN sync_uid TEXT;
    CREATE UNIQUE INDEX period_uid ON history_salary_periods(sync_uid);
    ALTER TABLE history_salary_records ADD COLUMN sync_uid TEXT;
    CREATE UNIQUE INDEX record_uid ON history_salary_records(sync_uid);
  `)
  for (const reg of baseRegs) {
    db.prepare(
      `INSERT INTO sync_table_registry (table_name, sync_class, has_file_path_columns, key_whitelist_split)
       VALUES (?, 'sync', ?, ?)`
    ).run(reg.tableName, reg.hasFilePathColumns ? 1 : 0, reg.keyWhitelistSplit ? 1 : 0)
  }
  db.prepare(`INSERT INTO sync_nodes (node_id, role, sync_pair_id) VALUES (?, 'self', ?)`).run(nodeId, peerId ? 'pair-1' : null)
  if (peerId) {
    db.prepare(`INSERT INTO sync_nodes (node_id, role, sync_pair_id) VALUES (?, 'peer', 'pair-1')`).run(peerId)
  }
  await ensureSyncCaptureTriggers(db as never)
  return db
}

function makeChange(partial: Omit<SyncChange, 'contentHash' | 'changedAt'>): SyncChange {
  return {
    ...partial,
    contentHash: partial.payload
      ? sha256Hex(Buffer.from(canonicalizeForHash(partial.payload), 'utf-8'))
      : '',
    changedAt: '2026-11-26T00:00:00.000Z'
  }
}

let a: DatabaseSync
let b: DatabaseSync

beforeEach(async () => {
  state.refreshCalls = 0
  state.exclusiveCalls = []
  state.tempDir = mkdtempSync(join(tmpdir(), 'batch3-sync-'))
  a = await openNode('A', 'B')
  b = await openNode('B', 'A')
})

afterEach(() => {
  a?.close()
  b?.close()
  if (state.tempDir) rmSync(state.tempDir, { recursive: true, force: true })
})

describe('R-AUDIT-20261126-25 同步落库后自动刷新人员状态', () => {
  it('增量同步落库涉及工资表后触发无噪音人员状态刷新', async () => {
    const change = makeChange({
      nodeId: 'B',
      sequence: 1,
      tableName: '在职工资',
      syncUid: 'active-uid-1',
      operation: 'insert',
      baseRevision: 0,
      newRevision: 1,
      payload: { values: { 姓名: '测试甲', 证件号码: 'TEST-001', 业务年度: '2026', 月份: '11' } }
    })
    const res = await applyIncomingChanges(a as never, { kind: 'incremental', changes: [change] }, baseRegs, 'B')
    expect(res.applied).toBe(1)
    expect(state.refreshCalls).toBe(1)
  })
})

it('同时间戳的千条冲突按游标读取，不预读正文，新插入不挤掉旧行', async () => {
  const insert = a.prepare(`INSERT INTO sync_conflicts(table_name,sync_uid,source_node_id,sequence,
    incoming_payload_json,local_payload_json,created_at) VALUES ('test',?,'B',?,'{}','{}','2026-01-01')`)
  for (let i = 0; i < 1000; i++) insert.run('synthetic-' + i, i)
  const ids: number[] = []
  let before: { createdAt: string; id: number } | undefined
  for (let page = 0; page < 20; page++) {
    const items = await listUnifiedSyncConflicts(a as never, { mode: 'summary', before })
    expect(items).toHaveLength(page === 19 ? 50 : 51)
    expect(Object.keys(items[0]).sort()).toEqual(['createdAt','id','summaryOnly','tableName'])
    ids.push(...items.slice(0, 50).map(item => item.id))
    before = { id: items[49].id, createdAt: items[49].createdAt }
    if (page === 0) insert.run('late', 1001)
  }
  expect(new Set(ids).size).toBe(1000)
  expect(ids).toEqual([...ids].sort((x, y) => y - x))
  const detail = await listUnifiedSyncConflicts(a as never, { mode: 'detail', id: ids[0] })
  expect(detail).toHaveLength(1)
  expect(detail[0]).toHaveProperty('localValues')
})

describe('R-AUDIT-20261126-26 双机独立新建同设置项冲突处理与无关表隔离', () => {
  it('同 key 内容相同且 sync_uid 不同时自动合并，不报错不造冲突', async () => {
    a.prepare(`INSERT INTO app_settings (key, value, sync_uid) VALUES ('unit_name', '测试学校', 'uid-z')`).run()
    const incoming = makeChange({
      nodeId: 'B',
      sequence: 1,
      tableName: 'app_settings',
      syncUid: 'uid-a',
      operation: 'insert',
      baseRevision: 0,
      newRevision: 1,
      payload: { values: { key: 'unit_name', value: '测试学校' } }
    })
    const res = await applyIncomingChanges(a as never, { kind: 'incremental', changes: [incoming] }, baseRegs, 'B')
    expect(res.conflicts).toBe(0)
    const row = a.prepare(`SELECT value, sync_uid FROM app_settings WHERE key = 'unit_name'`).get() as { value: string; sync_uid: string }
    expect(row.value).toBe('测试学校')
    expect(row.sync_uid).toBe('uid-a')
  })

  it('同 key 内容不同时转入人工冲突选择，不阻断同包其他业务表继续同步', async () => {
    a.prepare(`INSERT INTO app_settings (key, value, sync_uid) VALUES ('unit_name', '本机校名', 'uid-local')`).run()
    const settingChange = makeChange({
      nodeId: 'B',
      sequence: 1,
      tableName: 'app_settings',
      syncUid: 'uid-peer',
      operation: 'insert',
      baseRevision: 0,
      newRevision: 1,
      payload: { values: { key: 'unit_name', value: '对端校名' } }
    })
    const salaryChange = makeChange({
      nodeId: 'B',
      sequence: 2,
      tableName: '在职工资',
      syncUid: 'salary-uid-1',
      operation: 'insert',
      baseRevision: 0,
      newRevision: 1,
      payload: { values: { 姓名: '正常同步甲', 证件号码: 'TEST-901', 业务年度: '2026', 月份: '11' } }
    })
    const res = await applyIncomingChanges(
      a as never,
      { kind: 'incremental', changes: [settingChange, salaryChange] },
      baseRegs,
      'B'
    )
    expect(res.conflicts).toBe(1)
    expect(res.applied).toBe(1)
    expect(a.prepare(`SELECT COUNT(*) n FROM "在职工资"`).get()!.n).toBe(1)
    const conflicts = await listUnifiedSyncConflicts(a as never)
    expect(conflicts).toHaveLength(1)
    expect(conflicts[0].localValues.value).toBe('本机校名')
    expect(conflicts[0].incomingValues.value).toBe('对端校名')
    await resolveUnifiedSyncConflict(a as never, conflicts[0].id, 'take-peer')
    const after = a.prepare(`SELECT value, sync_uid FROM app_settings WHERE key = 'unit_name'`).get() as { value: string; sync_uid: string }
    expect(after.value).toBe('对端校名')
    expect(after.sync_uid).toBe('uid-peer')
  })

  it('非设置类资金/账户唯一键撞车仍整包回滚，防重复记账护栏不放宽', async () => {
    a.prepare(`INSERT INTO bank_account (payee_name, payee_account, sync_uid) VALUES ('甲', '62220001', 'bank-local')`).run()
    const dupBank = makeChange({
      nodeId: 'B',
      sequence: 1,
      tableName: 'bank_account',
      syncUid: 'bank-peer',
      operation: 'insert',
      baseRevision: 0,
      newRevision: 1,
      payload: { values: { payee_name: '乙', payee_account: '62220001' } }
    })
    const salaryChange = makeChange({
      nodeId: 'B',
      sequence: 2,
      tableName: '在职工资',
      syncUid: 'salary-uid-2',
      operation: 'insert',
      baseRevision: 0,
      newRevision: 1,
      payload: { values: { 姓名: '应回滚', 证件号码: 'TEST-902', 业务年度: '2026', 月份: '11' } }
    })
    await expect(
      applyIncomingChanges(a as never, { kind: 'incremental', changes: [dupBank, salaryChange] }, baseRegs, 'B')
    ).rejects.toThrow(/bank_account|唯一键|重复/)
    expect(a.prepare(`SELECT COUNT(*) n FROM "在职工资"`).get()!.n).toBe(0)
  })
})

describe('R-AUDIT-20261126-27 历史工资冲突解决后不产生虚假冲突', () => {
  function putHistory(db: DatabaseSync, uid: string, amount: number) {
    const existing = db.prepare('SELECT id FROM history_salary_periods WHERE month = 8').get() as { id: number } | undefined
    if (existing) db.prepare('DELETE FROM history_salary_periods WHERE id = ?').run(existing.id)
    const r = db.prepare(
      `INSERT INTO history_salary_periods (unit_key, year, month, row_count, salary_categories, snapshot_source, sealed, sync_uid)
       VALUES ('school', 2026, 8, 1, '[]', 'local', 1, ?)`
    ).run(uid)
    db.prepare(
      `INSERT INTO history_salary_records (period_id, salary_type_id, salary_category, batch_id, batch_name, name, id_card, row_index, values_json, sync_uid)
       VALUES (?, 'active', '在职', '1', '工资', '测试甲', 'TEST-ID', 1, ?, ?)`
    ).run(r.lastInsertRowid, JSON.stringify({ 姓名: '测试甲', 实发合计: amount }), `${uid}-p`)
  }

  async function outgoingHistory(db: DatabaseSync) {
    db.exec('BEGIN')
    try {
      await prepareHistoryMonthChanges(db as never)
      db.exec('COMMIT')
    } catch (e) {
      db.exec('ROLLBACK')
      throw e
    }
    return db.prepare(`SELECT payload_json FROM sync_change_log WHERE voided = 0 AND payload_json IS NOT NULL ORDER BY sequence`)
      .all()
      .map((r) => JSON.parse(String(r.payload_json)) as SyncChange)
  }

  it('A 解决冲突前存在未确认旧整月日志，解决后再同步给 B 时不报虚假冲突', async () => {
    await seedHistoryMonths(a as never)
    await seedHistoryMonths(b as never)
    putHistory(a, 'a-m', 100)
    putHistory(b, 'b-m', 200)
    await outgoingHistory(a)
    const bb = await outgoingHistory(b)
    const recvA = await applyIncomingChanges(a as never, { kind: 'incremental', changes: bb }, baseRegs, 'B')
    expect(recvA.conflicts).toBe(1)

    const conflictsA = await listUnifiedSyncConflicts(a as never)
    await resolveUnifiedSyncConflict(a as never, conflictsA[0].id, 'keep-local')

    const afterResolve = await outgoingHistory(a)
    expect(afterResolve).toHaveLength(1)
    const recvB = await applyIncomingChanges(b as never, { kind: 'incremental', changes: afterResolve }, baseRegs, 'A')
    expect(recvB.conflicts).toBe(0)
    expect(await listUnifiedSyncConflicts(b as never)).toHaveLength(0)
  })
})

describe('R-AUDIT-20261126-28 同步冲突互斥保护、防覆盖与重建基线清理旧状态', () => {
  it('普通表冲突处理走独占互斥锁，核对期间本机若被修改则拒绝旧决定，刷新后以最新值推进', async () => {
    a.prepare(`INSERT INTO "在职工资" ("姓名", "证件号码", "业务年度", "月份", sync_uid) VALUES ('旧本机名', 'TEST-88', '2026', '11', 'row-1')`).run()
    a.prepare(`INSERT INTO sync_record_revisions (table_name, sync_uid, revision, content_hash, deleted) VALUES ('在职工资', 'row-1', 2, '', 0) ON CONFLICT(table_name, sync_uid) DO UPDATE SET revision = 2`).run()

    const incoming = makeChange({
      nodeId: 'B',
      sequence: 1,
      tableName: '在职工资',
      syncUid: 'row-1',
      operation: 'update',
      baseRevision: 1,
      newRevision: 2,
      payload: { values: { 姓名: '对端名', 证件号码: 'TEST-88', 业务年度: '2026', 月份: '11' } }
    })
    const res = await applyIncomingChanges(a as never, { kind: 'incremental', changes: [incoming] }, baseRegs, 'B')
    expect(res.conflicts).toBe(1)

    const listed1 = await listUnifiedSyncConflicts(a as never)
    expect(listed1[0].localValues['姓名']).toBe('旧本机名')

    a.prepare(`UPDATE "在职工资" SET "姓名" = '核对后新改名' WHERE sync_uid = 'row-1'`).run()

    state.exclusiveCalls = []
    await expect(resolveUnifiedSyncConflict(a as never, listed1[0].id, 'take-peer')).rejects.toThrow(/已发生变化|已变化/)
    expect(state.exclusiveCalls.length).toBeGreaterThan(0)
    expect((a.prepare(`SELECT "姓名" FROM "在职工资" WHERE sync_uid = 'row-1'`).get() as { 姓名: string })['姓名']).toBe('核对后新改名')

    const listed2 = await listUnifiedSyncConflicts(a as never)
    expect(listed2[0].localValues['姓名']).toBe('核对后新改名')
    await resolveUnifiedSyncConflict(a as never, listed2[0].id, 'keep-local')
    expect(await listUnifiedSyncConflicts(a as never)).toHaveLength(0)
  })

  it('导入首次同步包清空旧游标、旧已收台账与旧冲突，并触发人员状态刷新', async () => {
    const auth = await openNode('AUTH')
    const recv = await openNode('RECV')
    try {
      auth.prepare(`INSERT INTO "在职工资" ("姓名", "证件号码", "业务年度", "月份", sync_uid) VALUES ('基准人员', 'TEST-BASE', '2026', '11', 'base-1')`).run()
      // 模拟接收端遗留的旧游标、旧已收序号、旧冲突与旧 last_sequence
      recv.prepare(`INSERT INTO sync_peer_cursors (peer_node_id, source_node_id, cursor) VALUES ('OLD-PEER', 'RECV', 99)`).run()
      recv.prepare(`INSERT INTO sync_received_changes (change_id, source_node_id, sequence, voided) VALUES ('AUTH#1', 'AUTH', 1, 0)`).run()
      recv.prepare(`INSERT INTO sync_conflicts (table_name, sync_uid, source_node_id, sequence, status) VALUES ('app_settings', 'old-uid', 'OLD-PEER', 1, 'open')`).run()
      recv.prepare(`UPDATE sync_nodes SET last_sequence = 42 WHERE role = 'self'`).run()

      const created = await createUnifiedSyncInitialPackage(auth as never, {
        saveFilePath: join(state.tempDir, 'init.zip'),
        storeKey: async () => 'key-auth'
      })
      expect(created.ok).toBe(true)
      expect(created.filePath).toBeTruthy()

      state.refreshCalls = 0
      const imported = await importUnifiedSyncInitialPackage(recv as never, {
        openFilePath: created.filePath!,
        storeKey: async () => 'key-recv',
        createBaselineBackup: async () => join(state.tempDir, 'backup.sqlite')
      })
      expect(imported.ok).toBe(true)
      expect(state.refreshCalls).toBe(1)
      expect(recv.prepare(`SELECT COUNT(*) n FROM sync_peer_cursors`).get()!.n).toBe(0)
      expect(recv.prepare(`SELECT COUNT(*) n FROM sync_received_changes`).get()!.n).toBe(0)
      expect(recv.prepare(`SELECT COUNT(*) n FROM sync_conflicts`).get()!.n).toBe(0)
      expect((recv.prepare(`SELECT last_sequence FROM sync_nodes WHERE role = 'self'`).get() as { last_sequence: number }).last_sequence).toBe(0)
    } finally {
      auth.close()
      recv.close()
    }
  })
})
