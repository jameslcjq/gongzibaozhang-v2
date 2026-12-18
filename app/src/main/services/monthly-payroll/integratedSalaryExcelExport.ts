import * as XLSX from 'xlsx'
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
  const workbook = XLSX.utils.book_new()
  for (const sheet of sheets) {
    const worksheet = XLSX.utils.aoa_to_sheet(sheet.rows)
    worksheet['!merges'] = (sheet.merges ?? []).map((range) => XLSX.utils.decode_range(range))
    // 打印用的是像素宽；Excel 里按表头字数给宽，中文列名不至于挤成一团。
    const header = sheet.rows[1] ?? []
    worksheet['!cols'] = header.map((label) => ({ wch: Math.max(8, String(label ?? '').length * 2 + 2) }))
    XLSX.utils.book_append_sheet(workbook, worksheet, sheet.name)
  }
  const month = String(period.month).padStart(2, '0')
  const unitName = safeFileNamePart(unit.unitFullName) || '工资表'
  const filePath = getUniqueDataOutputPath(`工资表_${unitName}_${period.year}-${month}.xlsx`)
  XLSX.writeFile(workbook, filePath)
  return { filePath, sheetNames: sheets.map((sheet) => sheet.name) }
}

function safeFileNamePart(value: string): string {
  return String(value ?? '').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').trim().slice(0, 40)
}
