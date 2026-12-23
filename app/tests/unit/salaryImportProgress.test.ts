import { DatabaseSync } from 'node:sqlite'
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { quoteIdentifier, readRetainedSchemaSql } from '../../src/main/db/schema'
import { findColumnByName, getWorksheetByName, tableNameOf } from '../../src/main/services/worksheetTable'
import { getSalaryImportProgress } from '../../src/main/services/salaryImportProgress'

let db: DatabaseSync
vi.mock('../../src/main/db/connection', () => ({
  getDatabase: async () => db,
  all: async (database: DatabaseSync, sql: string) => database.prepare(sql).all()
}))

beforeEach(() => {
  db = new DatabaseSync(':memory:')
  db.exec(readRetainedSchemaSql())
})
afterEach(() => db.close())

function add(name: string, id: string | null, batch: string, year = '2027', month = '01') {
  const sheet = getWorksheetByName(name)
  const columns = ['业务年度', '月份', '工资批次编码', '证件号码', '姓名']
    .map(field => quoteIdentifier(findColumnByName(sheet, field))).join(', ')
  db.prepare(`INSERT INTO ${tableNameOf(sheet)} (${columns}) VALUES (?, ?, ?, ?, ?)`)
    .run(year, month, batch, id, '测试姓名')
}

it('空表也展示三张表，打开和刷新均可在只读连接上完成', async () => {
  db.exec('PRAGMA query_only = ON')
  const empty = await getSalaryImportProgress()
  expect(empty.periodConflict).toBe(false)
  expect(empty.tables).toEqual(['在职工资', '退休工资', '其他工资'].map(name =>
    ({ name, people: 0, rows: 0, missingIdentity: 0, periods: [] })))
  expect(await getSalaryImportProgress()).toEqual(empty)
})

it('按表跨批次去重，同批次重复、缺证件号、缺批次单独提示，不返回人员信息', async () => {
  add('在职工资', 'TEST-X', '001')
  add('在职工资', ' test-x ', '1', '2027', '1')
  add('在职工资', 'TEST-X', '002')
  add('在职工资', 'TEST-Y', '[002]数币')
  add('在职工资', null, '')
  db.exec('PRAGMA query_only = ON')
  const result = await getSalaryImportProgress()
  expect(result.tables[0]).toEqual({
    name: '在职工资', rows: 5, people: 2, missingIdentity: 1,
    periods: [{ period: '2027-01', batches: [
      { code: '', rows: 1, people: 0, duplicates: 0 },
      { code: '001', rows: 2, people: 1, duplicates: 1 },
      { code: '002', rows: 2, people: 2, duplicates: 0 }
    ] }]
  })
  expect(JSON.stringify(result)).not.toMatch(/测试姓名|test-[xy]|identity":"/i)
})

it('读取真实表内年月，及时反映新增和分流，识别跨年混期与无效月份', async () => {
  add('退休工资', 'R', '001')
  expect((await getSalaryImportProgress()).periodConflict).toBe(false)
  add('其他工资', 'A', '001', '2026', '12')
  add('其他工资', 'B', '002', '2026', '13')
  const current = await getSalaryImportProgress()
  expect(current.periodConflict).toBe(true)
  expect(current.tables[1].people).toBe(1)
  expect(current.tables[2].people).toBe(2)
  expect(current.tables[2].periods.map(group => group.period)).toEqual(['2026-12', null])
})

it('读取失败不伪装成尚未导入', async () => {
  db.exec('DROP TABLE "其他工资"')
  await expect(getSalaryImportProgress()).rejects.toThrow('其他工资')
})

it('两处入口共用核对面板，不请求财政导出接口或调用旧初始化通道', () => {
  const source = (file: string) => readFileSync('src/renderer/src/' + file, 'utf8')
  const app = source('App.vue')
  expect(app.match(/@show-salary-progress=/g)).toHaveLength(2)
  expect(app.match(/<SalaryImportProgressPanel\b/g)).toHaveLength(1)
  for (const file of ['IntegratedPortalPage', 'WorksheetView']) {
    const page = source('components/' + file + '.vue')
    expect(page).toContain("emit('show-salary-progress')")
    expect(page).not.toMatch(/expExcelPost|buildSalaryExportScript|initializeSalaryData/)
  }
  const panel = source('components/SalaryImportProgressPanel.vue')
  expect(panel.match(/window\.salaryApi\.\w+/g)).toEqual(['window.salaryApi.getSalaryImportProgress'])
  expect(panel).not.toMatch(/fetch\(|executeJavaScript\(/)
  expect(readFileSync('src/preload/preload.ts', 'utf8')).not.toContain('integrated-salary:initialize')
})
