import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { compileScript, parse } from '@vue/compiler-sfc'
import ts from 'typescript'
import * as Vue from 'vue'
import * as previewCache from '../../src/renderer/src/archivePreviewCache'
import * as jpegCache from '../../src/renderer/src/archiveJpegEncodingCache'
import * as archiveBatchDate from '../../src/shared/archiveBatchDate'
import type { Component } from 'vue'

type HostNode = {
  type: string
  text: string
  props: Record<string, unknown>
  children: HostNode[]
  parent: HostNode | null
  style: Record<string, unknown>
}

const makeNode = (type: string, text = ''): HostNode => ({
  type,
  text,
  props: {},
  children: [],
  parent: null,
  style: {}
})

const renderer = Vue.createRenderer<HostNode, HostNode>({
  createElement: (tag) => makeNode(tag),
  createText: (value) => makeNode('#text', value),
  createComment: (value) => makeNode('#comment', value),
  setText: (target, value) => {
    target.text = value
  },
  setElementText: (target, value) => {
    target.children = value ? [makeNode('#text', value)] : []
  },
  insert: (child, parent, anchor) => {
    child.parent = parent
    const idx = anchor ? parent.children.indexOf(anchor) : -1
    if (idx >= 0) parent.children.splice(idx, 0, child)
    else parent.children.push(child)
  },
  remove: (child) => {
    const parent = child.parent
    if (!parent) return
    const idx = parent.children.indexOf(child)
    if (idx >= 0) parent.children.splice(idx, 1)
    child.parent = null
  },
  patchProp: (el, key, _prev, next) => {
    el.props[key] = next
  },
  parentNode: (el) => el.parent,
  nextSibling: (el) => {
    const parent = el.parent
    if (!parent) return null
    const idx = parent.children.indexOf(el)
    return idx >= 0 ? parent.children[idx + 1] ?? null : null
  }
})

function collectText(root: HostNode): string {
  if (root.type === '#text') return root.text
  return root.children.map(collectText).join('')
}

function findNode(root: HostNode, match: (n: HostNode) => boolean): HostNode | undefined {
  if (match(root)) return root
  for (const child of root.children) {
    const hit = findNode(child, match)
    if (hit) return hit
  }
}

