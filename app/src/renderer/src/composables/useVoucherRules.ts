import type { Ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import {
  normalizeUnifiedRuleLibrary,
  UNIFIED_RULE_LIBRARY_VERSION,
  type UnifiedRuleLibrary
} from '@shared/ruleLibrary'
import {
  createDefaultVoucherCheckRuleLibrary,
  normalizeVoucherCheckRuleLibrary,
  VOUCHER_CHECK_RULE_LIBRARY_VERSION,
  type VoucherBalanceAmountField,
  type VoucherBalanceEquationTarget,
  type VoucherCheckRequiredSubject,
  type VoucherCheckRule,
  type VoucherCheckRuleLibrary
} from '@shared/voucherCheckRules'
import type { AutoVoucherGenerateRuleLibrary } from '@shared/autoVoucherGenerateRules'

export function cloneRule<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

export function newRuleId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.floor(Math.random() * 1000)}`
}

export function ruleTypeText(type: VoucherCheckRule['type']): string {
  if (type === 'keyword-eco') return '关键词经济分类'
  if (type === 'keyword-subject-set') return '关键词科目组合'
  if (type === 'balance-equation') return '余额表勾稽'
  return '固定资产310类'
}

export function splitRuleTokens(value: string): string[] {
  return Array.from(new Set(String(value || '').split(/[,\n，、;；]/).map((item) => item.trim()).filter(Boolean)))
}

export function joinRuleTokens(value?: string[]): string {
  return (value || []).join('，')
}

export function getRuleKeywords(rule: VoucherCheckRule): string {
  return 'keywords' in rule ? joinRuleTokens(rule.keywords) : ''
}

export function setRuleKeywords(rule: VoucherCheckRule, value: string) {
  if ('keywords' in rule) rule.keywords = splitRuleTokens(value)
}

export function getFixedPrefixes(rule: VoucherCheckRule): string {
  return rule.type === 'fixed-asset-capital' ? joinRuleTokens(rule.fixedAssetPrefixes) : ''
}

export function setFixedPrefixes(rule: VoucherCheckRule, value: string) {
  if (rule.type === 'fixed-asset-capital') rule.fixedAssetPrefixes = splitRuleTokens(value)
}

export function getBudgetPrefixes(rule: VoucherCheckRule): string {
  return rule.type === 'fixed-asset-capital' ? joinRuleTokens(rule.budgetExpensePrefixes) : ''
}

export function setBudgetPrefixes(rule: VoucherCheckRule, value: string) {
  if (rule.type === 'fixed-asset-capital') rule.budgetExpensePrefixes = splitRuleTokens(value)
}

export function getAllowedEcoCodes(rule: VoucherCheckRule): string {
  return rule.type === 'fixed-asset-capital' ? joinRuleTokens(rule.allowedEcoCodes) : ''
}

export function setAllowedEcoCodes(rule: VoucherCheckRule, value: string) {
  if (rule.type === 'fixed-asset-capital') rule.allowedEcoCodes = splitRuleTokens(value)
}

export function directionText(direction?: VoucherCheckRequiredSubject['direction']): string {
  if (direction === 'debit') return '借'
  if (direction === 'credit') return '贷'
  return '任意'
}

export function balanceFieldText(field?: VoucherBalanceAmountField): string {
  if (field === 'credit') return '本期贷方'
  if (field === 'sumDebit') return '累计借方'
  if (field === 'sumCredit') return '累计贷方'
  return '本期借方'
}

export function parseBalanceField(value: string): VoucherBalanceAmountField {
  const text = String(value || '').replace(/\s+/g, '')
  if (/累计贷方|贷方累计|sumCredit/i.test(text)) return 'sumCredit'
  if (/累计借方|借方累计|sumDebit/i.test(text)) return 'sumDebit'
  if (/贷方|credit/i.test(text)) return 'credit'
  return 'debit'
}

export function getBalanceSourceFields(rule: VoucherCheckRule): string {
  return rule.type === 'balance-equation'
    ? (rule.sourceFields || []).map(balanceFieldText).join('，')
    : ''
}

export function setBalanceSourceFields(rule: VoucherCheckRule, value: string) {
  if (rule.type !== 'balance-equation') return
  const fields = splitRuleTokens(value).map(parseBalanceField)
  rule.sourceFields = Array.from(new Set(fields.length ? fields : ['debit']))
}

export function balanceTargetLines(rule: VoucherCheckRule): string {
  if (rule.type !== 'balance-equation') return ''
  return rule.targetSubjects
    .map((item) => [item.code, item.name || '', balanceFieldText(item.field)].filter(Boolean).join(' '))
    .join('\n')
}

export function setBalanceTargetLines(rule: VoucherCheckRule, value: string) {
  if (rule.type !== 'balance-equation') return
  const targets: Array<VoucherBalanceEquationTarget | null> = String(value || '').split(/\n+/).map((line) => {
    const text = line.trim()
    if (!text) return null
    const codeMatch = text.match(/[0-9A-Za-z]+/)
    const code = codeMatch ? codeMatch[0].toUpperCase() : ''
    if (!code) return null
    const field = parseBalanceField(text)
    const name = text
      .replace(codeMatch ? codeMatch[0] : '', '')
      .replace(/本期借方发生|本期贷方发生|借方累计发生|贷方累计发生|累计借方|累计贷方|本期借方|本期贷方|借方|贷方|debit|credit|sumDebit|sumCredit/ig, ' ')
      .replace(/\s+/g, ' ')
      .trim()
    return { code, name, field }
  })
  rule.targetSubjects = targets.filter((item): item is VoucherBalanceEquationTarget => !!item)
}

export function subjectLines(rule: VoucherCheckRule): string {
  if (rule.type !== 'keyword-subject-set') return ''
  return rule.requiredSubjects
    .map((item) => [item.code, item.name || '', directionText(item.direction)].filter(Boolean).join(' '))
    .join('\n')
}

export function setSubjectLines(rule: VoucherCheckRule, value: string) {
  if (rule.type !== 'keyword-subject-set') return
  const subjects: Array<VoucherCheckRequiredSubject | null> = String(value || '').split(/\n+/).map((line) => {
    const text = line.trim()
    if (!text) return null
    const direction: VoucherCheckRequiredSubject['direction'] =
      /(^|\s)(贷|credit)(\s|$)/i.test(text)
        ? 'credit'
        : /(^|\s)(借|debit)(\s|$)/i.test(text)
          ? 'debit'
          : 'any'
    const codeMatch = text.match(/[0-9A-Za-z]+/)
    const code = codeMatch ? codeMatch[0].toUpperCase() : ''
    if (!code) return null
    const name = text
      .replace(codeMatch ? codeMatch[0] : '', '')
      .replace(/(^|\s)(借|贷|debit|credit|任意|any)(\s|$)/ig, ' ')
      .replace(/\s+/g, ' ')
      .trim()
    return { code, name, direction }
  })
  rule.requiredSubjects = subjects.filter((item): item is VoucherCheckRequiredSubject => !!item)
}

export function useVoucherRules(deps: {
  voucherRules: Ref<VoucherCheckRule[]>
  voucherRuleLibraryVersion: Ref<string>
  voucherRulesLoading: Ref<boolean>
  voucherRulesSaving: Ref<boolean>
  voucherRulesFileBusy: Ref<boolean>
  autoVoucherRulesEditor: Ref<{
    applyRuleLibrary: (lib: AutoVoucherGenerateRuleLibrary) => void
    getRuleLibrary: () => AutoVoucherGenerateRuleLibrary
  } | null>
}) {
  function applyRuleLibrary(library: UnifiedRuleLibrary) {
    const normalized = normalizeUnifiedRuleLibrary(library)
    deps.voucherRules.value = cloneRule(normalized.voucherCheckRules.rules)
    deps.voucherRuleLibraryVersion.value = normalized.voucherCheckRules.libraryVersion || VOUCHER_CHECK_RULE_LIBRARY_VERSION
    deps.autoVoucherRulesEditor.value?.applyRuleLibrary(normalized.autoVoucherGenerateRules)
  }

  async function loadVoucherRules(isCurrent: () => boolean = () => true): Promise<boolean> {
    deps.voucherRulesLoading.value = true
    try {
      const library = await window.salaryApi.getRuleLibrary()
      if (!isCurrent()) return false
      applyRuleLibrary(library)
      return true
    } catch (error) {
      if (!isCurrent()) return false
      ElMessage.error(error instanceof Error ? error.message : '加载规则库失败')
      // Retain the fallback for display only; caller must not enable saving until a read succeeds.
      applyRuleLibrary(normalizeUnifiedRuleLibrary({
        libraryVersion: UNIFIED_RULE_LIBRARY_VERSION,
        voucherCheckRules: createDefaultVoucherCheckRuleLibrary(),
        autoVoucherGenerateRules: deps.autoVoucherRulesEditor.value?.getRuleLibrary()
      }))
      return false
    } finally {
      if (isCurrent()) deps.voucherRulesLoading.value = false
    }
  }

  function buildVoucherRuleLibrary(): VoucherCheckRuleLibrary {
    return normalizeVoucherCheckRuleLibrary({
      schemaVersion: 3,
      libraryVersion: deps.voucherRuleLibraryVersion.value || VOUCHER_CHECK_RULE_LIBRARY_VERSION,
      rules: deps.voucherRules.value,
      updatedAt: new Date().toISOString()
    })
  }

  async function buildRuleLibrary(): Promise<UnifiedRuleLibrary> {
    const current = await window.salaryApi.getRuleLibrary()
    return normalizeUnifiedRuleLibrary({
      ...current,
      libraryVersion: current.libraryVersion || UNIFIED_RULE_LIBRARY_VERSION,
      voucherCheckRules: buildVoucherRuleLibrary(),
      autoVoucherGenerateRules: deps.autoVoucherRulesEditor.value?.getRuleLibrary() || current.autoVoucherGenerateRules,
      updatedAt: new Date().toISOString()
    })
  }

  async function saveVoucherRules() {
    deps.voucherRulesSaving.value = true
    try {
      applyRuleLibrary(await window.salaryApi.setRuleLibrary(await buildRuleLibrary()))
      ElMessage.success('规则库已保存')
    } catch (error) {
      ElMessage.error(error instanceof Error ? error.message : '保存规则库失败')
    } finally {
      deps.voucherRulesSaving.value = false
    }
  }

  async function exportVoucherRules() {
    deps.voucherRulesFileBusy.value = true
    try {
      applyRuleLibrary(await window.salaryApi.setRuleLibrary(await buildRuleLibrary()))
      const result = await window.salaryApi.exportRuleLibrary()
      if (!result.ok) {
        if (!result.canceled) ElMessage.error(result.reason)
        return
      }
      applyRuleLibrary(result.library)
      ElMessage.success(`规则库已导出：${result.filePath}`)
    } catch (error) {
      ElMessage.error(error instanceof Error ? error.message : '导出规则库失败')
    } finally {
      deps.voucherRulesFileBusy.value = false
    }
  }

  async function importVoucherRules() {
    deps.voucherRulesFileBusy.value = true
    try {
      const result = await window.salaryApi.importRuleLibrary()
      if (!result.ok) {
        if (!result.canceled) ElMessage.error(result.reason)
        return
      }
      applyRuleLibrary(result.library)
      ElMessage.success(`规则库已导入：${result.filePath}`)
    } catch (error) {
      ElMessage.error(error instanceof Error ? error.message : '导入规则库失败')
    } finally {
      deps.voucherRulesFileBusy.value = false
    }
  }

  async function resetVoucherRules() {
    try {
      await ElMessageBox.confirm('将恢复系统内置默认规则，并覆盖当前本地规则库。确定继续吗？', '恢复默认规则', {
        type: 'warning',
        confirmButtonText: '恢复默认',
        cancelButtonText: '取消'
      })
    } catch {
      return
    }
    deps.voucherRulesSaving.value = true
    try {
      applyRuleLibrary(await window.salaryApi.resetRuleLibrary())
      ElMessage.success('已恢复默认规则库')
    } catch (error) {
      ElMessage.error(error instanceof Error ? error.message : '恢复默认规则失败')
    } finally {
      deps.voucherRulesSaving.value = false
    }
  }

  function addVoucherRule(type: VoucherCheckRule['type']) {
    if (type === 'keyword-eco') {
      deps.voucherRules.value.push({
        id: newRuleId('R-ECO'),
        type,
        name: '关键词经济分类',
        enabled: true,
        level: 'warn',
        keywords: [],
        expectedEcoCode: '',
        expectedEcoName: '',
        suggestion: ''
      })
    } else if (type === 'keyword-subject-set') {
      deps.voucherRules.value.push({
        id: newRuleId('R-SUBJECT'),
        type,
        name: '关键词科目组合',
        enabled: true,
        level: 'warn',
        keywords: [],
        requiredSubjects: [],
        expectedBudgetExpenseSubjectCode: '',
        expectedBudgetRevenueSubjectCode: '',
        suggestion: ''
      })
    } else if (type === 'fixed-asset-capital') {
      deps.voucherRules.value.push({
        id: newRuleId('R-FIXED'),
        type,
        name: '固定资产资本性支出',
        enabled: true,
        level: 'warn',
        fixedAssetPrefixes: ['160101', '160102', '160103', '160104', '160105', '160106'],
        budgetExpensePrefixes: ['720'],
        allowedEcoCodes: ['31001', '31002', '31003', '31005', '31006', '31007', '31008', '31009', '31010', '31011', '31012', '31013', '31019', '31021', '31022', '31099'],
        suggestion: '应修改为310类资本性支出。'
      })
    } else {
      deps.voucherRules.value.push({
        id: newRuleId('R-BALANCE'),
        type,
        name: '余额表科目勾稽',
        enabled: true,
        level: 'error',
        sourceCode: '',
        sourceName: '',
        sourceFields: ['credit'],
        targetSubjects: [],
        suggestion: ''
      })
    }
  }

  function duplicateVoucherRule(index: number) {
    const source = deps.voucherRules.value[index]
    if (!source) return
    const copy = cloneRule(source)
    copy.id = newRuleId('R-COPY')
    copy.name = `${copy.name} 副本`
    deps.voucherRules.value.splice(index + 1, 0, copy)
  }

  function removeVoucherRule(index: number) {
    deps.voucherRules.value.splice(index, 1)
  }

  function moveVoucherRule(index: number, offset: number) {
    const target = index + offset
    if (target < 0 || target >= deps.voucherRules.value.length) return
    const [item] = deps.voucherRules.value.splice(index, 1)
    deps.voucherRules.value.splice(target, 0, item)
  }

  return {
    applyRuleLibrary,
    loadVoucherRules,
    saveVoucherRules,
    exportVoucherRules,
    importVoucherRules,
    resetVoucherRules,
    addVoucherRule,
    duplicateVoucherRule,
    removeVoucherRule,
    moveVoucherRule
  }
}
