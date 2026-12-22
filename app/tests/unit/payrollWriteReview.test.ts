import {createHash} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {beforeEach,afterEach,it,expect,vi} from 'vitest'
const state=vi.hoisted(()=>({db:undefined as DatabaseSync|undefined,unit:'虚构单位',sealed:false,fail:false,root:'',fields:[] as string[]}))
vi.mock('../../src/main/services/unitSettings',()=>({readUnitSettings:async()=>({unitFullName:state.unit})}))
vi.mock('../../src/main/config/paths',()=>({getDataPath:()=>{throw Error('禁止访问业务路径')}}))
vi.mock('../../src/main/services/restoreMarker',()=>({readLastBusinessRestoreAt:()=>null}))
vi.mock('../../src/main/db/connection',()=>({getDatabase:async()=>state.db,all:async(_:unknown,sql:string,args:unknown[]=[])=>state.db!.prepare(sql).all(...args as []),run:async(_:unknown,sql:string,args:unknown[]=[])=>{if(state.fail&&sql.startsWith('UPDATE "在职工资"')&&args.at(-1)===2)throw Error('模拟第二行写入失败');state.db!.prepare(sql).run(...args as [])}}))
vi.mock('../../src/main/db/schema',()=>({quoteIdentifier:(s:string)=>'"'+s+'"',getWorksheetLocalColumns:()=>state.fields.map(name=>({columnName:name,field:{name}}))}))
vi.mock('../../src/main/services/worksheetTable',()=>({getWorksheetByName:(name:string)=>({name,fields:state.fields.map(name=>({name}))}),tableNameOf:(s:{name:string})=>'"'+s.name+'"',findColumnByName:(_:unknown,name:string)=>name}))
vi.mock('../../src/main/services/monthly-payroll/monthlyPayrollSettings',()=>({readMonthlyPayrollSettings:async()=>({taxField:'补扣工资'}),inactiveMonthlyPayrollTaxField:()=> '当月个人所得税'}))
vi.mock('../../src/main/services/monthly-payroll/monthlyPayrollIdentityAliases',()=>({readConfirmedIdentityAliasMap:async()=>new Map()}))
vi.mock('../../src/main/services/monthly-payroll/salaryImportScope',()=>({rememberSalaryImportScope:async()=>{}}))
vi.mock('../../src/main/services/monthly-payroll/invalidateWorksheetPayrollRuns',()=>({invalidateWorksheetPayrollRuns:async()=>state.db!.exec('UPDATE flags SET outdated=1')}))
vi.mock('../../src/main/services/payrollWriteSnapshot',()=>({readSocialBaseTargetSnapshot:async()=>({fingerprint:JSON.stringify([state.unit,state.sealed,state.db!.prepare('SELECT * FROM "在职工资" ORDER BY id').all()]),period:{year:2026,month:10},sealed:state.sealed})}))
import {applyTaxAndRecomputeIntegratedActive,PayrollWriteReviewRequired,payrollReviewSourceHash,capturePayrollReviewSources} from '../../src/main/services/monthly-payroll/integratedPayroll'
import {integratedActivePayFields,integratedActiveInsuranceFields,integratedActiveExtraDeductionFields} from '../../src/main/services/monthly-payroll/integratedPayrollRules'
import type {MonthlyPayrollWorkflowInput,PayrollWriteReview} from '../../src/shared/types'
let input:MonthlyPayrollWorkflowInput
beforeEach(()=>{
 state.db=new DatabaseSync(':memory:');state.unit='虚构单位';state.sealed=false;state.fail=false;state.root=mkdtempSync(join(tmpdir(),'payroll-review-test-'))
 state.fields=[...new Set(['姓名','证件号码','工资批次编码',...integratedActivePayFields,...integratedActiveInsuranceFields,...integratedActiveExtraDeductionFields,'补扣工资','当月个人所得税','应发工资','代扣工资','代扣合计','实发合计'])]
 state.db.exec('CREATE TABLE "在职工资"(id INTEGER PRIMARY KEY,'+state.fields.map(f=>'"'+f+'" TEXT').join(',')+',md_updated_at TEXT);CREATE TABLE operation_batches(id INTEGER PRIMARY KEY, kind TEXT, meta_json TEXT);CREATE TABLE flags(outdated INTEGER);INSERT INTO flags VALUES(0)')
 for(let id=1;id<=60;id++)state.db.prepare('INSERT INTO "在职工资"(id,"姓名","证件号码","工资批次编码","岗位工资","补扣工资","应发工资","代扣工资","代扣合计","实发合计") VALUES(?,?,?,?,1000,20,1000,20,0,980)').run(id,'虚构'+Math.ceil(id/2),'ID'+Math.ceil(id/2),id%2?'001':'002')
 const path=join(state.root,'tax.txt');writeFileSync(path,'synthetic source');input={year:2026,month:10,taxWorkbookPath:path,dataSourceMode:'integrated'}
})
afterEach(()=>{state.db?.close();rmSync(state.root,{recursive:true,force:true})})
const taxes=()=>Object.fromEntries(Array.from({length:30},(_,i)=>['ID'+(i+1),100]))
const rows=()=>state.db!.prepare('SELECT * FROM "在职工资" ORDER BY id').all()
const apply=(token?:string)=>applyTaxAndRecomputeIntegratedActive(taxes(),{clearTaxWhenMissing:false},{},{input:{...input,payrollReviewToken:token},sourceHash:payrollReviewSourceHash(input)})
async function preview():Promise<PayrollWriteReview>{try{await apply();throw Error('没有预览')}catch(e){expect(e).toBeInstanceOf(PayrollWriteReviewRequired);return (e as PayrollWriteReviewRequired).preview}}
it('R-GZ-20261018-DIFF: 预览零写入，完整列出60行全部批次清零与合计，确认原子写入',async()=>{
 const before=rows();const p=await preview();expect(rows()).toEqual(before)
 expect(new Set(p.rows.map(r=>r.idCard+'|'+r.batchCode)).size).toBe(60)
 expect(p.rows.some(r=>r.batchCode==='002'&&r.fieldName==='补扣工资'&&r.newValue===0)).toBe(true)
 expect(p.rows.some(r=>r.fieldName==='实发合计')).toBe(true)
 await apply(p.token);expect(Number(state.db!.prepare('SELECT "补扣工资" AS tax FROM "在职工资" WHERE id=1').get()!.tax)).toBe(100)
 expect(state.db!.prepare('SELECT outdated FROM flags').get()!.outdated).toBe(1)
})
it.each(['unit','sealed','row','file'])('R-GZ-20261018-DIFF: %s变化拒绝旧确认且零写入',async kind=>{
 const p=await preview();if(kind==='unit')state.unit='另一单位';if(kind==='sealed')state.sealed=true;if(kind==='row')state.db!.exec('UPDATE "在职工资" SET "岗位工资"=2000 WHERE id=1');if(kind==='file')writeFileSync(input.taxWorkbookPath!,'changed')
 const before=rows();await expect(apply(p.token)).rejects.toThrow(/变化|封存/);expect(rows()).toEqual(before)
})
it('R-GZ-20261018-DIFF: 中间写入失败整批回滚',async()=>{const p=await preview(),before=rows();state.fail=true;await expect(apply(p.token)).rejects.toThrow('第二行');expect(rows()).toEqual(before);expect(state.db!.prepare('SELECT outdated FROM flags').get()!.outdated).toBe(0)})
it('R-GZ-20261018-DIFF: 无预览旧入口不能写外部税，纯月结重算仍可用',async()=>{const before=rows();await expect(applyTaxAndRecomputeIntegratedActive(taxes())).rejects.toThrow('预览');expect(rows()).toEqual(before);await applyTaxAndRecomputeIntegratedActive({});expect(rows()).toEqual(before)})

