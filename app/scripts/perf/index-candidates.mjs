// Query shape experiments only. Bare synthetic tables reproduce relevant
// index prefixes, not application data. No migration touches a business DB.
import { DatabaseSync } from 'node:sqlite'
import { performance } from 'node:perf_hooks'
import assert from 'node:assert/strict'

const cases = [
  ['archive_jobs', 'unit_id,job_kind,target_ref', 'unit_id=1 AND job_kind=1 AND target_ref=1 ORDER BY rowid DESC LIMIT 1',
    ['unit_id,job_id', 'unit_id,job_kind,target_ref']],
  ['archive_positions', 'unit_id,person_id,first_month DESC', 'unit_id=1 AND person_id=1 ORDER BY first_month DESC, id',
    ['unit_id,position_id']],
  ['archive_rows','unit_id,page_id,run_id','unit_id=1 AND page_id=1 AND run_id=1 ORDER BY id',
    ['unit_id,page_id,row_id,run_id']],
  ['archive_bindings','unit_id,person_id','unit_id=1 AND person_id=1 AND revoked_at IS NULL ORDER BY id',
    ['unit_id,binding_id','unit_id,page_id,row_id WHERE revoked_at IS NULL'], 'revoked_at IS NULL'],
  ...['history_salary_records','temporary_payroll_records'].map(name =>
    [name,'period_id,id_card','period_id=1 AND id_card=1 ORDER BY id',
      name.startsWith('history') ? ['period_id'] : ['period_id','id_card']])
]
function measure([name, fields, filter, existing, predicate], candidate) {
  const db = new DatabaseSync(':memory:')
  try {
    db.exec('CREATE TABLE '+name+'(id INTEGER PRIMARY KEY,unit_id,position_id,job_id,person_id,page_id,row_id,run_id,first_month,job_kind,target_ref,binding_id,revoked_at,period_id,id_card)')
    for (const [index, prefix] of existing.entries()) db.exec('CREATE INDEX original'+index+' ON '+name+'('+prefix.split(' WHERE ')[0]+')'+(prefix.includes(' WHERE ') ? ' WHERE '+prefix.split(' WHERE ')[1] : ''))
    if (candidate) db.exec('CREATE INDEX candidate ON '+name+'('+fields+')'+(predicate ? ' WHERE '+predicate : ''))
    const start = performance.now()
    db.exec('WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<24000) INSERT INTO '+name+
      ' SELECT i,1,i,i,(i-1)%300+1,(i-1)%150+1,i,((i-1)/150)%4+1,i,1,(i-1)%150+1,i,CASE WHEN i%7=0 THEN 1 END,(i-1)/300+1,(i-1)%300+1 FROM n')
    const insertMs = performance.now()-start
    const sql = 'SELECT id FROM '+name+' WHERE '+filter
    const plan = db.prepare('EXPLAIN QUERY PLAN '+sql).all().map(r=>r.detail)
    const q = db.prepare(sql)
    const expected = q.all().map(r=>r.id)
    assert.ok(expected.length)
    const samples = Array.from({length:30}, () => {
      const t = performance.now()
      const got = q.all()
      const ms = performance.now()-t
      assert.deepEqual(got.map(r=>r.id),expected)
      return ms
    }).sort((a,b)=>a-b)
    return { expected, plan, insertMs, p50:samples[14], p95:samples[28], sizeKiB:db.prepare('PRAGMA page_count').get().page_count * db.prepare('PRAGMA page_size').get().page_size/1024 }
  } finally {db.close()}
}
for(const spec of cases) {
  const {expected,...before} = measure(spec,false)
  const {expected: next,...after} = measure(spec,true)
  assert.deepEqual(next,expected)
  console.log(JSON.stringify({name:spec[0],rows:expected.length,before,after}))
}
