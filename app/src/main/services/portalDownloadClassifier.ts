import { readExternalWorkbook } from './readExternalWorkbook'
import { readFileSync } from 'node:fs'
import * as XLSX from 'xlsx'
import { inferWorksheet } from './worksheetInference'

const budgetPersonnelSheetNames = [
  '行政在职在编人员信息情况表',
  '事业在职在编人员信息情况表',
  '行政离退休人员信息情况表',
  '事业退休人员信息情况表',
  '其他人员表'
]

const salaryRequiredHeaders = [
  '单位编码',
  '单位名称',
  '工资类别名称',
  '业务年度',
  '月份',
  '姓名',
  '证件号码'
]

export type PortalDownloadWorkbookKind =
  | 'budget-personnel'
  | 'history-salary'
  | 'salary-current'
  | 'worksheet-import'
  | 'housing-account'
  | 'unknown'

export type PortalDownloadWorkbookClassification = {
  kind: PortalDownloadWorkbookKind
  reason: string
  period?: { year: number; month: number }
  sheetNames: string[]
}

function normalize(value: unknown): string {
  return String(value ?? '').replace(/\s+/g, '').trim()
}

function numberValue(value: unknown): number | undefined {
  const result = Number(String(value ?? '').trim())
  return Number.isFinite(result) ? result : undefined
}

function findSalaryHeaderRow(rows: unknown[][]): { index: number; headers: string[] } | undefined {
  for (let index = 0; index < Math.min(rows.length, 20); index += 1) {
    const headers = (rows[index] ?? []).map(normalize)
    if (!salaryRequiredHeaders.every((header) => headers.includes(header))) continue
    const hasBatch = headers.includes('工资批次编码') || headers.includes('工资批次名称')
    const hasAmount = ['岗位工资', '薪级工资', '住房补贴', '实发工资合计', '实发合计', '应发工资']
      .some((header) => headers.includes(header))
    if (hasBatch && hasAmount) return { index, headers }
  }
  return undefined
}

function classifyBudgetWorkbook(workbook: XLSX.WorkBook): boolean {
  if (!budgetPersonnelSheetNames.every((name) => workbook.SheetNames.includes(name))) return false

  return budgetPersonnelSheetNames.every((name) => {
    const sheet = workbook.Sheets[name]
    if (!sheet) return false
    const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: '' }).slice(0, 16)
    const flat = rows.flat().map(normalize).join('|')
    return /姓名/.test(flat) && /(证件号码|身份证)/.test(flat)
  })
}

// 公积金个人信息表（grxxlist）：证件号码 + 个人账号 + 个人缴存基数。年度调整据此取账号/基数
// 生成公积金导入表。按内容识别，避免依赖文件名。
function classifyHousingAccountWorkbook(workbook: XLSX.WorkBook): boolean {
  const strip = (value: unknown): string => normalize(value).replace(/[（）()]/g, '')
  for (const sheetName of workbook.SheetNames) {
    const sheet = workbook.Sheets[sheetName]
    if (!sheet) continue
    const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: '' }).slice(0, 30)
    for (const row of rows) {
      const headers = (row ?? []).map(strip)
      const hasId = headers.some((header) => ['证件号码', '身份证号', '身份证'].includes(header))
      const hasAccount = headers.includes('个人账号')
      const hasBase = headers.some((header) => ['个人缴存基数', '缴存基数'].includes(header))
      if (hasId && hasAccount && hasBase) return true
    }
  }
  return false
}

function inspectSalaryWorkbook(workbook: XLSX.WorkBook): {
  hasSalaryHeader: boolean
  period?: { year: number; month: number }
  reason?: string
} {
  const periods = new Set<string>()
  let hasSalaryHeader = false
  let personnelRows = 0
  for (const sheetName of workbook.SheetNames) {
    const sheet = workbook.Sheets[sheetName]
    if (!sheet) continue
    const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: '' })
    const header = findSalaryHeaderRow(rows)
    if (!header) continue
    hasSalaryHeader = true
    const yearIndex = header.headers.indexOf('业务年度')
    const monthIndex = header.headers.indexOf('月份')
    const nameIndex = header.headers.indexOf('姓名')
    const idCardIndex = header.headers.indexOf('证件号码')
    for (const row of rows.slice(header.index + 1)) {
      if (!normalize(row?.[nameIndex]) || !normalize(row?.[idCardIndex])) continue
      personnelRows += 1
      const year = numberValue(row?.[yearIndex])
      const month = numberValue(row?.[monthIndex])
      if (!year || !month || month < 1 || month > 12) continue
      periods.add(`${year}-${month}`)
    }
  }
  if (!hasSalaryHeader) return { hasSalaryHeader: false }
  if (personnelRows === 0) {
    return { hasSalaryHeader: true, reason: '识别到工资明细表头，但没有有效人员数据' }
  }
  if (periods.size !== 1) {
    return {
      hasSalaryHeader: true,
      reason: periods.size > 1 ? `工资明细包含多个业务期间：${Array.from(periods).join('、')}` : '工资明细人员行缺少有效业务期间'
    }
  }
  const item = Array.from(periods)[0]
  if (!item) return { hasSalaryHeader: true, reason: '工资明细缺少业务期间' }
  const [year, month] = item.split('-').map(Number)
  return { hasSalaryHeader: true, period: { year, month } }
}

