import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename } from 'node:path'
import ExcelJS from 'exceljs'
import * as XLSX from 'xlsx'
import { developmentCheckedPath } from '../config/developmentIsolation'
import { getDataOutputPath, getUniqueDataOutputPath } from '../config/paths'
import { all, get, getDatabase, run, type DatabaseConnection } from '../db/connection'
import { ensurePayrollAnnualReportSchema } from '../db/payrollAnnualReportSchema'
import { readExternalWorkbook } from './readExternalWorkbook'
import { listHistorySalaryPeriods, listHistorySalaryRecords } from './historySalary'
import { resolveHistorySalaryBatchCode } from '../../shared/historySalary'
import { readUnitSettings } from './unitSettings'
import { parseSalaryBrief } from '../../shared/salaryBrief'
import {
  ANNUAL_REPORT_COLUMNS,
  ANNUAL_REPORT_NUMERIC_COLUMNS,
  buildPayrollAnnualReportRows,
  normalizeIdCard,
  normalizePersonName,
  normalizeYearMonth6,
  parsePreviousAnnualReportSheets,
  sanitizeAnnualReportRows,
  toMoney,
  toOptionalNonNegInt,
  type AnnualReportBasePerson,
  type AnnualReportBriefPerson,
  type AnnualReportRow,
  type AnnualReportTownshipInfo,
  type ParsedPreviousAnnualReport
} from '../../shared/payrollAnnualReport'
import type {
  PayrollAnnualReportBasePeriodOption,
  PayrollAnnualReportBaseSource,
  PayrollAnnualReportDetail,
  PayrollAnnualReportExportInput,
  PayrollAnnualReportExportResult,
  PayrollAnnualReportGenerateInput,
  PayrollAnnualReportGenerateResult,
  PayrollAnnualReportSaveRowsInput,
  PayrollAnnualReportYearSummary
} from '../../shared/types'

type StoredAnnualReportRow = {
  id: number
  year: number
  base_period: string
  base_source: string
  total_performance: number
  total_head_teacher: number
  total_overtime: number
  default_compulsory_edu: string
  default_raise_ten: string
  default_rural_allowance: number
  reference_file_name: string
  rows_json: string
  updated_by_name: string
  updated_at: string
}

const EXCLUDED_CATEGORY_RE = /(退休|离休|遗属|遗补|其他)/

function parseYearMonth(period: string): { year: number; month: number } {
  const match = /^(\d{4})-(\d{2})$/.exec(String(period ?? '').trim())
  if (!match) throw new Error('请选择有效的基准月份（格式 YYYY-MM）')
  const year = Number(match[1])
  const month = Number(match[2])
  if (!Number.isInteger(year) || year < 2000 || year > 2100 || month < 1 || month > 12) {
    throw new Error(`基准月份无效：${period}`)
  }
  return { year, month }
}

function normalizeYear(year: unknown): number {
  const n = Number(year)
  if (!Number.isInteger(n) || n < 2000 || n > 2100) {
    throw new Error(`年度无效：${String(year ?? '')}`)
  }
  return n
}

function toDetail(row: StoredAnnualReportRow): PayrollAnnualReportDetail {
  let rows: AnnualReportRow[] = []
  try {
    const parsed = JSON.parse(row.rows_json)
    if (Array.isArray(parsed)) rows = sanitizeAnnualReportRows(parsed as Array<Record<string, unknown>>)
  } catch {
    rows = []
  }
  return {
    year: row.year,
    basePeriod: row.base_period,
    baseSource: row.base_source === 'active' ? 'active' : 'history',
    totalPerformance: toMoney(row.total_performance),
    totalHeadTeacher: toMoney(row.total_head_teacher),
    totalOvertime: toMoney(row.total_overtime),
    defaultCompulsoryEdu: row.default_compulsory_edu === '否' ? '否' : '是',
    defaultRaiseTen: row.default_raise_ten === '是' ? '是' : '否',
    defaultRuralAllowance: toMoney(row.default_rural_allowance),
    referenceFileName: row.reference_file_name || '',
    rows,
    updatedByName: row.updated_by_name || '',
    updatedAt: row.updated_at
  }
}

