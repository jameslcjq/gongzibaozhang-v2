import type { MonthlyPayrollReportSheet } from './types'

export interface SchoolHireReportBundle {
  outputId: number
  period: string
  reportPeriod: string
  version: number
  reimbursement: MonthlyPayrollReportSheet
  accounting: MonthlyPayrollReportSheet
}

/** 同月报表组合只产生副本；不改各自业务记录、推送状态及已生成文件。 */
export function composePayrollReportSheets(regular: MonthlyPayrollReportSheet[], school?: SchoolHireReportBundle | null): MonthlyPayrollReportSheet[] {
  const sheets = regular.map(sheet => ({ ...sheet, columns: [...sheet.columns], rows: sheet.rows.map(row => [...row]) }))
  if (!school) return sheets
  const accounting = sheets.find(sheet => sheet.name === '凭证')
  if (accounting) {
    const number = accounting.columns.indexOf('凭证号')
    if (number < 0 || accounting.rows.some(row => String(row[number]) === '2')) throw new Error('在职报表中的五险一金仍为旧编号，请重新生成后合并；原文件保留')
  }
  for (const incoming of [school.reimbursement, school.accounting]) {
    const target = sheets.find(sheet => sheet.name === incoming.name)
    if (!target) { sheets.push({ ...incoming, columns: [...incoming.columns], rows: incoming.rows.map(row => [...row]) }); continue }
    const columns = [...new Set([...target.columns, ...incoming.columns])]
    const align = (source: MonthlyPayrollReportSheet, row: Array<string | number>) => columns.map(name => {
      const index = source.columns.indexOf(name)
      return index < 0 ? '' : row[index] ?? ''
    })
    const rows = [...target.rows.map(row => align(target, row)), ...incoming.rows.map(row => align(incoming, row))]
    target.columns = columns
    target.rows = incoming.name === '凭证' ? rows.sort((a, b) => Number(a[columns.indexOf('凭证号')]) - Number(b[columns.indexOf('凭证号')]))
      : rows.sort((a, b) => reimbursementOrder(a) - reimbursementOrder(b))
  }
  return sheets
}

function reimbursementOrder(row: Array<string | number>): number {
  const name = String(row[0])
  return name.includes('校聘') ? 2 : name.includes('五险') ? 3 : 1
}
