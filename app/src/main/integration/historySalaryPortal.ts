import { assertDevelopmentExternalAction } from '../config/developmentIsolation'
import { session, type Session } from 'electron'
import { portalPartitionPrefix } from '../config/paths'
import { portalBaseUrl } from '../../shared/portalHost'
import type { SalaryExportSaltype } from '../../shared/types'
import type {
  HistorySalaryFieldColumn,
  HistorySalaryFieldConfig,
  HistorySalaryPeriod,
  HistorySalaryPeriodSummary,
  HistorySalarySyncResult
} from '../../shared/historySalary'
import { readUnitSettings } from '../services/unitSettings'
import {
  historyUnitKey,
  listHistorySalaryPeriods,
  savePeriod
} from '../services/historySalary'
import {
  buildHistorySalaryFieldConfig,
  buildHistorySalarySnapshotRecord,
  reportedHistorySalaryRowTotal,
  type HistorySalarySnapshotRecord
} from '../services/historySalarySnapshot'

type PortalAgency = {
  agencyId: string
  agencyCode: string
  agencyName: string
}

type HistorySalarySyncContext = {
  unitKey: string
  available: HistorySalaryPeriod[]
  existing: HistorySalaryPeriodSummary[]
  portalSession: Session
  agency: PortalAgency
  saltypes: SalaryExportSaltype[]
}

const portalBase = portalBaseUrl(process.env)
const historyMenuId = 'ede8c46b689746e48544943b30fb6772'
const historyStartYear = 2000

function text(value: unknown): string {
  return String(value ?? '').trim()
}

function periodKey(period: HistorySalaryPeriod): string {
  return `${period.year}-${period.month}`
}

function formatPeriod(period: HistorySalaryPeriod): string {
  return `${period.year}年${period.month}月`
}

export async function syncMissingHistorySalary(): Promise<HistorySalarySyncResult> {
  const context = await loadHistorySalarySyncContext()
  const existingKeys = new Set(context.existing.map(periodKey))
  const missing = context.available.filter((period) => !existingKeys.has(periodKey(period)))
  return syncHistorySalaryPeriods(context, missing)
}

export async function resyncHistorySalaryPeriod(
  period: HistorySalaryPeriod
): Promise<HistorySalarySyncResult> {
  if (!Number.isInteger(period.year) || !Number.isInteger(period.month) || period.month < 1 || period.month > 12) {
    throw new Error('请选择有效的历史工资月份')
  }
  const context = await loadHistorySalarySyncContext()
  const availablePeriod = context.available.find((item) => periodKey(item) === periodKey(period))
  if (!availablePeriod) {
    throw new Error(`${formatPeriod(period)} 不在一体化可同步的审核工资月份中，请先在一体化历史查询页确认`)
  }
  return syncHistorySalaryPeriods(context, [availablePeriod])
}

async function loadHistorySalarySyncContext(): Promise<HistorySalarySyncContext> {
  assertDevelopmentExternalAction('历史工资门户同步')
  const unit = await readUnitSettings()
  const unitKey = historyUnitKey(unit.unitImportCode, unit.unitFullName)
  const existing = await listHistorySalaryPeriods()
  const portalSession = session.fromPartition(integratedPortalPartition(unit.unitImportCode))
  await preheatHistoryContext(portalSession)
  const agency = chooseAgency(await loadAgencies(portalSession), unit.unitFullName, unit.unitImportCode)
  const available = await loadAvailablePeriods(portalSession, agency)
  const saltypes = await loadSaltypes(portalSession, unit.salaryExportSaltypes)
  return { unitKey, available, existing, portalSession, agency, saltypes }
}

