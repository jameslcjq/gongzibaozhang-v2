import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { compileScript, parse } from '@vue/compiler-sfc'
import ts from 'typescript'
import * as Vue from 'vue'
import * as worksheetColumns from '../../src/shared/worksheetColumns'
import * as worksheetViewConfig from '../../src/renderer/src/components/worksheetViewConfig'
import type { Component, App as VueApp } from 'vue'
import type { ImportWatcherStatus } from '../../src/shared/types'
import type { GetTemporaryPayrollLedgerInput, SaveTemporaryPayrollLedgerInput } from '../../src/shared/temporaryPayrollLedger'
import type { TemporaryPayrollReportRequest, TemporaryPayrollTaxReview } from '../../src/shared/temporaryPayrollReport'
import type { TemporaryPayrollImportPreview } from '../../src/shared/temporaryPayroll'
import * as presentation from '../../src/renderer/src/temporary-payroll/temporaryPayrollPresentation'
import * as syncRefresh from '../../src/renderer/src/syncDataRefresh'
import * as reportPrintSettings from '../../src/shared/reportPrintSettings'
import * as printSettingsHelpers from '../../src/renderer/src/printing/printSettings'
import { temporaryLedger, temporaryLedgerRow } from '../fixtures/temporaryPayrollLedger'

/**
 * 编译实际 SFC 并挂载到 Vue 的内存 renderer；Element Plus 只替换其 DOM 外壳。
 * 按真实模板事件操作页面，业务状态、金额计算、异步读取及保存函数均来自生产组件。
 * 不连接 Electron、真实数据库或打印机。
 */
type HostNode = {
  type: string
  text: string
  props: Record<string, unknown>
  children: HostNode[]
  parent: HostNode | null
  style: Record<string, unknown>
}
const node = (type: string, text = ''): HostNode => ({ type, text, props: {}, children: [], parent: null, style: {} })
const message = { error: vi.fn(), warning: vi.fn(), success: vi.fn() }
const messageBox = { confirm: vi.fn(), alert: vi.fn() }
let Page: Component
let mountedApp: VueApp | undefined
let root: HostNode
let page: { confirmLeave(): Promise<boolean>; hasUnsavedChanges: boolean; openSalaryReport(period: string): Promise<void>; changePayrollPeriod(period: string): Promise<void>; openPreview(): Promise<void>; refreshMonth(): Promise<void>; outputEnabled: boolean }
let pageProps: { active: boolean; canEdit: boolean; canExport: boolean; refreshKey: number; reportOnly?: boolean; importWatcher: ImportWatcherStatus | null }

let serverPeriod = '2026-10'

function apiDouble() {
  return {
    appInstance: { importFolder: '/fictional/import' },
    chooseAnnualAdjustmentFiles: vi.fn(async () => [{ filePath: 'D:/fictional-input/校聘工资.xlsx', fileName: '校聘工资.xlsx' }]),
    deleteTemporaryPayrollRecords: vi.fn(async (_request: unknown) => undefined),
    listTemporaryPayrollLedgerPeriods: vi.fn(async () => []),
    getTemporaryPayrollLedger: vi.fn(async (request: GetTemporaryPayrollLedgerInput) => temporaryLedger(
      request.period ?? serverPeriod, [temporaryLedgerRow()],
      request.version === 1 ? { importVersion: 1, isCurrent: false, readOnlyReason: '保留的旧版本，只读。' } : {}
    )),
    saveTemporaryPayrollLedger: vi.fn(async (request: SaveTemporaryPayrollLedgerInput) => temporaryLedger(
      request.period, request.rows.map((row) => temporaryLedgerRow(row)),
      { importVersion: request.expectedVersion + 1, funding: request.funding, remark: request.remark ?? '' }
    )),
    generateTemporaryPayrollAccounting: vi.fn(async (request: unknown) => {
      structuredClone(request)
      return { outputId: 1, salaryFilePath: '/test/salary.xlsx', voucherFilePath: '/test/voucher.xlsx' }
    }),
    previewTemporaryPayrollTax: vi.fn(async (request: TemporaryPayrollReportRequest): Promise<TemporaryPayrollTaxReview> => ({ reviewId: 'test-review', period: request.period, reportPeriod: request.reportPeriod ?? '2026-10', version: request.version, sourceFileName: 'fictional-tax.xlsx', matchedCount: 1, differences: [], unmatched: [], warnings: [], blockers: [] })),
    getTemporaryPayrollReportHtml: vi.fn(async (request: TemporaryPayrollReportRequest) => ({
      period: request.period, version: request.version, includeEmployer: request.includeEmployer ?? false,
      outputId: 0, historical: request.requireCurrent === false, warnings: [],
      html: '<html><body>虚构工资预览 ' + request.period + ' 单位栏=' + String(request.includeEmployer) + '</body></html>'
    })),
    exportTemporaryPayrollReportExcel: vi.fn(async (request: TemporaryPayrollReportRequest) => ({
      ...request, includeEmployer: request.includeEmployer ?? false, outputId: 1,
      historical: request.requireCurrent === false, warnings: [], filePath: '/tmp/synthetic-temporary-payroll.xlsx'
    })),
    exportTemporaryPayrollReportPdf: vi.fn(async (request: TemporaryPayrollReportRequest) => ({
      ...request, includeEmployer: request.includeEmployer ?? false, outputId: 2,
      historical: request.requireCurrent === false, warnings: [], filePath: '/tmp/synthetic-temporary-payroll.pdf'
    })),
    printTemporaryPayrollReport: vi.fn(async (request: TemporaryPayrollReportRequest) => ({
      ...request, includeEmployer: request.includeEmployer ?? false, outputId: 3,
      historical: request.requireCurrent === false, warnings: [], cancelled: false
    })),
    listPrinters: vi.fn(async () => []),
    getMonthlyPayrollPrintSettings: vi.fn(async () => ({
      reportPrinterName: '', reportOffsetX: 3, reportScale: 100, voucherPrinterName: '',
      voucherOffsetX: 10, voucherOffsetY: 10, temporaryPayrollPrinterName: '', temporaryPayrollPaper: 'a4' as const,
      printProfileVersion: 1 as const, reportProfiles: {}
    })),
    setMonthlyPayrollPrintSettings: vi.fn(async (patch) => ({
      ...(await api.getMonthlyPayrollPrintSettings()), ...patch
    })),
    openLocalPath: vi.fn(async () => ''),
    previewTemporaryPayrollImport: vi.fn(async (_file: string, period = serverPeriod) => ({
      period, unitName: '虚构单位', preparedBy: '', existingVersion: 2, hasManualEdits: true,
      sourceContentHash: 'synthetic-bound-preview', personDifferences: [{
        name: '虚构被移除人员', idCard: 'TEST-REMOVED', kind: 'removed', changes: []
      }],
      existingPeopleCount: 2, rowCount: 1, peopleCount: 1, skippedBlankRows: 0,
      grossPay: 1000, deductionTotal: 100, netPay: 900, employerTotal: 200, personalTax: 10,
      addedPeople: [], removedPeople: ['虚构被移除人员'], rowsWithoutIdCard: 0, warnings: [], blockers: [], issues: []
    } satisfies TemporaryPayrollImportPreview)),
    commitTemporaryPayrollImport: vi.fn(async (_file: string, period: string, _options: unknown) => ({
      period, importVersion: 3, rowCount: 1, peopleCount: 1, replacedVersion: 2
    }))
  }
}
let api: ReturnType<typeof apiDouble>

