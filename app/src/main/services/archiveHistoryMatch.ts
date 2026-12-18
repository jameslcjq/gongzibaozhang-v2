import { createHash } from 'node:crypto'
import type { Database } from 'better-sqlite3'
import {
  resolveHistorySalaryCategoryLabel,
  SCHOOL_HIRE_HISTORY_BATCH_PREFIX
} from '../../shared/historySalary'
import type {
  ArchiveHistoryMatchBasis,
  ArchiveHistorySalaryMatchItem,
  ArchivePersonHistoryMatchReport,
  ArchiveRebuildMatchIndexResult,
  ArchiveSalaryPersonLookupInput,
  ArchiveSalaryPersonLookupMatch,
  ArchiveSalaryPersonLookupResult
} from '../../shared/archiveTypes'
import { getArchivePersonTimeline } from './archiveService'

function normalizeIdCardHash(idCard: string): string | null {
  const clean = String(idCard ?? '').replace(/\s+/g, '').toUpperCase()
  if (!clean) return null
  return createHash('sha256').update(clean).digest('hex')
}

function parseJsonObject(raw: string | null | undefined): Record<string, unknown> {
  if (!raw) return {}
  try {
    const parsed = JSON.parse(raw)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
  } catch {
    // ignore
  }
  return {}
}

function readCentsFromValues(
  values: Record<string, unknown>,
  rawValues: Record<string, unknown>,
  keys: readonly string[]
): number | null {
  for (const source of [values, rawValues]) {
    for (const key of keys) {
      if (!(key in source)) continue
      const val = source[key]
      if (val === null || val === undefined || String(val).trim() === '') continue
      const num = Number(String(val).replace(/,/g, '').trim())
      if (Number.isFinite(num)) return Math.round(num * 100)
    }
  }
  return null
}

function hasHistorySalaryTables(db: Database): boolean {
  const row = db
    .prepare<[], { n: number }>(
      `SELECT COUNT(*) AS n FROM sqlite_master
       WHERE type = 'table' AND name IN ('history_salary_periods', 'history_salary_records')`
    )
    .get()
  return Number(row?.n ?? 0) === 2
}

type HistoryRow = {
  year: number
  month: number
  snapshot_source: string
  sealed: number
  salary_category: string
  batch_id: string
  batch_name: string
  name: string
  id_card: string
  values_json: string
  raw_json: string
}

type EventRow = {
  event_id: string
  event_kind: string
  benefit_month: number | null
  pay_month: number | null
  amount_cents: number | null
}

type PositionRow = {
  historical_name: string
  first_month: number
  last_month: number | null
}

/**
 * 严格只读联查指定档案人员的历史工资记录，并与该人员已登记的档案事件对照。
 * - 不修改 history_salary_periods / history_salary_records 或任何三张工资表；
 * - 优先使用已人工确认的 archive_identities(identity_hash) 精确匹配；
 * - 缺身份哈希时仅按历史姓名+任职区间返回候选（标注 name_position_candidate，绝不自动写入绑定）；
 * - includeAmounts = false 时剥离所有金额字段，确保无 payroll.view 权限的角色看不到工资明细。
 */
