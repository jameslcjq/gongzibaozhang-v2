import type { WorksheetField } from './types'

/** 显示名可更新，已发布字段的数据列保持稳定，避免同名字段改名后交换数据。 */
export function getLocalWorksheetColumns(fields: WorksheetField[]) {
  const used = new Map<string, number>()
  return fields.map((field) => {
    const base = field.fieldId === 'budget_active_v2_051'
      ? '基础绩效奖（教师奖励性补贴）'
      : field.name || field.fieldId
    const count = used.get(base) ?? 0
    used.set(base, count + 1)
    return { field, columnName: count === 0 ? base : `${base}_${count + 1}` }
  })
}
