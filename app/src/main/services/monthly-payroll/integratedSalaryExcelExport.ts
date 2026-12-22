import { writeExternalWorkbook } from '../writeExternalWorkbook'
import { getUniqueDataOutputPath } from '../../config/paths'
import type { SalaryPeriod } from '../../../shared/salaryPeriod'
import { readUnitSettings } from '../unitSettings'
import { loadIntegratedSalaryPrintSheets } from './integratedSalaryPrint'

/**
 * 工资报账页「导出Excel」（本地数据模式）：把页面上显示/打印的三张工资表原样写成一个 Excel。
 *
 * 数据直接取打印用的同一份（loadIntegratedSalaryPrintSheets）：标题行、表头、只保留有数的列、合计行，
 * 已月结的月份读历史工资——与页面、打印、导出 PDF 完全同口径，不另算一遍。
 * 落「数据输出」，文件名带单位和月份，同名自动加序号不覆盖。
 */
export async function exportIntegratedSalaryExcel(period: SalaryPeriod): Promise<{ filePath: string; sheetNames: string[] }> {
  const sheets = await loadIntegratedSalaryPrintSheets(period)
  const unit = await readUnitSettings()
  const workbookSheets = sheets.map(sheet => ({
    name: sheet.name, rows: sheet.rows, merges: sheet.merges ?? [],
    // Preserve print header based Excel column widths.
    columnWidths: (sheet.rows[1] ?? []).map(label => Math.max(8, String(label ?? '').length * 2 + 2))
  }))
  const month = String(period.month).padStart(2, '0')
  const unitName = safeFileNamePart(unit.unitFullName) || '工资表'
  const filePath = await writeExternalWorkbook(
    () => getUniqueDataOutputPath(`工资表_${unitName}_${period.year}-${month}.xlsx`),
    workbookSheets
  )
  return { filePath, sheetNames: sheets.map((sheet) => sheet.name) }
}

function safeFileNamePart(value: string): string {
  return String(value ?? '').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').trim().slice(0, 40)
}
