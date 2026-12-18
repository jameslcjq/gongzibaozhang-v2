import type { RecycleBinRestoreResult } from '../../../shared/types'

export type RecycleBinRestoreNotice = {
  level: 'success' | 'warning' | 'error'
  message: string
}

export function buildRecycleBinRestoreNotice(result: RecycleBinRestoreResult): RecycleBinRestoreNotice {
  const summary = `已恢复 ${result.restoredRows} 行，冲突 ${result.conflictRows} 行，跳过 ${result.skippedRows} 行，失败 ${result.failedRows} 行`
  const reasons = result.messages.filter(Boolean).slice(0, 3)
  const message = reasons.length > 0 ? `${summary}。${reasons.join('；')}` : summary
  if (result.failedRows > 0 && result.restoredRows === 0) return { level: 'error', message }
  if (result.failedRows > 0 || result.conflictRows > 0 || result.skippedRows > 0) {
    return { level: 'warning', message }
  }
  return { level: 'success', message }
}
