import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * window.salaryApi 的类型来自 preload 的 `export type SalaryApi = typeof salaryApi`，
 * 由 src/renderer/src/vite-env.d.ts 挂到 Window 上。
 *
 * 那行 import 的相对路径一度多写了一级（../../../preload/preload → app/preload/preload，
 * 根本不存在）。tsconfig 开着 skipLibCheck，.d.ts 里的解析失败不报错，SalaryApi 静默变成
 * any，整个渲染层几百处 window.salaryApi.* 就全都不受类型检查了 —— 参数写错、返回值当成
 * 别的类型用，typecheck 一路绿灯。这种失效没有任何症状，只能靠断言路径真的指到文件。
 */
describe('渲染层的 preload 类型表面', () => {
  const declPath = resolve(process.cwd(), 'src/renderer/src/vite-env.d.ts')

  it('vite-env.d.ts 引的 preload 路径真的指到文件，salaryApi 不会退化成 any', () => {
    const decl = readFileSync(declPath, 'utf8')
    const match = /import type \{ SalaryApi \} from '([^']+)'/.exec(decl)
    expect(match, 'vite-env.d.ts 里应当有 SalaryApi 的 import').not.toBeNull()

    const target = resolve(dirname(declPath), `${match![1]}.ts`)
    expect(existsSync(target), `${match![1]} 解析到 ${target}，该文件不存在`).toBe(true)
  })

  it('preload 确实导出了 SalaryApi', () => {
    const preload = readFileSync(resolve(process.cwd(), 'src/preload/preload.ts'), 'utf8')
    expect(preload).toContain('export type SalaryApi = typeof salaryApi')
  })
})
