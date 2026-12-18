import {
  DEDUCTION_CLASSIFICATION_KIND,
  readPayrollDeductionClassifications,
  classifiedInsuranceForPerson,
  deductionIdentity,
  insuranceArrearsTotal,
  parseDeductionEvidence,
  splitClassifiedDeduction,
  type DeductionClassification
} from '../monthly-payroll/payrollDeductionClassification'
import { all, getDatabase } from '../../db/connection'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { normalizeIdCard, num, roundMoney, text } from '../monthly-payroll/monthlyPayrollUtils'
import { buildIntegratedActiveIdCardResolver, loadIntegratedRows } from '../monthly-payroll/integratedPayroll'
import { readMonthlyPayrollSettings } from '../monthly-payroll/monthlyPayrollSettings'
import { listMonthlyPayrollSourceVersions } from '../monthly-payroll/monthlyPayrollSources'
import { parseTaxWorkbook } from '../monthly-payroll/monthlyPayrollParsers'
import { validateMonthlyPayrollSourcePeriods } from '../monthly-payroll/monthlyPayrollPeriodChecks'
import { backpayAdjustmentChannels } from '../monthly-payroll/backpayAdjustmentRows'
import { resolveCurrentSalaryPeriod } from '../localSalaryCycle'
import { historyUnitKey } from '../historySalary'
import { readUnitSettings } from '../unitSettings'
import type { InsuranceItemKey } from '../../../shared/temporaryPayroll'

/**
 * 在职人员那一侧的个人代扣与人数，按期间取。
 *
 * 取数来源随期间走，这是「工资看期间」的直接后果：
 *
 *   - 期间就是三张表当前停的那个月 → 读 `在职工资`；
 *   - 更早的月份 → 读 `历史工资信息表`（三张表只留当月，月结后已经结转过去了）。
 *
 * **两条路径都必须先合并到人再统计。** 在职工资一个人可以有多条行：数币卡人员的交通费
 * 走 002 批次（见 `loadTraffic002Total`），基本工资在 001，同一个人两行；历史档案里也可能
 * 留有同人同批次的多条旧行。直接数行数会把人数抬高、金额算重，而
 * 临时侧的参保人数是 `new Set(...).size`（`temporaryPayrollStore`），两边口径必须一致，
 * 否则人数关卡（本模块的第一道闸）会拿错的数去拦本来正常的月份。
 *
 * 合并规则与工资链路的规范口径 `loadIntegratedRows` 完全相同：先按
 * (证件号码, 工资批次编码) 取最新一条，再按证件号码把金额跨批次相加。没有证件号码的行
 * 进不来——导入本来就会因缺少身份列整单中止，所以这里同样不猜。
 *
 * **医疗只给合并值。** `在职工资` 的「医疗保险」字段本身就是基本医疗与大额医疗合在一起的
 * 一个数，没有任何字段能把它拆开。想按人数 × 单价去拆是错的——大额的每人单价是该期
 * 该地的计费标准，不是常数。所以这里如实返回合并值，由核对那层按合并口径比。
 */
export interface ActiveSideTotals {
  /** 数据来自哪儿，写进核对结果，界面要如实标注。 */
  source: 'current-tables' | 'history'
  /** 在职人数（人数关卡用）。已按证件号码去重，不是工资表行数。 */
  headcount: number
  /** 逐险种个人代扣。医疗不在这里，见 medicalPersonalMerged。 */
  personal: Partial<Record<InsuranceItemKey, number>>
  /** 基本医疗 + 大额医疗的个人代扣合计，拆不开。 */
  medicalPersonalMerged: number
  /** 住房公积金个人。社保申报文件不含公积金，另走公积金汇缴核对。 */
  housingPersonal: number
  /** 该期可确认的个人所得税合计；依据缺失时不能把混合补扣列或零冒充个税。 */
  personalTax: number | null
  personalTaxNote?: string
  /** 证件号码集合，用于与临时人员查重。一人一条。 */
  idCards: string[]
  /** 姓名集合。临时表没填证件号码时只能按姓名比，重名区分不了。 */
  names: string[]
}

/** 合并到人之后的一条：金额已跨批次相加。 */
interface ActivePerson {
  idCard: string
  name: string
  values: Record<string, unknown>
}

/** 跨批次要相加的金额字段。非金额字段取代表行，不相加。 */
const SUMMED_FIELDS = [
  '养老保险缴费',
  '职业年金缴费',
  '医疗保险',
  '失业保险',
  '公积金',
  '补扣工资',
  '当月个人所得税'
] as const

interface HistoryRow {
  id_card: unknown
  name: unknown
  batch_id: unknown
  values_json: string
}

export async function loadActiveSideTotals(period: string): Promise<ActiveSideTotals> {
  const current = await resolveCurrentSalaryPeriod()
  const currentText = `${current.year}-${String(current.month).padStart(2, '0')}`
  return currentText === period ? await loadFromCurrentTables(period) : await loadFromHistory(period)
}

