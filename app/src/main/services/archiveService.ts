import { alignRowCellsToHeadings, normalizeYmValue } from '../../shared/officialSalaryStandards'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import type { Database } from 'better-sqlite3'
import type {
  ArchiveAuditSummary,
  ArchiveBatchChangeType,
  ArchiveBatchCreatePeopleResult,
  ArchiveBatchCreatePersonItem,
  ArchiveBatchImportFileResult,
  ArchiveBatchImportResult,
  ArchiveBatchMetadata,
  ArchiveBatchPublishStatus,
  ArchiveBatchSummary,
  ArchiveConfirmBindingInput,
  ArchiveCreatePersonInput,
  ArchiveDeletePagesResult,
  ArchiveEventItem,
  ArchiveEventKind,
  ArchiveOriginalPreview,
  ArchiveOverview,
  ArchivePageDetail,
  ArchivePageOcrLayoutMeta,
  ArchivePageSummary,
  ArchivePersonSummary,
  ArchiveSetPagesDiscardedInput,
  ArchivePersonTimeline,
  ArchivePositionItem,
  ArchiveRecordEventInput,
  ArchiveRevokeBindingInput,
  ArchiveRowBindingItem,
  ArchiveRowDetail,
  ArchiveRowKind,
  ArchiveRowRevisionItem,
  ArchiveSalaryCandidatePerson,
  ArchiveSaveRevisionInput,
  ArchiveUnitInfo,
  ArchiveUpdateBatchMetaInput,
  ArchiveUpdatePageYearInput
} from '../../shared/archiveTypes'
import {
  ARCHIVE_CACHE_DIR_NAME,
  assertValidArchiveUnitId,
  auditArchiveOriginals,
  readArchiveOriginal,
  storeAndRegisterArchiveOriginal,
  validateArchiveStorageRoot
} from './archiveStorage'

function requireActor(actor: string): string {
  const clean = String(actor ?? '').trim()
  if (!clean) throw new Error('缺少有效经办人身份，已拒绝写入档案。')
  return clean
}

function normalizeUnitKey(unitKey: string): string {
  const clean = String(unitKey ?? '').trim()
  if (!clean) throw new Error('请先在「单位设置」中配置单位名称或预算编码。')
  return clean
}

// SQLite total_changes also counts rolled-back writes. Only discount a known,
// single autocommit view audit. Triggers, other connections and writes invalidate.
const viewAudits = new WeakMap<Database, number>()
function changes(db: Database): number {
  return db.prepare<[], { n: number }>('SELECT total_changes() n').get()!.n
}

export function archiveDataVersion(db: Database): string {
  return JSON.stringify([changes(db) - (viewAudits.get(db) ?? 0),
    db.pragma('data_version', { simple: true }), db.pragma('schema_version', { simple: true })])
}

export function recordOriginalView(db: Database, unitId: string, actor: string, fileId: string, basis: string) {
  const before = db.inTransaction ? undefined : changes(db)
  recordActivity(db, unitId, 'view_original', actor, 'file', fileId, basis)
  if (before !== undefined && !db.inTransaction && changes(db) === before + 1) {
    viewAudits.set(db, (viewAudits.get(db) ?? 0) + 1)
  }
}

