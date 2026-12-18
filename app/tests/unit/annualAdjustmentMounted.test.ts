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
const source = readFileSync(resolve('src/renderer/src/components/AnnualAdjustmentPage.vue'), 'utf8')
const descriptor = parse(source).descriptor
const compiled = compileScript(descriptor, { id: 'annual-test', inlineTemplate: true })
const js = transformSync(compiled.content, { loader: 'ts', format: 'cjs', target: 'es2022' }).code
const module = { exports: {} as any }
const messages = { success: vi.fn(), error: vi.fn(), warning: vi.fn() }
new Function('module', 'exports', 'require', js)(module, module.exports, (id: string) => {
  if (id === 'vue') return Vue
  if (id === 'element-plus') return { ElMessage: messages }
  if (id.endsWith('InsuranceAssessmentPanel.vue')) return { default: { render: () => null } }
  if (id.endsWith('PageTipsButton.vue')) return { default: { render: () => null } }
  if (id.endsWith('syncDataRefresh')) return { watchSyncDataRefresh: () => () => {} }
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
async function mount(failExport = false) {
  const p = { previewId: 'preview-1', version: 1, executionPeriod: { year: 2026, month: 10 }, unitName: '虚构学校',
    personCount: 1, changedPeopleCount: 1, baseTotal: 1000, housingAmountTotal: 50, autoChanges: [], manualChanges: [],
    missing: [], warnings: [], housingAccountAvailable: false, canWriteSalaryWorkbook: false, dataSourceMode: 'integrated' }
  const result = { previewId: p.previewId, version: 2, reviewPath: 'new-review.xlsx', socialBasePath: 'new-social.xlsx',
    canApply: true, status: 'exported', blockers: [], warnings: [], reviewRows: [], changedPeopleCount: 1, baseTotal: 1000,
    message: '核对文件已生成，尚未写入工资数据库' }
  const api = {
    getMonthlyPayrollSettings: vi.fn(async () => ({ dataSourceMode: 'integrated' })),
    previewSocialInsuranceBase: vi.fn(async () => structuredClone(p)),
    exportSocialInsuranceBase: vi.fn(async () => { if (failExport) throw new Error('保存失败'); return structuredClone(result) }),
    applySocialInsuranceBase: vi.fn(async () => ({ ...result, canApply: false, status: 'applied', integratedApplied: 1, message: '工资数据库已更新' })),
    openLocalPath: vi.fn(async () => '')
  }
  vi.stubGlobal('window', { salaryApi: api })
  const root = node('root')
  const app = renderer.createApp(module.exports.default)
  // Lightweight host components preserve slots/events; the real SFC setup and template are mounted.
  for (const name of ['el-button', 'el-checkbox', 'el-checkbox-group', 'el-steps', 'el-step', 'el-collapse', 'el-collapse-item',
    'el-table', 'el-table-column', 'el-select', 'el-option']) {
    app.component(name, { inheritAttrs: false, setup: (_: unknown, ctx: any) => () =>
      Vue.h(name, ctx.attrs, name === 'el-table' ? [] : ctx.slots.default?.()) })
  }
  app.mount(root); pendingApps.push(app); await tick()
  return { root, api, p }
}
async function click(root: Node, label: string) {
  const button = find(root, label)
  if (!button.props.disabled) await button.props.onClick()
  await tick()
}

it('R-GZ-20261017-ANNUAL-A mounted UI exports first and requires independent confirmation', async () => {
  const { root, api } = await mount()
  await click(root, '下一步：预览')
  expect(api.applySocialInsuranceBase).not.toHaveBeenCalled()
  await click(root, '生成核对表及申报文件')
  expect(api.exportSocialInsuranceBase).toHaveBeenCalledWith({ previewId: 'preview-1', version: 1, batchSelections: [] })
  expect(api.applySocialInsuranceBase).not.toHaveBeenCalled()
  expect(find(root, '确认写入当前工资数据库').props.disabled).toBe(true)
  const checkbox = all(root).find(n => n.type === 'el-checkbox' && text(n).includes('我已核对'))!
  checkbox.props['onUpdate:modelValue'](true); await tick()
  await click(root, '确认写入当前工资数据库')
  expect(api.applySocialInsuranceBase).toHaveBeenCalledExactlyOnceWith({ previewId: 'preview-1', version: 2 })
  expect(text(root)).toContain('工资数据库已更新')
  expect(all(root).some(n => n.type === 'el-button' && text(n) === '确认写入当前工资数据库')).toBe(false)
})

it('R-GZ-20261017-ANNUAL-A mounted UI failed export returns to fresh preview without write', async () => {
  const { root, api } = await mount(true)
  await click(root, '下一步：预览')
  await click(root, '生成核对表及申报文件')
  expect(api.applySocialInsuranceBase).not.toHaveBeenCalled()
  expect(find(root, '下一步：预览')).toBeDefined()
  expect(all(root).some(n => n.type === 'el-button' && text(n) === '确认写入当前工资数据库')).toBe(false)
  expect(messages.error).toHaveBeenCalledWith('保存失败')
})

it('R-GZ-20261017-ANNUAL-REVIEW changed scope discards an in-flight preview response', async () => {
  const { root, api, p } = await mount()
  let finish: (value: typeof p) => void = () => { throw new Error('preview did not start') }
  api.previewSocialInsuranceBase.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  const pending = find(root, '下一步：预览').props.onClick()
  await tick()
  const checkbox = all(root).find(n => n.type === 'el-checkbox' && text(n).includes('不做公积金'))!
  checkbox.props['onUpdate:modelValue'](true); await tick()
  finish(structuredClone(p)); await pending; await tick()
  expect(find(root, '下一步：预览')).toBeDefined()
  expect(all(root).some(n => n.type === 'el-button' && text(n) === '生成核对表及申报文件')).toBe(false)
  expect(api.exportSocialInsuranceBase).not.toHaveBeenCalled()
  expect(api.applySocialInsuranceBase).not.toHaveBeenCalled()
})

