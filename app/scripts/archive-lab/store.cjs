const Database = require('better-sqlite3')
const { buildSync } = require('esbuild')
const { resolve } = require('node:path')

// 唯一入口固定创建内存库，不能传入现有连接或库路径。
async function openLab(seedSynthetic = false) {
  const code = buildSync({
    entryPoints:[resolve(__dirname,'../../src/main/db/schema.ts')],
    define:{__dirname:JSON.stringify(resolve(__dirname,'../../src/main/db'))}, bundle:true, write:false, platform:'node', format:'esm'
  }).outputFiles[0].contents
  const {readRetainedSchemaSql} = await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'))
  const db = new Database(':memory:')
  db.exec(readRetainedSchemaSql())
  const tables = ['在职工资','退休工资','其他工资']
  if (seedSynthetic === true) {
    tables.forEach((name,i)=>{
      db.prepare('INSERT INTO "'+name+'" ("姓名","月份","实发合计") VALUES(?,?,?)')
        .run('合成样本'+i, 12, 1000.25+i)
    })
  }
  const snapshot = ()=>tables.map(name=>db.prepare('SELECT * FROM "'+name+'" ORDER BY id').all())
  db.exec(`CREATE TABLE archive_lab_reviews(
    sha TEXT PRIMARY KEY, job TEXT UNIQUE NOT NULL, original TEXT NOT NULL,
    reviewed TEXT NOT NULL, confirmed_at TEXT DEFAULT CURRENT_TIMESTAMP NOT NULL
  )`)
  const save = db.prepare('INSERT INTO archive_lab_reviews(sha,job,original,reviewed) VALUES(?,?,?,?)')
  return {
    confirm(r,rows) {
      if (!r || !Array.isArray(rows) || rows.length!==r.rows.length ||
          !rows.every((row,i)=>Array.isArray(row) && row.length===r.rows[i].length &&
            row.every(s=>typeof s==='string' && s.length<=4096)) ||
          !rows.some(row=>row.some(s=>s.trim())) || JSON.stringify(rows).length>2000000)
        throw Error('复核内容异常')
      save.run(r.sha,r.job,JSON.stringify(r),JSON.stringify(rows))
    },
    list:()=>db.prepare('SELECT sha,reviewed,confirmed_at FROM archive_lab_reviews ORDER BY rowid DESC').all(),
    snapshot,
    counts:()=>tables.map(name=>db.prepare('SELECT count(*) n FROM "'+name+'"').get().n),
    close:()=>db.close()
  }
}
module.exports = { openLab }



