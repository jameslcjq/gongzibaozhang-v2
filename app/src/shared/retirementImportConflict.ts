/**
 * 在职/退休导入冲突（方案第八节）。
 *
 * 三张工资表导入是"非空只增不改"，同一个人换了表就会被当成新人追加：
 *   - 一体化已经转退休、本地还没点「转退休」：退休数据追加进退休工资，他在在职工资里也还在，
 *     当月可能多发一份在职工资；
 *   - 本地已经转退休、旧的在职文件又被放进导入目录：他会被追加回在职工资。
 *
 * 两种都整份文件拦下（在写入之前），不自动转退休、不提前停发，交人处理。
 * 只看目标表是「退休工资」和「在职工资」的行：拆到「其他工资」的高龄护工费等不是退休转换。
 */

export type RetirementImportRow = {
  idCard: string
  name: string
  target: string
}

export type RetirementImportConflict = {
  idCard: string
  name: string
  direction: 'retired-but-still-active' | 'active-but-already-retired'
}

export function findRetirementImportConflicts(input: {
  rows: RetirementImportRow[]
  activeIdCards: ReadonlySet<string>
  retiredIdCards: ReadonlySet<string>
}): RetirementImportConflict[] {
  const conflicts = new Map<string, RetirementImportConflict>()
  for (const row of input.rows) {
    if (!row.idCard) continue
    if (row.target === '退休工资' && input.activeIdCards.has(row.idCard)) {
      conflicts.set(`r:${row.idCard}`, { idCard: row.idCard, name: row.name, direction: 'retired-but-still-active' })
    }
    if (row.target === '在职工资' && input.retiredIdCards.has(row.idCard)) {
      conflicts.set(`a:${row.idCard}`, { idCard: row.idCard, name: row.name, direction: 'active-but-already-retired' })
    }
  }
  return [...conflicts.values()]
}

export function formatRetirementImportConflicts(conflicts: RetirementImportConflict[]): string {
  const retired = conflicts.filter((item) => item.direction === 'retired-but-still-active')
  const active = conflicts.filter((item) => item.direction === 'active-but-already-retired')
  const names = (items: RetirementImportConflict[]) => {
    const list = items.map((item) => item.name || item.idCard)
    return list.length > 8 ? `${list.slice(0, 8).join('、')} 等 ${list.length} 人` : list.join('、')
  }
  return [
    '导入已暂停，本文件未写入任何数据：',
    retired.length
      ? `${names(retired)} 在文件里是退休人员，但本地「在职工资」里还有记录。请先在在职工资里对他们执行「转退休」，再重新导入。`
      : '',
    active.length
      ? `${names(active)} 在文件里是在职人员，但本地已经转入「退休工资」。这通常是旧的在职文件，请核实后删去这些行再导入。`
      : ''
  ]
    .filter(Boolean)
    .join('\n')
}