function recordActivity(
  db: Database,
  unitId: string,
  action: string,
  actor: string,
  targetType: string,
  targetId: string,
  basisRef = '',
  detail: Record<string, unknown> = {}
): void {
  db.prepare(
    `INSERT INTO archive_activity(unit_id, activity_id, action, actor, target_type, target_id, basis_ref, detail_json)
     VALUES(?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(unitId, randomUUID(), action, actor, targetType, targetId, basisRef, JSON.stringify(detail))
}

function findMissingPageNos(pageNos: number[]): number[] {
  if (pageNos.length === 0) return []
  const sorted = [...new Set(pageNos)].sort((a, b) => a - b)
  const missing: number[] = []
  const min = sorted[0]
  const max = sorted[sorted.length - 1]
  const present = new Set(sorted)
  for (let p = min; p <= max; p += 1) {
    if (!present.has(p)) missing.push(p)
  }
  return missing
}

function parseJsonStringArray(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw)
    if (Array.isArray(parsed)) return parsed.map((v) => String(v ?? ''))
  } catch {
    // fallback
  }
  return [raw]
}

/** 幂等获取或初始化当前学校的本地 archive_units 记录。 */
export function ensureArchiveUnit(db: Database, unitKey: string, schoolUid?: string | null): ArchiveUnitInfo {
  const cleanKey = normalizeUnitKey(unitKey)
  const existing = db
    .prepare<[string], { unit_id: string; unit_key: string; school_uid: string | null }>(
      'SELECT unit_id, unit_key, school_uid FROM archive_units WHERE unit_key = ?'
    )
    .get(cleanKey)
  if (existing) {
    return { unitId: existing.unit_id, unitKey: existing.unit_key, schoolUid: existing.school_uid ?? null }
  }
  // 兼容已有单校记录（不因单位名称微调重复造新校，按最先建的单位返回需人工显式管理；此处按 unit_key 精确建档）
  const unitId = `u_${randomUUID().replace(/-/g, '').slice(0, 16)}`
  const cleanSchoolUid = schoolUid ? String(schoolUid).trim() || null : null
  db.prepare('INSERT INTO archive_units(unit_id, unit_key, school_uid) VALUES(?, ?, ?)').run(
    unitId,
    cleanKey,
    cleanSchoolUid
  )
  return { unitId, unitKey: cleanKey, schoolUid: cleanSchoolUid }
}

export function getArchiveOverview(db: Database, unit: ArchiveUnitInfo): ArchiveOverview {
  const count = (sql: string): number =>
    Number((db.prepare<[string], { n: number }>(sql).get(unit.unitId) ?? { n: 0 }).n)
  return {
    unit,
    stats: {
      batches: count('SELECT COUNT(DISTINCT batch_id) AS n FROM archive_pages WHERE unit_id = ?'),
      pages: count('SELECT COUNT(*) AS n FROM archive_pages WHERE unit_id = ?'),
      files: count('SELECT COUNT(*) AS n FROM archive_files WHERE unit_id = ?'),
      rows: count('SELECT COUNT(*) AS n FROM archive_rows WHERE unit_id = ?'),
      reviewedRows: count(`SELECT COUNT(DISTINCT page_id || ':' || row_id) AS n FROM archive_revisions WHERE unit_id = ?`),
      activeBindings: count('SELECT COUNT(*) AS n FROM archive_bindings WHERE unit_id = ? AND revoked_at IS NULL'),
      people: count('SELECT COUNT(*) AS n FROM archive_people WHERE unit_id = ?'),
      events: count('SELECT COUNT(*) AS n FROM archive_events WHERE unit_id = ? AND revoked_at IS NULL')
    }
  }
}

const BATCH_META_TARGET_PREFIX = 'batch-meta:'
const VALID_BATCH_CHANGE_TYPES = new Set<ArchiveBatchChangeType>([
  'salary_standard',
  'grade_promotion',
  'post_appointment',
  'probation_regular',
  'other'
])

function normalizeBatchChangeType(raw: unknown): ArchiveBatchChangeType | '' {
  const s = String(raw ?? '').trim() as ArchiveBatchChangeType
  return VALID_BATCH_CHANGE_TYPES.has(s) ? s : ''
}

function batchMetaTargetRef(batchId: string): string {
  return `${BATCH_META_TARGET_PREFIX}${batchId}`
}

// 批次保留采集来源，年度按最新识别和校对后的明细计算。0 表示待核。
export type PageDates = { batch: string; months: string[]; actualMonths?: string[]; templateVerified?: boolean; headings: string[]; detectedType?: ArchiveBatchChangeType; document?: ArchivePageOcrLayoutMeta['document'] }

function detectArchiveType(headings: string[], cells: string[]): ArchiveBatchChangeType | undefined {
  if (headings.some(h=>/上年考核|年度考核/.test(h))) return 'grade_promotion'
  const oldPost = headings.findIndex(h=>/^变动前岗位(等级)?$/.test(h))
  const newPost = headings.findIndex(h=>/^变动后岗位(等级)?$/.test(h))
  if (oldPost >= 0 && newPost >= 0) {
    if (/见习|试用/.test(cells[oldPost])) return 'probation_regular'
    if (cells[oldPost] && cells[newPost] && cells[oldPost] !== cells[newPost]) return 'post_appointment'
  }
  if (headings.some(h=>/工资标准调整|调标/.test(h))) return 'salary_standard'
  return undefined
}
const dateIndexes = new WeakMap<Database, { unit: string; stamp: string; pages: Map<string, PageDates> }>()

type LatestJob = { target_ref: string; payload_json: string; updated_at: string; created_by: string }

function latestJobs(db: Database, unit: string, kind: 'ocr' | 'batch_import') {
  const jobs = db.prepare<[string, string, string], LatestJob>(
    `SELECT target_ref, payload_json, updated_at, created_by FROM archive_jobs WHERE rowid IN (
      SELECT MAX(rowid) FROM archive_jobs WHERE unit_id = ? AND job_kind = ?
        AND (? != 'ocr' OR status = 'succeeded') GROUP BY target_ref)`
  ).all(unit, kind, kind)
  return new Map(jobs.map(job => [job.target_ref, job]))
}

function archiveDates(db: Database, unit: string) {
  const stamp = archiveDataVersion(db)
  const prev = dateIndexes.get(db)
  if (!db.inTransaction && prev?.unit === unit && prev.stamp === stamp) return prev.pages
  const pages = new Map<string, PageDates>()
  const layouts = latestJobs(db, unit, 'ocr')
  const records = db.prepare(
    "SELECT p.batch_id,p.page_id,r.run_id,coalesce(v.reviewed_json,a.raw_json) cells " +
    "FROM archive_pages p JOIN archive_runs r ON r.rowid=(SELECT max(t.rowid) FROM archive_runs t " +
    "WHERE t.unit_id=p.unit_id AND t.page_id=p.page_id) JOIN archive_rows a USING(unit_id,page_id,run_id) " +
    "LEFT JOIN archive_revisions v ON v.rowid=(SELECT max(t.rowid) FROM archive_revisions t WHERE " +
    "t.unit_id=p.unit_id AND t.page_id=p.page_id AND t.row_id=a.row_id AND t.run_id=r.run_id) " +
    "WHERE p.unit_id=? AND a.kind!='unknown'"
  ).all(unit) as Array<{batch_id:string;page_id:string;run_id:string;cells:string}>
  for (const r of records) {
    let page = pages.get(r.page_id)
    if (!page) {
      const layout = parseLayoutJob(layouts.get(r.page_id))
      page = {batch:r.batch_id, months:[], actualMonths:[], headings:layout?.runId === r.run_id ? layout.headings : [], document:layout?.runId===r.run_id?layout.document:undefined,templateVerified:layout?.runId===r.run_id?layout.templateVerified:undefined}
      pages.set(r.page_id,page)
    }
    const cells = parseJsonStringArray(r.cells)
    if (parseVoidedRevision(cells).voided || /合计|小计|总计|姓名/.test(cells.slice(0,3).join(''))) continue
    const aligned = alignRowCellsToHeadings(cells,page.headings,page.templateVerified===true)
    page.detectedType ??= page.document?.changeType || detectArchiveType(aligned.headings,aligned.cells)
    let ym = ''
    for (let i=aligned.headings.length-1; i>=0 && !ym; i--) {
      if (/起薪年月|起薪时间|执行时间|执行年月/.test(aligned.headings[i])) ym = normalizeYmValue(aligned.cells[i])
    }
    page.actualMonths?.push(ym)
    if (!ym && page.document?.backpayEndYm) {
      // Derive a candidate start month ONLY from printed end-month, verified
      // month count and delta x months = backpay. Do not alter recognized cells.
      const find=(re:RegExp)=>aligned.headings.findIndex(h=>re.test(h))
      const n=Number(aligned.cells[find(/补发月数/)]),delta=Number(aligned.cells[find(/月增资额/)]),amount=Number(aligned.cells[find(/补发金额/)])
      const end=/^(\d{4})-(\d{2})$/.exec(page.document.backpayEndYm)
      if(end && Number.isInteger(n) && n>0 && n<=120 && Number.isFinite(delta) && delta!==0 &&
         Number.isFinite(amount) && Math.round((delta*n-amount)*100)===0){
        const offset=Number(end[1])*12+Number(end[2])-n
        ym=Math.floor(offset/12)+'-'+String(offset%12+1).padStart(2,'0')
      }
    }
    page.months.push(ym)
  }
  if (!db.inTransaction) dateIndexes.set(db,{unit,stamp,pages})
  return pages
}

export function rowArchiveYear(ym: string | undefined, batch: Pick<ArchiveBatchMetadata,'yearInferred'|'archiveYear'|'batchId'>, pageYear?: number) {
  if (pageYear !== undefined) return pageYear
  if (ym && /^\d{4}[-.]\d{2}$/.test(ym)) return Number(ym.slice(0,4))
  if (!batch.yearInferred) return batch.archiveYear
  return batch.batchId.includes('自动采集') ? 0 : Number(batch.batchId.match(/(?:19|20)\d{2}(?=年|[-_]|$)/)?.[0] ?? 0)
}

function documentBatchGroupKeys(info: PageDates | undefined): string[] {
  const doc = info?.document
  if (!info || !doc?.title || !doc?.changeType) return []
  const canonicalTitle = doc.title
    .replace(/\s+/g, '')
    .replace(/(花名册|审批表).*/, '$1')
    .replace(/(?:19|20)\d{2}年?/g, '')
  if (!canonicalTitle) return []
  const keys: string[] = []
  if (doc.approvalDate) {
    keys.push(`${info.batch}|${canonicalTitle}|${doc.changeType}|${doc.approvalDate}`)
  }
  if (doc.backpayEndYm && /^\d{4}-\d{2}$/.test(doc.backpayEndYm)) {
    keys.push(`${info.batch}|${canonicalTitle}|${doc.changeType}|end:${doc.backpayEndYm}|pt:${doc.pageTotal ?? ''}`)
  }
  return keys
}

function inferDirectPageYear(info: PageDates | undefined): number | undefined {
  const explicit = info?.document?.explicitYear
  if (Number.isInteger(explicit) && explicit! >= 1990 && explicit! <= 2099) return explicit
  if (!info?.document?.changeType) return undefined
  if (info.months.length) {
    const validMonths = info.months.filter((m) => /^\d{4}[-.]\d{2}$/.test(m))
    const enoughCoverage =
      validMonths.length > 0 &&
      (validMonths.length === info.months.length || (validMonths.length >= 2 && validMonths.length * 5 >= info.months.length * 4))
    if (enoughCoverage) {
      const counts = new Map<number, number>()
      for (const m of validMonths) {
        const yr = Number(m.slice(0, 4))
        counts.set(yr, (counts.get(yr) ?? 0) + 1)
      }
      if (counts.size === 1) return [...counts.keys()][0]
      // 跨年页（如 12 月职称变动含次年 1 月起薪，或新进定级含往年补办）：整页归属优先取审批年（须在页内起薪年份中），否则取众数年（平票取较晚年份）。
      const approvalYear = info.document?.approvalDate ? Number(info.document.approvalDate.slice(0, 4)) : 0
      if (approvalYear >= 1990 && approvalYear <= 2099 && counts.has(approvalYear)) return approvalYear
      let bestYear: number | undefined
      let bestCount = -1
      for (const [yr, cnt] of counts.entries()) {
        if (cnt > bestCount || (cnt === bestCount && (bestYear === undefined || yr > bestYear))) {
          bestYear = yr
          bestCount = cnt
        }
      }
      return bestYear
    }
  }
  const endYm = info.document?.backpayEndYm
  const approvalDate = info.document?.approvalDate
  if (endYm && approvalDate && /^\d{4}-\d{2}$/.test(endYm) && /^\d{4}-\d{2}-\d{2}$/.test(approvalDate)) {
    const endYear = Number(endYm.slice(0, 4))
    const appYear = Number(approvalDate.slice(0, 4))
    if (endYear === appYear && endYear >= 1990 && endYear <= 2099) return endYear
  }
  return undefined
}

export function buildBatchSharedExplicitYears(dates: Iterable<PageDates>): Map<string, number> {
  const grouped = new Map<string, Set<number>>()
  for (const info of dates) {
    const keys = documentBatchGroupKeys(info)
    const yr = inferDirectPageYear(info)
    if (!keys.length || yr === undefined || yr < 1990 || yr > 2099) continue
    for (const key of keys) {
      const set = grouped.get(key) ?? new Set<number>()
      set.add(yr)
      grouped.set(key, set)
    }
  }
  const shared = new Map<string, number>()
  for (const [key, years] of grouped.entries()) {
    if (years.size === 1) shared.set(key, [...years][0])
  }
  return shared
}

/** 整页业务归属：明确标题年 > 同套文档共享业务年 > 页内有效起薪（含跨年页按审批年/众数年整页归一）> 表头补发截止月与审批年一致兜底。 */
export function documentBusinessYear(info: PageDates | undefined, sharedExplicitYears?: Map<string, number>): number | undefined {
  const explicit = info?.document?.explicitYear
  if (Number.isInteger(explicit) && explicit! >= 1990 && explicit! <= 2099) return explicit
  for (const groupKey of documentBatchGroupKeys(info)) {
    const shared = sharedExplicitYears?.get(groupKey)
    if (shared !== undefined) return shared
  }
  const direct = inferDirectPageYear(info)
  if (direct !== undefined) return direct
  const endYm = info?.document?.backpayEndYm
  const approvalDate = info?.document?.approvalDate
  if (info?.document?.changeType) {
    if (endYm && /^\d{4}-\d{2}$/.test(endYm)) {
      const endYear = Number(endYm.slice(0, 4))
      if (endYear >= 1990 && endYear <= 2099) return endYear
    }
    if (approvalDate && /^\d{4}-\d{2}-\d{2}$/.test(approvalDate)) {
      const appYear = Number(approvalDate.slice(0, 4))
      if (appYear >= 1990 && appYear <= 2099) return appYear
    }
  }
  return undefined
}
export function getArchivePageDocumentYear(db:Database,unitId:string,pageId:string):number|undefined{
  const dates=archiveDates(db,unitId)
  const info=dates.get(pageId)
  const shared=buildBatchSharedExplicitYears(dates.values())
  return documentBusinessYear(info,shared)??(info?.document?.changeType?0:undefined)
}
/** Read only the configured local school identity; never load unrelated payee/bank settings. */
export function getArchiveUnitStandardName(db:Database,unitId:string,printedName?:string):string{
  const unit=db.prepare('SELECT unit_key FROM archive_units WHERE unit_id=?').get(unitId) as {unit_key:string}|undefined
  let configured=''
  try{
    const s=db.prepare("SELECT json_extract(value,'$.unitFullName') AS name,json_extract(value,'$.unitImportCode') AS code FROM app_settings WHERE key='unit' AND json_valid(value)").get() as {name?:string;code?:string}|undefined
    if(s?.name&&(unit?.unit_key===s.name||unit?.unit_key===s.code))configured=s.name
  }catch{/* Old test/database without configured settings. */}
  const school=(s:string)=>/高中|高级中学/.test(s)?'general':/小学|初中|初级中学|义务教育|九年一贯/.test(s)?'compulsory':''
  const local=configured||unit?.unit_key||'', printed=printedName||''
  if(school(local)&&school(printed)&&school(local)!==school(printed))return ''
  return school(printed)?printed:local
}
export function getArchivePageBusinessYear(db:Database,unitId:string,pageId:string):number|undefined{
  return getArchivePageYearOverride(db,unitId,pageId)??getArchivePageDocumentYear(db,unitId,pageId)
}

const PAGE_YEAR_TARGET_PREFIX = 'page-year:'
const PAGE_DISCARD_TARGET_PREFIX = 'page-discard:'

function parsePageDiscardState(row: Pick<LatestJob, 'payload_json'> | undefined): { discarded: boolean; reason: string } | undefined {
  if (!row) return undefined
  try {
    const parsed = JSON.parse(row.payload_json) as { discarded?: unknown; reason?: unknown }
    if (typeof parsed.discarded === 'boolean') {
      return { discarded: parsed.discarded, reason: String(parsed.reason ?? '').trim() }
    }
    return undefined
  } catch { return undefined }
}

export function setArchivePagesDiscarded(
  db: Database,
  unitId: string,
  input: ArchiveSetPagesDiscardedInput,
  actor: string
): { updatedCount: number } {
  const cleanActor = requireActor(actor)
  const pageIds = [...new Set((input?.pageIds ?? []).map((id) => String(id ?? '').trim()).filter(Boolean))]
  const discarded = Boolean(input?.discarded)
  const reason = String(input?.reason ?? '').trim() || (discarded ? '手动移入弃用档案' : '')
  if (!pageIds.length) return { updatedCount: 0 }
  let updatedCount = 0
  db.transaction(() => {
    for (const pageId of pageIds) {
      const page = db.prepare('SELECT batch_id FROM archive_pages WHERE unit_id=? AND page_id=?').get(unitId, pageId) as { batch_id: string } | undefined
      if (!page) continue
      db.prepare(
        "INSERT INTO archive_jobs(unit_id,job_id,job_kind,status,target_ref,engine_version,payload_json,attempts,created_by) VALUES(?,?,'batch_import','succeeded',?,'page-discard-v1',?,1,?)"
      ).run(unitId, randomUUID(), PAGE_DISCARD_TARGET_PREFIX + pageId, JSON.stringify({ discarded, reason }), cleanActor)
      recordActivity(db, unitId, discarded ? 'discard_page' : 'restore_discarded_page', cleanActor, 'page', pageId, page.batch_id, { discarded, reason })
      updatedCount += 1
    }
  })()
  return { updatedCount }
}

/**
 * 方案 A（逻辑弃用与恢复）：工资档案原件、复核与审计记录受数据库不可篡改触发器保护，
 * 不允许物理删除；如需移出待办请使用逻辑弃用（setArchivePagesDiscarded），随时可恢复。
 */
export function deleteArchivePages(
  _db: Database,
  _unitId: string,
  _originalsRoot: string,
  _pageIdsRaw: string[],
  actor: string,
  _forbiddenRoots: readonly string[] = []
): ArchiveDeletePagesResult {
  requireActor(actor)
  throw new Error('工资档案实行逻辑弃用与恢复制度，受数据库不可篡改保护，不允许物理删除原件、复核与审计记录')
}

function parsePageYearOverride(row: Pick<LatestJob, 'payload_json'> | undefined): number | undefined {
  if (!row) return undefined
  try {
    const year = JSON.parse(row.payload_json).archiveYear
    return Number.isInteger(year) && year >= 1990 && year <= 2099 ? year : undefined
  } catch { return undefined }
}

export function getArchivePageYearOverride(db: Database, unitId: string, pageId: string): number | undefined {
  const row = db.prepare<[string, string], Pick<LatestJob, 'payload_json'>>(
    "SELECT payload_json FROM archive_jobs WHERE unit_id=? AND job_kind='batch_import' AND target_ref=? ORDER BY rowid DESC LIMIT 1"
  ).get(unitId, PAGE_YEAR_TARGET_PREFIX + pageId)
  return parsePageYearOverride(row)
}

/** 保存人工归属，不改图片、OCR、起薪年月或人员绑定；null 恢复自动归属。 */
export function saveArchivePageYearOverride(db: Database, unitId: string, input: ArchiveUpdatePageYearInput, actor: string): void {
  const cleanActor = requireActor(actor)
  const pageId = String(input?.pageId ?? '').trim()
  const year = input?.archiveYear
  if (!pageId || (year !== null && (typeof year !== 'number' || !Number.isInteger(year) || year < 1990 || year > 2099))) {
    throw new Error('请输入 1990 至 2099 之间的有效归属年度，或恢复自动归属')
  }
  db.transaction(() => {
    const page = db.prepare('SELECT batch_id FROM archive_pages WHERE unit_id=? AND page_id=?').get(unitId, pageId) as {batch_id:string} | undefined
    if (!page) throw new Error('未找到指定档案图片')
    const previous = getArchivePageYearOverride(db, unitId, pageId)
    if ((previous ?? null) === year) return
    db.prepare(
      "INSERT INTO archive_jobs(unit_id,job_id,job_kind,status,target_ref,engine_version,payload_json,attempts,created_by) VALUES(?,?,'batch_import','succeeded',?,'page-year-v1',?,1,?)"
    ).run(unitId, randomUUID(), PAGE_YEAR_TARGET_PREFIX + pageId, JSON.stringify({ archiveYear: year }), cleanActor)
    recordActivity(db, unitId, 'update_page_year', cleanActor, 'page', pageId, page.batch_id,
      { before: previous ?? null, archiveYear: year })
  })()
}

export function inferArchiveBatchYear(db: Database, unitId: string, batchId: string): number {
  const years = [...archiveDates(db,unitId).values()].filter(p=>p.batch===batchId)
    .flatMap(p=>(p.actualMonths??p.months).filter(Boolean).map(m=>Number(m.slice(0,4))))
  return years.length ? Math.max(...years) : Number(batchId.match(/(?:19|20)\d{2}/)?.[0] || new Date().getFullYear())
}

/** 读取批次元数据（若尚未手工保存，则自动推断所属年度并返回默认标题）。 */
export function getArchiveBatchMetadata(
  db: Database,
  unitId: string,
  batchId: string
): ArchiveBatchMetadata {
  const cleanBatchId = String(batchId ?? '').trim()
  const row = db
    .prepare<[string, string], { payload_json: string; updated_at: string; created_by: string }>(
      `SELECT payload_json, updated_at, created_by FROM archive_jobs
       WHERE unit_id = ? AND job_kind = 'batch_import' AND target_ref = ?
       ORDER BY rowid DESC LIMIT 1`
    )
    .get(unitId, batchMetaTargetRef(cleanBatchId))

  return parseBatchMetadata(row, cleanBatchId, () => inferArchiveBatchYear(db, unitId, cleanBatchId))
}

function parseBatchMetadata(row: Omit<LatestJob, 'target_ref'> | undefined, cleanBatchId: string,
  inferYear: () => number): ArchiveBatchMetadata {
  if (row?.payload_json) {
    try {
      const parsed = JSON.parse(row.payload_json) as Partial<ArchiveBatchMetadata>
      const year = Number(parsed.archiveYear)
      if (Number.isInteger(year) && year >= 1990 && year <= 2099) {
        const title = String(parsed.title ?? '').trim() || cleanBatchId
        return {
          batchId: cleanBatchId,
          archiveYear: year,
          changeType: normalizeBatchChangeType(parsed.changeType),
          title,
          yearInferred: false,
          updatedAt: parsed.updatedAt ?? row.updated_at ?? null,
          updatedBy: parsed.updatedBy ?? row.created_by ?? null
        }
      }
    } catch {
      // ignore malformed
    }
  }

  return {
    batchId: cleanBatchId,
    archiveYear: inferYear(),
    changeType: '',
    title: cleanBatchId,
    yearInferred: true,
    updatedAt: null,
    updatedBy: null
  }
}

/** 保存批次的所属年度、变动类别与展示标题（存 archive_jobs 元数据，不改表结构，全程记入 archive_activity 审计）。 */
export function saveArchiveBatchMetadata(
  db: Database,
  unitId: string,
  input: ArchiveUpdateBatchMetaInput,
  actor: string
): ArchiveBatchMetadata {
  const cleanActor = requireActor(actor)
  const batchId = String(input.batchId ?? '').trim()
  if (!batchId) throw new Error('批次编号不能为空。')
  const exists = db
    .prepare<[string, string], { n: number }>(
      'SELECT COUNT(*) AS n FROM archive_pages WHERE unit_id = ? AND batch_id = ?'
    )
    .get(unitId, batchId)
  if (!exists || exists.n === 0) {
    throw new Error(`未找到指定批次：${batchId}`)
  }

  const archiveYear = Number(input.archiveYear)
  if (!Number.isInteger(archiveYear) || archiveYear < 1990 || archiveYear > 2099) {
    throw new Error('所属年度必须为 1990 至 2099 之间的有效年份。')
  }
  const changeType = normalizeBatchChangeType(input.changeType)
  const title = String(input.title ?? '').trim().slice(0, 80) || batchId
  const now = new Date().toISOString()

  const payloadObj: ArchiveBatchMetadata = {
    batchId,
    archiveYear,
    changeType,
    title,
    yearInferred: false,
    updatedAt: now,
    updatedBy: cleanActor
  }
  const targetRef = batchMetaTargetRef(batchId)
  const existing = db
    .prepare<[string, string], { job_id: string }>(
      `SELECT job_id FROM archive_jobs
       WHERE unit_id = ? AND job_kind = 'batch_import' AND target_ref = ?
       ORDER BY rowid DESC LIMIT 1`
    )
    .get(unitId, targetRef)

  if (existing) {
    db.prepare(
      `UPDATE archive_jobs SET payload_json = ?, status = 'succeeded', updated_at = CURRENT_TIMESTAMP
       WHERE unit_id = ? AND job_id = ?`
    ).run(JSON.stringify(payloadObj), unitId, existing.job_id)
  } else {
    db.prepare(
      `INSERT INTO archive_jobs(unit_id, job_id, job_kind, status, target_ref, engine_version, payload_json, attempts, created_by)
       VALUES(?, ?, 'batch_import', 'succeeded', ?, 'batch-meta-v1', ?, 1, ?)`
    ).run(unitId, randomUUID(), targetRef, JSON.stringify(payloadObj), cleanActor)
  }

  db.prepare(
    `INSERT INTO archive_activity(unit_id, activity_id, action, actor, target_type, target_id, basis_ref, detail_json)
     VALUES(?, ?, 'update_batch_meta', ?, 'batch', ?, ?, ?)`
  ).run(
    unitId,
    randomUUID(),
    cleanActor,
    batchId,
    title,
    JSON.stringify({ archiveYear, changeType, title })
  )

  return payloadObj
}

export function listArchiveBatches(db: Database, unitId: string): ArchiveBatchSummary[] {
  const batchRows = db
    .prepare<[string], { batch_id: string; page_no: number; page_id: string }>(
      'SELECT batch_id, page_no, page_id FROM archive_pages WHERE unit_id = ? ORDER BY batch_id DESC, page_no ASC'
    )
    .all(unitId)

  if (!batchRows.length) return []
  const grouped = new Map<string, { pageNos: number[]; pageIds: string[] }>()
  for (const row of batchRows) {
    const bucket = grouped.get(row.batch_id) ?? { pageNos: [], pageIds: [] }
    bucket.pageNos.push(row.page_no)
    bucket.pageIds.push(row.page_id)
    grouped.set(row.batch_id, bucket)
  }

  // Aggregate each child relation independently: joining all children together
  // multiplies historical OCR rows, revisions and bindings.
  type BatchCount = { batch_id: string; n: number }
  const batchCounts = (sql: string) => new Map(
    db.prepare<[string], BatchCount>(sql).all(unitId).map(row => [row.batch_id, Number(row.n)])
  )
  const recognized = batchCounts(
    `SELECT p.batch_id, COUNT(DISTINCT r.page_id) AS n FROM archive_runs r
     JOIN archive_pages p USING(unit_id, page_id)
     WHERE p.unit_id = ? GROUP BY p.batch_id`
  )
  const rows = batchCounts(
    `SELECT p.batch_id, COUNT(*) AS n FROM archive_rows r
     JOIN archive_pages p USING(unit_id, page_id)
     WHERE p.unit_id = ? GROUP BY p.batch_id`
  )
  const reviewed = batchCounts(
    `SELECT p.batch_id, COUNT(DISTINCT v.page_id || ':' || v.row_id) AS n FROM archive_revisions v
     JOIN archive_pages p USING(unit_id, page_id)
     WHERE p.unit_id = ? GROUP BY p.batch_id`
  )
  const bound = batchCounts(
    `SELECT p.batch_id, COUNT(*) AS n FROM archive_bindings b
     JOIN archive_pages p USING(unit_id, page_id)
     WHERE p.unit_id = ? AND b.revoked_at IS NULL GROUP BY p.batch_id`
  )
  const publish = new Map(
    db.prepare<[string], { target_ref: string; payload_json: string }>(
      `SELECT j.target_ref, j.payload_json FROM archive_jobs j
       JOIN (SELECT MAX(rowid) AS latest_rowid FROM archive_jobs
             WHERE unit_id = ? AND job_kind = 'hub_sync' AND target_ref GLOB 'batch-publish:*' GROUP BY target_ref) latest
       ON j.rowid = latest.latest_rowid`
    ).all(unitId).map(row => [row.target_ref, row.payload_json])
  )

  const results: ArchiveBatchSummary[] = []
  const dates = archiveDates(db,unitId)
  const sharedExplicitYears = buildBatchSharedExplicitYears(dates.values())
  const metadata = latestJobs(db, unitId, 'batch_import')
  const newest = new Map<string, number>()
  for (const page of dates.values()) {
    for (const month of page.months) {
      if (month) newest.set(page.batch, Math.max(newest.get(page.batch) ?? 0, Number(month.slice(0, 4))))
    }
  }
  for (const [batchId, info] of grouped.entries()) {
    const sorted = [...info.pageNos].sort((a, b) => a - b)
    const meta = parseBatchMetadata(metadata.get(batchMetaTargetRef(batchId)), batchId,
      () => newest.get(batchId) ?? Number(batchId.match(/(?:19|20)\d{2}/)?.[0] || new Date().getFullYear()))
    let publishStatus: ArchiveBatchPublishStatus = 'draft'
    const publishPayload = publish.get(`batch-publish:${batchId}`)
    if (publishPayload) {
      try {
        const parsed = JSON.parse(publishPayload) as { status?: string }
        if (parsed.status === 'published' || parsed.status === 'recalled' || parsed.status === 'draft') {
          publishStatus = parsed.status
        }
      } catch {
        // ignore malformed publish payload
      }
    }
    const pageYears: Record<string, number[]> = {}
    const pageTypes: Record<string, ArchiveBatchChangeType> = {}
    const pageYearOverrides: Record<string, number> = {}
    const pageDocumentYears: Record<string, number> = {}
    const payrollYears = new Set<number>()
    for (const pageId of info.pageIds) {
      const detected = dates.get(pageId)?.detectedType
      if (detected || meta.changeType) pageTypes[pageId] = detected || meta.changeType as ArchiveBatchChangeType
      const override = parsePageYearOverride(metadata.get(PAGE_YEAR_TARGET_PREFIX + pageId))
      if (override !== undefined) pageYearOverrides[pageId] = override
      const info=dates.get(pageId)
      const docYear=documentBusinessYear(info,sharedExplicitYears)??(info?.document?.changeType?0:undefined)
      if(docYear!==undefined)pageDocumentYears[pageId]=docYear
      const months=info?.actualMonths??info?.months
      for (const month of months?.length ? months : ['']) payrollYears.add(rowArchiveYear(month, meta))
      pageYears[pageId] = [...new Set((months?.length ? months : ['']).map(m => rowArchiveYear(m,meta,override??docYear)))]
    }
    const businessYears = [...new Set(Object.values(pageYears).flat())].sort((a,b)=>b-a)
    results.push({
      batchId, businessYears, payrollYears: [...payrollYears].sort((a,b)=>b-a), pageYears, pageTypes, pageYearOverrides, pageDocumentYears,
      archiveYear: meta.archiveYear,
      changeType: meta.changeType,
      title: meta.title,
      yearInferred: meta.yearInferred,
      pageCount: sorted.length,
      recognizedPageCount: recognized.get(batchId) ?? 0,
      publishStatus,
      minPageNo: sorted[0] ?? 0,
      maxPageNo: sorted[sorted.length - 1] ?? 0,
      missingPageNos: findMissingPageNos(sorted),
      rowCount: rows.get(batchId) ?? 0,
      reviewedRowCount: reviewed.get(batchId) ?? 0,
      boundRowCount: bound.get(batchId) ?? 0
    })
  }
  results.sort((a, b) => {
    if (b.archiveYear !== a.archiveYear) return b.archiveYear - a.archiveYear
    return b.batchId.localeCompare(a.batchId)
  })
  return results
}

export function listArchiveBatchPages(db: Database, unitId: string, batchId: string): ArchivePageSummary[] {
  const rows = db
    .prepare<
      [string, string],
      {
        page_id: string
        batch_id: string
        page_no: number
        file_id: string
        sha256: string
        byte_length: number
      }
    >(
      `SELECT p.page_id, p.batch_id, p.page_no, p.file_id, f.sha256, f.byte_length
       FROM archive_pages p
       JOIN archive_files f USING(unit_id, file_id)
       WHERE p.unit_id = ? AND p.batch_id = ?
       ORDER BY p.page_no ASC`
    )
    .all(unitId, batchId)

  if (!rows.length) return []
  type PageCount = { page_id: string; n: number }
  const pageCounts = (sql: string) => new Map(
    db.prepare<[string, string], PageCount>(sql).all(unitId, batchId).map(row => [row.page_id, Number(row.n)])
  )
  const runs = pageCounts(
    `SELECT r.page_id, COUNT(*) AS n FROM archive_runs r JOIN archive_pages p USING(unit_id,page_id)
     WHERE p.unit_id = ? AND p.batch_id = ? GROUP BY r.page_id`
  )
  const rowCounts = new Map(
    db.prepare<[string, string], { page_id: string; total: number; unknown_n: number }>(
      `SELECT r.page_id, COUNT(*) AS total, SUM(CASE WHEN r.kind = 'unknown' THEN 1 ELSE 0 END) AS unknown_n
       FROM archive_rows r JOIN archive_pages p USING(unit_id,page_id)
       WHERE p.unit_id = ? AND p.batch_id = ? GROUP BY r.page_id`
    ).all(unitId, batchId).map(row => [row.page_id, row])
  )
  const revisions = pageCounts(
    `SELECT r.page_id, COUNT(DISTINCT r.row_id) AS n FROM archive_revisions r JOIN archive_pages p USING(unit_id,page_id)
     WHERE p.unit_id = ? AND p.batch_id = ? GROUP BY r.page_id`
  )
  const bindings = pageCounts(
    `SELECT b.page_id, COUNT(*) AS n FROM archive_bindings b JOIN archive_pages p USING(unit_id,page_id)
     WHERE p.unit_id = ? AND p.batch_id = ? AND b.revoked_at IS NULL GROUP BY b.page_id`
  )
  const orientation = new Map(db.prepare<[string, string], { page_id: string; pending: number }>(
    `SELECT latest.page_id,
       j.status = 'failed' AND json_type(j.payload_json, '$.orientationReview') = 'object' AS pending
     FROM archive_jobs j JOIN (
       SELECT p.page_id, MAX(o.rowid) AS latest_rowid
       FROM archive_pages p JOIN archive_jobs o ON o.unit_id = p.unit_id AND o.target_ref = p.page_id
       WHERE p.unit_id = ? AND p.batch_id = ? AND o.job_kind = 'ocr'
         AND o.status IN ('succeeded','failed') GROUP BY p.page_id
     ) latest ON j.rowid = latest.latest_rowid`
  ).all(unitId, batchId).map(row => [row.page_id, Boolean(row.pending)]))

  const discardRows = db.prepare<[string, string], { target_ref: string; payload_json: string }>(
    `SELECT j.target_ref, j.payload_json
     FROM archive_jobs j JOIN (
       SELECT target_ref, MAX(rowid) AS max_rowid
       FROM archive_jobs
       WHERE unit_id = ? AND job_kind = 'batch_import' AND target_ref GLOB ?
       GROUP BY target_ref
     ) latest ON j.rowid = latest.max_rowid`
  ).all(unitId, PAGE_DISCARD_TARGET_PREFIX + '*')
  const discardMap = new Map<string, { discarded: boolean; reason: string }>()
  for (const r of discardRows) {
    const st = parsePageDiscardState(r)
    if (st) discardMap.set(r.target_ref.slice(PAGE_DISCARD_TARGET_PREFIX.length), st)
  }

  return rows.map((row) => {
    const rowStats = rowCounts.get(row.page_id) ?? { total: 0, unknown_n: 0 }
    const runCount = runs.get(row.page_id) ?? 0
    const needsOrientationReview = orientation.get(row.page_id) ?? false
    const manualDiscard = discardMap.get(row.page_id)
    const autoDiscarded = manualDiscard === undefined && runCount === 0 && needsOrientationReview
    const discarded = manualDiscard ? manualDiscard.discarded : autoDiscarded
    const discardReason = manualDiscard
      ? manualDiscard.reason
      : autoDiscarded
        ? '四个方向均未识别为工资花名册'
        : undefined
    return {
      needsOrientationReview,
      discarded,
      discardReason,
      discardAuto: autoDiscarded,
      pageId: row.page_id,
      batchId: row.batch_id,
      pageNo: row.page_no,
      fileId: row.file_id,
      sha256: row.sha256,
      byteLength: row.byte_length,
      runCount,
      rowCount: Number(rowStats.total ?? 0),
      reviewedRowCount: revisions.get(row.page_id) ?? 0,
      boundRowCount: bindings.get(row.page_id) ?? 0,
      unknownRowCount: Number(rowStats.unknown_n ?? 0)
    }
  })
}

const VOIDED_ROW_MARKER = '__ARCHIVE_ROW_VOIDED__'

function parseVoidedRevision(cells: string[]): { voided: boolean; reason: string | null } {
  if (cells.length >= 1 && cells[0] === VOIDED_ROW_MARKER) {
    return { voided: true, reason: cells[1] ? String(cells[1]) : '纸面已划掉/作废' }
  }
  return { voided: false, reason: null }
}

function loadLatestPageOcrLayoutMeta(db: Database, unitId: string, pageId: string): ArchivePageOcrLayoutMeta | null {
  const job = db
    .prepare<[string, string], { payload_json: string }>(
      `SELECT payload_json FROM archive_jobs
       WHERE unit_id = ? AND job_kind = 'ocr' AND target_ref = ? AND status = 'succeeded'
       ORDER BY rowid DESC LIMIT 1`
    )
    .get(unitId, pageId)
  return parseLayoutJob(job)
}

function parseLayoutJob(job?: { payload_json: string }): ArchivePageOcrLayoutMeta | null {
  if (!job?.payload_json) return null
  try {
    const parsed = JSON.parse(job.payload_json) as Record<string, unknown>
    if (
      typeof parsed.runId !== 'string' ||
      typeof parsed.width !== 'number' ||
      typeof parsed.height !== 'number' ||
      !Array.isArray(parsed.headings)
    ) {
      return null
    }
    const turn = Number(parsed.turn)
    const parseQuad = (q: unknown): [[number, number], [number, number], [number, number], [number, number]] | null => {
      if (!Array.isArray(q) || q.length !== 4) return null
      const pts: Array<[number, number]> = []
      for (const p of q) {
        if (!Array.isArray(p) || p.length !== 2) return null
        const x = Number(p[0]), y = Number(p[1])
        if (!Number.isFinite(x) || !Number.isFinite(y)) return null
        pts.push([x, y])
      }
      return pts as [[number, number], [number, number], [number, number], [number, number]]
    }
    const rawQuads = Array.isArray(parsed.rowQuads) ? parsed.rowQuads.map(parseQuad) : null
    const rowQuads = rawQuads && rawQuads.every((q): q is NonNullable<typeof q> => q !== null) ? rawQuads : undefined
    const rawInv = Array.isArray(parsed.perspectiveInvMatrix) && parsed.perspectiveInvMatrix.length === 3 &&
      parsed.perspectiveInvMatrix.every((row) => Array.isArray(row) && row.length === 3 && row.every((n) => typeof n === 'number' && Number.isFinite(n)))
      ? (parsed.perspectiveInvMatrix as number[][])
      : undefined
    const perspectiveCorrected = typeof parsed.perspectiveCorrected === 'boolean' ? parsed.perspectiveCorrected : undefined
    const perspectiveReviewStatus =
      parsed.perspectiveReviewStatus === 'pending' || parsed.perspectiveReviewStatus === 'confirmed'
        ? parsed.perspectiveReviewStatus
        : perspectiveCorrected
          ? 'pending'
          : undefined
    return {
      runId: parsed.runId,
      template: String(parsed.template ?? ''),
      turn: (turn === 1 || turn === 2 || turn === 3 ? turn : 0) as 0 | 1 | 2 | 3,
      angle: Number(parsed.angle) || 0,
      width: parsed.width,
      height: parsed.height,
      xs: Array.isArray(parsed.xs) ? parsed.xs.map((n) => Number(n)) : [],
      bands: Array.isArray(parsed.bands)
        ? parsed.bands
            .filter((b): b is number[] => Array.isArray(b) && b.length === 2)
            .map((b) => [Number(b[0]), Number(b[1])] as [number, number])
        : [],
      headings: parsed.headings.map((h) => String(h ?? '')),
      warnings: Array.isArray(parsed.warnings) ? parsed.warnings.map((w) => String(w ?? '')) : [],
      document: parsed.document && typeof parsed.document==='object' ? parsed.document as ArchivePageOcrLayoutMeta['document']:undefined,
      templateVerified:typeof parsed.templateVerified==='boolean'?parsed.templateVerified:undefined,
      mergedNameLinks:Array.isArray(parsed.mergedNameLinks)?parsed.mergedNameLinks as ArchivePageOcrLayoutMeta['mergedNameLinks']:undefined,
      suspectedVoidIndices: Array.isArray(parsed.suspectedVoidIndices)
        ? parsed.suspectedVoidIndices.filter((n): n is number => Number.isInteger(n) && n >= 0)
        : [],
      ...(perspectiveCorrected !== undefined ? { perspectiveCorrected } : {}),
      ...(perspectiveReviewStatus !== undefined ? { perspectiveReviewStatus } : {}),
      ...(typeof parsed.perspectiveReviewedAt === 'string' && parsed.perspectiveReviewedAt ? { perspectiveReviewedAt: parsed.perspectiveReviewedAt } : {}),
      ...(typeof parsed.perspectiveReviewedBy === 'string' && parsed.perspectiveReviewedBy ? { perspectiveReviewedBy: parsed.perspectiveReviewedBy } : {}),
      ...(parsed.perspectiveFallbackMeta && typeof parsed.perspectiveFallbackMeta === 'object'
        ? { perspectiveFallbackMeta: parsed.perspectiveFallbackMeta as ArchivePageOcrLayoutMeta['perspectiveFallbackMeta'] }
        : {}),
      ...(rowQuads ? { rowQuads } : {}),
      ...(rawInv ? { perspectiveInvMatrix: rawInv } : {})
    }
  } catch {
    return null
  }
}

export function isPerspectiveReviewPending(meta?: ArchivePageOcrLayoutMeta | null): boolean {
  return Boolean(meta?.perspectiveCorrected === true && meta.perspectiveReviewStatus !== 'confirmed')
}

export function confirmArchivePagePerspectiveReview(
  db: Database,
  unitId: string,
  pageId: string,
  actor: string
): ArchivePageDetail {
  const cleanActor = requireActor(actor)
  const cleanPageId = String(pageId ?? '').trim()
  if (!cleanPageId) throw new Error('缺少档案页标识，无法确认透视矫正复核。')

  const job = db
    .prepare<[string, string], { job_id: string; payload_json: string }>(
      `SELECT job_id, payload_json
       FROM archive_jobs
       WHERE unit_id = ? AND job_kind = 'ocr' AND target_ref = ? AND status = 'succeeded'
       ORDER BY rowid DESC
       LIMIT 1`
    )
    .get(unitId, cleanPageId)
  if (!job?.payload_json) {
    throw new Error('未找到本页的识别结果，无法确认透视矫正复核。')
  }
  const parsed = JSON.parse(job.payload_json) as Record<string, unknown>
  if (parsed.perspectiveCorrected !== true) {
    return getArchivePageDetail(db, unitId, cleanPageId)
  }
  const now = new Date().toISOString()
  parsed.perspectiveReviewStatus = 'confirmed'
  parsed.perspectiveReviewedAt = now
  parsed.perspectiveReviewedBy = cleanActor

  db.transaction(() => {
    db.prepare(
      `UPDATE archive_jobs
       SET payload_json = ?, updated_at = CURRENT_TIMESTAMP
       WHERE unit_id = ? AND job_id = ?`
    ).run(JSON.stringify(parsed), unitId, job.job_id)
    db.prepare(
      `INSERT INTO archive_activity(unit_id, activity_id, action, actor, target_type, target_id, basis_ref, detail_json)
       VALUES(?, ?, 'confirm_perspective_review', ?, 'page', ?, ?, ?)`
    ).run(
      unitId,
      randomUUID(),
      cleanActor,
      cleanPageId,
      job.job_id,
      JSON.stringify({ runId: parsed.runId ?? '', confirmedAt: now })
    )
  })()

  return getArchivePageDetail(db, unitId, cleanPageId)
}

export function getArchivePageDetail(db: Database, unitId: string, pageId: string): ArchivePageDetail {
  const pageRow = db
    .prepare<
      [string, string],
      {
        page_id: string
        batch_id: string
        page_no: number
        file_id: string
        sha256: string
        byte_length: number
      }
    >(
      `SELECT p.page_id, p.batch_id, p.page_no, p.file_id, f.sha256, f.byte_length
       FROM archive_pages p
       JOIN archive_files f USING(unit_id, file_id)
       WHERE p.unit_id = ? AND p.page_id = ?`
    )
    .get(unitId, pageId)
  if (!pageRow) throw new Error(`未找到档案页：${pageId}`)

  const runs = db
    .prepare<[string, string], { run_id: string; engine: string; template: string; rotation: number }>(
      'SELECT run_id, engine, template, rotation FROM archive_runs WHERE unit_id = ? AND page_id = ? ORDER BY rowid ASC'
    )
    .all(unitId, pageId)
    .map((r) => ({ runId: r.run_id, engine: r.engine, template: r.template, rotation: r.rotation }))

  const rawRows = db
    .prepare<[string, string], { row_id: string; run_id: string; kind: ArchiveRowKind; raw_json: string }>(
      'SELECT row_id, run_id, kind, raw_json FROM archive_rows WHERE unit_id = ? AND page_id = ? ORDER BY rowid ASC'
    )
    .all(unitId, pageId)

  const revRows = db
    .prepare<
      [string, string],
      { row_id: string; revision: number; run_id: string; reviewed_json: string; reviewer: string; reviewed_at: string }
    >(
      `SELECT row_id, revision, run_id, reviewed_json, reviewer, reviewed_at
       FROM archive_revisions WHERE unit_id = ? AND page_id = ? ORDER BY row_id ASC, revision ASC`
    )
    .all(unitId, pageId)

  const bindRows = db
    .prepare<
      [string, string],
      {
        binding_id: string
        row_id: string
        revision: number
        person_id: string
        archive_no: string
        historical_name: string | null
        confirmed_by: string
        confirmed_at: string
        revoked_at: string | null
        reason: string | null
      }
    >(
      `SELECT b.binding_id, b.row_id, b.revision, b.person_id, p.archive_no,
              (SELECT pos.historical_name FROM archive_positions pos
               WHERE pos.unit_id = b.unit_id AND pos.person_id = b.person_id
               ORDER BY pos.first_month DESC LIMIT 1) AS historical_name,
              b.confirmed_by, b.confirmed_at, b.revoked_at, b.reason
       FROM archive_bindings b
       JOIN archive_people p ON p.unit_id = b.unit_id AND p.person_id = b.person_id
       WHERE b.unit_id = ? AND b.page_id = ?
       ORDER BY b.confirmed_at DESC, b.binding_id DESC`
    )
    .all(unitId, pageId)

  const revByRow = new Map<string, ArchiveRowRevisionItem[]>()
  for (const r of revRows) {
    const list = revByRow.get(r.row_id) ?? []
    list.push({
      revision: r.revision,
      runId: r.run_id,
      reviewedCells: parseJsonStringArray(r.reviewed_json),
      reviewer: r.reviewer,
      reviewedAt: r.reviewed_at
    })
    revByRow.set(r.row_id, list)
  }

  const bindByRow = new Map<string, ArchiveRowBindingItem[]>()
  for (const b of bindRows) {
    const list = bindByRow.get(b.row_id) ?? []
    list.push({
      bindingId: b.binding_id,
      revision: b.revision,
      personId: b.person_id,
      archiveNo: b.archive_no,
      historicalName: b.historical_name ?? '',
      confirmedBy: b.confirmed_by,
      confirmedAt: b.confirmed_at,
      revokedAt: b.revoked_at ?? null,
      reason: b.reason ?? null
    })
    bindByRow.set(b.row_id, list)
  }

  const layoutMeta = loadLatestPageOcrLayoutMeta(db, unitId, pageId)
  const indexByRun = new Map<string, number>()

  const rows: ArchiveRowDetail[] = rawRows.map((row) => {
    const idxInRun = indexByRun.get(row.run_id) ?? 0
    indexByRun.set(row.run_id, idxInRun + 1)
    const revisions = revByRow.get(row.row_id) ?? []
    const latestRevision = revisions.length > 0 ? revisions[revisions.length - 1] : null
    const voidInfo = latestRevision ? parseVoidedRevision(latestRevision.reviewedCells) : { voided: false, reason: null }
    const bindingHistory = bindByRow.get(row.row_id) ?? []
    const warning =
      layoutMeta && layoutMeta.runId === row.run_id ? String(layoutMeta.warnings[idxInRun] ?? '') : ''
    return {
      rowId: row.row_id,
      runId: row.run_id,
      rowIndex: idxInRun,
      kind: row.kind,
      rawCells: parseJsonStringArray(row.raw_json),
      warning,
      voided: voidInfo.voided,
      voidReason: voidInfo.reason,
      latestRevision,
      revisions,
      activeBinding: bindingHistory.find((b) => !b.revokedAt) ?? null,
      bindingHistory
    }
  })

  const page: ArchivePageSummary = {
    pageId: pageRow.page_id,
    batchId: pageRow.batch_id,
    pageNo: pageRow.page_no,
    fileId: pageRow.file_id,
    sha256: pageRow.sha256,
    byteLength: pageRow.byte_length,
    runCount: runs.length,
    rowCount: rows.length,
    reviewedRowCount: rows.filter((r) => r.latestRevision !== null).length,
    boundRowCount: rows.filter((r) => r.activeBinding !== null).length,
    unknownRowCount: rows.filter((r) => r.kind === 'unknown').length
  }

  const lastJob = db.prepare<[string, string], { review: string | null; message: string }>(
    `SELECT json_extract(payload_json, '$.orientationReview') AS review, error_message AS message
     FROM archive_jobs WHERE unit_id = ? AND target_ref = ? AND job_kind = 'ocr'
       AND status IN ('succeeded','failed') ORDER BY rowid DESC LIMIT 1`
  ).get(unitId, pageId)
  if (lastJob?.review) {
    const review = JSON.parse(lastJob.review) as { turn: number; rows: unknown }
    page.needsOrientationReview = true
    return {
      page, runs, layoutMeta, rows,
      orientationReview: {
        turn: review.turn === 1 || review.turn === 2 || review.turn === 3 ? review.turn : 0,
        message: lastJob.message,
        rows: Array.isArray(review.rows) ? review.rows.filter(Array.isArray) : []
      }
    }
  }
  return { page, runs, layoutMeta, rows }
}

/** 旋转后完整像素相同才自动去重；缩略图只能用于提示复核。 */
export function archivePixelKey(bitmap: Buffer, width: number, height: number): string {
  const pixels = new Uint32Array(bitmap.buffer, bitmap.byteOffset, width * height)
  const keys = [createHash('sha256').update(width + ':').update(bitmap).digest('hex')]
  // Walk each rotated image in output row order. A 64 KiB scratch area
  // replaces three whole RGBA copies without changing the stored hash.
  const block = new Uint32Array(Math.min(16384, pixels.length))
  for (const turn of [1, 2, 3]) {
    const columns = turn === 2 ? width : height
    const rows = turn === 2 ? height : width
    const stride = turn === 1 ? -width : turn === 2 ? -1 : width
    const hash = createHash('sha256').update(columns + ':')
    let used = 0
    for (let row = 0; row < rows; row++) {
      let index = turn === 1 ? (height - 1) * width + row
        : turn === 2 ? pixels.length - 1 - row * width : width - 1 - row
      for (let col = 0; col < columns; col++, index += stride) {
        block[used++] = pixels[index]
        if (used === block.length) {
          hash.update(block)
          used = 0
        }
      }
    }
    if (used) hash.update(block.subarray(0, used))
    keys.push(hash.digest('hex'))
  }
  return keys.sort()[0]
}

function imageKeys(bytes: Buffer) {
  if (!process.versions.electron || process.env.ELECTRON_RUN_AS_NODE === '1') return
  const { nativeImage } = require('electron') as typeof import('electron')
  const img = nativeImage.createFromBuffer(bytes)
  const { width, height } = img.getSize()
  if (!width || !height || width * height > 24_000_000) throw new Error('图片尺寸异常')
  const tiny = img.resize({ width: 48, height: 48, quality: 'good' })
  const thumb = tiny.toBitmap()
  for (let i = 0; i < thumb.length; i++) thumb[i] &= 0xf0
  return { pixel: archivePixelKey(img.toBitmap(), width, height), sample: archivePixelKey(thumb, 48, 48) }
}

/** 批量采集导入原件到受控原件目录，建立批次页序并检测缺页与页码冲突（同批次页码不静默覆盖）。 */
export function importArchiveBatchFiles(
  db: Database,
  originalsRoot: string,
  input: {
    unitId: string
    batchId: string
    files: Array<{ fileName: string; bytes: Buffer; pageNo?: number }>
    actor: string
    deviceId?: string
    forbiddenRoots?: readonly string[]
  }
): ArchiveBatchImportResult {
  const actor = requireActor(input.actor)
  const batchId = String(input.batchId ?? '').trim()
  if (!batchId) throw new Error('批次编号不能为空。')
  if (!Array.isArray(input.files) || input.files.length === 0) {
    throw new Error('请选择至少一个 JPEG/PNG 扫描原件。')
  }
  const deviceId = String(input.deviceId ?? 'local-archive-pc').trim() || 'local-archive-pc'

  const existingPages = db
    .prepare<[string, string], { page_no: number }>(
      'SELECT page_no FROM archive_pages WHERE unit_id = ? AND batch_id = ?'
    )
    .all(input.unitId, batchId)
  const known = db.prepare(
    "SELECT p.page_no,p.batch_id,p.page_id,f.file_id,f.sha256,a.detail_json FROM archive_pages p " +
    "JOIN archive_files f USING(unit_id,file_id) LEFT JOIN archive_activity a ON a.unit_id=p.unit_id " +
    "AND a.action='import_page' AND a.target_id=p.page_id WHERE p.unit_id=?"
  ).all(input.unitId) as Array<{page_no:number;batch_id:string;page_id:string;file_id:string;sha256:string;detail_json:string}>
  type Fingerprint = { batch_id: string; page_no: number; sha256: string; pixel?: string; sample?: string }
  const hashes = new Map<string, Fingerprint>()
  const pixels = new Map<string, Fingerprint>()
  const samples = new Map<string, Fingerprint>()
  function remember(row: Fingerprint) {
    if (!hashes.has(row.sha256)) hashes.set(row.sha256, row)
    if (row.pixel && !pixels.has(row.pixel)) pixels.set(row.pixel, row)
    if (row.sample && !samples.has(row.sample)) samples.set(row.sample, row)
  }
  for (const row of known) remember({ ...JSON.parse(row.detail_json || '{}').imageKeys, ...row })
  const occupiedPageNos = new Set(existingPages.map((p) => p.page_no))
  let nextAutoPageNo = existingPages.reduce((max, p) => Math.max(max, p.page_no), 0) + 1

  const items: ArchiveBatchImportFileResult[] = []
  let importedCount = 0
  let deduplicatedCount = 0
  let skippedCount = 0
  let failedCount = 0

  for (const file of input.files) {
    const pageNo =
      Number.isInteger(file.pageNo) && (file.pageNo as number) > 0
        ? (file.pageNo as number)
        : nextAutoPageNo++

    if (occupiedPageNos.has(pageNo)) {
      skippedCount += 1
      items.push({
        fileName: file.fileName,
        pageNo,
        status: 'skipped',
        message: `批次 ${batchId} 第 ${pageNo} 页已存在，已跳过（不覆盖既有页面）。`
      })
      continue
    }

    try {
      const hash = createHash('sha256').update(file.bytes).digest('hex')
      const identical = hashes.get(hash)
      const keys = identical ? undefined : imageKeys(file.bytes)
      const existing = identical ?? (keys && pixels.get(keys.pixel))
      if (existing) {
        skippedCount++
        deduplicatedCount++
        items.push({ fileName: file.fileName, pageNo, status: 'skipped', deduplicated: true,
          message: '图片已存在于「' + existing.batch_id + '」第 ' + existing.page_no + ' 页，已跳过识别' })
        continue
      }
      const similar = keys && samples.get(keys.sample)
      const registered = storeAndRegisterArchiveOriginal(
        db,
        originalsRoot,
        input.unitId,
        file.bytes,
        input.forbiddenRoots
      )
      const pageId = randomUUID()
      db.transaction(() => {
        db.prepare(
          'INSERT INTO archive_pages(unit_id, page_id, file_id, batch_id, page_no) VALUES(?, ?, ?, ?, ?)'
        ).run(input.unitId, pageId, registered.fileId, batchId, pageNo)
        db.prepare(
          `INSERT INTO archive_file_locations(unit_id, file_id, device_id, availability, ext, note)
           VALUES(?, ?, ?, 'available', ?, '批量采集核验入库')
           ON CONFLICT(unit_id, file_id, device_id) DO UPDATE SET
             availability = 'available', ext = excluded.ext, verified_at = CURRENT_TIMESTAMP, note = excluded.note`
        ).run(input.unitId, registered.fileId, deviceId, registered.ext)
        recordActivity(db, input.unitId, 'import_page', actor, 'page', pageId, batchId, {
          batchId,
          pageNo,
          fileId: registered.fileId,
          imageKeys: keys,
          deduplicated: registered.deduplicated
        })
      })()

      remember({ batch_id: batchId, page_no: pageNo, sha256: hash, ...keys })
      occupiedPageNos.add(pageNo)
      importedCount += 1
      if (registered.deduplicated) deduplicatedCount += 1
      items.push({
        fileName: file.fileName,
        pageNo,
        pageId,
        fileId: registered.fileId,
        sha256: registered.sha256,
        deduplicated: registered.deduplicated,
        status: 'imported',
        message: similar ? '疑似重复，请对照「' + similar.batch_id + '」第 ' + similar.page_no + ' 页复核' : '原件落盘校验完成并入库。'
      })
    } catch (error) {
      failedCount += 1
      items.push({
        fileName: file.fileName,
        pageNo,
        status: 'failed',
        message: error instanceof Error ? error.message : String(error)
      })
    }
  }

  return {
    batchId,
    importedCount,
    deduplicatedCount,
    skippedCount,
    failedCount,
    missingPageNos: findMissingPageNos([...occupiedPageNos]),
    items
  }
}

/** 落库一次识别或人工拆行结果（仅追加，不覆盖既有行；unknown/continuation 无法被误标为已绑定）。 */
export function recordArchiveOcrRun(
  db: Database,
  input: {
    unitId: string
    pageId: string
    engine: string
    template: string
    rotation: number
    rows: Array<{ kind: ArchiveRowKind; cells: string[] }>
    actor: string
  }
): { runId: string; rowIds: string[] } {
  const actor = requireActor(input.actor)
  if (!Array.isArray(input.rows) || input.rows.length === 0) {
    throw new Error('识别或录入行不能为空。')
  }
  const runId = randomUUID()
  const rowIds: string[] = []
  db.transaction(() => {
    db.prepare(
      'INSERT INTO archive_runs(unit_id, page_id, run_id, engine, template, rotation) VALUES(?, ?, ?, ?, ?, ?)'
    ).run(input.unitId, input.pageId, runId, input.engine, input.template, input.rotation)

    const insertRow = db.prepare(
      'INSERT INTO archive_rows(unit_id, page_id, row_id, run_id, kind, raw_json) VALUES(?, ?, ?, ?, ?, ?)'
    )
    for (const row of input.rows) {
      const rowId = randomUUID()
      rowIds.push(rowId)
      insertRow.run(input.unitId, input.pageId, rowId, runId, row.kind, JSON.stringify(row.cells.map((c) => String(c ?? ''))))
    }
    recordActivity(db, input.unitId, 'record_run', actor, 'page', input.pageId, input.template, {
      runId,
      engine: input.engine,
      rowCount: rowIds.length
    })
  })()
  return { runId, rowIds }
}

/** 保存人工复核更正版本（保留原识别值；若行已有效绑定，触发器会强制先带理由撤销再改）。 */
export function saveArchiveReviewRevision(
  db: Database,
  unitId: string,
  input: ArchiveSaveRevisionInput,
  actor: string
): ArchiveRowRevisionItem {
  const cleanActor = requireActor(actor)
  if (!Array.isArray(input.reviewedCells) || input.reviewedCells.length === 0) {
    throw new Error('复核更正内容不能为空。')
  }
  const normalizedCells = input.reviewedCells.map((c) => String(c ?? ''))
  return db.transaction(() => {
    const nextRev =
      Number(
        (
          db
            .prepare<[string, string, string], { max_rev: number | null }>(
              'SELECT MAX(revision) AS max_rev FROM archive_revisions WHERE unit_id = ? AND page_id = ? AND row_id = ?'
            )
            .get(unitId, input.pageId, input.rowId) ?? { max_rev: 0 }
        ).max_rev ?? 0
      ) + 1

    db.prepare(
      `INSERT INTO archive_revisions(unit_id, page_id, row_id, revision, run_id, reviewed_json, reviewer)
       VALUES(?, ?, ?, ?, ?, ?, ?)`
    ).run(unitId, input.pageId, input.rowId, nextRev, input.runId, JSON.stringify(normalizedCells), cleanActor)

    recordActivity(db, unitId, 'save_revision', cleanActor, 'row', input.rowId, `v${nextRev}`, {
      pageId: input.pageId,
      revision: nextRev
    })

    const saved = db
      .prepare<[string, string, string, number], { reviewed_at: string }>(
        'SELECT reviewed_at FROM archive_revisions WHERE unit_id = ? AND page_id = ? AND row_id = ? AND revision = ?'
      )
      .get(unitId, input.pageId, input.rowId, nextRev)

    return {
      revision: nextRev,
      runId: input.runId,
      reviewedCells: normalizedCells,
      reviewer: cleanActor,
      reviewedAt: saved?.reviewed_at ?? new Date().toISOString()
    }
  })()
}

/** 人工建档人员并登记首条任职区间（单位内档案号唯一，任期重叠由触发器拦停）。 */
export function createArchivePerson(
  db: Database,
  unitId: string,
  input: ArchiveCreatePersonInput,
  actor: string
): ArchivePersonSummary {
  const cleanActor = requireActor(actor)
  const archiveNo = String(input.archiveNo ?? '').trim()
  const historicalName = String(input.historicalName ?? '').trim()
  const personnelNo = String(input.personnelNo ?? '').trim()
  if (!archiveNo || !historicalName || !personnelNo) {
    throw new Error('档案号、历史姓名与人员编号均不能为空。')
  }
  const personId = randomUUID()
  const positionId = randomUUID()
  const personUid = input.personUid ? String(input.personUid).trim() || null : null

  db.transaction(() => {
    db.prepare('INSERT INTO archive_people(unit_id, person_id, archive_no, person_uid) VALUES(?, ?, ?, ?)').run(
      unitId,
      personId,
      archiveNo,
      personUid
    )
    db.prepare(
      `INSERT INTO archive_positions(unit_id, position_id, person_id, historical_name, personnel_no, first_month, last_month)
       VALUES(?, ?, ?, ?, ?, ?, ?)`
    ).run(unitId, positionId, personId, historicalName, personnelNo, input.firstMonth, input.lastMonth ?? null)

    recordActivity(db, unitId, 'create_person', cleanActor, 'person', personId, archiveNo, {
      archiveNo,
      historicalName,
      personnelNo,
      firstMonth: input.firstMonth,
      lastMonth: input.lastMonth ?? null
    })
  })()

  return {
    personId,
    archiveNo,
    personUid,
    latestName: historicalName,
    latestPersonnelNo: personnelNo,
    positionCount: 1,
    bindingCount: 0,
    eventCount: 0
  }
}

type ArchivePersonSummaryRow = {
  person_id: string
  archive_no: string
  person_uid: string | null
  latest_name: string | null
  latest_personnel_no: string | null
  position_count: number
  binding_count: number
  event_count: number
}

function mapArchivePersonSummary(r: ArchivePersonSummaryRow): ArchivePersonSummary {
  return {
    personId: r.person_id,
    archiveNo: r.archive_no,
    personUid: r.person_uid ?? null,
    latestName: r.latest_name ?? '',
    latestPersonnelNo: r.latest_personnel_no ?? '',
    positionCount: Number(r.position_count ?? 0),
    bindingCount: Number(r.binding_count ?? 0),
    eventCount: Number(r.event_count ?? 0)
  }
}

export const LIST_ARCHIVE_PEOPLE_SQL = `
  WITH pos_ranked AS (
    SELECT person_id, historical_name, personnel_no,
           ROW_NUMBER() OVER (PARTITION BY person_id ORDER BY first_month DESC, rowid ASC) AS rn,
           COUNT(*) OVER (PARTITION BY person_id) AS position_count
    FROM archive_positions
    WHERE unit_id = ?
  ),
  bind_agg AS (
    SELECT person_id, COUNT(*) AS binding_count
    FROM archive_bindings
    WHERE unit_id = ? AND revoked_at IS NULL
    GROUP BY person_id
  ),
  event_agg AS (
    SELECT person_id, COUNT(*) AS event_count
    FROM archive_events
    WHERE unit_id = ? AND revoked_at IS NULL
    GROUP BY person_id
  )
  SELECT p.person_id, p.archive_no, p.person_uid,
         pr.historical_name AS latest_name,
         pr.personnel_no AS latest_personnel_no,
         COALESCE(pr.position_count, 0) AS position_count,
         COALESCE(ba.binding_count, 0) AS binding_count,
         COALESCE(ea.event_count, 0) AS event_count
  FROM archive_people p
  LEFT JOIN pos_ranked pr ON pr.person_id = p.person_id AND pr.rn = 1
  LEFT JOIN bind_agg ba ON ba.person_id = p.person_id
  LEFT JOIN event_agg ea ON ea.person_id = p.person_id
  WHERE p.unit_id = ?
  ORDER BY p.archive_no ASC
`

/** 按单位与人员 ID 精确读取单人汇总，避免为查看单人详情扫描全单位名单。 */
export function getArchivePersonSummary(db: Database, unitId: string, personId: string): ArchivePersonSummary | null {
  const base = db
    .prepare<[string, string], { person_id: string; archive_no: string; person_uid: string | null }>(
      `SELECT person_id, archive_no, person_uid
       FROM archive_people
       WHERE unit_id = ? AND person_id = ?`
    )
    .get(unitId, personId)
  if (!base) return null

  const latestPos = db
    .prepare<[string, string], { historical_name: string; personnel_no: string }>(
      `SELECT historical_name, personnel_no
       FROM archive_positions
       WHERE unit_id = ? AND person_id = ?
       ORDER BY first_month DESC, rowid ASC
       LIMIT 1`
    )
    .get(unitId, personId)

  const posCount = (
    db
      .prepare<[string, string], { n: number }>(
        `SELECT COUNT(*) AS n FROM archive_positions WHERE unit_id = ? AND person_id = ?`
      )
      .get(unitId, personId) ?? { n: 0 }
  ).n

  const bindCount = (
    db
      .prepare<[string, string], { n: number }>(
        `SELECT COUNT(*) AS n FROM archive_bindings WHERE unit_id = ? AND person_id = ? AND revoked_at IS NULL`
      )
      .get(unitId, personId) ?? { n: 0 }
  ).n

  const eventCount = (
    db
      .prepare<[string, string], { n: number }>(
        `SELECT COUNT(*) AS n FROM archive_events WHERE unit_id = ? AND person_id = ? AND revoked_at IS NULL`
      )
      .get(unitId, personId) ?? { n: 0 }
  ).n

  return mapArchivePersonSummary({
    person_id: base.person_id,
    archive_no: base.archive_no,
    person_uid: base.person_uid,
    latest_name: latestPos?.historical_name ?? null,
    latest_personnel_no: latestPos?.personnel_no ?? null,
    position_count: posCount,
    binding_count: bindCount,
    event_count: eventCount
  })
}

export function listArchivePeople(db: Database, unitId: string, keyword = ''): ArchivePersonSummary[] {
  const rows = db
    .prepare<[string, string, string, string], ArchivePersonSummaryRow>(LIST_ARCHIVE_PEOPLE_SQL)
    .all(unitId, unitId, unitId, unitId)

  const needle = String(keyword ?? '').trim().toLowerCase()
  return rows
    .map(mapArchivePersonSummary)
    .filter(
      (item) =>
        !needle ||
        item.archiveNo.toLowerCase().includes(needle) ||
        item.latestName.toLowerCase().includes(needle) ||
        item.latestPersonnelNo.toLowerCase().includes(needle)
    )
}

export function confirmArchiveBinding(
  db: Database,
  unitId: string,
  input: ArchiveConfirmBindingInput,
  actor: string
): { bindingId: string } {
  const cleanActor = requireActor(actor)
  const revRow = db
    .prepare<[string, string, string, number], { reviewed_json: string }>(
      `SELECT reviewed_json FROM archive_revisions
       WHERE unit_id = ? AND page_id = ? AND row_id = ? AND revision = ?`
    )
    .get(unitId, input.pageId, input.rowId, input.revision)
  if (revRow && parseVoidedRevision(parseJsonStringArray(revRow.reviewed_json)).voided) {
    throw new Error('该行已标记为纸面划掉/作废，禁止关联到档案人员。')
  }
  const bindingId = randomUUID()
  db.transaction(() => {
    db.prepare(
      `INSERT INTO archive_bindings(unit_id, binding_id, page_id, row_id, revision, person_id, confirmed_by)
       VALUES(?, ?, ?, ?, ?, ?, ?)`
    ).run(unitId, bindingId, input.pageId, input.rowId, input.revision, input.personId, cleanActor)

    recordActivity(db, unitId, 'confirm_binding', cleanActor, 'binding', bindingId, `v${input.revision}`, {
      pageId: input.pageId,
      rowId: input.rowId,
      personId: input.personId
    })
  })()
  return { bindingId }
}

export function assertCurrentArchiveRow(
  db: Database,
  unitId: string,
  target: { pageId: string; rowId: string; runId?: string }
): void {
  // Host-issued row IDs belong to one OCR run. Validate before revoking any binding.
  const row = db.prepare(`SELECT r.run_id FROM archive_rows r
    WHERE r.unit_id=? AND r.page_id=? AND r.row_id=? AND r.run_id=(
      SELECT run_id FROM archive_runs WHERE unit_id=? AND page_id=? ORDER BY rowid DESC LIMIT 1
    )`).get(unitId, target.pageId, target.rowId, unitId, target.pageId) as { run_id: string } | undefined
  if (!row || (target.runId !== undefined && row.run_id !== target.runId)) {
    throw new Error('未找到目标识别行或识别结果已更新，请刷新后重试。')
  }
}

/** 将纸面被手动画线划掉/作废的行记录为不可绑定的复核版本（若已有生效绑定，先自动撤销再作废，全程留审计链）。 */
export function markArchiveRowVoided(
  db: Database,
  unitId: string,
  input: { pageId: string; rowId: string; runId: string; reason?: string },
  actor: string
): ArchiveRowRevisionItem {
  const cleanActor = requireActor(actor)
  assertCurrentArchiveRow(db, unitId, input)
  const reason = String(input.reason ?? '').trim() || '纸面划掉/作废'
  const activeBinding = db
    .prepare<[string, string, string], { binding_id: string }>(
      `SELECT binding_id FROM archive_bindings
       WHERE unit_id = ? AND page_id = ? AND row_id = ? AND revoked_at IS NULL
       LIMIT 1`
    )
    .get(unitId, input.pageId, input.rowId)
  if (activeBinding?.binding_id) {
    revokeArchiveBinding(db, unitId, { bindingId: activeBinding.binding_id, reason: `标记作废：${reason}` }, cleanActor)
  }
  return saveArchiveReviewRevision(
    db,
    unitId,
    {
      pageId: input.pageId,
      rowId: input.rowId,
      runId: input.runId,
      reviewedCells: [VOIDED_ROW_MARKER, reason]
    },
    cleanActor
  )
}

export function revokeArchiveBinding(
  db: Database,
  unitId: string,
  input: ArchiveRevokeBindingInput,
  actor: string
): void {
  const cleanActor = requireActor(actor)
  const reason = String(input.reason ?? '').trim()
  if (!reason) throw new Error('撤销绑定必须填写理由。')
  db.transaction(() => {
    const result = db
      .prepare(
        `UPDATE archive_bindings SET revoked_at = CURRENT_TIMESTAMP, reason = ?
         WHERE unit_id = ? AND binding_id = ?`
      )
      .run(reason, unitId, input.bindingId)
    if (result.changes === 0) throw new Error('未找到可撤销的绑定记录。')
    recordActivity(db, unitId, 'revoke_binding', cleanActor, 'binding', input.bindingId, reason, {})
  })()
}

export function recordArchiveEvent(
  db: Database,
  unitId: string,
  input: ArchiveRecordEventInput,
  actor: string
): { eventId: string } {
  const cleanActor = requireActor(actor)
  const eventId = randomUUID()
  db.transaction(() => {
    db.prepare(
      `INSERT INTO archive_events(
         unit_id, event_id, person_id, event_kind, approval_date,
         benefit_month, pay_month, backpay_end_month, amount_cents, raw_amount_text,
         basis_ref, binding_id, recorded_by
       ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      unitId,
      eventId,
      input.personId,
      input.eventKind,
      input.approvalDate ?? null,
      input.benefitMonth ?? null,
      input.payMonth ?? null,
      input.backpayEndMonth ?? null,
      input.amountCents ?? null,
      String(input.rawAmountText ?? ''),
      String(input.basisRef ?? ''),
      input.bindingId ?? null,
      cleanActor
    )
    recordActivity(db, unitId, 'record_event', cleanActor, 'event', eventId, String(input.basisRef ?? ''), {
      personId: input.personId,
      eventKind: input.eventKind
    })
  })()
  return { eventId }
}

