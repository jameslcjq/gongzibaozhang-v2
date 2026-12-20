import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as XLSX from 'xlsx'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { parseSalaryBrief } from '../../src/shared/salaryBrief'
import { parseSalaryRoster } from '../../src/shared/salaryRosterParser'
import {
  calculateAnnualAdjustmentBackpay,
  enumerateMonthsInclusive,
  type BackpayActivePerson,
  type HistoryPersonMonthRecord,
  type HistorySalaryRangeData
} from '../../src/shared/salaryAdjustmentBackpay'

// ---------------------------------------------------------------------------
// 集成测试 Mock（用于 T9/T10 端到端 SQLite 落账、防陈旧、撤销与双导出验证）
// ---------------------------------------------------------------------------

const state = vi.hoisted(() => ({
  db: undefined as DatabaseSync | undefined,
  root: '',
  mode: 'integrated' as 'integrated' | 'salary-workbook'
}))

vi.mock('../../src/main/db/connection', () => ({
  getDatabase: async () => state.db,
  all: async (_db: unknown, sql: string, params: unknown[] = []) => state.db!.prepare(sql).all(...(params as any[])),
  get: async (_db: unknown, sql: string, params: unknown[] = []) => state.db!.prepare(sql).get(...(params as any[])),
  run: async (_db: unknown, sql: string, params: unknown[] = []) => {
    if (/^\s*(BEGIN|COMMIT|ROLLBACK)/.test(sql)) return
    state.db!.prepare(sql).run(...(params as any[]))
  },
  runWithLastId: async (_db: unknown, sql: string, params: unknown[] = []) => {
    const result = state.db!.prepare(sql).run(...(params as any[]))
    return { lastId: Number(result.lastInsertRowid), changes: result.changes }
  }
}))

vi.mock('../../src/main/db/schema', () => ({
  quoteIdentifier: (name: string) => `"${name}"`,
  getWorksheetLocalColumns: () => ['业务年度', '月份'].map((name) => ({ columnName: name, field: { name } }))
}))

vi.mock('../../src/main/services/worksheetTable', () => ({
  getWorksheetByName: (name: string) => ({ name }),
  tableNameOf: (sheet: { name: string }) => `"${sheet.name}"`,
  findColumnByName: (_sheet: unknown, name: string) => name,
  tryFindColumnByName: (_sheet: unknown, name: string) => {
    if (name === '基本补发') return undefined // 模拟真实 worksheets-retained.json 使用「补发工资」列
    const allowed = new Set(['工资类别名称', '补发工资', '教护津贴'])
    return allowed.has(name) ? name : undefined
  }
}))

vi.mock('../../src/main/config/paths', () => ({
  getUniqueDataOutputPath: (fileName: string) => join(state.root, fileName)
}))

vi.mock('../../src/main/services/readExternalWorkbook', async () => {
  const XLSXModule = await import('xlsx')
  const fs = await import('node:fs')
  return {
    readExternalWorkbook: async (filePath: string, options: XLSX.ParsingOptions) =>
      XLSXModule.read(fs.readFileSync(filePath), options)
  }
})

vi.mock('../../src/main/services/monthly-payroll/monthlyPayrollSettings', () => ({
  readMonthlyPayrollSettings: async () => ({ dataSourceMode: state.mode })
}))

vi.mock('../../src/main/services/localSalaryCycle', () => ({
  resolveCurrentSalaryPeriod: async () => ({ year: 2027, month: 1 })
}))

vi.mock('../../src/main/services/unitSettings', () => ({
  readUnitSettings: async () => ({ unitImportCode: 'U001', unitFullName: '测试学校' })
}))

import {
  applySalaryBriefWithBackpay,
  previewSalaryBriefWithBackpay,
  revertLastSalaryBrief
} from '../../src/main/services/salaryBrief/salaryBriefAdjustment'
import {
  FISCAL_COL_POST_SALARY,
  FISCAL_COL_SCALE_SALARY,
  buildAdjustedIntegratedSalaryRow,
  buildAnnualPromotionStatsWorkbook,
  buildChangeDetailWorkbook,
  exportFiscalBackpayWorkbook,
  exportSalaryAdjustmentChangeDetail
} from '../../src/main/services/salaryBrief/salaryAdjustmentExport'

// ---------------------------------------------------------------------------
// 测试数据构造器
// ---------------------------------------------------------------------------

const BRIEF_HEADER = [
  '序号',
  '单位名称',
  '人员\n编号',
  '姓名',
  '工作\n时间',
  '工资\n职级',
  '任职\n时间',
  '级别\n档次',
  '工资\n总额',
  '职务\n工资',
  '级别\n工资',
  '义教\n津贴',
  '义教\n补贴',
  '提高10%',
  '教护\n津贴',
  '备注'
]

function makeBriefRow(opts: {
  no: number
  code: string
  name: string
  workStart?: string
  rank?: string
  appointment?: string
  levelGrade?: string
  post: number
  scale: number
  allowance: number
  subsidy: number
  raiseTen?: number
  teaching?: number
  remark?: string
}): unknown[] {
  const total = opts.post + opts.scale + opts.allowance + opts.subsidy + (opts.raiseTen ?? 0) + (opts.teaching ?? 0)
  return [
    opts.no,
    '测试学校',
    opts.code,
    opts.name,
    opts.workStart ?? '2016.09',
    opts.rank ?? '专技10级',
    opts.appointment ?? '2024.12',
    opts.levelGrade ?? '15级',
    total,
    opts.post,
    opts.scale,
    opts.allowance,
    opts.subsidy,
    opts.raiseTen ?? 0,
    opts.teaching ?? 0,
    opts.remark ?? ''
  ]
}