it('R-GZ-20261018-DIFF 已使用 token 与现已无差异的过期确认均拒绝', async () => {
  const first = await preview()
  await apply(first.token)
  const saved = rows()
  await expect(apply(first.token)).rejects.toThrow(/变化|预览/)
  expect(rows()).toEqual(saved)
  state.db!.exec('UPDATE "在职工资" SET "补扣工资"=20 WHERE id=1')
  const stale = await preview()
  state.db!.exec('UPDATE "在职工资" SET "补扣工资"=100 WHERE id=1')
  const matched = rows()
  await expect(apply(stale.token)).rejects.toThrow(/变化|预览/)
  expect(rows()).toEqual(matched)
})
it('R-GZ-20261018-DIFF 保险、公积金、个税与最终合计一次完整确认，预览零写入', async () => {
  state.db!.exec('UPDATE "在职工资" SET "养老保险缴费"=30,"公积金"=10 WHERE id IN (1,2)')
  const plan = { manual: [], identityReviews: [], changes: [
    { worksheetName:'在职工资',idCard:'ID1',name:'虚构1',fieldName:'养老保险缴费',sourceValue:80,targetValue:60,batchCode:'001',reason:'核定',updates:[{rowId:1,value:80},{rowId:2,value:0}] },
    { worksheetName:'在职工资',idCard:'ID1',name:'虚构1',fieldName:'公积金',sourceValue:50,targetValue:20,batchCode:'001',reason:'核定',updates:[{rowId:1,value:50},{rowId:2,value:0}] }
  ]}
  const write = (token?:string) => applyTaxAndRecomputeIntegratedActive(taxes(),{clearTaxWhenMissing:false},{},{input:{...input,payrollReviewToken:token},sourceHash:payrollReviewSourceHash(input),activeWriteBackPlan:plan})
  const before = rows()
  let review: PayrollWriteReview | undefined
  try { await write() } catch(error) {
    expect(error).toBeInstanceOf(PayrollWriteReviewRequired)
    review = (error as PayrollWriteReviewRequired).preview
  }
  expect(review).toBeDefined()
  expect(rows()).toEqual(before)
  expect(review!.rows).toEqual(expect.arrayContaining([
    expect.objectContaining({idCard:'ID1',batchCode:'002',fieldName:'养老保险缴费',oldValue:30,newValue:0}),
    expect.objectContaining({idCard:'ID1',batchCode:'001',fieldName:'公积金',oldValue:10,newValue:50}),
    expect.objectContaining({idCard:'ID1',batchCode:'001',fieldName:'实发合计',newValue:770})
  ]))
  await write(review!.token)
  expect(state.db!.prepare('SELECT CAST("养老保险缴费" AS REAL) AS insurance,CAST("公积金" AS REAL) AS housing,CAST("实发合计" AS REAL) AS net FROM "在职工资" WHERE id=1').get()).toEqual({insurance:80,housing:50,net:770})
})
it('R-GZ-20261018-DIFF 已有独立业务写入时低层确认入口拒绝并释放', async () => {
  const { withBusinessOperation } = await import('../../src/main/services/businessOperationGate')
  let release!: () => void
  const busy = withBusinessOperation(() => new Promise<void>(resolve => { release = resolve }))
  await expect(apply()).rejects.toThrow('其他业务操作')
  release(); await busy
  await expect(preview()).resolves.toHaveProperty('token')
})

