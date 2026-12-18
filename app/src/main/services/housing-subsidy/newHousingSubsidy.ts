import * as XLSX from 'xlsx'
import { basename } from 'node:path'
import { getUniqueDataOutputPath } from '../../config/paths'
import { withExclusiveBusinessOperation } from '../businessOperationGate'
import type {
  RetireeHousingApplyInput,
  RetireeHousingApplyResult,
  RetireeHousingPreview,
  RetireeHousingRevertResult
} from '../../../shared/types'
import {
  decideAnnualHousing,
  parseHousingAmount,
  type HousingAmount
} from '../../../shared/retireeHousing'
import type { SalaryPeriod } from '../../../shared/salaryPeriod'
import { findColumnByName, getWorksheetByName } from '../worksheetTable'
import { readWorkbookRows } from '../excelWorkbookRows'
import { resolveCurrentSalaryPeriod } from '../localSalaryCycle'
import { applyLoggedUpdates, revertLatestLoggedUpdates, type LoggedRowUpdate } from '../loggedFieldUpdates'
import { loadRetiredTableRows, loadRetireeHistoryRows, normalizeIdCard, type RetiredTableRow } from './retireeHousingData'

/**
 * 退休房补年度调整：在「退休工资」页点「调整房补」→ 选下载的人员明细导出 → 比对 → 勾选 → 写入。
 *
 * 口径（`docs/已实施-退休转换与一体化回传.md` 第三节）：
 *   新退休房补 = ⌈（上年12月房补 + 新的基本养老金）× 0.2⌉，见分进元。
 *
 * 上年房补取**上年 12 月历史工资**，不读当前住房补贴：当前值正是要写的字段，读它会越算越多。
 * 目标值只依赖上年 12 月值和养老金，比对、写入多少遍结果都一样；已是目标值的人不会再出现在差异里。
 *
 * 2.6.43 先把结果存进「新房补」表、再点「执行」回写；现在比对完直接写退休工资，
 * 写入留痕、可撤销，核算明细（上年房补、养老金、所属期）导出到「数据输出」备查。
 * 「新房补」「人员明细导出」两张表只保留旧数据。
 */
const RETIRED = '退休工资'
const PENSION_CATEGORY = '基本养老金'
const APPLY_KIND = 'retiree-housing.apply'
const REVERT_KIND = 'retiree-housing.revert'

/** 「费款所属期」形如 2026-07 / 202607 / 2026年7月，统一成 YYYY-MM 比较。 */
function normalizePeriodText(value: unknown): string {
  const matched = text(value).match(/(20\d{2})\D*(\d{1,2})/)
  if (!matched) return ''
  return `${matched[1]}-${matched[2].padStart(2, '0')}`
}

type PensionSource = {
  /** 实际采用的费款所属期（YYYY-MM）；文件没有所属期列时为空。 */
  period: string
  byIdCard: Map<string, HousingAmount[]>
  names: Map<string, string>
}

/**
 * 基本养老金直接从下载的「人员明细导出」电子表格读，不入库：一年只用一次，文件本身就是那一期。
 */
async function loadPensionSource(filePath: string): Promise<PensionSource> {
  if (!/\.(xls|xlsx)$/i.test(filePath)) throw new Error('请选择人员明细导出的 Excel 文件（.xls / .xlsx）')
  const rawRows = await readWorkbookRows(filePath, getWorksheetByName('人员明细导出'))
  const rows = rawRows.map(normalizeRowKeys)
  if (!rows.some((row) => text(row['证件号码']) && text(row['待遇标准']))) {
    throw new Error('这个文件不像人员明细导出：没有读到「证件号码」「待遇标准」列，无法调整房补。')
  }
  const hasCategory = rows.some((row) => '待遇类别' in row)
  const hasPeriod = rows.some((row) => '费款所属期' in row || '费款所属期起' in row)

  // 待遇类别只认「基本养老金」：表里有这一列就说明可能有多种待遇，不能把职业年金之类混进公式。
  const pensionRows = hasCategory ? rows.filter((row) => text(row['待遇类别']) === PENSION_CATEGORY) : rows
  if (!pensionRows.length) throw new Error(`人员明细导出中没有待遇类别为「${PENSION_CATEGORY}」的行，无法调整房补。`)

  let period = ''
  let selected = pensionRows
  if (hasPeriod) {
    const periodOf = (row: Record<string, unknown>) => normalizePeriodText(row['费款所属期'] ?? row['费款所属期起'])
    const periods = [...new Set(pensionRows.map(periodOf).filter(Boolean))].sort()
    period = periods[periods.length - 1] ?? ''
    if (!period) throw new Error('人员明细导出的费款所属期无法识别，无法确定养老金月份。')
    // 只用最新一期；某人这一期没有数据就跳过，不悄悄退回更早的月份。
    selected = pensionRows.filter((row) => periodOf(row) === period)
  }

  const byIdCard = new Map<string, HousingAmount[]>()
  const names = new Map<string, string>()
  for (const row of selected) {
    const idCard = normalizeIdCard(row['证件号码'])
    if (!idCard) continue
    byIdCard.set(idCard, [...(byIdCard.get(idCard) ?? []), parseHousingAmount(row['待遇标准'])])
    if (!names.has(idCard)) names.set(idCard, text(row['姓名']))
  }
  return { period, byIdCard, names }
}

