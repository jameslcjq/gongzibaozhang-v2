import { readPayrollDeductionClassifications, classifiedInsuranceForPerson, insuranceArrearsTotal, splitClassifiedDeduction, emptyInsuranceArrears, addInsuranceArrears } from './payrollDeductionClassification'
/**
 * 工资报账取数层。
 *
 * **这里的读取函数一律不吞异常。** 它们喂的是报账报表和补发推送文件：读失败时
 * 返回 0 / 空数组，界面上看到的是"这个月住房补贴 0 元""这批人没有补发"，和真的
 * 没有数据长得一模一样，操作员没有任何机会发现。宁可整张报表生成失败并把原始
 * 错误抛到面前，也不要印出一张静默算错的账。
 *
 * 唯一的例外是 runDetailImports：明细入库是旁路留痕，失败不该拦住报账主流程，
 * 因此那里保留 try/catch 并打日志。
 */
import { all, getDatabase } from '../../db/connection'
import { getWorksheetLocalColumns } from '../../db/schema'
import { readUnitSettings } from '../unitSettings'
import { getWorksheetByName, tableNameOf } from '../worksheetTable'
import type { MonthlyPayrollWorkflowInput } from '../../../shared/types'
import {
  importHousingFundDetail,
  importSocialSecurityDetail,
  importTaxDetail,
  type HousingFundDetailRow
} from './detailImport'
import { loadIntegratedRows, type IntegratedTablesSnapshot } from './integratedPayroll'
import { sumLatestAmountByBatch } from './batchTotals'
import { readMonthlyPayrollSettings } from './monthlyPayrollSettings'
import { resolvePayrollPeriod } from './monthlyPayrollRuns'
import {
  addBackpayAdjustment,
  addSignedBackpayAdjustment,
  createBackpayAdjustmentRow,
  hasBackpayAdjustments
} from './backpayAdjustmentRows'
export { RETIRED_BACKPAY_COLUMNS } from './retiredBackpaySheet'
import type {
  IntegratedActiveAggregates,
  IntegratedSimpleAggregates,
  PersonalInsuranceTotals,
  RetiredHousingPerson,
  RetiredSummary,
  SalarySummary
} from './monthlyPayrollTypes'
import {
  isValidIdCard,
  num,
  roundMoney,
  text
} from './monthlyPayrollUtils'

export const UNSUPPORTED_EXTENDED_ACTIVE_PAY_FIELDS = [
  '绩效工资',
  '工作性津贴',
  '特岗性津补贴',
  '基础绩效奖',
  '其他二',
  '其他三'
] as const

const integratedActivePayableFields = [
  '岗位工资',
  '薪级工资',
  '岗位津贴',
  '生活补贴',
  '绩效工资',
  '工作性津贴',
  '教（工）龄补贴',
  '特岗性津补贴',
  '交通费',
  '公车补贴',
  '住房补贴',
  '基础绩效奖',
  '补发工资',
  '其他一',
  '其他二',
  '其他三'
]

const emptyRetiredSummary = (): RetiredSummary => ({
  count: 0,
  housing: 0,
  payable: 0,
  actualPay: 0
})

/**
 * 退休工资的人员行：与在职链路同口径，按 (证件号码, 工资批次编码) 去重后再按人合并金额。
 *
 * 以前这里自己写了一遍"按证件号码取 max(id)"，一人多批次时会整行丢掉一条——而导入侧
 * (excelImport 的 worksheetPartitionFieldNames) 明确给退休工资也配了工资批次编码分区，
 * 就是预期一人可能有多批次的。两边口径必须是同一份，所以统一走 loadIntegratedRows。
 */
async function loadRetiredPeopleRows(
  snapshot?: IntegratedTablesSnapshot
): Promise<Array<{ idCard: string; name: string; values: Record<string, unknown> }>> {
  const rows = await loadIntegratedRows('退休工资', {}, snapshot)
  // 与 loadIntegratedSimpleAggregates('退休工资') 同口径：保留 15 位老身份证或离休证号等非空有效证件人员，避免退休房补附表与凭证差人差钱。
  return rows.filter((row) => Boolean(text(row.idCard)) && !/^(无|-|—|null|undefined)$/i.test(text(row.idCard)))
}

