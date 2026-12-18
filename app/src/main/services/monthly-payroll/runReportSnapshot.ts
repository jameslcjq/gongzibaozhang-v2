import { existsSync } from 'node:fs'
import * as XLSX from 'xlsx'
import { all, getDatabase, run } from '../../db/connection'
import { preserveInsuranceResults } from '../insuranceFinalResults'
import { readExternalWorkbook } from '../readExternalWorkbook'
import { readMonthlyPayrollPrintSettings } from '../printSettings'
import { getReportPrintProfile } from '../../../shared/reportPrintSettings'
import { normalizeSalaryPrintPaper } from '../../../shared/salaryPrintPaper'
import { findMonthlyPayrollArchivedSourcePaths } from '../../../shared/monthlyPayrollArchiveNaming'
import type {
  MonthlyPayrollReportResult,
  MonthlyPayrollReportSheet,
  MonthlyPayrollRun,
  MonthlyPayrollVoucherPageCounts
} from '../../../shared/types'
import { getCachedSalaryPrintSummary } from './salaryPrintPageCache'
import {
  applyVoucherPageCounts,
  countRetiredHousingPrintPages as countRetiredHousingPrintPagesBase,
  VOUCHER_ATTACHMENT_PAGES_COLUMN
} from './voucherPageCounts'
import { mapRunRow } from './runRowMapper'
import { text } from './monthlyPayrollUtils'


export async function getMonthlyPayrollRunReport(
  id: number
): Promise<MonthlyPayrollReportResult | null> {
  const database = await getDatabase()
  const rows = await all<Record<string, unknown>>(
    database,
    `SELECT * FROM monthly_payroll_runs WHERE id = ? LIMIT 1`,
    [id]
  )
  const payrollRun = rows[0] ? mapRunRow(rows[0]) : null
  if (!payrollRun) return null
  if (payrollRun.reportSnapshot) {
    return ensureReportSnapshotVoucherPages(payrollRun, payrollRun.reportSnapshot)
  }

  const sheets = (await loadHistoryExportSheets(payrollRun))
  if (sheets.length === 0) return null
  return {
    ok: true,
    message: '该历史记录没有完整报表快照，已从已导出的文件恢复可查看表格',
    insuranceImportPath: payrollRun.insuranceImportPath ?? undefined,
    salaryImportPath: payrollRun.salaryImportPath ?? undefined,
    payrollBackpayPath: payrollRun.payrollBackpayPath ?? undefined,
    voucherImportPath: payrollRun.voucherImportPath ?? undefined,
    retiredSalaryImportPath: payrollRun.retiredSalaryImportPath ?? undefined,
    retiredBackpayPath: payrollRun.retiredBackpayPath ?? undefined,
    sheets
  }
}


async function loadHistoryExportSheets(run: MonthlyPayrollRun): Promise<MonthlyPayrollReportSheet[]> {
  const sheets: MonthlyPayrollReportSheet[] = []
  if (run.voucherImportPath) sheets.push(...(await readExportWorkbookSheets(run.voucherImportPath, '凭证')))
  if (run.insuranceImportPath) sheets.push(...(await readExportWorkbookSheets(run.insuranceImportPath, '保险导入')))
  if (run.salaryImportPath) sheets.push(...(await readExportWorkbookSheets(run.salaryImportPath, '工资导入')))
  if (run.payrollBackpayPath) sheets.push(...(await readExportWorkbookSheets(run.payrollBackpayPath, '补发工资')))
  if (run.retiredSalaryImportPath) sheets.push(...(await readExportWorkbookSheets(run.retiredSalaryImportPath, '退休房补变动')))
  if (run.retiredBackpayPath) sheets.push(...(await readExportWorkbookSheets(run.retiredBackpayPath, '退休补发')))
  return sheets
}


async function ensureReportSnapshotVoucherPages(
  payrollRun: MonthlyPayrollRun,
  snapshot: MonthlyPayrollReportResult
): Promise<MonthlyPayrollReportResult> {
  const normalizedSnapshot: MonthlyPayrollReportResult = {
    ...snapshot,
    insuranceImportPath: snapshot.insuranceImportPath ?? payrollRun.insuranceImportPath ?? undefined,
    salaryImportPath: snapshot.salaryImportPath ?? payrollRun.salaryImportPath ?? undefined,
    payrollBackpayPath: snapshot.payrollBackpayPath ?? payrollRun.payrollBackpayPath ?? undefined,
    voucherImportPath: snapshot.voucherImportPath ?? payrollRun.voucherImportPath ?? undefined,
    retiredSalaryImportPath: snapshot.retiredSalaryImportPath ?? payrollRun.retiredSalaryImportPath ?? undefined,
    retiredBackpayPath: snapshot.retiredBackpayPath ?? payrollRun.retiredBackpayPath ?? undefined
  }
  if (normalizedSnapshot.voucherPageCounts && hasVoucherPageColumn(normalizedSnapshot.sheets)) {
    return normalizedSnapshot
  }
  const sheets = normalizedSnapshot.sheets.map((sheet) => ({
    ...sheet,
    columns: [...sheet.columns],
    rows: sheet.rows.map((row) => [...row])
  }))
  const voucherPageCounts = await buildSnapshotVoucherPageCounts(payrollRun, sheets)
  applyVoucherPageCounts(sheets, voucherPageCounts)
  const nextSnapshot: MonthlyPayrollReportResult = {
    ...normalizedSnapshot,
    voucherPageCounts,
    sheets
  }
  await saveReportSnapshot(payrollRun.id, nextSnapshot)
  return nextSnapshot
}