const renderer = Vue.createRenderer<HostNode, HostNode>({
  createElement: (tag) => node(tag),
  createText: (value) => node('#text', value),
  createComment: (value) => node('#comment', value),
  setText: (target, value) => { target.text = value },
  setElementText: (target, value) => { target.text = value; target.children = [] },
  patchProp: (target, key, _previous, next) => { target.props[key] = next },
  parentNode: (target) => target.parent,
  nextSibling: (target) => target.parent?.children[target.parent.children.indexOf(target) + 1] ?? null,
  insert: (child, parent, anchor = null) => {
    if (child.parent) child.parent.children.splice(child.parent.children.indexOf(child), 1)
    const index = anchor ? parent.children.indexOf(anchor) : -1
    if (index < 0) parent.children.push(child)
    else parent.children.splice(index, 0, child)
    child.parent = parent
  },
  remove: (target) => {
    if (target.parent) target.parent.children.splice(target.parent.children.indexOf(target), 1)
    target.parent = null
  }
})

function shell(name: string): Component {
  return Vue.defineComponent({
    name, inheritAttrs: false, props: ['modelValue'],
    setup(props, { attrs, slots }) {
      return () => Vue.h(name, { ...attrs, modelValue: props.modelValue }, [
        ...(slots.default?.({}) ?? []), ...(slots.footer?.({}) ?? [])
      ])
    }
  })
}

const DialogShell = Vue.defineComponent({
  inheritAttrs: false, props: ['modelValue'],
  setup(props, { attrs, slots }) {
    return () => Vue.h('el-dialog', { ...attrs, modelValue: props.modelValue },
      props.modelValue ? [...(slots.default?.({}) ?? []), ...(slots.footer?.({}) ?? [])] : []
    )
  }
})
const TableShell = Vue.defineComponent({
  inheritAttrs: false,
  setup(_props, { attrs, slots }) {
    Vue.provide('test-table-rows', () => attrs.data as Record<string, unknown>[])
    return () => Vue.h('el-table', { ...attrs }, slots.default?.({}))
  }
})
const ColumnShell = Vue.defineComponent({
  inheritAttrs: false, props: ['label', 'prop', 'type'],
  setup(props, { attrs, slots }) {
    const getRows = Vue.inject<() => Record<string, unknown>[]>('test-table-rows', () => [])
    return () => {
      const grouping = ['工资收入', '个人代扣', '单位承担（不扣个人实发）'].includes(props.label)
      const body = grouping ? slots.default?.({}) : getRows().flatMap((row) =>
        slots.default ? slots.default({ row }) : [String(row[props.prop] ?? '')]
      )
      return Vue.h('el-table-column', { ...attrs, label: props.label, prop: props.prop }, body)
    }
  }
})

beforeAll(() => {
  const filename = resolve(process.cwd(), 'src/renderer/src/components/TemporaryPayrollPage.vue')
  // Preserve output-service UI regressions through test-only exposure after its public entry is removed.
  const { descriptor } = parse(readFileSync(filename, 'utf8').replace(
    'defineExpose({ confirmLeave, hasUnsavedChanges, openSalaryReport, openHistoricalReport })',
    'defineExpose({ confirmLeave, hasUnsavedChanges, openSalaryReport, changePayrollPeriod, openPreview, refreshMonth, outputEnabled })'
  ), { filename })
  const script = compileScript(descriptor, { id: 'temporary-payroll-mounted-test', inlineTemplate: true })
  const compiled = ts.transpileModule(script.content, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
  }).outputText
  const exports: Record<string, unknown> = {}
  const requireForPage = (name: string): unknown => {
    if (name === 'vue') return { ...Vue, Transition: shell('transition') }
    if (name === 'element-plus') return { ElMessage: message, ElMessageBox: messageBox }
    if (name === '@element-plus/icons-vue') return new Proxy({}, { get: () => shell('icon') })
    if (name === '../syncDataRefresh') return syncRefresh
    if (name === '@shared/reportPrintSettings') return reportPrintSettings
    if (name === '../printing/printSettings') return printSettingsHelpers
    if (name === '@shared/worksheetColumns') return worksheetColumns
    if (name === './worksheetViewConfig') return worksheetViewConfig
    if (name === './SalaryAdjustmentActions.vue') return { default: shell('salary-adjustment-actions') }
    if (name === './WorksheetView.vue') {
      const path = resolve(process.cwd(), 'src/renderer/src/components/WorksheetView.vue')
      const parsed = parse(readFileSync(path, 'utf8'), { filename: path })
      const compiledView = ts.transpileModule(compileScript(parsed.descriptor, { id: 'worksheet-view-test', inlineTemplate: true }).content, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText
      const output: Record<string, unknown> = {}
      new Function('require', 'exports', compiledView)(requireForPage, output)
      return output
    }
    if (name === './SystemPrintFontSelect.vue') return { default: shell('system-print-font-select') }
    if (name === '../temporary-payroll/temporaryPayrollPresentation') return presentation
    throw new Error('Unexpected runtime dependency in actual page: ' + name)
  }
  new Function('require', 'exports', compiled)(requireForPage, exports)
  Page = exports.default as Component
})

beforeEach(() => {
  serverPeriod = '2026-10'
  api = apiDouble()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-10-17T10:00:00Z'))
  for (const mock of Object.values(message)) mock.mockReset()
  messageBox.confirm.mockReset().mockResolvedValue('confirm')
  messageBox.alert.mockReset().mockResolvedValue('confirm')
  vi.stubGlobal('window', { salaryApi: api, addEventListener: vi.fn(), removeEventListener: vi.fn() })
})

