import { assertDevelopmentFilePath } from '../config/developmentIsolation'
import { dialog } from 'electron'
import { readFile, writeFile } from 'node:fs/promises'
import {
  createDefaultUnifiedRuleLibrary,
  isUnifiedRuleLibraryInput,
  normalizeUnifiedRuleLibrary,
  UNIFIED_RULE_LIBRARY_VERSION,
  type UnifiedRuleLibrary,
  type UnifiedRuleLibraryFileResult
} from '../../shared/ruleLibrary'
import {
  readVoucherCheckRuleLibrary,
  writeVoucherCheckRuleLibrary
} from './voucherCheckRules'
import {
  readAutoVoucherGenerateRuleLibrary,
  writeAutoVoucherGenerateRuleLibrary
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
  const normalized = normalizeUnifiedRuleLibrary({
    ...library,
    updatedAt: new Date().toISOString()
  })
  const voucherCheckRules = await writeVoucherCheckRuleLibrary(normalized.voucherCheckRules)
  const autoVoucherGenerateRules = await writeAutoVoucherGenerateRuleLibrary(normalized.autoVoucherGenerateRules)
  return normalizeUnifiedRuleLibrary({
    ...normalized,
    voucherCheckRules,
    autoVoucherGenerateRules,
    updatedAt: new Date().toISOString()
  })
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
