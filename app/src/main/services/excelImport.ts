import { basename } from 'node:path'
import {
  all,
  get,
  getDatabase,
  loadPersonnelStatusIdentitySets,
  refreshAllPersonnelStatuses,
  run,
  runWithLastId
} from '../db/connection'
import {
  decideIntegratedSalaryImportMode,
  describeAppendOnlyResult,
  isIntegratedSalaryWorksheet
} from '../../shared/integratedSalaryImportMode'
import { getWorksheetLocalColumns, quoteIdentifier } from '../db/schema'
import { readWorksheetMetadata } from '../db/metadata'
import {
  getHeaderAliases,
  getSplitConfig,
  inferWorksheet,
  type SplitConfig
} from './worksheetInference'
import { readWorkbookRows } from './excelWorkbookRows'
import { normalizeTownshipAllowanceImportedRows } from './township-allowance/townshipAllowance'
import { readUnitSettings } from './unitSettings'
import { readMonthlyPayrollSettings } from './monthly-payroll/monthlyPayrollSettings'
import { applyIntegratedComputedFieldsToRows } from './monthly-payroll/integratedPayrollRules'
import { markIntegratedPeriodRunsOutdated } from './monthly-payroll/monthlyPayrollRuns'
import { invalidateWorksheetPayrollRuns } from './monthly-payroll/invalidateWorksheetPayrollRuns'
import { assertInitializationFilePeriod, assertIntegratedAutoImportPeriod } from './monthly-payroll/integratedAutoImportGuard'
import { assertNoRetirementImportConflict } from './monthly-payroll/retirementImportConflictGuard'
import type { PayrollPeriod } from './monthly-payroll/payrollPeriod'
import { createOperationBatch, logRowsBeforeDelete } from './operationLog'
import {
  getIdentityColumnName,
  getPersonnelStatusColumnName,
  isPersonnelStatusTargetWorksheet,
  resolvePersonnelStatus
} from './personnelStatus'
import type {
  ImportBatchSummary,
  ImportPreview,
  ImportPreviewChange,
  ImportPreviewDiff,
  ImportPreviewRow,
  WorksheetMeta,
  WorksheetRecordValue
} from '../../shared/types'

import { withPayrollImportQueue } from './payrollImportQueue'
import { ImportDeferredError } from './importDeferred'
import { withBusinessOperation } from './businessOperationGate'
import { assertInitialSyncComplete } from './sync/syncBusinessGuard'

type CommitExcelImportOptions = {
  /** 后台入口必须在排队后和真正写入前重新核对授权。 */
  backgroundImport?: boolean
  confirmUpdates?: boolean
  // 一体化导出的三张工资表自动入库时开启：跳过“字段有变化需人工确认”门槛，
  // 改由期间护栏（assertIntegratedAutoImportPeriod）把关，仅监控器路径使用。
  integratedAutoConfirm?: boolean
  expectedPeriod?: PayrollPeriod
}

const integratedDetailWorksheetNames = new Set(['在职工资', '退休工资', '其他工资'])


type ImportRowPlan = {
  row: Record<string, WorksheetRecordValue>
  rowNumber?: number
  uniqueKey?: string
  partitionKey?: string
  action: 'insert' | 'update' | 'unchanged'
  recordId?: number
  previousValues?: Record<string, WorksheetRecordValue>
  changedValues?: Record<string, WorksheetRecordValue>
  changes: ImportPreviewChange[]
}

// 导入时保留原值、不参与覆盖的字段。工资年报曾是唯一一条，该模块已于 2026-09-22 删除。
const retainedImportFieldNames = new Map<string, Set<string>>()

const identityFieldNames = new Set([
  '\u8bc1\u4ef6\u53f7\u7801*',
  '\u8bc1\u4ef6\u53f7\u7801',
  '\u8eab\u4efd\u8bc1\u53f7',
  '\u8eab\u4efd\u8bc1\u53f7\u7801'
])

const worksheetUniqueFieldNames = new Map<string, string>([
  ['\u4e61\u9547\u5de5\u4f5c\u5e74\u9650\u5bf9\u7167', '\u91d1\u989d']
])

const unitNameHeaderNames = new Set([
  '单位名称',
  '单位名称*',
  '单位全称',
  '预算单位名称',
  '预算单位全称'
])

const unitCodeHeaderNames = new Set([
  '单位代码',
  '单位代码*',
  '单位编码',
  '单位预算编码',
  '预算单位编码',
  '预算单位代码'
])

// \u540c\u4e00\u8868\u5185\uff0c\u9664\u552f\u4e00\u5217\u5916\u8fd8\u9700\u4f5c\u4e3a\u53bb\u91cd\u7ef4\u5ea6\u7684\u5b57\u6bb5\u3002
// 例：在职工资 同一人会同时存在 工资批次编码 001/002 两笔记录，去重必须按 (证件号码, 工资批次编码) 而非仅 证件号码。
const worksheetPartitionFieldNames = new Map<string, string[]>([
  ['在职工资', ['工资批次编码']],
  ['退休工资', ['工资批次编码']],
  ['其他工资', ['工资批次编码']]
])

