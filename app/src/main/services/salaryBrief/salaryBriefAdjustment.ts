import { createHash } from 'node:crypto'
import { basename } from 'node:path'
import * as XLSX from 'xlsx'
import { all, getDatabase } from '../../db/connection'
import { getUniqueDataOutputPath } from '../../config/paths'
import { readExternalWorkbook } from '../readExternalWorkbook'
import { applyLoggedUpdates, revertLatestLoggedUpdates, type LoggedRowUpdate } from '../loggedFieldUpdates'
import { withExclusiveBusinessOperation } from '../businessOperationGate'
import { findColumnByName, getWorksheetByName, tableNameOf, tryFindColumnByName } from '../worksheetTable'
import { readMonthlyPayrollSettings } from '../monthly-payroll/monthlyPayrollSettings'
import { resolveCurrentSalaryPeriod } from '../localSalaryCycle'
import { queryCurrentUnitHistorySalaryByPeriodRange } from '../historySalary'
import { readUnitSettings } from '../unitSettings'
import { ensureArchiveUnit } from '../archiveService'
import { normalizeHistorySalaryBatchCode } from '../../../shared/historySalary'
import {
  extractArchiveBatchForPayroll,
  synthesizeBriefFromRostersAndActive
} from '../archivePayrollBridgeService'
import {
  SALARY_BRIEF_FIELDS,
  diffSalaryBrief,
  matchSalaryBrief,
  parseSalaryBrief,
  type SalaryBriefLocalPerson
} from '../../../shared/salaryBrief'
import { parseSalaryRoster, type ParsedRosterFile, type PayFieldKey } from '../../../shared/salaryRosterParser'
import {
  ALL_PAY_FIELDS,
  calculateAnnualAdjustmentBackpay,
  compareYm,
  isValidYm,
  prevMonth,
  type BackpayActivePerson
} from '../../../shared/salaryAdjustmentBackpay'
import type {
  SalaryBriefApplyInput,
  SalaryBriefApplyResult,
  SalaryBriefBackpayApplyInput,
  SalaryBriefBackpayApplyResult,
  SalaryBriefBackpayPreview,
  SalaryBriefBackpayPreviewInput,
  SalaryBriefParseRostersInput,
  SalaryBriefParseRostersResult,
  SalaryBriefPreview,
  SalaryBriefPreviewInput,
  SalaryBriefRevertResult
} from '../../../shared/types'

/**
 * 调资简表比对与写入（方案见 docs/business-rules.md「调资简表」）。
 *
 * 两种报账模式都要用：
 *   - 本地数据模式：确认后直接改「在职工资」。下次生成月度报表时对比上月封存，自动出在职变动文件回传一体化；
 *   - 工资表模式：工资表才是源头，这里只导出差异清单，照清单改工资表；预处理时工资表会写回本地。
 */

const ACTIVE = '在职工资'
const APPLY_KIND = 'salary-brief.apply'
const REVERT_KIND = 'salary-brief.revert'

type ActiveRow = Record<string, unknown> & { id: number }

async function readBrief(filePath: string) {
  const workbook = await readExternalWorkbook(filePath, { type: 'buffer', cellDates: false })
  if (!workbook.SheetNames.length) throw new Error('调资简表是空的')
  let lastError: unknown = null
  for (const sheetName of workbook.SheetNames) {
    const sheet = workbook.Sheets[sheetName]
    if (!sheet) continue
    const aoa = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: '', raw: true })
    try {
      return parseSalaryBrief(aoa)
    } catch (error) {
      lastError = error
    }
  }
  throw lastError instanceof Error ? lastError : new Error('调资简表里没有人员数据')
}

type Context = Awaited<ReturnType<typeof buildContext>>

