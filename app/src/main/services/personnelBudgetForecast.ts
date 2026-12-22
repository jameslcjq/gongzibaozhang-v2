import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, extname, join } from 'node:path'
import ExcelJS from 'exceljs'
import * as XLSX from 'xlsx'
import { all, getDatabase } from '../db/connection'
import { dataRoot, getUniqueDataOutputPath, importFolder } from '../config/paths'
import { readExternalWorkbook } from './readExternalWorkbook'
import { hashPayrollSourceAsync } from './monthly-payroll/payrollSourceHash'
import { readUnitSettings } from './unitSettings'
import { listHistorySalaryPeriods, listHistorySalaryRecords } from './historySalary'
import { normalizeHeader, roundMoney, text } from './monthly-payroll/monthlyPayrollUtils'
import {
  analyzeCentralizedPaymentVouchersFromRows,
  findHeaderRow,
  mergeBudgetIndicatorData,
  parseBudgetIndicatorRows,
  parseMoney
} from '../../shared/personnelBudgetAnalysis'
import {
  createZeroSubjectMap,
  PERSONNEL_BUDGET_SUBJECTS,
  type BudgetIndicatorImportResult,
  type CrossSubjectAuditIssue,
  type CrossSubjectAuditResult,
  type DetectedBudgetFilesResult,
  type LocalBudgetBaselineResult,
  type LocalSubjectMonthlyActual,
  type PersonnelBudgetApplicationExportInput,
  type PersonnelBudgetExportResult,
  type PersonnelBudgetSavedState,
  type PersonnelBudgetSubjectKey
} from '../../shared/personnelBudgetTypes'
import type { MonthlyPayrollReportResult } from '../../shared/types'

export { analyzeCentralizedPaymentVouchersFromRows, mergeBudgetIndicatorData, parseBudgetIndicatorRows }

const subjectLabelByKey: Record<PersonnelBudgetSubjectKey, string> = Object.fromEntries(
  PERSONNEL_BUDGET_SUBJECTS.map((item) => [item.key, item.label])
) as Record<PersonnelBudgetSubjectKey, string>

const excelExtensions = new Set(['.xlsx', '.xls'])

function sheetToMatrix(sheet: XLSX.WorkSheet | undefined): unknown[][] {
  if (!sheet) return []
  return XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: null, raw: false })
}

export async function importBudgetIndicatorFile(filePath: string): Promise<BudgetIndicatorImportResult> {
  const workbook = await readExternalWorkbook(filePath, { cellDates: false, type: 'buffer' })
  for (const sheetName of workbook.SheetNames) {
    const matrix = sheetToMatrix(workbook.Sheets[sheetName])
    try {
      return parseBudgetIndicatorRows(matrix, { filePath, fileName: basename(filePath) })
    } catch {
      // 尝试下一个工作表
    }
  }
  throw new Error('所选文件未找到「一般用款计划录入」「指标余额表」或「单位指标支出进度明细表」工作表')
}

export async function analyzeCentralizedPaymentVoucherFile(filePath: string): Promise<CrossSubjectAuditResult> {
  const workbook = await readExternalWorkbook(filePath, { cellDates: false, type: 'buffer' })
  for (const sheetName of workbook.SheetNames) {
    const matrix = sheetToMatrix(workbook.Sheets[sheetName])
    try {
      return analyzeCentralizedPaymentVouchersFromRows(matrix, { filePath, fileName: basename(filePath) })
    } catch {
      // 尝试下一个工作表
    }
  }
  throw new Error('所选文件未找到《集中支付凭证明细查询表》工作表')
}

function budgetStateFilePath(year: number): string {
  return join(dataRoot, `personnel-budget-${Math.trunc(year)}.json`)
}

