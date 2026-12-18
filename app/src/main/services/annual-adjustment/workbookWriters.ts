import { assertDevelopmentExternalAction, isIsolatedDevelopment, assertNoPathAliases } from '../../config/developmentIsolation'
import { assertDevelopmentFilePath, developmentCheckedPath } from '../../config/developmentIsolation'
import { readExternalWorkbook } from '../readExternalWorkbook'
import { app } from 'electron'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, lstatSync, existsSync, mkdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, extname, join } from 'node:path'
import { tmpdir } from 'node:os'
import * as XLSX from 'xlsx'
import { all, getDatabase, refreshAllPersonnelStatuses, run, runWithLastId } from '../../db/connection'
import { getWorksheetLocalColumns, quoteIdentifier } from '../../db/schema'
import { readUnitSettings } from '../unitSettings'
import { getWorksheetByName, tableNameOf } from '../worksheetTable'
import { getDataPath, getUniqueDataOutputPath } from '../../config/paths'
import { readMonthlyPayrollSettings } from '../monthly-payroll/monthlyPayrollSettings'
import {
  applyIntegratedComputedFieldsForUpdate,
  applyIntegratedComputedFieldsToRows
} from '../monthly-payroll/integratedPayrollRules'
import { activeBackpayAdjustmentTotals } from '../monthly-payroll/salaryBackpayAdjustments'
import { resolveCurrentSalaryPeriod } from '../localSalaryCycle'
import { historyUnitKey } from '../historySalary'
import type { PayrollPerson, SalarySummary } from '../monthly-payroll/monthlyPayrollTypes'
import type { SalaryPeriod } from '../../../shared/salaryPeriod'
import { resolvePersonalTaxHousingFund } from '../annualAdjustmentHousingFund'
import { invalidateWorksheetPayrollRuns } from '../monthly-payroll/invalidateWorksheetPayrollRuns'
import type {
  AnnualAdjustmentPreviewInput,
  AnnualAdjustmentSourceRow,
  AnnualIntegratedChangePreview,
  SocialBaseBatchSelection,
  SocialBaseChangeRow,
  SocialBaseManualChange,
  SocialBasePreviewInput,
  UnitSettings,
  WorksheetRecordValue
} from '../../../shared/types'
import { readSocialBaseTargetSnapshot } from '../payrollWriteSnapshot'
import type { AnnualHousingAccountRow, AnnualSalaryRow, AnnualSourcePerson, ChangeDetailContext, HousingDeclarationWriteResult, PersonalTaxRow, SocialInsuranceBaseRow } from './types'
import { CHANGE_DETAIL_REMARK_OPTIONS, CHANGE_DETAIL_SALARY_BATCHES, CHANGE_DETAIL_SALARY_TYPES, SALARY_FIXED_COLUMNS, SOCIAL_BASE_INSURANCE_HEADERS, TAX_HEADERS } from './types'
import { normalizeIdCard, num, roundMoney, roundWholeMoney, safeFileStem, text } from './utils'
import { canFillTemplateViaExcel, fillTemplateViaExcel, buildWriteHousingDeclarationTemplateScript, buildWritePersonalTaxTemplateScript, buildWriteSalaryScript, buildWriteSocialBaseTemplateScript, runPowerShellScript } from './excelComTemplates'
import { existsForRead, findColumnNearby, findHeaderColumn, findWorksheetHeader, resolveBuiltinTemplatePath, sheetToRows } from './annualSources'



