import { createHash, randomUUID } from 'node:crypto'
import type { Database } from 'better-sqlite3'
import type {
  ArchiveBatchCalibrationRowIssue,
  ArchiveBatchChangeType,
  ArchiveBatchPayrollSummary,
  ArchivePayrollYearReadiness
} from '../../shared/archiveTypes'
import type { SalaryBriefRecord } from '../../shared/salaryBrief'
import type {
  ParsedRosterEntry,
  ParsedRosterFile,
  PayFieldKey,
  RosterType
} from '../../shared/salaryRosterParser'
import { ROSTER_TYPE_LABELS } from '../../shared/salaryRosterParser'
import type { BackpayActivePerson } from '../../shared/salaryAdjustmentBackpay'
import { compareYm, isValidYm } from '../../shared/salaryAdjustmentBackpay'
import { archiveDataVersion, rowArchiveYear, getArchivePageYearOverride, getArchiveBatchMetadata, listArchiveBatches, listArchiveBatchPages } from './archiveService'
import { buildSchoolTeacherReadContext, getEnrichedArchivePageDetail } from './archiveAutoMatchService'
import { getArchiveWatcherStatus } from './archiveImportWatcher'

function mapChangeTypeToRosterType(changeType: ArchiveBatchChangeType | '', title: string): RosterType {
  if (changeType === 'probation_regular' || /定级|见习|转正/.test(title)) return 'new_hire_grade'
  if (changeType === 'grade_promotion' || /晋级|晋薪/.test(title)) return 'annual_promotion'
  return 'title_change'
}

function round2(n: number): number {
  return Math.round(n * 100) / 100
}

function hashIdCard(raw: unknown): string {
  const normalized = String(raw ?? '').replace(/\s+/g, '').toUpperCase()
  if (normalized.length < 6) return ''
  return createHash('sha256').update(normalized).digest('hex')
}

export interface ExtractArchiveBatchOptions {
  filterYear?: number
  /** 仅当经办人在核对弹窗明确选择「忽略剩余差异」时传 true；默认 false 拦截错位/异常行不入算。 */
  includeMismatch?: boolean
}

export type ExtractedArchiveBatchRoster = {
  summary: ArchiveBatchPayrollSummary
  roster: ParsedRosterFile
}

/**
 * 将「工资档案」中已识别的批次转为年度调资 / 绩效工资可直接消费的结构化花名册与校准汇总：
 * - 自动执行岗位工资/薪级工资/津补贴官方标准表 + 行内算式校准；
 * - 全部吻合的行直接入算，仅将不一致项收集进 summary.issues 交人工介入。
 */