export async function previewExcelFile(
  filePath: string,
  worksheetIdOverride?: string,
  expectedPeriod?: PayrollPeriod
): Promise<ImportPreview> {
  let worksheet: WorksheetMeta | undefined
  if (worksheetIdOverride) {
    worksheet = readWorksheetMetadata().find((item) => item.worksheetId === worksheetIdOverride)
    if (!worksheet) throw new Error(`未找到工作表：${worksheetIdOverride}`)
  } else {
    const result = (await inferWorksheet(filePath))
    if (!result.worksheet) {
      throw new Error(result.reason || '表头未匹配任何工作表')
    }
    worksheet = result.worksheet
  }

  const rawRows = await readWorkbookRows(filePath, worksheet, { allowUnknownHeaders: true })
  if (expectedPeriod) assertInitializationFilePeriod(rawRows, worksheet.name, expectedPeriod)
  const columns = getWorksheetLocalColumns(worksheet)
  const headerMap = new Map<string, { columnName: string; fieldName: string }>()
  const columnHeaderMap = new Map<string, string>()

  for (const column of columns) {
    headerMap.set(normalizeHeader(column.field.name), {
      columnName: column.columnName,
      fieldName: column.field.name
    })
    columnHeaderMap.set(normalizeHeader(column.field.name), column.columnName)
    headerMap.set(normalizeHeader(column.columnName), {
      columnName: column.columnName,
      fieldName: column.field.name
    })
    columnHeaderMap.set(normalizeHeader(column.columnName), column.columnName)
  }

  const aliases = getHeaderAliases(worksheet.name)
  for (const [aliasHeader, targetFieldName] of Object.entries(aliases)) {
    const target = columns.find((column) => column.field.name === targetFieldName)
    if (!target) continue
    headerMap.set(normalizeHeader(aliasHeader), {
      columnName: target.columnName,
      fieldName: target.field.name
    })
    columnHeaderMap.set(normalizeHeader(aliasHeader), target.columnName)
  }

  const matchedHeaders: ImportPreview['matchedHeaders'] = []
  const unknownHeaderSet = new Set<string>()
  const seenHeaderKeys = new Set<string>()

  const previewRows: ImportPreviewRow[] = rawRows.slice(0, 50).map((row, index) => {
    const values: Record<string, WorksheetRecordValue> = {}
    const warnings: string[] = []

    for (const [source, raw] of Object.entries(row)) {
      const normalized = normalizeHeader(source)
      const matched = headerMap.get(normalized)
      if (!matched) {
        unknownHeaderSet.add(source)
        continue
      }
      if (!seenHeaderKeys.has(matched.columnName)) {
        seenHeaderKeys.add(matched.columnName)
        matchedHeaders.push({
          source,
          columnName: matched.columnName,
          fieldName: matched.fieldName
        })
      }
      values[matched.columnName] = coerceValue(raw)
    }

    if (Object.keys(values).length === 0) {
      warnings.push('该行没有匹配到任何字段')
    }

    return { rowNumber: index + 2, values, warnings }
  })

  const database = await getDatabase()
  await validateImportedUnitIdentity(basename(filePath), worksheet, rawRows, columns, columnHeaderMap)
  const uniqueColumnName = findUniqueColumnName(worksheet.name, columns)
  const partitionColumnNames = findPartitionColumnNames(worksheet.name, columns)
  let sanitizedRows = dedupeRowsByUniqueKey(rawRows, columnHeaderMap, uniqueColumnName, partitionColumnNames)
  await applyTownshipIdCardsToRows(database, worksheet, columns, sanitizedRows)
  sanitizedRows = dedupeMappedRowsByUniqueKey(sanitizedRows, uniqueColumnName, partitionColumnNames)
  await applyTownshipUnitFullNames(database, worksheet, columns, sanitizedRows)
  sanitizeRetainedImportRows(worksheet, columns, sanitizedRows)
  await applyPersonnelStatusToRows(database, worksheet, sanitizedRows)
  const monthlyPayrollSettings = await readMonthlyPayrollSettings()
  applyIntegratedComputedFieldsToRows(worksheet, sanitizedRows, monthlyPayrollSettings.taxField)
  const rawPlan = await buildImportPlan(database, worksheet, columns, sanitizedRows, uniqueColumnName, partitionColumnNames)
  const salaryAppendOnly = await resolveIntegratedSalaryAppendOnly(database, worksheet.name)
  const effectivePlan = salaryAppendOnly ? rawPlan.filter((item) => item.action === 'insert') : rawPlan
  const diff = summarizeImportPlan(worksheet, columns, uniqueColumnName, effectivePlan)

  return {
    worksheetId: worksheet.worksheetId,
    worksheetName: worksheet.name,
    matchedHeaders,
    unknownHeaders: Array.from(unknownHeaderSet),
    rows: previewRows,
    totalRows: rawRows.length,
    diff
  }
}

export function commitExcelImport(
  filePath: string,
  worksheetId: string,
  options: CommitExcelImportOptions = {}
): Promise<ImportBatchSummary> {
  return withPayrollImportQueue(() => withBusinessOperation(() => commitExcelImportWithLog(filePath, worksheetId, options)))
}

async function commitExcelImportWithLog(
  filePath: string,
  worksheetId: string,
  options: CommitExcelImportOptions = {}
): Promise<ImportBatchSummary> {
  assertInitialSyncComplete(await getDatabase())
  if (options.backgroundImport) {
    const { assertBackgroundImportLicense } = await import('./backgroundImportLicense')
    await assertBackgroundImportLicense()
  }
  try {
    return await commitExcelImportInternal(filePath, worksheetId, options)
  } catch (error) {
    // 将失败记录写入 import_logs，使通知区域能显示本次失败
    if (error instanceof ImportDeferredError) throw error
    const sourceName = basename(filePath)
    const errMsg = error instanceof Error ? error.message : '导入失败'
    const worksheetName =
      readWorksheetMetadata().find((item) => item.worksheetId === worksheetId)?.name ?? worksheetId
    try {
      const database = await getDatabase()
      await run(
        database,
        `INSERT INTO import_logs (file_name, worksheet_name, ok, imported_rows, message) VALUES (?, ?, 0, 0, ?)`,
        [sourceName, worksheetName, errMsg]
      )
    } catch {
      // best-effort，不影响主流程抛出原始错误
    }
    throw error
  }
}