export async function writePersonalTaxWorkbook(
  filePath: string,
  templateWorkbookPath: string | undefined,
  rows: PersonalTaxRow[]
): Promise<void> {
  if (canFillTemplateViaExcel(templateWorkbookPath)) {
    await fillTemplateViaExcel(
      (dataPath) =>
        buildWritePersonalTaxTemplateScript({ templateWorkbookPath, outputPath: filePath, dataPath }),
      rows,
      '写入个税导入模板失败'
    )
    return
  }

  const workbook = templateWorkbookPath && existsForRead(templateWorkbookPath)
    ? (await readWorkbookFromFile(templateWorkbookPath))
    : XLSX.utils.book_new()

  const sheetName = workbook.SheetNames.includes('正常工资薪金收入')
    ? '正常工资薪金收入'
    : workbook.SheetNames[0] || '正常工资薪金收入'

  const dataRows = rows.map((row) => [
      '',
      row.name,
      '居民身份证',
      row.idCard,
      row.income,
      0,
      row.pension,
      row.medical,
      row.unemployment,
      row.housing,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      row.annuity,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      ''
    ])

  let sheet = workbook.Sheets[sheetName]
  if (!sheet) {
    sheet = XLSX.utils.aoa_to_sheet([TAX_HEADERS])
    sheet['!cols'] = TAX_HEADERS.map((header) => ({ wch: Math.max(12, header.length + 4) }))
    workbook.Sheets[sheetName] = sheet
  } else {
    writeRowValues(sheet, 0, TAX_HEADERS)
    clearSheetRange(sheet, 1, 0, getSheetLastRow(sheet), TAX_HEADERS.length - 1)
  }
  dataRows.forEach((row, index) => writeRowValues(sheet, index + 1, row))
  setSheetRef(sheet, Math.max(getSheetLastRow(sheet), rows.length), Math.max(getSheetLastColumn(sheet), TAX_HEADERS.length - 1))
  if (!workbook.SheetNames.includes(sheetName)) workbook.SheetNames.unshift(sheetName)
  if (!workbook.SheetNames.includes('填表说明')) {
    const instruction = XLSX.utils.aoa_to_sheet([
      ['注意事项：模板中带 * 的栏目为必填项，导入时不能为空。'],
      ['证照类型填写范围'],
      ['居民身份证']
    ])
    XLSX.utils.book_append_sheet(workbook, instruction, '填表说明')
  }

  writeWorkbook(filePath, workbook, 'xls')
}



export async function writeSocialInsuranceBaseWorkbook(
  filePath: string,
  templateWorkbookPath: string | undefined,
  rows: SocialInsuranceBaseRow[]
): Promise<void> {
  if (canFillTemplateViaExcel(templateWorkbookPath)) {
    await fillTemplateViaExcel(
      (dataPath) =>
        buildWriteSocialBaseTemplateScript({ templateWorkbookPath, outputPath: filePath, dataPath }),
      rows,
      '写入社保基数模板失败'
    )
    return
  }

  const rowsData: Array<Array<string | number>> = [
    ['单位社保费缴费工资年度申报', '', '', '', '', '', '', '', '', '', ''],
    ['*缴费人识别号：', '', '', '', ...SOCIAL_BASE_INSURANCE_HEADERS],
    ['*姓名', '*身份证件类型代码', '*身份证件号码', '分组', ...SOCIAL_BASE_INSURANCE_HEADERS.map(() => '缴费工资')],
    ...rows.map((row) => [
      row.name,
      '201',
      row.idCard,
      '',
      row.base,
      row.base,
      row.base,
      row.base,
      row.base,
      row.base,
      row.base
    ])
  ]
  const workbook = templateWorkbookPath && existsForRead(templateWorkbookPath)
    ? (await readWorkbookFromFile(templateWorkbookPath))
    : XLSX.utils.book_new()
  const sheetName = workbook.SheetNames.includes('缴费工资申报数据')
    ? '缴费工资申报数据'
    : workbook.SheetNames[0] || '缴费工资申报数据'
  let sheet = workbook.Sheets[sheetName]
  if (!sheet) {
    sheet = XLSX.utils.aoa_to_sheet(rowsData.slice(0, 3))
    sheet['!merges'] = [
      { s: { r: 0, c: 0 }, e: { r: 0, c: 3 } },
      { s: { r: 1, c: 1 }, e: { r: 1, c: 3 } }
    ]
    sheet['!cols'] = Array.from({ length: 11 }, () => ({ wch: 20 }))
    workbook.Sheets[sheetName] = sheet
  }
  rowsData.slice(0, 3).forEach((row, index) => writeRowValues(sheet, index, row))
  clearSheetRange(sheet, 3, 0, getSheetLastRow(sheet), 10)
  rowsData.slice(3).forEach((row, index) => writeRowValues(sheet, index + 3, row))
  setSheetRef(sheet, Math.max(getSheetLastRow(sheet), rows.length + 2), Math.max(getSheetLastColumn(sheet), 10))
  if (!workbook.SheetNames.includes(sheetName)) workbook.SheetNames.unshift(sheetName)
  if (!workbook.SheetNames.includes('填表说明')) {
    const instruction = XLSX.utils.aoa_to_sheet([
      ['1、简要说明'],
      ['按照该模板标准将员工工资信息编辑好，将该模板导入系统后即可申报。'],
      ['身份证件类型默认居民身份证代码 201。']
    ])
    XLSX.utils.book_append_sheet(workbook, instruction, '填表说明')
  }
  writeWorkbook(filePath, workbook, 'xlsx')
}




