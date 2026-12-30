import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { cpus, totalmem } from 'node:os'

const MAX_FRAME = 2 * 1024 * 1024
const IDLE_MS = 10 * 60_000
const EXTRA_SLOT_IDLE_MS = 2 * 60_000
const MAX_QUEUE = 4
const GiB = 1024 * 1024 * 1024

export function resolveArchiveOcrPoolSize(): number {
  const raw = String(process.env.PAYROLL_ARCHIVE_OCR_WORKERS ?? '').trim()
  if (/^\d+$/.test(raw)) {
    const val = Number(raw)
    if (val >= 1 && val <= 4) return val
  }
  const coreCount = Math.max(1, cpus().length)
  const memBytes = totalmem()
  if (memBytes < 8 * GiB || coreCount < 4) return 1
  if (coreCount >= 8 && memBytes >= 12 * GiB) return 3
  return 2
}

export function resolveArchiveOcrWorkerThreads(poolSize: number): number {
  const raw = String(process.env.PAYROLL_ARCHIVE_OCR_THREADS ?? '').trim()
  if (/^\d+$/.test(raw)) {
    const val = Number(raw)
    if (val >= 1 && val <= 8) return val
  }
  const coreCount = Math.max(2, cpus().length)
  const budget = poolSize <= 1 ? Math.min(4, Math.max(2, Math.floor(coreCount / 2))) : Math.min(6, coreCount)
  return Math.max(2, Math.floor(budget / Math.max(1, poolSize)))
}

type Request<T> = {
  job: string
  requestId: string
  bytes: Buffer
  turn?: 0 | 1 | 2 | 3
  skipNoGridFallback?: boolean
  fastOrientationProbe?: boolean
  perspectiveFallback?: boolean
  timeoutMs: number
  signal?: AbortSignal
  validate: (value: unknown) => T
  resolve: (value: T) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
  cancel: () => void
  sent: boolean
}

/**
 * One serial process, at most 4 queued requests, one framed response per job.
 * Cancellation of a queued job never kills another job; an active failure discards
 * the whole process so a late response can never become the next job's output.
 */
export class ArchiveOcrPersistentWorker<T> {
  private child: ChildProcessWithoutNullStreams | null = null
  private ready = false
  private buffer = Buffer.alloc(0)
  private active: Request<T> | null = null
  private queue: Request<T>[] = []
  private idleTimer: ReturnType<typeof setTimeout> | undefined
  private closed = false
  private readonly idleMs: number
  private readonly env?: NodeJS.ProcessEnv

  constructor(
    private command: string,
    private args: string[],
    private engine: string,
    options?: { idleMs?: number; env?: NodeJS.ProcessEnv }
  ) {
    this.idleMs = options?.idleMs ?? IDLE_MS
    this.env = options?.env
  }

  get inFlightCount(): number {
    return (this.active ? 1 : 0) + this.queue.length
  }

  invoke(input: {
    job: string; bytes: Buffer; turn?: 0 | 1 | 2 | 3; skipNoGridFallback?: boolean; fastOrientationProbe?: boolean; perspectiveFallback?: boolean; timeoutMs: number;
    signal?: AbortSignal; validate: (value: unknown) => T
  }): Promise<T> {
    if (this.closed) return Promise.reject(new Error('离线 OCR 常驻进程已关闭'))
    if (input.signal?.aborted) return Promise.reject(new Error('离线 OCR 识别已取消'))
    if (this.queue.length >= MAX_QUEUE) return Promise.reject(new Error('离线 OCR 队列已满，请稍后重试'))
    return new Promise<T>((resolve, reject) => {
      const request: Request<T> = {
        ...input, requestId: randomUUID(), resolve, reject, sent: false,
        timer: setTimeout(() => this.cancel(request, '离线 OCR 识别超时，已中止本次任务'), input.timeoutMs),
        cancel: () => this.cancel(request, '离线 OCR 识别已取消')
      }
      input.signal?.addEventListener('abort', request.cancel, { once: true })
      this.queue.push(request)
      this.pump()
    })
  }