export function queryArchivePersonHistoryMatch(
  db: Database,
  unitId: string,
  personId: string,
  options: { includeAmounts: boolean; unitKeyFilter?: string }
): ArchivePersonHistoryMatchReport {
  const person = db
    .prepare<[string, string], { person_id: string; archive_no: string }>(
      'SELECT person_id, archive_no FROM archive_people WHERE unit_id = ? AND person_id = ?'
    )
    .get(unitId, personId)
  if (!person) throw new Error(`未找到人员档案：${personId}`)

  const positions = db
    .prepare<[string, string], PositionRow>(
      `SELECT historical_name, first_month, last_month
       FROM archive_positions WHERE unit_id = ? AND person_id = ? ORDER BY first_month DESC`
    )
    .all(unitId, personId)

  const latestName = positions[0]?.historical_name ?? ''

  const identityHashes = new Set(
    db
      .prepare<[string, string], { identity_hash: string }>(
        `SELECT identity_hash FROM archive_identities
         WHERE unit_id = ? AND person_id = ? AND revoked_at IS NULL`
      )
      .all(unitId, personId)
      .map((r) => r.identity_hash)
  )

  const events = db
    .prepare<[string, string], EventRow>(
      `SELECT event_id, event_kind, benefit_month, pay_month, amount_cents
       FROM archive_events
       WHERE unit_id = ? AND person_id = ? AND revoked_at IS NULL
       ORDER BY coalesce(pay_month, benefit_month, 999999) DESC`
    )
    .all(unitId, personId)

  if (!hasHistorySalaryTables(db)) {
    return {
      personId,
      archiveNo: person.archive_no,
      latestName,
      amountsVisible: options.includeAmounts,
      hasConfirmedIdentityHash: identityHashes.size > 0,
      items: [],
      unmatchedEventIds: events
        .filter((e) => e.event_kind === 'salary_approval' || e.event_kind === 'adjustment')
        .map((e) => e.event_id)
    }
  }

  const unitRow = db
    .prepare<[string], { unit_key: string }>('SELECT unit_key FROM archive_units WHERE unit_id = ?')
    .get(unitId)
  const targetUnitKey = String(options.unitKeyFilter ?? unitRow?.unit_key ?? '').trim()

  const historyRows = (
    targetUnitKey
      ? db
          .prepare<[string, string, string], HistoryRow>(
            `SELECT p.year, p.month, coalesce(p.snapshot_source, 'integrated') AS snapshot_source,
                    coalesce(p.sealed, 0) AS sealed, r.salary_category, r.batch_id, r.batch_name,
                    r.name, r.id_card, r.values_json, r.raw_json
             FROM history_salary_records r
             JOIN history_salary_periods p ON p.id = r.period_id
             WHERE (p.unit_key = ? OR p.unit_code = ? OR p.unit_name = ?)
             ORDER BY p.year DESC, p.month DESC, r.id ASC`
          )
          .all(targetUnitKey, targetUnitKey, targetUnitKey)
      : db
          .prepare<[], HistoryRow>(
            `SELECT p.year, p.month, coalesce(p.snapshot_source, 'integrated') AS snapshot_source,
                    coalesce(p.sealed, 0) AS sealed, r.salary_category, r.batch_id, r.batch_name,
                    r.name, r.id_card, r.values_json, r.raw_json
             FROM history_salary_records r
             JOIN history_salary_periods p ON p.id = r.period_id
             ORDER BY p.year DESC, p.month DESC, r.id ASC`
          )
          .all()
  ).filter((row) => !String(row.batch_id ?? '').startsWith(SCHOOL_HIRE_HISTORY_BATCH_PREFIX))

  const matchedEventIds = new Set<string>()
  const items: ArchiveHistorySalaryMatchItem[] = []

  for (const row of historyRows) {
    const period = row.year * 100 + row.month
    let matchBasis: ArchiveHistoryMatchBasis | null = null

    if (identityHashes.size > 0) {
      const hash = normalizeIdCardHash(row.id_card)
      if (hash && identityHashes.has(hash)) {
        matchBasis = 'identity_hash'
      }
    } else {
      const cleanName = String(row.name ?? '').trim()
      if (
        cleanName &&
        positions.some(
          (pos) =>
            pos.historical_name === cleanName &&
            period >= pos.first_month &&
            (pos.last_month === null || period <= pos.last_month)
        )
      ) {
        matchBasis = 'name_position_candidate'
      }
    }

    if (!matchBasis) continue

    const values = parseJsonObject(row.values_json)
    const rawValues = parseJsonObject(row.raw_json)
    const category = resolveHistorySalaryCategoryLabel(row.salary_category, rawValues) || row.salary_category || '在职'

    const postSalaryCents = readCentsFromValues(values, rawValues, ['岗位工资', '职务工资'])
    const gradeSalaryCents = readCentsFromValues(values, rawValues, ['薪级工资', '级别工资'])
    const postAllowanceCents = readCentsFromValues(values, rawValues, ['岗位津贴', '义教津贴', '义教津贴1', '基础性绩效'])
    const livingSubsidyCents = readCentsFromValues(values, rawValues, ['生活补贴', '义教补贴', '义教津贴2'])
    const grossPayCents = readCentsFromValues(values, rawValues, ['应发合计', '应发工资'])
    const netPayCents = readCentsFromValues(values, rawValues, ['实发合计', '实发工资'])

    const periodEvents = events.filter(
      (e) =>
        (e.event_kind === 'salary_approval' || e.event_kind === 'adjustment' || e.event_kind === 'appointment') &&
        (e.pay_month === period || e.benefit_month === period)
    )
    for (const e of periodEvents) matchedEventIds.add(e.event_id)

    let matchStatus: ArchiveHistorySalaryMatchItem['matchStatus'] = 'missing_archive'
    let deltaCents: number | null = null

    if (matchBasis === 'name_position_candidate') {
      matchStatus = 'pending_review'
    } else if (periodEvents.length > 0) {
      const pricedEvent = periodEvents.find((e) => e.amount_cents !== null)
      if (pricedEvent && pricedEvent.amount_cents !== null && grossPayCents !== null) {
        deltaCents = grossPayCents - pricedEvent.amount_cents
        matchStatus = deltaCents === 0 ? 'matched' : 'diff'
      } else {
        matchStatus = 'matched'
      }
    }

    items.push({
      period,
      year: row.year,
      month: row.month,
      snapshotSource: row.snapshot_source === 'local' ? 'local' : 'integrated',
      sealed: Number(row.sealed) === 1,
      category,
      batchId: row.batch_id || '',
      batchName: row.batch_name || '',
      matchBasis,
      postSalaryCents: options.includeAmounts ? postSalaryCents : null,
      gradeSalaryCents: options.includeAmounts ? gradeSalaryCents : null,
      postAllowanceCents: options.includeAmounts ? postAllowanceCents : null,
      livingSubsidyCents: options.includeAmounts ? livingSubsidyCents : null,
      grossPayCents: options.includeAmounts ? grossPayCents : null,
      netPayCents: options.includeAmounts ? netPayCents : null,
      relatedEventIds: periodEvents.map((e) => e.event_id),
      matchStatus,
      deltaCents: options.includeAmounts ? deltaCents : null
    })
  }

  const unmatchedEventIds = events
    .filter(
      (e) =>
        (e.event_kind === 'salary_approval' || e.event_kind === 'adjustment') &&
        (e.pay_month !== null || e.benefit_month !== null) &&
        !matchedEventIds.has(e.event_id)
    )
    .map((e) => e.event_id)

  return {
    personId,
    archiveNo: person.archive_no,
    latestName,
    amountsVisible: options.includeAmounts,
    hasConfirmedIdentityHash: identityHashes.size > 0,
    items,
    unmatchedEventIds
  }
}

