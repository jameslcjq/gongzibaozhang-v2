// Isolated, reproducible archive SQL benchmark. Never opens an application database.
// Run from app/: node scripts/benchmark-archive-performance.mjs
// Reopened = new SQLite connection; OS disk cache is not flushed.
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { performance, monitorEventLoopDelay } from 'node:perf_hooks'
import { createRequire } from 'node:module'
import { buildSync } from 'esbuild'
import Sqlite from 'better-sqlite3'

const require = createRequire(import.meta.url)
function loadSource(path) {
  const code = buildSync({
    entryPoints: [path], bundle: true, platform: 'node', format: 'cjs',
    packages: 'external', write: false, logLevel: 'silent'
  }).outputFiles[0].text
  const mod = { exports: {} }
  new Function('require', 'module', 'exports', code)(require, mod, mod.exports)
  return mod.exports
}
const { ensureArchiveSchema } = loadSource('src/main/db/archiveSchema.ts')
const { listArchiveBatches, listArchiveBatchPages } = loadSource('src/main/services/archiveService.ts')
const root = mkdtempSync(join(tmpdir(), 'payroll-perf-synthetic-'))
const path = join(root, 'fixture.sqlite')
const batches = 40, pages = 10, rows = 15, samples = 30
let sqlCount = 0
function open(cache = 8000, mmap = 0) {
  const db = new Sqlite(path, { verbose: () => { sqlCount++ } })
  db.pragma('journal_mode = WAL')
  db.pragma('synchronous = NORMAL')
  db.pragma('busy_timeout = 5000')
  db.pragma('foreign_keys = ON')
  db.pragma('temp_store = MEMORY')
  db.pragma('cache_size = -' + cache)
  db.pragma('mmap_size = ' + mmap)
  return db
}
function createFixture() {
  const db = open()
  try {
    ensureArchiveSchema(db)
    const unit = db.prepare('INSERT INTO archive_units(unit_id,unit_key) VALUES(?,?)')
    const file = db.prepare('INSERT INTO archive_files(unit_id,file_id,sha256,byte_length) VALUES(?,?,?,?)')
    const page = db.prepare('INSERT INTO archive_pages(unit_id,page_id,file_id,batch_id,page_no) VALUES(?,?,?,?,?)')
    const run = db.prepare('INSERT INTO archive_runs(unit_id,page_id,run_id,engine,template,rotation) VALUES(?,?,?,?,?,0)')
    const row = db.prepare("INSERT INTO archive_rows(unit_id,page_id,row_id,run_id,kind,raw_json) VALUES(?,?,?,?,'main',?)")
    const job = db.prepare("INSERT INTO archive_jobs(unit_id,job_id,job_kind,status,target_ref,payload_json,created_by,created_at,updated_at) VALUES(?,?,'hub_sync','succeeded',?,?,'synthetic','2026-01-01','2026-01-01')")
    db.transaction(() => {
      for (const u of ['synthetic-a', 'synthetic-b']) {
        unit.run(u, u)
        for (let b = 1; b <= batches; b++) {
          const batchId = '2026-batch-' + String(b).padStart(3, '0')
          job.run(u, 'published-' + b, 'batch-publish:' + batchId, '{"status":"published"}')
          job.run(u, 'recalled-' + b, 'batch-publish:' + batchId, '{"status":"recalled"}')
          for (let p = 1; p <= pages; p++) {
            const id = b + '-' + p
            file.run(u, id, createHash('sha256').update(id).digest('hex'), 1024)
            page.run(u, id, id, batchId, p)
            run.run(u, id, 'r1', 'synthetic', 'test')
            for (let r = 1; r <= rows; r++) {
              row.run(u, id, 'row-' + r, 'r1', JSON.stringify([String(r), '模拟人员', '0', '0', '2026.01']))
            }
          }
        }
      }
    })()
  } finally { db.close() }
}
function quantile(sorted, p) { return sorted[Math.ceil(sorted.length * p) - 1] }
async function measure(mode, cache, mmap) {
  const durations = [], queries = []
  const cpuStart = process.cpuUsage(), rssStart = process.memoryUsage().rss
  let rssPeak = rssStart
  const delay = monitorEventLoopDelay({ resolution: 10 })
  delay.enable()
  let db
  try {
    if (mode !== 'reopen') db = open(cache, mmap)
    for (let n = 0; n < samples; n++) {
      if (mode === 'reopen') db = open(cache, mmap)
      if (mode === 'audit') {
        db.prepare(`INSERT INTO archive_activity(unit_id,activity_id,action,actor,target_type,target_id,basis_ref,detail_json)
          VALUES('synthetic-a',?,'view_original','tester','file','1-1','test','{}')`).run('test-' + n)
      }
      sqlCount = 0
      const start = performance.now()
      const list = listArchiveBatches(db, 'synthetic-a')
      const detail = listArchiveBatchPages(db, 'synthetic-a', '2026-batch-001')
      durations.push(performance.now() - start)
      queries.push(sqlCount)
      if (list.length !== batches || detail.length !== pages ||
          list.some(b => b.pageCount !== pages || b.rowCount !== pages * rows || b.publishStatus !== 'recalled')) {
        throw new Error('Synthetic archive counts/publish state changed')
      }
      rssPeak = Math.max(rssPeak, process.memoryUsage().rss)
      if (mode === 'reopen') { db.close(); db = undefined }
      // yield between read-only samples, never inside a write transaction
      await new Promise(resolve => setTimeout(resolve, 12))
    }
  } finally { db?.close(); delay.disable() }
  durations.sort((a,b) => a-b)
  const cpu = process.cpuUsage(cpuStart)
  return { mode, cacheKiB: cache, mmapBytes: mmap, samples,
    p50Ms: Number(quantile(durations, .5).toFixed(2)), p95Ms: Number(quantile(durations, .95).toFixed(2)),
    sqlPerSample: [Math.min(...queries), Math.max(...queries)],
    cpuMs: Math.round((cpu.user + cpu.system) / 1000),
    rssPeakMiB: Math.round(rssPeak / 1048576),
    eventLoopP95Ms: Number((delay.percentile(95) / 1e6).toFixed(2)) }
}
try {
  createFixture()
  const results = []
  const baselineOnly = process.argv.includes('--baseline-only')
  for (const cache of baselineOnly ? [8000] : [8000, 16000, 32000, 64000]) {
    for (const mmap of baselineOnly ? [0] : [0, 134217728, 268435456]) {
      results.push(await measure('warm', cache, mmap))
    }
  }
  results.push(await measure('reopen', 8000, 0))
  results.push(await measure('audit', 8000, 0))
  const versionDb = new Sqlite(':memory:')
  const sqlite = versionDb.prepare('SELECT sqlite_version() AS version').get().version
  versionDb.close()
  console.log(JSON.stringify({ node: process.version, sqlite,
    fixture: { units: 2, batchesPerUnit: batches, pagesPerBatch: pages, rowsPerPage: rows },
    note: 'SQL service only; not real app startup, IPC, WebView, OCR, or OS-cold performance', results }, null, 2))
} finally {
  rmSync(root, { recursive: true, force: true })
}