function compileArchivePage(confirm = vi.fn()): Component {
  const filePath = resolve(import.meta.dirname, '../../src/renderer/src/components/ArchivePage.vue')
  const source = readFileSync(filePath, 'utf8')
  const { descriptor } = parse(source, { filename: filePath })
  const compiled = compileScript(descriptor, { id: 'archive-page-mount-test', inlineTemplate: true })
  const js = ts.transpileModule(compiled.content, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText
  const mod = { exports: {} as { default?: Component } }
  const fakeRequire = (id: string) => {
    if (id === 'vue') return Vue
    if (id === '../archivePreviewCache') return previewCache
    if (id === '../archiveJpegEncodingCache') return jpegCache
    if (id === '@shared/archiveBatchDate') return archiveBatchDate
    if (id === 'element-plus') {
      return {
        ElMessage: { error: vi.fn(), warning: vi.fn(), success: vi.fn(), info: vi.fn() },
        ElMessageBox: { confirm, alert: vi.fn() }
      }
    }
    throw new Error(`Unexpected import in ArchivePage.vue: ${id}`)
  }
  new Function('require', 'module', 'exports', js)(fakeRequire, mod, mod.exports)
  if (!mod.exports.default) throw new Error('ArchivePage.vue did not export a default component')
  return mod.exports.default
}

describe('ArchivePage.vue 挂载防白屏回归', () => {
  const originalWindow = globalThis.window

  afterEach(() => {
    vi.unstubAllGlobals()
    Object.defineProperty(globalThis, 'window', {
      value: originalWindow,
      configurable: true,
      writable: true
    })
  })

  it('问题汇总点击跨页条目预览原图，改名只更正目标行并刷新问题列表', async () => {
    const issue = { kind: 'unmatched', name: '模拟错', pageId: 'p2', pageNo: 2, rowId: 'r2', rowIndex: 0, runId: 'run2' }
    const page = (id: string) => ({
      page: { pageId: id, fileId: 'file-' + id, batchId: 'batch' },
      runs: [{ runId: 'run2' }],
      layoutMeta: { turn: 0, headings: ['序号', '姓名', '金额'] },
      rows: id === 'p2' ? [{
        ...issue, kind: 'main', structured: { name: issue.name },
        rawCells: ['1', '模拟错', '100'], latestRevision: { reviewedCells: ['1', '模拟错', '120'] }
      }] : []
    })
    const fix = vi.fn(async () => page('p2'))
    const state = vi.fn(async () => ({ batchId: 'batch', status: 'draft', issues: fix.mock.calls.length ? [] : [issue] }))
    const api = {
      getOverview: async () => ({ stats: {} }),
      listBatches: async () => [{ batchId: 'batch', pageCount: 2, recognizedPageCount: 1 }],
      getWatcherStatus: async () => ({ running: true, recentLogs: [] }),
      getOcrStatus: async () => ({ available: true }),
      listTeachers: async () => [],
      getHubStatus: async () => null,
      getRosterTable: vi.fn(async () => null),
      listPages: async () => [{ pageId: 'p1' }, { pageId: 'p2' }],
      getBatchPublishState: state,
      getPageDetail: async (id: string) => page(id),
      getMaskLayout: async (id: string) => id === 'p2' ? {
        width: 800, height: 600, headerBox: [0, 0, 800, 80], rowBoxes: { r2: [0, 100, 800, 140] }
      } : null,
      viewOriginal: vi.fn(async (fileId: string) => ({ dataUrl: 'image-' + fileId })),
      fixRowAndRematch: fix
    }
    vi.stubGlobal('window', {
      salaryApi: { payrollArchive: api }, localStorage: { getItem: () => null },
      setInterval: () => 1, clearInterval: vi.fn()
    })
    vi.stubGlobal('Image', class {
      onload?: () => void
      set src(_url: string) { this.onload?.() }
    })
    const drawImage = vi.fn()
    vi.stubGlobal('document', {
      createElement: () => ({
        getContext: () => ({ fillRect: vi.fn(), strokeRect: vi.fn(), drawImage }),
        toDataURL: () => 'slice-r2'
      })
    })
    const root = makeNode('root')
    const app = renderer.createApp(compileArchivePage(), {
      active: true, permissions: ['archive.view', 'archive.review', 'archive.view_original']
    })
    app.component('el-dialog', {
      setup(_, { attrs, slots }) {
        return () => attrs.modelValue ? Vue.h('section', [slots.default?.(), slots.footer?.()]) : null
      }
    })
    app.component('el-table-column', { render: () => null })
    app.component('el-dropdown', { render: () => null })
    app.config.warnHandler = () => {}
    const click = async (label: string) => {
      const node = findNode(root, (n) => Boolean(n.props.onClick) && collectText(n).trim().startsWith(label))
      expect(node, label).toBeDefined()
      await (node!.props.onClick as () => void)()
      await Vue.nextTick()
    }
    app.mount(root)
    try {
      await vi.waitFor(() => expect(state).toHaveBeenCalledTimes(1))
      await vi.waitFor(() => expect(api.getRosterTable).toHaveBeenCalledTimes(1))
      expect(api.viewOriginal).not.toHaveBeenCalled()
      await click('待办中心')
      expect(api.viewOriginal).not.toHaveBeenCalled()
      await click('1 人员待核')
      await vi.waitFor(()=>expect(findNode(root,n=>Boolean(n.props.onRowClick))).toBeDefined())
      const table = findNode(root, (n) => Boolean(n.props.onRowClick))!
      expect(table).toBeDefined()
      ;(table.props.onRowClick as (row: unknown) => void)(issue)
      await vi.waitFor(() => expect(findNode(root, (n) => n.type === 'img')?.props.src).toBe('slice-r2'))
      expect(api.viewOriginal).toHaveBeenCalledWith('file-p2')
      expect(drawImage.mock.calls[1].slice(1, 5)).toEqual([0, 96, 800, 48])
      await click('查看整页原图')
      expect(findNode(root, (n) => n.type === 'img')?.props.src).toBe('image-file-p2')
      expect(collectText(root)).not.toContain('定位原图')
      await click('改名')
      const input = findNode(root, (n) => n.props.placeholder === '请输入正确姓名')!
      expect(input.props.modelValue).toBe('模拟错')
      ;(input.props['onUpdate:modelValue'] as (v: string) => void)('模拟甲')
      await click('保存并重新匹配')
      expect(fix).toHaveBeenCalledWith({
        pageId: 'p2', rowId: 'r2', runId: 'run2', reviewedCells: ['1', '模拟甲', '120']
      })
      expect(collectText(root)).toContain('暂无待核问题')
    } finally {
      app.unmount()
    }
  })

  it('问题汇总跨页原地确认年份、重新识别和重新匹配，处理后问题消失而不跳转原页', async () => {
    const issue = { kind:'unmatched', pageId:'p2', pageNo:2, rowId:'r2', runId:'run2', rowIndex:0, name:'测试人', note:'未匹配' }
    let year: number|null = null
    let unmatched = true
    const detail = (id:string) => ({page:{pageId:id,fileId:'file-'+id,batchId:'batch'},runs:[{runId:'run2'}],
      layoutMeta:{turn:0,headings:['序号','姓名','金额']},rows:[{...issue,kind:'main',rawCells:['1','测试人','100'],structured:{name:'测试人'}}]})
    const update = vi.fn(async (input: {pageId:string;archiveYear:number|null}) => {year=input.archiveYear})
    const ocr = vi.fn(async () => ({rowCount:1}))
    const rematch = vi.fn(async () => {unmatched=false;return {readyCount:1,unmatchedCount:0}})
    const api = {
      getOverview: async()=>({unit:{unitId:'u1'},stats:{}}),
      listBatches: async()=>[{batchId:'batch',archiveYear:2026,pageCount:3,recognizedPageCount:2,
        pageYears:{p1:[2026],p2:[year??0],p3:[0]},businessYears:[2026,year??0],
        pageYearOverrides:year===null?{}:{p2:year}}],
      getWatcherStatus:async()=>({processingCount:0,recentLogs:[]}),getOcrStatus:async()=>({available:true}),listTeachers:async()=>[],getHubStatus:async()=>null,
      getRosterTable:vi.fn(async()=>null),listPages:async()=>[{pageId:'p1',pageNo:1,runCount:1},{pageId:'p2',pageNo:2,runCount:1},{pageId:'p3',pageNo:3,runCount:0}],
      getBatchPublishState:async()=>({batchId:'batch',status:'draft',issues:unmatched?[issue]:[]}),
      getPageDetail:vi.fn(async(id:string)=>detail(id)),getMaskLayout:async()=>null,viewOriginal:vi.fn(async(fileId:string)=>({dataUrl:'image-'+fileId})),
      updatePageYear:update,runPageOcr:ocr,autoMatchPage:rematch
    }
    vi.stubGlobal('window',{salaryApi:{payrollArchive:api},localStorage:{getItem:()=>null},setInterval:()=>1,clearInterval:vi.fn()})
    vi.stubGlobal('Image',class {onload?:()=>void;set src(_url:string){this.onload?.()}})
    const root=makeNode('root'), app=renderer.createApp(compileArchivePage(),{active:true,permissions:['archive.view','archive.review','archive.collect','archive.view_original']})
    app.component('el-dialog',{setup(_, {attrs,slots}){return()=>attrs.modelValue?Vue.h('section',[slots.default?.(),slots.footer?.()]):null}})
    app.component('el-table-column',{render:()=>null});app.component('el-dropdown',{render:()=>null});app.config.warnHandler=()=>{}
    const click=async(label:string)=>{
      const node=findNode(root,n=>!!n.props.onClick&&collectText(n).trim().startsWith(label))
      expect(node,label).toBeDefined();await(node!.props.onClick as()=>Promise<void>)();await Vue.nextTick()
    }
    const issueTable=()=>findNode(root,n=>!!n.props.onRowClick&&Array.isArray(n.props.data))
    const openIssue=async(kind:string)=>{
      const table=issueTable()!
      expect(table).toBeDefined()
      const target=(table.props.data as {kind:string}[]).find(i=>i.kind===kind)!
      expect(target).toBeDefined();(table.props.onRowClick as (r:unknown)=>void)(target)
      await vi.waitFor(()=>expect(findNode(root,n=>n.type==='img')?.props.src).toBe('image-file-p2'))
    }
    app.mount(root)
    try {
      await vi.waitFor(()=>expect(api.getRosterTable).toHaveBeenCalled())
      await click('待办中心')
      await vi.waitFor(()=>expect(collectText(root)).toContain('1 年份待确认'))
      await openIssue('year_unconfirmed')
      await click('改整页年份')
      const input=findNode(root,n=>n.type==='el-input-number'&&n.props.min===1990&&!!n.props['onUpdate:modelValue'])!
      ;(input.props['onUpdate:modelValue'] as (v:number)=>void)(2021)
      await click('确认整页归属')
      expect(update).toHaveBeenCalledWith({pageId:'p2',archiveYear:2021})
      await vi.waitFor(()=>expect(collectText(root)).toContain('0 年份待确认'))
      expect(collectText(root)).not.toContain('原图对照')
      await click('1 人员待核')
      await openIssue('unmatched')
      await click('重新识别整页')
      await vi.waitFor(()=>expect(ocr).toHaveBeenCalledWith('p2'))
      await vi.waitFor(()=>expect(findNode(root,n=>n.type==='img')).toBeUndefined())
      expect(collectText(root)).not.toContain('原图对照')
      await openIssue('unmatched')
      await click('重新匹配整页人员')
      await vi.waitFor(()=>expect(rematch).toHaveBeenCalledWith('p2'))
      await vi.waitFor(()=>expect(collectText(root)).toContain('暂无待核问题'))
      expect(collectText(root)).not.toContain('原图对照')
    } finally {app.unmount()}
  })

  it('待办中心跨批次批量重配，勾选多条同一图片问题只执行一次', async()=>{
    const issue=(pageId:string,rowId:string)=>({kind:'unmatched',pageId,pageNo:1,rowId,runId:'run',rowIndex:0,name:'模拟',note:'未匹配'})
    let a=[issue('page-a','r1'),issue('page-a','r2')],b=[issue('page-b','r3')]
    const match=vi.fn(async(pageId:string)=>{if(pageId==='page-a')a=[];else b=[];return {readyCount:1,unmatchedCount:0}})
    const api={
      getOverview:async()=>({unit:{unitId:'u1'},stats:{}}),
      listBatches:async()=>[{batchId:'a',archiveYear:2026,pageCount:1,recognizedPageCount:1,pageYears:{'page-a':[2026]}},{batchId:'b',archiveYear:2025,pageCount:1,recognizedPageCount:1,pageYears:{'page-b':[2025]}}],
      getWatcherStatus:async()=>({processingCount:0,recentLogs:[]}),getOcrStatus:async()=>({available:true}),listTeachers:async()=>[],getHubStatus:async()=>null,
      getRosterTable:async()=>null,listPages:async(batchId:string)=>[{pageId:'page-'+batchId,batchId,pageNo:1,runCount:1}],
      getBatchPublishState:async(batchId:string)=>({batchId,status:'draft',issues:batchId==='a'?a:b}),
      autoMatchPage:match
    }
    vi.stubGlobal('window',{salaryApi:{payrollArchive:api},localStorage:{getItem:()=>null},setInterval:()=>1,clearInterval:vi.fn()})
    const root=makeNode('root'),app=renderer.createApp(compileArchivePage(),{active:true,permissions:['archive.view','archive.review']})
    app.component('el-dialog',{setup(_, {attrs,slots}){return()=>attrs.modelValue?Vue.h('section',[slots.default?.(),slots.footer?.()]):null}})
    app.component('el-table-column',{render:()=>null});app.config.warnHandler=()=>{}
    const click=async(label:string)=>{
      const node=findNode(root,n=>!!n.props.onClick&&collectText(n).trim().startsWith(label))
      expect(node,label).toBeDefined();await(node!.props.onClick as()=>Promise<void>)();await Vue.nextTick()
    }
    app.mount(root)
    try{
      await click('待办中心')
      await vi.waitFor(() => expect(collectText(root)).toContain('3 人员待核'))
      await click('3 人员待核')
      await vi.waitFor(()=>expect(findNode(root,n=>!!n.props.onSelectionChange)).toBeDefined())
      const toggle=findNode(root,n=>!!n.props['onUpdate:modelValue']&&collectText(n).includes('按图片按问题'))!
      ;(toggle.props['onUpdate:modelValue'] as (v:string)=>void)('issues')
      await Vue.nextTick()
      const table=findNode(root,n=>!!n.props.onSelectionChange)!
      await vi.waitFor(()=>expect((table.props.data as unknown[]).length).toBe(3))
      ;(table.props.onSelectionChange as (rows:unknown[])=>void)(table.props.data as unknown[])
      await Vue.nextTick();await click('批量重新匹配')
      await vi.waitFor(()=>expect(match.mock.calls.map(c=>c[0]).sort()).toEqual(['page-a','page-b']))
      await vi.waitFor(()=>expect(collectText(root)).toContain('暂无待核问题'))
    }finally{app.unmount()}
  })

  it('中台请求未完成时先显示本地名册，初始读取只一轮且不预拉原图', async () => {
    let finishHub!: (value: unknown) => void
    const hub = new Promise(resolve => { finishHub = resolve })
    const api = {
      getOverview: vi.fn(async () => ({ unit: { unitId: 'u1' }, stats: {} })),
      listBatches: vi.fn(async () => [{ batchId: 'batch', archiveYear: 2026, pageCount: 2, recognizedPageCount: 1 }]),
      getWatcherStatus: vi.fn(async () => ({ processingCount: 0, recentLogs: [] })),
      getOcrStatus: vi.fn(async () => ({ available: true })),
      listTeachers: vi.fn(async () => []),
      getHubStatus: vi.fn(() => hub),
      getRosterTable: vi.fn(async () => ({ rosterTitle: '本地模拟名册', rowCount: 0, totalMonthlyDelta: 0, totalBackpayAmount: 0, rows: [] })),
      listPages: vi.fn(async () => [{ pageId: 'p1' }]),
      getBatchPublishState: vi.fn(async () => ({ batchId: 'batch', status: 'draft', issues: [] })),
      getPageDetail: vi.fn(), getMaskLayout: vi.fn(), viewOriginal: vi.fn()
    }
    vi.stubGlobal('window', {
      salaryApi: { payrollArchive: api }, localStorage: { getItem: () => null },
      setInterval: () => 1, clearInterval: vi.fn()
    })
    const root = makeNode('root')
    const app = renderer.createApp(compileArchivePage(), {
      active: true, permissions: ['archive.view', 'archive.view_original']
    })
    app.component('el-dialog', { render: () => null })
    app.component('el-table-column', { render: () => null })
    app.component('el-dropdown', { render: () => null })
    app.config.warnHandler = () => {}
    app.mount(root)
    try {
      await vi.waitFor(() => expect(collectText(root)).toContain('本地模拟名册'))
      expect(api.getOverview).toHaveBeenCalledTimes(1)
      expect(api.getRosterTable).toHaveBeenCalledTimes(1)
      expect(api.getHubStatus).toHaveBeenCalledTimes(1)
      expect(api.getPageDetail).not.toHaveBeenCalled()
      expect(api.getMaskLayout).not.toHaveBeenCalled()
      expect(api.viewOriginal).not.toHaveBeenCalled()
      expect(api.getRosterTable).toHaveBeenCalledWith({ page: 1, year: 2026, changeType: 'all', batchId: undefined, keyword: undefined })
    } finally { finishHub(null); app.unmount() }
  })

  it('原图读取未完成时撤销权限，迟到图片不能显示或进入缓存', async () => {
    let finishImage!: (value: unknown) => void
    const image = new Promise(resolve => { finishImage = resolve })
    const row = { batchId: 'batch', batchTitle: '模拟批次', pageId: 'p1', pageNo: 1, rowId: 'r1', name: '模拟人员' }
    const api = {
      getOverview: vi.fn(async () => ({ unit: { unitId: 'u1' }, stats: {} })),
      listBatches: vi.fn(async () => []),
      getWatcherStatus: vi.fn(async () => ({ processingCount: 0, recentLogs: [] })),
      getOcrStatus: vi.fn(async () => ({ available: true })),
      listTeachers: vi.fn(async () => []), getHubStatus: vi.fn(async () => null),
      getRosterTable: vi.fn(async () => ({ rosterTitle: '本地名册', rowCount: 1, totalMonthlyDelta: 0, totalBackpayAmount: 0, rows: [row] })),
      getPageDetail: vi.fn(async () => ({ page: { pageId: 'p1', fileId: 'private-preview' }, layoutMeta: { turn: 0 }, rows: [] })),
      getMaskLayout: vi.fn(async () => null), viewOriginal: vi.fn(() => image)
    }
    const decode = vi.fn()
    vi.stubGlobal('Image', class {
      onload?: () => void
      set src(_value: string) { decode(); this.onload?.() }
    })
    vi.stubGlobal('window', {
      salaryApi: { payrollArchive: api }, localStorage: { getItem: () => null },
      setInterval: () => 1, clearInterval: vi.fn()
    })
    const permissions = Vue.ref(['archive.view', 'archive.view_original'])
    const Component = compileArchivePage()
    const root = makeNode('root')
    const app = renderer.createApp({ render: () => Vue.h(Component, {active: true, permissions: permissions.value}) })
    app.component('el-dialog', { setup(_, { attrs, slots }) { return () => attrs.modelValue ? Vue.h('section', [slots.default?.(), slots.footer?.()]) : null } })
    app.component('el-table-column', { render: () => null })
    app.component('el-dropdown', { render: () => null })
    app.config.warnHandler = () => {}
    app.mount(root)
    try {
      await vi.waitFor(() => expect(collectText(root)).toContain('本地名册'))
      const table = findNode(root, n => Boolean(n.props.onRowClick))
      expect(table).toBeDefined()
      const clicking = (table!.props.onRowClick as (row: unknown) => Promise<void>)(row)
      await vi.waitFor(() => expect(api.viewOriginal).toHaveBeenCalledWith('private-preview'))
      permissions.value = ['archive.view']
      await Vue.nextTick()
      finishImage({ dataUrl: 'private-image' })
      await clicking
      await Vue.nextTick()
      expect(decode).not.toHaveBeenCalled()
      expect(findNode(root, n => n.type === 'img' && n.props.src === 'private-image')).toBeUndefined()
    } finally { finishImage(null); app.unmount() }
  })

  it.each([false, true])('批量跳过后翻页，回到原页=%s，双击及迟到响应不得继续写入', async returnToFirst => {
    let finish!: () => void
    const first = new Promise<void>(resolve => { finish = resolve })
    const detail = (id: string) => ({
      page: { pageId: id, batchId: 'batch' }, runs: [{ runId: id }],
      rows: [1,2].map(i => ({ rowId: id + i, runId: id, rawCells: ['1','模拟甲'],
        kind: 'main', matchStatus: 'unmatched' }))
    })
    const api = {
      getOverview: async () => ({ unit: { unitId: 'u' }, stats: {} }),
      listBatches: async () => [{batchId:'batch', pageCount:2, recognizedPageCount:1}],
      listPages: async () => [{pageId:'A',pageNo:1},{pageId:'B',pageNo:2}],
      getWatcherStatus: async () => ({ recentLogs: [] }), getOcrStatus: async () => ({}),
      listTeachers: async () => [], getHubStatus: async () => null, getRosterTable: async () => null,
      getPageDetail: vi.fn(async (id:string) => detail(id)), getMaskLayout: async () => null,
      getBatchPublishState: async () => ({batchId:'batch',status:'draft',issues:[]}),
      setRowLocalOnly: vi.fn(async () => { await first; return detail('A') })
    }
    vi.stubGlobal('window', {salaryApi:{payrollArchive:api},localStorage:{getItem:()=>null},
      setInterval:()=>1,clearInterval:vi.fn()})
    const root = makeNode('root')
    const app = renderer.createApp(compileArchivePage(),{active:true,permissions:['archive.view','archive.review']})
    for(const el of ['el-dialog','el-table-column','el-dropdown']) app.component(el,{render:()=>null})
    app.config.warnHandler=()=>{}
    app.mount(root)
    const click = (text:string) => (findNode(root,n=>!!n.props.onClick && collectText(n).includes(text))!.props.onClick as ()=>Promise<void>)()
    try {
      await vi.waitFor(()=>expect(findNode(root,n=>!!n.props['onUpdate:modelValue'] && collectText(n).includes('原件'))).toBeDefined())
      const group = findNode(root,n=>!!n.props['onUpdate:modelValue'] && collectText(n).includes('原件'))!
      ;(group.props['onUpdate:modelValue'] as (v:string)=>void)('pages')
      await vi.waitFor(()=>expect(collectText(root)).toContain('跳过查无此人'))
      const op = click('跳过查无此人')
      const duplicate = click('跳过查无此人')
      await click('第 2 页')
      if (returnToFirst) await click('第 1 页')
      finish()
      await Promise.all([op, duplicate])
      await Vue.nextTick()
      expect(api.getPageDetail).toHaveBeenCalledWith('B')
      expect(api.setRowLocalOnly).toHaveBeenCalledTimes(1)
      expect(api.setRowLocalOnly).toHaveBeenCalledWith(expect.objectContaining({pageId:'A',rowId:'A1'}))
    } finally {finish();app.unmount()}
  })

  it('正常原页入口显示归属年份、重识和重配，保存整页归属只更新当前图片', async () => {
    let assigned: number | null = null
    const update = vi.fn(async (input: {pageId:string;archiveYear:number|null}) => { assigned = input.archiveYear })
    const batch = () => ({ batchId: 'batch', archiveYear: 2026, pageCount: 2, recognizedPageCount: 1,
      businessYears: [assigned ?? 0], pageYears:{p1:[assigned ?? 0],p2:[0]}, pageYearOverrides: assigned === null ? {} : {p1:assigned} })
    const api = {
      getOverview: vi.fn(async () => ({ unit: { unitId: 'u1' }, stats: {} })),
      listBatches: vi.fn(async () => [batch()]), getWatcherStatus: vi.fn(async () => ({ processingCount: 0, recentLogs: [] })),
      getOcrStatus: vi.fn(async () => ({ available: true })), listTeachers: vi.fn(async () => []),
      getHubStatus: vi.fn(async () => null), getRosterTable: vi.fn(async () => null),
      listPages: vi.fn(async () => [{pageId:'p1',pageNo:1,runCount:1},{pageId:'p2',pageNo:2,runCount:0}]),
      getBatchPublishState: vi.fn(async () => ({batchId:'batch',status:'draft',issues:[]})),
      getPageDetail: vi.fn(async (id:string) => ({page:{pageId:id,fileId:'file-'+id},runs:[{runId:'run1'}],layoutMeta:null,
        rows:[{rowId:'r1',runId:'run1',rowIndex:0,kind:'main',rawCells:['1','测试人'],structured:{name:'测试人'}}]})),
      getMaskLayout: vi.fn(async () => null), viewOriginal: vi.fn(), updatePageYear: update
    }
    vi.stubGlobal('window',{salaryApi:{payrollArchive:api},localStorage:{getItem:()=>null},setInterval:()=>1,clearInterval:vi.fn()})
    const root = makeNode('root')
    const app = renderer.createApp(compileArchivePage(), {active:true, permissions:['archive.view','archive.review','archive.collect']})
    app.component('el-dialog', { setup(_, {attrs,slots}) { return () => attrs.modelValue ? Vue.h('section',[slots.default?.(),slots.footer?.()]) : null } })
    app.component('el-table-column',{render:()=>null}); app.component('el-dropdown',{render:()=>null})
    app.config.warnHandler=()=>{}
    const click = async (label:string) => {
      const node=findNode(root,n=>!!n.props.onClick && collectText(n).trim().startsWith(label))
      expect(node,label).toBeDefined()
      await (node!.props.onClick as ()=>Promise<void>)()
      await Vue.nextTick()
    }
    app.mount(root)
    try {
      await vi.waitFor(()=>expect(api.getBatchPublishState).toHaveBeenCalled())
      expect(collectText(root)).not.toContain('按导入批次筛选')
      const group=findNode(root,n=>!!n.props['onUpdate:modelValue']&&collectText(n).includes('原件'))!
      ;(group.props['onUpdate:modelValue'] as (v:string)=>void)('pages')
      await vi.waitFor(()=>expect(collectText(root)).toContain('归属年份：年份待确认'))
      expect(collectText(root)).toContain('重新识别')
      expect(collectText(root)).toContain('重新匹配人员')
      await click('归属年份：')
      const input=findNode(root,n=>n.type==='el-input-number'&&n.props.min===1990&&!!n.props['onUpdate:modelValue'])!
      expect(input).toBeDefined()
      ;(input.props['onUpdate:modelValue'] as (val:number)=>void)(2021)
      await click('确认整页归属')
      expect(update).toHaveBeenCalledWith({pageId:'p1',archiveYear:2021})
      await vi.waitFor(()=>expect(collectText(root)).toContain('归属年份：2021年'))
    } finally {app.unmount()}
  })

  it('快速翻页时迟到的前一页图片不能覆盖当前页', async () => {
    let finishFirst!: (value: unknown) => void
    const first = new Promise(resolve => { finishFirst = resolve })
    const batch = { batchId: 'batch', archiveYear: 2026, pageCount: 2, recognizedPageCount: 1 }
    const pages = [{ pageId: 'p1', pageNo: 1 }, { pageId: 'p2', pageNo: 2 }]
    const api = {
      getOverview: vi.fn(async () => ({ unit: { unitId: 'u1' }, stats: {} })),
      listBatches: vi.fn(async () => [batch]),
      getWatcherStatus: vi.fn(async () => ({ processingCount: 0, recentLogs: [] })),
      getOcrStatus: vi.fn(async () => ({ available: true })),
      listTeachers: vi.fn(async () => []), getHubStatus: vi.fn(async () => null),
      getRosterTable: vi.fn(async () => null),
      listPages: vi.fn(async () => pages),
      getBatchPublishState: vi.fn(async () => ({ batchId: 'batch', status: 'draft', issues: [] })),
      getPageDetail: vi.fn(async (id: string) => ({ page: { pageId: id, fileId: 'file-' + id }, layoutMeta: { turn: 0, bands: [], headings: [], xs: [] }, rows: [], runs: [] })),
      getMaskLayout: vi.fn(async () => null),
      viewOriginal: vi.fn((id: string) => id === 'file-p1' ? first : Promise.resolve({dataUrl: 'page-two'}))
    }
    vi.stubGlobal('window', {
      salaryApi: { payrollArchive: api }, localStorage: { getItem: () => null },
      setInterval: () => 1, clearInterval: vi.fn()
    })
    const root = makeNode('root')
    const app = renderer.createApp(compileArchivePage(), { active: true, permissions: ['archive.view', 'archive.view_original'] })
    app.component('el-dialog', { render: () => null })
    app.component('el-table-column', { render: () => null })
    app.component('el-dropdown', { render: () => null })
    app.config.warnHandler = () => {}
    app.mount(root)
    try {
      await vi.waitFor(() => expect(api.getBatchPublishState).toHaveBeenCalledTimes(1))
      const group = findNode(root, n => Boolean(n.props['onUpdate:modelValue']) && collectText(n).includes('原件'))
      expect(group).toBeDefined()
      ;(group!.props['onUpdate:modelValue'] as (val: string) => void)('pages')
      await vi.waitFor(() => expect(api.viewOriginal).toHaveBeenCalledWith('file-p1'))
      const pageTwo = findNode(root, n => !!n.props.onClick && collectText(n).includes('第 2 页'))
      expect(pageTwo).toBeDefined()
      await (pageTwo!.props.onClick as () => Promise<void>)()
      await vi.waitFor(() => expect(findNode(root, n => n.type === 'img')?.props.src).toBe('page-two'))
      finishFirst({dataUrl: 'late-page-one'})
      await Promise.resolve()
      await Vue.nextTick()
      expect(findNode(root, n => n.type === 'img')?.props.src).toBe('page-two')
    } finally { finishFirst(null); app.unmount() }
  })

  it('打开工资档案页时 setup 与初始挂载不抛 TDZ 异常且正常渲染顶栏', async () => {
    const overviewSpy = vi.fn(async () => ({
      unitId: 'u1',
      unitKey: 'TEST',
      totalFiles: 0,
      totalPages: 0,
      totalRows: 0,
      totalBoundRows: 0,
      totalPeople: 0,
      totalEvents: 0
    }))
    const listBatchesSpy = vi.fn(async () => [])
    const watcherStatusSpy = vi.fn(async () => ({
      enabled: true,
      running: true,
      folderPath: 'D:\\test\\数据导入',
      succeededFolderPath: 'D:\\test\\数据导入\\已归档',
      failedFolderPath: 'D:\\test\\数据导入\\导入失败',
      processingCount: 0,
      queueLength: 0,
      recentLogs: []
    }))
    const ocrStatusSpy = vi.fn(async () => ({
      available: true,
      mode: 'bundled',
      message: 'ok'
    }))
    const hubStatusSpy = vi.fn(async () => ({
      baseUrl: 'https://jyj.yunbg.vip',
      loggedIn: false,
      financeCode: '',
      schoolName: '',
      platformEnabled: false,
      schoolEnabled: false,
      teacherSelfViewEnabled: false
    }))

    const mockStorage = new Map<string, string>()
    Object.defineProperty(globalThis, 'window', {
      value: {
        localStorage: {
          getItem: (k: string) => mockStorage.get(k) ?? null,
          setItem: (k: string, v: string) => {
            mockStorage.set(k, v)
          }
        },
        setInterval: vi.fn(() => 1),
        clearInterval: vi.fn(),
        salaryApi: {
          payrollArchive: {
            getOverview: overviewSpy,
            listBatches: listBatchesSpy,
            getWatcherStatus: watcherStatusSpy,
            getOcrStatus: ocrStatusSpy,
            listTeachers: vi.fn(async () => []),
            getHubStatus: hubStatusSpy
          }
        }
      },
      configurable: true,
      writable: true
    })

    const ArchivePage = compileArchivePage()
    const root = makeNode('root')
    const app = renderer.createApp({
      render: () =>
        Vue.h(ArchivePage, {
          active: true,
          permissions: ['archive.view', 'archive.collect', 'archive.review']
        })
    })
    app.component('el-table-column', { render: () => null })
    app.component('el-dialog', { render: () => null })
    app.component('el-dropdown', { render: () => null })
    app.config.warnHandler = () => {}
    app.config.errorHandler = (err) => {
      throw err
    }

    expect(() => app.mount(root)).not.toThrow()
    await Vue.nextTick()
    await new Promise((r) => setTimeout(r, 20))

    expect(collectText(root)).toContain('工资档案')
    expect(overviewSpy).toHaveBeenCalled()
    expect(listBatchesSpy).toHaveBeenCalled()
    app.unmount()
  })

  it('待办中心区分阻塞发布项与可忽略提示，并支持批量跳过、批量保留划掉与一键采纳历史错名', async () => {
    const issueSuggest = {
      kind: 'unmatched',
      name: '张二',
      pageId: 'p1',
      pageNo: 1,
      rowId: 'r1',
      rowIndex: 0,
      runId: 'run1',
      note: '未匹配到教师',
      suggestedNameCorrection: { wrongName: '张二', targetName: '张三', updatedAt: '2026-12-25T00:00:00.000Z' }
    }
    const issueVoid = {
      kind: 'suspected_void',
      name: '李四',
      pageId: 'p2',
      pageNo: 2,
      rowId: 'r2',
      rowIndex: 0,
      runId: 'run2',
      note: '检测到横向删除线'
    }
    const issueSkip = {
      kind: 'unmatched',
      name: '王五',
      pageId: 'p3',
      pageNo: 3,
      rowId: 'r3',
      rowIndex: 0,
      runId: 'run3',
      note: '未匹配到教师'
    }
    const confirm = vi.fn()
    let remaining = [
      issueSuggest, issueVoid, issueSkip,
      { ...issueSkip, kind: 'suspected_void', rowId: 'r4', rowIndex: 1, name: '赵六' },
      { ...issueSkip, kind: 'suspected_void', rowId: 'r5', rowIndex: 2, name: '钱七' }
    ]
    const setRowLocalOnly = vi.fn(async ({ rowId }: { pageId: string; rowId: string; localOnly: boolean }) => {
      remaining = remaining.filter((x) => x.rowId !== rowId)
      return { ok: true }
    })
    const dismissSuspectedVoid = vi.fn(async ({ rowId }: { pageId: string; rowId: string }) => {
      remaining = remaining.filter((x) => x.rowId !== rowId)
      return { ok: true }
    })
    const fixRowAndRematch = vi.fn(async ({ rowId }: { pageId: string; rowId: string; runId: string; reviewedCells: string[] }) => {
      remaining = remaining.filter((x) => x.rowId !== rowId)
      return { page: { pageId: 'p1', fileId: 'file-p1', batchId: 'batch' }, runs: [{ runId: 'run1' }], layoutMeta: { turn: 0, headings: ['序号', '姓名', '金额'] }, rows: [] }
    })
    const state = vi.fn(async () => ({ batchId: 'batch', status: 'draft', issues: remaining }))
    const api = {
      getOverview: async () => ({ stats: {} }),
      listBatches: async () => [{ batchId: 'batch', archiveYear: 2025, pageCount: 3, recognizedPageCount: 3 }],
      getWatcherStatus: async () => ({ running: true, recentLogs: [] }),
      getOcrStatus: async () => ({ available: true }),
      listTeachers: async () => [],
      getHubStatus: async () => null,
      getRosterTable: vi.fn(async () => null),
      listPages: async () => [{ pageId: 'p1' }, { pageId: 'p2' }, { pageId: 'p3' }],
      getBatchPublishState: state,
      getPageDetail: async (id: string) => ({
        page: { pageId: id, fileId: 'file-' + id, batchId: 'batch' },
        runs: [{ runId: id === 'p1' ? 'run1' : id === 'p2' ? 'run2' : 'run3' }],
        layoutMeta: { turn: 0, headings: ['序号', '姓名', '金额'] },
        rows: id === 'p1' ? [{ rowId: 'r1', runId: 'run1', rowIndex: 0, kind: 'main', rawCells: ['1', '张二', '100'], structured: { name: '张二' } }] : []
      }),
      getMaskLayout: async () => null,
      viewOriginal: vi.fn(async () => null),
      setRowLocalOnly,
      dismissSuspectedVoid,
      fixRowAndRematch
    }
    vi.stubGlobal('window', {
      salaryApi: { payrollArchive: api },
      localStorage: { getItem: () => null, setItem: () => {} },
      setInterval: () => 1,
      clearInterval: vi.fn()
    })

    const root = makeNode('root')
    const app = renderer.createApp(compileArchivePage(confirm), {
      active: true,
      permissions: ['archive.view', 'archive.review']
    })
    app.component('el-dialog', { render: () => null })
    app.component('el-table-column', { render: () => null })
    app.component('el-dropdown', { render: () => null })
    app.config.warnHandler = () => {}
    const click = async (label: string) => {
      const node = findNode(root, (n) => Boolean(n.props.onClick) && collectText(n).trim().startsWith(label))
      expect(node, label).toBeDefined()
      await (node!.props.onClick as () => Promise<void> | void)()
      await Vue.nextTick()
    }
    app.mount(root)
    try {
      await vi.waitFor(() => expect(state).toHaveBeenCalledTimes(1))
      await click('待办中心')
      await vi.waitFor(() => expect(findNode(root, (n) => Boolean(n.props.onSelectionChange))).toBeDefined())

      const text = collectText(root)
      expect(text).toContain('3 全部待核')
      expect(text).toContain('3 工资核验')
      expect(text).toContain('2 人员待核')
      expect(text).toContain('0 弃用档案')
      expect(text).toContain('一键采纳历史错名（1）')

      await click('3 工资核验')
      const groupedTable = findNode(root, (n) => Boolean(n.props.onSelectionChange))!
      const selected = (groupedTable.props.data as Array<{ pageId: string }>).filter(r => r.pageId === 'p3')
      ;(groupedTable.props.onSelectionChange as (selected: unknown[]) => void)(selected)
      await Vue.nextTick()
      confirm.mockRejectedValueOnce('cancel')
      await click('批量跳过划掉（2）')
      expect(confirm).toHaveBeenCalledWith(expect.stringContaining('2 条疑似划掉记录'), '批量跳过疑似划掉记录', expect.anything())
      expect(setRowLocalOnly).not.toHaveBeenCalled()
      await click('批量跳过划掉（2）')
      await vi.waitFor(() => expect(collectText(root)).toContain('1 工资核验'))
      expect(setRowLocalOnly.mock.calls.map(([item]) => item)).toEqual([
        { pageId: 'p3', rowId: 'r4', localOnly: true },
        { pageId: 'p3', rowId: 'r5', localOnly: true }
      ])
      expect(dismissSuspectedVoid).not.toHaveBeenCalled()
      const blockingTable = findNode(root, (n) => Boolean(n.props.onSelectionChange))!
      expect((blockingTable.props.data as Array<{ rowId: string }>).map((r) => r.rowId)).toEqual(['r2'])
      ;(blockingTable.props.onSelectionChange as (selected: unknown[]) => void)(blockingTable.props.data as unknown[])
      await Vue.nextTick()
      await click('批量保留划掉（1）')
      await vi.waitFor(() => expect(dismissSuspectedVoid).toHaveBeenCalledWith({ pageId: 'p2', rowId: 'r2' }))

      await click('2 人员待核')
      const advisoryTable = findNode(root, (n) => Boolean(n.props.onSelectionChange))!
      const rows = advisoryTable.props.data as Array<{ rowId: string }>
      expect(rows.map((r) => r.rowId)).toEqual(['r1', 'r3'])
      ;(advisoryTable.props.onSelectionChange as (selected: unknown[]) => void)(rows.filter((r) => r.rowId === 'r3'))
      await Vue.nextTick()
      await click('批量跳过（1）')
      await vi.waitFor(() => expect(setRowLocalOnly).toHaveBeenCalledWith({ pageId: 'p3', rowId: 'r3', localOnly: true }))

      await click('一键采纳历史错名（1）')
      await vi.waitFor(() =>
        expect(fixRowAndRematch).toHaveBeenCalledWith({
          pageId: 'p1',
          rowId: 'r1',
          runId: 'run1',
          reviewedCells: ['1', '张三', '100']
        })
      )
      await vi.waitFor(() => expect(collectText(root)).toContain('暂无待核问题'))
    } finally {
      app.unmount()
    }
  })

  it('待办中心默认聚焦阻塞项，支持全库规则重算、切片浮窗修正明细与前往原件页', async () => {
    const arithIssue = {
      kind: 'arithmetic_mismatch',
      pageId: 'p1',
      pageNo: 1,
      rowId: 'r1',
      runId: 'run1',
      rowIndex: 0,
      name: '张甲',
      note: '小计差额 10 元'
    }
    const advisoryIssue = {
      kind: 'unmatched',
      pageId: 'p2',
      pageNo: 2,
      rowId: 'r2',
      runId: 'run2',
      rowIndex: 0,
      name: '外校乙',
      note: '本校在职/退休/历史工资库中均查无此人'
    }
    const recomputeRules = vi.fn(async () => ({
      totalPages: 2,
      recomputedPages: 2,
      newlyVerifiedPages: 1,
      updatedRevisionRows: 1,
      restoredRevisionRows: 0,
      skippedManualRows: 0,
      matchedReadyRows: 2,
      failedPages: []
    }))
    const api = {
      getOverview: async () => ({ unit: { unitId: 'u1' }, stats: {} }),
      listBatches: async () => [{ batchId: 'b1', archiveYear: 2024, pageCount: 2, recognizedPageCount: 2, pageYears: { p1: [2024], p2: [2024] } }],
      getWatcherStatus: async () => ({ processingCount: 0, recentLogs: [] }),
      getOcrStatus: async () => ({ available: true }),
      listTeachers: async () => [],
      getHubStatus: async () => null,
      getRosterTable: async () => null,
      listPages: async () => [{ pageId: 'p1', pageNo: 1, runCount: 1 }, { pageId: 'p2', pageNo: 2, runCount: 1 }],
      getBatchPublishState: async () => ({ batchId: 'b1', status: 'draft', issues: [arithIssue, advisoryIssue] }),
      getPageDetail: async (id: string) => ({
        page: { pageId: id, fileId: 'file-' + id, batchId: 'b1', pageNo: id === 'p1' ? 1 : 2 },
        runs: [{ runId: id === 'p1' ? 'run1' : 'run2' }],
        layoutMeta: { turn: 0, width: 800, height: 600, xs: [0, 800], bands: [[100, 140]], headings: ['序号', '姓名', '变动后小计'] },
        rows: [{ rowId: id === 'p1' ? 'r1' : 'r2', runId: id === 'p1' ? 'run1' : 'run2', rowIndex: 0, kind: 'main', rawCells: ['1', '张甲', '3000'], structured: { name: '张甲' } }]
      }),
      getMaskLayout: async () => null,
      viewOriginal: vi.fn(async (fileId: string) => ({ dataUrl: 'image-' + fileId })),
      recomputeRules
    }
    vi.stubGlobal('window', {
      salaryApi: { payrollArchive: api },
      localStorage: { getItem: () => null, setItem: () => {} },
      setInterval: () => 1,
      clearInterval: vi.fn()
    })
    vi.stubGlobal('Image', class { onload?: () => void; set src(_url: string) { this.onload?.() } })
    const root = makeNode('root')
    const app = renderer.createApp(compileArchivePage(), {
      active: true,
      permissions: ['archive.view', 'archive.review', 'archive.view_original']
    })
    app.component('el-dialog', {
      setup(_, { attrs, slots }) {
        return () => (attrs.modelValue ? Vue.h('section', [slots.default?.(), slots.footer?.()]) : null)
      }
    })
    app.component('el-table-column', { render: () => null })
    app.component('el-dropdown', { render: () => null })
    app.config.warnHandler = () => {}
    const click = async (label: string) => {
      const node = findNode(root, (n) => Boolean(n.props.onClick) && collectText(n).trim().startsWith(label))
      expect(node, label).toBeDefined()
      await (node!.props.onClick as () => Promise<void> | void)()
      await Vue.nextTick()
    }
    app.mount(root)
    try {
      await click('待办中心')
      await vi.waitFor(() => expect(findNode(root, (n) => Boolean(n.props.onSelectionChange))).toBeDefined())
      // 默认优先展示阻塞发布项（只显示 p1 的 arithmetic_mismatch，不混入 p2 可忽略提示）
      const table = findNode(root, (n) => Boolean(n.props.onSelectionChange))!
      expect((table.props.data as Array<{ pageId: string }>).map((r) => r.pageId)).toEqual(['p1'])

      // 触发全库规则重算（免重跑 OCR）
      await click('全库规则重算')
      await vi.waitFor(() => expect(recomputeRules).toHaveBeenCalledTimes(1))

      // 打开数值异常行的切片浮窗，可直接「修正明细」或「前往原件页」，且不含「定位原图」
      ;(table.props.onRowClick as (row: unknown) => void)(arithIssue)
      await vi.waitFor(() => expect(findNode(root, (n) => n.type === 'img')?.props.src).toBe('image-file-p1'))
      const floatText = collectText(root)
      expect(floatText).toContain('修正明细')
      expect(floatText).toContain('前往原件页')
      expect(floatText).not.toContain('定位原图')
      await click('修正明细')
      await vi.waitFor(() => expect(collectText(root)).toContain('保存并重新匹配'))
    } finally {
      app.unmount()
    }
  })

  it('按人查档支持多人分组切换、个人完整变动履历与单人导出', async () => {
    const exportRosterExcel = vi.fn(async () => ({
      filePath: 'C:/tmp/person.xlsx',
      fileName: 'person.xlsx',
      rowCount: 2,
      pageCount: 1,
      rosterTitle: '个人变动表'
    }))
    const searchPersonRecords = vi.fn(async () => ({
      query: '张',
      totalCount: 3,
      records: [
        {
          batchId: 'b2', batchTitle: '2024年晋薪', archiveYear: 2024, changeType: 'grade_promotion',
          pageId: 'p2', pageNo: 2, fileId: 'f2', rowId: 'r2', rowIndex: 0,
          name: '张明', personCode: '1001', identityLast4: '1234', effectiveYm: '2024.01',
          workingYears: '12年', education: '大学本科',
          beforeSubtotal: 3700, beforePostLevel: '专技10级', beforePostSalary: 2200, beforeGradeLevel: '16 级', beforeGradeSalary: 1500,
          afterSubtotal: 4000, afterPostLevel: '专技10级', afterPostSalary: 2400, afterGradeLevel: '17 级', afterGradeSalary: 1600,
          monthlyDelta: 300, backpayMonths: 3, backpayAmount: 900, changeSummary: '', matchStatus: 'ready'
        },
        {
          batchId: 'b1', batchTitle: '2021年调标', archiveYear: 2021, changeType: 'salary_standard',
          pageId: 'p1', pageNo: 1, fileId: 'f1', rowId: 'r1', rowIndex: 0,
          name: '张明', personCode: '1001', identityLast4: '1234', effectiveYm: '2021.10',
          workingYears: '9年', education: '大学本科',
          beforeSubtotal: 3300, beforePostLevel: '专技11级', beforePostSalary: 2000, beforeGradeLevel: '14 级', beforeGradeSalary: 1300,
          afterSubtotal: 3700, afterPostLevel: '专技10级', afterPostSalary: 2200, afterGradeLevel: '16 级', afterGradeSalary: 1500,
          monthlyDelta: 400, backpayMonths: 2, backpayAmount: 800, changeSummary: '', matchStatus: 'ready'
        },
        {
          batchId: 'b2', batchTitle: '2024年晋薪', archiveYear: 2024, changeType: 'grade_promotion',
          pageId: 'p3', pageNo: 3, fileId: 'f3', rowId: 'r3', rowIndex: 1,
          name: '张伟', personCode: '1002', identityLast4: '5678', effectiveYm: '2024.01',
          beforeSubtotal: 3000, beforePostLevel: '专技12级', afterSubtotal: 3200, afterPostLevel: '专技12级',
          monthlyDelta: 200, changeSummary: '', matchStatus: 'ready'
        }
      ]
    }))
    const api = {
      getOverview: async () => ({ unit: { unitId: 'u1' }, stats: {} }),
      listBatches: async () => [],
      getWatcherStatus: async () => ({ processingCount: 0, recentLogs: [] }),
      getOcrStatus: async () => ({ available: true }),
      listTeachers: async () => [],
      getHubStatus: async () => null,
      getRosterTable: async () => null,
      listPages: async () => [],
      getBatchPublishState: async () => ({ batchId: 'b1', status: 'draft', issues: [] }),
      getPageDetail: async (id: string) => ({
        page: { pageId: id, fileId: 'f-' + id, batchId: 'b2', pageNo: 1 },
        runs: [{ runId: 'run1' }],
        layoutMeta: { turn: 0, width: 800, height: 600, xs: [0, 800], bands: [[100, 140], [140, 180]], headings: ['姓名'] },
        rows: []
      }),
      getMaskLayout: async () => null,
      viewOriginal: async (fileId: string) => ({ dataUrl: 'image-' + fileId }),
      searchPersonRecords,
      exportRosterExcel
    }
    vi.stubGlobal('window', {
      salaryApi: { payrollArchive: api },
      localStorage: { getItem: () => null, setItem: () => {} },
      setInterval: () => 1,
      clearInterval: vi.fn()
    })
    vi.stubGlobal('Image', class { onload?: () => void; set src(_url: string) { this.onload?.() } })
    const root = makeNode('root')
    const app = renderer.createApp(compileArchivePage(), {
      active: true,
      permissions: ['archive.view', 'archive.export', 'archive.view_original']
    })
    app.component('el-dialog', { render: () => null })
    app.component('el-table-column', { render: () => null })
    app.component('el-dropdown', { render: () => null })
    app.config.warnHandler = () => {}
    const click = async (label: string) => {
      const node = findNode(root, (n) => Boolean(n.props.onClick) && collectText(n).trim().startsWith(label))
      expect(node, label).toBeDefined()
      await (node!.props.onClick as () => Promise<void> | void)()
      await Vue.nextTick()
    }
    app.mount(root)
    try {
      await click('按人查档')
      const input = findNode(root, (n) => String(n.props.placeholder ?? '').includes('完整工资变动履历'))!
      expect(input).toBeDefined()
      ;(input.props['onUpdate:modelValue'] as (v: string) => void)('张')
      await Vue.nextTick()
      await click('查找全部档案')
      await vi.waitFor(() => expect(searchPersonRecords).toHaveBeenCalledWith('张'))
      await vi.waitFor(() => expect(collectText(root)).toContain('切换教职工'))
      const text = collectText(root)
      expect(text).toContain('共找到 2 人 / 3 条历年变动记录')
      expect(text).toContain('累计月增资：700 元')
      expect(text).toContain('专技11级 → 专技10级')

      await click('导出此人变动表')
      expect(exportRosterExcel).toHaveBeenCalledWith({ year: null, changeType: 'all', keyword: '1001' })

      await click('张伟')
      await vi.waitFor(() => expect(collectText(root)).toContain('累计月增资：200 元'))
    } finally {
      app.unmount()
    }
  })
})