export function extractArchiveBatchForPayroll(
  db: Database,
  unitId: string,
  unitKey: string,
  batchId: string,
  options?: ExtractArchiveBatchOptions
): ExtractedArchiveBatchRoster {
  const includeMismatch = Boolean(options?.includeMismatch)
  const meta = getArchiveBatchMetadata(db, unitId, batchId)
  const pages = listArchiveBatchPages(db, unitId, batchId)
  const recognizedPages = pages.filter((p) => p.runCount > 0)
  const rosterType = mapChangeTypeToRosterType(meta.changeType, meta.title || batchId)
  const sourceLabel = `工资档案：${meta.title || batchId}`

  const entries: ParsedRosterEntry[] = []
  const issues: ArchiveBatchCalibrationRowIssue[] = []
  const warnings: string[] = []
  let autoVerifiedCount = 0
  let skippedMismatchCount = 0
  let skippedDuplicateCount = 0
  let rowSeq = 0

  if (pages.length === 0) {
    warnings.push(`档案批次「${meta.title || batchId}」暂无扫描页`)
  } else if (recognizedPages.length < pages.length) {
    warnings.push(`档案批次「${meta.title || batchId}」尚有 ${pages.length - recognizedPages.length} 页未识别`)
  }

  const teacherContext = recognizedPages.length ? buildSchoolTeacherReadContext(db, unitKey) : null
  for (const page of recognizedPages) {
    const pageYear = getArchivePageYearOverride(db, unitId, page.pageId)
    const detail = getEnrichedArchivePageDetail(db, unitId, page.pageId, unitKey, teacherContext?.teachers, teacherContext?.byName, meta)
    if(detail.layoutMeta?.templateVerified===false){
      warnings.push('第 '+page.pageNo+' 页表头未确认，暂缓导入工资计算')
      continue
    }
    const latestRunId = detail.runs[detail.runs.length - 1]?.runId ?? ''
    const headings = detail.layoutMeta?.headings ?? []
    const rows = latestRunId ? detail.rows.filter((r) => r.runId === latestRunId) : detail.rows

    for (const row of rows) {
      if (row.kind === 'unknown' || row.voided || row.localOnly) continue
      if (row.matchStatus === 'non_main' || row.structured?.isSummaryRow) continue

      const cells = row.latestRevision?.reviewedCells ?? row.rawCells
      const name = String(row.matchedTeacher?.name || row.structured?.name || '').trim()
      const personCode = String(row.matchedTeacher?.personnelNo || row.structured?.personnelNo || '').trim()
      const identityHash = row.matchedTeacher?.identityHash || ''
      const cal = row.calibration
      if (!rowArchiveYear(cal?.salary.effectiveYm,meta) && meta.yearInferred && batchId.includes('自动采集')) {
        warnings.push('第 ' + page.pageNo + ' 页存在起薪年度待确认的记录，暂缓带入')
        continue
      }
      if (row.structured?.nameCleaned && !row.matchedTeacher && !row.activeBinding) {
        warnings.push('第 ' + page.pageNo + ' 页姓名清理后尚未确认归属，暂缓带入')
        continue
      }
      if (options?.filterYear && rowArchiveYear(cal?.salary.effectiveYm,meta) !== options.filterYear) continue
      // 归属年度不能代替真实起薪月份，工资测算继续使用原本业务年度。
      if (pageYear !== undefined && !cal?.salary.effectiveYm) {
        warnings.push('第 ' + page.pageNo + ' 页归属年度已确认，但实际起薪年月缺失，暂缓带入')
        continue
      }

      if (cal && cal.status === 'mismatch' && cal.issues.length > 0) {
        issues.push({
          batchId,
          pageId: page.pageId,
          pageNo: page.pageNo,
          fileId: page.fileId,
          rowId: row.rowId,
          runId: row.runId,
          rowIndex: row.rowIndex,
          name: name || `第${row.rowIndex + 1}行`,
          matchStatus: row.matchStatus ?? 'unmatched',
          headings,
          cells,
          issues: cal.issues
        })
        if (!includeMismatch) {
          skippedMismatchCount += 1
          continue
        }
      } else if (cal && cal.status === 'ok') {
        autoVerifiedCount += 1
      }

      if (row.matchStatus === 'duplicate_name' && !identityHash) {
        skippedDuplicateCount += 1
        warnings.push(
          `档案批次「${meta.title || batchId}」第 ${page.pageNo} 页「${name || `第${row.rowIndex + 1}行`}」存在同名人员且尚未绑定唯一身份，已暂缓带入，请先在工资档案确认归属`
        )
        continue
      }

      if (!name || !cal) continue
      const s = cal.salary
      const before: Partial<Record<PayFieldKey, number>> = {}
      const after: Partial<Record<PayFieldKey, number>> = {}
      if (s.beforePostSalary !== null) before['岗位工资'] = s.beforePostSalary
      if (s.beforeGradeSalary !== null) before['薪级工资'] = s.beforeGradeSalary
      if (s.beforePostAllowance !== null) before['岗位津贴'] = s.beforePostAllowance
      if (s.beforeLivingAllowance !== null) before['生活补贴'] = s.beforeLivingAllowance

      if (s.afterPostSalary !== null) after['岗位工资'] = s.afterPostSalary
      if (s.afterGradeSalary !== null) after['薪级工资'] = s.afterGradeSalary
      if (s.afterPostAllowance !== null) after['岗位津贴'] = s.afterPostAllowance
      if (s.afterLivingAllowance !== null) after['生活补贴'] = s.afterLivingAllowance

      const hasAnyPayValue = Object.keys(before).length > 0 || Object.keys(after).length > 0
      if (!hasAnyPayValue && !s.effectiveYm) continue

      const beforeSubtotal =
        s.beforeSubtotal ??
        round2(Object.values(before).reduce((acc, v) => acc + (v ?? 0), 0))
      const afterSubtotal =
        s.afterSubtotal ??
        round2(Object.values(after).reduce((acc, v) => acc + (v ?? 0), 0))
      const monthlyDelta =
        s.monthlyDelta ?? round2(afterSubtotal - beforeSubtotal)

      rowSeq += 1
      entries.push({
        sourceFileName: sourceLabel,
        rosterType,
        rowNumber: rowSeq,
        personCode,
        name,
        ...(identityHash ? { identityHash } : {}),
        ...(s.workStartYm || row.structured?.workStartMonth
          ? { workStartYm: s.workStartYm || row.structured?.workStartMonth }
          : {}),
        ...(s.beforePostLevel ? { beforePostLevel: s.beforePostLevel } : {}),
        ...(s.afterPostLevel ? { afterPostLevel: s.afterPostLevel } : {}),
        effectiveYm: s.effectiveYm || `${meta.archiveYear}-01`,
        before,
        after,
        beforeSubtotal,
        afterSubtotal,
        monthlyDelta
      })
    }
  }

  if (skippedMismatchCount > 0) {
    warnings.push(
      `档案批次「${meta.title || batchId}」有 ${skippedMismatchCount} 条识别/标准表差异记录，已暂缓计入；请先在核对弹窗修正后再带入`
    )
  }
  if (skippedDuplicateCount > 0 && warnings.length === 0) {
    warnings.push(`档案批次「${meta.title || batchId}」有 ${skippedDuplicateCount} 条同名待确认记录，已暂缓计入`)
  }

  const parsedMonthlyTotal = round2(entries.reduce((acc, item) => acc + item.monthlyDelta, 0))
  const roster: ParsedRosterFile = {
    filePath: `archive-batch:${batchId}`,
    sourceFileName: sourceLabel,
    rosterType,
    rosterTypeLabel: ROSTER_TYPE_LABELS[rosterType],
    title: meta.title || batchId,
    entries,
    approvalCheck: {
      declaredCount: null,
      declaredMonthlyTotal: null,
      parsedCount: entries.length,
      parsedMonthlyTotal,
      passed: issues.length === 0,
      warnings:
        issues.length > 0
          ? [`有 ${issues.length} 条记录与官方工资标准表或行内算式不一致，建议校准后落账`]
          : []
    },
    warnings
  }

  const summary: ArchiveBatchPayrollSummary = {
    batchId,
    title: meta.title || batchId,
    archiveYear: options?.filterYear ?? meta.archiveYear,
    changeType: meta.changeType,
    pageCount: pages.length,
    recognizedPageCount: recognizedPages.length,
    entryCount: entries.length,
    autoVerifiedCount,
    issueCount: issues.length,
    issues,
    warnings
  }

  return { summary, roster }
}