function hasVoucherPageColumn(sheets: MonthlyPayrollReportSheet[]): boolean {
  const sheet = sheets.find((item) => item.name === '报销凭证')
  return Boolean(sheet?.columns.includes(VOUCHER_ATTACHMENT_PAGES_COLUMN))
}


async function buildSnapshotVoucherPageCounts(
  payrollRun: MonthlyPayrollRun,
  sheets: MonthlyPayrollReportSheet[]
): Promise<MonthlyPayrollVoucherPageCounts> {
  let salaryWorkbookPages = 0
  let survivorWorkbookPages = 0
  if (payrollRun.sourceSalaryPath || payrollRun.dataSourceMode === 'integrated') {
    try {
      const printSettings = await readMonthlyPayrollPrintSettings()
      const paper = normalizeSalaryPrintPaper(printSettings.salaryPaper)
      const summary = await getCachedSalaryPrintSummary({
        salaryWorkbookPath: payrollRun.sourceSalaryPath ?? '',
        integratedPeriod: payrollRun.dataSourceMode === 'integrated' ? { year: payrollRun.year, month: payrollRun.month } : undefined,
        salaryWorkbookFallbackPaths: archivedSalaryWorkbookPaths(payrollRun),
        taxWorkbookPath: payrollRun.sourceTaxPath ?? undefined,
        taxWorkbookFallbackPaths: archivedTaxWorkbookPaths(payrollRun),
        paper,
        printProfiles: {
          salary: getReportPrintProfile(printSettings, 'salary', paper),
          survivor: getReportPrintProfile(printSettings, 'survivor', paper)
        }
      })
      salaryWorkbookPages = summary.items.filter((item) => ['工资表', '在职工资', '退休工资'].includes(item.label))
        .reduce((sum, item) => sum + item.pages, 0)
      survivorWorkbookPages = summary.items
        .filter((item) => ['遗补', '其他工资'].includes(item.label))
        .reduce((sum, item) => sum + item.pages, 0)
    } catch (error) {
      console.warn('历史报表补写工资表页数失败：', error)
    }
  }
  const retiredHousingPages = await countRetiredHousingPrintPages(sheets)
  return {
    insuranceAttachmentPages: INSURANCE_VOUCHER_ATTACHMENT_PAGES,
    salaryWorkbookPages,
    survivorWorkbookPages,
    retiredHousingPages,
    salaryAttachmentPages: salaryWorkbookPages + survivorWorkbookPages + retiredHousingPages
  }
}


function archivedSalaryWorkbookPaths(payrollRun: MonthlyPayrollRun): string[] {
  return findMonthlyPayrollArchivedSourcePaths(
    payrollRun.archiveManifest,
    payrollRun.sourceSalaryPath,
    ['写入个税工资表', '工资表']
  )
}


function archivedTaxWorkbookPaths(payrollRun: MonthlyPayrollRun): string[] {
  return findMonthlyPayrollArchivedSourcePaths(
    payrollRun.archiveManifest,
    payrollRun.sourceTaxPath,
    ['个税']
  )
}


async function countRetiredHousingPrintPages(sheets: MonthlyPayrollReportSheet[]): Promise<number> {
  return countRetiredHousingPrintPagesBase(sheets, '历史报表按实际渲染统计退休房补页数失败，退回行数估算：')
}


async function saveReportSnapshot(id: number, snapshot: MonthlyPayrollReportResult): Promise<void> {
  const database = await getDatabase()
  const current = await all<{ report_snapshot: string }>(database, 'SELECT report_snapshot FROM monthly_payroll_runs WHERE id=?', [id])
  await run(database, `UPDATE monthly_payroll_runs SET report_snapshot = ? WHERE id = ?`, [
    preserveInsuranceResults(current[0]?.report_snapshot, snapshot),
    id
  ])
}


async function readExportWorkbookSheets(filePath: string, fallbackName: string): Promise<MonthlyPayrollReportSheet[]> {
  if (!existsSync(filePath)) return []
  try {
    const workbook = (await readExternalWorkbook(filePath, { cellDates: false }))
    return workbook.SheetNames.flatMap((name, index) => {
      const worksheet = workbook.Sheets[name]
      if (!worksheet) return []
      const rows = XLSX.utils.sheet_to_json<Array<string | number>>(worksheet, {
        header: 1,
        defval: '',
        raw: false
      })
      if (rows.length === 0) return []
      const columns = rows[0].map((cell, columnIndex) => text(cell) || columnLabel(columnIndex))
      return [{
        name: index === 0 ? fallbackName : name,
        columns,
        rows: rows.slice(1).map((row) => row.map((cell) => {
          const value = text(cell)
          const numberText = value.replace(/,/g, '')
          return /^-?\d+(\.\d+)?$/.test(numberText) ? Number(numberText) : value
        }))
      }]
    })
  } catch {
    return []
  }
}


// 与 monthlyPayroll.ts 保持一致：保险凭证固定附件页数用于历史快照重建。
const INSURANCE_VOUCHER_ATTACHMENT_PAGES = 7


function columnLabel(index: number): string {
  let label = ''
  let current = index + 1
  while (current > 0) {
    const remainder = (current - 1) % 26
    label = String.fromCharCode(65 + remainder) + label
    current = Math.floor((current - 1) / 26)
  }
  return label
}
