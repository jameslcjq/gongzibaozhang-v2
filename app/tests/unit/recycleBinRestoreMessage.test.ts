import { describe, expect, it } from 'vitest'
import { buildRecycleBinRestoreNotice } from '../../src/renderer/src/utils/recycleBinRestoreMessage'

const result = (overrides: Partial<Parameters<typeof buildRecycleBinRestoreNotice>[0]> = {}) => ({
  batchId: 1,
  restoredRows: 2,
  conflictRows: 0,
  skippedRows: 0,
  failedRows: 0,
  messages: [],
  ...overrides
})

describe('回收站恢复结果提示', () => {
  it('全部恢复成功时显示成功', () => {
    expect(buildRecycleBinRestoreNotice(result())).toMatchObject({ level: 'success' })
  })

  it('部分失败时显示警告、失败数和原因', () => {
    const notice = buildRecycleBinRestoreNotice(result({ restoredRows: 1, failedRows: 1, messages: ['第 2 行写入失败'] }))
    expect(notice.level).toBe('warning')
    expect(notice.message).toContain('失败 1 行')
    expect(notice.message).toContain('第 2 行写入失败')
  })

  it('全部失败时显示错误', () => {
    expect(buildRecycleBinRestoreNotice(result({ restoredRows: 0, failedRows: 2 }))).toMatchObject({ level: 'error' })
  })

  it('冲突或跳过时不显示为全部成功', () => {
    expect(buildRecycleBinRestoreNotice(result({ restoredRows: 0, conflictRows: 1, skippedRows: 1 })))
      .toMatchObject({ level: 'warning' })
  })
})
