import type { MonthlyPayrollReportSheet, UnitSettings } from '../../../shared/types'
import { canonicalInsuranceItemName, sumSocialByCanonicalName } from './socialSecuritySummary'
import { formatMoney, num, roundMoney } from './monthlyPayrollUtils'
import type { SocialSecuritySummary } from './monthlyPayrollTypes'

type VoucherSocialSecuritySummary = {
  byItem: Record<string, number>
  rowCount: number
  arrearsImportItems?: Array<[string, number]>
  schoolHire?: SocialSecuritySummary['schoolHire']
}

type VoucherInput = {
  unit: UnitSettings
  today: Date
  active: Record<string, number>
  socialSecurity?: VoucherSocialSecuritySummary
  /** 实际从在职工资中代扣、用于工资凭证的个税。 */
  activeTax: number
  /** 个税文件全额，用于五险一金与个税凭证；未传时与 activeTax 相同。 */
  insuranceTax?: number
  actualPay: number
  basicActual: number
  teachingAge: number
  ruralTotal: number
  housing: number
  performance: number
  traffic: number
  survivorTotal: number
  retiredHousing: number
  salaryReimburseTotal: number
  insuranceVoucherTotal: number
  withholdingTotal: number
  salaryVoucherInsurance: number
}

type VoucherEntry = {
  voucherNo: '1' | '3'
  subjectCode: string
  subjectName: string
  debit?: number
  credit?: number
  attachmentCount?: number
  summary: string
  partyCode?: string | number
  partyName?: string
  budgetCode?: string
  budgetName?: string
  functionCode?: string
  functionName?: string
  fundCode?: string
  fundName?: string
  econCode?: string
  econName?: string
  hasDifference?: boolean
}

type VoucherBuildOptions = {
  includeSalaryVoucher: boolean
  includeInsuranceVoucher: boolean
}

const VOUCHER_COLUMNS = [
  '凭证日期', '凭证类型', '凭证号', '会计科目编码', '会计科目名称', '借方金额', '贷方金额',
  '摘要', '附件数', '结算号', '辅助摘要', '往来编码', '往来名称', '预算项目编码', '预算项目名称',
  '部门编码', '部门名称', '支出功能分类编码', '支出功能分类名称', '收入功能分类（账务）编码',
  '收入功能分类（账务）名称', '基建项目编码', '基建项目名称', 'PPP项目编码', 'PPP项目名称',
  '资金性质编码', '资金性质名称', '往来时间编码', '往来时间名称', '投资对象编码', '投资对象名称',
  '物品各类编码', '物品各类名称', '开户银行编码', '开户银行名称', '费用用途编码', '费用用途名称',
  '差异项编码', '差异项名称', '资金往来对象类别编码', '资金往来对象类别名称', '收款账户编码',
  '收款账户名称', '收款人名称编码', '收款人名称名称', '项目类别编码', '项目类别名称',
  '单位核算自建项目编码', '单位核算自建项目名称', '部门支出经济分类（账务）编码',
  '部门支出经济分类（账务）名称'
]

// 保险凭证附件数按当前业务要求固定为 7，不跟工资表打印页数联动。
const INSURANCE_VOUCHER_ATTACHMENT_COUNT = 7

function lastDayOfPayrollMonth(today: Date): Date {
  return new Date(today.getFullYear(), today.getMonth() + 1, 0)
}