async function loadFromCurrentTables(period: string): Promise<ActiveSideTotals> {
  // 走工资链路的规范口径，返回的就是一人一条、金额已跨批次合并的行。
  const rows = await loadIntegratedRows('在职工资')
  const people = rows.map((row) => ({ idCard: row.idCard, name: row.name, values: row.values }))
  const settings = await readMonthlyPayrollSettings()
  const classifications = settings.dataSourceMode === 'integrated' ? await readPayrollDeductionClassifications() : []
  const classifiedInsurance = roundMoney(people.reduce((sum, person) => sum + insuranceArrearsTotal(classifiedInsuranceForPerson(classifications, person.idCard)), 0))
  const tax = settings.dataSourceMode === 'integrated'
    ? { personalTax: splitClassifiedDeduction(taxFromField(people, settings.taxField).personalTax!, classifiedInsurance).tax }
    : await currentWorkbookTax(period, people)
  return summarize(people, 'current-tables', tax)
}

async function loadFromHistory(period: string): Promise<ActiveSideTotals> {
  const [year, month] = period.split('-').map((part) => Number(part))
  const unit = await readUnitSettings()
  const database = await getDatabase()
  // 按 r.id 升序取，后面的 Map 写入天然保留同一 (证件号码, 批次) 的最后一条。
  const rows = await all<HistoryRow>(
    database,
    `SELECT r.id_card, r.name, r.batch_id, r.values_json
     FROM history_salary_records r
     JOIN history_salary_periods p ON p.id = r.period_id
     WHERE p.unit_key = ? AND p.year = ? AND p.month = ? AND r.salary_type_id = 'local-active'
     ORDER BY r.id`,
    [historyUnitKey(unit.unitImportCode, unit.unitFullName), year, month]
  )
  const people = mergeHistoryPeople(rows)
  const runs = await all<{ tax_field: string | null; data_source_mode: string | null; report_snapshot: string | null }>(
    database,
    `SELECT tax_field, data_source_mode, report_snapshot FROM monthly_payroll_runs
     WHERE year = ? AND month = ? AND unit_full_name = ? AND COALESCE(is_outdated, 0) = 0
     ORDER BY CASE WHEN archived_at IS NOT NULL THEN 0 ELSE 1 END, created_at DESC, id DESC LIMIT 1`,
    [year, month, unit.unitFullName]
  )
  const report = runs[0]
  const snapshot = report?.report_snapshot ? safeParse(report.report_snapshot) : {}
  const mode = report?.data_source_mode || snapshot.dataSourceMode
  const field = report?.tax_field || snapshot.taxField
  let tax: ActiveTax
  if (mode === 'integrated' && (field === '补扣工资' || field === '当月个人所得税')) {
    const rawTax = taxFromField(people, field).personalTax!
    if (field === '补扣工资') {
      const batches = await all<{ meta_json: string }>(
        database,
        'SELECT meta_json FROM operation_batches WHERE kind = ? ORDER BY id',
        [DEDUCTION_CLASSIFICATION_KIND]
      ).catch((error) => {
        if (error instanceof Error && /no such table/i.test(error.message)) return [] as Array<{ meta_json: string }>
        throw error
      })
      const entriesByKey = new Map<string, DeductionClassification>()
      for (const batch of batches) {
        const evidence = parseDeductionEvidence(batch.meta_json)
        if (evidence.unitName !== unit.unitFullName || evidence.period !== period) continue
        for (const entry of evidence.entries) {
          const key = deductionIdentity(entry.idCard, entry.batchCode)
          const previous = entriesByKey.get(key)
          if (previous && JSON.stringify(previous) !== JSON.stringify(entry)) {
            throw new Error(`历史月份 ${period} 存在冲突的保险补缴分类（${entry.name}），请核对操作记录`)
          }
          entriesByKey.set(key, entry)
        }
      }
      const classifiedList = [...entriesByKey.values()]
      const classifiedInsurance = roundMoney(
        people.reduce(
          (sum, person) => sum + insuranceArrearsTotal(classifiedInsuranceForPerson(classifiedList, person.idCard)),
          0
        )
      )
      tax = { personalTax: splitClassifiedDeduction(rawTax, classifiedInsurance).tax }
    } else {
      tax = { personalTax: rawTax }
    }
  } else if (mode === 'salary-workbook') {
    tax = historyWorkbookTax(snapshot, people)
  } else {
    tax = unknownTax('缺少该期有效报表的个税来源记录，请核实历史个税依据')
  }
  return summarize(people, 'history', tax)
}

type ActiveTax = Pick<ActiveSideTotals, 'personalTax' | 'personalTaxNote'>

function unknownTax(personalTaxNote: string): ActiveTax {
  return { personalTax: null, personalTaxNote }
}

