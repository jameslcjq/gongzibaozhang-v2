import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => 'D:/test', getName: () => 'gongzi-test' }
}))
import {
  exec,
  runAtomicSchemaUpgrade,
  type DatabaseConnection
} from '../../src/main/db/connection'

describe('数据库结构升级原子性', () => {
  it('补列后的数据回填失败时回滚列，下次启动仍可完整重试', async () => {
    const raw = new DatabaseSync(':memory:')
    const database = raw as unknown as DatabaseConnection
    raw.exec('CREATE TABLE runs (id INTEGER PRIMARY KEY, legacy_status TEXT)')
    raw.exec("INSERT INTO runs (legacy_status) VALUES ('success')")

    await expect(runAtomicSchemaUpgrade(database, async () => {
      await exec(database, "ALTER TABLE runs ADD COLUMN voucher_push_status TEXT DEFAULT 'not-pushed'")
      await exec(database, "UPDATE missing_table SET value = 'x'")
    })).rejects.toThrow(/missing_table/)

    expect(raw.prepare('PRAGMA table_info(runs)').all().map((row: any) => row.name))
      .not.toContain('voucher_push_status')

    await runAtomicSchemaUpgrade(database, async () => {
      await exec(database, "ALTER TABLE runs ADD COLUMN voucher_push_status TEXT DEFAULT 'not-pushed'")
      await exec(database, "UPDATE runs SET voucher_push_status = 'success'")
    })
    expect((raw.prepare('SELECT voucher_push_status FROM runs').get() as any).voucher_push_status)
      .toBe('success')
    raw.close()
  })
})
