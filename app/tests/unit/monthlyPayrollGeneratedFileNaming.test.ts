import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

describe('工资报账生成文件名', () => {
  it('首次生成和按需重出都不再带“工资报账”字样', () => {
    const generateSource = readFileSync(
      resolve(process.cwd(), 'src/main/services/monthly-payroll/monthlyPayroll.ts'),
      'utf8'
    )
    const rebuildSource = readFileSync(
      resolve(process.cwd(), 'src/main/services/monthly-payroll/importFileRebuild.ts'),
      'utf8'
    )

    expect(generateSource).not.toMatch(/工资报账_(保险导入|工资导入|补发工资|凭证)_/)
    expect(rebuildSource).not.toContain('`工资报账_${label}_${stamp}`')
  })
})
