import type { Ref } from 'vue'
import { ElMessage } from 'element-plus'
import type { MonthlyPayrollImportFileResult, MonthlyPayrollRun } from '@shared/types'
import { shouldEnsureImportFiles } from '../monthly-payroll/importFileAvailability'
import { type PushStep } from './insurancePushQueue'
import {
  appendInsurancePushStep,
  appendSalaryPushSteps,
  appendVoucherPushStep,
  assemblePushSteps,
  confirmPushTargets,
  enqueueIntegratedPush,
  historyPushLabel,
  planPushAll,
  pushTargetText,
  warnSalaryStageOnlyIfNoInsurance
} from './integratedPushController'
import { hasSalaryPushFiles } from '../components/monthlyPayrollPageHelpers'

export function usePayrollPush(deps: {
  rebuildingImportFilesRunId: Ref<number | null>
  pushingAllRunId: Ref<number | null>
  pushingInsuranceRunId: Ref<number | null>
  pushingVoucherRunId: Ref<number | null>
  pushingSalaryRunId: Ref<number | null>
}) {
  let pushingVoucherResetTimer: number | null = null
  let pushingSalaryResetTimer: number | null = null

  async function ensureImportFilesReady(row: MonthlyPayrollRun): Promise<void> {
    const hasAll = row.insuranceImportPath && row.voucherImportPath && row.salaryImportPath
    if (!shouldEnsureImportFiles(Boolean(row.hasReportSnapshot), Boolean(hasAll))) return
    try {
      const result: MonthlyPayrollImportFileResult = await window.salaryApi.exportMonthlyPayrollImportFiles(row.id)
      row.insuranceImportPath = result.insuranceImportPath ?? row.insuranceImportPath
      row.voucherImportPath = result.voucherImportPath ?? row.voucherImportPath
      row.salaryImportPath = result.salaryImportPath ?? row.salaryImportPath
      row.payrollBackpayPath = result.payrollBackpayPath ?? row.payrollBackpayPath
      row.retiredSalaryImportPath = result.retiredSalaryImportPath ?? row.retiredSalaryImportPath
      row.retiredBackpayPath = result.retiredBackpayPath ?? row.retiredBackpayPath
      if (result.items.some((item) => item.outcome === 'rebuilt')) {
        ElMessage.success(`已从报表快照重出导入文件：${result.message}`)
      }
    } catch (error) {
      console.warn('重出一体化导入文件失败', error)
    }
  }

  async function rebuildImportFiles(row: MonthlyPayrollRun): Promise<void> {
    deps.rebuildingImportFilesRunId.value = row.id
    try {
      const result: MonthlyPayrollImportFileResult = await window.salaryApi.exportMonthlyPayrollImportFiles(row.id)
      row.insuranceImportPath = result.insuranceImportPath ?? row.insuranceImportPath
      row.voucherImportPath = result.voucherImportPath ?? row.voucherImportPath
      row.salaryImportPath = result.salaryImportPath ?? row.salaryImportPath
      row.payrollBackpayPath = result.payrollBackpayPath ?? row.payrollBackpayPath
      row.retiredSalaryImportPath = result.retiredSalaryImportPath ?? row.retiredSalaryImportPath
      row.retiredBackpayPath = result.retiredBackpayPath ?? row.retiredBackpayPath
      const unavailable = result.items.filter((item) => item.outcome === 'unavailable')
      if (unavailable.length) {
        ElMessage.warning(`${result.message}。${unavailable.map((item) => `${item.label}：${item.reason}`).join('；')}`)
      } else {
        ElMessage.success(`${result.message}，输出目录 ${result.outputDir}`)
      }
    } catch (error) {
      ElMessage.error(error instanceof Error ? error.message : String(error))
    } finally {
      deps.rebuildingImportFilesRunId.value = null
    }
  }

  async function pushAllToIntegrated(row: MonthlyPayrollRun): Promise<void> {
    await ensureImportFilesReady(row)
    const label = historyPushLabel(row)
    const plan = await planPushAll(row, label)
    if (!plan) return
    deps.pushingAllRunId.value = row.id
    try {
      const { steps, stepHints } = await assemblePushSteps(row, plan.pending, label)
      for (const target of plan.skipped) stepHints.push(`${pushTargetText(target)}已推送-跳过`)
      if (!steps.length) stepHints.push('只送审工资')
      warnSalaryStageOnlyIfNoInsurance(row, label)
      enqueueIntegratedPush(steps, stepHints, '全部推送', {
        mode: 'full-auto',
        label,
        runId: row.id,
        year: row.year,
        month: row.month,
        skipSendReview: plan.skipSendReview
      })
    } catch (error) {
      ElMessage.error(error instanceof Error ? error.message : String(error))
    } finally {
      setTimeout(() => {
        if (deps.pushingAllRunId.value === row.id) deps.pushingAllRunId.value = null
      }, 800)
    }
  }

  async function pushInsuranceToIntegrated(row: MonthlyPayrollRun): Promise<void> {
    await ensureImportFilesReady(row)
    if (!row.insuranceImportPath) {
      ElMessage.warning('该记录没有保险导入文件可推送')
      return
    }
    if (!(await confirmPushTargets(row, ['insurance']))) return
    deps.pushingInsuranceRunId.value = row.id
    try {
      const label = historyPushLabel(row)
      const steps: PushStep[] = []
      const stepHints: string[] = []
      await appendInsurancePushStep(row, label, steps, stepHints)
      enqueueIntegratedPush(steps, stepHints, '保险推送')
    } catch (error) {
      ElMessage.error(error instanceof Error ? error.message : String(error))
    } finally {
      setTimeout(() => {
        if (deps.pushingInsuranceRunId.value === row.id) deps.pushingInsuranceRunId.value = null
      }, 800)
    }
  }

  async function pushVoucherToIntegrated(row: MonthlyPayrollRun): Promise<void> {
    await ensureImportFilesReady(row)
    if (!row.voucherImportPath) {
      ElMessage.warning('该记录没有凭证文件可推送')
      return
    }
    if (!(await confirmPushTargets(row, ['voucher']))) return
    deps.pushingVoucherRunId.value = row.id
    try {
      const label = historyPushLabel(row)
      const steps: PushStep[] = []
      const stepHints: string[] = []
      await appendVoucherPushStep(row, label, steps, stepHints)
      enqueueIntegratedPush(steps, stepHints, '凭证推送')
    } catch (error) {
      ElMessage.error(error instanceof Error ? error.message : String(error))
    } finally {
      if (pushingVoucherResetTimer !== null) window.clearTimeout(pushingVoucherResetTimer)
      pushingVoucherResetTimer = window.setTimeout(() => {
        pushingVoucherResetTimer = null
        if (deps.pushingVoucherRunId.value === row.id) deps.pushingVoucherRunId.value = null
      }, 800)
    }
  }

  async function pushSalaryImportsToIntegrated(row: MonthlyPayrollRun): Promise<void> {
    await ensureImportFilesReady(row)
    if (!hasSalaryPushFiles(row)) {
      ElMessage.warning('该记录没有工资导入/补发工资/退休回传文件可推送')
      return
    }
    if (!(await confirmPushTargets(row, ['salary']))) return
    deps.pushingSalaryRunId.value = row.id
    try {
      const label = historyPushLabel(row)
      const steps: PushStep[] = []
      const stepHints: string[] = []
      await appendSalaryPushSteps(row, label, steps, stepHints)
      enqueueIntegratedPush(steps, stepHints, '工资推送')
    } catch (error) {
      ElMessage.error(error instanceof Error ? error.message : String(error))
    } finally {
      if (pushingSalaryResetTimer !== null) window.clearTimeout(pushingSalaryResetTimer)
      pushingSalaryResetTimer = window.setTimeout(() => {
        pushingSalaryResetTimer = null
        if (deps.pushingSalaryRunId.value === row.id) deps.pushingSalaryRunId.value = null
      }, 800)
    }
  }

  function clearPushResetTimers(): void {
    if (pushingVoucherResetTimer !== null) {
      window.clearTimeout(pushingVoucherResetTimer)
      pushingVoucherResetTimer = null
    }
    if (pushingSalaryResetTimer !== null) {
      window.clearTimeout(pushingSalaryResetTimer)
      pushingSalaryResetTimer = null
    }
  }

  return {
    ensureImportFilesReady,
    rebuildImportFiles,
    pushAllToIntegrated,
    pushInsuranceToIntegrated,
    pushVoucherToIntegrated,
    pushSalaryImportsToIntegrated,
    clearPushResetTimers
  }
}
