import { readFileSync, existsSync } from 'node:fs'
import { basename } from 'node:path'
import * as XLSX from 'xlsx'
import { readWorkbookBuffer } from '../readExternalWorkbook'
import { all, getDatabase } from '../../db/connection'
import { assertInsideBusinessRoots } from '../../config/paths'
import { backpayRowKey, decideBackpayPushBlock } from '../../../shared/backpayPushLedger'
import type {
  BackpayPushFilePlan,
  MonthlyPayrollPushFileResult,
  MonthlyPayrollSalaryPushPlan,
  SalaryChangePushFile
} from '../../../shared/types'
import { readLastBusinessRestoreAt } from '../restoreMarker'
import { splitBackpayWorkbookBySalaryType } from './backpayPushWorkbook'
import { getMonthlyPayrollRunById, listPeriodPushFileResults, recordMonthlyPayrollPushFileResult } from './monthlyPayrollRuns'

export type { MonthlyPayrollSalaryPushPlan }

/**
 * 工资推送前的准备：按类别×批次拆分工资导入与退休变动文件、拆分补发并做防重复判断。
 *
 * 放在主进程做，是因为判断要看本期所有记录的推送结果和本机恢复标记，渲染层拿不到这些。
 */
export async function prepareMonthlyPayrollSalaryPush(
  runId: number,
  options?: { confirmRetryUnknownBackpay?: boolean }
): Promise<MonthlyPayrollSalaryPushPlan> {
  const payrollRun = await getMonthlyPayrollRunById(runId)
  if (!payrollRun) throw new Error('未找到该工资报账记录')
  const warnings: string[] = []

  const salaryFiles = payrollRun.salaryImportPath
    ? await splitSalaryChangeWorkbook(payrollRun.salaryImportPath, '工资导入', '001', warnings)
    : []
  const retiredSalaryFiles = payrollRun.retiredSalaryImportPath
    ? await splitSalaryChangeWorkbook(payrollRun.retiredSalaryImportPath, '退休房补变动', '', warnings)
    : []

  const rawPeriodResults = await listPeriodPushFileResults(payrollRun.year, payrollRun.month)
  const periodResults = options?.confirmRetryUnknownBackpay
    ? rawPeriodResults.filter(
        (item) => !((item.kind === 'backpay' || item.kind === 'retired-backpay') && item.outcome === 'unknown')
      )
    : rawPeriodResults
  const lastRestoreAt = readLastBusinessRestoreAt()
  const legacyPushedWithoutRecords = await hasLegacySalaryPush(payrollRun.year, payrollRun.month)
  const backpayFiles: BackpayPushFilePlan[] = []
  const sources: Array<{ path: string | null; kind: BackpayPushFilePlan['kind'] }> = [
    { path: payrollRun.payrollBackpayPath, kind: 'backpay' },
    { path: payrollRun.retiredBackpayPath, kind: 'retired-backpay' }
  ]
  for (const source of sources) {
    if (!source.path) continue
    const files = await splitBackpayWorkbookBySalaryType(source.path)
    for (const file of files) {
      let rowKeys: string[] = []
      let blockedReason: string | undefined
      try {
        rowKeys = await readBackpayRowKeys(file.base64)
      } catch (error) {
        blockedReason = `补发文件无法读取，不能判断是否重复，未自动上传：${error instanceof Error ? error.message : String(error)}`
      }
      if (!blockedReason && !rowKeys.length) {
        blockedReason = '补发文件没有可识别的明细行，未自动上传'
      }
      blockedReason ??= decideBackpayPushBlock({
        rowKeys,
        periodResults,
        period: { year: payrollRun.year, month: payrollRun.month },
        lastRestoreAt,
        legacyPushedWithoutRecords
      })
      backpayFiles.push({ ...file, kind: source.kind, rowKeys, blockedReason })
    }
  }
  return { salaryFiles, retiredSalaryFiles, backpayFiles, warnings }
}

export async function recordSalaryPushFileResult(runId: number, result: MonthlyPayrollPushFileResult): Promise<void> {
  await recordMonthlyPayrollPushFileResult(runId, result)
}

/** 本期有「工资」推送成功（或因重新生成转为需重推）、却没有任何逐文件结果的记录：升级前推的。 */
async function hasLegacySalaryPush(year: number, month: number): Promise<boolean> {
  const database = await getDatabase()
  const rows = await all<{ count: number }>(
    database,
    `SELECT COUNT(*) AS count FROM monthly_payroll_runs
      WHERE year = ? AND month = ?
        AND salary_push_status IN ('success', 'needs-repush')
        AND COALESCE(TRIM(push_file_results), '') IN ('', '[]')`,
    [year, month]
  )
  return Number(rows[0]?.count ?? 0) > 0
}

