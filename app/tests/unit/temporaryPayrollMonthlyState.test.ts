import { readFileSync } from 'node:fs'
import { transformSync } from 'esbuild'
import { computed, ref, watch } from 'vue'
import { describe, expect, it, vi } from 'vitest'
import { composePayrollReportSheets } from '../../src/shared/payrollReportComposition'
import { firstVisibleSheetName } from '../../src/renderer/src/components/monthlyPayrollPageHelpers'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}
function saved(version: number, period = '2026-10') {
  return { period, importVersion: version, totals: { rowCount: 2, peopleCount: 2 }, lastReconciliation: null }
}
function screen() {
  const salaryApi = {
    getTemporaryPayrollOutputBundle: vi.fn(async (id: number) => ({ outputId: id, period: '2026-09', reportPeriod: '2026-10', version: 1,
      reimbursement: { name: '报销凭证', columns: ['项目'], rows: [['校聘工资']] }, accounting: { name: '凭证', columns: ['凭证号'], rows: [['2']] } })),
    getTemporaryPayrollReportHtml: vi.fn(async () => ({ html: '虚构校聘报表', period: '2026-09', version: 1, printSheet: { name: '校聘工资表', rows: [['虚构校聘']] } })),
    listTemporaryPayrollOutputs: vi.fn().mockResolvedValue([]),
    getUnitSettings: vi.fn().mockResolvedValue({ hasTemporaryStaff: true }),
    getTemporaryPayrollLedger: vi.fn().mockImplementation(async ({ period }) => saved(1, period)),
    reconcileTemporaryPayroll: vi.fn()
    ,closeTemporaryPayrollMonth: vi.fn().mockResolvedValue({ period: '2026-09', reportPeriod: '2026-10', nextPeriod: '2026-10', nextReportPeriod: '2026-11', version: 1, alreadyClosed: false })
  }
  // 执行真实组件内完整的临时导入/读取/核对逻辑，提供可控的异步 IPC 响应。
  // 不复制这些函数的实现，否则测不到组件里请求代数或赋值条件被删掉的回归。
  const source = readFileSync(new URL('../../src/renderer/src/components/MonthlyPayrollPage.vue', import.meta.url), 'utf8')
  const begin = source.indexOf('const detected = computed(')
  const end = source.indexOf('/** 核对表的展开行', begin)
  expect(begin).toBeGreaterThan(0); expect(end).toBeGreaterThan(begin)
  const { code } = transformSync(source.slice(begin, end), { loader: 'ts', target: 'es2022' })
  const period = ref('2026-10')
  const errors = vi.fn()
  const confirm = vi.fn().mockResolvedValue('confirm')
  const state = new Function('ref', 'computed', 'watch', 'window', 'props', 'selectedPeriodText', 'ElMessage', 'cleanRemoteErrorMessage', 'pushInProgress', 'selectedMonthRuns', 'ElMessageBox', 'report', 'composePayrollReportSheets', 'activeReportSheet', 'printing', 'salaryPdfExporting', 'salaryPreviewRequestId', 'salaryPreviewHtml', 'salaryPreviewError', 'loadSalaryWorkbookHtml', 'firstVisibleSheetName',
    code + '\nreturn {schoolHireEntryPeriod,selectedSchoolHireReport,schoolHireBundle,schoolHireCompositionError,schoolHireHistoryError,reportGroup,closeSchoolHireMonth,closingSchoolHireOutputId,historyRowSpan,loadTemporaryStaffOption,refreshTemporaryPayrollState,runTemporaryReconcile,hasTemporaryStaff,temporaryImported,temporaryReconcile,temporaryReconciling,temporarySalaryPeriod,temporarySalaryImported,refreshSchoolHireHistory,schoolHireMonthOutputs,historyEntries,schoolHireHistoryRows};'
  )(ref, computed, watch, { salaryApi }, { importWatcher: { monthlyPayroll: { socialSecurityWorkbookName: '虚构社保.xlsx' } } },
    period, { error: errors, success: vi.fn() }, (error: Error) => error.message, ref(false), ref([{ id: 7 }]), { confirm }, ref(null), composePayrollReportSheets, ref(''), ref(false), ref(false), 0, ref(''), ref(''), vi.fn(async () => {}), firstVisibleSheetName)
  return { salaryApi, state, period, errors, confirm }
}

