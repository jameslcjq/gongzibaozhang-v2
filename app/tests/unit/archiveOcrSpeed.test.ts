import { afterEach, describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ensureArchiveSchema } from '../../src/main/db/archiveSchema'
import {
  ArchiveOcrPersistentWorkerPool,
  resolveArchiveOcrPoolSize,
  resolveArchiveOcrWorkerThreads
} from '../../src/main/services/archiveOcrPersistentWorker'
import {
  ARCHIVE_OCR_EXPECTED_ENGINE_SHA256,
  closeArchiveOcrPersistentWorkers,
  getPreferredOcrTurns,
  recognizeArchiveOrientation,
  reverifyBatchUnverifiedPagesWithPeer,
  runArchivePageOcr,
  type ArchiveOcrWorkerPayload,
  loadBatchVerifiedPeerMetas,
  readImageDimensions,
  tryApplyPeerVerifiedHeadingsInPlace
} from '../../src/main/services/archiveOcrService'
import {
  confirmArchiveBinding,
  createArchivePerson,
  ensureArchiveUnit,
  getArchivePageDetail,
  importArchiveBatchFiles,
  recordArchiveOcrRun,
  saveArchiveReviewRevision
} from '../../src/main/services/archiveService'

const Sqlite = createRequire(import.meta.url)('better-sqlite3') as typeof import('better-sqlite3')

const tempDirs: string[] = []
afterEach(() => {
  vi.restoreAllMocks()
  closeArchiveOcrPersistentWorkers()
  while (tempDirs.length) {
    const dir = tempDirs.pop()!
    try { rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ }
  }
})

function makePngHeader(width: number, height: number): Buffer {
  const buf = Buffer.alloc(32)
  // PNG signature
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0)
  // IHDR chunk length & type
  buf.writeUInt32BE(13, 8)
  buf.write('IHDR', 12, 'ascii')
  buf.writeUInt32BE(width, 16)
  buf.writeUInt32BE(height, 20)
  return buf
}

function makeJpegHeader(width: number, height: number, exifOrient?: number): Buffer {
  const chunks: Buffer[] = [Buffer.from([0xff, 0xd8])]
  if (exifOrient !== undefined) {
    const tiff = Buffer.alloc(26)
    tiff.write('II', 0, 'ascii')
    tiff.writeUInt16LE(42, 2)
    tiff.writeUInt32LE(8, 4)
    tiff.writeUInt16LE(1, 8) // 1 entry
    tiff.writeUInt16LE(274, 10) // Orientation tag
    tiff.writeUInt16LE(3, 12) // SHORT
    tiff.writeUInt32LE(1, 14) // count
    tiff.writeUInt16LE(exifOrient, 18)
    const app1Body = Buffer.concat([Buffer.from('Exif\0\0', 'ascii'), tiff])
    const app1Len = Buffer.alloc(2)
    app1Len.writeUInt16BE(app1Body.length + 2, 0)
    chunks.push(Buffer.from([0xff, 0xe1]), app1Len, app1Body)
  }
  const sofBody = Buffer.alloc(17)
  sofBody.writeUInt16BE(17, 0) // length
  sofBody[2] = 8 // precision
  sofBody.writeUInt16BE(height, 3)
  sofBody.writeUInt16BE(width, 5)
  sofBody[7] = 3 // components
  chunks.push(Buffer.from([0xff, 0xc0]), sofBody)
  return Buffer.concat(chunks)
}

const headings = [
  '序号', '人员编号', '姓名', '性别', '工作时间', '岗位等级',
  '变动前小计', '变动前岗位工资', '变动前薪级工资',
  '变动后小计', '变动后岗位工资', '变动后薪级工资',
  '月增资额', '起薪年月'
]
const xs = Array.from({ length: headings.length + 1 }, (_, i) => 50 + i * 100)
const bands: Array<[number, number]> = [[400, 440], [440, 480]]
const rows = [
  ['1', '1001', '张三', '男', '2010.09', '专技11级', '2681', '1740', '941', '3037', '1950', '1087', '356', '2024.07'],
  ['2', '1002', '李四', '女', '2012.08', '专技12级', '2500', '1600', '900', '2800', '1800', '1000', '300', '2024.07']
]

