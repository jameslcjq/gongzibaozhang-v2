import { app } from 'electron'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * 「本机恢复过业务数据」的标记。
 *
 * 恢复备份会把数据库换成旧版本：备份之后才记下的"补发已上传一体化"结果随之消失，
 * 而一体化里的补发是累加的、还在。标记写在 userData（不在任何备份包里），
 * 补发推送据此把恢复当月及以前的补发一律视为"结果不明"，转人工核实。
 */
const MARKER_FILE = 'last-business-restore.json'

type RestoreMarker = {
  restoredAt?: string
  syncRebuildRequired?: boolean
  maintenance?: {
    requiredAt: string
    safetyBackupPath: string
    message: string
  }
}

function markerPath(): string {
  return join(app.getPath('userData'), MARKER_FILE)
}

export function markBusinessDataRestored(at = new Date()): void {
  writeFileSync(markerPath(), JSON.stringify({
    restoredAt: at.toISOString(),
    syncRebuildRequired: true
  }), 'utf8')
}

function readRestoreMarker(): RestoreMarker | null {
  try {
    const path = markerPath()
    let content: string
    try {
      content = readFileSync(path, 'utf8')
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null
      throw error
    }
    const parsed: unknown = JSON.parse(content)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('格式无效')
    const validDate = (value: unknown): value is string =>
      typeof value === 'string' && Number.isFinite(Date.parse(value))
    if ('restoredAt' in parsed && !validDate(parsed.restoredAt)) throw new Error('恢复日期无效')
    if ('syncRebuildRequired' in parsed && typeof parsed.syncRebuildRequired !== 'boolean') throw new Error('同步状态无效')
    let maintenance: RestoreMarker['maintenance']
    if ('maintenance' in parsed) {
      const value = parsed.maintenance
      if (!value || typeof value !== 'object' ||
        !('requiredAt' in value) || !validDate(value.requiredAt) ||
        !('safetyBackupPath' in value) || typeof value.safetyBackupPath !== 'string' || !value.safetyBackupPath ||
        !('message' in value) || typeof value.message !== 'string') throw new Error('维护状态无效')
      maintenance = { requiredAt: value.requiredAt, safetyBackupPath: value.safetyBackupPath, message: value.message }
    }
    if (!('restoredAt' in parsed) && !maintenance) throw new Error('缺少恢复日期和维护状态')
    return {
      restoredAt: 'restoredAt' in parsed && validDate(parsed.restoredAt) ? parsed.restoredAt : undefined,
      syncRebuildRequired: 'syncRebuildRequired' in parsed && typeof parsed.syncRebuildRequired === 'boolean' ? parsed.syncRebuildRequired : undefined,
      maintenance
    }
  } catch (error) {
    throw new Error(`恢复安全标记无法确认，已停止操作：${error instanceof Error ? error.message : String(error)}`)
  }
}

export function isSyncRebuildRequiredAfterRestore(): boolean {
  try {
    const marker = readRestoreMarker()
    return marker?.syncRebuildRequired === true || Boolean(marker?.maintenance)
  } catch {
    return true
  }
}

export function clearSyncRebuildRequiredAfterRestore(): void {
  const marker = readRestoreMarker()
  if (!marker?.syncRebuildRequired) return
  writeFileSync(markerPath(), JSON.stringify({ ...marker, syncRebuildRequired: false }), 'utf8')
}

export function markRestoreMaintenanceRequired(
  safetyBackupPath: string,
  message: string,
  at = new Date()
): void {
  const marker = readRestoreMarker() ?? {}
  writeFileSync(markerPath(), JSON.stringify({
    ...marker,
    restoredAt: marker.restoredAt ?? at.toISOString(),
    syncRebuildRequired: true,
    maintenance: { requiredAt: at.toISOString(), safetyBackupPath, message }
  }), 'utf8')
}

export function clearRestoreMaintenanceRequired(): void {
  const marker = readRestoreMarker()
  if (!marker?.maintenance) return
  const { maintenance: _maintenance, ...remaining } = marker
  writeFileSync(markerPath(), JSON.stringify(remaining), 'utf8')
}

export function readRestoreMaintenanceRequired(): RestoreMarker['maintenance'] | null {
  try {
    return readRestoreMarker()?.maintenance ?? null
  } catch (error) {
    return {
      requiredAt: new Date().toISOString(),
      safetyBackupPath: '请从备份目录人工选择最近的“恢复前全量备份”',
      message: error instanceof Error ? error.message : String(error)
    }
  }
}

export function readLastBusinessRestoreAt(): Date | null {
  const parsed = readRestoreMarker()
  if (parsed?.maintenance) throw new Error('恢复安全标记处于维护状态，不能继续推送')
  return parsed?.restoredAt ? new Date(parsed.restoredAt) : null
}
