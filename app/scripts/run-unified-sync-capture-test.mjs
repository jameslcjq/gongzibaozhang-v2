import { spawnSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import electronPath from 'electron'
import { build } from 'esbuild'

const tempDir = await mkdtemp(resolve('.sync-capture-test-'))
const outfile = join(tempDir, 'harness.mjs')
const fixtureRoot = join(tempDir, 'fixture')
const namespace = 'sync-capture-test'
function canonicalModulePath(value) {
  const absolute = resolve(value).replace(/\.(?:[cm]?[jt]s|[jt]sx)$/, '')
  return process.platform === 'win32' ? absolute.toLowerCase() : absolute
}
const productionPaths = canonicalModulePath('src/main/config/paths.ts')
const productionIsolation = canonicalModulePath('src/main/config/developmentIsolation.ts')
const fixtureSource = "\nimport { app } from 'electron'\nimport { lstatSync, mkdirSync, realpathSync } from 'node:fs'\nimport { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'\nexport const fixtureRoot = __FIXTURE_LITERAL__\nexport function assertFixturePath(candidate) {\n  if (typeof candidate !== 'string' || !isAbsolute(candidate)) throw new Error('Sync test requires an absolute fixture path')\n  const absolute = resolve(candidate), remainder = relative(fixtureRoot, absolute)\n  if (remainder === '..' || remainder.startsWith('..' + sep) || isAbsolute(remainder)) throw new Error('Sync test path escaped its fixture')\n  let current = absolute\n  for (;;) {\n    let stat\n    try { stat = lstatSync(current) } catch (error) { if (error?.code !== 'ENOENT') throw error }\n    if (stat) {\n      const actual = realpathSync(current)\n      const same = process.platform === 'win32' ? actual.toLowerCase() === current.toLowerCase() : actual === current\n      if (stat.isSymbolicLink() || (stat.isFile() && stat.nlink > 1) || !same) throw new Error('Sync test rejects aliased fixture paths')\n    }\n    const parent = dirname(current)\n    if (parent === current) break\n    current = parent\n  }\n  return absolute\n}\nmkdirSync(fixtureRoot, { recursive: true })\nassertFixturePath(fixtureRoot)\nexport const dataRoot = join(fixtureRoot, 'data')\nexport const dataOutputRoot = join(fixtureRoot, 'data-output')\nexport const businessImportRoot = join(fixtureRoot, 'import')\nexport const importFolder = businessImportRoot\nexport const salaryOutputRoot = join(fixtureRoot, 'salary-output')\nexport const desktopInstallRoot = join(fixtureRoot, 'install')\nconst profileRoot = join(fixtureRoot, 'profile'), sessionRoot = join(fixtureRoot, 'session'), tempRoot = join(fixtureRoot, 'temp')\nconst logsRoot = join(fixtureRoot, 'logs'), crashRoot = join(fixtureRoot, 'crash-dumps')\nconst folders = [dataRoot, dataOutputRoot, businessImportRoot, salaryOutputRoot, desktopInstallRoot, profileRoot, sessionRoot, tempRoot, logsRoot, crashRoot]\nexport function ensureBusinessFolders() { for (const folder of folders) mkdirSync(assertFixturePath(folder), { recursive: true }) }\nensureBusinessFolders()\napp.setPath('userData', profileRoot)\napp.setPath('sessionData', sessionRoot)\napp.setPath('temp', tempRoot)\napp.setPath('logs', logsRoot)\napp.setPath('crashDumps', crashRoot)\nprocess.env.TEMP = tempRoot\nprocess.env.TMP = tempRoot\nprocess.env.TMPDIR = tempRoot\nexport const appDisplayName = 'Unified sync test fixture'\nexport const payrollInstance = Object.freeze({\n  id: 'main', displayName: appDisplayName, isSecondary: false, businessRoot: fixtureRoot,\n  dataRoot, installRoot: desktopInstallRoot, businessImportRoot, importFolder, salaryOutputRoot, dataOutputRoot,\n  legacySalaryOutputRoot: join(dataRoot, 'legacy-salary-output'), tempRoot, userDataRoot: profileRoot,\n  portalPartitionPrefix: 'sync-capture-test', shortcutSuffix: ''\n})\n".replace('__FIXTURE_LITERAL__', () => JSON.stringify(fixtureRoot))
const pathsSource = "\nimport { existsSync } from 'node:fs'\nimport { basename, dirname, extname, join } from 'node:path'\nimport { assertFixturePath, dataRoot, dataOutputRoot } from 'sync-capture-test:fixture'\nexport { appDisplayName, dataRoot, dataOutputRoot, ensureBusinessFolders, businessImportRoot, importFolder, payrollInstance, salaryOutputRoot, desktopInstallRoot } from 'sync-capture-test:fixture'\nexport function getDataPath(...segments) { return assertFixturePath(join(dataRoot, ...segments)) }\nexport function getUniqueDataOutputPath(fileName) {\n  const fullPath = assertFixturePath(join(dataOutputRoot, fileName))\n  if (!existsSync(fullPath)) return fullPath\n  const directory = dirname(fullPath), extension = extname(fullPath), stem = basename(fullPath, extension)\n  let index = 2\n  for (;;) {\n    const candidate = assertFixturePath(join(directory, stem + '(' + index + ')' + extension))\n    if (!existsSync(candidate)) return candidate\n    index += 1\n  }\n}\n"
const isolationSource = "\nimport { assertFixturePath } from 'sync-capture-test:fixture'\n// Build-time test adapter only. Never imported by application code.\nexport function isIsolatedDevelopment() { return false }\nexport function assertDevelopmentExternalAction(action) {\n  if (action !== '同步身份' && action !== '统一同步') throw new Error('Unexpected external action in sync fixture: ' + action)\n}\nexport function assertDevelopmentFilePath(candidate) { assertFixturePath(candidate) }\nexport function developmentCheckedPath(candidate) { return assertFixturePath(candidate) }\nexport function assertDevelopmentDatabaseFile(candidate) { assertFixturePath(candidate) }\n// The unchanged harness creates synthetic schemas and injects its databases.\nexport function validateDevelopmentDatabase(_database) {}\n"

const virtualSources = new Map([['fixture', fixtureSource], ['paths', pathsSource], ['isolation', isolationSource]])
const fixturePlugin = {
  name: 'isolated-sync-capture-fixture',
  setup(buildContext) {
    buildContext.onResolve({ filter: /^sync-capture-test:/ }, args => {
      const name = args.path.slice('sync-capture-test:'.length)
      if (!virtualSources.has(name)) throw new Error('Unknown sync fixture module: ' + name)
      return { path: name, namespace }
    })
    buildContext.onResolve({ filter: /.*/ }, args => {
      if (!isAbsolute(args.path) && !args.path.startsWith('.')) return null
      const candidate = canonicalModulePath(resolve(args.resolveDir, args.path))
      if (candidate === productionPaths) return { path: 'paths', namespace }
      if (candidate === productionIsolation) return { path: 'isolation', namespace }
      return null
    })
    buildContext.onLoad({ filter: /.*/, namespace }, args => ({ contents: virtualSources.get(args.path), loader: 'js', resolveDir: process.cwd() }))
  }
}
try {
  const entry = "import { app } from 'electron'; try { await import('sync-capture-test:fixture'); await import(" + JSON.stringify(resolve('scripts/unified-sync-capture-harness.ts')) + "); } catch(error) { console.error(error); app.exit(1); }"
  const result = await build({
    stdin: { contents: entry, resolveDir: process.cwd(), sourcefile: 'sync-capture-test-entry.mjs', loader: 'js' },
    outfile, bundle: true, platform: 'node', format: 'esm', target: 'node20',
    banner: { js: "import { fileURLToPath as testFileURLToPath } from 'node:url'; import { dirname as testDirname } from 'node:path'; const __dirname = testDirname(testFileURLToPath(import.meta.url));" },
    external: ['electron', 'better-sqlite3', 'yauzl'], plugins: [fixturePlugin], metafile: true, logLevel: 'silent'
  })
  const inputs = Object.keys(result.metafile.inputs)
  for (const input of inputs) {
    if (input.startsWith(namespace + ':')) continue
    const candidate = canonicalModulePath(input)
    if (candidate === productionPaths || candidate === productionIsolation) throw new Error('Production path/runtime module leaked into sync test bundle: ' + input)
  }
  for (const name of virtualSources.keys()) if (!inputs.includes(namespace + ':' + name)) throw new Error('Sync fixture adapter missing: ' + name)
  const child = spawnSync(electronPath, [outfile], { cwd: process.cwd(), encoding: 'utf-8', windowsHide: true, timeout: 120_000 })
  if (child.stdout) process.stdout.write(child.stdout)
  if (child.stderr) process.stderr.write(child.stderr)
  if (child.error) throw child.error
  if (child.status !== 0) process.exitCode = child.status ?? 1
} finally {
  await rm(tempDir, { recursive: true, force: true })
}
