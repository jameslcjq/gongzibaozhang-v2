export type BudgetPersonCategory = '在职' | '退休' | '遗属'

export type BudgetSalarySourceMode = 'history' | 'current' | 'file'

export type BudgetFieldExpression =
  | { kind: 'constant'; value: number }
  | { kind: 'salaryField'; field: string }
  | { kind: 'salarySum'; fields: string[] }
  | { kind: 'salaryMultiply'; field: string; factor: number }
  | { kind: 'pension' }
  | { kind: 'rentSubsidy' }

export interface BudgetFieldMappingRule {
  targetHeader: string
  expression: BudgetFieldExpression
  /** 仅当存在退休费（人员明细命中且无重复）时才写入，退休表适用 */
  requiresPension?: boolean
}

export interface BudgetSheetMatchRule {
  sheetName: string
  requiredHeaders: string[]
  personStatusForNew?: string
  highlightBlankHeadersOnNew?: string[]
}

export interface BudgetPersonnelAttributeRule {
  isFiscal: string
  isRigid: string
  isPension: string
  isMedical: string
  isInjury: string
}

export interface BudgetPersonnelRulesConfig {
  schemaVersion: 1
  ruleName: string
  description: string
  options: {
    /** 提租补贴比例，默认 0.2 */
    rentSubsidyRate: number
    /** 提租补贴是否见分进元（向上取整到元），默认 true */
    roundRentSubsidyUpToYuan: boolean
    /** 姓名唯一但证件号码不一致时，是否按姓名兜底写数据；false = 只记差异（推荐） */
    acceptNameMatchWhenIdDiffers: boolean
    /** 金额是否按模板风格写成带千分位两位小数的文本（如 6,655.62） */
    formatMoneyAsText: boolean
    /** 是否删除原表中的“合计”行 */
    removeTotalRows: boolean
  }
  sheets: Record<BudgetPersonCategory, BudgetSheetMatchRule>
  personnelDetail: {
    newModeRequiredHeaders: string[]
    newModePeriodHeader: string
    newModeAmountHeader: string
    legacyModeRequiredHeaders: string[]
    legacyModePeriodHeader: string
    legacyModeAmountHeader: string
    legacyModeCategoryHeader: string
    legacyModeCategoryKeyword: string
  }
  salaryColumns: {
    activeMarkerHeaders: string[]
    housingHeader: string
    otherAllowanceHeader: string
    noteHeaders: string[]
    survivorNoteKeywords: string[]
    retiredNoteKeywords: string[]
  }
  changeTypes: {
    added: string
    adjusted: string
    deleted: string
  }
  fieldMappings: Record<BudgetPersonCategory, BudgetFieldMappingRule[]>
  personnelAttributes: Record<BudgetPersonCategory, BudgetPersonnelAttributeRule>
  copyCommonFields: string[]
}