export async function listPayrollAnnualReportYears(): Promise<PayrollAnnualReportYearSummary[]> {
  const database = await getDatabase()
  await ensurePayrollAnnualReportSchema(database)
  const rows = await all<StoredAnnualReportRow>(
    database,
    `SELECT id, year, base_period, base_source, rows_json, updated_at
     FROM payroll_annual_reports
     ORDER BY year DESC`
  )
  return rows.map((row) => {
    let count = 0
    try {
      const parsed = JSON.parse(row.rows_json)
      if (Array.isArray(parsed)) count = parsed.length
    } catch {
      count = 0
    }
    return {
      year: row.year,
      basePeriod: row.base_period,
      baseSource: row.base_source === 'active' ? 'active' : 'history',
      rowCount: count,
      updatedAt: row.updated_at
    }
  })
}

export async function listPayrollAnnualReportBasePeriods(): Promise<PayrollAnnualReportBasePeriodOption[]> {
  const options: PayrollAnnualReportBasePeriodOption[] = []

  // 1) 当前在职工资表（只读统计，支持无需先月结即可试算/生成）
  const database = await getDatabase()
  const activePeriod = await readCurrentActivePeriodSummary(database)
  if (activePeriod) {
    options.push(activePeriod)
  }

  // 2) 本地历史工资期间（已归档/同步月份）
  const historyPeriods = await listHistorySalaryPeriods()
  for (const period of historyPeriods) {
    const ym = `${period.year}-${String(period.month).padStart(2, '0')}`
    options.push({
      period: ym,
      year: period.year,
      month: period.month,
      source: 'history',
      label: `${period.year}年${String(period.month).padStart(2, '0')}月（历史工资表，${period.validRowCount || period.rowCount} 条）`,
      rowCount: period.validRowCount || period.rowCount
    })
  }

  return options
}

export async function getPayrollAnnualReport(year: number): Promise<PayrollAnnualReportDetail | null> {
  const validYear = normalizeYear(year)
  const database = await getDatabase()
  await ensurePayrollAnnualReportSchema(database)
  const row = await get<StoredAnnualReportRow>(
    database,
    `SELECT * FROM payroll_annual_reports WHERE year = ?`,
    [validYear]
  )
  return row ? toDetail(row) : null
}

export async function generatePayrollAnnualReport(
  input: PayrollAnnualReportGenerateInput
): Promise<PayrollAnnualReportGenerateResult> {
  const year = normalizeYear(input.year)
  const { year: baseYear, month: baseMonth } = parseYearMonth(input.basePeriod)
  const basePeriod = `${baseYear}-${String(baseMonth).padStart(2, '0')}`
  const baseSource: PayrollAnnualReportBaseSource = input.baseSource === 'active' ? 'active' : 'history'

  const database = await getDatabase()
  await ensurePayrollAnnualReportSchema(database)

  const basePeople =
    baseSource === 'active'
      ? await loadBasePeopleFromActiveTable(database)
      : await loadBasePeopleFromHistory(baseYear, baseMonth)

  if (!basePeople.length) {
    throw new Error(
      baseSource === 'active'
        ? '当前“在职工资”表中没有符合条件的在职人员数据'
        : `历史工资表 ${basePeriod} 中没有符合条件的在职人员数据，请先同步或选择其他基准月份`
    )
  }

  const townshipRecords = await loadTownshipAllowanceRecords(database)
  const previousReport = input.previousReportPath
    ? await readPreviousAnnualReportFile(input.previousReportPath)
    : undefined
  const briefRecords = input.briefPath
    ? await readBriefFileForAnnualReport(input.briefPath)
    : undefined

  const defaultCompulsoryEdu: '是' | '否' = input.defaultCompulsoryEdu === '否' ? '否' : '是'
  const defaultRaiseTen: '是' | '否' = input.defaultRaiseTen === '是' ? '是' : '否'
  const defaultRuralAllowance = Math.max(0, toMoney(input.defaultRuralAllowance))
  const totalPerformance = Math.max(0, toMoney(input.totalPerformance))
  const totalHeadTeacher = Math.max(0, toMoney(input.totalHeadTeacher))
  const totalOvertime = Math.max(0, toMoney(input.totalOvertime))

  const built = buildPayrollAnnualReportRows({
    year,
    basePeople,
    totalPerformance,
    totalHeadTeacher,
    totalOvertime,
    defaultCompulsoryEdu,
    defaultRaiseTen,
    defaultRuralAllowance,
    previousReport,
    townshipRecords,
    briefRecords
  })

  const referenceFileName = input.previousReportPath ? basename(input.previousReportPath) : ''
  const now = new Date().toISOString()

  await run(
    database,
    `INSERT INTO payroll_annual_reports (
       year, base_period, base_source,
       total_performance, total_head_teacher, total_overtime,
       default_compulsory_edu, default_raise_ten, default_rural_allowance,
       reference_file_name, rows_json, updated_by_name, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(year) DO UPDATE SET
       base_period = excluded.base_period,
       base_source = excluded.base_source,
       total_performance = excluded.total_performance,
       total_head_teacher = excluded.total_head_teacher,
       total_overtime = excluded.total_overtime,
       default_compulsory_edu = excluded.default_compulsory_edu,
       default_raise_ten = excluded.default_raise_ten,
       default_rural_allowance = excluded.default_rural_allowance,
       reference_file_name = excluded.reference_file_name,
       rows_json = excluded.rows_json,
       updated_by_name = excluded.updated_by_name,
       updated_at = excluded.updated_at`,
    [
      year,
      basePeriod,
      baseSource,
      totalPerformance,
      totalHeadTeacher,
      totalOvertime,
      defaultCompulsoryEdu,
      defaultRaiseTen,
      defaultRuralAllowance,
      referenceFileName,
      JSON.stringify(built.rows),
      '',
      now
    ]
  )

  const report = (await getPayrollAnnualReport(year))!
  return {
    report,
    inheritedCount: built.inheritedCount,
    newOrUnmatchedCount: built.newOrUnmatchedCount,
    rowsWithMissingFields: built.rowsWithMissingFields,
    warnings: [...(previousReport?.warnings ?? []), ...built.warnings]
  }
}