export async function loadRetiredSummary(snapshot?: IntegratedTablesSnapshot): Promise<RetiredSummary> {
  const worksheet = getWorksheetByName('退休工资')
  const fieldNames = new Set(getWorksheetLocalColumns(worksheet).map((column) => column.field.name))
  if (!fieldNames.has('住房补贴') && !fieldNames.has('应发工资小计')) return emptyRetiredSummary()

  const people = await loadRetiredPeopleRows(snapshot)
  const sumField = (name: string): number =>
    fieldNames.has(name) ? people.reduce((sum, row) => sum + num(row.values[name]), 0) : 0
  const housing = roundMoney(sumField('住房补贴'))
  const backpay = roundMoney(sumField('补发工资'))
  const otherOne = roundMoney(sumField('其他一'))
  const payable = fieldNames.has('应发工资小计')
    ? roundMoney(sumField('应发工资小计'))
    : roundMoney(housing + backpay + otherOne)
  const actualPay = fieldNames.has('实发合计')
    ? roundMoney(sumField('实发合计'))
    : roundMoney(payable - sumField('代扣工资'))
  return { count: people.length, housing, payable, actualPay }
}

export async function loadRetiredHousingDetails(snapshot?: IntegratedTablesSnapshot): Promise<RetiredHousingPerson[]> {
  const worksheet = getWorksheetByName('退休工资')
  const fieldNames = new Set(getWorksheetLocalColumns(worksheet).map((column) => column.field.name))
  if (!fieldNames.has('住房补贴')) return []

  const people = await loadRetiredPeopleRows(snapshot)
  const valueOf = (values: Record<string, unknown>, name: string): number =>
    fieldNames.has(name) ? num(values[name]) : 0
  return people.map((row) => {
    const housing = roundMoney(valueOf(row.values, '住房补贴'))
    const backpay = roundMoney(valueOf(row.values, '补发工资'))
    const payable = roundMoney(
      fieldNames.has('应发工资小计')
        ? valueOf(row.values, '应发工资小计')
        : valueOf(row.values, '住房补贴') + valueOf(row.values, '补发工资') + valueOf(row.values, '其他一')
    )
    const deduction = valueOf(row.values, '代扣工资')
    return {
      name: row.name,
      idCard: row.idCard,
      unitName: text(row.values['单位名称']),
      housing,
      backpay,
      payable,
      actualPay: fieldNames.has('实发合计')
        ? roundMoney(valueOf(row.values, '实发合计'))
        : roundMoney(payable - deduction)
    }
  })
}

export async function loadIntegratedActiveHousingFund(snapshot?: IntegratedTablesSnapshot): Promise<number> {
  const rows = await loadIntegratedRows('在职工资', {}, snapshot)
  return roundMoney(rows.reduce((sum, row) => sum + num(row.values['公积金']), 0))
}

// 002 数币批次的交通费合计：有数字币卡的人员交通费走 002 批次，
// 额度匹配只处理 001 批次，前置校验时需从实发合计里扣掉这部分。
export async function loadTraffic002Total(snapshot?: IntegratedTablesSnapshot): Promise<number> {
  const rows = await loadIntegratedRows('在职工资', { batchCode: '002' }, snapshot)
  return roundMoney(rows.reduce((sum, row) => sum + num(row.values['交通费']), 0))
}

// A4 批次预检：在职工资「实发合计」按工资批次编码逐批次汇总（每行按实际批次归集，
// 不做任何"交通费固定归 002"之类的假设）。用于额度匹配前置校验的批次交叉核对。
export async function loadActiveActualPayTotalsByBatch(): Promise<Record<string, number>> {
  const worksheet = getWorksheetByName('在职工资')
  const columns = getWorksheetLocalColumns(worksheet)
  const idColumn = columns.find((column) => column.field.name === '证件号码')?.columnName
  const batchColumn = columns.find((column) => column.field.name === '工资批次编码')?.columnName
  const actualColumn = columns.find((column) => column.field.name === '实发合计')?.columnName
  if (!idColumn || !actualColumn) return {}
  const database = await getDatabase()
  const rows = await all<Record<string, unknown>>(
    database,
    `SELECT * FROM ${tableNameOf(worksheet)}`
  )
  return sumLatestAmountByBatch(rows, idColumn, batchColumn, actualColumn)
}

