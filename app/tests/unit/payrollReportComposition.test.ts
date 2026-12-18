import { expect, it } from 'vitest'
import { composePayrollReportSheets } from '../../src/shared/payrollReportComposition'
import { groupInsurancePaymentRows } from '../../src/main/services/monthly-payroll/insurancePaymentGrouping'
import fixture from '../fixtures/insurance-payment-grouping.json'

it('R-PAYMENT-GROUP-20261020 24条归并为14条，保持金额、人员、个人单位及经济科目边界', () => {
  const before = structuredClone(fixture)
  const rows = groupInsurancePaymentRows(fixture.rows, fixture.prefix)
  expect(rows).toHaveLength(14)
  expect(rows.filter(row => String(row[4]).includes('校聘'))).toHaveLength(5)
  expect(rows.filter(row => String(row[4]).includes('在职'))).toHaveLength(9)
  expect(Math.round(rows.reduce((sum, row) => sum + Number(row[5]), 0) * 100)).toBe(116658488)
  expect(rows.find(row => row[2] === '30108')?.[5]).toBe(234399.84)
  expect(rows.find(row => row[2] === '30109')?.[5]).toBe(117199.92)
  expect(rows.find(row => row[2] === '30110')?.[5]).toBe(118367.24)
  expect(rows.filter(row => String(row[4]).startsWith(`${fixture.prefix}校聘医保等四险`)).map(row => row[4])).toEqual([
    `${fixture.prefix}校聘医保等四险个人`, `${fixture.prefix}校聘医保等四险单位`
  ])
  expect(fixture).toEqual(before)
})

it('不同收款账户、资金字段、正负方向不能因险种相同被合并', () => {
  const row = fixture.rows[0]
  const rows = [[...row], [...row], [...row], [...row]]
  rows[1][8] = 'FAKE-OTHER'
  rows[2].push('不同资金性质')
  rows[3][5] = -Number(row[5])
  expect(groupInsurancePaymentRows(rows, fixture.prefix)).toHaveLength(4)
})

it('R-SCHOOLHIRE-COMPOSE-20261020 凭证按1/2/3排列且不改原快照', () => {
  const regular = [{ name: '凭证', columns: ['凭证号', '金额'], rows: [['1', 100], ['3', 50]] },
    { name: '报销凭证', columns: ['项目', '金额'], rows: [['五险一金', 50], ['在职工资', 100]] }]
  const school = { outputId: 8, period: '2026-09', reportPeriod: '2026-10', version: 2,
    accounting: { name: '凭证', columns: ['凭证号', '金额'], rows: [['2', 20]] },
    reimbursement: { name: '报销凭证', columns: ['项目', '金额'], rows: [['校聘工资', 20]] } }
  const before = structuredClone({ regular, school })
  const sheets = composePayrollReportSheets(regular, school)
  expect(sheets[0].rows.map(row => row[0])).toEqual(['1', '2', '3'])
  expect(sheets[1].rows.map(row => row[0])).toEqual(['在职工资', '校聘工资', '五险一金'])
  expect({ regular, school }).toEqual(before)
  expect(composePayrollReportSheets([], school)).toHaveLength(2)
  expect(() => composePayrollReportSheets([{ ...regular[0], rows: [['2', 50]] }], school)).toThrow('旧编号')
})