type Context = Awaited<ReturnType<typeof buildContext>>

async function buildContext(filePath: string) {
  if (!filePath) throw new Error('请选择人员明细导出文件（外网下载的退休人员待遇明细）。')
  // 先认文件：选错文件时直接说清楚，不要先报一句不相干的历史缺失。
  const pension = await loadPensionSource(filePath)
  const currentPeriod = await resolveCurrentSalaryPeriod()
  const basePeriod: SalaryPeriod = { year: currentPeriod.year - 1, month: 12 }
  const baseRows = await loadRetireeHistoryRows(basePeriod)
  if (baseRows === null) {
    throw new Error(
      `历史工资中没有 ${basePeriod.year}年12月，无法取得上年房补基数。请先在「历史工资」页面对 ${basePeriod.year}年12月 执行回补，再调整房补。`
    )
  }
  const retiredRows = await loadRetiredTableRows()
  if (!retiredRows.length) throw new Error('退休工资没有数据，无法调整房补。')

  const baseByIdCard = new Map<string, HousingAmount[]>()
  for (const row of baseRows) baseByIdCard.set(row.idCard, [...(baseByIdCard.get(row.idCard) ?? []), row.housing])
  const retiredByIdCard = new Map<string, RetiredTableRow[]>()
  for (const row of retiredRows) {
    retiredByIdCard.set(row.housingRow.idCard, [...(retiredByIdCard.get(row.housingRow.idCard) ?? []), row])
  }

  const changes: RetireeHousingPreview['changes'] = []
  const skipped: RetireeHousingPreview['skipped'] = []
  let unchanged = 0
  for (const [idCard, rows] of retiredByIdCard) {
    const current = rows[0]
    const decision = decideAnnualHousing({
      previousRecords: baseByIdCard.get(idCard) ?? [],
      pensionRecords: pension.byIdCard.get(idCard) ?? [],
      currentRowCount: rows.length
    })
    if (decision.kind === 'skip') {
      skipped.push({ idCard, name: current.housingRow.name, reason: decision.message })
      continue
    }
    const housing = current.housingRow.housing
    if (housing.state === 'invalid') {
      skipped.push({ idCard, name: current.housingRow.name, reason: `当前住房补贴「${housing.raw}」读不懂，请先更正` })
      continue
    }
    const before = housing.state === 'value' ? housing.value : 0
    if (Math.round(before * 100) === Math.round(decision.target * 100)) {
      unchanged += 1
      continue
    }
    changes.push({
      key: idCard,
      idCard,
      name: current.housingRow.name,
      previousDecember: decision.previousHousing,
      pension: decision.pension,
      current: before,
      target: decision.target,
      flag: decision.target < before ? 'decrease' : 'normal'
    })
  }
  const pensionOnly = [...pension.byIdCard.keys()]
    .filter((idCard) => !retiredByIdCard.has(idCard))
    .map((idCard) => ({ idCard, name: pension.names.get(idCard) ?? '' }))

  // R-GZ-20261014-15：确认键绑定房补现值、核算目标和当前工资期间。
  for (const change of changes) change.key = JSON.stringify([change, currentPeriod, pension.period, retiredByIdCard.get(change.idCard)?.[0]?.id])
  return { pension, basePeriod, changes, skipped, unchanged, pensionOnly, retiredByIdCard, currentPeriod }
}

