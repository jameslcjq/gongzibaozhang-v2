// Run from app/. Only the built-in synthetic fixture is opened.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { createMetrics, compareMoney } from './measure.mjs'

const sample = [{key:'a', cents:1}, {key:'b', cents:-1}, {key:'c', cents:null}]
assert.deepEqual(compareMoney(sample, sample.toReversed()), {missing:0, extra:0, changed:0})
assert.deepEqual(compareMoney(sample, [{key:'a', cents:0}, {key:'b', cents:0}, {key:'d', cents:0}]),
  {missing:1, extra:1, changed:2})
assert.equal(compareMoney(sample, [{key:'c', cents:0}]).changed, 1)
assert.throws(() => compareMoney(sample, [...sample, sample[0]]))
const metrics = createMetrics()
const finish = metrics.begin('sql')
const proc = spawnSync(createRequire(import.meta.url)('electron'),
  ['scripts/benchmark-archive-performance.mjs', '--baseline-only'],
  { encoding:'utf8', env:{...process.env, ELECTRON_RUN_AS_NODE:'1'}, windowsHide:true, timeout:180000 })
finish(proc.status === 0)
assert.equal(proc.status, 0, 'Synthetic archive benchmark failed')
const {fixture, results} = JSON.parse(proc.stdout)
assert.deepEqual(results.map(r => r.mode), ['warm', 'reopen', 'audit'])
console.log(JSON.stringify({fixture, results, harness:metrics.report()}, null, 2))