export async function writeHousingDeclarationWorkbook(input: {
  outputPath?: string
  outputDir: string
  stamp: string
  unitName: string
  templateWorkbookPath?: string
  salaryRows: AnnualSalaryRow[]
  housingByIdCard: Map<string, AnnualHousingAccountRow>
}): Promise<HousingDeclarationWriteResult> {
  const headerRows: Array<Array<string | number>> = [
    ['缴存基数调整列表', '', '', '', '', '', '', '', ''],
    ['证件号码', '姓名', '调整前缴存基数', '调整后缴存基数', '调整后单位月缴存额', '调整后个人月缴存额', '调整后月缴存额', '调整后住房补贴月缴存额', '个人账号']
  ]
  const dataRows = input.salaryRows.map((row) => {
    const matched = input.housingByIdCard.get(row.idCard)
    const amount = roundWholeMoney(row.housing)
    return {
      rowNumber: row.rowNumber,
      idCard: row.idCard,
      name: row.name,
      account: matched?.account ?? '',
      hasAccount: Boolean(matched?.account),
      beforeBase: matched?.base ?? 0,
      afterBase: amount ? roundMoney(amount / 0.12) : 0,
      unitAmount: amount,
      personalAmount: amount,
      monthlyAmount: roundMoney(amount * 2),
      housingAllowance: 0
    }
  })
  const missing = dataRows
    .filter((row) => !row.hasAccount)
    .map((row) => `第 ${row.rowNumber} 行 | 姓名：${row.name} | 证件号码：${row.idCard}`)
  const amountTotal = dataRows.reduce((total, row) => roundMoney(total + row.unitAmount), 0)

  const workbookPath = input.outputPath ?? getUniqueDataOutputPath(
    `${safeFileStem(input.unitName || '公积金申报')}_公积金申报_${input.stamp}.xls`
  )

  assertDevelopmentFilePath(workbookPath)
  if (canFillTemplateViaExcel(input.templateWorkbookPath)) {
    await fillTemplateViaExcel(
      (dataPath) =>
        buildWriteHousingDeclarationTemplateScript({
          templateWorkbookPath: input.templateWorkbookPath as string,
          outputPath: workbookPath,
          dataPath
        }),
      dataRows.map(({ rowNumber: _rowNumber, hasAccount: _hasAccount, ...rest }) => rest),
      '写入公积金申报模板失败'
    )
  } else {
    const aoa: Array<Array<string | number>> = [
      ...headerRows,
      ...dataRows.map((row) => [
        row.idCard,
        row.name,
        row.beforeBase,
        row.afterBase,
        row.unitAmount,
        row.personalAmount,
        row.monthlyAmount,
        row.housingAllowance,
        row.account
      ])
    ]
    const workbook = XLSX.utils.book_new()
    const sheet = XLSX.utils.aoa_to_sheet(headerRows)
    sheet['!merges'] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: 8 } }]
    sheet['!cols'] = [9.4, 5.4, 15.4, 15.4, 19.4, 19.4, 15.4, 23.4, 9.4].map((wch) => ({ wch }))
    aoa.slice(2).forEach((row, index) => {
      const rowIndex = index + 2
      writeRowValues(sheet, rowIndex, row)
      setCellAsText(sheet, rowIndex, 0)
      setCellAsText(sheet, rowIndex, 8)
    })
    setSheetRef(sheet, Math.max(getSheetLastRow(sheet), aoa.length - 1), 8)
    XLSX.utils.book_append_sheet(workbook, sheet, 'Sheet 1')
    writeWorkbook(workbookPath, workbook, 'xls')
  }

  let missingLogPath: string | undefined
  if (missing.length > 0) {
    missingLogPath = getUniqueDataOutputPath(`未查到公积金账号_${input.stamp}.txt`)
    // UTF-8 + BOM：utf16le 无 BOM 会被记事本按 GBK 误读成乱码。
    writeFileSync(
      missingLogPath,
      `﻿以下人员未查到公积金账号：\r\n生成时间：${new Date().toLocaleString()}\r\n${'-'.repeat(30)}\r\n${missing.join('\r\n')}`,
      'utf8'
    )
  }

  return { workbookPath, missingLogPath, rowCount: input.salaryRows.length, amountTotal }
}



