import { reactive } from 'vue'

export type SettingsSection = 'unit' | 'salary' | 'external' | 'voucher' | 'budget' | 'backup' | 'recycle' | 'about'
export const licensedSettingsSections: readonly SettingsSection[] = ['salary', 'external', 'voucher', 'budget', 'recycle']

export function sectionsForSettingsTab(tab: string, view: 'backup' | 'recycle', licensed: boolean): SettingsSection[] {
  switch (tab) {
    case 'unit': return ['unit']
    case 'salary': return licensed ? ['unit', 'salary'] : []
    case 'external-sites': return licensed ? ['external'] : []
    case 'voucher-rules': return licensed ? ['voucher'] : []
    case 'budget-rules': return licensed ? ['budget'] : []
    case 'database': return view === 'backup' ? ['backup'] : licensed ? ['recycle'] : []
    case 'about': return ['about']
    default: return []
  }
}

type ReadSection = (isCurrent: () => boolean) => Promise<boolean>

/** Each open/database/licence scope owns its reads; invalidated responses cannot paint a later scope. */
export function createSettingsPanelReads() {
  const ready = reactive(new Set<SettingsSection>())
  const busy = reactive(new Set<SettingsSection>())
  const generation = new Map<SettingsSection, number>()
  const pending = new Map<SettingsSection, Promise<void>>()
  const currentGeneration = (key: SettingsSection) => generation.get(key) ?? 0

  function invalidate(keys: readonly SettingsSection[] = ['unit', 'salary', 'external', 'voucher', 'budget', 'backup', 'recycle', 'about']) {
    for (const key of keys) {
      generation.set(key, currentGeneration(key) + 1)
      ready.delete(key)
      busy.delete(key)
      pending.delete(key)
    }
  }

  function load(key: SettingsSection, read: ReadSection, force = false): Promise<void> {
    const existing = pending.get(key)
    if (existing) {
      if (!force) return existing
      const at = currentGeneration(key)
      return existing.then(() => currentGeneration(key) === at ? load(key, read, true) : undefined)
    }
    if (!force && ready.has(key)) return Promise.resolve()
    const at = currentGeneration(key)
    const isCurrent = () => currentGeneration(key) === at
    ready.delete(key)
    busy.add(key)
    const request = Promise.resolve()
      .then(() => isCurrent() ? read(isCurrent) : false)
      .then(ok => { if (ok && isCurrent()) ready.add(key) })
      .catch(() => { /* failure leaves the section unavailable and retryable */ })
      .finally(() => {
        if (isCurrent()) {
          busy.delete(key)
          if (pending.get(key) === request) pending.delete(key)
        }
      })
    pending.set(key, request)
    return request
  }

  return { ready, busy, invalidate, load }
}
