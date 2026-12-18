import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import electronPath from 'electron'
import { build } from 'esbuild'
const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
assert.equal(process.platform, 'win32')

async function networkProbe() {
  const assert = (await import('node:assert/strict')).default
  const { app, BrowserWindow, session } = await import('electron')
  const path = await import('node:path')
  const fs = await import('node:fs')
  const root = process.env.GZBZ_NETWORK_SMOKE_ROOT
  const base = process.env.VITE_DEV_SERVER_URL
  const blocked = process.env.GZBZ_NETWORK_BLOCKED_URL
  try {
    assert.equal(app.isPackaged, false)
    assert.equal(process.type, 'browser')
    for (const name of ['profile','temp','logs','crash']) fs.mkdirSync(path.join(root, name), { recursive: true })
    app.setPath('userData', path.join(root, 'profile'))
    app.setPath('sessionData', path.join(root, 'profile'))
    app.setPath('temp', path.join(root, 'temp'))
    app.setPath('logs', path.join(root, 'logs'))
    app.setPath('crashDumps', path.join(root, 'crash'))
    assert.equal(app.commandLine.getSwitchValue('proxy-server'), 'http://gzbz-isolation-block.invalid:9')
    assert.equal(app.commandLine.hasSwitch('no-proxy-server'), false)
    assert.equal(app.commandLine.hasSwitch('proxy-pac-url'), false)
    assert.equal(app.commandLine.getSwitchValue('host-resolver-rules'), 'MAP * ^NOTFOUND, EXCLUDE 127.0.0.1')
    await app.whenReady()
    const target = session.defaultSession
    target.setSpellCheckerEnabled(false)
    assert.equal(await target.resolveProxy(base), 'DIRECT')
    assert.equal(await target.resolveProxy(base.replace('http:', 'ws:')), 'DIRECT')
    const denied = [blocked, 'http://127.0.0.1:1/', 'https://192.0.2.1/', 'http://169.254.1.2/', 'http://[fe80::1]/', 'https://example.invalid/', 'wss://example.invalid/', 'ws://example.invalid/', 'http://localhost.evil.invalid/']
    for (const url of denied) {
      const proxy = await target.resolveProxy(url)
      assert.equal(proxy, 'PROXY gzbz-isolation-block.invalid:9', 'Unexpected proxy for ' + url)
      assert.ok(!proxy.includes('DIRECT'))
    }
    assert.ok((await target.resolveHost('127.0.0.1')).endpoints.length > 0)
    await assert.rejects(() => target.resolveHost('localhost'))
    await assert.rejects(() => target.resolveHost('gzbz-isolation-block.invalid'))
    await assert.rejects(() => target.resolveHost('unresolved-network-smoke.invalid'))
    // No onBeforeRequest handler is installed: these assertions test Chromium transport itself.
    assert.equal((await target.fetch(base)).status, 200)
    await assert.rejects(() => target.fetch(blocked))
    const window = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, devTools: false, spellcheck: false } })
    await window.loadURL(base)
    const websocketUrl = base.replace('http:', 'ws:') + 'hmr'
    const hmr = await window.webContents.executeJavaScript(
      'new Promise((resolve,reject)=>{const s=new WebSocket(' + JSON.stringify(websocketUrl) + ');const t=setTimeout(()=>{s.close();reject(new Error("HMR timeout"))},5000);s.onmessage=e=>{clearTimeout(t);s.close();resolve(e.data)};s.onerror=()=>{clearTimeout(t);reject(new Error("HMR failed"))}})'
    )
    assert.equal(hmr, 'hmr-ok')
    assert.equal(window.webContents.isDevToolsOpened(), false)
    window.destroy()
    console.log('Development Chromium network smoke passed: exact Vite HTTP/HMR; 9 denied proxy routes; DNS refusal; zero deny-server hits required by parent')
    app.exit(0)
  } catch (error) { console.error(error); app.exit(1) }
}

let root, allowedHits = 0, deniedHits = 0, hmrHits = 0
const sockets = new Set()
const allowed = createServer((_request, response) => { allowedHits++; response.writeHead(200, { 'content-type': 'text/html' }); response.end('<!doctype html><title>Synthetic network fixture</title>') })
const denied = createServer((_request, response) => { deniedHits++; response.end('must-not-be-reached') })
for (const server of [allowed, denied]) server.on('connection', socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)) })
denied.on('connection', () => { deniedHits++ })
allowed.on('upgrade', (request, socket) => {
  hmrHits++
  const accept = createHash('sha1').update(request.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n')
  socket.write(Buffer.concat([Buffer.from([0x81, 6]), Buffer.from('hmr-ok')]))
  socket.on('data', () => socket.end())
})
async function listen(server, host) {
  await new Promise((resolveListen, reject) => { server.once('error', reject); server.listen(0, host, resolveListen) })
  return server.address().port
}
try {
  root = await mkdtemp(join(appRoot, '.development-network-test-'))
  for (const name of ['profile', 'temp', 'logs', 'crash']) await mkdir(join(root, name), { recursive: true })
  const allowedPort = await listen(allowed, '127.0.0.1')
  const deniedPort = await listen(denied, '127.0.0.2')
  const base = 'http://127.0.0.1:' + allowedPort + '/'
  const blocked = 'http://127.0.0.2:' + deniedPort + '/'
  const outfile = join(root, 'harness.mjs')
  await build({
    absWorkingDir: appRoot,
    stdin: { contents: "import './src/main/config/developmentNetworkBootstrap.ts';\nvoid (" + networkProbe.toString() + ")()\n", resolveDir: appRoot, loader: 'js' },
    outfile, bundle: true, platform: 'node', format: 'esm', target: 'node22', packages: 'external', logLevel: 'silent'
  })
  const env = { ...process.env, TEMP: join(root, 'temp'), TMP: join(root, 'temp'), TMPDIR: join(root, 'temp'), VITE_DEV_SERVER_URL: base, GZBZ_NETWORK_SMOKE_ROOT: root, GZBZ_NETWORK_BLOCKED_URL: blocked }
  delete env.ELECTRON_RUN_AS_NODE
  const code = await new Promise((resolveExit, reject) => {
    // Conflicting inherited proxy flags must be neutralized by the real bootstrap.
    const child = spawn(electronPath, [outfile, '--user-data-dir=' + join(root, 'profile'), '--no-proxy-server', '--proxy-pac-url=http://invalid-pac.invalid/'], { cwd: appRoot, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    const timeout = setTimeout(() => { child.kill(); reject(new Error('Network smoke timeout')) }, 45000)
    child.stdout.on('data', bytes => process.stdout.write(bytes))
    child.stderr.on('data', bytes => process.stderr.write(bytes))
    child.on('error', error => { clearTimeout(timeout); reject(error) })
    child.on('exit', code => { clearTimeout(timeout); resolveExit(code) })
  })
  assert.equal(code, 0, 'Electron network smoke failed')
  assert.ok(allowedHits >= 2)
  assert.equal(hmrHits, 1)
  assert.equal(deniedHits, 0, 'A blocked origin received a socket or request')
} finally {
  for (const socket of sockets) socket.destroy()
  for (const server of [allowed, denied]) if (server.listening) await new Promise(resolveClose => server.close(resolveClose))
  if (root) await rm(root, { recursive: true, force: true })
}
