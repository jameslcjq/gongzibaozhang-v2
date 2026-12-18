import { dialog } from 'electron'
import { basename } from 'node:path'
import { getWorksheetLocalColumns } from '../db/schema'
import type {
  HistorySalaryFieldConfig,
  HistorySalaryPeriod,
  HistorySalarySyncResult
} from '../../shared/historySalary'
import type { HistorySalarySnapshotRecord } from './historySalarySnapshot'
import { readWorkbookRows } from './excelWorkbookRows'
import { inferWorksheet } from './worksheetInference'
import { getWorksheetByName } from './worksheetTable'
import {
  assertHistoryPeriodsWritable,
  findUnsealedHistoryRecordsForReplacement,
  historyUnitKey,
  listHistorySalaryPeriods,
  savePeriod
} from './historySalary'
import { readUnitSettings } from './unitSettings'

const supportedWorksheetNames = new Set(['在职工资', '退休工资', '其他工资'])
const yearFieldNames = ['业务年度', '年度']
const monthFieldNames = ['月份']
const nameFieldNames = ['姓名', '姓名*']
const idCardFieldNames = ['证件号码', '证件号码*', '身份证号', '身份证号码']
const categoryFieldNames = ['工资类别名称', '工资类别']
const remark1FieldNames = ['备注一']
const unitCodeFieldNames = ['单位编码', '单位代码', '单位编码*', '单位代码*']
const unitNameFieldNames = ['单位名称', '单位名称*']
const batchCodeFieldNames = ['工资批次编码']
const batchNameFieldNames = ['工资批次名称']
const actualPayFieldNames = ['实发合计', '实发工资合计', '实发工资', '实发金额']
const nonAmountHeaderPattern = /年度|月份|期间|编码|代码|编号|序号|证件|身份|账号|卡号|电话|手机|日期|时间|银行|备注|姓名|单位|类别|批次|部门|岗位级别|薪级档次/

function text(value: unknown): string {
  return String(value ?? '').trim()
}

function pick(record: Record<string, unknown>, candidates: string[]): unknown {
  for (const candidate of candidates) {
    if (record[candidate] !== undefined && record[candidate] !== null) return record[candidate]
  }
  return undefined
}

function normalizeUnitName(value: unknown): string {
  return text(value).replace(/\s+/g, '')
}

function normalizeUnitCode(value: unknown): string {
  const raw = text(value).replace(/[,\s]+/g, '')
  if (!raw) return ''
  if (/^\d+(\.0+)?$/.test(raw)) {
    const digits = raw.replace(/\.0+$/, '')
    return digits.length < 6 ? digits.padStart(6, '0') : digits
  }
  return raw.toUpperCase()
}

function rowPeriod(row: Record<string, unknown>): HistorySalaryPeriod | undefined {
  const year = Number(text(pick(row, yearFieldNames)))
  const month = Number(text(pick(row, monthFieldNames)))
  if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) return undefined
  return { year, month }
}

function isCompletelyBlankRow(row: Record<string, unknown>): boolean {
  return Object.values(row).every((value) => text(value) === '')
}

function parseAmount(value: unknown): number | null {
  const raw = text(value).replace(/,/g, '')
  if (!raw || !/^-?\d+(\.\d+)?$/.test(raw)) return null
  const parsed = Number(raw)
  return Number.isFinite(parsed) ? parsed : null
}

function findNonZeroAmountSummary(row: Record<string, unknown>): string[] {
  const found: string[] = []
  for (const [key, rawValue] of Object.entries(row)) {
    if (nonAmountHeaderPattern.test(key)) continue
    const amount = parseAmount(rawValue)
    if (amount !== null && Math.abs(amount) > 0) {
      found.push(`${key}=${amount}`)
    }
  }
  return found
}

function sumActualPayCents(records: Array<{ values: Record<string, unknown> }>): number {
  let cents = 0
  for (const record of records) {
    const raw = pick(record.values, actualPayFieldNames)
    const amount = parseAmount(raw)
    if (amount !== null) cents += Math.round(amount * 100)
  }
  return cents
}

function formatCents(cents: number): string {
  return (cents / 100).toFixed(2)
}