export function getArchivePersonTimeline(db: Database, unitId: string, personId: string): ArchivePersonTimeline {
  const person = getArchivePersonSummary(db, unitId, personId)
  if (!person) throw new Error(`未找到人员档案：${personId}`)

  const positions: ArchivePositionItem[] = db
    .prepare<
      [string, string],
      { position_id: string; historical_name: string; personnel_no: string; first_month: number; last_month: number | null }
    >(
      `SELECT position_id, historical_name, personnel_no, first_month, last_month
       FROM archive_positions WHERE unit_id = ? AND person_id = ? ORDER BY first_month ASC`
    )
    .all(unitId, personId)
    .map((p) => ({
      positionId: p.position_id,
      historicalName: p.historical_name,
      personnelNo: p.personnel_no,
      firstMonth: p.first_month,
      lastMonth: p.last_month ?? null
    }))

  const bindings = db
    .prepare<
      [string, string],
      {
        binding_id: string
        page_id: string
        batch_id: string
        page_no: number
        row_id: string
        revision: number
        confirmed_by: string
        confirmed_at: string
        revoked_at: string | null
        reason: string | null
      }
    >(
      `SELECT b.binding_id, b.page_id, p.batch_id, p.page_no, b.row_id, b.revision,
              b.confirmed_by, b.confirmed_at, b.revoked_at, b.reason
       FROM archive_bindings b
       JOIN archive_pages p USING(unit_id, page_id)
       WHERE b.unit_id = ? AND b.person_id = ?
       ORDER BY b.confirmed_at DESC`
    )
    .all(unitId, personId)
    .map((b) => ({
      bindingId: b.binding_id,
      pageId: b.page_id,
      batchId: b.batch_id,
      pageNo: b.page_no,
      rowId: b.row_id,
      revision: b.revision,
      personId,
      archiveNo: person.archiveNo,
      historicalName: person.latestName,
      confirmedBy: b.confirmed_by,
      confirmedAt: b.confirmed_at,
      revokedAt: b.revoked_at ?? null,
      reason: b.reason ?? null
    }))

  const events: ArchiveEventItem[] = db
    .prepare<
      [string, string],
      {
        event_id: string
        event_kind: ArchiveEventKind
        approval_date: string | null
        benefit_month: number | null
        pay_month: number | null
        backpay_end_month: number | null
        amount_cents: number | null
        raw_amount_text: string
        basis_ref: string
        binding_id: string | null
        recorded_by: string
        recorded_at: string
        revoked_at: string | null
        revoke_reason: string | null
        hub_event_uid: string | null
        hub_event_version: number | null
        hub_ack_status: string | null
      }
    >(
      `SELECT event_id, event_kind, approval_date, benefit_month, pay_month, backpay_end_month,
              amount_cents, raw_amount_text, basis_ref, binding_id, recorded_by, recorded_at,
              revoked_at, revoke_reason, hub_event_uid, hub_event_version, hub_ack_status
       FROM archive_events WHERE unit_id = ? AND person_id = ?
       ORDER BY coalesce(benefit_month, 999999) DESC, recorded_at DESC`
    )
    .all(unitId, personId)
    .map((e) => ({
      eventId: e.event_id,
      eventKind: e.event_kind,
      approvalDate: e.approval_date ?? null,
      benefitMonth: e.benefit_month ?? null,
      payMonth: e.pay_month ?? null,
      backpayEndMonth: e.backpay_end_month ?? null,
      amountCents: e.amount_cents ?? null,
      rawAmountText: e.raw_amount_text,
      basisRef: e.basis_ref,
      bindingId: e.binding_id ?? null,
      recordedBy: e.recorded_by,
      recordedAt: e.recorded_at,
      revokedAt: e.revoked_at ?? null,
      revokeReason: e.revoke_reason ?? null,
      hubEventUid: e.hub_event_uid ?? null,
      hubEventVersion: e.hub_event_version ?? null,
      hubAckStatus: e.hub_ack_status ?? null
    }))

  return { person, positions, bindings, events }
}

