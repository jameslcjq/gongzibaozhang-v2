/**
 * 本地主本改造 · 阶段 1：把本地三张工资表（在职/退休/其他工资）的某个月
 * 快照写入「历史工资信息表」，作为该月的档案。
 *
 * 与一体化同步快照的差异（见 docs/raw_json消费者盘点.md）：
 *   - 本地行没有一体化内部字段（hold、sf、saltype 等前缀的原始列），因此：
 *     · values 以「列名」为键写入，展示层第 3 级回退 record.values[column.name] 即可命中；
 *     · field_configs 用本地列序生成，code 直接取本地列名，使 column.code 与 values 键一致，
 *       展示层第 2 级回退同样命中；
 *     · rawValues 也以本地列名为 code 写入，保住记录详情的「原始字段」列表；
 *   - salary_category 取「工资类别名称」列原值（如 006事业退休），保留归类关键字，
 *     年报与工资条打印的 resolveHistorySalaryCategoryLabel 回退链可直接接住。
 *
 * 写入门禁由 historySalary.savePeriod → assertHistoryPeriodWritable 统一把守：
 * 已封存月份只读；本地快照月份不会被一体化同步覆盖。普通工资月结的自动结转
 * （`saveAutomaticMonthCloseHistory`）按已确认的业务规则**无条件执行**，不要求一体化
 * 验收比对；重复执行保护仍在（已封存则比对指纹，数据变过就拒绝直接月结）。
 */

import { all, getDatabase, run } from '../db/connection'
import { getWorksheetLocalColumns } from '../db/schema'
import { readUnitSettings } from './unitSettings'
import { getWorksheetByName, tableNameOf } from './worksheetTable'
import { ensureHistorySalaryTables, historyUnitKey, savePeriod, refreshHistorySalaryPeriodSummary } from './historySalary'
import { schoolHireCloseReceipts } from '../../shared/historySalary'
import type {
  HistorySalaryFieldColumn,
  HistorySalaryFieldConfig,
  HistorySalaryPeriod
} from '../../shared/historySalary'
import type { HistorySalarySnapshotRecord } from './historySalarySnapshot'
import { computeLocalReconcileFingerprint } from '../../shared/localReconcileState'
import { logRecordSnapshots } from './operationLog'
import { assertTemporaryMonthCloseCanReverse, collectTemporaryMonthCloseSnapshot, currentTemporaryMonthCloseHistoryRecords, reverseTemporaryMonthClose } from './temporary-payroll/temporaryPayrollMonthClose'

type Row = Record<string, unknown>

/** 参与月结快照的三张工资表，salaryTypeId 用于历史页按类别分组。 */
const localSalaryWorksheets = [
  { worksheetName: '在职工资', salaryTypeId: 'local-active' },
  { worksheetName: '退休工资', salaryTypeId: 'local-retired' },
  { worksheetName: '其他工资', salaryTypeId: 'local-other' }
] as const

const yearFieldNames = ['业务年度', '年度']
const monthFieldNames = ['月份']
const nameFieldNames = ['姓名', '姓名*']
const idCardFieldNames = ['证件号码', '证件号码*', '身份证号', '身份证号码']
const categoryFieldNames = ['工资类别名称', '工资类别']
const unitCodeFieldNames = ['单位编码', '单位代码', '单位编码*', '单位代码*']
const unitNameFieldNames = ['单位名称', '单位名称*']
const batchCodeFieldNames = ['工资批次编码']
const batchNameFieldNames = ['工资批次名称']

function text(value: unknown): string {
  return String(value ?? '').trim()
}

function normalizeIdCard(value: unknown): string {
  return text(value).replace(/\s+/g, '').toUpperCase()
}

/** 月份可能写成 "8" 或 "08"，统一按数字比较。 */
function samePeriodValue(value: unknown, expected: number): boolean {
  const parsed = Number(text(value))
  return Number.isFinite(parsed) && parsed === expected
}

