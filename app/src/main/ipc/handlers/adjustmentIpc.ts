import { previewInsuranceAssessment, exportInsuranceAssessment, applyInsuranceAssessment, listInsuranceFinalResults, changeInsuranceFinalResult } from '../../services/insuranceAssessment'
import type { AssessmentInput, AssessmentToken, InsuranceResultAction } from '../../../shared/insuranceAssessment'
import type {
  AnnualAdjustmentChooseFilesRequest,
  AnnualAdjustmentFilePick,
  PayrollAnnualReportBasePeriodOption,
  PayrollAnnualReportDetail,
  PayrollAnnualReportExportInput,
  PayrollAnnualReportExportResult,
  PayrollAnnualReportGenerateInput,
  PayrollAnnualReportGenerateResult,
  PayrollAnnualReportSaveRowsInput,
  PayrollAnnualReportYearSummary,
  PerformancePayrollGenerateResult,
  PerformancePayrollHistoryGenerateInput,
  PersonalTaxImportGenerateInput,
  PersonalTaxImportGenerateResult,
  SocialBaseApplyInput,
  SocialBaseApplyResult,
  SocialBasePreview,
  SocialBasePreviewInput
} from '../../../shared/types'
import type { IpcMain } from 'electron'
import type {
  SalaryBriefApplyInput,
  SalaryBriefApplyResult,
  SalaryBriefBackpayApplyInput,
  SalaryBriefBackpayApplyResult,
  SalaryBriefBackpayPreview,
  SalaryBriefBackpayPreviewInput,
  SalaryBriefExportChangeDetailInput,
  SalaryBriefExportFiscalBackpayInput,
  SalaryBriefExportResult,
  SalaryBriefParseRostersInput,
  SalaryBriefParseRostersResult,
  SalaryBriefPreview,
  SalaryBriefPreviewInput,
  SalaryBriefRevertResult,
  SavedSalaryBriefSummary
} from '../../../shared/types'
import {
  applySalaryBrief,
  applySalaryBriefWithBackpay,
  parseSalaryRosters,
  previewSalaryBrief,
  previewSalaryBriefWithBackpay,
  recalculateSalaryBriefWithOverrides,
  revertLastSalaryBrief
} from '../../services/salaryBrief/salaryBriefAdjustment'
import {
  exportAdjustedIntegratedSalaryWorkbook,
  exportAnnualPromotionStatsWorkbook,
  exportFiscalBackpayWorkbook,
  exportSalaryAdjustmentChangeDetail
} from '../../services/salaryBrief/salaryAdjustmentExport'
import {
  deleteSavedSalaryBrief,
  listSavedSalaryBriefs,
  saveSalaryBriefFile,
  setCurrentSavedSalaryBrief
} from '../../services/salaryBrief/salaryBriefStore'
import type { TownshipCheckApplyResult, TownshipCheckPreview, TownshipCheckRevertResult } from '../../../shared/types'
import { applyTownshipCheck, previewTownshipCheck, revertLastTownshipCheck } from '../../services/township-allowance/townshipAllowanceCheck'
import type { RetireeHousingApplyResult, RetireeHousingPreview, RetireeHousingRevertResult } from '../../../shared/types'
import { applyRetireeHousing, previewRetireeHousing, revertLastRetireeHousing } from '../../services/housing-subsidy/newHousingSubsidy'
import { applySocialInsuranceBase, exportSocialInsuranceBase, chooseAnnualAdjustmentFiles, generatePersonalTaxImportWorkbook, previewSocialInsuranceBase } from '../../services/annualAdjustment'
import type { SocialBaseExportInput } from '../../../shared/types'
import { generatePerformancePayrollFromHistory } from '../../services/performancePayroll'
import {
  exportPayrollAnnualReport,
  generatePayrollAnnualReport,
  getPayrollAnnualReport,
  listPayrollAnnualReportBasePeriods,
  listPayrollAnnualReportYears,
  savePayrollAnnualReportRows
} from '../../services/payrollAnnualReportService'
// 年度调整/社保基数/个税导入/绩效工资（从 appApi.ts 抽出）
export function registerAdjustmentIpc(ipcMain: Pick<IpcMain, 'handle'>): void {
  ipcMain.handle('insurance-assessment:preview', (_event, input: AssessmentInput) => previewInsuranceAssessment(input))
  ipcMain.handle('insurance-assessment:export', (_event, input: AssessmentToken) => exportInsuranceAssessment(input))
  ipcMain.handle('insurance-assessment:apply', (_event, input: AssessmentToken) => applyInsuranceAssessment(input))
  ipcMain.handle('insurance-assessment:results', () => listInsuranceFinalResults())
  ipcMain.handle('insurance-assessment:result-action', (_event, input: InsuranceResultAction) => changeInsuranceFinalResult(input))
  // 调资简表比对：预览 → 勾选写入（本地数据模式）或导出差异清单（工资表模式）→ 可撤销最近一次写入
  ipcMain.handle('salary-brief:preview', (_event, input: SalaryBriefPreviewInput): Promise<SalaryBriefPreview> =>
    previewSalaryBrief(assertBriefInput(input))
  )
  ipcMain.handle('salary-brief:apply', (_event, input: SalaryBriefApplyInput): Promise<SalaryBriefApplyResult> =>
    applySalaryBrief({ ...assertBriefInput(input), selectedKeys: Array.isArray(input?.selectedKeys) ? input.selectedKeys.map(String) : [] })
  )
  ipcMain.handle('salary-brief:revert-last', (): Promise<SalaryBriefRevertResult> => revertLastSalaryBrief())
  // 本地《工资相关数据简表》历史归档（不纳入双机同步）
  ipcMain.handle('salary-brief:store-list', (): SavedSalaryBriefSummary[] => listSavedSalaryBriefs())
  ipcMain.handle(
    'salary-brief:store-save',
    (_event, filePath: string): Promise<SavedSalaryBriefSummary> => saveSalaryBriefFile(String(filePath ?? ''))
  )
  ipcMain.handle(
    'salary-brief:store-set-current',
    (_event, id: string): SavedSalaryBriefSummary[] => setCurrentSavedSalaryBrief(String(id ?? ''))
  )
  ipcMain.handle(
    'salary-brief:store-delete',
    (_event, id: string): SavedSalaryBriefSummary[] => deleteSavedSalaryBrief(String(id ?? ''))
  )
  // 年度调资补发测算与落账（阶段三）
  ipcMain.handle(
    'salary-brief:parse-rosters',
    (_event, input: SalaryBriefParseRostersInput): Promise<SalaryBriefParseRostersResult> =>
      parseSalaryRosters(assertRostersInput(input))
  )
  ipcMain.handle(
    'salary-brief:preview-with-backpay',
    (_event, input: SalaryBriefBackpayPreviewInput): Promise<SalaryBriefBackpayPreview> =>
      previewSalaryBriefWithBackpay(assertBackpayPreviewInput(input))
  )
  ipcMain.handle(
    'salary-brief:recalc-with-overrides',
    (_event, input: SalaryBriefBackpayPreviewInput): Promise<SalaryBriefBackpayPreview> =>
      recalculateSalaryBriefWithOverrides(assertBackpayPreviewInput(input))
  )
  ipcMain.handle(
    'salary-brief:apply-with-backpay',
    (_event, input: SalaryBriefBackpayApplyInput): Promise<SalaryBriefBackpayApplyResult> =>
      applySalaryBriefWithBackpay({
        ...assertBackpayPreviewInput(input),
        snapshotHash: String(input?.snapshotHash ?? '').trim(),
        applyStandards: Boolean(input?.applyStandards),
        applyBasicBackpay: Boolean(input?.applyBasicBackpay),
        basicBackpayMode: input?.basicBackpayMode === 'accumulate' ? 'accumulate' : 'overwrite',
        selectedPersonKeys: Array.isArray(input?.selectedPersonKeys) ? input.selectedPersonKeys.map(String) : []
      })
  )
  ipcMain.handle(
    'salary-brief:export-change-detail',
    (_event, input: SalaryBriefExportChangeDetailInput): Promise<SalaryBriefExportResult> =>
      exportSalaryAdjustmentChangeDetail(assertBackpayPreviewInput(input))
  )
  ipcMain.handle(
    'salary-brief:export-fiscal-backpay',
    (_event, input: SalaryBriefExportFiscalBackpayInput): Promise<SalaryBriefExportResult> =>
      exportFiscalBackpayWorkbook({
        ...assertBackpayPreviewInput(input),
        ...(Array.isArray(input?.selectedPersonKeys)
          ? { selectedPersonKeys: input.selectedPersonKeys.map(String) }
          : {})
      })
  )
  ipcMain.handle(
    'salary-brief:export-annual-stats',
    (_event, input: SalaryBriefExportFiscalBackpayInput): Promise<SalaryBriefExportResult> =>
      exportAnnualPromotionStatsWorkbook({
        ...assertBackpayPreviewInput(input),
        ...(Array.isArray(input?.selectedPersonKeys)
          ? { selectedPersonKeys: input.selectedPersonKeys.map(String) }
          : {})
      })
  )
  ipcMain.handle(
    'salary-brief:export-integrated-salary',
    (_event, input: SalaryBriefExportFiscalBackpayInput): Promise<SalaryBriefExportResult> =>
      exportAdjustedIntegratedSalaryWorkbook({
        ...assertBackpayPreviewInput(input),
        ...(Array.isArray(input?.selectedPersonKeys)
          ? { selectedPersonKeys: input.selectedPersonKeys.map(String) }
          : {})
      })
  )
  // 乡镇补贴核对：新标准 + 边远补贴 对比在职工资其他一
  ipcMain.handle('township-check:preview', (): Promise<TownshipCheckPreview> => previewTownshipCheck())
  ipcMain.handle('township-check:apply', (_event, input: { selectedKeys?: unknown }): Promise<TownshipCheckApplyResult> =>
    applyTownshipCheck({ selectedKeys: Array.isArray(input?.selectedKeys) ? input.selectedKeys.map(String) : [] })
  )
  ipcMain.handle('township-check:revert-last', (): Promise<TownshipCheckRevertResult> => revertLastTownshipCheck())
  // 退休房补调整：读人员明细导出 → 比对 → 勾选写入退休工资
  ipcMain.handle('retiree-housing:preview', (_event, input: { filePath?: unknown }): Promise<RetireeHousingPreview> =>
    previewRetireeHousing({ filePath: String(input?.filePath ?? '') })
  )
  ipcMain.handle('retiree-housing:apply', (_event, input: { filePath?: unknown; selectedKeys?: unknown }): Promise<RetireeHousingApplyResult> =>
    applyRetireeHousing({
      filePath: String(input?.filePath ?? ''),
      selectedKeys: Array.isArray(input?.selectedKeys) ? input.selectedKeys.map(String) : []
    })
  )
  ipcMain.handle('retiree-housing:revert-last', (): Promise<RetireeHousingRevertResult> => revertLastRetireeHousing())

  ipcMain.handle(
    'annual-adjustment:choose-files',
    (_event, request: AnnualAdjustmentChooseFilesRequest): Promise<AnnualAdjustmentFilePick[] | null> =>
      chooseAnnualAdjustmentFiles(request)
  )

  ipcMain.handle(
    'personal-tax:generate-import',
    (_event, input: PersonalTaxImportGenerateInput): Promise<PersonalTaxImportGenerateResult> =>
      generatePersonalTaxImportWorkbook(input)
  )

  ipcMain.handle(
    'social-base:preview',
    (_event, input: SocialBasePreviewInput): Promise<SocialBasePreview> =>
      previewSocialInsuranceBase(input)
  )

  ipcMain.handle(
    'social-base:export',
    (_event, input: SocialBaseExportInput): Promise<SocialBaseApplyResult> => exportSocialInsuranceBase(input)
  )

  ipcMain.handle(
    'social-base:apply',
    (_event, input: SocialBaseApplyInput): Promise<SocialBaseApplyResult> =>
      applySocialInsuranceBase(input)
  )

  ipcMain.handle(
    'performance-payroll:generate-from-history',
    (_event, input: PerformancePayrollHistoryGenerateInput): Promise<PerformancePayrollGenerateResult> =>
      generatePerformancePayrollFromHistory(input)
  )

  // 工资年报（按年度生成、保存微调、导出 42 列标准表或回填 75 列官方模板）
  ipcMain.handle(
    'annual-report:list-years',
    (): Promise<PayrollAnnualReportYearSummary[]> => listPayrollAnnualReportYears()
  )
  ipcMain.handle(
    'annual-report:list-base-periods',
    (): Promise<PayrollAnnualReportBasePeriodOption[]> => listPayrollAnnualReportBasePeriods()
  )
  ipcMain.handle(
    'annual-report:get',
    (_event, year: number): Promise<PayrollAnnualReportDetail | null> => getPayrollAnnualReport(year)
  )
  ipcMain.handle(
    'annual-report:generate',
    (_event, input: PayrollAnnualReportGenerateInput): Promise<PayrollAnnualReportGenerateResult> =>
      generatePayrollAnnualReport(input)
  )
  ipcMain.handle(
    'annual-report:save-rows',
    (_event, input: PayrollAnnualReportSaveRowsInput): Promise<PayrollAnnualReportDetail> =>
      savePayrollAnnualReportRows(input)
  )
  ipcMain.handle(
    'annual-report:export',
    (_event, input: PayrollAnnualReportExportInput): Promise<PayrollAnnualReportExportResult> =>
      exportPayrollAnnualReport(input)
  )
}