async function buildContext(input: SalaryBriefPreviewInput) {
  const parsed = await readBrief(input.filePath)
  const database = await getDatabase()
  const active = getWorksheetByName(ACTIVE)
  const col = {
    idCard: findColumnByName(active, '证件号码'),
    name: findColumnByName(active, '姓名'),
    batch: findColumnByName(active, '工资批次编码'),
    fields: Object.fromEntries(SALARY_BRIEF_FIELDS.map((field) => [field.local, findColumnByName(active, field.local)]))
  }
  const activeRows = await all<ActiveRow>(database, `SELECT * FROM ${tableNameOf(active)} ORDER BY id`)
  // 简表只对应 001 工资批次；002 数币只有交通费，不在比对范围。
  const rowsByIdCard = new Map<string, ActiveRow[]>()
  for (const row of activeRows) {
    if (normalizeHistorySalaryBatchCode(row[col.batch]) !== '001') continue
    const idCard = normalizeIdCard(row[col.idCard])
    if (!idCard) continue
    const list = rowsByIdCard.get(idCard) ?? []
    list.push(row)
    rowsByIdCard.set(idCard, list)
  }
  const warnings = [...parsed.warnings]
  const people: SalaryBriefLocalPerson[] = []
  const rowByIdCard = new Map<string, ActiveRow>()
  for (const [idCard, rows] of rowsByIdCard) {
    if (rows.length > 1) {
      warnings.push(`在职工资里 ${String(rows[0][col.name] ?? idCard)} 的 001 批次有 ${rows.length} 行，未参加比对，请先清理`)
      continue
    }
    const row = rows[0]
    rowByIdCard.set(idCard, row)
    people.push({
      idCard,
      name: String(row[col.name] ?? '').replace(/\s+/g, ''),
      amounts: Object.fromEntries(SALARY_BRIEF_FIELDS.map((field) => [field.local, num(row[col.fields[field.local]])]))
    })
  }

  const match = matchSalaryBrief({
    records: parsed.records,
    active: people,
    assignments: input.assignments ?? {}
  })
  const changes = diffSalaryBrief(match.matches)
  const { dataSourceMode } = await readMonthlyPayrollSettings()
  const period = await resolveCurrentSalaryPeriod()
  // R-GZ-20261014-15：勾选绑定当时的现值/目标值/期间/模式，不能复用过期确认。
  for (const change of changes) change.key = JSON.stringify([change, period, dataSourceMode, rowByIdCard.get(change.idCard)?.id])
  return { parsed, database, active, col, rowByIdCard, match, changes, warnings, dataSourceMode, period }
}

export async function previewSalaryBrief(input: SalaryBriefPreviewInput): Promise<SalaryBriefPreview> {
  return toPreview(input.filePath, await buildContext(input))
}

function toPreview(filePath: string, ctx: Context): SalaryBriefPreview {
  return {
    filePath,
    fileName: basename(filePath),
    title: ctx.parsed.title,
    cutoff: ctx.parsed.cutoff,
    mode: ctx.dataSourceMode,
    briefCount: ctx.parsed.records.length,
    matchedCount: ctx.match.matches.length,
    matchedByName: ctx.match.matches.filter((item) => item.via === 'name').length,
    changes: ctx.changes,
    unmatched: ctx.match.unmatched.map((item) => ({
      personCode: item.record.personCode,
      name: item.record.name,
      rank: item.record.rank,
      reason: item.reason,
      candidates: item.candidates
    })),
    localOnly: ctx.match.localOnly.map((person) => ({ idCard: person.idCard, name: person.name })),
    warnings: ctx.warnings
  }
}

/**
 * 按页面勾选写入。写入前重新比对：只写仍然存在、且本地值没变过的差异，避免照着过期的预览改。
 */
export function applySalaryBrief(input: SalaryBriefApplyInput): Promise<SalaryBriefApplyResult> {
  return withExclusiveBusinessOperation('写入调资简表', () => applySalaryBriefUnlocked(input))
}

