import { ensureArchiveSchema } from '../src/main/db/archiveSchema'
import { listStaticSyncTableRules } from '../src/shared/syncTableRegistry'
import { readSyncInitialPackage } from '../src/main/services/sync/syncInitialPackage'
import { readSyncPackage } from '../src/main/services/sync/syncPackageFile'
import { getLocalSyncIdentity } from '../src/main/services/sync/syncIdentity'
import { readFile } from 'node:fs/promises'
import { assertInitialSyncComplete } from '../src/main/services/sync/syncBusinessGuard'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, rename, rm, utimes, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { basename, join } from 'node:path'
import { app } from 'electron'
import type { Database as BetterSqliteDatabase } from 'better-sqlite3'
import {
  activateUnifiedSyncCapture,
  setSyncCaptureSuppressed
} from '../src/main/services/sync/syncCapture'
import type { DatabaseConnection } from '../src/main/db/connection'
import {
  createUnifiedSyncInitialPackage,
  importUnifiedSyncInitialPackage,
  initializeUnifiedSyncRuntime,
  listUnifiedSyncConflicts,
  performUnifiedSync,
  resetUnifiedSync,
  resolveUnifiedSyncConflict
} from '../src/main/services/sync/syncEngine'
import { getUnifiedSyncStatus, upsertPeerSyncNode } from '../src/main/services/sync/syncIdentity'
import { ensureHistorySalarySchema } from '../src/main/db/historySalarySchema'
import { ensureSyncUidColumns } from '../src/main/services/sync/syncSchema'
import { assembleSyncPackage } from '../src/main/services/sync/syncPackageFile'
import { SYNC_PROTOCOL_VERSION, SYNC_SCHEMA_VERSION } from '../src/shared/sync/protocol'

const require = createRequire(import.meta.url)
const BetterSqlite = require('better-sqlite3') as new (path: string) => BetterSqliteDatabase

function openTestDatabase(): DatabaseConnection {
  const database = new BetterSqlite(':memory:')
  database.exec(`
    CREATE TABLE sync_nodes (
      node_id TEXT PRIMARY KEY,
      role TEXT NOT NULL,
      last_sequence INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT
    );
    INSERT INTO sync_nodes (node_id, role, last_sequence) VALUES ('node-local', 'self', 0);

    CREATE TABLE sync_runtime_flags (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE sync_record_revisions (
      table_name TEXT NOT NULL,
      sync_uid TEXT NOT NULL,
      revision INTEGER NOT NULL DEFAULT 1,
      content_hash TEXT NOT NULL DEFAULT '',
      deleted INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT,
      PRIMARY KEY (table_name, sync_uid)
    );
    CREATE TABLE sync_change_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      node_id TEXT NOT NULL,
      sequence INTEGER NOT NULL,
      table_name TEXT NOT NULL,
      sync_uid TEXT NOT NULL,
      operation TEXT NOT NULL,
      base_revision INTEGER NOT NULL DEFAULT 0,
      new_revision INTEGER NOT NULL DEFAULT 0,
      content_hash TEXT NOT NULL DEFAULT '',
      changed_at TEXT NOT NULL,
      payload_json TEXT,
      voided INTEGER NOT NULL DEFAULT 0,
      UNIQUE (node_id, sequence)
    );
    CREATE TABLE sync_table_registry (
      table_name TEXT PRIMARY KEY,
      sync_class TEXT NOT NULL,
      has_file_path_columns INTEGER NOT NULL DEFAULT 0,
      deprecated INTEGER NOT NULL DEFAULT 0,
      key_whitelist_split INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE business_records (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      amount REAL,
      sync_uid TEXT
    );
    CREATE TABLE app_settings (
      key TEXT PRIMARY KEY,
      value TEXT,
      sync_uid TEXT
    );
    INSERT INTO sync_table_registry
      (table_name, sync_class, key_whitelist_split)
    VALUES
      ('business_records', 'sync', 0),
      ('app_settings', 'sync', 1),
      ('missing_static_table', 'sync', 0);
  `)
  return database as DatabaseConnection
}

async function testPeerPairingPersistence(): Promise<void> {
  const database = openIntegrationDatabase(
    ':memory:',
    'node-local',
    'node-peer',
    'pair-old',
    'authority'
  )
  try {
    await upsertPeerSyncNode(database, {
      nodeId: 'node-peer',
      syncPairId: 'pair-test',
      displayName: '配对测试端'
    })
    assert.deepEqual(database.prepare(
      `SELECT node_id, role, sync_pair_id, display_name
       FROM sync_nodes WHERE node_id = 'node-peer'`
    ).get(), {
      node_id: 'node-peer',
      role: 'peer',
      sync_pair_id: 'pair-test',
      display_name: '配对测试端'
    })
  } finally {
    database.close()
  }
}

async function testChangeCapture(): Promise<void> {
  const database = openTestDatabase()
  try {
    await activateUnifiedSyncCapture(database)
    database.prepare(`INSERT INTO business_records (name, amount) VALUES (?, ?)`).run('张三', 100)
    const inserted = database.prepare(
      `SELECT sync_uid FROM business_records WHERE name = '张三'`
    ).get() as { sync_uid: string }
    assert.match(inserted.sync_uid, /^[0-9a-f]{32}$/)

    database.prepare(`UPDATE business_records SET amount = 120 WHERE sync_uid = ?`).run(inserted.sync_uid)
    database.prepare(`DELETE FROM business_records WHERE sync_uid = ?`).run(inserted.sync_uid)

    assert.deepEqual(database.prepare(
      `SELECT sequence, operation, base_revision, new_revision
       FROM sync_change_log ORDER BY sequence`
    ).all(), [
      { sequence: 1, operation: 'insert', base_revision: 0, new_revision: 1 },
      { sequence: 2, operation: 'update', base_revision: 1, new_revision: 2 },
      { sequence: 3, operation: 'delete', base_revision: 2, new_revision: 3 }
    ])
    assert.deepEqual(database.prepare(
      `SELECT revision, deleted FROM sync_record_revisions
       WHERE table_name = 'business_records' AND sync_uid = ?`
    ).get(inserted.sync_uid), { revision: 3, deleted: 1 })
  } finally {
    database.close()
  }
}

