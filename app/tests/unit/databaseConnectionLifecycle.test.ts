import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  connections: [] as Array<{ open: boolean; close: () => void }>,
  mkdir: vi.fn(async () => undefined),
  stat: vi.fn(async () => ({ size: 1024 })),
  initialize: vi.fn(async () => undefined),
}))
vi.mock('node:fs/promises', () => ({ mkdir: state.mkdir, stat: state.stat }))
vi.mock('node:module', () => ({ createRequire: () => () => class {
  open = true
  constructor() { state.connections.push(this) }
  close() { this.open = false }
  transaction<T>(fn: () => T) { return () => fn() }
  exec() { if (!this.open) throw new Error('closed database') }
  pragma(key: string) {
    return ({ journal_mode: 'wal', synchronous: 1, busy_timeout: 5000, cache_size: -8000,
      mmap_size: 0, foreign_keys: 1, temp_store: 2 } as Record<string, unknown>)[key]
  }
  prepare() { return { all: () => [], get: () => undefined, run: () => ({}) } }
} }))
vi.mock('../../src/main/config/paths', () => ({ getDataPath: () => '/isolated/salary.sqlite' }))
vi.mock('../../src/main/db/metadata', () => ({ readWorksheetMetadata: () => [] }))
vi.mock('../../src/main/db/schema', () => ({
  readRetainedSchemaSql: () => '', quoteIdentifier: (value: string) => `"${value}"`,
  getWorksheetLocalColumns: () => [], getSqlType: () => 'TEXT',
}))
vi.mock('../../src/main/db/historySalarySchema', () => ({ ensureHistorySalarySchema: state.initialize }))
vi.mock('../../src/main/services/lookupSeeds', () => ({ ensurePackagedLookupSeeds: async () => undefined }))

describe('数据库连接生命周期', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    state.connections.length = 0
  })

  it('事务超时先回滚并废弃旧连接，迟到写入不能进入新事务', async () => {
    vi.useFakeTimers()
    try {
      const api = await import('../../src/main/db/connection')
      const old = await api.getDatabase()
      const rollback = vi.spyOn(old, 'exec')
      Object.defineProperty(old, 'inTransaction', { value: true })
      await api.run(old, 'BEGIN')
      await vi.advanceTimersByTimeAsync(5 * 60_000)
      expect(rollback).toHaveBeenCalledWith('ROLLBACK')
      expect(old.open).toBe(false)
      const fresh = await api.getDatabase()
      await api.run(fresh, 'BEGIN')
      await expect(api.run(old, 'INSERT INTO stale VALUES (1)')).rejects.toThrow('超时')
      await expect(api.run(old, 'COMMIT')).rejects.toThrow('超时')
      await api.run(fresh, 'COMMIT')
      expect(fresh.open).toBe(true)
      api.closeDatabaseSync()
    } finally { vi.useRealTimers() }
  })

  it('关闭后获取真正的新连接', async () => {
    const api = await import('../../src/main/db/connection')
    const first = await api.getDatabase()
    api.closeDatabaseSync()
    const second = await api.getDatabase()
    expect(first.open).toBe(false)
    expect(second).not.toBe(first)
    expect(second.open).toBe(true)
    expect(api.getDatabaseSync()).toBe(second)
    api.closeDatabaseSync()
  })

  it('初始化中所有异步调用共享结果，不暴露半初始化连接，也不允许恢复关闭', async () => {
    let proceed!: () => void
    let reached!: () => void
    const entered = new Promise<void>(resolve => { reached = resolve })
    state.initialize.mockImplementationOnce(() => {
      reached()
      return new Promise<void>(resolve => { proceed = resolve })
    })
    const api = await import('../../src/main/db/connection')
    const first = api.getDatabase()
    await entered
    expect(api.getDatabase()).toBe(first)
    expect(() => api.getDatabaseSync()).toThrow('尚未初始化')
    expect(() => api.closeDatabaseSync()).toThrow('正在初始化')
    proceed()
    expect((await first).open).toBe(true)
    expect(state.connections).toHaveLength(1)
    api.closeDatabaseSync()
  })

  it('初始化 SQL 失败关闭半成品，下一次可以重试', async () => {
    state.initialize.mockRejectedValueOnce(new Error('migration failed'))
    const api = await import('../../src/main/db/connection')
    await expect(api.getDatabase()).rejects.toThrow('migration failed')
    expect(state.connections[0].open).toBe(false)
    expect(() => api.getDatabaseSync()).toThrow('尚未初始化')
    expect((await api.getDatabase()).open).toBe(true)
    expect(state.connections).toHaveLength(2)
    api.closeDatabaseSync()
  })

  it('无法取得文件大小时仍使用安全默认值初始化', async () => {
    state.stat.mockRejectedValueOnce(new Error('metadata unavailable'))
    const api = await import('../../src/main/db/connection')
    expect((await api.getDatabase()).open).toBe(true)
    api.closeDatabaseSync()
  })

  it('打开前失败也能重试', async () => {
    state.mkdir.mockRejectedValueOnce(new Error('directory unavailable'))
    const api = await import('../../src/main/db/connection')
    await expect(api.getDatabase()).rejects.toThrow('directory unavailable')
    api.closeDatabaseSync()
    expect((await api.getDatabase()).open).toBe(true)
    api.closeDatabaseSync()
  })
})
