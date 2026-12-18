import type { ExcelImportLog } from '@shared/types'

// appShellHelpers：从组件抽出的纯工具/常量/类型（无响应式依赖）。

export const ALL_PAGE_SIZE = 100000

export function noticeKindText(log: ExcelImportLog): string {
  if (log.worksheetName === '工作流') return log.ok ? '工作流完成' : '系统提醒'
  return log.ok ? '导入成功' : '导入失败'
}

export function notificationStatusText(log: ExcelImportLog): string {
  if (log.worksheetName === '工作流') return log.ok ? '完成' : '提示'
  return log.ok ? '成功' : '失败'
}
