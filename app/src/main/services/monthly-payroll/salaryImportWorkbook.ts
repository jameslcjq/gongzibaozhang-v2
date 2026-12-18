import { assertDevelopmentFilePath } from '../../config/developmentIsolation'
import { writeFileSync } from 'node:fs'
import * as XLSX from 'xlsx'
import { all, getDatabase } from '../../db/connection'
import { getWorksheetLocalColumns } from '../../db/schema'
import { getWorksheetByName, tableNameOf } from '../worksheetTable'
import type { SalarySummary } from './monthlyPayrollTypes'
import { normalizeIdCard, num, roundMoney, text } from './monthlyPayrollUtils'

type TemplateColumn = {
  header: string
  columnName: string
  fieldName: string
}

const MIN_SALARY_IMPORT_COLUMNS = 45
const FIXED_HEADER_END_INDEX = 12
export const SALARY_IMPORT_FIELD_COLUMNS: Record<string, number[]> = {
  岗位工资: [13],
  薪级工资: [14],
  岗位津贴: [15],
  生活补贴: [16],
  绩效工资: [17],
  工作性津贴: [18],
  '教（工）龄补贴': [19],
  特岗性津补贴: [20],
  交通费: [21],
  公车补贴: [22],
  住房补贴: [23],
  基础绩效奖: [24],
  其他一: [27, 44],
  其他二: [28],
  其他三: [29],
  公积金: [31],
  养老保险缴费: [32],
  职业年金缴费: [33],
  医疗保险: [34],
  失业保险: [35],
  支出一: [36],
  支出二: [37],
  支出三: [38]
}

export type SalaryImportWorkbookOptions = {
  includedFields?: string[]
  includedIdCards?: string[]
  resolveIdCard?: (idCard: string, name: string) => string
}

/**
 * 工资导入工作簿的落盘素材：每张表的名字 + 原始二维数组。
 * 存进月结快照后，另一台机器同步到记录就能一比一重出同一个 .xls，
 * 不必依赖原始工资表（activePeople 不进同步）。
 */
export type SalaryImportWorkbookSheet = {
  name: string
  aoa: Array<Array<string | number>>
}

const LOOKUP_SHEET_NAMES = new Set(['单位', '工资类别', '工资批次', '备注二', '备注三', '备注一'])

/** 把素材写成 .xls，返回数据行数（不含表头）。重出与首次生成走的是同一段代码。 */
export function writeSalaryImportWorkbookSheets(
  filePath: string,
  sheets: SalaryImportWorkbookSheet[]
): number {
  if (!sheets.length) return 0
  const workbook = XLSX.utils.book_new()
  let totalDataRows = 0
  for (const sheet of sheets) {
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(sheet.aoa), safeSheetName(sheet.name))
    if (!LOOKUP_SHEET_NAMES.has(sheet.name)) {
      totalDataRows += Math.max(0, (sheet.aoa.length ?? 0) - 1)
    }
  }
  assertDevelopmentFilePath(filePath)
  writeFileSync(filePath, XLSX.write(workbook, { bookType: 'xls', type: 'buffer' }))
  return totalDataRows
}