export async function loadSavedBudgetState(year: number): Promise<PersonnelBudgetSavedState | null> {
  const filePath = budgetStateFilePath(year)
  if (!existsSync(filePath)) return null
  try {
    const raw = readFileSync(filePath, 'utf8')
    const parsed = JSON.parse(raw) as PersonnelBudgetSavedState
    if (!parsed || typeof parsed !== 'object' || Number(parsed.year) !== Number(year)) return null
    let auditResult = parsed.auditResult ?? null
    if (
      auditResult &&
      !auditResult.byIndicatorSpecialSubject &&
      auditResult.filePath &&
      existsSync(auditResult.filePath)
    ) {
      try {
        auditResult = await analyzeCentralizedPaymentVoucherFile(auditResult.filePath)
      } catch {
        // 原文件路径不可读时保留已保存结果
      }
    }
    return {
      year: Number(parsed.year),
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : '',
      planIndicator: parsed.planIndicator ?? null,
      balanceIndicator: parsed.balanceIndicator ?? null,
      mergedRows: Array.isArray(parsed.mergedRows) ? parsed.mergedRows : [],
      auditResult,
      monthlyStandardOverrides: parsed.monthlyStandardOverrides ?? {},
      oneOffItems: { ...createZeroSubjectMap(), ...(parsed.oneOffItems ?? {}) },
      manualAdjustments: { ...createZeroSubjectMap(), ...(parsed.manualAdjustments ?? {}) }
    }
  } catch {
    return null
  }
}

export function saveBudgetState(state: PersonnelBudgetSavedState): PersonnelBudgetSavedState {
  const filePath = budgetStateFilePath(state.year)
  mkdirSync(dirname(filePath), { recursive: true })
  const normalized: PersonnelBudgetSavedState = {
    ...state,
    year: Math.trunc(state.year),
    updatedAt: new Date().toISOString()
  }
  const tmpPath = `${filePath}.tmp`
  writeFileSync(tmpPath, JSON.stringify(normalized, null, 2), 'utf8')
  renameSync(tmpPath, filePath)
  return normalized
}

export function extractSubjectsFromVoucherReport(
  report: MonthlyPayrollReportResult | null
): Record<PersonnelBudgetSubjectKey, number> | null {
  if (!report?.sheets?.length) return null
  const voucherSheet = report.sheets.find((s) => s.name === '凭证')
  if (!voucherSheet?.rows?.length || !voucherSheet.columns?.length) return null

  const findCol = (names: string[]): number => {
    for (const name of names) {
      const idx = voucherSheet.columns.indexOf(name)
      if (idx >= 0) return idx
    }
    return -1
  }

  const colSubjectCode = findCol(['会计科目编码', '科目编码'])
  const colDebit = findCol(['借方金额'])
  const colEconCode = findCol(['部门支出经济分类（账务）编码', '部门支出经济分类(账务)编码', '经济科目编码'])
  const colSummary = findCol(['摘要'])
  if (colSubjectCode < 0 || colDebit < 0 || colEconCode < 0) return null

  const bySubject = createZeroSubjectMap()
  let matched = 0
  for (const row of voucherSheet.rows) {
    const subjectCode = text(row[colSubjectCode])
    if (subjectCode !== '7201010101') continue
    const debit = parseMoney(row[colDebit])
    if (!debit) continue
    const econCode = text(row[colEconCode])
    const summary = colSummary >= 0 ? text(row[colSummary]) : ''
    if (econCode === '30101') {
      bySubject.baseSalary = roundMoney(bySubject.baseSalary + debit)
      matched += 1
    } else if (econCode === '30102') {
      if (/住房补贴|提租/.test(summary)) {
        bySubject.rentSubsidy = roundMoney(bySubject.rentSubsidy + debit)
      } else {
        bySubject.allowance = roundMoney(bySubject.allowance + debit)
      }
      matched += 1
    } else if (econCode === '30107') {
      bySubject.performance = roundMoney(bySubject.performance + debit)
      matched += 1
    } else if (econCode === '30108') {
      bySubject.pension = roundMoney(bySubject.pension + debit)
      matched += 1
    } else if (econCode === '30109') {
      bySubject.annuity = roundMoney(bySubject.annuity + debit)
      matched += 1
    } else if (econCode === '30110') {
      bySubject.medical = roundMoney(bySubject.medical + debit)
      matched += 1
    } else if (econCode === '30112') {
      bySubject.otherInsurance = roundMoney(bySubject.otherInsurance + debit)
      matched += 1
    } else if (econCode === '30113') {
      bySubject.housingFund = roundMoney(bySubject.housingFund + debit)
      matched += 1
    } else if (econCode === '30305') {
      bySubject.survivorSubsidy = roundMoney(bySubject.survivorSubsidy + debit)
      matched += 1
    } else if (econCode === '30302') {
      bySubject.retiredRentSubsidy = roundMoney(bySubject.retiredRentSubsidy + debit)
      matched += 1
    }
  }
  return matched > 0 ? bySubject : null
}

