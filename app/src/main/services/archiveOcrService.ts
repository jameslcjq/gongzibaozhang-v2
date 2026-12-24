import { cleanArchiveName } from '../../shared/archiveName'
import { spawn, type ChildProcess } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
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
import { recordArchiveOcrRun,saveArchiveReviewRevision,getArchivePageDetail,getArchiveUnitStandardName } from './archiveService'
import { calibrateArchiveSalaryRow } from '../../shared/officialSalaryStandards'
import { checkArchiveArithmetic } from '../../shared/archiveArithmetic'
import { detectSuspectedVoidRowIndices } from './archiveStrikethrough'
import { ArchiveOcrPersistentWorker } from './archiveOcrPersistentWorker'

export const ARCHIVE_OCR_EXPECTED_ENGINE_SHA256 =
  '041cda8e4f2c40179aa47b48038473a0aca2d8a76a82afad7c5092ceb72fe083'

const MAX_STDOUT_BYTES = 2 * 1024 * 1024
const DEFAULT_OCR_TIMEOUT_MS = 90_000

import type { ArchiveDocumentMetadata } from '../../shared/archiveTypes'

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
  document?: ArchiveDocumentMetadata
  templateVerified?: boolean
  suspectedVoidIndices?: number[]
  mergedNameLinks?: Array<{rowIndex:number;nameRowIndex:number}>
}

export type ArchiveOcrRuntimeConfig = {
  /** 独立打包可执行文件模式（PyInstaller onedir: archive-ocr-worker.exe）或 Python 解释器模式二选一。 */
  executablePath?: string
  pythonPath?: string
  workerPath?: string
  runtimeSource: 'env' | 'packaged' | 'dev-venv'
  expectedEngineSha256?: string
  /** Enabled only for an explicitly verified runtime or a packaged binary with parity-test marker. */
  persistentProtocol?: boolean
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

  const doc=r.document
  if(doc!==undefined){
    if(!doc || typeof doc!=='object' || Array.isArray(doc))throw new Error('档案标题元数据无效')
    const d=doc as Record<string,unknown>
    if((d.title!==undefined&&(typeof d.title!=='string'||d.title.length>160))||
       (d.changeType!==undefined&&!['salary_standard','grade_promotion','probation_regular','post_appointment','other'].includes(String(d.changeType)))||
       (d.explicitYear!==undefined&&(!Number.isInteger(d.explicitYear)||Number(d.explicitYear)<1990||Number(d.explicitYear)>2099))||
       (d.pageNumber!==undefined&&(!Number.isInteger(d.pageNumber)||Number(d.pageNumber)<1||Number(d.pageNumber)>999))||
       (d.pageTotal!==undefined&&(!Number.isInteger(d.pageTotal)||Number(d.pageTotal)<1||Number(d.pageTotal)>999))||
       (d.pageNumber!==undefined&&d.pageTotal!==undefined&&Number(d.pageNumber)>Number(d.pageTotal))||
       (d.unitName!==undefined&&(typeof d.unitName!=='string'||d.unitName.length>100))||
       (d.approvalDate!==undefined&&(typeof d.approvalDate!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(d.approvalDate)))||
       (d.backpayEndYm!==undefined&&(typeof d.backpayEndYm!=='string'||!/^\d{4}-(0[1-9]|1[0-2])$/.test(d.backpayEndYm))))throw new Error('档案标题元数据校验失败')
  }
  if(r.templateVerified!==undefined&&typeof r.templateVerified!=='boolean')throw new Error('版式校验标志无效')
  if(r.suspectedVoidIndices!==undefined&&(!Array.isArray(r.suspectedVoidIndices)||
     !r.suspectedVoidIndices.every(i=>Number.isInteger(i)&&i>=0&&i<(rows as unknown[]).length)))throw new Error('划掉行标志无效')
  if(r.mergedNameLinks!==undefined&&(!Array.isArray(r.mergedNameLinks)||
    r.mergedNameLinks.some(l=>!l||!Number.isInteger(l.rowIndex)||!Number.isInteger(l.nameRowIndex)||l.rowIndex<0||l.nameRowIndex<=l.rowIndex||l.nameRowIndex>=(rows as unknown[]).length)))throw new Error('合并姓名行位置无效')
  return r as unknown as ArchiveOcrWorkerPayload
}

