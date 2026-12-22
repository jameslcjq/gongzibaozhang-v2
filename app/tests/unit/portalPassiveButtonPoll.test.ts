import { describe, it, expect, vi } from 'vitest'
import { passiveButtonTickSource } from '../../src/renderer/src/integration/portalPassiveButtonPoll'
import { buildSalaryQuotaMatchScript } from '../../src/renderer/src/integration/salaryQuotaMatchScript'
import { buildSalarySendReviewScript } from '../../src/renderer/src/integration/salarySendReviewScript'
import { buildSalaryPlanInputScript } from '../../src/renderer/src/integration/salaryPlanInputScript'
import { buildAutoVoucherGenerateScript } from '../../src/renderer/src/integration/autoVoucherGenerateScript'
import { buildAutoVoucherEntryScript } from '../../src/renderer/src/integration/autoVoucherEntryScript'
import { buildVoucherMergeScript } from '../../src/renderer/src/integration/voucherMergeScript'
import { buildVoucherCheckScript } from '../../src/renderer/src/integration/voucherCheckScript'
describe('only passive portal scans are reduced',()=>{
 it('root scans while visible, never scans hidden; same-origin child skips duplicate but retries if top timer absent',()=>{
   const scan=vi.fn(), doc={visibilityState:'visible'}
   const top:any={document:doc,__salaryQuotaMatchTimer:1};top.top=top
   const child:any={document:doc,top}
   top.__laojiuPortalPassiveVisible=false;
   const hiddenHost=top
   const tick=(win:any)=>new Function('document','window','injectButton',`return (${passiveButtonTickSource('injectButton','__salaryQuotaMatchTimer')})()`)(doc,win,scan)
   tick(hiddenHost); expect(scan).toHaveBeenCalledTimes(0)
   top.__laojiuPortalPassiveVisible=true
   tick(top);tick(child);expect(scan).toHaveBeenCalledTimes(1)
   doc.visibilityState='hidden';tick(top);tick(child);expect(scan).toHaveBeenCalledTimes(1)
   doc.visibilityState='visible';delete top.__salaryQuotaMatchTimer;tick(child);expect(scan).toHaveBeenCalledTimes(2)
   const isolated={top:{get document(){throw new Error('cross origin')}}}
   tick(isolated);expect(scan).toHaveBeenCalledTimes(3)
 })
 it('all seven generated scripts retain valid JS; hidden draft application and business actions unchanged',()=>{
   const scripts=[buildVoucherMergeScript({autoStart:false}),buildVoucherCheckScript(),buildAutoVoucherGenerateScript(),buildAutoVoucherEntryScript(),buildSalaryQuotaMatchScript(),buildSalarySendReviewScript(),buildSalaryPlanInputScript()]
   for(const script of scripts)expect(()=>new Function(script)).not.toThrow()
   const plan=scripts[6].replace(/\r\n/g,'\n')
   expect(plan).toContain("if (!passiveTick || (document.visibilityState !== 'hidden' && window.__laojiuPortalPassiveVisible !== false)) injectListButton()\n      applyDraftToBatch()")
   expect(scripts[5]).toContain('if (AUTO_START) return runAutoSendReview')
   expect(scripts[5]).toContain('window.__laojiuSalarySendReviewPassiveTick()')
   expect(scripts[4]).toContain('if (AUTO_START) return start()')
 })
})