function pickColumn(columnNames: string[], candidates: string[]): string | undefined {
  return candidates.find((candidate) => columnNames.includes(candidate))
}

export type LocalSalarySnapshotResult = {
  period: HistorySalaryPeriod
  rowCount: number
  perWorksheet: Array<{ worksheetName: string; rowCount: number }>
  warnings: string[]
}

type StoredLocalSnapshotState = {
  id: number
  snapshot_source: string
  sealed: number
  row_count: number
}

async function readStoredLocalSnapshotState(
  unitKey: string,
  period: HistorySalaryPeriod
): Promise<StoredLocalSnapshotState | undefined> {
  await ensureHistorySalaryTables()
  const database = await getDatabase()
  const rows = await all<StoredLocalSnapshotState>(
    database,
    `SELECT id, snapshot_source, sealed, row_count
       FROM history_salary_periods
      WHERE unit_key = ? AND year = ? AND month = ?
      ORDER BY id DESC
      LIMIT 1`,
    [unitKey, period.year, period.month]
  )
  return rows[0]
}

function snapshotFingerprint(
  records: Array<{ idCard: string; values: Record<string, unknown> }>
): string {
  return computeLocalReconcileFingerprint(
    records.map((record) => ({
      idCard: record.idCard,
      name: String(record.values['姓名'] ?? record.values['姓名*'] ?? ''),
      values: record.values
    }))
  )
}

async function readStoredSnapshotFingerprint(periodId: number): Promise<string> {
  const database = await getDatabase()
  const rows = await all<{ id_card: string; values_json: string }>(
    database,
    `SELECT id_card, values_json
       FROM history_salary_records
      WHERE period_id = ? AND NOT(salary_type_id='local-temporary' AND batch_id LIKE 'schoolhire-close:%')`,
    [periodId]
  )
  return snapshotFingerprint(
    rows.map((row) => {
      let values: Record<string, unknown>
      try {
        const parsed = JSON.parse(row.values_json)
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error('快照内容不是有效对象')
        }
        values = parsed as Record<string, unknown>
      } catch (error) {
        throw new Error(`历史工资快照数据损坏（证件号码：${row.id_card || '未知'}），无法核对月结指纹：${error instanceof Error ? error.message : String(error)}`)
      }
      return { idCard: row.id_card, values }
    })
  )
}

export type AutomaticMonthCloseHistoryResult = {
  /**
   * 本次月结是否由系统自动结转了历史工资。**现在恒为 true**，但字段必须留着：
   * 它会写进归档批次的 meta，反月结靠它判断"这个月的历史是不是月结建的、该不该回删"。
   * 切换月时代归档的老批次里存的是 false，那些月份的历史不是自动建的，不能碰。
   */
  enabled: boolean
  created: boolean
  alreadySealed: boolean
  result?: LocalSalarySnapshotResult
}

/**
 * 普通工资月结的自动历史结转。
 *
 * 月结固定做三件事：**把当月三张表结转进历史工资信息表** → 归档报账文件 → 推进到下月。
 * 结转必须排在推进之前：推进是就地改月份，推完源月就不在三张表里了，先推后转会丢档案。
 *
 * 原先这一步由「本地主本切换月」开关控制，2026-08-09 起改为无条件执行——开关只服务
 * 这一个判断，而月份推进本来就是无条件的，留着一个只管半边的开关反而让人误判。
 * 不要求一体化验收比对，也不需要额外界面按钮。
 */