/** 汇总本年度本地已正式月结的月度工资报账凭证 + 历史工资（兜底），得到各科目已发生累计和最近正常月标准。 */
export async function loadLocalBudgetBaseline(year: number): Promise<LocalBudgetBaselineResult> {
  const unit = await readUnitSettings()
  const database = await getDatabase()
  const warnings: string[] = []
  const byMonth = new Map<number, LocalSubjectMonthlyActual>()

  // 严格只统计已正式月结归档（archived_at IS NOT NULL）的月度报账凭证。
  const runRows = await all<{
    id: number
    year: number
    month: number
    report_snapshot: string | null
    archived_at: string | null
    is_outdated: number | null
  }>(
    database,
    `SELECT id, year, month, report_snapshot, archived_at, is_outdated
     FROM monthly_payroll_runs
     WHERE year = ? AND archived_at IS NOT NULL AND report_snapshot IS NOT NULL
     ORDER BY month ASC, COALESCE(is_outdated, 0) ASC, id DESC`,
    [year]
  )

  for (const row of runRows) {
    if (byMonth.has(row.month)) continue
    if (!row.report_snapshot) continue
    try {
      const report = JSON.parse(row.report_snapshot) as MonthlyPayrollReportResult
      const subjects = extractSubjectsFromVoucherReport(report)
      if (subjects) {
        byMonth.set(row.month, { year, month: row.month, source: 'voucher-run', bySubject: subjects })
      }
    } catch {
      // 跳过损坏快照
    }
  }

  try {
    const periods = (await listHistorySalaryPeriods()).filter(
      (p) => p.year === year && (p.sealed || p.snapshotSource === 'integrated')
    )
    for (const period of periods) {
      // 已有正式月结凭证优先，历史工资只用于缺少凭证快照的月份。
      if (byMonth.has(period.month)) continue
      const records = await listHistorySalaryRecords({ year: period.year, month: period.month })
      if (!records.length) continue

      const subjects = createZeroSubjectMap()

      for (const rec of records) {
        const vals = rec.values ?? {}
        // 校聘工资不计入财政人员经费「合同教师」科目
        if (rec.salaryTypeId === 'local-temporary') continue

        const cat = rec.salaryCategory ?? ''
        if (/退休/.test(cat)) {
          subjects.retiredRentSubsidy = roundMoney(
            subjects.retiredRentSubsidy + parseMoney(vals['住房补贴'] ?? vals['提租补贴'])
          )
        } else if (/其他|遗属/.test(cat)) {
          subjects.survivorSubsidy = roundMoney(
            subjects.survivorSubsidy + parseMoney(vals['遗属补助'] ?? vals['实发合计'] ?? vals['应发工资小计'])
          )
        } else {
          const basic = roundMoney(
            parseMoney(vals['岗位工资']) + parseMoney(vals['薪级工资']) + parseMoney(vals['基本补发'] ?? vals['补发工资'])
          )
          const rent = parseMoney(vals['住房补贴'] ?? vals['提租补贴'])
          // 岗位津贴 + 生活补贴 属于基础性绩效工资，归入 30107 绩效工资列支。
          const perf = roundMoney(
            parseMoney(vals['岗位津贴'] ?? vals['义教津贴']) +
              parseMoney(vals['生活补贴'] ?? vals['义教补贴']) +
              parseMoney(vals['基础性绩效'] ?? vals['绩效工资']) +
              parseMoney(vals['奖励性绩效']) +
              parseMoney(vals['基础绩效奖'])
          )
          const allow = roundMoney(
            parseMoney(vals['教（工）龄补贴'] ?? vals['教龄津贴']) +
              parseMoney(vals['特岗性津补贴']) +
              parseMoney(vals['交通费'] ?? vals['交通补贴']) +
              parseMoney(vals['公车补贴']) +
              parseMoney(vals['农村补贴']) +
              parseMoney(vals['其他一'])
          )
          subjects.baseSalary = roundMoney(subjects.baseSalary + basic)
          subjects.rentSubsidy = roundMoney(subjects.rentSubsidy + rent)
          subjects.performance = roundMoney(subjects.performance + perf)
          subjects.allowance = roundMoney(subjects.allowance + allow)
        }
      }

      byMonth.set(period.month, { year, month: period.month, source: 'history-salary', bySubject: subjects })
    }
  } catch {
    warnings.push('读取历史工资台账时遇到异常，仅使用月度报账凭证快照汇总。')
  }

  const monthlyDetails = Array.from(byMonth.values()).sort((a, b) => a.month - b.month)
  const monthsCovered = monthlyDetails.map((item) => item.month)
  const ytdBySubject = createZeroSubjectMap()
  for (const item of monthlyDetails) {
    for (const meta of PERSONNEL_BUDGET_SUBJECTS) {
      ytdBySubject[meta.key] = roundMoney(ytdBySubject[meta.key] + item.bySubject[meta.key])
    }
  }

  const latestNormal =
    [...monthlyDetails].reverse().find((m) => m.source === 'voucher-run' && m.bySubject.baseSalary > 0) ??
    [...monthlyDetails].reverse().find((m) => m.bySubject.baseSalary > 0) ??
    monthlyDetails[monthlyDetails.length - 1]

  const monthlyStandardBySubject = latestNormal ? { ...latestNormal.bySubject } : createZeroSubjectMap()
  if (monthlyDetails.length === 0) {
    warnings.push(`${year} 年本地暂无已正式月结的月度报账凭证或历史工资记录，您可在表格中直接填写或调整月标准。`)
  } else if (monthlyDetails.every((m) => m.source === 'history-salary')) {
    warnings.push('本年本地暂无已月结报账凭证（历史工资不含单位五险一金），请在表格中核对或填写五险一金月标准。')
  }

  return {
    year,
    unitCode: unit.unitImportCode || '',
    unitName: unit.unitFullName || '',
    monthsCovered,
    latestNormalMonth: latestNormal?.month ?? null,
    ytdBySubject,
    monthlyStandardBySubject,
    monthlyDetails,
    warnings
  }
}

