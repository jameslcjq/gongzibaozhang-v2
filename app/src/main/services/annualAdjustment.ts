import { developmentCheckedPath } from '../config/developmentIsolation'
import { buildFullActiveReviewRows } from './annualAdjustmentHelpers'
import { dialog } from 'electron'
import { mkdirSync, mkdtempSync, writeFileSync, rmSync, readFileSync, renameSync, unlinkSync, existsSync } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import * as XLSX from 'xlsx'
import { basename, join, resolve, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { readUnitSettings } from './unitSettings'
import { getCachedImportFolder } from './excelImportWatcher'

import { getDataOutputPath, getUniqueDataOutputPath } from '../config/paths'
import { withExclusiveBusinessOperation } from './businessOperationGate'
import type {
  AnnualAdjustmentChooseFilesRequest,
  AnnualAdjustmentFilePick,
  PersonalTaxImportGenerateInput,
  PersonalTaxImportGenerateResult,
  SocialBaseApplyInput,
  SocialBaseApplyResult,
  SocialBaseExportInput,
  SocialBaseReviewRow,
  SocialBasePreview,
  SocialBasePreviewInput
} from '../../shared/types'
import {
  PersonalTaxRow,
  applyIntegratedPlan,
  buildPersonalTaxRows,
  buildSocialBaseIntegratedPlan,
  changedIdsFromPlan,
  num,
  resolveBuiltinTemplatePath,
  resolveSocialBaseManual,
  resolveSocialBaseSource,
  roundMoney,
  roundWholeMoney,
  socialBaseRowsFromSalaryRows,
  timestamp,
  readSocialBaseTargetSnapshot,
  writeHousingDeclarationWorkbook,
  writePersonalTaxWorkbook,
  writeSocialInsuranceBaseWorkbook
} from './annualAdjustmentHelpers'
export async function chooseAnnualAdjustmentFiles(
  request: AnnualAdjustmentChooseFilesRequest
): Promise<AnnualAdjustmentFilePick[] | null> {
  // 默认打开当前导入目录：简表、人员明细导出这类下载文件通常就放在那里。
  let defaultPath: string | undefined
  try {
    defaultPath = getCachedImportFolder() || undefined
  } catch {
    defaultPath = undefined
  }
  const result = await dialog.showOpenDialog({
    title: request.title || '选择 Excel 文件',
    defaultPath,
    properties: request.multi ? ['openFile', 'multiSelections'] : ['openFile'],
    filters: [{ name: 'Excel 文件', extensions: ['xls', 'xlsx'] }]
  })
  if (result.canceled || result.filePaths.length === 0) return null
  return result.filePaths.map((filePath) => ({ filePath, fileName: basename(filePath) }))
}




export async function generatePersonalTaxImportWorkbook(
  input: PersonalTaxImportGenerateInput
): Promise<PersonalTaxImportGenerateResult> {
  if (input.incomeFields.length === 0) throw new Error('请至少选择一个计入本期收入的工资字段')
  const rows = await buildPersonalTaxRows(input.incomeFields)
  if (rows.length === 0) throw new Error('在职工资没有可导出的人员')

  const outputDir = getDataOutputPath()
  mkdirSync(outputDir, { recursive: true })
  const taxUnitStem = ((await readUnitSettings()).unitFullName || '').replace(/[\\/:*?"<>|\s]/g, '')
  const filePath = getUniqueDataOutputPath(
    taxUnitStem ? `${taxUnitStem}个税导入_${timestamp()}.xls` : `个税导入_${timestamp()}.xls`
  )
  await writePersonalTaxWorkbook(
    filePath,
    input.templateWorkbookPath ?? resolveBuiltinTemplatePath('正常工资薪金所得.xls'),
    rows
  )

  const sum = (field: keyof PersonalTaxRow): number =>
    roundMoney(rows.reduce((total, row) => total + num(row[field]), 0))

  return {
    ok: true,
    filePath,
    rowCount: rows.length,
    incomeTotal: sum('income'),
    pensionTotal: sum('pension'),
    medicalTotal: sum('medical'),
    unemploymentTotal: sum('unemployment'),
    housingTotal: sum('housing'),
    annuityTotal: sum('annuity')
  }
}




type Draft = {
  input: SocialBasePreviewInput
  preview: SocialBasePreview
  source: Awaited<ReturnType<typeof resolveSocialBaseSource>>
  plan: Awaited<ReturnType<typeof buildSocialBaseIntegratedPlan>>
  target: Awaited<ReturnType<typeof readSocialBaseTargetSnapshot>>
  sourceFingerprint: string
  fileBytes: Map<string, Buffer>
  changes: Awaited<ReturnType<typeof resolveSocialBaseManual>>
  result?: SocialBaseApplyResult
  outputFingerprint?: string
  invalid: boolean
}
const drafts = new Map<string, Draft>()
const RULE_VERSION = 'annual-existing-04b5d71/session-v1'

function fileFingerprint(paths: Array<string | undefined>, captured?: Map<string, Buffer>): string {
  const hash = createHash('sha256')
  for (const path of paths.filter((value): value is string => Boolean(value))) {
    hash.update(JSON.stringify([path, createHash('sha256').update(captured?.get(path) ?? readFileSync(developmentCheckedPath(path))).digest('hex')]))
  }
  return hash.digest('hex')
}
function sourceFingerprint(input: SocialBasePreviewInput, captured?: Map<string, Buffer>): string {
  return fileFingerprint([input.salaryWorkbookPath, input.housingAccountWorkbookPath,
    input.socialBaseTemplatePath, input.housingTemplatePath], captured)
}
const sourcePathKeys = ['salaryWorkbookPath', 'housingAccountWorkbookPath', 'socialBaseTemplatePath', 'housingTemplatePath'] as const
async function withCapturedFiles<T>(input: SocialBasePreviewInput, captured: Map<string, Buffer>, action: (copy: SocialBasePreviewInput) => Promise<T>): Promise<T> {
  if (!captured.size) return action(input)
  const root = resolve(mkdtempSync(join(tmpdir(), 'annual-adjustment-snapshot-')))
  try {
    const copy = { ...input }
    for (const key of sourcePathKeys) {
      const original = input[key]
      if (!original) continue
      const bytes = captured.get(original)
      if (!bytes) throw new Error('Missing captured source bytes')
      const folder = join(root, key)
      mkdirSync(folder)
      copy[key] = join(folder, basename(original))
      writeFileSync(copy[key], bytes)
    }
    return await action(copy)
  } finally {
    if (dirname(root) !== resolve(tmpdir()) || !basename(root).startsWith('annual-adjustment-snapshot-')) throw new Error('Invalid snapshot cleanup path')
    rmSync(root, { recursive: true, force: true })
  }
}
function resultPaths(result: SocialBaseApplyResult): string[] {
  return [result.reviewPath, result.socialBasePath, result.housingDeclarationPath]
    .filter((value): value is string => Boolean(value))
}
function assertFilesUnchanged(draft: Draft): void {
  try {
    if (sourceFingerprint(draft.input) !== draft.sourceFingerprint) {
      throw new Error('来源文件已变化，请重新预览并生成')
    }
    if (!draft.result || fileFingerprint(resultPaths(draft.result)) !== draft.outputFingerprint) {
      throw new Error('核对文件已变化，请重新预览并生成')
    }
  } catch (error) {
    draft.invalid = true
    throw error
  }
}
function findDraft(input: SocialBaseApplyInput): Draft {
  const draft = drafts.get(input?.previewId)
  if (!draft || draft.invalid || draft.preview.version !== input.version) {
    throw new Error('预览已失效或不属于当前会话，请重新预览并生成核对表')
  }
  return draft
}
async function assertUnchanged(draft: Draft): Promise<void> {
  try {
    const target = await readSocialBaseTargetSnapshot()
    if (target.fingerprint !== draft.target.fingerprint ||
        sourceFingerprint(draft.input) !== draft.sourceFingerprint) {
      throw new Error('来源、单位、工资期、封存状态或工资原值已变化，请重新预览并生成核对表')
    }
  } catch (error) {
    draft.invalid = true
    throw error
  }
}
function applyBlockers(draft: Draft): string[] {
  const blockers: string[] = []
  if (draft.changes.some(change => change.fieldName !== '公积金' && draft.target.formalInsuranceIds.includes(change.idCard))) blockers.push('本期人员已有正式核定结果，年度估算不得覆盖；请通过核定流程核查修订')
  if (draft.input.dataSourceMode !== 'integrated') blockers.push('工资表兼容模式只生成新文件，不写入工资数据库')
  if (!draft.target.period || draft.plan.existingRowCount === 0) blockers.push('当前在职工资或工资期为空，请先完成工资初始化')
  if (draft.target.sealed) blockers.push('当前工资期已封存，禁止写入')
  if (draft.plan.missing.length) blockers.push('存在未匹配人员，请核查后重新预览')
  const requiredFields = ['养老保险缴费', '职业年金缴费', '医疗保险', '失业保险',
    ...(draft.input.includeHousing !== false ? ['公积金'] : [])]
  const missingFields = requiredFields.filter(field => !draft.target.activeFields.includes(field))
  if (missingFields.length) blockers.push('在职工资缺少目标字段：' + missingFields.join('、'))
  if (draft.input.includeHousing !== false) {
    if (!draft.input.housingAccountWorkbookPath) blockers.push('缺少公积金个人信息文件，请补齐或明确选择不做公积金')
    else if (draft.source.salaryRows.some(row => !draft.source.housingByIdCard.get(row.idCard)?.account)) {
      blockers.push('公积金个人账号不完整，请补齐后重新预览')
    }
  }
  return blockers
}

export async function previewSocialInsuranceBase(input: SocialBasePreviewInput): Promise<SocialBasePreview> {
  return withExclusiveBusinessOperation('生成年度调整预览', async () => {
    if (input.dataSourceMode !== 'integrated' && input.dataSourceMode !== 'salary-workbook') throw new Error('无效的数据源模式')
    // Keep applied receipts for the entire process lifetime; never evict a retry token.
    if (drafts.size >= 100) throw new Error('当前会话预览数量已达上限，请保存处理回执并重启后继续')
    const normalized: SocialBasePreviewInput = {
      ...input,
      salaryWorkbookPath: input.dataSourceMode === 'salary-workbook' ? input.salaryWorkbookPath : undefined,
      housingAccountWorkbookPath: input.includeHousing === false ? undefined : input.housingAccountWorkbookPath,
      socialBaseTemplatePath: input.socialBaseTemplatePath ?? resolveBuiltinTemplatePath('参保职工列表模板.xlsx'),
      housingTemplatePath: input.includeHousing === false ? undefined : input.housingTemplatePath ?? resolveBuiltinTemplatePath('grjcjsList.xls')
    }
    const before = await readSocialBaseTargetSnapshot()
    const fileBytes = new Map<string, Buffer>()
    for (const key of sourcePathKeys) {
      const path = normalized[key]
      if (path && !fileBytes.has(path)) fileBytes.set(path, readFileSync(developmentCheckedPath(path)))
    }
    const sourceHash = sourceFingerprint(normalized, fileBytes)
    const source = await withCapturedFiles(normalized, fileBytes, resolveSocialBaseSource)
    // Scope selection affects write targets, not the existing annual calculation.
    if (normalized.includeHousing === false) {
      source.people = source.people.map(person => {
        const values = { ...person.values }
        delete values['公积金']
        return { ...person, values }
      })
    }
    const baseRows = socialBaseRowsFromSalaryRows(source.salaryRows)
    if (!baseRows.length) throw new Error('没有可导出的人员（数据源中缺少可计算社保基数的工资字段）')
    const plan = await buildSocialBaseIntegratedPlan(source.people)
    const target = await readSocialBaseTargetSnapshot()
    if (before.fingerprint !== target.fingerprint || sourceHash !== sourceFingerprint(normalized)) throw new Error('预览期间数据发生变化，请重试')
    const { changed } = changedIdsFromPlan(plan)
    const preview: SocialBasePreview = {
      previewId: randomUUID(), version: 1, executionPeriod: target.period,
      dataSourceMode: normalized.dataSourceMode, unitName: source.unitName,
      personCount: baseRows.length, changedPeopleCount: changed.size,
      baseTotal: roundMoney(baseRows.reduce((total, row) => total + row.base, 0)),
      housingAmountTotal: roundMoney(source.salaryRows.reduce((total, row) => total + roundWholeMoney(row.housing), 0)),
      autoChanges: plan.autoChanges.map(({ updates: _updates, ...rest }) => rest),
      manualChanges: plan.manual.map(({ batchRows: _batchRows, ...rest }) => rest),
      missing: plan.missing,
      canWriteSalaryWorkbook: false,
      housingAccountAvailable: Boolean(normalized.housingAccountWorkbookPath),
      warnings: [...source.warnings, '按年度参数计算；不是社保正式核定金额。当前仅保存本次会话预览，重启后需重新核对。']
    }
    const draft: Draft = { input: normalized, preview, source, plan, target,
      sourceFingerprint: sourceHash, fileBytes, changes: [], invalid: false }
    drafts.set(preview.previewId, draft)
    return structuredClone(preview)
  })
}

function buildReviewRows(draft: Draft): SocialBaseReviewRow[] {
  return buildFullActiveReviewRows(draft.target, draft.changes)
}

function writeReview(path: string, draft: Draft, rows: SocialBaseReviewRow[], blockers: string[]): void {
  const workbook = XLSX.utils.book_new()
  const period = draft.target.period
  const info = [
    ['调整编号', draft.preview.previewId], ['预览版本', draft.preview.version],
    ['单位', draft.source.unitName], ['执行工资期', period ? `${period.year}-${String(period.month).padStart(2, '0')}` : '未确定'],
    ['数据源', draft.input.dataSourceMode], ['规则版本', RULE_VERSION],
    ['金额来源', '按年度参数计算，非社保正式核定金额'],
    ['包含公积金写入', draft.input.includeHousing !== false ? '是' : '否'],
    ['生成时间', new Date().toISOString()], ['状态', '尚未写入工资数据库'],
    ['写入限制', blockers.join('；') || (rows.length ? '核对后单独确认' : '无需写入')],
    ['说明', '本表不是补发指令；修改文件不会修改系统中的预览。重启后会话预览失效。']
  ]
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(info), '核对说明')
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
    ['姓名', '身份证号', '工资字段', '工资批次', '原金额', '新金额', '差额', '原因'],
    ...rows.map(row => [row.name, row.idCard, row.fieldName, row.batchCode, row.oldValue, row.newValue, row.difference, row.reason])
  ]), '逐项批次核对')
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
    ['姓名', '身份证号', '新基数', '公积金', '养老', '年金', '医疗', '失业'],
    ...draft.source.salaryRows.map(row => [row.name, row.idCard, row.socialBase, row.housing, row.pension, row.annuity, row.medical, row.unemployment])
  ]), '年度计算')
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
    ['姓名', '身份证号', '字段', '原因'],
    ...draft.plan.missing.map(row => [row.name, row.idCard, row.fieldName, row.reason]),
    ...blockers.map(reason => ['', '', '', reason])
  ]), '待核查')
  XLSX.writeFile(workbook, path, { bookType: 'xlsx' })
}
async function stageWorkbook(path: string, writer: (temp: string) => Promise<void> | void): Promise<void> {
  const extension = path.slice(path.lastIndexOf('.'))
  const temp = path.slice(0, -extension.length) + '.' + randomUUID() + '.tmp' + extension
  try {
    await writer(temp)
    const workbook = XLSX.read(readFileSync(developmentCheckedPath(temp)), { type: 'buffer' })
    if (!workbook.SheetNames.length) throw new Error('生成文件校验失败')
    if (existsSync(path)) throw new Error('输出文件已存在，请重新生成')
    renameSync(temp, path)
  } finally {
    if (existsSync(temp)) unlinkSync(temp)
  }
}