export async function saveAutomaticMonthCloseHistory(
  period: HistorySalaryPeriod,
  worksheetsAlreadyAdvanced = false
): Promise<AutomaticMonthCloseHistoryResult> {
  const unit = await readUnitSettings()
  const unitKey = historyUnitKey(unit.unitImportCode, unit.unitFullName)
  const stored = await readStoredLocalSnapshotState(unitKey, period)
  const storedLocalSealed = stored?.snapshot_source === 'local' && Number(stored.sealed) === 1

  if (storedLocalSealed) {
    if (!worksheetsAlreadyAdvanced) {
      const current = await collectLocalSnapshot(period)
      if (current.records.length === 0) {
        throw new Error(
          `三张工资表中没有 ${period.year}年${period.month}月 的数据，不能确认已保存的历史工资与当前数据一致。`
        )
      }
      // Only new-format histories include temporary rows. Legacy sealed months stay unchanged.
      current.records.push(...await currentTemporaryMonthCloseHistoryRecords(period))
      const storedFingerprint = await readStoredSnapshotFingerprint(stored.id)
      const currentFingerprint = snapshotFingerprint(current.records)
      if (storedFingerprint !== currentFingerprint) {
        throw new Error(
          `${period.year}年${period.month}月 的历史工资已经保存，但三张工资表后来又被修改，不能直接月结。` +
            '请在工资报账历史中撤销未完成月结，再核对并重新生成报表；旧记录缺少恢复留痕时请保留备份交维护处理。'
        )
      }
    }
    return {
      enabled: true,
      created: false,
      alreadySealed: true,
      result: {
        period,
        rowCount: Number(stored.row_count) || 0,
        perWorksheet: [],
        warnings: []
      }
    }
  }

  if (worksheetsAlreadyAdvanced) {
    throw new Error(
      `三张工资表已经推进到下月，但 ${period.year}年${period.month}月 的历史工资没有成功保存。` +
        '为避免丢失本月历史，不能继续月结，请从月结前备份恢复后重试。'
    )
  }

  if (stored && Number(stored.sealed) === 1) {
    throw new Error(
      `${period.year}年${period.month}月 已有封存的历史工资，不能用本次月结自动覆盖。`
    )
  }

  const { perWorksheet, warnings, records, fieldConfigs } = await collectLocalSnapshot(period)
  if (records.length === 0) {
    throw new Error(
      `三张工资表中没有 ${period.year}年${period.month}月 的数据，无法自动结转到历史工资信息表。`
    )
  }
  const temporary = await collectTemporaryMonthCloseSnapshot(period)
  if (temporary) {
    records.push(...temporary.records)
    fieldConfigs.push(temporary.fieldConfig)
    perWorksheet.push({ worksheetName: '临时工资', rowCount: temporary.records.length })
  }
  const database = await getDatabase()
  await savePeriod(unitKey, period, records, fieldConfigs, 'local', true, {
    // 与历史本身同一事务提交，连归档目录创建失败也有可靠恢复凭据。
    onSaved: async periodId => {
      await assertTemporaryMonthCloseCanReverse(period)
      await run(database, 'INSERT OR REPLACE INTO app_settings(key,value) VALUES (?,?)', [
        monthCloseReceiptKey(period), JSON.stringify({ unitKey, periodId, fingerprint: snapshotFingerprint(records) })
      ])
    }
  })
  return {
    enabled: true,
    created: true,
    alreadySealed: false,
    result: { period, rowCount: records.length, perWorksheet, warnings }
  }
}

function monthCloseReceiptKey(period: HistorySalaryPeriod): string {
  return `local.month-close-receipt.${period.year}-${String(period.month).padStart(2, '0')}`
}

/** 只有本机原子留痕与当前历史仍一致，才提供未完成月结的撤销出口。 */
export async function hasAutomaticMonthCloseReceipt(period: HistorySalaryPeriod): Promise<boolean> {
  const database = await getDatabase()
  const receipts = await all<{ value: string }>(database, 'SELECT value FROM app_settings WHERE key=?', [monthCloseReceiptKey(period)])
  if (!receipts[0]) return false
  const receipt = JSON.parse(receipts[0].value)
  const unit = await readUnitSettings()
  const unitKey = historyUnitKey(unit.unitImportCode, unit.unitFullName)
  const stored = await readStoredLocalSnapshotState(unitKey, period)
  return !!stored && stored.snapshot_source === 'local' && Number(stored.sealed) === 1 &&
    receipt.unitKey === unitKey && receipt.periodId === stored.id &&
    receipt.fingerprint === await readStoredSnapshotFingerprint(stored.id)
}

