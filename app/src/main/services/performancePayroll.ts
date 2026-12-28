import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync, statSync } from 'node:fs'
import { extname } from 'node:path'
import ExcelJS from 'exceljs'
import * as XLSX from 'xlsx'
import { readExternalWorkbook } from './readExternalWorkbook'
import { assertDevelopmentFilePath } from '../config/developmentIsolation'
import { getDataOutputPath, getUniqueDataOutputPath } from '../config/paths'
import { getDatabase, getDatabaseSync, loadPersonnelStatusIdentitySets } from '../db/connection'
import { readUnitSettings } from './unitSettings'
import { ensureHistorySalaryTables, readPreparedHistoryPeriod } from './historySalary'
import { archiveDataVersion, ensureArchiveUnit } from './archiveService'
import { extractBriefRecordsFromArchiveBatches } from './archivePayrollBridgeService'
import {
  normalizeIdentityValue,
  resolvePersonnelStatus,
  retiredPersonnelStatus,
  transferredPersonnelStatus
} from './personnelStatus'
import { isEligiblePerformanceSalaryRecord } from '../../shared/performancePayrollEligibility'
import { parseSalaryBrief } from '../../shared/salaryBrief'
import { compareYm, isValidYm, nextMonth } from '../../shared/salaryAdjustmentBackpay'
import {
  OFFICIAL_BASIC_SALARY_STANDARDS,
  OFFICIAL_PROBATION_SALARIES,
  applyRaiseTenPercent,
  inferStandardVersionByYm,
  normalizeOfficialPostLevel
} from '../../shared/officialSalaryStandards'
import type {
  IntegratedHistorySalaryDataset,
  IntegratedHistorySalaryPeriod,
  IntegratedHistorySalaryPerson,
  PerformancePayrollGenerateInput,
  PerformancePayrollGenerateResult,
  PerformancePayrollHistoryGenerateInput,
  PerformancePayrollLocalGenerateInput
} from '../../shared/types'

type OutputRowKind = 'SINGLE' | 'PROMO_1' | 'PROMO_2' | 'LEAVE' | 'NEWHIRE'

type OutputRow = {
  kind: OutputRowKind
  sequence: number | ''
  name: string
  idCard: string
  jobSalary: number | ''
  salaryLevel: number | ''
  baseSubtotal: number | ''
  postAllowance: number
  livingAllowance: number
  ruralTeacherAllowance: ''
  monthlyStandardSubtotal: number
  months: number | ''
  annualAmount: number | ''
  remark: string
}

type PersonGroup = {
  sortSequence: number | undefined
  briefRowNumber: number | undefined
  originalOrder: number
  rows: OutputRow[]
}

type DiffLogEntry = {
  category: string
  name: string
  idCard: string
  briefName: string
  appointmentYm: string
  description: string
}

type BriefLiteRecord = NonNullable<PerformancePayrollGenerateInput['briefRecords']>[number]

type PerformancePayrollOptions = {
  checkSources?: () => void
  personnelStatusByIdCard?: ReadonlyMap<string, string>
  resolveStatusByIdCard?: (idCard: string) => string
  /** 目标年度（targetYear）各月本地历史工资中，每人（标准化身份证号）有“事业001基本工资”记录的月份列表（1..12，升序）。 */
  historyMonthsByIdCard?: ReadonlyMap<string, number[]>
  /** 目标年度本地历史工资库中已有数据的月份列表（1..12，升序）。 */
  availableYearMonths?: readonly number[]
}

const headers = [
  '序号',
  '姓名',
  '证件号码',
  '岗位工资',
  '薪级工资',
  '小计',
  '岗位津贴',
  '生活补贴',
  '农村学校教师补贴',
  '月标准小计',
  '计发月份',
  '全年金额',
  '备注'
]

const diffHeaders = ['类别', '姓名', '证件号码', '简表姓名', '任职时间', '说明']

type PeriodReader = (period: IntegratedHistorySalaryPeriod) => ReturnType<typeof readPreparedHistoryPeriod>

// 在所有会更新人员索引及历史表结构的准备操作后取版本，落盘前再检查一次。
export function payrollSourceGuard(getRevision: () => string, files: (string | undefined)[]) {
  const inputs = files.filter((path): path is string => Boolean(path))
  function stamp() {
    return JSON.stringify([getRevision(), ...inputs.map(path => {
      assertDevelopmentFilePath(path)
      const stat = statSync(path, { bigint: true })
      return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].map(String)
    })])
  }
  const initial = stamp()
  return () => {
    if (initial !== stamp()) throw new Error('生成期间工资来源发生变化，请刷新后重新生成')
  }
}

function guardDatabaseAndFiles(db: Awaited<ReturnType<typeof getDatabase>>, files: (string | undefined)[]) {
  return payrollSourceGuard(() => {
    if (getDatabaseSync() !== db || db.inTransaction) throw new Error('工资数据库已切换或正在写入，请刷新后重新生成')
    return archiveDataVersion(db)
  }, files)
}

export async function generatePerformancePayrollFromHistory(
  input: PerformancePayrollHistoryGenerateInput
): Promise<PerformancePayrollGenerateResult> {
  if (samePeriod(input.firstPeriod, input.secondPeriod)) {
    throw new Error('请选择两个不同月份')
  }

  const db = await getDatabase()
  await ensureHistorySalaryTables()
  const unit = await readUnitSettings()
  const archiveBatchIds = (input.archiveBatchIds ?? []).map(id => String(id ?? '').trim()).filter(Boolean)
  const unitKey = String(unit.unitImportCode || unit.unitFullName || '').trim()
  if (archiveBatchIds.length && !unitKey) {
    throw new Error('请先在「单位设置」中配置单位全称或预算编码，再引入工资档案批次')
  }
  const archiveUnit = archiveBatchIds.length ? ensureArchiveUnit(db, unitKey) : undefined
  const resolveStatusByIdCard = await loadPersonnelStatusResolver()
  const checkSources = guardDatabaseAndFiles(db, [input.briefPath, input.templatePath])
  const currentUnit = await readUnitSettings()
  if (unit.unitImportCode !== currentUnit.unitImportCode || unit.unitFullName !== currentUnit.unitFullName) {
    throw new Error('单位已切换，请重新生成')
  }
  const readPeriod: PeriodReader = period => readPreparedHistoryPeriod(db, unit, period)
  const [localFirst, localSecond] = await Promise.all([
    loadLocalHistoryDataset(input.firstPeriod, readPeriod),
    loadLocalHistoryDataset(input.secondPeriod, readPeriod)
  ])
  const missingPeriods = [
    !localFirst ? periodLabel(input.firstPeriod) : '',
    !localSecond ? periodLabel(input.secondPeriod) : ''
  ].filter(Boolean)
  if (missingPeriods.length) {
    throw new Error(`本地历史工资信息表中没有 ${missingPeriods.join('、')} 数据，请先同步本地历史数据`)
  }
  const emptyEligiblePeriods = [
    localFirst && localFirst.people.length === 0 ? periodLabel(input.firstPeriod) : '',
    localSecond && localSecond.people.length === 0 ? periodLabel(input.secondPeriod) : ''
  ].filter(Boolean)
  if (emptyEligiblePeriods.length) {
    throw new Error(
      `${emptyEligiblePeriods.join('、')} 的历史工资信息表中没有工资类别为“事业”的001基本工资批次人员，不能生成绩效工资`
    )
  }

  const excelBriefRecords = input.briefPath ? await readBriefRecordsFromFile(input.briefPath) : []
  let archiveBriefRecords: BriefLiteRecord[] = []
  if (archiveUnit) {
    archiveBriefRecords = extractBriefRecordsFromArchiveBatches(
      db,
      archiveUnit.unitId,
      archiveUnit.unitKey,
      archiveBatchIds,
      {
        includeMismatch: Boolean(input.ignoreArchiveCalibrationIssues),
        targetYear: input.secondPeriod.year
      }
    ).records
  }
  const mergeWarnings: string[] = []
  const briefRecords = mergeExcelAndArchiveBriefRecords(
    excelBriefRecords,
    archiveBriefRecords,
    [...(localFirst?.people ?? []), ...(localSecond?.people ?? [])],
    mergeWarnings
  )
  const targetYear = input.secondPeriod.year
  const yearHistory = await loadTargetYearHistoryMonths(targetYear, readPeriod)
  checkSources()
  return generatePerformancePayrollAsync(
    {
      unitName: unit.unitFullName,
      first: { ...localFirst!, warnings: [...localFirst!.warnings, ...mergeWarnings] },
      second: localSecond!,
      briefRecords,
      preferArchivePriorDecBaseSalary: input.preferArchivePriorDecBaseSalary ?? true,
      templatePath: input.templatePath,
      targetYear
    },
    {
      resolveStatusByIdCard,
      checkSources,
      historyMonthsByIdCard: yearHistory.monthsByIdCard,
      availableYearMonths: yearHistory.availableMonths
    }
  )
}

function hashIdCard(raw: unknown): string {
  const normalized = normalizeIdCard(raw)
  if (normalized.length < 6) return ''
  return createHash('sha256').update(normalized).digest('hex')
}

/**
 * 合并 Excel 调资简表与工资档案记录前先确认人员唯一性：
 * 仅当姓名在简表、档案与工资名单中均唯一（且 personCode 不冲突）时才合并，
 * 避免同名异证人员被按姓名误合并。
 */
export function mergeExcelAndArchiveBriefRecords(
  excelBriefRecords: readonly BriefLiteRecord[],
  archiveBriefRecords: readonly BriefLiteRecord[],
  knownPeople: ReadonlyArray<{ name: string; idCard: string }> = [],
  warnings: string[] = []
): BriefLiteRecord[] | undefined {
  if (!excelBriefRecords.length && !archiveBriefRecords.length) return undefined
  if (!excelBriefRecords.length) return [...archiveBriefRecords]
  if (!archiveBriefRecords.length) return [...excelBriefRecords]

  const idCardsByName = new Map<string, Set<string>>()
  for (const person of knownPeople) {
    const cleanName = normalizeName(person.name)
    const idCard = normalizeIdCard(person.idCard)
    if (!cleanName || !idCard) continue
    const set = idCardsByName.get(cleanName) ?? new Set<string>()
    set.add(idCard)
    idCardsByName.set(cleanName, set)
  }

  const excelByName = new Map<string, BriefLiteRecord[]>()
  for (const rec of excelBriefRecords) {
    const k = normalizeName(rec.name)
    if (!k) continue
    const list = excelByName.get(k) ?? []
    list.push(rec)
    excelByName.set(k, list)
  }

  const archiveByName = new Map<string, BriefLiteRecord[]>()
  for (const rec of archiveBriefRecords) {
    const k = normalizeName(rec.name)
    if (!k) continue
    const list = archiveByName.get(k) ?? []
    list.push(rec)
    archiveByName.set(k, list)
  }

  const allNames = Array.from(new Set([...excelByName.keys(), ...archiveByName.keys()]))
  const merged: BriefLiteRecord[] = []
  for (const k of allNames) {
    const eList = excelByName.get(k) ?? []
    const aList = archiveByName.get(k) ?? []
    if (!eList.length) {
      merged.push(...aList)
      continue
    }
    if (!aList.length) {
      merged.push(...eList)
      continue
    }
    const distinctKnownIds = idCardsByName.get(k)?.size ?? 0
    const prev = eList[0]
    const rec = aList[0]
    const codeConflict =
      Boolean(prev.personCode) &&
      Boolean(rec.personCode) &&
      prev.personCode.trim() !== rec.personCode.trim()
    const isUniquePerson = eList.length === 1 && aList.length === 1 && distinctKnownIds <= 1 && !codeConflict
    if (!isUniquePerson) {
      warnings.push(`简表与档案混用时「${prev.name || rec.name}」存在同名异证或重名冲突，已跳过按姓名合并，请核对人员唯一性`)
      merged.push(...eList, ...aList)
      continue
    }
    const useArchiveAppointment =
      Boolean(rec.appointmentYm) &&
      (!prev.appointmentYm ||
        rec.appointmentYm > prev.appointmentYm ||
        (Boolean(rec.isProbationRegularization) &&
          Boolean(rec.appointmentIsEffectiveYm) &&
          rec.appointmentYm === prev.appointmentYm))
    merged.push({
      ...prev,
      ...(rec.identityHash ? { identityHash: rec.identityHash } : {}),
      appointmentYm: useArchiveAppointment ? rec.appointmentYm : prev.appointmentYm,
      appointmentIsEffectiveYm: useArchiveAppointment
        ? rec.appointmentIsEffectiveYm
        : prev.appointmentIsEffectiveYm,
      workStartYm: prev.workStartYm || rec.workStartYm,
      prePromotionPostAllowance: rec.prePromotionPostAllowance ?? prev.prePromotionPostAllowance,
      janPostAllowance: rec.janPostAllowance ?? prev.janPostAllowance,
      beforePostLevel: rec.beforePostLevel || prev.beforePostLevel,
      afterPostLevel: rec.afterPostLevel || prev.afterPostLevel,
      priorDecBasePostSalary: rec.priorDecBasePostSalary ?? prev.priorDecBasePostSalary,
      priorDecBaseGradeSalary: rec.priorDecBaseGradeSalary ?? prev.priorDecBaseGradeSalary,
      isProbationRegularization: rec.isProbationRegularization || prev.isProbationRegularization,
      amounts: { ...rec.amounts, ...prev.amounts }
    })
  }
  return merged
}