  private cleanup(request: Request<T>) {
    clearTimeout(request.timer)
    request.signal?.removeEventListener('abort', request.cancel)
  }

  private cancel(request: Request<T>, reason: string) {
    if (this.active === request) {
      this.failChild(reason)
      return
    }
    const index = this.queue.indexOf(request)
    if (index >= 0) {
      this.queue.splice(index, 1)
      this.cleanup(request)
      request.reject(new Error(reason))
    }
  }

  private pump() {
    if (this.closed || this.active) return
    clearTimeout(this.idleTimer)
    const next = this.queue.shift()
    if (!next) {
      if (this.child) {
        this.idleTimer = setTimeout(() => this.dropChild(), this.idleMs)
        this.idleTimer.unref()
      }
      return
    }
    this.active = next
    if (!this.child) {
      try { this.startChild() }
      catch { this.failChild('离线 OCR 常驻引擎启动失败') }
    } else if (this.ready) this.sendActive()
  }

  private startChild() {
    const child = spawn(this.command, this.args, {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      ...(this.env ? { env: this.env } : {})
    })
    this.child = child
    this.buffer = Buffer.alloc(0)
    this.ready = false
    // Never retain stderr; native OCR libraries may produce verbose output.
    child.stderr.resume()
    const failed = () => { if (this.child === child) this.failChild('离线 OCR 常驻引擎异常退出或传输失败') }
    child.on('error', failed)
    child.on('close', failed)
    child.stdin.on('error', failed)
    child.stdout.on('error', failed)
    child.stdout.on('data', (chunk: Buffer) => {
      if (this.child !== child) return
      this.buffer = Buffer.concat([this.buffer, chunk])
      let newline = this.buffer.indexOf(10)
      while (newline >= 0) {
        if (newline > MAX_FRAME) { this.failChild('离线 OCR 输出超过大小上限（2 MiB）'); return }
        const line = this.buffer.subarray(0, newline)
        this.buffer = this.buffer.subarray(newline + 1)
        if (!this.onFrame(line)) return
        if (this.child !== child) return
        newline = this.buffer.indexOf(10)
      }
      if (this.buffer.length > MAX_FRAME) this.failChild('离线 OCR 输出超过大小上限（2 MiB）')
    })
  }

  private onFrame(line: Buffer): boolean {
    let value: unknown
    try { value = JSON.parse(line.toString('utf8')) }
    catch { this.failChild('离线 OCR 常驻进程返回无效 JSON'); return false }
    if (!this.ready) {
      const frame = value as { v?: unknown; mode?: unknown; engine?: unknown } | null
      if (!frame || frame.v !== 1 || frame.mode !== 'persistent' || frame.engine !== this.engine) {
        this.failChild('离线 OCR 常驻协议或引擎校验失败'); return false
      }
      this.ready = true
      this.sendActive()
      return true
    }
    const request = this.active
    if (!request || !request.sent) {
      this.failChild('离线 OCR 常驻进程返回未请求的结果'); return false
    }
    try {
      if (!value || typeof value !== 'object' || (value as { requestId?: unknown }).requestId !== request.requestId) {
        throw new Error('离线 OCR 常驻请求标识不匹配')
      }
      const { requestId: _requestId, ...payload } = value as Record<string, unknown>
      const validated = request.validate(payload)
      this.cleanup(request)
      this.active = null
      request.resolve(validated)
      // Do not dispatch another job while any unexpected frames from the old
      // job are still buffered; the event handler must finish checking them.
      setImmediate(() => this.pump())
      return true
    } catch (error) {
      this.failChild(error instanceof Error ? error.message : '离线 OCR 返回结果校验失败')
      return false
    }
  }

