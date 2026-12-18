import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

describe('危险操作页面明确一键清空的实际范围', () => {
  it('入口不再声称清空所有数据，并列出关键保留业务数据', () => {
    const source = readFileSync(resolve('src/renderer/src/components/SettingsDialog.vue'), 'utf8')
    expect(source).not.toContain('一键清空所有数据')
    expect(source).toContain('清空主要业务数据')
    for (const retained of ['历史工资', '校聘人员工资', '差旅申请主本']) {
      expect(source).toContain(retained)
    }
  })
})
