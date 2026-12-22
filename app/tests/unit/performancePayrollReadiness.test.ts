import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { transformSync } from 'esbuild'
import { ref } from 'vue'
import { describe, expect, it, vi } from 'vitest'
function deferred<T>(){let resolve!:(v:T)=>void;const promise=new Promise<T>(r=>{resolve=r});return{promise,resolve}}
function fixture(){
  const src=readFileSync(resolve('src/renderer/src/components/PerformancePayrollPage.vue'),'utf8').replace(/\r\n/g,'\n')
  const begin=src.indexOf('let readinessRequestSeq =')
  const end=src.indexOf('watch(\n  () => props.importWatcher',begin)
  expect(begin).toBeGreaterThanOrEqual(0)
  expect(end).toBeGreaterThan(begin)
  const {code}=transformSync(src.slice(begin,end),{loader:'ts',target:'es2022'})
  const year=ref(2026),local=ref(null),busy=ref(1)
  const props:{yearReadiness?:{year:number}}={}
  const read=vi.fn(async(y:number)=>({year:y,batches:[]}))
  let tick:(()=>void)|undefined
  const win={salaryApi:{payrollArchive:{getYearReadiness:read}},setInterval:(callback:()=>void)=>{tick=callback;return 1},clearInterval:vi.fn()}
  const emit=vi.fn(),mount=vi.fn()
  const state=new Function('secondYear','localReadiness','syncAutoMountedArchiveBatches','props','watcherBusyCount','window','emit',
    'let watcherPollTimer=null;'+code+';return {fetchYearReadiness,ensureWatcherPollingState,dispose:()=>{readinessDisposed=true;++readinessRequestSeq}}'
  )(year,local,mount,props,busy,win,emit)
  return {state,year,local,busy,props,read,emit,mount,getTick:()=>tick}
}
describe('绩效年度准备状态轻量刷新',()=>{
  it('同一年度被动轮询合并，显式更新仍能够读取最新状态',async()=>{
    const f=fixture()
    const pending=deferred<any>()
    f.read.mockReturnValueOnce(pending.promise)
    const a=f.state.fetchYearReadiness(2026,true)
    const b=f.state.fetchYearReadiness(2026,true)
    expect(a).toBe(b)
    expect(f.read).toHaveBeenCalledTimes(1)
    await f.state.fetchYearReadiness(2026)
    pending.resolve({year:2026,batches:[{old:true}]});await a
    expect(f.read).toHaveBeenCalledTimes(2)
    expect(f.local.value).toEqual({year:2026,batches:[]})
  })
  it('切年或卸载后迟到结果不得重新挂入档案',async()=>{
    const f=fixture()
    const pending=deferred<any>()
    f.read.mockReturnValueOnce(pending.promise)
    const a=f.state.fetchYearReadiness()
    f.year.value=2025
    await f.state.fetchYearReadiness()
    pending.resolve({year:2026,batches:[]});await a
    expect(f.local.value).toEqual({year:2025,batches:[]})
    const late=deferred<any>();f.read.mockReturnValueOnce(late.promise)
    const b=f.state.fetchYearReadiness();f.state.dispose()
    late.resolve({year:2025,batches:[{old:true}]});await b
    expect(f.local.value).toEqual({year:2025,batches:[]})
  })
  it('父页面已有同年度准备状态时，轮询只向父页面发一次被动刷新',async()=>{
    const f=fixture()
    f.props.yearReadiness={year:2026}
    f.state.ensureWatcherPollingState()
    f.getTick()!()
    expect(f.read).not.toHaveBeenCalled()
    expect(f.emit).toHaveBeenCalledExactlyOnceWith('refreshSources',true)
    f.year.value=2025;f.getTick()!()
    expect(f.read).toHaveBeenCalledExactlyOnceWith(2025)
  })
})

it('同年首开复用父组件，隐藏页面不启动额外轮询', async () => {
  const f = fixture()
  Object.assign(f.props, { yearReadiness: {year: 2026, batches: []}, active: false })
  await f.state.fetchYearReadiness(2026, true)
  expect(f.read).not.toHaveBeenCalled()
  expect(f.local.value).toEqual(f.props.yearReadiness)
  expect(f.getTick()).toBeUndefined()
})
