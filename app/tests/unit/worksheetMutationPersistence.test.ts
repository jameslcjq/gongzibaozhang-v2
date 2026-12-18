import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ db: undefined as DatabaseSync | undefined }))
vi.mock('../../src/main/db/connection', () => ({
  getDatabase: async () => state.db,
  refreshAllPersonnelStatuses: async () => undefined,
  all: async (_db: unknown, sql: string, params: any[] = []) => state.db!.prepare(sql).all(...params),
  get: async (_db: unknown, sql: string, params: any[] = []) => state.db!.prepare(sql).get(...params),
  run: async (_db: unknown, sql: string, params: any[] = []) => { state.db!.prepare(sql).run(...params) },
  runWithLastId: async (_db: unknown, sql: string, params: any[] = []) => {
    const result = state.db!.prepare(sql).run(...params)
    return { lastId: Number(result.lastInsertRowid), changes: result.changes }
  }
}))
vi.mock('../../src/main/db/metadata', () => ({ readWorksheetMetadata: () => [] }))
vi.mock('../../src/main/db/schema', () => ({
  quoteIdentifier: (name: string) => `"${name}"`,
  getWorksheetLocalColumns: () => ['业务年度', '月份', '岗位工资'].map(name => ({ columnName: name, field: { name } }))
}))
vi.mock('../../src/main/services/worksheetTable', () => ({
  getWorksheetById: (name: string) => ({ name, worksheetId: name }),
  getWorksheetByName: (name: string) => ({ name, worksheetId: name }),
  tableNameOf: (worksheet: { name: string }) => `"${worksheet.name}"`
}))
vi.mock('../../src/main/services/personnelStatus', () => ({
  isPersonnelStatusSourceWorksheet: () => false,
  isPersonnelStatusTargetWorksheet: () => false,
  getPersonnelStatusViewCondition: () => undefined
}))
vi.mock('../../src/main/services/monthly-payroll/monthlyPayrollSettings', () => ({ readMonthlyPayrollSettings: async () => ({}) }))
vi.mock('../../src/main/services/monthly-payroll/integratedPayrollRules', () => ({
  applyIntegratedComputedFieldsForUpdate: async () => undefined,
  applyIntegratedComputedFieldsToRows: () => undefined
}))
import { createRecord, updateRecord, deleteRecord, deleteRecords, clearWorksheet, wipeAllWorksheetData } from '../../src/main/services/worksheetRecords'
import { restoreRecycleBinBatch } from '../../src/main/services/operationLog'

beforeEach(() => {
  state.db = new DatabaseSync(':memory:')
  state.db.exec(`
    CREATE TABLE monthly_payroll_runs(id INTEGER PRIMARY KEY,year INTEGER,month INTEGER,archived_at TEXT,
      is_outdated INTEGER DEFAULT 0,outdated_at TEXT,outdated_reason TEXT,
      salary_push_status TEXT DEFAULT 'success',insurance_push_status TEXT DEFAULT 'success',voucher_push_status TEXT DEFAULT 'pending');
    INSERT INTO monthly_payroll_runs(id,year,month,archived_at) VALUES (1,2026,9,NULL),(2,2026,10,NULL),(3,2026,9,'archived');
    CREATE TABLE app_settings(key TEXT PRIMARY KEY,value TEXT);
    CREATE TABLE operation_batches(id INTEGER PRIMARY KEY,kind TEXT,target_type TEXT,target_name TEXT,reason TEXT,meta_json TEXT,created_at TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE record_change_logs(id INTEGER PRIMARY KEY,batch_id INTEGER,table_name TEXT,worksheet_name TEXT,record_id INTEGER,action TEXT,before_values TEXT,after_values TEXT,created_at TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE import_batch_rows(batch_id INTEGER,worksheet_name TEXT,record_id INTEGER);
  `)
  for (const name of ['在职工资', '退休工资', '其他工资', '人事信息']) {
    state.db.exec(`CREATE TABLE "${name}"(id INTEGER PRIMARY KEY,"业务年度" TEXT,"月份" TEXT,"岗位工资" REAL,md_created_at TEXT,md_updated_at TEXT);
      INSERT INTO "${name}"(id,"业务年度","月份","岗位工资") VALUES(1,'2026','9',1000);`)
  }
})
afterEach(() => state.db?.close())
const run = (id = 1) => state.db!.prepare('SELECT * FROM monthly_payroll_runs WHERE id=?').get(id)!

