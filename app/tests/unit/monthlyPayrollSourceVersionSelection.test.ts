import { describe, expect, it } from 'vitest'
import { resolveMonthlyPayrollSourceVersion } from '../../src/renderer/src/monthly-payroll/sourceVersionSelection'
import type { MonthlyPayrollSourceVersion } from '../../src/shared/types'

function version(id: number, filePath: string, archivePath: string | null = null): MonthlyPayrollSourceVersion {
  return {
    id,
    year: 2026,
    month: 10,
    kind: 'social',
    filePath,
    archivePath,
    fileName: filePath,
    fileSize: 1,
    sha256: String(id),
    rowCount: 1,
    totalAmount: 1,
    summary: {},
    status: 'current',
    replacedAt: null,
    createdAt: '2026-10-15T00:00:00.000Z'
  }
}

describe('R-GZ-20261014-05 工资报账源版本选择', () => {
  const valueOf = (item: MonthlyPayrollSourceVersion) => item.archivePath || item.filePath

  it('用户明确切回历史版本后，即使监控目录仍检测到新文件也使用所选版本', () => {
    expect(resolveMonthlyPayrollSourceVersion({
      detectedValue: 'D:/数据导入/社保新文件.xls',
      selectedVersion: version(1, 'D:/原文件/社保旧文件.xls', 'D:/版本库/社保旧文件.xls'),
      currentVersion: version(1, 'D:/原文件/社保旧文件.xls', 'D:/版本库/社保旧文件.xls'),
      versionValue: valueOf
    })).toBe('D:/版本库/社保旧文件.xls')
  })

  it('没有人工选择时仍优先使用监控目录的新文件', () => {
    expect(resolveMonthlyPayrollSourceVersion({
      detectedValue: 'D:/数据导入/社保新文件.xls',
      selectedVersion: null,
      currentVersion: version(1, 'D:/原文件/社保旧文件.xls'),
      versionValue: valueOf
    })).toBe('D:/数据导入/社保新文件.xls')
  })
})
