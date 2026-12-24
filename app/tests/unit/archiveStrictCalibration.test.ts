import {describe,it,expect} from 'vitest'
import {calibrateArchiveSalaryRow,OFFICIAL_BASIC_SALARY_STANDARDS} from '../../src/shared/officialSalaryStandards'
const headings=['姓名','提高10%','变动后岗位等级','变动后岗位工资','变动后薪级','变动后薪级工资','变动后小计','起薪年月']
const amount=OFFICIAL_BASIC_SALARY_STANDARDS['2024'].tech.grades[12]
const row=['甲乙','否','专技11级','1950','13级',String(amount),String(amount+1950),'2024.07']
const opts={templateVerified:true,unitName:'合成高级中学',changeType:'post_appointment'}
describe('动态表头及严格工资标准双向校验',()=>{
 it('可靠等级及独立小计唯一修正错误工资；原值不变',()=>{
   const bad=[...row];bad[3]='1951'
   const r=calibrateArchiveSalaryRow(bad,headings,opts)
   expect(r.corrections).toEqual([expect.objectContaining({index:3,previous:'1951',value:'1950'})])
   expect(bad[3]).toBe('1951')
 })
 it('合法金额和原小计唯一支持岗位等级修正',()=>{
   const bad=[...row];bad[2]='专技12级'
   expect(calibrateArchiveSalaryRow(bad,headings,opts).corrections).toEqual([expect.objectContaining({index:2,value:'专技11级'})])
 })
 it('缺少起薪月时只提示，不能以归档年猜标准',()=>{
   const bad=[...row];bad[7]=''
   const r=calibrateArchiveSalaryRow(bad,headings,{...opts,archiveYear:2024})
   expect(r.corrections).toEqual([])
   expect(r.issues.some(i=>i.kind==='context_missing')).toBe(true)
 })
 it('两个可靠值冲突且没有独立小计时不自动修改',()=>{
   const h=headings.filter((_,i)=>i!==6), bad=row.filter((_,i)=>i!==6)
   bad[2]='专技12级'
   const r=calibrateArchiveSalaryRow(bad,h,opts)
   expect(r.corrections).toEqual([])
   expect(r.issues.some(i=>i.kind==='standard_mismatch')).toBe(true)
 })
 it('增加或删去打印可选列不改变语义校验',()=>{
   const r=calibrateArchiveSalaryRow(['大专',...row],['最高学历',...headings],opts)
   expect(r.issues).toEqual([])
   expect(r.corrections).toEqual([])
 })
 it('已打印学龄缺失不猜津贴；未打印津贴不报缺值',()=>{
   const h=[...headings,'工作年限','应计学龄','变动后岗位津贴'], bad=[...row,'10','','100']
   expect(calibrateArchiveSalaryRow(bad,h,opts).issues.some(i=>i.kind==='context_missing')).toBe(true)
   expect(calibrateArchiveSalaryRow(row,headings,opts).issues).toEqual([])
 })
})