async function testSettingWhitelist(): Promise<void> {
  const database = openTestDatabase()
  try {
    await activateUnifiedSyncCapture(database)
    database.prepare(`INSERT INTO app_settings (key, value) VALUES (?, ?)`).run('unit', '扎下小学')
    database.prepare(`INSERT INTO app_settings (key, value) VALUES (?, ?)`).run(
      'monthlyPayrollPrintSettings',
      '{}'
    )
    assert.deepEqual(database.prepare(
      `SELECT operation, table_name FROM sync_change_log ORDER BY sequence`
    ).all(), [{ operation: 'insert', table_name: 'app_settings' }])
    assert.match((database.prepare(
      `SELECT sync_uid FROM app_settings WHERE key = 'unit'`
    ).get() as { sync_uid: string }).sync_uid, /^[0-9a-f]{32}$/)
    assert.equal((database.prepare(
      `SELECT sync_uid FROM app_settings WHERE key = 'monthlyPayrollPrintSettings'`
    ).get() as { sync_uid: string | null }).sync_uid, null)
  } finally {
    database.close()
  }
}

async function testEchoSuppression(): Promise<void> {
  const database = openTestDatabase()
  try {
    await activateUnifiedSyncCapture(database)
    await setSyncCaptureSuppressed(database, true)
    database.prepare(
      `INSERT INTO business_records (name, amount, sync_uid) VALUES (?, ?, ?)`
    ).run('李四', 200, 'peer-record')
    await setSyncCaptureSuppressed(database, false)
    assert.equal((database.prepare(
      `SELECT COUNT(*) AS count FROM sync_change_log`
    ).get() as { count: number }).count, 0)
  } finally {
    database.close()
  }
}

function openIntegrationDatabase(
  path: string,
  selfNodeId: string,
  peerNodeId: string,
  pairId: string,
  role: 'authority' | 'receiver'
): DatabaseConnection {
  const database = new BetterSqlite(path)
  database.pragma('foreign_keys = ON')
  database.exec(`
    CREATE TABLE app_settings (
      key TEXT PRIMARY KEY,
      value TEXT,
      updated_at TEXT,
      sync_uid TEXT
    );
    CREATE TABLE sync_nodes (
      node_id TEXT PRIMARY KEY,
      role TEXT NOT NULL,
      sync_pair_id TEXT,
      display_name TEXT,
      last_sequence INTEGER NOT NULL DEFAULT 0,
      key_ref TEXT,
      paired_at TEXT,
      created_at TEXT,
      updated_at TEXT
    );
    CREATE TABLE sync_change_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      node_id TEXT NOT NULL,
      sequence INTEGER NOT NULL,
      table_name TEXT NOT NULL,
      sync_uid TEXT NOT NULL,
      operation TEXT NOT NULL,
      base_revision INTEGER NOT NULL DEFAULT 0,
      new_revision INTEGER NOT NULL DEFAULT 0,
      content_hash TEXT NOT NULL DEFAULT '',
      changed_at TEXT NOT NULL,
      payload_json TEXT,
      voided INTEGER NOT NULL DEFAULT 0,
      UNIQUE (node_id, sequence)
    );
    CREATE TABLE sync_peer_cursors (
      peer_node_id TEXT NOT NULL,
      source_node_id TEXT NOT NULL,
      cursor INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT,
      PRIMARY KEY (peer_node_id, source_node_id)
    );
    CREATE TABLE sync_received_changes (
      change_id TEXT PRIMARY KEY,
      source_node_id TEXT NOT NULL,
      sequence INTEGER NOT NULL,
      voided INTEGER NOT NULL DEFAULT 0,
      applied_at TEXT
    );
    CREATE TABLE sync_conflicts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      table_name TEXT NOT NULL,
      sync_uid TEXT NOT NULL,
      source_node_id TEXT NOT NULL,
      sequence INTEGER NOT NULL,
      base_revision INTEGER,
      local_revision INTEGER,
      incoming_payload_json TEXT,
      local_payload_json TEXT,
      status TEXT NOT NULL DEFAULT 'open',
      resolved_at TEXT,
      created_at TEXT
    );
    CREATE TABLE sync_runtime_flags (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE sync_local_state (key TEXT PRIMARY KEY, value TEXT, updated_at TEXT);
    CREATE TABLE sync_record_revisions (
      table_name TEXT NOT NULL,
      sync_uid TEXT NOT NULL,
      revision INTEGER NOT NULL DEFAULT 1,
      content_hash TEXT NOT NULL DEFAULT '',
      deleted INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT,
      PRIMARY KEY (table_name, sync_uid)
    );
    CREATE TABLE sync_baseline_progress (
      sync_pair_id TEXT PRIMARY KEY,
      baseline_id TEXT NOT NULL,
      next_chunk INTEGER NOT NULL DEFAULT 0,
      chunk_count INTEGER NOT NULL,
      backup_path TEXT,
      started_at TEXT,
      completed_at TEXT
    );
    CREATE TABLE sync_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      started_at TEXT NOT NULL,
      finished_at TEXT,
      status TEXT NOT NULL,
      received_packages INTEGER NOT NULL DEFAULT 0,
      received_changes INTEGER NOT NULL DEFAULT 0,
      sent_packages INTEGER NOT NULL DEFAULT 0,
      sent_changes INTEGER NOT NULL DEFAULT 0,
      conflict_count INTEGER NOT NULL DEFAULT 0,
      failed_packages INTEGER NOT NULL DEFAULT 0,
      message TEXT
    );
    CREATE TABLE sync_table_registry (
      table_name TEXT PRIMARY KEY,
      sync_class TEXT NOT NULL,
      has_file_path_columns INTEGER NOT NULL DEFAULT 0,
      deprecated INTEGER NOT NULL DEFAULT 0,
      key_whitelist_split INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE business_records (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      business_key TEXT NOT NULL UNIQUE,
      amount REAL NOT NULL,
      file_path TEXT NOT NULL,
      sync_uid TEXT
    );
    CREATE UNIQUE INDEX uniq_business_records_sync_uid
      ON business_records(sync_uid) WHERE sync_uid IS NOT NULL;
    CREATE TABLE invoice (
      id INTEGER PRIMARY KEY AUTOINCREMENT, invoice_no TEXT, total_amount REAL, pay_amount REAL,
      status TEXT DEFAULT '待报销', reimbursement_date TEXT, batch_no TEXT, reimbursement_subject TEXT,
      summary TEXT, dept_eco_class TEXT, reimbursement_entries TEXT NOT NULL DEFAULT '[]', sync_uid TEXT
    );
    CREATE UNIQUE INDEX uniq_invoice_sync_uid ON invoice(sync_uid) WHERE sync_uid IS NOT NULL;
    -- 分批报账撤销（cancelInstallmentBatch）会连带撤销同批次的非发票来源明细（当前是差旅登记），
    -- 所以这张表必须建，否则整个用例在 cancel 那一步炸在 "no such table"。
    -- 结构与 reimbursement/db/migrations/033_reimbursement_source_items.sql 一致。
    CREATE TABLE reimbursement_source_item (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      batch_no TEXT NOT NULL, reimbursement_date TEXT NOT NULL,
      source_type TEXT NOT NULL, source_id INTEGER NOT NULL, source_no TEXT,
      payee_name TEXT NOT NULL, amount REAL NOT NULL,
      payee_bank TEXT NOT NULL, payee_account TEXT NOT NULL,
      reimbursement_subject TEXT NOT NULL, summary TEXT NOT NULL, dept_eco_class TEXT NOT NULL,
      remark TEXT, cancelled INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')), cancelled_at TEXT, sync_uid TEXT
    );
    CREATE UNIQUE INDEX idx_reimbursement_source_active
      ON reimbursement_source_item(source_type, source_id) WHERE cancelled = 0;
    CREATE UNIQUE INDEX uniq_reimbursement_source_item_sync_uid
      ON reimbursement_source_item(sync_uid) WHERE sync_uid IS NOT NULL;
    -- 差旅登记本地修改；结构与 reimbursement/db/migrations/035_travel_application_local.sql 一致。
    CREATE TABLE travel_application_edit (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      server_id INTEGER NOT NULL, application_no TEXT NOT NULL, edited_json TEXT,
      base_server_updated_at TEXT, edited_at TEXT NOT NULL, sync_uid TEXT,
      registration_json TEXT, settings_json TEXT, voided_at TEXT
    );
    CREATE UNIQUE INDEX idx_travel_application_edit_server ON travel_application_edit(server_id);
    CREATE UNIQUE INDEX uniq_sync_uid_travel_application_edit
      ON travel_application_edit(sync_uid) WHERE sync_uid IS NOT NULL;
    CREATE TABLE mobile_invoice_captures (
      id TEXT PRIMARY KEY,
      raw_json TEXT NOT NULL,
      sync_state TEXT NOT NULL DEFAULT 'pending',
      local_invoice_id INTEGER,
      imported_at TEXT,
      updated_at TEXT,
      sync_uid TEXT
    );
    CREATE UNIQUE INDEX uniq_mobile_capture_sync_uid
      ON mobile_invoice_captures(sync_uid) WHERE sync_uid IS NOT NULL;
    CREATE TABLE temporary_payroll_records (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL DEFAULT '',
      coverage_injury INTEGER NOT NULL DEFAULT 0,
      coverage_known_mask INTEGER NOT NULL DEFAULT 0,
      sync_uid TEXT
    );
    CREATE UNIQUE INDEX uniq_temporary_payroll_records_sync_uid
      ON temporary_payroll_records(sync_uid) WHERE sync_uid IS NOT NULL;

    INSERT INTO sync_nodes
      (node_id, role, sync_pair_id, display_name, last_sequence, paired_at)
    VALUES
      ('${selfNodeId}', 'self', '${pairId}', '${selfNodeId}', 0, CURRENT_TIMESTAMP),
      ('${peerNodeId}', 'peer', '${pairId}', '${peerNodeId}', 0, CURRENT_TIMESTAMP);
    INSERT INTO sync_local_state (key, value) VALUES
      ('pairing_status', 'paired'),
      ('baseline_role', '${role}'),
      ('baseline_status', '${role === 'authority' ? 'ready-to-export' : 'awaiting-baseline'}');
    INSERT INTO sync_table_registry
      (table_name, sync_class, has_file_path_columns, deprecated, key_whitelist_split)
    VALUES
      ('business_records', 'sync', 1, 0, 0),
      ('app_settings', 'sync', 0, 0, 1),
      ('mobile_invoice_captures', 'sync', 1, 1, 0), ('invoice', 'sync', 1, 1, 0),
      ('travel_application_edit', 'sync', 0, 1, 0),
      ('temporary_payroll_records', 'sync', 0, 0, 0);
  `)
  return database as DatabaseConnection
}