describe('OCR 提速阶段 2/3 单元测试', () => {
  it('轻量解析 PNG/JPEG 尺寸并结合 EXIF 给出正确方向探测顺序', () => {
    const pngLand = makePngHeader(2400, 1600)
    expect(readImageDimensions(pngLand)).toEqual({ width: 2400, height: 1600 })
    expect(getPreferredOcrTurns(pngLand)).toEqual([0, 2, 1, 3])

    const pngPort = makePngHeader(1600, 2400)
    expect(readImageDimensions(pngPort)).toEqual({ width: 1600, height: 2400 })
    expect(getPreferredOcrTurns(pngPort)).toEqual([1, 3, 0, 2])

    // 横拍原始像素 + EXIF=6（顺时针90°展示为竖图） -> 优先 1/3
    const jpgExifPort = makeJpegHeader(2400, 1600, 6)
    expect(readImageDimensions(jpgExifPort)).toEqual({ width: 2400, height: 1600 })
    expect(getPreferredOcrTurns(jpgExifPort)).toEqual([1, 3, 0, 2])

    // 竖拍原始像素 + EXIF=6（展示为横图） -> 优先 0/2
    const jpgExifLand = makeJpegHeader(1600, 2400, 6)
    expect(getPreferredOcrTurns(jpgExifLand)).toEqual([0, 2, 1, 3])

    expect(readImageDimensions(Buffer.from('not-an-image'))).toBeNull()
    expect(getPreferredOcrTurns(Buffer.from('not-an-image'))).toEqual([0, 1, 2, 3])
  })

  it('WorkerPool 按需懒启动多进程、并行执行且单槽位故障隔离', async () => {
    const root = mkdtempSync(join(tmpdir(), 'ocr-pool-test-'))
    tempDirs.push(root)
    const fixture = join(root, 'mock-pool.cjs')
    writeFileSync(fixture, `
const readline = require('node:readline')
console.log(JSON.stringify({v:1,mode:'persistent',engine:'pool-engine'}))
readline.createInterface({input:process.stdin}).on('line', line => {
  const req = JSON.parse(line)
  if (req.job === 'crash') { process.exit(2) }
  setTimeout(() => {
    console.log(JSON.stringify({
      requestId: req.requestId,
      job: req.job,
      pid: process.pid,
      threads: process.env.PAYROLL_ARCHIVE_OCR_THREADS || '',
      skipNoGridFallback: Boolean(req.skipNoGridFallback),
      fastOrientationProbe: Boolean(req.fastOrientationProbe)
    }))
  }, req.job.startsWith('slow') ? 150 : 10)
})
`)
    const pool = new ArchiveOcrPersistentWorkerPool<{
      job: string; pid: number; threads: string; skipNoGridFallback: boolean; fastOrientationProbe: boolean
    }>(process.execPath, [fixture], 'pool-engine', { poolSize: 2, workerThreads: 3 })
    try {
      expect(pool.activeSlotCount).toBe(0)
      const [a, b] = await Promise.all([
        pool.invoke({
          job: 'slow-1',
          bytes: Buffer.from('a'),
          skipNoGridFallback: true,
          fastOrientationProbe: true,
          timeoutMs: 3000,
          validate: (v) => v as any
        }),
        pool.invoke({
          job: 'slow-2',
          bytes: Buffer.from('b'),
          timeoutMs: 3000,
          validate: (v) => v as any
        })
      ])
      expect(pool.activeSlotCount).toBe(2)
      expect(a.pid).not.toBe(b.pid)
      expect(a.threads).toBe('3')
      expect(a.skipNoGridFallback).toBe(true)
      expect(a.fastOrientationProbe).toBe(true)
      expect(b.skipNoGridFallback).toBe(false)

      // 故障隔离：crash 只重启自身槽位，另一个槽位可继续正常服务
      const [crashErr, okRes] = await Promise.allSettled([
        pool.invoke({ job: 'crash', bytes: Buffer.from('c'), timeoutMs: 3000, validate: (v) => v as any }),
        pool.invoke({ job: 'slow-ok', bytes: Buffer.from('d'), timeoutMs: 3000, validate: (v) => v as any })
      ])
      expect(crashErr.status).toBe('rejected')
      expect(okRes.status).toBe('fulfilled')
    } finally {
      pool.close()
    }

    expect(resolveArchiveOcrPoolSize()).toBeGreaterThanOrEqual(1)
    expect(resolveArchiveOcrWorkerThreads(2)).toBeGreaterThanOrEqual(2)
  })

  it('loadBatchVerifiedPeerMetas + tryApplyPeerVerifiedHeadingsInPlace 零重跑 OCR 升级表头且保护人工复核', () => {
    const root = mkdtempSync(join(tmpdir(), 'ocr-in-place-test-'))
    tempDirs.push(root)
    const originalsRoot = join(root, 'originals')
    const db = new Sqlite(join(root, 'test.sqlite'))
    try {
      ensureArchiveSchema(db)
      const unit = ensureArchiveUnit(db, '测试学校')
      const jpg1 = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]), Buffer.from('PAGE-1')])
      const jpg2 = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]), Buffer.from('PAGE-2')])
      const jpg3 = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]), Buffer.from('PAGE-3')])
      const imported = importArchiveBatchFiles(db, originalsRoot, {
        unitId: unit.unitId,
        batchId: 'b1',
        actor: '测试员',
        files: [
          { fileName: 'p1.jpg', pageNo: 1, bytes: jpg1 },
          { fileName: 'p2.jpg', pageNo: 2, bytes: jpg2 },
          { fileName: 'p3.jpg', pageNo: 3, bytes: jpg3 }
        ]
      })
      const [p1, p2, p3] = imported.items.map((i) => i.pageId!)
      const seedPage = (pageId: string, verified: boolean, pageNumber: number, pageHeadings: string[]) => {
        const rec = recordArchiveOcrRun(db, {
          unitId: unit.unitId,
          pageId,
          engine: ARCHIVE_OCR_EXPECTED_ENGINE_SHA256.slice(0, 16),
          template: verified ? 'grid-14col' : 'unverified-14col',
          rotation: 0,
          rows: rows.map((cells) => ({ kind: 'main' as const, cells })),
          actor: '测试员'
        })
        db.prepare(
          `INSERT INTO archive_jobs(unit_id, job_id, job_kind, status, target_ref, engine_version, payload_json, attempts, created_by)
           VALUES(?, ?, 'ocr', 'succeeded', ?, ?, ?, 1, '测试员')`
        ).run(
          unit.unitId,
          createHash('sha256').update(pageId + pageNumber).digest('hex').slice(0, 32),
          pageId,
          ARCHIVE_OCR_EXPECTED_ENGINE_SHA256.slice(0, 16),
          JSON.stringify({
            runId: rec.runId,
            template: verified ? 'grid-14col' : 'unverified-14col',
            turn: 0,
            angle: 0,
            width: 1600,
            height: 1000,
            xs,
            bands,
            headings: pageHeadings,
            warnings: ['', ''],
            document: {
              title: '2024年事业单位调整工资标准花名册',
              changeType: 'salary_standard',
              explicitYear: 2024,
              approvalDate: '2024-10-15',
              pageNumber,
              pageTotal: 3
            },
            templateVerified: verified
          })
        )
        return rec
      }

      seedPage(p1, true, 1, headings)
      const unverifiedHeadings = headings.map((h, i) => (i === 7 ? '列8' : h))
      seedPage(p2, false, 2, unverifiedHeadings)
      const rec3 = seedPage(p3, false, 3, unverifiedHeadings)
      // 给 p3 写入人工复核修订，验证不会被表头回捞覆写
      const humanCells = [...rows[0]]
      humanCells[2] = '李四人工修正'
      saveArchiveReviewRevision(db, unit.unitId, {
        pageId: p3,
        rowId: rec3.rowIds[0],
        runId: rec3.runId,
        reviewedCells: humanCells
      }, '人工复核员')

      const peers = loadBatchVerifiedPeerMetas(db, unit.unitId, 'b1')
      expect(peers).toHaveLength(1)
      expect(peers[0].pageId).toBe(p1)

      const upgraded = tryApplyPeerVerifiedHeadingsInPlace(db, unit.unitId, p2, peers, '自动回捞')
      expect(upgraded).not.toBeNull()
      expect(upgraded?.template).toBe('grid-14col')
      expect(getArchivePageDetail(db, unit.unitId, p2).layoutMeta?.templateVerified).toBe(true)
      expect(getArchivePageDetail(db, unit.unitId, p2).layoutMeta?.headings[7]).toBe('变动前岗位工资')

      const blocked = tryApplyPeerVerifiedHeadingsInPlace(db, unit.unitId, p3, peers, '自动回捞')
      expect(blocked).toBeNull()
      expect(getArchivePageDetail(db, unit.unitId, p3).layoutMeta?.templateVerified).toBe(false)
    } finally {
      db.close()
    }
  })
})

