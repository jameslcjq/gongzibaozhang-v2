import { moduleFeatures } from '@shared/moduleFeatures'

export type ModuleGroup = {
  key: string
  label: string
  tables: string[]
  hidden?: boolean
}

const baseModules: ModuleGroup[] = [
  { key: 'integration', label: '一体化系统', tables: [] },
  { key: 'integrated', label: '工资数据', tables: ['在职工资', '退休工资', '其他工资'] },
  { key: 'payroll', label: '工资业务', tables: [] },
  { key: 'budgetCheck', label: '经费检测', tables: [] },
  { key: 'budget', label: '预算管理', tables: [] },
  { key: 'archive', label: '工资档案', tables: [] },
  { key: 'township', label: '乡镇补贴', tables: ['乡镇补贴'], hidden: true },
  {
    key: 'housing',
    label: '退休房补',
    tables: ['新房补'],
    hidden: true
  },
  {
    key: 'lookups',
    label: '基础对照表',
    tables: ['乡镇工作年限对照', '学校对照表'],
    hidden: true
  }
]

export const modules: ModuleGroup[] = baseModules.map((module) =>
  (module.key === 'integrated' ||
    module.key === 'payroll' ||
    module.key === 'budgetCheck' ||
    module.key === 'budget') &&
  !moduleFeatures.payroll
    ? { ...module, hidden: true }
    : module
)

export const visibleModules = modules.filter((module) => !module.hidden)

export const nonWorksheetModuleKeys = new Set(['integration', 'payroll', 'budgetCheck', 'budget', 'archive'])

const worksheetDisplayNames: Record<string, string> = {
  在职工资: '在职工资',
  退休工资: '退休工资',
  其他工资: '其他工资',
  人员明细导出: '退休人员明细导出',
  新房补: '退休新房补'
}

export function displayWorksheetName(name: string) {
  return worksheetDisplayNames[name] ?? name
}
