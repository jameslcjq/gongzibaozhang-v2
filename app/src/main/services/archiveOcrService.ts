import { spawn, type ChildProcess } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import type { Database } from 'better-sqlite3'
import type {
  ArchiveBatchOcrPageItem,
  ArchiveBatchOcrResult,
  ArchiveOcrEngineStatus,
  ArchivePageOcrResult,
  ArchiveRowKind
} from '../../shared/archiveTypes'
import { ARCHIVE_MAX_ORIGINAL_BYTES, readArchiveOriginal } from './archiveStorage'
import { recordArchiveOcrRun } from './archiveService'
import { detectSuspectedVoidRowIndices } from './archiveStrikethrough'

export const ARCHIVE_OCR_EXPECTED_ENGINE_SHA256 =
  '041cda8e4f2c40179aa47b48038473a0aca2d8a76a82afad7c5092ceb72fe083'

const MAX_STDOUT_BYTES = 2 * 1024 * 1024
const DEFAULT_OCR_TIMEOUT_MS = 90_000

export type ArchiveOcrWorkerPayload = {
  v: 1
  job: string
  sha: string
  engine: string
  turn: 0 | 1 | 2 | 3
  angle: number
  width: number
  height: number
  xs: number[]
  bands: Array<[number, number]>
  headings: string[]
  rows: string[][]
  warnings: string[]
}

export type ArchiveOcrRuntimeConfig = {
  /** 独立打包可执行文件模式（PyInstaller onedir: archive-ocr-worker.exe）或 Python 解释器模式二选一。 */
  executablePath?: string
  pythonPath?: string
  workerPath?: string
  runtimeSource: 'env' | 'packaged' | 'dev-venv'
  expectedEngineSha256?: string
}

const activeOcrJobs = new Map<string, { controller: AbortController; child?: ChildProcess }>()
const activeBatchCancels = new Map<string, { cancelled: boolean; currentJobId?: string }>()

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string' && item.length <= 4096)
}

function isOrderedIntArray(value: unknown, max: number): value is number[] {
  return (
    Array.isArray(value) &&
    value.every((n, i) => Number.isInteger(n) && n >= 0 && n <= max && (i === 0 || n > value[i - 1]))
  )
}

/** 严格校验离线 OCR 子进程返回的 JSON v1 结构（与阶段 1 engine.cjs 同口径）。 */
export function validateArchiveOcrPayload(
  raw: unknown,
  expectedJob: string,
  expectedSha: string,
  expectedEngineSha = ARCHIVE_OCR_EXPECTED_ENGINE_SHA256
): ArchiveOcrWorkerPayload {
  if (!raw || typeof raw !== 'object') throw new Error('离线 OCR 返回结果不是有效对象')
  const r = raw as Record<string, unknown>
  const width = r.width
  const height = r.height
  const xs = r.xs
  const bands = r.bands
  const headings = r.headings
  const rows = r.rows
  const warnings = r.warnings
  const turn = r.turn
  const angle = r.angle

  if (
    r.v !== 1 ||
    r.job !== expectedJob ||
    r.sha !== expectedSha ||
    (expectedEngineSha && r.engine !== expectedEngineSha) ||
    (turn !== 0 && turn !== 1 && turn !== 2 && turn !== 3) ||
    typeof angle !== 'number' ||
    !Number.isFinite(angle) ||
    Math.abs(angle) > 3 ||
    typeof width !== 'number' ||
    typeof height !== 'number' ||
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width <= 0 ||
    height <= 0 ||
    width > 3700 ||
    height > 3700 ||
    !isOrderedIntArray(xs, width) ||
    !isStringArray(headings) ||
    headings.length > 100 ||
    headings.length !== (xs.length ? xs.length - 1 : 1) ||
    !Array.isArray(rows) ||
    rows.length === 0 ||
    rows.length > 1000 ||
    !rows.every((row) => isStringArray(row) && row.length === headings.length) ||
    !rows.some((row) => (row as string[]).some((cell) => cell.trim().length > 0)) ||
    !isStringArray(warnings) ||
    warnings.length !== rows.length ||
    !Array.isArray(bands) ||
    bands.length !== (xs.length ? rows.length : 0) ||
    !bands.every((band) => isOrderedIntArray(band, height) && band.length === 2)
  ) {
    throw new Error('离线 OCR 结果校验失败，已拒绝落库')
  }

  return r as unknown as ArchiveOcrWorkerPayload
}

