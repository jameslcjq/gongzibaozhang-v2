import { describe, expect, it } from 'vitest'
import { backpayRowKey, decideBackpayPushBlock } from '../../src/shared/backpayPushLedger'
import type { MonthlyPayrollPushFileResult } from '../../src/shared/types'

const period = { year: 2026, month: 3 }

function result(outcome: MonthlyPayrollPushFileResult['outcome'], rowKeys: string[], kind: MonthlyPayrollPushFileResult['kind'] = 'retired-backpay'): MonthlyPayrollPushFileResult {
  return { kind, fileName: '退休补发.xls', outcome, rowKeys, at: '2026-03-10T00:00:00.000Z' }
}

describe('补发业务键', () => {
  it('在职 24 列与退休 8 列前五列相同，按 证件号码|年|月|类别 取键', () => {
    expect(backpayRowKey(['320xx1 ', 3, '张三', '事业退休', 2026, 200, '', ''])).toBe('320XX1|2026|3|事业退休')
    expect(backpayRowKey(['', 3, '无证件', '事业', 2026])).toBe('')
  })
})

describe('补发防重复', () => {
  const key = '320XX1|2026|3|事业退休'

  it('本期没有上传记录：放行', () => {
    expect(decideBackpayPushBlock({ rowKeys: [key], periodResults: [], period, lastRestoreAt: null })).toBeUndefined()
  })

  it('同一人同期同类别已上传成功：拦下（改了金额也一样，要走人工更正）', () => {
    const reason = decideBackpayPushBlock({ rowKeys: [key], periodResults: [result('success', [key])], period, lastRestoreAt: null })
    expect(reason).toContain('已经上传过')
  })

  it('上次结果不明：拦下并说明不明', () => {
    const reason = decideBackpayPushBlock({ rowKeys: [key], periodResults: [result('unknown', [key])], period, lastRestoreAt: null })
    expect(reason).toContain('结果不明')
  })

  it('明确失败的记录不算上传过，可以重来', () => {
    expect(decideBackpayPushBlock({ rowKeys: [key], periodResults: [result('failed', [key])], period, lastRestoreAt: null })).toBeUndefined()
  })

  it('跨记录判断：重新生成后的新文件，照样认出上一条记录已上传过的行', () => {
    const periodResults = [result('success', ['OTHER|2026|3|事业']), result('success', [key], 'retired-backpay')]
    expect(decideBackpayPushBlock({ rowKeys: ['NEW|2026|3|事业退休', key], periodResults, period, lastRestoreAt: null })).toBeTruthy()
  })

  it('工资变动的推送记录不参与补发防重复', () => {
    expect(decideBackpayPushBlock({ rowKeys: [key], periodResults: [result('success', [key], 'retired-salary')], period, lastRestoreAt: null })).toBeUndefined()
  })

  it('本期内恢复过备份：成功记录可能丢了，一律转人工', () => {
    const reason = decideBackpayPushBlock({ rowKeys: [key], periodResults: [], period, lastRestoreAt: new Date(2026, 2, 15) })
    expect(reason).toContain('恢复过备份')
    // 恢复发生在本期之前：不影响
    expect(decideBackpayPushBlock({ rowKeys: [key], periodResults: [], period, lastRestoreAt: new Date(2026, 1, 20) })).toBeUndefined()
  })
})
