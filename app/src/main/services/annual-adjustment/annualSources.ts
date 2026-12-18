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
import type { AnnualHousingAccountRow, AnnualInsuranceFile, AnnualInsuranceKind, AnnualInsuranceSourceRow, AnnualNameIdCardMismatch, AnnualSalaryRow, AnnualSourcePerson, ReadSourcesResult } from './types'
import { HOUSING_FUND_FORMULA_FIELDS, SOCIAL_BASE_FORMULA_FIELDS, SOCIAL_BASE_INSURANCE_HEADERS } from './types'
import { looksLikeIdCard, normalizeIdCard, num, roundMoney, text, timestamp } from './utils'
import { calculateHousingFundAmount, calculatePersonalInsuranceAmounts, calculateSocialInsuranceBase, inferInsuranceField, inferInsuranceKindFromRate, normalizeInsuranceRate } from './annualCalculations'
import { readWorkbookFromFile } from './workbookWriters'



export function existsForRead(path: string): boolean {
  try {
    return Boolean(path && existsSync(path))
  } catch {
    return false
  }
}



// 把已消费的导入文件（如 grxxlist.xls）归档到已导入目录，避免再次被识别。
// 移动是 best-effort，失败不阻断主流程。
export function archiveConsumedImportFile(filePath: string | undefined): string | undefined {
  if (!filePath) return undefined
  assertDevelopmentFilePath(filePath)
  if (!existsForRead(filePath)) return undefined
  try {
    const ext = extname(filePath)
    const targetFolder = join(dirname(filePath), '已导入')
    mkdirSync(targetFolder, { recursive: true })
    const targetPath = join(targetFolder, `${basename(filePath, ext)}_${Date.now()}${ext}`)
    renameSync(filePath, targetPath)
    return targetPath
  } catch {
    return undefined
  }
}



export function resolveBuiltinTemplatePath(fileName: string): string | undefined {
  if (isIsolatedDevelopment()) {
    if (!['正常工资薪金所得.xls', '参保职工列表模板.xlsx', 'grjcjsList.xls'].includes(fileName)) {
      throw new Error('开发模式拒绝未知内置模板')
    }
    const target = getDataPath('内置模板', fileName)
    if (existsForRead(target)) return target
    const source = join(app.getAppPath(), 'public', 'templates', fileName)
    assertNoPathAliases(source)
    if (!lstatSync(source).isFile()) throw new Error('开发内置模板不可用')
    mkdirSync(dirname(target), { recursive: true })
    copyFileSync(source, target)
    return target
  }
  const targetDir = getDataPath('内置模板')
  mkdirSync(targetDir, { recursive: true })
  const target = join(targetDir, fileName)
  if (existsForRead(target)) return target

  const candidates = [
    join(process.resourcesPath ?? '', 'templates', fileName),
    join(app.getAppPath(), 'dist', 'templates', fileName),
    join(app.getAppPath(), 'public', 'templates', fileName),
    join(process.cwd(), 'dist', 'templates', fileName),
    join(process.cwd(), 'templates', fileName),
    join(process.cwd(), 'public', 'templates', fileName)
  ]
  const source = candidates.find((candidate) => existsForRead(candidate))
  if (!source) return undefined
  try {
    copyFileSync(source, target)
    return target
  } catch {
    return undefined
  }
}




export async function readAnnualSources(input: AnnualAdjustmentPreviewInput): Promise<ReadSourcesResult> {
  const salarySource = (await readAnnualSalaryRowsFromWorkbook(input.salaryWorkbookPath))
  const settings = await readUnitSettings()
  const insuranceFiles = input.insuranceDetailWorkbookPaths.map((filePath, sourceIndex) => {
    const sourceFile = basename(filePath)
    return { sourceFile, sourceIndex }
  })
  const insuranceRows = (await Promise.all(input.insuranceDetailWorkbookPaths.map(async (filePath, sourceIndex) =>
    (await readAnnualInsuranceRowsFromWorkbook(filePath, sourceIndex))
  ))).flat()
  return {
    unitName: settings.unitFullName || salarySource.unitName || '',
    salaryRows: salarySource.salaryRows,
    housingRows: input.housingAccountWorkbookPath
      ? Array.from((await readHousingAccountRowsFromWorkbook(input.housingAccountWorkbookPath)).values())
      : [],
    insuranceFiles,
    insuranceRows
  }
}