/** 扫描目标年度 1-12 月本地历史工资表，统计每名事业 001 在职人员的实际在岗计发月份。 */
async function loadTargetYearHistoryMonths(
  year: number, readPeriod: PeriodReader
): Promise<{ monthsByIdCard: Map<string, number[]>; availableMonths: number[] }> {
  const monthNumbers = Array.from({ length: 12 }, (_, idx) => idx + 1)
  const monthlyRecords = await Promise.all(
    monthNumbers.map((month) => readPeriod({ year, month }))
  )
  const monthsByIdCard = new Map<string, number[]>()
  const availableMonths: number[] = []
  monthlyRecords.forEach((records, idx) => {
    const month = idx + 1
    if (!records.length) return
    const seenInMonth = new Set<string>()
    for (const record of records) {
      if (!isEligiblePerformanceSalaryRecord(record)) continue
      const id = normalizeIdCard(record.idCard)
      if (!id || seenInMonth.has(id)) continue
      seenInMonth.add(id)
      const list = monthsByIdCard.get(id) ?? []
      list.push(month)
      monthsByIdCard.set(id, list)
    }
    // 仅有退休、校聘或其他批次记录的月份不能证明事业 001 覆盖。
    if (seenInMonth.size > 0) availableMonths.push(month)
  })
  return { monthsByIdCard, availableMonths }
}

async function readBriefRecordsFromFile(briefPath: string): Promise<BriefLiteRecord[]> {
  const workbook = await readExternalWorkbook(briefPath, { type: 'buffer', cellDates: false })
  const sheet = workbook.Sheets[workbook.SheetNames[0]]
  if (!sheet) throw new Error('调资简表是空的')
  const aoa = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: '', raw: true })
  const parsed = parseSalaryBrief(aoa)
  return parsed.records.map((rec) => {
    const normRank = normalizeOfficialPostLevel(rec.rank) || text(rec.rank)
    return {
      rowNumber: rec.rowNumber,
      personCode: rec.personCode,
      name: rec.name,
      workStartYm: rec.workStartYm,
      appointmentYm: rec.appointmentYm,
      ...(normRank ? { afterPostLevel: normRank } : {}),
      amounts: rec.amounts
    }
  })
}

type InvalidAmountField = {
  field: '岗位工资' | '薪级工资' | '岗位津贴' | '生活补贴'
  rawValue: string
}

type ParsedPerformancePerson = IntegratedHistorySalaryPerson & {
  invalidAmountFields?: InvalidAmountField[]
}

function parseStrictMoneyField(
  raw: unknown,
  field: InvalidAmountField['field'],
  invalidFields: InvalidAmountField[]
): number {
  if (raw === null || raw === undefined) return 0
  if (typeof raw === 'number') {
    if (Number.isFinite(raw)) return roundMoney(raw)
    invalidFields.push({ field, rawValue: String(raw) })
    return 0
  }
  const str = String(raw).trim()
  if (!str) return 0
  // 先校验普通数字或合规千分位格式，再去逗号解析，避免把 88,00 / 8,80 / 1,23,4 / 880, 误放大或静默解析。
  const isPlainNumber = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/.test(str)
  const isGroupedNumber = /^[+-]?\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(str)
  if (!isPlainNumber && !isGroupedNumber) {
    invalidFields.push({ field, rawValue: str })
    return 0
  }
  const cleaned = isGroupedNumber ? str.replace(/,/g, '') : str
  const parsed = Number(cleaned)
  if (!Number.isFinite(parsed)) {
    invalidFields.push({ field, rawValue: str })
    return 0
  }
  return roundMoney(parsed)
}

/** 绩效工资只读取已经同步的本地历史工资信息表。 */
async function loadLocalHistoryDataset(
  period: IntegratedHistorySalaryPeriod, readPeriod: PeriodReader
): Promise<IntegratedHistorySalaryDataset | undefined> {
  const records = await readPeriod(period)
  if (!records.length) return undefined
  const eligibleRecords = records.filter((record) => isEligiblePerformanceSalaryRecord(record))
  const first = eligibleRecords[0] ?? records[0]
  return {
    ...period,
    agencyId: '',
    agencyName: first.unitName,
    agencyCode: first.unitCode,
    saltypeId: first.salaryTypeId,
    saltypeName: first.salaryCategory,
    salbatchId: first.batchId,
    salbatchName: first.batchName,
    people: eligibleRecords.map((record): ParsedPerformancePerson => {
      const invalidAmountFields: InvalidAmountField[] = []
      const person: ParsedPerformancePerson = {
        name: record.name,
        idCard: record.idCard,
        jobSalary: parseStrictMoneyField(record.values['岗位工资'], '岗位工资', invalidAmountFields),
        salaryLevel: parseStrictMoneyField(record.values['薪级工资'], '薪级工资', invalidAmountFields),
        postAllowance: parseStrictMoneyField(record.values['岗位津贴'], '岗位津贴', invalidAmountFields),
        livingAllowance: parseStrictMoneyField(record.values['生活补贴'], '生活补贴', invalidAmountFields),
        departmentSequence: sequenceNumber(record.values['部门内序号'])
      }
      if (invalidAmountFields.length) person.invalidAmountFields = invalidAmountFields
      return person
    }),
    sourceRecordCount: records.length,
    warnings: [
      `${periodLabel(period)} 已使用本地历史工资信息表：工资类别为“事业”的001基本工资批次 ${eligibleRecords.length} 人，排除 ${records.length - eligibleRecords.length} 条其他类别或批次记录`
    ]
  }
}

export async function generatePerformancePayrollFromLocal(
  input: PerformancePayrollLocalGenerateInput
): Promise<PerformancePayrollGenerateResult> {
  if (samePeriod(input.firstPeriod, input.secondPeriod)) {
    throw new Error('请选择两个不同月份')
  }
  const db = await getDatabase()
  const resolveStatusByIdCard = await loadPersonnelStatusResolver()
  const checkSources = guardDatabaseAndFiles(db, [
    input.firstWorkbookPath, input.secondWorkbookPath, input.briefPath, input.templatePath
  ])
  const unit = await readUnitSettings()
  const first = await readLocalHistoryWorkbook(input.firstWorkbookPath, input.firstPeriod)
  const second = await readLocalHistoryWorkbook(input.secondWorkbookPath, input.secondPeriod)
  const briefRecords = input.briefPath ? await readBriefRecordsFromFile(input.briefPath) : undefined
  checkSources()
  return generatePerformancePayrollAsync(
    {
      unitName: unit.unitFullName,
      first,
      second,
      briefRecords,
      templatePath: input.templatePath,
      targetYear: input.secondPeriod.year
    },
    { resolveStatusByIdCard, checkSources }
  )
}

type ComputedPlan = {
  outputRows: OutputRow[]
  personCount: number
  matchedCount: number
  changedCount: number
  normalCount: number
  firstMissingCount: number
  secondMissingCount: number
  firstEligibleCount: number
  secondEligibleCount: number
  firstExcludedCount: number
  secondExcludedCount: number
  diffLogs: DiffLogEntry[]
  warnings: string[]
  priorDecMismatchCount: number
  priorDecCorrected: boolean
  unitDisplayName: string
  unitFileStem: string
  targetYear: number
  usedBrief: boolean
}

