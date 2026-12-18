import { getDatabase, get, run } from '../db/connection'
import {
  createDefaultAutoVoucherGenerateRuleLibrary,
  normalizeAutoVoucherGenerateRuleLibrary,
  type AutoVoucherGenerateRuleLibrary
} from '../../shared/autoVoucherGenerateRules'

const STORAGE_KEY = 'auto-voucher-generate-rules'

export async function readAutoVoucherGenerateRuleLibrary(): Promise<AutoVoucherGenerateRuleLibrary> {
  const database = await getDatabase()
  const row = await get<{ value: string }>(
    database,
    'SELECT value FROM app_settings WHERE key = ?',
    [STORAGE_KEY]
  )
  if (!row?.value) return createDefaultAutoVoucherGenerateRuleLibrary()
  try {
    return normalizeAutoVoucherGenerateRuleLibrary(JSON.parse(row.value))
  } catch {
    return createDefaultAutoVoucherGenerateRuleLibrary()
  }
}

export async function writeAutoVoucherGenerateRuleLibrary(
  library: AutoVoucherGenerateRuleLibrary
): Promise<AutoVoucherGenerateRuleLibrary> {
  const database = await getDatabase()
  const normalized = normalizeAutoVoucherGenerateRuleLibrary({
    ...library,
    updatedAt: new Date().toISOString()
  })
  await run(
    database,
    `INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`,
    [STORAGE_KEY, JSON.stringify(normalized)]
  )
  return normalized
}
