import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { extname, join } from 'node:path'
import { promisify } from 'node:util'
import ExcelJS from 'exceljs'
import * as XLSX from 'xlsx'
import { dataRoot, getUniqueDataOutputPath } from '../config/paths'
import { all, getDatabase } from '../db/connection'
import { listHistorySalaryPeriods, listHistorySalaryRecords } from './historySalary'
import {
  DEFAULT_BUDGET_PERSONNEL_RULES,
  validateBudgetPersonnelRules,
  type BudgetPersonCategory,
  type BudgetPersonnelExportResult,
  type BudgetPersonnelPreviewResult,
  type BudgetPersonnelRulesConfig,
  type BudgetPersonnelRuleState,
  type BudgetPersonnelRunInput,
  type BudgetPersonnelSalarySourceSummary
} from '../../shared/budgetPersonnelTypes'
import {
  digitsOnly,
  extractSalaryRecordsFromGridSheet,
  parsePeriodValue,
  plainText,
  runBudgetPersonnelReconcile,
  type BudgetReconcileEngineOutput,
  type BudgetSheetMutationPlan,
  type NormalizedSalaryRecord,
  type RawGridSheet,
  type SheetMergeRange
} from '../../shared/budgetPersonnelEngine'

const execFileAsync = promisify(execFile)
const CUSTOM_RULES_FILENAME = 'budget-personnel-rules.json'

function getCustomRulesPath(): string {
  return join(dataRoot, CUSTOM_RULES_FILENAME)
}

export function getBudgetPersonnelRuleState(): BudgetPersonnelRuleState {
  const ruleFilePath = getCustomRulesPath()
  if (existsSync(ruleFilePath)) {
    try {
      const raw = JSON.parse(readFileSync(ruleFilePath, 'utf8'))
      const validated = validateBudgetPersonnelRules(raw)
      if (validated.ok && validated.config) {
        const stat = statSync(ruleFilePath)
        return {
          isCustom: true,
          ruleFilePath,
          rules: validated.config,
          updatedAt: stat.mtime.toISOString()
        }
      }
    } catch {
      // 损坏时退回内置默认规则，避免阻断打开页面
    }
  }
  return {
    isCustom: false,
    ruleFilePath,
    rules: JSON.parse(JSON.stringify(DEFAULT_BUDGET_PERSONNEL_RULES)) as BudgetPersonnelRulesConfig,
    updatedAt: null
  }
}

export function saveBudgetPersonnelRules(raw: unknown): BudgetPersonnelRuleState {
  const validated = validateBudgetPersonnelRules(raw)
  if (!validated.ok || !validated.config) {
    throw new Error(`规则配置校验失败：${validated.errors.join('；')}`)
  }
  const ruleFilePath = getCustomRulesPath()
  mkdirSync(dataRoot, { recursive: true })
  writeFileSync(ruleFilePath, JSON.stringify(validated.config, null, 2), 'utf8')
  const stat = statSync(ruleFilePath)
  return {
    isCustom: true,
    ruleFilePath,
    rules: validated.config,
    updatedAt: stat.mtime.toISOString()
  }
}

export function resetBudgetPersonnelRules(): BudgetPersonnelRuleState {
  const ruleFilePath = getCustomRulesPath()
  if (existsSync(ruleFilePath)) {
    unlinkSync(ruleFilePath)
  }
  return getBudgetPersonnelRuleState()
}

export function importBudgetPersonnelRulesFromFile(filePath: string): BudgetPersonnelRuleState {
  if (!existsSync(filePath)) {
    throw new Error(`规则文件不存在：${filePath}`)
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(filePath, 'utf8'))
  } catch (error) {
    throw new Error(`规则文件不是合法 JSON：${(error as Error).message}`)
  }
  return saveBudgetPersonnelRules(parsed)
}

export function exportBudgetPersonnelRulesJson(): { filePath: string } {
  const state = getBudgetPersonnelRuleState()
  const filePath = getUniqueDataOutputPath('预算更新规则_V17.json')
  writeFileSync(filePath, JSON.stringify(state.rules, null, 2), 'utf8')
  return { filePath }
}

// ============================ 工资来源查询 ============================

async function readTableRowsSafe(tableName: string): Promise<Record<string, unknown>[]> {
  try {
    const db = await getDatabase()
    return await all<Record<string, unknown>>(db, `SELECT * FROM "${tableName}"`)
  } catch {
    return []
  }
}

