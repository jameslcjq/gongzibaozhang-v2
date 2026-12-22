import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ArchiveOcrPersistentWorker } from '../../src/main/services/archiveOcrPersistentWorker'

type Response = { job: string; count: number; pid: number; turn: number | null; image: string }
let root: string
let worker: ArchiveOcrPersistentWorker<Response>
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'persistent-ocr-test-'))
  const fixture = join(root, 'mock.cjs')
  writeFileSync(fixture, `
const readline = require('node:readline')
console.log(JSON.stringify({v:1,mode:'persistent',engine:'test-engine'}))
let count=0
readline.createInterface({input:process.stdin}).on('line', line => {
  const request=JSON.parse(line)
  const result={requestId:request.job==='bad-id'?'wrong':request.requestId,job:request.job,count:++count,pid:process.pid,turn:request.turn,image:request.image}
  if(request.job==='bad-json'){console.log('{not json');return}
  setTimeout(()=>console.log(JSON.stringify(result)), request.job.startsWith('slow')?300:0)
})
`)
  worker = new ArchiveOcrPersistentWorker(process.execPath, [fixture], 'test-engine')
})
afterEach(() => {
  worker.close()
  rmSync(root, { recursive: true, force: true })
})

function run(job: string, signal?: AbortSignal, timeoutMs = 3000, turn: 0 | 1 | 2 | 3 = 0) {
  return worker.invoke({ job, signal, bytes: Buffer.from('sample'), turn, timeoutMs,
    validate: value => {
      const result = value as Response
      if (result.job !== job || result.turn !== turn || result.image !== Buffer.from('sample').toString('base64')) throw new Error('payload mismatch')
      return result
    }
  })
}
describe('串行 OCR 常驻进程协议', () => {
  it('同一进程复用，连续旋转请求保持独立且顺序返回', async () => {
    const [first, second, third] = await Promise.all([run('same', undefined, 3000, 0), run('same', undefined, 3000, 2), run('next')])
    expect([first.count, second.count, third.count]).toEqual([1, 2, 3])
    expect(first.pid).toBe(second.pid)
    expect(second.pid).toBe(third.pid)
    expect([first.turn, second.turn, third.turn]).toEqual([0, 2, 0])
    expect(Object.keys(first)).not.toContain('requestId')
  })
  it('取消排队任务不会杀掉正在识别的另一任务', async () => {
    const first = run('slow-first')
    const controller = new AbortController()
    const queued = run('cancelled', controller.signal)
    const rejected = expect(queued).rejects.toThrow('已取消')
    controller.abort()
    await rejected
    const a = await first
    const b = await run('next')
    expect(a.pid).toBe(b.pid)
    expect([a.count, b.count]).toEqual([1, 2])
  })
  it('错误请求标识或无效 JSON 后重启，不能交给下一任务', async () => {
    const broken = run('bad-id')
    const rejected = expect(broken).rejects.toThrow('请求标识')
    const next = run('valid')
    await rejected
    expect((await next).count).toBe(1)
    const wrongJson = run('bad-json')
    await expect(wrongJson).rejects.toThrow('无效 JSON')
    expect((await run('valid-again')).count).toBe(1)
  })
  it('活动任务超时或取消时只失败本任务，下一请求可重启恢复', async () => {
    const timed = run('slow-timeout', undefined, 100)
    const rejected = expect(timed).rejects.toThrow('超时')
    const next = run('after-timeout')
    await rejected
    expect((await next).count).toBe(1)
    const controller = new AbortController()
    const active = run('slow-cancel', controller.signal)
    const cancelled = expect(active).rejects.toThrow('已取消')
    const following = run('after-cancel')
    controller.abort()
    await cancelled
    expect((await following).count).toBe(1)
  })
})
