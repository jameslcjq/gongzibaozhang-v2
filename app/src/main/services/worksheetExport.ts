import { all, getDatabase } from '../db/connection'
import { getWorksheetLocalColumns } from '../db/schema'
import { getUniqueDataOutputPath } from '../config/paths'
import { writeAoaWorkbook } from './excelIo'
import { getWorksheetById, tableNameOf } from './worksheetTable'
import { getViewCondition } from './worksheetRecords'

export async function exportWorksheetToExcel(
  worksheetId: string,
  view = ''
): Promise<{ filePath: string; rowCount: number } | null> {
  const worksheet = getWorksheetById(worksheetId)
  const localColumns = getWorksheetLocalColumns(worksheet)
  const columns = worksheet.fields
    .map((field, index) => ({
      field,
      column: localColumns[index],
      displayOrder: field.displayOrder ?? index
    }))
    .filter((item) => !item.field.hidden)
    .sort((left, right) => left.displayOrder - right.displayOrder)
    .map((item) => item.column)
    .filter((column): column is NonNullable<typeof column> => Boolean(column))
  const database = await getDatabase()
  const viewCondition = getViewCondition(worksheet, view.trim())
  const whereClause = viewCondition ? ` WHERE ${viewCondition}` : ''
  const rows = await all<Record<string, unknown>>(
    database,
    `SELECT * FROM ${tableNameOf(worksheet)}${whereClause} ORDER BY "id" ASC`
  )
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '_').slice(0, 15)
  const safeName = worksheet.name.replace(/[<>:"/\\|?*]/g, '_')
  const filePath = await writeAoaWorkbook(
    () => getUniqueDataOutputPath(`${safeName}_${stamp}.xlsx`),
    worksheet.name,
    [
      columns.map(({ field }) => field.name),
      ...rows.map((row) => columns.map((column) => row[column.columnName] ?? ''))
    ]
  )

  return { filePath, rowCount: rows.length }
}