/** 探测本机可用的离线 OCR 运行时（环境变量 > 随主包内置可执行/Python > 开发环境 venv）。 */
const verifiedPersistentExecutables = new Map<string, { stamp: string; verified: boolean }>()

function supportsPackagedPersistentProtocol(exe: string): boolean {
  const marker = join(dirname(exe), 'persistent-v1.json')
  const adapter = join(dirname(exe), 'grid_adapter.py')
  try {
    const e = statSync(exe), m = statSync(marker), a = statSync(adapter)
    const stamp = `${e.size}:${e.mtimeMs}:${m.size}:${m.mtimeMs}:${a.size}:${a.mtimeMs}`
    const previous = verifiedPersistentExecutables.get(exe)
    if (previous?.stamp === stamp) return previous.verified
    const info = JSON.parse(readFileSync(marker, 'utf8')) as { protocol?: string; engineSha256?: string; executableSha256?: string; gridAdapterSha256?: string }
    const verified = info.protocol === 'jsonl-v1' && info.engineSha256 === ARCHIVE_OCR_EXPECTED_ENGINE_SHA256 &&
      info.executableSha256 === createHash('sha256').update(readFileSync(exe)).digest('hex') &&
      info.gridAdapterSha256 === createHash('sha256').update(readFileSync(adapter)).digest('hex')
    verifiedPersistentExecutables.set(exe, { stamp, verified })
    return verified
  } catch { return false }
}

const persistentWorkers = new Map<string, ArchiveOcrPersistentWorker<ArchiveOcrWorkerPayload>>()

let sessionEpoch = 0
export function archiveOcrEpoch() { return sessionEpoch }

export function closeArchiveOcrPersistentWorkers(): void {
  sessionEpoch++
  for (const batch of activeBatchCancels.values()) batch.cancelled = true
  // Close the queues first, otherwise cancelling the head could launch the next job.
  for (const worker of persistentWorkers.values()) worker.close()
  persistentWorkers.clear()
  for (const id of activeOcrJobs.keys()) cancelArchiveOcrJob(id)
}

function getPersistentWorker(command: string, runtime: ArchiveOcrRuntimeConfig): ArchiveOcrPersistentWorker<ArchiveOcrWorkerPayload> {
  const args = runtime.executablePath ? ['--serve'] : ['-I', '-B', runtime.workerPath ?? '', '--serve']
  const engine = runtime.expectedEngineSha256 ?? ARCHIVE_OCR_EXPECTED_ENGINE_SHA256
  const key = JSON.stringify([command, args, engine])
  let worker = persistentWorkers.get(key)
  if (!worker) {
    // Normally there is one configured runtime. An override must not cancel
    // another unit test or an already-running job using the previous runtime.
    worker = new ArchiveOcrPersistentWorker(command, args, engine)
    persistentWorkers.set(key, worker)
  }
  return worker
}