/**
 * 无《工资简表》Excel 时，根据本地在职工资 001 台账 + 已引入的花名册（含档案批次识别结果）自动合成目标简表记录：
 * - 未出现在花名册中的在职人员保持本地现行标准（差额 0）；
 * - 出现在花名册中的人员，将花名册中变动后的各工资项目叠加到现行标准上，并回填起薪年月作为任职时间。
 */
export function synthesizeBriefFromRostersAndActive(
  rosters: readonly ParsedRosterFile[],
  activePeople: readonly BackpayActivePerson[]
): {
  title: string
  cutoff: string
  records: SalaryBriefRecord[]
  warnings: string[]
  hasTeachingAllowanceColumn: boolean
  hasRaiseTenPercentColumn: boolean
} {
  const activeNameCounts = new Map<string, number>()
  for (const person of activePeople) {
    const cleanName = person.name.replace(/\s+/g, '')
    if (!cleanName) continue
    activeNameCounts.set(cleanName, (activeNameCounts.get(cleanName) ?? 0) + 1)
  }

  const entriesByIdentityHash = new Map<string, ParsedRosterEntry[]>()
  const entriesByName = new Map<string, ParsedRosterEntry[]>()
  for (const roster of rosters) {
    for (const entry of roster.entries) {
      const cleanName = entry.name.replace(/\s+/g, '')
      if (!cleanName) continue
      if (entry.identityHash) {
        const list = entriesByIdentityHash.get(entry.identityHash) ?? []
        list.push(entry)
        entriesByIdentityHash.set(entry.identityHash, list)
      } else {
        const list = entriesByName.get(cleanName) ?? []
        list.push(entry)
        entriesByName.set(cleanName, list)
      }
    }
  }

  const records: SalaryBriefRecord[] = []
  const warnings: string[] = []
  const matchedIdentityHashes = new Set<string>()
  const matchedNames = new Set<string>()
  const ambiguousWarnedNames = new Set<string>()
  let rowNumber = 1

  for (const person of activePeople) {
    const cleanName = person.name.replace(/\s+/g, '')
    const personHash = hashIdCard(person.idCard)
    const isDuplicateActiveName = (activeNameCounts.get(cleanName) ?? 0) > 1

    const matchedEntries: ParsedRosterEntry[] = []
    if (personHash && entriesByIdentityHash.has(personHash)) {
      matchedIdentityHashes.add(personHash)
      matchedEntries.push(...(entriesByIdentityHash.get(personHash) ?? []))
    }
    if (entriesByName.has(cleanName)) {
      if (isDuplicateActiveName) {
        if (!ambiguousWarnedNames.has(cleanName)) {
          ambiguousWarnedNames.add(cleanName)
          warnings.push(
            `在职工资中存在多位同名人员「${person.name}」，花名册/档案中未绑定唯一身份的记录已暂缓自动归属，请人工确认后再带入`
          )
        }
      } else {
        matchedNames.add(cleanName)
        matchedEntries.push(...(entriesByName.get(cleanName) ?? []))
      }
    }
    if (!matchedEntries.length) continue

    const sorted = [...matchedEntries].sort((a, b) => compareYm(a.effectiveYm || '0000-00', b.effectiveYm || '0000-00'))
    const targetAmounts: Record<string, number> = {
      岗位工资: Number(person.amounts['岗位工资'] ?? 0),
      薪级工资: Number(person.amounts['薪级工资'] ?? 0),
      岗位津贴: Number(person.amounts['岗位津贴'] ?? 0),
      生活补贴: Number(person.amounts['生活补贴'] ?? 0)
    }
    let latestEffectiveYm = ''
    let workStartYm = person.workStartYm || ''
    let personCode = ''

    for (const entry of sorted) {
      for (const field of ['岗位工资', '薪级工资', '岗位津贴', '生活补贴'] as const) {
        const afterVal = entry.after[field]
        if (afterVal !== undefined && Number.isFinite(afterVal) && afterVal > 0) {
          targetAmounts[field] = afterVal
        }
      }
      if (isValidYm(entry.effectiveYm) && (!latestEffectiveYm || compareYm(entry.effectiveYm, latestEffectiveYm) >= 0)) {
        latestEffectiveYm = entry.effectiveYm
      }
      if (entry.workStartYm && !workStartYm) workStartYm = entry.workStartYm
      if (entry.personCode && !personCode) personCode = entry.personCode
    }

    const total = round2(
      targetAmounts['岗位工资'] +
        targetAmounts['薪级工资'] +
        targetAmounts['岗位津贴'] +
        targetAmounts['生活补贴']
    )
    records.push({
      rowNumber: rowNumber++,
      personCode: personCode || `ARC-${rowNumber}`,
      name: person.name,
      rank: '',
      total,
      amounts: targetAmounts,
      workStartYm,
      appointmentYm: latestEffectiveYm,
      levelGrade: '',
      raiseTenPercent: 0,
      teachingAllowance: Number(person.amounts['教护津贴'] ?? 0),
      remark: '由照片识别/工资档案自动合成'
    })
  }

  // 未在在职台账匹配到的花名册人员仍保留（由核算引擎归入非在职/未匹配隔离列表）
  for (const [idHash, list] of entriesByIdentityHash.entries()) {
    if (matchedIdentityHashes.has(idHash)) continue
    const last = list[list.length - 1]
    const amounts: Record<string, number> = {
      岗位工资: Number(last.after['岗位工资'] ?? 0),
      薪级工资: Number(last.after['薪级工资'] ?? 0),
      岗位津贴: Number(last.after['岗位津贴'] ?? 0),
      生活补贴: Number(last.after['生活补贴'] ?? 0)
    }
    records.push({
      rowNumber: rowNumber++,
      personCode: last.personCode || `ARC-${rowNumber}`,
      name: last.name,
      rank: '',
      total: round2(amounts['岗位工资'] + amounts['薪级工资'] + amounts['岗位津贴'] + amounts['生活补贴']),
      amounts,
      workStartYm: last.workStartYm || '',
      appointmentYm: last.effectiveYm || '',
      levelGrade: '',
      raiseTenPercent: 0,
      teachingAllowance: 0,
      remark: '由照片识别/工资档案提取（在职台账未匹配）'
    })
  }
  for (const [cleanName, list] of entriesByName.entries()) {
    if (matchedNames.has(cleanName)) continue
    const last = list[list.length - 1]
    const amounts: Record<string, number> = {
      岗位工资: Number(last.after['岗位工资'] ?? 0),
      薪级工资: Number(last.after['薪级工资'] ?? 0),
      岗位津贴: Number(last.after['岗位津贴'] ?? 0),
      生活补贴: Number(last.after['生活补贴'] ?? 0)
    }
    records.push({
      rowNumber: rowNumber++,
      personCode: last.personCode || `ARC-${rowNumber}`,
      name: last.name,
      rank: '',
      total: round2(amounts['岗位工资'] + amounts['薪级工资'] + amounts['岗位津贴'] + amounts['生活补贴']),
      amounts,
      workStartYm: last.workStartYm || '',
      appointmentYm: last.effectiveYm || '',
      levelGrade: '',
      raiseTenPercent: 0,
      teachingAllowance: 0,
      remark:
        (activeNameCounts.get(cleanName) ?? 0) > 1
          ? '同名人员待人工确认归属（暂不自动合并）'
          : '由照片识别/工资档案提取（在职台账未匹配）'
    })
  }

  return {
    title: rosters.map((r) => r.title || r.sourceFileName).join(' + ') || '照片/工资档案调资测算',
    cutoff: '',
    records,
    warnings,
    hasTeachingAllowanceColumn: false,
    hasRaiseTenPercentColumn: false
  }
}

