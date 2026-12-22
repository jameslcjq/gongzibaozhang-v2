import { describe, expect, it, vi } from 'vitest'
import { createSettingsPanelReads, sectionsForSettingsTab, licensedSettingsSections } from '../../src/renderer/src/composables/settingsPanelReads'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(r => { resolve = r })
  return { promise, resolve }
}

describe('settings page-scoped data reads', () => {
  it('selects only visible sections and honors licensing', () => {
    expect(sectionsForSettingsTab('unit', 'backup', true)).toEqual(['unit'])
    expect(sectionsForSettingsTab('salary', 'backup', true)).toEqual(['unit', 'salary'])
    expect(sectionsForSettingsTab('database', 'backup', false)).toEqual(['backup'])
    expect(sectionsForSettingsTab('database', 'recycle', false)).toEqual([])
    expect(sectionsForSettingsTab('database', 'recycle', true)).toEqual(['recycle'])
    expect(sectionsForSettingsTab('voucher-rules', 'backup', false)).toEqual([])
    expect(sectionsForSettingsTab('about', 'backup', false)).toEqual(['about'])
    expect(sectionsForSettingsTab('danger', 'backup', true)).toEqual([])
  })

  it('coalesces first loads and reuses only successful data for this opening', async () => {
    const reads = createSettingsPanelReads()
    const pending = deferred<boolean>()
    const load = vi.fn(() => pending.promise)
    const a = reads.load('unit', load)
    const b = reads.load('unit', load)
    expect(a).toBe(b)
    await Promise.resolve()
    expect(load).toHaveBeenCalledTimes(1)
    expect(reads.busy.has('unit')).toBe(true)
    pending.resolve(true)
    await a
    await reads.load('unit', load)
    expect(load).toHaveBeenCalledTimes(1)
    reads.invalidate()
    await reads.load('unit', load)
    expect(load).toHaveBeenCalledTimes(2)
  })

  it('does not apply stale responses after revocation or a replaced database', async () => {
    const reads = createSettingsPanelReads()
    const late = deferred<boolean>()
    const writes: string[] = []
    const old = reads.load('external', async current => {
      await late.promise
      if (!current()) return false
      writes.push('old')
      return true
    })
    await Promise.resolve()
    reads.invalidate(licensedSettingsSections)
    await reads.load('external', async current => {
      if (current()) writes.push('new')
      return true
    })
    late.resolve(true)
    await old
    expect(writes).toEqual(['new'])
    expect(reads.ready.has('external')).toBe(true)
    expect(reads.busy.has('external')).toBe(false)
  })

  it('keeps failed or rejected reads retryable and never ready', async () => {
    const reads = createSettingsPanelReads()
    await reads.load('salary', async () => false)
    expect(reads.ready.has('salary')).toBe(false)
    await reads.load('salary', async () => { throw new Error('IPC failed') })
    expect(reads.ready.has('salary')).toBe(false)
    await reads.load('salary', async () => true)
    expect(reads.ready.has('salary')).toBe(true)
  })

  it('explicit refresh after an in-flight list read obtains newer data', async () => {
    const reads = createSettingsPanelReads()
    const initial = deferred<boolean>()
    const first = vi.fn(() => initial.promise)
    const fresh = vi.fn(async () => true)
    const a = reads.load('recycle', first)
    const b = reads.load('recycle', fresh, true)
    await Promise.resolve()
    expect(fresh).not.toHaveBeenCalled()
    initial.resolve(true)
    await Promise.all([a, b])
    expect(first).toHaveBeenCalledTimes(1)
    expect(fresh).toHaveBeenCalledTimes(1)
    expect(reads.ready.has('recycle')).toBe(true)
  })
})
