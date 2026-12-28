// 一体化推送组装与入队的共享逻辑。
//
// 原本内嵌在 MonthlyPayrollPage.vue 里，现抽出为独立模块，供工资业务页和
// 一体化系统页共用，保证两处推送逻辑一致。

import { ElMessage, ElMessageBox } from 'element-plus'
import {
  pendingPushQueue,
  pendingPushAutomation,
  pushInProgress,
  requestSwitchToIntegration,
  type PushQueueAutomation,
  type PushStep
} from './insurancePushQueue'
import { appendPushLogLine } from './pushLogger'
import type { InsuranceRecord } from './pushInsuranceScript'
import type {
  MonthlyPayrollRun,
  MonthlyPayrollPushTarget,
  MonthlyPayrollPushGuardResult
} from '@shared/types'

export function historyPushLabel(row: MonthlyPayrollRun): string {
  return `${row.year}-${String(row.month).padStart(2, '0')} ${row.unitFullName}`
}

export function pushStatusForTarget(
  row: MonthlyPayrollRun,
  target: MonthlyPayrollPushTarget
): MonthlyPayrollRun['insurancePushStatus'] {
  if (target === 'voucher') return row.voucherPushStatus
  if (target === 'salary') return row.salaryPushStatus
  return row.insurancePushStatus
}

export function pushTargetText(target: MonthlyPayrollPushTarget): string {
  if (target === 'voucher') return '凭证'
  if (target === 'salary') return '工资'
  return '保险'
}

export function pushTargetsForRow(row: MonthlyPayrollRun): MonthlyPayrollPushTarget[] {
  const targets: MonthlyPayrollPushTarget[] = []
  if (row.salaryImportPath || row.payrollBackpayPath || row.retiredSalaryImportPath || row.retiredBackpayPath) {
    targets.push('salary')
  }
  if (row.insuranceImportPath) targets.push('insurance')
  if (row.voucherImportPath) targets.push('voucher')
  return targets
}

export function canPushAll(row: MonthlyPayrollRun): boolean {
  return Boolean(row.id)
}

/**
 * 无社保时，"全部推送"只做工资送审，属于工资阶段结果，不能月结。
 * 与月结按钮的护栏（monthlyRunLifecycle.canArchiveRun）口径一致：缺社保 = 工资阶段结果。
 * 界面提示和落盘日志双提示，两处“全部推送”入口共用同一逻辑。
 */
export function warnSalaryStageOnlyIfNoInsurance(row: MonthlyPayrollRun, label: string): void {
  if (row.insuranceImportPath) return
  ElMessage.warning('社保未补齐，本次全部推送只做工资送审（工资阶段结果），不能月结')
  appendPushLogLine(
    `==== 全部推送：${label} 社保未补齐，只做工资送审（工资阶段结果），不能月结 ====`
  )
}

export function reconciliationGuardMessage(guard: MonthlyPayrollPushGuardResult): string {
  if (guard.ok) return ''
  const issues = guard.reconciliation?.issues ?? []
  const detailLines = issues.slice(0, 6).map((issue) => `· ${issue.message}`)
  const suffix = issues.length > detailLines.length
    ? [`· 还有 ${issues.length - detailLines.length} 条差异，请打开报表复核详情查看`]
    : []
  return [guard.reason, ...detailLines, ...suffix].join('\n')
}

let queueHandoffPending = false
let schoolHirePreparing = false
const confirmedUnknownRetryTargets = new Set<string>()
const blockedSalaryPushRunIds = new Set<number>()

export function consumeSalaryBlockedPushFlag(runId: number): boolean {
  return blockedSalaryPushRunIds.delete(runId)
}

export function enqueueIntegratedPush(
  steps: PushStep[],
  stepHints: string[],
  label: string,
  automation?: PushQueueAutomation
): boolean {
  const automationOnly = automation?.mode === 'full-auto' && steps.length === 0
  if (!steps.length && !automationOnly) {
    ElMessage.warning('没有可推送的文件')
    return false
  }
  // 正在推送时拒绝再次点击，避免覆盖当前队列、打断进行中的推送
  if (queueHandoffPending || schoolHirePreparing || pushInProgress.value || pendingPushQueue.value.length > 0 || pendingPushAutomation.value) {
    ElMessage.warning('正在推送中，请等待当前推送完成后再试')
    return false
  }
  const hintText = stepHints.filter(Boolean).join('、') || '只送审工资'
  ElMessage.info(
    automationOnly
      ? `无推送文件，正在跳转到"一体化系统"执行工资自动送审...`
      : `已准备 ${steps.length} 步${label}（${hintText}），正在跳转到"一体化系统"...`
  )
  appendPushLogLine(
    automationOnly
      ? `==== 触发${label}：无推送文件，转为只送审工资，切换到一体化系统 ====`
      : `==== 触发${label}：准备 ${steps.length} 步（${hintText}），切换到一体化系统 ====`
  )
  queueHandoffPending = true
  try {
    requestSwitchToIntegration()
    const queuedSteps = steps.slice()
    window.setTimeout(() => {
      pendingPushAutomation.value = automation ?? null
      pendingPushQueue.value = queuedSteps
      queueHandoffPending = false
    }, 600)
    return true
  } catch (error) { queueHandoffPending = false; throw error }
}

