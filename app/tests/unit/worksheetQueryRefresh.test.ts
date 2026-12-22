import { effectScope, nextTick, ref, watch } from 'vue'
import { describe, expect, it, vi } from 'vitest'
import { createWorksheetReadGate, watchWorksheetQuery } from '../../src/renderer/src/worksheetQueryRefresh'

describe('工资表查询去重', () => {
  it('切换表格、重设搜索/页码/排序只产生一次最终查询', async () => {
    const scope = effectScope()
    const selected = ref('a'), search = ref('old'), page = ref(5), sort = ref('DESC')
    const reads: unknown[] = []
    scope.run(() => {
      watch(selected, () => { search.value = ''; page.value = 1; sort.value = '' })
      watch(search, () => { page.value = 1 })
      watchWorksheetQuery([selected, search, page, sort], () => reads.push([selected.value, search.value, page.value, sort.value]))
    })
    try {
      selected.value = 'b'
      await nextTick()
      expect(reads).toEqual([['b', '', 1, '']])
      page.value = 3
      await nextTick()
      search.value = 'teacher'
      await nextTick()
      expect(reads).toEqual([['b', '', 1, ''], ['b', '', 3, ''], ['b', 'teacher', 1, '']])
    } finally { scope.stop() }
  })
  it('被动请求合并，但数据写入后的明确刷新、切换用户不会复用旧请求', async () => {
    const gate = createWorksheetReadGate(), user = {}, other = {}
    let finish!: () => void
    const pending = new Promise<void>(resolve => { finish = resolve })
    const first = vi.fn(() => pending), second = vi.fn(async () => {}), third = vi.fn(async () => {})
    const a = gate.start(user, 'table', first, true)
    expect(gate.start(user, 'table', first, true)).toBe(a)
    const b = gate.start(user, 'table', second, false)
    expect(b).not.toBe(a)
    const c = gate.start(other, 'table', third, true)
    expect(c).not.toBe(b)
    await b; await c
    finish(); await a
    expect(first).toHaveBeenCalledTimes(1)
    expect(second).toHaveBeenCalledTimes(1)
    expect(third).toHaveBeenCalledTimes(1)
  })
  it('旧请求结束不得清除新请求，失败或失效后可重试', async () => {
    const gate = createWorksheetReadGate(), scope = {}
    let release!: () => void
    const old = gate.start(scope, 'old', async () => {}, true)
    const run = vi.fn(() => new Promise<void>(resolve => { release = resolve }))
    const current = gate.start(scope, 'new', run, true)
    await old
    expect(gate.start(scope, 'new', run, true)).toBe(current)
    gate.invalidate()
    const retry = gate.start(scope, 'new', async () => { throw new Error('failed') }, true)
    await expect(retry).rejects.toThrow('failed')
    await expect(gate.start(scope, 'new', async () => {}, true)).resolves.toBeUndefined()
    release(); await current
  })
})
