import { app, shell } from 'electron'
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { automationDebugRoot } from '../../config/paths'
import type {
  AutomationCaptureResult,
  AutomationHelperStatus
} from '../../../shared/types'

const execFileAsync = promisify(execFile)
const HELPER_EXE = 'laojiu-automation-helper.exe'
const COLLECT_TIMEOUT_MS = 30_000

/**
 * 采集助手不再随安装包分发（2026-09-22）。
 *
 * 它是 .NET 自包含单文件，152MB —— 比整个业务代码大一个量级，而入口只有
 * 「系统设置 → 采集助手」，要输内部口令才显示，正式用户永远碰不到。
 * 为一个现场排障工具让每台学校机器背 152MB 不划算，所以改成**需要时手动放**：
 * 把 laojiu-automation-helper.exe 拷到程序安装目录下的 native\ 里即可，代码会自动找到。
 *
 * 老版本装过的机器，resources\native 里那份仍然有效（第二条候选），不用清理。
 */
function candidateHelperPaths(): string[] {
  const override = process.env.PAYROLL_AUTOMATION_HELPER?.trim()
  const installRootNative = app.isPackaged
    ? join(dirname(app.getPath('exe')), 'native', HELPER_EXE)
    : ''
  const paths = [
    override,
    // 手动放置的位置：程序安装目录\native\（推荐）
    installRootNative,
    // 老安装包里的位置：resources\native\
    app.isPackaged ? join(process.resourcesPath, 'native', HELPER_EXE) : '',
    resolve(__dirname, '../native', HELPER_EXE),
    resolve(__dirname, '../../native', HELPER_EXE),
    resolve(__dirname, '../../tools/laojiu-automation-helper/bin/Release/net7.0-windows/win-x64/publish', HELPER_EXE),
    resolve(__dirname, '../../tools/laojiu-automation-helper/bin/Debug/net7.0-windows', HELPER_EXE)
  ]
  return paths.filter((item): item is string => Boolean(item))
}

export function resolveAutomationHelperPath(): string | null {
  return candidateHelperPaths().find((item) => existsSync(item)) ?? null
}

export function getAutomationHelperStatus(): AutomationHelperStatus {
  const helperPath = resolveAutomationHelperPath()
  return {
    available: Boolean(helperPath),
    helperPath: helperPath ?? undefined,
    debugRoot: automationDebugRoot,
    message: helperPath
      ? '采集助手已就绪'
      : app.isPackaged
        ? `未找到采集助手。它不随安装包分发，需要时把 ${HELPER_EXE} 拷到 ${join(dirname(app.getPath('exe')), 'native')} 下即可。`
        : `未找到 ${HELPER_EXE}，开发环境请先执行 npm run build:helper`
  }
}

export async function openAutomationDebugFolder(): Promise<string> {
  mkdirSync(automationDebugRoot, { recursive: true })
  return shell.openPath(automationDebugRoot)
}

export async function collectIntegrationLoginKey(): Promise<AutomationCaptureResult> {
  mkdirSync(automationDebugRoot, { recursive: true })
  const helperPath = resolveAutomationHelperPath()
  if (!helperPath) {
    return {
      ok: false,
      phase: 'helper-missing',
      reason: '未找到一体化登录 Key 采集助手',
      warnings: [],
      errors: ['未找到 laojiu-automation-helper.exe，请重新构建或重新安装程序']
    }
  }

  try {
    const raw = await runHelper(helperPath, [
      'collect',
      '--timeout',
      '20',
      '--scenario',
      'gongzi-login-key',
      '--out',
      automationDebugRoot
    ])

    return normalizeCaptureResult(raw)
  } catch (error) {
    return {
      ok: false,
      phase: 'helper-run',
      reason: error instanceof Error ? error.message : String(error),
      warnings: [],
      errors: [error instanceof Error ? error.message : String(error)]
    }
  }
}

async function runHelper(helperPath: string, args: string[]): Promise<unknown> {
  try {
    const { stdout } = await execFileAsync(helperPath, args, {
      windowsHide: true,
      timeout: COLLECT_TIMEOUT_MS,
      maxBuffer: 50 * 1024 * 1024,
      encoding: 'utf8'
    })
    return parseHelperJson(stdout)
  } catch (error) {
    const stdout = typeof (error as { stdout?: unknown }).stdout === 'string'
      ? (error as { stdout: string }).stdout
      : ''
    if (stdout.trim()) return parseHelperJson(stdout)
    throw error
  }
}

function parseHelperJson(stdout: string): unknown {
  const text = stdout.trim()
  const jsonStart = text.indexOf('{')
  if (jsonStart < 0) throw new Error('采集助手没有返回 JSON')
  return JSON.parse(text.slice(jsonStart))
}

function normalizeCaptureResult(raw: unknown): AutomationCaptureResult {
  const value = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const captureDir = asString(value.captureDir)
  const diagnosticZipPath = asString(value.diagnosticZipPath)
  if (captureDir) mkdirSync(captureDir, { recursive: true })
  if (diagnosticZipPath) mkdirSync(dirname(diagnosticZipPath), { recursive: true })

  const warnings = asStringArray(value.warnings)
  const errors = asStringArray(value.errors)
  return {
    ok: value.ok === true,
    scenario: asString(value.scenario),
    phase: asString(value.phase),
    reason: asString(value.reason),
    captureDir,
    diagnosticZipPath,
    matchedWindow: isObject(value.matchedWindow) ? (value.matchedWindow as AutomationCaptureResult['matchedWindow']) : null,
    combos: Array.isArray(value.combos) ? (value.combos as AutomationCaptureResult['combos']) : [],
    keyCandidates: Array.isArray(value.keyCandidates)
      ? (value.keyCandidates as AutomationCaptureResult['keyCandidates'])
      : [],
    buttons: Array.isArray(value.buttons) ? (value.buttons as AutomationCaptureResult['buttons']) : [],
    comboCount: asNumber(value.comboCount),
    keyCandidateCount: asNumber(value.keyCandidateCount),
    buttonCount: asNumber(value.buttonCount),
    screenshots: isObject(value.screenshots) ? (value.screenshots as AutomationCaptureResult['screenshots']) : undefined,
    warnings,
    errors
  }
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined
}

function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.map((item) => String(item)).filter(Boolean) : []
}

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}
