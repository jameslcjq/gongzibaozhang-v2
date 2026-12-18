import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  calls: 0,
  failure: '',
  persisted: new Map<string, string>()
}))
vi.mock('../../src/main/db/connection', () => ({
  getDatabase: async () => ({}),
  all: async (_database: unknown, _sql: string, params: string[]) => {
    const value = state.persisted.get(params[0])
    return value ? [{ value }] : []
  },
  run: async (_database: unknown, _sql: string, params: string[]) => { state.persisted.set(params[0], params[1]) }
}))
vi.mock('../../src/main/services/mainLog', () => ({ appendMainLog: vi.fn() }))
vi.mock('../../src/main/services/monthly-payroll/salaryHtmlPrintService', () => ({
  getSalaryHtmlPrintPageSummary: async () => {
    state.calls += 1
    if (state.failure) throw new Error(state.failure)
    return { totalPages: state.calls, items: [{ label: '工资表', sheetName: '公办在职', pages: state.calls }] }
  }
}))

import { getCachedSalaryPrintSummary } from '../../src/main/services/monthly-payroll/salaryPrintPageCache'

let directory = ''
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'gzbz-print-cache-fixture-'))
  state.calls = 0
  state.failure = ''
  state.persisted.clear()
})
afterEach(() => rmSync(directory, { recursive: true, force: true }))

const profile = { scalePercent: 100, fontFamily: '', offsetXmm: 0, offsetYmm: 0 }
const request = () => {
  const salaryWorkbookPath = join(directory, '虚构工资源.xlsx')
  writeFileSync(salaryWorkbookPath, 'fictional source, parser is isolated')
  return { salaryWorkbookPath, paper: 'small' as const, printProfiles: { salary: profile } }
}

describe('R-PRINT-20261017-01 工资计页缓存绑定实际排版输入', () => {
  it('R-PRINT-OPTIONS-20261021 所有新增排版设置均使页数缓存失效', async () => {
    const original = request()
    const first = await getCachedSalaryPrintSummary(original)
    const patches = [
      { fontSizePt: 12 }, { rowHeightMm: 8 }, { marginTopMm: 20 }, { marginBottomMm: 20 },
      { marginLeftMm: 10 }, { marginRightMm: 10 }, { widthMode: 'fit' as const },
      { heightMode: 'stretch' as const }, { rowsPerPage: 10 }, { repeatHeader: false },
      { footerPosition: 'bottom' as const }, { showPageNumbers: true }
    ]
    for (const patch of patches) await getCachedSalaryPrintSummary({ ...original, printProfiles: { salary: { ...profile, ...patch } } })
    expect(state.calls).toBe(patches.length + 1)
    expect(await getCachedSalaryPrintSummary(original)).toEqual(first)
  })
  it('相同参数可复用；字体、缩放、任一偏移和纸型变化必须重新计页', async () => {
    const original = request()
    const first = await getCachedSalaryPrintSummary(original)
    expect(await getCachedSalaryPrintSummary(original)).toEqual(first)
    for (const patch of [
      { fontFamily: '虚构中文字体' }, { scalePercent: 97.3 }, { offsetXmm: 1.1 }, { offsetYmm: 2.2 }
    ]) {
      await getCachedSalaryPrintSummary({ ...original, printProfiles: { salary: { ...profile, ...patch } } })
    }
    await getCachedSalaryPrintSummary({ ...original, paper: 'a4' })
    expect(state.calls).toBe(6)
    expect(await getCachedSalaryPrintSummary(original)).toEqual(first)
  })

  it('R-PRINT-20261021-01 改变纸张方向重新计页，切回原方向才复用原缓存', async () => {
    const original = request()
    await getCachedSalaryPrintSummary(original)
    await getCachedSalaryPrintSummary({ ...original, printProfiles: { salary: { ...profile, orientation: 'landscape' } } })
    expect(state.calls).toBe(2)
    await getCachedSalaryPrintSummary(original)
    expect(state.calls).toBe(2)
  })

  it('附加报表、选定工作表和个税源变化不能命中另一份输出的页数', async () => {
    const original = request()
    const taxWorkbookPath = join(directory, '虚构个税源.xlsx')
    writeFileSync(taxWorkbookPath, 'first fictional tax source')
    const base = { ...original, taxWorkbookPath }
    await getCachedSalaryPrintSummary(base)
    await getCachedSalaryPrintSummary({ ...base, onlySheetCandidates: ['公办在职'] })
    await getCachedSalaryPrintSummary({ ...base, extraSheets: [{ name: '退休房补', rows: [['虚构退休记录', 1]] }] })
    writeFileSync(taxWorkbookPath, 'second fictional tax source with another size')
    await getCachedSalaryPrintSummary(base)
    expect(state.calls).toBe(4)
  })

  it('本地工资和缺主文件的历史回退仍直接统计，不套用工作簿mtime缓存', async () => {
    const original = request()
    await getCachedSalaryPrintSummary({ ...original, integratedPeriod: { year: 2026, month: 10 } })
    await getCachedSalaryPrintSummary({ ...original, integratedPeriod: { year: 2026, month: 10 } })
    const missing = { ...original, salaryWorkbookPath: join(directory, 'missing.xlsx') }
    await getCachedSalaryPrintSummary(missing)
    await getCachedSalaryPrintSummary(missing)
    expect(state.calls).toBe(4)
  })

  it('指定字体的源文件未变也重测；字体卸载错误不能被旧附件页数缓存绕过', async () => {
    const input = { ...request(), printProfiles: { salary: { ...profile, fontFamily: '虚构中文字体' } } }
    await getCachedSalaryPrintSummary(input)
    await getCachedSalaryPrintSummary(input)
    expect(state.calls).toBe(2)
    state.failure = '本机未安装虚构中文字体'
    await expect(getCachedSalaryPrintSummary(input)).rejects.toThrow('本机未安装虚构中文字体')
    expect(state.calls).toBe(3)
  })
})
