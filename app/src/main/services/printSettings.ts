import { get, getDatabase, run } from '../db/connection'
import type { MonthlyPayrollPrintSettings } from '../../shared/types'
import { normalizeSalaryPrintPaper } from '../../shared/salaryPrintPaper'
import { migratePrintProfiles } from '../../shared/reportPrintSettings'

const STORAGE_KEY = 'monthlyPayrollPrintSettings'
const VOUCHER_OFFSET_PRESET_VERSION = 1
const DEFAULT_REPORT_OFFSET_X_MM = 3
const DEFAULT_REPORT_SCALE_PERCENT = 100
const DEFAULT_VOUCHER_OFFSET_MM = 10
// A4 供纸，只使用顶部 210×130mm，打印后裁剪。
const DEFAULT_SALARY_PAPER: MonthlyPayrollPrintSettings['salaryPaper'] = 'small'

export const defaultMonthlyPayrollPrintSettings: MonthlyPayrollPrintSettings = {
  reportPrinterName: '',
  reportOffsetX: DEFAULT_REPORT_OFFSET_X_MM,
  reportScale: DEFAULT_REPORT_SCALE_PERCENT,
  voucherPrinterName: '',
  voucherOffsetX: DEFAULT_VOUCHER_OFFSET_MM,
  voucherOffsetY: DEFAULT_VOUCHER_OFFSET_MM,
  voucherOffsetPresetVersion: VOUCHER_OFFSET_PRESET_VERSION,
  salaryPaper: DEFAULT_SALARY_PAPER,
  temporaryPayrollPrinterName: '',
  temporaryPayrollPaper: 'a4',
  printProfileVersion: 1,
  reportProfiles: {},
  voucherProfiles: {}
}

// 多个页面和快速连续调整共用一条本机 JSON；只合并局部键，串行读取最新值再写入。
let writeQueue: Promise<void> = Promise.resolve()

export async function readMonthlyPayrollPrintSettings(): Promise<MonthlyPayrollPrintSettings> {
  const database = await getDatabase()
  const row = await get<{ value: string }>(
    database,
    'SELECT value FROM app_settings WHERE key = ?',
    [STORAGE_KEY]
  )
  if (!row?.value) return normalizeMonthlyPayrollPrintSettings(defaultMonthlyPayrollPrintSettings)
  let parsed: Partial<MonthlyPayrollPrintSettings>
  try {
    parsed = JSON.parse(row.value)
  } catch {
    throw new Error('本机打印设置内容损坏，原配置已保留，未自动重置打印校准')
  }
  return normalizeMonthlyPayrollPrintSettings(parsed)
}

export function writeMonthlyPayrollPrintSettings(
  settings: Partial<MonthlyPayrollPrintSettings>
): Promise<MonthlyPayrollPrintSettings> {
  const task = writeQueue.then(async () => {
    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) throw new Error('打印设置必须为有效对象')
    const current = await readMonthlyPayrollPrintSettings()
    const merged = normalizeMonthlyPayrollPrintSettings({
      ...current,
      ...settings,
      printProfileVersion: 1,
      reportProfiles: { ...current.reportProfiles, ...settings.reportProfiles },
      voucherProfiles: { ...current.voucherProfiles, ...settings.voucherProfiles }
    }, true)
    const database = await getDatabase()
    await run(
      database,
      `INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`,
      [STORAGE_KEY, JSON.stringify(merged)]
    )
    return merged
  })
  // 队列失败不能阻断下一次重试；本次错误仍原样返回调用方。
  writeQueue = task.then(() => undefined, () => undefined)
  return task
}

function normalizeMonthlyPayrollPrintSettings(
  settings: Partial<MonthlyPayrollPrintSettings>,
  preserveExplicitOffsets = false
): MonthlyPayrollPrintSettings {
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) throw new Error('打印设置必须为有效对象')
  const merged: MonthlyPayrollPrintSettings = {
    ...defaultMonthlyPayrollPrintSettings,
    ...settings,
    reportOffsetX: Number(settings.reportOffsetX ?? defaultMonthlyPayrollPrintSettings.reportOffsetX),
    reportScale: normalizeReportScale(settings.reportScale),
    voucherOffsetX: Number(settings.voucherOffsetX ?? defaultMonthlyPayrollPrintSettings.voucherOffsetX),
    voucherOffsetY: Number(settings.voucherOffsetY ?? defaultMonthlyPayrollPrintSettings.voucherOffsetY),
    voucherOffsetPresetVersion: VOUCHER_OFFSET_PRESET_VERSION,
    salaryPaper: normalizeSalaryPrintPaper(settings.salaryPaper),
    temporaryPayrollPrinterName: typeof settings.temporaryPayrollPrinterName === 'string' ? settings.temporaryPayrollPrinterName.trim() : '',
    temporaryPayrollPaper: settings.temporaryPayrollPaper === 'small' ? 'small' : 'a4'
  }

  if (
    !preserveExplicitOffsets &&
    settings.voucherOffsetPresetVersion !== VOUCHER_OFFSET_PRESET_VERSION &&
    Number(settings.voucherOffsetX ?? 0) === 0 &&
    Number(settings.voucherOffsetY ?? 0) === 0
  ) {
    merged.voucherOffsetX = DEFAULT_VOUCHER_OFFSET_MM
    merged.voucherOffsetY = DEFAULT_VOUCHER_OFFSET_MM
  }

  return {
    ...merged,
    ...migratePrintProfiles({
      ...merged,
      printProfileVersion: settings.printProfileVersion,
      reportProfiles: settings.reportProfiles,
      voucherProfiles: settings.voucherProfiles
    })
  }
}

function normalizeReportScale(value: unknown): number {
  const scale = Number(value ?? DEFAULT_REPORT_SCALE_PERCENT)
  if (!Number.isFinite(scale)) return DEFAULT_REPORT_SCALE_PERCENT
  return Math.min(100, Math.max(80, Math.round(scale)))
}
