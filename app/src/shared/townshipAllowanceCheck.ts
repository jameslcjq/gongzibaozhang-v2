/**
 * 乡镇补贴核对：乡镇补贴表算出的新标准（+ 边远乡镇补贴标准），对比工资里**实际在发**的金额。
 *
 * 旧做法只能在乡镇补贴表里看「新标准 ≠ 原标准」，比的是表自己记的上一年，
 * 去年漏调的人今年就不会再冒出来。这里直接拿工资比：
 *   应发其他一 = 乡镇补贴新标准（不在表里的人为 0）+ 边远乡镇补贴标准（所有人相同，0 表示本单位没有）
 * 本地在职工资里乡镇补贴和边远补贴合在「其他一」，备注一写「乡镇补贴」；
 * 工资表里分别是「农村教师补贴」「边远补贴」两列。
 *
 * 只看 001 工资批次。其他一被别的补贴占用（备注一不是空也不是「乡镇补贴」）的行不碰，列出来提醒。
 */

export const TOWNSHIP_REMARK = '乡镇补贴'

export type TownshipTableRow = {
  idCard: string
  name: string
  newStandard: number | null
  status: string
}

export type TownshipActiveRow = {
  idCard: string
  name: string
  otherOne: number
  remark1: string
}

export type TownshipChange = {
  key: string
  idCard: string
  name: string
  current: number
  expected: number
  township: number
  remote: number
  flag: 'normal' | 'decrease' | 'zeroing'
  /** 这人在乡镇补贴表里没有记录（应发只含边远补贴）。 */
  notInTable: boolean
}

export type TownshipCheckResult = {
  changes: TownshipChange[]
  /** 乡镇补贴表里在职、但在职工资 001 里没有的人（可能已调出，表未更新）。 */
  tableOnly: Array<{ idCard: string; name: string }>
  warnings: string[]
}

const INACTIVE_STATUS = /退休|调出|去世|离职|其他/

export function checkTownshipAllowance(input: {
  table: TownshipTableRow[]
  active: TownshipActiveRow[]
  remoteStandard: number
}): TownshipCheckResult {
  const warnings: string[] = []
  const tableByIdCard = new Map<string, TownshipTableRow[]>()
  const noIdCard: string[] = []
  for (const row of input.table) {
    if (row.status && INACTIVE_STATUS.test(row.status)) continue
    if (!row.idCard) {
      noIdCard.push(row.name)
      continue
    }
    tableByIdCard.set(row.idCard, [...(tableByIdCard.get(row.idCard) ?? []), row])
  }
  if (noIdCard.length) {
    warnings.push(`乡镇补贴表里 ${names(noIdCard)} 没有身份证号，无法核对，请先在乡镇补贴页「补全身份证号」`)
  }

  const activeByIdCard = new Map<string, TownshipActiveRow[]>()
  for (const row of input.active) activeByIdCard.set(row.idCard, [...(activeByIdCard.get(row.idCard) ?? []), row])

  const remote = round(Math.max(0, input.remoteStandard))
  const changes: TownshipChange[] = []
  const occupied: string[] = []
  const duplicates: string[] = []
  for (const [idCard, rows] of activeByIdCard) {
    if (rows.length > 1) {
      duplicates.push(rows[0].name || idCard)
      continue
    }
    const row = rows[0]
    const tableRows = tableByIdCard.get(idCard) ?? []
    if (tableRows.length > 1) {
      duplicates.push(row.name || idCard)
      continue
    }
    const remark = row.remark1.trim()
    if (remark && remark !== TOWNSHIP_REMARK) {
      occupied.push(`${row.name}（${remark}）`)
      continue
    }
    const township = round(tableRows[0]?.newStandard ?? 0)
    const expected = round(township + remote)
    const current = round(row.otherOne)
    if (Math.round(current * 100) === Math.round(expected * 100)) continue
    changes.push({
      key: idCard,
      idCard,
      name: row.name,
      current,
      expected,
      township,
      remote,
      flag: expected === 0 && current !== 0 ? 'zeroing' : expected < current ? 'decrease' : 'normal',
      notInTable: tableRows.length === 0
    })
  }
  if (occupied.length) {
    warnings.push(`${names(occupied)} 的「其他一」记的是别的补贴（见括号里的备注一），未核对乡镇补贴，请人工处理`)
  }
  if (duplicates.length) {
    warnings.push(`${names(duplicates)} 在在职工资 001 批次或乡镇补贴表里有多条记录，未核对，请先清理`)
  }
  const tableOnly = [...tableByIdCard.entries()]
    .filter(([idCard]) => !activeByIdCard.has(idCard))
    .map(([idCard, rows]) => ({ idCard, name: rows[0].name }))
  return { changes, tableOnly, warnings }
}

function round(value: number): number {
  return Math.round((Number.isFinite(value) ? value : 0) * 100) / 100
}

function names(list: string[]): string {
  return list.length > 8 ? `${list.slice(0, 8).join('、')} 等 ${list.length} 人` : list.join('、')
}