function nextMonotonicTimestamp(previous?: string): string {
  const nowMs = Date.now()
  const prevMs = previous ? Date.parse(previous) : Number.NaN
  const nextMs = Number.isFinite(prevMs) && prevMs >= nowMs ? prevMs + 1 : nowMs
  return new Date(nextMs).toISOString()
}

export async function savePayrollAnnualReportRows(
  input: PayrollAnnualReportSaveRowsInput
): Promise<PayrollAnnualReportDetail> {
  const year = normalizeYear(input.year)
  if (!Array.isArray(input.rows)) throw new Error('保存失败：明细行数据格式不正确')

  const database = await getDatabase()
  await ensurePayrollAnnualReportSchema(database)
  const sanitized = sanitizeAnnualReportRows(input.rows as Array<Record<string, unknown>>)
  const expectedUpdatedAt =
    typeof input.expectedUpdatedAt === 'string' && input.expectedUpdatedAt.trim()
      ? input.expectedUpdatedAt.trim()
      : undefined

  await run(database, 'BEGIN IMMEDIATE')
  try {
    const existing = await get<StoredAnnualReportRow>(
      database,
      `SELECT * FROM payroll_annual_reports WHERE year = ?`,
      [year]
    )
    if (!existing) throw new Error(`${year} 年度工资年报尚未生成，请先点击“生成工资年报”`)
    if (expectedUpdatedAt && existing.updated_at !== expectedUpdatedAt) {
      throw new Error(
        `${year} 年度工资年报已在其他页面或同步后更新，为防止旧页面覆盖最新数据已取消保存（当前未保存编辑已保留，请先刷新核对后再保存）`
      )
    }
    const now = nextMonotonicTimestamp(existing.updated_at)
    if (expectedUpdatedAt) {
      const updated = await run(
        database,
        `UPDATE payroll_annual_reports SET rows_json = ?, updated_at = ? WHERE year = ? AND updated_at = ?`,
        [JSON.stringify(sanitized), now, year, expectedUpdatedAt]
      )
      if ((updated as unknown as { changes?: number } | undefined)?.changes === 0) {
        throw new Error(
          `${year} 年度工资年报已在其他页面或同步后更新，为防止旧页面覆盖最新数据已取消保存（当前未保存编辑已保留，请先刷新核对后再保存）`
        )
      }
    } else {
      await run(
        database,
        `UPDATE payroll_annual_reports SET rows_json = ?, updated_at = ? WHERE year = ?`,
        [JSON.stringify(sanitized), now, year]
      )
    }
    await run(database, 'COMMIT')
  } catch (error) {
    try {
      await run(database, 'ROLLBACK')
    } catch {
      // ignore rollback error and surface original error
    }
    throw error
  }
  return (await getPayrollAnnualReport(year))!
}