async function commitExcelImportInternal(
  filePath: string,
  worksheetId: string,
  options: CommitExcelImportOptions = {}
): Promise<ImportBatchSummary> {
  const worksheets = readWorksheetMetadata()
  const worksheet = worksheets.find((item) => item.worksheetId === worksheetId)
  if (!worksheet) throw new Error(`未找到工作表：${worksheetId}`)

  const sourceName = basename(filePath)


  const rows = await readWorkbookRows(filePath, worksheet)
  if (rows.length === 0) {
    const mandatoryNonEmptyWorksheets = new Set(['在职工资'])
    if (mandatoryNonEmptyWorksheets.has(worksheet.name)) {
      throw new Error(`${worksheet.name} 中没有有效人员数据（0 行），判定为异常空表，未导入`)
    }
    const emptyMessage = `${worksheet.name} 本期无人员数据（未变更已有数据）`
    const database = await getDatabase()
    await run(
      database,
      `INSERT INTO import_logs (file_name, worksheet_name, ok, imported_rows, message) VALUES (?, ?, 1, 0, ?)`,
      [sourceName, worksheet.name, emptyMessage]
    )
    return {
      id: 0,
      sourceName,
      worksheetName: worksheet.name,
      worksheetId: worksheet.worksheetId,
      status: 'imported',
      rowCount: 0,
      insertedRows: 0,
      updatedRows: 0,
      unchangedRows: 0,
      message: emptyMessage,
      createdAt: new Date().toISOString()
    }
  }
  const splitConfig = getSplitConfig(worksheet.name)

  // 一体化导出的三张工资表：本地三张表是权威来源，导入只追加新人新批次（insertRowsAsBatch 里过滤掉
  // update），所以这里不因"字段有变化"卡住。期间护栏挡住旧文件回灌/异常未来数据；通过后按
  // confirmUpdates 放行，并在落库后标记本月结果过期。
  let effectiveOptions = options
  let integratedPeriod: PayrollPeriod | undefined
  if (options.integratedAutoConfirm && integratedDetailWorksheetNames.has(worksheet.name)) {
    const database = await getDatabase()
    integratedPeriod = await assertIntegratedAutoImportPeriod(database, worksheet, worksheets, rows, splitConfig)
    const expected = options.expectedPeriod
    if (expected && (expected.year !== integratedPeriod.year || expected.month !== integratedPeriod.month)) {
      throw new Error(`一体化返回的${worksheet.name}为${integratedPeriod.year}年${integratedPeriod.month}月，与请求的${expected.year}年${expected.month}月不符，已停止初始化。请核对登录年度。`)
    }
    effectiveOptions = { ...options, confirmUpdates: true }
  }
  // 在职/退休换表的人会被"只增不改"当成新人追加：必须在任何写入之前整份拦下（拆分后分两次写）。
  if (integratedDetailWorksheetNames.has(worksheet.name)) {
    await assertNoRetirementImportConflict(await getDatabase(), rows, (row) =>
      splitConfig ? pickSplitTarget(row, splitConfig) : worksheet.name
    )
  }

  if (!splitConfig) {
    const summary = await insertRowsAsBatch(sourceName, worksheet, rows, effectiveOptions)
    await markIntegratedImportPeriodOutdated(integratedPeriod)
    return summary
  }

  const groups = new Map<string, Array<Record<string, unknown>>>()
  for (const row of rows) {
    const target = pickSplitTarget(row, splitConfig)
    if (!target) continue
    const list = groups.get(target) ?? []
    list.push(row)
    groups.set(target, list)
  }

  const summaries: ImportBatchSummary[] = []
  const splitEntries = [...groups.entries()]
    .map(([targetName, targetRows]) => ({
      targetWorksheet: worksheets.find((item) => item.name === targetName),
      targetRows
    }))
    .filter((entry): entry is { targetWorksheet: ReturnType<typeof readWorksheetMetadata>[number]; targetRows: Array<Record<string, unknown>> } =>
      Boolean(entry.targetWorksheet) && entry.targetRows.length > 0
    )
    .sort((left, right) => {
      const leftPrimary = left.targetWorksheet.name === worksheet.name ? 1 : 0
      const rightPrimary = right.targetWorksheet.name === worksheet.name ? 1 : 0
      return leftPrimary - rightPrimary
    })

  if (splitEntries.length === 0) {
    throw new Error(`分流后没有可导入的行（依据字段：${splitConfig.field}）`)
  }

  const database = await getDatabase()
  await run(database, 'BEGIN TRANSACTION')
  try {
    for (const { targetWorksheet, targetRows } of splitEntries) {
      const summary = await insertRowsAsBatch(sourceName, targetWorksheet, targetRows, {
        ...effectiveOptions,
        useOuterTransaction: true
      })
      summaries.push(summary)
    }
    const primaryInTx =
      summaries.find((item) => item.worksheetName === worksheet.name) ?? summaries[summaries.length - 1]
    const othersInTx = summaries.filter((item) => item.id !== primaryInTx.id)
    if (othersInTx.length > 0) {
      const extra = othersInTx
        .map((item) => `${item.worksheetName} ${item.rowCount} 行（批次 #${item.id}）`)
        .join('；')
      const combinedMessage = `${primaryInTx.message ?? ''}；分流另导入 ${extra}`
      const totalImportedRows = summaries.reduce((sum, item) => sum + item.rowCount, 0)
      primaryInTx.message = combinedMessage
      primaryInTx.splitSummaries = othersInTx
      await run(
        database,
        'UPDATE import_logs SET imported_rows = ?, message = ? WHERE batch_id = ?',
        [totalImportedRows, combinedMessage, primaryInTx.id]
      )
    }
    await run(database, 'COMMIT')
  } catch (error) {
    await run(database, 'ROLLBACK').catch(() => undefined)
    throw error
  }
  await refreshAllPersonnelStatuses(database)

  const primary =
    summaries.find((item) => item.worksheetName === worksheet.name) ?? summaries[summaries.length - 1]
  await markIntegratedImportPeriodOutdated(integratedPeriod)
  return primary
}

async function markIntegratedImportPeriodOutdated(period: PayrollPeriod | undefined): Promise<void> {
  if (!period) return
  try {
    await markIntegratedPeriodRunsOutdated(period.year, period.month)
  } catch (error) {
    // 标记失败不影响导入结果，仅记录日志
    console.warn('[integrated-import] 标记本月报账结果过期失败：', error instanceof Error ? error.message : error)
  }
}

function pickSplitTarget(
  row: Record<string, unknown>,
  config: SplitConfig
): string | undefined {
  const raw = row[config.field]
  const value = raw === null || raw === undefined ? '' : String(raw).trim()
  for (const rule of config.rules) {
    if (rule.match === 'empty' && value === '') return rule.target
    if (rule.match === 'non-empty' && value !== '') return rule.target
    if (rule.match === 'equals' && value === (rule.value ?? '')) return rule.target
  }
  return undefined
}

async function validateImportedUnitIdentity(
  sourceName: string,
  worksheet: WorksheetMeta,
  rows: Array<Record<string, unknown>>,
  columns: Array<{ field: WorksheetMeta['fields'][number]; columnName: string }>,
  headerMap: Map<string, string>
): Promise<void> {
  if (rows.length === 0) return

  const unitNameValues = new Map<string, { label: string; rows: number[] }>()
  const unitCodeValues = new Map<string, { label: string; rows: number[] }>()
  const fieldNameByColumn = new Map(columns.map((column) => [column.columnName, column.field.name]))

  rows.forEach((row, rowIndex) => {
    for (const [sourceHeader, rawValue] of Object.entries(row)) {
      const value = cleanText(rawValue)
      if (!value) continue

      const matchedColumn = headerMap.get(normalizeHeader(sourceHeader))
      const semanticName = matchedColumn ? fieldNameByColumn.get(matchedColumn) : undefined
      const headerKind = resolveUnitIdentityHeaderKind(sourceHeader) ?? resolveUnitIdentityHeaderKind(semanticName)
      if (!headerKind) continue

      const targetMap = headerKind === 'name' ? unitNameValues : unitCodeValues
      const normalized = headerKind === 'name' ? normalizeUnitName(value) : normalizeUnitCode(value)
      if (!normalized) continue
      const entry = targetMap.get(normalized) ?? { label: value, rows: [] }
      if (entry.rows.length < 5) entry.rows.push(rowIndex + 1)
      targetMap.set(normalized, entry)
    }
  })

  if (unitNameValues.size === 0 && unitCodeValues.size === 0) return

  const settings = await readUnitSettings()
  const expectedName = normalizeUnitName(settings.unitFullName)
  const expectedCode = normalizeUnitCode(settings.unitImportCode)
  const errors: string[] = []

  if (unitNameValues.size > 0 && !expectedName) {
    errors.push('系统设置中未填写单位全称')
  } else {
    for (const [value, entry] of unitNameValues) {
      if (value === expectedName) continue
      errors.push(`单位名称为"${entry.label}"，系统设置为"${settings.unitFullName || '未填写'}"`)
    }
  }

  if (unitCodeValues.size > 0 && !expectedCode) {
    errors.push('系统设置中未填写预算单位编码')
  } else {
    for (const [value, entry] of unitCodeValues) {
      if (value === expectedCode) continue
      errors.push(`单位预算编码为"${entry.label}"，系统设置为"${settings.unitImportCode || '未填写'}"`)
    }
  }

  if (errors.length === 0) return

  const shownErrors = errors.slice(0, 6)
  const rest = errors.length > shownErrors.length ? `等 ${errors.length} 项` : ''
  throw new Error(
    [
      `导入已暂停：${sourceName} 的单位信息与系统设置不一致，不能导入 ${worksheet.name}。`,
      ...shownErrors.map((item) => `- ${item}`),
      rest,
      '请确认文件单位和「系统设置 → 单位信息」一致后再导入。'
    ].filter(Boolean).join('\n')
  )
}

