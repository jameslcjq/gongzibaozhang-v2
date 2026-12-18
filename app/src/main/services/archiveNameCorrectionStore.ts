import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { ArchiveOcrNameCorrectionSuggestion } from '../../shared/archiveTypes'

const ALIAS_FILE_NAME = 'archive-ocr-name-aliases.json'

type StoredAliasMap = Record<string, ArchiveOcrNameCorrectionSuggestion>

let memoryFallbackStore: StoredAliasMap = {}

function normalizeKey(raw: string): string {
  return String(raw ?? '')
    .replace(/[\s\u3000·•.]/g, '')
    .trim()
}

function resolveAliasFilePath(overridePath?: string): string | null {
  if (overridePath) return overridePath
  try {
    // 延迟加载 paths，避免纯 Node 单元测试（无 Electron app）在顶层 import 时崩溃
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const paths = require('../config/paths') as { dataRoot?: string }
    if (paths?.dataRoot) return join(paths.dataRoot, ALIAS_FILE_NAME)
  } catch {
    // non-electron unit test environment
  }
  return null
}

function readAliasMap(overridePath?: string): StoredAliasMap {
  const filePath = resolveAliasFilePath(overridePath)
  if (!filePath) return { ...memoryFallbackStore }
  if (!existsSync(filePath)) return {}
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as Record<string, Partial<ArchiveOcrNameCorrectionSuggestion>>
    if (!parsed || typeof parsed !== 'object') return {}
    const out: StoredAliasMap = {}
    for (const [k, v] of Object.entries(parsed)) {
      const key = normalizeKey(k)
      const targetName = normalizeKey(v?.targetName ?? '')
      if (!key || !targetName || key === targetName) continue
      out[key] = {
        wrongName: v?.wrongName || key,
        targetName,
        teacherKey: typeof v?.teacherKey === 'string' && v.teacherKey ? v.teacherKey : undefined,
        updatedAt: typeof v?.updatedAt === 'string' ? v.updatedAt : ''
      }
    }
    return out
  } catch {
    return {}
  }
}

function writeAliasMap(map: StoredAliasMap, overridePath?: string): void {
  const filePath = resolveAliasFilePath(overridePath)
  if (!filePath) {
    memoryFallbackStore = { ...map }
    return
  }
  mkdirSync(dirname(filePath), { recursive: true })
  const tmpPath = `${filePath}.tmp`
  writeFileSync(tmpPath, JSON.stringify(map, null, 2), 'utf8')
  renameSync(tmpPath, filePath)
}

export function loadOcrNameCorrectionMap(overridePath?: string): StoredAliasMap {
  return readAliasMap(overridePath)
}

export function lookupOcrNameCorrection(
  wrongName: string,
  overridePath?: string
): ArchiveOcrNameCorrectionSuggestion | null {
  const key = normalizeKey(wrongName)
  if (!key) return null
  const map = readAliasMap(overridePath)
  return map[key] ?? null
}

export function recordOcrNameCorrection(
  input: { wrongName: string; targetName: string; teacherKey?: string },
  overridePath?: string
): ArchiveOcrNameCorrectionSuggestion | null {
  const wrong = normalizeKey(input.wrongName)
  const target = normalizeKey(input.targetName)
  if (!wrong || !target || wrong === target) return null
  if (wrong.length < 2 || wrong.length > 6 || target.length < 2 || target.length > 6) return null

  const map = readAliasMap(overridePath)
  const entry: ArchiveOcrNameCorrectionSuggestion = {
    wrongName: wrong,
    targetName: target,
    teacherKey: input.teacherKey || undefined,
    updatedAt: new Date().toISOString()
  }
  map[wrong] = entry
  writeAliasMap(map, overridePath)
  return entry
}
