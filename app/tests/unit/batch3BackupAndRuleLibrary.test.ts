import { DatabaseSync } from 'node:sqlite'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createDefaultUnifiedRuleLibrary } from '../../src/shared/ruleLibrary'

const state = vi.hoisted(() => ({
  root: '',
  dbPath: '',
  instanceId: 'default',
  db: undefined as DatabaseSync | undefined,
  failSecondRuleWrite: false
}))

vi.mock('electron', () => ({
  app: { getName: () => 'gongzi-test', getVersion: () => '2.7.28', relaunch: vi.fn(), quit: vi.fn(), exit: vi.fn() },
  dialog: { showSaveDialog: vi.fn(), showOpenDialog: vi.fn(), showMessageBox: vi.fn(), showErrorBox: vi.fn() }
}))

vi.mock('../../src/main/config/paths', () => ({
  get dataRoot() { return state.root },
  get dataOutputRoot() { return join(state.root, '数据输出') },
  get businessImportRoot() { return join(state.root, '数据导入') },
  get importFolder() { return join(state.root, '数据导入') },
  get salaryOutputRoot() { return join(state.root, '工资数据') },
  get payrollInstance() { return { id: state.instanceId, displayName: '测试实例' } },
  ensureBusinessFolders: () => undefined
}))

vi.mock('../../src/main/config/developmentIsolation', () => ({
  assertDevelopmentFilePath: () => undefined,
  assertDevelopmentExternalAction: () => undefined
}))

vi.mock('../../src/main/db/connection', () => ({
  getDatabase: async () => state.db,
  getDatabasePath: () => state.dbPath,
  closeDatabase: async () => undefined,
  get: async (_db: unknown, sql: string, params: unknown[] = []) => state.db!.prepare(sql).get(...params as []),
  all: async (_db: unknown, sql: string, params: unknown[] = []) => state.db!.prepare(sql).all(...params as []),
  run: async (_db: unknown, sql: string, params: unknown[] = []) => {
    if (state.failSecondRuleWrite && params[0] === 'auto-voucher-generate-rules') {
      throw new Error('模拟第二项规则写入失败')
    }
    state.db!.prepare(sql).run(...params as [])
  }
}))

import {
  getBackupFolder,
  isManagedSingleDbBackupFileName,
  listManagedSingleDbBackups,
  runDailyAutoBackup
} from '../../src/main/services/backup'
import { readUnifiedRuleLibrary, writeUnifiedRuleLibrary } from '../../src/main/services/ruleLibrary'
import { readVoucherCheckRuleLibrary, VOUCHER_CHECK_RULES_STORAGE_KEY } from '../../src/main/services/voucherCheckRules'
import { readAutoVoucherGenerateRuleLibrary, AUTO_VOUCHER_GENERATE_RULES_STORAGE_KEY } from '../../src/main/services/autoVoucherGenerateRules'

function createValidAppSqlite(filePath: string): void {
  const db = new DatabaseSync(filePath)
  db.exec(`CREATE TABLE IF NOT EXISTS app_settings (key TEXT PRIMARY KEY, value TEXT, updated_at TEXT);`)
  db.exec(`INSERT OR REPLACE INTO app_settings(key, value) VALUES ('unit', '{"unitImportCode":"001","unitFullName":"测试学校"}');`)
  db.close()
}

function createUnrelatedSqlite(filePath: string): void {
  const db = new DatabaseSync(filePath)
  db.exec(`CREATE TABLE IF NOT EXISTS foreign_notes (id INTEGER PRIMARY KEY, body TEXT);`)
  db.close()
}

beforeEach(() => {
  state.root = mkdtempSync(join(tmpdir(), 'gzbz-batch3-'))
  state.dbPath = join(state.root, 'salary-system.sqlite')
  state.instanceId = 'default'
  state.failSecondRuleWrite = false
  state.db = new DatabaseSync(state.dbPath)
  ;(state.db as unknown as { backup: (target: string) => Promise<void> }).backup = async (target: string) => {
    copyFileSync(state.dbPath, target)
  }
  state.db.exec(`CREATE TABLE app_settings (key TEXT PRIMARY KEY, value TEXT, updated_at TEXT);`)
  state.db.exec(`INSERT INTO app_settings(key, value) VALUES ('unit', '{"unitImportCode":"001","unitFullName":"测试学校"}');`)
  mkdirSync(getBackupFolder(), { recursive: true })
})