function buildPerformancePlan(
  input: PerformancePayrollGenerateInput,
  options: PerformancePayrollOptions = {}
): ComputedPlan {
  const warnings = [...input.first.warnings, ...input.second.warnings]
  const diffLogs: DiffLogEntry[] = []
  const firstNormalized = normalizeDataset(input.first, `${periodLabel(input.first)} 第一份`, warnings, diffLogs)
  const secondNormalized = normalizeDataset(input.second, `${periodLabel(input.second)} 第二份`, warnings, diffLogs)
  const conflictedIds = new Set<string>([...firstNormalized.conflictedIds, ...secondNormalized.conflictedIds])
  const firstPeople = firstNormalized.people.filter((person) => !conflictedIds.has(person.idCard))
  const secondPeople = secondNormalized.people.filter((person) => !conflictedIds.has(person.idCard))
  const firstSourceRecordCount = input.first.sourceRecordCount ?? firstPeople.length
  const secondSourceRecordCount = input.second.sourceRecordCount ?? secondPeople.length
  const secondById = new Map(secondPeople.map((person) => [person.idCard, person]))

  const targetYear = Number.isInteger(input.targetYear) ? input.targetYear! : input.second.year
  const yearStartYm = `${targetYear}-01`
  const yearEndYm = `${targetYear}-12`
  const requiredMonthEnd = Math.min(12, Math.max(1, input.second.month))
  const availableMonthSet = new Set(options.availableYearMonths ?? [])
  const missingYearMonths = options.historyMonthsByIdCard
    ? Array.from({ length: requiredMonthEnd }, (_, idx) => idx + 1).filter((m) => !availableMonthSet.has(m))
    : []
  const hasCompleteYearHistory = Boolean(options.historyMonthsByIdCard) && missingYearMonths.length === 0

  const briefRecords = input.briefRecords ?? []
  const usedBrief = briefRecords.length > 0
  const briefByName = new Map<string, BriefLiteRecord[]>()
  const briefByIdentityHash = new Map<string, BriefLiteRecord[]>()
  for (const rec of briefRecords) {
    if (rec.identityHash) {
      const hList = briefByIdentityHash.get(rec.identityHash) ?? []
      hList.push(rec)
      briefByIdentityHash.set(rec.identityHash, hList)
    }
    const clean = normalizeName(rec.name)
    if (!clean) continue
    const list = briefByName.get(clean) ?? []
    list.push(rec)
    briefByName.set(clean, list)
  }

  const payrollIdsByName = new Map<string, Set<string>>()
  for (const person of [...firstPeople, ...secondPeople]) {
    const clean = normalizeName(person.name)
    if (!clean || !person.idCard) continue
    const set = payrollIdsByName.get(clean) ?? new Set<string>()
    set.add(person.idCard)
    payrollIdsByName.set(clean, set)
  }

  const groups: PersonGroup[] = []
  let matchedCount = 0
  let changedCount = 0
  let normalCount = 0
  let secondMissingCount = 0
  let priorDecMismatchCount = 0
  let orderCounter = 0
  const preferArchivePriorDec = Boolean(input.preferArchivePriorDecBaseSalary)

  const matchBrief = (name: string, idCard: string): BriefLiteRecord | undefined => {
    if (!usedBrief) return undefined
    const idHash = hashIdCard(idCard)
    if (idHash) {
      const exactMatches = briefByIdentityHash.get(idHash) ?? []
      if (exactMatches.length === 1) return exactMatches[0]
      if (exactMatches.length > 1) {
        diffLogs.push({
          category: '简表/档案同证重录未关联',
          name,
          idCard,
          briefName: name,
          appointmentYm: '',
          description: `简表/档案中存在 ${exactMatches.length} 条同一证件哈希记录，已跳过自动关联并按前后月口径处理`
        })
        return undefined
      }
    }
    const clean = normalizeName(name)
    const rawCandidates = briefByName.get(clean) ?? []
    // 已绑定其他人员 identityHash 的档案记录绝不能按姓名错配给当前人员。
    const candidates = rawCandidates.filter((rec) => !rec.identityHash || (Boolean(idHash) && rec.identityHash === idHash))
    if (!candidates.length) return undefined
    const sameNamePayrollCount = payrollIdsByName.get(clean)?.size ?? 0
    if (sameNamePayrollCount > 1) {
      diffLogs.push({
        category: '同名异证未自动关联',
        name,
        idCard,
        briefName: name,
        appointmentYm: '',
        description: `工资名单中存在 ${sameNamePayrollCount} 名同名为「${name}」的不同证件人员，未带唯一身份标识的简表记录已跳过自动关联，请人工核对`
      })
      return undefined
    }
    if (candidates.length === 1) return candidates[0]
    diffLogs.push({
      category: '简表重名未关联',
      name,
      idCard,
      briefName: name,
      appointmentYm: '',
      description: `简表中存在 ${candidates.length} 名同名人员，已跳过自动关联并按前后月口径处理`
    })
    return undefined
  }

  for (const first of firstPeople) {
    orderCounter += 1
    const second = secondById.get(first.idCard)
    const bRec = matchBrief(second?.name || first.name, first.idCard)

    // 核对前月实发基本工资与档案记录的上年度12月应执行标准（识别去年12月未及时兑资场景）
    let effectiveFirstJob = first.jobSalary
    let effectiveFirstGrade = first.salaryLevel
    if (bRec && (bRec.priorDecBasePostSalary || bRec.priorDecBaseGradeSalary)) {
      const archJob =
        bRec.priorDecBasePostSalary !== undefined && bRec.priorDecBasePostSalary > 0
          ? roundMoney(bRec.priorDecBasePostSalary)
          : first.jobSalary
      const archGrade =
        bRec.priorDecBaseGradeSalary !== undefined && bRec.priorDecBaseGradeSalary > 0
          ? roundMoney(bRec.priorDecBaseGradeSalary)
          : first.salaryLevel
      const jobDiff = Math.abs(archJob - first.jobSalary) > 0.005
      const gradeDiff = Math.abs(archGrade - first.salaryLevel) > 0.005
      if (jobDiff || gradeDiff) {
        priorDecMismatchCount += 1
        if (preferArchivePriorDec) {
          effectiveFirstJob = archJob
          effectiveFirstGrade = archGrade
        }
        diffLogs.push({
          category: preferArchivePriorDec ? '前月基本工资-已按档案修正' : '前月基本工资-与档案不一致',
          name: second?.name || first.name,
          idCard: first.idCard,
          briefName: bRec.name,
          appointmentYm: bRec.appointmentYm,
          description: preferArchivePriorDec
            ? `前月实发基本工资（岗${first.jobSalary}/薪${first.salaryLevel}）与档案${targetYear - 1}年12月应执行标准（岗${archJob}/薪${archGrade}）不一致，已按勾选选项自动采用档案标准修正`
            : `前月实发基本工资（岗${first.jobSalary}/薪${first.salaryLevel}）与档案${targetYear - 1}年12月应执行标准（岗${archJob}/薪${archGrade}）不一致，疑似去年12月调资未及时兑资；本次按前月实发生成，如需修正请勾选「按档案应执行标准修正」后重算`
        })
      }
    }

    if (!second) {
      secondMissingCount += 1
      const paidMonths = options.historyMonthsByIdCard?.get(normalizeIdCard(first.idCard)) ?? []
      const baseStatus = secondMissingRemark(first.idCard, options, targetYear, hasCompleteYearHistory)
      let months: number | '' = ''
      let statusRemark = baseStatus
      const missingMonthText = missingYearMonths.map((m) => `${m}月`).join('、')
      if (hasCompleteYearHistory) {
        months = paidMonths.length
        if (paidMonths.length > 0) {
          const firstM = paidMonths[0]
          const lastM = paidMonths[paidMonths.length - 1]
          const spanText =
            lastM - firstM + 1 === paidMonths.length
              ? firstM === lastM
                ? `${firstM}月在岗`
                : `${firstM}-${lastM}月在岗`
              : `${firstM}-${lastM}月共${paidMonths.length}个月在岗`
          statusRemark = `${baseStatus}（${spanText}）`
        } else {
          statusRemark = `${baseStatus}（${targetYear}年未在岗）`
        }
      } else if (missingYearMonths.length > 0) {
        statusRemark = `${baseStatus}（缺${missingMonthText}事业001数据，待核）`
      }
      const postV = bRec ? roundMoney(num(bRec.amounts['岗位津贴'])) : first.postAllowance
      const livingV = bRec ? roundMoney(num(bRec.amounts['生活补贴'])) : first.livingAllowance
      groups.push({
        sortSequence: first.departmentSequence,
        briefRowNumber: bRec?.rowNumber,
        originalOrder: orderCounter,
        rows: [
          makeOutputRow({
            kind: 'LEAVE',
            sequence: first.departmentSequence ?? '',
            name: first.name,
            idCard: first.idCard,
            jobSalary: effectiveFirstJob,
            salaryLevel: effectiveFirstGrade,
            postAllowance: postV,
            livingAllowance: livingV,
            months,
            remark: statusRemark
          })
        ]
      })
      diffLogs.push({
        category: '过渡表-退休/调出',
        name: first.name,
        idCard: first.idCard,
        briefName: bRec?.name ?? '',
        appointmentYm: bRec?.appointmentYm ?? '',
        description:
          months !== ''
            ? `前月有此人但后月缺失（${statusRemark}），已按历史工资自动填入计发月份 ${months} 个月`
            : missingYearMonths.length > 0
              ? `前月有此人但后月缺失（${statusRemark}），${targetYear}年缺少 ${missingMonthText} 事业001有效历史数据，计发月份已留空待核`
              : `前月有此人但后月缺失（状态：${statusRemark}），计发月份已留空，填上月数后公式将自动计算小计与全年金额`
      })
      continue
    }

    matchedCount += 1
    secondById.delete(first.idCard)

    if (bRec) {
      const postNew = roundMoney(num(bRec.amounts['岗位津贴']))
      // 兼容“当年1月薪级/满整十年先带涨岗位津贴，年中职称晋升再涨岗位津贴”的双重变动（如 882 -> 972 -> 1024）：
      // 仅当档案记录的年中晋升前津贴（或1月年度晋级后津贴）严格介于去年12月原津贴与最终新津贴之间时，段一取该值，绝不影响其他人员。
      const archivePrePromoPost =
        bRec.prePromotionPostAllowance !== undefined && bRec.prePromotionPostAllowance > 0
          ? roundMoney(bRec.prePromotionPostAllowance)
          : bRec.janPostAllowance !== undefined && bRec.janPostAllowance > 0
            ? roundMoney(bRec.janPostAllowance)
            : undefined
      const postOld =
        archivePrePromoPost !== undefined &&
        archivePrePromoPost > first.postAllowance &&
        archivePrePromoPost < postNew
          ? archivePrePromoPost
          : first.postAllowance
      const livingOld = first.livingAllowance
      const livingNew = roundMoney(num(bRec.amounts['生活补贴']))
      const briefJob = roundMoney(num(bRec.amounts['岗位工资']))
      const jobChanged = roundMoney(briefJob - effectiveFirstJob) !== 0

      if (jobChanged && isValidYm(bRec.appointmentYm)) {
        const effYm = bRec.appointmentIsEffectiveYm ? bRec.appointmentYm : nextMonth(bRec.appointmentYm)
        if (compareYm(effYm, yearEndYm) > 0) {
          normalCount += 1
          const diffDesc = bRec.appointmentIsEffectiveYm
            ? `${bRec.appointmentYm}起薪，次年(${effYm})起执行新标准，本年按原标准`
            : `${bRec.appointmentYm}任职，次月(${effYm})起执行新标准，本年按原标准`
          groups.push({
            sortSequence: first.departmentSequence,
            briefRowNumber: bRec.rowNumber,
            originalOrder: orderCounter,
            rows: [
              makeOutputRow({
                kind: 'SINGLE',
                sequence: first.departmentSequence ?? '',
                name: second.name || first.name,
                idCard: first.idCard,
                jobSalary: effectiveFirstJob,
                salaryLevel: effectiveFirstGrade,
                postAllowance: postOld,
                livingAllowance: livingNew,
                months: 12,
                remark: ''
              })
            ]
          })
          diffLogs.push({
            category: '过渡表-次年执行',
            name: second.name || first.name,
            idCard: first.idCard,
            briefName: bRec.name,
            appointmentYm: bRec.appointmentYm,
            description: diffDesc
          })
        } else if (compareYm(effYm, yearStartYm) <= 0) {
          normalCount += 1
          groups.push({
            sortSequence: first.departmentSequence,
            briefRowNumber: bRec.rowNumber,
            originalOrder: orderCounter,
            rows: [
              makeOutputRow({
                kind: 'SINGLE',
                sequence: first.departmentSequence ?? '',
                name: second.name || first.name,
                idCard: first.idCard,
                jobSalary: effectiveFirstJob,
                salaryLevel: effectiveFirstGrade,
                postAllowance: postNew,
                livingAllowance: livingNew,
                months: 12,
                remark: ''
              })
            ]
          })
        } else {
          changedCount += 1
          const effMonth = Number(effYm.slice(5, 7))
          const oldMonths = effMonth - 1
          const newMonths = 12 - oldMonths
          const remark = buildMidYearPromoRemark({
            effYm,
            oldMonths,
            firstJobSalary: effectiveFirstJob,
            firstPostAllowance: first.postAllowance,
            newJobSalary: briefJob,
            beforePostLevel: bRec.beforePostLevel,
            afterPostLevel: bRec.afterPostLevel,
            targetYear
          })
          groups.push({
            sortSequence: first.departmentSequence,
            briefRowNumber: bRec.rowNumber,
            originalOrder: orderCounter,
            rows: [
              makeOutputRow({
                kind: 'PROMO_1',
                sequence: first.departmentSequence ?? '',
                name: second.name || first.name,
                idCard: first.idCard,
                jobSalary: effectiveFirstJob,
                salaryLevel: effectiveFirstGrade,
                postAllowance: postOld,
                livingAllowance: livingOld,
                months: oldMonths,
                mergedMonthsForBase: oldMonths + newMonths,
                remark
              }),
              makeOutputRow({
                kind: 'PROMO_2',
                sequence: '',
                name: '',
                idCard: '',
                jobSalary: '',
                salaryLevel: '',
                postAllowance: postNew,
                livingAllowance: livingNew,
                months: newMonths,
                remark: ''
              })
            ]
          })
          diffLogs.push({
            category: '过渡表-年中晋级',
            name: second.name || first.name,
            idCard: first.idCard,
            briefName: bRec.name,
            appointmentYm: bRec.appointmentYm,
            description: `${remark}（岗位津贴：${postOld.toFixed(2)} -> ${postNew.toFixed(2)}）`
          })
        }
      } else if (jobChanged) {
        changedCount += 1
        groups.push({
          sortSequence: first.departmentSequence,
          briefRowNumber: bRec.rowNumber,
          originalOrder: orderCounter,
          rows: [
            makeOutputRow({
              kind: 'PROMO_1',
              sequence: first.departmentSequence ?? '',
              name: second.name || first.name,
              idCard: first.idCard,
              jobSalary: effectiveFirstJob,
              salaryLevel: effectiveFirstGrade,
              postAllowance: postOld,
              livingAllowance: livingOld,
              months: '',
              remark: '晋级/小档（简表缺少任职时间，请补填分段月数）'
            }),
            makeOutputRow({
              kind: 'PROMO_2',
              sequence: '',
              name: '',
              idCard: '',
              jobSalary: '',
              salaryLevel: '',
              postAllowance: postNew,
              livingAllowance: livingNew,
              months: '',
              remark: ''
            })
          ]
        })
        diffLogs.push({
          category: '过渡表-晋级待填',
          name: second.name || first.name,
          idCard: first.idCard,
          briefName: bRec.name,
          appointmentYm: '',
          description: '岗位工资有变化但简表缺少任职时间，已拆 2 行待手工填月数'
        })
      } else {
        normalCount += 1
        groups.push({
          sortSequence: first.departmentSequence,
          briefRowNumber: bRec.rowNumber,
          originalOrder: orderCounter,
          rows: [
            makeOutputRow({
              kind: 'SINGLE',
              sequence: first.departmentSequence ?? '',
              name: second.name || first.name,
              idCard: first.idCard,
              jobSalary: effectiveFirstJob,
              salaryLevel: effectiveFirstGrade,
              postAllowance: postNew,
              livingAllowance: livingNew,
              months: 12,
              remark: ''
            })
          ]
        })
      }
    } else if (roundMoney(second.jobSalary - first.jobSalary) !== 0) {
      changedCount += 1
      groups.push({
        sortSequence: first.departmentSequence,
        briefRowNumber: undefined,
        originalOrder: orderCounter,
        rows: [
          makeOutputRow({
            kind: 'PROMO_1',
            sequence: first.departmentSequence ?? '',
            name: second.name || first.name,
            idCard: first.idCard,
            jobSalary: first.jobSalary,
            salaryLevel: first.salaryLevel,
            postAllowance: first.postAllowance,
            livingAllowance: first.livingAllowance,
            months: '',
            remark: '晋级/小档（未关联简表，请补填分段月数）'
          }),
          makeOutputRow({
            kind: 'PROMO_2',
            sequence: '',
            name: '',
            idCard: '',
            jobSalary: '',
            salaryLevel: '',
            postAllowance: second.postAllowance,
            livingAllowance: second.livingAllowance,
            months: '',
            remark: ''
          })
        ]
      })
      diffLogs.push({
        category: '过渡表-晋级待填',
        name: second.name || first.name,
        idCard: first.idCard,
        briefName: '',
        appointmentYm: '',
        description: '前后月岗位工资有变化且未关联简表，已拆 2 行待手工填分段月数'
      })
    } else {
      // 无晋级人员：基本工资取前月，岗位津贴与生活补贴取后月（兼容当年正常晋薪级带涨津贴口径）
      normalCount += 1
      groups.push({
        sortSequence: first.departmentSequence,
        briefRowNumber: undefined,
        originalOrder: orderCounter,
        rows: [
          makeOutputRow({
            kind: 'SINGLE',
            sequence: first.departmentSequence ?? '',
            name: second.name || first.name,
            idCard: first.idCard,
            jobSalary: first.jobSalary,
            salaryLevel: first.salaryLevel,
            postAllowance: second.postAllowance,
            livingAllowance: second.livingAllowance,
            months: 12,
            remark: ''
          })
        ]
      })
    }
  }

  let firstMissingCount = 0
  for (const second of secondById.values()) {
    orderCounter += 1
    firstMissingCount += 1
    const bRec = matchBrief(second.name, second.idCard)
    const postV = bRec ? roundMoney(num(bRec.amounts['岗位津贴'])) : second.postAllowance
    const livingV = bRec ? roundMoney(num(bRec.amounts['生活补贴'])) : second.livingAllowance
    const workStartYm = bRec?.workStartYm ?? ''
    const isTargetYearNewHire =
      isValidYm(workStartYm) && Number(workStartYm.slice(0, 4)) === targetYear
    const startMonth = isTargetYearNewHire ? Number(workStartYm.slice(5, 7)) : 0
    const paidMonthsInYear = options.historyMonthsByIdCard?.get(normalizeIdCard(second.idCard)) ?? []
    const isProbationNewHire =
      !isTargetYearNewHire && (Math.abs(postV - 578) < 0.01 || Math.abs(second.jobSalary - 2398) < 0.01)
    const months =
      isTargetYearNewHire && startMonth >= 1 && startMonth <= 12
        ? 12 - startMonth + 1
        : isProbationNewHire
          ? 4
          : paidMonthsInYear.length > 0
            ? paidMonthsInYear.length
            : 4
    const suspectedTransfer = !isTargetYearNewHire && !isProbationNewHire && postV >= 700
    const remark = isTargetYearNewHire
      ? `${targetYear}.${startMonth}新参加工作人员，工龄从${targetYear}年${startMonth}月计算`
      : suspectedTransfer
        ? '疑似调入（请核对去年12月基本工资与计发月份）'
        : '新进/调入'
    groups.push({
      sortSequence: second.departmentSequence,
      briefRowNumber: bRec?.rowNumber,
      originalOrder: orderCounter,
      rows: [
        makeOutputRow({
          kind: 'NEWHIRE',
          sequence: second.departmentSequence ?? '',
          name: second.name,
          idCard: second.idCard,
          jobSalary: 0,
          salaryLevel: 0,
          postAllowance: postV,
          livingAllowance: livingV,
          months,
          remark
        })
      ]
    })
    diffLogs.push({
      category: suspectedTransfer ? '过渡表-疑似调入' : '过渡表-新进/调入',
      name: second.name,
      idCard: second.idCard,
      briefName: bRec?.name ?? '',
      appointmentYm: bRec?.appointmentYm ?? '',
      description: isTargetYearNewHire
        ? `前月无此人，按工作时间 ${workStartYm} 自动计算计发月份为 ${months} 个月，基本工资填 0`
        : suspectedTransfer
          ? `前月无此人且义教津贴为 ${postV}（非应届试用期 578），疑似年中调入；基本工资暂填 0、计发月份暂填 ${months}，请核对原单位去年12月基本工资与实际调入月份`
          : `前月无此人，基本工资填 0、计发月份默认填 ${months}，请核对实际参加工作/调入月份`
    })
  }

  sortPersonGroups(groups)
  const outputRows = groups.flatMap((group) => group.rows)

  if (secondMissingCount > 0 && missingYearMonths.length > 0) {
    warnings.push(
      `${targetYear}年缺少 ${missingYearMonths.map((m) => `${m}月`).join('、')} 事业001有效历史工资数据，相关退休/调出人员计发月份已留空待核。`
    )
  }

  if (priorDecMismatchCount > 0) {
    if (preferArchivePriorDec) {
      warnings.push(
        `检测到 ${priorDecMismatchCount} 人前月实发基本工资与档案${targetYear - 1}年12月应执行标准不一致，已按勾选选项自动采用档案应执行标准修正（详见「核对差异与提醒」页）。`
      )
    } else {
      warnings.push(
        `检测到 ${priorDecMismatchCount} 人前月实发基本工资与档案${targetYear - 1}年12月应执行标准不一致（疑似去年12月调资未及时兑资）。本次仍按前月实发生成，明细见「核对差异与提醒」页；如需按档案应执行标准修正，请勾选「去年12月未及时兑资时按档案修正」后重新生成。`
      )
    }
  }

  const unitDisplayName = text(input.unitName || input.first.agencyName || input.second.agencyName)
  const unitFileStem = sanitizeFileName(unitDisplayName || '结果表')

  return {
    outputRows,
    personCount: groups.length,
    matchedCount,
    changedCount,
    normalCount,
    firstMissingCount,
    secondMissingCount,
    firstEligibleCount: firstPeople.length,
    secondEligibleCount: secondPeople.length,
    firstExcludedCount: Math.max(0, firstSourceRecordCount - firstPeople.length),
    secondExcludedCount: Math.max(0, secondSourceRecordCount - secondPeople.length),
    diffLogs,
    warnings,
    priorDecMismatchCount,
    priorDecCorrected: preferArchivePriorDec && priorDecMismatchCount > 0,
    unitDisplayName,
    unitFileStem,
    targetYear,
    usedBrief
  }
}

