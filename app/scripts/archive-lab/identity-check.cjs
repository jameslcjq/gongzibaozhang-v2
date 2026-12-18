const assert = require('node:assert/strict')

const path = require('node:path')
const Database = require('better-sqlite3')
const {buildSync} = require('esbuild')

async function run(){
  const code = buildSync({
    entryPoints:['src/main/db/schema.ts'],bundle:true,write:false,platform:'node',format:'esm',
    define:{__dirname:JSON.stringify(path.resolve('src/main/db'))}
  }).outputFiles[0].contents
  const schema = await import('data:text/javascript;base64,'+Buffer.from(code).toString('base64'))
  const db = new Database(':memory:')
  const migration = buildSync({
    entryPoints:['src/main/db/archiveSchema.ts'],bundle:true,write:false,platform:'node',format:'esm'
  }).outputFiles[0].contents
  const {ensureArchiveSchema} = await import('data:text/javascript;base64,'+Buffer.from(migration).toString('base64'))
  db.exec(schema.readRetainedSchemaSql())
  db.pragma('foreign_keys=ON')
  const tables=['在职工资','退休工资','其他工资']
  tables.forEach((t,i)=>db.prepare('INSERT INTO "'+t+'" ("姓名","月份","实发合计") VALUES(?,?,?)').run('合成'+i,12,100+i))
  const snapshot=()=>tables.map(t=>db.prepare('SELECT * FROM "'+t+'"').all())
  const before=snapshot()
  const migrate=()=>ensureArchiveSchema(db)
  db.exec('CREATE TABLE archive_positions (bad TEXT)')
  assert.throws(migrate,/no such column/)
  assert.equal(db.pragma('table_info(archive_positions)')[0].name,'bad')
  assert.equal(db.prepare("SELECT count(*) n FROM sqlite_master WHERE name='archive_units'").get().n,0)
  db.exec('DROP TABLE archive_positions')
  migrate()
  let rejected=0
  function reject(statement,reason){
    assert.throws(()=>db.exec(statement),reason)
    rejected++
  }
  db.exec("INSERT INTO archive_units VALUES('A','school-a',NULL),('B','school-b',NULL)")
  db.exec("INSERT INTO archive_people VALUES('A','p','001',NULL),('A','q','002',NULL),('B','other','001',NULL)")
  db.exec("INSERT INTO archive_positions VALUES('A','x','p','合成','0001',202001,202012),('A','y','p','合成','0002',202101,NULL)")
  reject("INSERT INTO archive_positions VALUES('A','z','p','合成','0003',202012,NULL)",/overlapping/)
  reject("UPDATE archive_positions SET last_month=202101 WHERE position_id='x'",/overlapping/)
  assert.equal(db.prepare("SELECT personnel_no FROM archive_positions WHERE position_id='x'").get().personnel_no,'0001')
  const file=db.prepare('INSERT INTO archive_files VALUES(?,?,?,100)')
  for(const unit of ['A','B']) file.run(unit,'f','a'.repeat(64))
  assert.throws(()=>file.run('A','g','a'.repeat(64)),/UNIQUE/)
  db.exec("INSERT INTO archive_pages VALUES('A','page','f','batch',1)")
  reject("INSERT INTO archive_pages VALUES('A','page2','f','batch',1)",/UNIQUE/)
  db.exec("INSERT INTO archive_runs VALUES('A','page','run','m5','24',0)")
  db.exec("INSERT INTO archive_rows VALUES('A','page','row','run','main','[]'),('A','page','tail','run','continuation','[]'),('A','page','other','run','unknown','[]')")
  const review=(row,v)=>"INSERT INTO archive_revisions(unit_id,page_id,row_id,revision,run_id,reviewed_json,reviewer) VALUES('A','page','"+row+"',"+v+",'run','[]','tester')"
  const bind=(id,row,v,p)=>"INSERT INTO archive_bindings(unit_id,binding_id,page_id,row_id,revision,person_id,confirmed_by) VALUES('A','"+id+"','page','"+row+"',"+v+",'"+p+"','tester')"
  reject(bind('b','row',1,'p'),/reviewed/)
  for(const row of ['tail','other']){
    db.exec(review(row,1))
    reject(bind('b',row,1,'p'),/reviewed/)
  }
  db.exec(review('row',1))
  reject(bind('b','row',1,'other'),/FOREIGN KEY/)
  db.exec(bind('b','row',1,'p'))
  reject(bind('c','row',1,'q'),/UNIQUE/)
  reject("UPDATE archive_bindings SET person_id='q'",/revoke only/)
  reject("UPDATE archive_bindings SET revoked_at=CURRENT_TIMESTAMP",/CHECK/)
  reject(review('row',2),/revoke first/)
  const revoke="UPDATE archive_bindings SET revoked_at=CURRENT_TIMESTAMP, reason='复核更正' WHERE binding_id='b'"
  assert.throws(db.transaction(()=>{db.exec(revoke);db.exec(review('row',3))}),/invalid revision/)
  assert.equal(db.prepare("SELECT count(*) n FROM archive_bindings WHERE revoked_at IS NULL").get().n,1)
  db.exec(revoke)
  db.exec(review('row',2))
  reject(bind('c','row',1,'p'),/reviewed/)
  db.exec(bind('c','row',2,'q'))
  reject("UPDATE archive_rows SET raw_json='{}'",/immutable/)
  reject("DELETE FROM archive_revisions",/immutable/)
  migrate()
  assert.equal(db.prepare('SELECT count(*) n FROM archive_bindings').get().n,2)
  assert.equal(db.prepare("SELECT person_id FROM archive_bindings WHERE revoked_at IS NULL").get().person_id,'q')
  assert.deepEqual(db.pragma('foreign_key_check'),[])
  assert.equal(db.pragma('integrity_check',{simple:true}),'ok')
  assert.deepEqual(snapshot(),before)
  db.close()
  console.log('PASS migration twice, rollback, history, payroll snapshots, rejected cases:',rejected+2)
}
run().catch(e=>{console.error(e.message.slice(0,300));process.exitCode=1})


