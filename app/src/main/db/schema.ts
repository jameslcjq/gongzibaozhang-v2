import type { WorksheetField, WorksheetMeta } from '../../shared/types'
import { readWorksheetMetadata } from './metadata'
import { getLocalWorksheetColumns } from '../../shared/worksheetColumns'

const systemColumns = `
  "id" INTEGER PRIMARY KEY AUTOINCREMENT,
  "md_row_id" TEXT UNIQUE,
  "md_created_at" TEXT,
  "md_updated_at" TEXT`

export function readRetainedSchemaSql(): string {
  const worksheets = readWorksheetMetadata()
  const tableSql = worksheets.map((worksheet) => {
    const columns = getWorksheetLocalColumns(worksheet).map((column) => {
      return `  ${quoteIdentifier(column.columnName)} ${getSqlType(column.field)}`
    })
    return `CREATE TABLE IF NOT EXISTS ${quoteIdentifier(worksheet.name)} (
${systemColumns}${columns.length ? ',\n' + columns.join(',\n') : ''}
);`
  })

  return ['PRAGMA foreign_keys = ON;', ...tableSql].join('\n\n')
}

export function getWorksheetLocalColumns(
  worksheet: WorksheetMeta
): Array<{ field: WorksheetField; columnName: string }> {
  return getLocalWorksheetColumns(worksheet.fields)
}

export function getSqlType(field: WorksheetField): string {
  if ([6, 31].includes(field.controlType)) return 'REAL'
  return 'TEXT'
}

export function quoteIdentifier(value: string): string {
  return `"${value.replaceAll('"', '""')}"`
}
