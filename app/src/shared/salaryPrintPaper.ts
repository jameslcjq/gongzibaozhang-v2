/**
 * 工资表打印纸张口径。主进程、preload、渲染进程共用同一份定义与归一化，
 * 免得三处各写一遍 `=== 'a4' ? 'a4' : 'small'`，加第三种纸时漏改一处就悄悄降级。
 */

import type { SalaryPrintExtraSheet, SalaryPrintPaper } from './types'

export const SALARY_PRINT_PAPERS: SalaryPrintPaper[] = ['small', 'a4']

export const SALARY_PRINT_PAPER_LABELS: Record<SalaryPrintPaper, string> = {
  small: 'A4 裁剪版（210×130）',
  a4: 'A4 整页'
}

/** 读设置时归一化：认不出的值一律回落到默认的 210*130 通用贴顶模式。 */
export function normalizeSalaryPrintPaper(value: unknown): SalaryPrintPaper {
  return value === 'a4' ? 'a4' : 'small'
}

/**
 * Vue 的响应式数组不能直接通过 Electron IPC；逐层复制成只含字符串、数字和普通数组的载荷。
 */
export function cloneSalaryPrintExtraSheet(sheet: SalaryPrintExtraSheet): SalaryPrintExtraSheet {
  return {
    name: String(sheet.name),
    rows: sheet.rows.map((row) => row.map((cell) => cell)),
    merges: sheet.merges ? [...sheet.merges] : undefined,
    columnWidths: sheet.columnWidths ? [...sheet.columnWidths] : undefined
  }
}
