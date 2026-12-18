import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const logState = vi.hoisted(() => ({
  calls: [] as Array<Record<string, unknown>>,
  failAt: 0
}))

vi.mock('../../src/main/config/paths', () => ({
  getDataPath: (...parts: string[]) => join(tmpdir(), ...parts),
  getSalaryPeriodOutputPath: () => tmpdir()
}))

vi.mock('../../src/main/services/operationLog', () => ({
  createOperationBatch: async () => 1,
  logRecordSnapshots: async () => undefined,
  logRowsBeforeDelete: async () => undefined,
  logFileOperation: async (_database: unknown, input: Record<string, unknown>) => {
    logState.calls.push(input)
    if (logState.failAt && logState.calls.length === logState.failAt) throw new Error('模拟记录失败')
  }
}))

import {
  cleanupPartiallyArchivedGeneratedFiles,
  copyArchiveFileAndRemoveSource,
  findCompletedArchiveTarget,
  moveArchiveFile,
  restoreCompletedArchiveMove,
  type CompletedArchiveMove
} from '../../src/main/services/monthly-payroll/monthlyPayrollRuns'

describe('月结文件中断恢复', () => {
  let root = ''
  let sourceDir = ''
  let archiveDir = ''

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'monthly-close-recovery-'))
    sourceDir = join(root, 'source')
    archiveDir = join(root, 'archive')
    mkdirSync(sourceDir)
    mkdirSync(archiveDir)
    logState.calls = []
    logState.failAt = 0
  })

  afterEach(() => rmSync(root, { recursive: true, force: true }))

  function source(name: string, content: string): string {
    const path = join(sourceDir, name)
    writeFileSync(path, content, { flag: 'w' })
    return path
  }

  it('第2份文件失败后重跑，不丢文件也不产生重复件', async () => {
    const salary = source('salary.xlsx', 'salary')
    const tax = source('tax.xlsx', 'tax')
    const fakeDatabase = {} as never
    logState.failAt = 2

    const salaryTarget = await moveArchiveFile(fakeDatabase, 1, salary, archiveDir, '工资表', '2025-12-31')
    await expect(moveArchiveFile(fakeDatabase, 1, tax, archiveDir, '个税', '2025-12-31')).rejects.toThrow('模拟记录失败')
    expect(existsSync(salary)).toBe(false)
    expect(existsSync(salaryTarget!)).toBe(true)
    expect(existsSync(tax)).toBe(true)

    logState.failAt = 0
    const moves: CompletedArchiveMove[] = [{ sourcePath: salary, targetPath: salaryTarget!, label: '工资表' }]
    const reusedSalary = await moveArchiveFile(
      fakeDatabase, 2, salary, archiveDir, '工资表', '2025-12-31', undefined,
      findCompletedArchiveTarget(moves, salary, '工资表')
    )
    const taxTarget = await moveArchiveFile(fakeDatabase, 2, tax, archiveDir, '个税', '2025-12-31')

    expect(reusedSalary).toBe(salaryTarget)
    expect(readFileSync(salaryTarget!, 'utf8')).toBe('salary')
    expect(readFileSync(taxTarget!, 'utf8')).toBe('tax')
    expect(readdirSync(archiveDir)).toHaveLength(2)
  })

  it('跨盘复制成功但删除源文件失败时，清掉刚复制的孤立目标件', async () => {
    const calls: string[] = []
    await expect(copyArchiveFileAndRemoveSource('source.xlsx', 'target.xlsx', {
      copyFile: async () => { calls.push('copy') },
      unlink: async (path) => {
        calls.push(`unlink:${String(path)}`)
        if (String(path) === 'source.xlsx') throw new Error('EBUSY')
      }
    })).rejects.toThrow('EBUSY')
    expect(calls).toEqual(['copy', 'unlink:source.xlsx', 'unlink:target.xlsx'])
  })

  it('归档清单写入失败后，重跑沿用全部已搬落点', async () => {
    const salary = source('salary.xlsx', 'salary')
    const tax = source('tax.xlsx', 'tax')
    const fakeDatabase = {} as never
    const salaryTarget = await moveArchiveFile(fakeDatabase, 1, salary, archiveDir, '工资表', '2025-12-31')
    const taxTarget = await moveArchiveFile(fakeDatabase, 1, tax, archiveDir, '个税', '2025-12-31')
    const moves: CompletedArchiveMove[] = [
      { sourcePath: salary, targetPath: salaryTarget!, label: '工资表' },
      { sourcePath: tax, targetPath: taxTarget!, label: '个税' }
    ]

    const retried = await Promise.all(moves.map((move) => moveArchiveFile(
      fakeDatabase, 2, move.sourcePath, archiveDir, move.label, '2025-12-31', undefined,
      findCompletedArchiveTarget(moves, move.sourcePath, move.label)
    )))

    expect(retried).toEqual([salaryTarget, taxTarget])
    expect(readdirSync(archiveDir)).toHaveLength(2)
  })

  it('取消中断的月结时恢复来源文件并清掉生成文件', async () => {
    const originalSource = join(sourceDir, 'salary.xlsx')
    const archivedSource = join(archiveDir, 'salary-archived.xlsx')
    const archivedGenerated = join(archiveDir, 'voucher.xlsx')
    writeFileSync(archivedSource, 'salary')
    writeFileSync(archivedGenerated, 'voucher')
    const restored = new Set<string>()

    await restoreCompletedArchiveMove(
      { sourcePath: originalSource, targetPath: archivedSource, label: '工资表' },
      restored
    )
    await cleanupPartiallyArchivedGeneratedFiles({} as never, 3, [
      { sourcePath: join(sourceDir, 'voucher.xlsx'), targetPath: archivedGenerated, label: '凭证' }
    ])

    expect(readFileSync(originalSource, 'utf8')).toBe('salary')
    expect(existsSync(archivedSource)).toBe(false)
    expect(existsSync(archivedGenerated)).toBe(false)
  })
})