export function resolveArchiveOcrRuntime(override?: Partial<ArchiveOcrRuntimeConfig>): ArchiveOcrRuntimeConfig | null {
  if (override?.executablePath) {
    if (existsSync(override.executablePath)) {
      return {
        executablePath: override.executablePath,
        runtimeSource: override.runtimeSource ?? 'env',
        expectedEngineSha256: override.expectedEngineSha256,
        persistentProtocol: override.persistentProtocol ?? supportsPackagedPersistentProtocol(override.executablePath)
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
        expectedEngineSha256: override.expectedEngineSha256,
        persistentProtocol: override.persistentProtocol === true
      }
    }
    return null
  }

  // 1) 环境变量指定的独立可执行文件
  const envExe = String(process.env.PAYROLL_ARCHIVE_OCR_EXECUTABLE || '').trim()
  if (envExe && existsSync(envExe)) {
    return { executablePath: envExe, runtimeSource: 'env', persistentProtocol: supportsPackagedPersistentProtocol(envExe) || process.env.PAYROLL_ARCHIVE_OCR_PERSISTENT === '1' }
  }

  // 2) 随主包内置的 PyInstaller 独立可执行文件（resources/archive-ocr/archive-ocr-worker.exe）
  const packagedExeCandidates = [
    process.resourcesPath ? join(process.resourcesPath, 'archive-ocr', 'archive-ocr-worker.exe') : '',
    resolve(process.cwd(), 'installer/resources/archive-ocr/archive-ocr-worker.exe')
  ].filter(Boolean)
  const packagedExe = packagedExeCandidates.find((p) => existsSync(p))
  if (packagedExe) {
    return { executablePath: packagedExe, runtimeSource: 'packaged', persistentProtocol: supportsPackagedPersistentProtocol(packagedExe) }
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
    return { pythonPath: envPython, workerPath, runtimeSource: 'env', persistentProtocol: process.env.PAYROLL_ARCHIVE_OCR_PERSISTENT === '1' }
  }

  const packagedPython = process.resourcesPath
    ? join(process.resourcesPath, 'archive-ocr', 'python', 'python.exe')
    : ''
  if (packagedPython && existsSync(packagedPython)) {
    return { pythonPath: packagedPython, workerPath, runtimeSource: 'packaged', persistentProtocol: process.env.PAYROLL_ARCHIVE_OCR_PERSISTENT === '1' }
  }

  const devPython = 'E:/工资档案采集/.venv/Scripts/python.exe'
  if (existsSync(devPython)) {
    return { pythonPath: devPython, workerPath, runtimeSource: 'dev-venv', persistentProtocol: process.env.PAYROLL_ARCHIVE_OCR_PERSISTENT === '1' }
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
  const semanticUnverified=payload.templateVerified===false||(hasUnknownTemplateWarning&&payload.templateVerified!==true)
  const evidence=archiveOrientationEvidence(payload)
  const isUnknownTemplate=isTextFallback||(semanticUnverified&&!evidence.accepted)
  // A coherent grid can be recorded even when one or more real leaf headings
  // remain unresolved. The page-level templateVerified=false still blocks publication.
  const template=isTextFallback?'unknown-text':isUnknownTemplate?`unknown-${colCount}col`:semanticUnverified?`unverified-${colCount}col`:`grid-${colCount}col`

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
    const reviewNameCol=semanticUnverified?evidence.identityColumn:nameColIdx
    const nameMissing=reviewNameCol>=0?isEmptyOrDash(cells[reviewNameCol]):false
    // An inferred position is directional evidence only; it cannot authorize
    // inheritance or assignment. A visible named row must never be reduced to a continuation.
    const looksLikeContinuation=semanticUnverified?
      nameMissing&&(/续行/.test(warning)||(isEmptyOrDash(cells[0])&&firstSubstantive>=2)):
      /续行/.test(warning)||(cells.length>=3&&isEmptyOrDash(cells[0])&&nameMissing&&firstSubstantive>=2)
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
  const spawnCmd = options.runtime.executablePath ?? options.runtime.pythonPath
  if (!spawnCmd) return Promise.reject(new Error('OCR 运行时配置缺少可执行程序路径'))

  if (options.runtime.persistentProtocol) {
    return getPersistentWorker(spawnCmd, options.runtime).invoke({
      job: options.jobId, bytes, turn: options.forcedTurn, timeoutMs, signal: options.signal,
      validate: raw => {
        const page = validateArchiveOcrPayload(raw, options.jobId, expectedSha,
          options.runtime.expectedEngineSha256 ?? ARCHIVE_OCR_EXPECTED_ENGINE_SHA256)
        if (options.forcedTurn !== undefined && page.turn !== options.forcedTurn) {
          throw new Error('识别引擎返回的方向与指定方向不一致')
        }
        return page
      }
    })
  }

  return new Promise((resolvePromise, rejectPromise) => {
    let settled = false
    const onCancel = () => abortRun('离线 OCR 识别已取消')
    const finish = (fn: () => void) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      options.signal?.removeEventListener('abort', onCancel)
      fn()
    }

    const turnArgs = options.forcedTurn !== undefined ? [`--turn=${options.forcedTurn}`] : []
    const spawnArgs = options.runtime.executablePath
      ? [options.jobId, ...turnArgs]
      : ['-I', '-B', options.runtime.workerPath ?? '', options.jobId, ...turnArgs]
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
      options.signal.addEventListener('abort', onCancel, { once: true })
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

type Turn = ArchiveOcrWorkerPayload['turn']

/** 表头由引擎按列数生成，不能单靠表头或网格判断方向。 */
/** Direction is a property of the independently recognized row content, not salary-template completeness.
 * Never use a guessed identity column to bind a person. Only printed, independently checked headers
 * can establish the semantic mapping used by matching, calculations or publication. */
export function archiveOrientationEvidence(page: ArchiveOcrWorkerPayload): {
  accepted:boolean; score:number; decisive:boolean; identityColumn:number; headerAgreement:boolean
} {
  const {headings,rows,warnings,xs}=page
  const rejected={accepted:false,score:0,decisive:false,identityColumn:-1,headerAgreement:false}
  if(xs.length<2||!rows.length||headings.length!==xs.length-1||rows.some(r=>r.length!==headings.length))return rejected
  if(xs.at(-1)!<=xs[0]||page.width<=0||(xs.at(-1)!-xs[0])<page.width*.35)return rejected
  const normalize=(v:string)=>String(v??'').replace(/\s+/g,'').trim()
  const hs=headings.map(normalize)
  const namedIndices=hs.map((h,i)=>h==='姓名'?i:-1).filter(i=>i>=0)
  const printedName=namedIndices.length===1?namedIndices[0]:-1
  const printedIdentity=hs.some(h=>/^(?:序号|人员编号|个人编号|工号|性别|工作时间|参加工作时间|入职时间)$/.test(h))
  const documentAnchor=Boolean(page.document?.title&&page.document?.changeType)
  const span=xs.at(-1)!-xs[0]
  const candidateIndices=hs.map((_,i)=>i).filter(i=>i===printedName||headings.length>=10&&
    (xs[i]+xs[i+1]-2*xs[0])/(2*span)<.45)
  const isName=(v:string)=>{
    const n=cleanArchiveName(v)
    return /^[\p{Script=Han}·]{2,12}$/u.test(n)&&
      !/姓名|性别|序号|人员|编号|工号|参加工作|工作时间|年月|学历|本科|大专|中专|高中|硕士|博士|专科|研究生|技工|事业|管理|职员|专技|专业技术|工勤|试用|见习|考核|合计|小计|工资|薪级|岗位|等级|津贴|补贴|补发|增资|金额|调整|教师|单位|退休|在职|普通|正常|优秀|合格|调动|初中|小学|未知|待核|打印|备注/.test(n)
  }
  const isDate=(v:string)=>{
    const m=/^((?:19|20)\d{2})[.\-/年]?(0?[1-9]|1[0-2])月?$/.exec(v)
    return Boolean(m)
  }
  const isAmount=(v:string)=>/^\d{3,6}(?:\.\d{1,2})?$/.test(v)&&!isDate(v)
  const isIdentifier=(v:string)=>/^[A-Za-z]?\d{1,9}$/.test(v)&&!isDate(v)
  const isPerson=(v:string)=>/^(?:男|女)$/.test(v)||isDate(v)||/^(?:专技|专业技术|管理|工勤|技术工|职员|见习|试用|\d{1,2}级)/.test(v)
  const isStrongIdentity=(v:string)=>/^(?:男|女)$/.test(v)||isDate(v)
  const normalized=rows.map(row=>row.map(normalize))
  const candidates=candidateIndices.map(index=>{
    const explicit=index===printedName
    let usable=0,names=0,main=0,anchors=0,dateOrGender=0,leadingIds=0,robustRows=0
    const amountColumns=new Map<number,number>()
    for(const [i,cells] of normalized.entries()){
      const prefix=cells.slice(0,Math.max(1,index+1))
      if(cells.every(v=>!v||/^[-—–_]+$/.test(v))||prefix.some(v=>/^(?:本页)?[小合总]计$/.test(v))||
        (prefix.includes('姓名')&&cells.some(v=>/岗位工资|薪级工资|人员编号/.test(v))))continue
      const named=isName(cells[index]??'')
      if(!named&&/续行/.test(warnings[i]??'')&&!prefix.some(v=>isName(v)||isIdentifier(v)))continue
      main++
      if(!named)continue
      names++
      // Only the identity band and salary content are used. Heading count/sequence
      // never supplies an identity, and a numeric personnel number is not a salary amount.
      const leading=cells.slice(0,index).some(isIdentifier)
      const after=cells.slice(index+1)
      const strong=after.some(isStrongIdentity)
      const personnel=after.some(isPerson)
      const amountIds=after.map((v,j)=>isAmount(v)?j+index+1:-1).filter(j=>j>=0)
      // A complete single-person roster can be directional evidence without a
      // printed name heading: ordered sequence+personnel-number, gender, work
      // month, years, several amounts, and a distinct trailing effective month.
      // These are independently checked content roles, not fixed column slots.
      const left=cells.slice(0,index)
      const twoIdentifiers=left.some((v,si)=>/^\d{1,4}$/.test(v)&&left.slice(si+1).some(x=>/^[A-Za-z]?\d{3,9}$/.test(x)&&!isDate(x)))
      const early=amountIds.length?cells.slice(index+1,amountIds[0]):after
      const trailingMonth=amountIds.length>=4&&cells.slice(amountIds[2]+1).some(isDate)
      const robust=twoIdentifiers&&early.some(v=>/^(?:男|女)$/.test(v))&&early.some(isDate)&&
        early.some(v=>/^\d{1,2}(?:\.\d+)?年$/.test(v))&&amountIds.length>=4&&trailingMonth
      if(robust)robustRows++
      if(leading)leadingIds++
      if(strong)dateOrGender++
      if(leading||strong)anchors++
      const short=hs.length<10
      const shortReliable=short&&explicit&&page.templateVerified!==false&&!(warnings[i]??'').includes('未知版式')&&amountIds.length>=1
      const reliable=short?shortReliable:amountIds.length>=2&&personnel&&(explicit?(leading||strong):(leading&&strong))
      if(!reliable)continue
      usable++
      for(const col of amountIds)amountColumns.set(col,(amountColumns.get(col)??0)+1)
    }
    const minRows=rows.length<=2?1:2
    const repeatedAmounts=[...amountColumns.values()].filter(n=>n>=Math.min(2,Math.max(1,usable))).length
    const short=hs.length<10
    const accepted=usable>=minRows&&usable*2>=Math.max(1,main)&&
      (short||repeatedAmounts>=2)&&
      (explicit||(main>=2&&usable>=2&&leadingIds>=usable&&dateOrGender>=usable)||(main===1&&usable===1&&robustRows===1))
    // Independently verified printed title/identity plus strongly coherent row evidence
    // can end the search early. Weak but valid orientation candidates are compared.
    const decisive=accepted&&(short&&explicit||page.templateVerified===true&&explicit||robustRows>=minRows&&robustRows*4>=main*3||
      usable>=2&&usable*4>=main*3&&anchors>=usable&&
      (explicit&&printedIdentity&&documentAnchor||!explicit&&documentAnchor&&leadingIds>=usable&&dateOrGender>=usable&&usable>=3))
    const score=usable*1000+names*30+Math.min(usable,anchors)*20+(explicit?50:0)+(documentAnchor?30:0)+Math.min(6,repeatedAmounts)*5
    return {accepted,score,decisive,identityColumn:index,headerAgreement:explicit,usable,main}
  }).sort((a,b)=>Number(b.accepted)-Number(a.accepted)||b.score-a.score)
  const best=candidates[0]
  if(!best)return rejected
  // A second plausible identity column with comparable coherent evidence is not
  // an identity inference; retain manual review unless the actual printed name column supports it.
  const competing=candidates.find(c=>c.identityColumn!==best.identityColumn&&c.accepted&&c.score>=best.score*.8)
  if(competing&&!best.headerAgreement)return {...best,accepted:false,decisive:false}
  return best
}

export async function recognizeArchiveOrientation(
  recognize: (turn: Turn) => Promise<ArchiveOcrWorkerPayload>,
  forcedTurn?: Turn,
  signal?: AbortSignal
) {
  const turns: readonly Turn[] = forcedTurn === undefined ? [0,1,2,3] : [forcedTurn]
  let best: ArchiveOcrWorkerPayload | undefined
  let bestScore=-1
  let lastError=''
  const accepted:Array<{page:ArchiveOcrWorkerPayload;score:number;decisive:boolean}>=[]
  for(const turn of turns){
    if(signal?.aborted)throw new Error('离线 OCR 识别已取消')
    try{
      let page=await recognize(turn)
      if(signal?.aborted)throw new Error('离线 OCR 识别已取消')
      if(page.turn!==turn)throw new Error('识别引擎返回的方向与指定方向不一致')
      const evidence=archiveOrientationEvidence(page)
      // A trustworthy orientation is not evidence that the salary columns are verified.
      if((page.templateVerified===true&&!evidence.headerAgreement)||(page.templateVerified!==true&&page.warnings.some(w=>w.includes('未知版式'))))page={...page,templateVerified:false,mergedNameLinks:[]}
      if(evidence.score>bestScore){best=page;bestScore=evidence.score}
      if(!evidence.accepted)continue
      if(forcedTurn!==undefined)return {accepted:true as const,page}
      // Strong independent evidence may stop the costly OCR search only if no other
      // acceptable direction has already been observed; weaker candidates require comparison.
      if(evidence.decisive&&accepted.length===0)return {accepted:true as const,page}
      accepted.push({page,score:evidence.score,decisive:evidence.decisive})
    }catch(error){
      if(signal?.aborted)throw new Error('离线 OCR 识别已取消')
      lastError=error instanceof Error?error.message:String(error)
    }
  }
  accepted.sort((a,b)=>b.score-a.score)
  if(accepted.length){
    if(accepted.length===1||accepted[1].score<accepted[0].score*.8)return {accepted:true as const,page:accepted[0].page}
    return {accepted:false as const,page:accepted[0].page,message:'多个方向存在相近的可靠行证据，待人工确认原件方向'}
  }
  const prefix=forcedTurn===undefined?'四个方向均未可靠识别':'指定方向未可靠识别'
  return {accepted:false as const,page:best,message:prefix+'，待人工核验'+(best||!lastError?'':'：'+lastError)}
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
/** A retry may borrow *only* the verified column semantics of an adjacent printed page of the same document.
 * Never borrow personnel, values, dates or merged-cell links. Preserve the ordinary orientation gate. */
export function reuseAdjacentVerifiedHeadings(page: ArchiveOcrWorkerPayload, adjacent: NonNullable<ReturnType<typeof getArchivePageDetail>['layoutMeta']>): ArchiveOcrWorkerPayload {
  if(page.templateVerified===true||adjacent.templateVerified!==true)return page
  const a=adjacent.document,b=page.document
  if(!a?.title||!b?.title||a.title.replace(/\s/g,'')!==b.title.replace(/\s/g,'')||
    !a.changeType||a.changeType!==b.changeType||!a.pageTotal||a.pageTotal!==b.pageTotal||
    !a.pageNumber||!b.pageNumber||Math.abs(a.pageNumber-b.pageNumber)!==1||
    !(a.approvalDate&&a.approvalDate===b.approvalDate||!a.approvalDate&&!b.approvalDate&&a.explicitYear&&a.explicitYear===b.explicitYear))return page
  const h=adjacent.headings,n=h.length
  if(n<8||page.xs.length!==n+1||adjacent.xs.length!==n+1||page.rows.some(r=>r.length!==n)||h.some(x=>/^列\d+$/.test(x)))return page
  const rel=(xs:number[],i:number)=>(xs[i]-xs[0])/(xs.at(-1)!-xs[0])
  if(page.xs.at(-1)!<=page.xs[0]||adjacent.xs.at(-1)!<=adjacent.xs[0]||page.xs.some((_,i)=>Math.abs(rel(page.xs,i)-rel(adjacent.xs,i))>.018))return page
  // Actual recognized leaf headings must agree. Ignore generic unknown placeholders, never contradictory text.
  const canon=(x:string)=>x.replace(/\s/g,'').replace(/岗位等级/g,'岗位')
  if(page.headings.length===n&&page.headings.some((x,i)=>x&&!/^列\d+$/.test(x)&&canon(x)!==canon(h[i])&&!canon(h[i]).endsWith(canon(x))))return page
  const name=h.findIndex(x=>x==='姓名'), post=h.map((x,i)=>/^(?:变动[前后])?岗位(?:等级)?$/.test(x)?i:-1).filter(i=>i>=0)
  const amounts=h.map((x,i)=>/岗位工资|薪级工资|见习工资|小计|月增资/.test(x)?i:-1).filter(i=>i>=0)
  if(name<0||amounts.length<3)return page
  const valid=page.rows.filter(r=>/^[\p{Script=Han}·]{2,12}$/u.test(cleanArchiveName(r[name]??''))&&
    !/姓名|合计|小计|总计/.test(r[name])&&amounts.filter(i=>/^\d{2,6}(?:\.\d{1,2})?$/.test(r[i].trim())).length>=3&&
    (!post.length||post.some(i=>/专技|专业技术|管理|工勤|见习|试用|职员/.test(r[i]))))
  if(valid.length<2||valid.length*2<page.rows.length)return page
  return {...page,headings:[...h],templateVerified:true,warnings:page.warnings.map(w=>w.includes('未知版式')?w+'（已用同文档相邻印刷页、网格和本页内容复核表头）':w),mergedNameLinks:[]}
}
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

  let attempts = 0
  let review: { turn: Turn; rows: string[][] } | undefined
  try {
    const current=getArchivePageDetail(db,input.unitId,input.pageId)
    const manualDecisions=db.prepare("SELECT payload_json FROM archive_jobs WHERE unit_id=? AND target_ref=? ORDER BY rowid DESC LIMIT 1").get(input.unitId,'row-decisions:'+input.pageId) as {payload_json:string}|undefined
    if(manualDecisions&&Object.entries(JSON.parse(manualDecisions.payload_json).decisions??{}).some(([id,value])=>{
      const v=value as {manualTeacherKey?:string;localOnly?:boolean;dismissedSuspectedVoid?:boolean}
      return current.rows.some(r=>r.runId===current.runs.at(-1)?.runId&&r.rowId===id)&&(v.manualTeacherKey||v.localOnly||v.dismissedSuspectedVoid)
    }))throw new Error('本页已有人工确认决定，保留已确认结果；请在明细中修改')
    const neighborIds=db.prepare('SELECT page_id FROM archive_pages WHERE unit_id=? AND batch_id=? AND page_no IN (?,?)').all(input.unitId,current.page.batchId,current.page.pageNo-1,current.page.pageNo+1) as {page_id:string}[]
    const neighbors=neighborIds.map(r=>getArchivePageDetail(db,input.unitId,r.page_id).layoutMeta).filter((m):m is NonNullable<typeof m>=>m?.templateVerified===true)
    const result = await recognizeArchiveOrientation(
      async (turn) => {
        attempts++
        let page=await invokeArchiveOcrWorker(original.bytes, {
          jobId, runtime, forcedTurn: turn, timeoutMs: input.timeoutMs, signal: controller.signal
        })
        for(const neighbor of neighbors)page=reuseAdjacentVerifiedHeadings(page,neighbor)
        return page
      },
      input.forcedTurn,
      controller.signal
    )
    if (controller.signal.aborted) throw new Error('离线 OCR 识别已取消')
    if (!result.accepted) {
      // 失败候选只留在任务记录，不生成正式行，不触发人员匹配及发布。
      review = { turn: result.page?.turn ?? input.forcedTurn ?? 0, rows: result.page?.rows ?? [] }
      throw new Error(result.message)
    }
    const payload = result.page
    const strictUnitName=getArchiveUnitStandardName(db,input.unitId,payload.document?.unitName)
    const classified = classifyOcrRows(payload)
    const suspectedVoidIndices = payload.suspectedVoidIndices ?? detectSuspectedVoidRowIndices(original.bytes, {
      turn: payload.turn,
      angle: payload.angle,
      width: payload.width,
      height: payload.height,
      xs: payload.xs,
      bands: payload.bands,
      warnings: payload.warnings
    })
    const previous=getArchivePageDetail(db,input.unitId,input.pageId)
    if(previous.rows.some(r=>r.runId===previous.runs.at(-1)?.runId&&r.latestRevision&&!/^OCR(?:标准双向|双重算式)核验/.test(r.latestRevision.reviewer)&&JSON.stringify(r.latestRevision.reviewedCells)!==JSON.stringify(r.rawCells)))
      throw new Error('本页已有人工复核，保留已确认结果；请在明细中修正，避免重新识别覆盖人工决策')
    const run = db.transaction(() => {
      const recorded = recordArchiveOcrRun(db, {
        unitId: input.unitId,
        pageId: input.pageId,
        engine: payload.engine.slice(0, 16),
        template: classified.template,
        rotation: payload.turn,
        rows: classified.rows,
        actor
      })

      if(payload.templateVerified===true){
        for(const [rowIndex,row] of classified.rows.entries()){
          if(row.kind==='unknown'||suspectedVoidIndices.includes(rowIndex))continue
          if(/合计|小计|总计|姓名/.test(row.cells.slice(0,3).join('')))continue
          const strict=calibrateArchiveSalaryRow(row.cells,payload.headings,{templateVerified:true,changeType:payload.document?.changeType,title:payload.document?.title,unitName:strictUnitName})
          const correction=strict.corrections?.[0]
          if(correction){
            const corrected=[...row.cells];corrected[correction.index]=correction.value
            const validated=calibrateArchiveSalaryRow(corrected,payload.headings,{templateVerified:true,changeType:payload.document?.changeType,title:payload.document?.title,unitName:strictUnitName})
            if(validated.issues.length<strict.issues.length&&!checkArchiveArithmetic(corrected,payload.headings).conflict){
              saveArchiveReviewRevision(db,input.unitId,{pageId:input.pageId,rowId:recorded.rowIds[rowIndex],runId:recorded.runId,reviewedCells:corrected},'OCR标准双向核验：'+correction.basis)
            }
          }else if(!strict.issues.some(i=>i.kind==='standard_mismatch'||i.kind==='required_missing')){
            const result=checkArchiveArithmetic(row.cells,payload.headings)
            if(!result.correction)continue
            const corrected=[...row.cells];corrected[result.correction.index]=result.correction.value
            if(calibrateArchiveSalaryRow(corrected,payload.headings,{templateVerified:true,changeType:payload.document?.changeType,title:payload.document?.title,unitName:strictUnitName}).issues.length<=strict.issues.length)
              saveArchiveReviewRevision(db,input.unitId,{pageId:input.pageId,rowId:recorded.rowIds[rowIndex],runId:recorded.runId,reviewedCells:corrected},'OCR双重算式核验')
          }
        }
      }
      db.prepare(
        `UPDATE archive_jobs
         SET status = 'succeeded', attempts = ?, payload_json = ?, error_message = NULL, updated_at = CURRENT_TIMESTAMP
         WHERE unit_id = ? AND job_id = ?`
      ).run(
        attempts,
        JSON.stringify({
          runId: recorded.runId,
          template: classified.template,
          turn: payload.turn,
          angle: payload.angle,
          width: payload.width,
          height: payload.height,
          xs: payload.xs,
          bands: payload.bands,
          headings: payload.headings,
          warnings: payload.warnings,
          suspectedVoidIndices,
          document:payload.document,templateVerified:payload.templateVerified,mergedNameLinks:payload.mergedNameLinks
        }),
        input.unitId,
        jobId
      )

      return recorded
    })()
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
    const cancelled = controller.signal.aborted
    db.prepare(
      `UPDATE archive_jobs
       SET status = ?, error_message = ?, attempts = ?, updated_at = CURRENT_TIMESTAMP,
           payload_json = json_patch(payload_json, ?)
       WHERE unit_id = ? AND job_id = ?`
    ).run(cancelled ? 'cancelled' : 'failed', message, attempts, JSON.stringify({ orientationReview: review }), input.unitId, jobId)
    throw error
  } finally {
    activeOcrJobs.delete(jobId)
  }
}
