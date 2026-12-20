import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const APP_ROOT = resolve(__dirname, '..')
const RELEASE_DIR = join(APP_ROOT, 'release')
const TOOLS_DIR = process.env.LAOJIU_TOOLS_DIR || 'E:\\tools'

const isCopy2 = process.argv.includes('--copy2')
const pkg = JSON.parse(readFileSync(join(APP_ROOT, 'package.json'), 'utf8'))
const version = pkg.version
const prefix = isCopy2 ? '老九工资报账系统副本2安装包-' : '老九工资报账系统安装包-'
const exeName = `${prefix}${version}.exe`
const blockmapName = `${exeName}.blockmap`

const srcExe = join(RELEASE_DIR, exeName)
const srcBlockmap = join(RELEASE_DIR, blockmapName)

if (!existsSync(srcExe)) {
  console.error(`[publish-installer] 未找到刚生成的安装包：${srcExe}`)
  process.exit(1)
}

if (process.platform !== 'win32' || (!existsSync('E:\\') && !process.env.LAOJIU_TOOLS_DIR)) {
  console.log(`[publish-installer] 当前环境无 ${TOOLS_DIR}，跳过归档移动。`)
  process.exit(0)
}

mkdirSync(TOOLS_DIR, { recursive: true })

// 删除 E:\tools 中对应的旧版本安装包及 blockmap
const removed = []
for (const name of readdirSync(TOOLS_DIR)) {
  if (!name.startsWith(prefix)) continue
  if (!name.endsWith('.exe') && !name.endsWith('.exe.blockmap')) continue
  try {
    unlinkSync(join(TOOLS_DIR, name))
    removed.push(name)
  } catch (err) {
    console.warn(`[publish-installer] 跳过无法删除的旧文件 ${name}: ${err?.message ?? err}`)
  }
}

function moveFile(src, dest) {
  try {
    renameSync(src, dest)
  } catch {
    copyFileSync(src, dest)
    unlinkSync(src)
  }
}

const destExe = join(TOOLS_DIR, exeName)
moveFile(srcExe, destExe)
if (existsSync(srcBlockmap)) {
  moveFile(srcBlockmap, join(TOOLS_DIR, blockmapName))
}

if (removed.length) {
  console.log(`[publish-installer] 已删除旧版本：${removed.join('、')}`)
}
console.log(`[publish-installer] 已移动到：${destExe}`)
