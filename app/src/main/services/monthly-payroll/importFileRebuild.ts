import { existsSync, mkdirSync } from 'node:fs'
import { extname, join } from 'node:path'
import type {
  MonthlyPayrollImportFileItem,
  MonthlyPayrollImportFileKind,
  MonthlyPayrollImportFileResult,
  MonthlyPayrollReportResult,
  MonthlyPayrollReportSheet,
  MonthlyPayrollRun
} from '../../../shared/types'

export type {
  MonthlyPayrollImportFileItem,
  MonthlyPayrollImportFileKind,
  MonthlyPayrollImportFileResult
}
import { getSalaryPeriodOutputPath } from '../../config/paths'
import { getDatabase, run } from '../../db/connection'
import { writeWorkbook } from './monthlyPayrollWorkbookUtils'
import { writeSalaryImportWorkbookSheets } from './salaryImportWorkbook'
import { RETIRED_BACKPAY_SHEET_NAME } from './retiredBackpaySheet'

/**
 * 一体化导入文件的"按需重出"。
 *
 * 统一同步只搬数据库行：monthly_payroll_runs 的 report_snapshot（整套报表 JSON）会过去，
 * 但四个 *_path 列被列策略排除、文件本身也不在同步包里。于是另一台机器同步到一条月结记录后
 * 能看报表、却推不了一体化（推送链路每一步都以磁盘文件为起点）。
 *
 * 这里做的就是把快照重新落成那四个文件：
 *   - 保险导入 / 凭证 / 补发工资：直接取快照 sheets，与首次生成同一段 writeWorkbook；
 *   - 工资导入：取快照里的 salaryImportSheets 素材，与首次生成同一段 writeSalaryImportWorkbookSheets。
 *
 * 落到本机 工资数据\<YYYY-MM>\，重名加 (n) 不覆盖。本机已有且文件还在的直接复用，不重复写盘。
 */

const KIND_LABELS: Record<MonthlyPayrollImportFileKind, string> = {
  insurance: '保险导入',
  voucher: '凭证',
  backpay: '补发工资',
  salary: '工资导入',
  retiredSalary: '退休房补变动',
  retiredBackpay: '退休补发'
}

const PATH_COLUMNS: Record<MonthlyPayrollImportFileKind, string> = {
  insurance: 'insurance_import_path',
  voucher: 'voucher_import_path',
  backpay: 'payroll_backpay_path',
  salary: 'salary_import_path',
  retiredSalary: 'retired_salary_import_path',
  retiredBackpay: 'retired_backpay_path'
}

const 工资类别查找表: MonthlyPayrollReportSheet = {
  name: '工资类别',
  columns: ['A'],
  showColumnHeader: false,
  rows: [['行政'], ['事业'], ['行政离休'], ['行政退休'], ['事业离休'], ['事业退休'], ['司法']]
}

