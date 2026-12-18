import type { UnitSettings } from '../../../shared/types'

export type InsuranceImportPayee = {
  name: string
  bank: string
  account: string
}

export function resolveInsuranceImportPayee(
  item: string,
  unit: UnitSettings
): InsuranceImportPayee {
  const socialPayee: InsuranceImportPayee = {
    name: unit.socialPayeeName,
    bank: unit.socialPayeeBank,
    account: unit.socialPayeeAccount
  }

  if (item.includes('公积金')) {
    return {
      name: unit.housingPayeeName,
      bank: unit.housingPayeeBank,
      account: unit.housingPayeeAccount
    }
  }

  if (item.includes('个税') || item.includes('个人所得税')) {
    if (unit.taxPayeeSameAsSocial) return socialPayee
    return {
      name: unit.taxPayeeName || socialPayee.name,
      bank: unit.taxPayeeBank || socialPayee.bank,
      account: unit.taxPayeeAccount || socialPayee.account
    }
  }

  return socialPayee
}
