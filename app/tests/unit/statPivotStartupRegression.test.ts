import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const source = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8')

describe('主进程启动回归', () => {
  it('主窗口在业务 IPC 注册后创建', () => {
    const body = source('src/main/main.ts')
    expect(body.indexOf('registerAppIpc()')).toBeLessThan(body.indexOf('createWindow()', body.indexOf('app.whenReady()')))
  })
})