export async function readAnnualSalaryRowsFromWorkbook(filePath: string): Promise<{ unitName: string; salaryRows: AnnualSalaryRow[] }> {
  const workbook = (await readWorkbookFromFile(filePath))
  const findSheetByName = (target: string) =>
    workbook.Sheets[target] ??
    workbook.Sheets[workbook.SheetNames.find((name) => name.replace(/\s+/g, '') === target) ?? '']
  const summarySheet = findSheetByName('汇总')
  const unitName = summarySheet ? text(summarySheet['A4']?.v) : ''
  const sheet = findSheetByName('公办在职') ?? workbook.Sheets[workbook.SheetNames[0]]
  if (!sheet) throw new Error('工资表没有可读取的工作表')
  const rows = sheetToRows(sheet)
  const salaryRows = readAnnualSalaryRowsByHeader(rows)
  const fixedRows = salaryRows.length ? salaryRows : readAnnualSalaryRowsByFixedColumns(rows)
  if (fixedRows.length === 0) throw new Error('工资表未读取到公办在职人员')
  return { unitName, salaryRows: fixedRows }
}



export function readAnnualSalaryRowsByHeader(rows: Array<Array<unknown>>): AnnualSalaryRow[] {
  const header = findWorksheetHeader(rows, [['证件号码', '身份证号', '身份证'], ['姓名']])
  if (!header) return []
  const idColumn = findHeaderColumn(header.normalizedHeaders, ['证件号码', '身份证号', '身份证'])
  const nameColumn = findHeaderColumn(header.normalizedHeaders, ['姓名'])
  const housingColumn = findColumnNearby(rows, header.rowIndex, ['住房公积金', '公积金'])
  const salaryRows: AnnualSalaryRow[] = []
  for (let rowIndex = header.rowIndex + 1; rowIndex < rows.length; rowIndex += 1) {
    const row = rows[rowIndex] ?? []
    const idCard = normalizeIdCard(row[idColumn])
    const name = text(row[nameColumn])
    if (!looksLikeIdCard(idCard) || !name || name.includes('合计')) continue
    const sumField = salaryRowFieldReader(rows, rowIndex, header.rowIndex)
    const hasSocialBase = SOCIAL_BASE_FORMULA_FIELDS.every((field) => sumField(field) !== undefined)
    const hasHousing = HOUSING_FUND_FORMULA_FIELDS.every((field) => sumField(field) !== undefined)
    const getField = (fieldName: string): number => sumField(fieldName) ?? 0
    salaryRows.push({
      rowNumber: rowIndex + 1,
      idCard,
      name,
      housing: hasHousing
        ? calculateHousingFundAmount(getField)
        : roundMoney(num(housingColumn >= 0 ? row[housingColumn] : 0)),
      socialBase: hasSocialBase ? calculateSocialInsuranceBase(getField) : 0,
      ...calculatePersonalInsuranceAmounts(getField)
    })
  }
  return salaryRows
}



export function readAnnualSalaryRowsByFixedColumns(rows: Array<Array<unknown>>): AnnualSalaryRow[] {
  return rows
    .map((row, index) => ({ row, index }))
    .filter(({ row }) => looksLikeIdCard(row[2]) && text(row[4]) && !text(row[4]).includes('合计'))
    .map(({ row, index }) => {
      const sumField = (fieldName: string): number => {
        switch (fieldName) {
          case '岗位工资':
            return num(row[5])
          case '薪级工资':
            return num(row[6])
          case '教（工）龄补贴':
            return num(row[9])
          case '岗位津贴':
            return num(row[10])
          case '生活补贴':
            return num(row[11])
          case '住房补贴':
            return num(row[16])
          case '交通费':
            return num(row[17])
          default:
            return 0
        }
      }
      return {
        rowNumber: index + 1,
        idCard: normalizeIdCard(row[2]),
        name: text(row[4]),
        housing: calculateHousingFundAmount(sumField),
        socialBase: calculateSocialInsuranceBase(sumField),
        ...calculatePersonalInsuranceAmounts(sumField)
      }
    })
}



