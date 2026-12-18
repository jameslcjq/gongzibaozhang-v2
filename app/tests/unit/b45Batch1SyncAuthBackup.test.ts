import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomBytes } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  tempDir: '',
  licenseValid: false,
  unitLocked: false,
  unitFullName: ''
}))

vi.mock('electron', () => ({
  app: { isPackaged: true, getName: () => 'test', getVersion: () => '2.6.63', getPath: () => '/tmp' },
  dialog: {},
  ipcMain: {},
  session: { fromPartition: () => ({}) }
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
    refreshPersonnelStatusesWithoutSyncNoise: async () => undefined
  }
})

import { ensureSyncSchema } from '../../src/main/services/sync/syncSchema'
import { ensureHistorySalarySchema } from '../../src/main/db/historySalarySchema'
import { ensureSyncCaptureTriggers } from '../../src/main/services/sync/syncCapture'
import { seedHistoryMonths } from '../../src/main/services/sync/historyMonthSync'
import {
  createUnifiedSyncInitialPackage,
  importUnifiedSyncInitialPackage,
  listUnifiedSyncConflicts,
  performUnifiedSync,
  resolveUnifiedSyncConflict
} from '../../src/main/services/sync/syncEngine'
import { redactSensitiveValue, redactText, safeStringify } from '../../src/main/core/security/redaction'
import { buildRecorderInstallScript } from '../../src/renderer/src/integration/recorderScript'
import { allowedGuestUrl } from '../../src/main/security/windowSecurity'
import { markPayrollRunsOutdatedForPeriods } from '../../src/main/services/monthly-payroll/invalidateWorksheetPayrollRuns'

