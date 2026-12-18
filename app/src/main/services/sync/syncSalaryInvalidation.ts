import { all, get, type DatabaseConnection } from '../../db/connection'
import { getWorksheetLocalColumns, quoteIdentifier } from '../../db/schema'
import { getWorksheetByName } from '../worksheetTable'
import { isIntegratedSalaryWorksheet } from '../../../shared/integratedSalaryImportMode'
import { markPayrollRunsOutdatedByIds } from '../monthly-payroll/invalidateWorksheetPayrollRuns'
import { toPayrollPeriod } from '../monthly-payroll/payrollPeriod'
import { readSalaryTablesFingerprint } from '../monthly-payroll/salaryTablesFingerprint'
import { overlayInsuranceBackpay, parseInsuranceSnapshot, readFinalInsuranceResults } from '../insuranceFinalResults'
import { canonicalizeForHash } from '../../../shared/sync/changeLog'
import type { InsuranceFinalResult } from '../../../shared/insuranceAssessment'

/** 同步接收工资变更后的失效原因，与本地修改区分开，便于追溯是谁动的。 */
const SYNC_REASON = '同步收到对方的工资数据变更，请重新生成报表'
const INSURANCE_SYNC_REASON = '同步收到最终补扣结果变更，请重新生成报表'

const RUNS_TABLE = 'monthly_payroll_runs'

/**
 * 同步落库后补做「本机未归档报表失效」。
 *
 * 本地每一条写路径都调了 `invalidateWorksheetPayrollRuns`（`worksheetRecords` 的新增、
 * 修改、删除、批量删、清空）或 `markIntegratedPeriodRunsOutdated`（直接导入），但同步是
 * 按 sync_uid 裸 SQL 写表的，一个钩子都不触发。增量接收（`applyIncomingChanges`）和冲突
 * 处理里的「采用对方」（`resolveUnifiedSyncConflict`）是两条独立的写入路径，都要接。
 *
 * **不能只靠发送端传过来的报表状态。** `monthly_payroll_runs` 本身是同步表，对方那条 run
 * 会原样同步过来，可本机自己生成的那条是另一个 sync_uid 的独立行，对方把自己的标过期跟
 * 本机这条毫无关系。所以必须在接收端重新判断。
 *
 * **也不能按月份一刀切。** 对方常常是改完工资当场生成报表，两者同包到达；生成本身还会
 * 重算写回三张表，所以对方的新报表**必然**伴随工资变更一起来。按月份全标，等于每次都把
 * 对方刚生成的有效报表判死。判断依据是报表上记录的三张表指纹
 * （`salary_tables_fingerprint`，生成时写入）：与本机落库后的指纹相等就是按这份数据算的，
 * 保留；不等——本机改过、对方后来又改过、或某条工资因冲突没落库——就过期。
 *
 * 要判断的报表：
 *   - 受影响月份里本机已有的未归档报表；
 *   - 这一包里收到的报表，不论月份——对方生成时可能还没收到本机的改动，
 *     只看月份的话，一包里只有报表没有工资变更时就会漏判。
 *
 * 没有指纹的老记录（升级前生成）说不清按哪份数据算的，沿用原规则：所在月份有工资变更就
 * 过期，没有就不动。
 *
 * 最终补扣存在报表快照里，不会改变三表指纹。写前/写后另记其单位与执行期，删除和取消
 * 也保留原范围。整包落库后复用出文件的补扣算法核对输出；同包的新报表已匹配则保留。
 * 收到的报表也核对本机最终结果，避免其依赖的补扣变更因冲突未落库却仍显示有效。
 *
 * 基线包不走这里：基线是先 `clearBaselineTables` 再整表灌入，`monthly_payroll_runs` 本身
 * 也一起被替换，本机不存在"幸存的未归档报表"需要失效。
 */
export class SyncSalaryPeriodCollector {
  private readonly periods = new Set<string>()
  private allPeriods = false
  private readonly incomingRuns = new Set<string>()
  private readonly insurancePeriods = new Map<string, Set<string>>()
  private readonly columnCache = new Map<string, { year: string; month: string } | null>()

  /** 该表是不是三张工资表之一。不是就不用查期间，省掉每行一次 SELECT。 */
  tracks(tableName: string): boolean {
    return isIntegratedSalaryWorksheet(tableName)
  }

  /**
   * 记下某一行当前所在的期间。
   *
   * 删除与改期间都必须在写之前调一次（写完就查不到原期间了），新增与改期间在写之后再调
   * 一次，这样新旧两个月都会被纳入判断——月结推进正是原地改「业务年度/月份」。
   */
  async note(database: DatabaseConnection, tableName: string, syncUid: string): Promise<void> {
    if (tableName === RUNS_TABLE) {
      await this.noteInsuranceResults(database, syncUid)
      return
    }
    if (this.allPeriods || !this.tracks(tableName)) return
    const columns = this.resolveColumns(tableName)
    if (!columns) {
      // 缺业务年度或月份时无法判断影响范围，保守把全部未归档报表纳入判断。
      this.allPeriods = true
      return
    }
    const row = await get<{ year: unknown; month: unknown }>(
      database,
      `SELECT ${quoteIdentifier(columns.year)} AS year, ${quoteIdentifier(columns.month)} AS month
       FROM ${quoteIdentifier(tableName)} WHERE sync_uid = ? LIMIT 1`,
      [syncUid]
    )
    // 行还不存在（新增之前调用）不是异常，写完那次会补上。
    if (!row) return
    const period = toPayrollPeriod(row.year, row.month)
    if (!period) {
      this.allPeriods = true
      return
    }
    this.periods.add(periodKey(period.year, period.month))
  }

