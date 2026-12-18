declare const __PAYROLL_MODULE_ENABLED__: boolean | undefined
declare const __PAYROLL_AUTOMATION_ENABLED__: boolean | undefined

export type BusinessModuleKey = 'payroll'

function flagValue(value: boolean | undefined, fallback = true): boolean {
  return typeof value === 'boolean' ? value : fallback
}

export const moduleFeatures = {
  payroll: flagValue(typeof __PAYROLL_MODULE_ENABLED__ === 'undefined' ? undefined : __PAYROLL_MODULE_ENABLED__),
  payrollAutomation: flagValue(
    typeof __PAYROLL_AUTOMATION_ENABLED__ === 'undefined' ? undefined : __PAYROLL_AUTOMATION_ENABLED__
  )
} as const

export function isBusinessModuleEnabled(moduleKey: BusinessModuleKey): boolean {
  return moduleFeatures[moduleKey]
}

export function isAutomationModuleEnabled(moduleKey: BusinessModuleKey): boolean {
  return moduleKey === 'payroll' ? moduleFeatures.payrollAutomation : false
}
