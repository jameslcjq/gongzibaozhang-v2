import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import electronPath from 'electron'
import { build } from 'esbuild'

const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
assert.equal(process.platform, 'win32', 'Run this smoke test on Windows')
assert.ok(process.env.LOCALAPPDATA, 'LOCALAPPDATA is required')

async function runtimeProbe() {
  const assert = (await import('node:assert/strict')).default
  const fs = (await import('node:fs')).default
  const path = await import('node:path')
  const { createRequire, syncBuiltinESMExports } = await import('node:module')
  const { createHash } = await import('node:crypto')
  const electron = await import('electron')
  const { app } = electron
  const root = process.env.GZBZ_ISOLATION_SMOKE_ROOT
  const require = createRequire(import.meta.url)
  let checks = 0
  function samePath(a, b) { assert.equal(path.resolve(a).toLowerCase(), path.resolve(b).toLowerCase()) }
  function contained(candidate) {
    assert.equal(typeof candidate, 'string')
    assert.ok(path.isAbsolute(candidate))
    const rest = path.relative(root, candidate)
    assert.ok(rest !== '..' && !rest.startsWith('..' + path.sep) && !path.isAbsolute(rest), 'Fixture escape')
    return candidate
  }
  const transports = [
    (await import('node:http')).default, (await import('node:https')).default,
    (await import('node:net')).default, (await import('node:tls')).default, (await import('node:dgram')).default
  ]
  async function withoutIO(label, operation) {
    const restored = [], attempts = []
    function trap(object, key) {
      if (typeof object[key] !== 'function') return
      const original = object[key]
      object[key] = function () { attempts.push(key); throw new Error('Unexpected I/O in ' + label + ': ' + key) }
      restored.push(() => { object[key] = original })
    }
    try {
      for (const key of Object.keys(fs)) if (!/^[A-Z]/.test(key)) trap(fs, key)
      for (const key of Object.keys(fs.promises)) trap(fs.promises, key)
      for (const transport of transports) for (const key of ['request', 'get', 'connect', 'createConnection', 'createServer', 'createSocket']) trap(transport, key)
      trap(globalThis, 'fetch')
      trap(electron.net, 'request')
      trap(electron.net, 'fetch')
      syncBuiltinESMExports()
      await operation()
    } finally {
      for (const restore of restored.reverse()) restore()
      syncBuiltinESMExports()
    }
    assert.deepEqual(attempts, [], label + ' attempted I/O')
    checks += 1
  }
  try {
    assert.equal(process.platform, 'win32')
    assert.equal(process.type, 'browser')
    assert.equal(app.isPackaged, false)
    assert.ok(root)
    contained(root)
    const bootstrap = path.join(root, 'bootstrap')
    for (const name of ['profile', 'temp', 'logs', 'crashes']) fs.mkdirSync(path.join(bootstrap, name), { recursive: true })
    app.setPath('userData', path.join(bootstrap, 'profile'))
    app.setPath('sessionData', path.join(bootstrap, 'profile'))
    app.setPath('temp', path.join(bootstrap, 'temp'))
    app.setPath('logs', path.join(bootstrap, 'logs'))
    app.setPath('crashDumps', path.join(bootstrap, 'crashes'))
    const isolation = await import('./src/main/config/developmentIsolation.ts')
    assert.equal(isolation.isIsolatedDevelopment(), true)
    delete process.env.PAYROLL_DEV_DATA_ROOT
    await withoutIO('missing root', async () => assert.throws(() => isolation.getDevelopmentRoot(), /开发数据目录/))
    for (const candidate of ['D:\\laojiu\\gzbz', 'D:\\laojiu\\gzbz2']) {
      process.env.PAYROLL_DEV_DATA_ROOT = candidate
      await withoutIO('production root', async () => assert.throws(() => isolation.getDevelopmentRoot(), /开发数据目录/))
    }
    process.env.PAYROLL_DEV_DATA_ROOT = root
    fs.writeFileSync(path.join(root, '.gzbz-isolated-development.json'), JSON.stringify({ format: 'gzbz.isolated-development.v1', copyReady: true }), { flag: 'wx' })
    const databasePath = path.join(root, 'gzbzdata', 'salary-system.sqlite')
    fs.mkdirSync(path.dirname(databasePath), { recursive: true })
    const Database = require('better-sqlite3')
    const fixture = new Database(databasePath)
    try {
      fixture.exec(`
        CREATE TABLE app_settings(key TEXT PRIMARY KEY, value TEXT);
        CREATE TABLE sync_nodes(node_id TEXT);
        CREATE TABLE sync_local_state(key TEXT PRIMARY KEY, value TEXT);
        CREATE TABLE sync_runtime_flags(key TEXT PRIMARY KEY, value TEXT);
        INSERT INTO sync_runtime_flags VALUES('suppress_capture', '1');
        CREATE TABLE synthetic_payroll(path TEXT, snapshot TEXT);
      `)
      fixture.prepare('INSERT INTO synthetic_payroll VALUES (?, ?)').run(path.join(root, '工资数据', 'synthetic.txt'), JSON.stringify({ source: path.join(root, '数据导入', 'synthetic.txt') }))
    } finally { fixture.close() }
    samePath(isolation.getDevelopmentRoot(), root)
    isolation.validateDevelopmentTree()
    isolation.assertDevelopmentDatabaseFile(databasePath)
    assert.throws(() => isolation.assertDevelopmentDatabaseFile(path.join(root, 'absent.sqlite')))
    const hash = () => createHash('sha256').update(fs.readFileSync(databasePath)).digest('hex')
    const before = hash()
    const readonly = new Database(databasePath, { readonly: true, fileMustExist: true })
    try {
      assert.equal(readonly.pragma('integrity_check', { simple: true }), 'ok')
      isolation.validateDevelopmentDatabase(readonly)
      assert.equal(readonly.prepare('SELECT COUNT(*) AS n FROM synthetic_payroll').get().n, 1)
    } finally { readonly.close() }
    assert.equal(hash(), before)
    checks += 1
    const paths = await import('./src/main/config/paths.ts')
    assert.equal(paths.isDevelopmentDataMode, true)
    assert.equal(paths.dataRootResolution.reason, 'ok')
    samePath(paths.payrollInstance.businessRoot, root)
    assert.match(paths.appDisplayName, /DEVELOPMENT/)
    assert.ok(paths.appDisplayName.includes(paths.dataRoot))
    assert.equal(paths.portalPartitionPrefix, 'isolated-development-disabled')
    for (const name of ['dataRoot','desktopInstallRoot','businessImportRoot','importFolder','importSucceededFolder','importFailedFolder','portalDownloadStagingFolder','portalDownloadPendingFolder','salaryOutputRoot','dataOutputRoot','legacySalaryOutputRoot','tempRoot','automationDebugRoot']) contained(paths[name])
    paths.ensureBusinessFolders()
    samePath(app.getPath('userData'), paths.payrollInstance.userDataRoot)
    samePath(app.getPath('sessionData'), paths.payrollInstance.userDataRoot)
    samePath(app.getPath('temp'), paths.tempRoot)
    for (const name of ['TEMP', 'TMP', 'TMPDIR']) samePath(process.env[name], paths.tempRoot)
    for (const [name, base] of [['getDataPath', paths.dataRoot], ['getImportPath', paths.importFolder], ['getBusinessImportPath', paths.businessImportRoot], ['getDataOutputPath', paths.dataOutputRoot], ['getTempPath', paths.tempRoot], ['getSalaryOutputPath', paths.salaryOutputRoot]]) {
      samePath(paths[name]('synthetic.txt'), path.join(base, 'synthetic.txt'))
      contained(paths[name]('synthetic.txt'))
      assert.throws(() => paths[name]('..', '..', '..', '..', 'outside.txt'))
    }
    samePath(paths.getSalaryPeriodOutputPath(2026, 1, 'synthetic.txt'), path.join(paths.salaryOutputRoot, '2026-01', 'synthetic.txt'))
    samePath(paths.getMonthlyPayrollTempPath(2026, 1, 'synthetic.txt'), path.join(paths.tempRoot, '工资报账', '2026-01', 'synthetic.txt'))
    // 根目录的同名文件不影响当天目录，只有当天目录中的冲突才递增序号。
    fs.writeFileSync(paths.getDataOutputPath('synthetic.txt'), 'root', { flag: 'wx' })
    const datedOutput = path.join(paths.dataOutputRoot, paths.outputDateKey())
    const firstOutput = contained(paths.getUniqueDataOutputPath('synthetic.txt'))
    samePath(firstOutput, path.join(datedOutput, 'synthetic.txt'))
    fs.writeFileSync(firstOutput, 'synthetic', { flag: 'wx' })
    samePath(paths.getUniqueDataOutputPath('synthetic.txt'), path.join(datedOutput, 'synthetic(2).txt'))
    assert.equal(fs.readFileSync(firstOutput, 'utf8'), 'synthetic')
    const legacyPeriod = path.join(paths.legacySalaryOutputRoot, '2026-01')
    fs.mkdirSync(legacyPeriod, { recursive: true })
    samePath(paths.resolveSalaryPeriodOutputDirForRead(2026, 1), legacyPeriod)
    for (const candidate of ['D:\\laojiu\\gzbz\\synthetic.txt', root + '-outside\\synthetic.txt', root + '\\..\\outside.txt', root + '\\synthetic.txt:stream', '\\\\server\\share\\synthetic.txt', '\\\\?\\' + root + '\\synthetic.txt']) {
      assert.throws(() => isolation.assertDevelopmentFilePath(candidate), /独立数据目录以外/)
      assert.throws(() => paths.assertInsideBusinessRoots(candidate))
    }
    checks += 1
    const aliasTarget = path.join(root, 'alias-target'), junction = path.join(root, 'junction')
    fs.mkdirSync(aliasTarget)
    fs.symlinkSync(aliasTarget, junction, 'junction')
    try {
      assert.throws(() => isolation.assertDevelopmentFilePath(path.join(junction, 'file.txt')), /路径别名/)
      assert.throws(() => isolation.validateDevelopmentTree(), /路径别名/)
    } finally { fs.unlinkSync(junction) }
    const dangling = path.join(root, 'dangling-junction')
    fs.symlinkSync(path.join(root, 'absent-target'), dangling, 'junction')
    try { assert.throws(() => isolation.assertNoPathAliases(dangling), /路径别名/) }
    finally { fs.unlinkSync(dangling) }
    const original = path.join(root, 'hardlink-source.txt'), hardlink = path.join(root, 'hardlink-alias.txt')
    fs.writeFileSync(original, 'synthetic', { flag: 'wx' })
    fs.linkSync(original, hardlink)
    try {
      assert.throws(() => isolation.assertDevelopmentFilePath(hardlink), /路径别名/)
      assert.throws(() => isolation.validateDevelopmentTree(), /路径别名/)
    } finally { fs.unlinkSync(hardlink) }
    isolation.validateDevelopmentTree()
    checks += 1
    const engine = await import('./src/main/services/sync/syncEngine.ts')
    const identity = await import('./src/main/services/sync/syncIdentity.ts')
    let databaseTouches = 0
    const poison = new Proxy({}, { get() { databaseTouches += 1; throw new Error('Blocked gateway touched its DB') } })
    await withoutIO('runtime IPC', async () => {
      for (const channel of ['sync:run','sync:get-status','sync:create-initial-package','sync:download','integration:exec-in-all-frames','history-salary:resync-period','backup:restore-full','app:open-path','print:current-view']) {
        assert.throws(() => isolation.assertDevelopmentIpc(channel), /开发隔离模式已禁用外部业务操作/)
      }
    })
    const calls = [
      ['runUnifiedSync', () => engine.runUnifiedSync(poison)],
      ['performUnifiedSync', () => engine.performUnifiedSync(poison)],
      ['initializeUnifiedSyncRuntime', () => engine.initializeUnifiedSyncRuntime(poison)],
      ['createUnifiedSyncInitialPackage', () => engine.createUnifiedSyncInitialPackage(poison)],
      ['importUnifiedSyncInitialPackage', () => engine.importUnifiedSyncInitialPackage(poison)],
      ['resetUnifiedSync', () => engine.resetUnifiedSync(poison)],
      ['listUnifiedSyncConflicts', () => engine.listUnifiedSyncConflicts(poison)],
      ['resolveUnifiedSyncConflict', () => engine.resolveUnifiedSyncConflict(poison, 1, 'keep-local')],
      ['applyIncomingChanges', () => engine.applyIncomingChanges(poison, undefined, [], 'synthetic')],
      ['ensureLocalSyncNode', () => identity.ensureLocalSyncNode(poison)],
      ['getUnifiedSyncStatus', () => identity.getUnifiedSyncStatus(poison)],
      ['getLocalSyncIdentity', () => identity.getLocalSyncIdentity(poison)],
      ['getUnifiedSyncMediaFolder', () => identity.getUnifiedSyncMediaFolder(poison)],
      ['chooseUnifiedSyncMedia', () => identity.chooseUnifiedSyncMedia(poison)],
      ['readPairingKey', () => identity.readPairingKey(poison)],
      ['storePairingKey', () => identity.storePairingKey(Buffer.alloc(32))]
    ]
    for (const [name, call] of calls) await withoutIO(name, async () => await assert.rejects(async () => call(), /开发隔离模式已禁用外部业务操作/))
    assert.equal(databaseTouches, 0)
    assert.equal(hash(), before)
    console.log('Development isolation Electron smoke passed: ' + checks + ' checks')
    app.exit(0)
  } catch (error) { console.error(error); app.exit(1) }
}

