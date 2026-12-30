import { randomUUID } from 'node:crypto'
import { checkArchiveArithmetic } from '../../shared/archiveArithmetic'
import { writeFileSync } from 'node:fs'
import type { Database } from 'better-sqlite3'
import type {
  ArchiveBatchIssueItem,
  ArchiveBatchIssueKind,
  ArchiveBatchPublishPayload,
  ArchiveBatchPublishState,
  ArchiveBatchPublishStatus,
  ArchiveExportPublishPackageResult,
  ArchiveMaskRect,
  ArchivePageDetail,
  ArchivePageWhitelistMaskLayout,
  ArchivePublishPayloadItem,
  ArchivePublishPayloadPage,
  ArchiveUnitInfo
} from '../../shared/archiveTypes'
import { getUniqueDataOutputPath } from '../config/paths'
import {
  getArchiveBatchMetadata,
  getArchivePageBusinessYear,
  isPerspectiveReviewPending,
  listArchiveBatchPages
} from './archiveService'
import { buildSchoolTeacherIndex, getEnrichedArchivePageDetail } from './archiveAutoMatchService'
import { readArchiveOriginal } from './archiveStorage'

export const ARCHIVE_PUBLISH_MAX_IMAGE_BYTES = 500 * 1024 // <= 500 KB（对齐服务中台规范）
const ROW_INSET_PX = 2

type StoredPublishMeta = {
  kind: 'batch-publish'
  batchId: string
  status: ArchiveBatchPublishStatus
  publishedAt: string | null
  publishedBy: string | null
  recalledAt: string | null
  recalledBy: string | null
}

