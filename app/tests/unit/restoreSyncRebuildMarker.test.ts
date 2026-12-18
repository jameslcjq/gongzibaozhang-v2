import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

const root = join(tmpdir(), `restore-sync-marker-${Date.now()}-${Math.random().toString(16).slice(2)}`)
mkdirSync(root, { recursive: true })

vi.mock('electron', () => ({ app: { getPath: () => root } }))

import {
  clearRestoreMaintenanceRequired,
  clearSyncRebuildRequiredAfterRestore,
  isSyncRebuildRequiredAfterRestore,
  markBusinessDataRestored,
  markRestoreMaintenanceRequired,
  readRestoreMaintenanceRequired,
  readLastBusinessRestoreAt
} from '../../src/main/services/restoreMarker'

afterAll(() => rmSync(root, { recursive: true, force: true }))
beforeEach(() => rmSync(join(root, 'last-business-restore.json'), { force: true }))

describe('R-GZ-20261013-33 恢复后同步重建标记', () => {
  it.each(['{', '{}', '[]', 'null', 'true', '{"restoredAt":"错误日期"}',
    '{"restoredAt":"2026-10-15T12:34:56.000Z","syncRebuildRequired":"false"}'])
  ('R-GZ-20261013-36 损坏标记不能被当作无恢复记录：%s', (content) => {
    writeFileSync(join(root, 'last-business-restore.json'), content)
    expect(isSyncRebuildRequiredAfterRestore()).toBe(true)
    expect(readRestoreMaintenanceRequired()).not.toBeNull()
    expect(() => readLastBusinessRestoreAt()).toThrow('恢复安全标记')
    expect(() => clearSyncRebuildRequiredAfterRestore()).toThrow('恢复安全标记')
  })

  it('没有标记时正常，旧格式合法恢复日期继续可读', () => {
    expect(readLastBusinessRestoreAt()).toBeNull()
    expect(readRestoreMaintenanceRequired()).toBeNull()
    writeFileSync(join(root, 'last-business-restore.json'), '{"restoredAt":"2026-10-15T12:34:56.000Z"}')
    expect(readLastBusinessRestoreAt()?.toISOString()).toBe('2026-10-15T12:34:56.000Z')
  })
  it('恢复成功后持续阻止沿用旧同步序号，重建后只解除同步阻止并保留恢复时间', () => {
    const restoredAt = new Date('2026-10-15T12:34:56.000Z')
    markBusinessDataRestored(restoredAt)

    expect(existsSync(join(root, 'last-business-restore.json'))).toBe(true)
    expect(isSyncRebuildRequiredAfterRestore()).toBe(true)
    expect(readLastBusinessRestoreAt()?.toISOString()).toBe(restoredAt.toISOString())

    clearSyncRebuildRequiredAfterRestore()

    expect(isSyncRebuildRequiredAfterRestore()).toBe(false)
    expect(readLastBusinessRestoreAt()?.toISOString()).toBe(restoredAt.toISOString())
  })

  it('自动回滚也失败时跨重启保留维护状态和安全备份位置', () => {
    markRestoreMaintenanceRequired('D:/backup/恢复前全量备份.ljgzbackup', '模拟回滚失败')

    expect(readRestoreMaintenanceRequired()).toMatchObject({
      safetyBackupPath: 'D:/backup/恢复前全量备份.ljgzbackup',
      message: '模拟回滚失败'
    })

    clearRestoreMaintenanceRequired()
    expect(readRestoreMaintenanceRequired()).toBeNull()
  })
})
