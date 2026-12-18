import { createHash, randomUUID } from 'node:crypto'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import * as XLSX from 'xlsx'
import { getImportPath } from '../../config/paths'
import { assertPermission } from '../../core/permissions/permissions'
import { withExclusiveBusinessOperation } from '../businessOperationGate'
import { classifyMonthlyPayrollFile } from '../excelImportWatcher'
import { readExternalWorkbook } from '../readExternalWorkbook'
import { parseTaxWorkbook } from '../monthly-payroll/monthlyPayrollParsers'
import { validateMonthlyPayrollSourcePeriods } from '../monthly-payroll/monthlyPayrollPeriodChecks'
import { normalizeHeader, normalizeIdCard, roundMoney } from '../monthly-payroll/monthlyPayrollUtils'
import type { TemporaryPayrollLedger } from '../../../shared/temporaryPayrollLedger'
import { computeTemporaryPayrollLedgerRowTotals } from '../../../shared/temporaryPayrollLedger'
import type { TemporaryPayrollAccountingRequest, TemporaryPayrollReportRequest, TemporaryPayrollTaxReview } from '../../../shared/temporaryPayrollReport'
import { getTemporaryPayrollLedger, persistTemporaryPayrollLedgerVersion, readTemporaryPayrollUnitContext, withTemporaryPayrollAmountSources } from './temporaryPayrollLedgerService'
import { generateTemporaryPayrollAccounting } from './temporaryPayrollOutputService'

type Review = { result: TemporaryPayrollTaxReview; unitKey: string; ledgerHash: string; sourceStamp: string; expires: number }
const reviews = new Map<string, Review>()
const hash = (value: string | Buffer): string => createHash('sha256').update(value).digest('hex')
const ledgerHash = (ledger: TemporaryPayrollLedger): string => hash(JSON.stringify(ledger))

/** 固定导入根目录、按内容识别；文件内容也参与复核，不能在确认期间被换掉。 */
async function taxSources(): Promise<Array<{ fileName: string; filePath: string; hash: string }>> {
  const root = getImportPath()
  const sources: Array<{ fileName: string; filePath: string; hash: string }> = []
  for (const fileName of readdirSync(root).sort()) {
    const filePath = join(root, fileName)
    if (!/\.xlsx?$/i.test(fileName) || fileName.startsWith('~$') || !statSync(filePath).isFile()) continue
    if (await classifyMonthlyPayrollFile(filePath) === 'tax') sources.push({ fileName, filePath, hash: hash(readFileSync(filePath)) })
  }
  return sources
}
const sourceStamp = (sources: Awaited<ReturnType<typeof taxSources>>): string => hash(JSON.stringify(sources))

/** 通用旧解析器兼容非数字转0；本次写税额前必须严格校验原单元格，不能把错误公式或文本写成0。 */
async function assertNumericTaxCells(filePath: string): Promise<void> {
  const workbook = await readExternalWorkbook(filePath, { cellDates: false, type: 'buffer' })
  const sheet = workbook.Sheets[workbook.SheetNames[0]]
  if (!sheet) throw new Error('个税文件没有工作表')
  const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: null, raw: false })
  const headerIndex = rows.findIndex(row => ['姓名', '证件号码'].every(key => row.some(cell => normalizeHeader(String(cell ?? '')) === key)))
  if (headerIndex < 0) throw new Error('个税文件缺少姓名或证件号码表头')
  const headers = rows[headerIndex].map(cell => normalizeHeader(String(cell ?? '')))
  const column = headers.findIndex(key => ['应补（退）税额', '本期应补（退）税额'].includes(key))
  if (column < 0) throw new Error('个税文件缺少本期应补（退）税额，不使用累计税额代替')
  const origin = XLSX.utils.decode_range(sheet['!ref'] ?? 'A1').s
  for (let i = headerIndex + 1; i < rows.length; i++) {
    const cell = sheet[XLSX.utils.encode_cell({ r: origin.r + i, c: origin.c + column })]
    if (cell?.t === 'e' || (cell?.f && cell.v == null)) throw new Error(`个税文件第${origin.r + i + 1}行税额公式错误或缺少计算结果，请在Excel中核查后重新保存`)
    const raw = String(rows[i][column] ?? '').trim().replace(/,/g, '')
    if (raw && (!/^-?\d+(\.\d+)?$/.test(raw) || !Number.isSafeInteger(Math.round(Number(raw) * 100)))) {
      throw new Error(`个税文件第${i + 1}行税额不是有效金额，请检查数值或公式`)
    }
  }
}

