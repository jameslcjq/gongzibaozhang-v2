// Test harness only. The recorder accepts no business payloads or arbitrary labels.
import { performance } from 'node:perf_hooks'

const stages = ['page', 'ipc', 'sql', 'file', 'decode', 'ocr', 'upload', 'export', 'sync']
export function createMetrics() {
  const samples = new Map()
  function begin(stage) {
    if (!stages.includes(stage)) throw new Error('Unknown measurement stage')
    const start = performance.now()
    const cpu = process.cpuUsage()
    let stopped = false
    return (ok = true) => {
      if (stopped) return
      stopped = true
      const elapsed = process.cpuUsage(cpu)
      const group = samples.get(stage) ?? []
      group.push({
        ms: performance.now() - start,
        cpuMs: (elapsed.user + elapsed.system) / 1000,
        rss: process.memoryUsage().rss, ok: ok === true
      })
      samples.set(stage, group)
    }
  }
  function report() {
    return Array.from(samples, ([stage, rows]) => {
      const values = rows.filter(r => r.ok).map(r => r.ms).sort((a, b) => a - b)
      const n = values.length
      return {
        stage, count: rows.length, failures: rows.length - n,
        p50Ms: n ? (values[Math.floor((n - 1) / 2)] + values[Math.floor(n / 2)]) / 2 : null,
        p95Ms: n ? values[Math.ceil(n * 0.95) - 1] : null,
        cpuMs: rows.reduce((total, r) => total + r.cpuMs, 0),
        rssPeakMiB: rows.reduce((max, r) => Math.max(max, r.rss), 0) / 1048576
      }
    })
  }
  return { begin, report }
}

// Pass already-rounded output cells as integer cents. Never round or group duplicates here.
// Keys must be opaque fixture IDs, including the period, subject and source version.
export function compareMoney(left, right) {
  const index = rows => {
    const map = new Map()
    for (const { key, cents } of rows) {
      if (!key || typeof key !== 'string' || map.has(key)) throw new Error('Missing or repeated fixture key')
      if (cents !== null && !Number.isSafeInteger(cents)) throw new Error('Expected integer cents or null')
      map.set(key, cents)
    }
    return map
  }
  const a = index(left), b = index(right)
  let missing = 0, extra = 0, changed = 0
  for (const [key, amount] of a) {
    if (!b.has(key)) missing++
    else if (b.get(key) !== amount) changed++
  }
  for (const key of b.keys()) if (!a.has(key)) extra++
  return { missing, extra, changed }
}
