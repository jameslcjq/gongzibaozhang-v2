/**
 * 忙碌闸门：生成报表、月结、导入这类长操作期间，自动同步跳过本轮（见 autoSync.ts）。
 * 单独成模块，让导入监控等调用方不必连带加载同步引擎。
 */
const busy = new Map<number, string>()
let busySeq = 0

/** 标记一段不宜被自动同步打断的操作，返回释放函数。 */
export function markSyncBusy(label: string): () => void {
  const id = ++busySeq
  busy.set(id, label)
  return () => {
    busy.delete(id)
  }
}

export async function withSyncBusy<T>(label: string, task: () => Promise<T>): Promise<T> {
  const release = markSyncBusy(label)
  try {
    return await task()
  } finally {
    release()
  }
}

export function currentSyncBusyLabels(): string[] {
  return [...busy.values()]
}

export function busySize(): number {
  return busy.size
}
