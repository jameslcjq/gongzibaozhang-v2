import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

describe('批量改值对话框', () => {
  it('字段下拉列表不传送到对话框外，选择字段后对话框保持打开', () => {
    const source = readFileSync(
      resolve(process.cwd(), 'src/renderer/src/components/WorksheetView.vue'),
      'utf8'
    )
    const fieldSelect = source.match(/<el-select[\s\S]*?v-model="batchFieldId"[\s\S]*?>/)?.[0] ?? ''
    expect(fieldSelect).toContain(':teleported="false"')
  })
})