function inferPeriodFromMasterRows(rows: Record<string, unknown>[]): string {
  for (const row of rows) {
    const year = digitsOnly(row['业务年度'])
    const month = digitsOnly(row['月份'])
    if (year.length === 4 && month.length >= 1 && month.length <= 2) {
      return `${year}${month.padStart(2, '0')}`
    }
    const direct = parsePeriodValue(row['月份'])
    if (direct.length === 6) return direct
  }
  return ''
}

type MasterSourceSummary = { rowCount: number; period: string }

async function readMasterSourceSummary(tableName: '在职工资' | '退休工资' | '其他工资'): Promise<MasterSourceSummary> {
  try {
    const db = await getDatabase()
    // Overview needs count and the first recognizable period, never salary/identity columns.
    // The retained schema uses id INTEGER PRIMARY KEY (rowid). Preserve the original
    // table-scan order of the first occurrence and let the existing JS parser interpret values.
    const groups = await all<Record<string, unknown>>(db, `SELECT
      t."业务年度" AS "业务年度", t."月份" AS "月份", COUNT(*) AS row_count
      FROM "${tableName}" AS t
      GROUP BY typeof(t."业务年度"), t."业务年度" COLLATE BINARY, typeof(t."月份"), t."月份" COLLATE BINARY
      ORDER BY MIN(t.rowid)`)
    return {
      rowCount: groups.reduce((sum, group) => sum + Number(group.row_count), 0),
      period: inferPeriodFromMasterRows(groups)
    }
  } catch {
    // Old/malformed schemas may omit the period columns. Preserve the former safe
    // fallback and counts rather than assuming the table is empty.
    const rows = await readTableRowsSafe(tableName)
    return { rowCount: rows.length, period: inferPeriodFromMasterRows(rows) }
  }
}

export async function getBudgetSalarySourceSummary(): Promise<BudgetPersonnelSalarySourceSummary> {
  const periods = await listHistorySalaryPeriods()
  const [active, retired, other] = await Promise.all([
    readMasterSourceSummary('在职工资'),
    readMasterSourceSummary('退休工资'),
    readMasterSourceSummary('其他工资')
  ])
  const currentPeriod = active.period || retired.period || other.period

  return {
    historyPeriods: periods.map((p) => ({
      period: `${p.year}${String(p.month).padStart(2, '0')}`,
      year: p.year,
      month: p.month,
      rowCount: p.validRowCount || p.rowCount,
      sealed: p.sealed,
      snapshotSource: p.snapshotSource
    })),
    currentMaster: {
      available: active.rowCount + retired.rowCount + other.rowCount > 0,
      period: currentPeriod,
      activeCount: active.rowCount,
      retiredCount: retired.rowCount,
      otherCount: other.rowCount
    }
  }
}

// ============================ Excel 网格读取 ============================

function readWorkbookAsGridSheets(filePath: string): RawGridSheet[] {
  if (!existsSync(filePath)) {
    throw new Error(`文件不存在：${filePath}`)
  }
  const wb = XLSX.readFile(filePath, { cellDates: false, raw: true })
  return wb.SheetNames.map((name) => {
    const ws = wb.Sheets[name]
    const rows = XLSX.utils.sheet_to_json<unknown[]>(ws, {
      header: 1,
      raw: true,
      defval: ''
    })
    const merges: SheetMergeRange[] = (ws['!merges'] ?? []).map((m) => ({
      startRow: m.s.r + 1,
      endRow: m.e.r + 1,
      startCol: m.s.c + 1,
      endCol: m.e.c + 1
    }))
    return { name, rows, merges }
  })
}