export function buildVoucherSheet(
  input: VoucherInput,
  options: VoucherBuildOptions
): MonthlyPayrollReportSheet {
  const { unit, today, active, activeTax } = input
  const school = input.socialSecurity?.schoolHire
  const socialSecurity = school ? { ...input.socialSecurity!, byItem: school.regularByItem } : input.socialSecurity
  const arrearsItems = (input.socialSecurity?.arrearsImportItems ?? []).filter(([, amount]) => num(amount) !== 0)
  const regularArrearsItems = arrearsItems.filter(([item]) => !item.startsWith('校聘'))
  const schoolArrearsItems = arrearsItems.filter(([item]) => item.startsWith('校聘'))
  const schoolArrearsPersonal = roundMoney(
    schoolArrearsItems.filter(([item]) => item.includes('个人')).reduce((sum, [, amount]) => sum + num(amount), 0)
  )
  const schoolArrearsEmployer = roundMoney(
    schoolArrearsItems.filter(([item]) => !item.includes('个人')).reduce((sum, [, amount]) => sum + num(amount), 0)
  )
  const schoolPersonalTotal = roundMoney((school?.personal ?? 0) + schoolArrearsPersonal)
  const schoolEmployerTotal = roundMoney((school?.employer ?? 0) + schoolArrearsEmployer)
  const schoolTaxTotal = roundMoney(school?.tax ?? 0)
  const schoolTotal = roundMoney(schoolPersonalTotal + schoolEmployerTotal + schoolTaxTotal)
  const insuranceTax = roundMoney((input.insuranceTax ?? activeTax) - schoolTaxTotal)
  const regularInsuranceTotal = roundMoney(input.insuranceVoucherTotal - schoolTotal)
  const date = lastDayOfPayrollMonth(today)
  const dateStr = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
  // 工资凭证无社保时仍要保留基础附件数；最终报销凭证页数会在 monthlyPayroll.ts 按实际打印页覆盖。
  const salaryAttachmentCount = options.includeSalaryVoucher ? 14 : 5

  const insurancePersonalPension = socialSecurity ? sumSocialByCanonicalName(socialSecurity, '养老保险个人') : 0
  const insuranceUnitPension = socialSecurity ? sumSocialByCanonicalName(socialSecurity, '养老保险单位') : 0
  const insurancePersonalAnnuity = socialSecurity ? sumSocialByCanonicalName(socialSecurity, '职业年金个人') : 0
  const insuranceUnitAnnuity = socialSecurity ? sumSocialByCanonicalName(socialSecurity, '职业年金单位') : 0
  const insurancePersonalMedical = socialSecurity ? sumSocialByCanonicalName(socialSecurity, '医保个人') : 0
  const insuranceUnitMedical = socialSecurity ? sumSocialByCanonicalName(socialSecurity, '医保单位') : 0
  const insuranceMaternity = socialSecurity ? sumSocialByCanonicalName(socialSecurity, '生育保险') : 0
  const insurancePersonalUnemployment = socialSecurity ? sumSocialByCanonicalName(socialSecurity, '失业保险个人') : 0
  const insuranceUnitUnemployment = socialSecurity
    ? roundMoney(
        sumSocialByCanonicalName(socialSecurity, '工伤保险') +
          sumSocialByCanonicalName(socialSecurity, '失业保险单位')
      )
    : 0
  const housingFund = num(active['住房公积金'])

  const entries: VoucherEntry[] = []

  if (options.includeSalaryVoucher) {
    entries.push(
    // 凭证 1：本月工资发放
    { voucherNo: '1', subjectCode: '500101', subjectName: '工资福利费用', debit: roundMoney(input.basicActual + input.teachingAge + input.housing + input.performance + input.salaryVoucherInsurance), summary: '本月工资', hasDifference: true },
    { voucherNo: '1', subjectCode: '500101', subjectName: '工资福利费用', debit: input.ruralTotal, summary: '农村补贴', hasDifference: true },
    { voucherNo: '1', subjectCode: '500101', subjectName: '工资福利费用', debit: input.traffic, summary: '交通补贴', hasDifference: true },
    { voucherNo: '1', subjectCode: '500103', subjectName: '对个人和家庭的补助费用', debit: input.survivorTotal, summary: '遗补', hasDifference: true },
    { voucherNo: '1', subjectCode: '500103', subjectName: '对个人和家庭的补助费用', debit: input.retiredHousing, summary: '退休房补', hasDifference: true },
    { voucherNo: '1', subjectCode: '400101', subjectName: '一般公共预算财政拨款', credit: input.actualPay, summary: '本月工资', hasDifference: true },
    { voucherNo: '1', subjectCode: '2307', subjectName: '其他应付款', credit: num(active['养老保险']), summary: '代扣养老保险', partyCode: '999', partyName: '新养老保险' },
    { voucherNo: '1', subjectCode: '2307', subjectName: '其他应付款', credit: num(active['职业年金']), summary: '代扣职业年金', partyCode: '998', partyName: '新职业年金' },
    { voucherNo: '1', subjectCode: '2307', subjectName: '其他应付款', credit: num(active['医保大病统筹']), summary: '代扣医疗保险', partyCode: '997', partyName: '新四险' },
    { voucherNo: '1', subjectCode: '2307', subjectName: '其他应付款', credit: num(active['失业保险']), summary: '代扣失业保险', partyCode: '997', partyName: '新四险' },
    { voucherNo: '1', subjectCode: '2307', subjectName: '其他应付款', credit: housingFund, summary: '代扣住房公积金', partyCode: '996', partyName: '扣住房公积金' },
    { voucherNo: '1', subjectCode: '2307', subjectName: '其他应付款', credit: activeTax, summary: '代扣个人所得税', partyCode: 994, partyName: '扣个人所得税' },
    ...([['养老', '999', '新养老保险'], ['年金', '998', '新职业年金'], ['医疗', '997', '新四险'], ['失业', '997', '新四险']] as const).map(([kind, partyCode, partyName]): VoucherEntry => ({
      voucherNo: '1', subjectCode: '2307', subjectName: '其他应付款', credit: num(active[`保险补缴${kind}`]),
      summary: `代扣保险补缴（${kind}）`, partyCode, partyName
    })).filter(entry => entry.credit !== 0),
    // 平行预算会计 (在职工资)
    { voucherNo: '1', subjectCode: '7201010101', subjectName: '财政拨款支出', debit: input.basicActual, summary: '基本工资', budgetCode: unit.budgetActiveCode, budgetName: '人员支出', functionCode: unit.functionCode, functionName: unit.schoolLevel, fundCode: '111', fundName: '一般公共预算资金', econCode: '30101', econName: '基本工资', hasDifference: true },
    { voucherNo: '1', subjectCode: '7201010101', subjectName: '财政拨款支出', debit: input.teachingAge, summary: '教龄津贴', budgetCode: unit.budgetActiveCode, budgetName: '人员支出', functionCode: unit.functionCode, functionName: unit.schoolLevel, fundCode: '111', fundName: '一般公共预算资金', econCode: '30102', econName: '津贴补贴', hasDifference: true },
    { voucherNo: '1', subjectCode: '7201010101', subjectName: '财政拨款支出', debit: input.ruralTotal, summary: '农村补贴', budgetCode: unit.budgetActiveCode, budgetName: '人员支出', functionCode: unit.functionCode, functionName: unit.schoolLevel, fundCode: '111', fundName: '一般公共预算资金', econCode: '30102', econName: '津贴补贴', hasDifference: true },
    { voucherNo: '1', subjectCode: '7201010101', subjectName: '财政拨款支出', debit: input.housing, summary: '住房补贴', budgetCode: unit.budgetActiveCode, budgetName: '人员支出', functionCode: unit.functionCode, functionName: unit.schoolLevel, fundCode: '111', fundName: '一般公共预算资金', econCode: '30102', econName: '津贴补贴', hasDifference: true },
    { voucherNo: '1', subjectCode: '7201010101', subjectName: '财政拨款支出', debit: input.performance, summary: '绩效工资', budgetCode: unit.budgetActiveCode, budgetName: '人员支出', functionCode: unit.functionCode, functionName: unit.schoolLevel, fundCode: '111', fundName: '一般公共预算资金', econCode: '30107', econName: '绩效工资', hasDifference: true },
    { voucherNo: '1', subjectCode: '7201010101', subjectName: '财政拨款支出', debit: input.traffic, summary: '交通补贴', budgetCode: unit.budgetActiveCode, budgetName: '人员支出', functionCode: unit.functionCode, functionName: unit.schoolLevel, fundCode: '111', fundName: '一般公共预算资金', econCode: '30102', econName: '津贴补贴', hasDifference: true },
    { voucherNo: '1', subjectCode: '7201010101', subjectName: '财政拨款支出', debit: input.survivorTotal, summary: '遗补', budgetCode: unit.budgetActiveCode, budgetName: '人员支出', functionCode: unit.functionCode, functionName: unit.schoolLevel, fundCode: '111', fundName: '一般公共预算资金', econCode: '30305', econName: '生活补助', hasDifference: true },
    { voucherNo: '1', subjectCode: '60010101', subjectName: '财政拨款预算收入', credit: roundMoney(input.basicActual + input.teachingAge + input.ruralTotal + input.housing + input.performance + input.traffic + input.survivorTotal), summary: '本月工资', budgetCode: unit.budgetActiveCode, budgetName: '人员支出', functionCode: unit.functionCode, functionName: unit.schoolLevel, fundCode: '111', fundName: '一般公共预算资金', hasDifference: true },
    // 平行预算会计 (退休房补)
    { voucherNo: '1', subjectCode: '7201010101', subjectName: '财政拨款支出', debit: input.retiredHousing, summary: '退休房补', budgetCode: unit.budgetRetiredCode, budgetName: '人员支出', functionCode: unit.retiredFunctionCode, functionName: unit.retiredFunctionName, fundCode: '111', fundName: '一般公共预算资金', econCode: '30302', econName: '退休费', hasDifference: true },
    { voucherNo: '1', subjectCode: '60010101', subjectName: '财政拨款预算收入', credit: input.retiredHousing, summary: '退休房补', budgetCode: unit.budgetRetiredCode, budgetName: '人员支出', functionCode: unit.retiredFunctionCode, functionName: unit.retiredFunctionName, fundCode: '111', fundName: '一般公共预算资金', hasDifference: true }
    )
  }

  if (options.includeInsuranceVoucher && socialSecurity) {
    entries.push(
    // 凭证 3：五险一金缴纳
    { voucherNo: '3', subjectCode: '2307', subjectName: '其他应付款', debit: insurancePersonalPension, summary: '养老保险（个人）', partyCode: '999', partyName: '新养老保险' },
    { voucherNo: '3', subjectCode: '500101', subjectName: '工资福利费用', debit: insuranceUnitPension, summary: '养老保险（单位）', hasDifference: true },
    { voucherNo: '3', subjectCode: '2307', subjectName: '其他应付款', debit: insurancePersonalAnnuity, summary: '职业年金（个人）', partyCode: '998', partyName: '新职业年金' },
    { voucherNo: '3', subjectCode: '500101', subjectName: '工资福利费用', debit: insuranceUnitAnnuity, summary: '职业年金（单位）', hasDifference: true },
    { voucherNo: '3', subjectCode: '2307', subjectName: '其他应付款', debit: insurancePersonalMedical, summary: '医保（个人）', partyCode: '997', partyName: '新四险' },
    { voucherNo: '3', subjectCode: '500101', subjectName: '工资福利费用', debit: insuranceUnitMedical, summary: '医保（单位）', hasDifference: true },
    { voucherNo: '3', subjectCode: '500101', subjectName: '工资福利费用', debit: insuranceMaternity, summary: '生育保险', hasDifference: true },
    { voucherNo: '3', subjectCode: '2307', subjectName: '其他应付款', debit: insurancePersonalUnemployment, summary: '工伤失业（个人）', partyCode: '997', partyName: '新四险' },
    { voucherNo: '3', subjectCode: '500101', subjectName: '工资福利费用', debit: insuranceUnitUnemployment, summary: '工伤失业(单位)', hasDifference: true },
    { voucherNo: '3', subjectCode: '2307', subjectName: '其他应付款', debit: housingFund, summary: '住房公积金（个人）', partyCode: '996', partyName: '扣住房公积金' },
    { voucherNo: '3', subjectCode: '500101', subjectName: '工资福利费用', debit: housingFund, summary: '住房公积金（单位）', hasDifference: true },
    { voucherNo: '3', subjectCode: '2307', subjectName: '其他应付款', debit: insuranceTax, summary: '个人所得税', partyCode: 994, partyName: '扣个人所得税' },
    ...regularArrearsItems.map(([item, amount]): VoucherEntry => {
      const isPersonal = item.includes('个人')
      if (isPersonal) {
        const party = item.includes('养老')
          ? { partyCode: '999', partyName: '新养老保险' }
          : item.includes('年金')
            ? { partyCode: '998', partyName: '新职业年金' }
            : { partyCode: '997', partyName: '新四险' }
        return { voucherNo: '3', subjectCode: '2307', subjectName: '其他应付款', debit: num(amount), summary: item, ...party }
      }
      return { voucherNo: '3', subjectCode: '500101', subjectName: '工资福利费用', debit: num(amount), summary: item, hasDifference: true }
    }),
    { voucherNo: '3', subjectCode: '400101', subjectName: '一般公共预算财政拨款', credit: regularInsuranceTotal, summary: '五险一金、个税等', hasDifference: true },
    // 平行预算会计
    { voucherNo: '3', subjectCode: '7201010101', subjectName: '财政拨款支出', debit: insurancePersonalPension, summary: '养老保险（个人）', budgetCode: unit.budgetActiveCode, budgetName: '人员支出', functionCode: unit.functionCode, functionName: unit.schoolLevel, fundCode: '111', fundName: '一般公共预算资金', econCode: '30101', econName: '基本工资', hasDifference: true },
    { voucherNo: '3', subjectCode: '7201010101', subjectName: '财政拨款支出', debit: insuranceUnitPension, summary: '养老保险（单位）', budgetCode: unit.budgetActiveCode, budgetName: '人员支出', functionCode: unit.functionCode, functionName: unit.schoolLevel, fundCode: '111', fundName: '一般公共预算资金', econCode: '30108', econName: '机关事业单位基本养老保险缴费', hasDifference: true },
    { voucherNo: '3', subjectCode: '7201010101', subjectName: '财政拨款支出', debit: insurancePersonalAnnuity, summary: '职业年金（个人）', budgetCode: unit.budgetActiveCode, budgetName: '人员支出', functionCode: unit.functionCode, functionName: unit.schoolLevel, fundCode: '111', fundName: '一般公共预算资金', econCode: '30101', econName: '基本工资', hasDifference: true },
    { voucherNo: '3', subjectCode: '7201010101', subjectName: '财政拨款支出', debit: insuranceUnitAnnuity, summary: '职业年金（单位）', budgetCode: unit.budgetActiveCode, budgetName: '人员支出', functionCode: unit.functionCode, functionName: unit.schoolLevel, fundCode: '111', fundName: '一般公共预算资金', econCode: '30109', econName: '职业年金缴费', hasDifference: true },
    { voucherNo: '3', subjectCode: '7201010101', subjectName: '财政拨款支出', debit: insurancePersonalMedical, summary: '医保（个人）', budgetCode: unit.budgetActiveCode, budgetName: '人员支出', functionCode: unit.functionCode, functionName: unit.schoolLevel, fundCode: '111', fundName: '一般公共预算资金', econCode: '30101', econName: '基本工资', hasDifference: true },
    { voucherNo: '3', subjectCode: '7201010101', subjectName: '财政拨款支出', debit: insuranceUnitMedical, summary: '医保（单位）', budgetCode: unit.budgetActiveCode, budgetName: '人员支出', functionCode: unit.functionCode, functionName: unit.schoolLevel, fundCode: '111', fundName: '一般公共预算资金', econCode: '30110', econName: '职工基本医疗保险缴费', hasDifference: true },
    { voucherNo: '3', subjectCode: '7201010101', subjectName: '财政拨款支出', debit: insuranceMaternity, summary: '生育保险', budgetCode: unit.budgetActiveCode, budgetName: '人员支出', functionCode: unit.functionCode, functionName: unit.schoolLevel, fundCode: '111', fundName: '一般公共预算资金', econCode: '30110', econName: '职工基本医疗保险缴费', hasDifference: true },
    { voucherNo: '3', subjectCode: '7201010101', subjectName: '财政拨款支出', debit: insurancePersonalUnemployment, summary: '工伤失业（个人）', budgetCode: unit.budgetActiveCode, budgetName: '人员支出', functionCode: unit.functionCode, functionName: unit.schoolLevel, fundCode: '111', fundName: '一般公共预算资金', econCode: '30101', econName: '基本工资', hasDifference: true },
    { voucherNo: '3', subjectCode: '7201010101', subjectName: '财政拨款支出', debit: insuranceUnitUnemployment, summary: '工伤失业(单位)', budgetCode: unit.budgetActiveCode, budgetName: '人员支出', functionCode: unit.functionCode, functionName: unit.schoolLevel, fundCode: '111', fundName: '一般公共预算资金', econCode: '30112', econName: '其他社会保障缴费', hasDifference: true },
    { voucherNo: '3', subjectCode: '7201010101', subjectName: '财政拨款支出', debit: housingFund, summary: '住房公积金（个人）', budgetCode: unit.budgetActiveCode, budgetName: '人员支出', functionCode: unit.functionCode, functionName: unit.schoolLevel, fundCode: '111', fundName: '一般公共预算资金', econCode: '30101', econName: '基本工资', hasDifference: true },
    { voucherNo: '3', subjectCode: '7201010101', subjectName: '财政拨款支出', debit: housingFund, summary: '住房公积金（单位）', budgetCode: unit.budgetActiveCode, budgetName: '人员支出', functionCode: unit.functionCode, functionName: unit.schoolLevel, fundCode: '111', fundName: '一般公共预算资金', econCode: '30113', econName: '住房公积金', hasDifference: true },
    { voucherNo: '3', subjectCode: '7201010101', subjectName: '财政拨款支出', debit: insuranceTax, summary: '个人所得税', budgetCode: unit.budgetActiveCode, budgetName: '人员支出', functionCode: unit.functionCode, functionName: unit.schoolLevel, fundCode: '111', fundName: '一般公共预算资金', econCode: '30101', econName: '基本工资', hasDifference: true },
    ...regularArrearsItems.map(([item, amount]): VoucherEntry => {
      const econ = departmentEconomicSubjectForSocialItem(item)
      return {
        voucherNo: '3',
        subjectCode: '7201010101',
        subjectName: '财政拨款支出',
        debit: num(amount),
        summary: item,
        budgetCode: unit.budgetActiveCode,
        budgetName: '人员支出',
        functionCode: unit.functionCode,
        functionName: unit.schoolLevel,
        fundCode: '111',
        fundName: '一般公共预算资金',
        econCode: econ.code,
        econName: econ.name,
        hasDifference: true
      }
    }),
    { voucherNo: '3', subjectCode: '60010101', subjectName: '财政拨款预算收入', credit: regularInsuranceTotal, summary: '五险一金、个税等', budgetCode: unit.budgetActiveCode, budgetName: '人员支出', functionCode: unit.functionCode, functionName: unit.schoolLevel, fundCode: '111', fundName: '一般公共预算资金', hasDifference: true }
    )
  }

  if (options.includeInsuranceVoucher && schoolTotal !== 0) {
    // 与用户提供的已入账凭证一致：校聘个人冲往来、单位另记费用，资金与在职分开。
    if (unit.unitFullName !== '沭阳塘沟高级中学') throw new Error('本单位缺少经确认的校聘保险/个税凭证编码，已停止生成')
    const summary = '缴校聘本期保险、个税'
    const budget = { voucherNo: '3' as const, budgetCode: '321322220000100002079', budgetName: '其他对个人和家庭补助', functionCode: '2050204', functionName: '高中教育', fundCode: '2', fundName: '财政专户管理资金', hasDifference: true, summary }
    entries.push(
      { voucherNo: '3', subjectCode: '2307', subjectName: '其他应付款', debit: schoolPersonalTotal, partyCode: '001031', partyName: '校聘养老医疗工伤失业险', summary: '冲校聘个人保险代扣' },
      { voucherNo: '3', subjectCode: '500101', subjectName: '工资福利费用', debit: schoolEmployerTotal, summary: '缴校聘单位保险' },
      { voucherNo: '3', subjectCode: '210207', subjectName: '应交个人所得税', debit: schoolTaxTotal, summary: '缴校聘个税' },
      { voucherNo: '3', subjectCode: '410102', subjectName: '其他事业收入', credit: schoolTotal, summary },
      { ...budget, subjectCode: '7201010103', subjectName: '其他资金支出', debit: schoolTotal, econCode: '30199', econName: '其他工资福利支出' },
      { ...budget, subjectCode: '61010202', subjectName: '非专项资金收入', credit: schoolTotal }
    )
  }
  assertVoucherBalanced(entries)
  const rows = entries.map((e) =>
    voucherRow(
      {
        ...e,
        attachmentCount:
          e.attachmentCount ??
          (e.voucherNo === '3' ? INSURANCE_VOUCHER_ATTACHMENT_COUNT : salaryAttachmentCount)
      },
      dateStr
    )
  )
  return { name: '凭证', columns: VOUCHER_COLUMNS, rows }
}

