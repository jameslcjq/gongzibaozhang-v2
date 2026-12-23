import type { ArchiveBatchPayrollSummary } from '@shared/archiveTypes'
import type { SavedSalaryBriefSummary } from '@shared/types'
import type { ParsedRosterFile } from '@shared/salaryRosterParser'

export interface PayrollSourceState {
  year: number
  busy: number
  batches: Pick<ArchiveBatchPayrollSummary, 'entryCount' | 'issueCount' | 'archiveYear'>[]
  brief?: Pick<SavedSalaryBriefSummary, 'recordCount' | 'cutoff'>
  rosters?: Pick<ParsedRosterFile, 'entries' | 'approvalCheck'>[]
}

export function payrollSourceStatus({ year, busy, batches, brief, rosters = [] }: PayrollSourceState) {
  if (busy > 0) return { color: 'orange', text: `后台识别中，剩余 ${busy} 项` }
  const current = batches.filter(b => b.archiveYear === year)
  const issues = current.reduce((n, b) => n + b.issueCount, 0)
  if (issues > 0) return { color: 'orange', text: `${year}年档案 ${issues} 条待校准` }
  const matchingRosters = rosters.map(r => ({
    approved: r.approvalCheck.passed,
    count: r.entries.filter(entry => entry.effectiveYm.startsWith(year + '-')).length
  }))
  if (matchingRosters.some(r => r.count && !r.approved)) {
    return { color: 'orange', text: '花名册审批信息待核对' }
  }
  const counts = []
  const entries = current.reduce((n, b) => n + b.entryCount, 0)
  if (entries > 0) counts.push(`档案 ${entries} 条`)
  if (brief && brief.recordCount > 0 && (!brief.cutoff || brief.cutoff.startsWith(year + '-'))) {
    counts.push(`简表 ${brief.recordCount} 人`)
  }
  const rosterEntries = matchingRosters.reduce((n, r) => n + r.count, 0)
  if (rosterEntries > 0) counts.push(`花名册 ${rosterEntries} 条`)
  return counts.length ? { color: 'green', text: '已加载' + counts.join('、') } : null
}
