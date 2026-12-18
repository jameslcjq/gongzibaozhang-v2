import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import {
  findUnclassifiedTables,
  isInfraOrInternalTable
} from '../../src/shared/syncTableRegistry'

const APP_ROOT = resolve('.')
const REPO_ROOT = resolve('..')

function walkFiles(dir: string, exts: string[]): string[] {
  const results: string[] = []
  if (!existsSync(dir)) return results
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      results.push(...walkFiles(full, exts))
    } else if (exts.some((ext) => entry.name.endsWith(ext))) {
      results.push(full)
    }
  }
  return results
}

function extractSqlTableNames(sql: string): string[] {
  const names: string[] = []
  const re = /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?[`"']?([A-Za-z0-9_\u4e00-\u9fa5]+)[`"']?\s*\(/gi
  let match: RegExpExecArray | null
  while ((match = re.exec(sql)) !== null) {
    const name = match[1]
    if (name && name.toUpperCase() !== 'IF' && !isInfraOrInternalTable(name)) {
      names.push(name)
    }
  }
  return names
}

describe('仓库结构与工程不变量（机械校验）', () => {
  it('1. package.json 与 package-lock.json 版本号严格一致', () => {
    const pkg = JSON.parse(readFileSync(join(APP_ROOT, 'package.json'), 'utf8'))
    const lock = JSON.parse(readFileSync(join(APP_ROOT, 'package-lock.json'), 'utf8'))
    expect(lock.version).toBe(pkg.version)
    expect(lock.packages?.['']?.version).toBe(pkg.version)
  })

  it('2. 安装包输出目录固定为 release，不允许并列 release-* 目录', () => {
    const pkg = JSON.parse(readFileSync(join(APP_ROOT, 'package.json'), 'utf8'))
    expect(pkg.build?.directories?.output).toBe('release')

    const copy2Yml = readFileSync(join(APP_ROOT, 'installer/electron-builder.copy2.yml'), 'utf8')
    expect(copy2Yml).toMatch(/directories:\s*\r?\n\s+output:\s*release\s*\r?\n/)
    expect(copy2Yml).not.toMatch(/output:\s*release-/)
  })

  it('3. 干净版可拆性：main/services/** 不得导入门户自动化、integration 或 renderer 模块', () => {
    const files = walkFiles(join(APP_ROOT, 'src/main/services'), ['.ts'])
    expect(files.length).toBeGreaterThan(20)

    const violations: string[] = []
    for (const file of files) {
      const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true)
      const visit = (node: ts.Node) => {
        if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
          const spec = node.moduleSpecifier.text
          if (/(^|\/)(automation|integration|renderer)(\/|$)/.test(spec)) {
            violations.push(`${file}: import '${spec}'`)
          }
        }
        ts.forEachChild(node, visit)
      }
      visit(source)
    }
    expect(violations).toEqual([])
  })

  it('4. 动态同步表完整性：worksheets-retained.json 与 main/db 中的所有表均已在 syncTableRegistry 登记', () => {
    const metadataPath = join(REPO_ROOT, 'docs/data/worksheets-retained.json')
    expect(existsSync(metadataPath)).toBe(true)
    const metadata = JSON.parse(readFileSync(metadataPath, 'utf8'))
    const worksheetList: Array<{ tableName?: string; name?: string }> = Array.isArray(metadata)
      ? metadata
      : Array.isArray(metadata.worksheets)
        ? metadata.worksheets
        : []
    const worksheetTables = new Set<string>(
      worksheetList.map((w) => w.tableName || w.name || '').filter(Boolean)
    )
    expect(worksheetTables.size).toBeGreaterThan(5)

    const discoveredTables = new Set<string>(worksheetTables)

    // 扫描 main/db/connection.ts 及同目录 schema 文件中的 CREATE TABLE
    for (const file of walkFiles(join(APP_ROOT, 'src/main/db'), ['.ts'])) {
      for (const tbl of extractSqlTableNames(readFileSync(file, 'utf8'))) {
        discoveredTables.add(tbl)
      }
    }

    expect(discoveredTables.size).toBeGreaterThan(20)
    expect(findUnclassifiedTables([...discoveredTables], worksheetTables)).toEqual([])
  })

  it('5. 数据输出目录平铺约束：getDataOutputPath / getUniqueDataOutputPath 不得传入子目录', () => {
    const files = walkFiles(join(APP_ROOT, 'src'), ['.ts'])
    const violations: string[] = []

    for (const file of files) {
      const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true)
      const visit = (node: ts.Node) => {
        if (ts.isCallExpression(node)) {
          const callee = node.expression.getText(source)
          if (callee === 'getDataOutputPath' || callee === 'getUniqueDataOutputPath') {
            if (node.arguments.length > 1) {
              violations.push(`${file}: ${node.getText(source)} (multi-segment subdirectory)`)
            }
            const firstArg = node.arguments[0]
            if (firstArg && ts.isStringLiteral(firstArg)) {
              if (/[\\/]|\.\./.test(firstArg.text)) {
                violations.push(`${file}: ${node.getText(source)} (path separator in filename)`)
              }
            }
          }
        }
        ts.forEachChild(node, visit)
      }
      visit(source)
    }

    expect(violations).toEqual([])
  })

  it('6. 导入归档目录保持中文命名（已导入 / 导入失败），不得退回 imported / failed', () => {
    const pathsSrc = readFileSync(join(APP_ROOT, 'src/main/config/paths.ts'), 'utf8')
    expect(pathsSrc).toMatch(/export const importSucceededFolder\s*=\s*join\(importFolder,\s*'已导入'\)/)
    expect(pathsSrc).toMatch(/export const importFailedFolder\s*=\s*join\(importFolder,\s*'导入失败'\)/)
  })

  it('7. 已删除的遗留模块不得复活', () => {
    const deletedPaths = [
      'src/shared/salaryReconcile.ts',
      'src/shared/localMonthCloseState.ts',
      'src/shared/hrSalaryDerivation.ts',
      'src/main/services/hrSalaryWriteback.ts',
      'src/shared/localMasterCutover.ts',
      'src/shared/appFlavor.ts',
      'src/main/services/exchange',
      'scripts/local-master-cycle-harness.ts',
      'reimbursement',
      'src/main/reimbursement',
      'src/renderer/src/reimbursement',
      'src/main/services/travel-reimbursement',
      'src/main/ipc/travelReimbursementApi.ts'
    ]
    for (const rel of deletedPaths) {
      expect(existsSync(join(APP_ROOT, rel)), `已删除模块不应存在: ${rel}`).toBe(false)
    }
  })

  it('8. app/src/** 禁止使用 @ts-ignore 或 @ts-nocheck 绕过类型检查', () => {
    const files = walkFiles(join(APP_ROOT, 'src'), ['.ts', '.vue'])
    const violations: string[] = []
    for (const file of files) {
      const text = readFileSync(file, 'utf8')
      if (/@ts-ignore|@ts-nocheck/.test(text)) {
        violations.push(file)
      }
    }
    expect(violations).toEqual([])
  })

  it('9. 仓库不跟踪真实业务数据库、备份包、私钥或未脱敏工作簿', () => {
    const tracked = execFileSync('git', ['-c', 'core.quotepath=false', 'ls-files'], {
      cwd: REPO_ROOT,
      encoding: 'utf8'
    })
      .split(/\r?\n/)
      .filter(Boolean)

    const forbidden = tracked.filter((p) => {
      if (/\.(sqlite|sqlite3|db|ljgzbackup|key)$/i.test(p)) return true
      if (/\.(xlsx|xls)$/i.test(p)) {
        const allowed =
          p.startsWith('app/public/templates/') ||
          p.startsWith('app/tests/fixtures/') ||
          p.startsWith('tests/fixtures/') ||
          p === 'docs/数据金标分类清单.xlsx'
        return !allowed
      }
      return false
    })
    expect(forbidden).toEqual([])
  })

  it('10. AGENTS.md 引用的仓库路径必须全部真实存在（防止失效文档引用）', () => {
    const text = readFileSync(join(REPO_ROOT, 'AGENTS.md'), 'utf8')
    const matches = [...text.matchAll(/`((?:app|docs|tests|\.github)\/[^`\s*]+)`/g)].map((m) => m[1])
    const uniquePaths = [...new Set(matches)]
    const missing = uniquePaths.filter((p) => !existsSync(join(REPO_ROOT, p)))
    expect(missing).toEqual([])
  })
})
