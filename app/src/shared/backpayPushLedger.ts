import type { MonthlyPayrollPushFileResult } from './types'

/**
 * 补发上传防重复（方案第七节）。
 *
 * 一体化的补发导入是**累加**的：同一笔补发上传两次，就会补两份钱。工资变动导入是"设成某个值"，
 * 重复无害，所以这里只管补发。
 *
 * 识别重复按业务内容而不是文件：重新生成报表会换文件名、新增记录，但一体化里已经累加的补发还在。
 * 一行补发的业务键是「证件号码 | 业务年度 | 月份 | 工资类别」——同一个人同一期同一类别，只要本期
 * 已经上传成功过或结果不明，就不再自动上传（改了金额也一样：要走人工更正，不能把新总额再累加一次）。
 */

export function backpayRowKey(row: ReadonlyArray<string | number>): string {
  // 在职 24 列与退休 8 列模板前五列一致：证件号码、月份、姓名、工资类别、业务年度。
  const idCard = String(row[0] ?? '').replace(/\s+/g, '').toUpperCase()
  const month = Number(row[1])
  const category = String(row[3] ?? '').trim()
  const year = Number(row[4])
  if (!idCard) return ''
  return `${idCard}|${year}|${month}|${category}`
}

export type BackpayBlockInput = {
  rowKeys: string[]
  /** 同一业务月所有记录（含过期、月结、反月结后重生成）的逐文件结果。 */
  periodResults: MonthlyPayrollPushFileResult[]
  period: { year: number; month: number }
  /** 本机最近一次恢复业务数据的时间。 */
  lastRestoreAt: Date | null
  /**
   * 本期有记录的「工资」整体推送成功过、却没有逐文件结果：那是升级前推的，
   * 当时推没推补发、推了哪些行都无从得知。
   */
  legacyPushedWithoutRecords?: boolean
}

export function decideBackpayPushBlock(input: BackpayBlockInput): string | undefined {
  if (input.lastRestoreAt) {
    const periodStart = new Date(input.period.year, input.period.month - 1, 1)
    if (input.lastRestoreAt.getTime() >= periodStart.getTime()) {
      return `本机在 ${formatDate(input.lastRestoreAt)} 恢复过备份，恢复前本期补发是否已上传一体化无法确认，为防止重复累加不自动上传，请到一体化核实后人工处理`
    }
  }
  if (input.legacyPushedWithoutRecords) {
    return '本期工资在升级前已经推送过，当时没有逐文件记录，补发是否已上传一体化无法确认。补发是累加导入，为防止重复不自动上传，请到一体化核实后人工处理'
  }
  const seen = new Map<string, MonthlyPayrollPushFileResult['outcome']>()
  for (const result of input.periodResults) {
    if (result.kind !== 'backpay' && result.kind !== 'retired-backpay') continue
    if (result.outcome === 'failed') continue
    for (const key of result.rowKeys ?? []) {
      if (seen.get(key) !== 'unknown') seen.set(key, result.outcome)
    }
  }
  const hits = input.rowKeys.filter((key) => key && seen.has(key))
  if (!hits.length) return undefined
  const unknown = hits.filter((key) => seen.get(key) === 'unknown').length
  const people = hits.map((key) => key.split('|')[0]).slice(0, 5).join('、')
  const detail = unknown
    ? `其中 ${unknown} 行上次上传结果不明`
    : '这些行本期已上传成功过'
  return `本文件有 ${hits.length} 行补发（${people}${hits.length > 5 ? ' 等' : ''}）本期已经上传过或结果不明（${detail}）。补发在一体化里是累加的，为防止重复不自动上传；如需更正请到一体化核实后人工处理`
}

function formatDate(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}