/** 探测本机可用的离线 OCR 运行时（环境变量 > 随主包内置可执行/Python > 开发环境 venv）。 */
export function resolveArchiveOcrRuntime(override?: Partial<ArchiveOcrRuntimeConfig>): ArchiveOcrRuntimeConfig | null {
  if (override?.executablePath) {
    if (existsSync(override.executablePath)) {
      return {
        executablePath: override.executablePath,
        runtimeSource: override.runtimeSource ?? 'env',
        expectedEngineSha256: override.expectedEngineSha256
      }
    }
    return null
  }
  if (override?.pythonPath && override?.workerPath) {
    if (existsSync(override.pythonPath) && existsSync(override.workerPath)) {
      return {
        pythonPath: override.pythonPath,
        workerPath: override.workerPath,
        runtimeSource: override.runtimeSource ?? 'env',
        expectedEngineSha256: override.expectedEngineSha256
      }
    }
    return null
  }

  // 1) 环境变量指定的独立可执行文件
  const envExe = String(process.env.PAYROLL_ARCHIVE_OCR_EXECUTABLE || '').trim()
  if (envExe && existsSync(envExe)) {
    return { executablePath: envExe, runtimeSource: 'env' }
  }

  // 2) 随主包内置的 PyInstaller 独立可执行文件（resources/archive-ocr/archive-ocr-worker.exe）
  const packagedExeCandidates = [
    process.resourcesPath ? join(process.resourcesPath, 'archive-ocr', 'archive-ocr-worker.exe') : '',
    resolve(process.cwd(), 'installer/resources/archive-ocr/archive-ocr-worker.exe')
  ].filter(Boolean)
  const packagedExe = packagedExeCandidates.find((p) => existsSync(p))
  if (packagedExe) {
    return { executablePath: packagedExe, runtimeSource: 'packaged' }
  }

  // 3) Python 脚本模式（环境变量 > 随包嵌入式 Python > 开发环境 venv）
  const workerCandidates = [
    process.env.PAYROLL_ARCHIVE_OCR_WORKER || '',
    process.resourcesPath ? join(process.resourcesPath, 'archive-ocr', 'worker.py') : '',
    resolve(process.cwd(), 'scripts/archive-lab/worker.py'),
    resolve(dirname(process.cwd()), 'app/scripts/archive-lab/worker.py'),
    resolve(__dirname, '../../../scripts/archive-lab/worker.py')
  ].filter(Boolean)
  const workerPath = workerCandidates.find((p) => existsSync(p))
  if (!workerPath) return null

  const envPython = String(process.env.PAYROLL_ARCHIVE_OCR_PYTHON || '').trim()
  if (envPython && existsSync(envPython)) {
    return { pythonPath: envPython, workerPath, runtimeSource: 'env' }
  }

  const packagedPython = process.resourcesPath
    ? join(process.resourcesPath, 'archive-ocr', 'python', 'python.exe')
    : ''
  if (packagedPython && existsSync(packagedPython)) {
    return { pythonPath: packagedPython, workerPath, runtimeSource: 'packaged' }
  }

  const devPython = 'E:/工资档案采集/.venv/Scripts/python.exe'
  if (existsSync(devPython)) {
    return { pythonPath: devPython, workerPath, runtimeSource: 'dev-venv' }
  }

  return null
}

