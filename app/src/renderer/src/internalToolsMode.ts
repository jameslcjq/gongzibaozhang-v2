import { ref } from 'vue'

const STORAGE_KEY = 'gongzi.internalTools.enabled'

function configuredDiagnosticPassword(): string {
  const configured = (import.meta as { env?: Record<string, string | undefined> }).env?.VITE_DIAGNOSTIC_PASSWORD
  return typeof configured === 'string' ? configured.trim() : ''
}

function readInitialValue(): boolean {
  try {
    return window.localStorage.getItem(STORAGE_KEY) === '1'
  } catch {
    return false
  }
}

export const internalToolsEnabled = ref(readInitialValue())

export function setInternalToolsEnabled(enabled: boolean): void {
  internalToolsEnabled.value = enabled
  try {
    if (enabled) window.localStorage.setItem(STORAGE_KEY, '1')
    else window.localStorage.removeItem(STORAGE_KEY)
  } catch {}
}

export function unlockInternalTools(password: string): boolean {
  const expected = configuredDiagnosticPassword()
  if (!expected || password !== expected) return false
  setInternalToolsEnabled(true)
  return true
}