describe('工资报账读取同一临时月度版本', () => {
  it('R-COMBINED-20261020 已生成报表自动出现，迟到的旧月凭证不能填入新月', async () => {
    const { state, salaryApi, period } = screen()
    await state.loadTemporaryStaffOption()
    const item = { id: 88, period: '2026-09', reportPeriod: '2026-10', version: 1, hasAccountingVoucher: true }
    salaryApi.listTemporaryPayrollOutputs.mockResolvedValue([item] as never)
    await state.refreshSchoolHireHistory()
    expect(state.selectedSchoolHireReport.value.id).toBe(88)
    expect(state.schoolHireBundle.value.accounting.rows).toEqual([['2']])
    expect(salaryApi.getTemporaryPayrollOutputBundle).toHaveBeenCalledTimes(1)
    expect(state.schoolHireHistoryError.value).toBe('')
    expect(state.schoolHireCompositionError.value).toBe('')
    expect(salaryApi.getTemporaryPayrollReportHtml).toHaveBeenCalled()
    const late = deferred<any>()
    salaryApi.getTemporaryPayrollOutputBundle.mockReturnValueOnce(late.promise)
    const loading = state.refreshSchoolHireHistory()
    await new Promise(resolve => setImmediate(resolve))
    period.value = '2026-11'
    salaryApi.listTemporaryPayrollOutputs.mockResolvedValue([])
    await state.refreshSchoolHireHistory()
    late.resolve({ outputId: 88, period: '2026-09', reportPeriod: '2026-10', version: 1 })
    await loading
    expect(state.schoolHireBundle.value).toBeNull()
    expect(state.selectedSchoolHireReport.value).toBeNull()
    expect(state.schoolHireHistoryError.value).toBe('')
  })
  it('R-SCHOOLHIRE-INDEPENDENT-CLOSE-20261019: 确认前不月结，重复点击不重复提交，成功后刷新', async () => {
    const { state, salaryApi, confirm } = screen()
    await state.loadTemporaryStaffOption()
    salaryApi.listTemporaryPayrollOutputs.mockClear()
    const wait = deferred<string>(); confirm.mockReturnValue(wait.promise)
    const record = { id: 99, period: '2026-09', reportPeriod: '2026-10', version: 1, hasAccountingVoucher: true, outdated: false }
    const running = state.closeSchoolHireMonth(record)
    expect(salaryApi.closeTemporaryPayrollMonth).not.toHaveBeenCalled()
    await state.closeSchoolHireMonth(record)
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(confirm.mock.calls[0][0]).toContain('202609')
    expect(confirm.mock.calls[0][0]).toContain('202610历史工资信息')
    wait.resolve('confirm'); await running
    expect(salaryApi.closeTemporaryPayrollMonth).toHaveBeenCalledExactlyOnceWith({ outputId: 99 })
    expect(salaryApi.listTemporaryPayrollOutputs).toHaveBeenCalled()
    expect(state.closingSchoolHireOutputId.value).toBeNull()
  })
  it('R-SCHOOLHIRE-INDEPENDENT-CLOSE-20261019: 取消、旧版及已月结均不提交', async () => {
    const { state, salaryApi, confirm } = screen()
    const record = { id: 99, period: '2026-09', reportPeriod: '2026-10', version: 1, hasAccountingVoucher: true }
    confirm.mockRejectedValue('cancel')
    await state.closeSchoolHireMonth(record)
    await state.closeSchoolHireMonth({ ...record, outdated: true })
    await state.closeSchoolHireMonth({ ...record, monthClosed: true })
    expect(salaryApi.closeTemporaryPayrollMonth).not.toHaveBeenCalled()
    expect(state.closingSchoolHireOutputId.value).toBeNull()
  })
  it('R-SCHOOLHIRE-TAX-20261019: 校聘四项合并展示，在职原列保持原跨度', () => {
    const { state } = screen()
    expect(state.historyRowSpan({ row: { schoolHire: { id: 1 } }, columnIndex: 2 })).toEqual([1, 9])
    for (let columnIndex = 3; columnIndex <= 10; columnIndex++) expect(state.historyRowSpan({ row: { schoolHire: { id: 1 } }, columnIndex })).toEqual([0, 0])
    for (let columnIndex = 0; columnIndex <= 15; columnIndex++) expect(state.historyRowSpan({ row: { regular: { id: 1 } }, columnIndex })).toEqual([1, 1])
  })
  it('已保存新版返回后，迟到的旧版核对响应不能再覆盖页面', async () => {
    const { salaryApi, state } = screen()
    await state.loadTemporaryStaffOption()
    const old = deferred<unknown>()
    salaryApi.reconcileTemporaryPayroll.mockReturnValue(old.promise)
    const running = state.runTemporaryReconcile()
    salaryApi.getTemporaryPayrollLedger.mockImplementation(async ({ period }) => saved(2, period))
    await state.refreshTemporaryPayrollState()
    old.resolve({ period: '2026-10', importVersion: 1, passed: true })
    await running
    expect(state.temporaryImported.value.importVersion).toBe(2)
    expect(state.temporaryReconcile.value).toBeNull()
    expect(state.temporaryReconciling.value).toBe(false)
  })

  it('较早发出的启用设置迟到，不得覆盖最近的关闭状态', async () => {
    const { salaryApi, state } = screen()
    const old = deferred<unknown>()
    salaryApi.getUnitSettings.mockReturnValueOnce(old.promise).mockResolvedValueOnce({ hasTemporaryStaff: false })
    const first = state.loadTemporaryStaffOption()
    await state.loadTemporaryStaffOption()
    old.resolve({ hasTemporaryStaff: true })
    await first
    expect(state.hasTemporaryStaff.value).toBe(false)
    expect(state.temporaryImported.value).toBeNull()
    expect(state.temporarySalaryImported.value).toBeNull()
    expect(salaryApi.getTemporaryPayrollLedger).not.toHaveBeenCalled()
  })

  it('同月发放时两个台账视图只读同一快照；上月模式仍读各自所属期', async () => {
    const { salaryApi, state } = screen()
    salaryApi.getUnitSettings.mockResolvedValue({ hasTemporaryStaff: true, schoolHireSalaryPeriodMode: 'current-month' })
    await state.loadTemporaryStaffOption()
    expect(salaryApi.getTemporaryPayrollLedger).toHaveBeenCalledExactlyOnceWith({ period: '2026-10' })
    expect(state.temporaryImported.value).toEqual(state.temporarySalaryImported.value)
    salaryApi.getTemporaryPayrollLedger.mockClear()
    salaryApi.getUnitSettings.mockResolvedValue({ hasTemporaryStaff: true, schoolHireSalaryPeriodMode: 'previous-month' })
    await state.loadTemporaryStaffOption()
    expect(salaryApi.getTemporaryPayrollLedger.mock.calls).toEqual([[{ period: '2026-10' }],[{ period: '2026-09' }]])
    expect(state.temporaryImported.value.period).toBe('2026-10')
    expect(state.temporarySalaryImported.value.period).toBe('2026-09')
  })

  it('月份切换后旧月份读取返回不得填入当前月份状态', async () => {
    const { salaryApi, state, period } = screen()
    await state.loadTemporaryStaffOption()
    const old = deferred<unknown>()
    salaryApi.getTemporaryPayrollLedger.mockReturnValueOnce(old.promise)
    const first = state.refreshTemporaryPayrollState()
    period.value = '2026-11'
    salaryApi.getTemporaryPayrollLedger.mockImplementation(async ({ period }) => saved(4, period))
    await state.refreshTemporaryPayrollState()
    old.resolve(saved(2)); await first
    expect(state.temporaryImported.value).toMatchObject({ period: '2026-11', importVersion: 4 })
    expect(state.temporarySalaryImported.value).toMatchObject({ period: '2026-10', importVersion: 4 })
  })
})

