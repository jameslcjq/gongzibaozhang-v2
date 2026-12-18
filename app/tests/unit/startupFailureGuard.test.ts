import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

describe('启动初始化失败保护', () => {
  it('业务模块 IPC 初始化失败时明确提示并退出', () => {
    const source = readFileSync(resolve('src/main/main.ts'), 'utf8').replace(/\r\n/g, '\n')
    const start = source.indexOf('try {\n    registerAppIpc()')
    const end = source.indexOf('// 同步表分类登记与校验', start)
    const guarded = source.slice(start, end)
    expect(start).toBeGreaterThan(-1)
    expect(guarded).toContain('registerLicenseIpc()')
    expect(guarded).toContain("appendMainLog('fatal', 'startup', '业务模块初始化失败'")
    expect(guarded).toContain("dialog.showErrorBox(\n      '业务模块初始化失败'")
    expect(guarded).toContain('app.quit()')
    expect(guarded).toContain('return')
  })

  it('同步结构或采集初始化失败时停止业务启动', () => {
    const source = readFileSync(resolve('src/main/main.ts'), 'utf8').replace(/\r\n/g, '\n')
    const start = source.indexOf('// 同步基础表 + sync_uid 列')
    const end = source.indexOf('startExcelImportWatcher()', start)
    const guarded = source.slice(start, end)
    expect(start).toBeGreaterThan(-1)
    expect(guarded).toContain('await ensureSyncSchema(database)')
    expect(guarded).toContain('await initializeUnifiedSyncRuntime(database)')
    expect(guarded).toContain("dialog.showErrorBox(\n      '数据同步初始化失败'")
    expect(guarded).toContain('app.quit()')
    expect(guarded).toContain('return')
  })
})
