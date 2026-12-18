import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

function source(path: string): string {
  return readFileSync(resolve(process.cwd(), path), 'utf8')
}

describe('工资报账保持普通月结', () => {
  it('工资报账页面不再显示本地主本闭环整组功能', () => {
    const page = source('src/renderer/src/components/MonthlyPayrollPage.vue')
    for (const label of [
      '本地主本月度闭环',
      '生成一体化回传文件',
      '月结验收比对',
      '人工核对确认',
      '从一体化补入新增人员',
      '按当月工资更新人事信息',
      '月结快照'
    ]) {
      expect(page).not.toContain(label)
    }
  })

  it('已撤下的功能不再出现在可执行工作流清单', () => {
    const registry = source('src/main/services/workflowRegistry.ts')
    for (const key of [
      'history-salary.local-snapshot',
      'local-master.reconcile',
      'local-master.confirm-reconciled',
      'local-master.append-new-people',
      'local-master.reverse-month-close',
      'local-master.export-integrated',
      'local-master.hr-writeback'
    ]) {
      expect(registry).not.toContain(key)
    }
  })

  it('普通月结不调用验收门禁，自动保存历史后再清理并推进月份', () => {
    const runs = source('src/main/services/monthly-payroll/monthlyPayrollRuns.ts')
    expect(runs).not.toContain('ensureLocalSalarySnapshot')
    expect(runs).not.toContain('advanceMonthAfterSeal')
    expect(runs).not.toContain('assertReconcilePassedBeforeSeal')
    expect(runs).toContain('saveAutomaticMonthCloseHistory')
    expect(runs).toContain('removeAutomaticMonthCloseHistory')
    expect(runs).toContain('clearMonthCloseAdjustmentFields(database, operationBatchId)')
    expect(runs).toContain('advanceMonthCloseWorksheetPeriods(database, operationBatchId, closingPeriod)')
  })
})
