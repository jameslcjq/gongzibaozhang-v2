import assert from 'node:assert/strict'
import type { UnitSettings } from '../src/shared/types'
import {
  buildInsuranceVoucherUsage,
  buildSalaryVoucherUsage,
  buildVoucherSheet,
  toChineseRmb
} from '../src/main/services/monthly-payroll/voucherSheet'

const unit: UnitSettings = {
  unitFullName: '测试单位',
  unitImportCode: '001',
  schoolLevel: '小学教育',
  functionCode: '2050202',
  retiredFunctionCode: '2080502',
  retiredFunctionName: '事业单位离退休',
  budgetActiveCode: '001001',
  budgetRetiredCode: '001002',
  socialPayeeName: '',
  socialPayeeBank: '',
  socialPayeeAccount: '',
  taxPayeeSameAsSocial: true,
  taxPayeeName: '',
  taxPayeeBank: '',
  taxPayeeAccount: '',
  housingPayeeName: '',
  housingPayeeBank: '',
  housingPayeeAccount: ''
}

const sheet = buildVoucherSheet(
  {
    unit,
    today: new Date('2026-06-09T00:00:00'),
    active: {
      养老保险: 100,
      职业年金: 50,
      医保大病统筹: 70,
      失业保险: 10,
      住房公积金: 30,
      个税: 40,
      五险一金: 300
    },
    activeTax: 40,
    actualPay: 1460,
    // 基本工资是扣完个人代扣（含个税 40）后的净额：应发基础 1260 - 代扣 300
    basicActual: 960,
    teachingAge: 20,
    ruralTotal: 0,
    housing: 80,
    performance: 400,
    traffic: 0,
    survivorTotal: 0,
    retiredHousing: 0,
    salaryReimburseTotal: 0,
    insuranceVoucherTotal: 0,
    withholdingTotal: 300,
    salaryVoucherInsurance: 300
  },
  { includeSalaryVoucher: true, includeInsuranceVoucher: false }
)

const salaryExpenseRow = sheet.rows.find((row) => row[4] === '工资福利费用' && row[7] === '本月工资')
assert.ok(salaryExpenseRow)
assert.equal(salaryExpenseRow[5], 1760)

const taxWithholdingRow = sheet.rows.find((row) => row[7] === '代扣个人所得税')
assert.ok(taxWithholdingRow)
assert.equal(taxWithholdingRow[6], 40)

const insuranceUsage = buildInsuranceVoucherUsage(
  { 住房公积金: 30 },
  {
    rowCount: 1,
    byItem: {
      '养老保险（个人）': 100,
      '养老保险（单位）': 200
    }
  },
  40,
  400
)
assert.match(insuranceUsage, /^养老保险费（单位）200$/m)
assert.match(insuranceUsage, /^养老保险费（个人）100$/m)
assert.match(insuranceUsage, /^公积金（个人）30$/m)
assert.match(insuranceUsage, /^公积金（单位）30$/m)
assert.match(insuranceUsage, /^个税40$/m)
assert.match(insuranceUsage, /^合计400$/m)

const salaryUsage = buildSalaryVoucherUsage(
  {
    基础性绩效: 0,
    乡镇补贴: 0,
    边远乡镇补贴: 0,
    交通补贴: 0,
    教龄津贴: 0,
    住房补贴: 0
  },
  0,
  0,
  960,
  300,
  1260
)
assert.match(salaryUsage, /^五险一金、个税300$/m)
assert.doesNotMatch(salaryUsage, /^五险一金300$/m)
// 金额为 0 的项不打印（保险行一直是这个规则，工资行要一致），合计行永远保留
assert.doesNotMatch(salaryUsage, /^边远补贴0$/m)
assert.doesNotMatch(salaryUsage, /^基础性绩效0$/m)
assert.match(salaryUsage, /^合计1260$/m)

// ---------------------------------------------------------------------------
// 回归：某初级中学脱敏样本数据。个税 287.54 随保险凭证支付，
// 工资凭证的平行预算会计与报销凭证用途栏都不得再算一次。
// ---------------------------------------------------------------------------