async function readBackpayRowKeys(base64: string): Promise<string[]> {
  const workbook = await readWorkbookBuffer(base64, { type: 'base64' })
  const sheetName = workbook.SheetNames.find((name) => name === '补发工资') ?? workbook.SheetNames[0]
  const sheet = sheetName ? workbook.Sheets[sheetName] : undefined
  if (!sheet) return []
  const rows = XLSX.utils.sheet_to_json<Array<string | number>>(sheet, { header: 1, defval: '', blankrows: false })
  return rows
    .slice(1)
    .map((row) => backpayRowKey(row))
    .filter(Boolean)
}

/** 数据表名：工资类别编码（001 批次），或「类别编码-批次编码」（其他批次）。其余是参照表。 */
export function isSalaryChangeDataSheetName(name: string): boolean {
  return /^\d{3}(-\d{3})?$/.test(name)
}

/**
 * 工资变动工作簿按数据表拆开：每份一个工资类别 × 一个批次，带齐参照表，工作表名改回类别编码
 * （一体化按表名认类别）。同一份文件里只有一张数据表且名字就是类别编码时原样上传，免得改动字节。
 *
 * 批次编码取表内「工资批次编码」列，必须唯一。工资表模式的老文件按固定版式第 9 列兜底；
 * 在职文件都取不到时沿用模板行的 001（与改动前一致），退休文件取不到就停。
 */
async function splitSalaryChangeWorkbook(
  filePath: string,
  label: string,
  fallbackBatchCode: string,
  warnings: string[]
): Promise<SalaryChangePushFile[]> {
  assertInsideBusinessRoots(filePath, label + '文件')
  if (!existsSync(filePath)) {
    warnings.push(`${label}文件不存在：${filePath}，请先重出导入文件`)
    return []
  }
  const buffer = readFileSync(filePath)
  const workbook = XLSX.read(buffer, { type: 'buffer' })
  const dataSheets = workbook.SheetNames.filter(isSalaryChangeDataSheetName)
  const lookupSheets = workbook.SheetNames.filter((name) => !isSalaryChangeDataSheetName(name))
  const result: SalaryChangePushFile[] = []
  for (const sheetName of dataSheets) {
    const rows = XLSX.utils.sheet_to_json<Array<string | number>>(workbook.Sheets[sheetName], {
      header: 1,
      defval: '',
      blankrows: false
    })
    const header = rows[0] ?? []
    let batchIndex = header.findIndex((cell) => String(cell).replace(/[\s*＊]/g, '') === '工资批次编码')
    if (batchIndex < 0 && header.length > 8) batchIndex = 8
    const batchCodes = new Set(
      rows.slice(1).map((row) => String(row[batchIndex] ?? '').trim()).filter((value) => /^\d{3}$/.test(value))
    )
    const suffix = /-(\d{3})$/.exec(sheetName)?.[1]
    if (!batchCodes.size) {
      if (suffix) batchCodes.add(suffix)
      else if (fallbackBatchCode) batchCodes.add(fallbackBatchCode)
    }
    if (batchCodes.size !== 1 || (suffix && !batchCodes.has(suffix))) {
      warnings.push(`${label} ${sheetName}：工资批次编码缺失或不唯一（${[...batchCodes].join('、') || '空'}），未推送，请人工处理`)
      continue
    }
    const categoryCode = sheetName.slice(0, 3)
    let base64: string
    const untouched = dataSheets.length === 1 && sheetName === categoryCode
    if (untouched) {
      base64 = buffer.toString('base64')
    } else {
      const out = XLSX.utils.book_new()
      XLSX.utils.book_append_sheet(out, workbook.Sheets[sheetName], categoryCode)
      for (const name of lookupSheets) XLSX.utils.book_append_sheet(out, workbook.Sheets[name], name)
      base64 = XLSX.write(out, { bookType: 'xls', type: 'base64' }) as string
    }
    const fileName = untouched
      ? basename(filePath)
      : basename(filePath).replace(/(\.[^.]+)?$/, (ext) => `_${sheetName}${ext || '.xls'}`)
    result.push({
      filePath,
      fileName,
      base64,
      size: Math.floor((base64.length * 3) / 4),
      salaryType: sheetName,
      rowCount: Math.max(0, rows.length - 1),
      batchCode: [...batchCodes][0]
    })
  }
  return result
}