// Electron 的 nativeImage 读取原始像素。OCR 在旋转前还会应用相机的 EXIF 方向。
export function exifOrientation(bytes: Buffer): number {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return 1
  for (let p = 2; p + 4 <= bytes.length && bytes[p] === 0xff;) {
    const marker = bytes[p + 1]
    const length = bytes.readUInt16BE(p + 2)
    const end = p + 2 + length
    if (marker === 0xda || length < 2 || end > bytes.length) break
    if (marker === 0xe1 && length >= 16 && bytes.toString('ascii', p + 4, p + 10) === 'Exif\0\0') {
      const tiff = bytes.subarray(p + 10, end)
      const le = tiff.toString('ascii', 0, 2) === 'II'
      const short = (offset: number) => le ? tiff.readUInt16LE(offset) : tiff.readUInt16BE(offset)
      const start = le ? tiff.readUInt32LE(4) : tiff.readUInt32BE(4)
      if (start + 2 > tiff.length) return 1
      const count = short(start)
      for (let i = 0; i < count; i++) {
        const pos = start + 2 + i * 12
        if (pos + 12 > tiff.length) break
        if (short(pos) === 274 && short(pos + 2) === 3) return short(pos + 8)
      }
    }
    p = end
  }
  return 1
}

export function orientArchiveBitmap(bitmap: Buffer, width: number, height: number, turn: number, exif: number) {
  const rotation = (turn + ([0, 0, 0, 2, 2, 3, 1, 1, 3][exif] ?? 0)) % 4
  const mirror = [2, 4, 5, 7].includes(exif)
  if (!rotation && !mirror) return { bitmap, width, height }
  const pixels = new Uint32Array(bitmap.buffer, bitmap.byteOffset, width * height)
  const out = new Uint32Array(pixels.length)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const u = mirror ? width - x - 1 : x
      const index = rotation === 1 ? u * height + height - 1 - y
        : rotation === 2 ? (height - 1 - y) * width + width - 1 - u
        : rotation === 3 ? (width - 1 - u) * height + y : y * width + u
      out[index] = pixels[y * width + x]
    }
  }
  return { bitmap: Buffer.from(out.buffer), width: rotation % 2 ? height : width, height: rotation % 2 ? width : height }
}

