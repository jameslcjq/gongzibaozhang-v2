import { describe, expect, it } from 'vitest'
import {
  calcAnnualHousingSubsidy,
  decideAnnualHousing,
  diffRetireeHousing,
  parseHousingAmount,
  resolveRetireeCategory,
  type RetireeHousingRow
} from '../../src/shared/retireeHousing'

const value = (v: number) => parseHousingAmount(v)

function row(idCard: string, housing: unknown, extra: Partial<RetireeHousingRow> = {}): RetireeHousingRow {
  return {
    idCard,
    name: `人员${idCard}`,
    categoryCode: '006',
    categoryName: '事业退休',
    batchCode: '001',
    housing: parseHousingAmount(housing),
    ...extra
  }
}

describe('年度房补公式', () => {
  it('见分进元：有零头就进到整元', () => {
    expect(calcAnnualHousingSubsidy(1500, 6548.7)).toBe(1610) // 1609.74
    expect(calcAnnualHousingSubsidy(1500, 6500.05)).toBe(1601) // 1600.01
  })

  it('正好整元不会因为浮点误差多出 1 元', () => {
    // (1000 + 4000) * 0.2 在浮点里是 1000.0000000000001
    expect(calcAnnualHousingSubsidy(1000, 4000)).toBe(1000)
    expect(calcAnnualHousingSubsidy(1339, 5356)).toBe(1339)
  })
})

describe('年度核算的人员范围', () => {
  it('上年12月记录唯一、大于 0，且养老金唯一有效时自动核算', () => {
    const decision = decideAnnualHousing({ previousRecords: [value(1500)], pensionRecords: [value(6548.7)], currentRowCount: 1 })
    expect(decision).toEqual({ kind: 'calculate', previousHousing: 1500, pension: 6548.7, target: 1610 })
  })

  it('没有上年12月记录：可能是新退休或历史缺失，跳过', () => {
    const decision = decideAnnualHousing({ previousRecords: [], pensionRecords: [value(6000)], currentRowCount: 1 })
    expect(decision).toMatchObject({ kind: 'skip', reason: 'no-previous-record' })
  })

  it('上年12月是 0（12 月才转退休被清零）不当基数', () => {
    const decision = decideAnnualHousing({ previousRecords: [value(0)], pensionRecords: [value(6000)], currentRowCount: 1 })
    expect(decision).toMatchObject({ kind: 'skip', reason: 'previous-invalid' })
  })

  it('空值、负数、读不懂的金额都不当成 0 去算', () => {
    for (const previous of [parseHousingAmount(''), parseHousingAmount(null), value(-5), parseHousingAmount('abc')]) {
      const decision = decideAnnualHousing({ previousRecords: [previous], pensionRecords: [value(6000)], currentRowCount: 1 })
      expect(decision).toMatchObject({ kind: 'skip', reason: 'previous-invalid' })
    }
  })

  it('上年12月多条记录、养老金多条、当月多行，都跳过不猜', () => {
    expect(decideAnnualHousing({ previousRecords: [value(1), value(2)], pensionRecords: [value(6000)], currentRowCount: 1 })).toMatchObject({ reason: 'previous-conflict' })
    expect(decideAnnualHousing({ previousRecords: [value(1500)], pensionRecords: [value(1), value(2)], currentRowCount: 1 })).toMatchObject({ reason: 'pension-conflict' })
    expect(decideAnnualHousing({ previousRecords: [value(1500)], pensionRecords: [value(6000)], currentRowCount: 2 })).toMatchObject({ reason: 'current-conflict' })
  })

  it('缺养老金时跳过，保留当前金额', () => {
    expect(decideAnnualHousing({ previousRecords: [value(1500)], pensionRecords: [], currentRowCount: 1 })).toMatchObject({ reason: 'no-pension' })
  })
})

describe('月度房补变动（对比上月封存）', () => {
  it('上月整期缺失：标记无法判断，不是"无变化"', () => {
    const diff = diffRetireeHousing({ current: [row('A', 1500)], previous: null })
    expect(diff.baselineMissing).toBe(true)
    expect(diff.changes).toEqual([])
  })

  it('相同不生成，不同生成，非零改零生成并带 0', () => {
    const diff = diffRetireeHousing({
      current: [row('A', 1500), row('B', 1610), row('C', 0)],
      previous: [row('A', 1500), row('B', 1500), row('C', 1200)]
    })
    expect(diff.changes.map((item) => [item.row.idCard, item.previous, item.current])).toEqual([
      ['B', 1500, 1610],
      ['C', 1200, 0]
    ])
  })

  it('新退休当月为 0、上月不在退休表：不生成清零行', () => {
    const diff = diffRetireeHousing({ current: [row('N', 0)], previous: [row('A', 1500)] })
    expect(diff.changes).toEqual([])
    expect(diff.newRetireeZero.map((item) => item.idCard)).toEqual(['N'])
  })

  it('新退休后首次核定：从 0 变成核定金额要生成', () => {
    const diff = diffRetireeHousing({ current: [row('N', 1400)], previous: [row('N', 0)] })
    expect(diff.changes.map((item) => [item.previous, item.current])).toEqual([[0, 1400]])
  })

  it('只有补发变化、住房补贴没变：不进变动文件', () => {
    const diff = diffRetireeHousing({ current: [row('A', 1500)], previous: [row('A', 1500)] })
    expect(diff.changes).toEqual([])
  })

  it('本月金额读不懂、上月记录不唯一：单独列出，不当成变化也不当成无变化', () => {
    const diff = diffRetireeHousing({
      current: [row('A', 'x'), row('B', 1600)],
      previous: [row('B', 1500), row('B', 1500)]
    })
    expect(diff.invalidCurrent.map((item) => item.idCard)).toEqual(['A'])
    expect(diff.unresolvedPrevious.map((item) => item.idCard)).toEqual(['B'])
    expect(diff.changes).toEqual([])
  })
})

describe('退休工资类别识别', () => {
  it('认得出行政/事业退休与离休，认不出的返回空编码而不是默认 006', () => {
    expect(resolveRetireeCategory('006', '事业退休')).toEqual({ code: '006', name: '事业退休' })
    expect(resolveRetireeCategory('', '004行政退休')).toEqual({ code: '004', name: '行政退休' })
    expect(resolveRetireeCategory('005', '')).toEqual({ code: '005', name: '事业离休' })
    expect(resolveRetireeCategory('', '遗属补助').code).toBe('')
    // 编码与名称矛盾时不猜
    expect(resolveRetireeCategory('004', '事业退休').code).toBe('')
  })
})
