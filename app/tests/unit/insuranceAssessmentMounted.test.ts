import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { parse, compileScript } from '@vue/compiler-sfc'
import { transformSync } from 'esbuild'
import { afterEach, expect, it, vi } from 'vitest'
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
const source = readFileSync(resolve('src/renderer/src/components/InsuranceAssessmentPanel.vue'), 'utf8')
const descriptor = parse(source).descriptor
const compiled = compileScript(descriptor, { id: 'annual-test', inlineTemplate: true })
const js = transformSync(compiled.content, { loader: 'ts', format: 'cjs', target: 'es2022' }).code
const module = { exports: {} as any }
const messages = { success: vi.fn(), error: vi.fn(), warning: vi.fn() }
new Function('module', 'exports', 'require', js)(module, module.exports, (id: string) => {
  if (id === 'vue') return Vue
  if (id === 'element-plus') return { ElMessage: messages, ElMessageBox: { prompt: vi.fn() } }
  if (id.endsWith('InsuranceAssessmentPanel.vue')) return { default: { render: () => null } }
  if (id.endsWith('PageTipsButton.vue')) return { default: { render: () => null } }
  return require(id)
})
const pendingApps: any[] = []
afterEach(() => { pendingApps.splice(0).forEach(app => app.unmount()); vi.unstubAllGlobals(); vi.clearAllMocks() })
const tick = async () => { await Promise.resolve(); await Vue.nextTick(); await Promise.resolve(); await Vue.nextTick() }
const all = (n: Node): Node[] => [n, ...n.children.flatMap(all)]
const text = (n: Node): string => n.type === '#comment' ? '' : n.text + n.children.map(text).join('')
function find(root: Node, label: string) {
  const result = all(root).find(n => n.type === 'el-button' && text(n) === label)
  if (!result) throw new Error('button not found: ' + label + '\n' + text(root))
  return result
}
async function mount(failExport=false){
  const p={previewId:'assessment-1',version:1,unitName:'虚构学校',executionMonth:'2026-10',rows:[],blockers:[],warnings:[],canApply:false,applied:false}
  const api={listInsuranceFinalResults:vi.fn(async()=>[]),chooseAnnualAdjustmentFiles:vi.fn(async()=>[]),
    previewInsuranceAssessment:vi.fn(async()=>structuredClone(p)),
    exportInsuranceAssessment:vi.fn(async()=>{if(failExport)throw new Error('保存失败');return {...p,reviewPath:'review.xlsx',canApply:true}}),
    applyInsuranceAssessment:vi.fn(async()=>({...p,applied:true,message:'最终结果已保存'}))}
  vi.stubGlobal('window',{salaryApi:api})
  const root=node('root'),app=renderer.createApp(module.exports.default)
  for(const name of ['el-checkbox-group','el-form','el-form-item','el-button','el-checkbox','el-input','el-select','el-option','el-alert','el-table','el-table-column'])app.component(name,{inheritAttrs:false,setup:(_:unknown,ctx:any)=>()=>Vue.h(name,ctx.attrs,name==='el-table'?[]:ctx.slots.default?.())})
  app.mount(root);pendingApps.push(app);await tick();return {root,api,p}
}
async function click(root:Node,label:string){const button=find(root,label);if(!button.props.disabled)await button.props.onClick();await tick()}
it('mounted assessment requires export and a separate explicit confirmation',async()=>{
  const {root,api}=await mount();await click(root,'计算预览（不写入）')
  expect(api.applyInsuranceAssessment).not.toHaveBeenCalled()
  await click(root,'生成核对表（不修改工资）')
  expect(find(root,'确认写入当前工资数据库').props.disabled).toBe(true)
  const checkbox=all(root).find(n=>n.type==='el-checkbox'&&text(n).includes('已核对单位'))!
  checkbox.props['onUpdate:modelValue'](true);await tick();await click(root,'确认写入当前工资数据库')
  expect(api.applyInsuranceAssessment).toHaveBeenCalledExactlyOnceWith({previewId:'assessment-1',version:1})
})
it('mounted assessment save failure never unlocks confirmation',async()=>{
  const {root,api}=await mount(true);await click(root,'计算预览（不写入）');await click(root,'生成核对表（不修改工资）')
  expect(find(root,'确认写入当前工资数据库').props.disabled).toBe(true);expect(api.applyInsuranceAssessment).not.toHaveBeenCalled()
})
it('scope changes discard in-flight assessment preview',async()=>{
  const {root,api,p}=await mount();let finish!:(p:unknown)=>void
  api.previewInsuranceAssessment.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve}) as any)
  const pending=find(root,'计算预览（不写入）').props.onClick();await tick()
  await find(root,'选择核定文件（可多选）').props.onClick();await tick();finish(p);await pending;await tick()
  expect(all(root).some(n=>n.type==='el-button'&&text(n)==='生成核对表（不修改工资）')).toBe(false)
})

it('R-GZ-20261018-05: automatic combined annual scope hides the three obsolete controls',async()=>{
 const {root,api}=await mount()
 expect(all(root).filter(n=>n.type==='el-form-item').map(n=>n.props.label)).not.toContain('处理范围')
 expect(all(root).filter(n=>n.type==='el-form-item').map(n=>n.props.label)).not.toContain('历史所属月份')
 expect(text(root)).not.toContain('已逐月核实')
 await click(root,'计算预览（不写入）')
 expect(api.previewInsuranceAssessment).toHaveBeenCalledWith(expect.objectContaining({action:'both',currentYearHistory:true,priorHandlingVerified:false,historyMonths:[]}))
})
it('R-GZ-20261018-06: assessment mounts after the existing annual page content',async()=>{
 const source=readFileSync(resolve('src/renderer/src/components/AnnualAdjustmentPage.vue'),'utf8')
 const js=transformSync(compileScript(parse(source).descriptor,{id:'annual-order',inlineTemplate:true}).content,{loader:'ts',format:'cjs',target:'es2022'}).code
 const loaded={exports:{} as any}
 new Function('module','exports','require',js)(loaded,loaded.exports,(id:string)=>{
  if(id==='vue')return Vue
  if(id==='element-plus')return {ElMessage:messages}
  if(id.endsWith('InsuranceAssessmentPanel.vue'))return {__esModule:true,default:{render:()=>Vue.h('assessment-marker')}}
  if(id.endsWith('PageTipsButton.vue'))return {__esModule:true,default:{render:()=>null}}
  if(id.endsWith('syncDataRefresh'))return {watchSyncDataRefresh:()=>()=>{}}
  return require(id)
 })
 vi.stubGlobal('window',{salaryApi:{readMonthlyPayrollSettings:vi.fn(async()=>({dataSourceMode:'integrated'}))}})
 const root=node('root'),app=renderer.createApp(loaded.exports.default)
 app.config.warnHandler=()=>{}
 app.mount(root);pendingApps.push(app);await tick()
 const section=all(root).find(n=>n.props.class==='annual-page')!
 expect(section.children.filter(n=>n.type!=='#comment'&&n.type!=='#text').at(-1)?.type).toBe('assessment-marker')
 expect(text(root)).toContain('个税导入文件')
})
