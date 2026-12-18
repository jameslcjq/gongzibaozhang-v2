/** 月结/反月结与工作表导入共用队列，避免异步文件操作期间穿插工资写入。
 * 队列内任务不得再次排入并等待本队列；调用边界保持在三个公开服务入口。
 */
let tail: Promise<unknown> = Promise.resolve()

export function withPayrollImportQueue<T>(operation: () => Promise<T>): Promise<T> {
  const next = tail.then(operation, operation)
  tail = next.catch(() => undefined)
  return next
}