export function getArchiveOcrEngineStatus(override?: Partial<ArchiveOcrRuntimeConfig>): ArchiveOcrEngineStatus {
  const runtime = resolveArchiveOcrRuntime(override)
  if (!runtime) {
    return {
      available: false,
      engineSha256: ARCHIVE_OCR_EXPECTED_ENGINE_SHA256,
      runtimeSource: 'none',
      message: '本机未检测到离线 OCR 引擎运行时（仍可正常使用原件采集、人工录入与复核功能）。'
    }
  }
  return {
    available: true,
    engineSha256: runtime.expectedEngineSha256 ?? ARCHIVE_OCR_EXPECTED_ENGINE_SHA256,
    runtimeSource: runtime.runtimeSource,
    message:
      runtime.runtimeSource === 'packaged'
        ? '已就绪（随包离线 OCR 引擎）'
        : runtime.runtimeSource === 'env'
          ? '已就绪（环境变量指定离线引擎）'
          : '已就绪（本地开发隔离虚拟环境引擎）'
  }
}

/** 根据列结构、表头与告警严格区分 main / continuation / unknown；未知版式绝不可标为主行。 */
export function classifyOcrRows(payload: ArchiveOcrWorkerPayload): {
  template: string
  rows: Array<{ kind: ArchiveRowKind; cells: string[] }>
} {
  const colCount = payload.headings.length
  const hasGrid = payload.xs.length >= 2
  const isTextFallback = !hasGrid || (colCount === 1 && payload.headings[0].includes('待核'))
  const hasUnknownTemplateWarning = payload.warnings.some((w) => /未知版式/.test(w))
  const isUnknownTemplate = isTextFallback || hasUnknownTemplateWarning

  const template = isTextFallback
    ? 'unknown-text'
    : isUnknownTemplate
      ? `unknown-${colCount}col`
      : `grid-${colCount}col`

  const isEmptyOrDash = (val: string | undefined): boolean => {
    const t = String(val ?? '').trim()
    return !t || /^[-—–_－=~·•.]+$/.test(t)
  }
  const nameColIdx = payload.headings.findIndex((h) => /姓名/.test(String(h ?? '').replace(/\s+/g, '')))

  const rows: Array<{ kind: ArchiveRowKind; cells: string[] }> = payload.rows.map((cells, idx) => {
    if (isUnknownTemplate) {
      return { kind: 'unknown', cells }
    }
    const warning = payload.warnings[idx] ?? ''
    const firstSubstantive = cells.findIndex((c) => !isEmptyOrDash(c))
    const nameMissing = nameColIdx >= 0 ? isEmptyOrDash(cells[nameColIdx]) : isEmptyOrDash(cells[1])
    const looksLikeContinuation =
      /续行/.test(warning) ||
      (cells.length >= 3 && isEmptyOrDash(cells[0]) && nameMissing && firstSubstantive >= 2)
    return { kind: looksLikeContinuation ? 'continuation' : 'main', cells }
  })

  return { template, rows }
}

