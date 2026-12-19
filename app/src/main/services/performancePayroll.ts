import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { extname } from 'node:path'
import ExcelJS from 'exceljs'
import * as XLSX from 'xlsx'
import { readExternalWorkbook } from './readExternalWorkbook'
import { getDataOutputPath, getUniqueDataOutputPath } from '../config/paths'
import { getDatabase, loadPersonnelStatusIdentitySets } from '../db/connection'
import { readUnitSettings } from './unitSettings'
import { listHistorySalaryRecords } from './historySalary'
import { ensureArchiveUnit } from './archiveService'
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
  personnelStatusByIdCard?: ReadonlyMap<string, string>
  resolveStatusByIdCard?: (idCard: string) => string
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

export async function generatePerformancePayrollFromHistory(
  input: PerformancePayrollHistoryGenerateInput
): Promise<PerformancePayrollGenerateResult> {
  if (samePeriod(input.firstPeriod, input.secondPeriod)) {
    throw new Error('请选择两个不同月份')
  }

  const [localFirst, localSecond] = await Promise.all([
    loadLocalHistoryDataset(input.firstPeriod),
    loadLocalHistoryDataset(input.secondPeriod)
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

  const unit = await readUnitSettings()
  const excelBriefRecords = input.briefPath ? await readBriefRecordsFromFile(input.briefPath) : []
  const archiveBatchIds = (input.archiveBatchIds ?? []).map((id) => String(id ?? '').trim()).filter(Boolean)
  let archiveBriefRecords: BriefLiteRecord[] = []
  if (archiveBatchIds.length > 0) {
    const unitKey = String(unit.unitImportCode || unit.unitFullName || '').trim()
    if (!unitKey) {
      throw new Error('请先在「单位设置」中配置单位全称或预算编码，再引入工资档案批次')
    }
    const db = await getDatabase()
    const archiveUnit = ensureArchiveUnit(db, unitKey)
    archiveBriefRecords = extractBriefRecordsFromArchiveBatches(
      db,
      archiveUnit.unitId,
      archiveUnit.unitKey,
      archiveBatchIds,
      { includeMismatch: Boolean(input.ignoreArchiveCalibrationIssues) }
    ).records
  }
  let briefRecords: BriefLiteRecord[] | undefined
  if (excelBriefRecords.length > 0 && archiveBriefRecords.length > 0) {
    const mergedByName = new Map<string, BriefLiteRecord>()
    for (const rec of excelBriefRecords) mergedByName.set(rec.name.replace(/\s+/g, ''), rec)
    for (const rec of archiveBriefRecords) {
      const k = rec.name.replace(/\s+/g, '')
      const prev = mergedByName.get(k)
      if (!prev) {
        mergedByName.set(k, rec)
      } else {
        mergedByName.set(k, {
          ...prev,
          appointmentYm: rec.appointmentYm || prev.appointmentYm,
          workStartYm: prev.workStartYm || rec.workStartYm,
          amounts: { ...prev.amounts, ...rec.amounts }
        })
      }
    }
    briefRecords = Array.from(mergedByName.values())
  } else if (excelBriefRecords.length > 0) {
    briefRecords = excelBriefRecords
  } else if (archiveBriefRecords.length > 0) {
    briefRecords = archiveBriefRecords
  }
  const resolveStatusByIdCard = await loadPersonnelStatusResolver()
  return generatePerformancePayrollAsync(
    {
      unitName: unit.unitFullName,
      first: localFirst!,
      second: localSecond!,
      briefRecords,
      templatePath: input.templatePath,
      targetYear: input.secondPeriod.year
    },
    { resolveStatusByIdCard }
  )
}

async function readBriefRecordsFromFile(briefPath: string): Promise<BriefLiteRecord[]> {
  const workbook = await readExternalWorkbook(briefPath, { type: 'buffer', cellDates: false })
  const sheet = workbook.Sheets[workbook.SheetNames[0]]
  if (!sheet) throw new Error('调资简表是空的')
  const aoa = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: '', raw: true })
  const parsed = parseSalaryBrief(aoa)
  return parsed.records.map((rec) => ({
    rowNumber: rec.rowNumber,
    personCode: rec.personCode,
    name: rec.name,
    workStartYm: rec.workStartYm,
    appointmentYm: rec.appointmentYm,
    amounts: rec.amounts
  }))
}

