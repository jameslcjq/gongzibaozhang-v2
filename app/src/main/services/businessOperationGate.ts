import { AsyncLocalStorage } from 'node:async_hooks'
import { ImportDeferredError } from './importDeferred'

type Owner = { active: boolean }
const context = new AsyncLocalStorage<Owner>()
const active = new Set<Owner>()
let exclusive: { owner: Owner; label: string } | undefined

/** 跟踪整个业务操作，包括其中的异步文件步骤；同一次调用内的子服务共用身份。 */
export async function withBusinessOperation<T>(operation: () => Promise<T>): Promise<T> {
  const owner = context.getStore()
  if (exclusive && exclusive.owner !== owner) throw new ImportDeferredError(`正在${exclusive.label}，请等待完成后重试`)
  if (owner?.active) return operation()
  const next = { active: true }
  active.add(next)
  try { return await context.run(next, operation) }
  finally { next.active = false; active.delete(next) }
}

/** 不等待其他操作，以免一个入口持有资源、另一个入口等待自身造成死锁。 */
export function withExclusiveBusinessOperation<T>(label: string, operation: () => Promise<T>): Promise<T> {
  return withBusinessOperation(async () => {
    const owner = context.getStore()!
    if (active.size !== 1) throw new ImportDeferredError('其他业务操作尚未结束，请等待完成后重试')
    if (exclusive) return operation()
    exclusive = { owner, label }
    try { return await operation() }
    finally { exclusive = undefined }
  })
}
