// Synthetic workbook encode benchmark. No real data files or application DB.
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { performance } from 'node:perf_hooks'
import { Worker } from 'node:worker_threads'
import { fileURLToPath } from 'node:url'
import * as XLSX from 'xlsx'

const root = mkdtempSync(join(tmpdir(), 'payroll-excel-perf-'))
const count = 20000, cols = 12
const rows = [Array.from({ length: cols }, (_, i) => 'synthetic-' + i)]
for (let i = 0; i < count; i++) rows.push(Array.from({ length: cols }, (_, j) => j % 2 ? Math.round((i * 0.37 + j) * 100) / 100 : 'test-' + i + '-' + j))
const sheet = { name: '模拟表格', rows }
const code = readFileSync(new URL('../workers/write-workbook.cjs', import.meta.url), 'utf8')
function runWorker() {
  return new Promise((resolve, reject) => {
    const worker = new Worker(code, {
      eval: true, resourceLimits: { maxOldGenerationSizeMb: 512 },
      workerData: { sheets: [sheet], requireFrom: fileURLToPath(new URL('../package.json', import.meta.url)) }
    })
    worker.once('message', data => {
      void worker.terminate()
      data.ok ? resolve(data.bytes) : reject(new Error(data.error))
    })
    worker.once('error', reject)
    worker.once('exit', code => { if (code) reject(new Error('worker exited ' + code)) })
  })
}
async function measure(mode, fn) {
  const deltas = []
  let last = performance.now()
  const timer = setInterval(() => { const now = performance.now(); deltas.push(now - last); last = now }, 5)
  try {
    await new Promise(resolve => setTimeout(resolve, 20))
    const start = performance.now()
    await fn()
    const totalMs = performance.now() - start
    await new Promise(resolve => setTimeout(resolve, 20))
    return { mode, totalMs: Number(totalMs.toFixed(2)), maxTimerGapMs: Number(Math.max(...deltas).toFixed(2)) }
  } finally { clearInterval(timer) }
}
try {
  const results = []
  for (let i = 0; i < 3; i++) {
    results.push(await measure('sync', () => {
      const wb = XLSX.utils.book_new()
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(sheet.rows), sheet.name)
      writeFileSync(join(root, 'sync.xlsx'), XLSX.write(wb, { bookType: 'xlsx', type: 'buffer' }))
    }))
    results.push(await measure('worker', async () => {
      const bytes = await runWorker()
      await writeFile(join(root, 'worker.xlsx'), bytes)
    }))
  }
  const a = XLSX.read(readFileSync(join(root, 'sync.xlsx')), {type:'buffer'}), b = XLSX.read(readFileSync(join(root, 'worker.xlsx')), {type:'buffer'})
  const ar = XLSX.utils.sheet_to_json(a.Sheets[sheet.name], { header: 1 })
  const br = XLSX.utils.sheet_to_json(b.Sheets[sheet.name], { header: 1 })
  if (JSON.stringify(ar) !== JSON.stringify(br)) throw new Error('synthetic workbook values differ')
  console.log(JSON.stringify({ rows: count, cols, sameValues: true, results }, null, 2))
} finally {
  rmSync(root, { recursive: true, force: true })
}
