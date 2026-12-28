import * as XLSX from 'xlsx'
import { all, getDatabase } from '../../db/connection'
import { getUniqueDataOutputPath } from '../../config/paths'
import { findColumnByName, getWorksheetByName, tableNameOf } from '../worksheetTable'
import { readMonthlyPayrollSettings } from '../monthly-payroll/monthlyPayrollSettings'
import { readUnitSettings } from '../unitSettings'
import { resolveCurrentSalaryPeriod } from '../localSalaryCycle'
import { applyLoggedUpdates, revertLatestLoggedUpdates, type LoggedRowUpdate } from '../loggedFieldUpdates'
import { withExclusiveBusinessOperation } from '../businessOperationGate'
import { checkTownshipAllowance, TOWNSHIP_REMARK } from '../../../shared/townshipAllowanceCheck'
import type {
  TownshipCheckApplyResult,
  TownshipCheckPreview,
  TownshipCheckRevertResult
} from '../../../shared/types'

/**
 * 乡镇补贴核对（规则见 shared/townshipAllowanceCheck.ts）。
 *
 * 什么时候调由用户决定（时间不固定）；程序每年第一次启动时会自动递增乡镇工作年限并重算新标准，
 * 页面据此提示"有多少人需要核对"。
 *   - 本地数据模式：勾选的人写入在职工资「其他一」、备注一写「乡镇补贴」，可撤销；
 *     生成月度报表时对比上月封存，自动出在职变动文件回传一体化；
 *   - 工资表模式：只导出差异清单（农村教师补贴、边远补贴两列分开），照清单改工资表。
 */

const ACTIVE = '在职工资'
const TOWNSHIP = '乡镇补贴'
const APPLY_KIND = 'township-check.apply'
const REVERT_KIND = 'township-check.revert'
const ANNUAL_INCREASE_KEY = 'township_allowance_last_annual_increase_year'

type Row = Record<string, unknown> & { id: number }

async function buildContext() {
  const database = await getDatabase()
  const township = getWorksheetByName(TOWNSHIP)
  const tCol = {
    idCard: findColumnByName(township, '身份证号'),
    name: findColumnByName(township, '姓名'),
    standard: findColumnByName(township, '新标准'),
    status: findColumnByName(township, '人员状态')
  }
  const tableRows = await all<Row>(database, `SELECT * FROM ${tableNameOf(township)} ORDER BY id`)

  const active = getWorksheetByName(ACTIVE)
  const aCol = {
    idCard: findColumnByName(active, '证件号码'),
    name: findColumnByName(active, '姓名'),
    batch: findColumnByName(active, '工资批次编码'),
    otherOne: findColumnByName(active, '其他一'),
    remark1: findColumnByName(active, '备注一')
  }
  const activeRows = (await all<Row>(database, `SELECT * FROM ${tableNameOf(active)} ORDER BY id`)).filter(
    (row) => String(row[aCol.batch] ?? '').trim() === '001'
  )
  const rowByIdCard = new Map<string, Row>()
  const duplicateIdCards = new Set<string>()
  const duplicateLabels = new Map<string, string>()
  for (const row of activeRows) {
    const idCard = normalizeIdCard(row[aCol.idCard])
    if (!idCard) continue
    if (rowByIdCard.has(idCard)) {
      duplicateIdCards.add(idCard)
      duplicateLabels.set(idCard, `${text(row[aCol.name]) || '未填姓名'}（${idCard}）`)
    } else {
      rowByIdCard.set(idCard, row)
    }
  }
  for (const idCard of duplicateIdCards) rowByIdCard.delete(idCard)

  const settings = await readMonthlyPayrollSettings()
  const result = checkTownshipAllowance({
    table: tableRows.map((row) => ({
      idCard: normalizeIdCard(row[tCol.idCard]),
      name: text(row[tCol.name]),
      newStandard: numberOrNull(row[tCol.standard]),
      status: text(row[tCol.status])
    })),
    active: activeRows
      .map((row) => ({
        idCard: normalizeIdCard(row[aCol.idCard]),
        name: text(row[aCol.name]),
        otherOne: numberOrNull(row[aCol.otherOne]) ?? 0,
        remark1: text(row[aCol.remark1])
      }))
      .filter((row) => row.idCard && !duplicateIdCards.has(row.idCard)),
    remoteStandard: settings.remoteTownshipAllowance
  })
  if (duplicateIdCards.size > 0) {
    result.warnings.push(`在职工资（001批次）存在重复证件号码，已跳过核对与写入：${[...duplicateLabels.values()].join('、')}`)
  }
  const increase = await all<{ value: string | null }>(database, 'SELECT value FROM app_settings WHERE key = ?', [ANNUAL_INCREASE_KEY])
  const period = await resolveCurrentSalaryPeriod()
  const unit = await readUnitSettings()
  const unitKey = `${String(unit.unitImportCode ?? '').trim()}|${String(unit.unitFullName ?? '').trim()}`
  // R-GZ-20261014-15：不能把旧勾选套在变化后的补贴金额、跨期、切换模式或跨单位上。
  for (const change of result.changes) {
    change.key = JSON.stringify([change, period, settings.dataSourceMode, rowByIdCard.get(change.idCard)?.id, unitKey])
  }
  return {
    period,
    result,
    aCol,
    rowByIdCard,
    mode: settings.dataSourceMode,
    remoteStandard: settings.remoteTownshipAllowance,
    tableCount: tableRows.length,
    lastIncreaseYear: Number(increase[0]?.value ?? 0) || null
  }
}