  private sendActive() {
    const request = this.active
    if (!request || !this.child || request.sent) return
    request.sent = true
    try {
      const payload: Record<string, unknown> = {
        job: request.job,
        requestId: request.requestId,
        turn: request.turn ?? null,
        image: request.bytes.toString('base64')
      }
      if (request.skipNoGridFallback) payload.skipNoGridFallback = true
      if (request.fastOrientationProbe) payload.fastOrientationProbe = true
      if (request.perspectiveFallback) payload.perspectiveFallback = true
      const message = JSON.stringify(payload) + '\n'
      this.child.stdin.write(message)
    } catch { this.failChild('离线 OCR 输入传输中断') }
  }

  private dropChild() {
    clearTimeout(this.idleTimer)
    const child = this.child
    this.child = null
    this.ready = false
    this.buffer = Buffer.alloc(0)
    if (child) {
      try { child.stdin.end(); child.kill() } catch { /* process already gone */ }
    }
  }

  private failChild(reason: string) {
    this.dropChild()
    const request = this.active
    this.active = null
    if (request) {
      this.cleanup(request)
      request.reject(new Error(reason))
    }
    this.pump()
  }

  close() {
    this.closed = true
    this.dropChild()
    const requests = this.active ? [this.active, ...this.queue] : [...this.queue]
    this.active = null
    this.queue = []
    for (const request of requests) {
      this.cleanup(request)
      request.reject(new Error('离线 OCR 常驻进程已关闭'))
    }
  }
}

/**
 * Bounded pool of independent serial persistent workers.
 * Only slot 0 stays warm for 10 min; extra slots spawn lazily under concurrency
 * and recycle after 2 min idle. A failure or cancellation on one slot never
 * disturbs jobs running on other slots.
 */
export class ArchiveOcrPersistentWorkerPool<T> {
  private slots: ArchiveOcrPersistentWorker<T>[] = []
  private closed = false
  private readonly poolSize: number
  private readonly workerThreads: number

  constructor(
    private command: string,
    private args: string[],
    private engine: string,
    options?: { poolSize?: number; workerThreads?: number }
  ) {
    this.poolSize = Math.max(1, Math.min(4, options?.poolSize ?? resolveArchiveOcrPoolSize()))
    this.workerThreads = options?.workerThreads ?? resolveArchiveOcrWorkerThreads(this.poolSize)
  }

  get maxConcurrency(): number {
    return this.poolSize
  }

  get activeSlotCount(): number {
    return this.slots.length
  }

  invoke(input: {
    job: string
    bytes: Buffer
    turn?: 0 | 1 | 2 | 3
    skipNoGridFallback?: boolean
    fastOrientationProbe?: boolean
    perspectiveFallback?: boolean
    timeoutMs: number
    signal?: AbortSignal
    validate: (value: unknown) => T
  }): Promise<T> {
    if (this.closed) return Promise.reject(new Error('离线 OCR 常驻进程池已关闭'))
    if (input.signal?.aborted) return Promise.reject(new Error('离线 OCR 识别已取消'))
    const totalPending = this.slots.reduce((sum, s) => sum + s.inFlightCount, 0)
    if (totalPending >= this.poolSize * MAX_QUEUE) {
      return Promise.reject(new Error('离线 OCR 队列已满，请稍后重试'))
    }

    let target = this.slots.find((s) => s.inFlightCount === 0)
    if (!target && this.slots.length < this.poolSize) {
      const slotIndex = this.slots.length
      target = new ArchiveOcrPersistentWorker<T>(this.command, this.args, this.engine, {
        idleMs: slotIndex === 0 ? IDLE_MS : EXTRA_SLOT_IDLE_MS,
        env: {
          ...process.env,
          PAYROLL_ARCHIVE_OCR_THREADS: String(this.workerThreads)
        }
      })
      this.slots.push(target)
    }
    if (!target) {
      target = this.slots.reduce((best, cur) => (cur.inFlightCount < best.inFlightCount ? cur : best))
    }
    return target.invoke(input)
  }

  close() {
    this.closed = true
    for (const slot of this.slots) slot.close()
    this.slots = []
  }
}