export async function appendInsurancePushStep(
  row: MonthlyPayrollRun,
  label: string,
  steps: PushStep[],
  stepHints: string[]
): Promise<void> {
  if (!row.insuranceImportPath) return
  const parsed = await window.salaryApi.parseInsuranceImportXlsx(row.insuranceImportPath)
  if (!parsed.ok) {
    throw new Error('解析保险 xlsx 失败：' + parsed.reason)
  }
  if (!parsed.records.length) return
  steps.push({
    kind: 'insurance',
    records: parsed.records as InsuranceRecord[],
    label,
    runId: row.id,
    pushTarget: 'insurance'
  })
  stepHints.push(`保险 ${parsed.records.length} 条`)
}

export async function appendVoucherPushStep(
  row: MonthlyPayrollRun,
  label: string,
  steps: PushStep[],
  stepHints: string[]
): Promise<void> {
  if (!row.voucherImportPath) return
  const file = await window.salaryApi.readVoucherXlsx(row.voucherImportPath)
  if (!file.ok) {
    throw new Error('读取凭证 xlsx 失败：' + file.reason)
  }
  let targetUnitImportCode = ''
  try {
    const unit = await window.salaryApi.getUnitSettings()
    targetUnitImportCode = (unit.unitImportCode || '').trim()
  } catch (error) {
    console.warn('读取单位设置失败，凭证推送继续使用历史记录单位名称校验账套', error)
  }
  steps.push({
    kind: 'voucher',
    fileBase64: file.base64,
    fileName: file.fileName,
    label,
    targetUnitFullName: row.unitFullName,
    targetUnitImportCode,
    runId: row.id,
    pushTarget: 'voucher'
  })
  stepHints.push(`凭证 ${(file.size / 1024).toFixed(1)} KB`)
}