it('R-GZ-20261018-DIFF 纯重算标志优先，不能用混合参数绕过个税确认', async () => {
  const before=rows()
  await applyTaxAndRecomputeIntegratedActive(taxes(),{preserveExistingTaxField:true,recomputeBackpayInTaxCol:true})
  expect(rows()).toEqual(before)
})
it('R-GZ-20261018-DIFF 其他工资显式来源合计不会被旧分项覆盖', async () => {
  state.fields.push('应发工资小计')
  state.db!.exec('ALTER TABLE "在职工资" ADD COLUMN "应发工资小计" TEXT')
  state.db!.exec('CREATE TABLE "其他工资"(id INTEGER PRIMARY KEY,'+state.fields.map(f=>'"'+f+'" TEXT').join(',')+',md_updated_at TEXT)')
  state.db!.exec('INSERT INTO "其他工资"(id,"姓名","证件号码","工资批次编码","住房补贴","应发工资小计","实发合计") VALUES(1,\'虚构遗补\',\'OTHER1\',\'001\',100,100,100)')
  const plan={manual:[],identityReviews:[],changes:['应发工资小计','实发合计'].map(fieldName=>({worksheetName:'其他工资',idCard:'OTHER1',name:'虚构遗补',fieldName,sourceValue:200,targetValue:100,batchCode:'001',reason:'来源',updates:[{rowId:1,value:200}]}))}
  const write=(token?:string)=>applyTaxAndRecomputeIntegratedActive({}, {preserveExistingTaxField:true},{},{input:{...input,payrollReviewToken:token},sourceHash:payrollReviewSourceHash(input),activeWriteBackPlan:plan})
  let review:PayrollWriteReview|undefined
  try{await write()}catch(error){expect(error).toBeInstanceOf(PayrollWriteReviewRequired);review=(error as PayrollWriteReviewRequired).preview}
  expect(review?.rows.filter(row=>row.idCard==='OTHER1')).toHaveLength(2)
  expect(state.db!.prepare('SELECT "实发合计" AS net FROM "其他工资"').get()!.net).toBe('100')
  await write(review!.token)
  expect(Number(state.db!.prepare('SELECT "实发合计" AS net FROM "其他工资"').get()!.net)).toBe(200)
})