/** 绩效工资只读取已经同步的本地历史工资信息表。 */
async function loadLocalHistoryDataset(
  period: IntegratedHistorySalaryPeriod
): Promise<IntegratedHistorySalaryDataset | undefined> {
  const records = await listHistorySalaryRecords(period)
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
    people: eligibleRecords.map((record) => ({
      name: record.name,
      idCard: record.idCard,
      jobSalary: roundMoney(num(record.values['岗位工资'])),
      salaryLevel: roundMoney(num(record.values['薪级工资'])),
      postAllowance: roundMoney(num(record.values['岗位津贴'])),
      livingAllowance: roundMoney(num(record.values['生活补贴'])),
      departmentSequence: sequenceNumber(record.values['部门内序号'])
    })),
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
  const unit = await readUnitSettings()
  const first = await readLocalHistoryWorkbook(input.firstWorkbookPath, input.firstPeriod)
  const second = await readLocalHistoryWorkbook(input.secondWorkbookPath, input.secondPeriod)
  const briefRecords = input.briefPath ? await readBriefRecordsFromFile(input.briefPath) : undefined
  const resolveStatusByIdCard = await loadPersonnelStatusResolver()
  return generatePerformancePayrollAsync(
    {
      unitName: unit.unitFullName,
      first,
      second,
      briefRecords,
      templatePath: input.templatePath,
      targetYear: input.secondPeriod.year
    },
    { resolveStatusByIdCard }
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
  const firstPeople = normalizeDataset(input.first, `${periodLabel(input.first)} 第一份`, warnings)
  const secondPeople = normalizeDataset(input.second, `${periodLabel(input.second)} 第二份`, warnings)
  const firstSourceRecordCount = input.first.sourceRecordCount ?? firstPeople.length
  const secondSourceRecordCount = input.second.sourceRecordCount ?? secondPeople.length
  const secondById = new Map(secondPeople.map((person) => [person.idCard, person]))

  const targetYear = Number.isInteger(input.targetYear) ? input.targetYear! : input.second.year
  const yearStartYm = `${targetYear}-01`
  const yearEndYm = `${targetYear}-12`

  const briefRecords = input.briefRecords ?? []
  const usedBrief = briefRecords.length > 0
  const briefByName = new Map<string, BriefLiteRecord[]>()
  for (const rec of briefRecords) {
    const clean = normalizeName(rec.name)
    if (!clean) continue
    const list = briefByName.get(clean) ?? []
    list.push(rec)
    briefByName.set(clean, list)
  }

  const diffLogs: DiffLogEntry[] = []
  const groups: PersonGroup[] = []
  let matchedCount = 0
  let changedCount = 0
  let normalCount = 0
  let secondMissingCount = 0
  let orderCounter = 0

  const matchBrief = (name: string, idCard: string): BriefLiteRecord | undefined => {
    if (!usedBrief) return undefined
    const candidates = briefByName.get(normalizeName(name)) ?? []
    if (candidates.length === 1) return candidates[0]
    if (candidates.length > 1) {
      diffLogs.push({
        category: '简表重名未关联',
        name,
        idCard,
        briefName: name,
        appointmentYm: '',
        description: `简表中存在 ${candidates.length} 名同名人员，已跳过自动关联并按前后月口径处理`
      })
    }
    return undefined
  }

  for (const first of firstPeople) {
    orderCounter += 1
    const second = secondById.get(first.idCard)
    const bRec = matchBrief(second?.name || first.name, first.idCard)

    if (!second) {
      secondMissingCount += 1
      const statusRemark = secondMissingRemark(first.idCard, options)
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
            jobSalary: first.jobSalary,
            salaryLevel: first.salaryLevel,
            postAllowance: postV,
            livingAllowance: livingV,
            months: '',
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
        description: `前月有此人但后月缺失（状态：${statusRemark}），计发月份已留空，填上月数后公式将自动计算小计与全年金额`
      })
      continue
    }

    matchedCount += 1
    secondById.delete(first.idCard)

    if (bRec) {
      const postOld = first.postAllowance
      const livingOld = first.livingAllowance
      const postNew = roundMoney(num(bRec.amounts['岗位津贴']))
      const livingNew = roundMoney(num(bRec.amounts['生活补贴']))
      const briefJob = roundMoney(num(bRec.amounts['岗位工资']))
      const jobChanged = roundMoney(briefJob - first.jobSalary) !== 0

      if (jobChanged && isValidYm(bRec.appointmentYm)) {
        const effYm = nextMonth(bRec.appointmentYm)
        if (compareYm(effYm, yearEndYm) > 0) {
          normalCount += 1
          const remark = `${bRec.appointmentYm}任职，次月(${effYm})起执行新标准，本年按原标准`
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
                jobSalary: first.jobSalary,
                salaryLevel: first.salaryLevel,
                postAllowance: postOld,
                livingAllowance: livingNew,
                months: 12,
                remark
              })
            ]
          })
          diffLogs.push({
            category: '过渡表-次年执行',
            name: second.name || first.name,
            idCard: first.idCard,
            briefName: bRec.name,
            appointmentYm: bRec.appointmentYm,
            description: remark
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
                jobSalary: first.jobSalary,
                salaryLevel: first.salaryLevel,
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
          const remark = `${bRec.appointmentYm}任职，${formatMonthRange(1, oldMonths)}按原标准，${formatMonthRange(oldMonths + 1, 12)}按新标准`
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
                jobSalary: first.jobSalary,
                salaryLevel: first.salaryLevel,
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
              jobSalary: first.jobSalary,
              salaryLevel: first.salaryLevel,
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
              jobSalary: first.jobSalary,
              salaryLevel: first.salaryLevel,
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
          months: 4,
          remark: '新进/调入'
        })
      ]
    })
    diffLogs.push({
      category: '过渡表-新进/调入',
      name: second.name,
      idCard: second.idCard,
      briefName: bRec?.name ?? '',
      appointmentYm: bRec?.appointmentYm ?? '',
      description: '前月无此人，基本工资填 0、计发月份默认填 4，请核对实际参加工作/调入月份'
    })
  }

  sortPersonGroups(groups)
  const outputRows = groups.flatMap((group) => group.rows)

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