export async function exportPayrollAnnualReport(
  input: PayrollAnnualReportExportInput
): Promise<PayrollAnnualReportExportResult> {
  const year = normalizeYear(input.year)
  const format = input.format === 'official75' ? 'official75' : 'standard42'
  const report = await getPayrollAnnualReport(year)
  if (!report || !report.rows.length) {
    throw new Error(`${year} 年度工资年报为空，请先生成年报后再导出`)
  }

  const unit = await readUnitSettings()
  const unitStem = (unit.unitFullName || '').replace(/[\\/:*?"<>|\s]/g, '')
  const outputDir = getDataOutputPath()
  mkdirSync(outputDir, { recursive: true })

  if (format === 'official75') {
    const templatePath = String(input.templatePath ?? '').trim()
    if (!templatePath || !/\.xlsx$/i.test(templatePath)) {
      throw new Error('回填官方 75 列年报需要选择一个 .xlsx 格式的事业单位工资年报模板（或上一年官方年报）')
    }
    const checkedTemplatePath = developmentCheckedPath(templatePath)
    if (!existsSync(checkedTemplatePath)) {
      throw new Error(`找不到所选官方 75 列模板文件：${templatePath}`)
    }
    const filePath = getUniqueDataOutputPath(
      unitStem ? `${unitStem}${year}年事业单位工资年报.xlsx` : `${year}年事业单位工资年报.xlsx`
    )
    const warnings = await writeOfficial75AnnualReportWorkbook(checkedTemplatePath, filePath, year, report.rows)
    return {
      filePath,
      fileName: basename(filePath),
      format: 'official75',
      rowCount: report.rows.length,
      warnings
    }
  }

  const filePath = getUniqueDataOutputPath(
    unitStem ? `${unitStem}${year}年工资年报_42列标准表.xlsx` : `${year}年工资年报_42列标准表.xlsx`
  )
  await writeStandard42AnnualReportWorkbook(filePath, year, report.rows)
  return {
    filePath,
    fileName: basename(filePath),
    format: 'standard42',
    rowCount: report.rows.length,
    warnings: []
  }
}

// ---------------------------------------------------------------------------
// 内部只读数据读取辅助
// ---------------------------------------------------------------------------

async function tableExists(database: DatabaseConnection, tableName: string): Promise<boolean> {
  const row = await get<{ name: string }>(
    database,
    `SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?`,
    [tableName]
  )
  return Boolean(row)
}

async function readCurrentActivePeriodSummary(
  database: DatabaseConnection
): Promise<PayrollAnnualReportBasePeriodOption | null> {
  if (!(await tableExists(database, '在职工资'))) return null
  const rows = await all<{ y: unknown; m: unknown; cnt: number }>(
    database,
    `SELECT "业务年度" AS y, "月份" AS m, COUNT(*) AS cnt
     FROM "在职工资"
     WHERE TRIM(COALESCE("姓名", '')) <> '' AND TRIM(COALESCE("证件号码", '')) <> ''
     GROUP BY "业务年度", "月份"
     ORDER BY CAST("业务年度" AS INTEGER) DESC, CAST("月份" AS INTEGER) DESC
     LIMIT 1`
  )
  const top = rows[0]
  if (!top) return null
  const y = Number(String(top.y ?? '').replace(/[^\d]/g, ''))
  const m = Number(String(top.m ?? '').replace(/[^\d]/g, ''))
  if (!Number.isInteger(y) || y < 2000 || !Number.isInteger(m) || m < 1 || m > 12) return null
  const period = `${y}-${String(m).padStart(2, '0')}`
  return {
    period,
    year: y,
    month: m,
    source: 'active',
    label: `${y}年${String(m).padStart(2, '0')}月（当前在职工资表，${top.cnt} 条）`,
    rowCount: top.cnt
  }
}

function firstAmount(values: Record<string, unknown>, keys: string[]): number {
  for (const key of keys) {
    if (key in values && values[key] !== '' && values[key] !== null && values[key] !== undefined) {
      return toMoney(values[key])
    }
  }
  return 0
}

function parseSeq(value: unknown): number | undefined {
  const n = Number(String(value ?? '').replace(/[^\d]/g, ''))
  return Number.isFinite(n) && n > 0 ? n : undefined
}

async function loadBasePeopleFromHistory(year: number, month: number): Promise<AnnualReportBasePerson[]> {
  const records = await listHistorySalaryRecords({ year, month })
  if (!records.length) return []

  const activeRecords = records.filter((rec) => {
    if (rec.salaryTypeId === 'local-temporary' || rec.salaryTypeId === 'local-other') return false
    const category = `${rec.salaryCategory ?? ''} ${String(rec.values['工资类别名称'] ?? '')}`
    if (EXCLUDED_CATEGORY_RE.test(category)) return false
    return Boolean(normalizePersonName(rec.name) && normalizeIdCard(rec.idCard))
  })
  if (!activeRecords.length) return []

  // 同人多批次时优先取 001 基本工资批次（兼容一体化同步写入的 batchId='1'）
  const hasBatch001 = activeRecords.some((rec) => resolveHistorySalaryBatchCode(rec) === '001')
  const chosen = hasBatch001
    ? activeRecords.filter((rec) => {
        const b = resolveHistorySalaryBatchCode(rec)
        return b === '001' || b === ''
      })
    : activeRecords

  const byId = new Map<string, AnnualReportBasePerson>()
  for (const rec of chosen) {
    const idCard = normalizeIdCard(rec.idCard)
    if (!idCard || byId.has(idCard)) continue
    const v = rec.values
    byId.set(idCard, {
      name: normalizePersonName(rec.name),
      idCard,
      departmentSequence: parseSeq(v['部门内序号']),
      postWage: firstAmount(v, ['岗位工资']),
      gradeWage: firstAmount(v, ['薪级工资']),
      postAllowance: firstAmount(v, ['岗位津贴']),
      livingAllowance: firstAmount(v, ['生活补贴']),
      teachingAllowance: firstAmount(v, ['教（工）龄补贴', '教龄津贴', '教护津贴', '教护龄津贴']),
      townshipAllowance: firstAmount(v, ['其他一', '乡镇工作补贴']),
      housingFund: firstAmount(v, ['公积金', '单位公积金', '住房公积金']),
      housingSubsidy: firstAmount(v, ['住房补贴']),
      transportAllowance: firstAmount(v, ['交通费', '上下班交通费补贴', '交通补贴']),
      officialCarAllowance: firstAmount(v, ['公车补贴', '公务用车改革补贴'])
    })
  }
  return Array.from(byId.values())
}

async function loadBasePeopleFromActiveTable(database: DatabaseConnection): Promise<AnnualReportBasePerson[]> {
  if (!(await tableExists(database, '在职工资'))) return []
  const rows = await all<Record<string, unknown>>(database, `SELECT * FROM "在职工资"`)
  if (!rows.length) return []

  const eligible = rows.filter((row) => {
    const category = String(row['工资类别名称'] ?? '')
    if (EXCLUDED_CATEGORY_RE.test(category)) return false
    return Boolean(normalizePersonName(row['姓名']) && normalizeIdCard(row['证件号码']))
  })
  if (!eligible.length) return []

  const hasBatch001 = eligible.some((row) => String(row['工资批次编码'] ?? '').trim() === '001')
  const chosen = hasBatch001
    ? eligible.filter((row) => {
        const b = String(row['工资批次编码'] ?? '').trim()
        return b === '001' || b === ''
      })
    : eligible

  const byId = new Map<string, AnnualReportBasePerson>()
  for (const row of chosen) {
    const idCard = normalizeIdCard(row['证件号码'])
    if (!idCard || byId.has(idCard)) continue
    byId.set(idCard, {
      name: normalizePersonName(row['姓名']),
      idCard,
      departmentSequence: parseSeq(row['部门内序号']),
      postWage: firstAmount(row, ['岗位工资']),
      gradeWage: firstAmount(row, ['薪级工资']),
      postAllowance: firstAmount(row, ['岗位津贴']),
      livingAllowance: firstAmount(row, ['生活补贴']),
      teachingAllowance: firstAmount(row, ['教（工）龄补贴', '教龄津贴', '教护津贴']),
      townshipAllowance: firstAmount(row, ['其他一', '乡镇工作补贴']),
      housingFund: firstAmount(row, ['公积金', '单位公积金', '住房公积金']),
      housingSubsidy: firstAmount(row, ['住房补贴']),
      transportAllowance: firstAmount(row, ['交通费', '交通补贴']),
      officialCarAllowance: firstAmount(row, ['公车补贴', '公务用车改革补贴'])
    })
  }
  return Array.from(byId.values())
}

async function loadTownshipAllowanceRecords(
  database: DatabaseConnection
): Promise<AnnualReportTownshipInfo[]> {
  if (!(await tableExists(database, '乡镇补贴'))) return []
  const rows = await all<Record<string, unknown>>(database, `SELECT * FROM "乡镇补贴"`)
  const out: AnnualReportTownshipInfo[] = []
  for (const row of rows) {
    const idCard = normalizeIdCard(row['身份证号'])
    const name = normalizePersonName(row['姓名'])
    if (!idCard && !name) continue
    out.push({
      idCard,
      name,
      workStartYm: normalizeYearMonth6(row['工作时间']),
      workingYears: toOptionalNonNegInt(row['工龄']),
      townshipYears: toOptionalNonNegInt(row['乡镇工作年限'])
    })
  }
  return out
}

async function readPreviousAnnualReportFile(filePath: string): Promise<ParsedPreviousAnnualReport> {
  const workbook = await readExternalWorkbook(filePath, { type: 'buffer', cellDates: false })
  const sheets = workbook.SheetNames.map((name) => ({
    name,
    aoa: XLSX.utils.sheet_to_json<unknown[]>(workbook.Sheets[name], {
      header: 1,
      defval: '',
      raw: true
    })
  }))
  return parsePreviousAnnualReportSheets(sheets, basename(filePath))
}

async function readBriefFileForAnnualReport(filePath: string): Promise<AnnualReportBriefPerson[]> {
  const workbook = await readExternalWorkbook(filePath, { type: 'buffer', cellDates: false })
  const sheet = workbook.Sheets[workbook.SheetNames[0]]
  if (!sheet) throw new Error('工资简表是空的')
  const aoa = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: '', raw: true })
  const parsed = parseSalaryBrief(aoa)
  return parsed.records.map((rec) => ({
    name: rec.name,
    rank: rec.rank,
    workStartYm: rec.workStartYm,
    appointmentYm: rec.appointmentYm,
    levelGrade: rec.levelGrade,
    education: rec.education,
    workingYears: rec.workingYears,
    schoolingYears: rec.schoolingYears,
    postWage: rec.amounts['岗位工资'] ?? 0,
    gradeWage: rec.amounts['薪级工资'] ?? 0
  }))
}

