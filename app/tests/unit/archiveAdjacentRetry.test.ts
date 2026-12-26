import {describe,it,expect} from 'vitest'
import {reuseAdjacentVerifiedHeadings,reuseBatchVerifiedHeadings,type ArchiveOcrWorkerPayload} from '../../src/main/services/archiveOcrService'
const headings=['序号','姓名','起薪年月','变动前小计','变动前岗位等级','变动前岗位工资','变动后小计','变动后岗位等级','变动后岗位工资','月增资额']
const xs=Array.from({length:headings.length+1},(_,i)=>i*100)
const document={title:'2024调整工资标准花名册',changeType:'salary_standard' as const,explicitYear:2024,pageNumber:2,pageTotal:3,approvalDate:'2025-01-11'}
const base:ArchiveOcrWorkerPayload={v:1,job:'synthetic',sha:'a'.repeat(64),engine:'b'.repeat(64),turn:0,angle:0,width:1100,height:700,xs,bands:[[200,240],[240,280]],headings:headings.map((_,i)=>'列'+(i+1)),rows:[['1','甲乙','2024.07','2200','专技11级','1950','2500','专技11级','2145','300'],['2','丙丁','2024.07','2300','专技12级','1925','2600','专技12级','2118','300']],warnings:['未知版式','未知版式'],document,templateVerified:false}
const neighbor={runId:'synthetic',template:'grid',turn:0 as const,angle:0,width:1100,height:700,xs,bands:[[200,240]] as [number,number][],headings,warnings:[],document:{...document,pageNumber:1},templateVerified:true}
describe('已验证相邻印刷页安全重试',()=>{
 it('同文档印刷页码、网格、可靠行类别相符时采用表头，不改原始内容',()=>{
   const r=reuseAdjacentVerifiedHeadings(base,neighbor)
   expect(r.templateVerified).toBe(true);expect(r.headings).toEqual(headings)
   expect(r.rows).toBe(base.rows);expect(r.mergedNameLinks).toEqual([])
 })
 it('相同物理列数但不同文档、缺页、网格不符或字段冲突时拒绝',()=>{
   expect(reuseAdjacentVerifiedHeadings(base,{...neighbor,document:{...neighbor.document,title:'另一份'}})).toBe(base)
   expect(reuseAdjacentVerifiedHeadings(base,{...neighbor,document:{...neighbor.document,pageNumber:4}})).toBe(base)
   expect(reuseAdjacentVerifiedHeadings(base,{...neighbor,xs:xs.map((x,i)=>i===5?x+30:x)})).toBe(base)
   expect(reuseAdjacentVerifiedHeadings({...base,headings:['姓名',...base.headings.slice(1)]},neighbor).templateVerified).toBe(false)
   expect(reuseAdjacentVerifiedHeadings({...base,rows:base.rows.map(r=>r.map(()=>''))},neighbor).templateVerified).toBe(false)
 })
 it('同批次同文档非相邻页或缺印刷页码时允许安全复用，非法页码或不同文档仍拒绝',()=>{
   const page5={...base,document:{...document,pageNumber:5,pageTotal:6}}
   const peer1={...neighbor,document:{...document,pageNumber:1,pageTotal:6}}
   const r1=reuseBatchVerifiedHeadings(page5,peer1)
   expect(r1.templateVerified).toBe(true);expect(r1.headings).toEqual(headings)

   const noPageNo={...base,document:{title:document.title,changeType:document.changeType,explicitYear:2024,approvalDate:document.approvalDate}}
   const r2=reuseBatchVerifiedHeadings(noPageNo,peer1)
   expect(r2.templateVerified).toBe(true);expect(r2.headings).toEqual(headings)

   expect(reuseBatchVerifiedHeadings(base,{...neighbor,document:{...neighbor.document,pageNumber:4}})).toBe(base)
   expect(reuseBatchVerifiedHeadings(base,{...neighbor,document:{...neighbor.document,pageNumber:2}})).toBe(base)
   expect(reuseBatchVerifiedHeadings(base,{...neighbor,document:{...neighbor.document,title:'另一份'}})).toBe(base)
 })
 it('支持单行尾页复用、红章后缀清洗标题比对与四重门控无标题页安全复用',()=>{
   const singleRowLastPage:ArchiveOcrWorkerPayload={
    ...base,
    bands:[[200,240]],
    rows:[base.rows[0]],
    warnings:['未知版式'],
    document:{title:'2024调整工资标准花名册版源和社',changeType:'salary_standard',explicitYear:2024,pageNumber:15,pageTotal:15,approvalDate:'2025-01-11'}
   }
   const peer15={...neighbor,document:{...document,pageNumber:1,pageTotal:15}}
   const rSingle=reuseBatchVerifiedHeadings(singleRowLastPage,peer15)
   expect(rSingle.templateVerified).toBe(true)
   expect(rSingle.headings).toEqual(headings)

   const wideHeadings=['序号','人员编号','姓名','性别','工作时间','工作年限','最高学历','岗位等级','变动前小计','变动前岗位工资','变动前薪级','变动前薪级工资','变动后小计','变动后岗位工资','变动后薪级','变动后薪级工资','月增资额','补发月数','补发金额']
   const wideXs=Array.from({length:wideHeadings.length+1},(_,i)=>i*100)
   const widePeer={
    runId:'peer',template:'grid-19col',turn:0 as const,angle:0,width:2000,height:800,xs:wideXs,bands:[[200,240]] as [number,number][],
    headings:wideHeadings,warnings:[],templateVerified:true,
    document:{title:'事业单位工作人员每年一次晋级花名册',changeType:'grade_promotion' as const,approvalDate:'2024-07-30',backpayEndYm:'2024-07'}
   }
   const wideRows=[
    ['1','001','甲乙','男','2012.09','12年','本科','专技10级','3000','2000','10级','1000','3100','2000','11级','1100','100','7','700'],
    ['2','002','丙丁','女','2015.09','9年','本科','专技11级','2800','1900','9级','900','2900','1900','10级','1000','100','7','700']
   ]
   const croppedOk:ArchiveOcrWorkerPayload={
    v:1,job:'crop',sha:'a'.repeat(64),engine:'b'.repeat(64),turn:0,angle:0,width:2000,height:800,xs:wideXs,
    bands:[[200,240],[240,280]],
    headings:wideHeadings.map((h,i)=>i===11||i===15?`列${i+1}`:h),
    rows:wideRows,warnings:['未知版式',''],templateVerified:false,
    document:{backpayEndYm:'2024-07'}
   }
   const rCropped=reuseBatchVerifiedHeadings(croppedOk,widePeer)
   expect(rCropped.templateVerified).toBe(true)
   expect(rCropped.headings).toEqual(wideHeadings)
   expect(rCropped.document?.title).toBe('事业单位工作人员每年一次晋级花名册')
   expect(rCropped.document?.changeType).toBe('grade_promotion')

   const tooFewHeadings={...croppedOk,headings:wideHeadings.map((h,i)=>i<5?h:`列${i+1}`)}
   expect(reuseBatchVerifiedHeadings(tooFewHeadings,widePeer).templateVerified).toBe(false)
   const diffDate={...croppedOk,document:{backpayEndYm:'2023-07'}}
   expect(reuseBatchVerifiedHeadings(diffDate,widePeer).templateVerified).toBe(false)
 })
})
