import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * 同步接收到工资变更后，本机未归档报表的失效判断。
 *
 * 本地每条写路径都挂了失效钩子（`worksheetRecords` 五处、`excelImport` 一处），
 * 但同步是按 sync_uid 裸 SQL 写表的，一个钩子都不触发。同步里又有两条独立写入路径：
 * 增量接收（`applyIncomingChanges`）和冲突处理的「采用对方」（`resolveUnifiedSyncConflict`），
 * 两条都要接。
 *
 * 判断不能按月份一刀切：对方改完工资当场生成报表，两者同包到达，按月份全标会把对方
 * 刚生成的有效报表也判死。依据是报表上记录的三张表指纹（`salary_tables_fingerprint`）。
 *
 * 跑在真实 sqlite 上，只替换数据库连接与 electron；工作表元数据、指纹算法、同步基础表
 * 的建表语句、UPDATE 语句都是实际那一套。
 */

const state = vi.hoisted(() => ({ db: undefined as DatabaseSync | undefined }))

// syncEngine 经 backup → paths 触到 electron 的 app；这条链路与本测试无关，给个空壳即可。
vi.mock('electron', () => ({
  app: { isPackaged: true, getVersion: () => '0.0.0-test', getName: () => 'test', getPath: () => '/tmp' },
  dialog: {}
}))

vi.mock('../../src/main/db/connection', () => ({
  getDatabase: async () => state.db,
  all: async (_db: unknown, sql: string, params: unknown[] = []) => state.db!.prepare(sql).all(...(params as [])),
  get: async (_db: unknown, sql: string, params: unknown[] = []) => state.db!.prepare(sql).get(...(params as [])),
  run: async (_db: unknown, sql: string, params: unknown[] = []) => {
    state.db!.prepare(sql).run(...(params as []))
  },
  exec: async (_db: unknown, sql: string) => {
    state.db!.exec(sql)
  }
}))

import { SyncSalaryPeriodCollector } from '../../src/main/services/sync/syncSalaryInvalidation'
import { applyIncomingChanges, resolveUnifiedSyncConflict } from '../../src/main/services/sync/syncEngine'
import { ensureSyncSchema } from '../../src/main/services/sync/syncSchema'
import { computeSalaryTablesFingerprint } from '../../src/main/services/monthly-payroll/salaryTablesFingerprint'
import { isSynchronizedBusinessColumn } from '../../src/shared/sync/columnPolicy'
import {
  persistMonthlyPayrollRun,
  recordRunSalaryTablesFingerprint
} from '../../src/main/services/monthly-payroll/monthlyPayrollRuns'
import type { SyncChange } from '../../src/shared/sync/changeLog'
import type { InsuranceFinalResult } from '../../src/shared/insuranceAssessment'
import { overlayInsuranceBackpay, refreshInsuranceBackpaySnapshot, type InsuranceSnapshot } from '../../src/main/services/insuranceFinalResults'

type RunRow = {
  id: number
  sync_uid: string | null
  year: number
  month: number
  is_outdated: number
  outdated_reason: string | null
  salary_push_status: string | null
  voucher_push_status: string | null
  insurance_push_status: string | null
  salary_tables_fingerprint: string | null
}

type SalaryRow = { 证件号码: string; 业务年度: string; 月份: string; 养老保险缴费: number }

function db(): DatabaseSync {
  return state.db!
}

/** 只建这条链路用得到的列：期间两列、一个金额列 + sync_uid。 */
function createSalaryTable(): void {
  db().exec(`CREATE TABLE 在职工资 (
    id INTEGER PRIMARY KEY AUTOINCREMENT, sync_uid TEXT, 证件号码 TEXT, 业务年度 TEXT, 月份 TEXT,
    养老保险缴费 REAL)`)
}

function insertSalaryRow(syncUid: string, year: string, month: string, pension = 100): void {
  db()
    .prepare('INSERT INTO 在职工资 (sync_uid, 证件号码, 业务年度, 月份, 养老保险缴费) VALUES (?,?,?,?,?)')
    .run(syncUid, `ID-${syncUid}`, year, month, pension)
}

/** 某份工资数据对应的指纹：与生成端、接收端用的是同一个函数。 */
function fingerprintOf(...rows: SalaryRow[]): string {
  return computeSalaryTablesFingerprint(new Map([['在职工资', rows as unknown as Record<string, unknown>[]]]))!
}

function row(syncUid: string, pension: number, month = '9'): SalaryRow {
  return { 证件号码: `ID-${syncUid}`, 业务年度: '2026', 月份: month, 养老保险缴费: pension }
}

