import { describe, expect, it, vi } from 'vitest'
const state = vi.hoisted(() => ({ read: vi.fn(), ensure: vi.fn(), getDatabase: vi.fn() }))
vi.mock('../../src/main/db/connection', () => ({ getDatabase: state.getDatabase, all: vi.fn(), get: vi.fn(), run: vi.fn(), runWithLastId: vi.fn() }))
vi.mock('../../src/main/db/temporaryPayrollSchema', () => ({ ensureTemporaryPayrollSchema: state.ensure }))
vi.mock('../../src/main/services/operationLog', () => ({ logRecordSnapshots: vi.fn() }))
vi.mock('../../src/main/services/temporary-payroll/temporaryPayrollLedgerService', () => ({
  readTemporaryPayrollUnitContext: async () => ({ unitKey: 'FICTIONAL', enabled: false }),
  readTemporaryPayrollStoredPeriod: state.read,
  insertTemporaryPayrollLedgerRow: vi.fn(), normalizeTemporaryPayrollFunding: vi.fn(), readTemporaryPayrollLedgerRows: vi.fn()
}))
import { collectTemporaryMonthCloseSnapshot } from '../../src/main/services/temporary-payroll/temporaryPayrollMonthClose'
describe('R-GZ-20261018-TEMP disabled month close', () => {
  it('does not read old temporary salary or create any history/next-month marker', async () => {
    expect(await collectTemporaryMonthCloseSnapshot({ year: 2026, month: 10 })).toBeUndefined()
    expect(state.read).not.toHaveBeenCalled()
    expect(state.ensure).not.toHaveBeenCalled()
    expect(state.getDatabase).not.toHaveBeenCalled()
  })
})
