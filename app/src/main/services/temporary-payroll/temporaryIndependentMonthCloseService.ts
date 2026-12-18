import { createHash } from 'node:crypto'
import { all, get, getDatabase, run } from '../../db/connection'
import { withExclusiveBusinessOperation } from '../businessOperationGate'
import { ensureHistorySalaryTables, refreshHistorySalaryPeriodSummary } from '../historySalary'
import { createOperationBatch, logRecordSnapshots } from '../operationLog'
import { schoolHireCloseReceipts, SCHOOL_HIRE_HISTORY_BATCH_PREFIX, type HistorySalaryFieldConfig, type SchoolHireCloseReceipt } from '../../../shared/historySalary'
import type { SchoolHireMonthCloseResult } from '../../../shared/temporaryPayrollReport'
import { type TemporaryPayrollLedger } from '../../../shared/temporaryPayrollLedger'
import { getTemporaryPayrollLedger, readTemporaryPayrollUnitContext } from './temporaryPayrollLedgerService'
import { canonicalTemporarySnapshot } from './temporaryPayrollMonthClose'
import { parseTemporaryPayrollReportSnapshot, schoolHireSalaryFigures } from './temporaryPayrollReport'

type Row = Record<string, unknown>
const fingerprint = (ledger: Pick<TemporaryPayrollLedger, 'period' | 'importVersion' | 'rows' | 'funding' | 'remark'>): string =>
  createHash('sha256').update(canonicalTemporarySnapshot({ period: ledger.period, version: ledger.importVersion, rows: ledger.rows, funding: ledger.funding, remark: ledger.remark })).digest('hex')
const split = (period: string) => ({ year: Number(period.slice(0, 4)), month: Number(period.slice(5)) })
const nextPeriod = (period: string): string => new Date(Date.UTC(Number(period.slice(0, 4)), Number(period.slice(5)), 1)).toISOString().slice(0, 7)

