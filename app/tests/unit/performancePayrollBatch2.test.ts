import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as XLSX from 'xlsx'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HistorySalaryRecord } from '../../src/shared/historySalary'
import type { IntegratedHistorySalaryDataset } from '../../src/shared/types'

const state = vi.hoisted(() => ({
  root: '',
  unitFullName: '测试学校',
  unitImportCode: 'TEST01',
  fakeDb: { inTransaction: false },
  historyByPeriod: new Map<string, HistorySalaryRecord[]>()
}))

vi.mock('../../src/main/config/paths', () => ({
  getDataOutputPath: (fileName?: string) => (fileName ? join(state.root, fileName) : state.root),
  getUniqueDataOutputPath: (fileName: string) => {
    let target = join(state.root, fileName)
    for (let i = 2; existsSync(target); i += 1) {
      target = join(state.root, fileName.replace(/(\.[^.]+)$/, `(${i})$1`))
    }
    return target
  }
}))
vi.mock('../../src/main/config/developmentIsolation', () => ({
  assertDevelopmentFilePath: () => undefined
}))
vi.mock('../../src/main/db/connection', () => ({
  getDatabase: async () => state.fakeDb,
  getDatabaseSync: () => state.fakeDb,
  loadPersonnelStatusIdentitySets: async () => ({
    activeIds: new Set<string>(),
    retiredIds: new Set<string>(),
    otherIds: new Set<string>()
  })
}))
vi.mock('../../src/main/services/archiveService', () => ({
  archiveDataVersion: () => 'v1',
  ensureArchiveUnit: () => ({ unitId: 'u1', unitKey: 'TEST01' })
}))
vi.mock('../../src/main/services/unitSettings', () => ({
  readUnitSettings: async () => ({
    unitFullName: state.unitFullName,
    unitImportCode: state.unitImportCode
  })
}))
vi.mock('../../src/main/services/historySalary', () => ({
  ensureHistorySalaryTables: async () => undefined,
  readPreparedHistoryPeriod: async (_db: unknown, _unit: unknown, period: { year: number; month: number }) =>
    state.historyByPeriod.get(`${period.year}-${period.month}`) ?? []
}))

import {
  generatePerformancePayrollAsync,
  generatePerformancePayrollFromHistory,
  generatePerformancePayrollFromLocal,
  mergeExcelAndArchiveBriefRecords
} from '../../src/main/services/performancePayroll'

function hashId(idCard: string): string {
  return createHash('sha256').update(idCard.replace(/\s+/g, '').toUpperCase()).digest('hex')
}

function makeHistoryRec(params: {
  name: string
  idCard: string
  salaryCategory?: string
  batchId?: string
  jobSalary?: number
  salaryLevel?: number
  postAllowance?: number
  livingAllowance?: number
}): HistorySalaryRecord {
  const cat = params.salaryCategory ?? '事业'
  const batchId = params.batchId ?? '001'
  return {
    salaryTypeId: cat === '事业' ? 'shiye' : 'other',
    salaryCategory: cat,
    batchId,
    batchName: `[${batchId}]工资`,
    unitCode: 'TEST01',
    unitName: '测试学校',
    name: params.name,
    idCard: params.idCard,
    rowIndex: 0,
    values: {
      工资类别名称: cat,
      工资批次编码: batchId,
      岗位工资: params.jobSalary ?? 2200,
      薪级工资: params.salaryLevel ?? 1000,
      岗位津贴: params.postAllowance ?? 880,
      生活补贴: params.livingAllowance ?? 400
    },
    rawValues: {}
  } as HistorySalaryRecord
}

function makeDataset(year: number, month: number, people: IntegratedHistorySalaryDataset['people']): IntegratedHistorySalaryDataset {
  return {
    year,
    month,
    agencyId: 'A1',
    agencyName: '测试学校',
    agencyCode: 'TEST01',
    saltypeId: 'S1',
    saltypeName: '事业',
    salbatchId: '001',
    salbatchName: '[001]工资',
    people,
    sourceRecordCount: people.length,
    warnings: []
  }
}

function readGeneratedSheets(filePath: string) {
  const wb = XLSX.readFile(filePath, { cellFormula: true, raw: true })
  const mainSheetName = wb.SheetNames.find((n) => n.includes('过渡表')) ?? wb.SheetNames[0]
  const diffSheetName = wb.SheetNames.find((n) => n.includes('差异') || n.includes('提醒'))
  const mainRows = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[mainSheetName], { header: 1, defval: '', raw: true })
  const diffRows = diffSheetName
    ? XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[diffSheetName], { header: 1, defval: '', raw: true })
    : []
  return { mainRows, diffRows }
}

