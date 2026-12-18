import { win32 } from 'node:path'
import type { PayrollInstanceSummary } from '../../shared/payrollInstance'

export const DEVELOPMENT_MARKER = '.gzbz-isolated-development.json'
export const DEVELOPMENT_FORMAT = 'gzbz.isolated-development.v1'
const productionRoots = ['D:\\laojiu\\gzbz', 'D:\\laojiu\\gzbz2']

function normalized(value: string): string {
  return win32.normalize(value).replace(/[\\/]+$/, '').toLowerCase()
}

function contains(root: string, candidate: string): boolean {
  const a = normalized(root)
  const b = normalized(candidate)
  return a === b || b.startsWith(a + '\\')
}

export function validateDevelopmentRoot(root: string, localAppData: string, repository: string): string {
  if (!/^[a-z]:[\\/]/i.test(root) || root.startsWith('\\\\') ||
      /[<>|"*?\u0000-\u001f]/.test(root) || /:/.test(root.slice(2)) ||
      root.split(/[\\/]/).some(part => part === '..' || /[. ]$/.test(part))) {
    throw new Error('开发数据目录必须是明确的本地绝对路径，不允许网络路径、别名或上级跳转')
  }
  const result = win32.normalize(root).replace(/[\\/]+$/, '')
  if (!localAppData || !contains(localAppData, result) || normalized(localAppData) === normalized(result)) {
    throw new Error('开发数据目录必须放在当前用户 LOCALAPPDATA 的独立子目录')
  }
  for (const protectedRoot of [...productionRoots, repository].filter(Boolean)) {
    if (contains(protectedRoot, result) || contains(result, protectedRoot)) {
      throw new Error('开发数据目录不能与正式实例或源码目录重叠')
    }
  }
  if (/(^|[\\/])(onedrive[^\\/]*|dropbox|google drive|googledrive|icloud[^\\/]*)([\\/]|$)/i.test(result)) {
    throw new Error('开发数据目录不能位于云同步目录')
  }
  return result
}

export function assertPathInsideDevelopmentRoot(root: string, candidate: string): void {
  if (!/^[a-z]:[\\/]/i.test(candidate) || candidate.startsWith('\\\\') ||
      /[<>|"*?\u0000-\u001f]/.test(candidate) || /:/.test(candidate.slice(2)) ||
      candidate.split(/[\\/]/).some(part => part === '..' || /[. ]$/.test(part)) ||
      !contains(root, candidate)) {
    throw new Error('开发模式拒绝访问独立数据目录以外的业务文件')
  }
}

export function buildDevelopmentSummary(base: PayrollInstanceSummary, root: string): PayrollInstanceSummary {
  const mapped = (value: string) => win32.join(root, win32.relative(base.businessRoot, value))
  return {
    ...base,
    businessRoot: root,
    dataRoot: mapped(base.dataRoot),
    installRoot: mapped(base.installRoot),
    businessImportRoot: mapped(base.businessImportRoot),
    importFolder: mapped(base.importFolder),
    salaryOutputRoot: mapped(base.salaryOutputRoot),
    dataOutputRoot: mapped(base.dataOutputRoot),
    archiveOriginalsRoot: mapped(base.archiveOriginalsRoot),
    archiveImportFolder: mapped(base.archiveImportFolder),
    legacyArchiveImportFolder: mapped(base.legacyArchiveImportFolder),
    legacySalaryOutputRoot: mapped(base.legacySalaryOutputRoot),
    tempRoot: mapped(base.tempRoot),
    userDataRoot: win32.join(root, 'gzbzdata', 'userData'),
    displayName: '【开发模式 DEVELOPMENT】' + base.displayName + ' | ' + win32.join(root, 'gzbzdata'),
    portalPartitionPrefix: 'isolated-development-disabled',
    shortcutSuffix: '-开发隔离'
  }
}

// These restrictions supplement, never replace, ordinary authentication and licensing.
export function developmentChannelBlocked(channel: string): boolean {
  return /^(sync:|integration:|automation:|external-site|push-log:)/.test(channel) ||
    /^(history-salary:(sync-missing|resync-period)|import-watcher:(start|restart|open-folder)|payroll-archive:watcher:(open-folder|set-enabled)|payroll-archive:hub:(connect-license|save-config|login|logout|publish-page|recall-batch)|backup:restore-full|system:wipe-all|worksheet:save-fields|app:open-path|salary-output:open-period-folder|print:current-view|monthly-payroll:print-salary-html|temporary-payroll:print-report|monthly-payroll:record-push-file-result)$/.test(channel)
}

/** Inspect both ordinary IPC objects and path-bearing JSON snapshots; never print their values. */
export function inspectDevelopmentPaths(value: unknown, check: (path: string) => void, depth = 0): void {
  if (depth > 40) throw new Error('开发数据路径校验超过允许的嵌套深度')
  if (typeof value === 'string') {
    const text = value.trim()
    if (/(^|[\\\\/])\.\.([\\\\/]|$)/.test(text)) throw new Error('开发模式拒绝相对上级路径')
    if (/^(?:[a-z]:|[\\/])/i.test(text)) {
      check(text)
    } else if (/^file:/i.test(text)) {
      throw new Error('开发模式不接受存储或传入 file URL，请使用独立目录中的本地路径')
    } else if (text.startsWith('{') || text.startsWith('[') || text.startsWith('"')) {
      let parsed: unknown
      try { parsed = JSON.parse(text) } catch { return }
      inspectDevelopmentPaths(parsed, check, depth + 1)
    }
    return
  }
  if (Array.isArray(value)) {
    for (const item of value) inspectDevelopmentPaths(item, check, depth + 1)
  } else if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      inspectDevelopmentPaths(key, check, depth + 1)
      inspectDevelopmentPaths(item, check, depth + 1)
    }
  }
}

/** Unknown state in a real Electron main process must never select production defaults. */
export function resolveDevelopmentRuntimeMode(processType: string | undefined, isPackaged: unknown): boolean {
  if (processType !== 'browser') return false
  if (typeof isPackaged !== 'boolean') throw new Error('无法确认 Electron 打包状态，停止初始化')
  return !isPackaged
}
