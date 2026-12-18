/** 只合并支付行；逐险种核对和记账分录不受影响。不同科目、账户等任何其他列不合并。 */
export function groupInsurancePaymentRows(rows: Array<Array<string | number>>, prefix: string): Array<Array<string | number>> {
  const groups = new Map<string, { row: Array<string | number>; labels: string[]; cohort: string; side: string; family: string; cents: number }>()
  for (const original of rows) {
    const summary = String(original[4] ?? '')
    const amount = Number(original[5])
    if (!summary.startsWith(prefix) || !Number.isFinite(amount) || Math.abs(amount * 100 - Math.round(amount * 100)) > 0.0001) throw new Error('保险支付摘要或金额无效，不能汇总')
    const item = summary.slice(prefix.length)
    const cohort = item.startsWith('校聘') ? '校聘' : '在职'
    const side = item.includes('个人') ? '个人' : '单位'
    const family = /公积金|所得税|个税/.test(item) ? item : /养老|年金/.test(item) ? '养老年金' : /医疗|医保|工伤|失业|生育/.test(item) ? '医疗等' : item
    const key = JSON.stringify([cohort, side, family, Math.sign(amount), original.filter((_, index) => index !== 4 && index !== 5)])
    const label = item.replace(/^校聘/, '').replace(/（个人）|（单位）|个人$|单位$/g, '')
    const group = groups.get(key)
    if (group) { group.cents += Math.round(amount * 100); if (!group.labels.includes(label)) group.labels.push(label) }
    else groups.set(key, { row: [...original], labels: [label], cohort, side, family, cents: Math.round(amount * 100) })
  }
  return [...groups.values()].map(({ row, labels, cohort, side, family, cents }) => {
    row[4] = cohort === '校聘' && family === '医疗等'
      ? `${prefix}${cohort}医保等四险${side}`
      : `${prefix}${cohort}${labels.join('、')}（${side}）`
    row[5] = cents / 100
    return row
  })
}