async function syncHistorySalaryPeriods(
  context: HistorySalarySyncContext,
  periods: HistorySalaryPeriod[]
): Promise<HistorySalarySyncResult> {
  const syncedPeriods: HistorySalaryPeriod[] = []
  const warnings: string[] = []
  let syncedRows = 0
  let invalidRows = 0

  for (const period of periods) {
    const records: HistorySalarySnapshotRecord[] = []
    const fieldConfigs: HistorySalaryFieldConfig[] = []
    for (const saltype of context.saltypes) {
      const rows = await loadRows(context.portalSession, context.agency, saltype, period)
      if (!rows.length) continue
      const columns = await loadColumns(context.portalSession, context.agency, saltype, period.year)
      fieldConfigs.push(buildHistorySalaryFieldConfig(saltype, columns))
      if (!columns.length) {
        warnings.push(`${formatPeriod(period)} ${saltype.saltype_name} 未读取到字段配置；原始字段已完整保存，整理字段暂为空`)
      }
      records.push(
        ...rows.map((row) =>
          buildHistorySalarySnapshotRecord({ period, salaryType: saltype, agency: context.agency, columns, row })
        )
      )
    }
    if (!records.length) {
      warnings.push(`${formatPeriod(period)} 未读取到任何工资明细，未覆盖本地数据`)
      continue
    }
    const invalidForPeriod = records.filter((record) => !record.name || !record.idCard).length
    if (invalidForPeriod) {
      warnings.push(`${formatPeriod(period)} 有 ${invalidForPeriod} 条原始记录缺少姓名或证件号码，已保留并标记为人员信息不完整`)
    }
    await savePeriod(context.unitKey, period, records, fieldConfigs, 'integrated', false, {
      replaceSalaryTypeIds: context.saltypes.map((saltype) => saltype.saltype_id)
    })
    syncedPeriods.push(period)
    syncedRows += records.length
    invalidRows += invalidForPeriod
  }
  return {
    availablePeriods: context.available.length,
    existingPeriods: context.existing.length,
    syncedPeriods,
    syncedRows,
    invalidRows,
    warnings
  }
}

async function preheatHistoryContext(portalSession: Session): Promise<void> {
  await safeFetch(
    portalSession,
    `/salary-pro-web/grp/salaryNanJ/html/historySelect/salAuditHistory.html?menuid=${historyMenuId}&moduleid=${historyMenuId}&myMenuid=2020120628512`
  )
  await safeFetch(portalSession, `/sal-salary-pro-server/grpSalaryController/getCurrenetSession?menuid=${historyMenuId}`)
}

async function safeFetch(portalSession: Session, path: string): Promise<void> {
  try {
    await portalSession.fetch(`${portalBase}${path}`)
  } catch {
    // 后续核心接口会返回明确错误。
  }
}

async function loadAgencies(portalSession: Session): Promise<PortalAgency[]> {
  const data = await fetchJson<{ data?: Array<Record<string, unknown>> }>(
    portalSession,
    `/sal-query-pro-server/salaryQueryController/getAllAgencyHN?ele_code=Agency&menuid=${historyMenuId}&judge=1&_=${Date.now()}`
  )
  return (data.data ?? [])
    .map((item) => ({
      agencyId: text(item.id ?? item.ID),
      agencyCode: text(item.CODE ?? item.code ?? item.agency_code),
      agencyName: text(item.NAME ?? item.name ?? item.CODENAME)
    }))
    .filter((item) => Boolean(item.agencyId))
}

export function chooseAgency(agencies: PortalAgency[], unitName: string, unitCode = ''): PortalAgency {
  if (!agencies.length) throw new Error('一体化历史工资没有返回可访问单位，请先在“一体化系统”登录')
  const expectedCode = text(unitCode)
  const expectedName = text(unitName)
  if (!expectedCode && !expectedName) {
    throw new Error('请先在“系统设置 → 单位信息”配置本校单位编码或单位全称后再同步历史工资')
  }
  const availableLabel = agencies
    .map((item) => (item.agencyCode ? `[${item.agencyCode}]${item.agencyName}` : item.agencyName))
    .join('、')

  if (expectedCode) {
    const codeMatches = agencies.filter((agency) => agency.agencyCode && agency.agencyCode === expectedCode)
    if (codeMatches.length === 1) return codeMatches[0]
    if (codeMatches.length > 1) {
      throw new Error(`门户返回多个相同单位编码（${expectedCode}），无法唯一确定本单位历史工资。可用单位：${availableLabel}`)
    }
    const hasAnyAgencyCode = agencies.some((agency) => Boolean(agency.agencyCode))
    if (hasAnyAgencyCode || !expectedName) {
      throw new Error(`未匹配到单位编码为“${expectedCode}”的历史工资数据。可用单位：${availableLabel}`)
    }
  }

  const nameMatches = agencies.filter((agency) => agency.agencyName && agency.agencyName === expectedName)
  if (nameMatches.length === 1) return nameMatches[0]
  if (nameMatches.length > 1) {
    throw new Error(`门户返回多个同名单位（${expectedName}），请配置预算单位编码后重试。可用单位：${availableLabel}`)
  }
  throw new Error(`未精确匹配到本单位“${expectedName}”的历史工资数据。可用单位：${availableLabel}`)
}