beforeEach(() => {
  state.root = mkdtempSync(join(tmpdir(), 'gzbz-perf-batch2-'))
  state.historyByPeriod.clear()
})

afterEach(() => {
  rmSync(state.root, { recursive: true, force: true })
})

describe('第二批（03、07）：绩效缺月判定、同证冲突顺序无关与简表档案唯一性', () => {
  it('03: 仅有退休/校聘/其他批次的月份不能证明事业001覆盖；缺月列明并留空待核，完整覆盖的0月仍填0', async () => {
    // 2025-12 前月：甲（正常在职）、乙（离职/退休，2026年未在岗）
    state.historyByPeriod.set('2025-12', [
      makeHistoryRec({ name: '甲', idCard: '321322199001011001' }),
      makeHistoryRec({ name: '乙', idCard: '321322199001011002' })
    ])
    // 2026-01, 2026-02, 2026-04 有事业001（仅甲在岗）；2026-03 只有退休、校聘和002批次
    state.historyByPeriod.set('2026-1', [makeHistoryRec({ name: '甲', idCard: '321322199001011001' })])
    state.historyByPeriod.set('2026-2', [makeHistoryRec({ name: '甲', idCard: '321322199001011001' })])
    state.historyByPeriod.set('2026-3', [
      makeHistoryRec({ name: '退休丙', idCard: '321322196001011003', salaryCategory: '事业退休', batchId: '001' }),
      makeHistoryRec({ name: '校聘丁', idCard: '321322199501011004', salaryCategory: '校聘工资', batchId: 'schoolhire-close:2026-03:v1' }),
      makeHistoryRec({ name: '甲', idCard: '321322199001011001', salaryCategory: '事业', batchId: '002' })
    ])
    state.historyByPeriod.set('2026-4', [makeHistoryRec({ name: '甲', idCard: '321322199001011001' })])

    const resMissing = await generatePerformancePayrollFromHistory({
      firstPeriod: { year: 2025, month: 12 },
      secondPeriod: { year: 2026, month: 4 }
    })
    expect(resMissing.warnings.some((w) => w.includes('3月') && w.includes('事业001'))).toBe(true)
    const missingSheets = readGeneratedSheets(resMissing.filePath)
    const yiRowMissing = missingSheets.mainRows.find((r) => String(r[1]) === '乙')
    expect(yiRowMissing).toBeDefined()
    // 过渡表列：J列(索引9)=计发月份，P列(索引15)=备注
    expect(yiRowMissing![9]).toBe('')
    expect(String(yiRowMissing![15])).toContain('缺3月事业001数据')
    expect(missingSheets.diffRows.some((r) => String(r[1]) === '乙' && String(r[5]).includes('3月'))).toBe(true)

    // 补齐 2026-03 事业001 有效记录后（乙确实当年 0 个月在岗）→ 计发月份仍填 0
    state.historyByPeriod.set('2026-3', [makeHistoryRec({ name: '甲', idCard: '321322199001011001' })])
    const resComplete = await generatePerformancePayrollFromHistory({
      firstPeriod: { year: 2025, month: 12 },
      secondPeriod: { year: 2026, month: 4 }
    })
    const completeSheets = readGeneratedSheets(resComplete.filePath)
    const yiRowComplete = completeSheets.mainRows.find((r) => String(r[1]) === '乙')
    expect(yiRowComplete).toBeDefined()
    expect(yiRowComplete![9]).toBe(0)
    expect(String(yiRowComplete![15])).toContain('2026年未在岗')
  })

  it('07: 同证金额不同进入冲突清单且交换输入顺序不改变主表与异常清单结果', async () => {
    const a1 = { name: '冲突甲', idCard: '321322199001012001', jobSalary: 2200, salaryLevel: 1000, postAllowance: 880, livingAllowance: 400 }
    const a2 = { name: '冲突甲', idCard: '321322199001012001', jobSalary: 2600, salaryLevel: 1000, postAllowance: 880, livingAllowance: 400 }
    const b = { name: '正常乙', idCard: '321322199001012002', jobSalary: 2400, salaryLevel: 1100, postAllowance: 920, livingAllowance: 420 }

    const resOrder1 = await generatePerformancePayrollAsync({
      unitName: '测试学校',
      first: makeDataset(2025, 12, [a1, a2, b]),
      second: makeDataset(2026, 12, [a1, b]),
      targetYear: 2026
    })
    const resOrder2 = await generatePerformancePayrollAsync({
      unitName: '测试学校',
      first: makeDataset(2025, 12, [a2, b, a1]),
      second: makeDataset(2026, 12, [a1, b]),
      targetYear: 2026
    })

    const sheets1 = readGeneratedSheets(resOrder1.filePath)
    const sheets2 = readGeneratedSheets(resOrder2.filePath)

    // 冲突甲不进入主表自动计算，只保留正常乙，且交换顺序后主表与异常清单完全一致
    expect(sheets1.mainRows.some((r) => String(r[1]) === '冲突甲')).toBe(false)
    expect(sheets1.mainRows.some((r) => String(r[1]) === '正常乙')).toBe(true)
    expect(sheets1.mainRows).toEqual(sheets2.mainRows)
    expect(sheets1.diffRows).toEqual(sheets2.diffRows)
    expect(sheets1.diffRows.some((r) => String(r[0]) === '同证金额冲突' && String(r[1]) === '冲突甲')).toBe(true)
  })

  it('07: 简表与档案混用时先确认人员唯一性，同名异证不误合并且按身份哈希精确匹配', async () => {
    const id1 = '321322199001013001'
    const id2 = '321322199001013002'
    const people = [
      { name: '张伟', idCard: id1, jobSalary: 2200, salaryLevel: 1000, postAllowance: 880, livingAllowance: 400 },
      { name: '张伟', idCard: id2, jobSalary: 2200, salaryLevel: 1000, postAllowance: 880, livingAllowance: 400 }
    ]
    const excelBrief = [
      {
        rowNumber: 1,
        personCode: '',
        name: '张伟',
        workStartYm: '',
        appointmentYm: '2026-05',
        amounts: { 岗位工资: 2600, 薪级工资: 1000, 岗位津贴: 980, 生活补贴: 400 }
      }
    ]
    const archiveBrief = [
      {
        rowNumber: 1,
        personCode: 'P001',
        name: '张伟',
        identityHash: hashId(id1),
        workStartYm: '',
        appointmentYm: '2026-09',
        appointmentIsEffectiveYm: true,
        amounts: { 岗位工资: 2500, 薪级工资: 1000, 岗位津贴: 950, 生活补贴: 400 }
      }
    ]

    const mergeWarnings: string[] = []
    const merged = mergeExcelAndArchiveBriefRecords(excelBrief, archiveBrief, people, mergeWarnings)!
    expect(mergeWarnings.some((w) => w.includes('张伟') && w.includes('同名异证'))).toBe(true)
    // 不应误合并为 1 条，应保持 2 条独立记录
    expect(merged).toHaveLength(2)

    const res = await generatePerformancePayrollAsync({
      unitName: '测试学校',
      first: makeDataset(2025, 12, people),
      second: makeDataset(2026, 12, people),
      briefRecords: merged,
      targetYear: 2026
    })
    const { mainRows, diffRows } = readGeneratedSheets(res.filePath)
    // 两位同名「张伟」共产生 3 条数据行：id1 精确命中档案（8个月+4个月，PROMO_2 姓名列留空，后段岗位津贴 950），id2 未被简表误合并（12个月，岗位津贴 880）
    const dataRows = mainRows.filter((r) => typeof r[5] === 'number' && typeof r[9] === 'number')
    expect(dataRows).toHaveLength(3)
    expect(dataRows.map((r) => [r[1], r[5], r[9]])).toEqual([
      ['张伟', 880, 8],
      ['', 950, 4],
      ['张伟', 880, 12]
    ])
    expect(diffRows.some((r) => String(r[0]) === '同名异证未自动关联' && String(r[2]) === id2)).toBe(true)
    expect(diffRows.some((r) => String(r[0]) === '同名异证未自动关联' && String(r[2]) === id1)).toBe(false)
  })

  it('发版复核P1: 历史与本地入口遇到非空非法金额（含错位逗号如"88,00"、"8,80"、"1,23,4"、"880,"）不得静默变为0或放大，真零与合规千分位正常计算', async () => {
    // 1) 历史入口：区分合法数字、真零、合规千分位与非法非空文本/错位逗号
    const rec = (name: string, idCard: string, postAllowance: unknown) =>
      makeHistoryRec({ name, idCard, postAllowance: postAllowance as number })
    state.historyByPeriod.set('2025-12', [
      rec('正常甲', '321322199001014001', 880),
      rec('真零乙', '321322199001014002', 0),
      rec('千分位丙', '321322199001014003', '1,280.50'),
      rec('非法丁', '321322199001014004', '880元'),
      rec('非法戊', '321322199001014005', '错误金额'),
      rec('错位己', '321322199001014006', '8,80'),
      rec('错位庚', '321322199001014007', '1,23,4'),
      rec('错位辛', '321322199001014008', '88,00'),
      rec('错位壬', '321322199001014009', '880,')
    ])
    state.historyByPeriod.set('2026-12', [
      rec('正常甲', '321322199001014001', 880),
      rec('真零乙', '321322199001014002', 0),
      rec('千分位丙', '321322199001014003', '1,280.50'),
      rec('非法丁', '321322199001014004', '880元'),
      rec('非法戊', '321322199001014005', '错误金额'),
      rec('错位己', '321322199001014006', '8,80'),
      rec('错位庚', '321322199001014007', '1,23,4'),
      rec('错位辛', '321322199001014008', '88,00'),
      rec('错位壬', '321322199001014009', '880,')
    ])

    const histRes = await generatePerformancePayrollFromHistory({
      firstPeriod: { year: 2025, month: 12 },
      secondPeriod: { year: 2026, month: 12 }
    })
    const histSheets = readGeneratedSheets(histRes.filePath)
    // 正常甲、真零乙、千分位丙正常计算；其余非法文本与错位逗号均不得进入主表
    expect(histSheets.mainRows.find((r) => String(r[1]) === '正常甲')?.[5]).toBe(880)
    expect(histSheets.mainRows.find((r) => String(r[1]) === '真零乙')?.[5]).toBe(0)
    expect(histSheets.mainRows.find((r) => String(r[1]) === '千分位丙')?.[5]).toBe(1280.5)
    for (const [name, raw] of [
      ['非法丁', '880元'],
      ['非法戊', '错误金额'],
      ['错位己', '8,80'],
      ['错位庚', '1,23,4'],
      ['错位辛', '88,00'],
      ['错位壬', '880,']
    ]) {
      expect(histSheets.mainRows.some((r) => String(r[1]) === name), `历史入口不应放行 ${name}(${raw})`).toBe(false)
      expect(histSheets.diffRows.some((r) => String(r[0]) === '非法金额待核' && String(r[1]) === name && String(r[5]).includes(raw)), `历史入口应记录 ${name}(${raw})`).toBe(true)
    }

    // 2) 本地工作簿入口：同样拦截非空非法文本及错位逗号，不静默按 0 或放大计发
    const makeLocalXlsx = (fileName: string) => {
      const wb = XLSX.utils.book_new()
      const aoa = [
        ['姓名', '证件号码', '岗位工资', '薪级工资', '岗位津贴', '生活补贴'],
        ['正常甲', '321322199001014001', 2200, 1000, 880, 400],
        ['千分位丙', '321322199001014003', 2200, 1000, '1,280.50', 400],
        ['非法丁', '321322199001014004', 2200, 1000, '880元', 400],
        ['错位己', '321322199001014006', 2200, 1000, '8,80', 400],
        ['错位庚', '321322199001014007', 2200, 1000, '1,23,4', 400],
        ['错位辛', '321322199001014008', 2200, 1000, '88,00', 400],
        ['错位壬', '321322199001014009', 2200, 1000, '880,', 400]
      ]
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), 'Sheet1')
      const path = join(state.root, fileName)
      XLSX.writeFile(wb, path)
      return path
    }
    const localRes = await generatePerformancePayrollFromLocal({
      firstWorkbookPath: makeLocalXlsx('local-2025-12.xlsx'),
      secondWorkbookPath: makeLocalXlsx('local-2026-12.xlsx'),
      firstPeriod: { year: 2025, month: 12 },
      secondPeriod: { year: 2026, month: 12 }
    })
    const localSheets = readGeneratedSheets(localRes.filePath)
    expect(localSheets.mainRows.find((r) => String(r[1]) === '正常甲')?.[5]).toBe(880)
    expect(localSheets.mainRows.find((r) => String(r[1]) === '千分位丙')?.[5]).toBe(1280.5)
    for (const [name, raw] of [
      ['非法丁', '880元'],
      ['错位己', '8,80'],
      ['错位庚', '1,23,4'],
      ['错位辛', '88,00'],
      ['错位壬', '880,']
    ]) {
      expect(localSheets.mainRows.some((r) => String(r[1]) === name), `本地入口不应放行 ${name}(${raw})`).toBe(false)
      expect(localSheets.diffRows.some((r) => String(r[0]) === '非法金额待核' && String(r[1]) === name && String(r[5]).includes(raw)), `本地入口应记录 ${name}(${raw})`).toBe(true)
    }
  })
})
