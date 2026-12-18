import { get, getDatabase, run } from '../../db/connection'
import type {
  MonthlyPayrollDataSourceMode,
  MonthlyPayrollSettings,
  MonthlyPayrollTaxField
} from '../../../shared/types'

// 这个键在 app_settings 同步白名单内（shared/sync/appSettingsPolicy.ts 的 SYNC_EXACT_KEYS），
// 所以存在这里的月结业务配置会在两台客户端之间同步。
const STORAGE_KEY = 'monthly-payroll'

export const monthlyPayrollTaxFields: MonthlyPayrollTaxField[] = [
  '补扣工资',
  '当月个人所得税'
]

export const monthlyPayrollDataSourceModes: MonthlyPayrollDataSourceMode[] = [
  'salary-workbook',
  'integrated'
]

export const defaultMonthlyPayrollSettings: MonthlyPayrollSettings = {
  taxField: '补扣工资',
  // 工资表是默认口径：未经用户明确切换，不得替换为一体化模式（AGENTS.md General §2）。
  dataSourceMode: 'salary-workbook',
  remoteTownshipAllowance: 0
}

export function normalizeMonthlyPayrollTaxField(value: unknown): MonthlyPayrollTaxField {
  return monthlyPayrollTaxFields.includes(value as MonthlyPayrollTaxField)
    ? value as MonthlyPayrollTaxField
    : defaultMonthlyPayrollSettings.taxField
}

export function normalizeMonthlyPayrollDataSourceMode(
  value: unknown
): MonthlyPayrollDataSourceMode {
  return monthlyPayrollDataSourceModes.includes(value as MonthlyPayrollDataSourceMode)
    ? (value as MonthlyPayrollDataSourceMode)
    : defaultMonthlyPayrollSettings.dataSourceMode
}

export function inactiveMonthlyPayrollTaxField(
  taxField: MonthlyPayrollTaxField
): MonthlyPayrollTaxField {
  return taxField === '补扣工资' ? '当月个人所得税' : '补扣工资'
}

function normalizeAllowance(value: unknown): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed * 100) / 100 : 0
}

export async function readMonthlyPayrollSettings(): Promise<MonthlyPayrollSettings> {
  const database = await getDatabase()
  const row = await get<{ value: string }>(
    database,
    'SELECT value FROM app_settings WHERE key = ?',
    [STORAGE_KEY]
  )
  if (!row?.value) return { ...defaultMonthlyPayrollSettings }
  try {
    const parsed = JSON.parse(row.value) as Partial<MonthlyPayrollSettings>
    return {
      ...defaultMonthlyPayrollSettings,
      // 已确认统一使用补扣工资；保留历史记录解析函数，避免改写历史展示。
      taxField: defaultMonthlyPayrollSettings.taxField,
      dataSourceMode: normalizeMonthlyPayrollDataSourceMode(parsed.dataSourceMode),
      remoteTownshipAllowance: normalizeAllowance(parsed.remoteTownshipAllowance)
    }
  } catch {
    return { ...defaultMonthlyPayrollSettings }
  }
}

/**
 * 合并式更新：只覆盖显式传入的字段。
 *
 * 必须是合并而不是整体替换——「保存个税规则」只传 taxField，若按整体替换处理，
 * 会把同一个键里的权威来源一并重置成默认值，用户的口径选择被静默改掉。
 */
export async function writeMonthlyPayrollSettings(
  settings: Partial<MonthlyPayrollSettings>
): Promise<MonthlyPayrollSettings> {
  const database = await getDatabase()
  const current = await readMonthlyPayrollSettings()
  const merged: MonthlyPayrollSettings = {
    taxField: defaultMonthlyPayrollSettings.taxField,
    dataSourceMode: normalizeMonthlyPayrollDataSourceMode(
      settings.dataSourceMode ?? current.dataSourceMode
    ),
    remoteTownshipAllowance: normalizeAllowance(settings.remoteTownshipAllowance ?? current.remoteTownshipAllowance)
  }
  await run(
    database,
    `INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`,
    [STORAGE_KEY, JSON.stringify(merged)]
  )
  return merged
}
