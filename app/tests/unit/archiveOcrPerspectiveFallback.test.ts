import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

vi.mock('../../src/main/config/developmentIsolation', () => ({
  isIsolatedDevelopment: () => false,
  assertDevelopmentFilePath: () => undefined,
  assertDevelopmentExternalAction: () => undefined
}))
vi.mock('../../src/main/config/paths', () => ({
  dataRoot: join(tmpdir(), 'mock-archive-perspective-data'),
  archiveOriginalsRoot: join(tmpdir(), 'mock-archive-perspective-originals'),
  getUniqueDataOutputPath: (name: string) => join(tmpdir(), name)
}))

import { ensureArchiveSchema } from '../../src/main/db/archiveSchema'
import {
  ARCHIVE_OCR_EXPECTED_ENGINE_SHA256,
  closeArchiveOcrPersistentWorkers,
  runArchivePageOcr,
  validateArchiveOcrPayload
} from '../../src/main/services/archiveOcrService'
import {
  confirmArchivePagePerspectiveReview,
  ensureArchiveUnit,
  getArchivePageDetail,
  importArchiveBatchFiles,
  isPerspectiveReviewPending,
  listArchiveBatchPages
} from '../../src/main/services/archiveService'
import {
  buildArchiveBatchPublishPayload,
  computePageWhitelistMaskLayout,
  getArchiveBatchPublishState
} from '../../src/main/services/archivePublishService'
import { listArchiveAutomaticSyncTargets } from '../../src/main/services/archiveHubSyncService'

const Sqlite = createRequire(import.meta.url)('better-sqlite3') as typeof import('better-sqlite3')

// Minimal valid 16x8 PNG so readImageDimensions / exifOrientation work cleanly
const SAMPLE_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAICAIAAAB9V64oAAAAFElEQVR4nGP8z8AARAwMDAxD2QAAT/4DAe1l0oAAAAAASUVORK5CYII=',
  'base64'
)
const SAMPLE_SHA = createHash('sha256').update(SAMPLE_PNG).digest('hex')

function findPython(): string {
  const res = spawnSync('python', ['-I', '-B', '-c', 'import sys; print(sys.executable)'], {
    windowsHide: true,
    encoding: 'utf8'
  })
  return res.status === 0 ? res.stdout.trim() : ''
}

const PYTHON_PATH = findPython()