export async function appendSalaryPushSteps(
  row: MonthlyPayrollRun,
  label: string,
  steps: PushStep[],
  stepHints: string[]
): Promise<void> {
  blockedSalaryPushRunIds.delete(row.id)
  if (!row.salaryImportPath && !row.retiredSalaryImportPath && !row.payrollBackpayPath && !row.retiredBackpayPath) return
  const confirmRetryUnknownBackpay = confirmedUnknownRetryTargets.delete(`${row.id}:salary`)
  // 工资变动按类别×批次拆分、补发拆分与防重复判断都在主进程做：要看本期所有记录的推送结果和本机恢复标记。
  const plan = await window.salaryApi.prepareMonthlyPayrollSalaryPush(row.id, {
    confirmRetryUnknownBackpay
  })
  if (plan.warnings.length > 0 || plan.backpayFiles.some((item) => Boolean(item.blockedReason))) {
    blockedSalaryPushRunIds.add(row.id)
  }
  for (const warning of plan.warnings) {
    ElMessage.warning(warning)
    appendPushLogLine(`【工资推送】${label}：${warning}`)
  }

  for (const item of plan.salaryFiles) {
    const split = plan.salaryFiles.length > 1
    steps.push({
      kind: 'salary-system-import',
      mode: 'salary',
      fileKind: 'salary',
      fileBase64: item.base64,
      fileName: item.fileName,
      fileSize: item.size,
      year: row.year,
      month: String(row.month),
      batchCode: item.batchCode,
      salaryType: item.salaryType,
      label: split ? `${label}（工资导入 ${item.salaryType}）` : label,
      runId: row.id,
      pushTarget: 'salary'
    })
    stepHints.push(split ? `工资导入-${item.salaryType} ${item.rowCount} 行` : `工资导入 ${(item.size / 1024).toFixed(1)} KB`)
  }

  for (const item of plan.retiredSalaryFiles) {
    steps.push({
      kind: 'salary-system-import',
      mode: 'salary',
      fileKind: 'retired-salary',
      fileBase64: item.base64,
      fileName: item.fileName,
      fileSize: item.size,
      year: row.year,
      month: String(row.month),
      batchCode: item.batchCode || '001',
      salaryType: item.salaryType,
      label: `${label}（退休房补变动 ${item.salaryType}）`,
      runId: row.id,
      pushTarget: 'salary'
    })
    stepHints.push(`退休房补变动-${item.salaryType} ${item.rowCount} 行`)
  }

  const backpayCountByKind = new Map<string, number>()
  for (const item of plan.backpayFiles) backpayCountByKind.set(item.kind, (backpayCountByKind.get(item.kind) ?? 0) + 1)
  for (const item of plan.backpayFiles) {
    const kindLabel = item.kind === 'retired-backpay' ? '退休补发' : '补发工资'
    if (item.blockedReason) {
      // 补发在一体化里是累加的：被拦下的文件不进队列，只提示人工核实。
      ElMessage.warning(`${kindLabel}（${item.salaryType}）未自动上传：${item.blockedReason}`)
      appendPushLogLine(`【工资推送】${label}：${kindLabel}（${item.salaryType}）未自动上传：${item.blockedReason}`)
      continue
    }
    const split = (backpayCountByKind.get(item.kind) ?? 0) > 1
    steps.push({
      kind: 'salary-system-import',
      mode: 'backpay',
      year: row.year,
      month: String(row.month),
      fileKind: item.kind,
      fileBase64: item.base64,
      fileName: item.fileName,
      fileSize: item.size,
      batchCode: '001',
      salaryType: item.salaryType,
      rowKeys: item.rowKeys,
      label: item.kind === 'retired-backpay' || split ? `${label}（${kindLabel} ${item.salaryType}）` : label,
      runId: row.id,
      pushTarget: 'salary'
    })
    stepHints.push(`${kindLabel}-${item.salaryType} ${item.rowCount} 行 ${(item.size / 1024).toFixed(1)} KB`)
  }
}

/**
 * 按目标顺序组装推送步骤，顺序与主版「全部推送」（MonthlyPayrollPage.pushAllToIntegrated）一致：
 * 凭证 → 工资 → 保险。保险排最后，是为了推送后「自动录入保险」接手时页面还停在
 * 「预算执行/直接支付外部数据」模块；凭证走中科核算(gld-web)会切走共享页面，故排在前面。
 */
export async function assemblePushSteps(
  row: MonthlyPayrollRun,
  targets: MonthlyPayrollPushTarget[],
  label: string
): Promise<{ steps: PushStep[]; stepHints: string[] }> {
  const steps: PushStep[] = []
  const stepHints: string[] = []
  if (targets.includes('voucher')) await appendVoucherPushStep(row, label, steps, stepHints)
  if (targets.includes('salary')) await appendSalaryPushSteps(row, label, steps, stepHints)
  if (targets.includes('insurance')) await appendInsurancePushStep(row, label, steps, stepHints)
  return { steps, stepHints }
}

export type PushAllPlan = {
  /** 本次真正要推的目标（未推过 / 失败 / 需重推） */
  pending: MonthlyPayrollPushTarget[]
  /** 已推送成功、本次自动跳过的目标（重推请用单项推送按钮） */
  skipped: MonthlyPayrollPushTarget[]
  /** 工资送审此前已完成，本次流水线跳过自动送审 */
  skipSendReview: boolean
}

/**
 * “全部推送”= 把这条记录推到完成，可重复点击：
 * 已推送成功的目标自动跳过（分两次报时第二次只补推凭证/保险，不重推工资），
 * 已完成的工资送审也跳过；“需重推”（数据变了）仍照常重推。
 * 单项推送按钮不走本计划，保留手动重推能力。
 * 工资业务页和一体化系统页的“全部推送”入口共用。
 * 返回 null = 用户取消或没有任何要做的事。
 */