export async function writeAnnualValuesToSalaryWorkbook(input: {
  salaryWorkbookPath: string
  outputPath: string
  people: AnnualSourcePerson[]
}): Promise<number> {
  assertDevelopmentFilePath(input.salaryWorkbookPath)
  assertDevelopmentFilePath(input.outputPath)
  const values: Record<string, Record<string, number>> = {}
  for (const person of input.people) {
    const entries = Object.entries(person.values).filter(([, value]) => value !== undefined && value !== null)
    if (entries.length === 0) continue
    values[person.idCard] = Object.fromEntries(entries)
  }
  if (Object.keys(values).length === 0) {
    if (input.salaryWorkbookPath !== input.outputPath) copyFileSync(developmentCheckedPath(input.salaryWorkbookPath), developmentCheckedPath(input.outputPath))
    return 0
  }

  if (process.platform !== 'win32') {
    throw new Error('工资表原格式回写当前需要 Windows Excel。Linux 版本需要接入 NPOI/LibreOffice helper 后再启用。')
  }

  mkdirSync(dirname(input.outputPath), { recursive: true })
  const dataDir = getDataPath('临时脚本')
  mkdirSync(dataDir, { recursive: true })
  const dataPath = join(dataDir, `annual-values-${Date.now()}-${Math.random().toString(16).slice(2)}.json`)
  writeFileSync(dataPath, JSON.stringify(values), 'utf8')
  try {
    const output = await runPowerShellScript(
      buildWriteSalaryScript({
        salaryWorkbookPath: input.salaryWorkbookPath,
        outputPath: input.outputPath,
        dataPath
      }),
      '写回五险一金工资表失败'
    )
    const match = output.match(/applied=(\d+)/)
    return match ? Number(match[1]) : 0
  } finally {
    try {
      unlinkSync(dataPath)
    } catch {
      // best-effort cleanup
    }
  }
}



export async function writeAnnualValuesBackToSalaryWorkbook(input: {
  salaryWorkbookPath: string
  outputDir: string
  stamp: string
  people: AnnualSourcePerson[]
}): Promise<{ salaryOutputPath: string; salaryBackupPath: string; salaryApplied: number }> {
  // 工资表备份沿用原文件名（放在输出目录，不与导入文件夹里的源文件冲突）
  const salaryBackupPath = getUniqueDataOutputPath(basename(input.salaryWorkbookPath))
  copyFileSync(developmentCheckedPath(input.salaryWorkbookPath), developmentCheckedPath(salaryBackupPath))
  const salaryOutputPath = input.salaryWorkbookPath
  const salaryApplied = await writeAnnualValuesToSalaryWorkbook({
    salaryWorkbookPath: salaryBackupPath,
    outputPath: salaryOutputPath,
    people: input.people
  })
  return { salaryOutputPath, salaryBackupPath, salaryApplied }
}



