/** Run from app after npm.cmd run build. Always creates a new synthetic fixture. */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const appDir = path.resolve(__dirname, '../..')
const tables = ['在职工资','退休工资','其他工资']
const dbPath = root => path.join(root,'gzbzdata','salary-system.sqlite')
const marker = '.gzbz-isolated-development.json'

async function launch() {
  const { DatabaseSync } = require('node:sqlite')
  const { buildSync } = require('esbuild')
  assert.equal(process.platform,'win32')
  assert.equal(process.cwd(),appDir)
  const local = process.env.LOCALAPPDATA
  assert.match(local,/^[A-Za-z]:\\/)
  assert.equal(fs.realpathSync(local).toLowerCase(),path.resolve(local).toLowerCase())
  const root = fs.mkdtempSync(path.join(local,'gzbz-archive-test-'))
  console.log('Fixture',root)
  const dbDir = path.dirname(dbPath(root))
  fs.mkdirSync(dbDir)
  const code = buildSync({
    entryPoints:['src/main/db/schema.ts'], bundle:true, write:false, platform:'node', format:'esm',
    define:{__dirname:JSON.stringify(path.resolve('src/main/db'))}
  }).outputFiles[0].contents
  const schema = await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'))
  const db = new DatabaseSync(dbPath(root))
  try {
    db.exec(schema.readRetainedSchemaSql())
    for (const [src,names] of [['db/connection.ts',['app_settings']],
      ['services/sync/syncSchema.ts',['sync_nodes','sync_local_state','sync_runtime_flags']]]) {
      const text = fs.readFileSync(path.join('src/main',src),'utf8')
      for (const name of names) {
        const start = text.indexOf('CREATE TABLE IF NOT EXISTS '+name+' (')
        const end = text.indexOf(');',start)
        assert.ok(start>=0 && end>start)
        db.exec(text.slice(start,end+2))
      }
    }
    db.exec("INSERT INTO sync_runtime_flags(key,value) VALUES ('suppress_capture','1')")
    tables.forEach((name,i)=>db.prepare('INSERT INTO "'+name+'" ("姓名","月份","实发合计") VALUES(?,?,?)')
      .run('合成样本'+i,12,1000.25+i))
  } finally { db.close() }
  fs.writeFileSync(path.join(root,marker),JSON.stringify({format:'gzbz.isolated-development.v1',copyReady:true}),{flag:'wx'})
  const env = {...process.env,PAYROLL_DEV_DATA_ROOT:root,ARCHIVE_TEST_ROOT:root}
  for (const key of ['ELECTRON_RUN_AS_NODE','VITE_DEV_SERVER_URL','NODE_OPTIONS']) delete env[key]
  for (const pass of ['upgrade','restart']) {
    const child = spawnSync(require('electron'),[__filename],{
      env:{...env, ARCHIVE_PASS:pass}, windowsHide:true, encoding:'utf8', timeout:210000
    })
    const report = child.stdout.split(/\r?\n/).filter(s=>s.startsWith('ARCHIVE_TEST '))
    console.log(pass, report.join('\n'))
    if (child.error || child.status!==0 || !report.includes('ARCHIVE_TEST PASS')) {
      console.error('Exit',child.status,child.error?.code,child.stderr.slice(-500))
      process.exitCode=1
      return
    }
    if (pass==='upgrade') {
      const fixture = new DatabaseSync(dbPath(root))
      try {
        fixture.exec("INSERT INTO archive_units(unit_id,unit_key) VALUES('synthetic','fixture-unit')")
      } finally { fixture.close() }
    }
  }
}
function probe() {
  const {app,dialog} = require('electron')
  const Database = require('better-sqlite3')
  const {recognize} = require('./engine.cjs')
  const root = process.env.ARCHIVE_TEST_ROOT
  assert.equal(app.isPackaged,false)
  assert.equal(process.env.PAYROLL_DEV_DATA_ROOT,root)
  assert.equal(path.dirname(root),process.env.LOCALAPPDATA)
  assert.match(path.basename(root),/^gzbz-archive-test-[a-zA-Z0-9]{6}$/)
  assert.equal(fs.realpathSync(root).toLowerCase(),root.toLowerCase())
  assert.equal(fs.statSync(dbPath(root)).nlink,1)
  const log = msg=>process.stdout.write('ARCHIVE_TEST '+msg+'\n')
  const fail = e=>{log('FAIL '+String(e.message||e).slice(0,240));app.exit(1)}
  for (const name of ['userData','sessionData','temp','logs','crashDumps']) {
    const dir = path.join(root,'bootstrap',name)
    fs.mkdirSync(dir,{recursive:true})
    app.setPath(name,dir)
  }
  app.disableHardwareAcceleration()
  dialog.showErrorBox = (title,message)=>fail(title+' '+message)
  dialog.showMessageBox = async (...args)=>{fail(args.at(-1).message);return {response:0}}
  const wait = ms=>new Promise(resolve=>setTimeout(resolve,ms))
  setTimeout(()=>fail('startup timeout'),180000)
  app.once('browser-window-created',(_event,win)=>{
    win.on('show',()=>win.hide())
    const wc = win.webContents
    wc.once('did-finish-load',()=>verify(wc).catch(fail))
    wc.on('render-process-gone',()=>fail('renderer exited'))
  })
  async function verify(wc) {
    assert.equal(app.getPath('userData').toLowerCase(),path.join(root,'gzbzdata','userData').toLowerCase())
    const db = new Database(dbPath(root),{readonly:true,fileMustExist:true})
    const login = ()=>wc.executeJavaScript("!!document.querySelector('.login-container input[name=username]')")
    for(let i=0;i<120;i++){
      if(await login() && db.prepare("SELECT 1 FROM sqlite_master WHERE name='sync_change_log'").get()) break
      await wait(250)
    }
    const snapshot = ()=>{
      assert.equal(db.prepare("SELECT value FROM sync_runtime_flags WHERE key='suppress_capture'").get().value,'1')
      for(const name of ['sync_nodes','sync_local_state','sync_change_log'])
        assert.equal(db.prepare('SELECT count(*) n FROM '+name).get().n,0)
      const entries=db.prepare("SELECT name,sync_class,deprecated FROM sqlite_master LEFT JOIN sync_table_registry ON name=table_name WHERE type='table' AND name GLOB 'archive_*'").all()
      assert.equal(entries.length,15)
      assert.ok(entries.every(t=>t.sync_class===(t.name==='archive_match_index'?'derived':'local') && !t.deprecated))
      assert.deepEqual(db.prepare('SELECT unit_key FROM archive_units').all(),
        process.env.ARCHIVE_PASS==='restart' ? [{unit_key:'fixture-unit'}] : [])
      return tables.map((name,i)=>{
        const rows=db.prepare('SELECT * FROM "'+name+'" ORDER BY id').all()
        assert.equal(rows.length,1)
        assert.equal(Number(rows[0]['实发合计']),1000.25+i)
        return rows
      })
    }
    assert.ok(await login(),'login unavailable')
    const before = snapshot()
    log('login and 15 archive tables ready')
    if (process.env.ARCHIVE_PASS==='restart') {
      assert.equal(db.pragma('quick_check',{simple:true}),'ok')
      db.close()
      log('PASS')
      app.quit()
      return
    }
    await assert.rejects(recognize(Buffer.from('invalid image')),/识别失败/)
    assert.ok(await login())
    assert.deepEqual(snapshot(),before)
    const bytes=require('node:child_process').execFileSync('E:/工资档案采集/.venv/Scripts/python.exe',
      ['-I','-B',path.join(__dirname,'sample.py')],{windowsHide:true})
    // Terminate a running worker without closing the host window.
    const control=new AbortController()
    const run=recognize(bytes,control.signal)
    const rejected=assert.rejects(run,/引擎不可用|识别中止/)
    await wait(50)
    control.abort()
    await rejected
    const result=await recognize(bytes)
    assert.equal(result.rows.length,4)
    assert.equal(result.headings.length,24)
    assert.equal(result.rows[0][1],'1234')
    log('worker restarted and synthetic grid recognized')
    assert.ok(await wc.executeJavaScript("(()=>{const e=document.querySelector('input[name=username]'); e.focus();return document.activeElement===e})()"))
    assert.deepEqual(snapshot(),before)
    assert.equal(db.pragma('quick_check',{simple:true}),'ok')
    db.close()
    log('PASS')
    app.quit()
  }
  require('../../dist-electron/main.js')
}
if (process.type==='browser') {
  try { probe() } catch (e) {
    console.error(String(e.stack).slice(0,480))
    require('electron').app.exit(1)
  }
}
else launch().catch(e=>{console.error(e.message.slice(0,250));process.exitCode=1})
