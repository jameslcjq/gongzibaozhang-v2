import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as XLSX from 'xlsx'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

const { tempRoot } = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fs = require('node:fs') as typeof import('node:fs')
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const os = require('node:os') as typeof import('node:os')
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const path = require('node:path') as typeof import('node:path')
  return {
    tempRoot: fs.mkdtempSync(path.join(os.tmpdir(), 'gongzi-brief-store-'))
  }
})

vi.mock('../../src/main/config/paths', () => ({
  dataRoot: tempRoot
}))

vi.mock('../../src/main/services/readExternalWorkbook', () => ({
  readExternalWorkbook: async (filePath: string) => XLSX.read(readFileSync(filePath), { type: 'buffer' })
}))

import {
  deleteSavedSalaryBrief,
  getCurrentSavedSalaryBrief,
  listSavedSalaryBriefs,
  saveSalaryBriefFile,
  setCurrentSavedSalaryBrief,
  type SavedSalaryBriefSnapshot
} from '../../src/main/services/salaryBrief/salaryBriefStore'

function createSampleBriefFile(filePath: string, cutoff: string, rows: unknown[][]): void {
  const aoa = [
    [`工资相关数据简表（截止：${cutoff}）`],
    ['人员编号', '姓名', '最高学历', '工作时间', '工作年限', '应计学龄', '工资职级', '级别档次', '任职时间', '职务工资', '级别工资', '义教津贴', '义教补贴', '备注'],
    ...rows
  ]
  const wb = XLSX.utils.book_new()
  const ws = XLSX.utils.aoa_to_sheet(aoa)
  XLSX.utils.book_append_sheet(wb, ws, '工资简表')
  XLSX.writeFile(wb, filePath)
}

describe('salaryBriefStore (local non-synced historical archive)', () => {
  beforeEach(() => {
    rmSync(join(tempRoot, 'salary-brief'), { recursive: true, force: true })
  })

  afterAll(() => {
    rmSync(tempRoot, { recursive: true, force: true })
  })

  it('saves multiple historical cutoffs, writes structured JSON snapshots, deduplicates by SHA-256, and supports switch/delete', async () => {
    const src2025 = join(tempRoot, '工资简表_202512.xlsx')
    const src2026 = join(tempRoot, '工资简表_202612.xlsx')

    createSampleBriefFile(src2025, '2025.12', [
      ['0001', '张三', '本科', '2015.09', 10, 4, '专技十级', '15级', '2022.01', 1990, 1036, 814, 985, '']
    ])
    createSampleBriefFile(src2026, '2026.12', [
      ['0001', '张三', '硕士学位', '2015.09', 11, 6, '专技九级', '16级', '2026.07', 2160, 1110, 912, 985, '年中晋级'],
      ['0002', '李四', '本科', '2020.09', 6, 4, '专技十一级', '11级', '2024.10', 1914, 785, 814, 985, '']
    ])

    const saved2025 = await saveSalaryBriefFile(src2025)
    expect(saved2025.cutoff).toBe('2025-12')
    expect(saved2025.recordCount).toBe(1)
    expect(saved2025.isCurrent).toBe(true)
    expect(existsSync(saved2025.storedPath)).toBe(true)
    expect(existsSync(saved2025.snapshotPath)).toBe(true)

    const saved2026 = await saveSalaryBriefFile(src2026)
    expect(saved2026.cutoff).toBe('2026-12')
    expect(saved2026.recordCount).toBe(2)
    expect(saved2026.isCurrent).toBe(true)

    // Verify structured JSON snapshot preserves resume fields for future middle-platform sync
    const snap2026 = JSON.parse(readFileSync(saved2026.snapshotPath, 'utf8')) as SavedSalaryBriefSnapshot
    expect(snap2026.schemaVersion).toBe(1)
    expect(snap2026.cutoff).toBe('2026-12')
    expect(snap2026.records).toHaveLength(2)
    expect(snap2026.records[0]).toMatchObject({
      personCode: '0001',
      name: '张三',
      education: '硕士学位',
      workStartYm: '2015-09',
      workingYears: 11,
      schoolingYears: 6,
      rank: '专技九级',
      levelGrade: '16级',
      appointmentYm: '2026-07',
      remark: '年中晋级'
    })
    expect(snap2026.records[0].amounts).toMatchObject({
      岗位工资: 2160,
      薪级工资: 1110,
      岗位津贴: 912,
      生活补贴: 985
    })

    // Both historical cutoffs are retained
    const listAfterTwo = listSavedSalaryBriefs()
    expect(listAfterTwo).toHaveLength(2)
    expect(listAfterTwo[0].id).toBe(saved2026.id)
    expect(listAfterTwo[0].isCurrent).toBe(true)
    expect(listAfterTwo[1].id).toBe(saved2025.id)
    expect(listAfterTwo[1].isCurrent).toBe(false)

    // Re-importing identical 2025 file deduplicates by SHA-256 and sets it as current
    const reimported2025 = await saveSalaryBriefFile(src2025)
    expect(reimported2025.id).toBe(saved2025.id)
    expect(listSavedSalaryBriefs()).toHaveLength(2)
    expect(getCurrentSavedSalaryBrief()?.id).toBe(saved2025.id)

    // Explicit switch back to 2026
    const afterSwitch = setCurrentSavedSalaryBrief(saved2026.id)
    expect(afterSwitch.find((i) => i.id === saved2026.id)?.isCurrent).toBe(true)
    expect(getCurrentSavedSalaryBrief()?.id).toBe(saved2026.id)

    // Delete current (2026) promotes remaining (2025) to current and cleans files
    const afterDelete = deleteSavedSalaryBrief(saved2026.id)
    expect(afterDelete).toHaveLength(1)
    expect(afterDelete[0].id).toBe(saved2025.id)
    expect(afterDelete[0].isCurrent).toBe(true)
    expect(existsSync(saved2026.storedPath)).toBe(false)
    expect(existsSync(saved2026.snapshotPath)).toBe(false)
  })
})