export async function previewTemporaryPayrollTax(input: TemporaryPayrollReportRequest): Promise<TemporaryPayrollTaxReview> {
  return withExclusiveBusinessOperation('核对校聘个税', async () => {
    const unit = await readTemporaryPayrollUnitContext()
    if (!unit.enabled) throw new Error('校聘工资功能已停用')
    const ledger = await getTemporaryPayrollLedger({ period: input.period })
    if (!ledger.isCurrent || ledger.readOnlyReason || ledger.importVersion !== input.version || !ledger.rows.length) throw new Error('校聘工资版本已变化或不可修改，请刷新后核对')
    const reportPeriod = input.reportPeriod
    if (!reportPeriod || !/^\d{4}-(0[1-9]|1[0-2])$/.test(reportPeriod)) throw new Error('请选择有效报账月份')
    const sources = await taxSources()
    const result: TemporaryPayrollTaxReview = {
      reviewId: randomUUID(), period: ledger.period, reportPeriod, version: ledger.importVersion,
      sourceFileName: sources.map(source => source.fileName).join('、'), matchedCount: 0,
      differences: [], blankTaxRows: [], unmatched: [], warnings: [], blockers: []
    }
    if (sources.length > 1) result.blockers.push('导入目录存在多份个税表，请只保留本次申报使用的一份后重新核对。')
    if (!sources.length) result.warnings.push('未检测到个税表，无法核对；继续生成将使用台账原有个税。')
    if (sources.length === 1) {
      try {
        const source = sources[0]
        await assertNumericTaxCells(source.filePath)
        const tax = await parseTaxWorkbook(source.filePath)
        const [year, month] = reportPeriod.split('-').map(Number)
        validateMonthlyPayrollSourcePeriods({ year, month }, undefined, tax)
        const taxById = new Map<string, typeof tax.rows>()
        for (const row of tax.rows) {
          const id = normalizeIdCard(row.idCard)
          if (id) taxById.set(id, [...(taxById.get(id) ?? []), row])
        }
        const blankById = new Map<string, typeof tax.rows>()
        for (const row of tax.blankTaxRows ?? []) {
          const id = normalizeIdCard(row.idCard)
          if (id) blankById.set(id, [...(blankById.get(id) ?? []), row])
        }
        if (tax.missingIdCards.length) result.warnings.push(`个税表有${tax.missingIdCards.length}行缺少证件号码，不能按姓名回填。`)
        const counts = new Map<string, number>()
        for (const row of ledger.rows) { const id = normalizeIdCard(row.idCard); counts.set(id, (counts.get(id) ?? 0) + 1) }
        for (const row of ledger.rows) {
          const id = normalizeIdCard(row.idCard)
          const candidates = taxById.get(id) ?? []
          const blankCandidates = blankById.get(id) ?? []
          if (!id) { result.unmatched.push({ rowIndex: row.rowIndex, name: row.name, reason: '工资记录缺少证件号码' }); continue }
          if (counts.get(id)! > 1) { result.unmatched.push({ rowIndex: row.rowIndex, name: row.name, reason: '工资记录证件号码重复，不能分摊个税' }); continue }
          if (candidates.length + blankCandidates.length > 1) {
            result.unmatched.push({ rowIndex: row.rowIndex, name: row.name, reason: '个税表证件号码重复' }); continue
          }
          if (blankCandidates.length === 1) {
            if (blankCandidates[0].name.trim() && blankCandidates[0].name.trim() !== row.name.trim()) {
              result.unmatched.push({ rowIndex: row.rowIndex, name: row.name, reason: '证件号码相同但姓名不同' }); continue
            }
            const oldTax = row.otherDeductions.personalTax ?? 0
            const totalsAtZero = computeTemporaryPayrollLedgerRowTotals({ ...row, otherDeductions: { ...row.otherDeductions, personalTax: 0 } })
            result.blankTaxRows!.push({
              rowIndex: row.rowIndex,
              name: row.name,
              idCard: row.idCard,
              sourceRowNumber: blankCandidates[0].rowNumber,
              oldTax,
              oldNet: row.totals.netPay,
              newNet: totalsAtZero.netPay
            })
            continue
          }
          if (candidates.length === 1) {
            if (candidates[0].name.trim() !== row.name.trim()) {
              result.unmatched.push({ rowIndex: row.rowIndex, name: row.name, reason: '证件号码相同但姓名不同' }); continue
            }
            const newTax = candidates[0].taxAmount
            if (newTax < 0) { result.blockers.push(`${row.name}本次税额为负数，需先确认退税处理，不能直接写入工资代扣。`); continue }
            const changed = { ...row, otherDeductions: { ...row.otherDeductions, personalTax: newTax } }
            const totals = computeTemporaryPayrollLedgerRowTotals(changed)
            if (totals.netPay < 0) { result.blockers.push(`${row.name}核对后实发为负数，请检查税额和工资。`); continue }
            result.matchedCount++
            const rawOldTax = row.otherDeductions.personalTax
            const oldTax = rawOldTax ?? 0
            if (rawOldTax === null || roundMoney(oldTax) !== newTax) result.differences.push({ rowIndex: row.rowIndex, name: row.name, oldTax, newTax, oldNet: row.totals.netPay, newNet: totals.netPay })
            continue
          }
          // 最新完整有效申报文件中不存在该人员：若文件无缺证件号行，按 0 元清除旧税额；若存在缺证件号行则保守转未匹配。
          if (tax.missingIdCards.length > 0) {
            result.unmatched.push({ rowIndex: row.rowIndex, name: row.name, reason: '个税表无对应税额记录且存在缺证件号行' })
            continue
          }
          const changed = { ...row, otherDeductions: { ...row.otherDeductions, personalTax: 0 } }
          const totals = computeTemporaryPayrollLedgerRowTotals(changed)
          result.matchedCount++
          const rawOldTax = row.otherDeductions.personalTax
          const oldTax = rawOldTax ?? 0
          if (rawOldTax === null || roundMoney(oldTax) !== 0) {
            result.differences.push({ rowIndex: row.rowIndex, name: row.name, oldTax, newTax: 0, oldNet: row.totals.netPay, newNet: totals.netPay })
          }
        }
      } catch (error) {
        result.blockers.push(error instanceof Error ? error.message : String(error))
      }
    } else if (!sources.length) {
      result.unmatched = ledger.rows.map(row => ({ rowIndex: row.rowIndex, name: row.name, reason: '未检测到个税表，保留原值' }))
    }
    if (sourceStamp(await taxSources()) !== sourceStamp(sources)) throw new Error('核对期间个税文件发生变化，请重新核对')
    for (const [key, review] of reviews) if (review.expires < Date.now()) reviews.delete(key)
    if (reviews.size >= 20) reviews.delete(reviews.keys().next().value!)
    reviews.set(result.reviewId, { result: structuredClone(result), unitKey: unit.unitKey, ledgerHash: ledgerHash(ledger), sourceStamp: sourceStamp(sources), expires: Date.now() + 10 * 60_000 })
    return result
  })
}