/** 同步入口（默认 13 列原生公式版 + 合计行 + 核对差异与提醒页）。 */
export function generatePerformancePayroll(
  input: PerformancePayrollGenerateInput,
  options: PerformancePayrollOptions = {}
): PerformancePayrollGenerateResult {
  const plan = buildPerformancePlan(input, options)
  const outputDir = getDataOutputPath()
  mkdirSync(outputDir, { recursive: true })
  const filePath = getUniqueDataOutputPath(
    `${plan.unitFileStem}绩效工资_${periodLabel(input.first)}_${periodLabel(input.second)}_${stamp()}.xlsx`
  )
  writeFormulaPerformanceWorkbook(filePath, plan.outputRows, plan.personCount, plan.diffLogs)
  return toGenerateResult(filePath, plan, false)
}

/** 异步入口（有外部模板时套用外部模板；未选模板时默认直接生成 16 列官方《奖励性绩效工资计算过渡表》格式）。 */
export async function generatePerformancePayrollAsync(
  input: PerformancePayrollGenerateInput,
  options: PerformancePayrollOptions = {}
): Promise<PerformancePayrollGenerateResult> {
  const plan = buildPerformancePlan(input, options)
  const outputDir = getDataOutputPath()
  mkdirSync(outputDir, { recursive: true })
  const filePath = getUniqueDataOutputPath(
    `${plan.unitFileStem}奖励性绩效工资计算过渡表_${plan.targetYear}_${stamp()}.xlsx`
  )
  if (input.templatePath) {
    await writeTemplateTransitionWorkbook(
      input.templatePath,
      filePath,
      plan.outputRows,
      plan.diffLogs,
      plan.unitDisplayName,
      options.checkSources
    )
    return toGenerateResult(filePath, plan, true)
  }
  await writeBuiltinTransitionWorkbook(
    filePath,
    plan.outputRows,
    plan.diffLogs,
    plan.unitDisplayName,
    plan.targetYear,
    plan.firstEligibleCount,
    plan.secondEligibleCount,
    options.checkSources
  )
  return toGenerateResult(filePath, plan, false)
}

function toGenerateResult(
  filePath: string,
  plan: ComputedPlan,
  usedTemplate: boolean
): PerformancePayrollGenerateResult {
  return {
    ok: true,
    filePath,
    rowCount: plan.outputRows.length,
    matchedCount: plan.matchedCount,
    changedCount: plan.changedCount,
    normalCount: plan.normalCount,
    firstMissingCount: plan.firstMissingCount,
    secondMissingCount: plan.secondMissingCount,
    firstEligibleCount: plan.firstEligibleCount,
    secondEligibleCount: plan.secondEligibleCount,
    firstExcludedCount: plan.firstExcludedCount,
    secondExcludedCount: plan.secondExcludedCount,
    diffCount: plan.diffLogs.length,
    priorDecMismatchCount: plan.priorDecMismatchCount,
    priorDecCorrected: plan.priorDecCorrected,
    usedBrief: plan.usedBrief,
    usedTemplate,
    warnings: plan.warnings
  }
}

function makeOutputRow(params: {
  kind: OutputRowKind
  sequence: number | ''
  name: string
  idCard: string
  jobSalary: number | ''
  salaryLevel: number | ''
  postAllowance: number
  livingAllowance: number
  months: number | ''
  mergedMonthsForBase?: number
  remark: string
}): OutputRow {
  const monthlyStandardSubtotal = roundMoney(params.postAllowance + params.livingAllowance)
  let baseSubtotal: number | '' = ''
  if (params.kind !== 'PROMO_2' && typeof params.jobSalary === 'number' && typeof params.salaryLevel === 'number') {
    const baseMonths = params.mergedMonthsForBase ?? (typeof params.months === 'number' ? params.months : undefined)
    if (baseMonths !== undefined) {
      baseSubtotal = Math.ceil(((params.jobSalary + params.salaryLevel) / 12) * baseMonths)
    }
  }
  const annualAmount =
    typeof params.months === 'number'
      ? Math.ceil(roundMoney(monthlyStandardSubtotal * params.months))
      : ''
  return {
    kind: params.kind,
    sequence: params.sequence,
    name: params.name,
    idCard: params.idCard,
    jobSalary: params.jobSalary,
    salaryLevel: params.salaryLevel,
    baseSubtotal,
    postAllowance: params.postAllowance,
    livingAllowance: params.livingAllowance,
    ruralTeacherAllowance: '',
    monthlyStandardSubtotal,
    months: params.months,
    annualAmount,
    remark: params.remark
  }
}

function sortPersonGroups(groups: PersonGroup[]): void {
  // 只要提供了工资简表/档案，严格优先按工资简表的人员顺序排列；未匹配简表的人员排在后面再按原序号兜底。
  groups.sort((left, right) => {
    const lBrief = left.briefRowNumber
    const rBrief = right.briefRowNumber
    if (typeof lBrief === 'number' && typeof rBrief === 'number' && lBrief !== rBrief) {
      return lBrief - rBrief
    }
    if (typeof lBrief === 'number' && typeof rBrief !== 'number') return -1
    if (typeof lBrief !== 'number' && typeof rBrief === 'number') return 1

    const lSeq = left.sortSequence
    const rSeq = right.sortSequence
    if (typeof lSeq === 'number' && typeof rSeq === 'number' && lSeq !== rSeq) {
      return lSeq - rSeq
    }
    if (typeof lSeq === 'number' && typeof rSeq !== 'number') return -1
    if (typeof lSeq !== 'number' && typeof rSeq === 'number') return 1
    return left.originalOrder - right.originalOrder
  })
}

/** 写入默认 13 列原生 Excel 公式工作簿（Sheet 1 绩效工资 + Sheet 2 核对差异与提醒）。 */
function writeFormulaPerformanceWorkbook(
  filePath: string,
  rows: OutputRow[],
  personCount: number,
  diffLogs: DiffLogEntry[]
): void {
  const sheet: XLSX.WorkSheet = {}
  headers.forEach((h, c) => setSheetCell(sheet, 0, c, { t: 's', v: h }))

  let totalBase = 0
  let totalAnnual = 0

  rows.forEach((row, index) => {
    const r = index + 1 // 0-based
    const excelRow = r + 1 // 1-based

    if (row.kind !== 'PROMO_2') {
      if (row.sequence !== '') setSheetCell(sheet, r, 0, { t: 'n', v: row.sequence })
      setSheetCell(sheet, r, 1, { t: 's', v: row.name })
      setSheetCell(sheet, r, 2, { t: 's', v: row.idCard, z: '@' })
      if (row.jobSalary !== '') setSheetCell(sheet, r, 3, { t: 'n', v: row.jobSalary, z: '0.00' })
      if (row.salaryLevel !== '') setSheetCell(sheet, r, 4, { t: 'n', v: row.salaryLevel, z: '0.00' })

      const baseFormula =
        row.kind === 'PROMO_1'
          ? `IF(AND(K${excelRow}="",K${excelRow + 1}=""),"",ROUNDUP((D${excelRow}+E${excelRow})/12*(N(K${excelRow})+N(K${excelRow + 1})),0))`
          : `IF(K${excelRow}="","",ROUNDUP((D${excelRow}+E${excelRow})/12*K${excelRow},0))`
      if (typeof row.baseSubtotal === 'number') {
        totalBase += row.baseSubtotal
        setSheetCell(sheet, r, 5, { t: 'n', f: baseFormula, v: row.baseSubtotal, z: '0' })
      } else {
        setSheetCell(sheet, r, 5, { t: 's', f: baseFormula, v: '' })
      }
    }

    setSheetCell(sheet, r, 6, { t: 'n', v: row.postAllowance, z: '0.00' })
    setSheetCell(sheet, r, 7, { t: 'n', v: row.livingAllowance, z: '0.00' })
    // 第 9 列（I）：农村学校教师补贴留空供学校按需填写，J 列 SUM(G:I) 自动联动
    setSheetCell(sheet, r, 9, {
      t: 'n',
      f: `SUM(G${excelRow}:I${excelRow})`,
      v: row.monthlyStandardSubtotal,
      z: '0.00'
    })
    if (typeof row.months === 'number') {
      setSheetCell(sheet, r, 10, { t: 'n', v: row.months })
    }
    const annualFormula = `IF(K${excelRow}="","",ROUND(J${excelRow}*K${excelRow},2))`
    if (typeof row.annualAmount === 'number') {
      totalAnnual = roundMoney(totalAnnual + row.annualAmount)
      setSheetCell(sheet, r, 11, { t: 'n', f: annualFormula, v: row.annualAmount, z: '0.00' })
    } else {
      setSheetCell(sheet, r, 11, { t: 's', f: annualFormula, v: '' })
    }
    if (row.remark) {
      setSheetCell(sheet, r, 12, { t: 's', v: row.remark })
    }
  })

  // 末行动态 SUM 合计
  const totalRowIdx = rows.length + 1
  setSheetCell(sheet, totalRowIdx, 0, { t: 's', v: '合计' })
  setSheetCell(sheet, totalRowIdx, 1, { t: 's', v: `${personCount}人` })
  if (rows.length > 0) {
    const lastExcelRow = rows.length + 1
    setSheetCell(sheet, totalRowIdx, 5, {
      t: 'n',
      f: `SUM(F2:F${lastExcelRow})`,
      v: roundMoney(totalBase),
      z: '0'
    })
    setSheetCell(sheet, totalRowIdx, 11, {
      t: 'n',
      f: `SUM(L2:L${lastExcelRow})`,
      v: roundMoney(totalAnnual),
      z: '0.00'
    })
  } else {
    setSheetCell(sheet, totalRowIdx, 5, { t: 'n', v: 0 })
    setSheetCell(sheet, totalRowIdx, 11, { t: 'n', v: 0 })
  }

  sheet['!ref'] = XLSX.utils.encode_range({
    s: { r: 0, c: 0 },
    e: { r: totalRowIdx, c: headers.length - 1 }
  })
  sheet['!cols'] = [8, 12, 22, 12, 12, 12, 12, 12, 18, 14, 10, 14, 34].map((wch) => ({ wch }))

  const workbook = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(workbook, sheet, '绩效工资')

  const diffAoa = [
    diffHeaders,
    ...diffLogs.map((item) => [
      item.category,
      item.name,
      item.idCard,
      item.briefName,
      item.appointmentYm,
      item.description
    ])
  ]
  const diffSheet = XLSX.utils.aoa_to_sheet(diffAoa)
  diffSheet['!cols'] = [18, 12, 22, 12, 12, 54].map((wch) => ({ wch }))
  XLSX.utils.book_append_sheet(workbook, diffSheet, '核对差异与提醒')

  writeFileSync(filePath, XLSX.write(workbook, { bookType: 'xlsx', type: 'buffer' }))
}