function resolveUnitIdentityHeaderKind(value: string | undefined): 'name' | 'code' | undefined {
  const normalized = normalizeUnitIdentityHeader(value)
  if (!normalized) return undefined
  if (unitNameHeaderNames.has(normalized)) return 'name'
  if (unitCodeHeaderNames.has(normalized)) return 'code'
  if (normalized.includes('单位') && normalized.includes('名称')) return 'name'
  if (normalized.includes('单位') && normalized.includes('全称')) return 'name'
  if (normalized.includes('单位') && normalized.includes('编码')) return 'code'
  if (normalized.includes('单位') && normalized.includes('代码')) return 'code'
  return undefined
}

function normalizeUnitIdentityHeader(value: string | undefined): string {
  return String(value ?? '').trim().replace(/\s+/g, '')
}

function normalizeUnitName(value: unknown): string {
  return cleanText(value).replace(/\s+/g, '')
}

function normalizeUnitCode(value: unknown): string {
  const raw = cleanText(value).replace(/[,\s]+/g, '')
  if (!raw) return ''
  if (/^\d+(\.0+)?$/.test(raw)) {
    const digits = raw.replace(/\.0+$/, '')
    return digits.length < 6 ? digits.padStart(6, '0') : digits
  }
  return raw.toUpperCase()
}

async function insertRowsAsBatch(
  sourceName: string,
  worksheet: ReturnType<typeof readWorksheetMetadata>[number],
  rows: Array<Record<string, unknown>>,
  options: CommitExcelImportOptions & { useOuterTransaction?: boolean } = {}
): Promise<ImportBatchSummary> {
  const columns = getWorksheetLocalColumns(worksheet)
  const headerMap = new Map<string, string>()
  for (const column of columns) {
    headerMap.set(normalizeHeader(column.field.name), column.columnName)
    headerMap.set(normalizeHeader(column.columnName), column.columnName)
  }
  const aliases = getHeaderAliases(worksheet.name)
  for (const [aliasHeader, targetFieldName] of Object.entries(aliases)) {
    const target = columns.find((column) => column.field.name === targetFieldName)
    if (target) headerMap.set(normalizeHeader(aliasHeader), target.columnName)
  }
  await validateImportedUnitIdentity(sourceName, worksheet, rows, columns, headerMap)
  const uniqueColumnName = findUniqueColumnName(worksheet.name, columns)
  const partitionColumnNames = findPartitionColumnNames(worksheet.name, columns)
  const tableName = quoteIdentifier(worksheet.name)
  const database = await getDatabase()
  let sanitizedRows = dedupeRowsByUniqueKey(rows, headerMap, uniqueColumnName, partitionColumnNames)
  await applyTownshipIdCardsToRows(database, worksheet, columns, sanitizedRows)
  sanitizedRows = dedupeMappedRowsByUniqueKey(sanitizedRows, uniqueColumnName, partitionColumnNames)
  await applyTownshipUnitFullNames(database, worksheet, columns, sanitizedRows)
  const retainedImportCleanup = sanitizeRetainedImportRows(worksheet, columns, sanitizedRows)
  await applyPersonnelStatusToRows(database, worksheet, sanitizedRows)
  const monthlyPayrollSettings = await readMonthlyPayrollSettings()
  const integratedComputedSummary = applyIntegratedComputedFieldsToRows(
    worksheet,
    sanitizedRows,
    monthlyPayrollSettings.taxField
  )
  const rawImportPlan = await buildImportPlan(database, worksheet, columns, sanitizedRows, uniqueColumnName, partitionColumnNames)
  // 三张工资表是本地权威来源：非空时导入只增不改，已有行一律不动。
  // 整体换数据的正规路径是「先清空该表，再导入」。详见 integratedSalaryImportMode.ts。
  const salaryAppendOnly = await resolveIntegratedSalaryAppendOnly(database, worksheet.name)
  const importPlan = salaryAppendOnly
    ? rawImportPlan.filter((item) => item.action === 'insert')
    : rawImportPlan
  const salarySkippedRows = rawImportPlan.length - importPlan.length
  const diff = summarizeImportPlan(worksheet, columns, uniqueColumnName, importPlan)
  if (diff.missingKeyRows > 0 && uniqueColumnName) {
    const fieldName = columns.find((column) => column.columnName === uniqueColumnName)?.field.name ?? uniqueColumnName
    throw new Error(`导入已暂停：${worksheet.name} 有 ${diff.missingKeyRows} 行缺少 ${fieldName}，无法按身份证/唯一键判断是否更新。`)
  }
  if (diff.updatedRows > 0 && !options.confirmUpdates) {
    const examples = diff.examples
      .filter((item) => item.action === 'update')
      .slice(0, 5)
      .map((item) => `${item.key}：${item.changes.map((change) => `${change.fieldName} ${formatValueForMessage(change.currentValue)} → ${formatValueForMessage(change.nextValue)}`).join('，')}`)
      .join('\n')
    throw new Error(
      [
        `导入已暂停：${worksheet.name} 有 ${diff.updatedRows} 行存在字段变化，需要人工确认后才能更新。`,
        examples ? `示例：\n${examples}` : '',
        '请在导入预览中确认差异后重新执行导入。'
      ].filter(Boolean).join('\n')
    )
  }

  if (options.backgroundImport) {
    const { assertBackgroundImportLicense } = await import('./backgroundImportLicense')
    await assertBackgroundImportLicense()
  }
  const { lastId: batchId } = await runWithLastId(
    database,
    `INSERT INTO import_batches (source_name, worksheet_id, worksheet_name, status) VALUES (?, ?, ?, 'pending')`,
    [sourceName, worksheet.worksheetId, worksheet.name]
  )

  let insertedRows = 0
  let updatedRows = 0
  const unchangedRows = diff.unchangedRows
  let transactionStarted = false
  let townshipAdjustment:
    | Awaited<ReturnType<typeof normalizeTownshipAllowanceImportedRows>>
    | undefined
  try {
    if (!options.useOuterTransaction) {
      await run(database, 'BEGIN TRANSACTION')
      transactionStarted = true
    }
    const now = new Date().toISOString()
    const rowsToInsert = importPlan.filter((item) => item.action === 'insert').map((item) => item.row)
    // 多行 INSERT 的占位符 = 行数 ×(列数+2)，不能超过 SQLite 变量上限（默认 32766）。
    // 宽表（列很多）时按列数压低批大小，留足余量；普通表仍是每批 200 行。
    const SQLITE_VARIABLE_SAFE_LIMIT = 30000
    const insertColumnSuperset = new Set<string>()
    for (const row of rowsToInsert) {
      for (const key of Object.keys(row)) insertColumnSuperset.add(key)
    }
    const columnsPerRow = insertColumnSuperset.size + 2 // + md_created_at / md_updated_at
    const BATCH_SIZE = Math.max(1, Math.min(200, Math.floor(SQLITE_VARIABLE_SAFE_LIMIT / columnsPerRow)))
    for (let batchStart = 0; batchStart < rowsToInsert.length; batchStart += BATCH_SIZE) {
      const batch = rowsToInsert.slice(batchStart, batchStart + BATCH_SIZE)

      // 收集本批次所有列名的超集
      const allColumnNamesSet = new Set<string>()
      for (const row of batch) {
        for (const key of Object.keys(row)) allColumnNamesSet.add(key)
      }
      const allColumnNames = Array.from(allColumnNamesSet)

      // 构建多行 INSERT 语句
      const columnList = [...allColumnNames.map(quoteIdentifier), '"md_created_at"', '"md_updated_at"'].join(', ')
      const singleRowPlaceholders = `(${[...allColumnNames.map(() => '?'), '?', '?'].join(', ')})`
      const allPlaceholders = batch.map(() => singleRowPlaceholders).join(', ')
      const sql = `INSERT INTO ${tableName} (${columnList}) VALUES ${allPlaceholders}`

      const params: unknown[] = []
      for (const row of batch) {
        for (const colName of allColumnNames) {
          params.push(row[colName] ?? null)
        }
        params.push(now, now)
      }

      const { lastId } = await runWithLastId(database, sql, params)
      // lastId 是最后一行的 id，倒推本批次所有 id
      const firstId = lastId - batch.length + 1
      // 批量插入 import_batch_rows
      if (batch.length > 0) {
        const batchRowPlaceholders = batch.map(() => '(?, ?, ?, ?, ?)').join(', ')
        const batchRowParams: unknown[] = []
        for (let i = 0; i < batch.length; i++) {
          batchRowParams.push(batchId, worksheet.name, firstId + i, 'insert', null)
        }
        await run(
          database,
          `INSERT INTO import_batch_rows (batch_id, worksheet_name, record_id, action, previous_values) VALUES ${batchRowPlaceholders}`,
          batchRowParams
        )
      }
      insertedRows += batch.length
    }

    for (const item of importPlan.filter((row) => row.action === 'update')) {
      if (!item.recordId || !item.changedValues || Object.keys(item.changedValues).length === 0) continue
      const changedColumns = Object.keys(item.changedValues)
      const assignments = changedColumns
        .map((column) => `${quoteIdentifier(column)} = ?`)
        .concat('"md_updated_at" = ?')
        .join(', ')
      const params = [
        ...changedColumns.map((column) => item.changedValues?.[column] ?? null),
        now,
        item.recordId
      ]
      await run(database, `UPDATE ${tableName} SET ${assignments} WHERE "id" = ?`, params)
      await run(
        database,
        `INSERT INTO import_batch_rows (batch_id, worksheet_name, record_id, action, previous_values) VALUES (?, ?, ?, 'update', ?)`,
        [batchId, worksheet.name, item.recordId, JSON.stringify(item.previousValues ?? {})]
      )
      updatedRows += 1
    }

    if (worksheet.name === '\u4e61\u9547\u8865\u8d34') {
      townshipAdjustment = await normalizeTownshipAllowanceImportedRows(batchId)
    }
    if (insertedRows > 0 || updatedRows > 0) {
      await invalidateWorksheetPayrollRuns(database, worksheet)
    }
    if (!options.useOuterTransaction) {
      await run(database, 'COMMIT')
      transactionStarted = false
    }
  } catch (error) {
    if (transactionStarted) {
      await run(database, 'ROLLBACK').catch(() => undefined)
    }
    if (!options.useOuterTransaction) {
      await run(
        database,
        `UPDATE import_batches SET status = 'failed', message = ? WHERE id = ?`,
        [error instanceof Error ? error.message : '导入失败', batchId]
      )
    }
    throw error
  }


  const message = buildImportMessage(
    worksheet.name,
    insertedRows + updatedRows,
    townshipAdjustment,
    retainedImportCleanup,
    [
      ...buildIntegratedComputedMessages(integratedComputedSummary)
    ]
  )
  const finalMessage = [
    message,
    `新增 ${insertedRows} 行，更新 ${updatedRows} 行，未变化跳过 ${unchangedRows} 行`
    ,
    // \u53ea\u589e\u4e0d\u6539\u65f6\u5fc5\u987b\u8bf4\u6e05\u695a"\u8df3\u8fc7\u4e86\u591a\u5c11\u3001\u60f3\u6574\u4f53\u66ff\u6362\u8be5\u600e\u4e48\u505a"\uff0c\u5426\u5219\u7528\u6237\u4f1a\u4ee5\u4e3a\u5bfc\u5165\u6ca1\u751f\u6548\u3002
    salaryAppendOnly
      ? describeAppendOnlyResult({
          worksheetName: worksheet.name,
          inserted: insertedRows,
          skipped: salarySkippedRows
        })
      : ''
  ].filter(Boolean).join('\uff1b')

  await run(
    database,
    `UPDATE import_batches SET status = 'imported', row_count = ?, message = ? WHERE id = ?`,
    [insertedRows + updatedRows, finalMessage, batchId]
  )
  await run(
    database,
    `INSERT INTO import_logs (file_name, worksheet_name, ok, imported_rows, message, batch_id) VALUES (?, ?, 1, ?, ?, ?)`,
    [
      sourceName,
      worksheet.name,
      insertedRows + updatedRows,
      finalMessage,
      batchId
    ]
  )

  if (!options.useOuterTransaction) {
    await refreshAllPersonnelStatuses(database)
  }

  return {
    id: batchId,
    sourceName,
    worksheetName: worksheet.name,
    worksheetId: worksheet.worksheetId,
    status: 'imported',
    rowCount: insertedRows + updatedRows,
    insertedRows,
    updatedRows,
    unchangedRows,
    message: finalMessage,
    createdAt: new Date().toISOString()
  }
}