/** 一次性子进程调用离线 OCR（stdin 传原件字节、stdout 严格校验 JSON v1，支持超时与取消）。 */
export function invokeArchiveOcrWorker(
  bytes: Buffer,
  options: {
    jobId: string
    runtime: ArchiveOcrRuntimeConfig
    forcedTurn?: 0 | 1 | 2 | 3
    timeoutMs?: number
    signal?: AbortSignal
  }
): Promise<ArchiveOcrWorkerPayload> {
  if (!Buffer.isBuffer(bytes) || bytes.length === 0 || bytes.length > ARCHIVE_MAX_ORIGINAL_BYTES) {
    return Promise.reject(new Error('原件字节大小异常，已拒绝送入离线 OCR'))
  }
  if (
    options.forcedTurn !== undefined &&
    options.forcedTurn !== 0 &&
    options.forcedTurn !== 1 &&
    options.forcedTurn !== 2 &&
    options.forcedTurn !== 3
  ) {
    return Promise.reject(new Error('手动旋转角度参数无效（仅支持 0/1/2/3）'))
  }
  const expectedSha = createHash('sha256').update(bytes).digest('hex')
  const timeoutMs = options.timeoutMs ?? DEFAULT_OCR_TIMEOUT_MS

  return new Promise((resolvePromise, rejectPromise) => {
    let settled = false
    const finish = (fn: () => void) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      activeOcrJobs.delete(options.jobId)
      fn()
    }

    const spawnCmd = options.runtime.executablePath ?? options.runtime.pythonPath
    const turnArgs = options.forcedTurn !== undefined ? [`--turn=${options.forcedTurn}`] : []
    const spawnArgs = options.runtime.executablePath
      ? [options.jobId, ...turnArgs]
      : ['-I', '-B', options.runtime.workerPath ?? '', options.jobId, ...turnArgs]
    if (!spawnCmd) {
      finish(() => rejectPromise(new Error('离线 OCR 运行时配置缺少可执行程序路径')))
      return
    }

    const child = spawn(spawnCmd, spawnArgs, {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'ignore'],
      signal: options.signal
    })
    const activeEntry = activeOcrJobs.get(options.jobId)
    if (activeEntry) activeEntry.child = child

    const chunks: Buffer[] = []
    let stdoutBytes = 0

    const abortRun = (reason: string) => {
      try {
        child.kill()
      } catch {
        // ignore
      }
      finish(() => rejectPromise(new Error(reason)))
    }

    const timer = setTimeout(() => abortRun('离线 OCR 识别超时，已中止子进程'), timeoutMs)

    if (options.signal) {
      if (options.signal.aborted) {
        abortRun('离线 OCR 识别已取消')
        return
      }
      options.signal.addEventListener('abort', () => abortRun('离线 OCR 识别已取消'), { once: true })
    }

    child.on('error', () => finish(() => rejectPromise(new Error('离线 OCR 引擎启动失败'))))
    child.stdin.on('error', () => abortRun('离线 OCR 输入传输中断'))
    child.stdout.on('error', () => abortRun('离线 OCR 输出读取中断'))
    child.stdout.on('data', (chunk: Buffer) => {
      stdoutBytes += chunk.length
      if (stdoutBytes > MAX_STDOUT_BYTES) {
        abortRun('离线 OCR 输出超过大小上限（2 MiB）')
        return
      }
      chunks.push(chunk)
    })

    child.once('close', (code) => {
      if (settled) return
      if (code !== 0) {
        finish(() => rejectPromise(new Error(`离线 OCR 子进程异常退出（退出码 ${code ?? 'unknown'}）`)))
        return
      }
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        const validated = validateArchiveOcrPayload(
          parsed,
          options.jobId,
          expectedSha,
          options.runtime.expectedEngineSha256 ?? ARCHIVE_OCR_EXPECTED_ENGINE_SHA256
        )
        finish(() => resolvePromise(validated))
      } catch (error) {
        finish(() =>
          rejectPromise(error instanceof Error ? error : new Error('离线 OCR 返回结果解析或校验失败'))
        )
      }
    })

    child.stdin.end(bytes)
  })
}

export function cancelArchiveOcrJob(jobId: string): boolean {
  const entry = activeOcrJobs.get(jobId)
  if (!entry) return false
  entry.controller.abort()
  try {
    entry.child?.kill()
  } catch {
    // ignore
  }
  activeOcrJobs.delete(jobId)
  return true
}

export function cancelArchiveBatchOcr(batchId: string): boolean {
  const entry = activeBatchCancels.get(batchId)
  if (!entry) return false
  entry.cancelled = true
  if (entry.currentJobId) cancelArchiveOcrJob(entry.currentJobId)
  return true
}