async function loadSalarySourceRecords(
  input: BudgetPersonnelRunInput
): Promise<{ records: NormalizedSalaryRecord[]; periodDigits: string; sourceLabel: string }> {
  if (input.salarySourceMode === 'history') {
    const periodDigits = digitsOnly(input.salaryPeriod ?? '')
    if (periodDigits.length !== 6) {
      throw new Error('请选择有效的历史工资月份（6 位年月，如 202609）。')
    }
    const year = Number(periodDigits.slice(0, 4))
    const month = Number(periodDigits.slice(4, 6))
    const historyRows = await listHistorySalaryRecords({ year, month })
    const records: NormalizedSalaryRecord[] = []
    for (const item of historyRows) {
      // 跳过校聘/临时人员，不纳入财政供养预算人员表
      if (item.salaryTypeId === 'local-temporary' || item.salaryCategory.includes('校聘')) {
        continue
      }
      const fields: Record<string, unknown> = { ...(item.values ?? {}) }
      let explicitCategory: BudgetPersonCategory | undefined
      if (item.salaryCategory.includes('在职')) {
        explicitCategory = '在职'
      } else if (item.salaryCategory.includes('其他') || item.salaryCategory.includes('遗属')) {
        explicitCategory = '遗属'
      } else if (item.salaryCategory.includes('退休') || item.salaryCategory.includes('离休')) {
        // 历史工资里部分退休类别下可能混有备注一为遗属的记录，若备注一含遗属/遗补则交给引擎细分
        const noteText = `${plainText(fields['备注一'])}${plainText(fields['备注'])}${plainText(fields['备注二'])}`
        if (noteText.includes('遗属') || noteText.includes('遗补')) {
          explicitCategory = '遗属'
        } else {
          explicitCategory = '退休'
        }
      }
      records.push({
        idCard: item.idCard,
        name: item.name,
        explicitCategory,
        fields
      })
    }
    return {
      records,
      periodDigits,
      sourceLabel: `历史工资（${year}年${String(month).padStart(2, '0')}月）`
    }
  }

  if (input.salarySourceMode === 'current') {
    const [activeRows, retiredRows, otherRows] = await Promise.all([
      readTableRowsSafe('在职工资'),
      readTableRowsSafe('退休工资'),
      readTableRowsSafe('其他工资')
    ])
    const inferredPeriod =
      digitsOnly(input.salaryPeriod ?? '') ||
      inferPeriodFromMasterRows(activeRows) ||
      inferPeriodFromMasterRows(retiredRows) ||
      inferPeriodFromMasterRows(otherRows)
    const periodDigits =
      inferredPeriod.length === 6
        ? inferredPeriod
        : `${new Date().getFullYear()}${String(new Date().getMonth() + 1).padStart(2, '0')}`

    const records: NormalizedSalaryRecord[] = []
    const pushRows = (rows: Record<string, unknown>[], category: BudgetPersonCategory) => {
      for (const row of rows) {
        records.push({
          idCard: plainText(row['证件号码']).trim(),
          name: plainText(row['姓名']).trim(),
          explicitCategory: category,
          fields: row
        })
      }
    }
    pushRows(activeRows, '在职')
    pushRows(retiredRows, '退休')
    pushRows(otherRows, '遗属')
    return {
      records,
      periodDigits,
      sourceLabel: `当前月工资三表（${periodDigits.slice(0, 4)}年${periodDigits.slice(4, 6)}月）`
    }
  }

  // salarySourceMode === 'file'
  const filePath = input.salaryFilePath?.trim()
  if (!filePath) {
    throw new Error('请选择工资条 Excel 文件。')
  }
  const periodDigits = digitsOnly(input.salaryPeriod ?? '')
  if (periodDigits.length !== 6) {
    throw new Error('请输入本次工资月份（6 位年月，如 202609）。')
  }
  const sheets = readWorkbookAsGridSheets(filePath)
  if (!sheets.length) {
    throw new Error('工资条工作簿中没有工作表。')
  }
  const records = extractSalaryRecordsFromGridSheet(sheets[0], periodDigits)
  return {
    records,
    periodDigits,
    sourceLabel: `${periodDigits.slice(0, 4)}年${periodDigits.slice(4, 6)}月工资条`
  }
}

async function computeReconcile(input: BudgetPersonnelRunInput): Promise<{
  output: BudgetReconcileEngineOutput
  budgetSheets: RawGridSheet[]
}> {
  const budgetFilePath = input.budgetFilePath?.trim()
  const personnelFilePath = input.personnelFilePath?.trim()
  if (!budgetFilePath) throw new Error('请选择财政下载的预算人员表 Excel 文件。')
  if (!personnelFilePath) throw new Error('请选择人员明细导出 Excel 文件。')

  const fiscalEffectiveDigits = digitsOnly(input.fiscalEffectiveMonth)
  if (fiscalEffectiveDigits.length !== 6) {
    throw new Error('财政生效年月格式不正确，请输入 6 位年月（例如 202701）。')
  }
  const fiscalMonth = Number(fiscalEffectiveDigits.slice(4, 6))
  if (fiscalMonth < 1 || fiscalMonth > 12) {
    throw new Error('财政生效年月中的月份必须在 01~12 之间。')
  }

  const ruleState = getBudgetPersonnelRuleState()
  const rules: BudgetPersonnelRulesConfig = JSON.parse(JSON.stringify(ruleState.rules))
  if (typeof input.roundRentSubsidyUpToYuan === 'boolean') {
    rules.options.roundRentSubsidyUpToYuan = input.roundRentSubsidyUpToYuan
  }

  const budgetSheets = readWorkbookAsGridSheets(budgetFilePath)
  const personnelSheets = readWorkbookAsGridSheets(personnelFilePath)
  if (!personnelSheets.length) {
    throw new Error('人员明细导出工作簿中没有工作表。')
  }

  const salarySource = await loadSalarySourceRecords(input)
  const output = runBudgetPersonnelReconcile({
    budgetSheets,
    personnelSheet: personnelSheets[0],
    salaryRecords: salarySource.records,
    salarySourceLabel: salarySource.sourceLabel,
    periodDigits: salarySource.periodDigits,
    fiscalEffectiveDigits,
    rules
  })

  return { output, budgetSheets }
}

