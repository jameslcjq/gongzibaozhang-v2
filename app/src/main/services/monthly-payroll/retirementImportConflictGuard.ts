import { all, type DatabaseConnection } from '../../db/connection'
import { quoteIdentifier } from '../../db/schema'
import { findColumnByName, getWorksheetByName, tableNameOf } from '../worksheetTable'
import {
  findRetirementImportConflicts,
  formatRetirementImportConflicts,
  type RetirementImportRow
} from '../../../shared/retirementImportConflict'

const ID_CARD_HEADERS = ['证件号码', '身份证号码', '身份证号', '公民身份号码']
const NAME_HEADERS = ['姓名']

/**
 * 三张工资表导入前的在职/退休冲突检查。必须在任何写入之前调用：
 * 拆分后的退休、其他两组是分别写入的，写了一半再报冲突就留下了半份数据。
 *
 * @param rows 工作簿原始行（键是表头）
 * @param targetOf 每行的目标表（已按「备注一」拆分规则算好）
 */
export async function assertNoRetirementImportConflict(
  database: DatabaseConnection,
  rows: Array<Record<string, unknown>>,
  targetOf: (row: Record<string, unknown>) => string | undefined
): Promise<void> {
  const incoming: RetirementImportRow[] = []
  for (const row of rows) {
    const target = targetOf(row)
    if (target !== '在职工资' && target !== '退休工资') continue
    const idCard = normalizeIdCard(pickHeader(row, ID_CARD_HEADERS))
    if (!idCard) continue
    incoming.push({ idCard, name: String(pickHeader(row, NAME_HEADERS) ?? '').trim(), target })
  }
  if (!incoming.length) return
  const needActive = incoming.some((row) => row.target === '退休工资')
  const needRetired = incoming.some((row) => row.target === '在职工资')
  const conflicts = findRetirementImportConflicts({
    rows: incoming,
    activeIdCards: needActive ? await loadIdCards(database, '在职工资') : new Set(),
    retiredIdCards: needRetired ? await loadIdCards(database, '退休工资') : new Set()
  })
  if (conflicts.length) throw new Error(formatRetirementImportConflicts(conflicts))
}

async function loadIdCards(database: DatabaseConnection, worksheetName: string): Promise<Set<string>> {
  const worksheet = getWorksheetByName(worksheetName)
  const column = findColumnByName(worksheet, '证件号码')
  const rows = await all<{ id_card: unknown }>(
    database,
    `SELECT ${quoteIdentifier(column)} AS id_card FROM ${tableNameOf(worksheet)}`
  )
  return new Set(rows.map((row) => normalizeIdCard(row.id_card)).filter(Boolean))
}

function pickHeader(row: Record<string, unknown>, candidates: string[]): unknown {
  for (const [key, value] of Object.entries(row)) {
    const normalized = key.replace(/[\s*＊]/g, '')
    if (candidates.includes(normalized)) return value
  }
  return undefined
}

function normalizeIdCard(value: unknown): string {
  return String(value ?? '').replace(/[\s,]/g, '').toUpperCase()
}
