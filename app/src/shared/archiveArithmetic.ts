/** Only independent arithmetic in the printed, verified columns may correct OCR.
 * Keep the raw cells and record the proposed correction as a revision. */
export type ArchiveArithmeticResult={conflict:boolean;correction?:{index:number;value:string};checks:number}

const NON_PERSON_SUMMARY_HAN_RE=/^(?:本页小计|本页小|页小计|本页合计|本页合|人数合计|金额合计|小计|合计|总计|累计)$/

/** 识别表头列号行（1,2,...,N）与本页小计/合计行（含前导符号或跨列拆字），防止混入人员匹配或自动算式修订。 */
export function isArchiveNonPersonRow(cells:readonly string[]):boolean{
 const trimmed=cells.map(c=>String(c??'').trim())
 if(trimmed.length>=8){
  let seqMatches=0
  for(let j=0;j<trimmed.length;j++){
   if(trimmed[j]===String(j+1))seqMatches++
  }
  if(seqMatches>=Math.max(6,Math.floor(trimmed.length/2)))return true
 }
 const headCells=trimmed.slice(0,3)
 const headHan=headCells.join('').replace(/[^\u4e00-\u9fa5]/g,'')
 if(headHan&&NON_PERSON_SUMMARY_HAN_RE.test(headHan))return true
 for(const c of headCells){
  const han=c.replace(/[^\u4e00-\u9fa5]/g,'')
  if(han&&NON_PERSON_SUMMARY_HAN_RE.test(han))return true
 }
 return false
}

function isBlankOrPlaceholder(raw:unknown):boolean{
 const s=String(raw??'').trim()
 return !s||/^[-—–_－=~·•.,，、'’`"!！|｜:：;；]+$/.test(s)
}

function money(v:unknown,component=false):number|null{
 const s=String(v??'').trim().replace(/^[|｜]+\s*|\s*[|｜]+$/g,'').replace(/[,，]/g,'')
 if(component&&/^[-—–]+$/.test(s))return 0
 if(!/^-?\d+(?:\.\d{1,2})?$/.test(s))return null
 const n=Math.round(Number(s)*100)
 return Number.isSafeInteger(n)?n:null
}

export function checkArchiveArithmetic(cells:readonly string[],headings:readonly string[]):ArchiveArithmeticResult{
 if(cells.length!==headings.length||headings.some(h=>/^列\d+$/.test(h)))return {conflict:false,checks:0}
 const idx=(pattern:RegExp)=>headings.findIndex(h=>pattern.test(h))
 const pre=idx(/^变动前小计$/),post=idx(/^变动后小计$/),delta=idx(/^月增资(?:额)?$/)
 const months=idx(/^补发月数$/),back=idx(/^补发金额$/)
 if([pre,post,delta].some(i=>i<0))return {conflict:false,checks:0}
 let malformedComponent=false
 const component=(side:string)=>{
  const ids=headings.map((h,i)=>h.startsWith(side)&&/(岗位工资|薪级工资|见习工资|试用工资|义教津贴[12]?|义教补贴|岗位津贴|生活补贴)$/.test(h)?i:-1).filter(i=>i>=0)
  if(ids.length<2)return null
  const isProbationCol=(i:number)=>/见习工资|试用工资/.test(headings[i])
  const isRegularCore=(i:number)=>/(岗位工资|薪级工资)$/.test(headings[i])
  const hasRegularCore=ids.some(i=>isRegularCore(i)&&money(cells[i])!==null)
  const hasProbationVal=ids.some(i=>isProbationCol(i)&&(money(cells[i])??0)>0)
  const v=ids.map(i=>{
   if(isProbationCol(i)&&hasRegularCore&&isBlankOrPlaceholder(cells[i]))return 0
   if(isRegularCore(i)&&hasProbationVal&&isBlankOrPlaceholder(cells[i]))return 0
   const parsed=money(cells[i],true)
   if(parsed===null&&!isBlankOrPlaceholder(cells[i]))malformedComponent=true
   return parsed
  })
  return v.some(x=>x===null)?null:v.reduce((a,b)=>a!+b!,0) as number
 }
 const p=component('变动前'),a=component('变动后')
 const summaryCols=[pre,post,delta]
 const original=summaryCols.map(i=>money(cells[i]))
 const malformedSummary=summaryCols.map((colIdx,k)=>original[k]===null&&!isBlankOrPlaceholder(cells[colIdx]))
 const m=months>=0&&/^\d{1,3}$/.test(String(cells[months]).trim())?Number(cells[months]):0
 const backpay=back>=0?money(cells[back]):null
 const rules=(v:Array<number|null>)=>{
  const result:boolean[]=[]
  if(p!==null&&v[0]!==null)result.push(v[0]===p)
  if(a!==null&&v[1]!==null)result.push(v[1]===a)
  if(v.every(x=>x!==null))result.push(v[1]!-v[0]===v[2])
  return result
 }
 const before=rules(original)
 const hasMalformed=malformedComponent||malformedSummary.some(Boolean)
 const conflict=before.includes(false)||hasMalformed

 // 恰好一个汇总/增资格含非法字符（如 0 误识为字母 C），且两侧分项与另两格独立双重闭环时，按同等严谨度自动修正。
 const malformedSummaryCount=malformedSummary.filter(Boolean).length
 if(malformedSummaryCount===1&&!malformedComponent&&p!==null&&a!==null&&original.filter(v=>v===null).length===1){
  const badSlot=malformedSummary.findIndex(Boolean)
  const target=[p,a,a-p][badSlot]
  const next=original.slice()
  next[badSlot]=target
  const canCorrectDelta=badSlot!==2||(original[0]===p&&original[1]===a)||(m>0&&backpay!==null&&target*m===backpay)
  if(canCorrectDelta&&rules(next).length===3&&rules(next).every(Boolean)){
   return {conflict:true,checks:3,correction:{index:summaryCols[badSlot],value:String(target/100)}}
  }
 }

 if(!conflict||before.length<3||original.some(v=>v===null)||p===null||a===null)return {conflict,checks:before.length}
 const candidates=[p,a,a-p].flatMap((n,index)=>{
  if(n===original[index])return []
  // 月增资额自动修正：两侧小计均已由各自明细项独立闭环，或有补发金额佐证时均可安全修正。
  if(index===2&&!(original[0]===p&&original[1]===a)&&!(m>0&&backpay!==null&&n*m===backpay))return []
  const next=original.slice();next[index]=n
  return rules(next).length===before.length&&rules(next).every(Boolean)?[{index:summaryCols[index],value:String(n/100)}]:[]
 })
 return {conflict,checks:before.length,correction:candidates.length===1?candidates[0]:undefined}
}