async function openPairedNode(nodeId: string, peerId?: string, includeDeprecated = false): Promise<DatabaseSync> {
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
    CREATE TABLE "人事信息" (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      "姓名" TEXT,
      sync_uid TEXT
    );
    CREATE TABLE monthly_payroll_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      year INTEGER,
      month INTEGER,
      unit_full_name TEXT,
      archived_at TEXT,
      is_outdated INTEGER DEFAULT 0,
      outdated_at TEXT,
      outdated_reason TEXT,
      insurance_push_status TEXT DEFAULT 'pending',
      voucher_push_status TEXT DEFAULT 'pending',
      salary_push_status TEXT DEFAULT 'pending',
      payroll_backpay_path TEXT,
      report_snapshot TEXT,
      salary_tables_fingerprint TEXT,
      sync_uid TEXT
    );
    ALTER TABLE history_salary_periods ADD COLUMN sync_uid TEXT;
    CREATE UNIQUE INDEX period_uid ON history_salary_periods(sync_uid);
    ALTER TABLE history_salary_records ADD COLUMN sync_uid TEXT;
    CREATE UNIQUE INDEX record_uid ON history_salary_records(sync_uid);
  `)
  const regs = [
    ['app_settings', 'sync', 0, 1, 0],
    ['在职工资', 'sync', 0, 0, 0],
    ['bank_account', 'sync', 0, 0, 0],
    ['history_salary_periods', 'sync', 0, 0, 0],
    ['history_salary_records', 'sync', 0, 0, 0],
    ['人事信息', 'sync', 0, 0, includeDeprecated ? 1 : 0]
  ] as const
  for (const [t, c, fp, kw, dep] of regs) {
    db.prepare(
      `INSERT INTO sync_table_registry (table_name, sync_class, has_file_path_columns, key_whitelist_split, deprecated)
       VALUES (?, ?, ?, ?, ?)`
    ).run(t, c, fp, kw, dep)
  }
  db.prepare(
    `INSERT INTO sync_nodes (node_id, role, sync_pair_id, display_name, key_ref, last_sequence, created_at, updated_at)
     VALUES (?, 'self', 'pair-1', ?, 'k1', 0, '2026-11-01', '2026-11-01')`
  ).run(nodeId, nodeId)
  if (peerId) {
    db.prepare(
      `INSERT INTO sync_nodes (node_id, role, sync_pair_id, display_name, last_sequence, created_at, updated_at)
       VALUES (?, 'peer', 'pair-1', ?, 0, '2026-11-01', '2026-11-01')`
    ).run(peerId, peerId)
    db.prepare(`INSERT OR REPLACE INTO sync_local_state (key, value) VALUES ('pairing_status', 'paired')`).run()
    db.prepare(`INSERT OR REPLACE INTO sync_local_state (key, value) VALUES ('baseline_status', 'complete')`).run()
  }
  await ensureSyncCaptureTriggers(db as never)
  return db
}

describe('B45 Batch 1 回归测试：同步收敛、历史校聘月结并存、脱敏与门户安全', () => {
  let a: DatabaseSync
  let b: DatabaseSync
  const key = randomBytes(32)

  beforeEach(async () => {
    state.tempDir = mkdtempSync(join(tmpdir(), 'b45-batch1-'))
    a = await openPairedNode('node-A', 'node-B', false)
    b = await openPairedNode('node-B', 'node-A', false)
  })

  afterEach(() => {
    a?.close()
    b?.close()
    if (state.tempDir) rmSync(state.tempDir, { recursive: true, force: true })
  })

  it('R-GZ-20261128-06: 升级剥离表为 deprecated=1 后卸载旧触发器、作废已冻结待发日志并允许关闭遗留冲突', async () => {
    a.prepare(`INSERT INTO "人事信息" ("姓名", sync_uid) VALUES ('测试甲', 'hr-1')`).run()
    // 先在 deprecated=0 下冻结导出一次（对端未收包）
    const orphanDir = join(state.tempDir, 'orphan-media')
    mkdirSync(orphanDir, { recursive: true })
    await performUnifiedSync(a as never, { mediaFolder: orphanDir, pairingKey: key })
    const frozenBefore = a.prepare(`SELECT payload_json, voided FROM sync_change_log WHERE table_name = '人事信息'`).get() as { payload_json: string | null; voided: number }
    expect(frozenBefore.payload_json).toBeTruthy()
    expect(frozenBefore.voided).toBe(0)

    // 模拟双端升级至 2.6.63：人事信息标记为 deprecated=1 并重刷触发器
    a.prepare(`UPDATE sync_table_registry SET deprecated = 1 WHERE table_name = '人事信息'`).run()
    b.prepare(`UPDATE sync_table_registry SET deprecated = 1 WHERE table_name = '人事信息'`).run()
    await ensureSyncCaptureTriggers(a as never)
    await ensureSyncCaptureTriggers(b as never)

    const hrTriggers = a.prepare(`SELECT name FROM sqlite_master WHERE type='trigger' AND tbl_name='人事信息' AND name LIKE 'sync_capture_%'`).all()
    expect(hrTriggers).toEqual([])

    // 新增正常在职工资后在新目录同步，不应再把已停用表打进新包报错
    const liveDir = join(state.tempDir, 'live-media')
    mkdirSync(liveDir, { recursive: true })
    a.prepare(`INSERT INTO "在职工资" ("姓名", "证件号码", "业务年度", "月份", sync_uid) VALUES ('测试乙', 'TEST-0001', '2026', '11', 'sal-1')`).run()
    await performUnifiedSync(a as never, { mediaFolder: liveDir, pairingKey: key })
    const resB = await performUnifiedSync(b as never, { mediaFolder: liveDir, pairingKey: key })
    expect(resB.failedPackages).toBe(0)
    expect(b.prepare(`SELECT COUNT(*) AS n FROM "在职工资" WHERE sync_uid = 'sal-1'`).get()!.n).toBe(1)

    // 存量停用表 open 冲突允许收敛关闭
    const cRes = b.prepare(
      `INSERT INTO sync_conflicts (table_name, sync_uid, source_node_id, sequence, base_revision, local_revision, incoming_payload_json, local_payload_json, status, created_at)
       VALUES ('人事信息', 'hr-1', 'node-A', 1, 0, 1, '{"nodeId":"node-A","sequence":1,"tableName":"人事信息","syncUid":"hr-1","operation":"update","baseRevision":0,"newRevision":1,"contentHash":"","changedAt":"2026-11-01","payload":{"values":{"姓名":"旧"}}}', '{"values":{"姓名":"本机"}}', 'open', '2026-11-01')`
    ).run()
    await expect(resolveUnifiedSyncConflict(b as never, Number(cRes.lastInsertRowid), 'keep-local')).resolves.toBeUndefined()
    expect(b.prepare(`SELECT status FROM sync_conflicts WHERE id = ?`).get(Number(cRes.lastInsertRowid))).toMatchObject({ status: 'kept-local' })
  })

  it('R-GZ-20261128-07 & R-GZ-20261128-33: 双端首次各自保存异值设置时扣留本机异 sync_uid 日志且收敛一致；同值设置合并后单边修改不误报冲突', async () => {
    const media = join(state.tempDir, 'sync-07')
    mkdirSync(media, { recursive: true })

    // 1) 异值碰撞：A 设 salary-workbook，B 设 integrated
    a.prepare(`INSERT INTO app_settings (key, value, sync_uid) VALUES ('monthly-payroll', '{"dataSourceMode":"salary-workbook"}', 'uid-a-mp')`).run()
    b.prepare(`INSERT INTO app_settings (key, value, sync_uid) VALUES ('monthly-payroll', '{"dataSourceMode":"integrated"}', 'uid-b-mp')`).run()

    await performUnifiedSync(a as never, { mediaFolder: media, pairingKey: key })
    const syncB1 = await performUnifiedSync(b as never, { mediaFolder: media, pairingKey: key })
    expect(syncB1.conflicts).toBe(1)

    // A 再收包不应产生对称镜像冲突（B 应扣留 uid-b-mp）
    const syncA2 = await performUnifiedSync(a as never, { mediaFolder: media, pairingKey: key })
    expect(syncA2.conflicts).toBe(0)
    expect(await listUnifiedSyncConflicts(a as never)).toHaveLength(0)

    const conflictsB = await listUnifiedSyncConflicts(b as never)
    expect(conflictsB).toHaveLength(1)
    await resolveUnifiedSyncConflict(b as never, conflictsB[0].id, 'take-peer')
    await performUnifiedSync(b as never, { mediaFolder: media, pairingKey: key })
    await performUnifiedSync(a as never, { mediaFolder: media, pairingKey: key })

    const valA = a.prepare(`SELECT value, sync_uid FROM app_settings WHERE key = 'monthly-payroll'`).get() as { value: string; sync_uid: string }
    const valB = b.prepare(`SELECT value, sync_uid FROM app_settings WHERE key = 'monthly-payroll'`).get() as { value: string; sync_uid: string }
    expect(valA).toEqual(valB)

    // 2) 同值不同修订次数合并后单边修改不误报冲突
    a.prepare(`INSERT INTO app_settings (key, value, sync_uid) VALUES ('unit_name', '示例小学', 'aaa-win')`).run()
    b.prepare(`INSERT INTO app_settings (key, value, sync_uid) VALUES ('unit_name', '示例小学', 'zzz-lose')`).run()
    b.prepare(`UPDATE app_settings SET value = '示例小学' WHERE key = 'unit_name'`).run() // rev 2 on loser

    await performUnifiedSync(a as never, { mediaFolder: media, pairingKey: key })
    await performUnifiedSync(b as never, { mediaFolder: media, pairingKey: key })
    await performUnifiedSync(a as never, { mediaFolder: media, pairingKey: key })

    // 胜出端单边修改，不应触发虚假冲突
    a.prepare(`UPDATE app_settings SET value = '示例小学（新）' WHERE key = 'unit_name'`).run()
    await performUnifiedSync(a as never, { mediaFolder: media, pairingKey: key })
    const syncBAfter = await performUnifiedSync(b as never, { mediaFolder: media, pairingKey: key })
    expect(syncBAfter.conflicts).toBe(0)
    expect(b.prepare(`SELECT value FROM app_settings WHERE key = 'unit_name'`).get()).toMatchObject({ value: '示例小学（新）' })
  })

  it('R-GZ-20261102-02: 普通表双端离线同改产生双端冲突时，双端都选 take-peer 后不会静默对调分叉', async () => {
    const media = join(state.tempDir, 'sync-1102-02')
    mkdirSync(media, { recursive: true })
    a.prepare(`INSERT INTO bank_account (payee_name, payee_account, sync_uid) VALUES ('初始名', '622200000001', 'bank-1')`).run()
    await performUnifiedSync(a as never, { mediaFolder: media, pairingKey: key })
    await performUnifiedSync(b as never, { mediaFolder: media, pairingKey: key })
    await performUnifiedSync(a as never, { mediaFolder: media, pairingKey: key })

    // 双端离线各自修改并各自先导出包，互收后两端均产生 open 冲突
    const dirA = join(state.tempDir, 'off-a')
    const dirB = join(state.tempDir, 'off-b')
    mkdirSync(dirA, { recursive: true })
    mkdirSync(dirB, { recursive: true })
    a.prepare(`UPDATE bank_account SET payee_name = 'A端新名' WHERE sync_uid = 'bank-1'`).run()
    b.prepare(`UPDATE bank_account SET payee_name = 'B端新名' WHERE sync_uid = 'bank-1'`).run()
    await performUnifiedSync(a as never, { mediaFolder: dirA, pairingKey: key })
    await performUnifiedSync(b as never, { mediaFolder: dirB, pairingKey: key })
    await performUnifiedSync(a as never, { mediaFolder: dirB, pairingKey: key })
    await performUnifiedSync(b as never, { mediaFolder: dirA, pairingKey: key })

    const ca = await listUnifiedSyncConflicts(a as never)
    const cb = await listUnifiedSyncConflicts(b as never)
    expect(ca).toHaveLength(1)
    expect(cb).toHaveLength(1)

    // 若两端都离线点了 take-peer 再同步：不得静默对调分叉（必须检测冲突或最终一致）
    await resolveUnifiedSyncConflict(a as never, ca[0].id, 'take-peer')
    await resolveUnifiedSyncConflict(b as never, cb[0].id, 'take-peer')
    await performUnifiedSync(a as never, { mediaFolder: media, pairingKey: key })
    await performUnifiedSync(b as never, { mediaFolder: media, pairingKey: key })
    await performUnifiedSync(a as never, { mediaFolder: media, pairingKey: key })
    const openTotal = (await listUnifiedSyncConflicts(a as never)).length + (await listUnifiedSyncConflicts(b as never)).length
    if (openTotal === 0) {
      expect(a.prepare(`SELECT payee_name FROM bank_account WHERE sync_uid = 'bank-1'`).get()).toEqual(
        b.prepare(`SELECT payee_name FROM bank_account WHERE sync_uid = 'bank-1'`).get()
      )
    } else {
      expect(openTotal).toBeGreaterThan(0)
    }
  })

  it('R-GZ-20261025-01: 一端仅有独立校聘月结、另一端有同月正式工资月结，同步后保留双方历史与 schoolHireCloses', async () => {
    const media = join(state.tempDir, 'sync-schoolhire')
    mkdirSync(media, { recursive: true })
    await seedHistoryMonths(a as never)
    await seedHistoryMonths(b as never)

    // A 端：仅完成 2026-10 报账月的独立校聘月结（snapshot_source='integrated', sealed=0, 含 schoolHireCloses 与 local-temporary 明细）
    const shConfigs = JSON.stringify([
      {
        salaryTypeId: 'local-temporary',
        salaryCategory: '校聘工资',
        columns: [
          {
            code: '姓名',
            name: '姓名',
            order: 0,
            raw: {
              schoolHireCloses: [
                { version: 1, period: '2026-09', reportPeriod: '2026-10', ledgerVersion: 1, sourceHash: 'a'.repeat(64), nextPeriod: '2026-10', closedAt: '2026-10-20T00:00:00.000Z' }
              ]
            }
          }
        ]
      }
    ])
    const ra = a.prepare(
      `INSERT INTO history_salary_periods (unit_key, unit_code, unit_name, year, month, row_count, valid_row_count, raw_complete, salary_categories, field_configs_json, snapshot_source, sealed, sync_uid)
       VALUES ('001|测试小学', '001', '测试小学', 2026, 10, 1, 1, 1, '["校聘工资"]', ?, 'integrated', 0, 'hp-a-10')`
    ).run(shConfigs)
    a.prepare(
      `INSERT INTO history_salary_records (period_id, salary_type_id, salary_category, batch_id, batch_name, unit_code, unit_name, name, id_card, row_index, values_json, raw_json, sync_uid)
       VALUES (?, 'local-temporary', '校聘工资', 'schoolhire-close:2026-09:v1', '202609校聘工资', '001', '测试小学', '校聘甲', 'TEST-SH-01', 0, '{"姓名":"校聘甲","实发工资":2800}', '{"姓名":"校聘甲","实发工资":2800}', 'hr-sh-1')`
    ).run(ra.lastInsertRowid)

    // B 端：完成 2026-10 正式工资月结（snapshot_source='local', sealed=1）
    const formalConfigs = JSON.stringify([
      { salaryTypeId: 'local-active', salaryCategory: '在职工资', columns: [{ code: '姓名', name: '姓名', order: 0, raw: {} }] }
    ])
    const rb = b.prepare(
      `INSERT INTO history_salary_periods (unit_key, unit_code, unit_name, year, month, row_count, valid_row_count, raw_complete, salary_categories, field_configs_json, snapshot_source, sealed, sync_uid)
       VALUES ('001|测试小学', '001', '测试小学', 2026, 10, 1, 1, 1, '["在职工资"]', ?, 'local', 1, 'hp-b-10')`
    ).run(formalConfigs)
    b.prepare(
      `INSERT INTO history_salary_records (period_id, salary_type_id, salary_category, batch_id, batch_name, unit_code, unit_name, name, id_card, row_index, values_json, raw_json, sync_uid)
       VALUES (?, 'local-active', '在职工资', '001', '工资', '001', '测试小学', '在职乙', 'TEST-AC-01', 0, '{"姓名":"在职乙","实发合计":5600}', '{"姓名":"在职乙","实发合计":5600}', 'hr-ac-1')`
    ).run(rb.lastInsertRowid)

    const r1 = await performUnifiedSync(a as never, { mediaFolder: media, pairingKey: key })
    const r2 = await performUnifiedSync(b as never, { mediaFolder: media, pairingKey: key })
    const r3 = await performUnifiedSync(a as never, { mediaFolder: media, pairingKey: key })
    expect({ f1: r1.failedPackages, f2: r2.failedPackages, f3: r3.failedPackages, w2: (r2 as any).warnings, w3: (r3 as any).warnings }).toEqual({
      f1: 0, f2: 0, f3: 0, w2: [], w3: []
    })

    for (const db of [a, b]) {
      const p = db.prepare(`SELECT snapshot_source, sealed, row_count, field_configs_json FROM history_salary_periods WHERE year = 2026 AND month = 10`).get() as {
        snapshot_source: string; sealed: number; row_count: number; field_configs_json: string
      }
      expect(p.snapshot_source).toBe('local')
      expect(p.sealed).toBe(1)
      expect(p.row_count).toBe(2)
      expect(p.field_configs_json).toContain('schoolHireCloses')
      const names = db.prepare(`SELECT name FROM history_salary_records ORDER BY name`).all() as Array<{ name: string }>
      expect(names.map((n) => n.name)).toEqual(['在职乙', '校聘甲'])
    }
  })

  it('R-GZ-20261128-33: 首次同步包保存密钥失败后录数据再重试创建首次包，首次增量同步不产生假冲突；运行失效幂等更新 needs-repush', async () => {
    const auth = await openPairedNode('auth-1', undefined, false)
    const recv = await openPairedNode('recv-1', undefined, false)
    try {
      const initDir = join(state.tempDir, 'init-pkg')
      mkdirSync(initDir, { recursive: true })
      const pkgPath = join(initDir, 'first.zip')

      // 第一次 storeKey 抛错模拟失败
      await expect(
        createUnifiedSyncInitialPackage(auth as never, {
          saveFilePath: pkgPath,
          pairingKey: key,
          storeKey: async () => {
            throw new Error('模拟密钥库写入失败')
          }
        })
      ).rejects.toThrow('模拟密钥库写入失败')

      // 失败后到成功创建前本机写入的数据已包含在第二次基线内
      auth.prepare(`INSERT INTO "在职工资" ("姓名", "证件号码", "业务年度", "月份", sync_uid) VALUES ('基线内人员', 'TEST-BASE-1', '2026', '11', 'base-uid-1')`).run()

      const created = await createUnifiedSyncInitialPackage(auth as never, {
        saveFilePath: pkgPath,
        pairingKey: key,
        storeKey: async () => 'ok-ref'
      })
      expect(created.ok).toBe(true)

      await importUnifiedSyncInitialPackage(recv as never, {
        openFilePath: created.filePath!,
        storeKey: async () => 'ok-ref',
        createBaselineBackup: async () => join(initDir, 'bak.sqlite')
      })

      // 接收端随后修改同一条记录，再与发送端增量同步：发送端不应重放基线前的旧 insert 日志制造冲突
      recv.prepare(`UPDATE "在职工资" SET "姓名" = '接收端修改' WHERE sync_uid = 'base-uid-1'`).run()
      const syncMedia = join(state.tempDir, 'init-media')
      mkdirSync(syncMedia, { recursive: true })
      await performUnifiedSync(auth as never, { mediaFolder: syncMedia, pairingKey: key })
      const resRecv = await performUnifiedSync(recv as never, { mediaFolder: syncMedia, pairingKey: key })
      expect(resRecv.conflicts).toBe(0)

      // 验证 markPayrollRunsOutdatedForPeriods 即使对已标 is_outdated=1 的记录也能把 success 降级为 needs-repush
      auth.prepare(
        `INSERT INTO monthly_payroll_runs (year, month, is_outdated, salary_push_status, voucher_push_status, insurance_push_status)
         VALUES (2026, 11, 1, 'success', 'success', 'success')`
      ).run()
      await markPayrollRunsOutdatedForPeriods(auth as never, [{ year: 2026, month: 11 }], { reason: '五险核定变更' })
      const runRow = auth.prepare(`SELECT salary_push_status, voucher_push_status, insurance_push_status FROM monthly_payroll_runs WHERE year = 2026 AND month = 11`).get()
      expect(runRow).toEqual({
        salary_push_status: 'needs-repush',
        voucher_push_status: 'needs-repush',
        insurance_push_status: 'needs-repush'
      })
    } finally {
      auth.close()
      recv.close()
    }
  })

  it('R-GZ-20261128-37: 多行敏感字段、下划线复合键脱敏、录制脚本 XHR/输入脱敏与门户环境变量地址校验', () => {
    const sampleId = ['321322', '19900101', '0000'].join('')
    const sampleBank = ['6222', '02123456789', '0000'].join('')
    expect(redactText(`key=${sampleId}_001 acct_${sampleBank}`)).not.toContain(sampleId)
    expect(redactText(`key=${sampleId}_001 acct_${sampleBank}`)).not.toContain(sampleBank)
    expect(redactSensitiveValue('line1\nsecret-line2', 'password')).toBe('[REDACTED]')
    expect(safeStringify({ secret: 'first\nsecond', rowKey: `${sampleId}_002` })).not.toContain('second')
    expect(safeStringify({ secret: 'first\nsecond', rowKey: `${sampleId}_002` })).not.toContain(sampleId)

    const recorderCode = buildRecorderInstallScript()
    expect(recorderCode).toContain('respPreview: maskText(respText.slice(0, MAX_PREVIEW))')
    expect(recorderCode).toContain('maskText(String(el.value')

    const prevHost = process.env.PAYROLL_PORTAL_HOST
    try {
      process.env.PAYROLL_PORTAL_HOST = 'https://10.20.30.40:8443'
      expect(allowedGuestUrl('https://10.20.30.40:8443/portal/index', 'persist:integrated-portal-1')).toBe(true)
      expect(allowedGuestUrl('https://evil.example.com/portal', 'persist:integrated-portal-1')).toBe(false)
    } finally {
      if (prevHost === undefined) delete process.env.PAYROLL_PORTAL_HOST
      else process.env.PAYROLL_PORTAL_HOST = prevHost
    }
  })
})