function assertVoucherBalanced(entries: VoucherEntry[]): void {
  for (const voucherNo of ['1', '3'] as const) {
    for (const isBudget of [false, true]) {
      const group = entries.filter((e) => e.voucherNo === voucherNo && /^[67]/.test(e.subjectCode) === isBudget)
      if (group.length === 0) continue
      const debit = roundMoney(group.reduce((sum, e) => sum + num(e.debit), 0))
      const credit = roundMoney(group.reduce((sum, e) => sum + num(e.credit), 0))
      if (Math.abs(debit - credit) > 0.005) {
        throw new Error(`凭证 ${voucherNo}（${isBudget ? '预算会计' : '财务会计'}）借贷不平：借方 ${debit.toFixed(2)} 元，贷方 ${credit.toFixed(2)} 元`)
      }
    }
  }
}

function voucherRow(e: VoucherEntry, dateStr: string): Array<string | number> {
  const row: Array<string | number> = new Array(VOUCHER_COLUMNS.length).fill('')
  row[0] = dateStr
  row[1] = '记账'
  row[2] = e.voucherNo
  row[3] = e.subjectCode
  row[4] = e.subjectName
  row[5] = e.debit ?? 0
  row[6] = e.credit ?? 0
  row[7] = e.summary
  row[8] = e.attachmentCount ?? 0
  row[9] = ''
  row[10] = e.summary
  if (e.partyCode !== undefined) row[11] = e.partyCode
  if (e.partyName) row[12] = e.partyName
  if (e.budgetCode) row[13] = e.budgetCode
  if (e.budgetName) row[14] = e.budgetName
  if (e.functionCode) row[17] = e.functionCode
  if (e.functionName) row[18] = e.functionName
  if (e.fundCode) row[25] = e.fundCode
  if (e.fundName) row[26] = e.fundName
  if (e.hasDifference) {
    row[37] = '0'
    row[38] = '无差异'
  }
  if (e.econCode) row[49] = e.econCode
  if (e.econName) row[50] = e.econName
  return row
}

