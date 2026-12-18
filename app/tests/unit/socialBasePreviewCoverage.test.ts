import { expect, it, vi } from 'vitest'
const state = vi.hoisted(() => ({ count: 0 }))
vi.mock('electron', () => ({ app: { isPackaged: true, getName: () => 'test', getPath: () => '' }, shell: {}, dialog: {} }))
vi.mock('../../src/main/services/excelImportWatcher', () => ({}))
vi.mock('../../src/main/services/annualAdjustmentHelpers', async (original) => ({
  ...await original<typeof import('../../src/main/services/annualAdjustmentHelpers')>(),
  resolveBuiltinTemplatePath: () => undefined,
  readSocialBaseTargetSnapshot: async () => ({ fingerprint: 'fictional', period: { year: 2026, month: 10 }, sealed: false, activeRows: [], activeFields: [] }),
  resolveSocialBaseSource: async () => ({ salaryRows: [{ idCard: 'TEST', name: '虚构人员', socialBase: 100, housing: 10 }], people: [], warnings: [], unitName: '虚构单位' }),
  buildSocialBaseIntegratedPlan: async () => ({ autoChanges: [], missing: [], existingRowCount: 1,
    manual: Array.from({ length: state.count }, (_, i) => ({ idCard: `TEST-${i}`, name: '虚构人员', fieldName: '公积金',
      sourceValue: 10, targetValue: 5, defaultBatchCode: '001', batchRows: [{ rowId: i, batchCode: '001' }],
      batchOptions: [{ batchCode: '001', currentValue: 5 }], reason: '多批次' })) })
}))
import { previewSocialInsuranceBase } from '../../src/main/services/annualAdjustment'
it.each([500, 501])('R-GZ-20261014-21: all %i manual choices are visible in the actual preview', async (count) => {
  state.count = count
  const preview = await previewSocialInsuranceBase({ dataSourceMode: 'integrated' })
  expect(preview.manualChanges).toHaveLength(count)
  expect(preview.manualChanges[count - 1].idCard).toBe(`TEST-${count - 1}`)
})