afterEach(() => {
  state.db?.close()
  state.db = undefined
  rmSync(state.root, { recursive: true, force: true })
})

describe('第三批（05）：自动备份归属识别、24小时判断与轮换隔离', () => {
  it('混入新旧无关库、他实例备份、伪装坏库及 .ljgzbackup 全量包时，不影响自动备份且绝不误删无关文件', async () => {
    const folder = getBackupFolder()
    const now = Date.now()
    const twoDaysAgo = new Date(now - 48 * 3600 * 1000)

    // 1) 混入很新的无关库、他实例库、伪装但无 app_settings 的库、以及非 SQLite 文本伪装
    const freshUnrelated = join(folder, 'manual-other.sqlite')
    createUnrelatedSqlite(freshUnrelated)
    const freshOtherInstance = join(folder, 'salary-system-copy2-2026-12-28T07-00-00-000Z.sqlite')
    createValidAppSqlite(freshOtherInstance)
    const freshDisguisedForeign = join(folder, 'salary-system-default-2026-12-28T07-01-00-000Z.sqlite')
    createUnrelatedSqlite(freshDisguisedForeign)
    const freshCorruptFake = join(folder, 'salary-system-default-2026-12-28T07-02-00-000Z.sqlite')
    writeFileSync(freshCorruptFake, 'not-a-real-sqlite-file')

    // 2) 混入很旧的无关库、他实例库与 18 份 .ljgzbackup 全量包
    const oldUnrelated = join(folder, 'very-old-manual.sqlite')
    createUnrelatedSqlite(oldUnrelated)
    utimesSync(oldUnrelated, twoDaysAgo, twoDaysAgo)

    const oldOtherInstance = join(folder, 'salary-system-copy2-2026-01-01T00-00-00-000Z.sqlite')
    createValidAppSqlite(oldOtherInstance)
    utimesSync(oldOtherInstance, twoDaysAgo, twoDaysAgo)

    const fullPackages: string[] = []
    for (let i = 0; i < 18; i += 1) {
      const p = join(folder, `工资系统全量备份-2026-01-${String(i + 1).padStart(2, '0')}T00-00-00-000Z.ljgzbackup`)
      writeFileSync(p, `full-backup-${i}`)
      const t = new Date(now - (40 - i) * 24 * 3600 * 1000)
      utimesSync(p, t, t)
      fullPackages.push(p)
    }

    // 3) 放入 15 份超过 24 小时的本程序本实例单库备份（含 1 份旧版无实例后缀命名）
    for (let i = 0; i < 15; i += 1) {
      const name = i === 0
        ? 'salary-system-2026-11-01T00-00-00-000Z.sqlite'
        : `salary-system-default-2026-11-${String(i + 1).padStart(2, '0')}T00-00-00-000Z.sqlite`
      const p = join(folder, name)
      createValidAppSqlite(p)
      const t = new Date(now - (30 - i) * 24 * 3600 * 1000)
      utimesSync(p, t, t)
    }

    // 执行每日自动备份（保留最近 14 份本实例单库备份）
    const created = await runDailyAutoBackup(14)
    expect(created).not.toBeNull()
    expect(isManagedSingleDbBackupFileName(created!.fileName, 'default')).toBe(true)

    // 本实例受管单库备份应被精准裁剪到 14 份
    expect(listManagedSingleDbBackups('default')).toHaveLength(14)

    // 混入的新旧无关库、他实例备份、伪装库以及全部 18 份 .ljgzbackup 全量包均不得被清理
    expect(existsSync(freshUnrelated)).toBe(true)
    expect(existsSync(freshOtherInstance)).toBe(true)
    expect(existsSync(freshDisguisedForeign)).toBe(true)
    expect(existsSync(freshCorruptFake)).toBe(true)
    expect(existsSync(oldUnrelated)).toBe(true)
    expect(existsSync(oldOtherInstance)).toBe(true)
    expect(fullPackages.every((p) => existsSync(p))).toBe(true)

    // 24 小时内再次调用不再重复备份
    const secondRun = await runDailyAutoBackup(14)
    expect(secondRun).toBeNull()
    expect(readdirSync(folder).filter((n) => n.endsWith('.ljgzbackup'))).toHaveLength(18)
  })
})

