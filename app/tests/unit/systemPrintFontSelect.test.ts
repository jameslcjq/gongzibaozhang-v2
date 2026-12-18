import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { compileScript, parse } from '@vue/compiler-sfc'
import { transformSync } from 'esbuild'
import * as Vue from 'vue'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import * as printSettings from '../../src/shared/reportPrintSettings'

type Node = { tag: string; text: string; props: Record<string, unknown>; children: Node[]; parent: Node | null }
const node = (tag: string, text = ''): Node => ({ tag, text, props: {}, children: [], parent: null })
const loadFonts = vi.fn()
const changes = vi.fn()
let component: Vue.Component
let app: Vue.App | undefined
let root: Node
let model: { modelValue: string; disabled: boolean }

const renderer = Vue.createRenderer<Node, Node>({
  createElement: (tag) => node(tag), createText: (text) => node('#text', text), createComment: (text) => node('#comment', text),
  setText: (target, text) => { target.text = text },
  setElementText: (target, text) => { target.text = text; target.children = [] },
  patchProp: (target, key, _before, after) => { target.props[key] = after },
  parentNode: (target) => target.parent,
  nextSibling: (target) => target.parent?.children[target.parent.children.indexOf(target) + 1] ?? null,
  insert: (child, parent, anchor = null) => {
    if (child.parent) child.parent.children.splice(child.parent.children.indexOf(child), 1)
    const index = anchor ? parent.children.indexOf(anchor) : -1
    if (index < 0) parent.children.push(child); else parent.children.splice(index, 0, child)
    child.parent = parent
  },
  remove: (target) => { if (target.parent) target.parent.children.splice(target.parent.children.indexOf(target), 1) }
})

beforeAll(() => {
  const filename = resolve('src/renderer/src/components/SystemPrintFontSelect.vue')
  const { descriptor } = parse(readFileSync(filename, 'utf8'), { filename })
  const script = compileScript(descriptor, { id: 'system-print-font-select-test', inlineTemplate: true })
  const { code } = transformSync(script.content, { loader: 'ts', format: 'cjs' })
  const module = { exports: {} as { default?: Vue.Component } }
  new Function('require', 'exports', 'module', code)((name: string) => {
    if (name === 'vue') return Vue
    if (name.endsWith('/reportPrintSettings')) return printSettings
    if (name.endsWith('/systemPrintFonts')) return { loadSystemPrintFonts: loadFonts }
    throw new Error('意外组件依赖：' + name)
  }, module.exports, module)
  component = module.exports.default!
})
afterEach(() => { app?.unmount(); app = undefined; loadFonts.mockReset(); changes.mockReset() })

async function settle(): Promise<void> { await Promise.resolve(); await Promise.resolve(); await Vue.nextTick() }
async function mount(value: string): Promise<void> {
  root = node('root'); model = Vue.reactive({ modelValue: value, disabled: false })
  app = renderer.createApp({ render: () => Vue.h(component, { ...model, 'onUpdate:modelValue': (next: string) => { model.modelValue = next }, onChange: changes }) })
  for (const name of ['ElSelect', 'ElOption', 'ElButton']) app.component(name, Vue.defineComponent({
    inheritAttrs: false,
    setup(_props, { attrs, slots }) { return () => Vue.h(name, { ...attrs }, slots.default?.()) }
  }))
  app.mount(root); await settle()
}
function nodes(target = root): Node[] { return [target, ...target.children.flatMap((child) => nodes(child))] }
function text(): string { return nodes().map((item) => item.text).join(' ') }
function byTag(tag: string): Node { return nodes().find((item) => item.tag === tag)! }

describe('R-PRINT-20261017-01 本机字体下拉的实际Vue行为', () => {
  it('已保存字体缺失时保留选择并提示，刷新列表恢复后无需偷偷换字体', async () => {
    loadFonts.mockResolvedValue([])
    await mount('Fictional CJK')
    expect(model.modelValue).toBe('Fictional CJK')
    expect(text()).toContain('所选字体在本机不可用')
    expect(changes).not.toHaveBeenCalled()
    loadFonts.mockResolvedValue([{ family: 'Fictional CJK', displayName: '虚构中文' }])
    await (byTag('ElButton').props.onClick as () => Promise<void>)()
    await settle()
    expect(model.modelValue).toBe('Fictional CJK')
    expect(text()).not.toContain('所选字体在本机不可用')
    expect(text()).toContain('工资发放汇总 123,456.78')
    expect(changes).not.toHaveBeenCalled()
  })

  it('用户选择才更新设置和change事件，模板默认项始终可选', async () => {
    loadFonts.mockResolvedValue([{ family: 'Fictional CJK', displayName: '虚构中文' }])
    await mount('')
    const selector = byTag('ElSelect')
    expect(selector.props.filterable).toBeDefined()
    expect(nodes().some((item) => item.tag === 'ElOption' && item.props.value === '')).toBe(true)
    ;(selector.props['onUpdate:modelValue'] as (value: string) => void)('Fictional CJK')
    await settle()
    expect(model.modelValue).toBe('Fictional CJK')
    expect(changes).toHaveBeenCalledExactlyOnceWith('Fictional CJK')
  })

  it('系统读取失败时展示原因，不用预设列表伪装成功', async () => {
    loadFonts.mockRejectedValue(new Error('虚构字体服务不可用'))
    await mount('原来选择')
    expect(text()).toContain('虚构字体服务不可用')
    expect(model.modelValue).toBe('原来选择')
    expect(changes).not.toHaveBeenCalled()
  })
})