const julyUnit: UnitSettings = {
  ...unit,
  unitFullName: '测试初级中学',
  schoolLevel: '初中教育',
  functionCode: '2050203',
  retiredFunctionCode: '2210202',
  retiredFunctionName: '退休提租补贴'
}

const julyTax = 287.54
const julyWithholding = 142619.03 // 五险一金 142331.49 + 个税 287.54
const julyActualPay = 525857.97 // 应发 668477 - 代扣 142619.03，不含个税
const julyInsuranceVoucherTotal = 370493.45 // 含个税

const julySheet = buildVoucherSheet(
  {
    unit: julyUnit,
    today: new Date('2026-07-09T00:00:00'),
    active: {
      养老保险: 37601.28,
      职业年金: 18800.64,
      医保大病统筹: 9680.32,
      失业保险: 2350.25,
      住房公积金: 73899,
      个税: julyTax,
      五险一金: julyWithholding
    },
    socialSecurity: {
      rowCount: 9,
      byItem: {
        '养老保险（个人）': 37601.28,
        '养老保险（单位）': 75202.56,
        '职业年金（个人）': 18800.64,
        '职业年金（单位）': 37601.28,
        '医疗保险（个人）': 9680.32,
        '医疗保险（单位）': 33181.12,
        生育保险: 4700.16,
        '失业保险（个人）': 2350.25,
        '失业保险（单位）': 1175.13,
        工伤保险: 2115.17
      }
    },
    activeTax: julyTax,
    actualPay: julyActualPay,
    basicActual: 160197.97, // 应发基础 302817 - 代扣 142619.03
    teachingAge: 505,
    ruralTotal: 57040,
    housing: 103849,
    performance: 116666,
    traffic: 16800,
    survivorTotal: 6800,
    retiredHousing: 64000,
    salaryReimburseTotal: 668477,
    insuranceVoucherTotal: julyInsuranceVoucherTotal,
    withholdingTotal: julyWithholding,
    salaryVoucherInsurance: julyWithholding
  },
  { includeSalaryVoucher: true, includeInsuranceVoucher: true }
)

const round2 = (value: number): number => Math.round(value * 100) / 100
const sumRows = (
  predicate: (row: Array<string | number>) => boolean,
  column: number
): number => round2(julySheet.rows.filter(predicate).reduce((sum, row) => sum + Number(row[column] || 0), 0))

const isVoucher = (no: string) => (row: Array<string | number>) => row[2] === no
const isBudget = (row: Array<string | number>) =>
  row[3] === '7201010101' || row[3] === '60010101'
const isFinance = (row: Array<string | number>) => !isBudget(row)

// 财务会计：借贷平衡，且合计等于应发总额
assert.equal(sumRows((r) => isVoucher('1')(r) && isFinance(r), 5), 668477)
assert.equal(sumRows((r) => isVoucher('1')(r) && isFinance(r), 6), 668477)
// 工资福利费用「本月工资」= 基本工资(应发) + 教龄 + 住房补 + 绩效，口径改动后金额不变
const julySalaryExpense = julySheet.rows.find((r) => r[2] === '1' && r[4] === '工资福利费用' && r[7] === '本月工资')
assert.ok(julySalaryExpense)
assert.equal(julySalaryExpense[5], 523837)

// 平行预算会计：合计必须等于工资报账实付（不含个税），个税只在凭证2的预算会计里出现一次
assert.equal(sumRows((r) => isVoucher('1')(r) && isBudget(r), 5), julyActualPay)
assert.equal(sumRows((r) => isVoucher('1')(r) && isBudget(r), 6), julyActualPay)
const julyBudgetBasic = julySheet.rows.find((r) => r[2] === '1' && r[3] === '7201010101' && r[7] === '基本工资')
assert.ok(julyBudgetBasic)
assert.equal(julyBudgetBasic[5], 160197.97)

// 保险凭证：财务、预算两侧都等于含个税的保险报账金额
assert.equal(sumRows((r) => isVoucher('3')(r) && isFinance(r), 5), julyInsuranceVoucherTotal)
assert.equal(sumRows((r) => isVoucher('3')(r) && isFinance(r), 6), julyInsuranceVoucherTotal)
assert.equal(sumRows((r) => isVoucher('3')(r) && isBudget(r), 5), julyInsuranceVoucherTotal)

