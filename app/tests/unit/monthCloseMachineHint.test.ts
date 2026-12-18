import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

describe('反月结机器范围提示', () => {
  it('同步来的已月结记录在无本机归档路径时提示回原电脑操作', () => {
    const source = readFileSync(resolve('src/renderer/src/components/MonthlyPayrollPage.vue'), 'utf8')
    expect(source).toContain('v-else-if="row.archivedAt"')
    expect(source).toContain('请到月结电脑反月结')
    expect(source).toContain('反月结只能在执行本次月结的电脑上操作')
  })
})