export function archivePhotoGroup(months: string[], type: ArchiveBatchChangeType | '', title: string, fallbackYear = 0, pageYear?: number) {
  const dates = [...new Set(months.filter(m => /^(19|20)\d{2}-(0[1-9]|1[0-2])$/.test(m)))].sort()
  const years = new Set(dates.map(m => Number(m.slice(0,4))))
  if (fallbackYear && (!months.length || months.includes(''))) years.add(fallbackYear)
  const year = pageYear !== undefined ? pageYear + '年' : years.size > 1 ? '跨年度' : !years.size || (!fallbackYear && months.includes('')) ? '年份待确认' : [...years][0]+'年'
  const kind = type || (/定级|见习|转正/.test(title) ? 'probation_regular' : /调标|工资标准/.test(title) ? 'salary_standard' :
    /晋级|晋薪|晋升薪级/.test(title) ? 'grade_promotion' : /职称|聘任|岗位/.test(title) ? 'post_appointment' : 'other')
  const label = {grade_promotion:'每年一次正常晋级',salary_standard:'工资标准调整',probation_regular:'新进人员定级',
    post_appointment:'岗位变动',other:'其他工资变动'}[kind]
  const period = dates.length ? [dates[0],...(dates.length>1 ? [dates[dates.length-1]] : [])].join('至').replace(/-/g,'.') : year
  return { year, label, period }
}

