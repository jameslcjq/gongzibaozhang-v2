import type { DeclarationSummary } from '../../../shared/insuranceDeclaration'
import { INSURANCE_ITEMS } from '../../../shared/temporaryPayroll'

const uncertain = (detail = '缺少有效的在职人数或个人代扣依据'): never => { throw new Error(`本期申报无法可靠分离，已停止生成：${detail}。`) }

/** R-GZ-20261018-TEMP: no subtraction using dormant temporary records. */
export function assertRegularDeclarationScope(
  summary: DeclarationSummary,
  active: { headcount: number; personal: Partial<Record<string, number>>; medicalPersonalMerged: number }
): void {
  const entries = Object.values(summary).filter(entry => entry !== undefined)
  if (!entries.length || !Number.isSafeInteger(active.headcount) || active.headcount <= 0 || !Number.isFinite(active.medicalPersonalMerged) || Object.values(active.personal).some(amount => !Number.isFinite(amount))) uncertain()
  for (const entry of entries) {
    const label = INSURANCE_ITEMS.find(item => item.key === entry.item)?.label ?? entry.item
    if (!Number.isFinite(entry.personal) || !Number.isFinite(entry.employer)) uncertain()
    if (entry.item === 'pension-enterprise') uncertain('企业职工养老含校聘部分，但未启用校聘人员或缺少本期拆分依据')
    if (entry.headcountConflict?.length) uncertain(`${label}申报各行人数冲突：${entry.headcountConflict.join('、')}`)
    if (entry.headcount !== active.headcount) uncertain(`${label}申报${entry.headcount}人，在职名册${active.headcount}人，差${entry.headcount - active.headcount}人`)
    if (entry.item === 'medical-basic' || entry.item === 'medical-large') continue
    const regularPersonal = active.personal[entry.item]
    if (entry.personal !== 0 && (regularPersonal === undefined || Math.abs(entry.personal - regularPersonal) >= 0.005)) uncertain(`${label}个人申报${entry.personal}元，在职${regularPersonal ?? '缺少依据'}元`)
  }
  const medical = (summary['medical-basic']?.personal ?? 0) + (summary['medical-large']?.personal ?? 0)
  if (Math.abs(medical - active.medicalPersonalMerged) >= 0.005) uncertain(`医疗个人合计申报${medical}元，在职${active.medicalPersonalMerged}元，差${(medical - active.medicalPersonalMerged).toFixed(2)}元`)
  for (const [item, amount] of Object.entries(active.personal)) {
    if (Math.abs((entries.find(entry => entry.item === item)?.personal ?? 0) - (amount ?? 0)) >= 0.005) uncertain(`${item}个人申报与在职${amount}元不一致或缺行`)
  }
}

/** R-GZ-20261019-SCOPE：只按证件号码分流，不能按姓名猜测或覆盖重复税额。 */
export function partitionPayrollTax<T extends { idCard: string; name: string; taxAmount: number; rowNumber?: number }>(
  rows: readonly T[], regularIds: readonly string[], schoolIds: readonly string[]
): { regular: T[]; school: T[] } {
  const normalize = (id: string) => id.replace(/[\s,]/g, '').toUpperCase()
  const regularIdsSet = new Set(regularIds.map(normalize).filter(Boolean))
  const schoolIdsSet = new Set(schoolIds.map(normalize).filter(Boolean))
  const seen = new Set<string>()
  const result: { regular: T[]; school: T[] } = { regular: [], school: [] }
  for (const row of rows) {
    const id = normalize(row.idCard), location = `个税第${row.rowNumber ?? '?'}行（${row.name}）`
    if (!Number.isFinite(row.taxAmount)) uncertain(`${location}税额无效`)
    if (id && seen.has(id)) uncertain(`${location}证件号码重复，不能分摊税额`)
    if (id) seen.add(id)
    if (regularIdsSet.has(id) && schoolIdsSet.has(id)) uncertain(`${location}同时出现在在职和校聘名册`)
    if (schoolIdsSet.has(id) && schoolIds.filter(value => normalize(value) === id).length > 1) uncertain(`${location}对应校聘工资记录重复，不能分配税额`)
    if (regularIdsSet.has(id)) result.regular.push(row)
    else if (schoolIdsSet.has(id)) {
      if (row.taxAmount < 0) uncertain(`${location}校聘退税${row.taxAmount.toFixed(2)}元，需核实退税凭据，不能直接冲减本期付款`)
      result.school.push(row)
    }
    else if (row.taxAmount !== 0) {
      const withholdingNote = row.taxAmount > 0 ? '，本次工资未代扣。请核对人员归属及缴款状态' : ''
      uncertain(`${location}税额${row.taxAmount.toFixed(2)}元，证件号码无法匹配在职或校聘名册${withholdingNote}`)
    }
  }
  return result
}

export function assertRegularTaxScope(
  rows: readonly { idCard: string; name: string; taxAmount: number }[], regularIds: readonly string[]
): void {
  const ids = new Set(regularIds.map(id => id.replace(/[\s,]/g, '').toUpperCase()).filter(Boolean))
  if (rows.some(row => row.taxAmount !== 0 && !ids.has(row.idCard.replace(/[\s,]/g, '').toUpperCase()))) uncertain('非零个税无法匹配在职名册')
}