export async function loadIntegratedActiveAggregates(
  options: { batchCode?: string } = {},
  snapshot?: IntegratedTablesSnapshot
): Promise<IntegratedActiveAggregates> {
  const rows = await loadIntegratedRows('在职工资', options, snapshot)
  const { taxField } = await readMonthlyPayrollSettings()
  const classifications = await readPayrollDeductionClassifications()
  const insuranceArrears = emptyInsuranceArrears()
  for (const row of rows) addInsuranceArrears(insuranceArrears, classifiedInsuranceForPerson(classifications, row.idCard, options.batchCode))
  const sumField = (name: string): number =>
    rows.reduce((sum, row) => sum + num(row.values[name]), 0)
  return {
    insuranceArrears,
    deductionClassifications: classifications,
    count: rows.length,
    基本工资: roundMoney(sumField('岗位工资') + sumField('薪级工资')),
    教龄津贴: roundMoney(sumField('教（工）龄补贴')),
    其他一: roundMoney(sumField('其他一')),
    住房补贴: roundMoney(sumField('住房补贴')),
    基础性绩效: roundMoney(sumField('岗位津贴') + sumField('生活补贴')),
    交通补贴: roundMoney(sumField('交通费') + sumField('公车补贴')),
    绩效工资: roundMoney(sumField('绩效工资')),
    工作性津贴: roundMoney(sumField('工作性津贴')),
    特岗性津补贴: roundMoney(sumField('特岗性津补贴')),
    基础绩效奖: roundMoney(sumField('基础绩效奖')),
    补发工资: roundMoney(sumField('补发工资')),
    其他二: roundMoney(sumField('其他二')),
    其他三: roundMoney(sumField('其他三')),
    unsupportedExtendedPayItems: UNSUPPORTED_EXTENDED_ACTIVE_PAY_FIELDS
      .map((fieldName) => {
        const count = rows.filter((row) => Math.abs(num(row.values[fieldName])) >= 0.005).length
        const total = roundMoney(sumField(fieldName))
        return { fieldName, count, total }
      })
      .filter((item) => item.count > 0 || Math.abs(item.total) >= 0.005),
    应发工资: roundMoney(
      integratedActivePayableFields.reduce((sum, name) => sum + sumField(name), 0)
    ),
    个税: splitClassifiedDeduction(roundMoney(sumField(taxField)), insuranceArrearsTotal(insuranceArrears)).tax,
    实发合计: roundMoney(sumField('实发合计')),
    养老保险: roundMoney(sumField('养老保险缴费')),
    职业年金: roundMoney(sumField('职业年金缴费')),
    医疗保险: roundMoney(sumField('医疗保险')),
    失业保险: roundMoney(sumField('失业保险')),
    公积金: roundMoney(sumField('公积金')),
    五险一金合计: roundMoney(
      sumField('养老保险缴费') +
        sumField('职业年金缴费') +
        sumField('医疗保险') +
        sumField('失业保险') +
        sumField('公积金')
    ),
    支出合计: roundMoney(sumField('支出一') + sumField('支出二') + sumField('支出三'))
  }
}

/**
 * 补发行的业务年度/月份取本次报账期间，不取电脑日期：跨月生成、或者三张表已经前滚时，
 * 电脑日期会把补发记到错误的月份。
 */
export async function loadIntegratedActiveBackpayRows(
  period: { year: number; month: number },
  snapshot?: IntegratedTablesSnapshot
): Promise<Array<Array<string | number>>> {
  const rows = await loadIntegratedRows('在职工资', {}, snapshot)
  const { taxField } = await readMonthlyPayrollSettings()
  const { year, month } = period
  const classifications = await readPayrollDeductionClassifications()
  return rows
    .filter((row) => {
      const backpay = num(row.values['补发工资'])
      const tax = num(row.values[taxField])
      return backpay !== 0 || tax !== 0
    })
    .map((row) => {
      const out = createBackpayAdjustmentRow(row.idCard, row.name, year, month)
      addSignedBackpayAdjustment(
        out,
        num(row.values['补发工资']),
        'basicIncrease',
        'basicDeduction'
      )
      const insurance = insuranceArrearsTotal(classifiedInsuranceForPerson(classifications, row.idCard))
      const { tax } = splitClassifiedDeduction(roundMoney(num(row.values[taxField])), insurance)
      addBackpayAdjustment(out, 'taxDeduction', -tax)
      addBackpayAdjustment(out, 'insuranceArrears', -insurance)
      return out
    })
    .filter(hasBackpayAdjustments)
}

export type RetiredBackpayRowsResult = {
  rows: Array<Array<string | number>>
  warnings: string[]
}

/**
 * 退休补发：按退休 8 列模板生成，金额填在「住房补贴」列。
 *
 * 业务前提（方案第六节）：退休人员的补发只有房补差额这一种。本地「补发工资」只是合计，
 * 看不出补的是哪一项，所以这条前提写死在这里，界面也会照实提示。负数补发在 8 列模板里
 * 没有补扣列，原样填负数并提醒核实一体化是否接受。
 *
 * 工资类别认不出的行不写进文件（不默认成事业退休），交人工处理。
 */