function buildConfigForWorksheet(
  worksheetName: string,
  fallbackColumns: ReturnType<typeof getWorksheetLocalColumns>
): HistorySalaryFieldConfig {
  let columns = fallbackColumns
  try {
    columns = getWorksheetLocalColumns(getWorksheetByName(worksheetName))
  } catch {
    columns = fallbackColumns
  }
  return {
    salaryTypeId: `file-${worksheetName}`,
    salaryCategory: worksheetName,
    columns: columns
      .filter((column) => column.columnName !== 'id')
      .map((column, index) => ({
        code: column.columnName,
        name: column.field.name,
        order: index,
        raw: {}
      }))
  }
}

function shouldRouteRetiredRowToOther(row: Record<string, unknown>): boolean {
  if (text(pick(row, remark1FieldNames))) return true
  const category = text(pick(row, categoryFieldNames))
  return /其他|遗属|遗补/.test(category)
}

async function confirmDialog(title: string, message: string, detail: string, confirmLabel: string): Promise<boolean> {
  const result = await dialog.showMessageBox({
    type: 'warning',
    title,
    message,
    detail,
    buttons: [confirmLabel, '取消'],
    defaultId: 1,
    cancelId: 1
  })
  return result.response === 0
}

async function readExistingUnsealedCategoryStats(
  unitKey: string,
  period: HistorySalaryPeriod,
  incomingRecords: HistorySalarySnapshotRecord[],
  incomingConfigs: HistorySalaryFieldConfig[],
  salaryTypeIds: string[]
): Promise<{ rowCount: number; actualPayCents: number } | null> {
  try {
    const matched = await findUnsealedHistoryRecordsForReplacement(
      unitKey,
      period,
      incomingRecords,
      incomingConfigs,
      salaryTypeIds
    )
    if (matched.length === 0) return null
    return { rowCount: matched.length, actualPayCents: sumActualPayCents(matched) }
  } catch {
    return null
  }
}

export type ImportHistorySalaryFilesOptions = {
  filePaths?: string[]
  confirmMissingUnit?: boolean
  confirmOverwriteExisting?: boolean
}

