import { defineConfig } from 'vitest/config'
import { resolve } from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
// 原生模块和输出服务在 Windows 发布运行时验证；两组覆盖全部文件。
const electronTests = [
  'tests/unit/archiveRestoreGuard.test.ts',
  'tests/unit/archiveStorageAndBackup.test.ts',
  'tests/unit/archiveServiceWorkflow.test.ts',
  'tests/unit/archiveOcrAndHistoryMatch.test.ts',
  'tests/unit/archiveOcrPerspectiveFallback.test.ts',
  'tests/unit/archiveOcrSpeed.test.ts',
  'tests/unit/archiveAutoPipeline.test.ts',
  'tests/unit/archivePayrollBridge.test.ts',
  'tests/unit/archiveHubSyncService.test.ts',
  'tests/unit/developmentIsolation.test.ts',
  'tests/unit/temporaryPayrollOutputService.test.ts'
]
const testGroup = process.env.GZ_UNIT_TEST_GROUP
if (testGroup && !['host', 'electron'].includes(testGroup)) throw new Error('未知单元测试运行组')

export default defineConfig({
  resolve: {
    alias: {
      // 与打包主进程保持一致；SheetJS ESM 入口默认不加载 fs 和旧式编码表。
      'xlsx': require.resolve('xlsx'),
      '@shared': resolve(__dirname, 'src/shared'),
      '@renderer': resolve(__dirname, 'src/renderer/src'),
      '~': resolve(__dirname, 'src/shared')
    }
  },
  test: {
    // 只收 tests/unit 下的用例；scripts/ 下的 *.test.ts 是 esbuild 跑的旧断言脚本，
    // 由 tests/unit 里的包装用例引入执行，不让 vitest 直接当测试文件收集。
    include: testGroup === 'electron' ? electronTests : ['tests/unit/**/*.test.ts'],
    ...(testGroup === 'host' ? { exclude: electronTests } : {}),
    passWithNoTests: true,
    testTimeout: 15000,
    environment: 'node'
  }
})
