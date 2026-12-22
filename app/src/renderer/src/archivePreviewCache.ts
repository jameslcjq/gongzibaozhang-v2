/** Bounded per-view cache for decoded preview images, not source-file storage. */
export function createArchivePreviewCache<K, V>(maxEntries = 16, maxBytes = 128 * 1024 * 1024) {
  const items = new Map<K, { value: V; weight: number }>()
  let bytes = 0
  function remove(key: K) {
    const item = items.get(key)
    if (item) bytes -= item.weight
    items.delete(key)
  }
  return {
    get(key: K): V | undefined {
      const item = items.get(key)
      if (!item) return undefined
      items.delete(key)
      items.set(key, item)
      return item.value
    },
    set(key: K, value: V, weight: number) {
      remove(key)
      // Never retain a single oversized or unmeasurable image.
      if (!Number.isFinite(weight) || weight <= 0 || weight > maxBytes) return
      items.set(key, { value, weight })
      bytes += weight
      while (items.size > maxEntries || bytes > maxBytes) {
        const oldest = items.keys().next()
        if (oldest.done) break
        remove(oldest.value)
      }
    },
    delete: remove,
    clear() { items.clear(); bytes = 0 },
    get size() { return items.size },
    get bytes() { return bytes }
  }
}

/** Conservatively count decoded RGBA pixels plus UTF-16 data URL and layout. */
export function archivePreviewBytes(url: string, width: number, height: number, layout: unknown): number {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return Infinity
  return width * height * 4 + url.length * 2 + (JSON.stringify(layout)?.length ?? 0) * 2
}
