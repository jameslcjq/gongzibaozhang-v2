/**
 * 工资档案采集默认批次号生成（按本机本地日期，禁止使用 UTC toISOString 截取日期）。
 */
export function formatLocalArchiveBatchId(now: Date = new Date()): string {
  const yyyy = now.getFullYear()
  const mm = String(now.getMonth() + 1).padStart(2, '0')
  const dd = String(now.getDate()).padStart(2, '0')
  return `${yyyy}-${mm}-${dd} 自动采集`
}

/**
 * 解析本次导入使用的批次号：
 * - 用户明确输入非空批次名时，原样保留；
 * - 留空时在本次导入当下按本地日期实时生成（覆盖午夜、凌晨、上午 8 点及页面跨日）。
 */
export function resolveArchiveImportBatchId(userInput: string | undefined | null, now: Date = new Date()): string {
  const trimmed = String(userInput ?? '').trim()
  return trimmed || formatLocalArchiveBatchId(now)
}