function classifiedPhoto(db: Database, root: string, unit: string, page: string, forbidden: readonly string[], failed: boolean) {
  const row = db.prepare('SELECT batch_id,page_no FROM archive_pages WHERE unit_id=? AND page_id=?').get(unit,page) as
    {batch_id:string;page_no:number}
  const meta = getArchiveBatchMetadata(db,unit,row.batch_id)
  const info = archiveDates(db,unit).get(page)
  const override = getArchivePageYearOverride(db,unit,page)
  const group = archivePhotoGroup(info?.months ?? [],info?.detectedType || meta.changeType || '',meta.title,rowArchiveYear('',meta),override)
  const base = validateArchiveStorageRoot(join(dirname(root),basename(root).replace('工资档案原件','工资档案图片')),forbidden)
  const dir = validateArchiveStorageRoot(join(base,failed ? '识别失败' : group.year,group.label),forbidden)
  const name = [failed ? '待核' : group.period,group.label,String(row.page_no).padStart(3,'0'),page].join('_')+'.jpg'
  return {base,dir,path:join(dir,name)}
}

function orientedPagePath(root: string, unitId: string, pageId: string, forbiddenRoots: readonly string[]) {
  if (!/^[a-f0-9-]{36}$/i.test(pageId)) throw new Error('无效的档案页标识')
  const dir = validateArchiveStorageRoot(
    join(root, ARCHIVE_CACHE_DIR_NAME, '正向副本', assertValidArchiveUnitId(unitId)), forbiddenRoots
  )
  return { dir, path: join(dir, pageId + '.jpg') }
}

