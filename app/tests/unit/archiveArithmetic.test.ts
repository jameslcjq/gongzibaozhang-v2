import { describe, expect, it } from 'vitest'
import { checkArchiveArithmetic } from '../../src/shared/archiveArithmetic'
const headings=['变动前岗位工资','变动前薪级工资','变动前小计','变动后岗位工资','变动后薪级工资','变动后小计','月增资额','补发月数','补发金额']
describe('已验证印刷列的算式核对',()=>{
 it('只修正独立算式共同支持的单个错识小计，原数组不变',()=>{
  const row=['1000','500','1508','1100','520','1620','120','3','360']
  expect(checkArchiveArithmetic(row,headings)).toEqual({conflict:true,checks:4,correction:{index:2,value:'1500'}})
  expect(row[2]).toBe('1508')
 })
 it('真实多处冲突只提示待核，不猜测',()=>{
  const row=['1000','500','1508','1100','520','1600','120','3','350']
  expect(checkArchiveArithmetic(row,headings).conflict).toBe(true)
  expect(checkArchiveArithmetic(row,headings).correction).toBeUndefined()
 })
 it('不使用占位列、缺少原值或单个算式自动修正',()=>{
  const row=['1000','500','1508','1100','520','1620','120','','']
  expect(checkArchiveArithmetic(row,headings.map((_,i)=>'列'+i)).checks).toBe(0)
  expect(checkArchiveArithmetic(['1000','500','1500','1100','520','1620','122','',''],headings).correction).toBeUndefined()
 })
})