export function departmentEconomicSubjectForSocialItem(item: string): { code: string; name: string } {
  if (item.startsWith('校聘')) return { code: '30199', name: '其他工资福利支出' }
  // 社保项目名称来自不同系统，先归一化再映射部门经济分类，避免医保/医疗/大额等别名漏配。
  const normalized = canonicalInsuranceItemName(item).replace(/\s+/g, '')
  const isPersonal = normalized.includes('个人')
  if (isPersonal) return { code: '30101', name: '基本工资' }
  if (normalized.includes('公积金')) return { code: '30113', name: '住房公积金' }
  if (normalized.includes('职业年金')) return { code: '30109', name: '职业年金缴费' }
  if (normalized.includes('养老')) return { code: '30108', name: '机关事业单位基本养老保险缴费' }
  if (normalized.includes('医疗') || normalized.includes('医保') || normalized.includes('大额') || normalized.includes('生育')) {
    return { code: '30110', name: '职工基本医疗保险缴费' }
  }
  if (normalized.includes('失业') || normalized.includes('工伤')) {
    return { code: '30112', name: '其他社会保障缴费' }
  }
  return { code: '', name: item }
}

export function buildInsuranceVoucherUsage(
  active: Record<string, number>,
  socialSecurity: VoucherSocialSecuritySummary | undefined,
  activeTax: number,
  total: number
): string {
  const rows: Array<[string, number]> = socialSecurity
    ? [
        ['职业年金（单位）', sumSocialByCanonicalName(socialSecurity, '职业年金单位')],
        ['职业年金（个人）', sumSocialByCanonicalName(socialSecurity, '职业年金个人')],
        ['养老保险费（单位）', sumSocialByCanonicalName(socialSecurity, '养老保险单位')],
        ['养老保险费（个人）', sumSocialByCanonicalName(socialSecurity, '养老保险个人')],
        ['医疗保险（个人）', sumSocialByCanonicalName(socialSecurity, '医保个人')],
        ['医疗保险（单位）', sumSocialByCanonicalName(socialSecurity, '医保单位')],
        ['生育保险', sumSocialByCanonicalName(socialSecurity, '生育保险')],
        ['失业保险（单位）', sumSocialByCanonicalName(socialSecurity, '失业保险单位')],
        ['失业保险（个人）', sumSocialByCanonicalName(socialSecurity, '失业保险个人')],
        ['工伤保险', sumSocialByCanonicalName(socialSecurity, '工伤保险')],
        ...(socialSecurity.arrearsImportItems ?? [])
      ]
    : []
  rows.push(
    ['公积金（个人）', num(active['住房公积金'])],
    ['公积金（单位）', num(active['住房公积金'])],
    ['个税', activeTax],
    ['合计', total]
  )
  return rows
    .filter(([label, amount]) => label === '合计' || amount !== 0)
    .map(([label, amount]) => `${label}${formatVoucherAmount(amount)}`)
    .join('\n')
}