export async function previewTownshipCheck(): Promise<TownshipCheckPreview> {
  const ctx = await buildContext()
  return {
    mode: ctx.mode,
    remoteStandard: ctx.remoteStandard,
    tableCount: ctx.tableCount,
    lastIncreaseYear: ctx.lastIncreaseYear,
    changes: ctx.result.changes,
    tableOnly: ctx.result.tableOnly,
    warnings: ctx.result.warnings
  }
}

/** 写入前重新比对：只写仍然存在的差异，避免照着过期的预览改。 */
export function applyTownshipCheck(input: { selectedKeys: string[] }): Promise<TownshipCheckApplyResult> {
  return withExclusiveBusinessOperation('写入乡镇补贴核对结果', () => applyTownshipCheckUnlocked(input))
}

async function applyTownshipCheckUnlocked(input: { selectedKeys: string[] }): Promise<TownshipCheckApplyResult> {
  const ctx = await buildContext()
  const selected = new Set((input.selectedKeys ?? []).map(String))
  const chosen = ctx.result.changes.filter((change) => selected.has(change.key))
  const staleCount = selected.size - chosen.length
  const messages: string[] = []

  if (ctx.mode !== 'integrated') {
    if (chosen.length === 0) {
      messages.push(
        selected.size === 0
          ? '未勾选要导出的乡镇补贴差异，未导出'
          : `${staleCount} 人勾选的内容已变化、差异已消失或单位/期间/模式已切换，未导出，请重新预览确认`
      )
      return { mode: ctx.mode, updatedRows: 0, messages }
    }
    const exportPath = writeDiffWorkbook(chosen)
    messages.push(`当前是工资表模式，本地在职工资未改动。已按有效勾选导出 ${chosen.length} 人的差异清单：${exportPath}`)
    messages.push('请照清单修改工资表的「农村教师补贴」「边远补贴」两列，预处理时会写回本地并生成工资导入文件')
    if (staleCount > 0) messages.push(`另有 ${staleCount} 人勾选的内容已变化或差异已消失，未导出，请重新预览确认`)
    return { mode: ctx.mode, updatedRows: 0, exportPath, messages }
  }

  const updates: LoggedRowUpdate[] = []
  for (const change of chosen) {
    const row = ctx.rowByIdCard.get(change.idCard)
    if (!row) continue
    updates.push({
      worksheetName: ACTIVE,
      row,
      after: {
        [ctx.aCol.otherOne]: change.expected,
        [ctx.aCol.remark1]: change.expected > 0 ? TOWNSHIP_REMARK : ''
      }
    })
  }
  if (updates.length === 0) {
    messages.push(
      selected.size === 0
        ? '未勾选要写入的乡镇补贴差异，本地在职工资未改动'
        : `${staleCount} 人勾选的内容已变化、差异已消失或单位/期间/模式已切换，未写入，请重新预览确认`
    )
    return { mode: ctx.mode, updatedRows: 0, messages }
  }
  const period = ctx.period
  await applyLoggedUpdates({
    kind: APPLY_KIND,
    targetName: ACTIVE,
    reason: '按乡镇补贴核对结果更新在职工资其他一',
    meta: { period, remoteStandard: ctx.remoteStandard },
    updates
  })
  messages.push(`已更新在职工资 ${updates.length} 人的其他一（乡镇补贴 + 边远补贴）`)
  messages.push('生成月度报表时会对比上月封存，自动出在职变动文件；如需追溯补发，请自行算好填入补发工资')
  if (staleCount > 0) messages.push(`${staleCount} 人勾选的内容已变化或差异已消失，未写入，请重新预览确认`)
  return { mode: ctx.mode, updatedRows: updates.length, messages }
}

export async function revertLastTownshipCheck(): Promise<TownshipCheckRevertResult> {
  return revertLatestLoggedUpdates({
    applyKind: APPLY_KIND,
    revertKind: REVERT_KIND,
    reason: '撤销乡镇补贴核对写入',
    emptyMessage: '没有可撤销的乡镇补贴写入'
  })
}

function writeDiffWorkbook(changes: TownshipCheckPreview['changes']): string {
  const flagText = { normal: '', decrease: '应发低于现发', zeroing: '应发为 0' } as const
  const aoa = [
    ['身份证号', '姓名', '农村教师补贴（应发）', '边远补贴（应发）', '现发合计（其他一）', '应发合计', '差额', '说明'],
    ...changes.map((change) => [
      change.idCard,
      change.name,
      change.township,
      change.remote,
      change.current,
      change.expected,
      Math.round((change.expected - change.current) * 100) / 100,
      [flagText[change.flag], change.notInTable ? '乡镇补贴表里没有此人' : ''].filter(Boolean).join('；')
    ])
  ]
  const workbook = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(aoa), '乡镇补贴差异')
  const outputPath = getUniqueDataOutputPath(`乡镇补贴差异_${stamp()}.xlsx`)
  XLSX.writeFile(workbook, outputPath)
  return outputPath
}

function stamp(): string {
  const now = new Date()
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
}

function normalizeIdCard(value: unknown): string {
  return String(value ?? '').replace(/[\s,]/g, '').toUpperCase()
}

function text(value: unknown): string {
  return value === null || value === undefined ? '' : String(value).trim()
}

function numberOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null
  const parsed = Number(String(value).replace(/,/g, '').trim())
  return Number.isFinite(parsed) ? parsed : null
}
