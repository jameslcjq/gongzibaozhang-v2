import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ db: undefined as DatabaseSync | undefined }))

vi.mock('../../src/main/db/connection', () => ({
  getDatabase: async () => state.db,
  all: async (_db: unknown, sql: string, params: unknown[] = []) => state.db!.prepare(sql).all(...params),
  get: async (_db: unknown, sql: string, params: unknown[] = []) => state.db!.prepare(sql).get(...params),
  run: async (_db: unknown, sql: string, params: unknown[] = []) => { state.db!.prepare(sql).run(...params) },
  runWithLastId: async (_db: unknown, sql: string, params: unknown[] = []) => {
    const result = state.db!.prepare(sql).run(...params)
    return { lastId: Number(result.lastInsertRowid), changes: result.changes }
  },
  refreshAllPersonnelStatuses: async () => undefined
}))
vi.mock('../../src/main/services/worksheetTable', () => ({
  getWorksheetByName: (name: string) => ({ worksheetId: name, name, fields: [] }),
  tableNameOf: (worksheet: { name: string }) => `"${worksheet.name}"`,
  findColumnByName: (_worksheet: unknown, name: string) => name,
  tryFindColumnByName: () => undefined
}))
vi.mock('../../src/main/db/schema', () => ({
  quoteIdentifier: (name: string) => `"${name}"`,
  getWorksheetLocalColumns: () => ['业务年度', '月份'].map(name => ({ columnName: name, field: { name } }))
}))
vi.mock('../../src/main/services/monthly-payroll/invalidateWorksheetPayrollRuns', () => ({
  invalidateWorksheetPayrollRuns: vi.fn(async () => 0)
}))

import {
  previewActiveRetirementRevert,
  revertActiveRetirement
} from '../../src/main/services/activeRetirementTransfer'
import { invalidateWorksheetPayrollRuns } from '../../src/main/services/monthly-payroll/invalidateWorksheetPayrollRuns'

beforeEach(() => {
  vi.clearAllMocks()
  state.db = new DatabaseSync(':memory:')
  state.db.exec(`
    CREATE TABLE operation_batches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sync_uid TEXT,
      kind TEXT,
      target_type TEXT,
      target_name TEXT,
      reason TEXT,
      meta_json TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE record_change_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      batch_id INTEGER,
      table_name TEXT,
      worksheet_name TEXT,
      record_id INTEGER,
      action TEXT,
      before_values TEXT,
      after_values TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE "在职工资" (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sync_uid TEXT,
      姓名 TEXT,
      证件号码 TEXT,
      业务年度 TEXT DEFAULT '2026',
      月份 TEXT DEFAULT '9',
      md_created_at TEXT,
      md_updated_at TEXT
    );
    CREATE TABLE "退休工资" (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sync_uid TEXT,
      姓名 TEXT,
      证件号码 TEXT,
      业务年度 TEXT DEFAULT '2026',
      月份 TEXT DEFAULT '9',
      md_created_at TEXT,
      md_updated_at TEXT
    );
    CREATE TABLE "其他工资" (id INTEGER PRIMARY KEY, 业务年度 TEXT, 月份 TEXT);
  `)
  state.db.prepare(`INSERT INTO operation_batches
    (id,sync_uid,kind,target_type,target_name,reason,meta_json) VALUES (?,?,?,?,?,?,?)`).run(
      20,
      'batch-A',
      'worksheet.retire-active-employee',
      'worksheet',
      '在职工资->退休工资',
      '测试',
      JSON.stringify({
        idCard: 'TARGET-ID',
        name: '目标人员',
        activeRecordIds: [1],
        insertedRetiredIds: [5],
        insertedRetiredSyncUids: ['retired-target'],
        batches: ['001']
      })
    )
  state.db.prepare(`INSERT INTO record_change_logs
    (batch_id,table_name,worksheet_name,record_id,action,before_values) VALUES (?,?,?,?,?,?)`).run(
      20,
      '在职工资',
      '在职工资',
      1,
      'delete',
      JSON.stringify({ id: 1, sync_uid: 'active-target', 姓名: '目标人员', 证件号码: 'TARGET-ID', 业务年度: '2026', 月份: '9' })
    )
  state.db.prepare('INSERT INTO "退休工资" (id,sync_uid,姓名,证件号码,md_created_at,md_updated_at) VALUES (?,?,?,?,?,?)')
    .run(5, 'retired-other', '其他人员', 'OTHER-ID', 'same', 'same')
  state.db.prepare('INSERT INTO "退休工资" (id,sync_uid,姓名,证件号码,md_created_at,md_updated_at) VALUES (?,?,?,?,?,?)')
    .run(99, 'retired-target', '目标人员', 'TARGET-ID', 'same', 'same')
})