export function buildSalaryVoucherUsage(
  active: Record<string, number>,
  survivorTotal: number,
  retiredHousing: number,
  basicActual: number,
  activeInsurance: number,
  total: number
): string {
  // basicActual 已是扣完个人代扣（含个税）的净额，加回「五险一金、个税」后恰好等于合计。
  const rows: Array<[string, number]> = [
    ['退休房补', retiredHousing],
    ['遗属补助', survivorTotal],
    ['基本工资', basicActual],
    ['基础性绩效', num(active['基础性绩效'])],
    ['农村教师补贴', num(active['乡镇补贴'])],
    ['边远补贴', num(active['边远乡镇补贴'])],
    ['交通补贴', num(active['交通补贴'])],
    ['教龄津贴', num(active['教龄津贴'])],
    ['住房补贴', num(active['住房补贴'])],
    ['五险一金、个税', roundMoney(activeInsurance - num(active['保险补缴']))],
    ['保险补缴', num(active['保险补缴'])],
    ['合计', total]
  ]
  return rows
    .filter(([label, amount]) => label === '合计' || amount !== 0)
    .map(([label, amount]) => `${label}${formatVoucherAmount(amount)}`)
    .join('\n')
}

export function formatVoucherAmount(value: number): string {
  return Number.isInteger(value) ? String(value) : formatMoney(value).replace(/,/g, '')
}

