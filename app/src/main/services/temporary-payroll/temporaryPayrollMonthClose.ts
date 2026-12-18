import { createHash, randomUUID } from 'node:crypto'
import { all, get, getDatabase, run, runWithLastId } from '../../db/connection'
import { quoteIdentifier } from '../../db/schema'
import { ensureTemporaryPayrollSchema } from '../../db/temporaryPayrollSchema'
import type { HistorySalaryFieldConfig, HistorySalaryPeriod } from '../../../shared/historySalary'
import { schoolHireCloseReceipts } from '../../../shared/historySalary'
import type { HistorySalarySnapshotRecord } from '../historySalarySnapshot'
import { computeTemporaryPayrollLedgerRowTotals, summarizeTemporaryPayrollLedger, type TemporaryPayrollLedgerRow } from '../../../shared/temporaryPayrollLedger'
import { nextPayrollPeriod } from '../monthly-payroll/payrollPeriod'
import { logRecordSnapshots } from '../operationLog'
import { insertTemporaryPayrollLedgerRow, normalizeTemporaryPayrollFunding, readTemporaryPayrollLedgerRows, readTemporaryPayrollStoredPeriod, readTemporaryPayrollUnitContext } from './temporaryPayrollLedgerService'

type Row = Record<string, unknown>
export interface TemporaryMonthCloseReceipt {
  version: 1
  token: string
  unitKey: string
  period: HistorySalaryPeriod
  source: { version: number; status: string; fingerprint: string } | null
  advanced: boolean
  next: { version: number; fingerprint: string } | null
}
const label = (p: HistorySalaryPeriod): string => `${p.year}-${String(p.month).padStart(2, '0')}`
const portable = (row: Row): Row => Object.fromEntries(Object.entries(row).filter(([key]) =>
  !['id', 'period_id', 'sync_uid', 'created_at', 'updated_at'].includes(key) && !key.startsWith('md_')))