function taxFromField(people: readonly ActivePerson[], field: string): ActiveTax {
  return { personalTax: roundMoney(people.reduce((total, person) => total + num(person.values[field]), 0)) }
}

async function currentWorkbookTax(period: string, people: readonly ActivePerson[]): Promise<ActiveTax> {
  const [year, month] = period.split('-').map(Number)
  const versions = (await listMonthlyPayrollSourceVersions(year, month))
    .filter(version => version.kind === 'tax' && version.status === 'current')
  const version = versions[0]
  const path = version?.archivePath
  if (versions.length !== 1 || !path) return unknownTax('缺少唯一的本期个税源文件副本，请核实后重新预处理')
  const fingerprint = () => createHash('sha256').update(readFileSync(path)).digest('hex')
  try {
    if (fingerprint() !== version.sha256) return unknownTax('本期个税源文件副本已变化，请核实后重新预处理')
    const tax = await parseTaxWorkbook(path)
    validateMonthlyPayrollSourcePeriods({ year, month }, undefined, tax)
    if (fingerprint() !== version.sha256) return unknownTax('读取期间个税源文件副本已变化，请重新核实')
    const resolveIdCard = await buildIntegratedActiveIdCardResolver()
    const activeIds = new Set(people.map(person => person.idCard))
    return {
      personalTax: roundMoney(tax.rows.filter(row => activeIds.has(normalizeIdCard(resolveIdCard(row.idCard, row.name))))
        .reduce((total, row) => total + row.taxAmount, 0)),
      personalTaxNote: '在职个税取本期个税源文件中已匹配的在职人员金额'
    }
  } catch (error) {
    return unknownTax(`本期个税依据无法核实：${error instanceof Error ? error.message : String(error)}`)
  }
}

function historyWorkbookTax(snapshot: Record<string, unknown>, people: readonly ActivePerson[]): ActiveTax {
  if (snapshot.ok !== true || !Array.isArray(snapshot.sheets)) return unknownTax('该期报表缺少完整个税分项快照，请核实历史个税依据')
  const sheet = snapshot.sheets.find((item: unknown) => item && typeof item === 'object' && 'name' in item && item.name === '补发工资')
  if (!sheet || !Array.isArray(sheet.rows)) return unknownTax('该期报表缺少完整个税分项快照，请核实历史个税依据')
  const activeIds = new Set(people.map(person => person.idCard))
  const taxIndex = backpayAdjustmentChannels.taxDeduction.index
  let total = 0
  for (const row of sheet.rows) {
    if (!Array.isArray(row) || row.length <= taxIndex) return unknownTax('该期报表个税分项快照不完整，请核实历史个税依据')
    // 该通道保存 -taxAmount；正数是退税，读取时也必须恢复为负个税。
    if (activeIds.has(normalizeIdCard(row[0]))) total -= num(row[taxIndex])
  }
  return { personalTax: roundMoney(total), personalTaxNote: '在职个税取该期有效报表保存的个税分项' }
}

/**
 * 历史档案是按工资表原始行逐条存的（`localSalarySnapshot` 保留了 batch_id），
 * 所以要在这里补做 `loadIntegratedRows` 那两步，才能与当月口径对齐。
 */
function mergeHistoryPeople(rows: readonly HistoryRow[]): ActivePerson[] {
  const latestByIdBatch = new Map<string, HistoryRow>()
  for (const row of rows) {
    const idCard = normalizeIdCard(row.id_card)
    if (!idCard) continue
    latestByIdBatch.set(`${idCard}\u0000${text(row.batch_id)}`, row)
  }

  const byPerson = new Map<string, ActivePerson>()
  for (const row of latestByIdBatch.values()) {
    const idCard = normalizeIdCard(row.id_card)
    const values = safeParse(row.values_json)
    const existing = byPerson.get(idCard)
    if (!existing) {
      byPerson.set(idCard, { idCard, name: text(row.name) || text(values['姓名']), values: { ...values } })
      continue
    }
    for (const field of SUMMED_FIELDS) {
      existing.values[field] = num(existing.values[field]) + num(values[field])
    }
  }
  return [...byPerson.values()]
}

function safeParse(value: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(value) as unknown
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

function summarize(people: readonly ActivePerson[], source: ActiveSideTotals['source'], tax: ActiveTax): ActiveSideTotals {
  const sum = (field: string): number =>
    roundMoney(people.reduce((total, person) => total + num(person.values[field]), 0))
  return {
    source,
    headcount: people.length,
    personal: {
      'pension-institution': sum('养老保险缴费'),
      annuity: sum('职业年金缴费'),
      unemployment: sum('失业保险')
    },
    medicalPersonalMerged: sum('医疗保险'),
    housingPersonal: sum('公积金'),
    ...tax,
    idCards: people.map((person) => person.idCard),
    names: people.map((person) => person.name.trim()).filter(Boolean)
  }
}
