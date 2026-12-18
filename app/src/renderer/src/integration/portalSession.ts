export type PortalKeySuffix = '0101' | '0201'

export const businessPortalKeySuffix: PortalKeySuffix = '0101'
export const reviewPortalKeySuffix: PortalKeySuffix = '0201'

export function normalizePortalUnitCode(value?: string): string {
  const digits = String(value || '').replace(/\D/g, '')
  return digits.length > 6 ? digits.slice(0, 6) : digits
}

export function buildPortalPartition(prefix: string, unitCode?: string, suffix: PortalKeySuffix = businessPortalKeySuffix): string {
  const unit = normalizePortalUnitCode(unitCode) || 'unit'
  return `persist:${prefix}-${unit}-${suffix}`
}
