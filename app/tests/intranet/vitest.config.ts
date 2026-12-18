import { defineConfig } from 'vitest/config'
import { resolve } from 'node:path'

// 独立的已知缺陷验收，不属于绿色单元基线。未修复时必须非零退出。
export default defineConfig({
  root: resolve(__dirname, '../..'),
  test: { include: ['tests/intranet/*.test.ts'], environment: 'node', maxWorkers: 1 }
})
