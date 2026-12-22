import { afterEach, expect, it, vi } from 'vitest'
import * as XLSX from 'xlsx'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
const state = vi.hoisted(() => ({ root: '', valid: false, waitForMonthClose: false, commits: 0 }))
vi.mock('electron', () => ({ shell: {} }))
vi.mock('chokidar', () => ({ watch: () => ({ on: () => {}, close: async () => {} }) }))
vi.mock('../../src/main/config/paths', () => ({ get dataRoot() { return path.join(state.root,'data') }, get importFolder() { return state.root }, get importSucceededFolder() { return path.join(state.root, '已导入') }, get importFailedFolder() { return path.join(state.root, '导入失败') } }))
vi.mock('../../src/main/db/connection', () => ({ getDatabase: async () => ({}), all: async () => [], run: async () => {} }))
vi.mock('../../src/main/services/readExternalWorkbook', () => ({ readExternalWorkbook: async (file:string) => file.endsWith('.xls') ? XLSX.read(fs.readFileSync(file),{type:'buffer'}) : ({ SheetNames: ['测试'], Sheets: { 测试: {} } }) }))
vi.mock('../../src/main/services/worksheetInference', () => ({ inferWorksheet: async (file:string) => file.endsWith('.xls') ? {} : ({ worksheet: { name: '在职工资', worksheetId: 'test-active' } }) }))
vi.mock('../../src/main/services/personnelExpensePlanPrefill', () => ({ isPersonnelExpensePlanWorkbook: async () => false }))
vi.mock('../../src/main/services/licenseService', () => ({ getCachedLicenseStatus: async () => ({ valid: state.valid }) }))
vi.mock('../../src/main/services/excelImport', () => ({ commitExcelImport: async (_path: string, _sheet: string, options: any) => {
  expect(options.backgroundImport).toBe(true)
  const { assertBackgroundImportLicense } = await import('../../src/main/services/backgroundImportLicense')
  await assertBackgroundImportLicense()
  if (state.waitForMonthClose) {
    const { ImportDeferredError } = await import('../../src/main/services/importDeferred')
    throw new ImportDeferredError('等待月结，原文件保留')
  }
  state.commits += 1
  return { id: 1, rowCount: 1 }
} }))
afterEach(() => { vi.useRealTimers(); fs.rmSync(state.root, { recursive: true, force: true }) })
it.each(['license', 'month-close'])('R-GZ-20261014-26 / R-GZ-20261013-11: %s pause retains the source and resumes it', async reason => {
  vi.useFakeTimers(); vi.resetModules()
  state.root = fs.mkdtempSync(path.join(os.tmpdir(), 'import-license-test-'))
  state.valid = reason !== 'license'; state.waitForMonthClose = reason === 'month-close'; state.commits = 0
  const source = path.join(state.root, 'fictional.xlsx')
  fs.writeFileSync(source, 'fictional workbook; parsing replaced in this test')
  const watcher = await import('../../src/main/services/excelImportWatcher')
  try {
    await watcher.startExcelImportWatcher()
    await vi.advanceTimersByTimeAsync(10000)
    expect(state.commits).toBe(0)
    expect(fs.existsSync(source)).toBe(true)
    expect(fs.readdirSync(path.join(state.root, '导入失败'))).toEqual([])
    expect((await watcher.getImportWatcherStatus()).logs.some(log => log.message.includes(reason === 'license' ? '授权恢复后自动重试' : '等待月结'))).toBe(true)
    state.valid = true
    state.waitForMonthClose = false
    await vi.advanceTimersByTimeAsync(30000)
    expect(state.commits).toBe(1)
    expect(fs.existsSync(source)).toBe(false)
    expect(fs.existsSync(path.join(state.root, '已导入', 'fictional.xlsx'))).toBe(true)
  } finally { await watcher.stopExcelImportWatcher() }
})

it('按简表内容归档，核验副本和快照，并将同内容的源文件都移出待导入目录',async()=>{
  vi.useFakeTimers()
  vi.resetModules()
  state.root = fs.mkdtempSync(path.join(os.tmpdir(),'brief-watch-'))
  state.valid = true
  state.waitForMonthClose = false
  state.commits = 0
  const workbook=XLSX.utils.book_new()
  const sheet=XLSX.utils.aoa_to_sheet([
    ['工资相关数据简表（截止：2026.12）'],
    ['人员编号','姓名','最高学历','工作时间','工作年限','应计学龄','工资职级','级别档次','任职时间','职务工资','级别工资','义教津贴','义教补贴','备注'],
    ['0001','模拟甲','本科','2008.09',18,0,'专技十级',15,'2020.01',2404,1196,882,985,'']
  ])
  XLSX.utils.book_append_sheet(workbook,sheet,'工资简表')
  const bytes=XLSX.write(workbook,{type:'buffer',bookType:'xls'})
  for(const name of ['1.xls','2.xls']) fs.writeFileSync(path.join(state.root,name),bytes)
  const watcher=await import('../../src/main/services/excelImportWatcher')
  try {
    await watcher.startExcelImportWatcher()
    await vi.advanceTimersByTimeAsync(15000)
    const store=await import('../../src/main/services/salaryBrief/salaryBriefStore')
    const briefs=store.listSavedSalaryBriefs()
    expect(briefs,JSON.stringify((await watcher.getImportWatcherStatus()).logs)).toHaveLength(1)
    expect(fs.readFileSync(briefs[0].storedPath).equals(bytes)).toBe(true)
    expect(JSON.parse(fs.readFileSync(briefs[0].snapshotPath,'utf8')).recordCount).toBe(1)
    expect(fs.readdirSync(path.join(state.root,'已导入')).sort()).toEqual(['1.xls','2.xls'])
    expect(state.commits).toBe(0)
  } finally { await watcher.stopExcelImportWatcher() }
})
