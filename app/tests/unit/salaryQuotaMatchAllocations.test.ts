import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SalaryQuotaMatchLocalSummary } from '@shared/types'
import { buildSalaryQuotaMatchScript } from '../../src/renderer/src/integration/salaryQuotaMatchScript'

/**
 * 工资额度匹配：用真实注入脚本生成分配方案（不走门户点击），钉住
 * 「退休费 30302 不足只跳过本项、不混用」与「其余工资项余额不够单行时拆到多行」。
 * 2026-12-03 实例 2 现场：退休住房补贴 4,125.00 因 30302 不足直接停止整个匹配。
 */

type Fields = Record<string, string>

function fakeRow(fields: Fields): any {
  return {
    getAttribute: () => null,
    querySelector(selector: string) {
      const match = selector.match(/^\[field="(.+)"\]$/)
      if (!match || !(match[1] in fields)) return null
      return { querySelector: () => null, textContent: fields[match[1]] }
    }
  }
}

function itemRow(name: string, type: string, amount: number): any {
  return fakeRow({ item_name: name, saltype_name: type, unalready_matc_amonty: String(amount) })
}

function quotaRow(text: string, available: number): any {
  return fakeRow({ dep_bgt_eco_codename: text, real_canuse_amount: String(available), pay_money: '' })
}

const baseSummary: SalaryQuotaMatchLocalSummary = {
  ok: true,
  activeOtherOneTotal: 0,
  activeBasicPerformanceTotal: 0,
  activeHousingTotal: 0,
  activeAllowanceTotal: 0,
  retiredHousingTotal: 0,
  retiredBackpayTotal: 0,
  retiredActualPayTotal: 0,
  otherActualPayTotal: 0,
  message: ''
}

function loadPlanner(summary: Partial<SalaryQuotaMatchLocalSummary>): (name: string, row: any, amount: number, rows: any[]) => any {
  const win: any = { frames: [], addEventListener: () => undefined }
  win.top = win
  win.document = { body: null }
  vi.stubGlobal('window', win)
  vi.stubGlobal('document', win.document)
  vi.stubGlobal('setInterval', () => 0)
  vi.stubGlobal('clearInterval', () => undefined)
  const code = buildSalaryQuotaMatchScript({ autoStart: false, localSummary: { ...baseSummary, ...summary } })
  // eslint-disable-next-line no-eval
  ;(0, eval)(code)
  return win.__salaryQuotaMatch.planAllocations
}

function summarize(plan: any): Array<[string, number]> {
  return plan.allocations.map((item: any) => [item.row.querySelector('[field="dep_bgt_eco_codename"]').textContent, item.amount])
}

afterEach(() => vi.unstubAllGlobals())

describe('退休费 30302 不足：跳过本项，不混用、不停止', () => {
  it('退休住房补贴 30302 不足时标记为可跳过，不挂其他指标', () => {
    const plan = loadPlanner({ retiredHousingTotal: 4125 })
    const result = plan('住房补贴', itemRow('住房补贴', '事业退休', 4125), 4125, [
      quotaRow('30302 退休费', 1000),
      quotaRow('30101 基本工资', 900000)
    ])
    expect(result.ok).toBe(false)
    expect(result.skip).toBe(true)
    expect(result.allocations).toBeUndefined()
  })

  it('退休费实发 30302 不足时整项跳过（其他工资部分也不单独挂接）', () => {
    const plan = loadPlanner({ retiredBackpayTotal: 3000, otherActualPayTotal: 2000 })
    const result = plan('退休费实发', itemRow('退休费实发', '事业退休', 5000), 5000, [
      quotaRow('30302 退休费', 100),
      quotaRow('30305 生活补助', 900000)
    ])
    expect(result.ok).toBe(false)
    expect(result.skip).toBe(true)
  })

  it('金额与本地不一致仍是停止，不当作跳过', () => {
    const plan = loadPlanner({ retiredHousingTotal: 4000 })
    const result = plan('住房补贴', itemRow('住房补贴', '事业退休', 4125), 4125, [quotaRow('30302 退休费', 900000)])
    expect(result.ok).toBe(false)
    expect(result.skip).toBeFalsy()
  })
})

describe('其余工资项：单行不够时拆到多行人员经费', () => {
  it('事业住房补贴先用尽提租补贴，再拆到其他人员经费，不碰退休费和 30305', () => {
    const plan = loadPlanner({ activeHousingTotal: 50000 })
    const result = plan('住房补贴', itemRow('住房补贴', '事业', 50000), 50000, [
      quotaRow('30302 退休费', 900000),
      quotaRow('30305 生活补助', 900000),
      quotaRow('30102 事业人员提租补贴', 20000),
      quotaRow('30101 基本工资', 18000),
      quotaRow('30107 绩效工资', 40000)
    ])
    expect(result.ok).toBe(true)
    expect(summarize(result)).toEqual([
      ['30102 事业人员提租补贴', 20000],
      ['30101 基本工资', 18000],
      ['30107 绩效工资', 12000]
    ])
  })

  it('事业住房补贴提租补贴够用时仍只挂一行', () => {
    const plan = loadPlanner({ activeHousingTotal: 182882 })
    const result = plan('住房补贴', itemRow('住房补贴', '事业', 182882), 182882, [
      quotaRow('30101 基本工资', 900000),
      quotaRow('30102 事业人员提租补贴', 200000)
    ])
    expect(result.ok).toBe(true)
    expect(summarize(result)).toEqual([['30102 事业人员提租补贴', 182882]])
  })

  it('事业津贴补贴拆分时不使用提租补贴、退休费、30305', () => {
    const plan = loadPlanner({ activeAllowanceTotal: 30000 })
    const result = plan('津贴补贴实发', itemRow('津贴补贴实发', '事业', 30000), 30000, [
      quotaRow('30102 事业人员提租补贴', 900000),
      quotaRow('30302 退休费', 900000),
      quotaRow('30305 生活补助', 900000),
      quotaRow('30102 事业人员工资', 10000),
      quotaRow('30101 基本工资', 25000)
    ])
    expect(result.ok).toBe(true)
    expect(summarize(result)).toEqual([
      ['30102 事业人员工资', 10000],
      ['30101 基本工资', 20000]
    ])
  })

  it('退休费实发中的其他工资部分 30305 不够时拆到人员经费，30302 部分仍只用退休费', () => {
    const plan = loadPlanner({ retiredBackpayTotal: 3000, otherActualPayTotal: 2000 })
    const result = plan('退休费实发', itemRow('退休费实发', '事业退休', 5000), 5000, [
      quotaRow('30302 退休费', 3000),
      quotaRow('30305 生活补助', 500),
      quotaRow('30101 基本工资', 900000)
    ])
    expect(result.ok).toBe(true)
    expect(summarize(result)).toEqual([
      ['30302 退休费', 3000],
      ['30305 生活补助', 500],
      ['30101 基本工资', 1500]
    ])
  })

  it('所有可用行加起来也不够时仍失败且不可跳过', () => {
    const plan = loadPlanner({ activeHousingTotal: 50000 })
    const result = plan('住房补贴', itemRow('住房补贴', '事业', 50000), 50000, [
      quotaRow('30102 事业人员提租补贴', 20000),
      quotaRow('30101 基本工资', 10000)
    ])
    expect(result.ok).toBe(false)
    expect(result.skip).toBeFalsy()
  })
})
