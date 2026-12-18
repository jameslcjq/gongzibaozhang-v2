import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import vm from 'node:vm'
import ts from 'typescript'
import { transformSync } from 'esbuild'

export function source(path: string) {
  const text = readFileSync(resolve('src', path), 'utf8')
  return path.endsWith('.vue') ? text.split('<script setup lang="ts">')[1].split('</script>')[0] : text
}

export function functions(code: string, names: string[]) {
  const file = ts.createSourceFile('actual.ts', code, ts.ScriptTarget.Latest, true)
  const found = new Map<string, string>()
  function visit(node: ts.Node) {
    if (ts.isFunctionDeclaration(node) && node.name && names.includes(node.name.text)) {
      if (found.has(node.name.text)) throw new Error(`函数不唯一：${node.name.text}`)
      found.set(node.name.text, node.getText(file).replace(/^export\s+/, ''))
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  return names.map(name => {
    if (!found.has(name)) throw new Error(`生产源码函数已变化：${name}`)
    return found.get(name)!
  }).join('\n')
}

export function section(code: string, start: string, end: string) {
  const a = code.indexOf(start)
  const b = code.indexOf(end, a + start.length)
  if (a < 0 || b < 0) throw new Error(`生产源码片段已变化：${start}`)
  return code.slice(a, b)
}

export function evaluate(code: string, globals: Record<string, unknown> = {}): any {
  const forbidden = () => { throw new Error('离线测试禁止网络访问') }
  const context = vm.createContext({ fetch: forbidden, ...globals })
  return vm.runInContext(transformSync(code, { loader: 'ts', target: 'es2022' }).code, context, { timeout: 1000 })
}