// ---------------------------------------------------------------------------
// Excel 导出：42 列平面标准表 & 75 列官方 8-sheet 模板回填
// ---------------------------------------------------------------------------

export async function writeStandard42AnnualReportWorkbook(
  filePath: string,
  year: number,
  rows: AnnualReportRow[]
): Promise<void> {
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet(`${year}年工资年报`, {
    views: [{ state: 'frozen', ySplit: 1, xSplit: 2 }]
  })

  const headerRow = sheet.addRow([...ANNUAL_REPORT_COLUMNS])
  headerRow.height = 28
  headerRow.eachCell((cell) => {
    cell.font = { name: '微软雅黑', size: 10, bold: true, color: { argb: 'FF1F2937' } }
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEEF2F7' } }
    cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true }
    cell.border = {
      top: { style: 'thin', color: { argb: 'FFD1D5DB' } },
      left: { style: 'thin', color: { argb: 'FFD1D5DB' } },
      bottom: { style: 'thin', color: { argb: 'FF9CA3AF' } },
      right: { style: 'thin', color: { argb: 'FFD1D5DB' } }
    }
  })

  const textColumns = new Set<string>([
    '身份证号',
    '出生年月',
    '参加工作时间',
    '执行基本工资对应岗位聘用起始时间'
  ])

  for (const row of rows) {
    const values = ANNUAL_REPORT_COLUMNS.map((col) => {
      const val = row[col]
      if (textColumns.has(col)) return String(val ?? '')
      return val ?? ''
    })
    const added = sheet.addRow(values)
    added.height = 21
    ANNUAL_REPORT_COLUMNS.forEach((col, colIdx) => {
      const cell = added.getCell(colIdx + 1)
      cell.font = { name: '微软雅黑', size: 10 }
      cell.border = {
        top: { style: 'thin', color: { argb: 'FFE5E7EB' } },
        left: { style: 'thin', color: { argb: 'FFE5E7EB' } },
        bottom: { style: 'thin', color: { argb: 'FFE5E7EB' } },
        right: { style: 'thin', color: { argb: 'FFE5E7EB' } }
      }
      if (textColumns.has(col)) {
        cell.numFmt = '@'
        cell.alignment = { vertical: 'middle', horizontal: 'center' }
      } else if (ANNUAL_REPORT_NUMERIC_COLUMNS.has(col)) {
        cell.alignment = { vertical: 'middle', horizontal: 'right' }
      } else {
        cell.alignment = { vertical: 'middle', horizontal: 'center' }
      }
    })
  }

  ANNUAL_REPORT_COLUMNS.forEach((col, idx) => {
    const width =
      col === '身份证号'
        ? 22
        : col === '序号'
          ? 7
          : col === '姓名'
            ? 11
            : col === '执行基本工资对应岗位'
              ? 16
              : col === '备注' || col === '说明'
                ? 18
                : Math.min(22, Math.max(11, col.length * 1.9))
    sheet.getColumn(idx + 1).width = width
  })

  const buffer = Buffer.from(await workbook.xlsx.writeBuffer())
  writeFileSync(filePath, buffer)
}

