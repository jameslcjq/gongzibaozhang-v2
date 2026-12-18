import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ db: undefined as DatabaseSync | undefined, root: '' }))

vi.mock('../../src/main/db/connection', () => ({
  getDatabase: async () => state.db,
  all: async (_db: unknown, sql: string, params: unknown[] = []) => state.db!.prepare(sql).all(...params),
  run: async (_db: unknown, sql: string, params: unknown[] = []) => state.db!.prepare(sql).run(...params)
}))
vi.mock('../../src/main/config/paths', () => ({
  getTempPath: (...parts: string[]) => join(state.root, ...parts)
}))

import { listMonthlyPayrollSourceVersions, registerMonthlyPayrollSources } from '../../src/main/services/monthly-payroll/monthlyPayrollSources'

beforeEach(() => {
  state.root = mkdtempSync(join(tmpdir(), 'payroll-source-registration-'))
  state.db = new DatabaseSync(':memory:')
  state.db.exec(`
    CREATE TABLE monthly_payroll_source_versions (
      id INTEGER PRIMARY KEY, year INTEGER, month INTEGER, kind TEXT,
      file_path TEXT, archive_path TEXT, file_name TEXT, file_size INTEGER,
      sha256 TEXT, row_count INTEGER, total_amount REAL, summary_json TEXT,
      status TEXT, replaced_at TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE monthly_payroll_runs (
      id INTEGER PRIMARY KEY, year INTEGER, month INTEGER, archived_at TEXT,
      is_outdated INTEGER DEFAULT 0, outdated_at TEXT, outdated_reason TEXT,
      insurance_push_status TEXT DEFAULT 'success',
      voucher_push_status TEXT DEFAULT 'success',
      salary_push_status TEXT DEFAULT 'success'
    );
    INSERT INTO monthly_payroll_runs (id, year, month) VALUES (1, 2026, 10);
  `)
})

afterEach(() => {
  state.db?.close()
  rmSync(state.root, { recursive: true, force: true })
})

describe('R-GZ-20261014-03 社保源登记与分阶段报账', () => {
  const registerSocial = async (fileName: string, content: string) => {
    const filePath = join(state.root, fileName)
    writeFileSync(filePath, content)
    await registerMonthlyPayrollSources(
      { year: 2026, month: 10, socialSecurityWorkbookPath: filePath } as any,
      { socialSecurity: { rowCount: 1, byItem: { 养老保险: 100 } } as any }
    )
  }

  it('首次补齐社保时保留工资阶段记录，后续社保版本变化仍标记过期', async () => {
    await registerSocial('社保首次.xls', 'first')
    expect(state.db!.prepare('SELECT is_outdated, salary_push_status FROM monthly_payroll_runs WHERE id=1').get())
      .toMatchObject({ is_outdated: 0, salary_push_status: 'success' })

    await registerSocial('社保修订.xls', 'changed')
    expect(state.db!.prepare('SELECT is_outdated, salary_push_status, outdated_reason FROM monthly_payroll_runs WHERE id=1').get())
      .toMatchObject({ is_outdated: 1, salary_push_status: 'needs-repush', outdated_reason: '本月社保源文件已更新' })
  })
})

it('R-GZ-20261118-TAX 记录同一份税源的本人已缴决定，原个税汇总与源文件留存', async () => {
  const filePath = join(state.root, '个税.xls')
  writeFileSync(filePath, 'tax-source')
  const sourceSha256 = createHash('sha256').update('tax-source').digest('hex')
  const input = { year: 2026, month: 10, taxWorkbookPath: filePath }
  const active = { idCard: 'REGULAR', name: '在职甲', taxAmount: 35, rowNumber: 2 }
  const stopped = { idCard: 'LEAVER', name: '停薪乙', taxAmount: 120, rowNumber: 3 }
  await registerMonthlyPayrollSources(input, {
    tax: { rows: [active, stopped], totalTax: 155, missingIdCards: [], periods: [] }
  })
  state.db!.exec('UPDATE monthly_payroll_runs SET is_outdated = 0')
  await registerMonthlyPayrollSources(input, {
    tax: { rows: [active], totalTax: 35, missingIdCards: [], periods: [] },
    personallyPaidTax: {
      token: 'confirmed-token', sourceSha256, period: '2026-09', total: 120,
      rows: [{ name: '停薪乙', rowNumber: 3, amount: 120 }]
    }
  })
  const versions = await listMonthlyPayrollSourceVersions(2026, 10)
  expect(versions).toHaveLength(1)
  expect(versions[0]).toMatchObject({
    sha256: sourceSha256, rowCount: 2, totalAmount: 155,
    summary: { totalTax: 155, personallyPaidTaxTotal: 120, personallyPaidTaxToken: 'confirmed-token' }
  })
  expect(state.db!.prepare('SELECT is_outdated FROM monthly_payroll_runs WHERE id=1').get())
    .toMatchObject({ is_outdated: 1 })
})

it('记录同一份社保源的在职差异人工确认令牌，社保文件变化时拒绝复用旧确认', async () => {
  const filePath = join(state.root, '社保确认.xls')
  writeFileSync(filePath, 'social-source')
  const sourceSha256 = createHash('sha256').update('social-source').digest('hex')
  const input = { year: 2026, month: 10, socialSecurityWorkbookPath: filePath }
  const socialSecurity = { byItem: { '基本医疗保险 个人': 32091.66 }, rowCount: 1, periods: [] }
  await registerMonthlyPayrollSources(input, { socialSecurity })
  state.db!.exec('UPDATE monthly_payroll_runs SET is_outdated = 0')
  await registerMonthlyPayrollSources(input, {
    socialSecurity,
    confirmedSocialActiveDiff: {
      token: 'social-diff-token',
      sourceSha256,
      period: '2026-10',
      items: ['医疗个人金额不符：差-261.92元']
    }
  })
  const versions = await listMonthlyPayrollSourceVersions(2026, 10)
  expect(versions).toHaveLength(1)
  expect(versions[0]).toMatchObject({
    kind: 'social',
    sha256: sourceSha256,
    summary: {
      socialActiveDiffToken: 'social-diff-token',
      socialActiveDiffPeriod: '2026-10',
      socialActiveDiffItems: ['医疗个人金额不符：差-261.92元']
    }
  })
  expect(state.db!.prepare('SELECT is_outdated FROM monthly_payroll_runs WHERE id=1').get())
    .toMatchObject({ is_outdated: 1 })

  writeFileSync(filePath, 'social-source-modified')
  await expect(registerMonthlyPayrollSources(input, {
    socialSecurity,
    confirmedSocialActiveDiff: {
      token: 'social-diff-token',
      sourceSha256,
      period: '2026-11',
      items: ['医疗个人金额不符：差-261.92元']
    }
  })).rejects.toThrow('社保来源已变化')
})
