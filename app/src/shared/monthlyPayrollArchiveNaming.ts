/** 去掉旧版本加在工资输出文件名里的“工资报账”标记。 */
export function stripMonthlyPayrollFileNameMarker(sourceName: string): string {
  const cleaned = sourceName
    .replace(/工资报账月结[_-]?/g, '')
    .replace(/工资报账[_-]?/g, '')
    .replace(/_{2,}/g, '_')
    .replace(/^[_-]+/, '')
  return /^\.[^.]+$/.test(cleaned) ? `文件${cleaned}` : (cleaned || '文件')
}

/** 月结归档文件命名：保留用途、归档日期和原文件名，不保留“工资报账”字样。 */
export function buildMonthlyPayrollArchiveFileName(
  label: string,
  archiveDate: string,
  sourceName: string
): string {
  return `${label}_${archiveDate}_${stripMonthlyPayrollFileNameMarker(sourceName)}`
}

/**
 * 识别新旧两种归档名。旧版本已经归档的文件仍要能用于打印、反月结和源文件恢复。
 */
export function isMonthlyPayrollArchivedFileForLabel(
  name: string,
  label: string,
  originalName: string
): boolean {
  const cleanedOriginalName = stripMonthlyPayrollFileNameMarker(originalName)
  return (
    name === `${label}_${originalName}` ||
    (name.startsWith(`${label}_`) && name.endsWith(`_${originalName}`)) ||
    name === `${label}_${cleanedOriginalName}` ||
    (name.startsWith(`${label}_`) && name.endsWith(`_${cleanedOriginalName}`)) ||
    (name.startsWith(`工资报账月结_${label}_`) && name.endsWith(`_${originalName}`))
  )
}

/**
 * 从月结归档清单里找某个原始源文件的归档副本。浏览器端和主进程共用同一口径，
 * 避免历史工资表只回退了工资文件、却仍拿已经搬走的个税原路径。
 */
export function findMonthlyPayrollArchivedSourcePaths(
  archiveManifest: readonly string[],
  originalPath: string | null | undefined,
  labels: readonly string[]
): string[] {
  if (!originalPath) return []
  const originalName = fileNameFromPath(originalPath)
  return archiveManifest.filter((filePath) =>
    labels.some((label) =>
      isMonthlyPayrollArchivedFileForLabel(fileNameFromPath(filePath), label, originalName)
    )
  )
}

function fileNameFromPath(filePath: string): string {
  return filePath.split(/[/\\]/).pop() ?? filePath
}