/** 一条已生成、未归档、社保与工资都已推送成功的报表。不给指纹就是升级前的老记录。 */
function insertRun(
  year: number,
  month: number,
  over: Partial<RunRow> & { fingerprint?: string } = {}
): void {
  db()
    .prepare(
      `INSERT INTO monthly_payroll_runs
         (sync_uid, year, month, archived_at, is_outdated, outdated_reason,
          insurance_push_status, voucher_push_status, salary_push_status, salary_tables_fingerprint)
       VALUES (?,?,?,NULL,?,?,?,?,?,?)`
    )
    .run(
      over.sync_uid ?? `run-${year}-${month}-${Math.random()}`,
      year,
      month,
      over.is_outdated ?? 0,
      over.outdated_reason ?? null,
      over.insurance_push_status ?? 'success',
      over.voucher_push_status ?? 'success',
      over.salary_push_status ?? 'success',
      over.fingerprint ?? null
    )
}

function insertArchivedRun(year: number, month: number): void {
  db()
    .prepare(
      `INSERT INTO monthly_payroll_runs
         (sync_uid, year, month, archived_at, is_outdated, insurance_push_status, voucher_push_status, salary_push_status)
       VALUES (?,?,?,?,0,'success','success','success')`
    )
    .run(`archived-${year}-${month}`, year, month, '2026-09-30T00:00:00.000Z')
}

function runsOf(year: number, month: number): RunRow[] {
  return db()
    .prepare('SELECT * FROM monthly_payroll_runs WHERE year = ? AND month = ? ORDER BY id')
    .all(year, month) as unknown as RunRow[]
}

function runByUid(syncUid: string): RunRow {
  return db().prepare('SELECT * FROM monthly_payroll_runs WHERE sync_uid = ?').get(syncUid) as unknown as RunRow
}

beforeEach(() => {
  state.db = new DatabaseSync(':memory:')
  db().exec(`CREATE TABLE monthly_payroll_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT, sync_uid TEXT,
    year INTEGER NOT NULL, month INTEGER NOT NULL,
    archived_at TEXT, is_outdated INTEGER NOT NULL DEFAULT 0,
    outdated_at TEXT, outdated_reason TEXT,
    insurance_push_status TEXT, voucher_push_status TEXT, salary_push_status TEXT,
    salary_tables_fingerprint TEXT, unit_full_name TEXT, report_snapshot TEXT, payroll_backpay_path TEXT)`)
  createSalaryTable()
})

afterEach(() => {
  state.db?.close()
  state.db = undefined
})

