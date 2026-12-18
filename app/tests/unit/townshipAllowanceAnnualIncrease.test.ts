import { DatabaseSync } from 'node:sqlite'
import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * 乡镇补贴的「年限递增」只能算一次。
 *
 * 递增量是 `当前年 − 执行时间年`，所以「执行时间」就是这行**已经算到哪一年**的唯一标记。
 * 导入归一化（normalizeTownshipAllowanceImportedRows）曾经只补年限、不动执行时间：
 * 2026 年导入一条 2024.01 的行，年限补到 2026 口径，执行时间还写着 2024.01；
 * 到 2027 年开机跑年度递增，它按 2027−2024=3 又加一遍，整整多两年，
 * 乡镇补贴直接查成高一档的金额。这个用例把两步连起来跑，钉住最终年限。
 */

const state = vi.hoisted(() => ({ db: undefined as DatabaseSync | undefined }))

vi.mock('../../src/main/db/connection', () => ({
  getDatabase: async () => state.db,
  all: async (_db: unknown, sql: string, params: unknown[] = []) =>
    state.db!.prepare(sql).all(...(params as never[])),
  run: async (_db: unknown, sql: string, params: unknown[] = []) => {
    state.db!.prepare(sql).run(...(params as never[]))
  }
}))
vi.mock('../../src/main/db/schema', () => ({
  quoteIdentifier: (name: string) => `"${name}"`
}))
vi.mock('../../src/main/services/worksheetTable', () => ({
  getWorksheetByName: (name: string) => ({ name }),
  tableNameOf: (sheet: { name: string }) => `"${sheet.name}"`,
  findColumnByName: (_sheet: unknown, name: string) => name
}))
vi.mock('../../src/main/config/paths', () => ({
  getDataOutputPath: () => '',
  getUniqueDataOutputPath: (name: string) => name
}))

import {
  increaseTownshipYears,
  normalizeTownshipAllowanceImportedRows
} from '../../src/main/services/township-allowance/townshipAllowance'

function years(): number {
  const row = state.db!.prepare('SELECT "乡镇工作年限" AS y, "工龄" AS w, "执行时间" AS t FROM "乡镇补贴"').get() as {
    y: string
    w: string
    t: string
  }
  return Number(row.y)
}

function effectiveTime(): string {
  return String(
    (state.db!.prepare('SELECT "执行时间" AS t FROM "乡镇补贴"').get() as { t: string }).t
  )
}

beforeEach(() => {
  const db = new DatabaseSync(':memory:')
  db.exec(`
    CREATE TABLE "乡镇补贴" (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      "姓名" TEXT, "工龄" TEXT, "乡镇工作年限" TEXT,
      "新标准" TEXT, "原标准" TEXT, "执行时间" TEXT,
      md_updated_at TEXT
    );
    CREATE TABLE "乡镇工作年限对照" ("乡镇工作年限" TEXT, "金额" TEXT);
    CREATE TABLE import_batch_rows (
      batch_id INTEGER, worksheet_name TEXT, record_id INTEGER
    );
    INSERT INTO "乡镇工作年限对照" ("乡镇工作年限", "金额") VALUES ('5','260'),('8','360'),('10','460');
    INSERT INTO "乡镇补贴" ("姓名","工龄","乡镇工作年限","新标准","原标准","执行时间")
      VALUES ('张老师','15','5','260','260','2024.01');
    INSERT INTO import_batch_rows (batch_id, worksheet_name, record_id) VALUES (1, '乡镇补贴', 1);
  `)
  state.db = db
})

describe('乡镇补贴年限递增', () => {
  it('导入归一化会把执行时间一并推到当年，跨年递增不会再算一遍', async () => {
    // 2026 年导入一条执行时间 2024.01 的行：补两年，5 → 7。
    await normalizeTownshipAllowanceImportedRows(1, new Date('2026-06-15T00:00:00Z'))
    expect(years(), '导入归一化应补到 2026 口径').toBe(7)
    expect(effectiveTime(), '执行时间必须跟着推到当年，否则下次跨年会重复计算').toBe('2026.01')

    // 2027 年开机跑年度递增：只该再加一年，7 → 8（修复前会按 2027−2024 加 3 变成 10）。
    const result = await increaseTownshipYears(new Date('2027-01-05T00:00:00Z'))
    expect(result.ok).toBe(true)
    expect(years(), '跨年只该再加一年').toBe(8)
    expect(effectiveTime()).toBe('2027.01')
  })

  it('执行时间已是当年的行不再重复递增', async () => {
    await increaseTownshipYears(new Date('2026-03-01T00:00:00Z'))
    const afterFirst = years()
    await increaseTownshipYears(new Date('2026-09-01T00:00:00Z'))
    expect(years(), '同一年内跑第二次不应再加').toBe(afterFirst)
  })

  it('递增后新标准按对照表重新查档', async () => {
    await normalizeTownshipAllowanceImportedRows(1, new Date('2026-06-15T00:00:00Z'))
    const standard = state.db!.prepare('SELECT "新标准" AS s, "原标准" AS o FROM "乡镇补贴"').get() as {
      s: string
      o: string
    }
    // 年限 7 命中「5 年」档 260；原标准保留调整前的值。
    expect(String(standard.s)).toBe('260')
    expect(String(standard.o)).toBe('260')
  })
})
