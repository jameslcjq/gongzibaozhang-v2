import type { MonthlyPayrollPrintSettings, PrinterSummary } from '@shared/types'

export type CachedMonthlyPayrollPrintOptions = {
  printers: PrinterSummary[]
  settings: MonthlyPayrollPrintSettings
}

let cachedMonthlyPayrollPrintOptions: CachedMonthlyPayrollPrintOptions | null = null
let pendingMonthlyPayrollPrintOptions: Promise<CachedMonthlyPayrollPrintOptions> | null = null

export async function loadCachedMonthlyPayrollPrintOptions(
  loadOptions: () => Promise<CachedMonthlyPayrollPrintOptions>
): Promise<CachedMonthlyPayrollPrintOptions> {
  if (cachedMonthlyPayrollPrintOptions) return cachedMonthlyPayrollPrintOptions

  pendingMonthlyPayrollPrintOptions ??= loadOptions()
  try {
    const loaded = await pendingMonthlyPayrollPrintOptions
    // 初始化 IPC 在途时，页面可能已经保存了更新的排版；迟到的旧快照不能覆盖它。
    if (!cachedMonthlyPayrollPrintOptions) cachedMonthlyPayrollPrintOptions = loaded
    return cachedMonthlyPayrollPrintOptions
  } finally {
    pendingMonthlyPayrollPrintOptions = null
  }
}

export function updateCachedMonthlyPayrollPrintOptions(
  options: CachedMonthlyPayrollPrintOptions
): CachedMonthlyPayrollPrintOptions {
  cachedMonthlyPayrollPrintOptions = options
  return cachedMonthlyPayrollPrintOptions
}

export function cachedMonthlyPayrollPrintersFallback(fallback: PrinterSummary[]): PrinterSummary[] {
  return cachedMonthlyPayrollPrintOptions?.printers ?? fallback
}