async function applySalaryBriefUnlocked(input: SalaryBriefApplyInput): Promise<SalaryBriefApplyResult> {
  const ctx = await buildContext(input)
  const selected = new Set(input.selectedKeys ?? [])
  const chosen = ctx.changes.filter((change) => selected.has(change.key))
  const staleCount = selected.size - chosen.length
  const messages: string[] = []
  const period = ctx.period

  const updates: LoggedRowUpdate[] = []
  const touchedPeople = new Set<string>()
  if (ctx.dataSourceMode === 'integrated') {
    const byIdCard = new Map<string, typeof chosen>()
    for (const change of chosen) byIdCard.set(change.idCard, [...(byIdCard.get(change.idCard) ?? []), change])
    for (const [idCard, changes] of byIdCard) {
      const row = ctx.rowByIdCard.get(idCard)
      if (!row) continue
      const after: Record<string, number> = {}
      for (const change of changes) after[ctx.col.fields[change.field]] = change.briefValue
      updates.push({ worksheetName: ACTIVE, row, after })
      touchedPeople.add(idCard)
    }
  }
  const updatedRows = touchedPeople.size
  let exportPath: string | undefined
  // 操作批次与改写在同一事务里：写入失败回滚后不会留下空批次，「撤销上次写入」也就不会撤个空的。
  const batchId = await applyLoggedUpdates({
    kind: APPLY_KIND,
    targetName: ACTIVE,
    reason: `按调资简表 ${basename(input.filePath)} 更新在职工资`,
    meta: { filePath: input.filePath, mode: ctx.dataSourceMode, period, cutoff: ctx.parsed.cutoff },
    updates
  })

  if (ctx.dataSourceMode === 'integrated') {
    messages.unshift(`已按简表更新在职工资 ${updatedRows} 人、${chosen.length} 项`)
    messages.push('生成月度报表时会对比上月封存，自动出在职工资变动文件；如需追溯补发，请自行算好填入补发工资')
  } else {
    exportPath = writeDiffWorkbook(input.filePath, chosen.length ? chosen : ctx.changes)
    messages.unshift(`当前是工资表模式，本地在职工资未改动。差异清单已导出：${exportPath}`)
    messages.push('请照清单修改工资表，预处理时会把工资表写回本地并生成工资导入文件')
  }
  if (staleCount > 0) messages.push(`${staleCount} 项勾选的内容已变化或差异已消失，未写入，请重新预览确认`)
  return { batchId, mode: ctx.dataSourceMode, updatedRows, updatedFields: ctx.dataSourceMode === 'integrated' ? chosen.length : 0, exportPath, messages }
}

function writeDiffWorkbook(sourcePath: string, changes: Awaited<ReturnType<typeof buildContext>>['changes']): string {
  const flagText = { normal: '', decrease: '简表低于本地', zeroing: '简表为 0' } as const
  const aoa = [
    ['人员编号', '姓名', '证件号码', '项目', '本地现值', '简表值', '差额', '说明'],
    ...changes.map((change) => [
      change.personCode,
      change.name,
      change.idCard,
      change.field,
      change.localValue,
      change.briefValue,
      Math.round((change.briefValue - change.localValue) * 100) / 100,
      flagText[change.flag]
    ])
  ]
  const workbook = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(aoa), '调资差异')
  const stem = basename(sourcePath).replace(/\.[^.]+$/, '')
  const outputPath = getUniqueDataOutputPath(`调资差异_${stem}_${stamp()}.xlsx`)
  XLSX.writeFile(workbook, outputPath)
  return outputPath
}

/**
 * 撤销最近一次调资写入：只恢复"写入后没再被改过"的格子；已被改过的跳过并报告，不覆盖后来的修改。
 * 阶段三通过同一 APPLY_KIND 原子写入「四项标准 + 补发工资/基本补发」，因此本方法同步回滚全部改动。
 */
export async function revertLastSalaryBrief(): Promise<SalaryBriefRevertResult> {
  return revertLatestLoggedUpdates({
    applyKind: APPLY_KIND,
    revertKind: REVERT_KIND,
    reason: '撤销调资简表写入',
    emptyMessage: '没有可撤销的调资写入'
  })
}

// ---------------------------------------------------------------------------
// 阶段三：年度调资补发测算与原子落账
// ---------------------------------------------------------------------------

async function readSingleRosterFile(filePath: string): Promise<ParsedRosterFile> {
  const workbook = await readExternalWorkbook(filePath, { type: 'buffer', cellDates: false })
  const sheet = workbook.Sheets[workbook.SheetNames[0]]
  if (!sheet) throw new Error(`花名册文件是空的：${basename(filePath)}`)
  const aoa = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: '', raw: true })
  return parseSalaryRoster(aoa, { sourceFileName: basename(filePath), filePath })
}

