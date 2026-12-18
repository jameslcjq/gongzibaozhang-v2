import { getDatabase, get, run } from '../db/connection'
import { readWorksheetMetadata } from '../db/metadata'
import { quoteIdentifier } from '../db/schema'
import { withExclusiveBusinessOperation } from './businessOperationGate'
import type {
  SalaryExportSaltype,
  UnitSettings,
  UnitSettingsLockState
} from '../../shared/types'
import { ensureSchoolLookupSeed } from './schoolLookup'

const STORAGE_KEY = 'unit'
const retainedBaseTables = new Set(['乡镇工作年限对照', '学校对照表'])
const businessLockTables = [
  { table: 'history_salary_periods', name: '历史工资期间' },
  { table: 'history_salary_records', name: '历史工资明细' },
  { table: 'temporary_payroll_periods', name: '临聘工资期间' },
  { table: 'temporary_payroll_records', name: '临聘工资明细' }
] as const

export const defaultSalaryExportSaltypes: SalaryExportSaltype[] = [
  { saltype_id: '2', saltype_name: '002事业' },
  // 实测：内网下拉里 "006事业退休" 的真实 saltypeid 是 5
  { saltype_id: '5', saltype_name: '事业退休' }
]

export const defaultUnitSettings: UnitSettings = {
  unitFullName: '',
  unitImportCode: '',
  schoolLevel: '小学教育',
  functionCode: '2050202',
  retiredFunctionCode: '2210202',
  retiredFunctionName: '退休提租补贴',
  budgetActiveCode: '',
  budgetRetiredCode: '',
  socialPayeeName: '',
  socialPayeeBank: '',
  socialPayeeAccount: '',
  taxPayeeSameAsSocial: true,
  taxPayeeName: '',
  taxPayeeBank: '',
  taxPayeeAccount: '',
  housingPayeeName: '',
  housingPayeeBank: '',
  housingPayeeAccount: '',
  salaryExportSaltypes: defaultSalaryExportSaltypes.map((t) => ({ ...t })),
  hasTemporaryStaff: false,
  schoolHireSalaryPeriodMode: 'previous-month',
  largeMedicalMonthlyRate: 5
}

export async function readUnitSettings(): Promise<UnitSettings> {
  const database = await getDatabase()
  await ensureSchoolLookupSeed(database)
  const row = await get<{ value: string }>(
    database,
    'SELECT value FROM app_settings WHERE key = ?',
    [STORAGE_KEY]
  )
  if (!row?.value) return { ...defaultUnitSettings }
  let parsed: Partial<UnitSettings>
  try {
    const raw = JSON.parse(row.value)
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new Error('单位设置格式无效')
    }
    parsed = raw as Partial<UnitSettings>
  } catch (error) {
    throw new Error(`单位设置数据损坏，请检查配置或从备份恢复：${error instanceof Error ? error.message : String(error)}`)
  }
  const parsedRate = parsed.largeMedicalMonthlyRate === null || parsed.largeMedicalMonthlyRate === undefined || String(parsed.largeMedicalMonthlyRate).trim() === ''
    ? NaN
    : Number(parsed.largeMedicalMonthlyRate)
  return {
    ...defaultUnitSettings,
    ...parsed,
    largeMedicalMonthlyRate: Number.isFinite(parsedRate) && parsedRate >= 0
      ? Math.round(parsedRate * 100) / 100
      : defaultUnitSettings.largeMedicalMonthlyRate,
    schoolHireSalaryPeriodMode: parsed.schoolHireSalaryPeriodMode === 'current-month'
      ? 'current-month'
      : 'previous-month'
  }
}

function assignUnitSettingsKey<K extends keyof UnitSettings>(
  target: UnitSettings,
  source: UnitSettings,
  key: K
): void {
  target[key] = source[key]
}

export function writeUnitSettings(settings: UnitSettings): Promise<UnitSettings> {
  return withExclusiveBusinessOperation('保存单位设置', () => writeUnitSettingsUnlocked(settings))
}

