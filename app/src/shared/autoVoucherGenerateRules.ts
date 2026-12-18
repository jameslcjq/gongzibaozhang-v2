export const AUTO_VOUCHER_GENERATE_SCHEMA_VERSION = 1
export const AUTO_VOUCHER_GENERATE_LIBRARY_VERSION = '2026.06.22.1'

export type AutoVoucherGenerateField =
  | 'gov_exp_eco_code'
  | 'gov_exp_eco_name'
  | 'expense_eco_code'
  | 'expense_eco_name'
  | 'bill_type'
  | 'payee_name'
  | 'summary'

export type AutoVoucherGenerateOperator = 'equals' | 'contains' | 'containsAny' | 'notContains'

export type AutoVoucherGenerateCondition = {
  field: AutoVoucherGenerateField
  operator: AutoVoucherGenerateOperator
  value: string | string[]
}

export type AutoVoucherGenerateAction =
  | { type: 'include' }
  | { type: 'exclude' }
  | { type: 'setExpenseEco'; code: string; name: string; id?: string }

export type AutoVoucherGenerateRuleOrigin = 'system' | 'user'

export type AutoVoucherGenerateRule = {
  id: string
  name: string
  enabled: boolean
  priority: number
  origin: AutoVoucherGenerateRuleOrigin
  systemVersion?: string
  userModified?: boolean
  updatedAt?: string
  conditions: AutoVoucherGenerateCondition[]
  actions: AutoVoucherGenerateAction[]
}

export type AutoVoucherGenerateSettings = {
  groupBy: 'expenseEcoCode'
  summaryTemplate: string
  attachmentCount: 'selectedRowCount'
}

export type AutoVoucherGenerateRuleLibrary = {
  kind: 'auto-voucher-generate-rules'
  schemaVersion: number
  libraryVersion: string
  name: string
  generation: AutoVoucherGenerateSettings
  rules: AutoVoucherGenerateRule[]
  updatedAt?: string
}

export type AutoVoucherGenerateRuleFileResult =
  | { ok: true; filePath: string; library: AutoVoucherGenerateRuleLibrary }
  | { ok: false; canceled?: boolean; reason: string }

const DEFAULT_GENERATION: AutoVoucherGenerateSettings = {
  groupBy: 'expenseEcoCode',
  summaryTemplate: '支付{{expenseEcoNameWithoutCode}}',
  attachmentCount: 'selectedRowCount'
}

export function createDefaultAutoVoucherGenerateRuleLibrary(): AutoVoucherGenerateRuleLibrary {
  const now = new Date().toISOString()
  return {
    kind: 'auto-voucher-generate-rules',
    schemaVersion: AUTO_VOUCHER_GENERATE_SCHEMA_VERSION,
    libraryVersion: AUTO_VOUCHER_GENERATE_LIBRARY_VERSION,
    name: '自动生成凭证规则库',
    generation: { ...DEFAULT_GENERATION },
    rules: [
      {
        id: 'R-EXCLUDE-PAY-REFUND',
        name: '排除支付退款',
        enabled: true,
        priority: 5,
        origin: 'system',
        systemVersion: AUTO_VOUCHER_GENERATE_LIBRARY_VERSION,
        userModified: false,
        updatedAt: now,
        conditions: [
          { field: 'bill_type', operator: 'contains', value: '支付退款' }
        ],
        actions: [{ type: 'exclude' }]
      },
      {
        id: 'R-INCLUDE-GOV-50502',
        name: '只处理政府经济分类50502商品和服务支出',
        enabled: true,
        priority: 10,
        origin: 'system',
        systemVersion: AUTO_VOUCHER_GENERATE_LIBRARY_VERSION,
        userModified: false,
        updatedAt: now,
        conditions: [
          { field: 'gov_exp_eco_code', operator: 'equals', value: '50502' }
        ],
        actions: [{ type: 'include' }]
      },
      {
        id: 'R-SECURITY-30209',
        name: '保安安保改物业管理费',
        enabled: true,
        priority: 20,
        origin: 'system',
        systemVersion: AUTO_VOUCHER_GENERATE_LIBRARY_VERSION,
        userModified: false,
        updatedAt: now,
        conditions: [
          { field: 'payee_name', operator: 'containsAny', value: ['保安', '安保'] }
        ],
        actions: [{ type: 'setExpenseEco', code: '30209', name: '物业管理费', id: '24' }]
      }
    ],
    updatedAt: now
  }
}

export function normalizeAutoVoucherGenerateRuleLibrary(input: unknown): AutoVoucherGenerateRuleLibrary {
  const fallback = createDefaultAutoVoucherGenerateRuleLibrary()
  if (!input || typeof input !== 'object') return fallback

  const source = input as Partial<AutoVoucherGenerateRuleLibrary>
  const rawRules = Array.isArray(source.rules) ? source.rules : []
  const normalizedRules = rawRules
    .map((rule, index) => normalizeRule(rule, index))
    .filter((rule): rule is AutoVoucherGenerateRule => !!rule)

  const mergedRules = mergeWithDefaultRules(normalizedRules.length ? normalizedRules : fallback.rules)

  return {
    kind: 'auto-voucher-generate-rules',
    schemaVersion: AUTO_VOUCHER_GENERATE_SCHEMA_VERSION,
    libraryVersion: AUTO_VOUCHER_GENERATE_LIBRARY_VERSION,
    name: cleanText(source.name) || fallback.name,
    generation: normalizeGeneration(source.generation),
    rules: mergedRules.sort((a, b) => a.priority - b.priority),
    updatedAt: cleanText(source.updatedAt) || new Date().toISOString()
  }
}