afterEach(() => state.db?.close())

describe('R-GZ-20261013-22 跨机撤销转退休', () => {
  it('按 sync_uid 删除目标退休行，不使用原机整数 id', async () => {
    const preview = await previewActiveRetirementRevert(20)
    expect(preview).toMatchObject({ canRevert: true, retiredRowsToDelete: 1 })

    const result = await revertActiveRetirement(20)
    expect(result).toMatchObject({ restoredActiveRows: 1, deletedRetiredRows: 1 })
    expect(state.db!.prepare('SELECT sync_uid,证件号码 FROM "退休工资" ORDER BY id').all())
      .toEqual([{ sync_uid: 'retired-other', 证件号码: 'OTHER-ID' }])
    expect(state.db!.prepare('SELECT sync_uid,证件号码 FROM "在职工资"').get())
      .toMatchObject({ sync_uid: 'active-target', 证件号码: 'TARGET-ID' })
  })
  it('R-GZ-20261013-22 原机数字 ID 被别人占用时分配本机 ID，留痕和报表失效指向恢复的本人', async () => {
    state.db!.prepare('INSERT INTO "在职工资"(id,sync_uid,姓名,证件号码) VALUES(?,?,?,?)')
      .run(1, 'active-other', '另一在职人员', 'ACTIVE-OTHER-ID')
    expect(await revertActiveRetirement(20)).toMatchObject({ restoredActiveRows: 1, conflictActiveRows: 0, deletedRetiredRows: 1 })
    const restored = state.db!.prepare('SELECT id,证件号码 FROM "在职工资" WHERE sync_uid=?').get('active-target')!
    expect(restored.id).not.toBe(1)
    expect(restored.证件号码).toBe('TARGET-ID')
    expect(state.db!.prepare('SELECT sync_uid FROM "在职工资" WHERE id=1').get()).toEqual({ sync_uid: 'active-other' })
    expect(state.db!.prepare("SELECT record_id FROM record_change_logs WHERE action='restore'").get())
      .toEqual({ record_id: restored.id })
    expect(invalidateWorksheetPayrollRuns).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ name: '在职工资' }), '"id" = ?', [restored.id])
  })
  it('R-GZ-20261013-22 在职稳定身份已经存在时整批拒绝，不能先删除退休行', async () => {
    state.db!.exec('CREATE UNIQUE INDEX active_uid ON "在职工资"(sync_uid)')
    state.db!.prepare('INSERT INTO "在职工资"(id,sync_uid,姓名,证件号码) VALUES(?,?,?,?)')
      .run(7, 'active-target', '已存在目标', 'TARGET-ID')
    await expect(revertActiveRetirement(20)).rejects.toThrow()
    expect(state.db!.prepare('SELECT id FROM "退休工资" WHERE sync_uid=?').get('retired-target')).toEqual({ id: 99 })
    expect(state.db!.prepare('SELECT COUNT(*) n FROM operation_batches').get()!.n).toBe(1)
  })
  it('R-GZ-20261013-22 后一条删除快照无法恢复时回滚前一条恢复及撤销留痕', async () => {
    state.db!.prepare(`INSERT INTO record_change_logs(batch_id,table_name,worksheet_name,record_id,action,before_values)
      VALUES(20,'在职工资','在职工资',2,'delete','{}')`).run()
    await expect(revertActiveRetirement(20)).rejects.toThrow('快照')
    expect(state.db!.prepare('SELECT COUNT(*) n FROM "在职工资"').get()!.n).toBe(0)
    expect(state.db!.prepare('SELECT id FROM "退休工资" WHERE sync_uid=?').get('retired-target')).toEqual({ id: 99 })
    expect(state.db!.prepare('SELECT COUNT(*) n FROM operation_batches').get()!.n).toBe(1)
    expect(state.db!.prepare("SELECT COUNT(*) n FROM record_change_logs WHERE action='restore'").get()!.n).toBe(0)
  })
  it('R-GZ-20261013-22 旧在职快照缺少稳定身份时明确拒绝而不猜原机行号', async () => {
    state.db!.prepare('UPDATE record_change_logs SET before_values=? WHERE batch_id=20')
      .run(JSON.stringify({ id: 1, 姓名: '目标人员', 证件号码: 'TARGET-ID', 业务年度: '2026', 月份: '9' }))
    await expect(revertActiveRetirement(20)).rejects.toThrow('稳定身份')
    expect(state.db!.prepare('SELECT id FROM "退休工资" WHERE sync_uid=?').get('retired-target')).toEqual({ id: 99 })
    expect(state.db!.prepare('SELECT COUNT(*) n FROM "在职工资"').get()!.n).toBe(0)
  })
})

