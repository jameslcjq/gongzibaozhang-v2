import { writeExternalWorkbook } from './writeExternalWorkbook'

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
  filePath: string | (() => string),
  sheetName: string,
  rows: unknown[][],
  columnWidths: Array<number | undefined> = []
): Promise<string> {
  return writeExternalWorkbook(filePath, [{ name: safeExcelSheetName(sheetName), rows, columnWidths }])
}

export function writeObjectRowsWorkbook(
  filePath: string | (() => string),
  sheetName: string,
  columns: ExcelColumn[],
  rows: Array<Record<string, unknown>>
): Promise<string> {
  return writeAoaWorkbook(
    filePath,
    sheetName,
    [
      columns.map((column) => column.header),
      ...rows.map((row) => columns.map((column) => row[column.key] ?? ''))
    ],
    columns.map((column) => column.width)
  )
}