/** 从选中的工资档案批次提取绩效工资所需的变动简表记录（用于自动判定晋级分段月份、新进起薪月与上年度12月应执行基本工资核对）。 */
export function extractBriefRecordsFromArchiveBatches(
  db: Database,
  unitId: string,
  unitKey: string,
  batchIds: readonly string[],
  options?: ExtractArchiveBatchOptions & { targetYear?: number }
): {
  records: Array<{
    rowNumber: number
    personCode: string
    name: string
    identityHash?: string
    workStartYm: string
    appointmentYm: string
    appointmentIsEffectiveYm?: boolean
    prePromotionPostAllowance?: number
    janPostAllowance?: number
    beforePostLevel?: string
    afterPostLevel?: string
    priorDecBasePostSalary?: number
    priorDecBaseGradeSalary?: number
    isProbationRegularization?: boolean
    amounts: Record<string, number>
  }>
  summaries: ArchiveBatchPayrollSummary[]
  warnings: string[]
} {
  const summaries: ArchiveBatchPayrollSummary[] = []
  const warnings: string[] = []
  const targetYear = options?.targetYear
  const targetJanYm = targetYear ? `${targetYear}-01` : ''
  const priorDecYm = targetYear ? `${targetYear - 1}-12` : ''
  const byIdentity = new Map<
    string,
    {
      rowNumber: number
      personCode: string
      name: string
      identityHash?: string
      workStartYm: string
      appointmentYm: string
      appointmentIsEffectiveYm?: boolean
      prePromotionPostAllowance?: number
      janPostAllowance?: number
      beforePostLevel?: string
      afterPostLevel?: string
      priorDecBasePostSalary?: number
      priorDecBaseGradeSalary?: number
      priorDecFromAnnualPromo?: boolean
      isProbationRegularization?: boolean
      amounts: Record<string, number>
    }
  >()

  let seq = 1
  for (const batchId of batchIds) {
    const cleanId = String(batchId ?? '').trim()
    if (!cleanId) continue
    // 保留上年十二月补充来源，不能把未来年度的调资带入当年。
    const { summary, roster } = extractArchiveBatchForPayroll(db, unitId, unitKey, cleanId, options)
    summaries.push(summary)
    warnings.push(...summary.warnings)
    for (const entry of roster.entries) {
      if (targetYear && isValidYm(entry.effectiveYm) && Number(entry.effectiveYm.slice(0,4)) > targetYear) continue
      const cleanName = entry.name.replace(/\s+/g, '')
      if (!cleanName) continue
      const key = entry.identityHash
        ? `id:${entry.identityHash}`
        : entry.personCode
          ? `code:${entry.personCode}`
          : `name:${cleanName}`
      const existing = byIdentity.get(key)
      const nextAmounts: Record<string, number> = { ...(existing?.amounts ?? {}) }
      for (const field of ['岗位工资', '薪级工资', '岗位津贴', '生活补贴'] as const) {
        const val = entry.after[field]
        if (val !== undefined && Number.isFinite(val) && val > 0) {
          nextAmounts[field] = val
        }
      }
      const nextAppt =
        isValidYm(entry.effectiveYm) &&
        (!existing?.appointmentYm || compareYm(entry.effectiveYm, existing.appointmentYm) >= 0)
          ? entry.effectiveYm
          : existing?.appointmentYm || ''
      const beforePostAllow = entry.before['岗位津贴']
      const afterPostAllow = entry.after['岗位津贴']
      const isMidYearPostChange =
        isValidYm(entry.effectiveYm) &&
        !entry.effectiveYm.endsWith('-01') &&
        entry.before['岗位工资'] !== undefined &&
        entry.after['岗位工资'] !== undefined &&
        Math.abs(entry.after['岗位工资'] - entry.before['岗位工资']) > 0.005
      const nextPrePromotionPostAllowance =
        isMidYearPostChange && beforePostAllow !== undefined && Number.isFinite(beforePostAllow) && beforePostAllow > 0
          ? beforePostAllow
          : existing?.prePromotionPostAllowance
      const nextJanPostAllowance =
        isValidYm(entry.effectiveYm) &&
        entry.effectiveYm.endsWith('-01') &&
        afterPostAllow !== undefined &&
        Number.isFinite(afterPostAllow) &&
        afterPostAllow > 0
          ? afterPostAllow
          : existing?.janPostAllowance
      const nextBeforePostLevel =
        isMidYearPostChange && entry.beforePostLevel
          ? entry.beforePostLevel
          : existing?.beforePostLevel || entry.beforePostLevel
      const nextAfterPostLevel =
        isMidYearPostChange && entry.afterPostLevel
          ? entry.afterPostLevel
          : entry.afterPostLevel || existing?.afterPostLevel

      // 提取上年度12月应执行基本工资：
      // 1) 目标年1月年度晋级花名册的变动前（before）即为最权威的上年12月应执行岗位/薪级工资；
      // 2) 目标年1月其他变动（如2026-01起薪的职称晋升）的变动前（before）也是上年12月应执行标准；
      // 3) 有效年月 <= 上年12月的花名册变动后（after）作为补充。
      let nextPriorDecPost = existing?.priorDecBasePostSalary
      let nextPriorDecGrade = existing?.priorDecBaseGradeSalary
      let nextPriorDecFromAnnual = existing?.priorDecFromAnnualPromo ?? false
      const isTargetJanEntry =
        isValidYm(entry.effectiveYm) &&
        (targetJanYm ? entry.effectiveYm === targetJanYm : entry.effectiveYm.endsWith('-01'))
      const isPriorOrEqualDecEntry =
        isValidYm(entry.effectiveYm) && Boolean(priorDecYm) && compareYm(entry.effectiveYm, priorDecYm) <= 0
      const beforePostSal = entry.before['岗位工资']
      const beforeGradeSal = entry.before['薪级工资']
      const afterPostSal = entry.after['岗位工资']
      const afterGradeSal = entry.after['薪级工资']
      if (isTargetJanEntry) {
        const isAnnual = roster.rosterType === 'annual_promotion'
        if (isAnnual || !nextPriorDecFromAnnual) {
          if (beforePostSal !== undefined && Number.isFinite(beforePostSal) && beforePostSal > 0) {
            nextPriorDecPost = beforePostSal
          }
          if (beforeGradeSal !== undefined && Number.isFinite(beforeGradeSal) && beforeGradeSal > 0) {
            nextPriorDecGrade = beforeGradeSal
          }
          if (isAnnual) nextPriorDecFromAnnual = true
        }
      } else if (isPriorOrEqualDecEntry && !nextPriorDecFromAnnual) {
        if (afterPostSal !== undefined && Number.isFinite(afterPostSal) && afterPostSal > 0) {
          nextPriorDecPost = afterPostSal
        }
        if (afterGradeSal !== undefined && Number.isFinite(afterGradeSal) && afterGradeSal > 0) {
          nextPriorDecGrade = afterGradeSal
        }
      }

      const isProbationReg =
        existing?.isProbationRegularization ||
        roster.rosterType === 'new_hire_grade' ||
        entry.beforePostLevel === '见习试用' ||
        entry.beforePostLevel === '见习期'

      byIdentity.set(key, {
        rowNumber: existing?.rowNumber ?? seq++,
        personCode: entry.personCode || existing?.personCode || '',
        name: entry.name,
        ...(entry.identityHash || existing?.identityHash
          ? { identityHash: entry.identityHash || existing?.identityHash }
          : {}),
        workStartYm: entry.workStartYm || existing?.workStartYm || '',
        appointmentYm: nextAppt,
        appointmentIsEffectiveYm: true,
        ...(nextPrePromotionPostAllowance !== undefined
          ? { prePromotionPostAllowance: nextPrePromotionPostAllowance }
          : {}),
        ...(nextJanPostAllowance !== undefined ? { janPostAllowance: nextJanPostAllowance } : {}),
        ...(nextBeforePostLevel ? { beforePostLevel: nextBeforePostLevel } : {}),
        ...(nextAfterPostLevel ? { afterPostLevel: nextAfterPostLevel } : {}),
        ...(nextPriorDecPost !== undefined ? { priorDecBasePostSalary: nextPriorDecPost } : {}),
        ...(nextPriorDecGrade !== undefined ? { priorDecBaseGradeSalary: nextPriorDecGrade } : {}),
        ...(nextPriorDecFromAnnual ? { priorDecFromAnnualPromo: true } : {}),
        ...(isProbationReg ? { isProbationRegularization: true } : {}),
        amounts: nextAmounts
      })
    }
  }

  return {
    records: Array.from(byIdentity.values()).map(({ priorDecFromAnnualPromo: _unused, ...rest }) => rest),
    summaries,
    warnings
  }
}

