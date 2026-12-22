import { existsSync, readFileSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { compileScript, parse } from '@vue/compiler-sfc'
import { transformSync } from 'esbuild'
import { afterEach, describe, expect, it, vi } from 'vitest'

const require = createRequire(import.meta.url)
const Vue = require('vue')

type HostNode = {
  type: string
  text: string
  props: Record<string, unknown>
  children: HostNode[]
  parent?: HostNode
  style: Record<string, unknown>
}

const createNode = (type: string, text = ''): HostNode => ({
  type,
  text,
  props: {},
  children: [],
  style: {}
})

const renderer = Vue.createRenderer({
  createElement: (type: string) => createNode(type),
  createText: (text: string) => createNode('#text', text),
  createComment: (text: string) => createNode('#comment', text),
  setText: (n: HostNode, text: string) => {
    n.text = text
  },
  setElementText: (n: HostNode, text: string) => {
    n.text = text
    n.children = []
  },
  parentNode: (n: HostNode) => n.parent,
  nextSibling: (n: HostNode) =>
    n.parent?.children[n.parent.children.indexOf(n) + 1],
  patchProp: (n: HostNode, key: string, _old: unknown, value: unknown) => {
    n.props[key] = value
  },
  insert: (n: HostNode, parent: HostNode, anchor?: HostNode) => {
    if (n.parent) n.parent.children.splice(n.parent.children.indexOf(n), 1)
    n.parent = parent
    const index = anchor ? parent.children.indexOf(anchor) : -1
    if (index < 0) parent.children.push(n)
    else parent.children.splice(index, 0, n)
  },
  remove: (n: HostNode) => {
    if (n.parent) n.parent.children.splice(n.parent.children.indexOf(n), 1)
  }
})

function loadMonthlyPayrollPageComponent(captureSyncRefresh?: (callback: () => Promise<void>) => void) {
  const appDir = resolve('.')
  const targetPath = resolve('src/renderer/src/components/MonthlyPayrollPage.vue')
  const cache = new Map<string, { exports: any }>()
  const messages = Object.assign(vi.fn(), {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn()
  })
  const messageBox = {
    confirm: vi.fn(async () => 'confirm'),
    alert: vi.fn(async () => 'confirm'),
    prompt: vi.fn(async () => ({ value: '' }))
  }

  function resolveLocalModule(fromDir: string, id: string): string | null {
    if (existsSync(id) && statSync(id).isFile()) return id
    let base: string | null = null
    if (id.startsWith('@shared/')) {
      base = join(appDir, 'src/shared', id.slice('@shared/'.length))
    } else if (id.startsWith('~/')) {
      base = join(appDir, 'src/shared', id.slice('~/'.length))
    } else if (id.startsWith('@renderer/')) {
      base = join(appDir, 'src/renderer/src', id.slice('@renderer/'.length))
    } else if (id.startsWith('@/')) {
      base = join(appDir, 'src/renderer/src/reimbursement', id.slice('@/'.length))
    } else if (id.startsWith('.')) {
      base = resolve(fromDir, id)
    }
    if (!base) return null

    for (const ext of ['', '.ts', '.vue', '/index.ts']) {
      const candidate = base + ext
      if (existsSync(candidate) && statSync(candidate).isFile()) {
        return candidate
      }
    }
    return null
  }

  function customRequire(fromDir: string, id: string): any {
    if (id === 'vue') return Vue
    if (id === 'element-plus' || id.startsWith('element-plus/')) {
      return { ElMessage: messages, ElMessageBox: messageBox, default: {} }
    }
    if (id === '@element-plus/icons-vue') {
      return new Proxy({}, { get: () => ({ render: () => null }) })
    }
    if (id.endsWith('syncDataRefresh')) {
      return { watchSyncDataRefresh: (_active: unknown, callback: () => Promise<void>) => { captureSyncRefresh?.(callback); return () => {} }, notifySyncDataChanged: () => {} }
    }

    const fullPath = resolveLocalModule(fromDir, id)
    if (!fullPath) return require(id)

    if (fullPath.endsWith('.vue') && fullPath !== targetPath) {
      return { default: { render: () => null } }
    }

    const cached = cache.get(fullPath)
    if (cached) return cached.exports

    const mod = { exports: {} as any }
    cache.set(fullPath, mod)

    let content = readFileSync(fullPath, 'utf8')
    if (fullPath.endsWith('.vue')) {
      const descriptor = parse(content).descriptor
      content = compileScript(descriptor, {
        id: 'monthly-payroll-page-test',
        inlineTemplate: true
      }).content
    }
    const js = transformSync(content, {
      loader: 'ts',
      format: 'cjs',
      target: 'es2022'
    }).code
    new Function('module', 'exports', 'require', js)(
      mod,
      mod.exports,
      (depId: string) => customRequire(dirname(fullPath), depId)
    )
    return mod.exports
  }

  return customRequire(dirname(targetPath), targetPath).default
}

const collectText = (n: HostNode): string =>
  n.type === '#comment' ? '' : n.text + n.children.map(collectText).join('')

describe('MonthlyPayrollPage.vue SFC 挂载回归（防止 <script setup> TDZ 白屏）', () => {
  const pendingApps: any[] = []

  afterEach(() => {
    pendingApps.splice(0).forEach((app) => app.unmount())
    vi.unstubAllGlobals()
    vi.clearAllMocks()
  })

  it('setup 同步期求值（含 immediate watch 与 composable 解构）正常完成并渲染非空视图', async () => {
    let refreshFromSync: (() => Promise<void>) | undefined
    const MonthlyPayrollPage = loadMonthlyPayrollPageComponent(callback => { refreshFromSync = callback })
    const prewarmMonthlyPayrollPrintSummary = vi.fn(async () => undefined)
    const salaryApi = new Proxy(
      {
        prewarmMonthlyPayrollPrintSummary,
        listMonthlyPayrollRuns: vi.fn(async () => []),
        listMonthlyPayrollSourceVersions: vi.fn(async () => []),
        listPrinters: vi.fn(async () => []),
        getMonthlyPayrollPrintSettings: vi.fn(async () => ({
          reportPrinterName: '',
          reportOffsetX: 3,
          reportScale: 100,
          voucherPrinterName: '',
          voucherOffsetX: 10,
          voucherOffsetY: 10,
          salaryPaper: 'small'
        })),
        getMonthlyPayrollSettings: vi.fn(async () => ({
          taxField: '补扣工资',
          dataSourceMode: 'salary-workbook',
          remoteTownshipAllowance: 0
        })),
        getUnitSettings: vi.fn(async () => ({
          unitFullName: '虚构测试学校',
          unitImportCode: '000001',
          hasTemporaryStaff: false
        }))
      },
      {
        get(target, prop) {
          if (prop in target) return (target as Record<PropertyKey, unknown>)[prop]
          return vi.fn(async () => undefined)
        }
      }
    )

    vi.stubGlobal('window', {
      salaryApi,
      setTimeout,
      clearTimeout
    })
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => undefined,
      removeItem: () => undefined
    })
    vi.stubGlobal('document', {
      visibilityState: 'visible',
      head: { appendChild: () => undefined },
      createElement: () => ({ remove: () => undefined, style: {} })
    })

    const root = createNode('root')
    const app = renderer.createApp(MonthlyPayrollPage, {
      importWatcher: {
        folderPath: 'D:/fictional-import',
        watching: true,
        processing: false,
        logs: [],
        monthlyPayroll: {
          salaryWorkbookPath: 'D:/fictional-import/2026-12工资表.xlsx',
          salaryWorkbookName: '2026-12工资表.xlsx',
          taxWorkbookPath: 'D:/fictional-import/2026-12个税.xlsx',
          taxWorkbookName: '2026-12个税.xlsx'
        }
      },
      loading: false,
      refreshKey: 0
    })

    app.component('el-table', { setup: () => () => Vue.h('el-table') })
    app.component('el-table-column', { setup: () => () => null })
    app.directive('loading', {})
    app.config.warnHandler = () => undefined

    app.mount(root)
    pendingApps.push(app)

    await Promise.resolve()
    await Vue.nextTick()

    expect(root.children.length).toBeGreaterThan(0)
    expect(root.children[0]?.type).not.toBe('#comment')
    expect(collectText(root)).toContain('工资表 Excel')
    expect(prewarmMonthlyPayrollPrintSummary).toHaveBeenCalledWith({
      salaryWorkbookPath: 'D:/fictional-import/2026-12工资表.xlsx',
      taxWorkbookPath: 'D:/fictional-import/2026-12个税.xlsx'
    })
    // After initial mounted reads settle, one sync event must not call history or source IPC twice.
    for (let index = 0; index < 5; index++) { await Vue.nextTick(); await Promise.resolve() }
    salaryApi.listMonthlyPayrollRuns.mockClear()
    salaryApi.listMonthlyPayrollSourceVersions.mockClear()
    salaryApi.getUnitSettings.mockClear()
    salaryApi.getMonthlyPayrollSettings.mockClear()
    expect(refreshFromSync).toBeDefined()
    await refreshFromSync!()
    expect(salaryApi.listMonthlyPayrollRuns).toHaveBeenCalledTimes(1)
    expect(salaryApi.listMonthlyPayrollRuns).toHaveBeenCalledWith({ year: expect.any(Number), month: expect.any(Number) })
    expect(salaryApi.listMonthlyPayrollSourceVersions).toHaveBeenCalledTimes(1)
    expect(salaryApi.getUnitSettings).toHaveBeenCalledTimes(1)
    expect(salaryApi.getMonthlyPayrollSettings).toHaveBeenCalledTimes(1)
  })
})
