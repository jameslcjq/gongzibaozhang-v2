import { constants } from 'node:fs'
import { readFileSync, existsSync } from 'node:fs'
import { copyFile, link, open, unlink } from 'node:fs/promises'
import { Worker } from 'node:worker_threads'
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
let active = 0
const queue: Array<() => void> = []

async function encodeWorkbook(sheets: WorkbookSheetSpec[]): Promise<Uint8Array> {
  if (active >= LIMIT && queue.length >= 8) throw new Error('工作簿导出队列已满，请稍后重试')
  if (active >= LIMIT) await new Promise<void>(resolve => queue.push(resolve))
  else active += 1
  try {
    const script = join(root, 'workers/write-workbook.cjs')
    if (!existsSync(script)) throw new Error('缺少工作簿生成组件')
    return await new Promise((resolve, reject) => {
      const worker = new Worker(readFileSync(script, 'utf8'), {
        eval: true,
        resourceLimits: { maxOldGenerationSizeMb: 512 },
        workerData: { sheets, requireFrom: join(root, 'package.json') }
      })
      let settled = false
      const finish = (error?: Error, bytes?: Uint8Array) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        void worker.terminate()
        if (error) reject(error)
        else if (bytes instanceof Uint8Array && bytes.byteLength > 0) resolve(bytes)
        else reject(new Error('工作簿生成结果无效'))
      }
      const timer = setTimeout(() => finish(new Error('工作簿后台生成超时')), TIMEOUT_MS)
      worker.once('message', result => finish(result?.ok ? undefined : new Error(result?.error ?? '工作簿生成失败'), result?.bytes))
      worker.once('error', error => finish(error instanceof Error ? error : new Error(String(error))))
      worker.once('exit', code => { if (!settled) finish(new Error('工作簿生成组件异常退出：' + code)) })
    })
  } finally {
    const next = queue.shift()
    if (next) next()
    else active -= 1
  }
}

/**
 * Build workbook off the Electron main thread, then publish the complete file
 * exclusively. Hard-linking from a same-directory temporary file is atomic on
 * NTFS; older/remote filesystems fall back to exclusive copy, never overwrite.
 */
export async function writeExternalWorkbook(
  destination: string | (() => string),
  sheets: WorkbookSheetSpec[]
): Promise<string> {
  if (typeof destination === 'string') assertDevelopmentFilePath(destination)
  const bytes = await encodeWorkbook(sheets)
  const choose = typeof destination === 'function' ? destination : () => destination
  const firstPath = choose()
  assertDevelopmentFilePath(firstPath)
  const temp = join(dirname(firstPath), '.' + basename(firstPath) + '.' + randomUUID() + '.tmp')
  assertDevelopmentFilePath(temp)
  let tempCreated = false
  try {
    const handle = await open(temp, 'wx')
    tempCreated = true
    try { await handle.writeFile(bytes) } finally { await handle.close() }
    let lastPath = ''
    for (let attempt = 0; attempt < 128; attempt++) {
      const filePath = attempt === 0 ? firstPath : choose()
      assertDevelopmentFilePath(filePath)
      if (dirname(filePath) !== dirname(temp) || filePath === lastPath) throw new Error('工作簿输出路径冲突，请重新导出')
      lastPath = filePath
      try {
        try {
          await link(temp, filePath)
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code
          if (!['EPERM', 'EXDEV', 'ENOTSUP', 'EOPNOTSUPP', 'EINVAL'].includes(code ?? '')) throw error
          await copyFile(temp, filePath, constants.COPYFILE_EXCL)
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