// 变动明细表是内部留痕/核对用，前置字段对齐工资导入表，便于核对单位/类别/年月/批次。
export function writeChangeDetailWorkbook(filePath: string, context: ChangeDetailContext, rows: SocialBaseChangeRow[]): void {
  const header = [
    '单位编码',
    '单位名称',
    '工资类别编码',
    '工资类别名称',
    '业务年度',
    '月份',
    '姓名',
    '证件号码',
    '工资批次编码',
    '工资批次名称',
    '内设部门编码',
    '内设部门名称',
    '部门内序号',
    '公积金',
    '养老保险',
    '职业年金',
    '医疗保险',
    '失业保险',
    '五险一金合计',
    '备注'
  ]
  const aoa: Array<Array<string | number>> = [
    header,
    ...rows.map((row, index) => [
      context.unitCode,
      context.unitName,
      context.salaryTypeCode,
      context.salaryTypeName,
      context.year,
      context.month,
      row.name,
      row.idCard,
      context.batchCode,
      context.batchName,
      '',
      '',
      index + 1,
      row.housing,
      row.pension,
      row.annuity,
      row.medical,
      row.unemployment,
      row.deductionTotal,
      row.batchNote ?? ''
    ])
  ]
  const sheet = XLSX.utils.aoa_to_sheet([header])
  sheet['!cols'] = [10, 24, 12, 12, 10, 8, 10, 20, 12, 12, 14, 14, 10, 10, 10, 10, 10, 10, 12, 16].map((wch) => ({ wch }))
  aoa.slice(1).forEach((row, index) => {
    const rowIndex = index + 1
    writeRowValues(sheet, rowIndex, row)
    for (const columnIndex of [0, 2, 7, 8]) setCellAsText(sheet, rowIndex, columnIndex)
  })
  setSheetRef(sheet, Math.max(getSheetLastRow(sheet), aoa.length - 1), header.length - 1)
  const workbook = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(workbook, sheet, '002')
  appendChangeDetailLookupSheets(workbook, context)
  writeWorkbook(filePath, workbook, 'xlsx')
}



export function buildChangeDetailContext(unitSettings: UnitSettings, sourceUnitName: string): ChangeDetailContext {
  const salaryType = resolveDefaultActiveSalaryType(unitSettings)
  const now = new Date()
  return {
    unitCode: text(unitSettings.unitImportCode),
    unitName: text(unitSettings.unitFullName) || text(sourceUnitName),
    salaryTypeCode: salaryType.code,
    salaryTypeName: salaryType.name,
    year: now.getFullYear(),
    month: now.getMonth() + 1,
    batchCode: '001',
    batchName: '工资'
  }
}



export function resolveDefaultActiveSalaryType(unitSettings: UnitSettings): { code: string; name: string } {
  const configured = unitSettings.salaryExportSaltypes?.[0]
  const rawName = text(configured?.saltype_name)
  const nameMatch = rawName.match(/^(\d{3})(.*)$/)
  const rawId = text(configured?.saltype_id)
  const code = nameMatch?.[1] || (rawId ? rawId.padStart(3, '0') : '') || '002'
  const name = text(nameMatch?.[2] ?? rawName.replace(/^\d+/, '')) || '事业'
  return { code, name }
}



export function appendChangeDetailLookupSheets(workbook: XLSX.WorkBook, context: ChangeDetailContext): void {
  appendSingleColumnSheet(workbook, '单位', [context.unitName])
  appendSingleColumnSheet(workbook, '工资类别', CHANGE_DETAIL_SALARY_TYPES)
  appendSingleColumnSheet(workbook, '工资批次', CHANGE_DETAIL_SALARY_BATCHES)
  appendSingleColumnSheet(workbook, '备注二', CHANGE_DETAIL_REMARK_OPTIONS)
  appendSingleColumnSheet(workbook, '备注三', CHANGE_DETAIL_REMARK_OPTIONS)
  appendSingleColumnSheet(workbook, '备注一', CHANGE_DETAIL_REMARK_OPTIONS)
}



export function appendSingleColumnSheet(workbook: XLSX.WorkBook, sheetName: string, values: string[]): void {
  const sheet = XLSX.utils.aoa_to_sheet(values.map((value) => [value]))
  sheet['!cols'] = [{ wch: Math.max(12, ...values.map((value) => value.length + 4)) }]
  XLSX.utils.book_append_sheet(workbook, sheet, sheetName)
}