export async function loadIntegratedRetiredBackpayRows(
  period: { year: number; month: number },
  snapshot?: IntegratedTablesSnapshot
): Promise<RetiredBackpayRowsResult> {
  const rows = await loadIntegratedRows('退休工资', {}, snapshot)
  const output: Array<Array<string | number>> = []
  const unknownCategory: string[] = []
  const negative: string[] = []
  for (const row of rows) {
    const amount = roundMoney(num(row.values['补发工资']))
    if (amount === 0) continue
    const category = retiredSalaryType(row.values)
    if (!category) {
      unknownCategory.push(row.name || row.idCard)
      continue
    }
    if (amount < 0) negative.push(row.name || row.idCard)
    output.push([row.idCard, period.month, row.name, category, period.year, amount, '', ''])
  }
  const warnings = [
    unknownCategory.length
      ? `退休补发：${unknownCategory.join('、')} 的工资类别无法识别为行政/事业退休或离休，未写入退休补发文件，请人工处理`
      : '',
    negative.length
      ? `退休补发：${negative.join('、')} 的补发为负数，已按负数写入住房补贴列；首次导入请在一体化里核对负数是否被正确接受`
      : ''
  ].filter(Boolean)
  return { rows: output, warnings }
}

function retiredSalaryType(values: Record<string, string | number>): string {
  const name = text(values['工资类别名称'])
  if (/行政离休/.test(name)) return '行政离休'
  if (/行政退休/.test(name)) return '行政退休'
  if (/事业离休/.test(name)) return '事业离休'
  if (/事业退休/.test(name)) return '事业退休'

  const code = text(values['工资类别编码']).replace(/\D/g, '')
  if (code === '003') return '行政离休'
  if (code === '004') return '行政退休'
  if (code === '005') return '事业离休'
  if (code === '006') return '事业退休'
  return ''
}

export async function loadIntegratedSimpleAggregates(
  worksheetName: '退休工资' | '其他工资',
  snapshot?: IntegratedTablesSnapshot
): Promise<IntegratedSimpleAggregates> {
  const rows = await loadIntegratedRows(worksheetName, {}, snapshot)
  const sumField = (name: string): number =>
    rows.reduce((sum, row) => sum + num(row.values[name]), 0)
  return {
    count: rows.length,
    住房补贴: roundMoney(sumField('住房补贴')),
    补发工资: roundMoney(sumField('补发工资')),
    应发工资小计: roundMoney(sumField('应发工资小计')),
    实发合计: roundMoney(sumField('实发合计'))
  }
}

export async function runDetailImports(
  input: MonthlyPayrollWorkflowInput,
  salary: SalarySummary | undefined
): Promise<void> {
  const unit = await readUnitSettings()
  const unitCode = text(unit.unitImportCode)
  const unitName = text(unit.unitFullName)

  if (input.socialSecurityWorkbookPath) {
    try {
      await importSocialSecurityDetail(input.socialSecurityWorkbookPath, unitCode, unitName)
    } catch (error) {
      console.warn('社保明细入库失败：', error)
    }
  }
  if (input.taxWorkbookPath) {
    try {
      await importTaxDetail(input.taxWorkbookPath, unitCode, unitName)
    } catch (error) {
      console.warn('个税明细入库失败：', error)
    }
  }
  if (salary && input.salaryWorkbookPath) {
    try {
      const period = resolvePayrollPeriod(input)
      const detailRows: HousingFundDetailRow[] = salary.activePeople
        .filter((person) => person.idCard)
        .map((person) => ({
          idCard: person.idCard,
          name: person.name,
          personal: num(person.values['公积金']),
          unitAmount: num(person.values['公积金'])
        }))
      await importHousingFundDetail(
        detailRows,
        period.year,
        period.month,
        unitCode,
        unitName,
        input.salaryWorkbookPath ? input.salaryWorkbookPath.split(/[/\\]/).pop() ?? '' : ''
      )
    } catch (error) {
      console.warn('公积金明细入库失败：', error)
    }
  }
}

export async function loadIntegratedActivePersonalInsuranceTotals(snapshot?: IntegratedTablesSnapshot): Promise<PersonalInsuranceTotals> {
  const rows = await loadIntegratedRows('在职工资', {}, snapshot)
  return personalInsuranceTotals({
    pension: rows.reduce((sum, row) => sum + num(row.values['养老保险缴费']), 0),
    annuity: rows.reduce((sum, row) => sum + num(row.values['职业年金缴费']), 0),
    medical: rows.reduce((sum, row) => sum + num(row.values['医疗保险']), 0),
    unemployment: rows.reduce((sum, row) => sum + num(row.values['失业保险']), 0),
    housing: rows.reduce((sum, row) => sum + num(row.values['公积金']), 0)
  })
}

function personalInsuranceTotals(
  values: Omit<PersonalInsuranceTotals, 'total'>
): PersonalInsuranceTotals {
  const pension = roundMoney(values.pension)
  const annuity = roundMoney(values.annuity)
  const medical = roundMoney(values.medical)
  const unemployment = roundMoney(values.unemployment)
  const housing = roundMoney(values.housing)
  return {
    pension,
    annuity,
    medical,
    unemployment,
    housing,
    total: roundMoney(pension + annuity + medical + unemployment + housing)
  }
}