export async function parseSalaryRosters(
  input: SalaryBriefParseRostersInput
): Promise<SalaryBriefParseRostersResult> {
  const filePaths = (input.filePaths ?? []).map((p) => String(p ?? '').trim()).filter(Boolean)
  const rosters: ParsedRosterFile[] = []
  const warnings: string[] = []
  for (const filePath of filePaths) {
    const parsed = await readSingleRosterFile(filePath)
    rosters.push(parsed)
    for (const warning of parsed.warnings) {
      warnings.push(`[${parsed.sourceFileName}] ${warning}`)
    }
  }
  return { rosters, warnings }
}

export async function buildBackpayContext(input: SalaryBriefBackpayPreviewInput) {
  const database = await getDatabase()
  const rosters: ParsedRosterFile[] = []
  const archiveWarnings: string[] = []
  for (const rosterPath of input.rosterPaths ?? []) {
    const trimmed = String(rosterPath ?? '').trim()
    if (!trimmed) continue
    rosters.push(await readSingleRosterFile(trimmed))
  }
  const archiveBatchIds = (input.archiveBatchIds ?? []).map((id) => String(id ?? '').trim()).filter(Boolean)
  if (archiveBatchIds.length > 0) {
    const unitSettings = await readUnitSettings()
    const unitKey = String(unitSettings.unitImportCode || unitSettings.unitFullName || '').trim()
    if (!unitKey) {
      throw new Error('请先在「单位设置」中配置单位全称或预算编码，再引入工资档案批次')
    }
    const unit = ensureArchiveUnit(database, unitKey)
    for (const batchId of archiveBatchIds) {
      const extracted = extractArchiveBatchForPayroll(database, unit.unitId, unit.unitKey, batchId, {
        includeMismatch: Boolean(input.ignoreArchiveCalibrationIssues)
      })
      rosters.push(extracted.roster)
      archiveWarnings.push(...extracted.summary.warnings)
    }
  }

  const active = getWorksheetByName(ACTIVE)
  const idCardCol = findColumnByName(active, '证件号码')
  const nameCol = findColumnByName(active, '姓名')
  const batchCol = findColumnByName(active, '工资批次编码')
  const salaryTypeCol = tryFindColumnByName(active, '工资类别名称') ?? tryFindColumnByName(active, '工资类别')
  const basicBackpayCol = tryFindColumnByName(active, '基本补发') ?? tryFindColumnByName(active, '补发工资')
  const teachingAllowanceCol = tryFindColumnByName(active, '教护津贴')
  const workStartCol = tryFindColumnByName(active, '工作时间') ?? tryFindColumnByName(active, '参加工作时间')

  const fieldCols: Partial<Record<PayFieldKey, string>> = {
    岗位工资: findColumnByName(active, '岗位工资'),
    薪级工资: findColumnByName(active, '薪级工资'),
    岗位津贴: findColumnByName(active, '岗位津贴'),
    生活补贴: findColumnByName(active, '生活补贴'),
    ...(teachingAllowanceCol ? { 教护津贴: teachingAllowanceCol } : {})
  }

  const activeRows = await all<ActiveRow>(database, `SELECT * FROM ${tableNameOf(active)} ORDER BY id`)
  const rowsByIdCard = new Map<string, ActiveRow[]>()
  for (const row of activeRows) {
    if (normalizeHistorySalaryBatchCode(row[batchCol]) !== '001') continue
    const idCard = normalizeIdCard(row[idCardCol])
    if (!idCard) continue
    const list = rowsByIdCard.get(idCard) ?? []
    list.push(row)
    rowsByIdCard.set(idCard, list)
  }

  const activePeople: BackpayActivePerson[] = []
  const rowByIdCard = new Map<string, ActiveRow>()
  const duplicateRowWarnings: string[] = []
  let order = 0
  for (const [idCard, rows] of rowsByIdCard) {
    if (rows.length > 1) {
      duplicateRowWarnings.push(`在职工资里 ${String(rows[0][nameCol] ?? idCard)} 的 001 批次有 ${rows.length} 行，未参加比对，请先清理`)
      continue
    }
    order += 1
    const row = rows[0]
    rowByIdCard.set(idCard, row)
    const amounts: Record<string, number> = {}
    for (const field of ALL_PAY_FIELDS) {
      const colName = fieldCols[field]
      if (colName) amounts[field] = num(row[colName])
    }
    activePeople.push({
      idCard,
      name: String(row[nameCol] ?? '').replace(/\s+/g, ''),
      amounts,
      deptOrder: order,
      salaryType: salaryTypeCol ? String(row[salaryTypeCol] ?? '').trim() || '事业' : '事业',
      basicBackpay: basicBackpayCol ? num(row[basicBackpayCol]) : 0,
      rowId: row.id,
      ...(workStartCol && row[workStartCol] ? { workStartYm: String(row[workStartCol]).trim() } : {})
    })
  }

  const hasBriefFile = Boolean(String(input.filePath ?? '').trim())
  const parsed = hasBriefFile
    ? await readBrief(input.filePath)
    : synthesizeBriefFromRostersAndActive(rosters, activePeople)
  const warnings = [...parsed.warnings, ...archiveWarnings, ...duplicateRowWarnings]

  const { dataSourceMode } = await readMonthlyPayrollSettings()
  const period = await resolveCurrentSalaryPeriod()

  const adjustmentYear = Number.isInteger(input.adjustmentYear)
    ? input.adjustmentYear
    : Number(input.cashOutYm.slice(0, 4)) || period.year
  const cashOutYm = isValidYm(input.cashOutYm)
    ? input.cashOutYm
    : `${period.year}-${String(period.month).padStart(2, '0')}`
  const defaultPromotionEffectiveYm = isValidYm(input.defaultPromotionEffectiveYm ?? '')
    ? String(input.defaultPromotionEffectiveYm)
    : `${adjustmentYear}-01`

  // 计算所需历史工资的最早起薪月与最晚追溯月（prevMonth(cashOutYm)），一次性只读拉取
  let historyStartYm = defaultPromotionEffectiveYm
  for (const roster of rosters) {
    for (const entry of roster.entries) {
      if (isValidYm(entry.effectiveYm) && compareYm(entry.effectiveYm, cashOutYm) < 0 && compareYm(entry.effectiveYm, historyStartYm) < 0) {
        historyStartYm = entry.effectiveYm
      }
    }
  }
  for (const rec of parsed.records) {
    if (isValidYm(rec.appointmentYm) && compareYm(rec.appointmentYm, cashOutYm) < 0 && compareYm(rec.appointmentYm, historyStartYm) < 0) {
      historyStartYm = rec.appointmentYm
    }
  }
  for (const patch of input.overrides ?? []) {
    for (const seg of patch.segments ?? []) {
      if (isValidYm(seg.effectiveYm) && compareYm(seg.effectiveYm, cashOutYm) < 0 && compareYm(seg.effectiveYm, historyStartYm) < 0) {
        historyStartYm = seg.effectiveYm
      }
    }
  }
  const historyEndYm = prevMonth(cashOutYm)
  const historyRange =
    compareYm(historyStartYm, historyEndYm) <= 0
      ? await queryCurrentUnitHistorySalaryByPeriodRange(historyStartYm, historyEndYm, '001')
      : { startYm: historyStartYm, endYm: historyEndYm, availableMonths: [], missingMonths: [], recordsByMonth: {} }

  const calculation = calculateAnnualAdjustmentBackpay({
    adjustmentYear,
    cashOutYm,
    defaultPromotionEffectiveYm,
    enginePreference: input.enginePreference ?? 'auto',
    briefRecords: parsed.records,
    briefHasTeachingAllowanceColumn: parsed.hasTeachingAllowanceColumn,
    activePeople,
    assignments: input.assignments ?? {},
    rosters,
    historyRange,
    overrides: input.overrides ?? []
  })

  // 计算防陈旧快照签名（绑定在职台账行 id + 四项标准 + 教护津贴 + 当前补发值 + 期间 + 模式）
  const hashPayload = {
    period,
    mode: dataSourceMode,
    rows: activePeople.map((p) => ({
      idCard: p.idCard,
      rowId: p.rowId,
      amounts: p.amounts,
      basicBackpay: p.basicBackpay
    }))
  }
  const snapshotHash = createHash('sha256').update(JSON.stringify(hashPayload)).digest('hex').slice(0, 24)

  const matchForCount = matchSalaryBrief({
    records: parsed.records,
    active: activePeople,
    assignments: input.assignments ?? {}
  })

  return {
    parsed,
    rosters,
    active,
    fieldCols,
    basicBackpayCol,
    rowByIdCard,
    activePeople,
    dataSourceMode,
    period,
    snapshotHash,
    calculation,
    matchedCount: matchForCount.matches.length,
    matchedByName: matchForCount.matches.filter((m) => m.via === 'name').length,
    warnings: [...warnings, ...calculation.warnings]
  }
}