export async function previewBudgetPersonnelReconcile(
  input: BudgetPersonnelRunInput
): Promise<BudgetPersonnelPreviewResult> {
  const { output } = await computeReconcile(input)
  return {
    summary: output.summary,
    differences: output.differences
  }
}

// ============================ 保真写回 Excel ============================

async function tryConvertXlsToXlsxViaExcelCom(sourceXlsPath: string, targetXlsxPath: string): Promise<boolean> {
  if (process.platform !== 'win32') return false
  const psScript = `
$ErrorActionPreference = 'Stop'
$src = $env:BUDGET_SRC_XLS
$dst = $env:BUDGET_DST_XLSX
$excel = $null
$wb = $null
try {
  $excel = New-Object -ComObject Excel.Application
  $excel.DisplayAlerts = $false
  $excel.Visible = $false
  $wb = $excel.Workbooks.Open($src, $false, $true)
  $wb.SaveAs($dst, 51)
} finally {
  if ($wb -ne $null) { $wb.Close($false) }
  if ($excel -ne $null) { $excel.Quit() }
}
`
  try {
    await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', psScript],
      {
        env: {
          ...process.env,
          BUDGET_SRC_XLS: sourceXlsPath,
          BUDGET_DST_XLSX: targetXlsxPath
        },
        timeout: 60000
      }
    )
    return existsSync(targetXlsxPath)
  } catch {
    return false
  }
}

function applyMutationsToExcelJsWorkbook(
  workbook: ExcelJS.Workbook,
  mutations: BudgetSheetMutationPlan[]
): void {
  for (const plan of mutations) {
    const ws = workbook.getWorksheet(plan.sheetName)
    if (!ws) continue

    // 1. 降序删除合计行
    for (const rowIndex of plan.deletedTotalRows) {
      ws.spliceRows(rowIndex, 1)
    }

    // 2. 追加新增行并复制样式/数据有效性
    for (const added of plan.appendedRows) {
      const targetRow = ws.getRow(added.row)
      if (added.formatSourceRow && added.formatSourceRow > 0) {
        const srcRow = ws.getRow(added.formatSourceRow)
        if (srcRow.height) targetRow.height = srcRow.height
        srcRow.eachCell({ includeEmpty: true }, (srcCell, colNumber) => {
          const dstCell = targetRow.getCell(colNumber)
          if (srcCell.style) {
            dstCell.style = JSON.parse(JSON.stringify(srcCell.style))
          }
          if (srcCell.dataValidation) {
            dstCell.dataValidation = JSON.parse(JSON.stringify(srcCell.dataValidation))
          }
          dstCell.value = null
        })
      }

      for (const cellWrite of added.cells) {
        const cell = targetRow.getCell(cellWrite.col)
        if (cellWrite.asText) {
          cell.numFmt = '@'
          cell.value = String(cellWrite.value)
        } else {
          cell.value = cellWrite.value
        }
      }

      for (const hl of added.highlights) {
        const cell = targetRow.getCell(hl.col)
        cell.fill = {
          type: 'pattern',
          pattern: 'solid',
          fgColor: { argb: 'FFFF0000' }
        }
      }
    }

    // 3. 原地更新单元格
    for (const cellWrite of plan.cellUpdates) {
      const cell = ws.getRow(cellWrite.row).getCell(cellWrite.col)
      if (cellWrite.asText) {
        cell.numFmt = '@'
        cell.value = String(cellWrite.value)
      } else {
        cell.value = cellWrite.value
      }
    }
  }
}