let bundleRoot, fixtureRoot
try {
  bundleRoot = await mkdtemp(join(appRoot, '.development-isolation-test-'))
  fixtureRoot = await mkdtemp(join(process.env.LOCALAPPDATA, 'gzbz-isolation-smoke-'))
  const bootstrapTemp = join(fixtureRoot, 'bootstrap', 'temp')
  await mkdir(bootstrapTemp, { recursive: true })
  const outfile = join(bundleRoot, 'harness.mjs')
  const result = await build({
    stdin: { contents: 'await (' + runtimeProbe.toString() + ')()\n', sourcefile: 'development-isolation-runtime-entry.mjs', resolveDir: appRoot, loader: 'js' },
    outfile, bundle: true, platform: 'node', format: 'esm', target: 'node22', packages: 'external', metafile: true, logLevel: 'silent',
    banner: { js: "import { fileURLToPath as smokeFileURLToPath } from 'node:url'; import { dirname as smokeDirname } from 'node:path'; const __dirname = smokeDirname(smokeFileURLToPath(import.meta.url));" }
  })
  const inputs = new Set(Object.keys(result.metafile.inputs).map(input => resolve(appRoot, input).replaceAll('\\', '/').toLowerCase()))
  for (const required of ['src/main/config/developmentIsolation.ts','src/main/config/developmentIsolationPolicy.ts','src/main/config/paths.ts','src/main/services/sync/syncEngine.ts','src/main/services/sync/syncIdentity.ts']) {
    assert.ok(inputs.has(resolve(appRoot, required).replaceAll('\\', '/').toLowerCase()), 'Actual module missing: ' + required)
  }
  const env = { ...process.env, GZBZ_ISOLATION_SMOKE_ROOT: fixtureRoot, TEMP: bootstrapTemp, TMP: bootstrapTemp, TMPDIR: bootstrapTemp }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.PAYROLL_DEV_DATA_ROOT
  for (const key of Object.keys(env)) if (key.startsWith('FPGL_') || key.startsWith('PAYROLL_TEST_LICENSE_')) delete env[key]
  const child = spawnSync(electronPath, ['--user-data-dir=' + join(fixtureRoot, 'bootstrap', 'profile'), outfile], {
    cwd: appRoot, env, encoding: 'utf8', windowsHide: true, timeout: 90_000
  })
  if (child.stdout) process.stdout.write(child.stdout)
  if (child.stderr) process.stderr.write(child.stderr)
  if (child.error) throw child.error
  assert.equal(child.signal, null)
  assert.equal(child.status, 0, 'Electron isolation smoke failed')
} finally {
  // Only newly allocated disposable fixture directories are removed.
  if (fixtureRoot) await rm(fixtureRoot, { recursive: true, force: true })
  if (bundleRoot) await rm(bundleRoot, { recursive: true, force: true })
}