/** 取消普通月结时，只撤回该月由本地月结管理的历史工资。 */
export async function removeAutomaticMonthCloseHistory(
  period: HistorySalaryPeriod,
  recoveryBatchId?: number
): Promise<boolean> {
  const unit = await readUnitSettings()
  const unitKey = historyUnitKey(unit.unitImportCode, unit.unitFullName)
  const stored = await readStoredLocalSnapshotState(unitKey, period)
  if (!stored || stored.snapshot_source !== 'local') return false

  const database = await getDatabase()
  await run(database, 'SAVEPOINT remove_month_history')
  try {
    const configRows = await all<{field_configs_json: string}>(database, 'SELECT field_configs_json FROM history_salary_periods WHERE id=?', [stored.id])
    const configs: HistorySalaryFieldConfig[] = JSON.parse(configRows[0].field_configs_json)
    const keepSchoolHire = schoolHireCloseReceipts(configs).length > 0
    if (recoveryBatchId !== undefined) {
      for (const [tableName, where] of [['history_salary_periods', 'id'], ['history_salary_records', 'period_id']] as const) {
        if (keepSchoolHire && tableName === 'history_salary_periods') continue
        await logRecordSnapshots(database, { batchId: recoveryBatchId, tableName, action: 'cancel-archive',
          rows: await all(database, `SELECT * FROM ${tableName} WHERE ${where}=?${keepSchoolHire ? " AND NOT(salary_type_id='local-temporary' AND batch_id LIKE 'schoolhire-close:%')" : ''}`, [stored.id]) })
      }
    }
    await reverseTemporaryMonthClose(period, recoveryBatchId)
    if (keepSchoolHire) {
      await run(database, "DELETE FROM history_salary_records WHERE period_id=? AND NOT(salary_type_id='local-temporary' AND batch_id LIKE 'schoolhire-close:%')", [stored.id])
      await run(database, "UPDATE history_salary_periods SET snapshot_source='integrated',sealed=0,field_configs_json=? WHERE id=?", [JSON.stringify(configs.filter(config => config.salaryTypeId === 'local-temporary')), stored.id])
      await refreshHistorySalaryPeriodSummary(stored.id)
    } else {
      await run(database, 'DELETE FROM history_salary_records WHERE period_id = ?', [stored.id])
      await run(database, 'DELETE FROM history_salary_periods WHERE id = ?', [stored.id])
    }
    await run(database, 'DELETE FROM app_settings WHERE key=?', [monthCloseReceiptKey(period)])
    await run(database, 'RELEASE SAVEPOINT remove_month_history')
  } catch (error) {
    await run(database, 'ROLLBACK TO SAVEPOINT remove_month_history').catch(() => undefined)
    await run(database, 'RELEASE SAVEPOINT remove_month_history').catch(() => undefined)
    throw error
  }
  return true
}