export async function exportSocialInsuranceBase(input: SocialBaseExportInput): Promise<SocialBaseApplyResult> {
  return withExclusiveBusinessOperation('导出年度核对文件', async () => {
    const draft = findDraft(input)
    if (draft.result?.status === 'applied') throw new Error('本预览已写入，请查看原处理回执')
    await assertUnchanged(draft)
    // An attempted re-export revokes the previous gate even if a later file fails.
    draft.result = undefined
    draft.outputFingerprint = undefined
    draft.changes = [...draft.plan.autoChanges, ...resolveSocialBaseManual(draft.plan.manual, input.batchSelections)]
    draft.preview.version += 1
    const rows = buildReviewRows(draft)
    const blockers = applyBlockers(draft)
    const outputDir = getDataOutputPath()
    mkdirSync(outputDir, { recursive: true })
    const stamp = timestamp() + '_' + draft.preview.previewId.slice(0, 8) + '_v' + draft.preview.version
    const unitStem = (draft.source.unitName || '').replace(/[\\/:*?"<>|\s]/g, '')
    const socialBasePath = getUniqueDataOutputPath(unitStem + '社保基数调整_' + stamp + '.xlsx')
    await withCapturedFiles(draft.input, draft.fileBytes, captured => stageWorkbook(socialBasePath, path => writeSocialInsuranceBaseWorkbook(path, captured.socialBaseTemplatePath,
      socialBaseRowsFromSalaryRows(draft.source.salaryRows))))
    let housingDeclarationPath: string | undefined
    if (draft.input.includeHousing !== false && draft.input.housingAccountWorkbookPath &&
        draft.source.salaryRows.every(row => draft.source.housingByIdCard.get(row.idCard)?.account)) {
      housingDeclarationPath = getUniqueDataOutputPath(unitStem + '公积金申报_' + stamp + '.xls')
      await withCapturedFiles(draft.input, draft.fileBytes, captured => stageWorkbook(housingDeclarationPath!, async path => {
        await writeHousingDeclarationWorkbook({
          outputPath: path, outputDir, stamp, unitName: draft.source.unitName,
          templateWorkbookPath: captured.housingTemplatePath,
          salaryRows: draft.source.salaryRows, housingByIdCard: draft.source.housingByIdCard
        })
      }))
    }
    const reviewPath = getUniqueDataOutputPath(unitStem + '年度调整核对_' + stamp + '.xlsx')
    await stageWorkbook(reviewPath, path => writeReview(path, draft, rows, blockers))
    await assertUnchanged(draft)
    const result: SocialBaseApplyResult = {
      previewId: draft.preview.previewId, version: draft.preview.version,
      ok: true, message: '核对文件已生成，尚未写入工资数据库',
      reviewPath, reviewRows: rows, socialBasePath, housingDeclarationPath,
      changedPeopleCount: draft.preview.changedPeopleCount, baseTotal: draft.preview.baseTotal,
      housingAmountTotal: draft.preview.housingAmountTotal,
      integratedApplied: 0, warnings: [...draft.preview.warnings],
      blockers, canApply: blockers.length === 0 && rows.some(row => row.difference !== 0),
      status: rows.some(row => row.difference !== 0) ? 'exported' : 'no-changes'
    }
    draft.outputFingerprint = fileFingerprint(resultPaths(result))
    draft.result = result
    return structuredClone(result)
  })
}

export async function applySocialInsuranceBase(input: SocialBaseApplyInput): Promise<SocialBaseApplyResult> {
  return withExclusiveBusinessOperation('写入年度调整', async () => {
    const draft = findDraft(input)
    // A lost IPC response may be retried in this session without applying again.
    if (draft.result?.status === 'applied') return structuredClone(draft.result)
    if (!draft.result || !draft.outputFingerprint) throw new Error('请先成功生成核对表及申报文件')
    if (!draft.result.canApply) throw new Error(draft.result.blockers.join('；') || '无需写入')
    await assertUnchanged(draft)
    assertFilesUnchanged(draft)
    await applyIntegratedPlan({
      changes: draft.changes, manual: [], missing: [], existingRowCount: draft.plan.existingRowCount
    }, async () => {
      await assertUnchanged(draft)
      assertFilesUnchanged(draft)
    }, () => assertFilesUnchanged(draft))
    draft.result = { ...draft.result, status: 'applied', canApply: false,
      integratedApplied: draft.changes.length, message: '工资数据库已更新；未安排历史补扣' }
    return structuredClone(draft.result)
  })
}