async function loadAvailablePeriods(portalSession: Session, agency: PortalAgency): Promise<HistorySalaryPeriod[]> {
  const years = await loadHistoryYears(portalSession)
  const periods = new Map<string, HistorySalaryPeriod>()
  for (const year of years) {
    const data = await fetchJson<{ data?: unknown }>(
      portalSession,
      `/sal-query-pro-server/salaryQueryController/loadAuditDataAll?menuid=${historyMenuId}`,
      {
        method: 'POST',
        body: { agency_id: [agency.agencyId], month: '0', year: String(year), salbatch_id: ['1'], sal_bz_type: 1 }
      }
    )
    for (const period of extractPeriods(data.data, year)) periods.set(periodKey(period), period)
  }
  const result = Array.from(periods.values()).sort((left, right) => left.year - right.year || left.month - right.month)
  if (!result.length) throw new Error('历史工资查询没有解析出可同步月份，请先在一体化历史查询页确认存在审核工资')
  return result
}

async function loadHistoryYears(portalSession: Session): Promise<number[]> {
  const currentYear = new Date().getFullYear()
  try {
    const data = await fetchJson<{ data?: unknown }>(portalSession, `/framework-engin2/v1/year/years?time=${Date.now()}`)
    const years = extractYears(data.data)
    if (years.length) return years
  } catch {
    // 老门户未开放年度列表时，回退扫描历史年度。
  }
  return Array.from({ length: currentYear - historyStartYear + 1 }, (_, index) => currentYear - index)
}

function extractYears(value: unknown): number[] {
  const output = new Set<number>()
  walkObjects(value, (item) => {
    for (const key of ['year', 'busi_year', 'business_year', 'value', 'id']) {
      const year = numberValue(item[key])
      if (year && year >= historyStartYear && year <= new Date().getFullYear()) output.add(year)
    }
  })
  return Array.from(output).sort((left, right) => right - left)
}

function extractPeriods(value: unknown, fallbackYear: number): HistorySalaryPeriod[] {
  const output = new Map<string, HistorySalaryPeriod>()
  walkObjects(value, (item) => {
    const year = firstNumber(item, ['year', 'busi_year', 'business_year', 'sal_year', 'salary_year']) ?? fallbackYear
    const month = firstNumber(item, ['month', 'busi_month', 'business_month', 'sal_month', 'salary_month'])
    if (!month || month < 1 || month > 12 || year < historyStartYear || year > new Date().getFullYear()) return
    output.set(`${year}-${month}`, { year, month })
  })
  return Array.from(output.values())
}

function walkObjects(value: unknown, visit: (item: Record<string, unknown>) => void): void {
  if (Array.isArray(value)) {
    for (const item of value) walkObjects(item, visit)
    return
  }
  if (!value || typeof value !== 'object') return
  const item = value as Record<string, unknown>
  visit(item)
  for (const child of Object.values(item)) if (child && typeof child === 'object') walkObjects(child, visit)
}

function firstNumber(item: Record<string, unknown>, keys: string[]): number | undefined {
  for (const key of keys) {
    const value = numberValue(item[key])
    if (value !== undefined) return value
  }
  return undefined
}

function numberValue(value: unknown): number | undefined {
  const result = Number(String(value ?? '').trim())
  return Number.isInteger(result) ? result : undefined
}

async function loadSaltypes(
  portalSession: Session,
  configured: SalaryExportSaltype[] | undefined
): Promise<SalaryExportSaltype[]> {
  const fallback: SalaryExportSaltype[] = [
    { saltype_id: '2', saltype_name: '002事业' },
    { saltype_id: '5', saltype_name: '事业退休' }
  ]
  let discovered: SalaryExportSaltype[] = []
  try {
    const data = await fetchJson<{ data?: unknown }>(
      portalSession,
      `/sal-query-pro-server/salaryQueryController/getSAL_TYPE?menuid=${historyMenuId}`,
      { method: 'POST', body: {} }
    )
    discovered = collectObjectArrays(data.data).flatMap((item) => {
      const saltypeId = text(item.saltype_id ?? item.saltypeid ?? item.id ?? item.ID ?? item.value ?? item.VALUE)
      const saltypeName = text(item.saltype_name ?? item.saltypeName ?? item.name ?? item.NAME ?? item.text ?? item.TEXT ?? item.label ?? item.LABEL)
      return saltypeId && saltypeName ? [{ saltype_id: saltypeId, saltype_name: saltypeName }] : []
    })
  } catch {
    // 使用本地配置与默认类别。
  }
  const output = new Map<string, SalaryExportSaltype>()
  for (const item of [...discovered, ...(configured ?? []), ...fallback]) {
    if (!item.saltype_id || !item.saltype_name || item.saltype_id === '0') continue
    output.set(item.saltype_id, item)
  }
  return Array.from(output.values())
}