/** Canonical JSON protects nested amounts, nulls, provenance and funding in history fingerprints. */
export function canonicalTemporarySnapshot(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalTemporarySnapshot).join(',')}]`
  if (value && typeof value === 'object') return `{${Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .map(([key, item]) => `${JSON.stringify(key)}:${canonicalTemporarySnapshot(item)}`).join(',')}}`
  return JSON.stringify(value) ?? 'null'
}
function fingerprint(period: Row, rows: TemporaryPayrollLedgerRow[]): string {
  normalizeTemporaryPayrollFunding(JSON.parse(String(period.funding_json)))
  return createHash('sha256').update(canonicalTemporarySnapshot({ period: portable(period), rows })).digest('hex')
}
export function carryTemporaryPayrollRows(rows: TemporaryPayrollLedgerRow[]): TemporaryPayrollLedgerRow[] {
  return rows.map(row => {
    const next = { ...row, earnings: { ...row.earnings, backPay: 0 },
      otherDeductions: { ...row.otherDeductions, backDeduction: 0 },
      amountSources: { ...row.amountSources, 'earnings.backPay': 'manual' as const, 'otherDeductions.backDeduction': 'manual' as const } }
    return { ...next, totals: computeTemporaryPayrollLedgerRowTotals(next) }
  })
}
async function periodVersions(unitKey: string, p: HistorySalaryPeriod): Promise<Row[]> {
  return all<Row>(await getDatabase(), 'SELECT * FROM temporary_payroll_periods WHERE unit_key=? AND year=? AND month=? ORDER BY import_version', [unitKey, p.year, p.month])
}
async function assertNextAbsent(unitKey: string, period: HistorySalaryPeriod): Promise<void> {
  if ((await periodVersions(unitKey, nextPayrollPeriod(period))).length) throw new Error('下月已有临时工资记录，月结不会覆盖；请先核对下月数据。')
}
/** 新月结不再处理校聘；旧格式捕获函数保留以验证既有恢复留痕。 */
export async function collectTemporaryMonthCloseSnapshot(_period: HistorySalaryPeriod): Promise<{
  records: HistorySalarySnapshotRecord[]; fieldConfig: HistorySalaryFieldConfig; receipt: TemporaryMonthCloseReceipt
} | undefined> {
  return undefined
}

export async function captureLegacyTemporaryMonthCloseSnapshot(period: HistorySalaryPeriod): Promise<{
  records: HistorySalarySnapshotRecord[]; fieldConfig: HistorySalaryFieldConfig; receipt: TemporaryMonthCloseReceipt
} | undefined> {
  const unit = await readTemporaryPayrollUnitContext()
  if (!unit.enabled) return undefined
  await ensureTemporaryPayrollSchema(await getDatabase())
  const source = await readTemporaryPayrollStoredPeriod(unit.unitKey, label(period))
  if (source?.status === 'archived') throw new Error('临时工资已单独归档且缺少统一月结留痕，请先核对，不能自动接管。')
  await assertNextAbsent(unit.unitKey, period)
  const rows = source ? await readTemporaryPayrollLedgerRows(source.id) : []
  const receipt: TemporaryMonthCloseReceipt = { version: 1, token: randomUUID(), unitKey: unit.unitKey, period,
    source: source ? { version: Number(source.import_version), status: source.status, fingerprint: fingerprint(source, rows) } : null,
    advanced: false, next: null }
  const records = temporaryHistoryRecords(period, source, rows)
  const names = records.length ? Object.keys(records[0].values) : ['姓名', '证件号码', '临时工资完整快照']
  const fieldConfig: HistorySalaryFieldConfig = { salaryTypeId: 'local-temporary', salaryCategory: '临时工资',
    columns: names.map((name, order) => ({ code: name, name, order, raw: order === 0 ? { temporaryMonthClose: receipt } : {} })) }
  return { records, fieldConfig, receipt }
}
function temporaryHistoryRecords(period: HistorySalaryPeriod, source: Row | undefined, rows: TemporaryPayrollLedgerRow[]): HistorySalarySnapshotRecord[] {
  return rows.map(row => {
    const values: Row = { 姓名: row.name, 证件号码: row.idCard, 工资类别名称: '临时工资',
      应发工资: row.totals.complete.grossPay ? row.totals.grossPay : null,
      代扣合计: row.totals.complete.deductionTotal ? row.totals.deductionTotal : null,
      实发合计: row.totals.complete.netPay ? row.totals.netPay : null,
      单位承担合计: row.totals.complete.employerTotal ? row.totals.employerTotal : null,
      扣五险后个税前金额: row.preTaxNetPay ?? null,
      本月金额已扣公积金: row.netHousingIncluded ?? null,
      临时工资完整快照: canonicalTemporarySnapshot({ period: source ? portable(source) : null, row }) }
    for (const group of ['earnings', 'personalInsurance', 'employerInsurance', 'otherDeductions', 'bases', 'coverage'] as const) {
      for (const [key, value] of Object.entries(row[group])) values[`${group}.${key}`] = value
    }
    return { ...period, salaryTypeId: 'local-temporary', salaryCategory: '临时工资', batchId: String(source?.import_version ?? 0),
      batchName: '临时工资', unitCode: String(source?.unit_code ?? ''), unitName: String(source?.unit_name ?? ''),
      name: row.name, idCard: row.idCard, values, rawValues: { ...values } }
  })
}
function parseReceipt(value: unknown): TemporaryMonthCloseReceipt {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('临时月结恢复留痕格式损坏')
  const r = value as TemporaryMonthCloseReceipt
  if (r.version !== 1 || typeof r.token !== 'string' || !r.token || typeof r.unitKey !== 'string' ||
    !Number.isInteger(r.period?.year) || !Number.isInteger(r.period?.month) || r.period.month < 1 || r.period.month > 12 ||
    typeof r.advanced !== 'boolean' ||
    (r.source !== null && (!r.source || !Number.isInteger(r.source.version) || r.source.version < 1 || typeof r.source.status !== 'string' || typeof r.source.fingerprint !== 'string')) ||
    (r.next !== null && (!r.next || !Number.isInteger(r.next.version) || r.next.version < 1 || typeof r.next.fingerprint !== 'string'))) {
    throw new Error('临时月结恢复留痕不完整，不能自动处理')
  }
  if ((!r.advanced && r.next !== null) || (r.advanced && Boolean(r.source) !== Boolean(r.next))) throw new Error('临时月结恢复留痕状态冲突')
  return r
}
/** Absent marker means legacy close; malformed new-format receipts never fall back to legacy. */
export async function readTemporaryMonthCloseReceipt(period: HistorySalaryPeriod): Promise<TemporaryMonthCloseReceipt | undefined> {
  const database = await getDatabase()
  const unit = await readTemporaryPayrollUnitContext()
  const history = await get<{ field_configs_json: string }>(database,
    'SELECT field_configs_json FROM history_salary_periods WHERE unit_key=? AND year=? AND month=?', [unit.unitKey, period.year, period.month])
  if (!history) return undefined
  const configs: HistorySalaryFieldConfig[] = JSON.parse(history.field_configs_json)
  if (!Array.isArray(configs)) throw new Error('历史工资字段配置损坏')
  const config = configs.find(item => item.salaryTypeId === 'local-temporary')
  if (!config) return undefined
  if (!Object.hasOwn(config.columns?.[0]?.raw ?? {}, 'temporaryMonthClose') && schoolHireCloseReceipts(configs).length) return undefined
  const initial = parseReceipt(config.columns?.[0]?.raw?.temporaryMonthClose)
  if (initial.advanced || initial.unitKey !== unit.unitKey || label(initial.period) !== label(period)) throw new Error('临时月结留痕单位或月份不匹配')
  const batches = await all<{ meta_json: string }>(database,
    "SELECT meta_json FROM operation_batches WHERE kind='monthly-payroll.archive-month' AND target_name=? ORDER BY id DESC", [label(period)])
  for (const batch of batches) {
    const meta = JSON.parse(batch.meta_json || '{}')
    if (meta.temporaryMonthClose?.token !== initial.token) continue
    const completed = parseReceipt(meta.temporaryMonthClose)
    if (completed.unitKey !== initial.unitKey || label(completed.period) !== label(period) ||
      canonicalTemporarySnapshot(completed.source) !== canonicalTemporarySnapshot(initial.source)) throw new Error('临时月结恢复留痕相互冲突')
    if (completed.advanced) return completed
  }
  return initial
}
export async function currentTemporaryMonthCloseHistoryRecords(period: HistorySalaryPeriod): Promise<HistorySalarySnapshotRecord[]> {
  const receipt = await readTemporaryMonthCloseReceipt(period)
  if (!receipt) return []
  const source = await assertTemporaryMonthCloseUnchanged(receipt)
  const rows = source ? await readTemporaryPayrollLedgerRows(Number(source.id)) : []
  return temporaryHistoryRecords(period, source && { ...source, status: receipt.source!.status }, rows)
}
async function assertTemporaryMonthCloseUnchanged(receipt: TemporaryMonthCloseReceipt): Promise<Row | undefined> {
  await ensureTemporaryPayrollSchema(await getDatabase())
  const source = await readTemporaryPayrollStoredPeriod(receipt.unitKey, label(receipt.period))
  if (!receipt.source) {
    if (source) throw new Error('保存历史后新增了临时工资，不能继续本次月结或反月结')
  } else {
    if (!source || Number(source.import_version) !== receipt.source.version ||
      source.status !== (receipt.advanced ? 'archived' : receipt.source.status) ||
      fingerprint({ ...source, status: receipt.source.status }, await readTemporaryPayrollLedgerRows(source.id)) !== receipt.source.fingerprint) {
      throw new Error('临时工资源版本或内容已变化，不能继续本次月结或反月结')
    }
  }
  const next = await periodVersions(receipt.unitKey, nextPayrollPeriod(receipt.period))
  if (!receipt.advanced || !receipt.next) {
    if (next.length) throw new Error('下月已有临时工资，不能覆盖或自动删除')
  } else {
    if (next.length !== 1 || Number(next[0].import_version) !== receipt.next.version || Number(next[0].is_current) !== 1 ||
      fingerprint(next[0], await readTemporaryPayrollLedgerRows(Number(next[0].id))) !== receipt.next.fingerprint) {
      throw new Error('下月临时工资已修改或新增版本，不能反月结')
    }
    for (const table of ['temporary_payroll_declaration_rows', 'temporary_payroll_reconciliations', 'temporary_payroll_outputs', 'temporary_payroll_local_files']) {
      if (await get(await getDatabase(), `SELECT id FROM ${table} WHERE period_id=? LIMIT 1`, [next[0].id])) {
        throw new Error('下月临时工资已有申报、核对或输出记录，不能反月结')
      }
    }
  }
  return source
}
export async function assertTemporaryMonthCloseCanReverse(period: HistorySalaryPeriod): Promise<void> {
  const receipt = await readTemporaryMonthCloseReceipt(period)
  if (receipt) await assertTemporaryMonthCloseUnchanged(receipt)
}
/** Caller owns exclusive gate and the transaction that advances formal payroll. */
export async function advanceTemporaryMonthClose(period: HistorySalaryPeriod, batchId: number): Promise<void> {
  const receipt = await readTemporaryMonthCloseReceipt(period)
  if (!receipt) return // Never retroactively migrate an old pending close.
  const source = await assertTemporaryMonthCloseUnchanged(receipt)
  if (receipt.advanced) return
  const database = await getDatabase()
  let nextReceipt: TemporaryMonthCloseReceipt['next'] = null
  if (source) {
    const rows = carryTemporaryPayrollRows(await readTemporaryPayrollLedgerRows(Number(source.id)))
    const totals = summarizeTemporaryPayrollLedger(rows)
    const nextPeriod = nextPayrollPeriod(period)
    const next: Row = { ...portable(source), year: nextPeriod.year, month: nextPeriod.month,
      import_version: 1, is_current: 1, status: 'draft', version_source: 'manual', has_manual_edits: 0,
      source_file_name: '', source_content_hash: '', salary_payment_status: 'unpaid', insurance_payment_status: 'unpaid', housing_payment_status: 'unpaid',
      row_count: totals.rowCount, people_count: totals.peopleCount, gross_pay: totals.grossPay, deduction_total: totals.deductionTotal,
      net_pay: totals.netPay, employer_total: totals.employerTotal, personal_tax: totals.personalTax }
    const columns = Object.keys(next)
    const inserted = await runWithLastId(database,
      `INSERT INTO temporary_payroll_periods (${columns.map(quoteIdentifier).join(',')}) VALUES (${columns.map(() => '?').join(',')})`, columns.map(key => next[key]))
    for (const row of rows) await insertTemporaryPayrollLedgerRow(inserted.lastId, row)
    await logRecordSnapshots(database, { batchId, tableName: 'temporary_payroll_periods', action: 'archive', rows: [source], afterValues: { status: 'archived' } })
    await run(database, "UPDATE temporary_payroll_periods SET status='archived',updated_at=CURRENT_TIMESTAMP WHERE id=?", [source.id])
    const saved = await get<Row>(database, 'SELECT * FROM temporary_payroll_periods WHERE id=?', [inserted.lastId])
    if (!saved) throw new Error('临时工资下月结转保存失败')
    nextReceipt = { version: 1, fingerprint: fingerprint(saved, await readTemporaryPayrollLedgerRows(inserted.lastId)) }
  }
  const batch = await get<{ meta_json: string }>(database, 'SELECT meta_json FROM operation_batches WHERE id=?', [batchId])
  if (!batch) throw new Error('缺少本次月结操作记录')
  const meta = JSON.parse(batch.meta_json || '{}')
  await run(database, 'UPDATE operation_batches SET meta_json=? WHERE id=?',
    [JSON.stringify({ ...meta, temporaryMonthClose: { ...receipt, advanced: true, next: nextReceipt } }), batchId])
}
/** Remove only this close's unchanged next month, preserving source versions and evidence. */
export async function reverseTemporaryMonthClose(period: HistorySalaryPeriod, batchId?: number): Promise<void> {
  const receipt = await readTemporaryMonthCloseReceipt(period)
  if (!receipt) return
  const source = await assertTemporaryMonthCloseUnchanged(receipt)
  if (!receipt.advanced) return
  const database = await getDatabase()
  if (receipt.next) {
    const next = (await periodVersions(receipt.unitKey, nextPayrollPeriod(period)))[0]
    if (batchId !== undefined) {
      await logRecordSnapshots(database, { batchId, tableName: 'temporary_payroll_records', action: 'cancel-archive',
        rows: await all(database, 'SELECT * FROM temporary_payroll_records WHERE period_id=?', [next.id]) })
      await logRecordSnapshots(database, { batchId, tableName: 'temporary_payroll_periods', action: 'cancel-archive', rows: [next] })
    }
    await run(database, 'DELETE FROM temporary_payroll_records WHERE period_id=?', [next.id])
    await run(database, 'DELETE FROM temporary_payroll_periods WHERE id=?', [next.id])
  }
  if (source && receipt.source) {
    if (batchId !== undefined) await logRecordSnapshots(database, { batchId, tableName: 'temporary_payroll_periods', action: 'cancel-archive',
      rows: [source], afterValues: { status: receipt.source.status } })
    await run(database, 'UPDATE temporary_payroll_periods SET status=?,updated_at=CURRENT_TIMESTAMP WHERE id=?', [receipt.source.status, source.id])
  }
}
