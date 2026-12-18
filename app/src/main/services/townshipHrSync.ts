import {
  all,
  getDatabase,
  loadPersonnelStatusIdentitySets,
  refreshWorksheetPersonnelStatus,
  run
} from '../db/connection'
import { quoteIdentifier } from '../db/schema'
import type {
  TownshipIdCardFillResult,
  TownshipNameIssue,
  WorksheetRecordValue
} from '../../shared/types'
import { getWorksheetByName, tableNameOf, tryFindColumnByName } from './worksheetTable'
import { withExclusiveBusinessOperation } from './businessOperationGate'
import { createOperationBatch, logRecordSnapshots } from './operationLog'

type Row = Record<string, WorksheetRecordValue | number | undefined>

type SheetCtx = {
  tableName: string
  columns: Map<string, string>
}

type NameIdentityMatch = {
  idCard: string
}

const townshipName = '乡镇补贴'

export async function fillTownshipIdCardsByHrName(): Promise<TownshipIdCardFillResult> {
  return withExclusiveBusinessOperation('补全乡镇补贴身份证号', () => fillTownshipIdCardsByHrNameUnlocked())
}

async function fillTownshipIdCardsByHrNameUnlocked(): Promise<TownshipIdCardFillResult> {
  const database = await getDatabase()
  const township = getSheetCtx(townshipName)
  const integratedActive = getSheetCtx('在职工资')
  const integratedRetired = getSheetCtx('退休工资')
  const townshipRows = await all<Row>(database, `SELECT * FROM ${township.tableName}`)
  const integratedActiveRows = await all<Row>(database, `SELECT * FROM ${integratedActive.tableName}`)
  const integratedRetiredRows = await all<Row>(database, `SELECT * FROM ${integratedRetired.tableName}`)
  const identityByName = buildIdentityNameIndex([
    { sheet: integratedActive, rows: integratedActiveRows, idFieldName: '证件号码' },
    { sheet: integratedRetired, rows: integratedRetiredRows, idFieldName: '证件号码' }
  ])
  const idCardColumn = requireColumn(township, '身份证号')
  const issues: TownshipNameIssue[] = []
  const beforeSnapshots: Array<Record<string, unknown>> = []
  let updatedRows = 0

  await run(database, 'BEGIN TRANSACTION')
  try {
    for (const row of townshipRows) {
      const rowId = numberOrZero(row.id)
      const name = normalizeName(readValue(township, row, '姓名'))
      if (!name) continue

      const matched = identityByName.get(name) ?? []
      if (matched.length === 0) {
        issues.push({ name, rowId, reason: 'not-found', matchedCount: 0 })
        continue
      }
      if (matched.length > 1) {
        issues.push({ name, rowId, reason: 'duplicate', matchedCount: matched.length })
        continue
      }

      const idCard = matched[0].idCard
      if (!idCard) {
        issues.push({ name, rowId, reason: 'not-found', matchedCount: 1 })
        continue
      }

      const current = normalizeIdCard(readValue(township, row, '身份证号'))
      if (current === idCard) continue
      if (current) {
        issues.push({ name, rowId, reason: 'conflict', matchedCount: 1 })
        continue
      }
      beforeSnapshots.push({ ...row })
      await run(
        database,
        `UPDATE ${township.tableName} SET ${quoteIdentifier(idCardColumn)} = ?, "md_updated_at" = ? WHERE "id" = ?`,
        [idCard, new Date().toISOString(), rowId]
      )
      updatedRows += 1
    }
    if (beforeSnapshots.length > 0) {
      const batchId = await createOperationBatch(database, {
        kind: 'township.fill-id-cards',
        targetType: 'worksheet',
        targetName: townshipName,
        reason: '根据在职与退休工资自动补全乡镇补贴身份证号'
      })
      await logRecordSnapshots(database, {
        batchId,
        tableName: townshipName,
        worksheetName: townshipName,
        action: 'update',
        rows: beforeSnapshots
      })
    }
    await run(database, 'COMMIT')
  } catch (error) {
    await run(database, 'ROLLBACK')
    throw error
  }

  if (updatedRows > 0) {
    const { activeIds, retiredIds, otherIds } = await loadPersonnelStatusIdentitySets(database)
    await refreshWorksheetPersonnelStatus(database, getWorksheetByName(townshipName), activeIds, retiredIds, otherIds)
  }

  return {
    updatedRows,
    notFoundRows: issues.filter((issue) => issue.reason === 'not-found').length,
    duplicateRows: issues.filter((issue) => issue.reason === 'duplicate').length,
    conflictRows: issues.filter((issue) => issue.reason === 'conflict').length,
    issues
  }
}

function buildIdentityNameIndex(
  sources: Array<{ sheet: SheetCtx; rows: Row[]; idFieldName: string }>
): Map<string, NameIdentityMatch[]> {
  const result = new Map<string, NameIdentityMatch[]>()
  const seen = new Map<string, Set<string>>()
  for (const source of sources) {
    for (const row of source.rows) {
      const name = normalizeName(readValue(source.sheet, row, '姓名'))
      const idCard = normalizeIdCard(readValue(source.sheet, row, source.idFieldName))
      if (!name || !idCard) continue

      const seenKey = idCard
      const seenForName = seen.get(name) ?? new Set<string>()
      if (seenForName.has(seenKey)) continue
      seenForName.add(seenKey)
      seen.set(name, seenForName)

      const bucket = result.get(name) ?? []
      bucket.push({ idCard })
      result.set(name, bucket)
    }
  }
  return result
}

function getSheetCtx(name: string): SheetCtx {
  const worksheet = getWorksheetByName(name)
  const columns = new Map<string, string>()
  for (const field of worksheet.fields) {
    const columnName = tryFindColumnByName(worksheet, field.name)
    if (columnName) columns.set(field.name, columnName)
  }
  return { tableName: tableNameOf(worksheet), columns }
}

function requireColumn(sheet: SheetCtx, fieldName: string): string {
  const column = sheet.columns.get(fieldName)
  if (!column) throw new Error(`缺少字段：${fieldName}`)
  return column
}

function readValue(sheet: SheetCtx, row: Row, fieldName: string): WorksheetRecordValue | undefined {
  const column = sheet.columns.get(fieldName)
  return column ? row[column] : undefined
}

function text(value: unknown): string {
  return value === null || value === undefined ? '' : String(value).trim()
}

function normalizeName(value: unknown): string {
  return text(value).replace(/\s+/g, '')
}

function normalizeIdCard(value: unknown): string {
  return text(value).replace(/[\s,]/g, '').toUpperCase()
}

function numberOrZero(value: unknown): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : 0
}
