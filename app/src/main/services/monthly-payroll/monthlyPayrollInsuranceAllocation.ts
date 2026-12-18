import { partitionDeclarationRows, reconcileInsurance, summarizeDeclaration, type DeclarationRow } from '../../../shared/insuranceDeclaration'
import { INSURANCE_ITEMS, roundCent, type InsuranceItemKey } from '../../../shared/temporaryPayroll'
import type { TemporaryPayrollLedgerRow } from '../../../shared/temporaryPayrollLedger'
import { assertRegularDeclarationScope } from '../temporary-payroll/temporaryStaffBusinessPolicy'
import type { SocialSecuritySummary } from './monthlyPayrollTypes'

type Active = { headcount: number; idCards: string[]; personal: Partial<Record<InsuranceItemKey, number>>; medicalPersonalMerged: number }

export class SocialActiveDiffPendingError extends Error {
  constructor(readonly period: string, readonly diffs: string[]) {
    super(`本期在职社保与工资表存在差异，需要人工确认：\n${diffs.join('\n')}`)
  }
}

/** R-GZ-20261019-SCOPE：仅本期；分摊必须有本期校聘来源和独立的个人金额/人数核对。 */
export function allocateCurrentInsurance(
  rows: readonly DeclarationRow[],
  period: string,
  active: Active,
  schoolRows: readonly TemporaryPayrollLedgerRow[],
  schoolTax: number,
  options?: { allowActiveDiff?: boolean; collectActiveDiffs?: boolean }
): SocialSecuritySummary {
  const blockers: string[] = []
  const invalid = rows.filter(row => (!row.periodStart || !row.periodEnd) && row.amount !== 0)
  if (invalid.length) blockers.push(`第${invalid.map(row => row.rowIndex).join('、')}行缺少有效所属期，不能确定是否属于本期`)
  const current = rows.filter(row => row.periodStart <= period && row.periodEnd >= period)
  const partition = partitionDeclarationRows(current, period)
  for (const { row, failure } of partition.unclassified) blockers.push(`第${row.rowIndex}行「${row.itemName}」险种或缴费方不明确（${failure.reason}）`)
  for (const row of partition.adjustments) blockers.push(`第${row.rowIndex}行「${row.itemName}」属于本期跨月或补缴退费，金额${row.amount}元，缺少单独归属依据`)
  if (!partition.current.length) blockers.push(`${period}没有正常应缴记录`)
  for (const row of partition.current) {
    if (!Number.isFinite(row.amount) || row.amount < 0 || !Number.isSafeInteger(row.headcount) || row.headcount <= 0) blockers.push(`第${row.rowIndex}行「${row.itemName}」金额或缴费人数无效`)
  }
  if (blockers.length) throw new Error(`本期社保无法可靠拆分，已停止生成：\n${blockers.join('\n')}`)
  const summary = summarizeDeclaration(partition.current)
  const byItem: Record<string, number> = {}
  for (const row of partition.current) {
    const key = `${row.projectName} ${row.itemName}`.trim()
    byItem[key] = roundCent((byItem[key] ?? 0) + row.amount)
  }
  const result: SocialSecuritySummary = { byItem, rowCount: partition.current.length, periods: [{ startMonth: period, endMonth: period, rowCount: partition.current.length }] }
  if (!schoolRows.length) {
    const allowActiveDiff = options?.allowActiveDiff === true
    const collectActiveDiffs = options?.collectActiveDiffs === true
    if (!allowActiveDiff && !collectActiveDiffs) {
      assertRegularDeclarationScope(summary, active)
      return result
    }
    const entries = Object.values(summary).filter(entry => entry !== undefined)
    if (!entries.length || !Number.isSafeInteger(active.headcount) || active.headcount <= 0 || !Number.isFinite(active.medicalPersonalMerged) || Object.values(active.personal).some(amount => !Number.isFinite(amount))) {
      throw new Error('本期申报无法可靠分离，已停止生成：缺少有效的在职人数或个人代扣依据。')
    }
    const regularBlockers: string[] = []
    const regularDiffs: string[] = []
    const regularWarnings: string[] = []
    const recordDiff = (msg: string, confirmedNote: string): void => {
      if (allowActiveDiff) regularWarnings.push(`${msg}（${confirmedNote}）`)
      else regularDiffs.push(msg)
    }
    for (const entry of entries) {
      const definition = INSURANCE_ITEMS.find(item => item.key === entry.item)
      const label = definition?.label ?? entry.item
      if (!Number.isFinite(entry.personal) || !Number.isFinite(entry.employer) || entry.personal < 0 || entry.employer < 0) {
        regularBlockers.push(`${label}申报金额无效`)
        continue
      }
      if (entry.item === 'pension-enterprise') {
        regularBlockers.push('企业职工养老含校聘部分，但未启用校聘人员或缺少本期拆分依据')
        continue
      }
      if (definition) {
        for (const side of definition.sides) {
          if (!entry.sidesPresent.includes(side)) {
            regularBlockers.push(`${label}${side === 'personal' ? '个人' : '单位'}缺少本期申报行`)
          }
        }
      }
      if (entry.headcountConflict?.length) {
        regularBlockers.push(`${label}申报各行人数冲突：${entry.headcountConflict.join('、')}`)
      } else if (entry.headcount !== active.headcount) {
        recordDiff(
          `${label}人数不符：申报${entry.headcount}人，在职名册${active.headcount}人，差${entry.headcount - active.headcount}人`,
          '已人工确认，按实际社保申报入账，不修改个人工资代扣'
        )
      }
      if (entry.item === 'medical-basic' || entry.item === 'medical-large') continue
      const regularPersonal = active.personal[entry.item]
      if (entry.personal !== 0 && regularPersonal === undefined) {
        regularBlockers.push(`${label}个人申报${entry.personal.toFixed(2)}元，缺少在职工资代扣依据`)
      } else if (regularPersonal !== undefined && Math.abs(entry.personal - regularPersonal) >= 0.005) {
        const diff = roundCent(entry.personal - regularPersonal)
        recordDiff(
          `${label}个人金额不符：申报${entry.personal.toFixed(2)}元，在职工资代扣${regularPersonal.toFixed(2)}元，差${diff.toFixed(2)}元`,
          `已人工确认，按实际社保申报金额 ${entry.personal.toFixed(2)} 元入账，不修改个人工资代扣`
        )
      }
    }
    const medicalDeclared = roundCent((summary['medical-basic']?.personal ?? 0) + (summary['medical-large']?.personal ?? 0))
    const hasMedicalDeclared = Boolean(summary['medical-basic'] || summary['medical-large'])
    if (active.medicalPersonalMerged > 0 && !hasMedicalDeclared) {
      regularBlockers.push(`医疗个人缺少本期申报行（在职工资代扣${active.medicalPersonalMerged.toFixed(2)}元）`)
    } else if (Math.abs(medicalDeclared - active.medicalPersonalMerged) >= 0.005) {
      const diff = roundCent(medicalDeclared - active.medicalPersonalMerged)
      recordDiff(
        `医疗个人合计金额不符：申报${medicalDeclared.toFixed(2)}元，在职工资代扣${active.medicalPersonalMerged.toFixed(2)}元，差${diff.toFixed(2)}元`,
        `已人工确认，按实际社保申报金额 ${medicalDeclared.toFixed(2)} 元入账，不修改个人工资代扣`
      )
    }
    for (const [itemKey, amount] of Object.entries(active.personal)) {
      const regularAmount = amount ?? 0
      const entry = entries.find(e => e.item === itemKey)
      if (!entry && Math.abs(regularAmount) >= 0.005) {
        const label = INSURANCE_ITEMS.find(item => item.key === itemKey)?.label ?? itemKey
        regularBlockers.push(`${label}个人缺少本期申报行（在职工资代扣${regularAmount.toFixed(2)}元）`)
      }
    }
    if (regularBlockers.length) {
      throw new Error(`本期申报无法可靠分离，已停止生成：\n${regularBlockers.join('\n')}`)
    }
    if (regularDiffs.length) {
      throw new SocialActiveDiffPendingError(period, regularDiffs)
    }
    if (regularWarnings.length) result.allocationWarnings = regularWarnings
    return result
  }
  if (!Number.isSafeInteger(active.headcount) || active.headcount <= 0 || !Number.isFinite(active.medicalPersonalMerged) || Object.values(active.personal).some(v => !Number.isFinite(v))) throw new Error('本期在职人数或个人保险金额依据不完整，已停止生成')
  const personal: Partial<Record<InsuranceItemKey, number>> = {}, employer: Partial<Record<InsuranceItemKey, number>> = {}, counts: Partial<Record<InsuranceItemKey, number>> = {}
  const seen = new Set<string>(), activeIds = new Set(active.idCards.map(id => id.replace(/[\s,]/g, '').toUpperCase()))
  const socialItems = INSURANCE_ITEMS.filter(item => item.inSocialDeclaration && item.scope !== 'active-only')
  const isItemInsured = (row: TemporaryPayrollLedgerRow, item: (typeof socialItems)[number]): boolean => {
    const coverage = item.key === 'pension-enterprise' ? 'pension' : item.key.startsWith('medical-') ? 'medical' : item.key
    const flag = row.coverage[coverage as keyof typeof row.coverage]
    if (flag != null) return flag
    const keysToCheck: InsuranceItemKey[] = item.key === 'medical-large' ? ['medical-large', 'medical-basic'] : [item.key]
    return keysToCheck.some(key => item.sides.some(side => {
      const value = side === 'personal' ? row.personalInsurance[key] : row.employerInsurance[key]
      return value !== 0 && value != null
    }))
  }
  for (const row of schoolRows) {
    const id = row.idCard.replace(/[\s,]/g, '').toUpperCase()
    const rowInsured = socialItems.some(item => isItemInsured(row, item))
    if (!id) {
      if (rowInsured) blockers.push(`校聘第${row.rowIndex}行证件号码缺失、重复或与在职名册重叠`)
      continue
    }
    if (seen.has(id) || activeIds.has(id)) blockers.push(`校聘第${row.rowIndex}行证件号码缺失、重复或与在职名册重叠`)
    seen.add(id)
  }
  for (const item of socialItems) {
    const coverage = item.key === 'pension-enterprise' ? 'pension' : item.key.startsWith('medical-') ? 'medical' : item.key
    let count = 0
    for (const row of schoolRows) {
      const flag = row.coverage[coverage as keyof typeof row.coverage]
      const insured = isItemInsured(row, item)
      if (insured) count++
      for (const side of item.sides) {
        const amount = side === 'personal' ? row.personalInsurance[item.key] : row.employerInsurance[item.key]
        if (amount == null || !Number.isFinite(amount) || amount < 0) {
          if (insured) blockers.push(`校聘第${row.rowIndex}行${item.label}${side === 'personal' ? '个人' : '单位'}缺少有效金额`)
          continue
        }
        if (flag === false && amount !== 0) blockers.push(`校聘第${row.rowIndex}行${item.label}标记未参保但金额为${amount}元`)
        const totals = side === 'personal' ? personal : employer
        totals[item.key] = roundCent((totals[item.key] ?? 0) + amount)
      }
    }
    counts[item.key] = count
  }
  const activeCounts = Object.fromEntries(INSURANCE_ITEMS.filter(item => item.inSocialDeclaration).map(item => [item.key, item.scope === 'temporary-only' ? 0 : active.headcount]))
  const allowActiveDiff = options?.allowActiveDiff === true
  const collectActiveDiffs = options?.collectActiveDiffs === true
  const reconciled = reconcileInsurance({ declaration: summary, temporaryPersonal: personal, temporaryEmployer: employer, temporaryHeadcount: counts, activePersonal: active.personal, activeHeadcount: activeCounts, activeMedicalPersonalMerged: active.medicalPersonalMerged })
  const allocationWarnings: string[] = []
  const activeDiffs: string[] = []
  for (const item of reconciled.items) {
    const definition = INSURANCE_ITEMS.find(def => def.key === item.item)!
    const isSchoolOnly = definition.scope === 'temporary-only'
    if (item.headcountConflict?.length) blockers.push(`${item.label}申报各行人数冲突：${item.headcountConflict.join('、')}`)
    if (item.headcountMatched === false) {
      const msg = `${item.label}人数不符：申报${item.declaredHeadcount}人，在职${item.activeHeadcount ?? 0}人＋校聘${item.temporaryHeadcount}人，差${item.declaredHeadcount - (item.activeHeadcount ?? 0) - item.temporaryHeadcount}人`
      // 默认严格阻断；非校聘专属险种允许经人工确认后按实际申报扣减校聘处理。
      if (allowActiveDiff && !isSchoolOnly) allocationWarnings.push(`${msg}（已人工确认，按实际社保申报扣减校聘处理）`)
      else if (collectActiveDiffs && !isSchoolOnly) activeDiffs.push(msg)
      else blockers.push(msg)
    }
    for (const side of [item.personal, item.employer]) {
      if (!side) continue
      const label = `${item.label}${side.side === 'personal' ? '个人' : '单位'}`
      const actualRegular = roundCent(side.declared - side.temporary)
      if (side.declaredMissing) blockers.push(`${label}缺少本期申报行`)
      if (side.negative || actualRegular < -0.005) {
        blockers.push(`${label}金额不符：申报${side.declared}元，在职${side.active}元＋校聘${side.temporary}元，差${(side.declared - side.active - side.temporary).toFixed(2)}元（分摊为负）`)
      } else if (side.matched === false) {
        const msg = `${label}金额不符：申报${side.declared}元，在职${side.active}元＋校聘${side.temporary}元，差${(side.declared - side.active - side.temporary).toFixed(2)}元`
        if (allowActiveDiff && !isSchoolOnly) allocationWarnings.push(`${msg}（已人工确认，按实际社保申报金额 ${actualRegular.toFixed(2)} 元入账）`)
        else if (collectActiveDiffs && !isSchoolOnly) activeDiffs.push(msg)
        else blockers.push(msg)
      }
    }
  }
  for (const group of reconciled.groups) {
    if (!group.matched) {
      const actualRegular = roundCent(group.declared - group.temporary)
      const msg = `${group.label}金额不符：申报${group.declared}元，在职${group.active}元＋校聘${group.temporary}元，差${group.difference}元`
      if (allowActiveDiff && actualRegular >= -0.005) {
        allocationWarnings.push(`${msg}（已人工确认，按实际社保申报金额 ${actualRegular.toFixed(2)} 元入账）`)
      } else if (collectActiveDiffs && actualRegular >= -0.005) {
        activeDiffs.push(msg)
      } else {
        blockers.push(msg)
      }
    }
  }
  if (blockers.length) throw new Error(`本期社保无法可靠拆分，已停止生成：\n${blockers.join('\n')}`)
  if (activeDiffs.length) throw new SocialActiveDiffPendingError(period, activeDiffs)
  const regularByItem: Record<string, number> = {}, schoolByItem: Record<string, number> = {}
  for (const item of reconciled.items) for (const side of [item.personal, item.employer]) {
    if (!side) continue
    const definition = INSURANCE_ITEMS.find(def => def.key === item.item)!
    const key = `${definition.label}（${side.side === 'personal' ? '个人' : '单位'}）`
    regularByItem[key] = allowActiveDiff ? roundCent(side.declared - side.temporary) : side.active
    schoolByItem[key] = side.temporary
  }
  result.schoolHire = { regularByItem, byItem: schoolByItem, personal: roundCent(Object.values(personal).reduce((sum, v) => sum + (v ?? 0), 0)), employer: roundCent(Object.values(employer).reduce((sum, v) => sum + (v ?? 0), 0)), tax: schoolTax }
  if (allocationWarnings.length) result.allocationWarnings = allocationWarnings
  return result
}
