export interface IpcResponse<T = any> {
  success: boolean;
  data?: T;
  error?: string;
}

export type LicenseSource = 'online' | 'offline' | 'cache';

export interface LicenseStatus {
  valid: boolean;
  source?: LicenseSource;
  product_key?: string;
  product_name?: string;
  license_key?: string;
  customer_code?: string;
  customer_name?: string;
  plan?: string;
  expires_at?: string;
  seats?: number;
  used_seats?: number;
  features?: Record<string, unknown>;
  reason?: string;
  message?: string;
  cached?: boolean;
  checkedAt?: string;
  server_time?: string;
  device_id?: string;
}

export interface LicenseDeviceInfo {
  product_key: string;
  license_key?: string;
  device_id: string;
  device_name: string;
  app_version: string;
  hardware: string;
}

export interface LicenseMachineRequest extends LicenseDeviceInfo {
  format: string;
  version: number;
  generated_at: string;
}

export interface PrinterSummary {
  name: string;
  displayName: string;
  isDefault: boolean;
  status?: string;
}

export interface PrintRequest {
  printerName?: string;
  landscape?: boolean;
  scaleFactor?: number;
  pageRanges?: Array<{ from: number; to: number }>;
  pageSize?: { width: number; height: number };
}

export type AutoVoucherGenerateRuleFileResult =
  | { ok: true; filePath: string; library: import('../autoVoucherGenerateRules').AutoVoucherGenerateRuleLibrary }
  | { ok: false; canceled?: boolean; reason: string };
