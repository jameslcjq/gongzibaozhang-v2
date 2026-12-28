import { getDatabase, get, run, type DatabaseConnection } from '../db/connection'
import {
  createDefaultAutoVoucherGenerateRuleLibrary,
  normalizeAutoVoucherGenerateRuleLibrary,
  type AutoVoucherGenerateRuleLibrary
} from '../../shared/autoVoucherGenerateRules'

export const AUTO_VOUCHER_GENERATE_RULES_STORAGE_KEY = 'auto-voucher-generate-rules'

export async function readAutoVoucherGenerateRuleLibrary(): Promise<AutoVoucherGenerateRuleLibrary> {
  const database = await getDatabase()
  const row = await get<{ value: string }>(
    database,
    'SELECT value FROM app_settings WHERE key = ?',
    [AUTO_VOUCHER_GENERATE_RULES_STORAGE_KEY]
  )
  if (!row?.value) return createDefaultAutoVoucherGenerateRuleLibrary()
  let parsed: unknown
  try {
    parsed = JSON.parse(row.value)
  } catch {
    throw new Error(
      `自动生成凭证规则配置（${AUTO_VOUCHER_GENERATE_RULES_STORAGE_KEY}）JSON 已损坏，已保留数据库原文以防默认配置静默覆盖；请先修复或明确恢复默认规则后再保存`
    )
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(
      `自动生成凭证规则配置（${AUTO_VOUCHER_GENERATE_RULES_STORAGE_KEY}）结构已损坏，已保留数据库原文以防默认配置静默覆盖；请先修复或明确恢复默认规则后再保存`
    )
  }
  return normalizeAutoVoucherGenerateRuleLibrary(parsed)
}

export async function persistAutoVoucherGenerateRuleLibraryInTx(
  database: DatabaseConnection,
  library: AutoVoucherGenerateRuleLibrary
): Promise<AutoVoucherGenerateRuleLibrary> {
  const normalized = normalizeAutoVoucherGenerateRuleLibrary({
    ...library,
    updatedAt: new Date().toISOString()
  })
  await run(
    database,
    `INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`,
    [AUTO_VOUCHER_GENERATE_RULES_STORAGE_KEY, JSON.stringify(normalized)]
  )
  return normalized
}

export async function writeAutoVoucherGenerateRuleLibrary(
  library: AutoVoucherGenerateRuleLibrary
): Promise<AutoVoucherGenerateRuleLibrary> {
  const database = await getDatabase()
  return persistAutoVoucherGenerateRuleLibraryInTx(database, library)
}
