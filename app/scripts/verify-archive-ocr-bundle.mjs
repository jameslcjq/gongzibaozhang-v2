import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'

const APP_ROOT = resolve(import.meta.dirname, '..')
const BUNDLE_DIR = join(APP_ROOT, 'installer', 'resources', 'archive-ocr')
const EXPECTED_CORE_SHA = '041cda8e4f2c40179aa47b48038473a0aca2d8a76a82afad7c5092ceb72fe083'

const requiredFiles = ['archive-ocr-worker.exe', 'core.py', 'grid_adapter.py', 'persistent-v1.json']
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

const sha256Of = (filePath) => createHash('sha256').update(readFileSync(filePath)).digest('hex')

const corePath = join(BUNDLE_DIR, 'core.py')
const actualSha = sha256Of(corePath)
if (actualSha !== EXPECTED_CORE_SHA) {
  console.error(`[check:archive-ocr] core.py SHA-256 校验不匹配：期望 ${EXPECTED_CORE_SHA}，实际 ${actualSha}`)
  process.exit(1)
}

const marker = JSON.parse(readFileSync(join(BUNDLE_DIR, 'persistent-v1.json'), 'utf8'))
if (marker.protocol !== 'jsonl-v1' || marker.engineSha256 !== EXPECTED_CORE_SHA) {
  console.error('[check:archive-ocr] persistent-v1.json 协议或引擎指纹校验失败，请重新执行 `npm.cmd run prepare:archive-ocr`。')
  process.exit(1)
}
if (marker.executableSha256 !== sha256Of(join(BUNDLE_DIR, 'archive-ocr-worker.exe'))) {
  console.error('[check:archive-ocr] archive-ocr-worker.exe 与 persistent-v1.json 指纹不一致，请重新执行 `npm.cmd run prepare:archive-ocr`。')
  process.exit(1)
}
if (marker.gridAdapterSha256 !== sha256Of(join(BUNDLE_DIR, 'grid_adapter.py'))) {
  console.error('[check:archive-ocr] grid_adapter.py 与 persistent-v1.json 指纹不一致，请重新执行 `npm.cmd run prepare:archive-ocr`。')
  process.exit(1)
}

const trackedSources = [
  'scripts/archive-lab/core.py',
  'scripts/archive-lab/grid_adapter.py',
  'scripts/archive-ocr/worker_entry.py',
  'scripts/archive-ocr/document_meta.py',
  'scripts/archive-ocr/perspective_fallback.py',
  'scripts/archive-ocr/archive-ocr-worker.spec'
]
const recordedSources = marker.sourceSha256 && typeof marker.sourceSha256 === 'object' ? marker.sourceSha256 : null
if (!recordedSources) {
  console.error('[check:archive-ocr] persistent-v1.json 缺少源码指纹 sourceSha256，请重新执行 `npm.cmd run prepare:archive-ocr`。')
  process.exit(1)
}
for (const rel of trackedSources) {
  const fullPath = join(APP_ROOT, rel)
  if (!existsSync(fullPath)) {
    console.error(`[check:archive-ocr] 缺少源码文件：${rel}`)
    process.exit(1)
  }
  const currentSha = sha256Of(fullPath)
  if (recordedSources[rel] !== currentSha) {
    console.error(`[check:archive-ocr] 源码 ${rel} 已更新但尚未重新打包离线 OCR 运行时（记录 ${recordedSources[rel] ?? '缺失'}，当前 ${currentSha}）。请先执行 \`npm.cmd run prepare:archive-ocr\`。`)
    process.exit(1)
  }
}

console.log('[check:archive-ocr] 离线工资档案 OCR 运行时产物与源码指纹校验通过。')