function buildFallbackWorkbookFromGrids(budgetSheets: RawGridSheet[]): ExcelJS.Workbook {
  const wb = new ExcelJS.Workbook()
  for (const grid of budgetSheets) {
    const ws = wb.addWorksheet(grid.name)
    for (let r = 0; r < grid.rows.length; r++) {
      const rowValues = grid.rows[r] ?? []
      const excelRow = ws.getRow(r + 1)
      for (let c = 0; c < rowValues.length; c++) {
        const val = rowValues[c]
        if (val !== undefined && val !== null && val !== '') {
          excelRow.getCell(c + 1).value = val as ExcelJS.CellValue
        }
      }
    }
    for (const merge of grid.merges ?? []) {
      try {
        ws.mergeCells(merge.startRow, merge.startCol, merge.endRow, merge.endCol)
      } catch {
        // 忽略重叠合并异常
      }
    }
  }
  return wb
}

async function writeDifferenceWorkbook(
  outputPath: string,
  output: BudgetReconcileEngineOutput
): Promise<void> {
  const wb = new ExcelJS.Workbook()
  const ws = wb.addWorksheet('核对差异')
  ws.columns = [
    { header: '人员类别', key: 'personType', width: 12 },
    { header: '差异类型', key: 'differenceType', width: 18 },
    { header: '姓名', key: 'name', width: 14 },
    { header: '预算证件号码', key: 'budgetId', width: 22 },
    { header: '来源证件号码', key: 'sourceId', width: 22 },
    { header: '来源', key: 'source', width: 22 },
    { header: '说明', key: 'note', width: 64 }
  ]
  ws.getRow(1).font = { bold: true }

  if (output.differences.length === 0) {
    ws.addRow({
      personType: '全部',
      differenceType: '无人员差异',
      name: '',
      budgetId: '',
      sourceId: '',
      source: output.summary.salarySourceLabel,
      note: '人员增删按所选工资月份判断；身份证优先、唯一姓名兜底；退休费按人员明细最新所属期身份证匹配，未发现差异。'
    })
  } else {
    for (const item of output.differences) {
      const row = ws.addRow(item)
      row.getCell(4).numFmt = '@'
      row.getCell(5).numFmt = '@'
    }
  }

  await wb.xlsx.writeFile(outputPath)
}

export async function exportBudgetPersonnelReconcile(
  input: BudgetPersonnelRunInput
): Promise<BudgetPersonnelExportResult> {
  const { output, budgetSheets } = await computeReconcile(input)
  const ext = extname(input.budgetFilePath).toLowerCase()

  let workbook: ExcelJS.Workbook
  let tempXlsxPath: string | null = null

  try {
    if (ext === '.xlsx') {
      workbook = new ExcelJS.Workbook()
      await workbook.xlsx.readFile(input.budgetFilePath)
    } else {
      tempXlsxPath = join(tmpdir(), `budget-v17-convert-${Date.now()}-${Math.random().toString(16).slice(2)}.xlsx`)
      const converted = await tryConvertXlsToXlsxViaExcelCom(input.budgetFilePath, tempXlsxPath)
      if (converted) {
        workbook = new ExcelJS.Workbook()
        await workbook.xlsx.readFile(tempXlsxPath)
      } else {
        workbook = buildFallbackWorkbookFromGrids(budgetSheets)
        output.summary.warnings.push(
          '本机未检测到可用 Excel 组件，已以标准 .xlsx 导出（原 .xls 模板的隐藏下拉校验未保留）；如需完整保留财政模板样式，可将原表另存为 .xlsx 后再导入。'
        )
      }
    }

    applyMutationsToExcelJsWorkbook(workbook, output.mutations)

    const budgetOutputPath = getUniqueDataOutputPath(`预算人员表_${output.summary.periodDigits}_核对后.xlsx`)
    const differenceOutputPath = getUniqueDataOutputPath(`核对差异_${output.summary.periodDigits}.xlsx`)

    await workbook.xlsx.writeFile(budgetOutputPath)
    await writeDifferenceWorkbook(differenceOutputPath, output)

    return {
      budgetOutputPath,
      differenceOutputPath,
      summary: output.summary,
      differences: output.differences
    }
  } finally {
    if (tempXlsxPath && existsSync(tempXlsxPath)) {
      try {
        unlinkSync(tempXlsxPath)
      } catch {
        // 忽略临时文件清理异常
      }
    }
  }
}