type ReadinessEntry = {
  revision: string
  key: string
  batches: ArchiveBatchPayrollSummary[]
  totalEntryCount: number
  totalIssueCount: number
}
let readinessByConnection = new WeakMap<Database, Map<string, ReadinessEntry>>()

/** 在手工改绑/解绑等变更后主动清除左侧菜单就绪度缓存。 */
export function invalidateArchiveBridgeReadinessCache(): void {
  readinessByConnection = new WeakMap()
}

/**
 * 查询指定年度（默认当年）在「工资档案」中的识别就绪度与标准表校准汇总，
 * 用于驱动左侧菜单圆点（绿点 / 橙点 / 无点）与进入页面后的自动挂载。
 */
export function getArchivePayrollYearReadiness(
  db: Database,
  unitId: string,
  unitKey: string,
  targetYear: number = new Date().getFullYear()
): ArchivePayrollYearReadiness {
  const watcher = getArchiveWatcherStatus()
  const key = JSON.stringify([unitId, unitKey, targetYear])
  const sigKey = archiveDataVersion(db)
  const cache = readinessByConnection.get(db) ?? new Map<string, ReadinessEntry>()
  const readinessCache = db.inTransaction ? undefined : cache.get(key)
  if (readinessCache && readinessCache.key === sigKey) {
    return {
      year: targetYear,
      watcherProcessingCount: watcher.processingCount,
      watcherQueueLength: watcher.queueLength,
      revision: readinessCache.revision,
      batches: readinessCache.batches,
      totalEntryCount: readinessCache.totalEntryCount,
      totalIssueCount: readinessCache.totalIssueCount
    }
  }

  const batches = listArchiveBatches(db, unitId).filter(
    (b) => (b.payrollYears ?? b.businessYears ?? [b.archiveYear]).includes(targetYear) && b.recognizedPageCount > 0 && b.publishStatus !== 'recalled'
  )
  const summaries: ArchiveBatchPayrollSummary[] = []
  for (const b of batches) {
    const { summary } = extractArchiveBatchForPayroll(db, unitId, unitKey, b.batchId, {filterYear:targetYear})
    if (summary.entryCount > 0 || summary.issueCount > 0) {
      summaries.push(summary)
    }
  }
  const totalEntryCount = summaries.reduce((acc, s) => acc + s.entryCount, 0)
  const totalIssueCount = summaries.reduce((acc, s) => acc + s.issueCount, 0)
  const revision = randomUUID()
  if (!db.inTransaction && sigKey === archiveDataVersion(db)) {
    if (!cache.has(key) && cache.size >= 4) cache.clear()
    cache.set(key, { revision, key: sigKey, batches: summaries, totalEntryCount, totalIssueCount })
    readinessByConnection.set(db, cache)
  }
  return {
    year: targetYear,
    revision,
    watcherProcessingCount: watcher.processingCount,
    watcherQueueLength: watcher.queueLength,
    batches: summaries,
    totalEntryCount,
    totalIssueCount
  }
}
