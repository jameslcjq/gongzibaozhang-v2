import { getPersonnelStatusViews } from '../services/personnelStatus'
import type { WorksheetMeta } from '../../shared/types'

// 工作表「可见视图」顺序编排：app:get-summary 与 worksheet:list-records 共用的共享助手。

/**
 * 只保留「全部」一个视图的工作表。
 *
 * 这些表都没有「人员状态」列，本来也不会被 getPersonnelStatusViews 加上状态视图；
 * 列在这里是为了**把口径写明白**：历史报表按生成时的期间取数，人员状态是「当前最新」口径，
 * 两者不同源。若按当前状态筛选，当时在职、之后退休的人会在界面上凭空消失（表里其实有）。
 * （工资年报曾因此列在这里，该模块已于 2026-09-22 删除。）
 *
 * 一体化退休 / 一体化其他两个旧表名曾经也在这份名单里，它们早已改名为
 * 退休工资 / 其他工资，名单却没跟着改（2026-09-19 清理）。改名后这两张表落到了
 * 下面的兜底分支，好在它们是人员状态的**来源表**、不是目标表，
 * getPersonnelStatusViews 对来源表直接返回元数据里声明的视图，行为没有变化。
 */
const allOnlyWorksheetNames = new Set([
  '退休工资',
  '其他工资',
  '绩效工资',
  '新房补'
])

export function getVisibleViews(item: WorksheetMeta): Array<{
  viewId?: string
  name?: string
}> {
  if (item.name === '在职工资') {
    return getOrderedViews(item, ['全部', '工资(001)', '数币(002)'])
  }
  if (allOnlyWorksheetNames.has(item.name)) {
    return getOrderedViews(item, ['全部'])
  }
  if (item.name === '乡镇补贴') {
    return getOrderedViews(item, ['在职', '当年应调整', '全部'])
  }
  return getPersonnelStatusViews(item).filter((view) => !view.name?.includes('复制'))
}

function getOrderedViews(
  item: WorksheetMeta,
  names: string[]
): Array<{ viewId?: string; name?: string }> {
  const source = [...getPersonnelStatusViews(item), ...(item.views ?? [])]
  const existingByName = new Map(source.map((view) => [view.name, view]))
  return names.map((name) => ({
    ...existingByName.get(name),
    name
  }))
}