export async function previewSalaryBriefWithBackpay(
  input: SalaryBriefBackpayPreviewInput
): Promise<SalaryBriefBackpayPreview> {
  const ctx = await buildBackpayContext(input)
  return {
    filePath: input.filePath,
    fileName: input.filePath ? basename(input.filePath) : ctx.parsed.title || '照片/工资档案调资',
    title: ctx.parsed.title,
    cutoff: ctx.parsed.cutoff,
    mode: ctx.dataSourceMode,
    period: ctx.period,
    briefCount: ctx.parsed.records.length,
    matchedCount: ctx.matchedCount,
    matchedByName: ctx.matchedByName,
    snapshotHash: ctx.snapshotHash,
    rosters: ctx.rosters,
    calculation: ctx.calculation,
    warnings: ctx.warnings
  }
}

export async function recalculateSalaryBriefWithOverrides(
  input: SalaryBriefBackpayPreviewInput
): Promise<SalaryBriefBackpayPreview> {
  return previewSalaryBriefWithBackpay(input)
}

/**
 * 阶段三原子落账（仅 integrated 模式）：
 * - 防陈旧保护：校验 snapshotHash 与最新台账一致；
 * - 非在职隔离：仅允许写入 status === 'active' 且显式勾选的人员；
 * - 单事务同时更新「四项标准（及存在时的教护津贴）」与「基本补发 / 补发工资」列，严禁触碰补扣工资（个税）及社保公积金列；
 * - 复用 APPLY_KIND，支持调用 revertLastSalaryBrief 一键原子回滚。
 */
