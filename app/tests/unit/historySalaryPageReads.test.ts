import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { parse, compileScript } from '@vue/compiler-sfc'
import { transformSync } from 'esbuild'
import { afterEach, expect, it, vi } from 'vitest'
import * as history from '../../src/shared/historySalary'
import type { HistorySalaryRecord, HistorySalaryRecordPage } from '../../src/shared/historySalary'
const require = createRequire(import.meta.url)
const Vue = require('vue')
type Node = { type: string; text: string; props: Record<string, any>; children: Node[]; parent?: Node }
const node = (type: string, text = ''): Node => ({ type, text, props: {}, children: [] })
const renderer = Vue.createRenderer({
  createElement: (type: string) => node(type), createText: (text: string) => node('#text', text),
  createComment: (text: string) => node('#comment', text),
  setText: (n: Node, text: string) => { n.text = text },
  setElementText: (n: Node, text: string) => { n.text = text; n.children = [] },
  parentNode: (n: Node) => n.parent, nextSibling: (n: Node) => n.parent?.children[n.parent.children.indexOf(n) + 1],
  patchProp: (n: Node, key: string, _old: unknown, value: unknown) => { n.props[key] = value },
  insert: (n: Node, parent: Node, anchor?: Node) => {
    if (n.parent) n.parent.children.splice(n.parent.children.indexOf(n), 1)
    n.parent = parent
    const index = anchor ? parent.children.indexOf(anchor) : -1
    if (index < 0) parent.children.push(n); else parent.children.splice(index, 0, n)
  },
  remove: (n: Node) => { if (n.parent) n.parent.children.splice(n.parent.children.indexOf(n), 1) }
})
const descriptor = parse(readFileSync(resolve('src/renderer/src/components/HistorySalaryPage.vue'), 'utf8')).descriptor
const compiled = compileScript(descriptor, { id: 'history-salary-test', inlineTemplate: true })
const js = transformSync(compiled.content, { loader: 'ts', format: 'cjs', target: 'es2022' }).code
const module = { exports: {} as any }
const messages = { success: vi.fn(), error: vi.fn(), warning: vi.fn() }
const confirm = vi.fn(async () => 'confirm')
let refresh: (()=>Promise<unknown>) | undefined
new Function('module', 'exports', 'require', js)(module, module.exports, (id: string) => {
  if (id === 'vue') return Vue
  if (id === 'element-plus') return { ElMessage: messages, ElMessageBox: { confirm } }
  if (id === '@shared/historySalary') return history
  if (id.endsWith('syncDataRefresh')) return { watchSyncDataRefresh: (_active:unknown, fn:()=>Promise<unknown>) => { refresh=fn } }
  if (id === '@element-plus/icons-vue') return Object.fromEntries(['Refresh','Search','View'].map(n => [n, { render: () => null }]))
  return require(id)
})
const apps: any[] = []
afterEach(() => { apps.splice(0).forEach(app => app.unmount()); vi.unstubAllGlobals(); vi.clearAllMocks() })
const tick = async () => { for (let i=0;i<5;i++) { await Promise.resolve(); await Vue.nextTick() } }
const all = (n: Node): Node[] => [n, ...n.children.flatMap(all)]
const text = (n: Node): string => n.type === '#comment' ? '' : n.text + n.children.map(text).join('')
const record=(name='合成人员',id=1):HistorySalaryRecord=>({id,year:2026,month:12,salaryTypeId:'synthetic',salaryCategory:'测试',batchId:'s',batchName:'合成',unitCode:'T',unitName:'测试单位',name,idCard:'TEST',values:{},rawValues:{},fieldColumns:[{code:'a',name:'金额',order:1,raw:{}}],rawComplete:true})
const pageOf=(name:string):HistorySalaryRecordPage=>({records:[record(name)],total:1,page:1,pageSize:100,fieldColumns:[]})
function deferred<T>(){let resolve!:(v:T)=>void; const promise=new Promise<T>(r=>{resolve=r});return {promise,resolve}}
async function mount(){
  const api={
    listHistorySalaryPeriods:vi.fn(async()=>[]),
    queryHistorySalaryRecords:vi.fn(async()=>pageOf('首屏')),
    getHistorySalaryRecordRaw:vi.fn(async()=>({a:100}) as Record<string,unknown>)
  }
  vi.stubGlobal('window',{salaryApi:api})
  const root=node('root'),app=renderer.createApp(module.exports.default)
  app.directive('loading',{})
  for(const name of ['el-button','el-date-picker','el-select','el-option','el-input','el-alert','el-pagination','el-drawer','el-descriptions','el-descriptions-item','el-empty']){
    app.component(name,{inheritAttrs:false,setup:(_:unknown,ctx:any)=>()=>Vue.h(name,ctx.attrs,ctx.slots.default?.())})
  }
  const token=Symbol('row')
  app.component('el-table',{inheritAttrs:false,setup:(_:unknown,ctx:any)=>{
    Vue.provide(token,()=>ctx.attrs.data?.[0])
    return ()=>Vue.h('el-table',ctx.attrs,ctx.slots.default?.())
  }})
  app.component('el-table-column',{inheritAttrs:false,setup:(_:unknown,ctx:any)=>{
    const getRow=Vue.inject(token,()=>undefined)
    return ()=>Vue.h('el-table-column',ctx.attrs,getRow()?ctx.slots.default?.({row:getRow()}):[])
  }})
  app.mount(root);apps.push(app);await tick()
  const button=(label:string)=>all(root).find(n=>n.type==='el-button'&&text(n)===label)!
  const query=()=>button('查询').props.onClick()
  const raw=()=>button('全部字段').props.onClick()
  const keyword=(s:string)=>all(root).find(n=>n.type==='el-input'&&n.props.placeholder==='姓名或证件号码')!.props['onUpdate:modelValue'](s)
  const table=()=>all(root).find(n=>n.type==='el-table')!
  return {api,root,query,raw,keyword,table}
}
it('same filter in-flight query is reused; latest response only; refresh after sync forces fresh query',async()=>{
  const {api,query,keyword,table}=await mount()
  const old=deferred<HistorySalaryRecordPage>(),fresh=deferred<HistorySalaryRecordPage>()
  api.queryHistorySalaryRecords.mockImplementationOnce(()=>old.promise).mockImplementationOnce(()=>fresh.promise)
  keyword('old');await tick();const a=query(),same=query()
  keyword('new');await tick();const b=query()
  expect(api.queryHistorySalaryRecords).toHaveBeenCalledTimes(3)
  fresh.resolve(pageOf('新结果'));await b;await tick()
  old.resolve(pageOf('旧结果'));await Promise.all([a,same]);await tick()
  expect(table().props.data[0].name).toBe('新结果')
  api.queryHistorySalaryRecords.mockResolvedValueOnce(pageOf('同步后'))
  await refresh!();await tick()
  expect(table().props.data[0].name).toBe('同步后')
})
it('raw detail coalesces repeated open; old row raw result cannot mark freshly loaded row as cached',async()=>{
  const {api,query,raw,table}=await mount()
  const old=deferred<Record<string,unknown>>(),fresh=deferred<Record<string,unknown>>()
  api.getHistorySalaryRecordRaw.mockImplementationOnce(()=>old.promise).mockImplementationOnce(()=>fresh.promise)
  const a=raw(),b=raw();await tick()
  expect(api.getHistorySalaryRecordRaw).toHaveBeenCalledTimes(1)
  api.queryHistorySalaryRecords.mockResolvedValueOnce(pageOf('首屏'))
  await query();await tick()
  expect(api.getHistorySalaryRecordRaw).toHaveBeenCalledTimes(2)
  fresh.resolve({a:200});await tick()
  old.resolve({a:100});await Promise.all([a,b]);await tick()
  expect(table().props.data[0].rawValues).toEqual({a:200})
  await raw();await tick()
  expect(api.getHistorySalaryRecordRaw).toHaveBeenCalledTimes(2)
})
