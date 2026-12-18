import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
const state = vi.hoisted(() => ({ db: undefined as DatabaseSync | undefined }))
vi.mock('electron', () => ({ ipcMain: {} }))
vi.mock('../../src/main/db/connection', () => ({ getDatabase: async () => state.db }))
vi.mock('../../src/main/ipc/ipcGuard', () => ({ assertTrustedIpcSender: () => {} }))
vi.mock('../../src/main/core/audit/auditLog', () => ({ writeAuditLog: () => {} }))
vi.mock('../../src/main/services/licenseService', () => ({ getCachedLicenseStatus: async () => ({ valid: true }) }))
vi.mock('../../src/main/core/permissions/permissions', () => ({ assertPermission: () => {} }))
import { assertIpcSecurity } from '../../src/main/ipc/ipcSecurity'
beforeEach(() => { state.db = new DatabaseSync(':memory:'); state.db.exec("CREATE TABLE sync_local_state (key TEXT PRIMARY KEY,value TEXT); INSERT INTO sync_local_state VALUES ('baseline_role','receiver'),('baseline_status','failed')") })
afterEach(() => state.db?.close())
it.each(['worksheet:list-records', 'history-salary:list-periods', 'monthly-payroll:archive-run', 'app:run-workflow', 'temporary-payroll:list-ledger-periods'])('R-GZ-20261013-27: incomplete baseline blocks %s', async channel => {
  await expect(assertIpcSecurity({} as any, channel)).rejects.toThrow('首次同步尚未完成')
  state.db!.exec("UPDATE sync_local_state SET value='complete' WHERE key='baseline_status'")
  await expect(assertIpcSecurity({} as any, channel)).resolves.toBeDefined()
})
it.each(['sync:get-status', 'sync:import-initial-package', 'sync:reset', 'backup:restore-full', 'backup:create-full', 'auth:get-session', 'license:status'])('R-GZ-20261013-27: recovery remains available through %s', async channel => {
  await expect(assertIpcSecurity({} as any, channel)).resolves.toBeDefined()
})
