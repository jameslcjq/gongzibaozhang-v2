/**
 * 工资数据三张表（在职工资 / 退休工资 / 其他工资）的导入准入规则。
 *
 * 这三张表是**本地权威来源**：日常工资变动先改这里，再送进一体化。因此任何来自
 * 一体化导出文件的导入都不允许改动已有行——那等于让下游把上游盖掉。
 *
 *   表为空   → 全量导入（首次建账 / 清空后重建）
 *   表非空   → **只增不改**：证件号码+工资批次在库里没有的行才插入，已存在的一律跳过
 *
 * 需要整体换一份数据（例如从一体化重新导出全量）时，正规路径是**先清空三张表，
 * 再导入**。清空是独立动作，自带操作日志和回收站，破坏性一步单独承担，不藏在
 * 导入里被顺手触发。
 *
 * 这条规则取代了原先"按切换月判断该不该覆盖"的做法：路径是固定的那几条，
 * 用一个期间开关去管它属于杀鸡用牛刀，何况开关只有一半生效时反而更危险。
 */

export const INTEGRATED_SALARY_WORKSHEET_NAMES = ['在职工资', '退休工资', '其他工资'] as const

export type IntegratedSalaryWorksheetName = (typeof INTEGRATED_SALARY_WORKSHEET_NAMES)[number]

/** `full` = 全量导入；`append-only` = 只插入新行，已有行一律跳过。 */
export type IntegratedSalaryImportMode = 'full' | 'append-only'

const worksheetNames = new Set<string>(INTEGRATED_SALARY_WORKSHEET_NAMES)

export function isIntegratedSalaryWorksheet(name: string | undefined): boolean {
  return worksheetNames.has(String(name ?? ''))
}

/**
 * 该工作表这次导入按什么模式走。
 *
 * @param worksheetName 目标工作表名
 * @param existingRowCount 目标表当前行数
 * @returns 非三张表返回 `undefined`（本规则不适用，按各表原有逻辑走）
 */
export function decideIntegratedSalaryImportMode(
  worksheetName: string | undefined,
  existingRowCount: number
): IntegratedSalaryImportMode | undefined {
  if (!isIntegratedSalaryWorksheet(worksheetName)) return undefined
  // 行数异常（NaN、负数、非有限数）按非空处理（append-only），宁可漏写不可覆盖已有行
  const count = Number(existingRowCount)
  return count === 0 ? 'full' : 'append-only'
}

/** 只增不改时给用户的说明，讲清楚"想整体替换该怎么做"。 */
export function describeAppendOnlyResult(input: {
  worksheetName: string
  inserted: number
  skipped: number
}): string {
  const head = `${input.worksheetName} 已有数据，本次只补入新增人员：新增 ${input.inserted} 行，跳过已存在 ${input.skipped} 行。`
  return input.skipped > 0
    ? `${head}三张工资表是本地权威来源，导入不会改动已有行；确需整体替换请先清空该表再导入。`
    : head
}