function cleanText(value: unknown): string {
  return value === null || value === undefined ? '' : String(value).trim()
}

type TownshipUnitNameLookup = {
  byIdCard: Map<string, string>
  byName: Map<string, { unitName: string; ambiguous: boolean }>
}

async function applyTownshipUnitFullNames(
  database: Awaited<ReturnType<typeof getDatabase>>,
  worksheet: ReturnType<typeof readWorksheetMetadata>[number],
  columns: Array<{ field: WorksheetMeta['fields'][number]; columnName: string }>,
  rows: Array<Record<string, WorksheetRecordValue>>
): Promise<void> {
  if (worksheet.name !== '乡镇补贴' || rows.length === 0) return

  const unitColumn = columns.find((column) => column.field.name === '单位')?.columnName
  const idColumn = columns.find((column) => column.field.name === '身份证号')?.columnName
  const nameColumn = columns.find((column) => column.field.name === '姓名')?.columnName
  if (!unitColumn || (!idColumn && !nameColumn)) return

  const lookup = await loadTownshipUnitNameLookup(database)
  for (const row of rows) {
    const idCard = idColumn ? normalizeUniqueValue(row[idColumn]) : ''
    const name = nameColumn ? normalizePersonName(row[nameColumn]) : ''
    const unitName =
      (idCard ? lookup.byIdCard.get(idCard) : undefined) ??
      (name ? uniqueNameUnit(lookup.byName.get(name)) : undefined)
    if (unitName) row[unitColumn] = unitName
  }
}