export function applySalaryBriefWithBackpay(
  input: SalaryBriefBackpayApplyInput
): Promise<SalaryBriefBackpayApplyResult> {
  return withExclusiveBusinessOperation('写入年度调资与补发', () => applySalaryBriefWithBackpayUnlocked(input))
}

async function applySalaryBriefWithBackpayUnlocked(
  input: SalaryBriefBackpayApplyInput
): Promise<SalaryBriefBackpayApplyResult> {
  if (!input.applyStandards && !input.applyBasicBackpay) {
    throw new Error('请至少勾选「更新四项标准」或「写入补发工资」中的一项')
  }

  const ctx = await buildBackpayContext(input)
  if (ctx.dataSourceMode !== 'integrated') {
    throw new Error('当前为工资表模式，不支持直接写入本地在职工资，请使用「导出财政导入版补发工资.xls」与「导出变动明细表.xlsx」')
  }
  if (!input.snapshotHash || ctx.snapshotHash !== input.snapshotHash) {
    throw new Error('在职工资台账在预览后已发生变化，为防止覆盖已取消落账，请重新预览确认后再写入')
  }
  if (input.applyBasicBackpay && !ctx.basicBackpayCol) {
    throw new Error('当前「在职工资」工作表缺少「补发工资 / 基本补发」列，无法写入补发金额')
  }

  const selectedSet = new Set(input.selectedPersonKeys ?? [])
  // 严格只允许写入 status === 'active' 的在职人员，非在职/离校/未匹配一律隔离
  const chosenItems = ctx.calculation.activeItems.filter(
    (item) => item.status === 'active' && selectedSet.has(item.personKey)
  )

  const updates: LoggedRowUpdate[] = []
  let updatedStandardFields = 0
  let updatedBackpayRows = 0
  let totalBackpayWritten = 0

  for (const item of chosenItems) {
    const row = ctx.rowByIdCard.get(item.idCard)
    if (!row) continue
    const after: Record<string, number> = {}

    if (input.applyStandards) {
      for (const field of ALL_PAY_FIELDS) {
        const diff = item.standardDiff[field]
        const colName = ctx.fieldCols[field]
        if (!diff || !colName) continue
        if (Math.round(diff.after * 100) === Math.round(num(row[colName]) * 100)) continue
        after[colName] = diff.after
        updatedStandardFields += 1
      }
    }

    if (input.applyBasicBackpay && ctx.basicBackpayCol) {
      const currentVal = num(row[ctx.basicBackpayCol])
      const nextVal =
        input.basicBackpayMode === 'accumulate'
          ? roundMoney2(currentVal + item.totalBackpay)
          : roundMoney2(item.totalBackpay)
      if (Math.round(nextVal * 100) !== Math.round(currentVal * 100)) {
        after[ctx.basicBackpayCol] = nextVal
        updatedBackpayRows += 1
        totalBackpayWritten = roundMoney2(totalBackpayWritten + item.totalBackpay)
      }
    }

    if (Object.keys(after).length > 0) {
      updates.push({ worksheetName: ACTIVE, row, after })
    }
  }

  const batchId = await applyLoggedUpdates({
    kind: APPLY_KIND,
    targetName: ACTIVE,
    reason: `年度调资与补发落账（兑现月 ${ctx.calculation.cashOutYm}，来源 ${input.filePath ? basename(input.filePath) : ctx.parsed.title || '照片/工资档案'}）`,
    meta: {
      filePath: input.filePath,
      rosterFileNames: ctx.rosters.map((r) => r.sourceFileName),
      adjustmentYear: ctx.calculation.adjustmentYear,
      cashOutYm: ctx.calculation.cashOutYm,
      enginePreference: ctx.calculation.enginePreference,
      effectiveCalcMode: ctx.calculation.effectiveCalcMode,
      applyStandards: input.applyStandards,
      applyBasicBackpay: input.applyBasicBackpay,
      basicBackpayMode: input.basicBackpayMode,
      overrides: input.overrides ?? [],
      mode: ctx.dataSourceMode,
      period: ctx.period
    },
    updates
  })

  const messages: string[] = []
  if (updates.length === 0) {
    messages.push('所选人员无需要更新的字段或补发差额，本地在职工资未发生改动')
  } else {
    const parts: string[] = []
    if (updatedStandardFields > 0) parts.push(`四项标准 ${updatedStandardFields} 格`)
    if (updatedBackpayRows > 0) parts.push(`补发金额 ${updatedBackpayRows} 人（净额 ${totalBackpayWritten.toFixed(2)} 元）`)
    messages.push(`已原子落账在职工资 ${updates.length} 人（${parts.join('，')}），个税/社保/公积金列未触碰`)
    messages.push('如需撤回，可点击「撤销上次写入」一键同步还原标准与补发金额')
  }

  return {
    batchId,
    mode: ctx.dataSourceMode,
    updatedRows: updates.length,
    updatedStandardFields,
    updatedBackpayRows,
    totalBackpayWritten,
    messages
  }
}

function roundMoney2(value: number): number {
  return Math.round(value * 100) / 100
}

function stamp(): string {
  const now = new Date()
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
}

function normalizeIdCard(value: unknown): string {
  return String(value ?? '').replace(/[\s,]/g, '').toUpperCase()
}

function num(value: unknown): number {
  if (value === null || value === undefined || value === '') return 0
  const parsed = Number(String(value).replace(/,/g, '').trim())
  return Number.isFinite(parsed) ? parsed : 0
}