/**
 * 套用官方《奖励性绩效工资计算过渡表》.xlsx 模板（ExcelJS，零 COM 依赖）：
 * 自动识别空白过渡表页、填充单位（盖章）、按实际行数增删数据行并复制样式、写入 VBS 等价原生公式，
 * 同时保留原模板中的样表、签字栏与说明，并附加《核对差异与提醒》页。
 */
async function writeTemplateTransitionWorkbook(
  templatePath: string,
  outputPath: string,
  rows: OutputRow[],
  diffLogs: DiffLogEntry[],
  unitName: string,
  checkSources?: () => void
): Promise<void> {
  if (extname(templatePath).toLowerCase() !== '.xlsx') {
    throw new Error('过渡表模板请使用 .xlsx 格式（若是旧版 .xls 请先另存为 .xlsx）')
  }
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.load(readFileSync(templatePath) as never)

  const detected = detectExcelJsTransitionSheet(workbook)
  if (!detected) {
    throw new Error('未在模板中识别到空白的《奖励性绩效工资计算过渡表》工作表（需含标题、岗位工资/薪级工资/小计/月标准小计/计发月份/全年金额表头及合计行）')
  }

  const { worksheet, subHeaderRow, totalRow } = detected

  // 补填「单位（盖章）：」
  if (unitName) {
    for (let r = 1; r < subHeaderRow; r += 1) {
      for (let c = 1; c <= 5; c += 1) {
        const cellVal = cellPlainText(worksheet.getCell(r, c).value)
        if ((cellVal.startsWith('单位（盖章）') || cellVal.startsWith('单位(盖章)')) && cellVal.length <= 7) {
          worksheet.getCell(r, c).value = `单位（盖章）：${unitName}`
          break
        }
      }
    }
  }

  const dataStartRow = subHeaderRow + 1
  const placeholderCount = totalRow - dataStartRow
  const outCount = rows.length

  if (outCount > placeholderCount) {
    const extra = outCount - placeholderCount
    for (let i = 0; i < extra; i += 1) {
      worksheet.duplicateRow(dataStartRow, 1, true)
    }
  } else if (outCount < placeholderCount && outCount > 0) {
    worksheet.spliceRows(dataStartRow + outCount, placeholderCount - outCount)
  }

  const newTotalRow = dataStartRow + outCount
  const lastDataRow = newTotalRow - 1
  const templateDataRowHeight = worksheet.getRow(dataStartRow).height

  let personSeq = 0
  rows.forEach((row, idx) => {
    const r = dataStartRow + idx
    if (templateDataRowHeight) worksheet.getRow(r).height = templateDataRowHeight
    for (let c = 1; c <= 16; c += 1) {
      worksheet.getCell(r, c).value = null
    }

    if (row.kind === 'PROMO_2') {
      worksheet.getCell(r, 6).value = row.postAllowance
      worksheet.getCell(r, 7).value = row.livingAllowance
      worksheet.getCell(r, 9).value = { formula: `SUM(F${r}:H${r})`, result: row.monthlyStandardSubtotal }
      if (typeof row.months === 'number') worksheet.getCell(r, 10).value = row.months
      worksheet.getCell(r, 11).value = {
        formula: `IF(J${r}="","",ROUNDUP(I${r}*J${r},0))`,
        result: typeof row.annualAmount === 'number' ? row.annualAmount : ''
      }
      if (row.remark) worksheet.getCell(r, 16).value = row.remark
    } else {
      personSeq += 1
      worksheet.getCell(r, 1).value = personSeq
      worksheet.getCell(r, 2).value = row.name
      if (typeof row.jobSalary === 'number') worksheet.getCell(r, 3).value = row.jobSalary
      if (typeof row.salaryLevel === 'number') worksheet.getCell(r, 4).value = row.salaryLevel
      const baseFormula =
        row.kind === 'PROMO_1'
          ? `IF(AND(J${r}="",J${r + 1}=""),"",ROUNDUP((C${r}+D${r})/12*(N(J${r})+N(J${r + 1})),0))`
          : `IF(J${r}="","",ROUNDUP((C${r}+D${r})/12*J${r},0))`
      worksheet.getCell(r, 5).value = {
        formula: baseFormula,
        result: typeof row.baseSubtotal === 'number' ? row.baseSubtotal : ''
      }
      worksheet.getCell(r, 6).value = row.postAllowance
      worksheet.getCell(r, 7).value = row.livingAllowance
      worksheet.getCell(r, 9).value = { formula: `SUM(F${r}:H${r})`, result: row.monthlyStandardSubtotal }
      if (typeof row.months === 'number') worksheet.getCell(r, 10).value = row.months
      worksheet.getCell(r, 11).value = {
        formula: `IF(J${r}="","",ROUNDUP(I${r}*J${r},0))`,
        result: typeof row.annualAmount === 'number' ? row.annualAmount : ''
      }
      if (row.remark) worksheet.getCell(r, 16).value = row.remark
    }
  })

  // 年中晋级（PROMO_1 + PROMO_2）两行自动合并 A 列序号与 P 列备注，与官方样表 A7:A8 / P7:P8 保持一致
  for (let idx = 0; idx < rows.length - 1; idx += 1) {
    const cur = rows[idx]
    const next = rows[idx + 1]
    if (cur.kind !== 'PROMO_1' || next.kind !== 'PROMO_2') continue
    const r1 = dataStartRow + idx
    const r2 = r1 + 1
    if (next.remark && next.remark !== cur.remark) {
      const mergedRemark = cur.remark ? `${cur.remark}；${next.remark}` : next.remark
      worksheet.getCell(r1, 16).value = mergedRemark
    }
    worksheet.getCell(r2, 1).value = null
    worksheet.getCell(r2, 16).value = null
    worksheet.mergeCells(r1, 1, r2, 1)
    worksheet.mergeCells(r1, 16, r2, 16)
    const seqCell = worksheet.getCell(r1, 1)
    seqCell.alignment = { ...(seqCell.alignment ?? {}), vertical: 'middle' }
    const remarkCell = worksheet.getCell(r1, 16)
    remarkCell.alignment = { ...(remarkCell.alignment ?? {}), vertical: 'middle', wrapText: true }
  }

  if (outCount > 0) {
    const sumBase = rows.reduce((acc, row) => acc + (typeof row.baseSubtotal === 'number' ? row.baseSubtotal : 0), 0)
    const sumMonths = rows.reduce((acc, row) => acc + (typeof row.months === 'number' ? row.months : 0), 0)
    const sumAnnual = roundMoney(
      rows.reduce((acc, row) => acc + (typeof row.annualAmount === 'number' ? row.annualAmount : 0), 0)
    )
    worksheet.getCell(newTotalRow, 5).value = {
      formula: `SUM(E${dataStartRow}:E${lastDataRow})`,
      result: roundMoney(sumBase)
    }
    worksheet.getCell(newTotalRow, 10).value = {
      formula: `SUM(J${dataStartRow}:J${lastDataRow})`,
      result: sumMonths
    }
    worksheet.getCell(newTotalRow, 11).value = {
      formula: `SUM(K${dataStartRow}:K${lastDataRow})`,
      result: sumAnnual
    }
  }

  // 附加「核对差异与提醒」工作表
  const existingDiff = workbook.getWorksheet('核对差异与提醒')
  if (existingDiff) workbook.removeWorksheet(existingDiff.id)
  const diffSheet = workbook.addWorksheet('核对差异与提醒')
  diffSheet.addRow([...diffHeaders])
  for (const item of diffLogs) {
    diffSheet.addRow([item.category, item.name, item.idCard, item.briefName, item.appointmentYm, item.description])
  }
  diffSheet.columns = [18, 12, 22, 12, 12, 54].map((width) => ({ width }))

  const buffer = await workbook.xlsx.writeBuffer()
  checkSources?.()
  writeFileSync(outputPath, Buffer.from(buffer as ArrayBuffer), { flag: 'wx' })
}

/**
 * 内置默认 16 列官方《沭阳县中小学XXXX年度奖励性绩效工资计算过渡表》生成器（ExcelJS）：
 * 无需手工选外部模板，直接输出与附件1完全一致的排版、双层表头、连续序号、年中晋级合并、原生见分进元公式、签字栏与 7 条填表说明。
 */