async function applyTownshipIdCardsToRows(
  database: Awaited<ReturnType<typeof getDatabase>>,
  worksheet: ReturnType<typeof readWorksheetMetadata>[number],
  columns: Array<{ field: WorksheetMeta['fields'][number]; columnName: string }>,
  rows: Array<Record<string, WorksheetRecordValue>>
): Promise<void> {
  if (worksheet.name !== '乡镇补贴' || rows.length === 0) return

  const idColumn = findColumnByFieldName(columns, ['身份证号', '身份证号码', '证件号码', '证件号码*'])
  const nameColumn = findColumnByFieldName(columns, ['姓名', '姓名*'])
  if (!idColumn || !nameColumn) return

  const idCardsByName = await loadTownshipIdCardsByName(database)
  for (const row of rows) {
    if (normalizeUniqueValue(row[idColumn])) continue
    const name = normalizePersonName(row[nameColumn])
    if (!name) continue

    const matched = Array.from(idCardsByName.get(name) ?? [])
    if (matched.length === 1) row[idColumn] = matched[0]
  }
}

async function loadTownshipIdCardsByName(
  database: Awaited<ReturnType<typeof getDatabase>>
): Promise<Map<string, Set<string>>> {
  const worksheets = readWorksheetMetadata()
  const sources = [
    {
      worksheetName: '在职工资',
      idFields: ['证件号码'],
      nameFields: ['姓名', '姓名*']
    },
    {
      worksheetName: '退休工资',
      idFields: ['证件号码'],
      nameFields: ['姓名', '姓名*']
    }
  ]
  const result = new Map<string, Set<string>>()

  for (const source of sources) {
    const sourceWorksheet = worksheets.find((item) => item.name === source.worksheetName)
    if (!sourceWorksheet) continue
    const sourceColumns = getWorksheetLocalColumns(sourceWorksheet)
    const idColumn = findColumnByFieldName(sourceColumns, source.idFields)
    const nameColumn = findColumnByFieldName(sourceColumns, source.nameFields)
    if (!idColumn || !nameColumn) continue

    const sourceRows = await all<{ name_value: unknown; id_value: unknown }>(
      database,
      `SELECT ${quoteIdentifier(nameColumn)} AS name_value,
              ${quoteIdentifier(idColumn)} AS id_value
       FROM ${quoteIdentifier(sourceWorksheet.name)}`
    )
    for (const sourceRow of sourceRows) {
      const name = normalizePersonName(sourceRow.name_value)
      const idCard = normalizeUniqueValue(sourceRow.id_value as WorksheetRecordValue | undefined)
      if (!name || !idCard) continue
      const bucket = result.get(name) ?? new Set<string>()
      bucket.add(idCard)
      result.set(name, bucket)
    }
  }

  return result
}

async function loadTownshipUnitNameLookup(
  database: Awaited<ReturnType<typeof getDatabase>>
): Promise<TownshipUnitNameLookup> {
  const worksheets = readWorksheetMetadata()
  const sources = [
    {
      worksheetName: '在职工资',
      idFields: ['证件号码'],
      unitFields: ['单位名称', '单位名称*', '单位全称', '单位'],
      nameFields: ['姓名', '姓名*']
    },
    {
      worksheetName: '退休工资',
      idFields: ['证件号码'],
      unitFields: ['单位名称', '单位名称*', '单位全称', '单位'],
      nameFields: ['姓名', '姓名*']
    }
  ]
  const byIdCard = new Map<string, string>()
  const byName = new Map<string, { unitName: string; ambiguous: boolean }>()

  for (const source of sources) {
    const sourceWorksheet = worksheets.find((item) => item.name === source.worksheetName)
    if (!sourceWorksheet) continue
    const sourceColumns = getWorksheetLocalColumns(sourceWorksheet)
    const idColumn = findColumnByFieldName(sourceColumns, source.idFields)
    const unitColumn = findColumnByFieldName(sourceColumns, source.unitFields)
    const nameColumn = findColumnByFieldName(sourceColumns, source.nameFields)
    if (!idColumn || !unitColumn) continue

    const nameExpr = nameColumn ? quoteIdentifier(nameColumn) : `''`
    const sourceRows = await all<{ id_value: unknown; name_value: unknown; unit_value: unknown }>(
      database,
      `SELECT ${quoteIdentifier(idColumn)} AS id_value,
              ${nameExpr} AS name_value,
              ${quoteIdentifier(unitColumn)} AS unit_value
       FROM ${quoteIdentifier(sourceWorksheet.name)}`
    )
    for (const sourceRow of sourceRows) {
      const unitName = cleanText(sourceRow.unit_value)
      if (!unitName) continue
      const idCard = normalizeUniqueValue(sourceRow.id_value as WorksheetRecordValue | undefined)
      if (idCard && !byIdCard.has(idCard)) byIdCard.set(idCard, unitName)

      const name = normalizePersonName(sourceRow.name_value)
      if (!name) continue
      const existing = byName.get(name)
      if (!existing) {
        byName.set(name, { unitName, ambiguous: false })
      } else if (existing.unitName !== unitName) {
        existing.ambiguous = true
      }
    }
  }

  return { byIdCard, byName }
}

function findColumnByFieldName(
  columns: Array<{ field: WorksheetMeta['fields'][number]; columnName: string }>,
  fieldNames: string[]
): string | undefined {
  return fieldNames.map((fieldName) => columns.find((column) => column.field.name === fieldName)?.columnName)
    .find((columnName): columnName is string => Boolean(columnName))
}

function uniqueNameUnit(entry: { unitName: string; ambiguous: boolean } | undefined): string | undefined {
  return entry && !entry.ambiguous ? entry.unitName : undefined
}

function normalizePersonName(value: unknown): string {
  return cleanText(value).replace(/\s+/g, '')
}

async function applyPersonnelStatusToRows(
  database: Awaited<ReturnType<typeof getDatabase>>,
  worksheet: ReturnType<typeof readWorksheetMetadata>[number],
  rows: Array<Record<string, WorksheetRecordValue>>
): Promise<void> {
  if (!isPersonnelStatusTargetWorksheet(worksheet) || rows.length === 0) return

  const identityColumn = getIdentityColumnName(worksheet)
  const statusColumn = getPersonnelStatusColumnName(worksheet)
  if (!identityColumn || !statusColumn) return

  const { activeIds, retiredIds, otherIds } = await loadPersonnelStatusIdentitySets(database)
  for (const row of rows) {
    row[statusColumn] = resolvePersonnelStatus(row[identityColumn], activeIds, retiredIds, otherIds)
  }
}

type RetainedImportCleanup = {
  retainedFieldCount: number
  clearedFieldCount: number
  label?: string
}

function sanitizeRetainedImportRows(
  worksheet: ReturnType<typeof readWorksheetMetadata>[number],
  columns: Array<{ field: WorksheetMeta['fields'][number]; columnName: string }>,
  rows: Array<Record<string, WorksheetRecordValue>>
): RetainedImportCleanup | undefined {
  const retainedFields = retainedImportFieldNames.get(worksheet.name)
  if (!retainedFields) return undefined

  const retainedColumns = new Set(
    columns
      .filter((column) => retainedFields.has(column.field.name))
      .map((column) => column.columnName)
  )

  for (const row of rows) {
    for (const columnName of Object.keys(row)) {
      if (!retainedColumns.has(columnName)) delete row[columnName]
    }
  }

  return {
    retainedFieldCount: retainedColumns.size,
    clearedFieldCount: Math.max(0, columns.length - retainedColumns.size)
  }
}