/** 仅保存可再生的查看副本，原件、哈希和离线备份不变。 */
export function cacheOrientedArchivePage(
  root: string, unitId: string, pageId: string, bytes: Buffer,
  layout: { turn: number }, forbiddenRoots: readonly string[] = [], onlyMissing = false, db?: Database, failed = false
): void {
  if (!process.versions.electron || process.env.ELECTRON_RUN_AS_NODE === '1') return
  try {
    const legacy = orientedPagePath(root, unitId, pageId, forbiddenRoots)
    const group = db && /^工资档案原件2?$/.test(basename(root)) ?
      classifiedPhoto(db,root,unitId,pageId,forbiddenRoots,failed) : undefined
    const { dir, path } = group ?? legacy
    const marker = legacy.path + '.json'
    if (onlyMissing && existsSync(path)) return
    let previous = ''
    if (group && existsSync(marker)) {
      const old = JSON.parse(readFileSync(marker,'utf8'))
      if (typeof old.path === 'string' && old.path.startsWith(group.base + '\\') && old.path.endsWith('_'+pageId+'.jpg')) {
        const verified = validateArchiveStorageRoot(old.path,forbiddenRoots)
        if (existsSync(verified) && createHash('sha256').update(readFileSync(verified)).digest('hex') === old.sha) previous = verified
      }
    }
    if (group && existsSync(path) && previous !== path) throw new Error('已存在手工修改的分类图片，保留现有文件')
    const { nativeImage } = require('electron') as typeof import('electron')
    if (!nativeImage) return
    const source = nativeImage.createFromBuffer(bytes)
    const { width, height } = source.getSize()
    if (!width || !height || width * height > 24_000_000) throw new Error('图片尺寸异常')
    const oriented = orientArchiveBitmap(source.toBitmap(), width, height, layout.turn, exifOrientation(bytes))
    const jpeg = nativeImage.createFromBitmap(oriented.bitmap, { width: oriented.width, height: oriented.height }).toJPEG(96)
    if (!jpeg.length) throw new Error('图片编码失败')
    mkdirSync(dir, { recursive: true })
    const tmp = join(dir, randomUUID() + '.tmp')
    try {
      writeFileSync(tmp, jpeg, { flag: 'wx' })
      renameSync(tmp, path)
      if (group) {
        mkdirSync(legacy.dir, {recursive:true})
        writeFileSync(marker,JSON.stringify({path,sha:createHash('sha256').update(jpeg).digest('hex')}))
        if (previous && previous !== path) rmSync(previous)
        if (existsSync(legacy.path)) rmSync(legacy.path)
      }
    } finally {
      rmSync(tmp, { force: true })
    }
  } catch (error) {
    console.warn('工资档案正向副本生成失败，原件及识别结果仍保留', error)
  }
}

export function refreshArchiveCopies(db: Database, root: string, unit: string, forbidden: readonly string[],
  filter: {pageId?:string;batchId?:string}) {
  if (!process.versions.electron || process.env.ELECTRON_RUN_AS_NODE === '1') return
  const pages = db.prepare('SELECT page_id,sha256,byte_length FROM archive_pages JOIN archive_files USING(unit_id,file_id) '+
    'WHERE unit_id=? AND '+(filter.pageId ? 'page_id=?' : 'batch_id=?')).all(unit,filter.pageId || filter.batchId) as
    Array<{page_id:string;sha256:string;byte_length:number}>
  function next() {
    const page = pages.pop()
    if (!page || !db.open) return
    try {
      const layout = loadLatestPageOcrLayoutMeta(db,unit,page.page_id)
      if (layout) {
        const original = readArchiveOriginal(root,unit,page.sha256,page.byte_length,forbidden)
        cacheOrientedArchivePage(root,unit,page.page_id,original.bytes,layout,forbidden,true,db)
      }
    } catch (error) { console.warn('更新分类图片失败',error) }
    if (pages.length) setTimeout(next,80).unref()
  }
  setImmediate(next)
}