/** 独立月结：工资所属期前滚，历史归集报账期；与正式月结没有调用关系。 */
export async function closeTemporaryPayrollMonth(input: { outputId: number }): Promise<SchoolHireMonthCloseResult> {
  if (!input || !Number.isSafeInteger(input.outputId) || input.outputId < 1) throw new Error('请选择有效的校聘报表再月结')
  return withExclusiveBusinessOperation('校聘工资独立月结', async () => {
    const db = await getDatabase()
    const unit = await readTemporaryPayrollUnitContext()
    if (!unit.enabled) throw new Error('本单位未启用校聘工资')
    await ensureHistorySalaryTables()
    await run(db, 'BEGIN IMMEDIATE')
    try {
      const output = await get<{ year: number; month: number; import_version: number; is_current: number; outdated: number; report_json: string; voucher_json: string }>(db,
        'SELECT o.*,p.year,p.month,p.import_version,p.is_current FROM temporary_payroll_outputs o JOIN temporary_payroll_periods p ON p.id=o.period_id WHERE o.id=? AND p.unit_key=?', [input.outputId, unit.unitKey])
      if (!output || !output.is_current || output.outdated) throw new Error('校聘报表已过期或不属于当前单位，请重新生成后月结')
      const meta = JSON.parse(output.voucher_json)
      if (meta.accounting !== true) throw new Error('请先生成完整的校聘工资报账报表和记账凭证')
      if (meta.pushStatus === 'queued' || meta.pushStatus === 'unknown') throw new Error('校聘凭证正在推送或结果待核实，请核实结果后再月结')
      const period = `${output.year}-${String(output.month).padStart(2, '0')}`
      const snapshot = parseTemporaryPayrollReportSnapshot(output.report_json, period, output.import_version)
      const reportPeriod = JSON.parse(output.report_json).outputOptions?.reportPeriod
      if (typeof reportPeriod !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(reportPeriod)) throw new Error('本报表缺少报账月份，请重新生成后月结')
      const ledger = await getTemporaryPayrollLedger({ period })
      if (ledger.importVersion !== output.import_version || !ledger.rows.length) throw new Error('校聘工资版本已变化，请重新生成报表')
      const sourceHash = fingerprint(ledger)
      if (sourceHash !== fingerprint({ ...ledger, rows: snapshot.rows, funding: snapshot.funding, remark: snapshot.remark })) throw new Error('校聘报表金额与当前台账不一致，请重新生成')
      const target = nextPeriod(period)
      const result = { period, reportPeriod, nextPeriod: target, nextReportPeriod: nextPeriod(reportPeriod), version: ledger.importVersion, alreadyClosed: false }
      const historyMonth = split(reportPeriod)
      const figures = schoolHireSalaryFigures(snapshot)
      const values = figures.rows.map(row => ({
        姓名: row.name, 证件号码: row.idCard, 银行账号: row.bankAccount, 岗位: row.jobTitle,
        业务年度: split(period).year, 报账月份: reportPeriod.replace('-', ''), 工资所属月份: period.replace('-', ''), 工资类别名称: '校聘工资',
        应发工资: row.reportGrossPay, 个人代扣: row.reportPersonalDeduction, 实发工资: row.totals.netPay,
        基本工资: row.earnings.basicSalary, 其他工资: row.earnings.otherSalary, 个税: row.otherDeductions.personalTax,
        单位承担合计: row.totals.employerTotal, 校聘工资完整快照: canonicalTemporarySnapshot({ row, funding: ledger.funding, remark: ledger.remark })
      }))
      const history = await get<{ id: number; field_configs_json: string }>(db,
        'SELECT id,field_configs_json FROM history_salary_periods WHERE unit_key=? AND year=? AND month=?', [unit.unitKey, historyMonth.year, historyMonth.month])
      const configs: HistorySalaryFieldConfig[] = history ? JSON.parse(history.field_configs_json) : []
      if (!Array.isArray(configs)) throw new Error('历史工资字段配置损坏')
      const receipts = schoolHireCloseReceipts(configs)
      const existing = receipts.find(item => item.period === period)
      if (ledger.status === 'archived') {
        if (!existing || existing.ledgerVersion !== ledger.importVersion || existing.sourceHash !== sourceHash || existing.reportPeriod !== reportPeriod) throw new Error('本月已归档但缺少匹配的独立月结留痕，不能重复结转')
        const rows = await all<{values_json: string; raw_json: string}>(db, 'SELECT values_json,raw_json FROM history_salary_records WHERE period_id=? AND salary_type_id=? AND batch_id=? ORDER BY row_index,id', [history!.id, 'local-temporary', `${SCHOOL_HIRE_HISTORY_BATCH_PREFIX}${period}:v${ledger.importVersion}`])
        if (canonicalTemporarySnapshot(rows.map(row => JSON.parse(row.values_json))) !== canonicalTemporarySnapshot(values) || canonicalTemporarySnapshot(rows.map(row => JSON.parse(row.raw_json))) !== canonicalTemporarySnapshot(values)) throw new Error('校聘历史明细与月结留痕不一致，请保留数据核查')
        await run(db, 'COMMIT')
        return { ...result, alreadyClosed: true }
      }
      if (existing || ledger.readOnlyReason) throw new Error('本月校聘历史或归档状态存在冲突，不能覆盖')
      if (Object.hasOwn(configs.find(config => config.salaryTypeId === 'local-temporary')?.columns[0]?.raw ?? {}, 'temporaryMonthClose')) throw new Error('报账月份存在旧统一月结校聘留痕，不能自动混入独立月结，请保留数据核查')
      const receipt: SchoolHireCloseReceipt = { version: 1, period, reportPeriod, ledgerVersion: ledger.importVersion, sourceHash, nextPeriod: target, closedAt: new Date().toISOString() }
      const batchId = await createOperationBatch(db, { kind: 'schoolhire.close-month', targetType: 'schoolhire', targetName: period, reason: '校聘工资独立月结', meta: { unitKey: unit.unitKey, schoolHireClose: receipt } })
      let historyId = history?.id
      if (!historyId) {
        // 此时仅有校聘档案，正式工资尚未封存；本地所有权由校聘专用留痕保护。
        await run(db, `INSERT INTO history_salary_periods(unit_key,unit_code,unit_name,year,month,row_count,valid_row_count,raw_complete,salary_categories,field_configs_json,snapshot_source,sealed)
          VALUES(?,?,?,?,?,0,0,1,'[]','[]','integrated',0)`, [unit.unitKey, unit.unitCode, unit.unitName, historyMonth.year, historyMonth.month])
        historyId = (await get<{ id: number }>(db, 'SELECT id FROM history_salary_periods WHERE unit_key=? AND year=? AND month=?', [unit.unitKey, historyMonth.year, historyMonth.month]))?.id
      }
      if (!historyId) throw new Error('历史工资报账月份保存失败')
      const oldConfig = configs.find(config => config.salaryTypeId === 'local-temporary')
      const columns = [...(oldConfig?.columns ?? [])]
      for (const name of Object.keys(values[0])) if (!columns.some(column => column.name === name)) columns.push({ code: name, name, order: columns.length, raw: {} })
      columns[0] = { ...columns[0], raw: { ...columns[0].raw, schoolHireCloses: [...receipts, receipt] } }
      const merged = [...configs.filter(config => config.salaryTypeId !== 'local-temporary'), { salaryTypeId: 'local-temporary', salaryCategory: '校聘工资', columns }]
      for (const [index, value] of values.entries()) await run(db,
        `INSERT INTO history_salary_records(period_id,salary_type_id,salary_category,batch_id,batch_name,unit_code,unit_name,name,id_card,row_index,values_json,raw_json)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`, [historyId, 'local-temporary', '校聘工资', `${SCHOOL_HIRE_HISTORY_BATCH_PREFIX}${period}:v${ledger.importVersion}`, `${period.replace('-', '')}校聘工资`, unit.unitCode, unit.unitName, ledger.rows[index].name, ledger.rows[index].idCard, index, JSON.stringify(value), JSON.stringify(value)])
      await run(db, 'UPDATE history_salary_periods SET field_configs_json=? WHERE id=?', [JSON.stringify(merged), historyId])
      await refreshHistorySalaryPeriodSummary(historyId)
      const source = await get<Row>(db, 'SELECT * FROM temporary_payroll_periods WHERE unit_key=? AND year=? AND month=? AND is_current=1', [unit.unitKey, output.year, output.month])
      if (!source) throw new Error('校聘工资源月份已变化')
      await logRecordSnapshots(db, { batchId, tableName: 'temporary_payroll_periods', action: 'archive', rows: [source], afterValues: { status: 'archived' } })
      await run(db, "UPDATE temporary_payroll_periods SET status='archived',updated_at=CURRENT_TIMESTAMP WHERE id=?", [source.id])
      await run(db, 'COMMIT')
      return result
    } catch (error) { await run(db, 'ROLLBACK'); throw error }
  })
}