/** 构造 26 列年度晋级花名册（含分页外壳、教护津贴、静态补发列与审批意见）。 */
function makeAnnualPromotionRosterAoa(
  entries: Array<{
    seq: number
    code: string
    name: string
    workStart: string
    before: [number, number, number, number, number] // post, scale, teaching, allowance, subsidy
    after: [number, number, number, number, number]
    effectiveYm: string
    staticMonths?: number
    staticAmount?: number
  }>,
  overrideApproval?: { count: number; total: number }
): unknown[][] {
  const totalDelta = entries.reduce((acc, e) => {
    const b = e.before.reduce((s, v) => s + v, 0)
    const a = e.after.reduce((s, v) => s + v, 0)
    return acc + (a - b)
  }, 0)
  const appCount = overrideApproval?.count ?? entries.length
  const appTotal = overrideApproval?.total ?? totalDelta

  const header1 = [
    '序号', '人员编号', '姓名', '工作时间', '工作年限', '性别',
    '变动前', '', '', '', '', '', '',
    '变动后', '', '', '', '', '', '',
    '月增资额', '起薪年月', '补发月数', '补发金额', '备注', ''
  ]
  const header2 = [
    '', '', '', '', '', '',
    '小计', '岗位工资', '薪级', '薪级工资', '教护津贴', '义教津贴', '义教补贴',
    '小计', '岗位工资', '薪级', '薪级工资', '教护津贴', '义教津贴', '义教补贴',
    '', '', '', '', '', ''
  ]

  const rows: unknown[][] = [
    ['江苏省事业单位工作人员每年一次晋级花名册', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', `审批机关意见：同意表中 ${appCount} 人工资变动，月增资 ${appTotal.toFixed(2)} 元`],
    header1,
    header2
  ]

  entries.forEach((e, idx) => {
    const bSub = e.before.reduce((s, v) => s + v, 0)
    const aSub = e.after.reduce((s, v) => s + v, 0)
    const delta = aSub - bSub
    rows.push([
      e.seq, e.code, e.name, e.workStart, 10, '男',
      bSub, e.before[0], '15级', e.before[1], e.before[2], e.before[3], e.before[4],
      aSub, e.after[0], '16级', e.after[1], e.after[2], e.after[3], e.after[4],
      delta, e.effectiveYm, e.staticMonths ?? 11, e.staticAmount ?? delta * (e.staticMonths ?? 11), '', ''
    ])
    // 模拟分页打印外壳（每页插入本页小计、签字栏、重复表头）
    if (idx === 0 && entries.length > 1) {
      rows.push(['', '', '本页小计', '', '', '', bSub, '', '', '', '', '', '', aSub, '', '', '', '', '', '', delta, '', '', '', '', ''])
      rows.push(['', '', '单位负责人：张三  经办人：李四', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', ''])
      rows.push(header1)
      rows.push(header2)
    }
  })

  // 末页空白序号占位行 + 合计行
  rows.push([entries.length + 1, '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', ''])
  rows.push(['', '', '合计', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', totalDelta, '', '', '', '', ''])
  return rows
}

/** 构造 26 列职称等级变动花名册。 */
function makeTitleChangeRosterAoa(
  entries: Array<{
    seq: number
    code: string
    name: string
    workStart: string
    before: [number, number, number, number] // post, scale, allowance, subsidy
    after: [number, number, number, number]
    effectiveYm: string
  }>
): unknown[][] {
  const totalDelta = entries.reduce((acc, e) => {
    const b = e.before.reduce((s, v) => s + v, 0)
    const a = e.after.reduce((s, v) => s + v, 0)
    return acc + (a - b)
  }, 0)
  const header1 = [
    '序号', '人员编号', '姓名', '工作时间', '工作年限', '性别',
    '变动前', '', '', '', '', '', '',
    '变动后', '', '', '', '', '', '',
    '月增资额', '起薪年月', '补发月数', '补发金额', '备注', ''
  ]
  const header2 = [
    '', '', '', '', '', '',
    '小计', '岗位', '岗位工资', '薪级', '薪级工资', '义教津贴', '义教补贴',
    '小计', '岗位', '岗位工资', '薪级', '薪级工资', '义教津贴', '义教补贴',
    '', '', '', '', '', ''
  ]
  const rows: unknown[][] = [
    ['江苏省事业单位工作人员职称等级变动花名册', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', `同意表中${entries.length}人工资变动，月增资${totalDelta}元`],
    header1,
    header2
  ]
  for (const e of entries) {
    const bSub = e.before.reduce((s, v) => s + v, 0)
    const aSub = e.after.reduce((s, v) => s + v, 0)
    const delta = aSub - bSub
    rows.push([
      e.seq, e.code, e.name, e.workStart, 8, '男',
      bSub, '专技10级', e.before[0], '15级', e.before[1], e.before[2], e.before[3],
      aSub, '专技9级', e.after[0], '15级', e.after[1], e.after[2], e.after[3],
      delta, e.effectiveYm, 10, delta * 10, '', ''
    ])
  }
  return rows
}

/** 构造 25 列新参加工作人员工资定级花名册（无工作年限列）。 */
function makeNewHireGradeRosterAoa(
  entries: Array<{
    seq: number
    code: string
    name: string
    workStart: string
    before: [number, number, number, number]
    after: [number, number, number, number]
    effectiveYm: string
  }>
): unknown[][] {
  const totalDelta = entries.reduce((acc, e) => {
    const b = e.before.reduce((s, v) => s + v, 0)
    const a = e.after.reduce((s, v) => s + v, 0)
    return acc + (a - b)
  }, 0)
  const header1 = [
    '序号', '人员编号', '姓名', '工作时间', '性别',
    '变动前', '', '', '', '', '', '',
    '变动后', '', '', '', '', '', '',
    '月增资额', '起薪年月', '补发月数', '补发金额', '备注', ''
  ]
  const header2 = [
    '', '', '', '', '',
    '小计', '岗位', '岗位工资', '薪级', '薪级工资', '义教津贴', '义教补贴',
    '小计', '岗位', '岗位工资', '薪级', '薪级工资', '义教津贴', '义教补贴',
    '', '', '', '', '', ''
  ]
  const rows: unknown[][] = [
    ['新参加工作人员工资定级花名册', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', `同意表中${entries.length}人工资变动，月增资${totalDelta}元`],
    header1,
    header2
  ]
  for (const e of entries) {
    const bSub = e.before.reduce((s, v) => s + v, 0)
    const aSub = e.after.reduce((s, v) => s + v, 0)
    const delta = aSub - bSub
    rows.push([
      e.seq, e.code, e.name, e.workStart, '女',
      bSub, '见习', e.before[0], '见习', e.before[1], e.before[2], e.before[3],
      aSub, '专技12级', e.after[0], '7级', e.after[1], e.after[2], e.after[3],
      delta, e.effectiveYm, 3, delta * 3, '', ''
    ])
  }
  return rows
}

function makeHistoryRange(
  startYm: string,
  endYm: string,
  availableMonths: string[],
  generator: (ym: string) => HistoryPersonMonthRecord[]
): HistorySalaryRangeData {
  const allMonths = enumerateMonthsInclusive(startYm, endYm)
  const availSet = new Set(availableMonths)
  const recordsByMonth: Record<string, HistoryPersonMonthRecord[]> = {}
  for (const ym of availableMonths) {
    recordsByMonth[ym] = generator(ym)
  }
  return {
    startYm,
    endYm,
    availableMonths,
    missingMonths: allMonths.filter((m) => !availSet.has(m)),
    recordsByMonth
  }
}

function makeActive(
  idCard: string,
  name: string,
  amounts: Record<string, number>,
  deptOrder = 1,
  salaryType = '事业'
): BackpayActivePerson {
  return { idCard, name, amounts, deptOrder, salaryType, basicBackpay: 0, rowId: deptOrder }
}

// ---------------------------------------------------------------------------
// 纯函数验收测试矩阵 T1 ~ T8
// ---------------------------------------------------------------------------

describe('年度调资补发测算引擎（T1~T8 矩阵）', () => {
  it('T1 & T2：次年 1 月跨年兑现补 12 个月、当年 12 月兑现补 11 个月，并彻底忽略花名册静态补发列', () => {
    const brief = parseSalaryBrief([
      ['测试学校（截止：2026.12）'],
      BRIEF_HEADER,
      makeBriefRow({ no: 1, code: 'P001', name: '张明', post: 2404, scale: 1296, allowance: 882, subsidy: 985 })
    ])
    const roster = parseSalaryRoster(
      makeAnnualPromotionRosterAoa([
        {
          seq: 1,
          code: 'P001',
          name: '张明',
          workStart: '2016.09',
          before: [2404, 1196, 0, 882, 985],
          after: [2404, 1296, 0, 882, 985],
          effectiveYm: '2026.01',
          staticMonths: 11, // 人社按 12 月制表写死的 11 个月
          staticAmount: 1100
        }
      ]),
      { sourceFileName: '2026晋级花名册.xls' }
    )

    // 强制断言：解析结果对象不含任何静态补发月数/补发金额字段
    expect(roster.approvalCheck.passed).toBe(true)
    expect('backpayMonths' in roster.entries[0]).toBe(false)
    expect('backpayAmount' in roster.entries[0]).toBe(false)

    const months12 = enumerateMonthsInclusive('2026-01', '2026-12')
    const history12 = makeHistoryRange('2026-01', '2026-12', months12, (ym) => [
      { ym, idCard: 'ID-ZM', name: '张明', amounts: { 岗位工资: 2404, 薪级工资: 1196, 岗位津贴: 882, 生活补贴: 985 } }
    ])

    // T1: T = 2027-01 → 追溯 2026-01..2026-12 共 12 个月（100 * 12 = 1200）
    const resT1 = calculateAnnualAdjustmentBackpay({
      adjustmentYear: 2026,
      cashOutYm: '2027-01',
      enginePreference: 'auto',
      briefRecords: brief.records,
      activePeople: [makeActive('ID-ZM', '张明', { 岗位工资: 2404, 薪级工资: 1196, 岗位津贴: 882, 生活补贴: 985 })],
      rosters: [roster],
      historyRange: history12
    })
    expect(resT1.activeItems).toHaveLength(1)
    expect(resT1.activeItems[0].rosterVerified).toBe(true)
    expect(resT1.activeItems[0].segments[0].monthsCount).toBe(12)
    expect(resT1.activeItems[0].totalBackpay).toBe(1200)

    // T2: T = 2026-12 → 追溯 2026-01..2026-11 共 11 个月（100 * 11 = 1100）
    const months11 = enumerateMonthsInclusive('2026-01', '2026-11')
    const history11 = makeHistoryRange('2026-01', '2026-11', months11, (ym) => [
      { ym, idCard: 'ID-ZM', name: '张明', amounts: { 岗位工资: 2404, 薪级工资: 1196, 岗位津贴: 882, 生活补贴: 985 } }
    ])
    const resT2 = calculateAnnualAdjustmentBackpay({
      adjustmentYear: 2026,
      cashOutYm: '2026-12',
      enginePreference: 'auto',
      briefRecords: brief.records,
      activePeople: [makeActive('ID-ZM', '张明', { 岗位工资: 2404, 薪级工资: 1196, 岗位津贴: 882, 生活补贴: 985 })],
      rosters: [roster],
      historyRange: history11
    })
    expect(resT2.activeItems[0].segments[0].monthsCount).toBe(11)
    expect(resT2.activeItems[0].totalBackpay).toBe(1100)
  })

  it('T3：3 类花名册混传（26列职称、26列晋级含教护津贴、25列定级）自动识别、去分页外壳与审批闭环自检', () => {
    const promoAoa = makeAnnualPromotionRosterAoa([
      {
        seq: 1,
        code: 'P01',
        name: '甲教师',
        workStart: '2015.09',
        before: [2404, 1100, 10, 882, 985],
        after: [2404, 1200, 15, 972, 985],
        effectiveYm: '2026.01'
      },
      {
        seq: 2,
        code: 'P02',
        name: '乙教师',
        workStart: '2018.09',
        before: [2404, 900, 0, 882, 985],
        after: [2404, 980, 0, 882, 985],
        effectiveYm: '2026.01'
      }
    ])
    const titleAoa = makeTitleChangeRosterAoa([
      {
        seq: 1,
        code: 'P01',
        name: '甲教师',
        workStart: '2015.09',
        before: [2404, 1200, 972, 985],
        after: [2607, 1200, 1024, 985],
        effectiveYm: '2026.03'
      }
    ])
    const hireAoa = makeNewHireGradeRosterAoa([
      {
        seq: 1,
        code: 'P03',
        name: '丙见习',
        workStart: '2025.09',
        before: [2398, 0, 578, 985],
        after: [2166, 513, 882, 985],
        effectiveYm: '2026.09'
      }
    ])

    const rPromo = parseSalaryRoster(promoAoa, { sourceFileName: '2026晋级.xls' })
    const rTitle = parseSalaryRoster(titleAoa, { sourceFileName: '2026职称.xls' })
    const rHire = parseSalaryRoster(hireAoa, { sourceFileName: '2026定级.xls' })

    expect(rPromo.rosterType).toBe('annual_promotion')
    expect(rPromo.entries).toHaveLength(2)
    expect(rPromo.entries[0].after['教护津贴']).toBe(15)
    expect(rPromo.approvalCheck.passed).toBe(true)

    expect(rTitle.rosterType).toBe('title_change')
    expect(rTitle.entries).toHaveLength(1)
    expect(rTitle.approvalCheck.passed).toBe(true)

    expect(rHire.rosterType).toBe('new_hire_grade')
    expect(rHire.entries).toHaveLength(1)
    expect(rHire.approvalCheck.passed).toBe(true)

    // 审批意见闭环篡改拦截验证
    const tampered = parseSalaryRoster(
      makeAnnualPromotionRosterAoa(
        [
          {
            seq: 1,
            code: 'P01',
            name: '甲教师',
            workStart: '2015.09',
            before: [2404, 1100, 0, 882, 985],
            after: [2404, 1200, 0, 882, 985],
            effectiveYm: '2026.01'
          }
        ],
        { count: 2, total: 250 }
      ),
      { sourceFileName: '异常花名册.xls' }
    )
    expect(tampered.approvalCheck.passed).toBe(false)
    expect(tampered.approvalCheck.warnings.join(' ')).toContain('人数闭环核对失败')
    expect(tampered.approvalCheck.warnings.join(' ')).toContain('月增资额闭环核对失败')
  })

  it('T4：双重津贴自动拆段（周东舰 2026-01 津贴+90 与 2026-03 津贴+52，1-2月不误含+52）且导出多段公式', () => {
    const brief = parseSalaryBrief([
      ['测试学校（截止：2026.12）'],
      BRIEF_HEADER,
      makeBriefRow({ no: 1, code: 'ZD01', name: '周东舰', post: 2607, scale: 1296, allowance: 1024, subsidy: 985 })
    ])
    const rPromo = parseSalaryRoster(
      makeAnnualPromotionRosterAoa([
        {
          seq: 1,
          code: 'ZD01',
          name: '周东舰',
          workStart: '2012.09',
          before: [2404, 1196, 0, 882, 985],
          after: [2404, 1296, 0, 972, 985],
          effectiveYm: '2026.01'
        }
      ]),
      { sourceFileName: '晋级.xls' }
    )
    const rTitle = parseSalaryRoster(
      makeTitleChangeRosterAoa([
        {
          seq: 1,
          code: 'ZD01',
          name: '周东舰',
          workStart: '2012.09',
          before: [2404, 1296, 972, 985],
          after: [2607, 1296, 1024, 985],
          effectiveYm: '2026.03'
        }
      ]),
      { sourceFileName: '职称.xls' }
    )

    const months12 = enumerateMonthsInclusive('2026-01', '2026-12')
    const history12 = makeHistoryRange('2026-01', '2026-12', months12, (ym) => [
      { ym, idCard: 'ID-ZDJ', name: '周东舰', amounts: { 岗位工资: 2404, 薪级工资: 1196, 岗位津贴: 882, 生活补贴: 985 } }
    ])

    const res = calculateAnnualAdjustmentBackpay({
      adjustmentYear: 2026,
      cashOutYm: '2027-01',
      enginePreference: 'auto',
      briefRecords: brief.records,
      activePeople: [makeActive('ID-ZDJ', '周东舰', { 岗位工资: 2404, 薪级工资: 1196, 岗位津贴: 882, 生活补贴: 985 })],
      rosters: [rPromo, rTitle],
      historyRange: history12
    })

    const zdj = res.activeItems[0]
    expect(zdj.rosterVerified).toBe(true)
    const allowanceSegs = zdj.segments.filter((s) => s.field === '岗位津贴')
    expect(allowanceSegs).toHaveLength(2)
    expect(allowanceSegs[0]).toMatchObject({ effectiveYm: '2026-01', monthlyDelta: 90, monthsCount: 12, backpayAmount: 1080 })
    expect(allowanceSegs[1]).toMatchObject({ effectiveYm: '2026-03', monthlyDelta: 52, monthsCount: 10, backpayAmount: 520 })

    // 核对 1-2 月目标津贴为 972（不含+52），3-12 月目标津贴为 1024
    const feb = zdj.monthlyBreakdown.find((m) => m.ym === '2026-02')!
    const mar = zdj.monthlyBreakdown.find((m) => m.ym === '2026-03')!
    expect(feb.target['岗位津贴']).toBe(972)
    expect(mar.target['岗位津贴']).toBe(1024)
    // 总补发 = 薪级(100*12) + 岗位(203*10) + 津贴(90*12 + 52*10) = 1200 + 2030 + 1600 = 4830
    expect(zdj.totalBackpay).toBe(4830)

    // 验证 20 列公式表多段津贴公式
    const wb = buildChangeDetailWorkbook({
      filePath: 'brief.xls',
      fileName: 'brief.xls',
      title: brief.title,
      cutoff: brief.cutoff,
      mode: 'integrated',
      period: { year: 2027, month: 1 },
      briefCount: 1,
      matchedCount: 1,
      matchedByName: 1,
      snapshotHash: 'test',
      rosters: [rPromo, rTitle],
      calculation: res,
      warnings: []
    })
    const sheet = wb.Sheets[wb.SheetNames[0]]
    expect(sheet['Q4'].f).toBe('G4+K4+O4')
    expect(sheet['R4'].f).toContain('90*12+52*10')
    expect(sheet['R4'].v).toBe(4830)
    expect(sheet['S4'].f).toBe('Q4+R4')
    expect(sheet['T4'].v).toContain('岗位津贴+142元含')
  })

  it('T5：无花名册降级路径（简表推定 + 双重津贴标黄 + 手动拆段重算）', () => {
    const brief = parseSalaryBrief([
      ['测试学校（截止：2026.12）'],
      BRIEF_HEADER,
      makeBriefRow({
        no: 1,
        code: 'NR01',
        name: '王老师',
        appointment: '2026.02',
        post: 2607,
        scale: 1296,
        allowance: 1024,
        subsidy: 985
      })
    ])
    const months12 = enumerateMonthsInclusive('2026-01', '2026-12')
    const history12 = makeHistoryRange('2026-01', '2026-12', months12, (ym) => [
      { ym, idCard: 'ID-W', name: '王老师', amounts: { 岗位工资: 2404, 薪级工资: 1196, 岗位津贴: 882, 生活补贴: 985 } }
    ])

    const initial = calculateAnnualAdjustmentBackpay({
      adjustmentYear: 2026,
      cashOutYm: '2027-01',
      enginePreference: 'auto',
      briefRecords: brief.records,
      activePeople: [makeActive('ID-W', '王老师', { 岗位工资: 2404, 薪级工资: 1196, 岗位津贴: 882, 生活补贴: 985 })],
      historyRange: history12
    })
    expect(initial.activeItems[0].hasDualAllowanceWarning).toBe(true)
    expect(initial.activeItems[0].segments.find((s) => s.field === '岗位工资')?.effectiveYm).toBe('2026-03')
    expect(initial.activeItems[0].segments.find((s) => s.field === '薪级工资')?.effectiveYm).toBe('2026-01')

    // 页面手动拆段重算
    const split = calculateAnnualAdjustmentBackpay({
      adjustmentYear: 2026,
      cashOutYm: '2027-01',
      enginePreference: 'auto',
      briefRecords: brief.records,
      activePeople: [makeActive('ID-W', '王老师', { 岗位工资: 2404, 薪级工资: 1196, 岗位津贴: 882, 生活补贴: 985 })],
      historyRange: history12,
      overrides: [
        {
          personKey: 'ID-W',
          segments: [
            { field: '岗位工资', effectiveYm: '2026-03', monthlyDelta: 203 },
            { field: '薪级工资', effectiveYm: '2026-01', monthlyDelta: 100 },
            { field: '岗位津贴', effectiveYm: '2026-01', monthlyDelta: 90 },
            { field: '岗位津贴', effectiveYm: '2026-03', monthlyDelta: 52 }
          ]
        }
      ]
    })
    expect(split.activeItems[0].manualAdjusted).toBe(true)
    expect(split.activeItems[0].totalBackpay).toBe(4830)
  })

  it('T6：历史工资缺 1-8 月降级估算（9-12 月实算、1-8 月估算并显式标记 [降级估算·缺8个月]）', () => {
    const brief = parseSalaryBrief([
      ['测试学校（截止：2026.12）'],
      BRIEF_HEADER,
      makeBriefRow({ no: 1, code: 'M01', name: '赵老师', post: 2404, scale: 1296, allowance: 882, subsidy: 985 })
    ])
    const historyPartial = makeHistoryRange('2026-01', '2026-12', ['2026-09', '2026-10', '2026-11', '2026-12'], (ym) => [
      { ym, idCard: 'ID-Z', name: '赵老师', amounts: { 岗位工资: 2404, 薪级工资: 1196, 岗位津贴: 882, 生活补贴: 985 } }
    ])

    const res = calculateAnnualAdjustmentBackpay({
      adjustmentYear: 2026,
      cashOutYm: '2027-01',
      enginePreference: 'auto',
      briefRecords: brief.records,
      activePeople: [makeActive('ID-Z', '赵老师', { 岗位工资: 2404, 薪级工资: 1196, 岗位津贴: 882, 生活补贴: 985 })],
      historyRange: historyPartial
    })

    const item = res.activeItems[0]
    expect(item.calcMode).toBe('mixed_fallback')
    expect(item.missingHistoryMonths).toHaveLength(8)
    expect(item.warnings.join(' ')).toContain('[降级估算·缺8个月]')
    expect(item.totalBackpay).toBe(1200)
    expect(item.monthlyBreakdown.filter((m) => m.source === 'history')).toHaveLength(4)
    expect(item.monthlyBreakdown.filter((m) => m.source === 'estimated')).toHaveLength(8)
  })

  it('T7：任职次月等于兑现月（2026.12 任职 → 2027-01 起薪，T=2027-01）补 0 月、补发 0 元', () => {
    const brief = parseSalaryBrief([
      ['测试学校（截止：2026.12）'],
      BRIEF_HEADER,
      makeBriefRow({
        no: 1,
        code: 'Z01',
        name: '孙老师',
        appointment: '2026.12',
        post: 2607,
        scale: 1196,
        allowance: 934,
        subsidy: 985
      })
    ])
    const months12 = enumerateMonthsInclusive('2026-01', '2026-12')
    const history12 = makeHistoryRange('2026-01', '2026-12', months12, (ym) => [
      { ym, idCard: 'ID-S', name: '孙老师', amounts: { 岗位工资: 2404, 薪级工资: 1196, 岗位津贴: 882, 生活补贴: 985 } }
    ])

    const res = calculateAnnualAdjustmentBackpay({
      adjustmentYear: 2026,
      cashOutYm: '2027-01',
      enginePreference: 'auto',
      briefRecords: brief.records,
      activePeople: [makeActive('ID-S', '孙老师', { 岗位工资: 2404, 薪级工资: 1196, 岗位津贴: 882, 生活补贴: 985 })],
      historyRange: history12
    })

    const item = res.activeItems[0]
    expect(item.standardDiff['岗位工资']?.delta).toBe(203)
    expect(item.segments.every((s) => s.monthsCount === 0)).toBe(true)
    expect(item.totalBackpay).toBe(0)
  })

  it('T8：见习转正联动（岗位降、薪级升）且 9 月新入职，1-8 月无历史记录自动跳过不补发', () => {
    const brief = parseSalaryBrief([
      ['测试学校（截止：2026.12）'],
      BRIEF_HEADER,
      makeBriefRow({
        no: 1,
        code: 'H01',
        name: '周新师',
        workStart: '2026.09',
        appointment: '2026.09',
        post: 2166,
        scale: 513,
        allowance: 882,
        subsidy: 985
      })
    ])
    const months12 = enumerateMonthsInclusive('2026-01', '2026-12')
    // 1-8 月历史库无周新师记录，9-12 月开始发放见习标准
    const history12 = makeHistoryRange('2026-01', '2026-12', months12, (ym) =>
      ym >= '2026-09'
        ? [{ ym, idCard: 'ID-ZX', name: '周新师', amounts: { 岗位工资: 2398, 薪级工资: 0, 岗位津贴: 578, 生活补贴: 985 } }]
        : [{ ym, idCard: 'ID-OTHER', name: '其他教师', amounts: { 岗位工资: 2404, 薪级工资: 1196, 岗位津贴: 882, 生活补贴: 985 } }]
    )

    const res = calculateAnnualAdjustmentBackpay({
      adjustmentYear: 2026,
      cashOutYm: '2027-01',
      enginePreference: 'auto',
      briefRecords: brief.records,
      activePeople: [makeActive('ID-ZX', '周新师', { 岗位工资: 2398, 薪级工资: 0, 岗位津贴: 578, 生活补贴: 985 })],
      historyRange: history12
    })

    const item = res.activeItems[0]
    expect(item.isProbationConversion).toBe(true)
    // 净月增资 = (-232) + 513 + 304 = +585，仅 9-12 共 4 个月 = 2340
    expect(item.segments.every((s) => s.linkedGroupId === 'probation:ID-ZX')).toBe(true)
    expect(item.segments.every((s) => s.monthsCount === 4)).toBe(true)
    expect(item.totalBackpay).toBe(2340)
  })
})

// ---------------------------------------------------------------------------
// 端到端 SQLite 集成测试：T9（跨学段与个税隔离）& T10（双模式落账、防陈旧、导出与撤销）
// ---------------------------------------------------------------------------

describe('年度调资补发落账与双导出集成（T9 & T10）', () => {
  beforeEach(() => {
    state.root = mkdtempSync(join(tmpdir(), 'gzbz-phase3-'))
    state.mode = 'integrated'
    state.db = new DatabaseSync(':memory:')
    state.db.exec(`
      CREATE TABLE "在职工资" (
        id INTEGER PRIMARY KEY,
        "姓名" TEXT,
        "证件号码" TEXT,
        "工资批次编码" TEXT,
        "工资类别名称" TEXT DEFAULT '事业',
        "业务年度" TEXT DEFAULT '2027',
        "月份" TEXT DEFAULT '01',
        "岗位工资" REAL,
        "薪级工资" REAL,
        "岗位津贴" REAL,
        "生活补贴" REAL,
        "教护津贴" REAL DEFAULT 0,
        "补发工资" REAL DEFAULT 0,
        "补扣工资" REAL DEFAULT 0,
        "公积金" REAL DEFAULT 0,
        "养老保险缴费" REAL DEFAULT 0,
        md_updated_at TEXT,
        sync_uid TEXT
      );
      CREATE TRIGGER "uid_在职工资" AFTER INSERT ON "在职工资" BEGIN
        UPDATE "在职工资" SET sync_uid='test-'||NEW.id WHERE id=NEW.id;
      END;
      CREATE TABLE operation_batches (
        id INTEGER PRIMARY KEY, sync_uid TEXT, kind TEXT, target_type TEXT, target_name TEXT,
        reason TEXT, meta_json TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TRIGGER batch_uid AFTER INSERT ON operation_batches WHEN NEW.sync_uid IS NULL BEGIN
        UPDATE operation_batches SET sync_uid='test-batch-'||NEW.id WHERE id=NEW.id;
      END;
      CREATE TABLE record_change_logs (
        id INTEGER PRIMARY KEY, batch_id INTEGER, table_name TEXT, worksheet_name TEXT,
        record_id INTEGER, action TEXT, before_values TEXT, after_values TEXT
      );
      CREATE TABLE monthly_payroll_runs (
        id INTEGER PRIMARY KEY, year INTEGER, month INTEGER, archived_at TEXT,
        is_outdated INTEGER DEFAULT 0, outdated_at TEXT, outdated_reason TEXT,
        salary_push_status TEXT DEFAULT 'success', insurance_push_status TEXT DEFAULT 'success', voucher_push_status TEXT DEFAULT 'success'
      );
      CREATE TABLE history_salary_periods (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        unit_key TEXT NOT NULL,
        year INTEGER NOT NULL,
        month INTEGER NOT NULL,
        row_count INTEGER NOT NULL DEFAULT 0,
        valid_row_count INTEGER NOT NULL DEFAULT 0,
        raw_complete INTEGER NOT NULL DEFAULT 0,
        salary_categories TEXT NOT NULL DEFAULT '[]',
        field_configs_json TEXT NOT NULL DEFAULT '[]',
        synced_at TEXT NOT NULL DEFAULT '',
        snapshot_source TEXT NOT NULL DEFAULT 'local',
        sealed INTEGER NOT NULL DEFAULT 1
      );
      CREATE TABLE history_salary_records (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        period_id INTEGER NOT NULL,
        salary_type_id TEXT NOT NULL DEFAULT 'local-active',
        salary_category TEXT NOT NULL DEFAULT '事业',
        batch_id TEXT NOT NULL DEFAULT '001',
        batch_name TEXT NOT NULL DEFAULT '基本工资',
        unit_code TEXT NOT NULL DEFAULT 'U001',
        unit_name TEXT NOT NULL DEFAULT '测试学校',
        name TEXT NOT NULL,
        id_card TEXT NOT NULL,
        values_json TEXT NOT NULL,
        raw_json TEXT NOT NULL DEFAULT '{}'
      );
      INSERT INTO monthly_payroll_runs(id, year, month) VALUES(1, 2027, 1);
    `)

    // 写入在职工资（含小数个税补扣工资 43.27、公积金 850、养老 420，验证绝不触碰）
    state.db
      .prepare(
        `INSERT INTO "在职工资" ("姓名","证件号码","工资批次编码","工资类别名称","岗位工资","薪级工资","岗位津贴","生活补贴","教护津贴","补发工资","补扣工资","公积金","养老保险缴费")
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`
      )
      .run('学府甲', '320101199001010011', '001', '事业', 2404, 1100, 882, 985, 10, 0, 43.27, 850, 420)
    state.db
      .prepare(
        `INSERT INTO "在职工资" ("姓名","证件号码","工资批次编码","工资类别名称","岗位工资","薪级工资","岗位津贴","生活补贴","教护津贴","补发工资","补扣工资","公积金","养老保险缴费")
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`
      )
      .run('多发乙', '320101199001010022', '001', '参公', 2600, 1100, 882, 985, 0, 0, 12.5, 900, 450)

    // 写入 2026-01..2026-12 历史工资（含已离校人员「已调出丙」，验证隔离且只读）
    for (let m = 1; m <= 12; m += 1) {
      const pRes = state.db
        .prepare(
          `INSERT INTO history_salary_periods (unit_key, year, month, row_count, valid_row_count, sealed) VALUES (?,?,?,?,?,1)`
        )
        .run('U001|测试学校', 2026, m, 3, 3)
      const periodId = Number(pRes.lastInsertRowid)
      const insRec = state.db.prepare(
        `INSERT INTO history_salary_records (period_id, salary_type_id, salary_category, batch_id, name, id_card, values_json)
         VALUES (?, 'local-active', '事业', '001', ?, ?, ?)`
      )
      insRec.run(
        periodId,
        '学府甲',
        '320101199001010011',
        JSON.stringify({ 岗位工资: 2404, 薪级工资: 1100, 岗位津贴: 882, 生活补贴: 985, 教护津贴: 10 })
      )
      insRec.run(
        periodId,
        '多发乙',
        '320101199001010022',
        JSON.stringify({ 岗位工资: 2600, 薪级工资: 1100, 岗位津贴: 882, 生活补贴: 985, 教护津贴: 0 })
      )
      if (m <= 6) {
        insRec.run(
          periodId,
          '已调出丙',
          '320101198801010033',
          JSON.stringify({ 岗位工资: 2404, 薪级工资: 1100, 岗位津贴: 882, 生活补贴: 985, 教护津贴: 0 })
        )
      }
    }
  })

  afterEach(() => {
    state.db?.close()
    rmSync(state.root, { recursive: true, force: true })
  })

  function writeExcel(aoa: unknown[][], name: string): string {
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), 'Sheet1')
    const fp = join(state.root, name)
    XLSX.writeFile(wb, fp, { bookType: 'xls' })
    return fp
  }

  it('T9 & T10：小学跨学段兼容、防陈旧、非在职隔离、单事务落账/撤销与 20 列公式/财政 6.3 导出', async () => {
    const briefPath = writeExcel(
      [
        ['学府路小学（截止：2026.12）'],
        BRIEF_HEADER,
        makeBriefRow({
          no: 1,
          code: 'XF01',
          name: '学府甲',
          post: 2404,
          scale: 1200,
          allowance: 882,
          subsidy: 985,
          raiseTen: 360.4,
          teaching: 15
        }),
        makeBriefRow({
          no: 2,
          code: 'XF02',
          name: '多发乙',
          post: 2500, // 降 100（负数补扣）
          scale: 1100,
          allowance: 882,
          subsidy: 985
        }),
        makeBriefRow({
          no: 3,
          code: 'XF03',
          name: '已调出丙',
          post: 2404,
          scale: 1200,
          allowance: 882,
          subsidy: 985
        })
      ],
      '学府简表.xls'
    )

    const preview = await previewSalaryBriefWithBackpay({
      filePath: briefPath,
      adjustmentYear: 2026,
      cashOutYm: '2027-01',
      enginePreference: 'auto'
    })

    // 1. 非在职隔离校验：已调出丙归入 isolatedItems，禁止进入 activeItems
    expect(preview.calculation.activeItems.map((i) => i.name)).toEqual(['学府甲', '多发乙'])
    expect(preview.calculation.isolatedItems.some((i) => i.name === '已调出丙' && i.status === 'departed_or_inactive')).toBe(true)

    const jia = preview.calculation.activeItems.find((i) => i.name === '学府甲')!
    const yi = preview.calculation.activeItems.find((i) => i.name === '多发乙')!
    // 学府甲：薪级 +100*12 + 教护津贴 +5*12 = 1260
    expect(jia.totalBackpay).toBe(1260)
    // 多发乙：岗位 -100*12 = -1200
    expect(yi.totalBackpay).toBe(-1200)

    // 2. 防陈旧落账校验：错 hash 必须拦截
    await expect(
      applySalaryBriefWithBackpay({
        filePath: briefPath,
        adjustmentYear: 2026,
        cashOutYm: '2027-01',
        snapshotHash: 'stale-hash-000',
        applyStandards: true,
        applyBasicBackpay: true,
        basicBackpayMode: 'overwrite',
        selectedPersonKeys: [jia.personKey, yi.personKey]
      })
    ).rejects.toThrow('重新预览')

    // 3. 单事务原子落账（同时写标准 + 补发工资，传入已调出丙 key 也会被严格忽略）
    const applied = await applySalaryBriefWithBackpay({
      filePath: briefPath,
      adjustmentYear: 2026,
      cashOutYm: '2027-01',
      snapshotHash: preview.snapshotHash,
      applyStandards: true,
      applyBasicBackpay: true,
      basicBackpayMode: 'overwrite',
      selectedPersonKeys: [jia.personKey, yi.personKey, 'brief-unmatched:XF03']
    })
    expect(applied.updatedRows).toBe(2)

    const rowJiaAfter = state.db!
      .prepare(`SELECT * FROM "在职工资" WHERE "证件号码" = ?`)
      .get('320101199001010011') as Record<string, number>
    expect(rowJiaAfter['薪级工资']).toBe(1200)
    expect(rowJiaAfter['教护津贴']).toBe(15)
    expect(rowJiaAfter['补发工资']).toBe(1260)
    // 个税(补扣工资)、公积金、养老保险零改动！
    expect(rowJiaAfter['补扣工资']).toBe(43.27)
    expect(rowJiaAfter['公积金']).toBe(850)
    expect(rowJiaAfter['养老保险缴费']).toBe(420)

    const rowYiAfter = state.db!
      .prepare(`SELECT * FROM "在职工资" WHERE "证件号码" = ?`)
      .get('320101199001010022') as Record<string, number>
    expect(rowYiAfter['岗位工资']).toBe(2500)
    expect(rowYiAfter['补发工资']).toBe(-1200)
    expect(rowYiAfter['补扣工资']).toBe(12.5)

    // 4. 一键撤销：四项标准 + 教护津贴 + 补发工资 100% 原子还原
    const reverted = await revertLastSalaryBrief()
    expect(reverted.restoredRows).toBe(2)
    const rowJiaReverted = state.db!
      .prepare(`SELECT * FROM "在职工资" WHERE "证件号码" = ?`)
      .get('320101199001010011') as Record<string, number>
    expect(rowJiaReverted['薪级工资']).toBe(1100)
    expect(rowJiaReverted['教护津贴']).toBe(10)
    expect(rowJiaReverted['补发工资']).toBe(0)
    expect(rowJiaReverted['补扣工资']).toBe(43.27)

    // 5. 导出 20 列纯公式版明细表 + 财政导入版补发工资.xls（按方案 6.3）
    state.mode = 'salary-workbook'
    const detailExport = await exportSalaryAdjustmentChangeDetail({
      filePath: briefPath,
      adjustmentYear: 2026,
      cashOutYm: '2027-01'
    })
    const detailWb = XLSX.readFile(detailExport.filePath, { cellFormula: true })
    expect(detailWb.SheetNames).toEqual(['1月在编工资变动明细(2人)', '未进1月统发调资补充(1人)'])
    const activeSheet = detailWb.Sheets['1月在编工资变动明细(2人)']
    expect(activeSheet['C4'].t).toBe('s')
    expect(activeSheet['C4'].v).toBe('320101199001010011')
    expect(activeSheet['G4'].f).toBe('F4-E4')
    expect(activeSheet['K4'].f).toBe('J4-I4')
    expect(activeSheet['O4'].f).toBe('N4-M4')
    expect(activeSheet['Q4'].f).toBe('G4+K4+O4')
    expect(activeSheet['S4'].f).toBe('Q4+R4')
    expect(activeSheet['B6'].f).toBe('COUNTA(B4:B5)')
    expect(activeSheet['S6'].f).toBe('SUM(S4:S5)')

    const fiscalExport = await exportFiscalBackpayWorkbook({
      filePath: briefPath,
      adjustmentYear: 2026,
      cashOutYm: '2027-01',
      selectedPersonKeys: [jia.personKey, yi.personKey]
    })
    const fiscalWb = XLSX.readFile(fiscalExport.filePath)
    expect(fiscalWb.SheetNames).toEqual(['补发工资', '工资类别'])
    const fiscalRows = XLSX.utils.sheet_to_json<Array<string | number>>(fiscalWb.Sheets['补发工资'], {
      header: 1,
      defval: ''
    })
    // 学府甲正数 +1260 → 岗位工资列(index 5)，工资类别='事业'；末端 17/18 列为空
    expect(fiscalRows[1][0]).toBe('320101199001010011')
    expect(fiscalRows[1][3]).toBe('事业')
    expect(fiscalRows[1][FISCAL_COL_POST_SALARY]).toBe(1260)
    expect(fiscalRows[1][FISCAL_COL_SCALE_SALARY]).toBe('')
    expect(fiscalRows[1][17]).toBe('')
    expect(fiscalRows[1][18]).toBe('')
    // 多发乙负数 -1200 → 薪级工资列(index 6，按方案 6.3)，工资类别='参公'；末端 17/18 列为空
    expect(fiscalRows[2][0]).toBe('320101199001010022')
    expect(fiscalRows[2][3]).toBe('参公')
    expect(fiscalRows[2][FISCAL_COL_POST_SALARY]).toBe('')
    expect(fiscalRows[2][FISCAL_COL_SCALE_SALARY]).toBe(-1200)
    expect(fiscalRows[2][17]).toBe('')
    expect(fiscalRows[2][18]).toBe('')

    // 6. 确认历史工资库 12 个月快照记录数零增删改（严格只读）
    const histCount = state.db!.prepare('SELECT COUNT(*) AS c FROM history_salary_records').get() as { c: number }
    expect(histCount.c).toBe(30) // 12*2 + 6*1 = 30
  })

  it('T11：在职表已更新后复算不生成反向负分段、Sheet2 按去前缀编号/姓名去重、高中不误补教护津贴、按简表行序排列', () => {
    const brief = parseSalaryBrief([
      ['测试高中（截止：2026.12）'],
      BRIEF_HEADER,
      // 故意让叶志中排在包叶前面（验证按简表顺序而非拼音排序）
      makeBriefRow({ no: 1, code: '6182010001', name: '叶志中', post: 2404, scale: 1286, allowance: 882, subsidy: 985 }),
      makeBriefRow({ no: 2, code: '6182010002', name: '包叶', post: 2145, scale: 1196, allowance: 814, subsidy: 985 }),
      // 离校人员高传玲：简表是带前缀长码 6182010085，花名册是短码 0085
      makeBriefRow({ no: 3, code: '6182010085', name: '高传玲', appointment: '2023.09', post: 2145, scale: 1028, allowance: 814, subsidy: 985 })
    ])

    const roster = parseSalaryRoster(
      makeAnnualPromotionRosterAoa([
        {
          seq: 1,
          code: '0001',
          name: '叶志中',
          workStart: '2008.09',
          before: [2404, 1196, 0, 882, 985],
          after: [2404, 1286, 7, 882, 985], // 花名册误带教护津贴 +7，但高中在职表和历史库均无教护津贴
          effectiveYm: '2026.01'
        },
        {
          seq: 2,
          code: '0002',
          name: '包叶',
          workStart: '2017.09',
          before: [2145, 1106, 0, 814, 985],
          after: [2145, 1196, 0, 814, 985],
          effectiveYm: '2026.01'
        },
        {
          seq: 3,
          code: '0085',
          name: '高传玲',
          workStart: '2018.09',
          before: [2145, 963, 0, 814, 985],
          after: [2145, 1028, 0, 814, 985],
          effectiveYm: '2026.01'
        }
      ]),
      '年度晋级.xlsx'
    )

    // 模拟 12 月发完后：当期在职表已经是新标准（叶志中 scale=1286, 包叶 scale=1196）
    const activePeople: BackpayActivePerson[] = [
      {
        idCard: '321322198406034013',
        name: '叶志中',
        deptOrder: 20, // 故意给更大的 deptOrder，确认优先按简表行序排第一
        salaryType: '事业',
        basicBackpay: 0,
        rowId: 1,
        amounts: { 岗位工资: 2404, 薪级工资: 1286, 岗位津贴: 882, 生活补贴: 985, 教护津贴: 0 }
      },
      {
        idCard: '321322199510020628',
        name: '包叶',
        deptOrder: 1,
        salaryType: '事业',
        basicBackpay: 0,
        rowId: 2,
        amounts: { 岗位工资: 2145, 薪级工资: 1196, 岗位津贴: 814, 生活补贴: 985, 教护津贴: 0 }
      }
    ]

    // 1-11 月历史是旧标准，12 月历史已是新标准；选 2027-01 兑现 → 应精准补 11 个月
    const months2026 = enumerateMonthsInclusive('2026-01', '2026-12')
    const recordsByMonth: Record<string, HistoryPersonMonthRecord[]> = {}
    for (const ym of months2026) {
      const isDec = ym === '2026-12'
      recordsByMonth[ym] = [
        {
          idCard: '321322198406034013',
          name: '叶志中',
          amounts: { 岗位工资: 2404, 薪级工资: isDec ? 1286 : 1196, 岗位津贴: 882, 生活补贴: 985, 教护津贴: 0 }
        },
        {
          idCard: '321322199510020628',
          name: '包叶',
          amounts: { 岗位工资: 2145, 薪级工资: isDec ? 1196 : 1106, 岗位津贴: 814, 生活补贴: 985, 教护津贴: 0 }
        }
      ]
      if (ym <= '2026-10') {
        recordsByMonth[ym].push({
          idCard: '321322199901010085',
          name: '高传玲',
          amounts: { 岗位工资: 2145, 薪级工资: 963, 岗位津贴: 814, 生活补贴: 985, 教护津贴: 0 }
        })
      }
    }

    const res = calculateAnnualAdjustmentBackpay({
      adjustmentYear: 2026,
      cashOutYm: '2027-01',
      defaultPromotionEffectiveYm: '2026-01',
      enginePreference: 'auto',
      briefRecords: brief.records,
      briefHasTeachingAllowanceColumn: true,
      activePeople,
      assignments: {},
      rosters: [roster],
      historyRange: {
        startYm: '2026-01',
        endYm: '2026-12',
        availableMonths: months2026,
        missingMonths: [],
        recordsByMonth
      },
      overrides: []
    })

    // 1. 按简表顺序排列：叶志中在第 1 位，包叶在第 2 位
    expect(res.activeItems.map((i) => i.name)).toEqual(['叶志中', '包叶'])

    // 2. 在职表已更新为新标准，但不会产生反向负分段；12 月历史已是新标准，精确补 11 个月（90*11=990），且高中不补教护津贴 +7
    const ye = res.activeItems[0]
    expect(ye.rosterVerified).toBe(true)
    expect(ye.segments.some((s) => s.field === '教护津贴')).toBe(false)
    expect(ye.totalBackpay).toBe(990)
    expect(ye.beforeAmounts?.['岗位工资']).toBe(2404)
    expect(ye.afterAmounts?.['岗位工资']).toBe(2404)

    // 3. Sheet 2 离校人员高传玲去重：只出现 1 次，且合并了简表中的任职时间 2023-09
    expect(res.isolatedItems).toHaveLength(1)
    expect(res.isolatedItems[0].name).toBe('高传玲')
    expect(res.isolatedItems[0].appointmentYm).toBe('2023-09')
    expect(res.isolatedItems[0].totalBackpay).toBe(650) // 65 * 10个月
  })

  it('T12：起薪月晚于兑现月不计入当月增减额、胡峰结构异常自动移入Sheet2、32列统计表公式正确', async () => {
    const brief = parseSalaryBrief([
      ['测试高中（截止：2026.12）'],
      BRIEF_HEADER,
      // 许堂娥：2026.12 任职（2027-01 起薪），兑现月 2026-12 时岗位/津贴尚未生效，仅薪级普调生效
      makeBriefRow({ no: 1, code: '0041', name: '许堂娥', appointment: '2026.12', post: 2651, scale: 1106, allowance: 934, subsidy: 985 }),
      // 胡峰：历史岗位工资混入了总额，反算月数出现负数/异常小数
      makeBriefRow({ no: 2, code: '0239', name: '胡峰', appointment: '2025.12', post: 2651, scale: 2071, allowance: 1076, subsidy: 985 })
    ])

    const scaleRoster = parseSalaryRoster(
      makeAnnualPromotionRosterAoa([
        {
          seq: 1,
          code: '0041',
          name: '许堂娥',
          workStart: '2015.09',
          before: [2404, 1028, 0, 882, 985],
          after: [2404, 1106, 0, 882, 985],
          effectiveYm: '2026.01'
        }
      ]),
      '年度晋级.xlsx'
    )
    const titleRoster = parseSalaryRoster(
      [
        ['事业单位专业技术人员职称等级变动花名册'],
        ['', '', '', '', '', '', '', '', '变动前工资', '', '', '', '', '', '', '变动后工资', '', '', '', '', '', '', '', '', '', ''],
        ['序号', '人员编号', '姓名', '性别', '工作时间', '工作年限', '应计学龄', '最高学历', '小计', '岗位', '岗位工资', '薪级', '薪级工资', '义教津贴', '义教补贴', '小计', '岗位', '岗位工资', '薪级', '薪级工资', '义教津贴', '义教补贴', '月增资额', '起薪年月', '月数', '金额'],
        [1, '0041', '许堂娥', '女', '2015.09', '11年', '4年', '本科', 5377, '专技十级', 2404, '15级', 1106, 882, 985, 5676, '专技九级', 2651, '15级', 1106, 934, 985, 299, '2027.01', 0, 0]
      ],
      '职称变动.xlsx'
    )

    const activePeople: BackpayActivePerson[] = [
      {
        idCard: '321322199108291825',
        name: '许堂娥',
        deptOrder: 1,
        salaryType: '事业',
        basicBackpay: 0,
        rowId: 1,
        amounts: { 岗位工资: 2404, 薪级工资: 1028, 岗位津贴: 882, 生活补贴: 985, 教护津贴: 0 }
      },
      {
        idCard: '321322198412285118',
        name: '胡峰',
        deptOrder: 2,
        salaryType: '事业',
        basicBackpay: 0,
        rowId: 2,
        amounts: { 岗位工资: 6931, 薪级工资: 0, 岗位津贴: 0, 生活补贴: 0, 教护津贴: 0 }
      }
    ]

    const months2026 = enumerateMonthsInclusive('2026-01', '2026-11')
    const recordsByMonth: Record<string, HistoryPersonMonthRecord[]> = {}
    for (const ym of months2026) {
      recordsByMonth[ym] = [
        {
          idCard: '321322199108291825',
          name: '许堂娥',
          amounts: { 岗位工资: 2404, 薪级工资: 1028, 岗位津贴: 882, 生活补贴: 985, 教护津贴: 0 }
        },
        {
          idCard: '321322198412285118',
          name: '胡峰',
          amounts: { 岗位工资: 5123.45, 薪级工资: 0, 岗位津贴: 0, 生活补贴: 0, 教护津贴: 0 }
        }
      ]
    }

    const res = calculateAnnualAdjustmentBackpay({
      adjustmentYear: 2026,
      cashOutYm: '2026-12',
      defaultPromotionEffectiveYm: '2026-01',
      enginePreference: 'auto',
      briefRecords: brief.records,
      briefHasTeachingAllowanceColumn: false,
      activePeople,
      assignments: {},
      rosters: [scaleRoster, titleRoster],
      historyRange: {
        startYm: '2026-01',
        endYm: '2026-11',
        availableMonths: months2026,
        missingMonths: [],
        recordsByMonth
      },
      overrides: []
    })

    // 胡峰因结构异常自动移出 Sheet 1，进入 Sheet 2 隔离且清空异常月数/金额
    expect(res.activeItems.map((i) => i.name)).toEqual(['许堂娥'])
    expect(res.isolatedItems.map((i) => i.name)).toEqual(['胡峰'])
    expect(res.isolatedItems[0].segments).toEqual([])
    expect(res.isolatedItems[0].totalBackpay).toBe(0)

    const previewObj = {
      filePath: 'brief.xls',
      fileName: 'brief.xls',
      title: brief.title,
      cutoff: brief.cutoff,
      mode: 'integrated' as const,
      period: { year: 2026, month: 12 },
      briefCount: 2,
      matchedCount: 2,
      matchedByName: 2,
      snapshotHash: 'test',
      rosters: [scaleRoster, titleRoster],
      calculation: res,
      warnings: []
    }
    const detailWb = buildChangeDetailWorkbook(previewObj)
    const sheet2 = detailWb.Sheets[detailWb.SheetNames[1]]
    expect(sheet2['B3']?.v).toBe('胡峰')
    expect(sheet2['E3']?.v).toBe(0)
    expect(sheet2['H3']?.v).toBe(0)
    expect(sheet2['J3']?.v).toBe(0)
    expect(String(sheet2['K3']?.v)).toBe('单走直接支付/单独核定（工资结构异常，不进统发表）')

    // 许堂娥：2027-01 起薪的职称段在 2026-12 尚未生效，岗位/津贴保持原值，仅薪级 +78 生效
    const xu = res.activeItems[0]
    expect(xu.beforeAmounts?.['岗位工资']).toBe(2404)
    expect(xu.afterAmounts?.['岗位工资']).toBe(2404)
    expect(xu.beforeAmounts?.['岗位津贴']).toBe(882)
    expect(xu.afterAmounts?.['岗位津贴']).toBe(882)
    expect(xu.beforeAmounts?.['薪级工资']).toBe(1028)
    expect(xu.afterAmounts?.['薪级工资']).toBe(1106)
    expect(xu.totalBackpay).toBe(858) // 78 * 11

    // 校验 32 列统计表公式
    const statsWb = await buildAnnualPromotionStatsWorkbook(previewObj, '沭阳塘沟高级中学')
    const ws = statsWb.getWorksheet('Sheet1')!
    expect(ws.getCell('B10').value).toBe('许堂娥')
    expect((ws.getCell('J10').value as { formula?: string; result?: number }).formula).toBe('(F10+G10+H10-C10-D10-E10)*I10')
    expect((ws.getCell('J10').value as { formula?: string; result?: number }).result).toBe(858)
    expect((ws.getCell('AF10').value as { formula?: string; result?: number }).formula).toBe('J10+N10+R10+Z10')
    expect((ws.getCell('AF9').value as { formula?: string }).formula).toBe('SUM(AF10:AF10)')
  })

  it('T13：周东舰双重津贴按起薪月识别薪级带动（32列+20列一致）且002主表清零补发并重算应发/实发', async () => {
    const zhouItem = {
      personKey: 'ID-ZHOU',
      idCard: '321322198701221823',
      personCode: '0008',
      name: '周东舰',
      rank: '专技九级',
      salaryType: '事业',
      deptOrder: 8,
      briefRowNumber: 8,
      workStartYm: '2011-12',
      appointmentYm: '2026-02',
      remark: '',
      status: 'active' as const,
      calcMode: 'history_exact' as const,
      rosterVerified: true,
      manualAdjusted: false,
      isProbationConversion: false,
      hasDualAllowanceWarning: false,
      warnings: [],
      missingHistoryMonths: [],
      standardDiff: {
        岗位工资: { before: 2404, after: 2651, delta: 247 },
        薪级工资: { before: 1667, after: 1764, delta: 97 },
        岗位津贴: { before: 882, after: 1024, delta: 142 }
      },
      beforeAmounts: { 岗位工资: 2404, 薪级工资: 1667, 岗位津贴: 882, 生活补贴: 985, 教护津贴: 0 },
      afterAmounts: { 岗位工资: 2651, 薪级工资: 1764, 岗位津贴: 1024, 生活补贴: 985, 教护津贴: 0 },
      currentBasicBackpay: 0,
      segments: [
        {
          segmentId: 's1',
          field: '薪级工资' as const,
          source: 'roster' as const,
          rosterType: 'annual_promotion' as const,
          effectiveYm: '2026-01',
          beforeAmount: 1667,
          afterAmount: 1764,
          monthlyDelta: 97,
          monthsCount: 11,
          backpayAmount: 1067,
          isEstimated: false,
          missingHistoryMonths: []
        },
        {
          segmentId: 'a1',
          field: '岗位津贴' as const,
          source: 'roster' as const,
          // 刻意模拟 OCR 批次归类为 title_change，验证仍按 2026-01 匹配薪级起薪月识别为「薪级带动」
          rosterType: 'title_change' as const,
          effectiveYm: '2026-01',
          beforeAmount: 882,
          afterAmount: 972,
          monthlyDelta: 90,
          monthsCount: 11,
          backpayAmount: 990,
          isEstimated: false,
          missingHistoryMonths: []
        },
        {
          segmentId: 'p1',
          field: '岗位工资' as const,
          source: 'roster' as const,
          rosterType: 'title_change' as const,
          effectiveYm: '2026-03',
          beforeAmount: 2404,
          afterAmount: 2651,
          monthlyDelta: 247,
          monthsCount: 9,
          backpayAmount: 2223,
          isEstimated: false,
          missingHistoryMonths: []
        },
        {
          segmentId: 'a2',
          field: '岗位津贴' as const,
          source: 'roster' as const,
          rosterType: 'title_change' as const,
          effectiveYm: '2026-03',
          beforeAmount: 972,
          afterAmount: 1024,
          monthlyDelta: 52,
          monthsCount: 9,
          backpayAmount: 468,
          isEstimated: false,
          missingHistoryMonths: []
        }
      ],
      totalBackpay: 4748,
      monthlyBreakdown: [],
      selectedForApply: true,
      rowId: 8
    }

    const preview = {
      filePath: 'brief.xls',
      fileName: 'brief.xls',
      title: '工资简表',
      cutoff: '2026.12',
      mode: 'integrated' as const,
      period: { year: 2026, month: 12 },
      briefCount: 1,
      matchedCount: 1,
      matchedByName: 1,
      snapshotHash: 'test',
      rosters: [],
      calculation: {
        adjustmentYear: 2026,
        cashOutYm: '2026-12',
        defaultPromotionEffectiveYm: '2026-01',
        enginePreference: 'auto' as const,
        effectiveCalcMode: 'history_exact' as const,
        windowReadiness: { startYm: '2026-01', endYm: '2026-11', availableMonths: [], missingMonths: [] },
        activeItems: [zhouItem],
        isolatedItems: [],
        summary: {
          activeCount: 1,
          selectedCount: 1,
          isolatedCount: 0,
          warningCount: 0,
          estimatedCount: 0,
          probationCount: 0,
          dualAllowanceCount: 0,
          monthlyDeltaTotal: 486,
          monthlyDeltaByField: { 岗位工资: 247, 薪级工资: 97, 岗位津贴: 142, 生活补贴: 0, 教护津贴: 0 },
          positiveBackpayTotal: 4748,
          negativeBackpayTotal: 0,
          netBackpayTotal: 4748
        }
      },
      warnings: []
    }

    // 1. 20 列明细表备注应为「薪级带动+90元×12个月」
    const detailWb = buildChangeDetailWorkbook(preview)
    const sheet1 = detailWb.Sheets[detailWb.SheetNames[0]]
    expect(String(sheet1['T4']?.v)).toContain('薪级带动+90元×12个月(2026-01起)、职称带动+52元×10个月(2026-03起)')

    // 2. 32 列统计表 H10=972, U10=972, J10=2057, Z10=2691, AF10=4748
    const statsWb = await buildAnnualPromotionStatsWorkbook(preview, '沭阳塘沟高级中学')
    const ws = statsWb.getWorksheet('Sheet1')!
    expect(ws.getCell('H10').value).toBe(972)
    expect(ws.getCell('U10').value).toBe(972)
    expect((ws.getCell('J10').value as { result?: number }).result).toBe(2057)
    expect((ws.getCell('Z10').value as { result?: number }).result).toBe(2691)
    expect((ws.getCell('AF10').value as { result?: number }).result).toBe(4748)

    // 3. 一体化 002 主表：AA(补发工资)=0，应发工资严格按应发项求和，实发合计=应发-代扣
    const headers = [
      '业务年度', '月份', '部门内序号', '姓名',
      '岗位工资', '薪级工资', '岗位津贴', '生活补贴', '教（工）龄补贴', '交通费', '住房补贴', '补发工资',
      '公积金', '养老保险缴费', '职业年金缴费', '医疗保险', '失业保险',
      '代扣工资', '实发合计', '应发工资'
    ]
    const colNameByHeader = new Map(headers.map((h) => [h, h]))
    const rawRow: Record<string, unknown> = {
      姓名: '叶志中',
      岗位工资: 2404,
      薪级工资: 1196,
      岗位津贴: 882,
      生活补贴: 985,
      '教（工）龄补贴': 5,
      交通费: 300,
      住房补贴: 1742,
      补发工资: 990,
      公积金: 1034,
      养老保险缴费: 525.84,
      职业年金缴费: 262.92,
      医疗保险: 136.46,
      失业保险: 32.87,
      代扣工资: 1992.09,
      实发合计: 6691.91,
      应发工资: 8684
    }
    const yeAdj = {
      ...zhouItem,
      name: '叶志中',
      afterAmounts: { 岗位工资: 2404, 薪级工资: 1286, 岗位津贴: 882, 生活补贴: 985, 教护津贴: 0 },
      totalBackpay: 990
    }
    const row = buildAdjustedIntegratedSalaryRow({
      headers,
      colNameByHeader,
      rawRow,
      targetYear: 2026,
      targetMonth: 12,
      deptOrder: 1,
      adj: yeAdj
    })
    expect(row[headers.indexOf('薪级工资')]).toBe(1286)
    expect(row[headers.indexOf('补发工资')]).toBe(0)
    expect(row[headers.indexOf('应发工资')]).toBe(7604)
    expect(row[headers.indexOf('代扣工资')]).toBe(1992.09)
    expect(row[headers.indexOf('实发合计')]).toBe(5611.91)
  })
})