async function writeBuiltinTransitionWorkbook(
  outputPath: string,
  rows: OutputRow[],
  diffLogs: DiffLogEntry[],
  unitName: string,
  targetYear: number,
  firstEligibleCount: number,
  secondEligibleCount: number,
  checkSources?: () => void
): Promise<void> {
  const prevYear = targetYear - 1
  const disciplineStartYear = targetYear - 3
  const workbook = new ExcelJS.Workbook()
  const ws = workbook.addWorksheet('奖励性绩效工资过渡表', {
    pageSetup: {
      paperSize: 9,
      orientation: 'landscape',
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0
    }
  })

  // 列宽与官方《2026年度中小学奖励性绩效过渡表.xls》（奖励性绩效工资空表）完全一致
  ws.columns = [
    { width: 4.25 },  // A 序号
    { width: 8.5 },   // B 姓名
    { width: 8.875 }, // C 岗位工资
    { width: 8.5 },   // D 薪级工资
    { width: 7.5 },   // E 小计
    { width: 10 },    // F 义教津贴
    { width: 8.875 }, // G 义教补贴
    { width: 8.625 }, // H 农村学校教师补贴
    { width: 7.875 }, // I 月标准小计
    { width: 6.375 }, // J 计发月份
    { width: 9.125 }, // K 全年金额
    { width: 13.25 }, // L 处分/停职审查
    { width: 9.75 },  // M 年度考核结果
    { width: 5.375 }, // N 病假2-6个月
    { width: 6.75 },  // O 病假6个月以上
    { width: 8.875 }  // P 备注
  ]

  const thinBorder: Partial<ExcelJS.Borders> = {
    top: { style: 'thin' },
    left: { style: 'thin' },
    bottom: { style: 'thin' },
    right: { style: 'thin' }
  }
  const baseFont: Partial<ExcelJS.Font> = { name: '宋体', size: 10 }

  // 第 1 行：附件1
  ws.getCell('A1').value = '附件1'
  ws.getCell('A1').font = { name: '黑体', size: 11 }
  ws.getRow(1).height = 18

  // 第 2 行：大标题
  ws.mergeCells('A2:P2')
  ws.getCell('A2').value = `沭阳县中小学${targetYear}年度奖励性绩效工资计算过渡表`
  ws.getCell('A2').font = { name: '宋体', size: 18, bold: true }
  ws.getCell('A2').alignment = { horizontal: 'center', vertical: 'middle' }
  ws.getRow(2).height = 38.25

  // 第 3 行：盖章栏
  ws.mergeCells('A3:E3')
  ws.getCell('A3').value = `单位（盖章）：${unitName || ''}`
  ws.getCell('A3').font = { name: '宋体', size: 11 }
  ws.getCell('A3').alignment = { horizontal: 'left', vertical: 'middle' }
  ws.mergeCells('F3:K3')
  ws.getCell('F3').value = '主管部门（盖章）：'
  ws.getCell('F3').font = { name: '宋体', size: 11 }
  ws.getCell('F3').alignment = { horizontal: 'left', vertical: 'middle' }
  ws.getRow(3).height = 22.5

  // 第 4~5 行：双层合并表头
  ws.getCell('A4').value = '序号'
  ws.getCell('B4').value = '姓名'
  ws.getCell('C4').value = `${prevYear}年12月份基本工资`
  ws.getCell('F4').value = `${targetYear}年度基础性绩效工资`
  ws.getCell('L4').value = `${disciplineStartYear}年—${prevYear}年党纪（政务）处分/停职审查情况`
  ws.getCell('M4').value = `${prevYear}年年度考核结果`
  ws.getCell('N4').value = '病假时间'
  ws.getCell('P4').value = '备注'

  ws.getCell('C5').value = '岗位工资'
  ws.getCell('D5').value = '薪级工资'
  ws.getCell('E5').value = '小计'
  ws.getCell('F5').value = '义教津贴'
  ws.getCell('G5').value = '义教补贴'
  ws.getCell('H5').value = '农村学校教师补贴'
  ws.getCell('I5').value = '月标准小计'
  ws.getCell('J5').value = '计发月份'
  ws.getCell('K5').value = '全年金额'
  ws.getCell('N5').value = '2-6个月'
  ws.getCell('O5').value = '6个月以上'

  ws.mergeCells('A4:A5')
  ws.mergeCells('B4:B5')
  ws.mergeCells('C4:E4')
  ws.mergeCells('F4:K4')
  ws.mergeCells('L4:L5')
  ws.mergeCells('M4:M5')
  ws.mergeCells('N4:O4')
  ws.mergeCells('P4:P5')

  ws.getRow(4).height = 25.5
  ws.getRow(5).height = 32
  for (let r = 4; r <= 5; r += 1) {
    for (let c = 1; c <= 16; c += 1) {
      const cell = ws.getCell(r, c)
      cell.font = { name: '宋体', size: 10, bold: true }
      cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true }
      cell.border = thinBorder
    }
  }

  // 数据行（从第 6 行开始）
  const dataStartRow = 6
  let personSeq = 0
  rows.forEach((row, idx) => {
    const r = dataStartRow + idx
    ws.getRow(r).height = 27.75
    for (let c = 1; c <= 16; c += 1) {
      const cell = ws.getCell(r, c)
      cell.font = baseFont
      cell.border = thinBorder
      cell.alignment = { horizontal: c === 16 ? 'left' : 'center', vertical: 'middle', wrapText: c === 16 }
    }

    if (row.kind === 'PROMO_2') {
      ws.getCell(r, 6).value = row.postAllowance
      ws.getCell(r, 7).value = row.livingAllowance
      ws.getCell(r, 9).value = { formula: `SUM(F${r}:H${r})`, result: row.monthlyStandardSubtotal }
      if (typeof row.months === 'number') ws.getCell(r, 10).value = row.months
      ws.getCell(r, 11).value = {
        formula: `IF(J${r}="","",ROUNDUP(I${r}*J${r},0))`,
        result: typeof row.annualAmount === 'number' ? row.annualAmount : ''
      }
      ws.getCell(r, 11).numFmt = '0'
      if (row.remark) ws.getCell(r, 16).value = row.remark
    } else {
      personSeq += 1
      ws.getCell(r, 1).value = personSeq
      ws.getCell(r, 2).value = row.name
      if (typeof row.jobSalary === 'number') ws.getCell(r, 3).value = row.jobSalary
      if (typeof row.salaryLevel === 'number') ws.getCell(r, 4).value = row.salaryLevel
      const baseFormula =
        row.kind === 'PROMO_1'
          ? `IF(AND(J${r}="",J${r + 1}=""),"",ROUNDUP((C${r}+D${r})/12*(N(J${r})+N(J${r + 1})),0))`
          : `IF(J${r}="","",ROUNDUP((C${r}+D${r})/12*J${r},0))`
      ws.getCell(r, 5).value = {
        formula: baseFormula,
        result: typeof row.baseSubtotal === 'number' ? row.baseSubtotal : ''
      }
      ws.getCell(r, 5).numFmt = '0;[RED]0'
      ws.getCell(r, 6).value = row.postAllowance
      ws.getCell(r, 7).value = row.livingAllowance
      ws.getCell(r, 9).value = { formula: `SUM(F${r}:H${r})`, result: row.monthlyStandardSubtotal }
      if (typeof row.months === 'number') ws.getCell(r, 10).value = row.months
      ws.getCell(r, 11).value = {
        formula: `IF(J${r}="","",ROUNDUP(I${r}*J${r},0))`,
        result: typeof row.annualAmount === 'number' ? row.annualAmount : ''
      }
      ws.getCell(r, 11).numFmt = '0'
      if (row.remark) ws.getCell(r, 16).value = row.remark
    }
  })

  // 年中晋级（PROMO_1 + PROMO_2）两行自动合并 A 列序号与 P 列备注
  for (let idx = 0; idx < rows.length - 1; idx += 1) {
    const cur = rows[idx]
    const next = rows[idx + 1]
    if (cur.kind !== 'PROMO_1' || next.kind !== 'PROMO_2') continue
    const r1 = dataStartRow + idx
    const r2 = r1 + 1
    if (next.remark && next.remark !== cur.remark) {
      const mergedRemark = cur.remark ? `${cur.remark}；${next.remark}` : next.remark
      ws.getCell(r1, 16).value = mergedRemark
    }
    ws.getCell(r2, 1).value = null
    ws.getCell(r2, 16).value = null
    ws.mergeCells(r1, 1, r2, 1)
    ws.mergeCells(r1, 16, r2, 16)
    ws.getCell(r1, 1).alignment = { horizontal: 'center', vertical: 'middle' }
    ws.getCell(r1, 16).alignment = { horizontal: 'left', vertical: 'middle', wrapText: true }
  }

  // 合计行
  const totalRow = dataStartRow + rows.length
  const lastDataRow = totalRow - 1
  ws.getRow(totalRow).height = 20.25
  for (let c = 1; c <= 16; c += 1) {
    const cell = ws.getCell(totalRow, c)
    cell.font = { name: '宋体', size: 10, bold: true }
    cell.border = thinBorder
    cell.alignment = { horizontal: 'center', vertical: 'middle' }
  }
  ws.getCell(totalRow, 2).value = '合计'
  let sumBase = 0
  let sumMonths = 0
  let sumAnnual = 0
  if (rows.length > 0) {
    sumBase = rows.reduce((acc, row) => acc + (typeof row.baseSubtotal === 'number' ? row.baseSubtotal : 0), 0)
    sumMonths = rows.reduce((acc, row) => acc + (typeof row.months === 'number' ? row.months : 0), 0)
    sumAnnual = roundMoney(
      rows.reduce((acc, row) => acc + (typeof row.annualAmount === 'number' ? row.annualAmount : 0), 0)
    )
    ws.getCell(totalRow, 5).value = {
      formula: `SUM(E${dataStartRow}:E${lastDataRow})`,
      result: roundMoney(sumBase)
    }
    ws.getCell(totalRow, 5).numFmt = '0;[RED]0'
    ws.getCell(totalRow, 10).value = {
      formula: `SUM(J${dataStartRow}:J${lastDataRow})`,
      result: sumMonths
    }
    ws.getCell(totalRow, 10).numFmt = '0'
    ws.getCell(totalRow, 11).value = {
      formula: `SUM(K${dataStartRow}:K${lastDataRow})`,
      result: sumAnnual
    }
    ws.getCell(totalRow, 11).numFmt = '0'
  }

  // 签字栏
  const signRow = totalRow + 1
  ws.getRow(signRow).height = 21
  ws.getCell(signRow, 1).value = '单位主要负责人签字：'
  ws.getCell(signRow, 6).value = '填报人签字：'
  ws.getCell(signRow, 11).value = '填报人联系电话：'
  for (const col of [1, 6, 11]) {
    const cell = ws.getCell(signRow, col)
    cell.font = { name: '宋体', size: 10 }
    cell.alignment = { horizontal: 'left', vertical: 'middle' }
  }

  // 底部 7 条说明
  const noteRow = signRow + 1
  ws.mergeCells(noteRow, 1, noteRow, 16)
  ws.getCell(noteRow, 1).value =
    `1.此表一式两份（见分进元）。2.各单位、主管部门负责核实工作人员的基本工资、基础性绩效工资、${disciplineStartYear}年—${prevYear}年党纪（政务）处分、停职审查和病假情况（请如实上报，对填报错误造成单位奖励性绩效工资发放错误的，后果由单位自行承担）。3.调出人员按在调出单位的实际工作时间兑现基础性绩效工资，并清算兑现奖励性绩效工资，严禁重复发放，一经发现将严肃追究有关人员责任。4.年度考核基本合格的人员，岗位津贴在考核结果确定后，从次月起停发3个月；年度考核不合格或未参加年度考核以及因受处分等原因而未定等次的人员，停发6个月。停发期满经考核合格后，按规定发放。生活补贴按原标准发放。岗位津贴停发期间奖励性绩效工资原则上不得发放（病假、事假、非单位派出外出学习培训累计超过考核年度半年的事业单位工作人员，参加年度考核，不确定档次）。5.病假人员奖励性绩效工资由单位根据实际情况自主确定分配方案。癌症、精神病等重大疾病患者在病假期间，应按规定计发病假工资。6.工作人员被停职审查期间，生活补贴按原标准发放，岗位津贴暂停发放，奖励性绩效工资暂停发放。待审查结束后，绩效工资根据实际情况多退少补。7.政务处分的种类为：警告(期间为6个月,在作出处分决定的当年，年度考核不能确定为优秀等次)、记过（期间为12个月,年度考核不得确定为合格及以上等次）、记大过（期间为18个月,当年及第二年，参加年度考核，只写评语不确定档次）、降级（期间为24个月,当年及第二年，参加年度考核，只写评语不确定档次）、降低岗位等级或撤职（期间为24个月,年度考核不得确定为基本合格及以上等次）、开除。`
  ws.getCell(noteRow, 1).font = { name: '宋体', size: 9 }
  ws.getCell(noteRow, 1).alignment = { horizontal: 'left', vertical: 'top', wrapText: true }
  ws.getRow(noteRow).height = 169

  // 附加「总量表」（沭阳县中小学XXXX年度奖励性绩效工资总量申报表），公式直接联动过渡表合计行
  appendTotalDeclarationSheet(workbook, {
    transitionSheetName: '奖励性绩效工资过渡表',
    unitName,
    targetYear,
    totalRow,
    sumBase: roundMoney(sumBase),
    sumMonths,
    sumAnnual,
    firstEligibleCount,
    secondEligibleCount
  })

  // 附加「核对差异与提醒」工作表
  const diffSheet = workbook.addWorksheet('核对差异与提醒')
  diffSheet.addRow([...diffHeaders])
  for (const item of diffLogs) {
    diffSheet.addRow([item.category, item.name, item.idCard, item.briefName, item.appointmentYm, item.description])
  }
  diffSheet.columns = [18, 12, 22, 12, 12, 54].map((width) => ({ width }))

  const buffer = await workbook.xlsx.writeBuffer()
  checkSources?.()
  writeFileSync(outputPath, Buffer.from(buffer as ArrayBuffer), { flag: 'wx' })
}