async function testTwoNodeBaselineIncrementalAndConflict(): Promise<void> {
  const tempRoot = await mkdtemp(join(app.getPath('temp'), 'laojiu-sync-engine-'))
  const mediaFolder = join(tempRoot, 'media')
  const backupsFolder = join(tempRoot, 'backups')
  await mkdir(mediaFolder, { recursive: true })
  await mkdir(backupsFolder, { recursive: true })
  const pairId = 'pair-integration-test'
  const authority = openIntegrationDatabase(
    join(tempRoot, 'authority.sqlite'),
    'node-authority',
    'node-receiver',
    pairId,
    'authority'
  )
  const receiver = openIntegrationDatabase(
    join(tempRoot, 'receiver.sqlite'),
    'node-receiver',
    'node-authority',
    pairId,
    'receiver'
  )
  const key = randomBytes(32)
  let backupPath = ''
  const runtime = {
    mediaFolder,
    pairingKey: key,
    createBaselineBackup: async (database: DatabaseConnection): Promise<string> => {
      backupPath = join(backupsFolder, 'receiver-before-baseline.sqlite')
      await database.backup(backupPath)
      return backupPath
    }
  }
  try {
    for (const database of [authority, receiver]) {
      ensureArchiveSchema(database)
      const archiveRules = listStaticSyncTableRules().filter(rule => rule.table.startsWith('archive_'))
      assert.equal(archiveRules.length, 15)
      for (const rule of archiveRules) {
        const expectedClass = rule.table === 'archive_match_index' ? 'derived' : 'local'
        assert.equal(rule.syncClass, expectedClass)
        database.prepare('INSERT INTO sync_table_registry(table_name,sync_class) VALUES(?,?)').run(rule.table, rule.syncClass)
      }
      const marker = database === authority ? 'ARCHIVE-SOURCE' : 'ARCHIVE-RECEIVER'
      database.prepare("INSERT INTO archive_units(unit_id,unit_key) VALUES('unit',?)").run(marker)
      database.prepare("INSERT INTO archive_people(unit_id,person_id,archive_no) VALUES('unit','p1','0001')").run()
      database.prepare(
        "INSERT INTO archive_events(unit_id,event_id,person_id,event_kind,recorded_by,basis_ref) VALUES('unit','e1','p1','qualification','tester',?)"
      ).run(marker)
      database.prepare(
        "INSERT INTO archive_activity(unit_id,activity_id,action,actor,target_type,target_id,basis_ref) VALUES('unit','a1','test','tester','event','e1',?)"
      ).run(marker)
      database.prepare(
        "INSERT INTO archive_match_index(unit_id,period,person_id,category,batch_code,event_id,history_source,match_status) VALUES('unit',202607,'p1','在职','001','e1','local','matched')"
      ).run()
      await ensureHistorySalarySchema(database)
      database.exec(`INSERT INTO sync_table_registry (table_name, sync_class)
        VALUES ('history_salary_periods', 'sync'), ('history_salary_records', 'sync')`)
      await ensureSyncUidColumns(database)
      database.prepare(`DELETE FROM sync_nodes WHERE role = 'peer'`).run()
      database.prepare(
        `UPDATE sync_nodes SET sync_pair_id = NULL, key_ref = NULL WHERE role = 'self'`
      ).run()
      database.prepare(`DELETE FROM sync_local_state`).run()
    }
    authority.prepare(
      `INSERT INTO business_records (business_key, amount, file_path)
       VALUES ('salary-202607', 100, 'D:\\authority\\salary.xlsx')`
    ).run()
    authority.prepare(
      `INSERT INTO mobile_invoice_captures
       (id, raw_json, sync_state, local_invoice_id, imported_at, updated_at)
       VALUES ('capture-business-id', '{"invoice":"001"}', 'imported', 99, '2026-07-18', '2026-07-18')`
    ).run()
    authority.prepare(
      `INSERT INTO temporary_payroll_records (name, coverage_injury, coverage_known_mask)
       VALUES ('临时人员', 0, 0)`
    ).run()
    receiver.prepare(
      `INSERT INTO business_records (business_key, amount, file_path)
       VALUES ('old-local-row', 1, 'D:\\receiver\\old.xlsx')`
    ).run()

    authority.exec("INSERT INTO invoice (id,invoice_no,total_amount,pay_amount) VALUES(73,'LEGACY-DEPRECATED-INVOICE',150000,150000)")

    const scopeKey = 'monthly-payroll.salary-import-scope.2026-09'
    const initialScope = JSON.stringify({ fields: ['岗位工资'], idCards: ['test-history-id'] })
    authority.prepare('INSERT INTO app_settings (key,value) VALUES (?,?)').run(scopeKey, initialScope)
    authority.exec(`INSERT INTO history_salary_periods
      (id, unit_key, year, month, row_count, salary_categories, snapshot_source, sealed)
      VALUES (41, 'school', 2026, 9, 1, '[]', 'local', 1);
      INSERT INTO history_salary_records
      (period_id,salary_type_id,salary_category,batch_id,batch_name,name,id_card,row_index,values_json)
      VALUES (41,'active','事业','batch','工资','测试人员','test-history-id',0,'{"amount":100}')`)

    authority.prepare(`INSERT INTO travel_application_edit
      (server_id, application_no, edited_json, base_server_updated_at, edited_at, sync_uid, registration_json, settings_json)
      VALUES (4, 'CL4', '{"applicant_name":"LEGACY-TRAVEL"}', '2026-10-07', '2026-10-07T12:00:00Z', 'legacy-travel-uid', '{}', '{}')`).run()

    const initialBuilt = await createUnifiedSyncInitialPackage(authority, {
      saveFilePath: join(mediaFolder, 'selected.zip'),
      pairingKey: key,
      syncPairId: pairId,
      receiverNodeId: 'node-receiver',
      storeKey: async () => 'test-key-ref'
    })
    assert.equal(initialBuilt.status.paired, true)
    assert.equal(initialBuilt.status.baselineStatus, 'exported')
    const baselineFiles = (await readdir(mediaFolder)).filter((name) => name.endsWith('.zip'))
    assert.equal(baselineFiles.length, 1)
    assert.match(baselineFiles[0], /^数据包-\d{8}-\d{6}(?:-\d+)?\.zip$/)
    // 缺表在清库之前被发现，首次失败仍保留原接收端业务数据。
    receiver.exec('DROP TABLE history_salary_records')
    const importRuntime = {
      openFilePath: initialBuilt.filePath,
      storeKey: async () => 'test-key-ref',
      createBaselineBackup: runtime.createBaselineBackup
    }
    await assert.rejects(importUnifiedSyncInitialPackage(receiver, importRuntime), /history_salary_records/)
    assert.equal(receiver.prepare('SELECT business_key FROM business_records').get()!.business_key, 'old-local-row')
    assert.equal((await getUnifiedSyncStatus(receiver)).baselineStatus, 'failed')
    assert.ok(existsSync(initialBuilt.filePath!))
    await ensureHistorySalarySchema(receiver)
    // 不在测试里提前补 sync_uid：真实导入入口必须修复启动后新建的表。
    assert.equal(receiver.prepare('PRAGMA table_info(history_salary_records)').all().some((row: any) => row.name === 'sync_uid'), false)
    // 模拟后续分块失败，确认已提交分块可继续，原包不丢失。
    receiver.exec(`CREATE TRIGGER fail_history_chunk BEFORE INSERT ON history_salary_records
      BEGIN SELECT RAISE(ABORT, 'test history chunk interrupted'); END`)
    await assert.rejects(importUnifiedSyncInitialPackage(receiver, importRuntime), /test history chunk interrupted/)
    const interrupted = await getUnifiedSyncStatus(receiver)
    assert.equal(interrupted.baselineStatus, 'failed')
    assert.throws(() => assertInitialSyncComplete(receiver), /首次同步尚未完成/)
    assert.match(interrupted.baselineError!, /test history chunk interrupted/)
    assert.ok(Number(receiver.prepare('SELECT next_chunk FROM sync_baseline_progress').get()!.next_chunk) > 0)
    receiver.exec(`UPDATE sync_local_state SET value='importing' WHERE key='baseline_status'`)
    await initializeUnifiedSyncRuntime(receiver)
    assert.equal((await getUnifiedSyncStatus(receiver)).baselineStatus, 'failed')
    receiver.exec('DROP TRIGGER fail_history_chunk')
    const initialReceived = await importUnifiedSyncInitialPackage(receiver, importRuntime)
    // R-GZ-20261018-SYNC-RETENTION: first synchronization package is retained after import.
    assert.ok(existsSync(initialBuilt.filePath!))
    assert.doesNotThrow(() => assertInitialSyncComplete(receiver))
    assert.equal(initialReceived.status.baselineError, undefined)
    const assertNoArchive = async (bytes: Buffer, kind: 'baseline' | 'incremental') => {
      const decoded = await readSyncPackage(bytes, key, await getLocalSyncIdentity(receiver))
      assert.ok(decoded.ok)
      assert.equal(decoded.payload.kind, kind)
      const content = JSON.stringify(decoded.payload)
      assert.match(content, /business_records/)
      assert.doesNotMatch(content, /archive_|ARCHIVE-SOURCE|ARCHIVE-RECEIVER|LEGACY-DEPRECATED-INVOICE|LEGACY-TRAVEL|capture-business-id/)
      assert.equal(receiver.prepare('SELECT unit_key FROM archive_units').get()!.unit_key, 'ARCHIVE-RECEIVER')
    }
    const initial = await readSyncInitialPackage(await readFile(initialBuilt.filePath!))
    await assertNoArchive(initial.baselinePackage, 'baseline')
    const historyRecord = receiver.prepare(`SELECT r.period_id,p.id,p.snapshot_source,p.sealed
      FROM history_salary_records r JOIN history_salary_periods p ON p.id=r.period_id`).get()!
    assert.equal(historyRecord.period_id, historyRecord.id)
    assert.notEqual(historyRecord.id, 41)
    assert.equal(historyRecord.snapshot_source, 'local')
    assert.equal(historyRecord.sealed, 1)
    assert.equal(initialReceived.status.paired, true)
    assert.equal(initialReceived.status.baselineStatus, 'complete')
    // User changed the contract: no ordinary packages remain, but the initial offer is permanent.
    assert.deepEqual(await readdir(mediaFolder), [basename(initialBuilt.filePath!)])
    const expiredPath = join(mediaFolder, '数据包-20000101-000099.zip')
    await writeFile(expiredPath, 'unaccepted old package')
    const oldTime = new Date(Date.now() - 9 * 24 * 60 * 60 * 1000)
    await utimes(expiredPath, oldTime, oldTime)
    await utimes(initialBuilt.filePath!, oldTime, oldTime)
    const retentionRun = await performUnifiedSync(receiver, runtime)
    assert.equal(retentionRun.failedPackages, 0, retentionRun.warnings.join(';'))
    assert.ok(retentionRun.deletedPackages >= 1)
    assert.equal(existsSync(expiredPath), false)
    assert.ok(existsSync(initialBuilt.filePath!))
    assert.ok(existsSync(backupPath))
    assert.deepEqual(receiver.prepare(
      `SELECT business_key, amount, file_path FROM business_records`
    ).all(), [{ business_key: 'salary-202607', amount: 100, file_path: '' }])
    // 已停用的报账旧表即使存在于老库中，也绝不进入基线或增量同步。
    assert.equal(receiver.prepare('SELECT COUNT(*) AS n FROM mobile_invoice_captures').get()!.n, 0)
    assert.equal(receiver.prepare('SELECT COUNT(*) AS n FROM invoice').get()!.n, 0)
    assert.equal(receiver.prepare('SELECT COUNT(*) AS n FROM travel_application_edit').get()!.n, 0)
    assert.deepEqual(receiver.prepare(
      'SELECT name, coverage_injury, coverage_known_mask FROM temporary_payroll_records'
    ).all(), [{ name: '临时人员', coverage_injury: 0, coverage_known_mask: 0 }])

    authority.exec("UPDATE archive_units SET unit_key='ARCHIVE-SOURCE-CHANGED'")
    assert.equal(authority.prepare("SELECT count(*) n FROM sync_change_log WHERE table_name GLOB 'archive_*'").get()!.n, 0)
    authority.exec("UPDATE invoice SET status='已报销' WHERE id=73")
    assert.equal(authority.prepare("SELECT count(*) n FROM sync_change_log WHERE table_name='invoice'").get()!.n, 0)

    await performUnifiedSync(authority, runtime)
    authority.prepare(
      `UPDATE business_records SET amount = 120 WHERE business_key = 'salary-202607'`
    ).run()
    await performUnifiedSync(authority, runtime)
    const outgoing = (await readdir(mediaFolder)).filter(name => name.endsWith('.zip') && name !== baselineFiles[0])
    assert.equal(outgoing.length, 1)
    await assertNoArchive(await readFile(join(mediaFolder, outgoing[0])), 'incremental')
    const incrementReceived = await performUnifiedSync(receiver, runtime)
    assert.equal(receiver.prepare('SELECT unit_key FROM archive_units').get()!.unit_key, 'ARCHIVE-RECEIVER')
    assert.equal(incrementReceived.receivedChanges, 1)
    assert.equal((receiver.prepare(
      `SELECT amount FROM business_records WHERE business_key = 'salary-202607'`
    ).get() as { amount: number }).amount, 120)
    authority.prepare(
      `UPDATE temporary_payroll_records
          SET coverage_injury = 1, coverage_known_mask = 8
        WHERE name = '临时人员'`
    ).run()
    await performUnifiedSync(authority, runtime)
    await performUnifiedSync(receiver, runtime)
    assert.deepEqual(receiver.prepare(
      'SELECT coverage_injury, coverage_known_mask FROM temporary_payroll_records'
    ).get(), { coverage_injury: 1, coverage_known_mask: 8 })
    await performUnifiedSync(authority, runtime)
    assert.equal((authority.prepare(
      `SELECT COUNT(*) AS count
       FROM sync_change_log AS change
       WHERE voided = 0 AND sequence > COALESCE((
         SELECT cursor FROM sync_peer_cursors
         WHERE peer_node_id = 'node-receiver' AND source_node_id = 'node-authority'
       ), 0)`
    ).get() as { count: number }).count, 0)

    // R-GZ-20261013-21：原机删除已同步，再恢复相同身份，未改动的对端应自动接收。
    const beforeRestore = authority.prepare("SELECT * FROM business_records WHERE business_key='salary-202607'").get()!
    authority.exec("DELETE FROM business_records WHERE business_key='salary-202607'")
    await performUnifiedSync(authority, runtime)
    await performUnifiedSync(receiver, runtime)
    assert.equal(receiver.prepare("SELECT COUNT(*) AS n FROM business_records WHERE business_key='salary-202607'").get()!.n, 0)
    authority.prepare('INSERT INTO business_records(id,business_key,amount,file_path,sync_uid) VALUES (?,?,?,?,?)').run(beforeRestore.id, beforeRestore.business_key, beforeRestore.amount, beforeRestore.file_path, beforeRestore.sync_uid)
    await performUnifiedSync(authority, runtime)
    const restoredSync = await performUnifiedSync(receiver, runtime)
    assert.equal(restoredSync.conflicts, 0, '恢复原记录不应导致无意义冲突')
    assert.equal(receiver.prepare("SELECT amount FROM business_records WHERE business_key='salary-202607'").get()!.amount, 120)
    authority.prepare(
      `UPDATE business_records SET amount = 140 WHERE business_key = 'salary-202607'`
    ).run()
    receiver.prepare(
      `UPDATE business_records SET amount = 130 WHERE business_key = 'salary-202607'`
    ).run()
    await performUnifiedSync(authority, runtime)
    const conflictRun = await performUnifiedSync(receiver, runtime)
    assert.equal(conflictRun.conflicts, 1)
    assert.equal(conflictRun.sentChanges, 0)
    assert.equal((receiver.prepare(
      `SELECT amount FROM business_records WHERE business_key = 'salary-202607'`
    ).get() as { amount: number }).amount, 130)

    const conflicts = await listUnifiedSyncConflicts(receiver)
    assert.equal(conflicts.length, 1)
    await resolveUnifiedSyncConflict(receiver, conflicts[0].id, 'take-peer')
    assert.equal((receiver.prepare(
      `SELECT amount FROM business_records WHERE business_key = 'salary-202607'`
    ).get() as { amount: number }).amount, 140)
    assert.equal((receiver.prepare(
      `SELECT voided FROM sync_change_log
       WHERE node_id = 'node-receiver' ORDER BY sequence LIMIT 1`
    ).get() as { voided: number }).voided, 1)

    await performUnifiedSync(receiver, runtime)
    await performUnifiedSync(authority, runtime)
    assert.equal((await listUnifiedSyncConflicts(authority)).length, 0)
    await performUnifiedSync(receiver, runtime)

    authority.prepare(
      `UPDATE business_records SET amount = 150 WHERE business_key = 'salary-202607'`
    ).run()
    receiver.prepare(
      `UPDATE business_records SET amount = 145 WHERE business_key = 'salary-202607'`
    ).run()
    await performUnifiedSync(authority, runtime)
    await performUnifiedSync(receiver, runtime)
    const keepLocalConflict = (await listUnifiedSyncConflicts(receiver))[0]
    assert.ok(keepLocalConflict)
    await resolveUnifiedSyncConflict(receiver, keepLocalConflict.id, 'keep-local')
    await performUnifiedSync(receiver, runtime)
    await performUnifiedSync(authority, runtime)
    assert.equal((authority.prepare(
      `SELECT amount FROM business_records WHERE business_key = 'salary-202607'`
    ).get() as { amount: number }).amount, 145)
    assert.equal((await listUnifiedSyncConflicts(authority)).length, 0)

    assert.equal(receiver.prepare('SELECT value FROM app_settings WHERE key=?').get(scopeKey)!.value, initialScope)
    const expandedScope = JSON.stringify({ fields: ['岗位工资', '岗位津贴'], idCards: ['test-history-id'] })
    authority.prepare('UPDATE app_settings SET value=? WHERE key=?').run(expandedScope, scopeKey)
    await performUnifiedSync(authority, runtime)
    await performUnifiedSync(receiver, runtime)
    assert.equal(receiver.prepare('SELECT value FROM app_settings WHERE key=?').get(scopeKey)!.value, expandedScope)

    // 历史表也必须继续参与增量写入、更新、删除，且期间外键按 sync_uid 映射。
    authority.exec(`INSERT INTO history_salary_records
      (period_id,salary_type_id,salary_category,batch_id,batch_name,name,id_card,row_index,values_json)
      VALUES (41,'active','事业','batch','工资','新增人员','test-history-new',1,'{"amount":200}')`)
    await performUnifiedSync(authority, runtime)
    await performUnifiedSync(receiver, runtime)
    assert.equal(receiver.prepare('SELECT COUNT(*) AS n FROM history_salary_records').get()!.n, 2)
    authority.exec(`UPDATE history_salary_records SET values_json='{"amount":250}' WHERE id_card='test-history-new'`)
    await performUnifiedSync(authority, runtime)
    await performUnifiedSync(receiver, runtime)
    assert.equal(receiver.prepare("SELECT values_json FROM history_salary_records WHERE id_card='test-history-new'").get()!.values_json, '{"amount":250}')
    authority.exec("DELETE FROM history_salary_records WHERE id_card='test-history-new'")
    await performUnifiedSync(authority, runtime)
    await performUnifiedSync(receiver, runtime)
    assert.equal(receiver.prepare('SELECT COUNT(*) AS n FROM history_salary_records').get()!.n, 1)


    // R-GZ-20261013-16/17：真实捕获→冻结→加密ZIP→收件→整月选择→回传。
    const addMonth = (database: DatabaseConnection, month: number, source: string, amount: number) => {
      const result = database.prepare(`INSERT INTO history_salary_periods
        (unit_key,year,month,row_count,salary_categories,snapshot_source,sealed)
        VALUES('school',2026,?,1,'[]',?,1)`).run(month, source)
      database.prepare(`INSERT INTO history_salary_records
        (period_id,salary_type_id,salary_category,batch_id,batch_name,name,id_card,row_index,values_json)
        VALUES(?,'active','事业','batch','工资','虚构甲','fictional-month-person',0,?)`).run(result.lastInsertRowid, JSON.stringify({ 实发合计: amount }))
    }
    const monthAmounts = (database: DatabaseConnection, month: number) => database.prepare(`SELECT r.values_json
      FROM history_salary_records r JOIN history_salary_periods p ON p.id=r.period_id WHERE p.month=?`).all(month).map(row => JSON.parse(String(row.values_json)).实发合计)
    addMonth(authority, 10, 'local', 100)
    addMonth(receiver, 10, 'local', 200)
    assert.equal((await performUnifiedSync(authority, runtime)).failedPackages, 0)
    assert.equal((await performUnifiedSync(receiver, runtime)).failedPackages, 0)
    const monthConflict = (await listUnifiedSyncConflicts(receiver)).find(item => item.historyMonth?.label === '2026年10月')
    assert.ok(monthConflict)
    assert.equal(monthConflict.historyMonth!.localActualPay, '200.00')
    assert.equal(monthConflict.historyMonth!.peerActualPay, '100.00')
    await resolveUnifiedSyncConflict(receiver, monthConflict.id, 'keep-local')
    await performUnifiedSync(receiver, runtime)
    await performUnifiedSync(authority, runtime)
    await performUnifiedSync(receiver, runtime)
    assert.deepEqual(monthAmounts(authority, 10), [200])
    assert.deepEqual(monthAmounts(receiver, 10), [200])
    assert.equal((await listUnifiedSyncConflicts(authority)).length, 0)
    assert.equal((await listUnifiedSyncConflicts(receiver)).length, 0)
    addMonth(authority, 11, 'integrated', 300)
    addMonth(receiver, 11, 'local', 400)
    await performUnifiedSync(authority, runtime)
    await performUnifiedSync(receiver, runtime)
    await performUnifiedSync(authority, runtime)
    assert.deepEqual(monthAmounts(authority, 11), [400])
    assert.deepEqual(monthAmounts(receiver, 11), [400])
    assert.deepEqual(monthAmounts(receiver, 10), [200])
    assert.equal((await listUnifiedSyncConflicts(receiver)).length, 0)

    const authorityUid = (authority.prepare(
      `SELECT sync_uid FROM business_records WHERE business_key = 'salary-202607'`
    ).get() as { sync_uid: string }).sync_uid
    const beforeResetLogCount = authority.prepare('SELECT COUNT(*) n FROM sync_change_log').get()!.n
    await assert.rejects(resetUnifiedSync(authority, { createRecoveryBackup: async () => { throw new Error('模拟备份失败') } }), /模拟备份失败/)
    assert.equal(authority.prepare('SELECT COUNT(*) n FROM sync_change_log').get()!.n, beforeResetLogCount)
    assert.equal((await getUnifiedSyncStatus(authority)).paired, true)
    const backupForReset = async () => join(mediaFolder, 'fictional-reset-backup.zip')
    const resetAuthority = await resetUnifiedSync(authority, { createRecoveryBackup: backupForReset })
    const resetReceiver = await resetUnifiedSync(receiver, { createRecoveryBackup: backupForReset })
    assert.equal(resetAuthority.lastResetBackupPath, await backupForReset())
    assert.equal(resetAuthority.paired, false)
    assert.equal(resetReceiver.paired, false)
    // R-GZ-20261013-27：重建不能把尚未接全的数据重新放行业务或导出为基准。
    receiver.exec("INSERT OR REPLACE INTO sync_local_state(key,value) VALUES ('baseline_role','receiver'),('baseline_status','failed')")
    await resetUnifiedSync(receiver, { createRecoveryBackup: backupForReset })
    assert.throws(() => assertInitialSyncComplete(receiver), /首次同步尚未完成/)
    await assert.rejects(createUnifiedSyncInitialPackage(receiver), /首次同步尚未完成/)
    assert.equal((authority.prepare(
      `SELECT amount FROM business_records WHERE business_key = 'salary-202607'`
    ).get() as { amount: number }).amount, 145)
    assert.equal((authority.prepare(
      `SELECT sync_uid FROM business_records WHERE business_key = 'salary-202607'`
    ).get() as { sync_uid: string }).sync_uid, authorityUid)
    assert.equal((authority.prepare(
      `SELECT COUNT(*) AS count FROM sync_change_log`
    ).get() as { count: number }).count, 0)
    assert.equal((authority.prepare(
      `SELECT value FROM sync_runtime_flags WHERE key = 'suppress_capture'`
    ).get() as { value: string }).value, '1')

    for (const fileName of await readdir(mediaFolder)) {
      await rm(join(mediaFolder, fileName), { force: true })
    }
    const rebuilt = await createUnifiedSyncInitialPackage(authority, {
      saveFilePath: join(mediaFolder, 'selected.zip'),
      pairingKey: key,
      syncPairId: 'pair-rebuild-test',
      receiverNodeId: 'node-receiver',
      storeKey: async () => 'test-key-ref'
    })
    const rebuiltReceived = await importUnifiedSyncInitialPackage(receiver, {
      openFilePath: rebuilt.filePath,
      storeKey: async () => 'test-key-ref',
      createBaselineBackup: runtime.createBaselineBackup
    })
    assert.equal(rebuiltReceived.status.baselineStatus, 'complete')
    assert.doesNotThrow(() => assertInitialSyncComplete(receiver))
    assert.equal((receiver.prepare(
      `SELECT amount FROM business_records WHERE business_key = 'salary-202607'`
    ).get() as { amount: number }).amount, 145)
    assert.equal((receiver.prepare(
      `SELECT sync_uid FROM business_records WHERE business_key = 'salary-202607'`
    ).get() as { sync_uid: string }).sync_uid, authorityUid)
    assert.deepEqual(await readdir(mediaFolder), [basename(rebuilt.filePath!)])
  } finally {
    authority.close()
    receiver.close()
    await rm(tempRoot, { recursive: true, force: true })
  }
}

