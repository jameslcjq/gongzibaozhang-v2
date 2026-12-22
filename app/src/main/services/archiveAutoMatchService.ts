import { cleanArchiveName, cleanArchiveNumber } from '../../shared/archiveName'
import { createHash, randomUUID } from 'node:crypto'
import type { Database } from 'better-sqlite3'
import type {
  ArchiveAutoMatchSummary,
  ArchivePageDetail,
  ArchiveRowDetail,
  ArchiveRowMatchStatus,
  ArchiveRowStructuredSummary,
  ArchiveTeacherCandidate
} from '../../shared/archiveTypes'
import {
  assertCurrentArchiveRow,
  confirmArchiveBinding,
  getArchiveBatchMetadata,
  getArchivePageDetail,
  revokeArchiveBinding,
  saveArchiveReviewRevision
} from './archiveService'
import { alignRowCellsToHeadings, calibrateArchiveSalaryRow } from '../../shared/officialSalaryStandards'
import { loadOcrNameCorrectionMap, recordOcrNameCorrection } from './archiveNameCorrectionStore'

export type ArchiveRowDecision = {
  localOnly?: boolean
  dismissedSuspectedVoid?: boolean
  manualTeacherKey?: string
  updatedBy?: string
  updatedAt?: string
}

type RowDecisionMap = Record<string, ArchiveRowDecision>