type Turn = ArchiveOcrWorkerPayload['turn']
function grid(turn: Turn, verified = false): ArchiveOcrWorkerPayload {
  return {
    v: 1, job: 'test', sha: 'a'.repeat(64), engine: ARCHIVE_OCR_EXPECTED_ENGINE_SHA256,
    turn, width: 1600, height: 1000, angle: 0, xs, bands, rows, warnings: ['', ''],
    headings: headings.map((h, i) => !verified && i === 7 ? '列8' : h),
    templateVerified: verified, suspectedVoidIndices: [],
    document: { title: '2024年事业单位调整工资标准花名册', changeType: 'salary_standard', approvalDate: '2024-10-15' }
  }
}

function textPage(turn: Turn): ArchiveOcrWorkerPayload {
  return { ...grid(turn), xs: [], bands: [], headings: ['文本待核'], rows: [['花名册'], ['审批日期']], warnings: ['', ''] }
}

describe('快筛与完整识别共用方向证据', () => {
  it('两个方向接近时，第三个方向补跑得到一行也不能单独放行', async () => {
    const weak = (turn: Turn) => ({ ...grid(turn), document: {} })
    const result = await recognizeArchiveOrientation(async turn => {
      if (turn === 2) return { ...textPage(turn), fastRejectedOrientation: true }
      if (turn === 3) return { ...textPage(turn), skippedNoGrid: true }
      return weak(turn)
    }, undefined, undefined, [0, 2, 1, 3], async turn => ({
      ...weak(turn), rows: rows.slice(0, 1), bands: bands.slice(0, 1), warnings: ['']
    }))
    expect(result).toMatchObject({ accepted: false, message: expect.stringContaining('多个方向'), page: { turn: 0 } })
  })

  it('无网格只补跑一次，保留全文供人工核对，不生成正式行', async () => {
    const retry = vi.fn(async (turn: Turn) => textPage(turn))
    const result = await recognizeArchiveOrientation(
      async turn => ({ ...textPage(turn), rows: [['无网格快筛跳过']], skippedNoGrid: true }),
      undefined, undefined, [1, 3, 0, 2], retry
    )
    expect(retry).toHaveBeenCalledTimes(1)
    expect(result).toMatchObject({ accepted: false, page: { turn: 1, rows: textPage(1).rows } })
  })

  it('方向误拒后仍能恢复唯一可靠结果，两个相近的补跑结果需人工确认', async () => {
    const probe = async (turn: Turn) => ({ ...textPage(turn), fastRejectedOrientation: true })
    const retry = async (turn: Turn) => turn === 2 ? grid(turn, true) : textPage(turn)
    expect(await recognizeArchiveOrientation(probe, undefined, undefined, undefined, retry))
      .toMatchObject({ accepted: true, page: { turn: 2 } })
    expect(await recognizeArchiveOrientation(probe, undefined, undefined, undefined, async turn => grid(turn, true)))
      .toMatchObject({ accepted: false, message: expect.stringContaining('多个方向') })
  })
})

