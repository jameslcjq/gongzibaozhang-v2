import { diffRetireeHousing, resolveRetireeCategory, type RetireeHousingChange } from '../../../shared/retireeHousing'
import type { SalaryPeriod } from '../../../shared/salaryPeriod'
import type { MonthlyPayrollReportSheet } from '../../../shared/types'
import { loadRetireeHistoryRows, toRetiredTableRows, type RetiredTableRow } from '../housing-subsidy/retireeHousingData'
import type { SalaryImportWorkbookSheet } from './salaryImportWorkbook'
import { text } from './monthlyPayrollUtils'

/**
 * 退休房补变动文件（方案第五节）。
 *
 * 格式照一体化原始样例 `工资-019036-事业退休-*.xls`：工作表名是工资类别编码（006 等），
 * 20 列表头与本地「退休工资」字段一致，另附 单位 / 工资类别 / 工资批次 / 备注一 4 张参照表。
 * 只填住房补贴；其余金额列留空——用户确认留空的列一体化不修改。清零时明确写数值 0。
 *
 * 比较基准是上月封存。封存只证明本地认可过，不证明一体化收到了；推没推成功另由推送记录提醒。
 */

export const RETIRED_IMPORT_HEADERS = [
  '单位编码',
  '单位名称',
  '工资类别编码',
  '工资类别名称',
  '业务年度',
  '月份',
  '姓名',
  '证件号码',
  '工资批次编码',
  '工资批次名称',
  '内设部门编码',
  '内设部门名称',
  '住房补贴',
  '补发工资',
  '其他一',
  '应发工资小计',
  '代扣工资',
  '实发合计',
  '备注一',
  '备注'
] as const

const RETIRED_REMARK_OPTIONS = [
  '车补',
  '取暖补助',
  '出勤补助',
  '山区补助',
  '地区差别补助',
  '乡镇补贴',
  '高龄护工费',
  '教龄津贴（事业）',
  '特级教师津贴（事业）',
  '回民补贴',
  '清真食品补贴'
]

export const RETIREE_CHANGE_SHEET_NAME = '退休房补变动'

export type RetireeHousingChangeResult = {
  /** 写成 .xls 的素材；为空表示本月没有要回传的变动。 */
  workbookSheets: SalaryImportWorkbookSheet[]
  /** 报表里展示的明细（也参与报表指纹）。 */
  reportSheet: MonthlyPayrollReportSheet | null
  warnings: string[]
  /** 上月没有封存，无法判断——不能当"无变化"。 */
  baselineMissing: boolean
}

export async function buildRetireeHousingChangeFile(input: {
  period: SalaryPeriod
  retiredRawRows: Record<string, unknown>[]
  unit: { unitImportCode: string; unitFullName: string }
}): Promise<RetireeHousingChangeResult> {
  const current = toRetiredTableRows(input.retiredRawRows)
  if (!current.length) {
    return { workbookSheets: [], reportSheet: null, warnings: [], baselineMissing: false }
  }
  const previousPeriod = previousSalaryPeriod(input.period)
  const previous = await loadRetireeHistoryRows(previousPeriod)
  const diff = diffRetireeHousing({ current: current.map((row) => row.housingRow), previous })
  return assembleRetireeHousingChangeFile({ ...input, current, previousPeriod, diff })
}