export async function buildSalaryImportWorkbookSheets(
  salary: SalarySummary,
  options: SalaryImportWorkbookOptions = {}
): Promise<SalaryImportWorkbookSheet[]> {
  if (!salary.activePeople.length) return []

  const template = await loadIntegratedActiveTemplate()
  const includedFields = options.includedFields ? new Set(options.includedFields) : undefined
  const includedIdCards = options.includedIdCards
    ? new Set(options.includedIdCards.map(normalizeIdCard).filter(Boolean))
    : undefined
  const people = includedIdCards
    ? salary.activePeople.filter((person) => {
        const sourceIdCard = normalizeIdCard(person.idCard)
        const outputIdCard = normalizeIdCard(options.resolveIdCard?.(person.idCard, person.name) ?? person.idCard)
        return includedIdCards.has(sourceIdCard) || includedIdCards.has(outputIdCard)
      })
    : salary.activePeople
  if (!people.length) return []

  type GroupBucket = {
    code: string
    batch: string
    fields: Set<string>
    rows: Array<Array<string | number>>
  }
  const groups = new Map<string, GroupBucket>()
  const ensureGroup = (codeRaw: string, batchRaw: string): GroupBucket => {
    const code = /^\d{3}$/.test(codeRaw) ? codeRaw : text(template.values[2]) || '002'
    const batch = /^\d{3}$/.test(batchRaw) ? batchRaw : '001'
    const key = `${code}|${batch}`
    let bucket = groups.get(key)
    if (!bucket) {
      bucket = { code, batch, fields: new Set<string>(), rows: [] }
      groups.set(key, bucket)
    }
    return bucket
  }

  const allFieldNames = Object.keys(SALARY_IMPORT_FIELD_COLUMNS)
  const targetFieldList = includedFields
    ? allFieldNames.filter((f) => includedFields.has(f))
    : allFieldNames

  const buildRowFromMeta = (
    metaValues: Array<string | number>,
    person: SalarySummary['activePeople'][number],
    outputIdCard: string,
    rowIndex: number,
    fieldsForRow: ReadonlySet<string>,
    suppressTrafficOn001: boolean
  ): Array<string | number> => {
    const row = new Array<string | number>(template.headers.length).fill('')
    const assignField = (fieldName: string, columnIndex: number, value: string | number): void => {
      if (fieldsForRow.has(fieldName)) {
        row[columnIndex] = value
      }
    }
    copyCells(metaValues, row, 0, 5)
    copyCells(metaValues, row, 8, 9)
    copyCells(metaValues, row, 10, 11)

    row[6] = person.name
    row[7] = outputIdCard
    row[12] = num(person.values['序号']) || num(metaValues[12]) || rowIndex + 1
    assignField('岗位工资', 13, num(person.values['岗位工资']))
    assignField('薪级工资', 14, num(person.values['薪级工资']))
    assignField('岗位津贴', 15, num(person.values['岗位津贴']))
    assignField('生活补贴', 16, num(person.values['生活补贴']))
    assignField('绩效工资', 17, num(person.values['绩效工资']))
    assignField('工作性津贴', 18, num(person.values['工作性津贴']))
    assignField('教（工）龄补贴', 19, num(person.values['教（工）龄补贴']))
    assignField('特岗性津补贴', 20, num(person.values['特岗性津补贴']))
    assignField('交通费', 21, suppressTrafficOn001 ? num(metaValues[21]) : num(person.values['交通费']))
    assignField('公车补贴', 22, num(person.values['公车补贴']))
    assignField('住房补贴', 23, num(person.values['住房补贴']))
    assignField('基础绩效奖', 24, num(person.values['基础绩效奖']))
    const splitOtherOne = roundMoney(num(person.values['乡镇补贴']) + num(person.values['边远补贴']))
    const otherOne = splitOtherOne || num(person.values['其他一'])
    assignField('其他一', 27, otherOne)
    assignField('其他二', 28, num(person.values['其他二']))
    assignField('其他三', 29, num(person.values['其他三']))
    assignField('公积金', 31, num(person.values['公积金']))
    assignField('养老保险缴费', 32, num(person.values['养老保险缴费']))
    assignField('职业年金缴费', 33, num(person.values['职业年金缴费']))
    assignField('医疗保险', 34, num(person.values['医疗保险']))
    assignField('失业保险', 35, num(person.values['失业保险']))
    assignField('支出一', 36, num(person.values['支出一']))
    assignField('支出二', 37, num(person.values['支出二']))
    assignField('支出三', 38, num(person.values['支出三']))
    if (fieldsForRow.has('其他一')) {
      const existingRemark = text(metaValues[44])
      row[44] = existingRemark || (num(row[27]) > 0 ? '乡镇补贴' : '')
    }
    return row
  }

  people.forEach((person) => {
    const outputIdCard = options.resolveIdCard?.(person.idCard, person.name) ?? person.idCard
    const normalizedOutputId = normalizeIdCard(outputIdCard)
    const personBatches = template.rowsByPerson.get(normalizedOutputId) ?? template.rowsByPerson.get(normalizeIdCard(person.idCard))
    const row002 = personBatches?.get('002')
    const row001 = personBatches?.get('001') ?? (personBatches ? [...personBatches.values()][0] : undefined) ?? template.values

    const wantsTraffic = targetFieldList.includes('交通费')
    const nonTrafficFields = targetFieldList.filter((f) => f !== '交通费')

    if (row002 && wantsTraffic) {
      // 该员工在本地在职工资中存在 002 数币批次行：交通费单独进 002 批次表，绝不混入 001 普通工资批次。
      const trafficFields = new Set<string>(['交通费'])
      const bucket002 = ensureGroup(text(row002[2]), '002')
      bucket002.fields.add('交通费')
      bucket002.rows.push(
        buildRowFromMeta(row002, person, outputIdCard, bucket002.rows.length, trafficFields, false)
      )
      if (nonTrafficFields.length > 0 || !includedFields) {
        const fields001 = new Set<string>(includedFields ? nonTrafficFields : allFieldNames.filter((f) => f !== '交通费'))
        const batchCode001 = text(row001[8]) || '001'
        const bucket001 = ensureGroup(text(row001[2]), batchCode001 === '002' ? '001' : batchCode001)
        fields001.forEach((f) => bucket001.fields.add(f))
        bucket001.rows.push(
          buildRowFromMeta(row001, person, outputIdCard, bucket001.rows.length, fields001, true)
        )
      }
      return
    }

    const fieldsSingle = new Set<string>(targetFieldList)
    const batchCode = text(row001[8]) || '001'
    const bucket = ensureGroup(text(row001[2]), batchCode)
    fieldsSingle.forEach((f) => bucket.fields.add(f))
    bucket.rows.push(
      buildRowFromMeta(row001, person, outputIdCard, bucket.rows.length, fieldsSingle, false)
    )
  })

  const orderedGroups = [...groups.values()].sort((a, b) => `${a.code}${a.batch}`.localeCompare(`${b.code}${b.batch}`))
  const dataSheets: SalaryImportWorkbookSheet[] = orderedGroups.map((group) => {
    const groupColumns = options.includedFields
      ? buildIncludedColumnIndexes([...group.fields])
      : undefined
    const columnIndexes = outputColumnIndexes(template.headers, groupColumns)
    const aoa = [template.headers, ...group.rows].map((row) =>
      columnIndexes.map((columnIndex) => row[columnIndex] ?? '')
    )
    const sheetName = group.batch === '001' ? group.code : `${group.code}-${group.batch}`
    return { name: sheetName, aoa }
  })

  return [
    ...dataSheets,
    ...buildLookupSheets(template.values)
  ]
}