/**
 * 全量重建指定单位的派生索引 archive_match_index（derived 表）。
 * 只读 history_salary_* 与 archive_* 源表，仅重写 archive_match_index。
 */
export function rebuildArchiveMatchIndex(
  db: Database,
  unitId: string,
  unitKeyFilter?: string
): ArchiveRebuildMatchIndexResult {
  const people = db
    .prepare<[string], { person_id: string }>('SELECT person_id FROM archive_people WHERE unit_id = ?')
    .all(unitId)

  let indexedRows = 0
  let matchedCount = 0
  let diffCount = 0
  let missingPayrollCount = 0
  let missingArchiveCount = 0
  let pendingReviewCount = 0

  db.transaction(() => {
    db.prepare('DELETE FROM archive_match_index WHERE unit_id = ?').run(unitId)

    const upsert = db.prepare(
      `INSERT INTO archive_match_index(
         unit_id, period, person_id, category, batch_code, event_id,
         history_source, match_status, diff_summary_json, rebuilt_at
       ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
       ON CONFLICT(unit_id, period, person_id, category, batch_code) DO UPDATE SET
         event_id = excluded.event_id,
         history_source = excluded.history_source,
         match_status = excluded.match_status,
         diff_summary_json = excluded.diff_summary_json,
         rebuilt_at = CURRENT_TIMESTAMP`
    )

    for (const p of people) {
      const report = queryArchivePersonHistoryMatch(db, unitId, p.person_id, {
        includeAmounts: true,
        unitKeyFilter
      })

      for (const item of report.items) {
        upsert.run(
          unitId,
          item.period,
          p.person_id,
          item.category || '在职',
          item.batchId || '001',
          item.relatedEventIds[0] ?? null,
          item.snapshotSource,
          item.matchStatus,
          JSON.stringify({
            matchBasis: item.matchBasis,
            sealed: item.sealed,
            deltaCents: item.deltaCents,
            relatedEventCount: item.relatedEventIds.length
          })
        )
        indexedRows += 1
        if (item.matchStatus === 'matched') matchedCount += 1
        else if (item.matchStatus === 'diff') diffCount += 1
        else if (item.matchStatus === 'missing_archive') missingArchiveCount += 1
        else if (item.matchStatus === 'pending_review') pendingReviewCount += 1
      }

      if (report.unmatchedEventIds.length > 0) {
        const eventStmt = db.prepare<[string, string], { event_id: string; pay_month: number | null; benefit_month: number | null }>(
          'SELECT event_id, pay_month, benefit_month FROM archive_events WHERE unit_id = ? AND event_id = ?'
        )
        for (const eventId of report.unmatchedEventIds) {
          const ev = eventStmt.get(unitId, eventId)
          const period = ev?.pay_month ?? ev?.benefit_month
          if (!period) continue
          upsert.run(
            unitId,
            period,
            p.person_id,
            '审批待对照',
            `evt:${eventId.slice(0, 12)}`,
            eventId,
            'unknown',
            'missing_payroll',
            JSON.stringify({ reason: '未在历史工资中找到对应期间记录' })
          )
          indexedRows += 1
          missingPayrollCount += 1
        }
      }
    }
  })()

  return {
    unitId,
    rebuiltPeopleCount: people.length,
    indexedRows,
    matchedCount,
    diffCount,
    missingPayrollCount,
    missingArchiveCount,
    pendingReviewCount
  }
}

