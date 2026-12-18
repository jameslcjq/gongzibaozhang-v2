function roundMoney(value: number): number {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100
}

export function resolvePersonalTaxHousingFund(
  hasHousingFundField: boolean,
  actualHousingFund: number,
  calculatedHousingFund: number
): number {
  return hasHousingFundField ? roundMoney(actualHousingFund) : roundMoney(calculatedHousingFund)
}