export const DEFAULT_BUDGET_PERSONNEL_RULES: BudgetPersonnelRulesConfig = {
  schemaVersion: 1,
  ruleName: 'V17 财政供养人员更新规则',
  description:
    '基于 9 月新规则 V17：支持多层合并表头、删合计行、新增人员文本防科学计数法、在职交通费 300 与绩效归零由财政重算、退休费自动取最新人员明细并按见分进元算提租补贴。',
  options: {
    rentSubsidyRate: 0.2,
    roundRentSubsidyUpToYuan: true,
    acceptNameMatchWhenIdDiffers: false,
    formatMoneyAsText: true,
    removeTotalRows: true
  },
  sheets: {
    在职: {
      sheetName: '事业在职在编人员信息情况表',
      requiredHeaders: ['姓名', '证件号码', '岗位工资', '薪级工资', '实际执行工资'],
      personStatusForNew: '在岗',
      highlightBlankHeadersOnNew: []
    },
    退休: {
      sheetName: '事业退休人员信息情况表',
      requiredHeaders: ['姓名', '证件号码', '退休费', '上年提租补贴月发放额', '提租补贴'],
      personStatusForNew: '退休',
      highlightBlankHeadersOnNew: ['退休时间']
    },
    遗属: {
      sheetName: '其他人员表',
      requiredHeaders: ['姓名', '证件号码', '遗属生活补助', '小计', '年合计（元）'],
      highlightBlankHeadersOnNew: []
    }
  },
  personnelDetail: {
    newModeRequiredHeaders: ['姓名', '证件号码', '对应费款所属期', '金额'],
    newModePeriodHeader: '对应费款所属期',
    newModeAmountHeader: '金额',
    legacyModeRequiredHeaders: ['姓名', '证件号码', '待遇类别', '待遇标准', '费款所属期'],
    legacyModePeriodHeader: '费款所属期',
    legacyModeAmountHeader: '待遇标准',
    legacyModeCategoryHeader: '待遇类别',
    legacyModeCategoryKeyword: '基本养老金'
  },
  salaryColumns: {
    activeMarkerHeaders: ['岗位工资', '薪级工资'],
    housingHeader: '住房补贴',
    otherAllowanceHeader: '其他一',
    noteHeaders: ['备注一', '备注', '备注二'],
    survivorNoteKeywords: ['遗属', '遗补'],
    retiredNoteKeywords: ['退休', '离休']
  },
  changeTypes: {
    added: '信息增加',
    adjusted: '信息调整',
    deleted: '信息删除'
  },
  fieldMappings: {
    在职: [
      { targetHeader: '岗位工资', expression: { kind: 'salaryField', field: '岗位工资' } },
      { targetHeader: '薪级工资', expression: { kind: 'salaryField', field: '薪级工资' } },
      { targetHeader: '教龄津贴', expression: { kind: 'salaryField', field: '教（工）龄补贴' } },
      { targetHeader: '交通费', expression: { kind: 'constant', value: 300 } },
      { targetHeader: '其他津贴补贴', expression: { kind: 'salaryField', field: '其他一' } },
      { targetHeader: '奖励性绩效工资', expression: { kind: 'constant', value: 0 } },
      { targetHeader: '基础性绩效工资', expression: { kind: 'salarySum', fields: ['岗位津贴', '生活补贴'] } },
      { targetHeader: '实际执行工资', expression: { kind: 'constant', value: 0 } }
    ],
    退休: [
      { targetHeader: '上年提租补贴月发放额', expression: { kind: 'salaryField', field: '住房补贴' } },
      { targetHeader: '退休费', expression: { kind: 'pension' }, requiresPension: true },
      { targetHeader: '提租补贴', expression: { kind: 'rentSubsidy' }, requiresPension: true }
    ],
    遗属: [
      { targetHeader: '遗属生活补助', expression: { kind: 'salaryField', field: '其他一' } },
      { targetHeader: '小计', expression: { kind: 'salaryField', field: '其他一' } },
      { targetHeader: '年合计（元）', expression: { kind: 'salaryMultiply', field: '其他一', factor: 12 } }
    ]
  },
  personnelAttributes: {
    在职: { isFiscal: '是', isRigid: '否', isPension: '是', isMedical: '是', isInjury: '是' },
    退休: { isFiscal: '是', isRigid: '否', isPension: '否', isMedical: '是', isInjury: '否' },
    遗属: { isFiscal: '否', isRigid: '是', isPension: '否', isMedical: '否', isInjury: '否' }
  },
  copyCommonFields: [
    '单位代码',
    '单位名称',
    '性别',
    '民族',
    '进入本单位时间',
    '人员身份',
    '工资级别',
    '工资薪级',
    '是否工资统发',
    '学历',
    '出生日期',
    '参加工作时间',
    '工龄（年）',
    '职务',
    '人员经费保障方式',
    '岗位工资级别',
    '是否特殊岗位',
    '工资卡开户银行',
    '工资卡卡号',
    '财政实际供养形式',
    '在职教职工类型',
    '在职人员属性',
    '隶属处（科）室'
  ]
}

export interface BudgetPersonnelRuleValidationResult {
  ok: boolean
  config?: BudgetPersonnelRulesConfig
  errors: string[]
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string')
}

