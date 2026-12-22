import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { compileScript, parse } from '@vue/compiler-sfc'
import ts from 'typescript'
import * as Vue from 'vue'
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

function compileArchivePage(): Component {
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
    if (id === 'element-plus') {
      return {
        ElMessage: { error: vi.fn(), warning: vi.fn(), success: vi.fn(), info: vi.fn() },
        ElMessageBox: { confirm: vi.fn(), alert: vi.fn() }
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
      await vi.waitFor(() => expect(api.getRosterTable).toHaveBeenCalledTimes(1))
      expect(api.viewOriginal).not.toHaveBeenCalled()
      await click('问题汇总')
      await vi.waitFor(() => expect(api.viewOriginal).toHaveBeenCalledWith('file-p1'))
      const table = findNode(root, (n) => Boolean(n.props.onRowClick))!
      expect(table).toBeDefined()
      ;(table.props.onRowClick as (row: unknown) => void)(issue)
      await vi.waitFor(() => expect(findNode(root, (n) => n.type === 'img')?.props.src).toBe('slice-r2'))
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
      expect(collectText(root)).toContain('当前批次无异常问题')
    } finally {
      app.unmount()
    }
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
})
