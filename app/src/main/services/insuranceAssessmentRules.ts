import type { AssessmentInput, AssessmentFileDiagnostic, AssessmentPersonDiagnostic, InsuranceField, InsuranceKind } from '../../shared/insuranceAssessment'
import { inspectInsuranceAssessmentWorkbook } from './insuranceAssessmentReadOnly'

export const insuranceFields: InsuranceField[] = ['养老保险缴费', '职业年金缴费', '医疗保险', '失业保险']
// V7 Int(abs(value)*100+0.5), retaining Double arithmetic (no epsilon or new decimal contract).
export const v7Money = (value: number): number => Math.sign(value) * Math.floor(Math.abs(value) * 100 + 0.5) / 100
export function personalMoney(value: unknown): number {
  const text = String(value ?? '').trim().replace(/,/g, '')
  if (!/^\d+(\.\d+)?$/.test(text) || !Number.isFinite(Number(text)) || Number(text) * 100 > Number.MAX_SAFE_INTEGER) throw new Error('个人金额缺失、负数或格式不明确')
  return v7Money(Number(text))
}
export function assessmentMonth(value: unknown): string {
  const text = String(value ?? '').trim()
  const match = /^(\d{4})[-/年]?(\d{2})(?:[-/月]\d{1,2}日?)?$/.exec(text)
  if (!match || Number(match[2]) < 1 || Number(match[2]) > 12) throw new Error('所属月份必须明确为YYYY-MM或YYYYMM')
  return `${match[1]}-${match[2]}`
}
export type AssessedPerson = { idCard: string; name: string; month: string; values: Partial<Record<InsuranceField, number>>; employment?: 'established' | 'employee' | 'temporary' }
function parseLegacyAssessmentFiles(input: AssessmentInput, bytes: Map<string, Buffer>, unitName: string, unitCode: string, context?: AssessmentContext) {
  const medicalRate = context?.largeMedicalMonthlyRate ?? 5
  if (!Number.isFinite(medicalRate) || medicalRate < 0) throw new Error('单位大额医疗月标准无效')
  const blockers: string[] = []
  const entries = new Map<string, { idCard: string; name: string; month: string; amounts: Map<string, number>; medicalMode?: string }>()
  for (const file of input.files) {
    if (!file.kind) { blockers.push('手动兼容模式缺少险种'); continue }
    const inspection = inspectInsuranceAssessmentWorkbook(file.path, bytes.get(file.path))
    if (!inspection.sheets.some(sheet => sheet.headerRow !== null)) blockers.push(`${file.kind} 所选文件没有可识别的核定表头`)
    for (const sheet of inspection.sheets) {
      // Cover/instruction sheets do not count as insurance data.
      if (sheet.headerRow === null) continue
      blockers.push(...sheet.issues.map(issue => `${sheet.sheetName}: ${issue}`))
      for (const row of sheet.rows) {
        try {
          if (row.issues.length) throw new Error(row.issues.join('；'))
          const cell = (field: keyof typeof row.cells) => {
            const cells = row.cells[field]
            if (!cells || cells.length !== 1 || cells[0].formula) throw new Error('缺失或重复列：' + field)
            return cells[0].value
          }
          const idCard = String(cell('identity') ?? '').trim().toUpperCase()
          if (!/^(\d{15}|\d{17}[\dX])$/.test(idCard)) throw new Error('证件号码格式不明确')
          if (input.excludedIds.includes(idCard)) continue
          const name = String(cell('name') ?? '').trim()
          const sourceName = row.cells.unitName ? String(cell('unitName') ?? '').trim() : ''
          const sourceCode = row.cells.unitCode ? String(cell('unitCode') ?? '').trim() : ''
          if ((!sourceName && !sourceCode) || (sourceName && sourceName !== unitName) || (sourceCode && sourceCode !== unitCode)) throw new Error('来源单位不一致')
          const start = assessmentMonth(cell('periodStart')), end = assessmentMonth(cell('periodEnd'))
          // One monthly amount cannot be assumed to cover a cumulative multi-month payment.
          if (start !== end) throw new Error('来源跨月金额不能自动当作每月标准，请提供逐月明细')
          const amount = personalMoney(cell('personalAmount'))
          const key = idCard + '|' + start
          const item = entries.get(key) ?? { idCard, name, month: start, amounts: new Map<string, number>() }
          if (item.name !== name) throw new Error('同证件姓名冲突')
          const existing = item.amounts.get(file.kind)
          if (existing !== undefined && existing !== amount) throw new Error('同人同月同险种金额冲突')
          if (file.kind === 'medical') {
            if (!file.medicalMode || !['included','excluded','separate'].includes(file.medicalMode) || (item.medicalMode && item.medicalMode !== file.medicalMode)) throw new Error('医疗5元含义未明确或冲突')
            item.medicalMode = file.medicalMode
          }
          item.amounts.set(file.kind, amount); entries.set(key, item)
        } catch (error) { blockers.push(`${sheet.sheetName} 第${row.rowNumber}行：${(error as Error).message}`) }
      }
    }
  }
  const people: AssessedPerson[] = []
  for (const item of entries.values()) {
    const amounts = item.amounts
    const pension = input.employment === 'established' ? 'pension-established' : 'pension-employee'
    if (amounts.has('pension-established') && amounts.has('pension-employee')) {
      blockers.push(`${item.name} ${item.month} 同时命中两类养老，需排除冲突来源`)
      continue
    }
    const needed = [pension, 'annuity', 'medical', 'unemployment']
    if (input.employment === 'temporary') {
      blockers.push(`${item.name} 临时人员只生成核对资料，适用险种未经确认不得写正式工资`)
      people.push({ idCard:item.idCard, name:item.name, month:item.month, values: {
        ...(amounts.has(pension) ? {养老保险缴费:amounts.get(pension)!} : {}),
        ...(amounts.has('annuity') ? {职业年金缴费:amounts.get('annuity')!} : {}),
        ...(amounts.has('medical') && item.medicalMode === 'included' ? {医疗保险:amounts.get('medical')!} : {}),
        ...(amounts.has('medical') && item.medicalMode === 'excluded' ? {医疗保险:v7Money(amounts.get('medical')!+medicalRate)} : {}),
        ...(amounts.has('medical') && item.medicalMode === 'separate' && amounts.get('major-medical') === medicalRate ? {医疗保险:v7Money(amounts.get('medical')!+medicalRate)} : {}),
        ...(amounts.has('unemployment') ? {失业保险:amounts.get('unemployment')!} : {})
      } })
      continue
    }
    if (needed.some(kind => !amounts.has(kind))) {
      blockers.push(`${item.name} ${item.month} 缺少适用四项个人金额`); continue
    }
    let medical = amounts.get('medical')!
    if (item.medicalMode === 'excluded') medical = v7Money(medical + medicalRate)
    if (item.medicalMode === 'separate') {
      if (amounts.get('major-medical') !== medicalRate) { blockers.push(`${item.name} 大病单列金额与单位配置不一致`); continue }
      medical = v7Money(medical + medicalRate)
    } else if (amounts.has('major-medical')) { blockers.push(`${item.name} 大病另有记录但未选择单列，需核查`); continue }
    people.push({ idCard: item.idCard, name: item.name, month: item.month, values: {
      养老保险缴费: amounts.get(pension)!, 职业年金缴费: amounts.get('annuity')!, 医疗保险: medical, 失业保险: amounts.get('unemployment')!
    } })
  }
  if (!people.length) blockers.push('没有可核定的完整人员月份记录')
  return { people, blockers: [...new Set(blockers)] }
}