function assertBriefInput(input: SalaryBriefPreviewInput): SalaryBriefPreviewInput {
  const filePath = String(input?.filePath ?? '')
  if (!/\.(xls|xlsx)$/i.test(filePath)) throw new Error('请选择调资简表 Excel 文件（.xls / .xlsx）')
  const assignments: Record<string, string> = {}
  for (const [code, idCard] of Object.entries(input?.assignments ?? {})) {
    if (typeof idCard === 'string' && idCard) assignments[String(code)] = idCard
  }
  return { filePath, assignments }
}

function assertRostersInput(input: SalaryBriefParseRostersInput): SalaryBriefParseRostersInput {
  const filePaths = Array.isArray(input?.filePaths)
    ? input.filePaths.map((p) => String(p ?? '').trim()).filter(Boolean)
    : []
  for (const fp of filePaths) {
    if (!/\.(xls|xlsx)$/i.test(fp)) throw new Error(`花名册文件必须是 Excel（.xls / .xlsx）：${fp}`)
  }
  return { filePaths }
}

function assertBackpayPreviewInput(input: SalaryBriefBackpayPreviewInput): SalaryBriefBackpayPreviewInput {
  const filePath = String(input?.filePath ?? '').trim()
  const rosterPaths = Array.isArray(input?.rosterPaths)
    ? input.rosterPaths.map((p) => String(p ?? '').trim()).filter(Boolean)
    : []
  const archiveBatchIds = Array.isArray(input?.archiveBatchIds)
    ? input.archiveBatchIds.map((id) => String(id ?? '').trim()).filter(Boolean)
    : []
  if (filePath && !/\.(xls|xlsx)$/i.test(filePath)) {
    throw new Error('调资简表必须是 Excel 文件（.xls / .xlsx）')
  }
  if (!filePath && rosterPaths.length === 0 && archiveBatchIds.length === 0) {
    throw new Error('请至少选择调资简表 Excel、人社花名册 Excel、工资档案批次或扫描照片')
  }
  for (const fp of rosterPaths) {
    if (!/\.(xls|xlsx)$/i.test(fp)) throw new Error(`花名册文件必须是 Excel（.xls / .xlsx）：${fp}`)
  }
  const assignments: Record<string, string> = {}
  for (const [code, idCard] of Object.entries(input?.assignments ?? {})) {
    if (typeof idCard === 'string' && idCard) assignments[String(code)] = idCard
  }
  const adjustmentYear = Number(input?.adjustmentYear)
  const cashOutYm = String(input?.cashOutYm ?? '').trim()
  if (!/^\d{4}-\d{2}$/.test(cashOutYm)) throw new Error('请选择有效的兑现月份（YYYY-MM）')
  const defaultPromotionEffectiveYm = input?.defaultPromotionEffectiveYm
    ? String(input.defaultPromotionEffectiveYm).trim()
    : undefined
  const enginePreference = input?.enginePreference === 'force_estimate' ? 'force_estimate' : 'auto'
  const overrides = Array.isArray(input?.overrides) ? input.overrides : []
  return {
    filePath,
    assignments,
    rosterPaths,
    archiveBatchIds,
    adjustmentYear: Number.isInteger(adjustmentYear) && adjustmentYear >= 1900 ? adjustmentYear : Number(cashOutYm.slice(0, 4)),
    cashOutYm,
    ...(defaultPromotionEffectiveYm ? { defaultPromotionEffectiveYm } : {}),
    enginePreference,
    overrides
  }
}