async function resolveUnknownPushTargets(
  row: MonthlyPayrollRun,
  targets: MonthlyPayrollPushTarget[]
): Promise<{ ok: boolean; resolvedSuccess: MonthlyPayrollPushTarget[]; remaining: MonthlyPayrollPushTarget[] }> {
  const resolvedSuccess: MonthlyPayrollPushTarget[] = []
  const remaining: MonthlyPayrollPushTarget[] = []
  const uniqueTargets = Array.from(new Set(targets))
  for (const target of uniqueTargets) {
    if (pushStatusForTarget(row, target) !== 'unknown') {
      remaining.push(target)
      continue
    }
    const targetName = pushTargetText(target)
    try {
      await ElMessageBox.confirm(
        `「${targetName}」上次推送结果不明（待人工核实），请先登录一体化门户核实是否已经生成对应记录，避免重复记账或重复支付：`,
        `${targetName}推送结果待人工核实`,
        {
          type: 'warning',
          distinguishCancelAndClose: true,
          confirmButtonText: '门户已生成，标为已推送',
          cancelButtonText: '门户未生成，重新推送'
        }
      )
      await window.salaryApi.updateMonthlyPayrollPushStatus(row.id, target, 'success')
      if (target === 'voucher') row.voucherPushStatus = 'success'
      else if (target === 'salary') row.salaryPushStatus = 'success'
      else row.insurancePushStatus = 'success'
      confirmedUnknownRetryTargets.delete(`${row.id}:${target}`)
      ElMessage.success(`已人工确认「${targetName}」推送成功，本次不再重推`)
      resolvedSuccess.push(target)
    } catch (action) {
      if (action !== 'cancel') return { ok: false, resolvedSuccess, remaining: [] }
      try {
        await ElMessageBox.confirm(
          `请再次确认：您已到一体化门户核实「${targetName}」尚未生成记录，允许重新推送吗？`,
          '二次确认重新推送',
          { type: 'warning', confirmButtonText: '确认重新推送', cancelButtonText: '取消' }
        )
        confirmedUnknownRetryTargets.add(`${row.id}:${target}`)
        remaining.push(target)
      } catch {
        return { ok: false, resolvedSuccess, remaining: [] }
      }
    }
  }
  return { ok: true, resolvedSuccess, remaining }
}

export async function planPushAll(
  row: MonthlyPayrollRun,
  label: string
): Promise<PushAllPlan | null> {
  const targets = pushTargetsForRow(row)
  const skipped = targets.filter((target) => pushStatusForTarget(row, target) === 'success')
  let pending = targets.filter((target) => pushStatusForTarget(row, target) !== 'success')
  const skipSendReview = row.salaryReviewStatus === 'success'
  if (!pending.length && skipSendReview) {
    ElMessage.info('这条记录的推送和工资送审都已完成，无需再全部推送；要重推某一项请用对应的单项推送按钮')
    return null
  }
  const unknownResolution = await resolveUnknownPushTargets(row, pending)
  if (!unknownResolution.ok) return null
  if (unknownResolution.resolvedSuccess.length) {
    skipped.push(...unknownResolution.resolvedSuccess)
    pending = unknownResolution.remaining
  }
  if (!pending.length && skipSendReview) {
    ElMessage.info('所有待核实项目已确认为已推送，且工资送审已完成，无需继续推送')
    return null
  }
  if (!(await confirmPushTargets(row, pending, { skipUnknownCheck: true }))) return null
  if (skipped.length) {
    appendPushLogLine(
      `==== 全部推送：${label} ${skipped.map(pushTargetText).join('、')}已推送成功，本次自动跳过（重推请用单项推送按钮） ====`
    )
  }
  if (skipSendReview) {
    appendPushLogLine(`==== 全部推送：${label} 工资送审已完成，本次将跳过自动送审 ====`)
  }
  return { pending, skipped, skipSendReview }
}

export async function confirmPushTargets(
  row: MonthlyPayrollRun,
  targets: MonthlyPayrollPushTarget[],
  options?: { skipUnknownCheck?: boolean }
): Promise<boolean> {
  if (row.isOutdated) {
    ElMessage.warning('这条报账记录已过期，请使用最新生成的记录重新推送')
    return false
  }
  const guard = await window.salaryApi.assertMonthlyPayrollRunPushable(row.id)
  if (!guard.ok) {
    await ElMessageBox.alert(
      reconciliationGuardMessage(guard),
      '自动复核未通过',
      { type: 'error', confirmButtonText: '知道了' }
    )
    return false
  }
  const uniqueTargets = Array.from(new Set(targets))
  if (!options?.skipUnknownCheck) {
    const unknownTargets = uniqueTargets.filter((target) => pushStatusForTarget(row, target) === 'unknown')
    if (unknownTargets.length) {
      const resolved = await resolveUnknownPushTargets(row, uniqueTargets)
      if (!resolved.ok || resolved.resolvedSuccess.length > 0 || resolved.remaining.length === 0) return false
      targets = resolved.remaining
    } else {
      targets = uniqueTargets
    }
  } else {
    targets = uniqueTargets
  }
  const repushTargets = targets.filter((target) => {
    const status = pushStatusForTarget(row, target)
    return status === 'success' || status === 'needs-repush'
  })
  if (!repushTargets.length) return true
  try {
    await ElMessageBox.confirm(
      `${repushTargets.map(pushTargetText).join('、')}已经推送过或标记为需要重推，继续会重新推送并覆盖原推送状态。`,
      '确认重新推送',
      { type: 'warning', confirmButtonText: '重新推送', cancelButtonText: '取消' }
    )
    return true
  } catch {
    return false
  }
}

