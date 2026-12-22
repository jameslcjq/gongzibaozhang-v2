import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { compileScript, parse } from '@vue/compiler-sfc'
import ts from 'typescript'
import * as Vue from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'

const source = readFileSync(resolve('src/renderer/src/components/UnifiedSyncDialog.vue'), 'utf8')
const renderer = Vue.createRenderer<any, any>({
  createElement:()=>({}),createText:()=>({}),createComment:()=>({}),setText:()=>undefined,setElementText:()=>undefined,
  insert:()=>undefined,remove:()=>undefined,patchProp:()=>undefined,parentNode:()=>null,nextSibling:()=>null
})
const message={error:vi.fn(),warning:vi.fn(),success:vi.fn()}
const confirm=vi.fn(async()=> 'confirm')
function component(){
  const {descriptor}=parse(source)
  const script=compileScript(descriptor,{id:'sync-reads-test'})
  const js=ts.transpileModule(script.content,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText
  const mod={exports:{} as {default?:Vue.Component}}
  new Function('require','module','exports',js)((id:string)=>{
    if(id==='vue')return Vue
    if(id==='element-plus')return {ElMessage:message,ElMessageBox:{confirm}}
    if(id==='@element-plus/icons-vue')return {}
    if(id==='../syncDataRefresh')return {notifySyncDataChanged:vi.fn()}
    throw Error(id)
  },mod,mod.exports)
  const c=mod.exports.default! as Vue.Component & { render:()=>null };c.render=()=>null;return c
}
const mockStatus=(openConflicts:number)=>({paired:true,mediaPath:'synthetic',openConflicts,baselineStatus:'complete'})
const conflict=(id:number)=>({id,tableName:'app_settings',localValues:{},incomingValues:{}})
function fixture(overrides:Record<string, unknown>={}){
  const api={
    getUnifiedSyncStatus:vi.fn(async()=>mockStatus(3)),
    listUnifiedSyncConflicts:vi.fn(async()=>[conflict(1),conflict(2),conflict(3)]),
    resolveUnifiedSyncConflict:vi.fn(async()=>mockStatus(2)),
    runUnifiedSync:vi.fn(async()=>({status:mockStatus(3),message:'模拟',warnings:[]})),
    ...overrides
  }
  vi.stubGlobal('window',{salaryApi:api})
  const props=Vue.reactive({modelValue:false})
  const child=component()
  const app=renderer.createApp(Vue.defineComponent({render:()=>Vue.h(child,{...props})}))
  const root=app.mount({}) as any
  return {api,app,props,state:root.$.subTree.component.setupState}
}
const settle=async()=>{for(let i=0;i<5;i++){await Vue.nextTick();await Promise.resolve()}}
function deferred<T>(){let resolve!:(v:T)=>void;const promise=new Promise<T>(r=>{resolve=r});return{promise,resolve}}
afterEach(()=>{vi.unstubAllGlobals();vi.clearAllMocks()})

describe('同步冲突明细只在展开时读取',()=>{
  it('摘要不能直接处理，展开一条只取该条正文', async () => {
    const summary = { id: 1, tableName: 'app_settings', createdAt: 'today', summaryOnly: true }
    const list = vi.fn().mockResolvedValueOnce([summary]).mockResolvedValueOnce([{ ...conflict(1), createdAt: 'today' }])
    const {api,app,props,state} = fixture({listUnifiedSyncConflicts: list})
    try {
      props.modelValue = true
      await settle()
      await state.toggleConflictDetails()
      const item = state.conflicts[0]
      await state.resolveConflict(item, 'take-peer')
      expect(api.resolveUnifiedSyncConflict).not.toHaveBeenCalled()
      await state.expandConflict(item, [item])
      expect(list).toHaveBeenLastCalledWith({mode:'detail', id:1})
      expect(state.conflicts[0].summaryOnly).toBe(false)
    } finally { app.unmount() }
  })

  it('显示未处理数量但不读取明细，展开后才读取、收起后释放内容',async()=>{
    const {api,app,props,state}=fixture()
    try{
      props.modelValue=true;await settle()
      expect(api.getUnifiedSyncStatus).toHaveBeenCalledTimes(1)
      expect(state.status.openConflicts).toBe(3)
      expect(api.listUnifiedSyncConflicts).not.toHaveBeenCalled()
      await state.toggleConflictDetails()
      expect(api.listUnifiedSyncConflicts).toHaveBeenCalledTimes(1)
      expect(state.conflicts).toHaveLength(3)
      await state.toggleConflictDetails()
      expect(state.conflicts).toHaveLength(0)
      expect(api.listUnifiedSyncConflicts).toHaveBeenCalledTimes(1)
      await state.runSync()
      expect(api.listUnifiedSyncConflicts).toHaveBeenCalledTimes(1)
    }finally{app.unmount()}
  })
  it('迟到的上次打开冲突数据不会填入新会话',async()=>{
    const late=deferred<any[]>()
    const list=vi.fn().mockReturnValueOnce(late.promise).mockResolvedValueOnce([conflict(4)])
    const {api,app,props,state}=fixture({listUnifiedSyncConflicts:list})
    try{
      props.modelValue=true;await settle()
      const first=state.toggleConflictDetails()
      props.modelValue=false;await settle();props.modelValue=true;await settle()
      await state.toggleConflictDetails()
      late.resolve([conflict(99)]);await first
      expect(state.conflicts.map((r:any)=>r.id)).toEqual([4])
      expect(api.listUnifiedSyncConflicts).toHaveBeenCalledTimes(2)
    }finally{app.unmount()}
  })
  it('确认保留本机的写入路径不变，列表失效后不能操作旧冲突',async()=>{
    const {api,app,props,state}=fixture()
    try{
      props.modelValue=true;await settle()
      await state.toggleConflictDetails()
      const row=state.conflicts[0]
      await state.resolveConflict(row,'keep-local')
      expect(confirm).toHaveBeenCalledTimes(1)
      expect(api.resolveUnifiedSyncConflict).toHaveBeenCalledExactlyOnceWith(1,'keep-local')
      await state.toggleConflictDetails()
      await state.resolveConflict(row,'take-peer')
      expect(api.resolveUnifiedSyncConflict).toHaveBeenCalledTimes(1)
    }finally{app.unmount()}
  })
})