describe('工资档案 OCR 透视矫正失败兜底与发布门禁（CV-01/02/03/04）', () => {
  let root: string
  let db: import('better-sqlite3').Database

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'archive-ocr-perspective-'))
    db = new Sqlite(join(root, 'archive.db'))
    ensureArchiveSchema(db)
  })

  afterEach(() => {
    closeArchiveOcrPersistentWorkers()
    try {
      db.close()
    } catch {
      // ignore
    }
    try {
      rmSync(root, { recursive: true, force: true })
    } catch {
      // ignore
    }
  })

  it('validateArchiveOcrPayload 严格校验透视标志、四边形坐标与逆矩阵', () => {
    const base = {
      v: 1,
      job: 'job-p',
      sha: SAMPLE_SHA,
      engine: ARCHIVE_OCR_EXPECTED_ENGINE_SHA256,
      turn: 0,
      angle: 0,
      width: 1200,
      height: 800,
      xs: [10, 200, 450, 700, 950, 1180],
      bands: [[100, 140]],
      rowQuads: [[[10, 102], [1180, 98], [1180, 138], [10, 142]]],
      perspectiveInvMatrix: [
        [1, 0, 0],
        [0, 1, 0],
        [0, 0, 1]
      ],
      headings: ['序号', '人员编号', '姓名', '岗位工资', '薪级工资'],
      rows: [['1', '1001', '模拟甲', '2651', '1234']],
      warnings: ['透视矫正重识，请复核'],
      templateVerified: true,
      perspectiveCorrected: true,
      perspectiveFallbackSkipped: false
    }
    const parsed = validateArchiveOcrPayload(base, 'job-p', SAMPLE_SHA)
    expect(parsed.perspectiveCorrected).toBe(true)
    expect(parsed.perspectiveFallbackSkipped).toBe(false)
    expect(parsed.rowQuads).toHaveLength(1)
    expect(() =>
      validateArchiveOcrPayload({ ...base, perspectiveCorrected: 'yes' }, 'job-p', SAMPLE_SHA)
    ).toThrow('透视矫正标志无效')
    expect(() =>
      validateArchiveOcrPayload({ ...base, perspectiveFallbackSkipped: 1 }, 'job-p', SAMPLE_SHA)
    ).toThrow('透视兜底跳过标志无效')
    expect(() =>
      validateArchiveOcrPayload({ ...base, rowQuads: [[[10, 100], [1500, 100], [1180, 140], [10, 140]]] }, 'job-p', SAMPLE_SHA)
    ).toThrow('透视行四边形坐标校验失败')
    expect(() =>
      validateArchiveOcrPayload({ ...base, perspectiveInvMatrix: [[1, 0], [0, 1]] }, 'job-p', SAMPLE_SHA)
    ).toThrow('逆透视矩阵格式无效')
  })

  it('CV-02 脱敏布局：相邻行四边形外接框重叠时直接禁止脱敏预览，无重叠时输出外扩安全遮罩框', () => {
    const baseDetail = {
      page: {
        pageId: 'p1',
        batchId: 'b1',
        pageNo: 1,
        fileId: 'f1',
        fileName: 'p1.png',
        sha256: SAMPLE_SHA,
        byteLength: SAMPLE_PNG.length,
        runCount: 1,
        rowCount: 2,
        mainRowCount: 2,
        continuationRowCount: 0,
        unknownRowCount: 0,
        boundRowCount: 0,
        voidedRowCount: 0,
        createdAt: '2026-12-30'
      },
      runs: [{ runId: 'r1', engine: 'test', template: 'grid-10col', rotation: 0 }],
      rows: [
        { rowId: 'row-1', runId: 'r1', rowIndex: 0, kind: 'main' as const, rawCells: [], warning: '', voided: false, voidReason: null, latestRevision: null, revisions: [], activeBinding: null, bindingHistory: [] },
        { rowId: 'row-2', runId: 'r1', rowIndex: 1, kind: 'main' as const, rawCells: [], warning: '', voided: false, voidReason: null, latestRevision: null, revisions: [], activeBinding: null, bindingHistory: [] }
      ]
    }

    // 倾斜较大：第 1 行右端 y=145 与第 2 行左端 y=135 的外接框存在明显重叠 -> 必须禁止脱敏预览
    const overlapping = computePageWhitelistMaskLayout({
      ...baseDetail,
      layoutMeta: {
        runId: 'r1',
        template: 'grid-10col',
        turn: 0,
        angle: 0,
        width: 1200,
        height: 800,
        xs: [20, 1180],
        bands: [[100, 140], [140, 180]],
        headings: ['姓名'],
        warnings: ['', ''],
        templateVerified: true,
        perspectiveCorrected: true,
        perspectiveReviewStatus: 'pending',
        rowQuads: [
          [[20, 95], [1180, 115], [1180, 155], [20, 135]],
          [[20, 135], [1180, 155], [1180, 195], [20, 175]]
        ]
      }
    })
    expect(overlapping?.maskBlockedReason).toContain('禁止脱敏预览')
    expect(Object.keys(overlapping?.rowBoxes ?? {})).toHaveLength(0)

    // 间距充足、无重叠 -> 允许脱敏预览并输出向外扩张的 rowCoverBoxes
    const clean = computePageWhitelistMaskLayout({
      ...baseDetail,
      layoutMeta: {
        runId: 'r1',
        template: 'grid-10col',
        turn: 0,
        angle: 0,
        width: 1200,
        height: 800,
        xs: [20, 1180],
        bands: [[120, 150], [190, 220]],
        headings: ['姓名'],
        warnings: ['', ''],
        templateVerified: true,
        perspectiveCorrected: true,
        perspectiveReviewStatus: 'confirmed',
        rowQuads: [
          [[20, 120], [1180, 122], [1180, 150], [20, 148]],
          [[20, 190], [1180, 192], [1180, 220], [20, 218]]
        ]
      }
    })
    expect(clean?.maskBlockedReason).toBeUndefined()
    expect(clean?.rowBoxes['row-1']).toBeDefined()
    expect(clean?.rowCoverBoxes?.['row-2']).toBeDefined()
    expect(clean!.rowCoverBoxes!['row-2'][1]).toBeLessThan(clean!.rowBoxes['row-2'][1])
    expect(clean!.rowCoverBoxes!['row-2'][3]).toBeGreaterThan(clean!.rowBoxes['row-2'][3])
  })

  function setupPage(fileName = 'page-1.png') {
    const unit = ensureArchiveUnit(db, '测试学校')
    const originalsRoot = join(root, 'originals')
    const batchId = `2024调动测试-${fileName}`
    importArchiveBatchFiles(db, originalsRoot, {
      unitId: unit.unitId,
      batchId,
      files: [{ fileName, bytes: SAMPLE_PNG, pageNo: 1 }],
      actor: 'tester'
    })
    const pages = listArchiveBatchPages(db, unit.unitId, batchId)
    return { unit, unitId: unit.unitId, batchId, originalsRoot, pageId: pages[0].pageId }
  }

  function writeMockWorker(
    mode:
      | 'already_verified'
      | 'failed_then_recovered'
      | 'unverified_then_recovered'
      | 'unverified_still_fails'
      | 'failed_skipped'
      | 'ambiguous_orientation'
      | 'missing_perspective_flag'
  ) {
    const logPath = join(root, `calls-${mode}.jsonl`)
    const scriptPath = join(root, `mock-worker-${mode}.py`)
    const headings10 = ['序号', '人员编号', '姓名', '性别', '工作时间', '岗位等级', '变动前小计', '变动后小计', '月增资额', '补发金额']
    const row10 = ['1', '10001', '模拟甲', '男', '2010.09', '专技十级', '3000', '3500', '500', '1000']
    const row10b = ['2', '10002', '模拟乙', '女', '2012.09', '专技九级', '3200', '3700', '500', '1000']
    const xs10 = [20, 100, 220, 340, 420, 560, 700, 840, 980, 1100, 1180]
    const quadsClean = [
      [[20, 120], [1180, 122], [1180, 152], [20, 150]],
      [[20, 190], [1180, 192], [1180, 222], [20, 220]]
    ]
    writeFileSync(
      scriptPath,
      `import sys, json, hashlib, base64, pathlib
engine = ${JSON.stringify(ARCHIVE_OCR_EXPECTED_ENGINE_SHA256)}
mode = ${JSON.stringify(mode)}
log_file = pathlib.Path(${JSON.stringify(logPath)})
headings = ${JSON.stringify(headings10)}
rows_ok = ${JSON.stringify([row10, row10b])}
xs = ${JSON.stringify(xs10)}
bands = [[120, 152], [190, 222]]
quads = ${JSON.stringify(quadsClean)}
inv_mat = [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]]
doc_ok = {"title": "事业单位工作人员职称等级变动工资花名册", "changeType": "post_appointment"}

def build(job, sha, turn, perspective):
    with log_file.open("a", encoding="utf-8") as fh:
        fh.write(json.dumps({"turn": turn, "perspectiveFallback": bool(perspective)}) + "\\n")
    if mode == "already_verified":
        return dict(v=1, job=job, sha=sha, engine=engine, turn=turn, angle=0.0, width=1200, height=800,
                    xs=xs, bands=bands, headings=headings, document=doc_ok, templateVerified=True,
                    suspectedVoidIndices=[], mergedNameLinks=[], rows=rows_ok, warnings=["", ""])
    if mode == "ambiguous_orientation":
        # 两个方向（0 和 2）均给出相近的弱可接受证据（不触发 decisive 早停，保留人工方向确认）
        if turn in (0, 2):
            weak_headings = ["列1", "列2", "列3", "列4", "列5", "列6", "列7", "列8", "列9", "列10"]
            return dict(v=1, job=job, sha=sha, engine=engine, turn=turn, angle=0.0, width=1200, height=800,
                        xs=xs, bands=bands, headings=weak_headings, document={}, templateVerified=False,
                        suspectedVoidIndices=[], mergedNameLinks=[], rows=rows_ok, warnings=["", ""])
        return dict(v=1, job=job, sha=sha, engine=engine, turn=turn, angle=0.0, width=1200, height=800,
                    xs=[], bands=[], headings=["文本待核"], document={}, templateVerified=False,
                    suspectedVoidIndices=[], mergedNameLinks=[], rows=[["(无网格快筛跳过)"]],
                    warnings=["无网格快筛跳过"], skippedNoGrid=True)
    if mode == "missing_perspective_flag":
        if perspective:
            # 故意返回 perspectiveCorrected=False，验证 TS 侧严格拒绝
            return dict(v=1, job=job, sha=sha, engine=engine, turn=turn, angle=0.0, width=1200, height=800,
                        xs=xs, bands=bands, headings=headings, document=doc_ok, templateVerified=True,
                        suspectedVoidIndices=[], mergedNameLinks=[], rows=rows_ok, warnings=["", ""],
                        perspectiveFallbackSkipped=False, perspectiveCorrected=False)
        return dict(v=1, job=job, sha=sha, engine=engine, turn=turn, angle=0.0, width=1200, height=800,
                    xs=[20, 400, 800, 1180], bands=[[120, 160]], headings=["列1", "列2", "列3"],
                    document={}, templateVerified=False, suspectedVoidIndices=[], mergedNameLinks=[],
                    rows=[["?", "?", "?"]], warnings=["未知版式"])
    if mode == "failed_then_recovered":
        if perspective and turn == 0:
            return dict(v=1, job=job, sha=sha, engine=engine, turn=turn, angle=0.0, width=1200, height=800,
                        xs=xs, bands=bands, rowQuads=quads, perspectiveInvMatrix=inv_mat,
                        headings=headings, document=doc_ok, templateVerified=True,
                        suspectedVoidIndices=[], mergedNameLinks=[], rows=rows_ok,
                        warnings=["透视矫正重识，请复核", "透视矫正重识，请复核"],
                        perspectiveFallbackSkipped=False, perspectiveCorrected=True)
        return dict(v=1, job=job, sha=sha, engine=engine, turn=turn, angle=0.0, width=1200, height=800,
                    xs=[20, 400, 800, 1180], bands=[[120, 160]], headings=["列1", "列2", "列3"],
                    document={}, templateVerified=False, suspectedVoidIndices=[], mergedNameLinks=[],
                    rows=[["?", "?", "?"]], warnings=["未知版式"])
    if mode == "unverified_then_recovered":
        if perspective:
            return dict(v=1, job=job, sha=sha, engine=engine, turn=turn, angle=0.0, width=1200, height=800,
                        xs=xs, bands=bands, rowQuads=quads, perspectiveInvMatrix=inv_mat,
                        headings=headings, document=doc_ok, templateVerified=True,
                        suspectedVoidIndices=[], mergedNameLinks=[], rows=rows_ok,
                        warnings=["透视矫正重识，请复核", "透视矫正重识，请复核"],
                        perspectiveFallbackSkipped=False, perspectiveCorrected=True)
        bad_headings = list(headings)
        bad_headings[-2] = "列9"
        return dict(v=1, job=job, sha=sha, engine=engine, turn=turn, angle=0.0, width=1200, height=800,
                    xs=xs, bands=bands, headings=bad_headings, document=doc_ok, templateVerified=False,
                    suspectedVoidIndices=[], mergedNameLinks=[], rows=rows_ok, warnings=["", ""])
    if mode == "unverified_still_fails":
        if perspective:
            return dict(v=1, job=job, sha=sha, engine=engine, turn=turn, angle=0.0, width=1200, height=800,
                        xs=[], bands=[], headings=["文本待核"], document={}, templateVerified=False,
                        suspectedVoidIndices=[], mergedNameLinks=[], rows=[["(透视矫正未通过版式校验)"]],
                        warnings=["(透视矫正未通过版式校验)"], perspectiveFallbackSkipped=False, perspectiveCorrected=False)
        bad_headings = list(headings)
        bad_headings[-2] = "列9"
        return dict(v=1, job=job, sha=sha, engine=engine, turn=turn, angle=0.0, width=1200, height=800,
                    xs=xs, bands=bands, headings=bad_headings, document=doc_ok, templateVerified=False,
                    suspectedVoidIndices=[], mergedNameLinks=[], rows=rows_ok, warnings=["原图待核", "原图待核"])
    # failed_skipped
    if perspective:
        return dict(v=1, job=job, sha=sha, engine=engine, turn=turn, angle=0.0, width=1200, height=800,
                    xs=[], bands=[], headings=["文本待核"], document={}, templateVerified=False,
                    suspectedVoidIndices=[], mergedNameLinks=[], rows=[["(透视矫正未命中)"]],
                    warnings=["(透视矫正未命中)"], perspectiveFallbackSkipped=True, perspectiveCorrected=False)
    return dict(v=1, job=job, sha=sha, engine=engine, turn=turn, angle=0.0, width=1200, height=800,
                xs=[20, 400, 800, 1180], bands=[[120, 160]], headings=["列1", "列2", "列3"],
                document={}, templateVerified=False, suspectedVoidIndices=[], mergedNameLinks=[],
                rows=[["?", "?", "?"]], warnings=["未知版式"])

print(json.dumps(dict(v=1, mode="persistent", engine=engine)), flush=True)
for raw in sys.stdin:
    req = json.loads(raw)
    data = base64.b64decode(req["image"])
    sha = hashlib.sha256(data).hexdigest()
    res = build(req["job"], sha, req["turn"] if req["turn"] is not None else 0, req.get("perspectiveFallback", False))
    res["requestId"] = req["requestId"]
    print(json.dumps(res, ensure_ascii=True), flush=True)
`
    )
    return { scriptPath, logPath }
  }

  it.skipIf(!PYTHON_PATH)('原流程已验证页 0 触发透视二次识别，不产生透视待复核标识', async () => {
    const { unitId, originalsRoot, pageId } = setupPage('ok.png')
    const { scriptPath, logPath } = writeMockWorker('already_verified')
    const res = await runArchivePageOcr(db, originalsRoot, {
      unitId,
      pageId,
      actor: 'tester',
      forcedTurn: 0,
      runtimeOverride: { pythonPath: PYTHON_PATH, workerPath: scriptPath, runtimeSource: 'env', persistentProtocol: true }
    })
    expect(res.rowCount).toBe(2)
    const detail = getArchivePageDetail(db, unitId, pageId)
    expect(detail.layoutMeta?.perspectiveCorrected).toBeUndefined()
    expect(isPerspectiveReviewPending(detail.layoutMeta)).toBe(false)
    const calls = readFileSync(logPath, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    expect(calls).toHaveLength(1)
    expect(calls[0].perspectiveFallback).toBe(false)
  })

  it.skipIf(!PYTHON_PATH)('CV-01：首轮失败经透视救回后强制进入待复核闸门，禁止自动/批次发布，人工确认后方解除阻塞', async () => {
    const { unit, unitId, batchId, originalsRoot, pageId } = setupPage('skewed.png')
    const { scriptPath, logPath } = writeMockWorker('failed_then_recovered')
    const res = await runArchivePageOcr(db, originalsRoot, {
      unitId,
      pageId,
      actor: 'tester',
      forcedTurn: 0,
      runtimeOverride: { pythonPath: PYTHON_PATH, workerPath: scriptPath, runtimeSource: 'env', persistentProtocol: true }
    })
    expect(res.rowCount).toBe(2)
    const detail = getArchivePageDetail(db, unitId, pageId)
    expect(detail.layoutMeta?.templateVerified).toBe(true)
    expect(detail.layoutMeta?.perspectiveCorrected).toBe(true)
    expect(detail.layoutMeta?.perspectiveReviewStatus).toBe('pending')
    expect(detail.layoutMeta?.rowQuads).toHaveLength(2)
    expect(detail.layoutMeta?.perspectiveFallbackMeta?.adopted).toBe(true)
    expect(isPerspectiveReviewPending(detail.layoutMeta)).toBe(true)

    // 批次问题清单必须含 perspective_review_pending 阻塞项
    const publishStateBefore = getArchiveBatchPublishState(db, unitId, batchId, unit.unitKey)
    expect(publishStateBefore.issues.some((i) => i.kind === 'perspective_review_pending' && i.pageId === pageId)).toBe(true)

    // 发布载荷与自动同步目标均必须拦截未确认的透视页
    const payloadBefore = buildArchiveBatchPublishPayload(db, originalsRoot, unit, batchId, 'tester')
    expect(payloadBefore.pages).toHaveLength(0)
    expect(listArchiveAutomaticSyncTargets(db, unitId, unit.unitKey)).toHaveLength(0)

    // 人工显式确认复核后，阻塞解除且不改写原有行内容
    const confirmed = confirmArchivePagePerspectiveReview(db, unitId, pageId, 'reviewer')
    expect(confirmed.layoutMeta?.perspectiveReviewStatus).toBe('confirmed')
    expect(confirmed.layoutMeta?.perspectiveReviewedBy).toBe('reviewer')
    expect(isPerspectiveReviewPending(confirmed.layoutMeta)).toBe(false)
    expect(confirmed.rows).toHaveLength(2)

    const publishStateAfter = getArchiveBatchPublishState(db, unitId, batchId, unit.unitKey)
    expect(publishStateAfter.issues.some((i) => i.kind === 'perspective_review_pending')).toBe(false)

    const calls = readFileSync(logPath, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    expect(calls.some((c) => c.perspectiveFallback === true)).toBe(true)
  })

  it.skipIf(!PYTHON_PATH)('首轮可定向但未过版式校验时触发透视矫正，通过则采纳并标待复核', async () => {
    const { unitId, originalsRoot, pageId } = setupPage('sample3.png')
    const { scriptPath } = writeMockWorker('unverified_then_recovered')
    const res = await runArchivePageOcr(db, originalsRoot, {
      unitId,
      pageId,
      actor: 'tester',
      forcedTurn: 0,
      runtimeOverride: { pythonPath: PYTHON_PATH, workerPath: scriptPath, runtimeSource: 'env', persistentProtocol: true }
    })
    expect(res.rowCount).toBe(2)
    const detail = getArchivePageDetail(db, unitId, pageId)
    expect(detail.layoutMeta?.templateVerified).toBe(true)
    expect(detail.layoutMeta?.perspectiveReviewStatus).toBe('pending')
  })

  it.skipIf(!PYTHON_PATH)('透视矫正仍未通过版式校验时丢弃矫正结果，保持原样（Sample 2 场景）', async () => {
    const { unitId, originalsRoot, pageId } = setupPage('sample2.png')
    const { scriptPath, logPath } = writeMockWorker('unverified_still_fails')
    const res = await runArchivePageOcr(db, originalsRoot, {
      unitId,
      pageId,
      actor: 'tester',
      forcedTurn: 0,
      runtimeOverride: { pythonPath: PYTHON_PATH, workerPath: scriptPath, runtimeSource: 'env', persistentProtocol: true }
    })
    expect(res.rowCount).toBe(2)
    expect(res.warnings).toEqual(['原图待核', '原图待核'])
    const detail = getArchivePageDetail(db, unitId, pageId)
    expect(detail.layoutMeta?.templateVerified).toBe(false)
    expect(detail.layoutMeta?.perspectiveCorrected).toBeUndefined()
    expect(detail.layoutMeta?.headings).toContain('列9')
    const calls = readFileSync(logPath, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    expect(calls.map((c) => c.perspectiveFallback)).toEqual([false, true])
  })

  it.skipIf(!PYTHON_PATH)('CV-03：多方向存在相近证据时严禁透视兜底强行选边，保留人工方向确认', async () => {
    const { unitId, originalsRoot, pageId } = setupPage('ambiguous.png')
    const { scriptPath, logPath } = writeMockWorker('ambiguous_orientation')
    await expect(
      runArchivePageOcr(db, originalsRoot, {
        unitId,
        pageId,
        actor: 'tester',
        runtimeOverride: { pythonPath: PYTHON_PATH, workerPath: scriptPath, runtimeSource: 'env', persistentProtocol: true }
      })
    ).rejects.toThrow('多个方向存在相近的可靠行证据')
    const calls = readFileSync(logPath, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    expect(calls.every((c) => c.perspectiveFallback === false)).toBe(true)
  })

  it.skipIf(!PYTHON_PATH)('CV-03：worker 返回 perspectiveCorrected!==true 时严格拒绝采纳', async () => {
    const { unitId, originalsRoot, pageId } = setupPage('bad-flag.png')
    const { scriptPath } = writeMockWorker('missing_perspective_flag')
    await expect(
      runArchivePageOcr(db, originalsRoot, {
        unitId,
        pageId,
        actor: 'tester',
        forcedTurn: 0,
        runtimeOverride: { pythonPath: PYTHON_PATH, workerPath: scriptPath, runtimeSource: 'env', persistentProtocol: true }
      })
    ).rejects.toThrow('待人工核验')
    expect(getArchivePageDetail(db, unitId, pageId).rows).toHaveLength(0)
  })

  it.skipIf(!PYTHON_PATH)('无表格长线失败页跳过透视矫正并保持原有报错不落库', async () => {
    const { unitId, originalsRoot, pageId } = setupPage('cover.png')
    const { scriptPath, logPath } = writeMockWorker('failed_skipped')
    await expect(
      runArchivePageOcr(db, originalsRoot, {
        unitId,
        pageId,
        actor: 'tester',
        forcedTurn: 0,
        runtimeOverride: { pythonPath: PYTHON_PATH, workerPath: scriptPath, runtimeSource: 'env', persistentProtocol: true }
      })
    ).rejects.toThrow()
    const detail = getArchivePageDetail(db, unitId, pageId)
    expect(detail.rows).toHaveLength(0)
    const calls = readFileSync(logPath, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    expect(calls.map((c) => c.perspectiveFallback)).toEqual([false, true])
  })
})