/** 校聘凭证使用独立输出身份；不得填正式工资runId。 */
export async function pushSchoolHireVoucher(output: import('@shared/temporaryPayrollReport').TemporaryPayrollOutputHistory): Promise<void> {
  if (schoolHirePreparing || queueHandoffPending || pushInProgress.value || pendingPushQueue.value.length || pendingPushAutomation.value) throw new Error('已有推送任务，请等待完成')
  if (output.outdated) throw new Error('该校聘凭证已过期，请重新生成')
  if (!output.hasAccountingVoucher) throw new Error('尚未生成校聘记账凭证')
  if (output.pushStatus === 'queued') throw new Error('该校聘凭证正在推送，请先核实已有任务，不能绕过原任务')
  schoolHirePreparing = true
  try {
    let confirmRepeat = output.pushStatus === 'success'
    if (output.pushStatus === 'unknown') {
      try {
        await ElMessageBox.confirm(
          '上次校聘凭证推送结果不明（待人工核实），请先登录一体化门户账务凭证列表核实是否已经生成：',
          '校聘凭证推送结果待人工核实',
          {
            type: 'warning',
            distinguishCancelAndClose: true,
            confirmButtonText: '门户已生成，标为已推送',
            cancelButtonText: '门户未生成，重新推送'
          }
        )
        await window.salaryApi.setTemporaryPayrollVoucherPush({
          outputId: output.id,
          status: 'success',
          confirmRepeat: true
        })
        ElMessage.success('已人工确认校聘凭证推送成功')
        return
      } catch (action) {
        if (action !== 'cancel') throw action
        await ElMessageBox.confirm(
          '请再次确认：您已到一体化门户核实该校聘凭证尚未生成，现在重新推送？',
          '二次确认重新推送',
          { type: 'warning', confirmButtonText: '确认重新推送', cancelButtonText: '取消' }
        )
        confirmRepeat = true
      }
    } else {
      const failDetail = output.pushStatus === 'failed' && output.pushError ? `（上次失败：${output.pushError}）` : ''
      await ElMessageBox.confirm(output.pushStatus === 'success' ? '此校聘凭证已成功推送。确认仍要重复推送吗？' : output.pushStatus === 'failed' ? `上次校聘凭证推送失败${failDetail}，请先核对门户中是否已入账，避免重复。确认重新推送吗？` : `推送${output.period.replace('-', '')}校聘工资第${output.version}版记账凭证？`, '推送校聘凭证', { type: 'warning', confirmButtonText: '确认推送', cancelButtonText: '取消' })
    }
    const prepared = await window.salaryApi.setTemporaryPayrollVoucherPush({ outputId: output.id, status: 'queued', confirmRepeat })
    try {
      if (pushInProgress.value || pendingPushQueue.value.length || pendingPushAutomation.value) throw new Error('已有推送任务，请等待完成')
      if (!prepared.fileBase64 || !prepared.fileSize) throw new Error('没有取得经过校验的校聘凭证内容')
      const fileName = prepared.filePath.split(/[\\/]/).pop() ?? '校聘记账凭证.xlsx'
      schoolHirePreparing = false
      const accepted = enqueueIntegratedPush([{ kind: 'voucher', fileBase64: prepared.fileBase64, fileName,
        label: `${output.period.replace('-', '')}校聘工资`, targetUnitFullName: prepared.unitName, targetUnitImportCode: prepared.unitImportCode,
        schoolHireOutputId: output.id, schoolHireAttemptId: prepared.attemptId }], [`校聘凭证 ${(prepared.fileSize / 1024).toFixed(1)} KB`], '校聘凭证推送')
      if (!accepted) throw new Error('校聘凭证没有加入推送队列，请重试')
    } catch (error) {
      await window.salaryApi.setTemporaryPayrollVoucherPush({
        outputId: output.id,
        status: 'failed',
        attemptId: prepared.attemptId,
        error: error instanceof Error ? error.message : String(error)
      })
      throw error
    }
  } finally { schoolHirePreparing = false }
}
