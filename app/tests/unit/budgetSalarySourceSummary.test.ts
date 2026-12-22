import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ db: undefined as DatabaseSync | undefined, queries: [] as { sql: string; rows: unknown[] }[] }))
vi.mock('../../src/main/db/connection', () => ({
  getDatabase: async () => state.db,
  all: async (_db: unknown, sql: string) => {
    const rows = state.db!.prepare(sql).all()
    state.queries.push({ sql, rows })
    return rows
  }
}))
vi.mock('../../src/main/config/paths', () => ({
  get dataRoot() { throw Error('禁止访问业务数据目录') },
  getUniqueDataOutputPath: () => { throw Error('禁止生成真实输出文件') }
}))
vi.mock('../../src/main/services/historySalary', () => ({
  listHistorySalaryPeriods: async () => [{ year: 2025, month: 12, validRowCount: 5, rowCount: 6, sealed: true, snapshotSource: 'local' }],
  listHistorySalaryRecords: async () => { throw Error('概览不得读取历史明细') }
}))
import { getBudgetSalarySourceSummary } from '../../src/main/services/budgetPersonnelService'
import { digitsOnly, parsePeriodValue } from '../../src/shared/budgetPersonnelEngine'

const tables = ['在职工资','退休工资','其他工资'] as const
beforeEach(() => {state.db = new DatabaseSync(':memory:'); state.queries=[]})
afterEach(() => {state.db?.close(); state.db=undefined})

function oldPeriod(rows: Record<string, unknown>[]) {
  for (const row of rows) {
    const year = digitsOnly(row['业务年度'])
    const month = digitsOnly(row['月份'])
    if (year.length === 4 && month.length >= 1 && month.length <= 2) return year + month.padStart(2,'0')
    const direct = parsePeriodValue(row['月份'])
    if(direct.length===6) return direct
  }
  return ''
}

function originalSummary() {
  const rows = tables.map(t => {
    try {return state.db!.prepare('SELECT * FROM "'+t+'"').all()}
    catch{return []}
  })
  return {available: rows.some(r=>r.length>0),period:rows.map(oldPeriod).find(Boolean)||'',
    activeCount:rows[0].length,retiredCount:rows[1].length,otherCount:rows[2].length}
}

describe('budget salary source summary',()=>{
  it('matches former whole-row query exactly, keeping the first recognizable period and counts',async()=>{
    for(const t of tables)state.db!.exec('CREATE TABLE "'+t+'" (id INTEGER PRIMARY KEY,"业务年度" TEXT,"月份" TEXT,"姓名" TEXT,"证件号码" TEXT,"金额" REAL)')
    const stmt=state.db!.prepare('INSERT INTO "在职工资" VALUES (?,?,?,?,?,?)')
    // Different/invalid periods, duplicates, and insertion order unlike id order.
    stmt.run(10,'2025','09','虚构A','TEST-A',2)
    stmt.run(1,'','空','虚构B','TEST-B',1)
    stmt.run(4,'','2026年12月','虚构C','TEST-C',3)
    stmt.run(5,'','2026年12月','虚构D','TEST-D',4)
    state.db!.exec("INSERT INTO \"退休工资\" VALUES (1,'2024','2','虚构E','TEST-E',1)")
    const result=await getBudgetSalarySourceSummary()
    expect(result.currentMaster).toEqual(originalSummary())
    expect(result.currentMaster.period).toBe('202612')
    expect(result.historyPeriods).toEqual([{period:'202512',year:2025,month:12,rowCount:5,sealed:true,snapshotSource:'local'}])
    expect(state.queries).toHaveLength(3)
    expect(state.queries.every(q=>q.sql.includes('COUNT(*)') && !q.sql.includes('SELECT *'))).toBe(true)
    expect(state.queries.every(q=>q.rows.every(r=>!('姓名' in (r as object))))).toBe(true)
  })

  it('preserves counts and period fallback for legacy missing-column and absent tables',async()=>{
    state.db!.exec('CREATE TABLE "在职工资" (id INTEGER PRIMARY KEY,"姓名" TEXT);INSERT INTO "在职工资" VALUES (1,\'虚构\')')
    state.db!.exec('CREATE TABLE "退休工资" (id INTEGER PRIMARY KEY,"业务年度" TEXT,"月份" TEXT);INSERT INTO "退休工资" VALUES (1,\'2026\',\'9\')')
    expect((await getBudgetSalarySourceSummary()).currentMaster).toEqual(originalSummary())
  })

  it('reduces materialized rows for a populated month without changing results',async()=>{
    for(const t of tables){
      state.db!.exec('CREATE TABLE "'+t+'" (id INTEGER PRIMARY KEY,"业务年度" TEXT,"月份" TEXT,"姓名" TEXT,"金额" REAL)')
      const s=state.db!.prepare('INSERT INTO "'+t+'" VALUES (?,?,?,?,?)')
      for(let i=0;i<2000;i++)s.run(i+1,'2026','12','合成'+i,i)
    }
    expect((await getBudgetSalarySourceSummary()).currentMaster).toEqual(originalSummary())
    expect(state.queries.reduce((n,q)=>n+q.rows.length,0)).toBe(3)
  })
})