// R-GZ-20261020: 保险分类仅改变解释，不减少原代扣，不用零税额冲掉补缴。
it('已确认保险补缴在明确零税额、重复生成和月结纯重算中原样保留', async () => {
  const fixture = (await import('../fixtures/payroll-deduction-classification.json')).default
  for (const field of ['业务年度','月份']) {
    state.fields.push(field); state.db!.exec('ALTER TABLE "在职工资" ADD COLUMN "'+field+'" TEXT')
  }
  state.db!.exec('DELETE FROM "在职工资"')
  const entry=fixture.entries[0]
  state.db!.prepare('INSERT INTO "在职工资"(id,"姓名","证件号码","工资批次编码","业务年度","月份","岗位工资","补扣工资","应发工资","代扣工资","代扣合计","实发合计") VALUES(1,?,?,?,2026,10,1000,95.31,1000,95.31,0,904.69)').run(entry.name,entry.idCard,entry.batchCode)
  state.db!.prepare('INSERT INTO operation_batches(kind,meta_json) VALUES(?,?)').run('monthly-payroll.deduction-classification',JSON.stringify({...fixture,unitName:state.unit}))
  const before=rows()
  await applyTaxAndRecomputeIntegratedActive({[entry.idCard]:0},{},{},{input,sourceHash:payrollReviewSourceHash(input)})
  expect(rows()).toEqual(before)
  await applyTaxAndRecomputeIntegratedActive({}, {preserveExistingTaxField:true})
  expect(rows()).toEqual(before)
  await applyTaxAndRecomputeIntegratedActive({}, {clearTaxWhenMissing:true}, {}, {input,sourceHash:payrollReviewSourceHash(input)})
  expect(rows()).toEqual(before)
  const {loadIntegratedActiveBackpayRows,loadIntegratedActiveAggregates}=await import('../../src/main/services/monthly-payroll/monthlyPayrollDataLoaders')
  const backpay=await loadIntegratedActiveBackpayRows({year:2026,month:10})
  expect(backpay).toHaveLength(1);expect(Number(backpay[0][9])).toBe(0);expect(backpay[0][23]).toBe(-95.31)
  const totals=await loadIntegratedActiveAggregates()
  expect(totals.个税).toBe(0);expect(totals.实发合计).toBe(904.69);expect(totals.insuranceArrears).toEqual(entry.insurance)
  // 原始补扣被改小后，重算、取数两条路径都拒绝。
  state.db!.exec('UPDATE "在职工资" SET "补扣工资"=0 WHERE id=1')
  await expect(loadIntegratedActiveAggregates()).rejects.toThrow('不足')
  await expect(applyTaxAndRecomputeIntegratedActive({})).rejects.toThrow('不足')
})

it('preserves the original review hash and path order while reusing duplicate sources', async () => {
  const source = input.taxWorkbookPath!
  const social = join(state.root, 'social.txt')
  writeFileSync(social, 'synthetic social')
  const merged = { ...input, salaryWorkbookPath: source, socialSecurityWorkbookPath: social }
  const taxSha = createHash('sha256').update('synthetic source').digest('hex')
  const socialSha = createHash('sha256').update('synthetic social').digest('hex')
  const expected = createHash('sha256').update(JSON.stringify([[source,taxSha],[source,taxSha],[social,socialSha]])).digest('hex')
  expect(await capturePayrollReviewSources(merged)).toEqual({ sourceHash: expected, taxSourceSha: taxSha, socialSourceSha: socialSha })
  expect(payrollReviewSourceHash(merged)).toBe(expected)
  writeFileSync(source, 'changed source')
  expect((await capturePayrollReviewSources(merged)).sourceHash).not.toBe(expected)
})
