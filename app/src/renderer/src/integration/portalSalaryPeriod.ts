import { formatSalaryPeriod, nextPeriod, type SalaryPeriod } from '@shared/salaryPeriod'
import type { MonthlyPayrollRun } from '@shared/types'

type ObservedPeriod = Partial<SalaryPeriod>

export function localInitializationPeriod(runs: Pick<MonthlyPayrollRun, 'year' | 'month' | 'archivedAt' | 'isOutdated'>[]) {
  const active = runs.find(r => !r.archivedAt && !r.isOutdated)
  if (active) throw new Error(`存在未月结的工资报账记录（${formatSalaryPeriod(active)}），不能重新初始化工资数据`)
  const latest = runs.filter(r => r.archivedAt && !r.isOutdated)
    .sort((a, b) => b.year - a.year || b.month - a.month)[0]
  return latest ? nextPeriod(latest) : undefined
}

export function reconcileSalaryPeriod(observed: ObservedPeriod, local?: SalaryPeriod): ObservedPeriod {
  if (local && ((observed.year && observed.year !== local.year) || (observed.month && observed.month !== local.month))) {
    throw new Error(`一体化工资期（${observed.year ?? '未知'}年${observed.month ?? '未知'}月）与目标工资期（${formatSalaryPeriod(local)}）不一致，请核对登录年度和工资信息维护月份。`)
  }
  return { year: observed.year ?? local?.year, month: observed.month ?? local?.month }
}

// 仅在实际操作时读取工资模块会话及可见工资页面。其他模块的月份和系统时钟均不能代表工资期。
export const portalSalaryPeriodSource = String.raw`
  async function readSalaryPeriod(targetDoc) {
    const years = new Set(), months = new Set()
    function addYear(value) {
      const match = /^(20\d{2})年?$/.exec(String(value || '').trim())
      if (match) years.add(Number(match[1]))
    }
    function addMonth(value) {
      const match = /^(?:(20\d{2})[-/年]?)?(0?[1-9]|1[0-2])(?:月份?)?$/.exec(String(value || '').trim())
      if (match) { addYear(match[1]); months.add(Number(match[2])) }
    }
    function readFields(obj) {
      if (!obj) return
      for (const key of ['set_year','setYear','fiscal_year','fiscalYear','salaryYear','sal_year','year']) addYear(obj[key])
      for (const key of ['salaryMonth','sal_month','salMonth','salary_month','salaryPeriod','salaryYm','month']) addMonth(obj[key])
    }
    try {
      const res = await fetch('/sal-salary-pro-server/grpSalaryController/getCurrenetSession?menuid=1fb8071c09c44932a99439096316db28',
        {credentials:'include', cache:'no-store', signal: AbortSignal.timeout(5000)})
      if (res.ok) {
        const json = await res.json()
        const session = json && (json.data || json.user || json)
        readFields(session)
        readFields(session && session.user)
      }
    } catch (_) { /* 页面仍可能明确显示工资期 */ }
    const visited = new Set()
    function scan(doc) {
      if (!doc || visited.has(doc)) return
      visited.add(doc)
      try {
        const w = doc.defaultView
        const url = new URL(doc.location.href)
        const salary = doc === targetDoc || /\/(salSalaryMain|salSalaryExamineStep1|salSalaryAuditSCZF)\.html$/i.test(url.pathname)
        if (salary || doc === document) {
          addYear(w && w.set_year)
          addYear(w && w.fiscal_year)
          addYear(url.searchParams.get('set_year'))
          addYear(url.searchParams.get('fiscal_year'))
        }
        if (salary) {
          readFields(Object.fromEntries(url.searchParams))
          for (const el of doc.querySelectorAll('input,select')) {
            if (el.type === 'hidden' || !el.getClientRects().length || w?.getComputedStyle?.(el).visibility === 'hidden') continue
            const key = el.name || el.id || ''
            const val = String(el.value || '').replace(/\s+/g,'')
            if (/^(?:set_?year|fiscal_?year|sal(?:ary)?_?year|year)$/i.test(key) || /^20\d{2}年$/.test(val)) addYear(val)
            if (/^(?:sal(?:ary)?_?month|month|salaryPeriod)$/i.test(key) || /月份?$/.test(val)) addMonth(val)
          }
        }
        for (const frame of doc.querySelectorAll('iframe,frame')) {
          if (frame.getClientRects().length && w.getComputedStyle(frame).visibility !== 'hidden') scan(frame.contentDocument)
        }
      } catch (_) { /* 不访问跨域子页面 */ }
    }
    scan(document)
    scan(targetDoc)
    if (years.size > 1 || months.size > 1) throw new Error('一体化登录年度或工资月份存在冲突，请核对当前工资页面并关闭其他工资期的标签页。')
    return { year: Array.from(years)[0], month: Array.from(months)[0] }
  }

  async function verifySalaryPeriod(expected, doc, confirmed = false) {
    if (!expected || !Number.isInteger(expected.year) || expected.year < 2000 || expected.year > 2099 ||
        !Number.isInteger(expected.month) || expected.month < 1 || expected.month > 12) {
      throw new Error('缺少有效的本地工资年月，请核对工资所属期后重试。')
    }
    const observed = await readSalaryPeriod(doc)
    const label = expected.year + '年' + expected.month + '月'
    if ((observed.year && observed.year !== expected.year) || (observed.month && observed.month !== expected.month)) {
      throw new Error('一体化工资期（' + (observed.year || '未知') + '年' + (observed.month || '未知') + '月）与本地 ' + label + ' 不一致，已停止操作。')
    }
    if (!confirmed && (!observed.year || !observed.month)) {
      if (typeof window.confirm !== 'function' || !window.confirm('一体化未完整显示工资年月。请核实登录年度和工资信息维护月份均对应 ' + label + '，确认后继续？')) {
        throw new Error('未确认一体化工资期，已停止操作。')
      }
    }
    return label
  }
`

export function buildSalaryPeriodProbeScript() {
  return `(async () => { ${portalSalaryPeriodSource}
    return await readSalaryPeriod()
  })()`
}