function collectObjectArrays(value: unknown): Record<string, unknown>[] {
  const arrays: Record<string, unknown>[][] = []
  const visit = (current: unknown): void => {
    if (Array.isArray(current)) {
      const objects = current.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
      if (objects.length) arrays.push(objects)
      for (const item of current) visit(item)
    } else if (current && typeof current === 'object') {
      for (const child of Object.values(current as Record<string, unknown>)) visit(child)
    }
  }
  visit(value)
  return arrays.sort((left, right) => right.length - left.length)[0] ?? []
}

async function loadColumns(
  portalSession: Session,
  agency: PortalAgency,
  saltype: SalaryExportSaltype,
  year: number
): Promise<HistorySalaryFieldColumn[]> {
  const data = await fetchJson<{ data?: { itemColList?: Array<Record<string, unknown>> } }>(
    portalSession,
    `/sal-config-pro-server/salSalaryItem/loadSalaryCollection?menuid=${historyMenuId}`,
    { method: 'POST', body: { agency_id: agency.agencyId, saltype_id: saltype.saltype_id, salbatch_id: '1', year: String(year) } }
  )
  return (data.data?.itemColList ?? [])
    .map((item, index) => ({
      code: text(item.field_code ?? item.item_code ?? item.sal_item_code),
      name: text(item.field_name ?? item.item_name ?? item.sal_item_name),
      order: index,
      raw: { ...item }
    }))
    .filter((item) => Boolean(item.code && item.name))
}

async function loadRows(
  portalSession: Session,
  agency: PortalAgency,
  saltype: SalaryExportSaltype,
  period: HistorySalaryPeriod
): Promise<Array<Record<string, unknown>>> {
  const rows: Array<Record<string, unknown>> = []
  const pageSize = 500
  let reportedTotal: number | undefined
  let previousFirstRow = ''
  for (let pageIndex = 0; pageIndex < 10000; pageIndex += 1) {
    const data = await fetchJson<{ data?: Record<string, unknown> & { pageData?: Array<Record<string, unknown>> } }>(
      portalSession,
      `/sal-query-pro-server/salaryQueryController/loadSalaryAll?menuid=${historyMenuId}`,
      {
        method: 'POST',
        body: {
          agency_id: agency.agencyId,
          bdep_id: '0',
          saltype_id: saltype.saltype_id,
          month: String(period.month),
          year: String(period.year),
          salbatch_id: '1',
          ic_id: '',
          name: '',
          pageIndex,
          pageSize
        }
      }
    )
    const pageRows = data.data?.pageData ?? []
    const currentFirstRow = pageRows.length ? JSON.stringify(pageRows[0]) : ''
    if (pageIndex > 0 && pageRows.length === pageSize && currentFirstRow && currentFirstRow === previousFirstRow) {
      throw new Error(`${formatPeriod(period)} ${saltype.saltype_name} 分页接口重复返回同一页，已停止同步以防保存不完整数据`)
    }
    previousFirstRow = currentFirstRow
    rows.push(...pageRows)
    const currentReportedTotal = reportedHistorySalaryRowTotal(data.data)
    if (currentReportedTotal !== undefined) reportedTotal = currentReportedTotal
    if (reportedTotal !== undefined && rows.length >= reportedTotal) break
    if (pageRows.length < pageSize) break
    if (pageIndex === 9999) throw new Error(`${formatPeriod(period)} ${saltype.saltype_name} 超过分页安全上限，未覆盖本地数据`)
  }
  if (reportedTotal !== undefined && rows.length < reportedTotal) {
    throw new Error(`${formatPeriod(period)} ${saltype.saltype_name} 明细未读取完整：接口报告 ${reportedTotal} 行，实际读取 ${rows.length} 行`)
  }
  return rows
}

async function fetchJson<T>(
  portalSession: Session,
  path: string,
  options: { method?: 'GET' | 'POST'; body?: Record<string, unknown> } = {}
): Promise<T> {
  const response = await portalSession.fetch(`${portalBase}${path}`, {
    method: options.method ?? 'GET',
    headers: options.body ? { 'content-type': 'application/json;charset=UTF-8' } : undefined,
    body: options.body ? JSON.stringify(options.body) : undefined
  })
  if (!response.ok) throw new Error(`一体化接口请求失败：${path} HTTP ${response.status}`)
  const data = (await response.json()) as T & { status_code?: string; reason?: string }
  if (data.status_code && data.status_code !== '1001' && data.status_code !== '0000') {
    throw new Error(`一体化接口返回异常：${data.reason || data.status_code}`)
  }
  return data
}

function integratedPortalPartition(unitCode: string): string {
  const normalized = String(unitCode || '').replace(/\D/g, '').slice(0, 6) || 'unit'
  return `persist:${portalPartitionPrefix}-${normalized}-0101`
}