function publishTargetRef(batchId: string): string {
  return `batch-publish:${batchId}`
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

/**
 * 计算单页白名单遮罩坐标（与中台规范一致）：
 * - headerBox: 公共标题 + 审批意见 + 红章 + 表头（从页顶到首行数据顶部）
 * - footerStampBoxes: 表格底部的单位盖章/签字日期（不包含表内小计/合计行）
 * - rowBoxes: 每条可公开个人行，上下各安全内缩 2px 防止蹭到相邻同事文字
 * - summaryRowIds: 合计/小计行 ID（遮罩时必须隐藏）
 */
export function computePageWhitelistMaskLayout(detail: ArchivePageDetail): ArchivePageWhitelistMaskLayout | null {
  const meta = detail.layoutMeta
  if (!meta || meta.width <= 0 || meta.height <= 0) return null

  const { width, height, xs, bands, turn } = meta
  const latestRunId = detail.runs[detail.runs.length - 1]?.runId ?? meta.runId

  // 透视矫正页：严格使用逐行四边形外接框并向外扩张安全遮盖边距；
  // 一旦存在相邻行外接框重叠或缺少完整四边形坐标，直接禁止脱敏预览，严防邻行泄露。
  if (meta.perspectiveCorrected === true) {
    const quads = meta.rowQuads
    if (!quads || quads.length === 0 || quads.length !== bands.length) {
      return {
        pageId: detail.page.pageId,
        turn,
        width,
        height,
        headerBox: [0, 0, width, 0],
        footerStampBoxes: [],
        rowBoxes: {},
        rowCoverBoxes: {},
        summaryRowIds: [],
        maskBlockedReason: '透视矫正页缺少完整四边形行定位，无法保证脱敏遮盖完整，已禁止脱敏预览，请查看原图并人工复核。'
      }
    }
    const rawBboxes: ArchiveMaskRect[] = []
    const heights: number[] = []
    for (const q of quads) {
      const qxs = q.map((p) => p[0])
      const qys = q.map((p) => p[1])
      const minX = clamp(Math.floor(Math.min(...qxs)), 0, width - 1)
      const minY = clamp(Math.floor(Math.min(...qys)), 0, height - 1)
      const maxX = clamp(Math.ceil(Math.max(...qxs)), minX + 1, width)
      const maxY = clamp(Math.ceil(Math.max(...qys)), minY + 1, height)
      rawBboxes.push([minX, minY, maxX, maxY])
      heights.push(maxY - minY)
    }
    const sortedH = [...heights].sort((a, b) => a - b)
    const medH = sortedH[Math.floor(sortedH.length / 2)] ?? 24
    const expandY = Math.max(4, Math.round(medH * 0.08))
    const expandX = Math.max(4, Math.round(width * 0.003))
    const coverBboxes: ArchiveMaskRect[] = rawBboxes.map(([x0, y0, x1, y1]) => [
      clamp(x0 - expandX, 0, width - 1),
      clamp(y0 - expandY, 0, height - 1),
      clamp(x1 + expandX, 1, width),
      clamp(y1 + expandY, 1, height)
    ])

    const headerBottom = clamp(Math.min(...coverBboxes.map((c) => c[1])), 0, height)
    const footerTop = clamp(Math.max(...coverBboxes.map((c) => c[3])), headerBottom, height)
    const headerBox: ArchiveMaskRect = [0, 0, width, headerBottom]
    const footerStampBoxes: ArchiveMaskRect[] =
      height - footerTop >= 16 ? [[0, footerTop, width, height]] : []

    let overlapDetected = headerBottom <= 0
    if (!overlapDetected) {
      for (let i = 0; i < rawBboxes.length && !overlapDetected; i++) {
        for (let j = 0; j < coverBboxes.length; j++) {
          if (i === j) continue
          if (rawBboxes[i][1] < coverBboxes[j][3] && rawBboxes[i][3] > coverBboxes[j][1]) {
            overlapDetected = true
            break
          }
        }
      }
    }

    const summaryRowIds: string[] = []
    for (const row of detail.rows) {
      if (latestRunId && row.runId !== latestRunId) continue
      if (row.structured?.isSummaryRow) summaryRowIds.push(row.rowId)
    }

    if (overlapDetected) {
      return {
        pageId: detail.page.pageId,
        turn,
        width,
        height,
        headerBox,
        footerStampBoxes,
        rowBoxes: {},
        rowCoverBoxes: {},
        summaryRowIds,
        maskBlockedReason: '透视倾斜导致行四边形外接框与邻行安全遮罩重叠，无法保证脱敏遮盖完整，已禁止脱敏预览，请查看原图四边形定位并人工复核。'
      }
    }

    const rowBoxes: Record<string, ArchiveMaskRect> = {}
    const rowCoverBoxes: Record<string, ArchiveMaskRect> = {}
    for (const row of detail.rows) {
      if (latestRunId && row.runId !== latestRunId) continue
      const bbox = rawBboxes[row.rowIndex]
      const cover = coverBboxes[row.rowIndex]
      if (!bbox || !cover) continue
      rowCoverBoxes[row.rowId] = cover
      if (!row.structured?.isSummaryRow) {
        rowBoxes[row.rowId] = bbox
      }
    }
    return {
      pageId: detail.page.pageId,
      turn,
      width,
      height,
      headerBox,
      footerStampBoxes,
      rowBoxes,
      rowCoverBoxes,
      summaryRowIds
    }
  }

  const firstBandTop = bands.length > 0 ? clamp(bands[0][0], 0, height) : Math.round(height * 0.28)
  const lastBandBottom = bands.length > 0 ? clamp(bands[bands.length - 1][1], firstBandTop, height) : Math.round(height * 0.88)

  const headerBox: ArchiveMaskRect = [0, 0, width, firstBandTop]
  const footerStampBoxes: ArchiveMaskRect[] =
    height - lastBandBottom >= 16 ? [[0, lastBandBottom, width, height]] : []

  const tableLeft = xs.length >= 2 ? clamp(xs[0], 0, width) : 0
  const tableRight = xs.length >= 2 ? clamp(xs[xs.length - 1], tableLeft + 1, width) : width

  const rowBoxes: Record<string, ArchiveMaskRect> = {}
  const summaryRowIds: string[] = []

  for (const row of detail.rows) {
    if (latestRunId && row.runId !== latestRunId) continue
    const band = bands[row.rowIndex]
    if (!band) continue
    if (row.structured?.isSummaryRow) {
      summaryRowIds.push(row.rowId)
      continue
    }
    const y0 = clamp(band[0] + ROW_INSET_PX, 0, height - 1)
    const y1 = clamp(band[1] - ROW_INSET_PX, y0 + 1, height)
    rowBoxes[row.rowId] = [tableLeft, y0, tableRight, y1]
  }

  return {
    pageId: detail.page.pageId,
    turn,
    width,
    height,
    headerBox,
    footerStampBoxes,
    rowBoxes,
    summaryRowIds
  }
}

function loadStoredPublishMeta(db: Database, unitId: string, batchId: string): StoredPublishMeta {
  const row = db
    .prepare<[string, string], { payload_json: string }>(
      `SELECT payload_json FROM archive_jobs
       WHERE unit_id = ? AND job_kind = 'hub_sync' AND target_ref = ?
       ORDER BY rowid DESC LIMIT 1`
    )
    .get(unitId, publishTargetRef(batchId))
  if (row?.payload_json) {
    try {
      const parsed = JSON.parse(row.payload_json) as Partial<StoredPublishMeta>
      if (parsed.status === 'draft' || parsed.status === 'published' || parsed.status === 'recalled') {
        return {
          kind: 'batch-publish',
          batchId,
          status: parsed.status,
          publishedAt: parsed.publishedAt ?? null,
          publishedBy: parsed.publishedBy ?? null,
          recalledAt: parsed.recalledAt ?? null,
          recalledBy: parsed.recalledBy ?? null
        }
      }
    } catch {
      // ignore malformed
    }
  }
  return {
    kind: 'batch-publish',
    batchId,
    status: 'draft',
    publishedAt: null,
    publishedBy: null,
    recalledAt: null,
    recalledBy: null
  }
}

function persistPublishMeta(db: Database, unitId: string, meta: StoredPublishMeta, actor: string): void {
  const targetRef = publishTargetRef(meta.batchId)
  const existing = db
    .prepare<[string, string], { job_id: string }>(
      `SELECT job_id FROM archive_jobs
       WHERE unit_id = ? AND job_kind = 'hub_sync' AND target_ref = ?
       ORDER BY rowid DESC LIMIT 1`
    )
    .get(unitId, targetRef)
  const payload = JSON.stringify(meta)
  if (existing) {
    db.prepare(
      `UPDATE archive_jobs SET payload_json = ?, status = 'succeeded', updated_at = CURRENT_TIMESTAMP
       WHERE unit_id = ? AND job_id = ?`
    ).run(payload, unitId, existing.job_id)
  } else {
    db.prepare(
      `INSERT INTO archive_jobs(unit_id, job_id, job_kind, status, target_ref, engine_version, payload_json, attempts, created_by)
       VALUES(?, ?, 'hub_sync', 'succeeded', ?, 'publish-v1', ?, 1, ?)`
    ).run(unitId, randomUUID(), targetRef, payload, actor)
  }
}

const ISSUE_KIND_ORDER: Record<ArchiveBatchIssueKind, number> = {
  duplicate_name: 0,
  suspected_void: 1,
  perspective_review_pending: 2,
  unknown_layout: 2,
  arithmetic_mismatch: 2,
  standard_mismatch: 2,
  required_missing: 2,
  unprocessed_page: 3,
  unmatched: 4
}

/** 汇总指定批次的匹配就绪/重名/划掉/未匹配/未识别页统计、整批问题清单与当前发布状态。 */
export function getArchiveBatchPublishState(
  db: Database,
  unitId: string,
  batchId: string,
  unitKey?: string
): ArchiveBatchPublishState {
  const meta = loadStoredPublishMeta(db, unitId, batchId)
  const pages = listArchiveBatchPages(db, unitId, batchId)
  const teachers = buildSchoolTeacherIndex(db, unitKey)

  let readyRowCount = 0
  let duplicateRowCount = 0
  let suspectedVoidCount = 0
  let unmatchedRowCount = 0
  let voidedRowCount = 0
  let localOnlyRowCount = 0
  let unprocessedPageCount = 0
  let unknownLayoutRowCount = 0
  const issues: ArchiveBatchIssueItem[] = []

  for (const page of pages) {
    if (page.discarded) continue
    if (page.runCount === 0) {
      unprocessedPageCount += 1
      issues.push({
        kind: 'unprocessed_page',
        pageId: page.pageId,
        pageNo: page.pageNo,
        name: '整页未识别',
        changeSummary: '',
        note: '本页尚未执行离线 OCR 识别，发布时暂不含本页内容'
      })
      continue
    }

    const detail = getEnrichedArchivePageDetail(db, unitId, page.pageId, unitKey, teachers)
    const latestRunId = detail.runs[detail.runs.length - 1]?.runId ?? ''
    if(detail.layoutMeta?.templateVerified===false){
      unknownLayoutRowCount++;issues.push({kind:'unknown_layout',pageId:page.pageId,pageNo:page.pageNo,name:'整页版式',changeSummary:'',note:'标题已识别，但列名及列结构未充分验证，请核对原件后重新识别'})
    }
    if(isPerspectiveReviewPending(detail.layoutMeta)){
      issues.push({kind:'perspective_review_pending',pageId:page.pageId,pageNo:page.pageNo,name:'透视矫正待复核',changeSummary:'',note:'本页经 OpenCV 透视矫正重识，需人工对照原图核对并确认复核后才可发布'})
    }
    for (const row of detail.rows) {
      if (latestRunId && row.runId !== latestRunId) continue
      const standardIssues=detail.layoutMeta?.templateVerified===true?(row.calibration?.issues??[]).filter(i=>i.kind!=='arithmetic_mismatch'&&i.kind!=='context_missing'):[]
      if(standardIssues.length&&['ready','duplicate_name','unmatched'].includes(row.matchStatus??'')){
        const kind=standardIssues.some(i=>i.kind==='required_missing')?'required_missing':'standard_mismatch'
        issues.push({kind,pageId:page.pageId,pageNo:page.pageNo,rowId:row.rowId,runId:row.runId,rowIndex:row.rowIndex,name:row.structured?.name||'标准校验',changeSummary:'',note:standardIssues.map(i=>i.message).join('；')})
        if(row.matchStatus==='ready')continue
      }
      if (row.matchStatus === 'ready') {
        if(detail.layoutMeta?.templateVerified===true&&checkArchiveArithmetic(row.latestRevision?.reviewedCells??row.rawCells,detail.layoutMeta.headings).conflict){
          issues.push({kind:'arithmetic_mismatch',pageId:page.pageId,pageNo:page.pageNo,rowId:row.rowId,runId:row.runId,rowIndex:row.rowIndex,name:row.structured?.name||'金额异常',changeSummary:'',note:'工资小计、增资或补发算式不一致；核对原件后修正明细。'})
          continue
        }
        readyRowCount += 1
      } else if (row.matchStatus === 'duplicate_name') {
        duplicateRowCount += 1
        issues.push({
          kind: 'duplicate_name',
          pageId: page.pageId,
          pageNo: page.pageNo,
          rowId: row.rowId,
          runId: row.runId,
          rowIndex: row.rowIndex,
          name: row.structured?.name || '（未识别姓名）',
          changeSummary: row.structured?.changeSummary || '',
          note: row.matchNote || '全校重名待选（暂不公开，确认后更新发布即可补发）',
          duplicateCandidates: row.duplicateCandidates ?? []
        })
      } else if (row.matchStatus === 'suspected_void') {
        suspectedVoidCount += 1
        issues.push({
          kind: 'suspected_void',
          pageId: page.pageId,
          pageNo: page.pageNo,
          rowId: row.rowId,
          runId: row.runId,
          rowIndex: row.rowIndex,
          name: row.structured?.name || '（未识别姓名）',
          changeSummary: row.structured?.changeSummary || '',
          note: row.matchNote || '疑似纸面手写划掉（暂不公开，请核对后标作废或保留有效）'
        })
      } else if (row.matchStatus === 'unmatched') {
        unmatchedRowCount += 1
        issues.push({
          kind: 'unmatched',
          pageId: page.pageId,
          pageNo: page.pageNo,
          rowId: row.rowId,
          runId: row.runId,
          rowIndex: row.rowIndex,
          name: row.structured?.name || '（未识别姓名）',
          changeSummary: row.structured?.changeSummary || '',
          note: row.matchNote || '工资库未找到（可能已调出/辞职/退休，发布时自动跳过）',
          duplicateCandidates: row.duplicateCandidates ?? [],
          suggestedNameCorrection: row.suggestedNameCorrection ?? null
        })
      } else if (row.matchStatus === 'voided') {
        voidedRowCount += 1
      } else if (row.matchStatus === 'local_only') {
        localOnlyRowCount += 1
      } else if (row.kind === 'unknown' && !row.voided) {
        unknownLayoutRowCount += 1
        issues.push({
          kind: 'unknown_layout',
          pageId: page.pageId,
          pageNo: page.pageNo,
          rowId: row.rowId,
          runId: row.runId,
          rowIndex: row.rowIndex,
          name: row.structured?.name || '未知版式行',
          changeSummary: row.rawCells.filter(Boolean).slice(0, 4).join(' / '),
          note: row.matchNote || '未知版式待人工核对（发布时暂不公开）'
        })
      }
    }
  }

  issues.sort((a, b) => {
    const kDiff = ISSUE_KIND_ORDER[a.kind] - ISSUE_KIND_ORDER[b.kind]
    if (kDiff !== 0) return kDiff
    if (a.pageNo !== b.pageNo) return a.pageNo - b.pageNo
    return (a.rowIndex ?? -1) - (b.rowIndex ?? -1)
  })

  const batchMeta = getArchiveBatchMetadata(db, unitId, batchId)
  return {
    batchId,
    archiveYear: batchMeta.archiveYear,
    changeType: batchMeta.changeType,
    title: batchMeta.title,
    yearInferred: batchMeta.yearInferred,
    status: meta.status,
    publishedAt: meta.publishedAt,
    publishedBy: meta.publishedBy,
    recalledAt: meta.recalledAt,
    recalledBy: meta.recalledBy,
    readyRowCount,
    duplicateRowCount,
    suspectedVoidCount,
    unmatchedRowCount,
    voidedRowCount,
    localOnlyRowCount,
    unprocessedPageCount,
    unknownLayoutRowCount,
    issues
  }
}

/**
 * 财务确认发布 / 更新发布批次：
 * - 不论当前批次是否仍存在重名待选、疑似划掉或查无此人，均放行确认发布/更新发布，避免阻塞整批进度；
 * - 实际发布载荷仅包含已明确就绪（ready）的教师行，重名/划掉/未匹配行自动暂不公开，严防错发；
 * - 事后可在已发布状态下直接修改本批次并再次点击「更新发布」。
 */
export function publishArchiveBatch(
  db: Database,
  unitId: string,
  batchId: string,
  unitKey: string,
  actor: string
): ArchiveBatchPublishState {
  const cleanActor = String(actor ?? '').trim()
  if (!cleanActor) throw new Error('缺少经办人身份，无法确认发布。')

  const state = getArchiveBatchPublishState(db, unitId, batchId, unitKey)
  const isUpdate = state.status === 'published'

  const now = new Date().toISOString()
  persistPublishMeta(
    db,
    unitId,
    {
      kind: 'batch-publish',
      batchId,
      status: 'published',
      publishedAt: now,
      publishedBy: cleanActor,
      recalledAt: null,
      recalledBy: null
    },
    cleanActor
  )
  db.prepare(
    `INSERT INTO archive_activity(unit_id, activity_id, action, actor, target_type, target_id, basis_ref, detail_json)
     VALUES(?, ?, 'publish_batch', ?, 'batch', ?, ?, ?)`
  ).run(
    unitId,
    randomUUID(),
    cleanActor,
    batchId,
    batchId,
    JSON.stringify({
      isUpdate,
      readyRowCount: state.readyRowCount,
      duplicateRowCount: state.duplicateRowCount,
      suspectedVoidCount: state.suspectedVoidCount,
      unmatchedRowCount: state.unmatchedRowCount,
      voidedRowCount: state.voidedRowCount,
      localOnlyRowCount: state.localOnlyRowCount,
      unprocessedPageCount: state.unprocessedPageCount
    })
  )

  return getArchiveBatchPublishState(db, unitId, batchId, unitKey)
}

/** 撤回已发布批次（published -> recalled）。 */
export function recallArchiveBatch(
  db: Database,
  unitId: string,
  batchId: string,
  unitKey: string,
  actor: string
): ArchiveBatchPublishState {
  const cleanActor = String(actor ?? '').trim()
  if (!cleanActor) throw new Error('缺少经办人身份，无法撤回发布。')

  const prev = loadStoredPublishMeta(db, unitId, batchId)
  const now = new Date().toISOString()
  persistPublishMeta(
    db,
    unitId,
    {
      kind: 'batch-publish',
      batchId,
      status: 'recalled',
      publishedAt: prev.publishedAt,
      publishedBy: prev.publishedBy,
      recalledAt: now,
      recalledBy: cleanActor
    },
    cleanActor
  )
  db.prepare(
    `INSERT INTO archive_activity(unit_id, activity_id, action, actor, target_type, target_id, basis_ref, detail_json)
     VALUES(?, ?, 'recall_batch', ?, 'batch', ?, ?, '{}')`
  ).run(unitId, randomUUID(), cleanActor, batchId, batchId)

  return getArchiveBatchPublishState(db, unitId, batchId, unitKey)
}

/** 将原图按 <= 500 KB 上限压缩为 JPEG（仅在 Electron 运行时启用 nativeImage 压缩，超限时自动缩放降质）。 */
export function compressOriginalUnderLimit(
  bytes: Buffer,
  maxBytes = ARCHIVE_PUBLISH_MAX_IMAGE_BYTES
): { buffer: Buffer; mime: 'image/jpeg' } | null {
  if (!process.versions?.electron) {
    return bytes.length <= maxBytes ? { buffer: bytes, mime: 'image/jpeg' } : null
  }
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const electron = require('electron') as typeof import('electron')
    if (!electron?.nativeImage?.createFromBuffer) return null
    let img = electron.nativeImage.createFromBuffer(bytes)
    if (img.isEmpty()) return null

    for (const scale of [1, 0.85, 0.7, 0.55]) {
      const candidateImg =
        scale === 1
          ? img
          : img.resize({
              width: Math.max(800, Math.round(img.getSize().width * scale)),
              quality: 'good'
            })
      for (const quality of [82, 72, 62, 52, 42]) {
        const encoded = candidateImg.toJPEG(quality)
        if (encoded.length <= maxBytes) {
          return { buffer: encoded, mime: 'image/jpeg' }
        }
      }
    }
    const smallest = img.resize({ width: 1000, quality: 'good' }).toJPEG(38)
    return { buffer: smallest, mime: 'image/jpeg' }
  } catch {
    return null
  }
}