describe('第三批（08）：规则库先校验后统一事务保存与损坏配置原文保护', () => {
  it('模拟第二项写入失败时统一事务回滚，原两项均保持不变', async () => {
    const initial = createDefaultUnifiedRuleLibrary()
    initial.voucherCheckRules.libraryVersion = 'v-initial-1'
    const initialEnabled = !initial.autoVoucherGenerateRules.rules[0].enabled
    initial.autoVoucherGenerateRules.rules[0].enabled = initialEnabled
    await writeUnifiedRuleLibrary(initial)

    const beforeVoucherRaw = (state.db!.prepare('SELECT value FROM app_settings WHERE key=?').get(VOUCHER_CHECK_RULES_STORAGE_KEY) as { value: string }).value
    const beforeAutoRaw = (state.db!.prepare('SELECT value FROM app_settings WHERE key=?').get(AUTO_VOUCHER_GENERATE_RULES_STORAGE_KEY) as { value: string }).value

    const updated = createDefaultUnifiedRuleLibrary()
    updated.voucherCheckRules.libraryVersion = 'v-updated-1'
    updated.autoVoucherGenerateRules.rules[0].enabled = !initialEnabled

    state.failSecondRuleWrite = true
    await expect(writeUnifiedRuleLibrary(updated)).rejects.toThrow('模拟第二项规则写入失败')
    state.failSecondRuleWrite = false

    const afterVoucherRaw = (state.db!.prepare('SELECT value FROM app_settings WHERE key=?').get(VOUCHER_CHECK_RULES_STORAGE_KEY) as { value: string }).value
    const afterAutoRaw = (state.db!.prepare('SELECT value FROM app_settings WHERE key=?').get(AUTO_VOUCHER_GENERATE_RULES_STORAGE_KEY) as { value: string }).value
    expect(afterVoucherRaw).toBe(beforeVoucherRaw)
    expect(afterAutoRaw).toBe(beforeAutoRaw)

    const after = await readUnifiedRuleLibrary()
    expect(after.voucherCheckRules.libraryVersion).toBe('v-initial-1')
    expect(after.autoVoucherGenerateRules.rules[0].enabled).toBe(initialEnabled)
  })

  it('非法规则库结构先校验拦截，不触碰数据库', async () => {
    const initial = createDefaultUnifiedRuleLibrary()
    initial.voucherCheckRules.libraryVersion = 'v-keep'
    await writeUnifiedRuleLibrary(initial)

    await expect(writeUnifiedRuleLibrary({ invalid: true } as never)).rejects.toThrow('格式无效')
    const after = await readUnifiedRuleLibrary()
    expect(after.voucherCheckRules.libraryVersion).toBe('v-keep')
  })

  it('损坏配置保留数据库原文并明确提示，防止默认值静默覆盖', async () => {
    const rawCorruptVoucher = '{"schemaVersion":3, "rules": [broken-json'
    const rawCorruptAuto = '[]'
    state.db!.prepare(
      `INSERT OR REPLACE INTO app_settings (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)`
    ).run(VOUCHER_CHECK_RULES_STORAGE_KEY, rawCorruptVoucher)
    state.db!.prepare(
      `INSERT OR REPLACE INTO app_settings (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)`
    ).run(AUTO_VOUCHER_GENERATE_RULES_STORAGE_KEY, rawCorruptAuto)

    await expect(readVoucherCheckRuleLibrary()).rejects.toThrow('已保留数据库原文')
    await expect(readAutoVoucherGenerateRuleLibrary()).rejects.toThrow('已保留数据库原文')
    await expect(readUnifiedRuleLibrary()).rejects.toThrow('已保留数据库原文')

    // 校验数据库原文未被静默覆盖
    const row1 = state.db!.prepare('SELECT value FROM app_settings WHERE key=?').get(VOUCHER_CHECK_RULES_STORAGE_KEY) as { value: string }
    const row2 = state.db!.prepare('SELECT value FROM app_settings WHERE key=?').get(AUTO_VOUCHER_GENERATE_RULES_STORAGE_KEY) as { value: string }
    expect(row1.value).toBe(rawCorruptVoucher)
    expect(row2.value).toBe(rawCorruptAuto)
  })
})