/** 顺序排队对整个批次执行离线 OCR（单进程串行防内存打满，支持随时中止）。 */
export async function runArchiveBatchOcr(
  db: Database,
  originalsRoot: string,
  input: {
    unitId: string
    batchId: string
    actor: string
    onlyUnprocessed?: boolean
    timeoutMs?: number
    forbiddenRoots?: readonly string[]
    runtimeOverride?: Partial<ArchiveOcrRuntimeConfig>
    onJobCreated?: (jobId: string) => void
  }
): Promise<ArchiveBatchOcrResult> {
  const batchId = String(input.batchId ?? '').trim()
  if (!batchId) throw new Error('批次编号不能为空。')
  if (activeBatchCancels.has(batchId)) {
    throw new Error(`批次 ${batchId} 正在执行批量识别，请等待完成或先中止。`)
  }

  const pages = db
    .prepare<[string, string], { page_id: string; page_no: number; run_count: number }>(
      `SELECT p.page_id, p.page_no,
              (SELECT COUNT(*) FROM archive_runs r WHERE r.unit_id = p.unit_id AND r.page_id = p.page_id) AS run_count
       FROM archive_pages p
       WHERE p.unit_id = ? AND p.batch_id = ?
       ORDER BY p.page_no ASC`
    )
    .all(input.unitId, batchId)

  const state: { cancelled: boolean; currentJobId?: string } = { cancelled: false }
  activeBatchCancels.set(batchId, state)

  const items: ArchiveBatchOcrPageItem[] = []
  let succeededCount = 0
  let skippedCount = 0
  let failedCount = 0

  try {
    for (const page of pages) {
      if (state.cancelled) {
        items.push({ pageId: page.page_id, pageNo: page.page_no, status: 'cancelled', message: '已中止批量识别' })
        continue
      }
      if (input.onlyUnprocessed !== false && page.run_count > 0) {
        skippedCount += 1
        items.push({ pageId: page.page_id, pageNo: page.page_no, status: 'skipped', message: '已有识别记录，已跳过' })
        continue
      }
      try {
        const res = await runArchivePageOcr(db, originalsRoot, {
          unitId: input.unitId,
          pageId: page.page_id,
          actor: input.actor,
          timeoutMs: input.timeoutMs,
          forbiddenRoots: input.forbiddenRoots,
          runtimeOverride: input.runtimeOverride,
          onJobCreated: (jid) => {
            state.currentJobId = jid
          }
        })
        succeededCount += 1
        items.push({
          pageId: page.page_id,
          pageNo: page.page_no,
          status: 'succeeded',
          template: res.template,
          rowCount: res.rowCount,
          unknownRowCount: res.unknownRowCount,
          message: `识别 ${res.rowCount} 行（${res.template}）`
        })
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error)
        if (state.cancelled || /取消/.test(msg)) {
          state.cancelled = true
          items.push({ pageId: page.page_id, pageNo: page.page_no, status: 'cancelled', message: msg })
        } else {
          failedCount += 1
          items.push({ pageId: page.page_id, pageNo: page.page_no, status: 'failed', message: msg })
        }
      } finally {
        state.currentJobId = undefined
      }
    }

    return {
      batchId,
      totalPages: pages.length,
      succeededCount,
      skippedCount,
      failedCount,
      cancelled: state.cancelled,
      items
    }
  } finally {
    activeBatchCancels.delete(batchId)
  }
}

