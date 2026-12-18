import { assertDevelopmentFilePath } from '../config/developmentIsolation'
import { Worker } from 'node:worker_threads'
import { readFileSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import type * as XLSX from 'xlsx'
import { assertExternalFileForRead, assertExternalBufferSize, EXTERNAL_FILE_LIMITS } from '../security/externalFileGuard'

const require = createRequire(import.meta.url)
const root = resolve(require.resolve('xlsx'), '../../..')
let active = 0
const queue: Array<() => void> = []
async function parseInWorker(input: { filePath?: string; buffer?: Buffer; exceljs?: boolean }, options: XLSX.ParsingOptions = {}): Promise<any> {
  if (active >= 2) await new Promise<void>(resolve => queue.push(resolve))
  else active++
  try {
    const script = join(root, 'workers/workbook.cjs')
    if (!existsSync(script)) throw new Error('缺少工作簿解析组件')
    return await new Promise((resolve, reject) => {
      const worker = new Worker(readFileSync(script, 'utf8'), { eval: true, resourceLimits: { maxOldGenerationSizeMb: 512 }, workerData: { ...input, options, requireFrom: join(root, 'package.json'), limits: EXTERNAL_FILE_LIMITS } })
      let settled = false
      const finish = (error?: Error, value?: unknown) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        void worker.terminate()
        if (error) reject(error); else resolve(value)
      }
      const timer = setTimeout(() => finish(new Error('工作簿解析超时，已终止后台任务')), EXTERNAL_FILE_LIMITS.readTimeoutMs)
      worker.once('message', result => finish(result.ok ? undefined : new Error(result.error), result.value))
      worker.once('error', error => finish(error instanceof Error ? error : new Error(String(error))))
      worker.once('exit', code => { if (!settled) finish(new Error('工作簿解析任务异常退出：' + code)) })
    })
  } finally { const next = queue.shift(); if (next) next(); else active-- }
}

export function readExternalWorkbook(filePath: string, options: XLSX.ParsingOptions = {}): Promise<XLSX.WorkBook> {
  assertDevelopmentFilePath(filePath)
  assertExternalFileForRead(filePath, 'Excel 文件')
  return parseInWorker({ filePath }, options)
}

export function readWorkbookBuffer(buffer: Buffer | Uint8Array | string, options: XLSX.ParsingOptions = {}): Promise<XLSX.WorkBook> {
  const bytes = typeof buffer === 'string' ? Buffer.from(buffer, options.type === 'base64' ? 'base64' : 'utf8') : Buffer.from(buffer)
  assertExternalBufferSize(bytes, 'Excel 文件')
  return parseInWorker({ buffer: bytes }, options)
}

export async function loadExcelJsWorkbook(filePath: string, book: import('exceljs').Workbook): Promise<void> {
  assertDevelopmentFilePath(filePath)
  assertExternalFileForRead(filePath, 'Excel 文件')
  book.model = await parseInWorker({ filePath, exceljs: true })
}
