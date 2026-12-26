import {describe,it,expect} from 'vitest'
import {applyRaiseTenPercent,calibrateArchiveSalaryRow,OFFICIAL_BASIC_SALARY_STANDARDS} from '../../src/shared/officialSalaryStandards'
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
 it('非调标花名册在过渡期（2024.07~2025.02）沿用上一版2021标准不误报异常',()=>{
   const p21=OFFICIAL_BASIC_SALARY_STANDARDS['2021'].tech.posts['专技11级']
   const g21=OFFICIAL_BASIC_SALARY_STANDARDS['2021'].tech.grades[12]
   const r21=['甲乙','否','专技11级',String(p21),'13级',String(g21),String(p21+g21),'2024.09']
   const res=calibrateArchiveSalaryRow(r21,headings,{templateVerified:true,unitName:'合成高级中学',changeType:'grade_promotion'})
   expect(res.issues).toEqual([])
   expect(res.corrections).toEqual([])
 })
 it('2018-07之前的历史老档案跳过2018+标准表查表，不产生context_missing误报',()=>{
   const oldRow=['甲乙','否','专技11级','1510','13级','492','2002','2017.01']
   const res=calibrateArchiveSalaryRow(oldRow,headings,{templateVerified:true,unitName:'合成高级中学',changeType:'grade_promotion'})
   expect(res.issues).toEqual([])
 })
 it('变动前与变动后两侧各有一处独立OCR误差时分别给出自动修正；同侧两处仍拦截',()=>{
   const twoSideHeadings=[
     '姓名','提高10%',
     '变动前岗位等级','变动前岗位工资','变动前薪级','变动前薪级工资','变动前小计',
     '变动后岗位等级','变动后岗位工资','变动后薪级','变动后薪级工资','变动后小计',
     '月增资额','起薪年月'
   ]
   const p24=OFFICIAL_BASIC_SALARY_STANDARDS['2024'].tech.posts['专技11级']
   const g12=OFFICIAL_BASIC_SALARY_STANDARDS['2024'].tech.grades[11]
   const g13=OFFICIAL_BASIC_SALARY_STANDARDS['2024'].tech.grades[12]
   const preSub=p24+g12, postSub=p24+g13
   // 变动前岗位工资错1元 + 变动后岗位工资错1元（两侧独立）
   const bothSidesBad=[
     '甲乙','否',
     '专技11级',String(p24+1),'12级',String(g12),String(preSub),
     '专技11级',String(p24+2),'13级',String(g13),String(postSub),
     String(postSub-preSub),'2025.04'
   ]
   const res=calibrateArchiveSalaryRow(bothSidesBad,twoSideHeadings,{templateVerified:true,unitName:'合成高级中学',changeType:'grade_promotion'})
   expect(res.corrections).toHaveLength(2)
   expect(res.corrections).toEqual([
     expect.objectContaining({index:3,value:String(p24)}),
     expect.objectContaining({index:8,value:String(p24)})
   ])
   // 同侧（变动后）岗位工资和薪级工资同时错：同侧2处应拦截，不自动修正该侧
   const sameSideTwoErrors=[
     '甲乙','否',
     '专技11级',String(p24),'12级',String(g12),String(preSub),
     '专技11级',String(p24+2),'13级',String(g13+2),String(postSub),
     String(postSub-preSub),'2025.04'
   ]
   const res2=calibrateArchiveSalaryRow(sameSideTwoErrors,twoSideHeadings,{templateVerified:true,unitName:'合成高级中学',changeType:'grade_promotion'})
   expect(res2.corrections).toEqual([])
 })
 it('表头明确打印义教津贴/义教补贴时优先按义务教育标准校验，且年度晋级变动前兼容工龄减1年跨档',()=>{
   const h=[
     '姓名','工作年限','应计学龄','岗位等级',
     '变动前岗位工资','变动前薪级','变动前薪级工资','变动前义教津贴','变动前义教补贴','变动前小计',
     '变动后岗位工资','变动后薪级','变动后薪级工资','变动后义教津贴','变动后义教补贴','变动后小计',
     '月增资额','起薪年月'
   ]
   const p24=applyRaiseTenPercent(OFFICIAL_BASIC_SALARY_STANDARDS['2024'].tech.posts['专技11级'])
   const g10=applyRaiseTenPercent(OFFICIAL_BASIC_SALARY_STANDARDS['2024'].tech.grades[9])
   const g11=applyRaiseTenPercent(OFFICIAL_BASIC_SALARY_STANDARDS['2024'].tech.grades[10])
   // 变动后 6+4=10年(814)，变动前 5+4=9年(744)，补贴 985；高中基本工资走 tech×1.1，津补贴按表头走义教标准
   const preSub=p24+g10+744+985, postSub=p24+g11+814+985
   const row=['甲乙','6年','4年','专技11级',String(p24),'10级',String(g10),'744','985',String(preSub),String(p24),'11级',String(g11),'814','985',String(postSub),String(postSub-preSub),'2025.01']
   const res=calibrateArchiveSalaryRow(row,h,{templateVerified:true,unitName:'沭阳塘沟高级中学',changeType:'grade_promotion'})
   expect(res.issues).toEqual([])
 })
 it('高级中学专技12级（tech×1.1=1892/2118）配义教津补贴不误改为管理9级，见习试用印在岗位工资列不误改为技工3级',()=>{
   const h=[
     '姓名','应计学龄',
     '变动前岗位等级','变动前岗位工资','变动前薪级','变动前薪级工资','变动前义教津贴','变动前义教补贴','变动前小计',
     '变动后岗位等级','变动后岗位工资','变动后薪级','变动后薪级工资','变动后义教津贴','变动后义教补贴','变动后小计',
     '月增资额','起薪年月'
   ]
   // 2023.09 新进定级（25列无工作年限列）：变动前 见习试用 2134，变动后 专技12级 1892（tech×1.1）、7级 583、义教津贴 705、义教补贴 985
   const row=['甲乙','4年','见习试用','2134','','-','578','985','3697','专技12级','1892','7级','583','705','985','4165','468','2023.09']
   const res=calibrateArchiveSalaryRow(row,h,{templateVerified:true,unitName:'沭阳塘沟高级中学',changeType:'probation_regular'})
   expect(res.issues).toEqual([])
   expect(res.corrections).toEqual([])
 })
 it('新进定级表无工作年限列时按 1+应计学龄 校验义教津贴，应计学龄为 -- 按 0 计算',()=>{
   const h=[
     '姓名','应计学龄','变动后岗位等级','变动后岗位工资','变动后薪级','变动后薪级工资','变动后义教津贴','变动后义教补贴','变动后小计','起薪年月'
   ]
   const p24=applyRaiseTenPercent(OFFICIAL_BASIC_SALARY_STANDARDS['2024'].tech.posts['专技12级'])
   const g5=applyRaiseTenPercent(OFFICIAL_BASIC_SALARY_STANDARDS['2024'].tech.grades[4])
   const row=['甲乙','4年','专技12级',String(p24),'5级',String(g5),'705','985',String(p24+g5+705+985),'2025.09']
   expect(calibrateArchiveSalaryRow(row,h,{templateVerified:true,unitName:'沭阳塘沟高级中学',changeType:'probation_regular'}).issues).toEqual([])
 })
 it('跨年起薪（12月审批次年1月起薪）变动后义教津贴允许按跨年后工龄进档',()=>{
   const h=[
     '姓名','工作年限','应计学龄',
     '变动前岗位等级','变动前岗位工资','变动前薪级','变动前薪级工资','变动前义教津贴','变动前义教补贴','变动前小计',
     '变动后岗位等级','变动后岗位工资','变动后薪级','变动后薪级工资','变动后义教津贴','变动后义教补贴','变动后小计',
     '月增资额','起薪年月'
   ]
   const row=['甲乙','3年','6年','专技12级','1892','12级','842','705','985','4424','专技10级','2134','12级','842','882','985','4843','419','2024.01']
   const res=calibrateArchiveSalaryRow(row,h,{templateVerified:true,unitName:'沭阳塘沟高级中学',changeType:'post_appointment',approvalDate:'2023-12-01'})
   expect(res.issues).toEqual([])
 })
 it('津补贴错认成非数字脏字（如 70E）且满足唯一标准+小计闭环时自动反推修正',()=>{
   const h=[
     '姓名','工作年限','应计学龄','岗位等级',
     '变动前岗位工资','变动前薪级','变动前薪级工资','变动前义教津贴','变动前义教补贴','变动前小计',
     '变动后岗位工资','变动后薪级','变动后薪级工资','变动后义教津贴','变动后义教补贴','变动后小计',
     '月增资额','起薪年月'
   ]
   const row=['甲乙','4年','4年','专技12级','1892','8级','624','705','985','4206','1892','9级','676','70E','985','4258','52','2022.01']
   const res=calibrateArchiveSalaryRow(row,h,{templateVerified:true,unitName:'沭阳塘沟高级中学',changeType:'grade_promotion'})
   expect(res.corrections).toEqual([expect.objectContaining({index:13,previous:'70E',value:'705'})])
 })
 it('23列无岗位等级的新进定级表，变动前见习期空薪级且其余项等于小计时不误报必填缺失',()=>{
   const h=[
     '姓名','应计学龄',
     '变动前小计','变动前岗位工资','变动前薪级','变动前薪级工资','变动前义教津贴','变动前义教补贴',
     '变动后小计','变动后岗位工资','变动后薪级','变动后薪级工资','变动后义教津贴','变动后义教补贴',
     '月增资额','起薪年月'
   ]
   const row=['甲乙','4年','3961','2398','！','！','578','985','4464','2118','7级','656','705','985','503','2025.09']
   const res=calibrateArchiveSalaryRow(row,h,{templateVerified:true,unitName:'沭阳塘沟高级中学',changeType:'probation_regular'})
   expect(res.issues.filter(i=>i.kind!=='context_missing')).toEqual([])
 })
})