describe('同步接收工资变更后的报表失效：收集器', () => {
  it('新增一行工资：该月老报表标过期，已推送成功的转为待重推', async () => {
    insertRun(2026, 9)
    const collector = new SyncSalaryPeriodCollector()

    // 同步落库的顺序：写之前记一次（行还不存在，空操作），写之后再记一次。
    await collector.note(db() as never, '在职工资', 'uid-1')
    insertSalaryRow('uid-1', '2026', '9')
    await collector.note(db() as never, '在职工资', 'uid-1')
    await collector.flush(db() as never)

    const [run] = runsOf(2026, 9)
    expect(run.is_outdated).toBe(1)
    expect(run.outdated_reason).toContain('同步')
    expect(run.salary_push_status).toBe('needs-repush')
    expect(run.voucher_push_status).toBe('needs-repush')
    expect(run.insurance_push_status).toBe('needs-repush')
  })

  it('删除一行工资：原期间在删之前就记下了，照样标过期', async () => {
    insertSalaryRow('uid-1', '2026', '9')
    insertRun(2026, 9)
    const collector = new SyncSalaryPeriodCollector()

    await collector.note(db() as never, '在职工资', 'uid-1')
    db().prepare('DELETE FROM 在职工资 WHERE sync_uid = ?').run('uid-1')
    await collector.flush(db() as never)

    expect(runsOf(2026, 9)[0].is_outdated).toBe(1)
  })

  it('原地改期间（月结推进那种）：新旧两个月都要判断', async () => {
    insertSalaryRow('uid-1', '2026', '9')
    insertRun(2026, 9)
    insertRun(2026, 10)
    const collector = new SyncSalaryPeriodCollector()

    await collector.note(db() as never, '在职工资', 'uid-1')
    db().prepare('UPDATE 在职工资 SET 月份 = ? WHERE sync_uid = ?').run('10', 'uid-1')
    await collector.note(db() as never, '在职工资', 'uid-1')
    await collector.flush(db() as never)

    expect(runsOf(2026, 9)[0].is_outdated).toBe(1)
    expect(runsOf(2026, 10)[0].is_outdated).toBe(1)
  })

  it('只看受影响的月份，别的月份不动', async () => {
    insertRun(2026, 8)
    insertRun(2026, 9)
    const collector = new SyncSalaryPeriodCollector()

    insertSalaryRow('uid-1', '2026', '9')
    await collector.note(db() as never, '在职工资', 'uid-1')
    await collector.flush(db() as never)

    expect(runsOf(2026, 9)[0].is_outdated).toBe(1)
    expect(runsOf(2026, 8)[0].is_outdated).toBe(0)
    expect(runsOf(2026, 8)[0].salary_push_status).toBe('success')
  })

  it('已归档的月份不动：归档后的结果是既成事实，不该被同步改写', async () => {
    insertArchivedRun(2026, 9)
    const collector = new SyncSalaryPeriodCollector()

    insertSalaryRow('uid-1', '2026', '9')
    await collector.note(db() as never, '在职工资', 'uid-1')
    await collector.flush(db() as never)

    expect(runsOf(2026, 9)[0].is_outdated).toBe(0)
  })

  it('已经是过期状态的报表保留原因，不被同步覆盖成新说法', async () => {
    insertRun(2026, 9, { is_outdated: 1, outdated_reason: '本地工资数据已修改，请重新生成报表' })
    const collector = new SyncSalaryPeriodCollector()

    insertSalaryRow('uid-1', '2026', '9')
    await collector.note(db() as never, '在职工资', 'uid-1')
    await collector.flush(db() as never)

    expect(runsOf(2026, 9)[0].outdated_reason).toBe('本地工资数据已修改，请重新生成报表')
  })

  it('不是三张工资表的变更不触发失效：人事信息改一行不会让报表作废', async () => {
    insertRun(2026, 9)
    const collector = new SyncSalaryPeriodCollector()

    expect(collector.tracks('人事信息')).toBe(false)
    await collector.note(db() as never, '人事信息', 'uid-1')
    await collector.flush(db() as never)

    expect(runsOf(2026, 9)[0].is_outdated).toBe(0)
  })

  it('期间值读不出来时保守全判：说不清影响范围就不能放过任何一张未归档报表', async () => {
    insertRun(2026, 8)
    insertRun(2026, 9)
    insertArchivedRun(2026, 7)
    const collector = new SyncSalaryPeriodCollector()

    insertSalaryRow('uid-1', '', '')
    await collector.note(db() as never, '在职工资', 'uid-1')
    await collector.flush(db() as never)

    expect(runsOf(2026, 8)[0].is_outdated).toBe(1)
    expect(runsOf(2026, 9)[0].is_outdated).toBe(1)
    // 已归档的依然不动。
    expect(runsOf(2026, 7)[0].is_outdated).toBe(0)
  })

  it('这一包里没有工资变更、也没有报表时什么都不改', async () => {
    insertRun(2026, 9)
    await new SyncSalaryPeriodCollector().flush(db() as never)

    expect(runsOf(2026, 9)[0].is_outdated).toBe(0)
    expect(runsOf(2026, 9)[0].salary_push_status).toBe('success')
  })

  it('退休工资、其他工资同样纳入', () => {
    const collector = new SyncSalaryPeriodCollector()
    expect(collector.tracks('在职工资')).toBe(true)
    expect(collector.tracks('退休工资')).toBe(true)
    expect(collector.tracks('其他工资')).toBe(true)
  })

  it('指纹与落库后的数据一致的报表保留：它就是按这份数据算的', async () => {
    insertSalaryRow('uid-1', '2026', '9', 200)
    insertRun(2026, 9, { fingerprint: fingerprintOf(row('uid-1', 200)) })
    const collector = new SyncSalaryPeriodCollector()

    await collector.note(db() as never, '在职工资', 'uid-1')
    await collector.flush(db() as never)

    expect(runsOf(2026, 9)[0].is_outdated).toBe(0)
    expect(runsOf(2026, 9)[0].salary_push_status).toBe('success')
  })

  it('指纹对不上的报表过期', async () => {
    insertSalaryRow('uid-1', '2026', '9', 200)
    insertRun(2026, 9, { fingerprint: fingerprintOf(row('uid-1', 100)) })
    const collector = new SyncSalaryPeriodCollector()

    await collector.note(db() as never, '在职工资', 'uid-1')
    await collector.flush(db() as never)

    expect(runsOf(2026, 9)[0].is_outdated).toBe(1)
  })

  it('收到的报表即使同包没有工资变更也要比指纹：对方生成时可能还没收到本机的改动', async () => {
    // 本机工资是 200，对方按 100 算的报表单独同步过来。
    insertSalaryRow('uid-1', '2026', '9', 200)
    insertRun(2026, 9, { sync_uid: 'run-A', fingerprint: fingerprintOf(row('uid-1', 100)) })
    const collector = new SyncSalaryPeriodCollector()

    collector.noteRun('monthly_payroll_runs', 'run-A')
    await collector.flush(db() as never)

    expect(runByUid('run-A').is_outdated).toBe(1)
  })

  it('收到的老报表（没有指纹）且同包没有工资变更：沿用原规则，不动', async () => {
    insertSalaryRow('uid-1', '2026', '9', 200)
    insertRun(2026, 9, { sync_uid: 'run-A' })
    const collector = new SyncSalaryPeriodCollector()

    collector.noteRun('monthly_payroll_runs', 'run-A')
    await collector.flush(db() as never)

    expect(runByUid('run-A').is_outdated).toBe(0)
  })
})

