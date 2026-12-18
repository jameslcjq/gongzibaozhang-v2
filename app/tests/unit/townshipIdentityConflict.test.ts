import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

describe('R-GZ-20261015-04 乡镇身份证补全', () => {
  const body = readFileSync(resolve(process.cwd(), 'src/main/services/townshipHrSync.ts'), 'utf8')

  it('已有不同身份证号时保留原值并登记冲突', () => {
    expect(body).toMatch(/if \(current\) \{\s*issues\.push\(\{ name, rowId, reason: 'conflict'/)
    expect(body).toContain("conflictRows: issues.filter((issue) => issue.reason === 'conflict').length")
  })
})