/**
 * 官方 75 列 8-sheet 事业单位工资年报模板回填映射（1-based 列号）。
 * 已核对 2025 年真实 9 所学校正式表结构（表头占第 1~6 行，数据从第 7 行起）。
 */
const OFFICIAL75_COL_MAP: ReadonlyArray<{
  col: number
  field: keyof AnnualReportRow
  asText?: boolean
}> = [
  { col: 1, field: '序号' },
  { col: 2, field: '姓名' },
  { col: 3, field: '身份证号', asText: true },
  { col: 4, field: '性别' },
  { col: 5, field: '民族' },
  { col: 6, field: '出生年月', asText: true },
  { col: 7, field: '学历' },
  { col: 8, field: '是否在编' },
  { col: 9, field: '人员类别' },
  { col: 10, field: '学科门类(选填)' },
  { col: 11, field: '是否从事基础研究' },
  { col: 12, field: '领取工资月数' },
  { col: 13, field: '12月份是否在岗' },
  { col: 14, field: '参加工作时间', asText: true },
  { col: 15, field: '乡镇工作年限（年）' },
  { col: 16, field: '工龄（年）' },
  { col: 17, field: '不计算工龄的大专以上学龄（年）' },
  { col: 18, field: '职务名称' },
  { col: 19, field: '是否军转干部' },
  { col: 20, field: '执行基本工资对应岗位' },
  { col: 21, field: '执行基本工资对应岗位聘用起始时间', asText: true },
  { col: 22, field: '薪级（含浮动薪级和浮动改固定薪级）' },
  { col: 23, field: '是否属于义务教育教师' },
  { col: 24, field: '是否属于护士或教师（基本工资提高10%）' },
  { col: 25, field: '是否属于地质、测绘行业野外工作人员' },
  { col: 26, field: '岗位工资（试用期工资）' },
  { col: 27, field: '薪级工资' },
  { col: 28, field: '岗位津贴' },
  { col: 29, field: '生活补贴' },
  { col: 30, field: '农村学校教师补贴' },
  { col: 32, field: '奖励性绩效工资' },
  { col: 33, field: '基础绩效增核' },
  { col: 35, field: '教龄津贴' },
  { col: 36, field: '教龄津贴金额' },
  { col: 45, field: '乡镇工作补贴（元/月）' },
  { col: 46, field: '教师课后延时补贴（元/年）' },
  { col: 47, field: '单位缴存的住房公积金（元/月）' },
  { col: 48, field: '住房补贴（元/月）' },
  { col: 50, field: '上下班交通费补贴（元/月）' },
  { col: 51, field: '公务用车改革补贴（元/月）' },
  { col: 74, field: '备注' },
  { col: 75, field: '说明' }
]