afterEach(() => {
  mountedApp?.unmount()
  mountedApp = undefined
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

async function settle(): Promise<void> {
  for (let index = 0; index < 8; index += 1) { await Promise.resolve(); await Vue.nextTick() }
}

async function mountPage(overrides: Partial<typeof pageProps> = {}): Promise<void> {
  pageProps = Vue.reactive({ active: true, canEdit: true, canExport: true, refreshKey: 0, importWatcher: null, ...overrides })
  const child = Vue.ref<typeof page>()
  const wrapper = Vue.defineComponent({ setup: () => () => Vue.h(Page, { ...pageProps, ref: child }) })
  root = node('root')
  mountedApp = renderer.createApp(wrapper)
  for (const name of [
    'el-tag', 'el-date-picker', 'el-select', 'el-option', 'el-alert', 'el-input', 'el-button', 'el-checkbox',
    'el-icon', 'el-tooltip', 'el-dropdown', 'el-dropdown-menu', 'el-dropdown-item', 'el-popover', 'el-button-group',
    'el-collapse', 'el-collapse-item', 'el-form', 'el-form-item', 'el-input-number', 'el-empty'
  ]) mountedApp.component(name, shell(name))
  mountedApp.component('el-auto-resizer', Vue.defineComponent({ setup: (_, { slots }) => () => Vue.h('auto-resizer', slots.default?.({ width: 1400, height: 600 })) }))
  mountedApp.component('el-table-v2', Vue.defineComponent({
    inheritAttrs: false, setup: (_, { attrs }) => () => {
      const columns = attrs.columns as Array<{ title: string; dataKey: string; cellRenderer?: (args: unknown) => unknown }>
      const rows = attrs.data as Record<string, unknown>[]
      return Vue.h('el-table-v2', { ...attrs, 'data-testid': 'ledger-table' }, [
        Vue.h('thead', columns.map(column => Vue.h('th', column.title))),
        ...rows.map((row, rowIndex) => Vue.h('tr', { onClick: () => (attrs.rowEventHandlers as { onClick?: (arg: unknown) => void })?.onClick?.({ rowData: row }) },
          columns.map(column => Vue.h('td', column.cellRenderer ? column.cellRenderer({ rowData: row, rowIndex, cellData: row[column.dataKey] }) as Vue.VNode : String(row[column.dataKey] ?? '')))))
      ])
    }
  }))
  mountedApp.component('el-dialog', DialogShell)
  mountedApp.component('el-table', TableShell)
  mountedApp.component('el-table-column', ColumnShell)
  mountedApp.directive('loading', {})
  mountedApp.mount(root)
  await settle()
  page = child.value!
}

function nodes(target: HostNode = root): HostNode[] {
  return [target, ...target.children.flatMap((child) => nodes(child))]
}
function byTestId(id: string): HostNode {
  let result = nodes().find((candidate) => candidate.props['data-testid'] === id)
  if (!result && /^ledger-(edit|delete)-\d+$/.test(id)) {
    const [, operation, index] = id.match(/^ledger-(edit|delete)-(\d+)$/)!
    result = nodes().filter(candidate => candidate.type === 'button' && String(candidate.props.class).includes('virtual-action-button') && textOf(candidate).includes(operation === 'edit' ? '编辑' : '删除'))[Number(index) - 1]
  }
  if (!result && id === 'ledger-search') result = nodes().find(candidate => candidate.type === 'el-input' && candidate.props.placeholder === '搜索本表')
  if (!result) throw new Error('Missing actual rendered control ' + id)
  return result
}
function textOf(target: HostNode = root): string {
  return [target.text, ...target.children.map(textOf)].join(' ')
}
function invoke(id: string, event: string, value?: unknown): unknown {
  const handler = byTestId(id).props[event]
  if (typeof handler !== 'function') throw new Error('Missing rendered handler ' + id + ' / ' + event)
  return handler(event === 'onClick' && value === undefined ? { stopPropagation() {} } : value)
}
async function action(id: string, event = 'onClick', value?: unknown): Promise<void> {
  await invoke(id, event, value)
  await settle()
}
async function editBasicSalary(amount: number, save = true): Promise<void> {
  await action('ledger-edit-1')
  await action('amount-earnings-basicSalary', 'onUpdate:modelValue', amount)
  if (save) await action('editor-apply')
}

describe('临时工资页面实际挂载交互', () => {
  it('36个月中仅加载未封存的工资明细', async () => {
    api.listTemporaryPayrollLedgerPeriods.mockResolvedValueOnce(Array.from({ length: 35 }, (_, i) => ({
      period: new Date(Date.UTC(2023, 10 + i, 1)).toISOString().slice(0, 7), status: 'archived'
    })) as never[])
    await mountPage()
    expect(api.getTemporaryPayrollLedger).toHaveBeenCalledTimes(1)
    expect(api.getTemporaryPayrollLedger).toHaveBeenCalledWith({})
  })

  it('R-SCHOOLHIRE-PICKER-20261018: 不依赖监控文件，选文件并确认后导入', async () => {
    await mountPage()
    expect(byTestId('ledger-import').props.disabled).toBe(false)
    expect(nodes().some(entry => ['ledger-refresh', 'ledger-preview'].includes(String(entry.props['data-testid'])))).toBe(false)
    await action('ledger-import')
    expect(api.chooseAnnualAdjustmentFiles).toHaveBeenCalledWith({ title: '选择校聘工资表', multi: false })
    expect(api.previewTemporaryPayrollImport).toHaveBeenCalledWith('D:/fictional-input/校聘工资.xlsx')
    expect(api.commitTemporaryPayrollImport).toHaveBeenCalledWith('D:/fictional-input/校聘工资.xlsx', '2026-10', expect.objectContaining({ sourceContentHash: 'synthetic-bound-preview' }))
  })

  it('R-SCHOOLHIRE-PICKER-20261018: 取消选文件不丢弃未保存编辑、不调用导入', async () => {
    await mountPage()
    await editBasicSalary(1600, false)
    api.chooseAnnualAdjustmentFiles.mockResolvedValueOnce(null)
    await action('ledger-import')
    expect(api.chooseAnnualAdjustmentFiles).toHaveBeenCalledTimes(1)
    expect(page.hasUnsavedChanges).toBe(true)
    expect(api.previewTemporaryPayrollImport).not.toHaveBeenCalled()
    expect(api.commitTemporaryPayrollImport).not.toHaveBeenCalled()
  })

  it('R-SCHOOLHIRE-RECORDS-20261019: 年度月份在行中，新增和编辑逐条保存', async () => {
    serverPeriod = '2026-08'
    await mountPage()
    expect(api.getTemporaryPayrollLedger).toHaveBeenCalledWith({})
    expect(byTestId('ledger-table').props.data).toEqual([expect.objectContaining({ 业务年度: 2026, 月份: '202608' })])
    for (const id of ['ledger-period', 'ledger-month', 'ledger-version', 'ledger-save', 'ledger-month-totals']) expect(nodes().some(entry => entry.props['data-testid'] === id)).toBe(false)
    expect(textOf(byTestId('ledger-add'))).toContain('记录')
    await editBasicSalary(1200)
    expect(api.saveTemporaryPayrollLedger.mock.calls[0][0].period).toBe('2026-08')
    expect(page.hasUnsavedChanges).toBe(false)
  })

  it('R-SCHOOLHIRE-20261018: 切换所属月取消时保留草稿和原月份', async () => {
    await mountPage()
    await editBasicSalary(1500, false)
    messageBox.confirm.mockRejectedValueOnce('cancel')
    await page.changePayrollPeriod('2026-09'); await settle()
    expect(byTestId('record-period').props.modelValue).toBe('2026-10')
    expect(byTestId('amount-earnings-basicSalary').props.modelValue).toBe(1500)
    expect(page.hasUnsavedChanges).toBe(true)
    expect(api.getTemporaryPayrollLedger).toHaveBeenCalledTimes(2)
  })

  it('R-GZ-20261017-WF: 无法确定正式工资月份时显示错误，不使用自然月创建空台账', async () => {
    api.getTemporaryPayrollLedger.mockRejectedValueOnce(new Error('三张工资表里没有数据，无法判断当前月份。'))
    await mountPage()
    expect(nodes().some(entry => String(entry.props.title).includes('无法判断当前月份'))).toBe(true)
    expect(nodes().some(entry => entry.props['data-testid'] === 'ledger-save')).toBe(false)
    expect(api.saveTemporaryPayrollLedger).not.toHaveBeenCalled()
  })

  it('R-SCHOOLHIRE-RECORDS-20261019: v3单行表头及点击记录显示详情', async () => {
    await mountPage()
    const headers = nodes().filter(entry => entry.type === 'th').map(textOf)
    for (const label of ['业务年度', '月份', '岗位', '银行账号', '基本工资', '其他工资', '代扣合计', '实发合计', '养老单位', '基本医疗单位', '失业单位', '工伤单位', '生育单位', '公积金单位', '单位承担合计']) expect(headers).toContain(label)
    for (const label of ['工资收入', '个人代扣', '单位承担', '部门或年级', '津贴补贴', '绩效工资', '大额医疗个人', '考勤扣款']) expect(headers).not.toContain(label)
    const records = byTestId('ledger-table').props.data as Record<string, unknown>[]
    expect(records[0]).toMatchObject({ 月份: '202610', 实发合计: 900, 单位承担合计: 200 })
    const click = nodes().find(entry => entry.type === 'tr')!.props.onClick as () => void
    click(); await settle()
    const detail = nodes().find(entry => entry.type === 'aside')!
    expect(textOf(detail)).toContain('0000123456')
    expect(textOf(detail)).toContain('业务年度')
    expect(textOf(detail)).toContain('202610')
    expect(nodes().some(entry => String(entry.props.class).includes('ws-detail-unit'))).toBe(false)
  })

  it('编辑完整档案逐条保存，保留资金、参保未知和银行前导零', async () => {
    const saved = temporaryLedger()
    saved.funding.salary.fundNature = '虚构资金'
    api.getTemporaryPayrollLedger.mockResolvedValue(saved)
    await mountPage()
    await editBasicSalary(1200)
    expect(api.saveTemporaryPayrollLedger).toHaveBeenCalledTimes(1)
    const request = api.saveTemporaryPayrollLedger.mock.calls[0][0]
    expect(request).toMatchObject({ period: '2026-10', expectedVersion: 2,
      funding: { salary: { fundNature: '虚构资金', budgetProject: '', paymentChannel: '' } } })
    expect(request.rows[0]).toMatchObject({ earnings: { basicSalary: 1200 }, bankAccount: '0000123456', bankName: '虚构测试银行',
      jobTitle: '服务岗位', businessType: '临时工资', taxIncomeCategory: '工资薪金',
      coverage: { unemployment: null, injury: false }, bases: { unemployment: null, injury: 0 } })
    expect(page.hasUnsavedChanges).toBe(false)
  })

  it('R-SCHOOLHIRE-ZERO-20261019: 清空金额与明确填写0均按0保存', async () => {
    await mountPage()
    await action('ledger-edit-1')
    await action('amount-employerInsurance-medical-large', 'onUpdate:modelValue', undefined)
    await action('amount-otherDeductions-otherDeduction', 'onUpdate:modelValue', 0)
    await action('editor-apply')
    const row = api.saveTemporaryPayrollLedger.mock.calls[0][0].rows[0]
    expect(row.employerInsurance['medical-large']).toBe(0)
    expect(row.otherDeductions.otherDeduction).toBe(0)
    expect(textOf()).not.toContain('未填')
  })

  it('保存并发失败保留编辑窗口，取消离开不会丢失草稿，重试只保存一行', async () => {
    api.saveTemporaryPayrollLedger.mockRejectedValueOnce(new Error('本月已经更新，请重新核对。'))
    await mountPage()
    await editBasicSalary(1300)
    expect(page.hasUnsavedChanges).toBe(true)
    expect(byTestId('ledger-editor').props.modelValue).toBe(true)
    expect(nodes().some(entry => String(entry.props.title).includes('编辑已保留'))).toBe(true)
    expect(byTestId('amount-earnings-basicSalary').props.modelValue).toBe(1300)
    messageBox.confirm.mockRejectedValueOnce('cancel')
    expect(await page.confirmLeave()).toBe(false)
    expect(page.hasUnsavedChanges).toBe(true)
    expect(byTestId('amount-earnings-basicSalary').props.modelValue).toBe(1300)
    await action('editor-apply')
    expect(api.saveTemporaryPayrollLedger.mock.calls[1][0].rows).toHaveLength(1)
    expect(page.hasUnsavedChanges).toBe(false)
  })

  it('R-SCHOOLHIRE-20261018: 刷新保留所属月，取消保留未保存内容', async () => {
    await mountPage()
    await editBasicSalary(1500, false)
    messageBox.confirm.mockRejectedValueOnce('cancel')
    serverPeriod = '2026-11'
    await page.refreshMonth(); await settle()
    expect(byTestId('record-period').props.modelValue).toBe('2026-10')
    expect(api.getTemporaryPayrollLedger).toHaveBeenCalledTimes(2)
    await page.refreshMonth(); await settle()
    expect(api.getTemporaryPayrollLedger).toHaveBeenLastCalledWith({ period: '2026-10' })
    expect(byTestId('ledger-table').props.data).toEqual([expect.objectContaining({ 月份: '202610' })])
    expect(page.hasUnsavedChanges).toBe(false)
  })

  it('R-GZ-20261017-WF: 快速刷新当前工资，较早请求迟到不能覆盖新月', async () => {
    await mountPage()
    let resolveNovember!: (value: ReturnType<typeof temporaryLedger>) => void
    api.getTemporaryPayrollLedger.mockImplementation((request) => serverPeriod === '2026-11'
      ? new Promise((resolveValue) => { resolveNovember = resolveValue })
      : Promise.resolve(temporaryLedger(request.period ?? serverPeriod, [temporaryLedgerRow({ name: '十二月虚构人员' })])))
    serverPeriod = '2026-11'
    const pending = page.changePayrollPeriod('2026-11')
    await settle()
    serverPeriod = '2026-12'
    await page.changePayrollPeriod('2026-12'); await settle()
    resolveNovember(temporaryLedger('2026-11', [temporaryLedgerRow({ name: '十一月迟到人员' })]))
    await pending
    await settle()
    expect(byTestId('ledger-table').props.data).toEqual([expect.objectContaining({ 月份: '202612' })])
    expect((byTestId('ledger-table').props.data as { 姓名: string }[]).map((row) => row.姓名)).toEqual(['十二月虚构人员'])
  })

  it('搜索只改列表展示，不改全月输出范围', async () => {
    api.getTemporaryPayrollLedger.mockImplementation(async request => temporaryLedger(request.period ?? serverPeriod, [
      temporaryLedgerRow(), temporaryLedgerRow({ rowIndex: 2, name: '虚构人员乙', idCard: 'TEST-2', department: '另一部门' })]))
    await mountPage()
    await action('ledger-search', 'onUpdate:modelValue', '虚构人员甲')
    await new Promise(resolve => setTimeout(resolve, 350)); await settle()
    expect(byTestId('ledger-table').props.data).toHaveLength(1)
    expect((byTestId('ledger-table').props.data as Record<string, unknown>[])[0].实发合计).toBe(900)
    await page.openPreview(); await settle()
    expect(api.getTemporaryPayrollReportHtml.mock.calls[0][0]).not.toHaveProperty('keyword')
    expect(textOf(byTestId('ledger-output-dialog'))).toContain('搜索不会缩减全月输出')
  })

  it('服务端只读快照保留详情与输出，不冒充当前版本', async () => {
    api.getTemporaryPayrollLedger.mockResolvedValueOnce(temporaryLedger(serverPeriod, [temporaryLedgerRow()], { importVersion: 1, isCurrent: false, readOnlyReason: '保留的旧版本，只读。' }))
    await mountPage()
    expect(byTestId('ledger-add').props.disabled).toBe(true)
    expect(byTestId('ledger-import').props.disabled).toBe(true)
    ;(nodes().find(entry => entry.type === 'tr')!.props.onClick as () => void)(); await settle()
    expect(textOf(nodes().find(entry => entry.type === 'aside')!)).toContain('0000123456')
    expect(nodes().some(entry => String(entry.props.class).includes('virtual-action-button'))).toBe(false)
    await page.openPreview(); await settle()
    expect(api.getTemporaryPayrollReportHtml).toHaveBeenLastCalledWith({ period: '2026-10', version: 1, includeEmployer: false, requireCurrent: false,
      paper: 'a4', layout: { scalePercent: 100, fontFamily: '', offsetXmm: 0, offsetYmm: 0 } })
  })

  it('HTML默认隐藏单位，开关后预览/Excel/PDF/纸质同参数，iframe禁脚本', async () => {
    await mountPage()
    await page.openPreview(); await settle()
    expect(api.getTemporaryPayrollReportHtml).toHaveBeenLastCalledWith({
      period: '2026-10', version: 2, includeEmployer: false, requireCurrent: true,
      paper: 'a4', layout: { scalePercent: 100, fontFamily: '', offsetXmm: 0, offsetYmm: 0 }
    })
    expect(byTestId('ledger-print-frame').props.sandbox).toBe('')
    await action('output-include-employer', 'onUpdate:modelValue', true)
    expect(byTestId('ledger-print-frame').props.srcdoc).toContain('单位栏=true')
    await action('ledger-export-excel')
    await action('ledger-export-pdf')
    await action('ledger-print')
    for (const method of [api.getTemporaryPayrollReportHtml, api.exportTemporaryPayrollReportExcel, api.exportTemporaryPayrollReportPdf, api.printTemporaryPayrollReport]) {
      expect(method).toHaveBeenLastCalledWith({ period: '2026-10', version: 2, includeEmployer: true, requireCurrent: true,
        paper: 'a4', layout: { scalePercent: 100, fontFamily: '', offsetXmm: 0, offsetYmm: 0 } })
    }
  })

  it('R-PRINT-20261017-01：临时工资最终小数比例和字体进入预览、PDF和打印，资金数据不改', async () => {
    await mountPage()
    await page.openPreview(); await settle()
    await action('temporary-print-scale', 'onChange', 92.5)
    await action('temporary-print-font', 'onChange', '虚构已安装中文字体')
    await action('ledger-export-pdf')
    await action('ledger-print')
    for (const method of [api.getTemporaryPayrollReportHtml, api.exportTemporaryPayrollReportPdf, api.printTemporaryPayrollReport]) {
      expect(method).toHaveBeenLastCalledWith({
        period: '2026-10', version: 2, includeEmployer: false, requireCurrent: true, paper: 'a4',
        layout: { scalePercent: 92.5, fontFamily: '虚构已安装中文字体', offsetXmm: 0, offsetYmm: 0 }
      })
    }
    expect(api.saveTemporaryPayrollLedger).not.toHaveBeenCalled()
    expect(api.setMonthlyPayrollPrintSettings.mock.calls.at(-1)?.[0]).not.toHaveProperty('salaryPaper')
    expect(page.hasUnsavedChanges).toBe(false)
  })

  it('R-PRINT-20261017-01：新月重新打开预览，设置读取期间不展示旧样张也不允许打印导出', async () => {
    await mountPage()
    await page.openPreview(); await settle()
    expect(byTestId('ledger-print-frame').props.srcdoc).toContain('2026-10')
    await action('ledger-output-dialog', 'onUpdate:modelValue', false)
    serverPeriod = '2026-11'
    await page.changePayrollPeriod('2026-11'); await settle()
    const savedSettings = await api.getMonthlyPayrollPrintSettings()
    let releaseSettings!: (value: typeof savedSettings) => void
    api.getMonthlyPayrollPrintSettings.mockImplementationOnce(() => new Promise((resolveValue) => {
      releaseSettings = resolveValue
    }))
    const opening = page.openPreview()
    await settle()
    try {
      expect(byTestId('ledger-output-dialog').props.modelValue).toBe(true)
      expect(nodes().some((entry) => entry.props['data-testid'] === 'ledger-print-frame')).toBe(false)
      for (const id of ['temporary-print-paper', 'temporary-print-scale', 'temporary-print-font', 'output-include-employer']) {
        expect(byTestId(id).props.disabled).toBe(true)
      }
      for (const id of ['ledger-export-excel', 'ledger-export-pdf', 'ledger-print']) {
        expect(byTestId(id).props.disabled).toBe(true)
        // 直接触发真实事件函数也必须被状态守卫拦住，不能只依靠控件的 disabled 属性。
        await action(id)
      }
      expect(api.exportTemporaryPayrollReportExcel).not.toHaveBeenCalled()
      expect(api.exportTemporaryPayrollReportPdf).not.toHaveBeenCalled()
      expect(api.printTemporaryPayrollReport).not.toHaveBeenCalled()
      expect(api.getTemporaryPayrollReportHtml).toHaveBeenCalledTimes(1)
    } finally {
      releaseSettings(savedSettings)
      await opening
      await settle()
    }
    expect(byTestId('ledger-print-frame').props.srcdoc).toContain('2026-11')
    expect(byTestId('ledger-print-frame').props.srcdoc).not.toContain('2026-10')
    expect(byTestId('ledger-print').props.disabled).toBe(false)
    await action('ledger-export-pdf')
    await action('ledger-print')
    expect(api.exportTemporaryPayrollReportPdf).toHaveBeenLastCalledWith(expect.objectContaining({ period: '2026-11', version: 2 }))
    expect(api.printTemporaryPayrollReport).toHaveBeenLastCalledWith(expect.objectContaining({ period: '2026-11', version: 2 }))
  })

  it('R-PRINT-20261017-01：关闭后迟到的打印设置不能覆盖新月已打开的预览和排版', async () => {
    await mountPage()
    const savedSettings = await api.getMonthlyPayrollPrintSettings()
    let releasePrevious!: (value: typeof savedSettings) => void
    api.getMonthlyPayrollPrintSettings.mockImplementationOnce(() => new Promise((resolveValue) => {
      releasePrevious = resolveValue
    }))
    const previousOpening = page.openPreview()
    await settle()
    await action('ledger-output-dialog', 'onUpdate:modelValue', false)
    serverPeriod = '2026-11'
    await page.changePayrollPeriod('2026-11'); await settle()
    const currentProfile = { scalePercent: 92.5, fontFamily: '虚构当前中文字体', offsetXmm: 2, offsetYmm: 1 }
    api.getMonthlyPayrollPrintSettings.mockResolvedValueOnce({
      ...savedSettings,
      reportProfiles: { [reportPrintSettings.reportPrintProfileKey('', 'temporary-payroll', 'a4')]: currentProfile }
    })
    await page.openPreview(); await settle()
    try {
      expect(api.getTemporaryPayrollReportHtml).toHaveBeenCalledTimes(1)
      expect(byTestId('ledger-print-frame').props.srcdoc).toContain('2026-11')
      expect(byTestId('temporary-print-scale').props.modelValue).toBe(92.5)
      expect(byTestId('temporary-print-font').props.modelValue).toBe('虚构当前中文字体')
    } finally {
      releasePrevious({ ...savedSettings, temporaryPayrollPrinterName: '虚构旧打印机' })
      await previousOpening
      await settle()
    }
    expect(api.getTemporaryPayrollReportHtml).toHaveBeenCalledTimes(1)
    expect(byTestId('temporary-print-scale').props.modelValue).toBe(92.5)
    expect(byTestId('temporary-print-font').props.modelValue).toBe('虚构当前中文字体')
    expect(byTestId('ledger-print-frame').props.srcdoc).toContain('2026-11')
    await action('ledger-print')
    expect(api.printTemporaryPayrollReport).toHaveBeenLastCalledWith(expect.objectContaining({
      period: '2026-11', layout: currentProfile
    }))
    expect(api.printTemporaryPayrollReport.mock.calls.at(-1)?.[0]).not.toHaveProperty('printerName')
  })

  it('只读账号可预览，编辑/导出/打印均禁用且执行函数不越权', async () => {
    await mountPage({ canEdit: false, canExport: false })
    for (const id of ['ledger-add', 'ledger-import']) expect(byTestId(id).props.disabled).toBe(true)
    await action('ledger-add')
    expect(byTestId('ledger-editor').props.modelValue).toBe(false)
    await page.openPreview(); await settle()
    expect(api.getTemporaryPayrollReportHtml).toHaveBeenCalledOnce()
    for (const id of ['ledger-export-excel', 'ledger-export-pdf', 'ledger-print']) {
      expect(byTestId(id).props.disabled).toBe(true)
      await action(id)
    }
    expect(api.exportTemporaryPayrollReportExcel).not.toHaveBeenCalled()
    expect(api.exportTemporaryPayrollReportPdf).not.toHaveBeenCalled()
    expect(api.printTemporaryPayrollReport).not.toHaveBeenCalled()
    expect(textOf(byTestId('ledger-output-dialog'))).toContain('需要工资导出权限')
  })

  it('未保存修改不生成报表，同步通知也不覆盖编辑', async () => {
    await mountPage()
    await editBasicSalary(1600, false)
    expect(page.outputEnabled).toBe(false)
    await page.openPreview(); await settle()
    expect(api.getTemporaryPayrollReportHtml).not.toHaveBeenCalled()
    syncRefresh.notifySyncDataChanged()
    await settle()
    expect(api.getTemporaryPayrollLedger).toHaveBeenCalledTimes(2)
    expect(byTestId('amount-earnings-basicSalary').props.modelValue).toBe(1600)
    expect(page.hasUnsavedChanges).toBe(true)
  })

  it('页面被开关隐藏时弹窗一起隐藏但人员草稿保留，重新开启仍可继续', async () => {
    await mountPage()
    await action('ledger-edit-1')
    await action('person-name', 'onUpdate:modelValue', '未保存的虚构姓名')
    pageProps.active = false
    await settle()
    expect(byTestId('ledger-editor').props.modelValue).toBe(false)
    expect(page.hasUnsavedChanges).toBe(true)
    pageProps.active = true
    await settle()
    expect(byTestId('ledger-editor').props.modelValue).toBe(true)
    expect(byTestId('person-name').props.modelValue).toBe('未保存的虚构姓名')
    expect(api.getTemporaryPayrollLedger).toHaveBeenCalledTimes(2)
  })

  it('人工月重导必须确认完整移除名单，提交预览绑定的版本及内容', async () => {
    await mountPage({ importWatcher: {
      folderPath: '/tmp/synthetic-input', templateFolderPath: '/tmp/synthetic-templates', running: true, logs: [],
      monthlyPayroll: { mode: 'missing-source', temporaryPayrollWorkbookName: '虚构临时工资.xlsx' }
    } })
    await action('ledger-import')
    const confirmation = messageBox.confirm.mock.calls[0][0]
    expect(confirmation.children).toContain('本月已有人工修改')
    expect(confirmation.children).toContain('被移除人员：虚构被移除人员')
    expect(api.commitTemporaryPayrollImport).toHaveBeenCalledWith('D:/fictional-input/校聘工资.xlsx', '2026-10', {
      expectedVersion: 2, sourceContentHash: 'synthetic-bound-preview', confirmReplaceManualEdits: true
    })
  })

  it('空月可新增人员，删除和新增分别保存版本，不复用本次会话保留的行号', async () => {
    await mountPage()
    await action('ledger-delete-1')
    expect(api.saveTemporaryPayrollLedger.mock.calls[0][0].rows).toEqual([])
    await action('ledger-add')
    await action('person-name', 'onUpdate:modelValue', '新虚构人员')
    await action('editor-apply')
    expect(api.saveTemporaryPayrollLedger.mock.calls[1][0]).toMatchObject({ expectedVersion: 3, rows: [expect.objectContaining({ rowIndex: 2, name: '新虚构人员' })] })
    expect(byTestId('ledger-table').props.data).toEqual([expect.objectContaining({ 姓名: '新虚构人员' })])
  })

  it('未保存的空月以expectedVersion 0首次保存，输出须等保存完成', async () => {
    api.getTemporaryPayrollLedger.mockImplementation(async (request) => temporaryLedger(request.period ?? serverPeriod, [], {
      importVersion: 0, hasManualEdits: false, versions: [], sourceFileName: '', sourceContentHash: ''
    }))
    await mountPage()
    expect(byTestId('ledger-add').props.disabled).toBe(false)
    expect(page.outputEnabled).toBe(false)
    await action('ledger-add')
    await action('person-name', 'onUpdate:modelValue', '首月虚构人员')
    await action('editor-apply')
    expect(api.saveTemporaryPayrollLedger.mock.calls[0][0]).toMatchObject({
      period: '2026-10', expectedVersion: 0, rows: [expect.objectContaining({ name: '首月虚构人员' })]
    })
    expect(api.saveTemporaryPayrollLedger.mock.calls[0][0].rows[0].employerInsurance['medical-large']).toBe(0)
  })

  it('单位列直接列示为单层字段，不影响个人金额和输出选项', async () => {
    await mountPage()
    expect(nodes().some(entry => entry.type === 'th' && textOf(entry) === '工伤单位')).toBe(true)
    expect((byTestId('ledger-table').props.data as Record<string, unknown>[])[0]).toMatchObject({ 单位承担合计: 200, 实发合计: 900 })
    expect(page.hasUnsavedChanges).toBe(false)
    await page.openPreview(); await settle()
    expect(api.getTemporaryPayrollReportHtml).toHaveBeenCalledWith({ period: '2026-10', version: 2, includeEmployer: false, requireCurrent: true,
      paper: 'a4', layout: { scalePercent: 100, fontFamily: '', offsetXmm: 0, offsetYmm: 0 } })
  })

  it('取消人工月整月替换后不提交，现有工资保持', async () => {
    await mountPage({ importWatcher: {
      folderPath: '/tmp/synthetic-input', templateFolderPath: '/tmp/synthetic-templates', running: true, logs: [],
      monthlyPayroll: { mode: 'missing-source', temporaryPayrollWorkbookName: '虚构临时工资.xlsx' }
    } })
    messageBox.confirm.mockRejectedValueOnce('cancel')
    await action('ledger-import')
    expect(api.commitTemporaryPayrollImport).not.toHaveBeenCalled()
    expect((byTestId('ledger-table').props.data as Record<string, unknown>[])[0].基本工资).toBe(1000)
    expect(message.error).not.toHaveBeenCalled()
  })
})

describe('临时工资入口与原工作表同步刷新', () => {
  it('其他工资页面发生同步后，返回同一工作表仍重新读取；单位开关独立刷新', async () => {
    const filename = resolve(process.cwd(), 'src/renderer/src/App.vue')
    // Preserve output-service UI regressions through test-only exposure after its public entry is removed.
  const { descriptor } = parse(readFileSync(filename, 'utf8').replace(
    'defineExpose({ confirmLeave, hasUnsavedChanges, openSalaryReport, openHistoricalReport })',
    'defineExpose({ confirmLeave, hasUnsavedChanges, openSalaryReport, changePayrollPeriod, openPreview, refreshMonth, outputEnabled })'
  ), { filename })
    const source = ts.createSourceFile(filename + '.ts', descriptor.scriptSetup!.content, ts.ScriptTarget.ES2022, true)
    const calls = source.statements.filter((statement) => ts.isExpressionStatement(statement)
      && ts.isCallExpression(statement.expression) && ts.isIdentifier(statement.expression.expression)
      && statement.expression.expression.text === 'watchSyncDataRefresh')
    expect(calls.length).toBeGreaterThan(0)
    const compiled = ts.transpileModule(calls.map((statement) => statement.getText(source)).join('\n'), {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
    }).outputText
    const showWorksheetGroup = Vue.ref(false)
    const selectedWorksheetId = Vue.ref('same-active-worksheet')
    const loadTemporaryStaffOption = vi.fn(async () => {})
    const loadSummary = vi.fn(async () => {})
    const loadRecords = vi.fn(async () => {})
    const scope = Vue.effectScope()
    try {
      scope.run(() => new Function(
        'watchSyncDataRefresh', 'showWorksheetGroup', 'selectedWorksheetId', 'isLicenseValid', 'isLoggedIn',
        'loadTemporaryStaffOption', 'loadSummary', 'loadRecords', 'ElMessage', compiled
      )(
        syncRefresh.watchSyncDataRefresh, showWorksheetGroup, selectedWorksheetId, Vue.ref(true), Vue.ref(true),
        loadTemporaryStaffOption, loadSummary, loadRecords, message
      ))
      syncRefresh.notifySyncDataChanged()
      await settle()
      expect(loadTemporaryStaffOption).toHaveBeenCalledTimes(1)
      expect(loadSummary).not.toHaveBeenCalled()
      expect(loadRecords).not.toHaveBeenCalled()

      showWorksheetGroup.value = true
      await settle()
      expect(selectedWorksheetId.value).toBe('same-active-worksheet')
      expect(loadSummary).toHaveBeenCalledTimes(1)
      expect(loadRecords).toHaveBeenCalledTimes(1)
      expect(loadTemporaryStaffOption).toHaveBeenCalledTimes(1)
    } finally {
      scope.stop()
    }
  })
})

it('R-SCHOOLHIRE-VIEW-20261019: v3编辑两项工资同步扣后基数，旧字段不清空', async () => {
  const saved = temporaryLedger()
  saved.rows[0].preTaxNetPay = 1000
  saved.rows[0].netHousingIncluded = true
  saved.rows[0].department = '保留原部门'
  api.getTemporaryPayrollLedger.mockResolvedValue(saved)
  await mountPage()
  await editBasicSalary(1200)
  expect(api.saveTemporaryPayrollLedger.mock.calls[0][0].rows[0]).toMatchObject({
    preTaxNetPay: 1200, netHousingIncluded: true, department: '保留原部门'
  })
})

it('R-SCHOOLHIRE-CLONE-20261020: 个税确认请求含排版设置时可跨进程克隆，保留原值也正常生成', async () => {
  await mountPage({ reportOnly: true, canEdit: false })
  await page.openSalaryReport('2026-09'); await settle()
  await action('schoolhire-tax-confirm'); await settle()
  expect(message.error).not.toHaveBeenCalled()
  expect(message.success).toHaveBeenCalledWith('已生成校聘工资表、报销凭证和记账凭证。')
  const request = api.generateTemporaryPayrollAccounting.mock.calls[0][0]
  expect(structuredClone(request)).toEqual(expect.objectContaining({
    period: '2026-09', version: 2, taxReviewId: 'test-review', selectedTaxRowIndexes: [],
    layout: expect.objectContaining({ scalePercent: expect.any(Number), fontFamily: expect.any(String) })
  }))
  expect(api.saveTemporaryPayrollLedger).not.toHaveBeenCalled()
})

it('R-SCHOOLHIRE-REPORT-20261019: 工资报账入口读取指定工资月，工资表及凭证可分别输出', async () => {
  await mountPage({ reportOnly: true, canEdit: false })
  expect(api.getTemporaryPayrollLedger).not.toHaveBeenCalled()
  expect(nodes().some(entry => entry.props['data-testid'] === 'schoolhire-records')).toBe(false)
  await page.openSalaryReport('2026-09'); await settle()
  expect(api.getTemporaryPayrollLedger).toHaveBeenLastCalledWith({ period: '2026-09' })
  expect(api.previewTemporaryPayrollTax).toHaveBeenLastCalledWith(expect.objectContaining({ period: '2026-09', document: 'salary-package' }))
  expect(api.generateTemporaryPayrollAccounting).not.toHaveBeenCalled()
  await action('schoolhire-tax-confirm'); await settle()
  expect(api.generateTemporaryPayrollAccounting).toHaveBeenLastCalledWith(expect.objectContaining({ period: '2026-09', document: 'salary-package' }))
  await page.openPreview(); await settle()
  expect(api.getTemporaryPayrollReportHtml).toHaveBeenLastCalledWith(expect.objectContaining({ period: '2026-09', document: 'salary-package' }))
  await action('schoolhire-document', 'onUpdate:modelValue', 'salary-voucher')
  await action('ledger-print')
  expect(api.printTemporaryPayrollReport).toHaveBeenLastCalledWith(expect.objectContaining({ period: '2026-09', document: 'salary-voucher' }))
  await action('schoolhire-document', 'onUpdate:modelValue', 'salary-sheet')
  await action('ledger-export-pdf')
  expect(api.exportTemporaryPayrollReportPdf).toHaveBeenLastCalledWith(expect.objectContaining({ period: '2026-09', document: 'salary-sheet' }))
  expect(api.saveTemporaryPayrollLedger).not.toHaveBeenCalled()
})
it('R-SCHOOLHIRE-INDEPENDENT-CLOSE-20261019: 校聘数据列表不再显示已月结行，历史版本仍可读取', async () => {
  api.getTemporaryPayrollLedger.mockResolvedValue(temporaryLedger('2026-09', [temporaryLedgerRow()], { status: 'archived', readOnlyReason: '本月已归档，不能编辑' }))
  await mountPage()
  expect(nodes().some(entry => entry.props['data-testid'] === 'ledger-table')).toBe(false)
  expect(textOf()).toContain('点击＋记录录入')
  expect(textOf()).not.toContain('虚构人员甲')
  expect(api.getTemporaryPayrollLedger).toHaveBeenCalled()
})

it('R-SCHOOLHIRE-RECORDS-20261019: 新增记录选月份写入该月，年份由月份确定', async () => {
  await mountPage()
  await action('ledger-add')
  await action('record-period', 'onUpdate:modelValue', '2027-01')
  await action('person-name', 'onUpdate:modelValue', '跨年虚构人员')
  await action('editor-apply')
  expect(api.saveTemporaryPayrollLedger).toHaveBeenLastCalledWith(expect.objectContaining({ period: '2027-01', rows: expect.arrayContaining([expect.objectContaining({ name: '跨年虚构人员' })]) }))
  expect(byTestId('ledger-table').props.data).toEqual(expect.arrayContaining([expect.objectContaining({ 姓名: '跨年虚构人员', 业务年度: 2027, 月份: '202701' })]))
})

it('R-SCHOOLHIRE-TAX-20261019: 未匹配先提示，明确确认前不能生成；确认传核对凭据', async () => {
  await mountPage({ reportOnly: true, canEdit: false })
  api.previewTemporaryPayrollTax.mockResolvedValue({ reviewId: 'proof-with-difference', period: '2026-09', reportPeriod: '2026-10', version: 2, sourceFileName: '虚构个税表.xlsx', matchedCount: 1,
    differences: [{ rowIndex: 1, name: '虚构人员甲', oldTax: 10, newTax: 30, oldNet: 990, newNet: 970 }],
    unmatched: [{ rowIndex: 2, name: '虚构人员乙', reason: '未匹配' }], warnings: [], blockers: [] })
  await page.openSalaryReport('2026-09'); await settle()
  expect(byTestId('schoolhire-tax-confirm').props.disabled).toBe(true)
  await action('schoolhire-tax-confirm')
  expect(api.generateTemporaryPayrollAccounting).not.toHaveBeenCalled()
  await action('schoolhire-tax-ack', 'onUpdate:modelValue', true)
  await action('schoolhire-tax-confirm')
  expect(api.generateTemporaryPayrollAccounting).toHaveBeenCalledWith(expect.objectContaining({ taxReviewId: 'proof-with-difference', selectedTaxRowIndexes: [1], confirmUnmatched: true }))
  expect(api.saveTemporaryPayrollLedger).not.toHaveBeenCalled()
})

it('R-SCHOOLHIRE-TAX-20261019: 期间不符等阻断提示不能从确认按钮绕过', async () => {
  await mountPage({ reportOnly: true, canEdit: false })
  api.previewTemporaryPayrollTax.mockResolvedValue({ reviewId: 'blocked', period: '2026-09', reportPeriod: '2026-10', version: 2, sourceFileName: '虚构个税表.xlsx', matchedCount: 0, differences: [], unmatched: [], warnings: [], blockers: ['税款所属期不符'] })
  await page.openSalaryReport('2026-09'); await settle()
  expect(byTestId('schoolhire-tax-confirm').props.disabled).toBe(true)
  await action('schoolhire-tax-confirm')
  expect(api.generateTemporaryPayrollAccounting).not.toHaveBeenCalled()
})

it('R-SCHOOLHIRE-RECORDS-20261019: 导入按文件月份，切换月份不依赖页面选择器', async () => {
  api.previewTemporaryPayrollImport.mockImplementation(async (_file, period = '2026-09') => ({
    period, unitName: '虚构单位', preparedBy: '', existingVersion: 2, hasManualEdits: false, sourceContentHash: 'month-proof', personDifferences: [],
    existingPeopleCount: 1, rowCount: 1, peopleCount: 1, skippedBlankRows: 0,
    grossPay: 1000, deductionTotal: 10, netPay: 990, employerTotal: 200, personalTax: 10,
    addedPeople: [], removedPeople: [], rowsWithoutIdCard: 0, warnings: [], blockers: [], issues: []
  }))
  await mountPage()
  await action('ledger-import')
  expect(api.previewTemporaryPayrollImport).toHaveBeenCalledWith('D:/fictional-input/校聘工资.xlsx')
  expect(api.commitTemporaryPayrollImport).toHaveBeenCalledWith('D:/fictional-input/校聘工资.xlsx', '2026-09', expect.objectContaining({ sourceContentHash: 'month-proof' }))
  expect(api.getTemporaryPayrollLedger).toHaveBeenLastCalledWith({ period: '2026-09' })
})

it('R-SCHOOLHIRE-ACTIONS-20261019: 勾选记录后删除，只提交勾选行；清空包含搜索隐藏行且可取消', async () => {
  api.getTemporaryPayrollLedger.mockResolvedValue(temporaryLedger('2026-10', [temporaryLedgerRow(), temporaryLedgerRow({ rowIndex: 2, name: '虚构乙', idCard: 'TEST-002' })]))
  await mountPage()
  const checkbox = nodes().find(item => item.type === 'input' && item.props.type === 'checkbox')!
  expect(checkbox).toBeTruthy()
  await (checkbox.props.onChange as Function)({ target: { checked: true } }); await settle()
  const remove = nodes().find(item => item.type === 'el-button' && textOf(item).includes('删除选中'))!
  await (remove.props.onClick as Function)(); await settle()
  expect(api.deleteTemporaryPayrollRecords).toHaveBeenCalledWith({ months: [{ period: '2026-10', expectedVersion: 2, rowIndexes: [1] }] })
  api.deleteTemporaryPayrollRecords.mockClear()
  await action('ledger-search', 'onUpdate:modelValue', '虚构乙')
  messageBox.confirm.mockRejectedValueOnce('cancel')
  const clear = nodes().find(item => item.type === 'el-button' && textOf(item).includes('清空本表'))!
  await (clear.props.onClick as Function)(); await settle()
  expect(api.deleteTemporaryPayrollRecords).not.toHaveBeenCalled()
  await (clear.props.onClick as Function)(); await settle()
  expect(api.deleteTemporaryPayrollRecords).toHaveBeenCalledWith({ months: [{ period: '2026-10', expectedVersion: 2, rowIndexes: [1, 2] }] })
})
