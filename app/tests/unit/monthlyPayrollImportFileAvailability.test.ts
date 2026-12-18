import { describe, expect, it } from 'vitest'
import {
  canRequestImportFileRebuild,
  shouldEnsureImportFiles
} from '../../src/renderer/src/monthly-payroll/importFileAvailability'

describe('R-GZ-20261014-14 导入文件可恢复性判断', () => {
  it('有快照时即使路径字符串齐全也交给后端检查文件是否存在', () => {
    expect(shouldEnsureImportFiles(true, true)).toBe(true)
    expect(canRequestImportFileRebuild(true)).toBe(true)
  })

  it('没有快照且路径齐全时不发起无意义重建', () => {
    expect(shouldEnsureImportFiles(false, true)).toBe(false)
    expect(canRequestImportFileRebuild(false)).toBe(false)
  })
})
