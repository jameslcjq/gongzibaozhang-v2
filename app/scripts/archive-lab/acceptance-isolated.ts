import {readFileSync,copyFileSync,existsSync,lstatSync,mkdirSync,realpathSync,writeFileSync,appendFileSync} from 'node:fs'
import {resolve,join,relative,isAbsolute} from 'node:path'
import {createRequire} from 'node:module'
import {runArchivePageOcr,closeArchiveOcrPersistentWorkers,resolveArchiveOcrRuntime} from '../../src/main/services/archiveOcrService'
import {getEnrichedArchivePageDetail,autoMatchArchivePageRows} from '../../src/main/services/archiveAutoMatchService'
import {getArchivePageBusinessYear,listArchiveBatches} from '../../src/main/services/archiveService'
import {checkArchiveArithmetic} from '../../src/shared/archiveArithmetic'
import {getArchiveBatchPublishState} from '../../src/main/services/archivePublishService'

async function main(){
 const [scratchArg, snapshotArg, originalsArg, workerArg, sqliteArg, priorFailedReportArg]=process.argv.slice(2)
 if(!sqliteArg||!priorFailedReportArg)throw Error('Usage: isolated-archive-acceptance.cjs <scratch> <snapshot.sqlite> <copied-originals-root> <worker.exe> <better-sqlite3-package-dir> <previous-finished-driver-summary-to-retry-failures-only>')
 const scratch=realpathSync(scratchArg)
 const inside=(p:string)=>{const x=realpathSync(p),r=relative(scratch,x);if(!r||r.startsWith('..')||isAbsolute(r)||lstatSync(p).isSymbolicLink())throw Error('Path outside isolated scratch');return x}
 if(!/archive[-_ ]?acceptance|工资档案.*验收/i.test(scratch)||/(?:^|[\\/])gzbz(?:[\\/]|$)/i.test(scratch))throw Error('Use explicitly named independent archive-acceptance scratch, not instance data')
 const snapshot=inside(snapshotArg), originals=inside(originalsArg)
  const priorReport=priorFailedReportArg?JSON.parse(readFileSync(inside(priorFailedReportArg),'utf8')):null
 if(priorReport&&(!priorReport.endedAt||priorReport.integrity!=='ok'||!Array.isArray(priorReport.attempts)))throw Error('The prior acceptance must be completed before selecting failed pages')
 const priorFailed=priorReport?new Set<string>(priorReport.attempts.filter((a:any)=>a.status==='failed').map((a:any)=>String(a.pageId))):null
 const worker=realpathSync(workerArg)
 if(!/archive-ocr-worker\.exe$/i.test(worker))throw Error('Expected packaged worker')
 const runtime=resolveArchiveOcrRuntime({executablePath:worker,runtimeSource:'env'})
 if(!runtime?.persistentProtocol)throw Error('Packaged worker persistent protocol marker is not valid; refusing one-shot fallback')
 if(existsSync(snapshot+'-wal')||existsSync(snapshot+'-shm'))throw Error('Expected completed SQLite backup snapshot, not live DB')
 const out=join(scratch,'candidate-2.7.19-result')
 if(existsSync(out))throw Error('Result directory already exists; choose a new scratch')
 mkdirSync(out); const dbPath=join(out,'candidate.sqlite');copyFileSync(snapshot,dbPath)
 const requireNative=createRequire(join(scratch,'isolated-runtime.cjs'));const Sqlite=requireNative(realpathSync(sqliteArg))
 const db=new Sqlite(dbPath)
 const forbidden=['D:\\laojiu\\gzbz']
 const actor='隔离验收'
 const jsonPath=join(out,'summary.json'),log=join(out,'progress.jsonl')
 let report:any={startedAt:new Date().toISOString(),persistentProtocol:runtime.persistentProtocol,mode:priorFailed?'prior_failed_only':'all_pages',before:null,after:null,success:0,failed:0,protectedHumanPages:0,attempts:[]}
 const units=db.prepare('SELECT unit_id,unit_key FROM archive_units').all() as {unit_id:string;unit_key:string}[]
 const pages=db.prepare('SELECT unit_id,page_id,batch_id,page_no FROM archive_pages ORDER BY unit_id,batch_id,page_no').all() as {unit_id:string;page_id:string;batch_id:string;page_no:number}[]
 const selected=priorFailed?pages.filter(p=>priorFailed.has(p.page_id)):pages
 if(priorFailed&&selected.length!==priorFailed.size)throw Error('Prior failed-page IDs do not match the copied candidate snapshot')
 if(priorReport&&(Number(priorReport.after?.pages)!==pages.length||Number(priorReport.failed)!==priorFailed?.size||
    Number(priorReport.success)+Number(priorReport.failed)+Number(priorReport.protectedHumanPages)!==pages.length))
  throw Error('Previous acceptance is incomplete or does not describe all copied pages')
 report.selectedPages=selected.length
 report.notSelectedPages=pages.length-selected.length
 const latestRun=(p:{unit_id:string;page_id:string})=>(db.prepare('SELECT run_id FROM archive_runs WHERE unit_id=? AND page_id=? ORDER BY rowid DESC LIMIT 1').get(p.unit_id,p.page_id) as {run_id:string}|undefined)?.run_id??null
 const initialRuns=new Map(pages.map(p=>[p.page_id,latestRun(p)]))
 const priorSuccessIds=new Set<string>(priorReport?.attempts.filter((a:any)=>a.status==='succeeded').map((a:any)=>String(a.pageId))??[])
 if(priorReport){
  report.firstPass={success:Number(priorReport.success??0),failed:Number(priorReport.failed??0),protectedHumanPages:Number(priorReport.protectedHumanPages??0),attempts:priorReport.attempts.map((a:any)=>({pageId:String(a.pageId),status:String(a.status)}))}
 }
 const summary=()=>{
  const stats:any={pages:pages.length,recognized:0,unrecognized:0,verified:0,unknownLayout:0,yearUnknown:0,rows:0,matched:0,unmatched:0,duplicate:0,voidSuspected:0,standardMismatch:0,requiredMissing:0,automaticCorrections:0,arithmeticConflict:0}
  for(const p of pages){
   const u=units.find(u=>u.unit_id===p.unit_id)!
   const d=getEnrichedArchivePageDetail(db,p.unit_id,p.page_id,u.unit_key)
   if(d.runs.length)stats.recognized++;else stats.unrecognized++
   if(d.layoutMeta?.templateVerified===true)stats.verified++;else if(d.runs.length)stats.unknownLayout++
   if(!getArchivePageBusinessYear(db,p.unit_id,p.page_id))stats.yearUnknown++
   for(const r of d.rows.filter(r=>r.runId===d.runs.at(-1)?.runId)){
    stats.rows++; if(r.matchStatus==='ready')stats.matched++
    if(r.matchStatus==='unmatched')stats.unmatched++
    if(r.matchStatus==='duplicate_name')stats.duplicate++
    if(r.matchStatus==='suspected_void')stats.voidSuspected++
    if(d.layoutMeta?.templateVerified===true&&checkArchiveArithmetic(r.latestRevision?.reviewedCells??r.rawCells,d.layoutMeta.headings).conflict)stats.arithmeticConflict++
    if(r.calibration?.issues.some(i=>i.kind==='standard_mismatch'))stats.standardMismatch++
    if(r.calibration?.issues.some(i=>i.kind==='required_missing'||i.kind==='context_missing'))stats.requiredMissing++
    if(r.latestRevision&&/^OCR(?:标准双向|双重算式)核验/.test(r.latestRevision.reviewer)&&JSON.stringify(r.latestRevision.reviewedCells)!==JSON.stringify(r.rawCells))stats.automaticCorrections++
   }
  }
  const issueCounts:Record<string,number>={}, issuePages:Record<string,Set<string>>={}
  // Reproduce the actual UI year gate: only a recognized page with pageYears
  // containing 0 contributes a year-specific TODO, never an unprocessed page again.
  const recognizedPages=new Set(pages.filter(p=>db.prepare('SELECT 1 FROM archive_runs WHERE unit_id=? AND page_id=? LIMIT 1').get(p.unit_id,p.page_id)).map(p=>p.unit_id+'\0'+p.page_id))
  const yearPages=new Set<string>()
  for(const u of units)for(const b of listArchiveBatches(db,u.unit_id))for(const [id,years] of Object.entries(b.pageYears??{})){
    if(recognizedPages.has(u.unit_id+'\0'+id)&&years.includes(0))yearPages.add(u.unit_id+'\0'+id)
  }
  const batches=new Map(pages.map(p=>[p.unit_id+'\0'+p.batch_id,p]))
  for(const p of batches.values()){
    const u=units.find(u=>u.unit_id===p.unit_id)!
    const state=getArchiveBatchPublishState(db,p.unit_id,p.batch_id,u.unit_key)
    for(const issue of state.issues){
      issueCounts[issue.kind]=(issueCounts[issue.kind]??0)+1
      ;(issuePages[issue.kind]??=new Set()).add(p.unit_id+'\0'+issue.pageId)
    }
  }
  stats.todoByKind=issueCounts
  stats.todoAffectedPagesByKind=Object.fromEntries(Object.entries(issuePages).map(([k,v])=>[k,v.size]))
  stats.todoCount=Object.values(issueCounts).reduce((a,b)=>a+b,0)
  stats.yearUnknownIncludingUnrecognized=stats.yearUnknown
  stats.yearUnknown=yearPages.size
  stats.todoCountIncludingUnconfirmedYear=stats.todoCount+stats.yearUnknown
  stats.todoAffectedPagesIncludingUnconfirmedYear=new Set([...Object.values(issuePages).flatMap(s=>[...s]),...yearPages]).size
  return stats
 }
 try{
  db.pragma('foreign_keys=ON')
  if(db.pragma('integrity_check',{simple:true})!=='ok')throw Error('Snapshot integrity failed')
  report.before=summary();writeFileSync(jsonPath,JSON.stringify(report,null,2))
  const protectedPages=new Set<string>()
  for(const p of selected){
   const u=units.find(u=>u.unit_id===p.unit_id)!
   const t=Date.now()
   const detail=getEnrichedArchivePageDetail(db,p.unit_id,p.page_id,u.unit_key)
   const previousRun=detail.runs.at(-1)?.runId??null
   const actualRun=()=>((db.prepare('SELECT run_id FROM archive_runs WHERE unit_id=? AND page_id=? ORDER BY rowid DESC LIMIT 1').get(p.unit_id,p.page_id) as {run_id:string}|undefined)?.run_id??null)
   const hadPreviousRun=Boolean(previousRun)
   const decisions=db.prepare("SELECT payload_json FROM archive_jobs WHERE unit_id=? AND target_ref=? ORDER BY rowid DESC LIMIT 1").get(p.unit_id,'row-decisions:'+p.page_id) as {payload_json:string}|undefined
   if(decisions&&Object.values(JSON.parse(decisions.payload_json).decisions??{}).some((v:any)=>v?.manualTeacherKey||v?.localOnly||v?.dismissedSuspectedVoid)||detail.rows.some(r=>r.runId===detail.runs.at(-1)?.runId&&r.latestRevision&&!/^OCR(?:标准双向|双重算式)核验/.test(r.latestRevision.reviewer)&&JSON.stringify(r.latestRevision.reviewedCells)!==JSON.stringify(r.rawCells))){
    protectedPages.add(p.page_id);report.protectedHumanPages++;
    report.attempts.push({pageId:p.page_id,pageNo:p.page_no,status:'protected_human',hadPreviousRun,ocrNewRun:false,elapsedMs:Date.now()-t})
    appendFileSync(log,JSON.stringify(report.attempts.at(-1))+'\n')
    writeFileSync(jsonPath,JSON.stringify(report,null,2))
    continue
   }
   try{
    await runArchivePageOcr(db,originals,{unitId:p.unit_id,pageId:p.page_id,actor,forbiddenRoots:forbidden,runtimeOverride:runtime})
    autoMatchArchivePageRows(db,p.unit_id,p.page_id,u.unit_key,actor)
    report.success++
    report.attempts.push({pageId:p.page_id,pageNo:p.page_no,status:'succeeded',hadPreviousRun,ocrNewRun:Boolean(actualRun()&&actualRun()!==previousRun),elapsedMs:Date.now()-t})
   }catch(e){
    report.failed++;report.attempts.push({pageId:p.page_id,pageNo:p.page_no,status:'failed',hadPreviousRun,ocrNewRun:Boolean(actualRun()&&actualRun()!==previousRun),elapsedMs:Date.now()-t,error:String(e instanceof Error?e.message:e).slice(0,300)})
   }
   appendFileSync(log,JSON.stringify(report.attempts.at(-1))+'\n')
   writeFileSync(jsonPath,JSON.stringify(report,null,2))
  }
  report.after=summary()
  const unselectedUnchanged=pages.filter(p=>priorFailed&&!priorFailed.has(p.page_id)&&latestRun(p)===initialRuns.get(p.page_id)).length
  const successfulUnchanged=pages.filter(p=>priorSuccessIds.has(p.page_id)&&latestRun(p)===initialRuns.get(p.page_id)&&Boolean(initialRuns.get(p.page_id))).length
  report.preservedPriorSuccessfulRuns=successfulUnchanged
  report.preservedUnselectedRuns=unselectedUnchanged
  if(priorFailed&&(unselectedUnchanged!==report.notSelectedPages||successfulUnchanged!==priorSuccessIds.size))throw Error('Unexpected change to a previously successful/unselected page run')
  const newRunCount=report.attempts.filter((a:any)=>a.ocrNewRun===true).length
  report.reconciliation={firstPassSuccess:report.firstPass?.success??0,firstPassFailed:report.firstPass?.failed??0,selectedForRetry:priorReport?selected.length:0,secondPassSuccess:priorReport?report.success:0,secondPassNewOcrRuns:priorReport?newRunCount:0,newOcrRunsThisPass:newRunCount,remainingPipelineFailed:priorReport?selected.length-report.success:report.failed,remainingOcrWithoutNewRun:selected.length-newRunCount,failedThisPassWithOldRun:report.attempts.filter((a:any)=>a.status==='failed'&&!a.ocrNewRun&&a.hadPreviousRun).length,failedThisPassWithoutOldRun:report.attempts.filter((a:any)=>a.status==='failed'&&!a.ocrNewRun&&!a.hadPreviousRun).length,matchingStageFailedAfterNewOcr:report.attempts.filter((a:any)=>a.status==='failed'&&a.ocrNewRun).length,protectedHumanPages:report.protectedHumanPages}
  report.endedAt=new Date().toISOString();report.integrity=db.pragma('integrity_check',{simple:true})
  writeFileSync(jsonPath,JSON.stringify(report,null,2))
 }finally{closeArchiveOcrPersistentWorkers();db.close()}
}
main().catch(e=>{console.error(e);process.exitCode=1})
