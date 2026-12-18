import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

describe('R-GZ-20261014-32 凭证规则等于比较', () => {
  const body = readFileSync(resolve(process.cwd(), 'src/renderer/src/integration/autoVoucherGenerateScript.ts'), 'utf8')

  it('中文文本按完整文字比较，只有编码字段使用编码归一化', () => {
    expect(body).toContain("var codeFields = ['gov_exp_eco_code', 'expense_eco_code']")
    expect(body).toContain("if (codeFields.indexOf(condition.field) >= 0) return cleanCode(actual) === cleanCode(expected[0])")
    expect(body).toContain('return actualCompact === normalize(expected[0])')
    expect(body).not.toContain('return cleanCode(actual) === cleanCode(expected[0]) ||')
  })
})
