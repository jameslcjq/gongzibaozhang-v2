import { Worker } from 'node:worker_threads'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { readFile } from 'node:fs/promises'
import type { LocalSyncIdentity } from '../../../shared/sync/protocol'
import type { SyncInitialOffer } from '../../../shared/sync/runtime'
import type { SyncPackageReadResult } from './syncPackageFile'

type Input =
  | { mode: 'initial'; bytes: Buffer }
  | { mode: 'incremental' | 'baseline'; bytes: Buffer; key: Buffer; identity: LocalSyncIdentity }
type Result =
  | { kind: 'initial'; value: { offer: SyncInitialOffer; baselinePackage: Uint8Array } }
  | { kind: 'skip-initial' }
  | { kind: 'incremental'; value: SyncPackageReadResult }

const require = createRequire(import.meta.url)
const root = resolve(require.resolve('xlsx'), '../../..')
// Only one parse at a time. The existing business operation gate serializes
// engine operations; this guard prevents accidental concurrent large allocations.
let active = false

async function parse(input: Input): Promise<Result> {
  if (active) throw new Error('同步数据包后台解析正在执行，请稍后重试')
  active = true
  try {
    const source = await readFile(join(root, 'workers/sync-package-reader.cjs'), 'utf8')
    return await new Promise<Result>((resolve, reject) => {
      const worker = new Worker(source, { eval: true, workerData: input })
      let settled = false
      const finish = (error?: Error, value?: Result) => {
        if (settled) return
        settled = true
        void worker.terminate()
        if (error) reject(error)
        else if (value) resolve(value)
        else reject(new Error('同步数据包解析结果无效'))
      }
      worker.once('message', result => finish(
        result?.ok === true ? undefined : new Error(result?.error ?? '同步数据包后台解析失败'),
        result?.value
      ))
      worker.once('error', error => finish(error instanceof Error ? error : new Error(String(error))))
      worker.once('exit', code => finish(new Error('同步数据包解析组件异常退出：' + code)))
    })
  } finally {
    active = false
  }
}

export async function readInitialPackageInWorker(bytes: Buffer) {
  const result = await parse({ mode: 'initial', bytes })
  if (result.kind !== 'initial') throw new Error('首次同步数据包解析结果无效')
  const baseline = result.value.baselinePackage
  return { offer: result.value.offer, baselinePackage: Buffer.from(baseline.buffer, baseline.byteOffset, baseline.byteLength) }
}

// The engine historically skipped initial packages when scanning the shared
// directory; retain that test, routing and rejection semantics in the worker.
export async function readIncrementalPackageInWorker(bytes: Buffer, key: Buffer, identity: LocalSyncIdentity) {
  const result = await parse({ mode: 'incremental', bytes, key, identity })
  if (result.kind === 'skip-initial') return null
  if (result.kind !== 'incremental') throw new Error('同步数据包解析结果无效')
  return result.value
}

export async function readBaselinePackageInWorker(bytes: Buffer, key: Buffer, identity: LocalSyncIdentity) {
  const result = await parse({ mode: 'baseline', bytes, key, identity })
  if (result.kind !== 'incremental') throw new Error('同步数据包解析结果无效')
  return result.value
}