describe('salary_tables_fingerprint 列随统一同步过机器', () => {
  it('是同步业务列，不被当成路径列或本机列过滤掉', () => {
    expect(
      isSynchronizedBusinessColumn(
        { name: 'salary_tables_fingerprint', type: 'TEXT', notnull: 0, dflt_value: null, pk: 0 },
        { tableName: 'monthly_payroll_runs', hasFilePathColumns: true }
      )
    ).toBe(true)
  })

  it('同一份数据与读取顺序、空值写法无关，算出同一个指纹', () => {
    const a = computeSalaryTablesFingerprint(
      new Map([['在职工资', [{ ...row('uid-1', 100), 备注: null }, row('uid-2', 50)] as never]])
    )
    const b = computeSalaryTablesFingerprint(
      new Map([['在职工资', [row('uid-2', 50), { ...row('uid-1', 100), 备注: '' }] as never]])
    )
    expect(a).toBe(b)
  })
})

/**
 * 上面只证明收集器本身对；下面走真正的同步函数，证明两条写入路径都接上了，
 * 同步基础表用生产的 `ensureSyncSchema` 建。
 */
describe('同步写入路径', () => {
  const salaryRegistration = { tableName: '在职工资', hasFilePathColumns: false, keyWhitelistSplit: false }
  const runsRegistration = { tableName: 'monthly_payroll_runs', hasFilePathColumns: true, keyWhitelistSplit: false }

  function change(over: Partial<SyncChange> & Pick<SyncChange, 'operation'>): SyncChange {
    return {
      nodeId: 'nodeA',
      sequence: 1,
      tableName: '在职工资',
      syncUid: 'uid-1',
      baseRevision: 0,
      newRevision: 1,
      contentHash: '',
      ...over
    } as SyncChange
  }

  /** 本机已有、revision 已知的一行工资（对方的变更以它为基准才不算冲突）。 */
  function seedKnownSalaryRow(syncUid: string, pension: number, revision = 1): void {
    insertSalaryRow(syncUid, '2026', '9', pension)
    db()
      .prepare(`INSERT INTO sync_record_revisions (table_name, sync_uid, revision, content_hash, deleted, updated_at)
                VALUES ('在职工资', ?, ?, '', 0, '2026-09-01')`)
      .run(syncUid, revision)
  }

  function incomingRun(syncUid: string, fingerprint: string, sequence: number): SyncChange {
    return change({
      operation: 'insert',
      tableName: 'monthly_payroll_runs',
      syncUid,
      sequence,
      payload: {
        values: {
          year: 2026,
          month: 9,
          archived_at: null,
          is_outdated: 0,
          insurance_push_status: 'success',
          voucher_push_status: 'success',
          salary_push_status: 'success',
          salary_tables_fingerprint: fingerprint
        }
      }
    })
  }

  beforeEach(async () => {
    await ensureSyncSchema(db() as never)
    db().exec(`CREATE TABLE IF NOT EXISTS sync_table_registry (
      table_name TEXT PRIMARY KEY, sync_class TEXT NOT NULL, needs_review INTEGER NOT NULL DEFAULT 0,
      has_file_path_columns INTEGER NOT NULL DEFAULT 0, deprecated INTEGER NOT NULL DEFAULT 0,
      key_whitelist_split INTEGER NOT NULL DEFAULT 0, note TEXT, updated_at TEXT)`)
    db().exec(`INSERT INTO sync_table_registry (table_name, sync_class, has_file_path_columns)
               VALUES ('在职工资', 'sync', 0), ('monthly_payroll_runs', 'sync', 1)`)
  })

  describe('applyIncomingChanges', () => {
    it('收到对方新增的一行工资，本机老报表跟着过期、已推送的转待重推', async () => {
      insertRun(2026, 9)

      const result = await applyIncomingChanges(
        db() as never,
        {
          kind: 'incremental',
          changes: [
            change({
              operation: 'insert',
              payload: { values: { 证件号码: 'ID-1', 业务年度: '2026', 月份: '9', 养老保险缴费: 100 } }
            })
          ]
        } as never,
        [salaryRegistration, runsRegistration] as never,
        'nodeA'
      )

      expect(result.applied).toBe(1)
      const [run] = runsOf(2026, 9)
      expect(run.is_outdated).toBe(1)
      expect(run.outdated_reason).toContain('同步')
      expect(run.salary_push_status).toBe('needs-repush')
    })

    it('收到对方删除的一行工资，原期间照样判断（删之前就取好了期间）', async () => {
      seedKnownSalaryRow('uid-1', 100)
      insertRun(2026, 9)

      await applyIncomingChanges(
        db() as never,
        { kind: 'incremental', changes: [change({ operation: 'delete', baseRevision: 1, newRevision: 2 })] } as never,
        [salaryRegistration, runsRegistration] as never,
        'nodeA'
      )

      expect(db().prepare('SELECT COUNT(*) AS n FROM 在职工资').get()).toMatchObject({ n: 0 })
      expect(runsOf(2026, 9)[0].is_outdated).toBe(1)
    })

    it('同步包里只有非工资表的变更时，报表不动', async () => {
      db().exec('CREATE TABLE 人事信息 (id INTEGER PRIMARY KEY AUTOINCREMENT, sync_uid TEXT, 姓名 TEXT)')
      insertRun(2026, 9)

      await applyIncomingChanges(
        db() as never,
        {
          kind: 'incremental',
          changes: [change({ operation: 'insert', tableName: '人事信息', payload: { values: { 姓名: '张三' } } })]
        } as never,
        [{ tableName: '人事信息', hasFilePathColumns: false, keyWhitelistSplit: false }] as never,
        'nodeA'
      )

      expect(runsOf(2026, 9)[0].is_outdated).toBe(0)
    })

    it('对方改工资后当场生成报表、同包发来：新报表保留有效，本机按旧数据算的报表过期', async () => {
      // 本机：工资 100，按 100 生成的报表已推送。
      seedKnownSalaryRow('uid-1', 100)
      insertRun(2026, 9, { sync_uid: 'run-B', fingerprint: fingerprintOf(row('uid-1', 100)) })

      // 对方：改成 200，按 200 生成新报表，两者一起发来。
      await applyIncomingChanges(
        db() as never,
        {
          kind: 'incremental',
          changes: [
            change({
              operation: 'update',
              sequence: 1,
              baseRevision: 1,
              newRevision: 2,
              payload: { values: { 证件号码: 'ID-uid-1', 业务年度: '2026', 月份: '9', 养老保险缴费: 200 } }
            }),
            incomingRun('run-A', fingerprintOf(row('uid-1', 200)), 2)
          ]
        } as never,
        [salaryRegistration, runsRegistration] as never,
        'nodeA'
      )

      expect(db().prepare('SELECT 养老保险缴费 AS v FROM 在职工资').get()).toMatchObject({ v: 200 })
      const fresh = runByUid('run-A')
      expect(fresh.is_outdated).toBe(0)
      expect(fresh.salary_push_status).toBe('success')
      const stale = runByUid('run-B')
      expect(stale.is_outdated).toBe(1)
      expect(stale.salary_push_status).toBe('needs-repush')
    })

    it('同包里的工资变更因冲突没落库：对方的新报表对不上本机数据，过期', async () => {
      // 本机也改过这一行（revision 2），对方的变更以 revision 1 为基准 → 冲突，不落库。
      seedKnownSalaryRow('uid-1', 150, 2)
      insertRun(2026, 9, { sync_uid: 'run-B', fingerprint: fingerprintOf(row('uid-1', 150)) })

      const result = await applyIncomingChanges(
        db() as never,
        {
          kind: 'incremental',
          changes: [
            change({
              operation: 'update',
              sequence: 1,
              baseRevision: 1,
              newRevision: 2,
              payload: { values: { 证件号码: 'ID-uid-1', 业务年度: '2026', 月份: '9', 养老保险缴费: 200 } }
            }),
            incomingRun('run-A', fingerprintOf(row('uid-1', 200)), 2)
          ]
        } as never,
        [salaryRegistration, runsRegistration] as never,
        'nodeA'
      )

      expect(result.conflicts).toBe(1)
      expect(runByUid('run-A').is_outdated).toBe(1)
      // 本机数据没变，本机按它算的报表仍然有效。
      expect(runByUid('run-B').is_outdated).toBe(0)
    })
  })

  describe('resolveUnifiedSyncConflict：采用对方', () => {
    function openConflict(pension: number): number {
      const incoming = change({
        operation: 'update',
        baseRevision: 1,
        newRevision: 2,
        payload: { values: { 证件号码: 'ID-uid-1', 业务年度: '2026', 月份: '9', 养老保险缴费: pension } }
      })
      const result = db()
        .prepare(`INSERT INTO sync_conflicts
                    (table_name, sync_uid, source_node_id, sequence, base_revision, local_revision,
                     incoming_payload_json, local_payload_json, status, created_at)
                  VALUES ('在职工资', 'uid-1', 'nodeA', 1, 1, 2, ?, 'null', 'open', '2026-09-20')`)
        .run(JSON.stringify(incoming))
      return Number(result.lastInsertRowid)
    }

    it('工资换成对方的之后，本机按旧数据生成的报表过期、已推送的转待重推', async () => {
      seedKnownSalaryRow('uid-1', 100, 2)
      insertRun(2026, 9, { sync_uid: 'run-B', fingerprint: fingerprintOf(row('uid-1', 100)) })
      const conflictId = openConflict(200)

      await resolveUnifiedSyncConflict(db() as never, conflictId, 'take-peer')

      expect(db().prepare('SELECT 养老保险缴费 AS v FROM 在职工资').get()).toMatchObject({ v: 200 })
      const stale = runByUid('run-B')
      expect(stale.is_outdated).toBe(1)
      expect(stale.outdated_reason).toContain('同步')
      expect(stale.salary_push_status).toBe('needs-repush')
      expect(db().prepare('SELECT status FROM sync_conflicts WHERE id = ?').get(conflictId)).toMatchObject({
        status: 'took-peer'
      })
    })

    it('老报表没有指纹时同样过期', async () => {
      seedKnownSalaryRow('uid-1', 100, 2)
      insertRun(2026, 9, { sync_uid: 'run-B' })

      await resolveUnifiedSyncConflict(db() as never, openConflict(200), 'take-peer')

      expect(runByUid('run-B').is_outdated).toBe(1)
    })

    it('对方的值恰好与本机相同：报表仍对得上，不误判', async () => {
      seedKnownSalaryRow('uid-1', 100, 2)
      insertRun(2026, 9, { sync_uid: 'run-B', fingerprint: fingerprintOf(row('uid-1', 100)) })

      await resolveUnifiedSyncConflict(db() as never, openConflict(100), 'take-peer')

      expect(runByUid('run-B').is_outdated).toBe(0)
    })
  })

  describe('R-GZ-20261017-02 最终补扣同步后的独立月报失效', () => {
    const unit = '虚构甲学校'
    const person = 'fixture-person'
    const salaryFingerprint = () => fingerprintOf(row('uid-1', 100))
    const finalResult = (over: Partial<InsuranceFinalResult> = {}): InsuranceFinalResult => ({
      key: 'final-1', unitKey: `fixture|${unit}`, idCard: person, name: '虚构人员', executionMonth: '2026-09',
      details: [{ month: '2026-08', field: '养老保险缴费', amount: 30, historyDeducted: 10 }],
      amount: 30, status: 'scheduled', createdAt: '2026-09-10T00:00:00Z', evidence: '虚构依据', ...over
    })
    function report(results: InsuranceFinalResult[], owned: InsuranceFinalResult[] = [], month = 9): InsuranceSnapshot {
      const snapshot = overlayInsuranceBackpay({ ok: true, message: '', sheets: [] }, results, `2026-${String(month).padStart(2, '0')}`)
      if (owned.length) snapshot.insuranceFinalResults = owned
      return snapshot
    }
    function seedRun(uid: string, snapshot: InsuranceSnapshot, over: { unit?: string; month?: number; revision?: number; archived?: boolean } = {}): void {
      insertRun(2026, over.month ?? 9, { sync_uid: uid, fingerprint: salaryFingerprint() })
      db().prepare('UPDATE monthly_payroll_runs SET unit_full_name=?, report_snapshot=?, payroll_backpay_path=?, archived_at=? WHERE sync_uid=?')
        .run(over.unit ?? unit, JSON.stringify(snapshot), 'fixture-old-backpay.xls', over.archived ? '2026-09-30' : null, uid)
      db().prepare(`INSERT INTO sync_record_revisions (table_name,sync_uid,revision,content_hash,deleted,updated_at)
        VALUES ('monthly_payroll_runs',?,?, '',0,'2026-09-10')`).run(uid, over.revision ?? 1)
    }
    function updateOwner(snapshot: InsuranceSnapshot, over: Partial<SyncChange> = {}): SyncChange {
      return change({ operation: 'update', tableName: 'monthly_payroll_runs', syncUid: 'owner-A',
        baseRevision: 1, newRevision: 2, payload: { values: { report_snapshot: JSON.stringify(snapshot) } }, ...over })
    }
    function receive(changes: SyncChange[]) {
      return applyIncomingChanges(db() as never, { kind: 'incremental', changes } as never, [salaryRegistration, runsRegistration] as never, 'nodeA')
    }
    function incomingInsuranceRun(uid: string, snapshot: InsuranceSnapshot, sequence: number): SyncChange {
      const incoming = incomingRun(uid, salaryFingerprint(), sequence)
      const payload = incoming.payload as { values: Record<string, unknown> }
      payload.values.unit_full_name = unit
      payload.values.report_snapshot = JSON.stringify(snapshot)
      return incoming
    }
    beforeEach(() => insertSalaryRow('uid-1', '2026', '9', 100))

    it('只收到新增最终补扣，三表指纹未变，本机旧月报仍须重新生成', async () => {
      seedRun('run-B', report([]))
      const incoming = incomingInsuranceRun('owner-A', report([], [finalResult()]), 1)
      expect((await receive([incoming])).applied).toBe(1)
      expect(runByUid('run-B').is_outdated).toBe(1)
      expect(runByUid('run-B').outdated_reason).toContain('补扣')
      expect(runByUid('run-B').salary_push_status).toBe('needs-repush')
      expect(runByUid('run-B').salary_tables_fingerprint).toBe(salaryFingerprint())
    })

    it.each(['cancel', 'remove', 'delete'] as const)('%s 最终补扣后，另一 UID 的旧补扣月报失效', async action => {
      const scheduled = finalResult()
      seedRun('owner-A', report([scheduled], [scheduled]))
      seedRun('run-B', report([scheduled]))
      const cancelled = finalResult({ status: 'cancelled', cancelledAt: '2026-09-20T00:00:00Z' })
      const incoming = action === 'delete'
        ? updateOwner(report([]), { operation: 'delete', payload: null })
        : updateOwner(report([], action === 'cancel' ? [cancelled] : []))
      await receive([incoming])
      expect(runByUid('run-B').is_outdated).toBe(1)
      expect(runByUid('run-B').salary_push_status).toBe('needs-repush')
      // 同步只使旧报告失效，不把原快照的历史输出偷偷重写。
      const stored = JSON.parse(String(db().prepare('SELECT report_snapshot FROM monthly_payroll_runs WHERE sync_uid=?').get('run-B').report_snapshot))
      expect(stored.insuranceOutputAmounts).toEqual({ [person]: -30 })
    })

    it('执行期改变同时核对原期间与新期间，外单位、其他期间和归档记录不受影响', async () => {
      const scheduled = finalResult()
      seedRun('owner-A', report([scheduled], [scheduled]))
      seedRun('old-month', report([scheduled]))
      seedRun('new-month', report([], [], 10), { month: 10 })
      seedRun('other-month', report([], [], 8), { month: 8 })
      seedRun('other-unit', report([scheduled]), { unit: '虚构乙学校' })
      seedRun('archived', report([scheduled]), { archived: true })
      await receive([updateOwner(report([], [finalResult({ executionMonth: '2026-10' })]))])
      expect(runByUid('old-month').is_outdated).toBe(1)
      expect(runByUid('new-month').is_outdated).toBe(1)
      for (const uid of ['other-month', 'other-unit', 'archived']) {
        expect(runByUid(uid).is_outdated).toBe(0)
        expect(runByUid(uid).salary_push_status).toBe('success')
      }
    })

    it.each(['scheduled', 'cancelled'] as const)('同包 %s 的新报告先到，最终落库后与补扣一致则保留有效', async status => {
      const initial = finalResult()
      seedRun('owner-A', report([initial], [initial]))
      seedRun('run-B', status === 'scheduled' ? report([]) : report([initial]))
      const result = finalResult({ status })
      const fresh = report([result])
      await receive([
        incomingInsuranceRun('fresh-A', fresh, 1),
        updateOwner(report([result], [result]), { sequence: 2 })
      ])
      expect(runByUid('run-B').is_outdated).toBe(1)
      expect(runByUid('fresh-A').is_outdated).toBe(0)
      expect(runByUid('fresh-A').salary_push_status).toBe('success')
      const stored = db().prepare('SELECT report_snapshot FROM monthly_payroll_runs WHERE sync_uid=?').get('fresh-A').report_snapshot
      expect(stored).toBe(JSON.stringify(fresh))
    })

    it('最终结果未变时保留现有月报，正常推送的刷新仍能复用相同输出', async () => {
      const scheduled = finalResult()
      const local = report([scheduled])
      seedRun('owner-A', report([scheduled], [scheduled]))
      seedRun('run-B', local)
      await receive([updateOwner(report([scheduled], [scheduled]))])
      expect(runByUid('run-B').is_outdated).toBe(0)
      expect(await refreshInsuranceBackpaySnapshot(runByUid('run-B').id, unit, 2026, 9, local)).toEqual(local)
      expect(db().prepare('SELECT payroll_backpay_path FROM monthly_payroll_runs WHERE sync_uid=?').get('run-B').payroll_backpay_path).toBe('fixture-old-backpay.xls')
    })

    it('取消结果尚未解决冲突时，新收到的取消版报告不能覆盖本机仍然有效的安排', async () => {
      const scheduled = finalResult()
      seedRun('owner-A', report([scheduled], [scheduled]), { revision: 2 })
      seedRun('run-B', report([scheduled]))
      const cancelled = finalResult({ status: 'cancelled' })
      const received = await receive([
        updateOwner(report([], [cancelled])),
        incomingInsuranceRun('fresh-A', report([]), 2)
      ])
      expect(received.conflicts).toBe(1)
      expect(runByUid('run-B').is_outdated).toBe(0)
      expect(runByUid('fresh-A').is_outdated).toBe(1)
      const conflict = db().prepare("SELECT id FROM sync_conflicts WHERE status='open'").get()
      await resolveUnifiedSyncConflict(db() as never, Number(conflict.id), 'take-peer')
      expect(runByUid('run-B').is_outdated).toBe(1)
      expect(runByUid('run-B').salary_push_status).toBe('needs-repush')
    })

    it('已输出补扣格被手工改动时保持同步可完成，受影响报告明确失效', async () => {
      const scheduled = finalResult()
      seedRun('owner-A', report([scheduled], [scheduled]))
      const edited = report([scheduled])
      edited.sheets.find(sheet => sheet.name === '补发工资')!.rows[0][23] = -40
      seedRun('run-B', edited)
      const received = await receive([updateOwner(report([], [finalResult({ status: 'cancelled' })]))])
      expect(received.applied).toBe(1)
      expect(runByUid('run-B').is_outdated).toBe(1)
    })
  })
})

