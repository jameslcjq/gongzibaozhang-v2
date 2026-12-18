import { app, BrowserWindow, ipcMain } from 'electron'
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { Worker } from 'node:worker_threads'
import { trustMainWindow, assertTrustedIpcSender } from '../src/main/ipc/ipcGuard'
import { readExternalWorkbook, loadExcelJsWorkbook } from '../src/main/services/readExternalWorkbook'
import { EXTERNAL_FILE_LIMITS } from '../src/main/security/externalFileGuard'
import { DEVELOPMENT_FORMAT, DEVELOPMENT_MARKER, validateDevelopmentRoot } from '../src/main/config/developmentIsolationPolicy'
import { assertNoPathAliases, getDevelopmentRoot } from '../src/main/config/developmentIsolation'

const require = createRequire(import.meta.url)
const root = validateDevelopmentRoot(process.env.GZ_SECURITY_FIXTURE_ROOT || '', process.env.LOCALAPPDATA || '', resolve('..'))
assertNoPathAliases(root)
writeFileSync(join(root, DEVELOPMENT_MARKER), JSON.stringify({ format: DEVELOPMENT_FORMAT, copyReady: true }), { flag: 'wx' })
assert.equal(getDevelopmentRoot(), root)
for (const folder of ['userData', 'session', 'temp', 'logs', 'crashes']) mkdirSync(join(root, folder))
app.setPath('userData', join(root, 'userData'))
app.setPath('sessionData', join(root, 'session'))
app.setPath('temp', join(root, 'temp'))
app.setPath('logs', join(root, 'logs'))
app.setPath('crashDumps', join(root, 'crashes'))
app.disableHardwareAcceleration()
const windows: BrowserWindow[] = []
const artifactRoot = resolve(process.env.GZ_SECURITY_APP_ROOT || '.')
async function main() {
try {
  await app.whenReady()
  const html = join(root, 'index.html')
  const csp = readFileSync(join(artifactRoot, 'dist/index.html'), 'utf8').match(/<meta http-equiv="Content-Security-Policy"[^>]*>/)?.[0]
  assert(csp, '构建页面缺少 CSP')
  writeFileSync(html, `${csp}<p>security test</p><script>globalThis.inlineRan=true</script>`)
  const preferences = { preload: join(artifactRoot, 'dist-electron/preload.js'), sandbox: true, contextIsolation: true, nodeIntegration: false,
    additionalArguments: ['--payroll-instance-summary=' + encodeURIComponent(JSON.stringify({ id: 1, displayName: 'isolated-test' }))] }
  const win = new BrowserWindow({ show: false, webPreferences: preferences })
  windows.push(win)
  trustMainWindow(win.webContents, pathToFileURL(html).href)
  ipcMain.handle('app:get-version', event => { assertTrustedIpcSender(event); return 'verified' })
  await win.loadFile(html)
  assert.equal(await win.webContents.executeJavaScript('window.salaryApi.getAppVersion()'), 'verified')
  assert.deepEqual(await win.webContents.executeJavaScript('({node:typeof require, inline:!!globalThis.inlineRan, id:window.salaryApi.appInstance.id})'), { node: 'undefined', inline: false, id: 1 })
  const foreign = new BrowserWindow({ show: false, webPreferences: preferences })
  windows.push(foreign)
  await foreign.loadFile(html)
  await assert.rejects(() => foreign.webContents.executeJavaScript('window.salaryApi.getAppVersion()'), /可信主窗口/)
  const XLSX = require('xlsx')
  const file = join(root, 'sample.xlsx')
  const book = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['姓名', '金额'], ['张三', 123.45]]), '工资')
  XLSX.writeFile(book, file)
  assert.throws(() => readExternalWorkbook(resolve(root, '..', 'outside.xlsx')), /独立数据目录以外/)
  const parsed = await readExternalWorkbook(file)
  assert.equal(parsed.Sheets['工资'].B2.v, 123.45)
  const ExcelJS = require('exceljs')
  const model = new ExcelJS.Workbook()
  await loadExcelJsWorkbook(file, model)
  assert.equal(model.worksheets[0].getCell('A2').value, '张三')
  const packagedResult: any = await new Promise((resolve, reject) => {
    const worker = new Worker(readFileSync(join(artifactRoot, 'workers/workbook.cjs'), 'utf8'), {
      eval: true, workerData: { filePath: file, limits: EXTERNAL_FILE_LIMITS, requireFrom: join(artifactRoot, 'package.json') }
    })
    const timeout = setTimeout(() => { void worker.terminate(); reject(new Error('包内工作簿解析超时')) }, 30000)
    worker.once('message', message => { clearTimeout(timeout); void worker.terminate(); message.ok ? resolve(message.value) : reject(new Error(message.error)) })
    worker.once('error', error => { clearTimeout(timeout); reject(error) })
  })
  assert.equal(packagedResult.Sheets['工资'].B2.v, 123.45)
  console.log('Electron 安全回归通过：沙箱 preload、CSP、主窗口 IPC、隔离目录越界拒绝、SheetJS/ExcelJS 后台解析')
} catch (error) {
  console.error(error)
  process.exitCode = 1
} finally {
  for (const win of windows) win.destroy()
  app.exit(process.exitCode || 0)
}

}
void main()