  /** 记下这一包里落库的报表记录。删除不用记：记录都没了，无所谓有效无效。 */
  noteRun(tableName: string, syncUid: string): void {
    if (tableName === RUNS_TABLE) this.incomingRuns.add(syncUid)
  }

  /** 在同步事务内、提交之前调用一次。 */
  async flush(database: DatabaseConnection): Promise<void> {
    if (!this.allPeriods && !this.periods.size && !this.incomingRuns.size && !this.insurancePeriods.size) return
    const candidates = await all<{
      id: number
      year: unknown
      month: unknown
      sync_uid: unknown
      salary_tables_fingerprint: unknown
      unit_full_name: unknown
    }>(
      database,
      `SELECT id, year, month, sync_uid, salary_tables_fingerprint, unit_full_name
       FROM ${RUNS_TABLE}
       WHERE archived_at IS NULL AND COALESCE(is_outdated, 0) = 0`
    )
    let current: string | null | undefined
    const stale: number[] = []
    const insuranceStale: number[] = []
    const insuranceByUnit = new Map<string, {
      results: InsuranceFinalResult[]
      snapshots: Map<number, string | null>
    }>()
    for (const candidate of candidates) {
      const salaryTouched = this.allPeriods || this.periods.has(periodKey(candidate.year, candidate.month))
      const received = this.incomingRuns.has(String(candidate.sync_uid ?? ''))
      if (salaryTouched || received) {
        const recorded = String(candidate.salary_tables_fingerprint ?? '').trim()
        if (recorded) {
          current ??= await readSalaryTablesFingerprint(database)
          // 本机指纹算不出来时没有依据说它还对，按有工资变更就过期处理。
          if (current ? recorded !== current : salaryTouched) {
            stale.push(candidate.id)
            continue
          }
        } else if (salaryTouched) {
          stale.push(candidate.id)
          continue
        }
      }
      const unitName = String(candidate.unit_full_name ?? '').trim()
      const insuranceTouched = this.insurancePeriods.get(unitName)?.has(periodKey(candidate.year, candidate.month))
      if (!unitName || (!insuranceTouched && !received)) continue
      let insurance = insuranceByUnit.get(unitName)
      if (!insurance) {
        const final = await readFinalInsuranceResults(unitName)
        insurance = {
          results: final.items.map(item => item.result),
          snapshots: new Map(final.rows.map(row => [row.id, row.report_snapshot]))
        }
        insuranceByUnit.set(unitName, insurance)
      }
      const period = toPayrollPeriod(candidate.year, candidate.month)
      if (!period || !insuranceOutputMatches(
        insurance.snapshots.get(candidate.id), insurance.results,
        `${period.year}-${String(period.month).padStart(2, '0')}`
      )) {
        insuranceStale.push(candidate.id)
      }
    }
    await markPayrollRunsOutdatedByIds(database, stale, SYNC_REASON)
    await markPayrollRunsOutdatedByIds(database, insuranceStale, INSURANCE_SYNC_REASON)
  }

  private async noteInsuranceResults(database: DatabaseConnection, syncUid: string): Promise<void> {
    const row = await get<{ unit_full_name: unknown; report_snapshot: unknown }>(database,
      `SELECT unit_full_name, report_snapshot FROM ${RUNS_TABLE} WHERE sync_uid = ? LIMIT 1`, [syncUid])
    if (!row) return
    const results = parseInsuranceSnapshot(row.report_snapshot)?.insuranceFinalResults ?? []
    if (!results.length) return
    const unitName = String(row.unit_full_name ?? '')
    if (!unitName) throw new Error('最终补扣记录缺少单位，无法确认受影响报表')
    const periods = this.insurancePeriods.get(unitName) ?? new Set<string>()
    for (const result of results) {
      const matched = /^(\d{4})-(\d{2})$/.exec(result.executionMonth)
      const period = matched ? toPayrollPeriod(matched[1], matched[2]) : null
      if (!period) throw new Error('最终补扣记录缺少有效执行期，无法确认受影响报表')
      periods.add(periodKey(period.year, period.month))
    }
    this.insurancePeriods.set(unitName, periods)
  }

  private resolveColumns(tableName: string): { year: string; month: string } | null {
    if (this.columnCache.has(tableName)) return this.columnCache.get(tableName) ?? null
    let resolved: { year: string; month: string } | null = null
    try {
      const columns = getWorksheetLocalColumns(getWorksheetByName(tableName))
      const year = columns.find((column) => column.field.name === '业务年度')?.columnName
      const month = columns.find((column) => column.field.name === '月份')?.columnName
      if (year && month) resolved = { year, month }
    } catch {
      resolved = null
    }
    this.columnCache.set(tableName, resolved)
    return resolved
  }
}

function periodKey(year: unknown, month: unknown): string {
  return `${Number(year)}-${Number(month)}`
}

function insuranceOutputMatches(value: unknown, results: InsuranceFinalResult[], period: string): boolean {
  const snapshot = parseInsuranceSnapshot(value)
  if (!snapshot) return !results.some(result => result.executionMonth === period && result.status === 'scheduled')
  try {
    const expected = overlayInsuranceBackpay(snapshot, results, period)
    return canonicalizeForHash(snapshot.insuranceOutputAmounts ?? {}) === canonicalizeForHash(expected.insuranceOutputAmounts ?? {})
  } catch {
    // 出文件时同样会拒绝覆盖被手工修改的补扣格或重复人员行。此处只使报告失效，
    // 不在同步里覆盖金额，避免旧报告继续作为可月结的有效结果。
    return false
  }
}
