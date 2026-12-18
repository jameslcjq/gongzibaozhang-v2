// 一体化对接所需的单位设置子集（从工资系统 UnitSettings 抽取与凭证相关字段，去掉工资专用项）。
export type UnitSettings = {
  /** 单位全称（凭证/查验匹配用） */
  unitFullName: string
  /** 一体化导入用的单位编码 */
  unitImportCode: string
  /** 在职功能科目编码 */
  functionCode: string
  /** 退休功能科目编码 */
  retiredFunctionCode: string
  retiredFunctionName?: string
  schoolLevel?: string
  budgetActiveCode?: string
  budgetRetiredCode?: string
}
