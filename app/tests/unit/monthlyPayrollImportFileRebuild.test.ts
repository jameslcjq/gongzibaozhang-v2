import { overlayInsuranceBackpay } from '../../src/main/services/insuranceFinalResults'
import { hasBackpayAdjustments } from '../../src/main/services/monthly-payroll/backpayAdjustmentRows'
import { describe, expect, it, vi, beforeAll, afterAll } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync, existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as XLSX from 'xlsx'
import type { MonthlyPayrollReportResult, MonthlyPayrollRun } from '../../src/shared/types'

const outputRoot = mkdtempSync(join(tmpdir(), 'gzbz-rebuild-'))
const updates: Array<{ sql: string; params: unknown[] }> = []

vi.mock('../../src/main/db/connection', () => ({
  getDatabase: async () => ({}),
  run: async (_db: unknown, sql: string, params: unknown[]) => {
    updates.push({ sql, params })
  }
}))
vi.mock('../../src/main/config/paths', () => ({
  getSalaryPeriodOutputPath: (year: number, month: number) =>
    join(outputRoot, `${year}-${String(month).padStart(2, '0')}`)
}))

import { rebuildMonthlyPayrollImportFiles } from '../../src/main/services/monthly-payroll/importFileRebuild'

afterAll(() => rmSync(outputRoot, { recursive: true, force: true }))

function makeRun(overrides: Partial<MonthlyPayrollRun> = {}): MonthlyPayrollRun {
  return {
    id: 7,
    year: 2026,
    month: 7,
    unitFullName: '沭阳县扎下中学',
    insuranceImportPath: null,
    voucherImportPath: null,
    salaryImportPath: null,
    payrollBackpayPath: null,
    ...overrides
  } as unknown as MonthlyPayrollRun
}

/** 仿真快照：行数与 2026-07 实例2 真实月结一致（保险 13 / 凭证 48 / 补发 11）。 */
function makeSnapshot(overrides: Partial<MonthlyPayrollReportResult> = {}): MonthlyPayrollReportResult {
  const row = (n: number): Array<string | number> => ['行' + n, n]
  return {
    ok: true,
    message: '',
    sheets: [
      { name: '保险导入', columns: ['*单位代码', '*金额'], rows: Array.from({ length: 13 }, (_, i) => row(i + 1)) },
      { name: '凭证', columns: ['凭证日期', '借方金额'], rows: Array.from({ length: 48 }, (_, i) => row(i + 1)) },
      { name: '补发工资', columns: ['证件号码', '补发工资'], rows: Array.from({ length: 11 }, (_, i) => row(i + 1)) },
      { name: '报销凭证', columns: ['项目', '报销金额'], rows: [row(1), row(2)] }
    ],
    salaryImportSheets: [
      { name: '002', aoa: [['姓名', '岗位工资'], ['张三', 100]] },
      { name: '工资类别', aoa: [['行政'], ['事业']] }
    ],
    ...overrides
  }
}

const sheetNames = (filePath: string): string[] =>
  XLSX.read(readFileSync(filePath), { type: 'buffer' }).SheetNames

const dataRowCount = (filePath: string, sheetName: string): number => {
  const wb = XLSX.read(readFileSync(filePath), { type: 'buffer' })
  return XLSX.utils.sheet_to_json(wb.Sheets[sheetName], { header: 1, blankrows: false }).length
}