// R-SCHOOLHIRE-LOCAL-20261018: evaluate the actual card computed, including both source modes.
describe('工资报账仅使用本地校聘数据', () => {
  it.each(['integrated', 'salary-workbook'])('%s 模式不再列校聘文件为输入或必需项', mode => {
    const source = readFileSync(new URL('../../src/renderer/src/components/MonthlyPayrollPage.vue', import.meta.url), 'utf8')
    const start = source.indexOf('const fileRows = computed(')
    const end = source.indexOf('async function confirmMonthlyPayrollPreprocess', start)
    const { code } = transformSync(source.slice(start, end), { loader: 'ts', target: 'es2022' })
    const cards = new Function('computed', 'effectiveDataSourceMode', 'detected', 'effectiveSourceName',
      'salarySourcePath', 'socialSourcePath', 'taxSourcePath', 'sourceVersionHint', 'hasTemporaryStaff',
      'temporaryImported', 'temporaryPayrollSourcePath', 'temporaryImporting', 'temporaryReconciling', 'importTemporaryPayroll',
      code + ';return fileRows.value;')(
      computed, ref(mode), ref({ temporaryPayrollWorkbookName: '不应调用.xlsx' }), (_kind: string, name: string) => name,
      ref(''), ref('social.xlsx'), ref(''), (_kind: string, hint: string) => hint,
      ref(true), ref(null), ref('不应调用.xlsx'), ref(false), ref(false), vi.fn()
    )
    expect(cards.map((card: {label: string}) => card.label)).toEqual(mode === 'integrated'
      ? ['社保未申报汇总', '个税计算表'] : ['工资表 Excel', '社保未申报汇总', '个税计算表'])
  })
  it('目录中没有校聘文件也能读取已保存月份，并按本地版本核对保险', async () => {
    const { state, salaryApi } = screen()
    await state.loadTemporaryStaffOption()
    expect(salaryApi.getTemporaryPayrollLedger).toHaveBeenCalledWith({ period: '2026-10' })
    expect(state.temporaryImported.value).toMatchObject({ period: '2026-10', importVersion: 1, peopleCount: 2 })
    salaryApi.reconcileTemporaryPayroll.mockResolvedValueOnce({ period: '2026-10', importVersion: 1, passed: true })
    await state.runTemporaryReconcile()
    expect(salaryApi.reconcileTemporaryPayroll).toHaveBeenCalledWith('2026-10', '虚构社保.xlsx')
    expect(state.temporaryReconcile.value.passed).toBe(true)
  })
})