function tableExists(db: Database, name: string): boolean {
  const row = db
    .prepare<[string], { name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(name)
  return Boolean(row?.name)
}

function hashIdentityNumber(raw: string): string | null {
  const normalized = String(raw ?? '').replace(/\s+/g, '').toUpperCase()
  if (normalized.length < 6) return null
  return createHash('sha256').update(normalized).digest('hex')
}

function maskIdentityNumber(raw: string): string {
  const normalized = String(raw ?? '').replace(/\s+/g, '').toUpperCase()
  if (normalized.length >= 10) {
    return `${normalized.slice(0, 3)}***********${normalized.slice(-4)}`
  }
  if (normalized.length >= 4) {
    return `****${normalized.slice(-4)}`
  }
  return ''
}

function identityLast4(raw: string): string {
  const normalized = String(raw ?? '').replace(/\s+/g, '').toUpperCase()
  return normalized.length >= 4 ? normalized.slice(-4) : normalized
}

export function normalizeWorkStartMonth(raw: unknown): string {
  const text = String(raw ?? '').trim()
  if (!text) return ''
  const match = text.match(/((?:19|20)\d{2})\s*[-./年]?\s*(\d{1,2})/)
  if (!match) return ''
  const year = Number(match[1])
  const month = Number(match[2])
  if (year < 1950 || year > 2099 || month < 1 || month > 12) return ''
  return `${year}-${String(month).padStart(2, '0')}`
}

export function normalizeTeacherName(raw: unknown): string {
  return cleanArchiveName(String(raw ?? ''))
    .replace(/[\s\u3000•.]/g, '')
    .trim()
}

function isSummaryRowText(text: string): boolean {
  const clean = normalizeTeacherName(text)
  return /^(小计|合计|总计|本页小计|页小计|本页合计|人数合计|金额合计|累计)/.test(clean)
}

const NON_PERSON_NAME_WORDS = new Set([
  '本科',
  '大学本科',
  '大专',
  '大学专科',
  '硕士',
  '硕士研究生',
  '博士',
  '博士研究生',
  '研究生',
  '中专',
  '中师',
  '高中',
  '职高',
  '技校',
  '初中',
  '小学',
  '合计',
  '小计',
  '本页小计',
  '页小计',
  '本页合计',
  '总计',
  '累计',
  '人数合计',
  '金额合计',
  '男',
  '女',
  '在编',
  '编外',
  '专技',
  '管理',
  '工勤',
  '普通工',
  '试用期',
  '见习期',
  '见习试用',
  '初期',
  '变动前',
  '变动后',
  '岗位工资',
  '薪级工资',
  '基本工资',
  '绩效工资',
  '月增资额',
  '起薪年月',
  '起薪时间',
  '工作时间',
  '工作年限',
  '应计学龄',
  '最高学历',
  '岗位等级',
  '人员编号',
  '姓名',
  '序号'
])

function looksLikePersonNameCell(text: string): boolean {
  const clean = normalizeTeacherName(text)
  if (!clean || clean.length < 2 || clean.length > 6) return false
  if (NON_PERSON_NAME_WORDS.has(clean) || isSummaryRowText(clean)) return false
  return /^[\u4e00-\u9fa5]{2,6}$/.test(clean)
}

/** 识别 OCR 误吞的多行表头残影行（如「变动前工资 / 变动后工资 / 序号+人员编号+姓名」）。 */
function isOcrTableHeaderRow(cells: readonly string[]): boolean {
  const joined = cells.map((c) => String(c ?? '').replace(/[\s\r\n]+/g, '')).join('')
  if (!joined) return false
  if (/(变动前工资|变动后工资|动前工资|动后工资|力后工资|边后工资)/.test(joined)) {
    return true
  }
  if (/(序号|人员编号)/.test(joined) && /(姓名|工作时间|岗位等级|最高学历)/.test(joined)) {
    return true
  }
  return false
}

function isPlaceholderCell(text: string): boolean {
  const trimmed = String(text ?? '').trim()
  if (!trimmed) return true
  return /^[-—–_－=~·•.|｜]+$/.test(trimmed)
}

/** 续行序号列允许空、横线或 OCR 把双横线「--」误识为单字「一/二」。 */
function isContinuationSerialCell(text: string): boolean {
  const trimmed = String(text ?? '').trim()
  return isPlaceholderCell(trimmed) || trimmed === '一' || trimmed === '二'
}

/** 续行右侧必须具备真实的调资/岗位/薪级/年月/4位金额结构，防止把整页倒置乱码当续行。 */
function hasValidContinuationSalarySignal(cells: readonly string[]): boolean {
  for (let i = 2; i < cells.length; i += 1) {
    const val = String(cells[i] ?? '').trim()
    if (!val) continue
    if (/(专技|管理|工勤|技术工|普通工|见习|试用|本科|大专|\d{1,2}级)/.test(val)) return true
    if (/(?:19|20)\d{2}[.\-/年]\d{1,2}/.test(val)) return true
    if (/^[1-9]\d{3}(?:\.\d{1,2})?$/.test(val)) return true
  }
  return false
}

function hasSubstantiveRowContent(cells: readonly string[]): boolean {
  return cells.some((cell) => !isPlaceholderCell(cell))
}

function normalizeHeading(text: string): string {
  return String(text ?? '').replace(/[\s\r\n()（）]/g, '')
}

function findHeadingIndex(headings: readonly string[], pattern: RegExp): number {
  return headings.findIndex((h) => pattern.test(normalizeHeading(h)))
}

/** 从 OCR 识别单元格与表头中结构化提取姓名、工作时间、人员编号、合计行标记与变动摘要。 */
export function extractRowStructuredSummary(
  cells: readonly string[],
  headings: readonly string[] = []
): ArchiveRowStructuredSummary {
  const aligned = alignRowCellsToHeadings(cells, headings)
  const normHeadings = aligned.headings
  const safeCells = aligned.cells

  let nameIdx = findHeadingIndex(normHeadings, /^姓名$|姓名/)
  const genderIdx = findHeadingIndex(normHeadings, /^性别$|性别/)
  let personnelNoIdx = findHeadingIndex(normHeadings, /人员编号|个人编号|工号|档案号/)
  let workStartIdx = findHeadingIndex(normHeadings, /参加工作|工作时间|入职时间/)

  if (nameIdx < 0) {
    // 22/23 列通用占位表头（列1, 列2, ...）或无具名表头时，按前 4 列内容智能识别「序号 / 人员编号 / 姓名」
    const c0 = safeCells[0] ?? ''
    const c1 = cleanArchiveNumber(safeCells[1] ?? '')
    const c2 = safeCells[2] ?? ''
    if (
      safeCells.length >= 3 &&
      looksLikePersonNameCell(c2) &&
      (isPlaceholderCell(c0) || /^\d{1,4}$/.test(c0)) &&
      (isPlaceholderCell(c1) || /^[A-Za-z]?\d{3,6}$/.test(c1))
    ) {
      nameIdx = 2
      if (personnelNoIdx < 0 && /^[A-Za-z]?\d{3,6}$/.test(c1)) personnelNoIdx = 1
    } else if (
      safeCells.length >= 2 &&
      looksLikePersonNameCell(c1) &&
      (isPlaceholderCell(c0) || /^[A-Za-z]?\d{1,6}$/.test(c0))
    ) {
      nameIdx = 1
      if (personnelNoIdx < 0 && /^[A-Za-z]?\d{4,6}$/.test(c0)) personnelNoIdx = 0
    } else {
      for (let i = 0; i < Math.min(4, safeCells.length); i += 1) {
        if (looksLikePersonNameCell(safeCells[i])) {
          nameIdx = i
          break
        }
      }
    }
  }

  if (workStartIdx < 0 && nameIdx >= 0) {
    const scanEnd = Math.min(safeCells.length - 1, nameIdx + 3)
    for (let i = nameIdx + 1; i <= scanEnd; i += 1) {
      if (normalizeWorkStartMonth(safeCells[i])) {
        workStartIdx = i
        break
      }
    }
  }

  const rawName = nameIdx >= 0 ? (safeCells[nameIdx] ?? '').trim() : ''
  const name = isPlaceholderCell(rawName) ? '' : cleanArchiveName(rawName)
  const gender = genderIdx >= 0 ? (safeCells[genderIdx] ?? '').trim() : ''
  const rawPersonnelNo = personnelNoIdx >= 0 ? (safeCells[personnelNoIdx] ?? '').trim() : ''
  const personnelNo = isPlaceholderCell(rawPersonnelNo) ? '' : cleanArchiveNumber(rawPersonnelNo)
  const workStartMonth = workStartIdx >= 0 ? normalizeWorkStartMonth(safeCells[workStartIdx]) : ''

  const firstThree = safeCells.slice(0, 3).join('')
  const isSummaryRow =
    isSummaryRowText(name) || isSummaryRowText(firstThree) || isOcrTableHeaderRow(safeCells)

  const fields: Record<string, string> = {}
  const maxLen = Math.max(safeCells.length, normHeadings.length)
  for (let i = 0; i < maxLen; i += 1) {
    const val = safeCells[i] ?? ''
    if (!val) continue
    const key = normHeadings[i] ? normHeadings[i] : `列${i + 1}`
    fields[key] = val
  }

  // 提炼关键变动摘要供财务核对与教师自助查看
  const summaryParts: string[] = []
  const pickSummary = (label: string, regex: RegExp) => {
    const idx = findHeadingIndex(normHeadings, regex)
    if (idx >= 0 && safeCells[idx]) {
      summaryParts.push(`${label}：${safeCells[idx]}`)
    }
  }
  pickSummary('岗位', /变动后.*岗位|新岗位|聘任岗位|岗位等级/)
  pickSummary('薪级', /变动后.*薪级|新薪级|薪级/)
  pickSummary('月增资', /月增资|增资额|增加/)
  pickSummary('起薪', /起薪|执行时间|变动时间/)
  pickSummary('补发', /补发金额|补发合计|补发月/)
  if (summaryParts.length === 0) {
    const fallback = safeCells
      .map((val, idx) => (idx === nameIdx || !val ? '' : val))
      .filter(Boolean)
      .slice(0, 4)
    if (fallback.length) summaryParts.push(fallback.join(' / '))
  }

  return {
    name,
    ...(name && name !== rawName ? {nameCleaned:true} : {}),
    personnelNo,
    workStartMonth,
    gender,
    isSummaryRow,
    changeSummary: summaryParts.join(' · '),
    fields
  }
}

/** 只读聚合本机在职/退休/其他工资表与历史工资表，构建全校教师匹配索引（绝不回写任何工资表）。 */
export function buildSchoolTeacherIndex(db: Database, unitKey?: string): ArchiveTeacherCandidate[] {
  const byKey = new Map<string, ArchiveTeacherCandidate>()
  const defaultMonth = Number(`${new Date().getFullYear()}01`)

  const upsert = (input: {
    name: unknown
    idCard?: unknown
    personnelNo?: unknown
    gender?: unknown
    workStartMonth?: unknown
    category: string
    department?: unknown
    sourceLabel: string
    earliestMonth?: number
  }) => {
    const name = String(input.name ?? '').trim()
    if (!name) return
    const idCard = String(input.idCard ?? '').replace(/\s+/g, '').toUpperCase()
    const idHash = hashIdentityNumber(idCard)
    const personnelNo = String(input.personnelNo ?? '').trim()
    const gender = String(input.gender ?? '').trim()
    const workStartMonth = normalizeWorkStartMonth(input.workStartMonth)
    const department = String(input.department ?? '').trim()
    const earliestMonth =
      input.earliestMonth && input.earliestMonth >= 190001 && input.earliestMonth <= 999912
        ? input.earliestMonth
        : defaultMonth

    const key = idHash ? `id:${idHash}` : `name:${normalizeTeacherName(name)}:${personnelNo || input.category}`
    const prev = byKey.get(key)
    if (prev) {
      if (!prev.personnelNo && personnelNo) prev.personnelNo = personnelNo
      if (!prev.gender && gender) prev.gender = gender
      if (!prev.workStartMonth && workStartMonth) prev.workStartMonth = workStartMonth
      if (!prev.department && department) prev.department = department
      if (earliestMonth < prev.earliestMonth) prev.earliestMonth = earliestMonth
      return
    }

    byKey.set(key, {
      key,
      name,
      gender,
      category: input.category,
      department,
      workStartMonth,
      personnelNo,
      identityHash: idHash,
      identityMask: maskIdentityNumber(idCard),
      identityLast4: identityLast4(idCard),
      sourceLabel: input.sourceLabel,
      earliestMonth
    })
  }

  const sheetSpecs: Array<{ sheet: '在职工资' | '退休工资' | '其他工资'; category: string }> = [
    { sheet: '在职工资', category: '在职' },
    { sheet: '退休工资', category: '退休' },
    { sheet: '其他工资', category: '其他' }
  ]

  for (const { sheet, category } of sheetSpecs) {
    if (!tableExists(db, sheet)) continue
    const cols = (db.pragma(`table_info("${sheet}")`) as Array<{ name: string }>).map((c) => c.name)
    const nameCol = cols.find((c) => c === '姓名' || c === '姓名*')
    if (!nameCol) continue
    const idCol = cols.find((c) => c === '证件号码*' || c === '证件号码' || c === '身份证号码' || c === '身份证号')
    const noCol = cols.find((c) => c === '人员编号' || c === '个人编号' || c === '工号')
    const genderCol = cols.find((c) => c === '性别')
    const workCol = cols.find((c) => c === '参加工作时间' || c === '工作时间')
    const deptCol = cols.find((c) => c === '部门名称' || c === '部门' || c === '工资类别名称' || c === '单位名称')

    const sql = `SELECT
      "${nameCol}" AS name_val,
      ${idCol ? `"${idCol}"` : "''"} AS id_val,
      ${noCol ? `"${noCol}"` : "''"} AS no_val,
      ${genderCol ? `"${genderCol}"` : "''"} AS gender_val,
      ${workCol ? `"${workCol}"` : "''"} AS work_val,
      ${deptCol ? `"${deptCol}"` : "''"} AS dept_val
      FROM "${sheet}"`

    const rows = db.prepare(sql).all() as Array<{
      name_val: unknown
      id_val: unknown
      no_val: unknown
      gender_val: unknown
      work_val: unknown
      dept_val: unknown
    }>
    for (const row of rows) {
      upsert({
        name: row.name_val,
        idCard: row.id_val,
        personnelNo: row.no_val,
        gender: row.gender_val,
        workStartMonth: row.work_val,
        category,
        department: row.dept_val,
        sourceLabel: sheet
      })
    }
  }

  if (tableExists(db, 'history_salary_periods') && tableExists(db, 'history_salary_records')) {
    const cleanKey = String(unitKey ?? '').trim()
    const rows = (
      cleanKey
        ? db
            .prepare<
              [string, string, string],
              {
                name: string
                id_card: string
                salary_category: string
                min_period: number
                latest_values: string | null
              }
            >(
              `SELECT r.name, r.id_card, MAX(r.salary_category) AS salary_category,
                      MIN(p.year * 100 + p.month) AS min_period,
                      MAX(r.values_json) AS latest_values
               FROM history_salary_records r
               JOIN history_salary_periods p ON p.id = r.period_id
               WHERE (p.unit_key = ? OR p.unit_code = ? OR p.unit_name = ?)
                 AND r.batch_id NOT LIKE 'schoolhire-close:%'
               GROUP BY r.name, r.id_card`
            )
            .all(cleanKey, cleanKey, cleanKey)
        : db
            .prepare<
              [],
              {
                name: string
                id_card: string
                salary_category: string
                min_period: number
                latest_values: string | null
              }
            >(
              `SELECT r.name, r.id_card, MAX(r.salary_category) AS salary_category,
                      MIN(p.year * 100 + p.month) AS min_period,
                      MAX(r.values_json) AS latest_values
               FROM history_salary_records r
               JOIN history_salary_periods p ON p.id = r.period_id
               WHERE r.batch_id NOT LIKE 'schoolhire-close:%'
               GROUP BY r.name, r.id_card`
            )
            .all()
    )
    for (const row of rows) {
      let parsed: Record<string, unknown> = {}
      if (row.latest_values) {
        try {
          parsed = JSON.parse(row.latest_values) as Record<string, unknown>
        } catch {
          parsed = {}
        }
      }
      upsert({
        name: row.name,
        idCard: row.id_card,
        personnelNo: parsed['人员编号'] ?? parsed['个人编号'] ?? parsed['工号'] ?? '',
        gender: parsed['性别'] ?? '',
        workStartMonth: parsed['参加工作时间'] ?? parsed['工作时间'] ?? '',
        category: row.salary_category || '历史人员',
        department: parsed['部门名称'] ?? parsed['部门'] ?? parsed['工资类别名称'] ?? '',
        sourceLabel: '历史工资',
        earliestMonth: Number(row.min_period)
      })
    }
  }

  return [...byKey.values()].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
}

function decisionTargetRef(pageId: string): string {
  return `row-decisions:${pageId}`
}

export function loadPageRowDecisions(db: Database, unitId: string, pageId: string): RowDecisionMap {
  const row = db
    .prepare<[string, string], { payload_json: string }>(
      `SELECT payload_json FROM archive_jobs
       WHERE unit_id = ? AND job_kind = 'hub_sync' AND target_ref = ?
       ORDER BY rowid DESC LIMIT 1`
    )
    .get(unitId, decisionTargetRef(pageId))
  if (!row?.payload_json) return {}
  try {
    const parsed = JSON.parse(row.payload_json) as Record<string, unknown>
    const map = parsed.decisions
    if (map && typeof map === 'object' && !Array.isArray(map)) {
      return map as RowDecisionMap
    }
  } catch {
    // ignore malformed
  }
  return {}
}

export function savePageRowDecision(
  db: Database,
  unitId: string,
  pageId: string,
  rowId: string,
  patch: Partial<ArchiveRowDecision>,
  actor: string
): RowDecisionMap {
  const cleanActor = String(actor ?? '').trim() || 'system'
  assertCurrentArchiveRow(db, unitId, { pageId, rowId })
  const existing = loadPageRowDecisions(db, unitId, pageId)
  const next: RowDecisionMap = {
    ...existing,
    [rowId]: {
      ...(existing[rowId] ?? {}),
      ...patch,
      updatedBy: cleanActor,
      updatedAt: new Date().toISOString()
    }
  }
  const targetRef = decisionTargetRef(pageId)
  const existingJob = db
    .prepare<[string, string], { job_id: string }>(
      `SELECT job_id FROM archive_jobs
       WHERE unit_id = ? AND job_kind = 'hub_sync' AND target_ref = ?
       ORDER BY rowid DESC LIMIT 1`
    )
    .get(unitId, targetRef)
  const payload = JSON.stringify({ kind: 'row-decisions', pageId, decisions: next })
  if (existingJob) {
    db.prepare(
      `UPDATE archive_jobs SET payload_json = ?, status = 'succeeded', updated_at = CURRENT_TIMESTAMP
       WHERE unit_id = ? AND job_id = ?`
    ).run(payload, unitId, existingJob.job_id)
  } else {
    db.prepare(
      `INSERT INTO archive_jobs(unit_id, job_id, job_kind, status, target_ref, engine_version, payload_json, attempts, created_by)
       VALUES(?, ?, 'hub_sync', 'succeeded', ?, 'workflow-v1', ?, 1, ?)`
    ).run(unitId, randomUUID(), targetRef, payload, cleanActor)
  }
  return next
}

/** 后台静默维护 archive_people / archive_positions / archive_identities，用户无需手工建档。 */
export function ensureSilentArchivePersonForTeacher(
  db: Database,
  unitId: string,
  teacher: ArchiveTeacherCandidate,
  actor: string
): string {
  const cleanActor = String(actor ?? '').trim() || 'auto-match'
  if (teacher.identityHash) {
    const byIdentity = db
      .prepare<[string, string], { person_id: string }>(
        `SELECT person_id FROM archive_identities
         WHERE unit_id = ? AND source = 'payroll_id_card' AND identity_hash = ? AND revoked_at IS NULL
         LIMIT 1`
      )
      .get(unitId, teacher.identityHash)
    if (byIdentity?.person_id) return byIdentity.person_id
  }

  const baseArchiveNo =
    teacher.personnelNo ||
    (teacher.identityHash ? `AUTO-${teacher.identityHash.slice(0, 8).toUpperCase()}` : `AUTO-${randomUUID().slice(0, 8).toUpperCase()}`)

  const byArchiveNo = db
    .prepare<[string, string], { person_id: string }>(
      'SELECT person_id FROM archive_people WHERE unit_id = ? AND archive_no = ? LIMIT 1'
    )
    .get(unitId, baseArchiveNo)
  if (byArchiveNo?.person_id) {
    if (teacher.identityHash) {
      const hasId = db
        .prepare<[string, string], { identity_id: string }>(
          `SELECT identity_id FROM archive_identities
           WHERE unit_id = ? AND source = 'payroll_id_card' AND identity_hash = ? AND revoked_at IS NULL`
        )
        .get(unitId, teacher.identityHash)
      if (!hasId) {
        db.prepare(
          `INSERT INTO archive_identities(unit_id, identity_id, person_id, source, identity_hash, identity_mask, valid_from, confirmed_by)
           VALUES(?, ?, ?, 'payroll_id_card', ?, ?, ?, ?)`
        ).run(
          unitId,
          randomUUID(),
          byArchiveNo.person_id,
          teacher.identityHash,
          teacher.identityMask,
          teacher.earliestMonth,
          cleanActor
        )
      }
    }
    return byArchiveNo.person_id
  }

  let archiveNo = baseArchiveNo
  let suffix = 2
  while (
    db
      .prepare<[string, string], { person_id: string }>(
        'SELECT person_id FROM archive_people WHERE unit_id = ? AND archive_no = ? LIMIT 1'
      )
      .get(unitId, archiveNo)
  ) {
    archiveNo = `${baseArchiveNo}-${suffix}`
    suffix += 1
  }

  const personId = randomUUID()
  const positionId = randomUUID()
  const firstMonth =
    teacher.earliestMonth >= 190001 && teacher.earliestMonth <= 999912
      ? teacher.earliestMonth
      : Number(`${new Date().getFullYear()}01`)

  db.transaction(() => {
    db.prepare('INSERT INTO archive_people(unit_id, person_id, archive_no, person_uid) VALUES(?, ?, ?, NULL)').run(
      unitId,
      personId,
      archiveNo
    )
    db.prepare(
      `INSERT INTO archive_positions(unit_id, position_id, person_id, historical_name, personnel_no, first_month, last_month)
       VALUES(?, ?, ?, ?, ?, ?, NULL)`
    ).run(unitId, positionId, personId, teacher.name, teacher.personnelNo || archiveNo, firstMonth)

    if (teacher.identityHash && /^[0-9a-f]{64}$/.test(teacher.identityHash)) {
      db.prepare(
        `INSERT INTO archive_identities(unit_id, identity_id, person_id, source, identity_hash, identity_mask, valid_from, confirmed_by)
         VALUES(?, ?, ?, 'payroll_id_card', ?, ?, ?, ?)`
      ).run(unitId, randomUUID(), personId, teacher.identityHash, teacher.identityMask, firstMonth, cleanActor)
    }

    db.prepare(
      `INSERT INTO archive_activity(unit_id, activity_id, action, actor, target_type, target_id, basis_ref, detail_json)
       VALUES(?, ?, 'auto_ensure_person', ?, 'person', ?, ?, ?)`
    ).run(
      unitId,
      randomUUID(),
      cleanActor,
      personId,
      archiveNo,
      JSON.stringify({ name: teacher.name, category: teacher.category, hasIdentityHash: Boolean(teacher.identityHash) })
    )
  })()

  return personId
}

function findTeacherCandidatesForRow(
  structured: ArchiveRowStructuredSummary,
  indexByName: Map<string, ArchiveTeacherCandidate[]>
): {
  unique: ArchiveTeacherCandidate | null
  candidates: ArchiveTeacherCandidate[]
  disambiguatedBy: string
} {
  const normName = normalizeTeacherName(structured.name)
  if (!normName) return { unique: null, candidates: [], disambiguatedBy: '' }
  const hits = indexByName.get(normName) ?? []
  if (hits.length === 0) return { unique: null, candidates: [], disambiguatedBy: '' }
  if (structured.nameCleaned && hits.length === 1 && structured.personnelNo && hits[0].personnelNo &&
      !hits[0].personnelNo.startsWith('AUTO-') && hits[0].personnelNo !== structured.personnelNo) {
    return { unique: null, candidates: hits, disambiguatedBy: '人员编号冲突，待确认' }
  }
  if (hits.length === 1) return { unique: hits[0], candidates: hits, disambiguatedBy: '唯一姓名命中' }

  // 重名二次消歧：优先按人员编号精确命中，其次按参加工作时间(YYYY-MM)精确命中
  if (structured.personnelNo) {
    const byNo = hits.filter((t) => t.personnelNo && t.personnelNo === structured.personnelNo)
    if (byNo.length === 1) {
      return { unique: byNo[0], candidates: hits, disambiguatedBy: '重名已按人员编号自动消歧' }
    }
  }
  if (structured.workStartMonth) {
    const byWork = hits.filter((t) => t.workStartMonth && t.workStartMonth === structured.workStartMonth)
    if (byWork.length === 1) {
      return { unique: byWork[0], candidates: hits, disambiguatedBy: '重名已按参加工作时间自动消歧' }
    }
  }

  // 仍存在 >= 2 名同名教师：严禁自动绑定，交给人工强提醒点选
  return { unique: null, candidates: hits, disambiguatedBy: '' }
}

function buildNameLookup(teachers: readonly ArchiveTeacherCandidate[]): Map<string, ArchiveTeacherCandidate[]> {
  const map = new Map<string, ArchiveTeacherCandidate[]>()
  for (const teacher of teachers) {
    const key = normalizeTeacherName(teacher.name)
    if (!key) continue
    const list = map.get(key) ?? []
    list.push(teacher)
    map.set(key, list)
  }
  return map
}

/**
 * A synchronous query may enrich several pages against the same local teacher
 * snapshot. Reuse both the SQL-built candidates and the name lookup only inside
 * that query; callers must not keep this across mutations or unit changes.
 */
export function buildSchoolTeacherReadContext(db: Database, unitKey?: string) {
  const teachers = buildSchoolTeacherIndex(db, unitKey)
  return { teachers, byName: buildNameLookup(teachers) }
}

function resolveTeacherForBoundPerson(
  db: Database,
  unitId: string,
  personId: string,
  teachers: readonly ArchiveTeacherCandidate[]
): ArchiveTeacherCandidate | null {
  const identity = db
    .prepare<[string, string], { identity_hash: string; identity_mask: string }>(
      `SELECT identity_hash, identity_mask FROM archive_identities
       WHERE unit_id = ? AND person_id = ? AND revoked_at IS NULL
       ORDER BY confirmed_at DESC LIMIT 1`
    )
    .get(unitId, personId)
  if (identity?.identity_hash) {
    const hit = teachers.find((t) => t.identityHash === identity.identity_hash)
    if (hit) return hit
  }
  const pos = db
    .prepare<[string, string], { historical_name: string; personnel_no: string; first_month: number }>(
      `SELECT historical_name, personnel_no, first_month FROM archive_positions
       WHERE unit_id = ? AND person_id = ?
       ORDER BY first_month DESC LIMIT 1`
    )
    .get(unitId, personId)
  if (!pos) return null
  const byName = teachers.filter((t) => normalizeTeacherName(t.name) === normalizeTeacherName(pos.historical_name))
  if (byName.length === 1) return byName[0]
  return {
    key: identity?.identity_hash ? `id:${identity.identity_hash}` : `person:${personId}`,
    name: pos.historical_name,
    gender: '',
    category: '档案人员',
    department: '',
    workStartMonth: '',
    personnelNo: pos.personnel_no,
    identityHash: identity?.identity_hash ?? null,
    identityMask: identity?.identity_mask ?? '',
    identityLast4: identity?.identity_mask ? identity.identity_mask.slice(-4) : '',
    sourceLabel: '本地档案',
    earliestMonth: pos.first_month
  }
}

type CarryOverIdentity = {
  name: string
  personnelNo: string
  workStartMonth: string
  boundPersonId: string | null
  source: 'prev_row' | 'prev_page'
  sourcePageNo: number
}

/**
 * 向上查找同批次紧邻上一页的最后一条有效人员记录（供本页第一行缺姓名时的跨页续行沿用）。
 * 若上一页尚未识别则停止向上跨越，防止跳页错配。
 */
function resolvePreviousPageCarryOver(
  db: Database,
  unitId: string,
  batchId: string,
  currentPageNo: number
): CarryOverIdentity | null {
  const prevPages = db
    .prepare<[string, string, number], { page_id: string; page_no: number }>(
      `SELECT page_id, page_no FROM archive_pages
       WHERE unit_id = ? AND batch_id = ? AND page_no < ?
       ORDER BY page_no DESC
       LIMIT 3`
    )
    .all(unitId, batchId, currentPageNo)

  for (const prevPage of prevPages) {
    const prevDetail = getArchivePageDetail(db, unitId, prevPage.page_id)
    const prevLatestRunId = prevDetail.runs[prevDetail.runs.length - 1]?.runId ?? ''
    const prevRows = prevLatestRunId
      ? prevDetail.rows.filter((r) => r.runId === prevLatestRunId)
      : prevDetail.rows
    if (prevRows.length === 0) {
      // 紧邻上一页未识别，不可跳过它去拿更早页的姓名
      return null
    }
    const prevHeadings = prevDetail.layoutMeta?.headings ?? []
    for (let i = prevRows.length - 1; i >= 0; i -= 1) {
      const row = prevRows[i]
      if (row.kind === 'unknown' || row.voided) continue
      const cells = row.latestRevision?.reviewedCells ?? row.rawCells
      const structured = extractRowStructuredSummary(cells, prevHeadings)
      if (structured.isSummaryRow) continue
      if (structured.name) {
        return {
          name: structured.name,
          personnelNo: structured.personnelNo,
          workStartMonth: structured.workStartMonth,
          boundPersonId: row.activeBinding?.personId ?? null,
          source: 'prev_page',
          sourcePageNo: prevPage.page_no
        }
      }
      if (row.activeBinding?.personId) {
        const pos = db
          .prepare<[string, string], { historical_name: string; personnel_no: string }>(
            `SELECT historical_name, personnel_no FROM archive_positions
             WHERE unit_id = ? AND person_id = ?
             ORDER BY first_month DESC LIMIT 1`
          )
          .get(unitId, row.activeBinding.personId)
        if (pos?.historical_name) {
          return {
            name: pos.historical_name,
            personnelNo: pos.personnel_no || '',
            workStartMonth: '',
            boundPersonId: row.activeBinding.personId,
            source: 'prev_page',
            sourcePageNo: prevPage.page_no
          }
        }
      }
    }
  }
  return null
}

function formatInheritanceTag(source: 'prev_row' | 'prev_page', sourcePageNo: number): string {
  return source === 'prev_page' ? `姓名沿用第${sourcePageNo}页末行` : '姓名沿用上一行'
}

/** 对指定档案页执行自动人员匹配：支持页内/跨页无姓名续行沿用上一行姓名；唯一命中静默落账，重名/划掉拦截，查无此人发布时自动跳过。 */
export function autoMatchArchivePageRows(
  db: Database,
  unitId: string,
  pageId: string,
  unitKey: string,
  actor: string
): ArchiveAutoMatchSummary {
  const detail = getArchivePageDetail(db, unitId, pageId)
  const teachers = buildSchoolTeacherIndex(db, unitKey)
  const indexByName = buildNameLookup(teachers)
  const decisions = loadPageRowDecisions(db, unitId, pageId)
  const headings = detail.layoutMeta?.headings ?? []
  const suspectedSet = new Set(detail.layoutMeta?.suspectedVoidIndices ?? [])
  const latestRunId = detail.runs[detail.runs.length - 1]?.runId ?? ''

  let carry: CarryOverIdentity | null = resolvePreviousPageCarryOver(
    db,
    unitId,
    detail.page.batchId,
    detail.page.pageNo
  )

  // 安全闸门：统计本页是否存在至少 1 行自带有效姓名。若整页 0 有效姓名（如倒置/模糊乱码页），严禁跨页套用上一页末人！
  const latestRunRows = latestRunId ? detail.rows.filter((r) => r.runId === latestRunId) : detail.rows
  const pageHasOwnNamedRow = latestRunRows.some((r) => {
    if (r.kind === 'unknown' || r.voided) return false
    const c = r.latestRevision?.reviewedCells ?? r.rawCells
    const s = extractRowStructuredSummary(c, headings)
    return !s.isSummaryRow && Boolean(s.name)
  })
  if (!pageHasOwnNamedRow) {
    carry = null
  }

  let readyCount = 0
  let duplicateCount = 0
  let unmatchedCount = 0
  let suspectedVoidCount = 0
  let voidedCount = 0
  let localOnlyCount = 0

  for (const row of detail.rows) {
    if (latestRunId && row.runId !== latestRunId) continue
    if (row.kind === 'unknown') continue

    const cells = row.latestRevision?.reviewedCells ?? row.rawCells
    const rawStructured = extractRowStructuredSummary(cells, headings)
    if (rawStructured.isSummaryRow) {
      continue
    }

    const hasOwnName = Boolean(rawStructured.name)
    let inheritedCarry: CarryOverIdentity | null = null
    let structured = rawStructured
    if (hasOwnName) {
      carry = {
        name: rawStructured.name,
        personnelNo: rawStructured.personnelNo,
        workStartMonth: rawStructured.workStartMonth,
        boundPersonId: row.activeBinding?.personId ?? null,
        source: 'prev_row',
        sourcePageNo: detail.page.pageNo
      }
    } else if (
      hasSubstantiveRowContent(cells) &&
      carry &&
      (carry.source !== 'prev_page' ||
        (isContinuationSerialCell(cells[0] ?? '') && hasValidContinuationSalarySignal(cells)))
    ) {
      inheritedCarry = carry
      structured = {
        ...rawStructured,
        name: carry.name,
        personnelNo: rawStructured.personnelNo || carry.personnelNo,
        workStartMonth: rawStructured.workStartMonth || carry.workStartMonth
      }
    }

    if (row.voided) {
      voidedCount += 1
      continue
    }
    const decision = decisions[row.rowId]
    if (decision?.localOnly) {
      localOnlyCount += 1
      continue
    }

    // 清理旧版本在整页 0 有效姓名乱码页上产生的跨页误沿用绑定
    if (!pageHasOwnNamedRow && !hasOwnName && row.activeBinding) {
      revokeArchiveBinding(
        db,
        unitId,
        { bindingId: row.activeBinding.bindingId, reason: '清理整页无有效姓名的跨页误沿用绑定' },
        actor
      )
      unmatchedCount += 1
      continue
    }

    // 既无自有姓名也无法沿用且非主行（如首页纯空白/未知续行）直接跳过
    if (!structured.name && row.kind === 'continuation') {
      continue
    }

    const isSuspectedVoid = suspectedSet.has(row.rowIndex) && !decision?.dismissedSuspectedVoid
    if (isSuspectedVoid) {
      suspectedVoidCount += 1
      continue
    }

    if (row.activeBinding) {
      readyCount += 1
      if (hasOwnName && carry) carry.boundPersonId = row.activeBinding.personId
      continue
    }

    // 续行（kind === 'continuation'）受数据库触发器保护不写入 archive_bindings，
    // 但直接按继承的上一行/上一页绑定或唯一匹配归属同一教师并计入就绪。
    if (row.kind === 'continuation') {
      if (decision?.manualTeacherKey && teachers.some((t) => t.key === decision.manualTeacherKey)) {
        readyCount += 1
        continue
      }
      if (inheritedCarry?.boundPersonId) {
        readyCount += 1
        continue
      }
      const contMatch = findTeacherCandidatesForRow(structured, indexByName)
      if (contMatch.unique) readyCount += 1
      else if (contMatch.candidates.length >= 2) duplicateCount += 1
      else unmatchedCount += 1
      continue
    }

    // 主行（含跨页首行无姓名但 kind === 'main'）：若沿用已明确绑定的同一人员，直接绑定
    if (inheritedCarry?.boundPersonId) {
      let revision = row.latestRevision?.revision
      if (!revision) {
        const saved = saveArchiveReviewRevision(
          db,
          unitId,
          { pageId, rowId: row.rowId, runId: row.runId, reviewedCells: cells },
          actor
        )
        revision = saved.revision
      }
      confirmArchiveBinding(
        db,
        unitId,
        { pageId, rowId: row.rowId, revision, personId: inheritedCarry.boundPersonId },
        actor
      )
      readyCount += 1
      continue
    }

    const match = findTeacherCandidatesForRow(structured, indexByName)
    if (match.unique) {
      const personId = ensureSilentArchivePersonForTeacher(db, unitId, match.unique, actor)
      let revision = row.latestRevision?.revision
      if (!revision) {
        const saved = saveArchiveReviewRevision(
          db,
          unitId,
          { pageId, rowId: row.rowId, runId: row.runId, reviewedCells: cells },
          actor
        )
        revision = saved.revision
      }
      confirmArchiveBinding(db, unitId, { pageId, rowId: row.rowId, revision, personId }, actor)
      if (hasOwnName && carry) carry.boundPersonId = personId
      readyCount += 1
    } else if (match.candidates.length >= 2) {
      duplicateCount += 1
    } else {
      unmatchedCount += 1
    }
  }

  return {
    pageId,
    readyCount,
    duplicateCount,
    unmatchedCount,
    suspectedVoidCount,
    voidedCount,
    localOnlyCount
  }
}

/** 读取档案页详情并附带每行自动匹配状态、续行姓名沿用、重名候选列表、疑似划掉标记与结构化字段。 */
export function getEnrichedArchivePageDetail(
  db: Database,
  unitId: string,
  pageId: string,
  unitKey?: string,
  preloadedTeachers?: readonly ArchiveTeacherCandidate[],
  preloadedNameLookup?: ReturnType<typeof buildNameLookup>,
  preloadedMeta?: {archiveYear:number}
): ArchivePageDetail {
  const detail = getArchivePageDetail(db, unitId, pageId)
  const teachers = preloadedTeachers ?? buildSchoolTeacherIndex(db, unitKey)
  const indexByName = preloadedTeachers && preloadedNameLookup ? preloadedNameLookup : buildNameLookup(teachers)
  const decisions = loadPageRowDecisions(db, unitId, pageId)
  const headings = detail.layoutMeta?.headings ?? []
  const suspectedSet = new Set(detail.layoutMeta?.suspectedVoidIndices ?? [])
  const latestRunId = detail.runs[detail.runs.length - 1]?.runId ?? ''

  let carry: CarryOverIdentity | null = resolvePreviousPageCarryOver(
    db,
    unitId,
    detail.page.batchId,
    detail.page.pageNo
  )
  const latestRunRowsForPage = latestRunId ? detail.rows.filter((r) => r.runId === latestRunId) : detail.rows
  const pageHasOwnNamedRow = latestRunRowsForPage.some((r) => {
    if (r.kind === 'unknown' || r.voided) return false
    const c = r.latestRevision?.reviewedCells ?? r.rawCells
    const s = extractRowStructuredSummary(c, headings)
    return !s.isSummaryRow && Boolean(s.name)
  })
  if (!pageHasOwnNamedRow) {
    carry = null
  }

  const batchMeta = preloadedMeta ?? getArchiveBatchMetadata(db, unitId, detail.page.batchId)
  const nameCorrectionMap = loadOcrNameCorrectionMap()

  const enrichedRows: ArchiveRowDetail[] = detail.rows.map((row) => {
    const isLatestRun = !latestRunId || row.runId === latestRunId
    const decision = decisions[row.rowId]
    const cells = row.latestRevision?.reviewedCells ?? row.rawCells
    const rawStructured = extractRowStructuredSummary(cells, headings)

    let structured = rawStructured
    let inheritedTag = ''
    let inheritedBoundPersonId: string | null = null

    if (isLatestRun && row.kind !== 'unknown' && !rawStructured.isSummaryRow) {
      if (rawStructured.name) {
        carry = {
          name: rawStructured.name,
          personnelNo: rawStructured.personnelNo,
          workStartMonth: rawStructured.workStartMonth,
          boundPersonId: row.activeBinding?.personId ?? null,
          source: 'prev_row',
          sourcePageNo: detail.page.pageNo
        }
      } else if (
        hasSubstantiveRowContent(cells) &&
        carry &&
        (carry.source !== 'prev_page' ||
          (isContinuationSerialCell(cells[0] ?? '') && hasValidContinuationSalarySignal(cells)))
      ) {
        structured = {
          ...rawStructured,
          name: carry.name,
          personnelNo: rawStructured.personnelNo || carry.personnelNo,
          workStartMonth: rawStructured.workStartMonth || carry.workStartMonth
        }
        inheritedTag = formatInheritanceTag(carry.source, carry.sourcePageNo)
        inheritedBoundPersonId = carry.boundPersonId
      }
    }

    const suspectedVoid = suspectedSet.has(row.rowIndex)
    const suspectedVoidDismissed = Boolean(decision?.dismissedSuspectedVoid)
    const localOnly = Boolean(decision?.localOnly)

    let matchStatus: ArchiveRowMatchStatus = 'non_main'
    let matchNote = ''
    let matchedTeacher: ArchiveTeacherCandidate | null = null
    let duplicateCandidates: ArchiveTeacherCandidate[] = []

    if (row.voided) {
      matchStatus = 'voided'
      matchNote = row.voidReason || '已标作废'
    } else if (row.kind === 'unknown' || rawStructured.isSummaryRow) {
      matchStatus = 'non_main'
      matchNote = rawStructured.isSummaryRow
        ? isOcrTableHeaderRow(cells)
          ? '表头行（遮罩隐藏）'
          : '小计/合计行（遮罩隐藏）'
        : '未知版式待核'
    } else if (row.kind === 'continuation' && !structured.name && !row.activeBinding && !decision?.manualTeacherKey) {
      matchStatus = 'non_main'
      matchNote = '续行（无上一行或上一页姓名可沿用）'
    } else if (localOnly) {
      matchStatus = 'local_only'
      matchNote = '已跳过（仅本地留档，不对教师公开）'
    } else if (suspectedVoid && !suspectedVoidDismissed) {
      matchStatus = 'suspected_void'
      matchNote = '检测到疑似手写横线划掉，请确认「标作废」或「保留有效」'
    } else if (row.activeBinding) {
      matchStatus = 'ready'
      matchedTeacher = resolveTeacherForBoundPerson(db, unitId, row.activeBinding.personId, teachers)
      matchNote = matchedTeacher?.identityLast4
        ? `已匹配（身份证后4位 ${matchedTeacher.identityLast4}）`
        : '已匹配本校人员'
    } else if (row.kind === 'continuation') {
      const manualTeacher = decision?.manualTeacherKey
        ? teachers.find((t) => t.key === decision.manualTeacherKey) ?? null
        : null
      if (manualTeacher) {
        matchStatus = 'ready'
        matchedTeacher = manualTeacher
        matchNote = matchedTeacher.identityLast4
          ? `已匹配（身份证后4位 ${matchedTeacher.identityLast4}）`
          : '已匹配本校人员'
      } else if (inheritedBoundPersonId) {
        matchStatus = 'ready'
        matchedTeacher = resolveTeacherForBoundPerson(db, unitId, inheritedBoundPersonId, teachers)
        matchNote = matchedTeacher?.identityLast4
          ? `已匹配（身份证后4位 ${matchedTeacher.identityLast4}）`
          : '已匹配本校人员'
      } else {
        const match = findTeacherCandidatesForRow(structured, indexByName)
        if (match.candidates.length >= 2) {
          matchStatus = 'duplicate_name'
          duplicateCandidates = match.candidates
          matchNote = `全校重名（${match.candidates.length} 人），请先点选上方主行或直接点选对应教师`
        } else if (match.unique) {
          matchStatus = 'ready'
          matchedTeacher = match.unique
          matchNote = matchedTeacher.identityLast4
            ? `已匹配（身份证后4位 ${matchedTeacher.identityLast4}）`
            : '已匹配本校人员'
        } else {
          matchStatus = 'unmatched'
          matchNote = structured.name
            ? `工资库未找到「${structured.name}」（可能已调出/辞职/退休，发布时自动跳过）`
            : '未识别到姓名且无上一行可沿用（发布时自动跳过，或可手工选人）'
        }
      }
    } else {
      const match = findTeacherCandidatesForRow(structured, indexByName)
      if (match.candidates.length >= 2) {
        matchStatus = 'duplicate_name'
        duplicateCandidates = match.candidates
        matchNote = `全校重名（${match.candidates.length} 人），请根据类别/参加工作时间/身份证后4位人工点选`
      } else if (match.disambiguatedBy && !match.unique) {
        matchStatus = 'unmatched'
        duplicateCandidates = match.candidates
        matchNote = match.disambiguatedBy
      } else if (match.unique) {
        matchStatus = 'unmatched'
        duplicateCandidates = [match.unique]
        matchNote = '待自动确认匹配'
      } else {
        matchStatus = 'unmatched'
        matchNote = structured.name
          ? `工资库未找到「${structured.name}」（可能已调出/辞职/退休，发布时自动跳过）`
          : '未识别到姓名且无上一行可沿用（发布时自动跳过，或可手工选人）'
      }
    }

    if (inheritedTag && matchStatus !== 'non_main') {
      matchNote = `${inheritedTag} · ${matchNote}`
    }

    let suggestedNameCorrection: ArchiveRowDetail['suggestedNameCorrection'] = null
    if (matchStatus === 'unmatched' && structured.name && duplicateCandidates.length === 0) {
      const candidate = nameCorrectionMap[normalizeTeacherName(structured.name)]
      if (candidate && candidate.targetName !== normalizeTeacherName(structured.name)) {
        const targetExists =
          (candidate.teacherKey && teachers.some((t) => t.key === candidate.teacherKey)) ||
          indexByName.has(normalizeTeacherName(candidate.targetName))
        if (targetExists) {
          suggestedNameCorrection = candidate
          matchNote = `历史纠错建议：「${candidate.wrongName}」→「${candidate.targetName}」，确认后可自动更新`
        }
      }
    }

    const calibration =
      row.kind !== 'unknown' && !row.voided && !structured.isSummaryRow && headings.length > 0
        ? calibrateArchiveSalaryRow(cells, headings, { archiveYear: batchMeta.archiveYear })
        : undefined

    return {
      ...row,
      suspectedVoid,
      suspectedVoidDismissed,
      localOnly,
      matchStatus,
      matchNote,
      matchedTeacher,
      duplicateCandidates,
      suggestedNameCorrection,
      structured,
      calibration
    }
  })

  // 若整页数据行均命中了更匹配的标准花名册模板（如 27 列「职称变动+教护龄」被 OCR 误标为 27 列「年度晋级+提高10%」），
  // 同步纠偏 layoutMeta.headings，使页面「校准」弹窗也展示正确列名。
  let resolvedLayoutMeta = detail.layoutMeta
  if (resolvedLayoutMeta && resolvedLayoutMeta.headings.length >= 8) {
    const firstValidRow = detail.rows.find(
      (r) => (!latestRunId || r.runId === latestRunId) && r.kind === 'main' && !r.voided && r.rawCells.length === resolvedLayoutMeta!.headings.length
    )
    if (firstValidRow) {
      const probe = alignRowCellsToHeadings(firstValidRow.latestRevision?.reviewedCells ?? firstValidRow.rawCells, resolvedLayoutMeta.headings)
      if (probe.shifted && probe.headings.length === resolvedLayoutMeta.headings.length) {
        resolvedLayoutMeta = {
          ...resolvedLayoutMeta,
          headings: probe.headings
        }
      }
    }
  }

  return {
    ...detail,
    layoutMeta: resolvedLayoutMeta,
    rows: enrichedRows
  }
}

/** 财务一键点选候选老师（解决全校重名或查无此人手工指定；若下方紧跟无姓名续行，自动联动沿用绑定）。 */
export function assignArchiveRowTeacher(
  db: Database,
  unitId: string,
  input: {
    pageId: string
    rowId: string
    runId: string
    teacherKey: string
    unitKey?: string
  },
  actor: string
): ArchivePageDetail {
  assertCurrentArchiveRow(db, unitId, input)
  const teachers = buildSchoolTeacherIndex(db, input.unitKey)
  const teacher = teachers.find((t) => t.key === input.teacherKey)
  if (!teacher) throw new Error('未找到所选教师，请刷新后重试。')

  const detail = getArchivePageDetail(db, unitId, input.pageId)
  const row = detail.rows.find((r) => r.rowId === input.rowId && r.runId === input.runId)
  if (!row) throw new Error('未找到目标识别行。')
  if (row.kind === 'unknown') throw new Error('未知版式行暂不可直接绑定教师身份。')

  if (row.kind === 'continuation') {
    ensureSilentArchivePersonForTeacher(db, unitId, teacher, actor)
    savePageRowDecision(
      db,
      unitId,
      input.pageId,
      input.rowId,
      { localOnly: false, dismissedSuspectedVoid: true, manualTeacherKey: teacher.key },
      actor
    )
    return getEnrichedArchivePageDetail(db, unitId, input.pageId, input.unitKey)
  }

  if (row.activeBinding) {
    revokeArchiveBinding(db, unitId, { bindingId: row.activeBinding.bindingId, reason: '人工重新选择匹配教师' }, actor)
  }

  let revision = row.latestRevision?.revision
  if (!revision || row.voided) {
    const saved = saveArchiveReviewRevision(
      db,
      unitId,
      { pageId: input.pageId, rowId: input.rowId, runId: input.runId, reviewedCells: row.rawCells },
      actor
    )
    revision = saved.revision
  }

  const personId = ensureSilentArchivePersonForTeacher(db, unitId, teacher, actor)
  confirmArchiveBinding(db, unitId, { pageId: input.pageId, rowId: input.rowId, revision, personId }, actor)
  savePageRowDecision(db, unitId, input.pageId, input.rowId, { localOnly: false, dismissedSuspectedVoid: true }, actor)

  // 若原始 OCR 识别姓名与人工指定教师姓名不同，且原识别姓名不在工资库中，记住该 OCR 常见错名映射
  const rawName = normalizeTeacherName(
    extractRowStructuredSummary(row.rawCells, detail.layoutMeta?.headings ?? []).name
  )
  const targetName = normalizeTeacherName(teacher.name)
  if (rawName && targetName && rawName !== targetName && !teachers.some((t) => normalizeTeacherName(t.name) === rawName)) {
    recordOcrNameCorrection({ wrongName: rawName, targetName, teacherKey: teacher.key })
  }

  // 联动本页紧随其后的无姓名续行（自动沿用刚确认的同一位教师）
  autoMatchArchivePageRows(db, unitId, input.pageId, input.unitKey ?? '', actor)

  return getEnrichedArchivePageDetail(db, unitId, input.pageId, input.unitKey)
}

/** 改 OCR 错字并立即重新自动匹配（已有绑定先撤销再写入新复核版本）。 */
export function fixArchiveRowAndRematch(
  db: Database,
  unitId: string,
  input: {
    pageId: string
    rowId: string
    runId: string
    reviewedCells: string[]
    unitKey?: string
  },
  actor: string
): ArchivePageDetail {
  assertCurrentArchiveRow(db, unitId, input)
  const detail = getArchivePageDetail(db, unitId, input.pageId)
  const row = detail.rows.find((r) => r.rowId === input.rowId && r.runId === input.runId)
  if (!row) throw new Error('未找到目标识别行。')
  if (row.activeBinding) {
    revokeArchiveBinding(db, unitId, { bindingId: row.activeBinding.bindingId, reason: '修正识别内容后重新匹配' }, actor)
  }
  saveArchiveReviewRevision(
    db,
    unitId,
    { pageId: input.pageId, rowId: input.rowId, runId: input.runId, reviewedCells: input.reviewedCells },
    actor
  )
  savePageRowDecision(db, unitId, input.pageId, input.rowId, { localOnly: false }, actor)

  // 若手工改名把查无此人的 OCR 错名改成了新姓名，记住「原错名 → 正确姓名」供后续提醒确认
  const headings = detail.layoutMeta?.headings ?? []
  const rawName = normalizeTeacherName(extractRowStructuredSummary(row.rawCells, headings).name)
  const fixedName = normalizeTeacherName(extractRowStructuredSummary(input.reviewedCells, headings).name)
  if (rawName && fixedName && rawName !== fixedName) {
    const teachers = buildSchoolTeacherIndex(db, input.unitKey)
    if (!teachers.some((t) => normalizeTeacherName(t.name) === rawName)) {
      const matchedTarget = teachers.filter((t) => normalizeTeacherName(t.name) === fixedName)
      recordOcrNameCorrection({
        wrongName: rawName,
        targetName: fixedName,
        teacherKey: matchedTarget.length === 1 ? matchedTarget[0].key : undefined
      })
    }
  }

  autoMatchArchivePageRows(db, unitId, input.pageId, input.unitKey ?? '', actor)
  return getEnrichedArchivePageDetail(db, unitId, input.pageId, input.unitKey)
}

/** 标记/取消「仅本地留档，不对教师公开」。 */
export function setArchiveRowLocalOnly(
  db: Database,
  unitId: string,
  input: { pageId: string; rowId: string; localOnly: boolean; unitKey?: string },
  actor: string
): ArchivePageDetail {
  assertCurrentArchiveRow(db, unitId, input)
  if (input.localOnly) {
    const detail = getArchivePageDetail(db, unitId, input.pageId)
    const row = detail.rows.find((r) => r.rowId === input.rowId)
    if (row?.activeBinding) {
      revokeArchiveBinding(db, unitId, { bindingId: row.activeBinding.bindingId, reason: '标为仅本地留档不公开' }, actor)
    }
  }
  savePageRowDecision(db, unitId, input.pageId, input.rowId, { localOnly: input.localOnly }, actor)
  if (!input.localOnly) {
    autoMatchArchivePageRows(db, unitId, input.pageId, input.unitKey ?? '', actor)
  }
  return getEnrichedArchivePageDetail(db, unitId, input.pageId, input.unitKey)
}

/** 对疑似手写划掉行确认「保留有效」并立即自动匹配。 */
export function dismissSuspectedVoidAndRematch(
  db: Database,
  unitId: string,
  input: { pageId: string; rowId: string; unitKey?: string },
  actor: string
): ArchivePageDetail {
  assertCurrentArchiveRow(db, unitId, input)
  savePageRowDecision(db, unitId, input.pageId, input.rowId, { dismissedSuspectedVoid: true }, actor)
  autoMatchArchivePageRows(db, unitId, input.pageId, input.unitKey ?? '', actor)
  return getEnrichedArchivePageDetail(db, unitId, input.pageId, input.unitKey)
}
