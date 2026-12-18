import { readSavedPayrollTaxScope } from './temporaryStaffOutputScope'
import { getDatabase, run } from '../../db/connection'
import { ensureTemporaryPayrollSchema } from '../../db/temporaryPayrollSchema'
import { loadActiveSideTotals, type ActiveSideTotals } from './activeSideTotals'
import { parseDeclarationWorkbook, type DeclarationParseRow } from './declarationWorkbook'
import { readTemporaryPayrollTotals } from './temporaryPayrollStore'
import {
  assertTemporaryPayrollPeriodWritable,
  readTemporaryPayrollStoredPeriod,
  readTemporaryPayrollUnitContext,
  resolveSchoolHireSalaryPeriod
} from './temporaryPayrollLedgerService'
import { withExclusiveBusinessOperation } from '../businessOperationGate'
import { readUnitSettings } from '../unitSettings'
import {
  isReconcilePassed,
  partitionDeclarationRows,
  reconcileInsurance,
  summarizeDeclaration,
  type ClassifiedDeclarationRow,
  type DeclarationSummary,
  type InsuranceSideReconcile,
  type LargeMedicalDerivation,
  type TemporaryPayrollReconcileReport
} from '../../../shared/insuranceDeclaration'

export type { TemporaryPayrollReconcileReport }

/**
 * 月度核对：把在职、临时、申报三方摆在一起，全部通过才允许往下走。
 *
 * 顺序是定死的——**缺行先于人数，人数先于金额**。9 月那 3,651.15 的差额，如果先跑人数，
 * 第一眼就是「申报 246 人、本地 245 人，少一个」，根本不用去猜金额怎么拆。
 * 而「该有的行到底到齐没有」要排在人数之前：人数和金额都是拿已有的行算的，行本身缺了，
 * 这两道关卡算出来的一切都是在错的基数上比。
 * 金额差异仍然照常展示供排查，但前两道不过就不放行。
 *
 * 当前用于临时台账的独立核对展示；不改变正常月度工资生成/月结的既有门禁。
 */

export async function runTemporaryPayrollReconcile(
  period: string,
  declarationFilePath: string
): Promise<TemporaryPayrollReconcileReport> {
  return withExclusiveBusinessOperation('核对临时工资台账', () => runTemporaryPayrollReconcileUnlocked(period, declarationFilePath))
}