describe('R-SCHOOLHIRE-VIEW-20261019: 报账月与校聘工资所属月份分开', () => {
  it('10月视图读取9月工资，保险核对仍使用10月台账和申报', async () => {
    const { state, salaryApi, period } = screen()
    await state.loadTemporaryStaffOption()
    expect(period.value).toBe('2026-10')
    expect(state.temporarySalaryPeriod.value).toBe('2026-09')
    expect(state.temporarySalaryImported.value).toMatchObject({ period: '2026-09', importVersion: 1 })
    expect(state.temporaryImported.value).toMatchObject({ period: '2026-10', importVersion: 1 })
    await state.runTemporaryReconcile()
    expect(salaryApi.reconcileTemporaryPayroll).toHaveBeenCalledWith('2026-10', '虚构社保.xlsx')
  })
  it('R-AUDIT-20261126-03: 1月发放上月工资模式按上年12月校聘工资核对，未保存12月时不触发核对', async () => {
    const { state, salaryApi, period } = screen()
    period.value = '2027-01'
    salaryApi.getTemporaryPayrollLedger.mockImplementation(async ({ period }) => saved(period === '2027-01' ? 0 : 3, period))
    await state.loadTemporaryStaffOption()
    expect(state.temporarySalaryImported.value).toMatchObject({ period: '2026-12', importVersion: 3 })
    expect(state.temporaryImported.value).toBeNull()
    await state.runTemporaryReconcile()
    expect(salaryApi.reconcileTemporaryPayroll).toHaveBeenCalledWith('2027-01', '虚构社保.xlsx')

    salaryApi.reconcileTemporaryPayroll.mockClear()
    salaryApi.getTemporaryPayrollLedger.mockImplementation(async ({ period }) => saved(period === '2026-12' ? 0 : 2, period))
    await state.refreshTemporaryPayrollState()
    expect(state.temporarySalaryImported.value).toBeNull()
    await state.runTemporaryReconcile()
    expect(salaryApi.reconcileTemporaryPayroll).not.toHaveBeenCalled()
    expect(period.value).toBe('2027-01')
  })
})

it('R-SCHOOLHIRE-ACTIONS-20261019: 历史报表按报账月归集，工资所属月保留', async () => {
  const { state, salaryApi } = screen()
  await state.loadTemporaryStaffOption()
  salaryApi.listTemporaryPayrollOutputs.mockResolvedValueOnce([{ id: 1, period: '2026-09', reportPeriod: '2026-10' }, { id: 2, period: '2026-10', reportPeriod: '2026-11' }])
  await state.refreshSchoolHireHistory()
  expect(state.schoolHireMonthOutputs.value).toEqual([{ id: 1, period: '2026-09', reportPeriod: '2026-10' }])
})

it('R-SCHOOLHIRE-ACCOUNTING-20261019: 同表在职下一行是校聘，数值ID相同也不混淆', async () => {
  const { state, salaryApi } = screen()
  await state.loadTemporaryStaffOption()
  salaryApi.listTemporaryPayrollOutputs.mockResolvedValueOnce([{ id: 7, period: '2026-09', reportPeriod: '2026-10', version: 1, hasAccountingVoucher: true }])
  await state.refreshSchoolHireHistory()
  expect(state.historyEntries.value.map((row: { id: string }) => row.id)).toEqual(['regular:7', 'schoolhire:7'])
  expect(state.historyEntries.value[0].regular.id).toBe(7)
  expect(state.historyEntries.value[1].regular).toBeUndefined()
})

it('R-SCHOOLHIRE-20261023 校聘入口推进到11月，在职视图保持10月', async () => {
  const { state, salaryApi, period } = screen()
  await state.loadTemporaryStaffOption()
  salaryApi.listTemporaryPayrollOutputs.mockResolvedValue([{ id: 1, period: '2026-09', reportPeriod: '2026-10', monthClosed: true }])
  await state.refreshSchoolHireHistory()
  expect(state.schoolHireEntryPeriod.value).toEqual({ reportPeriod: '2026-11', salaryPeriod: '2026-10' })
  expect(period.value).toBe('2026-10')
})
