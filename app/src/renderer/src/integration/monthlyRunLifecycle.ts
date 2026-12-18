// 工资报账记录的月结共享逻辑。
//
// 原本内嵌在 MonthlyPayrollPage.vue，现抽出供工资业务页复用。
// 逻辑只涉及本地 DB 与文件操作，与一体化 webview 登录状态无关。

import { ElMessage, ElMessageBox } from 'element-plus'
import type { MonthlyPayrollRun, MonthlyPayrollWorksheetPeriodAdvance } from '@shared/types'

export function canArchiveRun(row: MonthlyPayrollRun): boolean {
  return Boolean(!row.archivedAt && !row.isOutdated && row.sourceSocialPath && row.insuranceImportPath)
}

/** 月结：检查 → 确认 → 归档。成功返回归档后的 run；取消/失败/不可月结返回 null。 */
export async function archiveRunInteractive(row: MonthlyPayrollRun): Promise<MonthlyPayrollRun | null> {
  if (!canArchiveRun(row)) {
    ElMessage.warning(row.isOutdated ? '本月报表已过期，请重新生成报表后再月结' : '社保文件未补齐，当前只是工资阶段结果，不能月结')
    return null
  }
  try {
    await ElMessageBox.confirm(
      `${row.year}年${row.month}月结后，本月不能再报账或重新生成报表。`,
      '工资月结',
      { type: 'warning', confirmButtonText: '确认月结', cancelButtonText: '取消' }
    )
  } catch {
    return null
  }
  try {
    const archived = await window.salaryApi.archiveMonthlyPayrollRun(row.id)
    ElMessage.success(`已月结 ${archived.files.length} 个文件${periodAdvanceMessage(archived.periodAdvance)}`)
    return archived.run
  } catch (error) {
    if (error instanceof Error) ElMessage.error(error.message)
    return null
  }
}

function periodAdvanceMessage(periodAdvance: MonthlyPayrollWorksheetPeriodAdvance | undefined): string {
  if (!periodAdvance) return ''
  const rows = periodAdvance.worksheetRows
    .map((item) => `${item.worksheetName}${item.rowCount}行`)
    .join('、')
  return `；工资数据已前滚至${periodAdvance.to.year}年${periodAdvance.to.month}月（${rows}）`
}
