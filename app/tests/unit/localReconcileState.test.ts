import { describe, expect, it } from 'vitest'
import {
  computeLocalReconcileFingerprint,
  type ReconcileRow
} from '../../src/shared/localReconcileState'

/**
 * 三张工资表的内容指纹。
 *
 * 它现在只服务一件事：月结自动结转历史时，若该月已封存过，用指纹判断"三张表后来
 * 有没有又被改动"——改过就拒绝直接月结，不拿新数据盖旧档案。
 * 指纹必须与查询顺序、数字写法无关，否则会假报"改过"，把正常的重跑月结堵死。
 *
 * 原先这里还测「月结验收比对留痕 + 封存门禁」，那套东西没有任何调用路径，
 * 已随 2026-09-19 的死代码清理一起删除（普通月结不要求验收比对）。
 */

function row(idCard: string, values: Record<string, unknown>): ReconcileRow {
  return { idCard, name: '', values }
}

const baseRows = [
  row('321322198903100085', { 实发工资合计: 5200, 岗位工资: 1800 }),
  row('320000199001010011', { 实发工资合计: 4300, 岗位工资: 1500 })
]

describe('三张表内容指纹', () => {
  it('人员顺序、字段顺序变化不影响指纹——否则换个查询顺序就假报"改过"', () => {
    const reordered = [
      row('320000199001010011', { 岗位工资: 1500, 实发工资合计: 4300 }),
      row('321322198903100085', { 岗位工资: 1800, 实发工资合计: 5200 })
    ]
    expect(computeLocalReconcileFingerprint(reordered)).toBe(
      computeLocalReconcileFingerprint(baseRows)
    )
  })

  it('同值不同写法（5200 / "5200.00"）视为未改动', () => {
    const restyled = [
      row('321322198903100085', { 实发工资合计: '5200.00', 岗位工资: '1800' }),
      row('320000199001010011', { 实发工资合计: 4300, 岗位工资: 1500 })
    ]
    expect(computeLocalReconcileFingerprint(restyled)).toBe(
      computeLocalReconcileFingerprint(baseRows)
    )
  })

  it('改一分钱、加一个人、少一个人，指纹都必须变', () => {
    const base = computeLocalReconcileFingerprint(baseRows)
    const changed = [row('321322198903100085', { 实发工资合计: 5200.01, 岗位工资: 1800 }), baseRows[1]]
    const added = [...baseRows, row('320000199001010022', { 实发工资合计: 100, 岗位工资: 100 })]
    const removed = [baseRows[0]]
    expect(computeLocalReconcileFingerprint(changed)).not.toBe(base)
    expect(computeLocalReconcileFingerprint(added)).not.toBe(base)
    expect(computeLocalReconcileFingerprint(removed)).not.toBe(base)
  })

  it('18 位证件号码不做数值化，避免精度丢失后两个人撞成同一指纹', () => {
    const left = [row('321322198903100085', { 证件号码: '321322198903100085' })]
    const right = [row('321322198903100086', { 证件号码: '321322198903100086' })]
    expect(computeLocalReconcileFingerprint(left)).not.toBe(
      computeLocalReconcileFingerprint(right)
    )
  })
})