export function salaryRowFieldReader(
  rows: Array<Array<unknown>>,
  rowIndex: number,
  headerRowIndex: number
): (fieldName: string) => number | undefined {
  const row = rows[rowIndex] ?? []
  const aliases: Record<string, string[]> = {
    岗位工资: ['岗位工资'],
    薪级工资: ['薪级工资'],
    '教（工）龄补贴': ['教龄津贴', '教（工）龄补贴', '教工龄补贴'],
    岗位津贴: ['岗位津贴'],
    生活补贴: ['生活补贴'],
    住房补贴: ['住房补贴'],
    交通费: ['交通补贴', '交通费']
  }
  const cache = new Map<string, number>()
  return (fieldName: string): number | undefined => {
    if (cache.has(fieldName)) return num(row[cache.get(fieldName)!])
    const column = findColumnNearby(rows, headerRowIndex, aliases[fieldName] ?? [fieldName])
    if (column < 0) return undefined
    cache.set(fieldName, column)
    return num(row[column])
  }
}



export async function readAnnualInsuranceRowsFromWorkbook(filePath: string, sourceIndex: number): Promise<AnnualInsuranceSourceRow[]> {
  const workbook = (await readWorkbookFromFile(filePath))
  const sheet = workbook.Sheets[workbook.SheetNames[0]]
  if (!sheet) throw new Error(`五险明细没有可读取的工作表：${basename(filePath)}`)
  const rows = sheetToRows(sheet)
  const header = findWorksheetHeader(rows, [
    ['姓名'],
    ['证件号码', '身份证号', '身份证'],
    ['费率'],
    ['应补(退)费额', '应补（退）费额', '应补退费额', '应补(退)费额(元)', '应补（退）费额(元)']
  ])
  if (!header) throw new Error(`五险明细找不到姓名、证件号码、费率、应补(退)费额表头：${basename(filePath)}`)
  const nameColumn = findHeaderColumn(header.normalizedHeaders, ['姓名'])
  const idColumn = findHeaderColumn(header.normalizedHeaders, ['证件号码', '身份证号', '身份证'])
  const rateColumn = findHeaderColumn(header.normalizedHeaders, ['费率'])
  const amountColumn = findHeaderColumn(header.normalizedHeaders, [
    '应补(退)费额',
    '应补（退）费额',
    '应补退费额',
    '应补(退)费额(元)',
    '应补（退）费额(元)'
  ])
  const sourceFile = basename(filePath)
  const result: AnnualInsuranceSourceRow[] = []
  for (let rowIndex = header.rowIndex + 1; rowIndex < rows.length; rowIndex += 1) {
    const row = rows[rowIndex] ?? []
    const idCard = normalizeIdCard(row[idColumn])
    const name = text(row[nameColumn])
    const amount = roundMoney(num(row[amountColumn]))
    if ((!idCard && !name) || amount <= 0) continue
    const rate = normalizeInsuranceRate(text(row[rateColumn]))
    result.push({
      sourceFile,
      sourceIndex,
      sourceKind: inferInsuranceKindFromRate(rate),
      rowNumber: rowIndex + 1,
      idCard,
      name,
      rate,
      amount
    })
  }
  return result
}



export function sheetToRows(sheet: XLSX.WorkSheet): Array<Array<unknown>> {
  return XLSX.utils.sheet_to_json<Array<unknown>>(sheet, {
    header: 1,
    raw: false,
    defval: ''
  })
}



export function findWorksheetHeader(
  rows: Array<Array<unknown>>,
  requiredAliases: string[][]
): { rowIndex: number; normalizedHeaders: string[] } | undefined {
  for (let rowIndex = 0; rowIndex < Math.min(rows.length, 30); rowIndex += 1) {
    const normalizedHeaders = (rows[rowIndex] ?? []).map((value) => normalizeHeaderText(value))
    const ok = requiredAliases.every((aliases) => findHeaderColumn(normalizedHeaders, aliases) >= 0)
    if (ok) return { rowIndex, normalizedHeaders }
  }
  return undefined
}



