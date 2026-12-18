import { assertDevelopmentFilePath } from '../config/developmentIsolation'
import { writeFileSync } from 'node:fs'
import * as XLSX from 'xlsx'

export type ExcelColumn = {
  header: string
  key: string
  width?: number
}

export function safeExcelSheetName(name: string): string {
  return String(name || '').replace(/[:\\/?*[\]]/g, '').slice(0, 31) || 'Sheet1'
}

export function excelCellToValue(value: unknown): unknown {
  if (value === undefined || value === null) return null
  if (value instanceof Date) {
    const year = value.getUTCFullYear()
    const month = String(value.getUTCMonth() + 1).padStart(2, '0')
    const day = String(value.getUTCDate()).padStart(2, '0')
    return `${year}-${month}-${day}`
  }
  if (typeof value === 'object') {
    const cell = value as Record<string, unknown>
    if (typeof cell.text === 'string') return cell.text
    if (Array.isArray(cell.richText)) {
      return cell.richText
        .map((item) => String((item as { text?: unknown })?.text ?? ''))
        .join('')
    }
    if ('result' in cell) return excelCellToValue(cell.result)
    if ('error' in cell) return null
    return String(value)
  }
  return value
}

export function writeAoaWorkbook(
  filePath: string,
  sheetName: string,
  rows: unknown[][],
  columnWidths: Array<number | undefined> = []
): void {
  const sheet = XLSX.utils.aoa_to_sheet(rows)
  if (columnWidths.some((width) => Number(width) > 0)) {
    sheet['!cols'] = columnWidths.map((width) => ({ wch: width || 12 }))
  }
  const workbook = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(workbook, sheet, safeExcelSheetName(sheetName))
  assertDevelopmentFilePath(filePath)
  writeFileSync(filePath, XLSX.write(workbook, { bookType: 'xlsx', type: 'buffer' }))
}

export function writeObjectRowsWorkbook(
  filePath: string,
  sheetName: string,
  columns: ExcelColumn[],
  rows: Array<Record<string, unknown>>
): void {
  writeAoaWorkbook(
    filePath,
    sheetName,
    [
      columns.map((column) => column.header),
      ...rows.map((row) => columns.map((column) => row[column.key] ?? ''))
    ],
    columns.map((column) => column.width)
  )
}
