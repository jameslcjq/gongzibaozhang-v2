import { roundCent } from '../../../shared/temporaryPayroll'
import type { TemporaryPayrollReportSnapshot } from '../../../shared/temporaryPayrollReport'
import { schoolHireSalaryFigures, type TemporaryPayrollReportSheet } from './temporaryPayrollReport'

const COLUMNS = [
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
/** 编码来自用户提供的2026年已入账校聘凭证；其他单位不得套用此校预算编码。 */
export function buildSchoolHireAccountingVoucher(snapshot: TemporaryPayrollReportSnapshot, reportPeriod: string): TemporaryPayrollReportSheet {
  if (snapshot.unitName !== '沭阳塘沟高级中学') throw new Error('当前单位没有经确认的校聘凭证编码，已停止生成')
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(reportPeriod)) throw new Error('校聘凭证报账月份无效')
  const { totals, grossTotal } = schoolHireSalaryFigures(snapshot)
  const other = roundCent(totals.otherDeductionTotal - totals.personalTax)
  if (other !== 0) throw new Error('其他个人扣款尚无经确认的挂账科目，已停止生成校聘凭证')
  if (totals.netPay < 0) throw new Error('校聘工资实发不能为负数')
  const housing = totals.personalByItem.housing ?? 0
  const insurance = roundCent(totals.personalInsuranceTotal - housing)
  const [year, month] = reportPeriod.split('-').map(Number)
  const lastDay = new Date(year, month, 0).getDate()
  const date = `${reportPeriod}-${String(lastDay).padStart(2, '0')}`
  const summary = `发放${snapshot.period.replace('-', '')}校聘工资`
  const records: Array<{ code: string; name: string; debit?: number; credit?: number; party?: string; partyName?: string; budget?: boolean; economic?: boolean; summary?: string }> = [
    { code: '500101', name: '工资福利费用', debit: grossTotal },
    { code: '2307', name: '其他应付款', credit: housing, party: '001030', partyName: '校聘公积金', summary: '扣校聘个人公积金' },
    { code: '2307', name: '其他应付款', credit: insurance, party: '001031', partyName: '校聘养老医疗工伤失业险', summary: '扣校聘个人五险' },
    { code: '210207', name: '应交个人所得税', credit: totals.personalTax, summary: '扣校聘个税' },
    { code: '410102', name: '其他事业收入', credit: totals.netPay },
    { code: '7201010103', name: '其他资金支出', debit: totals.netPay, budget: true, economic: true },
    { code: '61010202', name: '非专项资金收入', credit: totals.netPay, budget: true }
  ]
  const nonzero = records.filter(row => (row.debit ?? row.credit ?? 0) !== 0)
  for (const budget of [false, true]) {
    const entries = nonzero.filter(row => Boolean(row.budget) === budget)
    if (roundCent(entries.reduce((sum, row) => sum + (row.debit ?? 0) - (row.credit ?? 0), 0)) !== 0) throw new Error('校聘凭证借贷不平，已停止生成')
  }
  const rows = nonzero.map(entry => {
    const row: Array<string | number> = Array(COLUMNS.length).fill('')
    const set = (name: string, value: string | number) => { row[COLUMNS.indexOf(name)] = value }
    set('凭证日期', date); set('凭证类型', '记账'); set('凭证号', '2')
    set('会计科目编码', entry.code); set('会计科目名称', entry.name)
    set('借方金额', entry.debit ?? 0); set('贷方金额', entry.credit ?? 0)
    set('摘要', entry.summary ?? summary); set('辅助摘要', entry.summary ?? summary)
    set('附件数', 2)
    if (entry.party) { set('往来编码', entry.party); set('往来名称', entry.partyName ?? '') }
    if (entry.budget) {
      set('预算项目编码', '321322220000100002079'); set('预算项目名称', '其他对个人和家庭补助')
      set('支出功能分类编码', '2050204'); set('支出功能分类名称', '高中教育')
      set('资金性质编码', '2'); set('资金性质名称', '财政专户管理资金')
    }
    if (entry.economic) { set('部门支出经济分类（账务）编码', '30199'); set('部门支出经济分类（账务）名称', '其他工资福利支出') }
    return row
  })
  // 导入表只保留标准列名及分录，不插入纸质报表标题、合计或说明。
  return { name: '凭证', rows: [COLUMNS, ...rows], moneyColumns: [5, 6], groups: [], notes: [] }
}