export function findColumnNearby(rows: Array<Array<unknown>>, headerRowIndex: number, aliases: string[]): number {
  const normalizedAliases = aliases.map((alias) => normalizeHeaderText(alias))
  const lastColumn = Math.max(...rows.slice(headerRowIndex, headerRowIndex + 3).map((row) => row?.length ?? 0), 0)
  for (let rowIndex = headerRowIndex; rowIndex <= Math.min(rows.length - 1, headerRowIndex + 2); rowIndex += 1) {
    for (let columnIndex = 0; columnIndex < lastColumn; columnIndex += 1) {
      if (normalizedAliases.includes(normalizeHeaderText(rows[rowIndex]?.[columnIndex]))) return columnIndex
    }
  }
  return -1
}



export async function readHousingAccountRowsFromWorkbook(filePath: string): Promise<Map<string, AnnualHousingAccountRow>> {
  const workbook = (await readWorkbookFromFile(filePath))
  const sheetName = workbook.SheetNames[0]
  const sheet = sheetName ? workbook.Sheets[sheetName] : undefined
  if (!sheet) throw new Error('公积金账号表没有可读取的工作表')
  const rows = XLSX.utils.sheet_to_json<Array<unknown>>(sheet, {
    header: 1,
    raw: false,
    defval: ''
  })
  const headerInfo = findHousingAccountHeader(rows)
  const result = new Map<string, AnnualHousingAccountRow>()
  for (let rowIndex = headerInfo.rowIndex + 1; rowIndex < rows.length; rowIndex += 1) {
    const row = rows[rowIndex] ?? []
    const idCard = normalizeIdCard(row[headerInfo.idColumn])
    if (!idCard) continue
    result.set(idCard, {
      idCard,
      name: text(row[headerInfo.nameColumn]),
      account: text(row[headerInfo.accountColumn]),
      base: num(row[headerInfo.baseColumn])
    })
  }
  return result
}



export function findHousingAccountHeader(
  rows: Array<Array<unknown>>
): { rowIndex: number; idColumn: number; nameColumn: number; accountColumn: number; baseColumn: number } {
  for (let rowIndex = 0; rowIndex < Math.min(rows.length, 30); rowIndex += 1) {
    const normalized = (rows[rowIndex] ?? []).map((value) => normalizeHeaderText(value))
    const idColumn = findHeaderColumn(normalized, ['证件号码', '身份证号', '身份证'])
    const nameColumn = findHeaderColumn(normalized, ['姓名'])
    const accountColumn = findHeaderColumn(normalized, ['个人账号'])
    const baseColumn = findHeaderColumn(normalized, ['个人缴存基数', '缴存基数'])
    if (idColumn >= 0 && nameColumn >= 0 && accountColumn >= 0 && baseColumn >= 0) {
      return { rowIndex, idColumn, nameColumn, accountColumn, baseColumn }
    }
  }
  throw new Error('公积金账号表找不到证件号码、姓名、个人账号、个人缴存基数表头')
}



export function findHeaderColumn(normalizedHeaders: string[], aliases: string[]): number {
  const normalizedAliases = aliases.map((alias) => normalizeHeaderText(alias))
  return normalizedHeaders.findIndex((header) => normalizedAliases.includes(header))
}



export function normalizeHeaderText(value: unknown): string {
  return text(value).replace(/\s+/g, '').replace(/[（）()]/g, '')
}