/** 纯组装：与取数分开，便于单测覆盖格式与分组。 */
export function assembleRetireeHousingChangeFile(input: {
  period: SalaryPeriod
  previousPeriod: SalaryPeriod
  current: RetiredTableRow[]
  diff: ReturnType<typeof diffRetireeHousing>
  unit: { unitImportCode: string; unitFullName: string }
}): RetireeHousingChangeResult {
  const { diff, previousPeriod } = input
  const previousLabel = `${previousPeriod.year}年${previousPeriod.month}月`
  const warnings: string[] = []
  if (diff.baselineMissing) {
    warnings.push(
      `退休房补变动：历史工资中没有 ${previousLabel} 的封存，无法判断住房补贴是否变化，本次回传尚未完成，请人工核实（不是"无变化"）`
    )
    return { workbookSheets: [], reportSheet: null, warnings, baselineMissing: true }
  }
  if (diff.invalidCurrent.length) {
    warnings.push(`退休房补变动：${names(diff.invalidCurrent)} 的住房补贴为空或无法识别，未生成变动行，请核实`)
  }
  if (diff.unresolvedPrevious.length) {
    warnings.push(`退休房补变动：${names(diff.unresolvedPrevious)} 在 ${previousLabel} 封存中记录不唯一或金额无法识别，无法比较，请人工核实`)
  }

  const rowByIdCard = new Map<string, RetiredTableRow>()
  for (const row of input.current) rowByIdCard.set(row.housingRow.idCard, row)

  // 按工资类别分工作表；同一类别出现多个批次就停止该类别，避免不同批次混在一起。
  const groups = new Map<string, { code: string; name: string; changes: RetireeHousingChange[] }>()
  const unknownCategory: string[] = []
  for (const change of diff.changes) {
    const category = resolveRetireeCategory(change.row.categoryCode, change.row.categoryName)
    if (!category.code) {
      unknownCategory.push(change.row.name || change.row.idCard)
      continue
    }
    const group = groups.get(category.code) ?? { code: category.code, name: category.name, changes: [] }
    group.changes.push(change)
    groups.set(category.code, group)
  }
  if (unknownCategory.length) {
    warnings.push(`退休房补变动：${unknownCategory.join('、')} 的工资类别无法识别为行政/事业退休或离休，未生成变动行，请人工处理`)
  }

  const dataSheets: SalaryImportWorkbookSheet[] = []
  const reportRows: Array<Array<string | number>> = []
  for (const group of [...groups.values()].sort((left, right) => left.code.localeCompare(right.code))) {
    const batches = new Set(group.changes.map((change) => change.row.batchCode || '001'))
    if (batches.size > 1) {
      warnings.push(
        `退休房补变动：${group.name}（${group.code}）的变动人员分属 ${[...batches].join('、')} 多个工资批次，无法确定目标批次，未生成该类别文件，请人工处理`
      )
      continue
    }
    const aoa: Array<Array<string | number>> = [[...RETIRED_IMPORT_HEADERS]]
    for (const change of group.changes) {
      const fields = rowByIdCard.get(change.row.idCard)?.fields ?? {}
      aoa.push([
        text(fields['单位编码']) || text(input.unit.unitImportCode),
        text(fields['单位名称']) || text(input.unit.unitFullName),
        group.code,
        group.name,
        input.period.year,
        input.period.month,
        change.row.name,
        change.row.idCard,
        text(fields['工资批次编码']) || '001',
        text(fields['工资批次名称']) || '工资',
        text(fields['内设部门编码']),
        text(fields['内设部门名称']),
        // 清零也要写出数值 0，留空在一体化里表示"不修改"。
        change.current,
        '',
        '',
        '',
        '',
        '',
        '',
        ''
      ])
      reportRows.push([
        reportRows.length + 1,
        change.row.name,
        change.row.idCard,
        group.name,
        change.previous,
        change.current,
        change.current === 0 ? '清零' : change.previous === 0 ? '首次核定或新增' : '调整'
      ])
    }
    dataSheets.push({ name: group.code, aoa })
  }

  if (!dataSheets.length) {
    return { workbookSheets: [], reportSheet: null, warnings, baselineMissing: false }
  }
  const unitName = text(input.current[0]?.fields['单位名称']) || text(input.unit.unitFullName)
  return {
    workbookSheets: [...dataSheets, ...retiredLookupSheets(unitName)],
    reportSheet: {
      name: RETIREE_CHANGE_SHEET_NAME,
      columns: ['序号', '姓名', '证件号码', '工资类别', `${previousLabel}住房补贴`, '本月住房补贴', '说明'],
      rows: reportRows
    },
    warnings,
    baselineMissing: false
  }
}

function retiredLookupSheets(unitName: string): SalaryImportWorkbookSheet[] {
  const column = (values: string[]) => values.map((value) => [value])
  return [
    { name: '单位', aoa: column([unitName].filter(Boolean)) },
    { name: '工资类别', aoa: column(['行政', '事业', '行政离休', '行政退休', '事业离休', '事业退休', '司法']) },
    { name: '工资批次', aoa: column(['工资', '数币']) },
    { name: '备注一', aoa: column(RETIRED_REMARK_OPTIONS) }
  ]
}


export function previousSalaryPeriod(period: SalaryPeriod): SalaryPeriod {
  return period.month === 1 ? { year: period.year - 1, month: 12 } : { year: period.year, month: period.month - 1 }
}

function names(rows: Array<{ name: string; idCard: string }>): string {
  const list = rows.map((row) => row.name || row.idCard)
  return list.length > 8 ? `${list.slice(0, 8).join('、')} 等 ${list.length} 人` : list.join('、')
}