function withPages(run: (context: {
  db: InstanceType<typeof Sqlite>
  unitId: string
  ids: string[]
  root: string
  recognize: (index: number) => ReturnType<typeof runArchivePageOcr>
}) => Promise<void>) {
  const root = mkdtempSync(join(tmpdir(), 'ocr-order-'))
  tempDirs.push(root)
  const db = new Sqlite(':memory:')
  ensureArchiveSchema(db)
  const { unitId } = ensureArchiveUnit(db, '测试学校')
  const files = [0, 1, 2].map(i => ({
    fileName: 'image' + i + '.jpg', pageNo: i + 1,
    bytes: Buffer.concat([makeJpegHeader(1600, 1000), Buffer.from([i])])
  }))
  const { items } = importArchiveBatchFiles(db, root, { unitId, actor: '测试', batchId: 'b', files })
  const ids = items.map(item => item.pageId!)
  const recognize = (index: number) => runArchivePageOcr(db, root, {
    unitId, actor: '测试', pageId: ids[index], forcedTurn: 0,
    runtimeOverride: { pythonPath: process.execPath, workerPath: process.execPath, persistentProtocol: true }
  })
  return run({ db, unitId, ids, root, recognize }).finally(() => db.close())
}

function mockPages(beforeReturn?: (index: number) => Promise<void>) {
  vi.spyOn(ArchiveOcrPersistentWorkerPool.prototype, 'invoke').mockImplementation(async input => {
    const index = input.bytes.at(-1)!
    await beforeReturn?.(index)
    const page = grid(0, index !== 1)
    if (index === 2) page.document!.approvalDate = '2024-11-15'
    return page
  })
}

