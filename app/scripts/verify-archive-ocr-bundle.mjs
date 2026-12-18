import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'

const APP_ROOT = resolve(import.meta.dirname, '..')
const BUNDLE_DIR = join(APP_ROOT, 'installer', 'resources', 'archive-ocr')
const EXPECTED_CORE_SHA = '041cda8e4f2c40179aa47b48038473a0aca2d8a76a82afad7c5092ceb72fe083'

const requiredFiles = ['archive-ocr-worker.exe', 'core.py', 'grid_adapter.py']
const missing = []

for (const name of requiredFiles) {
  const fullPath = join(BUNDLE_DIR, name)
  if (!existsSync(fullPath)) {
    missing.push(name)
    continue
  }
  const st = statSync(fullPath)
  if (!st.isFile() || st.size === 0) {
    missing.push(`${name}（文件为空）`)
  }
}

const internalDir = join(BUNDLE_DIR, '_internal')
if (!existsSync(internalDir) || !statSync(internalDir).isDirectory() || readdirSync(internalDir).length === 0) {
  missing.push('_internal/（离线 OCR 运行时依赖目录缺失或为空）')
}

if (missing.length > 0) {
  console.error('[check:archive-ocr] 离线工资档案 OCR 运行时产物不完整，已拦截打包：')
  for (const item of missing) {
    console.error(`  - 缺少：${item}`)
  }
  console.error(`检查目录：${BUNDLE_DIR}`)
  console.error('请先执行 `npm.cmd run prepare:archive-ocr` 生成内置离线 OCR 运行时后再打包。')
  process.exit(1)
}

const corePath = join(BUNDLE_DIR, 'core.py')
const actualSha = createHash('sha256').update(readFileSync(corePath)).digest('hex')
if (actualSha !== EXPECTED_CORE_SHA) {
  console.error(`[check:archive-ocr] core.py SHA-256 校验不匹配：期望 ${EXPECTED_CORE_SHA}，实际 ${actualSha}`)
  process.exit(1)
}

console.log('[check:archive-ocr] 离线工资档案 OCR 运行时产物校验通过。')