// 报销凭证用途栏：明细相加必须等于合计
const julyUsage = buildSalaryVoucherUsage(
  {
    基础性绩效: 116666,
    乡镇补贴: 57040,
    边远乡镇补贴: 0,
    交通补贴: 16800,
    教龄津贴: 505,
    住房补贴: 103849
  },
  6800,
  64000,
  160197.97,
  julyWithholding,
  668477
)
const usageLines = julyUsage.split('\n')
const usageAmount = (line: string): number => Number(line.replace(/^[^\d-]+/, ''))
const usageDetailTotal = round2(
  usageLines.filter((line) => !line.startsWith('合计')).reduce((sum, line) => sum + usageAmount(line), 0)
)
assert.equal(usageDetailTotal, 668477)
assert.equal(usageLines[usageLines.length - 1], '合计668477')
assert.ok(!usageLines.some((line) => line === '边远补贴0'))

// 报销凭证大写金额
assert.equal(toChineseRmb(668477), '陆拾陆万捌仟肆佰柒拾柒元整')
assert.equal(toChineseRmb(142619.03), '壹拾肆万贰仟陆佰壹拾玖元零叁分')
assert.equal(toChineseRmb(370493.45), '叁拾柒万零肆佰玖拾叁元肆角伍分')
// 实例1（扎下小学）同月
assert.equal(toChineseRmb(1349704), '壹佰叁拾肆万玖仟柒佰零肆元整')
assert.equal(toChineseRmb(243968.16), '贰拾肆万叁仟玖佰陆拾捌元壹角陆分')
// 必须保留「零」的情形：万位为 0 / 千位为 0，不能被上面的修复一并抹掉
assert.equal(toChineseRmb(1105735.84), '壹佰壹拾万零伍仟柒佰叁拾伍元捌角肆分')
assert.equal(toChineseRmb(900704), '玖拾万零柒佰零肆元整')
assert.equal(toChineseRmb(10704), '壹万零柒佰零肆元整')
assert.equal(toChineseRmb(100000001), '壹亿零壹元整')
assert.equal(toChineseRmb(100010000), '壹亿零壹万元整')
assert.equal(toChineseRmb(100000), '壹拾万元整')
assert.equal(toChineseRmb(1200000), '壹佰贰拾万元整')
assert.equal(toChineseRmb(0), '零元整')
assert.equal(toChineseRmb(0.5), '零元伍角')

// R-GZ-20261014-10：退休、其他工资的代扣是以前月份发放错误在本月扣回。
// 本月凭证直接按实发列支：退休应发 100、扣回 30，只将实发 70 计入本月费用；
// 其他工资同理按实发 50 列支，不新增代扣往来科目。
const correctionSheet = buildVoucherSheet(
  {
    unit,
    today: new Date('2026-10-15T00:00:00'),
    active: { 养老保险: 0, 职业年金: 0, 医保大病统筹: 0, 失业保险: 0, 住房公积金: 0, 个税: 0 },
    activeTax: 0,
    actualPay: 1020,
    basicActual: 900,
    teachingAge: 0,
    ruralTotal: 0,
    housing: 0,
    performance: 0,
    traffic: 0,
    survivorTotal: 50,
    retiredHousing: 70,
    salaryReimburseTotal: 1020,
    insuranceVoucherTotal: 0,
    withholdingTotal: 0,
    salaryVoucherInsurance: 0
  },
  { includeSalaryVoucher: true, includeInsuranceVoucher: false }
)
const correctionRows = correctionSheet.rows.filter((row) => row[2] === '1')
assert.equal(round2(correctionRows.reduce((sum, row) => sum + Number(row[5] || 0), 0)), 2040)
assert.equal(round2(correctionRows.reduce((sum, row) => sum + Number(row[6] || 0), 0)), 2040)
assert.equal(correctionRows.find((row) => row[7] === '遗补')?.[5], 50)
assert.equal(correctionRows.find((row) => row[7] === '退休房补')?.[5], 70)
assert.equal(correctionRows.some((row) => String(row[7]).includes('退休') && String(row[7]).includes('代扣')), false)

console.log('monthly payroll voucher sheet tests passed')