describe('手工工资变更与报表状态同事务保存', () => {
  it.each(['在职工资', '退休工资', '其他工资'])('%s 修改后旧报表失效，归档和其他月份不动', async name => {
    await updateRecord(name, 1, { 岗位工资: 2000 })
    expect(run()).toMatchObject({ is_outdated: 1, salary_push_status: 'needs-repush', insurance_push_status: 'needs-repush', voucher_push_status: 'pending' })
    expect(run(2).is_outdated).toBe(0)
    expect(run(3).is_outdated).toBe(0)
  })
  it('改期间同时失效原月与目标月', async () => {
    await updateRecord('在职工资', 1, { 月份: '10' })
    expect([run().is_outdated, run(2).is_outdated]).toEqual([1, 1])
  })
  it.each(['create', 'delete', 'delete-many', 'clear'])('%s 同样使受影响月份失效', async action => {
    if (action === 'create') await createRecord('在职工资', { 业务年度: '2026', 月份: '9', 岗位工资: 500 })
    if (action === 'delete') await deleteRecord('在职工资', 1)
    if (action === 'delete-many') await deleteRecords('在职工资', [1])
    if (action === 'clear') await clearWorksheet('在职工资')
    expect(run().is_outdated).toBe(1)
    expect(run(2).is_outdated).toBe(0)
  })
  it('不存在的记录和非工资表不会使工资报表失效', async () => {
    await updateRecord('在职工资', 999, { 岗位工资: 2000 })
    await updateRecord('人事信息', 1, { 岗位工资: 2000 })
    expect(run().is_outdated).toBe(0)
  })
  it('失效标记失败则工资修改也回滚', async () => {
    state.db!.exec("CREATE TRIGGER reject_outdated BEFORE UPDATE ON monthly_payroll_runs BEGIN SELECT RAISE(ABORT,'模拟写入失败'); END")
    await expect(updateRecord('在职工资', 1, { 岗位工资: 2000 })).rejects.toThrow('模拟写入失败')
    expect(state.db!.prepare('SELECT "岗位工资" AS pay FROM "在职工资"').get()!.pay).toBe(1000)
    expect(run().is_outdated).toBe(0)
  })
  it('工资写入失败则失效标记也回滚', async () => {
    state.db!.exec(`CREATE TRIGGER reject_salary BEFORE UPDATE ON "在职工资" BEGIN SELECT RAISE(ABORT,'模拟工资失败'); END`)
    await expect(updateRecord('在职工资', 1, { 岗位工资: 2000 })).rejects.toThrow('模拟工资失败')
    expect(run().is_outdated).toBe(0)
  })
  it('从回收站恢复工资后，同月旧报表失效', async () => {
    await clearWorksheet('在职工资')
    const batch = state.db!.prepare("SELECT id FROM operation_batches WHERE kind='worksheet.clear' ORDER BY id DESC LIMIT 1").get() as { id: number }
    state.db!.exec(`UPDATE monthly_payroll_runs SET is_outdated=0,outdated_at=NULL,outdated_reason=NULL,salary_push_status='success',insurance_push_status='success',voucher_push_status='pending'`)
    const restored = await restoreRecycleBinBatch(batch.id)
    expect(restored.restoredRows).toBe(1)
    expect(run()).toMatchObject({ is_outdated: 1, salary_push_status: 'needs-repush', insurance_push_status: 'needs-repush' })
    expect(run(2).is_outdated).toBe(0)
  })

  it.each(['another-installation', ''])('R-GZ-20261013-21: foreign or missing origin %s cannot restore local rows', async origin => {
    await clearWorksheet('在职工资')
    const batch = state.db!.prepare("SELECT id FROM operation_batches WHERE kind='worksheet.clear' ORDER BY id DESC LIMIT 1").get() as { id: number }
    state.db!.prepare('UPDATE operation_batches SET meta_json=? WHERE id=?').run(JSON.stringify({ restoreOrigin: origin }), batch.id)
    await expect(restoreRecycleBinBatch(batch.id)).rejects.toThrow('原实例')
    expect(state.db!.prepare('SELECT COUNT(*) n FROM "在职工资"').get()!.n).toBe(0)
    const { isSyncableSettingKey } = await import('../../src/shared/sync/appSettingsPolicy')
    expect(isSyncableSettingKey('local.recycle-origin')).toBe(false)
  })

  it('回收站旧月工资不能混入当前三张工资表', async () => {
    await clearWorksheet('在职工资')
    const batch = state.db!.prepare("SELECT id FROM operation_batches WHERE kind='worksheet.clear' ORDER BY id DESC LIMIT 1").get() as { id: number }
    state.db!.exec(`UPDATE "退休工资" SET "业务年度"='2026',"月份"='10'; UPDATE "其他工资" SET "业务年度"='2026',"月份"='10';`)

    await expect(restoreRecycleBinBatch(batch.id)).rejects.toThrow('不能跨月恢复')
    expect(state.db!.prepare('SELECT COUNT(*) AS total FROM "在职工资"').get()).toMatchObject({ total: 0 })
  })
})

it('一键清空同时清理老库遗留报账表并保留回收站快照', async () => {
  for (const name of ['monthly_payroll_source_versions', 'exchange_packages', 'import_batches', 'import_logs', 'workflow_runs', 'personnel_status_index']) {
    state.db!.exec(`CREATE TABLE ${name}(id INTEGER)`)
  }
  state.db!.exec(`CREATE TABLE reimbursement_batch(id INTEGER,batch_no TEXT);
    INSERT INTO reimbursement_batch VALUES(1,'batch1');
    CREATE TABLE reimbursement_source_item(id INTEGER,source_type TEXT,source_id INTEGER,batch_no TEXT,cancelled INTEGER);
    INSERT INTO reimbursement_source_item VALUES(1,'travel',123,'batch1',0);`)
  await wipeAllWorksheetData()
  expect(state.db!.prepare('SELECT COUNT(*) n FROM reimbursement_source_item').get()!.n).toBe(0)
  expect(state.db!.prepare('SELECT COUNT(*) n FROM reimbursement_batch').get()!.n).toBe(0)
  const snapshot = state.db!.prepare("SELECT before_values FROM record_change_logs WHERE table_name='reimbursement_source_item'").get()!
  expect(JSON.parse(String(snapshot.before_values))).toMatchObject({ source_id: 123, batch_no: 'batch1' })
})