function appendTotalDeclarationSheet(
  workbook: ExcelJS.Workbook,
  params: {
    transitionSheetName: string
    unitName: string
    targetYear: number
    totalRow: number
    sumBase: number
    sumMonths: number
    sumAnnual: number
    firstEligibleCount: number
    secondEligibleCount: number
  }
): void {
  const {
    transitionSheetName,
    unitName,
    targetYear,
    totalRow,
    sumBase,
    sumMonths,
    sumAnnual,
    firstEligibleCount,
    secondEligibleCount
  } = params
  const ws = workbook.addWorksheet('总量表', {
    pageSetup: {
      paperSize: 9,
      orientation: 'portrait',
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 1
    }
  })

  ws.columns = [
    { width: 11 }, // A
    { width: 11 }, // B
    { width: 10 }, // C
    { width: 10 }, // D
    { width: 9 },  // E
    { width: 10 }, // F
    { width: 10 }, // G
    { width: 10 }, // H
    { width: 10 }, // I
    { width: 11 }, // J
    { width: 10 }  // K (平均人数辅助公式)
  ]

  const thinBorder: Partial<ExcelJS.Borders> = {
    top: { style: 'thin' },
    left: { style: 'thin' },
    bottom: { style: 'thin' },
    right: { style: 'thin' }
  }
  const baseFont: Partial<ExcelJS.Font> = { name: '宋体', size: 10 }
  const sheetRef = `'${transitionSheetName}'`
  const avgPeople = sumMonths > 0 ? sumMonths / 12 : 0
  const avgPeopleDisplay = Number(avgPeople.toFixed(2))
  const baselineTotal = Math.ceil(sumAnnual / 0.7 + sumBase)
  const extraService = Math.ceil(baselineTotal * 0.25)
  const rewardTotal = Math.max(0, baselineTotal - sumAnnual)
  const avgBasicPerCapita = avgPeople > 0 ? Math.ceil(sumAnnual / avgPeople) : 0
  const avgBaselinePerCapita = avgPeople > 0 ? Math.ceil(baselineTotal / avgPeople) : 0
  const avgRewardPerCapita = avgPeople > 0 ? Math.ceil(rewardTotal / avgPeople) : 0

  // 第 1 行：标题
  ws.mergeCells('A1:J1')
  ws.getCell('A1').value = `沭阳县中小学${targetYear}年度奖励性绩效工资总量申报表`
  ws.getCell('A1').font = { name: '宋体', size: 16, bold: true }
  ws.getCell('A1').alignment = { horizontal: 'center', vertical: 'middle' }
  ws.getRow(1).height = 34

  // 第 2 行：盖章栏
  ws.mergeCells('A2:J2')
  ws.getCell('A2').value = '填报单位（盖章）:'
  ws.getCell('A2').font = { name: '宋体', size: 11 }
  ws.getCell('A2').alignment = { horizontal: 'left', vertical: 'middle' }
  ws.getRow(2).height = 22

  // 合并单元格（严格对齐审核版总量表布局）
  const merges = [
    'B3:C3', 'D3:E3', 'F3:G3', 'H3:I3',
    'A4:C4', 'D4:E4', 'F4:I4',
    'A5:C5', 'D5:F5', 'G5:H5', 'I5:J5',
    'A6:C6', 'D6:F6', 'G6:H6', 'I6:J6',
    'A7:J7',
    'A8:A19',
    'B8:F8', 'G8:H8', 'I8:J8',
    'B9:F9', 'G9:H9', 'I9:J9',
    'B10:F10', 'G10:H10', 'I10:J10',
    'B11:F11', 'G11:H11', 'I11:J11',
    'B12:F12', 'G12:H12', 'I12:J12',
    'B13:F13', 'G13:H13', 'I13:J13',
    'B14:F14', 'G14:H14', 'I14:J14',
    'B15:F15', 'G15:H15', 'I15:J15',
    'B16:F16', 'G16:H16', 'I16:J16',
    'B17:F17', 'G17:H17', 'I17:J17',
    'B18:F18', 'G18:H18', 'I18:J18',
    'B19:F19', 'G19:H19', 'I19:J19',
    'A20:A23', 'B20:D23', 'E20:E23', 'F20:J23',
    'A24:D24', 'E24:G24', 'H24:J24',
    'A25:J25'
  ]
  for (const m of merges) ws.mergeCells(m)

  // 统一给主表区域（3..23行，1..10列）加边框与基础字体
  for (let r = 3; r <= 23; r += 1) {
    ws.getRow(r).height = r >= 20 ? 26 : 24
    for (let c = 1; c <= 10; c += 1) {
      const cell = ws.getCell(r, c)
      cell.font = baseFont
      cell.border = thinBorder
      cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true }
    }
  }

  // 第 3 行
  ws.getCell('A3').value = '单位名称'
  ws.getCell('B3').value = unitName || ''
  ws.getCell('D3').value = '单位类型'
  ws.getCell('F3').value = '事业'
  ws.getCell('H3').value = '经费拨款方式'
  ws.getCell('J3').value = '全拨'

  // 第 4 行
  ws.getCell('A4').value = '上年度12月份职工数（人）'
  ws.getCell('D4').value = firstEligibleCount
  ws.getCell('F4').value = '上年度12月份基本工资（元）'
  ws.getCell('J4').value = { formula: `${sheetRef}!E${totalRow}`, result: sumBase }
  ws.getCell('J4').numFmt = '0'

  // 第 5~6 行
  ws.getCell('A5').value = '上年度绩效工资总量'
  ws.getCell('D5').value = '————元'
  ws.getCell('G5').value = '年人均水平(元)'
  ws.getCell('I5').value = '————'
  ws.getCell('A6').value = '上年度奖励性绩效工资总量'
  ws.getCell('D6').value = '————元'
  ws.getCell('G6').value = '年人均水平(元)'
  ws.getCell('I6').value = '————'

  // 第 7 行
  ws.getCell('A7').value = `本年度12月底职工人数 ${secondEligibleCount} 人，本年度职工平均人数（每月人数之和/12） ${avgPeopleDisplay} 人。`
  ws.getCell('A7').alignment = { horizontal: 'left', vertical: 'middle', wrapText: true }

  // 第 8~19 行
  ws.getCell('A8').value = '年度申报\n额    度'
  ws.getCell('B8').value = '项        目'
  ws.getCell('G8').value = '总额（元）'
  ws.getCell('I8').value = '年人均水平（元）'
  for (const addr of ['A8', 'B8', 'G8', 'I8']) {
    ws.getCell(addr).font = { name: '宋体', size: 10, bold: true }
  }

  const projectRows: Array<[number, string]> = [
    [9, '（1）本年度基础性绩效工资总量'],
    [10, '（2）本单位绩效工资基准线总量'],
    [11, '    其中：本年已分配奖励性绩效额度'],
    [12, '（3）调控（+、-    %）及原因'],
    [14, '（4）增核及原因'],
    [15, '①增值、延时服务'],
    [16, '②......'],
    [17, '（5）本年度奖励性绩效工资总量'],
    [18, '  其中：①单位主要领导奖励性绩效金额'],
    [19, '        ②奖励性绩效扣除已分配额度后，剩余额度']
  ]
  for (const [r, label] of projectRows) {
    const cell = ws.getCell(r, 2)
    cell.value = label
    cell.alignment = { horizontal: 'left', vertical: 'middle', wrapText: true }
  }

  // K9 辅助单元格：本年度职工平均人数（=过渡表!J合计/12）
  ws.getCell('K9').value = { formula: `${sheetRef}!J${totalRow}/12`, result: avgPeople }
  ws.getCell('K9').numFmt = '0.##'
  ws.getCell('K9').font = { name: '宋体', size: 9, color: { argb: 'FF666666' } }

  // 第 9 行：基础性绩效总量
  ws.getCell('G9').value = { formula: `${sheetRef}!K${totalRow}`, result: sumAnnual }
  ws.getCell('G9').numFmt = '0'
  ws.getCell('I9').value = { formula: 'IF(K9>0,ROUNDUP(G9/K9,0),0)', result: avgBasicPerCapita }
  ws.getCell('I9').numFmt = '0'

  // 第 10 行：基准线总量
  ws.getCell('G10').value = { formula: 'ROUNDUP(G9/0.7+J4,0)', result: baselineTotal }
  ws.getCell('G10').numFmt = '0'
  ws.getCell('I10').value = { formula: 'IF(K9>0,ROUNDUP(G10/K9,0),0)', result: avgBaselinePerCapita }
  ws.getCell('I10').numFmt = '0'

  // 第 15 行：增值、延时服务（25%）
  ws.getCell('G15').value = { formula: 'ROUNDUP(G10*0.25,0)', result: extraService }
  ws.getCell('G15').numFmt = '0'

  // 第 17 行：奖励性绩效工资总量
  ws.getCell('G17').value = { formula: 'G10-G9', result: rewardTotal }
  ws.getCell('G17').numFmt = '0'
  ws.getCell('I17').value = { formula: 'IF(K9>0,ROUNDUP(G17/K9,0),0)', result: avgRewardPerCapita }
  ws.getCell('I17').numFmt = '0'

  // 第 20~23 行：主管部门与审批部门意见
  ws.getCell('A20').value = '主管部门\n\n意  见'
  ws.getCell('B20').value = '（盖章）\n\n\n年    月    日'
  ws.getCell('B20').alignment = { horizontal: 'right', vertical: 'bottom', wrapText: true }
  ws.getCell('E20').value = '审批部门\n意见'
  ws.getCell('F20').value =
    `   根据省市文件规定，同意你单位申报的${targetYear}年绩效工资总量，其中增核部分不计入基数。你单位应按规定做好奖励性绩效工资的分配。初步核定你单位${targetYear + 1}年奖励性绩效工资总量预发基数为        元，奖励性绩效工资总额正式核定后，实行多退少补。\n（盖章）        年    月    日`
  ws.getCell('F20').alignment = { horizontal: 'left', vertical: 'top', wrapText: true }

  // 第 24 行：签字栏
  ws.getRow(24).height = 24
  ws.getCell('A24').value = '单位主要负责人（签字）：'
  ws.getCell('E24').value = '填报人（签字）：'
  ws.getCell('H24').value = '联系电话：'
  for (const addr of ['A24', 'E24', 'H24']) {
    ws.getCell(addr).font = baseFont
    ws.getCell(addr).alignment = { horizontal: 'left', vertical: 'middle' }
  }

  // 第 25 行：底部说明
  ws.getRow(25).height = 135
  ws.getCell('A25').value =
    '说明：1.此表一式两份（见分进元）。2.需带：核算年度基础性绩效工资审批表（晋级、变动，新录用、退休审批表，调文、工资转移证、处分文等）。3.奖励性绩效工资主要体现工作量和实际贡献等因素，占绩效工资总量的30%。具体发放办法和标准由学校在考核的基础上自主确定；在项目设置上可由学校根据实际情况，设立班主任津贴、一线骨干教师津贴、超课时津贴、教育教学奖励等项目，也可自主设立其他项目，并制定具体发放办法。除班主任津贴按月发放外，其他项目在年度考核后发放。主管部门要制订绩效考核办法，加强对学校内部考核的指导。学校要完善内部考核制度，根据教师、管理、工勤技能等岗位的不同特点，实行分类考核。根据考核结果，在分配中坚持多劳多得，优绩优酬，重点向一线教师、骨干教师和做出突出成绩的其他工作人员倾斜。学校在制订奖励性绩效工资分配办法时，要充分发扬民主、广泛征求教职工的意见，分配办法由学校领导班子集体研究后，报主管部门批准并在学校公开（义务教育学校正职校长奖励性绩效工资发放水平原则上不超过本校教师平均水平的2倍，其他学校正职校长奖励性绩效工资发放水平原则上不超过本校教师平均水平的2.5倍）。4.申请调控、增核单位应提供相关依据资料。'
  ws.getCell('A25').font = { name: '宋体', size: 9 }
  ws.getCell('A25').alignment = { horizontal: 'left', vertical: 'top', wrapText: true }
}

function detectExcelJsTransitionSheet(workbook: ExcelJS.Workbook): {
  worksheet: ExcelJS.Worksheet
  subHeaderRow: number
  totalRow: number
} | null {
  for (const worksheet of workbook.worksheets) {
    const maxR = Math.min(worksheet.rowCount, 60)
    let hasTitle = false
    for (let r = 1; r <= Math.min(6, maxR); r += 1) {
      for (let c = 1; c <= 10; c += 1) {
        if (cellPlainText(worksheet.getCell(r, c).value).includes('奖励性绩效工资计算过渡表')) {
          hasTitle = true
          break
        }
      }
      if (hasTitle) break
    }
    if (!hasTitle) continue

    let subHeaderRow = 0
    for (let r = 2; r <= Math.min(12, maxR); r += 1) {
      const labels = new Set<string>()
      for (let c = 1; c <= 16; c += 1) {
        const t = cellPlainText(worksheet.getCell(r, c).value).replace(/[\s\r\n]/g, '')
        if (t) labels.add(t)
      }
      if (
        labels.has('岗位工资') &&
        labels.has('薪级工资') &&
        labels.has('小计') &&
        labels.has('月标准小计') &&
        labels.has('计发月份') &&
        labels.has('全年金额')
      ) {
        subHeaderRow = r
        break
      }
    }
    if (!subHeaderRow) continue

    let totalRow = 0
    let nameFilled = false
    for (let r = subHeaderRow + 1; r <= worksheet.rowCount; r += 1) {
      const c1 = cellPlainText(worksheet.getCell(r, 1).value)
      const c2 = cellPlainText(worksheet.getCell(r, 2).value)
      if (c1.includes('合计') || c2.includes('合计')) {
        totalRow = r
        break
      }
      if (c2.replace(/\s+/g, '') !== '') nameFilled = true
    }

    if (totalRow > subHeaderRow && !nameFilled) {
      return { worksheet, subHeaderRow, totalRow }
    }
  }
  return null
}

function cellPlainText(value: ExcelJS.CellValue): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return String(value).trim()
  }
  if (typeof value === 'object') {
    if ('richText' in value && Array.isArray(value.richText)) {
      return value.richText.map((item) => item.text ?? '').join('').trim()
    }
    if ('result' in value && value.result !== undefined && value.result !== null) {
      return String(value.result).trim()
    }
    if ('text' in value && typeof value.text === 'string') {
      return value.text.trim()
    }
  }
  return ''
}

function setSheetCell(sheet: XLSX.WorkSheet, r: number, c: number, cell: XLSX.CellObject): void {
  sheet[XLSX.utils.encode_cell({ r, c })] = cell
}

async function loadPersonnelStatusResolver(): Promise<(idCard: string) => string> {
  const database = await getDatabase()
  const { activeIds, retiredIds, otherIds } = await loadPersonnelStatusIdentitySets(database)
  if (activeIds.size === 0 && retiredIds.size === 0 && otherIds.size === 0) {
    return () => ''
  }
  return (idCard: string) => resolvePersonnelStatus(normalizeIdentityValue(idCard), activeIds, retiredIds, otherIds)
}

/** 按 18 位身份证号测算法定退休年龄（女 55 岁及以上、男 60 岁及以上默认判定为退休）。 */
export function isRetirementAgeByIdCard(idCard: string, targetYear: number): boolean {
  const normalized = normalizeIdCard(idCard)
  if (!/^\d{17}[\dX]$/.test(normalized)) return false
  const birthYear = Number(normalized.slice(6, 10))
  if (!Number.isInteger(birthYear) || birthYear < 1900 || birthYear > targetYear) return false
  const genderDigit = Number(normalized[16])
  const isMale = genderDigit % 2 === 1
  const retireAge = isMale ? 60 : 55
  return targetYear - birthYear >= retireAge
}

function secondMissingRemark(
  idCard: string,
  options: PerformancePayrollOptions,
  targetYear: number,
  hasYearHistory = false
): string {
  const normalized = normalizeIdCard(idCard)
  const status = text(
    options.personnelStatusByIdCard?.get(normalized) ??
    options.resolveStatusByIdCard?.(normalized)
  )
  if (status.includes(retiredPersonnelStatus)) return retiredPersonnelStatus
  if (status.includes(transferredPersonnelStatus)) return transferredPersonnelStatus
  if (isRetirementAgeByIdCard(normalized, targetYear)) return retiredPersonnelStatus
  return hasYearHistory ? '调出/辞职' : '缺失'
}

async function readLocalHistoryWorkbook(
  filePath: string,
  period: IntegratedHistorySalaryPeriod
): Promise<IntegratedHistorySalaryDataset> {
  const workbook = await readExternalWorkbook(filePath, { type: 'buffer', cellDates: false })
  const sheetName = workbook.SheetNames[0]
  if (!sheetName) throw new Error(`工资表没有工作表：${filePath}`)
  const rows = XLSX.utils.sheet_to_json<Array<string | number | null>>(workbook.Sheets[sheetName], {
    header: 1,
    defval: null,
    raw: false
  })
  const people = parseLocalSalaryRows(rows)
  return {
    ...period,
    agencyId: '',
    agencyName: '',
    saltypeId: '',
    saltypeName: '',
    salbatchId: '',
    salbatchName: '',
    people,
    sourceRecordCount: people.length,
    warnings: []
  }
}