function extractRowEffectiveMonth(fields: Record<string, string>, rawCells: string[]): string {
  for (const key of ['起薪年月', '起薪时间', '变动时间']) {
    const val = String(fields[key] ?? '').trim()
    const m = /(20\d{2})[.\-/](0?[1-9]|1[0-2])/.exec(val)
    if (m) return `${m[1]}.${m[2].padStart(2, '0')}`
  }
  let best = ''
  let bestNum = 0
  for (let idx = 4; idx < rawCells.length; idx += 1) {
    const m = /(?:^|[^\d])(20\d{2})[.\-/](0?[1-9]|1[0-2])(?:[^\d]|$)/.exec(String(rawCells[idx] ?? '').trim())
    if (!m) continue
    const num = Number(m[1]) * 100 + Number(m[2])
    if (num > bestNum) {
      bestNum = num
      best = `${m[1]}.${m[2].padStart(2, '0')}`
    }
  }
  return best
}

/** 生成标准化发布载荷（对齐服务中台规范：整页压缩图 + 白名单坐标 + 结构化变动明细，仅含 ready 行）。 */
export function buildArchiveBatchPublishPayload(
  db: Database,
  originalsRoot: string,
  unit: ArchiveUnitInfo,
  batchId: string,
  actor: string,
  options?: {
    includeCompressedImages?: boolean
    forbiddenRoots?: readonly string[]
  }
): ArchiveBatchPublishPayload {
  const publishState = getArchiveBatchPublishState(db, unit.unitId, batchId, unit.unitKey)
  const batchPages = listArchiveBatchPages(db, unit.unitId, batchId)
  const teachers = buildSchoolTeacherIndex(db, unit.unitKey)
  const pages: ArchivePublishPayloadPage[] = []
  const items: ArchivePublishPayloadItem[] = []

  for (const page of batchPages) {
    const detail = getEnrichedArchivePageDetail(db, unit.unitId, page.pageId, unit.unitKey, teachers)
    if(getArchivePageBusinessYear(db,unit.unitId,page.pageId)===0||detail.layoutMeta?.templateVerified===false||isPerspectiveReviewPending(detail.layoutMeta)||
      (detail.layoutMeta?.templateVerified===true&&detail.rows.some(r=>r.runId===detail.runs.at(-1)?.runId&&r.matchStatus==='ready'&&((r.calibration?.issues??[]).some(i=>i.kind!=='context_missing')||checkArchiveArithmetic(r.latestRevision?.reviewedCells??r.rawCells,detail.layoutMeta!.headings).conflict))))continue
    const layout = computePageWhitelistMaskLayout(detail)
    if (layout?.maskBlockedReason) continue
    const latestRunId = detail.runs[detail.runs.length - 1]?.runId ?? ''

    const readyItemsForPage: ArchivePublishPayloadItem[] = []
    for (const row of detail.rows) {
      if (latestRunId && row.runId !== latestRunId) continue
      if (row.matchStatus !== 'ready') continue
      const identityHash = row.matchedTeacher?.identityHash
      if (!identityHash) continue
      readyItemsForPage.push({
        rowId: row.rowId,
        pageId: page.pageId,
        pageNo: page.pageNo,
        identityHash,
        identityMask: row.matchedTeacher?.identityMask ?? '',
        teacherName: row.matchedTeacher?.name ?? row.structured?.name ?? '',
        effectiveMonth: extractRowEffectiveMonth(row.structured?.fields ?? {}, row.latestRevision?.reviewedCells ?? row.rawCells),
        rowBox: layout?.rowBoxes[row.rowId] ?? null,
        changeSummary: row.structured?.changeSummary ?? '',
        fields: row.structured?.fields ?? {}
      })
    }

    if (readyItemsForPage.length === 0) continue

    const pageYear = getArchivePageBusinessYear(db, unit.unitId, page.pageId)
    const payloadPage: ArchivePublishPayloadPage = {
      ...(pageYear !== undefined ? { archiveYear: pageYear } : {}),
      pageId: page.pageId,
      pageNo: page.pageNo,
      sha256: page.sha256,
      turn: layout?.turn ?? 0,
      width: layout?.width ?? 0,
      height: layout?.height ?? 0,
      headerBox: layout?.headerBox ?? [0, 0, 0, 0],
      footerStampBoxes: layout?.footerStampBoxes ?? []
    }

    if (options?.includeCompressedImages) {
      try {
        const original = readArchiveOriginal(
          originalsRoot,
          unit.unitId,
          page.sha256,
          page.byteLength,
          options.forbiddenRoots
        )
        const compressed = compressOriginalUnderLimit(original.bytes)
        if (compressed) {
          payloadPage.compressedImageBase64 = compressed.buffer.toString('base64')
          payloadPage.compressedImageMime = compressed.mime
          payloadPage.compressedByteLength = compressed.buffer.length
        }
      } catch {
        // 缺少原件时仍输出结构化与坐标载荷，供离线核验定位
      }
    }

    pages.push(payloadPage)
    items.push(...readyItemsForPage)
  }

  return {
    schemaVersion: '1.0',
    unitKey: unit.unitKey,
    schoolUid: unit.schoolUid,
    batchId,
    archiveYear: publishState.archiveYear,
    changeType: publishState.changeType,
    batchTitle: publishState.title,
    status: publishState.status,
    generatedAt: new Date().toISOString(),
    generatedBy: actor,
    pages,
    items
  }
}

