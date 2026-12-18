const assert = require('node:assert/strict')
const {recognize,validate} = require('./engine.cjs')
const {openLab} = require('./store.cjs')
const {execFileSync} = require('node:child_process')
async function test(){
  const db = await openLab(true)
  const baseline = db.snapshot()
  assert.deepEqual(db.counts(),[1,1,1])
  assert.equal(Number(baseline[0][0]['实发合计']),1000.25)
  const bytes = execFileSync('E:/工资档案采集/.venv/Scripts/python.exe',['-I','-B','-c',
    'import sys,cv2,numpy as np; a=np.full((400,900,3),255,np.uint8); cv2.putText(a,"TEST 12345",(90,230),0,3,(0,0,0),6); sys.stdout.buffer.write(cv2.imencode(".png",a)[1].tobytes())'])
  assert.deepEqual(db.snapshot(),baseline)
  await assert.rejects(recognize(Buffer.from('broken')))
  assert.deepEqual(db.snapshot(),baseline)
  const ctrl = new AbortController()
  const run = recognize(bytes,ctrl.signal)
  ctrl.abort()
  await assert.rejects(run)
  await assert.rejects(recognize(bytes,undefined,10))
  assert.deepEqual(db.snapshot(),baseline)
  const r = await recognize(bytes)
  assert.match(r.rows.flat().join(''),/12345/)
  assert.throws(()=>validate(r,'expired',r.sha))
  assert.throws(()=>validate(r,r.job,'wrong'))
  assert.throws(()=>db.confirm(r,[]))
  assert.equal(db.list().length,0)
  const edit = structuredClone(r.rows)
  edit[0][0]='人工更正'
  db.confirm(r,edit)
  assert.throws(()=>db.confirm(r,edit))
  assert.equal(db.list().length,1)
  assert.deepEqual(JSON.parse(db.list()[0].reviewed),edit)
  assert.deepEqual(db.snapshot(),baseline)
  const grid = await recognize(execFileSync('E:/工资档案采集/.venv/Scripts/python.exe',
    ['-I','-B',require('node:path').join(__dirname,'sample.py')]))
  assert.equal(grid.headings.length,24)
  assert.equal(grid.bands.length,4)
  assert.equal(grid.headings[1],'人员编号')
  assert.equal(grid.rows[0][1],'1234')
  assert.equal(db.list().length,1)
  const bold = await recognize(execFileSync('E:/工资档案采集/.venv/Scripts/python.exe',
    ['-I','-B',require('node:path').join(__dirname,'sample.py'),'--bold']))
  console.log('Bold sample detected columns (expected 24):',bold.headings.length)
  assert.equal(bold.headings.length,24)
  assert.equal(bold.turn,0)
  assert.deepEqual(bold.rows.map(row=>row.slice(0,3)),grid.rows.map(row=>row.slice(0,3)))
  assert.equal(bold.bands.length,4)
  assert.ok(bold.warnings.every(s=>s.includes('竖线重检')))
  assert.deepEqual(db.snapshot(),baseline)
  const rotated = await recognize(execFileSync('E:/工资档案采集/.venv/Scripts/python.exe',
    ['-I','-B',require('node:path').join(__dirname,'sample.py'),'--bold','--rotate']))
  assert.equal(rotated.turn,2)
  assert.deepEqual(rotated.rows,bold.rows)
  assert.deepEqual(db.snapshot(),baseline)
  db.close()
  console.log('PASS OCR, crash/abort/timeout recovery, validation, review, duplicate, salary tables')
}
test().catch(e=>{console.error(e.message.slice(0,300));process.exitCode=1})





