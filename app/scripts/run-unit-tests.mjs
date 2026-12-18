import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)
const vitest = resolve(root, 'node_modules/vitest/vitest.mjs')
const args = ['run', '--maxWorkers=4', ...process.argv.slice(2)]
function groupArguments(group) {
  // 保留两份机器可读报告，避免后一组覆盖前一组的 --outputFile。
  return args.map((arg, index) => {
    if (arg.startsWith('--outputFile=')) return `${arg}.${group}.json`
    if (index > 0 && args[index - 1] === '--outputFile') return `${arg}.${group}.json`
    return arg
  })
}
// 不重编译依赖，不因一组失败而漏跑另一组。两组 include/exclude 互补。
for (const group of ['host', 'electron']) {
  const useElectron = group === 'electron' && process.platform === 'win32'
  const env = { ...process.env, GZ_UNIT_TEST_GROUP: group }
  delete env.ELECTRON_RUN_AS_NODE
  if (useElectron) env.ELECTRON_RUN_AS_NODE = '1'
  console.log(`\n[unit:${group}] ${useElectron ? 'Electron Node' : 'Host Node'}`)
  const result = spawnSync(useElectron ? require('electron') : process.execPath, [vitest, ...groupArguments(group)], {
    cwd: root, env, stdio: 'inherit', windowsHide: true
  })
  if (result.error) console.error(result.error)
  if (result.error || result.status !== 0) process.exitCode = 1
}
