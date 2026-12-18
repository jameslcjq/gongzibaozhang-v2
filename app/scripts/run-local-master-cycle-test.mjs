import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'

// 调用实际月结服务；只替换数据库连接、外部计算依赖和文件根，不再复刻闭环算法。
const result = spawnSync(process.execPath, [
  resolve('node_modules/vitest/vitest.mjs'), 'run',
  'tests/unit/monthlyPayrollLifecyclePersistence.test.ts',
  'tests/unit/integratedSalaryImportMode.test.ts',
  'tests/unit/integratedSalaryImportPersistence.test.ts'
], { cwd: process.cwd(), stdio: 'inherit', windowsHide: true, timeout: 30000 })
if (result.error) throw result.error
process.exitCode = result.status ?? 1
