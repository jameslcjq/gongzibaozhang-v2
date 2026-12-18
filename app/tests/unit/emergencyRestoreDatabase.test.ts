import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

// 用同样执行真实 SQLite 查询的适配器替代 Electron 原生 ABI，检查逻辑不 mock。
vi.mock('node:module', async () => {
  const { DatabaseSync } = await import('node:sqlite')
  return { createRequire: () => () => class {
    db: DatabaseSync
    constructor(path: string) { this.db = new DatabaseSync(path, { readOnly: true }) }
    pragma(sql: string) { return this.db.prepare(`PRAGMA ${sql}`).all() }
    prepare(sql: string) { return this.db.prepare(sql) }
    close() { this.db.close() }
  } }
})

import { inspectEmergencyRestoreDatabase } from '../../src/main/services/emergencyRestoreDatabase'

const roots: string[] = []
function pathForTest(): string {
  const root = mkdtempSync(join(tmpdir(), 'emergency-db-test-'))
  roots.push(root)
  return join(root, 'candidate.sqlite')
}
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

describe('R-GZ-20261013-37 应急候选库只读检查', () => {
  it('损坏库被实际 SQLite 拒绝', () => {
    const path = pathForTest()
    writeFileSync(path, '这不是SQLite数据库')
    expect(() => inspectEmergencyRestoreDatabase(path)).toThrow()
  })
  it('合法库读取明确单位，缺少单位拒绝', () => {
    const path = pathForTest()
    const db = new DatabaseSync(path)
    db.exec('CREATE TABLE app_settings (key TEXT, value TEXT)')
    db.close()
    expect(() => inspectEmergencyRestoreDatabase(path)).toThrow('缺少明确单位')
    const writer = new DatabaseSync(path)
    writer.prepare('INSERT INTO app_settings VALUES (?,?)').run('unit', JSON.stringify({ unitFullName: '虚构学校', unitImportCode: 'TEST' }))
    writer.close()
    expect(inspectEmergencyRestoreDatabase(path)).toEqual({ unitFullName: '虚构学校', unitImportCode: 'TEST' })
  })
})