describe('生成报表时记下三张表指纹', () => {
  beforeEach(() => {
    // persist 的 INSERT 用到的列全部建上，其余同步列无关。
    db().exec('DROP TABLE monthly_payroll_runs')
    db().exec(`CREATE TABLE monthly_payroll_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT, sync_uid TEXT, year INTEGER NOT NULL, month INTEGER NOT NULL,
      unit_full_name TEXT, active_count INTEGER, survivor_count INTEGER, retired_housing_count INTEGER,
      salary_total REAL, withholding_total REAL, tax_total REAL, actual_pay REAL,
      active_actual_pay REAL, survivor_actual_pay REAL, retired_housing_actual_pay REAL, retired_housing REAL,
      source_salary_path TEXT, source_social_path TEXT, source_tax_path TEXT,
      insurance_import_path TEXT, voucher_import_path TEXT, salary_import_path TEXT, payroll_backpay_path TEXT,
      retired_salary_import_path TEXT, retired_backpay_path TEXT, push_file_results TEXT,
      report_fingerprint TEXT, tax_field TEXT, data_source_mode TEXT, report_snapshot TEXT,
      quota_match_local_summary TEXT, salary_tables_fingerprint TEXT,
      archived_at TEXT, is_outdated INTEGER NOT NULL DEFAULT 0, outdated_at TEXT, outdated_reason TEXT,
      insurance_push_status TEXT, voucher_push_status TEXT, salary_push_status TEXT)`)
  })

  const payload = {
    year: 2026,
    month: 9,
    unitFullName: '测试单位',
    activeCount: 1,
    survivorCount: 0,
    retiredHousingCount: 0,
    salaryTotal: 100,
    withholdingTotal: 0,
    taxTotal: 0,
    actualPay: 100,
    activeActualPay: 100,
    survivorActualPay: 0,
    retiredHousingActualPay: 0,
    retiredHousing: 0,
    sourceSalaryPath: null,
    sourceSocialPath: null,
    sourceTaxPath: null,
    insuranceImportPath: null,
    voucherImportPath: null,
    salaryImportPath: null,
    payrollBackpayPath: null,
    reportFingerprint: 'report-1',
    taxField: null,
    dataSourceMode: 'salary-workbook',
    reportSnapshot: null,
    quotaMatchLocalSummary: null
  }

  it('新生成的报表记录带上指纹，同步后另一台才能据此判断', async () => {
    await persistMonthlyPayrollRun(payload as never, { salaryTablesFingerprint: 'fp-1' })

    expect(db().prepare('SELECT salary_tables_fingerprint AS fp FROM monthly_payroll_runs').get()).toMatchObject({
      fp: 'fp-1'
    })
  })

  it('「报表无变化、沿用上次结果」时补记指纹；已经相同就不再写，免得平白产生同步变更', async () => {
    await persistMonthlyPayrollRun(payload as never)
    const { id } = db().prepare('SELECT id FROM monthly_payroll_runs').get() as { id: number }

    await recordRunSalaryTablesFingerprint(id, 'fp-2')
    expect(db().prepare('SELECT salary_tables_fingerprint AS fp FROM monthly_payroll_runs').get()).toMatchObject({
      fp: 'fp-2'
    })

    db().exec(`CREATE TEMP TRIGGER count_updates AFTER UPDATE ON monthly_payroll_runs
               BEGIN INSERT INTO temp_updates VALUES (1); END`)
    db().exec('CREATE TEMP TABLE temp_updates (n INTEGER)')
    await recordRunSalaryTablesFingerprint(id, 'fp-2')
    expect(db().prepare('SELECT COUNT(*) AS n FROM temp_updates').get()).toMatchObject({ n: 0 })
  })
})