export async function importHistorySalaryFiles(
  rawOptions?: ImportHistorySalaryFilesOptions
): Promise<HistorySalarySyncResult> {
  const options =
    rawOptions &&
    typeof rawOptions === 'object' &&
    ('filePaths' in rawOptions || 'confirmMissingUnit' in rawOptions || 'confirmOverwriteExisting' in rawOptions)
      ? rawOptions
      : undefined
  let filePaths = options?.filePaths
  if (!filePaths) {
    const selected = await dialog.showOpenDialog({
      title: '选择一体化导出的历史工资文件',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Excel 文件', extensions: ['xlsx', 'xls', 'xlsm'] }]
    })
    if (selected.canceled || selected.filePaths.length === 0) {
      throw new Error('未选择历史工资文件')
    }
    filePaths = selected.filePaths
  } else if (filePaths.length === 0) {
    throw new Error('未选择历史工资文件')
  }

  const unit = await readUnitSettings()
  const expectedUnitName = normalizeUnitName(unit.unitFullName)
  const expectedUnitCode = normalizeUnitCode(unit.unitImportCode)
  const unitKey = historyUnitKey(unit.unitImportCode, unit.unitFullName)
  const existing = await listHistorySalaryPeriods()
  const grouped = new Map<
    string,
    { period: HistorySalaryPeriod; records: HistorySalarySnapshotRecord[]; configs: HistorySalaryFieldConfig[] }
  >()
  const warnings: string[] = []
  const unitErrors: string[] = []
  const missingUnitFiles: string[] = []
  const missingIdentityErrors: string[] = []
  let invalidRows = 0

  for (const filePath of filePaths) {
    const fileLabel = basename(filePath)
    const inferred = (await inferWorksheet(filePath))
    if (!inferred.worksheet || !supportedWorksheetNames.has(inferred.worksheet.name)) {
      warnings.push(`${filePath}：未识别为在职工资、退休工资或其他工资，已跳过`)
      continue
    }
    const worksheet = getWorksheetByName(inferred.worksheet.name)
    const columns = getWorksheetLocalColumns(worksheet)
    const rows = await readWorkbookRows(filePath, worksheet, { allowUnknownHeaders: true })
    const primaryConfig = buildConfigForWorksheet(worksheet.name, columns)
    const otherConfig = worksheet.name === '退休工资'
      ? buildConfigForWorksheet('其他工资', columns)
      : null

    let sawUnitInfo = false
    let nonBlankRowCount = 0
    const seenUnitMismatches = new Set<string>()

    for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
      const row = rows[rowIndex]
      if (isCompletelyBlankRow(row)) continue
      nonBlankRowCount += 1

      const rawUnitName = text(pick(row, unitNameFieldNames))
      const rawUnitCode = text(pick(row, unitCodeFieldNames))
      if (rawUnitName || rawUnitCode) {
        sawUnitInfo = true
        if (rawUnitName) {
          const normalized = normalizeUnitName(rawUnitName)
          if (!expectedUnitName) {
            seenUnitMismatches.add(`${fileLabel}：系统设置中未填写单位全称，无法核对文件中的单位“${rawUnitName}”`)
          } else if (normalized !== expectedUnitName) {
            seenUnitMismatches.add(`${fileLabel}：单位名称为“${rawUnitName}”，与系统设置“${unit.unitFullName}”不一致`)
          }
        }
        if (rawUnitCode) {
          const normalized = normalizeUnitCode(rawUnitCode)
          if (!expectedUnitCode) {
            seenUnitMismatches.add(`${fileLabel}：系统设置中未填写单位预算编码，无法核对文件中的编码“${rawUnitCode}”`)
          } else if (normalized !== expectedUnitCode) {
            seenUnitMismatches.add(`${fileLabel}：单位编码为“${rawUnitCode}”，与系统设置“${unit.unitImportCode}”不一致`)
          }
        }
      }

      const name = text(pick(row, nameFieldNames))
      const idCard = text(pick(row, idCardFieldNames)).replace(/\s+/g, '').toUpperCase()
      const nonZeroAmounts = findNonZeroAmountSummary(row)
      if (!name || !idCard) {
        if (nonZeroAmounts.length > 0) {
          const missingParts = [!name ? '姓名' : '', !idCard ? '证件号码' : ''].filter(Boolean).join('、')
          missingIdentityErrors.push(
            `${fileLabel} 第 ${rowIndex + 2} 行：缺少${missingParts}，但存在工资金额（${nonZeroAmounts.slice(0, 4).join('，')}）`
          )
        } else {
          invalidRows += 1
        }
        continue
      }

      const period = rowPeriod(row)
      if (!period) {
        if (nonZeroAmounts.length > 0) {
          missingIdentityErrors.push(
            `${fileLabel} 第 ${rowIndex + 2} 行（${name}）：缺少有效的业务年度或月份，但存在工资金额（${nonZeroAmounts.slice(0, 4).join('，')}）`
          )
        } else {
          invalidRows += 1
        }
        continue
      }

      const targetConfig = worksheet.name === '退休工资' && otherConfig && shouldRouteRetiredRowToOther(row)
        ? otherConfig
        : primaryConfig
      const key = `${period.year}-${period.month}`
      const target = grouped.get(key) ?? { period, records: [], configs: [] }
      if (!target.configs.some((item) => item.salaryTypeId === targetConfig.salaryTypeId)) {
        target.configs.push(targetConfig)
      }
      const values: Record<string, unknown> = {}
      const rawValues: Record<string, unknown> = {}
      for (const column of columns) {
        if (column.columnName === 'id') continue
        const value = row[column.columnName] ?? row[column.field.name] ?? ''
        values[column.field.name] = value
        rawValues[column.columnName] = value
      }
      target.records.push({
        year: period.year,
        month: period.month,
        salaryTypeId: targetConfig.salaryTypeId,
        salaryCategory: text(pick(row, categoryFieldNames)) || targetConfig.salaryCategory,
        batchId: text(pick(row, batchCodeFieldNames)),
        batchName: text(pick(row, batchNameFieldNames)),
        unitCode: rawUnitCode || unit.unitImportCode,
        unitName: rawUnitName || unit.unitFullName,
        name,
        idCard,
        values,
        rawValues
      })
      grouped.set(key, target)
    }

    if (seenUnitMismatches.size > 0) {
      unitErrors.push(...Array.from(seenUnitMismatches))
    } else if (nonBlankRowCount > 0 && !sawUnitInfo) {
      missingUnitFiles.push(fileLabel)
    }
  }

  if (unitErrors.length > 0) {
    throw new Error(
      [
        '历史工资导入已阻止：文件单位信息与系统设置不一致（疑似外校文件），禁止导入。',
        ...unitErrors.slice(0, 6).map((item) => `- ${item}`),
        unitErrors.length > 6 ? `等共 ${unitErrors.length} 处单位不一致` : ''
      ].filter(Boolean).join('\n')
    )
  }

  if (missingIdentityErrors.length > 0) {
    throw new Error(
      [
        '历史工资导入已阻止：存在缺少姓名、证件号码或月份但包含工资金额的异常记录，请先核实补正原文件，不能带病入库。',
        ...missingIdentityErrors.slice(0, 10).map((item) => `- ${item}`),
        missingIdentityErrors.length > 10 ? `等共 ${missingIdentityErrors.length} 行异常记录` : ''
      ].filter(Boolean).join('\n')
    )
  }

  const targets = Array.from(grouped.values()).filter((target) => target.records.length > 0)
  if (targets.length === 0) {
    throw new Error(warnings[0] || '所选文件中没有可导入的历史工资明细')
  }

  await assertHistoryPeriodsWritable(
    unitKey,
    targets.map((target) => target.period),
    'integrated'
  )

  if (missingUnitFiles.length > 0) {
    const confirmed = options?.confirmMissingUnit !== undefined
      ? options.confirmMissingUnit
      : await confirmDialog(
          '确认历史工资文件所属单位',
          '以下旧历史工资文件缺少单位名称和单位编码，请人工确认是否属于本校后再导入：',
          [
            `文件：${missingUnitFiles.join('、')}`,
            `当前系统设置单位：${unit.unitFullName || '未填写'}（编码：${unit.unitImportCode || '未填写'}）`
          ].join('\n'),
          '确认属于本校并继续'
        )
    if (!confirmed) {
      throw new Error('已取消导入：未确认缺失单位信息的历史工资文件归属')
    }
  }

  const existingPeriodKeys = new Set(existing.map((item) => `${item.year}-${item.month}`))
  const overwriteLines: string[] = []
  for (const target of targets) {
    const key = `${target.period.year}-${target.period.month}`
    if (!existingPeriodKeys.has(key)) continue
    const replaceIds = target.configs.map((config) => config.salaryTypeId)
    const oldStats = await readExistingUnsealedCategoryStats(
      unitKey,
      target.period,
      target.records,
      target.configs,
      replaceIds
    )
    if (!oldStats) continue
    const newActualPayCents = sumActualPayCents(target.records)
    const categoryText = target.configs.map((config) => config.salaryCategory).join('、')
    overwriteLines.push(
      `${target.period.year}年${target.period.month}月（${categoryText}）：原 ${oldStats.rowCount} 条 / 实发 ${formatCents(oldStats.actualPayCents)} 元 → 新 ${target.records.length} 条 / 实发 ${formatCents(newActualPayCents)} 元`
    )
  }
  if (overwriteLines.length > 0) {
    const confirmed = options?.confirmOverwriteExisting !== undefined
      ? options.confirmOverwriteExisting
      : await confirmDialog(
          '确认替换未封存历史工资',
          '以下月份已存在未封存的历史工资记录，本次导入将替换对应工资类别，请核对变化后确认：',
          overwriteLines.join('\n'),
          '确认替换'
        )
    if (!confirmed) {
      throw new Error('已取消导入：未确认替换已有未封存历史工资')
    }
  }

  const syncedPeriods: HistorySalaryPeriod[] = []
  let syncedRows = 0
  for (const target of targets) {
    await savePeriod(unitKey, target.period, target.records, target.configs, 'integrated', false, {
      replaceSalaryTypeIds: target.configs.map((config) => config.salaryTypeId)
    })
    syncedPeriods.push(target.period)
    syncedRows += target.records.length
  }
  return {
    availablePeriods: grouped.size,
    existingPeriods: existing.length,
    syncedPeriods,
    syncedRows,
    invalidRows,
    warnings
  }
}