export function prepareAnnualSources(
  sources: ReadSourcesResult,
  options: { confirmNameIdCardMismatch?: boolean } = {}
): {
  people: AnnualSourcePerson[]
  sourceRows: AnnualAdjustmentSourceRow[]
  warnings: string[]
  housingByIdCard: Map<string, AnnualHousingAccountRow>
  nameIdCardMismatches: AnnualNameIdCardMismatch[]
} {
  const salaryById = new Map(sources.salaryRows.map((row) => [row.idCard, row]))
  const salaryRowsByName = new Map<string, AnnualSalaryRow[]>()
  for (const row of sources.salaryRows) {
    if (!row.name || !row.idCard) continue
    const rows = salaryRowsByName.get(row.name) ?? []
    rows.push(row)
    salaryRowsByName.set(row.name, rows)
  }

  const housingByIdCard = new Map(sources.housingRows.map((row) => [row.idCard, row]))
  const sourceRows: AnnualAdjustmentSourceRow[] = []
  const warnings: string[] = []
  const nameIdCardMismatches: AnnualNameIdCardMismatch[] = []
  const insuranceById = new Map<string, Record<string, number>>()
  const hasLargeMedicalRows = sources.insuranceRows.some((row) => row.sourceKind === 'medical-large')
  const basicMedicalMatchedIds = new Set<string>()

  for (const row of sources.insuranceRows) {
    const fieldName = inferInsuranceField(row)
    let salaryRow = salaryById.get(row.idCard)
    let targetIdCard = row.idCard
    let matchReason = ''
    if (!fieldName) {
      warnings.push(`${row.sourceFile} 第 ${row.rowNumber} 行文件类型未识别，已跳过`)
      sourceRows.push({ ...row, fieldName: '未识别', status: 'skipped', reason: '文件类型未识别' })
      continue
    }
    if (!salaryRow) {
      const sameNameRows = row.name ? salaryRowsByName.get(row.name) ?? [] : []
      if (sameNameRows.length === 1) {
        salaryRow = sameNameRows[0]
        targetIdCard = salaryRow.idCard
        nameIdCardMismatches.push({
          sourceFile: row.sourceFile,
          rowNumber: row.rowNumber,
          name: row.name,
          idCard: row.idCard,
          targetIdCard,
          fieldName,
          amount: row.amount
        })
        if (!options.confirmNameIdCardMismatch) {
          sourceRows.push({
            ...row,
            targetIdCard,
            fieldName,
            status: 'id-conflict',
            reason: `身份证不一致，工资表唯一同名身份证为 ${targetIdCard}，需人工确认`
          })
          continue
        }
        matchReason = `身份证不一致，来源 ${row.idCard}，工资表 ${targetIdCard}，已人工确认按唯一姓名匹配`
        warnings.push(`${row.sourceFile} 第 ${row.rowNumber} 行 ${row.name} 身份证不一致，已人工确认写入工资表身份证 ${targetIdCard}`)
      }
    }
    if (!salaryRow) {
      const sameNameRows = row.name ? salaryRowsByName.get(row.name) ?? [] : []
      sourceRows.push({
        ...row,
        fieldName,
        targetIdCard: sameNameRows.length === 1 ? sameNameRows[0].idCard : undefined,
        status: sameNameRows.length ? 'id-conflict' : 'missing',
        reason: sameNameRows.length
          ? `工资表有 ${sameNameRows.length} 个同名人员，无法自动判断身份证`
          : '工资表未找到该人员'
      })
      continue
    }

    const values = insuranceById.get(targetIdCard) ?? {}
    values[fieldName] = roundMoney((values[fieldName] ?? 0) + row.amount)
    insuranceById.set(targetIdCard, values)
    if (row.sourceKind === 'medical-basic') basicMedicalMatchedIds.add(targetIdCard)
    sourceRows.push({ ...row, fieldName, status: 'matched', reason: matchReason })
  }

  if (!hasLargeMedicalRows) {
    for (const idCard of basicMedicalMatchedIds) {
      const values = insuranceById.get(idCard) ?? {}
      values['医疗保险'] = roundMoney((values['医疗保险'] ?? 0) + 5)
      insuranceById.set(idCard, values)
    }
  }

  const people: AnnualSourcePerson[] = sources.salaryRows.map((row) => ({
    idCard: row.idCard,
    name: row.name,
    values: {
      公积金: roundMoney(row.housing),
      养老保险缴费: roundMoney(row.pension),
      职业年金缴费: roundMoney(row.annuity),
      医疗保险: roundMoney(row.medical),
      失业保险: roundMoney(row.unemployment),
      ...(insuranceById.get(row.idCard) ?? {})
    }
  }))

  return { people, sourceRows, warnings, housingByIdCard, nameIdCardMismatches }
}
