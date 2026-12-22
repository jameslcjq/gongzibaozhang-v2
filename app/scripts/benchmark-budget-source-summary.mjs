// Synthetic database only: compare former full-row materialization with overview aggregation.
import { DatabaseSync } from 'node:sqlite'
import { performance } from 'node:perf_hooks'
const db = new DatabaseSync(':memory:')
const fields = Array.from({length: 60}, (_,i)=>'field'+i)
const tables = ['在职工资','退休工资','其他工资']
for(const t of tables) {
  db.exec('CREATE TABLE "'+t+'" (id INTEGER PRIMARY KEY,"业务年度" TEXT,"月份" TEXT,'+fields.map(f=>f+' TEXT').join(',')+')')
  const insert=db.prepare('INSERT INTO "'+t+'" VALUES ('+Array.from({length:63},()=>'?').join(',')+')')
  db.exec('BEGIN')
  for(let i=0;i<2000;i++)insert.run(i+1,'2026','12',...fields.map((f,j)=>'合成数据'+j+'-'+i))
  db.exec('COMMIT')
}
const sources={
  old: t=>'SELECT * FROM "'+t+'"',
  grouped: t=>`SELECT t."业务年度" AS "业务年度",t."月份" AS "月份",COUNT(*) AS row_count FROM "${t}" AS t
    GROUP BY typeof(t."业务年度"),t."业务年度" COLLATE BINARY,typeof(t."月份"),t."月份" COLLATE BINARY ORDER BY MIN(t.rowid)`
}
const measure=mode=>{
  const start=performance.now()
  const rows=tables.flatMap(t=>db.prepare(sources[mode](t)).all())
  const elapsed=performance.now()-start
  const count=mode==='old'?rows.length:rows.reduce((n,r)=>n+r.row_count,0)
  if(count!==6000)throw Error('count mismatch')
  return {elapsed,rows:rows.length,bytes:Buffer.byteLength(JSON.stringify(rows))}
}
const samples={old:[],grouped:[]}
for(let i=0;i<5;i++)for(const mode of i%2?['grouped','old']:['old','grouped'])samples[mode].push(measure(mode))
const median=a=>[...a].sort((a,b)=>a-b)[Math.floor(a.length/2)]
console.log(JSON.stringify(Object.fromEntries(Object.entries(samples).map(([mode,r])=>[mode,{
  medianMs:median(r.map(x=>x.elapsed)),rows:r[0].rows,bytes:r[0].bytes
}])),null,2))
db.close()
