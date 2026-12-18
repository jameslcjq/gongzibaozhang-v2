import type {
  MonthlyPayrollPushStatus,
  MonthlyPayrollReconciliationResult,
  MonthlyPayrollReportResult,
  MonthlyPayrollReviewStatus,
  MonthlyPayrollRun,
  SalaryQuotaMatchLocalSummary
} from '../../../shared/types'
import { normalizeMonthlyPayrollDataSourceMode } from './payrollRunFingerprint'
import { normalizeMonthlyPayrollTaxField } from './monthlyPayrollSettings'
import { parsePushFileResults } from './runPushFileResults'
import { text } from './monthlyPayrollUtils'


export function mapRunRow(row: Record<string, unknown>): MonthlyPayrollRun {
  const reportSnapshot = parseReportSnapshot(row.report_snapshot)
  return {
    id: Number(row.id),
    year: Number(row.year),
    month: Number(row.month),
    unitFullName: String(row.unit_full_name ?? ''),
    activeCount: Number(row.active_count ?? 0),
    survivorCount: Number(row.survivor_count ?? 0),
    retiredHousingCount: Number(row.retired_housing_count ?? 0),
    salaryTotal: Number(row.salary_total ?? 0),
    withholdingTotal: Number(row.withholding_total ?? 0),
    taxTotal: Number(row.tax_total ?? 0),
    actualPay: Number(row.actual_pay ?? 0),
    activeActualPay:
      row.active_actual_pay !== null && row.active_actual_pay !== undefined
        ? Number(row.active_actual_pay)
        : Math.max(
            0,
            Number(row.actual_pay ?? 0) -
              Number(row.survivor_actual_pay ?? 0) -
              Number(row.retired_housing_actual_pay ?? row.retired_housing ?? 0)
          ),
    survivorActualPay: Number(row.survivor_actual_pay ?? 0),
    retiredHousingActualPay: Number(row.retired_housing_actual_pay ?? 0) || Number(row.retired_housing ?? 0),
    retiredHousing: Number(row.retired_housing ?? 0),
    sourceSalaryPath: (row.source_salary_path as string) ?? null,
    sourceSocialPath: (row.source_social_path as string) ?? null,
    sourceTaxPath: (row.source_tax_path as string) ?? null,
    insuranceImportPath: (row.insurance_import_path as string) ?? null,
    voucherImportPath: (row.voucher_import_path as string) ?? null,
    salaryImportPath: (row.salary_import_path as string) ?? null,
    payrollBackpayPath: (row.payroll_backpay_path as string) ?? null,
    retiredSalaryImportPath: (row.retired_salary_import_path as string) ?? null,
    retiredBackpayPath: (row.retired_backpay_path as string) ?? null,
    pushFileResults: parsePushFileResults(row.push_file_results),
    reportFingerprint: (row.report_fingerprint as string) ?? null,
    taxField: row.tax_field ? normalizeMonthlyPayrollTaxField(row.tax_field) : null,
    dataSourceMode: normalizeMonthlyPayrollDataSourceMode(row.data_source_mode ?? reportSnapshot?.dataSourceMode),
    archivedAt: (row.archived_at as string) ?? null,
    archiveDir: (row.archive_dir as string) ?? null,
    archiveManifest: parseArchiveManifest(row.archive_manifest),
    reportSnapshot,
    isOutdated: Boolean(Number(row.is_outdated ?? 0)),
    outdatedAt: (row.outdated_at as string) ?? null,
    outdatedReason: (row.outdated_reason as string) ?? null,
    insurancePushStatus: normalizeMonthlyPayrollPushStatus(row.insurance_push_status),
    voucherPushStatus: normalizeMonthlyPayrollPushStatus(row.voucher_push_status),
    salaryPushStatus: normalizeMonthlyPayrollPushStatus(row.salary_push_status),
    insurancePushedAt: (row.insurance_pushed_at as string) ?? null,
    voucherPushedAt: (row.voucher_pushed_at as string) ?? null,
    salaryPushedAt: (row.salary_pushed_at as string) ?? null,
    salaryReviewStatus: normalizeMonthlyPayrollReviewStatus(row.salary_review_status),
    salaryReviewedAt: (row.salary_reviewed_at as string) ?? null,
    quotaMatchLocalSummary: parseQuotaMatchLocalSummary(row.quota_match_local_summary),
    createdAt: String(row.created_at ?? '')
  }
}


export function parseQuotaMatchLocalSummary(value: unknown): SalaryQuotaMatchLocalSummary | null {
  if (!value || typeof value !== 'string') return null
  try {
    return JSON.parse(value) as SalaryQuotaMatchLocalSummary
  } catch {
    return null
  }
}


export function normalizeMonthlyPayrollReviewStatus(value: unknown): MonthlyPayrollReviewStatus {
  return value === 'success' || value === 'failed' ? value : 'not-reviewed'
}


export function normalizeMonthlyPayrollPushStatus(value: unknown): MonthlyPayrollPushStatus {
  return value === 'queued' ||
    value === 'success' ||
    value === 'failed' ||
    value === 'unknown' ||
    value === 'needs-repush'
    ? value
    : 'not-pushed'
}


export function parseArchiveManifest(value: unknown): string[] {
  if (!value || typeof value !== 'string') return []
  try {
    const parsed = JSON.parse(value)
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : []
  } catch {
    return []
  }
}


export function parseReportSnapshot(value: unknown): MonthlyPayrollReportResult | null {
  if (!value || typeof value !== 'string') return null
  try {
    return JSON.parse(value) as MonthlyPayrollReportResult
  } catch {
    return null
  }
}


export function parseReconciliationLite(value: unknown): MonthlyPayrollReconciliationResult | null {
  if (!value || typeof value !== 'string') return null
  try {
    return JSON.parse(value) as MonthlyPayrollReconciliationResult
  } catch {
    return null
  }
}


export function parseJsonObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'string') return {}
  try {
    const parsed = JSON.parse(value)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : {}
  } catch {
    return {}
  }
}
