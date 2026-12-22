import { build } from 'esbuild'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import { mkdir, writeFile, rename, rm } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
// The exact same TypeScript parsing/safety/crypto modules used by the kernel
// are bundled into the worker; no second implementation or runtime TS loader.
const result = await build({
  absWorkingDir: root,
  entryPoints: ['src/main/services/sync/syncPackageReadWorker.ts'],
  outfile: 'workers/sync-package-reader.cjs',
  platform: 'node', format: 'cjs', target: 'node20', bundle: true,
  logLevel: 'warning', write: false
})

const target = resolve(root, 'workers/sync-package-reader.cjs')
const temp = target + '.' + randomUUID() + '.tmp'
await mkdir(dirname(target), { recursive: true })
try {
  await writeFile(temp, result.outputFiles[0].contents, { flag: 'wx' })
  await rename(temp, target)
} finally {
  await rm(temp, { force: true })
}