function validateExpression(expr: unknown, path: string, errors: string[]): void {
  if (!isPlainObject(expr) || !isNonEmptyString(expr.kind)) {
    errors.push(`${path}.expression 必须是带 kind 的对象`)
    return
  }
  switch (expr.kind) {
    case 'constant':
      if (typeof expr.value !== 'number' || !Number.isFinite(expr.value)) {
        errors.push(`${path}.expression.value 必须是有效数字`)
      }
      break
    case 'salaryField':
      if (!isNonEmptyString(expr.field)) {
        errors.push(`${path}.expression.field 必须是非空字符串`)
      }
      break
    case 'salarySum':
      if (!isStringArray(expr.fields) || expr.fields.length === 0) {
        errors.push(`${path}.expression.fields 必须是非空字符串数组`)
      }
      break
    case 'salaryMultiply':
      if (!isNonEmptyString(expr.field)) {
        errors.push(`${path}.expression.field 必须是非空字符串`)
      }
      if (typeof expr.factor !== 'number' || !Number.isFinite(expr.factor)) {
        errors.push(`${path}.expression.factor 必须是有效数字`)
      }
      break
    case 'pension':
    case 'rentSubsidy':
      break
    default:
      errors.push(`${path}.expression.kind 不支持：${String(expr.kind)}`)
  }
}

export function validateBudgetPersonnelRules(input: unknown): BudgetPersonnelRuleValidationResult {
  const errors: string[] = []
  if (!isPlainObject(input)) {
    return { ok: false, errors: ['规则 JSON 根节点必须是对象'] }
  }
  if (input.schemaVersion !== 1) {
    errors.push('schemaVersion 必须为 1')
  }
  if (!isNonEmptyString(input.ruleName)) {
    errors.push('ruleName 必须是非空字符串')
  }
  if (!isPlainObject(input.options)) {
    errors.push('缺少 options 配置块')
  } else {
    if (typeof input.options.rentSubsidyRate !== 'number' || !Number.isFinite(input.options.rentSubsidyRate)) {
      errors.push('options.rentSubsidyRate 必须是有效数字')
    }
    if (typeof input.options.roundRentSubsidyUpToYuan !== 'boolean') {
      errors.push('options.roundRentSubsidyUpToYuan 必须是布尔值')
    }
    if (typeof input.options.acceptNameMatchWhenIdDiffers !== 'boolean') {
      errors.push('options.acceptNameMatchWhenIdDiffers 必须是布尔值')
    }
    if (typeof input.options.formatMoneyAsText !== 'boolean') {
      errors.push('options.formatMoneyAsText 必须是布尔值')
    }
    if (typeof input.options.removeTotalRows !== 'boolean') {
      errors.push('options.removeTotalRows 必须是布尔值')
    }
  }

  const categories: BudgetPersonCategory[] = ['在职', '退休', '遗属']
  if (!isPlainObject(input.sheets)) {
    errors.push('缺少 sheets 配置块')
  } else {
    for (const cat of categories) {
      const sheetRule = input.sheets[cat]
      if (!isPlainObject(sheetRule)) {
        errors.push(`sheets.${cat} 缺失`)
        continue
      }
      if (!isNonEmptyString(sheetRule.sheetName)) errors.push(`sheets.${cat}.sheetName 不能为空`)
      if (!isStringArray(sheetRule.requiredHeaders) || sheetRule.requiredHeaders.length === 0) {
        errors.push(`sheets.${cat}.requiredHeaders 必须是非空字符串数组`)
      }
    }
  }

  if (!isPlainObject(input.personnelDetail)) {
    errors.push('缺少 personnelDetail 配置块')
  } else {
    const pd = input.personnelDetail
    if (!isStringArray(pd.newModeRequiredHeaders) || !pd.newModeRequiredHeaders.length) {
      errors.push('personnelDetail.newModeRequiredHeaders 必须是非空数组')
    }
    if (!isNonEmptyString(pd.newModePeriodHeader) || !isNonEmptyString(pd.newModeAmountHeader)) {
      errors.push('personnelDetail 新版所属期/金额列名不能为空')
    }
    if (!isStringArray(pd.legacyModeRequiredHeaders) || !pd.legacyModeRequiredHeaders.length) {
      errors.push('personnelDetail.legacyModeRequiredHeaders 必须是非空数组')
    }
    if (
      !isNonEmptyString(pd.legacyModePeriodHeader) ||
      !isNonEmptyString(pd.legacyModeAmountHeader) ||
      !isNonEmptyString(pd.legacyModeCategoryHeader)
    ) {
      errors.push('personnelDetail 旧版所属期/金额/待遇类别列名不能为空')
    }
  }

  if (!isPlainObject(input.salaryColumns)) {
    errors.push('缺少 salaryColumns 配置块')
  }

  if (!isPlainObject(input.changeTypes)) {
    errors.push('缺少 changeTypes 配置块')
  } else {
    for (const k of ['added', 'adjusted', 'deleted'] as const) {
      if (!isNonEmptyString(input.changeTypes[k])) errors.push(`changeTypes.${k} 不能为空`)
    }
  }

  if (!isPlainObject(input.fieldMappings)) {
    errors.push('缺少 fieldMappings 配置块')
  } else {
    for (const cat of categories) {
      const mappings = input.fieldMappings[cat]
      if (!Array.isArray(mappings)) {
        errors.push(`fieldMappings.${cat} 必须是数组`)
        continue
      }
      mappings.forEach((item, idx) => {
        if (!isPlainObject(item) || !isNonEmptyString(item.targetHeader)) {
          errors.push(`fieldMappings.${cat}[${idx}].targetHeader 不能为空`)
          return
        }
        validateExpression(item.expression, `fieldMappings.${cat}[${idx}]`, errors)
      })
    }
  }

  if (!isPlainObject(input.personnelAttributes)) {
    errors.push('缺少 personnelAttributes 配置块')
  } else {
    for (const cat of categories) {
      const attr = input.personnelAttributes[cat]
      if (!isPlainObject(attr)) {
        errors.push(`personnelAttributes.${cat} 缺失`)
        continue
      }
      for (const k of ['isFiscal', 'isRigid', 'isPension', 'isMedical', 'isInjury'] as const) {
        if (!isNonEmptyString(attr[k])) errors.push(`personnelAttributes.${cat}.${k} 不能为空`)
      }
    }
  }

  if (!isStringArray(input.copyCommonFields)) {
    errors.push('copyCommonFields 必须是字符串数组')
  }

  if (errors.length > 0) {
    return { ok: false, errors }
  }
  return {
    ok: true,
    config: JSON.parse(JSON.stringify(input)) as BudgetPersonnelRulesConfig,
    errors: []
  }
}