async function runTemporaryPayrollReconcileUnlocked(
  period: string,
  declarationFilePath: string
): Promise<TemporaryPayrollReconcileReport> {
  await ensureTemporaryPayrollSchema(await getDatabase())
  const originalUnit = await readTemporaryPayrollUnitContext()
  if (!originalUnit.enabled) throw new Error('临时人员工资功能已停用，不能重新核对')

  const declaration = await parseDeclarationWorkbook(declarationFilePath)
  // 已明确属于其他月份的行不进入本期核对；缺期间或横跨本期的行仍须拦截。
  const relevantRows = declaration.rows.filter(row => !row.periodStart || !row.periodEnd || row.periodStart > row.periodEnd ||
    !(row.periodEnd < period || row.periodStart > period))
  const partition = partitionDeclarationRows(relevantRows, period)
  const summary = summarizeDeclaration(partition.current)

  const salaryPeriod = resolveSchoolHireSalaryPeriod(period, originalUnit.schoolHireSalaryPeriodMode)
  const active = await loadActiveSideTotals(period)
  const temporary = await readTemporaryPayrollTotals(salaryPeriod)
  const taxSource = await readSavedPayrollTaxScope(period)
  const schoolTax = taxSource?.personnelScope?.school.reduce((sum, row) => sum + row.taxAmount, 0)
  const taxDifference = taxSource && active.personalTax !== null
    ? Math.round((active.personalTax + (schoolTax ?? 0) - taxSource.totalTax) * 100) / 100 : undefined

  // 缺少整侧来源时才提供标准×人数的观察值。明确填写的 0 保留为 0；
  // 一部分人已填、一部分未填时不能覆盖已填金额或对整月再次推算。
  const unit = await readUnitSettings()
  const derivePersonal = !temporary.largeMedicalPersonalComplete && !temporary.largeMedicalPersonalHasValues
  const deriveEmployer = !temporary.largeMedicalEmployerComplete && !temporary.largeMedicalEmployerHasValues
  const largeMedical = deriveLargeMedical({
    rate: Number(unit.largeMedicalMonthlyRate ?? 0),
    declaration: summary,
    reportedPersonal: temporary.personal['medical-large'] ?? 0,
    reportedEmployer: temporary.employer['medical-large'] ?? 0,
    derivePersonal,
    deriveEmployer,
    // 大额与基本医疗共用「医疗」参保开关，人数以基本医疗为准。
    headcount: temporary.headcount['medical-large'] || temporary.headcount['medical-basic'] || 0
  })
  const temporaryPersonal = { ...temporary.personal }
  const temporaryEmployer = { ...temporary.employer }
  const temporaryHeadcount = { ...temporary.headcount }
  if (largeMedical.source === 'derived') {
    if (derivePersonal) temporaryPersonal['medical-large'] = largeMedical.derivedAmount
    if (deriveEmployer) temporaryEmployer['medical-large'] = largeMedical.derivedAmount
    temporaryHeadcount['medical-large'] = largeMedical.headcount
  }

  const insurance = reconcileInsurance({
    declaration: summary,
    temporaryPersonal,
    temporaryEmployer,
    temporaryHeadcount,
    activePersonal: active.personal,
    // 在职「医疗保险」是合并字段，按合并口径核对；不按人数 × 单价拆。
    activeMedicalPersonalMerged: active.medicalPersonalMerged,
    activeHeadcount: buildActiveHeadcount(active)
  })

  const blockers: string[] = []

  // ① 申报文件缺行：必须排在人数和金额之前。
  //
  // 后面每一道关卡都是拿已有的行去算的，谁都不会问「该有的行到齐没有」。金额零初始化后
  // 累加，缺行与申报 0 元同形；单位侧在职金额又是「申报 − 临时」分摊的。
  //
  // 后果分两种，都要这一关来兜：
  //   - 临时侧那一项有金额 → 分摊为负会响，但它说的是「临时侧金额大于申报，先查临时工资表」，
  //     把人指向了完全无辜的文件；
  //   - 临时侧那一项也是 0 → 0 − 0 = 0 永远自洽，金额和人数两关全都不响。工伤、生育只有
  //     单位侧，临时人员没参这两项的月份，整组漏掉就是彻底静默。
  const missingSides = insurance.items.flatMap((entry) =>
    [entry.personal, entry.employer]
      .filter((side): side is InsuranceSideReconcile => Boolean(side?.declaredMissing))
      .map((side) => `${entry.label}（${side.side === 'personal' ? '个人' : '单位'}）`)
  )
  if (missingSides.length) {
    blockers.push(
      `申报文件的当期正常应缴里缺少：${missingSides.join('、')}。` +
        `本月有人参保的险种都应当有对应的行，常见原因是漏了人社局、医保局、机关事业养老处中某一家的数据，` +
        `请确认申报文件是否下全`
    )
  }

  // ② 人数。
  for (const entry of insurance.items) {
    if (entry.headcountConflict?.length) {
      blockers.push(
        `「${entry.label}」申报各行人数不一致（${entry.headcountConflict.join('、')}），先核实申报文件`
      )
    } else if (entry.headcountMatched === false) {
      blockers.push(
        `「${entry.label}」人数对不上：申报 ${entry.declaredHeadcount} 人，` +
          `在职 ${entry.activeHeadcount ?? 0} 人 + 临时 ${entry.temporaryHeadcount} 人`
      )
    }
  }

  // ③ 认不出来的申报行：不得静默忽略。
  const unclassified = partition.unclassified.map((item) => ({
    rowIndex: item.row.rowIndex,
    itemName: item.row.itemName,
    reason: item.failure.reason
  }))
  if (unclassified.length) {
    blockers.push(`申报文件有 ${unclassified.length} 行认不出险种或缴费方，必须先确认归属`)
  }

  // ④ 本期金额必须可分离，文件还含其他明确月份本身不构成差异。
  const uncertainPeriods = relevantRows.filter(row => row.periodStart !== period || row.periodEnd !== period)
  if (!relevantRows.length) blockers.push(`申报文件未找到${period}的申报行，请补充本期依据`)
  if (uncertainPeriods.length) {
    blockers.push(`社保申报第${uncertainPeriods.map(row => row.rowIndex).join('、')}行期间不明确或跨期，无法分离${period}金额，请核实本期依据`)
  }

  // ⑤ 金额：可核对项的差额，以及分摊为负。
  for (const entry of insurance.items) {
    for (const side of [entry.personal, entry.employer]) {
      if (!side) continue
      const sideName = side.side === 'personal' ? '个人' : '单位'
      if (side.negative) {
        blockers.push(
          `「${entry.label}」${sideName}分摊为负 ${side.active}：临时侧金额大于申报，先查临时工资表`
        )
      } else if (side.matched === false) {
        blockers.push(
          `「${entry.label}」${sideName}差额 ${side.difference}：申报 ${side.declared}，` +
            `在职 ${side.active} + 临时 ${side.temporary}`
        )
      }
    }
  }
  for (const group of insurance.groups) {
    if (!group.matched) {
      blockers.push(
        `「${group.label}」差额 ${group.difference}：申报 ${group.declared}，` +
          `在职 ${group.active} + 临时 ${group.temporary}`
      )
    }
  }

  // ⑥ 大额医疗标准：用申报文件反算一遍，标准变了必须先改设置，不能按旧标准静默算错。
  if (largeMedical.source === 'derived') {
    if (!largeMedical.rate) {
      blockers.push('临时人员工资表没有大额医疗列，而单位设置里的「大额医疗互助每人每月标准」是 0，无法推算')
    } else if (largeMedical.rateMatchesDeclaration === false) {
      blockers.push(
        `大额医疗标准对不上：设置里是每人每月 ${largeMedical.rate} 元，` +
          `而申报文件反算出 ${largeMedical.declaredUnitPrice} 元，请先核实并改设置`
      )
    }
  }

  if (!temporary.largeMedicalPersonalComplete && temporary.largeMedicalPersonalHasValues) {
    blockers.push('大额医疗个人金额仅部分人员有来源，当前展示已填小计；请补齐缺失人员金额后重新核对')
  }
  if (!temporary.largeMedicalEmployerComplete && temporary.largeMedicalEmployerHasValues) {
    blockers.push('大额医疗单位金额仅部分人员有来源，当前展示已填小计；请补齐缺失人员金额后重新核对')
  }

  // ⑦ 临时人员本月没有数据：缺依据不能显示核对通过。
  if (!temporary.found) {
    blockers.push(`${salaryPeriod} 还没有导入临时人员工资表；没有这份依据就拆不出在职金额`)
  }

  if (taxDifference !== undefined && taxDifference !== 0) blockers.push(`个税合计与申报不一致：差额${taxDifference.toFixed(2)}元，请核对在职和校聘扣税`)
  const passed = blockers.length === 0 && isReconcilePassed(insurance)
  const taxNote = [
    active.personalTaxNote,
    taxSource ? (taxDifference !== undefined && taxDifference !== 0 ? '在职、校聘个税与申报金额不一致，请核对差异' : '') : '缺少本期已登记个税依据，请先预处理后重新核对；不使用本期保险台账的零税额代替工资扣税'
  ].filter(Boolean).join('；')
  const report: TemporaryPayrollReconcileReport = {
    period,
    salaryPeriod,
    importVersion: temporary.importVersion,
    ledgerAmounts: {
      largeMedicalPersonal: temporary.personal['medical-large'] ?? 0,
      largeMedicalEmployer: temporary.employer['medical-large'] ?? 0,
      largeMedicalPersonalComplete: temporary.largeMedicalPersonalComplete,
      largeMedicalEmployerComplete: temporary.largeMedicalEmployerComplete,
      note: `本次核对对应临时工资第 ${temporary.importVersion} 版。` +
        (largeMedical.source === 'derived'
          ? `${[derivePersonal ? '个人' : '', deriveEmployer ? '单位' : ''].filter(Boolean).join('、')}大额医疗缺少完整填报依据，核对中按标准×人数推算 ${largeMedical.derivedAmount} 元；推算未写入台账、未扣减实发工资。`
          : '大额医疗使用台账已填金额；明确填写的 0 保持为 0，未对个人实发追加扣款。')
    },
    passed,
    blockers,
    activeSource: active.source,
    activeHeadcount: active.headcount,
    temporaryPeopleCount: temporary.peopleCount,
    insurance,
    adjustments: partition.adjustments,
    unclassified,
    declarationPeriods: declaration.periods,
    housing: {
      activePersonal: active.housingPersonal,
      temporaryPersonal: temporary.personal.housing ?? 0,
      temporaryEmployer: temporary.employer.housing ?? 0,
      note: '社保申报文件不含公积金，需另取在职、临时各自的公积金汇缴依据分别核对'
    },
    tax: {
      activePersonalTax: taxSource ? active.personalTax : null,
      temporaryPersonalTax: schoolTax ?? 0,
      temporaryPersonalTaxComplete: schoolTax !== undefined,
      ...(taxNote ? { note: taxNote } : {})
    },
    largeMedical
  }

  if (temporary.found) {
    const database = await getDatabase()
    await run(database, 'BEGIN IMMEDIATE')
    try {
      await assertTemporaryPayrollPeriodWritable(salaryPeriod)
      const currentUnit = await readTemporaryPayrollUnitContext()
      if (currentUnit.unitKey !== originalUnit.unitKey || currentUnit.unitKey !== temporary.unitKey) {
        throw new Error('核对期间单位已变化，请重新核对')
      }
      if (!currentUnit.enabled) throw new Error('临时人员工资功能已停用，不能保存核对结果')
      const current = await readTemporaryPayrollStoredPeriod(currentUnit.unitKey, salaryPeriod)
      if (!current || current.id !== temporary.periodId || current.import_version !== temporary.importVersion) {
        throw new Error('临时工资版本已变化，本次核对结果不能标记为当前；请重新核对')
      }
      if (current.status === 'archived') throw new Error('该月临时工资已归档，不能更新核对结果')
      await saveReconcileSnapshot(temporary.periodId, report)
      await run(database, `UPDATE temporary_payroll_periods SET status=?,updated_at=CURRENT_TIMESTAMP
        WHERE id=? AND unit_key=? AND import_version=? AND is_current=1`,
      [passed ? 'passed' : 'reconciling', temporary.periodId, currentUnit.unitKey, temporary.importVersion])
      await run(database, 'COMMIT')
    } catch (error) {
      await run(database, 'ROLLBACK')
      throw error
    }
  }
  return report
}