export async function previewRetireeHousing(input: { filePath: string }): Promise<RetireeHousingPreview> {
  const ctx = await buildContext(input.filePath)
  return {
    filePath: input.filePath,
    fileName: basename(input.filePath),
    basePeriod: `${ctx.basePeriod.year}-12`,
    pensionPeriod: ctx.pension.period,
    changes: ctx.changes,
    unchanged: ctx.unchanged,
    skipped: ctx.skipped,
    pensionOnly: ctx.pensionOnly
  }
}

/**
 * 写入前重新比对：只写仍在差异里的人；已经是目标值的自动不在其中，重复写入不会出错。
 */
export function applyRetireeHousing(input: RetireeHousingApplyInput): Promise<RetireeHousingApplyResult> {
  return withExclusiveBusinessOperation('调整退休房补', () => applyRetireeHousingUnlocked(input))
}

async function applyRetireeHousingUnlocked(input: RetireeHousingApplyInput): Promise<RetireeHousingApplyResult> {
  const ctx = await buildContext(input.filePath)
  const selected = new Set((input.selectedKeys ?? []).map(String))
  const chosen = ctx.changes.filter((change) => selected.has(change.key))
  const housingColumn = findColumnByName(getWorksheetByName(RETIRED), '住房补贴')
  const updates: LoggedRowUpdate[] = []
  for (const change of chosen) {
    const row = ctx.retiredByIdCard.get(change.idCard)?.[0]
    if (!row) continue
    updates.push({ worksheetName: RETIRED, row: { ...row.raw, id: row.id }, after: { [housingColumn]: change.target } })
  }
  const period = ctx.currentPeriod
  await applyLoggedUpdates({
    kind: APPLY_KIND,
    targetName: RETIRED,
    reason: `按人员明细导出 ${basename(input.filePath)} 调整退休房补`,
    meta: { filePath: input.filePath, period, basePeriod: ctx.basePeriod, pensionPeriod: ctx.pension.period },
    updates
  })
  let detailPath = ''
  let detailError = ''
  try {
    detailPath = writeDetailWorkbook(ctx, chosen)
  } catch (error) {
    detailError = error instanceof Error ? error.message : String(error)
  }
  const messages = [
    `已调整 ${updates.length} 人的退休房补并记录操作日志`,
    detailPath
      ? `核算明细已导出：${detailPath}`
      : `核算明细导出失败，但退休房补已经写入，请勿重复执行；失败原因：${detailError}`,
    '追溯差额请按生效月份自行核算，填入退休工资的补发工资；生成月度报表时会自动出退休房补变动文件'
  ]
  const staleCount = selected.size - chosen.length
  if (staleCount > 0) messages.push(`${staleCount} 人勾选的内容已变化或差异已消失，未写入，请重新预览确认`)
  return { updatedRows: updates.length, detailPath, messages }
}

export async function revertLastRetireeHousing(): Promise<RetireeHousingRevertResult> {
  return revertLatestLoggedUpdates({
    applyKind: APPLY_KIND,
    revertKind: REVERT_KIND,
    reason: '撤销退休房补调整',
    emptyMessage: '没有可撤销的房补调整'
  })
}

function writeDetailWorkbook(ctx: Context, chosen: Context['changes']): string {
  const chosenKeys = new Set(chosen.map((change) => change.key))
  const aoa: Array<Array<string | number>> = [
    ['证件号码', '姓名', `上年12月房补（${ctx.basePeriod.year}-12）`, `基本养老金（${ctx.pension.period || '全表'}）`, '调整前房补', '新房补', '月差额', '处理'],
    ...ctx.changes.map((change) => [
      change.idCard,
      change.name,
      change.previousDecember,
      change.pension,
      change.current,
      change.target,
      Math.round((change.target - change.current) * 100) / 100,
      chosenKeys.has(change.key) ? '已写入' : '未勾选'
    ]),
    ...ctx.skipped.map((item) => [item.idCard, item.name, '', '', '', '', '', `跳过：${item.reason}`])
  ]
  const workbook = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(aoa), '退休房补核算')
  const outputPath = getUniqueDataOutputPath(`退休房补核算_${stamp()}.xlsx`)
  XLSX.writeFile(workbook, outputPath)
  return outputPath
}

/** 表头按字段名对齐：去掉空白和必填星号。 */
function normalizeRowKeys(row: Record<string, unknown>): Record<string, unknown> {
  const output: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(row)) output[key.replace(/[\s*＊]/g, '')] = value
  return output
}

function stamp(): string {
  const now = new Date()
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
}

function text(value: unknown): string {
  return value === null || value === undefined ? '' : String(value).trim()
}