type BudgetSheetHeaderKinds = { plan: boolean; indicator: boolean; voucher: boolean }
const BUDGET_HEADER_CACHE_LIMIT = 128
const budgetHeaderCache = new Map<string, { sha256: string; sheets: BudgetSheetHeaderKinds[] }>()
const budgetHeaderPending = new Map<string, Promise<BudgetSheetHeaderKinds[]>>()

const scansInProgress = new Map<string, Promise<BudgetSheetHeaderKinds[]>>()

function scanIdentity(path: string) {
  const info = statSync(path, { bigint: true })
  return [path, info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join('|')
}

// The metadata key lives only as long as the concurrent read. A later scan
// must hash again even if path, timestamps and size all appear unchanged.
async function readBudgetHeaderKinds(path: string): Promise<BudgetSheetHeaderKinds[]> {
  const key = scanIdentity(path)
  const pending = scansInProgress.get(key)
  if (pending) return pending
  const request = readVerifiedBudgetHeaders(path).then(result => {
    if (key !== scanIdentity(path)) throw new Error('预算来源文件已变化，暂不采用扫描结果')
    return result
  })
  scansInProgress.set(key, request)
  try { return await request } finally { scansInProgress.delete(key) }
}

/** Only cache header classifications, never workbook rows or budget amounts. */
async function readVerifiedBudgetHeaders(path: string): Promise<BudgetSheetHeaderKinds[]> {
  const sha256 = await hashPayrollSourceAsync(path)
  const cached = budgetHeaderCache.get(path)
  if (cached?.sha256 === sha256) {
    budgetHeaderCache.delete(path)
    budgetHeaderCache.set(path, cached)
    return cached.sheets
  }
  const key = JSON.stringify([path, sha256])
  const pending = budgetHeaderPending.get(key)
  if (pending) return pending
  const request = (async () => {
    const workbook = await readExternalWorkbook(path, { cellDates: false, type: 'buffer', sheetRows: 15 })
    const sheets = workbook.SheetNames.map((sheetName) => {
      const matrix = sheetToMatrix(workbook.Sheets[sheetName])
      return {
        plan: Boolean(findHeaderRow(matrix, (headers) =>
          (headers.includes(normalizeHeader('指标摘要')) || headers.includes(normalizeHeader('指标说明'))) &&
          headers.includes(normalizeHeader('指标文号')) &&
          (headers.includes(normalizeHeader('部门支出经济分类')) || headers.includes(normalizeHeader('部门经济科目'))) &&
          headers.includes(normalizeHeader('指标总金额')) &&
          headers.includes(normalizeHeader('指标可用余额'))
        )),
        indicator: Boolean(findHeaderRow(matrix, (headers) =>
          headers.includes(normalizeHeader('指标说明')) &&
          headers.includes(normalizeHeader('指标文号')) &&
          (headers.includes(normalizeHeader('部门支出经济分类')) || headers.includes(normalizeHeader('部门经济科目'))) &&
          (headers.includes(normalizeHeader('指标下达数')) || headers.includes(normalizeHeader('指标生效金额')))
        )),
        voucher: Boolean(findHeaderRow(matrix, (headers) =>
          headers.includes(normalizeHeader('凭证编号')) &&
          headers.includes(normalizeHeader('部门支出经济分类')) &&
          headers.includes(normalizeHeader('支付金额')) &&
          (headers.includes(normalizeHeader('指标摘要')) || headers.includes(normalizeHeader('指标文号')))
        ))
      }
    })
    // Not a metadata-only cache: even same-size/same-timestamp replacement is detected.
    if (await hashPayrollSourceAsync(path) !== sha256) throw new Error('预算来源文件已变化，暂不采用扫描结果')
    budgetHeaderCache.delete(path)
    budgetHeaderCache.set(path, { sha256, sheets })
    while (budgetHeaderCache.size > BUDGET_HEADER_CACHE_LIMIT) {
      const oldest = budgetHeaderCache.keys().next().value
      if (oldest === undefined) break
      budgetHeaderCache.delete(oldest)
    }
    return sheets
  })()
  budgetHeaderPending.set(key, request)
  try {
    return await request
  } finally {
    if (budgetHeaderPending.get(key) === request) budgetHeaderPending.delete(key)
  }
}

/** 自动扫描「数据导入」根目录，找出最新的指标余额表与集中支付凭证明细查询表。 */
export async function detectBudgetFilesInImportFolder(
  folderPath = importFolder
): Promise<DetectedBudgetFilesResult> {
  if (!existsSync(folderPath)) return { folderPath }
  const files = readdirSync(folderPath, { withFileTypes: true })
    .filter((entry) => entry.isFile() && !entry.name.startsWith('~$') && excelExtensions.has(extname(entry.name).toLowerCase()))
    .map((entry) => {
      const fullPath = join(folderPath, entry.name)
      let mtimeMs = 0
      try {
        mtimeMs = statSync(fullPath).mtimeMs
      } catch {
        mtimeMs = 0
      }
      return { fullPath, name: entry.name, mtimeMs }
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs)

  let planEntryFilePath: string | undefined
  let planEntryFileName: string | undefined
  let indicatorFilePath: string | undefined
  let indicatorFileName: string | undefined
  let voucherFilePath: string | undefined
  let voucherFileName: string | undefined

  for (const file of files) {
    if (planEntryFilePath && indicatorFilePath && voucherFilePath) break
    try {
      for (const sheet of await readBudgetHeaderKinds(file.fullPath)) {
        // 保留原检测优先级及同工作表 continue 行为；缓存只代替工作簿解析。
        if (!planEntryFilePath && sheet.plan) {
          planEntryFilePath = file.fullPath
          planEntryFileName = file.name
          continue
        }
        if (!indicatorFilePath && sheet.indicator) {
          indicatorFilePath = file.fullPath
          indicatorFileName = file.name
        }
        if (!voucherFilePath && sheet.voucher) {
          voucherFilePath = file.fullPath
          voucherFileName = file.name
        }
      }
    } catch {
      // 忽略无法读取的文件
    }
  }

  return {
    folderPath,
    planEntryFilePath,
    planEntryFileName,
    indicatorFilePath,
    indicatorFileName,
    voucherFilePath,
    voucherFileName
  }
}

/** 一键导出本校 1 行《人员经费申请明细表》（严格匹配 12 列格式 + 人员经费合计/总合计公式），平铺到数据输出目录。 */
export async function exportPersonnelBudgetApplication(
  input: PersonnelBudgetApplicationExportInput
): Promise<PersonnelBudgetExportResult> {
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('定稿')

  const title = `${input.year}年学校人员经费申请明细表（${input.month}月份）`
  sheet.mergeCells('A1:N1')
  const titleCell = sheet.getCell('A1')
  titleCell.value = title
  titleCell.font = { name: '宋体', size: 14, bold: true }
  titleCell.alignment = { horizontal: 'center', vertical: 'middle' }
  sheet.getRow(1).height = 28

  const headers = [
    '预算代码',
    '预算单位',
    '基本工资',
    '津贴补贴',
    '绩效工资',
    '提租补贴',
    '养老保险',
    '医疗保险',
    '其他社会保险',
    '职业年金',
    '住房公积金',
    '合同教师',
    '遗属补助',
    '人员经费合计',
    '退休人员\n提租补贴',
    '总合计'
  ]
  const headerRow = sheet.getRow(3)
  headerRow.values = headers
  headerRow.height = 30
  headerRow.eachCell((cell) => {
    cell.font = { name: '宋体', size: 10, bold: true }
    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true }
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF3F6FA' } }
    cell.border = {
      top: { style: 'thin' },
      left: { style: 'thin' },
      bottom: { style: 'thin' },
      right: { style: 'thin' }
    }
  })

  const activeKeys: PersonnelBudgetSubjectKey[] = [
    'baseSalary',
    'allowance',
    'performance',
    'rentSubsidy',
    'pension',
    'medical',
    'otherInsurance',
    'annuity',
    'housingFund',
    'contractTeacher',
    'survivorSubsidy'
  ]
  const dataRow = sheet.getRow(4)
  dataRow.height = 24
  dataRow.getCell(1).value = input.unitCode || ''
  dataRow.getCell(1).numFmt = '@'
  dataRow.getCell(2).value = input.unitName || ''

  let activeTotal = 0
  activeKeys.forEach((key, index) => {
    const val = roundMoney(input.amounts[key] ?? 0)
    activeTotal = roundMoney(activeTotal + val)
    const cell = dataRow.getCell(3 + index)
    cell.value = val > 0 ? val : null
    cell.numFmt = '0.00'
  })

  const retiredVal = roundMoney(input.amounts.retiredRentSubsidy ?? 0)
  const grandTotal = roundMoney(activeTotal + retiredVal)

  dataRow.getCell(14).value = { formula: 'SUM(C4:M4)', result: activeTotal }
  dataRow.getCell(14).numFmt = '0.00'
  dataRow.getCell(15).value = retiredVal > 0 ? retiredVal : null
  dataRow.getCell(15).numFmt = '0.00'
  dataRow.getCell(16).value = { formula: 'N4+O4', result: grandTotal }
  dataRow.getCell(16).numFmt = '0.00'

  for (let c = 1; c <= 16; c += 1) {
    const cell = dataRow.getCell(c)
    cell.font = { name: '宋体', size: 10 }
    cell.alignment = { horizontal: c <= 2 ? 'center' : 'right', vertical: 'middle' }
    cell.border = {
      top: { style: 'thin' },
      left: { style: 'thin' },
      bottom: { style: 'thin' },
      right: { style: 'thin' }
    }
  }

  const widths = [12, 26, 14, 14, 14, 14, 14, 14, 14, 14, 14, 12, 12, 15, 14, 15]
  widths.forEach((width, idx) => {
    sheet.getColumn(idx + 1).width = width
  })

  const safeUnit = (input.unitName || '本校').replace(/[\\/:*?"<>|]/g, '')
  const filePath = getUniqueDataOutputPath(`${input.year}年${input.month}月_${safeUnit}_人员经费申请明细表.xlsx`)
  await workbook.xlsx.writeFile(filePath)
  return { filePath, fileName: basename(filePath) }
}

/** 导出《年度串科体检明细表》到数据输出目录。 */
export async function exportCrossSubjectAuditReport(
  audit: CrossSubjectAuditResult,
  year: number,
  unitName: string
): Promise<PersonnelBudgetExportResult> {
  const workbook = new ExcelJS.Workbook()

  const summarySheet = workbook.addWorksheet('串科汇总与建议')
  summarySheet.addRow([`${year}年 ${unitName || ''} 人员经费串科体检汇总`])
  summarySheet.addRow(['体检文件', audit.fileName, '总凭证数', audit.totalVoucherRows, '人员经费凭证', audit.personnelVoucherRows])
  summarySheet.addRow(['异常笔数', audit.issueCount, '涉及串科金额(元)', audit.crossSubjectAmount, '退库冲销笔数', audit.refundRowCount])
  summarySheet.addRow([])
  summarySheet.addRow(['被借用指标科目', '实际花去科目', '串科笔数', '涉及金额(元)'])
  for (const edge of audit.transferEdges) {
    summarySheet.addRow([
      subjectLabelByKey[edge.fromSubjectKey],
      subjectLabelByKey[edge.toSubjectKey],
      edge.count,
      edge.amount
    ])
  }
  summarySheet.addRow([])
  summarySheet.addRow(['下年预警与改进建议'])
  for (const rec of audit.recommendations) {
    summarySheet.addRow([rec])
  }
  summarySheet.columns = [{ width: 24 }, { width: 24 }, { width: 14 }, { width: 18 }, { width: 16 }, { width: 14 }]

  const detailSheet = workbook.addWorksheet('串科异常明细')
  detailSheet.addRow([
    '问题类型',
    '级别',
    '支付日期',
    '凭证编号',
    '支付金额',
    '指标科目',
    '凭证经济科目',
    '还原实际科目',
    '收款人',
    '支付摘要',
    '原指标摘要',
    '问题说明'
  ])
  const kindLabel: Record<CrossSubjectAuditIssue['kind'], string> = {
    'explicit-mismatch': '显性串科',
    'implicit-summary-mismatch': '隐性串科',
    'personal-in-unit-indicator': '单位指标混付个人',
    'non-central-direct-pay': '未进统发零星直付'
  }
  for (const issue of audit.issues) {
    detailSheet.addRow([
      kindLabel[issue.kind],
      issue.severity === 'high' ? '高' : issue.severity === 'medium' ? '中' : '提示',
      issue.payDate,
      issue.voucherNo,
      issue.amount,
      issue.indicatorSubjectKey ? subjectLabelByKey[issue.indicatorSubjectKey] : '-',
      `${issue.voucherEconCode} ${issue.voucherEconName}`.trim(),
      issue.actualSubjectKey ? subjectLabelByKey[issue.actualSubjectKey] : '-',
      issue.payee,
      issue.summary,
      issue.indicatorSummary,
      issue.reason
    ])
  }
  detailSheet.columns = [
    { width: 16 },
    { width: 8 },
    { width: 12 },
    { width: 22 },
    { width: 14 },
    { width: 14 },
    { width: 20 },
    { width: 14 },
    { width: 20 },
    { width: 32 },
    { width: 30 },
    { width: 42 }
  ]

  const safeUnit = (inputName(unitName)).replace(/[\\/:*?"<>|]/g, '')
  const filePath = getUniqueDataOutputPath(`${year}年_${safeUnit}_人员经费串科体检报告.xlsx`)
  await workbook.xlsx.writeFile(filePath)
  return { filePath, fileName: basename(filePath) }
}

function inputName(unitName: string): string {
  return unitName || '本校'
}
