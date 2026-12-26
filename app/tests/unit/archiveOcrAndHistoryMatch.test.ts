import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ensureArchiveSchema } from '../../src/main/db/archiveSchema'
import {
  ARCHIVE_OCR_EXPECTED_ENGINE_SHA256,
  type ArchiveOcrWorkerPayload,
  classifyOcrRows,
  closeArchiveOcrPersistentWorkers,
  invokeArchiveOcrWorker,
  resolveArchiveOcrRuntime,
  recognizeArchiveOrientation,
  runArchiveBatchOcr,
  runArchivePageOcr,
  validateArchiveOcrPayload
} from '../../src/main/services/archiveOcrService'
import {
  lookupArchiveForSalaryPerson,
  queryArchivePersonHistoryMatch,
  rebuildArchiveMatchIndex
} from '../../src/main/services/archiveHistoryMatch'
import {
  createArchivePerson,
  ensureArchiveUnit,
  getArchivePageDetail,
  importArchiveBatchFiles,
  listArchiveBatchPages,
  orientArchiveBitmap,
  recordArchiveEvent
} from '../../src/main/services/archiveService'

const Sqlite = createRequire(import.meta.url)('better-sqlite3') as typeof import('better-sqlite3')

const SAMPLE_JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]), Buffer.from('OCR-TEST-JPG')])
const SAMPLE_SHA = createHash('sha256').update(SAMPLE_JPG).digest('hex')

let root: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'archive-ocr-history-'))
})

afterEach(() => {
  try {
    rmSync(root, { recursive: true, force: true })
  } catch {
    // ignore
  }
})