export async function writeOfficial75AnnualReportWorkbook(
  templatePath: string,
  filePath: string,
  year: number,
  rows: AnnualReportRow[]
): Promise<string[]> {
  const warnings: string[] = []
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.load(readFileSync(templatePath) as never)

  const staffSheet = workbook.worksheets.find((ws) => ws.name.includes('事业单位工作人员信息表'))
  if (!staffSheet) {
    throw new Error('所选模板中找不到“事业单位工作人员信息表”工作表，请确认是否为官方 75 列 8-sheet 年报文件')
  }

  // 1) 更新「{year}年度奖励性」表头年份
  let updatedRewardHeader = false
  for (let r = 1; r <= 6; r += 1) {
    for (let c = 28; c <= 36; c += 1) {
      const cell = staffSheet.getCell(r, c)
      if (typeof cell.value === 'string' && /20\d{2}\s*年度奖励性/.test(cell.value)) {
        cell.value = cell.value.replace(/20\d{2}(\s*年度奖励性)/, `${year}$1`)
        updatedRewardHeader = true
      }
    }
  }
  if (!updatedRewardHeader) {
    warnings.push('模板表头中未发现“XXXX年度奖励性”字样，请导出后检查 AF4 奖励性绩效表头年份。')
  }

  // 2) 确定数据起始行（紧跟 1,2,3,4,5 列号行，默认第 7 行）
  let dataStartRow = 7
  for (let r = 1; r <= 10; r += 1) {
    const match = [1, 2, 3, 4, 5].every((c) => Number(staffSheet.getCell(r, c).value) === c)
    if (match) {
      dataStartRow = r + 1
      break
    }
  }

  // 保存第 dataStartRow 行各列样式作为新行模板
  const templateRowHeight = staffSheet.getRow(dataStartRow).height || 20
  const templateStyles: Array<Partial<ExcelJS.Style> | undefined> = []
  for (let c = 1; c <= 75; c += 1) {
    const style = staffSheet.getCell(dataStartRow, c).style
    templateStyles[c] = style ? structuredClone(style) : undefined
  }

  // 清空原有数据行内容（保留样式行）
  const oldLastRow = Math.max(staffSheet.rowCount, dataStartRow + rows.length)
  for (let r = dataStartRow; r <= oldLastRow; r += 1) {
    const excelRow = staffSheet.getRow(r)
    for (let c = 1; c <= 75; c += 1) {
      excelRow.getCell(c).value = null
    }
  }
  // 如果上年行数多于今年，裁掉多余的尾部空行
  const newLastRow = dataStartRow + rows.length - 1
  if (staffSheet.rowCount > newLastRow) {
    staffSheet.spliceRows(newLastRow + 1, staffSheet.rowCount - newLastRow)
  }

  // 3) 写入今年所有人员行
  rows.forEach((row, index) => {
    const excelRow = staffSheet.getRow(dataStartRow + index)
    excelRow.height = templateRowHeight
    for (let c = 1; c <= 75; c += 1) {
      const cell = excelRow.getCell(c)
      if (templateStyles[c]) {
        cell.style = structuredClone(templateStyles[c]!)
      }
    }
    for (const mapping of OFFICIAL75_COL_MAP) {
      const cell = excelRow.getCell(mapping.col)
      const val = row[mapping.field]
      if (mapping.asText) {
        cell.value = String(val ?? '')
        cell.numFmt = '@'
      } else {
        cell.value = val === '' ? null : val
      }
    }
    // 年休假三列（57, 58, 59）默认填 0，与 2025 官方报送习惯一致
    excelRow.getCell(57).value = 0
    excelRow.getCell(58).value = 0
    excelRow.getCell(59).value = 0
  })

  // 4) 同步更新「事业单位信息表」的编制内实有在职人数（X6）
  const infoSheet = workbook.worksheets.find((ws) => ws.name === '事业单位信息表')
  if (infoSheet) {
    const x2 = String(infoSheet.getCell(2, 24).value ?? '').replace(/\s+/g, '')
    if (x2.includes('在职人数')) {
      infoSheet.getCell(6, 24).value = rows.length
    }
  }

  const buffer = Buffer.from(await workbook.xlsx.writeBuffer())
  writeFileSync(filePath, buffer)
  return warnings
}