// 本机升级后首次有权查看原件时，为该单位旧页逐张补齐副本。每次只解码一页。
const scheduledUnits = new WeakMap<Database, Set<string>>()
function scheduleMissingArchiveCopies(db: Database, root: string, unitId: string, forbiddenRoots: readonly string[]) {
  if (!process.versions.electron || process.env.ELECTRON_RUN_AS_NODE === '1') return
  const units = scheduledUnits.get(db) ?? new Set<string>()
  if (units.has(unitId)) return
  units.add(unitId)
  scheduledUnits.set(db, units)
  const pages = db.prepare<[string], { page_id: string; sha256: string; byte_length: number }>(
    `SELECT p.page_id, f.sha256, f.byte_length FROM archive_pages p
     JOIN archive_files f USING(unit_id, file_id) WHERE p.unit_id = ?`
  ).all(unitId)
  function next() {
    if (!db.open) return
    const page = pages.pop()
    if (!page) return
    try {
      const layout = loadLatestPageOcrLayoutMeta(db, unitId, page.page_id)
      if (!layout || existsSync(orientedPagePath(root, unitId, page.page_id, forbiddenRoots).path + '.json')) return
      const original = readArchiveOriginal(root, unitId, page.sha256, page.byte_length, forbiddenRoots)
      cacheOrientedArchivePage(root, unitId, page.page_id, original.bytes, layout, forbiddenRoots, true, db)
    } catch (error) {
      console.warn('跳过无法生成正向副本的旧档案页', error)
    } finally {
      if (pages.length) setTimeout(next, 500).unref()
    }
  }
  setTimeout(next, 500).unref()
}

/** 读取原图并返回 dataUrl，实时校验 SHA-256，绝不向渲染层泄露本机绝对路径。 */
export function readArchiveFilePreview(
  db: Database,
  originalsRoot: string,
  unitId: string,
  fileId: string,
  actor: string,
  forbiddenRoots: readonly string[] = [],
  knownSha256?: string
): ArchiveOriginalPreview {
  const cleanActor = requireActor(actor)
  const fileRow = db
    .prepare<[string, string], { sha256: string; byte_length: number }>(
      'SELECT sha256, byte_length FROM archive_files WHERE unit_id = ? AND file_id = ?'
    )
    .get(unitId, fileId)
  if (!fileRow) throw new Error(`未找到原件登记记录：${fileId}`)

  const original = readArchiveOriginal(originalsRoot, unitId, fileRow.sha256, fileRow.byte_length, forbiddenRoots)
  // 原件用于按需生成内存预览，不再额外写入永久分类 JPEG。
  recordOriginalView(db, unitId, cleanActor, fileId, fileRow.sha256.slice(0, 12))
  const mime = original.ext === 'png' ? 'image/png' : 'image/jpeg'
  return {
    fileId,
    sha256: fileRow.sha256,
    ext: original.ext,
    byteLength: original.bytes.length,
    dataUrl: knownSha256 === fileRow.sha256 ? '' : `data:${mime};base64,${original.bytes.toString('base64')}`
  }
}

export function buildArchiveAuditSummary(
  db: Database,
  originalsRoot: string,
  forbiddenRoots: readonly string[] = []
): ArchiveAuditSummary {
  const report = auditArchiveOriginals(db, originalsRoot, forbiddenRoots)
  return {
    checkedAt: report.checkedAt,
    totalDbFiles: report.totalDbFiles,
    verifiedCount: report.verifiedCount,
    missingCount: report.missing.length,
    corruptedCount: report.corrupted.length,
    orphanCount: report.orphans.length,
    stagingLeftoverCount: report.stagingLeftovers.length,
    healthy: report.healthy,
    details: {
      missing: report.missing,
      corrupted: report.corrupted,
      orphans: report.orphans,
      stagingLeftovers: report.stagingLeftovers
    }
  }
}

function maskIdentityNumber(idCard: string): string {
  const clean = String(idCard ?? '').replace(/\s+/g, '').toUpperCase()
  if (clean.length >= 10) return clean.slice(0, 3) + '*'.repeat(Math.max(4, clean.length - 7)) + clean.slice(-4)
  return clean ? '***' : ''
}

function hashIdentityNumber(idCard: string): string | null {
  const clean = String(idCard ?? '').replace(/\s+/g, '').toUpperCase()
  if (!clean) return null
  return createHash('sha256').update(clean).digest('hex')
}

function tableExists(db: Database, tableName: string): boolean {
  const row = db
    .prepare<[string], { n: number }>(`SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = ?`)
    .get(tableName)
  return Number(row?.n ?? 0) > 0
}

/**
 * 严格只读：从本机三张工资表与历史工资记录聚合候选人员清单（绝不写工资表，也不自动建档）。
 * 返回脱敏证件号与 SHA-256 哈希，供经办人勾选后一键建档并绑定身份哈希。
 */
export function listSalaryCandidatePeople(
  db: Database,
  unitId: string,
  unitKey?: string
): ArchiveSalaryCandidatePerson[] {
  const existingHashes = new Set(
    db
      .prepare<[string], { identity_hash: string }>(
        'SELECT identity_hash FROM archive_identities WHERE unit_id = ? AND revoked_at IS NULL'
      )
      .all(unitId)
      .map((r) => r.identity_hash)
  )
  const existingNames = new Set(
    db
      .prepare<[string], { historical_name: string }>(
        'SELECT historical_name FROM archive_positions WHERE unit_id = ?'
      )
      .all(unitId)
      .map((r) => r.historical_name)
  )

  const candidates = new Map<string, ArchiveSalaryCandidatePerson>()
  const defaultMonth = Number(`${new Date().getFullYear()}01`)

  const addCandidate = (
    nameRaw: unknown,
    idCardRaw: unknown,
    personnelNoRaw: unknown,
    sourceLabel: string,
    earliestMonth?: number
  ) => {
    const name = String(nameRaw ?? '').trim()
    if (!name) return
    const idCard = String(idCardRaw ?? '').replace(/\s+/g, '').toUpperCase()
    const idHash = hashIdentityNumber(idCard)
    const personnelNo = String(personnelNoRaw ?? '').trim()
    const key = idHash ? `id:${idHash}` : `name:${name}`
    const monthVal =
      earliestMonth && earliestMonth >= 190001 && earliestMonth <= 999912 ? earliestMonth : defaultMonth

    const prev = candidates.get(key)
    if (prev) {
      if (!prev.personnelNo && personnelNo) prev.personnelNo = personnelNo
      if (monthVal < prev.suggestedFirstMonth) prev.suggestedFirstMonth = monthVal
      return
    }
    const alreadyInArchive = idHash ? existingHashes.has(idHash) : existingNames.has(name)
    candidates.set(key, {
      key,
      name,
      personnelNo,
      identityHash: idHash,
      identityMask: maskIdentityNumber(idCard),
      sourceLabel,
      suggestedArchiveNo: personnelNo || (idHash ? `P${idHash.slice(0, 6).toUpperCase()}` : `N-${candidates.size + 1}`),
      suggestedFirstMonth: monthVal,
      alreadyInArchive
    })
  }

  // 1) 读取当月三张权威工资表（只读）
  for (const sheetName of ['在职工资', '退休工资', '其他工资'] as const) {
    if (!tableExists(db, sheetName)) continue
    const cols = (db.pragma(`table_info("${sheetName}")`) as Array<{ name: string }>).map((c) => c.name)
    const nameCol = cols.find((c) => c === '姓名' || c === '姓名*')
    if (!nameCol) continue
    const idCol = cols.find((c) => c === '证件号码*' || c === '证件号码' || c === '身份证号码' || c === '身份证号')
    const noCol = cols.find((c) => c === '人员编号' || c === '个人编号' || c === '工号')
    const selectCols = [
      `"${nameCol}" AS name_val`,
      idCol ? `"${idCol}" AS id_val` : `'' AS id_val`,
      noCol ? `"${noCol}" AS no_val` : `'' AS no_val`
    ].join(', ')
    const rows = db.prepare(`SELECT ${selectCols} FROM "${sheetName}"`).all() as Array<{
      name_val: unknown
      id_val: unknown
      no_val: unknown
    }>
    for (const row of rows) {
      addCandidate(row.name_val, row.id_val, row.no_val, sheetName)
    }
  }

  // 2) 补充读取历史工资记录（补齐已退休/调出历史人员，只读）
  if (tableExists(db, 'history_salary_periods') && tableExists(db, 'history_salary_records')) {
    const cleanKey = String(unitKey ?? '').trim()
    const rows = (
      cleanKey
        ? db
            .prepare<
              [string, string, string],
              { name: string; id_card: string; min_period: number }
            >(
              `SELECT r.name, r.id_card, MIN(p.year * 100 + p.month) AS min_period
               FROM history_salary_records r
               JOIN history_salary_periods p ON p.id = r.period_id
               WHERE (p.unit_key = ? OR p.unit_code = ? OR p.unit_name = ?)
                 AND r.batch_id NOT LIKE 'schoolhire-close:%'
               GROUP BY r.name, r.id_card`
            )
            .all(cleanKey, cleanKey, cleanKey)
        : db
            .prepare<[], { name: string; id_card: string; min_period: number }>(
              `SELECT r.name, r.id_card, MIN(p.year * 100 + p.month) AS min_period
               FROM history_salary_records r
               JOIN history_salary_periods p ON p.id = r.period_id
               WHERE r.batch_id NOT LIKE 'schoolhire-close:%'
               GROUP BY r.name, r.id_card`
            )
            .all()
    )
    for (const row of rows) {
      addCandidate(row.name, row.id_card, '', '历史工资', Number(row.min_period))
    }
  }

  return [...candidates.values()].sort(
    (a, b) => Number(a.alreadyInArchive) - Number(b.alreadyInArchive) || a.name.localeCompare(b.name, 'zh-CN')
  )
}

/** 经办人确认勾选后，批量建档并可选写入已确认身份哈希（已存在的档案号或身份哈希跳过，不覆盖）。 */
export function batchCreateArchivePeopleFromCandidates(
  db: Database,
  unitId: string,
  items: ArchiveBatchCreatePersonItem[],
  actor: string
): ArchiveBatchCreatePeopleResult {
  const cleanActor = requireActor(actor)
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error('请至少勾选一名候选人员。')
  }

  const createdPersonIds: string[] = []
  let skippedCount = 0

  const findArchiveNo = db.prepare<[string, string], { person_id: string }>(
    'SELECT person_id FROM archive_people WHERE unit_id = ? AND archive_no = ?'
  )
  const findIdentityHash = db.prepare<[string, string], { person_id: string }>(
    `SELECT person_id FROM archive_identities
     WHERE unit_id = ? AND source = 'payroll_id_card' AND identity_hash = ? AND revoked_at IS NULL`
  )

  db.transaction(() => {
    for (const item of items) {
      const archiveNo = String(item.archiveNo ?? '').trim()
      const historicalName = String(item.historicalName ?? '').trim()
      const personnelNo = String(item.personnelNo ?? '').trim() || archiveNo
      const idHash = item.identityHash ? String(item.identityHash).trim().toLowerCase() : null
      if (!archiveNo || !historicalName) {
        skippedCount += 1
        continue
      }
      if (findArchiveNo.get(unitId, archiveNo) || (idHash && findIdentityHash.get(unitId, idHash))) {
        skippedCount += 1
        continue
      }

      const personId = randomUUID()
      const positionId = randomUUID()
      db.prepare('INSERT INTO archive_people(unit_id, person_id, archive_no, person_uid) VALUES(?, ?, ?, NULL)').run(
        unitId,
        personId,
        archiveNo
      )
      db.prepare(
        `INSERT INTO archive_positions(unit_id, position_id, person_id, historical_name, personnel_no, first_month, last_month)
         VALUES(?, ?, ?, ?, ?, ?, NULL)`
      ).run(unitId, positionId, personId, historicalName, personnelNo, item.firstMonth)

      if (idHash && /^[0-9a-f]{64}$/.test(idHash)) {
        db.prepare(
          `INSERT INTO archive_identities(unit_id, identity_id, person_id, source, identity_hash, identity_mask, valid_from, confirmed_by)
           VALUES(?, ?, ?, 'payroll_id_card', ?, ?, ?, ?)`
        ).run(unitId, randomUUID(), personId, idHash, String(item.identityMask ?? ''), item.firstMonth, cleanActor)
      }

      recordActivity(db, unitId, 'batch_create_person', cleanActor, 'person', personId, archiveNo, {
        archiveNo,
        historicalName,
        hasIdentityHash: Boolean(idHash)
      })
      createdPersonIds.push(personId)
    }
  })()

  return {
    createdCount: createdPersonIds.length,
    skippedCount,
    createdPersonIds
  }
}