/** 写入一个极简 Node 测试 worker（用当前 Node 可执行文件按同一 -I/-B 或脚本协议？注意 invokeArchiveOcrWorker 传 ['-I','-B', workerPath, jobId]，Node 不识别 -I/-B，因此用本机 python 或仅在有 python 时跑真实子进程，同时全量测试纯协议/分类/数据库逻辑）。 */
describe('阶段 3/4：离线 OCR 协议守卫与任务调度', () => {
  const sample = (turn: ArchiveOcrWorkerPayload['turn'], name = '测试甲'): ArchiveOcrWorkerPayload => ({
    v: 1, job: 'rotation', sha: SAMPLE_SHA, engine: ARCHIVE_OCR_EXPECTED_ENGINE_SHA256,
    turn, angle: 0, width: 600, height: 300, xs: [0, 100, 200, 300, 400, 500],
    bands: [[20, 40]], headings: ['序号', '人员编号', '姓名', '岗位工资', '薪级工资'],
    rows: [['1', '001', name, '2651', '1234']], warnings: ['']
  })

  it('方向异常、只有网格和未知版式均继续，首个可靠结果立即停止', async () => {
    const tried: number[] = []
    const result = await recognizeArchiveOrientation(async (turn) => {
      tried.push(turn)
      if (turn === 0) throw new Error('no text')
      if (turn === 1) return sample(turn, '---')
      if (turn === 2) return { ...sample(turn), warnings: ['未知版式'] }
      return sample(turn)
    })
    expect(tried).toEqual([0, 1, 2, 3])
    expect(result.accepted).toBe(true)
    expect(result.page?.turn).toBe(3)
    tried.length = 0
    await recognizeArchiveOrientation(async (turn) => {
      tried.push(turn)
      return sample(turn, turn === 0 ? '姓名' : '模拟乙')
    })
    expect(tried).toEqual([0, 1])
  })

  it('手动指定只尝试一次，全部失败的候选只供参考，取消时不再旋转', async () => {
    const tried: number[] = []
    const fail = async (turn: ArchiveOcrWorkerPayload['turn']) => {
      tried.push(turn)
      const page = sample(turn, turn === 2 ? '模拟甲' : '!')
      page.rows[0].splice(3, 2, '', '')
      return page
    }
    expect((await recognizeArchiveOrientation(fail, 0)).accepted).toBe(false)
    expect(tried).toEqual([0])
    tried.length = 0
    const pending = await recognizeArchiveOrientation(fail)
    expect(tried).toEqual([0, 1, 2, 3])
    expect(pending.accepted).toBe(false)
    expect(pending.page?.turn).toBe(2)
    const controller = new AbortController()
    tried.length = 0
    await expect(recognizeArchiveOrientation(async (turn) => {
      controller.abort()
      return fail(turn)
    }, undefined, controller.signal)).rejects.toThrow('取消')
    expect(tried).toEqual([0])
  })

  it('正向副本按 EXIF 后再顺时针旋转，不修改源像素', () => {
    const input = Buffer.from(new Uint32Array([1, 2, 3, 4, 5, 6]).buffer)
    const pixels = (turn: number, exif = 1) => {
      const out = orientArchiveBitmap(input, 3, 2, turn, exif)
      return [...new Uint32Array(out.bitmap.buffer, out.bitmap.byteOffset, 6)]
    }
    expect(pixels(1)).toEqual([4, 1, 5, 2, 6, 3])
    expect(pixels(2)).toEqual([6, 5, 4, 3, 2, 1])
    expect(pixels(3)).toEqual([3, 6, 2, 5, 1, 4])
    expect(pixels(0, 6)).toEqual(pixels(1))
    expect(pixels(3, 6)).toEqual([1, 2, 3, 4, 5, 6])
    expect(pixels(0)).toEqual([1, 2, 3, 4, 5, 6])
  })

  it('严格校验 JSON v1 协议，拒绝错误引擎哈希、错误原件哈希与非法坐标', () => {
    const valid = {
      v: 1,
      job: 'job-1',
      sha: SAMPLE_SHA,
      engine: ARCHIVE_OCR_EXPECTED_ENGINE_SHA256,
      turn: 0,
      angle: 0.25,
      width: 1000,
      height: 800,
      xs: [10, 200, 500, 900],
      bands: [
        [100, 160],
        [160, 220]
      ],
      headings: ['序号', '姓名', '金额'],
      rows: [
        ['1', '模拟甲', '3500'],
        ['', '', '补发200']
      ],
      warnings: ['', '续行']
    }
    const parsed = validateArchiveOcrPayload(valid, 'job-1', SAMPLE_SHA)
    const classified = classifyOcrRows(parsed)
    expect(classified.template).toBe('grid-3col')
    expect(classified.rows.map((r) => r.kind)).toEqual(['main', 'continuation'])

    // 未知版式（无网格纯文本）一律标 unknown，不能被误当主行绑定
    const unknownPayload = validateArchiveOcrPayload(
      {
        ...valid,
        xs: [],
        bands: [],
        headings: ['文本待核'],
        rows: [['未知版式散落文本']],
        warnings: ['未知版式']
      },
      'job-1',
      SAMPLE_SHA
    )
    const unknownClassified = classifyOcrRows(unknownPayload)
    expect(unknownClassified.template).toBe('unknown-text')
    expect(unknownClassified.rows.map((r) => r.kind)).toEqual(['unknown'])

    // 篡改 sha / engine / job 必须拒绝
    expect(() => validateArchiveOcrPayload({ ...valid, sha: '0'.repeat(64) }, 'job-1', SAMPLE_SHA)).toThrow('校验失败')
    expect(() => validateArchiveOcrPayload({ ...valid, engine: 'bad' }, 'job-1', SAMPLE_SHA)).toThrow('校验失败')
    expect(() => validateArchiveOcrPayload({ ...valid, job: 'other' }, 'job-1', SAMPLE_SHA)).toThrow('校验失败')
  })

  it('仅通过已验证的打包标记自动选择常驻协议，旧运行时保持单次', () => {
    const exe = join(root, 'archive-ocr-worker.exe')
    const marker = join(root, 'persistent-v1.json')
    const adapter = Buffer.from('synthetic adapter')
    writeFileSync(join(root, 'grid_adapter.py'), adapter)
    const bytes = Buffer.from('synthetic runtime')
    writeFileSync(exe, bytes)
    expect(resolveArchiveOcrRuntime({ executablePath: exe })?.persistentProtocol).toBe(false)
    writeFileSync(marker, JSON.stringify({
      protocol: 'jsonl-v1', engineSha256: ARCHIVE_OCR_EXPECTED_ENGINE_SHA256,
      executableSha256: createHash('sha256').update(bytes).digest('hex'),
      gridAdapterSha256: createHash('sha256').update(adapter).digest('hex')
    }))
    expect(resolveArchiveOcrRuntime({ executablePath: exe })?.persistentProtocol).toBe(true)
    writeFileSync(exe, Buffer.from('different synthetic runtime'))
    expect(resolveArchiveOcrRuntime({ executablePath: exe })?.persistentProtocol).toBe(false)
  })

  it('常驻入口仍验证 job/hash/engine/turn，失败后下一任务恢复', async () => {
    const pythonPath = spawnSync('python', ['-I', '-B', '-c', 'import sys; print(sys.executable)'], {
      windowsHide: true, encoding: 'utf8'
    }).stdout?.trim()
    if (!pythonPath) return
    const script = join(root, 'persistent_mock.py')
    writeFileSync(script, `import sys, json, hashlib, base64
engine = "${ARCHIVE_OCR_EXPECTED_ENGINE_SHA256}"
print(json.dumps(dict(v=1, mode="persistent", engine=engine)), flush=True)
for raw in sys.stdin:
    req=json.loads(raw)
    job=req["job"]
    data=base64.b64decode(req["image"])
    print(json.dumps(dict(v=1,requestId=req["requestId"],job=job,sha="0"*64 if job=="bad-sha" else hashlib.sha256(data).hexdigest(),engine=engine,turn=req["turn"],angle=0.0,width=800,height=600,xs=[10,200,450,780],bands=[[50,100]],headings=["序号","姓名","金额"],rows=[["1","模拟甲","3600"]],warnings=[""])),flush=True)
`)
    const runtime = { pythonPath, workerPath: script, runtimeSource: 'env' as const, persistentProtocol: true }
    try {
      const first = await invokeArchiveOcrWorker(SAMPLE_JPG, { jobId: 'same', runtime, forcedTurn: 0, timeoutMs: 3000 })
      const second = await invokeArchiveOcrWorker(SAMPLE_JPG, { jobId: 'same', runtime, forcedTurn: 2, timeoutMs: 3000 })
      expect(first.sha).toBe(SAMPLE_SHA)
      expect(second.turn).toBe(2)
      expect(second.rows).toEqual(first.rows)
      await expect(invokeArchiveOcrWorker(SAMPLE_JPG, { jobId: 'bad-sha', runtime, forcedTurn: 0, timeoutMs: 3000 })).rejects.toThrow('校验失败')
      const recovered = await invokeArchiveOcrWorker(SAMPLE_JPG, { jobId: 'after', runtime, forcedTurn: 1, timeoutMs: 3000 })
      expect(recovered.job).toBe('after')
      expect(recovered.turn).toBe(1)
    } finally { closeArchiveOcrPersistentWorkers() }
  })

  it.skipIf(!process.env.PAYROLL_REAL_OCR_TEST_PYTHON)('真 OCR 引擎的单次与常驻图片结果逐字段一致（仅合成图）', async () => {
    const pythonPath = process.env.PAYROLL_REAL_OCR_TEST_PYTHON!
    const workerPath = join(import.meta.dirname, '../../scripts/archive-lab/worker.py')
    const samplePath = join(import.meta.dirname, '../../scripts/archive-lab/sample.py')
    const runtime = { pythonPath, workerPath, runtimeSource: 'env' as const }
    try {
      for (const turn of [0, 2, 0] as const) {
        const sample = spawnSync(pythonPath, ['-I', '-B', samplePath, ...(turn === 2 ? ['--rotate'] : [])], { maxBuffer: 12 * 1024 * 1024 })
        expect(sample.status).toBe(0)
        const settings = { jobId: 'synthetic-parity', forcedTurn: turn, timeoutMs: 90_000 }
        const legacy = await invokeArchiveOcrWorker(sample.stdout, { ...settings, runtime })
        const persistent = await invokeArchiveOcrWorker(sample.stdout, { ...settings, runtime: { ...runtime, persistentProtocol: true } })
        expect(persistent).toEqual(legacy)
      }
    } finally { closeArchiveOcrPersistentWorkers() }
  }, 120_000)

  it('通过受控 Python 子进程完成识别落库、未知版式留待核以及崩溃失败记录 archive_jobs', async () => {
    const pythonPath = spawnSync('python', ['-I', '-B', '-c', 'import sys; print(sys.executable)'], {
      windowsHide: true, encoding: 'utf8'
    }).stdout?.trim() || 'E:/工资档案采集/.venv/Scripts/python.exe'
    // 若运行环境无本机 python（如干净 CI），跳过子进程部分，保留上面纯协议单测。
    const { existsSync } = await import('node:fs')
    if (!existsSync(pythonPath)) return

    const originalsRoot = join(root, 'originals')
    const db = new Sqlite(join(root, 'salary.sqlite'))
    try {
      db.pragma('foreign_keys = ON')
      ensureArchiveSchema(db)
      const unit = ensureArchiveUnit(db, '019023')
      const imported = importArchiveBatchFiles(db, originalsRoot, {
        unitId: unit.unitId,
        batchId: '2026-OCR测试',
        actor: '测试员',
        files: [{ fileName: 'p1.jpg', bytes: SAMPLE_JPG, pageNo: 1 }]
      })
      const pageId = imported.items[0].pageId!

      // 1) 正常模拟 worker：返回 1 主行 + 1 续行，并支持读取 --turn=N
      const okWorker = join(root, 'ok_worker.py')
      writeFileSync(
        okWorker,
        `import hashlib, json, sys
data = sys.stdin.buffer.read()
sha = hashlib.sha256(data).hexdigest()
turn = 0
for arg in sys.argv[2:]:
  if arg.startswith("--turn="):
    turn = int(arg.split("=", 1)[1])
out = {
  "v": 1, "job": sys.argv[1], "sha": sha,
  "engine": "${ARCHIVE_OCR_EXPECTED_ENGINE_SHA256}",
  "turn": turn, "angle": 0.1, "width": 800, "height": 600,
  "xs": [10, 200, 450, 780], "bands": [[50, 100], [100, 150]],
  "headings": ["序号", "姓名", "金额"],
  "rows": [["1", "模拟甲", "3600"], ["", "", "补发100"]],
  "warnings": ["", "续行"]
}
sys.stdout.buffer.write(json.dumps(out, ensure_ascii=False).encode("utf-8"))
`
      )

      const res = await runArchivePageOcr(db, originalsRoot, {
        unitId: unit.unitId,
        pageId,
        actor: '测试员',
        runtimeOverride: { pythonPath, workerPath: okWorker, runtimeSource: 'env' }
      })
      expect(res.mainRowCount).toBe(1)
      expect(res.continuationRowCount).toBe(1)
      expect(res.unknownRowCount).toBe(0)

      const jobRow = db
        .prepare<[string], { status: string; error_message: string | null }>(
          'SELECT status, error_message FROM archive_jobs WHERE job_id = ?'
        )
        .get(res.jobId)
      expect(jobRow).toEqual({ status: 'succeeded', error_message: null })
      const pageDetail = getArchivePageDetail(db, unit.unitId, pageId)
      expect(pageDetail.rows).toHaveLength(2)
      expect(pageDetail.layoutMeta?.headings).toEqual(['序号', '姓名', '金额'])
      expect(pageDetail.layoutMeta?.bands).toEqual([
        [50, 100],
        [100, 150]
      ])
      expect(pageDetail.rows[1].warning).toBe('续行')

      // 批次一键排队批量 OCR：第 1 页已有记录自动跳过，第 2 页自动识别落库
      const imported2 = importArchiveBatchFiles(db, originalsRoot, {
        unitId: unit.unitId,
        batchId: '2026-OCR测试',
        actor: '测试员',
        files: [{ fileName: 'p2.jpg', bytes: Buffer.concat([SAMPLE_JPG,Buffer.from('page2')]), pageNo: 2 }]
      })
      expect(imported2.importedCount).toBe(1)
      const batchOcr = await runArchiveBatchOcr(db, originalsRoot, {
        unitId: unit.unitId,
        batchId: '2026-OCR测试',
        actor: '测试员',
        onlyUnprocessed: true,
        runtimeOverride: { pythonPath, workerPath: okWorker, runtimeSource: 'env' }
      })
      expect(batchOcr.totalPages).toBe(2)
      expect(batchOcr.skippedCount).toBe(1)
      expect(batchOcr.succeededCount).toBe(1)
      expect(batchOcr.failedCount).toBe(0)

      // 1b) 手动指定 forcedTurn=2 时传递 --turn=2 并按新方向落库；非法角度被拒绝
      const rotatedRes = await runArchivePageOcr(db, originalsRoot, {
        unitId: unit.unitId,
        pageId,
        actor: '测试员',
        forcedTurn: 2,
        runtimeOverride: { pythonPath, workerPath: okWorker, runtimeSource: 'env' }
      })
      expect(rotatedRes.rotation).toBe(2)
      expect(getArchivePageDetail(db, unit.unitId, pageId).layoutMeta?.turn).toBe(2)

      await expect(
        runArchivePageOcr(db, originalsRoot, {
          unitId: unit.unitId,
          pageId,
          actor: '测试员',
          forcedTurn: 9 as unknown as 0,
          runtimeOverride: { pythonPath, workerPath: okWorker, runtimeSource: 'env' }
        })
      ).rejects.toThrow('手动旋转角度参数无效')

      // 2) 崩溃 worker：非零退出记 archive_jobs.status = 'failed'，且不影响既有行
      const crashWorker = join(root, 'crash_worker.py')
      writeFileSync(crashWorker, 'import sys\nsys.exit(7)\n')
      await expect(
        runArchivePageOcr(db, originalsRoot, {
          unitId: unit.unitId,
          pageId,
          actor: '测试员',
          runtimeOverride: { pythonPath, workerPath: crashWorker, runtimeSource: 'env' }
        })
      ).rejects.toThrow('异常退出')
      const failedCount = db
        .prepare<[], { n: number }>("SELECT COUNT(*) AS n FROM archive_jobs WHERE status = 'failed'")
        .get()
      expect(failedCount).toEqual({ n: 1 })
      // 初始 run 2 行 + forcedTurn=2 run 2 行 = 4 行，崩溃 run 不应破坏既有行
      expect(getArchivePageDetail(db, unit.unitId, pageId).rows).toHaveLength(4)
      const failed = getArchivePageDetail(db, unit.unitId, pageId)
      expect(failed.orientationReview?.message).toContain('待人工核验')
      expect(failed.layoutMeta?.turn).toBe(2)
      expect(failed.runs.at(-1)?.runId).toBe(rotatedRes.runId)
      expect(listArchiveBatchPages(db, unit.unitId, '2026-OCR测试')[0].needsOrientationReview).toBe(true)
      const restored = await runArchivePageOcr(db, originalsRoot, {
        unitId: unit.unitId, pageId, actor: '测试员', forcedTurn: 3,
        runtimeOverride: { pythonPath, workerPath: okWorker, runtimeSource: 'env' }
      })
      expect(restored.rotation).toBe(3)
      expect(getArchivePageDetail(db, unit.unitId, pageId).orientationReview).toBeUndefined()

      // 同一批第一张四向全失败，第二张仍应正常处理。
      importArchiveBatchFiles(db, originalsRoot, {
        unitId: unit.unitId, batchId: '失败继续', actor: '测试员',
        files: [
          { fileName: 'bad.jpg', bytes: Buffer.concat([SAMPLE_JPG, Buffer.from('bad')]), pageNo: 1 },
          { fileName: 'good.jpg', bytes: Buffer.concat([SAMPLE_JPG,Buffer.from('good')]), pageNo: 2 }
        ]
      })
      const { readFileSync } = await import('node:fs')
      writeFileSync(okWorker, readFileSync(okWorker, 'utf8').replace(
        'sys.stdout.buffer.write', 'if data.endswith(b"bad"): out["rows"][0][1] = "---"\nsys.stdout.buffer.write'
      ))
      const batch = await runArchiveBatchOcr(db, originalsRoot, {
        unitId: unit.unitId, batchId: '失败继续', actor: '测试员',
        runtimeOverride: { pythonPath, workerPath: okWorker, runtimeSource: 'env' }
      })
      expect(batch.items.map((item) => item.status)).toEqual(['failed', 'succeeded'])
      const bad = getArchivePageDetail(db, unit.unitId, batch.items[0].pageId)
      expect(bad.runs).toHaveLength(0)
      expect(bad.rows).toHaveLength(0)
      expect(bad.orientationReview?.rows[0][1]).toBe('---')
      expect(db.prepare('SELECT attempts FROM archive_jobs WHERE target_ref = ?').get(bad.page.pageId)).toEqual({ attempts: 4 })
    } finally {
      db.close()
    }
  })
})