export type AssessmentContext = {
  hasTemporaryStaff: boolean
  largeMedicalMonthlyRate: number
  regularPeople: Array<{ idCard: string; name: string }>
  temporaryPeople: Array<{ idCard: string; name: string; coverage: Partial<Record<'pension' | 'medical' | 'unemployment', boolean | null>> }>
}
export const insuranceKinds: InsuranceKind[] = ['pension-established', 'pension-employee', 'annuity', 'medical', 'unemployment', 'major-medical']
export function detectInsuranceKinds(value: string): InsuranceKind[] {
  const text = value.replace(/\s/g, '')
  const kinds: InsuranceKind[] = []
  if (/机关事业.*养老|养老.*机关事业/.test(text)) kinds.push('pension-established')
  if (/(?:企业|职工).*养老|养老.*(?:企业|职工)/.test(text)) kinds.push('pension-employee')
  if (/职业年金/.test(text)) kinds.push('annuity')
  if (/基本医疗/.test(text)) kinds.push('medical')
  else if (/大额医疗|大病/.test(text)) kinds.push('major-medical')
  if (/失业/.test(text)) kinds.push('unemployment')
  return kinds
}
type MedicalMode = 'included' | 'excluded' | 'separate'
type AutoEntry = { idCard: string; name: string; month: string; amounts: Map<InsuranceKind, number>; medicalMode?: MedicalMode; issues: string[]; excluded: boolean }
function sourceMedicalMode(explicit: string, evidence: string): MedicalMode | undefined {
  const modes = new Set<MedicalMode>()
  const text = evidence.replace(/\s/g, '')
  if (/是否|待确认|待核查|不明|未知/.test(text)) throw new Error('医疗包含方式待核查')
  if (['已包含', '包含', 'included'].includes(explicit)) modes.add('included')
  else if (['未包含', '不包含', 'excluded'].includes(explicit)) modes.add('excluded')
  else if (['单列', 'separate'].includes(explicit)) modes.add('separate')
  else if (explicit) throw new Error('医疗包含方式不明确')
  if (/(?:不含|未含|不包含|未包含)(?:大额医疗|大病)/.test(text)) modes.add('excluded')
  if (/(?:已包含|已含|含)(?:大额医疗|大病)/.test(text.replace(/(?:不含|未含|不包含|未包含)(?:大额医疗|大病)/g, ''))) modes.add('included')
  if (/(?:大额医疗|大病)单列/.test(text)) modes.add('separate')
  if (modes.size > 1) throw new Error('医疗包含方式冲突')
  return [...modes][0]
}
export function parseAssessmentFiles(input: AssessmentInput, bytes: Map<string, Buffer>, unitName: string, unitCode: string, context?: AssessmentContext) {
  if (input.mode !== 'auto') {
    const parsed = parseLegacyAssessmentFiles(input, bytes, unitName, unitCode, context)
    return { ...parsed, files: [] as AssessmentFileDiagnostic[], persons: [] as AssessmentPersonDiagnostic[], missingKinds: [] as InsuranceKind[] }
  }
  if (!context || !Number.isFinite(context.largeMedicalMonthlyRate) || context.largeMedicalMonthlyRate < 0) throw new Error('自动识别缺少有效单位与人员依据')
  const blockers: string[] = [], files: AssessmentFileDiagnostic[] = [], persons: AssessmentPersonDiagnostic[] = []
  const entries = new Map<string, AutoEntry>()
  for (const file of input.files) {
    const diagnostic: AssessmentFileDiagnostic = { path: file.path, kinds: [], issues: [] }
    files.push(diagnostic)
    const inspection = inspectInsuranceAssessmentWorkbook(file.path, bytes.get(file.path))
    if (!inspection.sheets.some(sheet => sheet.headerRow !== null)) diagnostic.issues.push('没有可识别的核定表头')
    for (const sheet of inspection.sheets) {
      if (sheet.headerRow === null) continue
      diagnostic.issues.push(...sheet.issues.map(issue => sheet.sheetName + ': ' + issue))
      for (const row of sheet.rows) {
        try {
          if (row.issues.length) throw new Error(row.issues.join('；'))
          const cell = (field: keyof typeof row.cells, optional = false) => {
            const cells = row.cells[field]
            if (optional && !cells) return ''
            if (!cells || cells.length !== 1 || cells[0].formula) throw new Error('缺失或重复列：' + field)
            return cells[0].value
          }
          const idCard = String(cell('identity') ?? '').trim().toUpperCase()
          if (!/^(\d{15}|\d{17}[\dX])$/.test(idCard)) throw new Error('证件号码格式不明确')
          const name = String(cell('name') ?? '').trim()
          const start = assessmentMonth(cell('periodStart')), end = assessmentMonth(cell('periodEnd'))
          if (start !== end) throw new Error('来源跨月金额不能自动当作每月标准，请提供逐月明细')
          const key = idCard + '|' + start
          const item: AutoEntry = entries.get(key) ?? { idCard, name, month: start, amounts: new Map<InsuranceKind, number>(), issues: [], excluded: input.excludedIds.includes(idCard) }
          entries.set(key, item)
          const source = String(cell('item', true) ?? '') + ' ' + String(cell('category', true) ?? '')
          const kinds = detectInsuranceKinds(source)
          diagnostic.kinds = [...new Set([...diagnostic.kinds, ...kinds])]
          if (item.excluded) continue
          try {
            if (!name || item.name !== name) throw new Error('同证件姓名缺失或冲突')
            const sourceName = String(cell('unitName', true) ?? '').trim(), sourceCode = String(cell('unitCode', true) ?? '').trim()
            if ((!sourceName && !sourceCode) || (sourceName && sourceName !== unitName) || (sourceCode && sourceCode !== unitCode)) throw new Error('来源单位不一致')
            if (kinds.length !== 1) throw new Error('征收项目/征收品目险种不明确或冲突，不能按文件名猜测')
            const kind = kinds[0], amount = personalMoney(cell('personalAmount'))
            const old = item.amounts.get(kind)
            if (old !== undefined && old !== amount) throw new Error('同人同月同险种金额冲突')
            item.amounts.set(kind, amount)
            if (kind === 'medical') {
              const mode = sourceMedicalMode(String(cell('medicalInclusion', true) ?? '').trim(), source)
              if (!mode) throw new Error('医疗大额部分是否包含待核查，须有明确来源证据')
              if (item.medicalMode && item.medicalMode !== mode) throw new Error('医疗包含方式冲突')
              item.medicalMode = mode
            }
          } catch (error) { item.issues.push((error as Error).message) }
        } catch (error) { diagnostic.issues.push(sheet.sheetName + ' 第' + row.rowNumber + '行：' + (error as Error).message) }
      }
    }
    blockers.push(...diagnostic.issues.map(issue => file.path + ': ' + issue))
  }
  const people: AssessedPerson[] = []
  const normalizedId = (id: string) => id.trim().toUpperCase()
  for (const item of entries.values()) {
    const issues = [...item.issues], missingKinds: InsuranceKind[] = []
    let employment: AssessmentPersonDiagnostic['employment'] = 'unresolved'
    if (item.excluded) {
      persons.push({ idCard: item.idCard, name: item.name, month: item.month, employment, missingKinds, issues: [], excluded: true })
      continue
    }
    const regular = context.regularPeople.filter(person => normalizedId(person.idCard) === item.idCard)
    const temporary = context.temporaryPeople.filter(person => normalizedId(person.idCard) === item.idCard)
    const pensionKinds = new Set([...entries.values()].filter(entry => entry.idCard === item.idCard && !entry.excluded).flatMap(entry => [...entry.amounts.keys()].filter(kind => kind === 'pension-established' || kind === 'pension-employee')))
    if (regular.length && temporary.length) issues.push('同时命中正式与临时工资名册，身份冲突')
    else if (!regular.length && !temporary.length) issues.push('未命中实际工资名册，人员身份待核查')
    else if ([...regular, ...temporary].some(person => person.name.trim() !== item.name)) issues.push('证件与工资名册姓名不一致')
    else if (pensionKinds.size > 1) issues.push('同人命中两类养老，人员身份冲突')
    else if (temporary.length) {
      if (!context.hasTemporaryStaff) issues.push('单位未启用临时人员，名册身份待核查')
      else if (temporary.length !== 1) issues.push('临时工资名册同证件重复')
      else if (pensionKinds.has('pension-established')) issues.push('临时人员与机关事业养老冲突')
      else employment = 'temporary'
    } else if (pensionKinds.size === 1) employment = pensionKinds.has('pension-established') ? 'established' : 'employee'
    else issues.push('缺少明确养老类别，正式人员身份待核查')
    const needed: InsuranceKind[] = []
    if (employment === 'established' || employment === 'employee') needed.push(employment === 'established' ? 'pension-established' : 'pension-employee', 'annuity', 'medical', 'unemployment')
    else if (employment === 'temporary') {
      for (const [coverage, kind] of [['pension', 'pension-employee'], ['medical', 'medical'], ['unemployment', 'unemployment']] as const) {
        const flag = temporary[0].coverage[coverage]
        if (flag === true) needed.push(kind)
        else if (flag === false) {
          if ((item.amounts.get(kind) ?? 0) > 0 || (coverage === 'medical' && (item.amounts.get('major-medical') ?? 0) > 0)) issues.push(coverage + '未参保标记与来源金额冲突')
        } else issues.push(coverage + '参保状态未知，适用险种待核查')
      }
      if (item.amounts.has('annuity')) issues.push('临时人员职业年金适用性待核查')
    }
    for (const kind of needed) if (!item.amounts.has(kind)) missingKinds.push(kind)
    if (missingKinds.length) issues.push('缺少适用险种：' + missingKinds.join('、'))
    const values: Partial<Record<InsuranceField, number>> = {}
    const pension = employment === 'established' ? 'pension-established' : 'pension-employee'
    if (item.amounts.has(pension)) values['养老保险缴费'] = item.amounts.get(pension)
    if (item.amounts.has('annuity')) values['职业年金缴费'] = item.amounts.get('annuity')
    if (item.amounts.has('unemployment')) values['失业保险'] = item.amounts.get('unemployment')
    if (employment === 'temporary' && temporary[0].coverage.medical === false) {
      if (item.amounts.has('medical')) values['医疗保险'] = 0
    } else if (item.amounts.has('medical')) {
      const medical = item.amounts.get('medical')!
      if (!item.medicalMode) issues.push('医疗大额部分是否包含待核查')
      else if (item.medicalMode === 'included') {
        if (item.amounts.has('major-medical')) issues.push('医疗已包含但另有大病金额，需核查重复')
        else values['医疗保险'] = medical
      } else if (item.medicalMode === 'excluded') {
        if (item.amounts.has('major-medical')) issues.push('医疗未包含且另有大病记录，需明确单列依据')
        else values['医疗保险'] = v7Money(medical + context.largeMedicalMonthlyRate)
      } else {
        if (!item.amounts.has('major-medical')) { missingKinds.push('major-medical'); issues.push('缺少明确单列大病个人金额') }
        else if (item.amounts.get('major-medical') !== context.largeMedicalMonthlyRate) issues.push('大病单列金额与单位配置不一致')
        else values['医疗保险'] = v7Money(medical + item.amounts.get('major-medical')!)
      }
    } else if (item.amounts.has('major-medical')) issues.push('只有大病记录，缺少基本医疗及包含依据')
    persons.push({ idCard: item.idCard, name: item.name, month: item.month, employment, missingKinds: [...new Set(missingKinds)], issues: [...new Set(issues)], excluded: false })
    blockers.push(...issues.map(issue => item.name + ' ' + item.month + ': ' + issue))
    if (!issues.length && employment !== 'unresolved') people.push({ idCard: item.idCard, name: item.name, month: item.month, employment, values })
  }
  if (!people.length) blockers.push('没有可核定的完整人员月份记录')
  const detected = new Set(files.flatMap(file => file.kinds))
  return { people, blockers: [...new Set(blockers)], files, persons, missingKinds: [...new Set(persons.filter(person => !person.excluded).flatMap(person => person.missingKinds))].filter(kind => !detected.has(kind)) }
}