async function testOverlappingPackagesAndParentUpdates(): Promise<void> {
  const root = await mkdtemp(join(app.getPath('temp'), 'sync-overlap-'))
  const mediaFolder = join(root, 'media')
  await mkdir(mediaFolder)
  const authority = openIntegrationDatabase(':memory:', 'a', 'b', 'overlap', 'authority')
  const receiver = openIntegrationDatabase(':memory:', 'b', 'a', 'overlap', 'receiver')
  const runtime = { mediaFolder, pairingKey: randomBytes(32),
    createBaselineBackup: async (db: DatabaseConnection) => {
      const path = join(root, 'before.sqlite')
      await db.backup(path)
      return path
    } }
  try {
    for (const db of [authority, receiver]) {
      db.exec(`CREATE TABLE operation_batches(id INTEGER PRIMARY KEY, meta_json TEXT, sync_uid TEXT);
        CREATE TABLE record_change_logs(id INTEGER PRIMARY KEY, batch_id INTEGER REFERENCES operation_batches(id), before_values TEXT, sync_uid TEXT);
        INSERT INTO sync_table_registry(table_name,sync_class) VALUES ('operation_batches','sync'),('record_change_logs','sync');`)
    }
    await performUnifiedSync(authority, runtime)
    await performUnifiedSync(receiver, runtime)
    await performUnifiedSync(authority, runtime)

    await setSyncCaptureSuppressed(receiver, true)
    receiver.exec("INSERT INTO business_records(business_key,amount,file_path,sync_uid) VALUES('unique-retry',1,'local','receiver-blocker')")
    await setSyncCaptureSuppressed(receiver, false)
    authority.exec("INSERT INTO business_records(business_key,amount,file_path) VALUES('unique-retry',2,'remote')")
    await performUnifiedSync(authority, runtime)
    const uniqueFailed = await performUnifiedSync(receiver, runtime)
    assert.equal(uniqueFailed.failedPackages, 1, '唯一键撞车应让整包回滚并保留为可重试状态')
    assert.equal(receiver.prepare("SELECT amount FROM business_records WHERE business_key='unique-retry'").get()!.amount, 1)
    await setSyncCaptureSuppressed(receiver, true)
    receiver.exec("DELETE FROM business_records WHERE sync_uid='receiver-blocker'")
    await setSyncCaptureSuppressed(receiver, false)
    const uniqueRetried = await performUnifiedSync(receiver, runtime)
    assert.equal(uniqueRetried.failedPackages, 0, uniqueRetried.warnings.join(';'))
    assert.equal(receiver.prepare("SELECT amount FROM business_records WHERE business_key='unique-retry'").get()!.amount, 2)
    await performUnifiedSync(authority, runtime)

    // 与在职转退休相同：先建父批次，再写子快照，最后回填父批次。
    authority.exec(`INSERT INTO operation_batches(id,meta_json) VALUES(50,'before');
      INSERT INTO record_change_logs(batch_id,before_values) VALUES(50,'snapshot');
      UPDATE operation_batches SET meta_json='after' WHERE id=50;`)
    await performUnifiedSync(authority, runtime)
    const related = await performUnifiedSync(receiver, runtime)
    assert.equal(related.failedPackages, 0, related.warnings.join(';'))
    assert.equal(related.conflicts, 0)
    assert.equal(receiver.prepare(`SELECT b.meta_json FROM record_change_logs l JOIN operation_batches b ON b.id=l.batch_id`).get()!.meta_json, 'after')
    await performUnifiedSync(authority, runtime)

    for (const name of await readdir(mediaFolder)) await rm(join(mediaFolder, name), { force: true })
    authority.exec("INSERT INTO business_records(business_key,amount,file_path) VALUES('overlap',100,'local')")
    await performUnifiedSync(authority, runtime)
    const firstPackage = (await readdir(mediaFolder))[0]
    await rename(join(mediaFolder, firstPackage), join(mediaFolder, '数据包-20000101-000001.zip'))
    authority.exec("UPDATE business_records SET amount=200 WHERE business_key='overlap'")
    await performUnifiedSync(authority, runtime)
    assert.equal(
      (await readdir(mediaFolder)).filter(name => name.endsWith('.zip')).length,
      1,
      '新的未确认超集包写入后应替换本机旧包，不能每轮累积'
    )
    const received = await performUnifiedSync(receiver, runtime)
    assert.equal(received.failedPackages, 0, received.warnings.join(';'))
    assert.equal(received.conflicts, 0, '连续导出后依次接收不能产生假冲突')
    assert.equal(receiver.prepare("SELECT amount FROM business_records WHERE business_key='overlap'").get()!.amount, 200)
    await performUnifiedSync(authority, runtime)
    assert.equal(
      authority.prepare('SELECT COUNT(*) AS count FROM sync_change_log WHERE payload_json IS NOT NULL').get()!.count,
      0,
      '对端确认后应清空已确认变更的整行载荷副本'
    )

    // 第一份文件丢失时，后一包仍包含全部未确认的固定快照。
    authority.exec("UPDATE business_records SET amount=300 WHERE business_key='overlap'")
    await performUnifiedSync(authority, runtime)
    for (const name of await readdir(mediaFolder)) await rm(join(mediaFolder, name), { force: true })
    authority.exec("UPDATE business_records SET amount=400 WHERE business_key='overlap'")
    await performUnifiedSync(authority, runtime)
    const recovered = await performUnifiedSync(receiver, runtime)
    assert.equal(recovered.conflicts, 0)
    assert.equal(recovered.failedPackages, 0, recovered.warnings.join(';'))
    assert.equal(receiver.prepare("SELECT amount FROM business_records WHERE business_key='overlap'").get()!.amount, 400)
    await performUnifiedSync(authority, runtime)

    authority.exec("UPDATE business_records SET amount=500 WHERE business_key='overlap'")
    receiver.exec("UPDATE business_records SET amount=600 WHERE business_key='overlap'")
    await performUnifiedSync(authority, runtime)
    assert.equal((await performUnifiedSync(receiver, runtime)).conflicts, 1, '真实双端修改仍须报冲突')
  } finally {
    authority.close()
    receiver.close()
    await rm(root, { recursive: true, force: true })
  }
}