/** 异步入口（支持套用官方《奖励性绩效工资计算过渡表》.xlsx 模板保留原样式/样表/签字说明）。 */
export async function generatePerformancePayrollAsync(
  input: PerformancePayrollGenerateInput,
  options: PerformancePayrollOptions = {}
): Promise<PerformancePayrollGenerateResult> {
  if (!input.templatePath) {
    return generatePerformancePayroll(input, options)
  }
  const plan = buildPerformancePlan(input, options)
  const outputDir = getDataOutputPath()
  mkdirSync(outputDir, { recursive: true })
  const filePath = getUniqueDataOutputPath(
    `${plan.unitFileStem}奖励性绩效工资计算过渡表_${plan.targetYear}_${stamp()}.xlsx`
  )
  await writeTemplateTransitionWorkbook(
    input.templatePath,
    filePath,
    plan.outputRows,
    plan.diffLogs,
    plan.unitDisplayName
  )
  return toGenerateResult(filePath, plan, true)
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
    typeof params.months === 'number' ? roundMoney(monthlyStandardSubtotal * params.months) : ''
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
  groups.sort((left, right) => {
    const lSeq = left.sortSequence
    const rSeq = right.sortSequence
    if (typeof lSeq === 'number' && typeof rSeq === 'number' && lSeq !== rSeq) {
      return lSeq - rSeq
    }
    if (typeof lSeq === 'number' && typeof rSeq !== 'number') return -1
    if (typeof lSeq !== 'number' && typeof rSeq === 'number') return 1
    if (typeof left.briefRowNumber === 'number' && typeof right.briefRowNumber === 'number' && left.briefRowNumber !== right.briefRowNumber) {
      return left.briefRowNumber - right.briefRowNumber
    }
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
  unitName: string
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

  rows.forEach((row, idx) => {
    const r = dataStartRow + idx
    for (let c = 1; c <= 16; c += 1) {
      worksheet.getCell(r, c).value = null
    }

    if (row.kind === 'PROMO_2') {
      worksheet.getCell(r, 6).value = row.postAllowance
      worksheet.getCell(r, 7).value = row.livingAllowance
      worksheet.getCell(r, 9).value = { formula: `SUM(F${r}:H${r})`, result: row.monthlyStandardSubtotal }
      if (typeof row.months === 'number') worksheet.getCell(r, 10).value = row.months
      worksheet.getCell(r, 11).value = {
        formula: `IF(J${r}="","",ROUND(I${r}*J${r},2))`,
        result: typeof row.annualAmount === 'number' ? row.annualAmount : ''
      }
      if (row.remark) worksheet.getCell(r, 16).value = row.remark
    } else {
      worksheet.getCell(r, 1).value = row.sequence === '' ? idx + 1 : row.sequence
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
        formula: `IF(J${r}="","",ROUND(I${r}*J${r},2))`,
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
    const sumAnnual = roundMoney(
      rows.reduce((acc, row) => acc + (typeof row.annualAmount === 'number' ? row.annualAmount : 0), 0)
    )
    worksheet.getCell(newTotalRow, 5).value = {
      formula: `SUM(E${dataStartRow}:E${lastDataRow})`,
      result: roundMoney(sumBase)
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
  writeFileSync(outputPath, Buffer.from(buffer as ArrayBuffer))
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

function secondMissingRemark(
  idCard: string,
  options: PerformancePayrollOptions
): string {
  const normalized = normalizeIdCard(idCard)
  const status = text(
    options.personnelStatusByIdCard?.get(normalized) ??
    options.resolveStatusByIdCard?.(normalized)
  )
  if (status.includes(retiredPersonnelStatus)) return retiredPersonnelStatus
  if (status.includes(transferredPersonnelStatus)) return transferredPersonnelStatus
  return '缺失'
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

function parseLocalSalaryRows(rows: Array<Array<string | number | null>>): IntegratedHistorySalaryPerson[] {
  const headerIndex = findLocalHeaderRow(rows)
  const people: IntegratedHistorySalaryPerson[] = []
  const startIndex = headerIndex >= 0 ? headerIndex + 1 : 1
  const indexes = headerIndex >= 0
    ? buildLocalHeaderIndexes(rows[headerIndex].map((cell) => text(cell)))
    : { name: 6, idCard: 7, jobSalary: 12, salaryLevel: 13, postAllowance: 14, livingAllowance: 15, sequence: -1 }

  for (let index = startIndex; index < rows.length; index += 1) {
    const row = rows[index]
    const idCard = normalizeIdCard(row[indexes.idCard])
    if (!idCard) continue
    people.push({
      name: text(row[indexes.name]),
      idCard,
      jobSalary: roundMoney(num(row[indexes.jobSalary])),
      salaryLevel: roundMoney(num(row[indexes.salaryLevel])),
      postAllowance: roundMoney(num(row[indexes.postAllowance])),
      livingAllowance: roundMoney(num(row[indexes.livingAllowance])),
      departmentSequence: indexes.sequence >= 0 ? sequenceNumber(row[indexes.sequence]) : undefined
    })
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

function normalizeDataset(
  dataset: IntegratedHistorySalaryDataset,
  label: string,
  warnings: string[]
): IntegratedHistorySalaryPerson[] {
  const byId = new Map<string, IntegratedHistorySalaryPerson>()
  for (const person of dataset.people) {
    const idCard = normalizeIdCard(person.idCard)
    if (!idCard) continue
    if (byId.has(idCard)) {
      warnings.push(`${label}：${person.name || idCard} 证件号码重复，已保留最后一条`)
    }
    byId.set(idCard, {
      ...person,
      idCard,
      name: text(person.name),
      jobSalary: roundMoney(num(person.jobSalary)),
      salaryLevel: roundMoney(num(person.salaryLevel)),
      postAllowance: roundMoney(num(person.postAllowance)),
      livingAllowance: roundMoney(num(person.livingAllowance))
    })
  }
  return Array.from(byId.values())
}

function formatMonthRange(m1: number, m2: number): string {
  return m1 === m2 ? `${m1}月` : `${m1}-${m2}月`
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
