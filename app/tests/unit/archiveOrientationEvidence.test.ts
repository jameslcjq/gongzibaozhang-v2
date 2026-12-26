import {describe,it,expect} from 'vitest'
import {archiveOrientationEvidence,recognizeArchiveOrientation,classifyOcrRows,ARCHIVE_OCR_EXPECTED_ENGINE_SHA256,type ArchiveOcrWorkerPayload} from '../../src/main/services/archiveOcrService'
type Turn=ArchiveOcrWorkerPayload['turn']
const names=['张三','李四','王五','赵六','陈甲','周乙','郑丙','何丁','林戊','吴己']
function roster(turn:Turn,n:number,columns=26,extraIdentity=false,printedName=false):ArchiveOcrWorkerPayload{
 const rows=Array.from({length:n},(_,i)=>{
  const left=[String(i+1),String(101+i).padStart(5,'0'),...(extraIdentity?['A']:[]),names[i%names.length],i%2?'女':'男','2008.09','18年','4年','本科']
  const money=Array.from({length:columns-left.length-4},(_,j)=>String(1000+j*137+i))
  return [...left,...money,'2024.07','6','2400','']
 })
 const heading=Array.from({length:columns},(_,i)=>'列'+(i+1))
 heading[0]='序号';if(printedName)heading[extraIdentity?3:2]='姓名'
 const xs=Array.from({length:columns+1},(_,i)=>100+i*100)
 return {v:1,job:'synthetic',sha:'a'.repeat(64),engine:ARCHIVE_OCR_EXPECTED_ENGINE_SHA256,turn,angle:0,width:xs.at(-1)!+100,height:1000,xs,bands:rows.map((_,i)=>[300+i*40,340+i*40]),headings:heading,rows,warnings:rows.map(()=> '未知版式'),templateVerified:false}
}
describe('方向有独立证据，不要求工资语义表头全部验证',()=>{
 for(const [n,c] of [[10,25],[1,25],[2,26],[10,26],[1,26],[6,24]] as const){
  it(`真实失败页同结构的合成 ${n}行/${c}列可信方向可保留`,async()=>{
    const p=roster(0,n,c)
    const e=archiveOrientationEvidence(p)
    expect(e.accepted).toBe(true);expect(e.decisive).toBe(true)
    const tried:Turn[]=[]
    const r=await recognizeArchiveOrientation(async turn=>{tried.push(turn);return {...p,turn}})
    expect(r.accepted).toBe(true);expect(tried).toEqual([0]);expect(r.page?.templateVerified).toBe(false)
    const classified=classifyOcrRows(r.page!)
    expect(classified.template).toBe(`unverified-${c}col`)
    expect(classified.rows.map(r=>r.cells)).toEqual(p.rows)
    expect(classified.rows.every(r=>r.kind==='main')).toBe(true)
  })
 }
 it('可变身份栏位置，没有固定列号/物理总列数',()=>{
  const p=roster(0,4,27,true)
  expect(archiveOrientationEvidence(p)).toMatchObject({accepted:true,identityColumn:3,headerAgreement:false})
 })
 it('单行必须具有独立完整身份及金额证据，没有性别/工作年月/年限时拒绝',()=>{
  const p=roster(0,1,25)
  p.rows[0][3]='';p.rows[0][4]='';p.rows[0][5]='';p.rows[0][6]=''
  expect(archiveOrientationEvidence(p).accepted).toBe(false)
 })
 it('两个非决定性方向均有相近证据，不能选第一或旧run',async()=>{
  const p=roster(0,2,25,false,true)
  p.rows.forEach(r=>{r[5]='';r[6]='';r[r.length-4]=''})
  expect(archiveOrientationEvidence(p)).toMatchObject({accepted:true,decisive:false})
  const tried:Turn[]=[]
  const r=await recognizeArchiveOrientation(async turn=>{
   tried.push(turn)
   if(turn===0||turn===2)return {...p,turn}
   return {...p,turn,rows:p.rows.map(row=>row.map(()=>''))}
  })
  expect(tried).toEqual([0,1,2,3]);expect(r.accepted).toBe(false)
  if(!r.accepted)expect(r.message).toContain('多个方向')
 })
 it('只有网格数字或姓名候选无金额，不因未知栏语义而放行',()=>{
  const p=roster(0,4)
  p.rows=p.rows.map(r=>r.map(()=> '1234'))
  expect(archiveOrientationEvidence(p).accepted).toBe(false)
  const q=roster(0,4);q.rows=q.rows.map(r=>r.map((v,i)=>i>7?'':v))
  expect(archiveOrientationEvidence(q).accepted).toBe(false)
 })
 it('首行跨页续行无姓名仍保留，方向取决于本页自己的可信姓名行',()=>{
  const p=roster(0,5)
  p.rows[0]=p.rows[0].map((v,i)=>i<8?'':v);p.warnings[0]='续行 未知版式'
  const evidence=archiveOrientationEvidence(p)
  expect(evidence.accepted).toBe(true)
  const classified=classifyOcrRows(p)
  expect(classified.rows[0].kind).toBe('continuation')
  expect(classified.rows[0].cells).toEqual(p.rows[0])
  expect(classified.rows.slice(1).every(r=>r.kind==='main')).toBe(true)
 })
 it('尾页附带大量预印空白序号行或噪点空行时仍可接受真实行，非工资单仍保持拒绝',()=>{
  const p=roster(0,1,23,false,true)
  const blankNumbered=Array.from({length:10},(_,k)=>Array.from({length:23},(_,j)=>j===0?String(113+k):j===7?'|':''))
  const noiseOnly=Array.from({length:4},()=>Array.from({length:23},(_,j)=>j===5?'—':''))
  const withBlanks:ArchiveOcrWorkerPayload={
   ...p,
   rows:[...p.rows,...blankNumbered,...noiseOnly],
   bands:Array.from({length:15},(_,i)=>[300+i*40,340+i*40]),
   warnings:Array.from({length:15},()=> '未知版式')
  }
  expect(archiveOrientationEvidence(withBlanks).accepted).toBe(true)

  // 纯非工资表（无人员身份标记）即使有空白行也必须拒绝
  const nonSalary:ArchiveOcrWorkerPayload={
   ...withBlanks,
   rows:[Array.from({length:23},(_,j)=>j===0?'1':j===2?'补助明细':''),...blankNumbered,...noiseOnly]
  }
  expect(archiveOrientationEvidence(nonSalary).accepted).toBe(false)
 })
})
