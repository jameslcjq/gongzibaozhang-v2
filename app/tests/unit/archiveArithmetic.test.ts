import { describe, expect, it } from 'vitest'
import { checkArchiveArithmetic, isArchiveNonPersonRow } from '../../src/shared/archiveArithmetic'
const headings=['变动前岗位工资','变动前薪级工资','变动前小计','变动后岗位工资','变动后薪级工资','变动后小计','月增资额','补发月数','补发金额']
describe('已验证印刷列的算式核对',()=>{
 it('只修正独立算式共同支持的单个错识小计，原数组不变',()=>{
  const row=['1000','500','1508','1100','520','1620','120','3','360']
  expect(checkArchiveArithmetic(row,headings)).toEqual({conflict:true,checks:3,correction:{index:2,value:'1500'}})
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
  expect(checkArchiveArithmetic(['1000','','1500','1100','520','1620','122','',''],headings).correction).toBeUndefined()
 })
 it('正式岗位工资存在时，互斥的见习工资空白或标点按0计入，不阻断双重算式自动纠偏',()=>{
  const h=['变动前小计','变动前岗位工资','变动前见习工资','变动前薪级工资','变动后小计','变动后岗位工资','变动后见习工资','变动后薪级工资','月增资额','补发月数','补发金额']
  // 月增资额 331 误识为 31，且见习工资两列为空白/噪点标点
  const row=['2762','1914','','848','3093','2145','，','948','31','7','2317']
  expect(checkArchiveArithmetic(row,h)).toEqual({conflict:true,checks:3,correction:{index:8,value:'331'}})
 })
 it('核心小计与月增资额均正确时，最右侧补发金额截断或错认不触发金额校验冲突',()=>{
  const row=['1000','500','1500','1100','520','1620','120','3','36']
  expect(checkArchiveArithmetic(row,headings)).toEqual({conflict:false,checks:3})
  const neg=['1000','500','1500','1100','520','1620','120','3','-360']
  expect(checkArchiveArithmetic(neg,headings)).toEqual({conflict:false,checks:3})
 })
 it('两侧小计均由明细独立闭环时，自动修正错认月增资额（无需补发金额佐证）；并剥离首尾边框竖线',()=>{
  const row=['|1000','500','|1500','1100','520','1620','125','','']
  expect(checkArchiveArithmetic(row,headings)).toEqual({conflict:true,checks:3,correction:{index:6,value:'120'}})
 })
 it('单个汇总格含非法字母（如0误识为C）且双重算式独立闭环时自动修正；无法闭环或分项非法时标红冲突',()=>{
  const okRow=['1000','500','1500','1100','520','162C','120','','']
  expect(checkArchiveArithmetic(okRow,headings)).toEqual({conflict:true,checks:3,correction:{index:5,value:'1620'}})
  const unclosedRow=['1000','500','1500','1100','520','162C','999','','']
  expect(checkArchiveArithmetic(unclosedRow,headings).conflict).toBe(true)
  expect(checkArchiveArithmetic(unclosedRow,headings).correction).toBeUndefined()
  const badComp=['(1000','500','1500','1100','520','1620','120','','']
  expect(checkArchiveArithmetic(badComp,headings).conflict).toBe(true)
  expect(checkArchiveArithmetic(badComp,headings).correction).toBeUndefined()
 })
 it('准确识别表头列号行与拆字/带前导符号汇总行，不误杀正常人员行',()=>{
  expect(isArchiveNonPersonRow(Array.from({length:24},(_,i)=>i===14?'215':String(i+1)))).toBe(true)
  expect(isArchiveNonPersonRow(['I','本页小','计','','--'])).toBe(true)
  expect(isArchiveNonPersonRow(['--','本页小','','E',''])).toBe(true)
  expect(isArchiveNonPersonRow(['--','合计','','--',''])).toBe(true)
  expect(isArchiveNonPersonRow(['1','10001','模拟甲','男','2010.09'])).toBe(false)
 })
})
