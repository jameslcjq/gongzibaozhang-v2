'use strict'
// Synthetic only: no application database or production paths are opened.
const Database = require('better-sqlite3')
const { copyFileSync, mkdtempSync, rmSync, statSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { spawnSync } = require('node:child_process')
const { performance } = require('node:perf_hooks')
const small = process.env.PAYROLL_BENCH_SIZE === 'small'
const rows = small ? 24000 : 240000
const periods = rows / 2000
const sync = process.env.PAYROLL_BENCH_SYNC === 'FULL' ? 'FULL' : 'NORMAL'
const p95 = a => [...a].sort((a,b)=>a-b)[Math.ceil(a.length * .95)-1]
const median = a => [...a].sort((a,b)=>a-b)[Math.floor(a.length/2)]
const ms = (f) => { const start=performance.now(); const value=f(); return { ms:performance.now()-start,value } }
if (process.argv[2] === '--child') {
  const [, , , path, cacheArg, mmapArg] = process.argv
  const cache=Number(cacheArg), mmap=Number(mmapArg)
  const db = new Database(path)
  try {
    db.pragma('journal_mode = WAL')
    db.pragma('synchronous = '+sync)
    db.pragma('busy_timeout = 5000')
    db.pragma('temp_store = MEMORY')
    db.pragma('cache_size = -'+cache*1024)
    db.pragma('mmap_size = '+mmap*1024*1024)
    const q = db.prepare('SELECT sum(amount) total, count(*) n FROM history_salary_records WHERE period_id BETWEEN ? AND ?')
    const one = db.prepare('SELECT amount, note FROM history_salary_records WHERE period_id=? AND id_card=?')
    const pages = db.prepare('SELECT id_card, amount, note FROM history_salary_records WHERE period_id=? ORDER BY id_card LIMIT 60 OFFSET ?')
    const workload=()=>{
      let check = 0
      for(let i=0;i<120;i++){
        const period = i%periods+1
        check += q.get(period,period+2).total
        check += one.get(period,'S'+String((i*137)%2000).padStart(5,'0')).amount
        check += pages.all(period,(i*13)%1940).length
      }
      return check
    }
    const cold=ms(workload)
    const warm=[]
    for(let i=0;i<5;i++){const r=ms(workload);if(r.value!==cold.value)throw Error('result mismatch');warm.push(r.ms)}
    const rssMiB = process.memoryUsage().rss/1024/1024
    const update=db.prepare('UPDATE history_salary_records SET amount=amount+1 WHERE period_id=? AND id_card=?')
    const writes=db.transaction(()=>{
      for(let i=0;i<5000;i++) update.run(i%periods+1,'S'+String((i*137)%2000).padStart(5,'0'))
    })
    const checkedBefore=Number(db.prepare('SELECT sum(amount) total FROM history_salary_records').get().total)
    const writeTimes=[]
    for(let i=0;i<5;i++)writeTimes.push(ms(writes).ms)
    const checkedAfter=Number(db.prepare('SELECT sum(amount) total FROM history_salary_records').get().total)
    if(checkedAfter-checkedBefore!==25000)throw Error('transaction result mismatch')
    try{db.transaction(()=>{writes();throw Error('synthetic rollback')})()}catch(e){if(e.message!=='synthetic rollback')throw e}
    if(Number(db.prepare('SELECT sum(amount) total FROM history_salary_records').get().total)!==checkedAfter)throw Error('rollback mismatch')
    db.pragma('wal_checkpoint(TRUNCATE)')
    const reopened=new Database(path,{readonly:true})
    try{
      if(Number(reopened.prepare('SELECT sum(amount) total FROM history_salary_records').get().total)!==checkedAfter || reopened.pragma('integrity_check',{simple:true})!=='ok')throw Error('reopen/integrity mismatch')
    }finally{reopened.close()}
    console.log(JSON.stringify({sync,cacheMiB:cache,mmapRequestedMiB:mmap,mmapActualMiB:db.pragma('mmap_size',{simple:true})/1024/1024,coldConnectionMs:cold.ms,warmMedianMs:median(warm),warmP95Ms:p95(warm),warmSamplesMs:warm,checksum:cold.value,rssMiB,writeMedianMs:median(writeTimes),writeP95Ms:p95(writeTimes),writeSamplesMs:writeTimes,writeChecksum:checkedAfter,integrity:'ok',rollback:'ok'}))
  } finally {db.close()}
} else {
  const dir=mkdtempSync(join(tmpdir(),'payroll-cache-synthetic-'))
  const path=join(dir,'synthetic.sqlite')
  try{
    const db=new Database(path)
    db.pragma('journal_mode = WAL')
    db.exec('CREATE TABLE history_salary_records(period_id INTEGER NOT NULL,id_card TEXT NOT NULL,amount INTEGER NOT NULL,note TEXT NOT NULL); CREATE INDEX idx_period_person ON history_salary_records(period_id,id_card)')
    const put=db.prepare('INSERT INTO history_salary_records VALUES (?,?,?,?)')
    db.transaction(()=>{for(let i=0;i<rows;i++){const p=Math.floor(i/2000)+1;const id=i%2000;put.run(p,'S'+String(id).padStart(5,'0'),(i*7919)%1000000,'synthetic payroll note '+p+' '+id+' '+('x'.repeat(180)))}})()
    db.pragma('wal_checkpoint(TRUNCATE)');db.close()
    console.log(JSON.stringify({syntheticRows:rows,databaseBytes:statSync(path).size,notes:'Cold = first independent connection, not OS disk-cache flush; warm = median of 5 identical mixed workloads.'}))
    const result=[]
    for(const cache of [8,16,32,64])for(const mmap of [0,128,256]){
      const variant=join(dir,'cache-'+cache+'-mmap-'+mmap+'.sqlite')
      copyFileSync(path,variant)
      const child=spawnSync(process.execPath,[__filename,'--child',variant,String(cache),String(mmap)],{env:process.env,encoding:'utf8',timeout:180000,windowsHide:true})
      if(child.status!==0)throw Error(child.stderr || child.error || 'benchmark child failed')
      const r=JSON.parse(child.stdout.trim())
      if(result.length && r.checksum!==result[0].checksum)throw Error('checksum mismatch between configs')
      result.push(r);console.log(JSON.stringify(r))
      rmSync(variant)
    }
  } finally {
    // Remove the uniquely created synthetic test directory only.
    rmSync(dir,{recursive:true,force:true})
  }
}
