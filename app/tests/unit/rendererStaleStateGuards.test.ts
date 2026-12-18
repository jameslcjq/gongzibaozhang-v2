import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const source = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8')

describe('刷新与异步表单防旧数据覆盖', () => {
  it('工作表刷新后按 id 重新绑定当前行对象', () => {
    const body = source('src/renderer/src/components/WorksheetView.vue')
    expect(body).toContain('const currentById = new Map')
    expect(body).toContain('selectedRecord.value = currentById.get(recordKey(selectedRecord.value)) ?? null')
  })
})