/**
 * 生成前的同一道关卡。
 *
 * 供明确需要核对门槛的调用方使用；正常月度工资目前没有接入这项独立核对。
 */
export async function assertTemporaryPayrollReconciled(
  period: string,
  declarationFilePath: string
): Promise<TemporaryPayrollReconcileReport> {
  const report = await runTemporaryPayrollReconcile(period, declarationFilePath)
  if (!report.passed) {
    throw new Error(`${period} 核对未通过，不能生成：${report.blockers.join('；')}`)
  }
  return report
}

/**
 * 大额医疗互助的临时侧金额。
 *
 * 这一项按人头收，个人与单位各一份、金额相同。临时人员工资表精简后不再逐人填，
 * 所以按「单位设置里的标准 × 参保人数」推算。**标准不写死在代码里**：它是该期该地的
 * 计费标准，会变；每次核对都拿申报文件反算一遍（申报大额金额 ÷ 缴费人数），
 * 对不上就拦住，让人先去改设置，而不是按旧标准算出一个看起来对的数。
 *
 * 表里确实填了金额时以填报值为准，不覆盖。
 */
function deriveLargeMedical(input: {
  rate: number
  declaration: DeclarationSummary
  reportedPersonal: number
  reportedEmployer: number
  derivePersonal: boolean
  deriveEmployer: boolean
  headcount: number
}): LargeMedicalDerivation {
  const declared = input.declaration['medical-large']
  const declaredUnitPrice =
    declared && declared.headcount > 0
      ? Math.round((declared.personal / declared.headcount) * 100) / 100
      : undefined

  if (!input.derivePersonal && !input.deriveEmployer) {
    return {
      rate: input.rate,
      source: 'reported',
      headcount: input.headcount,
      derivedAmount: 0,
      declaredUnitPrice,
      rateMatchesDeclaration:
        declaredUnitPrice === undefined ? undefined : Math.abs(declaredUnitPrice - input.rate) < 0.005
    }
  }

  return {
    rate: input.rate,
    source: 'derived',
    headcount: input.headcount,
    derivedAmount: Math.round(input.rate * input.headcount * 100) / 100,
    declaredUnitPrice,
    rateMatchesDeclaration:
      declaredUnitPrice === undefined ? undefined : Math.abs(declaredUnitPrice - input.rate) < 0.005
  }
}

