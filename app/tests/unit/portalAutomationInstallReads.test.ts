import { afterEach, describe, expect, it, vi } from 'vitest'
import { usePortalAutomationInstall, type PortalAutomationInstallState } from '../../src/renderer/src/integration/usePortalAutomationInstall'
vi.mock('../../src/renderer/src/integration/voucherMergeScript',()=>({buildVoucherMergeScript:()=> 'merge'}))
vi.mock('../../src/renderer/src/integration/voucherCheckScript',()=>({buildVoucherCheckScript:()=> 'check'}))
vi.mock('../../src/renderer/src/integration/autoVoucherGenerateScript',()=>({buildAutoVoucherGenerateScript:()=> 'generate'}))
vi.mock('../../src/renderer/src/integration/autoVoucherEntryScript',()=>({buildAutoVoucherEntryScript:()=> 'entry'}))
vi.mock('../../src/renderer/src/integration/salaryQuotaMatchScript',()=>({buildSalaryQuotaMatchScript:()=> 'quota'}))
vi.mock('../../src/renderer/src/integration/salarySendReviewScript',()=>({buildSalarySendReviewScript:()=> 'review'}))
vi.mock('../../src/renderer/src/integration/salaryPlanInputScript',()=>({buildSalaryPlanInputScript:()=> 'plan'}))
const success = {ok:true,count:2,totalCount:2,failedCount:0,mainFrameOk:true}
function deferred<T>(){let resolve!:(v:T)=>void;const promise=new Promise<T>(r=>{resolve=r});return{promise,resolve}}
function setup(){
  const state:PortalAutomationInstallState={retryAttempt:0,safetyPassPending:false,running:false,rerun:false,payloadToken:0}
  const api={
    getSalaryQuotaMatchLocalSummary:vi.fn(async()=>({ok:true})),
    getUnitSettings:vi.fn(async()=>({unitFullName:'合成单位',unitImportCode:'T'})),
    getVoucherCheckRuleLibrary:vi.fn(async()=>({})),
    getAutoVoucherGenerateRuleLibrary:vi.fn(async()=>({})),
    getPersonnelExpensePlanPrefill:vi.fn(async()=>({ok:true,rows:[]})),
    execInAllPortalFrames:vi.fn(async()=>success)
  }
  vi.stubGlobal('window',{salaryApi:api,setTimeout,clearTimeout})
  let open=true,allowed=true,active=true
  const wv={getURL:()=>allowed?'https://portal.example/':'https://external.example/',getWebContentsId:()=>7,executeJavaScript:vi.fn(async()=>({}))}
  const webviewMap=new Map([['t',wv]])
  const handlers=usePortalAutomationInstall({webviewMap,portalAutomationInstallState:()=>state,findTabById:()=>open?{id:'t'}:undefined,isBusinessAutomationTab:(tab,url)=>!!tab&&url==='https://portal.example/',isPassiveTabActive:()=>active})
  return {api,state,wv,handlers,setOpen:(v:boolean)=>open=v,setAllowed:(v:boolean)=>allowed=v,setActive:(v:boolean)=>active=v,webviewMap}
}
afterEach(()=>{vi.useRealTimers();vi.unstubAllGlobals();vi.clearAllMocks()})
describe('一体化注入配置版本和页面隔离',()=>{
  it('coalesces local configuration reads and reuses recent payload for several load events',async()=>{
    vi.useFakeTimers()
    const {api,state,handlers}=setup()
    const gate=deferred<{ok:boolean}>()
    api.getSalaryQuotaMatchLocalSummary.mockImplementationOnce(()=>gate.promise)
    const a=handlers.buildPortalAutomationScripts('t'),b=handlers.buildPortalAutomationScripts('t')
    await Promise.resolve()
    expect(api.getSalaryQuotaMatchLocalSummary).toHaveBeenCalledTimes(1)
    expect(api.getUnitSettings).toHaveBeenCalledTimes(1)
    expect(api.getPersonnelExpensePlanPrefill).toHaveBeenCalledTimes(1)
    gate.resolve({ok:true})
    await Promise.all([a,b])
    handlers.schedulePortalAutomationInstall('t',350,true,true)
    handlers.schedulePortalAutomationInstall('t',500,true,true)
    handlers.schedulePortalAutomationInstall('t',900,true,true)
    await vi.advanceTimersByTimeAsync(950)
    expect(api.getSalaryQuotaMatchLocalSummary).toHaveBeenCalledTimes(1)
    expect(api.execInAllPortalFrames).toHaveBeenCalledTimes(7)
    expect(api.execInAllPortalFrames.mock.calls.map(c=>String(c[1]).split('\n').at(-1))).toEqual(['merge','check','generate','entry','quota','review','plan'])
    await vi.advanceTimersByTimeAsync(2000)
    expect(api.getSalaryQuotaMatchLocalSummary).toHaveBeenCalledTimes(1)
    expect(api.execInAllPortalFrames).toHaveBeenCalledTimes(14) // 保留跨 frame safety pass
    handlers.schedulePortalAutomationInstall('t',250,true,true,true)
    await vi.advanceTimersByTimeAsync(500)
    expect(api.execInAllPortalFrames).toHaveBeenCalledTimes(14)
    handlers.schedulePortalAutomationInstall('t',900,true,true) // late frame: no activation shortcut
    await vi.advanceTimersByTimeAsync(950)
    expect(api.execInAllPortalFrames).toHaveBeenCalledTimes(21)
    state.payloadToken++;state.payload=undefined
    await handlers.installPortalAutomationScripts('t')
    expect(api.getSalaryQuotaMatchLocalSummary).toHaveBeenCalledTimes(2)
  })
  it('drops stale payroll configuration when invalidated during read or tab closes',async()=>{
    const {api,state,handlers,setOpen}=setup()
    const gate=deferred<{ok:boolean}>()
    api.getSalaryQuotaMatchLocalSummary.mockImplementationOnce(()=>gate.promise)
    const pending=handlers.installPortalAutomationScripts('t')
    await Promise.resolve()
    state.payloadToken++
    gate.resolve({ok:true})
    await pending
    expect(api.execInAllPortalFrames).not.toHaveBeenCalled()
    expect(state.payload).toBeUndefined()
    const gate2=deferred<{ok:boolean}>()
    api.getSalaryQuotaMatchLocalSummary.mockImplementationOnce(()=>gate2.promise)
    const next=handlers.installPortalAutomationScripts('t')
    setOpen(false);gate2.resolve({ok:true});await next
    expect(api.execInAllPortalFrames).not.toHaveBeenCalled()
  })
  it('sets only passive visibility, serializes rapid tab switches and skips external tabs',async()=>{
    const {api,handlers,setActive,setAllowed}=setup()
    const pending=deferred<typeof success>()
    api.execInAllPortalFrames.mockImplementationOnce(()=>pending.promise)
    setActive(false)
    const a=handlers.refreshPortalPassiveVisibility('t')
    setActive(true)
    const b=handlers.refreshPortalPassiveVisibility('t')
    pending.resolve(success)
    await Promise.all([a,b])
    expect(api.execInAllPortalFrames.mock.calls.map(c=>String(c[1]).match(/window\.__laojiuPortalPassiveVisible = (true|false)/)?.[1])).toEqual(['false','true'])
    // Evaluate out of order: an older hidden marker cannot overwrite a newer active marker.
    const win: Record<string,unknown> = {}
    const [older,latest] = api.execInAllPortalFrames.mock.calls.map(c=>String(c[1]))
    new Function('window',latest)(win)
    new Function('window',older)(win)
    expect(win.__laojiuPortalPassiveVisible).toBe(true)
    expect(api.getSalaryQuotaMatchLocalSummary).not.toHaveBeenCalled()
    setAllowed(false)
    await handlers.refreshPortalPassiveVisibility('t')
    expect(api.execInAllPortalFrames).toHaveBeenCalledTimes(2)
  })
  it('stops remaining scripts after navigation away and preserves retry fallback for allowed portal',async()=>{
    const {api,wv,handlers,setAllowed}=setup()
    api.execInAllPortalFrames.mockImplementationOnce(async()=>{setAllowed(false);return success})
    await handlers.installPortalAutomationScripts('t')
    expect(api.execInAllPortalFrames).toHaveBeenCalledTimes(1)
    expect(wv.executeJavaScript).not.toHaveBeenCalled()
    setAllowed(true)
    api.execInAllPortalFrames.mockResolvedValueOnce({ok:false,count:0,totalCount:2,failedCount:2,mainFrameOk:false})
    await handlers.installPortalAutomationScripts('t')
    expect(wv.executeJavaScript).toHaveBeenCalledWith(expect.stringContaining('merge'))
  })
})

it('配置异常不记为成功，下次读取可恢复', async () => {
  const {api,state,handlers}=setup()
  api.getUnitSettings.mockRejectedValueOnce(new Error('synthetic'))
  await handlers.buildPortalAutomationScripts('t')
  expect(state.payload).toBeUndefined()
  await handlers.buildPortalAutomationScripts('t')
  expect(api.getUnitSettings).toHaveBeenCalledTimes(2)
  expect(state.payload).toBeDefined()
})
