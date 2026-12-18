/**
 * 渲染进程只能看到历史路径字符串，无法可靠判断主进程文件是否仍存在。
 * 有报表快照时即使路径齐全也请求后端检查；后端会复用现存文件、只补缺失文件。
 */
export function shouldEnsureImportFiles(hasReportSnapshot: boolean, hasAllRequiredPaths: boolean): boolean {
  return hasReportSnapshot || !hasAllRequiredPaths
}

export function canRequestImportFileRebuild(hasReportSnapshot: boolean): boolean {
  return hasReportSnapshot
}