function buildActiveHeadcount(active: ActiveSideTotals): Record<string, number> {
  // 在职侧目前只有「在职总人数」这一个人数口径：三张表没有逐险种参保标记。
  // 逐险种拆细要等在职侧也有参保字段，不能凭金额是否为零去猜。
  return {
    'pension-institution': active.headcount,
    annuity: active.headcount,
    'medical-basic': active.headcount,
    'medical-large': active.headcount,
    unemployment: active.headcount,
    injury: active.headcount,
    maternity: active.headcount,
    housing: active.headcount
  }
}

async function saveReconcileSnapshot(periodId: number, report: TemporaryPayrollReconcileReport): Promise<void> {
  const database = await getDatabase()
  await run(
    database,
    `INSERT INTO temporary_payroll_reconciliations (period_id, passed, blocked_reason, result_json)
     VALUES (?, ?, ?, ?)`,
    [periodId, report.passed ? 1 : 0, report.blockers.join('；'), JSON.stringify(report)]
  )
}

export async function saveDeclarationRows(periodId: number, rows: readonly DeclarationParseRow[], period: string): Promise<void> {
  const database = await getDatabase()
  const partition = partitionDeclarationRows(rows, period)
  const classifiedBy = new Map<number, ClassifiedDeclarationRow & { partition: string }>()
  for (const row of partition.current) classifiedBy.set(row.rowIndex, { ...row, partition: 'current' })
  for (const row of partition.adjustments) classifiedBy.set(row.rowIndex, { ...row, partition: 'adjustment' })
  const failureBy = new Map(partition.unclassified.map((item) => [item.row.rowIndex, item.failure.reason]))

  await run(database, 'DELETE FROM temporary_payroll_declaration_rows WHERE period_id = ?', [periodId])
  for (const row of rows) {
    const classified = classifiedBy.get(row.rowIndex)
    await run(
      database,
      `INSERT INTO temporary_payroll_declaration_rows
         (period_id, row_index, source_sheet, unit_code, period_start, period_end, headcount, charge_type,
          project_name, item_name, contribution_wage, contribution_base, rate, payable_amount,
          reduction_amount, supplement_amount, offset_amount, actual_amount,
          classified_item, classified_side, classify_failure, partition)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        periodId,
        row.rowIndex,
        row.sourceSheet,
        row.unitCode,
        row.periodStart,
        row.periodEnd,
        row.headcount,
        row.chargeType,
        row.projectName,
        row.itemName,
        row.contributionWage,
        row.contributionBase,
        row.rate,
        row.payableAmount,
        row.reductionAmount,
        row.supplementAmount,
        row.offsetAmount,
        row.actualAmount,
        classified?.item ?? '',
        classified?.side ?? '',
        failureBy.get(row.rowIndex) ?? '',
        classified?.partition ?? 'unclassified'
      ]
    )
  }
}
