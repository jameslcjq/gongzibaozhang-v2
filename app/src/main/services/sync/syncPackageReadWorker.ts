// Worker entry: only package parsing. No Electron, database, filesystem writes or network.
import { parentPort, workerData } from 'node:worker_threads'
import { isSyncInitialPackage, readSyncInitialPackage } from './syncInitialPackage'
import { readSyncPackage } from './syncPackageFile'
import type { LocalSyncIdentity } from '../../../shared/sync/protocol'

type Input =
  | { mode: 'initial'; bytes: Uint8Array }
  | { mode: 'incremental' | 'baseline'; bytes: Uint8Array; key: Uint8Array; identity: LocalSyncIdentity }

async function main(input: Input) {
  const bytes = Buffer.from(input.bytes.buffer, input.bytes.byteOffset, input.bytes.byteLength)
  if (input.mode === 'initial') return { kind: 'initial' as const, value: await readSyncInitialPackage(bytes) }
  if (input.mode === 'incremental' && await isSyncInitialPackage(bytes)) return { kind: 'skip-initial' as const }
  const key = Buffer.from(input.key.buffer, input.key.byteOffset, input.key.byteLength)
  try {
    return { kind: 'incremental' as const, value: await readSyncPackage(bytes, key, input.identity) }
  } finally {
    key.fill(0)
  }
}
void main(workerData).then(
  value => parentPort!.postMessage({ ok: true, value }),
  error => parentPort!.postMessage({ ok: false, error: error instanceof Error ? error.message : String(error) })
)