async function loadIntegratedActiveTemplate(): Promise<{
  headers: string[]
  values: Array<string | number>
  rowsByPerson: Map<string, Map<string, Array<string | number>>>
}> {
  const worksheet = getWorksheetByName('在职工资')
  const columns: TemplateColumn[] = getWorksheetLocalColumns(worksheet).map((column) => ({
    header: column.field.importSource || column.field.name,
    columnName: column.columnName,
    fieldName: column.field.name
  }))
  ensureMinimumColumns(columns)

  const batchColumn = columns.find((column) => column.fieldName === '工资批次编码')?.columnName
  const idCardColumn = columns.find((column) => column.fieldName === '证件号码')?.columnName
  const database = await getDatabase()
  const rows = await all<Record<string, unknown>>(
    database,
    `SELECT * FROM ${tableNameOf(worksheet)} ORDER BY "id" ASC`
  )
  if (!rows.length) {
    throw new Error('在职工资没有可作为工资导入模板的行，请先导入在职工资数据')
  }

  const rowsByPerson = new Map<string, Map<string, Array<string | number>>>()
  if (idCardColumn) {
    for (const rawRow of rows) {
      const idCard = normalizeIdCard(rawRow[idCardColumn])
      if (!idCard) continue
      const batch = batchColumn ? text(rawRow[batchColumn]) || '001' : '001'
      let byBatch = rowsByPerson.get(idCard)
      if (!byBatch) {
        byBatch = new Map()
        rowsByPerson.set(idCard, byBatch)
      }
      byBatch.set(batch, columns.map((column) => normalizeCell(rawRow[column.columnName])))
    }
  }

  const templateRow = selectTemplateRow([...rows].reverse(), batchColumn)
  return {
    headers: columns.map((column) => column.header),
    values: columns.map((column) => normalizeCell(templateRow[column.columnName])),
    rowsByPerson
  }
}