async function loadWorksheetIdentitySet(
  database: Awaited<ReturnType<typeof getDatabase>>,
  worksheets: ReturnType<typeof readWorksheetMetadata>,
  worksheetName: string
): Promise<Set<string>> {
  const worksheet = worksheets.find((item) => item.name === worksheetName)
  if (!worksheet) return new Set()
  const idColumn = findIdentityColumnFromColumns(getWorksheetLocalColumns(worksheet))
  if (!idColumn) return new Set()
  const rows = await all<{ id_card: unknown }>(
    database,
    `SELECT ${quoteIdentifier(idColumn)} AS id_card FROM ${quoteIdentifier(worksheet.name)}`
  )
  return new Set(
    rows
      .map((row) => normalizeUniqueValue(row.id_card as WorksheetRecordValue | undefined))
      .filter(Boolean)
  )
}

function findIdentityColumnFromColumns(
  columns: Array<{ field: WorksheetMeta['fields'][number]; columnName: string }>
): string | undefined {
  return columns.find((column) => identityFieldNames.has(column.field.name))?.columnName
}

function countMissing(left: Set<string>, right: Set<string>): number {
  return countWhere(left, (value) => !right.has(value))
}

function countWhere(values: Set<string>, predicate: (value: string) => boolean): number {
  let count = 0
  for (const value of values) {
    if (predicate(value)) count += 1
  }
  return count
}

function buildImportMessage(
  worksheetName: string,
  importedRows: number,
  townshipAdjustment?: { adjustedRows: number; refreshedRows: number },
  retainedImportCleanup?: RetainedImportCleanup,
  budgetAlignmentMessages: string[] = []
): string {
  const base = `\u5bfc\u5165 ${importedRows} \u884c\u5230 ${worksheetName}`
  const parts = [base]

  if (retainedImportCleanup) {
    const label = retainedImportCleanup.label ?? '仅保留指定字段'
    parts.push(
      `${label} ${retainedImportCleanup.retainedFieldCount} 个字段，清空 ${retainedImportCleanup.clearedFieldCount} 个字段`
    )
  }


  if (townshipAdjustment) {
    if (townshipAdjustment.adjustedRows > 0) {
      parts.push(
        `\u6309\u6267\u884c\u65f6\u95f4\u81ea\u52a8\u8865\u7b97 ${townshipAdjustment.adjustedRows} \u884c\uff0c\u5237\u65b0\u65b0\u6807\u51c6 ${townshipAdjustment.refreshedRows} \u884c`
      )
    } else {
      parts.push(
        `\u6267\u884c\u65f6\u95f4\u4e3a\u5f53\u5e74\u6216\u65e0\u9700\u52a0\u5e74\uff0c\u5237\u65b0\u65b0\u6807\u51c6 ${townshipAdjustment.refreshedRows} \u884c`
      )
    }
  }

  parts.push(...budgetAlignmentMessages)
  return parts.join('\uff1b')
}

function buildIntegratedComputedMessages(summary: {
  recalculatedRows: number
  mismatchRows: number
  mismatchExamples: string[]
}): string[] {
  if (summary.recalculatedRows === 0) return []
  const messages = [`按工资明细重算合计字段 ${summary.recalculatedRows} 行`]
  if (summary.mismatchRows > 0) {
    const examples = summary.mismatchExamples.length
      ? `，示例：${summary.mismatchExamples.join('；')}`
      : ''
    messages.push(`源文件合计与系统重算值不一致 ${summary.mismatchRows} 行${examples}`)
  }
  return messages
}

function mapRow(
  row: Record<string, unknown>,
  headerMap: Map<string, string>
): Record<string, WorksheetRecordValue> {
  const result: Record<string, WorksheetRecordValue> = {}
  for (const [source, value] of Object.entries(row)) {
    const columnName = headerMap.get(normalizeHeader(source))
    if (!columnName) continue
    result[columnName] = coerceValue(value)
  }
  return result
}

/**
 * 三张工资表非空时导入只增不改。返回 true 表示本次要过滤掉所有 update。
 *
 * 计数失败时**按 append-only 处理**（保守方向）：宁可少改，不可误盖。
 */
async function resolveIntegratedSalaryAppendOnly(
  database: Awaited<ReturnType<typeof getDatabase>>,
  worksheetName: string
): Promise<boolean> {
  if (!isIntegratedSalaryWorksheet(worksheetName)) return false
  let existing = 1
  try {
    const rows = await all<{ total: number }>(
      database,
      `SELECT COUNT(*) AS total FROM ${quoteIdentifier(worksheetName)}`
    )
    existing = Number(rows[0]?.total ?? 0)
  } catch {
    existing = 1
  }
  return decideIntegratedSalaryImportMode(worksheetName, existing) === 'append-only'
}

function findUniqueColumnName(
  worksheetName: string,
  columns: Array<{ field: WorksheetMeta['fields'][number]; columnName: string }>
): string | undefined {
  const configuredFieldName = worksheetUniqueFieldNames.get(worksheetName)
  if (configuredFieldName) {
    return columns.find((column) => column.field.name === configuredFieldName)?.columnName
  }
  return columns.find((column) => identityFieldNames.has(column.field.name))?.columnName
}

function dedupeRowsByUniqueKey(
  rows: Array<Record<string, unknown>>,
  headerMap: Map<string, string>,
  uniqueColumnName?: string,
  partitionColumnNames: string[] = []
): Array<Record<string, WorksheetRecordValue>> {
  const sanitizedRows = rows
    .map((row) => mapRow(row, headerMap))
    .filter((row) => Object.keys(row).length > 0)

  return dedupeMappedRowsByUniqueKey(sanitizedRows, uniqueColumnName, partitionColumnNames)
}

function dedupeMappedRowsByUniqueKey(
  sanitizedRows: Array<Record<string, WorksheetRecordValue>>,
  uniqueColumnName?: string,
  partitionColumnNames: string[] = []
): Array<Record<string, WorksheetRecordValue>> {
  if (!uniqueColumnName) return sanitizedRows

  const keyedRows = new Map<string, Record<string, WorksheetRecordValue>>()
  const rowsWithoutUniqueKey: Array<Record<string, WorksheetRecordValue>> = []
  for (const row of sanitizedRows) {
    const uniqueKey = normalizeUniqueValue(row[uniqueColumnName])
    if (!uniqueKey) {
      rowsWithoutUniqueKey.push(row)
      continue
    }
    const partitionKey = partitionColumnNames
      .map((column) => normalizeUniqueValue(row[column]))
      .join('|')
    keyedRows.set(`${uniqueKey}||${partitionKey}`, row)
  }

  return [...rowsWithoutUniqueKey, ...keyedRows.values()]
}

async function buildImportDiff(
  database: Awaited<ReturnType<typeof getDatabase>>,
  worksheet: ReturnType<typeof readWorksheetMetadata>[number],
  columns: Array<{ field: WorksheetMeta['fields'][number]; columnName: string }>,
  rows: Array<Record<string, WorksheetRecordValue>>,
  uniqueColumnName?: string,
  partitionColumnNames: string[] = []
): Promise<ImportPreviewDiff> {
  const plan = await buildImportPlan(database, worksheet, columns, rows, uniqueColumnName, partitionColumnNames)
  return summarizeImportPlan(worksheet, columns, uniqueColumnName, plan)
}

