import { developmentCheckedPath } from '../config/developmentIsolation'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import * as XLSX from 'xlsx'

/** Read-only inspection: preserve source evidence; interpretation stays in assessment rules. */
const aliases = {
  name: ['姓名', '人员姓名'],
  identity: ['证件号码', '身份证号', '身份证号码'],
  personalAmount: ['个人应缴费额'],
  unspecifiedAmount: ['应缴费额'],
  rate: ['费率'],
  unitName: ['单位名称', '缴费单位名称'],
  unitCode: ['单位编码', '单位代码'],
  periodStart: ['费款所属期起'],
  periodEnd: ['费款所属期止'],
  item: ['征收项目', '险种'],
  category: ['征收品目'],
  medicalInclusion: ['医疗包含方式', '基本医疗是否包含大额医疗', '医疗是否包含大病']
} as const
type Field = keyof typeof aliases
export type InsuranceRawCell = { column: number; value: string | number | boolean | null; type: string; formula?: string }
export type InsuranceInspectionRow = { rowNumber: number; cells: Partial<Record<Field, InsuranceRawCell[]>>; issues: string[] }
export type InsuranceSheetInspection = {
  sheetName: string
  headerRow: number | null
  columns: Partial<Record<Field, number[]>>
  rows: InsuranceInspectionRow[]
  issues: string[]
}
const normalizeHeader = (value: unknown) => String(value ?? '').replace(/[\s（）()_]/g, '')
const fields = Object.keys(aliases) as Field[]

export function inspectInsuranceAssessmentWorkbook(filePath: string, capturedBytes?: Buffer): {
  status: 'inspection-only'; sha256: string; sheets: InsuranceSheetInspection[]
} {
  const bytes = capturedBytes ?? readFileSync(developmentCheckedPath(filePath))
  const workbook = XLSX.read(bytes, { type: 'buffer', cellFormula: true, cellDates: false })
  const sheets = workbook.SheetNames.map(sheetName => {
    const sheet = workbook.Sheets[sheetName]
    const result: InsuranceSheetInspection = { sheetName, headerRow: null, columns: {}, rows: [], issues: [] }
    if (!sheet['!ref']) { result.issues.push('空工作表'); return result }
    const range = XLSX.utils.decode_range(sheet['!ref'])
    for (let r = range.s.r; r <= Math.min(range.e.r, 19); r++) {
      const columns: Partial<Record<Field, number[]>> = {}
      for (let c = range.s.c; c <= Math.min(range.e.c, 39); c++) {
        const header = normalizeHeader(sheet[XLSX.utils.encode_cell({ r, c })]?.v)
        for (const field of fields) {
          if (aliases[field].some(alias => normalizeHeader(alias) === header)) {
            (columns[field] ??= []).push(c + 1)
          }
        }
      }
      if (columns.name && columns.identity && (columns.personalAmount || columns.unspecifiedAmount)) {
        result.headerRow = r + 1; result.columns = columns
        break
      }
    }
    if (result.headerRow === null) {
      result.issues.push('前20行40列未找到姓名、证件号码和金额列；未按文件名猜测')
      return result
    }
    for (const field of fields) {
      if ((result.columns[field]?.length ?? 0) > 1) result.issues.push('重复列：' + field)
    }
    if (!result.columns.personalAmount) result.issues.push('应缴费额未明确为个人金额，不能直接用于工资扣款')
    if (result.columns.personalAmount && result.columns.unspecifiedAmount) result.issues.push('同时存在个人金额和未明确金额列，保留两列待核查')
    if (!result.columns.periodStart || !result.columns.periodEnd) result.issues.push('缺少明确所属期起止列')
    if (!result.columns.unitName && !result.columns.unitCode) result.issues.push('缺少明确单位列；标题信息尚未解析')
    for (let r = result.headerRow; r <= range.e.r; r++) {
      const row: InsuranceInspectionRow = { rowNumber: r + 1, cells: {}, issues: [] }
      for (const field of fields) {
        const columns = result.columns[field]
        if (!columns) continue
        row.cells[field] = columns.map(column => {
          const cell = sheet[XLSX.utils.encode_cell({ r, c: column - 1 })]
          const value = cell?.v
          const raw: InsuranceRawCell = {
            column, value: typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? value : null,
            type: cell?.t ?? 'blank'
          }
          if (cell?.f) { raw.formula = cell.f; row.issues.push('公式单元格：' + field) }
          if (cell?.t === 'e') row.issues.push('错误单元格：' + field)
          if (field === 'identity' && typeof value === 'number') row.issues.push('数值型证件号码可能丢失精度，需原始文本')
          return raw
        })
      }
      if (!Object.values(row.cells).some(cells => cells.some(cell => cell.value !== null && cell.value !== ''))) continue
      for (const field of ['name', 'identity'] as const) {
        if (!row.cells[field]?.some(cell => cell.value !== null && String(cell.value).trim() !== '')) row.issues.push('缺少：' + field)
      }
      result.rows.push(row)
    }
    if (!result.rows.length) result.issues.push('已识别表头但无数据，不能作为险种完整性证据')
    return result
  })
  return { status: 'inspection-only', sha256: createHash('sha256').update(bytes).digest('hex'), sheets }
}
