import { describe, it, expect } from 'vitest'
import { computeTemporaryPayrollLedgerRowTotals, summarizeTemporaryPayrollLedger, mergeTemporaryPayrollImportRows } from '../../src/shared/temporaryPayrollLedger'
import type { TemporaryPayrollLedgerRowInput } from '../../src/shared/temporaryPayrollLedger'
const row = (idCard: string, extra = {}): TemporaryPayrollLedgerRowInput => ({ rowIndex: 1, name: '虚构甲', idCard, department: '甲组', jobTitle: '', businessType: '', bankName: '', bankAccount: '', taxIncomeCategory: '', earnings: {basicSalary: 1000}, personalInsurance: {'pension-enterprise':80, housing:0}, employerInsurance:{'housing':100}, otherDeductions:{personalTax:10,attendanceDeduction:0,backDeduction:0,otherDeduction:0}, coverage:{housing:false}, bases:{}, remark:'原备注', ...extra })
describe('R-GZ-20261018-DIFF 临时工资增量及扣险后金额',()=>{
 it('保留未出现人员、空白和手工金额，明确0覆盖，稳定行号不变',()=>{
  const old=[row('A'),row('B',{rowIndex:2,name:'虚构乙'})]
  const incoming=[row('A',{rowIndex:9,department:'',remark:'',earnings:{basicSalary:0},personalInsurance:{},employerInsurance:{},otherDeductions:{},coverage:{},bases:{}})]
  const result=mergeTemporaryPayrollImportRows(old,incoming)
  expect(result).toHaveLength(2);expect(result[0].rowIndex).toBe(1)
  expect(result[0].earnings.basicSalary).toBe(0);expect(result[0].personalInsurance['pension-enterprise']).toBe(80)
  expect(result[0].department).toBe('甲组');expect(result[1]).toEqual(old[1])
 })
 it('缺证件重名或补证件造成身份歧义时拒绝猜测',()=>{
  expect(()=>mergeTemporaryPayrollImportRows([row('',{rowIndex:1}),row('',{rowIndex:2})],[row('')])).toThrow(/身份|重名/)
  expect(()=>mergeTemporaryPayrollImportRows([row('')],[row('A')])).toThrow(/身份|证件/)
 })
 it('扣五险后金额只扣税及明确额外调整，绝不重复扣保险或反推应发',()=>{
  const value=row('A',{preTaxNetPay:900})
  const total=computeTemporaryPayrollLedgerRowTotals(value)
  expect(total.netPay).toBe(890);expect(total.grossPay).toBe(1000)
  expect(total.complete.netPay).toBe(true)
  expect(summarizeTemporaryPayrollLedger([value]).netPay).toBe(890)
 })
 it('公积金有金额而未说明是否已扣时，到账完整性阻断',()=>{
  const total=computeTemporaryPayrollLedgerRowTotals(row('A',{preTaxNetPay:900,personalInsurance:{housing:50},coverage:{housing:true}}))
  expect(total.complete.netPay).toBe(false)
 })
 it('旧记录null仍使用原算法',()=>{
  expect(computeTemporaryPayrollLedgerRowTotals(row('A',{preTaxNetPay:null})).netPay).toBe(910)
 })
})

it('R-GZ-20261018-DIFF 首次导入也拒绝有证件与无证件同名歧义和重复身份', () => {
  expect(() => mergeTemporaryPayrollImportRows([], [row('A'),row('',{rowIndex:2})])).toThrow('身份')
  expect(() => mergeTemporaryPayrollImportRows([], [row('A'),row('A',{rowIndex:2})])).toThrow('身份')
  expect(mergeTemporaryPayrollImportRows([], [row('A'),row('B',{rowIndex:2})])).toHaveLength(2)
})
