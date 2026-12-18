import { describe, expect, it } from 'vitest'
import {
  buildMonthlyPayrollGuidance,
  type GuidanceRunInput
} from '../../src/renderer/src/components/monthlyPayrollGuidance'

const run = (patch: Partial<GuidanceRunInput> = {}): GuidanceRunInput => ({
  id: 12,
  createdAt: '2026-09-07 16:40:19',
  archivedAt: null,
  isOutdated: false,
  outdatedReason: null,
  canArchive: false,
  ...patch
})

const build = (r: GuidanceRunInput | null) => buildMonthlyPayrollGuidance({ run: r })

describe('记录提示', () => {
  it('本月没有记录', () => {
    expect(build(null).record).toEqual({
      text: '本月暂无报账记录。',
      tone: 'info'
    })
  })

  it('已月结', () => {
    const line = build(run({ archivedAt: '2026-09-07T08:58:13.205Z' })).record
    expect(line.tone).toBe('info')
    expect(line.text).toContain('记录 #12（生成于 2026-09-07 16:40:19）')
    expect(line.text).toContain('已月结')
    expect(line.text).toContain('本月不能再做工资报账或重新生成报表')
  })

  it('已过期且带原因时，原样显示 outdatedReason', () => {
    const line = build(
      run({ isOutdated: true, outdatedReason: '一体化导入了本期数据，报表需重新生成' })
    ).record
    expect(line.tone).toBe('warning')
    expect(line.text).toBe(
      '记录 #12（生成于 2026-09-07 16:40:19）：已过期——一体化导入了本期数据，报表需重新生成'
    )
  })

  it('已过期但没有原因时不编原因', () => {
    const line = build(run({ isOutdated: true, outdatedReason: null })).record
    expect(line.text).toBe('记录 #12（生成于 2026-09-07 16:40:19）：已过期。')
    expect(line.text).not.toContain('——')
  })

  it('可发起月结', () => {
    const line = build(run({ canArchive: true })).record
    expect(line.tone).toBe('success')
    expect(line.text).toContain('可发起月结')
  })

  it('不满足条件时只说暂不满足，不复制「社保文件未补齐」', () => {
    // 缺的可能是 insuranceImportPath 而非社保源文件，既有那句会指错方向。
    const line = build(run({ canArchive: false })).record
    expect(line.text).toContain('暂不满足月结条件')
    expect(line.text).not.toContain('社保')
  })

  it('已月结优先于 canArchive，已过期优先于 canArchive', () => {
    // canArchiveRun 要求 !archivedAt && !isOutdated，这两种情况下它必然为 false；
    // 即使调用方误传 true，也不能说成「可发起月结」。
    const archived = build(run({ archivedAt: '2026-09-07', canArchive: true }))
    expect(archived.record.text).toContain('已月结')
    const outdated = build(run({ isOutdated: true, canArchive: true }))
    expect(outdated.record.text).toContain('已过期')
  })

  it('不把记录称作「正在展示的报表」', () => {
    // pickLatestMonthRun 是「已月结优先、再 id 降序」，默认选中的未必是最新那条。
    const line = build(run({ canArchive: true })).record
    expect(line.text).not.toContain('正在展示')
    expect(line.text).not.toContain('当前报表')
  })

  it('「可发起月结」不承诺归档对象', () => {
    const line = build(run({ canArchive: true })).record
    expect(line.text).not.toContain('将归档')
    expect(line.text).not.toContain('会归档这条')
  })
})

describe('记录标识降级', () => {
  it('只有 id', () => {
    const line = build(run({ createdAt: null })).record
    expect(line.text).toContain('记录 #12：')
    expect(line.text).not.toContain('生成于')
  })

  it('只有生成时间', () => {
    const line = build(run({ id: null })).record
    expect(line.text).toContain('记录（生成于 2026-09-07 16:40:19）')
  })

  it('两者都没有', () => {
    const line = build(run({ id: null, createdAt: '  ' })).record
    expect(line.text).toBe('本月记录：暂不满足月结条件。')
  })
})

// 操作流程提示的测试在 pageTips.test.ts —— 那是另一套东西（不随状态变的常驻文案）。