async function collectLocalSnapshot(period: HistorySalaryPeriod): Promise<{
  records: HistorySalarySnapshotRecord[]
  fieldConfigs: HistorySalaryFieldConfig[]
  perWorksheet: Array<{ worksheetName: string; rowCount: number }>
  warnings: string[]
}> {
  if (
    !Number.isInteger(period.year) ||
    !Number.isInteger(period.month) ||
    period.month < 1 ||
    period.month > 12
  ) {
    throw new Error('请选择有效的月结月份')
  }

  const database = await getDatabase()
  const unit = await readUnitSettings()
  const records: HistorySalarySnapshotRecord[] = []
  const fieldConfigs: HistorySalaryFieldConfig[] = []
  const perWorksheet: Array<{ worksheetName: string; rowCount: number }> = []
  const warnings: string[] = []

  for (const { worksheetName, salaryTypeId } of localSalaryWorksheets) {
    let worksheet: ReturnType<typeof getWorksheetByName>
    try {
      worksheet = getWorksheetByName(worksheetName)
    } catch {
      warnings.push(`未找到工作表 ${worksheetName}，已跳过`)
      continue
    }
    const columns = getWorksheetLocalColumns(worksheet)
    const columnNames = columns.map((column) => column.columnName)
    const yearColumn = pickColumn(columnNames, yearFieldNames)
    const monthColumn = pickColumn(columnNames, monthFieldNames)
    if (!yearColumn || !monthColumn) {
      warnings.push(`${worksheetName} 缺少业务年度或月份列，无法按月快照，已跳过`)
      continue
    }

    const allRows = await all<Row>(database, `SELECT * FROM ${tableNameOf(worksheet)}`)
    const rows = allRows.filter(
      (row) => samePeriodValue(row[yearColumn], period.year) && samePeriodValue(row[monthColumn], period.month)
    )
    perWorksheet.push({ worksheetName, rowCount: rows.length })
    if (rows.length === 0) continue

    // 列配置：code 直接用本地列名，与 values 的键一致，展示层回退链即可命中
    const fieldColumns: HistorySalaryFieldColumn[] = columns.map((column, index) => ({
      code: column.columnName,
      name: column.field.name,
      order: index,
      raw: {}
    }))
    fieldConfigs.push({ salaryTypeId, salaryCategory: worksheetName, columns: fieldColumns })

    const nameColumn = pickColumn(columnNames, nameFieldNames)
    const idCardColumn = pickColumn(columnNames, idCardFieldNames)
    const categoryColumn = pickColumn(columnNames, categoryFieldNames)
    const unitCodeColumn = pickColumn(columnNames, unitCodeFieldNames)
    const unitNameColumn = pickColumn(columnNames, unitNameFieldNames)
    const batchCodeColumn = pickColumn(columnNames, batchCodeFieldNames)
    const batchNameColumn = pickColumn(columnNames, batchNameFieldNames)
    if (!nameColumn || !idCardColumn) {
      warnings.push(`${worksheetName} 缺少姓名或证件号码列，该表未纳入快照`)
      perWorksheet[perWorksheet.length - 1].rowCount = 0
      fieldConfigs.pop()
      continue
    }

    let missingIdentity = 0
    for (const row of rows) {
      const name = text(row[nameColumn])
      const idCard = normalizeIdCard(row[idCardColumn])
      if (!name || !idCard) missingIdentity += 1

      const values: Record<string, unknown> = {}
      const rawValues: Record<string, unknown> = {}
      for (const column of columns) {
        const value = row[column.columnName] ?? ''
        values[column.field.name] = value
        rawValues[column.columnName] = value
      }

      records.push({
        year: period.year,
        month: period.month,
        salaryTypeId,
        // 保留「006事业退休」这类原值：年报与工资条打印的分类靠其中的关键字
        salaryCategory: text(categoryColumn ? row[categoryColumn] : '') || worksheetName,
        batchId: text(batchCodeColumn ? row[batchCodeColumn] : '') || '1',
        batchName: text(batchNameColumn ? row[batchNameColumn] : '') || '[001]工资',
        unitCode: text(unitCodeColumn ? row[unitCodeColumn] : '') || text(unit.unitImportCode),
        unitName: text(unitNameColumn ? row[unitNameColumn] : '') || text(unit.unitFullName),
        name,
        idCard,
        values,
        rawValues
      })
    }
    if (missingIdentity) {
      warnings.push(`${worksheetName} 有 ${missingIdentity} 行缺少姓名或证件号码，已一并快照但不计入有效行`)
    }
  }

  return { records, fieldConfigs, perWorksheet, warnings }
}
