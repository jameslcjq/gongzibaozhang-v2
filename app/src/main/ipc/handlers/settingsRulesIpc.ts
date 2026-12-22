import { closeWorkbookWorkers } from '../../services/writeExternalWorkbook'
import { closeArchiveOcrPersistentWorkers } from '../../services/archiveOcrService'
import type { IpcMain } from 'electron'
import type { MonthlyPayrollSettings, UnitSettings } from '../../../shared/types'
import type { UnifiedRuleLibrary, UnifiedRuleLibraryFileResult } from '../../../shared/ruleLibrary'
import type { AutoVoucherGenerateRuleLibrary } from '../../../shared/autoVoucherGenerateRules'
import type { VoucherCheckRuleLibrary } from '../../../shared/voucherCheckRules'
import { readAutoVoucherGenerateRuleLibrary } from '../../services/autoVoucherGenerateRules'
import { exportUnifiedRuleLibrary, importUnifiedRuleLibrary, readUnifiedRuleLibrary, resetUnifiedRuleLibrary, writeUnifiedRuleLibrary } from '../../services/ruleLibrary'
import { readVoucherCheckRuleLibrary } from '../../services/voucherCheckRules'
import type {
  ExternalSiteCredentialInput,
  ExternalSiteCredentialMeta,
  ExternalSiteCredentialsMeta,
  ExternalSiteUrls
} from '../../../shared/externalSites'
import { getDatabase } from '../../db/connection'
import { getUnitSettingsLockState, readUnitSettings, writeUnitSettings } from '../../services/unitSettings'
import { readExternalSiteUrls, writeExternalSiteUrls } from '../../services/externalSites'
import {
  readExternalSiteCredentialsMeta,
  writeExternalSiteCredential
} from '../../services/externalSiteCredentials'
import { readMonthlyPayrollSettings, writeMonthlyPayrollSettings } from '../../services/monthly-payroll/monthlyPayrollSettings'
import { resolveSchoolUnitSettings } from '../../services/schoolLookup'

// 单位设置/凭证核对规则/统一规则库/月结设置（从 appApi.ts 抽出）
export function registerSettingsRulesIpc(ipcMain: Pick<IpcMain, 'handle'>): void {
  ipcMain.handle('unit-settings:get', (): Promise<UnitSettings> => readUnitSettings())

  ipcMain.handle('unit-settings:lock-state', () => getUnitSettingsLockState())

  ipcMain.handle(
    'unit-settings:resolve-school',
    async (_event, budgetUnitCode: string): Promise<Partial<UnitSettings> | null> => {
      const database = await getDatabase()
      const lockState = await getUnitSettingsLockState()
      if (lockState.locked) throw new Error('系统已有业务数据，不能重新填写单位信息')
      return resolveSchoolUnitSettings(database, budgetUnitCode)
    }
  )

  ipcMain.handle(
    'unit-settings:set',
    async (_event, settings: UnitSettings): Promise<UnitSettings> => {
      const before = await readUnitSettings()
      const saved = await writeUnitSettings(settings)
      const key = (value: UnitSettings) => String(value.unitImportCode || value.unitFullName || '').trim()
      if (key(before) !== key(saved)) {
        closeArchiveOcrPersistentWorkers()
        closeWorkbookWorkers()
      }
      return saved
    }
  )

  ipcMain.handle('external-sites:get', (): Promise<ExternalSiteUrls> => readExternalSiteUrls())

  ipcMain.handle(
    'external-sites:set',
    (_event, urls: unknown): Promise<ExternalSiteUrls> => writeExternalSiteUrls(urls)
  )

  // 账号密码：get 只返回用户名与"是否已存密码"，明文密码绝不出主进程。
  ipcMain.handle(
    'external-site-cred:get',
    (): Promise<ExternalSiteCredentialsMeta> => readExternalSiteCredentialsMeta()
  )

  ipcMain.handle(
    'external-site-cred:set',
    (_event, input: ExternalSiteCredentialInput): Promise<ExternalSiteCredentialMeta> =>
      writeExternalSiteCredential(input)
  )

  ipcMain.handle(
    'voucher-check-rules:get',
    (): Promise<VoucherCheckRuleLibrary> => readVoucherCheckRuleLibrary()
  )

  ipcMain.handle(
    'auto-voucher-generate-rules:get',
    (): Promise<AutoVoucherGenerateRuleLibrary> => readAutoVoucherGenerateRuleLibrary()
  )

  ipcMain.handle(
    'rule-library:get',
    (): Promise<UnifiedRuleLibrary> => readUnifiedRuleLibrary()
  )

  ipcMain.handle(
    'rule-library:set',
    (_event, library: UnifiedRuleLibrary): Promise<UnifiedRuleLibrary> =>
      writeUnifiedRuleLibrary(library)
  )

  ipcMain.handle(
    'rule-library:reset',
    (): Promise<UnifiedRuleLibrary> => resetUnifiedRuleLibrary()
  )

  ipcMain.handle(
    'rule-library:export',
    (): Promise<UnifiedRuleLibraryFileResult> => exportUnifiedRuleLibrary()
  )

  ipcMain.handle(
    'rule-library:import',
    (): Promise<UnifiedRuleLibraryFileResult> => importUnifiedRuleLibrary()
  )

  ipcMain.handle(
    'monthly-payroll:settings:get',
    (): Promise<MonthlyPayrollSettings> => readMonthlyPayrollSettings()
  )

  ipcMain.handle(
    'monthly-payroll:settings:set',
    (_event, settings: MonthlyPayrollSettings): Promise<MonthlyPayrollSettings> =>
      writeMonthlyPayrollSettings(settings)
  )
}