function isBeforePeriod(period: { year: number; month: number }, baseline: { year: number; month: number }): boolean {
  return period.year * 12 + period.month < baseline.year * 12 + baseline.month
}

function isBeforeCalendarMonth(period: { year: number; month: number }): boolean {
  const now = new Date()
  return isBeforePeriod(period, { year: now.getFullYear(), month: now.getMonth() + 1 })
}

type LocalCycleResolution =
  | { kind: 'period'; period: { year: number; month: number } }
  | { kind: 'empty' }
  | { kind: 'conflict'; reason: string }

async function resolveLocalSalaryCycleForDownload(): Promise<LocalCycleResolution> {
  try {
    const { resolveCurrentSalaryPeriod } = await import('./localSalaryCycle')
    const period = await resolveCurrentSalaryPeriod()
    return { kind: 'period', period }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (/同时存在多个月份|无效的业务年度或月份|状态异常/.test(message)) {
      return { kind: 'conflict', reason: message }
    }
    if (/没有数据|no such table|Cannot find module|Cannot read properties|getPath|not a function/i.test(message)) {
      return { kind: 'empty' }
    }
    return { kind: 'conflict', reason: message }
  }
}

/**
 * 只依据工作簿 sheet、表头与数据期间判别一体化下载表；文件名仅用于最终保存，不参与路由。
 */
export async function classifyPortalDownloadWorkbook(filePath: string): Promise<PortalDownloadWorkbookClassification> {
  let workbook: XLSX.WorkBook
  try {
    workbook = (await readExternalWorkbook(filePath, { cellDates: false, type: 'buffer' }))
  } catch (error) {
    return {
      kind: 'unknown',
      reason: `工作簿无法读取：${error instanceof Error ? error.message : String(error)}`,
      sheetNames: []
    }
  }

  if (classifyBudgetWorkbook(workbook)) {
    return {
      kind: 'budget-personnel',
      reason: '识别到预算人员信息五张固定业务表及证件/姓名表头',
      sheetNames: workbook.SheetNames
    }
  }

  if (classifyHousingAccountWorkbook(workbook)) {
    return {
      kind: 'housing-account',
      reason: '识别到公积金个人信息表（证件号码/个人账号/个人缴存基数）',
      sheetNames: workbook.SheetNames
    }
  }

  const salary = inspectSalaryWorkbook(workbook)
  if (salary.period) {
    const localCycle = await resolveLocalSalaryCycleForDownload()
    if (localCycle.kind === 'conflict') {
      return {
        kind: 'unknown',
        reason: `本地三张工资表期间存在冲突，需人工核实，未自动导入：${localCycle.reason}`,
        period: salary.period,
        sheetNames: workbook.SheetNames
      }
    }
    const isHistory = localCycle.kind === 'period'
      ? isBeforePeriod(salary.period, localCycle.period)
      : isBeforeCalendarMonth(salary.period)
    return {
      kind: isHistory ? 'history-salary' : 'salary-current',
      reason: localCycle.kind === 'period'
        ? `识别到一体化工资明细表头，业务期间为 ${salary.period.year}年${salary.period.month}月（当前本地在办期间：${localCycle.period.year}年${localCycle.period.month}月）`
        : `识别到一体化工资明细表头，业务期间为 ${salary.period.year}年${salary.period.month}月`,
      period: salary.period,
      sheetNames: workbook.SheetNames
    }
  }
  if (salary.hasSalaryHeader) {
    return {
      kind: 'unknown',
      reason: salary.reason || '工资明细结构不完整，未自动入库',
      sheetNames: workbook.SheetNames
    }
  }

  // 普通导入表也必须通过已有的内容推断后才能交给监听器。不能因为它“像个 Excel”
  // 就放进正式目录，否则监听器会把未知文件当成工资导入失败来处理。
  let inferred: Awaited<ReturnType<typeof inferWorksheet>>
  try {
    inferred = (await inferWorksheet(filePath))
  } catch (error) {
    return {
      kind: 'unknown',
      reason: `普通工作表内容识别失败：${error instanceof Error ? error.message : String(error)}`,
      sheetNames: workbook.SheetNames
    }
  }
  if (inferred.worksheet) {
    return {
      kind: 'worksheet-import',
      reason: `按工作表表头识别为“${inferred.worksheet.name}”`,
      sheetNames: workbook.SheetNames
    }
  }

  return {
    kind: 'unknown',
    reason: `未识别为预算、工资或已知导入表：${inferred.reason || '表头结构不匹配'}`,
    sheetNames: workbook.SheetNames
  }
}
