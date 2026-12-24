import {describe,it,expect} from 'vitest'
import {reuseAdjacentVerifiedHeadings,type ArchiveOcrWorkerPayload} from '../../src/main/services/archiveOcrService'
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
})
