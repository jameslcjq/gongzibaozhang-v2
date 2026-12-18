import { spawnSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import electronPath from 'electron'
import { build } from 'esbuild'
if (process.platform !== 'win32' || !process.env.LOCALAPPDATA) {
  throw new Error('安全集成测试需要 Windows 和 LOCALAPPDATA，以验证真实开发隔离策略')
}
const dir = await mkdtemp(resolve('.electron-security-'))
let fixtureRoot
try {
  fixtureRoot = await mkdtemp(join(process.env.LOCALAPPDATA, 'gongzi-security-test-'))
  const outfile = join(dir, 'harness.mjs')
  await build({ entryPoints: [resolve('scripts/electron-security-harness.ts')], outfile, bundle: true, platform: 'node', format: 'esm', packages: 'external' })
  const env = { ...process.env, GZ_SECURITY_FIXTURE_ROOT: fixtureRoot, PAYROLL_DEV_DATA_ROOT: fixtureRoot }
  delete env.ELECTRON_RUN_AS_NODE
  const result = spawnSync(electronPath, [outfile], { cwd: process.cwd(), env, encoding: 'utf8', windowsHide: true, timeout: 60_000 })
  if (result.stdout) process.stdout.write(result.stdout)
  if (result.stderr) process.stderr.write(result.stderr)
  if (result.error) throw result.error
  process.exitCode = result.status ?? 1
} finally {
  // 子进程退出后再清理 Chromium profile；路径仅来自本次 mkdtemp。
  if (fixtureRoot) await rm(fixtureRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  await rm(dir, { recursive: true, force: true })
}