describe('并发完成顺序与回捞保护', () => {
  for (const first of [0, 1]) {
    it('先返回第 ' + (first + 1) + ' 页时均在首次写入前补齐表头', () => withPages(async ({ db, unitId, ids, recognize }) => {
      let release!: () => void
      const gate = new Promise<void>(resolve => { release = resolve })
      mockPages(async index => { if (index !== first) await gate })
      const tasks = [recognize(0), recognize(1)]
      await new Promise<void>(resolve => setImmediate(resolve))
      release()
      const [, target] = await Promise.all(tasks)
      expect(target.template).toBe('grid-14col')
      const detail = getArchivePageDetail(db, unitId, ids[1])
      expect(detail.runs).toHaveLength(1)
      expect(detail.layoutMeta?.headings).toEqual(headings)
      expect(detail.rows.map(row => row.rawCells)).toEqual(rows)
    }))
  }

  it('不同审批日期的来源不抢占相同标题和列数的后续匹配', () => withPages(async ({ db, unitId, ids, root, recognize }) => {
    mockPages()
    await recognize(1)
    const reverify = (i: number) => reverifyBatchUnverifiedPagesWithPeer(db, root, { unitId, sourcePageId: ids[i], actor: '测试' })
    await recognize(2)
    expect(await reverify(2)).toEqual([])
    await recognize(0)
    expect(await reverify(0)).toEqual([ids[1]])
    expect(await reverify(0)).toEqual([])
    expect(getArchivePageDetail(db, unitId, ids[1]).runs).toHaveLength(2)
  }))

  for (const scenario of ['人工录入', '新识别版本', '行框不齐', '人员绑定', '待确认方向']) {
    it('跳过已有' + scenario + '的目标页', () => withPages(async ({ db, unitId, ids, recognize }) => {
      mockPages()
      const { runId, jobId } = await recognize(1)
      const pageId = ids[1]
      const rowId = getArchivePageDetail(db, unitId, pageId).rows[0].rowId
      if (scenario === '人员绑定') {
        const { personId } = createArchivePerson(db, unitId, {
          archiveNo: 'A001', historicalName: '张三', personnelNo: '1001', firstMonth: 202401
        }, '测试')
        const { revision } = saveArchiveReviewRevision(db, unitId, { pageId, runId, rowId, reviewedCells: rows[0] }, '测试')
        confirmArchiveBinding(db, unitId, { pageId, rowId, revision, personId }, '测试')
      } else if (scenario === '行框不齐') {
        db.prepare("UPDATE archive_jobs SET payload_json=json_remove(payload_json,'$.bands[1]') WHERE job_id=?").run(jobId)
      } else if (scenario === '待确认方向') {
        db.prepare("INSERT INTO archive_jobs(unit_id,job_id,job_kind,status,target_ref,payload_json,created_by) VALUES(?, 'fail','ocr','failed',?,?,'测试')")
          .run(unitId, pageId, JSON.stringify({ orientationReview: { turn: 0, rows: [] } }))
      } else {
        recordArchiveOcrRun(db, { unitId, pageId, actor: '测试', engine: scenario === '人工录入' ? 'manual' : 'other',
          template: 'extra', rotation: 0, rows: [{ kind: 'main', cells: rows[0] }] })
      }
      await recognize(0)
      const before = getArchivePageDetail(db, unitId, pageId)
      expect(tryApplyPeerVerifiedHeadingsInPlace(db, unitId, pageId, loadBatchVerifiedPeerMetas(db, unitId, 'b'), '测试')).toBeNull()
      expect(getArchivePageDetail(db, unitId, pageId)).toEqual(before)
    }))
  }

  it('识别期间新增的人工决定在落库前再次校验', () => withPages(async ({ db, unitId, ids, recognize }) => {
    mockPages()
    await recognize(1)
    const pageId = ids[1]
    const rowId = getArchivePageDetail(db, unitId, pageId).rows[0].rowId
    const pending = recognize(1)
    db.prepare("INSERT INTO archive_jobs(unit_id,job_id,job_kind,status,target_ref,payload_json,created_by) VALUES(?, 'manual','hub_sync','succeeded',?,?,'测试')")
      .run(unitId, 'row-decisions:' + pageId, JSON.stringify({ decisions: { [rowId]: { localOnly: true } } }))
    await expect(pending).rejects.toThrow('已保留最新结果')
    expect(getArchivePageDetail(db, unitId, pageId).runs).toHaveLength(1)
  }))
})
