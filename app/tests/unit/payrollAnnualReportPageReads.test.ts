import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { parse, compileScript } from '@vue/compiler-sfc'
import { transformSync } from 'esbuild'
import { afterEach, expect, it, vi } from 'vitest'
import * as annual from '../../src/shared/payrollAnnualReport'
import type { PayrollAnnualReportDetail } from '../../src/shared/types'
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
const descriptor = parse(readFileSync(resolve('src/renderer/src/components/PayrollAnnualReportPage.vue'), 'utf8')).descriptor
const compiled = compileScript(descriptor, { id: 'annual-report-test', inlineTemplate: true })
const js = transformSync(compiled.content, { loader: 'ts', format: 'cjs', target: 'es2022' }).code
const module = { exports: {} as any }
const messages = { success: vi.fn(), error: vi.fn(), warning: vi.fn() }
const confirm = vi.fn(async () => 'confirm')
new Function('module', 'exports', 'require', js)(module, module.exports, (id: string) => {
  if (id === 'vue') return Vue
  if (id === 'element-plus') return { ElMessage: messages, ElMessageBox: { confirm } }
  if (id === '@shared/payrollAnnualReport') return annual
  if (id === '@element-plus/icons-vue') return Object.fromEntries(['Document','Download','FolderOpened','Refresh'].map(n => [n, { render: () => null }]))
  return require(id)
})
const apps: any[] = []
afterEach(() => { apps.splice(0).forEach(app => app.unmount()); vi.unstubAllGlobals(); vi.clearAllMocks() })
const tick = async () => { for (let i=0;i<5;i++) { await Promise.resolve(); await Vue.nextTick() } }
const all = (n: Node): Node[] => [n, ...n.children.flatMap(all)]
const text = (n: Node): string => n.type === '#comment' ? '' : n.text + n.children.map(text).join('')
const detail = (year: number): PayrollAnnualReportDetail => ({
  year, basePeriod: `${year}-12`, baseSource: 'history', totalPerformance: year,
  totalHeadTeacher: 0, totalOvertime: 0, defaultCompulsoryEdu: '是', defaultRaiseTen: '否',
  defaultRuralAllowance: 0, referenceFileName: '', updatedByName: '', updatedAt: '2026-01-01',
  rows: [{ 序号: 1, 姓名: `合成${year}`, 身份证号: `TEST-${year}`, 学历: '大学本科' } as any]
})
function deferred<T>() { let resolve!: (value:T)=>void; let reject!: (error:Error)=>void;const promise=new Promise<T>((a,b)=>{resolve=a;reject=b});return {promise,resolve,reject} }
async function mount() {
  const api = {
    listPayrollAnnualReportYears: vi.fn(async () => [2024,2025,2026].map(year=>({year,rowCount:1}))),
    listPayrollAnnualReportBasePeriods: vi.fn(async () => [2024,2025,2026].map(year=>({year,month:12,period:`${year}-12`,source:'history',label:`${year}年12月`}))),
    getPayrollAnnualReport: vi.fn(async (year:number) => detail(year)),
    savePayrollAnnualReportRows: vi.fn(async ({year, rows}:any) => ({...detail(year),rows})),
    chooseAnnualAdjustmentFiles: vi.fn(async () => [{filePath:'synthetic.xlsx',fileName:'synthetic.xlsx'}]),
    exportPayrollAnnualReport: vi.fn(async () => ({filePath:'synthetic-export.xlsx',fileName:'synthetic-export.xlsx',rowCount:1,format:'official75',warnings:[]})),
    generatePayrollAnnualReport: vi.fn()
  }
  vi.stubGlobal('window', {salaryApi:api})
  const root=node('root'), app=renderer.createApp(module.exports.default)
  app.directive('loading',{})
  for(const name of ['el-select','el-option','el-input-number','el-button','el-icon','el-alert','el-checkbox','el-input']){
    app.component(name,{inheritAttrs:false,setup:(_:unknown,ctx:any)=>()=>Vue.h(name,ctx.attrs,ctx.slots.default?.())})
  }
  app.mount(root);apps.push(app);await tick()
  const selectYear=(year:number)=>all(root).find(n=>n.type==='button'&&text(n).startsWith(`${year}年`))!.props.onClick()
  const button=(label:string)=>all(root).find(n=>n.type==='el-button'&&text(n).includes(label))!
  return {api,root,selectYear,button}
}
it('coalesces identical annual requests, ignores older response and preserves current loaded year',async()=>{
  const {api,root,selectYear}=await mount()
  expect(text(root)).toContain('合成2024')
  await selectYear(2024)
  expect(api.getPayrollAnnualReport).toHaveBeenCalledTimes(1)
  const older=deferred<PayrollAnnualReportDetail>(),newer=deferred<PayrollAnnualReportDetail>()
  api.getPayrollAnnualReport.mockImplementationOnce(()=>older.promise).mockImplementationOnce(()=>newer.promise)
  const a=selectYear(2025);const same=selectYear(2025);const b=selectYear(2026)
  expect(api.getPayrollAnnualReport).toHaveBeenCalledTimes(3)
  newer.resolve(detail(2026));await b;await tick()
  older.resolve(detail(2025));await Promise.all([a,same]);await tick()
  expect(text(root)).toContain('合成2026')
  expect(text(root)).not.toContain('合成2025')
  api.getPayrollAnnualReport.mockRejectedValueOnce(new Error('模拟读取失败'))
  await selectYear(2025);await tick()
  expect(text(root)).toContain('合成2026')
  expect(messages.error).toHaveBeenCalledWith('模拟读取失败')
})
it('protects unsaved rows and locks annual selection while choosing export template',async()=>{
  const {api,root,selectYear,button}=await mount()
  const input=all(root).find(n=>n.type==='select'&&n.props.value==='大学本科')!
  input.props.onChange({target:{value:'硕士研究生'}});await tick()
  await selectYear(2024);expect(api.getPayrollAnnualReport).toHaveBeenCalledTimes(1)
  confirm.mockRejectedValueOnce(new Error('cancel'))
  await selectYear(2025);await tick()
  expect(confirm).toHaveBeenCalledTimes(1)
  expect(api.getPayrollAnnualReport).toHaveBeenCalledTimes(1)
  const file=deferred<{filePath:string;fileName:string}[]>()
  api.chooseAnnualAdjustmentFiles.mockImplementationOnce(()=>file.promise)
  const exporting=button('回填官方 75 列年报').props.onClick();await tick()
  expect(api.savePayrollAnnualReportRows).toHaveBeenCalledWith(expect.objectContaining({year:2024,rows:[expect.objectContaining({学历:'硕士研究生'})]}))
  await selectYear(2026);await tick()
  expect(api.getPayrollAnnualReport).toHaveBeenCalledTimes(1)
  file.resolve([{filePath:'synthetic.xlsx',fileName:'synthetic.xlsx'}]);await exporting;await tick()
  expect(api.exportPayrollAnnualReport).toHaveBeenCalledWith({year:2024,format:'official75',templatePath:'synthetic.xlsx'})
})