/** 对指定已入库档案页执行一次离线 OCR，全程记录 archive_jobs，结果安全落入 archive_runs + archive_rows。 */
export async function runArchivePageOcr(
  db: Database,
  originalsRoot: string,
  input: {
    unitId: string
    pageId: string
    actor: string
    forcedTurn?: 0 | 1 | 2 | 3
    timeoutMs?: number
    forbiddenRoots?: readonly string[]
    runtimeOverride?: Partial<ArchiveOcrRuntimeConfig>
    onJobCreated?: (jobId: string) => void
  }
): Promise<ArchivePageOcrResult> {
  const actor = String(input.actor ?? '').trim()
  if (!actor) throw new Error('缺少经办人身份，无法发起离线 OCR')
  if (
    input.forcedTurn !== undefined &&
    input.forcedTurn !== 0 &&
    input.forcedTurn !== 1 &&
    input.forcedTurn !== 2 &&
    input.forcedTurn !== 3
  ) {
    throw new Error('手动旋转角度参数无效（仅支持 0/1/2/3）')
  }

  const runtime = resolveArchiveOcrRuntime(input.runtimeOverride)
  if (!runtime) {
    throw new Error('本机未配置离线 OCR 引擎运行时，请使用手工录入或先配置离线引擎。')
  }

  const pageFile = db
    .prepare<[string, string], { file_id: string; sha256: string; byte_length: number }>(
      `SELECT f.file_id, f.sha256, f.byte_length
       FROM archive_pages p
       JOIN archive_files f USING(unit_id, file_id)
       WHERE p.unit_id = ? AND p.page_id = ?`
    )
    .get(input.unitId, input.pageId)
  if (!pageFile) throw new Error(`未找到待识别的档案页：${input.pageId}`)

  const original = readArchiveOriginal(
    originalsRoot,
    input.unitId,
    pageFile.sha256,
    pageFile.byte_length,
    input.forbiddenRoots
  )

  const jobId = randomUUID()
  const controller = new AbortController()
  activeOcrJobs.set(jobId, { controller })
  input.onJobCreated?.(jobId)

  db.prepare(
    `INSERT INTO archive_jobs(unit_id, job_id, job_kind, status, target_ref, engine_version, payload_json, attempts, created_by)
     VALUES(?, ?, 'ocr', 'running', ?, ?, ?, 1, ?)`
  ).run(
    input.unitId,
    jobId,
    input.pageId,
    runtime.expectedEngineSha256 ?? ARCHIVE_OCR_EXPECTED_ENGINE_SHA256,
    JSON.stringify({
      fileId: pageFile.file_id,
      sha256: pageFile.sha256,
      ...(input.forcedTurn !== undefined ? { forcedTurn: input.forcedTurn } : {})
    }),
    actor
  )

  try {
    const payload = await invokeArchiveOcrWorker(original.bytes, {
      jobId,
      runtime,
      forcedTurn: input.forcedTurn,
      timeoutMs: input.timeoutMs,
      signal: controller.signal
    })
    const classified = classifyOcrRows(payload)
    const run = recordArchiveOcrRun(db, {
      unitId: input.unitId,
      pageId: input.pageId,
      engine: payload.engine.slice(0, 16),
      template: classified.template,
      rotation: payload.turn,
      rows: classified.rows,
      actor
    })

    const suspectedVoidIndices = detectSuspectedVoidRowIndices(original.bytes, {
      turn: payload.turn,
      width: payload.width,
      height: payload.height,
      xs: payload.xs,
      bands: payload.bands,
      warnings: payload.warnings
    })

    db.prepare(
      `UPDATE archive_jobs
       SET status = 'succeeded', payload_json = ?, error_message = NULL, updated_at = CURRENT_TIMESTAMP
       WHERE unit_id = ? AND job_id = ?`
    ).run(
      JSON.stringify({
        runId: run.runId,
        template: classified.template,
        turn: payload.turn,
        angle: payload.angle,
        width: payload.width,
        height: payload.height,
        xs: payload.xs,
        bands: payload.bands,
        headings: payload.headings,
        warnings: payload.warnings,
        suspectedVoidIndices
      }),
      input.unitId,
      jobId
    )

    return {
      jobId,
      runId: run.runId,
      pageId: input.pageId,
      template: classified.template,
      rotation: payload.turn,
      deskewAngle: payload.angle,
      rowCount: classified.rows.length,
      mainRowCount: classified.rows.filter((r) => r.kind === 'main').length,
      continuationRowCount: classified.rows.filter((r) => r.kind === 'continuation').length,
      unknownRowCount: classified.rows.filter((r) => r.kind === 'unknown').length,
      warnings: payload.warnings.filter((w) => w.trim().length > 0)
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    const cancelled = /取消/.test(message)
    db.prepare(
      `UPDATE archive_jobs
       SET status = ?, error_message = ?, updated_at = CURRENT_TIMESTAMP
       WHERE unit_id = ? AND job_id = ?`
    ).run(cancelled ? 'cancelled' : 'failed', message, input.unitId, jobId)
    throw error
  } finally {
    activeOcrJobs.delete(jobId)
  }
}