describe('一体化导入文件重出', () => {
  it('同步过来的记录（有快照、无文件）能重出全部四个文件', async () => {
    updates.length = 0
    const result = await rebuildMonthlyPayrollImportFiles(makeRun(), makeSnapshot())

    expect(result.items.map((item) => item.outcome)).toEqual(['rebuilt', 'rebuilt', 'rebuilt', 'rebuilt'])
    expect(result.insuranceImportPath).toBeTruthy()
    expect(result.voucherImportPath).toBeTruthy()
    expect(result.payrollBackpayPath).toBeTruthy()
    expect(result.salaryImportPath).toBeTruthy()
    for (const path of [
      result.insuranceImportPath,
      result.voucherImportPath,
      result.payrollBackpayPath,
      result.salaryImportPath
    ]) {
      expect(existsSync(path as string)).toBe(true)
    }

    // 保险导入落成 Sheet1（与首次生成一致），13 行数据 + 1 行表头
    expect(sheetNames(result.insuranceImportPath!)).toEqual(['Sheet1'])
    expect(dataRowCount(result.insuranceImportPath!, 'Sheet1')).toBe(14)
    expect(dataRowCount(result.voucherImportPath!, '凭证')).toBe(49)
    // 补发工资带「工资类别」查找表，与首次生成一致
    expect(sheetNames(result.payrollBackpayPath!)).toEqual(['补发工资', '工资类别'])
    expect(dataRowCount(result.payrollBackpayPath!, '补发工资')).toBe(12)
    // 工资导入按素材原样重出，含查找表
    expect(sheetNames(result.salaryImportPath!)).toEqual(['002', '工资类别'])

    // 路径要回写库，否则推送链路仍然读不到
    expect(updates).toHaveLength(1)
    expect(updates[0].sql).toContain('insurance_import_path = ?')
    expect(updates[0].sql).toContain('salary_import_path = ?')
    expect(updates[0].params.at(-1)).toBe(7)
  })

  it('本机已有文件时直接复用，不重复写盘也不回写库', async () => {
    updates.length = 0
    const existing = join(outputRoot, '已存在的凭证.xlsx')
    writeFileSync(existing, 'x')
    const result = await rebuildMonthlyPayrollImportFiles(
      makeRun({ voucherImportPath: existing }),
      makeSnapshot()
    )
    const voucher = result.items.find((item) => item.kind === 'voucher')
    expect(voucher?.outcome).toBe('reused')
    expect(voucher?.path).toBe(existing)
    expect(readFileSync(existing, 'utf-8')).toBe('x')
    // 其余三个仍会重出，所以还是有一次回写，但不含凭证列
    expect(updates[0].sql).not.toContain('voucher_import_path')
  })

  it('旧版本快照没有工资导入素材时，其余三个照常重出并说明原因', async () => {
    updates.length = 0
    const result = await rebuildMonthlyPayrollImportFiles(
      makeRun(),
      makeSnapshot({ salaryImportSheets: undefined })
    )
    const salary = result.items.find((item) => item.kind === 'salary')
    expect(salary?.outcome).toBe('unavailable')
    expect(salary?.reason).toContain('旧版本')
    expect(result.items.filter((item) => item.outcome === 'rebuilt')).toHaveLength(3)
  })

  it('没有快照时四个都建不出来，且不写盘', async () => {
    updates.length = 0
    const result = await rebuildMonthlyPayrollImportFiles(makeRun(), null)
    expect(result.items.every((item) => item.outcome === 'unavailable')).toBe(true)
    expect(result.items.every((item) => item.reason?.includes('没有报表快照'))).toBe(true)
    expect(updates).toHaveLength(0)
  })

  it('快照里有退休回传素材时，退休房补变动与退休补发也一并重出', async () => {
    updates.length = 0
    const result = await rebuildMonthlyPayrollImportFiles(
      makeRun(),
      makeSnapshot({
        retiredSalaryImportSheets: [
          { name: '006', aoa: [['单位编码', '住房补贴'], ['019036', 1610]] },
          { name: '单位', aoa: [['测试学校']] },
          { name: '工资类别', aoa: [['事业退休']] },
          { name: '工资批次', aoa: [['工资']] },
          { name: '备注一', aoa: [['高龄护工费']] }
        ],
        sheets: [
          ...makeSnapshot().sheets,
          { name: '退休补发工资', columns: ['证件号码', '月份', '姓名', '工资类别', '业务年度', '住房补贴', '补发工资', '其他一'], rows: [['A', 3, '甲', '事业退休', 2026, 220, '', '']] }
        ]
      })
    )
    expect(result.retiredSalaryImportPath).toBeTruthy()
    expect(result.retiredBackpayPath).toBeTruthy()
    expect(sheetNames(result.retiredSalaryImportPath as string)).toEqual(['006', '单位', '工资类别', '工资批次', '备注一'])
    // 落盘时工作表名用一体化模板的「补发工资」
    expect(sheetNames(result.retiredBackpayPath as string)).toEqual(['补发工资', '工资类别'])
    expect(dataRowCount(result.retiredBackpayPath as string, '补发工资')).toBe(2)
    expect(updates[0].sql).toContain('retired_salary_import_path')
    expect(updates[0].sql).toContain('retired_backpay_path')
  })

  it('老记录没有退休回传素材：不把它们列成"不可用"', async () => {
    const result = await rebuildMonthlyPayrollImportFiles(makeRun(), makeSnapshot())
    expect(result.items.some((item) => item.kind === 'retiredSalary' || item.kind === 'retiredBackpay')).toBe(false)
  })

  it('重名不覆盖，自动加 (n) 后缀', async () => {
    updates.length = 0
    const first = await rebuildMonthlyPayrollImportFiles(makeRun(), makeSnapshot())
    const second = await rebuildMonthlyPayrollImportFiles(makeRun(), makeSnapshot())
    expect(second.voucherImportPath).not.toBe(first.voucherImportPath)
    // 前面的用例已经占用过同名文件，序号从几开始不重要，关键是带序号且不覆盖已有文件
    expect(second.voucherImportPath).toMatch(/\(\d+\)\.xlsx$/)
    expect(existsSync(first.voucherImportPath as string)).toBe(true)
  })
})

it('insurance-only supplement is retained and rebuilt to actual xls with negative expenditure', async()=>{
  const snapshot=overlayInsuranceBackpay({ok:true,message:'',sheets:[]},[{key:'final',unitKey:'u',idCard:'110101199001010011',name:'虚构人员',executionMonth:'2026-07',details:[{month:'2026-06',field:'养老保险缴费',amount:80,historyDeducted:20}],amount:80,status:'scheduled',createdAt:'2026-07-01',evidence:'虚构'}],'2026-07')
  expect(hasBackpayAdjustments(snapshot.sheets[0].rows[0])).toBe(true)
  const result=await rebuildMonthlyPayrollImportFiles(makeRun(),snapshot)
  const wb=XLSX.read(readFileSync(result.payrollBackpayPath!),{type:'buffer'})
  const rows=XLSX.utils.sheet_to_json(wb.Sheets['补发工资'],{header:1}) as unknown[][]
  expect(rows[1][23]).toBe(-80)
  expect(wb.Sheets['补发工资'].A2.t).toBe('s')
  expect(rows[1][0]).toBe('110101199001010011')
})
