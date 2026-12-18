const {app,BrowserWindow,ipcMain} = require('electron')
const {mkdtempSync} = require('node:fs')
const {join} = require('node:path')
const {tmpdir} = require('node:os')
const {pathToFileURL} = require('node:url')
const {recognize} = require('./engine.cjs')
const {openLab} = require('./store.cjs')
if (app.isPackaged) throw Error('仅限开发环境')
const root = mkdtempSync(join(tmpdir(),'archive-lab-'))
app.setPath('userData',root)
app.setPath('sessionData',root)
app.disableHardwareAcceleration()
const smoke = process.argv.includes('--smoke')
let current, pending, db
app.on('before-quit',()=>{ current?.abort(); db?.close() })
app.on('window-all-closed',()=>app.quit())
app.whenReady().then(async()=>{
  db = await openLab()
  const win = new BrowserWindow({width:1220,height:800,show:!smoke,autoHideMenuBar:true,
    webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,
      partition:'archive-lab',preload:join(__dirname,'preload.cjs')}})
  const wc = win.webContents
  wc.setWindowOpenHandler(()=>({action:'deny'}))
  wc.on('will-navigate',e=>e.preventDefault())
  wc.session.setPermissionRequestHandler((_w,_p,cb)=>cb(false))
  wc.session.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']},
    (_d,cb)=>cb({cancel:true}))
  const url = pathToFileURL(join(__dirname,'index.html')).href
  function handle(name,fn){
    ipcMain.handle('lab:'+name,async(e,...args)=>{
      if(e.sender!==wc || e.senderFrame!==wc.mainFrame || e.senderFrame.url!==url) throw Error('无权访问')
      try { return await fn(...args) } catch { return null }
    })
  }
  handle('read',async bytes=>{
    if(current || !(bytes instanceof Uint8Array) || bytes.length>12582912) return null
    pending = null
    const task = current = new AbortController()
    try {
      const r = await recognize(Buffer.from(bytes),task.signal)
      if(task.signal.aborted) return null
      pending = r
      return r
    } finally { current = null }
  })
  handle('cancel',()=>{ current?.abort(); pending = null })
  handle('confirm',(job,rows)=>{
    if(!pending || pending.job!==job || current) return false
    db.confirm(pending,rows)
    pending = null
    return true
  })
  handle('list',()=>db.list())
  await win.loadURL(url)
  if(smoke){
    const ok = await wc.executeJavaScript(require('node:fs').readFileSync(join(__dirname,'smoke.js'),'utf8')) && db.counts().every(n=>n===0)
    console.log('UI smoke',ok)
    app.exit(ok?0:1)
  }
}).catch(e=>{ console.error(e.message.slice(0,250)); app.exit(1) })


