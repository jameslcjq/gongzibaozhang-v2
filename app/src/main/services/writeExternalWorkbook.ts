import { readFileSync, existsSync } from 'node:fs'
import { link, open, unlink } from 'node:fs/promises'
import { Worker } from 'node:worker_threads'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createRequire } from 'node:module'
import { randomUUID } from 'node:crypto'
import { basename, dirname, join, resolve } from 'node:path'
import { assertDevelopmentFilePath } from '../config/developmentIsolation'

export type WorkbookSheetSpec = {
  name: string
  rows: unknown[][]
  merges?: string[]
  columnWidths?: Array<number | undefined>
}

const require = createRequire(import.meta.url)
const root = resolve(require.resolve('xlsx'), '../../..')
const LIMIT = 2
const TIMEOUT_MS = 120_000
type Task = {
  id: string
  sheets: WorkbookSheetSpec[]
  signal?: AbortSignal
  cancel: () => void
  resolve: (result: Uint8Array) => void
  reject: (error: Error) => void
}
type Slot = { worker: Worker; task?: Task; timer?: ReturnType<typeof setTimeout> }
const slots = new Set<Slot>()
const queue: Task[] = []

function retire(slot: Slot, error: Error) {
  if (!slots.delete(slot)) return
  clearTimeout(slot.timer)
  if (slot.task) {
    slot.task.signal?.removeEventListener('abort', slot.task.cancel)
    slot.task.reject(error)
    slot.task = undefined
  }
  void slot.worker.terminate()
  dispatch()
}

function startWorker(): Slot {
  const script = join(root, 'workers/write-workbook.cjs')
  if (!existsSync(script)) throw new Error('缺少工作簿生成组件')
  const worker = new Worker(readFileSync(script, 'utf8'), {
    eval: true, resourceLimits: { maxOldGenerationSizeMb: 512 },
    workerData: { requireFrom: join(root, 'package.json') }
  })
  const slot: Slot = { worker }
  slots.add(slot)
  worker.on('message', result => {
    const task = slot.task
    if (!task || result?.id !== task.id || !result.ok ||
        !(result.bytes instanceof Uint8Array) || !result.bytes.byteLength) {
      retire(slot, new Error(result?.error ?? '工作簿生成结果无效'))
      return
    }
    clearTimeout(slot.timer)
    task.signal?.removeEventListener('abort', task.cancel)
    slot.task = undefined
    task.resolve(result.bytes)
    worker.unref()
    slot.timer = setTimeout(() => retire(slot, new Error('工作簿生成组件空闲')), 30_000)
    slot.timer.unref()
    dispatch()
  })
  worker.on('error', error => retire(slot, error instanceof Error ? error : new Error(String(error))))
  worker.on('exit', () => retire(slot, new Error('工作簿生成组件异常退出')))
  return slot
}

function dispatch() {
  while (queue.length) {
    let slot = Array.from(slots).find(item => !item.task)
    if (!slot && slots.size >= LIMIT) return
    const task = queue.shift()!
    try {
      slot ??= startWorker()
      clearTimeout(slot.timer)
      slot.task = task
      slot.worker.ref()
      const active = slot
      slot.timer = setTimeout(() => retire(active, new Error('工作簿后台生成超时')), TIMEOUT_MS)
      slot.worker.postMessage({ id: task.id, sheets: task.sheets })
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error))
      if (slot) retire(slot, failure)
      else {
        task.signal?.removeEventListener('abort', task.cancel)
        task.reject(failure)
      }
    }
  }
}

export function closeWorkbookWorkers() {
  for (const item of [...queue]) item.cancel()
  for (const slot of [...slots]) retire(slot, new Error('已取消工作簿导出'))
}

