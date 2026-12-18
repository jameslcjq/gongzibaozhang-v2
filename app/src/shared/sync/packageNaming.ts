import { SYNC_PACKAGE_EXTENSION } from './protocol'

export const SYNC_PACKAGE_FILE_PREFIX = '数据包-'
const LEGACY_INCREMENTAL_FILE_PREFIX = '工资交换包-inc-'

function twoDigits(value: number): string {
  return String(value).padStart(2, '0')
}

export function syncPackageFileName(createdAt: Date, collisionIndex = 0): string {
  const timestamp = [
    createdAt.getFullYear(),
    twoDigits(createdAt.getMonth() + 1),
    twoDigits(createdAt.getDate()),
    '-',
    twoDigits(createdAt.getHours()),
    twoDigits(createdAt.getMinutes()),
    twoDigits(createdAt.getSeconds())
  ].join('')
  const suffix = collisionIndex > 0 ? `-${collisionIndex}` : ''
  return `${SYNC_PACKAGE_FILE_PREFIX}${timestamp}${suffix}${SYNC_PACKAGE_EXTENSION}`
}

/** 识别单文件同步包，并兼容读取 1.86 已生成但尚未接收的统一同步包。 */
export function isUnifiedSyncPackageFileName(fileName: string): boolean {
  if (/^数据包-\d{8}-\d{6}(?:-\d+)?\.zip$/i.test(fileName)) return true
  return /^(?:工资交换包-baseline-|工资交换包-inc-).+\.ljgzpkg$/i.test(fileName)
}

/** 仅供清理 1.86 旧格式的待确认增量包；新单文件包由接收端成功导入后删除。 */
export function ownIncrementalPackageLastSequence(
  fileName: string,
  nodeId: string
): number | undefined {
  const prefix = `${LEGACY_INCREMENTAL_FILE_PREFIX}${nodeId}-`
  if (!fileName.startsWith(prefix)) return undefined
  const match = fileName
    .slice(prefix.length)
    .match(/^(\d+)-(\d+)-[^.]+\.ljgzpkg$/i)
  if (!match) return undefined
  const lastSequence = Number(match[2])
  return Number.isSafeInteger(lastSequence) && lastSequence >= 0
    ? lastSequence
    : undefined
}
