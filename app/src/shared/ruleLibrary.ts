import {
  createDefaultAutoVoucherGenerateRuleLibrary,
  normalizeAutoVoucherGenerateRuleLibrary,
  type AutoVoucherGenerateRuleLibrary
} from './autoVoucherGenerateRules'
import {
  createDefaultVoucherCheckRuleLibrary,
  normalizeVoucherCheckRuleLibrary,
  type VoucherCheckRuleLibrary
} from './voucherCheckRules'

export const UNIFIED_RULE_LIBRARY_KIND = 'gongzi-unified-rule-library'
export const UNIFIED_RULE_LIBRARY_SCHEMA_VERSION = 1
export const UNIFIED_RULE_LIBRARY_VERSION = '1.0.0'

export type UnifiedRuleLibrary = {
  kind: typeof UNIFIED_RULE_LIBRARY_KIND
  schemaVersion: typeof UNIFIED_RULE_LIBRARY_SCHEMA_VERSION
  libraryVersion: string
  name: string
  voucherCheckRules: VoucherCheckRuleLibrary
  autoVoucherGenerateRules: AutoVoucherGenerateRuleLibrary
  updatedAt?: string
}

export type UnifiedRuleLibraryFileResult =
  | { ok: true; filePath: string; library: UnifiedRuleLibrary }
  | { ok: false; canceled?: boolean; reason: string }

export function createDefaultUnifiedRuleLibrary(): UnifiedRuleLibrary {
  return {
    kind: UNIFIED_RULE_LIBRARY_KIND,
    schemaVersion: UNIFIED_RULE_LIBRARY_SCHEMA_VERSION,
    libraryVersion: UNIFIED_RULE_LIBRARY_VERSION,
    name: '规则库',
    voucherCheckRules: createDefaultVoucherCheckRuleLibrary(),
    autoVoucherGenerateRules: createDefaultAutoVoucherGenerateRuleLibrary(),
    updatedAt: new Date().toISOString()
  }
}

export function isUnifiedRuleLibraryInput(input: unknown): boolean {
  if (!input || typeof input !== 'object') return false
  const source = input as Partial<UnifiedRuleLibrary>
  return Boolean(source.voucherCheckRules && source.autoVoucherGenerateRules)
}

export function normalizeUnifiedRuleLibrary(input: unknown): UnifiedRuleLibrary {
  const fallback = createDefaultUnifiedRuleLibrary()
  if (!input || typeof input !== 'object') return fallback
  const source = input as Partial<UnifiedRuleLibrary>
  return {
    kind: UNIFIED_RULE_LIBRARY_KIND,
    schemaVersion: UNIFIED_RULE_LIBRARY_SCHEMA_VERSION,
    libraryVersion: String(source.libraryVersion || fallback.libraryVersion),
    name: String(source.name || fallback.name),
    voucherCheckRules: normalizeVoucherCheckRuleLibrary(source.voucherCheckRules),
    autoVoucherGenerateRules: normalizeAutoVoucherGenerateRuleLibrary(source.autoVoucherGenerateRules),
    updatedAt: source.updatedAt || fallback.updatedAt
  }
}