async function encodeWorkbook(sheets: WorkbookSheetSpec[], signal?: AbortSignal): Promise<Uint8Array> {
  signal?.throwIfAborted()
  if (queue.length >= 8) throw new Error('工作簿导出队列已满，请稍后重试')
  return new Promise((resolve, reject) => {
    const task: Task = { id: randomUUID(), sheets, signal, resolve, reject, cancel() {
      const error = new Error('已取消工作簿导出')
      const slot = Array.from(slots).find(item => item.task === task)
      if (slot) return retire(slot, error)
      const index = queue.indexOf(task)
      if (index >= 0) {
        queue.splice(index, 1)
        signal?.removeEventListener('abort', task.cancel)
        reject(error)
      }
    } }
    signal?.addEventListener('abort', task.cancel, { once: true })
    queue.push(task)
    dispatch()
  })
}

// Windows File.Move uses a same-directory move without REPLACE_EXISTING.
// Keep names out of the script and never retry by overwriting a destination.
async function moveExclusiveWindows(temp: string, destination: string): Promise<void> {
  const exe = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const script = `
    try { [IO.File]::Move($env:PAYROLL_EXPORT_FROM, $env:PAYROLL_EXPORT_TO) }
    catch {
      if ([IO.File]::Exists($env:PAYROLL_EXPORT_TO)) { exit 17 }
      exit 1
    }`
  try {
    await promisify(execFile)(exe, ['-NoProfile', '-NonInteractive', '-Command', script], {
      windowsHide: true,
      env: { ...process.env, PAYROLL_EXPORT_FROM: temp, PAYROLL_EXPORT_TO: destination }
    })
  } catch (error) {
    if ((error as {code?: unknown}).code === 17) {
      throw Object.assign(new Error('工作簿输出路径已存在'), { code: 'EEXIST' })
    }
    throw new Error('当前目录无法安全发布工作簿，请检查目录权限和磁盘空间')
  }
}

/** Encode off-thread and publish the complete workbook without replacing any existing file. */
export async function writeExternalWorkbook(
  destination: string | (() => string),
  sheets: WorkbookSheetSpec[],
  signal?: AbortSignal
): Promise<string> {
  if (typeof destination === 'string') assertDevelopmentFilePath(destination)
  const bytes = await encodeWorkbook(sheets, signal)
  signal?.throwIfAborted()
  const choose = typeof destination === 'function' ? destination : () => destination
  const firstPath = choose()
  assertDevelopmentFilePath(firstPath)
  const temp = join(dirname(firstPath), '.' + basename(firstPath) + '.' + randomUUID() + '.tmp')
  assertDevelopmentFilePath(temp)
  let tempCreated = false
  try {
    const handle = await open(temp, 'wx')
    tempCreated = true
    try {
      await handle.writeFile(bytes, { signal })
      await handle.sync()
      if ((await handle.stat()).size !== bytes.byteLength) throw new Error('工作簿写入不完整')
    } finally { await handle.close() }
    let lastPath = ''
    for (let attempt = 0; attempt < 128; attempt++) {
      const filePath = attempt === 0 ? firstPath : choose()
      assertDevelopmentFilePath(filePath)
      if (dirname(filePath) !== dirname(temp) || filePath === lastPath) throw new Error('工作簿输出路径冲突，请重新导出')
      lastPath = filePath
      try {
        try {
          signal?.throwIfAborted()
          await link(temp, filePath)
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code
          if (process.platform !== 'win32' ||
              !['EPERM', 'EXDEV', 'ENOTSUP', 'EOPNOTSUPP', 'EINVAL', 'ENOSYS', 'UNKNOWN'].includes(code ?? '')) throw error
          signal?.throwIfAborted()
          await moveExclusiveWindows(temp, filePath)
          tempCreated = false
        }
        return filePath
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || typeof destination !== 'function') throw error
      }
    }
    throw new Error('工作簿输出文件重名过多，请重新导出')
  } finally {
    // Only the random temporary file from this operation may be removed.
    if (tempCreated) await unlink(temp).catch(error => {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.error('[excel-export] 临时文件清理失败', error)
    })
  }
}