export function writeWorkbook(filePath: string, workbook: XLSX.WorkBook, fallbackBookType: 'xls' | 'xlsx'): void {
  assertDevelopmentFilePath(filePath)
  const extension = extname(filePath).toLowerCase()
  const bookType = (extension === '.xlsx' ? 'xlsx' : extension === '.xls' ? 'xls' : fallbackBookType) as XLSX.BookType
  writeFileSync(filePath, XLSX.write(workbook, { bookType, type: 'buffer' }))
}



export async function readWorkbookFromFile(filePath: string): Promise<XLSX.WorkBook> {
  return (await readExternalWorkbook(filePath, { type: 'buffer', cellDates: false }))
}



export function writeRowValues(sheet: XLSX.WorkSheet, rowIndex: number, values: Array<string | number | boolean>): void {
  values.forEach((value, columnIndex) => setCellValue(sheet, rowIndex, columnIndex, value))
}



export function setCellValue(
  sheet: XLSX.WorkSheet,
  rowIndex: number,
  columnIndex: number,
  value: string | number | boolean
): void {
  const address = XLSX.utils.encode_cell({ r: rowIndex, c: columnIndex })
  const cell = { ...(sheet[address] ?? {}) } as XLSX.CellObject
  delete cell.f
  delete cell.w
  delete cell.h
  delete cell.r
  if (typeof value === 'number') {
    cell.t = 'n'
    cell.v = Number.isFinite(value) ? value : 0
  } else if (typeof value === 'boolean') {
    cell.t = 'b'
    cell.v = value
  } else {
    cell.t = 's'
    cell.v = value
  }
  sheet[address] = cell
}



export function setCellAsText(sheet: XLSX.WorkSheet, rowIndex: number, columnIndex: number): void {
  const address = XLSX.utils.encode_cell({ r: rowIndex, c: columnIndex })
  const cell = sheet[address]
  if (!cell) return
  cell.t = 's'
  cell.z = '@'
  cell.v = text(cell.v)
}



export function clearSheetRange(
  sheet: XLSX.WorkSheet,
  startRow: number,
  startColumn: number,
  endRow: number,
  endColumn: number
): void {
  if (endRow < startRow || endColumn < startColumn) return
  for (let rowIndex = startRow; rowIndex <= endRow; rowIndex += 1) {
    for (let columnIndex = startColumn; columnIndex <= endColumn; columnIndex += 1) {
      delete sheet[XLSX.utils.encode_cell({ r: rowIndex, c: columnIndex })]
    }
  }
}



export function getSheetRange(sheet: XLSX.WorkSheet): XLSX.Range {
  return sheet['!ref'] ? XLSX.utils.decode_range(sheet['!ref']) : { s: { r: 0, c: 0 }, e: { r: 0, c: 0 } }
}



export function getSheetLastRow(sheet: XLSX.WorkSheet): number {
  return getSheetRange(sheet).e.r
}



export function getSheetLastColumn(sheet: XLSX.WorkSheet): number {
  return getSheetRange(sheet).e.c
}



export function setSheetRef(sheet: XLSX.WorkSheet, lastRow: number, lastColumn: number): void {
  const range = getSheetRange(sheet)
  sheet['!ref'] = XLSX.utils.encode_range({
    s: range.s,
    e: {
      r: Math.max(range.e.r, lastRow),
      c: Math.max(range.e.c, lastColumn)
    }
  })
}



export function annualSalaryWriteColumns(rows: Array<Array<unknown>>, headerRowIndex: number): Map<string, number> {
  const pick = (aliases: string[], fallback: number): number => {
    const column = findColumnNearby(rows, headerRowIndex, aliases)
    return column >= 0 ? column : fallback
  }
  return new Map([
    ['公积金', pick(['公积金', '住房公积金'], SALARY_FIXED_COLUMNS.housing)],
    ['养老保险缴费', pick(['养老保险缴费', '养老保险'], SALARY_FIXED_COLUMNS.pension)],
    ['职业年金缴费', pick(['职业年金缴费', '职业年金'], SALARY_FIXED_COLUMNS.annuity)],
    ['医疗保险', pick(['医疗保险', '医保大病统筹'], SALARY_FIXED_COLUMNS.medical)],
    ['失业保险', pick(['失业保险'], SALARY_FIXED_COLUMNS.unemployment)]
  ])
}



