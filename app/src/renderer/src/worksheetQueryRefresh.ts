import { watch, type WatchSource } from 'vue'

/** Wait until selection/reset watchers settle. A single change may update several query fields. */
export function watchWorksheetQuery(sources: WatchSource<unknown>[], reload: () => unknown) {
  return watch(sources, () => { void reload() }, { flush: 'post' })
}

/**
 * Coalesce only concurrent passive reads for the same exact query/session.
 * Explicit refreshes (e.g. after a write) always start a new read.
 * A cleared or superseded request cannot clear the newer in-flight slot.
 */
export function createWorksheetReadGate() {
  let current: { scope: object; key: string; promise: Promise<void> } | undefined
  return {
    start(scope: object, key: string, run: () => Promise<void>, passive: boolean): Promise<void> {
      if (passive && current?.scope === scope && current.key === key) return current.promise
      const promise = Promise.resolve().then(run)
      const entry = { scope, key, promise }
      current = entry
      const clear = () => { if (current === entry) current = undefined }
      void promise.then(clear, clear)
      return promise
    },
    invalidate() { current = undefined }
  }
}