describe('阶段 4：历史工资只读对照与派生索引重建', () => {
  it('按身份哈希精确对照、排除校聘、无 payroll.view 剥离金额、未建哈希标待核，且绝不改写历史工资表', async () => {
    const db = new Sqlite(join(root, 'history-match.sqlite'))
    try {
      db.pragma('foreign_keys = ON')
      ensureArchiveSchema(db)
      db.exec(`
        CREATE TABLE history_salary_periods (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          unit_key TEXT NOT NULL,
          unit_code TEXT NOT NULL DEFAULT '',
          unit_name TEXT NOT NULL DEFAULT '',
          year INTEGER NOT NULL,
          month INTEGER NOT NULL,
          row_count INTEGER NOT NULL,
          valid_row_count INTEGER NOT NULL DEFAULT 0,
          raw_complete INTEGER NOT NULL DEFAULT 0,
          salary_categories TEXT NOT NULL,
          field_configs_json TEXT NOT NULL DEFAULT '{}',
          synced_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
          snapshot_source TEXT NOT NULL DEFAULT 'integrated',
          sealed INTEGER NOT NULL DEFAULT 0,
          UNIQUE(unit_key, year, month)
        );
        CREATE TABLE history_salary_records (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          period_id INTEGER NOT NULL REFERENCES history_salary_periods(id) ON DELETE CASCADE,
          salary_type_id TEXT NOT NULL,
          salary_category TEXT NOT NULL,
          batch_id TEXT NOT NULL,
          batch_name TEXT NOT NULL,
          unit_code TEXT NOT NULL DEFAULT '',
          unit_name TEXT NOT NULL DEFAULT '',
          name TEXT NOT NULL,
          id_card TEXT NOT NULL,
          row_index INTEGER NOT NULL,
          values_json TEXT NOT NULL,
          raw_json TEXT NOT NULL DEFAULT '{}'
        );
      `)

      const unit = ensureArchiveUnit(db, '019023')
      const pConfirmed = createArchivePerson(
        db,
        unit.unitId,
        { archiveNo: 'A001', historicalName: '教师甲', personnelNo: '0001', firstMonth: 202401 },
        '经办'
      )
      const pCandidateOnly = createArchivePerson(
        db,
        unit.unitId,
        { archiveNo: 'A002', historicalName: '教师乙', personnelNo: '0002', firstMonth: 202401 },
        '经办'
      )

      // 为教师甲登记已确认身份证哈希；教师乙不登记哈希（测试仅作候选不自动绑定）
      const idCardA = '32132219900101001X'
      const idHashA = createHash('sha256').update(idCardA).digest('hex')
      db.prepare(
        `INSERT INTO archive_identities(unit_id, identity_id, person_id, source, identity_hash, identity_mask, confirmed_by)
         VALUES(?, 'id_a', ?, 'payroll_id_card', ?, '321***********001X', '经办')`
      ).run(unit.unitId, pConfirmed.personId, idHashA)

      // 为教师甲登记 3 条审批事件：202610 金额一致(5000元)、202611 金额差异(期望 5200 实发 5000)、202612 历史工资尚无记录
      recordArchiveEvent(
        db,
        unit.unitId,
        { personId: pConfirmed.personId, eventKind: 'salary_approval', payMonth: 202610, amountCents: 500000, rawAmountText: '5000', basisRef: '批文1' },
        '经办'
      )
      recordArchiveEvent(
        db,
        unit.unitId,
        { personId: pConfirmed.personId, eventKind: 'salary_approval', payMonth: 202611, amountCents: 520000, rawAmountText: '5200', basisRef: '批文2' },
        '经办'
      )
      recordArchiveEvent(
        db,
        unit.unitId,
        { personId: pConfirmed.personId, eventKind: 'adjustment', payMonth: 202612, amountCents: 530000, rawAmountText: '5300', basisRef: '批文3' },
        '经办'
      )

      // 构造 2 期历史工资（2026-10 本地已封存 + 2026-11 一体化未封存）+ 1 条校聘记录（应排除）
      db.prepare(
        `INSERT INTO history_salary_periods(id, unit_key, unit_code, unit_name, year, month, row_count, salary_categories, snapshot_source, sealed)
         VALUES (1, '019023', '019023', '测试小学', 2026, 10, 2, '["在职"]', 'local', 1),
                (2, '019023', '019023', '测试小学', 2026, 11, 2, '["在职"]', 'integrated', 0)`
      ).run()
      db.prepare(
        `INSERT INTO history_salary_records(period_id, salary_type_id, salary_category, batch_id, batch_name, unit_code, unit_name, name, id_card, row_index, values_json, raw_json)
         VALUES
           (1, '2', '在职', '001', '正常', '019023', '测试小学', '教师甲', ?, 1, '{"岗位工资":2000,"薪级工资":1200,"岗位津贴":1000,"生活补贴":800,"应发合计":5000,"实发合计":4200}', '{}'),
           (1, 'local-temporary', '校聘', 'schoolhire-close:2026-10', '校聘月结', '019023', '测试小学', '教师甲', ?, 2, '{"应发合计":3000}', '{}'),
           (2, '2', '在职', '001', '正常', '019023', '测试小学', '教师甲', ?, 1, '{"职务工资":2000,"级别工资":1200,"义教津贴":1000,"义教补贴":800,"应发合计":5000,"实发合计":4200}', '{"saltype_name":"002事业"}'),
           (2, '2', '在职', '001', '正常', '019023', '测试小学', '教师乙', '321322199202020022', 2, '{"岗位工资":1900,"薪级工资":1100,"应发合计":4800}', '{}')`
      ).run(idCardA, idCardA, idCardA)

      const historySnapshotBefore = JSON.stringify({
        periods: db.prepare('SELECT * FROM history_salary_periods ORDER BY id').all(),
        records: db.prepare('SELECT * FROM history_salary_records ORDER BY id').all()
      })

      // 1) 有 payroll.view 权限时：返回完整四项金额、差异分、来源与封存标识，且排除校聘批次
      const withAmounts = queryArchivePersonHistoryMatch(db, unit.unitId, pConfirmed.personId, {
        includeAmounts: true,
        unitKeyFilter: '019023'
      })
      expect(withAmounts.amountsVisible).toBe(true)
      expect(withAmounts.items).toHaveLength(2)
      const oct = withAmounts.items.find((i) => i.period === 202610)!
      expect(oct.snapshotSource).toBe('local')
      expect(oct.sealed).toBe(true)
      expect(oct.postSalaryCents).toBe(200000)
      expect(oct.matchStatus).toBe('matched')
      expect(oct.deltaCents).toBe(0)

      const nov = withAmounts.items.find((i) => i.period === 202611)!
      expect(nov.snapshotSource).toBe('integrated')
      expect(nov.sealed).toBe(false)
      expect(nov.category).toBe('002事业')
      expect(nov.postSalaryCents).toBe(200000) // 兼容「职务工资」
      expect(nov.matchStatus).toBe('diff')
      expect(nov.deltaCents).toBe(-20000) // 5000 - 5200 = -200 元
      expect(withAmounts.unmatchedEventIds).toHaveLength(1)

      // 2) 无 payroll.view 权限（如人事角色）：全部金额列与差额为 null
      const masked = queryArchivePersonHistoryMatch(db, unit.unitId, pConfirmed.personId, {
        includeAmounts: false,
        unitKeyFilter: '019023'
      })
      expect(masked.amountsVisible).toBe(false)
      expect(masked.items.every((i) => i.postSalaryCents === null && i.grossPayCents === null && i.deltaCents === null)).toBe(true)

      // 3) 未登记身份哈希的教师乙：仅返回候选并标 pending_review，不自动写入 archive_identities
      const cand = queryArchivePersonHistoryMatch(db, unit.unitId, pCandidateOnly.personId, {
        includeAmounts: true,
        unitKeyFilter: '019023'
      })
      expect(cand.hasConfirmedIdentityHash).toBe(false)
      expect(cand.items).toHaveLength(1)
      expect(cand.items[0].matchBasis).toBe('name_position_candidate')
      expect(cand.items[0].matchStatus).toBe('pending_review')
      expect((db.prepare('SELECT COUNT(*) AS n FROM archive_identities').get() as { n: number }).n).toBe(1)

      // 4) 重建派生索引 archive_match_index
      const rebuilt = rebuildArchiveMatchIndex(db, unit.unitId, '019023')
      expect(rebuilt.rebuiltPeopleCount).toBe(2)
      expect(rebuilt.matchedCount).toBe(1)
      expect(rebuilt.diffCount).toBe(1)
      expect(rebuilt.missingPayrollCount).toBe(1)
      expect(rebuilt.pendingReviewCount).toBe(1)
      expect((db.prepare('SELECT COUNT(*) AS n FROM archive_match_index').get() as { n: number }).n).toBe(4)

      // 5) 反向从历史工资按人查档案：已确认哈希精确命中，未确认仅返回任期候选且不写库
      const revConfirmed = lookupArchiveForSalaryPerson(db, unit.unitId, {
        idCard: idCardA,
        name: '教师甲',
        period: 202610
      })
      expect(revConfirmed.matched).toBe(true)
      expect(revConfirmed.matches).toHaveLength(1)
      expect(revConfirmed.matches[0].matchBasis).toBe('identity_hash')
      expect(revConfirmed.matches[0].periodEventIds).toHaveLength(1)

      const revCandidate = lookupArchiveForSalaryPerson(db, unit.unitId, {
        idCard: '321322199202020022',
        name: '教师乙',
        period: 202611
      })
      expect(revCandidate.matched).toBe(true)
      expect(revCandidate.matches[0].matchBasis).toBe('name_position_candidate')
      expect(lookupArchiveForSalaryPerson(db, unit.unitId, { name: '不存在的人', period: 202611 }).matched).toBe(false)

      // 6) 历史工资两张表全程零修改（封存、来源与全部记录纹丝不动）
      const historySnapshotAfter = JSON.stringify({
        periods: db.prepare('SELECT * FROM history_salary_periods ORDER BY id').all(),
        records: db.prepare('SELECT * FROM history_salary_records ORDER BY id').all()
      })
      expect(historySnapshotAfter).toBe(historySnapshotBefore)
    } finally {
      db.close()
    }
  })
})