export function setSheetAndRowValue(
  sheet: XLSX.WorkSheet,
  rows: Array<Array<unknown>>,
  rowIndex: number,
  columnIndex: number,
  value: number
): void {
  setCellValue(sheet, rowIndex, columnIndex, value)
  if (!rows[rowIndex]) rows[rowIndex] = []
  rows[rowIndex][columnIndex] = value
}



export function updateSalaryDerivedCells(sheet: XLSX.WorkSheet, rows: Array<Array<unknown>>, rowIndex: number): void {
  const row = rows[rowIndex] ?? []
  const lastColumn = Math.max(row.length - 1, getSheetLastColumn(sheet))
  if (lastColumn < SALARY_FIXED_COLUMNS.deductionTotal) return
  const deductionTotal = roundMoney(
    rangeSum(row, SALARY_FIXED_COLUMNS.pension, Math.min(SALARY_FIXED_COLUMNS.deductionTotal - 1, lastColumn))
  )
  setSheetAndRowValue(sheet, rows, rowIndex, SALARY_FIXED_COLUMNS.deductionTotal, deductionTotal)
  if (lastColumn >= SALARY_FIXED_COLUMNS.net) {
    setSheetAndRowValue(
      sheet,
      rows,
      rowIndex,
      SALARY_FIXED_COLUMNS.net,
      roundMoney(num(row[SALARY_FIXED_COLUMNS.gross]) - deductionTotal)
    )
  }
}



export function updateSalaryTotalRow(
  sheet: XLSX.WorkSheet,
  rows: Array<Array<unknown>>,
  personRows: number[],
  writtenColumns: number[]
): void {
  if (personRows.length === 0) return
  const totalRowIndex = findSalaryTotalRowIndex(rows)
  if (totalRowIndex < 0) return
  const columns = Array.from(new Set([
    ...writtenColumns,
    SALARY_FIXED_COLUMNS.deductionTotal,
    SALARY_FIXED_COLUMNS.net
  ])).filter((column) => column >= 0)
  for (const columnIndex of columns) {
    const total = roundMoney(personRows.reduce((sum, rowIndex) => sum + num(rows[rowIndex]?.[columnIndex]), 0))
    setSheetAndRowValue(sheet, rows, totalRowIndex, columnIndex, total)
  }
}



export function findSalaryTotalRowIndex(rows: Array<Array<unknown>>): number {
  for (let rowIndex = rows.length - 1; rowIndex >= 0; rowIndex -= 1) {
    if (text(rows[rowIndex]?.[4]).replace(/\s+/g, '').includes('合计')) return rowIndex
  }
  return -1
}



export function rangeSum(row: Array<unknown>, startColumn: number, endColumn: number): number {
  let total = 0
  for (let columnIndex = startColumn; columnIndex <= endColumn; columnIndex += 1) {
    total += num(row[columnIndex])
  }
  return total
}



export function validateUpdatedSalaryInsuranceTotals(
  people: AnnualSourcePerson[],
  salary: SalarySummary
): void {
  const mappings: Array<[string, string, string]> = [
    ['养老保险缴费', '养老保险', '养老保险'],
    ['职业年金缴费', '职业年金', '职业年金'],
    ['医疗保险', '医保大病统筹', '医疗保险'],
    ['失业保险', '失业保险', '失业保险'],
    ['住房公积金', '公积金', '公积金']
  ]
  const messages: string[] = []
  for (const [sourceField, salarySummaryField, label] of mappings) {
    if (!people.some((person) => Object.prototype.hasOwnProperty.call(person.values, sourceField))) continue
    const expected = roundMoney(people.reduce((sum, person) => sum + num(person.values[sourceField]), 0))
    const actual = roundMoney(num(salary.active[salarySummaryField]))
    if (Math.abs(roundMoney(expected - actual)) >= 0.01) {
      messages.push(`${label} 来源合计 ${expected.toFixed(2)} / 工资表合计 ${actual.toFixed(2)}`)
    }
  }
  if (messages.length > 0) {
    throw new Error(`五险一金写入后合计不一致：${messages.join('；')}`)
  }
}
