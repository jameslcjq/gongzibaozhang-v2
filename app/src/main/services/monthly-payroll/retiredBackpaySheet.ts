import type { MonthlyPayrollReportSheet } from '../../../shared/types'

/** 一体化退休补发导入模板的 8 列（用户提供的样例 `补发工资-019036*.xls`）。 */
export const RETIRED_BACKPAY_COLUMNS = [
  '证件号码',
  '月份',
  '姓名',
  '工资类别',
  '业务年度',
  '住房补贴',
  '补发工资',
  '其他一'
] as const

/**
 * 报表里的「退休补发工资」页。它同时是退休补发文件的素材：落盘时工作表改名为「补发工资」，
 * 与一体化退休补发模板一致；报表里用不同的名字，免得和在职的「补发工资」页混在一起。
 */
export const RETIRED_BACKPAY_SHEET_NAME = '退休补发工资'

export function buildRetiredBackpaySheet(rows: Array<Array<string | number>>): MonthlyPayrollReportSheet | null {
  if (!rows.length) return null
  return {
    name: RETIRED_BACKPAY_SHEET_NAME,
    columns: [...RETIRED_BACKPAY_COLUMNS],
    columnWidths: [20, 6, 10, 10, 10, 10, 10, 9],
    rows
  }
}
