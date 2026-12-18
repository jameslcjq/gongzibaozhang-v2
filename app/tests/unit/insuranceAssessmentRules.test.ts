import { expect, it } from 'vitest'
import * as XLSX from 'xlsx'
import { parseAssessmentFiles, v7Money, personalMoney } from '../../src/main/services/insuranceAssessmentRules'
import type { AssessmentInput, InsuranceKind } from '../../src/shared/insuranceAssessment'
const id='110101199001010011'
function sample(medicalMode: 'included'|'excluded'|'separate'='excluded'){
  const kinds:InsuranceKind[]=['pension-established','annuity','medical','unemployment',...(medicalMode==='separate'?['major-medical' as const]:[])]
  const input:AssessmentInput={mode:'manual',files:kinds.map(kind=>({path:kind,kind,medicalMode})),employment:'established',batchCode:'',excludedIds:[],action:'normal',historyMonths:[],priorHandlingVerified:false}
  const bytes=new Map(kinds.map(kind=>{
    const book=XLSX.utils.book_new();XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet([['姓名','证件号码','个人应缴费额','费款所属期起','费款所属期止','单位名称'],['虚构人员',id,kind==='major-medical'?5:10,'2026-10','2026-10','虚构学校']]),'明细')
    return [kind,XLSX.write(book,{bookType:'xlsx',type:'buffer'}) as Buffer]
  }))
  return {input,bytes}
}
function edit(bytes:Map<string,Buffer>,kind:string,address:string,value:unknown){const book=XLSX.read(bytes.get(kind)!,{type:'buffer'});book.Sheets['明细'][address]={t:typeof value==='number'?'n':'s',v:value};bytes.set(kind,XLSX.write(book,{bookType:'xlsx',type:'buffer'}))}
it('V7 Double/Int rounding retains binary boundary behavior and rejects unclear personal amounts',()=>{
  expect(v7Money(1.005)).toBe(1);expect(v7Money(-1.125)).toBe(-1.13);expect(v7Money(1.125)).toBe(1.13)
  for(const value of ['',null,'unknown',-10,Infinity,'1e999'])expect(()=>personalMoney(value)).toThrow()
})
it.each([['included',10],['excluded',15],['separate',15]] as const)('medical %s counts five exactly once', (mode,amount)=>{
  const {input,bytes}=sample(mode),parsed=parseAssessmentFiles(input,bytes,'虚构学校','X')
  expect(parsed.blockers).toEqual([]);expect(parsed.people[0].values['医疗保险']).toBe(amount)
})
it('generic payable amount and conflicting unit never become personal deduction',()=>{
  const {input,bytes}=sample();edit(bytes,'medical','C1','应缴费额');edit(bytes,'annuity','F2','别的单位')
  const parsed=parseAssessmentFiles(input,bytes,'虚构学校','X');expect(parsed.blockers.join()).toContain('未明确为个人');expect(parsed.blockers.join()).toContain('来源单位不一致')
})
it('unknown medical mode, missing insurance and multi-month total block',()=>{
  const {input,bytes}=sample();input.files[2].medicalMode='unknown' as any;input.files=input.files.filter(file=>file.kind!=='annuity');edit(bytes,'pension-established','D2','2026-09')
  const parsed=parseAssessmentFiles(input,bytes,'虚构学校','X');expect(parsed.blockers.join()).toContain('含义未明确');expect(parsed.blockers.join()).toContain('跨月金额')
})
it('conflicting pension sources are never added',()=>{
  const {input,bytes}=sample();input.files.push({path:'pension-employee',kind:'pension-employee'});bytes.set('pension-employee',bytes.get('pension-established')!)
  expect(parseAssessmentFiles(input,bytes,'虚构学校','X').blockers.join()).toContain('两类养老')
})