function parseLocalSalaryRows(rows: Array<Array<string | number | null>>): ParsedPerformancePerson[] {
  const headerIndex = findLocalHeaderRow(rows)
  const people: ParsedPerformancePerson[] = []
  const startIndex = headerIndex >= 0 ? headerIndex + 1 : 1
  const indexes = headerIndex >= 0
    ? buildLocalHeaderIndexes(rows[headerIndex].map((cell) => text(cell)))
    : { name: 6, idCard: 7, jobSalary: 12, salaryLevel: 13, postAllowance: 14, livingAllowance: 15, sequence: -1 }

  for (let index = startIndex; index < rows.length; index += 1) {
    const row = rows[index]
    const idCard = normalizeIdCard(row[indexes.idCard])
    if (!idCard) continue
    const invalidAmountFields: InvalidAmountField[] = []
    const person: ParsedPerformancePerson = {
      name: text(row[indexes.name]),
      idCard,
      jobSalary: parseStrictMoneyField(row[indexes.jobSalary], '岗位工资', invalidAmountFields),
      salaryLevel: parseStrictMoneyField(row[indexes.salaryLevel], '薪级工资', invalidAmountFields),
      postAllowance: parseStrictMoneyField(row[indexes.postAllowance], '岗位津贴', invalidAmountFields),
      livingAllowance: parseStrictMoneyField(row[indexes.livingAllowance], '生活补贴', invalidAmountFields),
      departmentSequence: indexes.sequence >= 0 ? sequenceNumber(row[indexes.sequence]) : undefined
    }
    if (invalidAmountFields.length) person.invalidAmountFields = invalidAmountFields
    people.push(person)
  }
  return people
}

function findLocalHeaderRow(rows: Array<Array<string | number | null>>): number {
  return rows.findIndex((row) => {
    const headersRow = row.map((cell) => normalizeFieldName(text(cell)))
    return headersRow.includes('姓名') &&
      headersRow.some((header) => ['证件号码', '身份证号', '身份证号码'].includes(header)) &&
      headersRow.includes('岗位工资')
  })
}

function buildLocalHeaderIndexes(headersRow: string[]): {
  name: number
  idCard: number
  jobSalary: number
  salaryLevel: number
  postAllowance: number
  livingAllowance: number
  sequence: number
} {
  return {
    name: findHeaderIndex(headersRow, ['姓名', '人员姓名', '职工姓名']),
    idCard: findHeaderIndex(headersRow, ['证件号码', '身份证号', '身份证号码', '身份证件号码']),
    jobSalary: findHeaderIndex(headersRow, ['岗位工资']),
    salaryLevel: findHeaderIndex(headersRow, ['薪级工资']),
    postAllowance: findHeaderIndex(headersRow, ['岗位津贴']),
    livingAllowance: findHeaderIndex(headersRow, ['生活补贴']),
    // 序号是可选列：老工资表没有这一列时留空，不能因此让整表读不进来。
    sequence: findOptionalHeaderIndex(headersRow, ['部门内序号', '序号'])
  }
}

function findOptionalHeaderIndex(headersRow: string[], labels: string[]): number {
  try {
    return findHeaderIndex(headersRow, labels)
  } catch {
    return -1
  }
}

/** 「部门内序号」原样带出，不做重新编号；空值或非数字一律留空。 */
function sequenceNumber(value: unknown): number | undefined {
  const parsed = Number(text(value))
  return Number.isFinite(parsed) && text(value) !== '' ? parsed : undefined
}

function findHeaderIndex(headersRow: string[], labels: string[]): number {
  const normalized = headersRow.map(normalizeFieldName)
  const wanted = labels.map(normalizeFieldName)
  const exact = normalized.findIndex((header) => wanted.includes(header))
  if (exact >= 0) return exact
  const fuzzy = normalized.findIndex((header) =>
    wanted.some((label) => header.includes(label) || label.includes(header))
  )
  if (fuzzy >= 0) return fuzzy
  throw new Error(`工资表缺少字段：${labels[0]}`)
}

function amountSignature(person: {
  jobSalary: number
  salaryLevel: number
  postAllowance: number
  livingAllowance: number
}): string {
  return [
    Math.round(person.jobSalary * 100),
    Math.round(person.salaryLevel * 100),
    Math.round(person.postAllowance * 100),
    Math.round(person.livingAllowance * 100)
  ].join('|')
}

function normalizeDataset(
  dataset: IntegratedHistorySalaryDataset,
  label: string,
  warnings: string[],
  diffLogs: DiffLogEntry[]
): { people: IntegratedHistorySalaryPerson[]; conflictedIds: Set<string> } {
  const grouped = new Map<string, ParsedPerformancePerson[]>()
  for (const rawPerson of dataset.people as ParsedPerformancePerson[]) {
    const idCard = normalizeIdCard(rawPerson.idCard)
    if (!idCard) continue
    const invalidAmountFields: InvalidAmountField[] = [...(rawPerson.invalidAmountFields ?? [])]
    const normalized: ParsedPerformancePerson = {
      ...rawPerson,
      idCard,
      name: text(rawPerson.name),
      jobSalary: parseStrictMoneyField(rawPerson.jobSalary, '岗位工资', invalidAmountFields),
      salaryLevel: parseStrictMoneyField(rawPerson.salaryLevel, '薪级工资', invalidAmountFields),
      postAllowance: parseStrictMoneyField(rawPerson.postAllowance, '岗位津贴', invalidAmountFields),
      livingAllowance: parseStrictMoneyField(rawPerson.livingAllowance, '生活补贴', invalidAmountFields),
      ...(invalidAmountFields.length ? { invalidAmountFields } : {})
    }
    const list = grouped.get(idCard) ?? []
    list.push(normalized)
    grouped.set(idCard, list)
  }

  const people: IntegratedHistorySalaryPerson[] = []
  const conflictedIds = new Set<string>()
  const conflictEntries: Array<{ idCard: string; name: string; summary: string }> = []
  const invalidAmountEntries: Array<{ idCard: string; name: string; detail: string }> = []

  for (const [idCard, list] of grouped.entries()) {
    const invalidList = list.flatMap((item) => item.invalidAmountFields ?? [])
    if (invalidList.length > 0) {
      conflictedIds.add(idCard)
      const names = Array.from(new Set(list.map((item) => item.name).filter(Boolean))).sort((a, b) => a.localeCompare(b, 'zh-CN'))
      const displayName = names[0] || idCard
      const uniqDetails = Array.from(
        new Set(invalidList.map((entry) => `${entry.field}="${entry.rawValue}"`))
      ).sort((a, b) => a.localeCompare(b, 'zh-CN'))
      invalidAmountEntries.push({
        idCard,
        name: displayName,
        detail: uniqDetails.join('、')
      })
      continue
    }
    if (list.length === 1) {
      people.push(list[0])
      continue
    }
    const bySignature = new Map<string, IntegratedHistorySalaryPerson>()
    for (const item of list) {
      const sig = amountSignature(item)
      if (!bySignature.has(sig)) bySignature.set(sig, item)
    }
    const names = Array.from(new Set(list.map((item) => item.name).filter(Boolean))).sort((a, b) => a.localeCompare(b, 'zh-CN'))
    const displayName = names[0] || idCard
    if (bySignature.size === 1) {
      // 同证金额完全一致时确定性去重，不依赖输入行顺序。
      const seqs = list
        .map((item) => item.departmentSequence)
        .filter((seq): seq is number => seq !== undefined && Number.isFinite(seq))
        .sort((a, b) => a - b)
      const base = bySignature.values().next().value!
      people.push({
        ...base,
        name: displayName,
        departmentSequence: seqs[0]
      })
      warnings.push(`${label}：${displayName}（${idCard}）证件号码重复且金额一致，已确定性去重`)
      continue
    }
    // 同证金额不同：移入冲突清单，不静默按输入顺序取最后一条。
    conflictedIds.add(idCard)
    const distinctDescriptions = Array.from(bySignature.values())
      .sort((a, b) => amountSignature(a).localeCompare(amountSignature(b)))
      .map(
        (item) =>
          `岗${item.jobSalary.toFixed(2)}/薪${item.salaryLevel.toFixed(2)}/津${item.postAllowance.toFixed(2)}/补${item.livingAllowance.toFixed(2)}`
      )
    conflictEntries.push({
      idCard,
      name: displayName,
      summary: distinctDescriptions.join('；')
    })
  }

  invalidAmountEntries.sort((a, b) => a.idCard.localeCompare(b.idCard))
  for (const entry of invalidAmountEntries) {
    const desc = `${label} 存在非空非法金额（${entry.detail}），不得按 0 自动定额，已移入异常清单待核实`
    warnings.push(`${entry.name}（${entry.idCard}）：${desc}`)
    diffLogs.push({
      category: '非法金额待核',
      name: entry.name,
      idCard: entry.idCard,
      briefName: '',
      appointmentYm: '',
      description: desc
    })
  }

  conflictEntries.sort((a, b) => a.idCard.localeCompare(b.idCard))
  for (const conflict of conflictEntries) {
    const desc = `${label} 存在同证不同金额冲突（${conflict.summary}），已移入冲突清单且不参与自动计算，请清理重复记录后重试`
    warnings.push(`${conflict.name}（${conflict.idCard}）：${desc}`)
    diffLogs.push({
      category: '同证金额冲突',
      name: conflict.name,
      idCard: conflict.idCard,
      briefName: '',
      appointmentYm: '',
      description: desc
    })
  }

  return { people, conflictedIds }
}

function formatMonthRange(m1: number, m2: number): string {
  return m1 === m2 ? `${m1}月` : `${m1}-${m2}月`
}

function normalizePostLevelLabel(raw?: string): string {
  const s = text(raw)
  if (!s) return ''
  const norm = normalizeOfficialPostLevel(s)
  if (norm === '见习试用') return '见习期'
  return norm || s
}

/** 按官方标准岗位工资金额反推岗位等级（优先当年标准版本，兜底相邻版本），用于无花名册时的备注补全。 */
function inferOfficialPostLevelBySalary(salary: number, targetYear?: number): string {
  const rounded = Math.round(salary)
  if (!Number.isFinite(rounded) || rounded <= 0) return ''
  const primaryVer = inferStandardVersionByYm(undefined, targetYear)
  const versions = Array.from(new Set([primaryVer, '2024', '2021', '2018'] as const))
  for (const ver of versions) {
    if ((ver === '2024' || ver === '2021') && OFFICIAL_PROBATION_SALARIES[ver].includes(rounded)) {
      return '见习期'
    }
    const std = OFFICIAL_BASIC_SALARY_STANDARDS[ver]
    for (const [level, val] of Object.entries(std.compulsory.posts)) {
      if (val === rounded) return level
    }
    for (const [level, val] of Object.entries(std.tech.posts)) {
      if (val === rounded || applyRaiseTenPercent(val) === rounded) return level
    }
    for (const [level, val] of Object.entries(std.mgmt.posts)) {
      if (val === rounded || applyRaiseTenPercent(val) === rounded) return level
    }
    for (const [level, val] of Object.entries(std.worker.posts)) {
      if (val === rounded || applyRaiseTenPercent(val) === rounded) return level
    }
  }
  return ''
}

function buildMidYearPromoRemark(params: {
  effYm: string
  oldMonths: number
  firstJobSalary: number
  firstPostAllowance: number
  newJobSalary: number
  beforePostLevel?: string
  afterPostLevel?: string
  targetYear: number
}): string {
  const effYmDot = params.effYm.replace('-', '.')
  const range1 = formatMonthRange(1, params.oldMonths)
  const range2 = formatMonthRange(params.oldMonths + 1, 12)
  const oldLevel =
    normalizePostLevelLabel(params.beforePostLevel) ||
    inferOfficialPostLevelBySalary(params.firstJobSalary, params.targetYear)
  const newLevel =
    normalizePostLevelLabel(params.afterPostLevel) ||
    inferOfficialPostLevelBySalary(params.newJobSalary, params.targetYear)
  const isProbation =
    oldLevel === '见习期' ||
    Math.abs(params.firstPostAllowance - 578) < 0.01 ||
    Math.abs(params.firstJobSalary - 2398) < 0.01
  if (isProbation) {
    if (newLevel && newLevel !== '见习期') {
      return `${effYmDot}见习转正定级为${newLevel}，基础性绩效${range1}填见习期标准，${range2}填${newLevel}标准`
    }
    return `${effYmDot}见习转正定级，基础性绩效${range1}填见习期标准，${range2}填转正后标准`
  }
  if (oldLevel && newLevel && oldLevel !== newLevel) {
    return `${effYmDot}由${oldLevel}晋升为${newLevel}，基础性绩效${range1}填${oldLevel}标准，${range2}填${newLevel}标准`
  }
  return `${effYmDot}晋升，基础性绩效${range1}按原标准，${range2}按新标准`
}

function periodLabel(period: { year: number; month: number }): string {
  return `${period.year}-${String(period.month).padStart(2, '0')}`
}

function samePeriod(
  first: IntegratedHistorySalaryPeriod,
  second: IntegratedHistorySalaryPeriod
): boolean {
  return first.year === second.year && first.month === second.month
}

function normalizeFieldName(value: string): string {
  return value.replace(/[\s()（）]/g, '').toLowerCase()
}

function normalizeName(value: unknown): string {
  return text(value).replace(/\s+/g, '')
}

function sanitizeFileName(value: string): string {
  return text(value).replace(/[\\/:*?"<>|]/g, '_') || '结果表'
}

function stamp(): string {
  return new Date()
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/[T.]/g, '_')
    .slice(0, 17)
}

function text(value: unknown): string {
  return value === null || value === undefined ? '' : String(value).trim()
}

function normalizeIdCard(value: unknown): string {
  return text(value).replace(/[\s,]/g, '').toUpperCase()
}

function num(value: unknown): number {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0
  const parsed = Number(text(value).replace(/,/g, ''))
  return Number.isFinite(parsed) ? parsed : 0
}

function roundMoney(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100
}