export function toChineseRmb(value: number): string {
  if (value === 0) return '零元整'
  const digits = ['零', '壹', '贰', '叁', '肆', '伍', '陆', '柒', '捌', '玖']
  const units = ['', '拾', '佰', '仟']
  const bigUnits = ['', '万', '亿', '兆']
  let integer = Math.floor(Math.abs(value))
  let cents = Math.round((Math.abs(value) - integer) * 100)
  // 浮点小数 ≥ .995 时 cents 会进位到 100，若不归整会得到 jiao=10 → digits[10] 越界。
  if (cents >= 100) {
    integer += Math.floor(cents / 100)
    cents %= 100
  }
  const integerText = integerToChinese(integer, digits, units, bigUnits)
  const jiao = Math.floor(cents / 10)
  const fen = cents % 10
  // 角位为 0、分位不为 0 时，财务大写要补「零」：142619.03 → 壹拾肆万贰仟陆佰壹拾玖元零叁分。
  const decimalText = jiao || fen
    ? `${jiao ? `${digits[jiao]}角` : digits[0]}${fen ? `${digits[fen]}分` : ''}`
    : '整'
  return `${value < 0 ? '负' : ''}${integerText}元${decimalText}`
}

function integerToChinese(
  value: number,
  digits: string[],
  units: string[],
  bigUnits: string[]
): string {
  if (value === 0) return digits[0]
  const groups: number[] = []
  let current = value
  while (current > 0) {
    groups.push(current % 10000)
    current = Math.floor(current / 10000)
  }
  let result = ''
  let pendingZero = false
  for (let index = groups.length - 1; index >= 0; index -= 1) {
    const group = groups[index]
    if (group === 0) {
      pendingZero = result.length > 0
      continue
    }
    if (pendingZero || (result && group < 1000)) result += digits[0]
    result += smallIntegerToChinese(group, digits, units) + bigUnits[index]
    // 「零」只在两组之间真有空位时补：本组个位为 0（如 110万 → 壹佰壹拾万零伍仟…），
    // 或下一组千位为 0（由上面的 group < 1000 判据负责）。
    // 原来写成 group < 1000 是拿高位组做了低位组的判据，134万9704 会多出一个零。
    pendingZero = group % 10 === 0
  }
  return result.replace(/零+/g, '零').replace(/零$/g, '')
}

function smallIntegerToChinese(value: number, digits: string[], units: string[]): string {
  let result = ''
  let pendingZero = false
  const values = [
    Math.floor(value / 1000) % 10,
    Math.floor(value / 100) % 10,
    Math.floor(value / 10) % 10,
    value % 10
  ]
  for (let index = 0; index < values.length; index += 1) {
    const digit = values[index]
    const unit = units[values.length - 1 - index]
    if (digit === 0) {
      pendingZero = result.length > 0
      continue
    }
    if (pendingZero) result += digits[0]
    result += digits[digit] + unit
    pendingZero = false
  }
  return result
}