function mergeWithDefaultRules(rules: AutoVoucherGenerateRule[]): AutoVoucherGenerateRule[] {
  const defaults = createDefaultAutoVoucherGenerateRuleLibrary().rules
  const byId = new Map(rules.map((rule) => [rule.id, rule]))
  const output: AutoVoucherGenerateRule[] = []
  const used = new Set<string>()

  for (const defaultRule of defaults) {
    const existing = byId.get(defaultRule.id)
    if (!existing) {
      output.push(defaultRule)
    } else if (existing.origin === 'system' && !existing.userModified) {
      output.push({
        ...defaultRule,
        enabled: existing.enabled,
        priority: existing.priority || defaultRule.priority,
        updatedAt: existing.updatedAt || defaultRule.updatedAt
      })
    } else {
      output.push(existing)
    }
    used.add(defaultRule.id)
  }

  for (const rule of rules) {
    if (!used.has(rule.id)) output.push(rule)
  }

  return output
}

function normalizeGeneration(input: unknown): AutoVoucherGenerateSettings {
  if (!input || typeof input !== 'object') return { ...DEFAULT_GENERATION }
  const source = input as Partial<AutoVoucherGenerateSettings>
  return {
    groupBy: 'expenseEcoCode',
    summaryTemplate: cleanText(source.summaryTemplate) || DEFAULT_GENERATION.summaryTemplate,
    attachmentCount: 'selectedRowCount'
  }
}

function normalizeRule(input: unknown, index: number): AutoVoucherGenerateRule | null {
  if (!input || typeof input !== 'object') return null
  const source = input as Partial<AutoVoucherGenerateRule>
  const id = cleanText(source.id) || `R-AUTO-${Date.now()}-${index}`
  const origin: AutoVoucherGenerateRuleOrigin = source.origin === 'user' ? 'user' : 'system'
  return {
    id,
    name: cleanText(source.name) || '未命名规则',
    enabled: source.enabled !== false,
    priority: Number.isFinite(Number(source.priority)) ? Number(source.priority) : (index + 1) * 10,
    origin,
    systemVersion: cleanText(source.systemVersion) || (origin === 'system' ? AUTO_VOUCHER_GENERATE_LIBRARY_VERSION : ''),
    userModified: source.userModified === true || origin === 'user',
    updatedAt: cleanText(source.updatedAt),
    conditions: cleanConditions(source.conditions),
    actions: cleanActions(source.actions)
  }
}

function cleanConditions(value: unknown): AutoVoucherGenerateCondition[] {
  if (!Array.isArray(value)) return []
  return value
    .map((item) => {
      if (!item || typeof item !== 'object') return null
      const source = item as Partial<AutoVoucherGenerateCondition>
      const field = cleanField(source.field)
      const operator = cleanOperator(source.operator)
      const conditionValue = cleanConditionValue(source.value)
      if (!field || (Array.isArray(conditionValue) ? !conditionValue.length : !conditionValue)) return null
      return { field, operator, value: conditionValue }
    })
    .filter((item): item is AutoVoucherGenerateCondition => !!item)
}

function cleanActions(value: unknown): AutoVoucherGenerateAction[] {
  if (!Array.isArray(value)) return []
  return value
    .map((item): AutoVoucherGenerateAction | null => {
      if (!item || typeof item !== 'object') return null
      const source = item as Partial<AutoVoucherGenerateAction> & { code?: unknown; name?: unknown; id?: unknown }
      if (source.type === 'include' || source.type === 'exclude') return { type: source.type }
      if (source.type === 'setExpenseEco') {
        const code = cleanCode(source.code)
        const name = cleanText(source.name)
        if (!code || !name) return null
        return { type: 'setExpenseEco', code, name, id: cleanText(source.id) }
      }
      return null
    })
    .filter((item): item is AutoVoucherGenerateAction => !!item)
}

function cleanField(value: unknown): AutoVoucherGenerateField | '' {
  if (
    value === 'gov_exp_eco_code' ||
    value === 'gov_exp_eco_name' ||
    value === 'expense_eco_code' ||
    value === 'expense_eco_name' ||
    value === 'bill_type' ||
    value === 'payee_name' ||
    value === 'summary'
  ) return value
  return ''
}

function cleanOperator(value: unknown): AutoVoucherGenerateOperator {
  if (value === 'contains' || value === 'containsAny' || value === 'notContains') return value
  return 'equals'
}

function cleanConditionValue(value: unknown): string | string[] {
  if (Array.isArray(value)) return Array.from(new Set(value.map(cleanText).filter(Boolean)))
  return cleanText(value)
}

function cleanText(value: unknown): string {
  return String(value ?? '').replace(/\s+/g, ' ').trim()
}

function cleanCode(value: unknown): string {
  return String(value ?? '').replace(/[^0-9A-Za-z]/g, '').toUpperCase()
}