export interface BudgetPersonnelDifferenceItem {
  personType: string
  differenceType: string
  name: string
  budgetId: string
  sourceId: string
  source: string
  note: string
}

export interface BudgetPersonnelSheetStats {
  category: BudgetPersonCategory
  sheetName: string
  present: boolean
  existingRows: number
  removedTotalRows: number
  updatedCount: number
  addedCount: number
  adjustedCount: number
  deletedCount: number
  manualCount: number
}

export interface BudgetPersonnelRunSummary {
  periodDigits: string
  fiscalEffectiveDigits: string
  salarySourceLabel: string
  personnelDetailMode: 'new' | 'legacy'
  personnelLatestPeriod: string
  activeUpdated: number
  retiredUpdated: number
  otherUpdated: number
  newAdded: number
  changeAdjusted: number
  changeDeleted: number
  changeManual: number
  diffCount: number
  sheets: BudgetPersonnelSheetStats[]
  warnings: string[]
}

export interface BudgetPersonnelPreviewResult {
  summary: BudgetPersonnelRunSummary
  differences: BudgetPersonnelDifferenceItem[]
}

export interface BudgetPersonnelExportResult {
  budgetOutputPath: string
  differenceOutputPath: string
  summary: BudgetPersonnelRunSummary
  differences: BudgetPersonnelDifferenceItem[]
}

export interface BudgetPersonnelRunInput {
  budgetFilePath: string
  personnelFilePath: string
  salarySourceMode: BudgetSalarySourceMode
  /** salarySourceMode === 'history' 时必填，格式 YYYYMM，如 202609 */
  salaryPeriod?: string
  /** salarySourceMode === 'file' 时必填 */
  salaryFilePath?: string
  /** 6 位财政生效年月，如 202701 */
  fiscalEffectiveMonth: string
  /** 覆盖规则里的提租补贴见分进元开关（可选） */
  roundRentSubsidyUpToYuan?: boolean
}

export interface BudgetPersonnelSalarySourceSummary {
  historyPeriods: Array<{
    period: string
    year: number
    month: number
    rowCount: number
    sealed: boolean
    snapshotSource: 'local' | 'integrated'
  }>
  currentMaster: {
    available: boolean
    period: string
    activeCount: number
    retiredCount: number
    otherCount: number
  }
}

export interface BudgetPersonnelRuleState {
  isCustom: boolean
  ruleFilePath: string
  rules: BudgetPersonnelRulesConfig
  updatedAt: string | null
}