/** IPC 的唯一正式生成入口：确认只传行号，税额始终取主进程保存的核对结果。 */
export async function generateTemporaryPayrollAfterTaxReview(input: TemporaryPayrollAccountingRequest) {
  return withExclusiveBusinessOperation('校聘个税确认及报账', async () => {
    const review = reviews.get(input.taxReviewId)
    if (!review || review.expires < Date.now()) throw new Error('个税核对已失效，请重新核对')
    const result = review.result
    if (result.blockers.length) throw new Error(result.blockers.join('\n'))
    if (input.period !== result.period || input.version !== result.version || input.reportPeriod !== result.reportPeriod) throw new Error('报账期间或版本已变化，请重新核对')
    const unit = await readTemporaryPayrollUnitContext()
    const ledger = await getTemporaryPayrollLedger({ period: result.period })
    const validate = async () => {
      if (!unit.enabled || (await readTemporaryPayrollUnitContext()).unitKey !== review.unitKey || ledgerHash(await getTemporaryPayrollLedger({ period: result.period })) !== review.ledgerHash) throw new Error('单位或校聘工资已变化，请重新核对')
      if (sourceStamp(await taxSources()) !== review.sourceStamp) throw new Error('个税来源文件已变化，请重新核对')
    }
    await validate()
    if ((result.blankTaxRows?.length ?? 0) > 0 && input.confirmBlankTaxAsZero !== true) {
      throw new Error('个税表存在空白税额记录，请人工核对并确认按 0 元处理，或返回修改申报文件')
    }
    if ((result.unmatched.length || result.warnings.length) && input.confirmUnmatched !== true) throw new Error('请确认未匹配记录保留原个税后继续')
    if (!Array.isArray(input.selectedTaxRowIndexes) || new Set(input.selectedTaxRowIndexes).size !== input.selectedTaxRowIndexes.length || input.selectedTaxRowIndexes.some(index => !Number.isSafeInteger(index) || !result.differences.some(row => row.rowIndex === index))) throw new Error('个税差异选择无效，请重新核对')
    const selected = result.differences.filter(row => input.selectedTaxRowIndexes.includes(row.rowIndex))
    const ledgerRowByIndex = new Map(ledger.rows.map((row) => [row.rowIndex, row]))
    const confirmedBlankZeroRows = input.confirmBlankTaxAsZero === true
      ? (result.blankTaxRows ?? []).filter((row) =>
          roundMoney(row.oldTax) !== 0 ||
          ledgerRowByIndex.get(row.rowIndex)?.otherDeductions.personalTax === null
        )
      : []
    const taxUpdates = new Map<number, number>([
      ...selected.map((item) => [item.rowIndex, item.newTax] as const),
      ...confirmedBlankZeroRows.map((item) => [item.rowIndex, 0] as const)
    ])
    let version = ledger.importVersion
    if (taxUpdates.size) {
      assertPermission('payroll.edit')
      const sourceFiles = await taxSources()
      if (sourceStamp(sourceFiles) !== review.sourceStamp) throw new Error('个税来源文件已变化，请重新核对')
      const rows = ledger.rows.map(row => {
        const nextTax = taxUpdates.get(row.rowIndex)
        return nextTax !== undefined ? { ...row, otherDeductions: { ...row.otherDeductions, personalTax: nextTax } } : row
      })
      const saved = await persistTemporaryPayrollLedgerVersion({
        period: ledger.period, expectedVersion: version, unit,
        rows: withTemporaryPayrollAmountSources(rows, 'manual', ledger.rows), versionSource: 'manual', hasManualEdits: true,
        remark: [ledger.remark, `个税核对：${result.sourceFileName}；报账月份${result.reportPeriod.replace('-', '')}；确认${taxUpdates.size}行`].filter(Boolean).join('\n'),
        validatePreview: validate,
        validateSourceBeforeCommit: () => {
          // 分类与完整目录已在事务中复核；提交前再检查核对来源字节。
          for (const source of sourceFiles) if (hash(readFileSync(source.filePath)) !== source.hash) throw new Error('个税文件已变化，保存已取消')
        }
      })
      version = saved.importVersion
    }
    reviews.delete(input.taxReviewId)
    try { return await generateTemporaryPayrollAccounting({ ...input, version }) }
    catch (error) { throw new Error(`${taxUpdates.size ? `个税已保存第${version}版；` : ''}报表生成失败：${error instanceof Error ? error.message : String(error)}`) }
  })
}
