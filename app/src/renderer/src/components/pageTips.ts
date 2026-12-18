// 各页面的「操作流程」提示。
//
// **文案写在 src/renderer/src/tips/*.md 里，这些 md 文件是唯一来源。**
// 直接改 md 即可，改完重新构建就生效；这里只负责把 md 解析成结构，不存任何文案。
//
// 两条规矩：
//
// 1. **只给有多步流程的页面写。** 单表增删改（人事信息、银行账号、记账科目之类）
//    写不出有价值的流程说明，硬凑的说明比没有更糟——用户点开一次发现是废话，
//    之后连有内容的那几页也一起不点了。没有文案的页面不显示按钮。
//
// 2. **只写不随状态变的事实。** 当前处于什么状态、下一步该做什么，由页面上的状态提示条
//    实时给出（见 monthlyPayrollGuidance.ts）；这里只讲「按下去会发生什么」，
//    因此不需要任何状态判断，也不会说错。
//
// md 的写法：`# ` 是弹窗标题，`## ` 是每条的小标题，其下的文字是正文，
// 空行分段（段落在界面上会换行显示）。

import annualHousingDownloadMd from '../tips/annual-housing-download.md?raw'
import payrollMonthlyMd from '../tips/payroll-monthly.md?raw'
import payrollRetireeMd from '../tips/payroll-retiree.md?raw'

export type PageTipItem = {
  heading: string
  body: string
}

export type PageTip = {
  /** 弹出框标题。 */
  title: string
  items: PageTipItem[]
}

/**
 * 解析提示用的 markdown 子集。
 *
 * 只认 `# 标题` 与 `## 小标题`，其余非空行按段落收进正文。
 * 中文不需要空格连接，所以同一段内的换行直接拼接；空行才算换段。
 */
export function parsePageTipMarkdown(source: string): PageTip | null {
  const lines = String(source ?? '').split(/\r?\n/)
  let title = ''
  const items: PageTipItem[] = []

  let heading = ''
  let paragraphs: string[] = []
  let buffer: string[] = []

  const flushParagraph = (): void => {
    const text = buffer.join('').trim()
    if (text) paragraphs.push(text)
    buffer = []
  }

  const flushItem = (): void => {
    if (!heading) {
      buffer = []
      paragraphs = []
      return
    }
    flushParagraph()
    const body = paragraphs.join('\n').trim()
    // 只有小标题的条目也保留：精简后的流程可以每步只写一句标题。
    items.push({ heading, body })
    heading = ''
    paragraphs = []
  }

  for (const raw of lines) {
    const line = raw.trim()
    if (line.startsWith('## ')) {
      flushItem()
      heading = line.slice(3).trim()
      continue
    }
    if (line.startsWith('# ')) {
      flushItem()
      title = line.slice(2).trim()
      continue
    }
    if (!line) {
      flushParagraph()
      continue
    }
    if (heading) buffer.push(line)
  }
  flushItem()

  if (!title || items.length === 0) return null
  return { title, items }
}

// 本地数据模式不放工资表：同一份流程只换第 1 步这一句，不另抄一份。
export const PAYROLL_MONTHLY_WORKBOOK_SENTENCE = '将工资表、社保、个税文件放进数据导入目录'
const payrollMonthlyLocalMd = payrollMonthlyMd.replace(PAYROLL_MONTHLY_WORKBOOK_SENTENCE, '将社保、个税文件放进数据导入目录')

const SOURCES: Record<string, string> = {
  'annual.housing-download': annualHousingDownloadMd,
  'payroll.monthly': payrollMonthlyMd,
  'payroll.monthly-local': payrollMonthlyLocalMd,
  'payroll.retiree': payrollRetireeMd
}

export const PAGE_TIPS: Record<string, PageTip> = Object.fromEntries(
  Object.entries(SOURCES)
    .map(([key, source]) => [key, parsePageTipMarkdown(source)] as const)
    .filter((entry): entry is readonly [string, PageTip] => entry[1] !== null)
)

export function getPageTip(key: string | undefined | null): PageTip | null {
  if (!key) return null
  const tip = PAGE_TIPS[key]
  return tip && tip.items.length > 0 ? tip : null
}
