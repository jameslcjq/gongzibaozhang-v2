import { existsSync } from 'node:fs'

/** 返回主路径或归档回退路径中第一个仍存在的文件。 */
export function resolveExistingSalaryPrintSourcePath(
  sourcePath: string | undefined,
  fallbackPaths: readonly string[] = []
): string | undefined {
  return [sourcePath, ...fallbackPaths]
    .filter((item): item is string => Boolean(item))
    .find((item) => existsSync(item))
}