/** 导出本地核验发布包 (.json) 到「数据输出」根目录（严格平铺、自动防覆盖）。 */
export function exportArchivePublishVerificationPackage(
  db: Database,
  originalsRoot: string,
  unit: ArchiveUnitInfo,
  batchId: string,
  actor: string,
  options?: {
    includeCompressedImages?: boolean
    forbiddenRoots?: readonly string[]
    outputPathOverride?: string
  }
): ArchiveExportPublishPackageResult {
  const payload = buildArchiveBatchPublishPayload(db, originalsRoot, unit, batchId, actor, {
    includeCompressedImages: options?.includeCompressedImages ?? true,
    forbiddenRoots: options?.forbiddenRoots
  })
  const safeBatch = batchId.replace(/[\\/:*?"<>|]/g, '_')
  const filePath =
    options?.outputPathOverride ?? getUniqueDataOutputPath(`工资档案发布核验包_${safeBatch}.json`)
  writeFileSync(filePath, JSON.stringify(payload, null, 2), 'utf8')
  const maxImageBytes = payload.pages.reduce(
    (max, p) => Math.max(max, Number(p.compressedByteLength ?? 0)),
    0
  )
  return {
    filePath,
    batchId,
    pageCount: payload.pages.length,
    itemCount: payload.items.length,
    maxImageBytes
  }
}