async function testVersionMismatchQuarantine(): Promise<void> {
  const root = await mkdtemp(join(app.getPath('temp'), 'sync-version-reject-'))
  const mediaFolder = join(root, 'media')
  await mkdir(mediaFolder)
  const database = openIntegrationDatabase(':memory:', 'receiver', 'sender', 'version-pair', 'receiver')
  const key = randomBytes(32)
  try {
    database.prepare("UPDATE sync_local_state SET value='complete' WHERE key='baseline_status'").run()
    const bytes = await assembleSyncPackage({
      manifest: {
        protocolVersion: SYNC_PROTOCOL_VERSION,
        schemaVersion: SYNC_SCHEMA_VERSION,
        appVersion: '0.0.0-test-mismatch',
        syncPairId: 'version-pair',
        packageId: 'wrong-version-package',
        fromNodeId: 'sender',
        toNodeId: 'receiver',
        ackCursors: {},
        createdAt: new Date().toISOString()
      },
      payload: { kind: 'incremental', changes: [] }
    }, key)
    await writeFile(join(mediaFolder, '数据包-20000101-000001.zip'), bytes)
    const result = await performUnifiedSync(database, { mediaFolder, pairingKey: key })
    assert.equal(result.failedPackages, 1)
    assert.match(result.warnings.join(';'), /版本不一致/)
    assert.ok(existsSync(join(mediaFolder, '已拒收', '数据包-20000101-000001.zip')))
  } finally {
    database.close()
    await rm(root, { recursive: true, force: true })
  }
}

void app.whenReady().then(async () => {
  try {
    await testPeerPairingPersistence()
    await testChangeCapture()
    await testSettingWhitelist()
    await testEchoSuppression()
    await testTwoNodeBaselineIncrementalAndConflict()
    await testOverlappingPackagesAndParentUpdates()
    await testVersionMismatchQuarantine()
    console.log('统一同步 Electron 回归通过（变更捕获、首次基线、增量、冲突、失败重试、版本隔离与关联顺序）')
    app.quit()
  } catch (error) {
    console.error(error)
    app.exit(1)
  }
})