/**
 * 反向只读联查：从历史工资/当月工资页面选中某人，反查其在本机工资档案中的审批事件与绑定页。
 * - 优先按证件号 SHA-256 精确匹配已确认的 archive_identities；
 * - 缺确认哈希时按历史姓名（结合查询期间）返回候选，显式标注 name_position_candidate，不自动写库。
 */
export function lookupArchiveForSalaryPerson(
  db: Database,
  unitId: string,
  input: ArchiveSalaryPersonLookupInput
): ArchiveSalaryPersonLookupResult {
  const idHash = normalizeIdCardHash(input.idCard ?? '')
  const cleanName = String(input.name ?? '').trim()
  const period =
    Number.isInteger(input.period) && (input.period as number) >= 190001
      ? (input.period as number)
      : undefined

  const hits: Array<{ personId: string; matchBasis: ArchiveHistoryMatchBasis }> = []

  if (idHash) {
    const confirmed = db
      .prepare<[string, string], { person_id: string }>(
        `SELECT DISTINCT person_id FROM archive_identities
         WHERE unit_id = ? AND identity_hash = ? AND revoked_at IS NULL`
      )
      .all(unitId, idHash)
    for (const row of confirmed) {
      hits.push({ personId: row.person_id, matchBasis: 'identity_hash' })
    }
  }

  if (hits.length === 0 && cleanName) {
    const candidates = db
      .prepare<[string, string], { person_id: string; first_month: number; last_month: number | null }>(
        `SELECT person_id, first_month, last_month FROM archive_positions
         WHERE unit_id = ? AND historical_name = ?`
      )
      .all(unitId, cleanName)
    const seen = new Set<string>()
    for (const pos of candidates) {
      if (period !== undefined && (period < pos.first_month || (pos.last_month !== null && period > pos.last_month))) {
        continue
      }
      if (seen.has(pos.person_id)) continue
      seen.add(pos.person_id)
      hits.push({ personId: pos.person_id, matchBasis: 'name_position_candidate' })
    }
  }

  const matches: ArchiveSalaryPersonLookupMatch[] = hits.map(({ personId, matchBasis }) => {
    const timeline = getArchivePersonTimeline(db, unitId, personId)
    const periodEventIds =
      period === undefined
        ? []
        : timeline.events
            .filter((e) => !e.revokedAt && (e.payMonth === period || e.benefitMonth === period))
            .map((e) => e.eventId)
    return { matchBasis, timeline, periodEventIds }
  })

  return {
    matched: matches.length > 0,
    matches
  }
}