function ensureMinimumColumns(columns: TemplateColumn[]): void {
  while (columns.length < MIN_SALARY_IMPORT_COLUMNS) {
    const label = columnLabel(columns.length)
    columns.push({ header: label, columnName: label, fieldName: label })
  }
}

/**
 * 工资导入表头（不需要模板行）：本地「在职工资」字段顺序即一体化导入列顺序，不足 45 列补列号。
 * 本地数据模式的在职变动文件逐行取自身的单位、类别、批次，用不到模板行。
 */
export function activeSalaryImportHeaders(): string[] {
  const worksheet = getWorksheetByName('在职工资')
  const columns: TemplateColumn[] = getWorksheetLocalColumns(worksheet).map((column) => ({
    header: column.field.importSource || column.field.name,
    columnName: column.columnName,
    fieldName: column.field.name
  }))
  ensureMinimumColumns(columns)
  return columns.map((column) => column.header)
}

export function buildIncludedColumnIndexes(fields: string[]): Set<number> {
  const columnIndexes = new Set<number>()
  for (const field of fields) {
    for (const columnIndex of SALARY_IMPORT_FIELD_COLUMNS[field] ?? []) {
      columnIndexes.add(columnIndex)
    }
  }
  return columnIndexes
}

export function outputColumnIndexes(headers: string[], includedColumns: Set<number> | undefined): number[] {
  return headers
    .map((_, index) => index)
    .filter((index) => !includedColumns || index <= FIXED_HEADER_END_INDEX || includedColumns.has(index))
}

function selectTemplateRow(
  rows: Array<Record<string, unknown>>,
  batchColumn: string | undefined
): Record<string, unknown> {
  if (!batchColumn) return rows[0]
  return rows.find((row) => text(row[batchColumn]) === '001') ?? rows[0]
}

function normalizeCell(value: unknown): string | number {
  if (value === null || value === undefined) return ''
  if (typeof value === 'number') return Number.isFinite(value) ? value : ''
  return text(value)
}

function copyCells(
  source: Array<string | number>,
  target: Array<string | number>,
  fromIndex: number,
  toIndex: number
): void {
  for (let index = fromIndex; index <= toIndex; index += 1) {
    target[index] = source[index] ?? ''
  }
}

export function buildLookupSheets(templateValues: Array<string | number>): SalaryImportWorkbookSheet[] {
  const remarks = [
    '车补',
    '取暖补助',
    '出勤补助',
    '山区补助',
    '地区差别补助',
    '乡镇补贴',
    '特岗津贴',
    '独生子女费',
    '电话补助',
    '临时补助',
    '其他'
  ]
  // 顺序即 sheet 顺序，与拆分前的 appendLookupSheets 保持一致。
  return [
    singleColumnSheet('单位', [text(templateValues[1])].filter(Boolean)),
    singleColumnSheet('工资类别', ['行政', '事业', '行政离休', '行政退休', '事业离休', '事业退休', '司法']),
    singleColumnSheet('工资批次', ['工资', '数币']),
    singleColumnSheet('备注二', remarks),
    singleColumnSheet('备注三', remarks),
    singleColumnSheet('备注一', remarks)
  ]
}

function singleColumnSheet(name: string, values: string[]): SalaryImportWorkbookSheet {
  return { name, aoa: values.map((value) => [value]) }
}

function safeSheetName(name: string): string {
  return name.replace(/[:\\/?*[\]]/g, '').slice(0, 31) || 'Sheet1'
}

function columnLabel(index: number): string {
  let value = index + 1
  let label = ''
  while (value > 0) {
    const remainder = (value - 1) % 26
    label = String.fromCharCode(65 + remainder) + label
    value = Math.floor((value - 1) / 26)
  }
  return label
}
