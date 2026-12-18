import { describe, expect, it, vi } from 'vitest'

vi.mock('../../src/main/db/connection', () => ({ get: async () => undefined, getDatabase: async () => undefined }))
vi.mock('../../src/main/db/schema', () => ({ getWorksheetLocalColumns: () => [], quoteIdentifier: (name: string) => `"${name}"` }))

import {
  applyIntegratedComputedFieldsToRow,
  integratedActiveExtraDeductionFields,
  integratedActiveInsuranceFields,
  integratedActivePayFields
} from '../../src/main/services/monthly-payroll/integratedPayrollRules'

const fieldNames = [
  ...integratedActivePayFields,
  ...integratedActiveInsuranceFields,
  ...integratedActiveExtraDeductionFields,
  '补扣工资', '当月个人所得税', '应发工资', '代扣工资', '代扣合计', '实发合计'
]
const columns = fieldNames.map((name) => ({ field: { name } as any, columnName: name }))

// 一体化回补的 35 个月逐行核对：代扣工资 = 五险一金 + 补扣工资 + 支出一 + 支出二 + 支出三。
// 本地口径原来漏了支出一/二/三，只要这几列有金额，本地实发就比一体化实际发放的多。
describe('在职工资代扣口径与一体化一致', () => {
  const base = {
    岗位工资: 2145, 薪级工资: 1106, 岗位津贴: 814, 生活补贴: 985, '教（工）龄补贴': 3, 交通费: 300, 住房补贴: 1717,
    公积金: 974, 养老保险缴费: 487.6, 职业年金缴费: 243.8, 医疗保险: 126.9, 失业保险: 30.48
  }

  it('没有支出时与原口径相同（2026-08 包叶：实发 5207.22）', () => {
    const row: Record<string, any> = { ...base }
    applyIntegratedComputedFieldsToRow('在职工资', columns, row, '补扣工资')
    expect(row['应发工资']).toBe(7070)
    expect(row['代扣工资']).toBe(1862.78)
    expect(row['实发合计']).toBe(5207.22)
  })

  it('支出一/二/三 计入代扣工资并从实发中扣除', () => {
    const row: Record<string, any> = { ...base, 支出一: 499.86, 支出二: 10, 支出三: 0.14, 补扣工资: 58.54 }
    applyIntegratedComputedFieldsToRow('在职工资', columns, row, '补扣工资')
    expect(row['代扣工资']).toBe(2431.32)
    expect(row['实发合计']).toBe(4638.68)
    expect(row['代扣合计']).toBe(0)
  })
})