export async function rebuildMonthlyPayrollImportFiles(
  payrollRun: MonthlyPayrollRun,
  snapshot: MonthlyPayrollReportResult | null | undefined
): Promise<MonthlyPayrollImportFileResult> {
  const outputDir = getSalaryPeriodOutputPath(payrollRun.year, payrollRun.month)
  const stamp = buildStamp(payrollRun)
  const items: MonthlyPayrollImportFileItem[] = []
  const rebuiltPaths: Partial<Record<MonthlyPayrollImportFileKind, string>> = {}

  let createdDir = false
  const ensureDir = (): void => {
    if (createdDir) return
    mkdirSync(outputDir, { recursive: true })
    createdDir = true
  }

  const handle = (
    kind: MonthlyPayrollImportFileKind,
    existingPath: string | null | undefined,
    write: ((filePath: string) => void) | null,
    unavailableReason: string
  ): void => {
    const label = KIND_LABELS[kind]
    if (existingPath && existsSync(existingPath)) {
      items.push({ kind, label, outcome: 'reused', path: existingPath })
      return
    }
    if (!write) {
      items.push({ kind, label, outcome: 'unavailable', reason: unavailableReason })
      return
    }
    ensureDir()
    const extension = existingPath ? extname(existingPath) : defaultExtension(kind)
    const filePath = uniquePath(outputDir, `${label}_${stamp}`, extension || defaultExtension(kind))
    write(filePath)
    rebuiltPaths[kind] = filePath
    items.push({ kind, label, outcome: 'rebuilt', path: filePath })
  }

  const sheetOf = (name: string): MonthlyPayrollReportSheet | undefined =>
    snapshot?.sheets?.find((sheet) => sheet.name === name)

  const insuranceSheet = sheetOf('保险导入')
  handle(
    'insurance',
    payrollRun.insuranceImportPath,
    insuranceSheet ? (filePath) => writeWorkbook(filePath, [{ ...insuranceSheet, name: 'Sheet1' }]) : null,
    snapshot ? '本次月结没有社保数据，未生成保险导入' : '该记录没有报表快照，无法重出'
  )

  const voucherSheet = sheetOf('凭证')
  handle(
    'voucher',
    payrollRun.voucherImportPath,
    voucherSheet ? (filePath) => writeWorkbook(filePath, [voucherSheet]) : null,
    snapshot ? '本次月结没有凭证表' : '该记录没有报表快照，无法重出'
  )

  const backpaySheet = sheetOf('补发工资')
  handle(
    'backpay',
    payrollRun.payrollBackpayPath,
    backpaySheet?.rows.length
      ? (filePath) => writeWorkbook(filePath, [backpaySheet, 工资类别查找表], 'xls')
      : null,
    snapshot ? '本次月结没有补发补扣数据' : '该记录没有报表快照，无法重出'
  )

  const salarySheets = snapshot?.salaryImportSheets
  handle(
    'salary',
    payrollRun.salaryImportPath,
    salarySheets?.length ? (filePath) => writeSalaryImportWorkbookSheets(filePath, salarySheets) : null,
    snapshot
      ? '该记录生成于旧版本，快照里没有工资导入素材；在本机重新生成月结即可补上'
      : '该记录没有报表快照，无法重出'
  )

  // 退休两个文件只在快照里有对应素材时才算"应有"；老记录没有就是没生成过，不报不可用。
  const retiredSalarySheets = snapshot?.retiredSalaryImportSheets
  if (retiredSalarySheets?.length || payrollRun.retiredSalaryImportPath) {
    handle(
      'retiredSalary',
      payrollRun.retiredSalaryImportPath,
      retiredSalarySheets?.length ? (filePath) => writeSalaryImportWorkbookSheets(filePath, retiredSalarySheets) : null,
      snapshot ? '快照里没有退休房补变动素材' : '该记录没有报表快照，无法重出'
    )
  }
  const retiredBackpaySheet = sheetOf(RETIRED_BACKPAY_SHEET_NAME)
  if (retiredBackpaySheet?.rows.length || payrollRun.retiredBackpayPath) {
    handle(
      'retiredBackpay',
      payrollRun.retiredBackpayPath,
      retiredBackpaySheet?.rows.length
        ? (filePath) => writeWorkbook(filePath, [{ ...retiredBackpaySheet, name: '补发工资' }, 工资类别查找表], 'xls')
        : null,
      snapshot ? '快照里没有退休补发明细' : '该记录没有报表快照，无法重出'
    )
  }

  await persistRebuiltPaths(payrollRun.id, rebuiltPaths)

  const rebuilt = items.filter((item) => item.outcome === 'rebuilt')
  const reused = items.filter((item) => item.outcome === 'reused')
  const unavailable = items.filter((item) => item.outcome === 'unavailable')
  const message = [
    rebuilt.length ? `已重出 ${rebuilt.map((item) => item.label).join('、')}` : '',
    reused.length ? `复用本机已有 ${reused.map((item) => item.label).join('、')}` : '',
    unavailable.length ? `${unavailable.map((item) => item.label).join('、')}不可用` : ''
  ]
    .filter(Boolean)
    .join('；') || '没有可重出的导入文件'

  const pathOf = (kind: MonthlyPayrollImportFileKind): string | undefined =>
    items.find((item) => item.kind === kind && item.path)?.path

  return {
    runId: payrollRun.id,
    outputDir,
    items,
    insuranceImportPath: pathOf('insurance'),
    voucherImportPath: pathOf('voucher'),
    payrollBackpayPath: pathOf('backpay'),
    salaryImportPath: pathOf('salary'),
    retiredSalaryImportPath: pathOf('retiredSalary'),
    retiredBackpayPath: pathOf('retiredBackpay'),
    message
  }
}

async function persistRebuiltPaths(
  runId: number,
  paths: Partial<Record<MonthlyPayrollImportFileKind, string>>
): Promise<void> {
  const entries = Object.entries(paths) as Array<[MonthlyPayrollImportFileKind, string]>
  if (!entries.length) return
  const database = await getDatabase()
  const assignments = entries.map(([kind]) => `${PATH_COLUMNS[kind]} = ?`).join(', ')
  await run(
    database,
    `UPDATE monthly_payroll_runs SET ${assignments} WHERE id = ?`,
    [...entries.map(([, filePath]) => filePath), runId]
  )
}

/** 归档名带上期间与记录号，跨机重出时不会跟对方机器上的同名文件混淆。 */
function buildStamp(payrollRun: MonthlyPayrollRun): string {
  return `${payrollRun.year}${String(payrollRun.month).padStart(2, '0')}_R${payrollRun.id}`
}

function defaultExtension(kind: MonthlyPayrollImportFileKind): string {
  return kind === 'insurance' || kind === 'voucher' ? '.xlsx' : '.xls'
}

function uniquePath(dir: string, stem: string, extension: string): string {
  const first = join(dir, `${stem}${extension}`)
  if (!existsSync(first)) return first
  for (let index = 1; index < 1000; index += 1) {
    const candidate = join(dir, `${stem}(${index})${extension}`)
    if (!existsSync(candidate)) return candidate
  }
  return join(dir, `${stem}(${Date.now()})${extension}`)
}
