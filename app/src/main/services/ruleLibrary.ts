import { assertDevelopmentFilePath } from '../config/developmentIsolation'
import { dialog } from 'electron'
import { readFile, writeFile } from 'node:fs/promises'
import { getDatabase, run } from '../db/connection'
import {
  createDefaultUnifiedRuleLibrary,
  isUnifiedRuleLibraryInput,
  normalizeUnifiedRuleLibrary,
  UNIFIED_RULE_LIBRARY_VERSION,
  type UnifiedRuleLibrary,
  type UnifiedRuleLibraryFileResult
} from '../../shared/ruleLibrary'
import {
  persistVoucherCheckRuleLibraryInTx,
  readVoucherCheckRuleLibrary
} from './voucherCheckRules'
import {
  persistAutoVoucherGenerateRuleLibraryInTx,
  readAutoVoucherGenerateRuleLibrary
} from './autoVoucherGenerateRules'

export async function readUnifiedRuleLibrary(): Promise<UnifiedRuleLibrary> {
  return normalizeUnifiedRuleLibrary({
    ...createDefaultUnifiedRuleLibrary(),
    voucherCheckRules: await readVoucherCheckRuleLibrary(),
    autoVoucherGenerateRules: await readAutoVoucherGenerateRuleLibrary(),
    updatedAt: new Date().toISOString()
  })
}

export async function writeUnifiedRuleLibrary(library: UnifiedRuleLibrary): Promise<UnifiedRuleLibrary> {
  if (!isUnifiedRuleLibraryInput(library)) {
    throw new Error('规则库格式无效，已中止保存，原有规则保持不变')
  }
  const now = new Date().toISOString()
  const normalized = normalizeUnifiedRuleLibrary({
    ...library,
    updatedAt: now
  })
  const database = await getDatabase()
  await run(database, 'BEGIN IMMEDIATE')
  try {
    const voucherCheckRules = await persistVoucherCheckRuleLibraryInTx(database, normalized.voucherCheckRules)
    const autoVoucherGenerateRules = await persistAutoVoucherGenerateRuleLibraryInTx(
      database,
      normalized.autoVoucherGenerateRules
    )
    await run(database, 'COMMIT')
    return normalizeUnifiedRuleLibrary({
      ...normalized,
      voucherCheckRules,
      autoVoucherGenerateRules,
      updatedAt: now
    })
  } catch (error) {
    try {
      await run(database, 'ROLLBACK')
    } catch (rollbackError) {
      throw new AggregateError([error, rollbackError], '规则库保存失败且事务回滚失败')
    }
    throw error
  }
}

export async function resetUnifiedRuleLibrary(): Promise<UnifiedRuleLibrary> {
  return writeUnifiedRuleLibrary(createDefaultUnifiedRuleLibrary())
}

export async function exportUnifiedRuleLibrary(): Promise<UnifiedRuleLibraryFileResult> {
  const library = await readUnifiedRuleLibrary()
  const libraryVersion = cleanFileNamePart(library.libraryVersion || UNIFIED_RULE_LIBRARY_VERSION)
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
  const result = await dialog.showSaveDialog({
    title: '导出规则库',
    defaultPath: `规则库-v${libraryVersion}-${stamp}.json`,
    filters: [{ name: 'JSON', extensions: ['json'] }]
  })
  if (result.canceled || !result.filePath) {
    return { ok: false, canceled: true, reason: '用户取消' }
  }
  assertDevelopmentFilePath(result.filePath)
  await writeFile(result.filePath, JSON.stringify(library, null, 2) + '\n', 'utf-8')
  return { ok: true, filePath: result.filePath, library }
}

export async function importUnifiedRuleLibrary(): Promise<UnifiedRuleLibraryFileResult> {
  const result = await dialog.showOpenDialog({
    title: '导入规则库',
    properties: ['openFile'],
    filters: [{ name: 'JSON', extensions: ['json'] }]
  })
  if (result.canceled || !result.filePaths[0]) {
    return { ok: false, canceled: true, reason: '用户取消' }
  }
  assertDevelopmentFilePath(result.filePaths[0])
  const raw = await readFile(result.filePaths[0], 'utf-8')
  const parsed = JSON.parse(raw)
  if (!isUnifiedRuleLibraryInput(parsed)) {
    return { ok: false, reason: '文件不是统一规则库，未覆盖任何规则' }
  }
  const library = await writeUnifiedRuleLibrary(normalizeUnifiedRuleLibrary(parsed))
  return { ok: true, filePath: result.filePaths[0], library }
}

function cleanFileNamePart(value: string): string {
  return value.replace(/[^0-9A-Za-z._-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '') || UNIFIED_RULE_LIBRARY_VERSION
}