describe('R-GZ-20261013-43 退休撤销必须遵守三张工资表当前期间', () => {
  it('R-GZ-20261013-43 预览之后月结推进，直接执行仍拒绝恢复旧月并保留退休工资', async () => {
    expect((await previewActiveRetirementRevert(20)).canRevert).toBe(true)
    state.db!.exec('UPDATE "退休工资" SET 月份=10')
    const preview = await previewActiveRetirementRevert(20)
    expect(preview.canRevert).toBe(false)
    expect(preview.message).toContain('跨月')
    await expect(revertActiveRetirement(20)).rejects.toThrow('跨月')
    expect(state.db!.prepare('SELECT COUNT(*) n FROM "在职工资"').get()!.n).toBe(0)
    expect(state.db!.prepare('SELECT COUNT(*) n FROM "退休工资"').get()!.n).toBe(2)
    expect(state.db!.prepare('SELECT COUNT(*) n FROM operation_batches').get()!.n).toBe(1)
  })
  it('R-GZ-20261013-43 当前三表已经混月时不再恢复快照', async () => {
    state.db!.exec('UPDATE "退休工资" SET 月份=10 WHERE id=99')
    await expect(revertActiveRetirement(20)).rejects.toThrow('多个月份')
    expect(state.db!.prepare('SELECT COUNT(*) n FROM "退休工资"').get()!.n).toBe(2)
  })
  it('R-GZ-20261013-43 旧快照缺少期间时明确拒绝', async () => {
    state.db!.prepare('UPDATE record_change_logs SET before_values=? WHERE batch_id=20')
      .run(JSON.stringify({ id: 1, sync_uid: 'active-target', 姓名: '目标人员', 证件号码: 'TARGET-ID' }))
    await expect(revertActiveRetirement(20)).rejects.toThrow('期间')
    expect(state.db!.prepare('SELECT COUNT(*) n FROM "退休工资"').get()!.n).toBe(2)
  })
  it('R-GZ-20261013-43 三表全空时仍允许恢复一个有效期间，不新增自然月限制', async () => {
    state.db!.exec('DELETE FROM "退休工资"')
    expect(await revertActiveRetirement(20)).toMatchObject({ restoredActiveRows: 1, deletedRetiredRows: 0 })
    expect(state.db!.prepare('SELECT 业务年度,月份 FROM "在职工资"').get()).toEqual({ 业务年度: '2026', 月份: '9' })
  })
})
