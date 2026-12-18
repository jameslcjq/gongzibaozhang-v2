const { spawn } = require('node:child_process')
const { createHash, randomUUID } = require('node:crypto')
const { join } = require('node:path')
const python = 'E:/工资档案采集/.venv/Scripts/python.exe'
const engine = '041cda8e4f2c40179aa47b48038473a0aca2d8a76a82afad7c5092ceb72fe083'
const strings = a => Array.isArray(a) && a.every(s => typeof s === 'string' && s.length <= 4096)
function ordered(a, max) {
  return Array.isArray(a) && a.every((n,i) => Number.isInteger(n) && n >= 0 &&
    n <= max && (!i || n > a[i-1]))
}
function validate(r, job, sha) {
  if (r.v !== 1 || r.job !== job || r.sha !== sha || r.engine !== engine ||
      ![0,1,2,3].includes(r.turn) || !Number.isFinite(r.angle) || Math.abs(r.angle)>3 ||
      ![r.width,r.height].every(n=>Number.isInteger(n) && n>0 && n<=3700) ||
      !ordered(r.xs,r.width) || !strings(r.headings) || r.headings.length>100 ||
      r.headings.length !== (r.xs.length ? r.xs.length-1 : 1) ||
      !Array.isArray(r.rows) || !r.rows.length || r.rows.length>1000 ||
      !r.rows.every(row=>strings(row) && row.length===r.headings.length) ||
      !r.rows.some(row=>row.some(s=>s.trim())) ||
      !strings(r.warnings) || r.warnings.length!==r.rows.length ||
      !Array.isArray(r.bands) || r.bands.length !== (r.xs.length ? r.rows.length : 0) ||
      !r.bands.every(b=>ordered(b,r.height) && b.length===2)) throw Error('结果校验失败')
  return r
}

function recognize(bytes, signal, timeout = 90000) {
  if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length>12*1024*1024) throw Error('图片大小异常')
  const job = randomUUID()
  const sha = createHash('sha256').update(bytes).digest('hex')
  return new Promise((resolve,reject)=>{
    const child = spawn(python,['-I','-B',join(__dirname,'worker.py'),job],
      {windowsHide:true, stdio:['pipe','pipe','ignore'], signal})
    const chunks = []
    let size = 0
    const stop = () => { child.kill(); reject(Error('识别中止')) }
    const timer = setTimeout(stop,timeout)
    child.on('error',()=>reject(Error('引擎不可用')))
    child.stdin.on('error',stop)
    child.stdout.on('error',stop)
    child.stdout.on('data',chunk=>{
      size += chunk.length
      if (size > 2*1024*1024) stop()
      else chunks.push(chunk)
    })
    child.once('close',code=>{
      clearTimeout(timer)
      if (code !== 0) return reject(Error('识别失败'))
      try { resolve(validate(JSON.parse(Buffer.concat(chunks).toString('utf8')),job,sha)) }
      catch { reject(Error('结果校验失败')) }
    })
    child.stdin.end(bytes)
  })
}
module.exports = { recognize, validate }

