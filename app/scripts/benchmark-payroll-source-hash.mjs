// Synthetic file only; never pass a production payroll workbook to this benchmark.
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { setTimeout as sleep } from 'node:timers/promises'
import { hashPayrollSourceAsync, hashPayrollSourceSync } from '../src/main/services/monthly-payroll/payrollSourceHash.ts'

const dir = mkdtempSync(join(tmpdir(), 'payroll-source-benchmark-'))
const median = values => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]
try {
  const file = join(dir, 'synthetic.bin')
  writeFileSync(file, Buffer.alloc(64 * 1024 * 1024, 0x51))
  const expected = createHash('sha256').update(readFileSync(file)).digest('hex')
  if (hashPayrollSourceSync(file) !== expected || await hashPayrollSourceAsync(file) !== expected) throw Error('hash mismatch')
  const modes = {
    oldDoubleRead: () => [0, 1].map(() => createHash('sha256').update(readFileSync(file)).digest('hex')),
    newSingleAsyncRead: async () => { const digest = await hashPayrollSourceAsync(file); return [digest, digest] }
  }
  const results = Object.fromEntries(Object.keys(modes).map(k => [k, []]))
  for (let round = 0; round < 5; round++) {
    const entries = Object.entries(modes)
    if (round % 2) entries.reverse()
    for (const [mode, run] of entries) {
      await sleep(50)
      let previous = performance.now(), maxGap = 0
      const timer = setInterval(() => {
        const current = performance.now()
        maxGap = Math.max(maxGap, current - previous)
        previous = current
      }, 5)
      await sleep(15)
      const start = performance.now()
      const hashes = await run()
      const elapsed = performance.now() - start
      await sleep(15)
      clearInterval(timer)
      if (!hashes.every(value => value === expected)) throw Error('hash mismatch')
      results[mode].push({ elapsed, maxGap })
    }
  }
  console.log(JSON.stringify(Object.fromEntries(Object.entries(results).map(([mode, rows]) => [mode, {
    elapsedMedianMs: median(rows.map(row => row.elapsed)),
    maxTimerGapMedianMs: median(rows.map(row => row.maxGap))
  }])), null, 2))
} finally {
  rmSync(dir, { recursive: true, force: true })
}
