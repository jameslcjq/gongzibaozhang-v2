import { appendMainLog } from '../../services/mainLog'
import { safeStringify } from '../security/redaction'

export type AuditEntry = {
  channel: string
  module?: string
  action?: string
  success?: boolean
  args?: unknown[]
  error?: unknown
}

export function writeAuditLog(entry: AuditEntry): void {
  appendMainLog('audit', `ipc:${entry.channel}`, safeStringify({
    module: entry.module,
    action: entry.action,
    success: entry.success,
    args: entry.args,
    error: entry.error instanceof Error ? entry.error.message : entry.error,
  }))
}