async function buildImportPlan(
  database: Awaited<ReturnType<typeof getDatabase>>,
  worksheet: ReturnType<typeof readWorksheetMetadata>[number],
  columns: Array<{ field: WorksheetMeta['fields'][number]; columnName: string }>,
  rows: Array<Record<string, WorksheetRecordValue>>,
  uniqueColumnName?: string,
  partitionColumnNames: string[] = []
): Promise<ImportRowPlan[]> {
  if (!uniqueColumnName) {
    return rows.map((row) => ({ row, action: 'insert', changes: [] }))
  }

  const tableName = quoteIdentifier(worksheet.name)
  const plan: ImportRowPlan[] = []
  for (const row of rows) {
    const uniqueKey = normalizeUniqueValue(row[uniqueColumnName])
    const partitionKey = buildPartitionKey(row, partitionColumnNames)
    if (!uniqueKey) {
      plan.push({ row, action: 'insert', changes: [], partitionKey })
      continue
    }

    const existing = await findExistingImportRow(database, tableName, uniqueColumnName, uniqueKey, row, partitionColumnNames)
    if (!existing) {
      plan.push({ row, uniqueKey, partitionKey, action: 'insert', changes: [] })
      continue
    }

    const changes: ImportPreviewChange[] = []
    const changedValues: Record<string, WorksheetRecordValue> = {}
    const previousValues: Record<string, WorksheetRecordValue> = {}
    for (const columnName of Object.keys(row)) {
      const currentValue = coerceValue(existing[columnName])
      const nextValue = coerceValue(row[columnName])
      if (sameImportValue(currentValue, nextValue)) continue
      const fieldName = columns.find((column) => column.columnName === columnName)?.field.name ?? columnName
      changes.push({ fieldName, columnName, currentValue, nextValue })
      changedValues[columnName] = nextValue
      previousValues[columnName] = currentValue
    }

    if (changes.length === 0) {
      plan.push({ row, uniqueKey, partitionKey, action: 'unchanged', recordId: Number(existing.id), changes: [] })
    } else {
      plan.push({
        row,
        uniqueKey,
        partitionKey,
        action: 'update',
        recordId: Number(existing.id),
        previousValues,
        changedValues,
        changes
      })
    }
  }
  return plan
}

async function findExistingImportRow(
  database: Awaited<ReturnType<typeof getDatabase>>,
  tableName: string,
  uniqueColumnName: string,
  uniqueKey: string,
  row: Record<string, WorksheetRecordValue>,
  partitionColumnNames: string[]
): Promise<Record<string, unknown> | undefined> {
  const normalizedUniqueExpr = `UPPER(REPLACE(REPLACE(TRIM(CAST(${quoteIdentifier(uniqueColumnName)} AS TEXT)), ' ', ''), ',', ''))`
  const partitionPredicates = partitionColumnNames
    .map((column) => `COALESCE(CAST(${quoteIdentifier(column)} AS TEXT), '') = COALESCE(CAST(? AS TEXT), '')`)
    .join(' AND ')
  const whereClause = partitionPredicates
    ? `${normalizedUniqueExpr} = ? AND ${partitionPredicates}`
    : `${normalizedUniqueExpr} = ?`
  const params: unknown[] = [uniqueKey, ...partitionColumnNames.map((column) => row[column] ?? null)]
  return get<Record<string, unknown>>(
    database,
    `SELECT * FROM ${tableName} WHERE ${whereClause} ORDER BY "id" DESC LIMIT 1`,
    params
  )
}

function summarizeImportPlan(
  _worksheet: ReturnType<typeof readWorksheetMetadata>[number],
  columns: Array<{ field: WorksheetMeta['fields'][number]; columnName: string }>,
  uniqueColumnName: string | undefined,
  plan: ImportRowPlan[]
): ImportPreviewDiff {
  const uniqueFieldName = uniqueColumnName
    ? columns.find((column) => column.columnName === uniqueColumnName)?.field.name ?? uniqueColumnName
    : undefined
  const insertedRows = plan.filter((item) => item.action === 'insert' && Boolean(item.uniqueKey || !uniqueColumnName)).length
  const missingKeyRows = uniqueColumnName
    ? plan.filter((item) => item.action === 'insert' && !item.uniqueKey).length
    : 0
  const updatedRows = plan.filter((item) => item.action === 'update').length
  const unchangedRows = plan.filter((item) => item.action === 'unchanged').length
  const changedCells = plan.reduce((total, item) => total + item.changes.length, 0)
  const examples = plan
    .filter((item) => item.action === 'insert' || item.action === 'update')
    .slice(0, 10)
    .map((item) => ({
      key: item.uniqueKey || '缺少唯一键',
      action: item.action as 'insert' | 'update',
      changes: item.changes.slice(0, 8)
    }))
  return {
    uniqueFieldName,
    insertedRows,
    updatedRows,
    unchangedRows,
    missingKeyRows,
    changedCells,
    requiresConfirmation: updatedRows > 0,
    examples
  }
}

function buildPartitionKey(
  row: Record<string, WorksheetRecordValue>,
  partitionColumnNames: string[]
): string | undefined {
  if (partitionColumnNames.length === 0) return undefined
  return partitionColumnNames.map((column) => normalizeUniqueValue(row[column])).join('|')
}

function sameImportValue(left: WorksheetRecordValue, right: WorksheetRecordValue): boolean {
  if (left === null || left === '') return right === null || right === ''
  if (right === null || right === '') return false
  const leftNumber = typeof left === 'number' ? left : Number(String(left).replace(/,/g, ''))
  const rightNumber = typeof right === 'number' ? right : Number(String(right).replace(/,/g, ''))
  if (Number.isFinite(leftNumber) && Number.isFinite(rightNumber)) {
    return Math.abs(leftNumber - rightNumber) < 0.000001
  }
  return String(left).trim() === String(right).trim()
}

function formatValueForMessage(value: WorksheetRecordValue): string {
  if (value === null || value === '') return '空'
  return String(value)
}

function findPartitionColumnNames(
  worksheetName: string,
  columns: Array<{ field: WorksheetMeta['fields'][number]; columnName: string }>
): string[] {
  const fieldNames = worksheetPartitionFieldNames.get(worksheetName)
  if (!fieldNames || fieldNames.length === 0) return []
  const result: string[] = []
  for (const fieldName of fieldNames) {
    const column = columns.find((item) => item.field.name === fieldName)
    if (column) result.push(column.columnName)
  }
  return result
}

function normalizeUniqueValue(value: WorksheetRecordValue | undefined): string {
  if (value === undefined || value === null) return ''
  return String(value).trim().replace(/[,\s]+/g, '').toUpperCase()
}

function coerceValue(value: unknown): WorksheetRecordValue {
  if (value === undefined || value === null || value === '') return null
  if (typeof value === 'number') return value
  return String(value)
}

function normalizeHeader(value: string): string {
  return value.trim().replace(/\s+/g, '').toLowerCase()
}
