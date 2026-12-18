import { all, type DatabaseConnection } from '../../db/connection'
import { getWorksheetLocalColumns, quoteIdentifier } from '../../db/schema'
import { computeLocalReconcileFingerprint, type ReconcileRow } from '../../../shared/localReconcileState'
import { getWorksheetByName } from '../worksheetTable'
import type { IntegratedTablesSnapshot } from './integratedPayroll'
import { normalizeIdCard } from './monthlyPayrollUtils'

const SALARY_WORKSHEETS = ['在职工资', '退休工资', '其他工资'] as const

/**
 * 三张工资表整表内容的指纹，记在每条工资报账记录上，用来回答「这份报表还对不对得上现在的数据」。
 *
 * 为什么要它：同步收到工资变更时，不能按月份把报表一律标过期。对方常常是改完工资、
 * 当场生成报表，再把两者一起发过来——生成本身也会重算写回三张表（个税、应发重算），
 * 所以对方的新报表**必然**与工资变更同包到达。按月份一刀切，等于每次都把对方刚生成的
 * 有效报表判死，「一台生成、另一台推送」就走不通。有了指纹，同步后只需比一比：
 * 报表记录的指纹等于本机落库后的指纹，就是按这份数据算出来的，保留；不等就过期。
 *
 * 取的是**整表**而不是按期间过滤：报表的各个 loader 读的就是整表（三张表只放当月）。
 * 只取工作表元数据里的业务字段，id、sync_uid、md_* 这些各机不同或不同步的列不参与，
 * 同一份数据在两台机器上算出来的指纹必须一样。
 *
 * 缺表按空表算：两边都缺就相等；只有一边读失败则不等，结论偏向「过期」，不会放过。
 */
export function computeSalaryTablesFingerprint(tables: IntegratedTablesSnapshot): string | null {
  const rows: ReconcileRow[] = []
  for (const name of SALARY_WORKSHEETS) {
    let columns: ReturnType<typeof getWorksheetLocalColumns>
    try {
      columns = getWorksheetLocalColumns(getWorksheetByName(name))
    } catch {
      // 元数据里找不到工作表：没有依据判断，交给调用方按旧规则处理。
      return null
    }
    const idColumn = columns.find((column) => column.field.name === '证件号码')?.columnName
    for (const row of tables.get(name) ?? []) {
      rows.push({
        idCard: `${name}|${normalizeIdCard(idColumn ? row[idColumn] : '')}`,
        name: '',
        values: Object.fromEntries(columns.map((column) => [column.field.name, row[column.columnName]]))
      })
    }
  }
  return computeLocalReconcileFingerprint(rows)
}

/** 读本机当前三张表并算指纹。同步落库在事务里调用，必须用传进来的连接。 */
export async function readSalaryTablesFingerprint(database: DatabaseConnection): Promise<string | null> {
  const tables: IntegratedTablesSnapshot = new Map()
  for (const name of SALARY_WORKSHEETS) {
    try {
      tables.set(name, await all<Record<string, unknown>>(database, `SELECT * FROM ${quoteIdentifier(name)}`))
    } catch {
      // 表不存在按空表算，与生成端 loadIntegratedTablesSnapshot 的缺表处理一致。
    }
  }
  return computeSalaryTablesFingerprint(tables)
}
