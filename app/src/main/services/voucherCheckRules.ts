import { getDatabase, get, run, type DatabaseConnection } from '../db/connection'
import {
  createDefaultVoucherCheckRuleLibrary,
  normalizeVoucherCheckRuleLibrary,
  type VoucherCheckRuleLibrary
} from '../../shared/voucherCheckRules'
export const VOUCHER_CHECK_RULES_STORAGE_KEY = 'voucher-check-rules'

export async function readVoucherCheckRuleLibrary(): Promise<VoucherCheckRuleLibrary> {
  const database = await getDatabase()
  const row = await get<{ value: string }>(
    database,
    'SELECT value FROM app_settings WHERE key = ?',
    [VOUCHER_CHECK_RULES_STORAGE_KEY]
  )
  if (!row?.value) return createDefaultVoucherCheckRuleLibrary()
  let parsed: unknown
  try {
    parsed = JSON.parse(row.value)
  } catch {
    throw new Error(
      `凭证检查规则配置（${VOUCHER_CHECK_RULES_STORAGE_KEY}）JSON 已损坏，已保留数据库原文以防默认配置静默覆盖；请先修复或明确恢复默认规则后再保存`
    )
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(
      `凭证检查规则配置（${VOUCHER_CHECK_RULES_STORAGE_KEY}）结构已损坏，已保留数据库原文以防默认配置静默覆盖；请先修复或明确恢复默认规则后再保存`
    )
  }
  return normalizeVoucherCheckRuleLibrary(parsed)
}

export async function persistVoucherCheckRuleLibraryInTx(
  database: DatabaseConnection,
  library: VoucherCheckRuleLibrary
): Promise<VoucherCheckRuleLibrary> {
  const normalized = normalizeVoucherCheckRuleLibrary({
    ...library,
    updatedAt: new Date().toISOString()
  })
  await run(
    database,
    `INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`,
    [VOUCHER_CHECK_RULES_STORAGE_KEY, JSON.stringify(normalized)]
  )
  return normalized
}

export async function writeVoucherCheckRuleLibrary(
  library: VoucherCheckRuleLibrary
): Promise<VoucherCheckRuleLibrary> {
  const database = await getDatabase()
  return persistVoucherCheckRuleLibraryInTx(database, library)
}