async function writeUnitSettingsUnlocked(settings: UnitSettings): Promise<UnitSettings> {
  const database = await getDatabase()
  if (settings.schoolHireSalaryPeriodMode !== 'current-month' && settings.schoolHireSalaryPeriodMode !== 'previous-month') {
    throw new Error('校聘工资发放月份设置无效')
  }
  const rawRate = (settings as unknown as { largeMedicalMonthlyRate?: unknown }).largeMedicalMonthlyRate
  const parsedRate = rawRate === null || rawRate === undefined || String(rawRate).trim() === ''
    ? NaN
    : Number(rawRate)
  if (!Number.isFinite(parsedRate) || parsedRate < 0) {
    throw new Error('大额医疗每人每月标准必须为不小于 0 的有效数字')
  }
  const normalizedSettings: UnitSettings = {
    ...settings,
    largeMedicalMonthlyRate: Math.round(parsedRate * 100) / 100,
  }
  const lockState = await getUnitSettingsLockState()
  if (lockState.locked) {
    const current = await readUnitSettings()
    // 锁定后仍可修改：预算项目编码、缴存账户。
    // 切换月必须允许在已有业务数据时启用/清空，否则这个回退开关实际无法使用。
    const allowedLockedKeys = new Set<keyof UnitSettings>([
      'budgetActiveCode',
      'budgetRetiredCode',
      'socialPayeeName',
      'socialPayeeBank',
      'socialPayeeAccount',
      'taxPayeeSameAsSocial',
      'taxPayeeName',
      'taxPayeeBank',
      'taxPayeeAccount',
      'housingPayeeName',
      'housingPayeeBank',
      'housingPayeeAccount',
      // 单位随时可能开始或停止用临时人员，锁死它等于让这个开关不可用。
      'hasTemporaryStaff',
      // 发放月份是校聘工资报账口径，单位有历史业务后仍需允许纠正。
      'schoolHireSalaryPeriodMode',
      // 大额医疗标准会随政策调整，锁死它就没法跟着改。
      'largeMedicalMonthlyRate',
    ])
    const keys = Object.keys(defaultUnitSettings) as Array<keyof UnitSettings>
    const changedLockedKey = keys.find((key) => {
      if (allowedLockedKeys.has(key)) return false
      return JSON.stringify(current[key] ?? '') !== JSON.stringify(normalizedSettings[key] ?? '')
    })
    if (changedLockedKey) {
      const tableNames = lockState.tables.slice(0, 3).map((item) => item.name).join('、')
      const suffix = lockState.tables.length > 3 ? '等' : ''
      throw new Error(
        `系统已有业务数据（${tableNames}${suffix}），只能修改预算项目编码和五险/个税/公积金缴存账户`
      )
    }
    const merged: UnitSettings = { ...current }
    allowedLockedKeys.forEach((key) => {
      assignUnitSettingsKey(merged, normalizedSettings, key)
    })
    await run(
      database,
      `INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`,
      [STORAGE_KEY, JSON.stringify(merged)]
    )
    return merged
  }
  const merged: UnitSettings = { ...defaultUnitSettings, ...normalizedSettings }
  await run(
    database,
    `INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`,
    [STORAGE_KEY, JSON.stringify(merged)]
  )
  return merged
}

export async function getUnitSettingsLockState(): Promise<UnitSettingsLockState> {
  const database = await getDatabase()
  await ensureSchoolLookupSeed(database)

  const tables: UnitSettingsLockState['tables'] = []
  for (const worksheet of readWorksheetMetadata()) {
    if (retainedBaseTables.has(worksheet.name)) continue
    const row = await get<{ total: number }>(
      database,
      `SELECT COUNT(*) AS total FROM ${quoteIdentifier(worksheet.name)}`
    )
    const rows = row?.total ?? 0
    if (rows > 0) tables.push({ name: worksheet.name, rows })
  }

  const payrollRuns = await get<{ total: number }>(
    database,
    `SELECT COUNT(*) AS total FROM monthly_payroll_runs`
  )
  if ((payrollRuns?.total ?? 0) > 0) {
    tables.push({ name: '工资报账记录', rows: payrollRuns?.total ?? 0 })
  }

  // 单位信息同样决定报账、独立历史工资及临聘工资的归属；清空当前工资不能解除这些数据的单位锁。
  // 缓存、日志和待处理文件不属于已形成的业务事实，不参与锁定。
  for (const item of businessLockTables) {
    const row = await get<{ total: number }>(
      database,
      `SELECT COUNT(*) AS total FROM ${quoteIdentifier(item.table)}`
    )
    const rows = row?.total ?? 0
    if (rows > 0) tables.push({ name: item.name, rows })
  }

  const rowCount = tables.reduce((sum, item) => sum + item.rows, 0)
  return {
    locked: rowCount > 0,
    rowCount,
    tables
  }
}
