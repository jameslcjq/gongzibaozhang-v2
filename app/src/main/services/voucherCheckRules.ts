import { getDatabase, get, run } from '../db/connection'
import {
  createDefaultVoucherCheckRuleLibrary,
  normalizeVoucherCheckRuleLibrary,
  type VoucherCheckRuleLibrary
} from '../../shared/voucherCheckRules'
const STORAGE_KEY = 'voucher-check-rules'

export async function readVoucherCheckRuleLibrary(): Promise<VoucherCheckRuleLibrary> {
  const database = await getDatabase()
  const row = await get<{ value: string }>(
    database,
    'SELECT value FROM app_settings WHERE key = ?',
    [STORAGE_KEY]
  )
  if (!row?.value) return createDefaultVoucherCheckRuleLibrary()
  try {
    return normalizeVoucherCheckRuleLibrary(JSON.parse(row.value))
  } catch {
    return createDefaultVoucherCheckRuleLibrary()
  }
}

export async function writeVoucherCheckRuleLibrary(
  library: VoucherCheckRuleLibrary
): Promise<VoucherCheckRuleLibrary> {
  const database = await getDatabase()
  const normalized = normalizeVoucherCheckRuleLibrary({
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

